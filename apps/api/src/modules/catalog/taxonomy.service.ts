import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CategoryCreateInput } from '@ropharma/shared';
import { z } from 'zod';
import { brandCreateSchema, categoryUpdateSchema } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { Brand } from '../../database/schemas/brand.schema';
import { Category } from '../../database/schemas/category.schema';
import { Product } from '../../database/schemas/product.schema';
import { AuditService } from '../audit/audit.service';

interface CategoryNode {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  icon?: string;
  imageUrl?: string;
  rxByDefault?: boolean;
  translations?: unknown;
  children: CategoryNode[];
}

/** Categories (tree) and brands. Public reads, admin writes (catalog:manage). */
@Injectable()
export class TaxonomyService {
  private treeCache?: { at: number; tree: CategoryNode[] };

  constructor(
    @InjectModel(ModelName.Category) private readonly categories: Model<Category>,
    @InjectModel(ModelName.Brand) private readonly brands: Model<Brand>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- categories

  /** Full active tree, cached for 5 minutes (it is on every page of the storefront). */
  async tree(): Promise<CategoryNode[]> {
    if (this.treeCache && Date.now() - this.treeCache.at < 300_000) return this.treeCache.tree;
    const all = await this.categories
      .find({ isActive: true })
      .select('name slug parentId icon imageUrl rxByDefault translations sortOrder')
      .sort({ sortOrder: 1, name: 1 })
      .lean();
    const byId = new Map<string, CategoryNode>();
    for (const c of all) byId.set(c._id.toString(), { ...(c as any), children: [] });
    const roots: CategoryNode[] = [];
    for (const c of all) {
      const node = byId.get(c._id.toString())!;
      const parent = c.parentId ? byId.get(c.parentId.toString()) : undefined;
      if (parent) parent.children.push(node);
      else if (!c.parentId) roots.push(node);
    }
    this.treeCache = { at: Date.now(), tree: roots };
    return roots;
  }

  async bySlug(slug: string) {
    const cat = await this.categories.findOne({ slug, isActive: true }).lean();
    if (!cat) throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found' });
    const [ancestors, children] = await Promise.all([
      this.categories.find({ _id: { $in: cat.ancestors } }).select('name slug').lean(),
      this.categories.find({ parentId: cat._id, isActive: true }).select('name slug icon').sort({ sortOrder: 1 }).lean(),
    ]);
    // Breadcrumb order: root → parent.
    const order = new Map(cat.ancestors.map((id, i) => [id.toString(), i]));
    ancestors.sort((a, b) => order.get(b._id.toString())! - order.get(a._id.toString())!);
    return { ...cat, breadcrumb: ancestors, children };
  }

  async createCategory(input: CategoryCreateInput, actor: AuthUser, meta: RequestMeta) {
    const ancestors = await this.ancestorsFor(input.parentId ?? null);
    const cat = await this.categories.create({ ...input, parentId: input.parentId ?? null, ancestors });
    this.treeCache = undefined;
    await this.audit.log({ action: 'catalog.category.create', actorId: actor.id, actorRole: actor.role, entityType: 'category', entityId: cat._id, meta });
    return cat.toObject();
  }

  async updateCategory(id: string, input: z.infer<typeof categoryUpdateSchema>, actor: AuthUser, meta: RequestMeta) {
    const cat = await this.categories.findById(id);
    if (!cat) throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found' });

    const { parentId, ...rest } = input;
    if (parentId !== undefined && String(parentId ?? '') !== String(cat.parentId ?? '')) {
      // Moving a category would invalidate descendants' ancestors and products' categoryPath.
      // Keep it simple and safe: only leaf categories without products can move.
      const [hasChildren, hasProducts] = await Promise.all([
        this.categories.exists({ parentId: cat._id }),
        this.products.exists({ categoryPath: cat._id }),
      ]);
      if (hasChildren || hasProducts) {
        throw new BadRequestException({ code: 'CATEGORY_IN_USE', message: 'Only empty leaf categories can be moved' });
      }
      if (parentId === id) throw new BadRequestException({ code: 'CATEGORY_CYCLE', message: 'A category cannot be its own parent' });
      cat.parentId = parentId ? new Types.ObjectId(parentId) : null;
      cat.ancestors = await this.ancestorsFor(parentId ?? null);
    }
    cat.set(rest);
    await cat.save();
    this.treeCache = undefined;
    await this.audit.log({ action: 'catalog.category.update', actorId: actor.id, actorRole: actor.role, entityType: 'category', entityId: cat._id, changes: input, meta });
    return cat.toObject();
  }

  private async ancestorsFor(parentId: string | null): Promise<Types.ObjectId[]> {
    if (!parentId) return [];
    const parent = await this.categories.findById(parentId).select('ancestors').lean();
    if (!parent) throw new BadRequestException({ code: 'PARENT_NOT_FOUND', message: 'Parent category not found' });
    return [parent._id, ...parent.ancestors];
  }

  // ---------------------------------------------------------------- brands

  listBrands() {
    return this.brands.find({ isActive: true }).select('name slug logoUrl manufacturer').sort({ name: 1 }).lean();
  }

  async createBrand(input: z.infer<typeof brandCreateSchema>, actor: AuthUser, meta: RequestMeta) {
    const brand = await this.brands.create(input);
    await this.audit.log({ action: 'catalog.brand.create', actorId: actor.id, actorRole: actor.role, entityType: 'brand', entityId: brand._id, meta });
    return brand.toObject();
  }

  async updateBrand(id: string, input: Partial<z.infer<typeof brandCreateSchema>>, actor: AuthUser, meta: RequestMeta) {
    const brand = await this.brands.findByIdAndUpdate(id, { $set: input }, { new: true, runValidators: true });
    if (!brand) throw new NotFoundException({ code: 'BRAND_NOT_FOUND', message: 'Brand not found' });
    if (input.name) await this.products.updateMany({ brandId: brand._id }, { $set: { brandName: brand.name } });
    await this.audit.log({ action: 'catalog.brand.update', actorId: actor.id, actorRole: actor.role, entityType: 'brand', entityId: brand._id, changes: input, meta });
    return brand.toObject();
  }
}
