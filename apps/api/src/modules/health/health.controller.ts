import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Connection } from 'mongoose';
import { Public } from '../../common/auth/decorators';
import { assertReplicaSet } from '../../database/database.module';

/** Liveness/readiness probe for Docker, load balancers and uptime monitors. */
@ApiTags('Health')
@Controller('health')
@SkipThrottle()
export class HealthController {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  @Public()
  @Get()
  async check() {
    try {
      await this.connection.db!.admin().ping();
      const rs = await assertReplicaSet(this.connection);
      return { status: 'ok', mongo: { up: true, transactions: rs.ok, topology: rs.detail }, uptime: Math.round(process.uptime()) };
    } catch {
      throw new ServiceUnavailableException({ code: 'UNHEALTHY', message: 'Database unavailable' });
    }
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
