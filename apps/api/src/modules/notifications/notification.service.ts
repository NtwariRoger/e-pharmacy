import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { NotificationChannel, Role, UserStatus } from '@ropharma/shared';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { env } from '../../config/env';
import { ModelName } from '../../database/model-names';
import { Notification } from '../../database/schemas/notification.schema';
import { PushToken } from '../../database/schemas/push-token.schema';
import { User } from '../../database/schemas/user.schema';
import { QueueService } from '../queue/queue.service';
import { EmailService, emailLayout } from './email.service';
import { SmsService } from './sms.service';
import { renderTemplate, TEMPLATES } from './templates';

type Id = string | Types.ObjectId;

interface SendJob {
  notificationId: string;
}

export interface NotifyOptions {
  /** Override the template's default channels (in-app is always written). */
  channels?: NotificationChannel[];
  /** Deep-link payload stored on the in-app notification. */
  data?: Record<string, unknown>;
}

/**
 * One entry point for every user-facing message: writes the in-app notification, then queues
 * SMS / email delivery (retried by the queue). Never throws into business code: a failed SMS
 * must not roll back a payment.
 */
@Injectable()
export class NotificationService implements OnModuleInit {
  private readonly logger = new Logger('Notify');

  constructor(
    @InjectModel(ModelName.Notification) private readonly notifications: Model<Notification>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    @InjectModel(ModelName.PushToken) private readonly pushTokens: Model<PushToken>,
    private readonly queue: QueueService,
    private readonly sms: SmsService,
    private readonly email: EmailService,
  ) {}

  async onModuleInit() {
    await this.queue.handle<SendJob>('notifications', 'send', (job) => this.deliver(job.notificationId));
  }

  async notify(userIds: Id | Id[], template: string, vars: Record<string, unknown> = {}, opts: NotifyOptions = {}): Promise<void> {
    try {
      const ids = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean).map((i) => new Types.ObjectId(String(i)));
      if (!ids.length) return;
      const users = await this.users
        .find({ _id: { $in: ids }, status: { $in: [UserStatus.ACTIVE, UserStatus.PENDING_VERIFICATION] } })
        .select('email phone preferences.language')
        .lean();
      const channels = opts.channels ?? TEMPLATES[template]?.channels ?? ['in_app'];
      for (const u of users) {
        const r = renderTemplate(template, u.preferences?.language ?? 'en', vars);
        const data = { ...(opts.data ?? {}), link: r.link };
        const docs: Array<Record<string, unknown>> = [
          { userId: u._id, channel: 'in_app', template, title: r.title, body: r.body, data, status: 'delivered', sentAt: new Date() },
        ];
        if (channels.includes('sms') && u.phone) docs.push({ userId: u._id, channel: 'sms', template, title: r.title, body: r.body, data, status: 'queued' });
        if (channels.includes('email') && u.email) docs.push({ userId: u._id, channel: 'email', template, title: r.title, body: r.body, data, status: 'queued' });
        const created = await this.notifications.insertMany(docs);
        for (const n of created) {
          if (n.channel === 'in_app') continue;
          await this.queue.enqueue<SendJob>('notifications', 'send', { notificationId: String(n._id) }, { jobId: `n:${String(n._id)}` });
        }
      }
    } catch (err) {
      this.logger.error(`notify(${template}) failed`, err instanceof Error ? err.stack : String(err));
    }
  }

  /** Everyone working for a store with one of `roles` (owner included for "seller"). */
  async notifySeller(sellerId: Id, template: string, vars: Record<string, unknown>, roles: string[] = [Role.SELLER], opts?: NotifyOptions) {
    const staff = await this.users
      .find({ sellerId: new Types.ObjectId(String(sellerId)), role: { $in: roles }, status: UserStatus.ACTIVE })
      .select('_id')
      .lean();
    await this.notify(staff.map((s) => s._id), template, vars, opts);
  }

  /** Platform staff by role, e.g. finance for payout requests. */
  async notifyStaff(roles: string[], template: string, vars: Record<string, unknown>, opts?: NotifyOptions) {
    const staff = await this.users.find({ role: { $in: roles }, status: UserStatus.ACTIVE }).select('_id').limit(200).lean();
    await this.notify(staff.map((s) => s._id), template, vars, opts);
  }

  /** Raw SMS (handover codes): not stored in clear anywhere, sent once. */
  async sendSmsDirect(phone: string, template: string, vars: Record<string, unknown>, lang = 'en') {
    try {
      const r = renderTemplate(template, lang, vars);
      await this.sms.send(phone, r.body);
    } catch (err) {
      this.logger.error(`SMS ${template} failed`, err instanceof Error ? err.message : String(err));
    }
  }

  /** Queue worker: send one SMS / email and record the outcome. Throws so the queue retries. */
  private async deliver(notificationId: string) {
    const n = await this.notifications.findById(notificationId).lean();
    if (!n || n.status === 'sent' || n.status === 'delivered') return;
    const u = await this.users.findById(n.userId).select('email phone').lean();
    try {
      let id: string | undefined;
      if (n.channel === 'sms' && u?.phone) id = (await this.sms.send(u.phone, n.body ?? n.title ?? '')).id;
      else if (n.channel === 'email' && u?.email) {
        const link = (n.data as { link?: string } | undefined)?.link;
        const url = link ? `${env().APP_URL}${link}` : undefined;
        id = (await this.email.send({ to: u.email, subject: n.title ?? 'RoPharma', text: `${n.body}${url ? `\n\n${url}` : ''}`, html: emailLayout(n.title ?? '', n.body ?? '', url, 'View details') })).id;
      }
      await this.notifications.updateOne({ _id: n._id }, { $set: { status: 'sent', sentAt: new Date(), providerMessageId: id }, $unset: { error: 1 } });
    } catch (err) {
      await this.notifications.updateOne({ _id: n._id }, { $set: { status: 'failed', error: (err as Error).message.slice(0, 1000) } });
      throw err;
    }
  }

  // ---------------------------------------------------------------- inbox

  async list(userId: string, q: { unreadOnly?: boolean; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(userId), channel: 'in_app', ...cursorFilter(q.cursor) };
    if (q.unreadOnly) filter.readAt = null;
    const rows = await this.notifications
      .find(filter)
      .select('template title body data readAt createdAt')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async unreadCount(userId: string) {
    const count = await this.notifications.countDocuments({ userId: new Types.ObjectId(userId), channel: 'in_app', readAt: null });
    return { count };
  }

  async markRead(userId: string, id?: string) {
    const filter: Record<string, unknown> = { userId: new Types.ObjectId(userId), channel: 'in_app', readAt: null };
    if (id) filter._id = new Types.ObjectId(id);
    const r = await this.notifications.updateMany(filter, { $set: { readAt: new Date() } });
    return { updated: r.modifiedCount };
  }

  async registerPushToken(userId: string, token: string, platform: string) {
    await this.pushTokens.updateOne(
      { token },
      { $set: { userId: new Types.ObjectId(userId), platform, lastSeenAt: new Date() } },
      { upsert: true },
    );
    return { ok: true };
  }

  async removePushToken(userId: string, token: string) {
    await this.pushTokens.deleteOne({ token, userId: new Types.ObjectId(userId) });
    return { ok: true };
  }
}
