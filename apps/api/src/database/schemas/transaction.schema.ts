import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { PAYMENT_PROVIDERS, PAYMENT_STATUSES, TRANSACTION_TYPES } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, moneyField } from './shared.schemas';

/**
 * Money movement at a payment gateway: a charge, a refund, a payout (disbursement) or a reversal.
 * This is what the reconciliation job compares against provider statements.
 * Internal balances are NOT here: they are in wallets + ledgerEntries.
 */
export const TransactionSchema = new Schema(
  {
    type: { type: String, enum: TRANSACTION_TYPES, required: true },
    /** Gateway, or "bank_transfer" for payouts executed manually by finance. */
    provider: { type: String, enum: [...PAYMENT_PROVIDERS, 'bank_transfer'], required: true },
    direction: { type: String, enum: ['in', 'out'], required: true },
    amount: moneyField(true),
    currency: currencyField,
    fee: moneyField(false),
    status: { type: String, enum: PAYMENT_STATUSES, required: true },
    paymentId: { type: Schema.Types.ObjectId, ref: ModelName.Payment },
    payoutId: { type: Schema.Types.ObjectId, ref: ModelName.Payout },
    orderId: { type: Schema.Types.ObjectId, ref: ModelName.Order },
    idempotencyKey: { type: String, required: true, maxlength: 100 },
    providerReference: { type: String, maxlength: 200 },
    /** ID of the webhook event that produced/updated this row (duplicate-webhook guard). */
    webhookEventIds: { type: [String], default: [] },
    reconciliation: {
      status: { type: String, enum: ['unreconciled', 'matched', 'mismatch', 'missing_at_provider'], default: 'unreconciled' },
      checkedAt: { type: Date },
      note: { type: String, maxlength: 1000 },
    },
    providerData: { type: Schema.Types.Mixed },
  },
  { collection: 'transactions', timestamps: true },
);

TransactionSchema.index({ idempotencyKey: 1 }, { unique: true });
TransactionSchema.index(
  { provider: 1, providerReference: 1 },
  { unique: true, partialFilterExpression: { providerReference: { $type: 'string' } } },
);
TransactionSchema.index({ webhookEventIds: 1 });
TransactionSchema.index({ provider: 1, 'reconciliation.status': 1, createdAt: 1 });
TransactionSchema.index({ paymentId: 1 });
TransactionSchema.index({ payoutId: 1 });
TransactionSchema.index({ createdAt: -1, type: 1 });

export type Transaction = InferSchemaType<typeof TransactionSchema>;
export type TransactionDocument = HydratedDocument<Transaction>;
