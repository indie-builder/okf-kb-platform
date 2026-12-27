import type { MiddlewareHandler } from "hono";
import type { AppVariables } from "../services/auth.js";
import { gatewayTimeout, payloadTooLarge } from "../services/errors.js";

export interface BodySizeGuardOptions {
  maxJsonBodyBytes: number;
  maxUploadBytes: number;
}

export function createBodySizeLimitMiddleware(
  options: BodySizeGuardOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      await next();
      return;
    }

    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    const isMultipart = contentType.includes("multipart/form-data");
    const limit = isMultipart
      ? options.maxUploadBytes
      : options.maxJsonBodyBytes;

    const rawLength = c.req.header("content-length");
    if (rawLength !== undefined) {
      const declared = Number(rawLength);
      if (Number.isFinite(declared) && declared > limit) {
        throw payloadTooLarge(
          `Request body exceeds maximum allowed size (${limit} bytes).`,
        );
      }
    } else if (c.req.raw.body) {
      const cloned = c.req.raw.clone();
      const reader = cloned.body?.getReader();
      if (reader) {
        let observed = 0;
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            observed += chunk.value.byteLength;
            if (observed > limit) {
              await reader.cancel();
              throw payloadTooLarge(
                `Request body exceeds maximum allowed size (${limit} bytes).`,
              );
            }
          }
        } finally {
          reader.releaseLock();
        }
      }
    }

    await next();
  };
}

export interface RequestTimeoutOptions {
  timeoutMs: number;
}

export function createRequestTimeoutMiddleware(
  options: RequestTimeoutOptions,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    if (
      options.timeoutMs <= 0 ||
      c.req.path === "/api/v1/ask" ||
      c.req.path === "/api/v1/chat" ||
      c.req.path === "/mcp"
    ) {
      await next();
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              gatewayTimeout(
                `Request exceeded timeout of ${options.timeoutMs}ms.`,
              ),
            );
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
