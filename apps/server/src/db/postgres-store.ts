import { randomUUID } from "node:crypto";
import type * as S from "@okf-kb/shared";
import { SQL, type TransactionSQL } from "bun";
import { BaseDatabaseStore } from "./base-store.js";
import * as M from "./mappers.js";
import type { DbRow, SqlExec, SqlParam } from "./mappers.js";
import { applyPostgresMigrations, type MigrationResult } from "./migrator.js";
import type * as T from "./types.js";

const PG_CJK_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PG_PARAM_RE =
  /'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\/|\$([a-zA-Z_][a-zA-Z0-9_]*)?\$[\s\S]*?\$\1\$|\?([|&])?/g;
const REWRITE_CACHE_MAX = 512;
const REWRITE_CACHE_MAX_LEN = 4_096;
const rewriteCache = new Map<string, string>();

type PgRaw = Pick<SQL, "unsafe">;

function rewritePgParams(sql: string): string {
  if (!sql.includes("?")) return sql;
  const cacheable = sql.length <= REWRITE_CACHE_MAX_LEN;
  if (cacheable) {
    const cached = rewriteCache.get(sql);
    if (cached !== undefined) {
      rewriteCache.delete(sql);
      rewriteCache.set(sql, cached);
      return cached;
    }
  }
  let idx = 0;
  const rewritten = sql.replace(PG_PARAM_RE, (tok) =>
    tok === "?" ? `$${++idx}` : tok,
  );
  if (cacheable) {
    if (rewriteCache.size >= REWRITE_CACHE_MAX) {
      const oldest = rewriteCache.keys().next().value;
      if (oldest !== undefined) rewriteCache.delete(oldest);
    }
    rewriteCache.set(sql, rewritten);
  }
  return rewritten;
}

const wrapPg = (exec: PgRaw): SqlExec => ({
  all: <R extends object = DbRow>(
    sql: string,
    params: readonly SqlParam[] = [],
  ) => exec.unsafe<R[]>(rewritePgParams(sql), [...params]),
  one: async <R extends object = DbRow>(
    sql: string,
    params: readonly SqlParam[] = [],
  ) => (await exec.unsafe<R[]>(rewritePgParams(sql), [...params]))[0] ?? null,
  run: async (sql: string, params: readonly SqlParam[] = []) => {
    await exec.unsafe(rewritePgParams(sql), [...params]);
  },
});

const ADVISORY_SSL_MODES = [
  "disable",
  "prefer",
  "require",
  "verify-ca",
  "verify-full",
] as const;

function createAdvisorySql(source: SQL | TransactionSQL): SQL {
  const opts = source.options as SQL.PostgresOrMySQLOptions & {
    sslMode?: number;
    query?: string;
  };
  const poolMax = typeof opts.max === "number" && opts.max > 0 ? opts.max : 10;
  const url = new URL("postgres://localhost");
  if (opts.hostname) url.hostname = opts.hostname;
  if (opts.port !== undefined) url.port = String(opts.port);
  const sslMode =
    typeof opts.sslMode === "number"
      ? ADVISORY_SSL_MODES[opts.sslMode]
      : undefined;
  if (sslMode) url.searchParams.set("sslmode", sslMode);
  const parts =
    typeof opts.query === "string" && opts.query ? opts.query.split("\0") : [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const key = parts[i];
    if (key) url.searchParams.set(key, parts[i + 1] ?? "");
  }
  const hasCustomTls =
    opts.tls !== undefined &&
    typeof opts.tls === "object" &&
    (opts.tls instanceof Blob ||
      Object.keys(opts.tls).some((k) => k !== "serverName") ||
      ("serverName" in opts.tls &&
        opts.tls.serverName !== undefined &&
        opts.tls.serverName !== opts.hostname));
  return new SQL({
    url: url.toString(),
    ...(opts.path ? { path: opts.path } : {}),
    ...(opts.username !== undefined ? { username: opts.username } : {}),
    ...(opts.password !== undefined ? { password: opts.password } : {}),
    ...(opts.database !== undefined ? { database: opts.database } : {}),
    ...(opts.channelBinding ? { channelBinding: opts.channelBinding } : {}),
    ...(hasCustomTls ? { tls: opts.tls } : sslMode ? { tls: sslMode } : {}),
    max: Math.max(2, Math.min(poolMax, 16)),
    idleTimeout: 30,
    connectionTimeout: 10,
    maxLifetime: 1800,
    connection: {
      application_name: "okf-kb-advisory",
    },
  });
}

