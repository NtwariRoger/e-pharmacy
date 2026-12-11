'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function DashNav({ items }: { items: Array<{ href: string; label: string }> }) {
  const path = usePathname();
  return (
    <nav className="mb-6 flex flex-wrap gap-1 border-b border-gray-200">
      {items.map((i) => {
        const active = path === i.href || (i.href.split('/').length > 2 && path.startsWith(i.href));
        return (
          <Link key={i.href} href={i.href} className={`-mb-px border-b-2 px-3 py-2 text-sm ${active ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-gray-600 hover:text-gray-900'}`}>
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
