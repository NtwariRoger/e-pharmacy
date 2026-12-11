import { Global, Injectable, Logger, Module } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { RequestMeta } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { AuditLog } from '../../database/schemas/audit-log.schema';

export interface AuditEntry {
  action: string;
  outcome?: 'success' | 'failure';
  actorId?: string | Types.ObjectId;
  actorRole?: string;
  impersonatorId?: string | Types.ObjectId;
  entityType?: string;
  entityId?: string | Types.ObjectId;
  changes?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  meta?: RequestMeta;
}

/**
 * Writes to the append-only auditLogs collection.
 * - Pass `session` to make the audit row part of a business transaction (e.g. a payout approval
 *   and its audit entry commit or roll back together).
 * - Without a session, a failure to write the audit row is logged but never breaks the request.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(@InjectModel(ModelName.AuditLog) private readonly logs: Model<AuditLog>) {}

  async log(entry: AuditEntry, session?: ClientSession): Promise<void> {
    const doc = {
      action: entry.action,
      outcome: entry.outcome ?? 'success',
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      impersonatorId: entry.impersonatorId,
      entityType: entry.entityType,
      entityId: entry.entityId,
      changes: entry.changes,
      metadata: entry.metadata,
      ip: entry.meta?.ip,
      userAgent: entry.meta?.userAgent,
      requestId: entry.meta?.requestId,
    };
    if (session) {
      await this.logs.create([doc], { session });
      return;
    }
    try {
      await this.logs.create(doc);
    } catch (err) {
      this.logger.error(`Failed to write audit log "${entry.action}"`, err instanceof Error ? err.stack : String(err));
    }
  }
}

@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
