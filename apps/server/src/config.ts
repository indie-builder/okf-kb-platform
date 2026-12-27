import path from "node:path";
import type { AuthRegistrationMode } from "@okf-kb/shared";
import { z } from "zod";
import type { LogFormat, LogLevel } from "./lib/logger.js";

export type StorageMode = "sqlite" | "postgres";
export type ServerRole = "all" | "api" | "worker";
export type CookieSecureMode = "auto" | "true" | "false";
export type CookieSameSiteMode = "Lax" | "Strict" | "None";
export type EmbeddingProvider = "openai-compatible" | "local-hash";

const DEFAULT_DEV_API_KEY_SECRET = "okf-kb-local-dev-secret";
const INSECURE_PLACEHOLDER_SECRETS = new Set([
  DEFAULT_DEV_API_KEY_SECRET,
  "change-me-in-production",
]);

export interface ServerConfig {
  nodeEnv: string;
  host?: string;
  port: number;
  storageMode: StorageMode;
  serverRole: ServerRole;
  logLevel: LogLevel;
  logFormat: LogFormat;
  logFile?: string;
  corsOrigins: string[];
  trustProxy: boolean;
  rateLimitRpm: number;
  maxJsonBodyBytes: number;
  maxUploadBytes: number;
  requestTimeoutMs: number;
  idempotencyTtlSec: number;
  metricsLogIntervalMs: number;
  dbPoolMax: number;
  cacheMaxEntries: number;
  cacheTtlSec: number;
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
  docreaderAuthToken?: string;
  docreaderTimeoutMs: number;
  compileJobStaleSec: number;
  metricsEnabled: boolean;
  metricsToken?: string;
  workspaceMonthlyTokenQuota: number;
  kbMaxPages: number;
  anthropicApiKey?: string;
  apiKeySecret: string;
  credentialEncryptionKey: string;
  connectorPluginModules: string[];
  authRequired: boolean;
  devApiKey: string;
  authRegistrationMode: AuthRegistrationMode;
  allowUserWorkspaceCreate: boolean;
  sessionTtlSec: number;
  cliSessionTtlSec: number;
  cookieSecure: CookieSecureMode;
  cookieSameSite: CookieSameSiteMode;
  bootstrapAdminEmail?: string;
  bootstrapAdminPassword?: string;
  embeddingProvider?: EmbeddingProvider;
  embeddingApiUrl?: string;
  embeddingApiKey?: string;
  embeddingModel?: string;
  embeddingDimensions: number;
  rerankApiUrl?: string;
  rerankApiKey?: string;
  rerankModel?: string;
  maxGitFiles: number;
}

const optionalNonEmpty = z.preprocess((value) => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}, z.string().min(1).optional());

const optionalUrl = z.preprocess((value) => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}, z.url().optional());

const booleanFlag = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === "") {
      return defaultValue;
    }
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "true" || normalized === "1") return true;
      if (normalized === "false" || normalized === "0") return false;
    }
    return value;
  }, z.boolean());

const intInRange = (defaultValue: number, min: number, max: number) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === "") {
      return defaultValue;
    }
    if (typeof value === "string" && /^-?\d+$/u.test(value.trim())) {
      return Number(value.trim());
    }
    return value;
  }, z.number().int().min(min).max(max));

const optionalIntInRange = (min: number, max: number) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === "") {
      return undefined;
    }
    if (typeof value === "string" && /^-?\d+$/u.test(value.trim())) {
      return Number(value.trim());
    }
    return value;
  }, z.number().int().min(min).max(max).optional());

const optionalPort = z.preprocess((value) => {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "string" && /^\d+$/u.test(value.trim())) {
    return Number(value.trim());
  }
  return value;
}, z.number().int().min(1).max(65535).optional());

