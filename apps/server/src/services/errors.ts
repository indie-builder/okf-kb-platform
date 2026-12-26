import { ZodError } from "zod";

export type ErrorCode =
  | "bad_request"
  | "validation_error"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "payload_too_large"
  | "unprocessable_entity"
  | "rate_limited"
  | "bad_gateway"
  | "service_unavailable"
  | "gateway_timeout"
  | "internal_error";

export interface AppErrorOptions {
  details?: unknown;
  isOperational?: boolean;
  cause?: unknown;
}

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly isOperational: boolean;
  readonly details?: unknown;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    detailsOrOptions?: unknown,
  ) {
    const opts = isAppErrorOptions(detailsOrOptions)
      ? detailsOrOptions
      : { details: detailsOrOptions };
    super(
      message,
      opts.cause !== undefined ? { cause: opts.cause } : undefined,
    );
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.isOperational = opts.isOperational ?? true;
    this.details = opts.details;
  }
}

export const HttpError = AppError;
export type HttpError = AppError;

function isAppErrorOptions(value: unknown): value is AppErrorOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    "isOperational" in rec ||
    "cause" in rec ||
    ("details" in rec &&
      Object.keys(rec).every(
        (k) => k === "details" || k === "isOperational" || k === "cause",
      ))
  );
}

export function badRequest(message: string, details?: unknown): AppError {
  return new AppError(400, "bad_request", message, { details });
}

export function validationError(message: string, details?: unknown): AppError {
  return new AppError(422, "validation_error", message, { details });
}

export function unauthorized(message = "Unauthorized"): AppError {
  return new AppError(401, "unauthorized", message);
}

export function forbidden(message = "Forbidden"): AppError {
  return new AppError(403, "forbidden", message);
}

export function notFound(message: string): AppError {
  return new AppError(404, "not_found", message);
}

export function conflict(message: string, details?: unknown): AppError {
  return new AppError(409, "conflict", message, { details });
}

export function payloadTooLarge(message: string): AppError {
  return new AppError(413, "payload_too_large", message);
}

export function tooManyRequests(message: string): AppError {
  return new AppError(429, "rate_limited", message);
}

export function badGateway(message: string): AppError {
  return new AppError(502, "bad_gateway", message);
}

export function serviceUnavailable(message: string): AppError {
  return new AppError(503, "service_unavailable", message);
}

export function gatewayTimeout(message = "Request timed out."): AppError {
  return new AppError(504, "gateway_timeout", message);
}

export interface NormalizedError {
  status: number;
  code: ErrorCode;
  message: string;
  details?: unknown;
  isOperational: boolean;
}

export function normalizeError(error: unknown): NormalizedError {
  if (error instanceof AppError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
      isOperational: error.isOperational,
    };
  }

  if (error instanceof ZodError) {
    return {
      status: 400,
      code: "validation_error",
      message: "Request validation failed.",
      details: {
        issues: error.issues.map((issue) => ({
          path: issue.path.join("."),
          code: issue.code,
          message: issue.message,
        })),
      },
      isOperational: true,
    };
  }

  if (error instanceof SyntaxError) {
    return {
      status: 400,
      code: "bad_request",
      message: "Malformed JSON request body.",
      isOperational: true,
    };
  }

  const dbCode = extractDatabaseErrorCode(error);
  if (dbCode === "SQLITE_CONSTRAINT_UNIQUE" || dbCode === "23505") {
    return {
      status: 409,
      code: "conflict",
      message: "Resource already exists or violates a unique constraint.",
      isOperational: true,
    };
  }
  if (dbCode === "SQLITE_CONSTRAINT_FOREIGNKEY" || dbCode === "23503") {
    return {
      status: 400,
      code: "bad_request",
      message: "Referenced resource does not exist.",
      isOperational: true,
    };
  }

  return {
    status: 500,
    code: "internal_error",
    message: "Internal server error.",
    isOperational: false,
  };
}

function extractDatabaseErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const rec = error as Record<string, unknown>;
  if (typeof rec.code === "string") return rec.code;
  if (typeof rec.errno === "string") return rec.errno;
  if (rec.cause && typeof rec.cause === "object") {
    return extractDatabaseErrorCode(rec.cause);
  }
  return undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
