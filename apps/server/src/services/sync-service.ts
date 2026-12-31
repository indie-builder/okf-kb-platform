import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type * as S from "@okf-kb/shared";
import type {
  ConnectorPlugin,
  ConnectorPluginRegistry,
  ExternalSyncItem,
  SyncBatchWriter,
} from "../connectors/external/index.js";
import type { ServerConfig } from "../config.js";
import type { DatabaseStore, StoredSyncConnection } from "../db/types.js";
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
import { badRequest, errorMessage, notFound, unauthorized } from "./errors.js";
import type { AuthActor, KbService } from "./kb-service.js";
import { runScenarioSelfAuditImpl } from "./kb/audit-ops.js";
import type { StorageManager } from "./storage-manager.js";

const INTERVAL_RE = /^every:(\d+)(m|h|d)$/iu;
const uid = (p: string) =>
  `${p}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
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
  constructor(private readonly d: SyncDeps) {}
  listPlugins = () => this.d.registry.listManifests();
  private perm = (a: AuthActor, kbId: string, p: "sync:read" | "sync:manage") =>
    this.d.kbService.requireKbPermission(a, kbId, p);
  private enc = (cfg: Record<string, unknown>) =>
    encryptJsonPayload(cfg, this.d.config.credentialEncryptionKey);
  private dec = (ct: string) =>
    decryptJsonPayload(ct, this.d.config.credentialEncryptionKey);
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
  ) {
    try {
      return disc && p.validateDiscoveryConfig
        ? p.validateDiscoveryConfig(cfg)
        : p.validateConfig(cfg);
    } catch (e) {
      throw badRequest(errorMessage(e));
    }
  }
  private toPublic(rec: StoredSyncConnection): S.ExternalSyncConnection {
    const plugin = this.d.registry.get(rec.type);
    const { encryptedConfig, ...rest } = rec;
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
      return { ...rest, configSummary };
    } catch {
      return {
        ...rest,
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
    const plugin = this.reqPlugin(inp.type);
    validateSyncSchedule(inp.syncSchedule);
    const now = nowIso();
    const rec: StoredSyncConnection = {
      id: uid("sync"),
      workspaceId: res.kb.workspaceId,
      kbId: res.kb.id,
      name: inp.name,
      type: plugin.manifest.id,
      status: "active",
      syncMode: inp.syncMode ?? "incremental",
      syncSchedule: inp.syncSchedule ?? null,
      autoCompile: inp.autoCompile ?? true,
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
    const ex = await this.reqConn(kbId, connId);
    const plugin = this.reqPlugin(ex.type);
    if (inp.syncSchedule !== undefined) validateSyncSchedule(inp.syncSchedule);
    let encryptedConfig = ex.encryptedConfig;
    let lastSyncCursor = ex.lastSyncCursor;
    if (inp.config !== undefined) {
      const previous = this.dec(ex.encryptedConfig);
      const merged = { ...previous };
      const sec = new Set(
        plugin.manifest.configFields
          .filter((f) => f.type === "secret")
          .map((f) => f.key),
      );
      for (const [k, v] of Object.entries(inp.config)) {
        if (sec.has(k) && (v === undefined || v === "")) continue;
        if (v === undefined) delete merged[k];
        else merged[k] = v;
      }
      const next = this.valCfg(plugin, merged);
      if (
        JSON.stringify(plugin.maskConfig(previous)) !==
        JSON.stringify(plugin.maskConfig(next))
      )
        lastSyncCursor = null;
      encryptedConfig = this.enc(next);
    }
    const { config: _c, ...fields } = inp;
    const updated: StoredSyncConnection = {
      ...ex,
      ...pickDef(fields),
      encryptedConfig,
      lastSyncCursor,
      updatedAt: nowIso(),
    };
    await this.d.db.upsertExternalSyncConnection(updated);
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
  ): Promise<S.TestSyncConnectionResponse> {
    try {
      return await p.testConnection(getCfg());
    } catch (e) {
      return { ok: false, message: errorMessage(e) };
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
    return this.runTest(p, cfg);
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
    return p.listResources(this.valCfg(p, inp.config, true), inp.parentId);
  }
  async browseResourcesById(
    a: AuthActor,
    kbId: string,
    connId: string,
    parentId?: string,
  ) {
    await this.perm(a, kbId, "sync:manage");
    const rec = await this.reqConn(kbId, connId);
    return this.reqPlugin(rec.type).listResources(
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
      title,
      contentHash,
      externalUri: uri,
      sourceVersion,
    } = item;
    const ex = await db.findDataSourceByExternalUri(kbId, uri);
    if (ex?.contentHash && ex.contentHash === contentHash) {
      cnt.itemsSkipped += 1;
      return;
    }
    const now = nowIso();
    const sourceId = ex?.id ?? uid("src");
    const mimeType = item.mimeType ?? "text/markdown";
    const rawObjectKey = await sm.saveRawSourceArtifact(
      kbId,
      sourceId,
      filename,
      content,
      mimeType,
    );
    const chunks = await splitSourceText(content, {
      sourceId,
      name: title,
      mimeType,
    });
    const pages = [{ page_number: 1, text: content }];
    await sm.saveSourceDocument(kbId, {
      sourceId,
      markdown: content,
      pages,
      contentHash,
      uri,
      rawObjectKey,
    });
    const conn = { connectorType: rec.type, externalConnectionId: rec.id };
    await db.upsertDataSource({
      id: sourceId,
      kbId,
      type: toSrcType(rec.type),
      name: title,
      uri,
      status: "ready",
      config: { ...conn, filename },
      contentHash,
      metadata: {
        ...item.metadata,
        ...conn,
        externalUri: uri,
        mimeType,
        chunkCount: chunks.length,
        rawObjectKey,
        ...(sourceVersion ? { sourceVersion } : {}),
      },
      lastSyncedAt: now,
      createdAt: ex?.createdAt ?? now,
      updatedAt: now,
    });
    const rows = chunks.map(({ chunkIndex, content: text, metadata }) => ({
      id: `${sourceId}_chunk_${chunkIndex}`,
      sourceId,
      kbId,
      chunkIndex,
      content: text,
      metadata,
    }));
    await db.replaceSourceChunks(kbId, sourceId, rows);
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
        error: errorMessage(err),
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
    } = {},
  ): Promise<{ syncRun: S.SyncRunLog; compileJob: S.CompileJob | null }> {
    const { db, storageManager: sm, claimsService, kbService, logger } = this.d;
    const res = await this.perm(a, kbId, "sync:manage");
    const { kb } = res;
    const p = toP(a);
    const rec = await this.reqConn(kbId, connId);
    const plugin = this.reqPlugin(rec.type);
    const reconcile = rec.lastSyncSummary?.truncated === true;
    const syncMode = reconcile ? "full" : (opts.syncMode ?? rec.syncMode);
    const trigger: S.SyncTrigger = opts.trigger ?? "manual";
    const traceId = p.traceId ?? getRequestContext()?.traceId ?? null;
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
      let runLog: S.SyncRunLog = {
        id: uid("srun"),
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
      await db.createSyncRunLog(runLog);
      const finish = async (
        lp: Partial<S.SyncRunLog>,
        cp: Partial<StoredSyncConnection>,
        am: Record<string, unknown>,
      ) => {
        const finishedAt = nowIso();
        runLog = { ...runLog, ...lp, finishedAt };
        await db.updateSyncRunLog(runLog);
        await db.upsertExternalSyncConnection({
          ...rec,
          ...cp,
          lastSyncAt: finishedAt,
          updatedAt: finishedAt,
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
      try {
        const write: SyncBatchWriter = async ({ added, updated }) => {
          for (const item of added)
            await this.upsertItem(kb.id, rec, item, "added", cnt);
          for (const item of updated)
            await this.upsertItem(kb.id, rec, item, "updated", cnt);
        };
        const fetched = await plugin.fetchChanges(
          this.dec(rec.encryptedConfig),
          rec.lastSyncCursor,
          syncMode,
          write,
        );
        cnt.itemsSkipped += fetched.skipped;
        await write(fetched);
        if (rec.syncDeletions && !fetched.truncated) {
          for (const uri of fetched.deleted) {
            const ex = await db.findDataSourceByExternalUri(kb.id, uri);
            if (ex?.config.externalConnectionId !== rec.id) continue;
            await db.deleteDataSource(kb.id, ex.id);
            await sm.deleteSourceDocument(kb.id, ex.id);
            cnt.itemsDeleted += 1;
          }
        }
        const driftIssueCount = (await claimsService.inspectKbClaims(kb.id))
          .issues.length;
        const changed = cnt.itemsAdded + cnt.itemsUpdated + cnt.itemsDeleted;
        if (
          rec.autoCompile &&
          !fetched.truncated &&
          (changed > 0 || driftIssueCount > 0 || reconcile) &&
          (cnt.itemsAdded + cnt.itemsUpdated > 0 ||
            (await db.listDataSources(kb.id)).some((s) => s.status === "ready"))
        ) {
          const extra = {
            ...(p.requestId ? { requestId: p.requestId } : {}),
            ...(traceId ? { traceId } : {}),
          };
          const sp = workspaceSystemPrincipal(
            kb.workspaceId,
            p.actorName,
            extra,
          );
          const mode =
            (await kbService.listPages(sp, kb.id)).length === 0
              ? "full"
              : "incremental";
          compileJob = await kbService.triggerCompile(sp, kb.id, {
            mode,
            type: "compile",
          });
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
        const lastSyncSummary = {
          ...sum,
          ...pickDef({
            truncated: fetched.truncated,
            totalDiscovered: fetched.totalDiscovered,
          }),
        };
        const status = fetched.truncated ? "partial" : "success";
        await finish(
          { status, ...sum, errorMessage: null },
          {
            status: rec.status === "error" ? "active" : rec.status,
            lastSyncStatus: status,
            lastSyncCursor: fetched.truncated
              ? rec.lastSyncCursor
              : fetched.nextCursor,
            lastSyncSummary,
            errorMessage: null,
          },
          { trigger, syncMode, status, ...lastSyncSummary },
        );
        return { syncRun: runLog, compileJob };
      } catch (error) {
        const msg = errorMessage(error);
        await finish(
          { ...cnt, status: "failed", errorMessage: msg },
          { status: "error", lastSyncStatus: "failed", errorMessage: msg },
          { status: "failed", error: msg },
        );
        throw error;
      }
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
          syncRun: S.SyncRunLog;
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
    const { syncRun, compileJob } = await this.runSync(sp, rec.kbId, rec.id, {
      syncMode: "incremental",
      trigger: "webhook",
    });
    return { status: 202, body: { accepted: true, syncRun, compileJob } };
  }
  async tickScheduledSyncs(now = new Date()): Promise<number> {
    let triggered = 0;
    const dueByKb = new Map<string, StoredSyncConnection[]>();
    for (const c of await this.d.db.listScheduledSyncConnections()) {
      const due =
        c.syncSchedule &&
        !this.activeConnections.has(c.id) &&
        isScheduleDue(c.syncSchedule, c.lastSyncAt, now);
      if (!due) continue;
      const list = dueByKb.get(c.kbId) ?? dueByKb.set(c.kbId, []).get(c.kbId)!;
      list.push(c);
    }
    for (const [kbId, conns] of dueByKb) {
      const claimed: Array<{
        conn: StoredSyncConnection;
        release: () => Promise<void>;
      }> = [];
      for (const c of conns) {
        const rel = await this.d.jobQueue.acquireNamedLock(
          `okf:lock:sync:${c.id}`,
          300_000,
        );
        if (!rel) continue;
        this.activeConnections.add(c.id);
        triggered += 1;
        claimed.push({ conn: c, release: rel });
      }
      if (!claimed.length) continue;
      const multiRepo = claimed.length > 1;
      void (async () => {
        let anyChanged = false;
        let anyCompileJob = false;
        await Promise.all(
          claimed.map(({ conn: c, release }) => {
            const sp = workspaceSystemPrincipal(
              c.workspaceId,
              "okf-kb/scheduler",
            );
            return this.runSync(sp, c.kbId, c.id, {
              syncMode: c.syncMode,
              trigger: "schedule",
              deferPostSyncReview: multiRepo,
            })
              .then(({ syncRun, compileJob }) => {
                if (
                  syncRun.status === "success" &&
                  syncRun.itemsAdded +
                    syncRun.itemsUpdated +
                    syncRun.itemsDeleted >
                    0
                )
                  anyChanged = true;
                if (compileJob) anyCompileJob = true;
              })
              .catch((e) => {
                this.d.logger.error("scheduled_sync_failed", {
                  connectionId: c.id,
                  kbId: c.kbId,
                  error: errorMessage(e),
                });
              })
              .finally(async () => {
                this.activeConnections.delete(c.id);
                await release();
              });
          }),
        );
        if (multiRepo && anyChanged) {
          const kb = await this.d.db.getKnowledgeBase(kbId);
          if (kb) {
            await this.postSyncScenarioCheck(
              kb,
              "okf-kb/scheduler",
              anyCompileJob,
            ).catch((e) => {
              this.d.logger.warn("scheduled_post_sync_review_failed", {
                kbId,
                error: errorMessage(e),
              });
            });
          }
        }
      })();
    }
    return triggered;
  }
}
