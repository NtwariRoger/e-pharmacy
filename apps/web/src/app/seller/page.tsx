'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Spinner, Stat } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { label, money } from '@/lib/format';

export default function SellerOverview() {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [noStore, setNoStore] = useState(false);

  useEffect(() => {
    api('/seller/dashboard')
      .then(setD)
      .catch((err) => {
        if (err instanceof ApiError && [403, 404].includes(err.status)) setNoStore(true);
        else setError(errorMessage(err));
      });
  }, []);

  if (noStore)
    return (
      <Card title="Set up your store">
        <p className="text-sm text-gray-600">Your store is not approved yet. Complete your details and documents, then submit them for review.</p>
        <Link href="/seller/onboarding" className="mt-3 inline-block text-brand-700 underline">
          Go to store setup
        </Link>
      </Card>
    );
  if (error) return <Alert>{error}</Alert>;
  if (!d) return <Spinner />;

  const wallet = d.wallets?.[0] ?? {};
  const a = d.actionRequired ?? {};
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">{d.store?.businessName}</h1>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Sales today" value={money(d.revenue?.today?.gross ?? 0)} hint={`${d.revenue?.today?.orders ?? 0} orders`} />
        <Stat label="Last 7 days" value={money(d.revenue?.last7Days?.gross ?? 0)} hint={`${d.revenue?.last7Days?.orders ?? 0} orders`} />
        <Stat label="Available balance" value={money(wallet.available ?? 0, wallet.currency)} />
        <Stat label="In escrow" value={money(wallet.pending ?? 0, wallet.currency)} hint={wallet.due ? `Owed to platform: ${money(wallet.due, wallet.currency)}` : undefined} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Needs your attention">
          <ul className="space-y-1 text-sm">
            <li>
              <Link href="/seller/orders?status=paid" className="hover:underline">Orders to accept: <strong>{a.toAccept ?? 0}</strong></Link>
            </li>
            <li>Prescriptions waiting for your pharmacist: <strong>{a.prescriptionsToReview ?? 0}</strong></li>
            <li>
              <Link href="/seller/orders?status=processing" className="hover:underline">Orders to prepare: <strong>{a.toPrepare ?? 0}</strong></Link>
            </li>
            <li>Ready for handover: <strong>{a.readyForHandover ?? 0}</strong></li>
            <li className={a.disputes ? 'text-red-700' : ''}>Disputes: <strong>{a.disputes ?? 0}</strong></li>
          </ul>
        </Card>
        <Card title="Inventory">
          <ul className="space-y-1 text-sm">
            <li>Products low on stock: <strong>{d.inventory?.lowStockProducts ?? 0}</strong></li>
            <li>
              Batches expiring within {d.inventory?.nearExpiryDays} days: <strong>{d.inventory?.batchesNearExpiry ?? 0}</strong>
            </li>
          </ul>
          <Link href="/seller/products" className="mt-2 inline-block text-sm text-brand-700 underline">
            Manage stock
          </Link>
        </Card>
      </div>
      {d.topProducts?.length > 0 && (
        <Card title="Top products (30 days)">
          <ul className="space-y-1 text-sm">
            {d.topProducts.map((p: any) => (
              <li key={String(p._id)} className="flex justify-between">
                <span>{p.name}</span>
                <span>
                  {p.units} sold · {money(p.revenue ?? 0)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {d.ordersByStatus && (
        <p className="text-xs text-gray-500">
          {Object.entries(d.ordersByStatus)
            .map(([s, n]) => `${label(s)}: ${n}`)
            .join(' · ')}
        </p>
      )}
    </div>
  );
}
