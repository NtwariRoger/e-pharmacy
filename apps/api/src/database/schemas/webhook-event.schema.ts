import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { PAYMENT_PROVIDERS } from '@ropharma/shared';

/**
 * Every verified webhook we accepted, keyed by (provider, eventId). The unique index is the
 * duplicate-delivery guard: providers retry webhooks, and a retried event must never credit an
 * order twice. Kept 90 days for support / reconciliation, then removed by the TTL index.
 */
export const WebhookEventSchema = new Schema(
  {
    provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
    eventId: { type: String, required: true, maxlength: 200 },
    type: { type: String, maxlength: 100 },
    paymentId: { type: Schema.Types.ObjectId },
    outcome: { type: String, enum: ['processed', 'ignored', 'failed'], default: 'processed' },
    error: { type: String, maxlength: 1000 },
    /** Sanitised payload (no card data, no secrets). */
    payload: { type: Schema.Types.Mixed },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 90 * 86_400_000) },
  },
  { collection: 'webhookEvents', timestamps: { createdAt: true, updatedAt: false } },
);

WebhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
WebhookEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type WebhookEvent = InferSchemaType<typeof WebhookEventSchema>;
export type WebhookEventDocument = HydratedDocument<WebhookEvent>;
