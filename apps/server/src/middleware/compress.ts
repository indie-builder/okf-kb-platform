import type { MiddlewareHandler } from "hono";
import { parseAccept } from "hono/utils/accept";
import type { AppVariables } from "../services/auth.js";

const SUPPORTED_ENCODINGS = ["gzip", "deflate"] as const;
type SupportedEncoding = (typeof SUPPORTED_ENCODINGS)[number];

const NO_TRANSFORM_RE = /(?:^|,)\s*no-transform\s*(?:,|$)/i;
const VARY_SKIP_RE = /(?:^|,)\s*(?:\*|accept-encoding)\s*(?:,|$)/i;
const NON_NEGATIVE_INT_RE = /^\d+$/;
const Q_VALUE_RE = /^(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/;

const COMPRESSIBLE_TYPES = new Set([
  "application/json",
  "application/problem+json",
  "text/plain",
  "text/html",
  "text/markdown",
  "text/css",
  "application/javascript",
  "text/javascript",
  "image/svg+xml",
  "application/xml",
  "text/xml",
]);

function isExcludedPath(path: string): boolean {
  return (
    path === "/mcp" ||
    path.startsWith("/mcp/") ||
    path === "/api/v1/chat" ||
    path === "/api/v1/ask" ||
    path.endsWith("/ask")
  );
}

function isCompressibleContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return (
    COMPRESSIBLE_TYPES.has(mediaType) ||
    (mediaType.includes("/") &&
      (mediaType.endsWith("+json") || mediaType.endsWith("+xml")))
  );
}

