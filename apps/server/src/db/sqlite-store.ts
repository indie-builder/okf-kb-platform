import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import type * as S from "@okf-kb/shared";
import { BaseDatabaseStore } from "./base-store.js";
import * as M from "./mappers.js";
import type { DbRow, SqlExec, SqlParam } from "./mappers.js";
import { applySqliteMigrations, type MigrationResult } from "./migrator.js";
import type * as T from "./types.js";

const CJK_RUN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/gu;
const CJK_ANY_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const FTS_TABLES = [
  "sections_fts",
  "sections_trigram_fts",
  "sections_cjk_bigram_fts",
  "wiki_sections",
] as const;

function cjkBigrams(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CJK_ANY_RE)) {
    const run = m[0];
    if (run.length === 1) out.push(run);
    else
      for (let i = 0; i < run.length - 1; i += 1) out.push(run.slice(i, i + 2));
  }
  return out;
}

const cjkBgStr = (t: string) => cjkBigrams(t).join(" ");
const hasCjk = (e: T.SectionIndexEntry) =>
  CJK_CHAR_RE.test(
    `${e.title} ${e.heading} ${e.description} ${e.identifiers} ${e.prose}`,
  );
const quoteOr = (tokens: Iterable<string>) => {
  const arr = [...tokens];
  return arr.length === 0 ? "" : arr.map((t) => `"${t}"`).join(" OR ");
};
const buildBigramQ = (q: string, terms: readonly string[]) =>
  quoteOr(
    new Set(
      [q, ...terms]
        .flatMap(cjkBigrams)
        .map((t) => t.replaceAll('"', "").trim())
        .filter(Boolean),
    ),
  );
const buildTrigramQ = (q: string, terms: readonly string[]) =>
  quoteOr(
    new Set(
      [q, ...terms]
        .flatMap((s) =>
          [...s.matchAll(CJK_RUN_RE)].map((m) =>
            m[0].replaceAll('"', "").trim(),
          ),
        )
        .filter((t) => t.length >= 3),
    ),
  );
const buildFtsQ = (terms: readonly string[]) =>
  quoteOr(terms.map((t) => t.replaceAll('"', "").trim()).filter(Boolean));

export class SqliteDatabaseStore extends BaseDatabaseStore {
  protected readonly isPg = false;
  private readonly dbPath: string;
  private raw: Database | null = null;
  private txTail: Promise<void> = Promise.resolve();
  private inTransaction = false;
  private stmtGetKb: Statement<DbRow, [string]> | null = null;
  private stmtFaqsSingle: Statement<DbRow, [string]> | null = null;
  private stmtSectionRef: Statement<DbRow, [string, string, string]> | null =
    null;
  private stmtSourcesDigest: Statement<DbRow, [string]> | null = null;
  private readonly kbSourcesDigestCache = new Map<string, string>();

  constructor(dbPath: string) {
    super();
    this.dbPath = dbPath;
  }

  private rawDb(): Database {
    if (!this.raw) throw new Error("SQLite store has not been initialized.");
    return this.raw;
  }

  private async withRaw<R>(fn: (raw: Database) => R): Promise<R> {
    while (this.inTransaction) await this.txTail;
    return fn(this.rawDb());
  }

  protected queryAll<R extends object = DbRow>(
    sql: string,
    params: readonly SqlParam[] = [],
  ) {
    return this.withRaw((r) =>
      r.query<R, SQLQueryBindings[]>(sql).all(...params),
    );
  }
  protected queryOne<R extends object = DbRow>(
    sql: string,
    params: readonly SqlParam[] = [],
  ) {
    return this.withRaw(
      (r) => r.query<R, SQLQueryBindings[]>(sql).get(...params) ?? null,
    );
  }
  protected execSql(sql: string, params: readonly SqlParam[] = []) {
    return this.withRaw((r) => {
      r.query<unknown, SQLQueryBindings[]>(sql).run(...params);
    });
  }