export class PostgresDatabaseStore extends BaseDatabaseStore {
  private readonly rootExec: SqlExec;
  private readonly advisorySql: SQL;
  private readonly ownsAdvisorySql: boolean;
  private readonly advisoryQueues = new Map<string, Promise<unknown>>();
  private readonly tryAdvisoryKeys = new Set<string>();
  private hasPgSearch = false;

  constructor(
    private readonly sqlClient: SQL | TransactionSQL,
    advisorySql?: SQL,
  ) {
    super();
    this.rootExec = wrapPg(sqlClient);
    this.ownsAdvisorySql = advisorySql === undefined;
    this.advisorySql = advisorySql ?? createAdvisorySql(sqlClient);
  }

  protected queryAll<R extends object = DbRow>(
    sql: string,
    params: readonly SqlParam[] = [],
  ) {
    return this.rootExec.all<R>(sql, params);
  }

  protected queryOne<R extends object = DbRow>(
    sql: string,
    params: readonly SqlParam[] = [],
  ) {
    return this.rootExec.one<R>(sql, params);
  }

  protected execSql(sql: string, params: readonly SqlParam[] = []) {
    return this.rootExec.run(sql, params);
  }

  protected inTx<R>(fn: (tx: SqlExec) => Promise<R>): Promise<R> {
    if ("savepoint" in this.sqlClient)
      return this.sqlClient.savepoint((tx) => fn(wrapPg(tx)));
    return this.sqlClient.begin((tx) => fn(wrapPg(tx)));
  }

