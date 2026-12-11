import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { BATCH_STATUSES, BatchStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { integer, moneyField } from './shared.schemas';

/**
 * Stock for one lot / batch of a product, with its own expiry date.
 *
 * - `quantity`  = units physically on hand
 * - `reserved`  = units allocated to unpaid / unfulfilled orders
 * - sellable    = quantity - reserved, if status = active and expiry is beyond the
 *                 "minimum days to expiry" setting
 *
 * Orders draw stock First-Expiry-First-Out using the { productId, status, expiryDate } index.
 * Stock changes use conditional atomic updates inside MongoDB transactions (Phase 2/3), e.g.
 *   updateOne({ _id, $expr: { $gte: [{ $subtract: ['$quantity', '$reserved'] }, n] } }, { $inc: { reserved: n } })
 * so two buyers can never take the same last unit.
 */
export const InventoryBatchSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: ModelName.Product, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    batchNumber: { type: String, required: true, trim: true, maxlength: 64 },
    expiryDate: { type: Date, required: true },
    manufactureDate: { type: Date },
    quantity: { type: Number, required: true, min: 0, validate: integer },
    reserved: {
      type: Number,
      default: 0,
      min: 0,
      validate: [
        integer,
        {
          validator(this: { quantity: number }, v: number) {
            return v <= this.quantity;
          },
          message: 'reserved cannot exceed quantity',
        },
      ],
    },
    costPrice: moneyField(false),
    supplier: { type: String, maxlength: 160 },
    receivedAt: { type: Date, default: () => new Date() },
    status: { type: String, enum: BATCH_STATUSES, required: true, default: BatchStatus.ACTIVE },
    /** Set when the batch is recalled (regulator / manufacturer notice). */
    recallReason: { type: String, maxlength: 1000 },
    statusReason: { type: String, maxlength: 500 },
  },
  { collection: 'inventoryBatches', timestamps: true },
);

InventoryBatchSchema.index({ productId: 1, batchNumber: 1 }, { unique: true });
// FEFO allocation: active batches of a product, earliest expiry first.
InventoryBatchSchema.index({ productId: 1, status: 1, expiryDate: 1 });
// Near-expiry / expired sweeps per seller, and the global nightly expiry job.
InventoryBatchSchema.index({ sellerId: 1, status: 1, expiryDate: 1 });
InventoryBatchSchema.index({ status: 1, expiryDate: 1 });
// Recalls by batch number across sellers.
InventoryBatchSchema.index({ batchNumber: 1 });

export type InventoryBatch = InferSchemaType<typeof InventoryBatchSchema>;
export type InventoryBatchDocument = HydratedDocument<InventoryBatch>;
