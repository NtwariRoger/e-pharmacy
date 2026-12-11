import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env';

/**
 * Application-level encryption for sensitive fields (2FA secrets, payout account numbers,
 * gateway keys in settings, prescription notes...).
 *
 * Format: "v1:<iv b64>:<auth tag b64>:<ciphertext b64>" with AES-256-GCM.
 * The "v1" prefix lets us rotate keys later (v2 = new key) without a big-bang migration.
 *
 * For stricter needs, MongoDB Client-Side Field Level Encryption / Queryable Encryption can
 * replace this; see README "Encryption".
 */
const VERSION = 'v1';

function key(): Buffer {
  return Buffer.from(env().DATA_ENCRYPTION_KEY, 'base64');
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString('base64'), tag.toString('base64'), ct.toString('base64')].join(':');
}

export function decrypt(payload: string): string {
  const [version, ivB64, tagB64, ctB64] = payload.split(':');
  if (version !== VERSION || !ivB64 || !tagB64 || ctB64 === undefined) {
    throw new Error('Unsupported ciphertext format');
  }
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
}

/** Keyed hash for values we must look up but never read back (OTP codes, refresh tokens). */
export function hmac(value: string): string {
  return createHmac('sha256', env().TOKEN_HASH_SECRET).update(value).digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** URL-safe random token (refresh tokens, idempotency keys...). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Uniformly random numeric code (no modulo bias), e.g. "048213". */
export function randomNumericCode(length = 6): string {
  let out = '';
  for (let i = 0; i < length; i++) out += randomInt(0, 10).toString();
  return out;
}

/** Mask all but the last 4 characters: "+250788123456" → "*********3456". */
export function mask(value: string, visible = 4): string {
  return value.length <= visible ? value : '*'.repeat(value.length - visible) + value.slice(-visible);
}
