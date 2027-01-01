import { randomBytes, randomUUID } from "node:crypto";
import type * as S from "@okf-kb/shared";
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
import { computeEffectivePermissions, hasMinimumRole } from "@okf-kb/shared";

export { hasMinimumRole } from "@okf-kb/shared";
export const DEFAULT_WORKSPACE_ID = "ws-default";
export const DEFAULT_WORKSPACE_SLUG = "default";
export const DEFAULT_WORKSPACE_NAME = "Default Workspace";
export const DEFAULT_DEV_KEY_ID = "key-dev-default";
export const DEFAULT_OWNER_USER_ID = "user-default-owner";
export const SESSION_COOKIE_NAME = "okf_session";
export const SESSION_TOKEN_PREFIX = "okf_ses_";

const WIN_5M = 300_000;
const IP_MAX = 10;
const LOCK_WIN_MS = 900_000;
const LOCK_MAX = 5;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOCAL_ORIGIN_RE =
  /^https?:\/\/((?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/iu;
const SESSION_COOKIE_RE = new RegExp(
  `(?:^|;)\\s*${SESSION_COOKIE_NAME}\\s*=\\s*([^;]*)`,
);
const ARGON2 = {
  algorithm: "argon2id" as const,
  memoryCost: 65536,
  timeCost: 2,
};
const RL_LUA =
  "local c = redis.call('INCR', KEYS[1]) if c == 1 or redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return c";
export const isLocalDevOrigin = (origin: string) =>
  LOCAL_ORIGIN_RE.test(origin);

export interface AuthPrincipal {
  kind: S.AuthType;
  authenticated: boolean;
  userId?: string;
  email?: string;
  actorName: string;
  systemRole: S.SystemRole;
  sessionId?: string;
  apiKeyId?: string;
  scopedWorkspaceId?: string;
  scopedRole?: S.RbacRole;
  allowedScopes?: readonly S.ApiKeyScope[] | null;
  allowedKbIds?: readonly string[] | null;
  isGlobalDev: boolean;
  requestId?: string;
  traceId?: string;
}
export const workspaceSystemPrincipal = (
  scopedWorkspaceId: string,
  actorName: string,
  extra?: Partial<AuthPrincipal>,
): AuthPrincipal => ({
  kind: "system",
  authenticated: true,
  actorName,
  systemRole: "platform_admin",
  scopedWorkspaceId,
  scopedRole: "owner",
  isGlobalDev: true,
  ...extra,
});
export interface AuthContext extends Omit<
  AuthPrincipal,
  "kind" | "systemRole" | "scopedWorkspaceId" | "scopedRole"
> {
  workspaceId: string;
  role: S.RbacRole;
  kind?: S.AuthType;
  systemRole?: S.SystemRole;
}
export interface AppVariables {
  auth: AuthContext;
  principal?: AuthPrincipal;
  requestId: string;
  traceId: string;
}
export interface ResolvedWorkspacePermissions {
  role: S.RbacRole;
  permissions: Set<S.Permission>;
  platformAdminOverride: boolean;
}
export interface ResolvedKbPermissions extends ResolvedWorkspacePermissions {
  kb: S.KnowledgeBase;
}
export interface ResolvePrincipalResult {
  principal: AuthPrincipal;
  refreshedCookieToken?: string;
  refreshedMaxAgeSec?: number;
}
export interface AuthServiceOptions {
  getRedis?: () => RedisClient | null;
}

type Actor = AuthPrincipal | AuthContext;
const noop = () => undefined;
const uid = (p: string, n = 16) =>
  `${p}_${randomUUID().replaceAll("-", "").slice(0, n)}`;
const nowIso = () => new Date().toISOString();
const retrySec = (ms: number) => Math.max(1, Math.ceil(ms / 1000));
const firstHdr = (r: Request, k: string) =>
  r.headers.get(k)?.split(",")[0]?.trim();
const hashShort = (v: string) =>
  new Bun.CryptoHasher("sha256").update(v).digest("hex").slice(0, 24);
const opt = <T extends object>(o: T) =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => Boolean(v)),
  ) as Partial<T>;
