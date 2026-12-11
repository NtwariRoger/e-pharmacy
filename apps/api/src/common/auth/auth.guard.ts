import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AccessTokenClaims, permissionsFor, Role, UserStatus } from '@ropharma/shared';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { User } from '../../database/schemas/user.schema';
import { AppRequest } from './auth-user';
import { IS_PUBLIC_KEY } from './decorators';

/**
 * Global guard: verifies the Bearer access token, then loads the user so that suspensions,
 * bans and role changes take effect immediately rather than when the token expires.
 * (One indexed _id lookup per request; Redis caching can be added in Phase 8 if needed.)
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [context.getHandler(), context.getClass()]);
    const req = context.switchToHttp().getRequest<AppRequest>();
    const token = extractBearer(req);

    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'AUTH_REQUIRED', message: 'Authentication required' });
    }

    let claims: AccessTokenClaims & { typ?: string };
    try {
      claims = await this.jwt.verifyAsync(token, { issuer: env().JWT_ISSUER, algorithms: ['HS256'] });
    } catch {
      // On public routes an expired token just means "anonymous".
      if (isPublic) return true;
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Invalid or expired token' });
    }
    if (claims.typ !== 'access' || !Types.ObjectId.isValid(claims.sub)) {
      throw new UnauthorizedException({ code: 'TOKEN_INVALID', message: 'Invalid token' });
    }

    const user = await this.users
      .findById(claims.sub)
      .select('role status extraPermissions sellerId')
      .lean<{ _id: Types.ObjectId; role: Role; status: string; extraPermissions: string[]; sellerId?: Types.ObjectId }>();
    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException({ code: 'ACCOUNT_INACTIVE', message: 'Account is not active' });
    }

    req.user = {
      id: user._id.toString(),
      role: user.role,
      permissions: permissionsFor(user.role, user.extraPermissions),
      sellerId: user.sellerId?.toString(),
      sessionId: claims.sid,
      impersonatorId: claims.imp,
    };
    return true;
  }
}

function extractBearer(req: AppRequest): string | undefined {
  const header = req.header('authorization');
  if (!header) return undefined;
  const [scheme, value] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && value ? value : undefined;
}
