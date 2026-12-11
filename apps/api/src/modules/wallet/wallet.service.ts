import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { LedgerEntryType, WalletBucket, WalletOwnerType } from '@ropharma/shared';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { LedgerEntry } from '../../database/schemas/ledger-entry.schema';
import { Wallet } from '../../database/schemas/wallet.schema';

type Bucket = (typeof WalletBucket)[keyof typeof WalletBucket];
type RefType = 'sub_order' | 'payment' | 'payout' | 'refund' | 'dispute' | 'manual';

export interface PostingLine {
  walletId: Types.ObjectId;
  bucket: Bucket;
  direction: 'credit' | 'debit';
  amount: number;
  type: LedgerEntryType;
  description?: string;
  /** Also bump lifetime counters. */
  countEarned?: boolean;
  countPaidOut?: boolean;
}

export interface Posting {
  groupId: string;
  refType: RefType;
  refId?: Types.ObjectId;
  createdBy?: Types.ObjectId | string;
  lines: PostingLine[];
}

/** The minimum a sub-order needs for escrow operations. */
export interface EscrowSubOrder {
  _id: Types.ObjectId;
  sellerId: Types.ObjectId;
  currency: string;
  total: number;
  sellerNet: number;
  escrow?: { seller?: number | null; platform?: number | null } | null;
}

/**
 * The ONLY code that changes wallet balances. Every change is a ledger posting: a $inc on the
 * wallet bucket plus an immutable ledgerEntries row with the resulting balance, in the caller's
 * transaction. Debits are conditional ({ bucket: { $gte: amount } }) so a balance can never go
 * negative, even with concurrent requests.
 *
 * Money flow per sub-order (amounts in the order currency):
 *   payment confirmed → seller.pending += sellerNet, platform.pending += total − sellerNet
 *   escrow released   → pending → available on both sides; seller dues are netted
 *   refund (held)     → taken out of pending, split pro-rata between seller and platform
 *   refund (released) → taken out of available; any shortfall becomes seller `due`
 *   cash on delivery  → seller collected everything: seller.due += platform share
 */
@Injectable()
export class WalletService {
  private readonly logger = new Logger('Wallet');

  constructor(
    @InjectModel(ModelName.Wallet) private readonly wallets: Model<Wallet>,
    @InjectModel(ModelName.LedgerEntry) private readonly ledger: Model<LedgerEntry>,
  ) {}

  // ------------------------------------------------------------------ wallets

  async getOrCreate(ownerType: WalletOwnerType, ownerId: Types.ObjectId | null, currency: string, session?: ClientSession) {
    const filter = { ownerType, ownerId, currency };
    const w = await this.wallets
      .findOneAndUpdate(filter, { $setOnInsert: filter }, { upsert: true, new: true, session })
      .lean();
    return w!;
  }

  platformWallet(currency: string, session?: ClientSession) {
    return this.getOrCreate(WalletOwnerType.PLATFORM, null, currency, session);
  }

  sellerWallet(sellerId: Types.ObjectId, currency: string, session?: ClientSession) {
    return this.getOrCreate(WalletOwnerType.SELLER, sellerId, currency, session);
  }

  async findSellerWallets(sellerId: Types.ObjectId | string) {
    return this.wallets.find({ ownerType: WalletOwnerType.SELLER, ownerId: new Types.ObjectId(String(sellerId)) }).lean();
  }

