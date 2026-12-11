import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  kycUploadSchema,
  ledgerQuerySchema,
  lngLatSchema,
  objectIdSchema,
  payoutListQuerySchema,
  payoutMethodSchema,
  PayoutMethodInput,
  payoutRequestSchema,
  Permission,
  salesReportQuerySchema,
  sellerOrderActionSchema,
  SellerOrderAction,
  sellerOrderListQuerySchema,
  sellerProfileSchema,
  SellerProfileInput,
  sellerProfileUpdateSchema,
  sellerSettingsSchema,
  staffCreateSchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AppRequest, AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, Public, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { PayoutsService } from '../payouts/payouts.service';
import { UploadedBinary } from '../storage/storage.service';
import { SellerDashboardService } from './seller-dashboard.service';
import { SellerOrdersService } from './seller-orders.service';
import { SellersService } from './sellers.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const nearbyQuery = z.object({
  lng: z.coerce.number().min(-180).max(180),
  lat: z.coerce.number().min(-90).max(90),
  km: z.coerce.number().positive().max(100).default(15),
});

@ApiTags('Seller · store')
@ApiBearerAuth()
@Controller('seller')
export class SellerStoreController {
  constructor(
    private readonly sellers: SellersService,
    private readonly orders: SellerOrdersService,
    private readonly dashboard: SellerDashboardService,
    private readonly payouts: PayoutsService,
  ) {}

  // ---------------------------------------------------------------- store & onboarding

  @Get('store')
  @RequirePermissions(Permission.STORE_MANAGE)
  getStore(@CurrentUser() user: AuthUser) {
    return this.sellers.getMine(user);
  }

