import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';

/**
 * Append-only audit trail: admin actions, logins, Rx decisions, payouts, impersonation...
 * Updates and deletes are blocked at the model level. In production, also give the
 * application's database user insert+find only on this collection (see README "Database users").
 */
export const AuditLogSchema = new Schema(
  {
    /** Dotted verb, e.g. "auth.login", "user.status.update", "prescription.approve". */
    action: { type: String, required: true, maxlength: 100 },
    /** "success" or "failure", so failed logins and denied actions are queryable. */
    outcome: { type: String, enum: ['success', 'failure'], default: 'success' },
    actorId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    actorRole: { type: String },
    /** Set when the action was performed by an admin impersonating `actorId`. */
    impersonatorId: { type: Schema.Types.ObjectId, ref: ModelName.User },
    entityType: { type: String, maxlength: 50 },
    entityId: { type: Schema.Types.ObjectId },
    /** Changed fields only; never secrets or raw health data. */
    changes: { type: Schema.Types.Mixed },
    metadata: { type: Schema.Types.Mixed },
    ip: { type: String },
    userAgent: { type: String, maxlength: 500 },
    requestId: { type: String },
  },
  { collection: 'auditLogs', timestamps: { createdAt: true, updatedAt: false } },
);

AuditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 });
AuditLogSchema.index({ actorId: 1, createdAt: -1 });
AuditLogSchema.index({ action: 1, createdAt: -1 });

const immutable = function () {
  throw new Error('auditLogs are append-only');
};
AuditLogSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne'], immutable);
AuditLogSchema.pre(['deleteOne', 'deleteMany', 'findOneAndDelete'], immutable);

export type AuditLog = InferSchemaType<typeof AuditLogSchema>;
export type AuditLogDocument = HydratedDocument<AuditLog>;
