import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { loadConfig, type ServerConfig } from "./config.js";
import { createConnectorPluginRegistry } from "./connectors/external/index.js";
import { createDatabaseStore, type DatabaseStore } from "./db/index.js";
import { JobQueue } from "./jobs/queue.js";
import { CompileWorker } from "./jobs/worker.js";
import { TieredCache } from "./lib/cache.js";
import { createLogger, type Logger, withSpan } from "./lib/logger.js";
import { MetricsRegistry } from "./lib/metrics.js";
import { createMcpRequestHandler } from "./mcp/server.js";
import { createCompressionMiddleware } from "./middleware/compress.js";
import {
  createBodySizeLimitMiddleware,
  createRequestTimeoutMiddleware,
} from "./middleware/guards.js";
import { createIdempotencyMiddleware } from "./middleware/idempotency.js";
import { createRequestContextMiddleware } from "./middleware/request-context.js";
import {
  createRateLimitMiddleware,
  createSecurityHeadersMiddleware,
} from "./middleware/security.js";
import { buildOpenApiSpec, renderOpenApiDocsHtml } from "./openapi.js";
import {
  AUTH_PRE_DECODE_GUARDS,
  PUBLIC_AUTH_RATE_LIMITED_PATHS,
} from "./orpc/auth.js";
import {
  protectedOrpcRouter,
  publicOrpcRouter,
} from "./orpc/contract-router.js";
import { mountOrpcRouterOnHono } from "./orpc/handler.js";
import { SectionIndexer } from "./rag/indexer.js";
import type { Ctx } from "./routes/helpers.js";
import { createKbRoutes } from "./routes/kbs.js";
import { createRetrievalRoutes } from "./routes/retrieval.js";
import { createWebhookRoutes } from "./routes/sync.js";
import {
  type AppVariables,
  AuthService,
  createAuthMiddleware,
  createAuthRateLimitMiddleware,
  isLocalDevOrigin,
} from "./services/auth.js";
import { ChatService } from "./services/chat-service.js";
import { ClaimsService } from "./services/claims-service.js";
import {
  buildStandardErrorEnvelope,
  errorMessage,
  normalizeError,
} from "./services/errors.js";
import { KbService } from "./services/kb-service.js";
import {
  createObjectStore,
  type ObjectStore,
} from "./services/object-store.js";
import { StorageManager } from "./services/storage-manager.js";
import { SyncService } from "./services/sync-service.js";

export interface HealthCheckStatus {
  ok: boolean;
  configured?: boolean;
  latencyMs?: number;
  url?: string;
  detail?: string;
}

export interface ServerRuntime {
  app: Hono<{ Variables: AppVariables }>;
  config: ServerConfig;
  logger: Logger;
  metrics: MetricsRegistry;
  db: DatabaseStore;
  kbService: KbService;
  chatService: ChatService;
  syncService: SyncService;
  jobQueue: JobQueue;
  worker: CompileWorker | null;
  close(): Promise<void>;
}

export interface HttpAppAssemblyDeps {
  config: ServerConfig;
  logger: Logger;
  metrics: MetricsRegistry;
  db: DatabaseStore;
  authService: AuthService;
  objectStore: ObjectStore;
  jobQueue: Pick<JobQueue, "pingRedis" | "getRedisClient">;
  kbService: KbService;
  chatService: ChatService;
  syncService: SyncService;
}

