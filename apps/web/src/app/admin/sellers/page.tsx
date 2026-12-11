'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner, Table } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, fileUrl, label } from '@/lib/format';

const STATUSES = ['pending_review', 'approved', 'suspended', 'rejected', 'draft'];

export default function AdminSellers() {
  const [status, setStatus] = useState('pending_review');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const params = new URLSearchParams({ limit: '50' });
    if (status) params.set('status', status);
    if (q) params.set('q', q);
    try {
      setRows((await api(`/admin/sellers?${params}`)).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [status, q]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm">
          <span className="mb-1 block font-medium text-gray-700">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-md border border-gray-300 px-3 py-2">
            <option value="">All</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {label(s)}
              </option>
            ))}
          </select>
        </label>
        <Input label="Store name" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Alert>{error}</Alert>
      {!rows ? (
        <Spinner />
      ) : (
        <Table head={['Store', 'Type', 'City', 'Licence', 'Submitted', 'Status', '']} empty={!rows.length}>
          {rows.map((s) => (
            <tr key={s._id}>
              <td className="px-3 py-2 font-medium">{s.businessName}</td>
              <td className="px-3 py-2">{label(s.type)}</td>
              <td className="px-3 py-2">{s.address?.city}</td>
              <td className="px-3 py-2">
                {s.license?.number} {s.license?.expiresAt && <span className="text-gray-500">· exp. {date(s.license.expiresAt)}</span>}
              </td>
              <td className="px-3 py-2">{date(s.submittedAt)}</td>
              <td className="px-3 py-2">
                <Badge status={s.status} />
              </td>
              <td className="px-3 py-2">
                <button className="text-brand-700 underline" onClick={() => setOpenId(openId === s._id ? null : s._id)}>
                  {openId === s._id ? 'Close' : 'Review'}
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {openId && <SellerReview id={openId} onDone={() => { setOpenId(null); load(); }} />}
    </div>
  );
}

function SellerReview({ id, onDone }: { id: string; onDone: () => void }) {
  const [s, setS] = useState<any>(null);
  const [docs, setDocs] = useState<Record<string, 'accepted' | 'rejected'>>({});
  const [reason, setReason] = useState('');
  const [commission, setCommission] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setS(null);
    api(`/admin/sellers/${id}`).then(
      (data) => {
        setS(data);
        setCommission(data.commissionBps != null ? String(data.commissionBps / 100) : '');
      },
      (err) => setError(errorMessage(err)),
    );
  }, [id]);

  const decide = async (decision: 'approve' | 'reject' | 'suspend' | 'reinstate') => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/sellers/${id}/decision`, {
        method: 'POST',
        body: {
          decision,
          reason: reason || undefined,
          commissionBps: commission === '' ? undefined : Math.round(Number(commission) * 100),
          documents: Object.entries(docs).map(([docId, st]) => ({ id: docId, status: st })),
        },
      });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!s) return error ? <Alert>{error}</Alert> : <Spinner />;
  return (
    <Card title={s.businessName} actions={<Badge status={s.status} />}>
      <div className="grid gap-4 text-sm md:grid-cols-2">
        <div className="space-y-1">
          <p>
            <strong>Owner:</strong> {s.owner?.firstName} {s.owner?.lastName} · {s.owner?.email} · {s.owner?.phone}
          </p>
          <p>
            <strong>Licence:</strong> {s.license?.number} ({s.license?.issuer}) · expires {date(s.license?.expiresAt)}
          </p>
          {s.tin && (
            <p>
              <strong>TIN:</strong> {s.tin}
            </p>
          )}
          <p>
            <strong>Address:</strong> {[s.address?.line1, s.address?.sector, s.address?.district, s.address?.city].filter(Boolean).join(', ')}
          </p>
          {s.statusReason && <p className="text-gray-600">Last note: {s.statusReason}</p>}
          {s.productsByStatus?.length > 0 && <p>Listings: {s.productsByStatus.map((p: any) => `${p.n} ${label(p._id)}`).join(' · ')}</p>}
        </div>
        <div>
          <h3 className="mb-2 font-medium">KYC documents</h3>
          {!s.kycDocuments?.length && <p className="text-gray-500">No documents uploaded.</p>}
          <ul className="space-y-2">
            {s.kycDocuments?.map((d: any) => (
              <li key={d._id} className="flex flex-wrap items-center gap-2">
                <a href={fileUrl(d.url)} target="_blank" rel="noreferrer" className="text-brand-700 underline">
                  {label(d.type)}
                </a>
                <Badge status={docs[d._id] ?? d.status} />
                <button className="text-xs text-green-700 underline" onClick={() => setDocs({ ...docs, [d._id]: 'accepted' })}>
                  Accept
                </button>
                <button className="text-xs text-red-700 underline" onClick={() => setDocs({ ...docs, [d._id]: 'rejected' })}>
                  Reject
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-gray-100 pt-3">
        <Input label="Commission % (blank = platform default)" value={commission} onChange={(e) => setCommission(e.target.value)} inputMode="decimal" />
        <Input label="Reason (required to reject or suspend)" value={reason} onChange={(e) => setReason(e.target.value)} />
        {s.status === 'pending_review' && (
          <Button disabled={busy} onClick={() => decide('approve')}>
            Approve
          </Button>
        )}
        {s.status === 'pending_review' && (
          <Button variant="danger" disabled={busy || reason.length < 3} onClick={() => decide('reject')}>
            Reject
          </Button>
        )}
        {s.status === 'approved' && (
          <Button variant="danger" disabled={busy || reason.length < 3} onClick={() => decide('suspend')}>
            Suspend
          </Button>
        )}
        {s.status === 'suspended' && (
          <Button disabled={busy} onClick={() => decide('reinstate')}>
            Reinstate
          </Button>
        )}
      </div>
      <div className="mt-2">
        <Alert>{error}</Alert>
      </div>
    </Card>
  );
}
