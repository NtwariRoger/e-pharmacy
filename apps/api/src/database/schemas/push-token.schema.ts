import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { ModelName } from '../model-names';

/** Web-push / FCM device token of a signed-in user. Stale tokens are removed when the provider rejects them. */
export const PushTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    token: { type: String, required: true, maxlength: 4096 },
    platform: { type: String, enum: ['web', 'android', 'ios'], required: true },
    lastSeenAt: { type: Date, default: () => new Date() },
  },
  { collection: 'pushTokens', timestamps: true },
);

PushTokenSchema.index({ token: 1 }, { unique: true });
PushTokenSchema.index({ userId: 1 });

export type PushToken = InferSchemaType<typeof PushTokenSchema>;
export type PushTokenDocument = HydratedDocument<PushToken>;
