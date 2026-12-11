import { notFound } from 'next/navigation';
import { Markdown } from '@/components/markdown';
import { date } from '@/lib/format';
import { localized } from '@/lib/i18n';
import { currentLocale, serverApi } from '@/lib/server-api';

const TYPES = ['page', 'blog', 'faq', 'health_tip', 'legal'];
const SLUG = /^[a-z0-9-]{2,120}$/;

async function load(type: string, slug: string) {
  if (!TYPES.includes(type) || !SLUG.test(slug)) return null;
  return serverApi<any>(`/content/${type}/${slug}`, 300);
}

export async function generateMetadata({ params }: { params: { type: string; slug: string } }) {
  const p = await load(params.type, params.slug);
  return p ? { title: p.seo?.title ?? localized(p.title, currentLocale()), description: p.seo?.description } : {};
}

export default async function ContentPage({ params }: { params: { type: string; slug: string } }) {
  const locale = currentLocale();
  const p = await load(params.type, params.slug);
  if (!p) notFound();
  return (
    <article className="mx-auto max-w-3xl rounded-lg border border-gray-200 bg-white p-6">
      <h1 className="mb-1 text-2xl font-bold">{localized(p.title, locale)}</h1>
      <p className="mb-6 text-xs text-gray-500">{date(p.updatedAt ?? p.publishedAt)}</p>
      <Markdown>{localized(p.body, locale)}</Markdown>
    </article>
  );
}
