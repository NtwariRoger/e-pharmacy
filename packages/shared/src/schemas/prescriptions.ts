import { z } from 'zod';
import { PRESCRIPTION_STATUSES } from '../enums';
import { objectIdSchema } from './common';

/** Accepted upload types (checked again server-side against the file's magic bytes). */
export const PRESCRIPTION_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const PRESCRIPTION_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const PRESCRIPTION_MAX_FILES = 5;

/** Multipart form fields sent alongside the files. */
export const prescriptionUploadSchema = z.object({
  patientName: z.string().trim().min(2).max(160).optional(),
  patientDob: z.coerce.date().max(new Date()).optional(),
  prescriberName: z.string().trim().max(160).optional(),
  prescriberLicense: z.string().trim().max(60).optional(),
  facility: z.string().trim().max(160).optional(),
  issuedAt: z.coerce.date().max(new Date()).optional(),
  customerNote: z.string().trim().max(1000).optional(),
  /** Attach straight away to an order waiting for a prescription. */
  orderId: objectIdSchema.optional(),
});

export const attachPrescriptionSchema = z.object({
  prescriptionId: objectIdSchema,
});

export const prescriptionListQuerySchema = z.object({
  status: z.enum(PRESCRIPTION_STATUSES as [string, ...string[]]).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});

export const rxQueueQuerySchema = z.object({
  /** "mine" = items this pharmacist claimed. */
  scope: z.enum(['open', 'mine']).default('open'),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});

const prescribedItemSchema = z.object({
  productId: objectIdSchema.optional(),
  medicineName: z.string().trim().min(1).max(200),
  strength: z.string().trim().max(60).optional(),
  quantityAllowed: z.number().int().min(1).max(10_000).optional(),
  refillsAllowed: z.number().int().min(0).max(12).default(0),
});

export const rxDecisionSchema = z
  .object({
    subOrderId: objectIdSchema,
    decision: z.enum(['approved', 'rejected', 'clarification_requested']),
    /** Shown to the customer. Required unless approving. */
    reason: z.string().trim().max(500).optional(),
    /** Internal notes (encrypted at rest, never shown to the customer). */
    notes: z.string().trim().max(4000).optional(),
    /** What the prescription allows, captured on approval (enables refills / reuse). */
    items: z.array(prescribedItemSchema).max(30).optional(),
    validUntil: z.coerce.date().optional(),
    /** The pharmacist confirms they saw the interaction warnings shown by the system. */
    acknowledgeWarnings: z.boolean().optional(),
  })
  .refine((d) => d.decision === 'approved' || (d.reason && d.reason.length >= 3), {
    message: 'Give the customer a reason',
    path: ['reason'],
  });
export type RxDecisionInput = z.infer<typeof rxDecisionSchema>;
