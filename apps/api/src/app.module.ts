import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthGuard } from './common/auth/auth.guard';
import { MaintenanceGuard } from './common/guards/maintenance.guard';
import { RedisThrottlerStorage } from './common/guards/redis-throttler.storage';
import { PermissionsGuard } from './common/auth/permissions.guard';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter';
import { RequestIdMiddleware } from './common/middleware/request-id.middleware';
import { SanitizeMiddleware } from './common/middleware/sanitize.middleware';
import { env } from './config/env';
import { DatabaseModule } from './database/database.module';
import { AuditModule } from './modules/audit/audit.service';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.controller';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { UsersModule } from './modules/users/users.module';
import { CommerceModule } from './modules/commerce.module';
import { QueueModule } from './modules/queue/queue.service';
import { SellerContextModule } from './modules/sellers/seller-context.service';
import { SettingsModule } from './modules/settings/settings.service';
import { StorageModule } from './modules/storage/storage.service';

@Module({
  imports: [
    DatabaseModule,
    // Global per-IP limit; credential endpoints add stricter @Throttle limits. Counters live in
    // Redis when THROTTLE_REDIS=true (required with more than one API instance).
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
        skipIf: () => env().NODE_ENV === 'test',
        storage: env().THROTTLE_REDIS ? new RedisThrottlerStorage(env().REDIS_URL) : undefined,
      }),
    }),
    AuditModule,
    QueueModule,
    StorageModule,
    NotificationsModule,
    SettingsModule,
    SellerContextModule,
    AuthModule,
    UsersModule,
    CommerceModule,
    HealthModule,
  ],
  providers: [
    // Order matters: rate-limit → authenticate → maintenance → authorise.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware, SanitizeMiddleware).forRoutes('{*splat}');
  }
}
