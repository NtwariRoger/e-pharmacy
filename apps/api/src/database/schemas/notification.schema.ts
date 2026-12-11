import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { NOTIFICATION_CHANNELS } from '@ropharma/shared';
import { ModelName } from '../model-names';

/** One notification sent (or queued) on one channel. In-app notifications are read from here. */
export const NotificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: ModelName.User, required: true },
    channel: { type: String, enum: NOTIFICATION_CHANNELS, required: true },
    /** Template key, e.g. "order.shipped", "prescription.rejected". */
    template: { type: String, required: true, maxlength: 100 },
    title: { type: String, maxlength: 200 },
    body: { type: String, maxlength: 2000 },
    /** Deep-link data, e.g. { orderId }. */
    data: { type: Schema.Types.Mixed },
    status: { type: String, enum: ['queued', 'sent', 'delivered', 'failed'], default: 'queued' },
    error: { type: String, maxlength: 1000 },
    providerMessageId: { type: String },
    sentAt: { type: Date },
    readAt: { type: Date },
    /** Auto-delete after this date (TTL). Defaults to 180 days after creation. */
    expiresAt: { type: Date, default: () => new Date(Date.now() + 180 * 24 * 3600 * 1000) },
  },
  { collection: 'notifications', timestamps: true },
);

// In-app inbox: unread first, newest first.
NotificationSchema.index({ userId: 1, channel: 1, readAt: 1, createdAt: -1 });
NotificationSchema.index({ status: 1, createdAt: 1 });
NotificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type Notification = InferSchemaType<typeof NotificationSchema>;
export type NotificationDocument = HydratedDocument<Notification>;