  async statement(walletId: Types.ObjectId | string, q: { limit: number; cursor?: string }) {
    const rows = await this.ledger
      .find({ walletId: new Types.ObjectId(String(walletId)), ...cursorFilter(q.cursor) })
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  // ------------------------------------------------------------------ posting

  async post(p: Posting, session: ClientSession): Promise<void> {
    const docs = [];
    for (const [i, line] of p.lines.entries()) {
      if (!Number.isInteger(line.amount) || line.amount < 0) throw new Error(`Invalid ledger amount ${line.amount}`);
      if (line.amount === 0) continue;
      const signed = line.direction === 'credit' ? line.amount : -line.amount;
      const inc: Record<string, number> = { [line.bucket]: signed };
      if (line.countEarned) inc.totalEarned = line.amount;
      if (line.countPaidOut) inc.totalPaidOut = line.amount;
      const filter: Record<string, unknown> = { _id: line.walletId };
      if (line.direction === 'debit') filter[line.bucket] = { $gte: line.amount };

      const updated = await this.wallets.findOneAndUpdate(filter, { $inc: inc }, { new: true, session }).lean<Record<string, any>>();
      if (!updated) {
        const exists = await this.wallets.exists({ _id: line.walletId }).session(session);
        if (!exists) throw new NotFoundException({ code: 'WALLET_NOT_FOUND', message: 'Wallet not found' });
        throw new ConflictException({ code: 'INSUFFICIENT_BALANCE', message: `Not enough funds in the ${line.bucket} balance` });
      }
      docs.push({
        walletId: line.walletId,
        groupId: p.groupId,
        type: line.type,
        bucket: line.bucket,
        direction: line.direction,
        amount: line.amount,
        currency: updated.currency,
        balanceAfter: updated[line.bucket],
        refType: p.refType,
        refId: p.refId,
        description: line.description,
        createdBy: p.createdBy ? new Types.ObjectId(String(p.createdBy)) : undefined,
        idempotencyKey: `${p.groupId}:${i}`,
      });
    }
    if (docs.length) await this.ledger.insertMany(docs, { session });
  }

  // ------------------------------------------------------------------ escrow

  /** Payment confirmed (or platform collected COD cash): hold the money until delivery + N days. */
  async holdEscrow(sub: EscrowSubOrder, session: ClientSession): Promise<{ seller: number; platform: number }> {
    const seller = await this.sellerWallet(sub.sellerId, sub.currency, session);
    const platform = await this.platformWallet(sub.currency, session);
    const sellerAmt = sub.sellerNet;
    const platformAmt = sub.total - sub.sellerNet;
    await this.post(
      {
        groupId: `escrow_hold:${sub._id}`,
        refType: 'sub_order',
        refId: sub._id,
        lines: [
          { walletId: seller._id, bucket: 'pending', direction: 'credit', amount: sellerAmt, type: LedgerEntryType.ESCROW_HOLD, description: 'Order paid: held until delivery' },
          { walletId: platform._id, bucket: 'pending', direction: 'credit', amount: platformAmt, type: LedgerEntryType.ESCROW_HOLD, description: 'Commission and delivery fee held' },
        ],
      },
      session,
    );
    return { seller: sellerAmt, platform: platformAmt };
  }

  /** Delivery confirmed and the waiting period passed: make the money withdrawable. */
  async releaseEscrow(sub: EscrowSubOrder, session: ClientSession): Promise<void> {
    const sellerAmt = sub.escrow?.seller ?? 0;
    const platformAmt = sub.escrow?.platform ?? 0;
    const seller = await this.sellerWallet(sub.sellerId, sub.currency, session);
    const platform = await this.platformWallet(sub.currency, session);
    await this.post(
      {
        groupId: `escrow_release:${sub._id}`,
        refType: 'sub_order',
        refId: sub._id,
        lines: [
          { walletId: seller._id, bucket: 'pending', direction: 'debit', amount: sellerAmt, type: LedgerEntryType.ESCROW_RELEASE },
          { walletId: seller._id, bucket: 'available', direction: 'credit', amount: sellerAmt, type: LedgerEntryType.ESCROW_RELEASE, countEarned: true },
          { walletId: platform._id, bucket: 'pending', direction: 'debit', amount: platformAmt, type: LedgerEntryType.COMMISSION },
          { walletId: platform._id, bucket: 'available', direction: 'credit', amount: platformAmt, type: LedgerEntryType.COMMISSION, countEarned: true },
        ],
      },
      session,
    );
    await this.settleDue(seller._id, sub.currency, `due_settle:${sub._id}`, session);
  }

  /**
   * Take a refund out of the money held/paid for a sub-order. Returns the split actually applied.
   * Escrow still held → pending buckets. Already released → available buckets, shortfall → seller due.
   */
  async refundFromSubOrder(
    sub: EscrowSubOrder & { escrowStatus?: string | null },
    amount: number,
    groupId: string,
    session: ClientSession,
    by?: string,
  ): Promise<{ seller: number; platform: number }> {
    const held = sub.escrowStatus === 'held';
    const remSeller = held ? (sub.escrow?.seller ?? 0) : sub.sellerNet;
    const remPlatform = held ? (sub.escrow?.platform ?? 0) : sub.total - sub.sellerNet;
    const base = remSeller + remPlatform;
    if (amount > base) throw new ConflictException({ code: 'REFUND_EXCEEDS_HELD', message: 'Refund is larger than the amount held for this order' });
    let sellerPart = base ? Math.min(remSeller, Math.round((amount * remSeller) / base)) : 0;
    let platformPart = amount - sellerPart;
    if (platformPart > remPlatform) {
      sellerPart += platformPart - remPlatform;
      platformPart = remPlatform;
    }

    const seller = await this.sellerWallet(sub.sellerId, sub.currency, session);
    const platform = await this.platformWallet(sub.currency, session);
    const lines: PostingLine[] = [];
    if (held) {
      lines.push(
        { walletId: seller._id, bucket: 'pending', direction: 'debit', amount: sellerPart, type: LedgerEntryType.REFUND },
        { walletId: platform._id, bucket: 'pending', direction: 'debit', amount: platformPart, type: LedgerEntryType.REFUND },
      );
    } else {
      // Released already: take what is available, the rest becomes a debt netted from future earnings.
      const fromAvail = Math.min(seller.available ?? 0, sellerPart);
      lines.push(
        { walletId: seller._id, bucket: 'available', direction: 'debit', amount: fromAvail, type: LedgerEntryType.REFUND },
        { walletId: seller._id, bucket: 'due', direction: 'credit', amount: sellerPart - fromAvail, type: LedgerEntryType.REFUND, description: 'Refund after payout: owed to platform' },
      );
      const platAvail = Math.min(platform.available ?? 0, platformPart);
      lines.push(
        { walletId: platform._id, bucket: 'available', direction: 'debit', amount: platAvail, type: LedgerEntryType.REFUND },
        { walletId: platform._id, bucket: 'due', direction: 'credit', amount: platformPart - platAvail, type: LedgerEntryType.REFUND, description: 'Refund exceeding platform balance' },
      );
    }
    await this.post({ groupId, refType: 'refund', refId: sub._id, createdBy: by, lines }, session);
    return { seller: sellerPart, platform: platformPart };
  }

  /** Cash on delivery collected by the seller: they owe the platform its share. */
  async recordCodCollectedBySeller(sub: EscrowSubOrder, session: ClientSession): Promise<number> {
    const seller = await this.sellerWallet(sub.sellerId, sub.currency, session);
    const owed = sub.total - sub.sellerNet;
    await this.post(
      {
        groupId: `cod_due:${sub._id}`,
        refType: 'sub_order',
        refId: sub._id,
        lines: [
          { walletId: seller._id, bucket: 'due', direction: 'credit', amount: owed, type: LedgerEntryType.COD_COMMISSION_DUE, description: 'Commission on cash-on-delivery order' },
        ],
      },
      session,
    );
    await this.wallets.updateOne({ _id: seller._id }, { $inc: { totalEarned: sub.sellerNet } }, { session });
    await this.settleDue(seller._id, sub.currency, `due_settle:${sub._id}`, session);
    return owed;
  }

  /** Net what a seller owes against their available balance; the platform receives it. */
  async settleDue(walletId: Types.ObjectId, currency: string, groupId: string, session: ClientSession): Promise<number> {
    const w = await this.wallets.findById(walletId).session(session).lean();
    if (!w) return 0;
    const x = Math.min(w.available ?? 0, w.due ?? 0);
    if (x <= 0) return 0;
    const platform = await this.platformWallet(currency, session);
    await this.post(
      {
        groupId,
        refType: 'manual',
        lines: [
          { walletId, bucket: 'available', direction: 'debit', amount: x, type: LedgerEntryType.DUE_SETTLEMENT },
          { walletId, bucket: 'due', direction: 'debit', amount: x, type: LedgerEntryType.DUE_SETTLEMENT },
          { walletId: platform._id, bucket: 'available', direction: 'credit', amount: x, type: LedgerEntryType.DUE_SETTLEMENT, countEarned: true },
        ],
      },
      session,
    );
    return x;
  }

  // ------------------------------------------------------------------ payouts

  async reserveForPayout(walletId: Types.ObjectId, amount: number, payoutId: Types.ObjectId, session: ClientSession) {
    await this.post(
      {
        groupId: `payout_reserve:${payoutId}`,
        refType: 'payout',
        refId: payoutId,
        lines: [
          { walletId, bucket: 'available', direction: 'debit', amount, type: LedgerEntryType.PAYOUT_RESERVE },
          { walletId, bucket: 'reserved', direction: 'credit', amount, type: LedgerEntryType.PAYOUT_RESERVE },
        ],
      },
      session,
    );
  }

  async settlePayout(walletId: Types.ObjectId, amount: number, payoutId: Types.ObjectId, session: ClientSession) {
    await this.post(
      {
        groupId: `payout_settled:${payoutId}`,
        refType: 'payout',
        refId: payoutId,
        lines: [{ walletId, bucket: 'reserved', direction: 'debit', amount, type: LedgerEntryType.PAYOUT_SETTLED, countPaidOut: true }],
      },
      session,
    );
  }

  async releasePayout(walletId: Types.ObjectId, amount: number, payoutId: Types.ObjectId, session: ClientSession) {
    await this.post(
      {
        groupId: `payout_released:${payoutId}`,
        refType: 'payout',
        refId: payoutId,
        lines: [
          { walletId, bucket: 'reserved', direction: 'debit', amount, type: LedgerEntryType.PAYOUT_RELEASED },
          { walletId, bucket: 'available', direction: 'credit', amount, type: LedgerEntryType.PAYOUT_RELEASED },
        ],
      },
      session,
    );
  }

  // ------------------------------------------------------------------ integrity

  /**
   * Nightly check: for every wallet, the sum of its ledger entries per bucket must equal the
   * bucket balance. Returns the wallets that disagree (should always be empty).
   */
  async verifyIntegrity(): Promise<Array<{ walletId: string; bucket: string; balance: number; ledger: number }>> {
    const sums = await this.ledger.aggregate<{ _id: { w: Types.ObjectId; b: string }; total: number }>([
      { $group: { _id: { w: '$walletId', b: '$bucket' }, total: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, '$amount', { $multiply: ['$amount', -1] }] } } } },
    ]);
    const byWallet = new Map<string, Record<string, number>>();
    for (const s of sums) {
      const k = s._id.w.toString();
      byWallet.set(k, { ...(byWallet.get(k) ?? {}), [s._id.b]: s.total });
    }
    const mismatches: Array<{ walletId: string; bucket: string; balance: number; ledger: number }> = [];
    const cursor = this.wallets.find().lean().cursor();
    for await (const w of cursor) {
      const l = byWallet.get(w._id.toString()) ?? {};
      for (const b of ['available', 'pending', 'reserved', 'due'] as const) {
        const balance = (w as Record<string, any>)[b] ?? 0;
        const ledger = l[b] ?? 0;
        if (balance !== ledger) mismatches.push({ walletId: w._id.toString(), bucket: b, balance, ledger });
      }
    }
    if (mismatches.length) this.logger.error(`Ledger integrity: ${mismatches.length} mismatch(es)`, JSON.stringify(mismatches.slice(0, 20)));
    return mismatches;
  }
}
