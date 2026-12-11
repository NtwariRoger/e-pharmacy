import { z } from 'zod';
import { LANGUAGES } from '../enums';
import { CURRENCY_CODES } from '../money';

/** E.164 phone number, e.g. +250788123456. Clients should normalise before sending. */
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{7,14}$/, 'Phone must be in international format, e.g. +250788123456');

export const emailSchema = z.string().trim().toLowerCase().email().max(254);

/** 10–128 chars, at least one letter and one digit. Length matters more than symbol rules (NIST 800-63B). */
export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a digit');

export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const languageSchema = z.enum(LANGUAGES as [string, ...string[]]);
export const currencySchema = z.enum(CURRENCY_CODES as [string, ...string[]]);

/** [longitude, latitude] — GeoJSON order. */
export const lngLatSchema = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);

export const addressSchema = z.object({
  label: z.string().trim().max(40).optional(),
  recipientName: z.string().trim().min(1).max(120),
  phone: phoneSchema,
  country: z.string().trim().length(2).toUpperCase().default('RW'),
  province: z.string().trim().max(80).optional(),
  district: z.string().trim().max(80).optional(),
  sector: z.string().trim().max(80).optional(),
  cell: z.string().trim().max(80).optional(),
  street: z.string().trim().max(200).optional(),
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(80),
  postalCode: z.string().trim().max(20).optional(),
  instructions: z.string().trim().max(300).optional(),
  location: lngLatSchema.optional(),
  isDefault: z.boolean().optional(),
});
export type AddressInput = z.infer<typeof addressSchema>;

/** Cursor pagination query used by every list endpoint. */
export const cursorPageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});
export type CursorPageQuery = z.infer<typeof cursorPageQuerySchema>;
