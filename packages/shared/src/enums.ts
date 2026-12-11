/**
 * Domain enums shared by API and web. Kept as `as const` objects (not TS enums) so
 * they are plain JS at runtime and can be passed straight into Mongoose `enum:` and Zod.
 */

const values = <T extends Record<string, string>>(o: T) => Object.values(o) as T[keyof T][];

export const UserStatus = {
  ACTIVE: 'active',
  PENDING_VERIFICATION: 'pending_verification',
  SUSPENDED: 'suspended',
  BANNED: 'banned',
  DELETED: 'deleted',
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];
export const USER_STATUSES = values(UserStatus);

export const SellerType = { PHARMACY: 'pharmacy', SUPPLIER: 'supplier' } as const;
export type SellerType = (typeof SellerType)[keyof typeof SellerType];
export const SELLER_TYPES = values(SellerType);

export const SellerStatus = {
  DRAFT: 'draft', // KYC not yet submitted
  PENDING_REVIEW: 'pending_review',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  SUSPENDED: 'suspended',
} as const;
export type SellerStatus = (typeof SellerStatus)[keyof typeof SellerStatus];
export const SELLER_STATUSES = values(SellerStatus);

export const ProductStatus = {
  DRAFT: 'draft',
  PENDING_REVIEW: 'pending_review',
  ACTIVE: 'active',
  REJECTED: 'rejected',
  SUSPENDED: 'suspended',
  RECALLED: 'recalled',
  ARCHIVED: 'archived',
} as const;
export type ProductStatus = (typeof ProductStatus)[keyof typeof ProductStatus];
export const PRODUCT_STATUSES = values(ProductStatus);

export const DosageForm = {
  TABLET: 'tablet',
  CAPSULE: 'capsule',
  SYRUP: 'syrup',
  SUSPENSION: 'suspension',
  INJECTION: 'injection',
  CREAM: 'cream',
  OINTMENT: 'ointment',
  GEL: 'gel',
  DROPS: 'drops',
  INHALER: 'inhaler',
  SPRAY: 'spray',
  SUPPOSITORY: 'suppository',
  POWDER: 'powder',
  PATCH: 'patch',
  DEVICE: 'device',
  OTHER: 'other',
} as const;
export type DosageForm = (typeof DosageForm)[keyof typeof DosageForm];
export const DOSAGE_FORMS = values(DosageForm);

export const BatchStatus = {
  ACTIVE: 'active',
  EXPIRED: 'expired',
  RECALLED: 'recalled',
  QUARANTINED: 'quarantined',
  DEPLETED: 'depleted',
} as const;
export type BatchStatus = (typeof BatchStatus)[keyof typeof BatchStatus];
export const BATCH_STATUSES = values(BatchStatus);

/** Spec §4: Placed → Paid → Rx Verified → Processing → Shipped → Delivered. */
export const OrderStatus = {
  PLACED: 'placed',
  AWAITING_PAYMENT: 'awaiting_payment',
  PAID: 'paid',
  AWAITING_RX: 'awaiting_rx',
  RX_VERIFIED: 'rx_verified',
  PROCESSING: 'processing',
  READY_FOR_PICKUP: 'ready_for_pickup',
  SHIPPED: 'shipped',
  DELIVERED: 'delivered',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  REJECTED: 'rejected',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partially_refunded',
  DISPUTED: 'disputed',
} as const;
export type OrderStatus = (typeof OrderStatus)[keyof typeof OrderStatus];
export const ORDER_STATUSES = values(OrderStatus);

export const FulfillmentType = { DELIVERY: 'delivery', PICKUP: 'pickup' } as const;
export type FulfillmentType = (typeof FulfillmentType)[keyof typeof FulfillmentType];
export const FULFILLMENT_TYPES = values(FulfillmentType);

export const PaymentProvider = {
  MTN_MOMO: 'mtn_momo',
  AIRTEL_MONEY: 'airtel_money',
  STRIPE: 'stripe',
  FLUTTERWAVE: 'flutterwave',
  PAYPAL: 'paypal',
  PESAPAL: 'pesapal',
  DPO: 'dpo',
  COD: 'cod',
} as const;
export type PaymentProvider = (typeof PaymentProvider)[keyof typeof PaymentProvider];
export const PAYMENT_PROVIDERS = values(PaymentProvider);

export const PaymentStatus = {
  PENDING: 'pending',
  PROCESSING: 'processing',
  SUCCESSFUL: 'successful',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partially_refunded',
  REVERSED: 'reversed',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];
export const PAYMENT_STATUSES = values(PaymentStatus);

export const TransactionType = {
  CHARGE: 'charge',
  REFUND: 'refund',
  PAYOUT: 'payout',
  REVERSAL: 'reversal',
} as const;
export type TransactionType = (typeof TransactionType)[keyof typeof TransactionType];
export const TRANSACTION_TYPES = values(TransactionType);

