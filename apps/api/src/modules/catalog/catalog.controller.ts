import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  autocompleteQuerySchema,
  batchAdjustSchema,
  batchCreateSchema,
  BatchCreateInput,
  batchStatusSchema,
  brandCreateSchema,
  brandUpdateSchema,
  categoryCreateSchema,
  CategoryCreateInput,
  categoryUpdateSchema,
  currencySchema,
  CurrencyCode,
  cursorPageQuerySchema,
  moderateProductSchema,
  objectIdSchema,
  Permission,
  productCreateSchema,
  ProductCreateInput,
  productListQuerySchema,
  ProductListQuery,
  productUpdateSchema,
  ProductUpdateInput,
  sellerProductListQuerySchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, Public, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { InventoryService } from '../inventory/inventory.service';
import { ProductsService } from './products.service';
import { TaxonomyService } from './taxonomy.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const slugPipe = new ZodValidationPipe(z.string().max(120).regex(/^[a-z0-9-]+$/));
const currencyQuery = z.object({ currency: currencySchema.optional() });

// ===================================================================== public

@ApiTags('Catalog')
@Controller()
@Public()
export class CatalogController {
  constructor(
    private readonly taxonomy: TaxonomyService,
    private readonly products: ProductsService,
  ) {}

  @Get('categories')
  @ApiOperation({ summary: 'Category tree' })
  categories() {
    return this.taxonomy.tree();
  }

  @Get('categories/:slug')
  category(@Param('slug', slugPipe) slug: string) {
    return this.taxonomy.bySlug(slug);
  }

  @Get('brands')
  brands() {
    return this.taxonomy.listBrands();
  }

  @Get('products')
  @ApiOperation({ summary: 'Browse / search products with filters, sorting and cursor pagination' })
  @ApiZodQuery(productListQuerySchema)
  list(@Query(new ZodValidationPipe(productListQuerySchema)) q: ProductListQuery) {
    return this.products.list(q);
  }

  @Get('products/autocomplete')
  @ApiZodQuery(autocompleteQuerySchema)
  autocomplete(@Query(new ZodValidationPipe(autocompleteQuerySchema)) q: z.infer<typeof autocompleteQuerySchema>) {
    return this.products.autocomplete(q.q, q.limit);
  }

  // Declared before ":sellerSlug/:productSlug" so "id" is not taken as a seller slug.
  @Get('products/id/:id')
  byId(@Param('id', idPipe) id: string, @Query(new ZodValidationPipe(currencyQuery)) q: z.infer<typeof currencyQuery>) {
    return this.products.getById(id, q.currency as CurrencyCode | undefined);
  }

  @Get('products/:sellerSlug/:productSlug')
  @ApiOperation({ summary: 'Product page: full drug information, seller, generic alternatives, disclaimer' })
  bySlug(
    @Param('sellerSlug', slugPipe) sellerSlug: string,
    @Param('productSlug', slugPipe) productSlug: string,
    @Query(new ZodValidationPipe(currencyQuery)) q: z.infer<typeof currencyQuery>,
  ) {
    return this.products.getBySlugs(sellerSlug, productSlug, q.currency as CurrencyCode | undefined);
  }
}

// ===================================================================== seller

@ApiTags('Seller · Products & inventory')
@ApiBearerAuth()
@Controller('seller')
export class SellerCatalogController {
  constructor(
    private readonly products: ProductsService,
    private readonly inventory: InventoryService,
  ) {}

