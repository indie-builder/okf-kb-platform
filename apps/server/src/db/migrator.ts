import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Database } from "bun:sqlite";
import type { SQL } from "bun";

export interface MigrationResult {
  dialect: "sqlite" | "postgres";
  applied: string[];
  skipped: string[];
}

interface MigrationFile {
  version: string;
  sql: string;
}

export function resolveMigrationsDir(dialect: "sqlite" | "postgres"): string {
  return path.resolve(import.meta.dirname, "../../migrations", dialect);
}

async function loadMigrationFiles(
  dialect: "sqlite" | "postgres",
  customDir?: string,
): Promise<MigrationFile[]> {
  const dir = customDir ?? resolveMigrationsDir(dialect);
  const entries = await readdir(dir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));

  return Promise.all(
    sqlFiles.map(async (filename) => ({
      version: filename.replace(/\.sql$/u, ""),
      sql: await Bun.file(path.join(dir, filename)).text(),
    })),
  );
}

export async function applySqliteMigrations(
  db: Database,
  customDir?: string,
): Promise<MigrationResult> {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .query<{ version: string }, []>("SELECT version FROM schema_migrations")
    .all();
  const alreadyApplied = new Set(appliedRows.map((row) => row.version));

  const files = await loadMigrationFiles("sqlite", customDir);
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of files) {
    if (alreadyApplied.has(migration.version)) {
      skipped.push(migration.version);
      continue;
    }

    const now = new Date().toISOString();
    const run = db.transaction(() => {
      db.exec(migration.sql);
      db.query(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      ).run(migration.version, now);
    });
    run();
    applied.push(migration.version);
  }

  return { dialect: "sqlite", applied, skipped };
}

export async function applyPostgresMigrations(
  sql: SQL,
  customDir?: string,
): Promise<MigrationResult> {
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const existing = await sql.unsafe<Array<{ version: string }>>(
    "SELECT version FROM schema_migrations",
  );
  const alreadyApplied = new Set(existing.map((row) => row.version));

  const files = await loadMigrationFiles("postgres", customDir);
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of files) {
    if (alreadyApplied.has(migration.version)) {
      skipped.push(migration.version);
      continue;
    }

    const now = new Date().toISOString();
    await sql.begin(async (tx) => {
      await tx.unsafe(migration.sql);
      await tx.unsafe(
        "INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)",
        [migration.version, now],
      );
    });
    applied.push(migration.version);
  }

  return { dialect: "postgres", applied, skipped };
}
