import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  cancelOrderSchema,
  checkoutSchema,
  CheckoutInput,
  objectIdSchema,
  orderListQuerySchema,
  Permission,
  placeOrderSchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AppRequest, AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { OrdersService } from './orders.service';

const idPipe = new ZodValidationPipe(objectIdSchema);

@ApiTags('Checkout & orders')
@ApiBearerAuth()
@Controller()
@RequirePermissions(Permission.ORDERS_PLACE)
export class CheckoutController {
  constructor(private readonly orders: OrdersService) {}

  @Post('checkout/quote')
  @HttpCode(200)
  @ApiOperation({ summary: 'Price the cart: sub-orders per seller, delivery fees, coupon, payment methods. Writes nothing.' })
  @ApiZodBody(checkoutSchema)
  quote(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(checkoutSchema)) body: CheckoutInput) {
    return this.orders.quote(user.id, body);
  }

  @Post('checkout/place')
  @ApiOperation({ summary: 'Place the order: reserves stock (FEFO) and creates one sub-order per seller, atomically' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique per checkout attempt (e.g. a UUID). Retries return the same order.' })
  @ApiZodBody(placeOrderSchema)
  place(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(placeOrderSchema)) body: CheckoutInput,
    @Req() req: AppRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    const key = req.header('idempotency-key');
    if (!key || !/^[A-Za-z0-9_-]{8,100}$/.test(key)) {
      throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Send an Idempotency-Key header (8–100 chars)' });
    }
    return this.orders.place(user.id, body, key, meta);
  }

  @Get('orders')
  @ApiZodQuery(orderListQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(orderListQuerySchema)) q: z.infer<typeof orderListQuerySchema>) {
    return this.orders.listMine(user.id, q);
  }

  @Get('orders/:id')
  @ApiOperation({ summary: 'Order with its sub-orders, items, status history and tracking' })
  get(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.orders.getMine(user.id, id);
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an unpaid order (stock is released immediately)' })
  @ApiZodBody(cancelOrderSchema)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(cancelOrderSchema)) body: z.infer<typeof cancelOrderSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.orders.cancelMine(user.id, id, body.reason, meta);
  }
}
