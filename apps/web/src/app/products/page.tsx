import Link from 'next/link';
import { ProductCard, ProductCardData } from '@/components/product-card';
import { translator } from '@/lib/i18n';
import { currentLocale, serverApi } from '@/lib/server-api';

export const metadata = { title: 'Shop' };

const SORTS = ['relevance', 'popular', 'newest', 'price_asc', 'price_desc', 'rating'] as const;
const ALLOWED = ['q', 'category', 'brand', 'seller', 'rx', 'inStock', 'sort', 'minPrice', 'maxPrice', 'cursor'];

export default async function Products({ searchParams }: { searchParams: Record<string, string | undefined> }) {
  const t = translator(currentLocale());
  const qs = new URLSearchParams();
  for (const k of ALLOWED) {
    const v = searchParams[k];
    if (typeof v === 'string' && v) qs.set(k, v);
  }
  qs.set('limit', '24');
  const [page, categories] = await Promise.all([
    serverApi<{ items: ProductCardData[]; nextCursor: string | null }>(`/products?${qs}`, 30),
    serverApi<any>('/categories', 300),
  ]);
  // /categories returns a tree of roots with `children`; show roots and their direct children.
  type Node = { _id: string; name: string; slug: string; parentId?: string; children?: Node[] };
  const cats: Node[] = (Array.isArray(categories) ? (categories as Node[]) : []).flatMap((root) => [root, ...(root.children ?? [])]);

  const link = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const k of ALLOWED) if (searchParams[k] && k !== 'cursor') next.set(k, searchParams[k]!);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    return `/products?${next}`;
  };

  return (
    <div className="grid gap-6 md:grid-cols-[220px_1fr]">
      <aside className="space-y-4 text-sm">
        <div>
          <h2 className="mb-2 font-semibold">{t('home.categories')}</h2>
          <ul className="space-y-1">
            <li>
              <Link href={link({ category: undefined })} className={!searchParams.category ? 'font-semibold text-brand-700' : 'hover:text-brand-700'}>
                {t('filter.all')}
              </Link>
            </li>
            {cats.map((c) => (
              <li key={c._id} className={c.parentId ? 'pl-3' : ''}>
                <Link href={link({ category: c.slug })} className={searchParams.category === c.slug ? 'font-semibold text-brand-700' : 'hover:text-brand-700'}>
                  {c.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <div className="space-y-1">
          <Link href={link({ rx: searchParams.rx === 'true' ? undefined : 'true' })} className={`block ${searchParams.rx === 'true' ? 'font-semibold text-brand-700' : ''}`}>
            {t('filter.rxOnly')}
          </Link>
          <Link href={link({ rx: searchParams.rx === 'false' ? undefined : 'false' })} className={`block ${searchParams.rx === 'false' ? 'font-semibold text-brand-700' : ''}`}>
            {t('filter.otcOnly')}
          </Link>
          <Link href={link({ inStock: searchParams.inStock === 'true' ? undefined : 'true' })} className={`block ${searchParams.inStock === 'true' ? 'font-semibold text-brand-700' : ''}`}>
            {t('filter.inStock')}
          </Link>
        </div>
      </aside>

      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{searchParams.q ? `“${searchParams.q}”` : t('nav.shop')}</h1>
          <div className="flex flex-wrap gap-2 text-xs">
            {SORTS.filter((s) => s !== 'relevance' || searchParams.q).map((s) => (
              <Link
                key={s}
                href={link({ sort: s })}
                className={`rounded-full border px-3 py-1 ${(searchParams.sort ?? (searchParams.q ? 'relevance' : 'popular')) === s ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-300 bg-white'}`}
              >
                {s === 'popular' ? t('home.popular') : t(`sort.${s}` as any)}
              </Link>
            ))}
          </div>
        </div>
        {page?.items?.length ? (
          <>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {page.items.map((p) => (
                <ProductCard key={p._id} p={p} rxLabel={t('product.rx')} />
              ))}
            </div>
            {page.nextCursor && (
              <div className="mt-6 text-center">
                <Link href={`${link({})}&cursor=${encodeURIComponent(page.nextCursor)}`} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm hover:bg-gray-50">
                  {t('product.loadMore')}
                </Link>
              </div>
            )}
          </>
        ) : (
          <p className="py-12 text-center text-gray-500">{page ? t('product.none') : t('common.error')}</p>
        )}
      </section>
    </div>
  );
}
