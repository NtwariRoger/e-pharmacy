import { CURRENCIES, CurrencyCode, PaymentProvider } from '@ropharma/shared';
import { GatewayConfigService, GatewayCredentials } from './gateway-config.service';
import { fromDecimalString, header, http, toDecimalString } from './http';
import {
  GatewayStatus,
  InitiateContext,
  InitiateResult,
  PaymentGateway,
  RefundContext,
  StatusResult,
  WebhookInput,
  WebhookResult,
  WebhookSignatureError,
} from './types';

const exp = (c: string) => CURRENCIES[c as CurrencyCode]?.exponent ?? 2;

/**
 * PayPal Orders v2: create order → customer approves on paypal.com → we capture on return
 * (POST /payments/:id/complete) and via the PAYMENT.CAPTURE.COMPLETED webhook, whichever comes
 * first. Webhooks are verified by PayPal's verify-webhook-signature API.
 * PayPal does not support RWF: orders are converted to USD with the admin exchange rate.
 */
export class PaypalGateway implements PaymentGateway {
  readonly provider = PaymentProvider.PAYPAL;
  readonly currencies = ['USD', 'EUR', 'GBP'] as const;
  private tokenCache?: { token: string; exp: number };

  constructor(private readonly config: GatewayConfigService) {}

  private async creds() {
    return (await this.config.get(this.provider)).creds;
  }

  private base(c: GatewayCredentials) {
    return c.env === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
  }

  async isConfigured() {
    const c = await this.creds();
    return !!(c.clientId && c.clientSecret);
  }

  private async auth(c: GatewayCredentials, requestId?: string) {
    if (!this.tokenCache || this.tokenCache.exp < Date.now() + 60_000) {
      const res = await http<{ access_token: string; expires_in: number }>(`${this.base(c)}/v1/oauth2/token`, {
        method: 'POST',
        headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}` },
        form: { grant_type: 'client_credentials' },
      });
      this.tokenCache = { token: res.body.access_token, exp: Date.now() + res.body.expires_in * 1000 };
    }
    const h: Record<string, string> = { Authorization: `Bearer ${this.tokenCache.token}` };
    if (requestId) h['PayPal-Request-Id'] = requestId;
    return h;
  }

  async initiate(ctx: InitiateContext): Promise<InitiateResult> {
    const c = await this.creds();
    const res = await http<{ id: string; status: string; links: Array<{ rel: string; href: string }> }>(`${this.base(c)}/v2/checkout/orders`, {
      method: 'POST',
      headers: await this.auth(c, ctx.idempotencyKey),
      json: {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: ctx.orderNumber,
            custom_id: ctx.paymentId,
            description: ctx.description.slice(0, 127),
            amount: { currency_code: ctx.currency, value: toDecimalString(ctx.amount, exp(ctx.currency)) },
          },
        ],
        application_context: { return_url: ctx.returnUrl, cancel_url: ctx.cancelUrl, brand_name: 'RoPharma', user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING' },
      },
    });
    const approve = res.body.links.find((l) => l.rel === 'approve' || l.rel === 'payer-action');
    return { status: 'pending', providerReference: res.body.id, redirectUrl: approve?.href };
  }

  private fromOrder(body: any): StatusResult {
    const capture = body?.purchase_units?.[0]?.payments?.captures?.[0];
    const status: GatewayStatus =
      body?.status === 'COMPLETED' && capture?.status === 'COMPLETED'
        ? 'successful'
        : body?.status === 'VOIDED' || capture?.status === 'DECLINED'
          ? 'failed'
          : 'pending';
    return {
      status,
      providerReference: body?.id,
      amount: capture ? fromDecimalString(capture.amount.value, exp(capture.amount.currency_code)) : undefined,
      currency: capture?.amount?.currency_code,
      providerData: capture ? { captureId: capture.id } : undefined,
    };
  }

  async query(ref: { providerReference?: string }): Promise<StatusResult> {
    if (!ref.providerReference) return { status: 'pending' };
    const c = await this.creds();
    const res = await http(`${this.base(c)}/v2/checkout/orders/${ref.providerReference}`, { headers: await this.auth(c) });
    return this.fromOrder(res.body);
  }

  /** Capture after the customer approved (idempotent thanks to PayPal-Request-Id). */
  async complete(ref: { idempotencyKey: string; providerReference: string }): Promise<StatusResult> {
    const c = await this.creds();
    try {
      const res = await http(`${this.base(c)}/v2/checkout/orders/${ref.providerReference}/capture`, {
        method: 'POST',
        headers: await this.auth(c, `cap-${ref.idempotencyKey}`),
        json: {},
      });
      return this.fromOrder(res.body);
    } catch {
      // Already captured (webhook won the race) or not yet approved: report the current state.
      return this.query(ref);
    }
  }

  async parseWebhook(input: WebhookInput): Promise<WebhookResult | null> {
    const c = await this.creds();
    if (!c.webhookId) throw new WebhookSignatureError('PAYPAL_WEBHOOK_ID is not configured');
    const event = input.body as { id: string; event_type: string; resource: Record<string, any> };
    const verify = await http<{ verification_status: string }>(`${this.base(c)}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: await this.auth(c),
      json: {
        auth_algo: header(input.headers, 'paypal-auth-algo'),
        cert_url: header(input.headers, 'paypal-cert-url'),
        transmission_id: header(input.headers, 'paypal-transmission-id'),
        transmission_sig: header(input.headers, 'paypal-transmission-sig'),
        transmission_time: header(input.headers, 'paypal-transmission-time'),
        webhook_id: c.webhookId,
        webhook_event: event,
      },
    });
    if (verify.body.verification_status !== 'SUCCESS') throw new WebhookSignatureError('PayPal webhook verification failed');

    const r = event.resource ?? {};
    const orderId = r.supplementary_data?.related_ids?.order_id;
    switch (event.event_type) {
      case 'CHECKOUT.ORDER.APPROVED':
        // Approved but not captured: capture now.
        if (!r.id) return null;
        return { eventId: event.id, type: event.event_type, kind: 'payment', providerReference: r.id, ...(await this.complete({ idempotencyKey: r.id, providerReference: r.id })) };
      case 'PAYMENT.CAPTURE.COMPLETED':
        return {
          eventId: event.id,
          type: event.event_type,
          kind: 'payment',
          providerReference: orderId,
          status: 'successful',
          amount: fromDecimalString(r.amount.value, exp(r.amount.currency_code)),
          currency: r.amount.currency_code,
          providerData: { captureId: r.id },
        };
      case 'PAYMENT.CAPTURE.DENIED':
        return { eventId: event.id, type: event.event_type, kind: 'payment', providerReference: orderId, status: 'failed', failureReason: 'Capture denied' };
      default:
        return null;
    }
  }

  async refund(ctx: RefundContext) {
    const c = await this.creds();
    const captureId = ctx.providerData?.captureId;
    if (!captureId) throw new Error('PayPal refund needs the capture id');
    const res = await http<{ id: string; status: string }>(`${this.base(c)}/v2/payments/captures/${captureId}/refund`, {
      method: 'POST',
      headers: await this.auth(c, ctx.idempotencyKey),
      json: { amount: { value: toDecimalString(ctx.amount, exp(ctx.currency)), currency_code: ctx.currency }, note_to_payer: ctx.reason.slice(0, 255) },
    });
    return { status: (res.body.status === 'COMPLETED' ? 'successful' : 'pending') as GatewayStatus, providerReference: res.body.id };
  }
}
