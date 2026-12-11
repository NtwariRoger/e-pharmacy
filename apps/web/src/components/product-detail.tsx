import Link from 'next/link';
import { fileUrl, money } from '@/lib/format';
import { MessageKey, translator } from '@/lib/i18n';
import { currentLocale, serverApi } from '@/lib/server-api';
import { AddToCart } from './add-to-cart';
import { ProductCard } from './product-card';

/** Server-rendered product page body, shared by the slug and id routes. */
export async function ProductDetail({ p }: { p: any }) {
  const t = translator(currentLocale());
  const reviews = await serverApi<{ items: any[] }>(`/products/id/${p._id}/reviews?limit=5`, 60);
  const sections: Array<[MessageKey, string | undefined]> = [
    ['product.description', p.description],
    ['product.usage', p.usage],
    ['product.sideEffects', p.sideEffects],
    ['product.warnings', p.warnings],
  ];
  const img = p.images?.[0];

  return (
    <div className="space-y-10">
      <div className="grid gap-8 md:grid-cols-2">
        <div className="flex aspect-square items-center justify-center rounded-lg border border-gray-200 bg-white">
          {img ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={fileUrl(img.url)} alt={img.alt ?? p.name} className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-7xl text-gray-200" aria-hidden>
              ✚
            </span>
          )}
        </div>
        <div className="space-y-4">
          {p.category && (
            <Link href={`/products?category=${p.category.slug}`} className="text-sm text-brand-700 hover:underline">
              {p.category.name}
            </Link>
          )}
          <h1 className="text-2xl font-bold">{p.name}</h1>
          <p className="text-gray-600">{[p.genericName, p.strength, p.dosageForm, p.packSize].filter(Boolean).join(' · ')}</p>
          {p.manufacturer && <p className="text-sm text-gray-500">{p.manufacturer}</p>}
          <div className="text-3xl font-semibold">
            {money(p.price, p.currency)}
            {p.compareAtPrice > p.price && <span className="ml-3 text-base text-gray-400 line-through">{money(p.compareAtPrice, p.currency)}</span>}
          </div>
          {p.isRx && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <strong>{t('product.rx')}.</strong> {p.requiresPrescriptionNotice}
            </div>
          )}
          {p.coldChain && <p className="text-sm text-blue-800">❄ Temperature-sensitive: delivered in a cold box where available.</p>}
          {p.minAge > 0 && <p className="text-sm text-gray-700">Age restriction: {p.minAge}+</p>}
          <p className="text-sm">{p.inStock ? <span className="text-green-700">{t('product.inStock')}</span> : <span className="text-red-700">{t('product.outOfStock')}</span>}</p>
          <AddToCart productId={p._id} available={p.stock?.available ?? 0} />
          {p.seller && (
            <div className="rounded-md border border-gray-200 bg-white p-3 text-sm">
              {t('product.soldBy')}{' '}
              <Link href={`/products?seller=${p.seller.slug}`} className="font-medium text-brand-700 hover:underline">
                {p.seller.businessName}
              </Link>
              {p.seller.address?.city && <span className="text-gray-500"> · {p.seller.address.city}</span>}
              {p.seller.supervisingPharmacist?.fullName && <div className="text-xs text-gray-500">Pharmacist: {p.seller.supervisingPharmacist.fullName}</div>}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        {sections
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <section key={k}>
              <h2 className="mb-2 font-semibold">{t(k)}</h2>
              <p className="whitespace-pre-line text-sm text-gray-700">{v}</p>
            </section>
          ))}
      </div>
      {p.disclaimer && <p className="text-xs text-gray-500">{p.disclaimer}</p>}

      {p.alternatives?.length > 0 && (
        <section>
          <h2 className="mb-4 text-lg font-semibold">{t('product.alternatives')}</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {p.alternatives.map((a: any) => (
              <ProductCard key={a._id} p={a} rxLabel={t('product.rx')} />
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-3 text-lg font-semibold">
          Reviews {p.rating?.count ? `· ${p.rating.average?.toFixed(1)} ★ (${p.rating.count})` : ''}
        </h2>
        {reviews?.items?.length ? (
          <ul className="space-y-3">
            {reviews.items.map((r) => (
              <li key={r._id} className="rounded-md border border-gray-200 bg-white p-3 text-sm">
                <div className="font-medium">
                  {'★'.repeat(r.rating)}
                  {'☆'.repeat(5 - r.rating)} <span className="ml-2 text-gray-600">{r.author}</span>
                  <span className="ml-2 text-xs text-green-700">Verified purchase</span>
                </div>
                {r.title && <div className="mt-1 font-medium">{r.title}</div>}
                {r.body && <p className="mt-1 text-gray-700">{r.body}</p>}
                {r.sellerResponse?.body && <p className="mt-2 border-l-2 border-brand-500 pl-2 text-gray-600">Pharmacy reply: {r.sellerResponse.body}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-gray-500">No reviews yet.</p>
        )}
      </section>
    </div>
  );
}
