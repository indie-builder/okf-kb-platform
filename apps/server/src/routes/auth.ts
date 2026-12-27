import * as S from "@okf-kb/shared";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore } from "../db/types.js";
import { getRequestContext } from "../lib/context.js";
import type { Logger } from "../lib/logger.js";
import { buildPaginationMeta } from "../lib/pagination.js";
import * as A from "../services/auth.js";
import * as E from "../services/errors.js";
import * as P from "../services/permissions.js";
import * as H from "./helpers.js";

export interface AuthRouteDeps {
  db: DatabaseStore;
  config: ServerConfig;
  authService: A.AuthService;
  logger: Logger;
}

const REVOKE_ERR = "Only authenticated user sessions can revoke sessions.";
const PASS_ERR =
  "Only authenticated user sessions can change account password.";

export function createAuthRoutes(deps: AuthRouteDeps) {
  const { db, config, authService: auth, logger } = deps;
  const r = H.createRouter();
  const authMw = A.createAuthMiddleware(auth);
  const rateLimit = A.createAuthRateLimitMiddleware(auth);
  const nowIso = () => new Date().toISOString();
  const authOn = (
    m: "get" | "post" | "patch" | "delete",
    path: string,
    fn: (c: H.Ctx, pr: A.AuthPrincipal) => unknown,
  ) => r[m](path, authMw, async (c) => c.json(await fn(c, H.principalOf(c))));
  const mkSession = (
    c: H.Ctx,
    userId: string,
    clientType: "web" | "cli" = "web",
  ) =>
    auth.createSession({
      userId,
      clientType,
      userAgent: c.req.header("user-agent") ?? null,
      ipAddress: auth.extractClientIp(c.req.raw),
    });
  const issueWeb = async (c: H.Ctx, userId: string) => {
    const s = await mkSession(c, userId);
    auth.setSessionCookie(c, s.rawToken, s.maxAgeSec);
  };
  const audit = (c: H.Ctx, u: S.User, row: Record<string, unknown>) => {
    const rq = getRequestContext();
    return db.createAuditLog({
      id: H.shortId("aud"),
      actorKeyId: null,
      actorUserId: u.id,
      actorEmail: u.email,
      authType: "session",
      requestId: c.get("requestId") ?? rq?.requestId ?? null,
      traceId: c.get("traceId") ?? rq?.traceId ?? null,
      ...row,
    } as Parameters<DatabaseStore["createAuditLog"]>[0]);
  };
  const loadInvite = async (token: string) => {
    const rec = await db.getWorkspaceInvitationByTokenHash(
      auth.hashToken(token),
    );
    if (!rec) throw E.notFound("Invitation not found.");
    const inv = rec.invitation;
    if (
      inv.revokedAt ||
      inv.acceptedAt ||
      Date.parse(inv.expiresAt) <= Date.now()
    )
      throw E.conflict("Invitation is expired, revoked, or already accepted.");
    const workspace = await db.getWorkspace(inv.workspaceId);
    if (!workspace) throw E.notFound("Workspace not found.");
    return { inv, workspace };
  };

  r.get("/auth/status", async (c) => c.json(await auth.getStatus()));
  r.post("/auth/setup", rateLimit, async (c) => {
    const d = await H.parseBody(c, S.SetupInputSchema);
    const now = nowIso();
    const u = mkUser(d.email, d.name, "platform_admin", now);
    const nm = d.workspaceName?.trim() || A.DEFAULT_WORKSPACE_NAME;
    const ws = mkWs(A.DEFAULT_WORKSPACE_ID, A.DEFAULT_WORKSPACE_SLUG, nm, now);
    const { user, workspace } = await db.completeFirstRunSetup({
      user: u,
      passwordHash: await auth.hashPassword(d.password),
      workspace: ws,
      member: mkMem(ws.id, u, "owner", now),
      replacePlaceholderUserId: A.DEFAULT_OWNER_USER_ID,
    });
    await issueWeb(c, user.id);
    const workspaceId = workspace.id;
    await audit(c, user, {
      workspaceId,
      actorRole: "owner",
      action: "auth.setup",
      resourceType: "user",
      resourceId: user.id,
      metadata: { workspaceId },
      createdAt: now,
    });
    logger.info("auth.setup", {
      userId: user.id,
      email: user.email,
      workspaceId,
    });
    return c.json({ user, workspace }, 201);
  });
  r.post("/auth/login", rateLimit, async (c) => {
    const d = await H.parseBody(c, S.LoginInputSchema);
    const email = d.email.trim().toLowerCase();
    const clientType = d.clientType ?? "web";
    const base = { email, ip: auth.extractClientIp(c.req.raw) };
    const locked = (sec: number): never => {
      c.header("Retry-After", String(sec));
      throw E.tooManyRequests(
        `Too many failed login attempts. Retry after ${sec}s.`,
      );
    };
    const lock = await auth.checkEmailLockout(email);
    if (lock.locked) {
      const { retryAfterSec } = lock;
      logger.warn("auth.login_locked", { ...base, retryAfterSec });
      locked(retryAfterSec);
    }
    const fail = async (reason: string, userId?: string): Promise<never> => {
      const f = await auth.recordLoginFailure(email);
      const ev = f.locked ? "auth.login_locked" : "auth.login_failed";
      const meta = H.compact({ ...base, userId, reason, attempts: f.attempts });
      logger.warn(ev, meta);
      if (f.locked) locked(f.retryAfterSec);
      throw E.unauthorized("Invalid email or password.");
    };
    const rec = await db.getUserByEmail(email);
    if (!rec?.passwordHash) {
      await auth.verifyDummyPassword(d.password);
      return fail("invalid_credentials");
    }
    const uid = rec.user.id;
    if (!(await auth.verifyPassword(d.password, rec.passwordHash)))
      return fail("invalid_password", uid);
    if (rec.user.status !== "active") {
      const m = { ...base, userId: uid, reason: "account_disabled" };
      logger.warn("auth.login_failed", m);
      throw E.forbidden("User account is disabled.");
    }
    await auth.resetLoginFailures(email);
    const now = nowIso();
    const upd = await db.updateUser(uid, { lastLoginAt: now, updatedAt: now });
    const user = upd?.user ?? rec.user;
    const s = await mkSession(c, user.id, clientType);
    const pr = {
      kind: "session" as const,
      systemRole: user.systemRole,
      userId: user.id,
    };
    const workspaces = await resolveWs(db, pr);
    const log = {
      userId: user.id,
      email: user.email,
      clientType,
      sessionId: s.session.id,
    };
    logger.info("auth.login", log);
    if (clientType === "cli")
      return c.json({ token: s.rawToken, user, workspaces });
    auth.setSessionCookie(c, s.rawToken, s.maxAgeSec);
    return c.json({ user, workspaces });
  });
  r.post("/auth/register", rateLimit, async (c) => {
    if (config.authRegistrationMode !== "open")
      throw E.forbidden("Public registration is disabled.");
    const d = await H.parseBody(c, S.RegisterInputSchema);
    const email = d.email.trim().toLowerCase();
    if (await db.getUserByEmail(email))
      throw E.conflict("An account with this email already exists.");
    const now = nowIso();
    const name = d.name.trim();
    const u = mkUser(email, name, "user", now);
    const slug = `${slugify(name, "workspace")}-${H.uid(6)}`;
    const ws = mkWs(H.shortId("ws", 12), slug, `${name}'s Workspace`, now);
    const { user, workspace } = await db.registerUserWithWorkspace({
      user: u,
      passwordHash: await auth.hashPassword(d.password),
      workspace: ws,
      member: mkMem(ws.id, u, "owner", now),
    });
    await issueWeb(c, user.id);
    const log = {
      userId: user.id,
      email: user.email,
      workspaceId: workspace.id,
    };
    logger.info("auth.register", log);
    return c.json({ user, workspace }, 201);
  });
  r.get("/auth/invitations/:token", async (c) => {
    const { inv, workspace } = await loadInvite(c.req.param("token"));
    const existing = await db.getUserByEmail(inv.email);
    return c.json({
      workspaceName: workspace.name,
      role: inv.role,
      emailMasked: maskEmail(inv.email),
      expiresAt: inv.expiresAt,
      userExists: Boolean(existing?.passwordHash),
    });
  });
  r.post("/auth/invitations/:token/accept", rateLimit, async (c) => {
    const d = await H.parseBody(c, S.AcceptInvitationInputSchema, true);
    const { inv, workspace } = await loadInvite(c.req.param("token"));
    const hdr = auth.extractRawApiKey(c.req.raw);
    const isHdr = Boolean(hdr?.startsWith(A.SESSION_TOKEN_PREFIX));
    const tok = isHdr ? hdr : auth.extractSessionCookie(c.req.raw);
    const sess = tok
      ? await auth.validateSessionToken(tok).catch(() => null)
      : null;
    const usedCookie = Boolean(!isHdr && sess);
    const now = nowIso();
    const email = inv.email.trim().toLowerCase();
    const existing = await db.getUserByEmail(email);
    let target: S.User;
    let passwordHash: string | undefined;
    if (existing?.passwordHash) {
      if (existing.user.status !== "active")
        throw E.forbidden("User account is disabled.");
      if (sess?.user.email.toLowerCase() === email) {
        if (usedCookie) auth.assertCsrfForCookieMutation(c.req.raw);
      } else if (d.password) {
        if (!(await auth.verifyPassword(d.password, existing.passwordHash)))
          throw E.unauthorized("Invalid password.");
      } else
        throw E.unauthorized(
          "Sign in as the invited account or provide your password to accept this invitation.",
        );
      target = existing.user;
    } else {
      if (!d.password)
        throw E.badRequest("Password is required to accept this invitation.");
      const name = d.name?.trim() || existing?.user.name?.trim();
      if (!name)
        throw E.badRequest("Name is required to accept this invitation.");
      passwordHash = await auth.hashPassword(d.password);
      target = existing
        ? {
            ...existing.user,
            name,
            status: "active",
            lastLoginAt: now,
            updatedAt: now,
          }
        : mkUser(email, name, "user", now);
    }
    const member = mkMem(workspace.id, target, inv.role, now);
    const payload = H.compact({
      invitationId: inv.id,
      user: target,
      passwordHash,
      isNewUser: !existing,
      activateExistingUser: Boolean(existing && passwordHash),
      member,
      acceptedAt: now,
    });
    const { user, member: m } = await db.acceptWorkspaceInvitation(payload);
    if (!usedCookie || sess?.user.id !== user.id) await issueWeb(c, user.id);
    const metadata = { email: user.email, role: m.role, memberId: m.id };
    await audit(c, user, {
      workspaceId: workspace.id,
      actorRole: m.role,
      action: "member.invite_accept",
      resourceType: "workspace_invitation",
      resourceId: inv.id,
      metadata,
      createdAt: now,
    });
    return c.json({ user, workspace, member: m });
  });
  authOn("get", "/auth/me", async (_c, pr) => {
    const principal: S.AuthPrincipalInfo = {
      kind: pr.kind,
      systemRole: pr.systemRole,
      ...(pr.apiKeyId ? { apiKeyId: pr.apiKeyId } : {}),
      ...(pr.kind === "api_key"
        ? {
            scopes: pr.allowedScopes ? [...pr.allowedScopes] : null,
            allowedKbIds: pr.allowedKbIds ? [...pr.allowedKbIds] : null,
          }
        : {}),
    };
    const isUsr =
      (pr.kind === "session" || pr.kind === "dev_fallback") && pr.userId;
    const user = isUsr
      ? ((await db.getUserById(pr.userId!))?.user ?? null)
      : null;
    return { principal, user, workspaces: await resolveWs(db, pr) };
  });
  authOn("post", "/auth/logout", async (c, pr) => {
    if (pr.sessionId) {
      await auth.revokeSession(pr.sessionId, pr.userId);
      const { userId, sessionId } = pr;
      logger.info("auth.logout", { userId, sessionId });
    }
    auth.clearSessionCookie(c);
    return { ok: true };
  });
  authOn("post", "/auth/logout-all", async (c, pr) => {
    const s = reqSess(pr, REVOKE_ERR);
    const revokedCount = await auth.revokeAllUserSessions(s.userId);
    auth.clearSessionCookie(c);
    logger.info("auth.logout_all", { userId: s.userId, revokedCount });
    return { revokedCount };
  });
  authOn("get", "/auth/sessions", async (_c, pr) => {
    if (pr.kind === "api_key")
      throw E.forbidden("API keys cannot list user sessions.");
    if (pr.kind !== "session" || !pr.userId) return { sessions: [] };
    const rows = await db.listUserSessions(pr.userId);
    const sessions = rows.map((s) => ({
      id: s.id,
      clientType: s.clientType,
      userAgent: s.userAgent,
      ipAddress: s.ipAddress,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
      createdAt: s.createdAt,
      current: s.id === pr.sessionId,
    }));
    return { sessions };
  });
  authOn("delete", "/auth/sessions/:sessionId", async (c, pr) => {
    const s = reqSess(pr, REVOKE_ERR);
    const sid = H.p(c, "sessionId");
    if (!(await auth.revokeSession(sid, s.userId)))
      throw E.notFound(`Session "${sid}" not found.`);
    if (sid === s.sessionId) auth.clearSessionCookie(c);
    return { revoked: true };
  });
  authOn("patch", "/users/me", async (c, pr) => {
    if ((pr.kind !== "session" && pr.kind !== "dev_fallback") || !pr.userId)
      throw E.forbidden("Only user sessions can update user profile.");
    const d = await H.parseBody(c, S.UpdateProfileInputSchema);
    const patch = H.compact({
      name: d.name?.trim(),
      avatarUrl: d.avatarUrl,
      updatedAt: nowIso(),
    });
    const u = await db.updateUser(pr.userId, patch);
    if (!u) throw E.notFound("User not found.");
    return { user: u.user };
  });
  authOn("post", "/users/me/password", async (c, pr) => {
    const s = reqSess(pr, PASS_ERR);
    const d = await H.parseBody(c, S.ChangePasswordInputSchema);
    const rec = await db.getUserById(s.userId);
    if (!rec) throw E.notFound("User not found.");
    if (!rec.passwordHash)
      throw E.badRequest("Account does not have a local password configured.");
    if (!(await auth.verifyPassword(d.currentPassword, rec.passwordHash)))
      throw E.unauthorized("Current password is incorrect.");
    const passwordHash = await auth.hashPassword(d.newPassword);
    await db.updateUser(s.userId, { passwordHash, updatedAt: nowIso() });
    const n = await auth.revokeAllUserSessions(s.userId, s.sessionId);
    const log = { userId: s.userId, revokedOtherSessions: n };
    logger.info("auth.password_change", log);
    return { ok: true };
  });
  authOn("get", "/admin/users", async (c, pr) => {
    assertAdmin(pr);
    const q = H.pq(c, { sortBy: "createdAt" });
    const res = await db.listUsers({ ...q, limit: q.pageSize });
    const pagination = buildPaginationMeta(res.total, q.offset, q.pageSize);
    return { users: res.items, pagination };
  });
  authOn("patch", "/admin/users/:userId", async (c, pr) => {
    assertAdmin(pr);
    const d = await H.parseBody(c, S.AdminUpdateUserInputSchema);
    const id = H.p(c, "userId");
    const patch = H.compact({
      status: d.status,
      systemRole: d.systemRole,
      updatedAt: nowIso(),
    });
    const u = await db.updateUserAdminSafe(id, patch);
    if (!u) throw E.notFound(`User "${id}" not found.`);
    if (d.status === "disabled") await auth.revokeAllUserSessions(id);
    const base = { actorUserId: pr.userId, targetUserId: id };
    if (d.status !== undefined)
      logger.info("admin.user_status_update", { ...base, status: u.status });
    if (d.systemRole !== undefined) {
      const m = { ...base, systemRole: u.systemRole };
      logger.info("admin.user_role_update", m);
    }
    return { user: u };
  });
  return r;
}

