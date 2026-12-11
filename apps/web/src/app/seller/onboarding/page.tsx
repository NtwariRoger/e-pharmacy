'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Input, Spinner } from '@/components/ui';
import { ApiError, api, errorMessage } from '@/lib/api';
import { date, label } from '@/lib/format';

const DOC_TYPES = ['business_registration', 'pharmacy_license', 'pharmacist_license', 'tin_certificate', 'owner_id', 'other'];

export default function Onboarding() {
  const [store, setStore] = useState<any>(undefined);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setStore(await api('/seller/store'));
    } catch (err) {
      if (err instanceof ApiError && [403, 404].includes(err.status)) setStore(null);
      else setMsg({ kind: 'error', text: errorMessage(err) });
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (store === undefined) return msg ? <Alert>{msg.text}</Alert> : <Spinner />;
  if (store === null) return <CreateStore onCreated={load} />;

  const submit = async () => {
    try {
      await api('/seller/store/submit', { method: 'POST' });
      setMsg({ kind: 'success', text: 'Submitted. Our compliance team will review your application.' });
      load();
    } catch (err) {
      const missing = err instanceof ApiError && Array.isArray(err.body?.missing) ? ` Missing: ${err.body.missing.join(', ')}` : '';
      setMsg({ kind: 'error', text: errorMessage(err) + missing });
    }
  };

  return (
    <div className="space-y-4">
      {msg && <Alert kind={msg.kind}>{msg.text}</Alert>}
      <Card title={store.businessName} actions={<Badge status={store.status} />}>
        <div className="space-y-1 text-sm text-gray-700">
          <p>
            {label(store.type)} · {store.address?.line1}, {store.address?.city}
          </p>
          {store.license?.number && (
            <p>
              Licence {store.license.number} · expires {date(store.license.expiresAt)}
            </p>
          )}
          {store.rejectionReason && <p className="text-red-700">Reason: {store.rejectionReason}</p>}
        </div>
        {['draft', 'rejected'].includes(store.status) && (
          <Button className="mt-3" onClick={submit}>
            Submit for review
          </Button>
        )}
      </Card>
      <Card title="Documents">
        <p className="mb-2 text-sm text-gray-600">Required: {(store.requiredDocuments ?? []).map(label).join(', ')}</p>
        <ul className="mb-4 space-y-1 text-sm">
          {store.kycDocuments?.map((d: any) => (
            <li key={d._id} className="flex items-center gap-2">
              {label(d.type)} <Badge status={d.status} /> {d.note && <span className="text-xs text-red-700">{d.note}</span>}
            </li>
          ))}
        </ul>
        <KycUpload onUploaded={load} />
      </Card>
    </div>
  );
}

function KycUpload({ onUploaded }: { onUploaded: () => void }) {
  const [type, setType] = useState(DOC_TYPES[0]);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError('');
    const form = new FormData();
    form.append('type', type);
    form.append('file', file);
    try {
      await api('/seller/store/kyc', { method: 'POST', form });
      setFile(null);
      (e.target as HTMLFormElement).reset();
      onUploaded();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <Alert>{error}</Alert>
      <select value={type} onChange={(e) => setType(e.target.value)} className="rounded-md border border-gray-300 px-3 py-2 text-sm">
        {DOC_TYPES.map((d) => (
          <option key={d} value={d}>
            {label(d)}
          </option>
        ))}
      </select>
      <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required className="text-sm" />
      <Button disabled={!file}>Upload</Button>
    </form>
  );
}

function CreateStore({ onCreated }: { onCreated: () => void }) {
  const [f, setF] = useState({
    type: 'pharmacy',
    businessName: '',
    contactPhone: '+250',
    contactEmail: '',
    line1: '',
    city: 'Kigali',
    district: '',
    tin: '',
    licenseNumber: '',
    licenseExpiresAt: '',
    pharmacistName: '',
    pharmacistLicense: '',
  });
  const [location, setLocation] = useState<[number, number] | null>(null);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const locate = () => navigator.geolocation.getCurrentPosition((p) => setLocation([p.coords.longitude, p.coords.latitude]), () => setError('Allow location access to place your store on the map.'));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!location) return setError('Set your store location first.');
    setError('');
    try {
      await api('/seller/store', {
        body: {
          type: f.type,
          businessName: f.businessName,
          contactPhone: f.contactPhone,
          contactEmail: f.contactEmail || undefined,
          address: { recipientName: f.businessName, phone: f.contactPhone, line1: f.line1, city: f.city, district: f.district || undefined, country: 'RW' },
          location,
          tin: f.tin || undefined,
          licenseNumber: f.licenseNumber || undefined,
          licenseExpiresAt: f.licenseExpiresAt || undefined,
          supervisingPharmacist: f.type === 'pharmacy' && f.pharmacistName ? { fullName: f.pharmacistName, licenseNumber: f.pharmacistLicense } : undefined,
        },
      });
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Card title="Set up your store">
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-2">
        <div className="md:col-span-2">
          <Alert>{error}</Alert>
        </div>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-gray-700">Type</span>
          <select value={f.type} onChange={set('type')} className="w-full rounded-md border border-gray-300 px-3 py-2">
            <option value="pharmacy">Pharmacy</option>
            <option value="supplier">Medical supplier</option>
          </select>
        </label>
        <Input label="Business name" value={f.businessName} onChange={set('businessName')} required />
        <Input label="Phone" value={f.contactPhone} onChange={set('contactPhone')} required />
        <Input label="Email" type="email" value={f.contactEmail} onChange={set('contactEmail')} />
        <Input label="Street address" value={f.line1} onChange={set('line1')} required />
        <Input label="City" value={f.city} onChange={set('city')} required />
        <Input label="District" value={f.district} onChange={set('district')} />
        <Input label="TIN (9 digits)" value={f.tin} onChange={set('tin')} pattern="\d{9}" />
        {f.type === 'pharmacy' && (
          <>
            <Input label="Rwanda FDA licence number" value={f.licenseNumber} onChange={set('licenseNumber')} required />
            <Input label="Licence expiry" type="date" value={f.licenseExpiresAt} onChange={set('licenseExpiresAt')} required />
            <Input label="Supervising pharmacist" value={f.pharmacistName} onChange={set('pharmacistName')} required />
            <Input label="Pharmacist licence number" value={f.pharmacistLicense} onChange={set('pharmacistLicense')} required />
          </>
        )}
        <div className="md:col-span-2">
          <Button type="button" variant="secondary" onClick={locate}>
            Use my current location
          </Button>
          <span className="ml-3 text-xs text-gray-500">{location ? `📍 ${location[1].toFixed(4)}, ${location[0].toFixed(4)}` : 'Stand in your store and press the button.'}</span>
        </div>
        <div>
          <Button>Create store</Button>
        </div>
      </form>
    </Card>
  );
}
