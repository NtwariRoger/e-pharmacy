import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { COUPON_TYPES } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, integer, moneyField } from './shared.schemas';

/**
 * Discount code. Platform-wide when sellerId is empty, otherwise valid only on that seller's items.
 * `value` is basis points for "percent" (1500 = 15 %) or minor units for "fixed".
 * Redemption increments `usedCount` with a conditional update ({ usedCount: { $lt: usageLimit } })
 * inside the checkout transaction, so the limit can't be exceeded under concurrency.
 */
export const CouponSchema = new Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z0-9_-]{3,40}$/ },
    description: { type: String, maxlength: 500 },
    type: { type: String, enum: COUPON_TYPES, required: true },
    value: { type: Number, required: true, min: 0, validate: integer },
    currency: currencyField,
    minOrderAmount: moneyField(false),
    maxDiscountAmount: moneyField(false),
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    usageLimit: { type: Number, min: 1 },
    perUserLimit: { type: Number, min: 1, default: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller },
    categoryIds: { type: [Schema.Types.ObjectId], ref: ModelName.Category, default: [] },
    productIds: { type: [Schema.Types.ObjectId], ref: ModelName.Product, default: [] },
    /** Rx items are excluded from promotions by default (pharmacy advertising rules). */
    appliesToRx: { type: Boolean, default: false },
    firstOrderOnly: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
  },
  { collection: 'coupons', timestamps: true },
);

CouponSchema.index({ code: 1 }, { unique: true });
CouponSchema.index({ sellerId: 1, isActive: 1, endsAt: 1 });
CouponSchema.index({ isActive: 1, startsAt: 1, endsAt: 1 });

export type Coupon = InferSchemaType<typeof CouponSchema>;
export type CouponDocument = HydratedDocument<Coupon>;
