import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { LEDGER_ENTRY_TYPES, WALLET_BUCKETS } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, integer } from './shared.schemas';

/**
 * Immutable record of every credit or debit on a wallet bucket. Never updated or deleted:
 * mistakes are corrected with a new "adjustment" entry.
 *
 * Entries produced by one business event share a `groupId`, e.g. escrow release of a
 * RWF 10,000 sub-order with 10 % commission:
 *   seller   pending   debit  10,000  (escrow_release)
 *   seller   available credit  9,000  (escrow_release)
 *   platform available credit  1,000  (commission)
 * The group always balances (sum of debits = sum of credits).
 */
export const LedgerEntrySchema = new Schema(
  {
    walletId: { type: Schema.Types.ObjectId, ref: ModelName.Wallet, required: true },
    groupId: { type: String, required: true, maxlength: 100 },
    type: { type: String, enum: LEDGER_ENTRY_TYPES, required: true },
    bucket: { type: String, enum: WALLET_BUCKETS, required: true },
    direction: { type: String, enum: ['credit', 'debit'], required: true },
    amount: { type: Number, required: true, min: 1, validate: integer },
    currency: currencyField,
    /** Bucket balance right after this entry (makes statements and audits easy). */
    balanceAfter: { type: Number, required: true, min: 0, validate: integer },
    /** What caused it. */
    refType: { type: String, enum: ['sub_order', 'payment', 'payout', 'refund', 'dispute', 'manual'], required: true },
    refId: { type: Schema.Types.ObjectId },
    description: { type: String, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
    /** Unique per (wallet, event) so a retried job can never post the same entry twice. */
    idempotencyKey: { type: String, required: true, maxlength: 150 },
  },
  { collection: 'ledgerEntries', timestamps: { createdAt: true, updatedAt: false } },
);

LedgerEntrySchema.index({ walletId: 1, idempotencyKey: 1 }, { unique: true });
LedgerEntrySchema.index({ walletId: 1, createdAt: -1 });
LedgerEntrySchema.index({ groupId: 1 });
LedgerEntrySchema.index({ refType: 1, refId: 1 });

const immutable = function () {
  throw new Error('ledgerEntries are immutable; post an adjustment entry instead');
};
LedgerEntrySchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne'], immutable);
LedgerEntrySchema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete'], immutable);

export type LedgerEntry = InferSchemaType<typeof LedgerEntrySchema>;
export type LedgerEntryDocument = HydratedDocument<LedgerEntry>;
