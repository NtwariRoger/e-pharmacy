import { z } from 'zod';
import { DOSAGE_FORMS } from '../enums';
import { currencySchema, objectIdSchema } from './common';

const slug = z.string().trim().toLowerCase().max(120).regex(/^[a-z0-9-]+$/, 'Invalid slug');
const boolString = z.enum(['true', 'false']).transform((v) => v === 'true');
const money = z.number().int('Amounts are integers in the minor unit').min(0);
const text = (max: number) => z.string().trim().max(max);

// ---------------------------------------------------------------- browse / search

export const PRODUCT_SORTS = ['relevance', 'popular', 'newest', 'price_asc', 'price_desc', 'rating'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const productListQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  category: slug.optional(),
  brand: slug.optional(),
  seller: slug.optional(),
  rx: boolString.optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  inStock: boolString.optional(),
  sort: z.enum(PRODUCT_SORTS).optional(),
  /** Display currency for `displayPrice` (charges are always in the product currency). */
  currency: currencySchema.optional(),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  cursor: z.string().max(300).optional(),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

export const autocompleteQuerySchema = z.object({
  q: z.string().trim().min(2).max(60),
  limit: z.coerce.number().int().min(1).max(10).default(8),
});

// ---------------------------------------------------------------- categories & brands

export const categoryCreateSchema = z.object({
  name: text(120).min(1),
  slug,
  parentId: objectIdSchema.nullable().optional(),
  description: text(2000).optional(),
  imageUrl: z.string().url().max(500).optional(),
  icon: text(60).optional(),
  sortOrder: z.number().int().default(0),
  isActive: z.boolean().default(true),
  rxByDefault: z.boolean().default(false),
  commissionBps: z.number().int().min(0).max(10000).optional(),
  vatBps: z.number().int().min(0).max(10000).optional(),
});
export const categoryUpdateSchema = categoryCreateSchema.partial();
export type CategoryCreateInput = z.infer<typeof categoryCreateSchema>;

export const brandCreateSchema = z.object({
  name: text(120).min(1),
  slug,
  manufacturer: text(160).optional(),
  countryOfOrigin: z.string().length(2).toUpperCase().optional(),
  logoUrl: z.string().url().max(500).optional(),
  isActive: z.boolean().default(true),
});
export const brandUpdateSchema = brandCreateSchema.partial();

// ---------------------------------------------------------------- seller products

const productBaseSchema = z.object({
    sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, 'SKU may contain letters, digits, . _ -'),
    name: text(200).min(2),
    genericName: text(200).optional(),
    brandId: objectIdSchema.optional(),
    categoryId: objectIdSchema,
    dosageForm: z.enum(DOSAGE_FORMS as [string, ...string[]]).optional(),
    strength: text(60).optional(),
    packSize: text(60).optional(),
    manufacturer: text(160).optional(),
    activeIngredients: z.array(z.object({ name: text(160).min(1), strength: text(60).optional() })).max(20).default([]),
    description: text(8000).optional(),
    usage: text(8000).optional(),
    sideEffects: text(8000).optional(),
    contraindications: text(8000).optional(),
    warnings: text(8000).optional(),
    storageConditions: text(1000).optional(),
    /** Omit to inherit the category default (e.g. "Prescription Medicines" → Rx). */
    isRx: z.boolean().optional(),
    isControlled: z.boolean().default(false),
    minAge: z.number().int().min(0).max(99).default(0),
    coldChain: z.boolean().default(false),
    images: z.array(z.object({ url: z.string().url().max(500), alt: text(200).optional() })).max(10).default([]),
    price: money.min(1),
    compareAtPrice: money.optional(),
    lowStockThreshold: z.number().int().min(0).max(100000).optional(),
    tags: z.array(text(40).min(1)).max(20).default([]),
    variantGroupId: objectIdSchema.optional(),
    variantLabel: text(60).optional(),
});

export const productCreateSchema = productBaseSchema.refine(
  (p) => p.compareAtPrice === undefined || p.compareAtPrice > p.price,
  { message: 'compareAtPrice must be higher than price', path: ['compareAtPrice'] },
);
export type ProductCreateInput = z.infer<typeof productCreateSchema>;

/** Every field optional on update (defaults don't apply to omitted fields); SKU is immutable. */
export const productUpdateSchema = productBaseSchema.partial().omit({ sku: true });
export type ProductUpdateInput = z.infer<typeof productUpdateSchema>;

export const sellerProductListQuerySchema = z.object({
  status: z.string().max(30).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(300).optional(),
});

export const moderateProductSchema = z.object({
  decision: z.enum(['approve', 'reject', 'suspend']),
  note: text(1000).optional(),
});

// ---------------------------------------------------------------- inventory

export const batchCreateSchema = z
  .object({
    batchNumber: z.string().trim().min(1).max(64),
    expiryDate: z.coerce.date(),
    manufactureDate: z.coerce.date().optional(),
    quantity: z.number().int().min(1).max(1_000_000),
    costPrice: money.optional(),
    supplier: text(160).optional(),
  })
  .refine((b) => b.expiryDate > new Date(), { message: 'Batch is already expired', path: ['expiryDate'] })
  .refine((b) => !b.manufactureDate || b.manufactureDate < b.expiryDate, {
    message: 'Manufacture date must be before expiry',
    path: ['manufactureDate'],
  });
export type BatchCreateInput = z.infer<typeof batchCreateSchema>;

export const batchAdjustSchema = z.object({
  /** Positive to add stock found/returned, negative for damage/loss. */
  delta: z.number().int().refine((v) => v !== 0, 'delta cannot be 0'),
  reason: text(300).min(3),
});

export const batchStatusSchema = z.object({
  status: z.enum(['active', 'quarantined', 'recalled']),
  reason: text(300).min(3),
});

// ---------------------------------------------------------------- cart

export const cartAddSchema = z.object({
  productId: objectIdSchema,
  quantity: z.number().int().min(1).max(999).default(1),
});
export const cartUpdateSchema = z.object({
  /** 0 removes the line. */
  quantity: z.number().int().min(0).max(999),
});
export const cartMergeSchema = z.object({ guestId: z.string().uuid() });