export function assembleHttpApp(
  deps: HttpAppAssemblyDeps,
): Hono<{ Variables: AppVariables }> {
  const {
    config,
    logger,
    metrics,
    db,
    authService,
    objectStore,
    jobQueue,
    kbService,
    chatService,
    syncService,
  } = deps;

  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", createRequestContextMiddleware(logger, metrics));
  app.use("*", createSecurityHeadersMiddleware());

  const allowAllOrigins = config.corsOrigins.includes("*");
  const allowedOriginSet = new Set(config.corsOrigins);
  const isProduction = config.nodeEnv.toLowerCase() === "production";
  if (isProduction && config.authRequired && allowAllOrigins) {
    logger.warn("cors_wildcard_with_prod_auth", {
      message:
        "CORS_ORIGINS='*' with AUTH_REQUIRED=true in production disables credentialed cross-origin cookies. Configure explicit CORS_ORIGINS.",
    });
  }

  app.use(
    "*",
    cors({
      origin: allowAllOrigins
        ? isProduction
          ? "*"
          : (origin) => (origin && isLocalDevOrigin(origin) ? origin : "")
        : (origin) => (allowedOriginSet.has(origin) ? origin : ""),
      credentials: !allowAllOrigins || !isProduction,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "X-API-Key",
        "X-Metrics-Token",
        "X-OKF-KB-Id",
        "X-OKF-Workspace-Id",
        "X-OKF-MCP-Profile",
        "X-Request-Id",
        "traceparent",
        "Idempotency-Key",
        "If-Match",
        "If-None-Match",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Last-Event-ID",
      ],
      exposeHeaders: [
        "X-Request-Id",
        "traceparent",
        "X-API-Version",
        "Idempotency-Replayed",
        "ETag",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "Retry-After",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "x-vercel-ai-ui-message-stream",
      ],
    }),
  );

  app.use("*", createCompressionMiddleware());

  app.onError((error, c) => {
    const requestId = c.get("requestId");
    const traceId = c.get("traceId");
    const normalized = normalizeError(error);

    if (!normalized.isOperational || normalized.status >= 500) {
      logger.error("unhandled_error", {
        method: c.req.method,
        path: c.req.path,
        code: normalized.code,
        error,
      });
    }

    return c.json(
      buildStandardErrorEnvelope(normalized, { requestId, traceId }),
      normalized.status as ContentfulStatusCode,
    );
  });

  app.notFound((c) => {
    const requestId = c.get("requestId");
    const traceId = c.get("traceId");
    return c.json(
      {
        error: {
          code: "not_found",
          message: `Route not found: ${c.req.method} ${c.req.path}`,
          ...(requestId ? { requestId } : {}),
          ...(traceId ? { traceId } : {}),
        },
      },
      404,
    );
  });

  const healthPayload = () => ({
    status: "ok",
    runtime: "bun",
    storageMode: "postgres",
    version: "0.1.0",
  });

  app.get("/health", (c) => c.json(healthPayload()));
  app.get("/api/health", (c) => c.json(healthPayload()));

  app.get("/health/live", (c) =>
    c.json({
      status: "ok" as const,
      uptimeSeconds: Math.floor(process.uptime()),
    }),
  );

  app.get("/health/ready", async (c) => {
    const [dbPing, redisPing, docreaderCheck, objectStoreCheck] =
      await Promise.all([
        db.ping(),
        jobQueue.pingRedis(),
        checkDocreaderHealth(config.docreaderUrl),
        Promise.resolve(objectStore.healthCheck()),
      ]);

    const database: HealthCheckStatus = {
      ok: dbPing.ok,
      configured: true,
      latencyMs: dbPing.latencyMs,
      ...(dbPing.detail ? { detail: dbPing.detail } : {}),
    };
    const redis: HealthCheckStatus = {
      ok: redisPing.ok,
      configured: redisPing.configured,
      ...(redisPing.latencyMs !== undefined
        ? { latencyMs: redisPing.latencyMs }
        : {}),
      ...(redisPing.detail ? { detail: redisPing.detail } : {}),
    };

    const anyOptionalFailed =
      (redis.configured === true && !redis.ok) ||
      (docreaderCheck.configured === true && !docreaderCheck.ok) ||
      (objectStoreCheck.configured === true && !objectStoreCheck.ok);

    const status = !database.ok || anyOptionalFailed ? "degraded" : "ok";
    const httpStatus = database.ok ? 200 : 503;

    return c.json(
      {
        status,
        runtime: "bun" as const,
        role: config.serverRole,
        storageMode: "postgres",
        version: "0.1.0",
        checks: {
          database,
          redis,
          docreader: docreaderCheck,
          objectStore: objectStoreCheck,
        },
        capabilities: {
          okfVersion: "0.3",
          epistemicGraph: true,
          bm25: true,
        },
      },
      httpStatus,
    );
  });

  app.get("/openapi.json", async (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json(
      await buildOpenApiSpec(origin, { metricsEnabled: config.metricsEnabled }),
    );
  });

  app.get("/docs", (c) => c.html(renderOpenApiDocsHtml()));

  if (config.metricsEnabled) {
    app.get("/metrics", (c) => {
      if (config.metricsToken) {
        const authHeader = c.req.header("authorization") ?? "";
        const bearerMatch = /^Bearer\s+(.+)$/iu.exec(authHeader.trim());
        const presented =
          bearerMatch?.[1]?.trim() ??
          c.req.header("x-metrics-token")?.trim() ??
          "";
        if (!presented || !constantTimeEqual(presented, config.metricsToken)) {
          const requestId = c.get("requestId");
          const traceId = c.get("traceId");
          return c.json(
            {
              error: {
                code: "unauthorized",
                message: "Invalid or missing metrics token.",
                ...(requestId ? { requestId } : {}),
                ...(traceId ? { traceId } : {}),
              },
            },
            401,
          );
        }
      }
      return c.body(metrics.toPrometheusText(), 200, {
        "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
        "Cache-Control": "no-store",
      });
    });
  }

  const bodySizeMiddleware = createBodySizeLimitMiddleware({
    maxJsonBodyBytes: config.maxJsonBodyBytes,
    maxUploadBytes: config.maxUploadBytes,
  });
  const timeoutMiddleware = createRequestTimeoutMiddleware({
    timeoutMs: config.requestTimeoutMs,
  });
  const rateLimitMiddleware = createRateLimitMiddleware({
    limitRpm: config.rateLimitRpm,
    trustProxy: config.trustProxy,
    getRedis: () => jobQueue.getRedisClient(),
  });
  const authMiddleware = createAuthMiddleware(authService);
  const authRateLimitMiddleware = createAuthRateLimitMiddleware(authService);
  const publicAuthRateLimitMap = new Map(
    [...PUBLIC_AUTH_RATE_LIMITED_PATHS].map((routeKey) => [
      routeKey,
      authRateLimitMiddleware,
    ]),
  );
  const idempotencyMiddleware = createIdempotencyMiddleware({
    ttlSec: config.idempotencyTtlSec,
    getRedis: () => jobQueue.getRedisClient(),
  });
  const makeOrpcContext = (c: Ctx) => ({
    c,
    config,
    logger,
    db,
    authService,
    kbService,
    chatService,
    syncService,
  });

  const apiV1 = new Hono<{ Variables: AppVariables }>();
  apiV1.use("*", bodySizeMiddleware);
  apiV1.use("*", timeoutMiddleware);
  apiV1.use("*", rateLimitMiddleware);
  mountOrpcRouterOnHono(apiV1, publicOrpcRouter, makeOrpcContext, {
    prefix: "/api/v1",
    routeMiddleware: publicAuthRateLimitMap,
    preDecodeGuards: AUTH_PRE_DECODE_GUARDS,
  });
  apiV1.route("/", createWebhookRoutes(syncService));
  apiV1.use("*", authMiddleware);
  apiV1.use("*", idempotencyMiddleware);
  mountOrpcRouterOnHono(apiV1, protectedOrpcRouter, makeOrpcContext, {
    prefix: "/api/v1",
    preDecodeGuards: AUTH_PRE_DECODE_GUARDS,
  });
  apiV1.route("/", createKbRoutes(kbService));
  apiV1.route("/", createRetrievalRoutes(kbService, chatService));

  app.route("/api/v1", apiV1);

  const mcpHandler = createMcpRequestHandler(kbService, syncService);
  app.all(
    "/mcp",
    bodySizeMiddleware,
    rateLimitMiddleware,
    authMiddleware,
    mcpHandler,
  );

  return app;
}

