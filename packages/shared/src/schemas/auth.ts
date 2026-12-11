import { z } from 'zod';
import { OTP_PURPOSES } from '../enums';
import { Role } from '../rbac';
import { emailSchema, languageSchema, passwordSchema, phoneSchema } from './common';

const nameSchema = z.string().trim().min(1).max(80);

export const registerSchema = z
  .object({
    firstName: nameSchema,
    lastName: nameSchema,
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    password: passwordSchema,
    /** Only customer or seller can be chosen at sign-up; staff accounts are created by admins. */
    accountType: z.enum([Role.CUSTOMER, Role.SELLER]).default(Role.CUSTOMER),
    language: languageSchema.optional(),
    /** Required by Rwanda Law 058/2021 / GDPR: explicit consent to Terms and Privacy Policy. */
    acceptTerms: z.literal(true, { errorMap: () => ({ message: 'You must accept the Terms and Privacy Policy' }) }),
    marketingOptIn: z.boolean().default(false),
  })
  .refine((v) => v.email || v.phone, { message: 'Email or phone is required', path: ['email'] });
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  /** Email address or E.164 phone number. */
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** OTP purposes a member of the public may request. Delivery codes etc. are issued server-side only. */
export const PUBLIC_OTP_PURPOSES = ['login', 'reset_password'] as const satisfies readonly (typeof OTP_PURPOSES)[number][];

export const otpRequestSchema = z.object({
  phone: phoneSchema,
  purpose: z.enum(PUBLIC_OTP_PURPOSES).default('login'),
});
export type OtpRequestInput = z.infer<typeof otpRequestSchema>;

export const otpVerifySchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
  /** Used only when the phone has no account yet and a new customer account is created. */
  firstName: nameSchema.optional(),
  lastName: nameSchema.optional(),
  acceptTerms: z.boolean().optional(),
});
export type OtpVerifyInput = z.infer<typeof otpVerifySchema>;

export const googleLoginSchema = z.object({
  /** ID token from Google Identity Services on the client. */
  idToken: z.string().min(20).max(4096),
  acceptTerms: z.boolean().optional(),
});
export type GoogleLoginInput = z.infer<typeof googleLoginSchema>;

export const refreshSchema = z.object({
  /** Optional in the body: web clients send it in the httpOnly cookie instead. */
  refreshToken: z.string().min(20).max(512).optional(),
});

export const twoFactorCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
});

export const twoFactorLoginSchema = z.object({
  challengeToken: z.string().min(20).max(2048),
  code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

export const resetPasswordSchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/),
  newPassword: passwordSchema,
});

/** Shape of the access token payload. */
export interface AccessTokenClaims {
  sub: string;
  role: string;
  sid: string; // refresh-session id, lets us revoke access on logout
  imp?: string; // id of the admin impersonating this user, if any
}

export interface AuthTokens {
  accessToken: string;
  accessTokenExpiresIn: number; // seconds
  refreshToken: string;
  refreshTokenExpiresAt: string; // ISO date
}
