'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { FormEvent, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/providers';
import { StripePay } from '@/components/stripe-pay';
import { Alert, Badge, Button, Card, Input, RequireAuth, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, label, money } from '@/lib/format';
import { MessageKey } from '@/lib/i18n';

const CUSTOMER_CANCELLABLE = ['awaiting_payment', 'placed', 'paid', 'awaiting_rx', 'rx_verified'];
const ONLINE = ['mtn_momo', 'airtel_money', 'stripe', 'flutterwave', 'paypal'];
const TERMINAL = ['successful', 'failed', 'cancelled', 'refunded', 'partially_refunded', 'reversed'];

function OrderView() {
  const { id } = useParams<{ id: string }>();
  const params = useSearchParams();
  const { t } = useI18n();
  const [order, setOrder] = useState<any>(null);
  const [tracking, setTracking] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const [o, tr] = await Promise.all([api(`/orders/${id}`), api(`/orders/${id}/tracking`).catch(() => [])]);
      setOrder(o);
      setTracking(tr);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  if (error && !order) return <Alert>{error}</Alert>;
  if (!order) return <Spinner />;

  const unpaidOnline = ONLINE.includes(order.paymentProvider) && order.paymentStatus !== 'successful' && order.status !== 'cancelled';
  const canCancel = order.subOrders.some((s: any) => CUSTOMER_CANCELLABLE.includes(s.status));
  const needsRx = order.subOrders.some((s: any) => s.requiresPrescription && s.status === 'awaiting_rx' && (!s.prescriptionId || s.rxStatus === 'clarification_requested'));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">
          {t('order.title')} {order.orderNumber}
        </h1>
        <Badge status={order.status} />
        <span className="text-sm text-gray-500">{date(order.createdAt, true)}</span>
      </div>
      <Alert>{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      {params.get('payment') === 'return' && order.paymentStatus !== 'successful' && <Alert kind="info">We are confirming your payment. This can take a minute.</Alert>}

      {unpaidOnline && <PayPanel order={order} initialProvider={params.get('pay') ?? order.paymentProvider} onPaid={load} />}
      {needsRx && <RxUpload orderId={order._id} onDone={() => { setNotice('Prescription received. A pharmacist will review it shortly.'); load(); }} />}

      {order.subOrders.map((s: any) => (
        <Card
          key={s._id}
          title={
            <span>
              {s.sellerId?.businessName ?? 'Pharmacy'} · <span className="text-sm font-normal text-gray-500">{s.subOrderNumber}</span>
            </span>
          }
          actions={<Badge status={s.status} />}
        >
          <ul className="divide-y divide-gray-100 text-sm">
            {s.items.map((i: any) => (
              <li key={i.productId} className="flex justify-between py-2">
                <span>
                  {i.quantity} × {i.name} {i.strength && <span className="text-gray-500">{i.strength}</span>}
                </span>
                <span>{money(i.lineTotal ?? i.unitPrice * i.quantity, order.currency)}</span>
              </li>
            ))}
          </ul>
          {s.requiresPrescription && <p className="mt-2 text-xs text-gray-600">Prescription: {label(s.rxStatus ?? 'pending')}{s.rxReason ? ` — ${s.rxReason}` : ''}</p>}
          {tracking
            .filter((d) => d.subOrderId === s._id)
            .map((d) => (
              <p key={d._id} className="mt-2 text-xs text-gray-600">
                {t('order.tracking')}: {label(d.status)}
                {d.riderId?.firstName && ` · Rider ${d.riderId.firstName}`}
                {d.courier?.name && ` · ${d.courier.name} ${d.courier.trackingNumber ?? ''}`}
              </p>
            ))}
          {['delivered', 'completed'].includes(s.status) && <AfterDelivery orderId={order._id} sub={s} onDone={(m) => { setNotice(m); load(); }} />}
        </Card>
      ))}

      <Card>
        <div className="space-y-1 text-sm">
          <div className="flex justify-between"><span>{t('cart.subtotal')}</span><span>{money(order.subtotal, order.currency)}</span></div>
          {order.deliveryFeeTotal > 0 && <div className="flex justify-between"><span>{t('checkout.deliveryFee')}</span><span>{money(order.deliveryFeeTotal, order.currency)}</span></div>}
          {order.discountTotal > 0 && <div className="flex justify-between"><span>{t('checkout.discount')}</span><span>− {money(order.discountTotal, order.currency)}</span></div>}
          <div className="flex justify-between text-base font-semibold"><span>{t('checkout.total')}</span><span>{money(order.grandTotal, order.currency)}</span></div>
          {order.refundedAmount > 0 && <div className="flex justify-between text-green-700"><span>Refunded</span><span>{money(order.refundedAmount, order.currency)}</span></div>}
          <div className="text-xs text-gray-500">{t(`pay.${order.paymentProvider}` as MessageKey)} · {label(order.paymentStatus)}</div>
        </div>
      </Card>

      {canCancel && <CancelOrder orderId={order._id} paid={order.paymentStatus === 'successful'} onDone={() => { setNotice('Order cancelled.'); load(); }} />}
    </div>
  );
}