export async function createServerRuntime(
  config: ServerConfig = loadConfig(),
): Promise<ServerRuntime> {
  const logger = createLogger({
    level: config.logLevel,
    format: config.logFormat,
    logFile: config.logFile,
    role: config.serverRole,
    version: "0.1.0",
  });
  const metrics = new MetricsRegistry();
  metrics.startPeriodicFlush(logger, config.metricsLogIntervalMs);

  const db = createDatabaseStore(config);
  const authService = new AuthService(db, config);
  const migrationResult = await withSpan(
    logger,
    "db.migrate",
    { storageMode: "postgres" },
    () => db.init((tx) => authService.seedDefaults(tx)),
  );
  logger.info("database_ready", {
    storageMode: "postgres",
    appliedMigrations: migrationResult.applied,
    skippedMigrations: migrationResult.skipped,
  });

  const objectStore = createObjectStore(config);
  const storageManager = new StorageManager(config.dataDir, objectStore);
  const jobQueue = new JobQueue(config.redisUrl);
  await jobQueue.init();
  if (jobQueue.isRedisConfigured()) {
    storageManager.attachRedisSync({
      get: (kbId) => jobQueue.getRedisHeadSha(kbId),
      set: (kbId, sha) => jobQueue.publishHeadSha(kbId, sha),
      del: (kbId) => jobQueue.deleteRedisHeadSha(kbId),
    });
    await jobQueue.subscribeHeadShaInvalidation((kbId, sha) => {
      storageManager.applyRemoteHeadSha(kbId, sha);
    });
  }
  authService.setRedisProvider(() => jobQueue.getRedisClient());
  const cache = new TieredCache({
    maxEntries: config.cacheMaxEntries,
    defaultTtlSec: config.cacheTtlSec,
    getRedis: () => jobQueue.getRedisClient(),
  });
  const indexer = new SectionIndexer(db, { logger });
  const claimsService = new ClaimsService(db, storageManager);

  const kbService = new KbService({
    db,
    config,
    authService,
    storageManager,
    indexer,
    claimsService,
    jobQueue,
    cache,
    logger,
    metrics,
  });

  const chatService = new ChatService({
    db,
    kbService,
    authService,
  });

  const connectorRegistry = await createConnectorPluginRegistry(
    config.connectorPluginModules,
    logger,
  );
  const syncService = new SyncService({
    db,
    config,
    registry: connectorRegistry,
    storageManager,
    claimsService,
    kbService,
    jobQueue,
    logger,
  });

  let worker: CompileWorker | null = null;
  if (config.serverRole === "all" || config.serverRole === "worker") {
    worker = new CompileWorker({
      kbService,
      syncService,
      jobQueue,
      logger,
      pollMs: config.workerPollMs,
      compileJobStaleSec: config.compileJobStaleSec,
      onRecoverStaleJobs: (staleBeforeIso) =>
        db.recoverStaleRunningJobs(
          staleBeforeIso ??
            new Date(
              Date.now() - config.compileJobStaleSec * 1000,
            ).toISOString(),
          "Recovered stale running compile job after worker interruption",
        ),
    });
    kbService.setOnLocalJobQueued(() => {
      void worker?.pollOnce();
    });
    await worker.start();
  }

  const app = assembleHttpApp({
    config,
    logger,
    metrics,
    db,
    authService,
    objectStore,
    jobQueue,
    kbService,
    chatService,
    syncService,
  });

  return {
    app,
    config,
    logger,
    metrics,
    db,
    kbService,
    chatService,
    syncService,
    jobQueue,
    worker,
    async close() {
      const activeWorker = worker;
      const steps: Array<() => unknown> = [
        ...(activeWorker
          ? [() => activeWorker.stop(config.shutdownTimeoutMs)]
          : []),
        () => jobQueue.close(config.shutdownTimeoutMs),
        () => db.close(),
        () => metrics.flushAndStop(logger),
      ];
      let firstError: unknown;
      let hasError = false;
      await steps.reduce(
        (chain, step) =>
          chain
            .then(async () => {
              await step();
            })
            .catch((error: unknown) => {
              if (!hasError) {
                firstError = error;
                hasError = true;
              }
            }),
        Promise.resolve(),
      );
      await logger.flush(Math.min(config.shutdownTimeoutMs, 2_000));
      if (hasError) {
        throw firstError;
      }
    },
  };
}

function constantTimeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return timingSafeEqual(aBuf, bBuf);
}

async function checkDocreaderHealth(
  docreaderUrl?: string,
): Promise<HealthCheckStatus> {
  if (!docreaderUrl) {
    return { ok: true, configured: false, detail: "not_configured" };
  }
  const url = `${docreaderUrl.replace(/\/+$/u, "")}/health`;
  const start = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    const latencyMs = Math.round((performance.now() - start) * 100) / 100;
    if (!response.ok) {
      return {
        ok: false,
        configured: true,
        latencyMs,
        url,
        detail: `HTTP ${response.status}`,
      };
    }
    return { ok: true, configured: true, latencyMs, url };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      latencyMs: Math.round((performance.now() - start) * 100) / 100,
      url,
      detail: errorMessage(error),
    };
  }
}