const failKey = (email: string) => {
  const norm = email.trim().toLowerCase();
  return [norm, `okf:auth:fail:${hashShort(norm)}`] as const;
};
const wsScopeErr = (cur: string | undefined, target: string) =>
  forbidden(
    `API key is scoped to workspace "${cur}" and cannot access "${target}".`,
  );
const tryOr = <T>(fn: () => T, fb: T) => {
  try {
    return fn();
  } catch {
    return fb;
  }
};
const extractOrigin = (s?: string) =>
  s ? tryOr(() => new URL(s).origin, null) : null;

export function principalToAuthContext(p: AuthPrincipal): AuthContext {
  const { scopedWorkspaceId, scopedRole, ...rest } = p;
  const role =
    scopedRole ?? (p.systemRole === "platform_admin" ? "owner" : "viewer");
  return {
    ...rest,
    workspaceId: scopedWorkspaceId ?? DEFAULT_WORKSPACE_ID,
    role,
  };
}
export function authContextToPrincipal(a: AuthContext): AuthPrincipal {
  const { workspaceId, role, ...rest } = a;
  const kind =
    a.kind ??
    (a.sessionId
      ? "session"
      : a.apiKeyId
        ? "api_key"
        : a.authenticated
          ? "system"
          : "dev_fallback");
  const systemRole =
    a.systemRole ?? (a.isGlobalDev ? "platform_admin" : "user");
  return {
    ...rest,
    kind,
    systemRole,
    scopedWorkspaceId: workspaceId,
    scopedRole: role,
  };
}
const toP = (v: Actor): AuthPrincipal =>
  "kind" in v && typeof v.kind === "string" && !("role" in v)
    ? v
    : authContextToPrincipal(v);
const sesP = (s: StoredSessionRecord, u: S.User): AuthPrincipal => ({
  kind: "session",
  authenticated: true,
  userId: u.id,
  email: u.email,
  actorName: u.name,
  systemRole: u.systemRole,
  sessionId: s.id,
  allowedScopes: null,
  allowedKbIds: null,
  isGlobalDev: false,
});
const DEV_P: AuthPrincipal = {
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
};
async function redisRetrySec(r: RedisClient, k: string, fbMs: number) {
  const ttl = await r.pttl(k).catch(() => fbMs);
  return retrySec(ttl > 0 ? ttl : fbMs);
}

