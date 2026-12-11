import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { DeliveryStatus, OrderStatus, PaymentProvider, Permission, Role, UserStatus } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { distanceMeters } from '../../common/geo';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Delivery } from '../../database/schemas/delivery.schema';
import { Order } from '../../database/schemas/order.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { User } from '../../database/schemas/user.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { FulfillmentService } from '../orders/fulfillment.service';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { StorageService, UploadedBinary } from '../storage/storage.service';

const ACTIVE = [DeliveryStatus.ASSIGNED, DeliveryStatus.PICKED_UP, DeliveryStatus.IN_TRANSIT];
const RIDER_TRANSITIONS: Record<string, { from: string[]; to: string }> = {
  picked_up: { from: [DeliveryStatus.ASSIGNED], to: DeliveryStatus.PICKED_UP },
  in_transit: { from: [DeliveryStatus.PICKED_UP], to: DeliveryStatus.IN_TRANSIT },
  failed: { from: [DeliveryStatus.ASSIGNED, DeliveryStatus.PICKED_UP, DeliveryStatus.IN_TRANSIT], to: DeliveryStatus.FAILED },
  returned: { from: [DeliveryStatus.FAILED], to: DeliveryStatus.RETURNED },
};

/**
 * Last-mile delivery (spec Â§8). A delivery is created when the pharmacy marks a delivery order
 * ready; riders pick it from the pool (platform riders see all, store riders only their store's),
 * collect it (sub-order â†’ SHIPPED, handover code SMSed to the customer), share their location,
 * and complete it with the customer's code (proof of delivery) plus an optional photo.
 */
