'use client';

import { hasPermission, Permission, Role } from '@ropharma/shared';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/providers';
import { Alert, Badge, Button, Input, Spinner, Table } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, label, money } from '@/lib/format';

const STATUSES = ['requested', 'approved', 'processing', 'paid', 'failed', 'rejected'];

export default function AdminPayouts() {
  const { user } = useAuth();
  const canApprove = !!user && hasPermission(user.role as Role, [Permission.PAYOUTS_APPROVE]);
  const [status, setStatus] = useState('requested');
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setRows((await api(`/admin/payouts?limit=50${status ? `&status=${status}` : ''}`)).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [status]);
  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 text-sm">
        {['', ...STATUSES].map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={`rounded-full border px-3 py-1 ${status === s ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-300 bg-white'}`}>
            {s ? label(s) : 'All'}
          </button>
        ))}
      </div>
      <p className="text-sm text-gray-600">Approving a mobile-money payout sends it at once. Bank transfers are made outside the platform: record the bank reference here once done. You cannot approve a payout you requested.</p>
      <Alert>{error}</Alert>
      {!rows ? (
        <Spinner />
      ) : (
        <Table head={['Requested', 'Seller', 'Amount', 'Destination', 'Status', canApprove ? 'Action' : '']} empty={!rows.length}>
          {rows.map((p) => (
            <PayoutRow key={p._id} p={p} canApprove={canApprove} onDone={load} />
          ))}
        </Table>
      )}
    </div>
  );
}

function PayoutRow({ p, canApprove, onDone }: { p: any; canApprove: boolean; onDone: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const post = async (path: string, body: unknown) => {
    setBusy(true);
    setError('');
    try {
      await api(`/admin/payouts/${p._id}/${path}`, { method: 'POST', body });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const d = p.destination ?? {};
  return (
    <tr className="align-top">
      <td className="px-3 py-2">{date(p.createdAt, true)}</td>
      <td className="px-3 py-2">{p.sellerId?.businessName}</td>
      <td className="px-3 py-2">
        {money(p.amount, p.currency)}
        {p.fee ? <div className="text-xs text-gray-500">fee {money(p.fee, p.currency)}</div> : null}
      </td>
      <td className="px-3 py-2">
        {label(d.type)} · {d.accountName} {d.bankName && `· ${d.bankName}`} {d.accountNumberLast4 && `· ••${d.accountNumberLast4}`}
      </td>
      <td className="px-3 py-2">
        <Badge status={p.status} />
        {p.failureReason && <div className="text-xs text-red-700">{p.failureReason}</div>}
        {p.providerReference && <div className="text-xs text-gray-500">Ref {p.providerReference}</div>}
      </td>
      <td className="space-y-1 px-3 py-2">
        {canApprove && p.status === 'requested' && (
          <>
            <Input placeholder="Reason (to reject)" value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex gap-1">
              <Button disabled={busy} onClick={() => post('decision', { decision: 'approve' })}>
                Approve
              </Button>
              <Button variant="danger" disabled={busy || text.length < 3} onClick={() => post('decision', { decision: 'reject', reason: text })}>
                Reject
              </Button>
            </div>
          </>
        )}
        {canApprove && ['approved', 'processing'].includes(p.status) && (
          <>
            <Input placeholder="Bank reference / failure reason" value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex gap-1">
              <Button disabled={busy || text.length < 3} onClick={() => post('complete', { outcome: 'paid', providerReference: text })}>
                Mark paid
              </Button>
              <Button variant="danger" disabled={busy || text.length < 3} onClick={() => post('complete', { outcome: 'failed', reason: text })}>
                Failed
              </Button>
            </div>
          </>
        )}
        <Alert>{error}</Alert>
      </td>
    </tr>
  );
}
