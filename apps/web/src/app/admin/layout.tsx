'use client';

import { ADMIN_ROLES, hasPermission, Permission, Role } from '@ropharma/shared';
import { DashNav } from '@/components/dash-nav';
import { useAuth } from '@/components/providers';
import { RequireAuth } from '@/components/ui';

const NAV: Array<{ href: string; label: string; perm: Permission }> = [
  { href: '/admin', label: 'Overview', perm: Permission.ADMIN_DASHBOARD_READ },
  { href: '/admin/sellers', label: 'Sellers', perm: Permission.SELLERS_VERIFY },
  { href: '/admin/products', label: 'Listings', perm: Permission.PRODUCTS_MODERATE },
  { href: '/admin/orders', label: 'Disputes & refunds', perm: Permission.ORDERS_MANAGE_ALL },
  { href: '/admin/payouts', label: 'Payouts', perm: Permission.FINANCE_READ },
  { href: '/admin/cms', label: 'Content', perm: Permission.CMS_MANAGE },
  { href: '/admin/settings', label: 'Settings', perm: Permission.SETTINGS_MANAGE },
];

function Nav() {
  const { user } = useAuth();
  const items = NAV.filter((i) => user && hasPermission(user.role as Role, [i.perm]));
  return <DashNav items={items} />;
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth roles={[...ADMIN_ROLES]}>
      <Nav />
      {children}
    </RequireAuth>
  );
}
