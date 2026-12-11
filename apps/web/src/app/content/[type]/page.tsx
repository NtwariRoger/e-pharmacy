import Link from 'next/link';
import { notFound } from 'next/navigation';
import { localized } from '@/lib/i18n';
import { currentLocale, serverApi } from '@/lib/server-api';

const TITLES: Record<string, string> = { faq: 'Frequently asked questions', blog: 'Blog', health_tip: 'Health tips', page: 'Pages', legal: 'Legal' };

export default async function ContentList({ params }: { params: { type: string } }) {
  if (!TITLES[params.type]) notFound();
  const locale = currentLocale();
  const page = await serverApi<{ items: any[] }>(`/content?type=${params.type}&limit=50`, 300);
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-bold">{TITLES[params.type]}</h1>
      {page?.items?.length ? (
        <ul className="space-y-2">
          {page.items.map((p) => (
            <li key={p._id}>
              <Link href={`/content/${params.type}/${p.slug}`} className="block rounded-lg border border-gray-200 bg-white p-4 hover:border-brand-500">
                <span className="font-medium">{localized(p.title, locale)}</span>
                {p.excerpt && <span className="mt-1 block text-sm text-gray-600">{localized(p.excerpt, locale)}</span>}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-gray-500">Nothing published yet.</p>
      )}
    </div>
  );
}
