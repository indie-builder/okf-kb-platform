import { loadConfig } from "./config.js";
import { createDatabaseStore } from "./db/index.js";
import { createLogger } from "./lib/logger.js";

const config = loadConfig();
const logger = createLogger(config.logLevel);
const db = createDatabaseStore(config);

try {
  const result = await db.init();
  logger.info("database_migrations_complete", {
    storageMode: config.storageMode,
    dialect: result.dialect,
    applied: result.applied,
    skipped: result.skipped,
  });
} finally {
  await db.close();
}
