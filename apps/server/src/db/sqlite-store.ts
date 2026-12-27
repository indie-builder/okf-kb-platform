import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type {
  ApiKey,
  CompileJob,
  DataSource,
  KnowledgeBase,
  PageClaims,
  RbacRole,
  SyncConnectionStatus,
  SyncMode,
  SyncRunLog,
  SyncRunStatus,
  SyncTrigger,
  Workspace,
  WorkspaceMember,
} from "@okf-kb/shared";
import {
  and,
  asc,
  desc,
  eq,
  isNotNull,
  isNull,
  type SQL as DrizzleSql,
  sql,
} from "drizzle-orm";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { computePathBoost } from "../rag/indexer.js";
import { applySqliteMigrations, type MigrationResult } from "./migrator.js";
import {
  apiKeys,
  auditLogs,
  compileJobOptions,
  compileJobs,
  dataSources,
  externalSyncConnections,
  kbRuns,
  knowledgeBases,
  pageClaims,
  sourceChunks,
  sqliteSchema,
  syncRunLogs,
  wikiSections,
  workspaceMembers,
  workspaces,
} from "./schema/sqlite.js";
import type {
  AuditLogRecord,
  DatabaseStore,
  DbPingResult,
  IndexedSectionHit,
  IndexedSourceChunkHit,
  KbRunPlan,
  KbRunRecord,
  SectionIndexEntry,
  SectionSearchQuery,
  SourceChunkRecord,
  SourceChunkSearchQuery,
  SqlPaginationOptions,
  StoredApiKeyRecord,
  StoredSyncConnection,
  WorkspaceKbAggregate,
} from "./types.js";

type SqliteOrm = BunSQLiteDatabase<typeof sqliteSchema>;
type SqliteTx = Parameters<Parameters<SqliteOrm["transaction"]>[0]>[0];

interface FtsSearchRow {
  kb_id: string;
  workspace_id: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  prose: string;
  source_paths: string;
  excerpt: string;
  rank: number;
}

interface SqliteChunkSearchRow {
  chunk_id: string;
  kb_id: string;
  workspace_id: string;
  source_id: string;
  source_name: string;
  source_uri: string | null;
  chunk_index: number;
  content: string;
  score: number;
}

export class SqliteDatabaseStore implements DatabaseStore {
  private readonly dbPath: string;
  private raw: Database | null = null;
  private orm: SqliteOrm | null = null;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private rawDb(): Database {
    if (!this.raw) {
      throw new Error("SQLite store has not been initialized.");
    }
    return this.raw;
  }

  private db(): SqliteOrm {
    if (!this.orm) {
      throw new Error("SQLite store has not been initialized.");
    }
    return this.orm;
  }

