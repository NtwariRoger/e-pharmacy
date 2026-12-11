import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { BatchCreateInput, BatchStatus } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { InventoryBatch } from '../../database/schemas/inventory-batch.schema';
import { Product } from '../../database/schemas/product.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { SellerContextService } from '../sellers/seller-context.service';
import { SettingsService } from '../settings/settings.service';

export interface BatchAllocation {
  batchId: Types.ObjectId;
  batchNumber: string;
  expiryDate: Date;
  quantity: number;
}

const DAY = 86_400_000;

/**
 * Stock lives in inventoryBatches (one row per lot, with its own expiry). Rules (spec §5):
 *  - A batch is SELLABLE when status=active and it expires more than
 *    `inventory.min_days_to_expiry` days from now. Expired / soon-expiring stock is never sold.
 *  - Orders draw stock First-Expiry-First-Out (FEFO).
 *  - Reservation happens at checkout (reserved += n); payment commits it (quantity -= n,
 *    reserved -= n); cancellation releases it (reserved -= n).
 *  - Every change re-derives products.stock.available inside the same transaction, so the
 *    catalog never shows stock that isn't really there.
 */
@Injectable()
export class InventoryService {
  constructor(
    @InjectModel(ModelName.InventoryBatch) private readonly batches: Model<InventoryBatch>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    private readonly tx: TransactionService,
    private readonly settings: SettingsService,
    private readonly sellerCtx: SellerContextService,
    private readonly audit: AuditService,
  ) {}

  async sellableCutoff(): Promise<Date> {
    const minDays = await this.settings.get('inventory.min_days_to_expiry');
    return new Date(Date.now() + minDays * DAY);
  }

  // ================================================================ core stock operations

  /** Recompute the denormalised product.stock from its sellable batches. */
  async recomputeProductStock(productId: Types.ObjectId | string, session?: ClientSession): Promise<void> {
    const pid = new Types.ObjectId(productId.toString());
    const cutoff = await this.sellableCutoff();
    const [agg] = await this.batches
      .aggregate<{ available: number; nextExpiry: Date }>([
        { $match: { productId: pid, status: BatchStatus.ACTIVE, expiryDate: { $gt: cutoff } } },
        {
          $group: {
            _id: null,
            available: { $sum: { $subtract: ['$quantity', '$reserved'] } },
            nextExpiry: { $min: '$expiryDate' },
          },
        },
      ])
      .session(session ?? null);
    await this.products.updateOne(
      { _id: pid },
      { $set: { 'stock.available': Math.max(0, agg?.available ?? 0), 'stock.nextExpiry': agg?.nextExpiry ?? null } },
      { session },
    );
  }

  /**
   * Reserve `quantity` units FEFO. MUST run inside a transaction: if any product of the order
   * can't be fully reserved, the whole checkout rolls back.
   *
   * Each batch update is conditional on (quantity - reserved >= take), evaluated atomically by
   * the server, so concurrent checkouts can never oversell. Concurrent writers to the same batch
   * get a WriteConflict, and TransactionService retries the whole checkout.
   */
  async reserve(productId: Types.ObjectId, quantity: number, session: ClientSession): Promise<BatchAllocation[]> {
    const cutoff = await this.sellableCutoff();
    const candidates = await this.batches
      .find({ productId, status: BatchStatus.ACTIVE, expiryDate: { $gt: cutoff } })
      .sort({ expiryDate: 1, _id: 1 })
      .select('batchNumber expiryDate quantity reserved')
      .session(session)
      .lean();

    const allocations: BatchAllocation[] = [];
    let remaining = quantity;
    for (const b of candidates) {
      if (remaining === 0) break;
      const free = b.quantity - (b.reserved ?? 0);
      if (free <= 0) continue;
      const take = Math.min(free, remaining);
      const res = await this.batches.updateOne(
        {
          _id: b._id,
          status: BatchStatus.ACTIVE,
          $expr: { $gte: [{ $subtract: ['$quantity', '$reserved'] }, take] },
        },
        { $inc: { reserved: take } },
        { session },
      );
      if (res.modifiedCount !== 1) continue; // changed under us; try the next batch
      allocations.push({ batchId: b._id, batchNumber: b.batchNumber, expiryDate: b.expiryDate, quantity: take });
      remaining -= take;
    }

    if (remaining > 0) {
      throw new ConflictException({
        code: 'INSUFFICIENT_STOCK',
        message: 'Not enough stock for one of the items in your cart',
        productId: productId.toString(),
        requested: quantity,
        available: quantity - remaining,
      });
    }
    await this.recomputeProductStock(productId, session);
    return allocations;
  }

  /** Undo a reservation (order cancelled / payment timed out). */
  async release(productId: Types.ObjectId, allocations: BatchAllocation[], session: ClientSession): Promise<void> {
    for (const a of allocations) {
      await this.batches.updateOne(
        { _id: a.batchId, reserved: { $gte: a.quantity } },
        { $inc: { reserved: -a.quantity } },
        { session },
      );
    }
    await this.recomputeProductStock(productId, session);
  }

