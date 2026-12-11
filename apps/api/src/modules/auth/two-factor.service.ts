import { Injectable } from '@nestjs/common';
import { authenticator } from 'otplib';
import { decrypt, encrypt } from '../../common/crypto/crypto';

// Accept the previous/next 30-second step to tolerate phone clock drift.
authenticator.options = { window: 1 };

/** TOTP (RFC 6238) 2FA, compatible with Google Authenticator, Authy, Microsoft Authenticator. */
@Injectable()
export class TwoFactorService {
  generate(accountLabel: string): { secret: string; secretEnc: string; otpauthUrl: string } {
    const secret = authenticator.generateSecret(20);
    return {
      secret,
      secretEnc: encrypt(secret),
      otpauthUrl: authenticator.keyuri(accountLabel, 'RoPharma', secret),
    };
  }

  verify(secretEnc: string | undefined | null, code: string): boolean {
    if (!secretEnc) return false;
    try {
      return authenticator.check(code, decrypt(secretEnc));
    } catch {
      return false;
    }
  }
}
