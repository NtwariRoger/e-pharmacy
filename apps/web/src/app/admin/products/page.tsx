'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, fileUrl, money } from '@/lib/format';

export default function AdminProducts() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setRows((await api('/admin/products/moderation?limit=50')).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">Listings waiting for compliance review. Approving makes them visible in the store.</p>
      <Alert>{error}</Alert>
      {!rows ? <Spinner /> : rows.length === 0 ? <p className="text-sm text-gray-500">The moderation queue is empty.</p> : rows.map((p) => <Listing key={p._id} p={p} onDone={load} />)}
    </div>
  );
}

function Listing({ p, onDone }: { p: any; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/products/${p._id}/moderate`, { method: 'POST', body: { decision, note: note || undefined } });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const img = p.images?.[0]?.url;
  return (
    <Card
      title={
        <>
          {p.name} {p.strength && <span className="font-normal text-gray-500">{p.strength}</span>}
        </>
      }
      actions={
        <div className="flex gap-1">
          {p.isRx && <Badge status="rx" />}
          {p.isControlled && <Badge status="controlled" />}
        </div>
      }
    >
      <div className="flex gap-4 text-sm">
        {img && <img src={fileUrl(img)} alt="" className="h-20 w-20 rounded object-cover" />}
        <div className="flex-1 space-y-1">
          <p>
            {p.genericName && <>Generic: {p.genericName} · </>}SKU {p.sku} · {money(p.price)}
          </p>
          <p className="text-gray-600">
            Seller: {p.sellerId?.businessName} <Badge status={p.sellerId?.status} /> · submitted {date(p.createdAt)}
          </p>
          {p.moderation?.note && <p className="text-gray-600">Previous note: {p.moderation.note}</p>}
          <div className="flex flex-wrap items-end gap-2 pt-2">
            <Input placeholder="Note to the seller" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button disabled={busy} onClick={() => decide('approve')}>
              Approve
            </Button>
            <Button variant="danger" disabled={busy || note.length < 3} onClick={() => decide('reject')}>
              Reject
            </Button>
          </div>
          <Alert>{error}</Alert>
        </div>
      </div>
    </Card>
  );
}
