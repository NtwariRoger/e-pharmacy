import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@ropharma/shared';
import { AppRequest, AuthUser, RequestMeta, requestMeta } from './auth-user';

export const IS_PUBLIC_KEY = 'isPublic';
export const PERMISSIONS_KEY = 'permissions';

/**
 * Everything is authenticated by default (AuthGuard is global). Opt out explicitly with @Public(),
 * which makes forgetting a guard fail safe.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Require ALL listed permissions. Checked by PermissionsGuard. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(PERMISSIONS_KEY, permissions);

/** Inject the authenticated user. */
export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<AppRequest>().user as AuthUser;
});

/** Inject { ip, userAgent, requestId } for audit logging. */
export const ReqMeta = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestMeta => {
  return requestMeta(ctx.switchToHttp().getRequest<AppRequest>());
});
