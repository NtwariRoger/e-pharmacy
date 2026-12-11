import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  changePasswordSchema,
  googleLoginSchema,
  GoogleLoginInput,
  loginSchema,
  LoginInput,
  otpRequestSchema,
  OtpRequestInput,
  otpVerifySchema,
  OtpVerifyInput,
  refreshSchema,
  registerSchema,
  RegisterInput,
  resetPasswordSchema,
  twoFactorCodeSchema,
  twoFactorLoginSchema,
} from '@ropharma/shared';
import { z } from 'zod';
import { AppRequest, AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, Public, ReqMeta } from '../../common/auth/decorators';
import { ApiZodBody, ZodValidationPipe } from '../../common/validation/zod';
import { env } from '../../config/env';
import { AuthService, LoginResult } from './auth.service';

export const REFRESH_COOKIE = 'rp_rt';

/** Tight per-IP limits on credential endpoints (on top of the global limit). */
const STRICT = { default: { limit: 10, ttl: 60_000 } };
const OTP_LIMIT = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Throttle(STRICT)
  @Post('register')
  @ApiOperation({ summary: 'Register a customer or seller account with email and/or phone + password' })
  @ApiZodBody(registerSchema)
  async register(
    @Body(new ZodValidationPipe(registerSchema)) body: RegisterInput,
    @ReqMeta() meta: RequestMeta,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(await this.auth.register(body, meta), req, res);
  }

  @Public()
  @Throttle(STRICT)
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email or phone + password. May return two_factor_required.' })
  @ApiZodBody(loginSchema)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @ReqMeta() meta: RequestMeta,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(await this.auth.login(body, meta), req, res);
  }

  @Public()
  @Throttle(OTP_LIMIT)
  @Post('otp/request')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a 6-digit SMS code (purpose: login or reset_password)' })
  @ApiZodBody(otpRequestSchema)
  requestOtp(@Body(new ZodValidationPipe(otpRequestSchema)) body: OtpRequestInput, @ReqMeta() meta: RequestMeta) {
    return body.purpose === 'reset_password'
      ? this.auth.requestPasswordReset(body.phone, meta)
      : this.auth.requestOtp(body.phone, 'login', meta);
  }

  @Public()
  @Throttle(STRICT)
  @Post('otp/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in (or sign up) with phone + SMS code' })
  @ApiZodBody(otpVerifySchema)
  async verifyOtp(
    @Body(new ZodValidationPipe(otpVerifySchema)) body: OtpVerifyInput,
    @ReqMeta() meta: RequestMeta,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(await this.auth.verifyOtpLogin(body, meta), req, res);
  }

  @Public()
  @Throttle(STRICT)
  @Post('google')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with a Google ID token from Google Identity Services' })
  @ApiZodBody(googleLoginSchema)
  async google(
    @Body(new ZodValidationPipe(googleLoginSchema)) body: GoogleLoginInput,
    @ReqMeta() meta: RequestMeta,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(await this.auth.googleLogin(body, meta), req, res);
  }

  @Public()
  @Throttle(STRICT)
  @Post('2fa/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Second login step for accounts with 2FA enabled' })
  @ApiZodBody(twoFactorLoginSchema)
  async verifyTwoFactor(
    @Body(new ZodValidationPipe(twoFactorLoginSchema)) body: z.infer<typeof twoFactorLoginSchema>,
    @ReqMeta() meta: RequestMeta,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(await this.auth.completeTwoFactorLogin(body.challengeToken, body.code, meta), req, res);
  }

  @Public()
  @Throttle(STRICT)
  @Post('password/reset')
  @HttpCode(204)
  @ApiOperation({ summary: 'Set a new password using an SMS code (request it with purpose=reset_password)' })
  @ApiZodBody(resetPasswordSchema)
  async resetPassword(@Body(new ZodValidationPipe(resetPasswordSchema)) body: z.infer<typeof resetPasswordSchema>, @ReqMeta() meta: RequestMeta) {
    await this.auth.resetPassword(body.phone, body.code, body.newPassword, meta);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate the refresh token (from the httpOnly cookie or the body) and get a new access token' })
  @ApiZodBody(refreshSchema)
  async refresh(
    @Body(new ZodValidationPipe(refreshSchema)) body: z.infer<typeof refreshSchema>,
    @ReqMeta() meta: RequestMeta,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const token = body.refreshToken ?? (req.cookies?.[REFRESH_COOKIE] as string | undefined);
    if (!token) throw new UnauthorizedException({ code: 'REFRESH_INVALID', message: 'No refresh token' });
    const { userId: _userId, ...tokens } = await this.auth.refresh(token, meta);
    return this.respond({ status: 'authenticated', user: {}, ...tokens }, req, res, false);
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Sign out of this device' })
  async logout(@CurrentUser() user: AuthUser, @ReqMeta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(user.id, user.sessionId, meta);
    this.clearCookie(res);
  }

  @ApiBearerAuth()
  @Post('logout-all')
  @HttpCode(204)
  @ApiOperation({ summary: 'Sign out of every device' })
  async logoutAll(@CurrentUser() user: AuthUser, @ReqMeta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutAll(user.id, meta);
    this.clearCookie(res);
  }

  @ApiBearerAuth()
  @Get('sessions')
  @ApiOperation({ summary: 'List my active sessions (devices)' })
  async sessions(@CurrentUser() user: AuthUser) {
    const sessions = await this.auth.listSessions(user.id);
    return sessions.map((s) => ({ ...s, current: s._id.toString() === user.sessionId }));
  }

  @ApiBearerAuth()
  @Delete('sessions/:id')
  @ApiOperation({ summary: 'Sign out a specific device' })
  revokeSession(@CurrentUser() user: AuthUser, @Param('id') id: string, @ReqMeta() meta: RequestMeta) {
    return this.auth.revokeSession(user.id, id, meta);
  }

  @ApiBearerAuth()
  @Post('password/change')
  @HttpCode(204)
  @ApiZodBody(changePasswordSchema)
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(changePasswordSchema)) body: z.infer<typeof changePasswordSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.auth.changePassword(user.id, user.sessionId, body.currentPassword, body.newPassword, meta);
  }

  @ApiBearerAuth()
  @Post('2fa/setup')
  @ApiOperation({ summary: 'Start TOTP enrolment: returns the secret and otpauth:// URL for a QR code' })
  setupTwoFactor(@CurrentUser() user: AuthUser) {
    return this.auth.startTwoFactorSetup(user.id);
  }

  @ApiBearerAuth()
  @Post('2fa/enable')
  @HttpCode(204)
  @ApiZodBody(twoFactorCodeSchema)
  async enableTwoFactor(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(twoFactorCodeSchema)) body: z.infer<typeof twoFactorCodeSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.auth.confirmTwoFactorSetup(user.id, body.code, meta);
  }

  @ApiBearerAuth()
  @Post('2fa/disable')
  @HttpCode(204)
  @ApiZodBody(twoFactorCodeSchema)
  async disableTwoFactor(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(twoFactorCodeSchema)) body: z.infer<typeof twoFactorCodeSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.auth.disableTwoFactor(user.id, body.code, meta);
  }

  /**
   * Successful logins set the refresh token as an httpOnly cookie scoped to /auth.
   * Browser clients send `X-Token-Transport: cookie` so the refresh token is left out of the
   * JSON body (unreachable to XSS). Mobile/native clients omit the header and store it securely.
   */
  private respond(result: LoginResult, req: AppRequest, res: Response, includeUser = true) {
    if (result.status !== 'authenticated') return result;
    res.cookie(REFRESH_COOKIE, result.refreshToken, {
      httpOnly: true,
      secure: env().COOKIE_SECURE ?? env().NODE_ENV === 'production',
      sameSite: 'lax',
      path: `/${env().API_PREFIX}/auth`,
      expires: new Date(result.refreshTokenExpiresAt),
    });
    const cookieOnly = req.header('x-token-transport') === 'cookie';
    const { refreshToken, user, ...rest } = result;
    return { ...rest, ...(cookieOnly ? {} : { refreshToken }), ...(includeUser ? { user } : {}) };
  }

  private clearCookie(res: Response) {
    res.clearCookie(REFRESH_COOKIE, { path: `/${env().API_PREFIX}/auth` });
  }
}
