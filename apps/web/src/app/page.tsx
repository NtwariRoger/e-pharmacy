import Link from 'next/link';
import { ProductCard, ProductCardData } from '@/components/product-card';
import { localized, translator } from '@/lib/i18n';
import { currentLocale, serverApi } from '@/lib/server-api';

interface Category {
  _id: string;
  name: string;
  slug: string;
  parentId?: string | null;
  translations?: Record<string, { name?: string }>;
}

export default async function Home() {
  const locale = currentLocale();
  const t = translator(locale);
  const [banners, categories, popular, tips] = await Promise.all([
    serverApi<any[]>('/banners?placement=home_hero', 300),
    serverApi<Category[]>('/categories', 300), // tree: roots with children
    serverApi<{ items: ProductCardData[] }>('/products?sort=popular&limit=12', 60),
    serverApi<{ items: any[] }>('/content?type=health_tip&limit=3', 300),
  ]);
  const hero = banners?.[0];
  const cats = (Array.isArray(categories) ? categories : []).slice(0, 8);

  return (
    <div className="space-y-10">
      <section className="rounded-2xl bg-gradient-to-br from-brand-600 to-brand-900 px-6 py-12 text-white md:px-12">
        <h1 className="max-w-xl text-3xl font-bold md:text-4xl">{hero ? localized(hero.title, locale) : t('home.hero.title')}</h1>
        <p className="mt-3 max-w-xl text-brand-100">{hero ? localized(hero.subtitle, locale) || t('home.hero.subtitle') : t('home.hero.subtitle')}</p>
        <Link href={hero?.linkUrl?.startsWith('/') ? hero.linkUrl : '/products'} className="mt-6 inline-block rounded-md bg-white px-5 py-2.5 font-medium text-brand-700 hover:bg-brand-50">
          {t('nav.shop')}
        </Link>
      </section>

      {cats.length > 0 && (
        <section>
          <h2 className="mb-4 text-xl font-semibold">{t('home.categories')}</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {cats.map((c) => (
              <Link key={c._id} href={`/products?category=${c.slug}`} className="rounded-lg border border-gray-200 bg-white p-4 text-sm font-medium hover:border-brand-500 hover:text-brand-700">
                {c.translations?.[locale]?.name ?? c.name}
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-4 text-xl font-semibold">{t('home.popular')}</h2>
        {popular?.items?.length ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {popular.items.map((p) => (
              <ProductCard key={p._id} p={p} rxLabel={t('product.rx')} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-500">{t('product.none')}</p>
        )}
      </section>

      {tips?.items?.length ? (
        <section>
          <h2 className="mb-4 text-xl font-semibold">{t('home.tips')}</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {tips.items.map((tip) => (
              <Link key={tip._id} href={`/content/health_tip/${tip.slug}`} className="rounded-lg border border-gray-200 bg-white p-4 hover:border-brand-500">
                <h3 className="font-medium">{localized(tip.title, locale)}</h3>
                {tip.excerpt && <p className="mt-1 text-sm text-gray-600">{localized(tip.excerpt, locale)}</p>}
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
