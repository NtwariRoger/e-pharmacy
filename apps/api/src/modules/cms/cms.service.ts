import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { bannerSchema, cmsPageSchema } from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Banner, CmsPage } from '../../database/schemas/cms.schema';
import { AuditService } from '../audit/audit.service';

type PageInput = z.infer<typeof cmsPageSchema>;
type BannerInput = z.infer<typeof bannerSchema>;

/**
 * Content: pages, blog / health tips, FAQs, legal texts (Markdown, en/rw/fr) and homepage banners.
 * Bodies are stored as Markdown and rendered by the web app with raw HTML disabled, so content
 * editors cannot inject scripts.
 */
@Injectable()
export class CmsService {
  constructor(
    @InjectModel(ModelName.CmsPage) private readonly pages: Model<CmsPage>,
    @InjectModel(ModelName.Banner) private readonly banners: Model<Banner>,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- public

  async listPublished(q: { type?: string; tag?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { status: 'published', publishedAt: { $lte: new Date() }, ...cursorFilter(q.cursor) };
    if (q.type) filter.type = q.type;
    if (q.tag) filter.tags = q.tag;
    const sort: Record<string, 1 | -1> = q.type === 'faq' ? { position: 1, createdAt: -1, _id: -1 } : { createdAt: -1, _id: -1 };
    const rows = await this.pages.find(filter).select('-body -authorId -updatedBy').sort(sort).limit(q.limit + 1).lean();
    return toPage(rows, q.limit);
  }

  async getPublished(type: string, slug: string) {
    const p = await this.pages.findOne({ type, slug, status: 'published', publishedAt: { $lte: new Date() } }).select('-authorId -updatedBy').lean();
    if (!p) throw new NotFoundException({ code: 'PAGE_NOT_FOUND', message: 'Page not found' });
    return p;
  }

  activeBanners(placement?: string) {
    const now = new Date();
    const filter: Record<string, unknown> = {
      isActive: true,
      $and: [{ $or: [{ startsAt: null }, { startsAt: { $lte: now } }] }, { $or: [{ endsAt: null }, { endsAt: { $gte: now } }] }],
    };
    if (placement) filter.placement = placement;
    return this.banners.find(filter).select('-createdBy').sort({ position: 1 }).limit(20).lean();
  }

  // ---------------------------------------------------------------- admin

  async adminList(q: { type?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { ...cursorFilter(q.cursor) };
    if (q.type) filter.type = q.type;
    const rows = await this.pages.find(filter).select('-body').sort({ createdAt: -1, _id: -1 }).limit(q.limit + 1).lean();
    return toPage(rows, q.limit);
  }

  async adminGet(id: string) {
    const p = await this.pages.findById(id).lean();
    if (!p) throw new NotFoundException({ code: 'PAGE_NOT_FOUND', message: 'Page not found' });
    return p;
  }

  async create(user: AuthUser, input: PageInput, meta: RequestMeta) {
    if (await this.pages.exists({ type: input.type, slug: input.slug })) throw new ConflictException({ code: 'SLUG_TAKEN', message: 'This slug is already used' });
    const p = await this.pages.create({
      ...input,
      publishedAt: input.status === 'published' ? input.publishedAt ?? new Date() : input.publishedAt,
      authorId: new Types.ObjectId(user.id),
      updatedBy: new Types.ObjectId(user.id),
    });
    await this.audit.log({ action: 'cms.page.create', actorId: user.id, entityType: 'cms_page', entityId: p._id, metadata: { slug: input.slug, status: input.status }, meta });
    return p.toObject();
  }

  async update(user: AuthUser, id: string, input: Partial<PageInput>, meta: RequestMeta) {
    const current = await this.pages.findById(id).lean();
    if (!current) throw new NotFoundException({ code: 'PAGE_NOT_FOUND', message: 'Page not found' });
    const set: Record<string, unknown> = { ...input, updatedBy: new Types.ObjectId(user.id) };
    if (input.status === 'published' && !current.publishedAt && !input.publishedAt) set.publishedAt = new Date();
    const p = await this.pages.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean();
    await this.audit.log({ action: 'cms.page.update', actorId: user.id, entityType: 'cms_page', entityId: id, metadata: { fields: Object.keys(input) }, meta });
    return p;
  }

  async remove(user: AuthUser, id: string, meta: RequestMeta) {
    // Archive rather than delete: published legal texts must stay retrievable.
    await this.pages.updateOne({ _id: id }, { $set: { status: 'archived', updatedBy: new Types.ObjectId(user.id) } });
    await this.audit.log({ action: 'cms.page.archive', actorId: user.id, entityType: 'cms_page', entityId: id, meta });
    return { ok: true };
  }

  adminBanners() {
    return this.banners.find().sort({ placement: 1, position: 1 }).lean();
  }

  async createBanner(user: AuthUser, input: BannerInput, meta: RequestMeta) {
    const b = await this.banners.create({ ...input, createdBy: new Types.ObjectId(user.id) });
    await this.audit.log({ action: 'cms.banner.create', actorId: user.id, entityType: 'banner', entityId: b._id, meta });
    return b.toObject();
  }

  async updateBanner(user: AuthUser, id: string, input: Partial<BannerInput>, meta: RequestMeta) {
    const b = await this.banners.findByIdAndUpdate(id, { $set: input }, { new: true, runValidators: true }).lean();
    if (!b) throw new NotFoundException({ code: 'BANNER_NOT_FOUND', message: 'Banner not found' });
    await this.audit.log({ action: 'cms.banner.update', actorId: user.id, entityType: 'banner', entityId: id, meta });
    return b;
  }
}
