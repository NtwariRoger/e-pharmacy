import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';
import { currencyField, integer, moneyField } from './shared.schemas';

const CartItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: ModelName.Product, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    quantity: { type: Number, required: true, min: 1, max: 999, validate: integer },
    /** Price when added; checkout always re-prices from the product. Used to show "price changed". */
    unitPriceSnapshot: moneyField(true),
    addedAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

/**
 * One cart per signed-in user, or per guest (guestId cookie).
 * Items from several sellers are allowed; checkout splits them into one sub-order per seller.
 * Guest carts expire via TTL; user carts have no expiresAt and are kept.
 */
export const CartSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    guestId: { type: String, maxlength: 64 },
    items: {
      type: [CartItemSchema],
      default: [],
      validate: { validator: (v: unknown[]) => v.length <= 100, message: 'Cart is limited to 100 lines' },
    },
    couponCode: { type: String, uppercase: true, trim: true, maxlength: 40 },
    currency: currencyField,
    expiresAt: { type: Date },
  },
  { collection: 'carts', timestamps: true },
);

CartSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { userId: { $exists: true } } });
CartSchema.index({ guestId: 1 }, { unique: true, partialFilterExpression: { guestId: { $exists: true } } });
CartSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type Cart = InferSchemaType<typeof CartSchema>;
export type CartDocument = HydratedDocument<Cart>;
