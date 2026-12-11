/**
 * Role-Based Access Control.
 *
 * Roles are coarse; permissions are granular. Guards in the API check *permissions*,
 * never role names, so a role's capabilities can change here without touching any
 * controller. A user can also be granted extra permissions individually
 * (User.extraPermissions) for one-off delegation.
 */

export const Role = {
  CUSTOMER: 'customer',
  SELLER: 'seller', // pharmacy / supplier owner or staff member
  PHARMACIST: 'pharmacist', // licensed pharmacist working for a seller
  RIDER: 'rider',
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  FINANCE: 'finance',
  COMPLIANCE: 'compliance',
  SUPPORT: 'support',
  CONTENT_MANAGER: 'content_manager',
} as const;
export type Role = (typeof Role)[keyof typeof Role];
export const ROLES = Object.values(Role) as Role[];

/** Staff roles that can sign into the admin panel. */
export const ADMIN_ROLES: readonly Role[] = [
  Role.SUPER_ADMIN,
  Role.ADMIN,
  Role.FINANCE,
  Role.COMPLIANCE,
  Role.SUPPORT,
  Role.CONTENT_MANAGER,
];

/** Roles a member of the public may choose when registering. */
export const SELF_REGISTER_ROLES: readonly Role[] = [Role.CUSTOMER, Role.SELLER];

export const Permission = {
  // Own account (every signed-in user)
  PROFILE_MANAGE: 'profile:manage',

  // Customer
  ORDERS_PLACE: 'orders:place',
  PRESCRIPTIONS_UPLOAD: 'prescriptions:upload',
  REVIEWS_WRITE: 'reviews:write',

  // Seller (scoped to the user's own seller account by the services)
  STORE_MANAGE: 'store:manage',
  STORE_PRODUCTS_MANAGE: 'store:products:manage',
  STORE_INVENTORY_MANAGE: 'store:inventory:manage',
  STORE_ORDERS_MANAGE: 'store:orders:manage',
  STORE_WALLET_READ: 'store:wallet:read',
  STORE_PAYOUTS_REQUEST: 'store:payouts:request',
  STORE_PROMOTIONS_MANAGE: 'store:promotions:manage',

  // Pharmacist
  PRESCRIPTIONS_REVIEW: 'prescriptions:review',

  // Rider
  DELIVERIES_PERFORM: 'deliveries:perform',

  // Admin panel
  ADMIN_DASHBOARD_READ: 'admin:dashboard:read',
  USERS_READ: 'users:read',
  USERS_MANAGE: 'users:manage', // suspend / ban / change role
  USERS_IMPERSONATE: 'users:impersonate',
  ADMINS_MANAGE: 'admins:manage', // create staff accounts, assign admin roles
  SELLERS_VERIFY: 'sellers:verify',
  PRODUCTS_MODERATE: 'products:moderate',
  CATALOG_MANAGE: 'catalog:manage', // categories, brands, master drug catalog
  RECALLS_MANAGE: 'recalls:manage',
  ORDERS_READ_ALL: 'orders:read_all',
  ORDERS_MANAGE_ALL: 'orders:manage_all', // cancellations, disputes, returns
  REFUNDS_MANAGE: 'refunds:manage',
  FINANCE_READ: 'finance:read',
  COMMISSIONS_MANAGE: 'commissions:manage',
  PAYOUTS_APPROVE: 'payouts:approve',
  TAX_MANAGE: 'tax:manage',
  PRESCRIPTIONS_READ_ALL: 'prescriptions:read_all',
  MARKETING_MANAGE: 'marketing:manage',
  CMS_MANAGE: 'cms:manage',
  SETTINGS_MANAGE: 'settings:manage',
  PAYMENT_SETTINGS_MANAGE: 'settings:payments:manage',
  DELIVERY_ZONES_MANAGE: 'delivery:zones:manage',
  DELIVERIES_MANAGE: 'deliveries:manage',
  AUDIT_READ: 'audit:read',
  FRAUD_MANAGE: 'fraud:manage',
  REPORTS_READ: 'reports:read',
  SUPPORT_TICKETS_MANAGE: 'support:tickets:manage',
} as const;
export type Permission = (typeof Permission)[keyof typeof Permission];
export const PERMISSIONS = Object.values(Permission) as Permission[];

