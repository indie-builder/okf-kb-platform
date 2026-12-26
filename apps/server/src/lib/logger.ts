import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  generateSpanId,
  generateTraceId,
  getRequestContext,
  runWithRequestContext,
} from "./context.js";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFormat = "json" | "pretty";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /authorization|cookie|password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key/iu;

export interface LoggerOptions {
  level?: LogLevel;
  format?: LogFormat;
  logFile?: string;
  service?: string;
  role?: string;
  version?: string;
}

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function redactSensitive(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(value.stack ? { stack: value.stack } : {}),
    };
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      !key.includes("/") &&
      !key.includes(" ") &&
      SENSITIVE_KEY_PATTERN.test(key)
    ) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactSensitive(entry, seen);
    }
  }
  return out;
}

export function createLogger(
  levelOrOptions: LogLevel | LoggerOptions = "info",
): Logger {
  const options: LoggerOptions =
    typeof levelOrOptions === "string"
      ? { level: levelOrOptions }
      : levelOrOptions;

  const minLevel: LogLevel = options.level ?? "info";
  const format: LogFormat = options.format ?? "json";
  const threshold = LEVEL_PRIORITY[minLevel];
  const baseFields: Record<string, unknown> = {
    service: options.service ?? "okf-kb-server",
    ...(options.role ? { role: options.role } : {}),
    version: options.version ?? "0.1.0",
    pid: process.pid,
  };

  let logDirReady: Promise<void> | null = null;
  const appendLogLine = (line: string): void => {
    const filePath = options.logFile;
    if (!filePath) return;
    if (!logDirReady) {
      logDirReady = mkdir(path.dirname(filePath), { recursive: true })
        .then(() => undefined)
        .catch(() => undefined);
    }
    void logDirReady
      .then(() => appendFile(filePath, `${line}\n`, "utf8"))
      .catch(() => undefined);
  };

  const write = (
    level: LogLevel,
    msg: string,
    fields?: Record<string, unknown>,
  ): void => {
    if (LEVEL_PRIORITY[level] < threshold) return;

    const ctx = getRequestContext();
    const traceFields: Record<string, unknown> = ctx
      ? {
          requestId: ctx.requestId,
          traceId: ctx.traceId,
          spanId: ctx.spanId,
          ...(ctx.parentSpanId ? { parentSpanId: ctx.parentSpanId } : {}),
          ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
          ...(ctx.actorKeyId ? { actorKeyId: ctx.actorKeyId } : {}),
        }
      : {};

    const redactedFields = fields
      ? (redactSensitive(fields) as Record<string, unknown>)
      : {};

    const entry: Record<string, unknown> = {
      level,
      ts: new Date().toISOString(),
      msg,
      ...baseFields,
      ...traceFields,
      ...redactedFields,
    };

    const jsonLine = JSON.stringify(entry);
    appendLogLine(jsonLine);

    const output =
      format === "pretty" ? formatPrettyLog(level, msg, entry) : jsonLine;
    if (level === "warn" || level === "error") {
      console.error(output);
    } else {
      console.log(output);
    }
  };

  return {
    debug: (msg, fields) => write("debug", msg, fields),
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
  };
}

export async function withSpan<T>(
  logger: Logger,
  spanName: string,
  attrs: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const parent = getRequestContext();
  const childSpanId = generateSpanId();
  const childContext = parent
    ? {
        ...parent,
        parentSpanId: parent.spanId,
        spanId: childSpanId,
      }
    : {
        requestId: `bg_${childSpanId}`,
        traceId: generateTraceId(),
        spanId: childSpanId,
      };

  const start = performance.now();
  return runWithRequestContext(childContext, async () => {
    try {
      const result = await fn();
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      logger.info("span_complete", {
        event: "span",
        spanName,
        durationMs,
        ok: true,
        attrs,
      });
      return result;
    } catch (error) {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      const errorCode =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        typeof error.code === "string"
          ? error.code
          : "internal_error";
      logger.warn("span_failed", {
        event: "span",
        spanName,
        durationMs,
        ok: false,
        errorCode,
        attrs,
      });
      throw error;
    }
  });
}

function formatPrettyLog(
  level: LogLevel,
  msg: string,
  entry: Record<string, unknown>,
): string {
  const {
    ts,
    service: _s,
    pid: _p,
    version: _v,
    level: _l,
    msg: _m,
    ...rest
  } = entry;
  const suffix = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : "";
  return `${String(ts)} [${level.toUpperCase()}] ${msg}${suffix}`;
}
