import { HydratedDocument, InferSchemaType, Schema } from 'mongoose';
import { currencyField, moneyField, PolygonSchema } from './shared.schemas';

/**
 * Delivery area as a GeoJSON (Multi)Polygon. Finding the zone for an address is one query:
 *   DeliveryZone.findOne({ isActive: true, area: { $geoIntersects: { $geometry: point } } })
 *     .sort({ priority: -1 })
 * Higher priority wins where zones overlap (e.g. "Kigali CBD" inside "Kigali City").
 */
export const DeliveryZoneSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z0-9_-]{2,30}$/ },
    country: { type: String, uppercase: true, minlength: 2, maxlength: 2, default: 'RW' },
    area: { type: PolygonSchema, required: true },
    priority: { type: Number, default: 0 },
    currency: currencyField,
    fee: {
      base: moneyField(true),
      perKm: moneyField(false),
      /** Free delivery above this order subtotal (0 = never free). */
      freeAbove: moneyField(false),
    },
    estimatedMinutes: { min: { type: Number, min: 0 }, max: { type: Number, min: 0 } },
    codEnabled: { type: Boolean, default: true },
    coldChainAvailable: { type: Boolean, default: false },
    scheduledDeliveryEnabled: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
  },
  { collection: 'deliveryZones', timestamps: true },
);

DeliveryZoneSchema.index({ code: 1 }, { unique: true });
DeliveryZoneSchema.index({ area: '2dsphere' });
DeliveryZoneSchema.index({ isActive: 1, priority: -1 });

export type DeliveryZone = InferSchemaType<typeof DeliveryZoneSchema>;
export type DeliveryZoneDocument = HydratedDocument<DeliveryZone>;
