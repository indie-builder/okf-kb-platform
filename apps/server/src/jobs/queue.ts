import { randomUUID } from "node:crypto";
import { RedisClient } from "bun";

export const WORKER_WAKEUP_CHANNEL = "okf:compile:wakeup";

const KB_LOCK_TTL_MS = 10 * 60 * 1000;
const KB_LOCK_MAX_ATTEMPTS = 20;
const KB_LOCK_BASE_DELAY_MS = 100;
const KB_LOCK_MAX_DELAY_MS = 2_000;
const RELEASE_LOCK_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

export interface JobEventPayload {
  jobId: string;
  kbId: string;
  status: string;
  progress: number;
  message?: string;
}

export interface RedisPingResult {
  ok: boolean;
  configured: boolean;
  latencyMs?: number;
  detail?: string;
}

export class JobQueue {
  private readonly redisUrl?: string;
  private redis: RedisClient | null = null;
  private subscriber: RedisClient | null = null;
  private readonly activeChains = new Map<string, Promise<void>>();
  private readonly pendingTasks = new Set<Promise<void>>();

  constructor(redisUrl?: string) {
    this.redisUrl = redisUrl;
  }

  get configured(): boolean {
    return Boolean(this.redisUrl);
  }

  getRedisClient(): RedisClient | null {
    return this.redis?.connected ? this.redis : null;
  }

  async init(): Promise<void> {
    if (!this.redisUrl) return;
    try {
      const client = new RedisClient(this.redisUrl, {
        connectionTimeout: 2_000,
        autoReconnect: false,
        maxRetries: 0,
        enableOfflineQueue: false,
      });
      await client.connect();
      this.redis = client;
    } catch {
      this.redis = null;
    }
  }

  async pingRedis(): Promise<RedisPingResult> {
    if (!this.redisUrl) {
      return { ok: true, configured: false, detail: "not_configured" };
    }
    if (!this.redis || !this.redis.connected) {
      return { ok: false, configured: true, detail: "disconnected" };
    }
    const start = performance.now();
    try {
      const pong = await this.redis.ping();
      return {
        ok: pong.toUpperCase() === "PONG",
        configured: true,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
      };
    } catch (error) {
      return {
        ok: false,
        configured: true,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async notifyWorkerWakeup(jobId: string): Promise<void> {
    const client = this.getRedisClient();
    if (!client) return;
    try {
      await client.publish(WORKER_WAKEUP_CHANNEL, jobId);
    } catch {
      // Worker poller still claims pending jobs from DB
    }
  }

  async subscribeWorkerWakeup(onWakeup: () => void): Promise<void> {
    if (!this.redisUrl || this.subscriber) return;
    try {
      const sub = new RedisClient(this.redisUrl, {
        connectionTimeout: 2_000,
        autoReconnect: false,
        maxRetries: 0,
        enableOfflineQueue: false,
      });
      await sub.connect();
      await sub.subscribe(WORKER_WAKEUP_CHANNEL, () => {
        onWakeup();
      });
      this.subscriber = sub;
    } catch {
      this.subscriber = null;
    }
  }

  async drain(timeoutMs = 10_000): Promise<void> {
    if (this.pendingTasks.size === 0) return;
    await Promise.race([
      Promise.allSettled([...this.pendingTasks]),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  async close(timeoutMs = 10_000): Promise<void> {
    await this.drain(timeoutMs);
    if (this.subscriber) {
      this.subscriber.close();
      this.subscriber = null;
    }
    if (this.redis) {
      this.redis.close();
      this.redis = null;
    }
  }

  enqueue(kbId: string, jobId: string, task: () => Promise<void>): void {
    const previous = this.activeChains.get(kbId) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(async () => {
        const releaseLock = await this.acquireLock(kbId, jobId);
        if (!releaseLock) {
          await this.publishEvent({
            jobId,
            kbId,
            status: "failed",
            progress: 0,
            message: `Failed to acquire distributed lock for KB ${kbId}.`,
          });
          throw new Error(
            `Failed to acquire distributed lock for KB ${kbId} (job ${jobId}).`,
          );
        }
        try {
          await task();
        } finally {
          await releaseLock();
        }
      });

    this.activeChains.set(kbId, run);
    this.pendingTasks.add(run);
    void run
      .catch(() => undefined)
      .finally(() => {
        this.pendingTasks.delete(run);
        if (this.activeChains.get(kbId) === run) {
          this.activeChains.delete(kbId);
        }
      });
  }

  async publishEvent(event: JobEventPayload): Promise<void> {
    const client = this.getRedisClient();
    if (!client) return;
    await client
      .publish(`okf:jobs:${event.jobId}`, JSON.stringify(event))
      .catch(() => undefined);
  }

  async acquireNamedLock(
    lockKey: string,
    ttlMs: number,
  ): Promise<(() => Promise<void>) | null> {
    const client = this.getRedisClient();
    if (!client) {
      return async () => undefined;
    }
    const token = randomUUID();
    try {
      const acquired = await client.set(lockKey, token, "NX", "PX", ttlMs);
      if (acquired !== "OK") return null;
      return async () => {
        const active = this.getRedisClient();
        if (!active) return;
        await active
          .eval(RELEASE_LOCK_LUA, 1, lockKey, token)
          .catch(() => undefined);
      };
    } catch {
      return null;
    }
  }

  private async acquireLock(
    kbId: string,
    jobId: string,
  ): Promise<(() => Promise<void>) | null> {
    const client = this.getRedisClient();
    if (!client) {
      return async () => undefined;
    }
    const lockKey = `okf:lock:kb:${kbId}`;
    const token = `${jobId}:${randomUUID()}`;

    for (let attempt = 0; attempt < KB_LOCK_MAX_ATTEMPTS; attempt += 1) {
      const activeClient = this.getRedisClient();
      if (!activeClient) {
        return null;
      }
      try {
        const acquired = await activeClient.set(
          lockKey,
          token,
          "NX",
          "PX",
          KB_LOCK_TTL_MS,
        );
        if (acquired === "OK") {
          return async () => {
            const active = this.getRedisClient();
            if (!active) return;
            await active
              .eval(RELEASE_LOCK_LUA, 1, lockKey, token)
              .catch(() => undefined);
          };
        }
      } catch {
        return null;
      }

      if (attempt + 1 < KB_LOCK_MAX_ATTEMPTS) {
        const backoff = Math.min(
          KB_LOCK_MAX_DELAY_MS,
          KB_LOCK_BASE_DELAY_MS * 2 ** attempt,
        );
        const jitter = Math.floor(Math.random() * 50);
        await Bun.sleep(backoff + jitter);
      }
    }

    return null;
  }
}
