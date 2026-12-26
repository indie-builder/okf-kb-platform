import path from "node:path";
import type { ServerConfig } from "../config.js";
import { PostgresDatabaseStore } from "./postgres-store.js";
import { SqliteDatabaseStore } from "./sqlite-store.js";
import type { DatabaseStore } from "./types.js";

export type * from "./types.js";

export function createDatabaseStore(config: ServerConfig): DatabaseStore {
  if (config.storageMode === "postgres") {
    if (!config.databaseUrl) {
      throw new Error(
        "DATABASE_URL is required when STORAGE_MODE is set to postgres.",
      );
    }
    return new PostgresDatabaseStore(config.databaseUrl, config.dbPoolMax);
  }
  return new SqliteDatabaseStore(path.join(config.dataDir, "okf-kb.sqlite"));
}
