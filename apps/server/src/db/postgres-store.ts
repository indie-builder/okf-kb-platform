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
import { SQL } from "bun";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL as DrizzleSql,
  sql,
} from "drizzle-orm";
import { type BunSQLDatabase, drizzle } from "drizzle-orm/bun-sql";
import { computePathBoost } from "../rag/indexer.js";
import { conflict, forbidden, notFound } from "../services/errors.js";
import { applyPostgresMigrations, type MigrationResult } from "./migrator.js";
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
  postgresSchema,
  sessions,
  sourceChunks,
  syncRunLogs,
  usageEvents,
  users,
  wikiSections,
  workspaceInvitations,
  workspaceMembers,
  workspaces,
} from "./schema/postgres.js";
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
  SetupBootstrapInput,
  SourceChunkRecord,
  StoredKbProposalRecord,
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

type PgOrm = BunSQLDatabase<typeof postgresSchema>;
type PgTx = Parameters<Parameters<PgOrm["transaction"]>[0]>[0];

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

  async deleteWorkspace(id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(workspaces)
      .where(eq(workspaces.id, id))
      .returning({ id: workspaces.id });
    return deleted.length > 0;
  }

  async createWorkspaceWithOwner(
    workspace: Workspace,
    ownerMember: WorkspaceMember,
  ): Promise<{ workspace: Workspace; member: WorkspaceMember }> {
    const normalizedEmail = ownerMember.email.trim().toLowerCase();
    return this.db.transaction(async (tx) => {
      await tx.insert(workspaces).values({
        id: workspace.id,
        slug: workspace.slug,
        name: workspace.name,
        description: workspace.description ?? null,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      });
      const effectiveUserId = await ensurePgUserForMember(tx, {
        ...ownerMember,
        email: normalizedEmail,
      });
      const member: WorkspaceMember = {
        ...ownerMember,
        userId: effectiveUserId,
        email: normalizedEmail,
      };
      await tx.insert(workspaceMembers).values({
        id: member.id,
        workspaceId: member.workspaceId,
        userId: member.userId,
        email: member.email,
        name: member.name ?? null,
        role: member.role,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      });
      return { workspace, member };
    });
  }

  async getUserById(id: string): Promise<StoredUserRecord | null> {
    const rows = await this.db
      .select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    return rows[0] ? mapPgUser(rows[0]) : null;
  }

  async getUserByEmail(email: string): Promise<StoredUserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const rows = await this.db
      .select()
      .from(users)
      .where(sql`LOWER(${users.email}) = ${normalized}`)
      .limit(1);
    return rows[0] ? mapPgUser(rows[0]) : null;
  }

  async listUsers(
    options?: SqlPaginationOptions,
  ): Promise<{ items: User[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Math.trunc(options?.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
    const q = options?.q?.trim();
    const whereClause = q
      ? or(ilike(users.email, `%${q}%`), ilike(users.name, `%${q}%`))
      : undefined;

    const countRows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(whereClause);
    const orderDirection = options?.sortOrder === "asc" ? asc : desc;
    const orderColumn =
      options?.sortBy === "email"
        ? users.email
        : options?.sortBy === "name"
          ? users.name
          : users.createdAt;
    const rows = await this.db
      .select()
      .from(users)
      .where(whereClause)
      .orderBy(orderDirection(orderColumn))
      .limit(limit)
      .offset(offset);
    return {
      items: rows.map((row) => mapPgUser(row).user),
      total: Number(countRows[0]?.count ?? 0),
    };
  }

  async countPasswordUsers(): Promise<number> {
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.status, "active"), isNotNull(users.passwordHash)));
    return Number(rows[0]?.count ?? 0);
  }

  async countActivePlatformAdmins(withPasswordOnly = false): Promise<number> {
    const conditions = [
      eq(users.status, "active"),
      eq(users.systemRole, "platform_admin"),
    ];
    if (withPasswordOnly) {
      conditions.push(isNotNull(users.passwordHash));
    }
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(and(...conditions));
    return Number(rows[0]?.count ?? 0);
  }

  async createUser(
    user: User,
    passwordHash: string | null,
  ): Promise<StoredUserRecord> {
    const normalized: User = {
      ...user,
      email: user.email.trim().toLowerCase(),
    };
    await this.db.insert(users).values({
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
    });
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

    await this.db.update(users).set(setValues).where(eq(users.id, id));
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
    return this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      const row = existingRows[0];
      if (!row) return null;
      const nextStatus = patch.status ?? (row.status as UserStatus);
      const nextSystemRole = patch.systemRole ?? (row.systemRole as SystemRole);

      const losingAdmin =
        row.status === "active" &&
        row.systemRole === "platform_admin" &&
        (nextStatus !== "active" || nextSystemRole !== "platform_admin");
      if (losingAdmin) {
        const countRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(users)
          .where(
            and(
              eq(users.status, "active"),
              eq(users.systemRole, "platform_admin"),
            ),
          );
        if (Number(countRows[0]?.count ?? 0) <= 1) {
          throw conflict(
            "Cannot disable or demote the last active platform administrator.",
          );
        }
      }

      if (nextStatus === "disabled" && row.status !== "disabled") {
        const ownedMemberships = await tx
          .select({ workspaceId: workspaceMembers.workspaceId })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.userId, id),
              eq(workspaceMembers.role, "owner"),
            ),
          );
        for (const membership of ownedMemberships) {
          const ownerCountRows = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, membership.workspaceId),
                eq(workspaceMembers.role, "owner"),
              ),
            );
          if (Number(ownerCountRows[0]?.count ?? 0) <= 1) {
            throw conflict(
              `Cannot disable user because they are the sole owner of workspace "${membership.workspaceId}".`,
            );
          }
        }
      }

      const updated = await tx
        .update(users)
        .set({
          status: nextStatus,
          systemRole: nextSystemRole,
          updatedAt: patch.updatedAt,
        })
        .where(eq(users.id, id))
        .returning();
      return updated[0] ? mapPgUser(updated[0]).user : null;
    });
  }

  async completeFirstRunSetup(
    input: SetupBootstrapInput,
  ): Promise<{ user: User; workspace: Workspace; member: WorkspaceMember }> {
    const normalizedEmail = input.user.email.trim().toLowerCase();
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(7061501)`);
      const existingPwdRows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(and(eq(users.status, "active"), isNotNull(users.passwordHash)));
      if (Number(existingPwdRows[0]?.count ?? 0) > 0) {
        throw forbidden("Initial setup has already been completed.");
      }

      const normalizedUser: User = { ...input.user, email: normalizedEmail };
      await tx.insert(users).values({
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
      });

      const existingWsRows = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, input.workspace.id))
        .limit(1);
      let workspace: Workspace;
      if (existingWsRows[0]) {
        await tx
          .update(workspaces)
          .set({
            name: input.workspace.name,
            updatedAt: input.workspace.updatedAt,
          })
          .where(eq(workspaces.id, input.workspace.id));
        workspace = {
          ...mapPgWorkspace(existingWsRows[0]),
          name: input.workspace.name,
          updatedAt: input.workspace.updatedAt,
        };
      } else {
        await tx.insert(workspaces).values({
          id: input.workspace.id,
          slug: input.workspace.slug,
          name: input.workspace.name,
          description: input.workspace.description ?? null,
          createdAt: input.workspace.createdAt,
          updatedAt: input.workspace.updatedAt,
        });
        workspace = input.workspace;
      }

      const member: WorkspaceMember = {
        ...input.member,
        workspaceId: workspace.id,
        userId: normalizedUser.id,
        email: normalizedEmail,
      };
      await tx.insert(workspaceMembers).values({
        id: member.id,
        workspaceId: member.workspaceId,
        userId: member.userId,
        email: member.email,
        name: member.name ?? null,
        role: member.role,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      });

      if (
        input.replacePlaceholderUserId &&
        input.replacePlaceholderUserId !== normalizedUser.id
      ) {
        await tx
          .delete(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspace.id),
              eq(workspaceMembers.userId, input.replacePlaceholderUserId),
            ),
          );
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
    return this.db.transaction(async (tx) => {
      const normalizedUser: User = { ...input.user, email: normalizedEmail };
      await tx.insert(users).values({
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
      });

      await tx.insert(workspaces).values({
        id: input.workspace.id,
        slug: input.workspace.slug,
        name: input.workspace.name,
        description: input.workspace.description ?? null,
        createdAt: input.workspace.createdAt,
        updatedAt: input.workspace.updatedAt,
      });

      const member: WorkspaceMember = {
        ...input.member,
        workspaceId: input.workspace.id,
        userId: normalizedUser.id,
        email: normalizedEmail,
      };
      await tx.insert(workspaceMembers).values({
        id: member.id,
        workspaceId: member.workspaceId,
        userId: member.userId,
        email: member.email,
        name: member.name ?? null,
        role: member.role,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt,
      });

      return { user: normalizedUser, workspace: input.workspace, member };
    });
  }

  async createSession(
    session: StoredSessionRecord,
  ): Promise<StoredSessionRecord> {
    await this.db.insert(sessions).values({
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
    });
    return session;
  }

  async getSessionById(id: string): Promise<StoredSessionRecord | null> {
    const rows = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, id))
      .limit(1);
    return rows[0] ? mapPgSession(rows[0]) : null;
  }

  async getSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: StoredSessionRecord; user: User } | null> {
    const rows = await this.db
      .select({
        session: sessions,
        user: users,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.tokenHash, tokenHash))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      session: mapPgSession(row.session),
      user: mapPgUser(row.user).user,
    };
  }

  async listUserSessions(userId: string): Promise<StoredSessionRecord[]> {
    const nowIso = new Date().toISOString();
    const rows = await this.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, nowIso),
        ),
      )
      .orderBy(desc(sessions.lastSeenAt));
    return rows.map(mapPgSession);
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
    await this.db.update(sessions).set(values).where(eq(sessions.id, id));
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
    const updated = await this.db
      .update(sessions)
      .set({ revokedAt })
      .where(and(...conditions))
      .returning({ id: sessions.id });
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
    const updated = await this.db
      .update(sessions)
      .set({ revokedAt })
      .where(and(...conditions))
      .returning({ id: sessions.id });
    return updated.length;
  }

  async pruneExpiredSessions(nowIso: string): Promise<number> {
    const deleted = await this.db
      .delete(sessions)
      .where(lte(sessions.expiresAt, nowIso))
      .returning({ id: sessions.id });
    return deleted.length;
  }

  async createWorkspaceInvitation(
    record: StoredWorkspaceInvitationRecord,
  ): Promise<WorkspaceInvitation> {
    const normalized: WorkspaceInvitation = {
      ...record.invitation,
      email: record.invitation.email.trim().toLowerCase(),
    };
    await this.db.insert(workspaceInvitations).values({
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
    });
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
    const rows = await this.db
      .select()
      .from(workspaceInvitations)
      .where(and(...conditions))
      .orderBy(desc(workspaceInvitations.createdAt));
    return rows.map((row) => mapPgInvitation(row).invitation);
  }

  async getWorkspaceInvitationById(
    workspaceId: string,
    inviteId: string,
  ): Promise<WorkspaceInvitation | null> {
    const rows = await this.db
      .select()
      .from(workspaceInvitations)
      .where(
        and(
          eq(workspaceInvitations.workspaceId, workspaceId),
          eq(workspaceInvitations.id, inviteId),
        ),
      )
      .limit(1);
    return rows[0] ? mapPgInvitation(rows[0]).invitation : null;
  }

  async getWorkspaceInvitationByTokenHash(
    tokenHash: string,
  ): Promise<StoredWorkspaceInvitationRecord | null> {
    const rows = await this.db
      .select()
      .from(workspaceInvitations)
      .where(eq(workspaceInvitations.tokenHash, tokenHash))
      .limit(1);
    return rows[0] ? mapPgInvitation(rows[0]) : null;
  }

  async revokeWorkspaceInvitation(
    workspaceId: string,
    inviteId: string,
    revokedAt: string,
  ): Promise<boolean> {
    const updated = await this.db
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
      .returning({ id: workspaceInvitations.id });
    return updated.length > 0;
  }

  async acceptWorkspaceInvitation(
    input: AcceptInvitationTransactionInput,
  ): Promise<{ user: User; member: WorkspaceMember }> {
    const normalizedEmail = input.user.email.trim().toLowerCase();
    return this.db.transaction(async (tx) => {
      const invRows = await tx
        .select()
        .from(workspaceInvitations)
        .where(eq(workspaceInvitations.id, input.invitationId))
        .limit(1);
      const inv = invRows[0];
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
        await tx.insert(users).values({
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
        });
      } else if (input.activateExistingUser) {
        await tx
          .update(users)
          .set({
            name: normalizedUser.name,
            ...(input.passwordHash !== undefined
              ? { passwordHash: input.passwordHash }
              : {}),
            status: "active",
            updatedAt: input.acceptedAt,
          })
          .where(eq(users.id, normalizedUser.id));
      }

      const existingMemberRows = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, inv.workspaceId),
            eq(workspaceMembers.userId, normalizedUser.id),
          ),
        )
        .limit(1);

      let member: WorkspaceMember;
      if (existingMemberRows[0]) {
        member = mapPgMember(existingMemberRows[0]);
      } else {
        member = {
          ...input.member,
          workspaceId: inv.workspaceId,
          userId: normalizedUser.id,
          email: normalizedEmail,
          name: normalizedUser.name,
          role: inv.role as RbacRole,
        };
        await tx.insert(workspaceMembers).values({
          id: member.id,
          workspaceId: member.workspaceId,
          userId: member.userId,
          email: member.email,
          name: member.name ?? null,
          role: member.role,
          createdAt: member.createdAt,
          updatedAt: member.updatedAt,
        });
      }

      await tx
        .update(workspaceInvitations)
        .set({ acceptedAt: input.acceptedAt })
        .where(eq(workspaceInvitations.id, input.invitationId));

      const freshUserRows = await tx
        .select()
        .from(users)
        .where(eq(users.id, normalizedUser.id))
        .limit(1);
      return {
        user: freshUserRows[0]
          ? mapPgUser(freshUserRows[0]).user
          : normalizedUser,
        member,
      };
    });
  }

  async listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const rows = await this.db
      .select({
        member: workspaceMembers,
        userEmail: users.email,
        userName: users.name,
      })
      .from(workspaceMembers)
      .leftJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.createdAt));
    return rows.map((row) =>
      mapPgMember(row.member, row.userEmail, row.userName),
    );
  }

  async getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<WorkspaceMember | null> {
    const rows = await this.db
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
      .limit(1);
    return rows[0]
      ? mapPgMember(rows[0].member, rows[0].userEmail, rows[0].userName)
      : null;
  }

  async getWorkspaceMemberByUserId(
    workspaceId: string,
    userId: string,
  ): Promise<WorkspaceMember | null> {
    const rows = await this.db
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
      .limit(1);
    return rows[0]
      ? mapPgMember(rows[0].member, rows[0].userEmail, rows[0].userName)
      : null;
  }

  async listUserWorkspaces(
    userId: string,
  ): Promise<WorkspaceMembershipWithWorkspace[]> {
    const rows = await this.db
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
      .orderBy(asc(workspaces.createdAt));
    return rows.map((row) => ({
      workspace: mapPgWorkspace(row.workspace),
      member: mapPgMember(row.member, row.userEmail, row.userName),
    }));
  }

  async countWorkspaceOwners(workspaceId: string): Promise<number> {
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.role, "owner"),
        ),
      );
    return Number(rows[0]?.count ?? 0);
  }

  async createWorkspaceMember(
    member: WorkspaceMember,
  ): Promise<WorkspaceMember> {
    const normalizedEmail = member.email.trim().toLowerCase();
    return this.db.transaction(async (tx) => {
      const effectiveUserId = await ensurePgUserForMember(tx, {
        ...member,
        email: normalizedEmail,
      });
      const resolved: WorkspaceMember = {
        ...member,
        userId: effectiveUserId,
        email: normalizedEmail,
      };
      await tx.insert(workspaceMembers).values({
        id: resolved.id,
        workspaceId: resolved.workspaceId,
        userId: resolved.userId,
        email: resolved.email,
        name: resolved.name ?? null,
        role: resolved.role,
        createdAt: resolved.createdAt,
        updatedAt: resolved.updatedAt,
      });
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

  async updateWorkspaceMemberRoleSafe(
    workspaceId: string,
    memberId: string,
    role: RbacRole,
    updatedAt: string,
  ): Promise<WorkspaceMember | null> {
    return this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        )
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return null;

      if (existing.role === "owner" && role !== "owner") {
        const ownerCountRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.role, "owner"),
            ),
          );
        if (Number(ownerCountRows[0]?.count ?? 0) <= 1) {
          throw conflict("Cannot demote the last owner of a workspace.");
        }
      }

      await tx
        .update(workspaceMembers)
        .set({ role, updatedAt })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        );

      const userRows = await tx
        .select({ email: users.email, name: users.name })
        .from(users)
        .where(eq(users.id, existing.userId))
        .limit(1);
      return mapPgMember(
        { ...existing, role, updatedAt },
        userRows[0]?.email ?? null,
        userRows[0]?.name ?? null,
      );
    });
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

  async deleteWorkspaceMemberSafe(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        )
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return false;

      if (existing.role === "owner") {
        const ownerCountRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(workspaceMembers)
          .where(
            and(
              eq(workspaceMembers.workspaceId, workspaceId),
              eq(workspaceMembers.role, "owner"),
            ),
          );
        if (Number(ownerCountRows[0]?.count ?? 0) <= 1) {
          throw conflict("Cannot remove the last owner of a workspace.");
        }
      }

      const deleted = await tx
        .delete(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, memberId),
          ),
        )
        .returning({ id: workspaceMembers.id });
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
    return this.db.transaction(async (tx) => {
      const fromRows = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, fromMemberId),
          ),
        )
        .limit(1);
      const fromRow = fromRows[0];
      if (!fromRow) {
        throw notFound(`Member "${fromMemberId}" not found.`);
      }
      if (fromRow.role !== "owner") {
        throw forbidden("Only an existing owner can transfer ownership.");
      }

      const targetRows = await tx
        .select()
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, targetMemberId),
          ),
        )
        .limit(1);
      const targetRow = targetRows[0];
      if (!targetRow) {
        throw notFound(`Member "${targetMemberId}" not found.`);
      }
      if (fromRow.id === targetRow.id) {
        throw conflict("Target member is already the current owner.");
      }

      await tx
        .update(workspaceMembers)
        .set({ role: "owner", updatedAt })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, targetMemberId),
          ),
        );

      await tx
        .update(workspaceMembers)
        .set({ role: demoteSelfTo, updatedAt })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.id, fromMemberId),
          ),
        );

      const rows = await tx
        .select({
          member: workspaceMembers,
          userEmail: users.email,
          userName: users.name,
        })
        .from(workspaceMembers)
        .leftJoin(users, eq(workspaceMembers.userId, users.id))
        .where(eq(workspaceMembers.workspaceId, workspaceId))
        .orderBy(asc(workspaceMembers.createdAt));
      return rows.map((row) =>
        mapPgMember(row.member, row.userEmail, row.userName),
      );
    });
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
      createdByUserId: apiKey.createdByUserId ?? null,
      scopesJson: apiKey.scopes ?? null,
      allowedKbIdsJson: apiKey.allowedKbIds ?? null,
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
      qaConfigJson: kb.qaConfig
        ? (kb.qaConfig as Record<string, unknown>)
        : null,
      protectStablePages: Boolean(kb.protectStablePages),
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
    await this.db
      .update(knowledgeBases)
      .set({
        name: next.name,
        description: next.description ?? null,
        mode: next.mode,
        language: next.language,
        pageCount: next.pageCount ?? 0,
        qaConfigJson: next.qaConfig
          ? (next.qaConfig as Record<string, unknown>)
          : null,
        protectStablePages: Boolean(next.protectStablePages),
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

  async listKbSourceChunks(kbId: string): Promise<IndexedSourceChunkHit[]> {
    const rows = await this.db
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
      .orderBy(asc(sourceChunks.sourceId), asc(sourceChunks.chunkIndex));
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
      const rows = await this.db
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
        .where(inArray(sourceChunks.id, [...batch]));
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

  async recoverStaleRunningJobs(
    staleBeforeIso: string,
    errorMessage: string,
  ): Promise<number> {
    const now = new Date().toISOString();
    const rows = await this.db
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
      .returning({ id: compileJobs.id });
    return rows.length;
  }

  async createAuditLog(entry: AuditLogRecord): Promise<void> {
    await this.db.insert(auditLogs).values({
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
      actorUserId: row.actorUserId,
      actorEmail: row.actorEmail,
      authType: row.authType as AuthType,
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
        sql`${chatSessions.kbIdsJson} @> ${JSON.stringify([options.kbId])}::jsonb`,
      );
    }
    const needle = options.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(${chatSessions.title} ILIKE ${pattern} ESCAPE '\\' OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = ${chatSessions.id} AND m.plain_text ILIKE ${pattern} ESCAPE '\\'))`,
      );
    }
    const whereClause = and(...conditions);
    const totalRows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(chatSessions)
      .where(whereClause);
    const rows = await this.db
      .select()
      .from(chatSessions)
      .where(whereClause)
      .orderBy(
        desc(chatSessions.pinned),
        sql`COALESCE(${chatSessions.lastMessageAt}, ${chatSessions.updatedAt}) DESC`,
        desc(chatSessions.createdAt),
      )
      .limit(limit)
      .offset(offset);
    return {
      items: rows.map(mapPgChatSession),
      total: Number(totalRows[0]?.count ?? 0),
    };
  }

  async getChatSession(sessionId: string): Promise<ChatSession | null> {
    const rows = await this.db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.id, sessionId))
      .limit(1);
    return rows[0] ? mapPgChatSession(rows[0]) : null;
  }

  async getChatSessionByShareToken(
    shareToken: string,
  ): Promise<ChatSession | null> {
    const rows = await this.db
      .select()
      .from(chatSessions)
      .where(eq(chatSessions.shareToken, shareToken))
      .limit(1);
    return rows[0] ? mapPgChatSession(rows[0]) : null;
  }

  async createChatSession(session: ChatSession): Promise<ChatSession> {
    await this.db.insert(chatSessions).values({
      id: session.id,
      workspaceId: session.workspaceId,
      actorKeyId: session.actorKeyId ?? null,
      actorUserId: session.actorUserId ?? null,
      title: session.title,
      kbIdsJson: session.kbIds,
      activeProfile: session.activeProfile,
      pinned: session.pinned,
      shareToken: session.shareToken ?? null,
      shareExpiresAt: session.shareExpiresAt ?? null,
      messageCount: session.messageCount,
      lastMessageAt: session.lastMessageAt ?? null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    });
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
    await this.db
      .update(chatSessions)
      .set({
        title: next.title,
        pinned: next.pinned,
        kbIdsJson: next.kbIds,
        activeProfile: next.activeProfile,
        shareToken: next.shareToken ?? null,
        shareExpiresAt: next.shareExpiresAt ?? null,
        messageCount: next.messageCount,
        lastMessageAt: next.lastMessageAt ?? null,
        updatedAt: next.updatedAt,
      })
      .where(eq(chatSessions.id, sessionId));
    return next;
  }

  async deleteChatSession(sessionId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(chatSessions)
      .where(eq(chatSessions.id, sessionId))
      .returning({ id: chatSessions.id });
    return deleted.length > 0;
  }

  async listChatMessages(sessionId: string): Promise<ChatMessage[]> {
    const rows = await this.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.sessionId, sessionId))
      .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id));
    return rows.map(mapPgChatMessage);
  }

  async getChatMessage(messageId: string): Promise<ChatMessage | null> {
    const rows = await this.db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.id, messageId))
      .limit(1);
    return rows[0] ? mapPgChatMessage(rows[0]) : null;
  }

  async createChatMessage(message: ChatMessage): Promise<ChatMessage> {
    await this.db.transaction(async (tx) => {
      await tx.insert(chatMessages).values({
        id: message.id,
        sessionId: message.sessionId,
        parentMessageId: message.parentMessageId ?? null,
        role: message.role,
        partsJson: message.parts,
        plainText: message.plainText,
        mode: message.mode ?? null,
        profileUsed: message.profileUsed ?? null,
        citationsJson: message.citations,
        inputTokens: message.inputTokens ?? null,
        outputTokens: message.outputTokens ?? null,
        latencyMs: message.latencyMs ?? null,
        ttftMs: message.ttftMs ?? null,
        aborted: message.aborted,
        traceId: message.traceId ?? null,
        createdAt: message.createdAt,
      });
      await tx
        .update(chatSessions)
        .set({
          messageCount: sql`${chatSessions.messageCount} + 1`,
          lastMessageAt: message.createdAt,
          updatedAt: message.createdAt,
        })
        .where(eq(chatSessions.id, message.sessionId));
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
    await this.db
      .update(chatMessages)
      .set({
        partsJson: next.parts,
        plainText: next.plainText,
        mode: next.mode ?? null,
        profileUsed: next.profileUsed ?? null,
        citationsJson: next.citations,
        inputTokens: next.inputTokens ?? null,
        outputTokens: next.outputTokens ?? null,
        latencyMs: next.latencyMs ?? null,
        ttftMs: next.ttftMs ?? null,
        aborted: next.aborted,
        traceId: next.traceId ?? null,
      })
      .where(eq(chatMessages.id, messageId));
    return next;
  }

  async importChatSessions(
    entries: Array<{ session: ChatSession; messages: ChatMessage[] }>,
  ): Promise<{ imported: ChatSession[]; skippedCount: number }> {
    const imported: ChatSession[] = [];
    let skippedCount = 0;

    await this.db.transaction(async (tx) => {
      for (const entry of entries) {
        const existing = await tx
          .select({ id: chatSessions.id })
          .from(chatSessions)
          .where(eq(chatSessions.id, entry.session.id))
          .limit(1);
        if (existing[0]) {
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
        await tx.insert(chatSessions).values({
          id: storedSession.id,
          workspaceId: storedSession.workspaceId,
          actorKeyId: storedSession.actorKeyId ?? null,
          actorUserId: storedSession.actorUserId ?? null,
          title: storedSession.title,
          kbIdsJson: storedSession.kbIds,
          activeProfile: storedSession.activeProfile,
          pinned: storedSession.pinned,
          shareToken: storedSession.shareToken ?? null,
          shareExpiresAt: storedSession.shareExpiresAt ?? null,
          messageCount: storedSession.messageCount,
          lastMessageAt: storedSession.lastMessageAt ?? null,
          createdAt: storedSession.createdAt,
          updatedAt: storedSession.updatedAt,
        });
        for (const msg of entry.messages) {
          await tx.insert(chatMessages).values({
            id: msg.id,
            sessionId: storedSession.id,
            parentMessageId: msg.parentMessageId ?? null,
            role: msg.role,
            partsJson: msg.parts,
            plainText: msg.plainText,
            mode: msg.mode ?? null,
            profileUsed: msg.profileUsed ?? null,
            citationsJson: msg.citations,
            inputTokens: msg.inputTokens ?? null,
            outputTokens: msg.outputTokens ?? null,
            latencyMs: msg.latencyMs ?? null,
            ttftMs: msg.ttftMs ?? null,
            aborted: msg.aborted,
            traceId: msg.traceId ?? null,
            createdAt: msg.createdAt,
          });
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
    const existingRows = await this.db
      .select()
      .from(chatFeedback)
      .where(and(eq(chatFeedback.messageId, feedback.messageId), actorFilter))
      .limit(1);
    const existing = existingRows[0];
    const updatedAt = feedback.updatedAt ?? feedback.createdAt;
    if (existing) {
      const next: ChatFeedback = {
        ...mapPgChatFeedback(existing),
        rating: feedback.rating,
        tags: feedback.tags,
        comment: feedback.comment ?? null,
        targetKbId: feedback.targetKbId ?? null,
        targetPage: feedback.targetPage ?? null,
        governanceStatus: feedback.governanceStatus,
        updatedAt,
      };
      await this.db
        .update(chatFeedback)
        .set({
          rating: next.rating,
          tagsJson: next.tags,
          comment: next.comment ?? null,
          targetKbId: next.targetKbId ?? null,
          targetPage: next.targetPage ?? null,
          governanceStatus: next.governanceStatus,
          updatedAt,
        })
        .where(eq(chatFeedback.id, existing.id));
      return next;
    }

    await this.db.insert(chatFeedback).values({
      id: feedback.id,
      workspaceId: feedback.workspaceId,
      sessionId: feedback.sessionId,
      messageId: feedback.messageId,
      actorKeyId: feedback.actorKeyId ?? null,
      actorUserId: feedback.actorUserId ?? null,
      rating: feedback.rating,
      tagsJson: feedback.tags,
      comment: feedback.comment ?? null,
      targetKbId: feedback.targetKbId ?? null,
      targetPage: feedback.targetPage ?? null,
      governanceStatus: feedback.governanceStatus,
      createdAt: feedback.createdAt,
      updatedAt,
    });
    return { ...feedback, updatedAt };
  }

  async getChatFeedbackById(feedbackId: string): Promise<ChatFeedback | null> {
    const rows = await this.db
      .select()
      .from(chatFeedback)
      .where(eq(chatFeedback.id, feedbackId))
      .limit(1);
    return rows[0] ? mapPgChatFeedback(rows[0]) : null;
  }

  async listChatFeedbackBySession(sessionId: string): Promise<ChatFeedback[]> {
    const rows = await this.db
      .select()
      .from(chatFeedback)
      .where(eq(chatFeedback.sessionId, sessionId))
      .orderBy(desc(chatFeedback.updatedAt));
    return rows.map(mapPgChatFeedback);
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
    const needle = options.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(coalesce(${chatFeedback.comment}, '') ILIKE ${pattern} ESCAPE '\\' OR coalesce(${chatFeedback.targetPage}, '') ILIKE ${pattern} ESCAPE '\\' OR ${chatFeedback.tagsJson}::text ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const totalRows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(chatFeedback)
      .where(whereClause);
    const rows = await this.db
      .select()
      .from(chatFeedback)
      .where(whereClause)
      .orderBy(desc(chatFeedback.createdAt))
      .limit(limit)
      .offset(offset);
    return {
      items: rows.map(mapPgChatFeedback),
      total: Number(totalRows[0]?.count ?? 0),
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
    const existingRows = await this.db
      .select()
      .from(chatFeedback)
      .where(
        and(eq(chatFeedback.id, feedbackId), eq(chatFeedback.targetKbId, kbId)),
      )
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return null;
    const nextComment =
      patch.comment !== undefined ? patch.comment : existing.comment;
    await this.db
      .update(chatFeedback)
      .set({
        governanceStatus: patch.governanceStatus,
        comment: nextComment ?? null,
        updatedAt: patch.updatedAt,
      })
      .where(eq(chatFeedback.id, feedbackId));
    return mapPgChatFeedback({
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
    await this.db.insert(kbProposals).values({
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
      lintWarningsJson: proposal.lintWarnings as unknown[],
      claimOpsJson: claimOps ? (claimOps as unknown[]) : null,
      preflightSummaryJson: proposal.preflightSummary
        ? (proposal.preflightSummary as unknown as Record<string, unknown>)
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
    });
    return proposal;
  }

  async getKbProposal(
    kbId: string,
    proposalId: string,
  ): Promise<StoredKbProposalRecord | null> {
    const rows = await this.db
      .select()
      .from(kbProposals)
      .where(and(eq(kbProposals.id, proposalId), eq(kbProposals.kbId, kbId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const rawClaimOps = parseJsonValue<unknown>(row.claimOpsJson);
    return {
      proposal: mapPgKbProposal(row),
      claimOps: Array.isArray(rawClaimOps)
        ? (rawClaimOps as ClaimOperation[])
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
    const needle = options.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(${kbProposals.path} ILIKE ${pattern} ESCAPE '\\' OR ${kbProposals.title} ILIKE ${pattern} ESCAPE '\\' OR ${kbProposals.summary} ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const totalRows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(kbProposals)
      .where(whereClause);
    const rows = await this.db
      .select()
      .from(kbProposals)
      .where(whereClause)
      .orderBy(desc(kbProposals.createdAt))
      .limit(limit)
      .offset(offset);
    return {
      items: rows.map(mapPgKbProposal),
      total: Number(totalRows[0]?.count ?? 0),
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
    const existingRows = await this.db
      .select()
      .from(kbProposals)
      .where(and(eq(kbProposals.id, proposalId), eq(kbProposals.kbId, kbId)))
      .limit(1);
    const existing = existingRows[0];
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
    await this.db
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
      .where(eq(kbProposals.id, proposalId));
    return mapPgKbProposal({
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
    const rows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(kbProposals)
      .where(and(eq(kbProposals.kbId, kbId), eq(kbProposals.status, "open")));
    return Number(rows[0]?.count ?? 0);
  }

  async upsertKbEmbeddingsBatch(
    records: readonly KbEmbeddingRecord[],
  ): Promise<void> {
    if (records.length === 0) return;
    const deduped = Array.from(
      new Map(records.map((record) => [record.id, record])).values(),
    );
    const BATCH_SIZE = 100;
    await this.db.transaction(async (tx) => {
      for (let i = 0; i < deduped.length; i += BATCH_SIZE) {
        const batch = deduped.slice(i, i + BATCH_SIZE);
        await tx
          .insert(kbEmbeddings)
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
              vectorBlob: record.vectorBlob,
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
          });
      }
    });
  }

  async deleteKbEmbeddingsByPage(
    kbId: string,
    pagePath: string,
  ): Promise<void> {
    await this.db
      .delete(kbEmbeddings)
      .where(
        and(eq(kbEmbeddings.kbId, kbId), eq(kbEmbeddings.pagePath, pagePath)),
      );
  }

  async deleteKbEmbeddingsBySource(
    kbId: string,
    sourceId: string,
  ): Promise<void> {
    const sourcePage = `sources/${sourceId}`;
    const targetPrefix = `${escapePgLike(sourceId)}:%`;
    await this.db
      .delete(kbEmbeddings)
      .where(
        and(
          eq(kbEmbeddings.kbId, kbId),
          eq(kbEmbeddings.targetKind, "source_chunk"),
          sql`(${kbEmbeddings.pagePath} = ${sourcePage} OR ${kbEmbeddings.targetId} = ${sourceId} OR ${kbEmbeddings.targetId} LIKE ${targetPrefix} ESCAPE '\\' OR ${kbEmbeddings.targetId} IN (SELECT id FROM source_chunks WHERE kb_id = ${kbId} AND source_id = ${sourceId}))`,
        ),
      );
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
    const rows = await this.db
      .select()
      .from(kbEmbeddings)
      .where(and(...conditions))
      .orderBy(asc(kbEmbeddings.kbId), asc(kbEmbeddings.id));
    return rows.map(mapPgKbEmbedding);
  }

  async countKbEmbeddings(kbId: string, model?: string): Promise<number> {
    const conditions: DrizzleSql[] = [eq(kbEmbeddings.kbId, kbId)];
    if (model) {
      conditions.push(eq(kbEmbeddings.model, model));
    }
    const rows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(kbEmbeddings)
      .where(and(...conditions));
    return Number(rows[0]?.count ?? 0);
  }

  async createKbFaq(faq: KbFaq): Promise<KbFaq> {
    const rows = await this.db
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
        enabled: faq.enabled,
        hitCount: faq.hitCount,
        createdBy: faq.createdBy ?? null,
        createdAt: faq.createdAt,
        updatedAt: faq.updatedAt,
      })
      .returning();
    return rows[0] ? mapPgKbFaq(rows[0]) : faq;
  }

  async getKbFaq(kbId: string, faqId: string): Promise<KbFaq | null> {
    const rows = await this.db
      .select()
      .from(kbFaqs)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .limit(1);
    return rows[0] ? mapPgKbFaq(rows[0]) : null;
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
      conditions.push(eq(kbFaqs.enabled, true));
    }
    const needle = params.q?.trim();
    if (needle) {
      const pattern = `%${escapePgLike(needle)}%`;
      conditions.push(
        sql`(${kbFaqs.question} ILIKE ${pattern} ESCAPE '\\' OR ${kbFaqs.similarQuestionsJson} ILIKE ${pattern} ESCAPE '\\' OR ${kbFaqs.answer} ILIKE ${pattern} ESCAPE '\\' OR ${kbFaqs.tagsJson} ILIKE ${pattern} ESCAPE '\\')`,
      );
    }
    const whereClause = and(...conditions);
    const totalRows = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(kbFaqs)
      .where(whereClause);
    const rows = await this.db
      .select()
      .from(kbFaqs)
      .where(whereClause)
      .orderBy(desc(kbFaqs.updatedAt), desc(kbFaqs.createdAt))
      .limit(pageSize)
      .offset(offset);
    return {
      items: rows.map(mapPgKbFaq),
      total: Number(totalRows[0]?.count ?? 0),
    };
  }

  async updateKbFaq(
    kbId: string,
    faqId: string,
    patch: Partial<KbFaq>,
  ): Promise<KbFaq | null> {
    const existingRows = await this.db
      .select()
      .from(kbFaqs)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .limit(1);
    if (!existingRows[0]) return null;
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
      updates.enabled = patch.enabled;
    }
    if (patch.hitCount !== undefined) {
      updates.hitCount = patch.hitCount;
    }
    if (patch.createdBy !== undefined) {
      updates.createdBy = patch.createdBy ?? null;
    }
    const updated = await this.db
      .update(kbFaqs)
      .set(updates)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .returning();
    return updated[0] ? mapPgKbFaq(updated[0]) : null;
  }

  async deleteKbFaq(kbId: string, faqId: string): Promise<boolean> {
    const rows = await this.db
      .delete(kbFaqs)
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)))
      .returning({ id: kbFaqs.id });
    return rows.length > 0;
  }

  async incrementKbFaqHit(kbId: string, faqId: string): Promise<void> {
    await this.db
      .update(kbFaqs)
      .set({ hitCount: sql`${kbFaqs.hitCount} + 1` })
      .where(and(eq(kbFaqs.kbId, kbId), eq(kbFaqs.id, faqId)));
  }

  async listEnabledKbFaqsForSearch(kbIds: readonly string[]): Promise<KbFaq[]> {
    if (kbIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(kbFaqs)
      .where(and(inArray(kbFaqs.kbId, [...kbIds]), eq(kbFaqs.enabled, true)))
      .orderBy(desc(kbFaqs.hitCount), desc(kbFaqs.updatedAt));
    return rows.map(mapPgKbFaq);
  }

  async recordUsageEvent(event: UsageEventRecord): Promise<void> {
    const inputTokens = Math.max(0, Math.trunc(event.inputTokens));
    const outputTokens = Math.max(0, Math.trunc(event.outputTokens));
    const totalTokens =
      event.totalTokens !== undefined
        ? Math.max(0, Math.trunc(event.totalTokens))
        : inputTokens + outputTokens;
    await this.db.insert(usageEvents).values({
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
    });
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
    const kindRows = await this.db
      .select({
        kind: usageEvents.kind,
        count: sql<number>`count(*)`,
        inputTokens: sql<number>`coalesce(sum(${usageEvents.inputTokens}), 0)`,
        outputTokens: sql<number>`coalesce(sum(${usageEvents.outputTokens}), 0)`,
        totalTokens: sql<number>`coalesce(sum(${usageEvents.totalTokens}), 0)`,
      })
      .from(usageEvents)
      .where(baseWhere)
      .groupBy(usageEvents.kind);

    const kbRows = await this.db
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
      );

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
      if (isPgUsageEventKind(row.kind)) {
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
    await this.db.delete(wikiSections).where(eq(wikiSections.kbId, kbId));
  }

  async getSectionsByRefs(
    refs: ReadonlyArray<{ kbId: string; page: string; section: string }>,
  ): Promise<IndexedSectionHit[]> {
    if (refs.length === 0) return [];
    const results: IndexedSectionHit[] = [];
    const BATCH_SIZE = 50;
    for (let i = 0; i < refs.length; i += BATCH_SIZE) {
      const batch = refs.slice(i, i + BATCH_SIZE);
      const clauses = batch.map((ref) =>
        and(
          eq(wikiSections.kbId, ref.kbId),
          eq(wikiSections.page, ref.page),
          eq(wikiSections.section, ref.section),
        ),
      );
      const rows = await this.db
        .select()
        .from(wikiSections)
        .where(or(...clauses));
      for (const row of rows) {
        results.push({
          kbId: row.kbId,
          workspaceId: row.workspaceId,
          page: row.page,
          section: row.section,
          ref: row.ref,
          title: row.title,
          heading: row.heading,
          description: row.description,
          excerpt: row.excerpt,
          prose: row.prose,
          sourcePaths: Array.isArray(row.sourcePaths) ? row.sourcePaths : [],
          score: 0,
        });
      }
    }
    return results;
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

const VALID_PG_API_KEY_SCOPE_SET = new Set<string>(API_KEY_SCOPES);

async function ensurePgUserForMember(
  tx: PgTx,
  member: WorkspaceMember,
): Promise<string> {
  const byId = await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, member.userId))
    .limit(1);
  if (byId[0]) return byId[0].id;

  const normalizedEmail = member.email.trim().toLowerCase();
  const byEmail = await tx
    .select({ id: users.id })
    .from(users)
    .where(sql`LOWER(${users.email}) = ${normalizedEmail}`)
    .limit(1);
  if (byEmail[0]) return byEmail[0].id;

  await tx.insert(users).values({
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
  });
  return member.userId;
}

function mapPgUser(row: typeof users.$inferSelect): StoredUserRecord {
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

function mapPgSession(row: typeof sessions.$inferSelect): StoredSessionRecord {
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

function mapPgInvitation(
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

function mapPgMember(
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
    ...(name ? { name } : {}),
    role: row.role as RbacRole,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgApiKey(row: typeof apiKeys.$inferSelect): StoredApiKeyRecord {
  const rawScopes = parseJsonValue<unknown>(row.scopesJson);
  const scopes = Array.isArray(rawScopes)
    ? rawScopes.filter(
        (item): item is ApiKeyScope =>
          typeof item === "string" && VALID_PG_API_KEY_SCOPE_SET.has(item),
      )
    : undefined;
  const rawAllowedKbIds = parseJsonValue<unknown>(row.allowedKbIdsJson);
  const allowedKbIds = Array.isArray(rawAllowedKbIds)
    ? rawAllowedKbIds.filter((item): item is string => typeof item === "string")
    : undefined;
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
    isGlobalDevKey: row.isGlobalDevKey,
  };
}

function mapPgKb(row: typeof knowledgeBases.$inferSelect): KnowledgeBase {
  const qaConfig = parseJsonValue<KbQaConfig>(row.qaConfigJson);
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
    ...(qaConfig ? { qaConfig } : {}),
    protectStablePages: row.protectStablePages,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgKbProposal(row: typeof kbProposals.$inferSelect): KbProposal {
  const status: KbProposalStatus =
    row.status === "approved" ||
    row.status === "rejected" ||
    row.status === "superseded"
      ? row.status
      : "open";
  const rawWarnings = parseJsonValue<unknown>(row.lintWarningsJson);
  const rawPreflight = parseJsonValue<KbProposalPreflightSummary>(
    row.preflightSummaryJson,
  );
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
    lintWarnings: Array.isArray(rawWarnings)
      ? (rawWarnings as OkfLintWarningDto[])
      : [],
    preflightSummary: rawPreflight ?? null,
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

function mapPgChatSession(row: typeof chatSessions.$inferSelect): ChatSession {
  const rawKbIds = parseJsonValue<unknown>(row.kbIdsJson);
  const kbIds = Array.isArray(rawKbIds)
    ? rawKbIds.filter((item): item is string => typeof item === "string")
    : [];
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    actorKeyId: row.actorKeyId,
    actorUserId: row.actorUserId,
    title: row.title,
    kbIds,
    activeProfile: (row.activeProfile === "code" ||
    row.activeProfile === "docs" ||
    row.activeProfile === "cross-kb"
      ? row.activeProfile
      : "cross-kb") as EffectiveQaProfile,
    pinned: row.pinned,
    shareToken: row.shareToken,
    shareExpiresAt: row.shareExpiresAt,
    messageCount: row.messageCount,
    lastMessageAt: row.lastMessageAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapPgChatMessage(row: typeof chatMessages.$inferSelect): ChatMessage {
  const rawParts = parseJsonValue<unknown>(row.partsJson);
  const parts = Array.isArray(rawParts)
    ? (rawParts as Array<Record<string, unknown>>)
    : [];
  const rawCitations = parseJsonValue<unknown>(row.citationsJson);
  const citations = Array.isArray(rawCitations)
    ? (rawCitations as KbCitation[])
    : [];
  return {
    id: row.id,
    sessionId: row.sessionId,
    parentMessageId: row.parentMessageId,
    role: row.role as ChatMessage["role"],
    parts,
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
    citations,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    latencyMs: row.latencyMs,
    ttftMs: row.ttftMs,
    aborted: row.aborted,
    traceId: row.traceId,
    createdAt: row.createdAt,
  };
}

function mapPgChatFeedback(
  row: typeof chatFeedback.$inferSelect,
): ChatFeedback {
  const rawTags = parseJsonValue<unknown>(row.tagsJson);
  const tags = Array.isArray(rawTags) ? (rawTags as ChatFeedbackTag[]) : [];
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    sessionId: row.sessionId,
    messageId: row.messageId,
    actorKeyId: row.actorKeyId,
    actorUserId: row.actorUserId,
    rating: row.rating as ChatFeedbackRating,
    tags,
    comment: row.comment,
    targetKbId: row.targetKbId,
    targetPage: row.targetPage,
    governanceStatus: row.governanceStatus as ChatGovernanceStatus,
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

function mapPgKbEmbedding(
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

function mapPgKbFaq(row: typeof kbFaqs.$inferSelect): KbFaq {
  const similar = parseJsonValue<unknown>(row.similarQuestionsJson);
  const tags = parseJsonValue<unknown>(row.tagsJson);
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
    enabled: Boolean(row.enabled),
    hitCount: row.hitCount,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function isPgUsageEventKind(value: string): value is UsageEventKind {
  return (USAGE_EVENT_KINDS as readonly string[]).includes(value);
}
