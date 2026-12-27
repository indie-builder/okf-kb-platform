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

const SAFE_REQ_ID = /^[A-Za-z0-9._-]{1,128}$/u;

export function createRequestContextMiddleware(
  logger: Logger,
  metrics?: MetricsRegistry,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const incoming = c.req.header("x-request-id")?.trim();
    const requestId =
      incoming && SAFE_REQ_ID.test(incoming) ? incoming : `req_${randomUUID()}`;
    const parsed = parseTraceparent(c.req.header("traceparent"));
    const traceId = parsed?.traceId ?? generateTraceId();
    const spanId = generateSpanId();
    const traceparent = formatTraceparent(
      traceId,
      spanId,
      parsed?.traceFlags ?? "01",
    );
    const traceContext: RequestTraceContext = {
      requestId,
      traceId,
      spanId,
      ...(parsed?.parentSpanId ? { parentSpanId: parsed.parentSpanId } : {}),
    };
    const setHeaders = () => {
      c.header("X-Request-Id", requestId);
      c.header("traceparent", traceparent);
      if (c.req.path.startsWith("/api/v1")) c.header("X-API-Version", "v1");
    };
    c.set("requestId", requestId);
    c.set("traceId", traceId);
    setHeaders();

    const start = performance.now();
    await runWithRequestContext(traceContext, async () => {
      await next();
      setHeaders();
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      const status = c.res.status;
      metrics?.recordHttpRequest(c.req.method, c.req.path, status, durationMs);
      const level =
        status >= 500
          ? "error"
          : status >= 400
            ? "warn"
            : c.req.path === "/health/live"
              ? "debug"
              : "info";
      logger[level]("http_request", {
        method: c.req.method,
        path: c.req.path,
        status,
        durationMs,
      });
    });
  };
}