const P = Permission;

const ADMIN_PERMISSIONS: Permission[] = [
  P.PROFILE_MANAGE,
  P.ADMIN_DASHBOARD_READ,
  P.USERS_READ,
  P.USERS_MANAGE,
  P.SELLERS_VERIFY,
  P.PRODUCTS_MODERATE,
  P.CATALOG_MANAGE,
  P.RECALLS_MANAGE,
  P.ORDERS_READ_ALL,
  P.ORDERS_MANAGE_ALL,
  P.REFUNDS_MANAGE,
  P.FINANCE_READ,
  P.PRESCRIPTIONS_READ_ALL,
  P.MARKETING_MANAGE,
  P.CMS_MANAGE,
  P.DELIVERY_ZONES_MANAGE,
  P.DELIVERIES_MANAGE,
  P.AUDIT_READ,
  P.FRAUD_MANAGE,
  P.REPORTS_READ,
  P.SUPPORT_TICKETS_MANAGE,
];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  [Role.CUSTOMER]: [P.PROFILE_MANAGE, P.ORDERS_PLACE, P.PRESCRIPTIONS_UPLOAD, P.REVIEWS_WRITE],
  [Role.SELLER]: [
    P.PROFILE_MANAGE,
    P.STORE_MANAGE,
    P.STORE_PRODUCTS_MANAGE,
    P.STORE_INVENTORY_MANAGE,
    P.STORE_ORDERS_MANAGE,
    P.STORE_WALLET_READ,
    P.STORE_PAYOUTS_REQUEST,
    P.STORE_PROMOTIONS_MANAGE,
  ],
  [Role.PHARMACIST]: [P.PROFILE_MANAGE, P.PRESCRIPTIONS_REVIEW, P.STORE_ORDERS_MANAGE],
  [Role.RIDER]: [P.PROFILE_MANAGE, P.DELIVERIES_PERFORM],
  // Super Admin implicitly has every permission (see hasPermission).
  [Role.SUPER_ADMIN]: PERMISSIONS,
  [Role.ADMIN]: ADMIN_PERMISSIONS,
  [Role.FINANCE]: [
    P.PROFILE_MANAGE,
    P.ADMIN_DASHBOARD_READ,
    P.ORDERS_READ_ALL,
    P.REFUNDS_MANAGE,
    P.FINANCE_READ,
    P.COMMISSIONS_MANAGE,
    P.PAYOUTS_APPROVE,
    P.TAX_MANAGE,
    P.PAYMENT_SETTINGS_MANAGE,
    P.REPORTS_READ,
  ],
  [Role.COMPLIANCE]: [
    P.PROFILE_MANAGE,
    P.ADMIN_DASHBOARD_READ,
    P.USERS_READ,
    P.SELLERS_VERIFY,
    P.PRODUCTS_MODERATE,
    P.RECALLS_MANAGE,
    P.PRESCRIPTIONS_READ_ALL,
    P.AUDIT_READ,
    P.FRAUD_MANAGE,
    P.REPORTS_READ,
  ],
  [Role.SUPPORT]: [
    P.PROFILE_MANAGE,
    P.ADMIN_DASHBOARD_READ,
    P.USERS_READ,
    P.ORDERS_READ_ALL,
    P.ORDERS_MANAGE_ALL,
    P.SUPPORT_TICKETS_MANAGE,
  ],
  [Role.CONTENT_MANAGER]: [
    P.PROFILE_MANAGE,
    P.ADMIN_DASHBOARD_READ,
    P.CATALOG_MANAGE,
    P.MARKETING_MANAGE,
    P.CMS_MANAGE,
  ],
};

/** Effective permissions = role permissions ∪ individually granted extras. */
export function permissionsFor(role: Role, extra: readonly string[] = []): Set<Permission> {
  const set = new Set<Permission>(ROLE_PERMISSIONS[role] ?? []);
  for (const p of extra) if ((PERMISSIONS as string[]).includes(p)) set.add(p as Permission);
  return set;
}

export function hasPermission(
  role: Role,
  required: readonly Permission[],
  extra: readonly string[] = [],
): boolean {
  if (role === Role.SUPER_ADMIN) return true;
  const effective = permissionsFor(role, extra);
  return required.every((p) => effective.has(p));
}
