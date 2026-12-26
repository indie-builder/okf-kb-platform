import { createServerRuntime } from "./app.js";
import { loadConfig } from "./config.js";

const config = loadConfig();
const runtime = await createServerRuntime(config);

let httpServer: ReturnType<typeof Bun.serve> | null = null;

if (config.serverRole !== "worker") {
  httpServer = Bun.serve({
    port: config.port,
    fetch: runtime.app.fetch,
    idleTimeout: 120,
  });
  runtime.logger.info("server_started", {
    port: httpServer.port,
    runtime: "bun",
    role: config.serverRole,
    storageMode: config.storageMode,
    dataDir: config.dataDir,
    rateLimitRpm: config.rateLimitRpm,
  });
} else if (config.workerHealthPort) {
  httpServer = Bun.serve({
    port: config.workerHealthPort,
    fetch: runtime.app.fetch,
    idleTimeout: 30,
  });
  runtime.logger.info("worker_started", {
    role: config.serverRole,
    healthPort: httpServer.port,
    storageMode: config.storageMode,
    dataDir: config.dataDir,
  });
} else {
  runtime.logger.info("worker_started", {
    role: config.serverRole,
    storageMode: config.storageMode,
    dataDir: config.dataDir,
  });
}

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  runtime.logger.info("server_shutdown_started", {
    signal,
    role: config.serverRole,
  });

  if (httpServer) {
    await httpServer.stop(false);
  }
  await runtime.close();

  runtime.logger.info("server_shutdown_complete", {
    signal,
    role: config.serverRole,
  });
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
