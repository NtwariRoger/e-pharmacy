import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { OTP_PURPOSES } from '@ropharma/shared';

/**
 * One-time codes sent by SMS. Only an HMAC of the code is stored.
 * A TTL index deletes each document automatically when `expiresAt` passes.
 */
export const OtpCodeSchema = new Schema(
  {
    /** Phone number (E.164) or other destination the code was sent to. */
    target: { type: String, required: true },
    purpose: { type: String, enum: OTP_PURPOSES, required: true },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    consumedAt: { type: Date },
    expiresAt: { type: Date, required: true },
    ip: { type: String },
  },
  { collection: 'otpCodes', timestamps: { createdAt: true, updatedAt: false } },
);

// TTL: MongoDB removes the document once expiresAt is in the past (checked every ~60 s).
OtpCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
// Latest code for a destination + purpose; also used for the resend cool-down and hourly limit.
OtpCodeSchema.index({ target: 1, purpose: 1, createdAt: -1 });

export type OtpCode = InferSchemaType<typeof OtpCodeSchema>;
export type OtpCodeDocument = HydratedDocument<OtpCode>;
