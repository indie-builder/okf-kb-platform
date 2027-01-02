import { readdir } from "node:fs/promises";
import path from "node:path";
import type { SQL, TransactionSQL } from "bun";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

const MIGRATION_LOCK_KEY = 7061500;
const NON_TX_HEADER = /^--\s*transaction:\s*false\b/iu;
const STATEMENT_BREAKPOINT = /^--\s*statement-breakpoint\b.*$/gmu;

function splitStatements(sqlText: string): string[] {
  return sqlText
    .split(STATEMENT_BREAKPOINT)
    .map((chunk) => chunk.trim())
    .filter((chunk) => {
      const stripped = chunk
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/--[^\n]*/gu, "")
        .trim();
      return stripped.length > 0;
    });
}

async function ensureMigrationsTable(exec: Pick<SQL, "unsafe">) {
  await exec.unsafe(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
}

async function loadMigrationFiles() {
  const dir = path.resolve(import.meta.dirname, "../../migrations/postgres");
  const files = (await readdir(dir))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  return { dir, files };
}

export async function applyPostgresMigrations(
  sqlClient: SQL | TransactionSQL,
): Promise<MigrationResult> {
  const { dir, files } = await loadMigrationFiles();
  const applied: string[] = [];
  const skipped: string[] = [];

  if ("savepoint" in sqlClient) {
    await sqlClient`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`;
    await ensureMigrationsTable(sqlClient);
    const existing = await sqlClient<
      { version: string }[]
    >`SELECT version FROM schema_migrations`;
    const versions = new Set(existing.map((row) => row.version));
    for (const file of files) {
      const version = file.slice(0, -4);
      if (versions.has(version)) {
        skipped.push(version);
        continue;
      }
      const text = await Bun.file(path.join(dir, file)).text();
      if (NON_TX_HEADER.test(text.trimStart())) {
        throw new Error(
          `Migration ${file} requires non-transactional execution and cannot run inside an existing transaction.`,
        );
      }
      await sqlClient.unsafe("SET LOCAL lock_timeout = '5s'");
      await sqlClient.unsafe(text);
      await sqlClient`INSERT INTO schema_migrations (version, applied_at) VALUES (${version}, ${new Date().toISOString()})`;
      applied.push(version);
    }
    return { applied, skipped };
  }

  const runner = await sqlClient.reserve();
  let locked = false;
  try {
    await runner.unsafe("SET statement_timeout = 0");
    await runner.unsafe("SET idle_in_transaction_session_timeout = 0");
    const deadline = Date.now() + 120_000;
    while (!locked) {
      const [row] = await runner<
        { locked: boolean }[]
      >`SELECT pg_try_advisory_lock(${MIGRATION_LOCK_KEY}) AS locked`;
      if (row?.locked) {
        locked = true;
        break;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for PostgreSQL migration lock ${MIGRATION_LOCK_KEY}`,
        );
      }
      await Bun.sleep(50);
    }
    await ensureMigrationsTable(runner);
    const existing = await runner<
      { version: string }[]
    >`SELECT version FROM schema_migrations`;
    const versions = new Set(existing.map((row) => row.version));

    for (const file of files) {
      const version = file.slice(0, -4);
      if (versions.has(version)) {
        skipped.push(version);
        continue;
      }
      const text = await Bun.file(path.join(dir, file)).text();
      if (NON_TX_HEADER.test(text.trimStart())) {
        const statements = splitStatements(text);
        await runner.unsafe("SET lock_timeout = 0");
        for (const stmt of statements) {
          await runner.unsafe(stmt);
        }
        await runner`INSERT INTO schema_migrations (version, applied_at) VALUES (${version}, ${new Date().toISOString()})`;
      } else {
        await runner.begin(async (tx) => {
          await tx.unsafe("SET LOCAL lock_timeout = '5s'");
          await tx.unsafe(text);
          await tx`INSERT INTO schema_migrations (version, applied_at) VALUES (${version}, ${new Date().toISOString()})`;
        });
      }
      applied.push(version);
    }
    return { applied, skipped };
  } finally {
    if (locked) {
      await runner
        .unsafe("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY])
        .catch(() => undefined);
    }
    await runner.close({ timeout: 0 }).catch(() => undefined);
  }
}
