'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { useAuth, useI18n } from '@/components/providers';
import { Alert, Button, Input } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export default function RegisterPage() {
  const { t, locale } = useI18n();
  const { completeLogin } = useAuth();
  const router = useRouter();
  const [f, setF] = useState({ firstName: '', lastName: '', email: '', phone: '', password: '', seller: false, acceptTerms: false });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api('/auth/register', {
        body: {
          firstName: f.firstName,
          lastName: f.lastName,
          email: f.email || undefined,
          phone: f.phone || undefined,
          password: f.password,
          accountType: f.seller ? 'seller' : 'customer',
          language: locale,
          acceptTerms: f.acceptTerms,
        },
        headers: { 'X-Token-Transport': 'cookie' },
      });
      await completeLogin(r);
      router.push(f.seller ? '/seller/onboarding' : '/');
    } catch (err) {
      setError(errorMessage(err, t('common.error')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md rounded-lg border border-gray-200 bg-white p-6">
      <h1 className="mb-4 text-xl font-semibold">{t('auth.register')}</h1>
      <form onSubmit={submit} className="space-y-3">
        <Alert>{error}</Alert>
        <div className="grid grid-cols-2 gap-3">
          <Input label={t('auth.firstName')} value={f.firstName} onChange={set('firstName')} autoComplete="given-name" required />
          <Input label={t('auth.lastName')} value={f.lastName} onChange={set('lastName')} autoComplete="family-name" required />
        </div>
        <Input label={t('auth.email')} type="email" value={f.email} onChange={set('email')} autoComplete="email" />
        <Input label={t('auth.phone')} value={f.phone} onChange={set('phone')} autoComplete="tel" placeholder="+2507..." />
        <Input label={t('auth.password')} type="password" value={f.password} onChange={set('password')} autoComplete="new-password" minLength={10} required />
        <p className="text-xs text-gray-500">At least 10 characters, with at least one letter and one number.</p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={f.seller} onChange={set('seller')} />
          <span>{t('auth.seller')}</span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={f.acceptTerms} onChange={set('acceptTerms')} required />
          <span>
            {t('auth.terms')} (
            <Link href="/content/legal/terms" className="text-brand-700 underline" target="_blank">
              terms
            </Link>
            ,{' '}
            <Link href="/content/legal/privacy" className="text-brand-700 underline" target="_blank">
              privacy
            </Link>
            )
          </span>
        </label>
        <Button disabled={busy} className="w-full">
          {t('auth.register')}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-gray-600">
        {t('auth.haveAccount')}{' '}
        <Link href="/login" className="font-medium text-brand-700 hover:underline">
          {t('auth.login')}
        </Link>
      </p>
    </div>
  );
}
