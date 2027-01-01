import * as S from "@okf-kb/shared";
import { authContract } from "@okf-kb/shared/contract";
import { oc } from "@orpc/contract";
import { implement } from "@orpc/server";
import type { ServerConfig } from "../config.js";
import type { AuditLogRecord, DatabaseStore } from "../db/types.js";
import { getRequestContext } from "../lib/context.js";
import { buildPaginationMeta } from "../lib/pagination.js";
import { compact, principalOf, shortId, uid } from "../routes/helpers.js";
import {
  type AuthPrincipal,
  DEFAULT_OWNER_USER_ID,
  DEFAULT_WORKSPACE_ID,
  DEFAULT_WORKSPACE_NAME,
  DEFAULT_WORKSPACE_SLUG,
  SESSION_TOKEN_PREFIX,
} from "../services/auth.js";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  tooManyRequests,
  unauthorized,
} from "../services/errors.js";
import { type OrpcHttpContext, paginationOf } from "./context.js";

const REVOKE_ERR = "Only authenticated user sessions can revoke sessions.";
const PASS_ERR =
  "Only authenticated user sessions can change account password.";

export const publicAuthContract = oc.router({
  status: authContract.status,
  setup: authContract.setup,
  login: authContract.login,
  register: authContract.register,
  inspectInvitation: authContract.inspectInvitation,
  acceptInvitation: authContract.acceptInvitation,
});

export const protectedAuthContract = oc.router({
  me: authContract.me,
  logout: authContract.logout,
  logoutAll: authContract.logoutAll,
  listSessions: authContract.listSessions,
  revokeSession: authContract.revokeSession,
  updateProfile: authContract.updateProfile,
  changePassword: authContract.changePassword,
  listAdminUsers: authContract.listAdminUsers,
  updateAdminUser: authContract.updateAdminUser,
});

export const PUBLIC_AUTH_RATE_LIMITED_PATHS: ReadonlySet<string> = new Set([
  "POST /api/v1/auth/setup",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/register",
  "POST /api/v1/auth/invitations/{token}/accept",
]);

type AuthPreDecodeGuardContext = Pick<OrpcHttpContext, "c" | "config">;
type AuthPreDecodeGuard = (context: AuthPreDecodeGuardContext) => void;

const nowIso = () => new Date().toISOString();

const assertOpenRegistration = (config: ServerConfig) => {
  if (config.authRegistrationMode !== "open")
    throw forbidden("Public registration is disabled.");
};

const assertSessionPrincipal = (pr: AuthPrincipal, msg: string) => {
  if (pr.kind !== "session" || !pr.userId) throw forbidden(msg);
  return { ...pr, userId: pr.userId };
};

const assertCanUpdateProfile = (pr: AuthPrincipal) => {
  if ((pr.kind !== "session" && pr.kind !== "dev_fallback") || !pr.userId)
    throw forbidden("Only user sessions can update user profile.");
  return { ...pr, userId: pr.userId };
};

const assertAdmin = (pr: AuthPrincipal) => {
  const ok =
    pr.systemRole === "platform_admin" &&
    (pr.kind !== "api_key" || pr.isGlobalDev);
  if (!ok) throw forbidden("Platform administrator privileges are required.");
};

export const AUTH_PRE_DECODE_GUARDS: ReadonlyMap<string, AuthPreDecodeGuard> =
  new Map([
    [
      "POST /api/v1/auth/register",
      ({ config }) => {
        assertOpenRegistration(config);
      },
    ],
    [
      "PATCH /api/v1/users/me",
      ({ c }) => {
        assertCanUpdateProfile(principalOf(c));
      },
    ],
    [
      "POST /api/v1/users/me/password",
      ({ c }) => {
        assertSessionPrincipal(principalOf(c), PASS_ERR);
      },
    ],
    [
      "GET /api/v1/admin/users",
      ({ c }) => {
        assertAdmin(principalOf(c));
      },
    ],
    [
      "PATCH /api/v1/admin/users/{userId}",
      ({ c }) => {
        assertAdmin(principalOf(c));
      },
    ],
  ]);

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
  id: shortId("usr"),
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
  id: shortId("mem", 12),
  workspaceId,
  userId: u.id,
  email: u.email,
  name: u.name,
  role,
  createdAt: t,
  updatedAt: t,
});

