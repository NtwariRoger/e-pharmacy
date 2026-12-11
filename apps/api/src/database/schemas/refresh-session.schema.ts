import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';

/**
 * A login session backed by a rotating refresh token.
 *
 * - Only an HMAC of the current refresh token is stored.
 * - Each refresh issues a new token and records the previous hash. If a previous (already
 *   rotated) token is presented again, the token was stolen: the whole session is revoked
 *   ("refresh token reuse detection", OAuth 2.0 Security BCP §4.14).
 * - TTL index deletes expired sessions automatically.
 */
export const RefreshSessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    tokenHash: { type: String, required: true },
    previousTokenHashes: { type: [String], default: [], select: false },
    /** Set when an admin impersonates this user. */
    impersonatorId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    ip: { type: String },
    userAgent: { type: String, maxlength: 500 },
    lastUsedAt: { type: Date, default: () => new Date() },
    revokedAt: { type: Date },
    revokedReason: { type: String },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'refreshSessions', timestamps: true },
);

RefreshSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
RefreshSessionSchema.index({ tokenHash: 1 }, { unique: true });
RefreshSessionSchema.index({ previousTokenHashes: 1 });
RefreshSessionSchema.index({ userId: 1, revokedAt: 1 });

export type RefreshSession = InferSchemaType<typeof RefreshSessionSchema>;
export type RefreshSessionDocument = HydratedDocument<RefreshSession>;
