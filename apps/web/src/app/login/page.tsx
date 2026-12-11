'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useState } from 'react';
import { useAuth, useI18n } from '@/components/providers';
import { Alert, Button, Input } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

const COOKIE_TRANSPORT = { 'X-Token-Transport': 'cookie' };

/** Only same-site paths, never "//evil.com" or absolute URLs (open-redirect protection). */
function safeNext(v: string | null) {
  return v && v.startsWith('/') && !v.startsWith('//') ? v : '/';
}

function LoginForm() {
  const { t } = useI18n();
  const { completeLogin } = useAuth();
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [mode, setMode] = useState<'password' | 'otp'>('password');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('+250');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [needsName, setNeedsName] = useState(false);
  const [names, setNames] = useState({ firstName: '', lastName: '', acceptTerms: false });
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err, t('common.error')));
    } finally {
      setBusy(false);
    }
  };

  const finish = async (r: any) => {
    const status = await completeLogin(r);
    if (status === 'authenticated') router.push(next);
    else if (status === 'two_factor_required') setChallenge(r.challengeToken);
    else if (status === 'signup_required') setNeedsName(true);
  };

  const passwordLogin = (e: FormEvent) => {
    e.preventDefault();
    run(async () => finish(await api('/auth/login', { body: { identifier, password }, headers: COOKIE_TRANSPORT })));
  };

  const sendCode = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const r = await api<{ devCode?: string }>('/auth/otp/request', { body: { phone, purpose: 'login' } });
      setCodeSent(true);
      setInfo(r?.devCode ? `Development code: ${r.devCode}` : 'Code sent by SMS.');
    });
  };

  const verifyCode = (e: FormEvent) => {
    e.preventDefault();
    run(async () => finish(await api('/auth/otp/verify', { body: { phone, code, ...(needsName ? names : {}) }, headers: COOKIE_TRANSPORT })));
  };

  const verify2fa = (e: FormEvent) => {
    e.preventDefault();
    run(async () => finish(await api('/auth/2fa/verify', { body: { challengeToken: challenge, code }, headers: COOKIE_TRANSPORT })));
  };

  return (
    <div className="mx-auto max-w-md rounded-lg border border-gray-200 bg-white p-6">
      <h1 className="mb-4 text-xl font-semibold">{t('auth.login')}</h1>
      <div className="space-y-3">
        <Alert>{error}</Alert>
        <Alert kind="info">{info}</Alert>
      </div>

      {challenge ? (
        <form onSubmit={verify2fa} className="mt-4 space-y-3">
          <p className="text-sm text-gray-600">{t('auth.twoFactor')}</p>
          <Input label={t('auth.code')} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required />
          <Button disabled={busy} className="w-full">
            {t('auth.verify')}
          </Button>
        </form>
      ) : mode === 'password' ? (
        <form onSubmit={passwordLogin} className="mt-4 space-y-3">
          <Input label={t('auth.identifier')} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" required />
          <Input label={t('auth.password')} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          <Button disabled={busy} className="w-full">
            {t('auth.login')}
          </Button>
          <button type="button" onClick={() => setMode('otp')} className="w-full text-center text-sm text-brand-700 hover:underline">
            {t('auth.withPhone')}
          </button>
        </form>
      ) : (
        <form onSubmit={codeSent ? verifyCode : sendCode} className="mt-4 space-y-3">
          <Input label={t('auth.phone')} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" required disabled={codeSent} />
          {codeSent && <Input label={t('auth.code')} value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" required />}
          {needsName && (
            <>
              <Input label={t('auth.firstName')} value={names.firstName} onChange={(e) => setNames({ ...names, firstName: e.target.value })} required />
              <Input label={t('auth.lastName')} value={names.lastName} onChange={(e) => setNames({ ...names, lastName: e.target.value })} required />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={names.acceptTerms} onChange={(e) => setNames({ ...names, acceptTerms: e.target.checked })} required />
                <span>{t('auth.terms')}</span>
              </label>
            </>
          )}
          <Button disabled={busy} className="w-full">
            {codeSent ? t('auth.verify') : t('auth.sendCode')}
          </Button>
          <button type="button" onClick={() => setMode('password')} className="w-full text-center text-sm text-brand-700 hover:underline">
            {t('auth.password')}
          </button>
        </form>
      )}
      <p className="mt-6 text-center text-sm text-gray-600">
        {t('auth.noAccount')}{' '}
        <Link href="/register" className="font-medium text-brand-700 hover:underline">
          {t('auth.register')}
        </Link>
      </p>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