export class AuthService {
  private getRedis: () => RedisClient | null;
  private dummyHashPromise: Promise<string> | null = null;
  private readonly ipBuckets = new Map<string, number[]>();
  private readonly failBuckets = new Map<string, number[]>();
  private lastPrune = Date.now();
  constructor(
    private readonly db: DatabaseStore,
    private readonly config: ServerConfig,
    options?: AuthServiceOptions,
  ) {
    this.getRedis = options?.getRedis ?? (() => null);
  }
  setRedisProvider = (fn: () => RedisClient | null) => {
    this.getRedis = fn;
  };
  isProdAuth = () =>
    this.config.authRequired &&
    this.config.nodeEnv.toLowerCase() === "production";
  hashToken = (raw: string) =>
    new Bun.CryptoHasher("sha256", this.config.apiKeySecret)
      .update(raw)
      .digest("hex");
  hashApiKey = (raw: string) => this.hashToken(raw);
  hashPassword = (pw: string) => Bun.password.hash(pw, ARGON2);
  verifyPassword = (pw: string, hash: string) => Bun.password.verify(pw, hash);
  async verifyDummyPassword(pw: string) {
    this.dummyHashPromise ??= Bun.password.hash(
      "okf-dummy-timing-guard-password",
      ARGON2,
    );
    await Bun.password.verify(pw, await this.dummyHashPromise);
  }
  async getStatus(): Promise<S.AuthStatus> {
    const c = this.config;
    return {
      authRequired: c.authRequired,
      setupRequired: (await this.db.countPasswordUsers()) === 0,
      registrationMode: c.authRegistrationMode,
      allowWorkspaceCreate: c.allowUserWorkspaceCreate,
      providers: [],
    };
  }
  async seedDefaults(db: DatabaseStore) {
    const now = nowIso();
    const ts = { createdAt: now, updatedAt: now };
    const ws = DEFAULT_WORKSPACE_ID;
    const cfg = this.config;
    const mkU = (id: string, email: string, name: string): S.User => ({
      id,
      email,
      name,
      systemRole: "platform_admin",
      status: "active",
      ...ts,
    });
    const mkM = (id: string, u: S.User): S.WorkspaceMember => ({
      id,
      workspaceId: ws,
      userId: u.id,
      email: u.email,
      name: u.name,
      role: "owner",
      ...ts,
    });
    if (!(await db.getWorkspace(ws))) {
      await db.createWorkspace({
        id: ws,
        slug: DEFAULT_WORKSPACE_SLUG,
        name: DEFAULT_WORKSPACE_NAME,
        description: "Default local workspace seeded on startup.",
        ...ts,
      });
    }
    if (
      cfg.bootstrapAdminEmail &&
      cfg.bootstrapAdminPassword &&
      (await db.countActivePlatformAdmins(true)) === 0
    ) {
      const email = cfg.bootstrapAdminEmail.trim().toLowerCase();
      const passwordHash = await this.hashPassword(cfg.bootstrapAdminPassword);
      const ex = await db.getUserByEmail(email);
      const admin = ex
        ? ((
            await db.updateUser(ex.user.id, {
              passwordHash,
              systemRole: "platform_admin",
              status: "active",
              updatedAt: now,
            })
          )?.user ?? ex.user)
        : (
            await db.createUser(
              mkU(uid("usr"), email, email.split("@")[0] || "Platform Admin"),
              passwordHash,
            )
          ).user;
      const m = await db.getWorkspaceMemberByUserId(ws, admin.id);
      if (!m) await db.createWorkspaceMember(mkM(uid("mem", 12), admin));
      else if (m.role !== "owner")
        await db.updateWorkspaceMemberRole(ws, m.id, "owner", now);
    }
    if (!cfg.authRequired) {
      const owner = mkU(
        DEFAULT_OWNER_USER_ID,
        "owner@okf-kb.local",
        "Local Owner",
      );
      if (
        !(await db.getUserById(owner.id)) &&
        !(await db.getUserByEmail(owner.email))
      )
        await db.createUser(owner, null);
      if ((await db.listWorkspaceMembers(ws)).length === 0)
        await db.createWorkspaceMember(mkM("mem-default-owner", owner));
    }
    if (!this.isProdAuth()) {
      const keyHash = this.hashApiKey(cfg.devApiKey);
      if (!(await db.getApiKeyByHash(keyHash))) {
        const apiKey: S.ApiKey = {
          id: DEFAULT_DEV_KEY_ID,
          workspaceId: ws,
          name: "Local Dev Owner Key",
          prefix: cfg.devApiKey.slice(0, 12),
          role: "owner",
          createdAt: now,
        };
        await db.createApiKey({ apiKey, keyHash, isGlobalDevKey: true });
      }
    }
  }
  async createWorkspaceApiKey(
    workspaceId: string,
    inp: S.CreateApiKeyInput,
    createdByUserId?: string,
  ): Promise<{ apiKey: S.ApiKey; secretKey: string }> {
    const secretKey = `okf_${randomBytes(24).toString("hex")}`;
    const { name, role = "editor", scopes, allowedKbIds, expiresAt } = inp;
    const apiKey: S.ApiKey = {
      id: uid("key"),
      workspaceId,
      name,
      prefix: secretKey.slice(0, 12),
      role,
      ...opt({ createdByUserId, scopes, allowedKbIds, expiresAt }),
      createdAt: nowIso(),
    };
    await this.db.createApiKey({
      apiKey,
      keyHash: this.hashApiKey(secretKey),
      isGlobalDevKey: false,
    });
    return { apiKey, secretKey };
  }
  createInvitationToken() {
    const rawToken = `okf_inv_${randomBytes(24).toString("hex")}`;
    return { rawToken, tokenHash: this.hashToken(rawToken) };
  }
  private sessionTtl = (t: S.SessionClientType) =>
    t === "cli" ? this.config.cliSessionTtlSec : this.config.sessionTtlSec;
  async createSession(p: {
    userId: string;
    clientType?: S.SessionClientType;
    userAgent?: string | null;
    ipAddress?: string | null;
  }) {
    const {
      userId,
      clientType = "web",
      userAgent = null,
      ipAddress = null,
    } = p;
    const maxAgeSec = this.sessionTtl(clientType);
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const rawToken = `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString("hex")}`;
    const session: StoredSessionRecord = {
      id: uid("ses"),
      userId,
      tokenHash: this.hashToken(rawToken),
      clientType,
      userAgent,
      ipAddress,
      expiresAt: new Date(nowMs + maxAgeSec * 1000).toISOString(),
      lastSeenAt: now,
      revokedAt: null,
      createdAt: now,
    };
    await this.db.createSession(session);
    return { session, rawToken, maxAgeSec };
  }
  async validateSessionToken(rawToken: string) {
    const found = await this.db.getSessionByTokenHash(this.hashToken(rawToken));
    const nowMs = Date.now();
    if (
      !found ||
      found.session.revokedAt ||
      Date.parse(found.session.expiresAt) <= nowMs
    )
      throw unauthorized("Invalid or expired session.");
    const { session, user } = found;
    if (user.status !== "active")
      throw unauthorized("User account is disabled.");
    const ttlSec = this.sessionTtl(session.clientType);
    const ttlMs = ttlSec * 1000;
    const renew = Date.parse(session.expiresAt) - nowMs < ttlMs / 2;
    const lastMs = Date.parse(session.lastSeenAt);
    if (renew || !Number.isFinite(lastMs) || nowMs - lastMs >= WIN_5M) {
      const lastSeenAt = new Date(nowMs).toISOString();
      const expiresAt = renew
        ? new Date(nowMs + ttlMs).toISOString()
        : undefined;
      await this.db
        .touchSession(session.id, { lastSeenAt, ...opt({ expiresAt }) })
        .catch(noop);
      if (expiresAt) session.expiresAt = expiresAt;
      session.lastSeenAt = lastSeenAt;
    }
    return { session, user, ...(renew ? { renewedMaxAgeSec: ttlSec } : {}) };
  }
  revokeSession = (id: string, userId?: string) =>
    this.db.revokeSession(id, nowIso(), userId);
  revokeAllUserSessions = (userId: string, exceptId?: string) =>
    this.db.revokeAllUserSessions(userId, nowIso(), exceptId);
  pruneExpiredSessions = () => this.db.pruneExpiredSessions(nowIso());
  shouldSetSecureCookie(req: Request): boolean {
    const cs = this.config.cookieSecure;
    if (cs === "true" || cs === "false") return cs === "true";
    const fwd =
      this.config.trustProxy &&
      firstHdr(req, "x-forwarded-proto")?.toLowerCase() === "https";
    return (
      this.config.nodeEnv.toLowerCase() === "production" ||
      req.url.startsWith("https://") ||
      fwd
    );
  }
  getSessionCookieOptions(req: Request, maxAge?: number) {
    return {
      path: "/",
      httpOnly: true,
      sameSite: this.config.cookieSameSite,
      secure: this.shouldSetSecureCookie(req),
      maxAge: maxAge ?? this.config.sessionTtlSec,
    };
  }
  setSessionCookie = (c: Context, tok: string, maxAge?: number) => {
    setCookie(
      c,
      SESSION_COOKIE_NAME,
      tok,
      this.getSessionCookieOptions(c.req.raw, maxAge),
    );
  };
  clearSessionCookie(c: Context) {
    const { maxAge: _m, ...opts } = this.getSessionCookieOptions(c.req.raw);
    deleteCookie(c, SESSION_COOKIE_NAME, opts);
  }
  extractRawApiKey(req: Request): string | null {
    const h = req.headers.get("authorization");
    const m = h ? /^Bearer\s+(.+)$/iu.exec(h.trim()) : null;
    return m?.[1]?.trim() || req.headers.get("x-api-key")?.trim() || null;
  }
  extractSessionCookie(req: Request): string | null {
    const v = SESSION_COOKIE_RE.exec(
      req.headers.get("cookie") ?? "",
    )?.[1]?.trim();
    return v ? tryOr(() => decodeURIComponent(v), v) : null;
  }
  extractClientIp(req: Request): string {
    if (!this.config.trustProxy) return "direct";
    return (
      firstHdr(req, "x-forwarded-for") ||
      req.headers.get("x-real-ip")?.trim() ||
      "direct"
    );
  }
  assertCsrfForCookieMutation(req: Request) {
    if (!MUTATING.has(req.method.toUpperCase())) return;
    const h = (k: string) => req.headers.get(k)?.trim();
    if (h("sec-fetch-site")?.toLowerCase() === "cross-site")
      throw forbidden("Cross-site request blocked by CSRF protection.");
    const origin = h("origin") || extractOrigin(h("referer"));
    if (!origin)
      throw forbidden(
        "Missing Origin or Referer header for cookie-authenticated mutation.",
      );
    const allowed = new Set(this.config.corsOrigins.filter((o) => o !== "*"));
    const own = extractOrigin(req.url);
    if (own) allowed.add(own);
    const host = this.config.trustProxy
      ? firstHdr(req, "x-forwarded-host")
      : undefined;
    if (host) {
      const proto =
        firstHdr(req, "x-forwarded-proto")?.toLowerCase() ??
        (req.url.startsWith("https://") ? "https" : "http");
      allowed.add(`${proto}://${host}`);
    }
    const wild =
      this.config.nodeEnv.toLowerCase() !== "production" &&
      this.config.corsOrigins.includes("*") &&
      isLocalDevOrigin(origin);
    if (!allowed.has(origin) && !wild)
      throw forbidden("Origin mismatch blocked by CSRF protection.");
  }
  private async evalRedis(r: RedisClient, k: string, ttlMs: number) {
    const n = Number(await r.eval(RL_LUA, 1, k, ttlMs).catch(() => null));
    return Number.isFinite(n) ? n : null;
  }
  private bucket(
    map: Map<string, number[]>,
    key: string,
    winMs: number,
    add: boolean,
  ) {
    const now = Date.now();
    if (now - this.lastPrune >= WIN_5M) {
      for (const [m, w] of [
        [this.ipBuckets, WIN_5M],
        [this.failBuckets, LOCK_WIN_MS],
      ] as const) {
        for (const [k, list] of m) {
          const recent = list.filter((ts) => ts > now - w);
          if (recent.length) m.set(k, recent);
          else m.delete(k);
        }
      }
      this.lastPrune = now;
    }
    const act = (map.get(key) ?? []).filter((ts) => ts > now - winMs);
    if (add) act.push(now);
    if (act.length) map.set(key, act);
    else map.delete(key);
    return {
      count: act.length,
      retryAfterSec: act.length ? retrySec(act[0]! + winMs - now) : 0,
    };
  }
  async checkAuthIpRateLimit(req: Request) {
    const key = `auth-ip:${this.extractClientIp(req)}`;
    const redis = this.getRedis();
    if (redis) {
      const now = Date.now();
      const slot = Math.floor(now / WIN_5M);
      const n = await this.evalRedis(
        redis,
        `okf:auth:rl:${slot}:${hashShort(key)}`,
        WIN_5M + 1000,
      );
      if (n !== null)
        return {
          allowed: n <= IP_MAX,
          retryAfterSec: retrySec((slot + 1) * WIN_5M - now),
        };
    }
    const r = this.bucket(this.ipBuckets, key, WIN_5M, true);
    return { allowed: r.count <= IP_MAX, retryAfterSec: r.retryAfterSec };
  }
  async checkEmailLockout(email: string) {
    const [norm, rk] = failKey(email);
    const redis = this.getRedis();
    if (redis) {
      const n = Number((await redis.get(rk).catch(() => null)) ?? 0);
      const locked = Number.isFinite(n) && n >= LOCK_MAX;
      return {
        locked,
        retryAfterSec: locked ? await redisRetrySec(redis, rk, LOCK_WIN_MS) : 0,
      };
    }
    const r = this.bucket(this.failBuckets, norm, LOCK_WIN_MS, false);
    const locked = r.count >= LOCK_MAX;
    return { locked, retryAfterSec: locked ? r.retryAfterSec : 0 };
  }
  async recordLoginFailure(email: string) {
    const [norm, rk] = failKey(email);
    const redis = this.getRedis();
    if (redis) {
      const n = await this.evalRedis(redis, rk, LOCK_WIN_MS);
      if (n !== null) {
        const retryAfterSec = await redisRetrySec(redis, rk, LOCK_WIN_MS);
        return { locked: n >= LOCK_MAX, attempts: n, retryAfterSec };
      }
    }
    const r = this.bucket(this.failBuckets, norm, LOCK_WIN_MS, true);
    return {
      locked: r.count >= LOCK_MAX,
      attempts: r.count,
      retryAfterSec: r.retryAfterSec,
    };
  }
  async resetLoginFailures(email: string) {
    const [norm, rk] = failKey(email);
    this.failBuckets.delete(norm);
    await this.getRedis()?.del(rk).catch(noop);
  }
  async resolveAuthPrincipal(req: Request): Promise<ResolvePrincipalResult> {
    const hdrTok = this.extractRawApiKey(req);
    if (hdrTok) {
      if (hdrTok.startsWith(SESSION_TOKEN_PREFIX)) {
        const { session, user } = await this.validateSessionToken(hdrTok);
        return { principal: sesP(session, user) };
      }
      const rec = await this.db.getApiKeyByHash(this.hashApiKey(hdrTok));
      const k = rec?.apiKey;
      if (!rec || !k || k.revokedAt)
        throw unauthorized("Invalid or revoked API key.");
      if (rec.isGlobalDevKey && this.isProdAuth())
        throw unauthorized("Development API key is disabled in production.");
      if (k.expiresAt && Date.parse(k.expiresAt) <= Date.now())
        throw unauthorized("API key has expired.");
      await this.db.touchApiKeyLastUsed(k.id, nowIso()).catch(noop);
      const dev = rec.isGlobalDevKey;
      return {
        principal: {
          kind: "api_key",
          authenticated: true,
          ...opt({ userId: k.createdByUserId }),
          actorName: k.name,
          systemRole: dev ? "platform_admin" : "user",
          apiKeyId: k.id,
          scopedWorkspaceId: k.workspaceId,
          scopedRole: k.role,
          allowedScopes: k.scopes ?? null,
          allowedKbIds: k.allowedKbIds ?? null,
          isGlobalDev: dev,
        },
      };
    }
    const cookieTok = this.extractSessionCookie(req);
    if (cookieTok) {
      const { session, user, renewedMaxAgeSec } =
        await this.validateSessionToken(cookieTok);
      this.assertCsrfForCookieMutation(req);
      const res: ResolvePrincipalResult = { principal: sesP(session, user) };
      if (renewedMaxAgeSec !== undefined) {
        res.refreshedCookieToken = cookieTok;
        res.refreshedMaxAgeSec = renewedMaxAgeSec;
      }
      return res;
    }
    if (this.config.authRequired) {
      throw unauthorized(
        "Missing authentication. Sign in or provide Authorization: Bearer <token> or X-API-Key header.",
      );
    }
    return { principal: { ...DEV_P } };
  }
  resolveAuthContext = async (req: Request) =>
    principalToAuthContext((await this.resolveAuthPrincipal(req)).principal);
  async resolveWorkspacePermissions(
    a: Actor,
    wsId: string,
  ): Promise<ResolvedWorkspacePermissions> {
    const p = toP(a);
    let role: S.RbacRole;
    let platformAdminOverride = false;
    if (p.kind === "dev_fallback" || p.kind === "system") {
      role = "owner";
    } else if (p.kind === "session") {
      if (!p.userId) throw unauthorized("Invalid session principal.");
      const m = await this.db.getWorkspaceMemberByUserId(wsId, p.userId);
      const isAdmin = p.systemRole === "platform_admin";
      if (!m && !isAdmin)
        throw forbidden(`User does not have access to workspace "${wsId}".`);
      if (isAdmin && m?.role !== "owner") {
        role = "owner";
        platformAdminOverride = true;
      } else role = m!.role;
    } else {
      if (!p.isGlobalDev && p.scopedWorkspaceId !== wsId)
        throw wsScopeErr(p.scopedWorkspaceId, wsId);
      role = p.scopedRole ?? "viewer";
    }
    const scopes = p.kind === "api_key" ? (p.allowedScopes ?? null) : null;
    return {
      role,
      permissions: computeEffectivePermissions(role, scopes),
      platformAdminOverride,
    };
  }
  async assertWorkspacePermission(a: Actor, wsId: string, perm: S.Permission) {
    const res = await this.resolveWorkspacePermissions(a, wsId);
    if (!res.permissions.has(perm))
      throw forbidden(`Action requires permission "${perm}".`);
    return res;
  }
  async assertKbPermission(
    a: Actor,
    kbId: string,
    perm: S.Permission,
  ): Promise<ResolvedKbPermissions> {
    const kb = await this.db.getKnowledgeBase(kbId);
    if (!kb) throw notFound(`Knowledge base "${kbId}" not found.`);
    const res = await this.assertWorkspacePermission(a, kb.workspaceId, perm);
    const p = toP(a);
    if (p.allowedKbIds != null && !p.allowedKbIds.includes(kb.id))
      throw forbidden(
        `API key is not authorized for knowledge base "${kbId}".`,
      );
    return { ...res, kb };
  }
}

