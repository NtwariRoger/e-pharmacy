import { CURRENCIES, CurrencyCode, PaymentProvider } from '@ropharma/shared';
import { GatewayConfigService } from './gateway-config.service';
import { fromDecimalString, header, http, toDecimalString } from './http';
import { safeCompare } from './signature';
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

const API = 'https://api.flutterwave.com/v3';
const exp = (c: string) => CURRENCIES[c as CurrencyCode]?.exponent ?? 2;

const mapStatus = (s?: string): GatewayStatus =>
  s === 'successful' ? 'successful' : s === 'failed' ? 'failed' : s === 'cancelled' ? 'cancelled' : 'pending';

/**
 * Flutterwave Standard: hosted checkout (cards, MoMo, bank) — the customer is redirected to a
 * Flutterwave page. Webhooks carry a static `verif-hash` header we compare in constant time, and we
 * always re-verify the transaction by reference before trusting amount and status.
 */
export class FlutterwaveGateway implements PaymentGateway {
  readonly provider = PaymentProvider.FLUTTERWAVE;
  readonly currencies = 'any' as const;

  constructor(private readonly config: GatewayConfigService) {}

  private async creds() {
    return (await this.config.get(this.provider)).creds;
  }

  async isConfigured() {
    return !!(await this.creds()).secretKey;
  }

  private async auth() {
    return { Authorization: `Bearer ${(await this.creds()).secretKey}` };
  }

  async initiate(ctx: InitiateContext): Promise<InitiateResult> {
    const res = await http<{ status: string; data?: { link?: string } }>(`${API}/payments`, {
      method: 'POST',
      headers: await this.auth(),
      json: {
        tx_ref: ctx.idempotencyKey,
        amount: toDecimalString(ctx.amount, exp(ctx.currency)),
        currency: ctx.currency,
        redirect_url: ctx.returnUrl,
        customer: { email: ctx.email ?? 'customer@ropharma.rw', phonenumber: ctx.phone, name: ctx.customerName },
        customizations: { title: 'RoPharma', description: ctx.description.slice(0, 100) },
        meta: { paymentId: ctx.paymentId, orderNumber: ctx.orderNumber },
      },
    });
    return { status: 'pending', providerReference: undefined, redirectUrl: res.body.data?.link };
  }

  async query(ref: { idempotencyKey: string }): Promise<StatusResult> {
    const res = await http<{ data?: { id: number; status: string; amount: number; currency: string; tx_ref: string; processor_response?: string } }>(
      `${API}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(ref.idempotencyKey)}`,
      { headers: await this.auth() },
    );
    const d = res.body.data;
    if (!d) return { status: 'pending' };
    return {
      status: mapStatus(d.status),
      providerReference: String(d.id),
      amount: fromDecimalString(d.amount, exp(d.currency)),
      currency: d.currency,
      failureReason: d.status === 'failed' ? d.processor_response : undefined,
      providerData: { transactionId: d.id },
    };
  }

  async parseWebhook(input: WebhookInput): Promise<WebhookResult | null> {
    const c = await this.creds();
    const given = header(input.headers, 'verif-hash');
    if (!c.webhookHash || !given || !safeCompare(given, c.webhookHash)) throw new WebhookSignatureError('Bad Flutterwave verif-hash');
    const body = (input.body ?? {}) as { event?: string; data?: { id?: number; tx_ref?: string } };
    if (body.event !== 'charge.completed' || !body.data?.tx_ref) return null;
    const s = await this.query({ idempotencyKey: body.data.tx_ref });
    return {
      eventId: `${body.data.id}:${s.status}`,
      type: body.event,
      kind: 'payment',
      idempotencyKey: body.data.tx_ref,
      providerReference: s.providerReference,
      status: s.status,
      amount: s.amount,
      currency: s.currency,
      failureReason: s.failureReason,
      providerData: s.providerData,
    };
  }

  async refund(ctx: RefundContext) {
    const res = await http<{ status: string; data?: { id?: number; status?: string } }>(`${API}/transactions/${ctx.providerReference}/refund`, {
      method: 'POST',
      headers: await this.auth(),
      json: { amount: toDecimalString(ctx.amount, exp(ctx.currency)) },
    });
    const st = res.body.data?.status;
    return { status: (st === 'completed' ? 'successful' : st === 'failed' ? 'failed' : 'pending') as GatewayStatus, providerReference: String(res.body.data?.id ?? '') };
  }
}
