import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { OrderStatus, PaymentProvider, PaymentStatus, TransactionType } from '@ropharma/shared';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { Payment } from '../../database/schemas/payment.schema';
import { SubOrder, SubOrderDocument } from '../../database/schemas/sub-order.schema';
import { Transaction } from '../../database/schemas/transaction.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { QueueService } from '../queue/queue.service';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';

/**
 * Turns delivered orders into seller earnings:
 *   - escrow release job: N days after delivery (admin setting), if no dispute is open, move the
 *     sub-order's escrow to the seller's available balance and the commission to the platform.
 *   - cash on delivery: record the cash collection when the order is handed over.
 *   - nightly ledger integrity check.
 */
@Injectable()
export class SettlementService implements OnModuleInit {
  private readonly logger = new Logger('Settlement');

  constructor(
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.Payment) private readonly payments: Model<Payment>,
    @InjectModel(ModelName.Transaction) private readonly transactions: Model<Transaction>,
    private readonly wallet: WalletService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly settings: SettingsService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly queue: QueueService,
  ) {}

  async onModuleInit() {
    await this.queue.every('settlement', 'escrow-release', 10 * 60_000, async () => {
      const n = await this.releaseDueEscrow();
      if (n) this.logger.log(`Released escrow for ${n} sub-order(s)`);
    }, 30_000);
    await this.queue.every('settlement', 'ledger-integrity', 24 * 3_600_000, async () => {
      await this.wallet.verifyIntegrity();
    });
  }

  /** When the escrow of a just-delivered sub-order may be released. */
  async releaseDate(from = new Date()): Promise<Date> {
    const days = await this.settings.get('payments.escrow_release_days_after_delivery');
    return new Date(from.getTime() + days * 86_400_000);
  }

  async releaseDueEscrow(limit = 100): Promise<number> {
    const due = await this.subOrders
      .find({
        escrowStatus: 'held',
        status: { $in: [OrderStatus.DELIVERED, OrderStatus.COMPLETED, OrderStatus.PARTIALLY_REFUNDED] },
        escrowReleaseAfter: { $lte: new Date() },
        'dispute.status': { $ne: 'open' },
      })
      .select('_id')
      .limit(limit)
      .lean();
    let n = 0;
    for (const { _id } of due) {
      try {
        if (await this.releaseOne(_id)) n++;
      } catch (err) {
        this.logger.error(`Escrow release ${_id} failed`, err instanceof Error ? err.stack : String(err));
      }
    }
    return n;
  }

  /** Release one sub-order's escrow (also used by dispute resolution "release to seller"). */
  async releaseOne(subId: Types.ObjectId, by?: string): Promise<boolean> {
    return this.tx.run(async (session) => {
      // Claim it: only one runner can flip held → released.
      const sub = await this.subOrders.findOneAndUpdate(
        { _id: subId, escrowStatus: 'held' },
        { $set: { escrowStatus: 'released', escrowReleasedAt: new Date() } },
        { new: false, session },
      );
      if (!sub) return false;
      await this.wallet.releaseEscrow(sub, session);
      await this.subOrders.updateOne({ _id: subId }, { $set: { 'escrow.seller': 0, 'escrow.platform': 0 } }, { session });
      if (sub.status === OrderStatus.DELIVERED || sub.status === OrderStatus.PARTIALLY_REFUNDED) {
        await this.lifecycle.transition(subId, OrderStatus.COMPLETED, { by, note: 'Escrow released to seller' }, session);
      }
      await this.audit.log({ action: 'escrow.release', actorId: by, entityType: 'sub_order', entityId: subId, metadata: { seller: sub.escrow?.seller, platform: sub.escrow?.platform } }, session);
      return true;
    });
  }

  /**
   * Cash collected at handover (cash on delivery), inside the delivery transaction.
   *   collectedBy "platform": an in-house RoPharma rider holds the cash → normal escrow.
   *   collectedBy "seller":   the pharmacy (pickup or its own rider) holds it → seller owes commission.
   */
  async recordCodCollection(sub: SubOrderDocument, collectedBy: 'platform' | 'seller', session: ClientSession) {
    if (sub.codSettled) return;
    const key = `cod:${sub._id}`;
    await this.transactions.create(
      [
        {
          type: TransactionType.CHARGE,
          provider: PaymentProvider.COD,
          direction: 'in',
          amount: sub.total,
          currency: sub.currency,
          status: PaymentStatus.SUCCESSFUL,
          orderId: sub.orderId,
          idempotencyKey: key,
          providerData: { collectedBy, subOrderId: sub._id.toString() },
        },
      ],
      { session },
    );
    if (collectedBy === 'platform') {
      const escrow = await this.wallet.holdEscrow(sub, session);
      await this.subOrders.updateOne({ _id: sub._id }, { $set: { codSettled: true, escrowStatus: 'held', escrow } }, { session });
    } else {
      await this.wallet.recordCodCollectedBySeller(sub, session);
      await this.subOrders.updateOne({ _id: sub._id }, { $set: { codSettled: true, escrowStatus: 'released', escrowReleasedAt: new Date(), escrow: { seller: 0, platform: 0 } } }, { session });
    }

    // One COD "payment" per order, marked successful once every live sub-order was collected.
    const order = await this.orders.findById(sub.orderId).session(session);
    if (!order) return;
    const payment = await this.payments.findOneAndUpdate(
      { idempotencyKey: `cod:${order._id}` },
      {
        $setOnInsert: {
          orderId: order._id,
          userId: order.userId,
          provider: PaymentProvider.COD,
          method: 'cash',
          amount: order.grandTotal,
          currency: order.currency,
          status: PaymentStatus.PENDING,
          idempotencyKey: `cod:${order._id}`,
        },
      },
      { upsert: true, new: true, session },
    );
    const outstanding = await this.subOrders.countDocuments({
      orderId: order._id,
      codSettled: { $ne: true },
      status: { $nin: [OrderStatus.CANCELLED, OrderStatus.REJECTED] },
    }).session(session);
    if (!outstanding) {
      await this.payments.updateOne({ _id: payment!._id }, { $set: { status: PaymentStatus.SUCCESSFUL, succeededAt: new Date() } }, { session });
      await this.orders.updateOne({ _id: order._id }, { $set: { paymentStatus: PaymentStatus.SUCCESSFUL, paidAt: new Date(), paymentId: payment!._id } }, { session });
    }
  }
}
