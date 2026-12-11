import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PaymentProvider } from '@ropharma/shared';
import { decrypt, encrypt } from '../../../common/crypto/crypto';
import { env } from '../../../config/env';
import { ModelName } from '../../../database/model-names';
import { Setting } from '../../../database/schemas/setting.schema';

/** Which env variable backs which credential, per provider. */
const ENV_KEYS: Partial<Record<PaymentProvider, Record<string, string>>> = {
  mtn_momo: {
    collectionSubscriptionKey: 'MOMO_COLLECTION_SUBSCRIPTION_KEY',
    collectionApiUser: 'MOMO_COLLECTION_API_USER',
    collectionApiKey: 'MOMO_COLLECTION_API_KEY',
    disbursementSubscriptionKey: 'MOMO_DISBURSEMENT_SUBSCRIPTION_KEY',
    disbursementApiUser: 'MOMO_DISBURSEMENT_API_USER',
    disbursementApiKey: 'MOMO_DISBURSEMENT_API_KEY',
    baseUrl: 'MOMO_BASE_URL',
    targetEnvironment: 'MOMO_TARGET_ENVIRONMENT',
    callbackUrl: 'MOMO_CALLBACK_URL',
    callbackSecret: 'MOMO_CALLBACK_SECRET',
  },
  airtel_money: {
    clientId: 'AIRTEL_CLIENT_ID',
    clientSecret: 'AIRTEL_CLIENT_SECRET',
    baseUrl: 'AIRTEL_BASE_URL',
    country: 'AIRTEL_COUNTRY',
    currency: 'AIRTEL_CURRENCY',
    disbursementPin: 'AIRTEL_DISBURSEMENT_PIN',
    webhookSecret: 'AIRTEL_WEBHOOK_SECRET',
  },
  stripe: { secretKey: 'STRIPE_SECRET_KEY', publishableKey: 'STRIPE_PUBLISHABLE_KEY', webhookSecret: 'STRIPE_WEBHOOK_SECRET' },
  flutterwave: { secretKey: 'FLUTTERWAVE_SECRET_KEY', webhookHash: 'FLUTTERWAVE_WEBHOOK_HASH' },
  paypal: { clientId: 'PAYPAL_CLIENT_ID', clientSecret: 'PAYPAL_CLIENT_SECRET', webhookId: 'PAYPAL_WEBHOOK_ID', env: 'PAYPAL_ENV' },
};

export type GatewayCredentials = Record<string, string | undefined>;

const TTL_MS = 30_000;

/**
 * Gateway credentials: environment variables, overridden per key by encrypted values an admin
 * entered in the panel (setting "payments.<provider>"). Secrets are decrypted only in memory,
 * cached 30 s, and never returned by any endpoint (the admin API shows which keys are set, not values).
 */
@Injectable()
export class GatewayConfigService {
  private cache = new Map<string, { at: number; creds: GatewayCredentials; enabled: boolean }>();

  constructor(@InjectModel(ModelName.Setting) private readonly settings: Model<Setting>) {}

  async get(provider: PaymentProvider): Promise<{ creds: GatewayCredentials; enabled: boolean }> {
    const hit = this.cache.get(provider);
    if (hit && Date.now() - hit.at < TTL_MS) return hit;
    const e = env() as unknown as Record<string, string | undefined>;
    const creds: GatewayCredentials = {};
    for (const [k, envName] of Object.entries(ENV_KEYS[provider] ?? {})) creds[k] = e[envName] || undefined;

    const doc = await this.settings.findOne({ key: `payments.${provider}` }).select('+valueEnc value').lean<{ value?: { enabled?: boolean }; valueEnc?: string }>();
    if (doc?.valueEnc) {
      const stored = JSON.parse(decrypt(doc.valueEnc)) as GatewayCredentials;
      for (const [k, v] of Object.entries(stored)) if (v) creds[k] = v;
    }
    const entry = { at: Date.now(), creds, enabled: doc?.value?.enabled ?? true };
    this.cache.set(provider, entry);
    return entry;
  }

  /** Admin: merge new credentials (empty string = keep the current value). */
  async save(provider: PaymentProvider, enabled: boolean, credentials: Record<string, string>, by: string) {
    const allowed = new Set(Object.keys(ENV_KEYS[provider] ?? {}));
    const doc = await this.settings.findOne({ key: `payments.${provider}` }).select('+valueEnc').lean<{ valueEnc?: string }>();
    const current: GatewayCredentials = doc?.valueEnc ? JSON.parse(decrypt(doc.valueEnc)) : {};
    for (const [k, v] of Object.entries(credentials)) {
      if (!allowed.has(k)) continue;
      if (v) current[k] = v;
    }
    await this.settings.updateOne(
      { key: `payments.${provider}` },
      {
        $set: {
          group: 'payments',
          value: { enabled, keysSet: Object.keys(current).filter((k) => current[k]) },
          isSecret: true,
          valueEnc: encrypt(JSON.stringify(current)),
          updatedBy: new Types.ObjectId(by),
        },
      },
      { upsert: true },
    );
    this.cache.delete(provider);
  }

  /** Admin view: which credentials are set (env or panel), never their values. */
  async describe(provider: PaymentProvider) {
    const { creds, enabled } = await this.get(provider);
    return {
      provider,
      enabled,
      fields: Object.keys(ENV_KEYS[provider] ?? {}).map((k) => ({ key: k, set: !!creds[k] })),
    };
  }

  invalidate() {
    this.cache.clear();
  }
}
