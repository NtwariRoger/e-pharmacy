import { BadRequestException, Body, Controller, Get, HttpCode, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  assignRiderSchema,
  deliverSchema,
  objectIdSchema,
  Permission,
  riderActionSchema,
  riderDeliveryListQuerySchema,
  riderLocationSchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { UploadedBinary } from '../storage/storage.service';
import { DeliveryService } from './delivery.service';

const idPipe = new ZodValidationPipe(objectIdSchema);
const listQuery = z.object({ status: z.string().max(30).optional(), limit: z.coerce.number().int().min(1).max(100).default(20), cursor: z.string().max(300).optional() });

@ApiTags('Rider')
@ApiBearerAuth()
@Controller('rider/deliveries')
@RequirePermissions(Permission.DELIVERIES_PERFORM)
export class RiderController {
  constructor(private readonly deliveries: DeliveryService) {}

  @Get()
  @ApiOperation({ summary: 'scope=available: open jobs (area only) · active: mine in progress · history' })
  @ApiZodQuery(riderDeliveryListQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(riderDeliveryListQuerySchema)) q: z.infer<typeof riderDeliveryListQuerySchema>) {
    return this.deliveries.listForRider(user, q);
  }

  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.deliveries.getForRider(user, id);
  }

  @Post(':id/accept')
  @HttpCode(200)
  accept(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.deliveries.accept(user, id, meta);
  }

  @Post(':id/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'picked_up (sends the customer their handover code) · in_transit · failed · returned' })
  @ApiZodBody(riderActionSchema)
  status(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(riderActionSchema)) body: z.infer<typeof riderActionSchema>, @ReqMeta() meta: RequestMeta) {
    if (body.action === 'accept') return this.deliveries.accept(user, id, meta);
    return this.deliveries.riderAction(user, id, body.action, body.reason, meta);
  }

  @Post(':id/location')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiZodBody(riderLocationSchema)
  location(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(riderLocationSchema)) body: z.infer<typeof riderLocationSchema>) {
    return this.deliveries.updateLocation(user, id, body.location as [number, number]);
  }

  @Post(':id/proof')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: 6 * 1024 * 1024, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { photo: { type: 'string', format: 'binary' } } } })
  proof(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @UploadedFile() photo: UploadedBinary) {
    if (!photo) throw new BadRequestException({ code: 'FILE_REQUIRED', message: 'Attach a photo' });
    return this.deliveries.uploadProof(user, id, photo);
  }

  @Post(':id/deliver')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Complete with the customer’s 6-digit handover code (and cash confirmation for COD)' })
  @ApiZodBody(deliverSchema)
  deliver(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(deliverSchema)) body: z.infer<typeof deliverSchema>, @ReqMeta() meta: RequestMeta) {
    return this.deliveries.deliver(user, id, body, meta);
  }
}

@ApiTags('Deliveries')
@ApiBearerAuth()
@Controller()
export class DeliveryManagementController {
  constructor(private readonly deliveries: DeliveryService) {}

  @Get('orders/:id/tracking')
  @RequirePermissions(Permission.ORDERS_PLACE)
  @ApiOperation({ summary: 'Customer: delivery status, rider and live location' })
  track(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    return this.deliveries.trackOrder(user.id, id);
  }

  @Get('seller/deliveries')
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  @ApiZodQuery(listQuery)
  sellerList(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(listQuery)) q: z.infer<typeof listQuery>) {
    if (!user.sellerId) throw new BadRequestException({ code: 'NOT_A_SELLER', message: 'Not a store account' });
    return this.deliveries.adminList(q, user.sellerId);
  }

  @Get('seller/riders')
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  sellerRiders(@CurrentUser() user: AuthUser) {
    return this.deliveries.listRiders(user);
  }

  @Post('seller/deliveries/:id/assign')
  @HttpCode(200)
  @RequirePermissions(Permission.STORE_ORDERS_MANAGE)
  @ApiZodBody(assignRiderSchema)
  sellerAssign(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(assignRiderSchema)) body: z.infer<typeof assignRiderSchema>, @ReqMeta() meta: RequestMeta) {
    return this.deliveries.assign(user, id, body.riderId, meta);
  }

  @Get('admin/deliveries')
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiZodQuery(listQuery)
  adminList(@Query(new ZodValidationPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.deliveries.adminList(q);
  }

  @Get('admin/riders')
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  adminRiders(@CurrentUser() user: AuthUser) {
    return this.deliveries.listRiders(user);
  }

  @Post('admin/deliveries/:id/assign')
  @HttpCode(200)
  @RequirePermissions(Permission.DELIVERIES_MANAGE)
  @ApiZodBody(assignRiderSchema)
  adminAssign(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string, @Body(new ZodValidationPipe(assignRiderSchema)) body: z.infer<typeof assignRiderSchema>, @ReqMeta() meta: RequestMeta) {
    return this.deliveries.assign(user, id, body.riderId, meta);
  }
}
