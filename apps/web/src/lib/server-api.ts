import { cookies } from 'next/headers';
import { isLocale, Locale } from './i18n';

/** Server-side fetch of public API data (catalog, content). Never sends user credentials. */
const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

export async function serverApi<T = any>(path: string, revalidate = 60): Promise<T | null> {
  try {
    const res = await fetch(`${API}/api/v1${path}`, { next: { revalidate }, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    // API down: render the page without that data rather than failing the whole page.
    return null;
  }
}

export function currentLocale(): Locale {
  const v = cookies().get('lang')?.value;
  return isLocale(v) ? v : 'en';
}
