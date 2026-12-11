import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { Role } from '@ropharma/shared';
import { ModelName } from '../../src/database/model-names';
import { SmsService } from '../../src/modules/notifications/sms.service';
import { SettlementService } from '../../src/modules/payments/settlement.service';
import { WalletService } from '../../src/modules/wallet/wallet.service';
import { API, createTestApp, TestApp } from '../utils/test-app';

/**
 * Phases 2–7 end to end, on the payment simulator:
 * cart → order → payment → seller fulfilment with handover code → escrow release → ledger check,
 * plus cancellation with automatic refund, double-payment protection and webhook signature checks.
 */
describe('Marketplace flow (e2e)', () => {
  let t: TestApp;
  let customer: { id: string; token: string };
  let sellerUser: { id: string; token: string };
  let finance: { id: string; token: string };
  let sellerId: Types.ObjectId;
  let productId: Types.ObjectId;
  const PRICE = 10_000; // RWF
  const sentSms: Array<{ to: string; body: string }> = [];

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createTestApp();
    jest.spyOn(t.app.get(SmsService), 'send').mockImplementation(async (to: string, body: string) => {
      sentSms.push({ to, body });
      return {};
    });

    sellerId = new Types.ObjectId();
    sellerUser = await t.createUser(Role.SELLER, { sellerId, phone: '+250788100001' });
    customer = await t.createUser(Role.CUSTOMER, { phone: '+250788200002' });
    finance = await t.createUser(Role.FINANCE);

    await t.model(ModelName.Seller).create({
      _id: sellerId,
      ownerUserId: new Types.ObjectId(sellerUser.id),
      type: 'pharmacy',
      businessName: 'Kigali Test Pharmacy',
      slug: 'kigali-test-pharmacy',
      status: 'approved',
      commissionBps: 1000,
      settings: { pickupEnabled: true, deliveryEnabled: false },
    });
    const category = await t.model(ModelName.Category).create({ name: 'Pain relief', slug: 'pain-relief' });
    const product = await t.model(ModelName.Product).create({
      sellerId,
      sku: 'PARA-500',
      name: 'Paracetamol 500mg',
      slug: 'paracetamol-500mg',
      categoryId: category._id,
      price: PRICE,
      currency: 'RWF',
      status: 'active',
      isRx: false,
      stock: { available: 20, nextExpiry: new Date(Date.now() + 400 * 86_400_000) },
    });
    productId = product._id;
    await t.model(ModelName.InventoryBatch).create({
      productId,
      sellerId,
      batchNumber: 'B-001',
      expiryDate: new Date(Date.now() + 400 * 86_400_000),
      quantity: 20,
      status: 'active',
    });
  });

  afterAll(async () => {
    await t.close();
  });

  async function placeOrder(quantity = 2) {
    await t.http().post(`${API}/cart/items`).set(bearer(customer.token)).send({ productId: productId.toString(), quantity }).expect(200);
    const res = await t
      .http()
      .post(`${API}/checkout/place`)
      .set(bearer(customer.token))
      .set('Idempotency-Key', randomUUID())
      .send({ fulfillmentType: 'pickup', paymentProvider: 'mtn_momo' })
      .expect(201);
    return res.body as { _id: string; grandTotal: number; subOrders: Array<{ _id: string }> };
  }

  async function pay(orderId: string) {
    const init = await t.http().post(`${API}/payments`).set(bearer(customer.token)).send({ orderId, provider: 'mtn_momo', phone: '+250788200002' }).expect(201);
    const paymentId = init.body.paymentId as string;
    const done = await t.http().post(`${API}/payments/${paymentId}/simulate`).set(bearer(customer.token)).send({ outcome: 'successful' }).expect(200);
    expect(done.body.status).toBe('successful');
    return paymentId;
  }

  const sellerWallet = () => t.model(ModelName.Wallet).findOne({ ownerType: 'seller', ownerId: sellerId }).lean<any>();

  it('pays, fulfils with a handover code, releases escrow and keeps the ledger balanced', async () => {
    const order = await placeOrder(2);
    const total = order.grandTotal;
    expect(total).toBeGreaterThanOrEqual(2 * PRICE);
    const subId = order.subOrders[0]._id;

    await pay(order._id);
    const paid = await t.http().get(`${API}/orders/${order._id}`).set(bearer(customer.token)).expect(200);
    expect(paid.body.paymentStatus).toBe('successful');
    expect(paid.body.subOrders[0].escrow).toBeUndefined(); // commission split is not exposed to customers

    // Escrow: seller gets total minus 10% commission on the items, pending until release.
    let w = await sellerWallet();
    const sellerNet = w.pending;
    expect(sellerNet).toBe(2 * PRICE - Math.round((2 * PRICE * 1000) / 10_000));
    expect(w.available).toBe(0);

    // Stock was committed on payment.
    const p = await t.model(ModelName.Product).findById(productId).lean<any>();
    expect(p.stock.available).toBe(18);

    // Seller fulfils: accept → ready (code SMSed to the customer) → handed over with the code.
    const act = (body: Record<string, unknown>) => t.http().post(`${API}/seller/orders/${subId}/actions`).set(bearer(sellerUser.token)).send(body);
    await act({ action: 'accept' }).expect(200);
    await act({ action: 'ready_for_pickup' }).expect(200);
    const sms = sentSms.filter((s) => s.to === '+250788200002' && s.body.includes('ready for pickup')).pop();
    const code = sms?.body.match(/:\s(\d{6})\b/)?.[1];
    expect(code).toBeDefined();

    const wrong = await act({ action: 'picked_up_by_customer', handoverCode: code === '000000' ? '111111' : '000000' }).expect(422);
    expect(wrong.body.code).toBe('HANDOVER_CODE_INVALID');
    const ok = await act({ action: 'picked_up_by_customer', handoverCode: code });
    expect({ status: ok.status, body: ok.status === 200 ? undefined : ok.body }).toEqual({ status: 200, body: undefined });

    const sub = await t.model(ModelName.SubOrder).findById(subId).lean<any>();
    expect(sub.status).toBe('delivered');
    expect(sub.escrowStatus).toBe('held');

    // Release (normally N days after delivery, by the job).
    expect(await t.app.get(SettlementService).releaseOne(new Types.ObjectId(subId))).toBe(true);
    expect(await t.app.get(SettlementService).releaseOne(new Types.ObjectId(subId))).toBe(false); // exactly once
    w = await sellerWallet();
    expect(w.pending).toBe(0);
    expect(w.available).toBe(sellerNet);
    expect((await t.model(ModelName.SubOrder).findById(subId).lean<any>()).status).toBe('completed');

    expect(await t.app.get(WalletService).verifyIntegrity()).toEqual([]);
  });

  it('pays out released funds: request reserves, finance approves (not the requester), MoMo disburses', async () => {
    const available = (await sellerWallet()).available;
    expect(available).toBeGreaterThan(5000);
    const s = (path: string) => t.http().post(`${API}/seller/${path}`).set(bearer(sellerUser.token));

    await s('store/payout-methods').send({ type: 'mtn_momo', accountName: 'Kigali Test Pharmacy', accountNumber: '+250788100001', isDefault: true }).expect(201);

    // Cannot withdraw more than is available.
    await s('payouts').set('Idempotency-Key', randomUUID()).send({ amount: available + 1 }).expect((r) => expect([409, 422]).toContain(r.status));

    const key = randomUUID();
    const req = await s('payouts').set('Idempotency-Key', key).send({ amount: 5000 }).expect(201);
    const again = await s('payouts').set('Idempotency-Key', key).send({ amount: 5000 }).expect(201);
    expect(again.body._id).toBe(req.body._id); // retry-safe
    expect(req.body.destination.accountNumberEnc).toBeUndefined();

    let w = await sellerWallet();
    expect(w.available).toBe(available - 5000);
    expect(w.reserved).toBe(5000);

    await t.http().post(`${API}/admin/payouts/${req.body._id}/decision`).set(bearer(sellerUser.token)).send({ decision: 'approve' }).expect(403);
    const approved = await t.http().post(`${API}/admin/payouts/${req.body._id}/decision`).set(bearer(finance.token)).send({ decision: 'approve' }).expect(200);
    expect(approved.body.status).toBe('paid'); // simulator disburses immediately

    w = await sellerWallet();
    expect(w.reserved).toBe(0);
    expect(w.available).toBe(available - 5000);
    expect(await t.app.get(WalletService).verifyIntegrity()).toEqual([]);
  });

  it('refuses to start a second payment for a paid order', async () => {
    const order = await placeOrder(1);
    await pay(order._id);
    const res = await t.http().post(`${API}/payments`).set(bearer(customer.token)).send({ orderId: order._id, provider: 'mtn_momo', phone: '+250788200002' }).expect(409);
    expect(res.body.code).toBe('ALREADY_PAID');
  });

  it('cancelling a paid order before the pharmacy accepts it refunds the customer and restocks', async () => {
    const before = (await t.model(ModelName.Product).findById(productId).lean<any>()).stock.available;
    const order = await placeOrder(1);
    await pay(order._id);
    const pendingBefore = (await sellerWallet()).pending;

    await t.http().post(`${API}/orders/${order._id}/cancel`).set(bearer(customer.token)).send({ reason: 'Bought elsewhere' }).expect(200);

    const o = await t.model(ModelName.Order).findById(order._id).lean<any>();
    expect(o.status).toBe('refunded'); // cancelled, then fully refunded
    expect(o.refundedAmount).toBe(o.grandTotal);
    const refund = await t.model(ModelName.Transaction).findOne({ orderId: o._id, type: 'refund' }).lean<any>();
    expect(refund.status).toBe('successful'); // simulator refunds immediately
    expect((await sellerWallet()).pending).toBeLessThan(pendingBefore);
    expect((await t.model(ModelName.Product).findById(productId).lean<any>()).stock.available).toBe(before);
    expect(await t.app.get(WalletService).verifyIntegrity()).toEqual([]);
  });

  it('customers cannot see or act on other people’s payments; sellers cannot touch other stores’ orders', async () => {
    const order = await placeOrder(1);
    const init = await t.http().post(`${API}/payments`).set(bearer(customer.token)).send({ orderId: order._id, provider: 'mtn_momo', phone: '+250788200002' }).expect(201);
    const other = await t.createUser(Role.CUSTOMER);
    await t.http().get(`${API}/payments/${init.body.paymentId}`).set(bearer(other.token)).expect(404);
    await t.http().post(`${API}/payments/${init.body.paymentId}/simulate`).set(bearer(other.token)).send({ outcome: 'successful' }).expect(404);

    const otherSeller = await t.createUser(Role.SELLER);
    await t.http().post(`${API}/seller/orders/${order.subOrders[0]._id}/actions`).set(bearer(otherSeller.token)).send({ action: 'accept' }).expect((r) => {
      expect([403, 404]).toContain(r.status);
    });
  });

  it('rejects webhooks with a bad signature and does not record them', async () => {
    await t
      .http()
      .post(`${API}/payments/webhooks/stripe`)
      .set('Stripe-Signature', 't=1,v1=deadbeef')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ id: 'evt_1', type: 'payment_intent.succeeded' }))
      .expect((r) => expect([400, 401]).toContain(r.status));
    expect(await t.model(ModelName.WebhookEvent).countDocuments()).toBe(0);
  });

  it('finance sees the payments list; customers do not', async () => {
    await t.http().get(`${API}/admin/payments`).set(bearer(customer.token)).expect(403);
    const res = await t.http().get(`${API}/admin/payments`).set(bearer(finance.token)).expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
  });
});
