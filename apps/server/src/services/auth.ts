import { randomBytes, randomUUID } from "node:crypto";
import type {
  ApiKey,
  ApiKeyScope,
  AuthStatus,
  AuthType,
  CreateApiKeyInput,
  KnowledgeBase,
  Permission,
  RbacRole,
  SessionClientType,
  SystemRole,
  User,
  Workspace,
  WorkspaceMember,
} from "@okf-kb/shared";
import type { RedisClient } from "bun";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore, StoredSessionRecord } from "../db/types.js";
import { updateRequestContext } from "../lib/context.js";
import {
  forbidden,
  notFound,
  tooManyRequests,
  unauthorized,
} from "./errors.js";
import { computeEffectivePermissions, hasMinimumRole } from "./permissions.js";

export { hasMinimumRole } from "./permissions.js";

export const DEFAULT_WORKSPACE_ID = "ws-default";
export const DEFAULT_WORKSPACE_SLUG = "default";
export const DEFAULT_WORKSPACE_NAME = "Default Workspace";
export const DEFAULT_DEV_KEY_ID = "key-dev-default";
export const DEFAULT_OWNER_USER_ID = "user-default-owner";
export const SESSION_COOKIE_NAME = "okf_session";
export const SESSION_TOKEN_PREFIX = "okf_ses_";

