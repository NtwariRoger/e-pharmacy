import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import {
  convertMinor,
  CurrencyCode,
  formatMoney,
  InitiatePaymentInput,
  OrderStatus,
  PaymentProvider,
  PaymentStatus,
  Permission,
  TransactionType,
} from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { env, simulatorEnabled } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { Payment, PaymentDocument } from '../../database/schemas/payment.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { Transaction } from '../../database/schemas/transaction.schema';
import { User } from '../../database/schemas/user.schema';
import { WebhookEvent } from '../../database/schemas/webhook-event.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { QueueService } from '../queue/queue.service';
import { SettingsService } from '../settings/settings.service';
import { sanitize } from './gateways/http';
import { GatewayRegistry } from './gateways/registry';
import { GatewayError, GatewayStatus, PaymentGateway, WebhookInput, WebhookSignatureError } from './gateways/types';

const POLLED: string[] = [PaymentProvider.MTN_MOMO, PaymentProvider.AIRTEL_MONEY, PaymentProvider.FLUTTERWAVE, PaymentProvider.STRIPE, PaymentProvider.PAYPAL];
const OPEN = [PaymentStatus.PENDING, PaymentStatus.PROCESSING];

export interface Outcome {
  status: GatewayStatus;
  amount?: number;
  currency?: string;
  providerReference?: string;
  failureReason?: string;
  providerData?: Record<string, unknown>;
  eventId?: string;
  source: 'webhook' | 'poll' | 'return' | 'simulator';
}