const reqSess = (pr: A.AuthPrincipal, msg: string) => {
  if (pr.kind !== "session" || !pr.userId) throw E.forbidden(msg);
  return { ...pr, userId: pr.userId };
};
const mkWs = (id: string, slug: string, name: string, t: string) => ({
  id,
  slug,
  name,
  createdAt: t,
  updatedAt: t,
});
const mkUser = (
  email: string,
  name: string,
  systemRole: S.User["systemRole"],
  t: string,
) => ({
  id: H.shortId("usr"),
  email: email.trim().toLowerCase(),
  name: name.trim(),
  systemRole,
  status: "active" as const,
  lastLoginAt: t,
  createdAt: t,
  updatedAt: t,
});
const mkMem = (
  workspaceId: string,
  u: S.User,
  role: S.RbacRole,
  t: string,
) => ({
  id: H.shortId("mem", 12),
  workspaceId,
  userId: u.id,
  email: u.email,
  name: u.name,
  role,
  createdAt: t,
  updatedAt: t,
});
const assertAdmin = (pr: A.AuthPrincipal) => {
  const ok =
    pr.systemRole === "platform_admin" &&
    (pr.kind !== "api_key" || pr.isGlobalDev);
  if (!ok) throw E.forbidden("Platform administrator privileges are required.");
};
async function resolveWs(
  db: DatabaseStore,
  pr: Partial<A.AuthPrincipal>,
): Promise<S.AuthMeWorkspace[]> {
  const all = async (role: S.RbacRole, permissions: S.Permission[]) =>
    (await db.listWorkspaces()).map((w) => ({ ...w, role, permissions }));
  if (pr.kind !== "api_key") {
    if (pr.kind !== "session" || pr.systemRole === "platform_admin")
      return all("owner", [...P.ROLE_PERMISSIONS.owner]);
    if (!pr.userId) return [];
    const rows = await db.listUserWorkspaces(pr.userId);
    return rows.map(({ workspace: w, member: m }) => ({
      ...w,
      role: m.role,
      permissions: [...P.ROLE_PERMISSIONS[m.role]],
    }));
  }
  const role = pr.scopedRole ?? "viewer";
  const perms = [
    ...P.computeEffectivePermissions(role, pr.allowedScopes ?? null),
  ];
  if (pr.isGlobalDev) return all(role, perms);
  const ws = pr.scopedWorkspaceId
    ? await db.getWorkspace(pr.scopedWorkspaceId)
    : null;
  return ws ? [{ ...ws, role, permissions: perms }] : [];
}
function maskEmail(email: string): string {
  const [l, d] = email.split("@");
  return !l || !d
    ? "***"
    : l.length <= 2
      ? `${l[0] ?? "*"}***@${d}`
      : `${l[0]}***${l[l.length - 1]}@${d}`;
}
const slugify = (v: string, fb: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 56) || fb;
