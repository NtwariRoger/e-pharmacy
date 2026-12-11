import { Global, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import type { Job, Queue, Worker } from 'bullmq';
import { env } from '../../config/env';

export type JobHandler<T = any> = (data: T) => Promise<void>;

export interface EnqueueOptions {
  /** Same jobId twice = one job (BullMQ dedupe). */
  jobId?: string;
  delayMs?: number;
  attempts?: number;
}

/**
 * Background work, two drivers:
 *
 *   inline (default, dev/test) — handlers run in-process right after the request
 *           (setImmediate), repeatable jobs on setInterval. No Redis needed.
 *   bullmq (production)        — Redis-backed queues with retries + exponential backoff;
 *           repeatable jobs run on exactly one worker even with several API instances.
 *
 * Producers call `enqueue(queue, name, data)`; consumers register with `handle(queue, name, fn)`.
 * Handlers must be idempotent (BullMQ delivers at-least-once).
 */
@Injectable()
export class QueueService implements OnApplicationShutdown {
  private readonly logger = new Logger('Queue');
  private readonly handlers = new Map<string, JobHandler>();
  private readonly queues = new Map<string, Queue>();
  private readonly workers: Worker[] = [];
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<string>();
  private connection?: any;
  private bull?: typeof import('bullmq');

  private get driver() {
    return env().QUEUE_DRIVER;
  }

  /** Background jobs on/off (off by default in tests so they don't race the assertions). */
  get jobsEnabled() {
    return env().JOBS_ENABLED ?? env().NODE_ENV !== 'test';
  }

  private async lib() {
    if (!this.bull) {
      this.bull = await import('bullmq');
      const { default: IORedis } = await import('ioredis');
      this.connection = new IORedis(env().REDIS_URL, { maxRetriesPerRequest: null });
    }
    return this.bull;
  }

  private async queue(name: string): Promise<Queue> {
    let q = this.queues.get(name);
    if (!q) {
      const { Queue } = await this.lib();
      q = new Queue(name, { connection: this.connection, defaultJobOptions: { removeOnComplete: 1000, removeOnFail: 5000 } });
      this.queues.set(name, q);
    }
    return q;
  }

  /** Register a handler. With bullmq, starts one worker per queue (on first handler). */
  async handle<T>(queue: string, name: string, fn: JobHandler<T>): Promise<void> {
    this.handlers.set(`${queue}:${name}`, fn as JobHandler);
    if (this.driver !== 'bullmq') return;
    if (this.workers.some((w) => w.name === queue)) return;
    const { Worker } = await this.lib();
    const worker = new Worker(
      queue,
      async (job: Job) => {
        const h = this.handlers.get(`${queue}:${job.name}`);
        if (!h) throw new Error(`No handler for ${queue}:${job.name}`);
        await h(job.data);
      },
      { connection: this.connection, concurrency: 5 },
    );
    worker.on('failed', (job, err) => this.logger.warn(`${queue}:${job?.name} failed (attempt ${job?.attemptsMade}): ${err.message}`));
    this.workers.push(worker);
  }

  async enqueue<T>(queue: string, name: string, data: T, opts: EnqueueOptions = {}): Promise<void> {
    if (this.driver === 'bullmq') {
      const q = await this.queue(queue);
      await q.add(name, data, {
        jobId: opts.jobId,
        delay: opts.delayMs,
        attempts: opts.attempts ?? 5,
        backoff: { type: 'exponential', delay: 10_000 },
      });
      return;
    }
    const h = this.handlers.get(`${queue}:${name}`);
    if (!h) {
      this.logger.warn(`No handler for ${queue}:${name}; job dropped`);
      return;
    }
    const run = () =>
      h(data).catch((err) => this.logger.error(`Job ${queue}:${name} failed`, err instanceof Error ? err.stack : String(err)));
    const t = setTimeout(run, opts.delayMs ?? 0);
    t.unref();
  }

  /**
   * Repeatable job. inline: setInterval in every instance (jobs are idempotent, so that is safe);
   * bullmq: one repeatable job in Redis, executed by a single worker.
   */
  async every(queue: string, name: string, everyMs: number, fn: () => Promise<void>, firstRunAfterMs?: number): Promise<void> {
    if (!this.jobsEnabled) return;
    const key = `${queue}:${name}`;
    const guarded = async () => {
      if (this.running.has(key)) return;
      this.running.add(key);
      try {
        await fn();
      } catch (err) {
        this.logger.error(`Job ${key} failed`, err instanceof Error ? err.stack : String(err));
      } finally {
        this.running.delete(key);
      }
    };
    if (this.driver === 'bullmq') {
      await this.handle(queue, name, guarded);
      const q = await this.queue(queue);
      await q.add(name, {}, { repeat: { every: everyMs }, jobId: `repeat:${key}` });
      return;
    }
    this.timers.push(setInterval(guarded, everyMs).unref());
    if (firstRunAfterMs !== undefined) this.timers.push(setTimeout(guarded, firstRunAfterMs).unref());
  }

  async onApplicationShutdown() {
    for (const t of this.timers) clearInterval(t);
    await Promise.allSettled(this.workers.map((w) => w.close()));
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
    if (this.connection) await this.connection.quit().catch(() => undefined);
  }
}

@Global()
@Module({ providers: [QueueService], exports: [QueueService] })
export class QueueModule {}
