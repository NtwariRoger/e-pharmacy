import { ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { CheckoutInput, CurrencyCode, formatMoney, OrderStatus, PaymentStatus, PrescriptionStatus } from '@ropharma/shared';
import { NotificationService } from '../notifications/notification.service';
import { OrderLifecycleService, PRE_SHIPMENT } from '../orders/order-lifecycle.service';
import { RefundsService } from '../payments/refunds.service';
import { RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { Cart } from '../../database/schemas/cart.schema';
import { Coupon } from '../../database/schemas/coupon.schema';
import { Order } from '../../database/schemas/order.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { BatchAllocation, InventoryService } from '../inventory/inventory.service';
import { PricingService } from './pricing.service';

/** Customers may cancel until a seller accepts (PROCESSING). Staff may cancel anything not yet shipped. */
const CUSTOMER_CANCELLABLE: string[] = [OrderStatus.AWAITING_PAYMENT, OrderStatus.PLACED, OrderStatus.PAID, OrderStatus.AWAITING_RX, OrderStatus.RX_VERIFIED];
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I: easy to read over the phone

/** "RP-261209-7KQ2M": date + 5 random chars (32^5 ≈ 33 M per day; unique index backs it up). */
export function makeOrderNumber(now = new Date()): string {
  const d = now.toISOString().slice(2, 10).replace(/-/g, '');
  let rand = '';
  for (let i = 0; i < 5; i++) rand += ALPHABET[randomInt(ALPHABET.length)];
  return `RP-${d}-${rand}`;
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger('Orders');

  constructor(
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Cart) private readonly carts: Model<Cart>,
    @InjectModel(ModelName.Coupon) private readonly coupons: Model<Coupon>,
    private readonly pricing: PricingService,
    private readonly inventory: InventoryService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly refunds: RefundsService,
    private readonly notify: NotificationService,
  ) {}

  // ================================================================ checkout

  async quote(userId: string, input: CheckoutInput) {
    return this.pricing.serialize(await this.pricing.buildQuote(userId, input));
  }

  /**
   * Place the order. ONE MongoDB transaction covers: re-pricing the cart, FEFO stock reservation
   * for every line, sub-order + order creation, coupon redemption and emptying the cart. If any
   * step fails (stock taken by someone else, coupon used up...), nothing is written.
   *
   * Idempotent: the client sends an `Idempotency-Key` header; a retry with the same key returns
   * the order created by the first attempt instead of creating a second one.
   */
  async place(userId: string, input: CheckoutInput, checkoutKey: string | undefined, meta: RequestMeta) {
    const uid = new Types.ObjectId(userId);
    if (checkoutKey) {
      const existing = await this.orders.findOne({ userId: uid, checkoutKey }).select('_id').lean();
      if (existing) return this.getMine(userId, existing._id.toString());
    }

    let orderId: Types.ObjectId;
    try {
      orderId = await this.tx.run(async (session) => {
        const q = await this.pricing.buildQuote(userId, input, { session, strictCoupon: true });
        const provider = input.paymentProvider!;
        if (!q.paymentMethods.includes(provider as any)) {
          throw new UnprocessableEntityException({ code: 'PAYMENT_METHOD_UNAVAILABLE', message: 'This payment method is not available for this order' });
        }

        const now = new Date();
        const isCod = provider === 'cod';
        // Cash on delivery: Rx sub-orders wait for the pharmacist right away; online: for the payment first.
        const subStatus = (rx: boolean) => (isCod ? (rx ? OrderStatus.AWAITING_RX : OrderStatus.PLACED) : OrderStatus.AWAITING_PAYMENT);
        const status = isCod ? (q.requiresPrescription ? OrderStatus.AWAITING_RX : OrderStatus.PLACED) : OrderStatus.AWAITING_PAYMENT;
        const history = [{ status, at: now, by: uid }];
        const id = new Types.ObjectId();
        const orderNumber = makeOrderNumber(now);

        const subDocs = [];
        for (const [i, g] of q.groups.entries()) {
          const items = [];
          for (const l of g.lines) {
            const allocations = await this.inventory.reserve(l.product._id, l.quantity, session);
            const p = l.product;
            items.push({
              productId: p._id,
              sku: p.sku,
              name: p.name,
              genericName: p.genericName,
              strength: p.strength,
              packSize: p.packSize,
              imageUrl: p.images?.[0]?.url,
              isRx: p.isRx,
              isControlled: p.isControlled,
              coldChain: p.coldChain,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              tax: Math.round((l.lineTotal * l.vatBps) / (10_000 + l.vatBps)),
              lineTotal: l.lineTotal,
              batchAllocations: allocations,
            });
          }
          subDocs.push({
            _id: new Types.ObjectId(),
            orderId: id,
            subOrderNumber: `${orderNumber}-${i + 1}`,
            userId: uid,
            sellerId: g.seller._id,
            items,
            currency: q.currency,
            subtotal: g.subtotal,
            deliveryFee: g.deliveryFee,
            discount: g.discount,
            tax: g.tax,
            total: g.total,
            commissionBps: g.commissionBps,
            commission: g.commission,
            sellerNet: g.sellerNet,
            requiresPrescription: g.requiresPrescription,
            rxStatus: g.requiresPrescription ? PrescriptionStatus.PENDING : undefined,
            status: subStatus(g.requiresPrescription),
            statusHistory: [{ status: subStatus(g.requiresPrescription), at: now, by: uid }],
          });
        }
        await this.subOrders.insertMany(subDocs, { session });

        await this.orders.create(
          [
            {
              _id: id,
              orderNumber,
              userId: uid,
              subOrderIds: subDocs.map((s) => s._id),
              currency: q.currency,
              display: q.display ? { currency: q.display.currency, fxRate: q.display.fxRate } : undefined,
              subtotal: q.subtotal,
              deliveryFeeTotal: q.deliveryFeeTotal,
              discountTotal: q.discountTotal,
              taxTotal: q.taxTotal,
              grandTotal: q.grandTotal,
              couponId: q.coupon?.id,
              couponCode: q.coupon?.code,
              fulfillmentType: q.fulfillmentType,
              shippingAddress: q.shippingAddress,
              deliveryZoneId: q.zone?._id,
              scheduledFor: q.scheduledFor,
              paymentProvider: provider,
              paymentStatus: PaymentStatus.PENDING,
              requiresPrescription: q.requiresPrescription,
              status,
              statusHistory: history,
              customerNote: input.customerNote,
              checkoutKey,
              placedFromIp: meta.ip,
              // Online payments must arrive in time or the stock goes back on the shelf.
              reservationExpiresAt: isCod ? undefined : new Date(now.getTime() + env().CHECKOUT_RESERVATION_MINUTES * 60_000),
            },
          ],
          { session },
        );

        if (q.coupon) {
          const res = await this.coupons.updateOne(
            {
              _id: q.coupon.id,
              $or: [{ usageLimit: { $exists: false } }, { usageLimit: null }, { $expr: { $lt: ['$usedCount', '$usageLimit'] } }],
            },
            { $inc: { usedCount: 1 } },
            { session },
          );
          if (res.modifiedCount !== 1) {
            throw new UnprocessableEntityException({ code: 'COUPON_EXHAUSTED', message: 'This code has been fully redeemed' });
          }
        }

        await this.carts.updateOne({ userId: uid }, { $set: { items: [] }, $unset: { couponCode: 1 } }, { session });
        return id;
      });
    } catch (err) {
      // Two concurrent requests with the same Idempotency-Key: the loser returns the winner's order.
      if (checkoutKey && (err as { code?: number }).code === 11000) {
        const existing = await this.orders.findOne({ userId: uid, checkoutKey }).select('_id').lean();
        if (existing) return this.getMine(userId, existing._id.toString());
      }
      throw err;
    }

    await this.audit.log({ action: 'order.place', actorId: userId, entityType: 'order', entityId: orderId, meta });
    await this.afterPlaced(orderId);
    return this.getMine(userId, orderId.toString());
  }

  /** Notifications once the order exists. Online orders notify sellers only after payment. */
  private async afterPlaced(orderId: Types.ObjectId) {
    const order = await this.orders.findById(orderId).select('userId orderNumber grandTotal currency paymentProvider requiresPrescription').lean();
    if (!order) return;
    await this.notify.notify(order.userId, 'order.placed', {
      orderId,
      orderNumber: order.orderNumber,
      total: formatMoney(order.grandTotal, order.currency as CurrencyCode),
    });
    if (order.paymentProvider !== 'cod') return;
    if (order.requiresPrescription) await this.notify.notify(order.userId, 'rx.required', { orderId, orderNumber: order.orderNumber });
    const subs = await this.subOrders.find({ orderId }).select('sellerId subOrderNumber total currency').lean();
    for (const s of subs) {
      await this.notify.notifySeller(s.sellerId, 'seller.new_order', {
        subOrderId: s._id,
        subOrderNumber: s.subOrderNumber,
        total: formatMoney(s.total, s.currency as CurrencyCode),
      });
    }
  }

  // ================================================================ customer orders

  async listMine(userId: string, q: { status?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(userId), ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    const rows = await this.orders
      .find(filter)
      .select('orderNumber status paymentStatus grandTotal currency fulfillmentType requiresPrescription createdAt subOrderIds')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async getMine(userId: string, orderId: string) {
    const order = await this.orders.findOne({ _id: orderId, userId: new Types.ObjectId(userId) }).select('-checkoutKey -placedFromIp').lean();
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const subOrders = await this.subOrders
      .find({ orderId: order._id })
      // Commission and seller net are the platform's business, not the customer's.
      .select('-commission -commissionBps -sellerNet -escrow -escrowStatus -escrowReleasedAt -escrowReleaseAfter -stockCommitted -codSettled -handoverAttempts')
      .populate('sellerId', 'businessName slug contact.phone address.city')
      .lean();
    return { ...order, subOrders };
  }

  /**
   * Customer cancellation. Allowed until the pharmacy starts preparing the order (accepted /
   * processing). Paid orders are refunded automatically.
   */
  async cancelMine(userId: string, orderId: string, reason: string, meta: RequestMeta) {
    const owned = await this.orders.exists({ _id: orderId, userId: new Types.ObjectId(userId) });
    if (!owned) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    await this.cancel(new Types.ObjectId(orderId), reason, userId, { allowPaid: true });
    await this.audit.log({ action: 'order.cancel', actorId: userId, entityType: 'order', entityId: orderId, metadata: { reason }, meta });
    return this.getMine(userId, orderId);
  }

  /**
   * Cancel a whole order before any seller started preparing it: every live sub-order is
   * cancelled through the lifecycle (stock released or restocked), the coupon use is given back,
   * and, when `allowPaid`, a paid order is refunded after the transaction commits.
   * Without `allowPaid` (reservation-expiry job) a paid order is never touched.
   */
  async cancel(orderId: Types.ObjectId, reason: string, by?: string, opts: { allowPaid?: boolean; staff?: boolean } = {}): Promise<void> {
    let refundable = 0;
    await this.tx.run(async (session) => {
      refundable = 0;
      const paidFilter = opts.allowPaid ? {} : { paymentStatus: { $ne: PaymentStatus.SUCCESSFUL } };
      const order = await this.orders.findOne({ _id: orderId, status: { $nin: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] }, ...paidFilter }).session(session);
      if (!order) {
        throw new ConflictException({ code: 'ORDER_NOT_CANCELLABLE', message: 'This order can no longer be cancelled here. Contact support for a refund.' });
      }
      const subs = await this.subOrders.find({ orderId, status: { $nin: [OrderStatus.CANCELLED, OrderStatus.REJECTED] } }).session(session);
      const limit = opts.staff ? PRE_SHIPMENT : CUSTOMER_CANCELLABLE;
      if (subs.some((s) => !limit.includes(s.status as any))) {
        throw new ConflictException({
          code: 'ORDER_NOT_CANCELLABLE',
          message: 'The pharmacy is already preparing this order. Contact support to cancel it.',
        });
      }
      for (const sub of subs) {
        const r = await this.lifecycle.cancelSubOrder(sub._id, OrderStatus.CANCELLED, reason, by, session);
        refundable += r.refundable;
      }
      const now = new Date();
      await this.orders.updateOne(
        { _id: orderId },
        {
          $set: {
            cancellation: { reason, by: by ? new Types.ObjectId(by) : undefined, at: now },
            ...(order.paymentStatus === PaymentStatus.SUCCESSFUL ? {} : { paymentStatus: PaymentStatus.CANCELLED }),
          },
          $unset: { reservationExpiresAt: 1 },
        },
        { session },
      );
      await this.lifecycle.syncOrder(orderId, session);
      if (order.couponId) {
        await this.coupons.updateOne({ _id: order.couponId, usedCount: { $gt: 0 } }, { $inc: { usedCount: -1 } }, { session });
      }
    });
    if (refundable > 0) await this.refunds.refund({ orderId, reason: `Order cancelled: ${reason}`, by });
    const o = await this.orders.findById(orderId).select('userId orderNumber').lean();
    if (o) await this.notify.notify(o.userId, 'order.cancelled', { orderId, orderNumber: o.orderNumber, reason });
  }

  /** Job: cancel online-payment orders whose reservation window passed without payment. */
  async expireReservations(): Promise<number> {
    const due = await this.orders
      .find({ status: OrderStatus.AWAITING_PAYMENT, reservationExpiresAt: { $lte: new Date() } })
      .select('_id orderNumber')
      .limit(100)
      .lean();
    let cancelled = 0;
    for (const o of due) {
      try {
        await this.cancel(o._id, 'Payment was not received in time');
        await this.audit.log({ action: 'order.reservation_expired', entityType: 'order', entityId: o._id });
        cancelled++;
      } catch (err) {
        // Paid in the meantime (or already cancelled): nothing to do.
        this.logger.debug(`Skip expiring ${o.orderNumber}: ${(err as Error).message}`);
      }
    }
    return cancelled;
  }
}