export function assertRole(auth: AuthContext, min: S.RbacRole) {
  if (!hasMinimumRole(auth.role, min))
    throw forbidden(
      `Action requires role "${min}" or higher (current role: "${auth.role}").`,
    );
}
export function assertWorkspaceAccess(
  auth: AuthContext,
  wsId: string,
  min: S.RbacRole,
) {
  if (!auth.isGlobalDev && auth.workspaceId !== wsId)
    throw wsScopeErr(auth.workspaceId, wsId);
  assertRole(auth, min);
}
const MIDDLEWARE_KIND_SYMBOL = Symbol.for("okf.middleware.kind");
type MiddlewareKind =
  | "bodySize"
  | "timeout"
  | "rateLimit"
  | "auth"
  | "authRateLimit"
  | "idempotency";

export function tagMiddleware<
  T extends MiddlewareHandler<{ Variables: AppVariables }>,
>(mw: T, kind: MiddlewareKind): T {
  return Object.assign(mw, { [MIDDLEWARE_KIND_SYMBOL]: kind });
}

export const createAuthMiddleware = (
  svc: AuthService,
): MiddlewareHandler<{ Variables: AppVariables }> =>
  tagMiddleware(async (c, next) => {
    const {
      principal: p,
      refreshedCookieToken: tok,
      refreshedMaxAgeSec: age,
    } = await svc.resolveAuthPrincipal(c.req.raw);
    const enriched: AuthPrincipal = {
      ...p,
      ...opt({ requestId: c.get("requestId"), traceId: c.get("traceId") }),
    };
    const auth = principalToAuthContext(enriched);
    c.set("principal", enriched);
    c.set("auth", auth);
    if (tok) svc.setSessionCookie(c, tok, age);
    updateRequestContext({
      workspaceId: auth.workspaceId,
      actorKeyId: auth.apiKeyId,
      actorRole: auth.role,
    });
    await next();
  }, "auth");
export const createAuthRateLimitMiddleware = (
  svc: AuthService,
): MiddlewareHandler<{ Variables: AppVariables }> =>
  tagMiddleware(async (c, next) => {
    const { allowed, retryAfterSec: wait } = await svc.checkAuthIpRateLimit(
      c.req.raw,
    );
    if (!allowed) {
      c.header("Retry-After", String(wait));
      throw tooManyRequests(
        `Too many authentication attempts. Retry after ${wait}s.`,
      );
    }
    await next();
  }, "authRateLimit");
