'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner, Table } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, label, money } from '@/lib/format';

export default function AdminOrders() {
  return (
    <div className="space-y-6">
      <Disputes />
      <Refunds />
      <OrderLookup />
    </div>
  );
}

function Disputes() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setRows((await api('/admin/disputes?limit=50')).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  return (
    <Card title="Open disputes">
      <Alert>{error}</Alert>
      {!rows ? <Spinner /> : rows.length === 0 ? <p className="text-sm text-gray-500">No open disputes.</p> : <div className="space-y-3">{rows.map((d) => <Dispute key={d._id} d={d} onDone={load} />)}</div>}
    </Card>
  );
}

function Dispute({ d, onDone }: { d: any; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const resolve = async (resolution: 'refund_customer' | 'release_to_seller') => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/disputes/${d._id}/resolve`, {
        method: 'POST',
        body: { resolution, note, amount: resolution === 'refund_customer' && amount ? Math.round(Number(amount)) : undefined },
      });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded border border-gray-200 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{d.subOrderNumber}</strong> · {d.sellerId?.businessName} · {money(d.total, d.currency)} <Badge status={d.status} />
        <span className="text-gray-500">opened {date(d.dispute?.openedAt ?? d.createdAt, true)}</span>
      </div>
      <p className="mt-1 text-gray-700">“{d.dispute?.reason}”</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <Input placeholder="Resolution note (shared with both sides)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Input placeholder={`Refund amount (blank = full ${money(d.total, d.currency)})`} value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
        <Button variant="danger" disabled={busy || note.length < 3} onClick={() => resolve('refund_customer')}>
          Refund customer
        </Button>
        <Button variant="secondary" disabled={busy || note.length < 3} onClick={() => resolve('release_to_seller')}>
          Release to seller
        </Button>
      </div>
      <Alert>{error}</Alert>
    </div>
  );
}

function Refunds() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [refs, setRefs] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setRows(await api('/admin/refunds/attention'));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const retry = async (id: string) => {
    setError('');
    try {
      await api(`/admin/refunds/${id}/retry`, { method: 'POST', body: { manualReference: refs[id] || undefined } });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Card title="Refunds needing attention">
      <p className="mb-2 text-sm text-gray-600">Refunds that failed at the gateway, or cash / bank refunds to be paid by hand. Retry, or record the reference of a manual transfer.</p>
      <Alert>{error}</Alert>
      {!rows ? (
        <Spinner />
      ) : (
        <Table head={['Created', 'Provider', 'Amount', 'Status', 'Manual reference', '']} empty={!rows.length}>
          {rows.map((t) => (
            <tr key={t._id}>
              <td className="px-3 py-2">{date(t.createdAt, true)}</td>
              <td className="px-3 py-2">{label(t.provider)}</td>
              <td className="px-3 py-2">{money(t.amount, t.currency)}</td>
              <td className="px-3 py-2">
                <Badge status={t.status} />
              </td>
              <td className="px-3 py-2">
                <Input value={refs[t._id] ?? ''} onChange={(e) => setRefs({ ...refs, [t._id]: e.target.value })} placeholder="Optional" />
              </td>
              <td className="px-3 py-2">
                <Button variant="secondary" onClick={() => retry(t._id)}>
                  {refs[t._id] ? 'Mark refunded' : 'Retry'}
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function OrderLookup() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const search = async () => {
    setError('');
    try {
      setRows((await api(`/admin/orders?limit=30${q ? `&q=${encodeURIComponent(q.trim())}` : ''}`)).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const cancel = async (id: string) => {
    const reason = window.prompt('Reason for cancelling this order (the customer is refunded if paid):');
    if (!reason || reason.trim().length < 3) return;
    try {
      await api(`/admin/orders/${id}/cancel`, { method: 'POST', body: { reason, refund: true } });
      search();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Card title="Orders">
      <div className="mb-3 flex items-end gap-2">
        <Input placeholder="Order number (blank = latest)" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
        <Button onClick={search}>Search</Button>
      </div>
      <Alert>{error}</Alert>
      {rows && (
        <Table head={['Order', 'Placed', 'Total', 'Payment', 'Status', '']} empty={!rows.length}>
          {rows.map((o) => (
            <tr key={o._id}>
              <td className="px-3 py-2 font-medium">{o.orderNumber}</td>
              <td className="px-3 py-2">{date(o.createdAt, true)}</td>
              <td className="px-3 py-2">{money(o.total, o.currency)}</td>
              <td className="px-3 py-2">
                {label(o.paymentProvider)} <Badge status={o.paymentStatus} />
              </td>
              <td className="px-3 py-2">
                <Badge status={o.status} />
              </td>
              <td className="px-3 py-2">
                {!['cancelled', 'refunded', 'completed', 'delivered'].includes(o.status) && (
                  <button className="text-red-700 underline" onClick={() => cancel(o._id)}>
                    Cancel
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
