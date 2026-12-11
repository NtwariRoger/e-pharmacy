'use client';

import { Role } from '@ropharma/shared';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, RequireAuth, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, fileUrl } from '@/lib/format';

function Queue() {
  const [scope, setScope] = useState<'open' | 'mine'>('open');
  const [items, setItems] = useState<any[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const page = await api(`/pharmacist/queue?scope=${scope}&limit=50`);
      setItems(page.items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [scope]);
  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000); // new prescriptions arrive continuously
    return () => clearInterval(timer);
  }, [load]);

  const open = async (id: string) => {
    setError('');
    try {
      await api(`/pharmacist/queue/${id}/claim`, { method: 'POST' });
      setSelected(id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
      <div className="space-y-3">
        <div className="flex gap-2 text-sm">
          {(['open', 'mine'] as const).map((s) => (
            <button key={s} onClick={() => setScope(s)} className={`rounded-full border px-3 py-1 ${scope === s ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-300 bg-white'}`}>
              {s === 'open' ? 'Waiting' : 'Claimed by me'}
            </button>
          ))}
        </div>
        <Alert>{error}</Alert>
        {!items ? (
          <Spinner />
        ) : items.length === 0 ? (
          <p className="text-sm text-gray-500">No prescriptions waiting. 🎉</p>
        ) : (
          <ul className="space-y-2">
            {items.map((s) => (
              <li key={s._id}>
                <button onClick={() => open(s._id)} className={`w-full rounded-lg border bg-white p-3 text-left text-sm hover:border-brand-500 ${selected === s._id ? 'border-brand-600' : 'border-gray-200'}`}>
                  <div className="flex justify-between">
                    <span className="font-medium">{s.subOrderNumber}</span>
                    <span className="text-xs text-gray-500">{date(s.createdAt, true)}</span>
                  </div>
                  <div className="text-xs text-gray-600">{s.items.map((i: any) => `${i.quantity}× ${i.name}`).join(', ')}</div>
                  {s.hasControlled && <span className="mt-1 inline-block rounded bg-red-100 px-1.5 text-[10px] font-semibold text-red-800">CONTROLLED</span>}
                  {s.claimedByMe && <span className="ml-1 mt-1 inline-block rounded bg-blue-100 px-1.5 text-[10px] font-semibold text-blue-800">CLAIMED BY YOU</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>{selected ? <Review subOrderId={selected} onDecided={() => { setSelected(null); load(); }} /> : <p className="text-sm text-gray-500">Select a prescription to review it.</p>}</div>
    </div>
  );
}

function Review({ subOrderId, onDecided }: { subOrderId: string; onDecided: () => void }) {
  const [d, setD] = useState<any>(null);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setD(null);
    setAck(false);
    api(`/pharmacist/queue/${subOrderId}`).then(setD).catch((err) => setError(errorMessage(err)));
  }, [subOrderId]);

  const decide = async (decision: 'approved' | 'rejected' | 'clarification_requested', e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/pharmacist/decisions', {
        body: { subOrderId, decision, reason: reason || undefined, notes: notes || undefined, acknowledgeWarnings: ack || undefined },
      });
      onDecided();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!d) return error ? <Alert>{error}</Alert> : <Spinner />;
  const rx = d.prescription;
  const major = d.interactionWarnings?.some((w: any) => w.severity === 'major');

  return (
    <div className="space-y-4">
      <Alert>{error}</Alert>
      <Card title={`Order ${d.subOrder.subOrderNumber}`} actions={<Badge status={d.subOrder.status} />}>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-1 text-sm">
            <p>
              <strong>Patient:</strong> {rx.patientName ?? d.customer?.name} {rx.patientDob && `· born ${rx.patientDob}`}
              {d.customer?.age !== undefined && ` · account holder ${d.customer.age} y`}
            </p>
            {rx.prescriber?.name && (
              <p>
                <strong>Prescriber:</strong> {rx.prescriber.name} {rx.prescriber.licenseNumber} {rx.prescriber.facility}
              </p>
            )}
            {rx.issuedAt && <p>Issued {date(rx.issuedAt)} · valid until {date(rx.validUntil)}</p>}
            {rx.customerNote && <p className="italic text-gray-600">“{rx.customerNote}”</p>}
            <h3 className="pt-2 font-medium">Ordered</h3>
            <ul>
              {d.subOrder.items.map((i: any) => (
                <li key={i.productId}>
                  {i.quantity} × {i.name} {i.strength} {i.genericName && <span className="text-gray-500">({i.genericName})</span>}
                  {i.isControlled && <span className="ml-1 text-xs font-semibold text-red-700">controlled</span>}
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-2">
            {rx.files.map((f: any, idx: number) =>
              f.mimeType === 'application/pdf' ? (
                <a key={idx} href={fileUrl(f.url)} target="_blank" rel="noopener noreferrer" className="block rounded border border-gray-200 p-3 text-sm text-brand-700 underline">
                  Open PDF {idx + 1}
                </a>
              ) : (
                <a key={idx} href={fileUrl(f.url)} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={fileUrl(f.url)} alt={`Prescription page ${idx + 1}`} className="max-h-96 w-full rounded border border-gray-200 object-contain" />
                </a>
              ),
            )}
            <p className="text-xs text-gray-500">Links expire after a few minutes. Every view is logged.</p>
          </div>
        </div>
      </Card>

      {d.interactionWarnings?.length > 0 && (
        <Card title="Interaction warnings">
          <ul className="space-y-1 text-sm">
            {d.interactionWarnings.map((w: any, i: number) => (
              <li key={i} className={w.severity === 'major' ? 'text-red-800' : 'text-amber-800'}>
                <strong>{w.severity.toUpperCase()}</strong> {w.drugs.join(' + ')}: {w.message}
              </li>
            ))}
          </ul>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I have reviewed these warnings
          </label>
          <p className="mt-1 text-xs text-gray-500">Automated screening from a limited rule set. It does not replace your professional judgement.</p>
        </Card>
      )}

      <Card title="Decision">
        <form onSubmit={(e) => decide('approved', e)} className="space-y-3">
          {d.controlledSubstances && <Alert kind="info">Controlled substance. Policy: {d.controlledPolicy === 'block' ? 'cannot be dispensed online' : 'record your verification notes'}.</Alert>}
          <Input label="Message to the customer (required to reject or ask for clarification)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-gray-700">Internal notes (encrypted, not shown to the customer)</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} className="w-full rounded-md border border-gray-300 p-2" />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || (major && !ack)}>Approve</Button>
            <Button type="button" variant="secondary" disabled={busy || reason.length < 3} onClick={() => decide('clarification_requested')}>
              Ask for clarification
            </Button>
            <Button type="button" variant="danger" disabled={busy || reason.length < 3} onClick={() => decide('rejected')}>
              Reject
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

export default function PharmacistPage() {
  return (
    <RequireAuth roles={[Role.PHARMACIST]}>
      <h1 className="mb-4 text-xl font-semibold">Prescription queue</h1>
      <Queue />
    </RequireAuth>
  );
}
