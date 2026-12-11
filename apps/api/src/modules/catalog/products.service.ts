import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import {
  convertMinor,
  CurrencyCode,
  ProductCreateInput,
  ProductListQuery,
  ProductStatus,
  ProductUpdateInput,
  SellerStatus,
} from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { escapeRegex, slugify } from '../../common/geo';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import {
  decodeOffsetCursor,
  encodeOffsetCursor,
  encodeSortCursor,
  sortCursorFilter,
} from '../../common/pagination/sort-cursor';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { Brand } from '../../database/schemas/brand.schema';
import { Category } from '../../database/schemas/category.schema';
import { Product } from '../../database/schemas/product.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { AuditService } from '../audit/audit.service';
import { SellerContextService } from '../sellers/seller-context.service';
import { SettingsService } from '../settings/settings.service';

/** Fields shown on product cards (lists, search, alternatives). */
const CARD_FIELDS =
  'name slug genericName brandName strength packSize dosageForm images price compareAtPrice currency ' +
  'isRx isControlled minAge coldChain rating stock.available sellerId categoryId createdAt salesCount';

/** Changing any of these on a live listing sends it back to compliance review. */
const REGULATED_FIELDS: (keyof ProductUpdateInput)[] = [
  'name', 'genericName', 'activeIngredients', 'strength', 'dosageForm', 'isRx', 'isControlled', 'minAge', 'categoryId',
];

const SORTS = {
  popular: { field: 'salesCount', dir: -1 },
  newest: { field: 'createdAt', dir: -1 },
  price_asc: { field: 'price', dir: 1 },
  price_desc: { field: 'price', dir: -1 },
  rating: { field: 'rating.average', dir: -1 },
} as const;

export const MEDICAL_DISCLAIMER =
  'Information on this page is for general guidance and does not replace professional medical advice. ' +
  'Always read the label and consult a doctor or pharmacist before use, especially if you are pregnant, ' +
  'breastfeeding, taking other medicines or have a medical condition.';

@Injectable()
export class ProductsService {
  constructor(
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.Category) private readonly categories: Model<Category>,
    @InjectModel(ModelName.Brand) private readonly brands: Model<Brand>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    private readonly settings: SettingsService,
    private readonly sellerCtx: SellerContextService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ public catalog

  /** Base filter for anything customers can see. */
  private async publicFilter(): Promise<Record<string, unknown>> {
    const filter: Record<string, unknown> = { status: ProductStatus.ACTIVE };
    // "block" policy: controlled substances are not offered online at all (spec §6).
    if ((await this.settings.get('rx.controlled_substances_policy')) === 'block') filter.isControlled = { $ne: true };
    return filter;
  }

  async list(q: ProductListQuery) {
    const filter = await this.publicFilter();

    if (q.category) {
      const cat = await this.categories.findOne({ slug: q.category, isActive: true }).select('_id').lean();
      if (!cat) return { items: [], nextCursor: null };
      filter.categoryPath = cat._id;
    }
    if (q.brand) {
      const brand = await this.brands.findOne({ slug: q.brand }).select('_id').lean();
      if (!brand) return { items: [], nextCursor: null };
      filter.brandId = brand._id;
    }
    if (q.seller) {
      const seller = await this.sellers.findOne({ slug: q.seller, status: SellerStatus.APPROVED }).select('_id').lean();
      if (!seller) return { items: [], nextCursor: null };
      filter.sellerId = seller._id;
    }
    if (q.rx !== undefined) filter.isRx = q.rx;
    if (q.minPrice !== undefined || q.maxPrice !== undefined) {
      filter.price = {
        ...(q.minPrice !== undefined ? { $gte: q.minPrice } : {}),
        ...(q.maxPrice !== undefined ? { $lte: q.maxPrice } : {}),
      };
    }
    if (q.minRating !== undefined) filter['rating.average'] = { $gte: q.minRating };
    if (q.inStock) filter['stock.available'] = { $gt: 0 };

    const page = q.q ? await this.search(q, filter) : await this.browse(q, filter);
    return { ...page, items: await this.decorateCards(page.items, q.currency as CurrencyCode | undefined) };
  }

