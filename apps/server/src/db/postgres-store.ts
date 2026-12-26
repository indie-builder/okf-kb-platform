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
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import { type BunSQLDatabase, drizzle } from "drizzle-orm/bun-sql";
import { computePathBoost, computeRrfScore } from "../rag/embeddings.js";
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
  KbRunPlan,
  KbRunRecord,
  SectionIndexEntry,
  SectionSearchQuery,
  SourceChunkRecord,
  StoredApiKeyRecord,
  StoredSyncConnection,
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

export class PostgresDatabaseStore implements DatabaseStore {
  private readonly sqlClient: SQL;
  private readonly db: PgOrm;
  private hasPgSearch = false;
  private hasPgVector = false;

  constructor(databaseUrl: string, poolMax = 20) {
    this.sqlClient = new SQL({ url: databaseUrl, max: poolMax });
    this.db = drizzle({ client: this.sqlClient, schema: postgresSchema });
  }

  async init(): Promise<MigrationResult> {
    const migrationResult = await applyPostgresMigrations(this.sqlClient);

    const vectorCol = await this.sqlClient.unsafe<Array<{ exists: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_name = 'wiki_sections' AND column_name = 'embedding'
       ) AS exists`,
    );
    this.hasPgVector = Boolean(vectorCol[0]?.exists);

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

  async listCompileJobs(kbId: string): Promise<CompileJob[]> {
    const rows = await this.db
      .select()
      .from(compileJobs)
      .where(eq(compileJobs.kbId, kbId))
      .orderBy(desc(compileJobs.createdAt));
    return rows.map(mapPgCompileJob);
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
    if (!this.hasPgVector) {
      await this.db.transaction(async (tx) => {
        await tx
          .delete(wikiSections)
          .where(and(eq(wikiSections.kbId, kbId), eq(wikiSections.page, page)));
        if (entries.length > 0) {
          const now = new Date().toISOString();
          await tx.insert(wikiSections).values(
            entries.map((entry) => ({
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
              embeddingJson: entry.embedding ?? null,
              updatedAt: now,
            })),
          );
        }
      });
      return;
    }

    await this.sqlClient.begin(async (tx) => {
      await tx.unsafe(
        "DELETE FROM wiki_sections WHERE kb_id = $1 AND page = $2",
        [kbId, page],
      );
      await this.insertVectorSections(tx, entries);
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
    if (!this.hasPgVector) {
      await this.db.transaction(async (tx) => {
        await tx.delete(wikiSections).where(eq(wikiSections.kbId, kbId));
        if (entries.length > 0) {
          const now = new Date().toISOString();
          const BATCH_SIZE = 200;
          for (let i = 0; i < entries.length; i += BATCH_SIZE) {
            const batch = entries.slice(i, i + BATCH_SIZE);
            await tx.insert(wikiSections).values(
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
                embeddingJson: entry.embedding ?? null,
                updatedAt: now,
              })),
            );
          }
        }
      });
      return;
    }

    await this.sqlClient.begin(async (tx) => {
      await tx.unsafe("DELETE FROM wiki_sections WHERE kb_id = $1", [kbId]);
      await this.insertVectorSections(tx, entries);
    });
  }

  async getSectionEmbeddingsByHash(
    kbId: string,
    contentHashes: readonly string[],
  ): Promise<Map<string, number[]>> {
    const uniqueHashes = Array.from(new Set(contentHashes.filter(Boolean)));
    const result = new Map<string, number[]>();
    if (uniqueHashes.length === 0) return result;

    if (this.hasPgVector) {
      const rows = await this.sqlClient.unsafe<
        Array<{ content_hash: string; embedding_text: string | null }>
      >(
        `SELECT content_hash, embedding::text AS embedding_text
         FROM wiki_sections
         WHERE kb_id = $1 AND content_hash = ANY($2) AND embedding IS NOT NULL`,
        [kbId, this.sqlClient.array(uniqueHashes, "TEXT")],
      );
      for (const row of rows) {
        if (row.content_hash && row.embedding_text) {
          const vector = parseJsonValue<number[]>(row.embedding_text);
          if (Array.isArray(vector) && vector.length > 0) {
            result.set(row.content_hash, vector);
          }
        }
      }
      return result;
    }

    const rows = await this.db
      .select({
        contentHash: wikiSections.contentHash,
        embeddingJson: wikiSections.embeddingJson,
      })
      .from(wikiSections)
      .where(
        and(
          eq(wikiSections.kbId, kbId),
          inArray(wikiSections.contentHash, uniqueHashes),
        ),
      );
    for (const row of rows) {
      if (row.contentHash && Array.isArray(row.embeddingJson)) {
        result.set(row.contentHash, row.embeddingJson);
      }
    }
    return result;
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

  private async insertVectorSections(
    tx: Pick<SQL, "unsafe">,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const now = new Date().toISOString();
    for (const entry of entries) {
      const embeddingValue = entry.embedding
        ? `[${entry.embedding.join(",")}]`
        : null;
      await tx.unsafe(
        `INSERT INTO wiki_sections (kb_id, workspace_id, page, section, ref, title, heading, description, identifiers, prose, source_paths, excerpt, content_hash, embedding, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13, $14::vector, $15)`,
        [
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
          JSON.stringify(entry.sourcePaths),
          entry.excerpt,
          entry.contentHash ?? null,
          embeddingValue,
          now,
        ],
      );
    }
  }

  async searchSections(
    search: SectionSearchQuery,
  ): Promise<IndexedSectionHit[]> {
    const candidateLimit = Math.max(search.limit * 5, 30);
    const lexicalHits =
      search.mode === "semantic"
        ? []
        : await this.runLexicalSearch(search, candidateLimit);
    const semanticHits =
      search.mode !== "lexical" && this.hasPgVector && search.queryEmbedding
        ? await this.runSemanticSearch(
            search,
            search.queryEmbedding,
            candidateLimit,
          )
        : [];

    if (search.mode === "semantic" && semanticHits.length > 0) {
      return semanticHits
        .map((hit) => ({
          ...hit,
          score:
            hit.score *
            computePathBoost(hit.sourcePaths, hit.page, search.paths),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, search.limit);
    }

    if (semanticHits.length === 0) {
      const base =
        lexicalHits.length > 0
          ? lexicalHits
          : await this.runLexicalSearch(search, candidateLimit);
      return base
        .map((hit) => ({
          ...hit,
          score:
            hit.score *
            computePathBoost(hit.sourcePaths, hit.page, search.paths),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, search.limit);
    }

    const merged = new Map<
      string,
      { hit: IndexedSectionHit; lexicalRank?: number; semanticRank?: number }
    >();
    lexicalHits.forEach((hit, index) => {
      merged.set(`${hit.kbId}::${hit.ref}`, { hit, lexicalRank: index + 1 });
    });
    semanticHits.forEach((hit, index) => {
      const key = `${hit.kbId}::${hit.ref}`;
      const existing = merged.get(key);
      if (existing) {
        existing.semanticRank = index + 1;
      } else {
        merged.set(key, { hit, semanticRank: index + 1 });
      }
    });

    return [...merged.values()]
      .map(({ hit, lexicalRank, semanticRank }) => ({
        ...hit,
        score:
          computeRrfScore(lexicalRank, semanticRank) *
          computePathBoost(hit.sourcePaths, hit.page, search.paths),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, search.limit);
  }

  private async runLexicalSearch(
    search: SectionSearchQuery,
    limit: number,
  ): Promise<IndexedSectionHit[]> {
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

    if (this.hasPgSearch) {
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
          // Fall back to PostgreSQL full-text search
        }
      }
    }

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
    return rows.map(mapPgSectionHit);
  }

  private async runSemanticSearch(
    search: SectionSearchQuery,
    queryEmbedding: readonly number[],
    limit: number,
  ): Promise<IndexedSectionHit[]> {
    const vectorLiteral = `[${queryEmbedding.join(",")}]`;
    const params: unknown[] = [vectorLiteral];
    const filters: string[] = ["embedding IS NOT NULL"];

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
              (1 - (embedding <=> $1::vector)) AS score
       FROM wiki_sections
       WHERE ${filters.join(" AND ")}
       ORDER BY embedding <=> $1::vector ASC
       LIMIT ${limitParam}`,
      params,
    );
    return rows.map(mapPgSectionHit);
  }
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
