import type { RedisClient } from "bun";
import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../services/auth.js";
import { badRequest, conflict } from "../services/errors.js";

const IDEMPOTENT_POST_PATTERNS = [
  /^\/api\/v1\/workspaces$/u,
  /^\/api\/v1\/workspaces\/[^/]+\/kbs$/u,
  /^\/api\/v1\/kbs\/[^/]+\/sources$/u,
  /^\/api\/v1\/kbs\/[^/]+\/compile$/u,
];

const SAFE_IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/u;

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

  const readRecord = async (
    cacheKey: string,
    now: number,
  ): Promise<CachedIdempotencyRecord | null> => {
    const redis = options.getRedis();
    if (redis) {
      try {
        const raw = await redis.get(`okf:idem:${cacheKey}`);
        if (raw) {
          return JSON.parse(raw) as CachedIdempotencyRecord;
        }
      } catch {
        // Fall through to memory cache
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
      try {
        await redis.set(
          `okf:idem:${cacheKey}`,
          JSON.stringify(record),
          "EX",
          options.ttlSec,
        );
        return;
      } catch {
        // Fall through to memory cache
      }
    }

    const now = Date.now();
    if (memoryStore.size > 2000) {
      for (const [k, entry] of memoryStore) {
        if (entry.expiresAt <= now) {
          memoryStore.delete(k);
        }
      }
    }
    memoryStore.set(cacheKey, record);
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

    const auth = c.get("auth");
    const scope = auth?.workspaceId ?? "anon";
    const cacheKey = `${scope}:${c.req.path}:${rawKey}`;
    const now = Date.now();

    const cached = await readRecord(cacheKey, now);
    if (cached) {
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
    }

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
  };
}
