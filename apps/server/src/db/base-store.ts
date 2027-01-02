import type * as S from "@okf-kb/shared";
import { computePathBoost } from "../rag/indexer.js";
import { conflict, forbidden, notFound } from "../services/errors.js";
import * as M from "./mappers.js";
import type { DbRow, SqlExec, SqlParam } from "./mappers.js";
import type { MigrationResult } from "./migrator.js";
import type * as T from "./types.js";

type P<K extends keyof T.DatabaseStore> = Parameters<T.DatabaseStore[K]>;

const MEM_JOIN =
  "SELECT wm.*, u.email AS user_email, u.name AS user_name FROM workspace_members wm LEFT JOIN users u ON wm.user_id = u.id";
const REVIEW_COUNTS = `(SELECT COUNT(*) FROM kb_proposals p WHERE p.kb_id = kb.id AND p.status = 'open') AS proposals,
  (SELECT COUNT(*) FROM kb_requests r WHERE r.kb_id = kb.id AND r.answer IS NULL) AS requests,
  (SELECT COUNT(*) FROM chat_feedback f WHERE f.target_kb_id = kb.id AND f.rating = 'down' AND f.governance_status IN ('open', 'triaged')) AS feedback`;
const CHUNK_SQL =
  "SELECT sc.id AS chunk_id, sc.kb_id, kb.workspace_id, sc.source_id, ds.name AS source_name, ds.uri AS source_uri, sc.chunk_index, sc.content FROM source_chunks sc JOIN data_sources ds ON ds.id = sc.source_id JOIN knowledge_bases kb ON kb.id = sc.kb_id";
const ph = (n: number) => Array(n).fill("?").join(", ");
const js = (v: unknown) => JSON.stringify(v);
const jn = (v: unknown) => (v ? JSON.stringify(v) : null);

const C = {
  ws: "id slug name description createdAt updatedAt",
  user: "id email name avatarUrl systemRole status lastLoginAt createdAt updatedAt",
  sess: "id userId tokenHash clientType userAgent ipAddress expiresAt lastSeenAt revokedAt createdAt",
  inv: "id workspaceId email role invitedByUserId expiresAt acceptedAt revokedAt createdAt",
  mem: "id workspaceId userId email name role createdAt updatedAt",
  key: "id workspaceId name prefix role createdByUserId lastUsedAt expiresAt revokedAt createdAt",
  kb: "id workspaceId slug name description mode language storagePath gitBranch pageCount protectStablePages createdAt updatedAt",
  ds: "id kbId type name uri status contentHash lastSyncedAt error createdAt updatedAt",
  job: "id kbId workspaceId type status progress totalPages completedPages currentStep message error startedAt finishedAt createdAt updatedAt",
  audit:
    "id workspaceId actorKeyId actorUserId actorEmail authType actorRole action resourceType resourceId requestId traceId createdAt",
  run: "id kbId workspaceId mode language status summary createdAt updatedAt finishedAt",
  sync: "id workspaceId kbId name type sourceIdentityKey status syncMode syncSchedule autoCompile autoGenerateScenarios autoEvalSuiteId syncDeletions pendingResync pendingResyncSeq needsCompile needsReconcile encryptedConfig lastSyncAt lastSyncStatus errorMessage createdAt updatedAt",
  provOp:
    "id workspaceId kbId connectionId sourceIdentityKey connectorType status reusedKb reusedConnection syncRunId compileJobId evaluatedRevisionSha evalEvaluationRunId evalBenchmarkRunId generatedDomainCount generatedScenarioCount proposalCount errorMessage traceId createdAt updatedAt finishedAt",
  provOpUpd:
    "status syncRunId compileJobId evaluatedRevisionSha evalEvaluationRunId evalBenchmarkRunId generatedDomainCount generatedScenarioCount proposalCount errorMessage traceId updatedAt finishedAt",
  slog: "id connectionId kbId workspaceId status trigger syncMode itemsAdded itemsUpdated itemsDeleted itemsSkipped compileJobId driftIssueCount errorMessage traceId startedAt finishedAt",
  csess:
    "id workspaceId actorKeyId actorUserId title activeProfile pinned shareExpiresAt messageCount lastMessageAt createdAt updatedAt",
  cmsg: "id parentMessageId role plainText mode profileUsed inputTokens outputTokens latencyMs ttftMs aborted traceId createdAt",
  cfb: "id workspaceId sessionId messageId actorKeyId actorUserId rating comment targetKbId targetPage governanceStatus createdAt updatedAt",
  prop: "id kbId workspaceId path title summary status baseVersionHash proposedMarkdown diffText proposerUserId proposerEmail proposerKeyId proposerKind reviewerUserId reviewerEmail reviewNote appliedCommitSha candidateBranch candidateCommitSha candidateBaseSha rebasedFromSha reverifiedAt createdAt updatedAt reviewedAt",
  faq: "id kbId workspaceId question answer sourcePage enabled hitCount createdBy createdAt updatedAt",
} as const;

