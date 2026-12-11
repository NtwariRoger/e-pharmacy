import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import {
  CURRENCY_CODES,
  FULFILLMENT_TYPES,
  ORDER_STATUSES,
  OrderStatus,
  PAYMENT_PROVIDERS,
  PAYMENT_STATUSES,
  PaymentStatus,
} from '@ropharma/shared';
import { ModelName } from '../model-names';
import { AddressSchema, currencyField, moneyField, StatusHistorySchema } from './shared.schemas';

/**
 * The customer's checkout: one payment, one or more sub-orders (one per seller).
 * Line items live on the sub-orders; the order holds totals, address and payment state.
 * Totals are integers in `currency` minor units.
 */
export const OrderSchema = new Schema(
  {
    /** Human-friendly number, e.g. "RP-24120-8F3K2". */
    orderNumber: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    subOrderIds: { type: [Schema.Types.ObjectId], ref: ModelName.SubOrder, default: [] },

    currency: currencyField,
    /** If the customer viewed prices in another currency: what they saw and the rate used. */
    display: {
      currency: { type: String, enum: CURRENCY_CODES },
      fxRate: { type: Number, min: 0 },
    },
    subtotal: moneyField(true),
    deliveryFeeTotal: moneyField(false),
    discountTotal: moneyField(false),
    taxTotal: moneyField(false),
    grandTotal: moneyField(true),

    couponId: { type: Schema.Types.ObjectId, ref: ModelName.Coupon },
    couponCode: { type: String },

    fulfillmentType: { type: String, enum: FULFILLMENT_TYPES, required: true },
    /** Snapshot of the address at order time (embedded: must not change if the user edits it later). */
    shippingAddress: { type: AddressSchema },
    deliveryZoneId: { type: Schema.Types.ObjectId, ref: ModelName.DeliveryZone },
    scheduledFor: { type: Date },

    paymentProvider: { type: String, enum: PAYMENT_PROVIDERS },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, required: true, default: PaymentStatus.PENDING },
    paymentId: { type: Schema.Types.ObjectId, ref: ModelName.Payment },
    paidAt: { type: Date },
    refundedAmount: moneyField(false),
    /** Stock is reserved until this time; unpaid orders are cancelled and stock released after it. */
    reservationExpiresAt: { type: Date },

    requiresPrescription: { type: Boolean, default: false },
    prescriptionIds: { type: [Schema.Types.ObjectId], ref: ModelName.Prescription, default: [] },

    status: { type: String, enum: ORDER_STATUSES, required: true, default: OrderStatus.PLACED },
    statusHistory: { type: [StatusHistorySchema], default: [] },
    cancellation: {
      reason: { type: String, maxlength: 1000 },
      by: { type: Schema.Types.ObjectId, ref: ModelName.User },
      at: { type: Date },
    },
    customerNote: { type: String, maxlength: 1000 },
    /** Idempotency key sent by the client on checkout so a double-click never creates two orders. */
    checkoutKey: { type: String, maxlength: 100 },
    placedFromIp: { type: String },
  },
  { collection: 'orders', timestamps: true },
);

OrderSchema.index({ orderNumber: 1 }, { unique: true });
OrderSchema.index({ userId: 1, createdAt: -1 });
OrderSchema.index({ status: 1, createdAt: -1 });
OrderSchema.index({ paymentStatus: 1, createdAt: -1 });
OrderSchema.index({ userId: 1, checkoutKey: 1 }, { unique: true, partialFilterExpression: { checkoutKey: { $type: 'string' } } });
// Reservation-expiry job.
OrderSchema.index({ status: 1, reservationExpiresAt: 1 }, { partialFilterExpression: { reservationExpiresAt: { $exists: true } } });
OrderSchema.index({ userId: 1, couponId: 1 }, { partialFilterExpression: { couponId: { $exists: true } } });
// Dashboards: GMV by day.
OrderSchema.index({ createdAt: -1, paymentStatus: 1 });

export type Order = InferSchemaType<typeof OrderSchema>;
export type OrderDocument = HydratedDocument<Order>;
