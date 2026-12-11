import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';

/**
 * Key/value platform settings managed from the admin panel, e.g.
 *   "payments.mtn_momo"           (secret: API user/key, encrypted)
 *   "commission.default_bps"      1000  (10 %)
 *   "inventory.min_days_to_expiry" 30
 *   "currency.rates"              { USD: 0.00077, ... }
 *   "platform.maintenance_mode"   false
 *
 * Secret values live only in `valueEnc` (AES-256-GCM) and are never returned by the API.
 */
export const SettingSchema = new Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 120, match: /^[a-z0-9_.]+$/ },
    group: { type: String, required: true, maxlength: 50 },
    value: { type: Schema.Types.Mixed },
    isSecret: { type: Boolean, default: false },
    valueEnc: { type: String, select: false },
    description: { type: String, maxlength: 500 },
    updatedBy: { type: Schema.Types.ObjectId, ref: ModelName.User },
  },
  { collection: 'settings', timestamps: true },
);

SettingSchema.index({ key: 1 }, { unique: true });
SettingSchema.index({ group: 1 });

export type Setting = InferSchemaType<typeof SettingSchema>;
export type SettingDocument = HydratedDocument<Setting>;
