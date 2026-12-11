import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  ADMIN_ROLES,
  PayoutMethodInput,
  Role,
  SellerProfileInput,
  SellerStatus,
  SellerType,
  UserStatus,
} from '@ropharma/shared';
import { z } from 'zod';
import { sellerSettingsSchema, staffCreateSchema } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { encrypt } from '../../common/crypto/crypto';
import { slugify } from '../../common/geo';
import { ModelName } from '../../database/model-names';
import { Seller } from '../../database/schemas/seller.schema';
import { User } from '../../database/schemas/user.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { NotificationService } from '../notifications/notification.service';
import { StorageService, UploadedBinary } from '../storage/storage.service';
import { WalletService } from '../wallet/wallet.service';

const KYC_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
const KYC_MAX = 10 * 1024 * 1024;

/** Documents an application must include before it can be submitted. */
const REQUIRED_DOCS: Record<string, string[]> = {
  [SellerType.PHARMACY]: ['business_registration', 'pharmacy_license', 'pharmacist_license'],
  [SellerType.SUPPLIER]: ['business_registration'],
};

/** Changing these after approval requires a new compliance review. */
const REGULATED: Array<keyof SellerProfileInput> = ['type', 'businessName', 'tin', 'businessRegistrationNumber', 'licenseNumber', 'licenseIssuedAt', 'licenseExpiresAt', 'supervisingPharmacist'];

@Injectable()
export class SellersService {
  constructor(
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly storage: StorageService,
    private readonly wallet: WalletService,
    private readonly passwords: PasswordService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  // ================================================================ store profile

  private async mine(user: AuthUser) {
    if (!user.sellerId) throw new NotFoundException({ code: 'NO_STORE', message: 'You have not created a store yet' });
    const s = await this.sellers.findById(user.sellerId);
    if (!s) throw new NotFoundException({ code: 'NO_STORE', message: 'You have not created a store yet' });
    return s;
  }

  private assertOwner(user: AuthUser, s: { ownerUserId: Types.ObjectId }) {
    if (s.ownerUserId.toString() !== user.id) throw new ForbiddenException({ code: 'OWNER_ONLY', message: 'Only the store owner can do this' });
  }

  async getMine(user: AuthUser) {
    const s = await this.mine(user);
    const wallets = await this.wallet.findSellerWallets(s._id);
    return { ...this.present(s.toObject()), wallets, requiredDocuments: REQUIRED_DOCS[s.type] ?? [] };
  }

  async create(user: AuthUser, input: SellerProfileInput, meta: RequestMeta) {
    if (user.role !== Role.SELLER) throw new ForbiddenException({ code: 'NOT_A_SELLER', message: 'Register a seller account first' });
    if (user.sellerId) throw new ConflictException({ code: 'STORE_EXISTS', message: 'You already have a store' });
    const id = await this.tx.run(async (session) => {
      const slug = await this.uniqueSlug(input.businessName);
      const [s] = await this.sellers.create(
        [{ ownerUserId: new Types.ObjectId(user.id), slug, status: SellerStatus.DRAFT, ...this.toDoc(input) }],
        { session },
      );
      await this.users.updateOne({ _id: user.id }, { $set: { sellerId: s._id } }, { session });
      await this.audit.log({ action: 'seller.create', actorId: user.id, entityType: 'seller', entityId: s._id, meta }, session);
      return s._id;
    });
    return this.getMine({ ...user, sellerId: id.toString() });
  }

  async update(user: AuthUser, input: Partial<SellerProfileInput>, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    const touchesRegulated = REGULATED.some((k) => input[k] !== undefined);
    if (touchesRegulated && (s.status === SellerStatus.PENDING_REVIEW)) {
      throw new ConflictException({ code: 'UNDER_REVIEW', message: 'Your application is being reviewed; wait for the decision before changing it' });
    }
    const set = this.toDoc(input as SellerProfileInput);
    // Approved store changing regulated data → back to review (still visible until decided? no: hidden).
    if (touchesRegulated && s.status === SellerStatus.APPROVED) {
      Object.assign(set, { status: SellerStatus.PENDING_REVIEW, submittedAt: new Date(), statusReason: 'Regulated details changed' });
    }
    await this.sellers.updateOne({ _id: s._id }, { $set: set });
    await this.audit.log({ action: 'seller.update', actorId: user.id, entityType: 'seller', entityId: s._id, metadata: { fields: Object.keys(input), reReview: touchesRegulated && s.status === SellerStatus.APPROVED }, meta });
    return this.getMine(user);
  }

  async updateSettings(user: AuthUser, input: z.infer<typeof sellerSettingsSchema>) {
    const s = await this.mine(user);
    const set: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(input)) if (v !== undefined) set[`settings.${k}`] = v;
    await this.sellers.updateOne({ _id: s._id }, { $set: set });
    return this.getMine(user);
  }

