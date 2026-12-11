import { Types } from 'mongoose';
import { assertReplicaSet } from '../../src/database/database.module';
import { MODEL_DEFINITIONS } from '../../src/database/models';
import { ModelName } from '../../src/database/model-names';
import { TransactionService } from '../../src/database/transaction.service';
import { createTestApp, TestApp } from '../utils/test-app';

describe('Database layer (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('runs on a replica set', async () => {
    expect((await assertReplicaSet(t.connection)).ok).toBe(true);
    const res = await t.http().get('/health').expect(200);
    expect(res.body.mongo.transactions).toBe(true);
  });

  it('creates every collection with the camelCase names from the spec', async () => {
    const names = (await t.connection.db!.listCollections().toArray()).map((c) => c.name);
    for (const expected of [
      'users', 'sellers', 'products', 'inventoryBatches', 'categories', 'brands', 'carts', 'orders',
      'subOrders', 'prescriptions', 'payments', 'transactions', 'wallets', 'ledgerEntries', 'payouts',
      'deliveries', 'deliveryZones', 'reviews', 'coupons', 'notifications', 'auditLogs', 'settings',
      'otpCodes', 'refreshSessions', 'webhookEvents', 'cmsPages', 'banners', 'pushTokens',
    ]) {
      expect(names).toContain(expected);
    }
    expect(MODEL_DEFINITIONS).toHaveLength(28);
  });

  it('builds TTL, 2dsphere, text and unique indexes', async () => {
    const idx = async (coll: string) => t.connection.db!.collection(coll).indexes();

    const otp = await idx('otpCodes');
    expect(otp.find((i) => i.key.expiresAt === 1)?.expireAfterSeconds).toBe(0);

    expect((await idx('deliveryZones')).some((i) => i.key.area === '2dsphere')).toBe(true);
    expect((await idx('sellers')).some((i) => i.key.location === '2dsphere')).toBe(true);
    expect((await idx('products')).some((i) => i.name === 'product_text')).toBe(true);

    const sku = (await idx('products')).find((i) => i.key.sellerId === 1 && i.key.sku === 1);
    expect(sku?.unique).toBe(true);
    const payKey = (await idx('payments')).find((i) => i.key.idempotencyKey === 1);
    expect(payKey?.unique).toBe(true);
  });

  it('commits all writes of a transaction together, or none of them', async () => {
    const tx = t.app.get(TransactionService);
    const Wallet = t.model(ModelName.Wallet);
    const Ledger = t.model(ModelName.LedgerEntry);
    const sellerId = new Types.ObjectId();
    const wallet = await Wallet.create({ ownerType: 'seller', ownerId: sellerId, currency: 'RWF' });

    // Fails half-way: the wallet credit must roll back with the ledger insert.
    await expect(
      tx.run(async (session) => {
        await Wallet.updateOne({ _id: wallet._id }, { $inc: { pending: 5000 } }, { session });
        await Ledger.create(
          [{ walletId: wallet._id, groupId: 'g1', type: 'escrow_hold', bucket: 'pending', direction: 'credit', amount: 5000, currency: 'RWF', balanceAfter: 5000, refType: 'sub_order', idempotencyKey: 'k1' }],
          { session },
        );
        throw new Error('payment provider said no');
      }),
    ).rejects.toThrow('payment provider said no');
    expect((await Wallet.findById(wallet._id).lean<any>()).pending).toBe(0);
    expect(await Ledger.countDocuments({ walletId: wallet._id })).toBe(0);

    // Succeeds: both writes visible.
    await tx.run(async (session) => {
      await Wallet.updateOne({ _id: wallet._id }, { $inc: { pending: 5000 } }, { session });
      await Ledger.create(
        [{ walletId: wallet._id, groupId: 'g2', type: 'escrow_hold', bucket: 'pending', direction: 'credit', amount: 5000, currency: 'RWF', balanceAfter: 5000, refType: 'sub_order', idempotencyKey: 'k2' }],
        { session },
      );
    });
    expect((await Wallet.findById(wallet._id).lean<any>()).pending).toBe(5000);
    expect(await Ledger.countDocuments({ walletId: wallet._id })).toBe(1);
  });

  it('keeps the ledger and the audit log append-only', async () => {
    const Ledger = t.model(ModelName.LedgerEntry);
    const Audit = t.model(ModelName.AuditLog);
    await expect(Ledger.updateOne({}, { $set: { amount: 1 } })).rejects.toThrow(/immutable/);
    await expect(Ledger.deleteMany({})).rejects.toThrow(/immutable/);
    await Audit.create({ action: 'test.event' });
    await expect(Audit.deleteMany({})).rejects.toThrow(/append-only/);
  });

  it('rejects idempotency-key duplicates', async () => {
    const Payment = t.model(ModelName.Payment);
    const base = { orderId: new Types.ObjectId(), userId: new Types.ObjectId(), provider: 'mtn_momo', amount: 1000, currency: 'RWF' };
    await Payment.create({ ...base, idempotencyKey: 'pay-1' });
    await expect(Payment.create({ ...base, idempotencyKey: 'pay-1' })).rejects.toMatchObject({ code: 11000 });
  });

  it('validates money as integers and stock invariants', async () => {
    const Product = t.model(ModelName.Product);
    await expect(
      Product.create({ sellerId: new Types.ObjectId(), sku: 'X', name: 'X', slug: 'x', categoryId: new Types.ObjectId(), price: 10.5 }),
    ).rejects.toThrow(/integer/);

    const Batch = t.model(ModelName.InventoryBatch);
    await expect(
      Batch.create({ productId: new Types.ObjectId(), sellerId: new Types.ObjectId(), batchNumber: 'B1', expiryDate: new Date(), quantity: 5, reserved: 6 }),
    ).rejects.toThrow(/reserved cannot exceed quantity/);
  });

  it('finds the delivery zone containing a point', async () => {
    const Zone = t.model(ModelName.DeliveryZone);
    await Zone.create({
      name: 'Test square',
      code: 'TEST',
      area: { type: 'Polygon', coordinates: [[[30, -2], [30.2, -2], [30.2, -1.8], [30, -1.8], [30, -2]]] },
      fee: { base: 1000 },
    });
    const hit = await Zone.findOne({ area: { $geoIntersects: { $geometry: { type: 'Point', coordinates: [30.1, -1.9] } } } });
    expect(hit?.get('code')).toBe('TEST');
    const miss = await Zone.findOne({ area: { $geoIntersects: { $geometry: { type: 'Point', coordinates: [31, -1.9] } } } });
    expect(miss).toBeNull();
  });
});
