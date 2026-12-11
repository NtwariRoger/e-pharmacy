import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { CURRENCY_CODES, LANGUAGES, ROLES, Role, USER_STATUSES, UserStatus } from '@ropharma/shared';
import { ModelName } from '../model-names';
import { AddressSchema, E164_REGEX } from './shared.schemas';

/** A record of consent (Rwanda Law 058/2021 art. on consent; GDPR art. 7). Never deleted, only revoked. */
const ConsentSchema = new Schema(
  {
    type: { type: String, enum: ['terms', 'privacy', 'marketing', 'health_data'], required: true },
    version: { type: String, required: true },
    grantedAt: { type: Date, required: true },
    revokedAt: { type: Date },
    ip: { type: String },
  },
  { _id: false },
);

export const UserSchema = new Schema(
  {
    firstName: { type: String, required: true, trim: true, maxlength: 80 },
    lastName: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    phone: { type: String, trim: true, match: E164_REGEX },
    /** argon2id hash. Absent for OTP-only or Google-only accounts. Never selected by default. */
    passwordHash: { type: String, select: false },
    googleId: { type: String },
    avatarUrl: { type: String, maxlength: 500 },

    role: { type: String, enum: ROLES, required: true, default: Role.CUSTOMER },
    /** Individually granted permissions on top of the role (see packages/shared/src/rbac.ts). */
    extraPermissions: { type: [String], default: [] },
    /** For seller staff, pharmacists and seller-owned riders: the seller they belong to. */
    sellerId: { type: Schema.Types.ObjectId, ref: ModelName.Seller },

    status: { type: String, enum: USER_STATUSES, required: true, default: UserStatus.ACTIVE },
    statusReason: { type: String, maxlength: 500 },

    emailVerifiedAt: { type: Date },
    phoneVerifiedAt: { type: Date },
    /** Used for age-restricted products. */
    dateOfBirth: { type: Date },

    addresses: {
      type: [AddressSchema],
      default: [],
      validate: { validator: (v: unknown[]) => v.length <= 10, message: 'At most 10 addresses' },
    },

    preferences: {
      language: { type: String, enum: LANGUAGES, default: 'en' },
      currency: { type: String, enum: CURRENCY_CODES, default: 'RWF' },
      marketingOptIn: { type: Boolean, default: false },
    },
    consents: { type: [ConsentSchema], default: [] },

    twoFactor: {
      enabled: { type: Boolean, default: false },
      /** TOTP secret, AES-256-GCM encrypted. */
      secretEnc: { type: String, select: false },
      /** Secret generated during enrolment, promoted to secretEnc once the first code is confirmed. */
      pendingSecretEnc: { type: String, select: false },
      enabledAt: { type: Date },
    },

    security: {
      failedLoginCount: { type: Number, default: 0 },
      lockedUntil: { type: Date },
      passwordChangedAt: { type: Date },
      lastLoginAt: { type: Date },
      lastLoginIp: { type: String },
    },

    /** Set when the user requests account deletion; personal data is anonymised by a job. */
    deletedAt: { type: Date },
  },
  {
    collection: 'users',
    timestamps: true,
    toJSON: {
      versionKey: false,
      transform: (_doc, ret: Record<string, any>) => {
        delete ret.passwordHash;
        if (ret.twoFactor) {
          delete ret.twoFactor.secretEnc;
          delete ret.twoFactor.pendingSecretEnc;
        }
        return ret;
      },
    },
  },
);

// Unique only when present: an OTP-only user has no email, a Google user may have no phone.
UserSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
UserSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });
UserSchema.index({ googleId: 1 }, { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } });
// Admin user lists: filter by role/status, newest first.
UserSchema.index({ role: 1, status: 1, createdAt: -1 });
UserSchema.index({ sellerId: 1, role: 1 }, { partialFilterExpression: { sellerId: { $exists: true } } });

export type User = InferSchemaType<typeof UserSchema>;
export type UserDocument = HydratedDocument<User>;
