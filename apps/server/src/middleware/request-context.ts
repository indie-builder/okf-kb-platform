import { randomUUID } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import {
  formatTraceparent,
  generateSpanId,
  generateTraceId,
  parseTraceparent,
  runWithRequestContext,
  type RequestTraceContext,
} from "../lib/context.js";
import type { Logger } from "../lib/logger.js";
import type { MetricsRegistry } from "../lib/metrics.js";
import type { AppVariables } from "../services/auth.js";

const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/u;

export function createRequestContextMiddleware(
  logger: Logger,
  metrics?: MetricsRegistry,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const incomingReqId = c.req.header("x-request-id")?.trim();
    const requestId =
      incomingReqId && SAFE_REQUEST_ID.test(incomingReqId)
        ? incomingReqId
        : `req_${randomUUID()}`;

    const parsedTrace = parseTraceparent(c.req.header("traceparent"));
    const traceId = parsedTrace?.traceId ?? generateTraceId();
    const spanId = generateSpanId();
    const traceFlags = parsedTrace?.traceFlags ?? "01";
    const traceparent = formatTraceparent(traceId, spanId, traceFlags);

    const traceContext: RequestTraceContext = {
      requestId,
      traceId,
      spanId,
      ...(parsedTrace?.parentSpanId
        ? { parentSpanId: parsedTrace.parentSpanId }
        : {}),
    };

    c.set("requestId", requestId);
    c.set("traceId", traceId);
    c.header("X-Request-Id", requestId);
    c.header("traceparent", traceparent);
    if (c.req.path.startsWith("/api/v1")) {
      c.header("X-API-Version", "v1");
    }

    const start = performance.now();
    await runWithRequestContext(traceContext, async () => {
      await next();
      c.header("X-Request-Id", requestId);
      c.header("traceparent", traceparent);
      if (c.req.path.startsWith("/api/v1")) {
        c.header("X-API-Version", "v1");
      }

      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      const status = c.res.status;
      metrics?.recordHttpRequest(c.req.method, c.req.path, status, durationMs);

      const fields: Record<string, unknown> = {
        method: c.req.method,
        path: c.req.path,
        status,
        durationMs,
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
    });
  };
}
