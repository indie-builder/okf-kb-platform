import { readdir } from "node:fs/promises";
import path from "node:path";
import type { TransactionSQL } from "bun";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function applyPostgresMigrations(
  tx: TransactionSQL,
): Promise<MigrationResult> {
  const dir = path.resolve(import.meta.dirname, "../../migrations/postgres");
  const files = (await readdir(dir))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  await tx`SELECT pg_advisory_xact_lock(7061500)`;
  await tx`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`;
  const existing = await tx<
    { version: string }[]
  >`SELECT version FROM schema_migrations`;
  const versions = new Set(existing.map((row) => row.version));
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const version = file.slice(0, -4);
    if (versions.has(version)) {
      skipped.push(version);
      continue;
    }
    await tx.unsafe(await Bun.file(path.join(dir, file)).text());
    await tx`INSERT INTO schema_migrations (version, applied_at) VALUES (${version}, ${new Date().toISOString()})`;
    applied.push(version);
  }
  return { applied, skipped };
}
