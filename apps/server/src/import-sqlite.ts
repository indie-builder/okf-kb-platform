import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { SQL } from "bun";
import { constants, Database } from "bun:sqlite";
import { getTableColumns, getTableName } from "drizzle-orm";
import { postgresUrl } from "./config.js";
import { applyPostgresMigrations } from "./db/migrator.js";
import { postgresSchema } from "./db/schema/postgres.js";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    source: { type: "string" },
    apply: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});
if (values.help || !values.source) {
  console.log(
    "bun run db:import-sqlite --source <okf-kb.sqlite> [--apply]\nThe default checks the source only. --apply imports into an empty PostgreSQL database at DATABASE_URL.",
  );
  process.exit(values.help ? 0 : 1);
}

const file = pathToFileURL(values.source);
if (!(await Bun.file(values.source + "-wal").exists()))
  file.searchParams.set("immutable", "1");
using source = new Database(
  file.href,
  constants.SQLITE_OPEN_URI | constants.SQLITE_OPEN_READONLY,
);
source.exec("PRAGMA query_only = ON; BEGIN");
const version = source
  .query<{ version: string }, []>(
    "SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1",
  )
  .get()?.version;
if (version !== "0011_faq_usage" && version !== "0012_drop_embeddings")
  throw new Error(
    "Expected an OKF SQLite database at 0011_faq_usage or 0012_drop_embeddings.",
  );
if (source.query("PRAGMA foreign_key_check").get())
  throw new Error("Source foreign key check failed.");

const postLegacyTables = new Set<
  (typeof postgresSchema)[keyof typeof postgresSchema]
>([
  postgresSchema.kbRequests,
  postgresSchema.scenarioEvaluations,
  postgresSchema.verificationLedgers,
  postgresSchema.scenarioAudits,
  postgresSchema.benchmarkRuns,
  postgresSchema.syncProvisioningOperations,
  postgresSchema.evalSuites,
  postgresSchema.attestedComputationReceipts,
  postgresSchema.attestedComputationApprovals,
  postgresSchema.idempotencyKeys,
]);

const tables = Object.values(postgresSchema)
  .filter((table) => !postLegacyTables.has(table))
  .map((table) => {
    const name = getTableName(table);
    const legacyCols = new Set(
      source
        .query<{ name: string }, []>(`PRAGMA table_info("${name}")`)
        .all()
        .map((c) => c.name),
    );
    const columns = Object.values(getTableColumns(table))
      .filter((col) => {
        if (col.getSQLType() === "bigserial") return false;
        const src =
          col.name === "source_paths" ? "source_paths_json" : col.name;
        return legacyCols.has(src);
      })
      .map((col) => ({
        name: col.name,
        source: col.name === "source_paths" ? "source_paths_json" : col.name,
        type: col.dataType,
      }));
    const fields = columns.map((col) => `s."${col.source}"`).join(", ");
    const rows = source.query<Record<string, string | number | null>, []>(
      `SELECT ${fields} FROM "${name}" s`,
    );
    const count = source
      .query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM "${name}"`)
      .get()!.n;
    console.log(`${name}\t${count}`);
    return { name, columns, rows, count };
  });
const total = tables.reduce((n, table) => n + table.count, 0);
console.log(`${version}: ${total} rows in ${tables.length} tables.`);

if (!values.apply) {
  console.log(
    "Source checked. No writes. Use --apply with DATABASE_URL to import.",
  );
} else {
  const target = postgresUrl.safeParse(process.env.DATABASE_URL);
  if (!target.success)
    throw new Error("Set DATABASE_URL to the empty PostgreSQL database.");
  const sql = new SQL({ url: target.data, max: 1 });
  try {
    await applyPostgresMigrations(sql);
    await sql.begin(async (tx) => {
      const names = Object.values(postgresSchema).map(
        (t) => `"${getTableName(t)}"`,
      );
      await tx.unsafe(
        `LOCK TABLE ${names.join(", ")} IN SHARE ROW EXCLUSIVE MODE`,
      );
      const populated = names.map((name) => `EXISTS(SELECT 1 FROM ${name})`);
      const [check] = await tx.unsafe<{ occupied: boolean }[]>(
        `SELECT ${populated.join(" OR ")} AS occupied`,
      );
      if (check.occupied)
        throw new Error(
          "Target contains business data. Import requires an empty database.",
        );

      for (const { name, columns, rows, count } of tables) {
        const fields = columns.map((col) => `"${col.name}"`).join(", ");
        const params: (string | number | boolean | null)[] = [];
        const tuples: string[] = [];
        const flush = async () => {
          await tx.unsafe(
            `INSERT INTO "${name}" (${fields}) VALUES ${tuples.join(", ")}`,
            params,
          );
          tuples.length = params.length = 0;
        };
        for (const row of rows.iterate()) {
          const slots = columns.map((col) => {
            const value = row[col.source];
            params.push(
              col.type === "boolean" && value !== null ? value === 1 : value,
            );
            return `$${params.length}${col.type === "json" ? "::text::jsonb" : ""}`;
          });
          tuples.push(`(${slots.join(", ")})`);
          if (tuples.length === 200) await flush();
        }
        if (tuples.length) await flush();
        const [result] = await tx.unsafe<{ n: string }[]>(
          `SELECT COUNT(*) AS n FROM "${name}"`,
        );
        if (Number(result.n) !== count)
          throw new Error(`Row count mismatch in ${name}.`);
      }
    });
    console.log(
      `Imported and verified ${total} rows. Keep the original DATA_DIR and object storage.`,
    );
  } catch (error) {
    if (!(error instanceof SQL.PostgresError)) throw error;
    console.error(
      `PostgreSQL import failed (${error.errno ?? error.code}). No rows were committed.`,
    );
    process.exitCode = 1;
  } finally {
    await sql.close();
  }
}
