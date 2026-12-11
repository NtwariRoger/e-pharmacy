'use client';

import { Role } from '@ropharma/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, Input, RequireAuth, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, money } from '@/lib/format';

type Scope = 'active' | 'available' | 'history';

function Deliveries() {
  const [scope, setScope] = useState<Scope>('active');
  const [items, setItems] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const [sharing, setSharing] = useState(false);
  const watchId = useRef<number | null>(null);
  const lastSent = useRef(0);

  const load = useCallback(async () => {
    try {
      setItems((await api(`/rider/deliveries?scope=${scope}&limit=50`)).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [scope]);
  useEffect(() => {
    setItems(null);
    load();
  }, [load]);

  // Share live location for active deliveries (at most every 30 s) so customers can track them.
  useEffect(() => {
    const active = (items ?? []).filter((d) => ['picked_up', 'in_transit'].includes(d.status));
    if (scope !== 'active' || !sharing || !active.length || !navigator.geolocation) return;
    watchId.current = navigator.geolocation.watchPosition((pos) => {
      if (Date.now() - lastSent.current < 30_000) return;
      lastSent.current = Date.now();
      for (const d of active) api(`/rider/deliveries/${d._id}/location`, { body: { location: [pos.coords.longitude, pos.coords.latitude] } }).catch(() => undefined);
    });
    return () => {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
    };
  }, [items, scope, sharing]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {(['active', 'available', 'history'] as Scope[]).map((s) => (
          <button key={s} onClick={() => setScope(s)} className={`rounded-full border px-3 py-1 capitalize ${scope === s ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-300 bg-white'}`}>
            {s === 'available' ? 'Available jobs' : s}
          </button>
        ))}
        {scope === 'active' && (
          <label className="ml-auto flex items-center gap-2">
            <input type="checkbox" checked={sharing} onChange={(e) => setSharing(e.target.checked)} /> Share my location
          </label>
        )}
      </div>
      <Alert>{error}</Alert>
      {!items ? (
        <Spinner />
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-500">Nothing here.</p>
      ) : (
        items.map((d) => <DeliveryCard key={d._id} d={d} scope={scope} onChanged={load} />)
      )}
    </div>
  );
}

function DeliveryCard({ d, scope, onChanged }: { d: any; scope: Scope; onChanged: () => void }) {
  const [code, setCode] = useState('');
  const [cash, setCash] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const call = async (path: string, body?: unknown) => {
    setBusy(true);
    setError('');
    try {
      await api(`/rider/deliveries/${d._id}${path}`, { method: 'POST', body });
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const a = d.dropoffAddress ?? {};
  const cod = d.codAmount > 0;
  return (
    <Card title={d.sellerId?.businessName ?? 'Pickup'} actions={<Badge status={d.status} />}>
      <div className="space-y-2 text-sm">
        <Alert>{error}</Alert>
        <p>
          <strong>Pick up:</strong> {d.pickupAddress?.line1 ?? d.sellerId?.address?.line1 ?? ''} {d.sellerId?.contact?.phone && `· ${d.sellerId.contact.phone}`}
        </p>
        <p>
          <strong>Deliver to:</strong> {[a.recipientName, a.line1, a.sector, a.district, a.city].filter(Boolean).join(', ')}
          {a.phone && (
            <a href={`tel:${a.phone}`} className="ml-2 text-brand-700 underline">
              {a.phone}
            </a>
          )}
        </p>
        {a.instructions && <p className="text-gray-600">Note: {a.instructions}</p>}
        <p className="text-gray-600">
          Fee {money(d.fee)} {cod && <strong className="text-amber-800">· Collect cash {money(d.codAmount)}</strong>} {d.coldChain && '· ❄ cold chain'} {d.scheduledFor && `· scheduled ${date(d.scheduledFor, true)}`}
        </p>

        {scope === 'available' && (
          <Button disabled={busy} onClick={() => call('/accept')}>
            Accept job
          </Button>
        )}
        {scope === 'active' && d.status === 'assigned' && (
          <Button disabled={busy} onClick={() => call('/status', { action: 'picked_up' })}>
            Picked up from pharmacy
          </Button>
        )}
        {scope === 'active' && d.status === 'picked_up' && (
          <Button variant="secondary" disabled={busy} onClick={() => call('/status', { action: 'in_transit' })}>
            On my way
          </Button>
        )}
        {scope === 'active' && ['picked_up', 'in_transit'].includes(d.status) && (
          <div className="flex flex-wrap items-end gap-2 border-t border-gray-100 pt-2">
            <Input label="Customer's code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" />
            {cod && (
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={cash} onChange={(e) => setCash(e.target.checked)} /> Cash received
              </label>
            )}
            <Button disabled={busy || code.length !== 6 || (cod && !cash)} onClick={() => call('/deliver', { handoverCode: code, cashCollected: cod ? cash : undefined })}>
              Delivered
            </Button>
            <Input placeholder="Why it failed" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Button variant="danger" disabled={busy || reason.length < 3} onClick={() => call('/status', { action: 'failed', reason })}>
              Failed
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

export default function RiderPage() {
  return (
    <RequireAuth roles={[Role.RIDER]}>
      <h1 className="mb-4 text-xl font-semibold">Deliveries</h1>
      <Deliveries />
    </RequireAuth>
  );
}
