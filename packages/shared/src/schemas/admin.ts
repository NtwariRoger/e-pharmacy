import { z } from 'zod';
import { COUPON_TYPES, ORDER_STATUSES, PAYMENT_PROVIDERS, PAYMENT_STATUSES } from '../enums';
import { CURRENCY_CODES } from '../money';
import { lngLatSchema, objectIdSchema } from './common';

export const adminOrderListQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES as [string, ...string[]]).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES as [string, ...string[]]).optional(),
  provider: z.enum(PAYMENT_PROVIDERS as [string, ...string[]]).optional(),
  userId: objectIdSchema.optional(),
  sellerId: objectIdSchema.optional(),
  /** Order number (exact) */
  q: z.string().trim().max(40).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(300).optional(),
});

export const adminCancelOrderSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  /** For paid orders: refund the customer as part of the cancellation. */
  refund: z.boolean().default(true),
});

export const disputeSchema = z.object({
  subOrderId: objectIdSchema,
  reason: z.string().trim().min(3).max(1000),
});
export const disputeResolutionSchema = z.object({
  resolution: z.enum(['refund_customer', 'release_to_seller']),
  amount: z.number().int().positive().optional(),
  note: z.string().trim().min(3).max(1000),
});

/** Admin-editable platform settings (keys mirror the API's SETTING_DEFAULTS). */
export const settingsUpdateSchema = z
  .object({
    'commission.default_bps': z.number().int().min(0).max(5_000),
    'tax.vat_bps': z.number().int().min(0).max(5_000),
    'inventory.min_days_to_expiry': z.number().int().min(0).max(365),
    'inventory.near_expiry_alert_days': z.number().int().min(1).max(730),
    'rx.controlled_substances_policy': z.enum(['block', 'extra_verification']),
    'rx.prescription_validity_days': z.number().int().min(1).max(730),
    'payments.cod_enabled': z.boolean(),
    'payments.escrow_release_days_after_delivery': z.number().int().min(0).max(60),
    'payouts.min_amount': z.number().int().min(0),
    'currency.rates': z.object({ base: z.enum(CURRENCY_CODES as [string, ...string[]]) }).catchall(z.number().positive()),
    'platform.maintenance_mode': z.boolean(),
  })
  .partial()
  .strict();

/** Gateway credentials typed in the admin panel. Stored encrypted; never returned in clear. */
export const paymentGatewaySettingsSchema = z.object({
  provider: z.enum(PAYMENT_PROVIDERS as [string, ...string[]]),
  enabled: z.boolean(),
  /** Key/value credentials, e.g. { subscriptionKey, apiUser, apiKey }. Empty string = keep current. */
  credentials: z.record(z.string().max(60), z.string().max(4000)).default({}),
});

const polygonSchema = z.object({
  type: z.literal('Polygon'),
  coordinates: z.array(z.array(lngLatSchema).min(4)).min(1),
});

export const deliveryZoneSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,30}$/),
  area: polygonSchema,
  priority: z.number().int().min(0).max(1000).default(0),
  currency: z.enum(CURRENCY_CODES as [string, ...string[]]).default('RWF'),
  fee: z.object({
    base: z.number().int().min(0),
    perKm: z.number().int().min(0).default(0),
    freeAbove: z.number().int().min(0).default(0),
  }),
  estimatedMinutes: z.object({ min: z.number().int().min(0), max: z.number().int().min(0) }).optional(),
  codEnabled: z.boolean().default(true),
  coldChainAvailable: z.boolean().default(false),
  scheduledDeliveryEnabled: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export const couponSchema = z
  .object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,40}$/),
    description: z.string().trim().max(300).optional(),
    type: z.enum(COUPON_TYPES as [string, ...string[]]),
    /** percent: basis points; fixed: minor units; free_delivery: ignored. */
    value: z.number().int().min(0),
    maxDiscountAmount: z.number().int().min(0).default(0),
    minOrderAmount: z.number().int().min(0).default(0),
    currency: z.enum(CURRENCY_CODES as [string, ...string[]]).default('RWF'),
    startsAt: z.coerce.date(),
    endsAt: z.coerce.date(),
    usageLimit: z.number().int().positive().optional(),
    perUserLimit: z.number().int().positive().default(1),
    firstOrderOnly: z.boolean().default(false),
    sellerId: objectIdSchema.optional(),
    categoryIds: z.array(objectIdSchema).max(50).default([]),
    productIds: z.array(objectIdSchema).max(200).default([]),
    /** Rx items are excluded from promotions unless explicitly allowed. */
    appliesToRx: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .refine((c) => c.type !== 'percent' || (c.value > 0 && c.value <= 10_000), { message: 'Percent is 1–10000 bps', path: ['value'] })
  .refine((c) => c.startsAt < c.endsAt, { message: 'End must be after start', path: ['endsAt'] });

export const recallSchema = z.object({
  productId: objectIdSchema,
  batchNumbers: z.array(z.string().trim().min(1).max(60)).min(1).max(100),
  reason: z.string().trim().min(5).max(1000),
  /** Also take the whole product off sale. */
  suspendProduct: z.boolean().default(false),
  notifyCustomers: z.boolean().default(true),
});

export const reportQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  groupBy: z.enum(['day', 'week', 'month']).default('day'),
  sellerId: objectIdSchema.optional(),
  format: z.enum(['json', 'csv']).default('json'),
});

export const auditQuerySchema = z.object({
  action: z.string().trim().max(100).optional(),
  actorId: objectIdSchema.optional(),
  entityType: z.string().trim().max(50).optional(),
  entityId: objectIdSchema.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(300).optional(),
});

export const reviewModerationSchema = z.object({
  status: z.enum(['published', 'hidden', 'flagged']),
  note: z.string().trim().max(500).optional(),
});
