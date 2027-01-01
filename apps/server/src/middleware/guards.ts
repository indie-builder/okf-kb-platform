import type { MiddlewareHandler } from "hono";
import { type AppVariables, tagMiddleware } from "../services/auth.js";
import { gatewayTimeout, payloadTooLarge } from "../services/errors.js";

export interface BodySizeGuardOptions {
  maxJsonBodyBytes: number;
  maxUploadBytes: number;
}

export interface RequestTimeoutOptions {
  timeoutMs: number;
}

const STREAM_EXEMPT = new Set(["/api/v1/ask", "/api/v1/chat", "/mcp"]);
const BUNDLE_TRANSFER_PATH_RE =
  /^\/api\/v1\/kbs\/[^/]+\/(?:import\/okf|bundle\/push)$/u;

export function createBodySizeLimitMiddleware(
  options: BodySizeGuardOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return tagMiddleware(async (c, next) => {
    const m = c.req.method.toUpperCase();
    if (m === "GET" || m === "HEAD" || m === "OPTIONS") return next();
    const isMultipart = (c.req.header("content-type") ?? "")
      .toLowerCase()
      .includes("multipart/form-data");
    const limit =
      isMultipart || (m === "POST" && BUNDLE_TRANSFER_PATH_RE.test(c.req.path))
        ? options.maxUploadBytes
        : options.maxJsonBodyBytes;
    const fail = () =>
      payloadTooLarge(
        `Request body exceeds maximum allowed size (${limit} bytes).`,
      );
    const rawLen = c.req.header("content-length");
    if (rawLen !== undefined) {
      if (Number.isFinite(Number(rawLen)) && Number(rawLen) > limit)
        throw fail();
    } else {
      const reader = c.req.raw.body
        ? c.req.raw.clone().body?.getReader()
        : null;
      if (reader) {
        let seen = 0;
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            if ((seen += chunk.value.byteLength) > limit) {
              await reader.cancel();
              throw fail();
            }
          }
        } finally {
          reader.releaseLock();
        }
      }
    }
    return next();
  }, "bodySize");
}

export function createRequestTimeoutMiddleware(
  options: RequestTimeoutOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return tagMiddleware(async (c, next) => {
    if (options.timeoutMs <= 0 || STREAM_EXEMPT.has(c.req.path)) return next();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                gatewayTimeout(
                  `Request exceeded timeout of ${options.timeoutMs}ms.`,
                ),
              ),
            options.timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }, "timeout");
}
