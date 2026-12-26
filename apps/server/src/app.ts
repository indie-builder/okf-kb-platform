import { Hono } from "hono";
import { cors } from "hono/cors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { loadConfig, type ServerConfig } from "./config.js";
import { createDatabaseStore, type DatabaseStore } from "./db/index.js";
import { JobQueue } from "./jobs/queue.js";
import { CompileWorker } from "./jobs/worker.js";
import { createLogger, type Logger } from "./lib/logger.js";
import { createMcpRequestHandler } from "./mcp/server.js";
import { createRequestContextMiddleware } from "./middleware/request-context.js";
import {
  createRateLimitMiddleware,
  createSecurityHeadersMiddleware,
} from "./middleware/security.js";
import { buildOpenApiSpec, renderOpenApiDocsHtml } from "./openapi.js";
import { createEmbeddingProvider } from "./rag/embeddings.js";
import { SectionIndexer } from "./rag/indexer.js";
import { createKbRoutes } from "./routes/kbs.js";
import { createRetrievalRoutes } from "./routes/retrieval.js";
import { createWorkspaceRoutes } from "./routes/workspaces.js";
import {
  AuthService,
  createAuthMiddleware,
  type AppVariables,
} from "./services/auth.js";
import { ClaimsService } from "./services/claims-service.js";
import { errorMessage, HttpError } from "./services/errors.js";
import { KbService } from "./services/kb-service.js";
import { createObjectStore } from "./services/object-store.js";
import { StorageManager } from "./services/storage-manager.js";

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
  db: DatabaseStore;
  kbService: KbService;
  jobQueue: JobQueue;
  worker: CompileWorker | null;
  close(): Promise<void>;
}

export async function createServerRuntime(
  config: ServerConfig = loadConfig(),
): Promise<ServerRuntime> {
  const logger = createLogger(config.logLevel);
  const db = createDatabaseStore(config);
  const migrationResult = await db.init();
  logger.info("database_ready", {
    storageMode: config.storageMode,
    appliedMigrations: migrationResult.applied,
    skippedMigrations: migrationResult.skipped,
  });

  const authService = new AuthService(db, config);
  await authService.seedDefaults();

  const objectStore = createObjectStore(config);
  const storageManager = new StorageManager(config.dataDir, objectStore);
  const embeddings = createEmbeddingProvider(config);
  const indexer = new SectionIndexer(db, embeddings);
  const claimsService = new ClaimsService(db, storageManager);
  const jobQueue = new JobQueue(config.redisUrl);
  await jobQueue.init();

  const kbService = new KbService({
    db,
    config,
    authService,
    storageManager,
    indexer,
    claimsService,
    jobQueue,
  });

  let worker: CompileWorker | null = null;
  if (config.serverRole === "all" || config.serverRole === "worker") {
    worker = new CompileWorker({
      kbService,
      jobQueue,
      logger,
      pollMs: config.workerPollMs,
    });
    kbService.setOnLocalJobQueued(() => {
      void worker?.pollOnce();
    });
    await worker.start();
  }

  const app = new Hono<{ Variables: AppVariables }>();

  app.use("*", createRequestContextMiddleware(logger));
  app.use("*", createSecurityHeadersMiddleware());
  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "X-API-Key",
        "X-Request-Id",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Last-Event-ID",
      ],
      exposeHeaders: [
        "X-Request-Id",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "Retry-After",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
      ],
    }),
  );

  app.onError((error, c) => {
    const requestId = c.get("requestId");
    if (error instanceof HttpError) {
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(requestId ? { requestId } : {}),
            ...(error.details !== undefined ? { details: error.details } : {}),
          },
        },
        error.status as ContentfulStatusCode,
      );
    }
    const message = errorMessage(error);
    logger.error("unhandled_error", {
      requestId,
      method: c.req.method,
      path: c.req.path,
      error: message,
    });
    return c.json(
      {
        error: {
          code: "internal_error",
          message,
          ...(requestId ? { requestId } : {}),
        },
      },
      500,
    );
  });

  app.notFound((c) => {
    const requestId = c.get("requestId");
    return c.json(
      {
        error: {
          code: "not_found",
          message: `Route not found: ${c.req.method} ${c.req.path}`,
          ...(requestId ? { requestId } : {}),
        },
      },
      404,
    );
  });

  const healthPayload = () => ({
    status: "ok",
    runtime: "bun",
    storageMode: config.storageMode,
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
    const [dbPing, redisPing, docreaderCheck] = await Promise.all([
      db.ping(),
      jobQueue.pingRedis(),
      checkDocreaderHealth(config.docreaderUrl),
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
      (docreaderCheck.configured === true && !docreaderCheck.ok);

    const status = !database.ok || anyOptionalFailed ? "degraded" : "ok";
    const httpStatus = database.ok ? 200 : 503;

    return c.json(
      {
        status,
        runtime: "bun" as const,
        role: config.serverRole,
        storageMode: config.storageMode,
        version: "0.1.0",
        checks: {
          database,
          redis,
          docreader: docreaderCheck,
          objectStore: objectStore.healthCheck(),
        },
      },
      httpStatus,
    );
  });

  app.get("/openapi.json", (c) => {
    const origin = new URL(c.req.url).origin;
    return c.json(buildOpenApiSpec(origin));
  });

  app.get("/docs", (c) => c.html(renderOpenApiDocsHtml()));

  const rateLimitMiddleware = createRateLimitMiddleware({
    limitRpm: config.rateLimitRpm,
    getRedis: () => jobQueue.getRedisClient(),
  });
  const authMiddleware = createAuthMiddleware(authService);

  const apiV1 = new Hono<{ Variables: AppVariables }>();
  apiV1.use("*", rateLimitMiddleware);
  apiV1.use("*", authMiddleware);
  apiV1.route("/", createWorkspaceRoutes(kbService));
  apiV1.route("/", createKbRoutes(kbService));
  apiV1.route("/", createRetrievalRoutes(kbService));

  app.route("/api/v1", apiV1);

  const mcpHandler = createMcpRequestHandler(kbService);
  app.all("/mcp", rateLimitMiddleware, authMiddleware, mcpHandler);

  return {
    app,
    config,
    logger,
    db,
    kbService,
    jobQueue,
    worker,
    async close() {
      if (worker) {
        await worker.stop(config.shutdownTimeoutMs);
      }
      await jobQueue.close(config.shutdownTimeoutMs);
      await db.close();
    },
  };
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
