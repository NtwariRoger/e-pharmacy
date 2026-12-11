import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { PAYMENT_PROVIDERS, PAYMENT_STATUSES, PaymentStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, moneyField } from './shared.schemas';

/**
 * A customer's attempt to pay for an order through one provider.
 * An order may have several payments (e.g. a failed MoMo attempt, then a card payment);
 * at most one succeeds. Gateway-level events (charge, refund, reversal) go to `transactions`.
 *
 * Idempotency: `idempotencyKey` (ours, sent to the provider) and `providerReference`
 * (theirs) are both unique, so retries and duplicate webhooks cannot create a second payment.
 * Raw card data is never stored: card payments use hosted fields / tokenisation (PCI-DSS SAQ-A).
 */
export const PaymentSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: ModelName.Order, required: true },
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
    /** e.g. "momo_wallet", "card", "paypal_account", "cash". */
    method: { type: String, maxlength: 40 },
    amount: moneyField(true),
    currency: currencyField,
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: PaymentStatus.PENDING },
    idempotencyKey: { type: String, required: true, maxlength: 100 },
    providerReference: { type: String, maxlength: 200 },
    /** MSISDN for mobile money, email for PayPal. Card: brand + last4 only. */
    payer: {
      phone: { type: String },
      email: { type: String },
      cardBrand: { type: String },
      cardLast4: { type: String, maxlength: 4 },
    },
    refundedAmount: moneyField(false),
    failureCode: { type: String, maxlength: 100 },
    failureReason: { type: String, maxlength: 1000 },
    /** Status polling fallback (MoMo / Airtel) when no callback arrives. */
    pollAttempts: { type: Number, default: 0 },
    nextPollAt: { type: Date },
    /** Pending payments older than this are marked failed by the reconciliation job. */
    expiresAt: { type: Date },
    succeededAt: { type: Date },
    /** Sanitised provider responses, for support and reconciliation. */
    providerData: { type: Schema.Types.Mixed },
  },
  { collection: 'payments', timestamps: true },
);

PaymentSchema.index({ idempotencyKey: 1 }, { unique: true });
PaymentSchema.index(
  { provider: 1, providerReference: 1 },
  { unique: true, partialFilterExpression: { providerReference: { $type: 'string' } } },
);
PaymentSchema.index({ orderId: 1, createdAt: -1 });
PaymentSchema.index({ userId: 1, createdAt: -1 });
// Polling / reconciliation jobs and "failed payments" dashboard.
PaymentSchema.index({ status: 1, nextPollAt: 1 });
PaymentSchema.index({ provider: 1, status: 1, createdAt: -1 });

export type Payment = InferSchemaType<typeof PaymentSchema>;
export type PaymentDocument = HydratedDocument<Payment>;
