import { createServerRuntime } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const runtime = await createServerRuntime(config);

let httpServer: ReturnType<typeof Bun.serve> | null = null;

if (config.serverRole !== "worker") {
  httpServer = Bun.serve({
    ...(config.host ? { hostname: config.host } : {}),
    port: config.port,
    fetch: runtime.app.fetch,
    idleTimeout: 120,
  });
  runtime.logger.info("server_started", {
    host: httpServer.hostname,
    port: httpServer.port,
    runtime: "bun",
    role: config.serverRole,
    storageMode: "postgres",
    dataDir: config.dataDir,
    rateLimitRpm: config.rateLimitRpm,
  });
} else if (config.workerHealthPort) {
  httpServer = Bun.serve({
    ...(config.host ? { hostname: config.host } : {}),
    port: config.workerHealthPort,
    fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/health" || pathname.startsWith("/health/")) {
        return runtime.app.fetch(request);
      }
      return Response.json(
        {
          error: {
            code: "not_found",
            message: `Route not found: ${request.method} ${pathname}`,
          },
        },
        { status: 404 },
      );
    },
    idleTimeout: 30,
  });
  runtime.logger.info("worker_started", {
    role: config.serverRole,
    host: httpServer.hostname,
    healthPort: httpServer.port,
    storageMode: "postgres",
    dataDir: config.dataDir,
  });
} else {
  runtime.logger.info("worker_started", {
    role: config.serverRole,
    storageMode: "postgres",
    dataDir: config.dataDir,
  });
}

let shuttingDown = false;
let finalExitCode = 0;
let fatalEventSeq = 0;
const shutdown = async (signal: string, exitCode = 0) => {
  finalExitCode = Math.max(finalExitCode, exitCode);
  if (exitCode !== 0) {
    fatalEventSeq += 1;
  }
  if (shuttingDown) return;
  shuttingDown = true;
  runtime.logger.info("server_shutdown_started", {
    signal,
    role: config.serverRole,
  });

  const server = httpServer;
  const cleanupSteps: Array<() => unknown> = [
    ...(server ? [() => server.stop(false)] : []),
    () => runtime.close(),
  ];
  let cleanupError: unknown = null;
  let hasCleanupError = false;
  await cleanupSteps.reduce(
    (chain, step) =>
      chain
        .then(async () => {
          await step();
        })
        .catch((error: unknown) => {
          if (!hasCleanupError) {
            cleanupError = error;
            hasCleanupError = true;
          }
        }),
    Promise.resolve(),
  );

  if (hasCleanupError) {
    finalExitCode = Math.max(finalExitCode, 1);
    runtime.logger.error("server_shutdown_failed", {
      signal,
      role: config.serverRole,
      error: cleanupError,
    });
  } else if (finalExitCode === 0) {
    runtime.logger.info("server_shutdown_complete", {
      signal,
      role: config.serverRole,
    });
  }

  const flushDeadline =
    performance.now() + Math.min(config.shutdownTimeoutMs, 2_000);
  let remainingMs = Math.ceil(flushDeadline - performance.now());
  while (remainingMs > 0) {
    const seenFatalSeq = fatalEventSeq;
    await runtime.logger.flush(remainingMs);
    if (fatalEventSeq === seenFatalSeq) break;
    remainingMs = Math.ceil(flushDeadline - performance.now());
  }

  process.exit(finalExitCode);
};

process.on("SIGINT", () => {
  void shutdown("SIGINT", 0);
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM", 0);
});
process.on("unhandledRejection", (reason) => {
  runtime.logger.error("unhandled_rejection", { error: reason });
  void shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (error) => {
  runtime.logger.error("uncaught_exception", { error });
  void shutdown("uncaughtException", 1);
});
