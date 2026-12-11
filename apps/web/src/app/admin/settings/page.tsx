'use client';

import { useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

type Field = { key: string; label: string; kind: 'percent' | 'int' | 'bool' | 'policy' | 'json'; hint?: string };

const GROUPS: Array<{ title: string; fields: Field[] }> = [
  {
    title: 'Platform',
    fields: [{ key: 'platform.maintenance_mode', label: 'Maintenance mode', kind: 'bool', hint: 'Customers and sellers see a maintenance notice; admins keep access.' }],
  },
  {
    title: 'Money',
    fields: [
      { key: 'commission.default_bps', label: 'Default commission (%)', kind: 'percent' },
      { key: 'tax.vat_bps', label: 'VAT (%)', kind: 'percent' },
      { key: 'payments.cod_enabled', label: 'Cash on delivery enabled', kind: 'bool' },
      { key: 'payments.escrow_release_days_after_delivery', label: 'Escrow release (days after delivery)', kind: 'int' },
      { key: 'payouts.min_amount', label: 'Minimum payout (RWF)', kind: 'int' },
      { key: 'currency.rates', label: 'Display currency rates (JSON)', kind: 'json', hint: 'e.g. {"base":"RWF","USD":0.00077}' },
    ],
  },
  {
    title: 'Pharmacy rules',
    fields: [
      { key: 'rx.prescription_validity_days', label: 'Prescription validity (days)', kind: 'int' },
      { key: 'rx.controlled_substances_policy', label: 'Controlled substances', kind: 'policy' },
      { key: 'inventory.min_days_to_expiry', label: 'Minimum days to expiry to sell', kind: 'int' },
      { key: 'inventory.near_expiry_alert_days', label: 'Near-expiry alert (days)', kind: 'int' },
    ],
  },
];

export default function AdminSettings() {
  const [saved, setSaved] = useState<Record<string, any> | null>(null);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);

  const toDraft = (s: Record<string, any>) => {
    const d: Record<string, string | boolean> = {};
    for (const g of GROUPS)
      for (const f of g.fields) {
        const v = s[f.key];
        d[f.key] = f.kind === 'bool' ? !!v : f.kind === 'percent' ? String((v ?? 0) / 100) : f.kind === 'json' ? JSON.stringify(v ?? {}) : String(v ?? '');
      }
    return d;
  };
  useEffect(() => {
    api('/admin/settings').then(
      (s) => {
        setSaved(s);
        setDraft(toDraft(s));
      },
      (err) => setError(errorMessage(err)),
    );
  }, []);

  const save = async () => {
    setError('');
    setOk('');
    const body: Record<string, unknown> = {};
    try {
      for (const g of GROUPS)
        for (const f of g.fields) {
          const v = draft[f.key];
          const value = f.kind === 'bool' ? v : f.kind === 'percent' ? Math.round(Number(v) * 100) : f.kind === 'int' ? Math.round(Number(v)) : f.kind === 'json' ? JSON.parse(String(v)) : v;
          if (JSON.stringify(value) !== JSON.stringify(saved?.[f.key])) body[f.key] = value;
        }
    } catch {
      setError('The currency rates are not valid JSON.');
      return;
    }
    if (!Object.keys(body).length) {
      setOk('Nothing changed.');
      return;
    }
    if (body['platform.maintenance_mode'] === true && !window.confirm('Turn on maintenance mode? The shop closes for everyone except admins.')) return;
    setBusy(true);
    try {
      await api('/admin/settings', { method: 'PATCH', body });
      const fresh = await api('/admin/settings');
      setSaved(fresh);
      setDraft(toDraft(fresh));
      setOk(`Saved ${Object.keys(body).length} setting(s).`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!saved) return error ? <Alert>{error}</Alert> : <Spinner />;
  return (
    <div className="max-w-3xl space-y-4">
      {GROUPS.map((g) => (
        <Card key={g.title} title={g.title}>
          <div className="grid gap-3 md:grid-cols-2">
            {g.fields.map((f) =>
              f.kind === 'bool' ? (
                <label key={f.key} className="flex items-start gap-2 text-sm md:col-span-2">
                  <input type="checkbox" className="mt-1" checked={!!draft[f.key]} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.checked })} />
                  <span>
                    <span className="font-medium">{f.label}</span>
                    {f.hint && <span className="block text-gray-500">{f.hint}</span>}
                  </span>
                </label>
              ) : f.kind === 'policy' ? (
                <label key={f.key} className="block text-sm">
                  <span className="mb-1 block font-medium text-gray-700">{f.label}</span>
                  <select value={String(draft[f.key])} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} className="w-full rounded-md border border-gray-300 px-3 py-2">
                    <option value="block">Block sale online</option>
                    <option value="extra_verification">Allow with extra pharmacist verification</option>
                  </select>
                </label>
              ) : (
                <div key={f.key} className={f.kind === 'json' ? 'md:col-span-2' : ''}>
                  <Input label={f.label} value={String(draft[f.key] ?? '')} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} inputMode={f.kind === 'json' ? 'text' : 'decimal'} />
                  {f.hint && <p className="mt-1 text-xs text-gray-500">{f.hint}</p>}
                </div>
              ),
            )}
          </div>
        </Card>
      ))}
      <Alert>{error}</Alert>
      <Alert kind="success">{ok}</Alert>
      <Button disabled={busy} onClick={save}>
        Save changes
      </Button>
    </div>
  );
}