export abstract class BaseDatabaseStore implements T.DatabaseStore {
  protected abstract queryAll<R extends object = DbRow>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<R[]>;
  protected abstract queryOne<R extends object = DbRow>(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<R | null>;
  protected abstract execSql(
    sql: string,
    params?: readonly SqlParam[],
  ): Promise<void>;
  protected abstract inTx<R>(fn: (tx: SqlExec) => Promise<R>): Promise<R>;

  protected abstract pingQuery(): Promise<void>;
  protected abstract rawSearchSections(
    query: T.SectionSearchQuery,
    candidateLimit: number,
  ): Promise<T.IndexedSectionHit[]>;

  abstract init(...args: P<"init">): Promise<MigrationResult>;
  abstract close(): Promise<void>;
  abstract withAdvisoryLock<R>(key: string, fn: () => Promise<R>): Promise<R>;
  abstract tryWithAdvisoryLock<R>(
    key: string,
    fn: () => Promise<R>,
  ): Promise<{ acquired: true; value: R } | { acquired: false }>;
  abstract replaceSourceChunks(
    kbId: string,
    sourceId: string,
    chunks: readonly T.SourceChunkRecord[],
  ): Promise<void>;
  abstract persistSyncedDataSourceAtomic(
    kbId: string,
    source: S.DataSource,
    chunks: readonly T.SourceChunkRecord[],
    syncState?: { connectionId: string; markNeedsCompile?: boolean },
  ): Promise<void>;
  abstract claimNextPendingCompileJob(
    leaseSec?: number,
  ): Promise<T.ClaimedCompileJobRecord | null>;
  abstract replacePageSections(
    kbId: string,
    page: string,
    entries: readonly T.SectionIndexEntry[],
  ): Promise<void>;
  abstract replaceKbSectionsBatch(
    kbId: string,
    entries: readonly T.SectionIndexEntry[],
  ): Promise<void>;
  abstract deletePageSections(kbId: string, page: string): Promise<void>;
  abstract deleteKbSections(kbId: string): Promise<void>;
  abstract getSectionsByRefs(
    refs: ReadonlyArray<{ kbId: string; page: string; section: string }>,
  ): Promise<T.IndexedSectionHit[]>;
  abstract searchSourceChunks(
    query: T.SourceChunkSearchQuery,
  ): Promise<T.IndexedSourceChunkHit[]>;

  async ping(): Promise<T.DbPingResult> {
    const start = performance.now();
    try {
      await this.pingQuery();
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

  async searchSections(
    search: T.SectionSearchQuery,
  ): Promise<T.IndexedSectionHit[]> {
    const hits = await this.rawSearchSections(
      search,
      Math.max(search.limit * 5, 30),
    );
    return hits
      .map((h) => ({
        ...h,
        score: h.score * computePathBoost(h.sourcePaths, h.page, search.paths),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, search.limit);
  }

  protected ilike = (e: string) => `${e} ILIKE ? ESCAPE '\\'`;
  protected likePat = (q: string) => `%${M.escapeLike(q)}%`;
  private pushLike(
    conds: string[],
    params: SqlParam[],
    exprs: readonly string[],
    q?: string,
  ) {
    const t = q?.trim();
    if (!t) return;
    const pat = this.likePat(t);
    conds.push(`(${exprs.map(this.ilike).join(" OR ")})`);
    for (let i = 0; i < exprs.length; i += 1) params.push(pat);
  }

  private pickRow(
    obj: object,
    spec: string,
    extra?: Record<string, SqlParam>,
  ): Record<string, SqlParam> {
    const rec = obj as DbRow;
    const out: Record<string, SqlParam> = {};
    for (const k of spec.split(" ")) {
      out[M.toSnake(k)] = (rec[k] ?? null) as SqlParam;
    }
    return extra ? { ...out, ...extra } : out;
  }

  private async cnt(t: string, w = "", p: readonly SqlParam[] = []) {
    const r = await this.queryOne<{ count: number | string }>(
      `SELECT count(*) AS count FROM ${t}${w ? ` WHERE ${w}` : ""}`,
      p,
    );
    return Number(r?.count ?? 0);
  }
  private async all<R>(
    sql: string,
    p: readonly SqlParam[],
    f: (r: DbRow) => R,
  ) {
    return (await this.queryAll(sql, p)).map(f);
  }
  private async one<R>(
    sql: string,
    p: readonly SqlParam[],
    f: (r: DbRow) => R,
  ) {
    const r = await this.queryOne(sql, p);
    return r ? f(r) : null;
  }
  private by<R>(
    t: string,
    w: string,
    p: readonly SqlParam[],
    f: (r: DbRow) => R,
  ) {
    return this.one(`SELECT * FROM ${t} WHERE ${w} LIMIT 1`, p, f);
  }
  private listBy<R>(
    t: string,
    tail: string,
    p: readonly SqlParam[],
    f: (r: DbRow) => R,
  ) {
    return this.all(`SELECT * FROM ${t} ${tail}`, p, f);
  }
  private async del(t: string, w: string, p: readonly SqlParam[]) {
    return (
      (await this.queryAll(`DELETE FROM ${t} WHERE ${w} RETURNING id`, p))
        .length > 0
    );
  }
  private async retBool(sql: string, p: readonly SqlParam[]) {
    return (await this.queryAll(sql, p)).length > 0;
  }

  private ins(
    t: string,
    row: Record<string, SqlParam>,
    opts?: {
      jb?: readonly string[];
      conflict?: string;
      noUp?: readonly string[];
      tx?: SqlExec;
    },
  ) {
    const cols = Object.keys(row);
    const jbs = new Set(opts?.jb ?? []);
    let sql = `INSERT INTO ${t} (${cols.join(", ")}) VALUES (${cols.map((c) => (jbs.has(c) ? "?::text::jsonb" : "?")).join(", ")})`;
    if (opts?.conflict) {
      const skip = new Set([
        ...opts.conflict.split(",").map((c) => c.trim()),
        ...(opts.noUp ?? ["created_at"]),
      ]);
      const sets = cols
        .filter((c) => !skip.has(c))
        .map((c) => `${c} = excluded.${c}`);
      sql += ` ON CONFLICT (${opts.conflict}) DO UPDATE SET ${sets.join(", ")}`;
    }
    const p = cols.map((c) => row[c]!);
    return opts?.tx ? opts.tx.run(sql, p) : this.execSql(sql, p);
  }

  private upd(
    t: string,
    patch: Record<string, SqlParam | undefined>,
    w: string,
    wp: readonly SqlParam[],
    opts?: { jb?: readonly string[]; tx?: SqlExec },
  ) {
    const jbs = new Set(opts?.jb ?? []);
    const es = Object.entries(patch).filter(
      (e): e is [string, SqlParam] => e[1] !== undefined,
    );
    const sql = `UPDATE ${t} SET ${es.map(([c]) => `${c} = ${jbs.has(c) ? "?::text::jsonb" : "?"}`).join(", ")} WHERE ${w}`;
    const p = [...es.map(([, v]) => v), ...wp];
    return opts?.tx ? opts.tx.run(sql, p) : this.execSql(sql, p);
  }

  private updRet(
    t: string,
    patch: Record<string, SqlParam | undefined>,
    w: string,
    wp: readonly SqlParam[],
    opts?: { jb?: readonly string[]; tx?: SqlExec },
  ) {
    const jbs = new Set(opts?.jb ?? []);
    const es = Object.entries(patch).filter(
      (e): e is [string, SqlParam] => e[1] !== undefined,
    );
    const sql = `UPDATE ${t} SET ${es.map(([c]) => `${c} = ${jbs.has(c) ? "?::text::jsonb" : "?"}`).join(", ")} WHERE ${w} RETURNING *`;
    const p = [...es.map(([, v]) => v), ...wp];
    return opts?.tx ? opts.tx.one(sql, p) : this.queryOne(sql, p);
  }

  private async page<R>(
    t: string,
    w: string,
    p: readonly SqlParam[],
    ord: string,
    lim: number,
    off: number,
    f: (r: DbRow) => R,
  ) {
    const [total, rows] = await Promise.all([
      this.cnt(t, w, p),
      this.queryAll(
        `SELECT * FROM ${t}${w ? ` WHERE ${w}` : ""} ORDER BY ${ord} LIMIT ? OFFSET ?`,
        [...p, lim, off],
      ),
    ]);
    return { items: rows.map(f), total };
  }

  private async assertNotLastOwner(tx: SqlExec, wsId: string, msg: string) {
    const c = await tx.one<{ count: number | string }>(
      "SELECT count(*) AS count FROM workspace_members WHERE workspace_id = ? AND role = 'owner'",
      [wsId],
    );
    if (Number(c?.count ?? 0) <= 1) throw conflict(msg);
  }

  private async ensureUser(tx: SqlExec, m: S.WorkspaceMember) {
    const byId = await tx.one<{ id: string }>(
      "SELECT id FROM users WHERE id = ? LIMIT 1",
      [m.userId],
    );
    if (byId) return byId.id;
    const email = m.email.trim().toLowerCase();
    const byEmail = await tx.one<{ id: string }>(
      "SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1",
      [email],
    );
    if (byEmail) return byEmail.id;
    await this.ins(
      "users",
      {
        id: m.userId,
        email,
        name: m.name?.trim() || email,
        avatar_url: null,
        password_hash: null,
        system_role:
          m.userId === "user-default-owner" ? "platform_admin" : "user",
        status: "active",
        last_login_at: null,
        created_at: m.createdAt,
        updated_at: m.updatedAt,
      },
      { tx },
    );
    return m.userId;
  }

  private csRow = (s: S.ChatSession, shareTokenHash: string | null = null) =>
    this.pickRow(s, C.csess, {
      kb_ids_json: js(s.kbIds),
      share_token_hash: shareTokenHash,
    });
  private cmRow = (m: S.ChatMessage, sid: string) =>
    this.pickRow(m, C.cmsg, {
      session_id: sid,
      parts_json: js(m.parts),
      citations_json: js(m.citations),
    });

  listWorkspaces() {
    return this.listBy(
      "workspaces",
      "ORDER BY created_at ASC, id ASC",
      [],
      M.mapWorkspace,
    );
  }
  getWorkspace(id: string) {
    return this.by("workspaces", "id = ?", [id], M.mapWorkspace);
  }
  getWorkspaceBySlug(slug: string) {
    return this.by("workspaces", "slug = ?", [slug], M.mapWorkspace);
  }
  async createWorkspace(w: S.Workspace) {
    await this.ins("workspaces", this.pickRow(w, C.ws));
    return w;
  }
  async updateWorkspace(id: string, patch: P<"updateWorkspace">[1]) {
    const cur = await this.getWorkspace(id);
    if (!cur) return null;
    const next: S.Workspace = {
      ...cur,
      ...M.pickDefined(patch),
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    await this.upd(
      "workspaces",
      {
        name: next.name,
        description: next.description ?? null,
        updated_at: next.updatedAt,
      },
      "id = ?",
      [id],
    );
    return next;
  }
  deleteWorkspace(id: string) {
    return this.del("workspaces", "id = ?", [id]);
  }
  createWorkspaceWithOwner(w: S.Workspace, owner: S.WorkspaceMember) {
    const email = owner.email.trim().toLowerCase();
    return this.inTx(async (tx) => {
      await this.ins("workspaces", this.pickRow(w, C.ws), { tx });
      const userId = await this.ensureUser(tx, { ...owner, email });
      const member: S.WorkspaceMember = { ...owner, userId, email };
      await this.ins("workspace_members", this.pickRow(member, C.mem), { tx });
      return { workspace: w, member };
    });
  }

  getUserById(id: string) {
    return this.by("users", "id = ?", [id], M.mapUser);
  }
  getUserByEmail(email: string) {
    return this.by(
      "users",
      "LOWER(email) = ?",
      [email.trim().toLowerCase()],
      M.mapUser,
    );
  }
  listUsers(o?: T.SqlPaginationOptions) {
    const q = o?.q?.trim();
    const col =
      o?.sortBy === "email"
        ? "email"
        : o?.sortBy === "name"
          ? "name"
          : "created_at";
    const dir = o?.sortOrder === "asc" ? "ASC" : "DESC";
    return this.page(
      "users",
      q ? `(${this.ilike("email")} OR ${this.ilike("name")})` : "",
      q ? [this.likePat(q), this.likePat(q)] : [],
      `${col} ${dir}, id ${dir}`,
      M.clampLimit(o?.limit),
      M.clampOffset(o?.offset),
      (r) => M.mapUser(r).user,
    );
  }
  countPasswordUsers() {
    return this.cnt("users", "status = 'active' AND password_hash IS NOT NULL");
  }
  countActivePlatformAdmins(withPwd = false) {
    return this.cnt(
      "users",
      `status = 'active' AND system_role = 'platform_admin'${withPwd ? " AND password_hash IS NOT NULL" : ""}`,
    );
  }
  async createUser(u: S.User, passwordHash: string | null) {
    const norm: S.User = { ...u, email: u.email.trim().toLowerCase() };
    await this.ins(
      "users",
      this.pickRow(norm, C.user, { password_hash: passwordHash }),
    );
    return { user: norm, passwordHash };
  }
  async updateUser(id: string, p: P<"updateUser">[1]) {
    if (!(await this.getUserById(id))) return null;
    await this.upd(
      "users",
      {
        updated_at: p.updatedAt,
        name: p.name,
        avatar_url: p.avatarUrl,
        password_hash: p.passwordHash,
        system_role: p.systemRole,
        status: p.status,
        last_login_at: p.lastLoginAt,
      },
      "id = ?",
      [id],
    );
    return this.getUserById(id);
  }
  updateUserAdminSafe(id: string, p: P<"updateUserAdminSafe">[1]) {
    return this.inTx(async (tx) => {
      await tx.run("SELECT pg_advisory_xact_lock(7061503)");
      const row = await tx.one(
        "SELECT * FROM users WHERE id = ? LIMIT 1 FOR NO KEY UPDATE",
        [id],
      );
      if (!row) return null;
      const nextStatus = p.status ?? (String(row.status) as S.UserStatus);
      const nextRole =
        p.systemRole ?? (String(row.system_role) as S.SystemRole);
      if (
        row.status === "active" &&
        row.system_role === "platform_admin" &&
        (nextStatus !== "active" || nextRole !== "platform_admin")
      ) {
        const c = await tx.one<{ count: number | string }>(
          "SELECT count(*) AS count FROM users WHERE status = 'active' AND system_role = 'platform_admin'",
        );
        if (Number(c?.count ?? 0) <= 1) {
          throw conflict(
            "Cannot disable or demote the last active platform administrator.",
          );
        }
      }
      if (nextStatus === "disabled" && row.status !== "disabled") {
        const owned = await tx.all<{ workspace_id: string }>(
          "SELECT workspace_id FROM workspace_members WHERE user_id = ? AND role = 'owner' ORDER BY workspace_id ASC",
          [id],
        );
        if (owned.length > 0) {
          const wsIds = [...new Set(owned.map((m) => m.workspace_id))].sort();
          await tx.all(
            `SELECT id FROM workspaces WHERE id IN (${ph(wsIds.length)}) ORDER BY id ASC FOR NO KEY UPDATE`,
            wsIds,
          );
          const ownerCounts = await tx.all<{
            workspace_id: string;
            cnt: number | string;
          }>(
            `SELECT workspace_id, count(*) AS cnt FROM workspace_members WHERE workspace_id IN (${ph(wsIds.length)}) AND role = 'owner' GROUP BY workspace_id`,
            wsIds,
          );
          const countByWs = new Map(
            ownerCounts.map((r) => [r.workspace_id, Number(r.cnt ?? 0)]),
          );
          for (const wsId of wsIds) {
            if ((countByWs.get(wsId) ?? 0) <= 1) {
              throw conflict(
                `Cannot disable user because they are the sole owner of workspace "${wsId}".`,
              );
            }
          }
        }
      }
      const u = await tx.one(
        "UPDATE users SET status = ?, system_role = ?, updated_at = ? WHERE id = ? RETURNING *",
        [nextStatus, nextRole, p.updatedAt, id],
      );
      return u ? M.mapUser(u).user : null;
    });
  }
  completeFirstRunSetup(i: T.SetupBootstrapInput) {
    const email = i.user.email.trim().toLowerCase();
    return this.inTx(async (tx) => {
      await tx.run("SELECT pg_advisory_xact_lock(7061501)");
      const c = await tx.one<{ count: number | string }>(
        "SELECT count(*) AS count FROM users WHERE status = 'active' AND password_hash IS NOT NULL",
      );
      if (Number(c?.count ?? 0) > 0)
        throw forbidden("Initial setup has already been completed.");
      const user: S.User = { ...i.user, email };
      await this.ins(
        "users",
        this.pickRow(user, C.user, { password_hash: i.passwordHash }),
        { tx },
      );
      const exWs = await tx.one(
        "SELECT * FROM workspaces WHERE id = ? LIMIT 1",
        [i.workspace.id],
      );
      let workspace: S.Workspace;
      if (exWs) {
        await this.upd(
          "workspaces",
          { name: i.workspace.name, updated_at: i.workspace.updatedAt },
          "id = ?",
          [i.workspace.id],
          { tx },
        );
        workspace = {
          ...M.mapWorkspace(exWs),
          name: i.workspace.name,
          updatedAt: i.workspace.updatedAt,
        };
      } else {
        await this.ins("workspaces", this.pickRow(i.workspace, C.ws), { tx });
        workspace = i.workspace;
      }
      const member: S.WorkspaceMember = {
        ...i.member,
        workspaceId: workspace.id,
        userId: user.id,
        email,
      };
      await this.ins("workspace_members", this.pickRow(member, C.mem), { tx });
      if (
        i.replacePlaceholderUserId &&
        i.replacePlaceholderUserId !== user.id
      ) {
        await tx.run(
          "DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?",
          [workspace.id, i.replacePlaceholderUserId],
        );
      }
      return { user, workspace, member };
    });
  }
  registerUserWithWorkspace(i: P<"registerUserWithWorkspace">[0]) {
    const email = i.user.email.trim().toLowerCase();
    return this.inTx(async (tx) => {
      const user: S.User = { ...i.user, email };
      await this.ins(
        "users",
        this.pickRow(user, C.user, { password_hash: i.passwordHash }),
        { tx },
      );
      await this.ins("workspaces", this.pickRow(i.workspace, C.ws), { tx });
      const member: S.WorkspaceMember = {
        ...i.member,
        workspaceId: i.workspace.id,
        userId: user.id,
        email,
      };
      await this.ins("workspace_members", this.pickRow(member, C.mem), { tx });
      return { user, workspace: i.workspace, member };
    });
  }

  async createSession(s: T.StoredSessionRecord) {
    await this.ins("sessions", this.pickRow(s, C.sess));
    return s;
  }
  getSessionById(id: string) {
    return this.by("sessions", "id = ?", [id], M.mapSession);
  }
  async getSessionByTokenHash(tokenHash: string) {
    const r = await this.queryOne(
      "SELECT s.*, u.id AS u_id, u.email AS u_email, u.name AS u_name, u.avatar_url AS u_avatar_url, u.password_hash AS u_password_hash, u.system_role AS u_system_role, u.status AS u_status, u.last_login_at AS u_last_login_at, u.created_at AS u_created_at, u.updated_at AS u_updated_at FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token_hash = ? LIMIT 1",
      [tokenHash],
    );
    return r
      ? { session: M.mapSession(r), user: M.mapUser(M.unprefix(r, "u_")).user }
      : null;
  }
  listUserSessions(userId: string) {
    return this.listBy(
      "sessions",
      "WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC, id DESC LIMIT 200",
      [userId, new Date().toISOString()],
      M.mapSession,
    );
  }
  touchSession(id: string, p: { lastSeenAt: string; expiresAt?: string }) {
    return this.upd(
      "sessions",
      { last_seen_at: p.lastSeenAt, expires_at: p.expiresAt },
      "id = ?",
      [id],
    );
  }
  revokeSession(id: string, revokedAt: string, userId?: string) {
    return this.retBool(
      `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL${userId !== undefined ? " AND user_id = ?" : ""} RETURNING id`,
      userId !== undefined ? [revokedAt, id, userId] : [revokedAt, id],
    );
  }
  async revokeAllUserSessions(
    userId: string,
    revokedAt: string,
    exceptId?: string,
  ) {
    return (
      await this.queryAll(
        `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL${exceptId !== undefined ? " AND id <> ?" : ""} RETURNING id`,
        exceptId !== undefined
          ? [revokedAt, userId, exceptId]
          : [revokedAt, userId],
      )
    ).length;
  }
  async pruneExpiredSessions(nowIso: string) {
    let total = 0;
    while (true) {
      const batch = await this.queryAll<{ id: string }>(
        "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions WHERE expires_at <= ? LIMIT 1000) RETURNING id",
        [nowIso],
      );
      total += batch.length;
      if (batch.length < 1000) break;
    }
    return total;
  }

  async createWorkspaceInvitation(rec: T.StoredWorkspaceInvitationRecord) {
    const inv: S.WorkspaceInvitation = {
      ...rec.invitation,
      email: rec.invitation.email.trim().toLowerCase(),
    };
    await this.ins(
      "workspace_invitations",
      this.pickRow(inv, C.inv, { token_hash: rec.tokenHash }),
    );
    return inv;
  }
  listWorkspaceInvitations(wsId: string, includeClosed = false) {
    return this.listBy(
      "workspace_invitations",
      `WHERE workspace_id = ?${includeClosed ? "" : " AND accepted_at IS NULL AND revoked_at IS NULL"} ORDER BY created_at DESC, id DESC`,
      [wsId],
      (r) => M.mapInvitation(r).invitation,
    );
  }
  getWorkspaceInvitationById(wsId: string, inviteId: string) {
    return this.by(
      "workspace_invitations",
      "workspace_id = ? AND id = ?",
      [wsId, inviteId],
      (r) => M.mapInvitation(r).invitation,
    );
  }
  getWorkspaceInvitationByTokenHash(tokenHash: string) {
    return this.by(
      "workspace_invitations",
      "token_hash = ?",
      [tokenHash],
      M.mapInvitation,
    );
  }
  revokeWorkspaceInvitation(wsId: string, inviteId: string, revokedAt: string) {
    return this.retBool(
      "UPDATE workspace_invitations SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL AND accepted_at IS NULL RETURNING id",
      [revokedAt, wsId, inviteId],
    );
  }
  acceptWorkspaceInvitation(i: T.AcceptInvitationTransactionInput) {
    const email = i.user.email.trim().toLowerCase();
    return this.inTx(async (tx) => {
      const inv = await tx.one(
        "UPDATE workspace_invitations SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? RETURNING *",
        [i.acceptedAt, i.invitationId, i.acceptedAt],
      );
      if (!inv) {
        throw conflict("Invitation is expired, revoked, or already accepted.");
      }
      const user: S.User = { ...i.user, email };
      if (i.isNewUser) {
        await this.ins(
          "users",
          this.pickRow(user, C.user, { password_hash: i.passwordHash ?? null }),
          { tx },
        );
      } else if (i.activateExistingUser) {
        await this.upd(
          "users",
          {
            name: user.name,
            password_hash: i.passwordHash,
            status: "active",
            updated_at: i.acceptedAt,
          },
          "id = ?",
          [user.id],
          { tx },
        );
      }
      const wsId = String(inv.workspace_id);
      const exMem = await tx.one(
        "SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ? LIMIT 1",
        [wsId, user.id],
      );
      const member: S.WorkspaceMember = exMem
        ? M.mapWorkspaceMember(exMem)
        : {
            ...i.member,
            workspaceId: wsId,
            userId: user.id,
            email,
            name: user.name,
            role: String(inv.role) as S.RbacRole,
          };
      if (!exMem)
        await this.ins("workspace_members", this.pickRow(member, C.mem), {
          tx,
        });
      const fresh = await tx.one("SELECT * FROM users WHERE id = ? LIMIT 1", [
        user.id,
      ]);
      return { user: fresh ? M.mapUser(fresh).user : user, member };
    });
  }

  listWorkspaceMembers(wsId: string) {
    return this.all(
      `${MEM_JOIN} WHERE wm.workspace_id = ? ORDER BY wm.created_at ASC, wm.id ASC`,
      [wsId],
      M.mapWorkspaceMember,
    );
  }
  getWorkspaceMember(wsId: string, id: string) {
    return this.one(
      `${MEM_JOIN} WHERE wm.workspace_id = ? AND wm.id = ? LIMIT 1`,
      [wsId, id],
      M.mapWorkspaceMember,
    );
  }
  getWorkspaceMemberByUserId(wsId: string, uid: string) {
    return this.one(
      `${MEM_JOIN} WHERE wm.workspace_id = ? AND wm.user_id = ? LIMIT 1`,
      [wsId, uid],
      M.mapWorkspaceMember,
    );
  }
  async listUserWorkspaces(userId: string) {
    const rows = await this.queryAll(
      "SELECT wm.*, u.email AS user_email, u.name AS user_name, w.id AS w_id, w.slug AS w_slug, w.name AS w_name, w.description AS w_description, w.created_at AS w_created_at, w.updated_at AS w_updated_at FROM workspace_members wm JOIN workspaces w ON wm.workspace_id = w.id LEFT JOIN users u ON wm.user_id = u.id WHERE wm.user_id = ? ORDER BY w.created_at ASC",
      [userId],
    );
    return rows.map((r) => ({
      workspace: M.mapWorkspace(M.unprefix(r, "w_")),
      member: M.mapWorkspaceMember(r),
    }));
  }
  countWorkspaceOwners(wsId: string) {
    return this.cnt(
      "workspace_members",
      "workspace_id = ? AND role = 'owner'",
      [wsId],
    );
  }
  createWorkspaceMember(m: S.WorkspaceMember) {
    const email = m.email.trim().toLowerCase();
    return this.inTx(async (tx) => {
      const userId = await this.ensureUser(tx, { ...m, email });
      const resolved: S.WorkspaceMember = { ...m, userId, email };
      await this.ins("workspace_members", this.pickRow(resolved, C.mem), {
        tx,
      });
      return resolved;
    });
  }
  async updateWorkspaceMemberRole(
    wsId: string,
    id: string,
    role: S.RbacRole,
    updatedAt: string,
  ) {
    const cur = await this.getWorkspaceMember(wsId, id);
    if (!cur) return null;
    await this.upd(
      "workspace_members",
      { role, updated_at: updatedAt },
      "workspace_id = ? AND id = ?",
      [wsId, id],
    );
    return { ...cur, role, updatedAt };
  }
  updateWorkspaceMemberRoleSafe(
    wsId: string,
    id: string,
    role: S.RbacRole,
    updatedAt: string,
  ) {
    return this.inTx(async (tx) => {
      await tx.one("SELECT id FROM workspaces WHERE id = ? FOR NO KEY UPDATE", [
        wsId,
      ]);
      const cur = await tx.one(
        "SELECT * FROM workspace_members WHERE workspace_id = ? AND id = ? LIMIT 1 FOR UPDATE",
        [wsId, id],
      );
      if (!cur) return null;
      if (cur.role === "owner" && role !== "owner") {
        await this.assertNotLastOwner(
          tx,
          wsId,
          "Cannot demote the last owner of a workspace.",
        );
      }
      await this.upd(
        "workspace_members",
        { role, updated_at: updatedAt },
        "workspace_id = ? AND id = ?",
        [wsId, id],
        { tx },
      );
      const u = await tx.one<{ email: string; name: string }>(
        "SELECT email, name FROM users WHERE id = ? LIMIT 1",
        [String(cur.user_id)],
      );
      return M.mapWorkspaceMember({
        ...cur,
        role,
        updated_at: updatedAt,
        user_email: u?.email ?? null,
        user_name: u?.name ?? null,
      });
    });
  }
  deleteWorkspaceMember(wsId: string, id: string) {
    return this.del("workspace_members", "workspace_id = ? AND id = ?", [
      wsId,
      id,
    ]);
  }
  deleteWorkspaceMemberSafe(wsId: string, id: string) {
    return this.inTx(async (tx) => {
      await tx.one("SELECT id FROM workspaces WHERE id = ? FOR NO KEY UPDATE", [
        wsId,
      ]);
      const cur = await tx.one(
        "SELECT * FROM workspace_members WHERE workspace_id = ? AND id = ? LIMIT 1 FOR UPDATE",
        [wsId, id],
      );
      if (!cur) return false;
      if (cur.role === "owner")
        await this.assertNotLastOwner(
          tx,
          wsId,
          "Cannot remove the last owner of a workspace.",
        );
      return (
        (
          await tx.all(
            "DELETE FROM workspace_members WHERE workspace_id = ? AND id = ? RETURNING id",
            [wsId, id],
          )
        ).length > 0
      );
    });
  }
  transferWorkspaceOwnership(
    wsId: string,
    fromId: string,
    targetId: string,
    demoteSelfTo: "admin" | "editor",
    updatedAt: string,
  ) {
    return this.inTx(async (tx) => {
      await tx.one("SELECT id FROM workspaces WHERE id = ? FOR NO KEY UPDATE", [
        wsId,
      ]);
      const pair = await tx.all(
        "SELECT * FROM workspace_members WHERE workspace_id = ? AND id IN (?, ?) ORDER BY id ASC FOR UPDATE",
        [wsId, fromId, targetId],
      );
      const from = pair.find((r) => r.id === fromId);
      if (!from) throw notFound(`Member "${fromId}" not found.`);
      if (from.role !== "owner")
        throw forbidden("Only an existing owner can transfer ownership.");
      const target = pair.find((r) => r.id === targetId);
      if (!target) throw notFound(`Member "${targetId}" not found.`);
      if (from.id === target.id)
        throw conflict("Target member is already the current owner.");
      await this.upd(
        "workspace_members",
        { role: "owner", updated_at: updatedAt },
        "workspace_id = ? AND id = ?",
        [wsId, targetId],
        { tx },
      );
      await this.upd(
        "workspace_members",
        { role: demoteSelfTo, updated_at: updatedAt },
        "workspace_id = ? AND id = ?",
        [wsId, fromId],
        { tx },
      );
      return (
        await tx.all(
          `${MEM_JOIN} WHERE wm.workspace_id = ? ORDER BY wm.created_at ASC, wm.id ASC`,
          [wsId],
        )
      ).map(M.mapWorkspaceMember);
    });
  }

  listApiKeys(wsId: string) {
    return this.listBy(
      "api_keys",
      "WHERE workspace_id = ? AND revoked_at IS NULL ORDER BY created_at DESC, id DESC",
      [wsId],
      (r) => M.mapApiKey(r).apiKey,
    );
  }
  getApiKeyByHash(keyHash: string) {
    return this.by("api_keys", "key_hash = ?", [keyHash], M.mapApiKey);
  }
  async createApiKey({
    apiKey: k,
    keyHash,
    isGlobalDevKey,
  }: T.StoredApiKeyRecord) {
    await this.ins(
      "api_keys",
      this.pickRow(k, C.key, {
        key_hash: keyHash,
        scopes_json: jn(k.scopes),
        allowed_kb_ids_json: jn(k.allowedKbIds),
        is_global_dev_key: isGlobalDevKey,
      }),
      { jb: ["scopes_json", "allowed_kb_ids_json"] },
    );
    return k;
  }
  touchApiKeyLastUsed(id: string, ts: string) {
    return this.upd("api_keys", { last_used_at: ts }, "id = ?", [id]);
  }
  revokeApiKey(wsId: string, keyId: string, revokedAt: string) {
    return this.retBool(
      "UPDATE api_keys SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL RETURNING id",
      [revokedAt, wsId, keyId],
    );
  }

  listKnowledgeBases(wsId?: string) {
    return this.listBy(
      "knowledge_bases",
      `${wsId ? "WHERE workspace_id = ? " : ""}ORDER BY created_at DESC, id DESC`,
      wsId ? [wsId] : [],
      M.mapKnowledgeBase,
    );
  }
  getKnowledgeBase(kbId: string) {
    return this.by("knowledge_bases", "id = ?", [kbId], M.mapKnowledgeBase);
  }
  private kbRow(kb: S.KnowledgeBase) {
    return this.pickRow(kb, C.kb, {
      git_branch: kb.gitBranch ?? "main",
      page_count: kb.pageCount ?? 0,
      qa_config_json: jn(kb.qaConfig),
      protect_stable_pages: Boolean(kb.protectStablePages),
    });
  }
  private normalizeSyncConn(r: T.StoredSyncConnection): T.StoredSyncConnection {
    return {
      ...r,
      sourceIdentityKey: r.sourceIdentityKey ?? null,
      autoGenerateScenarios: Boolean(r.autoGenerateScenarios),
      autoEvalSuiteId: r.autoEvalSuiteId ?? null,
      pendingResync: Boolean(r.pendingResync),
      pendingResyncSeq: Math.max(0, Math.trunc(r.pendingResyncSeq ?? 0)),
      needsCompile: Boolean(r.needsCompile),
      needsReconcile: Boolean(r.needsReconcile),
    };
  }
  private syncConnRow(r: T.StoredSyncConnection) {
    return this.pickRow(r, C.sync, {
      pending_resync: false,
      pending_resync_seq: 0,
      needs_compile: false,
      needs_reconcile: false,
      last_sync_cursor_json: jn(r.lastSyncCursor),
      last_sync_summary_json: jn(r.lastSyncSummary),
    });
  }
  async createKnowledgeBase(kb: S.KnowledgeBase) {
    await this.ins("knowledge_bases", this.kbRow(kb), {
      jb: ["qa_config_json"],
    });
    return kb;
  }
  createKbAndSyncConnectionAtomic(
    kb: S.KnowledgeBase,
    conn: T.StoredSyncConnection,
  ) {
    const normalized = this.normalizeSyncConn(conn);
    return this.inTx(async (tx) => {
      await this.ins("knowledge_bases", this.kbRow(kb), {
        jb: ["qa_config_json"],
        tx,
      });
      await this.ins(
        "external_sync_connections",
        this.syncConnRow(normalized),
        {
          jb: ["last_sync_cursor_json", "last_sync_summary_json"],
          tx,
        },
      );
    });
  }
  async updateKnowledgeBase(kbId: string, patch: P<"updateKnowledgeBase">[1]) {
    const cols: Record<string, SqlParam | undefined> = {
      updated_at: patch.updatedAt ?? new Date().toISOString(),
    };
    if (patch.name !== undefined) cols.name = patch.name;
    if (patch.description !== undefined) cols.description = patch.description;
    if (patch.mode !== undefined) cols.mode = patch.mode;
    if (patch.language !== undefined) cols.language = patch.language;
    if (patch.pageCount !== undefined) cols.page_count = patch.pageCount;
    if (patch.qaConfig !== undefined) cols.qa_config_json = jn(patch.qaConfig);
    if (patch.protectStablePages !== undefined)
      cols.protect_stable_pages = Boolean(patch.protectStablePages);
    await this.upd("knowledge_bases", cols, "id = ?", [kbId], {
      jb: ["qa_config_json"],
    });
    return this.getKnowledgeBase(kbId);
  }
  deleteKnowledgeBase(kbId: string) {
    return this.del("knowledge_bases", "id = ?", [kbId]);
  }

  listDataSources(kbId: string) {
    return this.listBy(
      "data_sources",
      "WHERE kb_id = ? ORDER BY created_at DESC",
      [kbId],
      M.mapDataSource,
    );
  }
  listDataSourcesPaginated(kbId: string, o: T.SqlPaginationOptions) {
    const q = o.q?.trim();
    const col =
      o.sortBy === "updatedAt"
        ? "updated_at"
        : o.sortBy === "name"
          ? "name"
          : o.sortBy === "type"
            ? "type"
            : "created_at";
    return this.page(
      "data_sources",
      q
        ? `kb_id = ? AND ${this.ilike("(name || ' ' || type || ' ' || coalesce(uri, '') || ' ' || status)")}`
        : "kb_id = ?",
      q ? [kbId, this.likePat(q)] : [kbId],
      `${col} ${o.sortOrder === "asc" ? "ASC" : "DESC"}, id DESC`,
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapDataSource,
    );
  }
  async getKbSourcesDigest(kbId: string) {
    return M.computeSourcesDigest(
      await this.queryAll(
        "SELECT id, content_hash, updated_at FROM data_sources WHERE kb_id = ? ORDER BY id ASC",
        [kbId],
      ),
    );
  }
  async getKbSourcesDigests(kbIds: readonly string[]) {
    const out = new Map<string, string>();
    const unique = [...new Set(kbIds)];
    if (unique.length === 0) return out;
    const rows = await this.queryAll(
      `SELECT kb_id, id, content_hash, updated_at FROM data_sources WHERE kb_id IN (${ph(unique.length)}) ORDER BY kb_id ASC, id ASC`,
      unique,
    );
    const byKb = new Map<string, DbRow[]>();
    for (const r of rows) {
      const kbId = String(r.kb_id);
      const list = byKb.get(kbId) ?? [];
      list.push(r);
      byKb.set(kbId, list);
    }
    for (const kbId of unique) {
      out.set(kbId, M.computeSourcesDigest(byKb.get(kbId) ?? []));
    }
    return out;
  }
  async listDataSourcesByKbs(kbIds: readonly string[]) {
    const out = new Map<string, S.DataSource[]>();
    const unique = [...new Set(kbIds)];
    if (unique.length === 0) return out;
    for (const kbId of unique) out.set(kbId, []);
    const rows = await this.queryAll(
      `SELECT * FROM data_sources WHERE kb_id IN (${ph(unique.length)}) ORDER BY kb_id ASC, created_at DESC, id DESC`,
      unique,
    );
    for (const r of rows) {
      const mapped = M.mapDataSource(r);
      out.get(mapped.kbId)?.push(mapped);
    }
    return out;
  }
  getDataSource(kbId: string, id: string) {
    return this.by(
      "data_sources",
      "kb_id = ? AND id = ?",
      [kbId, id],
      M.mapDataSource,
    );
  }
  findDataSourceByContentHash(kbId: string, hash: string) {
    return this.by(
      "data_sources",
      "kb_id = ? AND content_hash = ? AND status = 'ready'",
      [kbId, hash],
      M.mapDataSource,
    );
  }
  findDataSourceByExternalUri(
    kbId: string,
    uri: string,
    externalConnectionId?: string,
  ) {
    return this.by(
      "data_sources",
      externalConnectionId !== undefined
        ? "kb_id = ? AND external_uri = ? AND external_connection_id = ? AND config_json->>'externalConnectionId' = ?"
        : "kb_id = ? AND external_uri = ? AND config_json->>'externalConnectionId' IS NOT NULL",
      externalConnectionId !== undefined
        ? [kbId, uri, externalConnectionId, externalConnectionId]
        : [kbId, uri],
      M.mapDataSource,
    );
  }
  async findDataSourceByExternalUris(
    kbId: string,
    uris: readonly string[],
    externalConnectionId?: string,
  ) {
    const clean = [...new Set(uris.map((u) => u.trim()).filter(Boolean))];
    if (clean.length === 0) return null;
    if (externalConnectionId === undefined) {
      return this.findDataSourceByExternalUri(kbId, clean[0]!);
    }
    const exactRows = await this.queryAll(
      `SELECT * FROM data_sources WHERE kb_id = ? AND external_connection_id = ? AND config_json->>'externalConnectionId' = ? AND external_uri IN (${ph(clean.length)})`,
      [kbId, externalConnectionId, externalConnectionId, ...clean],
    );
    if (exactRows.length > 0) {
      for (const candidate of clean) {
        const hit = exactRows.find((r) => r.external_uri === candidate);
        if (hit) return M.mapDataSource(hit);
      }
    }
    const gitCandidates = clean.filter((u) => {
      const lower = u.toLowerCase();
      return (
        (lower.startsWith("github://") || lower.startsWith("gitlab://")) &&
        u.includes("@")
      );
    });
    if (gitCandidates.length === 0) return null;
    const lowerClean = [...new Set(gitCandidates.map((u) => u.toLowerCase()))];
    const ciRows = await this.queryAll(
      `SELECT * FROM data_sources WHERE kb_id = ? AND external_connection_id = ? AND config_json->>'externalConnectionId' = ? AND LOWER(external_uri) IN (${ph(lowerClean.length)})`,
      [kbId, externalConnectionId, externalConnectionId, ...lowerClean],
    );
    for (const candidate of gitCandidates) {
      const atIdx = candidate.indexOf("@");
      const candPrefix = candidate.slice(0, atIdx).toLowerCase();
      const candSuffix = candidate.slice(atIdx);
      const hit = ciRows.find((r) => {
        if (typeof r.external_uri !== "string") return false;
        const rowAt = r.external_uri.indexOf("@");
        return (
          rowAt >= 0 &&
          r.external_uri.slice(0, rowAt).toLowerCase() === candPrefix &&
          r.external_uri.slice(rowAt) === candSuffix
        );
      });
      if (hit) return M.mapDataSource(hit);
    }
    return null;
  }
  listDataSourcesByExternalConnection(kbId: string, connId: string) {
    return this.listBy(
      "data_sources",
      "WHERE kb_id = ? AND external_connection_id = ? AND config_json->>'externalConnectionId' = ? ORDER BY created_at DESC",
      [kbId, connId, connId],
      M.mapDataSource,
    );
  }
  protected upsertDataSourceWith(s: S.DataSource, tx?: SqlExec) {
    const externalConnectionId =
      typeof s.config.externalConnectionId === "string" &&
      s.config.externalConnectionId.trim()
        ? s.config.externalConnectionId.trim()
        : null;
    const externalUri =
      externalConnectionId &&
      typeof s.metadata.externalUri === "string" &&
      s.metadata.externalUri.trim()
        ? s.metadata.externalUri.trim()
        : null;
    return this.ins(
      "data_sources",
      this.pickRow(s, C.ds, {
        config_json: js(s.config),
        metadata_json: js(s.metadata),
        external_connection_id: externalConnectionId,
        external_uri: externalUri,
      }),
      {
        jb: ["config_json", "metadata_json"],
        conflict: "id",
        noUp: ["kb_id", "created_at"],
        tx,
      },
    );
  }
  async upsertDataSource(s: S.DataSource) {
    await this.upsertDataSourceWith(s);
    return s;
  }
  deleteDataSource(kbId: string, id: string) {
    return this.del("data_sources", "kb_id = ? AND id = ?", [kbId, id]);
  }
  deleteSyncedDataSourceAtomic(
    kbId: string,
    sourceId: string,
    syncState?: { connectionId: string; markNeedsCompile?: boolean },
  ) {
    return this.inTx(async (tx) => {
      const deleted =
        (
          await tx.all(
            "DELETE FROM data_sources WHERE kb_id = ? AND id = ? RETURNING id",
            [kbId, sourceId],
          )
        ).length > 0;
      if (deleted && syncState?.connectionId) {
        await tx.run(
          syncState.markNeedsCompile
            ? "UPDATE external_sync_connections SET needs_compile = TRUE, needs_reconcile = TRUE, updated_at = ? WHERE kb_id = ? AND id = ?"
            : "UPDATE external_sync_connections SET needs_reconcile = TRUE, updated_at = ? WHERE kb_id = ? AND id = ?",
          [new Date().toISOString(), kbId, syncState.connectionId],
        );
      }
      return deleted;
    });
  }

  listSourceChunks(kbId: string, srcId: string) {
    return this.listBy(
      "source_chunks",
      "WHERE kb_id = ? AND source_id = ? ORDER BY chunk_index ASC",
      [kbId, srcId],
      M.mapSourceChunk,
    );
  }
  listKbSourceChunks(kbId: string) {
    return this.all(
      `${CHUNK_SQL} WHERE sc.kb_id = ? ORDER BY sc.source_id ASC, sc.chunk_index ASC`,
      [kbId],
      (r) => M.mapChunkHit(r),
    );
  }
  async getSourceChunksByIds(ids: readonly string[]) {
    if (ids.length === 0) return [];
    const out: T.IndexedSourceChunkHit[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      for (const r of await this.queryAll(
        `${CHUNK_SQL} WHERE sc.id IN (${ph(batch.length)})`,
        batch,
      )) {
        out.push(M.mapChunkHit(r));
      }
    }
    return out;
  }
  listSourceChunksPaginated(
    kbId: string,
    srcId: string,
    o: T.SqlPaginationOptions,
  ) {
    const q = o.q?.trim();
    const pat = q ? this.likePat(q) : "";
    return this.page(
      "source_chunks",
      q
        ? `kb_id = ? AND source_id = ? AND (${this.ilike("content")} OR ${this.ilike("coalesce(metadata_json->>'heading', '')")})`
        : "kb_id = ? AND source_id = ?",
      q ? [kbId, srcId, pat, pat] : [kbId, srcId],
      `chunk_index ${o.sortOrder === "desc" ? "DESC" : "ASC"}`,
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapSourceChunk,
    );
  }

  listCompileJobs(kbId: string) {
    return this.listBy(
      "compile_jobs",
      "WHERE kb_id = ? ORDER BY created_at DESC",
      [kbId],
      M.mapCompileJob,
    );
  }
  listCompileJobsPaginated(kbId: string, o: T.SqlPaginationOptions) {
    const q = o.q?.trim();
    const col =
      o.sortBy === "updatedAt"
        ? "updated_at"
        : o.sortBy === "status"
          ? "status"
          : "created_at";
    return this.page(
      "compile_jobs",
      q
        ? `kb_id = ? AND ${this.ilike("(id || ' ' || status || ' ' || type || ' ' || coalesce(message, ''))")}`
        : "kb_id = ?",
      q ? [kbId, this.likePat(q)] : [kbId],
      `${col} ${o.sortOrder === "asc" ? "ASC" : "DESC"}, id DESC`,
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapCompileJob,
    );
  }
  async getKbActivity(kbId: string) {
    const r = await this.queryOne(
      `SELECT ${REVIEW_COUNTS},
        (EXISTS(SELECT 1 FROM data_sources d WHERE d.kb_id=kb.id) OR EXISTS(SELECT 1 FROM wiki_sections s WHERE s.kb_id=kb.id AND lower(s.page) LIKE 'raw/%')) AS has_sources,
        (SELECT j.id FROM compile_jobs j WHERE j.kb_id=kb.id AND j.status IN ('pending','planning','generating','finalizing') ORDER BY j.created_at DESC LIMIT 1) AS job_id
       FROM knowledge_bases kb WHERE kb.id=?`,
      [kbId],
    );
    if (!r) throw notFound("Knowledge base not found.");
    return {
      hasSources: r.has_sources === true,
      activeJobId: r.job_id as string | null,
      openProposalCount: Number(r.proposals),
      openRequestCount: Number(r.requests),
      openFeedbackCount: Number(r.feedback),
    };
  }

  async getWorkspaceKbAggregates(
    wsId: string,
    includeTasks: boolean,
    requester: string,
  ) {
    const [sources, claims, latest, complete, reviews, raw, mine] =
      await Promise.all([
        this.queryAll(
          "SELECT ds.kb_id, ds.id, ds.content_hash, ds.updated_at, ds.last_synced_at, ds.status FROM data_sources ds JOIN knowledge_bases kb ON kb.id = ds.kb_id WHERE kb.workspace_id = ? ORDER BY ds.kb_id ASC, ds.id ASC",
          [wsId],
        ),
        this.queryAll(
          "SELECT pc.kb_id, pc.page, pc.updated_at FROM page_claims pc JOIN knowledge_bases kb ON kb.id = pc.kb_id WHERE kb.workspace_id = ? ORDER BY pc.kb_id ASC, pc.page ASC",
          [wsId],
        ),
        this.queryAll(
          `SELECT kb_id, status FROM (SELECT kb_id, status, ROW_NUMBER() OVER (PARTITION BY kb_id ORDER BY created_at DESC, id DESC) AS rn FROM compile_jobs WHERE workspace_id = ?) ranked WHERE rn = 1`,
          [wsId],
        ),
        this.queryAll(
          "SELECT kb_id, MAX(coalesce(finished_at, updated_at)) AS compiled_at FROM compile_jobs WHERE workspace_id = ? AND type = 'compile' AND status = 'complete' GROUP BY kb_id",
          [wsId],
        ),
        includeTasks
          ? this.queryAll(
              `SELECT kb.id AS kb_id, ${REVIEW_COUNTS}, (SELECT COUNT(*) FROM external_sync_connections c WHERE c.kb_id = kb.id AND c.status = 'error') AS failed_connections, (SELECT COUNT(*) FROM external_sync_connections c WHERE c.kb_id = kb.id AND c.status = 'active' AND c.last_sync_status = 'partial') AS partial_connections FROM knowledge_bases kb WHERE kb.workspace_id = ?`,
              [wsId],
            )
          : [],
        this.queryAll(
          "SELECT kb_id, COUNT(DISTINCT page) AS raw_files FROM wiki_sections WHERE workspace_id = ? AND lower(page) LIKE 'raw/%' GROUP BY kb_id",
          [wsId],
        ),
        this.queryAll(
          "SELECT r.kb_id, COUNT(*) AS total, COUNT(r.answer) AS answered FROM kb_requests r JOIN knowledge_bases kb ON kb.id = r.kb_id WHERE kb.workspace_id = ? AND r.requester = ? GROUP BY r.kb_id",
          [wsId, requester],
        ),
      ]);
    return M.buildWorkspaceKbAggregates(
      sources,
      claims,
      latest,
      complete,
      reviews,
      raw,
      mine,
    );
  }
  getCompileJob(id: string) {
    return this.by("compile_jobs", "id = ?", [id], M.mapCompileJob);
  }
  async upsertCompileJob(j: S.CompileJob) {
    await this.ins("compile_jobs", this.pickRow(j, C.job), {
      conflict: "id",
      noUp: ["kb_id", "workspace_id", "type", "created_at"],
    });
    return j;
  }
  updateCompileJobFenced(j: S.CompileJob, claimToken: string, leaseSec = 900) {
    const safeLeaseSec = Math.max(60, Math.min(86_400, Math.trunc(leaseSec)));
    return this.retBool(
      `UPDATE compile_jobs
       SET status = ?,
           progress = ?,
           total_pages = ?,
           completed_pages = ?,
           current_step = ?,
           message = ?,
           error = ?,
           started_at = ?,
           finished_at = ?,
           locked_until = now() + (?::integer * interval '1 second'),
           updated_at = ?
       WHERE id = ?
         AND claim_token = ?
         AND status IN ('running', 'planning', 'generating', 'finalizing')
       RETURNING id`,
      [
        j.status,
        j.progress,
        j.totalPages ?? null,
        j.completedPages ?? null,
        j.currentStep ?? null,
        j.message ?? null,
        j.error ?? null,
        j.startedAt ?? null,
        j.finishedAt ?? null,
        safeLeaseSec,
        j.updatedAt,
        j.id,
        claimToken,
      ],
    );
  }
  createCompileJobWithOptions(
    job: S.CompileJob,
    options: T.CompileJobOptions,
    provisioningLink?: {
      opId: string;
      now: string;
      detail?: string;
      clearNeedsCompileConnectionId?: string;
    },
    clearNeedsCompileConnectionId?: string,
  ) {
    return this.inTx(async (tx) => {
      await this.ins("compile_jobs", this.pickRow(job, C.job), {
        conflict: "id",
        noUp: ["kb_id", "workspace_id", "type", "created_at"],
        tx,
      });
      await this.ins(
        "compile_job_options",
        { job_id: job.id, options_json: js(options) },
        { jb: ["options_json"], conflict: "job_id", noUp: [], tx },
      );
      if (provisioningLink) {
        const row = await tx.one(
          "SELECT * FROM sync_provisioning_operations WHERE id = ? LIMIT 1 FOR UPDATE",
          [provisioningLink.opId],
        );
        if (row) {
          const op = M.mapProvisioningOperation(row);
          const stages: S.ProvisionStages = {
            ...op.stages,
            compile: {
              status: "running",
              startedAt: op.stages.compile.startedAt ?? provisioningLink.now,
              finishedAt: null,
              detail:
                provisioningLink.detail ?? op.stages.compile.detail ?? null,
              error: null,
            },
          };
          await this.upd(
            "sync_provisioning_operations",
            {
              compile_job_id: job.id,
              status: "compiling",
              stages_json: js(stages),
              updated_at: provisioningLink.now,
            },
            "id = ?",
            [provisioningLink.opId],
            { jb: ["stages_json"], tx },
          );
        }
      }
      const clearConnId =
        clearNeedsCompileConnectionId ??
        provisioningLink?.clearNeedsCompileConnectionId;
      if (clearConnId) {
        await tx.run(
          "UPDATE external_sync_connections SET needs_compile = FALSE, updated_at = ? WHERE kb_id = ? AND id = ?",
          [provisioningLink?.now ?? job.createdAt, job.kbId, clearConnId],
        );
      }
    });
  }
  completeCompileJobAndProvisioningOp(
    job: S.CompileJob,
    workspaceId?: string,
    opId?: string,
    opMutator?: (op: S.ProvisioningOperation) => S.ProvisioningOperation | null,
    claimToken?: string,
  ) {
    return this.inTx(async (tx) => {
      if (claimToken) {
        const fenced = await tx.all<{ id: string }>(
          `UPDATE compile_jobs
           SET status = ?,
               progress = ?,
               total_pages = ?,
               completed_pages = ?,
               current_step = ?,
               message = ?,
               error = ?,
               started_at = ?,
               finished_at = ?,
               locked_until = NULL,
               updated_at = ?
           WHERE id = ?
             AND claim_token = ?
             AND status IN ('running', 'planning', 'generating', 'finalizing')
           RETURNING id`,
          [
            job.status,
            job.progress,
            job.totalPages ?? null,
            job.completedPages ?? null,
            job.currentStep ?? null,
            job.message ?? null,
            job.error ?? null,
            job.startedAt ?? null,
            job.finishedAt ?? null,
            job.updatedAt,
            job.id,
            claimToken,
          ],
        );
        if (fenced.length === 0) return null;
      } else {
        await this.ins("compile_jobs", this.pickRow(job, C.job), {
          conflict: "id",
          noUp: ["kb_id", "workspace_id", "type", "created_at"],
          tx,
        });
      }
      if (!workspaceId || !opId || !opMutator) return null;
      const row = await tx.one(
        "SELECT * FROM sync_provisioning_operations WHERE workspace_id = ? AND id = ? LIMIT 1 FOR UPDATE",
        [workspaceId, opId],
      );
      if (!row) return null;
      const current = M.mapProvisioningOperation(row);
      const next = opMutator(current);
      if (!next) return null;
      const updated = await this.updRet(
        "sync_provisioning_operations",
        this.pickRow(next, C.provOpUpd, { stages_json: js(next.stages) }),
        "workspace_id = ? AND id = ?",
        [workspaceId, opId],
        { jb: ["stages_json"], tx },
      );
      return updated ? M.mapProvisioningOperation(updated) : next;
    });
  }
  saveCompileJobOptions(jobId: string, options: T.CompileJobOptions) {
    return this.ins(
      "compile_job_options",
      { job_id: jobId, options_json: js(options) },
      { jb: ["options_json"], conflict: "job_id", noUp: [] },
    );
  }
  async getCompileJobOptions(jobId: string): Promise<T.CompileJobOptions> {
    const r = await this.queryOne<{ options_json: unknown }>(
      "SELECT options_json FROM compile_job_options WHERE job_id = ? LIMIT 1",
      [jobId],
    );
    if (!r) return {};
    const rec = M.asRecord(r.options_json);
    if (
      rec.autoEvalSuiteId !== undefined &&
      typeof rec.autoEvalSuiteId !== "string" &&
      rec.autoEvalSuiteId !== null
    ) {
      const { autoEvalSuiteId: _ignored, ...rest } = rec;
      return rest;
    }
    return rec as T.CompileJobOptions;
  }
  async recoverStaleRunningJobs(staleBeforeIso: string, errorMessage: string) {
    const recoveredJobs = await this.inTx(async (tx) => {
      const now = new Date().toISOString();
      const recovered = await tx.all<{ id: string }>(
        `UPDATE compile_jobs
         SET status = 'failed',
             error = ?,
             finished_at = ?,
             locked_until = NULL,
             updated_at = ?
         WHERE status IN ('running', 'planning', 'generating', 'finalizing')
           AND (
             (locked_until IS NOT NULL AND locked_until <= now())
             OR (locked_until IS NULL AND updated_at < ?)
           )
         RETURNING id`,
        [errorMessage, now, now, staleBeforeIso],
      );
      const recoveredIds = new Set(recovered.map((r) => r.id));
      const linkedOps = await tx.all(
        "SELECT op.*, cj.error AS cj_error FROM sync_provisioning_operations op JOIN compile_jobs cj ON cj.id = op.compile_job_id WHERE op.status IN ('compiling', 'generating_scenarios') AND cj.status IN ('failed', 'canceled') FOR UPDATE OF op",
      );
      let extraLinkedOps = 0;
      for (const row of linkedOps) {
        const op = M.mapProvisioningOperation(row);
        const opErr =
          row.cj_error == null || String(row.cj_error) === ""
            ? errorMessage
            : String(row.cj_error);
        const stages: S.ProvisionStages = {
          ...op.stages,
          compile:
            op.stages.compile.status === "completed"
              ? op.stages.compile
              : {
                  status: "failed",
                  startedAt: op.stages.compile.startedAt ?? now,
                  finishedAt: now,
                  detail: op.stages.compile.detail,
                  error: opErr,
                },
          scenarios:
            op.stages.scenarios.status === "running"
              ? {
                  ...op.stages.scenarios,
                  status: "failed",
                  finishedAt: now,
                  error: opErr,
                }
              : {
                  status: "skipped",
                  startedAt: null,
                  finishedAt: now,
                  detail: "Skipped due to compile failure",
                  error: null,
                },
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            opErr,
            "Skipped due to compile failure",
          ),
        };
        await this.upd(
          "sync_provisioning_operations",
          {
            status: "failed",
            error_message: opErr,
            stages_json: js(stages),
            updated_at: now,
            finished_at: now,
          },
          "id = ?",
          [op.id],
          { jb: ["stages_json"], tx },
        );
        if (op.syncRunId) {
          await tx.run(
            "UPDATE sync_run_logs SET status = 'failed', error_message = ?, finished_at = ? WHERE id = ? AND status = 'running'",
            [opErr, now, op.syncRunId],
          );
        }
        if (!op.compileJobId || !recoveredIds.has(op.compileJobId)) {
          extraLinkedOps += 1;
        }
      }
      return recovered.length + extraLinkedOps;
    });

    const candidateRows = await this.queryAll<{ connection_id: string }>(
      `SELECT DISTINCT op.connection_id
       FROM sync_provisioning_operations op
       LEFT JOIN compile_jobs cj ON cj.id = op.compile_job_id
       WHERE op.status IN ('queued', 'syncing', 'compiling', 'generating_scenarios')
         AND op.updated_at < ?
         AND (op.compile_job_id IS NULL OR cj.id IS NULL OR cj.status IN ('failed', 'canceled', 'complete'))`,
      [staleBeforeIso],
    );
    let recoveredOps = 0;
    for (const row of candidateRows) {
      const locked = await this.tryWithAdvisoryLock(
        `sync:conn:${row.connection_id}`,
        () =>
          this.reconcileConnectionOpsInTx(
            row.connection_id,
            staleBeforeIso,
            true,
          ),
      );
      if (locked.acquired) recoveredOps += locked.value.reconciled;
    }

    const staleLogRows = await this.queryAll<{
      id: string;
      connection_id: string;
    }>(
      "SELECT id, connection_id FROM sync_run_logs WHERE status = 'running' AND started_at < ?",
      [staleBeforeIso],
    );
    const staleLogsByConn = new Map<string, string[]>();
    for (const row of staleLogRows) {
      const ids = staleLogsByConn.get(row.connection_id) ?? [];
      ids.push(row.id);
      staleLogsByConn.set(row.connection_id, ids);
    }
    let recoveredLogs = 0;
    for (const [connectionId, logIds] of staleLogsByConn) {
      const locked = await this.tryWithAdvisoryLock(
        `sync:conn:${connectionId}`,
        () =>
          this.inTx(async (tx) => {
            if (logIds.length === 0) return 0;
            const now = new Date().toISOString();
            const updated = await tx.all<{ id: string }>(
              `UPDATE sync_run_logs SET status = 'failed', error_message = ?, finished_at = ? WHERE id IN (${ph(logIds.length)}) AND status = 'running' RETURNING id`,
              [errorMessage, now, ...logIds],
            );
            return updated.length;
          }),
      );
      if (locked.acquired) recoveredLogs += locked.value;
    }
    return recoveredJobs + recoveredOps + recoveredLogs;
  }

  createAuditLog(e: T.AuditLogRecord) {
    return this.ins(
      "audit_logs",
      this.pickRow(e, C.audit, {
        auth_type: e.authType ?? "api_key",
        metadata_json: js(e.metadata),
      }),
      { jb: ["metadata_json"] },
    );
  }
  listAuditLogs(wsId: string, o: P<"listAuditLogs">[1]) {
    const where = ["workspace_id = ?"];
    const p: SqlParam[] = [wsId];
    if (o.role) {
      where.push("actor_role = ?");
      p.push(o.role);
    }
    if (o.authType) {
      where.push("auth_type = ?");
      p.push(o.authType);
    }
    if (o.q) {
      const term = this.ilike(
        "concat_ws(' ',actor_email,actor_user_id,actor_key_id,actor_role,auth_type,action,resource_type,resource_id,request_id,trace_id)",
      );
      p.push(this.likePat(o.q));
      if (o.actions?.length) {
        where.push(
          `(${term} OR action IN (${o.actions.map(() => "?").join(",")}))`,
        );
        p.push(...o.actions);
      } else where.push(term);
    }
    const d = o.sortOrder === "asc" ? "ASC" : "DESC";
    const sort =
      o.sortBy === "resourceType"
        ? "resource_type"
        : o.sortBy === "action"
          ? "action"
          : "created_at";
    return this.page(
      "audit_logs",
      where.join(" AND "),
      p,
      `${sort} ${d}, id ${d}`,
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapAuditLog,
    );
  }

  async createKbRun(r: T.KbRunRecord) {
    await this.ins(
      "kb_runs",
      this.pickRow(r, C.run, {
        initial_provenance_json: js(r.initialProvenance),
        plan_json: jn(r.plan),
        completed_pages_json: js(r.completedPages),
      }),
      { jb: ["initial_provenance_json", "plan_json", "completed_pages_json"] },
    );
    return r;
  }
  getKbRun(id: string) {
    return this.by("kb_runs", "id = ?", [id], M.mapKbRun);
  }
  async updateKbRun(r: T.KbRunRecord) {
    await this.upd(
      "kb_runs",
      this.pickRow(r, "status summary updatedAt finishedAt", {
        plan_json: jn(r.plan),
        completed_pages_json: js(r.completedPages),
      }),
      "id = ?",
      [r.id],
      { jb: ["plan_json", "completed_pages_json"] },
    );
    return r;
  }

  async getPageClaims(kbId: string, page: string) {
    const r = await this.queryOne<{ claims_json: unknown }>(
      "SELECT claims_json FROM page_claims WHERE kb_id = ? AND page = ? LIMIT 1",
      [kbId, page],
    );
    return r ? (M.parseJsonValue<S.PageClaims>(r.claims_json) ?? null) : null;
  }
  async getPageClaimsUpdatedAt(kbId: string, page: string) {
    return (
      (
        await this.queryOne<{ updated_at: string }>(
          "SELECT updated_at FROM page_claims WHERE kb_id = ? AND page = ? LIMIT 1",
          [kbId, page],
        )
      )?.updated_at ?? null
    );
  }
  async listKbPageClaims(kbId: string) {
    const map = new Map<string, S.PageClaims>();
    for (const r of await this.queryAll<{ page: string; claims_json: unknown }>(
      "SELECT page, claims_json FROM page_claims WHERE kb_id = ? ORDER BY page ASC",
      [kbId],
    )) {
      const p = M.parseJsonValue<S.PageClaims>(r.claims_json);
      if (p) map.set(r.page, p);
    }
    return map;
  }
  upsertPageClaims(kbId: string, page: string, claims: S.PageClaims) {
    return this.ins(
      "page_claims",
      {
        kb_id: kbId,
        page,
        claims_json: js(claims),
        updated_at: new Date().toISOString(),
      },
      { jb: ["claims_json"], conflict: "kb_id, page", noUp: [] },
    );
  }
  deletePageClaims(kbId: string, page: string) {
    return this.execSql(
      "DELETE FROM page_claims WHERE kb_id = ? AND page = ?",
      [kbId, page],
    );
  }
  replaceKbSections(kbId: string, entries: readonly T.SectionIndexEntry[]) {
    return this.replaceKbSectionsBatch(kbId, entries);
  }

  listExternalSyncConnections(kbId?: string) {
    return this.listBy(
      "external_sync_connections",
      `${kbId ? "WHERE kb_id = ? " : ""}ORDER BY created_at DESC`,
      kbId ? [kbId] : [],
      M.mapSyncConnection,
    );
  }
  listScheduledSyncConnections() {
    return this.listBy(
      "external_sync_connections",
      "WHERE (status = 'active' AND sync_schedule IS NOT NULL) OR (status != 'paused' AND pending_resync = TRUE) OR (status != 'paused' AND needs_compile = TRUE AND auto_compile = TRUE) OR (status != 'paused' AND last_sync_status = 'partial' AND last_sync_summary_json->>'truncationReason' = 'transient_failure') OR (status != 'paused' AND COALESCE(last_sync_summary_json->>'needsRetry', '') = 'true' AND COALESCE(last_sync_summary_json->>'truncationReason', '') != 'page_budget') ORDER BY created_at ASC",
      [],
      M.mapSyncConnection,
    );
  }
  getExternalSyncConnection(kbId: string, id: string) {
    return this.by(
      "external_sync_connections",
      "kb_id = ? AND id = ?",
      [kbId, id],
      M.mapSyncConnection,
    );
  }
  getExternalSyncConnectionById(id: string) {
    return this.by(
      "external_sync_connections",
      "id = ?",
      [id],
      M.mapSyncConnection,
    );
  }
  findExternalSyncConnectionBySourceIdentity(
    workspaceId: string,
    sourceIdentityKey: string,
  ) {
    return this.by(
      "external_sync_connections",
      "workspace_id = ? AND source_identity_key = ?",
      [workspaceId, sourceIdentityKey],
      M.mapSyncConnection,
    );
  }
  async upsertExternalSyncConnection(r: T.StoredSyncConnection) {
    const normalized = this.normalizeSyncConn(r);
    await this.ins("external_sync_connections", this.syncConnRow(normalized), {
      jb: ["last_sync_cursor_json", "last_sync_summary_json"],
      conflict: "id",
      noUp: [
        "workspace_id",
        "kb_id",
        "type",
        "created_at",
        "pending_resync",
        "pending_resync_seq",
        "needs_compile",
        "needs_reconcile",
      ],
    });
    return normalized;
  }
  updateExternalSyncConnectionAtomic(
    kbId: string,
    connId: string,
    build: P<"updateExternalSyncConnectionAtomic">[2],
  ) {
    return this.inTx(async (tx) => {
      const row = await tx.one(
        "SELECT * FROM external_sync_connections WHERE kb_id = ? AND id = ? LIMIT 1 FOR UPDATE",
        [kbId, connId],
      );
      if (!row) return null;
      const existing = M.mapSyncConnection(row);
      const res = await build(existing);
      const { patch, clearNeedsCompile } = res;
      const cols: Record<string, SqlParam | undefined> = {};
      if (patch.name !== undefined) cols.name = patch.name;
      if (patch.status !== undefined) cols.status = patch.status;
      if (patch.syncMode !== undefined) cols.sync_mode = patch.syncMode;
      if (patch.syncSchedule !== undefined)
        cols.sync_schedule = patch.syncSchedule;
      if (patch.autoCompile !== undefined)
        cols.auto_compile = patch.autoCompile;
      if (patch.autoGenerateScenarios !== undefined)
        cols.auto_generate_scenarios = Boolean(patch.autoGenerateScenarios);
      if (patch.autoEvalSuiteId !== undefined)
        cols.auto_eval_suite_id = patch.autoEvalSuiteId;
      if (patch.syncDeletions !== undefined)
        cols.sync_deletions = patch.syncDeletions;
      if (patch.encryptedConfig !== undefined)
        cols.encrypted_config = patch.encryptedConfig;
      if (patch.lastSyncCursor !== undefined)
        cols.last_sync_cursor_json = jn(patch.lastSyncCursor);
      if (patch.errorMessage !== undefined)
        cols.error_message = patch.errorMessage;
      if (patch.updatedAt !== undefined) cols.updated_at = patch.updatedAt;
      if (clearNeedsCompile === true) cols.needs_compile = false;
      if ("setNeedsReconcile" in res && res.setNeedsReconcile === true) {
        cols.needs_reconcile = true;
      }
      if (
        "lastSyncSummary" in res &&
        (res.lastSyncSummary === null ||
          (typeof res.lastSyncSummary === "object" &&
            !Array.isArray(res.lastSyncSummary)))
      ) {
        cols.last_sync_summary_json = jn(res.lastSyncSummary);
      }
      if (Object.keys(cols).length === 0) return existing;
      const updated = await this.updRet(
        "external_sync_connections",
        cols,
        "kb_id = ? AND id = ?",
        [kbId, connId],
        { jb: ["last_sync_cursor_json", "last_sync_summary_json"], tx },
      );
      return updated ? M.mapSyncConnection(updated) : null;
    });
  }
  updateExternalSyncConnectionOutcome(
    kbId: string,
    connId: string,
    patch: T.SyncConnectionOutcomePatch,
  ) {
    const pendingClause =
      patch.clearPendingResyncSeq !== undefined
        ? "CASE WHEN pending_resync_seq = ? THEN FALSE ELSE pending_resync END"
        : patch.clearPendingResync
          ? "FALSE"
          : "pending_resync";
    const pendingParams: SqlParam[] =
      patch.clearPendingResyncSeq !== undefined
        ? [Math.trunc(patch.clearPendingResyncSeq)]
        : [];
    return this.retBool(
      `UPDATE external_sync_connections
       SET status = CASE
             WHEN status = 'paused' THEN 'paused'
             WHEN ?::boolean THEN 'error'
             WHEN ?::boolean AND status = 'error' THEN 'active'
             ELSE status
           END,
           last_sync_at = ?,
           last_sync_status = ?,
           last_sync_cursor_json = CASE
             WHEN ?::boolean AND encrypted_config = ? THEN ?::text::jsonb
             ELSE last_sync_cursor_json
           END,
           needs_reconcile = CASE
             WHEN ?::boolean AND encrypted_config = ? THEN FALSE
             ELSE needs_reconcile
           END,
           last_sync_summary_json = CASE
             WHEN encrypted_config = ? THEN ?::text::jsonb
             ELSE last_sync_summary_json
           END,
           error_message = ?,
           pending_resync = ${pendingClause},
           updated_at = ?
       WHERE kb_id = ? AND id = ?
       RETURNING id`,
      [
        patch.markError,
        patch.clearError,
        patch.lastSyncAt,
        patch.lastSyncStatus,
        patch.updateCursor,
        patch.expectedEncryptedConfig,
        jn(patch.lastSyncCursor),
        Boolean(patch.clearNeedsReconcile),
        patch.expectedEncryptedConfig,
        patch.expectedEncryptedConfig,
        js(patch.lastSyncSummary),
        patch.errorMessage,
        ...pendingParams,
        patch.lastSyncAt,
        kbId,
        connId,
      ],
    );
  }
  setExternalSyncConnectionPendingResync(
    kbId: string,
    connId: string,
    pending: boolean,
  ) {
    const now = new Date().toISOString();
    if (pending) {
      return this.execSql(
        "UPDATE external_sync_connections SET pending_resync = TRUE, pending_resync_seq = pending_resync_seq + 1, updated_at = ? WHERE kb_id = ? AND id = ?",
        [now, kbId, connId],
      );
    }
    return this.execSql(
      "UPDATE external_sync_connections SET pending_resync = FALSE, updated_at = ? WHERE kb_id = ? AND id = ?",
      [now, kbId, connId],
    );
  }
  setExternalSyncConnectionNeedsCompile(
    kbId: string,
    connId: string,
    needsCompile: boolean,
  ) {
    return this.execSql(
      "UPDATE external_sync_connections SET needs_compile = ?, updated_at = ? WHERE kb_id = ? AND id = ?",
      [needsCompile, new Date().toISOString(), kbId, connId],
    );
  }
  deleteExternalSyncConnection(kbId: string, id: string) {
    return this.del("external_sync_connections", "kb_id = ? AND id = ?", [
      kbId,
      id,
    ]);
  }

  private provFilter(
    workspaceId: string,
    filters: { kbId?: string; connectionId?: string },
  ) {
    const conds = ["workspace_id = ?"];
    const params: SqlParam[] = [workspaceId];
    if (filters.kbId) {
      conds.push("kb_id = ?");
      params.push(filters.kbId);
    }
    if (filters.connectionId) {
      conds.push("connection_id = ?");
      params.push(filters.connectionId);
    }
    return { where: conds.join(" AND "), params };
  }
  createProvisioningOperation(op: S.ProvisioningOperation) {
    return this.ins(
      "sync_provisioning_operations",
      this.pickRow(op, C.provOp, { stages_json: js(op.stages) }),
      { jb: ["stages_json"] },
    );
  }
  updateProvisioningOperation(op: S.ProvisioningOperation) {
    return this.upd(
      "sync_provisioning_operations",
      this.pickRow(op, C.provOpUpd, { stages_json: js(op.stages) }),
      "workspace_id = ? AND id = ?",
      [op.workspaceId, op.id],
      { jb: ["stages_json"] },
    );
  }
  updateProvisioningOperationAtomic(
    workspaceId: string,
    opId: string,
    mutator: (op: S.ProvisioningOperation) => S.ProvisioningOperation | null,
  ) {
    return this.inTx(async (tx) => {
      const row = await tx.one(
        "SELECT * FROM sync_provisioning_operations WHERE workspace_id = ? AND id = ? LIMIT 1 FOR UPDATE",
        [workspaceId, opId],
      );
      if (!row) return null;
      const current = M.mapProvisioningOperation(row);
      const next = mutator(current);
      if (!next) return null;
      const updated = await this.updRet(
        "sync_provisioning_operations",
        this.pickRow(next, C.provOpUpd, { stages_json: js(next.stages) }),
        "workspace_id = ? AND id = ?",
        [workspaceId, opId],
        { jb: ["stages_json"], tx },
      );
      return updated ? M.mapProvisioningOperation(updated) : next;
    });
  }
  getProvisioningOperation(workspaceId: string, id: string) {
    return this.by(
      "sync_provisioning_operations",
      "workspace_id = ? AND id = ?",
      [workspaceId, id],
      M.mapProvisioningOperation,
    );
  }
  findActiveProvisioningOperation(connectionId: string) {
    return this.by(
      "sync_provisioning_operations",
      "connection_id = ? AND status IN ('queued', 'syncing', 'compiling', 'generating_scenarios') ORDER BY created_at DESC, id DESC",
      [connectionId],
      M.mapProvisioningOperation,
    );
  }
  findProvisioningOperationByCompileJob(compileJobId: string) {
    return this.by(
      "sync_provisioning_operations",
      "compile_job_id = ? ORDER BY created_at DESC, id DESC",
      [compileJobId],
      M.mapProvisioningOperation,
    );
  }
  listProvisioningOperations(
    workspaceId: string,
    filters: { kbId?: string; connectionId?: string },
    limit: number,
    offset: number,
    sortOrder?: "asc" | "desc",
  ) {
    const { where, params } = this.provFilter(workspaceId, filters);
    const dir = sortOrder === "asc" ? "ASC" : "DESC";
    return this.listBy(
      "sync_provisioning_operations",
      `WHERE ${where} ORDER BY created_at ${dir}, id ${dir} LIMIT ? OFFSET ?`,
      [...params, M.clampLimit(limit), M.clampOffset(offset)],
      M.mapProvisioningOperation,
    );
  }
  countProvisioningOperations(
    workspaceId: string,
    filters: { kbId?: string; connectionId?: string },
  ) {
    const { where, params } = this.provFilter(workspaceId, filters);
    return this.cnt("sync_provisioning_operations", where, params);
  }
  private recoverEvalStage(
    stage: S.ProvisionStage | undefined,
    now: string,
    reason: string,
    skipDetail: string,
    failPending = false,
  ): { eval?: S.ProvisionStage } {
    if (!stage) return {};
    if (
      stage.status === "running" ||
      (failPending && stage.status === "pending")
    ) {
      return {
        eval: {
          ...stage,
          status: "failed",
          startedAt: stage.startedAt ?? now,
          finishedAt: now,
          error: reason,
        },
      };
    }
    if (stage.status === "pending") {
      return {
        eval: {
          status: "skipped",
          startedAt: null,
          finishedAt: now,
          detail: skipDetail,
          error: null,
        },
      };
    }
    return { eval: stage };
  }

  private classifyAbandonedProvisioningOp(
    row: DbRow,
    staleBeforeIso: string,
    now: string,
    allowStaleNonCompile: boolean,
  ): { reason: string; stages: S.ProvisionStages } | null {
    const op = M.mapProvisioningOperation(row);
    const cjStatus = row.cj_status == null ? null : String(row.cj_status);
    const cjError = row.cj_error == null ? null : String(row.cj_error);
    const isStale = op.updatedAt < staleBeforeIso;

    if (
      op.compileJobId !== null &&
      (cjStatus === "failed" || cjStatus === "canceled")
    ) {
      const reason =
        cjError ||
        (cjStatus === "canceled"
          ? "Linked compile job was canceled"
          : "Linked compile job failed");
      return {
        reason,
        stages: {
          ...op.stages,
          compile:
            op.stages.compile.status === "completed"
              ? op.stages.compile
              : {
                  status: "failed",
                  startedAt: op.stages.compile.startedAt ?? now,
                  finishedAt: now,
                  detail: op.stages.compile.detail,
                  error: reason,
                },
          scenarios:
            op.stages.scenarios.status === "running"
              ? {
                  ...op.stages.scenarios,
                  status: "failed",
                  finishedAt: now,
                  error: reason,
                }
              : op.stages.scenarios.status === "pending"
                ? {
                    status: "skipped",
                    startedAt: null,
                    finishedAt: now,
                    detail: "Skipped due to compile failure",
                    error: null,
                  }
                : op.stages.scenarios,
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            reason,
            "Skipped due to compile failure",
          ),
        },
      };
    }

    if (!allowStaleNonCompile || !isStale) return null;

    if (op.compileJobId !== null && cjStatus === "complete") {
      const reason =
        "Recovered stale provisioning operation after linked compile job completed";
      const scenariosDone =
        op.stages.scenarios.status === "completed" ||
        op.stages.scenarios.status === "skipped";
      return {
        reason,
        stages: {
          ...op.stages,
          compile:
            op.stages.compile.status === "completed"
              ? op.stages.compile
              : {
                  status: "completed",
                  startedAt: op.stages.compile.startedAt ?? now,
                  finishedAt: now,
                  detail: op.stages.compile.detail,
                  error: null,
                },
          scenarios: scenariosDone
            ? op.stages.scenarios
            : {
                status: "failed",
                startedAt: op.stages.scenarios.startedAt ?? now,
                finishedAt: now,
                detail: op.stages.scenarios.detail,
                error: reason,
              },
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            reason,
            "Skipped due to failure",
            scenariosDone,
          ),
        },
      };
    }

    if (op.compileJobId !== null && cjStatus === null) {
      const reason =
        "Recovered abandoned provisioning operation with missing compile job";
      return {
        reason,
        stages: {
          ...op.stages,
          compile:
            op.stages.compile.status === "completed"
              ? op.stages.compile
              : {
                  status: "failed",
                  startedAt: op.stages.compile.startedAt ?? now,
                  finishedAt: now,
                  detail: op.stages.compile.detail,
                  error: reason,
                },
          scenarios:
            op.stages.scenarios.status === "pending"
              ? {
                  status: "skipped",
                  startedAt: null,
                  finishedAt: now,
                  detail: "Skipped due to compile failure",
                  error: null,
                }
              : op.stages.scenarios.status === "running"
                ? {
                    ...op.stages.scenarios,
                    status: "failed",
                    finishedAt: now,
                    error: reason,
                  }
                : op.stages.scenarios,
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            reason,
            "Skipped due to compile failure",
          ),
        },
      };
    }

    if (op.compileJobId !== null) return null;

    if (op.status === "queued" || op.status === "syncing") {
      const reason = "Recovered abandoned provisioning sync operation";
      return {
        reason,
        stages: {
          ...op.stages,
          sync:
            op.stages.sync.status === "completed"
              ? op.stages.sync
              : {
                  status: "failed",
                  startedAt: op.stages.sync.startedAt ?? now,
                  finishedAt: now,
                  detail: op.stages.sync.detail,
                  error: reason,
                },
          compile:
            op.stages.compile.status === "pending"
              ? {
                  status: "skipped",
                  startedAt: null,
                  finishedAt: now,
                  detail: "Skipped due to sync failure",
                  error: null,
                }
              : op.stages.compile,
          scenarios:
            op.stages.scenarios.status === "pending"
              ? {
                  status: "skipped",
                  startedAt: null,
                  finishedAt: now,
                  detail: "Skipped due to failure",
                  error: null,
                }
              : op.stages.scenarios,
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            reason,
            "Skipped due to failure",
          ),
        },
      };
    }

    if (op.status === "compiling") {
      const reason =
        "Recovered abandoned provisioning compile operation without compile job";
      return {
        reason,
        stages: {
          ...op.stages,
          compile: {
            status: "failed",
            startedAt: op.stages.compile.startedAt ?? now,
            finishedAt: now,
            detail: op.stages.compile.detail,
            error: reason,
          },
          scenarios:
            op.stages.scenarios.status === "pending"
              ? {
                  status: "skipped",
                  startedAt: null,
                  finishedAt: now,
                  detail: "Skipped due to compile failure",
                  error: null,
                }
              : op.stages.scenarios,
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            reason,
            "Skipped due to compile failure",
          ),
        },
      };
    }

    if (op.status === "generating_scenarios") {
      const reason =
        "Recovered abandoned provisioning scenario generation operation";
      return {
        reason,
        stages: {
          ...op.stages,
          scenarios: {
            status: "failed",
            startedAt: op.stages.scenarios.startedAt ?? now,
            finishedAt: now,
            detail: op.stages.scenarios.detail,
            error: reason,
          },
          ...this.recoverEvalStage(
            op.stages.eval,
            now,
            reason,
            "Skipped due to failure",
          ),
        },
      };
    }

    return null;
  }

