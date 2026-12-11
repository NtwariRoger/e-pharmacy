import Link from 'next/link';
import { fileUrl, money } from '@/lib/format';

export interface ProductCardData {
  _id: string;
  name: string;
  slug: string;
  genericName?: string;
  strength?: string;
  packSize?: string;
  images?: Array<{ url: string; alt?: string }>;
  price: number;
  compareAtPrice?: number;
  currency: string;
  isRx?: boolean;
  stock?: { available?: number };
  rating?: { average?: number; count?: number };
  seller?: { name?: string; slug?: string };
  displayPrice?: { amount: number; currency: string } | null;
}

export function ProductCard({ p, rxLabel }: { p: ProductCardData; rxLabel: string }) {
  const href = p.seller?.slug ? `/products/${p.seller.slug}/${p.slug}` : `/products/id/${p._id}`;
  const img = p.images?.[0];
  return (
    <Link href={href} className="group flex flex-col rounded-lg border border-gray-200 bg-white p-3 transition hover:shadow-md">
      <div className="mb-3 flex aspect-square items-center justify-center overflow-hidden rounded bg-gray-50">
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={fileUrl(img.url)} alt={img.alt ?? p.name} className="h-full w-full object-contain" loading="lazy" />
        ) : (
          <span className="text-4xl text-gray-300" aria-hidden>
            ✚
          </span>
        )}
      </div>
      <div className="flex-1">
        <h3 className="line-clamp-2 text-sm font-medium text-gray-900 group-hover:text-brand-700">{p.name}</h3>
        {(p.genericName || p.strength) && <p className="text-xs text-gray-500">{[p.genericName, p.strength, p.packSize].filter(Boolean).join(' · ')}</p>}
        {p.seller?.name && <p className="mt-1 text-xs text-gray-500">{p.seller.name}</p>}
      </div>
      <div className="mt-2 flex items-center justify-between">
        <div>
          <span className="font-semibold text-gray-900">{money(p.price, p.currency)}</span>
          {p.compareAtPrice && p.compareAtPrice > p.price && <span className="ml-2 text-xs text-gray-400 line-through">{money(p.compareAtPrice, p.currency)}</span>}
        </div>
        {p.isRx && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-800">{rxLabel}</span>}
      </div>
    </Link>
  );
}
