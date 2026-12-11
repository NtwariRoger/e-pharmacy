import { z } from 'zod';
import { PAYMENT_PROVIDERS, PAYMENT_STATUSES, PAYOUT_METHOD_TYPES, PAYOUT_STATUSES } from '../enums';
import { objectIdSchema, phoneSchema } from './common';

/** Online providers a customer can pay with (COD is settled on delivery, not initiated). */
export const ONLINE_PROVIDERS = ['mtn_momo', 'airtel_money', 'stripe', 'flutterwave', 'paypal', 'pesapal', 'dpo'] as const;

export const initiatePaymentSchema = z
  .object({
    orderId: objectIdSchema,
    provider: z.enum(ONLINE_PROVIDERS),
    /** Mobile-money wallet to debit (MoMo / Airtel). Defaults to the account phone. */
    phone: phoneSchema.optional(),
    /** Where hosted checkouts (card / PayPal) send the customer back to. Must be on APP_URL. */
    returnUrl: z.string().url().max(500).optional(),
  })
  .strict();
export type InitiatePaymentInput = z.infer<typeof initiatePaymentSchema>;

export const refundSchema = z.object({
  /** Refund one sub-order (seller-level) or, when absent, the whole order. */
  subOrderId: objectIdSchema.optional(),
  /** Partial amount in minor units; absent = full remaining amount. */
  amount: z.number().int().positive().optional(),
  reason: z.string().trim().min(3).max(500),
});
export type RefundInput = z.infer<typeof refundSchema>;

export const adminPaymentListQuerySchema = z.object({
  status: z.enum(PAYMENT_STATUSES as [string, ...string[]]).optional(),
  provider: z.enum(PAYMENT_PROVIDERS as [string, ...string[]]).optional(),
  orderId: objectIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(300).optional(),
});

// ---- Wallet & payouts ------------------------------------------------------------

export const ledgerQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(300).optional(),
});

export const payoutMethodSchema = z
  .object({
    type: z.enum(PAYOUT_METHOD_TYPES as [string, ...string[]]),
    accountName: z.string().trim().min(2).max(120),
    /** MSISDN for mobile money, account number for banks. Stored encrypted. */
    accountNumber: z.string().trim().min(6).max(34).regex(/^[+\d\s-]+$/, 'Digits only'),
    bankName: z.string().trim().max(120).optional(),
    bankCode: z.string().trim().max(30).optional(),
    isDefault: z.boolean().optional(),
  })
  .refine((m) => m.type !== 'bank' || !!m.bankName, { message: 'Bank name is required', path: ['bankName'] });
export type PayoutMethodInput = z.infer<typeof payoutMethodSchema>;

export const payoutRequestSchema = z.object({
  amount: z.number().int().positive(),
  payoutMethodId: objectIdSchema.optional(),
});

export const payoutListQuerySchema = z.object({
  status: z.enum(PAYOUT_STATUSES as [string, ...string[]]).optional(),
  sellerId: objectIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().max(300).optional(),
});

export const payoutDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  reason: z.string().trim().max(500).optional(),
});

export const payoutCompleteSchema = z.object({
  /** Manual settlement (bank transfer done outside the platform): the bank reference. */
  providerReference: z.string().trim().min(3).max(200).optional(),
  outcome: z.enum(['paid', 'failed']),
  reason: z.string().trim().max(500).optional(),
});
