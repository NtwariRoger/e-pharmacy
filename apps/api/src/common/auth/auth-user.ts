import type { Request } from 'express';
import type { Permission, Role } from '@ropharma/shared';

/** The authenticated principal attached to the request by AuthGuard. */
export interface AuthUser {
  id: string;
  role: Role;
  permissions: ReadonlySet<Permission>;
  sellerId?: string;
  sessionId: string;
  /** Present when an admin is impersonating this user. */
  impersonatorId?: string;
}

/** Client info captured for audit logs and sessions. */
export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export type AppRequest = Request & { user?: AuthUser; id?: string };

export function requestMeta(req: AppRequest): RequestMeta {
  return {
    ip: req.ip,
    userAgent: req.header('user-agent')?.slice(0, 500),
    requestId: req.id,
  };
}
