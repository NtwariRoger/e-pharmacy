import { CURRENCIES, CurrencyCode, PaymentProvider } from '@ropharma/shared';
import { GatewayConfigService, GatewayCredentials } from './gateway-config.service';
import { http, toDecimalString } from './http';
import {
  DisburseContext,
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
import { hmacSha256, safeCompare } from './signature';

const exp = (c: string) => CURRENCIES[c as CurrencyCode]?.exponent ?? 2;

/** Airtel transaction status codes: TS success, TF failed, TA/TIP in progress, TE expired. */
function mapStatus(code?: string): GatewayStatus {
  switch ((code ?? '').toUpperCase()) {
    case 'TS':
      return 'successful';
    case 'TF':
    case 'TE':
      return 'failed';
    default:
      return 'pending';
  }
}

/**
 * Airtel Money (Airtel Africa Open API): USSD push collection, refunds and disbursements.
 * Docs: https://developers.airtel.africa/documentation
 *
 * Airtel wants the subscriber MSISDN WITHOUT the country code and our own transaction id; the
 * callback carries { transaction: { id, status_code, airtel_money_id } } and, when "authenticated
 * callbacks" are enabled, a base64 HMAC-SHA256 `hash` of the transaction. We verify it when a
 * secret is configured and re-query the status either way.
 */
export class AirtelGateway implements PaymentGateway {
  readonly provider = PaymentProvider.AIRTEL_MONEY;
  readonly currencies = 'any' as const;
  private tokenCache?: { token: string; exp: number };

  constructor(private readonly config: GatewayConfigService) {}

  private async creds() {
    return (await this.config.get(this.provider)).creds;
  }

  async isConfigured() {
    const c = await this.creds();
    return !!(c.clientId && c.clientSecret);
  }

  private async headers(c: GatewayCredentials, currency?: string) {
    if (!this.tokenCache || this.tokenCache.exp < Date.now() + 60_000) {
      const res = await http<{ access_token: string; expires_in: number | string }>(`${c.baseUrl}/auth/oauth2/token`, {
        method: 'POST',
        json: { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'client_credentials' },
      });
      this.tokenCache = { token: res.body.access_token, exp: Date.now() + Number(res.body.expires_in) * 1000 };
    }
    return {
      Authorization: `Bearer ${this.tokenCache.token}`,
      'X-Country': c.country ?? 'RW',
      'X-Currency': currency ?? c.currency ?? 'RWF',
    };
  }

  /** "+250733123456" → "733123456" */
  private localMsisdn(phone: string) {
    return phone.replace(/^\+?250/, '').replace(/^\+\d{1,3}/, '');
  }

  /** Airtel transaction ids are limited in length; our UUID without dashes fits. */
  private txId(key: string) {
    return key.replace(/-/g, '').slice(0, 30);
  }

  async initiate(ctx: InitiateContext): Promise<InitiateResult> {
    if (!ctx.phone) throw new Error('Airtel Money needs the payer phone number');
    const c = await this.creds();
    const id = this.txId(ctx.idempotencyKey);
    const res = await http<{ status?: { success?: boolean; message?: string; response_code?: string } }>(`${c.baseUrl}/merchant/v1/payments/`, {
      method: 'POST',
      headers: await this.headers(c, ctx.currency),
      json: {
        reference: ctx.orderNumber,
        subscriber: { country: c.country ?? 'RW', currency: ctx.currency, msisdn: this.localMsisdn(ctx.phone) },
        transaction: { amount: Number(toDecimalString(ctx.amount, exp(ctx.currency))), country: c.country ?? 'RW', currency: ctx.currency, id },
      },
    });
    if (res.body.status && res.body.status.success === false) {
      return { status: 'failed', providerReference: id, providerData: { message: res.body.status.message, code: res.body.status.response_code } };
    }
    return { status: 'pending', providerReference: id, instructions: 'Enter your Airtel Money PIN on the prompt sent to your phone.' };
  }

  async query(ref: { idempotencyKey: string; providerReference?: string }): Promise<StatusResult> {
    const c = await this.creds();
    const id = ref.providerReference ?? this.txId(ref.idempotencyKey);
    const res = await http<{ data?: { transaction?: { status?: string; airtel_money_id?: string; message?: string } } }>(
      `${c.baseUrl}/standard/v1/payments/${id}`,
      { headers: await this.headers(c) },
    );
    const t = res.body.data?.transaction ?? {};
    return { status: mapStatus(t.status), providerReference: id, failureReason: t.message, providerData: { airtelMoneyId: t.airtel_money_id } };
  }

  async parseWebhook(input: WebhookInput): Promise<WebhookResult | null> {
    const c = await this.creds();
    const body = (input.body ?? {}) as { transaction?: Record<string, string>; hash?: string };
    const t = body.transaction;
    if (!t?.id) return null;
    if (c.webhookSecret) {
      const expected = hmacSha256(c.webhookSecret, JSON.stringify(t), 'base64');
      if (!body.hash || !safeCompare(body.hash, expected)) throw new WebhookSignatureError('Bad Airtel callback hash');
    }
    const s = await this.query({ idempotencyKey: t.id, providerReference: t.id });
    return {
      eventId: `${t.id}:${t.status_code ?? s.status}`,
      type: 'payment',
      kind: 'payment',
      providerReference: t.id,
      status: s.status,
      failureReason: s.failureReason,
      providerData: s.providerData,
    };
  }

  async refund(ctx: RefundContext) {
    const c = await this.creds();
    const airtelMoneyId = ctx.providerData?.airtelMoneyId;
    if (!airtelMoneyId) throw new Error('Airtel refund needs the airtel_money_id of the original payment');
    const res = await http<{ status?: { success?: boolean } }>(`${c.baseUrl}/standard/v1/payments/refund`, {
      method: 'POST',
      headers: await this.headers(c, ctx.currency),
      json: { transaction: { airtel_money_id: airtelMoneyId } },
    });
    return { status: (res.body.status?.success === false ? 'failed' : 'successful') as GatewayStatus, providerReference: airtelMoneyId };
  }

  async disburse(ctx: DisburseContext) {
    const c = await this.creds();
    if (!c.disbursementPin) throw new Error('AIRTEL_DISBURSEMENT_PIN (RSA-encrypted with Airtel public key) is not configured');
    const id = this.txId(ctx.idempotencyKey);
    const res = await http<{ status?: { success?: boolean; message?: string } }>(`${c.baseUrl}/standard/v1/disbursements/`, {
      method: 'POST',
      headers: await this.headers(c, ctx.currency),
      json: {
        payee: { msisdn: this.localMsisdn(ctx.accountNumber) },
        reference: ctx.note.slice(0, 64),
        pin: c.disbursementPin,
        transaction: { amount: Number(toDecimalString(ctx.amount, exp(ctx.currency))), id },
      },
    });
    if (res.body.status?.success === false) return { status: 'failed' as GatewayStatus, providerReference: id, failureReason: res.body.status.message };
    return { status: 'pending' as GatewayStatus, providerReference: id };
  }

  async disbursementStatus(ref: { idempotencyKey: string }) {
    const c = await this.creds();
    const res = await http<{ data?: { transaction?: { status?: string; message?: string } } }>(
      `${c.baseUrl}/standard/v1/disbursements/${this.txId(ref.idempotencyKey)}`,
      { headers: await this.headers(c) },
    );
    return { status: mapStatus(res.body.data?.transaction?.status), failureReason: res.body.data?.transaction?.message };
  }
}
