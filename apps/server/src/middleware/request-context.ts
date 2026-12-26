import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import type { Logger } from "../lib/logger.js";
import type { AppVariables } from "../services/auth.js";

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/u;

export function createRequestContextMiddleware(
  logger: Logger,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const incoming = c.req.header("x-request-id")?.trim();
    const requestId =
      incoming && SAFE_REQUEST_ID.test(incoming)
        ? incoming
        : `req_${randomUUID()}`;

    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);

    const start = performance.now();
    await next();
    c.header("X-Request-Id", requestId);

    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    const status = c.res.status;
    const auth = c.get("auth");
    const fields: Record<string, unknown> = {
      requestId,
      method: c.req.method,
      path: c.req.path,
      status,
      durationMs,
      ...(auth?.workspaceId ? { workspaceId: auth.workspaceId } : {}),
    };

    if (status >= 500) {
      logger.error("http_request", fields);
    } else if (status >= 400) {
      logger.warn("http_request", fields);
    } else if (c.req.path === "/health/live") {
      logger.debug("http_request", fields);
    } else {
      logger.info("http_request", fields);
    }
  };
}
