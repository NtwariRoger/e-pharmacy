'use client';

import { useCallback, useEffect, useState } from 'react';
import { Markdown } from '@/components/markdown';
import { Alert, Badge, Button, Card, Input, Spinner, Table } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { date, label } from '@/lib/format';

const TYPES = ['page', 'blog', 'faq', 'health_tip', 'legal'] as const;
const LANGS = ['en', 'rw', 'fr'] as const;
type Lang = (typeof LANGS)[number];
type L10n = Partial<Record<Lang, string>>;

/** Drop empty translations: only English is required by the API. */
const clean = (v: L10n) => Object.fromEntries(Object.entries(v).filter(([, s]) => s && s.trim())) as L10n;

export default function AdminCms() {
  const [tab, setTab] = useState<'pages' | 'banners'>('pages');
  return (
    <div className="space-y-4">
      <div className="flex gap-2 text-sm">
        {(['pages', 'banners'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded-full border px-3 py-1 capitalize ${tab === t ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-gray-300 bg-white'}`}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'pages' ? <Pages /> : <Banners />}
    </div>
  );
}

// ------------------------------------------------------------------ pages

function Pages() {
  const [type, setType] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setRows((await api(`/admin/cms/pages?limit=100${type ? `&type=${type}` : ''}`)).items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [type]);
  useEffect(() => {
    load();
  }, [load]);

  if (editing) return <PageEditor id={editing} onClose={() => { setEditing(null); load(); }} />;
  return (
    <>
      <div className="flex flex-wrap items-end gap-2">
        <select value={type} onChange={(e) => setType(e.target.value)} className="rounded-md border border-gray-300 px-3 py-2 text-sm">
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {label(t)}
            </option>
          ))}
        </select>
        <Button onClick={() => setEditing('new')}>New page</Button>
      </div>
      <Alert>{error}</Alert>
      {!rows ? (
        <Spinner />
      ) : (
        <Table head={['Title', 'Type', 'Slug', 'Status', 'Updated', '']} empty={!rows.length}>
          {rows.map((p) => (
            <tr key={p._id}>
              <td className="px-3 py-2 font-medium">{p.title?.en}</td>
              <td className="px-3 py-2">{label(p.type)}</td>
              <td className="px-3 py-2 font-mono text-xs">{p.slug}</td>
              <td className="px-3 py-2">
                <Badge status={p.status} />
              </td>
              <td className="px-3 py-2">{date(p.updatedAt)}</td>
              <td className="px-3 py-2">
                <button className="text-brand-700 underline" onClick={() => setEditing(p._id)}>
                  Edit
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

function PageEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const isNew = id === 'new';
  const [p, setP] = useState<any>(isNew ? { type: 'page', slug: '', title: { en: '' }, excerpt: {}, body: { en: '' }, tags: [], status: 'draft', position: 0 } : null);
  const [lang, setLang] = useState<Lang>('en');
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isNew) api(`/admin/cms/pages/${id}`).then(setP, (err) => setError(errorMessage(err)));
  }, [id, isNew]);

  const setL = (field: 'title' | 'excerpt' | 'body', value: string) => setP({ ...p, [field]: { ...(p[field] ?? {}), [lang]: value } });

  const save = async () => {
    setBusy(true);
    setError('');
    const excerpt = clean(p.excerpt ?? {});
    const body = {
      type: p.type,
      slug: p.slug,
      title: clean(p.title),
      excerpt: excerpt.en ? excerpt : undefined,
      body: clean(p.body),
      coverImageUrl: p.coverImageUrl || undefined,
      tags: p.tags ?? [],
      status: p.status,
      position: Number(p.position) || 0,
    };
    try {
      if (isNew) await api('/admin/cms/pages', { method: 'POST', body });
      else await api(`/admin/cms/pages/${id}`, { method: 'PATCH', body });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const archive = async () => {
    if (!window.confirm('Archive this page? It will no longer be shown on the site.')) return;
    try {
      await api(`/admin/cms/pages/${id}`, { method: 'DELETE' });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (!p) return error ? <Alert>{error}</Alert> : <Spinner />;
  return (
    <Card title={isNew ? 'New page' : `Edit: ${p.title?.en}`} actions={<button className="text-sm text-gray-600 underline" onClick={onClose}>Back</button>}>
      <div className="space-y-3 text-sm">
        <div className="grid gap-3 md:grid-cols-4">
          <label className="block">
            <span className="mb-1 block font-medium text-gray-700">Type</span>
            <select value={p.type} onChange={(e) => setP({ ...p, type: e.target.value })} className="w-full rounded-md border border-gray-300 px-3 py-2">
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {label(t)}
                </option>
              ))}
            </select>
          </label>
          <Input label="Slug" value={p.slug} onChange={(e) => setP({ ...p, slug: e.target.value.toLowerCase() })} />
          <label className="block">
            <span className="mb-1 block font-medium text-gray-700">Status</span>
            <select value={p.status} onChange={(e) => setP({ ...p, status: e.target.value })} className="w-full rounded-md border border-gray-300 px-3 py-2">
              {['draft', 'published', 'archived'].map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
          </label>
          <Input label="Position (FAQ order)" value={String(p.position ?? 0)} onChange={(e) => setP({ ...p, position: e.target.value.replace(/\D/g, '') })} />
        </div>
        <Input label="Cover image URL (https)" value={p.coverImageUrl ?? ''} onChange={(e) => setP({ ...p, coverImageUrl: e.target.value })} />
        <Input label="Tags (comma separated)" value={(p.tags ?? []).join(', ')} onChange={(e) => setP({ ...p, tags: e.target.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean) })} />

        <div className="flex gap-1 border-b border-gray-200">
          {LANGS.map((l) => (
            <button key={l} onClick={() => setLang(l)} className={`-mb-px border-b-2 px-3 py-1 uppercase ${lang === l ? 'border-brand-600 text-brand-700' : 'border-transparent text-gray-500'}`}>
              {l} {l === 'en' && '*'}
            </button>
          ))}
        </div>
        <Input label="Title" value={p.title?.[lang] ?? ''} onChange={(e) => setL('title', e.target.value)} />
        <Input label="Excerpt" value={p.excerpt?.[lang] ?? ''} onChange={(e) => setL('excerpt', e.target.value)} />
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium text-gray-700">Body (Markdown, raw HTML is not rendered)</span>
            <button className="text-brand-700 underline" onClick={() => setPreview(!preview)}>
              {preview ? 'Edit' : 'Preview'}
            </button>
          </div>
          {preview ? (
            <div className="rounded border border-gray-200 p-3">
              <Markdown>{p.body?.[lang] ?? ''}</Markdown>
            </div>
          ) : (
            <textarea value={p.body?.[lang] ?? ''} onChange={(e) => setL('body', e.target.value)} rows={14} className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-xs" />
          )}
        </div>
        <Alert>{error}</Alert>
        <div className="flex gap-2">
          <Button disabled={busy || !p.title?.en || !p.slug} onClick={save}>
            Save
          </Button>
          {!isNew && p.status !== 'archived' && (
            <Button variant="danger" onClick={archive}>
              Archive
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ banners

const PLACEMENTS = ['home_hero', 'home_strip', 'category_top', 'checkout'] as const;

function Banners() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ placement: 'home_hero', title: '', subtitle: '', imageUrl: '', linkUrl: '', position: '0' });
  const load = useCallback(async () => {
    try {
      setRows(await api('/admin/cms/banners'));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const toggle = async (b: any) => {
    try {
      await api(`/admin/cms/banners/${b._id}`, { method: 'PATCH', body: { isActive: !b.isActive } });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const create = async () => {
    setError('');
    try {
      await api('/admin/cms/banners', {
        method: 'POST',
        body: {
          placement: form.placement,
          title: { en: form.title },
          subtitle: form.subtitle ? { en: form.subtitle } : undefined,
          imageUrl: form.imageUrl,
          linkUrl: form.linkUrl || undefined,
          position: Number(form.position) || 0,
          isActive: true,
        },
      });
      setForm({ ...form, title: '', subtitle: '', imageUrl: '', linkUrl: '' });
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div className="space-y-4">
      <Alert>{error}</Alert>
      {!rows ? (
        <Spinner />
      ) : (
        <Table head={['Placement', 'Title', 'Link', 'Position', 'Active', '']} empty={!rows.length}>
          {rows.map((b) => (
            <tr key={b._id}>
              <td className="px-3 py-2">{label(b.placement)}</td>
              <td className="px-3 py-2">{b.title?.en}</td>
              <td className="px-3 py-2 text-xs">{b.linkUrl}</td>
              <td className="px-3 py-2">{b.position}</td>
              <td className="px-3 py-2">{b.isActive ? 'Yes' : 'No'}</td>
              <td className="px-3 py-2">
                <button className="text-brand-700 underline" onClick={() => toggle(b)}>
                  {b.isActive ? 'Deactivate' : 'Activate'}
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      <Card title="New banner">
        <div className="grid gap-3 text-sm md:grid-cols-3">
          <label className="block">
            <span className="mb-1 block font-medium text-gray-700">Placement</span>
            <select value={form.placement} onChange={(e) => setForm({ ...form, placement: e.target.value })} className="w-full rounded-md border border-gray-300 px-3 py-2">
              {PLACEMENTS.map((p) => (
                <option key={p} value={p}>
                  {label(p)}
                </option>
              ))}
            </select>
          </label>
          <Input label="Title (English)" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <Input label="Subtitle" value={form.subtitle} onChange={(e) => setForm({ ...form, subtitle: e.target.value })} />
          <Input label="Image URL (https)" value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} />
          <Input label="Link (/path or https URL)" value={form.linkUrl} onChange={(e) => setForm({ ...form, linkUrl: e.target.value })} />
          <Input label="Position" value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value.replace(/\D/g, '') })} />
        </div>
        <Button className="mt-3" disabled={!form.title || !form.imageUrl} onClick={create}>
          Add banner
        </Button>
      </Card>
    </div>
  );
}
