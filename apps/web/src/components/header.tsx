'use client';

import { ADMIN_ROLES, Role } from '@ropharma/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FormEvent, useState } from 'react';
import { LOCALE_NAMES, LOCALES, Locale } from '@/lib/i18n';
import { useAuth, useI18n } from './providers';

export function Header() {
  const { t, locale, setLocale } = useI18n();
  const { user, logout, cartCount } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');

  const search = (e: FormEvent) => {
    e.preventDefault();
    router.push(q.trim() ? `/products?q=${encodeURIComponent(q.trim())}` : '/products');
  };

  const dashboards: Array<{ href: string; key: Parameters<typeof t>[0]; show: boolean }> = [
    { href: '/seller', key: 'nav.seller', show: user?.role === Role.SELLER },
    { href: '/pharmacist', key: 'nav.pharmacist', show: user?.role === Role.PHARMACIST },
    { href: '/rider', key: 'nav.rider', show: user?.role === Role.RIDER },
    { href: '/admin', key: 'nav.admin', show: !!user && ADMIN_ROLES.includes(user.role) },
  ];

  return (
    <header className="border-b border-gray-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-4 py-3">
        <Link href="/" className="text-xl font-bold text-brand-700">
          Ro<span className="text-gray-900">Pharma</span>
        </Link>
        <form onSubmit={search} className="order-3 flex w-full flex-1 md:order-none md:w-auto" role="search">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('search.placeholder')}
            aria-label={t('search.placeholder')}
            className="w-full rounded-l-md border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
          />
          <button className="rounded-r-md bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700">{t('search.button')}</button>
        </form>
        <nav className="ml-auto flex items-center gap-4 text-sm">
          <Link href="/products" className="hover:text-brand-700">
            {t('nav.shop')}
          </Link>
          {dashboards
            .filter((d) => d.show)
            .map((d) => (
              <Link key={d.href} href={d.href} className="font-medium text-brand-700 hover:underline">
                {t(d.key)}
              </Link>
            ))}
          <Link href="/cart" className="relative hover:text-brand-700">
            {t('nav.cart')}
            {cartCount > 0 && <span className="ml-1 rounded-full bg-brand-600 px-1.5 text-xs text-white">{cartCount}</span>}
          </Link>
          {user ? (
            <>
              <Link href="/orders" className="hover:text-brand-700">
                {t('nav.orders')}
              </Link>
              <Link href="/account" className="hover:text-brand-700">
                {user.firstName}
              </Link>
              <button onClick={logout} className="text-gray-500 hover:text-gray-800">
                {t('nav.logout')}
              </button>
            </>
          ) : (
            <Link href="/login" className="rounded-md bg-brand-600 px-3 py-1.5 font-medium text-white hover:bg-brand-700">
              {t('nav.login')}
            </Link>
          )}
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
            aria-label={t('common.language')}
            className="rounded border border-gray-300 bg-white px-1 py-1 text-xs"
          >
            {LOCALES.map((l) => (
              <option key={l} value={l}>
                {LOCALE_NAMES[l]}
              </option>
            ))}
          </select>
        </nav>
      </div>
    </header>
  );
}
