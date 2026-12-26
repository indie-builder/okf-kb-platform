export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

export function createLogger(minLevel: LogLevel = "info"): Logger {
  const threshold = LEVEL_PRIORITY[minLevel];

  const write = (
    level: LogLevel,
    msg: string,
    fields?: Record<string, unknown>,
  ): void => {
    if (LEVEL_PRIORITY[level] < threshold) return;
    const line = JSON.stringify({
      level,
      ts: new Date().toISOString(),
      msg,
      ...fields,
    });
    if (level === "warn" || level === "error") {
      console.error(line);
    } else {
      console.log(line);
    }
  };

  return {
    debug: (msg, fields) => write("debug", msg, fields),
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
  };
}