function PayPanel({ order, initialProvider, onPaid }: { order: any; initialProvider: string; onPaid: () => void }) {
  const { t } = useI18n();
  const [provider, setProvider] = useState(ONLINE.includes(initialProvider) ? initialProvider : 'mtn_momo');
  const [phone, setPhone] = useState(order.shippingAddress?.phone ?? '+250');
  const [payment, setPayment] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval>>();

  useEffect(() => () => clearInterval(poll.current), []);

  const watch = (paymentId: string) => {
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      try {
        const p = await api(`/payments/${paymentId}/refresh`, { method: 'POST' });
        setPayment((prev: any) => ({ ...prev, ...p }));
        if (TERMINAL.includes(p.status)) {
          clearInterval(poll.current);
          if (p.status === 'successful') onPaid();
        }
      } catch {
        /* keep polling */
      }
    }, 4000);
  };

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const p = await api('/payments', {
        body: {
          orderId: order._id,
          provider,
          phone: ['mtn_momo', 'airtel_money'].includes(provider) ? phone : undefined,
          returnUrl: `${window.location.origin}/orders/${order._id}?payment=return`,
        },
      });
      setPayment(p);
      // Hosted checkout (Flutterwave, PayPal): only follow https links.
      if (p.redirectUrl && /^https:\/\//.test(p.redirectUrl) && !p.simulated) {
        window.location.assign(p.redirectUrl);
        return;
      }
      watch(p.paymentId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const simulate = async () => {
    try {
      await api(`/payments/${payment.paymentId}/simulate`, { body: { outcome: 'successful' } });
      clearInterval(poll.current);
      onPaid();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Card title={`${t('pay.now')} · ${money(order.grandTotal, order.currency)}`}>
      <Alert>{error}</Alert>
      {payment && !TERMINAL.includes(payment.status) ? (
        <div className="space-y-3 text-sm">
          {payment.clientSecret && payment.publishableKey && !payment.simulated ? (
            <StripePay publishableKey={payment.publishableKey} clientSecret={payment.clientSecret} returnUrl={`${window.location.origin}/orders/${order._id}?payment=return`} onDone={() => watch(payment.paymentId)} />
          ) : (
            <p>{payment.instructions ?? t('pay.approveOnPhone')}</p>
          )}
          {payment.simulated && (
            <Button variant="secondary" onClick={simulate}>
              {t('pay.simulate')}
            </Button>
          )}
        </div>
      ) : (
        <form onSubmit={start} className="space-y-3">
          {payment?.status === 'failed' && <Alert>{payment.failureReason ?? 'Payment failed. Try again or choose another method.'}</Alert>}
          <div className="flex flex-wrap gap-3 text-sm">
            {ONLINE.map((p) => (
              <label key={p} className="flex items-center gap-1">
                <input type="radio" name="provider" checked={provider === p} onChange={() => setProvider(p)} />
                {t(`pay.${p}` as MessageKey)}
              </label>
            ))}
          </div>
          {['mtn_momo', 'airtel_money'].includes(provider) && <Input label={t('pay.phone')} value={phone} onChange={(e) => setPhone(e.target.value)} required />}
          <Button disabled={busy}>{t('pay.now')}</Button>
        </form>
      )}
    </Card>
  );
}

function RxUpload({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  const { t } = useI18n();
  const [files, setFiles] = useState<FileList | null>(null);
  const [patientName, setPatientName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!files?.length) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      for (const f of Array.from(files).slice(0, 5)) form.append('files', f);
      form.append('orderId', orderId);
      if (patientName) form.append('patientName', patientName);
      await api('/prescriptions', { method: 'POST', form });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('order.uploadRx')}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-sm text-gray-600">{t('order.rxHelp')}</p>
        <Alert>{error}</Alert>
        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple onChange={(e) => setFiles(e.target.files)} required className="text-sm" />
        <Input label="Patient name (as on the prescription)" value={patientName} onChange={(e) => setPatientName(e.target.value)} />
        <Button disabled={busy || !files?.length}>{t('common.submit')}</Button>
      </form>
    </Card>
  );
}