  protected async inTx<R>(fn: (tx: SqlExec) => Promise<R>): Promise<R> {
    const prev = this.txTail;
    let release!: () => void;
    this.txTail = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    const raw = this.rawDb();
    const tx: SqlExec = {
      all: async <X extends object = DbRow>(
        sql: string,
        p: readonly SqlParam[] = [],
      ) => raw.query<X, SQLQueryBindings[]>(sql).all(...p),
      one: async <X extends object = DbRow>(
        sql: string,
        p: readonly SqlParam[] = [],
      ) => raw.query<X, SQLQueryBindings[]>(sql).get(...p) ?? null,
      run: async (sql: string, p: readonly SqlParam[] = []) => {
        raw.query<unknown, SQLQueryBindings[]>(sql).run(...p);
      },
    };
    this.inTransaction = true;
    raw.exec("BEGIN IMMEDIATE");
    try {
      const res = await fn(tx);
      raw.exec("COMMIT");
      return res;
    } catch (e) {
      raw.exec("ROLLBACK");
      throw e;
    } finally {
      this.inTransaction = false;
      release();
    }
  }

  async init(): Promise<MigrationResult> {
    await mkdir(path.dirname(this.dbPath), { recursive: true });
    const raw = new Database(this.dbPath, { create: true });
    for (const p of [
      "journal_mode = WAL",
      "synchronous = NORMAL",
      "mmap_size = 268435456",
      "cache_size = -64000",
      "temp_store = MEMORY",
      "foreign_keys = ON",
      "busy_timeout = 5000",
    ]) {
      raw.exec(`PRAGMA ${p};`);
    }
    const res = await applySqliteMigrations(raw);
    raw.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS sections_cjk_bigram_fts USING fts5(
        kb_id UNINDEXED, workspace_id UNINDEXED, page UNINDEXED, section UNINDEXED,
        title_bg, heading_bg, description_bg, identifiers_bg, prose_bg, tokenize='unicode61'
      );
      CREATE INDEX IF NOT EXISTS idx_source_chunks_kb_source ON source_chunks(kb_id, source_id, chunk_index);
      CREATE VIRTUAL TABLE IF NOT EXISTS source_chunks_fts USING fts5(
        chunk_id UNINDEXED, kb_id UNINDEXED, source_id UNINDEXED,
        source_name, content, cjk_bigrams, tokenize='porter unicode61'
      );
    `);
    this.raw = raw;
    return res;
  }

  async close(): Promise<void> {
    for (const st of [
      this.stmtGetKb,
      this.stmtFaqsSingle,
      this.stmtSectionRef,
      this.stmtSourcesDigest,
    ]) {
      st?.finalize();
    }
    this.stmtGetKb = null;
    this.stmtFaqsSingle = null;
    this.stmtSectionRef = null;
    this.stmtSourcesDigest = null;
    this.kbSourcesDigestCache.clear();
    this.raw?.close();
    this.raw = null;
  }

  protected async pingQuery() {
    this.rawDb().query("SELECT 1 AS ok").get();
  }

  override async deleteWorkspace(id: string) {
    const ok = await super.deleteWorkspace(id);
    if (ok) this.kbSourcesDigestCache.clear();
    return ok;
  }

  override getKnowledgeBase(kbId: string) {
    return this.withRaw((raw) => {
      this.stmtGetKb ??= raw.query<DbRow, [string]>(
        "SELECT * FROM knowledge_bases WHERE id = ?",
      );
      const row = this.stmtGetKb.get(kbId);
      return row ? M.mapKnowledgeBase(row) : null;
    });
  }

  override async deleteKnowledgeBase(kbId: string) {
    await this.withRaw((raw) => {
      for (const t of [
        "sections_fts",
        "sections_trigram_fts",
        "sections_cjk_bigram_fts",
        "source_chunks_fts",
      ]) {
        raw.query(`DELETE FROM ${t} WHERE kb_id = ?`).run(kbId);
      }
    });
    const ok = await super.deleteKnowledgeBase(kbId);
    this.kbSourcesDigestCache.delete(kbId);
    return ok;
  }

  override async getKbSourcesDigest(kbId: string) {
    const cached = this.kbSourcesDigestCache.get(kbId);
    if (cached !== undefined) return cached;
    const digest = await this.withRaw((raw) => {
      this.stmtSourcesDigest ??= raw.query<DbRow, [string]>(
        "SELECT id, content_hash, updated_at FROM data_sources WHERE kb_id = ? ORDER BY id ASC",
      );
      return M.computeSourcesDigest(this.stmtSourcesDigest.all(kbId));
    });
    this.kbSourcesDigestCache.set(kbId, digest);
    return digest;
  }

  override async upsertDataSource(source: S.DataSource) {
    await super.upsertDataSource(source);
    this.kbSourcesDigestCache.delete(source.kbId);
    return source;
  }

  override async deleteDataSource(kbId: string, sourceId: string) {
    await this.withRaw((raw) => {
      raw
        .query(
          "DELETE FROM source_chunks_fts WHERE kb_id = ? AND source_id = ?",
        )
        .run(kbId, sourceId);
    });
    const ok = await super.deleteDataSource(kbId, sourceId);
    this.kbSourcesDigestCache.delete(kbId);
    return ok;
  }

  override listEnabledKbFaqsForSearch(kbIds: readonly string[]) {
    if (kbIds.length === 0) return Promise.resolve([]);
    if (kbIds.length === 1) {
      return this.withRaw((raw) => {
        this.stmtFaqsSingle ??= raw.query<DbRow, [string]>(
          "SELECT * FROM kb_faqs WHERE kb_id = ? AND enabled = 1 ORDER BY hit_count DESC, updated_at DESC",
        );
        return this.stmtFaqsSingle.all(kbIds[0]!).map(M.mapKbFaq);
      });
    }
    return super.listEnabledKbFaqsForSearch(kbIds);
  }

  replaceSourceChunks(
    kbId: string,
    srcId: string,
    chunks: readonly T.SourceChunkRecord[],
  ) {
    return this.withRaw((raw) => {
      raw.transaction(() => {
        raw
          .query(
            "DELETE FROM source_chunks_fts WHERE kb_id = ? AND source_id = ?",
          )
          .run(kbId, srcId);
        raw
          .query("DELETE FROM source_chunks WHERE kb_id = ? AND source_id = ?")
          .run(kbId, srcId);
        if (chunks.length === 0) return;
        const ins = raw.query(
          "INSERT INTO source_chunks (id, source_id, kb_id, chunk_index, content, metadata_json) VALUES (?, ?, ?, ?, ?, ?)",
        );
        const fts = raw.query(
          "INSERT INTO source_chunks_fts (chunk_id, kb_id, source_id, source_name, content, cjk_bigrams) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (const c of chunks) {
          ins.run(
            c.id,
            c.sourceId,
            c.kbId,
            c.chunkIndex,
            c.content,
            JSON.stringify(c.metadata),
          );
          const name =
            typeof c.metadata.sourceName === "string"
              ? c.metadata.sourceName
              : "";
          fts.run(
            c.id,
            c.kbId,
            c.sourceId,
            name,
            c.content,
            cjkBgStr(`${name} ${c.content}`),
          );
        }
      })();
    });
  }

  claimNextPendingCompileJob() {
    return this.inTx(async (tx) => {
      const c = await tx.one<{ id: string }>(
        "SELECT id FROM compile_jobs WHERE status = 'pending' ORDER BY created_at ASC LIMIT 1",
      );
      if (!c) return null;
      const now = new Date().toISOString();
      const row = await tx.one(
        "UPDATE compile_jobs SET status = 'planning', progress = 5, current_step = 'planning', message = 'Claimed by compile worker', started_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' RETURNING *",
        [now, now, c.id],
      );
      return row ? M.mapCompileJob(row) : null;
    });
  }

  private replaceSections(
    kbId: string,
    page: string | null,
    entries: readonly T.SectionIndexEntry[],
  ) {
    return this.withRaw((raw) => {
      const now = new Date().toISOString();
      raw.transaction(() => {
        const scope = page ? "kb_id = ? AND page = ?" : "kb_id = ?";
        const args: SQLQueryBindings[] = page ? [kbId, page] : [kbId];
        const existing = raw
          .query<
            { page: string; section: string; content_hash: string | null },
            SQLQueryBindings[]
          >(
            `SELECT page, section, content_hash FROM wiki_sections WHERE ${scope}`,
          )
          .all(...args);
        const exMap = new Map(
          existing.map((r) => [`${r.page}\0${r.section}`, r.content_hash]),
        );
        const hasBg =
          existing.length === 0 ||
          Boolean(
            raw
              .query<{ one: number }, SQLQueryBindings[]>(
                `SELECT 1 AS one FROM sections_cjk_bigram_fts WHERE ${scope} LIMIT 1`,
              )
              .get(...args),
          );
        const nextMap = new Map(
          entries.map((e) => [`${e.page}\0${e.section}`, e]),
        );
        const toDel = existing.filter((r) => {
          const n = nextMap.get(`${r.page}\0${r.section}`);
          return (
            !n ||
            r.content_hash === null ||
            n.contentHash === undefined ||
            r.content_hash !== n.contentHash ||
            (!hasBg && hasCjk(n))
          );
        });
        const toIns = entries.filter((e) => {
          const h = exMap.get(`${e.page}\0${e.section}`);
          return (
            h === undefined ||
            h === null ||
            e.contentHash === undefined ||
            h !== e.contentHash ||
            (!hasBg && hasCjk(e))
          );
        });
        if (toDel.length === 0 && toIns.length === 0) return;
        if (toDel.length > 0) {
          const stmts = FTS_TABLES.map((t) =>
            raw.query(
              `DELETE FROM ${t} WHERE kb_id = ? AND page = ? AND section = ?`,
            ),
          );
          for (const d of toDel)
            for (const st of stmts) st.run(kbId, d.page, d.section);
        }
        if (toIns.length === 0) return;
        const insFts = raw.query(
          "INSERT INTO sections_fts (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths, excerpt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const insTri = raw.query(
          "INSERT INTO sections_trigram_fts (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths, excerpt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const insBi = raw.query(
          "INSERT INTO sections_cjk_bigram_fts (kb_id, workspace_id, page, section, title_bg, heading_bg, description_bg, identifiers_bg, prose_bg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        const insWiki = raw.query(
          "INSERT INTO wiki_sections (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths_json, excerpt, content_hash, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const e of toIns) {
          const base = [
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
          ];
          insFts.run(...base);
          insTri.run(...base);
          const bgs = [
            e.title,
            e.heading,
            e.description,
            e.identifiers,
            e.prose,
          ].map(cjkBgStr);
          if (bgs.some(Boolean))
            insBi.run(e.kbId, e.workspaceId, e.page, e.section, ...bgs);
          insWiki.run(...base, e.contentHash ?? null, now);
        }
      })();
    });
  }

  replacePageSections(
    kbId: string,
    page: string,
    entries: readonly T.SectionIndexEntry[],
  ) {
    return this.replaceSections(kbId, page, entries);
  }
  replaceKbSectionsBatch(
    kbId: string,
    entries: readonly T.SectionIndexEntry[],
  ) {
    return this.replaceSections(kbId, null, entries);
  }
  deletePageSections(kbId: string, page: string) {
    return this.withRaw((raw) => {
      raw.transaction(() => {
        for (const t of FTS_TABLES)
          raw
            .query(`DELETE FROM ${t} WHERE kb_id = ? AND page = ?`)
            .run(kbId, page);
      })();
    });
  }
  deleteKbSections(kbId: string) {
    return this.withRaw((raw) => {
      raw.transaction(() => {
        for (const t of FTS_TABLES)
          raw.query(`DELETE FROM ${t} WHERE kb_id = ?`).run(kbId);
      })();
    });
  }

  getSectionsByRefs(
    refs: ReadonlyArray<{ kbId: string; page: string; section: string }>,
  ) {
    if (refs.length === 0) return Promise.resolve([]);
    return this.withRaw((raw) => {
      this.stmtSectionRef ??= raw.query<DbRow, [string, string, string]>(
        "SELECT kb_id, workspace_id, page, section, ref, title, heading, description, excerpt, prose, source_paths_json FROM wiki_sections WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const seen = new Set<string>();
      const out: T.IndexedSectionHit[] = [];
      for (const r of refs) {
        const key = `${r.kbId}\0${r.page}\0${r.section}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const row = this.stmtSectionRef.get(r.kbId, r.page, r.section);
        if (row) out.push(M.mapSectionHit(row, 0));
      }
      return out;
    });
  }

  protected rawSearchSections(search: T.SectionSearchQuery, lim: number) {
    return this.withRaw((raw) =>
      search.mode === "exact"
        ? this.runSubstringFallback(raw, search, lim)
        : this.runLexicalSearch(raw, search, lim),
    );
  }

  searchSourceChunks(search: T.SourceChunkSearchQuery) {
    return this.withRaw((raw) => {
      const limit = Math.max(1, Math.min(50, search.limit));
      const { filters, params } = this.scope(
        search,
        "kb.workspace_id",
        "sc.kb_id",
      );
      if (search.mode !== "exact") {
        const tokens = Array.from(
          new Set([
            ...search.terms.map((t) => t.replaceAll('"', "").trim()),
            ...cjkBigrams(search.query),
          ]),
        ).filter(Boolean);
        if (tokens.length > 0) {
          try {
            const rows = raw
              .query<DbRow, SQLQueryBindings[]>(
                `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id, ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content, (-bm25(source_chunks_fts, 0.0, 0.0, 0.0, 4.0, 1.0, 2.0)) AS score
                 FROM source_chunks_fts JOIN source_chunks sc ON sc.id = source_chunks_fts.chunk_id JOIN data_sources ds ON ds.id = sc.source_id JOIN knowledge_bases kb ON kb.id = sc.kb_id
                 WHERE ${["source_chunks_fts MATCH ?", ...filters].join(" AND ")} ORDER BY score DESC LIMIT ?`,
              )
              .all(quoteOr(tokens), ...params, limit);
            if (rows.length > 0)
              return rows.map((r) => M.mapChunkHit(r, 0.001));
          } catch {
            void 0;
          }
        }
      }
      const needles = M.buildSearchNeedles(search.query, search.terms, true);
      if (needles.length === 0) return [];
      const sp = needles.map(
        () =>
          "(CASE WHEN instr(lower(ds.name), ?) > 0 THEN 4 ELSE 0 END + CASE WHEN instr(lower(sc.content), ?) > 0 THEN 1 ELSE 0 END)",
      );
      const mp = needles.map(
        () =>
          "(instr(lower(ds.name), ?) > 0 OR instr(lower(sc.content), ?) > 0)",
      );
      const d = needles.flatMap((n) => [n, n]);
      return raw
        .query<DbRow, SQLQueryBindings[]>(
          `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id, ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content, (${sp.join(" + ")}) AS score
           FROM source_chunks sc JOIN data_sources ds ON ds.id = sc.source_id JOIN knowledge_bases kb ON kb.id = sc.kb_id
           WHERE ${[`(${mp.join(" OR ")})`, ...filters].join(" AND ")} ORDER BY score DESC, sc.chunk_index ASC LIMIT ?`,
        )
        .all(...d, ...d, ...params, limit)
        .map((r) => M.mapChunkHit(r, 0.001));
    });
  }

  private scope(
    q: { workspaceId?: string; kbIds?: string[] },
    wsCol = "workspace_id",
    kbCol = "kb_id",
  ) {
    const filters: string[] = [];
    const params: SQLQueryBindings[] = [];
    if (q.workspaceId) {
      filters.push(`${wsCol} = ?`);
      params.push(q.workspaceId);
    }
    if (q.kbIds?.length) {
      filters.push(`${kbCol} IN (${q.kbIds.map(() => "?").join(", ")})`);
      params.push(...q.kbIds);
    }
    return { filters, params };
  }

  private runLexicalSearch(
    raw: Database,
    s: T.SectionSearchQuery,
    lim: number,
  ): T.IndexedSectionHit[] {
    const runFts = (t: "sections_trigram_fts" | "sections_fts", mq: string) => {
      if (!mq) return null;
      const { filters, params } = this.scope(s);
      try {
        const rows = raw
          .query<DbRow, SQLQueryBindings[]>(
            `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt, bm25(${t}, 0.0, 0.0, 0.0, 0.0, 0.0, 3.0, 1.5, 1.5, 2.5, 1.0, 0.0, 0.0) AS rank
             FROM ${t} WHERE ${[`${t} MATCH ?`, ...filters].join(" AND ")} ORDER BY rank ASC LIMIT ?`,
          )
          .all(mq, ...params, lim);
        return rows.length > 0 ? rows.map((r) => M.mapSectionHit(r)) : null;
      } catch {
        return null;
      }
    };
    const mergeHits = (
      primary: T.IndexedSectionHit[],
      extra: T.IndexedSectionHit[] | null,
    ) => {
      if (!extra?.length) return primary;
      const byKey = new Map(
        primary.map((h) => [`${h.kbId}\0${h.page}\0${h.section}`, h]),
      );
      for (const h of extra) {
        const k = `${h.kbId}\0${h.page}\0${h.section}`;
        const cur = byKey.get(k);
        if (cur) byKey.set(k, { ...cur, score: cur.score + h.score });
        else byKey.set(k, h);
      }
      return [...byKey.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, lim);
    };
    const nonCjkTerms = s.terms.filter((t) => !CJK_CHAR_RE.test(t));
    const tri = runFts("sections_trigram_fts", buildTrigramQ(s.query, s.terms));
    if (tri) {
      return nonCjkTerms.length
        ? mergeHits(tri, runFts("sections_fts", buildFtsQ(nonCjkTerms)))
        : tri;
    }
    const biQ = buildBigramQ(s.query, s.terms);
    if (biQ) {
      const { filters, params } = this.scope(
        s,
        "sections_cjk_bigram_fts.workspace_id",
        "sections_cjk_bigram_fts.kb_id",
      );
      try {
        const rows = raw
          .query<DbRow, SQLQueryBindings[]>(
            `SELECT w.kb_id, w.workspace_id, w.page, w.section, w.ref, w.title, w.heading, w.description, w.prose, w.source_paths_json AS source_paths, w.excerpt, bm25(sections_cjk_bigram_fts, 0.0, 0.0, 0.0, 0.0, 3.0, 1.5, 1.5, 2.5, 1.0) AS rank
             FROM sections_cjk_bigram_fts JOIN wiki_sections w ON w.kb_id = sections_cjk_bigram_fts.kb_id AND w.page = sections_cjk_bigram_fts.page AND w.section = sections_cjk_bigram_fts.section
             WHERE ${["sections_cjk_bigram_fts MATCH ?", ...filters].join(" AND ")} ORDER BY rank ASC LIMIT ?`,
          )
          .all(biQ, ...params, lim);
        if (rows.length > 0) {
          const biHits = rows.map((r) => M.mapSectionHit(r));
          return nonCjkTerms.length
            ? mergeHits(biHits, runFts("sections_fts", buildFtsQ(nonCjkTerms)))
            : biHits;
        }
      } catch {
        void 0;
      }
    }
    return (
      runFts("sections_fts", buildFtsQ(s.terms)) ??
      this.runSubstringFallback(raw, s, lim)
    );
  }

  private runSubstringFallback(
    raw: Database,
    s: T.SectionSearchQuery,
    lim: number,
  ): T.IndexedSectionHit[] {
    const needles = M.buildSearchNeedles(s.query, s.terms, true);
    if (needles.length === 0) return [];
    const { filters, params } = this.scope(s);
    const cols: Array<[string, number]> = [
      ["title", 3],
      ["identifiers", 2.5],
      ["heading", 1.5],
      ["description", 1.5],
      ["prose", 1],
    ];
    const sp = needles.map(
      () =>
        `(${cols.map(([c, w]) => `CASE WHEN instr(lower(${c}), ?) > 0 THEN ${w} ELSE 0 END`).join(" + ")})`,
    );
    const mp = needles.map(
      () => `(${cols.map(([c]) => `instr(lower(${c}), ?) > 0`).join(" OR ")})`,
    );
    const p5 = needles.flatMap((n) => [n, n, n, n, n]);
    return raw
      .query<DbRow, SQLQueryBindings[]>(
        `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths_json, excerpt, (${sp.join(" + ")}) AS score
         FROM wiki_sections WHERE ${[`(${mp.join(" OR ")})`, ...filters].join(" AND ")} ORDER BY score DESC LIMIT ?`,
      )
      .all(...p5, ...p5, ...params, lim)
      .map((r) => M.mapSectionHit(r));
  }
}
