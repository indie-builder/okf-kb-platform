import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { SQL } from "bun";

export interface MigrationResult {
  dialect: "sqlite" | "postgres";
  applied: string[];
  skipped: string[];
}

const CREATE_MIGRATIONS_TABLE =
  "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);";

export function resolveMigrationsDir(dialect: "sqlite" | "postgres"): string {
  return path.resolve(import.meta.dirname, "../../migrations", dialect);
}

async function runMigrations(
  dialect: "sqlite" | "postgres",
  alreadyApplied: Set<string>,
  applyOne: (version: string, sql: string, now: string) => Promise<void> | void,
  customDir?: string,
): Promise<MigrationResult> {
  const dir = customDir ?? resolveMigrationsDir(dialect);
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isFile() && e.name.endsWith(".sql"))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  const loaded = await Promise.all(
    files.map(async (f) => ({
      version: f.replace(/\.sql$/u, ""),
      sql: await Bun.file(path.join(dir, f)).text(),
    })),
  );
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const m of loaded) {
    if (alreadyApplied.has(m.version)) {
      skipped.push(m.version);
      continue;
    }
    await applyOne(m.version, m.sql, new Date().toISOString());
    applied.push(m.version);
  }
  return { dialect, applied, skipped };
}

export async function applySqliteMigrations(
  db: Database,
  customDir?: string,
): Promise<MigrationResult> {
  db.exec(CREATE_MIGRATIONS_TABLE);
  const rows = db
    .query<{ version: string }, []>("SELECT version FROM schema_migrations")
    .all();
  return runMigrations(
    "sqlite",
    new Set(rows.map((r) => r.version)),
    (version, sql, now) => {
      db.transaction(() => {
        db.exec(sql);
        db.query(
          "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        ).run(version, now);
      })();
    },
    customDir,
  );
}

export async function applyPostgresMigrations(
  sql: SQL,
  customDir?: string,
): Promise<MigrationResult> {
  await sql.unsafe(CREATE_MIGRATIONS_TABLE);
  const existing = await sql.unsafe<Array<{ version: string }>>(
    "SELECT version FROM schema_migrations",
  );
  return runMigrations(
    "postgres",
    new Set(existing.map((r) => r.version)),
    async (version, migrationSql, now) => {
      await sql.begin(async (tx) => {
        await tx.unsafe(migrationSql);
        await tx.unsafe(
          "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
          [version, now],
        );
      });
    },
    customDir,
  );
}
