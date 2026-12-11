import { Body, Controller, Delete, Get, Global, HttpCode, Module, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { notificationListQuerySchema, objectIdSchema, Permission, pushTokenSchema } from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { EmailService } from './email.service';
import { NotificationService } from './notification.service';
import { SmsService } from './sms.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
@RequirePermissions(Permission.PROFILE_MANAGE)
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @ApiZodQuery(notificationListQuerySchema)
  list(@CurrentUser() user: AuthUser, @Query(new ZodValidationPipe(notificationListQuerySchema)) q: z.infer<typeof notificationListQuerySchema>) {
    return this.notifications.list(user.id, q);
  }

  @Get('unread-count')
  unread(@CurrentUser() user: AuthUser) {
    return this.notifications.unreadCount(user.id);
  }

  @Post('read-all')
  @HttpCode(200)
  readAll(@CurrentUser() user: AuthUser) {
    return this.notifications.markRead(user.id);
  }

  @Post(':id/read')
  @HttpCode(200)
  read(@CurrentUser() user: AuthUser, @Param('id', new ZodValidationPipe(objectIdSchema)) id: string) {
    return this.notifications.markRead(user.id, id);
  }

  @Post('push-tokens')
  @HttpCode(200)
  @ApiZodBody(pushTokenSchema)
  addToken(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(pushTokenSchema)) body: z.infer<typeof pushTokenSchema>) {
    return this.notifications.registerPushToken(user.id, body.token, body.platform);
  }

  @Delete('push-tokens')
  removeToken(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(pushTokenSchema.pick({ token: true }))) body: { token: string }) {
    return this.notifications.removePushToken(user.id, body.token);
  }
}

/** Global: any module can inject NotificationService / SmsService / EmailService. */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [SmsService, EmailService, NotificationService],
  exports: [SmsService, EmailService, NotificationService],
})
export class NotificationsModule {}
