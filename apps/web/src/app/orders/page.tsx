'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useI18n } from '@/components/providers';
import { Alert, Badge, RequireAuth, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, money } from '@/lib/format';

function Orders() {
  const { t } = useI18n();
  const [items, setItems] = useState<any[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = async (c?: string) => {
    try {
      const page = await api(`/orders?limit=20${c ? `&cursor=${encodeURIComponent(c)}` : ''}`);
      setItems((prev) => [...(c ? prev ?? [] : []), ...page.items]);
      setCursor(page.nextCursor);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  useEffect(() => {
    load();
  }, []);

  if (error) return <Alert>{error}</Alert>;
  if (!items) return <Spinner />;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t('nav.orders')}</h1>
      {items.length === 0 && <p className="text-gray-500">{t('order.none')}</p>}
      <ul className="space-y-2">
        {items.map((o) => (
          <li key={o._id}>
            <Link href={`/orders/${o._id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-white p-4 hover:border-brand-500">
              <div>
                <div className="font-medium">{o.orderNumber}</div>
                <div className="text-xs text-gray-500">
                  {t('order.placedOn')} {date(o.createdAt, true)}
                </div>
              </div>
              <Badge status={o.status} />
              <div className="font-semibold">{money(o.grandTotal, o.currency)}</div>
            </Link>
          </li>
        ))}
      </ul>
      {cursor && (
        <button onClick={() => load(cursor)} className="text-sm text-brand-700 underline">
          {t('product.loadMore')}
        </button>
      )}
    </div>
  );
}

export default function OrdersPage() {
  return (
    <RequireAuth>
      <Orders />
    </RequireAuth>
  );
}