  /** Keyset-paginated browse with a chosen sort. */
  private async browse(q: ProductListQuery, filter: Record<string, unknown>) {
    const sortKey = q.sort && q.sort !== 'relevance' ? q.sort : 'popular';
    const { field, dir } = SORTS[sortKey];
    const cursor = sortCursorFilter(field, dir, q.cursor);
    const rows = await this.products
      .find(Object.keys(cursor).length ? { $and: [filter, cursor] } : filter)
      .select(CARD_FIELDS)
      .sort({ [field]: dir, _id: dir })
      .limit(q.limit + 1)
      .lean();
    const hasMore = rows.length > q.limit;
    const items = hasMore ? rows.slice(0, q.limit) : rows;
    const last = items[items.length - 1] as Record<string, any> | undefined;
    const lastValue = last ? (field === 'rating.average' ? last.rating?.average : last[field]) : null;
    return { items, nextCursor: hasMore && last ? encodeSortCursor(lastValue ?? null, last._id) : null };
  }

  /**
   * Full-text search by brand, generic name or active ingredient.
   * - Atlas: $search with fuzzy matching (typos like "paracetmol") on the products_search index.
   * - Local/dev: MongoDB $text, then a prefix match if $text finds nothing.
   * Relevance-ranked results use an offset cursor (first 1,000 hits).
   */
  private async search(q: ProductListQuery, filter: Record<string, unknown>) {
    const offset = decodeOffsetCursor(q.cursor);
    const sort = q.sort && q.sort !== 'relevance' ? SORTS[q.sort] : null;
    let rows: Record<string, any>[];

    if (env().ATLAS_SEARCH_ENABLED) {
      const pipeline: PipelineStage[] = [
        {
          $search: {
            index: env().ATLAS_SEARCH_INDEX,
            compound: {
              should: [
                { text: { query: q.q, path: 'name', score: { boost: { value: 5 } }, fuzzy: { maxEdits: 1, prefixLength: 2 } } },
                { text: { query: q.q, path: ['genericName', 'brandName'], score: { boost: { value: 3 } }, fuzzy: { maxEdits: 1, prefixLength: 2 } } },
                { text: { query: q.q, path: ['activeIngredients.name', 'tags'], fuzzy: { maxEdits: 1, prefixLength: 2 } } },
              ],
              minimumShouldMatch: 1,
              filter: [{ equals: { path: 'status', value: ProductStatus.ACTIVE } }],
            },
          },
        } as PipelineStage,
        { $match: filter },
        ...(sort ? [{ $sort: { [sort.field]: sort.dir, _id: sort.dir } } as PipelineStage] : []),
        { $skip: offset },
        { $limit: q.limit + 1 },
        { $project: Object.fromEntries(CARD_FIELDS.split(' ').map((f) => [f, 1])) },
      ];
      rows = await this.products.aggregate(pipeline);
    } else {
      const base = this.products.find({ ...filter, $text: { $search: q.q! } }).select(CARD_FIELDS);
      if (sort) base.sort({ [sort.field]: sort.dir, _id: sort.dir });
      else base.select({ score: { $meta: 'textScore' } }).sort({ score: { $meta: 'textScore' } });
      rows = await base.skip(offset).limit(q.limit + 1).lean();

      if (rows.length === 0 && offset === 0) {
        // Prefix fallback so "amox" finds "Amoxicillin" while typing.
        const rx = new RegExp('^' + escapeRegex(q.q!), 'i');
        rows = await this.products
          .find({ ...filter, $or: [{ name: rx }, { genericName: rx }, { brandName: rx }] })
          .select(CARD_FIELDS)
          .sort({ salesCount: -1, _id: -1 })
          .limit(q.limit + 1)
          .lean();
      }
    }

    const hasMore = rows.length > q.limit;
    const items = hasMore ? rows.slice(0, q.limit) : rows;
    for (const r of items) delete r.score;
    return { items, nextCursor: hasMore ? encodeOffsetCursor(offset + q.limit) : null };
  }

