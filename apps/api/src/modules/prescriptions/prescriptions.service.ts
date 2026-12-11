import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  OrderStatus,
  PRESCRIPTION_MAX_FILE_BYTES,
  PRESCRIPTION_MAX_FILES,
  PRESCRIPTION_MIME_TYPES,
  PrescriptionStatus,
  RxDecisionInput,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { decrypt, encrypt } from '../../common/crypto/crypto';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Order } from '../../database/schemas/order.schema';
import { Prescription } from '../../database/schemas/prescription.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { User } from '../../database/schemas/user.schema';
import { TransactionService } from '../../database/transaction.service';
import { prescriptionUploadSchema } from '@ropharma/shared';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { OrderLifecycleService } from '../orders/order-lifecycle.service';
import { RefundsService } from '../payments/refunds.service';
import { SellerContextService } from '../sellers/seller-context.service';
import { SettingsService } from '../settings/settings.service';
import { StorageService, UploadedBinary } from '../storage/storage.service';
import { checkInteractions } from './interactions';

type UploadFields = z.infer<typeof prescriptionUploadSchema>;

/** A claim (soft lock) expires after this long so an abandoned review returns to the queue. */
const CLAIM_TTL_MS = 15 * 60_000;
/** Sub-order statuses in which a prescription can still be attached / reviewed. */
const REVIEWABLE_SUB_STATUSES = [OrderStatus.AWAITING_PAYMENT, OrderStatus.PLACED, OrderStatus.PAID, OrderStatus.AWAITING_RX];

/**
 * Prescription upload and pharmacist verification (spec §6).
 *
 * - Files go to the private bucket; only the owner, a pharmacist of a store that has one of the
 *   customer's orders with this prescription, and admins with prescriptions:read_all get
 *   short-lived links. Every staff view is audited.
 * - Patient name / date of birth and pharmacist notes are encrypted at the application level.
 * - Every decision is appended to `reviews` with pharmacist id and timestamp (never edited).
 * - Rejection cancels the seller's sub-order, puts stock back and refunds the customer.
 */