  async init(
    seed?: (db: T.DatabaseStore) => Promise<void>,
  ): Promise<MigrationResult> {
    const migrationResult = await applyPostgresMigrations(this.sqlClient);
    if (seed) {
      await this.sqlClient.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(7061502)`;
        await seed(new PostgresDatabaseStore(tx, this.advisorySql));
      });
    }
    const idx = await this.sqlClient.unsafe<Array<{ exists: boolean }>>(
      "SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'wiki_sections' AND indexname = 'idx_wiki_sections_bm25') AS exists",
    );
    this.hasPgSearch = Boolean(idx[0]?.exists);
    return migrationResult;
  }

  async close(): Promise<void> {
    const closers = this.ownsAdvisorySql
      ? [
          this.sqlClient.close({ timeout: 5 }),
          this.advisorySql.close({ timeout: 5 }),
        ]
      : [this.sqlClient.close({ timeout: 5 })];
    const results = await Promise.allSettled(closers);
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  }

  withAdvisoryLock<R>(key: string, fn: () => Promise<R>): Promise<R> {
    const prev = this.advisoryQueues.get(key) ?? Promise.resolve();
    const run = prev.then(async () => {
      const client = await this.advisorySql.reserve();
      let locked = false;
      let unlocked = false;
      try {
        await client.unsafe(
          "SELECT pg_advisory_lock(hashtextextended($1, 0))",
          [key],
        );
        locked = true;
        return await fn();
      } finally {
        if (locked) {
          unlocked = await client
            .unsafe<Array<{ unlocked: boolean }>>(
              "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked",
              [key],
            )
            .then(
              (rows) => Boolean(rows[0]?.unlocked),
              () => false,
            );
        }
        if (unlocked) {
          await client.release().catch(() => undefined);
        } else {
          await client.close({ timeout: 0 }).catch(() => undefined);
        }
      }
    });
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.advisoryQueues.set(key, tail);
    return run.finally(() => {
      if (this.advisoryQueues.get(key) === tail) {
        this.advisoryQueues.delete(key);
      }
    });
  }

  async tryWithAdvisoryLock<R>(
    key: string,
    fn: () => Promise<R>,
  ): Promise<{ acquired: true; value: R } | { acquired: false }> {
    if (this.advisoryQueues.has(key) || this.tryAdvisoryKeys.has(key)) {
      return { acquired: false };
    }
    this.tryAdvisoryKeys.add(key);
    let client: Awaited<ReturnType<SQL["reserve"]>> | null = null;
    let locked = false;
    let canRelease = false;
    try {
      client = await this.advisorySql.reserve();
      const rows = await client.unsafe<Array<{ acquired: boolean }>>(
        "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired",
        [key],
      );
      if (!rows[0]?.acquired) {
        canRelease = true;
        return { acquired: false };
      }
      locked = true;
      const value = await fn();
      return { acquired: true, value };
    } finally {
      try {
        if (client) {
          if (locked) {
            canRelease = await client
              .unsafe<Array<{ unlocked: boolean }>>(
                "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked",
                [key],
              )
              .then(
                (rows) => Boolean(rows[0]?.unlocked),
                () => false,
              );
          }
          if (canRelease) {
            await client.release().catch(() => undefined);
          } else {
            await client.close({ timeout: 0 }).catch(() => undefined);
          }
        }
      } finally {
        this.tryAdvisoryKeys.delete(key);
      }
    }
  }

  protected async pingQuery() {
    await this.sqlClient.unsafe("SELECT 1");
  }

  private async replaceSourceChunksInTx(
    tx: SqlExec,
    kbId: string,
    sourceId: string,
    chunks: readonly T.SourceChunkRecord[],
  ) {
    await tx.run(
      "DELETE FROM source_chunks WHERE kb_id = ? AND source_id = ?",
      [kbId, sourceId],
    );
    for (let i = 0; i < chunks.length; i += 200) {
      const batch = chunks.slice(i, i + 200);
      const tuples = batch
        .map(() => "(?, ?, ?, ?, ?, ?::text::jsonb)")
        .join(", ");
      await tx.run(
        `INSERT INTO source_chunks (id, source_id, kb_id, chunk_index, content, metadata_json) VALUES ${tuples}`,
        batch.flatMap((c) => [
          c.id,
          c.sourceId,
          c.kbId,
          c.chunkIndex,
          c.content,
          JSON.stringify(c.metadata),
        ]),
      );
    }
  }

  replaceSourceChunks(
    kbId: string,
    sourceId: string,
    chunks: readonly T.SourceChunkRecord[],
  ) {
    return this.inTx((tx) =>
      this.replaceSourceChunksInTx(tx, kbId, sourceId, chunks),
    );
  }

  persistSyncedDataSourceAtomic(
    kbId: string,
    source: S.DataSource,
    chunks: readonly T.SourceChunkRecord[],
    syncState?: { connectionId: string; markNeedsCompile?: boolean },
  ) {
    return this.inTx(async (tx) => {
      await this.upsertDataSourceWith({ ...source, kbId }, tx);
      await this.replaceSourceChunksInTx(tx, kbId, source.id, chunks);
      if (syncState?.connectionId) {
        await tx.run(
          syncState.markNeedsCompile
            ? "UPDATE external_sync_connections SET needs_compile = TRUE, needs_reconcile = TRUE, updated_at = ? WHERE kb_id = ? AND id = ?"
            : "UPDATE external_sync_connections SET needs_reconcile = TRUE, updated_at = ? WHERE kb_id = ? AND id = ?",
          [new Date().toISOString(), kbId, syncState.connectionId],
        );
      }
    });
  }

  async claimNextPendingCompileJob(
    leaseSec = 900,
  ): Promise<T.ClaimedCompileJobRecord | null> {
    const claimToken = randomUUID();
    const safeLeaseSec = Math.max(60, Math.min(86_400, Math.trunc(leaseSec)));
    const now = new Date().toISOString();
    const rows = await this.sqlClient.unsafe<DbRow[]>(
      `WITH next_job AS (
         SELECT id
         FROM compile_jobs
         WHERE status = 'pending' AND attempts < max_attempts
         ORDER BY created_at ASC, id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE compile_jobs j
       SET status = 'planning',
           progress = 5,
           current_step = 'planning',
           message = 'Claimed by compile worker',
           claim_token = $1,
           locked_until = now() + ($2::integer * interval '1 second'),
           attempts = j.attempts + 1,
           started_at = COALESCE(j.started_at, $3),
           updated_at = $3
       FROM next_job
       WHERE j.id = next_job.id
       RETURNING j.*`,
      [claimToken, safeLeaseSec, now],
    );
    const updated = rows[0];
    return updated ? { job: M.mapCompileJob(updated), claimToken } : null;
  }

  private replaceSectionsInternal(
    kbId: string,
    page: string | null,
    entries: readonly T.SectionIndexEntry[],
  ) {
    return this.inTx(async (tx) => {
      const existing = await tx.all<{
        page: string;
        section: string;
        content_hash: string | null;
      }>(
        page
          ? "SELECT page, section, content_hash FROM wiki_sections WHERE kb_id = ? AND page = ?"
          : "SELECT page, section, content_hash FROM wiki_sections WHERE kb_id = ?",
        page ? [kbId, page] : [kbId],
      );
      const existingMap = new Map(
        existing.map((r) => [`${r.page}\0${r.section}`, r.content_hash]),
      );
      const nextKeys = new Set(entries.map((e) => `${e.page}\0${e.section}`));
      const toDelete = existing.filter(
        (r) => !nextKeys.has(`${r.page}\0${r.section}`),
      );
      for (let i = 0; i < toDelete.length; i += 200) {
        const batch = toDelete.slice(i, i + 200);
        const tuples = batch.map(() => "(?, ?)").join(", ");
        await tx.run(
          `DELETE FROM wiki_sections WHERE kb_id = ? AND (page, section) IN (${tuples})`,
          [kbId, ...batch.flatMap((r) => [r.page, r.section])],
        );
      }
      const toUpsert = entries.filter((e) => {
        const hash = existingMap.get(`${e.page}\0${e.section}`);
        return (
          hash === undefined ||
          hash === null ||
          e.contentHash === undefined ||
          hash !== e.contentHash
        );
      });
      const now = new Date().toISOString();
      for (let i = 0; i < toUpsert.length; i += 200) {
        const batch = toUpsert.slice(i, i + 200);
        const tuples = batch
          .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, ?, ?)")
          .join(", ");
        await tx.run(
          `INSERT INTO wiki_sections (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths, excerpt, content_hash, updated_at)
           VALUES ${tuples}
           ON CONFLICT (kb_id, page, section) DO UPDATE SET
             ref = excluded.ref, title = excluded.title, heading = excluded.heading,
             description = excluded.description, identifiers = excluded.identifiers,
             prose = excluded.prose, source_paths = excluded.source_paths,
             excerpt = excluded.excerpt, content_hash = excluded.content_hash,
             updated_at = excluded.updated_at`,
          batch.flatMap((e) => [
            e.kbId,
            e.workspaceId,
            e.page,
            e.section,
            e.ref,
            e.title,
            e.heading,
            e.description,
            e.identifiers,
            e.prose,
            JSON.stringify(e.sourcePaths),
            e.excerpt,
            e.contentHash ?? null,
            now,
          ]),
        );
      }
    });
  }

  replacePageSections(
    kbId: string,
    page: string,
    entries: readonly T.SectionIndexEntry[],
  ) {
    return this.replaceSectionsInternal(kbId, page, entries);
  }

  replaceKbSectionsBatch(
    kbId: string,
    entries: readonly T.SectionIndexEntry[],
  ) {
    return this.replaceSectionsInternal(kbId, null, entries);
  }

  deletePageSections(kbId: string, page: string) {
    return this.execSql(
      "DELETE FROM wiki_sections WHERE kb_id = ? AND page = ?",
      [kbId, page],
    );
  }

  deleteKbSections(kbId: string) {
    return this.execSql("DELETE FROM wiki_sections WHERE kb_id = ?", [kbId]);
  }

  async getSectionsByRefs(
    refs: ReadonlyArray<{ kbId: string; page: string; section: string }>,
  ) {
    if (refs.length === 0) return [];
    const results: T.IndexedSectionHit[] = [];
    for (let i = 0; i < refs.length; i += 50) {
      const batch = refs.slice(i, i + 50);
      const where = batch
        .map(() => "(kb_id = ? AND page = ? AND section = ?)")
        .join(" OR ");
      const rows = await this.queryAll(
        `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, excerpt, prose, source_paths
         FROM wiki_sections WHERE ${where}`,
        batch.flatMap((r) => [r.kbId, r.page, r.section]),
      );
      for (const r of rows) results.push(M.mapSectionHit(r, 0));
    }
    return results;
  }

  protected rawSearchSections(search: T.SectionSearchQuery, lim: number) {
    return search.mode === "exact"
      ? this.runExactSearch(search, lim)
      : this.runLexicalSearch(search, lim);
  }

  private appendScope(
    search: T.SectionSearchQuery | T.SourceChunkSearchQuery,
    params: unknown[],
    filters: string[],
    wsCol = "workspace_id",
    kbCol = "kb_id",
  ) {
    if ("includeRaw" in search) {
      filters.push("lower(page) NOT IN ('purpose.md','gemini.md')");
      if (!search.includeRaw) filters.push("page NOT ILIKE 'raw/%'");
      if (search.eligiblePages) {
        const epKbs: string[] = [];
        const epPages: string[] = [];
        for (const entry of search.eligiblePages) {
          const slash = entry.indexOf("/");
          if (slash > 0) {
            epKbs.push(entry.slice(0, slash));
            epPages.push(entry.slice(slash + 1));
          }
        }
        params.push(this.sqlClient.array(epKbs, "TEXT"));
        const kbParam = params.length;
        params.push(this.sqlClient.array(epPages, "TEXT"));
        const pageParam = params.length;
        filters.push(
          `(kb_id, page) IN (SELECT * FROM UNNEST($${kbParam}::text[], $${pageParam}::text[]))`,
        );
      }
    }
    if (search.workspaceId) {
      params.push(search.workspaceId);
      filters.push(`${wsCol} = $${params.length}`);
    }
    if (search.kbIds?.length) {
      params.push(this.sqlClient.array(search.kbIds, "TEXT"));
      filters.push(`${kbCol} = ANY($${params.length})`);
    }
  }

  async searchSourceChunks(search: T.SourceChunkSearchQuery) {
    const limit = Math.max(1, Math.min(50, search.limit));
    const hasCjk = PG_CJK_RE.test(search.query);
    if (search.mode !== "exact" && !hasCjk) {
      const params: unknown[] = [search.query];
      const filters: string[] = [];
      this.appendScope(search, params, filters, "kb.workspace_id", "sc.kb_id");
      params.push(limit);
      const scopeSql = filters.length ? `AND ${filters.join(" AND ")}` : "";
      const rows = await this.sqlClient.unsafe<DbRow[]>(
        `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id,
                ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content,
                ts_rank_cd(setweight(to_tsvector('english', ds.name), 'A') || setweight(to_tsvector('english', sc.content), 'C'), plainto_tsquery('english', $1))::double precision AS score
         FROM source_chunks sc JOIN data_sources ds ON ds.id = sc.source_id JOIN knowledge_bases kb ON kb.id = sc.kb_id
         WHERE (to_tsvector('english', ds.name) @@ plainto_tsquery('english', $1) OR to_tsvector('english', sc.content) @@ plainto_tsquery('english', $1)) ${scopeSql}
         ORDER BY score DESC, sc.chunk_index ASC LIMIT $${params.length}`,
        params,
      );
      if (rows.length > 0) return rows.map((r) => M.mapChunkHit(r, 0.001));
    }
    const needles = M.buildSearchNeedles(search.query, search.terms);
    if (needles.length === 0) return [];
    const params: unknown[] = [];
    const scoreParts: string[] = [];
    const matchParts: string[] = [];
    for (const needle of needles) {
      params.push(`%${M.escapeLike(needle)}%`);
      const p = `$${params.length}`;
      scoreParts.push(
        `(CASE WHEN ds.name ILIKE ${p} ESCAPE '\\' THEN 4 ELSE 0 END + CASE WHEN sc.content ILIKE ${p} ESCAPE '\\' THEN 1 ELSE 0 END)`,
      );
      matchParts.push(
        `(ds.name ILIKE ${p} ESCAPE '\\' OR sc.content ILIKE ${p} ESCAPE '\\')`,
      );
    }
    const filters = [`(${matchParts.join(" OR ")})`];
    this.appendScope(search, params, filters, "kb.workspace_id", "sc.kb_id");
    params.push(limit);
    return (
      await this.sqlClient.unsafe<DbRow[]>(
        `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id,
                ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content,
                (${scoreParts.join(" + ")})::double precision AS score
         FROM source_chunks sc JOIN data_sources ds ON ds.id = sc.source_id JOIN knowledge_bases kb ON kb.id = sc.kb_id
         WHERE ${filters.join(" AND ")} ORDER BY score DESC, sc.chunk_index ASC LIMIT $${params.length}`,
        params,
      )
    ).map((r) => M.mapChunkHit(r, 0.001));
  }

  private async runExactSearch(search: T.SectionSearchQuery, limit: number) {
    const needles = M.buildSearchNeedles(search.query, search.terms);
    if (needles.length === 0) return [];
    const params: unknown[] = [];
    const scoreParts: string[] = [];
    const matchParts: string[] = [];
    for (const needle of needles) {
      params.push(`%${M.escapeLike(needle)}%`);
      const p = `$${params.length}`;
      scoreParts.push(
        `(CASE WHEN title ILIKE ${p} ESCAPE '\\' THEN 3 ELSE 0 END + CASE WHEN identifiers ILIKE ${p} ESCAPE '\\' THEN 2.5 ELSE 0 END + CASE WHEN heading ILIKE ${p} ESCAPE '\\' THEN 1.5 ELSE 0 END + CASE WHEN description ILIKE ${p} ESCAPE '\\' THEN 1.5 ELSE 0 END + CASE WHEN prose ILIKE ${p} ESCAPE '\\' THEN 1 ELSE 0 END)`,
      );
      matchParts.push(
        `((title || ' ' || heading || ' ' || description || ' ' || identifiers || ' ' || prose) ILIKE ${p} ESCAPE '\\')`,
      );
    }
    const filters = [`(${matchParts.join(" OR ")})`];
    this.appendScope(search, params, filters);
    params.push(limit);
    return (
      await this.sqlClient.unsafe<DbRow[]>(
        `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
                (${scoreParts.join(" + ")})::double precision AS score
         FROM wiki_sections WHERE ${filters.join(" AND ")} ORDER BY score DESC LIMIT $${params.length}`,
        params,
      )
    ).map((r) => M.mapSectionHit(r));
  }

  private async runLexicalSearch(search: T.SectionSearchQuery, limit: number) {
    const hasCjk = PG_CJK_RE.test(search.query);
    if (this.hasPgSearch && !hasCjk) {
      const escaped = search.terms
        .map((t) => t.replaceAll('"', "").trim())
        .filter(Boolean)
        .join(" OR ");
      if (escaped) {
        const params: unknown[] = [];
        const filters: string[] = [];
        this.appendScope(search, params, filters);
        params.push(
          `title:(${escaped})^3 OR identifiers:(${escaped})^2.5 OR heading:(${escaped})^1.5 OR description:(${escaped})^1.5 OR prose:(${escaped})`,
        );
        const qParam = `$${params.length}`;
        params.push(limit);
        const scopeSql = filters.length ? `AND ${filters.join(" AND ")}` : "";
        try {
          const rows = await this.sqlClient.unsafe<DbRow[]>(
            `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt, paradedb.score(id) AS score
             FROM wiki_sections WHERE id @@@ paradedb.parse(${qParam}) ${scopeSql}
             ORDER BY score DESC LIMIT $${params.length}`,
            params,
          );
          if (rows.length > 0) return rows.map((r) => M.mapSectionHit(r));
        } catch {
          void 0;
        }
      }
    }
    if (!hasCjk) {
      const params: unknown[] = [search.query];
      const filters: string[] = [];
      this.appendScope(search, params, filters);
      params.push(limit);
      const scopeSql = filters.length ? `AND ${filters.join(" AND ")}` : "";
      const rows = await this.sqlClient.unsafe<DbRow[]>(
        `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
                4 * ts_rank_cd(
                  '{0.25, 0.375, 0.625, 0.75}'::float4[],
                  setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', identifiers), 'B') ||
                  setweight(to_tsvector('english', heading), 'C') || setweight(to_tsvector('english', description), 'C') ||
                  setweight(to_tsvector('english', prose), 'D'), plainto_tsquery('english', $1)
                ) AS score
         FROM wiki_sections
         WHERE to_tsvector('english', title || ' ' || heading || ' ' || description || ' ' || identifiers || ' ' || prose) @@ plainto_tsquery('english', $1) ${scopeSql}
         ORDER BY score DESC LIMIT $${params.length}`,
        params,
      );
      if (rows.length > 0) return rows.map((r) => M.mapSectionHit(r));
    }
    return this.runExactSearch(search, limit);
  }
}
