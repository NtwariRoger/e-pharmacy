'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { useAuth, useI18n } from '@/components/providers';
import { Alert, Badge, Button, Card, Input, RequireAuth } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date } from '@/lib/format';

function Account() {
  const { t } = useI18n();
  const { user, reload } = useAuth();
  const [names, setNames] = useState({ firstName: user?.firstName ?? '', lastName: user?.lastName ?? '' });
  const [rx, setRx] = useState<any[]>([]);
  const [inbox, setInbox] = useState<any[]>([]);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    api('/prescriptions?limit=20').then((p) => setRx(p.items)).catch(() => undefined);
    api('/notifications?limit=20').then((p) => setInbox(p.items)).catch(() => undefined);
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/users/me', { method: 'PATCH', body: names });
      await reload();
      setMsg({ kind: 'success', text: 'Saved.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    }
  };

  const readAll = async () => {
    await api('/notifications/read-all', { method: 'POST' }).catch(() => undefined);
    setInbox((items) => items.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
  };

  const exportData = async () => {
    const data = await api('/users/me/export');
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ropharma-my-data.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title={t('nav.account')}>
        <form onSubmit={save} className="space-y-3">
          {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
          <Input label={t('auth.firstName')} value={names.firstName} onChange={(e) => setNames({ ...names, firstName: e.target.value })} />
          <Input label={t('auth.lastName')} value={names.lastName} onChange={(e) => setNames({ ...names, lastName: e.target.value })} />
          <p className="text-sm text-gray-600">
            {user?.email} {user?.phone && `· ${user.phone}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button>{t('common.save')}</Button>
            <Button type="button" variant="secondary" onClick={exportData}>
              Download my data
            </Button>
          </div>
        </form>
      </Card>

      <Card title="Notifications" actions={<button onClick={readAll} className="text-xs text-brand-700 underline">Mark all read</button>}>
        {inbox.length === 0 && <p className="text-sm text-gray-500">No notifications.</p>}
        <ul className="divide-y divide-gray-100 text-sm">
          {inbox.map((n) => (
            <li key={n._id} className={`py-2 ${n.readAt ? 'text-gray-500' : ''}`}>
              <div className="font-medium">{n.title}</div>
              <div>{n.body}</div>
              <div className="text-xs text-gray-400">{date(n.createdAt, true)}</div>
              {n.data?.link?.startsWith('/') && (
                <Link href={n.data.link} className="text-xs text-brand-700 underline">
                  {t('common.details')}
                </Link>
              )}
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Prescriptions">
        {rx.length === 0 && <p className="text-sm text-gray-500">No prescriptions uploaded.</p>}
        <ul className="divide-y divide-gray-100 text-sm">
          {rx.map((p) => (
            <li key={p._id} className="flex items-center justify-between py-2">
              <span>
                {date(p.createdAt)} · {p.files?.length ?? 0} file(s)
                {p.validUntil && <span className="text-gray-500"> · valid until {date(p.validUntil)}</span>}
              </span>
              <Badge status={p.status} />
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export default function AccountPage() {
  return (
    <RequireAuth>
      <Account />
    </RequireAuth>
  );
}