function CancelOrder({ orderId, paid, onDone }: { orderId: string; paid: boolean; onDone: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {t('order.cancel')}
      </Button>
    );
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api(`/orders/${orderId}/cancel`, { body: { reason } });
      onDone();
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Card title={t('order.cancel')}>
      <form onSubmit={submit} className="space-y-3">
        <Alert>{error}</Alert>
        {paid && <p className="text-sm text-gray-600">You will be refunded to your original payment method.</p>}
        <Input label={t('order.cancelReason')} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} required />
        <div className="flex gap-2">
          <Button variant="danger">{t('common.confirm')}</Button>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
            {t('common.back')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function AfterDelivery({ orderId, sub, onDone }: { orderId: string; sub: any; onDone: (msg: string) => void }) {
  const { t } = useI18n();
  const [mode, setMode] = useState<'' | 'review' | 'dispute'>('');
  const [productId, setProductId] = useState(sub.items[0]?.productId);
  const [rating, setRating] = useState(5);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      if (mode === 'review') {
        await api('/reviews', { body: { productId, subOrderId: sub._id, rating, body: text || undefined } });
        onDone('Thank you for your review.');
      } else {
        await api(`/orders/${orderId}/disputes`, { body: { subOrderId: sub._id, reason: text } });
        onDone('We received your report. Our team will contact you.');
      }
      setMode('');
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="mt-3 border-t border-gray-100 pt-3 text-sm">
      {!mode ? (
        <div className="flex gap-3">
          <button onClick={() => setMode('review')} className="text-brand-700 underline">
            {t('order.review')}
          </button>
          {sub.status === 'delivered' && !sub.dispute?.status && (
            <button onClick={() => setMode('dispute')} className="text-red-700 underline">
              {t('order.dispute')}
            </button>
          )}
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-2">
          <Alert>{error}</Alert>
          {mode === 'review' && (
            <div className="flex flex-wrap gap-2">
              <select value={productId} onChange={(e) => setProductId(e.target.value)} className="rounded border border-gray-300 px-2 py-1">
                {sub.items.map((i: any) => (
                  <option key={i.productId} value={i.productId}>
                    {i.name}
                  </option>
                ))}
              </select>
              <select value={rating} onChange={(e) => setRating(Number(e.target.value))} className="rounded border border-gray-300 px-2 py-1" aria-label="Rating">
                {[5, 4, 3, 2, 1].map((r) => (
                  <option key={r} value={r}>
                    {'★'.repeat(r)}
                  </option>
                ))}
              </select>
            </div>
          )}
          <textarea value={text} onChange={(e) => setText(e.target.value)} required={mode === 'dispute'} minLength={mode === 'dispute' ? 3 : 0} rows={3} className="w-full rounded-md border border-gray-300 p-2" placeholder={mode === 'dispute' ? 'What went wrong?' : 'Your review (optional)'} />
          <div className="flex gap-2">
            <Button>{t('common.submit')}</Button>
            <Button type="button" variant="secondary" onClick={() => setMode('')}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export default function OrderPage() {
  return (
    <RequireAuth>
      <Suspense>
        <OrderView />
      </Suspense>
    </RequireAuth>
  );
}
