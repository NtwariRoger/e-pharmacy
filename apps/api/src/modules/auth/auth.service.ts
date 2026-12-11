import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  AuthTokens,
  GoogleLoginInput,
  LoginInput,
  OtpVerifyInput,
  RegisterInput,
  Role,
  UserStatus,
} from '@ropharma/shared';
import { RequestMeta } from '../../common/auth/auth-user';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { AuditService } from '../audit/audit.service';
import { GoogleService } from './google.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';
import { TwoFactorService } from './two-factor.service';

/** Current versions of the legal documents the user consents to at sign-up. */
export const LEGAL_VERSIONS = { terms: '2026-01', privacy: '2026-01' } as const;

export type LoginMethod = 'password' | 'otp' | 'google';

export type LoginResult =
  | ({ status: 'authenticated'; user: Record<string, unknown> } & AuthTokens)
  | { status: 'two_factor_required'; challengeToken: string }
  | { status: 'signup_required'; message: string };

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly otp: OtpService,
    private readonly google: GoogleService,
    private readonly twoFactor: TwoFactorService,
    private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- registration

  async register(input: RegisterInput, meta: RequestMeta): Promise<LoginResult> {
    const now = new Date();
    const user = await this.users.create({
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      phone: input.phone,
      passwordHash: await this.passwords.hash(input.password),
      role: input.accountType === Role.SELLER ? Role.SELLER : Role.CUSTOMER,
      status: UserStatus.ACTIVE,
      preferences: { language: input.language ?? 'en', marketingOptIn: input.marketingOptIn },
      consents: this.signupConsents(now, meta, input.marketingOptIn),
      security: { passwordChangedAt: now },
    });
    // Duplicate email/phone raises a Mongo 11000 error → 409 via AllExceptionsFilter.
    await this.audit.log({ action: 'auth.register', actorId: user._id, actorRole: user.role, entityType: 'user', entityId: user._id, meta });
    return this.completeLogin(user, 'password', meta);
  }

  // ---------------------------------------------------------------- password login

  async login(input: LoginInput, meta: RequestMeta): Promise<LoginResult> {
    const cfg = env();
    const identifier = input.identifier.trim();
    const filter = identifier.startsWith('+') ? { phone: identifier } : { email: identifier.toLowerCase() };
    const user = await this.users.findOne(filter).select('+passwordHash');

    if (user?.security?.lockedUntil && user.security.lockedUntil > new Date()) {
      throw new HttpException(
        { code: 'ACCOUNT_LOCKED', message: 'Too many failed attempts. Try again later or reset your password.' },
        HttpStatus.LOCKED,
      );
    }

    // Always run a hash verification so timing doesn't reveal whether the account exists.
    const ok = await this.passwords.verify(user?.passwordHash, input.password);
    if (!user || !ok) {
      if (user) {
        const failed = (user.security?.failedLoginCount ?? 0) + 1;
        const lock = failed >= cfg.LOGIN_MAX_FAILED_ATTEMPTS;
        await this.users.updateOne(
          { _id: user._id },
          lock
            ? { $set: { 'security.failedLoginCount': 0, 'security.lockedUntil': new Date(Date.now() + cfg.LOGIN_LOCK_MINUTES * 60_000) } }
            : { $set: { 'security.failedLoginCount': failed } },
        );
      }
      await this.audit.log({ action: 'auth.login', outcome: 'failure', actorId: user?._id, metadata: { method: 'password', reason: 'bad_credentials' }, meta });
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Incorrect email/phone or password' });
    }

    if (this.passwords.needsRehash(user.passwordHash!)) {
      await this.users.updateOne({ _id: user._id }, { $set: { passwordHash: await this.passwords.hash(input.password) } });
    }
    return this.completeLogin(user, 'password', meta);
  }

  // ---------------------------------------------------------------- phone OTP

  requestOtp(phone: string, purpose: 'login' | 'reset_password', meta: RequestMeta) {
    return this.otp.send(phone, purpose, meta.ip);
  }

  /**
   * Phone + OTP sign-in. Unknown numbers become new customer accounts; if the name or consent
   * is missing we answer `signup_required` WITHOUT consuming the code, so the client can show
   * the sign-up form and resubmit the same code.
   */
  async verifyOtpLogin(input: OtpVerifyInput, meta: RequestMeta): Promise<LoginResult> {
    let user = await this.users.findOne({ phone: input.phone });
    const needsSignup = !user;
    const hasSignupDetails = !!(input.firstName && input.lastName && input.acceptTerms);

    await this.otp.verify(input.phone, 'login', input.code, !(needsSignup && !hasSignupDetails));
    if (needsSignup && !hasSignupDetails) {
      return { status: 'signup_required', message: 'Enter your name and accept the Terms to create your account' };
    }

    const now = new Date();
    if (!user) {
      user = await this.users.create({
        firstName: input.firstName,
        lastName: input.lastName,
        phone: input.phone,
        phoneVerifiedAt: now,
        role: Role.CUSTOMER,
        consents: this.signupConsents(now, meta, false),
      });
      await this.audit.log({ action: 'auth.register', actorId: user._id, actorRole: user.role, entityType: 'user', entityId: user._id, metadata: { method: 'otp' }, meta });
    } else if (!user.phoneVerifiedAt) {
      user.phoneVerifiedAt = now;
      await user.save();
    }
    return this.completeLogin(user, 'otp', meta);
  }

  /** Reset a forgotten password with a code sent to the account's phone. */
  async resetPassword(phone: string, code: string, newPassword: string, meta: RequestMeta): Promise<void> {
    await this.otp.verify(phone, 'reset_password', code);
    const user = await this.users.findOne({ phone });
    if (!user) throw new BadRequestException({ code: 'OTP_INVALID', message: 'The code is invalid or has expired' });
    await this.users.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash: await this.passwords.hash(newPassword),
          'security.passwordChangedAt': new Date(),
          'security.failedLoginCount': 0,
        },
        $unset: { 'security.lockedUntil': 1 },
      },
    );
    await this.tokens.revokeAllForUser(user._id, 'password_reset');
    await this.audit.log({ action: 'auth.password.reset', actorId: user._id, entityType: 'user', entityId: user._id, meta });
  }

  /** Request a reset code. Always succeeds from the caller's point of view (no account enumeration). */
  async requestPasswordReset(phone: string, meta: RequestMeta): Promise<{ expiresIn: number; devCode?: string }> {
    const exists = await this.users.exists({ phone, status: UserStatus.ACTIVE });
    if (!exists) return { expiresIn: env().OTP_TTL_SECONDS };
    return this.otp.send(phone, 'reset_password', meta.ip);
  }

  // ---------------------------------------------------------------- Google

  async googleLogin(input: GoogleLoginInput, meta: RequestMeta): Promise<LoginResult> {
    const profile = await this.google.verifyIdToken(input.idToken);
    let user = await this.users.findOne({ googleId: profile.googleId });

    if (!user && profile.email && profile.emailVerified) {
      // Link Google to an existing account with the same *verified* email.
      user = await this.users.findOne({ email: profile.email });
      if (user) {
        user.googleId = profile.googleId;
        user.emailVerifiedAt ??= new Date();
        await user.save();
      }
    }

    if (!user) {
      if (!input.acceptTerms) {
        return { status: 'signup_required', message: 'Accept the Terms and Privacy Policy to create your account' };
      }
      const now = new Date();
      user = await this.users.create({
        firstName: profile.firstName ?? 'RoPharma',
        lastName: profile.lastName ?? 'Customer',
        email: profile.emailVerified ? profile.email : undefined,
        emailVerifiedAt: profile.emailVerified ? now : undefined,
        googleId: profile.googleId,
        avatarUrl: profile.picture,
        role: Role.CUSTOMER,
        consents: this.signupConsents(now, meta, false),
      });
      await this.audit.log({ action: 'auth.register', actorId: user._id, actorRole: user.role, entityType: 'user', entityId: user._id, metadata: { method: 'google' }, meta });
    }
    return this.completeLogin(user, 'google', meta);
  }

  // ---------------------------------------------------------------- 2FA

  async completeTwoFactorLogin(challengeToken: string, code: string, meta: RequestMeta): Promise<LoginResult> {
    const claims = await this.tokens.verifyTwoFactorChallenge(challengeToken);
    const user = await this.users.findById(claims.sub).select('+twoFactor.secretEnc');
    if (!user || !user.twoFactor?.enabled || !this.twoFactor.verify(user.twoFactor.secretEnc, code)) {
      await this.audit.log({ action: 'auth.2fa', outcome: 'failure', actorId: user?._id, meta });
      throw new UnauthorizedException({ code: 'TWO_FACTOR_INVALID', message: 'Invalid authentication code' });
    }
    return this.issueSession(user, claims.mth as LoginMethod, meta);
  }

  async startTwoFactorSetup(userId: string) {
    const user = await this.getActiveUser(userId);
    if (user.twoFactor?.enabled) throw new ConflictException({ code: 'TWO_FACTOR_ENABLED', message: '2FA is already enabled' });
    const label = user.email ?? user.phone ?? user._id.toString();
    const { secret, secretEnc, otpauthUrl } = this.twoFactor.generate(label);
    await this.users.updateOne({ _id: user._id }, { $set: { 'twoFactor.pendingSecretEnc': secretEnc } });
    // The secret is shown once so the user can scan the QR (otpauthUrl) or type it in.
    return { secret, otpauthUrl };
  }

  async confirmTwoFactorSetup(userId: string, code: string, meta: RequestMeta) {
    const user = await this.users.findById(userId).select('+twoFactor.pendingSecretEnc');
    if (!user?.twoFactor?.pendingSecretEnc || !this.twoFactor.verify(user.twoFactor.pendingSecretEnc, code)) {
      throw new BadRequestException({ code: 'TWO_FACTOR_INVALID', message: 'Invalid authentication code' });
    }
    await this.users.updateOne(
      { _id: user._id },
      {
        $set: { 'twoFactor.enabled': true, 'twoFactor.secretEnc': user.twoFactor.pendingSecretEnc, 'twoFactor.enabledAt': new Date() },
        $unset: { 'twoFactor.pendingSecretEnc': 1 },
      },
    );
    await this.audit.log({ action: 'auth.2fa.enable', actorId: user._id, entityType: 'user', entityId: user._id, meta });
  }

  async disableTwoFactor(userId: string, code: string, meta: RequestMeta) {
    const user = await this.users.findById(userId).select('+twoFactor.secretEnc');
    if (!user?.twoFactor?.enabled || !this.twoFactor.verify(user.twoFactor.secretEnc, code)) {
      throw new BadRequestException({ code: 'TWO_FACTOR_INVALID', message: 'Invalid authentication code' });
    }
    await this.users.updateOne(
      { _id: user._id },
      { $set: { 'twoFactor.enabled': false }, $unset: { 'twoFactor.secretEnc': 1, 'twoFactor.enabledAt': 1 } },
    );
    await this.audit.log({ action: 'auth.2fa.disable', actorId: user._id, entityType: 'user', entityId: user._id, meta });
  }

  // ---------------------------------------------------------------- password & sessions

  async changePassword(userId: string, sessionId: string, current: string, next: string, meta: RequestMeta) {
    const user = await this.users.findById(userId).select('+passwordHash');
    if (!user) throw new UnauthorizedException();
    // OTP/Google-only accounts have no password yet: they may set one without "current".
    if (user.passwordHash && !(await this.passwords.verify(user.passwordHash, current))) {
      throw new BadRequestException({ code: 'INVALID_PASSWORD', message: 'Current password is incorrect' });
    }
    await this.users.updateOne(
      { _id: user._id },
      { $set: { passwordHash: await this.passwords.hash(next), 'security.passwordChangedAt': new Date() } },
    );
    // Sign out every other device.
    await this.tokens.revokeAllForUser(user._id, 'password_changed', sessionId);
    await this.audit.log({ action: 'auth.password.change', actorId: user._id, entityType: 'user', entityId: user._id, meta });
  }

  refresh(refreshToken: string, meta: RequestMeta) {
    return this.tokens.rotate(refreshToken, meta);
  }

  async logout(userId: string, sessionId: string, meta: RequestMeta) {
    await this.tokens.revoke(sessionId, 'logout', userId);
    await this.audit.log({ action: 'auth.logout', actorId: userId, meta });
  }

  async logoutAll(userId: string, meta: RequestMeta) {
    const count = await this.tokens.revokeAllForUser(userId, 'logout_all');
    await this.audit.log({ action: 'auth.logout_all', actorId: userId, metadata: { sessions: count }, meta });
  }

  listSessions(userId: string) {
    return this.tokens.listActive(userId);
  }

  async revokeSession(userId: string, sessionId: string, meta: RequestMeta) {
    if (!Types.ObjectId.isValid(sessionId)) throw new BadRequestException({ code: 'INVALID_ID', message: 'Invalid session id' });
    const ok = await this.tokens.revoke(sessionId, 'revoked_by_user', userId);
    if (ok) await this.audit.log({ action: 'auth.session.revoke', actorId: userId, entityType: 'refreshSession', entityId: sessionId, meta });
    return { revoked: ok };
  }

  // ---------------------------------------------------------------- internals

  /** Common last step of every login method: status check, then 2FA challenge or session. */
  private async completeLogin(user: UserDocument, method: LoginMethod, meta: RequestMeta): Promise<LoginResult> {
    if (user.status !== UserStatus.ACTIVE) {
      await this.audit.log({ action: 'auth.login', outcome: 'failure', actorId: user._id, metadata: { method, reason: user.status }, meta });
      throw new ForbiddenException({ code: 'ACCOUNT_INACTIVE', message: 'This account is not active. Contact support.' });
    }
    if (user.twoFactor?.enabled) {
      return { status: 'two_factor_required', challengeToken: await this.tokens.signTwoFactorChallenge(user._id.toString(), method) };
    }
    return this.issueSession(user, method, meta);
  }

  private async issueSession(user: UserDocument, method: LoginMethod, meta: RequestMeta): Promise<LoginResult> {
    const { sessionId: _sid, ...tokens } = await this.tokens.createSession(user, meta);
    await this.users.updateOne(
      { _id: user._id },
      {
        $set: { 'security.lastLoginAt': new Date(), 'security.lastLoginIp': meta.ip, 'security.failedLoginCount': 0 },
        $unset: { 'security.lockedUntil': 1 },
      },
    );
    await this.audit.log({ action: 'auth.login', actorId: user._id, actorRole: user.role, metadata: { method }, meta });
    return { status: 'authenticated', ...tokens, user: user.toJSON() };
  }

  private async getActiveUser(userId: string): Promise<UserDocument> {
    const user = await this.users.findById(userId);
    if (!user || user.status !== UserStatus.ACTIVE) throw new UnauthorizedException();
    return user;
  }

  private signupConsents(now: Date, meta: RequestMeta, marketing: boolean) {
    const consents = [
      { type: 'terms', version: LEGAL_VERSIONS.terms, grantedAt: now, ip: meta.ip },
      { type: 'privacy', version: LEGAL_VERSIONS.privacy, grantedAt: now, ip: meta.ip },
    ];
    if (marketing) consents.push({ type: 'marketing', version: LEGAL_VERSIONS.privacy, grantedAt: now, ip: meta.ip });
    return consents;
  }
}
