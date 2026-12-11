import { Global, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection, MongooseModule } from '@nestjs/mongoose';
import mongoose, { Connection } from 'mongoose';
import { env } from '../config/env';
import { MODEL_DEFINITIONS } from './models';
import { TransactionService } from './transaction.service';

/**
 * Global Mongoose defaults (security):
 * - strict (default true): fields not in the schema are silently dropped on write.
 * - strictQuery: filter keys not in the schema are dropped, so `{ isAdmin: true }`-style
 *   probing on unknown fields can't match anything.
 * We deliberately do NOT turn on `sanitizeFilter` globally: it would also neutralise our own
 * legitimate operators ($in, $gte...). Instead, request data is validated with Zod (strings
 * stay strings) and `$`/`.` keys are stripped by SanitizeMiddleware before reaching services.
 */
mongoose.set('strict', true);
mongoose.set('strictQuery', true);

@Global()
@Module({
  imports: [
    MongooseModule.forRootAsync({
      useFactory: () => {
        const cfg = env();
        return {
          uri: cfg.MONGODB_URI,
          dbName: cfg.MONGODB_DB_NAME,
          autoIndex: cfg.MONGODB_AUTO_INDEX ?? cfg.NODE_ENV !== 'production',
          // Majority writes + retryable writes/reads: safe defaults for payments and stock.
          retryWrites: true,
          retryReads: true,
          w: 'majority',
          maxPoolSize: 20,
          serverSelectionTimeoutMS: 10_000,
          appName: 'ropharma-api',
        };
      },
    }),
    MongooseModule.forFeature(MODEL_DEFINITIONS),
  ],
  providers: [TransactionService],
  exports: [MongooseModule, TransactionService],
})
export class DatabaseModule implements OnApplicationBootstrap {
  private readonly logger = new Logger('Database');

  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** Transactions need a replica set (or sharded cluster). Fail fast if we don't have one. */
  async onApplicationBootstrap(): Promise<void> {
    const info = await assertReplicaSet(this.connection);
    if (info.ok) {
      this.logger.log(`Connected to MongoDB ${info.detail}`);
      return;
    }
    if (env().MONGODB_REQUIRE_REPLICA_SET) {
      throw new Error(
        `MongoDB is not a replica set (${info.detail}). Transactions are required. ` +
          'Use docker compose (rs0) or MongoDB Atlas. See README "MongoDB".',
      );
    }
    this.logger.warn(`MongoDB is NOT a replica set: transactions will fail. ${info.detail}`);
  }
}

export async function assertReplicaSet(connection: Connection): Promise<{ ok: boolean; detail: string }> {
  const db = connection.db;
  if (!db) return { ok: false, detail: 'no database handle' };
  const hello = await db.admin().command({ hello: 1 });
  if (hello.setName) return { ok: true, detail: `replica set "${hello.setName}" (primary: ${hello.primary})` };
  if (hello.msg === 'isdbgrid') return { ok: true, detail: 'sharded cluster (mongos)' };
  return { ok: false, detail: 'standalone server' };
}
