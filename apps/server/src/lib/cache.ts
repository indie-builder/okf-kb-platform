import type { RedisClient } from "bun";

interface L1Entry {
  value: unknown;
  expiresAt: number;
}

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

  constructor(options: TieredCacheOptions) {
    this.maxEntries = Math.max(0, options.maxEntries);
    this.defaultTtlSec = Math.max(1, options.defaultTtlSec);
    this.getRedis = options.getRedis;
    this.redisPrefix = options.redisPrefix ?? "okf:cache:";
  }

  async get<T>(key: string): Promise<T | undefined> {
    const l1Hit = this.getL1<T>(key);
    if (l1Hit !== undefined) {
      return l1Hit;
    }

    const redis = this.getRedis?.();
    if (redis) {
      return this.getL2<T>(redis, key, this.defaultTtlSec);
    }

    return undefined;
  }

  async set<T>(
    key: string,
    value: T,
    ttlSec = this.defaultTtlSec,
  ): Promise<void> {
    this.setL1(key, value, ttlSec);

    const redis = this.getRedis?.();
    if (redis) {
      await redis
        .set(
          `${this.redisPrefix}${key}`,
          JSON.stringify(value),
          "EX",
          Math.max(1, Math.floor(ttlSec)),
        )
        .catch(() => undefined);
    }
  }

  getOrSet<T>(
    key: string,
    loader: () => Promise<T>,
    ttlSec = this.defaultTtlSec,
  ): Promise<T> {
    const l1Hit = this.getL1<T>(key);
    if (l1Hit !== undefined) {
      return Promise.resolve(l1Hit);
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      return pending as Promise<T>;
    }

    const promise: Promise<T> = Promise.resolve().then(async () => {
      try {
        const redis = this.getRedis?.();
        if (redis) {
          const redisHit = await this.getL2<T>(redis, key, ttlSec);
          if (redisHit !== undefined) {
            return redisHit;
          }
        }
        const fresh = await loader();
        if (this.inFlight.get(key) === promise) {
          await this.set(key, fresh, ttlSec);
        }
        return fresh;
      } finally {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      }
    });

    this.inFlight.set(key, promise);
    return promise;
  }

  async delete(key: string): Promise<void> {
    this.l1.delete(key);
    this.inFlight.delete(key);
    const redis = this.getRedis?.();
    if (redis) {
      await redis.del(`${this.redisPrefix}${key}`).catch(() => undefined);
    }
  }

  deletePrefix(prefix: string): void {
    for (const key of this.l1.keys()) {
      if (key.startsWith(prefix)) {
        this.l1.delete(key);
      }
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.inFlight.delete(key);
      }
    }
  }

  clear(): void {
    this.l1.clear();
    this.inFlight.clear();
  }

  private getL1<T>(key: string): T | undefined {
    if (this.maxEntries <= 0) return undefined;
    const hit = this.l1.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt > Date.now()) {
      this.l1.delete(key);
      this.l1.set(key, hit);
      return hit.value as T;
    }
    this.l1.delete(key);
    return undefined;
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

  private setL1(key: string, value: unknown, ttlSec: number): void {
    if (this.maxEntries <= 0) return;
    if (this.l1.has(key)) {
      this.l1.delete(key);
    } else if (this.l1.size >= this.maxEntries) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey !== undefined) {
        this.l1.delete(oldestKey);
      }
    }
    this.l1.set(key, {
      value,
      expiresAt: Date.now() + ttlSec * 1000,
    });
  }
}

export function makeStrongEtag(...parts: readonly string[]): string {
  const digest = new Bun.CryptoHasher("sha256")
    .update(parts.join("\0"))
    .digest("hex")
    .slice(0, 24);
  return `"okf-${digest}"`;
}

export function matchesIfNoneMatch(
  ifNoneMatchHeader: string | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatchHeader) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (trimmed === "*") return true;
  return trimmed.split(",").some((candidate) => {
    const normalized = candidate.trim().replace(/^W\//u, "");
    return normalized === etag;
  });
}
