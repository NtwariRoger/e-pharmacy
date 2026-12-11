'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, money } from '@/lib/format';

const FILTERS = ['', 'paid', 'placed', 'awaiting_rx', 'rx_verified', 'processing', 'ready_for_pickup', 'shipped', 'delivered', 'disputed'];

function SellerOrders() {
  const params = useSearchParams();
  const router = useRouter();
  const status = params.get('status') ?? '';
  const [items, setItems] = useState<any[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const page = await api(`/seller/orders?limit=50${status ? `&status=${status}` : ''}`);
      setItems(page.items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [status]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 text-xs">
        {FILTERS.map((f) => (
          <button key={f} onClick={() => router.push(`/seller/orders${f ? `?status=${f}` : ''}`)} className={`rounded-full border px-3 py-1 ${status === f ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-300 bg-white'}`}>
            {f ? f.replace(/_/g, ' ') : 'All'}
          </button>
        ))}
      </div>
      <Alert>{error}</Alert>
      {!items ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-500">No orders.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((s) => (
            <li key={s._id} className="rounded-lg border border-gray-200 bg-white">
              <button onClick={() => setOpen(open === s._id ? null : s._id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-left">
                <span className="font-medium">{s.subOrderNumber}</span>
                <span className="text-xs text-gray-500">{date(s.createdAt, true)}</span>
                <span className="text-sm">{s.items?.length} item(s)</span>
                <Badge status={s.status} />
                <span className="font-semibold">{money(s.total)}</span>
              </button>
              {open === s._id && <OrderActions id={s._id} onChanged={load} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OrderActions({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [cash, setCash] = useState(false);
  const [courier, setCourier] = useState({ name: '', trackingNumber: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api(`/seller/orders/${id}`).then(setD).catch((err) => setError(errorMessage(err))), [id]);
  useEffect(() => {
    load();
  }, [load]);

  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/seller/orders/${id}/actions`, { body });
      setNotice('Done.');
      await load();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    try {
      await api(`/seller/orders/${id}/resend-code`, { method: 'POST' });
      setNotice('A new code was sent to the customer.');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!d) return <div className="border-t border-gray-100 p-3">{error ? <Alert>{error}</Alert> : <Spinner />}</div>;
  const sub = d.subOrder ?? d;
  const order = d.order ?? {};
  const isCod = order.paymentProvider === 'cod';
  const isPickup = order.fulfillmentType === 'pickup';
  const st = sub.status;

  return (
    <div className="space-y-3 border-t border-gray-100 p-3 text-sm">
      <Alert>{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      <ul>
        {sub.items?.map((i: any) => (
          <li key={i.productId} className="flex justify-between">
            <span>
              {i.quantity} × {i.name} {i.strength}
              {i.batchAllocations?.length > 0 && <span className="text-xs text-gray-500"> · batch {i.batchAllocations.map((b: any) => b.batchNumber).join(', ')}</span>}
            </span>
            <span>{money(i.lineTotal)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-600">
        {isPickup ? 'Pickup at your store' : 'Delivery'} · {isCod ? 'Cash' : 'Paid online'} {order.shippingAddress && `· ${order.shippingAddress.recipientName}, ${order.shippingAddress.line1}, ${order.shippingAddress.city}`}
        {order.customerNote && <span className="block">Note: {order.customerNote}</span>}
      </p>
      {sub.requiresPrescription && <p className="text-xs">Prescription: {sub.rxStatus ?? 'not uploaded'}</p>}

      <div className="flex flex-wrap items-end gap-2">
        {['paid', 'placed', 'rx_verified'].includes(st) && (
          <>
            <Button disabled={busy} onClick={() => act({ action: 'accept' })}>
              Accept
            </Button>
            <Input placeholder="Reason for rejecting" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Button variant="danger" disabled={busy || reason.length < 3} onClick={() => act({ action: 'reject', reason })}>
              Reject
            </Button>
          </>
        )}
        {st === 'awaiting_rx' && <span className="text-gray-600">Waiting for the prescription to be verified by your pharmacist.</span>}
        {st === 'processing' && (
          <>
            <Button disabled={busy} onClick={() => act({ action: 'ready_for_pickup' })}>
              {isPickup ? 'Ready for pickup' : 'Ready for rider'}
            </Button>
            {!isPickup && (
              <>
                <Input placeholder="Courier name" value={courier.name} onChange={(e) => setCourier({ ...courier, name: e.target.value })} />
                <Input placeholder="Tracking no." value={courier.trackingNumber} onChange={(e) => setCourier({ ...courier, trackingNumber: e.target.value })} />
                <Button variant="secondary" disabled={busy || courier.name.length < 2} onClick={() => act({ action: 'ship', courier: { name: courier.name, trackingNumber: courier.trackingNumber || undefined } })}>
                  Ship with courier
                </Button>
              </>
            )}
          </>
        )}
        {((st === 'ready_for_pickup' && isPickup) || (st === 'shipped' && d.delivery?.mode === 'third_party')) && (
          <>
            <Input placeholder="Customer's 6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" />
            {isCod && (
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={cash} onChange={(e) => setCash(e.target.checked)} /> Cash received
              </label>
            )}
            <Button disabled={busy || code.length !== 6 || (isCod && !cash)} onClick={() => act({ action: isPickup ? 'picked_up_by_customer' : 'courier_delivered', handoverCode: code, cashCollected: isCod ? cash : undefined })}>
              Confirm handover
            </Button>
            <button onClick={resend} className="text-xs text-brand-700 underline">
              Resend code
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <SellerOrders />
    </Suspense>
  );
}
