/**
 * Money convention used across the whole platform:
 *
 *   Every amount is an INTEGER in the currency's minor unit, stored next to its ISO 4217 code.
 *   RWF/UGX have no minor unit (exponent 0), so 1500 means RWF 1,500.
 *   USD/EUR/KES have exponent 2, so 1500 means 15.00.
 *
 * Integers avoid floating-point rounding errors in balances, commissions and ledgers.
 */

export const CURRENCIES = {
  RWF: { exponent: 0, symbol: 'FRw', name: 'Rwandan Franc' },
  USD: { exponent: 2, symbol: '$', name: 'US Dollar' },
  EUR: { exponent: 2, symbol: '€', name: 'Euro' },
  KES: { exponent: 2, symbol: 'KSh', name: 'Kenyan Shilling' },
  UGX: { exponent: 0, symbol: 'USh', name: 'Ugandan Shilling' },
  TZS: { exponent: 2, symbol: 'TSh', name: 'Tanzanian Shilling' },
  BIF: { exponent: 0, symbol: 'FBu', name: 'Burundian Franc' },
  GBP: { exponent: 2, symbol: '£', name: 'Pound Sterling' },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;
export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];
export const DEFAULT_CURRENCY: CurrencyCode = 'RWF';

/** 1 basis point = 0.01 %. Commission and tax rates are stored in basis points (integers). */
export const BPS_DENOMINATOR = 10_000;

/** Apply a basis-point rate to a minor-unit amount, rounding half up. */
export function applyBps(amountMinor: number, bps: number): number {
  return Math.round((amountMinor * bps) / BPS_DENOMINATOR);
}

/**
 * Convert a minor-unit amount between currencies using display rates expressed as
 * "1 unit of base = rate units of X" (e.g. base RWF, { USD: 0.00069 }).
 * Used for DISPLAY only: customers are always charged in the order currency.
 */
export function convertMinor(
  amountMinor: number,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: { base: CurrencyCode } & Partial<Record<CurrencyCode, number>>,
): number | null {
  if (from === to) return amountMinor;
  const rateOf = (c: CurrencyCode) => (c === rates.base ? 1 : rates[c]);
  const rFrom = rateOf(from);
  const rTo = rateOf(to);
  if (!rFrom || !rTo) return null;
  const major = amountMinor / 10 ** CURRENCIES[from].exponent;
  return Math.round((major / rFrom) * rTo * 10 ** CURRENCIES[to].exponent);
}

/** Format a minor-unit amount for display, e.g. formatMoney(150000, 'RWF') → "FRw 150,000". */
export function formatMoney(amountMinor: number, currency: CurrencyCode, locale = 'en-RW'): string {
  const { exponent } = CURRENCIES[currency];
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(amountMinor / 10 ** exponent);
}
