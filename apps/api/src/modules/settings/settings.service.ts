import { Global, Injectable, Module } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CurrencyCode } from '@ropharma/shared';
import { ModelName } from '../../database/model-names';
import { Setting } from '../../database/schemas/setting.schema';

/** Known setting keys and their defaults (used when the key is absent from the database). */
export const SETTING_DEFAULTS = {
  'commission.default_bps': 1000,
  'tax.vat_bps': 1800,
  'inventory.min_days_to_expiry': 30,
  'inventory.near_expiry_alert_days': 90,
  'rx.controlled_substances_policy': 'block' as 'block' | 'extra_verification',
  'rx.prescription_validity_days': 180,
  'payments.cod_enabled': true,
  'payments.escrow_release_days_after_delivery': 2,
  /** Smallest withdrawal a seller can request (minor units of the wallet currency). */
  'payouts.min_amount': 5000,
  'currency.rates': { base: 'RWF' } as { base: CurrencyCode } & Partial<Record<CurrencyCode, number>>,
  'platform.maintenance_mode': false,
};
export type SettingKey = keyof typeof SETTING_DEFAULTS;

const TTL_MS = 60_000;

/**
 * Read-through cache over the `settings` collection (60 s). Values change rarely and are read
 * on hot paths (every checkout, every catalog query), so one DB read per minute per key is plenty.
 * The admin settings module (Phase 6) calls invalidate() after writes.
 */
@Injectable()
export class SettingsService {
  private cache = new Map<string, { value: unknown; at: number }>();

  constructor(@InjectModel(ModelName.Setting) private readonly settings: Model<Setting>) {}

  async get<K extends SettingKey>(key: K): Promise<(typeof SETTING_DEFAULTS)[K]> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.value as (typeof SETTING_DEFAULTS)[K];
    const doc = await this.settings.findOne({ key }).select('value').lean<{ value?: unknown }>();
    const value = (doc?.value ?? SETTING_DEFAULTS[key]) as (typeof SETTING_DEFAULTS)[K];
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }

  invalidate(key?: SettingKey) {
    if (key) this.cache.delete(key);
    else this.cache.clear();
  }
}

@Global()
@Module({ providers: [SettingsService], exports: [SettingsService] })
export class SettingsModule {}