function parseContentLength(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!NON_NEGATIVE_INT_RE.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readQuality(params: Record<string, string>): number | null {
  const rawEntry = Object.entries(params).find(
    ([key]) => key.toLowerCase() === "q",
  );
  if (!rawEntry) return 1;
  const raw = rawEntry[1];
  return Q_VALUE_RE.test(raw) ? Number(raw) : null;
}

function negotiateEncoding(header: string | undefined): {
  encoding: SupportedEncoding | null;
  forceCompress: boolean;
  notAcceptable: boolean;
} {
  if (!header) {
    return { encoding: null, forceCompress: false, notAcceptable: false };
  }
  const weights = new Map<string, number>();
  for (const entry of parseAccept(header)) {
    const q = readQuality(entry.params);
    if (q === null) continue;
    const type = entry.type.toLowerCase();
    const prev = weights.get(type);
    if (prev === undefined || q > prev) weights.set(type, q);
  }
  const wildcardQ = weights.get("*");
  const identityQ = weights.get("identity") ?? wildcardQ ?? 1;
  let best: { encoding: SupportedEncoding; q: number } | null = null;
  for (const encoding of SUPPORTED_ENCODINGS) {
    const q = weights.get(encoding) ?? wildcardQ ?? 0;
    if (q > 0 && (!best || q > best.q)) best = { encoding, q };
  }
  if (!best) {
    return {
      encoding: null,
      forceCompress: false,
      notAcceptable: identityQ === 0,
    };
  }
  if (identityQ > best.q) {
    return { encoding: null, forceCompress: false, notAcceptable: false };
  }
  return {
    encoding: best.encoding,
    forceCompress: identityQ === 0,
    notAcceptable: false,
  };
}

function formatVary(current: string | null): string | null {
  const trimmed = current?.trim();
  if (!trimmed) return "Accept-Encoding";
  if (VARY_SKIP_RE.test(trimmed)) return null;
  return `${trimmed}, Accept-Encoding`;
}

function setCompressedHeaders(
  headers: Headers,
  encoding: SupportedEncoding,
): void {
  headers.delete("content-length");
  headers.set("content-encoding", encoding);
  const finalVary = formatVary(headers.get("vary"));
  if (finalVary !== null) headers.set("vary", finalVary);
}

export function createCompressionMiddleware(options?: {
  threshold?: number;
}): MiddlewareHandler<{ Variables: AppVariables }> {
  const threshold = options?.threshold ?? 1024;

  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (method === "OPTIONS" || isExcludedPath(c.req.path)) return next();

    await next();

    const res = c.res;
    const status = res.status;
    const headers = res.headers;
    if (
      headers.has("content-encoding") ||
      headers.has("transfer-encoding") ||
      headers.has("content-range")
    )
      return;

    const cacheControl = headers.get("cache-control");
    if (cacheControl && NO_TRANSFORM_RE.test(cacheControl)) return;

    const etag = headers.get("etag");
    if (etag && !etag.startsWith("W/")) return;

    if (status === 304) {
      if (
        etag?.startsWith("W/") ||
        isCompressibleContentType(headers.get("content-type"))
      ) {
        const nextVary = formatVary(headers.get("vary"));
        if (nextVary !== null) c.header("Vary", nextVary);
      }
      return;
    }

    if (status < 200 || status === 204 || status === 205 || status === 206)
      return;

    const isHead = method === "HEAD";
    if (isHead && status !== 200) return;
    if (!isHead && !res.body) return;
    if (!isCompressibleContentType(headers.get("content-type"))) return;

    const nextVary = formatVary(headers.get("vary"));
    if (nextVary !== null) c.header("Vary", nextVary);

    const rawContentLength = headers.get("content-length");
    const knownLength = parseContentLength(rawContentLength);
    const hasMalformedContentLength =
      rawContentLength !== null && knownLength === null;
    const { encoding, forceCompress, notAcceptable } = negotiateEncoding(
      c.req.header("accept-encoding"),
    );

    if (notAcceptable) {
      if (method !== "GET" && method !== "HEAD") return;
      void c.res.body?.cancel().catch(() => {});
      c.res = new Response(
        isHead
          ? null
          : JSON.stringify({
              error: {
                code: "not_acceptable",
                message: "No acceptable Content-Encoding available.",
              },
            }),
        {
          status: 406,
          headers: { "content-type": "application/json; charset=utf-8" },
        },
      );
      c.res.headers.delete("content-length");
      c.res.headers.delete("content-encoding");
      c.res.headers.delete("etag");
      const finalVary = formatVary(c.res.headers.get("vary"));
      if (finalVary !== null) c.res.headers.set("vary", finalVary);
      return;
    }

    if (isHead) {
      if (!encoding) return;
      if (!forceCompress && (knownLength === null || knownLength < threshold))
        return;
      void c.res.body?.cancel().catch(() => {});
      c.res = new Response(null, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers: c.res.headers,
      });
      setCompressedHeaders(c.res.headers, encoding);
      return;
    }

    if (knownLength !== null && knownLength < threshold && !forceCompress)
      return;
    if (!encoding) return;

    const body = c.res.body;
    if (!body) return;

    let sourceStream: ReadableStream<Uint8Array>;
    if (knownLength !== null || forceCompress) {
      sourceStream = body;
    } else {
      const reader = body.getReader();
      const signal = c.req.raw.signal;
      const onAbort = () => {
        void reader.cancel(signal.reason).catch(() => {});
      };
      const chunks: Uint8Array[] = [];
      let total = 0;
      let done = false;
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        while (total < threshold) {
          const result = await reader.read();
          if (result.done) {
            done = true;
            break;
          }
          if (result.value.byteLength > 0) {
            chunks.push(result.value);
            total += result.value.byteLength;
          }
        }
      } catch (error) {
        await reader.cancel(error).catch(() => {});
        reader.releaseLock();
        throw error;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (done && signal.aborted) {
        reader.releaseLock();
        return;
      }
      if (done && total < threshold) {
        reader.releaseLock();
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        c.res = new Response(merged, {
          status: c.res.status,
          statusText: c.res.statusText,
          headers: c.res.headers,
        });
        if (hasMalformedContentLength) c.res.headers.delete("content-length");
        return;
      }
      let index = 0;
      sourceStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = chunks[index];
          if (chunk !== undefined) {
            index += 1;
            controller.enqueue(chunk);
            return;
          }
          const nextChunk = await reader.read();
          if (nextChunk.done) {
            controller.close();
            return;
          }
          controller.enqueue(nextChunk.value);
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });
    }

    const compressed = sourceStream.pipeThrough(
      new CompressionStream(encoding),
    );
    c.res = new Response(compressed, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers: c.res.headers,
    });
    setCompressedHeaders(c.res.headers, encoding);
  };
}
