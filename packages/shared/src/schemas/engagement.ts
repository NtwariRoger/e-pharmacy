import { z } from 'zod';
import { DELIVERY_STATUSES, LANGUAGES } from '../enums';
import { lngLatSchema, objectIdSchema } from './common';

// ---- Delivery ----------------------------------------------------------------------

export const assignRiderSchema = z.object({
  riderId: objectIdSchema,
});

export const riderDeliveryListQuerySchema = z.object({
  status: z.enum(DELIVERY_STATUSES as [string, ...string[]]).optional(),
  scope: z.enum(['active', 'history', 'available']).default('active'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});

export const riderLocationSchema = z.object({
  location: lngLatSchema,
});

export const riderActionSchema = z.object({
  action: z.enum(['accept', 'picked_up', 'in_transit', 'failed', 'returned']),
  reason: z.string().trim().max(500).optional(),
});

/** Proof of delivery: the handover code the customer received by SMS, and/or a photo uploaded separately. */
export const deliverSchema = z.object({
  handoverCode: z.string().regex(/^\d{6}$/).optional(),
  receivedBy: z.string().trim().max(120).optional(),
  /** Rider confirms the cash was collected (cash on delivery). */
  cashCollected: z.boolean().optional(),
});

// ---- Notifications ---------------------------------------------------------------

export const notificationListQuerySchema = z.object({
  unreadOnly: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});

export const pushTokenSchema = z.object({
  token: z.string().min(10).max(4096),
  platform: z.enum(['web', 'android', 'ios']),
});

// ---- Reviews ------------------------------------------------------------------------

export const reviewCreateSchema = z.object({
  productId: objectIdSchema,
  subOrderId: objectIdSchema,
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(120).optional(),
  body: z.string().trim().max(4000).optional(),
});

export const reviewReplySchema = z.object({
  body: z.string().trim().min(2).max(2000),
});

export const reviewListQuerySchema = z.object({
  rating: z.coerce.number().int().min(1).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  cursor: z.string().max(300).optional(),
});

// ---- CMS ----------------------------------------------------------------------------

const localized = z
  .object({ en: z.string().max(100_000), rw: z.string().max(100_000).optional(), fr: z.string().max(100_000).optional() })
  .strict();
const localizedShort = z
  .object({ en: z.string().trim().min(1).max(300), rw: z.string().trim().max(300).optional(), fr: z.string().trim().max(300).optional() })
  .strict();

export const CMS_PAGE_TYPES = ['page', 'blog', 'faq', 'health_tip', 'legal'] as const;

export const cmsPageSchema = z.object({
  type: z.enum(CMS_PAGE_TYPES),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,120}$/),
  title: localizedShort,
  excerpt: localizedShort.optional(),
  /** Markdown. Rendered by the web app with raw HTML disabled (no stored XSS). */
  body: localized,
  coverImageUrl: z.string().url().max(500).optional(),
  tags: z.array(z.string().trim().toLowerCase().max(40)).max(20).default([]),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
  publishedAt: z.coerce.date().optional(),
  seo: z.object({ title: z.string().max(70).optional(), description: z.string().max(160).optional() }).optional(),
  /** FAQ ordering */
  position: z.number().int().min(0).max(10_000).default(0),
});

export const bannerSchema = z.object({
  placement: z.enum(['home_hero', 'home_strip', 'category_top', 'checkout']),
  title: localizedShort,
  subtitle: localizedShort.optional(),
  imageUrl: z.string().url().max(500),
  linkUrl: z.string().max(500).regex(/^(\/|https:\/\/)/, 'Relative path or https URL').optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional(),
  position: z.number().int().min(0).max(1000).default(0),
  isActive: z.boolean().default(true),
});

export const cmsListQuerySchema = z.object({
  type: z.enum(CMS_PAGE_TYPES).optional(),
  tag: z.string().trim().toLowerCase().max(40).optional(),
  lang: z.enum(LANGUAGES as [string, ...string[]]).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});
