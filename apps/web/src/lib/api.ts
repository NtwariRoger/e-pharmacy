'use client';

/**
 * Browser API client.
 * - Calls go to /api/v1 on this origin (proxied to the API by next.config.mjs).
 * - The access token lives only in memory; the refresh token is an httpOnly cookie the API sets
 *   (we send `X-Token-Transport: cookie` so it never appears in a response body).
 * - On a 401 the client refreshes once and retries.
 * - Guests get a random X-Guest-Id so they can fill a cart before signing in.
 */
export const API_BASE = '/api/v1';

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: any,
  ) {
    super(message);
  }
}

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function guestId(): string {
  if (typeof window === 'undefined') return '';
  let id = localStorage.getItem('ropharma.guestId');
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem('ropharma.guestId', id);
  }
  return id;
}

export async function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Token-Transport': 'cookie' },
      body: '{}',
    })
      .then(async (r) => {
        if (!r.ok) {
          accessToken = null;
          return false;
        }
        const body = await r.json();
        accessToken = body.accessToken ?? null;
        return !!accessToken;
      })
      .catch(() => false)
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

interface Options {
  method?: string;
  body?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
  retry?: boolean;
}

export async function api<T = any>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  else headers['X-Guest-Id'] = guestId();
  const lang = document.cookie.match(/(?:^|;\s*)lang=(\w+)/)?.[1];
  if (lang) headers['Accept-Language'] = lang;

  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const res = await fetch(`${API_BASE}${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'same-origin' });
  if (res.status === 401 && opts.retry !== false && !path.startsWith('/auth/')) {
    if (await refreshSession()) return api<T>(path, { ...opts, retry: false });
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? safeJson(text) : undefined;
  if (!res.ok) {
    throw new ApiError(res.status, data?.code ?? 'HTTP_ERROR', data?.message ?? res.statusText, data);
  }
  return data as T;
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** A message safe to show the user. */
export function errorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (err instanceof ApiError) {
    const details = Array.isArray(err.body?.errors) ? err.body.errors.map((e: any) => `${e.path}: ${e.message}`).join(', ') : '';
    return details ? `${err.message} (${details})` : err.message;
  }
  return fallback;
}

/** Download a CSV (or any file) from an authenticated endpoint. */
export async function download(path: string, filename: string) {
  const res = await fetch(`${API_BASE}${path}`, { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {} });
  if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD_FAILED', 'Download failed', null);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
