import { randomUUID } from "node:crypto";
import { RedisClient } from "bun";

export const WORKER_WAKEUP_CHANNEL = "okf:compile:wakeup";
export const HEADSHA_CHANNEL = "okf:channel:headsha";

const HEADSHA_PREFIX = "okf:headsha:";
const REDIS_OPTS = {
  connectionTimeout: 2_000,
  autoReconnect: false,
  maxRetries: 0,
  enableOfflineQueue: false,
} as const;
const RELEASE_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const RENEW_LUA =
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
  private redis: RedisClient | null = null;
  private subscriber: RedisClient | null = null;
  private headShaSubscriber: RedisClient | null = null;
  private readonly activeChains = new Map<string, Promise<void>>();
  private readonly pendingTasks = new Set<Promise<void>>();

  constructor(private readonly redisUrl?: string) {}

  get configured() {
    return Boolean(this.redisUrl);
  }
  isRedisConfigured() {
    return this.configured;
  }
  getRedisClient() {
    return this.redis?.connected ? this.redis : null;
  }

  private async connectRedis(
    sub?: [string, (msg: string) => void],
  ): Promise<RedisClient | null> {
    if (!this.redisUrl) return null;
    try {
      const c = new RedisClient(this.redisUrl, REDIS_OPTS);
      await c.connect();
      if (sub) await c.subscribe(sub[0], sub[1]);
      return c;
    } catch {
      return null;
    }
  }

  async init() {
    this.redis = await this.connectRedis();
  }

  async pingRedis(): Promise<RedisPingResult> {
    if (!this.redisUrl) {
      return { ok: true, configured: false, detail: "not_configured" };
    }
    if (!this.redis?.connected) {
      return { ok: false, configured: true, detail: "disconnected" };
    }
    const start = performance.now();
    const ms = () => Math.round((performance.now() - start) * 100) / 100;
    try {
      return {
        ok: (await this.redis.ping()).toUpperCase() === "PONG",
        configured: true,
        latencyMs: ms(),
      };
    } catch (e) {
      return {
        ok: false,
        configured: true,
        latencyMs: ms(),
        detail: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async notifyWorkerWakeup(jobId: string) {
    await this.getRedisClient()
      ?.publish(WORKER_WAKEUP_CHANNEL, jobId)
      .catch(() => undefined);
  }

  async subscribeWorkerWakeup(onWakeup: () => void) {
    if (!this.redisUrl || this.subscriber) return;
    this.subscriber = await this.connectRedis([
      WORKER_WAKEUP_CHANNEL,
      () => onWakeup(),
    ]);
  }

  async publishHeadSha(kbId: string, sha: string | null) {
    const c = this.getRedisClient();
    if (!c) return;
    const key = `${HEADSHA_PREFIX}${kbId}`;
    await (sha ? c.set(key, sha, "EX", 86_400) : c.del(key))
      .then(() => c.publish(HEADSHA_CHANNEL, JSON.stringify({ kbId, sha })))
      .catch(() => undefined);
  }

  async getRedisHeadSha(kbId: string): Promise<string | null> {
    const v = await this.getRedisClient()
      ?.get(`${HEADSHA_PREFIX}${kbId}`)
      .catch(() => null);
    return typeof v === "string" && v.length > 0 ? v : null;
  }

  async deleteRedisHeadSha(kbId: string) {
    await this.publishHeadSha(kbId, null);
  }

  async subscribeHeadShaInvalidation(
    onInvalidate: (kbId: string, sha: string | null) => void,
  ) {
    if (!this.redisUrl || this.headShaSubscriber) return;
    this.headShaSubscriber = await this.connectRedis([
      HEADSHA_CHANNEL,
      (msg) => {
        try {
          const p = JSON.parse(msg) as { kbId?: unknown; sha?: unknown };
          if (typeof p.kbId === "string" && p.kbId) {
            onInvalidate(
              p.kbId,
              typeof p.sha === "string" && p.sha ? p.sha : null,
            );
          }
        } catch {
          return;
        }
      },
    ]);
  }

  async drain(timeoutMs = 10_000) {
    if (!this.pendingTasks.size) return;
    await Promise.race([
      Promise.allSettled([...this.pendingTasks]),
      new Promise<void>((r) => setTimeout(r, timeoutMs)),
    ]);
  }

  async close(timeoutMs = 10_000) {
    await this.drain(timeoutMs);
    this.headShaSubscriber?.close();
    this.subscriber?.close();
    this.redis?.close();
    this.headShaSubscriber = this.subscriber = this.redis = null;
  }

  enqueue(kbId: string, jobId: string, task: () => Promise<void>) {
    const run = (this.activeChains.get(kbId) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        if (!(await this.withKbLock(kbId, jobId, task)).acquired) {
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
        if (this.activeChains.get(kbId) === run) this.activeChains.delete(kbId);
      });
  }

  async publishEvent(event: JobEventPayload) {
    await this.getRedisClient()
      ?.publish(`okf:jobs:${event.jobId}`, JSON.stringify(event))
      .catch(() => undefined);
  }

  async acquireNamedLock(
    lockKey: string,
    ttlMs: number,
    token: string = randomUUID(),
  ): Promise<(() => Promise<void>) | null> {
    const client = this.getRedisClient();
    if (!client) return async () => undefined;
    try {
      if ((await client.set(lockKey, token, "NX", "PX", ttlMs)) !== "OK") {
        return null;
      }
    } catch {
      return null;
    }
    let released = false;
    const timer = setInterval(
      () => {
        if (!released) {
          void this.getRedisClient()
            ?.eval(RENEW_LUA, 1, lockKey, token, ttlMs)
            .catch(() => undefined);
        }
      },
      Math.max(1_000, Math.floor(ttlMs / 3)),
    );
    timer.unref();
    return async () => {
      if (released) return;
      released = true;
      clearInterval(timer);
      await this.getRedisClient()
        ?.eval(RELEASE_LUA, 1, lockKey, token)
        .catch(() => undefined);
    };
  }

  private async runWithLock<T>(
    lockKey: string,
    ttlMs: number,
    fn: () => Promise<T>,
    token: string = randomUUID(),
    maxAttempts = 1,
  ): Promise<{ acquired: true; result: T } | { acquired: false }> {
    if (!this.getRedisClient()) return { acquired: true, result: await fn() };
    let release: (() => Promise<void>) | null = null;
    for (let i = 0; i < maxAttempts; i += 1) {
      if (!this.getRedisClient()) return { acquired: false };
      release = await this.acquireNamedLock(lockKey, ttlMs, token);
      if (release) break;
      if (i + 1 < maxAttempts) {
        await Bun.sleep(
          Math.min(2_000, 100 * 2 ** i) + Math.floor(Math.random() * 50),
        );
      }
    }
    if (!release) return { acquired: false };
    try {
      return { acquired: true, result: await fn() };
    } finally {
      await release();
    }
  }

  withDistributedLock<T>(lockKey: string, ttlMs: number, fn: () => Promise<T>) {
    return this.runWithLock(lockKey, ttlMs, fn);
  }

  withKbLock<T>(
    kbId: string,
    jobId: string,
    fn: () => Promise<T>,
    ttlMs = 600_000,
  ) {
    return this.runWithLock(
      `okf:lock:kb:${kbId}`,
      ttlMs,
      fn,
      `${jobId}:${randomUUID()}`,
      20,
    );
  }
}
