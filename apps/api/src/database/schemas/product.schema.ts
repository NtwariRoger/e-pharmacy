import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { DOSAGE_FORMS, PRODUCT_STATUSES, ProductStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { currencyField, integer, moneyField, TranslationsField } from './shared.schemas';

const ActiveIngredientSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    strength: { type: String, trim: true, maxlength: 60 }, // e.g. "500 mg"
  },
  { _id: false },
);

const ImageSchema = new Schema(
  {
    url: { type: String, required: true, maxlength: 500 },
    alt: { type: String, maxlength: 200 },
    sortOrder: { type: Number, default: 0 },
  },
  { _id: false },
);

/**
 * A seller's listing. Each seller lists its own copy of a medicine (its own price, SKU, stock);
 * `masterDrugId` (Phase 6) will link listings of the same medicine for "generic alternatives"
 * and recalls.
 *
 * Stock is NOT edited here: it lives in inventoryBatches (per lot + expiry). `stock.available`
 * is a denormalised sum of sellable batches, refreshed by the inventory service inside the same
 * transaction that changes the batches, so catalog queries stay single-collection.
 *
 * Variants (e.g. pack of 10 vs 100) are separate products sharing a `variantGroupId`.
 */
export const ProductSchema = new Schema(
  {
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller, required: true },
    sku: { type: String, required: true, trim: true, maxlength: 64 },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    slug: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]+$/ },
    genericName: { type: String, trim: true, maxlength: 200 },
    /** Normalised genericName (lower-case, single spaces) for "generic alternatives" lookups. Set by a hook. */
    genericKey: { type: String },
    brandId: { type: Schema.Types.ObjectId, ref: ModelName.Brand },
    /** Denormalised brand name for search and display. */
    brandName: { type: String, trim: true, maxlength: 120 },
    categoryId: { type: Schema.Types.ObjectId, ref: ModelName.Category, required: true },
    /** Category + its ancestors, so filtering on a parent category hits an index. */
    categoryPath: { type: [Schema.Types.ObjectId], default: [] },
    masterDrugId: { type: Schema.Types.ObjectId },
    variantGroupId: { type: Schema.Types.ObjectId },
    variantLabel: { type: String, maxlength: 60 },

    // ---- Drug information ----
    dosageForm: { type: String, enum: DOSAGE_FORMS },
    strength: { type: String, maxlength: 60 },
    packSize: { type: String, maxlength: 60 }, // e.g. "10 tablets", "100 ml"
    manufacturer: { type: String, maxlength: 160 },
    activeIngredients: { type: [ActiveIngredientSchema], default: [] },
    description: { type: String, maxlength: 8000 },
    usage: { type: String, maxlength: 8000 },
    sideEffects: { type: String, maxlength: 8000 },
    contraindications: { type: String, maxlength: 8000 },
    warnings: { type: String, maxlength: 8000 },
    storageConditions: { type: String, maxlength: 1000 },

    // ---- Regulatory flags ----
    isRx: { type: Boolean, required: true, default: false },
    isControlled: { type: Boolean, default: false },
    /** Minimum buyer age in years (0 = no restriction). */
    minAge: { type: Number, default: 0, min: 0, max: 99 },
    coldChain: { type: Boolean, default: false },

    images: { type: [ImageSchema], default: [] },

    // ---- Pricing (integer minor units) ----
    price: moneyField(true),
    compareAtPrice: moneyField(false),
    currency: currencyField,

    stock: {
      available: { type: Number, default: 0, min: 0, validate: integer },
      /** Earliest expiry among sellable batches; drives FEFO and near-expiry badges. */
      nextExpiry: { type: Date },
      lowStockThreshold: { type: Number, default: 10, min: 0 },
    },

    status: { type: String, enum: PRODUCT_STATUSES, required: true, default: ProductStatus.DRAFT },
    /** Set when the product was suspended because its store was suspended; reinstating the store restores it. */
    suspendedWithSeller: { type: Boolean },
    moderation: {
      reviewedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
      reviewedAt: { type: Date },
      note: { type: String, maxlength: 1000 },
    },
    isFeatured: { type: Boolean, default: false },
    tags: { type: [String], default: [] },
    rating: {
      average: { type: Number, default: 0, min: 0, max: 5 },
      count: { type: Number, default: 0 },
    },
    salesCount: { type: Number, default: 0 },
    translations: TranslationsField,
  },
  { collection: 'products', timestamps: true },
);

// Unique SKU and slug per seller.
ProductSchema.index({ sellerId: 1, sku: 1 }, { unique: true });
ProductSchema.index({ sellerId: 1, slug: 1 }, { unique: true });
// Seller dashboard: my products by status.
ProductSchema.index({ sellerId: 1, status: 1, updatedAt: -1 });
// Category browse sorted / filtered by price (status first: only active products are browsed).
ProductSchema.index({ status: 1, categoryPath: 1, price: 1 });
ProductSchema.index({ status: 1, categoryPath: 1, 'rating.average': -1 });
ProductSchema.index({ status: 1, isRx: 1, price: 1 });
// Generic alternatives / recalls.
ProductSchema.index({ masterDrugId: 1, status: 1 }, { partialFilterExpression: { masterDrugId: { $exists: true } } });
ProductSchema.index({ genericKey: 1, status: 1, price: 1 });

ProductSchema.pre('validate', function () {
  this.genericKey = this.genericName ? this.genericName.toLowerCase().replace(/\s+/g, ' ').trim() : undefined;
});
ProductSchema.index({ variantGroupId: 1 }, { partialFilterExpression: { variantGroupId: { $exists: true } } });
// Low-stock alerts.
ProductSchema.index({ sellerId: 1, 'stock.available': 1 });
/**
 * Text index: local/dev fallback for search. Production uses an Atlas Search index
 * (fuzzy + autocomplete) defined in apps/api/src/database/atlas-search.json (Phase 2).
 */
ProductSchema.index(
  { name: 'text', genericName: 'text', brandName: 'text', 'activeIngredients.name': 'text', tags: 'text' },
  { name: 'product_text', weights: { name: 10, genericName: 8, brandName: 6, 'activeIngredients.name': 4, tags: 2 } },
);

export type Product = InferSchemaType<typeof ProductSchema>;
export type ProductDocument = HydratedDocument<Product>;
