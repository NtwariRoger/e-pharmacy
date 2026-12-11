import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ProductStatus, SellerStatus } from '@ropharma/shared';
import { z } from 'zod';
import { sellerDecisionSchema } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { escapeRegex } from '../../common/geo';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Product } from '../../database/schemas/product.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { User } from '../../database/schemas/user.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { SellersService } from '../sellers/sellers.service';
import { StorageService } from '../storage/storage.service';
import { WalletService } from '../wallet/wallet.service';

type Decision = z.infer<typeof sellerDecisionSchema>;

const NEXT: Record<Decision['decision'], { from: string[]; to: string }> = {
  approve: { from: [SellerStatus.PENDING_REVIEW], to: SellerStatus.APPROVED },
  reject: { from: [SellerStatus.PENDING_REVIEW], to: SellerStatus.REJECTED },
  suspend: { from: [SellerStatus.APPROVED, SellerStatus.PENDING_REVIEW], to: SellerStatus.SUSPENDED },
  reinstate: { from: [SellerStatus.SUSPENDED], to: SellerStatus.APPROVED },
};

/** Seller verification (KYC / licence review) and store suspension, for compliance staff. */
@Injectable()
export class AdminSellersService {
  constructor(
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    private readonly sellersSvc: SellersService,
    private readonly storage: StorageService,
    private readonly wallet: WalletService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  async list(q: { status?: string; q?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    if (q.q) filter.businessName = { $regex: escapeRegex(q.q), $options: 'i' };
    const rows = await this.sellers
      .find(filter)
      .select('businessName slug type status submittedAt license.number license.expiresAt address.city rating createdAt commissionBps')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async get(user: AuthUser, id: string, meta: RequestMeta) {
    const s = await this.sellers.findById(id).lean();
    if (!s) throw new NotFoundException({ code: 'STORE_NOT_FOUND', message: 'Store not found' });
    const owner = await this.users.findById(s.ownerUserId).select('firstName lastName email phone status createdAt').lean();
    const staff = await this.users.find({ sellerId: s._id }).select('firstName lastName role status').lean();
    const documents = await Promise.all(
      s.kycDocuments.map(async (d) => ({ _id: d._id, type: d.type, status: d.status, note: d.note, mimeType: d.file.mimeType, url: await this.storage.signedUrl(d.file.key) })),
    );
    const wallets = await this.wallet.findSellerWallets(s._id);
    const products = await this.products.aggregate([{ $match: { sellerId: s._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    await this.audit.log({ action: 'seller.kyc_view', actorId: user.id, actorRole: user.role, entityType: 'seller', entityId: s._id, meta });
    return { ...this.sellersSvc.present(s), kycDocuments: documents, owner, staff, wallets, productsByStatus: products };
  }

  async decide(user: AuthUser, id: string, input: Decision, meta: RequestMeta) {
    await this.apply(user.id, user.role, id, input, meta);
    return this.get(user, id, meta);
  }

  /** actorId undefined = system (licence sweep job). */
  private async apply(actorId: string | undefined, actorRole: string | undefined, id: string, input: Decision, meta: RequestMeta) {
    const rule = NEXT[input.decision];
    const s = await this.tx.run(async (session) => {
      const set: Record<string, unknown> = {
        status: rule.to,
        statusReason: input.reason,
        reviewedBy: actorId ? new Types.ObjectId(actorId) : undefined,
        reviewedAt: new Date(),
      };
      if (input.commissionBps !== undefined) set.commissionBps = input.commissionBps;
      const updated = await this.sellers.findOneAndUpdate({ _id: id, status: { $in: rule.from } }, { $set: set }, { new: true, session });
      if (!updated) throw new ConflictException({ code: 'INVALID_TRANSITION', message: `Cannot ${input.decision} a store in this state` });
      for (const d of input.documents ?? []) {
        await this.sellers.updateOne(
          { _id: updated._id, 'kycDocuments._id': new Types.ObjectId(d.id) },
          { $set: { 'kycDocuments.$.status': d.status, 'kycDocuments.$.note': d.note } },
          { session },
        );
      }
      if (input.decision === 'approve') {
        // Accept all still-pending documents on approval.
        await this.sellers.updateOne({ _id: updated._id }, { $set: { 'kycDocuments.$[d].status': 'accepted' } }, { arrayFilters: [{ 'd.status': 'pending' }], session });
        await this.wallet.sellerWallet(updated._id, 'RWF', session);
      }
      if (input.decision === 'suspend') {
        await this.products.updateMany(
          { sellerId: updated._id, status: ProductStatus.ACTIVE },
          { $set: { status: ProductStatus.SUSPENDED, suspendedWithSeller: true } },
          { session },
        );
      }
      if (input.decision === 'reinstate') {
        await this.products.updateMany(
          { sellerId: updated._id, status: ProductStatus.SUSPENDED, suspendedWithSeller: true },
          { $set: { status: ProductStatus.ACTIVE }, $unset: { suspendedWithSeller: 1 } },
          { session },
        );
      }
      await this.audit.log(
        {
          action: `seller.${input.decision}`,
          actorId,
          actorRole,
          entityType: 'seller',
          entityId: updated._id,
          metadata: { reason: input.reason, commissionBps: input.commissionBps, documents: input.documents?.length ?? 0 },
          meta,
        },
        session,
      );
      return updated;
    });
    await this.notify.notify(s.ownerUserId, 'seller.status', { businessName: s.businessName, status: rule.to.replace('_', ' '), reason: input.reason ?? '' });
  }

  /** Job: licences expiring in ≤30 days (reminder) or expired (suspend). */
  async licenceSweep() {
    const now = new Date();
    const soon = new Date(now.getTime() + 30 * 86_400_000);
    const expiring = await this.sellers.find({ status: SellerStatus.APPROVED, 'license.expiresAt': { $gte: now, $lte: soon } }).select('ownerUserId businessName license.expiresAt').lean();
    for (const s of expiring) {
      await this.notify.notify(s.ownerUserId, 'seller.status', {
        businessName: s.businessName,
        status: 'approved',
        reason: `Your licence expires on ${s.license?.expiresAt?.toISOString().slice(0, 10)}. Upload the renewed licence to avoid suspension.`,
      });
    }
    const expired = await this.sellers.find({ status: SellerStatus.APPROVED, 'license.expiresAt': { $lt: now } }).select('_id').lean();
    for (const s of expired) {
      await this.apply(undefined, 'system', s._id.toString(), { decision: 'suspend', reason: 'Licence expired' }, {}).catch(() => undefined);
    }
    return { reminded: expiring.length, suspended: expired.length };
  }
}
