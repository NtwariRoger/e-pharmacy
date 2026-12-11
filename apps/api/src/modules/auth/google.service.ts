import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { env } from '../../config/env';

export interface GoogleProfile {
  googleId: string;
  email?: string;
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
  picture?: string;
}

/**
 * Google sign-in using ID tokens from Google Identity Services (the web app shows the Google
 * button and posts the resulting `credential` here). We verify signature, audience, issuer and
 * expiry with Google's public keys. No redirect flow or client secret is needed on the server.
 */
@Injectable()
export class GoogleService {
  private client?: OAuth2Client;

  async verifyIdToken(idToken: string): Promise<GoogleProfile> {
    const clientId = env().GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new ServiceUnavailableException({ code: 'GOOGLE_DISABLED', message: 'Google sign-in is not configured' });
    }
    this.client ??= new OAuth2Client(clientId);
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: clientId });
      const p = ticket.getPayload();
      if (!p?.sub) throw new Error('no subject');
      return {
        googleId: p.sub,
        email: p.email?.toLowerCase(),
        emailVerified: p.email_verified === true,
        firstName: p.given_name,
        lastName: p.family_name,
        picture: p.picture,
      };
    } catch {
      throw new UnauthorizedException({ code: 'GOOGLE_TOKEN_INVALID', message: 'Google sign-in failed' });
    }
  }
}
