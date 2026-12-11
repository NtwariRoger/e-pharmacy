import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  adminPaymentListQuerySchema,
  initiatePaymentSchema,
  InitiatePaymentInput,
  objectIdSchema,
  PaymentProvider,
  PAYMENT_PROVIDERS,
  paymentGatewaySettingsSchema,
  Permission,
  refundSchema,
  RefundInput,
} from '@ropharma/shared';
import { z } from 'zod';
import { AppRequest, AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, Public, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { AuditService } from '../audit/audit.service';
import { GatewayConfigService } from './gateways/gateway-config.service';
import { WebhookInput } from './gateways/types';
import { PaymentsService } from './payments.service';
import { RefundsService } from './refunds.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const providerPipe = new ZodValidationPipe(z.enum(PAYMENT_PROVIDERS as [string, ...string[]]));
const simulateSchema = z.object({ outcome: z.enum(['successful', 'failed']), amount: z.number().int().positive().optional() });

/** URL slug → provider ("mtn-momo" → "mtn_momo"). */
const slugPipe = new ZodValidationPipe(
  z
    .string()
    .transform((s) => s.replace(/-/g, '_'))
    .pipe(z.enum(PAYMENT_PROVIDERS as [string, ...string[]])),
);

function webhookInput(req: AppRequest): WebhookInput {
  const raw = (req as AppRequest & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  return { rawBody: raw, body: req.body, headers: req.headers, query: req.query as Record<string, unknown> };
}

@ApiTags('Payments')
@ApiBearerAuth()
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  @RequirePermissions(Permission.ORDERS_PLACE)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Start paying an order. MoMo/Airtel: a USSD prompt is pushed to the phone. Stripe: returns clientSecret. Flutterwave/PayPal: returns redirectUrl.',
  })
  @ApiZodBody(initiatePaymentSchema)
  initiate(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(initiatePaymentSchema)) body: InitiatePaymentInput, @ReqMeta() meta: RequestMeta) {
    return this.payments.initiate(user, body, meta);
  }

  @Get(':id')
  @RequirePermissions(Permission.ORDERS_PLACE)
  get(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.payments.getForUser(user, id);
  }

  @Post(':id/refresh')
  @HttpCode(200)
  @RequirePermissions(Permission.ORDERS_PLACE)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Check the status with the provider now (after returning from a hosted page / approving on the phone)' })
  refresh(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.payments.refresh(user, id);
  }

  @Post(':id/simulate')
  @HttpCode(200)
  @RequirePermissions(Permission.ORDERS_PLACE)
  @ApiOperation({ summary: 'DEV/TEST ONLY: complete a simulated payment (gateway without credentials). Disabled in production.' })
  @ApiZodBody(simulateSchema)
  simulate(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(simulateSchema)) body: z.infer<typeof simulateSchema>) {
    return this.payments.simulate(user, id, body.outcome, body.amount);
  }

  // ---------------------------------------------------------------- webhooks (public, signature-verified)

  @Public()
  @Post('webhooks/:provider')
  @HttpCode(200)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiExcludeEndpoint()
  webhook(@Param('provider', slugPipe) provider: string, @Req() req: AppRequest) {
    return this.payments.handleWebhook(provider as PaymentProvider, webhookInput(req));
  }

  /** MTN MoMo calls back with PUT, to {MOMO_CALLBACK_URL}/{MOMO_CALLBACK_SECRET}. */
  @Public()
  @Put('webhooks/mtn-momo/:secret')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  momoCallback(@Param('secret') secret: string, @Req() req: AppRequest) {
    const input = webhookInput(req);
    input.query = { ...input.query, secret };
    return this.payments.handleWebhook(PaymentProvider.MTN_MOMO, input);
  }

  @Public()
  @Post('webhooks/mtn-momo/:secret')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  momoCallbackPost(@Param('secret') secret: string, @Req() req: AppRequest) {
    return this.momoCallback(secret, req);
  }
}

