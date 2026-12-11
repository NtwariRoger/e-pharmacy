/**
 * Creates/updates indexes to match the schemas, and drops indexes no schema declares.
 * Run on every deploy (production runs with autoIndex off):
 *
 *   npm run db:sync-indexes
 *
 * On large collections, index builds take time; MongoDB 4.2+ builds them without blocking
 * reads/writes, but schedule big changes for quiet hours.
 */
import 'reflect-metadata';
import mongoose from 'mongoose';
import { env } from '../config/env';
import { MODEL_DEFINITIONS } from '../database/models';

async function main() {
  const cfg = env();
  await mongoose.connect(cfg.MONGODB_URI, { dbName: cfg.MONGODB_DB_NAME, autoIndex: false });
  for (const def of MODEL_DEFINITIONS) {
    const model = mongoose.model(def.name, def.schema);
    const dropped = await model.syncIndexes();
    const count = (await model.listIndexes()).length;
    console.log(`${model.collection.name.padEnd(18)} ${count} indexes${dropped.length ? `, dropped: ${dropped.join(', ')}` : ''}`);
  }
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