@Injectable()
export class PrescriptionsService {
  constructor(
    @InjectModel(ModelName.Prescription) private readonly prescriptions: Model<Prescription>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly storage: StorageService,
    private readonly lifecycle: OrderLifecycleService,
    private readonly refunds: RefundsService,
    private readonly sellerCtx: SellerContextService,
    private readonly settings: SettingsService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  // ================================================================ customer

  async upload(user: AuthUser, files: UploadedBinary[], fields: UploadFields, meta: RequestMeta) {
    if (!files?.length) throw new UnprocessableEntityException({ code: 'FILE_REQUIRED', message: 'Attach a photo or PDF of the prescription' });
    if (files.length > PRESCRIPTION_MAX_FILES) {
      throw new UnprocessableEntityException({ code: 'TOO_MANY_FILES', message: `At most ${PRESCRIPTION_MAX_FILES} files` });
    }
    // Validate everything before storing anything.
    for (const f of files) this.storage.validate(f, PRESCRIPTION_MIME_TYPES, PRESCRIPTION_MAX_FILE_BYTES);
    const stored = [];
    for (const f of files) stored.push(await this.storage.upload('private', `prescriptions/${user.id}`, f, PRESCRIPTION_MIME_TYPES, PRESCRIPTION_MAX_FILE_BYTES));

    const validityDays = await this.settings.get('rx.prescription_validity_days');
    const issued = fields.issuedAt ?? new Date();
    const validUntil = new Date(issued.getTime() + validityDays * 86_400_000);
    if (validUntil < new Date()) {
      for (const s of stored) await this.storage.delete(s.key);
      throw new UnprocessableEntityException({ code: 'PRESCRIPTION_EXPIRED', message: 'This prescription is too old to be used' });
    }

    const doc = await this.prescriptions.create({
      userId: new Types.ObjectId(user.id),
      files: stored,
      patientNameEnc: fields.patientName ? encrypt(fields.patientName) : undefined,
      patientDobEnc: fields.patientDob ? encrypt(fields.patientDob.toISOString().slice(0, 10)) : undefined,
      prescriber: { name: fields.prescriberName, licenseNumber: fields.prescriberLicense, facility: fields.facility },
      issuedAt: fields.issuedAt,
      validUntil,
      customerNote: fields.customerNote,
      status: PrescriptionStatus.PENDING,
    });
    await this.audit.log({ action: 'prescription.upload', actorId: user.id, entityType: 'prescription', entityId: doc._id, metadata: { files: stored.length }, meta });
    if (fields.orderId) await this.attach(user, fields.orderId, doc._id.toString(), meta);
    return this.getMine(user, doc._id.toString());
  }

  async listMine(user: AuthUser, q: { status?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(user.id), ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    const rows = await this.prescriptions
      .find(filter)
      .select('status statusReason validUntil issuedAt prescriber orderIds createdAt files.mimeType')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async getMine(user: AuthUser, id: string) {
    const p = await this.prescriptions.findOne({ _id: id, userId: new Types.ObjectId(user.id) }).lean();
    if (!p) throw new NotFoundException({ code: 'PRESCRIPTION_NOT_FOUND', message: 'Prescription not found' });
    return this.present(p, { forCustomer: true });
  }

  /** Attach a prescription to the sub-orders of an order that need one. */
  async attach(user: AuthUser, orderId: string, prescriptionId: string, meta: RequestMeta) {
    const uid = new Types.ObjectId(user.id);
    const order = await this.orders.findOne({ _id: orderId, userId: uid }).select('_id orderNumber requiresPrescription').lean();
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    const rx = await this.prescriptions.findOne({ _id: prescriptionId, userId: uid }).lean();
    if (!rx) throw new NotFoundException({ code: 'PRESCRIPTION_NOT_FOUND', message: 'Prescription not found' });
    if (rx.status === PrescriptionStatus.REJECTED || rx.status === PrescriptionStatus.EXPIRED) {
      throw new ConflictException({ code: 'PRESCRIPTION_UNUSABLE', message: 'This prescription was rejected or has expired. Upload a new one.' });
    }
    if (rx.validUntil && rx.validUntil < new Date()) throw new ConflictException({ code: 'PRESCRIPTION_EXPIRED', message: 'This prescription has expired' });

    const targets = await this.subOrders
      .find({
        orderId: order._id,
        requiresPrescription: true,
        rxStatus: { $in: [PrescriptionStatus.PENDING, PrescriptionStatus.CLARIFICATION_REQUESTED] },
        status: { $in: REVIEWABLE_SUB_STATUSES },
      })
      .select('_id sellerId subOrderNumber status')
      .lean();
    if (!targets.length) throw new ConflictException({ code: 'NO_RX_NEEDED', message: 'No part of this order is waiting for a prescription' });

    await this.tx.run(async (session) => {
      await this.subOrders.updateMany(
        { _id: { $in: targets.map((t) => t._id) } },
        { $set: { prescriptionId: rx._id, rxStatus: PrescriptionStatus.PENDING } },
        { session },
      );
      await this.prescriptions.updateOne(
        { _id: rx._id },
        { $addToSet: { orderIds: order._id }, $set: { status: PrescriptionStatus.PENDING }, $unset: { claimedBy: 1, claimedAt: 1 } },
        { session },
      );
      await this.orders.updateOne({ _id: order._id }, { $addToSet: { prescriptionIds: rx._id } }, { session });
      await this.audit.log({ action: 'prescription.attach', actorId: user.id, entityType: 'order', entityId: order._id, metadata: { prescriptionId: rx._id.toString() }, meta }, session);
    });

    for (const t of targets) {
      if (t.status === OrderStatus.AWAITING_RX) {
        await this.notify.notifySeller(t.sellerId, 'seller.rx_pending', { subOrderNumber: t.subOrderNumber }, ['pharmacist']);
      }
    }
    return { attachedTo: targets.map((t) => t.subOrderNumber) };
  }

  // ================================================================ pharmacist

  private async pharmacistStore(user: AuthUser) {
    return this.sellerCtx.requireApprovedSeller(user);
  }

  /** Queue: oldest first. Only sub-orders of the pharmacist's own store that have a prescription attached. */
  async queue(user: AuthUser, q: { scope: 'open' | 'mine'; limit: number; cursor?: string }) {
    const store = await this.pharmacistStore(user);
    const filter: Record<string, unknown> = {
      sellerId: store._id,
      requiresPrescription: true,
      rxStatus: PrescriptionStatus.PENDING,
      prescriptionId: { $exists: true },
      status: { $in: REVIEWABLE_SUB_STATUSES },
      ...cursorFilter(q.cursor, 'asc'),
    };
    const rows = await this.subOrders
      .find(filter)
      .select('subOrderNumber orderId prescriptionId status createdAt items.name items.strength items.quantity items.isRx items.isControlled')
      .sort({ createdAt: 1, _id: 1 })
      .limit(q.limit * 3 + 1)
      .lean();
    const rxIds = rows.map((r) => r.prescriptionId!).filter(Boolean);
    const rxs = await this.prescriptions.find({ _id: { $in: rxIds } }).select('claimedBy claimedAt createdAt status').lean();
    const byId = new Map(rxs.map((r) => [r._id.toString(), r]));
    const now = Date.now();
    const items = rows
      .map((r) => {
        const rx = byId.get(r.prescriptionId!.toString());
        const claimActive = rx?.claimedBy && rx.claimedAt && now - rx.claimedAt.getTime() < CLAIM_TTL_MS;
        return {
          ...r,
          claimedByMe: !!claimActive && rx!.claimedBy!.toString() === user.id,
          claimedByOther: !!claimActive && rx!.claimedBy!.toString() !== user.id,
          hasControlled: r.items.some((i) => i.isControlled),
        };
      })
      .filter((r) => (q.scope === 'mine' ? r.claimedByMe : !r.claimedByOther));
    return toPage(items, q.limit);
  }

  private async reviewableSub(user: AuthUser, subOrderId: string) {
    const store = await this.pharmacistStore(user);
    const sub = await this.subOrders.findOne({ _id: subOrderId, sellerId: store._id, requiresPrescription: true }).lean();
    if (!sub) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: 'Order not found' });
    if (!sub.prescriptionId) throw new ConflictException({ code: 'NO_PRESCRIPTION', message: 'The customer has not uploaded a prescription yet' });
    return { store, sub };
  }

  /** Claim an item (soft lock for 15 min) so two pharmacists don't review the same prescription. */
  async claim(user: AuthUser, subOrderId: string) {
    const { sub } = await this.reviewableSub(user, subOrderId);
    const cutoff = new Date(Date.now() - CLAIM_TTL_MS);
    const res = await this.prescriptions.updateOne(
      { _id: sub.prescriptionId, $or: [{ claimedBy: null }, { claimedBy: new Types.ObjectId(user.id) }, { claimedAt: { $lt: cutoff } }] },
      { $set: { claimedBy: new Types.ObjectId(user.id), claimedAt: new Date() } },
    );
    if (res.matchedCount !== 1) throw new ConflictException({ code: 'ALREADY_CLAIMED', message: 'Another pharmacist is reviewing this prescription' });
    return { claimed: true, until: new Date(Date.now() + CLAIM_TTL_MS) };
  }

  /** Everything the pharmacist needs: files, patient details (decrypted), items, history, warnings. */
  async reviewDetail(user: AuthUser, subOrderId: string, meta: RequestMeta) {
    const { sub } = await this.reviewableSub(user, subOrderId);
    const rx = await this.prescriptions.findById(sub.prescriptionId).lean();
    if (!rx) throw new NotFoundException({ code: 'PRESCRIPTION_NOT_FOUND', message: 'Prescription not found' });
    const customer = await this.users.findById(sub.userId).select('firstName lastName dateOfBirth').lean();
    const warnings = await this.warningsFor(sub);
    await this.audit.log({ action: 'prescription.view', actorId: user.id, actorRole: user.role, entityType: 'prescription', entityId: rx._id, metadata: { subOrderId }, meta });
    return {
      subOrder: {
        _id: sub._id,
        subOrderNumber: sub.subOrderNumber,
        status: sub.status,
        rxStatus: sub.rxStatus,
        items: sub.items.map((i) => ({ productId: i.productId, name: i.name, genericName: i.genericName, strength: i.strength, quantity: i.quantity, isRx: i.isRx, isControlled: i.isControlled })),
      },
      customer: customer
        ? { name: `${customer.firstName} ${customer.lastName}`, age: customer.dateOfBirth ? ageOf(customer.dateOfBirth) : undefined }
        : undefined,
      prescription: await this.present(rx, { forCustomer: false }),
      interactionWarnings: warnings,
      controlledSubstances: sub.items.some((i) => i.isControlled),
      controlledPolicy: await this.settings.get('rx.controlled_substances_policy'),
    };
  }

  private async warningsFor(sub: { userId: Types.ObjectId; _id: Types.ObjectId; items: Array<{ genericName?: string | null; name: string }> }) {
    const current = sub.items.map((i) => i.genericName || i.name).filter(Boolean) as string[];
    // Other purchases of this customer in the last 90 days, across all stores.
    const since = new Date(Date.now() - 90 * 86_400_000);
    const history = await this.subOrders
      .find({ userId: sub.userId, _id: { $ne: sub._id }, createdAt: { $gte: since }, status: { $nin: [OrderStatus.CANCELLED, OrderStatus.REJECTED] } })
      .select('items.genericName items.name')
      .limit(50)
      .lean();
    const past = history.flatMap((h) => h.items.map((i) => i.genericName || i.name)).filter(Boolean) as string[];
    return checkInteractions(current, [...new Set(past)]);
  }

  async decide(user: AuthUser, input: RxDecisionInput, meta: RequestMeta) {
    const { sub } = await this.reviewableSub(user, input.subOrderId);
    if (sub.rxStatus !== PrescriptionStatus.PENDING) throw new ConflictException({ code: 'ALREADY_REVIEWED', message: `Prescription is already ${sub.rxStatus}` });
    const warnings = await this.warningsFor(sub);
    if (input.decision === 'approved') {
      if (warnings.some((w) => w.severity === 'major') && !input.acknowledgeWarnings) {
        throw new UnprocessableEntityException({ code: 'WARNINGS_NOT_ACKNOWLEDGED', message: 'Review and acknowledge the interaction warnings first', warnings });
      }
      const hasControlled = sub.items.some((i) => i.isControlled);
      if (hasControlled) {
        const policy = await this.settings.get('rx.controlled_substances_policy');
        if (policy === 'block') throw new ForbiddenException({ code: 'CONTROLLED_BLOCKED', message: 'Controlled substances cannot be dispensed online' });
        if (!input.notes || input.notes.length < 10) {
          throw new UnprocessableEntityException({ code: 'CONTROLLED_NOTES_REQUIRED', message: 'Record your verification notes for controlled substances' });
        }
      }
    }

    let refundable = 0;
    await this.tx.run(async (session) => {
      refundable = 0;
      // Conditional on the current state: two pharmacists can't both decide.
      const claimed = await this.subOrders.updateOne(
        { _id: sub._id, rxStatus: PrescriptionStatus.PENDING },
        { $set: { rxStatus: input.decision } },
        { session },
      );
      if (claimed.modifiedCount !== 1) throw new ConflictException({ code: 'ALREADY_REVIEWED', message: 'Prescription was reviewed by someone else' });

      const review = {
        pharmacistId: new Types.ObjectId(user.id),
        sellerId: sub.sellerId,
        subOrderId: sub._id,
        decision: input.decision,
        reason: input.reason,
        notesEnc: input.notes ? encrypt(input.notes) : undefined,
        interactionWarnings: warnings.map((w) => `[${w.severity}] ${w.drugs.join(' + ')}: ${w.message}`),
        at: new Date(),
      };
      const set: Record<string, unknown> = { status: input.decision, statusReason: input.reason };
      if (input.decision === 'approved') {
        if (input.items?.length) set.items = input.items;
        if (input.validUntil) set.validUntil = input.validUntil;
      }
      await this.prescriptions.updateOne(
        { _id: sub.prescriptionId },
        { $push: { reviews: review }, $set: set, $unset: { claimedBy: 1, claimedAt: 1 } },
        { session },
      );

      if (input.decision === 'approved') {
        if (sub.status === OrderStatus.AWAITING_RX) {
          await this.lifecycle.transition(sub._id, OrderStatus.RX_VERIFIED, { by: user.id, note: 'Prescription verified' }, session);
        }
      } else if (input.decision === 'rejected') {
        const r = await this.lifecycle.cancelSubOrder(sub._id, OrderStatus.REJECTED, `Prescription rejected: ${input.reason}`, user.id, session, sub.sellerId);
        refundable = r.refundable;
      }
      await this.audit.log(
        {
          action: `prescription.${input.decision}`,
          actorId: user.id,
          actorRole: user.role,
          entityType: 'prescription',
          entityId: sub.prescriptionId!,
          metadata: { subOrderId: sub._id.toString(), reason: input.reason, warnings: warnings.length },
          meta,
        },
        session,
      );
    });

    if (refundable > 0) {
      await this.refunds.refund({ orderId: sub.orderId, subOrderId: sub._id, reason: `Prescription rejected: ${input.reason}`, by: user.id, meta });
    }
    const order = await this.orders.findById(sub.orderId).select('orderNumber').lean();
    const vars = { orderId: sub.orderId, orderNumber: order?.orderNumber, reason: input.reason ?? '' };
    const tpl = input.decision === 'approved' ? 'rx.approved' : input.decision === 'rejected' ? 'rx.rejected' : 'rx.clarification';
    await this.notify.notify(sub.userId, tpl, vars);
    return { subOrderId: sub._id, decision: input.decision, warnings };
  }

  // ================================================================ admin / compliance

  async adminList(q: { status?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    const rows = await this.prescriptions
      .find(filter)
      .select('userId status statusReason validUntil orderIds createdAt reviews.pharmacistId reviews.decision reviews.at')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async adminGet(user: AuthUser, id: string, meta: RequestMeta) {
    const p = await this.prescriptions.findById(id).lean();
    if (!p) throw new NotFoundException({ code: 'PRESCRIPTION_NOT_FOUND', message: 'Prescription not found' });
    await this.audit.log({ action: 'prescription.view', actorId: user.id, actorRole: user.role, entityType: 'prescription', entityId: p._id, meta });
    return this.present(p, { forCustomer: false });
  }

  /** Job: mark prescriptions past their validity date as expired. */
  async expireOld(): Promise<number> {
    const r = await this.prescriptions.updateMany(
      { status: { $in: [PrescriptionStatus.PENDING, PrescriptionStatus.APPROVED, PrescriptionStatus.CLARIFICATION_REQUESTED] }, validUntil: { $lt: new Date() } },
      { $set: { status: PrescriptionStatus.EXPIRED } },
    );
    return r.modifiedCount;
  }

  // ================================================================ helpers

  private async present(p: Prescription & { _id: Types.ObjectId }, opts: { forCustomer: boolean }) {
    const files = await Promise.all(
      (p.files ?? []).map(async (f) => ({ mimeType: f.mimeType, size: f.size, url: await this.storage.signedUrl(f.key) })),
    );
    const safeDecrypt = (v?: string | null) => {
      if (!v) return undefined;
      try {
        return decrypt(v);
      } catch {
        return undefined;
      }
    };
    return {
      _id: p._id,
      status: p.status,
      statusReason: p.statusReason,
      issuedAt: p.issuedAt,
      validUntil: p.validUntil,
      prescriber: p.prescriber,
      patientName: safeDecrypt(p.patientNameEnc),
      patientDob: safeDecrypt(p.patientDobEnc),
      items: p.items,
      customerNote: p.customerNote,
      orderIds: p.orderIds,
      files,
      createdAt: (p as any).createdAt,
      // Customers see the decisions and reasons; staff also see who decided and the internal notes.
      reviews: (p.reviews ?? []).map((r) =>
        opts.forCustomer
          ? { decision: r.decision, reason: r.reason, at: r.at }
          : { decision: r.decision, reason: r.reason, at: r.at, pharmacistId: r.pharmacistId, sellerId: r.sellerId, subOrderId: r.subOrderId, notes: safeDecrypt(r.notesEnc), interactionWarnings: r.interactionWarnings },
      ),
    };
  }
}

function ageOf(dob: Date): number {
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const m = now.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) age--;
  return age;
}
