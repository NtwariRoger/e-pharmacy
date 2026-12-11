import { Injectable, Logger } from '@nestjs/common';
import { mask } from '../../common/crypto/crypto';
import { env } from '../../config/env';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Transactional email: console (dev), Resend or SendGrid over their HTTP APIs. */
@Injectable()
export class EmailService {
  private readonly logger = new Logger('Email');

  async send(msg: EmailMessage): Promise<{ id?: string }> {
    const e = env();
    if (e.EMAIL_PROVIDER === 'resend' && e.RESEND_API_KEY) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${e.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: e.EMAIL_FROM, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Resend HTTP ${res.status}`);
      return { id: ((await res.json()) as { id?: string }).id };
    }
    if (e.EMAIL_PROVIDER === 'sendgrid' && e.SENDGRID_API_KEY) {
      const from = /<(.+)>/.exec(e.EMAIL_FROM)?.[1] ?? e.EMAIL_FROM;
      const content = [{ type: 'text/plain', value: msg.text }];
      if (msg.html) content.push({ type: 'text/html', value: msg.html });
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${e.SENDGRID_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ personalizations: [{ to: [{ email: msg.to }] }], from: { email: from, name: 'RoPharma' }, subject: msg.subject, content }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`SendGrid HTTP ${res.status}`);
      return { id: res.headers.get('x-message-id') ?? undefined };
    }
    const body = e.NODE_ENV === 'production' ? '[redacted]' : msg.text;
    this.logger.log(`→ ${mask(msg.to, 6)} "${msg.subject}": ${body}`);
    return {};
  }
}

/** Minimal HTML escaping for the plain email layout. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function emailLayout(title: string, body: string, ctaUrl?: string, ctaLabel?: string): string {
  const cta = ctaUrl
    ? `<p style="margin:24px 0"><a href="${escapeHtml(ctaUrl)}" style="background:#0f766e;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none">${escapeHtml(ctaLabel ?? 'Open')}</a></p>`
    : '';
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;background:#f6f7f9;padding:24px">
<div style="max-width:560px;margin:auto;background:#fff;border-radius:8px;padding:24px">
<h2 style="color:#0f766e;margin-top:0">${escapeHtml(title)}</h2>
<p style="white-space:pre-line;color:#222;line-height:1.5">${escapeHtml(body)}</p>${cta}
<hr style="border:none;border-top:1px solid #eee"><p style="color:#888;font-size:12px">RoPharma · Kigali, Rwanda. This is a transactional message about your account or order.</p>
</div></body></html>`;
}
