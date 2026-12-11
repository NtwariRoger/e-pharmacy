import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';

/** Product review. Only verified buyers: a delivered sub-order containing the product is required. */
export const ReviewSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: ModelName.Product, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    subOrderId: { type: Schema.Types.ObjectId, ref: ModelName.SubOrder, required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    title: { type: String, trim: true, maxlength: 120 },
    body: { type: String, trim: true, maxlength: 4000 },
    status: { type: String, enum: ['published', 'pending', 'hidden', 'flagged'], default: 'published' },
    moderationNote: { type: String, maxlength: 500 },
    sellerResponse: {
      body: { type: String, maxlength: 2000 },
      respondedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
      respondedAt: { type: Date },
    },
    helpfulCount: { type: Number, default: 0 },
  },
  { collection: 'reviews', timestamps: true },
);

// One review per product per purchase.
ReviewSchema.index({ userId: 1, productId: 1, subOrderId: 1 }, { unique: true });
ReviewSchema.index({ productId: 1, status: 1, createdAt: -1 });
ReviewSchema.index({ sellerId: 1, createdAt: -1 });

export type Review = InferSchemaType<typeof ReviewSchema>;
export type ReviewDocument = HydratedDocument<Review>;
