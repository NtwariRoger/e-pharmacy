import { formatMoney } from '@ropharma/shared';

export function money(amount: number | undefined | null, currency = 'RWF'): string {
  if (amount === undefined || amount === null) return '';
  return formatMoney(amount, currency as Parameters<typeof formatMoney>[1]);
}

export function date(value: string | Date | undefined | null, withTime = false): string {
  if (!value) return '';
  const d = new Date(value);
  return withTime
    ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/**
 * Files served by the API itself (local storage driver) are reached through this app's
 * /api/v1 proxy, so they are same-origin. S3 / CDN URLs are returned unchanged.
 */
export function fileUrl(url: string | undefined | null): string {
  if (!url) return '';
  try {
    const u = new URL(url, 'http://relative.invalid');
    if (u.pathname.startsWith('/api/v1/files/')) return `${u.pathname}${u.search}`;
  } catch {
    return '';
  }
  return url;
}

/** "awaiting_rx" → "Awaiting rx" */
export function label(status: string | undefined | null): string {
  if (!status) return '';
  const s = status.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const STATUS_COLORS: Record<string, string> = {
  paid: 'bg-blue-100 text-blue-800',
  placed: 'bg-blue-100 text-blue-800',
  awaiting_payment: 'bg-amber-100 text-amber-800',
  awaiting_rx: 'bg-amber-100 text-amber-800',
  rx_verified: 'bg-blue-100 text-blue-800',
  processing: 'bg-indigo-100 text-indigo-800',
  ready_for_pickup: 'bg-indigo-100 text-indigo-800',
  shipped: 'bg-indigo-100 text-indigo-800',
  delivered: 'bg-green-100 text-green-800',
  completed: 'bg-green-100 text-green-800',
  successful: 'bg-green-100 text-green-800',
  approved: 'bg-green-100 text-green-800',
  active: 'bg-green-100 text-green-800',
  cancelled: 'bg-gray-200 text-gray-700',
  rejected: 'bg-red-100 text-red-800',
  failed: 'bg-red-100 text-red-800',
  refunded: 'bg-gray-200 text-gray-700',
  disputed: 'bg-red-100 text-red-800',
  pending: 'bg-amber-100 text-amber-800',
  pending_review: 'bg-amber-100 text-amber-800',
  requested: 'bg-amber-100 text-amber-800',
};
