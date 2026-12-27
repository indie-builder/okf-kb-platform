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
import { SQL } from "bun";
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
import { type BunSQLDatabase, drizzle } from "drizzle-orm/bun-sql";
import { computePathBoost } from "../rag/indexer.js";
import { applyPostgresMigrations, type MigrationResult } from "./migrator.js";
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
  postgresSchema,
  sourceChunks,
  syncRunLogs,
  wikiSections,
  workspaceMembers,
  workspaces,
} from "./schema/postgres.js";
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

type PgOrm = BunSQLDatabase<typeof postgresSchema>;

interface PgSectionHitRow {
  kb_id: string;
  workspace_id: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  prose: string;
  source_paths: string[];
  excerpt: string;
  score: number;
}

interface PgChunkHitRow {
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

export class PostgresDatabaseStore implements DatabaseStore {
  private readonly sqlClient: SQL;
  private readonly db: PgOrm;
  private hasPgSearch = false;

  constructor(databaseUrl: string, poolMax = 20) {
    this.sqlClient = new SQL({ url: databaseUrl, max: poolMax });
    this.db = drizzle({ client: this.sqlClient, schema: postgresSchema });
  }

  async init(): Promise<MigrationResult> {
    const migrationResult = await applyPostgresMigrations(this.sqlClient);

    const bm25Idx = await this.sqlClient.unsafe<Array<{ exists: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_indexes
         WHERE tablename = 'wiki_sections' AND indexname = 'idx_wiki_sections_bm25'
       ) AS exists`,
    );
    this.hasPgSearch = Boolean(bm25Idx[0]?.exists);

    return migrationResult;
  }

  async close(): Promise<void> {
    await this.sqlClient.close({ timeout: 5 });
  }

  async ping(): Promise<DbPingResult> {
    const start = performance.now();
    try {
      await this.sqlClient.unsafe("SELECT 1");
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
    const rows = await this.db
      .select()
      .from(workspaces)
      .orderBy(asc(workspaces.createdAt));
    return rows.map(mapPgWorkspace);
  }

  async getWorkspace(id: string): Promise<Workspace | null> {
    const rows = await this.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, id))
      .limit(1);
    return rows[0] ? mapPgWorkspace(rows[0]) : null;
  }

  async getWorkspaceBySlug(slug: string): Promise<Workspace | null> {
    const rows = await this.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.slug, slug))
      .limit(1);
    return rows[0] ? mapPgWorkspace(rows[0]) : null;
  }

  async createWorkspace(workspace: Workspace): Promise<Workspace> {
    await this.db.insert(workspaces).values({
      id: workspace.id,
      slug: workspace.slug,
      name: workspace.name,
      description: workspace.description ?? null,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    });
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
    await this.db
      .update(workspaces)
      .set({
        name: next.name,
        description: next.description ?? null,
        updatedAt: next.updatedAt,
      })
      .where(eq(workspaces.id, id));
    return next;
  }

  async listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const rows = await this.db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.createdAt));
    return rows.map(mapPgMember);
  }

  async getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<WorkspaceMember | null> {
    const rows = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      )
      .limit(1);
    return rows[0] ? mapPgMember(rows[0]) : null;
  }

  async createWorkspaceMember(
    member: WorkspaceMember,
  ): Promise<WorkspaceMember> {
    await this.db.insert(workspaceMembers).values({
      id: member.id,
      workspaceId: member.workspaceId,
      userId: member.userId,
      email: member.email,
      name: member.name ?? null,
      role: member.role,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
    });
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
    await this.db
      .update(workspaceMembers)
      .set({ role, updatedAt })
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      );
    return { ...existing, role, updatedAt };
  }

  async deleteWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean> {
    const deleted = await this.db
      .delete(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      )
      .returning({ id: workspaceMembers.id });
    return deleted.length > 0;
  }

  async listApiKeys(workspaceId: string): Promise<ApiKey[]> {
    const rows = await this.db
      .select()
      .from(apiKeys)
      .where(
        and(eq(apiKeys.workspaceId, workspaceId), isNull(apiKeys.revokedAt)),
      )
      .orderBy(desc(apiKeys.createdAt));
    return rows.map((row) => mapPgApiKey(row).apiKey);
  }

  async getApiKeyByHash(keyHash: string): Promise<StoredApiKeyRecord | null> {
    const rows = await this.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .limit(1);
    return rows[0] ? mapPgApiKey(rows[0]) : null;
  }

  async createApiKey(record: StoredApiKeyRecord): Promise<ApiKey> {
    const { apiKey, keyHash, isGlobalDevKey } = record;
    await this.db.insert(apiKeys).values({
      id: apiKey.id,
      workspaceId: apiKey.workspaceId,
      name: apiKey.name,
      prefix: apiKey.prefix,
      keyHash,
      role: apiKey.role,
      scopesJson: apiKey.scopes ?? null,
      isGlobalDevKey,
      lastUsedAt: apiKey.lastUsedAt ?? null,
      expiresAt: apiKey.expiresAt ?? null,
      revokedAt: apiKey.revokedAt ?? null,
      createdAt: apiKey.createdAt,
    });
    return apiKey;
  }

  async touchApiKeyLastUsed(id: string, timestamp: string): Promise<void> {
    await this.db
      .update(apiKeys)
      .set({ lastUsedAt: timestamp })
      .where(eq(apiKeys.id, id));
  }

  async revokeApiKey(
    workspaceId: string,
    keyId: string,
    revokedAt: string,
  ): Promise<boolean> {
    const updated = await this.db
      .update(apiKeys)
      .set({ revokedAt })
      .where(
        and(
          eq(apiKeys.workspaceId, workspaceId),
          eq(apiKeys.id, keyId),
          isNull(apiKeys.revokedAt),
        ),
      )
      .returning({ id: apiKeys.id });
    return updated.length > 0;
  }

  async listKnowledgeBases(workspaceId?: string): Promise<KnowledgeBase[]> {
    const rows = workspaceId
      ? await this.db
          .select()
          .from(knowledgeBases)
          .where(eq(knowledgeBases.workspaceId, workspaceId))
          .orderBy(desc(knowledgeBases.createdAt))
      : await this.db
          .select()
          .from(knowledgeBases)
          .orderBy(desc(knowledgeBases.createdAt));
    return rows.map(mapPgKb);
  }

  async getKnowledgeBase(kbId: string): Promise<KnowledgeBase | null> {
    const rows = await this.db
      .select()
      .from(knowledgeBases)
      .where(eq(knowledgeBases.id, kbId))
      .limit(1);
    return rows[0] ? mapPgKb(rows[0]) : null;
  }

  async createKnowledgeBase(kb: KnowledgeBase): Promise<KnowledgeBase> {
    await this.db.insert(knowledgeBases).values({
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
    });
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
    await this.db
      .update(knowledgeBases)
      .set({
        name: next.name,
        description: next.description ?? null,
        mode: next.mode,
        language: next.language,
        pageCount: next.pageCount ?? 0,
        updatedAt: next.updatedAt,
      })
      .where(eq(knowledgeBases.id, kbId));
    return next;
  }

  async deleteKnowledgeBase(kbId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(knowledgeBases)
      .where(eq(knowledgeBases.id, kbId))
      .returning({ id: knowledgeBases.id });
    return deleted.length > 0;
  }

  async listDataSources(kbId: string): Promise<DataSource[]> {
    const rows = await this.db
      .select()
      .from(dataSources)
      .where(eq(dataSources.kbId, kbId))
      .orderBy(desc(dataSources.createdAt));
    return rows.map(mapPgDataSource);
  }

  async listDataSourcesPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: DataSource[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [eq(dataSources.kbId, kbId)];
    const needle = options.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(${dataSources.name} || ' ' || ${dataSources.type} || ' ' || coalesce(${dataSources.uri}, '') || ' ' || ${dataSources.status}) ILIKE ${pattern} ESCAPE '\\'`,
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
    const [countRows, rows] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(dataSources)
        .where(whereClause),
      this.db
        .select()
        .from(dataSources)
        .where(whereClause)
        .orderBy(orderExpr, desc(dataSources.id))
        .limit(limit)
        .offset(offset),
    ]);
    return {
      items: rows.map(mapPgDataSource),
      total: Number(countRows[0]?.count ?? 0),
    };
  }

  async getKbSourcesDigest(kbId: string): Promise<string> {
    const rows = await this.sqlClient.unsafe<
      Array<{ id: string; content_hash: string | null; updated_at: string }>
    >(
      "SELECT id, content_hash, updated_at FROM data_sources WHERE kb_id = $1 ORDER BY id ASC",
      [kbId],
    );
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
    const rows = await this.db
      .select()
      .from(dataSources)
      .where(and(eq(dataSources.kbId, kbId), eq(dataSources.id, sourceId)))
      .limit(1);
    return rows[0] ? mapPgDataSource(rows[0]) : null;
  }

  async findDataSourceByContentHash(
    kbId: string,
    contentHash: string,
  ): Promise<DataSource | null> {
    const rows = await this.db
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.kbId, kbId),
          eq(dataSources.contentHash, contentHash),
          eq(dataSources.status, "ready"),
        ),
      )
      .limit(1);
    return rows[0] ? mapPgDataSource(rows[0]) : null;
  }

  async findDataSourceByExternalUri(
    kbId: string,
    externalUri: string,
  ): Promise<DataSource | null> {
    const rows = await this.db
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.kbId, kbId),
          eq(dataSources.externalUri, externalUri),
        ),
      )
      .limit(1);
    return rows[0] ? mapPgDataSource(rows[0]) : null;
  }

  async listDataSourcesByExternalConnection(
    kbId: string,
    connectionId: string,
  ): Promise<DataSource[]> {
    const rows = await this.db
      .select()
      .from(dataSources)
      .where(
        and(
          eq(dataSources.kbId, kbId),
          eq(dataSources.externalConnectionId, connectionId),
        ),
      )
      .orderBy(desc(dataSources.createdAt));
    return rows.map(mapPgDataSource);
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
      configJson: source.config,
      contentHash: source.contentHash ?? null,
      metadataJson: source.metadata,
      lastSyncedAt: source.lastSyncedAt ?? null,
      error: source.error ?? null,
      externalConnectionId,
      externalUri,
      createdAt: source.createdAt,
      updatedAt: source.updatedAt,
    };
    await this.db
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
      });
    return source;
  }

  async deleteDataSource(kbId: string, sourceId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(dataSources)
      .where(and(eq(dataSources.kbId, kbId), eq(dataSources.id, sourceId)))
      .returning({ id: dataSources.id });
    return deleted.length > 0;
  }

  async replaceSourceChunks(
    kbId: string,
    sourceId: string,
    chunks: readonly SourceChunkRecord[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .delete(sourceChunks)
        .where(
          and(eq(sourceChunks.kbId, kbId), eq(sourceChunks.sourceId, sourceId)),
        );
      if (chunks.length > 0) {
        await tx.insert(sourceChunks).values(
          chunks.map((chunk) => ({
            id: chunk.id,
            sourceId: chunk.sourceId,
            kbId: chunk.kbId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            metadataJson: chunk.metadata,
          })),
        );
      }
    });
  }

  async listSourceChunks(
    kbId: string,
    sourceId: string,
  ): Promise<SourceChunkRecord[]> {
    const rows = await this.db
      .select()
      .from(sourceChunks)
      .where(
        and(eq(sourceChunks.kbId, kbId), eq(sourceChunks.sourceId, sourceId)),
      )
      .orderBy(asc(sourceChunks.chunkIndex));
    return rows.map((row) => ({
      id: row.id,
      sourceId: row.sourceId,
      kbId: row.kbId,
      chunkIndex: row.chunkIndex,
      content: row.content,
      metadata: asRecord(row.metadataJson),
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
    const needle = options.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(${sourceChunks.content} ILIKE ${pattern} ESCAPE '\\' OR coalesce(${sourceChunks.metadataJson}->>'heading', '') ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const orderExpr =
      options.sortOrder === "desc"
        ? desc(sourceChunks.chunkIndex)
        : asc(sourceChunks.chunkIndex);
    const [countRows, rows] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(sourceChunks)
        .where(whereClause),
      this.db
        .select()
        .from(sourceChunks)
        .where(whereClause)
        .orderBy(orderExpr)
        .limit(limit)
        .offset(offset),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        sourceId: row.sourceId,
        kbId: row.kbId,
        chunkIndex: row.chunkIndex,
        content: row.content,
        metadata: asRecord(row.metadataJson),
      })),
      total: Number(countRows[0]?.count ?? 0),
    };
  }

  async listCompileJobs(kbId: string): Promise<CompileJob[]> {
    const rows = await this.db
      .select()
      .from(compileJobs)
      .where(eq(compileJobs.kbId, kbId))
      .orderBy(desc(compileJobs.createdAt));
    return rows.map(mapPgCompileJob);
  }

  async listCompileJobsPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: CompileJob[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [eq(compileJobs.kbId, kbId)];
    const needle = options.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(${compileJobs.id} || ' ' || ${compileJobs.status} || ' ' || ${compileJobs.type} || ' ' || coalesce(${compileJobs.message}, '')) ILIKE ${pattern} ESCAPE '\\'`,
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
    const [countRows, rows] = await Promise.all([
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(compileJobs)
        .where(whereClause),
      this.db
        .select()
        .from(compileJobs)
        .where(whereClause)
        .orderBy(orderExpr, desc(compileJobs.id))
        .limit(limit)
        .offset(offset),
    ]);
    return {
      items: rows.map(mapPgCompileJob),
      total: Number(countRows[0]?.count ?? 0),
    };
  }

  async getWorkspaceKbAggregates(
    workspaceId: string,
  ): Promise<Map<string, WorkspaceKbAggregate>> {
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

    const [sourceRows, claimRows, latestJobRows, lastCompleteRows] =
      await Promise.all([
        this.sqlClient.unsafe<
          Array<{
            kb_id: string;
            id: string;
            content_hash: string | null;
            updated_at: string;
          }>
        >(
          `SELECT ds.kb_id, ds.id, ds.content_hash, ds.updated_at
           FROM data_sources ds
           JOIN knowledge_bases kb ON kb.id = ds.kb_id
           WHERE kb.workspace_id = $1
           ORDER BY ds.kb_id ASC, ds.id ASC`,
          [workspaceId],
        ),
        this.sqlClient.unsafe<
          Array<{ kb_id: string; page: string; updated_at: string }>
        >(
          `SELECT pc.kb_id, pc.page, pc.updated_at
           FROM page_claims pc
           JOIN knowledge_bases kb ON kb.id = pc.kb_id
           WHERE kb.workspace_id = $1
           ORDER BY pc.kb_id ASC, pc.page ASC`,
          [workspaceId],
        ),
        this.sqlClient.unsafe<Array<{ kb_id: string; status: string }>>(
          `SELECT kb_id, status FROM (
             SELECT kb_id, status,
                    ROW_NUMBER() OVER (PARTITION BY kb_id ORDER BY created_at DESC, id DESC) AS rn
             FROM compile_jobs
             WHERE workspace_id = $1
           ) ranked WHERE rn = 1`,
          [workspaceId],
        ),
        this.sqlClient.unsafe<
          Array<{ kb_id: string; compiled_at: string | null }>
        >(
          `SELECT kb_id, MAX(coalesce(finished_at, updated_at)) AS compiled_at
           FROM compile_jobs
           WHERE workspace_id = $1 AND status = 'complete'
           GROUP BY kb_id`,
          [workspaceId],
        ),
      ]);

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

    for (const row of latestJobRows) {
      ensure(row.kb_id).lastJobStatus = row.status;
    }
    for (const row of lastCompleteRows) {
      ensure(row.kb_id).lastCompiledAt = row.compiled_at;
    }

    return result;
  }

  async getCompileJob(jobId: string): Promise<CompileJob | null> {
    const rows = await this.db
      .select()
      .from(compileJobs)
      .where(eq(compileJobs.id, jobId))
      .limit(1);
    return rows[0] ? mapPgCompileJob(rows[0]) : null;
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
    await this.db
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
      });
    return job;
  }

  async saveCompileJobOptions(
    jobId: string,
    options: Record<string, unknown>,
  ): Promise<void> {
    await this.db
      .insert(compileJobOptions)
      .values({ jobId, optionsJson: options })
      .onConflictDoUpdate({
        target: compileJobOptions.jobId,
        set: { optionsJson: options },
      });
  }

  async getCompileJobOptions(jobId: string): Promise<Record<string, unknown>> {
    const rows = await this.db
      .select()
      .from(compileJobOptions)
      .where(eq(compileJobOptions.jobId, jobId))
      .limit(1);
    return rows[0] ? asRecord(rows[0].optionsJson) : {};
  }

  async claimNextPendingCompileJob(): Promise<CompileJob | null> {
    return this.db.transaction(async (tx) => {
      const candidates = await tx
        .select()
        .from(compileJobs)
        .where(eq(compileJobs.status, "pending"))
        .orderBy(asc(compileJobs.createdAt))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!candidates[0]) return null;
      const now = new Date().toISOString();
      const updated = await tx
        .update(compileJobs)
        .set({
          status: "planning",
          progress: 5,
          currentStep: "planning",
          message: "Claimed by compile worker",
          startedAt: now,
          updatedAt: now,
        })
        .where(eq(compileJobs.id, candidates[0].id))
        .returning();
      return updated[0] ? mapPgCompileJob(updated[0]) : null;
    });
  }

  async createAuditLog(entry: AuditLogRecord): Promise<void> {
    await this.db.insert(auditLogs).values({
      id: entry.id,
      workspaceId: entry.workspaceId,
      actorKeyId: entry.actorKeyId,
      actorRole: entry.actorRole,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      requestId: entry.requestId,
      traceId: entry.traceId ?? null,
      metadataJson: entry.metadata,
      createdAt: entry.createdAt,
    });
  }

  async listAuditLogs(
    workspaceId: string,
    limit: number,
    offset = 0,
    sortOrder: "asc" | "desc" = "desc",
  ): Promise<AuditLogRecord[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const safeOffset = Math.max(0, Math.trunc(offset));
    const orderClause =
      sortOrder === "asc"
        ? asc(auditLogs.createdAt)
        : desc(auditLogs.createdAt);
    const rows = await this.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, workspaceId))
      .orderBy(orderClause)
      .limit(bounded)
      .offset(safeOffset);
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
      metadata: asRecord(row.metadataJson),
      createdAt: row.createdAt,
    }));
  }

  async countAuditLogs(workspaceId: string): Promise<number> {
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditLogs)
      .where(eq(auditLogs.workspaceId, workspaceId));
    return Number(rows[0]?.count ?? 0);
  }

  async createKbRun(run: KbRunRecord): Promise<KbRunRecord> {
    await this.db.insert(kbRuns).values({
      id: run.id,
      kbId: run.kbId,
      workspaceId: run.workspaceId,
      mode: run.mode,
      language: run.language,
      status: run.status,
      initialProvenanceJson: [...run.initialProvenance],
      planJson: run.plan,
      completedPagesJson: run.completedPages,
      summary: run.summary ?? null,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      finishedAt: run.finishedAt ?? null,
    });
    return run;
  }

  async getKbRun(sessionId: string): Promise<KbRunRecord | null> {
    const rows = await this.db
      .select()
      .from(kbRuns)
      .where(eq(kbRuns.id, sessionId))
      .limit(1);
    return rows[0] ? mapPgKbRun(rows[0]) : null;
  }

  async updateKbRun(run: KbRunRecord): Promise<KbRunRecord> {
    await this.db
      .update(kbRuns)
      .set({
        status: run.status,
        planJson: run.plan,
        completedPagesJson: run.completedPages,
        summary: run.summary ?? null,
        updatedAt: run.updatedAt,
        finishedAt: run.finishedAt ?? null,
      })
      .where(eq(kbRuns.id, run.id));
    return run;
  }

  async getPageClaims(kbId: string, page: string): Promise<PageClaims | null> {
    const rows = await this.db
      .select()
      .from(pageClaims)
      .where(and(eq(pageClaims.kbId, kbId), eq(pageClaims.page, page)))
      .limit(1);
    return rows[0]?.claimsJson
      ? (parseJsonValue<PageClaims>(rows[0].claimsJson) ?? null)
      : null;
  }

  async getPageClaimsUpdatedAt(
    kbId: string,
    page: string,
  ): Promise<string | null> {
    const rows = await this.db
      .select({ updatedAt: pageClaims.updatedAt })
      .from(pageClaims)
      .where(and(eq(pageClaims.kbId, kbId), eq(pageClaims.page, page)))
      .limit(1);
    return rows[0]?.updatedAt ?? null;
  }

  async listKbPageClaims(kbId: string): Promise<Map<string, PageClaims>> {
    const rows = await this.db
      .select()
      .from(pageClaims)
      .where(eq(pageClaims.kbId, kbId))
      .orderBy(asc(pageClaims.page));
    const map = new Map<string, PageClaims>();
    for (const row of rows) {
      const parsed = parseJsonValue<PageClaims>(row.claimsJson);
      if (parsed) {
        map.set(row.page, parsed);
      }
    }
    return map;
  }

  async upsertPageClaims(
    kbId: string,
    page: string,
    claims: PageClaims,
  ): Promise<void> {
    const updatedAt = new Date().toISOString();
    await this.db
      .insert(pageClaims)
      .values({ kbId, page, claimsJson: claims, updatedAt })
      .onConflictDoUpdate({
        target: [pageClaims.kbId, pageClaims.page],
        set: { claimsJson: claims, updatedAt },
      });
  }

  async deletePageClaims(kbId: string, page: string): Promise<void> {
    await this.db
      .delete(pageClaims)
      .where(and(eq(pageClaims.kbId, kbId), eq(pageClaims.page, page)));
  }

  async replacePageSections(
    kbId: string,
    page: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select({
          section: wikiSections.section,
          contentHash: wikiSections.contentHash,
        })
        .from(wikiSections)
        .where(and(eq(wikiSections.kbId, kbId), eq(wikiSections.page, page)));
      const existingMap = new Map(
        existingRows.map((row) => [row.section, row.contentHash]),
      );
      const nextSections = new Set(entries.map((entry) => entry.section));
      const toRemove = existingRows
        .map((row) => row.section)
        .filter((section) => !nextSections.has(section));
      const toUpsert = entries.filter((entry) => {
        const existingHash = existingMap.get(entry.section);
        return (
          existingHash === undefined ||
          existingHash === null ||
          entry.contentHash === undefined ||
          existingHash !== entry.contentHash
        );
      });

      for (const section of toRemove) {
        await tx
          .delete(wikiSections)
          .where(
            and(
              eq(wikiSections.kbId, kbId),
              eq(wikiSections.page, page),
              eq(wikiSections.section, section),
            ),
          );
      }

      if (toUpsert.length > 0) {
        const now = new Date().toISOString();
        await tx
          .insert(wikiSections)
          .values(
            toUpsert.map((entry) => ({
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
              sourcePaths: entry.sourcePaths,
              excerpt: entry.excerpt,
              contentHash: entry.contentHash ?? null,
              updatedAt: now,
            })),
          )
          .onConflictDoUpdate({
            target: [
              wikiSections.kbId,
              wikiSections.page,
              wikiSections.section,
            ],
            set: {
              ref: sql`excluded.ref`,
              title: sql`excluded.title`,
              heading: sql`excluded.heading`,
              description: sql`excluded.description`,
              identifiers: sql`excluded.identifiers`,
              prose: sql`excluded.prose`,
              sourcePaths: sql`excluded.source_paths`,
              excerpt: sql`excluded.excerpt`,
              contentHash: sql`excluded.content_hash`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      }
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
    await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select({
          page: wikiSections.page,
          section: wikiSections.section,
          contentHash: wikiSections.contentHash,
        })
        .from(wikiSections)
        .where(eq(wikiSections.kbId, kbId));
      const existingMap = new Map(
        existingRows.map((row) => [
          `${row.page}\0${row.section}`,
          row.contentHash,
        ]),
      );
      const nextKeys = new Set(
        entries.map((entry) => `${entry.page}\0${entry.section}`),
      );
      const toRemove = existingRows.filter(
        (row) => !nextKeys.has(`${row.page}\0${row.section}`),
      );
      const toUpsert = entries.filter((entry) => {
        const existingHash = existingMap.get(`${entry.page}\0${entry.section}`);
        return (
          existingHash === undefined ||
          existingHash === null ||
          entry.contentHash === undefined ||
          existingHash !== entry.contentHash
        );
      });

      for (const row of toRemove) {
        await tx
          .delete(wikiSections)
          .where(
            and(
              eq(wikiSections.kbId, kbId),
              eq(wikiSections.page, row.page),
              eq(wikiSections.section, row.section),
            ),
          );
      }

      if (toUpsert.length > 0) {
        const now = new Date().toISOString();
        const BATCH_SIZE = 200;
        for (let i = 0; i < toUpsert.length; i += BATCH_SIZE) {
          const batch = toUpsert.slice(i, i + BATCH_SIZE);
          await tx
            .insert(wikiSections)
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
                sourcePaths: entry.sourcePaths,
                excerpt: entry.excerpt,
                contentHash: entry.contentHash ?? null,
                updatedAt: now,
              })),
            )
            .onConflictDoUpdate({
              target: [
                wikiSections.kbId,
                wikiSections.page,
                wikiSections.section,
              ],
              set: {
                ref: sql`excluded.ref`,
                title: sql`excluded.title`,
                heading: sql`excluded.heading`,
                description: sql`excluded.description`,
                identifiers: sql`excluded.identifiers`,
                prose: sql`excluded.prose`,
                sourcePaths: sql`excluded.source_paths`,
                excerpt: sql`excluded.excerpt`,
                contentHash: sql`excluded.content_hash`,
                updatedAt: sql`excluded.updated_at`,
              },
            });
        }
      }
    });
  }

  async deletePageSections(kbId: string, page: string): Promise<void> {
    await this.db
      .delete(wikiSections)
      .where(and(eq(wikiSections.kbId, kbId), eq(wikiSections.page, page)));
  }

  async listExternalSyncConnections(
    kbId?: string,
  ): Promise<StoredSyncConnection[]> {
    const rows = kbId
      ? await this.db
          .select()
          .from(externalSyncConnections)
          .where(eq(externalSyncConnections.kbId, kbId))
          .orderBy(desc(externalSyncConnections.createdAt))
      : await this.db
          .select()
          .from(externalSyncConnections)
          .orderBy(desc(externalSyncConnections.createdAt));
    return rows.map(mapPgSyncConnection);
  }

  async listScheduledSyncConnections(): Promise<StoredSyncConnection[]> {
    const rows = await this.db
      .select()
      .from(externalSyncConnections)
      .where(
        and(
          eq(externalSyncConnections.status, "active"),
          isNotNull(externalSyncConnections.syncSchedule),
        ),
      )
      .orderBy(asc(externalSyncConnections.createdAt));
    return rows.map(mapPgSyncConnection);
  }

  async getExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<StoredSyncConnection | null> {
    const rows = await this.db
      .select()
      .from(externalSyncConnections)
      .where(
        and(
          eq(externalSyncConnections.kbId, kbId),
          eq(externalSyncConnections.id, connectionId),
        ),
      )
      .limit(1);
    return rows[0] ? mapPgSyncConnection(rows[0]) : null;
  }

  async getExternalSyncConnectionById(
    connectionId: string,
  ): Promise<StoredSyncConnection | null> {
    const rows = await this.db
      .select()
      .from(externalSyncConnections)
      .where(eq(externalSyncConnections.id, connectionId))
      .limit(1);
    return rows[0] ? mapPgSyncConnection(rows[0]) : null;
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
      autoCompile: record.autoCompile,
      syncDeletions: record.syncDeletions,
      encryptedConfig: record.encryptedConfig,
      lastSyncAt: record.lastSyncAt,
      lastSyncStatus: record.lastSyncStatus,
      lastSyncCursorJson: record.lastSyncCursor,
      lastSyncSummaryJson: record.lastSyncSummary,
      errorMessage: record.errorMessage,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    await this.db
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
      });
    return record;
  }

  async deleteExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<boolean> {
    const deleted = await this.db
      .delete(externalSyncConnections)
      .where(
        and(
          eq(externalSyncConnections.kbId, kbId),
          eq(externalSyncConnections.id, connectionId),
        ),
      )
      .returning({ id: externalSyncConnections.id });
    return deleted.length > 0;
  }

  async createSyncRunLog(log: SyncRunLog): Promise<SyncRunLog> {
    await this.db.insert(syncRunLogs).values({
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
    });
    return log;
  }

  async updateSyncRunLog(log: SyncRunLog): Promise<SyncRunLog> {
    await this.db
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
      .where(eq(syncRunLogs.id, log.id));
    return log;
  }

  async listSyncRunLogs(
    connectionId: string,
    limit: number,
    offset = 0,
  ): Promise<SyncRunLog[]> {
    const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
    const safeOffset = Math.max(0, Math.trunc(offset));
    const rows = await this.db
      .select()
      .from(syncRunLogs)
      .where(eq(syncRunLogs.connectionId, connectionId))
      .orderBy(desc(syncRunLogs.startedAt), desc(syncRunLogs.id))
      .limit(bounded)
      .offset(safeOffset);
    return rows.map(mapPgSyncRunLog);
  }

  async countSyncRunLogs(connectionId: string): Promise<number> {
    const rows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(syncRunLogs)
      .where(eq(syncRunLogs.connectionId, connectionId));
    return Number(rows[0]?.count ?? 0);
  }

  async deleteKbSections(kbId: string): Promise<void> {
    await this.db.delete(wikiSections).where(eq(wikiSections.kbId, kbId));
  }

  async searchSections(
    search: SectionSearchQuery,
  ): Promise<IndexedSectionHit[]> {
    const candidateLimit = Math.max(search.limit * 5, 30);
    const hits =
      search.mode === "exact"
        ? await this.runExactSearch(search, candidateLimit)
        : await this.runLexicalSearch(search, candidateLimit);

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
    const limit = Math.max(1, Math.min(50, search.limit));
    const hasCjk = PG_CJK_CHAR_PATTERN.test(search.query);

    if (search.mode !== "exact" && !hasCjk) {
      const tsParams: unknown[] = [search.query];
      const tsFilters: string[] = [];
      if (search.workspaceId) {
        tsParams.push(search.workspaceId);
        tsFilters.push(`kb.workspace_id = $${tsParams.length}`);
      }
      if (search.kbIds && search.kbIds.length > 0) {
        tsParams.push(this.sqlClient.array(search.kbIds, "TEXT"));
        tsFilters.push(`sc.kb_id = ANY($${tsParams.length})`);
      }
      tsParams.push(limit);
      const limitParam = `$${tsParams.length}`;
      const scopeSql =
        tsFilters.length > 0 ? `AND ${tsFilters.join(" AND ")}` : "";

      const rows = await this.sqlClient.unsafe<PgChunkHitRow[]>(
        `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id,
                ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content,
                ts_rank_cd(
                  setweight(to_tsvector('simple', ds.name), 'A') ||
                  setweight(to_tsvector('simple', sc.content), 'C'),
                  plainto_tsquery('simple', $1)
                )::double precision AS score
         FROM source_chunks sc
         JOIN data_sources ds ON ds.id = sc.source_id
         JOIN knowledge_bases kb ON kb.id = sc.kb_id
         WHERE to_tsvector('simple', ds.name || ' ' || sc.content) @@ plainto_tsquery('simple', $1) ${scopeSql}
         ORDER BY score DESC, sc.chunk_index ASC
         LIMIT ${limitParam}`,
        tsParams,
      );
      if (rows.length > 0) {
        return rows.map(mapPgChunkHit);
      }
    }

    const needles = buildPgSearchNeedles(search.query, search.terms);
    if (needles.length === 0) return [];

    const params: unknown[] = [];
    const scoreParts: string[] = [];
    const matchParts: string[] = [];
    for (const needle of needles) {
      params.push(`%${escapePgLike(needle)}%`);
      const p = `$${params.length}`;
      scoreParts.push(
        `(CASE WHEN ds.name ILIKE ${p} ESCAPE '\\' THEN 4 ELSE 0 END + CASE WHEN sc.content ILIKE ${p} ESCAPE '\\' THEN 1 ELSE 0 END)`,
      );
      matchParts.push(
        `(ds.name ILIKE ${p} ESCAPE '\\' OR sc.content ILIKE ${p} ESCAPE '\\')`,
      );
    }

    const scopeFilters: string[] = [`(${matchParts.join(" OR ")})`];
    if (search.workspaceId) {
      params.push(search.workspaceId);
      scopeFilters.push(`kb.workspace_id = $${params.length}`);
    }
    if (search.kbIds && search.kbIds.length > 0) {
      params.push(this.sqlClient.array(search.kbIds, "TEXT"));
      scopeFilters.push(`sc.kb_id = ANY($${params.length})`);
    }
    params.push(limit);
    const limitParam = `$${params.length}`;

    const rows = await this.sqlClient.unsafe<PgChunkHitRow[]>(
      `SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id,
              ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content,
              (${scoreParts.join(" + ")})::double precision AS score
       FROM source_chunks sc
       JOIN data_sources ds ON ds.id = sc.source_id
       JOIN knowledge_bases kb ON kb.id = sc.kb_id
       WHERE ${scopeFilters.join(" AND ")}
       ORDER BY score DESC, sc.chunk_index ASC
       LIMIT ${limitParam}`,
      params,
    );
    return rows.map(mapPgChunkHit);
  }

  private async runExactSearch(
    search: SectionSearchQuery,
    limit: number,
  ): Promise<IndexedSectionHit[]> {
    const needles = buildPgSearchNeedles(search.query, search.terms);
    if (needles.length === 0) return [];

    const params: unknown[] = [];
    const scoreParts: string[] = [];
    const matchParts: string[] = [];
    for (const needle of needles) {
      params.push(`%${escapePgLike(needle)}%`);
      const p = `$${params.length}`;
      scoreParts.push(
        `(CASE WHEN title ILIKE ${p} ESCAPE '\\' THEN 8 ELSE 0 END +
          CASE WHEN heading ILIKE ${p} ESCAPE '\\' THEN 6 ELSE 0 END +
          CASE WHEN description ILIKE ${p} ESCAPE '\\' THEN 4 ELSE 0 END +
          CASE WHEN identifiers ILIKE ${p} ESCAPE '\\' THEN 3 ELSE 0 END +
          CASE WHEN prose ILIKE ${p} ESCAPE '\\' THEN 1 ELSE 0 END)`,
      );
      matchParts.push(
        `((title || ' ' || heading || ' ' || description || ' ' || identifiers || ' ' || prose) ILIKE ${p} ESCAPE '\\')`,
      );
    }

    const filters: string[] = [`(${matchParts.join(" OR ")})`];
    if (search.workspaceId) {
      params.push(search.workspaceId);
      filters.push(`workspace_id = $${params.length}`);
    }
    if (search.kbIds && search.kbIds.length > 0) {
      params.push(this.sqlClient.array(search.kbIds, "TEXT"));
      filters.push(`kb_id = ANY($${params.length})`);
    }
    params.push(limit);
    const limitParam = `$${params.length}`;

    const rows = await this.sqlClient.unsafe<PgSectionHitRow[]>(
      `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
              (${scoreParts.join(" + ")})::double precision AS score
       FROM wiki_sections
       WHERE ${filters.join(" AND ")}
       ORDER BY score DESC
       LIMIT ${limitParam}`,
      params,
    );
    return rows.map(mapPgSectionHit);
  }

  private async runLexicalSearch(
    search: SectionSearchQuery,
    limit: number,
  ): Promise<IndexedSectionHit[]> {
    const hasCjk = PG_CJK_CHAR_PATTERN.test(search.query);
    const params: unknown[] = [];
    const filters: string[] = [];

    if (search.workspaceId) {
      params.push(search.workspaceId);
      filters.push(`workspace_id = $${params.length}`);
    }
    if (search.kbIds && search.kbIds.length > 0) {
      params.push(this.sqlClient.array(search.kbIds, "TEXT"));
      filters.push(`kb_id = ANY($${params.length})`);
    }

    if (this.hasPgSearch && !hasCjk) {
      const escaped = search.terms
        .map((t) => t.replaceAll('"', "").trim())
        .filter(Boolean)
        .join(" OR ");
      if (escaped) {
        const bm25Expr = `title:(${escaped})^8 OR heading:(${escaped})^6 OR description:(${escaped})^4 OR identifiers:(${escaped})^3 OR prose:(${escaped})`;
        params.push(bm25Expr);
        const queryParam = `$${params.length}`;
        params.push(limit);
        const limitParam = `$${params.length}`;
        const scopeSql =
          filters.length > 0 ? `AND ${filters.join(" AND ")}` : "";
        try {
          const rows = await this.sqlClient.unsafe<PgSectionHitRow[]>(
            `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
                    paradedb.score(id) AS score
             FROM wiki_sections
             WHERE id @@@ paradedb.parse(${queryParam}) ${scopeSql}
             ORDER BY score DESC
             LIMIT ${limitParam}`,
            params,
          );
          if (rows.length > 0) {
            return rows.map(mapPgSectionHit);
          }
        } catch {
          void 0;
        }
      }
    }

    if (!hasCjk) {
      const tsParams: unknown[] = [search.query];
      const tsFilters: string[] = [];
      if (search.workspaceId) {
        tsParams.push(search.workspaceId);
        tsFilters.push(`workspace_id = $${tsParams.length}`);
      }
      if (search.kbIds && search.kbIds.length > 0) {
        tsParams.push(this.sqlClient.array(search.kbIds, "TEXT"));
        tsFilters.push(`kb_id = ANY($${tsParams.length})`);
      }
      tsParams.push(limit);
      const limitParam = `$${tsParams.length}`;
      const scopeSql =
        tsFilters.length > 0 ? `AND ${tsFilters.join(" AND ")}` : "";

      const rows = await this.sqlClient.unsafe<PgSectionHitRow[]>(
        `SELECT kb_id, workspace_id, page, section, ref, title, heading, description, prose, source_paths, excerpt,
                ts_rank_cd(
                  setweight(to_tsvector('simple', title), 'A') ||
                  setweight(to_tsvector('simple', heading), 'A') ||
                  setweight(to_tsvector('simple', description), 'B') ||
                  setweight(to_tsvector('simple', identifiers), 'C') ||
                  setweight(to_tsvector('simple', prose), 'D'),
                  plainto_tsquery('simple', $1)
                ) AS score
         FROM wiki_sections
         WHERE (
           to_tsvector('simple', title || ' ' || heading || ' ' || description || ' ' || identifiers || ' ' || prose)
           @@ plainto_tsquery('simple', $1)
         ) ${scopeSql}
         ORDER BY score DESC
         LIMIT ${limitParam}`,
        tsParams,
      );
      if (rows.length > 0) {
        return rows.map(mapPgSectionHit);
      }
    }

    return this.runExactSearch(search, limit);
  }
}

const PG_CJK_CHAR_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function escapePgLike(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

function buildPgSearchNeedles(
  rawQuery: string,
  terms: readonly string[],
): string[] {
  return Array.from(new Set([rawQuery.trim(), ...terms.map((t) => t.trim())]))
    .filter((value) => value.length > 0)
    .slice(0, 12);
}

function mapPgChunkHit(row: PgChunkHitRow): IndexedSourceChunkHit {
  return {
    chunkId: row.chunk_id,
    kbId: row.kb_id,
    workspaceId: row.workspace_id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    ...(row.source_uri ? { sourceUri: row.source_uri } : {}),
    chunkIndex: row.chunk_index,
    content: row.content,
    score: Math.max(0.001, Number(row.score ?? 0)),
  };
}

function parseJsonValue<T>(value: unknown): T | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return undefined;
    }
  }
  return value as T;
}

function asRecord(value: unknown): Record<string, unknown> {
  const parsed = parseJsonValue<unknown>(value);
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

function mapPgWorkspace(row: typeof workspaces.$inferSelect): Workspace {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgMember(
  row: typeof workspaceMembers.$inferSelect,
): WorkspaceMember {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    email: row.email,
    ...(row.name ? { name: row.name } : {}),
    role: row.role as RbacRole,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgApiKey(row: typeof apiKeys.$inferSelect): StoredApiKeyRecord {
  const rawScopes = parseJsonValue<unknown>(row.scopesJson);
  const scopes = Array.isArray(rawScopes)
    ? rawScopes.filter((item): item is string => typeof item === "string")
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
    isGlobalDevKey: row.isGlobalDevKey,
  };
}

function mapPgKb(row: typeof knowledgeBases.$inferSelect): KnowledgeBase {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    mode: row.mode as KnowledgeBase["mode"],
    language: row.language,
    ...(row.storagePath ? { storagePath: row.storagePath } : {}),
    ...(row.gitBranch ? { gitBranch: row.gitBranch } : {}),
    pageCount: row.pageCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgDataSource(row: typeof dataSources.$inferSelect): DataSource {
  const metadata = { ...asRecord(row.metadataJson) };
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
    config: asRecord(row.configJson),
    ...(row.contentHash ? { contentHash: row.contentHash } : {}),
    metadata,
    ...(row.lastSyncedAt ? { lastSyncedAt: row.lastSyncedAt } : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgSyncConnection(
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
    autoCompile: row.autoCompile,
    syncDeletions: row.syncDeletions,
    encryptedConfig: row.encryptedConfig,
    lastSyncAt: row.lastSyncAt ?? null,
    lastSyncStatus: (row.lastSyncStatus as SyncRunStatus | null) ?? null,
    lastSyncCursor: row.lastSyncCursorJson
      ? asRecord(row.lastSyncCursorJson)
      : null,
    lastSyncSummary: row.lastSyncSummaryJson
      ? asRecord(row.lastSyncSummaryJson)
      : null,
    errorMessage: row.errorMessage ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgSyncRunLog(row: typeof syncRunLogs.$inferSelect): SyncRunLog {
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

function mapPgCompileJob(row: typeof compileJobs.$inferSelect): CompileJob {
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

function mapPgKbRun(row: typeof kbRuns.$inferSelect): KbRunRecord {
  const initialProvenance = parseJsonValue<unknown>(row.initialProvenanceJson);
  const completedPages = parseJsonValue<unknown>(row.completedPagesJson);
  const plan = parseJsonValue<KbRunPlan>(row.planJson) ?? null;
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
    initialProvenance: Array.isArray(initialProvenance)
      ? (initialProvenance as PersistedGeneratedProvenanceSnapshot)
      : [],
    plan,
    completedPages: Array.isArray(completedPages)
      ? completedPages.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
    ...(row.summary ? { summary: row.summary } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
  };
}

function mapPgSectionHit(row: PgSectionHitRow): IndexedSectionHit {
  const rawPaths = parseJsonValue<unknown>(row.source_paths);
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
    sourcePaths: Array.isArray(rawPaths)
      ? rawPaths.filter((item): item is string => typeof item === "string")
      : [],
    score: Number(row.score ?? 0),
  };
}
