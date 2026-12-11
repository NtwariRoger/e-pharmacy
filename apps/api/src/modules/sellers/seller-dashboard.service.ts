import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import { BatchStatus, OrderStatus, PrescriptionStatus, ProductStatus } from '@ropharma/shared';
import { AuthUser } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { InventoryBatch } from '../../database/schemas/inventory-batch.schema';
import { Product } from '../../database/schemas/product.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';
import { SellerContextService } from './seller-context.service';

/** Sales that count as revenue (paid / cash orders not cancelled or refunded). */
export const REVENUE_STATUSES = [
  OrderStatus.PAID,
  OrderStatus.RX_VERIFIED,
  OrderStatus.PROCESSING,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.SHIPPED,
  OrderStatus.DELIVERED,
  OrderStatus.COMPLETED,
  OrderStatus.PARTIALLY_REFUNDED,
  OrderStatus.DISPUTED,
];

export const DATE_FORMATS = { day: '%Y-%m-%d', week: '%G-W%V', month: '%Y-%m' } as const;

@Injectable()
export class SellerDashboardService {
  constructor(
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.InventoryBatch) private readonly batches: Model<InventoryBatch>,
    private readonly sellerCtx: SellerContextService,
    private readonly wallet: WalletService,
    private readonly settings: SettingsService,
  ) {}

  async summary(user: AuthUser) {
    const store = await this.sellerCtx.requireSeller(user);
    const sid = store._id;
    const now = Date.now();
    const since = (days: number) => new Date(now - days * 86_400_000);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const revenue = async (from: Date) => {
      const [r] = await this.subOrders.aggregate<{ gross: number; net: number; orders: number }>([
        { $match: { sellerId: sid, createdAt: { $gte: from }, status: { $in: REVENUE_STATUSES } } },
        { $group: { _id: null, gross: { $sum: { $subtract: ['$total', { $ifNull: ['$refundedAmount', 0] }] } }, net: { $sum: '$sellerNet' }, orders: { $sum: 1 } } },
      ]);
      return r ?? { gross: 0, net: 0, orders: 0 };
    };

    const nearDays = await this.settings.get('inventory.near_expiry_alert_days');
    const [today, last7, last30, byStatus, pendingRx, lowStock, nearExpiry, wallets, top] = await Promise.all([
      revenue(startOfDay),
      revenue(since(7)),
      revenue(since(30)),
      this.subOrders.aggregate<{ _id: string; n: number }>([
        { $match: { sellerId: sid, status: { $in: [OrderStatus.PLACED, OrderStatus.PAID, OrderStatus.AWAITING_RX, OrderStatus.RX_VERIFIED, OrderStatus.PROCESSING, OrderStatus.READY_FOR_PICKUP, OrderStatus.SHIPPED, OrderStatus.DISPUTED] } } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
      ]),
      this.subOrders.countDocuments({ sellerId: sid, requiresPrescription: true, rxStatus: PrescriptionStatus.PENDING, prescriptionId: { $exists: true }, status: { $ne: OrderStatus.CANCELLED } }),
      this.products.countDocuments({ sellerId: sid, status: ProductStatus.ACTIVE, $expr: { $lte: ['$stock.available', { $ifNull: ['$stock.lowStockThreshold', 10] }] } }),
      this.batches.countDocuments({ sellerId: sid, status: BatchStatus.ACTIVE, quantity: { $gt: 0 }, expiryDate: { $lte: new Date(now + nearDays * 86_400_000) } }),
      this.wallet.findSellerWallets(sid),
      this.topProducts(sid, since(30), 5),
    ]);

    const statusCounts = Object.fromEntries(byStatus.map((s) => [s._id, s.n]));
    return {
      store: { _id: sid, businessName: store.businessName, status: store.status },
      revenue: { today, last7Days: last7, last30Days: last30 },
      actionRequired: {
        toAccept: (statusCounts[OrderStatus.PAID] ?? 0) + (statusCounts[OrderStatus.RX_VERIFIED] ?? 0) + (statusCounts[OrderStatus.PLACED] ?? 0),
        prescriptionsToReview: pendingRx,
        toPrepare: statusCounts[OrderStatus.PROCESSING] ?? 0,
        readyForHandover: statusCounts[OrderStatus.READY_FOR_PICKUP] ?? 0,
        disputes: statusCounts[OrderStatus.DISPUTED] ?? 0,
      },
      ordersByStatus: statusCounts,
      inventory: { lowStockProducts: lowStock, batchesNearExpiry: nearExpiry, nearExpiryDays: nearDays },
      wallets,
      topProducts: top,
    };
  }

  private topProducts(sellerId: Types.ObjectId, from: Date, limit: number) {
    return this.subOrders.aggregate([
      { $match: { sellerId, createdAt: { $gte: from }, status: { $in: REVENUE_STATUSES } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.productId', name: { $first: '$items.name' }, units: { $sum: '$items.quantity' }, revenue: { $sum: '$items.lineTotal' } } },
      { $sort: { revenue: -1 } },
      { $limit: limit },
    ]);
  }

  async salesReport(user: AuthUser, q: { from?: Date; to?: Date; groupBy: 'day' | 'week' | 'month' }) {
    const store = await this.sellerCtx.requireSeller(user);
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
    const pipeline: PipelineStage[] = [
      { $match: { sellerId: store._id, createdAt: { $gte: from, $lte: to }, status: { $in: REVENUE_STATUSES } } },
      {
        $group: {
          _id: { $dateToString: { format: DATE_FORMATS[q.groupBy], date: '$createdAt', timezone: 'Africa/Kigali' } },
          orders: { $sum: 1 },
          gross: { $sum: '$total' },
          refunded: { $sum: { $ifNull: ['$refundedAmount', 0] } },
          commission: { $sum: '$commission' },
          net: { $sum: '$sellerNet' },
          deliveryFees: { $sum: '$deliveryFee' },
        },
      },
      { $sort: { _id: 1 } },
    ];
    const series = await this.subOrders.aggregate(pipeline);
    const top = await this.topProducts(store._id, from, 10);
    return { from, to, groupBy: q.groupBy, series, topProducts: top };
  }

  async walletStatement(user: AuthUser, q: { limit: number; cursor?: string }) {
    const store = await this.sellerCtx.requireSeller(user);
    const w = await this.wallet.sellerWallet(store._id, 'RWF');
    const entries = await this.wallet.statement(w._id, q);
    return { wallet: w, ...entries };
  }
}