  /** Search-as-you-type suggestions (names and generic names). */
  async autocomplete(term: string, limit: number) {
    const filter = await this.publicFilter();
    if (env().ATLAS_SEARCH_ENABLED) {
      return this.products.aggregate([
        {
          $search: {
            index: env().ATLAS_SEARCH_INDEX,
            compound: {
              should: [
                { autocomplete: { query: term, path: 'name', fuzzy: { maxEdits: 1, prefixLength: 1 } } },
                { autocomplete: { query: term, path: 'genericName', fuzzy: { maxEdits: 1, prefixLength: 1 } } },
              ],
              minimumShouldMatch: 1,
            },
          },
        } as PipelineStage,
        { $match: filter },
        { $limit: limit },
        { $project: { name: 1, slug: 1, genericName: 1, strength: 1, sellerId: 1 } },
      ]);
    }
    const rx = new RegExp('^' + escapeRegex(term), 'i');
    return this.products
      .find({ ...filter, $or: [{ name: rx }, { genericName: rx }] })
      .select('name slug genericName strength sellerId')
      .sort({ salesCount: -1 })
      .limit(limit)
      .lean();
  }

  /** Product page by "/{sellerSlug}/{productSlug}" (SEO-friendly URLs). */
  async getBySlugs(sellerSlug: string, productSlug: string, currency?: CurrencyCode) {
    const seller = await this.sellers.findOne({ slug: sellerSlug, status: SellerStatus.APPROVED }).select('_id').lean();
    if (!seller) throw notFound();
    const product = await this.products.findOne({ ...(await this.publicFilter()), sellerId: seller._id, slug: productSlug }).lean();
    if (!product) throw notFound();
    return this.detail(product, currency);
  }

  async getById(id: string, currency?: CurrencyCode) {
    const product = await this.products.findOne({ ...(await this.publicFilter()), _id: id }).lean();
    if (!product) throw notFound();
    return this.detail(product, currency);
  }

  private async detail(product: Record<string, any>, currency?: CurrencyCode) {
    const [seller, category, alternatives] = await Promise.all([
      this.sellers
        .findById(product.sellerId)
        .select('businessName slug type logoUrl rating address.city address.district location supervisingPharmacist.fullName settings.pickupEnabled')
        .lean(),
      this.categories.findById(product.categoryId).select('name slug ancestors').lean(),
      this.alternativesFor(product, 6),
    ]);
    const [decorated] = await this.decorateCards([product], currency, true);
    return {
      ...decorated,
      seller,
      category,
      alternatives: await this.decorateCards(alternatives, currency),
      disclaimer: MEDICAL_DISCLAIMER,
      requiresPrescriptionNotice: product.isRx
        ? 'Prescription-only medicine: upload a valid prescription at checkout. A licensed pharmacist will verify it before dispatch.'
        : undefined,
    };
  }

  /**
   * "Generic alternatives": other active listings with the same generic medicine (or the same
   * master-catalogue entry), cheapest first, same strength ranked first.
   */
  async alternativesFor(product: Record<string, any>, limit: number) {
    const or: Record<string, unknown>[] = [];
    if (product.masterDrugId) or.push({ masterDrugId: product.masterDrugId });
    if (product.genericKey) or.push({ genericKey: product.genericKey });
    if (!or.length) return [];
    const rows = await this.products
      .find({ ...(await this.publicFilter()), _id: { $ne: product._id }, $or: or })
      .select(CARD_FIELDS)
      .sort({ price: 1 })
      .limit(limit * 3)
      .lean();
    rows.sort((a, b) => Number(b.strength === product.strength) - Number(a.strength === product.strength) || a.price - b.price);
    return rows.slice(0, limit);
  }

