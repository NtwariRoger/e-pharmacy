import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection } from 'mongoose';

/**
 * Runs a function inside a MongoDB multi-document transaction.
 *
 * Uses the driver's `withTransaction`, which:
 *   - retries the whole callback on TransientTransactionError (e.g. write conflicts), and
 *   - retries the commit on UnknownTransactionCommitResult.
 * So the callback MUST be safe to run more than once: do only database work inside it
 * (pass `{ session }` to every query) and send SMS / call payment providers AFTER it returns.
 *
 * Usage:
 *   await this.tx.run(async (session) => {
 *     await this.payments.updateOne({ _id }, { status: 'successful' }, { session });
 *     await this.batches.updateOne(..., { $inc: { quantity: -n } }, { session });
 *   });
 */
@Injectable()
export class TransactionService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async run<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.connection.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(
        async () => {
          result = await fn(session);
        },
        {
          readPreference: 'primary',
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          maxCommitTimeMS: 10_000,
        },
      );
      return result as T;
    } finally {
      await session.endSession();
    }
  }
}
