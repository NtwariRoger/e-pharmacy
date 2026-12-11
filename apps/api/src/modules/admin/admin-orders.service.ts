import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { OrderStatus } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Delivery } from '../../database/schemas/delivery.schema';
import { Order } from '../../database/schemas/order.schema';
import { Payment } from '../../database/schemas/payment.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { Transaction } from '../../database/schemas/transaction.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { OrdersService } from '../checkout/orders.service';
import { NotificationService } from '../notifications/notification.service';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { RefundsService } from '../payments/refunds.service';
import { SettlementService } from '../payments/settlement.service';

/** Customers can open a dispute up to this many days after delivery. */
const DISPUTE_WINDOW_DAYS = 7;

@Injectable()
export class AdminOrdersService {
  constructor(
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Payment) private readonly payments: Model<Payment>,
    @InjectModel(ModelName.Transaction) private readonly transactions: Model<Transaction>,
    @InjectModel(ModelName.Delivery) private readonly deliveries: Model<Delivery>,
    private readonly ordersSvc: OrdersService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly refunds: RefundsService,
    private readonly settlement: SettlementService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  async list(q: {
    status?: string;
    paymentStatus?: string;
    provider?: string;
    userId?: string;
    sellerId?: string;
    q?: string;
    from?: Date;
    to?: Date;
    limit: number;
    cursor?: string;
  }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    if (q.paymentStatus) filter.paymentStatus = q.paymentStatus;
    if (q.provider) filter.paymentProvider = q.provider;
    if (q.userId) filter.userId = new Types.ObjectId(q.userId);
    if (q.q) filter.orderNumber = q.q.toUpperCase();
    if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}), ...((filter.createdAt as object) ?? {}) };
    if (q.sellerId) {
      const ids = await this.subOrders.find({ sellerId: new Types.ObjectId(q.sellerId) }).select('orderId').sort({ createdAt: -1 }).limit(2000).lean();
      filter._id = { $in: ids.map((i) => i.orderId) };
    }
    const rows = await this.orders
      .find(filter)
      .select('orderNumber userId status paymentStatus paymentProvider grandTotal refundedAmount currency fulfillmentType requiresPrescription createdAt')
      .populate('userId', 'firstName lastName email phone')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows as any, q.limit);
  }

  async get(id: string) {
    const order = await this.orders.findById(id).populate('userId', 'firstName lastName email phone').lean();
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const [subOrders, payments, transactions, deliveries] = await Promise.all([
      this.subOrders.find({ orderId: order._id }).populate('sellerId', 'businessName slug').lean(),
      this.payments.find({ orderId: order._id }).sort({ createdAt: 1 }).lean(),
      this.transactions.find({ orderId: order._id }).sort({ createdAt: 1 }).lean(),
      this.deliveries.find({ orderId: order._id }).select('-handoverCodeHash').populate('riderId', 'firstName lastName phone').lean(),
    ]);
    return { ...order, subOrders, payments, transactions, deliveries };
  }

  /** Staff cancellation (anything not shipped yet); paid orders are refunded. */
  async cancel(user: AuthUser, id: string, reason: string, meta: RequestMeta) {
    await this.ordersSvc.cancel(new Types.ObjectId(id), reason, user.id, { allowPaid: true, staff: true });
    await this.audit.log({ action: 'admin.order.cancel', actorId: user.id, actorRole: user.role, entityType: 'order', entityId: id, metadata: { reason }, meta });
    return this.get(id);
  }

  // ---------------------------------------------------------------- disputes

  async openDispute(userId: string, orderId: string, subOrderId: string, reason: string, meta: RequestMeta) {
    const sub = await this.subOrders.findOne({ _id: subOrderId, orderId, userId: new Types.ObjectId(userId) }).lean();
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    if (!sub.deliveredAt || Date.now() - sub.deliveredAt.getTime() > DISPUTE_WINDOW_DAYS * 86_400_000) {
      throw new UnprocessableEntityException({ code: 'DISPUTE_WINDOW_CLOSED', message: `Disputes can be opened within ${DISPUTE_WINDOW_DAYS} days of delivery` });
    }
    await this.tx.run(async (session) => {
      await this.lifecycle.transition(sub._id, OrderStatus.DISPUTED, {
        by: userId,
        note: reason,
        set: { dispute: { status: 'open', reason, openedBy: new Types.ObjectId(userId), openedAt: new Date() } },
      }, session);
      await this.audit.log({ action: 'order.dispute.open', actorId: userId, entityType: 'sub_order', entityId: sub._id, metadata: { reason }, meta }, session);
    });
    await this.notify.notifySeller(sub.sellerId, 'order.status', { orderId: sub.orderId, subOrderNumber: sub.subOrderNumber, statusLabel: 'disputed by the customer' });
    return { ok: true };
  }

  async listDisputes(q: { limit: number; cursor?: string }) {
    const rows = await this.subOrders
      .find({ 'dispute.status': 'open', ...cursorFilter(q.cursor) })
      .select('subOrderNumber orderId sellerId userId total currency dispute status escrowStatus createdAt')
      .populate('sellerId', 'businessName')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows as any, q.limit);
  }

  async resolveDispute(user: AuthUser, subOrderId: string, input: { resolution: 'refund_customer' | 'release_to_seller'; amount?: number; note: string }, meta: RequestMeta) {
    const sub = await this.subOrders.findOne({ _id: subOrderId, 'dispute.status': 'open' }).lean();
    if (!sub) throw new ConflictException({ code: 'NO_OPEN_DISPUTE', message: 'No open dispute on this order' });
    await this.subOrders.updateOne(
      { _id: sub._id },
      { $set: { 'dispute.status': 'resolved', 'dispute.resolution': input.resolution, 'dispute.resolvedBy': new Types.ObjectId(user.id), 'dispute.resolvedAt': new Date(), 'dispute.note': input.note } },
    );
    if (input.resolution === 'refund_customer') {
      await this.refunds.refund({ orderId: sub.orderId, subOrderId: sub._id, amount: input.amount, reason: `Dispute: ${input.note}`, by: user.id, meta });
    } else {
      await this.tx.run((session) => this.lifecycle.transition(sub._id, OrderStatus.COMPLETED, { by: user.id, note: `Dispute resolved for seller: ${input.note}` }, session));
      if (sub.escrowStatus === 'held') await this.settlement.releaseOne(sub._id, user.id);
    }
    await this.audit.log({ action: 'order.dispute.resolve', actorId: user.id, actorRole: user.role, entityType: 'sub_order', entityId: sub._id, metadata: input, meta });
    await this.notify.notify(sub.userId, 'order.status', { orderId: sub.orderId, subOrderNumber: sub.subOrderNumber, statusLabel: input.resolution === 'refund_customer' ? 'dispute resolved with a refund' : 'dispute closed' });
    return this.get(sub.orderId.toString());
  }
}
