import { SQL } from "bun";
import type { ServerConfig } from "../config.js";
import { PostgresDatabaseStore } from "./postgres-store.js";
import type { DatabaseStore } from "./types.js";

export type * from "./types.js";

export function createDatabaseStore(config: ServerConfig): DatabaseStore {
  return new PostgresDatabaseStore(
    new SQL({
      url: config.databaseUrl,
      max: config.dbPoolMax,
      idleTimeout: 30,
      connectionTimeout: 10,
      maxLifetime: 1800,
      connection: {
        application_name: `okf-kb-${config.serverRole}`,
        statement_timeout: "30000",
        lock_timeout: "5000",
        idle_in_transaction_session_timeout: "30000",
      },
    }),
  );
}