  private reconcileConnectionOpsInTx(
    connectionId: string,
    staleBeforeIso: string,
    allowStaleNonCompile: boolean,
  ) {
    return this.inTx(async (tx) => {
      const now = new Date().toISOString();
      const rows = await tx.all(
        "SELECT op.*, cj.status AS cj_status, cj.error AS cj_error FROM sync_provisioning_operations op LEFT JOIN compile_jobs cj ON cj.id = op.compile_job_id WHERE op.connection_id = ? AND op.status IN ('queued', 'syncing', 'compiling', 'generating_scenarios') FOR UPDATE OF op",
        [connectionId],
      );
      let reconciled = 0;
      let needsLockCheck = false;
      for (const row of rows) {
        const verdict = this.classifyAbandonedProvisioningOp(
          row,
          staleBeforeIso,
          now,
          allowStaleNonCompile,
        );
        if (verdict) {
          await this.upd(
            "sync_provisioning_operations",
            {
              status: "failed",
              error_message: verdict.reason,
              stages_json: js(verdict.stages),
              updated_at: now,
              finished_at: now,
            },
            "id = ?",
            [String(row.id)],
            { jb: ["stages_json"], tx },
          );
          if (typeof row.sync_run_id === "string" && row.sync_run_id) {
            await tx.run(
              "UPDATE sync_run_logs SET status = 'failed', error_message = ?, finished_at = ? WHERE id = ? AND status = 'running'",
              [verdict.reason, now, row.sync_run_id],
            );
          }
          reconciled += 1;
        } else if (
          !allowStaleNonCompile &&
          this.classifyAbandonedProvisioningOp(
            row,
            staleBeforeIso,
            now,
            true,
          ) !== null
        ) {
          needsLockCheck = true;
        }
      }
      return { reconciled, needsLockCheck };
    });
  }

