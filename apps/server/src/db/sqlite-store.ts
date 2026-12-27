import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type {
  ApiKey,
  ApiKeyScope,
  AuthType,
  ChatFeedback,
  ChatFeedbackRating,
  ChatFeedbackTag,
  ChatGovernanceStatus,
  ChatMessage,
  ChatSession,
  ClaimOperation,
  CompileJob,
  DataSource,
  EffectiveQaProfile,
  InvitationRole,
  KbCitation,
  KbFaq,
  KbProposal,
  KbProposalPreflightSummary,
  KbProposalStatus,
  KbQaConfig,
  KnowledgeBase,
  OkfLintWarningDto,
  PageClaims,
  RbacRole,
  SessionClientType,
  SyncConnectionStatus,
  SyncMode,
  SyncRunLog,
  SyncRunStatus,
  SyncTrigger,
  SystemRole,
  UsageEventKind,
  UsageKindBreakdown,
  User,
  UserStatus,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceUsageSummary,
} from "@okf-kb/shared";
import { API_KEY_SCOPES, USAGE_EVENT_KINDS } from "@okf-kb/shared";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  or,
  type SQL as DrizzleSql,
  sql,
} from "drizzle-orm";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { computePathBoost } from "../rag/indexer.js";
import { conflict, forbidden, notFound } from "../services/errors.js";
import { applySqliteMigrations, type MigrationResult } from "./migrator.js";
import {
  apiKeys,
  auditLogs,
  chatFeedback,
  chatMessages,
  chatSessions,
  compileJobOptions,
  compileJobs,
  dataSources,
  externalSyncConnections,
  kbEmbeddings,
  kbFaqs,
  kbProposals,
  kbRuns,
  knowledgeBases,
  pageClaims,
  sessions,
  sourceChunks,
  sqliteSchema,
  syncRunLogs,
  usageEvents,
  users,
  wikiSections,
  workspaceInvitations,
  workspaceMembers,
  workspaces,
} from "./schema/sqlite.js";
import type {
  AcceptInvitationTransactionInput,
  AuditLogRecord,
  DatabaseStore,
  DbPingResult,
  IndexedSectionHit,
  IndexedSourceChunkHit,
  KbEmbeddingRecord,
  KbEmbeddingTargetKind,
  KbRunPlan,
  KbRunRecord,
  SectionIndexEntry,
  SectionSearchQuery,
  StoredKbProposalRecord,
  SetupBootstrapInput,
  SourceChunkRecord,
  SourceChunkSearchQuery,
  SqlPaginationOptions,
  StoredApiKeyRecord,
  StoredSessionRecord,
  StoredSyncConnection,
  StoredUserRecord,
  StoredWorkspaceInvitationRecord,
  UsageEventRecord,
  WorkspaceKbAggregate,
  WorkspaceMembershipWithWorkspace,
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

interface RawKnowledgeBaseRow {
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: string;
  language: string;
  storage_path: string | null;
  git_branch: string | null;
  page_count: number;
  qa_config_json: string | null;
  protect_stable_pages: number;
  created_at: string;
  updated_at: string;
}

interface RawKbFaqRow {
  id: string;
  kb_id: string;
  workspace_id: string;
  question: string;
  similar_questions_json: string;
  answer: string;
  source_page: string | null;
  tags_json: string;
  enabled: number;
  hit_count: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface RawWikiSectionRow {
  kb_id: string;
  workspace_id: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  excerpt: string;
  prose: string;
  source_paths_json: string;
}

interface RawSourceDigestRow {
  id: string;
  content_hash: string | null;
  updated_at: string;
}

export class SqliteDatabaseStore implements DatabaseStore {
  private readonly dbPath: string;
  private raw: Database | null = null;
  private orm: SqliteOrm | null = null;
  private stmtGetKb: Statement<RawKnowledgeBaseRow, [string]> | null = null;
  private stmtListEnabledFaqsSingle: Statement<RawKbFaqRow, [string]> | null =
    null;
  private stmtGetSectionByRef: Statement<
    RawWikiSectionRow,
    [string, string, string]
  > | null = null;
  private stmtGetKbSourcesDigest: Statement<
    RawSourceDigestRow,
    [string]
  > | null = null;
  private readonly kbSourcesDigestCache = new Map<string, string>();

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
    this.stmtGetKb?.finalize();
    this.stmtGetKb = null;
    this.stmtListEnabledFaqsSingle?.finalize();
    this.stmtListEnabledFaqsSingle = null;
    this.stmtGetSectionByRef?.finalize();
    this.stmtGetSectionByRef = null;
    this.stmtGetKbSourcesDigest?.finalize();
    this.stmtGetKbSourcesDigest = null;
    this.kbSourcesDigestCache.clear();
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

  async deleteWorkspace(id: string): Promise<boolean> {
    const deleted = this.db()
      .delete(workspaces)
      .where(eq(workspaces.id, id))
      .returning({ id: workspaces.id })
      .all();
    if (deleted.length > 0) {
      this.kbSourcesDigestCache.clear();
    }
    return deleted.length > 0;
  }

  async createWorkspaceWithOwner(
    workspace: Workspace,
    ownerMember: WorkspaceMember,
  ): Promise<{ workspace: Workspace; member: WorkspaceMember }> {
    const normalizedEmail = ownerMember.email.trim().toLowerCase();
    return this.db().transaction((tx) => {
      tx.insert(workspaces)
        .values({
          id: workspace.id,
          slug: workspace.slug,
          name: workspace.name,
          description: workspace.description ?? null,
          createdAt: workspace.createdAt,
          updatedAt: workspace.updatedAt,
        })
        .run();
      const effectiveUserId = ensureSqliteUserForMember(tx, {
        ...ownerMember,
        email: normalizedEmail,
      });
      const member: WorkspaceMember = {
        ...ownerMember,
        userId: effectiveUserId,
        email: normalizedEmail,
      };
      tx.insert(workspaceMembers)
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
      return { workspace, member };
    });
  }

  async getUserById(id: string): Promise<StoredUserRecord | null> {
    const row = this.db().select().from(users).where(eq(users.id, id)).get();
    return row ? mapUser(row) : null;
  }

  async getUserByEmail(email: string): Promise<StoredUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const row = this.db()
      .select()
      .from(users)
      .where(eq(users.email, normalized))
      .get();
    return row ? mapUser(row) : null;
  }

  async listUsers(
    options?: SqlPaginationOptions,
  ): Promise<{ items: User[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options?.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
    const q = options?.q?.trim().toLowerCase();
    const whereClause = q
      ? or(
          like(sql`LOWER(${users.email})`, `%${q}%`),
          like(sql`LOWER(${users.name})`, `%${q}%`),
        )
      : undefined;

    const countRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(whereClause)
      .get();
    const orderDirection = options?.sortOrder === "asc" ? asc : desc;
    const orderColumn =
      options?.sortBy === "email"
        ? users.email
        : options?.sortBy === "name"
          ? users.name
          : users.createdAt;
    const rows = this.db()
      .select()
      .from(users)
      .where(whereClause)
      .orderBy(orderDirection(orderColumn))
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map((row) => mapUser(row).user),
      total: Number(countRow?.count ?? 0),
    };
  }

  async countPasswordUsers(): Promise<number> {
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(users.status, "active"), isNotNull(users.passwordHash)))
      .get();
    return Number(row?.count ?? 0);
  }

  async countActivePlatformAdmins(withPasswordOnly = false): Promise<number> {
    const conditions = [
      eq(users.status, "active"),
      eq(users.systemRole, "platform_admin"),
    ];
    if (withPasswordOnly) {
      conditions.push(isNotNull(users.passwordHash));
    }
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(...conditions))
      .get();
    return Number(row?.count ?? 0);
  }

  async createUser(
    user: User,
    passwordHash: string | null,
  ): Promise<StoredUserRecord> {
    const normalized: User = {
      ...user,
      email: user.email.trim().toLowerCase(),
    };
    this.db()
      .insert(users)
      .values({
        id: normalized.id,
        email: normalized.email,
        name: normalized.name,
        avatarUrl: normalized.avatarUrl ?? null,
        passwordHash,
        systemRole: normalized.systemRole,
        status: normalized.status,
        lastLoginAt: normalized.lastLoginAt ?? null,
        createdAt: normalized.createdAt,
        updatedAt: normalized.updatedAt,
      })
      .run();
    return { user: normalized, passwordHash };
  }

  async updateUser(
    id: string,
    patch: {
      name?: string;
      avatarUrl?: string | null;
      passwordHash?: string | null;
      systemRole?: SystemRole;
      status?: UserStatus;
      lastLoginAt?: string | null;
      updatedAt: string;
    },
  ): Promise<StoredUserRecord | null> {
    const existing = await this.getUserById(id);
    if (!existing) return null;
    const setValues: Partial<typeof users.$inferInsert> = {
      updatedAt: patch.updatedAt,
    };
    if (patch.name !== undefined) setValues.name = patch.name;
    if (patch.avatarUrl !== undefined) setValues.avatarUrl = patch.avatarUrl;
    if (patch.passwordHash !== undefined)
      setValues.passwordHash = patch.passwordHash;
    if (patch.systemRole !== undefined) setValues.systemRole = patch.systemRole;
    if (patch.status !== undefined) setValues.status = patch.status;
    if (patch.lastLoginAt !== undefined)
      setValues.lastLoginAt = patch.lastLoginAt;

    this.db().update(users).set(setValues).where(eq(users.id, id)).run();
    return this.getUserById(id);
  }

  async updateUserAdminSafe(
    id: string,
    patch: {
      status?: UserStatus;
      systemRole?: SystemRole;
      updatedAt: string;
    },
  ): Promise<User | null> {
    return this.db().transaction((tx) => {
      const row = tx.select().from(users).where(eq(users.id, id)).get();
      if (!row) return null;
      const nextStatus = patch.status ?? (row.status as UserStatus);
      const nextSystemRole = patch.systemRole ?? (row.systemRole as SystemRole);

      const losingAdmin =
        row.status === "active" &&
        row.systemRole === "platform_admin" &&
        (nextStatus !== "active" || nextSystemRole !== "platform_admin");
      if (losingAdmin) {
        const countRow = tx
          .select({ count: sql<number>`count(*)` })
          .from(users)
          .where(
            and(
              eq(users.status, "active"),
              eq(users.systemRole, "platform_admin"),
            ),
          )
          .get();
        if (Number(countRow?.count ?? 0) <= 1) {
          throw conflict(
            "Cannot disable or demote the last active platform administrator.",
          );
        }
      }

      if (nextStatus === "disabled" && row.status !== "disabled") {
        const ownedMemberships = tx
          .select({ workspaceId: workspaceMembers.workspaceId })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.userId, id),
              eq(workspaceMembers.role, "owner"),
            ),
          )
          .all();
        for (const membership of ownedMemberships) {
          const ownerCountRow = tx
            .select({ count: sql<number>`count(*)` })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, membership.workspaceId),
                eq(workspaceMembers.role, "owner"),
              ),
            )
            .get();
          if (Number(ownerCountRow?.count ?? 0) <= 1) {
            throw conflict(
              `Cannot disable user because they are the sole owner of workspace "${membership.workspaceId}".`,
            );
          }
        }
      }

      tx.update(users)
        .set({
          status: nextStatus,
          systemRole: nextSystemRole,
          updatedAt: patch.updatedAt,
        })
        .where(eq(users.id, id))
        .run();

      const updated = tx.select().from(users).where(eq(users.id, id)).get();
      return updated ? mapUser(updated).user : null;
    });
  }

  async completeFirstRunSetup(
    input: SetupBootstrapInput,
  ): Promise<{ user: User; workspace: Workspace; member: WorkspaceMember }> {
    const normalizedEmail = input.user.email.trim().toLowerCase();
    return this.db().transaction((tx) => {
      const existingPwdCount = tx
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(and(eq(users.status, "active"), isNotNull(users.passwordHash)))
        .get();
      if (Number(existingPwdCount?.count ?? 0) > 0) {
        throw forbidden("Initial setup has already been completed.");
      }

      const normalizedUser: User = { ...input.user, email: normalizedEmail };
      tx.insert(users)
        .values({
          id: normalizedUser.id,
          email: normalizedUser.email,
          name: normalizedUser.name,
          avatarUrl: normalizedUser.avatarUrl ?? null,
          passwordHash: input.passwordHash,
          systemRole: normalizedUser.systemRole,
          status: normalizedUser.status,
          lastLoginAt: normalizedUser.lastLoginAt ?? null,
          createdAt: normalizedUser.createdAt,
          updatedAt: normalizedUser.updatedAt,
        })
        .run();

      const existingWs = tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, input.workspace.id))
        .get();
      let workspace: Workspace;
      if (existingWs) {
        tx.update(workspaces)
          .set({
            name: input.workspace.name,
            updatedAt: input.workspace.updatedAt,
          })
          .where(eq(workspaces.id, input.workspace.id))
          .run();
        workspace = {
          ...mapWorkspace(existingWs),
          name: input.workspace.name,
          updatedAt: input.workspace.updatedAt,
        };
      } else {
        tx.insert(workspaces)
          .values({
            id: input.workspace.id,
            slug: input.workspace.slug,
            name: input.workspace.name,
            description: input.workspace.description ?? null,
            createdAt: input.workspace.createdAt,
            updatedAt: input.workspace.updatedAt,
          })
          .run();
        workspace = input.workspace;
      }

      const member: WorkspaceMember = {
        ...input.member,
        workspaceId: workspace.id,
        userId: normalizedUser.id,
        email: normalizedEmail,
      };
      tx.insert(workspaceMembers)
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

      if (
        input.replacePlaceholderUserId &&
        input.replacePlaceholderUserId !== normalizedUser.id
      ) {
        tx.delete(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspace.id),
              eq(workspaceMembers.userId, input.replacePlaceholderUserId),
            ),
          )
          .run();
      }

      return { user: normalizedUser, workspace, member };
    });
  }

  async registerUserWithWorkspace(input: {
    user: User;
    passwordHash: string;
    workspace: Workspace;
    member: WorkspaceMember;
  }): Promise<{ user: User; workspace: Workspace; member: WorkspaceMember }> {
    const normalizedEmail = input.user.email.trim().toLowerCase();
    return this.db().transaction((tx) => {
      const normalizedUser: User = { ...input.user, email: normalizedEmail };
      tx.insert(users)
        .values({
          id: normalizedUser.id,
          email: normalizedUser.email,
          name: normalizedUser.name,
          avatarUrl: normalizedUser.avatarUrl ?? null,
          passwordHash: input.passwordHash,
          systemRole: normalizedUser.systemRole,
          status: normalizedUser.status,
          lastLoginAt: normalizedUser.lastLoginAt ?? null,
          createdAt: normalizedUser.createdAt,
          updatedAt: normalizedUser.updatedAt,
        })
        .run();

      tx.insert(workspaces)
        .values({
          id: input.workspace.id,
          slug: input.workspace.slug,
          name: input.workspace.name,
          description: input.workspace.description ?? null,
          createdAt: input.workspace.createdAt,
          updatedAt: input.workspace.updatedAt,
        })
        .run();

      const member: WorkspaceMember = {
        ...input.member,
        workspaceId: input.workspace.id,
        userId: normalizedUser.id,
        email: normalizedEmail,
      };
      tx.insert(workspaceMembers)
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

      return { user: normalizedUser, workspace: input.workspace, member };
    });
  }

  async createSession(
    session: StoredSessionRecord,
  ): Promise<StoredSessionRecord> {
    this.db()
      .insert(sessions)
      .values({
        id: session.id,
        userId: session.userId,
        tokenHash: session.tokenHash,
        clientType: session.clientType,
        userAgent: session.userAgent,
        ipAddress: session.ipAddress,
        expiresAt: session.expiresAt,
        lastSeenAt: session.lastSeenAt,
        revokedAt: session.revokedAt,
        createdAt: session.createdAt,
      })
      .run();
    return session;
  }

  async getSessionById(id: string): Promise<StoredSessionRecord | null> {
    const row = this.db()
      .select()
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    return row ? mapSession(row) : null;
  }

  async getSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSessionRecord; user: User } | null> {
    const row = this.db()
      .select({
        session: sessions,
        user: users,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.tokenHash, tokenHash))
      .get();
    if (!row) return null;
    return {
      session: mapSession(row.session),
      user: mapUser(row.user).user,
    };
  }

  async listUserSessions(userId: string): Promise<StoredSessionRecord[]> {
    const nowIso = new Date().toISOString();
    const rows = this.db()
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, nowIso),
        ),
      )
      .orderBy(desc(sessions.lastSeenAt))
      .all();
    return rows.map(mapSession);
  }

  async touchSession(
    id: string,
    patch: { lastSeenAt: string; expiresAt?: string },
  ): Promise<void> {
    const values: Partial<typeof sessions.$inferInsert> = {
      lastSeenAt: patch.lastSeenAt,
    };
    if (patch.expiresAt !== undefined) {
      values.expiresAt = patch.expiresAt;
    }
    this.db().update(sessions).set(values).where(eq(sessions.id, id)).run();
  }

  async revokeSession(
    id: string,
    revokedAt: string,
    userId?: string,
  ): Promise<boolean> {
    const conditions = [eq(sessions.id, id), isNull(sessions.revokedAt)];
    if (userId !== undefined) {
      conditions.push(eq(sessions.userId, userId));
    }
    const updated = this.db()
      .update(sessions)
      .set({ revokedAt })
      .where(and(...conditions))
      .returning({ id: sessions.id })
      .all();
    return updated.length > 0;
  }

  async revokeAllUserSessions(
    userId: string,
    revokedAt: string,
    exceptSessionId?: string,
  ): Promise<number> {
    const conditions = [
      eq(sessions.userId, userId),
      isNull(sessions.revokedAt),
    ];
    if (exceptSessionId !== undefined) {
      conditions.push(ne(sessions.id, exceptSessionId));
    }
    const updated = this.db()
      .update(sessions)
      .set({ revokedAt })
      .where(and(...conditions))
      .returning({ id: sessions.id })
      .all();
    return updated.length;
  }

  async pruneExpiredSessions(nowIso: string): Promise<number> {
    const deleted = this.db()
      .delete(sessions)
      .where(lte(sessions.expiresAt, nowIso))
      .returning({ id: sessions.id })
      .all();
    return deleted.length;
  }

  async createWorkspaceInvitation(
    record: StoredWorkspaceInvitationRecord,
  ): Promise<WorkspaceInvitation> {
    const normalized: WorkspaceInvitation = {
      ...record.invitation,
      email: record.invitation.email.trim().toLowerCase(),
    };
    this.db()
      .insert(workspaceInvitations)
      .values({
        id: normalized.id,
        workspaceId: normalized.workspaceId,
        email: normalized.email,
        role: normalized.role,
        tokenHash: record.tokenHash,
        invitedByUserId: normalized.invitedByUserId ?? null,
        expiresAt: normalized.expiresAt,
        acceptedAt: normalized.acceptedAt ?? null,
        revokedAt: normalized.revokedAt ?? null,
        createdAt: normalized.createdAt,
      })
      .run();
    return normalized;
  }

  async listWorkspaceInvitations(
    workspaceId: string,
    includeClosed = false,
  ): Promise<WorkspaceInvitation[]> {
    const conditions = [eq(workspaceInvitations.workspaceId, workspaceId)];
    if (!includeClosed) {
      conditions.push(
        isNull(workspaceInvitations.acceptedAt),
        isNull(workspaceInvitations.revokedAt),
      );
    }
    const rows = this.db()
      .select()
      .from(workspaceInvitations)
      .where(and(...conditions))
      .orderBy(desc(workspaceInvitations.createdAt))
      .all();
    return rows.map((row) => mapInvitation(row).invitation);
  }

  async getWorkspaceInvitationById(
    workspaceId: string,
    inviteId: string,
  ): Promise<WorkspaceInvitation | null> {
    const row = this.db()
      .select()
      .from(workspaceInvitations)
      .where(
        and(
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.id, inviteId),
        ),
      )
      .get();
    return row ? mapInvitation(row).invitation : null;
  }

  async getWorkspaceInvitationByTokenHash(
    tokenHash: string,
  ): Promise<StoredWorkspaceInvitationRecord | null> {
    const row = this.db()
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.tokenHash, tokenHash))
      .get();
    return row ? mapInvitation(row) : null;
  }

  async revokeWorkspaceInvitation(
    workspaceId: string,
    inviteId: string,
    revokedAt: string,
  ): Promise<boolean> {
    const updated = this.db()
      .update(workspaceInvitations)
      .set({ revokedAt })
      .where(
        and(
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.id, inviteId),
          isNull(workspaceInvitations.revokedAt),
          isNull(workspaceInvitations.acceptedAt),
        ),
      )
      .returning({ id: workspaceInvitations.id })
      .all();
    return updated.length > 0;
  }

  async acceptWorkspaceInvitation(
    input: AcceptInvitationTransactionInput,
  ): Promise<{ user: User; member: WorkspaceMember }> {
    const normalizedEmail = input.user.email.trim().toLowerCase();
    return this.db().transaction((tx) => {
      const inv = tx
        .select()
        .from(workspaceInvitations)
        .where(eq(workspaceInvitations.id, input.invitationId))
        .get();
      if (
        !inv ||
        inv.revokedAt ||
        inv.acceptedAt ||
        Date.parse(inv.expiresAt) <= Date.now()
      ) {
        throw conflict("Invitation is expired, revoked, or already accepted.");
      }

      const normalizedUser: User = { ...input.user, email: normalizedEmail };
      if (input.isNewUser) {
        tx.insert(users)
          .values({
            id: normalizedUser.id,
            email: normalizedUser.email,
            name: normalizedUser.name,
            avatarUrl: normalizedUser.avatarUrl ?? null,
            passwordHash: input.passwordHash ?? null,
            systemRole: normalizedUser.systemRole,
            status: normalizedUser.status,
            lastLoginAt: normalizedUser.lastLoginAt ?? null,
            createdAt: normalizedUser.createdAt,
            updatedAt: normalizedUser.updatedAt,
          })
          .run();
      } else if (input.activateExistingUser) {
        tx.update(users)
          .set({
            name: normalizedUser.name,
            ...(input.passwordHash !== undefined
              ? { passwordHash: input.passwordHash }
              : {}),
            status: "active",
            updatedAt: input.acceptedAt,
          })
          .where(eq(users.id, normalizedUser.id))
          .run();
      }

      const existingMember = tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, inv.workspaceId),
            eq(workspaceMembers.userId, normalizedUser.id),
          ),
        )
        .get();

      let member: WorkspaceMember;
      if (existingMember) {
        member = mapWorkspaceMember(existingMember);
      } else {
        member = {
          ...input.member,
          workspaceId: inv.workspaceId,
          userId: normalizedUser.id,
          email: normalizedEmail,
          name: normalizedUser.name,
          role: inv.role as RbacRole,
        };
        tx.insert(workspaceMembers)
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
      }

      tx.update(workspaceInvitations)
        .set({ acceptedAt: input.acceptedAt })
        .where(eq(workspaceInvitations.id, input.invitationId))
        .run();

      const freshUser = tx
        .select()
        .from(users)
        .where(eq(users.id, normalizedUser.id))
        .get();
      return {
        user: freshUser ? mapUser(freshUser).user : normalizedUser,
        member,
      };
    });
  }

  async listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const rows = this.db()
      .select({
        member: workspaceMembers,
        userEmail: users.email,
        userName: users.name,
      })
      .from(workspaceMembers)
      .leftJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.createdAt))
      .all();
    return rows.map((row) =>
      mapWorkspaceMember(row.member, row.userEmail, row.userName),
    );
  }

  async getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<WorkspaceMember | null> {
    const row = this.db()
      .select({
        member: workspaceMembers,
        userEmail: users.email,
        userName: users.name,
      })
      .from(workspaceMembers)
      .leftJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
        ),
      )
      .get();
    return row
      ? mapWorkspaceMember(row.member, row.userEmail, row.userName)
      : null;
  }

  async getWorkspaceMemberByUserId(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMember | null> {
    const row = this.db()
      .select({
        member: workspaceMembers,
        userEmail: users.email,
        userName: users.name,
      })
      .from(workspaceMembers)
      .leftJoin(users, eq(workspaceMembers.userId, users.id))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
        ),
      )
      .get();
    return row
      ? mapWorkspaceMember(row.member, row.userEmail, row.userName)
      : null;
  }

  async listUserWorkspaces(
    userId: string,
  ): Promise<WorkspaceMembershipWithWorkspace[]> {
    const rows = this.db()
      .select({
        workspace: workspaces,
        member: workspaceMembers,
        userEmail: users.email,
        userName: users.name,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .leftJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaces.createdAt))
      .all();
    return rows.map((row) => ({
      workspace: mapWorkspace(row.workspace),
      member: mapWorkspaceMember(row.member, row.userEmail, row.userName),
    }));
  }

  async countWorkspaceOwners(workspaceId: string): Promise<number> {
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.role, "owner"),
        ),
      )
      .get();
    return Number(row?.count ?? 0);
  }

  async createWorkspaceMember(
    member: WorkspaceMember,
  ): Promise<WorkspaceMember> {
    const normalizedEmail = member.email.trim().toLowerCase();
    return this.db().transaction((tx) => {
      const effectiveUserId = ensureSqliteUserForMember(tx, {
        ...member,
        email: normalizedEmail,
      });
      const resolved: WorkspaceMember = {
        ...member,
        userId: effectiveUserId,
        email: normalizedEmail,
      };
      tx.insert(workspaceMembers)
        .values({
          id: resolved.id,
          workspaceId: resolved.workspaceId,
          userId: resolved.userId,
          email: resolved.email,
          name: resolved.name ?? null,
          role: resolved.role,
          createdAt: resolved.createdAt,
          updatedAt: resolved.updatedAt,
        })
        .run();
      return resolved;
    });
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

  async updateWorkspaceMemberRoleSafe(
    workspaceId: string,
    memberId: string,
    role: RbacRole,
    updatedAt: string,
  ): Promise<WorkspaceMember | null> {
    return this.db().transaction((tx) => {
      const existing = tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        )
        .get();
      if (!existing) return null;

      if (existing.role === "owner" && role !== "owner") {
        const ownerCountRow = tx
          .select({ count: sql<number>`count(*)` })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.role, "owner"),
            ),
          )
          .get();
        if (Number(ownerCountRow?.count ?? 0) <= 1) {
          throw conflict("Cannot demote the last owner of a workspace.");
        }
      }

      tx.update(workspaceMembers)
        .set({ role, updatedAt })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        )
        .run();

      const userRow = tx
        .select({ email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, existing.userId))
        .get();
      return mapWorkspaceMember(
        { ...existing, role, updatedAt },
        userRow?.email ?? null,
        userRow?.name ?? null,
      );
    });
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

  async deleteWorkspaceMemberSafe(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean> {
    return this.db().transaction((tx) => {
      const existing = tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        )
        .get();
      if (!existing) return false;

      if (existing.role === "owner") {
        const ownerCountRow = tx
          .select({ count: sql<number>`count(*)` })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.role, "owner"),
            ),
          )
          .get();
        if (Number(ownerCountRow?.count ?? 0) <= 1) {
          throw conflict("Cannot remove the last owner of a workspace.");
        }
      }

      const deleted = tx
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
    });
  }

  async transferWorkspaceOwnership(
    workspaceId: string,
    fromMemberId: string,
    targetMemberId: string,
    demoteSelfTo: "admin" | "editor",
    updatedAt: string,
  ): Promise<WorkspaceMember[]> {
    return this.db().transaction((tx) => {
      const fromRow = tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, fromMemberId),
          ),
        )
        .get();
      if (!fromRow) {
        throw notFound(`Member "${fromMemberId}" not found.`);
      }
      if (fromRow.role !== "owner") {
        throw forbidden("Only an existing owner can transfer ownership.");
      }

      const targetRow = tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, targetMemberId),
          ),
        )
        .get();
      if (!targetRow) {
        throw notFound(`Member "${targetMemberId}" not found.`);
      }
      if (fromRow.id === targetRow.id) {
        throw conflict("Target member is already the current owner.");
      }

      tx.update(workspaceMembers)
        .set({ role: "owner", updatedAt })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, targetMemberId),
          ),
        )
        .run();

      tx.update(workspaceMembers)
        .set({ role: demoteSelfTo, updatedAt })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, fromMemberId),
          ),
        )
        .run();

      const rows = tx
        .select({
          member: workspaceMembers,
          userEmail: users.email,
          userName: users.name,
        })
        .from(workspaceMembers)
        .leftJoin(users, eq(workspaceMembers.userId, users.id))
        .where(eq(workspaceMembers.workspaceId, workspaceId))
        .orderBy(asc(workspaceMembers.createdAt))
        .all();
      return rows.map((row) =>
        mapWorkspaceMember(row.member, row.userEmail, row.userName),
      );
    });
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
        createdByUserId: apiKey.createdByUserId ?? null,
        scopesJson: apiKey.scopes ? JSON.stringify(apiKey.scopes) : null,
        allowedKbIdsJson: apiKey.allowedKbIds
          ? JSON.stringify(apiKey.allowedKbIds)
          : null,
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
    this.stmtGetKb ??= this.rawDb().query<RawKnowledgeBaseRow, [string]>(
      `SELECT id, workspace_id, slug, name, description, mode, language,
              storage_path, git_branch, page_count, qa_config_json,
              protect_stable_pages, created_at, updated_at
       FROM knowledge_bases
       WHERE id = ?`,
    );
    const row = this.stmtGetKb.get(kbId);
    return row ? mapRawKnowledgeBase(row) : null;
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
        qaConfigJson: kb.qaConfig ? JSON.stringify(kb.qaConfig) : null,
        protectStablePages: kb.protectStablePages ? 1 : 0,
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
        | "name"
        | "description"
        | "mode"
        | "language"
        | "pageCount"
        | "qaConfig"
        | "protectStablePages"
        | "updatedAt"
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
      ...(patch.qaConfig !== undefined ? { qaConfig: patch.qaConfig } : {}),
      ...(patch.protectStablePages !== undefined
        ? { protectStablePages: patch.protectStablePages }
        : {}),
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
        qaConfigJson: next.qaConfig ? JSON.stringify(next.qaConfig) : null,
        protectStablePages: next.protectStablePages ? 1 : 0,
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
    this.kbSourcesDigestCache.delete(kbId);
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
    const cached = this.kbSourcesDigestCache.get(kbId);
    if (cached !== undefined) {
      return cached;
    }
    this.stmtGetKbSourcesDigest ??= this.rawDb().query<
      RawSourceDigestRow,
      [string]
    >(
      "SELECT id, content_hash, updated_at FROM data_sources WHERE kb_id = ? ORDER BY id ASC",
    );
    const rows = this.stmtGetKbSourcesDigest.all(kbId);
    const digest =
      rows.length === 0
        ? "empty"
        : new Bun.CryptoHasher("sha256")
            .update(
              rows
                .map((r) => `${r.id}:${r.content_hash ?? ""}:${r.updated_at}`)
                .join("|"),
            )
            .digest("hex")
            .slice(0, 16);
    this.kbSourcesDigestCache.set(kbId, digest);
    return digest;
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
    this.kbSourcesDigestCache.delete(source.kbId);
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
    this.kbSourcesDigestCache.delete(kbId);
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

  async listKbSourceChunks(kbId: string): Promise<IndexedSourceChunkHit[]> {
    const rows = this.db()
      .select({
        chunkId: sourceChunks.id,
        kbId: sourceChunks.kbId,
        workspaceId: knowledgeBases.workspaceId,
        sourceId: sourceChunks.sourceId,
        sourceName: dataSources.name,
        sourceUri: dataSources.uri,
        chunkIndex: sourceChunks.chunkIndex,
        content: sourceChunks.content,
      })
      .from(sourceChunks)
      .innerJoin(dataSources, eq(dataSources.id, sourceChunks.sourceId))
      .innerJoin(knowledgeBases, eq(knowledgeBases.id, sourceChunks.kbId))
      .where(eq(sourceChunks.kbId, kbId))
      .orderBy(asc(sourceChunks.sourceId), asc(sourceChunks.chunkIndex))
      .all();
    return rows.map((row) => ({
      chunkId: row.chunkId,
      kbId: row.kbId,
      workspaceId: row.workspaceId,
      sourceId: row.sourceId,
      sourceName: row.sourceName,
      ...(row.sourceUri ? { sourceUri: row.sourceUri } : {}),
      chunkIndex: row.chunkIndex,
      content: row.content,
      score: 0,
    }));
  }

  async getSourceChunksByIds(
    ids: readonly string[],
  ): Promise<IndexedSourceChunkHit[]> {
    if (ids.length === 0) return [];
    const results: IndexedSourceChunkHit[] = [];
    const BATCH_SIZE = 100;
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
      const batch = ids.slice(i, i + BATCH_SIZE);
      const rows = this.db()
        .select({
          chunkId: sourceChunks.id,
          kbId: sourceChunks.kbId,
          workspaceId: knowledgeBases.workspaceId,
          sourceId: sourceChunks.sourceId,
          sourceName: dataSources.name,
          sourceUri: dataSources.uri,
          chunkIndex: sourceChunks.chunkIndex,
          content: sourceChunks.content,
        })
        .from(sourceChunks)
        .innerJoin(dataSources, eq(dataSources.id, sourceChunks.sourceId))
        .innerJoin(knowledgeBases, eq(knowledgeBases.id, sourceChunks.kbId))
        .where(inArray(sourceChunks.id, [...batch]))
        .all();
      for (const row of rows) {
        results.push({
          chunkId: row.chunkId,
          kbId: row.kbId,
          workspaceId: row.workspaceId,
          sourceId: row.sourceId,
          sourceName: row.sourceName,
          ...(row.sourceUri ? { sourceUri: row.sourceUri } : {}),
          chunkIndex: row.chunkIndex,
          content: row.content,
          score: 0,
        });
      }
    }
    return results;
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

  async recoverStaleRunningJobs(
    staleBeforeIso: string,
    errorMessage: string,
  ): Promise<number> {
    const now = new Date().toISOString();
    const rows = this.db()
      .update(compileJobs)
      .set({
        status: "failed",
        error: errorMessage,
        finishedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          inArray(compileJobs.status, [
            "running",
            "planning",
            "generating",
            "finalizing",
          ]),
          lt(compileJobs.updatedAt, staleBeforeIso),
        ),
      )
      .returning({ id: compileJobs.id })
      .all();
    return rows.length;
  }

  async createAuditLog(entry: AuditLogRecord): Promise<void> {
    this.db()
      .insert(auditLogs)
      .values({
        id: entry.id,
        workspaceId: entry.workspaceId,
        actorKeyId: entry.actorKeyId,
        actorUserId: entry.actorUserId ?? null,
        actorEmail: entry.actorEmail ?? null,
        authType: entry.authType ?? "api_key",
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
      actorUserId: row.actorUserId,
      actorEmail: row.actorEmail,
      authType: row.authType as AuthType,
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

  async listChatSessions(
    workspaceId: string,
    options: SqlPaginationOptions & { kbId?: string },
  ): Promise<{ items: ChatSession[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [
      eq(chatSessions.workspaceId, workspaceId),
    ];
    if (options.kbId) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM json_each(${chatSessions.kbIdsJson}) WHERE json_each.value = ${options.kbId})`,
      );
    }
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      const pattern = `%${escapeSqliteLike(needle)}%`;
      conditions.push(
        sql`(lower(${chatSessions.title}) LIKE ${pattern} ESCAPE '\\' OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = ${chatSessions.id} AND lower(m.plain_text) LIKE ${pattern} ESCAPE '\\'))`,
      );
    }
    const whereClause = and(...conditions);
    const totalRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(chatSessions)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(chatSessions)
      .where(whereClause)
      .orderBy(
        desc(chatSessions.pinned),
        sql`COALESCE(${chatSessions.lastMessageAt}, ${chatSessions.updatedAt}) DESC`,
        desc(chatSessions.createdAt),
      )
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map(mapChatSession),
      total: Number(totalRow?.count ?? 0),
    };
  }

  async getChatSession(sessionId: string): Promise<ChatSession | null> {
    const row = this.db()
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.id, sessionId))
      .get();
    return row ? mapChatSession(row) : null;
  }

  async getChatSessionByShareToken(
    shareToken: string,
  ): Promise<ChatSession | null> {
    const row = this.db()
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.shareToken, shareToken))
      .get();
    return row ? mapChatSession(row) : null;
  }

  async createChatSession(session: ChatSession): Promise<ChatSession> {
    this.db()
      .insert(chatSessions)
      .values({
        id: session.id,
        workspaceId: session.workspaceId,
        actorKeyId: session.actorKeyId ?? null,
        actorUserId: session.actorUserId ?? null,
        title: session.title,
        kbIdsJson: JSON.stringify(session.kbIds),
        activeProfile: session.activeProfile,
        pinned: session.pinned ? 1 : 0,
        shareToken: session.shareToken ?? null,
        shareExpiresAt: session.shareExpiresAt ?? null,
        messageCount: session.messageCount,
        lastMessageAt: session.lastMessageAt ?? null,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      })
      .run();
    return session;
  }

  async updateChatSession(
    sessionId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      kbIds?: string[];
      activeProfile?: EffectiveQaProfile;
      shareToken?: string | null;
      shareExpiresAt?: string | null;
      messageCount?: number;
      lastMessageAt?: string | null;
      updatedAt: string;
    },
  ): Promise<ChatSession | null> {
    const existing = await this.getChatSession(sessionId);
    if (!existing) return null;
    const next: ChatSession = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.kbIds !== undefined ? { kbIds: patch.kbIds } : {}),
      ...(patch.activeProfile !== undefined
        ? { activeProfile: patch.activeProfile }
        : {}),
      ...(patch.shareToken !== undefined
        ? { shareToken: patch.shareToken }
        : {}),
      ...(patch.shareExpiresAt !== undefined
        ? { shareExpiresAt: patch.shareExpiresAt }
        : {}),
      ...(patch.messageCount !== undefined
        ? { messageCount: patch.messageCount }
        : {}),
      ...(patch.lastMessageAt !== undefined
        ? { lastMessageAt: patch.lastMessageAt }
        : {}),
      updatedAt: patch.updatedAt,
    };
    this.db()
      .update(chatSessions)
      .set({
        title: next.title,
        pinned: next.pinned ? 1 : 0,
        kbIdsJson: JSON.stringify(next.kbIds),
        activeProfile: next.activeProfile,
        shareToken: next.shareToken ?? null,
        shareExpiresAt: next.shareExpiresAt ?? null,
        messageCount: next.messageCount,
        lastMessageAt: next.lastMessageAt ?? null,
        updatedAt: next.updatedAt,
      })
      .where(eq(chatSessions.id, sessionId))
      .run();
    return next;
  }

  async deleteChatSession(sessionId: string): Promise<boolean> {
    const deleted = this.db()
      .delete(chatSessions)
      .where(eq(chatSessions.id, sessionId))
      .returning({ id: chatSessions.id })
      .all();
    return deleted.length > 0;
  }

  async listChatMessages(sessionId: string): Promise<ChatMessage[]> {
    const rows = this.db()
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, sessionId))
      .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id))
      .all();
    return rows.map(mapChatMessage);
  }

  async getChatMessage(messageId: string): Promise<ChatMessage | null> {
    const row = this.db()
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, messageId))
      .get();
    return row ? mapChatMessage(row) : null;
  }

  async createChatMessage(message: ChatMessage): Promise<ChatMessage> {
    this.db().transaction((tx) => {
      tx.insert(chatMessages)
        .values({
          id: message.id,
          sessionId: message.sessionId,
          parentMessageId: message.parentMessageId ?? null,
          role: message.role,
          partsJson: JSON.stringify(message.parts),
          plainText: message.plainText,
          mode: message.mode ?? null,
          profileUsed: message.profileUsed ?? null,
          citationsJson: JSON.stringify(message.citations),
          inputTokens: message.inputTokens ?? null,
          outputTokens: message.outputTokens ?? null,
          latencyMs: message.latencyMs ?? null,
          ttftMs: message.ttftMs ?? null,
          aborted: message.aborted ? 1 : 0,
          traceId: message.traceId ?? null,
          createdAt: message.createdAt,
        })
        .run();
      tx.update(chatSessions)
        .set({
          messageCount: sql`${chatSessions.messageCount} + 1`,
          lastMessageAt: message.createdAt,
          updatedAt: message.createdAt,
        })
        .where(eq(chatSessions.id, message.sessionId))
        .run();
    });
    return message;
  }

  async updateChatMessage(
    messageId: string,
    patch: Partial<
      Pick<
        ChatMessage,
        | "parts"
        | "plainText"
        | "mode"
        | "profileUsed"
        | "citations"
        | "inputTokens"
        | "outputTokens"
        | "latencyMs"
        | "ttftMs"
        | "aborted"
        | "traceId"
      >
    >,
  ): Promise<ChatMessage | null> {
    const existing = await this.getChatMessage(messageId);
    if (!existing) return null;
    const next: ChatMessage = {
      ...existing,
      ...(patch.parts !== undefined ? { parts: patch.parts } : {}),
      ...(patch.plainText !== undefined ? { plainText: patch.plainText } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.profileUsed !== undefined
        ? { profileUsed: patch.profileUsed }
        : {}),
      ...(patch.citations !== undefined ? { citations: patch.citations } : {}),
      ...(patch.inputTokens !== undefined
        ? { inputTokens: patch.inputTokens }
        : {}),
      ...(patch.outputTokens !== undefined
        ? { outputTokens: patch.outputTokens }
        : {}),
      ...(patch.latencyMs !== undefined ? { latencyMs: patch.latencyMs } : {}),
      ...(patch.ttftMs !== undefined ? { ttftMs: patch.ttftMs } : {}),
      ...(patch.aborted !== undefined ? { aborted: patch.aborted } : {}),
      ...(patch.traceId !== undefined ? { traceId: patch.traceId } : {}),
    };
    this.db()
      .update(chatMessages)
      .set({
        partsJson: JSON.stringify(next.parts),
        plainText: next.plainText,
        mode: next.mode ?? null,
        profileUsed: next.profileUsed ?? null,
        citationsJson: JSON.stringify(next.citations),
        inputTokens: next.inputTokens ?? null,
        outputTokens: next.outputTokens ?? null,
        latencyMs: next.latencyMs ?? null,
        ttftMs: next.ttftMs ?? null,
        aborted: next.aborted ? 1 : 0,
        traceId: next.traceId ?? null,
      })
      .where(eq(chatMessages.id, messageId))
      .run();
    return next;
  }

  async importChatSessions(
    entries: Array<{ session: ChatSession; messages: ChatMessage[] }>,
  ): Promise<{ imported: ChatSession[]; skippedCount: number }> {
    const imported: ChatSession[] = [];
    let skippedCount = 0;

    this.db().transaction((tx) => {
      for (const entry of entries) {
        const existing = tx
          .select({ id: chatSessions.id })
          .from(chatSessions)
          .where(eq(chatSessions.id, entry.session.id))
          .get();
        if (existing) {
          skippedCount += 1;
          continue;
        }
        const lastMessageAt =
          entry.messages.length > 0
            ? (entry.messages[entry.messages.length - 1]?.createdAt ??
              entry.session.lastMessageAt ??
              null)
            : (entry.session.lastMessageAt ?? null);
        const storedSession: ChatSession = {
          ...entry.session,
          messageCount: entry.messages.length,
          lastMessageAt,
        };
        tx.insert(chatSessions)
          .values({
            id: storedSession.id,
            workspaceId: storedSession.workspaceId,
            actorKeyId: storedSession.actorKeyId ?? null,
            actorUserId: storedSession.actorUserId ?? null,
            title: storedSession.title,
            kbIdsJson: JSON.stringify(storedSession.kbIds),
            activeProfile: storedSession.activeProfile,
            pinned: storedSession.pinned ? 1 : 0,
            shareToken: storedSession.shareToken ?? null,
            shareExpiresAt: storedSession.shareExpiresAt ?? null,
            messageCount: storedSession.messageCount,
            lastMessageAt: storedSession.lastMessageAt ?? null,
            createdAt: storedSession.createdAt,
            updatedAt: storedSession.updatedAt,
          })
          .run();
        for (const msg of entry.messages) {
          tx.insert(chatMessages)
            .values({
              id: msg.id,
              sessionId: storedSession.id,
              parentMessageId: msg.parentMessageId ?? null,
              role: msg.role,
              partsJson: JSON.stringify(msg.parts),
              plainText: msg.plainText,
              mode: msg.mode ?? null,
              profileUsed: msg.profileUsed ?? null,
              citationsJson: JSON.stringify(msg.citations),
              inputTokens: msg.inputTokens ?? null,
              outputTokens: msg.outputTokens ?? null,
              latencyMs: msg.latencyMs ?? null,
              ttftMs: msg.ttftMs ?? null,
              aborted: msg.aborted ? 1 : 0,
              traceId: msg.traceId ?? null,
              createdAt: msg.createdAt,
            })
            .run();
        }
        imported.push(storedSession);
      }
    });

    return { imported, skippedCount };
  }

  async upsertChatFeedback(feedback: ChatFeedback): Promise<ChatFeedback> {
    const actorFilter = feedback.actorUserId
      ? eq(chatFeedback.actorUserId, feedback.actorUserId)
      : feedback.actorKeyId
        ? eq(chatFeedback.actorKeyId, feedback.actorKeyId)
        : and(
            isNull(chatFeedback.actorUserId),
            isNull(chatFeedback.actorKeyId),
          );
    const existing = this.db()
      .select()
      .from(chatFeedback)
      .where(and(eq(chatFeedback.messageId, feedback.messageId), actorFilter))
      .get();
    const updatedAt = feedback.updatedAt ?? feedback.createdAt;
    if (existing) {
      const next: ChatFeedback = {
        ...mapChatFeedback(existing),
        rating: feedback.rating,
        tags: feedback.tags,
        comment: feedback.comment ?? null,
        targetKbId: feedback.targetKbId ?? null,
        targetPage: feedback.targetPage ?? null,
        governanceStatus: feedback.governanceStatus,
        updatedAt,
      };
      this.db()
        .update(chatFeedback)
        .set({
          rating: next.rating,
          tagsJson: JSON.stringify(next.tags),
          comment: next.comment ?? null,
          targetKbId: next.targetKbId ?? null,
          targetPage: next.targetPage ?? null,
          governanceStatus: next.governanceStatus,
          updatedAt,
        })
        .where(eq(chatFeedback.id, existing.id))
        .run();
      return next;
    }

    this.db()
      .insert(chatFeedback)
      .values({
        id: feedback.id,
        workspaceId: feedback.workspaceId,
        sessionId: feedback.sessionId,
        messageId: feedback.messageId,
        actorKeyId: feedback.actorKeyId ?? null,
        actorUserId: feedback.actorUserId ?? null,
        rating: feedback.rating,
        tagsJson: JSON.stringify(feedback.tags),
        comment: feedback.comment ?? null,
        targetKbId: feedback.targetKbId ?? null,
        targetPage: feedback.targetPage ?? null,
        governanceStatus: feedback.governanceStatus,
        createdAt: feedback.createdAt,
        updatedAt,
      })
      .run();
    return { ...feedback, updatedAt };
  }

  async getChatFeedbackById(feedbackId: string): Promise<ChatFeedback | null> {
    const row = this.db()
      .select()
      .from(chatFeedback)
      .where(eq(chatFeedback.id, feedbackId))
      .get();
    return row ? mapChatFeedback(row) : null;
  }

  async listChatFeedbackBySession(sessionId: string): Promise<ChatFeedback[]> {
    const rows = this.db()
      .select()
      .from(chatFeedback)
      .where(eq(chatFeedback.sessionId, sessionId))
      .orderBy(desc(chatFeedback.updatedAt))
      .all();
    return rows.map(mapChatFeedback);
  }

  async listKbChatFeedback(
    kbId: string,
    options: SqlPaginationOptions & {
      status?: ChatGovernanceStatus;
      rating?: ChatFeedbackRating;
    },
  ): Promise<{ items: ChatFeedback[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [eq(chatFeedback.targetKbId, kbId)];
    if (options.status) {
      conditions.push(eq(chatFeedback.governanceStatus, options.status));
    }
    if (options.rating) {
      conditions.push(eq(chatFeedback.rating, options.rating));
    }
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      const pattern = `%${escapeSqliteLike(needle)}%`;
      conditions.push(
        sql`(lower(coalesce(${chatFeedback.comment}, '')) LIKE ${pattern} ESCAPE '\\' OR lower(coalesce(${chatFeedback.targetPage}, '')) LIKE ${pattern} ESCAPE '\\' OR lower(${chatFeedback.tagsJson}) LIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const totalRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(chatFeedback)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(chatFeedback)
      .where(whereClause)
      .orderBy(desc(chatFeedback.createdAt))
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map(mapChatFeedback),
      total: Number(totalRow?.count ?? 0),
    };
  }

  async updateChatFeedbackGovernance(
    kbId: string,
    feedbackId: string,
    patch: {
      governanceStatus: ChatGovernanceStatus;
      comment?: string | null;
      updatedAt: string;
    },
  ): Promise<ChatFeedback | null> {
    const existing = this.db()
      .select()
      .from(chatFeedback)
      .where(
        and(eq(chatFeedback.id, feedbackId), eq(chatFeedback.targetKbId, kbId)),
      )
      .get();
    if (!existing) return null;
    const nextComment =
      patch.comment !== undefined ? patch.comment : existing.comment;
    this.db()
      .update(chatFeedback)
      .set({
        governanceStatus: patch.governanceStatus,
        comment: nextComment ?? null,
        updatedAt: patch.updatedAt,
      })
      .where(eq(chatFeedback.id, feedbackId))
      .run();
    return mapChatFeedback({
      ...existing,
      governanceStatus: patch.governanceStatus,
      comment: nextComment ?? null,
      updatedAt: patch.updatedAt,
    });
  }

  async createKbProposal(
    proposal: KbProposal,
    claimOps: ClaimOperation[] | null = null,
  ): Promise<KbProposal> {
    this.db()
      .insert(kbProposals)
      .values({
        id: proposal.id,
        kbId: proposal.kbId,
        workspaceId: proposal.workspaceId,
        path: proposal.path,
        title: proposal.title,
        summary: proposal.summary,
        status: proposal.status,
        baseVersionHash: proposal.baseVersionHash,
        proposedMarkdown: proposal.proposedMarkdown,
        diffText: proposal.diffText,
        lintWarningsJson: JSON.stringify(proposal.lintWarnings),
        claimOpsJson: claimOps ? JSON.stringify(claimOps) : null,
        preflightSummaryJson: proposal.preflightSummary
          ? JSON.stringify(proposal.preflightSummary)
          : null,
        proposerUserId: proposal.proposerUserId,
        proposerEmail: proposal.proposerEmail,
        proposerKeyId: proposal.proposerKeyId,
        proposerKind: proposal.proposerKind,
        reviewerUserId: proposal.reviewerUserId,
        reviewerEmail: proposal.reviewerEmail,
        reviewNote: proposal.reviewNote,
        appliedCommitSha: proposal.appliedCommitSha,
        createdAt: proposal.createdAt,
        updatedAt: proposal.updatedAt,
        reviewedAt: proposal.reviewedAt,
      })
      .run();
    return proposal;
  }

  async getKbProposal(
    kbId: string,
    proposalId: string,
  ): Promise<StoredKbProposalRecord | null> {
    const row = this.db()
      .select()
      .from(kbProposals)
      .where(and(eq(kbProposals.id, proposalId), eq(kbProposals.kbId, kbId)))
      .get();
    if (!row) return null;
    return {
      proposal: mapKbProposal(row),
      claimOps: row.claimOpsJson
        ? safeJsonParse<ClaimOperation[] | null>(row.claimOpsJson, null)
        : null,
    };
  }

  async listKbProposals(
    kbId: string,
    options: SqlPaginationOptions & {
      status?: KbProposalStatus;
    },
  ): Promise<{ items: KbProposal[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit)));
    const offset = Math.max(0, Math.trunc(options.offset));
    const conditions: DrizzleSql[] = [eq(kbProposals.kbId, kbId)];
    if (options.status) {
      conditions.push(eq(kbProposals.status, options.status));
    }
    const needle = options.q?.trim().toLowerCase();
    if (needle) {
      const pattern = `%${escapeSqliteLike(needle)}%`;
      conditions.push(
        sql`(lower(${kbProposals.path}) LIKE ${pattern} ESCAPE '\\' OR lower(${kbProposals.title}) LIKE ${pattern} ESCAPE '\\' OR lower(${kbProposals.summary}) LIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const totalRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(kbProposals)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(kbProposals)
      .where(whereClause)
      .orderBy(desc(kbProposals.createdAt))
      .limit(limit)
      .offset(offset)
      .all();
    return {
      items: rows.map(mapKbProposal),
      total: Number(totalRow?.count ?? 0),
    };
  }

  async updateKbProposalStatus(
    kbId: string,
    proposalId: string,
    patch: {
      status: KbProposalStatus;
      reviewerUserId?: string | null;
      reviewerEmail?: string | null;
      reviewNote?: string | null;
      appliedCommitSha?: string | null;
      reviewedAt: string;
      updatedAt: string;
    },
  ): Promise<KbProposal | null> {
    const existing = this.db()
      .select()
      .from(kbProposals)
      .where(and(eq(kbProposals.id, proposalId), eq(kbProposals.kbId, kbId)))
      .get();
    if (!existing) return null;
    const nextReviewerUserId =
      patch.reviewerUserId !== undefined
        ? patch.reviewerUserId
        : existing.reviewerUserId;
    const nextReviewerEmail =
      patch.reviewerEmail !== undefined
        ? patch.reviewerEmail
        : existing.reviewerEmail;
    const nextReviewNote =
      patch.reviewNote !== undefined ? patch.reviewNote : existing.reviewNote;
    const nextAppliedCommitSha =
      patch.appliedCommitSha !== undefined
        ? patch.appliedCommitSha
        : existing.appliedCommitSha;
    this.db()
      .update(kbProposals)
      .set({
        status: patch.status,
        reviewerUserId: nextReviewerUserId,
        reviewerEmail: nextReviewerEmail,
        reviewNote: nextReviewNote,
        appliedCommitSha: nextAppliedCommitSha,
        reviewedAt: patch.reviewedAt,
        updatedAt: patch.updatedAt,
      })
      .where(eq(kbProposals.id, proposalId))
      .run();
    return mapKbProposal({
      ...existing,
      status: patch.status,
      reviewerUserId: nextReviewerUserId,
      reviewerEmail: nextReviewerEmail,
      reviewNote: nextReviewNote,
      appliedCommitSha: nextAppliedCommitSha,
      reviewedAt: patch.reviewedAt,
      updatedAt: patch.updatedAt,
    });
  }

  async countOpenKbProposals(kbId: string): Promise<number> {
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(kbProposals)
      .where(and(eq(kbProposals.kbId, kbId), eq(kbProposals.status, "open")))
      .get();
    return Number(row?.count ?? 0);
  }

  async upsertKbEmbeddingsBatch(
    records: readonly KbEmbeddingRecord[],
  ): Promise<void> {
    if (records.length === 0) return;
    const deduped = Array.from(
      new Map(records.map((record) => [record.id, record])).values(),
    );
    const BATCH_SIZE = 100;
    this.db().transaction((tx) => {
      for (let i = 0; i < deduped.length; i += BATCH_SIZE) {
        const batch = deduped.slice(i, i + BATCH_SIZE);
        tx.insert(kbEmbeddings)
          .values(
            batch.map((record) => ({
              id: record.id,
              kbId: record.kbId,
              targetKind: record.targetKind,
              targetId: record.targetId,
              pagePath: record.pagePath,
              sectionAnchor: record.sectionAnchor,
              model: record.model,
              dimensions: record.dimensions,
              contentHash: record.contentHash,
              vectorBlob: Buffer.from(
                record.vectorBlob.buffer,
                record.vectorBlob.byteOffset,
                record.vectorBlob.byteLength,
              ),
              updatedAt: record.updatedAt,
            })),
          )
          .onConflictDoUpdate({
            target: kbEmbeddings.id,
            set: {
              kbId: sql`excluded.kb_id`,
              targetKind: sql`excluded.target_kind`,
              targetId: sql`excluded.target_id`,
              pagePath: sql`excluded.page_path`,
              sectionAnchor: sql`excluded.section_anchor`,
              model: sql`excluded.model`,
              dimensions: sql`excluded.dimensions`,
              contentHash: sql`excluded.content_hash`,
              vectorBlob: sql`excluded.vector_blob`,
              updatedAt: sql`excluded.updated_at`,
            },
          })
          .run();
      }
    });
  }

  async deleteKbEmbeddingsByPage(
    kbId: string,
    pagePath: string,
  ): Promise<void> {
    this.db()
      .delete(kbEmbeddings)
      .where(
        and(eq(kbEmbeddings.kbId, kbId), eq(kbEmbeddings.pagePath, pagePath)),
      )
      .run();
  }

  async deleteKbEmbeddingsBySource(
    kbId: string,
    sourceId: string,
  ): Promise<void> {
    const sourcePage = `sources/${sourceId}`;
    const targetPrefix = `${escapeSqliteLike(sourceId)}:%`;
    this.db()
      .delete(kbEmbeddings)
      .where(
        and(
          eq(kbEmbeddings.kbId, kbId),
          eq(kbEmbeddings.targetKind, "source_chunk"),
          sql`(${kbEmbeddings.pagePath} = ${sourcePage} OR ${kbEmbeddings.targetId} = ${sourceId} OR ${kbEmbeddings.targetId} LIKE ${targetPrefix} ESCAPE '\\' OR ${kbEmbeddings.targetId} IN (SELECT id FROM source_chunks WHERE kb_id = ${kbId} AND source_id = ${sourceId}))`,
        ),
      )
      .run();
  }

  async listKbEmbeddings(params: {
    kbIds: readonly string[];
    model: string;
    targetKind?: KbEmbeddingTargetKind;
  }): Promise<KbEmbeddingRecord[]> {
    if (params.kbIds.length === 0) return [];
    const conditions: DrizzleSql[] = [
      inArray(kbEmbeddings.kbId, [...params.kbIds]),
      eq(kbEmbeddings.model, params.model),
    ];
    if (params.targetKind) {
      conditions.push(eq(kbEmbeddings.targetKind, params.targetKind));
    }
    const rows = this.db()
      .select()
      .from(kbEmbeddings)
      .where(and(...conditions))
      .orderBy(asc(kbEmbeddings.kbId), asc(kbEmbeddings.id))
      .all();
    return rows.map(mapKbEmbedding);
  }

  async countKbEmbeddings(kbId: string, model?: string): Promise<number> {
    const conditions: DrizzleSql[] = [eq(kbEmbeddings.kbId, kbId)];
    if (model) {
      conditions.push(eq(kbEmbeddings.model, model));
    }
    const row = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(kbEmbeddings)
      .where(and(...conditions))
      .get();
    return Number(row?.count ?? 0);
  }

  async createKbFaq(faq: KbFaq): Promise<KbFaq> {
    const inserted = this.db()
      .insert(kbFaqs)
      .values({
        id: faq.id,
        kbId: faq.kbId,
        workspaceId: faq.workspaceId,
        question: faq.question,
        similarQuestionsJson: JSON.stringify(faq.similarQuestions),
        answer: faq.answer,
        sourcePage: faq.sourcePage ?? null,
        tagsJson: JSON.stringify(faq.tags),
        enabled: faq.enabled ? 1 : 0,
        hitCount: faq.hitCount,
        createdBy: faq.createdBy ?? null,
        createdAt: faq.createdAt,
        updatedAt: faq.updatedAt,
      })
      .returning()
      .get();
    return inserted ? mapKbFaq(inserted) : faq;
  }

  async getKbFaq(kbId: string, faqId: string): Promise<KbFaq | null> {
    const row = this.db()
      .select()
      .from(kbFaqs)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .get();
    return row ? mapKbFaq(row) : null;
  }

  async listKbFaqs(params: {
    kbId: string;
    enabledOnly?: boolean;
    q?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: KbFaq[]; total: number }> {
    const page = Math.max(1, Math.trunc(params.page ?? 1));
    const pageSize = Math.max(
      1,
      Math.min(200, Math.trunc(params.pageSize ?? 50)),
    );
    const offset = (page - 1) * pageSize;
    const conditions: DrizzleSql[] = [eq(kbFaqs.kbId, params.kbId)];
    if (params.enabledOnly) {
      conditions.push(eq(kbFaqs.enabled, 1));
    }
    const needle = params.q?.trim().toLowerCase();
    if (needle) {
      const pattern = `%${escapeSqliteLike(needle)}%`;
      conditions.push(
        sql`(lower(${kbFaqs.question}) LIKE ${pattern} ESCAPE '\\' OR lower(${kbFaqs.similarQuestionsJson}) LIKE ${pattern} ESCAPE '\\' OR lower(${kbFaqs.answer}) LIKE ${pattern} ESCAPE '\\' OR lower(${kbFaqs.tagsJson}) LIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const totalRow = this.db()
      .select({ count: sql<number>`count(*)` })
      .from(kbFaqs)
      .where(whereClause)
      .get();
    const rows = this.db()
      .select()
      .from(kbFaqs)
      .where(whereClause)
      .orderBy(desc(kbFaqs.updatedAt), desc(kbFaqs.createdAt))
      .limit(pageSize)
      .offset(offset)
      .all();
    return {
      items: rows.map(mapKbFaq),
      total: Number(totalRow?.count ?? 0),
    };
  }

  async updateKbFaq(
    kbId: string,
    faqId: string,
    patch: Partial<KbFaq>,
  ): Promise<KbFaq | null> {
    const existing = this.db()
      .select()
      .from(kbFaqs)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .get();
    if (!existing) return null;
    const updates: Partial<typeof kbFaqs.$inferInsert> = {
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    if (patch.question !== undefined) {
      updates.question = patch.question;
    }
    if (patch.similarQuestions !== undefined) {
      updates.similarQuestionsJson = JSON.stringify(patch.similarQuestions);
    }
    if (patch.answer !== undefined) {
      updates.answer = patch.answer;
    }
    if (patch.sourcePage !== undefined) {
      updates.sourcePage = patch.sourcePage ?? null;
    }
    if (patch.tags !== undefined) {
      updates.tagsJson = JSON.stringify(patch.tags);
    }
    if (patch.enabled !== undefined) {
      updates.enabled = patch.enabled ? 1 : 0;
    }
    if (patch.hitCount !== undefined) {
      updates.hitCount = patch.hitCount;
    }
    if (patch.createdBy !== undefined) {
      updates.createdBy = patch.createdBy ?? null;
    }
    const updated = this.db()
      .update(kbFaqs)
      .set(updates)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .returning()
      .get();
    return updated ? mapKbFaq(updated) : null;
  }

  async deleteKbFaq(kbId: string, faqId: string): Promise<boolean> {
    const deleted = this.db()
      .delete(kbFaqs)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .returning({ id: kbFaqs.id })
      .get();
    return Boolean(deleted);
  }

  async incrementKbFaqHit(kbId: string, faqId: string): Promise<void> {
    this.db()
      .update(kbFaqs)
      .set({ hitCount: sql`${kbFaqs.hitCount} + 1` })
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .run();
  }

  async listEnabledKbFaqsForSearch(kbIds: readonly string[]): Promise<KbFaq[]> {
    if (kbIds.length === 0) return [];
    if (kbIds.length === 1) {
      this.stmtListEnabledFaqsSingle ??= this.rawDb().query<
        RawKbFaqRow,
        [string]
      >(
        `SELECT id, kb_id, workspace_id, question, similar_questions_json,
                answer, source_page, tags_json, enabled, hit_count,
                created_by, created_at, updated_at
         FROM kb_faqs
         WHERE kb_id = ? AND enabled = 1
         ORDER BY hit_count DESC, updated_at DESC`,
      );
      return this.stmtListEnabledFaqsSingle.all(kbIds[0]!).map(mapRawKbFaq);
    }
    const placeholders = kbIds.map(() => "?").join(", ");
    const rows = this.rawDb()
      .query<RawKbFaqRow, SQLQueryBindings[]>(
        `SELECT id, kb_id, workspace_id, question, similar_questions_json,
                answer, source_page, tags_json, enabled, hit_count,
                created_by, created_at, updated_at
         FROM kb_faqs
         WHERE kb_id IN (${placeholders}) AND enabled = 1
         ORDER BY hit_count DESC, updated_at DESC`,
      )
      .all(...kbIds);
    return rows.map(mapRawKbFaq);
  }

  async recordUsageEvent(event: UsageEventRecord): Promise<void> {
    const inputTokens = Math.max(0, Math.trunc(event.inputTokens));
    const outputTokens = Math.max(0, Math.trunc(event.outputTokens));
    const totalTokens =
      event.totalTokens !== undefined
        ? Math.max(0, Math.trunc(event.totalTokens))
        : inputTokens + outputTokens;
    this.db()
      .insert(usageEvents)
      .values({
        id: event.id,
        workspaceId: event.workspaceId,
        kbId: event.kbId ?? null,
        kind: event.kind,
        model: event.model ?? null,
        inputTokens,
        outputTokens,
        totalTokens,
        metadataJson: JSON.stringify(event.metadata ?? {}),
        createdAt: event.createdAt,
      })
      .run();
  }

  async getWorkspaceUsageSummary(params: {
    workspaceId: string;
    sinceIso: string;
    periodDays: number;
    monthlyQuotaTokens: number;
  }): Promise<WorkspaceUsageSummary> {
    const baseWhere = and(
      eq(usageEvents.workspaceId, params.workspaceId),
      gte(usageEvents.createdAt, params.sinceIso),
    );
    const kindRows = this.db()
      .select({
        kind: usageEvents.kind,
        count: sql<number>`count(*)`,
        inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)`,
        outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)`,
        totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      })
      .from(usageEvents)
      .where(baseWhere)
      .groupBy(usageEvents.kind)
      .all();

    const kbRows = this.db()
      .select({
        kbId: usageEvents.kbId,
        totalEvents: sql<number>`count(*)`,
        totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      })
      .from(usageEvents)
      .where(and(baseWhere, isNotNull(usageEvents.kbId)))
      .groupBy(usageEvents.kbId)
      .orderBy(
        desc(sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`),
        asc(usageEvents.kbId),
      )
      .all();

    let totalEvents = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalTokens = 0;
    const byKind: UsageKindBreakdown[] = [];

    for (const row of kindRows) {
      const count = Number(row.count ?? 0);
      const inputTokens = Number(row.inputTokens ?? 0);
      const outputTokens = Number(row.outputTokens ?? 0);
      const rowTotalTokens = Number(row.totalTokens ?? 0);
      totalEvents += count;
      totalInputTokens += inputTokens;
      totalOutputTokens += outputTokens;
      totalTokens += rowTotalTokens;
      if (isUsageEventKind(row.kind)) {
        byKind.push({
          kind: row.kind,
          count,
          inputTokens,
          outputTokens,
          totalTokens: rowTotalTokens,
        });
      }
    }

    byKind.sort(
      (left, right) =>
        right.totalTokens - left.totalTokens ||
        left.kind.localeCompare(right.kind),
    );

    const byKb = kbRows.flatMap((row) =>
      row.kbId
        ? [
            {
              kbId: row.kbId,
              totalEvents: Number(row.totalEvents ?? 0),
              totalTokens: Number(row.totalTokens ?? 0),
            },
          ]
        : [],
    );

    const monthlyQuotaTokens = Math.max(
      0,
      Math.trunc(params.monthlyQuotaTokens),
    );
    return {
      workspaceId: params.workspaceId,
      periodDays: params.periodDays,
      totalEvents,
      totalInputTokens,
      totalOutputTokens,
      totalTokens,
      monthlyQuotaTokens,
      quotaExceeded:
        monthlyQuotaTokens > 0 && totalTokens >= monthlyQuotaTokens,
      byKind,
      byKb,
    };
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

  async getSectionsByRefs(
    refs: ReadonlyArray<{ kbId: string; page: string; section: string }>,
  ): Promise<IndexedSectionHit[]> {
    if (refs.length === 0) return [];
    this.stmtGetSectionByRef ??= this.rawDb().query<
      RawWikiSectionRow,
      [string, string, string]
    >(
      `SELECT kb_id, workspace_id, page, section, ref, title, heading,
              description, excerpt, prose, source_paths_json
       FROM wiki_sections
       WHERE kb_id = ? AND page = ? AND section = ?`,
    );
    const seen = new Set<string>();
    const results: IndexedSectionHit[] = [];
    for (const ref of refs) {
      const key = `${ref.kbId}\0${ref.page}\0${ref.section}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const row = this.stmtGetSectionByRef.get(ref.kbId, ref.page, ref.section);
      if (!row) continue;
      results.push({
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
        score: 0,
      });
    }
    return results;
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

const VALID_API_KEY_SCOPE_SET = new Set<string>(API_KEY_SCOPES);

function parseApiKeyScopes(raw: string | null): ApiKeyScope[] | undefined {
  if (!raw) return undefined;
  const parsed = safeJsonParse<unknown>(raw, undefined);
  if (!Array.isArray(parsed)) return undefined;
  return parsed.filter(
    (item): item is ApiKeyScope =>
      typeof item === "string" && VALID_API_KEY_SCOPE_SET.has(item),
  );
}

function parseStringArray(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  const parsed = safeJsonParse<unknown>(raw, undefined);
  if (!Array.isArray(parsed)) return undefined;
  return parsed.filter((item): item is string => typeof item === "string");
}

function ensureSqliteUserForMember(
  tx: SqliteTx,
  member: WorkspaceMember,
): string {
  const byId = tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, member.userId))
    .get();
  if (byId) return byId.id;

  const normalizedEmail = member.email.trim().toLowerCase();
  const byEmail = tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .get();
  if (byEmail) return byEmail.id;

  tx.insert(users)
    .values({
      id: member.userId,
      email: normalizedEmail,
      name: member.name?.trim() || normalizedEmail,
      avatarUrl: null,
      passwordHash: null,
      systemRole:
        member.userId === "user-default-owner" ? "platform_admin" : "user",
      status: "active",
      lastLoginAt: null,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
    })
    .run();
  return member.userId;
}

function mapUser(row: typeof users.$inferSelect): StoredUserRecord {
  return {
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      ...(row.avatarUrl !== null ? { avatarUrl: row.avatarUrl } : {}),
      systemRole: row.systemRole as SystemRole,
      status: row.status as UserStatus,
      ...(row.lastLoginAt !== null ? { lastLoginAt: row.lastLoginAt } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    passwordHash: row.passwordHash,
  };
}

function mapSession(row: typeof sessions.$inferSelect): StoredSessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    tokenHash: row.tokenHash,
    clientType: row.clientType as SessionClientType,
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    expiresAt: row.expiresAt,
    lastSeenAt: row.lastSeenAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

function mapInvitation(
  row: typeof workspaceInvitations.$inferSelect,
): StoredWorkspaceInvitationRecord {
  return {
    invitation: {
      id: row.id,
      workspaceId: row.workspaceId,
      email: row.email,
      role: row.role as InvitationRole,
      ...(row.invitedByUserId !== null
        ? { invitedByUserId: row.invitedByUserId }
        : {}),
      expiresAt: row.expiresAt,
      ...(row.acceptedAt !== null ? { acceptedAt: row.acceptedAt } : {}),
      ...(row.revokedAt !== null ? { revokedAt: row.revokedAt } : {}),
      createdAt: row.createdAt,
    },
    tokenHash: row.tokenHash,
  };
}

function mapWorkspaceMember(
  row: typeof workspaceMembers.$inferSelect,
  userEmail?: string | null,
  userName?: string | null,
): WorkspaceMember {
  const name = userName ?? row.name;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    email: userEmail ?? row.email,
    ...(name !== null ? { name } : {}),
    role: row.role as RbacRole,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapApiKey(row: typeof apiKeys.$inferSelect): StoredApiKeyRecord {
  const scopes = parseApiKeyScopes(row.scopesJson);
  const allowedKbIds = parseStringArray(row.allowedKbIdsJson);
  return {
    apiKey: {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      prefix: row.prefix,
      role: row.role as RbacRole,
      ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
      ...(scopes ? { scopes } : {}),
      ...(allowedKbIds ? { allowedKbIds } : {}),
      ...(row.lastUsedAt ? { lastUsedAt: row.lastUsedAt } : {}),
      ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
      ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
      createdAt: row.createdAt,
    },
    keyHash: row.keyHash,
    isGlobalDevKey: row.isGlobalDevKey === 1,
  };
}

function mapRawKnowledgeBase(row: RawKnowledgeBaseRow): KnowledgeBase {
  const qaConfig = row.qa_config_json
    ? safeJsonParse<KbQaConfig | undefined>(row.qa_config_json, undefined)
    : undefined;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    slug: row.slug,
    name: row.name,
    ...(row.description !== null ? { description: row.description } : {}),
    mode: row.mode as KnowledgeBase["mode"],
    language: row.language,
    ...(row.storage_path ? { storagePath: row.storage_path } : {}),
    ...(row.git_branch ? { gitBranch: row.git_branch } : {}),
    pageCount: row.page_count,
    ...(qaConfig ? { qaConfig } : {}),
    protectStablePages: row.protect_stable_pages === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapKnowledgeBase(
  row: typeof knowledgeBases.$inferSelect,
): KnowledgeBase {
  const qaConfig = row.qaConfigJson
    ? safeJsonParse<KbQaConfig | undefined>(row.qaConfigJson, undefined)
    : undefined;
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
    ...(qaConfig ? { qaConfig } : {}),
    protectStablePages: row.protectStablePages === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapKbProposal(row: typeof kbProposals.$inferSelect): KbProposal {
  const status: KbProposalStatus =
    row.status === "approved" ||
    row.status === "rejected" ||
    row.status === "superseded"
      ? row.status
      : "open";
  return {
    id: row.id,
    kbId: row.kbId,
    workspaceId: row.workspaceId,
    path: row.path,
    title: row.title,
    summary: row.summary,
    status,
    baseVersionHash: row.baseVersionHash,
    proposedMarkdown: row.proposedMarkdown,
    diffText: row.diffText,
    lintWarnings: safeJsonParse<OkfLintWarningDto[]>(row.lintWarningsJson, []),
    preflightSummary: row.preflightSummaryJson
      ? safeJsonParse<KbProposalPreflightSummary | null>(
          row.preflightSummaryJson,
          null,
        )
      : null,
    proposerUserId: row.proposerUserId,
    proposerEmail: row.proposerEmail,
    proposerKeyId: row.proposerKeyId,
    proposerKind: row.proposerKind,
    reviewerUserId: row.reviewerUserId,
    reviewerEmail: row.reviewerEmail,
    reviewNote: row.reviewNote,
    appliedCommitSha: row.appliedCommitSha,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    reviewedAt: row.reviewedAt,
  };
}

function escapeSqliteLike(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

function mapChatSession(row: typeof chatSessions.$inferSelect): ChatSession {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    actorKeyId: row.actorKeyId,
    actorUserId: row.actorUserId,
    title: row.title,
    kbIds: safeJsonParse<string[]>(row.kbIdsJson, []),
    activeProfile: (row.activeProfile === "code" ||
    row.activeProfile === "docs" ||
    row.activeProfile === "cross-kb"
      ? row.activeProfile
      : "cross-kb") as EffectiveQaProfile,
    pinned: row.pinned === 1,
    shareToken: row.shareToken,
    shareExpiresAt: row.shareExpiresAt,
    messageCount: row.messageCount,
    lastMessageAt: row.lastMessageAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapChatMessage(row: typeof chatMessages.$inferSelect): ChatMessage {
  return {
    id: row.id,
    sessionId: row.sessionId,
    parentMessageId: row.parentMessageId,
    role: row.role as ChatMessage["role"],
    parts: safeJsonParse<Array<Record<string, unknown>>>(row.partsJson, []),
    plainText: row.plainText,
    mode:
      row.mode === "claude-agent-sdk" || row.mode === "extractive-fallback"
        ? row.mode
        : null,
    profileUsed:
      row.profileUsed === "code" ||
      row.profileUsed === "docs" ||
      row.profileUsed === "cross-kb"
        ? row.profileUsed
        : null,
    citations: safeJsonParse<KbCitation[]>(row.citationsJson, []),
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    latencyMs: row.latencyMs,
    ttftMs: row.ttftMs,
    aborted: row.aborted === 1,
    traceId: row.traceId,
    createdAt: row.createdAt,
  };
}

function mapChatFeedback(row: typeof chatFeedback.$inferSelect): ChatFeedback {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    sessionId: row.sessionId,
    messageId: row.messageId,
    actorKeyId: row.actorKeyId,
    actorUserId: row.actorUserId,
    rating: row.rating as ChatFeedbackRating,
    tags: safeJsonParse<ChatFeedbackTag[]>(row.tagsJson, []),
    comment: row.comment,
    targetKbId: row.targetKbId,
    targetPage: row.targetPage,
    governanceStatus: row.governanceStatus as ChatGovernanceStatus,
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

function mapKbEmbedding(
  row: typeof kbEmbeddings.$inferSelect,
): KbEmbeddingRecord {
  const blobBytes = row.vectorBlob;
  return {
    id: row.id,
    kbId: row.kbId,
    targetKind: row.targetKind === "source_chunk" ? "source_chunk" : "section",
    targetId: row.targetId,
    pagePath: row.pagePath,
    sectionAnchor: row.sectionAnchor,
    model: row.model,
    dimensions: row.dimensions,
    contentHash: row.contentHash,
    vectorBlob: new Uint8Array(
      blobBytes.buffer,
      blobBytes.byteOffset,
      blobBytes.byteLength,
    ),
    updatedAt: row.updatedAt,
  };
}

function mapRawKbFaq(row: RawKbFaqRow): KbFaq {
  const similar = safeJsonParse<unknown>(row.similar_questions_json, []);
  const tags = safeJsonParse<unknown>(row.tags_json, []);
  return {
    id: row.id,
    kbId: row.kb_id,
    workspaceId: row.workspace_id,
    question: row.question,
    similarQuestions: Array.isArray(similar)
      ? similar.filter((item): item is string => typeof item === "string")
      : [],
    answer: row.answer,
    sourcePage: row.source_page ?? null,
    tags: Array.isArray(tags)
      ? tags.filter((item): item is string => typeof item === "string")
      : [],
    enabled: row.enabled === 1,
    hitCount: row.hit_count,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapKbFaq(row: typeof kbFaqs.$inferSelect): KbFaq {
  const similar = safeJsonParse<unknown>(row.similarQuestionsJson, []);
  const tags = safeJsonParse<unknown>(row.tagsJson, []);
  return {
    id: row.id,
    kbId: row.kbId,
    workspaceId: row.workspaceId,
    question: row.question,
    similarQuestions: Array.isArray(similar)
      ? similar.filter((item): item is string => typeof item === "string")
      : [],
    answer: row.answer,
    sourcePage: row.sourcePage ?? null,
    tags: Array.isArray(tags)
      ? tags.filter((item): item is string => typeof item === "string")
      : [],
    enabled: row.enabled === 1,
    hitCount: row.hitCount,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isUsageEventKind(value: string): value is UsageEventKind {
  return (USAGE_EVENT_KINDS as readonly string[]).includes(value);
}
