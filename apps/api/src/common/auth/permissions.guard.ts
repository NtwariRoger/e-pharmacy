import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permission, Role } from '@ropharma/shared';
import { AppRequest } from './auth-user';
import { PERMISSIONS_KEY } from './decorators';

/**
 * Global guard (runs after AuthGuard): enforces @RequirePermissions(...).
 * Ownership checks ("is this MY order?") are done in services, because they need the data.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required?.length) return true;

    const user = context.switchToHttp().getRequest<AppRequest>().user;
    if (!user) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Not allowed' });
    if (user.role === Role.SUPER_ADMIN) return true;

    const missing = required.filter((p) => !user.permissions.has(p));
    if (missing.length) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You do not have permission to do this' });
    }
    return true;
  }
}
