import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type * as S from "@okf-kb/shared";
import {
  assertHttpBaseUrl,
  type ConnectorPlugin,
  type ConnectorPluginRegistry,
  type ExternalSyncItem,
  normalizeGitLabApiBaseUrl,
  redactUrlSecrets,
  resolveConnectorSourceIdentity,
  resolveConnectorSourceIdentityFromRaw,
  sanitizePublishedUrl,
  type SyncBatchWriter,
} from "../connectors/external/index.js";
import type { ServerConfig } from "../config.js";
import type {
  DatabaseStore,
  ExternalSyncConnectionPatch,
  StoredSyncConnection,
} from "../db/types.js";
import type { JobQueue } from "../jobs/queue.js";
import { getRequestContext } from "../lib/context.js";
import { decryptJsonPayload, encryptJsonPayload } from "../lib/crypto.js";
import { type Logger, withSpan } from "../lib/logger.js";
import {
  buildPaginationMeta,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import { splitSourceText } from "../rag/splitter.js";
import {
  type AuthPrincipal,
  authContextToPrincipal,
  workspaceSystemPrincipal,
  type ResolvedWorkspacePermissions,
} from "./auth.js";
import type { ClaimsService } from "./claims-service.js";
import {
  AppError,
  badRequest,
  conflict,
  errorMessage,
  forbidden,
  notFound,
  unauthorized,
} from "./errors.js";
import type { AuthActor, KbService } from "./kb-service.js";
import { runScenarioSelfAuditImpl } from "./kb/audit-ops.js";
import {
  autoGenerateScenariosForKb,
  resolveAutoScenarioOutcome,
} from "./kb/auto-scenario-ops.js";
import {
  sourceDocKeyFromMetadata,
  type StorageManager,
} from "./storage-manager.js";

const INTERVAL_RE = /^every:(\d+)(m|h|d)$/iu;
const NEEDS_COMPILE_RETRY_COOLDOWN_MS = 5 * 60_000;
const uid = (p: string) =>
  `${p}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
const makeVersionKey = (hash: string) =>
  `${hash.slice(0, 16)}_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
const normalizeGitPrefixUri = (raw: string): string | null => {
  const u = raw.trim();
  const lower = u.toLowerCase();
  if (!lower.startsWith("github://") && !lower.startsWith("gitlab://"))
    return null;
  const atIdx = u.indexOf("@");
  if (atIdx < 0) return null;
  return `${u.slice(0, atIdx).toLowerCase()}${u.slice(atIdx)}`;
};
const nowIso = () => new Date().toISOString();
const noConn = (id: string) => notFound(`Sync connection "${id}" not found.`);
const toP = (a: AuthActor): AuthPrincipal =>
  "kind" in a && typeof a.kind === "string" && !("role" in a)
    ? a
    : authContextToPrincipal(a);
const pickDef = <T extends Record<string, unknown>>(o: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
const constEq = (a: string, b: string) => {
  const [ba, bb] = [Buffer.from(a, "utf8"), Buffer.from(b, "utf8")];
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};
const toSrcType = (t: string): S.DataSourceType =>
  t === "github" || t === "gitlab"
    ? "git"
    : t === "feishu" || t === "lark"
      ? "feishu"
      : t === "notion"
        ? "notion"
        : "url";
const pendingStage = (): S.ProvisionStage => ({
  status: "pending",
  startedAt: null,
  finishedAt: null,
  detail: null,
  error: null,
});
const runningStage = (startedAt: string): S.ProvisionStage => ({
  status: "running",
  startedAt,
  finishedAt: null,
  detail: null,
  error: null,
});
const skippedStage = (
  finishedAt: string,
  detail: string,
): S.ProvisionStage => ({
  status: "skipped",
  startedAt: null,
  finishedAt,
  detail,
  error: null,
});
const isTerminalProvisionStatus = (st: S.ProvisionRunStatus) =>
  st === "completed" || st === "partial" || st === "failed";
const nonEmptyStr = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
const isBlankSecretValue = (v: unknown): boolean =>
  v === undefined || (typeof v === "string" && !v.trim());
const collectConfigSecrets = (
  plugin: ConnectorPlugin,
  cfg?: Record<string, unknown> | null,
): string[] => {
  if (!cfg) return [];
  const keys = new Set([
    "token",
    "appSecret",
    "accessToken",
    "webhookSecret",
    ...plugin.manifest.configFields
      .filter((f) => f.type === "secret")
      .map((f) => f.key),
  ]);
  const out = new Set<string>();
  for (const k of keys) {
    const v = cfg[k];
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (trimmed.length >= 4) {
      out.add(trimmed);
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) out.add(encoded);
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
};
const BEARER_TOKEN_RE =
  /\b(Bearer)\s+["']?([A-Za-z0-9._~+/=%:-]{4,}(?<![.,;:]))["']?/giu;
const FEISHU_TENANT_TOKEN_RE =
  /(?<![A-Za-z0-9_-])t-[A-Za-z0-9._-]{6,}(?<![.,;:])/gu;
const LABELED_TOKEN_RE =
  /(["']?(?:tenant_access_token|access_token|app_secret)["']?\s*[:=]\s*["']?)(?!\[REDACTED\])([A-Za-z0-9._~+/=%:-]{4,}(?<![.,;:]))/giu;
const sanitizeSourceMetadata = (
  meta: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...meta };
  if (typeof out.url === "string") out.url = sanitizePublishedUrl(out.url);
  if (typeof out.externalUri === "string") {
    out.externalUri = sanitizePublishedUrl(out.externalUri);
  }
  return out;
};
const redactErrorText = (
  raw: string,
  secrets: readonly string[] = [],
): string => {
  let out = redactUrlSecrets(raw)
    .replace(BEARER_TOKEN_RE, "$1 [REDACTED]")
    .replace(FEISHU_TENANT_TOKEN_RE, "[REDACTED]")
    .replace(LABELED_TOKEN_RE, "$1[REDACTED]");
  for (const sec of secrets) {
    if (out.includes(sec)) out = out.replaceAll(sec, "[REDACTED]");
  }
  return out;
};
const redactValue = (value: unknown, secrets: readonly string[]): unknown => {
  if (typeof value === "string") return redactErrorText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, secrets));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redactValue(v, secrets)]),
    );
  }
  return value;
};
const sanitizeCause = (
  cause: unknown,
  secrets: readonly string[],
  seen: WeakSet<object>,
): unknown => {
  if (cause instanceof Error) return sanitizeError(cause, secrets, seen);
  if (typeof cause === "string") return redactErrorText(cause, secrets);
  if (typeof cause === "object" && cause !== null) {
    if (seen.has(cause)) return cause;
    seen.add(cause);
    return redactValue(cause, secrets);
  }
  return cause;
};
const sanitizeError = (
  err: unknown,
  secrets: readonly string[] = [],
  seen = new WeakSet<object>(),
): unknown => {
  if (err instanceof AppError) {
    if (seen.has(err)) return err;
    seen.add(err);
    const msg = redactErrorText(err.message, secrets);
    const details =
      err.details !== undefined ? redactValue(err.details, secrets) : undefined;
    const cleanCause =
      err.cause !== undefined
        ? sanitizeCause(err.cause, secrets, seen)
        : undefined;
    if (
      msg === err.message &&
      details === err.details &&
      cleanCause === err.cause
    )
      return err;
    return new AppError(err.status, err.code, msg, {
      details,
      isOperational: err.isOperational,
      cause: cleanCause,
    });
  }
  if (err instanceof Error) {
    if (seen.has(err)) return err;
    seen.add(err);
    const msg = redactErrorText(err.message, secrets);
    const cleanCause =
      err.cause !== undefined
        ? sanitizeCause(err.cause, secrets, seen)
        : undefined;
    if (msg === err.message && cleanCause === err.cause) return err;
    const clean = new Error(msg, { cause: cleanCause });
    clean.name = err.name;
    return clean;
  }
  return new Error(redactErrorText(String(err), secrets));
};
const originOf = (normalizedUrl: string) => new URL(normalizedUrl).origin;
const isUniqueViolation = (e: unknown): boolean => {
  if (typeof e !== "object" || e === null) return false;
  const { code, errno, cause } = e as Record<string, unknown>;
  if (errno === "23505" || code === "23505") return true;
  return cause !== undefined && isUniqueViolation(cause);
};

function matchCronField(expr: string, val: number, min: number, max: number) {
  return expr.split(",").some((raw) => {
    const p = raw.trim();
    if (!p) return false;
    if (p === "*") return true;
    const [r, st] = p.split("/");
    const step = st ? Number(st) : 1;
    if (!Number.isInteger(step) || step <= 0) return false;
    if (r === "*") return (val - min) % step === 0;
    if (r?.includes("-")) {
      const [lo, hi] = r.split("-").map(Number);
      return (
        Number.isInteger(lo) &&
        Number.isInteger(hi) &&
        val >= Math.max(min, lo!) &&
        val <= Math.min(max, hi!) &&
        (val - lo!) % step === 0
      );
    }
    const n = Number(r);
    return Number.isInteger(n) && n === val;
  });
}

export function validateSyncSchedule(schedule: string | null | undefined) {
  if (!schedule) return;
  const s = schedule.trim();
  if (INTERVAL_RE.test(s) || s.split(/\s+/u).length === 5) return;
  throw badRequest(
    `Invalid syncSchedule "${schedule}". Use every:<N>(m|h|d) (e.g. every:15m, every:1h, every:6h, every:24h) or a 5-field cron expression.`,
  );
}

export function isScheduleDue(
  schedule: string,
  lastSyncAt: string | null,
  now = new Date(),
) {
  const s = schedule.trim();
  const m = INTERVAL_RE.exec(s);
  const lastMs = lastSyncAt ? Date.parse(lastSyncAt) : Number.NaN;
  if (m) {
    const amt = Number(m[1]);
    const u = m[2]?.toLowerCase();
    if (!Number.isFinite(amt) || amt <= 0) return false;
    const ms = amt * (u === "m" ? 60_000 : u === "h" ? 3_600_000 : 86_400_000);
    return Number.isNaN(lastMs) || now.getTime() - lastMs >= ms;
  }
  const f = s.split(/\s+/u);
  if (f.length !== 5) return false;
  const rows: [string | undefined, number, number, number][] = [
    [f[0], now.getUTCMinutes(), 0, 59],
    [f[1], now.getUTCHours(), 0, 23],
    [f[2], now.getUTCDate(), 1, 31],
    [f[3], now.getUTCMonth() + 1, 1, 12],
    [f[4], now.getUTCDay(), 0, 6],
  ];
  return (
    rows.every(
      ([e, v, lo, hi]) => Boolean(e) && matchCronField(e!, v, lo, hi),
    ) &&
    (Number.isNaN(lastMs) || now.getTime() - lastMs >= 55_000)
  );
}

type SyncDeps = {
  db: DatabaseStore;
  config: ServerConfig;
  registry: ConnectorPluginRegistry;
  storageManager: StorageManager;
  claimsService: ClaimsService;
  kbService: KbService;
  jobQueue: JobQueue;
  logger: Logger;
};
type SyncCounts = {
  itemsAdded: number;
  itemsUpdated: number;
  itemsDeleted: number;
  itemsSkipped: number;
};

