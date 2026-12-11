import { z } from 'zod';
import { ROLES, Role } from '../rbac';
import { USER_STATUSES } from '../enums';
import { currencySchema, emailSchema, languageSchema, objectIdSchema, phoneSchema } from './common';

export const updateProfileSchema = z.object({
  firstName: z.string().trim().min(1).max(80).optional(),
  lastName: z.string().trim().min(1).max(80).optional(),
  dateOfBirth: z.coerce.date().max(new Date(), 'Date of birth cannot be in the future').optional(),
  language: languageSchema.optional(),
  currency: currencySchema.optional(),
  marketingOptIn: z.boolean().optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

/** Admin: create a staff / pharmacist / rider account. */
export const adminCreateUserSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    role: z.enum(ROLES as [Role, ...Role[]]),
    sellerId: objectIdSchema.optional(),
    extraPermissions: z.array(z.string().max(64)).max(50).optional(),
  })
  .refine((v) => v.email || v.phone, { message: 'Email or phone is required', path: ['email'] });
export type AdminCreateUserInput = z.infer<typeof adminCreateUserSchema>;

export const adminUpdateUserStatusSchema = z.object({
  status: z.enum(USER_STATUSES as [string, ...string[]]),
  reason: z.string().trim().min(3).max(500),
});

export const adminListUsersQuerySchema = z.object({
  role: z.enum(ROLES as [Role, ...Role[]]).optional(),
  status: z.enum(USER_STATUSES as [string, ...string[]]).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(200).optional(),
});
