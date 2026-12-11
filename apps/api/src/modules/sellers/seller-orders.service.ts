import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { FulfillmentType, OrderStatus, PaymentProvider, PrescriptionStatus, SellerOrderAction } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Delivery } from '../../database/schemas/delivery.schema';
import { Order } from '../../database/schemas/order.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { User } from '../../database/schemas/user.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { DeliveryService } from '../delivery/delivery.service';
import { BatchAllocation, InventoryService } from '../inventory/inventory.service';
import { NotificationService } from '../notifications/notification.service';
import { FulfillmentService } from '../orders/fulfillment.service';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { RefundsService } from '../payments/refunds.service';
import { SellerContextService } from './seller-context.service';

const STATUS_LABEL: Record<string, string> = {
  processing: 'being prepared by the pharmacy',
  ready_for_pickup: 'ready',
  shipped: 'on its way',
  rejected: 'declined by the pharmacy',
};

@Injectable()
export class SellerOrdersService {
  constructor(
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    @InjectModel(ModelName.Delivery) private readonly deliveries: Model<Delivery>,
    private readonly sellerCtx: SellerContextService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly fulfillment: FulfillmentService,
    private readonly delivery: DeliveryService,
    private readonly inventory: InventoryService,
    private readonly refunds: RefundsService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  async list(user: AuthUser, q: { status?: string; limit: number; cursor?: string }) {
    const store = await this.sellerCtx.requireSeller(user);
    const filter: Record<string, unknown> = { sellerId: store._id, ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    // Unpaid online orders are not actionable for the seller yet: hide them.
    else filter.status = { $ne: OrderStatus.AWAITING_PAYMENT };
    const rows = await this.subOrders
      .find(filter)
      .select('subOrderNumber orderId status rxStatus requiresPrescription total currency createdAt items.name items.quantity deliveryId dispute.status')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async get(user: AuthUser, id: string) {
    const store = await this.sellerCtx.requireSeller(user);
    const sub = await this.subOrders.findOne({ _id: id, sellerId: store._id }).lean();
    if (!sub || sub.status === OrderStatus.AWAITING_PAYMENT) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const order = await this.orders.findById(sub.orderId).select('orderNumber fulfillmentType shippingAddress scheduledFor paymentProvider paymentStatus customerNote').lean();
    const customer = await this.users.findById(sub.userId).select('firstName lastName phone').lean();
    const delivery = sub.deliveryId ? await this.deliveries.findById(sub.deliveryId).select('-handoverCodeHash').lean() : null;
    return {
      ...sub,
      order,
      customer: customer ? { name: `${customer.firstName} ${customer.lastName}`, phone: customer.phone } : undefined,
      delivery,
      isCashOnDelivery: order?.paymentProvider === PaymentProvider.COD,
    };
  }

  async act(user: AuthUser, id: string, input: SellerOrderAction, meta: RequestMeta) {
    const store = await this.sellerCtx.requireApprovedSeller(user);
    const sub = await this.subOrders.findOne({ _id: id, sellerId: store._id }).lean();
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const order = await this.orders.findById(sub.orderId).select('fulfillmentType paymentProvider userId orderNumber').lean();
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const isCod = order.paymentProvider === PaymentProvider.COD;
    let refundable = 0;
    let sendCode: string | undefined;
    let delivered = false;

    await this.tx.run(async (session) => {
      refundable = 0;
      sendCode = undefined;
      switch (input.action) {
        case 'accept': {
          if (sub.requiresPrescription && sub.rxStatus !== PrescriptionStatus.APPROVED) {
            throw new ConflictException({ code: 'RX_NOT_VERIFIED', message: 'A pharmacist must verify the prescription first' });
          }
          const set: Record<string, unknown> = { acceptedAt: new Date(), sellerNote: input.note };
          // Cash on delivery: the stock is sold once the pharmacy commits to the order.
          if (isCod && !sub.stockCommitted) {
            for (const item of sub.items) await this.inventory.commit(item.productId, item.batchAllocations as unknown as BatchAllocation[], session);
            set.stockCommitted = true;
          }
          await this.lifecycle.transition(sub._id, OrderStatus.PROCESSING, { by: user.id, note: input.note ?? 'Accepted', sellerId: store._id, set }, session);
          break;
        }
        case 'reject': {
          if (!input.reason || input.reason.length < 3) throw new UnprocessableEntityException({ code: 'REASON_REQUIRED', message: 'Tell the customer why' });
          const r = await this.lifecycle.cancelSubOrder(sub._id, OrderStatus.REJECTED, input.reason, user.id, session, store._id);
          refundable = r.refundable;
          break;
        }
        case 'ready_for_pickup': {
          await this.lifecycle.transition(sub._id, OrderStatus.READY_FOR_PICKUP, { by: user.id, note: input.note, sellerId: store._id, set: { readyAt: new Date() } }, session);
          if (order.fulfillmentType === FulfillmentType.DELIVERY) {
            // Rider pool picks it up; the code is sent when the rider collects it.
            await this.delivery.createForSubOrder(sub._id, session);
          } else {
            sendCode = await this.fulfillment.issueHandoverCode(sub._id, session);
          }
          break;
        }
        case 'ship': {
          if (order.fulfillmentType !== FulfillmentType.DELIVERY) throw new ConflictException({ code: 'NOT_A_DELIVERY', message: 'This is a pickup order' });
          if (!input.courier) throw new UnprocessableEntityException({ code: 'COURIER_REQUIRED', message: 'Courier details are required' });
          await this.lifecycle.transition(sub._id, OrderStatus.SHIPPED, { by: user.id, note: `Shipped with ${input.courier.name}`, sellerId: store._id, set: { shippedAt: new Date() } }, session);
          await this.delivery.createForSubOrder(sub._id, session, { mode: 'third_party', courier: input.courier });
          sendCode = await this.fulfillment.issueHandoverCode(sub._id, session);
          break;
        }
        case 'picked_up_by_customer':
        case 'courier_delivered': {
          if (input.action === 'picked_up_by_customer' && order.fulfillmentType !== FulfillmentType.PICKUP) {
            throw new ConflictException({ code: 'NOT_A_PICKUP', message: 'This order is delivered, not picked up' });
          }
          if (input.action === 'courier_delivered') {
            const d = await this.deliveries.findOne({ subOrderId: sub._id, mode: 'third_party' }).session(session).lean();
            if (!d) throw new ConflictException({ code: 'NOT_COURIER', message: 'This order was not shipped with a courier' });
            await this.deliveries.updateOne(
              { _id: d._id },
              { $set: { status: 'delivered', 'proofOfDelivery.type': 'otp', 'proofOfDelivery.verifiedAt': new Date(), 'proofOfDelivery.receivedBy': input.note }, $push: { statusHistory: { status: 'delivered', at: new Date(), by: new Types.ObjectId(user.id) } } },
              { session },
            );
          }
          await this.fulfillment.verifyHandoverCode(sub._id, input.handoverCode, session);
          await this.fulfillment.completeHandover(sub._id, { by: user.id, collectedBy: 'seller', cashCollected: input.cashCollected, sellerId: store._id }, session);
          delivered = true;
          break;
        }
      }
      await this.audit.log({ action: `seller.order.${input.action}`, actorId: user.id, actorRole: user.role, entityType: 'sub_order', entityId: sub._id, metadata: { reason: input.reason }, meta }, session);
    });

    if (refundable > 0) await this.refunds.refund({ orderId: sub.orderId, subOrderId: sub._id, reason: `Declined by pharmacy: ${input.reason}`, by: user.id, meta });
    if (sendCode) await this.fulfillment.sendHandoverCode(sub._id, sendCode);
    if (delivered) await this.fulfillment.afterDelivered(sub._id);
    else {
      const fresh = await this.subOrders.findById(sub._id).select('status').lean();
      const label = STATUS_LABEL[fresh?.status ?? ''];
      if (label) await this.notify.notify(order.userId, 'order.status', { orderId: sub.orderId, subOrderNumber: sub.subOrderNumber, statusLabel: label });
    }
    return this.get(user, id);
  }

  /** Re-send the pickup / courier handover code (customer lost the SMS, or too many wrong tries). */
  async resendCode(user: AuthUser, id: string) {
    const store = await this.sellerCtx.requireApprovedSeller(user);
    const sub = await this.subOrders.findOne({ _id: id, sellerId: store._id, status: { $in: [OrderStatus.READY_FOR_PICKUP, OrderStatus.SHIPPED] } }).lean();
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'No order waiting for handover' });
    const code = await this.fulfillment.issueHandoverCode(sub._id);
    await this.fulfillment.sendHandoverCode(sub._id, code);
    return { sent: true };
  }
}
