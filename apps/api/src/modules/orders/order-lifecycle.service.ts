import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { OrderStatus, PaymentStatus, PrescriptionStatus } from '@ropharma/shared';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { SubOrder, SubOrderDocument } from '../../database/schemas/sub-order.schema';
import { BatchAllocation, InventoryService } from '../inventory/inventory.service';
import { WalletService } from '../wallet/wallet.service';

const S = OrderStatus;
type Status = (typeof S)[keyof typeof S];

/**
 * Legal sub-order transitions (spec §4: Placed → Paid → Rx Verified → Processing → Shipped →
 * Delivered). Every status change goes through `transition()`, which applies it with a
 * conditional update ({ status: { $in: from } }) so two actors can never both move the same
 * sub-order (e.g. a seller accepting while the customer cancels).
 */
export const SUB_ORDER_TRANSITIONS: Record<string, Status[]> = {
  [S.AWAITING_PAYMENT]: [S.PAID, S.AWAITING_RX, S.RX_VERIFIED, S.CANCELLED],
  [S.PLACED]: [S.AWAITING_RX, S.PROCESSING, S.CANCELLED, S.REJECTED],
  [S.PAID]: [S.AWAITING_RX, S.PROCESSING, S.CANCELLED, S.REJECTED],
  [S.AWAITING_RX]: [S.RX_VERIFIED, S.REJECTED, S.CANCELLED],
  [S.RX_VERIFIED]: [S.PROCESSING, S.CANCELLED, S.REJECTED],
  [S.PROCESSING]: [S.READY_FOR_PICKUP, S.SHIPPED, S.CANCELLED],
  [S.READY_FOR_PICKUP]: [S.SHIPPED, S.DELIVERED, S.CANCELLED],
  [S.SHIPPED]: [S.DELIVERED, S.PROCESSING /* failed delivery, back at the pharmacy */],
  [S.DELIVERED]: [S.COMPLETED, S.DISPUTED, S.REFUNDED],
  [S.DISPUTED]: [S.COMPLETED, S.REFUNDED, S.PARTIALLY_REFUNDED],
  [S.PARTIALLY_REFUNDED]: [S.COMPLETED, S.REFUNDED],
  [S.COMPLETED]: [S.DISPUTED, S.REFUNDED, S.PARTIALLY_REFUNDED],
};

export function allowedFrom(to: Status): Status[] {
  return Object.entries(SUB_ORDER_TRANSITIONS)
    .filter(([, tos]) => tos.includes(to))
    .map(([from]) => from as Status);
}

/** Statuses in which goods have not left the pharmacy: cancellation puts them back on the shelf. */
export const PRE_SHIPMENT: Status[] = [S.AWAITING_PAYMENT, S.PLACED, S.PAID, S.AWAITING_RX, S.RX_VERIFIED, S.PROCESSING, S.READY_FOR_PICKUP];
const ENDED: Status[] = [S.CANCELLED, S.REJECTED, S.REFUNDED];

export interface TransitionOptions {
  by?: Types.ObjectId | string;
  note?: string;
  set?: Record<string, unknown>;
  /** Restrict to sub-orders of this seller (seller-facing endpoints). */
  sellerId?: Types.ObjectId;
}

@Injectable()
export class OrderLifecycleService {
  constructor(
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    private readonly inventory: InventoryService,
    private readonly wallet: WalletService,
  ) {}

  async transition(subId: Types.ObjectId | string, to: Status, opts: TransitionOptions, session: ClientSession) {
    const filter: Record<string, unknown> = { _id: new Types.ObjectId(String(subId)), status: { $in: allowedFrom(to) } };
    if (opts.sellerId) filter.sellerId = opts.sellerId;
    const now = new Date();
    const by = opts.by ? new Types.ObjectId(String(opts.by)) : undefined;
    const updated = await this.subOrders.findOneAndUpdate(
      filter,
      { $set: { status: to, ...(opts.set ?? {}) }, $push: { statusHistory: { status: to, at: now, by, note: opts.note } } },
      { new: true, session },
    );
    if (!updated) {
      const current = await this.subOrders.findOne({ _id: subId, ...(opts.sellerId ? { sellerId: opts.sellerId } : {}) }).select('status').session(session).lean();
      if (!current) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
      throw new ConflictException({ code: 'INVALID_TRANSITION', message: `Cannot move an order from "${current.status}" to "${to}"`, from: current.status, to });
    }
    await this.syncOrder(updated.orderId, session);
    return updated;
  }

