import type { RedisClient } from "bun";
import type { MiddlewareHandler } from "hono";
import type { DatabaseStore } from "../db/types.js";
import { type AppVariables, tagMiddleware } from "../services/auth.js";
import { badRequest, conflict } from "../services/errors.js";

const IDEMPOTENT_POST_RE =
  /^\/api\/v1\/(?:workspaces(?:\/[^/]+\/kbs)?|kbs\/[^/]+\/(?:sources|compile|sync-connections))$/u;
const SAFE_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/u;
const LOCK_SEC = 60;

export interface IdempotencyOptions {
  ttlSec: number;
  db: Pick<
    DatabaseStore,
    "claimIdempotencyKey" | "completeIdempotencyKey" | "releaseIdempotencyKey"
  >;
  getRedis: () => RedisClient | null;
}

export function createIdempotencyMiddleware(
  options: IdempotencyOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  const buildReplay = (
    c: Parameters<MiddlewareHandler<{ Variables: AppVariables }>>[0],
    rec: { status: number; contentType: string; body: string },
  ) => {
    const headers = new Headers({
      "Content-Type": rec.contentType,
      "Idempotency-Replayed": "true",
      "X-Request-Id": c.get("requestId"),
    });
    const traceId = c.get("traceId");
    if (traceId) headers.set("X-Idempotency-Trace-Id", traceId);
    return new Response(rec.body, { status: rec.status, headers });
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

    const claim = await options.db.claimIdempotencyKey({
      scope,
      path: c.req.path,
      key: rawKey,
      fingerprint: fp,
      lockSec: LOCK_SEC,
      ttlSec: options.ttlSec,
    });
    if (claim.state === "conflict") {
      throw conflict(
        "Idempotency-Key was already used with a different request payload.",
      );
    }
    if (claim.state === "replay") {
      return buildReplay(c, claim);
    }
    if (claim.state === "in_progress") {
      throw conflict(
        "A request with this Idempotency-Key is already in progress.",
      );
    }

    let completed = false;
    try {
      await next();
      if (c.res.status < 500) {
        const clone = c.res.clone();
        await options.db.completeIdempotencyKey({
          scope,
          path: c.req.path,
          key: rawKey,
          fingerprint: fp,
          status: c.res.status,
          contentType: clone.headers.get("content-type") ?? "application/json",
          body: await clone.text(),
          ttlSec: options.ttlSec,
        });
        completed = true;
      }
    } finally {
      if (!completed) {
        await options.db
          .releaseIdempotencyKey({
            scope,
            path: c.req.path,
            key: rawKey,
            fingerprint: fp,
          })
          .catch(() => undefined);
      }
    }
  }, "idempotency");
}
