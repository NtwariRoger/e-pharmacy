import { GatewayError } from './types';

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string | number | boolean | undefined>;
  timeoutMs?: number;
}

/** Keys removed before provider responses are logged or stored. */
const SECRET_KEYS = /(token|secret|password|pin|authorization|card|cvv|cvc|pan|key)/i;

export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEYS.test(k) ? '[redacted]' : sanitize(v, depth + 1);
  }
  return out;
}

/**
 * Small fetch wrapper for gateway APIs: timeout, JSON / form bodies, and a GatewayError carrying
 * the (sanitised) provider response on non-2xx. Gateways never see raw card data, so nothing
 * sensitive should be in these bodies, but we sanitise anyway before anything is persisted.
 */
export async function http<T = any>(url: string, opts: HttpOptions = {}): Promise<{ status: number; body: T; headers: Headers }> {
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: string | undefined;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(
      Object.entries(opts.form)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, String(v)] as [string, string]),
    ).toString();
  }
  let res: Response;
  try {
    res = await fetch(url, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
  } catch (err) {
    throw new GatewayError(`Gateway unreachable: ${(err as Error).message}`);
  }
  const text = await res.text();
  let parsed: unknown = text;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      /* not JSON */
    }
  }
  if (!res.ok) throw new GatewayError(`Gateway returned HTTP ${res.status}`, res.status, sanitize(parsed));
  return { status: res.status, body: parsed as T, headers: res.headers };
}

/** Major-unit decimal string for APIs that want "1500" / "12.50". */
export function toDecimalString(minor: number, exponent: number): string {
  if (exponent === 0) return String(minor);
  const s = String(Math.abs(minor)).padStart(exponent + 1, '0');
  return `${minor < 0 ? '-' : ''}${s.slice(0, -exponent)}.${s.slice(-exponent)}`;
}

export function fromDecimalString(value: string | number, exponent: number): number {
  return Math.round(Number(value) * 10 ** exponent);
}

/** E.164 "+250788123456" → "250788123456" (MoMo) */
export const msisdn = (phone: string) => phone.replace(/^\+/, '');

export function header(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}
