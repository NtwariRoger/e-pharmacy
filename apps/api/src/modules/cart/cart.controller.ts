import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { cartAddSchema, cartMergeSchema, cartUpdateSchema, objectIdSchema } from '@ropharma/shared';
import { z } from 'zod';
import { AppRequest, AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, Public } from '../../common/auth/decorators';
import { ApiZodBody, ZodValidationPipe } from '../../common/validation/zod';
import { CartOwner, CartService } from './cart.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Signed-in users get their account cart (Bearer token). Guests send a UUID they generate
 * once and keep in local storage as `X-Guest-Id`; after sign-in, call POST /cart/merge.
 */
function ownerOf(req: AppRequest): CartOwner {
  if (req.user) return { userId: req.user.id };
  const guestId = req.header('x-guest-id');
  if (guestId && UUID.test(guestId)) return { guestId: guestId.toLowerCase() };
  throw new BadRequestException({ code: 'CART_OWNER_REQUIRED', message: 'Sign in or send an X-Guest-Id header (UUID)' });
}

@ApiTags('Cart')
@ApiBearerAuth()
@ApiHeader({ name: 'X-Guest-Id', required: false, description: 'Client-generated UUID for guest carts' })
@Controller('cart')
@Public()
export class CartController {
  constructor(private readonly cart: CartService) {}

  @Get()
  view(@Req() req: AppRequest) {
    return this.cart.view(ownerOf(req));
  }

  @Post('items')
  @HttpCode(200)
  @ApiZodBody(cartAddSchema)
  add(@Req() req: AppRequest, @Body(new ZodValidationPipe(cartAddSchema)) body: z.infer<typeof cartAddSchema>) {
    return this.cart.add(ownerOf(req), body.productId, body.quantity);
  }

  @Patch('items/:productId')
  @ApiZodBody(cartUpdateSchema)
  update(
    @Req() req: AppRequest,
    @Param('productId', idPipe) productId: string,
    @Body(new ZodValidationPipe(cartUpdateSchema)) body: z.infer<typeof cartUpdateSchema>,
  ) {
    return this.cart.update(ownerOf(req), productId, body.quantity);
  }

  @Delete('items/:productId')
  remove(@Req() req: AppRequest, @Param('productId', idPipe) productId: string) {
    return this.cart.remove(ownerOf(req), productId);
  }

  @Delete()
  @HttpCode(204)
  async clear(@Req() req: AppRequest) {
    await this.cart.clear(ownerOf(req));
  }

  @Post('merge')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move a guest cart into the signed-in user cart' })
  @ApiZodBody(cartMergeSchema)
  merge(@CurrentUser() user: AuthUser | undefined, @Body(new ZodValidationPipe(cartMergeSchema)) body: z.infer<typeof cartMergeSchema>) {
    if (!user) throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Authentication required' });
    return this.cart.merge(user.id, body.guestId.toLowerCase());
  }
}
