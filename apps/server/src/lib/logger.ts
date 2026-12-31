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

const PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};
const MAX_PENDING_FILE_LINES = 1000;
const SENSITIVE_RE =
  /authorization|cookie|password|passwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key/iu;
const PRETTY_OMIT = new Set([
  "ts",
  "service",
  "pid",
  "version",
  "level",
  "msg",
]);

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
  flush(timeoutMs?: number): Promise<void>;
}

export function redactSensitive(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (!value || typeof value !== "object") return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(value.stack ? { stack: value.stack } : {}),
    };
  }
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => redactSensitive(v, seen));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      !k.includes("/") && !k.includes(" ") && SENSITIVE_RE.test(k)
        ? "[REDACTED]"
        : redactSensitive(v, seen),
    ]),
  );
}

export function createLogger(
  levelOrOptions: LogLevel | LoggerOptions = "info",
): Logger {
  const opts: LoggerOptions =
    typeof levelOrOptions === "string"
      ? { level: levelOrOptions }
      : levelOrOptions;
  const threshold = PRIORITY[opts.level ?? "info"];
  const pretty = (opts.format ?? "json") === "pretty";
  const base: Record<string, unknown> = {
    service: opts.service ?? "okf-kb-server",
    ...(opts.role ? { role: opts.role } : {}),
    version: opts.version ?? "0.1.0",
    pid: process.pid,
  };
  const logFile = opts.logFile;
  let dirCreated = false;
  let draining = false;
  let enqueuedSeq = 0;
  let settledSeq = 0;
  let inFlightSeq: number | null = null;
  const pending: Array<{ seq: number; line: string }> = [];
  const waiters = new Set<{ target: number; resolve: () => void }>();

  const notifyWaiters = () => {
    const nextUnsettled = inFlightSeq ?? pending[0]?.seq ?? enqueuedSeq + 1;
    const nextSettled = nextUnsettled - 1;
    if (nextSettled > settledSeq) {
      settledSeq = nextSettled;
    }
    waiters.forEach((waiter) => {
      if (settledSeq >= waiter.target) {
        waiter.resolve();
      }
    });
  };

  const drain = async () => {
    if (!logFile || draining) return;
    draining = true;
    while (pending.length > 0) {
      const next = pending.shift();
      if (!next) break;
      inFlightSeq = next.seq;
      await (async () => {
        if (!dirCreated) {
          await mkdir(path.dirname(logFile), { recursive: true });
          dirCreated = true;
        }
        await appendFile(logFile, `${next.line}\n`, "utf8");
      })().catch(() => {
        dirCreated = false;
      });
      inFlightSeq = null;
      notifyWaiters();
    }
    draining = false;
  };

  const write = (
    level: LogLevel,
    msg: string,
    fields?: Record<string, unknown>,
  ) => {
    if (PRIORITY[level] < threshold) return;
    const ctx = getRequestContext();
    const trace = ctx
      ? Object.fromEntries(
          (
            [
              "requestId",
              "traceId",
              "spanId",
              "parentSpanId",
              "workspaceId",
              "actorKeyId",
            ] as const
          )
            .filter((k) => ctx[k])
            .map((k) => [k, ctx[k]]),
        )
      : {};
    const entry: Record<string, unknown> = {
      level,
      ts: new Date().toISOString(),
      msg,
      ...base,
      ...trace,
      ...(fields ? (redactSensitive(fields) as Record<string, unknown>) : {}),
    };
    const jsonLine = JSON.stringify(entry);
    if (logFile) {
      enqueuedSeq += 1;
      if (pending.length >= MAX_PENDING_FILE_LINES) {
        pending.shift();
      }
      pending.push({ seq: enqueuedSeq, line: jsonLine });
      void drain();
    }
    let out = jsonLine;
    if (pretty) {
      const rest = Object.fromEntries(
        Object.entries(entry).filter(([k]) => !PRETTY_OMIT.has(k)),
      );
      out = `${String(entry.ts)} [${level.toUpperCase()}] ${msg}${Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : ""}`;
    }
    (level === "warn" || level === "error" ? console.error : console.log)(out);
  };

  const flush = (timeoutMs?: number): Promise<void> => {
    const target = enqueuedSeq;
    if (settledSeq >= target) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter = {
        target,
        resolve: () => {
          if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
          }
          waiters.delete(waiter);
          resolve();
        },
      };
      waiters.add(waiter);
      if (
        timeoutMs !== undefined &&
        Number.isFinite(timeoutMs) &&
        timeoutMs > 0
      ) {
        timer = setTimeout(waiter.resolve, timeoutMs);
        timer.unref();
      }
    });
  };

  return {
    debug: (m, f) => write("debug", m, f),
    info: (m, f) => write("info", m, f),
    warn: (m, f) => write("warn", m, f),
    error: (m, f) => write("error", m, f),
    flush,
  };
}

export async function withSpan<T>(
  logger: Logger,
  spanName: string,
  attrs: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T> {
  const parent = getRequestContext();
  const spanId = generateSpanId();
  const ctx = parent
    ? { ...parent, parentSpanId: parent.spanId, spanId }
    : { requestId: `bg_${spanId}`, traceId: generateTraceId(), spanId };
  const start = performance.now();
  return runWithRequestContext(ctx, async () => {
    let ok = true;
    let errorCode: string | undefined;
    try {
      return await fn();
    } catch (e) {
      ok = false;
      errorCode =
        typeof e === "object" &&
        e !== null &&
        "code" in e &&
        typeof e.code === "string"
          ? e.code
          : "internal_error";
      throw e;
    } finally {
      logger[ok ? "info" : "warn"](ok ? "span_complete" : "span_failed", {
        event: "span",
        spanName,
        durationMs: Math.round((performance.now() - start) * 100) / 100,
        ok,
        ...(errorCode ? { errorCode } : {}),
        attrs,
      });
    }
  });
}