  @Get('products')
  @RequirePermissions(Permission.STORE_PRODUCTS_MANAGE)
  @ApiZodQuery(sellerProductListQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(sellerProductListQuerySchema)) q: z.infer<typeof sellerProductListQuerySchema>) {
    return this.products.sellerList(user, q);
  }

  @Get('products/:id')
  @RequirePermissions(Permission.STORE_PRODUCTS_MANAGE)
  get(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.products.sellerGet(user, id);
  }

  @Post('products')
  @RequirePermissions(Permission.STORE_PRODUCTS_MANAGE)
  @ApiOperation({ summary: 'Create a listing (starts in compliance review)' })
  @ApiZodBody(productCreateSchema)
  create(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(productCreateSchema)) body: ProductCreateInput, @ReqMeta() meta: RequestMeta) {
    return this.products.create(user, body, meta);
  }

  @Patch('products/:id')
  @RequirePermissions(Permission.STORE_PRODUCTS_MANAGE)
  @ApiOperation({ summary: 'Edit a listing. Changing regulated fields sends it back to review.' })
  @ApiZodBody(productUpdateSchema)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(productUpdateSchema)) body: ProductUpdateInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.products.update(user, id, body, meta);
  }

  @Delete('products/:id')
  @HttpCode(204)
  @RequirePermissions(Permission.STORE_PRODUCTS_MANAGE)
  async archive(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    await this.products.archive(user, id, meta);
  }

  @Get('products/:id/batches')
  @RequirePermissions(Permission.STORE_INVENTORY_MANAGE)
  batches(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.inventory.listBatches(user, id);
  }

  @Post('products/:id/batches')
  @RequirePermissions(Permission.STORE_INVENTORY_MANAGE)
  @ApiOperation({ summary: 'Receive stock: a new batch / lot with its expiry date' })
  @ApiZodBody(batchCreateSchema)
  addBatch(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(batchCreateSchema)) body: BatchCreateInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.inventory.addBatch(user, id, body, meta);
  }

  @Post('batches/:id/adjust')
  @RequirePermissions(Permission.STORE_INVENTORY_MANAGE)
  @ApiZodBody(batchAdjustSchema)
  adjust(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(batchAdjustSchema)) body: z.infer<typeof batchAdjustSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.inventory.adjustBatch(user, id, body.delta, body.reason, meta);
  }

  @Patch('batches/:id/status')
  @RequirePermissions(Permission.STORE_INVENTORY_MANAGE)
  @ApiOperation({ summary: 'Quarantine, recall or re-activate a batch' })
  @ApiZodBody(batchStatusSchema)
  status(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(batchStatusSchema)) body: z.infer<typeof batchStatusSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.inventory.setBatchStatus(user, id, body.status, body.reason, meta);
  }

  @Get('inventory/alerts')
  @RequirePermissions(Permission.STORE_INVENTORY_MANAGE)
  @ApiOperation({ summary: 'Low-stock products and near-expiry batches' })
  alerts(@CurrentUser() user: AuthUser) {
    return this.inventory.alerts(user);
  }
}

// ===================================================================== admin

@ApiTags('Admin · Catalog')
@ApiBearerAuth()
@Controller('admin')
export class AdminCatalogController {
  constructor(
    private readonly taxonomy: TaxonomyService,
    private readonly products: ProductsService,
  ) {}

  @Post('categories')
  @RequirePermissions(Permission.CATALOG_MANAGE)
  @ApiZodBody(categoryCreateSchema)
  createCategory(@CurrentUser() actor: AuthUser, @Body(new ZodValidationPipe(categoryCreateSchema)) body: CategoryCreateInput, @ReqMeta() meta: RequestMeta) {
    return this.taxonomy.createCategory(body, actor, meta);
  }

  @Patch('categories/:id')
  @RequirePermissions(Permission.CATALOG_MANAGE)
  @ApiZodBody(categoryUpdateSchema)
  updateCategory(
    @CurrentUser() actor: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(categoryUpdateSchema)) body: z.infer<typeof categoryUpdateSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.taxonomy.updateCategory(id, body, actor, meta);
  }

  @Post('brands')
  @RequirePermissions(Permission.CATALOG_MANAGE)
  @ApiZodBody(brandCreateSchema)
  createBrand(@CurrentUser() actor: AuthUser, @Body(new ZodValidationPipe(brandCreateSchema)) body: z.infer<typeof brandCreateSchema>, @ReqMeta() meta: RequestMeta) {
    return this.taxonomy.createBrand(body, actor, meta);
  }

  @Patch('brands/:id')
  @RequirePermissions(Permission.CATALOG_MANAGE)
  @ApiZodBody(brandUpdateSchema)
  updateBrand(
    @CurrentUser() actor: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(brandUpdateSchema)) body: z.infer<typeof brandUpdateSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.taxonomy.updateBrand(id, body, actor, meta);
  }

  @Get('products/moderation')
  @RequirePermissions(Permission.PRODUCTS_MODERATE)
  @ApiOperation({ summary: 'Listings awaiting compliance review' })
  @ApiZodQuery(cursorPageQuerySchema)
  queue(@Query(new ZodValidationPipe(cursorPageQuerySchema)) q: z.infer<typeof cursorPageQuerySchema>) {
    return this.products.moderationQueue(q.limit, q.cursor);
  }

  @Post('products/:id/moderate')
  @HttpCode(200)
  @RequirePermissions(Permission.PRODUCTS_MODERATE)
  @ApiZodBody(moderateProductSchema)
  moderate(
    @CurrentUser() actor: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(moderateProductSchema)) body: z.infer<typeof moderateProductSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.products.moderate(id, body.decision, body.note, actor, meta);
  }
}
