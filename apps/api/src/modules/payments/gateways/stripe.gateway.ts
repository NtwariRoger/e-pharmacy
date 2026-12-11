import { PaymentProvider } from '@ropharma/shared';
import { GatewayConfigService } from './gateway-config.service';
import { header, http } from './http';
import { verifyStripeSignature } from './signature';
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

const API = 'https://api.stripe.com/v1';

function mapIntent(status?: string): GatewayStatus {
  switch (status) {
    case 'succeeded':
      return 'successful';
    case 'processing':
      return 'processing';
    case 'canceled':
      return 'cancelled';
    default:
      return 'pending'; // requires_payment_method / requires_action / requires_confirmation
  }
}

/**
 * Stripe card payments with 3-D Secure via the Payment Element. The browser collects card data
 * directly with Stripe.js (we only see a PaymentIntent id and brand/last4): PCI-DSS SAQ-A.
 * Stripe amounts are in the smallest unit, and RWF is a zero-decimal currency there too,
 * so our minor units map 1:1.
 */
export class StripeGateway implements PaymentGateway {
  readonly provider = PaymentProvider.STRIPE;
  readonly currencies = 'any' as const;

  constructor(private readonly config: GatewayConfigService) {}

  private async creds() {
    return (await this.config.get(this.provider)).creds;
  }

  async isConfigured() {
    return !!(await this.creds()).secretKey;
  }

  private async auth(idempotencyKey?: string) {
    const c = await this.creds();
    const h: Record<string, string> = { Authorization: `Bearer ${c.secretKey}` };
    if (idempotencyKey) h['Idempotency-Key'] = idempotencyKey;
    return h;
  }

  async initiate(ctx: InitiateContext): Promise<InitiateResult> {
    const res = await http<{ id: string; client_secret: string; status: string }>(`${API}/payment_intents`, {
      method: 'POST',
      headers: await this.auth(ctx.idempotencyKey),
      form: {
        amount: ctx.amount,
        currency: ctx.currency.toLowerCase(),
        description: ctx.description,
        'automatic_payment_methods[enabled]': true,
        'metadata[paymentId]': ctx.paymentId,
        'metadata[orderNumber]': ctx.orderNumber,
        receipt_email: ctx.email,
      },
    });
    const c = await this.creds();
    return {
      status: mapIntent(res.body.status),
      providerReference: res.body.id,
      clientSecret: res.body.client_secret,
      providerData: { publishableKey: c.publishableKey },
    };
  }

  async query(ref: { providerReference?: string }): Promise<StatusResult> {
    if (!ref.providerReference) return { status: 'pending' };
    const res = await http<{ id: string; status: string; amount_received: number; currency: string; last_payment_error?: { message?: string } }>(
      `${API}/payment_intents/${ref.providerReference}`,
      { headers: await this.auth() },
    );
    const b = res.body;
    return {
      status: mapIntent(b.status),
      providerReference: b.id,
      amount: b.amount_received,
      currency: b.currency?.toUpperCase(),
      failureReason: b.last_payment_error?.message,
    };
  }

  async parseWebhook(input: WebhookInput): Promise<WebhookResult | null> {
    const c = await this.creds();
    if (!c.webhookSecret || !verifyStripeSignature(input.rawBody, header(input.headers, 'stripe-signature'), c.webhookSecret)) {
      throw new WebhookSignatureError('Bad Stripe signature');
    }
    const event = JSON.parse(input.rawBody.toString('utf8')) as { id: string; type: string; data: { object: Record<string, any> } };
    const o = event.data.object;
    const map: Record<string, GatewayStatus> = {
      'payment_intent.succeeded': 'successful',
      'payment_intent.payment_failed': 'failed',
      'payment_intent.canceled': 'cancelled',
      'payment_intent.processing': 'processing',
    };
    if (map[event.type]) {
      // Card details we keep: brand and last 4 only.
      const card = o.latest_charge?.payment_method_details?.card ?? o.charges?.data?.[0]?.payment_method_details?.card;
      return {
        eventId: event.id,
        type: event.type,
        kind: 'payment',
        providerReference: o.id,
        status: map[event.type],
        amount: o.amount_received ?? o.amount,
        currency: String(o.currency ?? '').toUpperCase(),
        failureReason: o.last_payment_error?.message,
        providerData: card ? { cardBrand: card.brand, cardLast4: card.last4 } : undefined,
      };
    }
    if (event.type === 'charge.refunded' || event.type === 'refund.updated') {
      return { eventId: event.id, type: event.type, kind: 'refund', providerReference: o.payment_intent ?? o.id, status: 'successful' };
    }
    return null;
  }

  async refund(ctx: RefundContext) {
    const res = await http<{ id: string; status: string }>(`${API}/refunds`, {
      method: 'POST',
      headers: await this.auth(ctx.idempotencyKey),
      form: { payment_intent: ctx.providerReference, amount: ctx.amount, 'metadata[reason]': ctx.reason.slice(0, 450) },
    });
    const status: GatewayStatus = res.body.status === 'succeeded' ? 'successful' : res.body.status === 'failed' ? 'failed' : 'pending';
    return { status, providerReference: res.body.id };
  }
}