const EnvSchema = z
  .object({
    NODE_ENV: z.string().trim().default("development"),
    HOST: optionalNonEmpty,
    PORT: intInRange(3100, 1, 65535),
    STORAGE_MODE: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim() ? v.trim().toLowerCase() : "sqlite",
      z.enum(["sqlite", "postgres"]),
    ),
    SERVER_ROLE: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim() ? v.trim().toLowerCase() : "all",
      z.enum(["all", "api", "worker"]),
    ),
    LOG_LEVEL: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim() ? v.trim().toLowerCase() : "info",
      z.enum(["debug", "info", "warn", "error"]),
    ),
    LOG_FORMAT: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim() ? v.trim().toLowerCase() : "json",
      z.enum(["json", "pretty"]),
    ),
    LOG_FILE: optionalNonEmpty,
    CORS_ORIGINS: z.preprocess(
      (v) => (typeof v === "string" && v.trim() ? v.trim() : "*"),
      z.string().min(1),
    ),
    TRUST_PROXY: booleanFlag(false),
    RATE_LIMIT_RPM: intInRange(300, 0, 1_000_000),
    MAX_JSON_BODY_BYTES: intInRange(2 * 1024 * 1024, 1024, 100 * 1024 * 1024),
    MAX_UPLOAD_BYTES: intInRange(25 * 1024 * 1024, 1024, 500 * 1024 * 1024),
    REQUEST_TIMEOUT_MS: intInRange(30_000, 0, 600_000),
    IDEMPOTENCY_TTL_SEC: intInRange(3600, 10, 86_400 * 7),
    METRICS_LOG_INTERVAL_MS: intInRange(60_000, 0, 3_600_000),
    DB_POOL_MAX: intInRange(20, 1, 200),
    CACHE_MAX_ENTRIES: intInRange(2000, 0, 100_000),
    CACHE_TTL_SEC: intInRange(300, 1, 86_400),
    WORKER_POLL_MS: intInRange(1000, 50, 60_000),
    SHUTDOWN_TIMEOUT_MS: intInRange(10_000, 500, 120_000),
    WORKER_HEALTH_PORT: optionalPort,
    DATA_DIR: z.preprocess(
      (v) => (typeof v === "string" && v.trim() ? v.trim() : "./data"),
      z.string().min(1),
    ),
    S3_BUCKET: optionalNonEmpty,
    S3_ENDPOINT: optionalUrl,
    S3_REGION: optionalNonEmpty,
    S3_ACCESS_KEY_ID: optionalNonEmpty,
    S3_SECRET_ACCESS_KEY: optionalNonEmpty,
    DATABASE_URL: optionalUrl,
    REDIS_URL: optionalUrl,
    DOCREADER_URL: optionalUrl,
    DOCREADER_AUTH_TOKEN: optionalNonEmpty,
    DOCREADER_TIMEOUT_MS: intInRange(120_000, 5_000, 600_000),
    COMPILE_JOB_STALE_SEC: intInRange(900, 60, 86_400),
    METRICS_ENABLED: booleanFlag(true),
    METRICS_TOKEN: optionalNonEmpty,
    WORKSPACE_MONTHLY_TOKEN_QUOTA: intInRange(0, 0, 1_000_000_000),
    KB_MAX_PAGES: intInRange(0, 0, 100_000),
    ANTHROPIC_API_KEY: optionalNonEmpty,
    API_KEY_SECRET: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim()
          ? v.trim()
          : DEFAULT_DEV_API_KEY_SECRET,
      z.string().min(1),
    ),
    CREDENTIAL_ENCRYPTION_KEY: optionalNonEmpty,
    CONNECTOR_PLUGIN_MODULES: optionalNonEmpty,
    AUTH_REQUIRED: booleanFlag(false),
    DEV_API_KEY: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim() ? v.trim() : "okf_dev_local_key",
      z.string().min(1),
    ),
    AUTH_REGISTRATION_MODE: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim()
          ? v.trim().toLowerCase()
          : "invite_only",
      z.enum(["invite_only", "open", "disabled"]),
    ),
    ALLOW_USER_WORKSPACE_CREATE: booleanFlag(true),
    SESSION_TTL_SEC: intInRange(604_800, 60, 31_536_000),
    CLI_SESSION_TTL_SEC: intInRange(2_592_000, 60, 31_536_000),
    COOKIE_SECURE: z.preprocess(
      (v) =>
        typeof v === "string" && v.trim() ? v.trim().toLowerCase() : "auto",
      z.enum(["auto", "true", "false"]),
    ),
    COOKIE_SAME_SITE: z.preprocess(
      (v) => {
        if (typeof v !== "string" || !v.trim()) return "Lax";
        const normalized = v.trim().toLowerCase();
        if (normalized === "lax") return "Lax";
        if (normalized === "strict") return "Strict";
        if (normalized === "none") return "None";
        return v.trim();
      },
      z.enum(["Lax", "Strict", "None"]),
    ),
    BOOTSTRAP_ADMIN_EMAIL: z.preprocess((value) => {
      if (typeof value !== "string") return undefined;
      const trimmed = value.trim().toLowerCase();
      return trimmed.length > 0 ? trimmed : undefined;
    }, z.string().email().optional()),
    BOOTSTRAP_ADMIN_PASSWORD: optionalNonEmpty,
    EMBEDDING_PROVIDER: z.preprocess(
      (value) => {
        if (typeof value !== "string") return undefined;
        const normalized = value.trim().toLowerCase();
        return normalized.length > 0 ? normalized : undefined;
      },
      z.enum(["openai-compatible", "local-hash"]).optional(),
    ),
    EMBEDDING_API_URL: optionalUrl,
    EMBEDDING_API_KEY: optionalNonEmpty,
    EMBEDDING_MODEL: optionalNonEmpty,
    EMBEDDING_DIMENSIONS: optionalIntInRange(32, 4096),
    RERANK_API_URL: optionalUrl,
    RERANK_API_KEY: optionalNonEmpty,
    RERANK_MODEL: optionalNonEmpty,
    MAX_GIT_FILES: intInRange(2000, 50, 10_000),
  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_MODE === "postgres" && !env.DATABASE_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL"],
        message: "DATABASE_URL is required when STORAGE_MODE=postgres.",
      });
    }
    if (env.S3_BUCKET && (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) {
      ctx.addIssue({
        code: "custom",
        path: ["S3_ACCESS_KEY_ID"],
        message:
          "S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when S3_BUCKET is configured.",
      });
    }
    if (
      env.NODE_ENV.toLowerCase() === "production" &&
      env.AUTH_REQUIRED &&
      INSECURE_PLACEHOLDER_SECRETS.has(env.API_KEY_SECRET)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["API_KEY_SECRET"],
        message:
          "API_KEY_SECRET must be set to a strong non-default secret when NODE_ENV=production and AUTH_REQUIRED=true.",
      });
    }
    if (
      Boolean(env.BOOTSTRAP_ADMIN_EMAIL) !==
      Boolean(env.BOOTSTRAP_ADMIN_PASSWORD)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["BOOTSTRAP_ADMIN_EMAIL"],
        message:
          "BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD must both be set together.",
      });
    }
    if (
      env.BOOTSTRAP_ADMIN_PASSWORD &&
      (env.BOOTSTRAP_ADMIN_PASSWORD.length < 10 ||
        env.BOOTSTRAP_ADMIN_PASSWORD.length > 128)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["BOOTSTRAP_ADMIN_PASSWORD"],
        message:
          "BOOTSTRAP_ADMIN_PASSWORD must be between 10 and 128 characters.",
      });
    }
    if (env.COOKIE_SAME_SITE === "None" && env.COOKIE_SECURE === "false") {
      ctx.addIssue({
        code: "custom",
        path: ["COOKIE_SAME_SITE"],
        message:
          "COOKIE_SAME_SITE=None requires COOKIE_SECURE=true or COOKIE_SECURE=auto.",
      });
    }
  });

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid server configuration: ${details}`);
  }

  const data = parsed.data;
  const corsOrigins = data.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const embeddingProvider: EmbeddingProvider | undefined =
    data.EMBEDDING_PROVIDER ??
    (data.EMBEDDING_API_URL ? "openai-compatible" : undefined);
  const embeddingModel =
    data.EMBEDDING_MODEL ??
    (embeddingProvider === "local-hash"
      ? "local-hash"
      : embeddingProvider
        ? "text-embedding-3-small"
        : undefined);
  const embeddingDimensions =
    data.EMBEDDING_DIMENSIONS ??
    (embeddingProvider === "local-hash" ? 256 : 1536);

  return {
    nodeEnv: data.NODE_ENV,
    host: data.HOST,
    port: data.PORT,
    storageMode: data.STORAGE_MODE,
    serverRole: data.SERVER_ROLE,
    logLevel: data.LOG_LEVEL,
    logFormat: data.LOG_FORMAT,
    logFile: data.LOG_FILE ? path.resolve(data.LOG_FILE) : undefined,
    corsOrigins: corsOrigins.length > 0 ? corsOrigins : ["*"],
    trustProxy: data.TRUST_PROXY,
    rateLimitRpm: data.RATE_LIMIT_RPM,
    maxJsonBodyBytes: data.MAX_JSON_BODY_BYTES,
    maxUploadBytes: data.MAX_UPLOAD_BYTES,
    requestTimeoutMs: data.REQUEST_TIMEOUT_MS,
    idempotencyTtlSec: data.IDEMPOTENCY_TTL_SEC,
    metricsLogIntervalMs: data.METRICS_LOG_INTERVAL_MS,
    dbPoolMax: data.DB_POOL_MAX,
    cacheMaxEntries: data.CACHE_MAX_ENTRIES,
    cacheTtlSec: data.CACHE_TTL_SEC,
    workerPollMs: data.WORKER_POLL_MS,
    shutdownTimeoutMs: data.SHUTDOWN_TIMEOUT_MS,
    workerHealthPort: data.WORKER_HEALTH_PORT,
    dataDir: path.resolve(data.DATA_DIR),
    s3Bucket: data.S3_BUCKET,
    s3Endpoint: data.S3_ENDPOINT,
    s3Region: data.S3_REGION,
    s3AccessKeyId: data.S3_ACCESS_KEY_ID,
    s3SecretAccessKey: data.S3_SECRET_ACCESS_KEY,
    databaseUrl: data.DATABASE_URL,
    redisUrl: data.REDIS_URL,
    docreaderUrl: data.DOCREADER_URL,
    docreaderAuthToken: data.DOCREADER_AUTH_TOKEN,
    docreaderTimeoutMs: data.DOCREADER_TIMEOUT_MS,
    compileJobStaleSec: data.COMPILE_JOB_STALE_SEC,
    metricsEnabled: data.METRICS_ENABLED,
    metricsToken: data.METRICS_TOKEN,
    workspaceMonthlyTokenQuota: data.WORKSPACE_MONTHLY_TOKEN_QUOTA,
    kbMaxPages: data.KB_MAX_PAGES,
    anthropicApiKey: data.ANTHROPIC_API_KEY,
    apiKeySecret: data.API_KEY_SECRET,
    credentialEncryptionKey:
      data.CREDENTIAL_ENCRYPTION_KEY ?? data.API_KEY_SECRET,
    connectorPluginModules: data.CONNECTOR_PLUGIN_MODULES
      ? data.CONNECTOR_PLUGIN_MODULES.split(",")
          .map((spec) => spec.trim())
          .filter(Boolean)
      : [],
    authRequired: data.AUTH_REQUIRED,
    devApiKey: data.DEV_API_KEY,
    authRegistrationMode: data.AUTH_REGISTRATION_MODE,
    allowUserWorkspaceCreate: data.ALLOW_USER_WORKSPACE_CREATE,
    sessionTtlSec: data.SESSION_TTL_SEC,
    cliSessionTtlSec: data.CLI_SESSION_TTL_SEC,
    cookieSecure: data.COOKIE_SECURE,
    cookieSameSite: data.COOKIE_SAME_SITE,
    bootstrapAdminEmail: data.BOOTSTRAP_ADMIN_EMAIL,
    bootstrapAdminPassword: data.BOOTSTRAP_ADMIN_PASSWORD,
    embeddingProvider,
    embeddingApiUrl: data.EMBEDDING_API_URL,
    embeddingApiKey: data.EMBEDDING_API_KEY,
    embeddingModel,
    embeddingDimensions,
    rerankApiUrl: data.RERANK_API_URL,
    rerankApiKey: data.RERANK_API_KEY,
    rerankModel: data.RERANK_MODEL,
    maxGitFiles: data.MAX_GIT_FILES,
  };
}