  /** Derive the customer-facing order status from its sub-orders. */
  async syncOrder(orderId: Types.ObjectId, session: ClientSession): Promise<void> {
    const order = await this.orders.findById(orderId).select('status paymentStatus refundedAmount grandTotal').session(session).lean();
    if (!order) return;
    const subs = await this.subOrders.find({ orderId }).select('status').session(session).lean();
    const statuses = subs.map((s) => s.status as Status);
    const active = statuses.filter((s) => !ENDED.includes(s));
    let next: Status = order.status as Status;

    if (!active.length) {
      next = (order.refundedAmount ?? 0) > 0 ? S.REFUNDED : S.CANCELLED;
    } else if (active.every((s) => s === S.COMPLETED)) next = S.COMPLETED;
    else if (active.every((s) => s === S.DELIVERED || s === S.COMPLETED)) next = S.DELIVERED;
    else if (active.some((s) => s === S.DISPUTED)) next = S.DISPUTED;
    else if (active.some((s) => s === S.SHIPPED || s === S.DELIVERED)) next = S.SHIPPED;
    else if (active.some((s) => s === S.PROCESSING || s === S.READY_FOR_PICKUP)) next = S.PROCESSING;
    else if (active.some((s) => s === S.AWAITING_RX)) next = S.AWAITING_RX;
    else if (active.every((s) => s === S.RX_VERIFIED || s === S.PAID)) next = active.includes(S.RX_VERIFIED) ? S.RX_VERIFIED : S.PAID;
    else if (active.every((s) => s === S.PLACED)) next = S.PLACED;

    if (next !== order.status) {
      await this.orders.updateOne(
        { _id: orderId },
        { $set: { status: next }, $push: { statusHistory: { status: next, at: new Date() } } },
        { session },
      );
    }
  }

  /**
   * Payment confirmed: commit the reserved stock (it is sold), hold the money in escrow per
   * seller, and move each sub-order to PAID or AWAITING_RX.
   */
  async markOrderPaid(orderId: Types.ObjectId, paymentId: Types.ObjectId, session: ClientSession) {
    const now = new Date();
    await this.orders.updateOne(
      { _id: orderId },
      { $set: { paymentStatus: PaymentStatus.SUCCESSFUL, paidAt: now, paymentId }, $unset: { reservationExpiresAt: 1 } },
      { session },
    );
    const subs = await this.subOrders.find({ orderId, status: S.AWAITING_PAYMENT }).session(session);
    for (const sub of subs) {
      for (const item of sub.items) {
        await this.inventory.commit(item.productId, item.batchAllocations as unknown as BatchAllocation[], session);
      }
      const escrow = await this.wallet.holdEscrow(sub, session);
      // Prescription verified before payment (customer uploaded early) → straight to RX_VERIFIED.
      const to = !sub.requiresPrescription ? S.PAID : sub.rxStatus === PrescriptionStatus.APPROVED ? S.RX_VERIFIED : S.AWAITING_RX;
      await this.transition(sub._id, to, {
        note: 'Payment received',
        set: { escrowStatus: 'held', escrow, stockCommitted: true },
      }, session);
    }
    await this.syncOrder(orderId, session);
    return subs;
  }

  /**
   * Cancel or reject one sub-order before shipment: stock goes back (release if only reserved,
   * restock if already committed). Returns how much must be refunded to the customer (escrow still
   * held for it); the caller performs the refund after the transaction commits.
   */
  async cancelSubOrder(
    subId: Types.ObjectId,
    to: typeof S.CANCELLED | typeof S.REJECTED,
    reason: string,
    by: string | undefined,
    session: ClientSession,
    sellerId?: Types.ObjectId,
  ): Promise<{ refundable: number; sub: SubOrderDocument }> {
    const sub = await this.subOrders.findOne({ _id: subId, ...(sellerId ? { sellerId } : {}) }).session(session);
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    if (!PRE_SHIPMENT.includes(sub.status as Status)) {
      throw new ConflictException({ code: 'ORDER_NOT_CANCELLABLE', message: 'This order has already left the pharmacy; open a return or dispute instead' });
    }
    for (const item of sub.items) {
      const allocs = item.batchAllocations as unknown as BatchAllocation[];
      if (sub.stockCommitted) await this.inventory.restock(item.productId, allocs, session);
      else await this.inventory.release(item.productId, allocs, session);
    }
    const byId = by ? new Types.ObjectId(by) : undefined;
    const updated = await this.transition(sub._id, to, {
      by,
      note: reason,
      sellerId,
      set: { cancellation: { reason, by: byId, at: new Date() }, stockCommitted: false },
    }, session);
    const refundable = sub.escrowStatus === 'held' ? sub.total - (sub.refundedAmount ?? 0) : 0;
    return { refundable, sub: updated };
  }
}