  @Post('store')
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiOperation({ summary: 'Create the store profile (status draft). Then upload KYC documents and submit.' })
  @ApiZodBody(sellerProfileSchema)
  create(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(sellerProfileSchema)) body: SellerProfileInput, @ReqMeta() meta: RequestMeta) {
    return this.sellers.create(user, body, meta);
  }

  @Patch('store')
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiOperation({ summary: 'Update the profile. Changing licence/legal details of an approved store sends it back to review.' })
  @ApiZodBody(sellerProfileUpdateSchema)
  update(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(sellerProfileUpdateSchema)) body: Partial<SellerProfileInput>, @ReqMeta() meta: RequestMeta) {
    return this.sellers.update(user, body, meta);
  }

  @Patch('store/settings')
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiZodBody(sellerSettingsSchema)
  settings(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(sellerSettingsSchema)) body: z.infer<typeof sellerSettingsSchema>) {
    return this.sellers.updateSettings(user, body);
  }

  @Post('store/kyc')
  @RequirePermissions(Permission.STORE_MANAGE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['type', 'file'], properties: { type: { type: 'string' }, file: { type: 'string', format: 'binary' } } } })
  kyc(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: UploadedBinary,
    @Body(new ZodValidationPipe(kycUploadSchema)) body: z.infer<typeof kycUploadSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    if (!file) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach the document' });
    return this.sellers.uploadKyc(user, body.type, file, meta);
  }

  @Post('store/submit')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiOperation({ summary: 'Submit the application for compliance review' })
  submit(@CurrentUser() user: AuthUser, @ReqMeta() meta: RequestMeta) {
    return this.sellers.submit(user, meta);
  }

  @Post('store/payout-methods')
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiZodBody(payoutMethodSchema)
  addMethod(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(payoutMethodSchema)) body: PayoutMethodInput, @ReqMeta() meta: RequestMeta) {
    return this.sellers.addPayoutMethod(user, body, meta);
  }

  @Delete('store/payout-methods/:id')
  @RequirePermissions(Permission.STORE_MANAGE)
  removeMethod(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.sellers.removePayoutMethod(user, id, meta);
  }

  @Post('store/payout-methods/:id/default')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_MANAGE)
  defaultMethod(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.sellers.setDefaultPayoutMethod(user, id);
  }

  @Get('staff')
  @RequirePermissions(Permission.STORE_MANAGE)
  staff(@CurrentUser() user: AuthUser) {
    return this.sellers.listStaff(user);
  }

  @Post('staff')
  @RequirePermissions(Permission.STORE_MANAGE)
  @ApiOperation({ summary: 'Create a pharmacist, rider or staff account for my store' })
  @ApiZodBody(staffCreateSchema)
  createStaff(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(staffCreateSchema)) body: z.infer<typeof staffCreateSchema>, @ReqMeta() meta: RequestMeta) {
    return this.sellers.createStaff(user, body, meta);
  }

  @Post('staff/:id/:state')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_MANAGE)
  staffState(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Param('state', new ZodValidationPipe(z.enum(['activate', 'deactivate']))) state: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.sellers.setStaffStatus(user, id, state === 'activate', meta);
  }

  // ---------------------------------------------------------------- orders

  @Get('orders')
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  @ApiZodQuery(sellerOrderListQuerySchema)
  listOrders(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(sellerOrderListQuerySchema)) q: z.infer<typeof sellerOrderListQuerySchema>) {
    return this.orders.list(user, q);
  }

  @Get('orders/:id')
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  getOrder(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.orders.get(user, id);
  }

  @Post('orders/:id/actions')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  @ApiOperation({ summary: 'accept · reject · ready_for_pickup · ship (courier) · picked_up_by_customer · courier_delivered' })
  @ApiZodBody(sellerOrderActionSchema)
  act(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(sellerOrderActionSchema)) body: SellerOrderAction, @ReqMeta() meta: RequestMeta) {
    return this.orders.act(user, id, body, meta);
  }

  @Post('orders/:id/resend-code')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  resend(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.orders.resendCode(user, id);
  }

  // ---------------------------------------------------------------- dashboard & money

  @Get('dashboard')
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  summary(@CurrentUser() user: AuthUser) {
    return this.dashboard.summary(user);
  }

  @Get('reports/sales')
  @RequirePermissions(Permission.STORE_WALLET_READ)
  @ApiZodQuery(salesReportQuerySchema)
  sales(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(salesReportQuerySchema)) q: z.infer<typeof salesReportQuerySchema>) {
    return this.dashboard.salesReport(user, q);
  }

  @Get('wallet')
  @RequirePermissions(Permission.STORE_WALLET_READ)
  @ApiOperation({ summary: 'Balances (pending escrow, available, reserved, due) and ledger statement' })
  @ApiZodQuery(ledgerQuerySchema)
  wallet(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(ledgerQuerySchema)) q: z.infer<typeof ledgerQuerySchema>) {
    return this.dashboard.walletStatement(user, q);
  }

  @Get('payouts')
  @RequirePermissions(Permission.STORE_WALLET_READ)
  @ApiZodQuery(payoutListQuerySchema)
  payoutsList(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(payoutListQuerySchema)) q: z.infer<typeof payoutListQuerySchema>) {
    return this.payouts.listMine(user, q);
  }

  @Post('payouts')
  @RequirePermissions(Permission.STORE_PAYOUTS_REQUEST)
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiZodBody(payoutRequestSchema)
  requestPayout(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(payoutRequestSchema)) body: z.infer<typeof payoutRequestSchema>,
    @Req() req: AppRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    const key = req.header('idempotency-key');
    if (key && !/^[A-Za-z0-9_-]{8,100}$/.test(key)) throw new BadRequestException({ code: 'BAD_IDEMPOTENCY_KEY', message: 'Invalid Idempotency-Key' });
    return this.payouts.request(user, body, key, meta);
  }

  @Post('payouts/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_PAYOUTS_REQUEST)
  cancelPayout(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.payouts.cancelMine(user, id, meta);
  }
}

@ApiTags('Stores')
@Controller('stores')
export class StoresController {
  constructor(private readonly sellers: SellersService) {}

  @Public()
  @Get('nearby')
  @ApiOperation({ summary: 'Approved pharmacies near a point, closest first' })
  @ApiZodQuery(nearbyQuery)
  nearby(@Query(new ZodValidationPipe(nearbyQuery)) q: z.infer<typeof nearbyQuery>) {
    lngLatSchema.parse([q.lng, q.lat]);
    return this.sellers.nearby(q.lng, q.lat, q.km);
  }

  @Public()
  @Get(':slug')
  store(@Param('slug', new ZodValidationPipe(z.string().regex(/^[a-z0-9-]{1,120}$/))) slug: string) {
    return this.sellers.publicStore(slug);
  }
}
