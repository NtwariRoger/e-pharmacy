'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner, Table } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, money } from '@/lib/format';

export default function SellerProducts() {
  const [items, setItems] = useState<any[] | null>(null);
  const [alerts, setAlerts] = useState<any>(null);
  const [error, setError] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [batchFor, setBatchFor] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const [page, al] = await Promise.all([api('/seller/products?limit=100'), api('/seller/inventory/alerts').catch(() => null)]);
      setItems(page.items);
      setAlerts(al);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Products & stock</h1>
        <Button onClick={() => setShowNew(!showNew)}>{showNew ? 'Close' : 'New product'}</Button>
      </div>
      <Alert>{error}</Alert>
      {showNew && <NewProduct onCreated={() => { setShowNew(false); load(); }} />}
      {batchFor && <NewBatch product={batchFor} onDone={() => { setBatchFor(null); load(); }} />}

      {alerts?.nearExpiry?.length > 0 && (
        <Alert kind="info">
          {alerts.nearExpiry.length} batch(es) expire within {alerts.nearExpiryWindowDays} days:{' '}
          {alerts.nearExpiry.slice(0, 5).map((b: any) => `${b.productId?.name ?? ''} ${b.batchNumber} (${date(b.expiryDate)})`).join(', ')}
        </Alert>
      )}

      {!items ? (
        <Spinner />
      ) : (
        <Table head={['Product', 'SKU', 'Price', 'Stock', 'Status', '']} empty={items.length === 0}>
          {items.map((p) => (
            <tr key={p._id}>
              <td className="px-3 py-2">
                {p.name} {p.isRx && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] font-semibold text-amber-800">Rx</span>}
                {p.moderation?.note && <div className="text-xs text-red-700">{p.moderation.note}</div>}
              </td>
              <td className="px-3 py-2 text-gray-600">{p.sku}</td>
              <td className="px-3 py-2">{money(p.price, p.currency)}</td>
              <td className={`px-3 py-2 ${(p.stock?.available ?? 0) <= (p.stock?.lowStockThreshold ?? 10) ? 'font-semibold text-red-700' : ''}`}>{p.stock?.available ?? 0}</td>
              <td className="px-3 py-2">
                <Badge status={p.status} />
              </td>
              <td className="px-3 py-2">
                <button onClick={() => setBatchFor(p)} className="text-xs text-brand-700 underline">
                  Receive stock
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

function NewProduct({ onCreated }: { onCreated: () => void }) {
  const [cats, setCats] = useState<any[]>([]);
  const [f, setF] = useState({ name: '', sku: '', categoryId: '', genericName: '', strength: '', packSize: '', price: '', description: '', isRx: '' });
  const [error, setError] = useState('');
  useEffect(() => {
    api('/categories').then((tree: any[]) => setCats(tree.flatMap((r) => [r, ...(r.children ?? []).map((c: any) => ({ ...c, name: `— ${c.name}` }))])));
  }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api('/seller/products', {
        body: {
          name: f.name,
          sku: f.sku,
          categoryId: f.categoryId,
          genericName: f.genericName || undefined,
          strength: f.strength || undefined,
          packSize: f.packSize || undefined,
          description: f.description || undefined,
          price: Math.round(Number(f.price)),
          isRx: f.isRx === '' ? undefined : f.isRx === 'true',
        },
      });
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Card title="New product">
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-3">
        <div className="md:col-span-3">
          <Alert>{error}</Alert>
        </div>
        <Input label="Name" value={f.name} onChange={set('name')} required />
        <Input label="SKU" value={f.sku} onChange={set('sku')} required />
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-gray-700">Category</span>
          <select value={f.categoryId} onChange={set('categoryId')} required className="w-full rounded-md border border-gray-300 px-3 py-2">
            <option value="">Choose…</option>
            {cats.map((c) => (
              <option key={c._id} value={c._id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <Input label="Generic name" value={f.genericName} onChange={set('genericName')} />
        <Input label="Strength" value={f.strength} onChange={set('strength')} placeholder="500 mg" />
        <Input label="Pack size" value={f.packSize} onChange={set('packSize')} placeholder="20 tablets" />
        <Input label="Price (RWF)" type="number" min={1} value={f.price} onChange={set('price')} required />
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-gray-700">Prescription</span>
          <select value={f.isRx} onChange={set('isRx')} className="w-full rounded-md border border-gray-300 px-3 py-2">
            <option value="">Category default</option>
            <option value="true">Prescription required</option>
            <option value="false">Over the counter</option>
          </select>
        </label>
        <label className="block text-sm md:col-span-3">
          <span className="mb-1 block font-medium text-gray-700">Description</span>
          <textarea value={f.description} onChange={set('description')} rows={3} className="w-full rounded-md border border-gray-300 p-2" />
        </label>
        <p className="text-xs text-gray-500 md:col-span-3">New products are reviewed by our compliance team before they appear in the shop.</p>
        <div>
          <Button>Create</Button>
        </div>
      </form>
    </Card>
  );
}

function NewBatch({ product, onDone }: { product: any; onDone: () => void }) {
  const [b, setB] = useState({ batchNumber: '', expiryDate: '', quantity: '' });
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api(`/seller/products/${product._id}/batches`, { body: { batchNumber: b.batchNumber, expiryDate: b.expiryDate, quantity: Number(b.quantity) } });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Card title={`Receive stock: ${product.name}`}>
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-4">
        <div className="md:col-span-4">
          <Alert>{error}</Alert>
        </div>
        <Input label="Batch / lot number" value={b.batchNumber} onChange={(e) => setB({ ...b, batchNumber: e.target.value })} required />
        <Input label="Expiry date" type="date" value={b.expiryDate} onChange={(e) => setB({ ...b, expiryDate: e.target.value })} required />
        <Input label="Quantity" type="number" min={1} value={b.quantity} onChange={(e) => setB({ ...b, quantity: e.target.value })} required />
        <div className="flex items-end gap-2">
          <Button>Save</Button>
          <Button type="button" variant="secondary" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
