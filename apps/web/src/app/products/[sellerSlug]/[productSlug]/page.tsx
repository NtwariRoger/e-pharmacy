import { notFound } from 'next/navigation';
import { ProductDetail } from '@/components/product-detail';
import { serverApi } from '@/lib/server-api';

const SLUG = /^[a-z0-9-]{1,160}$/;

async function load(params: { sellerSlug: string; productSlug: string }) {
  if (!SLUG.test(params.sellerSlug) || !SLUG.test(params.productSlug)) return null;
  // sellerSlug "id" is reserved for /products/id/:id
  if (params.sellerSlug === 'id') return serverApi<any>(`/products/id/${params.productSlug}`, 60);
  return serverApi<any>(`/products/${params.sellerSlug}/${params.productSlug}`, 60);
}

export async function generateMetadata({ params }: { params: { sellerSlug: string; productSlug: string } }) {
  const p = await load(params);
  return p ? { title: p.name, description: [p.genericName, p.strength, p.seller?.businessName].filter(Boolean).join(' · ') } : {};
}

export default async function ProductPage({ params }: { params: { sellerSlug: string; productSlug: string } }) {
  const p = await load(params);
  if (!p) notFound();
  return <ProductDetail p={p} />;
}
