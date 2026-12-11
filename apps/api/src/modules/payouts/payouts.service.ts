import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { CurrencyCode, formatMoney, PaymentProvider, PaymentStatus, PayoutStatus, Role, TransactionType } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { decrypt } from '../../common/crypto/crypto';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Payout } from '../../database/schemas/payout.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { Transaction } from '../../database/schemas/transaction.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { GatewayRegistry } from '../payments/gateways/registry';
import { QueueService } from '../queue/queue.service';
import { SellerContextService } from '../sellers/seller-context.service';
import { SettingsService } from '../settings/settings.service';
import { WalletService } from '../wallet/wallet.service';

const CURRENCY = 'RWF';

/**
 * Seller withdrawals: requested (seller) → approved (finance) → processing (sent to MoMo /
 * Airtel) → paid | failed. Bank transfers are executed outside the platform and confirmed by
 * finance with the bank reference. Money is moved available → reserved at request time, so a
 * seller can never withdraw the same balance twice; failure/rejection returns it.
 * Segregation of duties: the approver can't be the requester (finance staff vs store owner).
 */
@Injectable()
export class PayoutsService implements OnModuleInit {
  private readonly logger = new Logger('Payouts');

  constructor(
    @InjectModel(ModelName.Payout) private readonly payouts: Model<Payout>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.Transaction) private readonly transactions: Model<Transaction>,
    private readonly wallet: WalletService,
    private readonly registry: GatewayRegistry,
    private readonly sellerCtx: SellerContextService,
    private readonly settings: SettingsService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
    private readonly queue: QueueService,
  ) {}

  async onModuleInit() {
    await this.queue.every('payouts', 'poll-processing', 5 * 60_000, async () => {
      await this.pollProcessing();
    });
  }

  // ================================================================ seller

  async request(user: AuthUser, input: { amount: number; payoutMethodId?: string }, idempotencyKey: string | undefined, meta: RequestMeta) {
    const store = await this.sellerCtx.requireApprovedSeller(user);
    const seller = await this.sellers.findById(store._id).select('+payoutMethods.accountNumberEnc').lean();
    if (!seller) throw new NotFoundException({ code: 'NO_STORE', message: 'Store not found' });
    if (seller.ownerUserId.toString() !== user.id) throw new ForbiddenException({ code: 'OWNER_ONLY', message: 'Only the store owner can request payouts' });
    const method = input.payoutMethodId
      ? seller.payoutMethods.find((m) => m._id.toString() === input.payoutMethodId)
      : seller.payoutMethods.find((m) => m.isDefault) ?? seller.payoutMethods[0];
    if (!method) throw new UnprocessableEntityException({ code: 'NO_PAYOUT_METHOD', message: 'Add a payout method first' });
    const min = await this.settings.get('payouts.min_amount');
    if (input.amount < min) throw new UnprocessableEntityException({ code: 'BELOW_MINIMUM', message: `Minimum payout is ${formatMoney(min, CURRENCY)}` });

    const key = idempotencyKey ?? randomUUID();
    const existing = await this.payouts.findOne({ idempotencyKey: key, sellerId: store._id }).lean();
    if (existing) return existing;

    const payout = await this.tx.run(async (session) => {
      const w = await this.wallet.sellerWallet(store._id, CURRENCY, session);
      if (w.isFrozen) throw new ForbiddenException({ code: 'WALLET_FROZEN', message: 'Your wallet is frozen. Contact support.' });
      await this.wallet.settleDue(w._id, CURRENCY, `due_settle:payout:${key}`, session);
      const id = new Types.ObjectId();
      // Throws INSUFFICIENT_BALANCE if available (after dues) is too low.
      await this.wallet.reserveForPayout(w._id, input.amount, id, session);
      const [p] = await this.payouts.create(
        [
          {
            _id: id,
            sellerId: store._id,
            walletId: w._id,
            amount: input.amount,
            currency: CURRENCY,
            destination: {
              type: method.type,
              accountName: method.accountName,
              accountNumberEnc: method.accountNumberEnc,
              accountNumberLast4: method.accountNumberLast4,
              bankName: method.bankName,
              bankCode: method.bankCode,
            },
            status: PayoutStatus.REQUESTED,
            statusHistory: [{ status: PayoutStatus.REQUESTED, at: new Date(), by: new Types.ObjectId(user.id) }],
            requestedBy: new Types.ObjectId(user.id),
            idempotencyKey: key,
          },
        ],
        { session },
      );
      await this.audit.log({ action: 'payout.request', actorId: user.id, entityType: 'payout', entityId: id, metadata: { amount: input.amount, method: method.type }, meta }, session);
      return p;
    });
    await this.notify.notifyStaff([Role.FINANCE], 'payout.requested', { businessName: seller.businessName, amount: formatMoney(input.amount, CURRENCY) });
    return this.present(payout.toObject());
  }

  async listMine(user: AuthUser, q: { status?: string; limit: number; cursor?: string }) {
    const store = await this.sellerCtx.requireSeller(user);
    return this.list({ ...q, sellerId: store._id.toString() });
  }

  async cancelMine(user: AuthUser, id: string, meta: RequestMeta) {
    const store = await this.sellerCtx.requireSeller(user);
    await this.tx.run(async (session) => {
      const p = await this.payouts.findOneAndUpdate(
        { _id: id, sellerId: store._id, status: PayoutStatus.REQUESTED },
        { $set: { status: PayoutStatus.CANCELLED }, $push: { statusHistory: { status: PayoutStatus.CANCELLED, at: new Date(), by: new Types.ObjectId(user.id) } } },
        { new: true, session },
      );
      if (!p) throw new ConflictException({ code: 'NOT_CANCELLABLE', message: 'Only requested payouts can be cancelled' });
      await this.wallet.releasePayout(p.walletId, p.amount, p._id, session);
      await this.audit.log({ action: 'payout.cancel', actorId: user.id, entityType: 'payout', entityId: p._id, meta }, session);
    });
    return { ok: true };
  }

  // ================================================================ finance

  async list(q: { status?: string; sellerId?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    if (q.sellerId) filter.sellerId = new Types.ObjectId(q.sellerId);
    const rows = await this.payouts.find(filter).populate('sellerId', 'businessName slug').sort({ createdAt: -1, _id: -1 }).limit(q.limit + 1).lean();
    return toPage(rows.map((r) => this.present(r)), q.limit);
  }

  async decide(user: AuthUser, id: string, decision: 'approve' | 'reject', reason: string | undefined, meta: RequestMeta) {
    const p0 = await this.payouts.findById(id).lean();
    if (!p0) throw new NotFoundException({ code: 'PAYOUT_NOT_FOUND', message: 'Payout not found' });
    if (p0.requestedBy.toString() === user.id) throw new ForbiddenException({ code: 'FOUR_EYES', message: 'You cannot approve your own payout' });

    if (decision === 'reject') {
      if (!reason) throw new UnprocessableEntityException({ code: 'REASON_REQUIRED', message: 'A reason is required' });
      await this.tx.run(async (session) => {
        const p = await this.payouts.findOneAndUpdate(
          { _id: id, status: PayoutStatus.REQUESTED },
          { $set: { status: PayoutStatus.REJECTED, failureReason: reason }, $push: { statusHistory: { status: PayoutStatus.REJECTED, at: new Date(), by: new Types.ObjectId(user.id), note: reason } } },
          { new: true, session },
        );
        if (!p) throw new ConflictException({ code: 'INVALID_STATE', message: 'Payout is not awaiting approval' });
        await this.wallet.releasePayout(p.walletId, p.amount, p._id, session);
        await this.audit.log({ action: 'payout.reject', actorId: user.id, actorRole: user.role, entityType: 'payout', entityId: p._id, metadata: { reason }, meta }, session);
      });
      await this.notifySeller(id, 'rejected', reason);
      return this.get(id);
    }

    const approved = await this.payouts.findOneAndUpdate(
      { _id: id, status: PayoutStatus.REQUESTED },
      {
        $set: { status: PayoutStatus.APPROVED, approvedBy: new Types.ObjectId(user.id), approvedAt: new Date() },
        $push: { statusHistory: { status: PayoutStatus.APPROVED, at: new Date(), by: new Types.ObjectId(user.id) } },
      },
      { new: true },
    );
    if (!approved) throw new ConflictException({ code: 'INVALID_STATE', message: 'Payout is not awaiting approval' });
    await this.audit.log({ action: 'payout.approve', actorId: user.id, actorRole: user.role, entityType: 'payout', entityId: approved._id, meta });
    if (approved.destination!.type !== 'bank') await this.disburse(approved._id);
    return this.get(id);
  }

  /** Send an approved mobile-money payout through the gateway. */
  private async disburse(id: Types.ObjectId) {
    const p = await this.payouts.findOneAndUpdate(
      { _id: id, status: PayoutStatus.APPROVED },
      { $set: { status: PayoutStatus.PROCESSING }, $push: { statusHistory: { status: PayoutStatus.PROCESSING, at: new Date() } } },
      { new: true },
    ).select('+destination.accountNumberEnc');
    if (!p) return;
    const provider = p.destination!.type === 'mtn_momo' ? PaymentProvider.MTN_MOMO : PaymentProvider.AIRTEL_MONEY;
    try {
      const gw = await this.registry.get(provider);
      if (!gw.disburse) throw new Error('Gateway cannot disburse');
      const r = await gw.disburse({
        idempotencyKey: randomUUID(),
        amount: p.amount,
        currency: p.currency,
        accountNumber: decrypt(p.destination!.accountNumberEnc),
        accountName: p.destination!.accountName,
        note: `RoPharma payout ${p._id.toString().slice(-8)}`,
      });
      await this.payouts.updateOne({ _id: p._id }, { $set: { providerReference: r.providerReference } });
      if (r.status === 'successful') await this.complete(p._id, 'paid', r.providerReference);
      else if (r.status === 'failed') await this.complete(p._id, 'failed', r.providerReference, r.failureReason ?? 'Rejected by provider');
    } catch (err) {
      this.logger.error(`Payout ${p._id} disbursement failed: ${(err as Error).message}`);
      await this.complete(p._id, 'failed', undefined, (err as Error).message.slice(0, 500));
    }
  }

  /** Finance confirms a bank transfer, or the poller/gateway reports the outcome. */
  async complete(id: Types.ObjectId | string, outcome: 'paid' | 'failed', providerReference?: string, reason?: string, by?: string, meta?: RequestMeta) {
    await this.tx.run(async (session) => {
      const status = outcome === 'paid' ? PayoutStatus.PAID : PayoutStatus.FAILED;
      const p = await this.payouts.findOneAndUpdate(
        { _id: id, status: { $in: [PayoutStatus.APPROVED, PayoutStatus.PROCESSING] } },
        {
          $set: { status, providerReference, failureReason: reason, ...(outcome === 'paid' ? { paidAt: new Date() } : {}) },
          $push: { statusHistory: { status, at: new Date(), by: by ? new Types.ObjectId(by) : undefined, note: reason } },
        },
        { new: true, session },
      );
      if (!p) throw new ConflictException({ code: 'INVALID_STATE', message: 'Payout is not approved or processing' });
      if (outcome === 'paid') await this.wallet.settlePayout(p.walletId, p.amount, p._id, session);
      else await this.wallet.releasePayout(p.walletId, p.amount, p._id, session);
      await this.transactions.create(
        [
          {
            type: TransactionType.PAYOUT,
            provider: p.destination!.type === 'bank' ? 'bank_transfer' : p.destination!.type === 'mtn_momo' ? PaymentProvider.MTN_MOMO : PaymentProvider.AIRTEL_MONEY,
            direction: 'out',
            amount: p.amount,
            currency: p.currency,
            status: outcome === 'paid' ? PaymentStatus.SUCCESSFUL : PaymentStatus.FAILED,
            payoutId: p._id,
            idempotencyKey: `payout:${p._id}:${outcome}`,
            providerReference: providerReference ? `${p._id}:${providerReference}` : undefined,
            providerData: { method: p.destination!.type, reason },
          },
        ],
        { session },
      );
      await this.audit.log({ action: `payout.${outcome}`, actorId: by, entityType: 'payout', entityId: p._id, metadata: { providerReference, reason }, meta }, session);
    });
    await this.notifySeller(String(id), outcome, reason);
    return this.get(String(id));
  }

  /** Job: ask MoMo / Airtel about payouts still processing. */
  async pollProcessing() {
    const rows = await this.payouts.find({ status: PayoutStatus.PROCESSING, providerReference: { $exists: true } }).limit(50).lean();
    for (const p of rows) {
      try {
        const provider = p.destination!.type === 'mtn_momo' ? PaymentProvider.MTN_MOMO : PaymentProvider.AIRTEL_MONEY;
        const gw = await this.registry.get(provider);
        if (!gw.disbursementStatus) continue;
        const s = await gw.disbursementStatus({ idempotencyKey: p.providerReference! });
        if (s.status === 'successful') await this.complete(p._id, 'paid', p.providerReference ?? undefined);
        else if (s.status === 'failed') await this.complete(p._id, 'failed', p.providerReference ?? undefined, s.failureReason ?? 'Failed at provider');
      } catch (err) {
        this.logger.warn(`Payout poll ${p._id}: ${(err as Error).message}`);
      }
    }
  }

  async get(id: string) {
    const p = await this.payouts.findById(id).populate('sellerId', 'businessName slug').lean();
    if (!p) throw new NotFoundException({ code: 'PAYOUT_NOT_FOUND', message: 'Payout not found' });
    return this.present(p);
  }

  private async notifySeller(id: string, status: string, reason?: string) {
    const p = await this.payouts.findById(id).select('sellerId amount currency').lean();
    if (!p) return;
    await this.notify.notifySeller(p.sellerId, 'payout.status', { status, amount: formatMoney(p.amount, p.currency as CurrencyCode), reason: reason ?? '' });
  }

  private present<T extends { destination?: unknown }>(p: T): T {
    const { accountNumberEnc: _x, ...dest } = (p.destination ?? {}) as Record<string, unknown>;
    return { ...p, destination: dest };
  }
}
