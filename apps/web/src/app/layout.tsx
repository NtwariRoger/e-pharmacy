import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { Header } from '@/components/header';
import { Providers } from '@/components/providers';
import { translator } from '@/lib/i18n';
import { currentLocale } from '@/lib/server-api';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'RoPharma — online pharmacy marketplace', template: '%s · RoPharma' },
  description: 'Order medicines and health products from licensed pharmacies in Rwanda. Prescriptions verified by pharmacists.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = currentLocale();
  const t = translator(locale);
  return (
    <html lang={locale === 'rw' ? 'rw' : locale}>
      <body className="flex min-h-screen flex-col">
        <Providers initialLocale={locale}>
          <Suspense>
            <Header />
          </Suspense>
          <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">{children}</main>
          <footer className="border-t border-gray-200 bg-white">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-4 py-6 text-sm text-gray-600">
              <span>© {new Date().getFullYear()} RoPharma</span>
              <Link href="/content/page/about">{t('footer.about')}</Link>
              <Link href="/content/faq">{t('footer.faq')}</Link>
              <Link href="/content/legal/terms">{t('footer.terms')}</Link>
              <Link href="/content/legal/privacy">{t('footer.privacy')}</Link>
              <span className="w-full text-xs text-gray-500">{t('footer.disclaimer')}</span>
            </div>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
