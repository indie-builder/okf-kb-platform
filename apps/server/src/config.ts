import path from "node:path";
import type { LogLevel } from "./lib/logger.js";

export type StorageMode = "sqlite" | "postgres";
export type ServerRole = "all" | "api" | "worker";

export interface ServerConfig {
  port: number;
  storageMode: StorageMode;
  serverRole: ServerRole;
  logLevel: LogLevel;
  rateLimitRpm: number;
  workerPollMs: number;
  shutdownTimeoutMs: number;
  workerHealthPort?: number;
  dataDir: string;
  s3Bucket?: string;
  s3Endpoint?: string;
  s3Region?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  databaseUrl?: string;
  redisUrl?: string;
  docreaderUrl?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  embeddingModel: string;
  apiKeySecret: string;
  authRequired: boolean;
  devApiKey: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawMode = (env.STORAGE_MODE ?? "sqlite").trim().toLowerCase();
  const storageMode: StorageMode =
    rawMode === "postgres" ? "postgres" : "sqlite";

  const rawRole = (env.SERVER_ROLE ?? "all").trim().toLowerCase();
  const serverRole: ServerRole =
    rawRole === "api" || rawRole === "worker" ? rawRole : "all";

  const rawLogLevel = (env.LOG_LEVEL ?? "info").trim().toLowerCase();
  const logLevel: LogLevel =
    rawLogLevel === "debug" ||
    rawLogLevel === "info" ||
    rawLogLevel === "warn" ||
    rawLogLevel === "error"
      ? rawLogLevel
      : "info";

  const parsedPort = Number(env.PORT ?? "3100");
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
      ? parsedPort
      : 3100;

  const parsedRpm = Number(env.RATE_LIMIT_RPM ?? "300");
  const rateLimitRpm =
    Number.isFinite(parsedRpm) && parsedRpm >= 0 ? Math.floor(parsedRpm) : 300;

  const parsedPoll = Number(env.WORKER_POLL_MS ?? "1000");
  const workerPollMs =
    Number.isFinite(parsedPoll) && parsedPoll >= 100
      ? Math.floor(parsedPoll)
      : 1000;

  const parsedShutdown = Number(env.SHUTDOWN_TIMEOUT_MS ?? "10000");
  const shutdownTimeoutMs =
    Number.isFinite(parsedShutdown) && parsedShutdown >= 1000
      ? Math.floor(parsedShutdown)
      : 10000;

  const rawWorkerHealthPort = env.WORKER_HEALTH_PORT
    ? Number(env.WORKER_HEALTH_PORT)
    : undefined;
  const workerHealthPort =
    rawWorkerHealthPort !== undefined &&
    Number.isInteger(rawWorkerHealthPort) &&
    rawWorkerHealthPort > 0 &&
    rawWorkerHealthPort <= 65535
      ? rawWorkerHealthPort
      : undefined;

  return {
    port,
    storageMode,
    serverRole,
    logLevel,
    rateLimitRpm,
    workerPollMs,
    shutdownTimeoutMs,
    workerHealthPort,
    dataDir: path.resolve(env.DATA_DIR?.trim() || "./data"),
    s3Bucket: nonEmpty(env.S3_BUCKET),
    s3Endpoint: nonEmpty(env.S3_ENDPOINT),
    s3Region: nonEmpty(env.S3_REGION),
    s3AccessKeyId: nonEmpty(env.S3_ACCESS_KEY_ID),
    s3SecretAccessKey: nonEmpty(env.S3_SECRET_ACCESS_KEY),
    databaseUrl: nonEmpty(env.DATABASE_URL),
    redisUrl: nonEmpty(env.REDIS_URL),
    docreaderUrl: nonEmpty(env.DOCREADER_URL),
    anthropicApiKey: nonEmpty(env.ANTHROPIC_API_KEY),
    openaiApiKey: nonEmpty(env.OPENAI_API_KEY),
    openaiBaseUrl: nonEmpty(env.OPENAI_BASE_URL),
    embeddingModel: nonEmpty(env.EMBEDDING_MODEL) ?? "text-embedding-3-small",
    apiKeySecret: nonEmpty(env.API_KEY_SECRET) ?? "okf-kb-local-dev-secret",
    authRequired: env.AUTH_REQUIRED?.trim().toLowerCase() === "true",
    devApiKey: nonEmpty(env.DEV_API_KEY) ?? "okf_dev_local_key",
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