@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly logger = new Logger('Payments');

  constructor(
    @InjectModel(ModelName.Payment) private readonly payments: Model<Payment>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Transaction) private readonly transactions: Model<Transaction>,
    @InjectModel(ModelName.WebhookEvent) private readonly webhookEvents: Model<WebhookEvent>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly registry: GatewayRegistry,
    private readonly lifecycle: OrderLifecycleService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
  ) {}

  async onModuleInit() {
    await this.queue.every('payments', 'poll-pending', 30_000, async () => {
      const n = await this.pollPending();
      if (n) this.logger.log(`Polled ${n} pending payment(s)`);
    });
  }

  // ================================================================ initiate

  async initiate(user: AuthUser, input: InitiatePaymentInput, meta: RequestMeta) {
    const uid = new Types.ObjectId(user.id);
    const order = await this.orders.findOne({ _id: input.orderId, userId: uid }).lean();
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    if (order.paymentStatus === PaymentStatus.SUCCESSFUL) throw new ConflictException({ code: 'ALREADY_PAID', message: 'This order is already paid' });
    if (order.status !== OrderStatus.AWAITING_PAYMENT) {
      throw new ConflictException({ code: 'ORDER_NOT_PAYABLE', message: 'This order cannot be paid online (cancelled or cash on delivery)' });
    }
    if (order.reservationExpiresAt && order.reservationExpiresAt.getTime() < Date.now()) {
      throw new ConflictException({ code: 'RESERVATION_EXPIRED', message: 'The time to pay this order has passed. Please order again.' });
    }

    // Double-click / retry: reuse the open attempt for the same provider.
    const open = await this.payments
      .findOne({ orderId: order._id, provider: input.provider, status: { $in: OPEN }, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 })
      .lean();
    if (open) return this.publicView(open, true);

    const gateway = await this.registry.get(input.provider as PaymentProvider);
    const charge = await this.chargeAmount(gateway, order.grandTotal, order.currency);
    const u = await this.users.findById(uid).select('phone email firstName lastName').lean();
    const phone = input.phone ?? u?.phone ?? undefined;
    if ((input.provider === 'mtn_momo' || input.provider === 'airtel_money') && !phone) {
      throw new UnprocessableEntityException({ code: 'PHONE_REQUIRED', message: 'Enter the mobile money number to charge' });
    }
    const returnUrl = this.safeReturnUrl(input.returnUrl, order._id.toString());

    const now = new Date();
    const expiresAt = new Date(now.getTime() + env().PAYMENT_TIMEOUT_MINUTES * 60_000);
    const idempotencyKey = randomUUID();
    const payment = await this.payments.create({
      orderId: order._id,
      userId: uid,
      provider: input.provider,
      method: input.provider === 'mtn_momo' || input.provider === 'airtel_money' ? 'mobile_money' : input.provider === 'paypal' ? 'paypal_account' : 'card',
      amount: order.grandTotal,
      currency: order.currency,
      status: PaymentStatus.PENDING,
      idempotencyKey,
      payer: { phone, email: u?.email ?? undefined },
      expiresAt,
      nextPollAt: new Date(now.getTime() + 20_000),
      providerData: { charge, simulated: this.registry.isSimulated(gateway) },
    });
    await this.transactions.create({
      type: TransactionType.CHARGE,
      provider: input.provider,
      direction: 'in',
      amount: charge.amount,
      currency: charge.currency,
      status: PaymentStatus.PENDING,
      paymentId: payment._id,
      orderId: order._id,
      idempotencyKey: `charge:${idempotencyKey}`,
    });

    let result;
    try {
      result = await gateway.initiate({
        paymentId: payment._id.toString(),
        idempotencyKey,
        amount: charge.amount,
        currency: charge.currency,
        orderNumber: order.orderNumber,
        description: `RoPharma order ${order.orderNumber}`,
        phone,
        email: u?.email ?? undefined,
        customerName: u ? `${u.firstName} ${u.lastName}` : undefined,
        returnUrl,
        cancelUrl: `${env().APP_URL}/orders/${order._id}?payment=cancelled`,
      });
    } catch (err) {
      const reason = err instanceof GatewayError ? err.message : 'Gateway error';
      this.logger.warn(`Initiate ${input.provider} failed: ${(err as Error).message} ${JSON.stringify((err as GatewayError).details ?? '')}`);
      await this.applyOutcome(payment._id, { status: 'failed', failureReason: reason, source: 'return' });
      throw new BadGatewayException({ code: 'PAYMENT_GATEWAY_ERROR', message: 'The payment provider could not start the payment. Try again or choose another method.' });
    }

    await this.payments.updateOne(
      { _id: payment._id },
      {
        $set: {
          providerReference: result.providerReference,
          status: result.status === 'processing' ? PaymentStatus.PROCESSING : PaymentStatus.PENDING,
          'providerData.redirectUrl': result.redirectUrl,
          'providerData.instructions': result.instructions,
          ...(result.providerData ? Object.fromEntries(Object.entries(sanitize(result.providerData) as object).map(([k, v]) => [`providerData.${k}`, v])) : {}),
        },
      },
    );
    if (result.providerReference) {
      await this.transactions.updateOne({ paymentId: payment._id, type: TransactionType.CHARGE }, { $set: { providerReference: result.providerReference } });
    }
    // Keep the stock reserved while the customer approves the payment.
    if (order.reservationExpiresAt && order.reservationExpiresAt < expiresAt) {
      await this.orders.updateOne({ _id: order._id, status: OrderStatus.AWAITING_PAYMENT }, { $set: { reservationExpiresAt: expiresAt, paymentProvider: input.provider } });
    }
    await this.audit.log({ action: 'payment.initiate', actorId: user.id, entityType: 'payment', entityId: payment._id, metadata: { provider: input.provider, orderId: order._id }, meta });

    if (result.status === 'failed') {
      await this.applyOutcome(payment._id, { status: 'failed', failureReason: 'Rejected by provider', source: 'return' });
    }
    const fresh = await this.payments.findById(payment._id).lean();
    return { ...this.publicView(fresh!, false), clientSecret: result.clientSecret };
  }

  /** Gateways that can't charge the order currency (PayPal + RWF) get a converted amount. */
  private async chargeAmount(gateway: PaymentGateway, amount: number, currency: string) {
    if (gateway.currencies === 'any' || gateway.currencies.includes(currency)) return { amount, currency };
    const target = gateway.currencies[0] as CurrencyCode;
    const rates = await this.settings.get('currency.rates');
    const converted = convertMinor(amount, currency as CurrencyCode, target, rates);
    if (!converted) {
      throw new UnprocessableEntityException({ code: 'CURRENCY_NOT_SUPPORTED', message: `This payment method needs ${target}; no exchange rate is configured` });
    }
    return { amount: converted, currency: target, fxRate: rates[target] };
  }

  /** Only allow return URLs on our own web app (open-redirect protection). */
  private safeReturnUrl(url: string | undefined, orderId: string) {
    const fallback = `${env().APP_URL}/orders/${orderId}?payment=return`;
    if (!url) return fallback;
    try {
      return new URL(url).origin === new URL(env().APP_URL).origin ? url : fallback;
    } catch {
      return fallback;
    }
  }

  private publicView(p: Payment & { _id: Types.ObjectId }, reused: boolean) {
    const data = (p.providerData ?? {}) as Record<string, any>;
    return {
      paymentId: p._id,
      orderId: p.orderId,
      provider: p.provider,
      status: p.status,
      amount: p.amount,
      currency: p.currency,
      charge: data.charge,
      redirectUrl: data.redirectUrl,
      instructions: data.instructions,
      publishableKey: data.publishableKey,
      simulated: !!data.simulated,
      expiresAt: p.expiresAt,
      failureReason: p.failureReason,
      reused,
    };
  }

  // ================================================================ outcome

  /**
   * Apply a provider result to a payment exactly once. The payment row is moved out of
   * pending/processing with a conditional update inside the transaction, so a webhook and the
   * poller racing on the same payment can't both credit the order.
   */
  async applyOutcome(paymentId: Types.ObjectId, o: Outcome): Promise<void> {
    if (o.status === 'pending' || o.status === 'processing') {
      if (o.providerReference) await this.payments.updateOne({ _id: paymentId, providerReference: { $exists: false } }, { $set: { providerReference: o.providerReference } });
      return;
    }
    let refundLateOrder: { orderId: Types.ObjectId } | undefined;
    let notifyPaid: { orderId: Types.ObjectId } | undefined;

    await this.tx.run(async (session) => {
      const payment = await this.payments.findOne({ _id: paymentId, status: { $in: OPEN } }).session(session);
      if (!payment) return; // already final: duplicate event
      const charge = ((payment.providerData ?? {}) as any).charge ?? { amount: payment.amount, currency: payment.currency };
      const card = o.providerData as { cardBrand?: string; cardLast4?: string } | undefined;

      if (o.status === 'successful') {
        // Never trust an amount that disagrees with what we asked for.
        if ((o.amount !== undefined && o.amount !== charge.amount) || (o.currency && o.currency.toUpperCase() !== charge.currency)) {
          payment.status = PaymentStatus.PROCESSING;
          payment.failureCode = 'AMOUNT_MISMATCH';
          payment.failureReason = `Provider reported ${o.amount} ${o.currency}, expected ${charge.amount} ${charge.currency}`;
          await payment.save({ session });
          await this.audit.log({ action: 'payment.amount_mismatch', outcome: 'failure', entityType: 'payment', entityId: payment._id, metadata: { reported: o.amount, expected: charge.amount, source: o.source } }, session);
          return;
        }
        payment.status = PaymentStatus.SUCCESSFUL;
        payment.succeededAt = new Date();
        if (o.providerReference && !payment.providerReference) payment.providerReference = o.providerReference;
        if (card?.cardLast4) payment.payer = { ...(payment.payer ?? {}), cardBrand: card.cardBrand, cardLast4: card.cardLast4 } as any;
        payment.providerData = { ...((payment.providerData as object) ?? {}), ...((sanitize(o.providerData ?? {}) as object) ?? {}) };
        await payment.save({ session });
        await this.transactions.updateOne(
          { paymentId: payment._id, type: TransactionType.CHARGE },
          { $set: { status: PaymentStatus.SUCCESSFUL, providerReference: payment.providerReference }, ...(o.eventId ? { $addToSet: { webhookEventIds: o.eventId } } : {}) },
          { session },
        );

        const order = await this.orders.findById(payment.orderId).session(session);
        if (!order) return;
        if (order.status !== OrderStatus.AWAITING_PAYMENT || order.paymentStatus === PaymentStatus.SUCCESSFUL) {
          // Paid too late (reservation expired → order cancelled) or paid twice: refund this payment.
          refundLateOrder = { orderId: order._id };
          await this.audit.log({ action: 'payment.late_or_duplicate', entityType: 'payment', entityId: payment._id, metadata: { orderStatus: order.status } }, session);
          return;
        }
        await this.lifecycle.markOrderPaid(order._id, payment._id, session);
        await this.orders.updateOne({ _id: order._id }, { $set: { paymentProvider: payment.provider } }, { session });
        await this.audit.log({ action: 'payment.succeeded', entityType: 'payment', entityId: payment._id, metadata: { orderId: order._id, source: o.source } }, session);
        notifyPaid = { orderId: order._id };
      } else {
        payment.status = o.status === 'cancelled' ? PaymentStatus.CANCELLED : PaymentStatus.FAILED;
        payment.failureReason = o.failureReason?.slice(0, 1000) ?? 'Payment was not completed';
        await payment.save({ session });
        await this.transactions.updateOne({ paymentId: payment._id, type: TransactionType.CHARGE }, { $set: { status: payment.status } }, { session });
        await this.orders.updateOne(
          { _id: payment.orderId, paymentStatus: { $ne: PaymentStatus.SUCCESSFUL } },
          { $set: { paymentStatus: PaymentStatus.FAILED } },
          { session },
        );
        await this.audit.log({ action: 'payment.failed', outcome: 'failure', entityType: 'payment', entityId: payment._id, metadata: { reason: payment.failureReason, source: o.source } }, session);
      }
    });

    // Side effects after commit.
    if (notifyPaid) await this.afterPaid(notifyPaid.orderId);
    if (refundLateOrder) {
      await this.queue.enqueue('payments', 'refund-orphan', { paymentId: paymentId.toString() }, { jobId: `orphan:${paymentId}` });
    }
    if (o.status === 'failed' || o.status === 'cancelled') {
      const p = await this.payments.findById(paymentId).select('userId orderId').lean();
      const order = p && (await this.orders.findById(p.orderId).select('orderNumber reservationExpiresAt').lean());
      if (p && order) {
        await this.notify.notify(p.userId, 'payment.failed', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          expiresAt: order.reservationExpiresAt?.toISOString().slice(11, 16) ?? '',
        });
      }
    }
  }

  private async afterPaid(orderId: Types.ObjectId) {
    const order = await this.orders.findById(orderId).select('userId orderNumber grandTotal currency requiresPrescription prescriptionIds').lean();
    if (!order) return;
    const total = formatMoney(order.grandTotal, order.currency as CurrencyCode);
    await this.notify.notify(order.userId, 'order.paid', { orderId, orderNumber: order.orderNumber, total });
    const subs = await this.subOrders.find({ orderId }).select('sellerId subOrderNumber total currency status prescriptionId').lean();
    for (const s of subs) {
      await this.notify.notifySeller(s.sellerId, 'seller.new_order', {
        subOrderId: s._id,
        subOrderNumber: s.subOrderNumber,
        total: formatMoney(s.total, s.currency as CurrencyCode),
      });
      if (s.status === OrderStatus.AWAITING_RX) {
        if (s.prescriptionId) await this.notify.notifySeller(s.sellerId, 'seller.rx_pending', { subOrderNumber: s.subOrderNumber }, ['pharmacist']);
        else await this.notify.notify(order.userId, 'rx.required', { orderId, orderNumber: order.orderNumber });
      }
    }
  }

  // ================================================================ webhooks

  async handleWebhook(provider: PaymentProvider, input: WebhookInput) {
    const gateway = this.registry.realGateway(provider);
    if (!gateway) throw new NotFoundException({ code: 'UNKNOWN_PROVIDER', message: 'Unknown provider' });
    let event;
    try {
      event = await gateway.parseWebhook(input);
    } catch (err) {
      if (err instanceof WebhookSignatureError) {
        await this.audit.log({ action: 'payment.webhook_rejected', outcome: 'failure', metadata: { provider, reason: err.message } });
        throw new UnauthorizedException({ code: 'BAD_SIGNATURE', message: 'Invalid webhook signature' });
      }
      throw err;
    }
    if (!event) return { received: true, ignored: true };

    // Duplicate-delivery guard: the unique (provider, eventId) insert wins exactly once.
    try {
      await this.webhookEvents.create({ provider, eventId: event.eventId, type: event.type, payload: sanitize(input.body) });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return { received: true, duplicate: true };
      throw err;
    }

    try {
      if (event.kind !== 'payment') {
        await this.webhookEvents.updateOne({ provider, eventId: event.eventId }, { $set: { outcome: 'ignored' } });
        return { received: true };
      }
      const or: Record<string, unknown>[] = [];
      if (event.idempotencyKey) or.push({ idempotencyKey: event.idempotencyKey });
      if (event.providerReference) or.push({ provider, providerReference: event.providerReference });
      const payment = or.length ? await this.payments.findOne({ $or: or }).select('_id').lean() : null;
      if (!payment) {
        await this.webhookEvents.updateOne({ provider, eventId: event.eventId }, { $set: { outcome: 'ignored', error: 'payment not found' } });
        return { received: true, ignored: true };
      }
      await this.webhookEvents.updateOne({ provider, eventId: event.eventId }, { $set: { paymentId: payment._id } });
      await this.applyOutcome(payment._id, { ...event, source: 'webhook' });
      return { received: true };
    } catch (err) {
      // Let the provider retry: forget the event so the retry is processed.
      await this.webhookEvents.deleteOne({ provider, eventId: event.eventId });
      throw err;
    }
  }

  // ================================================================ customer actions

  async getForUser(user: AuthUser, paymentId: string) {
    const p = await this.payments.findOne({ _id: paymentId, userId: new Types.ObjectId(user.id) }).lean();
    if (!p) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    return this.publicView(p, false);
  }

  /**
   * "I've paid" / return from a hosted page: ask the provider now instead of waiting for the
   * webhook. PayPal payments are captured here.
   */
  async refresh(user: AuthUser, paymentId: string) {
    const p = await this.payments.findOne({ _id: paymentId, userId: new Types.ObjectId(user.id) }).lean();
    if (!p) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    if (OPEN.includes(p.status as any) && !((p.providerData ?? {}) as any).simulated) await this.checkWithProvider(p, 'return');
    return this.getForUser(user, paymentId);
  }

  /** Development / test only: finish a simulated payment. */
  async simulate(user: AuthUser, paymentId: string, outcome: 'successful' | 'failed', amountOverride?: number) {
    if (!simulatorEnabled()) throw new ForbiddenException({ code: 'SIMULATOR_DISABLED', message: 'Simulator is disabled' });
    const p = await this.payments.findById(paymentId).lean();
    if (!p) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    const isOwner = p.userId.toString() === user.id;
    if (!isOwner && !user.permissions.has(Permission.REFUNDS_MANAGE)) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    if (!((p.providerData ?? {}) as any).simulated) throw new ConflictException({ code: 'NOT_SIMULATED', message: 'This payment goes through a real provider' });
    const charge = ((p.providerData ?? {}) as any).charge ?? { amount: p.amount, currency: p.currency };
    await this.applyOutcome(p._id, {
      status: outcome,
      amount: amountOverride ?? charge.amount,
      currency: charge.currency,
      providerReference: p.providerReference ?? `sim_${p.idempotencyKey}`,
      failureReason: outcome === 'failed' ? 'Declined (simulator)' : undefined,
      eventId: `sim:${p._id}:${outcome}`,
      source: 'simulator',
    });
    return this.getForUser({ ...user, id: p.userId.toString() }, paymentId);
  }

  // ================================================================ polling / reconciliation

  private async checkWithProvider(p: Payment & { _id: Types.ObjectId }, source: Outcome['source']) {
    const gateway = this.registry.realGateway(p.provider as PaymentProvider);
    if (!gateway || !(await gateway.isConfigured())) return;
    try {
      const r =
        source === 'return' && gateway.complete && p.providerReference
          ? await gateway.complete({ idempotencyKey: p.idempotencyKey, providerReference: p.providerReference })
          : await gateway.query({ idempotencyKey: p.idempotencyKey, providerReference: p.providerReference ?? undefined });
      await this.applyOutcome(p._id, { ...r, source });
    } catch (err) {
      this.logger.warn(`Status check ${p.provider} ${p._id} failed: ${(err as Error).message}`);
    }
  }

  /** Job: ask providers about pending payments (lost callbacks), expire stale ones. */
  async pollPending(): Promise<number> {
    const now = new Date();
    // Expired without an answer → failed (the reservation job then frees the stock).
    const stale = await this.payments.find({ status: { $in: OPEN }, expiresAt: { $lte: now } }).select('_id provider idempotencyKey providerReference providerData').limit(100).lean();
    for (const p of stale) {
      // One last check before giving up.
      if (!((p.providerData ?? {}) as any).simulated) await this.checkWithProvider(p as any, 'poll');
      await this.applyOutcome(p._id, { status: 'failed', failureReason: 'Payment timed out', source: 'poll' });
    }
    const due = await this.payments
      .find({ status: { $in: OPEN }, provider: { $in: POLLED }, nextPollAt: { $lte: now }, 'providerData.simulated': { $ne: true } })
      .limit(50)
      .lean();
    for (const p of due) {
      const attempts = (p.pollAttempts ?? 0) + 1;
      await this.payments.updateOne(
        { _id: p._id },
        { $set: { nextPollAt: new Date(now.getTime() + Math.min(15_000 * 2 ** attempts, 600_000)) }, $inc: { pollAttempts: 1 } },
      );
      await this.checkWithProvider(p, 'poll');
    }
    return stale.length + due.length;
  }

  // ================================================================ admin

  async adminList(q: { status?: string; provider?: string; orderId?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    if (q.provider) filter.provider = q.provider;
    if (q.orderId) filter.orderId = new Types.ObjectId(q.orderId);
    const rows = await this.payments.find(filter).sort({ createdAt: -1, _id: -1 }).limit(q.limit + 1).lean();
    return toPage(rows, q.limit);
  }

  async adminGet(id: string) {
    const p = await this.payments.findById(id).lean();
    if (!p) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    const transactions = await this.transactions.find({ paymentId: p._id }).sort({ createdAt: 1 }).lean();
    const events = await this.webhookEvents.find({ paymentId: p._id }).select('-payload').sort({ createdAt: 1 }).lean();
    return { ...p, transactions, webhookEvents: events };
  }

  /** Admin: force a status check with the provider (stuck / mismatch investigations). */
  async adminRecheck(id: string) {
    const p = await this.payments.findById(id).lean();
    if (!p) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    if (OPEN.includes(p.status as any)) await this.checkWithProvider(p, 'poll');
    return this.adminGet(id);
  }

  findPayment(id: Types.ObjectId | string): Promise<PaymentDocument | null> {
    return this.payments.findById(id);
  }
}
