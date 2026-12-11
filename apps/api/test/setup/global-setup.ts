import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * One in-memory single-node replica set for the whole test run. A replica set (not a
 * standalone mongod) is required so that multi-document transactions behave as in production.
 * Each test file uses its own database name, so files don't interfere.
 */
export default async function globalSetup() {
  const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await rs.waitUntilRunning();
  (globalThis as any).__MONGO_RS__ = rs;
  process.env.MONGODB_URI = rs.getUri();
}
