import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CURRENCIES, CurrencyCode, PaymentProvider } from '@ropharma/shared';
import { GatewayConfigService, GatewayCredentials } from './gateway-config.service';
import { fromDecimalString, header, http, msisdn, toDecimalString } from './http';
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
import { safeCompare } from './signature';

const exp = (c: string) => CURRENCIES[c as CurrencyCode]?.exponent ?? 2;

function mapStatus(s?: string): GatewayStatus {
  switch ((s ?? '').toUpperCase()) {
    case 'SUCCESSFUL':
      return 'successful';
    case 'FAILED':
    case 'REJECTED':
    case 'TIMEOUT':
      return 'failed';
    default:
      return 'pending';
  }
}

/**
 * MTN Mobile Money Open API (Collection + Disbursement).
 * Docs: https://momodeveloper.mtn.com/api-documentation
 *
 * Flow: POST /collection/v1_0/requesttopay with X-Reference-Id = our UUID → customer approves the
 * USSD prompt on their phone → MTN PUTs the result to our callback URL. Callbacks are NOT signed,
 * so the callback URL carries a secret and we always re-query GET /requesttopay/{id} before
 * trusting the result. A polling job covers lost callbacks.
 *
 * Sandbox: currency must be EUR and test numbers decide the outcome (see README "MoMo sandbox").
 */
export class MomoGateway implements PaymentGateway {
  readonly provider = PaymentProvider.MTN_MOMO;
  readonly currencies = 'any' as const;
  private readonly logger = new Logger('MoMo');
  private tokens = new Map<string, { token: string; exp: number }>();

  constructor(private readonly config: GatewayConfigService) {}

  private async creds() {
    return (await this.config.get(this.provider)).creds;
  }

  async isConfigured() {
    const c = await this.creds();
    return !!(c.collectionSubscriptionKey && c.collectionApiUser && c.collectionApiKey);
  }