const createSessionForContext = (
  context: OrpcHttpContext,
  userId: string,
  clientType: S.SessionClientType = "web",
) =>
  context.authService.createSession({
    userId,
    clientType,
    userAgent: context.c.req.header("user-agent") ?? null,
    ipAddress: context.authService.extractClientIp(context.c.req.raw),
  });

const issueWebSession = async (context: OrpcHttpContext, userId: string) => {
  const s = await createSessionForContext(context, userId);
  context.authService.setSessionCookie(context.c, s.rawToken, s.maxAgeSec);
};

const writeAudit = (
  context: OrpcHttpContext,
  u: S.User,
  row: Omit<
    AuditLogRecord,
    | "id"
    | "actorKeyId"
    | "actorUserId"
    | "actorEmail"
    | "authType"
    | "requestId"
    | "traceId"
  >,
) => {
  const rq = getRequestContext();
  return context.db.createAuditLog({
    id: shortId("aud"),
    actorKeyId: null,
    actorUserId: u.id,
    actorEmail: u.email,
    authType: "session",
    requestId: context.c.get("requestId") ?? rq?.requestId ?? null,
    traceId: context.c.get("traceId") ?? rq?.traceId ?? null,
    ...row,
  });
};

const loadInvite = async (context: OrpcHttpContext, token: string) => {
  const rec = await context.db.getWorkspaceInvitationByTokenHash(
    context.authService.hashToken(token),
  );
  if (!rec) throw notFound("Invitation not found.");
  const inv = rec.invitation;
  if (
    inv.revokedAt ||
    inv.acceptedAt ||
    Date.parse(inv.expiresAt) <= Date.now()
  )
    throw conflict("Invitation is expired, revoked, or already accepted.");
  const workspace = await context.db.getWorkspace(inv.workspaceId);
  if (!workspace) throw notFound("Workspace not found.");
  return { inv, workspace };
};

