import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { DELIVERY_STATUSES, DeliveryStatus, PROOF_OF_DELIVERY_TYPES } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { AddressSchema, currencyField, moneyField, PointSchema, StatusHistorySchema, StoredFileSchema } from './shared.schemas';

/** Delivery of one sub-order, from the seller to the customer, by an in-house rider or a courier. */
export const DeliverySchema = new Schema(
  {
    subOrderId: { type: Schema.Types.ObjectId, ref: ModelName.SubOrder, required: true },
    orderId: { type: Schema.Types.ObjectId, ref: ModelName.Order, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    customerId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    riderId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    mode: { type: String, enum: ['in_house', 'third_party'], default: 'in_house' },
    courier: {
      name: { type: String, maxlength: 80 },
      trackingNumber: { type: String, maxlength: 100 },
      trackingUrl: { type: String, maxlength: 500 },
    },
    pickupAddress: { type: AddressSchema },
    dropoffAddress: { type: AddressSchema, required: true },
    zoneId: { type: Schema.Types.ObjectId, ref: ModelName.DeliveryZone },
    distanceMeters: { type: Number, min: 0 },
    fee: moneyField(true),
    currency: currencyField,
    coldChain: { type: Boolean, default: false },
    /** Cash to collect from the customer (cash on delivery), else 0. */
    codAmount: moneyField(false),

    status: { type: String, enum: DELIVERY_STATUSES, required: true, default: DeliveryStatus.PENDING },
    statusHistory: { type: [StatusHistorySchema], default: [] },
    scheduledFor: { type: Date },
    eta: { type: Date },
    lastKnownLocation: { type: PointSchema },
    lastLocationAt: { type: Date },

    /** The customer gives the rider a code; only its HMAC is stored. */
    handoverCodeHash: { type: String, select: false },
    proofOfDelivery: {
      type: { type: String, enum: PROOF_OF_DELIVERY_TYPES },
      photo: { type: StoredFileSchema },
      signature: { type: StoredFileSchema },
      receivedBy: { type: String, maxlength: 120 },
      verifiedAt: { type: Date },
    },
    failureReason: { type: String, maxlength: 500 },
    attempts: { type: Number, default: 0 },
  },
  { collection: 'deliveries', timestamps: true },
);

DeliverySchema.index({ subOrderId: 1 }, { unique: true });
// Rider app: my active deliveries.
DeliverySchema.index({ riderId: 1, status: 1, createdAt: -1 });
DeliverySchema.index({ sellerId: 1, status: 1 });
DeliverySchema.index({ status: 1, zoneId: 1, createdAt: 1 });
DeliverySchema.index({ lastKnownLocation: '2dsphere' });

export type Delivery = InferSchemaType<typeof DeliverySchema>;
export type DeliveryDocument = HydratedDocument<Delivery>;
