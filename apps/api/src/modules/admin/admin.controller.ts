import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  adminCancelOrderSchema,
  adminOrderListQuerySchema,
  adminSellerListQuerySchema,
  auditQuerySchema,
  couponSchema,
  deliveryZoneSchema,
  disputeResolutionSchema,
  disputeSchema,
  objectIdSchema,
  payoutCompleteSchema,
  payoutDecisionSchema,
  payoutListQuerySchema,
  Permission,
  recallSchema,
  reportQuerySchema,
  reviewModerationSchema,
  sellerDecisionSchema,
  settingsUpdateSchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { PayoutsService } from '../payouts/payouts.service';
import { AdminConfigService } from './admin-config.service';
import { AdminOrdersService } from './admin-orders.service';
import { AdminSellersService } from './admin-sellers.service';
import { RecallsService } from './recalls.service';
import { ReportsService, toCsv } from './reports.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const pageQuery = z.object({ status: z.string().max(30).optional(), limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().max(300).optional() });
const reportKinds = z.enum(['sales', 'top-sellers', 'top-products', 'payments', 'tax', 'reconciliation', 'compliance']);

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly sellers: AdminSellersService,
    private readonly orders: AdminOrdersService,
    private readonly config: AdminConfigService,
    private readonly reports: ReportsService,
    private readonly recalls: RecallsService,
    private readonly payouts: PayoutsService,
  ) {}

  // ---------------------------------------------------------------- dashboard & reports

  @Get('dashboard')
  @RequirePermissions(Permission.ADMIN_DASHBOARD_READ)
  dashboard() {
    return this.reports.overview();
  }

  @Get('reports/:kind')
  @RequirePermissions(Permission.REPORTS_READ)
  @ApiOperation({ summary: 'sales · top-sellers · top-products · payments · tax · reconciliation · compliance (format=csv to download)' })
  @ApiZodQuery(reportQuerySchema)
  async report(
    @Param('kind', new ZodValidationPipe(reportKinds)) kind: z.infer<typeof reportKinds>,
    @Query(new ZodValidationPipe(reportQuerySchema)) q: z.infer<typeof reportQuerySchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data: any =
      kind === 'sales' ? await this.reports.sales(q)
      : kind === 'top-sellers' ? await this.reports.topSellers(q)
      : kind === 'top-products' ? await this.reports.topProducts(q)
      : kind === 'payments' ? await this.reports.payments(q)
      : kind === 'tax' ? await this.reports.tax(q)
      : kind === 'reconciliation' ? await this.reports.reconciliation(q)
      : await this.reports.compliance(q);
    if (q.format !== 'csv') return data;
    const rows = data.rows ?? data.licenceExpiringWithin60Days ?? [];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ropharma-${kind}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return toCsv(rows);
  }

  // ---------------------------------------------------------------- sellers

  @Get('sellers')
  @RequirePermissions(Permission.SELLERS_VERIFY)
  @ApiZodQuery(adminSellerListQuerySchema)
  listSellers(@Query(new ZodValidationPipe(adminSellerListQuerySchema)) q: z.infer<typeof adminSellerListQuerySchema>) {
    return this.sellers.list(q);
  }

  @Get('sellers/:id')
  @RequirePermissions(Permission.SELLERS_VERIFY)
  @ApiOperation({ summary: 'Application with KYC documents (signed links; viewing is audited)' })
  getSeller(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.sellers.get(user, id, meta);
  }

  @Post('sellers/:id/decision')
  @HttpCode(200)
  @RequirePermissions(Permission.SELLERS_VERIFY)
  @ApiZodBody(sellerDecisionSchema)
  decideSeller(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(sellerDecisionSchema)) body: z.infer<typeof sellerDecisionSchema>, @ReqMeta() meta: RequestMeta) {
    return this.sellers.decide(user, id, body, meta);
  }

  // ---------------------------------------------------------------- orders & disputes

  @Get('orders')
  @RequirePermissions(Permission.ORDERS_READ_ALL)
  @ApiZodQuery(adminOrderListQuerySchema)
  listOrders(@Query(new ZodValidationPipe(adminOrderListQuerySchema)) q: z.infer<typeof adminOrderListQuerySchema>) {
    return this.orders.list(q);
  }

  @Get('orders/:id')
  @RequirePermissions(Permission.ORDERS_READ_ALL)
  getOrder(@Param('id', idPipe) id: string) {
    return this.orders.get(id);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(Permission.ORDERS_MANAGE_ALL)
  @ApiZodBody(adminCancelOrderSchema)
  cancelOrder(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(adminCancelOrderSchema)) body: z.infer<typeof adminCancelOrderSchema>, @ReqMeta() meta: RequestMeta) {
    return this.orders.cancel(user, id, body.reason, meta);
  }

  @Get('disputes')
  @RequirePermissions(Permission.ORDERS_MANAGE_ALL)
  @ApiZodQuery(pageQuery)
  disputes(@Query(new ZodValidationPipe(pageQuery)) q: z.infer<typeof pageQuery>) {
    return this.orders.listDisputes(q);
  }

  @Post('disputes/:subOrderId/resolve')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_MANAGE)
  @ApiZodBody(disputeResolutionSchema)
  resolve(@CurrentUser() user: AuthUser, @Param('subOrderId', idPipe) id: string, @Body(new ZodValidationPipe(disputeResolutionSchema)) body: z.infer<typeof disputeResolutionSchema>, @ReqMeta() meta: RequestMeta) {
    return this.orders.resolveDispute(user, id, body, meta);
  }

  // ---------------------------------------------------------------- payouts

  @Get('payouts')
  @RequirePermissions(Permission.FINANCE_READ)
  @ApiZodQuery(payoutListQuerySchema)
  listPayouts(@Query(new ZodValidationPipe(payoutListQuerySchema)) q: z.infer<typeof payoutListQuerySchema>) {
    return this.payouts.list(q);
  }

  @Post('payouts/:id/decision')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_APPROVE)
  @ApiOperation({ summary: 'Approve (mobile money is sent immediately) or reject (funds return to the seller)' })
  @ApiZodBody(payoutDecisionSchema)
  decidePayout(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(payoutDecisionSchema)) body: z.infer<typeof payoutDecisionSchema>, @ReqMeta() meta: RequestMeta) {
    return this.payouts.decide(user, id, body.decision, body.reason, meta);
  }

  @Post('payouts/:id/complete')
  @HttpCode(200)
  @RequirePermissions(Permission.PAYOUTS_APPROVE)
  @ApiOperation({ summary: 'Record the outcome of a bank transfer done outside the platform' })
  @ApiZodBody(payoutCompleteSchema)
  completePayout(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(payoutCompleteSchema)) body: z.infer<typeof payoutCompleteSchema>, @ReqMeta() meta: RequestMeta) {
    return this.payouts.complete(id, body.outcome, body.providerReference, body.reason, user.id, meta);
  }

  // ---------------------------------------------------------------- settings, zones, coupons

  @Get('settings')
  @RequirePermissions(Permission.SETTINGS_MANAGE)
  settings() {
    return this.config.getSettings();
  }

  @Patch('settings')
  @RequirePermissions(Permission.SETTINGS_MANAGE)
  @ApiZodBody(settingsUpdateSchema)
  updateSettings(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(settingsUpdateSchema)) body: z.infer<typeof settingsUpdateSchema>, @ReqMeta() meta: RequestMeta) {
    return this.config.updateSettings(user, body, meta);
  }

  @Get('delivery-zones')
  @RequirePermissions(Permission.DELIVERY_ZONES_MANAGE)
  zones() {
    return this.config.listZones();
  }

  @Post('delivery-zones')
  @RequirePermissions(Permission.DELIVERY_ZONES_MANAGE)
  @ApiZodBody(deliveryZoneSchema)
  createZone(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(deliveryZoneSchema)) body: z.infer<typeof deliveryZoneSchema>, @ReqMeta() meta: RequestMeta) {
    return this.config.createZone(user, body, meta);
  }

  @Patch('delivery-zones/:id')
  @RequirePermissions(Permission.DELIVERY_ZONES_MANAGE)
  updateZone(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(deliveryZoneSchema.partial())) body: Partial<z.infer<typeof deliveryZoneSchema>>, @ReqMeta() meta: RequestMeta) {
    return this.config.updateZone(user, id, body, meta);
  }

  @Get('coupons')
  @RequirePermissions(Permission.MARKETING_MANAGE)
  @ApiZodQuery(pageQuery)
  coupons(@Query(new ZodValidationPipe(pageQuery)) q: z.infer<typeof pageQuery>) {
    return this.config.listCoupons(q);
  }

  @Post('coupons')
  @RequirePermissions(Permission.MARKETING_MANAGE)
  @ApiZodBody(couponSchema)
  createCoupon(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(couponSchema)) body: z.infer<typeof couponSchema>, @ReqMeta() meta: RequestMeta) {
    return this.config.createCoupon(user, body, meta);
  }

  @Patch('coupons/:id')
  @RequirePermissions(Permission.MARKETING_MANAGE)
  updateCoupon(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(z.object({ isActive: z.boolean().optional(), endsAt: z.coerce.date().optional(), usageLimit: z.number().int().positive().optional(), description: z.string().max(300).optional() }).strict())) body: Record<string, unknown>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.config.updateCoupon(user, id, body, meta);
  }

  // ---------------------------------------------------------------- reviews, recalls, audit

  @Get('reviews')
  @RequirePermissions(Permission.PRODUCTS_MODERATE)
  @ApiZodQuery(pageQuery)
  reviews(@Query(new ZodValidationPipe(pageQuery)) q: z.infer<typeof pageQuery>) {
    return this.config.listReviews(q);
  }

  @Post('reviews/:id/moderate')
  @HttpCode(200)
  @RequirePermissions(Permission.PRODUCTS_MODERATE)
  @ApiZodBody(reviewModerationSchema)
  moderate(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(reviewModerationSchema)) body: z.infer<typeof reviewModerationSchema>, @ReqMeta() meta: RequestMeta) {
    return this.config.moderateReview(user, id, body.status, body.note, meta);
  }

  @Post('recalls')
  @RequirePermissions(Permission.RECALLS_MANAGE)
  @ApiOperation({ summary: 'Recall batches: pulled from sale immediately, affected customers notified' })
  @ApiZodBody(recallSchema)
  recall(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(recallSchema)) body: z.infer<typeof recallSchema>, @ReqMeta() meta: RequestMeta) {
    return this.recalls.recall(user, body, meta);
  }

  @Get('audit-logs')
  @RequirePermissions(Permission.AUDIT_READ)
  @ApiZodQuery(auditQuerySchema)
  auditLogs(@Query(new ZodValidationPipe(auditQuerySchema)) q: z.infer<typeof auditQuerySchema>) {
    return this.config.auditTrail(q);
  }
}

/** Customer side of disputes (lives here to share the service). */
@ApiTags('Checkout & orders')
@ApiBearerAuth()
@Controller('orders')
export class CustomerDisputesController {
  constructor(private readonly orders: AdminOrdersService) {}

  @Post(':id/disputes')
  @RequirePermissions(Permission.ORDERS_PLACE)
  @ApiOperation({ summary: 'Report a problem with a delivered order (within 7 days). Pauses the seller payout.' })
  @ApiZodBody(disputeSchema)
  open(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(disputeSchema)) body: z.infer<typeof disputeSchema>, @ReqMeta() meta: RequestMeta) {
    return this.orders.openDispute(user.id, id, body.subOrderId, body.reason, meta);
  }
}

