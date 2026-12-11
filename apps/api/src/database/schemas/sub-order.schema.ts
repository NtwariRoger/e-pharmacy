import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ORDER_STATUSES, OrderStatus, PRESCRIPTION_STATUSES } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, integer, moneyField, StatusHistorySchema } from './shared.schemas';

/** Which batches a line was filled from (FEFO), for traceability and recalls. */
const BatchAllocationSchema = new Schema(
  {
    batchId: { type: Schema.Types.ObjectId, ref: ModelName.InventoryBatch, required: true },
    batchNumber: { type: String, required: true },
    expiryDate: { type: Date, required: true },
    quantity: { type: Number, required: true, min: 1, validate: integer },
  },
  { _id: false },
);

/**
 * Line item snapshot: name, price and quantity frozen at purchase time.
 * Embedded (not referenced) so later product edits never change a past order or invoice.
 */
const OrderItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: ModelName.Product, required: true },
    sku: { type: String, required: true },
    name: { type: String, required: true },
    genericName: { type: String },
    strength: { type: String },
    packSize: { type: String },
    imageUrl: { type: String },
    isRx: { type: Boolean, default: false },
    isControlled: { type: Boolean, default: false },
    coldChain: { type: Boolean, default: false },
    quantity: { type: Number, required: true, min: 1, validate: integer },
    unitPrice: moneyField(true),
    discount: moneyField(false),
    tax: moneyField(false),
    lineTotal: moneyField(true),
    batchAllocations: { type: [BatchAllocationSchema], default: [] },
  },
  { _id: true },
);

/**
 * The part of an order fulfilled by one seller. Sellers, pharmacists and riders work on
 * sub-orders; escrow and commission are computed per sub-order.
 */
export const SubOrderSchema = new Schema(
  {
    orderId: { type: Schema.Types.ObjectId, ref: ModelName.Order, required: true },
    /** Parent number + suffix, e.g. "RP-24120-8F3K2-1". */
    subOrderNumber: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    items: {
      type: [OrderItemSchema],
      validate: { validator: (v: unknown[]) => v.length > 0, message: 'A sub-order needs at least one item' },
    },

    currency: currencyField,
    subtotal: moneyField(true),
    deliveryFee: moneyField(false),
    discount: moneyField(false),
    tax: moneyField(false),
    total: moneyField(true),
    /** Platform commission and seller's net, fixed at order time (rates can change later). */
    commissionBps: { type: Number, min: 0, max: 10000, required: true },
    commission: moneyField(true),
    sellerNet: moneyField(true),

    requiresPrescription: { type: Boolean, default: false },
    prescriptionId: { type: Schema.Types.ObjectId, ref: ModelName.Prescription },
    rxStatus: { type: String, enum: PRESCRIPTION_STATUSES },

    status: { type: String, enum: ORDER_STATUSES, required: true, default: OrderStatus.PLACED },
    statusHistory: { type: [StatusHistorySchema], default: [] },
    /** Escrow: funds are held until delivery is confirmed, then released to the seller wallet. */
    escrowStatus: { type: String, enum: ['none', 'held', 'released', 'refunded'], default: 'none' },
    escrowReleasedAt: { type: Date },
    /**
     * What is still held for this sub-order, split between the seller (sellerNet) and the
     * platform (commission + delivery fee). Refunds before release reduce these; release pays them out.
     */
    escrow: {
      seller: { type: Number, default: 0, min: 0, validate: integer },
      platform: { type: Number, default: 0, min: 0, validate: integer },
    },
    /** Earliest time the escrow-release job may pay the seller (delivery + N days, paused by disputes). */
    escrowReleaseAfter: { type: Date },
    /** Cash on delivery: seller collected the money and owes commission (posted on delivery). */
    codSettled: { type: Boolean, default: false },
    refundedAmount: moneyField(false),
    dispute: {
      status: { type: String, enum: ['open', 'resolved'] },
      reason: { type: String, maxlength: 1000 },
      openedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
      openedAt: { type: Date },
      resolution: { type: String, enum: ['refund_customer', 'release_to_seller'] },
      resolvedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
      resolvedAt: { type: Date },
      note: { type: String, maxlength: 1000 },
    },
    /** Reserved stock was turned into a sale (online: on payment; COD: when the seller accepts). */
    stockCommitted: { type: Boolean, default: false },
    readyAt: { type: Date },
    shippedAt: { type: Date },
    /**
     * HMAC of the 6-digit code the customer gives at handover (rider delivery, courier, or pickup
     * at the counter). Sent to the customer by SMS when the order is dispatched / ready.
     */
    handoverCodeHash: { type: String, select: false },
    handoverAttempts: { type: Number, default: 0 },

    deliveryId: { type: Schema.Types.ObjectId, ref: ModelName.Delivery },
    acceptedAt: { type: Date },
    deliveredAt: { type: Date },
    cancellation: {
      reason: { type: String, maxlength: 1000 },
      by: { type: Schema.Types.ObjectId, ref: ModelName.User },
      at: { type: Date },
    },
    sellerNote: { type: String, maxlength: 1000 },
  },
  { collection: 'subOrders', timestamps: true },
);

SubOrderSchema.index({ subOrderNumber: 1 }, { unique: true });
SubOrderSchema.index({ orderId: 1 });
// Seller order queue and dashboards.
SubOrderSchema.index({ sellerId: 1, status: 1, createdAt: -1 });
SubOrderSchema.index({ sellerId: 1, createdAt: -1 });
SubOrderSchema.index({ userId: 1, createdAt: -1 });
// Pharmacist queue: Rx sub-orders awaiting verification.
SubOrderSchema.index({ sellerId: 1, requiresPrescription: 1, rxStatus: 1, createdAt: 1 });
// Recalls: which customers bought a given batch.
SubOrderSchema.index({ 'items.batchAllocations.batchId': 1 });
SubOrderSchema.index({ 'items.productId': 1, createdAt: -1 });
// Escrow release job.
SubOrderSchema.index({ escrowStatus: 1, escrowReleaseAfter: 1 });
SubOrderSchema.index({ 'dispute.status': 1, createdAt: -1 }, { partialFilterExpression: { 'dispute.status': { $exists: true } } });
SubOrderSchema.index({ prescriptionId: 1 }, { partialFilterExpression: { prescriptionId: { $exists: true } } });

export type SubOrder = InferSchemaType<typeof SubOrderSchema>;
export type SubOrderDocument = HydratedDocument<SubOrder>;
