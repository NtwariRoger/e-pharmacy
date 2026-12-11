import { PaymentProvider } from '@ropharma/shared';

export type GatewayStatus = 'pending' | 'processing' | 'successful' | 'failed' | 'cancelled';

export interface InitiateContext {
  /** Our payment id. */
  paymentId: string;
  /** UUID v4: sent to the provider as its idempotency / reference id (MoMo requires a UUID). */
  idempotencyKey: string;
  /** Integer minor units, already in `currency` (a currency the gateway supports). */
  amount: number;
  currency: string;
  orderNumber: string;
  description: string;
  phone?: string;
  email?: string;
  customerName?: string;
  /** Hosted checkouts redirect here afterwards. */
  returnUrl: string;
  cancelUrl: string;
  /** Where the provider should POST/PUT its callback (if it takes one per request). */
  callbackUrl?: string;
}

export interface InitiateResult {
  status: GatewayStatus;
  providerReference?: string;
  /** Hosted payment page (Flutterwave, PayPal). */
  redirectUrl?: string;
  /** Stripe Payment Element client secret. */
  clientSecret?: string;
  /** Text for the customer, e.g. "Approve the prompt on your phone". */
  instructions?: string;
  providerData?: Record<string, unknown>;
}

export interface StatusResult {
  status: GatewayStatus;
  providerReference?: string;
  /** Amount the provider says it collected, in minor units of `currency`. */
  amount?: number;
  currency?: string;
  failureReason?: string;
  providerData?: Record<string, unknown>;
}

export interface WebhookInput {
  rawBody: Buffer;
  body: unknown;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, unknown>;
}

/**
 * A verified webhook. Gateways whose webhooks are not signed (MoMo) or only lightly signed
 * re-query the provider before returning, so `status` is never taken from an unverified body.
 */
export interface WebhookResult {
  eventId: string;
  type: string;
  /** How to find our payment: our idempotency key and/or the provider's reference. */
  idempotencyKey?: string;
  providerReference?: string;
  status: GatewayStatus;
  amount?: number;
  currency?: string;
  failureReason?: string;
  /** Kind of object the event is about. */
  kind: 'payment' | 'refund' | 'payout';
  providerData?: Record<string, unknown>;
}

export interface RefundContext {
  idempotencyKey: string;
  providerReference: string;
  /** Amount in the currency the payment was charged in. */
  amount: number;
  currency: string;
  phone?: string;
  reason: string;
  providerData?: Record<string, any>;
}

export interface DisburseContext {
  idempotencyKey: string;
  amount: number;
  currency: string;
  /** MSISDN in E.164 for mobile money. */
  accountNumber: string;
  accountName: string;
  note: string;
}

export interface PaymentGateway {
  readonly provider: PaymentProvider;
  /** Currencies the provider can charge in. Orders in other currencies are converted first. */
  readonly currencies: readonly string[] | 'any';
  /** True when credentials are present; otherwise the registry substitutes the simulator. */
  isConfigured(): Promise<boolean>;
  initiate(ctx: InitiateContext): Promise<InitiateResult>;
  query(ref: { idempotencyKey: string; providerReference?: string }): Promise<StatusResult>;
  /** Verify and parse a webhook. Throws on bad signature; returns null for events we ignore. */
  parseWebhook(input: WebhookInput): Promise<WebhookResult | null>;
  refund(ctx: RefundContext): Promise<{ status: GatewayStatus; providerReference?: string; providerData?: Record<string, unknown> }>;
  /** Customer came back from a hosted page (PayPal capture). Optional. */
  complete?(ref: { idempotencyKey: string; providerReference: string }): Promise<StatusResult>;
  /** Send money out (seller payouts). Only mobile-money gateways implement it. */
  disburse?(ctx: DisburseContext): Promise<{ status: GatewayStatus; providerReference?: string; failureReason?: string }>;
  disbursementStatus?(ref: { idempotencyKey: string }): Promise<{ status: GatewayStatus; failureReason?: string }>;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export class WebhookSignatureError extends Error {}
