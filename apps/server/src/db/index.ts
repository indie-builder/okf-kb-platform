import { SQL } from "bun";
import type { ServerConfig } from "../config.js";
import { PostgresDatabaseStore } from "./postgres-store.js";
import type { DatabaseStore } from "./types.js";

export type * from "./types.js";

export function createDatabaseStore(config: ServerConfig): DatabaseStore {
  return new PostgresDatabaseStore(
    new SQL({ url: config.databaseUrl, max: config.dbPoolMax }),
  );
}