  async init(): Promise<MigrationResult> {
    await mkdir(path.dirname(this.dbPath), { recursive: true });
    const raw = new Database(this.dbPath, { create: true });
    raw.exec("PRAGMA journal_mode = WAL;");
    raw.exec("PRAGMA synchronous = NORMAL;");
    raw.exec("PRAGMA mmap_size = 268435456;");
    raw.exec("PRAGMA cache_size = -64000;");
    raw.exec("PRAGMA temp_store = MEMORY;");
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec("PRAGMA busy_timeout = 5000;");

    const migrationResult = await applySqliteMigrations(raw);
    raw.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS sections_cjk_bigram_fts USING fts5(
        kb_id UNINDEXED,
        workspace_id UNINDEXED,
        page UNINDEXED,
        section UNINDEXED,
        title_bg,
        heading_bg,
        description_bg,
        identifiers_bg,
        prose_bg,
        tokenize='unicode61'
      );
      CREATE INDEX IF NOT EXISTS idx_source_chunks_kb_source
        ON source_chunks(kb_id, source_id, chunk_index);
      CREATE VIRTUAL TABLE IF NOT EXISTS source_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        kb_id UNINDEXED,
        source_id UNINDEXED,
        source_name,
        content,
        cjk_bigrams,
        tokenize='porter unicode61'
      );
    `);
    this.raw = raw;
    this.orm = drizzle(raw, { schema: sqliteSchema });
    return migrationResult;
  }

  async close(): Promise<void> {
    this.raw?.close();
    this.raw = null;
    this.orm = null;
  }

  async ping(): Promise<DbPingResult> {
    const start = performance.now();
    try {
      this.rawDb().query("SELECT 1 AS ok").get();
      return {
        ok: true,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Math.round((performance.now() - start) * 100) / 100,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async listWorkspaces(): Promise<Workspace[]> {
    const rows = this.db()
      .select()
      .from(workspaces)
      .orderBy(asc(workspaces.createdAt))
      .all();
    return rows.map(mapWorkspace);
  }

  async getWorkspace(id: string): Promise<Workspace | null> {
    const row = this.db()
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, id))
      .get();
    return row ? mapWorkspace(row) : null;
  }

  async getWorkspaceBySlug(slug: string): Promise<Workspace | null> {
    const row = this.db()
      .select()
      .from(workspaces)
      .where(eq(workspaces.slug, slug))
      .get();
    return row ? mapWorkspace(row) : null;
  }

  async createWorkspace(workspace: Workspace): Promise<Workspace> {
    this.db()
      .insert(workspaces)
      .values({
        id: workspace.id,
        slug: workspace.slug,
        name: workspace.name,
        description: workspace.description ?? null,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      })
      .run();
    return workspace;
  }

  async updateWorkspace(
    id: string,
    patch: Partial<Pick<Workspace, "name" | "description" | "updatedAt">>,
  ): Promise<Workspace | null> {
    const existing = await this.getWorkspace(id);
    if (!existing) return null;
    const next: Workspace = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description }
        : {}),
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    this.db()
      .update(workspaces)
      .set({
        name: next.name,
        description: next.description ?? null,
        updatedAt: next.updatedAt,
      })
      .where(eq(workspaces.id, id))
      .run();
    return next;
  }

  async listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const rows = this.db()
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.createdAt))
      .all();
    return rows.map(mapWorkspaceMember);
  }

  async getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<WorkspaceMember | null> {
    const row = this.db()
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      )
      .get();
    return row ? mapWorkspaceMember(row) : null;
  }

  async createWorkspaceMember(
    member: WorkspaceMember,
  ): Promise<WorkspaceMember> {
    this.db()
      .insert(workspaceMembers)
      .values({
        id: member.id,
        workspaceId: member.workspaceId,
        userId: member.userId,
        email: member.email,
        name: member.name ?? null,
        role: member.role,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      })
      .run();
    return member;
  }

  async updateWorkspaceMemberRole(
    workspaceId: string,
    memberId: string,
    role: RbacRole,
    updatedAt: string,
  ): Promise<WorkspaceMember | null> {
    const existing = await this.getWorkspaceMember(workspaceId, memberId);
    if (!existing) return null;
    this.db()
      .update(workspaceMembers)
      .set({ role, updatedAt })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      )
      .run();
    return { ...existing, role, updatedAt };
  }

  async deleteWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean> {
    const deleted = this.db()
      .delete(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      )
      .returning({ id: workspaceMembers.id })
      .all();
    return deleted.length > 0;
  }

  async listApiKeys(workspaceId: string): Promise<ApiKey[]> {
    const rows = this.db()
      .select()
      .from(apiKeys)
      .where(
        and(eq(apiKeys.workspaceId, workspaceId), isNull(apiKeys.revokedAt)),
      )
      .orderBy(desc(apiKeys.createdAt))
      .all();
    return rows.map((row) => mapApiKey(row).apiKey);
  }

  async getApiKeyByHash(keyHash: string): Promise<StoredApiKeyRecord | null> {
    const row = this.db()
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .get();
    return row ? mapApiKey(row) : null;
  }

  async createApiKey(record: StoredApiKeyRecord): Promise<ApiKey> {
    const { apiKey, keyHash, isGlobalDevKey } = record;
    this.db()
      .insert(apiKeys)
      .values({
        id: apiKey.id,
        workspaceId: apiKey.workspaceId,
        name: apiKey.name,
        prefix: apiKey.prefix,
        keyHash,
        role: apiKey.role,
        scopesJson: apiKey.scopes ? JSON.stringify(apiKey.scopes) : null,
        isGlobalDevKey: isGlobalDevKey ? 1 : 0,
        lastUsedAt: apiKey.lastUsedAt ?? null,
        expiresAt: apiKey.expiresAt ?? null,
        revokedAt: apiKey.revokedAt ?? null,
        createdAt: apiKey.createdAt,
      })
      .run();
    return apiKey;
  }

  async touchApiKeyLastUsed(id: string, timestamp: string): Promise<void> {
    this.db()
      .update(apiKeys)
      .set({ lastUsedAt: timestamp })
      .where(eq(apiKeys.id, id))
      .run();
  }

  async revokeApiKey(
    workspaceId: string,
    keyId: string,
    revokedAt: string,
  ): Promise<boolean> {
    const updated = this.db()
      .update(apiKeys)
      .set({ revokedAt })
      .where(
        and(
          eq(apiKeys.workspaceId, workspaceId),
          eq(apiKeys.id, keyId),
          isNull(apiKeys.revokedAt),
        ),
      )
      .returning({ id: apiKeys.id })
      .all();
    return updated.length > 0;
  }

  async listKnowledgeBases(workspaceId?: string): Promise<KnowledgeBase[]> {
    const rows = workspaceId
      ? this.db()
          .select()
          .from(knowledgeBases)
          .where(eq(knowledgeBases.workspaceId, workspaceId))
          .orderBy(desc(knowledgeBases.createdAt))
          .all()
      : this.db()
          .select()
          .from(knowledgeBases)
          .orderBy(desc(knowledgeBases.createdAt))
          .all();
    return rows.map(mapKnowledgeBase);
  }

  async getKnowledgeBase(kbId: string): Promise<KnowledgeBase | null> {
    const row = this.db()
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.id, kbId))
      .get();
    return row ? mapKnowledgeBase(row) : null;
  }

  async createKnowledgeBase(kb: KnowledgeBase): Promise<KnowledgeBase> {
    this.db()
      .insert(knowledgeBases)
      .values({
        id: kb.id,
        workspaceId: kb.workspaceId,
        slug: kb.slug,
        name: kb.name,
        description: kb.description ?? null,
        mode: kb.mode,
        language: kb.language,
        storagePath: kb.storagePath ?? null,
        gitBranch: kb.gitBranch ?? "main",
        pageCount: kb.pageCount ?? 0,
        createdAt: kb.createdAt,
        updatedAt: kb.updatedAt,
      })
      .run();
    return kb;
  }

  async updateKnowledgeBase(
    kbId: string,
    patch: Partial<
      Pick<
        KnowledgeBase,
        "name" | "description" | "mode" | "language" | "pageCount" | "updatedAt"
      >
    >,
  ): Promise<KnowledgeBase | null> {
    const existing = await this.getKnowledgeBase(kbId);
    if (!existing) return null;
    const next: KnowledgeBase = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description }
        : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.language !== undefined ? { language: patch.language } : {}),
      ...(patch.pageCount !== undefined ? { pageCount: patch.pageCount } : {}),
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    this.db()
      .update(knowledgeBases)
      .set({
        name: next.name,
        description: next.description ?? null,
        mode: next.mode,
        language: next.language,
        pageCount: next.pageCount ?? 0,
        updatedAt: next.updatedAt,
      })
      .where(eq(knowledgeBases.id, kbId))
      .run();
    return next;
  }

  async deleteKnowledgeBase(kbId: string): Promise<boolean> {
    const raw = this.rawDb();
    raw.query("DELETE FROM sections_fts WHERE kb_id = ?").run(kbId);
    raw.query("DELETE FROM sections_trigram_fts WHERE kb_id = ?").run(kbId);
    raw.query("DELETE FROM sections_cjk_bigram_fts WHERE kb_id = ?").run(kbId);
    raw.query("DELETE FROM source_chunks_fts WHERE kb_id = ?").run(kbId);
    const deleted = this.db()
      .delete(knowledgeBases)
      .where(eq(knowledgeBases.id, kbId))
      .returning({ id: knowledgeBases.id })
      .all();
    return deleted.length > 0;
  }

  async listDataSources(kbId: string): Promise<DataSource[]> {
    const rows = this.db()
      .select()
      .from(dataSources)
      .where(eq(dataSources.kbId, kbId))
      .orderBy(desc(dataSources.createdAt))
      .all();
    return rows.map(mapDataSource);
  }

  async listDataSourcesPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: DataSource[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [eq(dataSources.kbId, kbId)];
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      conditions.push(
        sql`instr(lower(${dataSources.name} || ' ' || ${dataSources.type} || ' ' || coalesce(${dataSources.uri}, '') || ' ' || ${dataSources.status}), ${needle}) > 0`,
      );
    }
    const whereClause = and(...conditions);
    const sortColumn =
      options.sortBy === "updatedAt"
        ? dataSources.updatedAt
        : options.sortBy === "name"
          ? dataSources.name
          : options.sortBy === "type"
            ? dataSources.type
            : dataSources.createdAt;
    const orderExpr =
      options.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);
    const countRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(dataSources)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(dataSources)
      .where(whereClause)
      .orderBy(orderExpr, desc(dataSources.id))
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map(mapDataSource),
      total: Number(countRow?.count ?? 0),
    };
  }

  async getKbSourcesDigest(kbId: string): Promise<string> {
    const rows = this.rawDb()
      .query<
        { id: string; content_hash: string | null; updated_at: string },
        [string]
      >(
        "SELECT id, content_hash, updated_at FROM data_sources WHERE kb_id = ? ORDER BY id ASC",
      )
      .all(kbId);
    if (rows.length === 0) return "empty";
    return new Bun.CryptoHasher("sha256")
      .update(
        rows
          .map((r) => `${r.id}:${r.content_hash ?? ""}:${r.updated_at}`)
          .join("|"),
      )
      .digest("hex")
      .slice(0, 16);
  }

  async getDataSource(
    kbId: string,
    sourceId: string,
  ): Promise<DataSource | null> {
    const row = this.db()
      .select()
      .from(dataSources)
      .where(and(eq(dataSources.kbId, kbId), eq(dataSources.id, sourceId)))
      .get();
    return row ? mapDataSource(row) : null;
  }

  async findDataSourceByContentHash(
    kbId: string,
    contentHash: string,
  ): Promise<DataSource | null> {
    const row = this.db()
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.kbId, kbId),
          eq(dataSources.contentHash, contentHash),
          eq(dataSources.status, "ready"),
        ),
      )
      .limit(1)
      .get();
    return row ? mapDataSource(row) : null;
  }

  async findDataSourceByExternalUri(
    kbId: string,
    externalUri: string,
  ): Promise<DataSource | null> {
    const row = this.db()
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.kbId, kbId),
          eq(dataSources.externalUri, externalUri),
        ),
      )
      .limit(1)
      .get();
    return row ? mapDataSource(row) : null;
  }

  async listDataSourcesByExternalConnection(
    kbId: string,
    connectionId: string,
  ): Promise<DataSource[]> {
    const rows = this.db()
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.kbId, kbId),
          eq(dataSources.externalConnectionId, connectionId),
        ),
      )
      .orderBy(desc(dataSources.createdAt))
      .all();
    return rows.map(mapDataSource);
  }

  async upsertDataSource(source: DataSource): Promise<DataSource> {
    const externalConnectionId =
      typeof source.metadata.externalConnectionId === "string"
        ? source.metadata.externalConnectionId
        : null;
    const externalUri =
      typeof source.metadata.externalUri === "string"
        ? source.metadata.externalUri
        : null;
    const values = {
      id: source.id,
      kbId: source.kbId,
      type: source.type,
      name: source.name,
      uri: source.uri ?? null,
      status: source.status,
      configJson: JSON.stringify(source.config),
      contentHash: source.contentHash ?? null,
      metadataJson: JSON.stringify(source.metadata),
      lastSyncedAt: source.lastSyncedAt ?? null,
      error: source.error ?? null,
      externalConnectionId,
      externalUri,
      createdAt: source.createdAt,
      updatedAt: source.updatedAt,
    };
    this.db()
      .insert(dataSources)
      .values(values)
      .onConflictDoUpdate({
        target: dataSources.id,
        set: {
          type: values.type,
          name: values.name,
          uri: values.uri,
          status: values.status,
          configJson: values.configJson,
          contentHash: values.contentHash,
          metadataJson: values.metadataJson,
          lastSyncedAt: values.lastSyncedAt,
          error: values.error,
          externalConnectionId: values.externalConnectionId,
          externalUri: values.externalUri,
          updatedAt: values.updatedAt,
        },
      })
      .run();
    return source;
  }

  async deleteDataSource(kbId: string, sourceId: string): Promise<boolean> {
    this.rawDb()
      .query("DELETE FROM source_chunks_fts WHERE kb_id = ? AND source_id = ?")
      .run(kbId, sourceId);
    const deleted = this.db()
      .delete(dataSources)
      .where(and(eq(dataSources.kbId, kbId), eq(dataSources.id, sourceId)))
      .returning({ id: dataSources.id })
      .all();
    return deleted.length > 0;
  }

  async replaceSourceChunks(
    kbId: string,
    sourceId: string,
    chunks: readonly SourceChunkRecord[],
  ): Promise<void> {
    const raw = this.rawDb();
    this.db().transaction((tx) => {
      raw
        .query(
          "DELETE FROM source_chunks_fts WHERE kb_id = ? AND source_id = ?",
        )
        .run(kbId, sourceId);
      tx.delete(sourceChunks)
        .where(
          and(eq(sourceChunks.kbId, kbId), eq(sourceChunks.sourceId, sourceId)),
        )
        .run();
      if (chunks.length > 0) {
        tx.insert(sourceChunks)
          .values(
            chunks.map((chunk) => ({
              id: chunk.id,
              sourceId: chunk.sourceId,
              kbId: chunk.kbId,
              chunkIndex: chunk.chunkIndex,
              content: chunk.content,
              metadataJson: JSON.stringify(chunk.metadata),
            })),
          )
          .run();
        const insertChunkFts = raw.query(
          `INSERT INTO source_chunks_fts (chunk_id, kb_id, source_id, source_name, content, cjk_bigrams)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const chunk of chunks) {
          const sourceName =
            typeof chunk.metadata.sourceName === "string"
              ? chunk.metadata.sourceName
              : "";
          insertChunkFts.run(
            chunk.id,
            chunk.kbId,
            chunk.sourceId,
            sourceName,
            chunk.content,
            extractCjkBigrams(`${sourceName} ${chunk.content}`),
          );
        }
      }
    });
  }

  async listSourceChunks(
    kbId: string,
    sourceId: string,
  ): Promise<SourceChunkRecord[]> {
    const rows = this.db()
      .select()
      .from(sourceChunks)
      .where(
        and(eq(sourceChunks.kbId, kbId), eq(sourceChunks.sourceId, sourceId)),
      )
      .orderBy(asc(sourceChunks.chunkIndex))
      .all();
    return rows.map((row) => ({
      id: row.id,
      sourceId: row.sourceId,
      kbId: row.kbId,
      chunkIndex: row.chunkIndex,
      content: row.content,
      metadata: safeJsonParse<Record<string, unknown>>(row.metadataJson, {}),
    }));
  }

  async listSourceChunksPaginated(
    kbId: string,
    sourceId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: SourceChunkRecord[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [
      eq(sourceChunks.kbId, kbId),
      eq(sourceChunks.sourceId, sourceId),
    ];
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      conditions.push(
        sql`(instr(lower(${sourceChunks.content}), ${needle}) > 0 OR instr(lower(coalesce(json_extract(${sourceChunks.metadataJson}, '$.heading'), '')), ${needle}) > 0)`,
      );
    }
    const whereClause = and(...conditions);
    const orderExpr =
      options.sortOrder === "desc"
        ? desc(sourceChunks.chunkIndex)
        : asc(sourceChunks.chunkIndex);
    const countRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(sourceChunks)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(sourceChunks)
      .where(whereClause)
      .orderBy(orderExpr)
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map((row) => ({
        id: row.id,
        sourceId: row.sourceId,
        kbId: row.kbId,
        chunkIndex: row.chunkIndex,
        content: row.content,
        metadata: safeJsonParse<Record<string, unknown>>(row.metadataJson, {}),
      })),
      total: Number(countRow?.count ?? 0),
    };
  }

  async listCompileJobs(kbId: string): Promise<CompileJob[]> {
    const rows = this.db()
      .select()
      .from(compileJobs)
      .where(eq(compileJobs.kbId, kbId))
      .orderBy(desc(compileJobs.createdAt))
      .all();
    return rows.map(mapCompileJob);
  }

  async listCompileJobsPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: CompileJob[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [eq(compileJobs.kbId, kbId)];
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      conditions.push(
        sql`instr(lower(${compileJobs.id} || ' ' || ${compileJobs.status} || ' ' || ${compileJobs.type} || ' ' || coalesce(${compileJobs.message}, '')), ${needle}) > 0`,
      );
    }
    const whereClause = and(...conditions);
    const sortColumn =
      options.sortBy === "updatedAt"
        ? compileJobs.updatedAt
        : options.sortBy === "status"
          ? compileJobs.status
          : compileJobs.createdAt;
    const orderExpr =
      options.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);
    const countRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(compileJobs)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(compileJobs)
      .where(whereClause)
      .orderBy(orderExpr, desc(compileJobs.id))
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map(mapCompileJob),
      total: Number(countRow?.count ?? 0),
    };
  }

  async getWorkspaceKbAggregates(
    workspaceId: string,
  ): Promise<Map<string, WorkspaceKbAggregate>> {
    const raw = this.rawDb();
    const result = new Map<string, WorkspaceKbAggregate>();
    const ensure = (kbId: string): WorkspaceKbAggregate => {
      let existing = result.get(kbId);
      if (!existing) {
        existing = {
          kbId,
          sourceCount: 0,
          sourcesDigest: "empty",
          claimsPageCount: 0,
          claimsDigest: "empty",
          lastJobStatus: null,
          lastCompiledAt: null,
        };
        result.set(kbId, existing);
      }
      return existing;
    };

    const sourceRows = raw
      .query<
        {
          kb_id: string;
          id: string;
          content_hash: string | null;
          updated_at: string;
        },
        [string]
      >(
        `SELECT ds.kb_id, ds.id, ds.content_hash, ds.updated_at
         FROM data_sources ds
         JOIN knowledge_bases kb ON kb.id = ds.kb_id
         WHERE kb.workspace_id = ?
         ORDER BY ds.kb_id ASC, ds.id ASC`,
      )
      .all(workspaceId);

    const sourcePartsByKb = new Map<string, string[]>();
    for (const row of sourceRows) {
      const agg = ensure(row.kb_id);
      agg.sourceCount += 1;
      const parts = sourcePartsByKb.get(row.kb_id) ?? [];
      parts.push(`${row.id}:${row.content_hash ?? ""}:${row.updated_at}`);
      sourcePartsByKb.set(row.kb_id, parts);
    }
    for (const [kbId, parts] of sourcePartsByKb) {
      ensure(kbId).sourcesDigest = new Bun.CryptoHasher("sha256")
        .update(parts.join("|"))
        .digest("hex")
        .slice(0, 16);
    }

    const claimRows = raw
      .query<{ kb_id: string; page: string; updated_at: string }, [string]>(
        `SELECT pc.kb_id, pc.page, pc.updated_at
         FROM page_claims pc
         JOIN knowledge_bases kb ON kb.id = pc.kb_id
         WHERE kb.workspace_id = ?
         ORDER BY pc.kb_id ASC, pc.page ASC`,
      )
      .all(workspaceId);

    const claimPartsByKb = new Map<string, string[]>();
    for (const row of claimRows) {
      const agg = ensure(row.kb_id);
      agg.claimsPageCount += 1;
      const parts = claimPartsByKb.get(row.kb_id) ?? [];
      parts.push(`${row.page}:${row.updated_at}`);
      claimPartsByKb.set(row.kb_id, parts);
    }
    for (const [kbId, parts] of claimPartsByKb) {
      ensure(kbId).claimsDigest = new Bun.CryptoHasher("sha256")
        .update(parts.join("|"))
        .digest("hex")
        .slice(0, 16);
    }

    const latestJobRows = raw
      .query<{ kb_id: string; status: string }, [string]>(
        `SELECT kb_id, status FROM (
           SELECT kb_id, status,
                  ROW_NUMBER() OVER (PARTITION BY kb_id ORDER BY created_at DESC, rowid DESC) AS rn
           FROM compile_jobs
           WHERE workspace_id = ?
         ) WHERE rn = 1`,
      )
      .all(workspaceId);

    for (const row of latestJobRows) {
      ensure(row.kb_id).lastJobStatus = row.status;
    }

    const lastCompleteRows = raw
      .query<{ kb_id: string; compiled_at: string | null }, [string]>(
        `SELECT kb_id, MAX(coalesce(finished_at, updated_at)) AS compiled_at
         FROM compile_jobs
         WHERE workspace_id = ? AND status = 'complete'
         GROUP BY kb_id`,
      )
      .all(workspaceId);

    for (const row of lastCompleteRows) {
      ensure(row.kb_id).lastCompiledAt = row.compiled_at;
    }

    return result;
  }

  async getCompileJob(jobId: string): Promise<CompileJob | null> {
    const row = this.db()
      .select()
      .from(compileJobs)
      .where(eq(compileJobs.id, jobId))
      .get();
    return row ? mapCompileJob(row) : null;
  }

  async upsertCompileJob(job: CompileJob): Promise<CompileJob> {
    const values = {
      id: job.id,
      kbId: job.kbId,
      workspaceId: job.workspaceId,
      type: job.type,
      status: job.status,
      progress: job.progress,
      totalPages: job.totalPages ?? null,
      completedPages: job.completedPages ?? null,
      currentStep: job.currentStep ?? null,
      message: job.message ?? null,
      error: job.error ?? null,
      startedAt: job.startedAt ?? null,
      finishedAt: job.finishedAt ?? null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
    this.db()
      .insert(compileJobs)
      .values(values)
      .onConflictDoUpdate({
        target: compileJobs.id,
        set: {
          status: values.status,
          progress: values.progress,
          totalPages: values.totalPages,
          completedPages: values.completedPages,
          currentStep: values.currentStep,
          message: values.message,
          error: values.error,
          startedAt: values.startedAt,
          finishedAt: values.finishedAt,
          updatedAt: values.updatedAt,
        },
      })
      .run();
    return job;
  }

  async saveCompileJobOptions(
    jobId: string,
    options: Record<string, unknown>,
  ): Promise<void> {
    const optionsJson = JSON.stringify(options);
    this.db()
      .insert(compileJobOptions)
      .values({ jobId, optionsJson })
      .onConflictDoUpdate({
        target: compileJobOptions.jobId,
        set: { optionsJson },
      })
      .run();
  }

  async getCompileJobOptions(jobId: string): Promise<Record<string, unknown>> {
    const row = this.db()
      .select()
      .from(compileJobOptions)
      .where(eq(compileJobOptions.jobId, jobId))
      .get();
    return row
      ? safeJsonParse<Record<string, unknown>>(row.optionsJson, {})
      : {};
  }

  async claimNextPendingCompileJob(): Promise<CompileJob | null> {
    return this.db().transaction((tx): CompileJob | null => {
      const candidate = tx
        .select()
        .from(compileJobs)
        .where(eq(compileJobs.status, "pending"))
        .orderBy(asc(compileJobs.createdAt))
        .limit(1)
        .get();
      if (!candidate) return null;
      const now = new Date().toISOString();
      const claimed = tx
        .update(compileJobs)
        .set({
          status: "planning",
          progress: 5,
          currentStep: "planning",
          message: "Claimed by compile worker",
          startedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(compileJobs.id, candidate.id),
            eq(compileJobs.status, "pending"),
          ),
        )
        .returning()
        .get();
      return claimed ? mapCompileJob(claimed) : null;
    });
  }

  async createAuditLog(entry: AuditLogRecord): Promise<void> {
    this.db()
      .insert(auditLogs)
      .values({
        id: entry.id,
        workspaceId: entry.workspaceId,
        actorKeyId: entry.actorKeyId,
        actorRole: entry.actorRole,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        requestId: entry.requestId,
        traceId: entry.traceId ?? null,
        metadataJson: JSON.stringify(entry.metadata),
        createdAt: entry.createdAt,
      })
      .run();
  }

  async listAuditLogs(
    workspaceId: string,
    limit: number,
    offset = 0,
    sortOrder: "asc" | "desc" = "desc",
  ): Promise<AuditLogRecord[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const safeOffset = Math.max(0, Math.trunc(offset));
    const orderClauses =
      sortOrder === "asc"
        ? [asc(auditLogs.createdAt), asc(sql`rowid`)]
        : [desc(auditLogs.createdAt), desc(sql`rowid`)];
    const rows = this.db()
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, workspaceId))
      .orderBy(...orderClauses)
      .limit(bounded)
      .offset(safeOffset)
      .all();
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      actorKeyId: row.actorKeyId,
      actorRole: row.actorRole as RbacRole,
      action: row.action,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      requestId: row.requestId,
      traceId: row.traceId,
      metadata: safeJsonParse<Record<string, unknown>>(row.metadataJson, {}),
      createdAt: row.createdAt,
    }));
  }

  async countAuditLogs(workspaceId: string): Promise<number> {
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, workspaceId))
      .get();
    return Number(row?.count ?? 0);
  }

  async createKbRun(run: KbRunRecord): Promise<KbRunRecord> {
    this.db()
      .insert(kbRuns)
      .values({
        id: run.id,
        kbId: run.kbId,
        workspaceId: run.workspaceId,
        mode: run.mode,
        language: run.language,
        status: run.status,
        initialProvenanceJson: JSON.stringify(run.initialProvenance),
        planJson: run.plan ? JSON.stringify(run.plan) : null,
        completedPagesJson: JSON.stringify(run.completedPages),
        summary: run.summary ?? null,
        createdAt: run.createdAt,
        updatedAt: run.updatedAt,
        finishedAt: run.finishedAt ?? null,
      })
      .run();
    return run;
  }

  async getKbRun(sessionId: string): Promise<KbRunRecord | null> {
    const row = this.db()
      .select()
      .from(kbRuns)
      .where(eq(kbRuns.id, sessionId))
      .get();
    return row ? mapKbRun(row) : null;
  }

  async updateKbRun(run: KbRunRecord): Promise<KbRunRecord> {
    this.db()
      .update(kbRuns)
      .set({
        status: run.status,
        planJson: run.plan ? JSON.stringify(run.plan) : null,
        completedPagesJson: JSON.stringify(run.completedPages),
        summary: run.summary ?? null,
        updatedAt: run.updatedAt,
        finishedAt: run.finishedAt ?? null,
      })
      .where(eq(kbRuns.id, run.id))
      .run();
    return run;
  }

  async getPageClaims(kbId: string, page: string): Promise<PageClaims | null> {
    const row = this.db()
      .select()
      .from(pageClaims)
      .where(and(eq(pageClaims.kbId, kbId), eq(pageClaims.page, page)))
      .get();
    return row ? safeJsonParse<PageClaims | null>(row.claimsJson, null) : null;
  }

  async getPageClaimsUpdatedAt(
    kbId: string,
    page: string,
  ): Promise<string | null> {
    const row = this.db()
      .select({ updatedAt: pageClaims.updatedAt })
      .from(pageClaims)
      .where(and(eq(pageClaims.kbId, kbId), eq(pageClaims.page, page)))
      .get();
    return row ? row.updatedAt : null;
  }

  async listKbPageClaims(kbId: string): Promise<Map<string, PageClaims>> {
    const rows = this.db()
      .select()
      .from(pageClaims)
      .where(eq(pageClaims.kbId, kbId))
      .orderBy(asc(pageClaims.page))
      .all();
    const map = new Map<string, PageClaims>();
    for (const row of rows) {
      const parsed = safeJsonParse<PageClaims | null>(row.claimsJson, null);
      if (parsed) map.set(row.page, parsed);
    }
    return map;
  }

  async upsertPageClaims(
    kbId: string,
    page: string,
    claims: PageClaims,
  ): Promise<void> {
    const claimsJson = JSON.stringify(claims);
    const updatedAt = new Date().toISOString();
    this.db()
      .insert(pageClaims)
      .values({ kbId, page, claimsJson, updatedAt })
      .onConflictDoUpdate({
        target: [pageClaims.kbId, pageClaims.page],
        set: { claimsJson, updatedAt },
      })
      .run();
  }

  async deletePageClaims(kbId: string, page: string): Promise<void> {
    this.db()
      .delete(pageClaims)
      .where(and(eq(pageClaims.kbId, kbId), eq(pageClaims.page, page)))
      .run();
  }

  async replacePageSections(
    kbId: string,
    page: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const raw = this.rawDb();
    const now = new Date().toISOString();
    this.db().transaction((tx) => {
      const existingRows = raw
        .query<
          { section: string; content_hash: string | null },
          [string, string]
        >(
          "SELECT section, content_hash FROM wiki_sections WHERE kb_id = ? AND page = ?",
        )
        .all(kbId, page);
      const existingMap = new Map(
        existingRows.map((row) => [row.section, row.content_hash]),
      );
      const hasBigramRows =
        existingRows.length === 0 ||
        Boolean(
          raw
            .query<{ one: number }, [string, string]>(
              "SELECT 1 AS one FROM sections_cjk_bigram_fts WHERE kb_id = ? AND page = ? LIMIT 1",
            )
            .get(kbId, page),
        );

      const nextMap = new Map(entries.map((entry) => [entry.section, entry]));
      const toDelete: string[] = [];
      const toInsert: SectionIndexEntry[] = [];

      for (const [section, existingHash] of existingMap) {
        const next = nextMap.get(section);
        const needsBackfill = next && !hasBigramRows && entryHasCjk(next);
        if (
          !next ||
          existingHash === null ||
          next.contentHash === undefined ||
          existingHash !== next.contentHash ||
          needsBackfill
        ) {
          toDelete.push(section);
        }
      }

      for (const entry of entries) {
        const existingHash = existingMap.get(entry.section);
        const needsBackfill = !hasBigramRows && entryHasCjk(entry);
        if (
          existingHash === undefined ||
          existingHash === null ||
          entry.contentHash === undefined ||
          existingHash !== entry.contentHash ||
          needsBackfill
        ) {
          toInsert.push(entry);
        }
      }

      if (toDelete.length === 0 && toInsert.length === 0) return;

      const deleteFts = raw.query(
        "DELETE FROM sections_fts WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const deleteTrigram = raw.query(
        "DELETE FROM sections_trigram_fts WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const deleteBigram = raw.query(
        "DELETE FROM sections_cjk_bigram_fts WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const deleteSection = raw.query(
        "DELETE FROM wiki_sections WHERE kb_id = ? AND page = ? AND section = ?",
      );

      for (const section of toDelete) {
        deleteFts.run(kbId, page, section);
        deleteTrigram.run(kbId, page, section);
        deleteBigram.run(kbId, page, section);
        deleteSection.run(kbId, page, section);
      }

      this.insertSectionEntries(tx, raw, toInsert, now);
    });
  }

  async replaceKbSections(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    await this.replaceKbSectionsBatch(kbId, entries);
  }

  async replaceKbSectionsBatch(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const raw = this.rawDb();
    const now = new Date().toISOString();
    this.db().transaction((tx) => {
      const existingRows = raw
        .query<
          { page: string; section: string; content_hash: string | null },
          [string]
        >(
          "SELECT page, section, content_hash FROM wiki_sections WHERE kb_id = ?",
        )
        .all(kbId);
      const existingMap = new Map(
        existingRows.map((row) => [
          `${row.page}\0${row.section}`,
          row.content_hash,
        ]),
      );
      const hasBigramRows =
        existingRows.length === 0 ||
        Boolean(
          raw
            .query<{ one: number }, [string]>(
              "SELECT 1 AS one FROM sections_cjk_bigram_fts WHERE kb_id = ? LIMIT 1",
            )
            .get(kbId),
        );

      const nextMap = new Map(
        entries.map((entry) => [`${entry.page}\0${entry.section}`, entry]),
      );
      const toDelete: Array<{ page: string; section: string }> = [];
      const toInsert: SectionIndexEntry[] = [];

      for (const row of existingRows) {
        const key = `${row.page}\0${row.section}`;
        const next = nextMap.get(key);
        const needsBackfill = next && !hasBigramRows && entryHasCjk(next);
        if (
          !next ||
          row.content_hash === null ||
          next.contentHash === undefined ||
          row.content_hash !== next.contentHash ||
          needsBackfill
        ) {
          toDelete.push({ page: row.page, section: row.section });
        }
      }

      for (const entry of entries) {
        const key = `${entry.page}\0${entry.section}`;
        const existingHash = existingMap.get(key);
        const needsBackfill = !hasBigramRows && entryHasCjk(entry);
        if (
          existingHash === undefined ||
          existingHash === null ||
          entry.contentHash === undefined ||
          existingHash !== entry.contentHash ||
          needsBackfill
        ) {
          toInsert.push(entry);
        }
      }

      if (toDelete.length === 0 && toInsert.length === 0) return;

      const deleteFts = raw.query(
        "DELETE FROM sections_fts WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const deleteTrigram = raw.query(
        "DELETE FROM sections_trigram_fts WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const deleteBigram = raw.query(
        "DELETE FROM sections_cjk_bigram_fts WHERE kb_id = ? AND page = ? AND section = ?",
      );
      const deleteSection = raw.query(
        "DELETE FROM wiki_sections WHERE kb_id = ? AND page = ? AND section = ?",
      );

      for (const target of toDelete) {
        deleteFts.run(kbId, target.page, target.section);
        deleteTrigram.run(kbId, target.page, target.section);
        deleteBigram.run(kbId, target.page, target.section);
        deleteSection.run(kbId, target.page, target.section);
      }

      this.insertSectionEntries(tx, raw, toInsert, now);
    });
  }

  async deletePageSections(kbId: string, page: string): Promise<void> {
    const raw = this.rawDb();
    this.db().transaction((tx) => {
      raw
        .query("DELETE FROM sections_fts WHERE kb_id = ? AND page = ?")
        .run(kbId, page);
      raw
        .query("DELETE FROM sections_trigram_fts WHERE kb_id = ? AND page = ?")
        .run(kbId, page);
      raw
        .query(
          "DELETE FROM sections_cjk_bigram_fts WHERE kb_id = ? AND page = ?",
        )
        .run(kbId, page);
      tx.delete(wikiSections)
        .where(and(eq(wikiSections.kbId, kbId), eq(wikiSections.page, page)))
        .run();
    });
  }

  async listExternalSyncConnections(
    kbId?: string,
  ): Promise<StoredSyncConnection[]> {
    const rows = kbId
      ? this.db()
          .select()
          .from(externalSyncConnections)
          .where(eq(externalSyncConnections.kbId, kbId))
          .orderBy(desc(externalSyncConnections.createdAt))
          .all()
      : this.db()
          .select()
          .from(externalSyncConnections)
          .orderBy(desc(externalSyncConnections.createdAt))
          .all();
    return rows.map(mapSyncConnection);
  }

  async listScheduledSyncConnections(): Promise<StoredSyncConnection[]> {
    const rows = this.db()
      .select()
      .from(externalSyncConnections)
      .where(
        and(
          eq(externalSyncConnections.status, "active"),
          isNotNull(externalSyncConnections.syncSchedule),
        ),
      )
      .orderBy(asc(externalSyncConnections.createdAt))
      .all();
    return rows.map(mapSyncConnection);
  }

  async getExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<StoredSyncConnection | null> {
    const row = this.db()
      .select()
      .from(externalSyncConnections)
      .where(
        and(
          eq(externalSyncConnections.kbId, kbId),
          eq(externalSyncConnections.id, connectionId),
        ),
      )
      .get();
    return row ? mapSyncConnection(row) : null;
  }

  async getExternalSyncConnectionById(
    connectionId: string,
  ): Promise<StoredSyncConnection | null> {
    const row = this.db()
      .select()
      .from(externalSyncConnections)
      .where(eq(externalSyncConnections.id, connectionId))
      .get();
    return row ? mapSyncConnection(row) : null;
  }

  async upsertExternalSyncConnection(
    record: StoredSyncConnection,
  ): Promise<StoredSyncConnection> {
    const values = {
      id: record.id,
      workspaceId: record.workspaceId,
      kbId: record.kbId,
      name: record.name,
      type: record.type,
      status: record.status,
      syncMode: record.syncMode,
      syncSchedule: record.syncSchedule,
      autoCompile: record.autoCompile ? 1 : 0,
      syncDeletions: record.syncDeletions ? 1 : 0,
      encryptedConfig: record.encryptedConfig,
      lastSyncAt: record.lastSyncAt,
      lastSyncStatus: record.lastSyncStatus,
      lastSyncCursorJson: record.lastSyncCursor
        ? JSON.stringify(record.lastSyncCursor)
        : null,
      lastSyncSummaryJson: record.lastSyncSummary
        ? JSON.stringify(record.lastSyncSummary)
        : null,
      errorMessage: record.errorMessage,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    this.db()
      .insert(externalSyncConnections)
      .values(values)
      .onConflictDoUpdate({
        target: externalSyncConnections.id,
        set: {
          name: values.name,
          status: values.status,
          syncMode: values.syncMode,
          syncSchedule: values.syncSchedule,
          autoCompile: values.autoCompile,
          syncDeletions: values.syncDeletions,
          encryptedConfig: values.encryptedConfig,
          lastSyncAt: values.lastSyncAt,
          lastSyncStatus: values.lastSyncStatus,
          lastSyncCursorJson: values.lastSyncCursorJson,
          lastSyncSummaryJson: values.lastSyncSummaryJson,
          errorMessage: values.errorMessage,
          updatedAt: values.updatedAt,
        },
      })
      .run();
    return record;
  }

  async deleteExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<boolean> {
    const deleted = this.db()
      .delete(externalSyncConnections)
      .where(
        and(
          eq(externalSyncConnections.kbId, kbId),
          eq(externalSyncConnections.id, connectionId),
        ),
      )
      .returning({ id: externalSyncConnections.id })
      .all();
    return deleted.length > 0;
  }

  async createSyncRunLog(log: SyncRunLog): Promise<SyncRunLog> {
    this.db()
      .insert(syncRunLogs)
      .values({
        id: log.id,
        connectionId: log.connectionId,
        kbId: log.kbId,
        workspaceId: log.workspaceId,
        status: log.status,
        trigger: log.trigger,
        syncMode: log.syncMode,
        itemsAdded: log.itemsAdded,
        itemsUpdated: log.itemsUpdated,
        itemsDeleted: log.itemsDeleted,
        itemsSkipped: log.itemsSkipped,
        compileJobId: log.compileJobId,
        driftIssueCount: log.driftIssueCount,
        errorMessage: log.errorMessage,
        traceId: log.traceId,
        startedAt: log.startedAt,
        finishedAt: log.finishedAt,
      })
      .run();
    return log;
  }

  async updateSyncRunLog(log: SyncRunLog): Promise<SyncRunLog> {
    this.db()
      .update(syncRunLogs)
      .set({
        status: log.status,
        itemsAdded: log.itemsAdded,
        itemsUpdated: log.itemsUpdated,
        itemsDeleted: log.itemsDeleted,
        itemsSkipped: log.itemsSkipped,
        compileJobId: log.compileJobId,
        driftIssueCount: log.driftIssueCount,
        errorMessage: log.errorMessage,
        finishedAt: log.finishedAt,
      })
      .where(eq(syncRunLogs.id, log.id))
      .run();
    return log;
  }

  async listSyncRunLogs(
    connectionId: string,
    limit: number,
    offset = 0,
  ): Promise<SyncRunLog[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const safeOffset = Math.max(0, Math.trunc(offset));
    const rows = this.db()
      .select()
      .from(syncRunLogs)
      .where(eq(syncRunLogs.connectionId, connectionId))
      .orderBy(desc(syncRunLogs.startedAt), desc(sql`rowid`))
      .limit(bounded)
      .offset(safeOffset)
      .all();
    return rows.map(mapSyncRunLog);
  }

  async countSyncRunLogs(connectionId: string): Promise<number> {
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(syncRunLogs)
      .where(eq(syncRunLogs.connectionId, connectionId))
      .get();
    return Number(row?.count ?? 0);
  }

  async deleteKbSections(kbId: string): Promise<void> {
    const raw = this.rawDb();
    this.db().transaction((tx) => {
      raw.query("DELETE FROM sections_fts WHERE kb_id = ?").run(kbId);
      raw.query("DELETE FROM sections_trigram_fts WHERE kb_id = ?").run(kbId);
      raw
        .query("DELETE FROM sections_cjk_bigram_fts WHERE kb_id = ?")
        .run(kbId);
      tx.delete(wikiSections).where(eq(wikiSections.kbId, kbId)).run();
    });
  }

  private insertSectionEntries(
    tx: SqliteTx,
    raw: Database,
    entries: readonly SectionIndexEntry[],
    now: string,
  ): void {
    if (entries.length === 0) return;

    const insertFts = raw.query(
      `INSERT INTO sections_fts (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths, excerpt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertTrigram = raw.query(
      `INSERT INTO sections_trigram_fts (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths, excerpt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertBigram = raw.query(
      `INSERT INTO sections_cjk_bigram_fts (kb_id, workspace_id, page, section, title_bg, heading_bg, description_bg, identifiers_bg, prose_bg)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const entry of entries) {
      const sourcePathsJson = JSON.stringify(entry.sourcePaths);
      insertFts.run(
        entry.kbId,
        entry.workspaceId,
        entry.page,
        entry.section,
        entry.ref,
        entry.title,
        entry.heading,
        entry.description,
        entry.identifiers,
        entry.prose,
        sourcePathsJson,
        entry.excerpt,
      );
      insertTrigram.run(
        entry.kbId,
        entry.workspaceId,
        entry.page,
        entry.section,
        entry.ref,
        entry.title,
        entry.heading,
        entry.description,
        entry.identifiers,
        entry.prose,
        sourcePathsJson,
        entry.excerpt,
      );
      const titleBg = extractCjkBigrams(entry.title);
      const headingBg = extractCjkBigrams(entry.heading);
      const descBg = extractCjkBigrams(entry.description);
      const idBg = extractCjkBigrams(entry.identifiers);
      const proseBg = extractCjkBigrams(entry.prose);
      if (titleBg || headingBg || descBg || idBg || proseBg) {
        insertBigram.run(
          entry.kbId,
          entry.workspaceId,
          entry.page,
          entry.section,
          titleBg,
          headingBg,
          descBg,
          idBg,
          proseBg,
        );
      }
    }

    const BATCH_SIZE = 200;
    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      const batch = entries.slice(i, i + BATCH_SIZE);
      tx.insert(wikiSections)
        .values(
          batch.map((entry) => ({
            kbId: entry.kbId,
            workspaceId: entry.workspaceId,
            page: entry.page,
            section: entry.section,
            ref: entry.ref,
            title: entry.title,
            heading: entry.heading,
            description: entry.description,
            identifiers: entry.identifiers,
            prose: entry.prose,
            sourcePathsJson: JSON.stringify(entry.sourcePaths),
            excerpt: entry.excerpt,
            contentHash: entry.contentHash ?? null,
            updatedAt: now,
          })),
        )
        .run();
    }
  }

  async searchSections(
    search: SectionSearchQuery,
  ): Promise<IndexedSectionHit[]> {
    const raw = this.rawDb();
    const candidateLimit = Math.max(search.limit * 5, 30);
    const hits =
      search.mode === "exact"
        ? this.runSubstringFallbackSearch(raw, search, candidateLimit)
        : this.runLexicalSearch(raw, search, candidateLimit);

    return hits
      .map((hit) => ({
        ...hit,
        score:
          hit.score * computePathBoost(hit.sourcePaths, hit.page, search.paths),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, search.limit);
  }

  async searchSourceChunks(
    search: SourceChunkSearchQuery,
  ): Promise<IndexedSourceChunkHit[]> {
    const raw = this.rawDb();
    const limit = Math.max(1, Math.min(50, search.limit));
    const scopeFilters: string[] = [];
    const scopeParams: SQLQueryBindings[] = [];

    if (search.workspaceId) {
      scopeFilters.push("kb.workspace_id = ?");
      scopeParams.push(search.workspaceId);
    }
    if (search.kbIds && search.kbIds.length > 0) {
      const placeholders = search.kbIds.map(() => "?").join(", ");
      scopeFilters.push(`sc.kb_id IN (${placeholders})`);
      scopeParams.push(...search.kbIds);
    }

    if (search.mode !== "exact") {
      const ftsTokens = Array.from(
        new Set([
          ...search.terms.map((t) => t.replaceAll('"', "").trim()),
          ...extractCjkBigramTokens(search.query),
        ]),
      ).filter((t) => t.length > 0);
      if (ftsTokens.length > 0) {
        const matchExpr = ftsTokens.map((t) => `"${t}"`).join(" OR ");
        const whereClause =
          scopeFilters.length > 0
            ? `source_chunks_fts MATCH ? AND ${scopeFilters.join(" AND ")}`
            : "source_chunks_fts MATCH ?";
        try {
          const rows = raw
            .query<SqliteChunkSearchRow, SQLQueryBindings[]>(
              `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id,
                      ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content,
                      (-bm25(source_chunks_fts, 0.0, 0.0, 0.0, 4.0, 1.0, 2.0)) AS score
               FROM source_chunks_fts
               JOIN source_chunks sc ON sc.id = source_chunks_fts.chunk_id
               JOIN data_sources ds ON ds.id = sc.source_id
               JOIN knowledge_bases kb ON kb.id = sc.kb_id
               WHERE ${whereClause}
               ORDER BY score DESC
               LIMIT ?`,
            )
            .all(matchExpr, ...scopeParams, limit);
          if (rows.length > 0) {
            return rows.map((row) => ({
              chunkId: row.chunk_id,
              kbId: row.kb_id,
              workspaceId: row.workspace_id,
              sourceId: row.source_id,
              sourceName: row.source_name,
              ...(row.source_uri ? { sourceUri: row.source_uri } : {}),
              chunkIndex: row.chunk_index,
              content: row.content,
              score: Math.max(0.001, Number(row.score)),
            }));
          }
        } catch {
          void 0;
        }
      }
    }

    const needles = buildSearchNeedles(search.query, search.terms);
    if (needles.length === 0) return [];

    const scoreParts: string[] = [];
    const matchParts: string[] = [];
    const scoreParams: SQLQueryBindings[] = [];
    const matchParams: SQLQueryBindings[] = [];
    for (const needle of needles) {
      scoreParts.push(
        "(CASE WHEN instr(lower(ds.name), ?) > 0 THEN 4 ELSE 0 END + CASE WHEN instr(lower(sc.content), ?) > 0 THEN 1 ELSE 0 END)",
      );
      scoreParams.push(needle, needle);
      matchParts.push(
        "(instr(lower(ds.name), ?) > 0 OR instr(lower(sc.content), ?) > 0)",
      );
      matchParams.push(needle, needle);
    }

    const whereParts = [`(${matchParts.join(" OR ")})`, ...scopeFilters];
    const rows = raw
      .query<SqliteChunkSearchRow, SQLQueryBindings[]>(
        `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id,
                ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content,
                (${scoreParts.join(" + ")}) AS score
         FROM source_chunks sc
         JOIN data_sources ds ON ds.id = sc.source_id
         JOIN knowledge_bases kb ON kb.id = sc.kb_id
         WHERE ${whereParts.join(" AND ")}
         ORDER BY score DESC, sc.chunk_index ASC
         LIMIT ?`,
      )
      .all(...scoreParams, ...matchParams, ...scopeParams, limit);

    return rows.map((row) => ({
      chunkId: row.chunk_id,
      kbId: row.kb_id,
      workspaceId: row.workspace_id,
      sourceId: row.source_id,
      sourceName: row.source_name,
      ...(row.source_uri ? { sourceUri: row.source_uri } : {}),
      chunkIndex: row.chunk_index,
      content: row.content,
      score: Math.max(0.001, Number(row.score)),
    }));
  }

  private runLexicalSearch(
    raw: Database,
    search: SectionSearchQuery,
    candidateLimit: number,
  ): IndexedSectionHit[] {
    const filters: string[] = [];
    const params: SQLQueryBindings[] = [];

    if (search.workspaceId) {
      filters.push("workspace_id = ?");
      params.push(search.workspaceId);
    }
    if (search.kbIds && search.kbIds.length > 0) {
      const placeholders = search.kbIds.map(() => "?").join(", ");
      filters.push(`kb_id IN (${placeholders})`);
      params.push(...search.kbIds);
    }

    const trigramQuery = buildCjkTrigramQuery(search.query, search.terms);
    if (trigramQuery) {
      const whereClause =
        filters.length > 0
          ? `sections_trigram_fts MATCH ? AND ${filters.join(" AND ")}`
          : "sections_trigram_fts MATCH ?";

      try {
        const rows = raw
          .query<FtsSearchRow, SQLQueryBindings[]>(
            `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
                    bm25(sections_trigram_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 8.0, 6.0, 4.0, 3.0, 1.0, 0.0, 0.0) AS rank
             FROM sections_trigram_fts
             WHERE ${whereClause}
             ORDER BY rank ASC
             LIMIT ?`,
          )
          .all(trigramQuery, ...params, candidateLimit);

        if (rows.length > 0) {
          return rows.map(mapFtsSearchRow);
        }
      } catch {
        void 0;
      }
    }

    const bigramQuery = buildCjkBigramQuery(search.query, search.terms);
    if (bigramQuery) {
      const joinedFilters: string[] = [];
      if (search.workspaceId) {
        joinedFilters.push("sections_cjk_bigram_fts.workspace_id = ?");
      }
      if (search.kbIds && search.kbIds.length > 0) {
        const placeholders = search.kbIds.map(() => "?").join(", ");
        joinedFilters.push(
          `sections_cjk_bigram_fts.kb_id IN (${placeholders})`,
        );
      }
      const whereClause =
        joinedFilters.length > 0
          ? `sections_cjk_bigram_fts MATCH ? AND ${joinedFilters.join(" AND ")}`
          : "sections_cjk_bigram_fts MATCH ?";

      try {
        const rows = raw
          .query<FtsSearchRow, SQLQueryBindings[]>(
            `SELECT w.kb_id, w.workspace_id, w.page, w.section, w.ref, w.title, w.heading, w.description, w.prose,
                    w.source_paths_json AS source_paths, w.excerpt,
                    bm25(sections_cjk_bigram_fts, 0.0, 0.0, 0.0, 0.0, 8.0, 6.0, 4.0, 3.0, 1.0) AS rank
             FROM sections_cjk_bigram_fts
             JOIN wiki_sections w
               ON w.kb_id = sections_cjk_bigram_fts.kb_id
              AND w.page = sections_cjk_bigram_fts.page
              AND w.section = sections_cjk_bigram_fts.section
             WHERE ${whereClause}
             ORDER BY rank ASC
             LIMIT ?`,
          )
          .all(bigramQuery, ...params, candidateLimit);

        if (rows.length > 0) {
          return rows.map(mapFtsSearchRow);
        }
      } catch {
        void 0;
      }
    }

    const ftsQuery = buildFtsQuery(search.terms);
    if (ftsQuery) {
      const whereClause =
        filters.length > 0
          ? `sections_fts MATCH ? AND ${filters.join(" AND ")}`
          : "sections_fts MATCH ?";

      try {
        const rows = raw
          .query<FtsSearchRow, SQLQueryBindings[]>(
            `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
                    bm25(sections_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 8.0, 6.0, 4.0, 3.0, 1.0, 0.0, 0.0) AS rank
             FROM sections_fts
             WHERE ${whereClause}
             ORDER BY rank ASC
             LIMIT ?`,
          )
          .all(ftsQuery, ...params, candidateLimit);

        if (rows.length > 0) {
          return rows.map(mapFtsSearchRow);
        }
      } catch {
        void 0;
      }
    }

    return this.runSubstringFallbackSearch(raw, search, candidateLimit);
  }

  private runSubstringFallbackSearch(
    raw: Database,
    search: SectionSearchQuery,
    candidateLimit: number,
  ): IndexedSectionHit[] {
    const needles = buildSearchNeedles(search.query, search.terms);
    if (needles.length === 0) return [];

    const scopeFilters: string[] = [];
    const scopeParams: SQLQueryBindings[] = [];
    if (search.workspaceId) {
      scopeFilters.push("workspace_id = ?");
      scopeParams.push(search.workspaceId);
    }
    if (search.kbIds && search.kbIds.length > 0) {
      const placeholders = search.kbIds.map(() => "?").join(", ");
      scopeFilters.push(`kb_id IN (${placeholders})`);
      scopeParams.push(...search.kbIds);
    }

    const scoreParts: string[] = [];
    const matchParts: string[] = [];
    const scoreParams: SQLQueryBindings[] = [];
    const matchParams: SQLQueryBindings[] = [];
    for (const needle of needles) {
      scoreParts.push(
        `(CASE WHEN instr(lower(title), ?) > 0 THEN 8 ELSE 0 END +
          CASE WHEN instr(lower(heading), ?) > 0 THEN 6 ELSE 0 END +
          CASE WHEN instr(lower(description), ?) > 0 THEN 4 ELSE 0 END +
          CASE WHEN instr(lower(identifiers), ?) > 0 THEN 3 ELSE 0 END +
          CASE WHEN instr(lower(prose), ?) > 0 THEN 1 ELSE 0 END)`,
      );
      scoreParams.push(needle, needle, needle, needle, needle);
      matchParts.push(
        "(instr(lower(title), ?) > 0 OR instr(lower(heading), ?) > 0 OR instr(lower(description), ?) > 0 OR instr(lower(identifiers), ?) > 0 OR instr(lower(prose), ?) > 0)",
      );
      matchParams.push(needle, needle, needle, needle, needle);
    }

    const whereClause = [`(${matchParts.join(" OR ")})`, ...scopeFilters].join(
      " AND ",
    );

    const rows = raw
      .query<
        {
          kb_id: string;
          workspace_id: string;
          page: string;
          section: string;
          ref: string;
          title: string;
          heading: string;
          description: string;
          prose: string;
          source_paths_json: string;
          excerpt: string;
          score: number;
        },
        SQLQueryBindings[]
      >(
        `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths_json, excerpt,
                (${scoreParts.join(" + ")}) AS score
         FROM wiki_sections
         WHERE ${whereClause}
         ORDER BY score DESC
         LIMIT ?`,
      )
      .all(...scoreParams, ...matchParams, ...scopeParams, candidateLimit);

    return rows.map((row) => ({
      kbId: row.kb_id,
      workspaceId: row.workspace_id,
      page: row.page,
      section: row.section,
      ref: row.ref,
      title: row.title,
      heading: row.heading,
      description: row.description,
      excerpt: row.excerpt,
      prose: row.prose,
      sourcePaths: safeJsonParse<string[]>(row.source_paths_json, []),
      score: Number(row.score),
    }));
  }
}

const CJK_RUN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/gu;
const CJK_ANY_RUN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CJK_CHAR_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function extractCjkBigramTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(CJK_ANY_RUN_PATTERN)) {
    const run = match[0];
    if (run.length === 1) {
      tokens.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function extractCjkBigrams(text: string): string {
  return extractCjkBigramTokens(text).join(" ");
}

function entryHasCjk(entry: SectionIndexEntry): boolean {
  return (
    CJK_CHAR_PATTERN.test(entry.title) ||
    CJK_CHAR_PATTERN.test(entry.heading) ||
    CJK_CHAR_PATTERN.test(entry.description) ||
    CJK_CHAR_PATTERN.test(entry.identifiers) ||
    CJK_CHAR_PATTERN.test(entry.prose)
  );
}

function buildCjkBigramQuery(
  rawQuery: string,
  terms: readonly string[],
): string {
  const tokens = new Set<string>();
  for (const token of extractCjkBigramTokens(rawQuery)) {
    const clean = token.replaceAll('"', "").trim();
    if (clean.length > 0) tokens.add(clean);
  }
  for (const term of terms) {
    for (const token of extractCjkBigramTokens(term)) {
      const clean = token.replaceAll('"', "").trim();
      if (clean.length > 0) tokens.add(clean);
    }
  }
  if (tokens.size === 0) return "";
  return [...tokens].map((token) => `"${token}"`).join(" OR ");
}

function buildSearchNeedles(
  rawQuery: string,
  terms: readonly string[],
): string[] {
  return Array.from(
    new Set([
      rawQuery.trim().toLowerCase(),
      ...terms.map((t) => t.trim().toLowerCase()),
    ]),
  )
    .filter((value) => value.length > 0)
    .slice(0, 12);
}

function buildCjkTrigramQuery(
  rawQuery: string,
  terms: readonly string[],
): string {
  const cjkTokens = new Set<string>();
  for (const match of rawQuery.matchAll(CJK_RUN_PATTERN)) {
    const token = match[0].replaceAll('"', "").trim();
    if (token.length >= 3) cjkTokens.add(token);
  }
  for (const term of terms) {
    for (const match of term.matchAll(CJK_RUN_PATTERN)) {
      const token = match[0].replaceAll('"', "").trim();
      if (token.length >= 3) cjkTokens.add(token);
    }
  }
  if (cjkTokens.size === 0) return "";
  return [...cjkTokens].map((token) => `"${token}"`).join(" OR ");
}

function mapFtsSearchRow(row: FtsSearchRow): IndexedSectionHit {
  return {
    kbId: row.kb_id,
    workspaceId: row.workspace_id,
    page: row.page,
    section: row.section,
    ref: row.ref,
    title: row.title,
    heading: row.heading,
    description: row.description,
    excerpt: row.excerpt,
    prose: row.prose,
    sourcePaths: safeJsonParse<string[]>(row.source_paths, []),
    score: Math.max(0.001, -row.rank),
  };
}

function buildFtsQuery(terms: readonly string[]): string {
  const sanitized = terms
    .map((term) => term.replaceAll('"', "").trim())
    .filter((term) => term.length > 0);
  if (sanitized.length === 0) return "";
  return sanitized.map((term) => `"${term}"`).join(" OR ");
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapWorkspace(row: typeof workspaces.$inferSelect): Workspace {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    ...(row.description !== null ? { description: row.description } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapWorkspaceMember(
  row: typeof workspaceMembers.$inferSelect,
): WorkspaceMember {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    email: row.email,
    ...(row.name !== null ? { name: row.name } : {}),
    role: row.role as RbacRole,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapApiKey(row: typeof apiKeys.$inferSelect): StoredApiKeyRecord {
  const scopes = row.scopesJson
    ? safeJsonParse<string[] | undefined>(row.scopesJson, undefined)
    : undefined;
  return {
    apiKey: {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      prefix: row.prefix,
      role: row.role as RbacRole,
      ...(scopes ? { scopes } : {}),
      ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
      ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
      ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
      createdAt: row.createdAt,
    },
    keyHash: row.keyHash,
    isGlobalDevKey: row.isGlobalDevKey === 1,
  };
}

function mapKnowledgeBase(
  row: typeof knowledgeBases.$inferSelect,
): KnowledgeBase {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    ...(row.description !== null ? { description: row.description } : {}),
    mode: row.mode as KnowledgeBase["mode"],
    language: row.language,
    ...(row.storagePath ? { storagePath: row.storagePath } : {}),
    ...(row.gitBranch ? { gitBranch: row.gitBranch } : {}),
    pageCount: row.pageCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapDataSource(row: typeof dataSources.$inferSelect): DataSource {
  const metadata = safeJsonParse<Record<string, unknown>>(row.metadataJson, {});
  if (row.externalConnectionId && !metadata.externalConnectionId) {
    metadata.externalConnectionId = row.externalConnectionId;
  }
  if (row.externalUri && !metadata.externalUri) {
    metadata.externalUri = row.externalUri;
  }
  return {
    id: row.id,
    kbId: row.kbId,
    type: row.type as DataSource["type"],
    name: row.name,
    ...(row.uri ? { uri: row.uri } : {}),
    status: row.status as DataSource["status"],
    config: safeJsonParse<Record<string, unknown>>(row.configJson, {}),
    ...(row.contentHash ? { contentHash: row.contentHash } : {}),
    metadata,
    ...(row.lastSyncedAt ? { lastSyncedAt: row.lastSyncedAt } : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapSyncConnection(
  row: typeof externalSyncConnections.$inferSelect,
): StoredSyncConnection {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    kbId: row.kbId,
    name: row.name,
    type: row.type,
    status: row.status as SyncConnectionStatus,
    syncMode: row.syncMode as SyncMode,
    syncSchedule: row.syncSchedule ?? null,
    autoCompile: row.autoCompile === 1,
    syncDeletions: row.syncDeletions === 1,
    encryptedConfig: row.encryptedConfig,
    lastSyncAt: row.lastSyncAt ?? null,
    lastSyncStatus: (row.lastSyncStatus as SyncRunStatus | null) ?? null,
    lastSyncCursor: row.lastSyncCursorJson
      ? safeJsonParse<Record<string, unknown>>(row.lastSyncCursorJson, {})
      : null,
    lastSyncSummary: row.lastSyncSummaryJson
      ? safeJsonParse<Record<string, unknown>>(row.lastSyncSummaryJson, {})
      : null,
    errorMessage: row.errorMessage ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapSyncRunLog(row: typeof syncRunLogs.$inferSelect): SyncRunLog {
  return {
    id: row.id,
    connectionId: row.connectionId,
    kbId: row.kbId,
    workspaceId: row.workspaceId,
    status: row.status as SyncRunStatus,
    trigger: row.trigger as SyncTrigger,
    syncMode: row.syncMode as SyncMode,
    itemsAdded: row.itemsAdded,
    itemsUpdated: row.itemsUpdated,
    itemsDeleted: row.itemsDeleted,
    itemsSkipped: row.itemsSkipped,
    compileJobId: row.compileJobId ?? null,
    driftIssueCount: row.driftIssueCount,
    errorMessage: row.errorMessage ?? null,
    traceId: row.traceId ?? null,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt ?? null,
  };
}

function mapCompileJob(row: typeof compileJobs.$inferSelect): CompileJob {
  return {
    id: row.id,
    kbId: row.kbId,
    workspaceId: row.workspaceId,
    type: row.type as CompileJob["type"],
    status: row.status as CompileJob["status"],
    progress: row.progress,
    ...(row.totalPages !== null ? { totalPages: row.totalPages } : {}),
    ...(row.completedPages !== null
      ? { completedPages: row.completedPages }
      : {}),
    ...(row.currentStep ? { currentStep: row.currentStep } : {}),
    ...(row.message ? { message: row.message } : {}),
    ...(row.error ? { error: row.error } : {}),
    ...(row.startedAt ? { startedAt: row.startedAt } : {}),
    ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapKbRun(row: typeof kbRuns.$inferSelect): KbRunRecord {
  return {
    id: row.id,
    kbId: row.kbId,
    workspaceId: row.workspaceId,
    mode: row.mode === "incremental" ? "incremental" : "full",
    language: row.language,
    status:
      row.status === "finished" || row.status === "aborted"
        ? row.status
        : "active",
    initialProvenance: safeJsonParse<PersistedGeneratedProvenanceSnapshot>(
      row.initialProvenanceJson,
      [],
    ),
    plan: row.planJson
      ? safeJsonParse<KbRunPlan | null>(row.planJson, null)
      : null,
    completedPages: safeJsonParse<string[]>(row.completedPagesJson, []),
    ...(row.summary ? { summary: row.summary } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
  };
}