  /** Attach seller name/slug and a display-currency price to product cards (2 queries total). */
  private async decorateCards(rows: Record<string, any>[], currency?: CurrencyCode, full = false) {
    if (!rows.length) return rows;
    const sellerIds = [...new Set(rows.map((r) => r.sellerId?.toString()).filter(Boolean))];
    const sellers = await this.sellers.find({ _id: { $in: sellerIds } }).select('businessName slug').lean();
    const byId = new Map(sellers.map((s) => [s._id.toString(), { name: s.businessName, slug: s.slug }]));
    const rates = currency ? await this.settings.get('currency.rates') : undefined;
    return rows.map((r) => ({
      ...r,
      images: full ? r.images : r.images?.slice(0, 1),
      seller: byId.get(r.sellerId?.toString()),
      inStock: (r.stock?.available ?? 0) > 0,
      ...(currency && rates && currency !== r.currency
        ? { displayPrice: { amount: convertMinor(r.price, r.currency, currency, rates), currency } }
        : {}),
    }));
  }

  // ================================================================ seller listings

  async sellerList(user: AuthUser, q: { status?: string; q?: string; limit: number; cursor?: string }) {
    const seller = await this.sellerCtx.requireSeller(user);
    const filter: Record<string, unknown> = { sellerId: seller._id };
    if (q.status) filter.status = q.status;
    if (q.q) {
      const rx = new RegExp('^' + escapeRegex(q.q), 'i');
      filter.$and = [{ $or: [{ name: rx }, { sku: rx }, { genericName: rx }] }];
    }
    Object.assign(filter, cursorFilter(q.cursor));
    const rows = await this.products
      .find(filter)
      .select('name sku slug status price currency stock isRx images createdAt moderation')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async sellerGet(user: AuthUser, id: string) {
    const seller = await this.sellerCtx.requireSeller(user);
    const product = await this.products.findOne({ _id: id, sellerId: seller._id }).lean();
    if (!product) throw notFound();
    return product;
  }

  /** New listings always start in compliance review (spec §8: admins approve listings). */
  async create(user: AuthUser, input: ProductCreateInput, meta: RequestMeta) {
    const seller = await this.sellerCtx.requireApprovedSeller(user);
    const { category, categoryPath } = await this.resolveCategory(input.categoryId);
    const brand = input.brandId ? await this.resolveBrand(input.brandId) : undefined;

    const product = await this.products.create({
      ...input,
      sellerId: seller._id,
      slug: await this.uniqueSlug(seller._id, [input.name, input.strength, input.packSize].filter(Boolean).join(' ')),
      isRx: input.isRx ?? category.rxByDefault ?? false,
      brandId: brand?._id,
      brandName: brand?.name,
      manufacturer: input.manufacturer ?? brand?.manufacturer,
      categoryPath,
      currency: 'RWF',
      status: ProductStatus.PENDING_REVIEW,
      stock: { available: 0, lowStockThreshold: input.lowStockThreshold ?? 10 },
    });
    await this.audit.log({ action: 'product.create', actorId: user.id, actorRole: user.role, entityType: 'product', entityId: product._id, metadata: { sku: input.sku }, meta });
    return product.toObject();
  }

  async update(user: AuthUser, id: string, input: ProductUpdateInput, meta: RequestMeta) {
    const seller = await this.sellerCtx.requireApprovedSeller(user);
    const product = await this.products.findOne({ _id: id, sellerId: seller._id });
    if (!product) throw notFound();
    if ([ProductStatus.RECALLED, ProductStatus.SUSPENDED].includes(product.status as any)) {
      throw new BadRequestException({ code: 'PRODUCT_LOCKED', message: `A ${product.status} product can only be changed by compliance` });
    }

    const { lowStockThreshold, brandId, categoryId, ...rest } = input;
    const changed: Record<string, unknown> = {};
    if (categoryId && categoryId !== product.categoryId.toString()) {
      const { categoryPath } = await this.resolveCategory(categoryId);
      product.categoryId = new Types.ObjectId(categoryId);
      product.categoryPath = categoryPath;
      changed.categoryId = categoryId;
    }
    if (brandId !== undefined) {
      const brand = await this.resolveBrand(brandId);
      product.brandId = brand._id;
      product.brandName = brand.name;
      changed.brandId = brandId;
    }
    if (lowStockThreshold !== undefined) product.set('stock.lowStockThreshold', lowStockThreshold);
    for (const [k, v] of Object.entries(rest)) {
      if (v === undefined) continue;
      changed[k] = v;
      product.set(k, v);
    }
    const price = product.price;
    if (product.compareAtPrice && product.compareAtPrice <= price) product.compareAtPrice = 0;

    const needsReview = REGULATED_FIELDS.some((f) => f in changed);
    if (needsReview && product.status === ProductStatus.ACTIVE) {
      product.status = ProductStatus.PENDING_REVIEW;
      product.set('moderation.note', 'Regulated fields changed; re-review required');
    }
    await product.save();
    await this.audit.log({
      action: 'product.update',
      actorId: user.id,
      actorRole: user.role,
      entityType: 'product',
      entityId: product._id,
      changes: changed,
      metadata: needsReview ? { sentToReview: true } : undefined,
      meta,
    });
    return product.toObject();
  }

  async archive(user: AuthUser, id: string, meta: RequestMeta) {
    const seller = await this.sellerCtx.requireApprovedSeller(user);
    const res = await this.products.updateOne(
      { _id: id, sellerId: seller._id, status: { $nin: [ProductStatus.RECALLED, ProductStatus.SUSPENDED] } },
      { $set: { status: ProductStatus.ARCHIVED } },
    );
    if (!res.matchedCount) throw notFound();
    await this.audit.log({ action: 'product.archive', actorId: user.id, actorRole: user.role, entityType: 'product', entityId: id, meta });
  }

  // ================================================================ admin moderation

  async moderationQueue(limit: number, cursor?: string) {
    const rows = await this.products
      .find({ status: ProductStatus.PENDING_REVIEW, ...cursorFilter(cursor) })
      .select('name sku genericName strength isRx isControlled sellerId categoryId images price createdAt updatedAt moderation')
      .populate('sellerId', 'businessName slug status')
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();
    return toPage(rows, limit);
  }

  async moderate(id: string, decision: 'approve' | 'reject' | 'suspend', note: string | undefined, actor: AuthUser, meta: RequestMeta) {
    const product = await this.products.findById(id);
    if (!product) throw notFound();
    if (decision === 'approve') {
      const seller = await this.sellers.findById(product.sellerId).select('status').lean();
      if (seller?.status !== SellerStatus.APPROVED) {
        throw new BadRequestException({ code: 'SELLER_NOT_APPROVED', message: 'Approve the seller before its listings' });
      }
    }
    const before = product.status;
    product.status = { approve: ProductStatus.ACTIVE, reject: ProductStatus.REJECTED, suspend: ProductStatus.SUSPENDED }[decision];
    product.set('moderation', { reviewedBy: new Types.ObjectId(actor.id), reviewedAt: new Date(), note });
    await product.save();
    await this.audit.log({
      action: `product.moderate.${decision}`,
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'product',
      entityId: product._id,
      changes: { status: { from: before, to: product.status } },
      metadata: { note },
      meta,
    });
    return product.toObject();
  }

  // ================================================================ helpers

  private async resolveCategory(id: string) {
    const category = await this.categories.findOne({ _id: id, isActive: true }).select('ancestors rxByDefault').lean();
    if (!category) throw new BadRequestException({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found' });
    return { category, categoryPath: [category._id, ...category.ancestors] };
  }

  private async resolveBrand(id: string) {
    const brand = await this.brands.findOne({ _id: id, isActive: true }).select('name manufacturer').lean();
    if (!brand) throw new BadRequestException({ code: 'BRAND_NOT_FOUND', message: 'Brand not found' });
    return brand;
  }

  private async uniqueSlug(sellerId: Types.ObjectId, text: string): Promise<string> {
    const base = slugify(text);
    for (let i = 0; i < 50; i++) {
      const candidate = i === 0 ? base : `${base}-${i + 1}`;
      if (!(await this.products.exists({ sellerId, slug: candidate }))) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  }
}

function notFound() {
  return new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found' });
}
