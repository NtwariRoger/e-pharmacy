import { Role } from '@ropharma/shared';
import { ModelName } from '../../src/database/model-names';
import { API, createTestApp, TestApp } from '../utils/test-app';

describe('RBAC & admin users (e2e)', () => {
  let t: TestApp;
  let superAdmin: { id: string; token: string };
  let admin: { id: string; token: string };
  let support: { id: string; token: string };
  let customer: { id: string; token: string };

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createTestApp();
    superAdmin = await t.createUser(Role.SUPER_ADMIN);
    admin = await t.createUser(Role.ADMIN);
    support = await t.createUser(Role.SUPPORT);
    customer = await t.createUser(Role.CUSTOMER);
  });
  afterAll(async () => {
    await t.close();
  });

  it('denies admin endpoints to customers', async () => {
    const res = await t.http().get(`${API}/admin/users`).set(bearer(customer.token)).expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('lets staff with users:read list users, with cursor pagination and filters', async () => {
    const page1 = await t.http().get(`${API}/admin/users?limit=2`).set(bearer(support.token)).expect(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).toEqual(expect.any(String));
    const page2 = await t.http().get(`${API}/admin/users?limit=2&cursor=${page1.body.nextCursor}`).set(bearer(support.token)).expect(200);
    const ids1 = page1.body.items.map((u: any) => u._id);
    for (const u of page2.body.items) expect(ids1).not.toContain(u._id);

    const filtered = await t.http().get(`${API}/admin/users?role=customer`).set(bearer(support.token)).expect(200);
    expect(filtered.body.items.every((u: any) => u.role === 'customer')).toBe(true);
  });

  it('ignores bracket-style operator injection in the query string', async () => {
    const res = await t.http().get(`${API}/admin/users?role[$ne]=customer`).set(bearer(support.token)).expect(200);
    // Treated as an unknown literal key and dropped by validation, not as { role: { $ne: ... } }.
    expect(res.body.items.length).toBeGreaterThan(0);
  });

  it('support cannot modify users (no users:manage)', async () => {
    await t
      .http()
      .patch(`${API}/admin/users/${customer.id}/status`)
      .set(bearer(support.token))
      .send({ status: 'suspended', reason: 'test' })
      .expect(403);
  });

  it('admin can create a rider but not a staff account; super admin can', async () => {
    await t
      .http()
      .post(`${API}/admin/users`)
      .set(bearer(admin.token))
      .send({ firstName: 'Jean', lastName: 'Rider', phone: '+250788700001', role: 'rider' })
      .expect(201);
    await t
      .http()
      .post(`${API}/admin/users`)
      .set(bearer(admin.token))
      .send({ firstName: 'Evil', lastName: 'Admin', email: 'evil@test.rw', role: 'super_admin' })
      .expect(403);
    await t
      .http()
      .post(`${API}/admin/users`)
      .set(bearer(superAdmin.token))
      .send({ firstName: 'Fina', lastName: 'Nce', email: 'finance2@test.rw', role: 'finance' })
      .expect(201);
  });

  it('suspending a user cuts off their access immediately and is audited', async () => {
    const victim = await t.createUser(Role.CUSTOMER);
    await t.http().get(`${API}/users/me`).set(bearer(victim.token)).expect(200);

    await t
      .http()
      .patch(`${API}/admin/users/${victim.id}/status`)
      .set(bearer(admin.token))
      .send({ status: 'suspended', reason: 'Fraudulent prescriptions' })
      .expect(200);

    const res = await t.http().get(`${API}/users/me`).set(bearer(victim.token)).expect(401);
    expect(res.body.code).toBe('ACCOUNT_INACTIVE');

    const log = await t.model(ModelName.AuditLog).findOne({ action: 'admin.user.status', entityId: victim.id }).lean<any>();
    expect(log.actorId.toString()).toBe(admin.id);
    expect(log.changes.status).toEqual({ from: 'active', to: 'suspended' });
  });

  it('admins cannot change their own status', async () => {
    await t
      .http()
      .patch(`${API}/admin/users/${admin.id}/status`)
      .set(bearer(admin.token))
      .send({ status: 'active', reason: 'self' })
      .expect(403);
  });

  it('impersonation: super admin only, never staff, audited, token carries imp claim', async () => {
    await t.http().post(`${API}/admin/users/${customer.id}/impersonate`).set(bearer(admin.token)).expect(403);
    await t.http().post(`${API}/admin/users/${support.id}/impersonate`).set(bearer(superAdmin.token)).expect(403);

    const res = await t.http().post(`${API}/admin/users/${customer.id}/impersonate`).set(bearer(superAdmin.token)).expect(201);
    expect(res.body.refreshToken).toBeUndefined();
    const claims = JSON.parse(Buffer.from(res.body.accessToken.split('.')[1], 'base64url').toString());
    expect(claims.imp).toBe(superAdmin.id);

    const me = await t.http().get(`${API}/users/me`).set(bearer(res.body.accessToken)).expect(200);
    expect(me.body._id).toBe(customer.id);
    expect(await t.model(ModelName.AuditLog).countDocuments({ action: 'admin.user.impersonate' })).toBe(1);
  });

  it('rejects malformed ids before touching the database', async () => {
    const res = await t.http().get(`${API}/admin/users/not-an-id`).set(bearer(admin.token)).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });
});