@ApiTags('Admin · payments & refunds')
@ApiBearerAuth()
@Controller('admin')
export class AdminPaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
    private readonly gatewayConfig: GatewayConfigService,
    private readonly audit: AuditService,
  ) {}

  @Get('payments')
  @RequirePermissions(Permission.FINANCE_READ)
  @ApiZodQuery(adminPaymentListQuerySchema)
  list(@Query(new ZodValidationPipe(adminPaymentListQuerySchema)) q: z.infer<typeof adminPaymentListQuerySchema>) {
    return this.payments.adminList(q);
  }

  @Get('payments/:id')
  @RequirePermissions(Permission.FINANCE_READ)
  get(@Param('id', idPipe) id: string) {
    return this.payments.adminGet(id);
  }

  @Post('payments/:id/recheck')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_MANAGE)
  recheck(@Param('id', idPipe) id: string) {
    return this.payments.adminRecheck(id);
  }

  @Post('orders/:id/refunds')
  @RequirePermissions(Permission.REFUNDS_MANAGE)
  @ApiOperation({ summary: 'Refund a paid order (whole order or one sub-order, full or partial)' })
  @ApiZodBody(refundSchema)
  refund(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(refundSchema)) body: RefundInput, @ReqMeta() meta: RequestMeta) {
    return this.refunds.refund({ orderId: id, subOrderId: body.subOrderId, amount: body.amount, reason: body.reason, by: user.id, meta });
  }

  @Get('orders/:id/refunds')
  @RequirePermissions(Permission.FINANCE_READ)
  listRefunds(@Param('id', idPipe) id: string) {
    return this.refunds.listForOrder(id);
  }

  @Get('refunds/attention')
  @RequirePermissions(Permission.REFUNDS_MANAGE)
  @ApiOperation({ summary: 'Refunds that failed at the gateway or await a manual (COD/bank) transfer' })
  attention() {
    return this.refunds.listFailed();
  }

  @Post('refunds/:transactionId/retry')
  @HttpCode(200)
  @RequirePermissions(Permission.REFUNDS_MANAGE)
  @ApiZodBody(z.object({ manualReference: z.string().trim().min(3).max(200).optional() }))
  retry(
    @CurrentUser() user: AuthUser,
    @Param('transactionId', idPipe) id: string,
    @Body(new ZodValidationPipe(z.object({ manualReference: z.string().trim().min(3).max(200).optional() }))) body: { manualReference?: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.refunds.retryOrComplete(id, user.id, body.manualReference, meta);
  }

  // ---------------------------------------------------------------- gateway credentials

  @Get('settings/payment-gateways')
  @RequirePermissions(Permission.PAYMENT_SETTINGS_MANAGE)
  @ApiOperation({ summary: 'Which gateway credentials are set (values are never returned)' })
  async gateways() {
    return Promise.all((['mtn_momo', 'airtel_money', 'stripe', 'flutterwave', 'paypal'] as PaymentProvider[]).map((p) => this.gatewayConfig.describe(p)));
  }

  @Put('settings/payment-gateways/:provider')
  @RequirePermissions(Permission.PAYMENT_SETTINGS_MANAGE)
  @ApiZodBody(paymentGatewaySettingsSchema)
  async saveGateway(
    @CurrentUser() user: AuthUser,
    @Param('provider', providerPipe) provider: string,
    @Body(new ZodValidationPipe(paymentGatewaySettingsSchema.omit({ provider: true }))) body: { enabled: boolean; credentials: Record<string, string> },
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.gatewayConfig.save(provider as PaymentProvider, body.enabled, body.credentials, user.id);
    await this.audit.log({
      action: 'settings.payment_gateway.update',
      actorId: user.id,
      entityType: 'setting',
      metadata: { provider, enabled: body.enabled, keysChanged: Object.keys(body.credentials).filter((k) => body.credentials[k]) },
      meta,
    });
    return this.gatewayConfig.describe(provider as PaymentProvider);
  }
}
