import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { OtpPurpose } from '@ropharma/shared';
import { hmac, randomNumericCode, safeEqualHex } from '../../common/crypto/crypto';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { OtpCode } from '../../database/schemas/otp-code.schema';
import { SmsService } from '../notifications/sms.service';

const MAX_SENDS_PER_HOUR = 5;

/**
 * SMS one-time codes.
 *  - 6 digits, valid OTP_TTL_SECONDS (default 5 min), deleted automatically by a TTL index.
 *  - Stored as HMAC(purpose:target:code); a DB leak doesn't reveal usable codes.
 *  - Max OTP_MAX_ATTEMPTS wrong guesses per code; resend cool-down; max 5 SMS/hour/number
 *    (also limits SMS-pumping fraud). Per-IP limits come from the route's @Throttle.
 */
@Injectable()
export class OtpService {
  constructor(
    @InjectModel(ModelName.OtpCode) private readonly otps: Model<OtpCode>,
    private readonly sms: SmsService,
  ) {}

  async send(target: string, purpose: OtpPurpose, ip?: string): Promise<{ expiresIn: number; devCode?: string }> {
    const cfg = env();
    const now = Date.now();

    const last = await this.otps.findOne({ target, purpose }).sort({ createdAt: -1 }).select('createdAt').lean();
    if (last?.createdAt) {
      const elapsed = (now - last.createdAt.getTime()) / 1000;
      if (elapsed < cfg.OTP_RESEND_COOLDOWN_SECONDS) {
        throw new HttpException(
          { code: 'OTP_COOLDOWN', message: 'Please wait before requesting another code', retryAfter: Math.ceil(cfg.OTP_RESEND_COOLDOWN_SECONDS - elapsed) },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
    const sentLastHour = await this.otps.countDocuments({ target, createdAt: { $gt: new Date(now - 3_600_000) } });
    if (sentLastHour >= MAX_SENDS_PER_HOUR) {
      throw new HttpException({ code: 'OTP_LIMIT', message: 'Too many codes requested. Try again later.' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = randomNumericCode(6);
    await this.otps.create({
      target,
      purpose,
      codeHash: this.hashCode(target, purpose, code),
      expiresAt: new Date(now + cfg.OTP_TTL_SECONDS * 1000),
      ip,
    });
    await this.sms.send(target, `Your RoPharma code is ${code}. It expires in ${Math.round(cfg.OTP_TTL_SECONDS / 60)} minutes. Never share it.`);

    return { expiresIn: cfg.OTP_TTL_SECONDS, ...(cfg.OTP_DEV_ECHO ? { devCode: code } : {}) };
  }

  /**
   * Check a code against the newest live code for target+purpose.
   * With consume=false the code stays usable (used when sign-up details are still missing).
   */
  async verify(target: string, purpose: OtpPurpose, code: string, consume = true): Promise<void> {
    const cfg = env();
    const otp = await this.otps
      .findOne({ target, purpose, consumedAt: { $exists: false }, expiresAt: { $gt: new Date() } })
      .sort({ createdAt: -1 });
    if (!otp) throw invalid();
    if (otp.attempts >= cfg.OTP_MAX_ATTEMPTS) {
      throw new BadRequestException({ code: 'OTP_LOCKED', message: 'Too many wrong attempts. Request a new code.' });
    }
    if (!safeEqualHex(this.hashCode(target, purpose, code), otp.codeHash)) {
      await this.otps.updateOne({ _id: otp._id }, { $inc: { attempts: 1 } });
      throw invalid();
    }
    if (!consume) return;
    // Atomic consume: if two requests race with the same code, only one wins.
    const res = await this.otps.updateOne(
      { _id: otp._id as Types.ObjectId, consumedAt: { $exists: false } },
      { $set: { consumedAt: new Date() } },
    );
    if (res.modifiedCount !== 1) throw invalid();
  }

  private hashCode(target: string, purpose: string, code: string): string {
    return hmac(`${purpose}:${target}:${code}`);
  }
}

function invalid() {
  return new BadRequestException({ code: 'OTP_INVALID', message: 'The code is invalid or has expired' });
}
