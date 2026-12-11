import { Injectable, Logger } from '@nestjs/common';
import { mask } from '../../common/crypto/crypto';
import { env } from '../../config/env';

/** SMS provider abstraction: console (dev), Africa's Talking (Rwanda / East Africa), Twilio. */
export interface SmsProvider {
  readonly name: string;
  send(to: string, message: string): Promise<{ id?: string }>;
}

class ConsoleSmsProvider implements SmsProvider {
  readonly name = 'console';
  private readonly logger = new Logger('SMS:console');
  async send(to: string, message: string) {
    // Never print message bodies (OTP codes, handover codes) in production logs.
    const visible = env().NODE_ENV === 'production' ? '[redacted]' : message;
    this.logger.log(`→ ${mask(to)}: ${visible}`);
    return {};
  }
}

/** https://developers.africastalking.com/docs/sms/sending/bulk */
class AfricasTalkingProvider implements SmsProvider {
  readonly name = 'africastalking';
  async send(to: string, message: string) {
    const e = env();
    const sandbox = e.AFRICASTALKING_USERNAME === 'sandbox';
    const url = sandbox ? 'https://api.sandbox.africastalking.com/version1/messaging' : 'https://api.africastalking.com/version1/messaging';
    const body = new URLSearchParams({ username: e.AFRICASTALKING_USERNAME, to, message });
    if (e.AFRICASTALKING_SENDER_ID) body.set('from', e.AFRICASTALKING_SENDER_ID);
    const res = await fetch(url, {
      method: 'POST',
      headers: { apiKey: e.AFRICASTALKING_API_KEY ?? '', Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Africa's Talking HTTP ${res.status}`);
    const json = (await res.json()) as { SMSMessageData?: { Recipients?: Array<{ messageId?: string; status?: string }> } };
    const r = json.SMSMessageData?.Recipients?.[0];
    if (r?.status && r.status !== 'Success') throw new Error(`Africa's Talking: ${r.status}`);
    return { id: r?.messageId };
  }
}

/** https://www.twilio.com/docs/sms/api/message-resource#create-a-message-resource */
class TwilioProvider implements SmsProvider {
  readonly name = 'twilio';
  async send(to: string, message: string) {
    const e = env();
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${e.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${e.TWILIO_ACCOUNT_SID}:${e.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: e.TWILIO_FROM_NUMBER ?? '', Body: message }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Twilio HTTP ${res.status}`);
    const json = (await res.json()) as { sid?: string };
    return { id: json.sid };
  }
}

@Injectable()
export class SmsService {
  private readonly provider: SmsProvider;

  constructor() {
    const e = env();
    switch (e.SMS_PROVIDER) {
      case 'africastalking':
        this.provider = e.AFRICASTALKING_API_KEY ? new AfricasTalkingProvider() : this.fallback('AFRICASTALKING_API_KEY');
        break;
      case 'twilio':
        this.provider = e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN ? new TwilioProvider() : this.fallback('TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN');
        break;
      default:
        this.provider = new ConsoleSmsProvider();
    }
  }

  private fallback(missing: string): SmsProvider {
    new Logger('SMS').warn(`${missing} missing; using console SMS provider`);
    return new ConsoleSmsProvider();
  }

  get providerName() {
    return this.provider.name;
  }

  send(to: string, message: string) {
    return this.provider.send(to, message);
  }
}