  async reconcileAbandonedProvisioningOperations(
    connectionId: string,
    staleBeforeIso: string,
  ) {
    const first = await this.reconcileConnectionOpsInTx(
      connectionId,
      staleBeforeIso,
      false,
    );
    if (!first.needsLockCheck) return first.reconciled;
    const locked = await this.tryWithAdvisoryLock(
      `sync:conn:${connectionId}`,
      () => this.reconcileConnectionOpsInTx(connectionId, staleBeforeIso, true),
    );
    return first.reconciled + (locked.acquired ? locked.value.reconciled : 0);
  }

  async createSyncRunLog(l: S.SyncRunLog) {
    await this.ins("sync_run_logs", this.pickRow(l, C.slog));
    return l;
  }
  createSyncRunLogAndAttachAtomic(
    l: S.SyncRunLog,
    workspaceId?: string,
    opId?: string,
  ) {
    return this.inTx(async (tx) => {
      await this.ins("sync_run_logs", this.pickRow(l, C.slog), { tx });
      if (workspaceId && opId) {
        await tx.run(
          "UPDATE sync_provisioning_operations SET sync_run_id = ?, updated_at = ? WHERE workspace_id = ? AND id = ?",
          [l.id, l.startedAt, workspaceId, opId],
        );
      }
    });
  }
  async updateSyncRunLog(l: S.SyncRunLog) {
    await this.upd(
      "sync_run_logs",
      this.pickRow(
        l,
        "status itemsAdded itemsUpdated itemsDeleted itemsSkipped compileJobId driftIssueCount errorMessage finishedAt",
      ),
      "workspace_id = ? AND id = ?",
      [l.workspaceId, l.id],
    );
    return l;
  }
  listSyncRunLogs(connId: string, limit: number, offset = 0) {
    return this.listBy(
      "sync_run_logs",
      `WHERE connection_id = ? ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`,
      [connId, M.clampLimit(limit), M.clampOffset(offset)],
      M.mapSyncRunLog,
    );
  }
  countSyncRunLogs(connId: string) {
    return this.cnt("sync_run_logs", "connection_id = ?", [connId]);
  }

