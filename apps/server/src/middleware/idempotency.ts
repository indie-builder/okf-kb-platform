import type { RedisClient } from "bun";
import type { MiddlewareHandler } from "hono";
import { type AppVariables, tagMiddleware } from "../services/auth.js";
import { badRequest, conflict } from "../services/errors.js";

const IDEMPOTENT_POST_RE =
  /^\/api\/v1\/(?:workspaces(?:\/[^/]+\/kbs)?|kbs\/[^/]+\/(?:sources|compile|sync-connections))$/u;
const SAFE_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/u;
const MAX_MEMORY = 2000;
const RELEASE_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

type CachedRecord = {
  fingerprint: string;
  status: number;
  contentType: string;
  body: string;
  expiresAt: number;
};

export interface IdempotencyOptions {
  ttlSec: number;
  getRedis: () => RedisClient | null;
}

export function createIdempotencyMiddleware(
  options: IdempotencyOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  const mem = new Map<string, CachedRecord>();
  const inFlight = new Map<string, string>();

  const readRecord = async (
    key: string,
    now: number,
  ): Promise<CachedRecord | null> => {
    const raw = await options
      .getRedis()
      ?.get(`okf:idem:${key}`)
      .catch(() => null);
    if (raw) {
      try {
        return JSON.parse(raw) as CachedRecord;
      } catch {
        return null;
      }
    }
    const cur = mem.get(key);
    if (!cur) return null;
    if (cur.expiresAt <= now) {
      mem.delete(key);
      return null;
    }
    return cur;
  };

  const replay = (
    c: Parameters<MiddlewareHandler<{ Variables: AppVariables }>>[0],
    cached: CachedRecord,
    fp: string,
  ) => {
    if (cached.fingerprint !== fp) {
      throw conflict(
        "Idempotency-Key was already used with a different request payload.",
      );
    }
    const headers = new Headers({
      "Content-Type": cached.contentType,
      "Idempotency-Replayed": "true",
      "X-Request-Id": c.get("requestId"),
    });
    const traceId = c.get("traceId");
    if (traceId) headers.set("X-Idempotency-Trace-Id", traceId);
    return new Response(cached.body, { status: cached.status, headers });
  };

  return tagMiddleware(async (c, next) => {
    const rawKey =
      c.req.method.toUpperCase() === "POST"
        ? c.req.header("idempotency-key")?.trim()
        : undefined;
    if (!rawKey || !IDEMPOTENT_POST_RE.test(c.req.path)) {
      await next();
      return;
    }
    if (!SAFE_KEY_RE.test(rawKey)) {
      throw badRequest(
        "Idempotency-Key must be 1-128 alphanumeric, '.', '_', ':', or '-' characters.",
      );
    }
    const fp = new Bun.CryptoHasher("sha256")
      .update(`${c.req.method}:${c.req.path}:`)
      .update(new Uint8Array(await c.req.raw.clone().arrayBuffer()))
      .digest("hex");
    const p = c.get("principal");
    const a = c.get("auth");
    const scope =
      p?.userId ?? p?.apiKeyId ?? a?.userId ?? a?.apiKeyId ?? "anon";
    const cacheKey = `${scope}:${c.req.path}:${rawKey}`;
    const now = Date.now();

    const cached = await readRecord(cacheKey, now);
    if (cached) return replay(c, cached, fp);

    let locked = !inFlight.has(cacheKey);
    let redisLocked = false;
    const lockKey = `okf:idem:lock:${cacheKey}`;
    if (locked) {
      const r = options.getRedis();
      if (r) {
        const res = await r
          .set(lockKey, fp, "NX", "PX", 30_000)
          .catch(() => "FALLBACK" as const);
        if (res !== "FALLBACK") {
          locked = res === "OK";
          redisLocked = locked;
        }
      }
      if (locked) inFlight.set(cacheKey, fp);
    }
    if (!locked) {
      const raced = await readRecord(cacheKey, Date.now());
      if (raced) return replay(c, raced, fp);
      throw conflict(
        "A request with this Idempotency-Key is already in progress.",
      );
    }

    try {
      await next();
      if (c.res.status < 500) {
        const clone = c.res.clone();
        const record: CachedRecord = {
          fingerprint: fp,
          status: c.res.status,
          contentType: clone.headers.get("content-type") ?? "application/json",
          body: await clone.text(),
          expiresAt: now + options.ttlSec * 1000,
        };
        const wroteRedis = await options
          .getRedis()
          ?.set(
            `okf:idem:${cacheKey}`,
            JSON.stringify(record),
            "EX",
            options.ttlSec,
          )
          .then(() => true)
          .catch(() => false);
        if (!wroteRedis) {
          const ts = Date.now();
          mem.delete(cacheKey);
          if (mem.size >= MAX_MEMORY) {
            for (const [k, e] of mem) if (e.expiresAt <= ts) mem.delete(k);
            while (mem.size >= MAX_MEMORY) {
              const oldest = mem.keys().next().value;
              if (oldest === undefined) break;
              mem.delete(oldest);
            }
          }
          mem.set(cacheKey, record);
        }
      }
    } finally {
      inFlight.delete(cacheKey);
      if (redisLocked) {
        await options
          .getRedis()
          ?.eval(RELEASE_LUA, 1, lockKey, fp)
          .catch(() => undefined);
      }
    }
  }, "idempotency");
}
