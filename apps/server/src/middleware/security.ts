import type { RedisClient } from "bun";
import type { MiddlewareHandler } from "hono";
import { type AppVariables, SESSION_COOKIE_NAME } from "../services/auth.js";

const WINDOW_MS = 60_000;
const RATE_LIMIT_LUA =
  "local c = redis.call('INCR', KEYS[1]) if c == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return c";

export function createSecurityHeadersMiddleware(): MiddlewareHandler<{
  Variables: AppVariables;
}> {
  return async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
  };
}

export interface RateLimitOptions {
  limitRpm: number;
  trustProxy: boolean;
  getRedis: () => RedisClient | null;
}

export function createRateLimitMiddleware(
  options: RateLimitOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  const buckets = new Map<string, number[]>();
  let lastPrune = Date.now();

  const checkMemory = (
    key: string,
    now: number,
  ): { count: number; resetEpochSec: number; retryAfterSec: number } => {
    const cutoff = now - WINDOW_MS;
    if (now - lastPrune > WINDOW_MS) {
      for (const [bucketKey, timestamps] of buckets) {
        const recent = timestamps.filter((ts) => ts > cutoff);
        if (recent.length === 0) {
          buckets.delete(bucketKey);
        } else {
          buckets.set(bucketKey, recent);
        }
      }
      lastPrune = now;
    }

    const existing = buckets.get(key) ?? [];
    const active = existing.filter((ts) => ts > cutoff);
    active.push(now);
    buckets.set(key, active);

    const oldest = active[0] ?? now;
    const resetMs = oldest + WINDOW_MS;
    return {
      count: active.length,
      resetEpochSec: Math.ceil(resetMs / 1000),
      retryAfterSec: Math.max(1, Math.ceil((resetMs - now) / 1000)),
    };
  };

  const checkRedis = async (
    redis: RedisClient,
    key: string,
    now: number,
  ): Promise<{
    count: number;
    resetEpochSec: number;
    retryAfterSec: number;
  } | null> => {
    const windowSlot = Math.floor(now / WINDOW_MS);
    const redisKey = `okf:rl:${windowSlot}:${key}`;
    try {
      const rawCount = await redis.eval(
        RATE_LIMIT_LUA,
        1,
        redisKey,
        WINDOW_MS + 1000,
      );
      const count = Number(rawCount);
      if (!Number.isFinite(count)) return null;
      const resetMs = (windowSlot + 1) * WINDOW_MS;
      return {
        count,
        resetEpochSec: Math.ceil(resetMs / 1000),
        retryAfterSec: Math.max(1, Math.ceil((resetMs - now) / 1000)),
      };
    } catch {
      return null;
    }
  };

  return async (c, next) => {
    if (options.limitRpm <= 0 || c.req.method === "OPTIONS") {
      await next();
      return;
    }

    const now = Date.now();
    const subjectKey = deriveRateLimitKey(c.req.raw, options.trustProxy);
    const redis = options.getRedis();
    const result =
      (redis ? await checkRedis(redis, subjectKey, now) : null) ??
      checkMemory(subjectKey, now);

    const remaining = Math.max(0, options.limitRpm - result.count);
    c.header("X-RateLimit-Limit", String(options.limitRpm));
    c.header("X-RateLimit-Remaining", String(remaining));
    c.header("X-RateLimit-Reset", String(result.resetEpochSec));

    if (result.count > options.limitRpm) {
      c.header("Retry-After", String(result.retryAfterSec));
      return c.json(
        {
          error: {
            code: "rate_limited",
            message: `Rate limit exceeded (${options.limitRpm} requests/min). Retry after ${result.retryAfterSec}s.`,
            requestId: c.get("requestId"),
            traceId: c.get("traceId"),
          },
        },
        429,
      );
    }

    await next();
  };
}

function extractSessionCookieValue(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === SESSION_COOKIE_NAME) {
      const value = part.slice(idx + 1).trim();
      return value || null;
    }
  }
  return null;
}

function deriveRateLimitKey(request: Request, trustProxy: boolean): string {
  const auth = request.headers.get("authorization")?.trim();
  const apiKey = request.headers.get("x-api-key")?.trim();
  const credential = auth || apiKey;
  if (credential) {
    const digest = new Bun.CryptoHasher("sha256")
      .update(credential)
      .digest("hex")
      .slice(0, 24);
    return `key:${digest}`;
  }
  const sessionCookie = extractSessionCookieValue(request);
  if (sessionCookie) {
    const digest = new Bun.CryptoHasher("sha256")
      .update(sessionCookie)
      .digest("hex")
      .slice(0, 24);
    return `ses:${digest}`;
  }
  if (trustProxy) {
    const forwarded = request.headers
      .get("x-forwarded-for")
      ?.split(",")[0]
      ?.trim();
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (forwarded || realIp) {
      return `ip:${forwarded || realIp}`;
    }
  }
  return "ip:direct";
}