  /** Turn a reservation into a sale (payment confirmed, Phase 3). */
  async commit(productId: Types.ObjectId, allocations: BatchAllocation[], session: ClientSession): Promise<void> {
    for (const a of allocations) {
      const res = await this.batches.updateOne(
        { _id: a.batchId, reserved: { $gte: a.quantity }, quantity: { $gte: a.quantity } },
        { $inc: { reserved: -a.quantity, quantity: -a.quantity } },
        { session },
      );
      if (res.modifiedCount !== 1) {
        throw new ConflictException({ code: 'RESERVATION_MISSING', message: `Reservation not found for batch ${a.batchNumber}` });
      }
    }
    await this.batches.updateMany(
      { _id: { $in: allocations.map((a) => a.batchId) }, quantity: 0, status: BatchStatus.ACTIVE },
      { $set: { status: BatchStatus.DEPLETED } },
      { session },
    );
    await this.recomputeProductStock(productId, session);
  }

  /**
   * Put committed units back on the shelf (paid order cancelled or rejected BEFORE it left the
   * pharmacy). Depleted batches come back to life; expired/recalled batches stay as they are.
   * Goods that were shipped are never restocked automatically: returns are inspected first.
   */
  async restock(productId: Types.ObjectId, allocations: BatchAllocation[], session: ClientSession): Promise<void> {
    for (const a of allocations) {
      await this.batches.updateOne({ _id: a.batchId }, { $inc: { quantity: a.quantity } }, { session });
      await this.batches.updateOne(
        { _id: a.batchId, status: BatchStatus.DEPLETED, quantity: { $gt: 0 } },
        { $set: { status: BatchStatus.ACTIVE } },
        { session },
      );
    }
    await this.recomputeProductStock(productId, session);
  }

  // ================================================================ seller batch management

  private async ownedProduct(user: AuthUser, productId: string) {
    const seller = await this.sellerCtx.requireApprovedSeller(user);
    const product = await this.products.findOne({ _id: productId, sellerId: seller._id }).select('_id name sellerId').lean();
    if (!product) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found' });
    return { seller, product };
  }

  private async ownedBatch(user: AuthUser, batchId: string) {
    const seller = await this.sellerCtx.requireApprovedSeller(user);
    const batch = await this.batches.findOne({ _id: batchId, sellerId: seller._id });
    if (!batch) throw new NotFoundException({ code: 'BATCH_NOT_FOUND', message: 'Batch not found' });
    return { seller, batch };
  }

  async listBatches(user: AuthUser, productId: string) {
    const { product } = await this.ownedProduct(user, productId);
    return this.batches.find({ productId: product._id }).sort({ status: 1, expiryDate: 1 }).lean();
  }

  async addBatch(user: AuthUser, productId: string, input: BatchCreateInput, meta: RequestMeta) {
    const { seller, product } = await this.ownedProduct(user, productId);
    const minDays = await this.settings.get('inventory.min_days_to_expiry');
    const batch = await this.tx.run(async (session) => {
      const [created] = await this.batches.create(
        [{ ...input, productId: product._id, sellerId: seller._id, reserved: 0, status: BatchStatus.ACTIVE }],
        { session },
      );
      await this.recomputeProductStock(product._id, session);
      return created;
    });
    await this.audit.log({
      action: 'inventory.batch.create',
      actorId: user.id,
      actorRole: user.role,
      entityType: 'inventoryBatch',
      entityId: batch._id,
      metadata: { productId, batchNumber: input.batchNumber, quantity: input.quantity },
      meta,
    });
    const sellableFrom = new Date(Date.now() + minDays * DAY);
    return {
      ...batch.toObject(),
      // Tell the seller up front if this stock won't be sold.
      sellable: batch.expiryDate > sellableFrom,
      ...(batch.expiryDate <= sellableFrom
        ? { warning: `Expires within ${minDays} days: this batch will not be offered for sale` }
        : {}),
    };
  }

  /** Stock count correction (damage, loss, found stock). Never below what is already reserved. */
  async adjustBatch(user: AuthUser, batchId: string, delta: number, reason: string, meta: RequestMeta) {
    const { batch } = await this.ownedBatch(user, batchId);
    const updated = await this.tx.run(async (session) => {
      const filter: Record<string, unknown> = { _id: batch._id };
      if (delta < 0) filter.$expr = { $gte: [{ $subtract: ['$quantity', '$reserved'] }, -delta] };
      const doc = await this.batches.findOneAndUpdate(filter, { $inc: { quantity: delta } }, { new: true, session });
      if (!doc) {
        throw new BadRequestException({ code: 'ADJUSTMENT_BELOW_RESERVED', message: 'Cannot remove stock that is reserved by open orders' });
      }
      await this.recomputeProductStock(batch.productId, session);
      await this.audit.log(
        {
          action: 'inventory.batch.adjust',
          actorId: user.id,
          actorRole: user.role,
          entityType: 'inventoryBatch',
          entityId: batch._id,
          changes: { quantity: { from: batch.quantity, to: doc.quantity } },
          metadata: { reason },
          meta,
        },
        session,
      );
      return doc;
    });
    return updated.toObject();
  }

