import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import { OrderStatus, PaymentStatus, PayoutStatus, ProductStatus, SellerStatus, TransactionType } from '@ropharma/shared';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { Payment } from '../../database/schemas/payment.schema';
import { Payout } from '../../database/schemas/payout.schema';
import { Prescription } from '../../database/schemas/prescription.schema';
import { Product } from '../../database/schemas/product.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { Transaction } from '../../database/schemas/transaction.schema';
import { User } from '../../database/schemas/user.schema';
import { Wallet } from '../../database/schemas/wallet.schema';
import { DATE_FORMATS, REVENUE_STATUSES } from '../sellers/seller-dashboard.service';

type Range = { from?: Date; to?: Date; groupBy: 'day' | 'week' | 'month'; sellerId?: string };

const TZ = 'Africa/Kigali';

/**
 * Admin dashboards and reports. Everything is a MongoDB aggregation over indexed fields
 * (createdAt + status); for very large volumes, point these at an analytics replica
 * (readPreference secondary) or pre-aggregate nightly.
 */
@Injectable()
export class ReportsService {
  constructor(
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.Payment) private readonly paymentModel: Model<Payment>,
    @InjectModel(ModelName.Payout) private readonly payouts: Model<Payout>,
    @InjectModel(ModelName.Prescription) private readonly prescriptions: Model<Prescription>,
    @InjectModel(ModelName.Transaction) private readonly transactions: Model<Transaction>,
    @InjectModel(ModelName.Wallet) private readonly wallets: Model<Wallet>,
  ) {}

  private range(q: Range) {
    const to = q.to ?? new Date();
    const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
    return { from, to };
  }

  /** Headline KPIs for the admin home page. */
  async overview() {
    const now = Date.now();
    const d1 = new Date(now - 86_400_000);
    const d30 = new Date(now - 30 * 86_400_000);
    const gmv = async (from: Date) => {
      const [r] = await this.subOrders.aggregate<{ gmv: number; commission: number; orders: number }>([
        { $match: { createdAt: { $gte: from }, status: { $in: REVENUE_STATUSES } } },
        { $group: { _id: null, gmv: { $sum: { $subtract: ['$total', { $ifNull: ['$refundedAmount', 0] }] } }, commission: { $sum: '$commission' }, orders: { $sum: 1 } } },
      ]);
      return r ?? { gmv: 0, commission: 0, orders: 0 };
    };
    const [today, month, newUsers, activeSellers, pendingSellers, pendingProducts, pendingPayouts, failedPayments, pendingRx, disputes, platformWallets, ordersByStatus] =
      await Promise.all([
        gmv(d1),
        gmv(d30),
        this.users.countDocuments({ createdAt: { $gte: d30 } }),
        this.sellers.countDocuments({ status: SellerStatus.APPROVED }),
        this.sellers.countDocuments({ status: SellerStatus.PENDING_REVIEW }),
        this.products.countDocuments({ status: ProductStatus.PENDING_REVIEW }),
        this.payouts.aggregate([{ $match: { status: { $in: [PayoutStatus.REQUESTED, PayoutStatus.APPROVED, PayoutStatus.PROCESSING] } } }, { $group: { _id: '$status', n: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
        this.paymentModel.countDocuments({ status: PaymentStatus.FAILED, createdAt: { $gte: d1 } }),
        this.subOrders.countDocuments({ requiresPrescription: true, rxStatus: 'pending', prescriptionId: { $exists: true }, status: OrderStatus.AWAITING_RX }),
        this.subOrders.countDocuments({ 'dispute.status': 'open' }),
        this.wallets.find({ ownerType: 'platform' }).lean(),
        this.orders.aggregate([{ $match: { createdAt: { $gte: d30 } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
      ]);
    return {
      last24h: { ...today, averageOrderValue: today.orders ? Math.round(today.gmv / today.orders) : 0 },
      last30d: { ...month, averageOrderValue: month.orders ? Math.round(month.gmv / month.orders) : 0, newUsers },
      sellers: { active: activeSellers, pendingApproval: pendingSellers },
      queues: { productsToModerate: pendingProducts, prescriptionsWaiting: pendingRx, openDisputes: disputes, failedPayments24h: failedPayments, payouts: pendingPayouts },
      platformWallets,
      ordersByStatus30d: Object.fromEntries(ordersByStatus.map((o) => [o._id, o.n])),
    };
  }

  /** GMV, commission, refunds and orders over time (seller sub-orders, so per-seller filtering works). */
  async sales(q: Range) {
    const { from, to } = this.range(q);
    const match: Record<string, unknown> = { createdAt: { $gte: from, $lte: to }, status: { $in: REVENUE_STATUSES } };
    if (q.sellerId) match.sellerId = new Types.ObjectId(q.sellerId);
    const pipeline: PipelineStage[] = [
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: DATE_FORMATS[q.groupBy], date: '$createdAt', timezone: TZ } },
          orders: { $sum: 1 },
          gmv: { $sum: '$total' },
          refunded: { $sum: { $ifNull: ['$refundedAmount', 0] } },
          commission: { $sum: '$commission' },
          sellerNet: { $sum: '$sellerNet' },
          deliveryFees: { $sum: '$deliveryFee' },
          tax: { $sum: '$tax' },
        },
      },
      { $sort: { _id: 1 } },
    ];
    return { from, to, groupBy: q.groupBy, rows: await this.subOrders.aggregate(pipeline) };
  }

  async topSellers(q: Range, limit = 20) {
    const { from, to } = this.range(q);
    const rows = await this.subOrders.aggregate([
      { $match: { createdAt: { $gte: from, $lte: to }, status: { $in: REVENUE_STATUSES } } },
      { $group: { _id: '$sellerId', orders: { $sum: 1 }, gmv: { $sum: '$total' }, commission: { $sum: '$commission' } } },
      { $sort: { gmv: -1 } },
      { $limit: limit },
      { $lookup: { from: 'sellers', localField: '_id', foreignField: '_id', as: 'seller', pipeline: [{ $project: { businessName: 1, slug: 1 } }] } },
      { $unwind: '$seller' },
    ]);
    return { from, to, rows };
  }

  async topProducts(q: Range, limit = 20) {
    const { from, to } = this.range(q);
    const match: Record<string, unknown> = { createdAt: { $gte: from, $lte: to }, status: { $in: REVENUE_STATUSES } };
    if (q.sellerId) match.sellerId = new Types.ObjectId(q.sellerId);
    const rows = await this.subOrders.aggregate([
      { $match: match },
      { $unwind: '$items' },
      { $group: { _id: '$items.productId', name: { $first: '$items.name' }, isRx: { $first: '$items.isRx' }, units: { $sum: '$items.quantity' }, revenue: { $sum: '$items.lineTotal' } } },
      { $sort: { revenue: -1 } },
      { $limit: limit },
    ]);
    return { from, to, rows };
  }

  /** Payment success rate and volume by provider (spot failing gateways quickly). */
  async payments(q: Range) {
    const { from, to } = this.range(q);
    const rows = await this.paymentModel.aggregate([
      { $match: { createdAt: { $gte: from, $lte: to } } },
      { $group: { _id: { provider: '$provider', status: '$status' }, n: { $sum: 1 }, amount: { $sum: '$amount' } } },
      { $group: { _id: '$_id.provider', byStatus: { $push: { status: '$_id.status', n: '$n', amount: '$amount' } }, total: { $sum: '$n' } } },
      { $sort: { total: -1 } },
    ]);
    return {
      from,
      to,
      rows: rows.map((r) => {
        const ok = r.byStatus.find((s: { status: string }) => s.status === PaymentStatus.SUCCESSFUL)?.n ?? 0;
        return { provider: r._id, attempts: r.total, successRate: r.total ? Math.round((ok / r.total) * 1000) / 10 : 0, byStatus: r.byStatus };
      }),
    };
  }

  /** Tax report: VAT included in sales, by period (prices are VAT-inclusive). */
  async tax(q: Range) {
    const { from, to } = this.range(q);
    const rows = await this.subOrders.aggregate([
      { $match: { createdAt: { $gte: from, $lte: to }, status: { $in: [...REVENUE_STATUSES, OrderStatus.REFUNDED] } } },
      {
        $group: {
          _id: { $dateToString: { format: DATE_FORMATS[q.groupBy], date: '$createdAt', timezone: TZ } },
          taxableSales: { $sum: '$subtotal' },
          vatIncluded: { $sum: '$tax' },
          refunds: { $sum: { $ifNull: ['$refundedAmount', 0] } },
          commission: { $sum: '$commission' },
        },
      },
      { $sort: { _id: 1 } },
    ]);
    return { from, to, groupBy: q.groupBy, rows };
  }

  /** Finance reconciliation: gateway transactions by type/status in a period. */
  async reconciliation(q: Range) {
    const { from, to } = this.range(q);
    const rows = await this.transactions.aggregate([
      { $match: { createdAt: { $gte: from, $lte: to } } },
      { $group: { _id: { provider: '$provider', type: '$type', status: '$status', reconciliation: '$reconciliation.status' }, n: { $sum: 1 }, amount: { $sum: '$amount' } } },
      { $sort: { '_id.provider': 1, '_id.type': 1 } },
    ]);
    const refundsOutstanding = await this.transactions.countDocuments({ type: TransactionType.REFUND, status: { $ne: PaymentStatus.SUCCESSFUL } });
    return { from, to, rows, refundsOutstanding };
  }

  async compliance(q: Range) {
    const { from, to } = this.range(q);
    const [rxDecisions, licenceExpiring] = await Promise.all([
      this.prescriptions.aggregate([
        { $unwind: '$reviews' },
        { $match: { 'reviews.at': { $gte: from, $lte: to } } },
        { $group: { _id: '$reviews.decision', n: { $sum: 1 } } },
      ]),
      this.sellers
        .find({ status: SellerStatus.APPROVED, 'license.expiresAt': { $lte: new Date(Date.now() + 60 * 86_400_000) } })
        .select('businessName license.number license.expiresAt')
        .lean(),
    ]);
    return { from, to, prescriptionDecisions: Object.fromEntries(rxDecisions.map((r) => [r._id, r.n])), licenceExpiringWithin60Days: licenceExpiring };
  }
}

/** Flatten report rows into CSV (RFC 4180 quoting; formula-injection safe for spreadsheets). */
export function toCsv(rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return '';
  const flat = rows.map((r) => flatten(r));
  const headers = [...new Set(flat.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...flat.map((r) => headers.map((h) => cell(r[h])).join(','))].join('\r\n');
}

function flatten(o: Record<string, unknown>, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && !(v instanceof Types.ObjectId)) Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return out;
}
