import { randomUUID } from "node:crypto";
import {
  AcceptInvitationInputSchema,
  AdminUpdateUserInputSchema,
  type AuthMeWorkspace,
  type AuthPrincipalInfo,
  ChangePasswordInputSchema,
  LoginInputSchema,
  RegisterInputSchema,
  SetupInputSchema,
  UpdateProfileInputSchema,
  type User,
  type Workspace,
  type WorkspaceMember,
} from "@okf-kb/shared";
import { Hono } from "hono";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore } from "../db/types.js";
import { getRequestContext } from "../lib/context.js";
import type { Logger } from "../lib/logger.js";
import {
  buildPaginationMeta,
  parsePaginationQuery,
} from "../lib/pagination.js";
import {
  type AppVariables,
  type AuthPrincipal,
  type AuthService,
  authContextToPrincipal,
  createAuthMiddleware,
  createAuthRateLimitMiddleware,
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
import {
  computeEffectivePermissions,
  ROLE_PERMISSIONS,
} from "../services/permissions.js";

export interface AuthRouteDeps {
  db: DatabaseStore;
  config: ServerConfig;
  authService: AuthService;
  logger: Logger;
}

export function createAuthRoutes(deps: AuthRouteDeps) {
  const { db, config, authService, logger } = deps;
  const routes = new Hono<{ Variables: AppVariables }>();
  const authMiddleware = createAuthMiddleware(authService);
  const authRateLimit = createAuthRateLimitMiddleware(authService);

  routes.get("/auth/status", async (c) => {
    const status = await authService.getStatus();
    return c.json(status);
  });

  routes.post("/auth/setup", authRateLimit, async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = SetupInputSchema.parse(body);
    const email = parsed.email.trim().toLowerCase();
    const now = new Date().toISOString();
    const passwordHash = await authService.hashPassword(parsed.password);

    const user: User = {
      id: `usr_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      email,
      name: parsed.name.trim(),
      systemRole: "platform_admin",
      status: "active",
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    };
    const workspace: Workspace = {
      id: DEFAULT_WORKSPACE_ID,
      slug: DEFAULT_WORKSPACE_SLUG,
      name: parsed.workspaceName?.trim() || DEFAULT_WORKSPACE_NAME,
      createdAt: now,
      updatedAt: now,
    };
    const member: WorkspaceMember = {
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: DEFAULT_WORKSPACE_ID,
      userId: user.id,
      email,
      name: user.name,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.completeFirstRunSetup({
      user,
      passwordHash,
      workspace,
      member,
      replacePlaceholderUserId: DEFAULT_OWNER_USER_ID,
    });

    const { rawToken, maxAgeSec } = await authService.createSession({
      userId: result.user.id,
      clientType: "web",
      userAgent: c.req.header("user-agent") ?? null,
      ipAddress: authService.extractClientIp(c.req.raw),
    });
    authService.setSessionCookie(c, rawToken, maxAgeSec);

    const reqCtx = getRequestContext();
    await db.createAuditLog({
      id: `aud_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: result.workspace.id,
      actorKeyId: null,
      actorUserId: result.user.id,
      actorEmail: result.user.email,
      authType: "session",
      actorRole: "owner",
      action: "auth.setup",
      resourceType: "user",
      resourceId: result.user.id,
      requestId: c.get("requestId") ?? reqCtx?.requestId ?? null,
      traceId: c.get("traceId") ?? reqCtx?.traceId ?? null,
      metadata: { workspaceId: result.workspace.id },
      createdAt: now,
    });

    logger.info("auth.setup", {
      userId: result.user.id,
      email: result.user.email,
      workspaceId: result.workspace.id,
    });

    return c.json({ user: result.user, workspace: result.workspace }, 201);
  });

  routes.post("/auth/login", authRateLimit, async (c) => {
    const body = await parseJsonBody(c.req.raw);
    const parsed = LoginInputSchema.parse(body);
    const email = parsed.email.trim().toLowerCase();
    const clientType = parsed.clientType ?? "web";
    const clientIp = authService.extractClientIp(c.req.raw);

    const lockout = await authService.checkEmailLockout(email);
    if (lockout.locked) {
      c.header("Retry-After", String(lockout.retryAfterSec));
      logger.warn("auth.login_locked", {
        email,
        ip: clientIp,
        retryAfterSec: lockout.retryAfterSec,
      });
      throw tooManyRequests(
        `Too many failed login attempts. Retry after ${lockout.retryAfterSec}s.`,
      );
    }

    const record = await db.getUserByEmail(email);
    if (!record || !record.passwordHash) {
      await authService.verifyDummyPassword(parsed.password);
      const failure = await authService.recordLoginFailure(email);
      logger.warn(failure.locked ? "auth.login_locked" : "auth.login_failed", {
        email,
        ip: clientIp,
        reason: "invalid_credentials",
        attempts: failure.attempts,
      });
      if (failure.locked) {
        c.header("Retry-After", String(failure.retryAfterSec));
        throw tooManyRequests(
          `Too many failed login attempts. Retry after ${failure.retryAfterSec}s.`,
        );
      }
      throw unauthorized("Invalid email or password.");
    }

    const valid = await authService.verifyPassword(
      parsed.password,
      record.passwordHash,
    );
    if (!valid) {
      const failure = await authService.recordLoginFailure(email);
      logger.warn(failure.locked ? "auth.login_locked" : "auth.login_failed", {
        email,
        userId: record.user.id,
        ip: clientIp,
        reason: "invalid_password",
        attempts: failure.attempts,
      });
      if (failure.locked) {
        c.header("Retry-After", String(failure.retryAfterSec));
        throw tooManyRequests(
          `Too many failed login attempts. Retry after ${failure.retryAfterSec}s.`,
        );
      }
      throw unauthorized("Invalid email or password.");
    }

    if (record.user.status !== "active") {
      logger.warn("auth.login_failed", {
        email,
        userId: record.user.id,
        ip: clientIp,
        reason: "account_disabled",
      });
      throw forbidden("User account is disabled.");
    }

    await authService.resetLoginFailures(email);
    const now = new Date().toISOString();
    const updated = await db.updateUser(record.user.id, {
      lastLoginAt: now,
      updatedAt: now,
    });
    const user = updated?.user ?? record.user;

    const { session, rawToken, maxAgeSec } = await authService.createSession({
      userId: user.id,
      clientType,
      userAgent: c.req.header("user-agent") ?? null,
      ipAddress: clientIp,
    });

    const workspaces = await resolveUserWorkspaces(db, user);
    logger.info("auth.login", {
      userId: user.id,
      email: user.email,
      clientType,
      sessionId: session.id,
    });

    if (clientType === "cli") {
      return c.json({ token: rawToken, user, workspaces });
    }

    authService.setSessionCookie(c, rawToken, maxAgeSec);
    return c.json({ user, workspaces });
  });

  routes.post("/auth/register", authRateLimit, async (c) => {
    if (config.authRegistrationMode !== "open") {
      throw forbidden("Public registration is disabled.");
    }
    const body = await parseJsonBody(c.req.raw);
    const parsed = RegisterInputSchema.parse(body);
    const email = parsed.email.trim().toLowerCase();

    const existing = await db.getUserByEmail(email);
    if (existing) {
      throw conflict("An account with this email already exists.");
    }

    const now = new Date().toISOString();
    const name = parsed.name.trim();
    const passwordHash = await authService.hashPassword(parsed.password);
    const user: User = {
      id: `usr_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      email,
      name,
      systemRole: "user",
      status: "active",
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const baseSlug = slugify(name, "workspace");
    const slug = `${baseSlug}-${randomUUID().replaceAll("-", "").slice(0, 6)}`;
    const workspace: Workspace = {
      id: `ws_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      slug,
      name: `${name}'s Workspace`,
      createdAt: now,
      updatedAt: now,
    };
    const member: WorkspaceMember = {
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: workspace.id,
      userId: user.id,
      email,
      name,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.registerUserWithWorkspace({
      user,
      passwordHash,
      workspace,
      member,
    });

    const { rawToken, maxAgeSec } = await authService.createSession({
      userId: result.user.id,
      clientType: "web",
      userAgent: c.req.header("user-agent") ?? null,
      ipAddress: authService.extractClientIp(c.req.raw),
    });
    authService.setSessionCookie(c, rawToken, maxAgeSec);

    logger.info("auth.register", {
      userId: result.user.id,
      email: result.user.email,
      workspaceId: result.workspace.id,
    });

    return c.json({ user: result.user, workspace: result.workspace }, 201);
  });

  routes.get("/auth/invitations/:token", async (c) => {
    const token = c.req.param("token");
    const record = await db.getWorkspaceInvitationByTokenHash(
      authService.hashToken(token),
    );
    if (!record) {
      throw notFound("Invitation not found.");
    }
    const { invitation } = record;
    if (
      invitation.revokedAt ||
      invitation.acceptedAt ||
      Date.parse(invitation.expiresAt) <= Date.now()
    ) {
      throw conflict("Invitation is expired, revoked, or already accepted.");
    }

    const workspace = await db.getWorkspace(invitation.workspaceId);
    if (!workspace) {
      throw notFound("Workspace not found.");
    }
    const existingUser = await db.getUserByEmail(invitation.email);
    const userExists = Boolean(
      existingUser && existingUser.passwordHash !== null,
    );

    return c.json({
      workspaceName: workspace.name,
      role: invitation.role,
      emailMasked: maskEmail(invitation.email),
      expiresAt: invitation.expiresAt,
      userExists,
    });
  });

  routes.post("/auth/invitations/:token/accept", authRateLimit, async (c) => {
    const token = c.req.param("token");
    const body = await parseOptionalJsonBody(c.req.raw);
    const parsed = AcceptInvitationInputSchema.parse(body);

    const record = await db.getWorkspaceInvitationByTokenHash(
      authService.hashToken(token),
    );
    if (!record) {
      throw notFound("Invitation not found.");
    }
    const { invitation } = record;
    if (
      invitation.revokedAt ||
      invitation.acceptedAt ||
      Date.parse(invitation.expiresAt) <= Date.now()
    ) {
      throw conflict("Invitation is expired, revoked, or already accepted.");
    }

    const workspace = await db.getWorkspace(invitation.workspaceId);
    if (!workspace) {
      throw notFound("Workspace not found.");
    }

    const rawHeaderToken = authService.extractRawApiKey(c.req.raw);
    const rawCookieToken = authService.extractSessionCookie(c.req.raw);
    let activeSessionUser: User | null = null;
    let usedCookieSession = false;

    if (rawHeaderToken?.startsWith(SESSION_TOKEN_PREFIX)) {
      const validated = await authService
        .validateSessionToken(rawHeaderToken)
        .catch(() => null);
      activeSessionUser = validated?.user ?? null;
    } else if (rawCookieToken) {
      const validated = await authService
        .validateSessionToken(rawCookieToken)
        .catch(() => null);
      if (validated) {
        activeSessionUser = validated.user;
        usedCookieSession = true;
      }
    }

    const now = new Date().toISOString();
    const normalizedEmail = invitation.email.trim().toLowerCase();
    const existingRecord = await db.getUserByEmail(normalizedEmail);

    let accepted: { user: User; member: WorkspaceMember };
    if (existingRecord && existingRecord.passwordHash !== null) {
      if (existingRecord.user.status !== "active") {
        throw forbidden("User account is disabled.");
      }

      const sessionMatches =
        activeSessionUser !== null &&
        activeSessionUser.email.toLowerCase() === normalizedEmail;

      if (sessionMatches) {
        if (usedCookieSession) {
          authService.assertCsrfForCookieMutation(c.req.raw);
        }
      } else if (parsed.password) {
        const valid = await authService.verifyPassword(
          parsed.password,
          existingRecord.passwordHash,
        );
        if (!valid) {
          throw unauthorized("Invalid password.");
        }
      } else {
        throw unauthorized(
          "Sign in as the invited account or provide your password to accept this invitation.",
        );
      }

      const member: WorkspaceMember = {
        id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
        workspaceId: workspace.id,
        userId: existingRecord.user.id,
        email: normalizedEmail,
        name: existingRecord.user.name,
        role: invitation.role,
        createdAt: now,
        updatedAt: now,
      };
      accepted = await db.acceptWorkspaceInvitation({
        invitationId: invitation.id,
        user: existingRecord.user,
        isNewUser: false,
        activateExistingUser: false,
        member,
        acceptedAt: now,
      });
    } else {
      if (!parsed.password) {
        throw badRequest("Password is required to accept this invitation.");
      }
      const displayName =
        parsed.name?.trim() || existingRecord?.user.name?.trim();
      if (!displayName) {
        throw badRequest("Name is required to accept this invitation.");
      }
      const passwordHash = await authService.hashPassword(parsed.password);
      const targetUser: User = existingRecord
        ? {
            ...existingRecord.user,
            name: displayName,
            status: "active",
            lastLoginAt: now,
            updatedAt: now,
          }
        : {
            id: `usr_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
            email: normalizedEmail,
            name: displayName,
            systemRole: "user",
            status: "active",
            lastLoginAt: now,
            createdAt: now,
            updatedAt: now,
          };
      const member: WorkspaceMember = {
        id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
        workspaceId: workspace.id,
        userId: targetUser.id,
        email: normalizedEmail,
        name: displayName,
        role: invitation.role,
        createdAt: now,
        updatedAt: now,
      };
      accepted = await db.acceptWorkspaceInvitation({
        invitationId: invitation.id,
        user: targetUser,
        passwordHash,
        isNewUser: !existingRecord,
        activateExistingUser: Boolean(existingRecord),
        member,
        acceptedAt: now,
      });
    }

    if (!usedCookieSession || activeSessionUser?.id !== accepted.user.id) {
      const { rawToken, maxAgeSec } = await authService.createSession({
        userId: accepted.user.id,
        clientType: "web",
        userAgent: c.req.header("user-agent") ?? null,
        ipAddress: authService.extractClientIp(c.req.raw),
      });
      authService.setSessionCookie(c, rawToken, maxAgeSec);
    }

    const reqCtx = getRequestContext();
    await db.createAuditLog({
      id: `aud_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: workspace.id,
      actorKeyId: null,
      actorUserId: accepted.user.id,
      actorEmail: accepted.user.email,
      authType: "session",
      actorRole: accepted.member.role,
      action: "member.invite_accept",
      resourceType: "workspace_invitation",
      resourceId: invitation.id,
      requestId: c.get("requestId") ?? reqCtx?.requestId ?? null,
      traceId: c.get("traceId") ?? reqCtx?.traceId ?? null,
      metadata: {
        email: accepted.user.email,
        role: accepted.member.role,
        memberId: accepted.member.id,
      },
      createdAt: now,
    });

    return c.json({
      user: accepted.user,
      workspace,
      member: accepted.member,
    });
  });

  routes.get("/auth/me", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));

    const principalInfo: AuthPrincipalInfo = {
      kind: principal.kind,
      systemRole: principal.systemRole,
      ...(principal.apiKeyId ? { apiKeyId: principal.apiKeyId } : {}),
      ...(principal.kind === "api_key"
        ? {
            scopes: principal.allowedScopes
              ? [...principal.allowedScopes]
              : null,
            allowedKbIds: principal.allowedKbIds
              ? [...principal.allowedKbIds]
              : null,
          }
        : {}),
    };

    let user: User | null = null;
    if (
      (principal.kind === "session" || principal.kind === "dev_fallback") &&
      principal.userId
    ) {
      const record = await db.getUserById(principal.userId);
      user = record?.user ?? null;
    }

    const workspaces = await resolvePrincipalWorkspaces(db, principal);
    return c.json({ principal: principalInfo, user, workspaces });
  });

  routes.post("/auth/logout", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    if (principal.sessionId) {
      await authService.revokeSession(principal.sessionId, principal.userId);
      logger.info("auth.logout", {
        userId: principal.userId,
        sessionId: principal.sessionId,
      });
    }
    authService.clearSessionCookie(c);
    return c.json({ ok: true });
  });

  routes.post("/auth/logout-all", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    if (principal.kind !== "session" || !principal.userId) {
      throw forbidden("Only authenticated user sessions can revoke sessions.");
    }
    const revokedCount = await authService.revokeAllUserSessions(
      principal.userId,
    );
    authService.clearSessionCookie(c);
    logger.info("auth.logout_all", {
      userId: principal.userId,
      revokedCount,
    });
    return c.json({ revokedCount });
  });

  routes.get("/auth/sessions", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    if (principal.kind === "api_key") {
      throw forbidden("API keys cannot list user sessions.");
    }
    if (principal.kind !== "session" || !principal.userId) {
      return c.json({ sessions: [] });
    }
    const rows = await db.listUserSessions(principal.userId);
    const sessions = rows.map((row) => ({
      id: row.id,
      clientType: row.clientType,
      userAgent: row.userAgent,
      ipAddress: row.ipAddress,
      lastSeenAt: row.lastSeenAt,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      current: row.id === principal.sessionId,
    }));
    return c.json({ sessions });
  });

  routes.delete("/auth/sessions/:sessionId", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    if (principal.kind !== "session" || !principal.userId) {
      throw forbidden("Only authenticated user sessions can revoke sessions.");
    }
    const sessionId = c.req.param("sessionId");
    const revoked = await authService.revokeSession(
      sessionId,
      principal.userId,
    );
    if (!revoked) {
      throw notFound(`Session "${sessionId}" not found.`);
    }
    if (sessionId === principal.sessionId) {
      authService.clearSessionCookie(c);
    }
    return c.json({ revoked: true });
  });

  routes.patch("/users/me", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    if (
      (principal.kind !== "session" && principal.kind !== "dev_fallback") ||
      !principal.userId
    ) {
      throw forbidden("Only user sessions can update user profile.");
    }
    const body = await parseJsonBody(c.req.raw);
    const parsed = UpdateProfileInputSchema.parse(body);
    const updated = await db.updateUser(principal.userId, {
      ...(parsed.name !== undefined ? { name: parsed.name.trim() } : {}),
      ...(parsed.avatarUrl !== undefined
        ? { avatarUrl: parsed.avatarUrl }
        : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!updated) {
      throw notFound("User not found.");
    }
    return c.json({ user: updated.user });
  });

  routes.post("/users/me/password", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    if (principal.kind !== "session" || !principal.userId) {
      throw forbidden(
        "Only authenticated user sessions can change account password.",
      );
    }
    const body = await parseJsonBody(c.req.raw);
    const parsed = ChangePasswordInputSchema.parse(body);

    const record = await db.getUserById(principal.userId);
    if (!record) {
      throw notFound("User not found.");
    }
    if (!record.passwordHash) {
      throw badRequest("Account does not have a local password configured.");
    }
    const valid = await authService.verifyPassword(
      parsed.currentPassword,
      record.passwordHash,
    );
    if (!valid) {
      throw unauthorized("Current password is incorrect.");
    }

    const nextHash = await authService.hashPassword(parsed.newPassword);
    await db.updateUser(principal.userId, {
      passwordHash: nextHash,
      updatedAt: new Date().toISOString(),
    });
    const revokedOtherSessions = await authService.revokeAllUserSessions(
      principal.userId,
      principal.sessionId,
    );
    logger.info("auth.password_change", {
      userId: principal.userId,
      revokedOtherSessions,
    });
    return c.json({ ok: true });
  });

  routes.get("/admin/users", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    assertPlatformAdmin(principal);
    const query = parsePaginationQuery(c.req.url, {
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    const { items: users, total } = await db.listUsers({
      limit: query.pageSize,
      offset: query.offset,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
      q: query.q,
    });
    return c.json({
      users,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    });
  });

  routes.patch("/admin/users/:userId", authMiddleware, async (c) => {
    const principal =
      c.get("principal") ?? authContextToPrincipal(c.get("auth"));
    assertPlatformAdmin(principal);
    const body = await parseJsonBody(c.req.raw);
    const parsed = AdminUpdateUserInputSchema.parse(body);
    const targetUserId = c.req.param("userId");

    const updated = await db.updateUserAdminSafe(targetUserId, {
      ...(parsed.status !== undefined ? { status: parsed.status } : {}),
      ...(parsed.systemRole !== undefined
        ? { systemRole: parsed.systemRole }
        : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!updated) {
      throw notFound(`User "${targetUserId}" not found.`);
    }

    if (parsed.status === "disabled") {
      await authService.revokeAllUserSessions(targetUserId);
    }

    if (parsed.status !== undefined) {
      logger.info("admin.user_status_update", {
        actorUserId: principal.userId,
        targetUserId,
        status: updated.status,
      });
    }
    if (parsed.systemRole !== undefined) {
      logger.info("admin.user_role_update", {
        actorUserId: principal.userId,
        targetUserId,
        systemRole: updated.systemRole,
      });
    }

    return c.json({ user: updated });
  });

  return routes;
}

function assertPlatformAdmin(principal: AuthPrincipal): void {
  if (
    principal.systemRole !== "platform_admin" ||
    (principal.kind === "api_key" && !principal.isGlobalDev)
  ) {
    throw forbidden("Platform administrator privileges are required.");
  }
}

async function resolveUserWorkspaces(
  db: DatabaseStore,
  user: User,
): Promise<AuthMeWorkspace[]> {
  if (user.systemRole === "platform_admin") {
    const all = await db.listWorkspaces();
    const ownerPerms = [...ROLE_PERMISSIONS.owner];
    return all.map((ws) => ({
      ...ws,
      role: "owner" as const,
      permissions: ownerPerms,
    }));
  }
  const memberships = await db.listUserWorkspaces(user.id);
  return memberships.map(({ workspace, member }) => ({
    ...workspace,
    role: member.role,
    permissions: [...ROLE_PERMISSIONS[member.role]],
  }));
}

async function resolvePrincipalWorkspaces(
  db: DatabaseStore,
  principal: AuthPrincipal,
): Promise<AuthMeWorkspace[]> {
  if (
    principal.kind === "dev_fallback" ||
    principal.kind === "system" ||
    (principal.kind === "session" && principal.systemRole === "platform_admin")
  ) {
    const all = await db.listWorkspaces();
    const ownerPerms = [...ROLE_PERMISSIONS.owner];
    return all.map((ws) => ({
      ...ws,
      role: "owner" as const,
      permissions: ownerPerms,
    }));
  }

  if (principal.kind === "session") {
    if (!principal.userId) return [];
    const memberships = await db.listUserWorkspaces(principal.userId);
    return memberships.map(({ workspace, member }) => ({
      ...workspace,
      role: member.role,
      permissions: [...ROLE_PERMISSIONS[member.role]],
    }));
  }

  const role = principal.scopedRole ?? "viewer";
  const permissions = [
    ...computeEffectivePermissions(role, principal.allowedScopes ?? null),
  ];

  if (principal.isGlobalDev) {
    const all = await db.listWorkspaces();
    return all.map((ws) => ({ ...ws, role, permissions }));
  }

  if (!principal.scopedWorkspaceId) return [];
  const ws = await db.getWorkspace(principal.scopedWorkspaceId);
  return ws ? [{ ...ws, role, permissions }] : [];
}

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  if (local.length <= 2) {
    return `${local[0] ?? "*"}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 56);
  return slug || fallback;
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}

async function parseOptionalJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("Request body must be valid JSON.");
  }
}
