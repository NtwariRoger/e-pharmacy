import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { PAYOUT_METHOD_TYPES, SELLER_STATUSES, SELLER_TYPES, SellerStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { AddressSchema, E164_REGEX, PointSchema, StoredFileSchema } from './shared.schemas';

const KycDocumentSchema = new Schema(
  {
    type: {
      type: String,
      enum: ['business_registration', 'pharmacy_license', 'pharmacist_license', 'tin_certificate', 'owner_id', 'other'],
      required: true,
    },
    file: { type: StoredFileSchema, required: true },
    status: { type: String, enum: ['pending', 'accepted', 'rejected'], default: 'pending' },
    note: { type: String, maxlength: 500 },
  },
  { _id: true },
);

/** Where the seller's earnings are paid. Account numbers are encrypted (AES-256-GCM). */
const PayoutMethodSchema = new Schema(
  {
    type: { type: String, enum: PAYOUT_METHOD_TYPES, required: true },
    accountName: { type: String, required: true, maxlength: 120 },
    accountNumberEnc: { type: String, required: true, select: false },
    /** Last 4 digits only, for display. */
    accountNumberLast4: { type: String, maxlength: 4 },
    bankName: { type: String, maxlength: 120 },
    bankCode: { type: String, maxlength: 30 },
    isDefault: { type: Boolean, default: false },
    verifiedAt: { type: Date },
  },
  { _id: true },
);

/**
 * A pharmacy or medical supplier. Owned by one user (role "seller"); staff, pharmacists and
 * riders link back via User.sellerId. Cannot list products until status = approved.
 */
export const SellerSchema = new Schema(
  {
    ownerUserId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    type: { type: String, enum: SELLER_TYPES, required: true },
    businessName: { type: String, required: true, trim: true, maxlength: 160 },
    slug: { type: String, required: true, lowercase: true, trim: true, match: /^[a-z0-9-]+$/ },
    description: { type: String, maxlength: 4000 },
    logoUrl: { type: String, maxlength: 500 },
    bannerUrl: { type: String, maxlength: 500 },
    contact: {
      email: { type: String, lowercase: true, trim: true },
      phone: { type: String, match: E164_REGEX },
    },
    address: { type: AddressSchema },
    /** Pharmacy location, for "nearby pharmacies" and delivery distance. */
    location: { type: PointSchema },
    openingHours: { type: Schema.Types.Mixed },

    // ---- KYC / regulatory ----
    tin: { type: String, trim: true, maxlength: 30 },
    businessRegistrationNumber: { type: String, trim: true, maxlength: 60 },
    license: {
      number: { type: String, trim: true, maxlength: 60 },
      issuer: { type: String, default: 'Rwanda FDA' },
      issuedAt: { type: Date },
      expiresAt: { type: Date },
    },
    supervisingPharmacist: {
      fullName: { type: String, maxlength: 160 },
      licenseNumber: { type: String, maxlength: 60 },
      phone: { type: String, match: E164_REGEX },
      userId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    },
    kycDocuments: { type: [KycDocumentSchema], default: [] },
    payoutMethods: { type: [PayoutMethodSchema], default: [] },

    status: { type: String, enum: SELLER_STATUSES, required: true, default: SellerStatus.DRAFT },
    statusReason: { type: String, maxlength: 1000 },
    submittedAt: { type: Date },
    reviewedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
    reviewedAt: { type: Date },

    /** Overrides the category / global commission when set (basis points). */
    commissionBps: { type: Number, min: 0, max: 10000 },
    settings: {
      pickupEnabled: { type: Boolean, default: true },
      deliveryEnabled: { type: Boolean, default: true },
      autoAcceptOrders: { type: Boolean, default: false },
    },
    rating: {
      average: { type: Number, default: 0, min: 0, max: 5 },
      count: { type: Number, default: 0 },
    },
  },
  { collection: 'sellers', timestamps: true },
);

SellerSchema.index({ slug: 1 }, { unique: true });
SellerSchema.index({ ownerUserId: 1 }, { unique: true });
SellerSchema.index({ status: 1, createdAt: -1 });
SellerSchema.index({ location: '2dsphere' });
// Licence-expiry alerts for admins and compliance.
SellerSchema.index({ 'license.expiresAt': 1 }, { partialFilterExpression: { status: SellerStatus.APPROVED } });
SellerSchema.index({ 'license.number': 1 }, { unique: true, partialFilterExpression: { 'license.number': { $type: 'string' } } });

export type Seller = InferSchemaType<typeof SellerSchema>;
export type SellerDocument = HydratedDocument<Seller>;