export class SyncService {
  private readonly activeConnections = new Set<string>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private stopping = false;
  constructor(private readonly d: SyncDeps) {
    this.d.kbService.setOnProvisioningOpFinished((kbId, connId) => {
      this.scheduleFollowUpResync(kbId, connId);
    });
  }
  private trackTask(task: Promise<void>, label = "sync_background_task") {
    const tracked: Promise<void> = task
      .catch((err: unknown) => {
        this.d.logger?.error("sync_background_task_failed", {
          task: label,
          error: redactErrorText(errorMessage(err)),
        });
      })
      .finally(() => {
        this.backgroundTasks.delete(tracked);
      });
    this.backgroundTasks.add(tracked);
    return tracked;
  }
  private scheduleFollowUpResync(kbId: string, connId: string) {
    if (this.stopping) return;
    this.trackTask(
      this.drainPendingResync(kbId, connId),
      "pending_resync_drain",
    );
  }
  async stop(timeoutMs = 10_000) {
    this.stopping = true;
    const deadline = Date.now() + timeoutMs;
    try {
      const drainBackground = async () => {
        while (this.backgroundTasks.size > 0) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          const snapshot = [...this.backgroundTasks];
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            Promise.allSettled(snapshot),
            new Promise<void>((r) => {
              timer = setTimeout(r, remaining);
            }),
          ]);
          if (timer !== undefined) clearTimeout(timer);
        }
      };
      await drainBackground();
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        await this.d.jobQueue.drain(remaining);
      }
      await drainBackground();
    } finally {
      this.stopping = false;
    }
  }
  listPlugins = () => this.d.registry.listManifests();
  private perm = (
    a: AuthActor,
    kbId: string,
    p: "sync:read" | "sync:manage" | "compile:run" | "page:write" | "kb:read",
  ) => this.d.kbService.requireKbPermission(a, kbId, p);
  private async validateAutoEvalSuite(kbId: string, suiteId: string) {
    const suite = await this.d.db.getEvalSuite(kbId, suiteId);
    if (!suite) {
      throw badRequest(
        `Eval suite "${suiteId}" not found in knowledge base "${kbId}".`,
      );
    }
  }
  private staleBeforeIso = () =>
    new Date(
      Date.now() - (this.d.config.compileJobStaleSec || 900) * 1000,
    ).toISOString();
  private enc = (cfg: Record<string, unknown>) =>
    encryptJsonPayload(cfg, this.d.config.credentialEncryptionKey);
  private dec = (ct: string) =>
    decryptJsonPayload(ct, this.d.config.credentialEncryptionKey);
  private mergePreservedConfig(
    plugin: ConnectorPlugin,
    incoming: Record<string, unknown>,
    previous: Record<string, unknown>,
  ): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...incoming };
    if (plugin.manifest.id === "feishu" || plugin.manifest.id === "lark") {
      const hasNewAccessToken = nonEmptyStr(incoming.accessToken);
      const hasNewAppSecret = nonEmptyStr(incoming.appSecret);
      const prevAppId = nonEmptyStr(previous.appId)
        ? previous.appId.trim()
        : "";
      const nextAppId =
        "appId" in incoming
          ? nonEmptyStr(incoming.appId)
            ? incoming.appId.trim()
            : ""
          : prevAppId;
      const appIdChanged =
        nonEmptyStr(incoming.appId) && nextAppId !== prevAppId;
      const hasPrevSecret =
        nonEmptyStr(previous.appSecret) || nonEmptyStr(previous.accessToken);
      const hasExplicitNewCreds =
        hasNewAccessToken || (Boolean(nextAppId) && hasNewAppSecret);
      if (appIdChanged && hasPrevSecret && !hasExplicitNewCreds) {
        throw badRequest(
          "Explicit credentials (accessToken or appId and appSecret) are required when changing the remote server or app identity.",
        );
      }
      if (isBlankSecretValue(merged.appSecret)) delete merged.appSecret;
      if (isBlankSecretValue(merged.accessToken)) delete merged.accessToken;
      if (hasNewAccessToken && !hasNewAppSecret) {
        delete merged.appSecret;
        return merged;
      }
      if (Boolean(nextAppId) && hasNewAppSecret && !hasNewAccessToken) {
        merged.appId = nextAppId;
        delete merged.accessToken;
        return merged;
      }
      if (!hasNewAccessToken && !hasNewAppSecret) {
        if (!nonEmptyStr(merged.appSecret) && nonEmptyStr(previous.appSecret)) {
          merged.appSecret = previous.appSecret;
        }
        if (
          !nonEmptyStr(merged.appId) &&
          nonEmptyStr(merged.appSecret) &&
          nonEmptyStr(previous.appId)
        ) {
          merged.appId = previous.appId;
        }
        if (
          !nonEmptyStr(merged.accessToken) &&
          !nonEmptyStr(merged.appSecret) &&
          nonEmptyStr(previous.accessToken)
        ) {
          merged.accessToken = previous.accessToken;
        }
      }
      return merged;
    }
    for (const f of plugin.manifest.configFields) {
      if (f.type !== "secret") continue;
      const incVal = merged[f.key];
      const prevVal = previous[f.key];
      if (isBlankSecretValue(incVal) && nonEmptyStr(prevVal)) {
        merged[f.key] = prevVal;
      }
    }
    return merged;
  }
  private async tryRunWithConnLock<T>(
    connId: string,
    fn: () => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    if (this.activeConnections.has(connId)) return { acquired: false };
    this.activeConnections.add(connId);
    let releaseRedis: (() => Promise<void>) | null = null;
    try {
      releaseRedis = await this.d.jobQueue
        .acquireNamedLock(`okf:lock:sync:${connId}`, 300_000)
        .catch(() => null);
      if (!releaseRedis) return { acquired: false };
      return await this.d.db.tryWithAdvisoryLock(`sync:conn:${connId}`, fn);
    } finally {
      this.activeConnections.delete(connId);
      if (releaseRedis) await releaseRedis().catch(() => undefined);
    }
  }
  private async drainPendingResync(kbId: string, connId: string) {
    try {
      const rec = await this.d.db.getExternalSyncConnection(kbId, connId);
      if (!rec || rec.status === "paused" || !rec.pendingResync) return;
      await this.d.db.reconcileAbandonedProvisioningOperations(
        rec.id,
        this.staleBeforeIso(),
      );
      if (await this.d.db.findActiveProvisioningOperation(rec.id)) return;
      const sp = workspaceSystemPrincipal(
        rec.workspaceId,
        "okf-kb/sync-followup",
      );
      await this.runSync(sp, rec.kbId, rec.id, {
        syncMode: rec.syncMode,
        trigger: rec.syncSchedule ? "schedule" : "webhook",
      });
    } catch (err) {
      this.d.logger?.error("pending_resync_drain_failed", {
        connectionId: connId,
        kbId,
        error: redactErrorText(errorMessage(err)),
      });
    }
  }
  private reqPlugin(type: string): ConnectorPlugin {
    const p = this.d.registry.get(type);
    if (!p) {
      const avail = this.d.registry
        .listManifests()
        .map((m) => m.id)
        .join(", ");
      throw badRequest(
        `Unknown connector plugin "${type}". Registered plugins: ${avail}.`,
      );
    }
    return p;
  }
  private async reqConn(kbId: string, connId: string) {
    const rec = await this.d.db.getExternalSyncConnection(kbId, connId);
    if (!rec) throw noConn(connId);
    return rec;
  }
  private valCfg(
    p: ConnectorPlugin,
    cfg: Record<string, unknown>,
    disc = false,
    extraSecrets: readonly string[] = [],
  ) {
    try {
      return disc && p.validateDiscoveryConfig
        ? p.validateDiscoveryConfig(cfg)
        : p.validateConfig(cfg);
    } catch (e) {
      const secrets = [...collectConfigSecrets(p, cfg), ...extraSecrets];
      throw badRequest(redactErrorText(errorMessage(e), secrets));
    }
  }
  private toPublic(rec: StoredSyncConnection): S.ExternalSyncConnection {
    const plugin = this.d.registry.get(rec.type);
    const {
      encryptedConfig,
      pendingResync: _pr,
      pendingResyncSeq: _prs,
      needsCompile: _nc,
      needsReconcile: _nr,
      ...rest
    } = rec;
    const autoEvalSuiteId = rec.autoEvalSuiteId ?? null;
    try {
      const dec = this.dec(encryptedConfig);
      const hasSecret =
        typeof dec.webhookSecret === "string" &&
        dec.webhookSecret.trim().length > 0;
      const configSummary = plugin
        ? plugin.maskConfig(dec)
        : {
            hasToken:
              typeof dec.token === "string" ||
              typeof dec.accessToken === "string",
            hasAppSecret: typeof dec.appSecret === "string",
            hasWebhookSecret: hasSecret,
          };
      return { ...rest, autoEvalSuiteId, configSummary };
    } catch {
      return {
        ...rest,
        autoEvalSuiteId,
        configSummary: { hasToken: false, hasAppSecret: false },
      };
    }
  }
  private async audit(
    a: AuthActor,
    workspaceId: string,
    action: string,
    resourceId: string | null,
    meta: Record<string, unknown> = {},
    res?: ResolvedWorkspacePermissions,
  ) {
    const p = toP(a);
    const ctx = getRequestContext();
    const actorRole =
      res?.role ??
      p.scopedRole ??
      (p.systemRole === "platform_admin" ? "owner" : "viewer");
    const metadata = res?.platformAdminOverride
      ? { ...meta, platformAdminOverride: true }
      : meta;
    await this.d.db.createAuditLog({
      id: uid("aud"),
      workspaceId,
      actorKeyId: p.apiKeyId ?? null,
      actorUserId: p.userId ?? null,
      actorEmail: p.email ?? null,
      authType: p.kind,
      actorRole,
      action,
      resourceType: "external_sync_connection",
      resourceId,
      requestId: p.requestId ?? ctx?.requestId ?? null,
      traceId: p.traceId ?? ctx?.traceId ?? null,
      metadata,
      createdAt: nowIso(),
    });
  }
  async listConnections(a: AuthActor, kbId: string) {
    await this.perm(a, kbId, "sync:read");
    return (await this.d.db.listExternalSyncConnections(kbId)).map((r) =>
      this.toPublic(r),
    );
  }
  async createConnection(
    a: AuthActor,
    kbId: string,
    inp: S.CreateSyncConnectionInput,
  ) {
    const res = await this.perm(a, kbId, "sync:manage");
    const autoCompile = inp.autoCompile ?? true;
    const autoGenerateScenarios = Boolean(inp.autoGenerateScenarios);
    const autoEvalSuiteId =
      inp.autoEvalSuiteId === undefined || inp.autoEvalSuiteId === null
        ? null
        : inp.autoEvalSuiteId.trim();
    if (autoCompile) await this.perm(a, kbId, "compile:run");
    if (autoGenerateScenarios) await this.perm(a, kbId, "page:write");
    if (inp.autoEvalSuiteId !== undefined) {
      await this.perm(a, kbId, "page:write");
      await this.perm(a, kbId, "kb:read");
    }
    const plugin = this.reqPlugin(inp.type);
    validateSyncSchedule(inp.syncSchedule);
    if (autoEvalSuiteId !== null) {
      await this.validateAutoEvalSuite(res.kb.id, autoEvalSuiteId);
    }
    const now = nowIso();
    const rec: StoredSyncConnection = {
      id: uid("sync"),
      workspaceId: res.kb.workspaceId,
      kbId: res.kb.id,
      name: inp.name,
      type: plugin.manifest.id,
      sourceIdentityKey: null,
      status: "active",
      syncMode: inp.syncMode ?? "incremental",
      syncSchedule: inp.syncSchedule ?? null,
      autoCompile,
      autoGenerateScenarios,
      autoEvalSuiteId,
      syncDeletions: inp.syncDeletions ?? false,
      encryptedConfig: this.enc(this.valCfg(plugin, inp.config)),
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncCursor: null,
      lastSyncSummary: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.db.upsertExternalSyncConnection(rec);
    const meta = { kbId: res.kb.id, type: rec.type, name: rec.name };
    await this.audit(
      a,
      res.kb.workspaceId,
      "sync_connection.create",
      rec.id,
      meta,
      res,
    );
    return this.toPublic(rec);
  }
  async updateConnection(
    a: AuthActor,
    kbId: string,
    connId: string,
    inp: S.UpdateSyncConnectionInput,
  ) {
    const res = await this.perm(a, kbId, "sync:manage");
    const requestedAutoEvalSuiteId =
      inp.autoEvalSuiteId === undefined
        ? undefined
        : inp.autoEvalSuiteId === null
          ? null
          : inp.autoEvalSuiteId.trim();
    if (requestedAutoEvalSuiteId !== undefined) {
      if (!res.permissions.has("page:write")) {
        throw forbidden('Action requires permission "page:write".');
      }
      if (!res.permissions.has("kb:read")) {
        throw forbidden('Action requires permission "kb:read".');
      }
    }
    if (inp.syncSchedule !== undefined) validateSyncSchedule(inp.syncSchedule);
    if (
      requestedAutoEvalSuiteId !== undefined &&
      requestedAutoEvalSuiteId !== null
    ) {
      await this.validateAutoEvalSuite(res.kb.id, requestedAutoEvalSuiteId);
    }
    const isBehaviorChange = Object.keys(pickDef(inp)).some(
      (k) => k !== "name" && !(k === "status" && inp.status === "paused"),
    );
    const updated = await this.d.db.updateExternalSyncConnectionAtomic(
      kbId,
      connId,
      (ex) => {
        const effectiveAutoCompile = inp.autoCompile ?? ex.autoCompile;
        const effectiveAutoGenerateScenarios =
          inp.autoGenerateScenarios ?? Boolean(ex.autoGenerateScenarios);
        const effectiveAutoEvalSuiteId =
          requestedAutoEvalSuiteId === undefined
            ? (ex.autoEvalSuiteId ?? null)
            : requestedAutoEvalSuiteId;
        if (isBehaviorChange) {
          if (effectiveAutoCompile && !res.permissions.has("compile:run")) {
            throw forbidden('Action requires permission "compile:run".');
          }
          if (
            effectiveAutoGenerateScenarios &&
            !res.permissions.has("page:write")
          ) {
            throw forbidden('Action requires permission "page:write".');
          }
          if (effectiveAutoEvalSuiteId !== null) {
            if (!res.permissions.has("page:write")) {
              throw forbidden('Action requires permission "page:write".');
            }
            if (!res.permissions.has("kb:read")) {
              throw forbidden('Action requires permission "kb:read".');
            }
          }
        }
        const plugin = this.reqPlugin(ex.type);
        const { config, ...fields } = inp;
        const patch: ExternalSyncConnectionPatch = {
          ...pickDef(fields),
          ...(requestedAutoEvalSuiteId !== undefined
            ? { autoEvalSuiteId: requestedAutoEvalSuiteId }
            : {}),
          updatedAt: nowIso(),
        };
        let releasePageBudgetSummary: Record<string, unknown> | undefined;
        let setNeedsReconcile = false;
        if (config !== undefined) {
          const previous = this.dec(ex.encryptedConfig);
          const prevSecrets = collectConfigSecrets(plugin, previous);
          const sec = new Set(
            plugin.manifest.configFields
              .filter((f) => f.type === "secret")
              .map((f) => f.key),
          );
          const merged: Record<string, unknown> = { ...previous };
          for (const k of sec) {
            delete merged[k];
          }
          for (const [k, v] of Object.entries(config)) {
            if (sec.has(k)) {
              if (isBlankSecretValue(v)) continue;
              merged[k] = v;
              continue;
            }
            if (v === undefined) delete merged[k];
            else merged[k] = v;
          }
          const isGit =
            plugin.manifest.id === "github" || plugin.manifest.id === "gitlab";
          const isFeishu =
            plugin.manifest.id === "feishu" || plugin.manifest.id === "lark";
          if (isGit) {
            const defBase =
              plugin.manifest.id === "github"
                ? "https://api.github.com"
                : "https://gitlab.com";
            const resolveGitBase = (rawBase: unknown) =>
              plugin.manifest.id === "gitlab"
                ? normalizeGitLabApiBaseUrl(
                    typeof rawBase === "string" ? rawBase : undefined,
                  )
                : assertHttpBaseUrl(
                    typeof rawBase === "string" ? rawBase : undefined,
                    defBase,
                  );
            const prevBase = resolveGitBase(previous.baseUrl);
            const candidate = this.valCfg(plugin, merged, false, prevSecrets);
            const nextBase = resolveGitBase(candidate.baseUrl);
            const baseChanged = originOf(prevBase) !== originOf(nextBase);
            const hasPrevToken = nonEmptyStr(previous.token);
            const hasNewToken = nonEmptyStr(config.token);
            if (baseChanged && hasPrevToken && !hasNewToken) {
              throw badRequest(
                "Explicit credentials (token) are required when changing the remote server URL.",
              );
            }
            if (!baseChanged) {
              for (const k of sec) {
                if (merged[k] === undefined && nonEmptyStr(previous[k])) {
                  merged[k] = previous[k];
                }
              }
            }
          } else if (isFeishu) {
            const defBase =
              plugin.manifest.id === "lark"
                ? "https://open.larksuite.com"
                : "https://open.feishu.cn";
            const prevBase = assertHttpBaseUrl(
              typeof previous.baseUrl === "string"
                ? previous.baseUrl
                : undefined,
              defBase,
            );
            let nextBase: string;
            try {
              if (
                merged.baseUrl !== undefined &&
                typeof merged.baseUrl !== "string"
              ) {
                throw new Error("Invalid baseUrl: expected a URL string.");
              }
              nextBase = assertHttpBaseUrl(merged.baseUrl, defBase);
            } catch (e) {
              throw badRequest(
                redactErrorText(errorMessage(e), [
                  ...collectConfigSecrets(plugin, config),
                  ...prevSecrets,
                ]),
              );
            }
            const baseChanged = originOf(prevBase) !== originOf(nextBase);
            const prevAppId = nonEmptyStr(previous.appId)
              ? previous.appId.trim()
              : "";
            if (
              merged.appId !== undefined &&
              typeof merged.appId !== "string"
            ) {
              throw badRequest("Invalid appId: expected a string.");
            }
            const nextAppId = nonEmptyStr(merged.appId)
              ? merged.appId.trim()
              : "";
            const appIdChanged = nextAppId !== prevAppId;
            const hasPrevSecret =
              nonEmptyStr(previous.appSecret) ||
              nonEmptyStr(previous.accessToken);
            const hasNewAppSecret = nonEmptyStr(config.appSecret);
            const hasNewAccessToken = nonEmptyStr(config.accessToken);
            const hasExplicitNewCreds =
              hasNewAccessToken || (Boolean(nextAppId) && hasNewAppSecret);
            if (
              (baseChanged || appIdChanged) &&
              hasPrevSecret &&
              !hasExplicitNewCreds
            ) {
              throw badRequest(
                "Explicit credentials (accessToken or appId and appSecret) are required when changing the remote server or app identity.",
              );
            }
            if (hasNewAppSecret && !hasNewAccessToken) {
              delete merged.accessToken;
            } else if (hasNewAccessToken && !hasNewAppSecret) {
              delete merged.appSecret;
            } else if (
              !hasNewAppSecret &&
              !hasNewAccessToken &&
              !baseChanged &&
              !appIdChanged
            ) {
              for (const k of sec) {
                if (merged[k] === undefined && nonEmptyStr(previous[k])) {
                  merged[k] = previous[k];
                }
              }
            }
            if (typeof merged.appId === "string" && !merged.appId.trim()) {
              delete merged.appId;
            }
          } else {
            for (const k of sec) {
              if (merged[k] === undefined && nonEmptyStr(previous[k])) {
                merged[k] = previous[k];
              }
            }
          }
          const next = this.valCfg(plugin, merged, false, prevSecrets);
          const nextScopeKey = resolveConnectorSourceIdentity(plugin, next).key;
          if (ex.sourceIdentityKey && nextScopeKey !== ex.sourceIdentityKey) {
            throw conflict(
              "Cannot change the canonical external source scope of a provisioned connection; provision a new connection instead.",
            );
          }
          const prevScopeKey = resolveConnectorSourceIdentity(
            plugin,
            previous,
          ).key;
          const scopeChanged = prevScopeKey !== nextScopeKey;
          if (scopeChanged) {
            patch.lastSyncCursor = null;
          }
          if (
            plugin.manifest.id === "web-crawl" &&
            ex.lastSyncSummary?.truncationReason === "page_budget"
          ) {
            const prevMaxPages =
              typeof previous.maxPages === "number" ? previous.maxPages : 30;
            const nextMaxPages =
              typeof next.maxPages === "number" ? next.maxPages : 30;
            if (nextMaxPages > prevMaxPages || scopeChanged) {
              const { truncationReason: _clearedReason, ...restSummary } =
                ex.lastSyncSummary;
              releasePageBudgetSummary = {
                ...restSummary,
                needsReconcile: true,
                needsRetry: true,
              };
              setNeedsReconcile = true;
            }
          }
          patch.encryptedConfig = this.enc(next);
        }
        const atomicUpdate = {
          patch,
          ...(inp.autoCompile === false ? { clearNeedsCompile: true } : {}),
          ...(setNeedsReconcile ? { setNeedsReconcile: true } : {}),
          ...(releasePageBudgetSummary !== undefined
            ? { lastSyncSummary: releasePageBudgetSummary }
            : {}),
        };
        return atomicUpdate;
      },
    );
    if (!updated) throw noConn(connId);
    const meta = { kbId: res.kb.id, fields: Object.keys(inp) };
    await this.audit(
      a,
      res.kb.workspaceId,
      "sync_connection.update",
      updated.id,
      meta,
      res,
    );
    return this.toPublic(updated);
  }
  async deleteConnection(a: AuthActor, kbId: string, connId: string) {
    const res = await this.perm(a, kbId, "sync:manage");
    if (!(await this.d.db.deleteExternalSyncConnection(kbId, connId)))
      throw noConn(connId);
    await this.audit(
      a,
      res.kb.workspaceId,
      "sync_connection.delete",
      connId,
      { kbId: res.kb.id },
      res,
    );
  }
  private async runTest(
    p: ConnectorPlugin,
    getCfg: () => Record<string, unknown>,
    initialSecrets: readonly string[] = [],
  ): Promise<S.TestSyncConnectionResponse> {
    let secrets = initialSecrets;
    try {
      const cfg = getCfg();
      secrets = collectConfigSecrets(p, cfg);
      const res = await p.testConnection(cfg);
      return {
        ...res,
        ...(res.message !== undefined
          ? { message: redactErrorText(res.message, secrets) }
          : {}),
        ...(res.details !== undefined
          ? {
              details: redactValue(res.details, secrets) as Record<
                string,
                unknown
              >,
            }
          : {}),
      };
    } catch (e) {
      return { ok: false, message: redactErrorText(errorMessage(e), secrets) };
    }
  }
  private async runBrowse(
    p: ConnectorPlugin,
    cfg: Record<string, unknown>,
    parentId?: string,
  ) {
    const secrets = collectConfigSecrets(p, cfg);
    try {
      return await p.listResources(cfg, parentId);
    } catch (e) {
      throw sanitizeError(e, secrets);
    }
  }
  async testConnectionAdHoc(
    a: AuthActor,
    kbId: string,
    inp: S.TestSyncConnectionInput,
  ) {
    await this.perm(a, kbId, "sync:manage");
    const p = this.reqPlugin(inp.type);
    const cfg = () =>
      p.validateDiscoveryConfig
        ? p.validateDiscoveryConfig(inp.config)
        : p.validateConfig(inp.config);
    return this.runTest(p, cfg, collectConfigSecrets(p, inp.config));
  }
  async testConnectionById(a: AuthActor, kbId: string, connId: string) {
    await this.perm(a, kbId, "sync:manage");
    const rec = await this.reqConn(kbId, connId);
    return this.runTest(this.reqPlugin(rec.type), () =>
      this.dec(rec.encryptedConfig),
    );
  }
  async browseResourcesAdHoc(
    a: AuthActor,
    kbId: string,
    inp: S.BrowseSyncResourcesInput,
  ) {
    await this.perm(a, kbId, "sync:manage");
    if (!inp.type || !inp.config)
      throw badRequest("type and config are required to browse resources.");
    const p = this.reqPlugin(inp.type);
    return this.runBrowse(p, this.valCfg(p, inp.config, true), inp.parentId);
  }
  async browseResourcesById(
    a: AuthActor,
    kbId: string,
    connId: string,
    parentId?: string,
  ) {
    await this.perm(a, kbId, "sync:manage");
    const rec = await this.reqConn(kbId, connId);
    return this.runBrowse(
      this.reqPlugin(rec.type),
      this.dec(rec.encryptedConfig),
      parentId,
    );
  }
  async listRunLogsPaginated(
    a: AuthActor,
    kbId: string,
    connId: string,
    q: ParsedPaginationQuery,
  ) {
    await this.perm(a, kbId, "sync:read");
    await this.reqConn(kbId, connId);
    const [total, logs] = await Promise.all([
      this.d.db.countSyncRunLogs(connId),
      this.d.db.listSyncRunLogs(connId, q.pageSize, q.offset),
    ]);
    return {
      logs,
      pagination: buildPaginationMeta(total, q.offset, q.pageSize),
    };
  }
  async provisionFromExternal(
    actor: AuthActor,
    workspaceId: string,
    input: S.ProvisionExternalKbInput,
    opts: { denyNewKb?: boolean } = {},
  ): Promise<S.ProvisionExternalKbResponse> {
    const wsId = workspaceId.trim();
    if (!wsId) throw badRequest("workspaceId is required.");
    const plugin = this.reqPlugin(input.type);
    validateSyncSchedule(input.syncSchedule);
    const autoCompile = input.autoCompile ?? true;
    const autoGenerateScenarios = input.autoGenerateScenarios ?? true;
    const hasAutoEvalInput = input.autoEvalSuiteId !== undefined;
    const requestedAutoEvalSuiteId =
      input.autoEvalSuiteId === undefined
        ? undefined
        : input.autoEvalSuiteId === null
          ? null
          : input.autoEvalSuiteId.trim();
    const wsRes = await this.d.kbService.requireWorkspacePermission(
      actor,
      wsId,
      "sync:manage",
    );
    if (autoCompile)
      await this.d.kbService.requireWorkspacePermission(
        actor,
        wsId,
        "compile:run",
      );
    if (autoGenerateScenarios)
      await this.d.kbService.requireWorkspacePermission(
        actor,
        wsId,
        "page:write",
      );
    if (hasAutoEvalInput) {
      await this.d.kbService.requireWorkspacePermission(
        actor,
        wsId,
        "page:write",
      );
      await this.d.kbService.requireWorkspacePermission(actor, wsId, "kb:read");
    }
    const rawIdentity = resolveConnectorSourceIdentityFromRaw(
      plugin,
      input.config,
    );
    let prevalidatedCfg: Record<string, unknown> | null = null;
    let identity = rawIdentity;
    if (!identity) {
      prevalidatedCfg = this.valCfg(plugin, input.config);
      identity = resolveConnectorSourceIdentity(plugin, prevalidatedCfg);
    }
    const principal = toP(actor);
    const reqCtx = getRequestContext();
    const traceId = principal.traceId ?? reqCtx?.traceId ?? null;
    const requestId = principal.requestId ?? reqCtx?.requestId ?? null;
    const bgActor: AuthPrincipal = {
      ...principal,
      ...(requestId ? { requestId } : {}),
      ...(traceId ? { traceId } : {}),
    };
    const isAsyncProvision = plugin.manifest.id === "web-crawl";
    const inputSecrets = collectConfigSecrets(plugin, input.config);
    const checkKbPerms = async (
      targetKbId: string,
      requireAutoEvalPerms: boolean,
    ) => {
      const r = await this.d.kbService.requireKbPermission(
        actor,
        targetKbId,
        "sync:manage",
      );
      if (autoCompile)
        await this.d.kbService.requireKbPermission(
          actor,
          targetKbId,
          "compile:run",
        );
      if (autoGenerateScenarios)
        await this.d.kbService.requireKbPermission(
          actor,
          targetKbId,
          "page:write",
        );
      if (requireAutoEvalPerms) {
        await this.d.kbService.requireKbPermission(
          actor,
          targetKbId,
          "page:write",
        );
        await this.d.kbService.requireKbPermission(
          actor,
          targetKbId,
          "kb:read",
        );
      }
      return r;
    };
    const preExisting =
      await this.d.db.findExternalSyncConnectionBySourceIdentity(
        wsId,
        identity.key,
      );
    if (preExisting) {
      await this.d.db.reconcileAbandonedProvisioningOperations(
        preExisting.id,
        this.staleBeforeIso(),
      );
    }
    let prep:
      | {
          deduplicated: true;
          operation: S.ProvisioningOperation;
          kb: S.KnowledgeBase;
          connection: S.ExternalSyncConnection;
        }
      | {
          deduplicated: false;
          operation: S.ProvisioningOperation;
          kb: S.KnowledgeBase;
          connection: StoredSyncConnection;
        };
    for (let attempt = 0; ; attempt += 1) {
      prep = await this.d.db.withAdvisoryLock(
        `provision:${wsId}:${identity.key}`,
        async () => {
          const existingConn =
            await this.d.db.findExternalSyncConnectionBySourceIdentity(
              wsId,
              identity.key,
            );
          let kb: S.KnowledgeBase;
          let conn: StoredSyncConnection;
          let reusedKb: boolean;
          let reusedConnection: boolean;
          if (existingConn) {
            if (input.kbId && input.kbId !== existingConn.kbId) {
              throw conflict(
                "External source is already bound to another knowledge base in this workspace.",
              );
            }
            const kbPerm = await checkKbPerms(
              existingConn.kbId,
              hasAutoEvalInput || Boolean(existingConn.autoEvalSuiteId),
            );
            if (
              requestedAutoEvalSuiteId !== undefined &&
              requestedAutoEvalSuiteId !== null
            ) {
              await this.validateAutoEvalSuite(
                kbPerm.kb.id,
                requestedAutoEvalSuiteId,
              );
            }
            const activeOp = await this.d.db.findActiveProvisioningOperation(
              existingConn.id,
            );
            if (activeOp) {
              return {
                deduplicated: true as const,
                operation: activeOp,
                kb: kbPerm.kb,
                connection: this.toPublic(existingConn),
              };
            }
            const updatedConn =
              await this.d.db.updateExternalSyncConnectionAtomic(
                existingConn.kbId,
                existingConn.id,
                (latest) => {
                  if (!hasAutoEvalInput && latest.autoEvalSuiteId) {
                    if (!kbPerm.permissions.has("page:write")) {
                      throw forbidden(
                        'Action requires permission "page:write".',
                      );
                    }
                    if (!kbPerm.permissions.has("kb:read")) {
                      throw forbidden('Action requires permission "kb:read".');
                    }
                  }
                  const previous = this.dec(latest.encryptedConfig);
                  const mergedCfg = this.mergePreservedConfig(
                    plugin,
                    prevalidatedCfg ?? input.config,
                    previous,
                  );
                  const nextCfg = this.valCfg(plugin, mergedCfg);
                  const finalIdentity = resolveConnectorSourceIdentity(
                    plugin,
                    nextCfg,
                  );
                  if (finalIdentity.key !== identity.key) {
                    throw conflict(
                      "Canonical external source identity changed during provisioning validation.",
                    );
                  }
                  const prevScopeKey = resolveConnectorSourceIdentity(
                    plugin,
                    previous,
                  ).key;
                  const trimmedName = input.name?.trim();
                  const patch: ExternalSyncConnectionPatch = {
                    ...(trimmedName ? { name: trimmedName.slice(0, 160) } : {}),
                    ...(latest.status === "error"
                      ? { status: "active" as const }
                      : {}),
                    ...(input.syncMode !== undefined
                      ? { syncMode: input.syncMode }
                      : {}),
                    ...(input.syncSchedule !== undefined
                      ? { syncSchedule: input.syncSchedule }
                      : {}),
                    autoCompile,
                    autoGenerateScenarios,
                    ...(requestedAutoEvalSuiteId !== undefined
                      ? { autoEvalSuiteId: requestedAutoEvalSuiteId }
                      : {}),
                    ...(input.syncDeletions !== undefined
                      ? { syncDeletions: input.syncDeletions }
                      : {}),
                    encryptedConfig: this.enc(nextCfg),
                    ...(prevScopeKey !== finalIdentity.key
                      ? { lastSyncCursor: null }
                      : {}),
                    errorMessage: null,
                    updatedAt: nowIso(),
                  };
                  return {
                    patch,
                    ...(!autoCompile ? { clearNeedsCompile: true } : {}),
                  };
                },
              );
            if (!updatedConn) throw noConn(existingConn.id);
            conn = updatedConn;
            kb = kbPerm.kb;
            reusedKb = true;
            reusedConnection = true;
          } else {
            const validatedCfg =
              prevalidatedCfg ?? this.valCfg(plugin, input.config);
            const finalIdentity = resolveConnectorSourceIdentity(
              plugin,
              validatedCfg,
            );
            if (finalIdentity.key !== identity.key) {
              throw conflict(
                "Canonical external source identity changed during provisioning validation.",
              );
            }
            const now = nowIso();
            const makeConn = (kbId: string): StoredSyncConnection => ({
              id: uid("sync"),
              workspaceId: wsId,
              kbId,
              name: (input.name?.trim() || finalIdentity.defaultName).slice(
                0,
                160,
              ),
              type: plugin.manifest.id,
              sourceIdentityKey: identity.key,
              status: "active",
              syncMode: input.syncMode ?? "incremental",
              syncSchedule: input.syncSchedule ?? null,
              autoCompile,
              autoGenerateScenarios,
              autoEvalSuiteId: requestedAutoEvalSuiteId ?? null,
              syncDeletions: input.syncDeletions ?? false,
              pendingResync: false,
              encryptedConfig: this.enc(validatedCfg),
              lastSyncAt: null,
              lastSyncStatus: null,
              lastSyncCursor: null,
              lastSyncSummary: null,
              errorMessage: null,
              createdAt: now,
              updatedAt: now,
            });
            if (input.kbId) {
              const kbPerm = await checkKbPerms(input.kbId, hasAutoEvalInput);
              if (kbPerm.kb.workspaceId !== wsId) {
                throw badRequest(
                  `Knowledge base "${input.kbId}" does not belong to workspace "${wsId}".`,
                );
              }
              if (
                requestedAutoEvalSuiteId !== undefined &&
                requestedAutoEvalSuiteId !== null
              ) {
                await this.validateAutoEvalSuite(
                  kbPerm.kb.id,
                  requestedAutoEvalSuiteId,
                );
              }
              kb = kbPerm.kb;
              conn = makeConn(kb.id);
              await this.d.db.upsertExternalSyncConnection(conn);
              reusedKb = true;
            } else {
              const prepared =
                await this.d.kbService.prepareKnowledgeBaseRecord(actor, wsId, {
                  name: (input.name?.trim() || finalIdentity.defaultName).slice(
                    0,
                    120,
                  ),
                  description:
                    input.description ?? finalIdentity.defaultDescription,
                  mode: "hybrid",
                  language: input.language?.trim() || "zh-CN",
                });
              if (principal.allowedKbIds != null || opts.denyNewKb) {
                throw forbidden(
                  "KB-scoped credentials cannot auto-provision a new knowledge base.",
                );
              }
              if (
                requestedAutoEvalSuiteId !== undefined &&
                requestedAutoEvalSuiteId !== null
              ) {
                throw badRequest(
                  `Eval suite "${requestedAutoEvalSuiteId}" cannot be configured when provisioning a new knowledge base; create the knowledge base and eval suite first.`,
                );
              }
              kb = prepared.kb;
              conn = makeConn(kb.id);
              try {
                await this.d.db.createKbAndSyncConnectionAtomic(kb, conn);
              } catch (err) {
                if (!isUniqueViolation(err)) throw err;
                kb = { ...kb, slug: `${kb.slug}-${kb.id.slice(-4)}` };
                await this.d.db.createKbAndSyncConnectionAtomic(kb, conn);
              }
              await this.d.storageManager.initializeKbStorage(kb.id);
              await this.d.kbService._invalidateKbMeta(kb.id, wsId);
              await this.d.kbService._audit(
                actor,
                wsId,
                "kb.create",
                "knowledge_base",
                kb.id,
                { slug: kb.slug, name: kb.name, mode: kb.mode },
                prepared.resolved,
              );
              reusedKb = false;
            }
            reusedConnection = false;
          }
          const opNow = nowIso();
          const op: S.ProvisioningOperation = {
            id: uid("prov"),
            workspaceId: wsId,
            kbId: kb.id,
            connectionId: conn.id,
            sourceIdentityKey: identity.key,
            connectorType: plugin.manifest.id,
            status: isAsyncProvision ? "queued" : "syncing",
            reusedKb,
            reusedConnection,
            syncRunId: null,
            compileJobId: null,
            evaluatedRevisionSha: null,
            evalEvaluationRunId: null,
            evalBenchmarkRunId: null,
            generatedDomainCount: 0,
            generatedScenarioCount: 0,
            proposalCount: 0,
            stages: {
              sync: isAsyncProvision ? pendingStage() : runningStage(opNow),
              compile: pendingStage(),
              scenarios: pendingStage(),
              ...(conn.autoEvalSuiteId ? { eval: pendingStage() } : {}),
            },
            errorMessage: null,
            traceId,
            createdAt: opNow,
            updatedAt: opNow,
            finishedAt: null,
          };
          try {
            await this.d.db.createProvisioningOperation(op);
          } catch (err) {
            if (isUniqueViolation(err)) {
              const activeOp = await this.d.db.findActiveProvisioningOperation(
                conn.id,
              );
              if (activeOp) {
                return {
                  deduplicated: true as const,
                  operation: activeOp,
                  kb,
                  connection: this.toPublic(conn),
                };
              }
            }
            throw err;
          }
          await this.audit(
            actor,
            wsId,
            "sync_connection.provision",
            conn.id,
            {
              kbId: kb.id,
              operationId: op.id,
              connectorType: plugin.manifest.id,
              sourceIdentityKey: identity.key,
              reusedKb,
              reusedConnection,
            },
            wsRes.resolved,
          );
          return {
            deduplicated: false as const,
            operation: op,
            kb,
            connection: conn,
          };
        },
      );
      if (!prep.deduplicated || attempt > 0) break;
      const reconciled =
        await this.d.db.reconcileAbandonedProvisioningOperations(
          prep.connection.id,
          this.staleBeforeIso(),
        );
      if (reconciled === 0) break;
    }
    if (prep.deduplicated) {
      return {
        deduplicated: true,
        operation: prep.operation,
        kb: prep.kb,
        connection: prep.connection,
        syncRun: null,
        compileJob: null,
      };
    }
    const connSecrets = [
      ...inputSecrets,
      ...collectConfigSecrets(
        plugin,
        this.dec(prep.connection.encryptedConfig),
      ),
    ];
    const executeProvisionSync = async (syncActor: AuthActor) => {
      try {
        return await this.runSync(syncActor, prep.kb.id, prep.connection.id, {
          syncMode: input.syncMode ?? prep.connection.syncMode,
          trigger: "manual",
          provisioningOperationId: prep.operation.id,
          compileMode: input.compileMode,
        });
      } catch (err) {
        const msg = redactErrorText(errorMessage(err), connSecrets);
        await this.d.db
          .updateProvisioningOperationAtomic(
            wsId,
            prep.operation.id,
            (current) => {
              if (
                isTerminalProvisionStatus(current.status) ||
                current.compileJobId
              )
                return null;
              const failAt = nowIso();
              const syncDone = current.stages.sync.status === "completed";
              return {
                ...current,
                status: "failed",
                stages: {
                  sync: syncDone
                    ? current.stages.sync
                    : {
                        ...current.stages.sync,
                        status: "failed",
                        startedAt: current.stages.sync.startedAt ?? failAt,
                        finishedAt: failAt,
                        error: msg,
                      },
                  compile:
                    syncDone && current.stages.compile.status === "running"
                      ? {
                          ...current.stages.compile,
                          status: "failed",
                          finishedAt: failAt,
                          error: msg,
                        }
                      : current.stages.compile.status === "pending"
                        ? skippedStage(failAt, "Skipped due to failure")
                        : current.stages.compile,
                  scenarios:
                    current.stages.scenarios.status === "running"
                      ? {
                          ...current.stages.scenarios,
                          status: "failed",
                          finishedAt: failAt,
                          error: msg,
                        }
                      : current.stages.scenarios.status === "pending"
                        ? skippedStage(failAt, "Skipped due to failure")
                        : current.stages.scenarios,
                  ...(current.stages.eval
                    ? {
                        eval:
                          current.stages.eval.status === "running"
                            ? {
                                ...current.stages.eval,
                                status: "failed" as const,
                                finishedAt: failAt,
                                error: msg,
                              }
                            : current.stages.eval.status === "pending"
                              ? skippedStage(failAt, "Skipped due to failure")
                              : current.stages.eval,
                      }
                    : {}),
                },
                errorMessage: msg,
                updatedAt: failAt,
                finishedAt: failAt,
              };
            },
          )
          .catch(() => undefined);
        throw sanitizeError(err, connSecrets);
      }
    };
    if (isAsyncProvision) {
      this.d.jobQueue.enqueue(
        `provision:${prep.connection.id}`,
        prep.operation.id,
        async () => {
          await this.trackTask(
            (async () => {
              const currentOp = await this.d.db.getProvisioningOperation(
                wsId,
                prep.operation.id,
              );
              if (!currentOp || isTerminalProvisionStatus(currentOp.status)) {
                return;
              }
              await executeProvisionSync(bgActor);
            })().catch((err: unknown) => {
              this.d.logger?.error("async_provision_sync_failed", {
                connectionId: prep.connection.id,
                kbId: prep.kb.id,
                operationId: prep.operation.id,
                connectorType: plugin.manifest.id,
                error: redactErrorText(errorMessage(err), connSecrets),
              });
            }),
            "async_provision_sync",
          );
        },
      );
      return {
        deduplicated: false,
        operation: prep.operation,
        kb: prep.kb,
        connection: this.toPublic(prep.connection),
        syncRun: null,
        compileJob: null,
      };
    }
    const { syncRun, compileJob } = await executeProvisionSync(actor);
    const [latestOp, latestConn, latestKb] = await Promise.all([
      this.d.db.getProvisioningOperation(wsId, prep.operation.id),
      this.d.db.getExternalSyncConnection(prep.kb.id, prep.connection.id),
      this.d.db.getKnowledgeBase(prep.kb.id),
    ]);
    return {
      deduplicated: false,
      operation: latestOp ?? prep.operation,
      kb: latestKb ?? prep.kb,
      connection: this.toPublic(latestConn ?? prep.connection),
      syncRun,
      compileJob,
    };
  }
  async listProvisioningOperations(
    actor: AuthActor,
    workspaceId: string,
    query: ParsedPaginationQuery & { kbId?: string; connectionId?: string },
  ): Promise<S.ProvisioningOperationListResponse> {
    const wsId = workspaceId.trim();
    if (!wsId) throw badRequest("workspaceId is required.");
    await this.d.kbService.requireWorkspacePermission(actor, wsId, "sync:read");
    const principal = toP(actor);
    const filters = {
      ...(query.kbId ? { kbId: query.kbId } : {}),
      ...(query.connectionId ? { connectionId: query.connectionId } : {}),
    };
    if (principal.allowedKbIds == null) {
      const [total, operations] = await Promise.all([
        this.d.db.countProvisioningOperations(wsId, filters),
        this.d.db.listProvisioningOperations(
          wsId,
          filters,
          query.pageSize,
          query.offset,
          query.sortOrder,
        ),
      ]);
      return {
        operations,
        pagination: buildPaginationMeta(total, query.offset, query.pageSize),
      };
    }
    const allowSet = new Set(principal.allowedKbIds);
    if (filters.kbId) {
      if (!allowSet.has(filters.kbId)) {
        throw forbidden(
          `API key is not authorized for knowledge base "${filters.kbId}".`,
        );
      }
      const [total, operations] = await Promise.all([
        this.d.db.countProvisioningOperations(wsId, filters),
        this.d.db.listProvisioningOperations(
          wsId,
          filters,
          query.pageSize,
          query.offset,
          query.sortOrder,
        ),
      ]);
      return {
        operations,
        pagination: buildPaginationMeta(total, query.offset, query.pageSize),
      };
    }
    if (filters.connectionId) {
      const conn = await this.d.db.getExternalSyncConnectionById(
        filters.connectionId,
      );
      if (conn && conn.workspaceId === wsId && !allowSet.has(conn.kbId)) {
        throw forbidden(
          `API key is not authorized for knowledge base "${conn.kbId}".`,
        );
      }
    }
    const allowedKbs = [...allowSet];
    if (!allowedKbs.length) {
      return {
        operations: [],
        pagination: buildPaginationMeta(0, query.offset, query.pageSize),
      };
    }
    if (allowedKbs.length === 1) {
      const scoped = { ...filters, kbId: allowedKbs[0]! };
      const [total, operations] = await Promise.all([
        this.d.db.countProvisioningOperations(wsId, scoped),
        this.d.db.listProvisioningOperations(
          wsId,
          scoped,
          query.pageSize,
          query.offset,
          query.sortOrder,
        ),
      ]);
      return {
        operations,
        pagination: buildPaginationMeta(total, query.offset, query.pageSize),
      };
    }
    const need = query.offset + query.pageSize;
    const fetchForKb = async (kbId: string) => {
      const rows: S.ProvisioningOperation[] = [];
      for (let off = 0; off < need; off += 200) {
        const batch = await this.d.db.listProvisioningOperations(
          wsId,
          { ...filters, kbId },
          Math.min(200, need - off),
          off,
          query.sortOrder,
        );
        rows.push(...batch);
        if (batch.length < 200) break;
      }
      return rows;
    };
    const [counts, lists] = await Promise.all([
      Promise.all(
        allowedKbs.map((kbId) =>
          this.d.db.countProvisioningOperations(wsId, { ...filters, kbId }),
        ),
      ),
      Promise.all(allowedKbs.map(fetchForKb)),
    ]);
    const total = counts.reduce((sum, n) => sum + n, 0);
    const dir = query.sortOrder === "asc" ? 1 : -1;
    const merged = lists
      .flat()
      .sort(
        (a, b) =>
          (a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) *
          dir,
      );
    return {
      operations: merged.slice(query.offset, query.offset + query.pageSize),
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }
  async getProvisioningOperation(
    actor: AuthActor,
    workspaceId: string,
    opId: string,
  ): Promise<S.ProvisioningOperation> {
    const wsId = workspaceId.trim();
    if (!wsId) throw badRequest("workspaceId is required.");
    await this.d.kbService.requireWorkspacePermission(actor, wsId, "sync:read");
    const op = await this.d.db.getProvisioningOperation(wsId, opId);
    if (!op) throw notFound(`Provisioning operation "${opId}" not found.`);
    const principal = toP(actor);
    if (
      principal.allowedKbIds != null &&
      !principal.allowedKbIds.includes(op.kbId)
    ) {
      throw forbidden(
        `API key is not authorized for knowledge base "${op.kbId}".`,
      );
    }
    return op;
  }
  private async upsertItem(
    kbId: string,
    rec: StoredSyncConnection,
    item: ExternalSyncItem,
    hint: "added" | "updated",
    cnt: SyncCounts,
  ) {
    const { db, storageManager: sm } = this.d;
    const {
      filename,
      content,
      title: rawTitle,
      contentHash,
      externalUri: rawUri,
      sourceVersion,
    } = item;
    const uri = sanitizePublishedUrl(rawUri);
    const title = sanitizePublishedUrl(rawTitle);
    const sanitizedItemMeta = sanitizeSourceMetadata(item.metadata);
    const rawLegacy = item.legacyExternalUris ?? [];
    const lookupUris = [
      ...new Set(
        [
          uri,
          rawUri,
          ...rawLegacy,
          ...rawLegacy.map(sanitizePublishedUrl),
        ].filter((u) => u.trim().length > 0),
      ),
    ];
    const ex = await db.findDataSourceByExternalUris(kbId, lookupUris, rec.id);
    const priorLegacy = Array.isArray(ex?.metadata.legacyExternalUris)
      ? ex.metadata.legacyExternalUris
          .filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
          .map(sanitizePublishedUrl)
      : [];
    const legacyExternalUris = [
      ...new Set(
        [
          ...priorLegacy,
          ...(ex?.uri ? [sanitizePublishedUrl(ex.uri)] : []),
          ...(typeof ex?.metadata.externalUri === "string" &&
          ex.metadata.externalUri.trim().length > 0
            ? [sanitizePublishedUrl(ex.metadata.externalUri)]
            : []),
        ].filter((u) => u !== uri),
      ),
    ];
    if (ex?.contentHash && ex.contentHash === contentHash) {
      const sanitizedPrevUrl =
        typeof ex.metadata.url === "string"
          ? sanitizePublishedUrl(ex.metadata.url)
          : undefined;
      const sanitizedItemUrl =
        typeof sanitizedItemMeta.url === "string"
          ? sanitizedItemMeta.url
          : undefined;
      const metaUrlNeedsUpdate =
        typeof ex.metadata.url === "string" &&
        ex.metadata.url !== (sanitizedItemUrl ?? sanitizedPrevUrl);
      if (
        ex.uri !== uri ||
        ex.metadata.externalUri !== uri ||
        metaUrlNeedsUpdate
      ) {
        const now = nowIso();
        const conn = { connectorType: rec.type, externalConnectionId: rec.id };
        const prevDocKey = sourceDocKeyFromMetadata(ex.metadata);
        const stored = await sm.readSourceDocument(kbId, ex.id, prevDocKey);
        let newDocKey: string | undefined;
        if (stored && stored.uri !== uri) {
          const upgradeVersionKey = makeVersionKey(contentHash);
          newDocKey = await sm.saveSourceDocument(
            kbId,
            { ...stored, uri },
            upgradeVersionKey,
          );
        }
        const { legacyExternalUris: _prevLegacy, ...rawPrevMeta } = ex.metadata;
        const prevMeta = sanitizeSourceMetadata(rawPrevMeta);
        try {
          await db.upsertDataSource({
            ...ex,
            name: ex.name === rawTitle ? title : sanitizePublishedUrl(ex.name),
            uri,
            config: { ...ex.config, ...conn, filename },
            metadata: {
              ...prevMeta,
              ...sanitizedItemMeta,
              ...conn,
              externalUri: uri,
              ...(legacyExternalUris.length ? { legacyExternalUris } : {}),
              ...(newDocKey
                ? { sourceDocObjectKey: newDocKey }
                : prevDocKey
                  ? { sourceDocObjectKey: prevDocKey }
                  : {}),
              ...(sourceVersion ? { sourceVersion } : {}),
            },
            lastSyncedAt: now,
            updatedAt: now,
          });
        } catch (err) {
          if (newDocKey) await sm.deleteObjectKey(newDocKey);
          throw err;
        }
        if (newDocKey) {
          const oldDocKey = prevDocKey ?? sm.sourceObjectKey(kbId, ex.id);
          if (oldDocKey !== newDocKey) await sm.deleteObjectKey(oldDocKey);
        }
      }
      cnt.itemsSkipped += 1;
      return;
    }
    const now = nowIso();
    const sourceId = ex?.id ?? uid("src");
    const mimeType = item.mimeType ?? "text/markdown";
    const versionKey = makeVersionKey(contentHash);
    const prevDocKey = ex
      ? (sourceDocKeyFromMetadata(ex.metadata) ??
        sm.sourceObjectKey(kbId, ex.id))
      : undefined;
    const prevRawKey =
      typeof ex?.metadata.rawObjectKey === "string" &&
      ex.metadata.rawObjectKey.trim()
        ? ex.metadata.rawObjectKey.trim()
        : undefined;
    const rawObjectKey = await sm.saveRawSourceArtifact(
      kbId,
      sourceId,
      filename,
      content,
      mimeType,
      versionKey,
    );
    let sourceDocObjectKey: string | undefined;
    try {
      const chunks = await splitSourceText(content, {
        sourceId,
        name: title,
        mimeType,
      });
      const pages = [{ page_number: 1, text: content }];
      sourceDocObjectKey = await sm.saveSourceDocument(
        kbId,
        {
          sourceId,
          markdown: content,
          pages,
          contentHash,
          uri,
          rawObjectKey,
        },
        versionKey,
      );
      const conn = { connectorType: rec.type, externalConnectionId: rec.id };
      const sourceRow: S.DataSource = {
        id: sourceId,
        kbId,
        type: toSrcType(rec.type),
        name: title,
        uri,
        status: "ready",
        config: { ...conn, filename },
        contentHash,
        metadata: {
          ...sanitizedItemMeta,
          ...conn,
          externalUri: uri,
          ...(legacyExternalUris.length ? { legacyExternalUris } : {}),
          mimeType,
          chunkCount: chunks.length,
          rawObjectKey,
          sourceDocObjectKey,
          ...(sourceVersion ? { sourceVersion } : {}),
        },
        lastSyncedAt: now,
        createdAt: ex?.createdAt ?? now,
        updatedAt: now,
      };
      const rows = chunks.map(({ chunkIndex, content: text, metadata }) => ({
        id: `${sourceId}_chunk_${chunkIndex}`,
        sourceId,
        kbId,
        chunkIndex,
        content: text,
        metadata,
      }));
      await db.persistSyncedDataSourceAtomic(kbId, sourceRow, rows, {
        connectionId: rec.id,
        markNeedsCompile: rec.autoCompile,
      });
    } catch (err) {
      await Promise.all([
        sourceDocObjectKey
          ? sm.deleteObjectKey(sourceDocObjectKey)
          : Promise.resolve(),
        sm.deleteObjectKey(rawObjectKey),
      ]);
      throw err;
    }
    const staleKeys: string[] = [];
    if (prevDocKey && prevDocKey !== sourceDocObjectKey)
      staleKeys.push(prevDocKey);
    if (prevRawKey && prevRawKey !== rawObjectKey) staleKeys.push(prevRawKey);
    if (staleKeys.length) {
      await Promise.all(staleKeys.map((k) => sm.deleteObjectKey(k)));
    }
    if (ex || hint === "updated") cnt.itemsUpdated += 1;
    else cnt.itemsAdded += 1;
  }
  private async postSyncScenarioCheck(
    kb: S.KnowledgeBase,
    actorName: string,
    hasCompileJob: boolean,
  ) {
    const { kbService, logger } = this.d;
    if (!hasCompileJob) await kbService.reviewMonitoredScenarios(kb);
    const pages = await kbService.listPagesForKb(kb);
    if (!pages.some((p) => p.scenario?.research?.autoUpdate)) return;
    const sp = workspaceSystemPrincipal(kb.workspaceId, actorName);
    await runScenarioSelfAuditImpl(kbService, sp, kb.id, {
      mode: "incremental",
      autoPropose: !hasCompileJob,
      escalateGaps: true,
      trigger: "sync",
    }).catch((err: unknown) => {
      logger.warn("sync_scenario_audit_failed", {
        kbId: kb.id,
        error: redactErrorText(errorMessage(err)),
      });
    });
  }
  async runSync(
    a: AuthActor,
    kbId: string,
    connId: string,
    opts: {
      syncMode?: S.SyncMode;
      trigger?: S.SyncTrigger;
      deferPostSyncReview?: boolean;
      lockHeld?: boolean;
      provisioningOperationId?: string;
      compileMode?: S.ProvisionCompileMode;
    } = {},
  ): Promise<{
    syncRun: S.SyncRunLog | null;
    compileJob: S.CompileJob | null;
    queuedFollowUp?: boolean;
    skippedPaused?: boolean;
    operationId?: string;
  }> {
    const res = await this.perm(a, kbId, "sync:manage");
    const initialRec = await this.reqConn(kbId, connId);
    const trigger: S.SyncTrigger = opts.trigger ?? "manual";
    const isAutoTrigger = trigger === "webhook" || trigger === "schedule";
    if (isAutoTrigger && initialRec.status === "paused") {
      if (trigger === "webhook") throw noConn(connId);
      return { syncRun: null, compileJob: null, skippedPaused: true };
    }
    if (trigger === "manual" || toP(a).kind !== "system") {
      if (initialRec.autoCompile) await this.perm(a, kbId, "compile:run");
      if (initialRec.autoGenerateScenarios)
        await this.perm(a, kbId, "page:write");
      if (initialRec.autoEvalSuiteId) {
        await this.perm(a, kbId, "page:write");
        await this.perm(a, kbId, "kb:read");
      }
    }
    this.reqPlugin(initialRec.type);
    const handleActiveConflict = async (operationId?: string) => {
      if (isAutoTrigger) {
        const current = await this.d.db.getExternalSyncConnection(
          initialRec.kbId,
          initialRec.id,
        );
        if (!current || current.status === "paused") {
          if (trigger === "webhook") throw noConn(connId);
          return {
            syncRun: null,
            compileJob: null,
            skippedPaused: true as const,
          };
        }
        await this.d.db.setExternalSyncConnectionPendingResync(
          initialRec.kbId,
          initialRec.id,
          true,
        );
        return {
          syncRun: null,
          compileJob: null,
          queuedFollowUp: true as const,
          ...(operationId ? { operationId } : {}),
        };
      }
      throw conflict(
        "A sync or compile operation is already active for this connection.",
        {
          code: "sync_in_progress",
          connectionId: initialRec.id,
          ...(operationId ? { operationId } : {}),
        },
      );
    };
    const execute = () => this.runSyncLocked(a, res, kbId, connId, opts);
    if (opts.lockHeld) return execute();
    await this.d.db.reconcileAbandonedProvisioningOperations(
      initialRec.id,
      this.staleBeforeIso(),
    );
    const preActive = await this.d.db.findActiveProvisioningOperation(
      initialRec.id,
    );
    if (preActive && preActive.id !== opts.provisioningOperationId) {
      return handleActiveConflict(preActive.id);
    }
    const locked = await this.tryRunWithConnLock(initialRec.id, execute);
    if (!locked.acquired) {
      const activeOp = await this.d.db.findActiveProvisioningOperation(
        initialRec.id,
      );
      return handleActiveConflict(activeOp?.id);
    }
    if (
      !locked.value.queuedFollowUp &&
      locked.value.syncRun?.status === "success"
    ) {
      this.scheduleFollowUpResync(kbId, initialRec.id);
    }
    return locked.value;
  }
  private async runSyncLocked(
    a: AuthActor,
    res: Awaited<ReturnType<SyncService["perm"]>>,
    kbId: string,
    connId: string,
    opts: {
      syncMode?: S.SyncMode;
      trigger?: S.SyncTrigger;
      deferPostSyncReview?: boolean;
      lockHeld?: boolean;
      provisioningOperationId?: string;
      compileMode?: S.ProvisionCompileMode;
    },
  ): Promise<{
    syncRun: S.SyncRunLog | null;
    compileJob: S.CompileJob | null;
    queuedFollowUp?: boolean;
    skippedPaused?: boolean;
    operationId?: string;
  }> {
    const { db, storageManager: sm, claimsService, kbService, logger } = this.d;
    const { kb } = res;
    const p = toP(a);
    const rec = await this.reqConn(kbId, connId);
    const trigger: S.SyncTrigger = opts.trigger ?? "manual";
    if (
      (trigger === "schedule" || trigger === "webhook") &&
      rec.status === "paused"
    ) {
      if (trigger === "webhook") throw noConn(connId);
      return { syncRun: null, compileJob: null, skippedPaused: true };
    }
    if (trigger === "manual" || p.kind !== "system") {
      if (rec.autoCompile) await this.perm(a, kbId, "compile:run");
      if (rec.autoGenerateScenarios) await this.perm(a, kbId, "page:write");
      if (rec.autoEvalSuiteId) {
        await this.perm(a, kbId, "page:write");
        await this.perm(a, kbId, "kb:read");
      }
    }
    const expectedEncryptedConfig = rec.encryptedConfig;
    const claimedPendingSeq = rec.pendingResync
      ? (rec.pendingResyncSeq ?? 0)
      : undefined;
    const plugin = this.reqPlugin(rec.type);
    const wasTruncated = rec.lastSyncSummary?.truncated === true;
    const reconcile =
      wasTruncated ||
      Boolean(rec.needsReconcile) ||
      rec.lastSyncSummary?.needsReconcile === true ||
      Boolean(rec.needsCompile);
    const syncMode = reconcile ? "full" : (opts.syncMode ?? rec.syncMode);
    const traceId = p.traceId ?? getRequestContext()?.traceId ?? null;
    const extra = {
      ...(p.requestId ? { requestId: p.requestId } : {}),
      ...(traceId ? { traceId } : {}),
    };
    const sp = workspaceSystemPrincipal(kb.workspaceId, p.actorName, extra);
    const span = {
      kbId: kb.id,
      connectionId: rec.id,
      connectorType: rec.type,
      syncMode,
      trigger,
    };
    return withSpan(logger, "sync.external", span, async () => {
      const cnt: SyncCounts = {
        itemsAdded: 0,
        itemsUpdated: 0,
        itemsDeleted: 0,
        itemsSkipped: 0,
      };
      const runLogId = uid("srun");
      const decCfg = this.dec(rec.encryptedConfig);
      const syncSecrets = collectConfigSecrets(plugin, decCfg);
      const isAutoTrigger = trigger === "webhook" || trigger === "schedule";
      let provOpId = opts.provisioningOperationId ?? null;
      let existingActive = await db.findActiveProvisioningOperation(rec.id);
      if (existingActive && existingActive.id !== provOpId) {
        if (
          (await db.reconcileAbandonedProvisioningOperations(
            rec.id,
            this.staleBeforeIso(),
          )) > 0
        ) {
          existingActive = await db.findActiveProvisioningOperation(rec.id);
        }
      }
      if (existingActive && existingActive.id !== provOpId) {
        if (isAutoTrigger) {
          await db.setExternalSyncConnectionPendingResync(kb.id, rec.id, true);
          return {
            syncRun: null,
            compileJob: null,
            queuedFollowUp: true,
            operationId: existingActive.id,
          };
        }
        throw conflict(
          "A sync or compile operation is already active for this connection.",
          {
            code: "sync_in_progress",
            connectionId: rec.id,
            operationId: existingActive.id,
          },
        );
      }
      if (
        !provOpId &&
        (rec.autoCompile ||
          rec.autoGenerateScenarios ||
          Boolean(rec.autoEvalSuiteId))
      ) {
        const opNow = nowIso();
        const sourceIdentityKey =
          rec.sourceIdentityKey ??
          resolveConnectorSourceIdentity(plugin, decCfg).key;
        const tracked: S.ProvisioningOperation = {
          id: uid("prov"),
          workspaceId: kb.workspaceId,
          kbId: kb.id,
          connectionId: rec.id,
          sourceIdentityKey,
          connectorType: rec.type,
          status: "syncing",
          reusedKb: true,
          reusedConnection: true,
          syncRunId: runLogId,
          compileJobId: null,
          evaluatedRevisionSha: null,
          evalEvaluationRunId: null,
          evalBenchmarkRunId: null,
          generatedDomainCount: 0,
          generatedScenarioCount: 0,
          proposalCount: 0,
          stages: {
            sync: runningStage(opNow),
            compile: pendingStage(),
            scenarios: pendingStage(),
            ...(rec.autoEvalSuiteId ? { eval: pendingStage() } : {}),
          },
          errorMessage: null,
          traceId,
          createdAt: opNow,
          updatedAt: opNow,
          finishedAt: null,
        };
        try {
          await db.createProvisioningOperation(tracked);
        } catch (err) {
          if (isUniqueViolation(err)) {
            const activeOp = await db.findActiveProvisioningOperation(rec.id);
            if (isAutoTrigger) {
              await db.setExternalSyncConnectionPendingResync(
                kb.id,
                rec.id,
                true,
              );
              return {
                syncRun: null,
                compileJob: null,
                queuedFollowUp: true,
                ...(activeOp ? { operationId: activeOp.id } : {}),
              };
            }
            throw conflict(
              "A sync or compile operation is already active for this connection.",
              {
                code: "sync_in_progress",
                connectionId: rec.id,
                ...(activeOp ? { operationId: activeOp.id } : {}),
              },
            );
          }
          throw err;
        }
        provOpId = tracked.id;
      }
      let runLog: S.SyncRunLog = {
        id: runLogId,
        connectionId: rec.id,
        kbId: kb.id,
        workspaceId: kb.workspaceId,
        status: "running",
        trigger,
        syncMode,
        ...cnt,
        compileJobId: null,
        driftIssueCount: 0,
        errorMessage: null,
        traceId,
        startedAt: nowIso(),
        finishedAt: null,
      };
      await db.createSyncRunLogAndAttachAtomic(
        runLog,
        kb.workspaceId,
        provOpId ?? undefined,
      );
      const updateProvOp = async (
        mutate: (op: S.ProvisioningOperation) => S.ProvisioningOperation | null,
      ) => {
        if (!provOpId) return null;
        return db.updateProvisioningOperationAtomic(
          kb.workspaceId,
          provOpId,
          mutate,
        );
      };
      if (provOpId) {
        await updateProvOp((op) => {
          if (op.status !== "queued" && op.stages.sync.status !== "pending") {
            return null;
          }
          return {
            ...op,
            syncRunId: op.syncRunId ?? runLog.id,
            status: op.status === "queued" ? "syncing" : op.status,
            stages: {
              ...op.stages,
              sync:
                op.stages.sync.status === "pending"
                  ? runningStage(runLog.startedAt)
                  : op.stages.sync,
            },
            updatedAt: runLog.startedAt,
          };
        });
      }
      const finish = async (
        lp: Partial<S.SyncRunLog>,
        outcome: {
          lastSyncStatus: S.SyncRunStatus;
          lastSyncCursor?: Record<string, unknown> | null;
          updateCursor: boolean;
          clearNeedsReconcile?: boolean;
          lastSyncSummary: Record<string, unknown>;
          errorMessage: string | null;
          markError: boolean;
          clearError: boolean;
          clearPendingResyncSeq?: number;
        },
        am: Record<string, unknown>,
      ) => {
        const finishedAt = nowIso();
        runLog = { ...runLog, ...lp, finishedAt };
        await db.updateSyncRunLog(runLog);
        await db.updateExternalSyncConnectionOutcome(kb.id, rec.id, {
          expectedEncryptedConfig,
          lastSyncAt: finishedAt,
          ...outcome,
        });
        await this.audit(
          a,
          kb.workspaceId,
          "sync_connection.run",
          rec.id,
          { kbId: kb.id, syncRunId: runLog.id, ...am },
          res,
        );
      };
      let compileJob: S.CompileJob | null = null;
      let syncCompleted = false;
      let markedNeedsCompile = Boolean(rec.needsCompile);
      let fetchedTruncated: boolean;
      let hasReadySources: boolean;
      let syncDetail: string;
      try {
        const write: SyncBatchWriter = async ({ added, updated }) => {
          for (const item of added)
            await this.upsertItem(kb.id, rec, item, "added", cnt);
          for (const item of updated)
            await this.upsertItem(kb.id, rec, item, "updated", cnt);
        };
        const fetched = await plugin.fetchChanges(
          decCfg,
          rec.lastSyncCursor,
          syncMode,
          write,
        );
        cnt.itemsSkipped += fetched.skipped;
        await write(fetched);
        if (rec.syncDeletions && !fetched.truncated) {
          const deletedIds = new Set<string>();
          const deleteOwnedSource = async (src: S.DataSource) => {
            if (deletedIds.has(src.id)) return;
            const deleted = await db.deleteSyncedDataSourceAtomic(
              kb.id,
              src.id,
              {
                connectionId: rec.id,
                markNeedsCompile: rec.autoCompile,
              },
            );
            if (deleted) {
              deletedIds.add(src.id);
              await sm.deleteSourceDocument(
                kb.id,
                src.id,
                sourceDocKeyFromMetadata(src.metadata),
                typeof src.metadata.rawObjectKey === "string"
                  ? src.metadata.rawObjectKey
                  : undefined,
              );
              cnt.itemsDeleted += 1;
            }
          };
          for (const uri of fetched.deleted) {
            const legacy = fetched.deletedLegacyUris?.[uri] ?? [];
            const lookup = [
              ...new Set([
                sanitizePublishedUrl(uri),
                uri,
                ...legacy.map(sanitizePublishedUrl),
                ...legacy,
              ]),
            ];
            const ex = await db.findDataSourceByExternalUris(
              kb.id,
              lookup,
              rec.id,
            );
            if (!ex || ex.config.externalConnectionId !== rec.id) continue;
            await deleteOwnedSource(ex);
          }
          if (fetched.presentExternalUris !== undefined) {
            const presentExact = new Set(
              fetched.presentExternalUris
                .map((u) => sanitizePublishedUrl(u.trim()))
                .filter(Boolean),
            );
            const presentGitNorm = new Set(
              [...presentExact]
                .map(normalizeGitPrefixUri)
                .filter((u): u is string => u !== null),
            );
            const matchesPresent = (candidate: string) => {
              if (presentExact.has(candidate)) return true;
              const sanitized = sanitizePublishedUrl(candidate);
              if (sanitized !== candidate && presentExact.has(sanitized))
                return true;
              const norm = normalizeGitPrefixUri(candidate);
              return norm !== null && presentGitNorm.has(norm);
            };
            const ownedSources = (await db.listDataSources(kb.id)).filter(
              (s) => s.config.externalConnectionId === rec.id,
            );
            for (const src of ownedSources) {
              if (deletedIds.has(src.id)) continue;
              const candidates = [
                ...(typeof src.uri === "string" && src.uri.trim()
                  ? [src.uri.trim()]
                  : []),
                ...(typeof src.metadata.externalUri === "string" &&
                src.metadata.externalUri.trim()
                  ? [src.metadata.externalUri.trim()]
                  : []),
                ...(Array.isArray(src.metadata.legacyExternalUris)
                  ? src.metadata.legacyExternalUris
                      .filter((u): u is string => typeof u === "string")
                      .map((u) => u.trim())
                      .filter(Boolean)
                  : []),
              ];
              if (!candidates.some(matchesPresent)) {
                await deleteOwnedSource(src);
              }
            }
          }
        }
        const changed = cnt.itemsAdded + cnt.itemsUpdated + cnt.itemsDeleted;
        fetchedTruncated = Boolean(fetched.truncated);
        syncDetail = `+${cnt.itemsAdded}/~${cnt.itemsUpdated}/-${cnt.itemsDeleted}/=${cnt.itemsSkipped}`;
        hasReadySources =
          cnt.itemsAdded + cnt.itemsUpdated > 0 ||
          (await db.listDataSources(kb.id)).some((s) => s.status === "ready");
        if (rec.autoCompile && changed > 0) {
          markedNeedsCompile = true;
        }
        if (
          (!rec.autoCompile || (!fetchedTruncated && !hasReadySources)) &&
          markedNeedsCompile
        ) {
          await db.setExternalSyncConnectionNeedsCompile(kb.id, rec.id, false);
          markedNeedsCompile = false;
        }
        const driftIssueCount = (await claimsService.inspectKbClaims(kb.id))
          .issues.length;
        const [existingPages, compileJobs] =
          rec.autoCompile && !fetched.truncated && hasReadySources
            ? await Promise.all([
                kbService.listPages(sp, kb.id),
                kbService.listCompileJobs(sp, kb.id),
              ])
            : [[], []];
        const latestJob = compileJobs[0];
        const shouldCompile =
          rec.autoCompile &&
          !fetched.truncated &&
          hasReadySources &&
          (changed > 0 ||
            markedNeedsCompile ||
            driftIssueCount > 0 ||
            wasTruncated ||
            opts.compileMode === "full" ||
            opts.compileMode === "init" ||
            existingPages.length === 0 ||
            latestJob?.status === "failed");
        if (fetched.truncated) {
          syncCompleted = true;
          const truncAt = nowIso();
          await updateProvOp((op) => ({
            ...op,
            syncRunId: runLog.id,
            status: "partial",
            stages: {
              sync: {
                status: "completed",
                startedAt: op.stages.sync.startedAt ?? runLog.startedAt,
                finishedAt: truncAt,
                detail: syncDetail,
                error: null,
              },
              compile: skippedStage(truncAt, "Skipped due to truncated sync"),
              scenarios: skippedStage(truncAt, "Skipped due to truncated sync"),
              ...(rec.autoEvalSuiteId || op.stages.eval
                ? {
                    eval: skippedStage(
                      truncAt,
                      "Skipped auto-eval because sync inventory was truncated",
                    ),
                  }
                : {}),
            },
            errorMessage: null,
            updatedAt: truncAt,
            finishedAt: truncAt,
          }));
        } else if (shouldCompile) {
          const mode =
            opts.compileMode ??
            (existingPages.length === 0 ? "full" : "incremental");
          syncCompleted = true;
          const syncDoneAt = nowIso();
          await updateProvOp((op) => ({
            ...op,
            syncRunId: runLog.id,
            stages: {
              ...op.stages,
              sync: {
                status: "completed",
                startedAt: op.stages.sync.startedAt ?? runLog.startedAt,
                finishedAt: syncDoneAt,
                detail: syncDetail,
                error: null,
              },
              ...(rec.autoEvalSuiteId
                ? { eval: op.stages.eval ?? pendingStage() }
                : {}),
            },
            updatedAt: syncDoneAt,
          }));
          compileJob = await kbService.triggerCompile(sp, kb.id, {
            mode,
            type: "compile",
            clearNeedsCompileConnectionId: rec.id,
            ...(rec.autoGenerateScenarios
              ? { autoGenerateScenarios: true }
              : {}),
            autoEvalSuiteId:
              !fetchedTruncated && rec.autoEvalSuiteId
                ? rec.autoEvalSuiteId
                : null,
            ...(provOpId
              ? {
                  provisioningOperationId: provOpId,
                  provisioningLink: {
                    opId: provOpId,
                    now: syncDoneAt,
                    detail: `Compile queued (${mode})`,
                  },
                }
              : {}),
          });
          markedNeedsCompile = false;
        }
        if (changed && !fetched.truncated && !opts.deferPostSyncReview)
          await this.postSyncScenarioCheck(
            kb,
            p.actorName,
            Boolean(compileJob),
          );
        const sum = {
          ...cnt,
          driftIssueCount,
          compileJobId: compileJob?.id ?? null,
        };
        const status = fetched.truncated ? "partial" : "success";
        const needsTransientRetry =
          status === "partial" &&
          fetched.truncationReason === "transient_failure";
        const lastSyncSummary = {
          ...sum,
          ...pickDef({
            truncated: fetched.truncated,
            truncationReason: fetched.truncationReason,
            totalDiscovered: fetched.totalDiscovered,
          }),
          ...(needsTransientRetry ? { needsRetry: true } : {}),
          ...(status === "partial" &&
          (markedNeedsCompile ||
            needsTransientRetry ||
            claimedPendingSeq !== undefined)
            ? {
                failedPendingResyncSeq:
                  claimedPendingSeq ?? rec.pendingResyncSeq ?? 0,
              }
            : {}),
        };
        await finish(
          { status, ...sum, errorMessage: null },
          {
            lastSyncStatus: status,
            lastSyncCursor: fetched.truncated ? undefined : fetched.nextCursor,
            updateCursor: !fetched.truncated,
            clearNeedsReconcile: !fetched.truncated && status === "success",
            lastSyncSummary,
            errorMessage: null,
            markError: false,
            clearError: true,
            ...(status === "success" && claimedPendingSeq !== undefined
              ? { clearPendingResyncSeq: claimedPendingSeq }
              : {}),
          },
          { trigger, syncMode, status, ...lastSyncSummary },
        );
      } catch (error) {
        const mutatedBeforeError =
          cnt.itemsAdded + cnt.itemsUpdated + cnt.itemsDeleted > 0;
        const persistNeedsReconcile =
          mutatedBeforeError ||
          wasTruncated ||
          Boolean(rec.needsReconcile) ||
          rec.lastSyncSummary?.needsReconcile === true;
        if (
          rec.autoCompile &&
          !compileJob &&
          !markedNeedsCompile &&
          mutatedBeforeError
        ) {
          await db
            .setExternalSyncConnectionNeedsCompile(kb.id, rec.id, true)
            .catch(() => undefined);
        }
        const msg = redactErrorText(errorMessage(error), syncSecrets);
        const { truncationReason: _prevTruncationReason, ...rawBaseSummary } =
          rec.lastSyncSummary ?? {
            ...cnt,
            driftIssueCount: 0,
            compileJobId: compileJob?.id ?? null,
          };
        const baseSummary = redactValue(rawBaseSummary, syncSecrets) as Record<
          string,
          unknown
        >;
        await finish(
          { ...cnt, status: "failed", errorMessage: msg },
          {
            lastSyncStatus: "failed",
            updateCursor: false,
            lastSyncSummary: {
              ...baseSummary,
              ...(persistNeedsReconcile ? { needsReconcile: true } : {}),
              failedPendingResyncSeq:
                claimedPendingSeq ?? rec.pendingResyncSeq ?? 0,
            },
            errorMessage: msg,
            markError: true,
            clearError: false,
          },
          { status: "failed", error: msg },
        );
        const failAt = nowIso();
        await updateProvOp((op) => {
          if (isTerminalProvisionStatus(op.status) || compileJob) return null;
          return {
            ...op,
            syncRunId: op.syncRunId ?? runLog.id,
            status: "failed",
            stages: {
              sync: syncCompleted
                ? op.stages.sync
                : {
                    status: "failed",
                    startedAt: op.stages.sync.startedAt ?? runLog.startedAt,
                    finishedAt: failAt,
                    detail: null,
                    error: msg,
                  },
              compile: syncCompleted
                ? {
                    status: "failed",
                    startedAt: op.stages.compile.startedAt ?? failAt,
                    finishedAt: failAt,
                    detail: null,
                    error: msg,
                  }
                : skippedStage(failAt, "Skipped due to sync failure"),
              scenarios: skippedStage(failAt, "Skipped due to failure"),
              ...(rec.autoEvalSuiteId || op.stages.eval
                ? { eval: skippedStage(failAt, "Skipped due to failure") }
                : {}),
            },
            errorMessage: msg,
            updatedAt: failAt,
            finishedAt: failAt,
          };
        }).catch(() => undefined);
        throw sanitizeError(error, syncSecrets);
      }
      if (provOpId && !fetchedTruncated && !compileJob) {
        const syncDoneAt = nowIso();
        const skipReason = !rec.autoCompile
          ? "autoCompile disabled"
          : !hasReadySources
            ? "No ready sources to compile"
            : "No source changes detected";
        if (rec.autoGenerateScenarios) {
          await updateProvOp((op) => ({
            ...op,
            syncRunId: runLog.id,
            status: "generating_scenarios",
            stages: {
              sync: {
                status: "completed",
                startedAt: op.stages.sync.startedAt ?? runLog.startedAt,
                finishedAt: syncDoneAt,
                detail: syncDetail,
                error: null,
              },
              compile: skippedStage(syncDoneAt, skipReason),
              scenarios: runningStage(syncDoneAt),
              ...(rec.autoEvalSuiteId || op.stages.eval
                ? {
                    eval: skippedStage(
                      syncDoneAt,
                      "Skipped auto-eval because no new revision was compiled",
                    ),
                  }
                : {}),
            },
            updatedAt: syncDoneAt,
          }));
          try {
            const rawSha = await sm.getCachedHeadSha(kb.id);
            const headSha = rawSha && rawSha !== "empty" ? rawSha : "HEAD";
            const scenRes = await autoGenerateScenariosForKb(
              kbService,
              sp,
              kb,
              headSha,
            );
            const scenDoneAt = nowIso();
            await updateProvOp((op) => {
              const outcome = resolveAutoScenarioOutcome(
                scenRes,
                op.stages.scenarios.startedAt ?? syncDoneAt,
                scenDoneAt,
              );
              return {
                ...op,
                status: outcome.status,
                evaluatedRevisionSha: scenRes.revisionSha || headSha,
                generatedDomainCount: scenRes.generatedDomainCount,
                generatedScenarioCount: scenRes.generatedScenarioCount,
                proposalCount: scenRes.proposalCount,
                stages: {
                  ...op.stages,
                  scenarios: outcome.stage,
                },
                errorMessage: outcome.errorMessage,
                updatedAt: scenDoneAt,
                finishedAt: scenDoneAt,
              };
            });
          } catch (scenErr) {
            const scenFailAt = nowIso();
            const scenMsg = redactErrorText(errorMessage(scenErr), syncSecrets);
            await updateProvOp((op) => ({
              ...op,
              status: "failed",
              stages: {
                ...op.stages,
                scenarios: {
                  status: "failed",
                  startedAt: op.stages.scenarios.startedAt ?? syncDoneAt,
                  finishedAt: scenFailAt,
                  detail: null,
                  error: scenMsg,
                },
              },
              errorMessage: scenMsg,
              updatedAt: scenFailAt,
              finishedAt: scenFailAt,
            })).catch(() => undefined);
            throw sanitizeError(scenErr, syncSecrets);
          }
        } else {
          await updateProvOp((op) => ({
            ...op,
            syncRunId: runLog.id,
            status: "completed",
            stages: {
              sync: {
                status: "completed",
                startedAt: op.stages.sync.startedAt ?? runLog.startedAt,
                finishedAt: syncDoneAt,
                detail: syncDetail,
                error: null,
              },
              compile: skippedStage(syncDoneAt, skipReason),
              scenarios: skippedStage(
                syncDoneAt,
                "autoGenerateScenarios disabled",
              ),
              ...(rec.autoEvalSuiteId || op.stages.eval
                ? {
                    eval: skippedStage(
                      syncDoneAt,
                      "Skipped auto-eval because no new revision was compiled",
                    ),
                  }
                : {}),
            },
            errorMessage: null,
            updatedAt: syncDoneAt,
            finishedAt: syncDoneAt,
          }));
        }
      }
      return { syncRun: runLog, compileJob };
    });
  }
  async handleWebhook(
    connId: string,
    input: { rawBody: Uint8Array; headers: Headers },
  ): Promise<
    | { status: 200; body: { ok: true; event: string; ignored?: boolean } }
    | {
        status: 202;
        body: {
          accepted: true;
          queuedFollowUp?: true;
          operationId?: string;
          syncRun: S.SyncRunLog | null;
          compileJob: S.CompileJob | null;
        };
      }
  > {
    const rec = await this.d.db.getExternalSyncConnectionById(connId);
    if (!rec || rec.status === "paused") throw noConn(connId);
    if (rec.type !== "github" && rec.type !== "gitlab")
      throw badRequest(
        `Webhooks are not supported for connector type "${rec.type}".`,
      );
    const dec = this.dec(rec.encryptedConfig);
    const secret =
      typeof dec.webhookSecret === "string" ? dec.webhookSecret.trim() : "";
    if (!secret)
      throw badRequest(
        `Sync connection "${connId}" does not have a webhookSecret configured.`,
      );
    const hdr = (k: string) => input.headers.get(k)?.trim() ?? "";
    if (rec.type === "github") {
      const sig = hdr("x-hub-signature-256");
      const exp = `sha256=${createHmac("sha256", secret).update(input.rawBody).digest("hex")}`;
      if (!sig || !constEq(sig.toLowerCase(), exp.toLowerCase()))
        throw unauthorized("Invalid or missing GitHub webhook signature.");
      const event = hdr("x-github-event").toLowerCase() || "push";
      if (event === "ping") return { status: 200, body: { ok: true, event } };
      if (event !== "push")
        return { status: 200, body: { ok: true, ignored: true, event } };
    } else {
      const tok = hdr("x-gitlab-token");
      if (!tok || !constEq(tok, secret))
        throw unauthorized("Invalid or missing GitLab webhook token.");
      const event = hdr("x-gitlab-event").toLowerCase();
      if (event && !event.includes("push"))
        return { status: 200, body: { ok: true, ignored: true, event } };
    }
    const sp = workspaceSystemPrincipal(
      rec.workspaceId,
      `okf-kb/webhook/${rec.type}`,
    );
    const result = await this.runSync(sp, rec.kbId, rec.id, {
      syncMode: "incremental",
      trigger: "webhook",
    });
    if (result.queuedFollowUp) {
      return {
        status: 202,
        body: {
          accepted: true,
          queuedFollowUp: true,
          ...(result.operationId ? { operationId: result.operationId } : {}),
          syncRun: null,
          compileJob: null,
        },
      };
    }
    return {
      status: 202,
      body: {
        accepted: true,
        syncRun: result.syncRun,
        compileJob: result.compileJob,
      },
    };
  }
  async tickScheduledSyncs(now = new Date()): Promise<number> {
    let triggered = 0;
    const dueByKb = new Map<string, StoredSyncConnection[]>();
    for (const c of await this.d.db.listScheduledSyncConnections()) {
      if (c.status === "paused" || this.activeConnections.has(c.id)) continue;
      const lastSyncMs = c.lastSyncAt ? Date.parse(c.lastSyncAt) : Number.NaN;
      const failedSeq =
        typeof c.lastSyncSummary?.failedPendingResyncSeq === "number"
          ? c.lastSyncSummary.failedPendingResyncSeq
          : undefined;
      const hasNewerPendingEvent =
        c.pendingResync === true &&
        (failedSeq === undefined || (c.pendingResyncSeq ?? 0) > failedSeq);
      const isPageBudgetTruncated =
        c.lastSyncSummary?.truncationReason === "page_budget";
      const isTransientPartial =
        c.lastSyncStatus === "partial" &&
        c.lastSyncSummary?.truncationReason === "transient_failure";
      const hasRetryFlag =
        !isPageBudgetTruncated &&
        (c.lastSyncSummary?.needsRetry === true || isTransientPartial);
      const retryCooldownElapsed =
        Number.isNaN(lastSyncMs) ||
        now.getTime() - lastSyncMs >= NEEDS_COMPILE_RETRY_COOLDOWN_MS;
      const inRetryCooldown =
        (Boolean(c.needsCompile && c.autoCompile) || hasRetryFlag) &&
        !isPageBudgetTruncated &&
        (c.status === "error" ||
          c.lastSyncStatus === "failed" ||
          c.lastSyncStatus === "partial") &&
        !retryCooldownElapsed;
      if (inRetryCooldown && !hasNewerPendingEvent) continue;
      const dueBySchedule =
        c.status === "active" &&
        Boolean(c.syncSchedule) &&
        isScheduleDue(c.syncSchedule!, c.lastSyncAt, now);
      const dueByPending = isPageBudgetTruncated
        ? hasNewerPendingEvent
        : Boolean(c.pendingResync);
      const dueByNeedsCompile =
        Boolean(c.needsCompile) &&
        c.autoCompile &&
        !isPageBudgetTruncated &&
        ((c.status !== "error" &&
          c.lastSyncStatus !== "failed" &&
          c.lastSyncStatus !== "partial") ||
          retryCooldownElapsed);
      const dueByNeedsRetry =
        hasRetryFlag &&
        ((c.status !== "error" &&
          c.lastSyncStatus !== "failed" &&
          c.lastSyncStatus !== "partial") ||
          retryCooldownElapsed);
      if (
        !dueBySchedule &&
        !dueByPending &&
        !dueByNeedsCompile &&
        !dueByNeedsRetry
      )
        continue;
      await this.d.db.reconcileAbandonedProvisioningOperations(
        c.id,
        this.staleBeforeIso(),
      );
      const activeOp = await this.d.db.findActiveProvisioningOperation(c.id);
      if (activeOp) {
        if (dueBySchedule && !c.pendingResync) {
          await this.d.db.setExternalSyncConnectionPendingResync(
            c.kbId,
            c.id,
            true,
          );
        }
        continue;
      }
      const list = dueByKb.get(c.kbId) ?? dueByKb.set(c.kbId, []).get(c.kbId)!;
      list.push(c);
    }
    for (const [kbId, conns] of dueByKb) {
      const multiRepo = conns.length > 1;
      let anyChanged = false;
      let anyCompileJob = false;
      const tasks: Array<Promise<void>> = [];
      for (const c of conns) {
        let resolveAcquired!: (ok: boolean) => void;
        const acquiredPromise = new Promise<boolean>((r) => {
          resolveAcquired = r;
        });
        const task = this.tryRunWithConnLock(c.id, async () => {
          const latest = await this.d.db.getExternalSyncConnection(
            c.kbId,
            c.id,
          );
          if (!latest || latest.status === "paused") {
            resolveAcquired(false);
            return {
              syncRun: null,
              compileJob: null,
              skippedPaused: true as const,
            };
          }
          resolveAcquired(true);
          const sp = workspaceSystemPrincipal(
            latest.workspaceId,
            "okf-kb/scheduler",
          );
          return this.runSync(sp, latest.kbId, latest.id, {
            syncMode: latest.syncMode,
            trigger: latest.syncSchedule ? "schedule" : "webhook",
            deferPostSyncReview: multiRepo,
            lockHeld: true,
          });
        })
          .then((r) => {
            if (!r.acquired) {
              resolveAcquired(false);
              return;
            }
            const { syncRun, compileJob, queuedFollowUp } = r.value;
            if (queuedFollowUp || !syncRun) return;
            if (
              syncRun.status === "success" &&
              syncRun.itemsAdded + syncRun.itemsUpdated + syncRun.itemsDeleted >
                0
            )
              anyChanged = true;
            if (compileJob) anyCompileJob = true;
            if (syncRun.status === "success") {
              this.scheduleFollowUpResync(c.kbId, c.id);
            }
          })
          .catch((e) => {
            resolveAcquired(false);
            this.d.logger?.error("scheduled_sync_failed", {
              connectionId: c.id,
              kbId: c.kbId,
              error: redactErrorText(errorMessage(e)),
            });
          });
        if (await acquiredPromise) {
          triggered += 1;
          tasks.push(task);
        }
      }
      if (!tasks.length) continue;
      this.trackTask(
        Promise.all(tasks).then(async () => {
          if (multiRepo && anyChanged) {
            try {
              const kb = await this.d.db.getKnowledgeBase(kbId);
              if (kb) {
                await this.postSyncScenarioCheck(
                  kb,
                  "okf-kb/scheduler",
                  anyCompileJob,
                );
              }
            } catch (e) {
              this.d.logger?.warn("scheduled_post_sync_review_failed", {
                kbId,
                error: redactErrorText(errorMessage(e)),
              });
            }
          }
        }),
        "scheduled_sync_batch",
      );
    }
    return triggered;
  }
}
