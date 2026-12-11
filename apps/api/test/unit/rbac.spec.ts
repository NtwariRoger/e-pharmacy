import { hasPermission, Permission, PERMISSIONS, permissionsFor, Role, ROLE_PERMISSIONS, ROLES } from '@ropharma/shared';

describe('RBAC', () => {
  it('defines permissions for every role', () => {
    for (const role of ROLES) expect(ROLE_PERMISSIONS[role]).toBeDefined();
  });

  it('only references known permissions', () => {
    for (const role of ROLES) for (const p of ROLE_PERMISSIONS[role]) expect(PERMISSIONS).toContain(p);
  });

  it('super admin has every permission', () => {
    expect(hasPermission(Role.SUPER_ADMIN, PERMISSIONS)).toBe(true);
  });

  it('customers cannot reach admin or seller capabilities', () => {
    expect(hasPermission(Role.CUSTOMER, [Permission.ORDERS_PLACE])).toBe(true);
    expect(hasPermission(Role.CUSTOMER, [Permission.USERS_READ])).toBe(false);
    expect(hasPermission(Role.CUSTOMER, [Permission.STORE_PRODUCTS_MANAGE])).toBe(false);
  });

  it('separates duties between staff roles', () => {
    expect(hasPermission(Role.FINANCE, [Permission.PAYOUTS_APPROVE])).toBe(true);
    expect(hasPermission(Role.SUPPORT, [Permission.PAYOUTS_APPROVE])).toBe(false);
    expect(hasPermission(Role.COMPLIANCE, [Permission.SELLERS_VERIFY])).toBe(true);
    expect(hasPermission(Role.CONTENT_MANAGER, [Permission.SELLERS_VERIFY])).toBe(false);
    // Only a Super Admin may manage staff or impersonate by default.
    expect(hasPermission(Role.ADMIN, [Permission.ADMINS_MANAGE])).toBe(false);
    expect(hasPermission(Role.ADMIN, [Permission.USERS_IMPERSONATE])).toBe(false);
  });

  it('requires all listed permissions', () => {
    expect(hasPermission(Role.PHARMACIST, [Permission.PRESCRIPTIONS_REVIEW, Permission.STORE_ORDERS_MANAGE])).toBe(true);
    expect(hasPermission(Role.PHARMACIST, [Permission.PRESCRIPTIONS_REVIEW, Permission.STORE_WALLET_READ])).toBe(false);
  });

  it('adds individually granted extras and ignores unknown strings', () => {
    const set = permissionsFor(Role.SUPPORT, [Permission.REPORTS_READ, 'made:up']);
    expect(set.has(Permission.REPORTS_READ)).toBe(true);
    expect(set.has('made:up' as Permission)).toBe(false);
  });
});
