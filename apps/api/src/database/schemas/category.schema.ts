import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';
import { TranslationsField } from './shared.schemas';

/**
 * Product category tree. Stored with both `parentId` and the materialised `ancestors` list,
 * so "everything under Medicines" is one indexed query: { ancestors: medicinesId }.
 */
export const CategorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]+$/ },
    parentId: { type: Schema.Types.ObjectId, ref: ModelName.Category, default: null },
    ancestors: { type: [Schema.Types.ObjectId], ref: ModelName.Category, default: [] },
    description: { type: String, maxlength: 2000 },
    imageUrl: { type: String, maxlength: 500 },
    icon: { type: String, maxlength: 60 },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    /** Products created in this category default to Rx-only. */
    rxByDefault: { type: Boolean, default: false },
    /** Category-level commission override (basis points). */
    commissionBps: { type: Number, min: 0, max: 10000 },
    /** VAT rate for this category (basis points). Many medicines are VAT-exempt in Rwanda. */
    vatBps: { type: Number, min: 0, max: 10000 },
    translations: TranslationsField,
  },
  { collection: 'categories', timestamps: true },
);

CategorySchema.index({ slug: 1 }, { unique: true });
CategorySchema.index({ parentId: 1, sortOrder: 1 });
CategorySchema.index({ ancestors: 1 });

export type Category = InferSchemaType<typeof CategorySchema>;
export type CategoryDocument = HydratedDocument<Category>;
