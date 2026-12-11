import { z } from 'zod';
import { ORDER_STATUSES, SELLER_STATUSES, SELLER_TYPES } from '../enums';
import { Role } from '../rbac';
import { addressSchema, emailSchema, lngLatSchema, objectIdSchema, passwordSchema, phoneSchema } from './common';

const KYC_DOC_TYPES = ['business_registration', 'pharmacy_license', 'pharmacist_license', 'tin_certificate', 'owner_id', 'other'] as const;
export { KYC_DOC_TYPES };

/** Store profile: created by a seller-role user, editable until submitted (regulated fields lock once approved). */
export const sellerProfileSchema = z.object({
  type: z.enum(SELLER_TYPES as [string, ...string[]]),
  businessName: z.string().trim().min(2).max(160),
  description: z.string().trim().max(4000).optional(),
  contactEmail: emailSchema.optional(),
  contactPhone: phoneSchema,
  address: addressSchema,
  location: lngLatSchema,
  openingHours: z
    .record(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']), z.string().regex(/^(closed|\d{2}:\d{2}-\d{2}:\d{2})$/))
    .optional(),
  tin: z.string().trim().regex(/^\d{9}$/, 'Rwanda TIN has 9 digits').optional(),
  businessRegistrationNumber: z.string().trim().max(60).optional(),
  licenseNumber: z.string().trim().min(3).max(60).optional(),
  licenseIssuedAt: z.coerce.date().optional(),
  licenseExpiresAt: z.coerce.date().optional(),
  supervisingPharmacist: z
    .object({
      fullName: z.string().trim().min(2).max(160),
      licenseNumber: z.string().trim().min(3).max(60),
      phone: phoneSchema.optional(),
    })
    .optional(),
});
export type SellerProfileInput = z.infer<typeof sellerProfileSchema>;
export const sellerProfileUpdateSchema = sellerProfileSchema.partial();

export const sellerSettingsSchema = z.object({
  pickupEnabled: z.boolean().optional(),
  deliveryEnabled: z.boolean().optional(),
  autoAcceptOrders: z.boolean().optional(),
});

export const kycUploadSchema = z.object({
  type: z.enum(KYC_DOC_TYPES),
});

/** Store staff created by the owner: pharmacists (Rx review) and seller-run riders. */
export const staffCreateSchema = z
  .object({
    role: z.enum([Role.PHARMACIST, Role.RIDER, Role.SELLER]),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    password: passwordSchema,
  })
  .refine((s) => s.email || s.phone, { message: 'Email or phone is required', path: ['email'] });

export const sellerOrderListQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES as [string, ...string[]]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(300).optional(),
});

/** Seller actions on a sub-order; the API enforces which transitions are legal. */
export const sellerOrderActionSchema = z.object({
  /**
   * accept → PROCESSING; reject → REJECTED (+refund); ready_for_pickup → READY_FOR_PICKUP (delivery
   * orders are handed to the rider pool); ship → SHIPPED with a third-party courier;
   * picked_up_by_customer / courier_delivered → DELIVERED (needs the customer's handover code).
   */
  action: z.enum(['accept', 'reject', 'ready_for_pickup', 'ship', 'picked_up_by_customer', 'courier_delivered']),
  reason: z.string().trim().max(500).optional(),
  note: z.string().trim().max(1000).optional(),
  handoverCode: z.string().regex(/^\d{6}$/).optional(),
  /** Cash on delivery: the pharmacy confirms it received the cash. */
  cashCollected: z.boolean().optional(),
  /** "ship" with a third-party courier. */
  courier: z
    .object({
      name: z.string().trim().min(2).max(80),
      trackingNumber: z.string().trim().max(100).optional(),
      trackingUrl: z.string().url().max(500).optional(),
    })
    .optional(),
});
export type SellerOrderAction = z.infer<typeof sellerOrderActionSchema>;

export const salesReportQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  groupBy: z.enum(['day', 'week', 'month']).default('day'),
});

// ---- Admin side ----

export const adminSellerListQuerySchema = z.object({
  status: z.enum(SELLER_STATUSES as [string, ...string[]]).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(300).optional(),
});

export const sellerDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject', 'suspend', 'reinstate']),
    reason: z.string().trim().max(1000).optional(),
    commissionBps: z.number().int().min(0).max(10_000).nullable().optional(),
    /** Per-document verdicts. */
    documents: z.array(z.object({ id: objectIdSchema, status: z.enum(['accepted', 'rejected']), note: z.string().max(500).optional() })).optional(),
  })
  .refine((d) => d.decision === 'approve' || d.decision === 'reinstate' || (d.reason && d.reason.length >= 3), {
    message: 'A reason is required',
    path: ['reason'],
  });
