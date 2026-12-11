import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { WALLET_OWNER_TYPES } from '@ropharma/shared';
import { currencyField, integer } from './shared.schemas';

/**
 * Balance of a seller, rider or the platform itself, in one currency.
 *
 *   pending   = escrow: paid orders not yet delivered
 *   available = can be withdrawn
 *   reserved  = withdrawal requested, waiting for payout to complete
 *
 * RULE: balances are changed ONLY by the wallet service, which writes a ledgerEntries row in the
 * same MongoDB transaction ($inc on the wallet + insert in the ledger). The sum of a wallet's
 * ledger entries per bucket must always equal the bucket balance; a nightly job verifies this.
 * Balances may not go negative (schema min + conditional updates).
 */
export const WalletSchema = new Schema(
  {
    ownerType: { type: String, enum: WALLET_OWNER_TYPES, required: true },
    /** Seller / user id. Null for the platform wallet. */
    ownerId: { type: Schema.Types.ObjectId, default: null },
    currency: currencyField,
    available: { type: Number, default: 0, min: 0, validate: integer },
    pending: { type: Number, default: 0, min: 0, validate: integer },
    reserved: { type: Number, default: 0, min: 0, validate: integer },
    /** Owed to the platform (COD commission, post-release refunds). Netted before payouts. */
    due: { type: Number, default: 0, min: 0, validate: integer },
    /** Lifetime totals for dashboards. */
    totalEarned: { type: Number, default: 0, validate: integer },
    totalPaidOut: { type: Number, default: 0, validate: integer },
    isFrozen: { type: Boolean, default: false },
    frozenReason: { type: String, maxlength: 500 },
  },
  { collection: 'wallets', timestamps: true, optimisticConcurrency: true },
);

WalletSchema.index({ ownerType: 1, ownerId: 1, currency: 1 }, { unique: true });

export type Wallet = InferSchemaType<typeof WalletSchema>;
export type WalletDocument = HydratedDocument<Wallet>;
