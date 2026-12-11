export default async function globalTeardown() {
  await (globalThis as any).__MONGO_RS__?.stop();
}
