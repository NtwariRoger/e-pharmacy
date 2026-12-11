import { createHmac, timingSafeEqual } from 'node:crypto';

/** Constant-time string comparison (different lengths → false without leaking where they differ). */
export function safeCompare(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function hmacSha256(secret: string, payload: string | Buffer, encoding: 'hex' | 'base64' = 'hex'): string {
  return createHmac('sha256', secret).update(payload).digest(encoding);
}

/**
 * Stripe-Signature: "t=1700000000,v1=abc...,v1=def..." over `${t}.${rawBody}`.
 * Rejects signatures older than `toleranceSec` (replay protection).
 */
export function verifyStripeSignature(rawBody: Buffer, headerValue: string | undefined, secret: string, toleranceSec = 300, now = Date.now()): boolean {
  if (!headerValue) return false;
  const parts = headerValue.split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length) return false;
  const ts = Number(t);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > toleranceSec) return false;
  const expected = hmacSha256(secret, `${t}.${rawBody.toString('utf8')}`);
  return sigs.some((s) => s && safeCompare(s, expected));
}