  listChatSessions(
    wsId: string,
    o: T.SqlPaginationOptions & {
      kbId?: string;
      allowedKbIds?: readonly string[] | null;
    },
  ) {
    const conds = ["workspace_id = ?"];
    const p: SqlParam[] = [wsId];
    if (o.kbId) {
      conds.push("kb_ids_json @> ?::text::jsonb");
      p.push(js([o.kbId]));
    }
    if (o.allowedKbIds != null) {
      conds.push(
        "kb_ids_json <> '[]'::jsonb AND kb_ids_json <@ ?::text::jsonb",
      );
      p.push(js(o.allowedKbIds));
    }
    const q = o.q?.trim();
    if (q) {
      const pat = this.likePat(q);
      conds.push(
        `(${this.ilike("title")} OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = chat_sessions.id AND ${this.ilike("m.plain_text")}))`,
      );
      p.push(pat, pat);
    }
    return this.page(
      "chat_sessions",
      conds.join(" AND "),
      p,
      "pinned DESC, COALESCE(last_message_at, updated_at) DESC, created_at DESC, id DESC",
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapChatSession,
    );
  }
  getChatSession(id: string) {
    return this.by("chat_sessions", "id = ?", [id], M.mapChatSession);
  }
  getChatSessionByShareTokenHash(tokHash: string) {
    return this.by(
      "chat_sessions",
      "share_token_hash = ?",
      [tokHash],
      M.mapChatSession,
    );
  }
  async createChatSession(s: S.ChatSession) {
    await this.ins("chat_sessions", this.csRow(s, null), {
      jb: ["kb_ids_json"],
    });
    return s;
  }
  async updateChatSession(id: string, patch: P<"updateChatSession">[1]) {
    const cols: Record<string, SqlParam | undefined> = {
      updated_at: patch.updatedAt,
    };
    if (patch.title !== undefined) cols.title = patch.title;
    if (patch.pinned !== undefined) cols.pinned = patch.pinned;
    if (patch.kbIds !== undefined) cols.kb_ids_json = js(patch.kbIds);
    if (patch.activeProfile !== undefined)
      cols.active_profile = patch.activeProfile;
    if (patch.shareTokenHash !== undefined)
      cols.share_token_hash = patch.shareTokenHash;
    if (patch.shareExpiresAt !== undefined)
      cols.share_expires_at = patch.shareExpiresAt;
    if (patch.messageCount !== undefined)
      cols.message_count = patch.messageCount;
    if (patch.lastMessageAt !== undefined)
      cols.last_message_at = patch.lastMessageAt;
    const row = await this.updRet("chat_sessions", cols, "id = ?", [id], {
      jb: ["kb_ids_json"],
    });
    return row ? M.mapChatSession(row) : null;
  }
  deleteChatSession(id: string) {
    return this.del("chat_sessions", "id = ?", [id]);
  }

