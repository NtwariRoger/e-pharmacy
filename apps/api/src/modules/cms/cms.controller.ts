import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  bannerSchema,
  CMS_PAGE_TYPES,
  cmsListQuerySchema,
  cmsPageSchema,
  objectIdSchema,
  Permission,
  reviewCreateSchema,
  reviewListQuerySchema,
  reviewReplySchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, Public, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { ReviewsService } from '../reviews/reviews.service';
import { CmsService } from './cms.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const typePipe = new ZodValidationPipe(z.enum(CMS_PAGE_TYPES));
const slugPipe = new ZodValidationPipe(z.string().regex(/^[a-z0-9-]{2,120}$/));
const placementQuery = z.object({ placement: z.enum(['home_hero', 'home_strip', 'category_top', 'checkout']).optional() });

@ApiTags('Content')
@Controller()
export class ContentController {
  constructor(
    private readonly cms: CmsService,
    private readonly reviews: ReviewsService,
  ) {}

  @Public()
  @Get('content')
  @ApiZodQuery(cmsListQuerySchema)
  list(@Query(new ZodValidationPipe(cmsListQuerySchema)) q: z.infer<typeof cmsListQuerySchema>) {
    return this.cms.listPublished(q);
  }

  @Public()
  @Get('content/:type/:slug')
  page(@Param('type', typePipe) type: string, @Param('slug', slugPipe) slug: string) {
    return this.cms.getPublished(type, slug);
  }

  @Public()
  @Get('banners')
  @ApiZodQuery(placementQuery)
  banners(@Query(new ZodValidationPipe(placementQuery)) q: z.infer<typeof placementQuery>) {
    return this.cms.activeBanners(q.placement);
  }

  // ---------------------------------------------------------------- reviews

  @Public()
  @Get('products/id/:id/reviews')
  @ApiZodQuery(reviewListQuerySchema)
  productReviews(@Param('id', idPipe) id: string, @Query(new ZodValidationPipe(reviewListQuerySchema)) q: z.infer<typeof reviewListQuerySchema>) {
    return this.reviews.listForProduct(id, q);
  }

  @ApiBearerAuth()
  @Post('reviews')
  @RequirePermissions(Permission.REVIEWS_WRITE)
  @ApiZodBody(reviewCreateSchema)
  createReview(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(reviewCreateSchema)) body: z.infer<typeof reviewCreateSchema>) {
    return this.reviews.create(user, body);
  }

  @ApiBearerAuth()
  @Post('reviews/:id/flag')
  @HttpCode(200)
  @RequirePermissions(Permission.PROFILE_MANAGE)
  flag(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.reviews.flag(user, id);
  }

  @ApiBearerAuth()
  @Post('seller/reviews/:id/reply')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiZodBody(reviewReplySchema)
  reply(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(reviewReplySchema)) body: z.infer<typeof reviewReplySchema>) {
    return this.reviews.reply(user, id, body.body);
  }
}

@ApiTags('Admin · content')
@ApiBearerAuth()
@Controller('admin/cms')
@RequirePermissions(Permission.CMS_MANAGE)
export class AdminCmsController {
  constructor(private readonly cms: CmsService) {}

  @Get('pages')
  @ApiZodQuery(cmsListQuerySchema)
  list(@Query(new ZodValidationPipe(cmsListQuerySchema)) q: z.infer<typeof cmsListQuerySchema>) {
    return this.cms.adminList(q);
  }

  @Get('pages/:id')
  get(@Param('id', idPipe) id: string) {
    return this.cms.adminGet(id);
  }

  @Post('pages')
  @ApiZodBody(cmsPageSchema)
  create(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(cmsPageSchema)) body: z.infer<typeof cmsPageSchema>, @ReqMeta() meta: RequestMeta) {
    return this.cms.create(user, body, meta);
  }

  @Patch('pages/:id')
  update(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(cmsPageSchema.partial())) body: Partial<z.infer<typeof cmsPageSchema>>, @ReqMeta() meta: RequestMeta) {
    return this.cms.update(user, id, body, meta);
  }

  @Delete('pages/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.cms.remove(user, id, meta);
  }

  @Get('banners')
  banners() {
    return this.cms.adminBanners();
  }

  @Post('banners')
  @ApiZodBody(bannerSchema)
  createBanner(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(bannerSchema)) body: z.infer<typeof bannerSchema>, @ReqMeta() meta: RequestMeta) {
    return this.cms.createBanner(user, body, meta);
  }

  @Patch('banners/:id')
  updateBanner(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(bannerSchema.partial())) body: Partial<z.infer<typeof bannerSchema>>, @ReqMeta() meta: RequestMeta) {
    return this.cms.updateBanner(user, id, body, meta);
  }
}
