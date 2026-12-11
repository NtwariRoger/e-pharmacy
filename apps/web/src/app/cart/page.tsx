'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useAuth, useI18n } from '@/components/providers';
import { Alert, Button, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { money } from '@/lib/format';

const ISSUE_TEXT: Record<string, string> = {
  unavailable: 'No longer available',
  insufficient_stock: 'Not enough stock',
  price_changed: 'Price changed',
};

export default function CartPage() {
  const { t } = useI18n();
  const { user, refreshCart } = useAuth();
  const [cart, setCart] = useState<any>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setCart(await api('/cart'));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load, user]);

  const setQty = async (productId: string, quantity: number) => {
    try {
      setCart(await api(`/cart/items/${productId}`, { method: 'PATCH', body: { quantity } }));
      await refreshCart();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!cart) return error ? <Alert>{error}</Alert> : <Spinner />;
  if (!cart.items.length)
    return (
      <div className="py-16 text-center">
        <p className="text-gray-600">{t('cart.empty')}</p>
        <Link href="/products" className="mt-4 inline-block text-brand-700 underline">
          {t('nav.shop')}
        </Link>
      </div>
    );

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">{t('cart.title')}</h1>
        <Alert>{error}</Alert>
        {cart.sellers.map((g: any) => (
          <section key={g.sellerId} className="rounded-lg border border-gray-200 bg-white">
            <h2 className="border-b border-gray-100 px-4 py-2 text-sm font-semibold">{g.name}</h2>
            <ul className="divide-y divide-gray-100">
              {g.items.map((l: any) => (
                <li key={l.productId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{l.name ?? 'Unavailable product'}</div>
                    <div className="text-xs text-gray-500">{[l.strength, l.packSize].filter(Boolean).join(' · ')}</div>
                    {l.isRx && <span className="mt-1 inline-block rounded bg-amber-100 px-1.5 text-[10px] font-semibold uppercase text-amber-800">{t('product.rx')}</span>}
                    {l.issues?.map((i: string) => (
                      <span key={i} className="ml-2 text-xs text-red-700">
                        {ISSUE_TEXT[i] ?? i}
                      </span>
                    ))}
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={l.quantity}
                    aria-label="Quantity"
                    onChange={(e) => setQty(l.productId, Math.max(0, Number(e.target.value) || 0))}
                    className="w-16 rounded border border-gray-300 px-2 py-1 text-sm"
                  />
                  <div className="w-28 text-right font-medium">{money(l.lineTotal, cart.currency)}</div>
                  <button onClick={() => setQty(l.productId, 0)} className="text-xs text-gray-500 hover:text-red-700">
                    {t('cart.remove')}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <aside className="h-fit space-y-3 rounded-lg border border-gray-200 bg-white p-4">
        <div className="flex justify-between">
          <span>{t('cart.subtotal')}</span>
          <span className="font-semibold">{money(cart.subtotal, cart.currency)}</span>
        </div>
        {cart.requiresPrescription && <Alert kind="info">{t('cart.rxNotice')}</Alert>}
        <Link href={user ? '/checkout' : '/login?next=/checkout'}>
          <Button className="mt-2 w-full" disabled={cart.hasIssues && cart.items.every((l: any) => l.issues.includes('unavailable'))}>
            {t('cart.checkout')}
          </Button>
        </Link>
      </aside>
    </div>
  );
}
