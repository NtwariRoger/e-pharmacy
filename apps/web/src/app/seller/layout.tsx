'use client';

import { Role } from '@ropharma/shared';
import { DashNav } from '@/components/dash-nav';
import { RequireAuth } from '@/components/ui';

export default function SellerLayout({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth roles={[Role.SELLER]}>
      <DashNav
        items={[
          { href: '/seller', label: 'Overview' },
          { href: '/seller/orders', label: 'Orders' },
          { href: '/seller/products', label: 'Products & stock' },
          { href: '/seller/payouts', label: 'Wallet & payouts' },
          { href: '/seller/onboarding', label: 'Store & documents' },
        ]}
      />
      {children}
    </RequireAuth>
  );
}