const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;
const AUTH_IP_WINDOW_MS = 5 * 60 * 1000;
const AUTH_IP_MAX_ATTEMPTS = 10;
const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCKOUT_THRESHOLD = 5;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOCAL_DEV_ORIGIN_RE =
  /^https?:\/\/((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/iu;

export function isLocalDevOrigin(origin: string): boolean {
  return LOCAL_DEV_ORIGIN_RE.test(origin);
}
const ARGON2_OPTIONS = {
  algorithm: "argon2id" as const,
  memoryCost: 65536,
  timeCost: 2,
};
const RATE_LIMIT_LUA =
  "local c = redis.call('INCR', KEYS[1]) if c == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return c";

export interface AuthPrincipal {
  kind: AuthType;
  authenticated: boolean;
  userId?: string;
  email?: string;
  actorName: string;
  systemRole: SystemRole;
  sessionId?: string;
  apiKeyId?: string;
  scopedWorkspaceId?: string;
  scopedRole?: RbacRole;
  allowedScopes?: readonly ApiKeyScope[] | null;
  allowedKbIds?: readonly string[] | null;
  isGlobalDev: boolean;
  requestId?: string;
  traceId?: string;
}

export interface AuthContext {
  workspaceId: string;
  role: RbacRole;
  authenticated: boolean;
  isGlobalDev: boolean;
  apiKeyId?: string;
  actorName: string;
  requestId?: string;
  traceId?: string;
  kind?: AuthType;
  userId?: string;
  email?: string;
  systemRole?: SystemRole;
  sessionId?: string;
  allowedScopes?: readonly ApiKeyScope[] | null;
  allowedKbIds?: readonly string[] | null;
}

export interface AppVariables {
  auth: AuthContext;
  principal?: AuthPrincipal;
  requestId: string;
  traceId: string;
}

export interface ResolvedWorkspacePermissions {
  role: RbacRole;
  permissions: Set<Permission>;
  platformAdminOverride: boolean;
}

export interface ResolvedKbPermissions extends ResolvedWorkspacePermissions {
  kb: KnowledgeBase;
}

export interface ResolvePrincipalResult {
  principal: AuthPrincipal;
  refreshedCookieToken?: string;
  refreshedMaxAgeSec?: number;
}

export interface AuthServiceOptions {
  getRedis?: () => RedisClient | null;
}

export function principalToAuthContext(principal: AuthPrincipal): AuthContext {
  return {
    workspaceId: principal.scopedWorkspaceId ?? DEFAULT_WORKSPACE_ID,
    role:
      principal.scopedRole ??
      (principal.systemRole === "platform_admin" ? "owner" : "viewer"),
    authenticated: principal.authenticated,
    isGlobalDev: principal.isGlobalDev,
    ...(principal.apiKeyId ? { apiKeyId: principal.apiKeyId } : {}),
    actorName: principal.actorName,
    ...(principal.requestId ? { requestId: principal.requestId } : {}),
    ...(principal.traceId ? { traceId: principal.traceId } : {}),
    kind: principal.kind,
    ...(principal.userId ? { userId: principal.userId } : {}),
    ...(principal.email ? { email: principal.email } : {}),
    systemRole: principal.systemRole,
    ...(principal.sessionId ? { sessionId: principal.sessionId } : {}),
    ...(principal.allowedScopes !== undefined
      ? { allowedScopes: principal.allowedScopes }
      : {}),
    ...(principal.allowedKbIds !== undefined
      ? { allowedKbIds: principal.allowedKbIds }
      : {}),
  };
}

export function authContextToPrincipal(auth: AuthContext): AuthPrincipal {
  const kind: AuthType =
    auth.kind ??
    (auth.sessionId
      ? "session"
      : auth.apiKeyId
        ? "api_key"
        : auth.authenticated
          ? "system"
          : "dev_fallback");
  return {
    kind,
    authenticated: auth.authenticated,
    ...(auth.userId ? { userId: auth.userId } : {}),
    ...(auth.email ? { email: auth.email } : {}),
    actorName: auth.actorName,
    systemRole:
      auth.systemRole ?? (auth.isGlobalDev ? "platform_admin" : "user"),
    ...(auth.sessionId ? { sessionId: auth.sessionId } : {}),
    ...(auth.apiKeyId ? { apiKeyId: auth.apiKeyId } : {}),
    scopedWorkspaceId: auth.workspaceId,
    scopedRole: auth.role,
    ...(auth.allowedScopes !== undefined
      ? { allowedScopes: auth.allowedScopes }
      : {}),
    ...(auth.allowedKbIds !== undefined
      ? { allowedKbIds: auth.allowedKbIds }
      : {}),
    isGlobalDev: auth.isGlobalDev,
    ...(auth.requestId ? { requestId: auth.requestId } : {}),
    ...(auth.traceId ? { traceId: auth.traceId } : {}),
  };
}

function isAuthPrincipal(
  value: AuthPrincipal | AuthContext,
): value is AuthPrincipal {
  return (
    "kind" in value && typeof value.kind === "string" && !("role" in value)
  );
}

interface MemoryRateBucket {
  timestamps: number[];
}

export class AuthService {
  private readonly db: DatabaseStore;
  private readonly config: ServerConfig;
  private getRedis: () => RedisClient | null;
  private dummyPasswordHashPromise: Promise<string> | null = null;
  private readonly ipBuckets = new Map<string, MemoryRateBucket>();
  private readonly emailFailureBuckets = new Map<string, MemoryRateBucket>();
  private lastBucketPrune = Date.now();

  constructor(
    db: DatabaseStore,
    config: ServerConfig,
    options?: AuthServiceOptions,
  ) {
    this.db = db;
    this.config = config;
    this.getRedis = options?.getRedis ?? (() => null);
  }

  setRedisProvider(getRedis: () => RedisClient | null): void {
    this.getRedis = getRedis;
  }

  isProdAuth(): boolean {
    return (
      this.config.authRequired &&
      this.config.nodeEnv.toLowerCase() === "production"
    );
  }

  hashToken(rawToken: string): string {
    return new Bun.CryptoHasher("sha256", this.config.apiKeySecret)
      .update(rawToken)
      .digest("hex");
  }

  hashApiKey(rawKey: string): string {
    return this.hashToken(rawKey);
  }

  async hashPassword(password: string): Promise<string> {
    return Bun.password.hash(password, ARGON2_OPTIONS);
  }

  async verifyPassword(password: string, hash: string): Promise<boolean> {
    return Bun.password.verify(password, hash);
  }

  async verifyDummyPassword(password: string): Promise<void> {
    if (!this.dummyPasswordHashPromise) {
      this.dummyPasswordHashPromise = Bun.password.hash(
        "okf-dummy-timing-guard-password",
        ARGON2_OPTIONS,
      );
    }
    const dummyHash = await this.dummyPasswordHashPromise;
    await Bun.password.verify(password, dummyHash);
  }

  async getStatus(): Promise<AuthStatus> {
    const passwordUsers = await this.db.countPasswordUsers();
    return {
      authRequired: this.config.authRequired,
      setupRequired: passwordUsers === 0,
      registrationMode: this.config.authRegistrationMode,
      allowWorkspaceCreate: this.config.allowUserWorkspaceCreate,
      providers: [],
    };
  }

  async seedDefaults(): Promise<void> {
    const now = new Date().toISOString();
    const existingWs = await this.db.getWorkspace(DEFAULT_WORKSPACE_ID);
    if (!existingWs) {
      const workspace: Workspace = {
        id: DEFAULT_WORKSPACE_ID,
        slug: DEFAULT_WORKSPACE_SLUG,
        name: DEFAULT_WORKSPACE_NAME,
        description: "Default local workspace seeded on startup.",
        createdAt: now,
        updatedAt: now,
      };
      await this.db.createWorkspace(workspace);
    }

    if (this.config.bootstrapAdminEmail && this.config.bootstrapAdminPassword) {
      const activePasswordAdmins =
        await this.db.countActivePlatformAdmins(true);
      if (activePasswordAdmins === 0) {
        const email = this.config.bootstrapAdminEmail.trim().toLowerCase();
        const passwordHash = await this.hashPassword(
          this.config.bootstrapAdminPassword,
        );
        const existingUser = await this.db.getUserByEmail(email);
        let adminUser: User;
        if (existingUser) {
          const updated = await this.db.updateUser(existingUser.user.id, {
            passwordHash,
            systemRole: "platform_admin",
            status: "active",
            updatedAt: now,
          });
          adminUser = updated?.user ?? existingUser.user;
        } else {
          const created = await this.db.createUser(
            {
              id: `usr_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
              email,
              name: email.split("@")[0] || "Platform Admin",
              systemRole: "platform_admin",
              status: "active",
              createdAt: now,
              updatedAt: now,
            },
            passwordHash,
          );
          adminUser = created.user;
        }

        const existingMembership = await this.db.getWorkspaceMemberByUserId(
          DEFAULT_WORKSPACE_ID,
          adminUser.id,
        );
        if (!existingMembership) {
          await this.db.createWorkspaceMember({
            id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
            workspaceId: DEFAULT_WORKSPACE_ID,
            userId: adminUser.id,
            email: adminUser.email,
            name: adminUser.name,
            role: "owner",
            createdAt: now,
            updatedAt: now,
          });
        } else if (existingMembership.role !== "owner") {
          await this.db.updateWorkspaceMemberRole(
            DEFAULT_WORKSPACE_ID,
            existingMembership.id,
            "owner",
            now,
          );
        }
      }
    }

    if (!this.config.authRequired) {
      const existingOwner = await this.db.getUserById(DEFAULT_OWNER_USER_ID);
      if (!existingOwner) {
        const existingByEmail =
          await this.db.getUserByEmail("owner@okf-kb.local");
        if (!existingByEmail) {
          await this.db.createUser(
            {
              id: DEFAULT_OWNER_USER_ID,
              email: "owner@okf-kb.local",
              name: "Local Owner",
              systemRole: "platform_admin",
              status: "active",
              createdAt: now,
              updatedAt: now,
            },
            null,
          );
        }
      }

      const members = await this.db.listWorkspaceMembers(DEFAULT_WORKSPACE_ID);
      if (members.length === 0) {
        const ownerMember: WorkspaceMember = {
          id: "mem-default-owner",
          workspaceId: DEFAULT_WORKSPACE_ID,
          userId: DEFAULT_OWNER_USER_ID,
          email: "owner@okf-kb.local",
          name: "Local Owner",
          role: "owner",
          createdAt: now,
          updatedAt: now,
        };
        await this.db.createWorkspaceMember(ownerMember);
      }
    }

    if (!this.isProdAuth()) {
      const devKeyHash = this.hashApiKey(this.config.devApiKey);
      const existingKey = await this.db.getApiKeyByHash(devKeyHash);
      if (!existingKey) {
        const apiKey: ApiKey = {
          id: DEFAULT_DEV_KEY_ID,
          workspaceId: DEFAULT_WORKSPACE_ID,
          name: "Local Dev Owner Key",
          prefix: this.config.devApiKey.slice(0, 12),
          role: "owner",
          createdAt: now,
        };
        await this.db.createApiKey({
          apiKey,
          keyHash: devKeyHash,
          isGlobalDevKey: true,
        });
      }
    }
  }

  async createWorkspaceApiKey(
    workspaceId: string,
    input: CreateApiKeyInput,
    createdByUserId?: string,
  ): Promise<{ apiKey: ApiKey; secretKey: string }> {
    const secretKey = `okf_${randomBytes(24).toString("hex")}`;
    const now = new Date().toISOString();
    const apiKey: ApiKey = {
      id: `key_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId,
      name: input.name,
      prefix: secretKey.slice(0, 12),
      role: input.role ?? "editor",
      ...(createdByUserId ? { createdByUserId } : {}),
      ...(input.scopes ? { scopes: input.scopes } : {}),
      ...(input.allowedKbIds ? { allowedKbIds: input.allowedKbIds } : {}),
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      createdAt: now,
    };
    await this.db.createApiKey({
      apiKey,
      keyHash: this.hashApiKey(secretKey),
      isGlobalDevKey: false,
    });
    return { apiKey, secretKey };
  }

  createInvitationToken(): { rawToken: string; tokenHash: string } {
    const rawToken = `okf_inv_${randomBytes(24).toString("hex")}`;
    return {
      rawToken,
      tokenHash: this.hashToken(rawToken),
    };
  }

  async createSession(params: {
    userId: string;
    clientType?: SessionClientType;
    userAgent?: string | null;
    ipAddress?: string | null;
  }): Promise<{
    session: StoredSessionRecord;
    rawToken: string;
    maxAgeSec: number;
  }> {
    const clientType = params.clientType ?? "web";
    const maxAgeSec =
      clientType === "cli"
        ? this.config.cliSessionTtlSec
        : this.config.sessionTtlSec;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + maxAgeSec * 1000).toISOString();
    const rawToken = `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
    const session: StoredSessionRecord = {
      id: `ses_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      userId: params.userId,
      tokenHash: this.hashToken(rawToken),
      clientType,
      userAgent: params.userAgent ?? null,
      ipAddress: params.ipAddress ?? null,
      expiresAt,
      lastSeenAt: nowIso,
      revokedAt: null,
      createdAt: nowIso,
    };
    await this.db.createSession(session);
    return { session, rawToken, maxAgeSec };
  }

  async validateSessionToken(rawToken: string): Promise<{
    session: StoredSessionRecord;
    user: User;
    renewedMaxAgeSec?: number;
  }> {
    const found = await this.db.getSessionByTokenHash(this.hashToken(rawToken));
    if (!found) {
      throw unauthorized("Invalid or expired session.");
    }
    const { session, user } = found;
    const nowMs = Date.now();
    if (session.revokedAt || Date.parse(session.expiresAt) <= nowMs) {
      throw unauthorized("Invalid or expired session.");
    }
    if (user.status !== "active") {
      throw unauthorized("User account is disabled.");
    }

    const ttlSec =
      session.clientType === "cli"
        ? this.config.cliSessionTtlSec
        : this.config.sessionTtlSec;
    const ttlMs = ttlSec * 1000;
    const remainingMs = Date.parse(session.expiresAt) - nowMs;
    const needsRenewal = remainingMs < ttlMs / 2;
    const lastSeenMs = Date.parse(session.lastSeenAt);
    const needsTouch =
      !Number.isFinite(lastSeenMs) ||
      nowMs - lastSeenMs >= LAST_SEEN_THROTTLE_MS;

    if (needsRenewal || needsTouch) {
      const nowIso = new Date(nowMs).toISOString();
      const nextExpiresAt = needsRenewal
        ? new Date(nowMs + ttlMs).toISOString()
        : undefined;
      await this.db
        .touchSession(session.id, {
          lastSeenAt: nowIso,
          ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
        })
        .catch(() => undefined);
      if (nextExpiresAt) {
        session.expiresAt = nextExpiresAt;
      }
      session.lastSeenAt = nowIso;
    }

    return {
      session,
      user,
      ...(needsRenewal ? { renewedMaxAgeSec: ttlSec } : {}),
    };
  }

  async revokeSession(sessionId: string, userId?: string): Promise<boolean> {
    return this.db.revokeSession(sessionId, new Date().toISOString(), userId);
  }

  async revokeAllUserSessions(
    userId: string,
    exceptSessionId?: string,
  ): Promise<number> {
    return this.db.revokeAllUserSessions(
      userId,
      new Date().toISOString(),
      exceptSessionId,
    );
  }

  async pruneExpiredSessions(): Promise<number> {
    return this.db.pruneExpiredSessions(new Date().toISOString());
  }

  shouldSetSecureCookie(request: Request): boolean {
    if (this.config.cookieSecure === "true") return true;
    if (this.config.cookieSecure === "false") return false;
    if (this.config.nodeEnv.toLowerCase() === "production") return true;
    if (request.url.startsWith("https://")) return true;
    if (this.config.trustProxy) {
      const forwardedProto = request.headers
        .get("x-forwarded-proto")
        ?.split(",")[0]
        ?.trim()
        .toLowerCase();
      if (forwardedProto === "https") return true;
    }
    return false;
  }

  getSessionCookieOptions(request: Request, maxAgeSec?: number) {
    return {
      path: "/",
      httpOnly: true,
      sameSite: this.config.cookieSameSite,
      secure: this.shouldSetSecureCookie(request),
      maxAge: maxAgeSec ?? this.config.sessionTtlSec,
    };
  }

  setSessionCookie(c: Context, rawToken: string, maxAgeSec?: number): void {
    setCookie(
      c,
      SESSION_COOKIE_NAME,
      rawToken,
      this.getSessionCookieOptions(c.req.raw, maxAgeSec),
    );
  }

  clearSessionCookie(c: Context): void {
    deleteCookie(c, SESSION_COOKIE_NAME, {
      path: "/",
      httpOnly: true,
      sameSite: this.config.cookieSameSite,
      secure: this.shouldSetSecureCookie(c.req.raw),
    });
  }

  extractRawApiKey(request: Request): string | null {
    const authHeader = request.headers.get("authorization");
    if (authHeader) {
      const match = /^Bearer\s+(.+)$/iu.exec(authHeader.trim());
      if (match?.[1]?.trim()) {
        return match[1].trim();
      }
    }
    const headerKey = request.headers.get("x-api-key")?.trim();
    return headerKey || null;
  }

  extractSessionCookie(request: Request): string | null {
    const cookieHeader = request.headers.get("cookie");
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      if (name === SESSION_COOKIE_NAME) {
        const value = part.slice(idx + 1).trim();
        if (!value) return null;
        return decodeCookieValue(value);
      }
    }
    return null;
  }

  extractClientIp(request: Request): string {
    if (this.config.trustProxy) {
      const forwarded = request.headers
        .get("x-forwarded-for")
        ?.split(",")[0]
        ?.trim();
      const realIp = request.headers.get("x-real-ip")?.trim();
      if (forwarded || realIp) {
        return forwarded || realIp || "direct";
      }
    }
    return "direct";
  }

  assertCsrfForCookieMutation(request: Request): void {
    if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
      return;
    }

    const secFetchSite = request.headers
      .get("sec-fetch-site")
      ?.trim()
      .toLowerCase();
    if (secFetchSite === "cross-site") {
      throw forbidden("Cross-site request blocked by CSRF protection.");
    }

    const originHeader = request.headers.get("origin")?.trim();
    const refererHeader = request.headers.get("referer")?.trim();
    const candidateOrigin = originHeader || extractOrigin(refererHeader);
    if (!candidateOrigin) {
      throw forbidden(
        "Missing Origin or Referer header for cookie-authenticated mutation.",
      );
    }

    const allowedOrigins = this.buildAllowedCsrfOrigins(request);
    const allowLocalDevWildcard =
      this.config.nodeEnv.toLowerCase() !== "production" &&
      this.config.corsOrigins.includes("*") &&
      isLocalDevOrigin(candidateOrigin);
    if (!allowedOrigins.has(candidateOrigin) && !allowLocalDevWildcard) {
      throw forbidden("Origin mismatch blocked by CSRF protection.");
    }
  }

  private buildAllowedCsrfOrigins(request: Request): Set<string> {
    const allowed = new Set<string>();
    const requestOrigin = extractOrigin(request.url);
    if (requestOrigin) {
      allowed.add(requestOrigin);
    }
    if (this.config.trustProxy) {
      const forwardedHost = request.headers
        .get("x-forwarded-host")
        ?.split(",")[0]
        ?.trim();
      const forwardedProto =
        request.headers
          .get("x-forwarded-proto")
          ?.split(",")[0]
          ?.trim()
          .toLowerCase() ??
        (request.url.startsWith("https://") ? "https" : "http");
      if (forwardedHost) {
        allowed.add(`${forwardedProto}://${forwardedHost}`);
      }
    }
    for (const origin of this.config.corsOrigins) {
      if (origin !== "*") {
        allowed.add(origin);
      }
    }
    return allowed;
  }

  async checkAuthIpRateLimit(
    request: Request,
  ): Promise<{ allowed: boolean; retryAfterSec: number }> {
    const ip = this.extractClientIp(request);
    const key = `auth-ip:${ip}`;
    const result = await this.incrementWindowCounter(
      key,
      AUTH_IP_WINDOW_MS,
      this.ipBuckets,
    );
    return {
      allowed: result.count <= AUTH_IP_MAX_ATTEMPTS,
      retryAfterSec: result.retryAfterSec,
    };
  }

  async checkEmailLockout(
    email: string,
  ): Promise<{ locked: boolean; retryAfterSec: number }> {
    const normalized = email.trim().toLowerCase();
    const redis = this.getRedis();
    if (redis) {
      const redisKey = `okf:auth:fail:${hashShort(normalized)}`;
      const raw = await redis.get(redisKey).catch(() => null);
      const count = raw ? Number(raw) : 0;
      if (Number.isFinite(count) && count >= LOGIN_LOCKOUT_THRESHOLD) {
        const ttlMs = await redis
          .pttl(redisKey)
          .catch(() => LOGIN_LOCKOUT_WINDOW_MS);
        return {
          locked: true,
          retryAfterSec: Math.max(
            1,
            Math.ceil((ttlMs > 0 ? ttlMs : LOGIN_LOCKOUT_WINDOW_MS) / 1000),
          ),
        };
      }
      return { locked: false, retryAfterSec: 0 };
    }

    const now = Date.now();
    this.pruneMemoryBuckets(now);
    const cutoff = now - LOGIN_LOCKOUT_WINDOW_MS;
    const bucket = this.emailFailureBuckets.get(normalized);
    if (!bucket) return { locked: false, retryAfterSec: 0 };
    const active = bucket.timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.emailFailureBuckets.delete(normalized);
      return { locked: false, retryAfterSec: 0 };
    }
    bucket.timestamps = active;
    if (active.length >= LOGIN_LOCKOUT_THRESHOLD) {
      const oldest = active[0] ?? now;
      return {
        locked: true,
        retryAfterSec: Math.max(
          1,
          Math.ceil((oldest + LOGIN_LOCKOUT_WINDOW_MS - now) / 1000),
        ),
      };
    }
    return { locked: false, retryAfterSec: 0 };
  }

  async recordLoginFailure(email: string): Promise<{
    locked: boolean;
    attempts: number;
    retryAfterSec: number;
  }> {
    const normalized = email.trim().toLowerCase();
    const redis = this.getRedis();
    if (redis) {
      const redisKey = `okf:auth:fail:${hashShort(normalized)}`;
      const raw = await redis
        .eval(RATE_LIMIT_LUA, 1, redisKey, LOGIN_LOCKOUT_WINDOW_MS)
        .catch(() => null);
      const count = Number(raw);
      if (Number.isFinite(count)) {
        const ttlMs = await redis
          .pttl(redisKey)
          .catch(() => LOGIN_LOCKOUT_WINDOW_MS);
        return {
          locked: count >= LOGIN_LOCKOUT_THRESHOLD,
          attempts: count,
          retryAfterSec: Math.max(
            1,
            Math.ceil((ttlMs > 0 ? ttlMs : LOGIN_LOCKOUT_WINDOW_MS) / 1000),
          ),
        };
      }
    }

    const result = this.incrementMemoryBucket(
      normalized,
      LOGIN_LOCKOUT_WINDOW_MS,
      this.emailFailureBuckets,
    );
    return {
      locked: result.count >= LOGIN_LOCKOUT_THRESHOLD,
      attempts: result.count,
      retryAfterSec: result.retryAfterSec,
    };
  }

  async resetLoginFailures(email: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    this.emailFailureBuckets.delete(normalized);
    const redis = this.getRedis();
    if (redis) {
      const redisKey = `okf:auth:fail:${hashShort(normalized)}`;
      await redis.del(redisKey).catch(() => undefined);
    }
  }

  private async incrementWindowCounter(
    key: string,
    windowMs: number,
    memoryMap: Map<string, MemoryRateBucket>,
  ): Promise<{ count: number; retryAfterSec: number }> {
    const redis = this.getRedis();
    if (redis) {
      const now = Date.now();
      const slot = Math.floor(now / windowMs);
      const redisKey = `okf:auth:rl:${slot}:${hashShort(key)}`;
      const raw = await redis
        .eval(RATE_LIMIT_LUA, 1, redisKey, windowMs + 1000)
        .catch(() => null);
      const count = Number(raw);
      if (Number.isFinite(count)) {
        const resetMs = (slot + 1) * windowMs;
        return {
          count,
          retryAfterSec: Math.max(1, Math.ceil((resetMs - now) / 1000)),
        };
      }
    }
    return this.incrementMemoryBucket(key, windowMs, memoryMap);
  }

  private incrementMemoryBucket(
    key: string,
    windowMs: number,
    memoryMap: Map<string, MemoryRateBucket>,
  ): { count: number; retryAfterSec: number } {
    const now = Date.now();
    this.pruneMemoryBuckets(now);
    const cutoff = now - windowMs;
    const existing = memoryMap.get(key)?.timestamps ?? [];
    const active = existing.filter((ts) => ts > cutoff);
    active.push(now);
    memoryMap.set(key, { timestamps: active });
    const oldest = active[0] ?? now;
    return {
      count: active.length,
      retryAfterSec: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
    };
  }

  private pruneMemoryBuckets(now: number): void {
    if (now - this.lastBucketPrune < AUTH_IP_WINDOW_MS) return;
    const ipCutoff = now - AUTH_IP_WINDOW_MS;
    for (const [k, bucket] of this.ipBuckets) {
      const recent = bucket.timestamps.filter((ts) => ts > ipCutoff);
      if (recent.length === 0) this.ipBuckets.delete(k);
      else bucket.timestamps = recent;
    }
    const emailCutoff = now - LOGIN_LOCKOUT_WINDOW_MS;
    for (const [k, bucket] of this.emailFailureBuckets) {
      const recent = bucket.timestamps.filter((ts) => ts > emailCutoff);
      if (recent.length === 0) this.emailFailureBuckets.delete(k);
      else bucket.timestamps = recent;
    }
    this.lastBucketPrune = now;
  }

  async resolveAuthPrincipal(
    request: Request,
  ): Promise<ResolvePrincipalResult> {
    const rawHeaderToken = this.extractRawApiKey(request);
    if (rawHeaderToken) {
      if (rawHeaderToken.startsWith(SESSION_TOKEN_PREFIX)) {
        const { session, user } =
          await this.validateSessionToken(rawHeaderToken);
        return {
          principal: {
            kind: "session",
            authenticated: true,
            userId: user.id,
            email: user.email,
            actorName: user.name,
            systemRole: user.systemRole,
            sessionId: session.id,
            allowedScopes: null,
            allowedKbIds: null,
            isGlobalDev: false,
          },
        };
      }

      const record = await this.db.getApiKeyByHash(
        this.hashApiKey(rawHeaderToken),
      );
      if (!record || record.apiKey.revokedAt) {
        throw unauthorized("Invalid or revoked API key.");
      }
      if (record.isGlobalDevKey && this.isProdAuth()) {
        throw unauthorized("Development API key is disabled in production.");
      }
      if (
        record.apiKey.expiresAt &&
        Date.parse(record.apiKey.expiresAt) <= Date.now()
      ) {
        throw unauthorized("API key has expired.");
      }

      await this.db
        .touchApiKeyLastUsed(record.apiKey.id, new Date().toISOString())
        .catch(() => undefined);

      return {
        principal: {
          kind: "api_key",
          authenticated: true,
          ...(record.apiKey.createdByUserId
            ? { userId: record.apiKey.createdByUserId }
            : {}),
          actorName: record.apiKey.name,
          systemRole: record.isGlobalDevKey ? "platform_admin" : "user",
          apiKeyId: record.apiKey.id,
          scopedWorkspaceId: record.apiKey.workspaceId,
          scopedRole: record.apiKey.role,
          allowedScopes: record.apiKey.scopes ?? null,
          allowedKbIds: record.apiKey.allowedKbIds ?? null,
          isGlobalDev: record.isGlobalDevKey,
        },
      };
    }

    const rawCookieToken = this.extractSessionCookie(request);
    if (rawCookieToken) {
      const { session, user, renewedMaxAgeSec } =
        await this.validateSessionToken(rawCookieToken);
      this.assertCsrfForCookieMutation(request);
      return {
        principal: {
          kind: "session",
          authenticated: true,
          userId: user.id,
          email: user.email,
          actorName: user.name,
          systemRole: user.systemRole,
          sessionId: session.id,
          allowedScopes: null,
          allowedKbIds: null,
          isGlobalDev: false,
        },
        ...(renewedMaxAgeSec !== undefined
          ? {
              refreshedCookieToken: rawCookieToken,
              refreshedMaxAgeSec: renewedMaxAgeSec,
            }
          : {}),
      };
    }

    if (this.config.authRequired) {
      throw unauthorized(
        "Missing authentication. Sign in or provide Authorization: Bearer <token> or X-API-Key header.",
      );
    }

    return {
      principal: {
        kind: "dev_fallback",
        authenticated: false,
        userId: DEFAULT_OWNER_USER_ID,
        email: "owner@okf-kb.local",
        actorName: "local-dev",
        systemRole: "platform_admin",
        scopedWorkspaceId: DEFAULT_WORKSPACE_ID,
        scopedRole: "owner",
        allowedScopes: null,
        allowedKbIds: null,
        isGlobalDev: true,
      },
    };
  }

  async resolveAuthContext(request: Request): Promise<AuthContext> {
    const { principal } = await this.resolveAuthPrincipal(request);
    return principalToAuthContext(principal);
  }

  async resolveWorkspacePermissions(
    actor: AuthPrincipal | AuthContext,
    workspaceId: string,
  ): Promise<ResolvedWorkspacePermissions> {
    const principal = isAuthPrincipal(actor)
      ? actor
      : authContextToPrincipal(actor);

    let role: RbacRole;
    let platformAdminOverride = false;

    if (principal.kind === "dev_fallback" || principal.kind === "system") {
      role = "owner";
    } else if (principal.kind === "session") {
      if (!principal.userId) {
        throw unauthorized("Invalid session principal.");
      }
      const member = await this.db.getWorkspaceMemberByUserId(
        workspaceId,
        principal.userId,
      );
      if (member) {
        if (
          principal.systemRole === "platform_admin" &&
          member.role !== "owner"
        ) {
          role = "owner";
          platformAdminOverride = true;
        } else {
          role = member.role;
        }
      } else if (principal.systemRole === "platform_admin") {
        role = "owner";
        platformAdminOverride = true;
      } else {
        throw forbidden(
          `User does not have access to workspace "${workspaceId}".`,
        );
      }
    } else {
      if (
        !principal.isGlobalDev &&
        principal.scopedWorkspaceId !== workspaceId
      ) {
        throw forbidden(
          `API key is scoped to workspace "${principal.scopedWorkspaceId}" and cannot access "${workspaceId}".`,
        );
      }
      role = principal.scopedRole ?? "viewer";
    }

    const permissions =
      principal.kind === "api_key" && principal.allowedScopes != null
        ? computeEffectivePermissions(role, principal.allowedScopes)
        : computeEffectivePermissions(role, null);

    return { role, permissions, platformAdminOverride };
  }

  async assertWorkspacePermission(
    actor: AuthPrincipal | AuthContext,
    workspaceId: string,
    permission: Permission,
  ): Promise<ResolvedWorkspacePermissions> {
    const resolved = await this.resolveWorkspacePermissions(actor, workspaceId);
    if (!resolved.permissions.has(permission)) {
      throw forbidden(`Action requires permission "${permission}".`);
    }
    return resolved;
  }

  async assertKbPermission(
    actor: AuthPrincipal | AuthContext,
    kbId: string,
    permission: Permission,
  ): Promise<ResolvedKbPermissions> {
    const kb = await this.db.getKnowledgeBase(kbId);
    if (!kb) {
      throw notFound(`Knowledge base "${kbId}" not found.`);
    }
    const resolved = await this.assertWorkspacePermission(
      actor,
      kb.workspaceId,
      permission,
    );
    const principal = isAuthPrincipal(actor)
      ? actor
      : authContextToPrincipal(actor);
    if (
      principal.allowedKbIds != null &&
      !principal.allowedKbIds.includes(kb.id)
    ) {
      throw forbidden(
        `API key is not authorized for knowledge base "${kbId}".`,
      );
    }
    return { ...resolved, kb };
  }
}

export function assertRole(auth: AuthContext, minimum: RbacRole): void {
  if (!hasMinimumRole(auth.role, minimum)) {
    throw forbidden(
      `Action requires role "${minimum}" or higher (current role: "${auth.role}").`,
    );
  }
}

export function assertWorkspaceAccess(
  auth: AuthContext,
  workspaceId: string,
  minimum: RbacRole,
): void {
  if (!auth.isGlobalDev && auth.workspaceId !== workspaceId) {
    throw forbidden(
      `API key is scoped to workspace "${auth.workspaceId}" and cannot access "${workspaceId}".`,
    );
  }
  assertRole(auth, minimum);
}

export function createAuthMiddleware(
  authService: AuthService,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const { principal, refreshedCookieToken, refreshedMaxAgeSec } =
      await authService.resolveAuthPrincipal(c.req.raw);
    const requestId = c.get("requestId");
    const traceId = c.get("traceId");
    const enrichedPrincipal: AuthPrincipal = {
      ...principal,
      ...(requestId ? { requestId } : {}),
      ...(traceId ? { traceId } : {}),
    };
    const auth = principalToAuthContext(enrichedPrincipal);
    c.set("principal", enrichedPrincipal);
    c.set("auth", auth);
    if (refreshedCookieToken) {
      authService.setSessionCookie(c, refreshedCookieToken, refreshedMaxAgeSec);
    }
    updateRequestContext({
      workspaceId: auth.workspaceId,
      actorKeyId: auth.apiKeyId,
      actorRole: auth.role,
    });
    await next();
  };
}

export function createAuthRateLimitMiddleware(
  authService: AuthService,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const check = await authService.checkAuthIpRateLimit(c.req.raw);
    if (!check.allowed) {
      c.header("Retry-After", String(check.retryAfterSec));
      throw tooManyRequests(
        `Too many authentication attempts. Retry after ${check.retryAfterSec}s.`,
      );
    }
    await next();
  };
}

function decodeCookieValue(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractOrigin(urlStr: string | undefined): string | null {
  if (!urlStr) return null;
  try {
    return new URL(urlStr).origin;
  } catch {
    return null;
  }
}

function hashShort(value: string): string {
  return new Bun.CryptoHasher("sha256")
    .update(value)
    .digest("hex")
    .slice(0, 24);
}
