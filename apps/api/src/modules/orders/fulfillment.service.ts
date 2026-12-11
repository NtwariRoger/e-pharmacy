import { HttpException, HttpStatus, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { OrderStatus, PaymentProvider } from '@ropharma/shared';
import { hmac, randomNumericCode, safeEqualHex } from '../../common/crypto/crypto';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { User } from '../../database/schemas/user.schema';
import { NotificationService } from '../notifications/notification.service';
import { SettlementService } from '../payments/settlement.service';
import { OrderLifecycleService } from './order-lifecycle.service';

const MAX_CODE_ATTEMPTS = 5;

/**
 * Handover of goods to the customer, whoever performs it (in-house rider, courier, or the
 * pharmacy counter for pickups):
 *   - a 6-digit handover code is generated when the order is dispatched / ready, sent to the
 *     customer by SMS, and stored only as an HMAC on the sub-order;
 *   - completing the handover requires that code (proof of delivery), marks the sub-order
 *     DELIVERED, schedules the escrow release, and records cash collection for COD orders.
 */
@Injectable()
export class FulfillmentService {
  constructor(
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly lifecycle: OrderLifecycleService,
    private readonly settlement: SettlementService,
    private readonly notify: NotificationService,
  ) {}

  /** Create (or replace) the handover code. Returns it so the caller can send it AFTER commit. */
  async issueHandoverCode(subId: Types.ObjectId, session?: ClientSession): Promise<string> {
    const code = randomNumericCode(6);
    await this.subOrders.updateOne({ _id: subId }, { $set: { handoverCodeHash: hmac(`handover:${subId}:${code}`), handoverAttempts: 0 } }, { session });
    return code;
  }

  /** SMS the code to the customer (order phone first, then account phone). */
  async sendHandoverCode(subId: Types.ObjectId, code: string) {
    const sub = await this.subOrders.findById(subId).select('orderId userId subOrderNumber').lean();
    if (!sub) return;
    const order = await this.orders.findById(sub.orderId).select('shippingAddress.phone fulfillmentType').lean();
    const user = await this.users.findById(sub.userId).select('phone preferences.language').lean();
    const phone = order?.shippingAddress?.phone ?? user?.phone;
    if (!phone) return;
    const template = order?.fulfillmentType === 'pickup' ? 'pickup.ready_code' : 'delivery.handover_code';
    await this.notify.sendSmsDirect(phone, template, { subOrderNumber: sub.subOrderNumber, code, orderId: sub.orderId }, user?.preferences?.language ?? 'en');
  }

  async verifyHandoverCode(subId: Types.ObjectId, code: string | undefined, session?: ClientSession) {
    if (!code) throw new UnprocessableEntityException({ code: 'HANDOVER_CODE_REQUIRED', message: 'Ask the customer for the 6-digit delivery code' });
    const sub = await this.subOrders.findById(subId).select('+handoverCodeHash handoverAttempts').session(session ?? null).lean();
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    if ((sub.handoverAttempts ?? 0) >= MAX_CODE_ATTEMPTS) {
      throw new HttpException({ code: 'HANDOVER_LOCKED', message: 'Too many wrong codes. The store must issue a new code.' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    const ok = !!sub.handoverCodeHash && safeEqualHex(hmac(`handover:${subId}:${code}`), sub.handoverCodeHash);
    if (!ok) {
      // Counted outside the transaction so a rollback can't erase failed attempts.
      await this.subOrders.updateOne({ _id: subId }, { $inc: { handoverAttempts: 1 } });
      throw new UnprocessableEntityException({ code: 'HANDOVER_CODE_INVALID', message: 'Wrong delivery code' });
    }
  }

  /**
   * Goods handed over. Must run inside the caller's transaction.
   * collectedBy: who holds the cash for COD orders ("platform" rider or the "seller").
   */
  async completeHandover(
    subId: Types.ObjectId,
    opts: { by?: string; collectedBy: 'platform' | 'seller'; cashCollected?: boolean; note?: string; sellerId?: Types.ObjectId },
    session: ClientSession,
  ) {
    const sub = await this.subOrders.findById(subId).session(session);
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const order = await this.orders.findById(sub.orderId).select('paymentProvider').session(session).lean();
    const isCod = order?.paymentProvider === PaymentProvider.COD;
    if (isCod && !opts.cashCollected) {
      throw new UnprocessableEntityException({ code: 'CASH_NOT_CONFIRMED', message: `Collect ${sub.total} ${sub.currency} in cash and confirm it` });
    }
    const now = new Date();
    const updated = await this.lifecycle.transition(subId, OrderStatus.DELIVERED, {
      by: opts.by,
      note: opts.note ?? 'Delivered',
      sellerId: opts.sellerId,
      set: { deliveredAt: now, escrowReleaseAfter: await this.settlement.releaseDate(now), handoverCodeHash: null },
    }, session);
    if (isCod) await this.settlement.recordCodCollection(updated, opts.collectedBy, session);
    return updated;
  }

  async afterDelivered(subId: Types.ObjectId) {
    const sub = await this.subOrders.findById(subId).select('userId orderId subOrderNumber').lean();
    if (sub) await this.notify.notify(sub.userId, 'order.delivered', { orderId: sub.orderId, subOrderNumber: sub.subOrderNumber });
  }
}
