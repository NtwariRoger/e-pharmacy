'use client';

import { useState } from 'react';
import { api, errorMessage } from '@/lib/api';
import { useAuth, useI18n } from './providers';
import { Alert, Button } from './ui';

export function AddToCart({ productId, available }: { productId: string; available: number }) {
  const { t } = useI18n();
  const { refreshCart } = useAuth();
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  if (available <= 0) return <p className="font-medium text-red-700">{t('product.outOfStock')}</p>;

  const add = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await api('/cart/items', { method: 'POST', body: { productId, quantity: qty } });
      await refreshCart();
      setMsg({ kind: 'success', text: t('product.added') });
    } catch (err) {
      setMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <label className="text-sm">
          <span className="sr-only">Quantity</span>
          <input
            type="number"
            min={1}
            max={Math.min(available, 999)}
            value={qty}
            onChange={(e) => setQty(Math.max(1, Math.min(available, Number(e.target.value) || 1)))}
            className="w-20 rounded-md border border-gray-300 px-2 py-2"
          />
        </label>
        <Button onClick={add} disabled={busy}>
          {t('product.addToCart')}
        </Button>
      </div>
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
    </div>
  );
}
