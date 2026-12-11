import { Schema } from 'mongoose';
import { CURRENCY_CODES } from '@ropharma/shared';

/**
 * Small embedded sub-documents reused by several collections.
 * Embedding is right here: the data is small, bounded, and always read with its parent.
 */

export const E164_REGEX = /^\+[1-9]\d{7,14}$/;

/** Integer validator for money / quantity fields (minor units, see packages/shared/src/money.ts). */
export const integer = {
  validator: Number.isInteger,
  message: '{PATH} must be an integer',
};

/** Money field: non-negative integer in minor units. */
export const moneyField = (required = true) => ({
  type: Number,
  required,
  min: 0,
  validate: integer,
  default: required ? undefined : 0,
});

export const currencyField = {
  type: String,
  enum: CURRENCY_CODES,
  required: true,
  default: 'RWF',
  uppercase: true,
};

/**
 * GeoJSON Point. Coordinates are [longitude, latitude].
 * There is intentionally no default for `type`: a half-filled point would break the
 * 2dsphere index, so the whole sub-document is either fully present or absent.
 */
export const PointSchema = new Schema(
  {
    type: { type: String, enum: ['Point'], required: true },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (v: number[]) =>
          v.length === 2 && v[0] >= -180 && v[0] <= 180 && v[1] >= -90 && v[1] <= 90,
        message: 'coordinates must be [lng, lat]',
      },
    },
  },
  { _id: false },
);

/** GeoJSON Polygon or MultiPolygon (delivery zones). */
export const PolygonSchema = new Schema(
  {
    type: { type: String, enum: ['Polygon', 'MultiPolygon'], required: true },
    coordinates: { type: Schema.Types.Mixed, required: true },
  },
  { _id: false },
);

/**
 * Postal address. Rwanda uses Province / District / Sector / Cell / Village,
 * so those are first-class optional fields; line1/city keep it usable internationally.
 */
export const AddressSchema = new Schema(
  {
    label: { type: String, trim: true, maxlength: 40 },
    recipientName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, required: true, match: E164_REGEX },
    country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2, default: 'RW' },
    province: { type: String, trim: true, maxlength: 80 },
    district: { type: String, trim: true, maxlength: 80 },
    sector: { type: String, trim: true, maxlength: 80 },
    cell: { type: String, trim: true, maxlength: 80 },
    street: { type: String, trim: true, maxlength: 200 },
    line1: { type: String, required: true, trim: true, maxlength: 200 },
    line2: { type: String, trim: true, maxlength: 200 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    postalCode: { type: String, trim: true, maxlength: 20 },
    instructions: { type: String, trim: true, maxlength: 300 },
    location: { type: PointSchema, required: false },
    isDefault: { type: Boolean, default: false },
  },
  { _id: true, timestamps: false },
);

/** One entry of an append-only status history (orders, sub-orders, deliveries...). */
export const StatusHistorySchema = new Schema(
  {
    status: { type: String, required: true },
    at: { type: Date, required: true, default: () => new Date() },
    by: { type: Schema.Types.ObjectId, ref: 'User' },
    note: { type: String, maxlength: 1000 },
  },
  { _id: false },
);

/** Stored file in S3-compatible storage. We keep the object key, never a public URL. */
export const StoredFileSchema = new Schema(
  {
    key: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true, min: 0 },
    sha256: { type: String },
    uploadedAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

/** Translations for user-facing catalog text, e.g. { rw: { name: '...' }, fr: { name: '...' } }. */
export const TranslationsField = { type: Map, of: Schema.Types.Mixed, default: undefined };