  async uploadKyc(user: AuthUser, type: string, file: UploadedBinary, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    if (s.kycDocuments.length >= 20) throw new UnprocessableEntityException({ code: 'TOO_MANY_DOCUMENTS', message: 'Too many documents' });
    const stored = await this.storage.upload('private', `kyc/${s._id}`, file, KYC_MIME, KYC_MAX);
    await this.sellers.updateOne({ _id: s._id }, { $push: { kycDocuments: { type, file: stored, status: 'pending' } } });
    await this.audit.log({ action: 'seller.kyc_upload', actorId: user.id, entityType: 'seller', entityId: s._id, metadata: { type }, meta });
    return this.getMine(user);
  }

  async submit(user: AuthUser, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    if (![SellerStatus.DRAFT, SellerStatus.REJECTED].includes(s.status as any)) {
      throw new ConflictException({ code: 'ALREADY_SUBMITTED', message: `Application is ${s.status}` });
    }
    const missing: string[] = [];
    const docTypes = new Set<string>(s.kycDocuments.filter((d) => d.status !== 'rejected').map((d) => d.type));
    for (const t of REQUIRED_DOCS[s.type] ?? []) if (!docTypes.has(t)) missing.push(`document:${t}`);
    if (!s.location) missing.push('location');
    if (!s.address) missing.push('address');
    if (s.type === SellerType.PHARMACY) {
      if (!s.license?.number) missing.push('licenseNumber');
      if (!s.license?.expiresAt || s.license.expiresAt < new Date()) missing.push('licenseExpiresAt (valid licence)');
      if (!s.supervisingPharmacist?.licenseNumber) missing.push('supervisingPharmacist');
    }
    if (missing.length) throw new UnprocessableEntityException({ code: 'APPLICATION_INCOMPLETE', message: 'Complete your application first', missing });
    await this.sellers.updateOne({ _id: s._id }, { $set: { status: SellerStatus.PENDING_REVIEW, submittedAt: new Date() }, $unset: { statusReason: 1 } });
    await this.audit.log({ action: 'seller.submit', actorId: user.id, entityType: 'seller', entityId: s._id, meta });
    await this.notify.notifyStaff([Role.COMPLIANCE, Role.ADMIN], 'seller.status', { businessName: s.businessName, status: 'pending review', reason: '' });
    return this.getMine(user);
  }

  // ================================================================ payout methods

  async addPayoutMethod(user: AuthUser, input: PayoutMethodInput, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    if (s.payoutMethods.length >= 5) throw new UnprocessableEntityException({ code: 'TOO_MANY_METHODS', message: 'At most 5 payout methods' });
    const digits = input.accountNumber.replace(/[\s-]/g, '');
    if (input.type !== 'bank' && !/^\+?\d{10,15}$/.test(digits)) {
      throw new UnprocessableEntityException({ code: 'INVALID_MSISDN', message: 'Enter the mobile money number in international format' });
    }
    const isDefault = input.isDefault || s.payoutMethods.length === 0;
    if (isDefault) await this.sellers.updateOne({ _id: s._id }, { $set: { 'payoutMethods.$[].isDefault': false } });
    await this.sellers.updateOne(
      { _id: s._id },
      {
        $push: {
          payoutMethods: {
            type: input.type,
            accountName: input.accountName,
            accountNumberEnc: encrypt(digits),
            accountNumberLast4: digits.slice(-4),
            bankName: input.bankName,
            bankCode: input.bankCode,
            isDefault,
          },
        },
      },
    );
    await this.audit.log({ action: 'seller.payout_method.add', actorId: user.id, entityType: 'seller', entityId: s._id, metadata: { type: input.type, last4: digits.slice(-4) }, meta });
    return this.getMine(user);
  }

  async removePayoutMethod(user: AuthUser, methodId: string, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    await this.sellers.updateOne({ _id: s._id }, { $pull: { payoutMethods: { _id: new Types.ObjectId(methodId) } } });
    await this.audit.log({ action: 'seller.payout_method.remove', actorId: user.id, entityType: 'seller', entityId: s._id, metadata: { methodId }, meta });
    return this.getMine(user);
  }

