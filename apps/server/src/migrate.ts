import { loadConfig } from "./config.js";
import { createDatabaseStore } from "./db/index.js";
import { createLogger, withSpan } from "./lib/logger.js";

const config = loadConfig();
const logger = createLogger({
  level: config.logLevel,
  format: config.logFormat,
  logFile: config.logFile,
  role: config.serverRole,
  version: "0.1.0",
});
const db = createDatabaseStore({
  ...config,
  databaseUrl: config.migrationDatabaseUrl ?? config.databaseUrl,
});

let firstError: unknown;
let hasError = false;
try {
  const result = await withSpan(
    logger,
    "db.migrate",
    { storageMode: "postgres" },
    () => db.init(),
  );
  logger.info("database_migrations_complete", {
    storageMode: "postgres",
    applied: result.applied,
    skipped: result.skipped,
  });
} catch (error) {
  firstError = error;
  hasError = true;
  logger.error("database_migrations_failed", {
    storageMode: "postgres",
    error,
  });
} finally {
  try {
    await db.close();
  } catch (error) {
    if (!hasError) {
      firstError = error;
      hasError = true;
    }
    logger.error("database_close_failed", {
      storageMode: "postgres",
      error,
    });
  } finally {
    await logger.flush(2_000);
  }
}

if (hasError) {
  throw firstError;
}