  listChatMessages(sid: string) {
    return this.listBy(
      "chat_messages",
      "WHERE session_id = ? ORDER BY created_at ASC, id ASC",
      [sid],
      M.mapChatMessage,
    );
  }
  getChatMessage(id: string) {
    return this.by("chat_messages", "id = ?", [id], M.mapChatMessage);
  }
  async createChatMessage(m: S.ChatMessage) {
    await this.inTx(async (tx) => {
      await this.ins("chat_messages", this.cmRow(m, m.sessionId), {
        jb: ["parts_json", "citations_json"],
        tx,
      });
      await tx.run(
        "UPDATE chat_sessions SET message_count = message_count + 1, last_message_at = ?, updated_at = ? WHERE id = ?",
        [m.createdAt, m.createdAt, m.sessionId],
      );
    });
    return m;
  }
  async updateChatMessage(id: string, patch: P<"updateChatMessage">[1]) {
    const cur = await this.getChatMessage(id);
    if (!cur) return null;
    const next: S.ChatMessage = { ...cur, ...M.pickDefined(patch) };
    await this.upd(
      "chat_messages",
      this.pickRow(
        next,
        "plainText mode profileUsed inputTokens outputTokens latencyMs ttftMs aborted traceId",
        {
          parts_json: js(next.parts),
          citations_json: js(next.citations),
        },
      ),
      "id = ?",
      [id],
      { jb: ["parts_json", "citations_json"] },
    );
    return next;
  }
  async importChatSessions(
    entries: Array<{ session: S.ChatSession; messages: S.ChatMessage[] }>,
  ) {
    if (entries.length === 0) return { imported: [], skippedCount: 0 };
    const imported: S.ChatSession[] = [];
    let skippedCount = 0;
    await this.inTx(async (tx) => {
      const ids = [...new Set(entries.map((e) => e.session.id))];
      const existingRows = await tx.all<{ id: string }>(
        `SELECT id FROM chat_sessions WHERE id IN (${ph(ids.length)})`,
        ids,
      );
      const seen = new Set(existingRows.map((r) => r.id));
      const newSessions: S.ChatSession[] = [];
      const newMessages: Array<{ msg: S.ChatMessage; sid: string }> = [];
      for (const e of entries) {
        if (seen.has(e.session.id)) {
          skippedCount += 1;
          continue;
        }
        seen.add(e.session.id);
        const stored: S.ChatSession = {
          ...e.session,
          hasShareLink: false,
          shareToken: null,
          messageCount: e.messages.length,
          lastMessageAt:
            e.messages.at(-1)?.createdAt ?? e.session.lastMessageAt ?? null,
        };
        newSessions.push(stored);
        for (const msg of e.messages) {
          newMessages.push({ msg, sid: stored.id });
        }
        imported.push(stored);
      }
      for (let i = 0; i < newSessions.length; i += 200) {
        const batch = newSessions.slice(i, i + 200);
        const sample = this.csRow(batch[0]!, null);
        const cols = Object.keys(sample);
        const tuple = `(${cols.map((c) => (c === "kb_ids_json" ? "?::text::jsonb" : "?")).join(", ")})`;
        const params: SqlParam[] = [];
        for (const s of batch) {
          const row = this.csRow(s, null);
          for (const c of cols) params.push(row[c]!);
        }
        await tx.run(
          `INSERT INTO chat_sessions (${cols.join(", ")}) VALUES ${batch.map(() => tuple).join(", ")}`,
          params,
        );
      }
      for (let i = 0; i < newMessages.length; i += 200) {
        const batch = newMessages.slice(i, i + 200);
        const sample = this.cmRow(batch[0]!.msg, batch[0]!.sid);
        const cols = Object.keys(sample);
        const jbs = new Set(["parts_json", "citations_json"]);
        const tuple = `(${cols.map((c) => (jbs.has(c) ? "?::text::jsonb" : "?")).join(", ")})`;
        const params: SqlParam[] = [];
        for (const { msg, sid } of batch) {
          const row = this.cmRow(msg, sid);
          for (const c of cols) params.push(row[c]!);
        }
        await tx.run(
          `INSERT INTO chat_messages (${cols.join(", ")}) VALUES ${batch.map(() => tuple).join(", ")}`,
          params,
        );
      }
    });
    return { imported, skippedCount };
  }

