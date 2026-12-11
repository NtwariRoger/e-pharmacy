import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { couponSchema, deliveryZoneSchema, settingsUpdateSchema } from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { AuditLog } from '../../database/schemas/audit-log.schema';
import { Coupon } from '../../database/schemas/coupon.schema';
import { DeliveryZone } from '../../database/schemas/delivery-zone.schema';
import { Product } from '../../database/schemas/product.schema';
import { Review } from '../../database/schemas/review.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { Setting } from '../../database/schemas/setting.schema';
import { AuditService } from '../audit/audit.service';
import { SETTING_DEFAULTS, SettingsService } from '../settings/settings.service';

const SETTING_GROUP = (key: string) => key.split('.')[0];

/** Platform configuration managed from the admin panel: settings, zones, coupons, reviews, audit trail. */
@Injectable()
export class AdminConfigService {
  constructor(
    @InjectModel(ModelName.Setting) private readonly settingsModel: Model<Setting>,
    @InjectModel(ModelName.DeliveryZone) private readonly zones: Model<DeliveryZone>,
    @InjectModel(ModelName.Coupon) private readonly coupons: Model<Coupon>,
    @InjectModel(ModelName.Review) private readonly reviews: Model<Review>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.AuditLog) private readonly auditLogs: Model<AuditLog>,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- settings

  async getSettings() {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(SETTING_DEFAULTS)) out[key] = await this.settings.get(key as keyof typeof SETTING_DEFAULTS);
    return out;
  }

  async updateSettings(user: AuthUser, input: z.infer<typeof settingsUpdateSchema>, meta: RequestMeta) {
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined) continue;
      const before = await this.settings.get(key as keyof typeof SETTING_DEFAULTS);
      await this.settingsModel.updateOne(
        { key },
        { $set: { value, group: SETTING_GROUP(key), isSecret: false, updatedBy: new Types.ObjectId(user.id) } },
        { upsert: true },
      );
      changes[key] = { from: before, to: value };
    }
    this.settings.invalidate();
    await this.audit.log({ action: 'settings.update', actorId: user.id, actorRole: user.role, entityType: 'setting', changes, meta });
    return this.getSettings();
  }

  // ---------------------------------------------------------------- delivery zones

  listZones() {
    return this.zones.find().sort({ priority: -1, name: 1 }).lean();
  }

  async createZone(user: AuthUser, input: z.infer<typeof deliveryZoneSchema>, meta: RequestMeta) {
    const z0 = await this.zones.create(input);
    await this.audit.log({ action: 'zone.create', actorId: user.id, entityType: 'delivery_zone', entityId: z0._id, metadata: { code: input.code }, meta });
    return z0.toObject();
  }

  async updateZone(user: AuthUser, id: string, input: Partial<z.infer<typeof deliveryZoneSchema>>, meta: RequestMeta) {
    const z0 = await this.zones.findByIdAndUpdate(id, { $set: input }, { new: true, runValidators: true }).lean();
    if (!z0) throw new NotFoundException({ code: 'ZONE_NOT_FOUND', message: 'Zone not found' });
    await this.audit.log({ action: 'zone.update', actorId: user.id, entityType: 'delivery_zone', entityId: id, metadata: { fields: Object.keys(input) }, meta });
    return z0;
  }

  // ---------------------------------------------------------------- coupons

  listCoupons(q: { limit: number; cursor?: string }) {
    return this.coupons
      .find(cursorFilter(q.cursor))
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean()
      .then((rows) => toPage(rows, q.limit));
  }

  async createCoupon(user: AuthUser, input: z.infer<typeof couponSchema>, meta: RequestMeta) {
    if (await this.coupons.exists({ code: input.code })) throw new ConflictException({ code: 'COUPON_EXISTS', message: 'This code already exists' });
    const c = await this.coupons.create({ ...input, createdBy: new Types.ObjectId(user.id) });
    await this.audit.log({ action: 'coupon.create', actorId: user.id, entityType: 'coupon', entityId: c._id, metadata: { code: input.code }, meta });
    return c.toObject();
  }

  async updateCoupon(user: AuthUser, id: string, input: Record<string, unknown>, meta: RequestMeta) {
    delete input.code; // codes are immutable (they may be printed / shared already)
    const c = await this.coupons.findByIdAndUpdate(id, { $set: input }, { new: true, runValidators: true }).lean();
    if (!c) throw new NotFoundException({ code: 'COUPON_NOT_FOUND', message: 'Coupon not found' });
    await this.audit.log({ action: 'coupon.update', actorId: user.id, entityType: 'coupon', entityId: id, metadata: { fields: Object.keys(input) }, meta });
    return c;
  }

  // ---------------------------------------------------------------- reviews moderation

  listReviews(q: { status?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.status) filter.status = q.status;
    return this.reviews
      .find(filter)
      .populate('productId', 'name slug')
      .populate('userId', 'firstName lastName')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean()
      .then((rows) => toPage(rows as any, q.limit));
  }

  async moderateReview(user: AuthUser, id: string, status: string, note: string | undefined, meta: RequestMeta) {
    const r = await this.reviews.findByIdAndUpdate(id, { $set: { status, moderationNote: note } }, { new: true }).lean();
    if (!r) throw new NotFoundException({ code: 'REVIEW_NOT_FOUND', message: 'Review not found' });
    await recomputeRatings(this.reviews, this.products, this.sellers, r.productId, r.sellerId);
    await this.audit.log({ action: 'review.moderate', actorId: user.id, entityType: 'review', entityId: id, metadata: { status, note }, meta });
    return r;
  }

  // ---------------------------------------------------------------- audit trail

  async auditTrail(q: { action?: string; actorId?: string; entityType?: string; entityId?: string; from?: Date; to?: Date; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.action) filter.action = q.action.endsWith('*') ? { $regex: `^${q.action.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` } : q.action;
    if (q.actorId) filter.actorId = new Types.ObjectId(q.actorId);
    if (q.entityType) filter.entityType = q.entityType;
    if (q.entityId) filter.entityId = new Types.ObjectId(q.entityId);
    if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
    const rows = await this.auditLogs.find(filter).sort({ createdAt: -1, _id: -1 }).limit(q.limit + 1).lean();
    return toPage(rows as any, q.limit);
  }
}

/** Keep product and seller rating aggregates in sync with published reviews. */
export async function recomputeRatings(reviews: Model<Review>, products: Model<Product>, sellers: Model<Seller>, productId: Types.ObjectId, sellerId: Types.ObjectId) {
  const agg = async (match: Record<string, unknown>) => {
    const [r] = await reviews.aggregate<{ avg: number; n: number }>([{ $match: { ...match, status: 'published' } }, { $group: { _id: null, avg: { $avg: '$rating' }, n: { $sum: 1 } } }]);
    return { average: r ? Math.round(r.avg * 10) / 10 : 0, count: r?.n ?? 0 };
  };
  await products.updateOne({ _id: productId }, { $set: { rating: await agg({ productId }) } });
  await sellers.updateOne({ _id: sellerId }, { $set: { rating: await agg({ sellerId }) } });
}
