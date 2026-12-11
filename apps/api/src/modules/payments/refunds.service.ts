import { ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { CurrencyCode, formatMoney, OrderStatus, PaymentProvider, PaymentStatus, TransactionType } from '@ropharma/shared';
import { RequestMeta } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { Payment } from '../../database/schemas/payment.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { Transaction } from '../../database/schemas/transaction.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { allowedFrom, OrderLifecycleService } from '../orders/order-lifecycle.service';
import { QueueService } from '../queue/queue.service';
import { WalletService } from '../wallet/wallet.service';
import { sanitize } from './gateways/http';
import { GatewayRegistry } from './gateways/registry';
import { PaymentGateway } from './gateways/types';

export interface RefundRequest {
  orderId: string | Types.ObjectId;
  subOrderId?: string | Types.ObjectId;
  /** Minor units of the order currency; absent = everything still refundable. */
  amount?: number;
  reason: string;
  by?: string;
  meta?: RequestMeta;
}

/**
 * Refunds, in two steps:
 *   1. DB transaction: check the refundable amount, take the money back out of the seller and
 *      platform wallets (escrow or available), bump refunded amounts, create a pending refund
 *      transaction. Concurrent refunds can't exceed what was paid (conditional $expr update).
 *   2. Gateway call outside the transaction (network I/O never runs inside a DB transaction).
 *      A failed gateway refund leaves the transaction "failed" for finance to retry; the customer
 *      is still owed the money and the ledger already reflects it.
 * Cash-on-delivery refunds have no gateway: they stay "pending" until finance records the manual payment.
 */
@Injectable()
export class RefundsService implements OnModuleInit {
  private readonly logger = new Logger('Refunds');

  constructor(
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Payment) private readonly payments: Model<Payment>,
    @InjectModel(ModelName.Transaction) private readonly transactions: Model<Transaction>,
    private readonly wallet: WalletService,
    private readonly registry: GatewayRegistry,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
    private readonly queue: QueueService,
    private readonly lifecycle: OrderLifecycleService,
  ) {}

  async onModuleInit() {
    await this.queue.handle<{ paymentId: string }>('payments', 'refund-orphan', (d) => this.refundOrphanPayment(d.paymentId));
  }

  async refund(req: RefundRequest) {
    const orderId = new Types.ObjectId(String(req.orderId));
    const key = `refund:${randomUUID()}`;
    let providerInfo: { paymentId: Types.ObjectId; provider: string; simulated: boolean } | undefined;
    let total = 0;

    await this.tx.run(async (session) => {
      const order = await this.orders.findById(orderId).session(session);
      if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      const isCod = order.paymentProvider === PaymentProvider.COD;
      const payment = order.paymentId ? await this.payments.findById(order.paymentId).session(session) : null;
      if (!isCod && (!payment || ![PaymentStatus.SUCCESSFUL, PaymentStatus.PARTIALLY_REFUNDED].includes(payment.status as any))) {
        throw new ConflictException({ code: 'NOT_PAID', message: 'Nothing to refund: this order was not paid' });
      }

      const filter: Record<string, unknown> = { orderId, escrowStatus: { $in: ['held', 'released'] } };
      if (req.subOrderId) filter._id = new Types.ObjectId(String(req.subOrderId));
      const subs = await this.subOrders.find(filter).sort({ subOrderNumber: 1 }).session(session);
      const remaining = subs.map((s) => ({ s, left: s.total - (s.refundedAmount ?? 0) })).filter((x) => x.left > 0);
      const maxRefundable = remaining.reduce((n, x) => n + x.left, 0);
      if (!maxRefundable) throw new ConflictException({ code: 'NOTHING_TO_REFUND', message: 'Everything was already refunded' });
      total = req.amount ?? maxRefundable;
      if (total > maxRefundable) {
        throw new UnprocessableEntityException({ code: 'REFUND_TOO_LARGE', message: `At most ${maxRefundable} can be refunded`, maxRefundable });
      }

      let toAllocate = total;
      for (const { s, left } of remaining) {
        if (!toAllocate) break;
        const part = Math.min(left, toAllocate);
        toAllocate -= part;
        const split = await this.wallet.refundFromSubOrder(s, part, `${key}:${s._id}`, session, req.by);
        const fully = (s.refundedAmount ?? 0) + part >= s.total;
        const set: Record<string, unknown> = {};
        const inc: Record<string, number> = { refundedAmount: part };
        if (s.escrowStatus === 'held') {
          inc['escrow.seller'] = -split.seller;
          inc['escrow.platform'] = -split.platform;
          if (fully) set.escrowStatus = 'refunded';
        }
        await this.subOrders.updateOne({ _id: s._id }, { $inc: inc, ...(Object.keys(set).length ? { $set: set } : {}) }, { session });
        // Delivered goods refunded → the sub-order ends as (partially) refunded.
        const to = fully ? OrderStatus.REFUNDED : OrderStatus.PARTIALLY_REFUNDED;
        if (allowedFrom(to).includes(s.status as any)) {
          await this.subOrders.updateOne(
            { _id: s._id },
            { $set: { status: to }, $push: { statusHistory: { status: to, at: new Date(), by: req.by ? new Types.ObjectId(req.by) : undefined, note: req.reason } } },
            { session },
          );
        }
      }

      const orderRefunded = (order.refundedAmount ?? 0) + total;
      const fullyRefunded = orderRefunded >= order.grandTotal;
      await this.orders.updateOne(
        { _id: orderId },
        { $inc: { refundedAmount: total }, $set: { paymentStatus: fullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIALLY_REFUNDED } },
        { session },
      );

      await this.lifecycle.syncOrder(orderId, session);

      if (payment) {
        const ok = await this.payments.updateOne(
          { _id: payment._id, $expr: { $lte: [{ $add: [{ $ifNull: ['$refundedAmount', 0] }, total] }, '$amount'] } },
          { $inc: { refundedAmount: total }, $set: { status: fullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIALLY_REFUNDED } },
          { session },
        );
        if (ok.modifiedCount !== 1) throw new ConflictException({ code: 'REFUND_TOO_LARGE', message: 'Refund exceeds the amount paid' });
      }

      await this.transactions.create(
        [
          {
            type: TransactionType.REFUND,
            provider: isCod ? PaymentProvider.COD : payment!.provider,
            direction: 'out',
            amount: total,
            currency: order.currency,
            status: PaymentStatus.PENDING,
            paymentId: payment?._id,
            orderId,
            idempotencyKey: key,
            providerData: { reason: req.reason, subOrderId: req.subOrderId?.toString(), manual: isCod },
          },
        ],
        { session },
      );
      await this.audit.log(
        { action: 'refund.create', actorId: req.by, entityType: 'order', entityId: orderId, metadata: { amount: total, subOrderId: req.subOrderId?.toString(), reason: req.reason, key }, meta: req.meta },
        session,
      );
      if (payment && !isCod) providerInfo = { paymentId: payment._id, provider: payment.provider, simulated: !!(payment.providerData as any)?.simulated };
    });

    if (providerInfo) await this.sendToGateway(key);
    const order = await this.orders.findById(orderId).select('userId orderNumber currency').lean();
    if (order) {
      await this.notify.notify(order.userId, 'order.refunded', {
        orderId,
        orderNumber: order.orderNumber,
        amount: formatMoney(total, order.currency as CurrencyCode),
      });
    }
    return this.transactions.findOne({ idempotencyKey: key }).lean();
  }

  private async gatewayFor(provider: string, simulated: boolean): Promise<PaymentGateway | undefined> {
    if (simulated) return this.registry.simulator(provider as PaymentProvider);
    return this.registry.realGateway(provider as PaymentProvider);
  }

  /** Send (or re-send) a refund transaction to the provider. Safe to retry: same idempotency key. */
  async sendToGateway(key: string) {
    const t = await this.transactions.findOne({ idempotencyKey: key, type: TransactionType.REFUND });
    if (!t || t.status === PaymentStatus.SUCCESSFUL) return t;
    const payment = await this.payments.findById(t.paymentId).lean();
    if (!payment) return t;
    const pdata = (payment.providerData ?? {}) as Record<string, any>;
    const gw = await this.gatewayFor(payment.provider, !!pdata.simulated);
    if (!gw) return t;
    // Refund in the currency the customer was charged in (PayPal: USD).
    const charge = pdata.charge ?? { amount: payment.amount, currency: payment.currency };
    const amount = charge.currency === payment.currency ? t.amount : Math.round((t.amount * charge.amount) / payment.amount);
    try {
      const r = await gw.refund({
        idempotencyKey: key.replace('refund:', ''),
        providerReference: payment.providerReference ?? '',
        amount,
        currency: charge.currency,
        phone: payment.payer?.phone ?? undefined,
        reason: String((t.providerData as any)?.reason ?? 'Refund'),
        providerData: pdata,
      });
      t.status = r.status === 'successful' ? PaymentStatus.SUCCESSFUL : r.status === 'failed' ? PaymentStatus.FAILED : PaymentStatus.PROCESSING;
      if (r.providerReference) t.providerReference = r.providerReference;
      t.providerData = { ...((t.providerData as object) ?? {}), gateway: sanitize(r.providerData ?? {}), chargedAmount: amount, chargedCurrency: charge.currency };
    } catch (err) {
      this.logger.error(`Gateway refund ${key} failed: ${(err as Error).message}`);
      t.status = PaymentStatus.FAILED;
      t.providerData = { ...((t.providerData as object) ?? {}), error: (err as Error).message.slice(0, 500) };
    }
    await t.save();
    if (t.status === PaymentStatus.FAILED) {
      await this.audit.log({ action: 'refund.gateway_failed', outcome: 'failure', entityType: 'transaction', entityId: t._id, metadata: { key } });
    }
    return t;
  }

  /** Finance: retry a failed gateway refund, or record a manual (COD / bank) refund as done. */
  async retryOrComplete(transactionId: string, by: string, manualReference?: string, meta?: RequestMeta) {
    const t = await this.transactions.findOne({ _id: transactionId, type: TransactionType.REFUND });
    if (!t) throw new NotFoundException({ code: 'TRANSACTION_NOT_FOUND', message: 'Refund not found' });
    if (t.status === PaymentStatus.SUCCESSFUL) return t.toObject();
    if (manualReference) {
      t.status = PaymentStatus.SUCCESSFUL;
      t.providerReference = manualReference;
      t.providerData = { ...((t.providerData as object) ?? {}), manualCompletedBy: by };
      await t.save();
      await this.audit.log({ action: 'refund.manual_complete', actorId: by, entityType: 'transaction', entityId: t._id, metadata: { reference: manualReference }, meta });
      return t.toObject();
    }
    const r = await this.sendToGateway(t.idempotencyKey);
    await this.audit.log({ action: 'refund.retry', actorId: by, entityType: 'transaction', entityId: t._id, metadata: { status: r?.status }, meta });
    return r?.toObject?.() ?? r;
  }

  /**
   * A payment that succeeded after its order was cancelled (or a second successful payment for
   * an already-paid order): give the whole amount back. No wallet movement: it never entered escrow.
   */
  async refundOrphanPayment(paymentId: string) {
    const key = `refund:orphan-${paymentId}`;
    const payment = await this.payments.findById(paymentId);
    if (!payment || payment.status !== PaymentStatus.SUCCESSFUL) return;
    const exists = await this.transactions.exists({ idempotencyKey: key });
    if (!exists) {
      await this.transactions.create({
        type: TransactionType.REFUND,
        provider: payment.provider,
        direction: 'out',
        amount: payment.amount,
        currency: payment.currency,
        status: PaymentStatus.PENDING,
        paymentId: payment._id,
        orderId: payment.orderId,
        idempotencyKey: key,
        providerData: { reason: 'Payment received after the order was cancelled' },
      });
      await this.payments.updateOne({ _id: payment._id }, { $set: { status: PaymentStatus.REFUNDED, refundedAmount: payment.amount } });
    }
    await this.sendToGateway(key);
    await this.audit.log({ action: 'refund.orphan_payment', entityType: 'payment', entityId: payment._id });
  }

  listForOrder(orderId: string) {
    return this.transactions.find({ orderId: new Types.ObjectId(orderId), type: TransactionType.REFUND }).sort({ createdAt: -1 }).lean();
  }

  listFailed(limit = 50) {
    return this.transactions
      .find({ type: TransactionType.REFUND, status: { $in: [PaymentStatus.FAILED, PaymentStatus.PENDING, PaymentStatus.PROCESSING] } })
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean();
  }
}
