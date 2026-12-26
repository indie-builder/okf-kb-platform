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

  constructor(options: TieredCacheOptions) {
    this.maxEntries = Math.max(0, options.maxEntries);
    this.defaultTtlSec = Math.max(1, options.defaultTtlSec);
    this.getRedis = options.getRedis;
    this.redisPrefix = options.redisPrefix ?? "okf:cache:";
  }

  async get<T>(key: string): Promise<T | undefined> {
    const now = Date.now();
    if (this.maxEntries > 0) {
      const hit = this.l1.get(key);
      if (hit) {
        if (hit.expiresAt > now) {
          this.l1.delete(key);
          this.l1.set(key, hit);
          return hit.value as T;
        }
        this.l1.delete(key);
      }
    }

    const redis = this.getRedis?.();
    if (redis) {
      try {
        const raw = await redis.get(`${this.redisPrefix}${key}`);
        if (raw !== null) {
          const parsed = JSON.parse(raw) as T;
          this.setL1(key, parsed, this.defaultTtlSec);
          return parsed;
        }
      } catch {
        // Non-fatal L2 miss
      }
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
      try {
        await redis.set(
          `${this.redisPrefix}${key}`,
          JSON.stringify(value),
          "EX",
          Math.max(1, Math.floor(ttlSec)),
        );
      } catch {
        // Non-fatal L2 write error
      }
    }
  }

  async getOrSet<T>(
    key: string,
    loader: () => Promise<T>,
    ttlSec = this.defaultTtlSec,
  ): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== undefined) {
      return cached;
    }
    const fresh = await loader();
    await this.set(key, fresh, ttlSec);
    return fresh;
  }

  async delete(key: string): Promise<void> {
    this.l1.delete(key);
    const redis = this.getRedis?.();
    if (redis) {
      try {
        await redis.del(`${this.redisPrefix}${key}`);
      } catch {
        // Non-fatal
      }
    }
  }

  clear(): void {
    this.l1.clear();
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