  private async token(product: 'collection' | 'disbursement', c: GatewayCredentials): Promise<string> {
    const cached = this.tokens.get(product);
    if (cached && cached.exp > Date.now() + 60_000) return cached.token;
    const user = product === 'collection' ? c.collectionApiUser : c.disbursementApiUser;
    const key = product === 'collection' ? c.collectionApiKey : c.disbursementApiKey;
    const sub = product === 'collection' ? c.collectionSubscriptionKey : c.disbursementSubscriptionKey;
    const res = await http<{ access_token: string; expires_in: number }>(`${c.baseUrl}/${product}/token/`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}`,
        'Ocp-Apim-Subscription-Key': sub ?? '',
      },
    });
    this.tokens.set(product, { token: res.body.access_token, exp: Date.now() + res.body.expires_in * 1000 });
    return res.body.access_token;
  }

  private async headers(product: 'collection' | 'disbursement', c: GatewayCredentials, extra: Record<string, string> = {}) {
    return {
      Authorization: `Bearer ${await this.token(product, c)}`,
      'X-Target-Environment': c.targetEnvironment ?? 'sandbox',
      'Ocp-Apim-Subscription-Key': (product === 'collection' ? c.collectionSubscriptionKey : c.disbursementSubscriptionKey) ?? '',
      ...extra,
    };
  }

  async initiate(ctx: InitiateContext): Promise<InitiateResult> {
    if (!ctx.phone) throw new Error('MoMo needs the payer phone number');
    const c = await this.creds();
    const extra: Record<string, string> = { 'X-Reference-Id': ctx.idempotencyKey };
    if (c.callbackUrl) {
      // Secret in the path: MoMo cannot sign callbacks, so only MTN (who received the URL) can hit it.
      extra['X-Callback-Url'] = c.callbackSecret ? `${c.callbackUrl}/${c.callbackSecret}` : c.callbackUrl;
    }
    await http(`${c.baseUrl}/collection/v1_0/requesttopay`, {
      method: 'POST',
      headers: await this.headers('collection', c, extra),
      json: {
        amount: toDecimalString(ctx.amount, exp(ctx.currency)),
        currency: ctx.currency,
        externalId: ctx.orderNumber,
        payer: { partyIdType: 'MSISDN', partyId: msisdn(ctx.phone) },
        payerMessage: `RoPharma ${ctx.orderNumber}`.slice(0, 160),
        payeeNote: ctx.description.slice(0, 160),
      },
    });
    return {
      status: 'pending',
      providerReference: ctx.idempotencyKey,
      instructions: 'Approve the payment prompt on your phone (dial *182*7# if it does not appear).',
    };
  }

  async query(ref: { idempotencyKey: string }): Promise<StatusResult> {
    const c = await this.creds();
    const res = await http<{ status: string; amount?: string; currency?: string; financialTransactionId?: string; reason?: string | { code?: string } }>(
      `${c.baseUrl}/collection/v1_0/requesttopay/${ref.idempotencyKey}`,
      { headers: await this.headers('collection', c) },
    );
    const b = res.body;
    return {
      status: mapStatus(b.status),
      providerReference: ref.idempotencyKey,
      amount: b.amount !== undefined && b.currency ? fromDecimalString(b.amount, exp(b.currency)) : undefined,
      currency: b.currency,
      failureReason: typeof b.reason === 'string' ? b.reason : b.reason?.code,
      providerData: { financialTransactionId: b.financialTransactionId },
    };
  }

  /** PUT {callbackUrl}/{secret} with { referenceId?, externalId, status, ... }. */
  async parseWebhook(input: WebhookInput): Promise<WebhookResult | null> {
    const c = await this.creds();
    const given = String(input.query.secret ?? '');
    if (c.callbackSecret && !safeCompare(given, c.callbackSecret)) throw new WebhookSignatureError('Bad MoMo callback secret');
    const body = (input.body ?? {}) as Record<string, any>;
    const referenceId = body.referenceId ?? header(input.headers, 'x-reference-id');
    if (!referenceId || typeof referenceId !== 'string') return null;
    // Never trust the body: ask MTN.
    const s = await this.query({ idempotencyKey: referenceId });
    return {
      eventId: `${referenceId}:${s.status}`,
      type: 'requesttopay',
      kind: 'payment',
      idempotencyKey: referenceId,
      providerReference: referenceId,
      status: s.status,
      amount: s.amount,
      currency: s.currency,
      failureReason: s.failureReason,
      providerData: s.providerData,
    };
  }

  /** MoMo refunds are a disbursement transfer back to the payer's wallet. */
  async refund(ctx: RefundContext) {
    if (!ctx.phone) throw new Error('MoMo refund needs the payer phone number');
    const r = await this.disburse({
      idempotencyKey: ctx.idempotencyKey,
      amount: ctx.amount,
      currency: ctx.currency,
      accountNumber: ctx.phone,
      accountName: 'Customer refund',
      note: `Refund ${ctx.reason}`.slice(0, 160),
    });
    return { status: r.status, providerReference: r.providerReference };
  }

  async disburse(ctx: DisburseContext) {
    const c = await this.creds();
    if (!(c.disbursementSubscriptionKey && c.disbursementApiUser && c.disbursementApiKey)) {
      throw new Error('MoMo disbursement credentials are not configured');
    }
    const ref = /^[0-9a-f-]{36}$/i.test(ctx.idempotencyKey) ? ctx.idempotencyKey : randomUUID();
    await http(`${c.baseUrl}/disbursement/v1_0/transfer`, {
      method: 'POST',
      headers: await this.headers('disbursement', c, { 'X-Reference-Id': ref }),
      json: {
        amount: toDecimalString(ctx.amount, exp(ctx.currency)),
        currency: ctx.currency,
        externalId: ctx.idempotencyKey.slice(0, 40),
        payee: { partyIdType: 'MSISDN', partyId: msisdn(ctx.accountNumber) },
        payerMessage: ctx.note.slice(0, 160),
        payeeNote: ctx.note.slice(0, 160),
      },
    });
    this.logger.log(`Disbursement ${ref} submitted`);
    return { status: 'pending' as GatewayStatus, providerReference: ref };
  }

  async disbursementStatus(ref: { idempotencyKey: string }) {
    const c = await this.creds();
    const res = await http<{ status: string; reason?: string }>(`${c.baseUrl}/disbursement/v1_0/transfer/${ref.idempotencyKey}`, {
      headers: await this.headers('disbursement', c),
    });
    return { status: mapStatus(res.body.status), failureReason: res.body.reason };
  }
}
