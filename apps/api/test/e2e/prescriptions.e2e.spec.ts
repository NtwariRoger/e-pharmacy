import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { Role } from '@ropharma/shared';
import { ModelName } from '../../src/database/model-names';
import { API, createTestApp, TestApp } from '../utils/test-app';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

/** Phase 4: prescription upload, pharmacist queue (store-scoped), review, and the order gate. */
describe('Prescriptions & pharmacist workflow (e2e)', () => {
  let t: TestApp;
  let customer: { id: string; token: string };
  let sellerUser: { id: string; token: string };
  let pharmacist: { id: string; token: string };
  let otherPharmacist: { id: string; token: string };
  let sellerId: Types.ObjectId;
  let rxProductId: Types.ObjectId;

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createTestApp();
    sellerId = new Types.ObjectId();
    sellerUser = await t.createUser(Role.SELLER, { sellerId });
    pharmacist = await t.createUser(Role.PHARMACIST, { sellerId });
    otherPharmacist = await t.createUser(Role.PHARMACIST); // another store
    customer = await t.createUser(Role.CUSTOMER, { phone: '+250788300003' });

    await t.model(ModelName.Seller).create({
      _id: sellerId,
      ownerUserId: new Types.ObjectId(sellerUser.id),
      type: 'pharmacy',
      businessName: 'Rx Pharmacy',
      slug: 'rx-pharmacy',
      status: 'approved',
      settings: { pickupEnabled: true },
    });
    const category = await t.model(ModelName.Category).create({ name: 'Antibiotics', slug: 'antibiotics' });
    const product = await t.model(ModelName.Product).create({
      sellerId,
      sku: 'AMOX-500',
      name: 'Amoxicillin 500mg',
      slug: 'amoxicillin-500mg',
      genericName: 'amoxicillin',
      categoryId: category._id,
      price: 3_000,
      currency: 'RWF',
      status: 'active',
      isRx: true,
      stock: { available: 10, nextExpiry: new Date(Date.now() + 400 * 86_400_000) },
    });
    rxProductId = product._id;
    await t.model(ModelName.InventoryBatch).create({
      productId: rxProductId,
      sellerId,
      batchNumber: 'AMX-1',
      expiryDate: new Date(Date.now() + 400 * 86_400_000),
      quantity: 10,
      status: 'active',
    });
  });

  afterAll(async () => {
    await t.close();
  });

  async function placeCodOrder() {
    await t.http().post(`${API}/cart/items`).set(bearer(customer.token)).send({ productId: rxProductId.toString(), quantity: 1 }).expect(200);
    const res = await t
      .http()
      .post(`${API}/checkout/place`)
      .set(bearer(customer.token))
      .set('Idempotency-Key', randomUUID())
      .send({ fulfillmentType: 'pickup', paymentProvider: 'cod' })
      .expect(201);
    return res.body as { _id: string; subOrders: Array<{ _id: string; status: string }> };
  }

  const upload = (orderId?: string, file = PDF, name = 'rx.pdf') => {
    const r = t.http().post(`${API}/prescriptions`).set(bearer(customer.token)).attach('files', file, { filename: name, contentType: 'application/pdf' }).field('patientName', 'Aline Uwase');
    return orderId ? r.field('orderId', orderId) : r;
  };

  it('holds an Rx order until a pharmacist of that store approves the prescription', async () => {
    const order = await placeCodOrder();
    const subId = order.subOrders[0]._id;
    expect(order.subOrders[0].status).toBe('awaiting_rx');

    // The pharmacy cannot accept it yet.
    await t.http().post(`${API}/seller/orders/${subId}/actions`).set(bearer(sellerUser.token)).send({ action: 'accept' }).expect(409);

    const rx = await upload(order._id).expect(201);
    expect(rx.body.status).toBe('pending');

    // Patient data is encrypted at rest.
    const raw = await t.model(ModelName.Prescription).findById(rx.body._id).lean<any>();
    expect(raw.patientNameEnc).toBeDefined();
    expect(JSON.stringify(raw)).not.toContain('Aline Uwase');

    // Store-scoped queue: the other store's pharmacist sees nothing and cannot claim.
    const otherQueue = await t.http().get(`${API}/pharmacist/queue`).set(bearer(otherPharmacist.token));
    if (otherQueue.status === 200) expect(otherQueue.body.items).toHaveLength(0);
    else expect(otherQueue.status).toBe(403);
    await t.http().post(`${API}/pharmacist/queue/${subId}/claim`).set(bearer(otherPharmacist.token)).expect((r) => expect([403, 404]).toContain(r.status));

    const queue = await t.http().get(`${API}/pharmacist/queue`).set(bearer(pharmacist.token)).expect(200);
    expect(queue.body.items.map((i: any) => String(i._id))).toContain(subId);

    await t.http().post(`${API}/pharmacist/queue/${subId}/claim`).set(bearer(pharmacist.token)).expect(200);
    const detail = await t.http().get(`${API}/pharmacist/queue/${subId}`).set(bearer(pharmacist.token)).expect(200);
    expect(JSON.stringify(detail.body)).toContain('Aline Uwase'); // decrypted for the reviewer only

    // Customers cannot review.
    await t.http().post(`${API}/pharmacist/decisions`).set(bearer(customer.token)).send({ subOrderId: subId, decision: 'approved' }).expect(403);

    await t.http().post(`${API}/pharmacist/decisions`).set(bearer(pharmacist.token)).send({ subOrderId: subId, decision: 'approved', notes: 'Checked with prescriber' }).expect(200);
    const sub = await t.model(ModelName.SubOrder).findById(subId).lean<any>();
    expect(sub.rxStatus).toBe('approved');
    expect(sub.status).toBe('rx_verified');

    // Second decision is refused.
    await t.http().post(`${API}/pharmacist/decisions`).set(bearer(pharmacist.token)).send({ subOrderId: subId, decision: 'rejected', reason: 'Changed my mind' }).expect(409);

    await t.http().post(`${API}/seller/orders/${subId}/actions`).set(bearer(sellerUser.token)).send({ action: 'accept' }).expect(200);
    expect((await t.model(ModelName.SubOrder).findById(subId).lean<any>()).status).toBe('processing');

    const audits = await t.model(ModelName.AuditLog).countDocuments({ entityType: 'prescription' });
    expect(audits).toBeGreaterThan(0);
  });

  it('rejecting the prescription cancels that part of the order and frees the stock', async () => {
    const before = (await t.model(ModelName.Product).findById(rxProductId).lean<any>()).stock.available;
    const order = await placeCodOrder();
    const subId = order.subOrders[0]._id;
    await upload(order._id).expect(201);
    await t.http().post(`${API}/pharmacist/queue/${subId}/claim`).set(bearer(pharmacist.token)).expect(200);
    await t.http().post(`${API}/pharmacist/decisions`).set(bearer(pharmacist.token)).send({ subOrderId: subId, decision: 'rejected' }).expect(400); // reason required
    await t.http().post(`${API}/pharmacist/decisions`).set(bearer(pharmacist.token)).send({ subOrderId: subId, decision: 'rejected', reason: 'Prescription is not legible' }).expect(200);

    const sub = await t.model(ModelName.SubOrder).findById(subId).lean<any>();
    expect(['rejected', 'cancelled']).toContain(sub.status);
    expect((await t.model(ModelName.Product).findById(rxProductId).lean<any>()).stock.available).toBe(before);
  });

  it('refuses uploads that are not really images or PDFs', async () => {
    const res = await upload(undefined, Buffer.from('<html><script>alert(1)</script></html>'), 'rx.pdf');
    expect([400, 415, 422]).toContain(res.status);
    expect(await t.model(ModelName.Prescription).countDocuments({ userId: new Types.ObjectId(customer.id) })).toBe(2);
  });

  it('customers only see their own prescriptions', async () => {
    const mine = await t.http().get(`${API}/prescriptions`).set(bearer(customer.token)).expect(200);
    const other = await t.createUser(Role.CUSTOMER);
    await t.http().get(`${API}/prescriptions/${mine.body.items[0]._id}`).set(bearer(other.token)).expect(404);
  });
});
