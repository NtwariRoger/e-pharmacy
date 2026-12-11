import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { PRESCRIPTION_STATUSES, PrescriptionStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { integer, StoredFileSchema } from './shared.schemas';

/**
 * Every pharmacist decision, append-only (spec §6: audit trail with pharmacist ID + timestamp).
 * Free-text notes may contain health data, so they are encrypted.
 */
const PrescriptionReviewSchema = new Schema(
  {
    pharmacistId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller },
    subOrderId: { type: Schema.Types.ObjectId, ref: ModelName.SubOrder },
    decision: { type: String, enum: ['approved', 'rejected', 'clarification_requested'], required: true },
    reason: { type: String, maxlength: 500 }, // shown to the customer
    notesEnc: { type: String }, // internal pharmacist notes, encrypted
    interactionWarnings: { type: [String], default: [] },
    at: { type: Date, required: true, default: () => new Date() },
  },
  { _id: true },
);

const PrescribedItemSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: ModelName.Product },
    medicineName: { type: String, required: true, maxlength: 200 },
    strength: { type: String, maxlength: 60 },
    quantityAllowed: { type: Number, min: 1, validate: integer },
    refillsAllowed: { type: Number, default: 0, min: 0 },
    refillsUsed: { type: Number, default: 0, min: 0 },
  },
  { _id: true },
);

/**
 * Uploaded prescription (image/PDF). Files live in a private S3 bucket with server-side
 * encryption, and are only served through short-lived signed URLs to the owner, the reviewing
 * pharmacist and admins with `prescriptions:read_all` (Phase 4).
 * Patient identifiers are encrypted at the application level.
 */
export const PrescriptionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    files: {
      type: [StoredFileSchema],
      validate: { validator: (v: unknown[]) => v.length >= 1 && v.length <= 5, message: '1 to 5 files' },
    },
    patientNameEnc: { type: String },
    patientDobEnc: { type: String },
    prescriber: {
      name: { type: String, maxlength: 160 },
      licenseNumber: { type: String, maxlength: 60 },
      facility: { type: String, maxlength: 160 },
    },
    issuedAt: { type: Date },
    /** After this date the prescription can no longer be reused (default: issuedAt + 6 months). */
    validUntil: { type: Date },
    items: { type: [PrescribedItemSchema], default: [] },

    status: { type: String, enum: PRESCRIPTION_STATUSES, required: true, default: PrescriptionStatus.PENDING },
    /** Latest customer-facing reason (rejection / clarification). */
    statusReason: { type: String, maxlength: 500 },
    reviews: { type: [PrescriptionReviewSchema], default: [] },
    /** Pharmacist currently holding the item in their queue (soft lock). */
    claimedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
    claimedAt: { type: Date },
    orderIds: { type: [Schema.Types.ObjectId], ref: ModelName.Order, default: [] },
    customerNote: { type: String, maxlength: 1000 },
  },
  { collection: 'prescriptions', timestamps: true },
);

PrescriptionSchema.index({ userId: 1, status: 1, validUntil: -1 });
// Review queue: oldest pending first.
PrescriptionSchema.index({ status: 1, createdAt: 1 });
PrescriptionSchema.index({ 'reviews.pharmacistId': 1, 'reviews.at': -1 });
PrescriptionSchema.index({ orderIds: 1 });

export type Prescription = InferSchemaType<typeof PrescriptionSchema>;
export type PrescriptionDocument = HydratedDocument<Prescription>;