  async setBatchStatus(user: AuthUser, batchId: string, status: string, reason: string, meta: RequestMeta) {
    const { batch } = await this.ownedBatch(user, batchId);
    if (batch.status === BatchStatus.EXPIRED || batch.status === BatchStatus.DEPLETED) {
      throw new BadRequestException({ code: 'BATCH_FINAL', message: `A ${batch.status} batch cannot be changed` });
    }
    const before = batch.status;
    await this.tx.run(async (session) => {
      await this.batches.updateOne({ _id: batch._id }, { $set: { status, statusReason: reason } }, { session });
      await this.recomputeProductStock(batch.productId, session);
      await this.audit.log(
        {
          action: 'inventory.batch.status',
          actorId: user.id,
          actorRole: user.role,
          entityType: 'inventoryBatch',
          entityId: batch._id,
          changes: { status: { from: before, to: status } },
          metadata: { reason },
          meta,
        },
        session,
      );
    });
    return { ...batch.toObject(), status, statusReason: reason };
  }

  /** Low-stock products and near-expiry batches for the seller dashboard. */
  async alerts(user: AuthUser) {
    const seller = await this.sellerCtx.requireApprovedSeller(user);
    const alertDays = await this.settings.get('inventory.near_expiry_alert_days');
    const [lowStock, nearExpiry] = await Promise.all([
      this.products
        .find({
          sellerId: seller._id,
          status: { $in: ['active', 'pending_review'] },
          $expr: { $lte: ['$stock.available', '$stock.lowStockThreshold'] },
        })
        .select('name sku stock status')
        .sort({ 'stock.available': 1 })
        .limit(100)
        .lean(),
      this.batches
        .find({
          sellerId: seller._id,
          status: BatchStatus.ACTIVE,
          quantity: { $gt: 0 },
          expiryDate: { $lte: new Date(Date.now() + alertDays * DAY) },
        })
        .populate('productId', 'name sku')
        .sort({ expiryDate: 1 })
        .limit(200)
        .lean(),
    ]);
    return { lowStock, nearExpiry, nearExpiryWindowDays: alertDays };
  }

  /** Job: per-seller counts for the daily stock-alert digest (only sellers with something to report). */
  async alertDigest(): Promise<Array<{ sellerId: Types.ObjectId; lowStock: number; nearExpiry: number; days: number }>> {
    const days = await this.settings.get('inventory.near_expiry_alert_days');
    const [low, near] = await Promise.all([
      this.products.aggregate<{ _id: Types.ObjectId; n: number }>([
        { $match: { status: 'active', $expr: { $lte: ['$stock.available', { $ifNull: ['$stock.lowStockThreshold', 10] }] } } },
        { $group: { _id: '$sellerId', n: { $sum: 1 } } },
      ]),
      this.batches.aggregate<{ _id: Types.ObjectId; n: number }>([
        { $match: { status: BatchStatus.ACTIVE, quantity: { $gt: 0 }, expiryDate: { $lte: new Date(Date.now() + days * DAY) } } },
        { $group: { _id: '$sellerId', n: { $sum: 1 } } },
      ]),
    ]);
    const bySeller = new Map<string, { sellerId: Types.ObjectId; lowStock: number; nearExpiry: number; days: number }>();
    const row = (id: Types.ObjectId) => {
      let r = bySeller.get(id.toString());
      if (!r) bySeller.set(id.toString(), (r = { sellerId: id, lowStock: 0, nearExpiry: 0, days }));
      return r;
    };
    for (const l of low) row(l._id).lowStock = l.n;
    for (const n of near) row(n._id).nearExpiry = n.n;
    return [...bySeller.values()];
  }

  // ================================================================ background sweep

  /**
   * Hourly: mark expired batches, and refresh product stock for anything that crossed the
   * "minimum days to expiry" line (auto-hide expiring stock, spec §5).
   */
  async sweepExpiry(): Promise<{ expiredBatches: number; productsRefreshed: number }> {
    const now = new Date();
    const cutoff = await this.sellableCutoff();
    const expiredProductIds = await this.batches.distinct('productId', { status: BatchStatus.ACTIVE, expiryDate: { $lte: now } });
    const res = await this.batches.updateMany(
      { status: BatchStatus.ACTIVE, expiryDate: { $lte: now } },
      { $set: { status: BatchStatus.EXPIRED, statusReason: 'Expired (automatic)' } },
    );
    const crossing = await this.products.distinct('_id', { 'stock.nextExpiry': { $lte: cutoff } });
    const ids = new Map<string, Types.ObjectId>();
    for (const id of [...expiredProductIds, ...crossing] as Types.ObjectId[]) ids.set(id.toString(), id);
    for (const id of ids.values()) await this.recomputeProductStock(id);
    return { expiredBatches: res.modifiedCount, productsRefreshed: ids.size };
  }
}
