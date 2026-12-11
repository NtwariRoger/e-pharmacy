'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth, useI18n } from '@/components/providers';
import { Alert, Button, Input, RequireAuth, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { money } from '@/lib/format';
import { MessageKey } from '@/lib/i18n';

interface Address {
  _id?: string;
  recipientName: string;
  phone: string;
  line1: string;
  city: string;
  district?: string;
  /** [longitude, latitude], as the API expects. */
  location?: [number, number];
}

function Checkout() {
  const { t } = useI18n();
  const { refreshCart } = useAuth();
  const router = useRouter();
  const [me, setMe] = useState<any>(null);
  const [fulfillmentType, setFulfillment] = useState<'delivery' | 'pickup'>('delivery');
  const [addressId, setAddressId] = useState<string>('');
  const [addr, setAddr] = useState<Address>({ recipientName: '', phone: '+250', line1: '', city: 'Kigali' });
  const [coupon, setCoupon] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState('');
  const [provider, setProvider] = useState('');
  const [quote, setQuote] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // One key per checkout attempt: a double click or a retry returns the same order.
  const idempotencyKey = useMemo(() => crypto.randomUUID(), []);

  useEffect(() => {
    api('/users/me').then((u) => {
      setMe(u);
      const def = u.addresses?.find((a: any) => a.isDefault) ?? u.addresses?.[0];
      if (def?._id) setAddressId(def._id);
      setAddr((a) => ({ ...a, recipientName: `${u.firstName} ${u.lastName}`, phone: u.phone ?? a.phone }));
    });
  }, []);

  const payload = useCallback(() => {
    const base: Record<string, unknown> = { fulfillmentType, couponCode: appliedCoupon || undefined };
    if (fulfillmentType === 'delivery') {
      if (addressId) base.addressId = addressId;
      else base.address = { ...addr, country: 'RW' };
    }
    return base;
  }, [fulfillmentType, addressId, addr, appliedCoupon]);

  const canQuote = fulfillmentType === 'pickup' || !!addressId || (addr.line1 && addr.recipientName && addr.location);

  useEffect(() => {
    if (!me || !canQuote) {
      setQuote(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        setError('');
        const q = await api('/checkout/quote', { body: payload() });
        setQuote(q);
        if (!q.paymentMethods.includes(provider)) setProvider(q.paymentMethods[0] ?? '');
      } catch (err) {
        setQuote(null);
        setError(errorMessage(err));
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, payload, canQuote]);

  const locate = () =>
    navigator.geolocation.getCurrentPosition(
      (pos) => setAddr((a) => ({ ...a, location: [pos.coords.longitude, pos.coords.latitude] })),
      () => setError('We could not read your location. Allow location access and try again.'),
    );

  const place = async () => {
    setBusy(true);
    setError('');
    try {
      const order = await api('/checkout/place', { body: { ...payload(), paymentProvider: provider }, headers: { 'Idempotency-Key': idempotencyKey } });
      await refreshCart();
      router.push(`/orders/${order._id}${provider !== 'cod' ? `?pay=${provider}` : ''}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  if (!me) return <Spinner />;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <div className="space-y-5">
        <h1 className="text-xl font-semibold">{t('checkout.title')}</h1>
        <Alert>{error}</Alert>

        <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4">
          <h2 className="font-medium">{t('checkout.fulfillment')}</h2>
          {(['delivery', 'pickup'] as const).map((f) => (
            <label key={f} className="flex items-center gap-2 text-sm">
              <input type="radio" name="fulfillment" checked={fulfillmentType === f} onChange={() => setFulfillment(f)} />
              {t(f === 'delivery' ? 'checkout.delivery' : 'checkout.pickup')}
            </label>
          ))}
        </section>

        {fulfillmentType === 'delivery' && (
          <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
            <h2 className="font-medium">{t('checkout.address')}</h2>
            {me.addresses?.map((a: any) => (
              <label key={a._id} className="flex items-start gap-2 text-sm">
                <input type="radio" name="address" checked={addressId === a._id} onChange={() => setAddressId(a._id)} />
                <span>
                  {a.recipientName} · {a.line1}, {a.city} · {a.phone}
                </span>
              </label>
            ))}
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="address" checked={!addressId} onChange={() => setAddressId('')} />
              New address
            </label>
            {!addressId && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Input label="Recipient" value={addr.recipientName} onChange={(e) => setAddr({ ...addr, recipientName: e.target.value })} />
                <Input label={t('auth.phone')} value={addr.phone} onChange={(e) => setAddr({ ...addr, phone: e.target.value })} />
                <Input label="Street / house" value={addr.line1} onChange={(e) => setAddr({ ...addr, line1: e.target.value })} />
                <Input label="City" value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} />
                <div className="sm:col-span-2">
                  <Button type="button" variant="secondary" onClick={locate}>
                    {t('checkout.useLocation')}
                  </Button>
                  <span className="ml-3 text-xs text-gray-500">{addr.location ? `📍 ${addr.location[1].toFixed(4)}, ${addr.location[0].toFixed(4)}` : 'A map pin is needed to find your delivery zone.'}</span>
                </div>
              </div>
            )}
          </section>
        )}

        {quote && (
          <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-4">
            <h2 className="font-medium">{t('checkout.payment')}</h2>
            {quote.paymentMethods.map((m: string) => (
              <label key={m} className="flex items-center gap-2 text-sm">
                <input type="radio" name="provider" checked={provider === m} onChange={() => setProvider(m)} />
                {t(`pay.${m}` as MessageKey)}
              </label>
            ))}
          </section>
        )}
      </div>

      <aside className="h-fit space-y-3 rounded-lg border border-gray-200 bg-white p-4 text-sm">
        {quote ? (
          <>
            {quote.sellers.map((s: any) => (
              <div key={s.sellerId} className="border-b border-gray-100 pb-2">
                <div className="font-medium">{s.name}</div>
                {s.items.map((i: any) => (
                  <div key={i.productId} className="flex justify-between text-gray-600">
                    <span>
                      {i.quantity} × {i.name}
                    </span>
                    <span>{money(i.lineTotal, quote.currency)}</span>
                  </div>
                ))}
              </div>
            ))}
            <Row label={t('cart.subtotal')} value={money(quote.subtotal, quote.currency)} />
            {quote.deliveryFeeTotal > 0 && <Row label={t('checkout.deliveryFee')} value={money(quote.deliveryFeeTotal, quote.currency)} />}
            {quote.discountTotal > 0 && <Row label={t('checkout.discount')} value={`− ${money(quote.discountTotal, quote.currency)}`} />}
            <Row label={t('checkout.tax')} value={money(quote.taxIncluded, quote.currency)} muted />
            <Row label={t('checkout.total')} value={money(quote.grandTotal, quote.currency)} bold />
            {quote.zone && <p className="text-xs text-gray-500">{quote.zone.name} · ~{quote.zone.estimatedMinutes} min</p>}
            {quote.requiresPrescription && <Alert kind="info">{t('cart.rxNotice')}</Alert>}
          </>
        ) : (
          <p className="text-gray-500">{fulfillmentType === 'delivery' ? 'Choose an address to see the total.' : t('common.loading')}</p>
        )}
        <div className="flex gap-2">
          <input value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} placeholder={t('checkout.coupon')} className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1.5" />
          <Button variant="secondary" onClick={() => setAppliedCoupon(coupon.trim())}>
            {t('checkout.apply')}
          </Button>
        </div>
        {quote?.couponError && <Alert>{quote.couponError.message}</Alert>}
        {quote?.coupon && <Alert kind="success">{quote.coupon.code} ✓</Alert>}
        <Button className="w-full" disabled={!quote || !provider || busy} onClick={place}>
          {t('checkout.place')}
        </Button>
      </aside>
    </div>
  );
}

function Row({ label, value, bold, muted }: { label: string; value: string; bold?: boolean; muted?: boolean }) {
  return (
    <div className={`flex justify-between ${bold ? 'text-base font-semibold' : ''} ${muted ? 'text-xs text-gray-500' : ''}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}

export default function CheckoutPage() {
  return (
    <RequireAuth>
      <Checkout />
    </RequireAuth>
  );
}