export const WalletOwnerType = { SELLER: 'seller', PLATFORM: 'platform', RIDER: 'rider' } as const;
export type WalletOwnerType = (typeof WalletOwnerType)[keyof typeof WalletOwnerType];
export const WALLET_OWNER_TYPES = values(WalletOwnerType);

/**
 * Balance buckets of a wallet. Escrowed money sits in `pending` until delivery is confirmed.
 * `due` is what a seller owes the platform (commission on cash-on-delivery orders, refunds after
 * escrow release); it is netted against `available` before any payout.
 */
export const WalletBucket = { AVAILABLE: 'available', PENDING: 'pending', RESERVED: 'reserved', DUE: 'due' } as const;
export type WalletBucket = (typeof WalletBucket)[keyof typeof WalletBucket];
export const WALLET_BUCKETS = values(WalletBucket);

export const LedgerEntryType = {
  ESCROW_HOLD: 'escrow_hold',
  ESCROW_RELEASE: 'escrow_release',
  COMMISSION: 'commission',
  PAYOUT_RESERVE: 'payout_reserve',
  PAYOUT_SETTLED: 'payout_settled',
  PAYOUT_RELEASED: 'payout_released',
  REFUND: 'refund',
  COD_COMMISSION_DUE: 'cod_commission_due',
  DUE_SETTLEMENT: 'due_settlement',
  ADJUSTMENT: 'adjustment',
} as const;
export type LedgerEntryType = (typeof LedgerEntryType)[keyof typeof LedgerEntryType];
export const LEDGER_ENTRY_TYPES = values(LedgerEntryType);

export const PayoutMethodType = { MTN_MOMO: 'mtn_momo', AIRTEL_MONEY: 'airtel_money', BANK: 'bank' } as const;
export type PayoutMethodType = (typeof PayoutMethodType)[keyof typeof PayoutMethodType];
export const PAYOUT_METHOD_TYPES = values(PayoutMethodType);

export const PayoutStatus = {
  REQUESTED: 'requested',
  APPROVED: 'approved',
  PROCESSING: 'processing',
  PAID: 'paid',
  FAILED: 'failed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
} as const;
export type PayoutStatus = (typeof PayoutStatus)[keyof typeof PayoutStatus];
export const PAYOUT_STATUSES = values(PayoutStatus);

export const PrescriptionStatus = {
  PENDING: 'pending',
  CLARIFICATION_REQUESTED: 'clarification_requested',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
} as const;
export type PrescriptionStatus = (typeof PrescriptionStatus)[keyof typeof PrescriptionStatus];
export const PRESCRIPTION_STATUSES = values(PrescriptionStatus);

export const DeliveryStatus = {
  PENDING: 'pending',
  ASSIGNED: 'assigned',
  PICKED_UP: 'picked_up',
  IN_TRANSIT: 'in_transit',
  DELIVERED: 'delivered',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  RETURNED: 'returned',
} as const;
export type DeliveryStatus = (typeof DeliveryStatus)[keyof typeof DeliveryStatus];
export const DELIVERY_STATUSES = values(DeliveryStatus);

export const ProofOfDeliveryType = { PHOTO: 'photo', SIGNATURE: 'signature', OTP: 'otp' } as const;
export type ProofOfDeliveryType = (typeof ProofOfDeliveryType)[keyof typeof ProofOfDeliveryType];
export const PROOF_OF_DELIVERY_TYPES = values(ProofOfDeliveryType);

export const CouponType = { PERCENT: 'percent', FIXED: 'fixed', FREE_DELIVERY: 'free_delivery' } as const;
export type CouponType = (typeof CouponType)[keyof typeof CouponType];
export const COUPON_TYPES = values(CouponType);

export const NotificationChannel = { IN_APP: 'in_app', EMAIL: 'email', SMS: 'sms', PUSH: 'push' } as const;
export type NotificationChannel = (typeof NotificationChannel)[keyof typeof NotificationChannel];
export const NOTIFICATION_CHANNELS = values(NotificationChannel);

export const OtpPurpose = {
  LOGIN: 'login',
  VERIFY_PHONE: 'verify_phone',
  RESET_PASSWORD: 'reset_password',
  DELIVERY_CONFIRMATION: 'delivery_confirmation',
} as const;
export type OtpPurpose = (typeof OtpPurpose)[keyof typeof OtpPurpose];
export const OTP_PURPOSES = values(OtpPurpose);

export const Language = { EN: 'en', RW: 'rw', FR: 'fr' } as const;
export type Language = (typeof Language)[keyof typeof Language];
export const LANGUAGES = values(Language);
