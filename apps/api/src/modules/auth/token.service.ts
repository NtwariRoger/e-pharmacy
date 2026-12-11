import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuthTokens, Role, UserStatus } from '@ropharma/shared';
import { RequestMeta } from '../../common/auth/auth-user';
import { hmac, randomToken } from '../../common/crypto/crypto';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { RefreshSession } from '../../database/schemas/refresh-session.schema';
import { User } from '../../database/schemas/user.schema';
import { AuditService } from '../audit/audit.service';

interface SessionOptions {
  impersonatorId?: string;
  /** Override refresh lifetime (impersonation sessions are short). */
  ttlSeconds?: number;
}

/**
 * Token model:
 *  - Access token: JWT (HS256), 15 min, sent as `Authorization: Bearer`. Stateless.
 *  - Refresh token: 256-bit random opaque string, 30 days, stored only as an HMAC in
 *    refreshSessions. Rotated on every use; replaying an old one revokes the session.
 */
@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    @InjectModel(ModelName.RefreshSession) private readonly sessions: Model<RefreshSession>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly audit: AuditService,
  ) {}

  async createSession(
    user: { _id: Types.ObjectId; role: string },
    meta: RequestMeta,
    opts: SessionOptions = {},
  ): Promise<AuthTokens & { sessionId: string }> {
    const cfg = env();
    const refreshToken = randomToken(32);
    const ttlMs = (opts.ttlSeconds ?? cfg.REFRESH_TOKEN_TTL_DAYS * 86_400) * 1000;
    const session = await this.sessions.create({
      userId: user._id,
      tokenHash: hmac(refreshToken),
      impersonatorId: opts.impersonatorId ? new Types.ObjectId(opts.impersonatorId) : undefined,
      ip: meta.ip,
      userAgent: meta.userAgent,
      expiresAt: new Date(Date.now() + ttlMs),
    });
    const accessToken = await this.signAccess(user._id.toString(), user.role, session._id.toString(), opts.impersonatorId);
    return {
      sessionId: session._id.toString(),
      accessToken,
      accessTokenExpiresIn: cfg.JWT_ACCESS_TTL_SECONDS,
      refreshToken,
      refreshTokenExpiresAt: session.expiresAt.toISOString(),
    };
  }

  /**
   * Exchange a refresh token for a new pair. The swap is a single atomic findOneAndUpdate,
   * so two concurrent requests with the same token can't both succeed.
   */
  async rotate(refreshToken: string, meta: RequestMeta): Promise<AuthTokens & { userId: string }> {
    const cfg = env();
    const oldHash = hmac(refreshToken);
    const newToken = randomToken(32);
    const now = new Date();

    const session = await this.sessions.findOneAndUpdate(
      { tokenHash: oldHash, revokedAt: { $exists: false }, expiresAt: { $gt: now } },
      {
        $set: { tokenHash: hmac(newToken), lastUsedAt: now, ip: meta.ip, userAgent: meta.userAgent },
        $push: { previousTokenHashes: { $each: [oldHash], $slice: -50 } },
      },
      { new: true },
    );

    if (!session) {
      // Was this token valid once? Then someone is replaying a rotated token: assume theft.
      const compromised = await this.sessions.findOne({ previousTokenHashes: oldHash, revokedAt: { $exists: false } });
      if (compromised) {
        await this.revoke(compromised._id, 'refresh_token_reuse');
        await this.audit.log({
          action: 'auth.refresh.reuse_detected',
          outcome: 'failure',
          actorId: compromised.userId,
          entityType: 'refreshSession',
          entityId: compromised._id,
          meta,
        });
      }
      throw new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'Session expired, please sign in again' });
    }

    const user = await this.users.findById(session.userId).select('role status').lean<{ _id: Types.ObjectId; role: Role; status: string }>();
    if (!user || user.status !== UserStatus.ACTIVE) {
      await this.revoke(session._id, 'account_inactive');
      throw new UnauthorizedException({ code: 'ACCOUNT_INACTIVE', message: 'Account is not active' });
    }

    return {
      userId: user._id.toString(),
      accessToken: await this.signAccess(user._id.toString(), user.role, session._id.toString(), session.impersonatorId?.toString()),
      accessTokenExpiresIn: cfg.JWT_ACCESS_TTL_SECONDS,
      refreshToken: newToken,
      refreshTokenExpiresAt: session.expiresAt.toISOString(),
    };
  }

  async revoke(sessionId: Types.ObjectId | string, reason: string, userId?: string): Promise<boolean> {
    const filter: Record<string, unknown> = { _id: sessionId, revokedAt: { $exists: false } };
    if (userId) filter.userId = new Types.ObjectId(userId);
    const res = await this.sessions.updateOne(filter, { $set: { revokedAt: new Date(), revokedReason: reason } });
    return res.modifiedCount === 1;
  }

  async revokeAllForUser(userId: string | Types.ObjectId, reason: string, exceptSessionId?: string): Promise<number> {
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(userId.toString()), revokedAt: { $exists: false } };
    if (exceptSessionId) filter._id = { $ne: new Types.ObjectId(exceptSessionId) };
    const res = await this.sessions.updateMany(filter, { $set: { revokedAt: new Date(), revokedReason: reason } });
    return res.modifiedCount;
  }

  listActive(userId: string) {
    return this.sessions
      .find({ userId: new Types.ObjectId(userId), revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } })
      .select('ip userAgent lastUsedAt createdAt expiresAt impersonatorId')
      .sort({ lastUsedAt: -1 })
      .lean();
  }

  /** Short-lived token proving the password (or OTP / Google) step passed; used for the 2FA step. */
  signTwoFactorChallenge(userId: string, method: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId, typ: '2fa', mth: method }, { expiresIn: 300 });
  }

  async verifyTwoFactorChallenge(token: string): Promise<{ sub: string; mth: string }> {
    try {
      const claims = await this.jwt.verifyAsync<{ sub: string; typ: string; mth: string }>(token, {
        issuer: env().JWT_ISSUER,
        algorithms: ['HS256'],
      });
      if (claims.typ !== '2fa') throw new Error('wrong type');
      return claims;
    } catch {
      throw new UnauthorizedException({ code: 'CHALLENGE_INVALID', message: 'Verification expired, please sign in again' });
    }
  }

  private signAccess(sub: string, role: string, sid: string, imp?: string): Promise<string> {
    const payload: Record<string, unknown> = { sub, role, sid, typ: 'access' };
    if (imp) payload.imp = imp;
    return this.jwt.signAsync(payload, { expiresIn: env().JWT_ACCESS_TTL_SECONDS });
  }
}
