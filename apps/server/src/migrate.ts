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
const db = createDatabaseStore(config);

try {
  const result = await withSpan(
    logger,
    "db.migrate",
    { storageMode: config.storageMode },
    () => db.init(),
  );
  logger.info("database_migrations_complete", {
    storageMode: config.storageMode,
    dialect: result.dialect,
    applied: result.applied,
    skipped: result.skipped,
  });
} finally {
  await db.close();
}
