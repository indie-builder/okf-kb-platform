import type { RedisClient } from "bun";
import type { MiddlewareHandler } from "hono";
import {
  type AppVariables,
  SESSION_COOKIE_NAME,
  tagMiddleware,
} from "../services/auth.js";

const WINDOW_MS = 60_000;
const RATE_LIMIT_LUA =
  "local c = redis.call('INCR', KEYS[1]) if c == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return c";

export interface RateLimitOptions {
  limitRpm: number;
  trustProxy: boolean;
  getRedis: () => RedisClient | null;
}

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

export function createRateLimitMiddleware(
  options: RateLimitOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  const buckets = new Map<string, number[]>();
  let lastPrune = Date.now();
  const win = (count: number, resetMs: number, now: number) => ({
    count,
    resetEpochSec: Math.ceil(resetMs / 1000),
    retryAfterSec: Math.max(1, Math.ceil((resetMs - now) / 1000)),
  });

  const checkMemory = (key: string, now: number) => {
    const cutoff = now - WINDOW_MS;
    if (now - lastPrune > WINDOW_MS) {
      for (const [k, ts] of buckets) {
        const recent = ts.filter((t) => t > cutoff);
        if (recent.length) buckets.set(k, recent);
        else buckets.delete(k);
      }
      lastPrune = now;
    }
    const active = (buckets.get(key) ?? []).filter((t) => t > cutoff);
    active.push(now);
    buckets.set(key, active);
    return win(active.length, (active[0] ?? now) + WINDOW_MS, now);
  };

  const checkRedis = async (redis: RedisClient, key: string, now: number) => {
    const slot = Math.floor(now / WINDOW_MS);
    try {
      const count = Number(
        await redis.eval(
          RATE_LIMIT_LUA,
          1,
          `okf:rl:${slot}:${key}`,
          WINDOW_MS + 1000,
        ),
      );
      return Number.isFinite(count)
        ? win(count, (slot + 1) * WINDOW_MS, now)
        : null;
    } catch {
      return null;
    }
  };

  return tagMiddleware(async (c, next) => {
    if (options.limitRpm <= 0 || c.req.method === "OPTIONS") return next();
    const now = Date.now();
    const key = deriveRateLimitKey(c.req.raw, options.trustProxy);
    const redis = options.getRedis();
    const res =
      (redis ? await checkRedis(redis, key, now) : null) ??
      checkMemory(key, now);

    c.header("X-RateLimit-Limit", String(options.limitRpm));
    c.header(
      "X-RateLimit-Remaining",
      String(Math.max(0, options.limitRpm - res.count)),
    );
    c.header("X-RateLimit-Reset", String(res.resetEpochSec));

    if (res.count > options.limitRpm) {
      c.header("Retry-After", String(res.retryAfterSec));
      return c.json(
        {
          error: {
            code: "rate_limited",
            message: `Rate limit exceeded (${options.limitRpm} requests/min). Retry after ${res.retryAfterSec}s.`,
            requestId: c.get("requestId"),
            traceId: c.get("traceId"),
          },
        },
        429,
      );
    }
    return next();
  }, "rateLimit");
}

function deriveRateLimitKey(request: Request, trustProxy: boolean): string {
  const hash24 = (v: string) =>
    new Bun.CryptoHasher("sha256").update(v).digest("hex").slice(0, 24);
  const cred =
    request.headers.get("authorization")?.trim() ||
    request.headers.get("x-api-key")?.trim();
  if (cred) return `key:${hash24(cred)}`;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const idx = part.indexOf("=");
    if (idx !== -1 && part.slice(0, idx).trim() === SESSION_COOKIE_NAME) {
      const val = part.slice(idx + 1).trim();
      if (val) return `ses:${hash24(val)}`;
    }
  }
  if (trustProxy) {
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip")?.trim();
    if (ip) return `ip:${ip}`;
  }
  return "ip:direct";
}