@Injectable()
export class DeliveryService {
  constructor(
    @InjectModel(ModelName.Delivery) private readonly deliveries: Model<Delivery>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly lifecycle: OrderLifecycleService,
    private readonly fulfillment: FulfillmentService,
    private readonly storage: StorageService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  /** Called by the seller flow (ready_for_pickup / ship). Re-creating resets a failed delivery. */
  async createForSubOrder(
    subId: Types.ObjectId,
    session: ClientSession,
    opts: { mode?: 'in_house' | 'third_party'; courier?: { name: string; trackingNumber?: string; trackingUrl?: string } } = {},
  ) {
    const sub = await this.subOrders.findById(subId).session(session).lean();
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const order = await this.orders.findById(sub.orderId).select('shippingAddress deliveryZoneId scheduledFor paymentProvider').session(session).lean();
    if (!order?.shippingAddress) throw new ConflictException({ code: 'NO_ADDRESS', message: 'This order has no delivery address' });
    const seller = await this.sellers.findById(sub.sellerId).select('address location businessName contact.phone').session(session).lean();
    const from = seller?.location?.coordinates as [number, number] | undefined;
    const to = order.shippingAddress.location?.coordinates as [number, number] | undefined;
    const mode = opts.mode ?? 'in_house';
    const status = mode === 'third_party' ? DeliveryStatus.IN_TRANSIT : DeliveryStatus.PENDING;
    const d = await this.deliveries.findOneAndUpdate(
      { subOrderId: sub._id },
      {
        $set: {
          orderId: sub.orderId,
          sellerId: sub.sellerId,
          customerId: sub.userId,
          mode,
          courier: opts.courier,
          pickupAddress: seller?.address,
          dropoffAddress: order.shippingAddress,
          zoneId: order.deliveryZoneId,
          distanceMeters: from && to ? Math.round(distanceMeters(from, to)) : undefined,
          fee: sub.deliveryFee ?? 0,
          currency: sub.currency,
          coldChain: sub.items.some((i) => i.coldChain),
          codAmount: order.paymentProvider === PaymentProvider.COD ? sub.total : 0,
          status,
          scheduledFor: order.scheduledFor,
        },
        $unset: { riderId: 1, failureReason: 1 },
        $push: { statusHistory: { status, at: new Date() } },
      },
      { upsert: true, new: true, session },
    );
    await this.subOrders.updateOne({ _id: sub._id }, { $set: { deliveryId: d._id } }, { session });
    return d;
  }

  // ================================================================ rider

  private async riderScope(user: AuthUser) {
    const rider = await this.users.findById(user.id).select('sellerId status').lean();
    if (!rider || rider.status !== UserStatus.ACTIVE) throw new ForbiddenException({ code: 'RIDER_INACTIVE', message: 'Account inactive' });
    return { sellerId: rider.sellerId ?? null };
  }

  async listForRider(user: AuthUser, q: { status?: string; scope: 'active' | 'history' | 'available'; limit: number; cursor?: string }) {
    const { sellerId } = await this.riderScope(user);
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor), mode: 'in_house' };
    if (q.scope === 'available') {
      filter.status = DeliveryStatus.PENDING;
      filter.riderId = null;
      if (sellerId) filter.sellerId = sellerId; // store riders only see their store
    } else {
      filter.riderId = new Types.ObjectId(user.id);
      filter.status = q.status ?? (q.scope === 'active' ? { $in: ACTIVE } : { $nin: ACTIVE });
    }
    const rows = await this.deliveries
      .find(filter)
      .select('-handoverCodeHash -statusHistory')
      .populate('sellerId', 'businessName contact.phone')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    // Before acceptance a rider only sees the area, not the customer's exact address and phone.
    const items = rows.map((r) =>
      q.scope === 'available'
        ? { ...r, dropoffAddress: { city: r.dropoffAddress?.city, district: r.dropoffAddress?.district, sector: r.dropoffAddress?.sector } }
        : r,
    );
    return toPage(items as any, q.limit);
  }

  async getForRider(user: AuthUser, id: string) {
    const d = await this.deliveries.findOne({ _id: id, riderId: new Types.ObjectId(user.id) }).select('-handoverCodeHash').populate('sellerId', 'businessName contact.phone address').lean();
    if (!d) throw new NotFoundException({ code: 'DELIVERY_NOT_FOUND', message: 'Delivery not found' });
    const sub = await this.subOrders.findById(d.subOrderId).select('subOrderNumber items.name items.quantity total currency').lean();
    return { ...d, subOrder: sub };
  }

  async accept(user: AuthUser, id: string, meta: RequestMeta) {
    const { sellerId } = await this.riderScope(user);
    const filter: Record<string, unknown> = { _id: id, status: DeliveryStatus.PENDING, riderId: null, mode: 'in_house' };
    if (sellerId) filter.sellerId = sellerId;
    const d = await this.deliveries.findOneAndUpdate(
      filter,
      { $set: { riderId: new Types.ObjectId(user.id), status: DeliveryStatus.ASSIGNED }, $push: { statusHistory: { status: DeliveryStatus.ASSIGNED, at: new Date(), by: new Types.ObjectId(user.id) } } },
      { new: true },
    );
    if (!d) throw new ConflictException({ code: 'DELIVERY_TAKEN', message: 'This delivery is no longer available' });
    await this.audit.log({ action: 'delivery.accept', actorId: user.id, entityType: 'delivery', entityId: d._id, meta });
    return this.getForRider(user, id);
  }

  async riderAction(user: AuthUser, id: string, action: string, reason: string | undefined, meta: RequestMeta) {
    const t = RIDER_TRANSITIONS[action];
    if (!t) throw new UnprocessableEntityException({ code: 'INVALID_ACTION', message: 'Unknown action' });
    if (action === 'failed' && !reason) throw new UnprocessableEntityException({ code: 'REASON_REQUIRED', message: 'Explain why the delivery failed' });
    let code: string | undefined;
    let subId: Types.ObjectId | undefined;
    await this.tx.run(async (session) => {
      code = undefined;
      const d = await this.deliveries.findOneAndUpdate(
        { _id: id, riderId: new Types.ObjectId(user.id), status: { $in: t.from } },
        {
          $set: { status: t.to, ...(action === 'failed' ? { failureReason: reason } : {}) },
          ...(action === 'failed' ? { $inc: { attempts: 1 } } : {}),
          $push: { statusHistory: { status: t.to, at: new Date(), by: new Types.ObjectId(user.id), note: reason } },
        },
        { new: true, session },
      );
      if (!d) throw new ConflictException({ code: 'INVALID_TRANSITION', message: `Cannot mark this delivery "${action}" now` });
      subId = d.subOrderId;
      if (action === 'picked_up') {
        await this.lifecycle.transition(d.subOrderId, OrderStatus.SHIPPED, { by: user.id, note: 'Collected by rider', set: { shippedAt: new Date() } }, session);
        code = await this.fulfillment.issueHandoverCode(d.subOrderId, session);
      }
      if (action === 'failed') {
        // Goods go back to the pharmacy; it can dispatch again (new delivery attempt).
        await this.lifecycle.transition(d.subOrderId, OrderStatus.PROCESSING, { by: user.id, note: `Delivery failed: ${reason}` }, session);
      }
      await this.audit.log({ action: `delivery.${action}`, actorId: user.id, entityType: 'delivery', entityId: d._id, metadata: { reason }, meta }, session);
    });
    if (code && subId) {
      await this.fulfillment.sendHandoverCode(subId, code);
      const sub = await this.subOrders.findById(subId).select('userId orderId subOrderNumber').lean();
      if (sub) await this.notify.notify(sub.userId, 'order.status', { orderId: sub.orderId, subOrderNumber: sub.subOrderNumber, statusLabel: 'out for delivery' });
    }
    return this.getForRider(user, id);
  }

  async updateLocation(user: AuthUser, id: string, location: [number, number]) {
    const r = await this.deliveries.updateOne(
      { _id: id, riderId: new Types.ObjectId(user.id), status: { $in: ACTIVE } },
      { $set: { lastKnownLocation: { type: 'Point', coordinates: location }, lastLocationAt: new Date() } },
    );
    if (!r.matchedCount) throw new NotFoundException({ code: 'DELIVERY_NOT_FOUND', message: 'No active delivery' });
    return { ok: true };
  }

  async uploadProof(user: AuthUser, id: string, file: UploadedBinary) {
    const d = await this.deliveries.findOne({ _id: id, riderId: new Types.ObjectId(user.id), status: { $in: [...ACTIVE, DeliveryStatus.DELIVERED] } }).lean();
    if (!d) throw new NotFoundException({ code: 'DELIVERY_NOT_FOUND', message: 'Delivery not found' });
    const stored = await this.storage.upload('private', `pod/${d._id}`, file, ['image/jpeg', 'image/png', 'image/webp'], 6 * 1024 * 1024);
    await this.deliveries.updateOne({ _id: d._id }, { $set: { 'proofOfDelivery.photo': stored, 'proofOfDelivery.type': 'photo' } });
    return { ok: true };
  }

  async deliver(user: AuthUser, id: string, input: { handoverCode?: string; receivedBy?: string; cashCollected?: boolean }, meta: RequestMeta) {
    const rider = await this.users.findById(user.id).select('sellerId').lean();
    let subId: Types.ObjectId | undefined;
    await this.tx.run(async (session) => {
      const d = await this.deliveries.findOne({ _id: id, riderId: new Types.ObjectId(user.id), status: { $in: [DeliveryStatus.PICKED_UP, DeliveryStatus.IN_TRANSIT] } }).session(session);
      if (!d) throw new ConflictException({ code: 'INVALID_TRANSITION', message: 'Collect the order before delivering it' });
      await this.fulfillment.verifyHandoverCode(d.subOrderId, input.handoverCode, session);
      await this.deliveries.updateOne(
        { _id: d._id },
        {
          $set: {
            status: DeliveryStatus.DELIVERED,
            'proofOfDelivery.type': d.proofOfDelivery?.photo ? 'photo' : 'otp',
            'proofOfDelivery.receivedBy': input.receivedBy,
            'proofOfDelivery.verifiedAt': new Date(),
          },
          $push: { statusHistory: { status: DeliveryStatus.DELIVERED, at: new Date(), by: new Types.ObjectId(user.id) } },
        },
        { session },
      );
      // Platform riders hand cash to RoPharma; store riders to the store.
      await this.fulfillment.completeHandover(d.subOrderId, { by: user.id, collectedBy: rider?.sellerId ? 'seller' : 'platform', cashCollected: input.cashCollected }, session);
      await this.audit.log({ action: 'delivery.delivered', actorId: user.id, entityType: 'delivery', entityId: d._id, metadata: { cash: !!input.cashCollected }, meta }, session);
      subId = d.subOrderId;
    });
    if (subId) await this.fulfillment.afterDelivered(subId);
    return this.getForRider(user, id);
  }

  // ================================================================ staff / store

  /** Assign a rider: platform staff (any platform rider) or a store owner (its own riders). */
  async assign(user: AuthUser, id: string, riderId: string, meta: RequestMeta) {
    const d = await this.deliveries.findById(id).lean();
    if (!d) throw new NotFoundException({ code: 'DELIVERY_NOT_FOUND', message: 'Delivery not found' });
    const isStaff = user.permissions.has(Permission.DELIVERIES_MANAGE);
    if (!isStaff && (!user.sellerId || d.sellerId.toString() !== user.sellerId)) throw new NotFoundException({ code: 'DELIVERY_NOT_FOUND', message: 'Delivery not found' });
    const rider = await this.users.findOne({ _id: riderId, role: Role.RIDER, status: UserStatus.ACTIVE }).select('sellerId firstName').lean();
    if (!rider) throw new UnprocessableEntityException({ code: 'RIDER_NOT_FOUND', message: 'Rider not found or inactive' });
    if (rider.sellerId && rider.sellerId.toString() !== d.sellerId.toString()) throw new UnprocessableEntityException({ code: 'RIDER_OTHER_STORE', message: 'This rider works for another store' });
    if (!isStaff && !rider.sellerId) throw new ForbiddenException({ code: 'PLATFORM_RIDER', message: 'Only RoPharma staff can assign platform riders' });
    const updated = await this.deliveries.findOneAndUpdate(
      { _id: id, status: { $in: [DeliveryStatus.PENDING, DeliveryStatus.ASSIGNED] } },
      { $set: { riderId: rider._id, status: DeliveryStatus.ASSIGNED }, $push: { statusHistory: { status: DeliveryStatus.ASSIGNED, at: new Date(), by: new Types.ObjectId(user.id), note: 'Assigned' } } },
      { new: true },
    );
    if (!updated) throw new ConflictException({ code: 'INVALID_TRANSITION', message: 'Delivery already collected' });
    await this.audit.log({ action: 'delivery.assign', actorId: user.id, entityType: 'delivery', entityId: d._id, metadata: { riderId }, meta });
    const sub = await this.subOrders.findById(d.subOrderId).select('subOrderNumber').lean();
    const seller = await this.sellers.findById(d.sellerId).select('businessName').lean();
    await this.notify.notify(rider._id, 'delivery.assigned', { deliveryId: d._id, subOrderNumber: sub?.subOrderNumber, pickup: seller?.businessName });
    return updated.toObject();
  }

  async adminList(q: { status?: string; limit: number; cursor?: string }, sellerId?: string) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    if (sellerId) filter.sellerId = new Types.ObjectId(sellerId);
    const rows = await this.deliveries
      .find(filter)
      .select('-handoverCodeHash')
      .populate('riderId', 'firstName lastName phone')
      .populate('sellerId', 'businessName')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows as any, q.limit);
  }

  async listRiders(user: AuthUser) {
    const isStaff = user.permissions.has(Permission.DELIVERIES_MANAGE);
    const filter: Record<string, unknown> = { role: Role.RIDER, status: UserStatus.ACTIVE };
    if (!isStaff) filter.sellerId = user.sellerId ? new Types.ObjectId(user.sellerId) : null;
    const riders = await this.users.find(filter).select('firstName lastName phone sellerId').limit(200).lean();
    const busy = await this.deliveries.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { riderId: { $in: riders.map((r) => r._id) }, status: { $in: ACTIVE } } },
      { $group: { _id: '$riderId', n: { $sum: 1 } } },
    ]);
    const load = new Map(busy.map((b) => [b._id.toString(), b.n]));
    return riders.map((r) => ({ ...r, activeDeliveries: load.get(r._id.toString()) ?? 0 }));
  }

  // ================================================================ customer tracking

  async trackOrder(userId: string, orderId: string) {
    const owned = await this.orders.exists({ _id: orderId, userId: new Types.ObjectId(userId) });
    if (!owned) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const list = await this.deliveries
      .find({ orderId: new Types.ObjectId(orderId) })
      .select('subOrderId status statusHistory eta lastKnownLocation lastLocationAt mode courier riderId scheduledFor')
      .populate('riderId', 'firstName phone')
      .lean();
    return list.map((d) => ({
      ...d,
      // Live location only while the parcel is on its way.
      lastKnownLocation: [DeliveryStatus.PICKED_UP, DeliveryStatus.IN_TRANSIT].includes(d.status as any) ? d.lastKnownLocation : undefined,
    }));
  }
}
