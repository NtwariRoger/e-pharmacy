'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner, Stat, Table } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, label, money } from '@/lib/format';

export default function SellerPayouts() {
  const [store, setStore] = useState<any>(null);
  const [wallet, setWallet] = useState<any>(null);
  const [payouts, setPayouts] = useState<any[]>([]);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState({ type: 'mtn_momo', accountName: '', accountNumber: '', bankName: '' });
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  // A fresh key per request attempt: a double click cannot create two payouts.
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());

  const load = useCallback(async () => {
    try {
      const [s, w, p] = await Promise.all([api('/seller/store'), api('/seller/wallet?limit=20'), api('/seller/payouts?limit=20')]);
      setStore(s);
      setWallet(w);
      setPayouts(p.items);
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const balances = useMemo(() => wallet?.wallet ?? store?.wallets?.[0] ?? {}, [wallet, store]);

  const request = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/seller/payouts', { body: { amount: Math.round(Number(amount)) }, headers: { 'Idempotency-Key': requestKey } });
      setRequestKey(crypto.randomUUID());
      setAmount('');
      setMsg({ kind: 'success', text: 'Payout requested. Our finance team will review it.' });
      load();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    }
  };

  const addMethod = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/seller/store/payout-methods', { body: { ...method, bankName: method.type === 'bank' ? method.bankName : undefined, isDefault: true } });
      setMethod({ type: 'mtn_momo', accountName: '', accountNumber: '', bankName: '' });
      setMsg({ kind: 'success', text: 'Payout method saved.' });
      load();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    }
  };

  const cancel = async (id: string) => {
    try {
      await api(`/seller/payouts/${id}/cancel`, { method: 'POST' });
      load();
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    }
  };

  if (!store && !msg) return <Spinner />;
  const entries: any[] = wallet?.entries ?? wallet?.items ?? [];

  return (
    <div className="space-y-6">
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Available" value={money(balances.available ?? 0)} />
        <Stat label="In escrow" value={money(balances.pending ?? 0)} hint="Released a few days after delivery" />
        <Stat label="Payout in progress" value={money(balances.reserved ?? 0)} />
        <Stat label="Owed to platform" value={money(balances.due ?? 0)} hint="Commission on cash orders" />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Request a payout">
          <form onSubmit={request} className="space-y-3">
            <Input label="Amount (RWF)" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} required />
            <p className="text-xs text-gray-500">Paid to your default method: {store?.payoutMethods?.find((m: any) => m.isDefault) ? `${label(store.payoutMethods.find((m: any) => m.isDefault).type)} ••${store.payoutMethods.find((m: any) => m.isDefault).accountNumberLast4 ?? ''}` : 'none yet — add one'}</p>
            <Button disabled={!store?.payoutMethods?.length}>Request</Button>
          </form>
        </Card>
        <Card title="Add payout method">
          <form onSubmit={addMethod} className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-gray-700">Type</span>
              <select value={method.type} onChange={(e) => setMethod({ ...method, type: e.target.value })} className="w-full rounded-md border border-gray-300 px-3 py-2">
                <option value="mtn_momo">MTN MoMo</option>
                <option value="airtel_money">Airtel Money</option>
                <option value="bank">Bank transfer</option>
              </select>
            </label>
            <Input label="Account name" value={method.accountName} onChange={(e) => setMethod({ ...method, accountName: e.target.value })} required />
            <Input label={method.type === 'bank' ? 'Account number' : 'Phone number'} value={method.accountNumber} onChange={(e) => setMethod({ ...method, accountNumber: e.target.value })} required />
            {method.type === 'bank' && <Input label="Bank" value={method.bankName} onChange={(e) => setMethod({ ...method, bankName: e.target.value })} required />}
            <div className="sm:col-span-2">
              <Button>Save</Button>
            </div>
          </form>
        </Card>
      </div>

      <Card title="Payouts">
        <Table head={['Date', 'Amount', 'Method', 'Status', '']} empty={payouts.length === 0}>
          {payouts.map((p) => (
            <tr key={p._id}>
              <td className="px-3 py-2">{date(p.createdAt, true)}</td>
              <td className="px-3 py-2">{money(p.amount, p.currency)}</td>
              <td className="px-3 py-2">{label(p.destination?.type)}</td>
              <td className="px-3 py-2">
                <Badge status={p.status} />
                {p.failureReason && <div className="text-xs text-red-700">{p.failureReason}</div>}
              </td>
              <td className="px-3 py-2">
                {p.status === 'requested' && (
                  <button onClick={() => cancel(p._id)} className="text-xs text-gray-600 underline">
                    Cancel
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Card>

      {entries.length > 0 && (
        <Card title="Wallet statement">
          <Table head={['Date', 'Type', 'Bucket', 'Amount', 'Balance']}>
            {entries.map((e) => (
              <tr key={e._id}>
                <td className="px-3 py-2">{date(e.createdAt, true)}</td>
                <td className="px-3 py-2">{label(e.type)}</td>
                <td className="px-3 py-2">{e.bucket}</td>
                <td className={`px-3 py-2 ${e.direction === 'debit' ? 'text-red-700' : 'text-green-700'}`}>
                  {e.direction === 'debit' ? '−' : '+'}
                  {money(e.amount, e.currency)}
                </td>
                <td className="px-3 py-2">{money(e.balanceAfter, e.currency)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
    </div>
  );
}