  async setDefaultPayoutMethod(user: AuthUser, methodId: string) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    if (!s.payoutMethods.some((m) => m._id.toString() === methodId)) throw new NotFoundException({ code: 'METHOD_NOT_FOUND', message: 'Payout method not found' });
    await this.sellers.updateOne({ _id: s._id }, { $set: { 'payoutMethods.$[m].isDefault': true } }, { arrayFilters: [{ 'm._id': new Types.ObjectId(methodId) }] });
    await this.sellers.updateOne({ _id: s._id }, { $set: { 'payoutMethods.$[m].isDefault': false } }, { arrayFilters: [{ 'm._id': { $ne: new Types.ObjectId(methodId) } }] });
    return this.getMine(user);
  }

  // ================================================================ staff

  async listStaff(user: AuthUser) {
    const s = await this.mine(user);
    return this.users
      .find({ sellerId: s._id })
      .select('firstName lastName email phone role status createdAt security.lastLoginAt')
      .sort({ createdAt: 1 })
      .lean();
  }

  async createStaff(user: AuthUser, input: z.infer<typeof staffCreateSchema>, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    if (s.status !== SellerStatus.APPROVED) throw new ForbiddenException({ code: 'SELLER_NOT_APPROVED', message: 'Your store must be approved first' });
    if (ADMIN_ROLES.includes(input.role as any)) throw new ForbiddenException({ code: 'ROLE_NOT_ALLOWED', message: 'Not allowed' });
    const dup = await this.users.exists({ $or: [input.email ? { email: input.email } : null, input.phone ? { phone: input.phone } : null].filter(Boolean) as object[] });
    if (dup) throw new ConflictException({ code: 'ACCOUNT_EXISTS', message: 'An account with this email or phone already exists' });
    const created = await this.users.create({
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      phone: input.phone,
      passwordHash: await this.passwords.hash(input.password),
      role: input.role,
      sellerId: s._id,
      status: UserStatus.ACTIVE,
    });
    await this.audit.log({ action: 'seller.staff.create', actorId: user.id, entityType: 'user', entityId: created._id, metadata: { role: input.role, sellerId: s._id.toString() }, meta });
    return { _id: created._id, role: created.role, firstName: created.firstName, lastName: created.lastName, email: created.email, phone: created.phone };
  }

  async setStaffStatus(user: AuthUser, staffId: string, active: boolean, meta: RequestMeta) {
    const s = await this.mine(user);
    this.assertOwner(user, s);
    if (staffId === user.id) throw new ConflictException({ code: 'SELF', message: 'You cannot deactivate yourself' });
    const r = await this.users.updateOne(
      { _id: staffId, sellerId: s._id },
      { $set: { status: active ? UserStatus.ACTIVE : UserStatus.SUSPENDED, statusReason: active ? undefined : 'Deactivated by store owner' } },
    );
    if (!r.matchedCount) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'Staff member not found' });
    await this.audit.log({ action: active ? 'seller.staff.activate' : 'seller.staff.deactivate', actorId: user.id, entityType: 'user', entityId: staffId, meta });
    return { ok: true };
  }

  // ================================================================ public

  async publicStore(slug: string) {
    const s = await this.sellers
      .findOne({ slug, status: SellerStatus.APPROVED })
      .select('businessName slug type description logoUrl bannerUrl address.city address.district address.line1 location openingHours rating settings.pickupEnabled settings.deliveryEnabled license.number contact.phone')
      .lean();
    if (!s) throw new NotFoundException({ code: 'STORE_NOT_FOUND', message: 'Store not found' });
    return s;
  }

  /** Approved pharmacies near a point, closest first (2dsphere $near). */
  async nearby(lng: number, lat: number, maxKm = 15, limit = 20) {
    return this.sellers
      .find({
        status: SellerStatus.APPROVED,
        location: { $near: { $geometry: { type: 'Point', coordinates: [lng, lat] }, $maxDistance: maxKm * 1000 } },
      })
      .select('businessName slug type logoUrl address.city address.district location rating settings.pickupEnabled settings.deliveryEnabled openingHours')
      .limit(limit)
      .lean();
  }

  // ================================================================ helpers

  private toDoc(input: Partial<SellerProfileInput>): Record<string, unknown> {
    const d: Record<string, unknown> = {};
    if (input.type) d.type = input.type;
    if (input.businessName) d.businessName = input.businessName;
    if (input.description !== undefined) d.description = input.description;
    if (input.contactEmail !== undefined) d['contact.email'] = input.contactEmail;
    if (input.contactPhone !== undefined) d['contact.phone'] = input.contactPhone;
    if (input.address) {
      const { location, ...rest } = input.address;
      d.address = { ...rest, location: location ? { type: 'Point', coordinates: location } : undefined };
    }
    if (input.location) d.location = { type: 'Point', coordinates: input.location };
    if (input.openingHours) d.openingHours = input.openingHours;
    if (input.tin !== undefined) d.tin = input.tin;
    if (input.businessRegistrationNumber !== undefined) d.businessRegistrationNumber = input.businessRegistrationNumber;
    if (input.licenseNumber !== undefined) d['license.number'] = input.licenseNumber;
    if (input.licenseIssuedAt !== undefined) d['license.issuedAt'] = input.licenseIssuedAt;
    if (input.licenseExpiresAt !== undefined) d['license.expiresAt'] = input.licenseExpiresAt;
    if (input.supervisingPharmacist) d.supervisingPharmacist = input.supervisingPharmacist;
    // create() passes a flat object to Model.create: expand dotted keys.
    return d;
  }

  private async uniqueSlug(name: string) {
    const base = slugify(name).slice(0, 60) || 'store';
    for (let i = 0; i < 20; i++) {
      const slug = i === 0 ? base : `${base}-${i + 1}`;
      if (!(await this.sellers.exists({ slug }))) return slug;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  /** Never expose encrypted account numbers or raw storage keys. */
  present(s: Record<string, any>) {
    return {
      ...s,
      payoutMethods: (s.payoutMethods ?? []).map(({ accountNumberEnc: _e, ...m }: Record<string, unknown>) => m),
      kycDocuments: (s.kycDocuments ?? []).map((d: any) => ({ _id: d._id, type: d.type, status: d.status, note: d.note, mimeType: d.file?.mimeType, uploadedAt: d.file?.uploadedAt })),
    };
  }
}