  async upsertChatFeedback(fb: S.ChatFeedback) {
    const updatedAt = fb.updatedAt ?? fb.createdAt;
    const rowData = this.pickRow(fb, C.cfb, {
      tags_json: js(fb.tags),
      updated_at: updatedAt,
    });
    const cols = Object.keys(rowData);
    const vals = cols.map((c) => (c === "tags_json" ? "?::text::jsonb" : "?"));
    const params = cols.map((c) => rowData[c]!);
    const conflictTarget = fb.actorUserId
      ? "(message_id, actor_user_id) WHERE actor_user_id IS NOT NULL"
      : fb.actorKeyId
        ? "(message_id, actor_key_id) WHERE actor_key_id IS NOT NULL AND actor_user_id IS NULL"
        : null;
    if (conflictTarget) {
      const saved = await this.queryOne(
        `INSERT INTO chat_feedback (${cols.join(", ")}) VALUES (${vals.join(", ")})
         ON CONFLICT ${conflictTarget} DO UPDATE SET
           rating = excluded.rating,
           tags_json = excluded.tags_json,
           comment = excluded.comment,
           target_kb_id = excluded.target_kb_id,
           target_page = excluded.target_page,
           governance_status = excluded.governance_status,
           updated_at = excluded.updated_at
         RETURNING *`,
        params,
      );
      return saved ? M.mapChatFeedback(saved) : { ...fb, updatedAt };
    }
    return this.inTx(async (tx) => {
      await tx.run("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [
        `chat-fb:${fb.messageId}`,
      ]);
      const cur = await tx.one(
        "SELECT * FROM chat_feedback WHERE message_id = ? AND actor_user_id IS NULL AND actor_key_id IS NULL LIMIT 1",
        [fb.messageId],
      );
      if (cur) {
        const saved = await this.updRet(
          "chat_feedback",
          {
            rating: fb.rating,
            tags_json: js(fb.tags),
            comment: fb.comment ?? null,
            target_kb_id: fb.targetKbId ?? null,
            target_page: fb.targetPage ?? null,
            governance_status: fb.governanceStatus,
            updated_at: updatedAt,
          },
          "id = ?",
          [String(cur.id)],
          { jb: ["tags_json"], tx },
        );
        return saved ? M.mapChatFeedback(saved) : { ...fb, updatedAt };
      }
      await this.ins("chat_feedback", rowData, { jb: ["tags_json"], tx });
      return { ...fb, updatedAt };
    });
  }
  getChatFeedbackById(id: string) {
    return this.by("chat_feedback", "id = ?", [id], M.mapChatFeedback);
  }
  listChatFeedbackBySession(sid: string) {
    return this.listBy(
      "chat_feedback",
      "WHERE session_id = ? ORDER BY updated_at DESC",
      [sid],
      M.mapChatFeedback,
    );
  }
  listKbChatFeedback(kbId: string, o: P<"listKbChatFeedback">[1]) {
    const conds = ["target_kb_id = ?"];
    const p: SqlParam[] = [kbId];
    if (o.feedbackId) {
      conds.push("id = ?");
      p.push(o.feedbackId);
    }
    if (o.status === "pending")
      conds.push("governance_status IN ('open', 'triaged')");
    else if (o.status) {
      conds.push("governance_status = ?");
      p.push(o.status);
    }
    if (o.rating) {
      conds.push("rating = ?");
      p.push(o.rating);
    }
    this.pushLike(
      conds,
      p,
      ["coalesce(comment, '')", "coalesce(target_page, '')", "tags_json::text"],
      o.q,
    );
    return this.page(
      "chat_feedback",
      conds.join(" AND "),
      p,
      "created_at DESC, id DESC",
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapChatFeedback,
    );
  }
  async updateChatFeedbackGovernance(
    kbId: string,
    id: string,
    patch: P<"updateChatFeedbackGovernance">[2],
  ) {
    const cols: Record<string, SqlParam | undefined> = {
      governance_status: patch.governanceStatus,
      updated_at: patch.updatedAt,
    };
    if (patch.comment !== undefined) cols.comment = patch.comment;
    const row = await this.updRet(
      "chat_feedback",
      cols,
      "id = ? AND target_kb_id = ?",
      [id, kbId],
    );
    return row ? M.mapChatFeedback(row) : null;
  }

  async createKbProposal(
    p: S.KbProposal,
    claimOps: S.ClaimOperation[] | null = null,
  ) {
    await this.ins(
      "kb_proposals",
      this.pickRow(p, C.prop, {
        lint_warnings_json: js(p.lintWarnings),
        claim_ops_json: jn(claimOps),
        preflight_summary_json: jn(p.preflightSummary),
      }),
      {
        jb: ["lint_warnings_json", "claim_ops_json", "preflight_summary_json"],
      },
    );
    return p;
  }
  private async reconcileProposalReverified(
    proposals: S.KbProposal[],
  ): Promise<S.KbProposal[]> {
    const targets = proposals.filter(
      (p) => p.reverifiedAt && p.candidateCommitSha,
    );
    if (!targets.length) return proposals;
    const ids = [...new Set(targets.map((p) => p.id))];
    const wsId = targets[0]!.workspaceId;
    const logs = await this.queryAll<{
      resource_id: string | null;
      metadata_json: unknown;
    }>(
      `SELECT resource_id, metadata_json FROM audit_logs WHERE workspace_id = ? AND action = 'proposal.rebase' AND resource_type = 'kb_proposal' AND resource_id IN (${ph(ids.length)}) ORDER BY created_at DESC, id DESC`,
      [wsId, ...ids],
    );
    const latestStatus = new Map<string, boolean>();
    for (const row of logs) {
      if (!row.resource_id) continue;
      const meta = M.asRecord(row.metadata_json);
      const sha =
        typeof meta.candidateCommitSha === "string"
          ? meta.candidateCommitSha
          : "";
      if (!sha) continue;
      const key = `${row.resource_id}\0${sha}`;
      if (latestStatus.has(key)) continue;
      if (typeof meta.dependenciesCurrent === "boolean") {
        latestStatus.set(key, meta.dependenciesCurrent);
      }
    }
    return proposals.map((p) => {
      if (!p.reverifiedAt || !p.candidateCommitSha) return p;
      const key = `${p.id}\0${p.candidateCommitSha}`;
      return latestStatus.get(key) === false ? { ...p, reverifiedAt: null } : p;
    });
  }
  async getKbProposal(kbId: string, id: string) {
    const r = await this.queryOne(
      "SELECT * FROM kb_proposals WHERE id = ? AND kb_id = ? LIMIT 1",
      [id, kbId],
    );
    if (!r) return null;
    const raw = M.parseJsonValue<unknown>(r.claim_ops_json);
    const [proposal] = await this.reconcileProposalReverified([
      M.mapKbProposal(r),
    ]);
    return {
      proposal: proposal!,
      claimOps: Array.isArray(raw) ? (raw as S.ClaimOperation[]) : null,
    };
  }
  async listKbProposals(kbId: string, o: P<"listKbProposals">[1]) {
    const conds = ["kb_id = ?"];
    const p: SqlParam[] = [kbId];
    if (o.status) {
      conds.push("status = ?");
      p.push(o.status);
    }
    if (o.path) {
      conds.push("path = ?");
      p.push(o.path);
    }
    this.pushLike(conds, p, ["path", "title", "summary"], o.q);
    const res = await this.page(
      "kb_proposals",
      conds.join(" AND "),
      p,
      "created_at DESC, id DESC",
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapKbProposal,
    );
    return {
      ...res,
      items: await this.reconcileProposalReverified(res.items),
    };
  }
  async updateKbProposalStatus(
    kbId: string,
    id: string,
    patch: P<"updateKbProposalStatus">[2],
  ) {
    const u: Record<string, SqlParam | undefined> = {
      status: patch.status,
      reviewer_user_id: patch.reviewerUserId,
      reviewer_email: patch.reviewerEmail,
      review_note: patch.reviewNote,
      applied_commit_sha: patch.appliedCommitSha,
      reviewed_at: patch.reviewedAt,
      updated_at: patch.updatedAt,
    };
    const row = await this.updRet(
      "kb_proposals",
      u,
      "id = ? AND kb_id = ? AND status = 'open'",
      [id, kbId],
    );
    return row ? M.mapKbProposal(row) : null;
  }
  async updateKbProposalRebase(
    kbId: string,
    id: string,
    patch: P<"updateKbProposalRebase">[2],
  ) {
    const u: Record<string, SqlParam | undefined> = {
      base_version_hash: patch.baseVersionHash,
      proposed_markdown: patch.proposedMarkdown,
      diff_text: patch.diffText,
      lint_warnings_json:
        patch.lintWarnings !== undefined ? js(patch.lintWarnings) : undefined,
      candidate_commit_sha: patch.candidateCommitSha,
      candidate_base_sha: patch.candidateBaseSha,
      rebased_from_sha: patch.rebasedFromSha,
      reverified_at: patch.reverifiedAt,
      updated_at: patch.updatedAt,
    };
    const row = await this.updRet(
      "kb_proposals",
      u,
      "id = ? AND kb_id = ? AND status = 'open'",
      [id, kbId],
      { jb: ["lint_warnings_json"] },
    );
    return row ? M.mapKbProposal(row) : null;
  }
  openProposalPaths(kbId: string) {
    return this.queryAll<{ path: string; id: string }>(
      "SELECT path,id FROM kb_proposals WHERE kb_id = ? AND status = 'open' ORDER BY created_at",
      [kbId],
    );
  }
  countOpenKbProposals(kbId: string) {
    return this.cnt("kb_proposals", "kb_id = ? AND status = 'open'", [kbId]);
  }

  updatePageReferences(
    kbId: string,
    paths: readonly string[],
    destination: string | null,
  ) {
    return this.inTx(async (tx) => {
      const values = [kbId, ...paths];
      const ids = ph(paths.length);
      const match = `kb_id = ? AND source_page IN (${ids})`;
      const patch = { source_page: destination };
      await this.upd("kb_requests", patch, match, values, { tx });
      await this.upd("kb_faqs", patch, match, values, { tx });
      await this.upd(
        "chat_feedback",
        { target_page: destination },
        `target_kb_id = ? AND target_page IN (${ids})`,
        values,
        { tx },
      );
    });
  }

  private saveScenarioEvaluationWith(
    { cases, ...run }: S.EvaluationRun & { id: string },
    tx?: SqlExec,
  ) {
    return this.ins(
      "scenario_evaluations",
      {
        id: run.id,
        kb_id: run.kbId,
        suite_id: run.suiteId ?? null,
        created_at: run.createdAt,
        summary: js(run),
        cases: js(cases),
      },
      { jb: ["summary", "cases"], tx },
    );
  }
  async saveScenarioEvaluation(run: S.EvaluationRun & { id: string }) {
    await this.saveScenarioEvaluationWith(run);
  }
  async getScenarioEvaluation(kbId: string, id: string) {
    const row = await this.queryOne(
      "SELECT suite_id, summary, cases FROM scenario_evaluations WHERE kb_id = ? AND id = ?",
      [kbId, id],
    );
    return row ? M.mapScenarioEvaluation(row) : null;
  }
  async listScenarioEvaluations(kbId: string, limit: number, offset: number) {
    const [total, items] = await Promise.all([
      this.cnt("scenario_evaluations", "kb_id = ?", [kbId]),
      this.queryAll(
        "SELECT suite_id, summary FROM scenario_evaluations WHERE kb_id = ? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
        [kbId, limit, offset],
      ),
    ]);
    return {
      total,
      items: items.map(M.mapScenarioEvaluationSummary),
    };
  }

  async upsertVerificationLedger(ledger: S.VerificationLedger) {
    await this.ins(
      "verification_ledgers",
      {
        id: ledger.id,
        kb_id: ledger.kbId,
        workspace_id: ledger.workspaceId,
        task_key: ledger.taskKey,
        scenario_path: ledger.scenarioPath ?? null,
        status: ledger.status,
        actor: ledger.actor,
        ledger_json: js(ledger),
        created_at: ledger.createdAt,
        updated_at: ledger.updatedAt,
      },
      {
        jb: ["ledger_json"],
        conflict: "id",
        noUp: ["kb_id", "workspace_id", "task_key", "actor", "created_at"],
      },
    );
    return ledger;
  }
  openVerificationLedgerAtomic(
    kbId: string,
    taskKey: string,
    buildNew: () => S.VerificationLedger,
    updateExisting?: (
      existing: S.VerificationLedger,
    ) => S.VerificationLedger | null,
  ) {
    return this.inTx(async (tx) => {
      const fresh = buildNew();
      const inserted = await tx.one(
        `INSERT INTO verification_ledgers (
           id, kb_id, workspace_id, task_key, scenario_path,
           status, actor, ledger_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?::text::jsonb, ?, ?)
         ON CONFLICT (kb_id, task_key) WHERE status = 'open' DO NOTHING
         RETURNING *`,
        [
          fresh.id,
          fresh.kbId,
          fresh.workspaceId,
          fresh.taskKey,
          fresh.scenarioPath ?? null,
          fresh.status,
          fresh.actor,
          js(fresh),
          fresh.createdAt,
          fresh.updatedAt,
        ],
      );
      if (inserted) return M.mapVerificationLedger(inserted);
      const curRow = await tx.one(
        "SELECT * FROM verification_ledgers WHERE kb_id = ? AND task_key = ? AND status = 'open' ORDER BY updated_at DESC, id DESC LIMIT 1 FOR UPDATE",
        [kbId, taskKey],
      );
      if (!curRow) return fresh;
      const existing = M.mapVerificationLedger(curRow);
      const next = updateExisting?.(existing);
      if (!next) return existing;
      const updated = await this.updRet(
        "verification_ledgers",
        {
          scenario_path: next.scenarioPath ?? null,
          status: next.status,
          ledger_json: js(next),
          updated_at: next.updatedAt,
        },
        "kb_id = ? AND id = ?",
        [kbId, existing.id],
        { jb: ["ledger_json"], tx },
      );
      return updated ? M.mapVerificationLedger(updated) : next;
    });
  }
  updateVerificationLedgerAtomic<R>(
    kbId: string,
    ledgerId: string,
    mutator: (
      current: S.VerificationLedger,
    ) =>
      | Promise<{ ledger: S.VerificationLedger; result: R }>
      | { ledger: S.VerificationLedger; result: R },
  ) {
    return this.inTx(async (tx) => {
      const row = await tx.one(
        "SELECT * FROM verification_ledgers WHERE kb_id = ? AND id = ? LIMIT 1 FOR UPDATE",
        [kbId, ledgerId],
      );
      if (!row) return null;
      const current = M.mapVerificationLedger(row);
      const { ledger, result } = await mutator(current);
      await this.upd(
        "verification_ledgers",
        {
          scenario_path: ledger.scenarioPath ?? null,
          status: ledger.status,
          ledger_json: js(ledger),
          updated_at: ledger.updatedAt,
        },
        "kb_id = ? AND id = ?",
        [kbId, ledgerId],
        { jb: ["ledger_json"], tx },
      );
      return result;
    });
  }
  getVerificationLedger(kbId: string, id: string) {
    return this.by(
      "verification_ledgers",
      "kb_id = ? AND id = ?",
      [kbId, id],
      M.mapVerificationLedger,
    );
  }
  findVerificationLedgerByTaskKey(
    kbId: string,
    taskKey: string,
    status?: S.VerificationLedgerStatus,
  ) {
    return this.by(
      "verification_ledgers",
      status
        ? "kb_id = ? AND task_key = ? AND status = ? ORDER BY updated_at DESC, id DESC"
        : "kb_id = ? AND task_key = ? ORDER BY updated_at DESC, id DESC",
      status ? [kbId, taskKey, status] : [kbId, taskKey],
      M.mapVerificationLedger,
    );
  }
  listVerificationLedgers(
    kbId: string,
    o: P<"listVerificationLedgers">[1] = {},
  ) {
    const conds = ["kb_id = ?"];
    const p: SqlParam[] = [kbId];
    if (o.status) {
      conds.push("status = ?");
      p.push(o.status);
    }
    if (o.taskKey) {
      conds.push("task_key = ?");
      p.push(o.taskKey);
    }
    if (o.scenarioPath) {
      conds.push("scenario_path = ?");
      p.push(o.scenarioPath);
    }
    this.pushLike(
      conds,
      p,
      ["task_key", "coalesce(scenario_path, '')", "actor"],
      o.q,
    );
    return this.page(
      "verification_ledgers",
      conds.join(" AND "),
      p,
      "updated_at DESC, id DESC",
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapVerificationLedger,
    );
  }

  async saveScenarioAudit(audit: S.ScenarioAuditRun) {
    await this.ins(
      "scenario_audits",
      {
        id: audit.id,
        kb_id: audit.kbId,
        trigger: audit.trigger,
        mode: audit.mode,
        status: audit.status,
        summary_json: js(audit.summary),
        findings_json: js(audit.findings),
        created_at: audit.createdAt,
      },
      { jb: ["summary_json", "findings_json"] },
    );
    return audit;
  }
  getScenarioAudit(kbId: string, id: string) {
    return this.by(
      "scenario_audits",
      "kb_id = ? AND id = ?",
      [kbId, id],
      M.mapScenarioAudit,
    );
  }
  listScenarioAudits(kbId: string, limit?: number, offset?: number) {
    return this.page(
      "scenario_audits",
      "kb_id = ?",
      [kbId],
      "created_at DESC, id DESC",
      M.clampLimit(limit),
      M.clampOffset(offset),
      M.mapScenarioAudit,
    );
  }

  private saveBenchmarkRunWith(run: S.BenchmarkRun, tx?: SqlExec) {
    const { tasks, ...summary } = run;
    return this.ins(
      "benchmark_runs",
      {
        id: run.id,
        kb_id: run.kbId,
        name: run.name,
        dataset_version: run.datasetVersion,
        sut_version: run.sutVersion,
        evaluator_version: run.evaluatorVersion,
        parent_run_id: run.parentRunId ?? null,
        suite_id: run.suiteId ?? null,
        created_at: run.createdAt,
        summary_json: js(summary),
        tasks_json: js(tasks),
      },
      { jb: ["summary_json", "tasks_json"], tx },
    );
  }
  async saveBenchmarkRun(run: S.BenchmarkRun) {
    await this.saveBenchmarkRunWith(run);
    return run;
  }
  getBenchmarkRun(kbId: string, id: string) {
    return this.by(
      "benchmark_runs",
      "kb_id = ? AND id = ?",
      [kbId, id],
      M.mapBenchmarkRun,
    );
  }
  async listBenchmarkRuns(kbId: string, limit?: number, offset?: number) {
    const lim = M.clampLimit(limit);
    const off = M.clampOffset(offset);
    const [total, rows] = await Promise.all([
      this.cnt("benchmark_runs", "kb_id = ?", [kbId]),
      this.queryAll(
        "SELECT id, kb_id, name, dataset_version, sut_version, evaluator_version, parent_run_id, suite_id, created_at, summary_json FROM benchmark_runs WHERE kb_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
        [kbId, lim, off],
      ),
    ]);
    return { total, items: rows.map(M.mapBenchmarkRunSummary) };
  }
  async saveEvalSuiteRunsAtomic(input: {
    routingRun?: S.EvaluationRun;
    benchmarkRun?: S.BenchmarkRun;
  }) {
    const { routingRun, benchmarkRun } = input;
    if (!routingRun && !benchmarkRun) return {};
    const routingWithId = routingRun
      ? (() => {
          if (!routingRun.id) {
            throw new Error(
              "EvaluationRun id is required to persist routingRun.",
            );
          }
          return { ...routingRun, id: routingRun.id };
        })()
      : undefined;
    await this.inTx(async (tx) => {
      if (routingWithId) {
        await this.saveScenarioEvaluationWith(routingWithId, tx);
      }
      if (benchmarkRun) {
        await this.saveBenchmarkRunWith(benchmarkRun, tx);
      }
    });
    return {
      ...(routingWithId ? { routingRun: routingWithId } : {}),
      ...(benchmarkRun ? { benchmarkRun } : {}),
    };
  }

  async createEvalSuite(suite: S.EvalSuite) {
    await this.ins(
      "eval_suites",
      {
        id: suite.id,
        workspace_id: suite.workspaceId,
        kb_id: suite.kbId,
        name: suite.name,
        kind: suite.kind,
        dataset_version: suite.datasetVersion,
        generated_from_revision_sha: suite.generatedFromRevisionSha,
        suite_json: js(suite),
        created_by: suite.createdBy,
        created_at: suite.createdAt,
      },
      { jb: ["suite_json"] },
    );
    return suite;
  }
  async listEvalSuites(kbId: string, o: T.SqlPaginationOptions) {
    const conds = ["kb_id = ?"];
    const params: SqlParam[] = [kbId];
    this.pushLike(
      conds,
      params,
      [
        "name",
        "dataset_version",
        "kind",
        "generated_from_revision_sha",
        "coalesce(suite_json->>'description', '')",
      ],
      o.q,
    );
    const where = conds.join(" AND ");
    const col = o.sortBy === "name" ? "name" : "created_at";
    const dir = o.sortOrder === "asc" ? "ASC" : "DESC";
    const lim = M.clampLimit(o.limit);
    const off = M.clampOffset(o.offset);
    const [total, rows] = await Promise.all([
      this.cnt("eval_suites", where, params),
      this.queryAll(
        `SELECT
           id, workspace_id, kb_id, name, kind, dataset_version,
           generated_from_revision_sha, created_by, created_at,
           suite_json->>'description' AS description,
           COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(suite_json->'routingCases') = 'array' THEN suite_json->'routingCases' ELSE '[]'::jsonb END), 0) AS routing_case_count,
           COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(suite_json->'benchmarkTasks') = 'array' THEN suite_json->'benchmarkTasks' ELSE '[]'::jsonb END), 0) AS benchmark_task_count,
           COALESCE((suite_json->>'positiveCount')::integer, 0) AS positive_count,
           COALESCE((suite_json->>'abstentionCount')::integer, 0) AS abstention_count,
           COALESCE((suite_json->'leakageReport'->>'passed')::boolean, false) AS leakage_passed,
           COALESCE((
             SELECT count(*)
             FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(suite_json->'leakageReport'->'findings') = 'array'
                 THEN suite_json->'leakageReport'->'findings'
                 ELSE '[]'::jsonb
               END
             ) AS f
             WHERE f->>'severity' = 'error'
           ), 0) AS leakage_error_count,
           suite_json->'provenance' AS provenance_json
         FROM eval_suites
         WHERE ${where}
         ORDER BY ${col} ${dir}, id ${dir}
         LIMIT ? OFFSET ?`,
        [...params, lim, off],
      ),
    ]);
    return { items: rows.map(M.mapEvalSuiteSummary), total };
  }
  getEvalSuite(kbId: string, suiteId: string) {
    return this.by(
      "eval_suites",
      "kb_id = ? AND id = ?",
      [kbId, suiteId],
      M.mapEvalSuite,
    );
  }
  async deleteEvalSuiteIfUnreferenced(kbId: string, suiteId: string) {
    try {
      return await this.inTx(async (tx) => {
        const suite = await tx.one<{ id: string }>(
          "SELECT id FROM eval_suites WHERE kb_id = ? AND id = ? FOR UPDATE",
          [kbId, suiteId],
        );
        if (!suite) return { status: "not_found" as const };
        const refs = await tx.all<{ id: string }>(
          "SELECT id FROM external_sync_connections WHERE kb_id = ? AND auto_eval_suite_id = ? ORDER BY id ASC FOR SHARE",
          [kbId, suiteId],
        );
        if (refs.length > 0) {
          return {
            status: "referenced" as const,
            connectionIds: refs.map((r) => r.id),
          };
        }
        const deleted = await tx.all<{ id: string }>(
          "DELETE FROM eval_suites WHERE kb_id = ? AND id = ? RETURNING id",
          [kbId, suiteId],
        );
        return {
          status:
            deleted.length > 0 ? ("deleted" as const) : ("not_found" as const),
        };
      });
    } catch (error) {
      let cur: unknown = error;
      let isFk = false;
      while (typeof cur === "object" && cur !== null) {
        const { code, errno, cause } = cur as Record<string, unknown>;
        if (errno === "23503" || code === "23503") {
          isFk = true;
          break;
        }
        cur = cause;
      }
      if (!isFk) throw error;
      const refs = await this.queryAll<{ id: string }>(
        "SELECT id FROM external_sync_connections WHERE kb_id = ? AND auto_eval_suite_id = ? ORDER BY id ASC",
        [kbId, suiteId],
      );
      return {
        status: "referenced" as const,
        connectionIds: refs.map((r) => r.id),
      };
    }
  }

  async createKnowledgeRequest(request: S.KnowledgeRequest, requester: string) {
    await this.ins(
      "kb_requests",
      this.pickRow(request, "id kbId question createdAt updatedAt", {
        requester,
      }),
    );
  }

  getKnowledgeRequest(kbId: string, id: string, requester?: string) {
    return this.by(
      "kb_requests",
      requester !== undefined
        ? "kb_id = ? AND id = ? AND requester = ?"
        : "kb_id = ? AND id = ?",
      requester !== undefined ? [kbId, id, requester] : [kbId, id],
      M.mapKnowledgeRequest,
    );
  }

  listKnowledgeRequests(kbId: string, o: P<"listKnowledgeRequests">[1]) {
    const clauses = ["kb_id = ?"];
    const args: SqlParam[] = [kbId];
    if (o.requester) {
      clauses.push("requester = ?");
      args.push(o.requester);
    }
    if (o.status)
      clauses.push(
        o.status === "open" ? "answer IS NULL" : "answer IS NOT NULL",
      );
    this.pushLike(clauses, args, ["question", "answer"], o.q);
    return this.page(
      "kb_requests",
      clauses.join(" AND "),
      args,
      "created_at DESC, id DESC",
      M.clampLimit(o.limit),
      M.clampOffset(o.offset),
      M.mapKnowledgeRequest,
    );
  }

  async replyToRequest(kbId: string, id: string, input: S.ReplyToRequestInput) {
    const row = await this.queryOne(
      "UPDATE kb_requests SET answer = ?, source_page = ?, updated_at = ? WHERE kb_id = ? AND id = ? AND answer IS NULL RETURNING *",
      [
        input.answer,
        input.sourcePage ?? null,
        new Date().toISOString(),
        kbId,
        id,
      ],
    );
    return row ? M.mapKnowledgeRequest(row) : null;
  }

  async createKbFaq(f: S.KbFaq) {
    await this.ins(
      "kb_faqs",
      this.pickRow(f, C.faq, {
        similar_questions_json: js(f.similarQuestions),
        tags_json: js(f.tags),
      }),
      { jb: ["similar_questions_json", "tags_json"] },
    );
    return (await this.getKbFaq(f.kbId, f.id)) ?? f;
  }
  getKbFaq(kbId: string, id: string) {
    return this.by("kb_faqs", "kb_id = ? AND id = ?", [kbId, id], M.mapKbFaq);
  }
  listKbFaqs(p: P<"listKbFaqs">[0]) {
    const page = Math.max(1, Math.trunc(p.page ?? 1));
    const size = M.clampLimit(p.pageSize);
    const conds = ["kb_id = ?"];
    const vals: SqlParam[] = [p.kbId];
    if (p.enabledOnly) {
      conds.push("enabled = ?");
      vals.push(true);
    }
    this.pushLike(
      conds,
      vals,
      [
        "question",
        "similar_questions_json::text",
        "answer",
        "tags_json::text",
        "coalesce(source_page, '')",
      ],
      p.q,
    );
    return this.page(
      "kb_faqs",
      conds.join(" AND "),
      vals,
      "updated_at DESC, created_at DESC, id DESC",
      size,
      (page - 1) * size,
      M.mapKbFaq,
    );
  }
  async updateKbFaq(kbId: string, id: string, patch: Partial<S.KbFaq>) {
    const row = await this.updRet(
      "kb_faqs",
      {
        updated_at: patch.updatedAt ?? new Date().toISOString(),
        question: patch.question,
        similar_questions_json:
          patch.similarQuestions !== undefined
            ? js(patch.similarQuestions)
            : undefined,
        answer: patch.answer,
        source_page:
          patch.sourcePage !== undefined
            ? (patch.sourcePage ?? null)
            : undefined,
        tags_json: patch.tags !== undefined ? js(patch.tags) : undefined,
        enabled: patch.enabled,
        hit_count: patch.hitCount,
        created_by:
          patch.createdBy !== undefined ? (patch.createdBy ?? null) : undefined,
      },
      "kb_id = ? AND id = ?",
      [kbId, id],
      { jb: ["similar_questions_json", "tags_json"] },
    );
    return row ? M.mapKbFaq(row) : null;
  }
  deleteKbFaq(kbId: string, id: string) {
    return this.del("kb_faqs", "kb_id = ? AND id = ?", [kbId, id]);
  }
  incrementKbFaqHit(kbId: string, id: string) {
    return this.execSql(
      "UPDATE kb_faqs SET hit_count = hit_count + 1 WHERE kb_id = ? AND id = ?",
      [kbId, id],
    );
  }
  listEnabledKbFaqsForSearch(kbIds: readonly string[]) {
    if (kbIds.length === 0) return Promise.resolve([]);
    return this.listBy(
      "kb_faqs",
      `WHERE kb_id IN (${ph(kbIds.length)}) AND enabled = ? ORDER BY hit_count DESC, updated_at DESC`,
      [...kbIds, true],
      M.mapKbFaq,
    );
  }

  recordUsageEvent(e: T.UsageEventRecord) {
    const inp = Math.max(0, Math.trunc(e.inputTokens));
    const out = Math.max(0, Math.trunc(e.outputTokens));
    return this.ins(
      "usage_events",
      {
        id: e.id,
        workspace_id: e.workspaceId,
        kb_id: e.kbId ?? null,
        kind: e.kind,
        model: e.model ?? null,
        input_tokens: inp,
        output_tokens: out,
        total_tokens:
          e.totalTokens !== undefined
            ? Math.max(0, Math.trunc(e.totalTokens))
            : inp + out,
        metadata_json: js(e.metadata ?? {}),
        created_at: e.createdAt,
      },
      { jb: ["metadata_json"] },
    );
  }
  async getWorkspaceUsageSummary(p: P<"getWorkspaceUsageSummary">[0]) {
    const [kindRows, kbRows] = await Promise.all([
      this.queryAll(
        "SELECT kind, count(*) AS count, coalesce(sum(input_tokens), 0) AS input_tokens, coalesce(sum(output_tokens), 0) AS output_tokens, coalesce(sum(total_tokens), 0) AS total_tokens FROM usage_events WHERE workspace_id = ? AND created_at >= ? GROUP BY kind",
        [p.workspaceId, p.sinceIso],
      ),
      this.queryAll(
        "SELECT kb_id, count(*) AS total_events, coalesce(sum(total_tokens), 0) AS total_tokens FROM usage_events WHERE workspace_id = ? AND created_at >= ? AND kb_id IS NOT NULL GROUP BY kb_id ORDER BY coalesce(sum(total_tokens), 0) DESC, kb_id ASC",
        [p.workspaceId, p.sinceIso],
      ),
    ]);
    return M.buildWorkspaceUsageSummary(p, kindRows, kbRows);
  }
  checkWorkspaceTokenQuotaSerialized(
    p: P<"checkWorkspaceTokenQuotaSerialized">[0],
  ) {
    return this.inTx(async (tx) => {
      await tx.run("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", [
        `ws-quota:${p.workspaceId}`,
      ]);
      const kindRows = await tx.all(
        "SELECT kind, count(*) AS count, coalesce(sum(input_tokens), 0) AS input_tokens, coalesce(sum(output_tokens), 0) AS output_tokens, coalesce(sum(total_tokens), 0) AS total_tokens FROM usage_events WHERE workspace_id = ? AND created_at >= ? GROUP BY kind",
        [p.workspaceId, p.sinceIso],
      );
      const kbRows = await tx.all(
        "SELECT kb_id, count(*) AS total_events, coalesce(sum(total_tokens), 0) AS total_tokens FROM usage_events WHERE workspace_id = ? AND created_at >= ? AND kb_id IS NOT NULL GROUP BY kb_id ORDER BY coalesce(sum(total_tokens), 0) DESC, kb_id ASC",
        [p.workspaceId, p.sinceIso],
      );
      return M.buildWorkspaceUsageSummary(p, kindRows, kbRows);
    });
  }

  claimIdempotencyKey(p: P<"claimIdempotencyKey">[0]) {
    const safeLock = Math.max(5, Math.min(300, Math.trunc(p.lockSec)));
    const safeTtl = Math.max(10, Math.min(86_400 * 7, Math.trunc(p.ttlSec)));
    return this.inTx(async (tx): Promise<T.IdempotencyClaimResult> => {
      await tx.run(
        "DELETE FROM idempotency_keys WHERE scope = ? AND path = ? AND idempotency_key = ? AND expires_at <= now()",
        [p.scope, p.path, p.key],
      );
      const inserted = await tx.one(
        `INSERT INTO idempotency_keys (
           scope, path, idempotency_key, fingerprint,
           locked_until, expires_at
         ) VALUES (
           ?, ?, ?, ?,
           now() + (?::integer * interval '1 second'),
           now() + (?::integer * interval '1 second')
         )
         ON CONFLICT (scope, path, idempotency_key) DO NOTHING
         RETURNING idempotency_key`,
        [p.scope, p.path, p.key, p.fingerprint, safeLock, safeTtl],
      );
      if (inserted) return { state: "claimed" };
      const existing = await tx.one<{
        fingerprint: string;
        status: number | null;
        content_type: string | null;
        response_body: string | null;
        lock_expired: boolean;
      }>(
        `SELECT fingerprint, status, content_type, response_body,
                (locked_until <= now()) AS lock_expired
         FROM idempotency_keys
         WHERE scope = ? AND path = ? AND idempotency_key = ?
         FOR UPDATE`,
        [p.scope, p.path, p.key],
      );
      if (!existing) return { state: "in_progress" };
      if (existing.fingerprint !== p.fingerprint) {
        return { state: "conflict" };
      }
      if (existing.status !== null) {
        return {
          state: "replay",
          status: Number(existing.status),
          contentType: existing.content_type ?? "application/json",
          body: existing.response_body ?? "",
        };
      }
      if (existing.lock_expired) {
        await tx.run(
          `UPDATE idempotency_keys
           SET locked_until = now() + (?::integer * interval '1 second'),
               expires_at = now() + (?::integer * interval '1 second')
           WHERE scope = ? AND path = ? AND idempotency_key = ? AND status IS NULL`,
          [safeLock, safeTtl, p.scope, p.path, p.key],
        );
        return { state: "claimed" };
      }
      return { state: "in_progress" };
    });
  }
  async completeIdempotencyKey(p: P<"completeIdempotencyKey">[0]) {
    const safeTtl = Math.max(10, Math.min(86_400 * 7, Math.trunc(p.ttlSec)));
    await this.execSql(
      `UPDATE idempotency_keys
       SET status = ?,
           content_type = ?,
           response_body = ?,
           locked_until = now(),
           expires_at = now() + (?::integer * interval '1 second')
       WHERE scope = ? AND path = ? AND idempotency_key = ? AND fingerprint = ?`,
      [
        p.status,
        p.contentType,
        p.body,
        safeTtl,
        p.scope,
        p.path,
        p.key,
        p.fingerprint,
      ],
    );
  }
  async releaseIdempotencyKey(p: P<"releaseIdempotencyKey">[0]) {
    await this.execSql(
      "DELETE FROM idempotency_keys WHERE scope = ? AND path = ? AND idempotency_key = ? AND fingerprint = ? AND status IS NULL",
      [p.scope, p.path, p.key, p.fingerprint],
    );
  }

  recordComputationReceiptImmutable(receipt: S.ComputationReceiptRecord) {
    const serializedResult =
      receipt.resultValue !== undefined ? js(receipt.resultValue) : undefined;
    return this.inTx(async (tx) => {
      const inserted = await tx.one(
        `INSERT INTO attested_computation_receipts (
           id, workspace_id, kb_id, runtime, job_id, page_path,
           computation_digest, contract_digest, executed_artifact,
           bound_parameters_json, status, receipt_fields_json, result_json,
           result_hash, executed_at, executor_actor, job_log_url,
           payload_sha256, created_at
         ) VALUES (
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?,
           ?::text::jsonb, ?, ?::text::jsonb, ?::text::jsonb,
           ?, ?, ?, ?,
           ?, ?
         )
         ON CONFLICT (kb_id, runtime, job_id) DO NOTHING
         RETURNING *, result_json::text AS result_json_text`,
        [
          receipt.id,
          receipt.workspaceId,
          receipt.kbId,
          receipt.runtime,
          receipt.jobId,
          receipt.pagePath ?? null,
          receipt.computationDigest ?? null,
          receipt.contractDigest ?? null,
          receipt.executedArtifact,
          js(receipt.boundParameters),
          receipt.status,
          js(receipt.receiptFields),
          serializedResult ?? null,
          receipt.resultHash ?? null,
          receipt.executedAt,
          receipt.executorActor,
          receipt.jobLogUrl ?? null,
          receipt.payloadSha256,
          receipt.createdAt,
        ],
      );
      if (inserted) {
        return {
          status: "inserted" as const,
          receipt: M.mapComputationReceipt(inserted),
        };
      }
      const existing = await tx.one(
        "SELECT *, result_json::text AS result_json_text FROM attested_computation_receipts WHERE kb_id = ? AND runtime = ? AND job_id = ? LIMIT 1",
        [receipt.kbId, receipt.runtime, receipt.jobId],
      );
      if (!existing) {
        throw new Error(
          `Existing computation receipt vanished for (${receipt.kbId}, ${receipt.runtime}, ${receipt.jobId}).`,
        );
      }
      const mapped = M.mapComputationReceipt(existing);
      return {
        status:
          mapped.payloadSha256 === receipt.payloadSha256
            ? ("deduplicated" as const)
            : ("conflict" as const),
        receipt: mapped,
      };
    });
  }

  getComputationReceipt(kbId: string, runtime: string, jobId: string) {
    return this.one(
      "SELECT *, result_json::text AS result_json_text FROM attested_computation_receipts WHERE kb_id = ? AND runtime = ? AND job_id = ? LIMIT 1",
      [kbId, runtime, jobId],
      M.mapComputationReceipt,
    );
  }

  async upsertComputationApproval(approval: S.ComputationApprovalRecord) {
    const row = await this.queryOne(
      `INSERT INTO attested_computation_approvals (
         id, workspace_id, kb_id, page_path, revision_sha,
         contract_digest, computation_digest, approved_by, approved_at, note
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (kb_id, page_path, contract_digest, computation_digest) DO UPDATE SET
         revision_sha = excluded.revision_sha,
         approved_by = excluded.approved_by,
         approved_at = excluded.approved_at,
         note = excluded.note
       RETURNING *`,
      [
        approval.id,
        approval.workspaceId,
        approval.kbId,
        approval.pagePath,
        approval.revisionSha,
        approval.contractDigest,
        approval.computationDigest,
        approval.approvedBy,
        approval.approvedAt,
        approval.note ?? null,
      ],
    );
    return row ? M.mapComputationApproval(row) : approval;
  }

  getComputationApproval(
    kbId: string,
    pagePath: string,
    contractDigest: string,
    computationDigest: string,
  ) {
    return this.by(
      "attested_computation_approvals",
      "kb_id = ? AND page_path = ? AND contract_digest = ? AND computation_digest = ?",
      [kbId, pagePath, contractDigest, computationDigest],
      M.mapComputationApproval,
    );
  }

  listComputationApprovals(kbId: string) {
    return this.listBy(
      "attested_computation_approvals",
      "WHERE kb_id = ? ORDER BY approved_at DESC, id DESC",
      [kbId],
      M.mapComputationApproval,
    );
  }
}
