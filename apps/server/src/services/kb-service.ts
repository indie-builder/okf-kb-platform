import { readdir } from "node:fs/promises";
import path from "node:path";
import type { KbSearchPort } from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import type { ServerConfig } from "../config.js";
import { fetchSourceContent } from "../connectors/index.js";
import type {
  AuditLogRecord,
  DatabaseStore,
  KbRunRecord,
} from "../db/types.js";
import type { JobQueue } from "../jobs/queue.js";
import { makeStrongEtag, TieredCache } from "../lib/cache.js";
import { getRequestContext } from "../lib/context.js";
import { createLogger, type Logger, withSpan } from "../lib/logger.js";
import type { MetricsRegistry } from "../lib/metrics.js";
import {
  buildPaginationMeta,
  paginateItems,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import { EmbeddingService } from "../rag/embeddings.js";
import type { SectionIndexer } from "../rag/indexer.js";
import { splitSourceText } from "../rag/splitter.js";
import {
  type AuthService,
  DEFAULT_OWNER_USER_ID,
  type ResolvedKbPermissions,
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
  tooManyRequests,
} from "./errors.js";
import { executeCompileJobInner, finalizeKbBundle } from "./kb/compile-ops.js";
import * as gov from "./kb/governance-ops.js";
import * as ret from "./kb/retrieval-ops.js";
import * as u from "./kb/text-utils.js";
import {
  type AskParams,
  type AuthActor,
  type CheckDuplicatePagesInput,
  type CheckDuplicatePagesResponse,
  type CreateFaqFromFeedbackInput,
  type FactSweepInput,
  type IngestSourceParams,
  PageVersionConflictError,
  ProposalRequiredError,
  type SearchParams,
  toPrincipal,
  type TriggerCompileParams,
} from "./kb/types.js";
import {
  canGrantPermissions,
  canManageRole,
  computeEffectivePermissions,
  isRoleAtMost,
} from "./permissions.js";
import type { StorageManager } from "./storage-manager.js";

export * from "./kb/types.js";
export { normalizePagePath, scoreFaqMatch } from "./kb/text-utils.js";

const INVITATION_TTL_MS = 7 * 86400_000;
const UTF8_ENCODER = new TextEncoder();
const KB_META_TTL_SEC = 10;
const ENABLED_FAQS_TTL_SEC = 300;
const ROLE_TO_KB_PERMISSION: Record<S.RbacRole, S.Permission> = {
  viewer: "kb:read",
  editor: "kb:update",
  admin: "kb:delete",
  owner: "workspace:delete",
};

const mapChunk = (c: {
  id: string;
  sourceId: string;
  kbId: string;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
}) => {
  const heading =
    typeof c.metadata.heading === "string" ? c.metadata.heading : undefined;
  return u.clean({
    id: c.id,
    sourceId: c.sourceId,
    kbId: c.kbId,
    chunkIndex: c.chunkIndex,
    content: c.content,
    heading,
    metadata: c.metadata,
  });
};

const pageOpts = (q: ParsedPaginationQuery, def: string) => ({
  limit: q.pageSize,
  offset: q.offset,
  sortBy: q.sortBy ?? def,
  sortOrder: q.sortOrder,
  q: q.q,
});

function assertRoleCap(target: S.RbacRole, actor: S.RbacRole, phrase: string) {
  if (!isRoleAtMost(target, actor)) {
    throw forbidden(
      `Cannot ${phrase} with role "${target}" exceeding your own role "${actor}".`,
    );
  }
}

export class KbService {
  readonly db: DatabaseStore;
  readonly config: ServerConfig;
  readonly authService: AuthService;
  readonly storageManager: StorageManager;
  readonly indexer: SectionIndexer;
  readonly embeddingService: EmbeddingService;
  readonly claimsService: ClaimsService;
  readonly jobQueue: JobQueue;
  readonly cache: TieredCache;
  readonly metrics?: MetricsRegistry;
  private readonly logger: Logger;
  private readonly pageClaimsCacheKeys = new Map<string, Set<string>>();
  private readonly qaProfileCacheKeys = new Map<string, Set<string>>();
  private onLocalJobQueued?: () => void;

  constructor(deps: {
    db: DatabaseStore;
    config: ServerConfig;
    authService: AuthService;
    storageManager: StorageManager;
    indexer: SectionIndexer;
    embeddingService?: EmbeddingService;
    claimsService: ClaimsService;
    jobQueue: JobQueue;
    cache?: TieredCache;
    logger?: Logger;
    metrics?: MetricsRegistry;
  }) {
    this.db = deps.db;
    this.config = deps.config;
    this.authService = deps.authService;
    this.storageManager = deps.storageManager;
    this.indexer = deps.indexer;
    this.embeddingService =
      deps.embeddingService ?? new EmbeddingService(deps.config);
    this.claimsService = deps.claimsService;
    this.jobQueue = deps.jobQueue;
    this.cache =
      deps.cache ??
      new TieredCache({
        maxEntries: deps.config.cacheMaxEntries,
        defaultTtlSec: deps.config.cacheTtlSec,
      });
    this.logger = deps.logger ?? createLogger(deps.config.logLevel);
    this.metrics = deps.metrics;
    this.indexer.setEmbeddingService(this.embeddingService, this.logger);
  }

  _warn(event: string, data: Record<string, unknown>) {
    this.logger.warn(event, data);
  }

  private async wsPerm(auth: AuthActor, wsId: string, perm: S.Permission) {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      perm,
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    return { resolved, workspace };
  }

  private trackKey(
    store: Map<string, Set<string>>,
    kbId: string,
    key: string,
    max: number,
  ) {
    const keys = store.get(kbId) ?? store.set(kbId, new Set()).get(kbId)!;
    if (keys.size > max) {
      const old = keys.values().next().value;
      if (old) keys.delete(old);
    }
    keys.add(key);
  }

  async _commitWikiBatch(
    kb: S.KnowledgeBase,
    message: string,
    author: { authorName: string; authorEmail?: string },
    fn: (fs: okf.OkfStorageBackend) => Promise<void>,
    syncIndexes = true,
  ) {
    const storage = await this.storageManager.initializeKbStorage(kb.id);
    const { revision } = await storage.runBatch(
      message,
      async (fs) => {
        await fn(fs);
        if (syncIndexes) {
          const labels = okf.resolveIndexLabels(kb.language);
          const conceptType = okf.resolveConceptTypeLabel(kb.language);
          await okf.synchronizeWikiIndexes(fs, {
            rootPath: "/",
            labels,
            conceptType,
          });
        }
      },
      author,
    );
    if (revision?.sha) this.storageManager.setHeadSha(kb.id, revision.sha);
    return { storage, commitSha: revision?.sha ?? null };
  }

  async _reconcileClaimsForSync(
    kbId: string,
    rel: string,
    ops: readonly S.ClaimOperation[],
    md: string,
    actor: string,
    now: string,
  ) {
    try {
      const record = await this.claimsService.reconcilePageClaims(
        kbId,
        rel,
        ops,
        okf.hashConceptBody(md),
        actor,
      );
      const [resByPage, inspected] = await Promise.all([
        this.claimsService.collectSourceResourcesByPage(kbId),
        this.claimsService.inspectPageClaims(kbId, rel),
      ]);
      const ok = record.claims.length > 0 && !inspected.issues.length;
      const ev = ok
        ? {
            by: record.verification?.by ?? actor,
            at: record.verification?.at ?? now,
          }
        : null;
      return {
        record,
        resByPage,
        inspected,
        verByPage: new Map<string, okf.ClaimsVerificationEvent | null>([
          [`/${rel}`, ev],
        ]),
      };
    } catch (err) {
      throw badRequest(
        err instanceof okf.EvidenceResourceError
          ? err.message
          : errorMessage(err),
      );
    }
  }

  private async afterPageWrite(
    kb: S.KnowledgeBase,
    rel: string,
    md: string,
    updatedAt?: string,
  ) {
    await this.indexer.indexPage(kb, rel, md);
    if (updatedAt) {
      await this.db.updateKnowledgeBase(kb.id, { updatedAt });
      await this._invalidateKbMeta(kb.id, kb.workspaceId);
    } else {
      await this._refreshKbPageCount(kb.id, kb.workspaceId);
    }
    await this._invalidatePageClaims(kb.id, rel);
  }

  async getKbVersionTag(kb: S.KnowledgeBase) {
    return `${await this.storageManager.getCachedHeadSha(kb.id)}:${kb.updatedAt}`;
  }

  async computeKbEtag(
    auth: AuthActor,
    kbId: string,
    ...qualifiers: readonly string[]
  ) {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const versionTag = await this.getKbVersionTag(kb);
    return {
      kb,
      versionTag,
      etag: makeStrongEtag(kb.id, versionTag, ...qualifiers),
    };
  }

  async getOrSetJsonBytes(
    endpoint: string,
    kbId: string,
    versionTag: string,
    queryKey: string,
    loader: () => Promise<unknown>,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const key = `json:${endpoint}:${kbId}:${versionTag}:${queryKey}`;
    const cached = await this.cache.get<unknown>(key);
    if (cached instanceof Uint8Array) return cached as Uint8Array<ArrayBuffer>;
    const enc = async () =>
      UTF8_ENCODER.encode(
        JSON.stringify(await loader()),
      ) as Uint8Array<ArrayBuffer>;
    const val = await this.cache.getOrSet(key, enc);
    if (val instanceof Uint8Array) return val as Uint8Array<ArrayBuffer>;
    const fresh = await enc();
    await this.cache.set(key, fresh);
    return fresh;
  }

  private async getCachedKb(kbId: string) {
    const key = `kb:meta:${kbId}`;
    const cached = await this.cache.get<S.KnowledgeBase>(key);
    if (cached !== undefined) return cached;
    const kb = await this.db.getKnowledgeBase(kbId);
    if (kb) await this.cache.set(key, kb, KB_META_TTL_SEC);
    return kb;
  }

  private getCachedWsKbs(wsId: string) {
    return this.cache.getOrSet(
      `ws:kbs:${wsId}`,
      () => this.db.listKnowledgeBases(wsId),
      KB_META_TTL_SEC,
    );
  }

  private getCachedAllKbs() {
    return this.cache.getOrSet(
      "ws:kbs:__all__",
      () => this.db.listKnowledgeBases(),
      KB_META_TTL_SEC,
    );
  }

  private async kbCache<T>(
    kb: S.KnowledgeBase,
    prefix: string,
    fn: () => Promise<T>,
  ) {
    return this.cache.getOrSet(
      `${prefix}:${kb.id}:${await this.getKbVersionTag(kb)}`,
      fn,
    );
  }

  async _invalidateKbMeta(kbId: string, wsId?: string) {
    await this.cache.delete(`kb:meta:${kbId}`);
    await this.cache.delete("ws:kbs:__all__");
    if (wsId) await this.cache.delete(`ws:kbs:${wsId}`);
  }

  async _getEnabledFaqs(kbIds: readonly string[]): Promise<S.KbFaq[]> {
    if (!kbIds.length) return [];
    const load = (id: string) =>
      this.cache.getOrSet(
        `faqs:enabled:${id}`,
        () => this.db.listEnabledKbFaqsForSearch([id]),
        ENABLED_FAQS_TTL_SEC,
      );
    return kbIds.length === 1
      ? load(kbIds[0]!)
      : (await Promise.all(kbIds.map(load))).flat();
  }

  setOnLocalJobQueued(handler: () => void) {
    this.onLocalJobQueued = handler;
  }

  async recordUsageBestEffort(
    workspaceId: string,
    kbId: string | null | undefined,
    kind: S.UsageEventKind,
    inputTokens: number,
    outputTokens: number,
    model?: string | null,
    metadata?: Record<string, unknown>,
  ) {
    const safeIn = Math.max(0, Math.round(inputTokens));
    const safeOut = Math.max(0, Math.round(outputTokens));
    const totalTokens = safeIn + safeOut;
    this.metrics?.recordTokens(kind, totalTokens);
    const ev = {
      id: u.makeId("usg", 16),
      workspaceId,
      kbId: kbId ?? null,
      kind,
      model: model ?? null,
      inputTokens: safeIn,
      outputTokens: safeOut,
      totalTokens,
      metadata,
      createdAt: new Date().toISOString(),
    };
    await this.db.recordUsageEvent(ev).catch(() => undefined);
  }

  async assertWorkspaceTokenQuota(workspaceId: string) {
    const quota = this.config.workspaceMonthlyTokenQuota;
    if (quota <= 0) return;
    const sinceIso = new Date(Date.now() - 30 * 86400_000).toISOString();
    const s = await this.db.getWorkspaceUsageSummary({
      workspaceId,
      sinceIso,
      periodDays: 30,
      monthlyQuotaTokens: quota,
    });
    if (s.quotaExceeded)
      throw tooManyRequests("Workspace monthly token quota exceeded");
  }

  async getWorkspaceUsage(auth: AuthActor, workspaceId: string, days?: number) {
    await this.wsPerm(auth, workspaceId, "kb:read");
    const periodDays = Math.min(365, Math.max(1, Math.trunc(days ?? 30)));
    const sinceIso = new Date(
      Date.now() - periodDays * 86400_000,
    ).toISOString();
    return this.db.getWorkspaceUsageSummary({
      workspaceId,
      sinceIso,
      periodDays,
      monthlyQuotaTokens: this.config.workspaceMonthlyTokenQuota,
    });
  }

  _assertKbPageLimit(kb: S.KnowledgeBase, pageExists: boolean) {
    const pageCount = kb.pageCount ?? 0;
    const maxPages = this.config.kbMaxPages;
    if (maxPages > 0 && !pageExists && pageCount >= maxPages) {
      throw new AppError(
        422,
        "unprocessable_entity",
        "Knowledge base page limit reached",
        { kbId: kb.id, pageCount, maxPages },
      );
    }
  }

  async listFaqs(
    auth: AuthActor,
    kbId: string,
    params: {
      enabledOnly?: boolean;
      q?: string;
      page?: number;
      pageSize?: number;
    } = {},
  ): Promise<S.KbFaqListResponse> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const page = Math.max(1, Math.trunc(params.page ?? 1));
    const pageSize = Math.min(
      100,
      Math.max(1, Math.trunc(params.pageSize ?? 20)),
    );
    const { items, total } = await this.db.listKbFaqs({
      kbId,
      enabledOnly: params.enabledOnly,
      q: params.q,
      page,
      pageSize,
    });
    return {
      items,
      pagination: buildPaginationMeta(total, (page - 1) * pageSize, pageSize),
    };
  }

  async createFaq(auth: AuthActor, kbId: string, input: S.CreateKbFaqInput) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const p = toPrincipal(auth);
    const now = new Date().toISOString();
    const faq = await this.db.createKbFaq({
      id: u.makeId("faq"),
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      question: input.question.trim(),
      similarQuestions: (input.similarQuestions ?? [])
        .map((q) => q.trim())
        .filter(Boolean),
      answer: input.answer.trim(),
      sourcePage: input.sourcePage?.trim() || null,
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      enabled: input.enabled ?? true,
      hitCount: 0,
      createdBy: p.email ?? p.userId ?? p.actorName ?? null,
      createdAt: now,
      updatedAt: now,
    });
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.auditKb(auth, r, "faq.create", "kb_faq", faq.id, {
      kbId: kb.id,
      question: faq.question,
    });
    return { faq };
  }

  async updateFaq(
    auth: AuthActor,
    kbId: string,
    faqId: string,
    input: S.UpdateKbFaqInput,
  ) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const patch = u.clean({
      updatedAt: new Date().toISOString(),
      question: input.question?.trim(),
      similarQuestions: input.similarQuestions
        ?.map((q) => q.trim())
        .filter(Boolean),
      answer: input.answer?.trim(),
      sourcePage:
        input.sourcePage !== undefined
          ? input.sourcePage
            ? input.sourcePage.trim()
            : null
          : undefined,
      tags: input.tags?.map((t) => t.trim()).filter(Boolean),
      enabled: input.enabled,
    });
    const faq = await this.db.updateKbFaq(kbId, faqId, patch);
    if (!faq) throw notFound(`FAQ "${faqId}" not found.`);
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.auditKb(auth, r, "faq.update", "kb_faq", faqId, {
      kbId,
      fields: Object.keys(input),
    });
    return { faq };
  }

  async deleteFaq(auth: AuthActor, kbId: string, faqId: string) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    if (!(await this.db.deleteKbFaq(kbId, faqId)))
      throw notFound(`FAQ "${faqId}" not found.`);
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.auditKb(auth, r, "faq.delete", "kb_faq", faqId, { kbId });
    return { deleted: true as const };
  }

  createFaqFromFeedback(
    auth: AuthActor,
    kbId: string,
    input: CreateFaqFromFeedbackInput,
  ) {
    return gov.createFaqFromFeedbackImpl(this, auth, kbId, input);
  }

  private auditKb(
    auth: AuthActor,
    r: ResolvedKbPermissions,
    action: string,
    type: string,
    id: string,
    meta: Record<string, unknown> = {},
  ) {
    return this._audit(auth, r.kb.workspaceId, action, type, id, meta, r);
  }

  async _audit(
    auth: AuthActor,
    workspaceId: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    metadata: Record<string, unknown> = {},
    resolved?: ResolvedWorkspacePermissions,
  ) {
    const p = toPrincipal(auth);
    const trace = getRequestContext();
    const actorRole =
      resolved?.role ??
      p.scopedRole ??
      (p.systemRole === "platform_admin" ? "owner" : "viewer");
    const finalMeta = resolved?.platformAdminOverride
      ? { ...metadata, platformAdminOverride: true }
      : metadata;
    await this.db.createAuditLog({
      id: u.makeId("aud", 16),
      workspaceId,
      actorKeyId: p.apiKeyId ?? null,
      actorUserId: p.userId ?? null,
      actorEmail: p.email ?? null,
      authType: p.kind,
      actorRole,
      action,
      resourceType,
      resourceId,
      requestId: p.requestId ?? trace?.requestId ?? null,
      traceId: p.traceId ?? trace?.traceId ?? null,
      metadata: finalMeta,
      createdAt: new Date().toISOString(),
    });
  }

  async listAuditLogs(
    auth: AuthActor,
    wsId: string,
    limit = 50,
  ): Promise<AuditLogRecord[]> {
    await this.wsPerm(auth, wsId, "audit:read");
    return this.db.listAuditLogs(wsId, limit);
  }

  async listAuditLogsPaginated(
    auth: AuthActor,
    wsId: string,
    query: ParsedPaginationQuery,
  ) {
    await this.wsPerm(auth, wsId, "audit:read");
    if (!query.q && (!query.sortBy || query.sortBy === "createdAt")) {
      const [total, logs] = await Promise.all([
        this.db.countAuditLogs(wsId),
        this.db.listAuditLogs(
          wsId,
          query.pageSize,
          query.offset,
          query.sortOrder,
        ),
      ]);
      return {
        logs,
        pagination: buildPaginationMeta(total, query.offset, query.pageSize),
      };
    }
    const all = await this.db.listAuditLogs(wsId, 200, 0, query.sortOrder);
    const { items, pagination } = paginateItems(all, query, {
      filterText: (e) =>
        [
          e.action,
          e.resourceType,
          e.resourceId ?? "",
          e.actorRole,
          e.actorEmail ?? "",
          e.authType ?? "",
          e.requestId ?? "",
          e.traceId ?? "",
        ].join(" "),
      sorters: {
        createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt),
        action: (a, b) => a.action.localeCompare(b.action),
        resourceType: (a, b) => a.resourceType.localeCompare(b.resourceType),
      },
      defaultSortBy: "createdAt",
    });
    return { logs: items, pagination };
  }

  async listWorkspaces(auth: AuthActor): Promise<S.Workspace[]> {
    const p = toPrincipal(auth);
    const isAdmin = p.kind === "session" && p.systemRole === "platform_admin";
    if (
      p.kind === "dev_fallback" ||
      p.kind === "system" ||
      p.isGlobalDev ||
      isAdmin
    ) {
      return this.db.listWorkspaces();
    }
    if (p.kind === "session") {
      return p.userId
        ? (await this.db.listUserWorkspaces(p.userId)).map((i) => i.workspace)
        : [];
    }
    const ws = p.scopedWorkspaceId
      ? await this.db.getWorkspace(p.scopedWorkspaceId)
      : null;
    return ws ? [ws] : [];
  }

  async createWorkspace(
    auth: AuthActor,
    input: S.CreateWorkspaceInput,
  ): Promise<S.Workspace> {
    const p = toPrincipal(auth);
    const sessOk =
      p.kind === "session" &&
      (p.systemRole === "platform_admin" ||
        this.config.allowUserWorkspaceCreate);
    if (!(
      p.kind === "dev_fallback" ||
      p.kind === "system" ||
      p.isGlobalDev ||
      sessOk
    )) {
      const msg =
        p.kind === "api_key"
          ? "Workspace-scoped API keys cannot create new workspaces."
          : "Workspace creation is restricted to platform administrators.";
      throw forbidden(msg);
    }
    const slug = input.slug ?? u.slugify(input.name, "workspace");
    if (await this.db.getWorkspaceBySlug(slug))
      throw conflict(`Workspace slug "${slug}" already exists.`);
    const now = new Date().toISOString();
    const ws: S.Workspace = u.clean({
      id: u.makeId("ws"),
      slug,
      name: input.name,
      description: input.description || undefined,
      createdAt: now,
      updatedAt: now,
    });
    const owner: S.WorkspaceMember = {
      id: u.makeId("mem"),
      workspaceId: ws.id,
      userId: p.userId ?? DEFAULT_OWNER_USER_ID,
      email: p.email ?? "owner@okf-kb.local",
      name: p.actorName,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    };
    await this.db.createWorkspaceWithOwner(ws, owner);
    const ownerRes = {
      role: "owner" as const,
      permissions: computeEffectivePermissions("owner", null),
      platformAdminOverride: false,
    };
    await this._audit(
      p,
      ws.id,
      "workspace.create",
      "workspace",
      ws.id,
      { slug, name: input.name },
      ownerRes,
    );
    return ws;
  }

  async updateWorkspace(
    auth: AuthActor,
    wsId: string,
    input: S.UpdateWorkspaceInput,
  ) {
    const r = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "workspace:update",
    );
    const patch = u.clean({
      name: input.name,
      description: input.description,
      updatedAt: new Date().toISOString(),
    });
    const updated = await this.db.updateWorkspace(wsId, patch);
    if (!updated) throw notFound(`Workspace "${wsId}" not found.`);
    await this._audit(
      auth,
      wsId,
      "workspace.update",
      "workspace",
      wsId,
      { fields: Object.keys(input) },
      r,
    );
    return updated;
  }

  async deleteWorkspace(auth: AuthActor, wsId: string) {
    const { resolved, workspace } = await this.wsPerm(
      auth,
      wsId,
      "workspace:delete",
    );
    const kbs = await this.db.listKnowledgeBases(wsId);
    for (const kb of kbs) {
      await this.db.deleteKbSections(kb.id);
      await this.storageManager.removeKbStorage(kb.id);
      await this.cache.delete(`faqs:enabled:${kb.id}`);
      await this._invalidateKbMeta(kb.id, wsId);
    }
    if (!(await this.db.deleteWorkspace(wsId)))
      throw notFound(`Workspace "${wsId}" not found.`);
    await this.cache.delete(`ws:kbs:${wsId}`);
    await this.cache.delete("ws:kbs:__all__");
    const p = toPrincipal(auth);
    this.logger.info("workspace.delete", {
      workspaceId: wsId,
      slug: workspace.slug,
      kbCount: kbs.length,
      actorUserId: p.userId ?? null,
      actorEmail: p.email ?? null,
      actorKeyId: p.apiKeyId ?? null,
      authType: p.kind,
      platformAdminOverride: resolved.platformAdminOverride,
    });
  }

  async transferWorkspaceOwnership(
    auth: AuthActor,
    wsId: string,
    input: S.TransferOwnershipInput,
  ) {
    const { resolved } = await this.wsPerm(auth, wsId, "workspace:transfer");
    const p = toPrincipal(auth);
    let caller = p.userId
      ? await this.db.getWorkspaceMemberByUserId(wsId, p.userId)
      : null;
    if (!caller && p.isGlobalDev)
      caller = await this.db.getWorkspaceMemberByUserId(
        wsId,
        DEFAULT_OWNER_USER_ID,
      );
    if (!caller || caller.role !== "owner") {
      throw forbidden(
        "Only an existing workspace owner member can transfer ownership.",
      );
    }
    const demoteSelfTo = input.demoteSelfTo ?? "admin";
    const members = await this.db.transferWorkspaceOwnership(
      wsId,
      caller.id,
      input.targetMemberId,
      demoteSelfTo,
      new Date().toISOString(),
    );
    const meta = {
      fromMemberId: caller.id,
      targetMemberId: input.targetMemberId,
      demoteSelfTo,
    };
    await this._audit(
      auth,
      wsId,
      "workspace.transfer_ownership",
      "workspace",
      wsId,
      meta,
      resolved,
    );
    return members;
  }

  async getWorkspaceWithMembers(auth: AuthActor, wsId: string) {
    const { workspace } = await this.wsPerm(auth, wsId, "workspace:read");
    return { workspace, members: await this.db.listWorkspaceMembers(wsId) };
  }

  async _invalidatePageClaims(kbId: string, page?: string) {
    const keys = this.pageClaimsCacheKeys.get(kbId);
    if (keys?.size) {
      const pre = page
        ? `page-claims:${kbId}:${page}:`
        : `page-claims:${kbId}:`;
      for (const k of [...keys].filter((x) => x.startsWith(pre))) {
        keys.delete(k);
        await this.cache.delete(k);
      }
      if (!keys.size) this.pageClaimsCacheKeys.delete(kbId);
    }
    await this.invalidateQaProfileCache(kbId);
  }

  _trackQaProfileKey(kbId: string, key: string) {
    this.trackKey(this.qaProfileCacheKeys, kbId, key, 64);
  }

  async invalidateQaProfileCache(kbId: string) {
    const keys = this.qaProfileCacheKeys.get(kbId);
    if (!keys?.size) return;
    for (const k of keys) await this.cache.delete(k);
    this.qaProfileCacheKeys.delete(kbId);
  }

  async _getPageClaims(kbId: string, relative: string, versionHash: string) {
    const updatedAt = await this.db.getPageClaimsUpdatedAt(kbId, relative);
    if (!updatedAt)
      return {
        claims: [] as S.InspectedClaim[],
        issues: [] as S.GroundingIssue[],
      };
    const sd = await this.db.getKbSourcesDigest(kbId);
    const key = `page-claims:${kbId}:${relative}:${versionHash}:${sd}:${updatedAt}`;
    this.trackKey(this.pageClaimsCacheKeys, kbId, key, 512);
    return this.cache.getOrSet(key, () =>
      this.claimsService.inspectPageClaims(kbId, relative),
    );
  }

  getWorkspaceOverview(auth: AuthActor, wsId: string) {
    return gov.getWorkspaceOverviewImpl(this, auth, wsId);
  }

  async listWorkspaceInvitations(auth: AuthActor, wsId: string) {
    await this.wsPerm(auth, wsId, "member:manage");
    return this.db.listWorkspaceInvitations(wsId);
  }

  async createWorkspaceInvitation(
    auth: AuthActor,
    wsId: string,
    input: S.CreateWorkspaceInvitationInput,
  ) {
    const { resolved: r } = await this.wsPerm(auth, wsId, "member:manage");
    assertRoleCap(input.role, r.role, "invite a member");
    const email = input.email.trim().toLowerCase();
    const members = await this.db.listWorkspaceMembers(wsId);
    if (members.some((m) => m.email.trim().toLowerCase() === email)) {
      throw conflict("User is already a member of this workspace.");
    }
    const nowMs = Date.now();
    const { rawToken, tokenHash } = this.authService.createInvitationToken();
    const inv: S.WorkspaceInvitation = {
      id: u.makeId("inv", 16),
      workspaceId: wsId,
      email,
      role: input.role,
      invitedByUserId: toPrincipal(auth).userId ?? null,
      expiresAt: new Date(nowMs + INVITATION_TTL_MS).toISOString(),
      acceptedAt: null,
      revokedAt: null,
      createdAt: new Date(nowMs).toISOString(),
    };
    const invitation = await this.db.createWorkspaceInvitation({
      invitation: inv,
      tokenHash,
    });
    const meta = {
      email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
    };
    await this._audit(
      auth,
      wsId,
      "member.invite_create",
      "workspace_invitation",
      invitation.id,
      meta,
      r,
    );
    return { invitation, inviteUrl: `/invite/${rawToken}` };
  }

  async revokeWorkspaceInvitation(
    auth: AuthActor,
    wsId: string,
    inviteId: string,
  ) {
    const r = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const existing = await this.db.getWorkspaceInvitationById(wsId, inviteId);
    if (!existing) throw notFound(`Invitation "${inviteId}" not found.`);
    assertRoleCap(existing.role, r.role, "revoke invitation");
    if (
      !(await this.db.revokeWorkspaceInvitation(
        wsId,
        inviteId,
        new Date().toISOString(),
      ))
    ) {
      throw conflict("Invitation is already accepted or revoked.");
    }
    await this._audit(
      auth,
      wsId,
      "member.invite_revoke",
      "workspace_invitation",
      inviteId,
      { email: existing.email, role: existing.role },
      r,
    );
  }

  async addWorkspaceMember(
    auth: AuthActor,
    wsId: string,
    input: S.AddWorkspaceMemberInput,
  ) {
    const { resolved: r } = await this.wsPerm(auth, wsId, "member:manage");
    if (!isRoleAtMost(input.role, r.role)) {
      throw forbidden(
        `Cannot assign role "${input.role}" exceeding your own role "${r.role}".`,
      );
    }
    const email = input.email.trim().toLowerCase();
    const cur = await this.db.listWorkspaceMembers(wsId);
    if (
      cur.some(
        (m) =>
          m.email.trim().toLowerCase() === email ||
          (input.userId !== undefined && m.userId === input.userId),
      )
    ) {
      throw conflict("User is already a member of this workspace.");
    }
    const now = new Date().toISOString();
    const member = u.clean({
      id: u.makeId("mem"),
      workspaceId: wsId,
      userId: input.userId ?? u.makeId("user"),
      email,
      name: input.name || undefined,
      role: input.role,
      createdAt: now,
      updatedAt: now,
    });
    const created = await this.db.createWorkspaceMember(member);
    await this._audit(
      auth,
      wsId,
      "member.add",
      "workspace_member",
      created.id,
      { email, role: created.role },
      r,
    );
    return created;
  }

  async updateWorkspaceMemberRole(
    auth: AuthActor,
    wsId: string,
    memberId: string,
    role: S.RbacRole,
  ) {
    const r = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const target = await this.db.getWorkspaceMember(wsId, memberId);
    if (!target) throw notFound(`Member "${memberId}" not found.`);
    if (!canManageRole(r.role, target.role, role)) {
      throw forbidden(
        `Cannot change role from "${target.role}" to "${role}" with your role "${r.role}".`,
      );
    }
    const updated = await this.db.updateWorkspaceMemberRoleSafe(
      wsId,
      memberId,
      role,
      new Date().toISOString(),
    );
    if (!updated) throw notFound(`Member "${memberId}" not found.`);
    const meta = {
      email: updated.email,
      previousRole: target.role,
      role: updated.role,
    };
    await this._audit(
      auth,
      wsId,
      "member.role_update",
      "workspace_member",
      updated.id,
      meta,
      r,
    );
    return updated;
  }

  async removeWorkspaceMember(auth: AuthActor, wsId: string, memberId: string) {
    const { resolved: r } = await this.wsPerm(auth, wsId, "member:manage");
    const target = await this.db.getWorkspaceMember(wsId, memberId);
    if (!target) throw notFound(`Member "${memberId}" not found.`);
    if (!canManageRole(r.role, target.role)) {
      throw forbidden(
        `Cannot remove member with role "${target.role}" exceeding your own role "${r.role}".`,
      );
    }
    if (!(await this.db.deleteWorkspaceMemberSafe(wsId, memberId)))
      throw notFound(`Member "${memberId}" not found.`);
    await this._audit(
      auth,
      wsId,
      "member.remove",
      "workspace_member",
      target.id,
      { email: target.email, role: target.role },
      r,
    );
  }

  async listApiKeys(auth: AuthActor, wsId: string) {
    await this.wsPerm(auth, wsId, "apikey:manage");
    return this.db.listApiKeys(wsId);
  }

  async createApiKey(
    auth: AuthActor,
    wsId: string,
    input: S.CreateApiKeyInput,
  ) {
    const { resolved: r } = await this.wsPerm(auth, wsId, "apikey:manage");
    const p = toPrincipal(auth);
    const targetRole = input.role ?? "editor";
    assertRoleCap(targetRole, r.role, "create API key");
    const scopes = input.scopes ? Array.from(new Set(input.scopes)) : undefined;
    if (
      !canGrantPermissions(
        r.permissions,
        computeEffectivePermissions(targetRole, scopes ?? null),
      )
    ) {
      throw forbidden(
        "Cannot create API key with permissions exceeding your own effective permissions.",
      );
    }
    let allowedKbIds: string[] | undefined;
    if (input.allowedKbIds !== undefined) {
      allowedKbIds = Array.from(new Set(input.allowedKbIds));
      if (p.allowedKbIds != null) {
        const allow = new Set(p.allowedKbIds);
        for (const id of allowedKbIds) {
          if (!allow.has(id))
            throw forbidden(
              `Cannot grant access to knowledge base "${id}" outside your own allowlist.`,
            );
        }
      }
      if (allowedKbIds.length) {
        const wsKbs = new Set(
          (await this.db.listKnowledgeBases(wsId)).map((kb) => kb.id),
        );
        for (const id of allowedKbIds) {
          if (!wsKbs.has(id))
            throw badRequest(
              `Knowledge base "${id}" does not belong to workspace "${wsId}".`,
            );
        }
      }
    } else if (p.allowedKbIds != null) {
      throw forbidden(
        "KB-restricted API key cannot create an unrestricted API key; specify allowedKbIds within your allowlist.",
      );
    }
    if (input.expiresAt !== undefined) {
      const ts = Date.parse(input.expiresAt);
      if (Number.isNaN(ts) || ts <= Date.now())
        throw badRequest("expiresAt must be a valid future ISO-8601 date.");
    }
    const created = await this.authService.createWorkspaceApiKey(
      wsId,
      u.clean({ ...input, role: targetRole, scopes, allowedKbIds }),
      p.userId,
    );
    const k = created.apiKey;
    const meta = u.clean({
      name: k.name,
      role: k.role,
      scopes: k.scopes,
      allowedKbIds: k.allowedKbIds,
      expiresAt: k.expiresAt,
    });
    await this._audit(auth, wsId, "api_key.create", "api_key", k.id, meta, r);
    return created;
  }

  async revokeApiKey(auth: AuthActor, wsId: string, keyId: string) {
    const r = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "apikey:manage",
    );
    const target = (await this.db.listApiKeys(wsId)).find(
      (k) => k.id === keyId,
    );
    if (target) assertRoleCap(target.role, r.role, "revoke API key");
    if (!(await this.db.revokeApiKey(wsId, keyId, new Date().toISOString())))
      throw notFound(`API key "${keyId}" not found.`);
    await this._audit(auth, wsId, "api_key.revoke", "api_key", keyId, {}, r);
  }

  async listKnowledgeBases(
    auth: AuthActor,
    wsId?: string,
  ): Promise<S.KnowledgeBase[]> {
    const p = toPrincipal(auth);
    let kbs: S.KnowledgeBase[];
    const isAdmin = p.kind === "session" && p.systemRole === "platform_admin";
    if (wsId) {
      await this.authService.assertWorkspacePermission(auth, wsId, "kb:read");
      kbs = await this.getCachedWsKbs(wsId);
    } else if (p.kind === "dev_fallback" || p.kind === "system" || isAdmin) {
      kbs = await this.getCachedAllKbs();
    } else if (p.kind === "session") {
      const ms = p.userId ? await this.db.listUserWorkspaces(p.userId) : [];
      kbs = (
        await Promise.all(ms.map((m) => this.getCachedWsKbs(m.workspace.id)))
      ).flat();
    } else if (p.isGlobalDev) {
      const perms = computeEffectivePermissions(
        p.scopedRole ?? "owner",
        p.allowedScopes ?? null,
      );
      if (!perms.has("kb:read"))
        throw forbidden('Action requires permission "kb:read".');
      kbs = await this.getCachedAllKbs();
    } else if (p.scopedWorkspaceId) {
      await this.authService.assertWorkspacePermission(
        p,
        p.scopedWorkspaceId,
        "kb:read",
      );
      kbs = await this.getCachedWsKbs(p.scopedWorkspaceId);
    } else {
      return [];
    }
    if (p.allowedKbIds == null) return kbs;
    const allow = new Set(p.allowedKbIds);
    return kbs.filter((kb) => allow.has(kb.id));
  }

  async createKnowledgeBase(
    auth: AuthActor,
    wsId: string,
    input: S.CreateKnowledgeBaseInput,
  ): Promise<S.KnowledgeBase> {
    const { resolved: r } = await this.wsPerm(auth, wsId, "kb:create");
    const existing = await this.db.listKnowledgeBases(wsId);
    const base = input.slug ?? u.slugify(input.name, "kb");
    let slug = base;
    for (let i = 2; existing.some((kb) => kb.slug === slug); i += 1)
      slug = `${base}-${i}`;
    const id = u.makeId("kb");
    const now = new Date().toISOString();
    const kb: S.KnowledgeBase = u.clean({
      id,
      workspaceId: wsId,
      slug,
      name: input.name,
      description: input.description || undefined,
      mode: input.mode ?? "hybrid",
      language: input.language ?? "en",
      storagePath: this.storageManager.kbRootDir(id),
      gitBranch: "main",
      pageCount: 0,
      qaConfig: input.qaConfig,
      createdAt: now,
      updatedAt: now,
    });
    await this.storageManager.initializeKbStorage(id);
    await this.db.createKnowledgeBase(kb);
    await this._invalidateKbMeta(id, wsId);
    await this._audit(
      auth,
      wsId,
      "kb.create",
      "knowledge_base",
      id,
      { slug, name: kb.name, mode: kb.mode },
      r,
    );
    return kb;
  }

  async requireKbPermission(
    auth: AuthActor,
    kbId: string,
    perm: S.Permission,
  ): Promise<ResolvedKbPermissions> {
    if (perm !== "kb:read")
      return this.authService.assertKbPermission(auth, kbId, perm);
    const kb = await this.getCachedKb(kbId);
    if (!kb) throw notFound(`Knowledge base "${kbId}" not found.`);
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      kb.workspaceId,
      perm,
    );
    const p = toPrincipal(auth);
    if (p.allowedKbIds != null && !p.allowedKbIds.includes(kb.id)) {
      throw forbidden(
        `API key is not authorized for knowledge base "${kbId}".`,
      );
    }
    return { ...resolved, kb };
  }

  async requireKnowledgeBase(
    auth: AuthActor,
    kbId: string,
    minRole: S.RbacRole,
  ) {
    const { kb } = await this.authService.assertKbPermission(
      auth,
      kbId,
      ROLE_TO_KB_PERMISSION[minRole],
    );
    return kb;
  }

  async updateKnowledgeBase(
    auth: AuthActor,
    kbId: string,
    input: S.UpdateKnowledgeBaseInput,
  ) {
    const r = await this.requireKbPermission(auth, kbId, "kb:update");
    const updated = await this.db.updateKnowledgeBase(kbId, {
      ...input,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw notFound(`Knowledge base "${kbId}" not found.`);
    await this._invalidateKbMeta(kbId, r.kb.workspaceId);
    await this.invalidateQaProfileCache(kbId);
    await this.auditKb(auth, r, "kb.update", "knowledge_base", kbId, {
      fields: Object.keys(input),
    });
    return updated;
  }

  getKbQaProfile(auth: AuthActor, kbId: string) {
    return gov.getKbQaProfileImpl(this, auth, kbId);
  }
  resolveChatScopeProfile(auth: AuthActor, kbs: readonly S.KnowledgeBase[]) {
    return gov.resolveChatScopeProfileImpl(this, auth, kbs);
  }

  async deleteKnowledgeBase(auth: AuthActor, kbId: string) {
    const r = await this.requireKbPermission(auth, kbId, "kb:delete");
    await this.db.deleteKbSections(kbId);
    await this.db.deleteKnowledgeBase(kbId);
    await this.storageManager.removeKbStorage(kbId);
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this._invalidateKbMeta(kbId, r.kb.workspaceId);
    await this.invalidateQaProfileCache(kbId);
    await this.auditKb(auth, r, "kb.delete", "knowledge_base", kbId, {
      name: r.kb.name,
    });
  }

  async listPages(auth: AuthActor, kbId: string) {
    return this.listPagesForKb(
      (await this.requireKbPermission(auth, kbId, "kb:read")).kb,
    );
  }

  async listPagesForKb(kb: S.KnowledgeBase): Promise<S.OkfPageSummary[]> {
    return this.kbCache(kb, "pages", async () => {
      const snap = await this.getKbSnapshotBackend(kb);
      const paths = await okf.listWikiConceptPaths(snap, "/");
      return Promise.all(
        paths.map(async (vp) => {
          const { markdown: _m, ...sum } = u.buildOkfPage(
            vp,
            await snap.read(vp),
          );
          return sum;
        }),
      );
    });
  }

  private async loadKbSnapshot(kbId: string) {
    const files = new Map<string, string>();
    const pending: Array<{ vp: string; abs: string }> = [];
    const walk = async (absDir: string, virtDir: string): Promise<void> => {
      const dirents = await readdir(absDir, { withFileTypes: true }).catch(
        () => null,
      );
      if (!dirents) return;
      const subdirs: Array<{ abs: string; virt: string }> = [];
      for (const d of dirents) {
        if (!d.name || d.name.startsWith(".")) continue;
        const abs = path.join(absDir, d.name);
        const virt = virtDir === "/" ? `/${d.name}` : `${virtDir}/${d.name}`;
        if (d.isDirectory()) subdirs.push({ abs, virt });
        else if (d.isFile() && d.name.toLowerCase().endsWith(".md"))
          pending.push({ vp: virt, abs });
      }
      if (subdirs.length)
        await Promise.all(subdirs.map((s) => walk(s.abs, s.virt)));
    };
    await walk(this.storageManager.getKbStorage(kbId).rootDir, "/");
    if (pending.length) {
      const contents = await Promise.all(
        pending.map((i) => Bun.file(i.abs).text()),
      );
      pending.forEach((item, i) => files.set(item.vp, contents[i]!));
    }
    return new u.InMemorySnapshotBackend(files);
  }

  private async getKbSnapshotBackend(kb: S.KnowledgeBase) {
    const key = `snapshot:${kb.id}:${await this.getKbVersionTag(kb)}`;
    const cached = await this.cache.getOrSet(key, () =>
      this.loadKbSnapshot(kb.id),
    );
    if (cached instanceof u.InMemorySnapshotBackend) return cached;
    const fresh = await this.loadKbSnapshot(kb.id);
    await this.cache.set(key, fresh);
    return fresh;
  }

  async _getPageRecord(kb: S.KnowledgeBase, rel: string) {
    return this.cache.getOrSet(
      `page:${kb.id}:${await this.getKbVersionTag(kb)}:${rel}`,
      async () => {
        const st = this.storageManager.getKbStorage(kb.id);
        if (!(await st.exists(rel)))
          throw notFound(
            `Page "${rel}" not found in knowledge base "${kb.id}".`,
          );
        const md = await st.read(rel);
        return {
          page: u.buildOkfPage(rel, md),
          validation: okf.validateOkfFrontmatter(md),
          parsedSections: okf.parseMarkdownSections(md),
        };
      },
    );
  }

  async getPageContent(auth: AuthActor, kbId: string, rawPath: string) {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const rel = u.normalizePagePath(rawPath);
    const [{ page, validation }, allPages] = await Promise.all([
      this._getPageRecord(kb, rel),
      this.listPagesForKb(kb),
    ]);
    const { claims } = await this._getPageClaims(kbId, rel, page.versionHash);
    const lintWarnings = okf.lintOkfPage(rel, page.markdown, {
      existingPages: new Set(allPages.map((p) => p.path)),
    });
    return { page, claims, validation, lintWarnings };
  }

  async upsertPageContent(
    auth: AuthActor,
    kbId: string,
    input: {
      path: string;
      markdown: string;
      commitMessage?: string;
      authorName?: string;
      authorEmail?: string;
      expectedVersionHash?: string;
      ifMatch?: string;
      force?: boolean;
    },
  ) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const rel = u.normalizePagePath(input.path);
    const st = await this.storageManager.initializeKbStorage(kbId);
    const exists = await st.exists(rel);
    this._assertKbPageLimit(kb, exists);
    const existingMd = exists ? await st.read(rel) : null;
    if (
      kb.protectStablePages === true &&
      existingMd !== null &&
      toPrincipal(auth).kind === "api_key" &&
      !input.force
    ) {
      const ep = u.buildOkfPage(rel, existingMd);
      if (ep.status === "stable" || ep.verified.length > 0)
        throw new ProposalRequiredError(kbId, rel);
    }
    if (
      input.ifMatch !== undefined ||
      input.expectedVersionHash !== undefined
    ) {
      const curHash = existingMd !== null ? u.sha256Hex(existingMd) : null;
      if (input.ifMatch !== undefined) {
        const etag = exists
          ? makeStrongEtag(kb.id, await this.getKbVersionTag(kb), "page", rel)
          : null;
        if (!u.matchesIfMatchHeader(input.ifMatch, etag, curHash, exists)) {
          throw new PageVersionConflictError(
            412,
            `Precondition failed: page "${rel}" has been modified.`,
            curHash,
          );
        }
      }
      if (
        input.expectedVersionHash !== undefined &&
        curHash !== input.expectedVersionHash
      ) {
        throw new PageVersionConflictError(
          409,
          `Version conflict: page "${rel}" has been modified.`,
          curHash,
        );
      }
    }
    const rep = okf.repairOkfFrontmatter(
      input.markdown,
      rel,
      okf.resolveConceptTypeLabel(kb.language),
    );
    const author = u.clean({
      authorName: input.authorName ?? auth.actorName,
      authorEmail: input.authorEmail,
    });
    await this._commitWikiBatch(
      kb,
      input.commitMessage ?? `Update ${rel}`,
      author,
      (fs) => fs.write(rel, rep.content),
    );
    const storedMd = await st.read(rel);
    await this.afterPageWrite(kb, rel, storedMd);
    await this.auditKb(auth, r, "page.upsert", "okf_page", `${kbId}:${rel}`, {
      kbId,
      path: rel,
      repaired: rep.changed,
    });
    return {
      page: u.buildOkfPage(rel, storedMd),
      validation: okf.validateOkfFrontmatter(rep.content),
      repaired: rep.changed,
    };
  }

  async verifyPage(
    auth: AuthActor,
    kbId: string,
    input: { path: string; note?: string },
  ) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const rel = u.normalizePagePath(input.path);
    const st = await this.storageManager.initializeKbStorage(kbId);
    if (!(await st.exists(rel))) throw notFound(`Page "${rel}" not found.`);
    const now = new Date().toISOString();
    const actor = u.resolveHumanVerifierActor(auth.actorName);
    const note = input.note?.trim() || undefined;
    const verified: S.OkfActorEvent = u.clean({ by: actor, at: now, note });
    const rawMd = await st.read(rel);
    const prevVer = u
      .extractActorEvents(okf.parseFrontmatterFields(rawMd)?.verified)
      .filter((e) => e.by !== actor)
      .map((e) => u.clean({ by: e.by, at: e.at, note: e.note }));
    const nextVer: Record<string, unknown>[] = [
      ...prevVer,
      u.clean({ by: verified.by, at: verified.at, note: verified.note }),
    ];
    const updatedMd = okf.repairOkfFrontmatter(
      okf.setOkfVerified(rawMd, nextVer),
      rel,
      okf.resolveConceptTypeLabel(kb.language),
    ).content;
    const msg = note ? `Verify ${rel}: ${note}` : `Verify ${rel}`;
    await this._commitWikiBatch(
      kb,
      msg,
      { authorName: auth.actorName },
      async (fs) => {
        await fs.write(rel, updatedMd);
        await u.appendKbLogEntry(fs, {
          at: now,
          action: "verify",
          summary: `Verified \`${rel}\` by \`${actor}\`${note ? ` — ${note}` : ""}`,
        });
      },
    );
    const storedMd = await st.read(rel);
    await this.afterPageWrite(kb, rel, storedMd, now);
    await this.auditKb(
      auth,
      r,
      "page.verify",
      "okf_page",
      `${kbId}:${rel}`,
      u.clean({ kbId, path: rel, by: actor, note }),
    );
    return {
      page: u.buildOkfPage(rel, storedMd),
      validation: okf.validateOkfFrontmatter(updatedMd),
      verified,
    };
  }

  async applyPageClaims(
    auth: AuthActor,
    kbId: string,
    input: { path: string; operations: S.ClaimOperation[] },
  ) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const rel = u.normalizePagePath(input.path);
    const st = await this.storageManager.initializeKbStorage(kbId);
    if (!(await st.exists(rel))) throw notFound(`Page "${rel}" not found.`);
    const now = new Date().toISOString();
    const actor = `okf-kb/human/${auth.actorName}`;
    const { record, resByPage, inspected, verByPage } =
      await this._reconcileClaimsForSync(
        kbId,
        rel,
        input.operations,
        await st.read(rel),
        actor,
        now,
      );
    const opCount = input.operations.length;
    await this._commitWikiBatch(
      kb,
      `Update claims for ${rel} (${opCount} op(s))`,
      { authorName: auth.actorName },
      async (fs) => {
        await okf.synchronizeClaimSources(fs, resByPage, "/");
        await okf.synchronizeClaimsVerification(
          okf.createStorageVerificationPageStore(fs, "/"),
          verByPage,
        );
        const summary = `Updated claims for \`${rel}\` (${opCount} operation(s), ${record.claims.length} total claim(s), ${inspected.issues.length} issue(s))`;
        await u.appendKbLogEntry(fs, { at: now, action: "claims", summary });
      },
    );
    const storedMd = await st.read(rel);
    await this.afterPageWrite(kb, rel, storedMd, now);
    const meta = {
      kbId,
      path: rel,
      operationsCount: opCount,
      claimsCount: record.claims.length,
      issueCount: inspected.issues.length,
    };
    await this.auditKb(
      auth,
      r,
      "page.claims_update",
      "okf_page",
      `${kbId}:${rel}`,
      meta,
    );
    return {
      page: u.buildOkfPage(rel, storedMd),
      claims: inspected.claims,
      issues: inspected.issues,
      record,
    };
  }

  async deletePageContent(auth: AuthActor, kbId: string, rawPath: string) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const rel = u.normalizePagePath(rawPath);
    if (!(await this.storageManager.getKbStorage(kbId).exists(rel)))
      throw notFound(`Page "${rel}" not found.`);
    await this._commitWikiBatch(
      kb,
      `Delete ${rel}`,
      { authorName: auth.actorName },
      (fs) => fs.delete(rel),
    );
    await this.indexer.deletePage(kbId, rel);
    await this.db.deletePageClaims(kbId, rel);
    await this._refreshKbPageCount(kbId, kb.workspaceId);
    await this._invalidatePageClaims(kbId, rel);
    await this.auditKb(auth, r, "page.delete", "okf_page", `${kbId}:${rel}`, {
      kbId,
      path: rel,
    });
  }

  async movePage(
    auth: AuthActor,
    kbId: string,
    input: S.MoveOkfPageInput,
  ): Promise<S.MoveOkfPageResponse> {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const fromPath = u.normalizeMovablePagePath(input.fromPath);
    const toPath = u.normalizeMovablePagePath(input.toPath);
    if (fromPath === toPath)
      throw badRequest("fromPath and toPath must be different.");
    const st = await this.storageManager.initializeKbStorage(kbId);
    if (!(await st.exists(fromPath)))
      throw notFound(`Page "${fromPath}" not found.`);
    if (await st.exists(toPath))
      throw conflict(`Target page "${toPath}" already exists.`);
    const rewriteLinks = input.rewriteLinks !== false;
    const dirChanged =
      path.posix.dirname(`/${fromPath}`) !== path.posix.dirname(`/${toPath}`);
    const movedMd = u.rewriteMovedPageLinks(
      await st.read(fromPath),
      fromPath,
      toPath,
      dirChanged,
      rewriteLinks,
    );
    const rewritten: Array<{ path: string; content: string }> = [];
    if (rewriteLinks) {
      for (const fp of await okf.listWikiConceptPaths(st, "/")) {
        const rel = fp.replace(/^\/+/u, "");
        if (rel === fromPath) continue;
        const rw = u.rewriteReferencingPageLinks(
          await st.read(rel),
          rel,
          fromPath,
          toPath,
        );
        if (rw.changed) rewritten.push({ path: rel, content: rw.content });
      }
      rewritten.sort((a, b) => a.path.localeCompare(b.path));
    }
    const msg = input.commitMessage ?? `Move ${fromPath} to ${toPath}`;
    const { commitSha } = await this._commitWikiBatch(
      kb,
      msg,
      { authorName: auth.actorName },
      async (fs) => {
        await fs.write(toPath, movedMd);
        await fs.delete(fromPath);
        for (const e of rewritten) await fs.write(e.path, e.content);
      },
    );
    const storedMoved = await st.read(toPath);
    const curClaims = await this.db.getPageClaims(kbId, fromPath);
    if (curClaims) {
      await this.db.upsertPageClaims(kbId, toPath, {
        ...curClaims,
        pageVersion: okf.hashConceptBody(storedMoved),
      });
      await this.db.deletePageClaims(kbId, fromPath);
    }
    await this.indexer.deletePage(kbId, fromPath);
    await this.indexer.indexPage(kb, toPath, storedMoved);
    for (const e of rewritten)
      await this.indexer.indexPage(kb, e.path, await st.read(e.path));
    await this.db.updateKnowledgeBase(kbId, {
      updatedAt: u.nextUpdatedAt(kb.updatedAt),
    });
    await this._invalidateKbMeta(kbId, kb.workspaceId);
    await this._invalidatePageClaims(kbId);
    const rewrittenPages = rewritten.map((e) => e.path);
    const meta = {
      kbId,
      fromPath,
      toPath,
      rewriteLinks,
      rewrittenPages,
      commitSha,
    };
    await this.auditKb(
      auth,
      r,
      "page.move",
      "okf_page",
      `${kbId}:${toPath}`,
      meta,
    );
    return { kbId, fromPath, toPath, rewrittenPages, commitSha };
  }

  async getPageHistory(
    auth: AuthActor,
    kbId: string,
    rawPath?: string,
    limit = 50,
  ) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.storageManager
      .getKbStorage(kbId)
      .log(rawPath ? u.normalizePagePath(rawPath) : undefined, limit);
  }

  async getPageDiff(
    auth: AuthActor,
    kbId: string,
    rawPath: string,
    fromSha: string,
    toSha = "HEAD",
  ) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    try {
      return await this.storageManager
        .getKbStorage(kbId)
        .diff(u.normalizePagePath(rawPath), fromSha, toSha);
    } catch (err) {
      throw badRequest(errorMessage(err));
    }
  }

  async rollbackPage(
    auth: AuthActor,
    kbId: string,
    input: {
      path: string;
      revisionSha: string;
      message?: string;
      authorName?: string;
      authorEmail?: string;
    },
  ) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const rel = u.normalizePagePath(input.path);
    const st = this.storageManager.getKbStorage(kbId);
    let sha: string;
    try {
      const opts = {
        message: input.message,
        authorName: input.authorName ?? auth.actorName,
        authorEmail: input.authorEmail,
      };
      sha = (await st.rollback(rel, input.revisionSha, opts)).sha;
    } catch (err) {
      throw badRequest(errorMessage(err));
    }
    this.storageManager.setHeadSha(kbId, sha);
    const md = await st.read(rel);
    await this.afterPageWrite(kb, rel, md, new Date().toISOString());
    await this.auditKb(auth, r, "page.rollback", "okf_page", `${kbId}:${rel}`, {
      kbId,
      path: rel,
      revisionSha: input.revisionSha,
    });
    return u.buildOkfPage(rel, md);
  }

  async getGraphForKb(kb: S.KnowledgeBase): Promise<okf.WikiGraph> {
    return this.kbCache(kb, "graph", async () =>
      okf.buildGraphFromStorage(await this.getKbSnapshotBackend(kb), {
        rootName: kb.name,
        rootPath: "/",
      }),
    );
  }

  async getGraph(auth: AuthActor, kbId: string) {
    return this.getGraphForKb(
      (await this.requireKbPermission(auth, kbId, "kb:read")).kb,
    );
  }

  async lintKnowledgeBaseForKb(kb: S.KnowledgeBase) {
    return this.kbCache(kb, "lint", async () =>
      okf.lintOkfBundle(await this.getKbSnapshotBackend(kb), { rootPath: "/" }),
    );
  }

  async lintKnowledgeBase(auth: AuthActor, kbId: string) {
    return this.lintKnowledgeBaseForKb(
      (await this.requireKbPermission(auth, kbId, "kb:read")).kb,
    );
  }

  private async getCachedDuplicateIndexForKb(
    kb: S.KnowledgeBase,
  ): Promise<okf.PreparedDuplicateEntry[]> {
    const key = `dup-index:${kb.id}:${await this.getKbVersionTag(kb)}`;
    const build = async () =>
      (await this.getGraphForKb(kb)).nodes
        .filter((n) => n.id !== "index" && !n.id.endsWith("/index"))
        .map((n) =>
          okf.prepareDuplicateEntry({
            path: `${n.id}.md`,
            title: n.title,
            description: n.description,
            tags: n.tags,
            body: n.body,
          }),
        );
    const cached = await this.cache.getOrSet(key, build);
    if (u.isPreparedDuplicateEntryList(cached)) return cached;
    const fresh = await build();
    await this.cache.set(key, fresh);
    return fresh;
  }

  async checkDuplicatePages(
    auth: AuthActor,
    kbId: string,
    input: CheckDuplicatePagesInput,
  ): Promise<CheckDuplicatePagesResponse> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const target = u.clean({
      path: input.path ? u.normalizePagePath(input.path) : undefined,
      title: input.title,
      markdown: input.markdown,
    });
    const opts = u.clean({ threshold: input.threshold, limit: input.limit });
    const candidates = okf.detectDuplicatePagesPrepared(
      target,
      await this.getCachedDuplicateIndexForKb(kb),
      opts,
    );
    return { kbId, hasDuplicates: candidates.length > 0, candidates };
  }

  runFactSweep(auth: AuthActor, kbId: string, input: FactSweepInput) {
    return gov.runFactSweepImpl(this, auth, kbId, input);
  }

  async exportOkfBundle(auth: AuthActor, kbId: string) {
    return this.exportOkfBundleForKb(
      (await this.requireKbPermission(auth, kbId, "kb:read")).kb,
    );
  }

  async exportOkfBundleForKb(kb: S.KnowledgeBase) {
    return this.kbCache(kb, "export", async () => {
      let files = (await this.getKbSnapshotBackend(kb)).getMarkdownFiles();
      if (!files.length) {
        await this.storageManager.initializeKbStorage(kb.id);
        files = (await this.loadKbSnapshot(kb.id)).getMarkdownFiles();
      }
      return { okfVersion: okf.OKF_VERSION, kbId: kb.id, files };
    });
  }

  async importOkfBundle(
    auth: AuthActor,
    kbId: string,
    input: S.ImportOkfBundleInput,
  ): Promise<S.ImportOkfBundleResponse> {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const mode = input.mode ?? "merge";
    const incoming = new Map(
      input.files.map((f) => [u.normalizeImportFilePath(f.path), f.content]),
    );
    const st = await this.storageManager.initializeKbStorage(kbId);
    const existingConcepts = (await okf.listWikiConceptPaths(st, "/")).map(
      (p) => p.replace(/^\/+/u, ""),
    );
    const incomingConcepts = [...incoming.keys()].filter(
      (p) =>
        !u.RESERVED_WIKI_FILENAMES.has(path.posix.basename(p).toLowerCase()),
    );
    const projected =
      mode === "replace"
        ? incomingConcepts.length
        : new Set([...existingConcepts, ...incomingConcepts]).size;
    if (this.config.kbMaxPages > 0 && projected > this.config.kbMaxPages) {
      throw new AppError(
        422,
        "unprocessable_entity",
        "Knowledge base page limit reached",
        { kbId: kb.id, pageCount: projected, maxPages: this.config.kbMaxPages },
      );
    }
    const removed =
      mode === "replace"
        ? existingConcepts.filter((p) => !incoming.has(p))
        : [];
    const msg =
      input.commitMessage ?? `Import OKF bundle (${input.files.length} files)`;
    const { commitSha } = await this._commitWikiBatch(
      kb,
      msg,
      { authorName: auth.actorName },
      async (fs) => {
        for (const p of removed) await fs.delete(p);
        for (const [p, c] of incoming) await fs.write(p, c);
      },
    );
    if (removed.length)
      await Promise.all(removed.map((p) => this.db.deletePageClaims(kbId, p)));
    const { pageCount, sectionCount } = await this.indexer.reindexKnowledgeBase(
      kb,
      st,
    );
    await this.db.updateKnowledgeBase(kbId, {
      pageCount,
      updatedAt: u.nextUpdatedAt(kb.updatedAt),
    });
    await this._invalidateKbMeta(kbId, kb.workspaceId);
    await this._invalidatePageClaims(kbId);
    const res: S.ImportOkfBundleResponse = {
      kbId,
      mode,
      importedFiles: incoming.size,
      removedFiles: removed.length,
      pageCount,
      sectionCount,
      commitSha,
    };
    await this.auditKb(auth, r, "kb.import_okf", "knowledge_base", kbId, {
      ...res,
    });
    return res;
  }

  async getClaims(auth: AuthActor, kbId: string) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.claimsService.inspectKbClaims(kbId);
  }
  createProposal(
    auth: AuthActor,
    kbId: string,
    input: S.CreateProposalInput & { blockOnDlp?: boolean },
  ) {
    return gov.createProposalImpl(this, auth, kbId, input);
  }
  listProposals(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery & { status?: string },
  ) {
    return gov.listProposalsImpl(this, auth, kbId, query);
  }
  async getProposal(auth: AuthActor, kbId: string, proposalId: string) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const rec = await this.db.getKbProposal(kbId, proposalId);
    if (!rec) throw notFound(`Proposal "${proposalId}" not found.`);
    return { proposal: rec.proposal };
  }
  approveProposal(
    auth: AuthActor,
    kbId: string,
    proposalId: string,
    input: S.ReviewProposalInput = {},
  ) {
    return gov.approveProposalImpl(this, auth, kbId, proposalId, input);
  }
  rejectProposal(
    auth: AuthActor,
    kbId: string,
    proposalId: string,
    input: S.ReviewProposalInput = {},
  ) {
    return gov.rejectProposalImpl(this, auth, kbId, proposalId, input);
  }
  checkDiffDrift(auth: AuthActor, kbId: string, input: S.CheckDiffRequest) {
    return gov.checkDiffDriftImpl(this, auth, kbId, input);
  }

  async listSources(auth: AuthActor, kbId: string) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.db.listDataSources(kbId);
  }

  async listSourcesPaginated(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery,
  ) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const { items, total } = await this.db.listDataSourcesPaginated(
      kbId,
      pageOpts(query, "createdAt"),
    );
    return {
      sources: items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async listSourceChunks(auth: AuthActor, kbId: string, sourceId: string) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const source = await this.db.getDataSource(kbId, sourceId);
    if (!source) throw notFound(`Data source "${sourceId}" not found.`);
    return {
      source,
      chunks: (await this.db.listSourceChunks(kbId, sourceId)).map(mapChunk),
    };
  }

  async listSourceChunksPaginated(
    auth: AuthActor,
    kbId: string,
    sourceId: string,
    query: ParsedPaginationQuery,
  ) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const source = await this.db.getDataSource(kbId, sourceId);
    if (!source) throw notFound(`Data source "${sourceId}" not found.`);
    const { items, total } = await this.db.listSourceChunksPaginated(
      kbId,
      sourceId,
      pageOpts(query, "chunkIndex"),
    );
    return {
      source,
      chunks: items.map(mapChunk),
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  private fetchBase(kbId: string, sourceId: string, auth: AuthActor) {
    const c = this.config;
    return {
      kbId,
      sourceId,
      dataDir: c.dataDir,
      docreaderUrl: c.docreaderUrl,
      docreaderAuthToken: c.docreaderAuthToken,
      docreaderTimeoutMs: c.docreaderTimeoutMs,
      requestId: auth.requestId,
    };
  }

  private async persistSourceChunks(
    kbId: string,
    sourceId: string,
    sourceName: string,
    fetched: Awaited<ReturnType<typeof fetchSourceContent>>,
    rawObjectKey?: string,
  ) {
    const chunks = await splitSourceText(fetched.markdown, {
      sourceId,
      name: sourceName,
      mimeType: fetched.mimeType,
    });
    const repoRoot =
      typeof fetched.metadata.repoRoot === "string"
        ? fetched.metadata.repoRoot
        : undefined;
    await this.storageManager.saveSourceDocument(
      kbId,
      u.clean({
        sourceId,
        markdown: fetched.markdown,
        pages: fetched.pages,
        contentHash: fetched.contentHash,
        uri: fetched.uri,
        repoRoot,
        rawObjectKey,
      }),
    );
    const records = chunks.map((c) => ({
      id: `${sourceId}_chunk_${c.chunkIndex}`,
      sourceId,
      kbId,
      chunkIndex: c.chunkIndex,
      content: c.content,
      metadata: c.metadata,
    }));
    await this.db.replaceSourceChunks(kbId, sourceId, records);
    await this.indexer.syncSourceChunkEmbeddings(
      kbId,
      sourceId,
      sourceName,
      records,
    );
    return chunks.length;
  }

  async ingestSource(
    auth: AuthActor,
    kbId: string,
    input: IngestSourceParams,
  ): Promise<S.DataSource> {
    const r = await this.requireKbPermission(auth, kbId, "source:write");
    const sourceId = u.makeId("src");
    const now = new Date().toISOString();
    const config = u.clean({
      ...(input.config ?? {}),
      filename: input.filename,
    });
    const rawSha256 = u.computeUploadRawHash(input);
    let deduplicatedFrom: string | undefined;
    let fetched: Awaited<ReturnType<typeof fetchSourceContent>> | null = null;
    if (input.type === "upload" && rawSha256) {
      const direct = await this.db.findDataSourceByContentHash(kbId, rawSha256);
      const match =
        direct ??
        (await this.db.listDataSources(kbId)).find(
          (c) => c.status === "ready" && c.metadata.rawSha256 === rawSha256,
        ) ??
        null;
      const doc = match
        ? await this.storageManager.readSourceDocument(kbId, match.id)
        : null;
      if (match && doc) {
        deduplicatedFrom = match.id;
        const mimeType =
          typeof match.metadata.mimeType === "string"
            ? match.metadata.mimeType
            : (input.mimeType ?? "text/markdown");
        fetched = {
          markdown: doc.markdown,
          pages: doc.pages,
          contentHash: doc.contentHash,
          uri: input.uri ?? `doc://${sourceId}`,
          mimeType,
          metadata: {
            ...match.metadata,
            deduplicatedFrom: match.id,
            rawSha256,
          },
        };
      }
    }
    if (!fetched) {
      const span = { kbId, sourceId, sourceType: input.type, name: input.name };
      fetched = await withSpan(this.logger, "docreader.parse", span, () =>
        fetchSourceContent({
          ...input,
          ...this.fetchBase(kbId, sourceId, auth),
          config,
        }),
      );
      if (rawSha256) fetched.metadata = { ...fetched.metadata, rawSha256 };
    }
    const rawPayload =
      input.rawBytes ??
      (input.contentBase64
        ? new Uint8Array(Buffer.from(input.contentBase64, "base64"))
        : input.content);
    const rawMime =
      input.mimeType ??
      (typeof rawPayload === "string" ? "text/markdown" : undefined);
    const rawObjectKey =
      rawPayload !== undefined
        ? await this.storageManager.saveRawSourceArtifact(
            kbId,
            sourceId,
            input.filename ?? `${input.name}.md`,
            rawPayload,
            rawMime,
          )
        : undefined;
    const metadata = u.clean({
      ...fetched.metadata,
      mimeType: fetched.mimeType,
      chunkCount: 0,
      objectStoreBackend: this.storageManager.objectStore.backend,
      rawObjectKey,
      deduplicatedFrom,
    });
    const source: S.DataSource = u.clean({
      id: sourceId,
      kbId,
      type: input.type,
      name: input.name,
      uri: fetched.uri || undefined,
      status: "ready" as const,
      config,
      contentHash: fetched.contentHash,
      metadata,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await this.db.upsertDataSource(source);
    source.metadata.chunkCount = await this.persistSourceChunks(
      kbId,
      sourceId,
      source.name,
      fetched,
      rawObjectKey,
    );
    await this.db.upsertDataSource(source);
    await this._invalidatePageClaims(kbId);
    await this.auditKb(auth, r, "source.create", "data_source", source.id, {
      kbId,
      type: source.type,
      name: source.name,
    });
    return source;
  }

  async syncSource(auth: AuthActor, kbId: string, sourceId: string) {
    const r = await this.requireKbPermission(auth, kbId, "source:write");
    const { kb } = r;
    const existing = await this.db.getDataSource(kbId, sourceId);
    if (!existing) throw notFound(`Data source "${sourceId}" not found.`);
    const now = new Date().toISOString();
    let updated: S.DataSource;
    if (existing.type !== "upload") {
      try {
        const fetched = await fetchSourceContent({
          type: existing.type,
          name: existing.name,
          uri: existing.uri,
          config: existing.config,
          ...this.fetchBase(kbId, sourceId, auth),
        });
        const chunkCount = await this.persistSourceChunks(
          kbId,
          sourceId,
          existing.name,
          fetched,
        );
        updated = {
          ...existing,
          ...(fetched.uri ? { uri: fetched.uri } : {}),
          status: "ready",
          contentHash: fetched.contentHash,
          metadata: {
            ...existing.metadata,
            ...fetched.metadata,
            mimeType: fetched.mimeType,
            chunkCount,
          },
          lastSyncedAt: now,
          error: undefined,
          updatedAt: now,
        };
        await this.db.upsertDataSource(updated);
      } catch (err) {
        await this.db.upsertDataSource({
          ...existing,
          status: "error",
          error: errorMessage(err),
          updatedAt: now,
        });
        throw err;
      }
    } else {
      updated = { ...existing, lastSyncedAt: now, updatedAt: now };
      await this.db.upsertDataSource(updated);
    }
    const { issues } = await this.claimsService.inspectKbClaims(kbId);
    await this._invalidatePageClaims(kbId);
    const summary = `Synced source \`${existing.name}\` (\`${sourceId}\`, drift issues: ${issues.length})`;
    await this._commitWikiBatch(
      kb,
      `Log source sync for ${existing.name}`,
      { authorName: auth.actorName },
      (fs) => u.appendKbLogEntry(fs, { at: now, action: "sync", summary }),
      false,
    );
    await this.auditKb(auth, r, "source.sync", "data_source", sourceId, {
      kbId,
      driftIssueCount: issues.length,
    });
    return { source: updated, driftIssues: issues };
  }

  async deleteSource(auth: AuthActor, kbId: string, sourceId: string) {
    const r = await this.requireKbPermission(auth, kbId, "source:write");
    if (!(await this.db.deleteDataSource(kbId, sourceId)))
      throw notFound(`Data source "${sourceId}" not found.`);
    await this.indexer.deleteSourceChunkEmbeddings(kbId, sourceId);
    await this.storageManager.deleteSourceDocument(kbId, sourceId);
    await this._invalidatePageClaims(kbId);
    await this.auditKb(auth, r, "source.delete", "data_source", sourceId, {
      kbId,
    });
  }

  async reindexKnowledgeBase(auth: AuthActor, kbId: string) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const st = await this.storageManager.initializeKbStorage(kb.id);
    const [{ pageCount, sectionCount }, { sourceChunkCount }] =
      await Promise.all([
        this.indexer.reindexKnowledgeBase(kb, st),
        this.indexer.reindexSourceChunkEmbeddings(kb.id),
      ]);
    const hybridEnabled = this.embeddingService.isEnabled();
    const rerankEnabled = this.embeddingService.isRerankEnabled();
    const embeddingModel = hybridEnabled
      ? this.embeddingService.getModelId()
      : undefined;
    const embeddingCount = embeddingModel
      ? await this.db.countKbEmbeddings(kb.id, embeddingModel)
      : 0;
    const headSha = await st.getHeadSha();
    if (headSha) this.storageManager.setHeadSha(kb.id, headSha);
    await this.db.updateKnowledgeBase(kb.id, {
      pageCount,
      updatedAt: u.nextUpdatedAt(kb.updatedAt),
    });
    await this._invalidateKbMeta(kb.id, kb.workspaceId);
    await this._invalidatePageClaims(kb.id);
    const summary = u.clean({
      pageCount,
      sectionCount,
      sourceChunkCount,
      embeddingCount,
      hybridEnabled,
      rerankEnabled,
      embeddingModel,
    });
    await this.auditKb(auth, r, "kb.reindex", "knowledge_base", kb.id, summary);
    return { kbId: kb.id, ...summary };
  }

  async triggerCompile(
    auth: AuthActor,
    kbId: string,
    params: TriggerCompileParams = {},
  ): Promise<S.CompileJob> {
    const r = await this.requireKbPermission(auth, kbId, "compile:run");
    const { kb } = r;
    await this.assertWorkspaceTokenQuota(kb.workspaceId);
    if (params.resumeJobId) {
      const prior = await this.db.getCompileJob(params.resumeJobId);
      if (!prior)
        throw notFound(`Compile job "${params.resumeJobId}" not found.`);
      if (prior.kbId !== kb.id)
        throw badRequest(
          `Compile job "${params.resumeJobId}" does not belong to knowledge base "${kb.id}".`,
        );
    }
    const now = new Date().toISOString();
    const job: S.CompileJob = {
      id: u.makeId("job"),
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      type: params.type ?? "compile",
      status: "pending",
      progress: 0,
      currentStep: "queued",
      message: "Compile job queued",
      createdAt: now,
      updatedAt: now,
    };
    await this.db.upsertCompileJob(job);
    await this.db.saveCompileJobOptions(job.id, { ...params });
    this.metrics?.recordJobQueued();
    await this.auditKb(auth, r, "compile.trigger", "compile_job", job.id, {
      kbId: kb.id,
      mode: params.mode ?? "full",
    });
    await this.jobQueue.publishEvent({
      jobId: job.id,
      kbId: kb.id,
      status: job.status,
      progress: job.progress,
      message: job.message,
    });
    await this.jobQueue.notifyWorkerWakeup(job.id);
    if (this.config.serverRole !== "api") {
      if (this.onLocalJobQueued) this.onLocalJobQueued();
      else
        this.jobQueue.enqueue(kb.id, job.id, () =>
          this.executeCompileJob(job, kb, params),
        );
    }
    return job;
  }

  async claimNextPendingJob(): Promise<{
    job: S.CompileJob;
    options: TriggerCompileParams;
  } | null> {
    const job = await this.db.claimNextPendingCompileJob();
    return job
      ? { job, options: await this.db.getCompileJobOptions(job.id) }
      : null;
  }

  async runClaimedCompileJob(job: S.CompileJob, params: TriggerCompileParams) {
    const kb = await this.db.getKnowledgeBase(job.kbId);
    if (kb) return this.executeCompileJob(job, kb, params);
    const now = new Date().toISOString();
    const err = `Knowledge base "${job.kbId}" not found.`;
    await this.db.upsertCompileJob({
      ...job,
      status: "failed",
      currentStep: "failed",
      error: err,
      message: `Compile failed: ${err}`,
      finishedAt: now,
      updatedAt: now,
    });
  }

  async listCompileJobs(auth: AuthActor, kbId: string) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.db.listCompileJobs(kbId);
  }

  async listCompileJobsPaginated(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery,
  ) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const { items, total } = await this.db.listCompileJobsPaginated(
      kbId,
      pageOpts(query, "createdAt"),
    );
    return {
      jobs: items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async getCompileJob(auth: AuthActor, jobId: string) {
    const job = await this.db.getCompileJob(jobId);
    if (!job) throw notFound(`Compile job "${jobId}" not found.`);
    if (await this.db.getKnowledgeBase(job.kbId)) {
      await this.authService.assertKbPermission(auth, job.kbId, "kb:read");
    } else {
      await this.authService.assertWorkspacePermission(
        auth,
        job.workspaceId,
        "kb:read",
      );
      const p = toPrincipal(auth);
      if (p.allowedKbIds != null && !p.allowedKbIds.includes(job.kbId)) {
        throw forbidden(
          `API key is not authorized for knowledge base "${job.kbId}".`,
        );
      }
    }
    return job;
  }

  private executeCompileJob(
    initialJob: S.CompileJob,
    kb: S.KnowledgeBase,
    params: TriggerCompileParams,
  ) {
    const start = performance.now();
    const span = {
      jobId: initialJob.id,
      kbId: kb.id,
      mode: params.mode ?? "full",
    };
    return withSpan(this.logger, "kb.compile", span, () =>
      executeCompileJobInner(this, initialJob, kb, params, start),
    );
  }

  async validateRetrievalScope(
    auth: AuthActor,
    scope: { workspaceId?: string; kbId?: string; kbIds?: string[] },
  ) {
    const requested = Array.from(
      new Set([...(scope.kbId ? [scope.kbId] : []), ...(scope.kbIds ?? [])]),
    );
    if (scope.workspaceId)
      await this.authService.assertWorkspacePermission(
        auth,
        scope.workspaceId,
        "kb:read",
      );
    if (requested.length) {
      const kbs: S.KnowledgeBase[] = [];
      for (const id of requested) {
        const { kb } = await this.requireKbPermission(auth, id, "kb:read");
        if (scope.workspaceId && kb.workspaceId !== scope.workspaceId) {
          throw forbidden(
            `Knowledge base "${id}" does not belong to workspace "${scope.workspaceId}".`,
          );
        }
        kbs.push(kb);
      }
      return { accessibleKbs: kbs, scopedKbIds: requested };
    }
    const accessibleKbs = await this.listKnowledgeBases(
      auth,
      scope.workspaceId,
    );
    return { accessibleKbs, scopedKbIds: accessibleKbs.map((kb) => kb.id) };
  }

  search(auth: AuthActor, params: SearchParams) {
    const span = {
      kbId: params.kbId,
      mode: u.normalizeSearchMode(params.mode),
      limit: params.limit,
    };
    return withSpan(this.logger, "kb.search", span, () =>
      ret.searchInner(this, auth, params),
    );
  }
  readSections(
    auth: AuthActor,
    input: {
      kbId: string;
      page: string;
      sections: string[];
      includeProvenance?: boolean;
    },
  ) {
    const span = {
      kbId: input.kbId,
      page: input.page,
      sectionCount: input.sections.length,
    };
    return withSpan(this.logger, "kb.read", span, () =>
      ret.readSectionsInner(this, auth, input),
    );
  }
  readBatch(auth: AuthActor, input: S.BatchReadRequest) {
    const span = {
      itemCount: input.items.length,
      maxTokens: input.maxTokens ?? 6000,
    };
    return withSpan(this.logger, "kb.read_batch", span, () =>
      ret.readBatchInner(this, auth, input),
    );
  }
  packContext(auth: AuthActor, input: S.ContextPackRequest) {
    const span = {
      kbId: input.kbId,
      workspaceId: input.workspaceId,
      maxTokens: input.maxTokens ?? 6000,
    };
    return withSpan(this.logger, "kb.context_pack", span, () =>
      ret.packContextInner(this, auth, input),
    );
  }
  buildQaSearchPort(
    auth: AuthActor,
    scope: { workspaceId?: string; kbId?: string; kbIds?: string[] },
  ): KbSearchPort {
    return ret.buildQaSearchPort(this, auth, scope);
  }
  streamAsk(auth: AuthActor, params: AskParams) {
    return ret.streamAskImpl(this, auth, params);
  }
  runAsk(auth: AuthActor, params: AskParams) {
    return ret.runAskImpl(this, auth, params);
  }

  async mcpBeginRun(
    auth: AuthActor,
    input: { kbId: string; mode?: "full" | "incremental"; language?: string },
  ) {
    const { kb } = await this.requireKbPermission(
      auth,
      input.kbId,
      "page:write",
    );
    const st = await this.storageManager.initializeKbStorage(kb.id);
    const [snap, conceptPaths, sources, { issues }] = await Promise.all([
      okf.snapshotGeneratedProvenance(st, "/"),
      okf.listWikiConceptPaths(st, "/"),
      this.db.listDataSources(kb.id),
      this.claimsService.inspectKbClaims(kb.id),
    ]);
    const now = new Date().toISOString();
    const run: KbRunRecord = {
      id: u.makeId("run", 14),
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      mode: input.mode ?? "incremental",
      language: input.language ?? kb.language ?? "en",
      status: "active",
      initialProvenance: okf.serializeGeneratedProvenance(snap),
      plan: null,
      completedPages: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.db.createKbRun(run);
    return {
      sessionId: run.id,
      kbId: kb.id,
      mode: run.mode,
      language: run.language,
      sources: sources.map((s) =>
        u.clean({
          id: s.id,
          name: s.name,
          type: s.type,
          uri: s.uri || undefined,
        }),
      ),
      existingPages: conceptPaths.map((p) => p.replace(/^\/+/u, "")),
      claimsIssues: issues,
    };
  }

  async mcpSubmitPlan(
    auth: AuthActor,
    input: {
      sessionId: string;
      pages: S.KbPlanPageEntry[];
      removePages?: string[];
    },
  ) {
    const run = await this.requireActiveRun(auth, input.sessionId);
    const pages = input.pages.map((e) => ({
      ...e,
      path: u.normalizePagePath(e.path),
    }));
    const removePages = (input.removePages ?? []).map(u.normalizePagePath);
    if (removePages.length) {
      const fs = new okf.FsOkfStorage(
        this.storageManager.getKbStorage(run.kbId).rootDir,
      );
      for (const p of removePages) {
        if (await fs.exists(p)) await fs.delete(p);
        await this.db.deletePageClaims(run.kbId, p);
      }
    }
    await this.db.updateKbRun({
      ...run,
      plan: { pages, removePages },
      completedPages: [],
      updatedAt: new Date().toISOString(),
    });
    return {
      sessionId: run.id,
      accepted: pages.length,
      removed: removePages,
      remaining: pages.length,
    };
  }

  async mcpNextPage(auth: AuthActor, sessionId: string) {
    const run = await this.requireActiveRun(auth, sessionId);
    const done = new Set(run.completedPages);
    const pending = (run.plan?.pages ?? []).filter((e) => !done.has(e.path));
    if (!pending.length)
      return { sessionId: run.id, done: true, remaining: 0, page: null };
    const next = pending[0]!;
    const st = this.storageManager.getKbStorage(run.kbId);
    const [existingMarkdown, { claims }] = await Promise.all([
      st.exists(next.path).then((ok) => (ok ? st.read(next.path) : undefined)),
      this.claimsService.inspectPageClaims(run.kbId, next.path),
    ]);
    return u.clean({
      sessionId: run.id,
      done: false,
      remaining: pending.length,
      page: next,
      existingMarkdown,
      existingClaims: claims,
    });
  }

  async mcpInspectPageClaims(
    auth: AuthActor,
    input: { kbId: string; page: string; sessionId?: string },
  ) {
    await this.requireKbPermission(auth, input.kbId, "kb:read");
    const page = u.normalizePagePath(input.page);
    return {
      kbId: input.kbId,
      page,
      ...(await this.claimsService.inspectPageClaims(input.kbId, page)),
    };
  }

  async mcpSubmitPage(
    auth: AuthActor,
    input: {
      sessionId: string;
      page: string;
      markdown: string;
      claims?: S.ClaimOperation[];
      commitMessage?: string;
    },
  ) {
    const run = await this.requireActiveRun(auth, input.sessionId);
    const rel = u.normalizePagePath(input.page);
    const fs = new okf.FsOkfStorage(
      (await this.storageManager.initializeKbStorage(run.kbId)).rootDir,
    );
    const rep = okf.repairOkfFrontmatter(
      input.markdown,
      rel,
      okf.resolveConceptTypeLabel(run.language),
    );
    await fs.write(rel, rep.content);
    const claimsCount = input.claims?.length
      ? (
          await this.claimsService.reconcilePageClaims(
            run.kbId,
            rel,
            input.claims,
            okf.hashConceptBody(rep.content),
            `okf-kb/mcp/${auth.actorName}`,
          )
        ).claims.length
      : 0;
    const completedPages = Array.from(new Set([...run.completedPages, rel]));
    await this.db.updateKbRun({
      ...run,
      completedPages,
      updatedAt: new Date().toISOString(),
    });
    const done = new Set(completedPages);
    const remaining = (run.plan?.pages ?? []).filter(
      (p) => !done.has(p.path),
    ).length;
    return {
      sessionId: run.id,
      page: rel,
      completed: true,
      remaining,
      validation: okf.validateOkfFrontmatter(rep.content),
      repaired: rep.changed,
      claimsCount,
    };
  }

  async mcpFinishRun(
    auth: AuthActor,
    input: { sessionId: string; summary?: string },
  ) {
    const run = await this.requireActiveRun(auth, input.sessionId);
    const { kb } = await this.requireKbPermission(auth, run.kbId, "page:write");
    const msg =
      input.summary?.trim() ||
      `Finalize collaborative MCP run ${run.id} (${run.completedPages.length} pages)`;
    const fin = await finalizeKbBundle(this, kb, {
      initialProvenance: okf.deserializeGeneratedProvenance(
        run.initialProvenance,
      ),
      language: run.language,
      producerActor: `okf-kb/mcp/${auth.actorName}`,
      commitMessage: msg,
    });
    const now = new Date().toISOString();
    await this.db.updateKbRun({
      ...run,
      status: "finished",
      summary: input.summary,
      updatedAt: now,
      finishedAt: now,
    });
    return u.clean({
      sessionId: run.id,
      kbId: run.kbId,
      status: "finished" as const,
      revisionSha: fin.revisionSha,
      completedPages: run.completedPages,
      pageCount: fin.pageCount,
      indexedSections: fin.sectionCount,
      summary: input.summary || undefined,
    });
  }

  private async requireActiveRun(auth: AuthActor, sessionId: string) {
    const run = await this.db.getKbRun(sessionId);
    if (!run) throw notFound(`Run session "${sessionId}" not found.`);
    await this.authService.assertKbPermission(auth, run.kbId, "page:write");
    if (run.status !== "active")
      throw badRequest(`Run session "${sessionId}" is already ${run.status}.`);
    return run;
  }

  async _refreshKbPageCount(kbId: string, wsId?: string) {
    const count = (
      await okf.listWikiConceptPaths(
        this.storageManager.getKbStorage(kbId),
        "/",
      )
    ).length;
    await this.db.updateKnowledgeBase(kbId, {
      pageCount: count,
      updatedAt: new Date().toISOString(),
    });
    await this._invalidateKbMeta(kbId, wsId);
    return count;
  }
}
