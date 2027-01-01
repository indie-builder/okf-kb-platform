import type { ErrorCode, StandardErrorEnvelope } from "@okf-kb/shared";
import { ZodError } from "zod";

export type { ErrorCode, StandardErrorEnvelope };

export interface AppErrorOptions {
  details?: unknown;
  isOperational?: boolean;
  cause?: unknown;
  currentVersionHash?: string | null;
}

export interface NormalizedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  currentVersionHash?: string | null;
  isOperational: boolean;
}

const OPT_KEYS = new Set([
  "details",
  "isOperational",
  "cause",
  "currentVersionHash",
]);
const isOpts = (v: unknown): v is AppErrorOptions =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  ("isOperational" in v ||
    "cause" in v ||
    "currentVersionHash" in v ||
    ("details" in v && Object.keys(v).every((k) => OPT_KEYS.has(k))));

export class AppError extends Error {
  readonly isOperational: boolean;
  readonly details?: unknown;
  readonly currentVersionHash?: string | null;
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    msg: string,
    extra?: unknown,
  ) {
    const o = isOpts(extra) ? extra : { details: extra };
    super(msg, o.cause !== undefined ? { cause: o.cause } : undefined);
    this.name = "AppError";
    this.isOperational = o.isOperational ?? true;
    this.details = o.details;
    if (o.currentVersionHash !== undefined) {
      this.currentVersionHash = o.currentVersionHash;
    }
  }
}
export const HttpError = AppError;
export type HttpError = AppError;

const mk = (s: number, c: ErrorCode) => (m: string, d?: unknown) =>
  new AppError(s, c, m, { details: d });
const mk1 = (s: number, c: ErrorCode) => (m: string) => new AppError(s, c, m);
const mkd =
  (s: number, c: ErrorCode, def: string) =>
  (m = def) =>
    new AppError(s, c, m);
export const badRequest = mk(400, "bad_request");
export const validationError = mk(422, "validation_error");
export const conflict = mk(409, "conflict");
export const notFound = mk1(404, "not_found");
export const payloadTooLarge = mk1(413, "payload_too_large");
export const tooManyRequests = mk1(429, "rate_limited");
export const badGateway = mk1(502, "bad_gateway");
export const serviceUnavailable = mk1(503, "service_unavailable");
export const unauthorized = mkd(401, "unauthorized", "Unauthorized");
export const forbidden = mkd(403, "forbidden", "Forbidden");
export const gatewayTimeout = mkd(504, "gateway_timeout", "Request timed out.");

const norm = (
  status: number,
  code: ErrorCode,
  message: string,
  details?: unknown,
  isOperational = true,
  currentVersionHash?: string | null,
): NormalizedError => ({
  status,
  code,
  message,
  isOperational,
  ...(details !== undefined ? { details } : {}),
  ...(currentVersionHash !== undefined ? { currentVersionHash } : {}),
});

const dbErrCode = (e: unknown): string | undefined => {
  if (typeof e !== "object" || e === null) return undefined;
  const { code, errno, cause } = e as Record<string, unknown>;
  if (typeof errno === "string") return errno;
  if (typeof code === "string") return code;
  return cause && typeof cause === "object" ? dbErrCode(cause) : undefined;
};

const UNIQUE_MSG = "Resource already exists or violates a unique constraint.";
const FK_MSG = "Referenced resource does not exist.";
export function normalizeError(e: unknown): NormalizedError {
  if (e instanceof AppError)
    return norm(
      e.status,
      e.code,
      e.message,
      e.details,
      e.isOperational,
      e.currentVersionHash,
    );
  if (e instanceof ZodError) {
    const issues = e.issues.map((i) => ({
      path: i.path.join("."),
      code: i.code,
      message: i.message,
    }));
    return norm(400, "validation_error", "Request validation failed.", {
      issues,
    });
  }
  if (e instanceof SyntaxError)
    return norm(400, "bad_request", "Malformed JSON request body.");
  const c = dbErrCode(e);
  if (c === "23505") return norm(409, "conflict", UNIQUE_MSG);
  if (c === "23503") return norm(400, "bad_request", FK_MSG);
  return norm(
    500,
    "internal_error",
    "Internal server error.",
    undefined,
    false,
  );
}

export function buildStandardErrorEnvelope(
  normalized: NormalizedError,
  trace: { requestId?: string; traceId?: string } = {},
): StandardErrorEnvelope {
  return {
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(trace.requestId ? { requestId: trace.requestId } : {}),
      ...(trace.traceId ? { traceId: trace.traceId } : {}),
      ...(normalized.currentVersionHash !== undefined
        ? { currentVersionHash: normalized.currentVersionHash }
        : {}),
      ...(normalized.details !== undefined
        ? { details: normalized.details }
        : {}),
    },
  };
}

export const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);