async function resolveWorkspaces(
  db: DatabaseStore,
  pr: Partial<AuthPrincipal>,
): Promise<S.AuthMeWorkspace[]> {
  const all = async (role: S.RbacRole, permissions: S.Permission[]) =>
    (await db.listWorkspaces()).map((w) => ({ ...w, role, permissions }));
  if (pr.kind !== "api_key") {
    if (pr.kind !== "session" || pr.systemRole === "platform_admin")
      return all("owner", [...S.ROLE_PERMISSIONS.owner]);
    if (!pr.userId) return [];
    const rows = await db.listUserWorkspaces(pr.userId);
    return rows.map(({ workspace: w, member: m }) => ({
      ...w,
      role: m.role,
      permissions: [...S.ROLE_PERMISSIONS[m.role]],
    }));
  }
  const role = pr.scopedRole ?? "viewer";
  const perms = [
    ...S.computeEffectivePermissions(role, pr.allowedScopes ?? null),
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

const authOs = implement(authContract).$context<OrpcHttpContext>();
const publicAuthOs = implement(publicAuthContract).$context<OrpcHttpContext>();
const protectedAuthOs = implement(
  protectedAuthContract,
).$context<OrpcHttpContext>();

export const publicAuthRouter = publicAuthOs.router({
  status: authOs.status.handler(({ context }) =>
    context.authService.getStatus(),
  ),

  setup: authOs.setup.handler(async ({ input, context }) => {
    const d = input.body;
    const now = nowIso();
    const u = mkUser(d.email, d.name, "platform_admin", now);
    const nm = d.workspaceName?.trim() || DEFAULT_WORKSPACE_NAME;
    const ws = mkWs(DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_SLUG, nm, now);
    const { user, workspace } = await context.db.completeFirstRunSetup({
      user: u,
      passwordHash: await context.authService.hashPassword(d.password),
      workspace: ws,
      member: mkMem(ws.id, u, "owner", now),
      replacePlaceholderUserId: DEFAULT_OWNER_USER_ID,
    });
    await issueWebSession(context, user.id);
    const workspaceId = workspace.id;
    await writeAudit(context, user, {
      workspaceId,
      actorRole: "owner",
      action: "auth.setup",
      resourceType: "user",
      resourceId: user.id,
      metadata: { workspaceId },
      createdAt: now,
    });
    context.logger.info("auth.setup", {
      userId: user.id,
      email: user.email,
      workspaceId,
    });
    return { user, workspace };
  }),

  login: authOs.login.handler(async ({ input, context }) => {
    const { c, db, authService, logger } = context;
    const d = input.body;
    const email = d.email.trim().toLowerCase();
    const clientType = d.clientType ?? "web";
    const base = { email, ip: authService.extractClientIp(c.req.raw) };
    const locked = (sec: number): never => {
      const retryAfter = String(sec);
      c.header("Retry-After", retryAfter);
      context.resHeaders?.set("Retry-After", retryAfter);
      throw tooManyRequests(
        `Too many failed login attempts. Retry after ${sec}s.`,
      );
    };
    const lock = await authService.checkEmailLockout(email);
    if (lock.locked) {
      const { retryAfterSec } = lock;
      logger.warn("auth.login_locked", { ...base, retryAfterSec });
      locked(retryAfterSec);
    }
    const fail = async (reason: string, userId?: string): Promise<never> => {
      const f = await authService.recordLoginFailure(email);
      const ev = f.locked ? "auth.login_locked" : "auth.login_failed";
      const meta = compact({ ...base, userId, reason, attempts: f.attempts });
      logger.warn(ev, meta);
      if (f.locked) locked(f.retryAfterSec);
      throw unauthorized("Invalid email or password.");
    };
    const rec = await db.getUserByEmail(email);
    if (!rec?.passwordHash) {
      await authService.verifyDummyPassword(d.password);
      return fail("invalid_credentials");
    }
    const userId = rec.user.id;
    if (!(await authService.verifyPassword(d.password, rec.passwordHash)))
      return fail("invalid_password", userId);
    if (rec.user.status !== "active") {
      logger.warn("auth.login_failed", {
        ...base,
        userId,
        reason: "account_disabled",
      });
      throw forbidden("User account is disabled.");
    }
    await authService.resetLoginFailures(email);
    const now = nowIso();
    const upd = await db.updateUser(userId, {
      lastLoginAt: now,
      updatedAt: now,
    });
    const user = upd?.user ?? rec.user;
    const s = await createSessionForContext(context, user.id, clientType);
    const pr = {
      kind: "session" as const,
      systemRole: user.systemRole,
      userId: user.id,
    };
    const workspaces = await resolveWorkspaces(db, pr);
    logger.info("auth.login", {
      userId: user.id,
      email: user.email,
      clientType,
      sessionId: s.session.id,
    });
    if (clientType === "cli") return { token: s.rawToken, user, workspaces };
    authService.setSessionCookie(c, s.rawToken, s.maxAgeSec);
    return { user, workspaces };
  }),

  register: authOs.register.handler(async ({ input, context }) => {
    assertOpenRegistration(context.config);
    const d = input.body;
    const email = d.email.trim().toLowerCase();
    if (await context.db.getUserByEmail(email))
      throw conflict("An account with this email already exists.");
    const now = nowIso();
    const name = d.name.trim();
    const u = mkUser(email, name, "user", now);
    const slug = `${slugify(name, "workspace")}-${uid(6)}`;
    const ws = mkWs(shortId("ws", 12), slug, `${name}'s Workspace`, now);
    const { user, workspace } = await context.db.registerUserWithWorkspace({
      user: u,
      passwordHash: await context.authService.hashPassword(d.password),
      workspace: ws,
      member: mkMem(ws.id, u, "owner", now),
    });
    await issueWebSession(context, user.id);
    context.logger.info("auth.register", {
      userId: user.id,
      email: user.email,
      workspaceId: workspace.id,
    });
    return { user, workspace };
  }),

  inspectInvitation: authOs.inspectInvitation.handler(
    async ({ input, context }) => {
      const { inv, workspace } = await loadInvite(context, input.params.token);
      const existing = await context.db.getUserByEmail(inv.email);
      return {
        workspaceName: workspace.name,
        role: inv.role,
        emailMasked: maskEmail(inv.email),
        expiresAt: inv.expiresAt,
        userExists: Boolean(existing?.passwordHash),
      };
    },
  ),

  acceptInvitation: authOs.acceptInvitation.handler(
    async ({ input, context }) => {
      const { c, db, authService } = context;
      const d = input.body ?? {};
      const { inv, workspace } = await loadInvite(context, input.params.token);
      const hdr = authService.extractRawApiKey(c.req.raw);
      const isHdr = Boolean(hdr?.startsWith(SESSION_TOKEN_PREFIX));
      const tok = isHdr ? hdr : authService.extractSessionCookie(c.req.raw);
      const sess = tok
        ? await authService.validateSessionToken(tok).catch(() => null)
        : null;
      const usedCookie = Boolean(!isHdr && sess);
      const now = nowIso();
      const email = inv.email.trim().toLowerCase();
      const existing = await db.getUserByEmail(email);
      let target: S.User;
      let passwordHash: string | undefined;
      if (existing?.passwordHash) {
        if (existing.user.status !== "active")
          throw forbidden("User account is disabled.");
        if (sess?.user.email.toLowerCase() === email) {
          if (usedCookie) authService.assertCsrfForCookieMutation(c.req.raw);
        } else if (d.password) {
          if (
            !(await authService.verifyPassword(
              d.password,
              existing.passwordHash,
            ))
          )
            throw unauthorized("Invalid password.");
        } else {
          throw unauthorized(
            "Sign in as the invited account or provide your password to accept this invitation.",
          );
        }
        target = existing.user;
      } else {
        if (!d.password)
          throw badRequest("Password is required to accept this invitation.");
        const name = d.name?.trim() || existing?.user.name?.trim();
        if (!name)
          throw badRequest("Name is required to accept this invitation.");
        passwordHash = await authService.hashPassword(d.password);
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
      const payload = compact({
        invitationId: inv.id,
        user: target,
        passwordHash,
        isNewUser: !existing,
        activateExistingUser: Boolean(existing && passwordHash),
        member,
        acceptedAt: now,
      });
      const { user, member: m } = await db.acceptWorkspaceInvitation(payload);
      if (!usedCookie || sess?.user.id !== user.id)
        await issueWebSession(context, user.id);
      const metadata = { email: user.email, role: m.role, memberId: m.id };
      await writeAudit(context, user, {
        workspaceId: workspace.id,
        actorRole: m.role,
        action: "member.invite_accept",
        resourceType: "workspace_invitation",
        resourceId: inv.id,
        metadata,
        createdAt: now,
      });
      return { user, workspace, member: m };
    },
  ),
});

export const protectedAuthRouter = protectedAuthOs.router({
  me: authOs.me.handler(async ({ context }) => {
    const pr = principalOf(context.c);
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
    const user =
      (pr.kind === "session" || pr.kind === "dev_fallback") && pr.userId
        ? ((await context.db.getUserById(pr.userId))?.user ?? null)
        : null;
    return {
      principal,
      user,
      workspaces: await resolveWorkspaces(context.db, pr),
    };
  }),

  logout: authOs.logout.handler(async ({ context }) => {
    const pr = principalOf(context.c);
    if (pr.sessionId) {
      await context.authService.revokeSession(pr.sessionId, pr.userId);
      const { userId, sessionId } = pr;
      context.logger.info("auth.logout", { userId, sessionId });
    }
    context.authService.clearSessionCookie(context.c);
    return { ok: true as const };
  }),

  logoutAll: authOs.logoutAll.handler(async ({ context }) => {
    const s = assertSessionPrincipal(principalOf(context.c), REVOKE_ERR);
    const revokedCount = await context.authService.revokeAllUserSessions(
      s.userId,
    );
    context.authService.clearSessionCookie(context.c);
    context.logger.info("auth.logout_all", {
      userId: s.userId,
      revokedCount,
    });
    return { revokedCount };
  }),

  listSessions: authOs.listSessions.handler(async ({ context }) => {
    const pr = principalOf(context.c);
    if (pr.kind === "api_key")
      throw forbidden("API keys cannot list user sessions.");
    if (pr.kind !== "session" || !pr.userId) return { sessions: [] };
    const rows = await context.db.listUserSessions(pr.userId);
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
  }),

  revokeSession: authOs.revokeSession.handler(async ({ input, context }) => {
    const s = assertSessionPrincipal(principalOf(context.c), REVOKE_ERR);
    const sid = input.params.sessionId;
    if (!(await context.authService.revokeSession(sid, s.userId)))
      throw notFound(`Session "${sid}" not found.`);
    if (sid === s.sessionId) context.authService.clearSessionCookie(context.c);
    return { revoked: true as const };
  }),

  updateProfile: authOs.updateProfile.handler(async ({ input, context }) => {
    const pr = assertCanUpdateProfile(principalOf(context.c));
    const d = input.body;
    const patch = compact({
      name: d.name?.trim(),
      avatarUrl: d.avatarUrl,
      updatedAt: nowIso(),
    });
    const u = await context.db.updateUser(pr.userId, patch);
    if (!u) throw notFound("User not found.");
    return { user: u.user };
  }),

  changePassword: authOs.changePassword.handler(async ({ input, context }) => {
    const s = assertSessionPrincipal(principalOf(context.c), PASS_ERR);
    const d = input.body;
    const rec = await context.db.getUserById(s.userId);
    if (!rec) throw notFound("User not found.");
    if (!rec.passwordHash)
      throw badRequest("Account does not have a local password configured.");
    if (
      !(await context.authService.verifyPassword(
        d.currentPassword,
        rec.passwordHash,
      ))
    )
      throw unauthorized("Current password is incorrect.");
    const passwordHash = await context.authService.hashPassword(d.newPassword);
    await context.db.updateUser(s.userId, {
      passwordHash,
      updatedAt: nowIso(),
    });
    const revokedOtherSessions =
      await context.authService.revokeAllUserSessions(s.userId, s.sessionId);
    context.logger.info("auth.password_change", {
      userId: s.userId,
      revokedOtherSessions,
    });
    return { ok: true as const };
  }),

  listAdminUsers: authOs.listAdminUsers.handler(async ({ context }) => {
    assertAdmin(principalOf(context.c));
    const q = paginationOf(context, { sortBy: "createdAt" });
    const res = await context.db.listUsers({ ...q, limit: q.pageSize });
    const pagination = buildPaginationMeta(res.total, q.offset, q.pageSize);
    return { users: res.items, pagination };
  }),

  updateAdminUser: authOs.updateAdminUser.handler(
    async ({ input, context }) => {
      const pr = principalOf(context.c);
      assertAdmin(pr);
      const d = input.body;
      const id = input.params.userId;
      const patch = compact({
        status: d.status,
        systemRole: d.systemRole,
        updatedAt: nowIso(),
      });
      const u = await context.db.updateUserAdminSafe(id, patch);
      if (!u) throw notFound(`User "${id}" not found.`);
      if (d.status === "disabled")
        await context.authService.revokeAllUserSessions(id);
      const base = { actorUserId: pr.userId, targetUserId: id };
      if (d.status !== undefined)
        context.logger.info("admin.user_status_update", {
          ...base,
          status: u.status,
        });
      if (d.systemRole !== undefined)
        context.logger.info("admin.user_role_update", {
          ...base,
          systemRole: u.systemRole,
        });
      return { user: u };
    },
  ),
});
