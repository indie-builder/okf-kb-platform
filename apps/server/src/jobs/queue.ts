import { randomUUID } from "node:crypto";
import { RedisClient } from "bun";

export const WORKER_WAKEUP_CHANNEL = "okf:compile:wakeup";
export const HEADSHA_CHANNEL = "okf:channel:headsha";

const HEADSHA_KEY_PREFIX = "okf:headsha:";
const HEADSHA_TTL_SEC = 86_400;
const KB_LOCK_TTL_MS = 10 * 60 * 1000;
const KB_LOCK_MAX_ATTEMPTS = 20;
const KB_LOCK_BASE_DELAY_MS = 100;
const KB_LOCK_MAX_DELAY_MS = 2_000;
const RELEASE_LOCK_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const RENEW_LOCK_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end";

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
  private headShaSubscriber: RedisClient | null = null;
  private readonly activeChains = new Map<string, Promise<void>>();
  private readonly pendingTasks = new Set<Promise<void>>();

  constructor(redisUrl?: string) {
    this.redisUrl = redisUrl;
  }

  get configured(): boolean {
    return Boolean(this.redisUrl);
  }

  isRedisConfigured(): boolean {
    return this.configured;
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

  async publishHeadSha(kbId: string, sha: string | null): Promise<void> {
    const client = this.getRedisClient();
    if (!client) return;
    const key = `${HEADSHA_KEY_PREFIX}${kbId}`;
    try {
      if (sha) {
        await client.set(key, sha, "EX", HEADSHA_TTL_SEC);
      } else {
        await client.del(key);
      }
      await client.publish(HEADSHA_CHANNEL, JSON.stringify({ kbId, sha }));
    } catch {
      return;
    }
  }

  async getRedisHeadSha(kbId: string): Promise<string | null> {
    const client = this.getRedisClient();
    if (!client) return null;
    try {
      const value = await client.get(`${HEADSHA_KEY_PREFIX}${kbId}`);
      return typeof value === "string" && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }

  async deleteRedisHeadSha(kbId: string): Promise<void> {
    await this.publishHeadSha(kbId, null);
  }

  async subscribeHeadShaInvalidation(
    onInvalidate: (kbId: string, sha: string | null) => void,
  ): Promise<void> {
    if (!this.redisUrl || this.headShaSubscriber) return;
    try {
      const sub = new RedisClient(this.redisUrl, {
        connectionTimeout: 2_000,
        autoReconnect: false,
        maxRetries: 0,
        enableOfflineQueue: false,
      });
      await sub.connect();
      await sub.subscribe(HEADSHA_CHANNEL, (message: string) => {
        try {
          const parsed = JSON.parse(message) as {
            kbId?: unknown;
            sha?: unknown;
          };
          if (typeof parsed.kbId === "string" && parsed.kbId.length > 0) {
            const sha =
              typeof parsed.sha === "string" && parsed.sha.length > 0
                ? parsed.sha
                : null;
            onInvalidate(parsed.kbId, sha);
          }
        } catch {
          return;
        }
      });
      this.headShaSubscriber = sub;
    } catch {
      this.headShaSubscriber = null;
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
    if (this.headShaSubscriber) {
      this.headShaSubscriber.close();
      this.headShaSubscriber = null;
    }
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
        const outcome = await this.withKbLock(kbId, jobId, task);
        if (!outcome.acquired) {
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

  async withDistributedLock<T>(
    lockKey: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<{ acquired: true; result: T } | { acquired: false }> {
    const client = this.getRedisClient();
    if (!client) {
      return { acquired: true, result: await fn() };
    }
    const token = randomUUID();
    let acquired: string | null;
    try {
      acquired = await client.set(lockKey, token, "NX", "PX", ttlMs);
    } catch {
      return { acquired: false };
    }
    if (acquired !== "OK") {
      return { acquired: false };
    }
    const renewIntervalMs = Math.max(1_000, Math.floor(ttlMs / 3));
    const renewTimer = setInterval(() => {
      const active = this.getRedisClient();
      if (!active) return;
      void active
        .eval(RENEW_LOCK_LUA, 1, lockKey, token, ttlMs)
        .catch(() => undefined);
    }, renewIntervalMs);
    renewTimer.unref();
    try {
      const result = await fn();
      return { acquired: true, result };
    } finally {
      clearInterval(renewTimer);
      const active = this.getRedisClient();
      if (active) {
        await active
          .eval(RELEASE_LOCK_LUA, 1, lockKey, token)
          .catch(() => undefined);
      }
    }
  }

  async withKbLock<T>(
    kbId: string,
    jobId: string,
    fn: () => Promise<T>,
    ttlMs = KB_LOCK_TTL_MS,
  ): Promise<{ acquired: true; result: T } | { acquired: false }> {
    const client = this.getRedisClient();
    if (!client) {
      return { acquired: true, result: await fn() };
    }
    const lockKey = `okf:lock:kb:${kbId}`;
    const token = `${jobId}:${randomUUID()}`;
    let acquired = false;

    for (let attempt = 0; attempt < KB_LOCK_MAX_ATTEMPTS; attempt += 1) {
      const activeClient = this.getRedisClient();
      if (!activeClient) {
        return { acquired: false };
      }
      try {
        const res = await activeClient.set(lockKey, token, "NX", "PX", ttlMs);
        if (res === "OK") {
          acquired = true;
          break;
        }
      } catch {
        return { acquired: false };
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

    if (!acquired) {
      return { acquired: false };
    }

    const renewIntervalMs = Math.max(1_000, Math.floor(ttlMs / 3));
    const renewTimer = setInterval(() => {
      const active = this.getRedisClient();
      if (!active) return;
      void active
        .eval(RENEW_LOCK_LUA, 1, lockKey, token, ttlMs)
        .catch(() => undefined);
    }, renewIntervalMs);
    renewTimer.unref();

    try {
      const result = await fn();
      return { acquired: true, result };
    } finally {
      clearInterval(renewTimer);
      const active = this.getRedisClient();
      if (active) {
        await active
          .eval(RELEASE_LOCK_LUA, 1, lockKey, token)
          .catch(() => undefined);
      }
    }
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
      const renewIntervalMs = Math.max(1_000, Math.floor(ttlMs / 3));
      let released = false;
      const renewTimer = setInterval(() => {
        if (released) return;
        const active = this.getRedisClient();
        if (!active) return;
        void active
          .eval(RENEW_LOCK_LUA, 1, lockKey, token, ttlMs)
          .catch(() => undefined);
      }, renewIntervalMs);
      renewTimer.unref();
      return async () => {
        if (released) return;
        released = true;
        clearInterval(renewTimer);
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
}
