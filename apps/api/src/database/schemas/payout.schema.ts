import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { PAYOUT_METHOD_TYPES, PAYOUT_STATUSES, PayoutStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, moneyField, StatusHistorySchema } from './shared.schemas';

/**
 * Seller withdrawal: requested → approved (finance) → processing (sent to MoMo/Airtel/bank)
 * → paid | failed. Requesting moves the amount from `available` to `reserved` in the wallet;
 * paid settles it; failed/rejected releases it back to `available`.
 */
export const PayoutSchema = new Schema(
  {
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    walletId: { type: Schema.Types.ObjectId, ref: ModelName.Wallet, required: true },
    amount: { ...moneyField(true), min: 1 },
    fee: moneyField(false),
    currency: currencyField,
    /** Snapshot of the destination at request time. */
    destination: {
      type: { type: String, enum: PAYOUT_METHOD_TYPES, required: true },
      accountName: { type: String, required: true },
      accountNumberEnc: { type: String, required: true, select: false },
      accountNumberLast4: { type: String },
      bankName: { type: String },
      bankCode: { type: String },
    },
    status: { type: String, enum: PAYOUT_STATUSES, required: true, default: PayoutStatus.REQUESTED },
    statusHistory: { type: [StatusHistorySchema], default: [] },
    requestedBy: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
    approvedAt: { type: Date },
    batchId: { type: String }, // bulk payout run
    idempotencyKey: { type: String, required: true, maxlength: 100 },
    providerReference: { type: String, maxlength: 200 },
    failureReason: { type: String, maxlength: 1000 },
    paidAt: { type: Date },
  },
  { collection: 'payouts', timestamps: true },
);

PayoutSchema.index({ idempotencyKey: 1 }, { unique: true });
PayoutSchema.index({ sellerId: 1, createdAt: -1 });
PayoutSchema.index({ status: 1, createdAt: 1 });
PayoutSchema.index({ batchId: 1 }, { partialFilterExpression: { batchId: { $type: 'string' } } });

export type Payout = InferSchemaType<typeof PayoutSchema>;
export type PayoutDocument = HydratedDocument<Payout>;
