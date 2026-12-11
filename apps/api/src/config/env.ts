import 'dotenv/config';
import { z } from 'zod';

/**
 * All configuration comes from environment variables and is validated once at boot.
 * A missing or malformed variable stops the process immediately, before it serves traffic.
 * Payment-gateway keys can also be overridden at runtime through encrypted admin settings
 * (Phase 3); env values are the fallback.
 */
const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  API_PREFIX: z.string().default('api/v1'),
  APP_URL: z.string().url().default('http://localhost:3000'),
  API_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  TRUST_PROXY: bool.default('false'),

  MONGODB_URI: z.string().min(1),
  MONGODB_DB_NAME: z.string().default('ropharma'),
  /** Refuse to boot without a replica set (needed for transactions). Disable only for throwaway experiments. */
  MONGODB_REQUIRE_REPLICA_SET: bool.default('true'),
  /** Build indexes automatically on boot. Keep false in production and run `npm run db:sync-indexes` on deploy. */
  MONGODB_AUTO_INDEX: bool.optional(),

  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 chars'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  JWT_ISSUER: z.string().default('ropharma-api'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** HMAC key used to hash OTP codes and refresh tokens before storing them. */
  TOKEN_HASH_SECRET: z.string().min(32),
  /** 32-byte key, base64. Encrypts secrets & sensitive fields (AES-256-GCM). */
  DATA_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded'),
  COOKIE_SECURE: bool.optional(),

  GOOGLE_CLIENT_ID: z.string().optional(),

  OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().nonnegative().default(60),
  /** In development the OTP is echoed in the API response so you can log in without an SMS gateway. */
  OTP_DEV_ECHO: bool.default('false'),

  LOGIN_MAX_FAILED_ATTEMPTS: z.coerce.number().int().positive().default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),

  SMS_PROVIDER: z.enum(['console', 'africastalking', 'twilio']).default('console'),

  SWAGGER_ENABLED: bool.default('true'),

  /** Use MongoDB Atlas Search ($search) for product search; otherwise the local text index. */
  ATLAS_SEARCH_ENABLED: bool.default('false'),
  ATLAS_SEARCH_INDEX: z.string().default('products_search'),
  /** Run in-process background jobs (expiry sweep, reservation release). Phase 7 moves them to BullMQ. */
  JOBS_ENABLED: bool.optional(),
  CHECKOUT_RESERVATION_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(30),

  // ---- Payments (Phase 3). Admin settings (encrypted) override these at runtime. ----
  /**
   * When a gateway has no credentials, use the built-in simulator instead (approve/decline from
   * POST /payments/:id/simulate). Defaults to on outside production; refused in production.
   */
  PAYMENTS_SIMULATOR: bool.optional(),
  MOMO_BASE_URL: z.string().url().default('https://sandbox.momodeveloper.mtn.com'),
  MOMO_TARGET_ENVIRONMENT: z.string().default('sandbox'),
  MOMO_COLLECTION_SUBSCRIPTION_KEY: z.string().optional(),
  MOMO_COLLECTION_API_USER: z.string().optional(),
  MOMO_COLLECTION_API_KEY: z.string().optional(),
  MOMO_DISBURSEMENT_SUBSCRIPTION_KEY: z.string().optional(),
  MOMO_DISBURSEMENT_API_USER: z.string().optional(),
  MOMO_DISBURSEMENT_API_KEY: z.string().optional(),
  MOMO_CALLBACK_URL: z.string().url().optional(),
  /** MoMo callbacks are not signed: we put a secret in the callback URL and re-query the status. */
  MOMO_CALLBACK_SECRET: z.string().min(16).optional(),
  AIRTEL_BASE_URL: z.string().url().default('https://openapiuat.airtel.africa'),
  AIRTEL_CLIENT_ID: z.string().optional(),
  AIRTEL_CLIENT_SECRET: z.string().optional(),
  AIRTEL_COUNTRY: z.string().length(2).default('RW'),
  AIRTEL_CURRENCY: z.string().length(3).default('RWF'),
  AIRTEL_DISBURSEMENT_PIN: z.string().optional(),
  AIRTEL_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  FLUTTERWAVE_SECRET_KEY: z.string().optional(),
  FLUTTERWAVE_WEBHOOK_HASH: z.string().optional(),
  PAYPAL_ENV: z.enum(['sandbox', 'live']).default('sandbox'),
  PAYPAL_CLIENT_ID: z.string().optional(),
  PAYPAL_CLIENT_SECRET: z.string().optional(),
  PAYPAL_WEBHOOK_ID: z.string().optional(),
  /** Online payments not confirmed within this time are marked failed. */
  PAYMENT_TIMEOUT_MINUTES: z.coerce.number().int().min(2).max(24 * 60).default(30),

  // ---- Storage (Phase 4) ----
  /** "local" writes to LOCAL_STORAGE_DIR and serves files through signed API links (dev/test). */
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_DIR: z.string().default('./storage'),
  S3_ENDPOINT: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  S3_REGION: z.string().default('af-south-1'),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET_PUBLIC: z.string().default('ropharma-public'),
  S3_BUCKET_PRIVATE: z.string().default('ropharma-private'),
  S3_PUBLIC_BASE_URL: z.string().url().optional(),
  S3_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),

  // ---- Notifications & queues (Phase 7) ----
  AFRICASTALKING_USERNAME: z.string().default('sandbox'),
  AFRICASTALKING_API_KEY: z.string().optional(),
  AFRICASTALKING_SENDER_ID: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_FROM_NUMBER: z.string().optional(),
  EMAIL_PROVIDER: z.enum(['console', 'resend', 'sendgrid']).default('console'),
  EMAIL_FROM: z.string().default('RoPharma <no-reply@ropharma.rw>'),
  RESEND_API_KEY: z.string().optional(),
  SENDGRID_API_KEY: z.string().optional(),
  /** "inline" runs jobs in-process; "bullmq" uses Redis queues with retries (production). */
  QUEUE_DRIVER: z.enum(['inline', 'bullmq']).default('inline'),
  /** Use Redis for rate-limit counters (needed with more than one API instance). */
  THROTTLE_REDIS: bool.default('false'),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.OTP_DEV_ECHO) {
    throw new Error('OTP_DEV_ECHO must never be enabled in production');
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.PAYMENTS_SIMULATOR) {
    throw new Error('PAYMENTS_SIMULATOR must never be enabled in production');
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.STORAGE_DRIVER === 'local') {
    // Local disk does not survive container restarts and is not shared between instances.
    console.warn('[env] STORAGE_DRIVER=local in production: prescriptions and KYC files will be lost on redeploy');
  }
  return parsed.data;
}

export function env(): Env {
  cached ??= loadEnv();
  return cached;
}

/** True when payment gateways without credentials fall back to the simulator. */
export function simulatorEnabled(): boolean {
  const e = env();
  return e.PAYMENTS_SIMULATOR ?? e.NODE_ENV !== 'production';
}

/** Test helper: forget cached config after mutating process.env. */
export function resetEnvCache(): void {
  cached = undefined;
}
