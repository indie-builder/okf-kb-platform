import type { RedisClient } from "bun";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../services/auth.js";
import { badRequest, conflict } from "../services/errors.js";

const IDEMPOTENT_POST_PATTERNS = [
  /^\/api\/v1\/workspaces$/u,
  /^\/api\/v1\/workspaces\/[^/]+\/kbs$/u,
  /^\/api\/v1\/kbs\/[^/]+\/sources$/u,
  /^\/api\/v1\/kbs\/[^/]+\/compile$/u,
  /^\/api\/v1\/kbs\/[^/]+\/sync-connections$/u,
];

const SAFE_IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/u;
const MAX_MEMORY_ENTRIES = 2000;
const IN_FLIGHT_LOCK_TTL_MS = 30_000;
const RELEASE_LOCK_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

interface CachedIdempotencyRecord {
  fingerprint: string;
  status: number;
  contentType: string;
  body: string;
  expiresAt: number;
}

export interface IdempotencyOptions {
  ttlSec: number;
  getRedis: () => RedisClient | null;
}

export function createIdempotencyMiddleware(
  options: IdempotencyOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  const memoryStore = new Map<string, CachedIdempotencyRecord>();
  const inFlight = new Map<string, string>();

  const readRecord = async (
    cacheKey: string,
    now: number,
  ): Promise<CachedIdempotencyRecord | null> => {
    const redis = options.getRedis();
    if (redis) {
      const raw = await redis.get(`okf:idem:${cacheKey}`).catch(() => null);
      if (raw) {
        try {
          return JSON.parse(raw) as CachedIdempotencyRecord;
        } catch {
          return null;
        }
      }
    }

    const existing = memoryStore.get(cacheKey);
    if (!existing) return null;
    if (existing.expiresAt <= now) {
      memoryStore.delete(cacheKey);
      return null;
    }
    return existing;
  };

  const writeRecord = async (
    cacheKey: string,
    record: CachedIdempotencyRecord,
  ): Promise<void> => {
    const redis = options.getRedis();
    if (redis) {
      const wrote = await redis
        .set(
          `okf:idem:${cacheKey}`,
          JSON.stringify(record),
          "EX",
          options.ttlSec,
        )
        .then(() => true)
        .catch(() => false);
      if (wrote) return;
    }

    const now = Date.now();
    memoryStore.delete(cacheKey);
    if (memoryStore.size >= MAX_MEMORY_ENTRIES) {
      for (const [k, entry] of memoryStore) {
        if (entry.expiresAt <= now) {
          memoryStore.delete(k);
        }
      }
      while (memoryStore.size >= MAX_MEMORY_ENTRIES) {
        const oldestKey = memoryStore.keys().next().value;
        if (oldestKey === undefined) break;
        memoryStore.delete(oldestKey);
      }
    }
    memoryStore.set(cacheKey, record);
  };

  const acquireInFlightLock = async (
    cacheKey: string,
    fingerprint: string,
  ): Promise<(() => Promise<void>) | null> => {
    if (inFlight.has(cacheKey)) {
      return null;
    }
    const redis = options.getRedis();
    const lockKey = `okf:idem:lock:${cacheKey}`;
    let acquiredRedisLock = false;
    if (redis) {
      const acquired = await redis
        .set(lockKey, fingerprint, "NX", "PX", IN_FLIGHT_LOCK_TTL_MS)
        .catch(() => "FALLBACK" as const);
      if (acquired !== "FALLBACK") {
        if (acquired !== "OK") {
          return null;
        }
        acquiredRedisLock = true;
      }
    }

    inFlight.set(cacheKey, fingerprint);
    return async () => {
      inFlight.delete(cacheKey);
      if (acquiredRedisLock) {
        const active = options.getRedis();
        if (active) {
          await active
            .eval(RELEASE_LOCK_LUA, 1, lockKey, fingerprint)
            .catch(() => undefined);
        }
      }
    };
  };

  const buildReplayResponse = (
    c: Parameters<MiddlewareHandler<{ Variables: AppVariables }>>[0],
    cached: CachedIdempotencyRecord,
    fingerprint: string,
  ) => {
    if (cached.fingerprint !== fingerprint) {
      throw conflict(
        "Idempotency-Key was already used with a different request payload.",
      );
    }
    const headers = new Headers();
    headers.set("Content-Type", cached.contentType);
    headers.set("Idempotency-Replayed", "true");
    headers.set("X-Request-Id", c.get("requestId"));
    const traceId = c.get("traceId");
    if (traceId) {
      headers.set("X-Idempotency-Trace-Id", traceId);
    }
    return new Response(cached.body, {
      status: cached.status,
      headers,
    });
  };

  return async (c, next) => {
    if (c.req.method.toUpperCase() !== "POST") {
      await next();
      return;
    }

    const rawKey = c.req.header("idempotency-key")?.trim();
    if (!rawKey) {
      await next();
      return;
    }

    const matchesRoute = IDEMPOTENT_POST_PATTERNS.some((pattern) =>
      pattern.test(c.req.path),
    );
    if (!matchesRoute) {
      await next();
      return;
    }

    if (!SAFE_IDEMPOTENCY_KEY.test(rawKey)) {
      throw badRequest(
        "Idempotency-Key must be 1-128 alphanumeric, '.', '_', ':', or '-' characters.",
      );
    }

    const bodyBytes = new Uint8Array(await c.req.raw.clone().arrayBuffer());
    const fingerprint = new Bun.CryptoHasher("sha256")
      .update(`${c.req.method}:${c.req.path}:`)
      .update(bodyBytes)
      .digest("hex");

    const principal = c.get("principal");
    const auth = c.get("auth");
    const scope =
      principal?.userId ??
      principal?.apiKeyId ??
      auth?.userId ??
      auth?.apiKeyId ??
      "anon";
    const cacheKey = `${scope}:${c.req.path}:${rawKey}`;
    const now = Date.now();

    const cached = await readRecord(cacheKey, now);
    if (cached) {
      return buildReplayResponse(c, cached, fingerprint);
    }

    const releaseInFlight = await acquireInFlightLock(cacheKey, fingerprint);
    if (!releaseInFlight) {
      const raced = await readRecord(cacheKey, Date.now());
      if (raced) {
        return buildReplayResponse(c, raced, fingerprint);
      }
      throw conflict(
        "A request with this Idempotency-Key is already in progress.",
      );
    }

    try {
      await next();

      if (c.res.status < 500) {
        const responseClone = c.res.clone();
        const bodyText = await responseClone.text();
        const contentType =
          responseClone.headers.get("content-type") ?? "application/json";
        await writeRecord(cacheKey, {
          fingerprint,
          status: c.res.status,
          contentType,
          body: bodyText,
          expiresAt: now + options.ttlSec * 1000,
        });
      }
    } finally {
      await releaseInFlight();
    }
  };
}
