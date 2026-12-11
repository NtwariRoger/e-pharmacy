import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ADMIN_ROLES } from '@ropharma/shared';
import { SettingsService } from '../../modules/settings/settings.service';
import { AppRequest } from '../auth/auth-user';

/** Paths that keep working in maintenance: sign-in (so admins can get in), webhooks (money must reconcile), health. */
const ALWAYS_OPEN = [/\/auth\//, /\/payments\/webhooks\//, /\/health/];
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * When `platform.maintenance_mode` is on, the API stays readable but refuses writes from everyone
 * except admin staff, with a 503 the web app shows as a maintenance banner. Runs after AuthGuard
 * so the caller's role is known.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly settings: SettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    if (READ_METHODS.has(req.method)) return true;
    if (!(await this.settings.get('platform.maintenance_mode'))) return true;
    if (req.user && ADMIN_ROLES.includes(req.user.role)) return true;
    const path = req.originalUrl ?? req.url;
    if (ALWAYS_OPEN.some((re) => re.test(path))) return true;
    throw new ServiceUnavailableException({ code: 'MAINTENANCE', message: 'RoPharma is undergoing maintenance. Please try again shortly.' });
  }
}
