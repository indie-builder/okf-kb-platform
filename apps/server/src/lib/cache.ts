import type { RedisClient } from "bun";

type L1Entry = { value: unknown; expiresAt: number };

export interface TieredCacheOptions {
  maxEntries: number;
  defaultTtlSec: number;
  getRedis?: () => RedisClient | null;
  redisPrefix?: string;
}

export class TieredCache {
  private readonly maxEntries: number;
  private readonly defaultTtlSec: number;
  private readonly getRedis?: () => RedisClient | null;
  private readonly redisPrefix: string;
  private readonly l1 = new Map<string, L1Entry>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(opts: TieredCacheOptions) {
    this.maxEntries = Math.max(0, opts.maxEntries);
    this.defaultTtlSec = Math.max(1, opts.defaultTtlSec);
    this.getRedis = opts.getRedis;
    this.redisPrefix = opts.redisPrefix ?? "okf:cache:";
  }

  async get<T>(key: string): Promise<T | undefined> {
    const l1Hit = this.getL1<T>(key);
    if (l1Hit !== undefined) return l1Hit;
    const r = this.getRedis?.();
    return r ? this.getL2<T>(r, key, this.defaultTtlSec) : undefined;
  }

  async set<T>(key: string, value: T, ttlSec = this.defaultTtlSec) {
    this.setL1(key, value, ttlSec);
    await this.getRedis?.()
      ?.set(
        `${this.redisPrefix}${key}`,
        JSON.stringify(value),
        "EX",
        Math.max(1, Math.floor(ttlSec)),
      )
      .catch(() => undefined);
  }

  getOrSet<T>(
    key: string,
    loader: () => Promise<T>,
    ttlSec = this.defaultTtlSec,
  ): Promise<T> {
    const l1Hit = this.getL1<T>(key);
    if (l1Hit !== undefined) return Promise.resolve(l1Hit);
    const pending = this.inFlight.get(key);
    if (pending) return pending as Promise<T>;
    const promise: Promise<T> = Promise.resolve().then(async () => {
      try {
        const r = this.getRedis?.();
        const hit = r ? await this.getL2<T>(r, key, ttlSec) : undefined;
        if (hit !== undefined) return hit;
        const fresh = await loader();
        if (this.inFlight.get(key) === promise) {
          await this.set(key, fresh, ttlSec);
        }
        return fresh;
      } finally {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  async delete(key: string) {
    this.l1.delete(key);
    this.inFlight.delete(key);
    await this.getRedis?.()
      ?.del(`${this.redisPrefix}${key}`)
      .catch(() => undefined);
  }

  deletePrefix(prefix: string) {
    for (const m of [this.l1, this.inFlight]) {
      for (const k of m.keys()) if (k.startsWith(prefix)) m.delete(k);
    }
  }

  clear() {
    this.l1.clear();
    this.inFlight.clear();
  }

  private getL1<T>(key: string): T | undefined {
    const hit = this.maxEntries > 0 ? this.l1.get(key) : undefined;
    if (!hit) return undefined;
    this.l1.delete(key);
    if (hit.expiresAt <= Date.now()) return undefined;
    this.l1.set(key, hit);
    return hit.value as T;
  }

  private async getL2<T>(
    redis: RedisClient,
    key: string,
    ttlSec: number,
  ): Promise<T | undefined> {
    const raw = await redis.get(`${this.redisPrefix}${key}`).catch(() => null);
    if (raw === null) return undefined;
    try {
      const parsed = JSON.parse(raw) as T;
      this.setL1(key, parsed, ttlSec);
      return parsed;
    } catch {
      return undefined;
    }
  }

  private setL1(key: string, value: unknown, ttlSec: number) {
    if (this.maxEntries <= 0) return;
    if (this.l1.has(key)) this.l1.delete(key);
    else if (this.l1.size >= this.maxEntries) {
      const oldest = this.l1.keys().next().value;
      if (oldest !== undefined) this.l1.delete(oldest);
    }
    this.l1.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
  }
}

export const makeStrongEtag = (...parts: readonly string[]) =>
  `"okf-${new Bun.CryptoHasher("sha256").update(parts.join("\0")).digest("hex").slice(0, 24)}"`;

export const matchesIfNoneMatch = (
  header: string | undefined,
  etag: string,
) => {
  const t = header?.trim();
  return Boolean(
    t &&
    (t === "*" ||
      t.split(",").some((c) => c.trim().replace(/^W\//u, "") === etag)),
  );
};
