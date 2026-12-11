import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';

export const BrandSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]+$/ },
    manufacturer: { type: String, trim: true, maxlength: 160 },
    countryOfOrigin: { type: String, uppercase: true, minlength: 2, maxlength: 2 },
    logoUrl: { type: String, maxlength: 500 },
    isActive: { type: Boolean, default: true },
  },
  { collection: 'brands', timestamps: true },
);

BrandSchema.index({ slug: 1 }, { unique: true });
BrandSchema.index({ name: 1 });

export type Brand = InferSchemaType<typeof BrandSchema>;
export type BrandDocument = HydratedDocument<Brand>;
