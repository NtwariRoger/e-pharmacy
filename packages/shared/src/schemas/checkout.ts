import { z } from 'zod';
import { FULFILLMENT_TYPES, PAYMENT_PROVIDERS } from '../enums';
import { addressSchema, currencySchema, objectIdSchema } from './common';

export const checkoutSchema = z
  .object({
    fulfillmentType: z.enum(FULFILLMENT_TYPES as [string, ...string[]]),
    /** A saved address from the profile... */
    addressId: objectIdSchema.optional(),
    /** ...or a one-off address. Delivery needs a map pin (`location`) to find the zone and distance. */
    address: addressSchema.optional(),
    couponCode: z.string().trim().toUpperCase().max(40).optional(),
    /** Scheduled delivery/pickup time (at least 1 hour, at most 14 days ahead). */
    scheduledFor: z.coerce.date().optional(),
    paymentProvider: z.enum(PAYMENT_PROVIDERS as [string, ...string[]]).optional(),
    customerNote: z.string().trim().max(1000).optional(),
    displayCurrency: currencySchema.optional(),
  })
  .refine((c) => c.fulfillmentType !== 'delivery' || c.addressId || c.address, {
    message: 'A delivery address is required',
    path: ['addressId'],
  })
  .refine(
    (c) => !c.scheduledFor || (c.scheduledFor.getTime() > Date.now() + 3_600_000 && c.scheduledFor.getTime() < Date.now() + 14 * 86_400_000),
    { message: 'Schedule between 1 hour and 14 days from now', path: ['scheduledFor'] },
  );
export type CheckoutInput = z.infer<typeof checkoutSchema>;

/** Placing an order additionally requires a payment method. */
export const placeOrderSchema = checkoutSchema.refine((c) => !!c.paymentProvider, {
  message: 'Choose a payment method',
  path: ['paymentProvider'],
});

export const orderListQuerySchema = z.object({
  status: z.string().max(30).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(300).optional(),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});
