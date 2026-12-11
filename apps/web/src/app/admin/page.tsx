'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Spinner, Stat, Table } from '@/components/ui';
import { api, download, errorMessage } from '@/lib/api';
import { label, money } from '@/lib/format';

const REPORTS = ['sales', 'top-sellers', 'top-products', 'payments', 'tax', 'reconciliation', 'compliance'] as const;

export default function AdminDashboard() {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/admin/dashboard').then(setD, (err) => setError(errorMessage(err)));
  }, []);

  if (error) return <Alert>{error}</Alert>;
  if (!d) return <Spinner />;
  const q = d.queues;
  const payoutsWaiting = (q.payouts ?? []).reduce((n: number, p: any) => n + p.n, 0);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="GMV (24 h)" value={money(d.last24h.gmv)} hint={`${d.last24h.orders} orders`} />
        <Stat label="GMV (30 days)" value={money(d.last30d.gmv)} hint={`${d.last30d.orders} orders · AOV ${money(d.last30d.averageOrderValue)}`} />
        <Stat label="Commission (30 days)" value={money(d.last30d.commission)} />
        <Stat label="New customers (30 days)" value={d.last30d.newUsers} />
      </div>

      <Card title="Needs attention">
        <ul className="grid gap-2 text-sm md:grid-cols-3">
          <Queue href="/admin/sellers" n={d.sellers.pendingApproval} text="stores awaiting approval" />
          <Queue href="/admin/products" n={q.productsToModerate} text="listings to moderate" />
          <Queue href="/admin/orders" n={q.openDisputes} text="open disputes" />
          <Queue href="/admin/payouts" n={payoutsWaiting} text="payouts in progress" />
          <Queue n={q.prescriptionsWaiting} text="prescriptions waiting for pharmacists" />
          <Queue n={q.failedPayments24h} text="failed payments (24 h)" />
        </ul>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Orders by status (30 days)">
          <Table head={['Status', 'Orders']} empty={!Object.keys(d.ordersByStatus30d).length}>
            {Object.entries(d.ordersByStatus30d).map(([s, n]) => (
              <tr key={s}>
                <td className="px-3 py-2">{label(s)}</td>
                <td className="px-3 py-2">{String(n)}</td>
              </tr>
            ))}
          </Table>
        </Card>
        <Card title="Platform wallets">
          <Table head={['Currency', 'Available', 'Pending', 'Earned (lifetime)']} empty={!d.platformWallets.length}>
            {d.platformWallets.map((w: any) => (
              <tr key={w._id}>
                <td className="px-3 py-2">{w.currency}</td>
                <td className="px-3 py-2">{money(w.available, w.currency)}</td>
                <td className="px-3 py-2">{money(w.pending, w.currency)}</td>
                <td className="px-3 py-2">{money(w.totalEarned, w.currency)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>

      <Reports />
    </div>
  );
}

function Queue({ n, text, href }: { n: number; text: string; href?: string }) {
  const body = (
    <>
      <strong className={n ? 'text-amber-700' : 'text-gray-400'}>{n}</strong> {text}
    </>
  );
  return <li className="rounded border border-gray-100 px-3 py-2">{href ? <Link href={href} className="hover:underline">{body}</Link> : body}</li>;
}

function Reports() {
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const [kind, setKind] = useState<(typeof REPORTS)[number]>('sales');
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');

  const query = () => `/admin/reports/${kind}?from=${from}&to=${to}T23:59:59`;
  const run = async () => {
    setError('');
    try {
      setData(await api(query()));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const csv = () => download(`${query()}&format=csv`, `ropharma-${kind}-${today}.csv`).catch((err) => setError(errorMessage(err)));

  const rows: any[] = data?.rows ?? data?.licenceExpiringWithin60Days ?? [];
  const cols = rows.length ? Object.keys(rows[0]).filter((k) => typeof rows[0][k] !== 'object' || rows[0][k] === null) : [];
  return (
    <Card title="Reports">
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="text-sm">
          <span className="mb-1 block font-medium text-gray-700">Report</span>
          <select value={kind} onChange={(e) => { setKind(e.target.value as any); setData(null); }} className="rounded-md border border-gray-300 px-3 py-2">
            {REPORTS.map((r) => (
              <option key={r} value={r}>
                {label(r.replace('-', '_'))}
              </option>
            ))}
          </select>
        </label>
        <Input type="date" label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="date" label="To" value={to} onChange={(e) => setTo(e.target.value)} />
        <Button onClick={run}>Show</Button>
        <Button variant="secondary" onClick={csv}>
          Download CSV
        </Button>
      </div>
      <Alert>{error}</Alert>
      {data && (
        <Table head={cols.map(label)} empty={!rows.length}>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c} className="px-3 py-2">
                  {String(r[c] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
