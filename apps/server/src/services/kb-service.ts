import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readdir, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import type { KbSearchPort } from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import * as scenarios from "./kb/scenario-ops.js";
import {
  AUDIT_ACTIONS,
  publicationState,
  RETRIEVAL_LIMITS,
  SCENARIO_KEY,
  scenarioBody,
  evaluateScenarios,
  evaluationTasks,
} from "@okf-kb/shared";
import type { ServerConfig } from "../config.js";
import { fetchSourceContent } from "../connectors/index.js";
import type { AuditFilters, DatabaseStore, KbRunRecord } from "../db/types.js";
import type { JobQueue } from "../jobs/queue.js";
import { makeStrongEtag, TieredCache } from "../lib/cache.js";
import { getRequestContext } from "../lib/context.js";
import { createLogger, type Logger, withSpan } from "../lib/logger.js";
import type { MetricsRegistry } from "../lib/metrics.js";
import {
  buildPaginationMeta,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import { runGit, SubprocessError } from "../lib/subprocess.js";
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
  type ErrorCode,
  errorMessage,
  forbidden,
  notFound,
  tooManyRequests,
} from "./errors.js";
import * as attestation from "./kb/attestation-service.js";
import * as audits from "./kb/audit-ops.js";
import * as benchmarks from "./kb/benchmark-ops.js";
import { executeCompileJobInner, finalizeKbBundle } from "./kb/compile-ops.js";
import * as evalOps from "./kb/eval-service.js";
import * as gov from "./kb/governance-ops.js";
import * as graphOps from "./kb/graph-ops.js";
import * as ledgers from "./kb/ledger-ops.js";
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
  requesterId,
  toPrincipal,
  type TriggerCompileParams,
} from "./kb/types.js";
import {
  canGrantPermissions,
  canManageRole,
  computeEffectivePermissions,
  isRoleAtMost,
} from "@okf-kb/shared";
import {
  readSourceDocumentWithRetry,
  sourceDocKeyFromMetadata,
  type StorageManager,
} from "./storage-manager.js";

export * from "./kb/types.js";

const INVITATION_TTL_MS = 7 * 86400_000;
const makeVersionKey = (hash?: string) => {
  const prefix = (hash ?? "").trim().slice(0, 16);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  return prefix ? `${prefix}_${suffix}` : suffix;
};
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

async function pruneEmptyParentDirs(rootDir: string, relPath: string) {
  const resolvedRoot = path.resolve(rootDir);
  let dir = path.dirname(path.resolve(resolvedRoot, relPath));
  while (dir !== resolvedRoot && dir.startsWith(`${resolvedRoot}${path.sep}`)) {
    const removed = await rmdir(dir).then(
      () => true,
      () => false,
    );
    if (!removed) break;
    dir = path.dirname(dir);
  }
}

export class KbService {
  readonly db: DatabaseStore;
  readonly config: ServerConfig;
  readonly authService: AuthService;
  readonly storageManager: StorageManager;
  readonly indexer: SectionIndexer;
  readonly claimsService: ClaimsService;
  readonly jobQueue: JobQueue;
  readonly cache: TieredCache;
  readonly metrics?: MetricsRegistry;
  private readonly logger: Logger;
  private readonly kbWriteLockStore = new AsyncLocalStorage<
    ReadonlySet<string>
  >();
  private readonly pageClaimsCacheKeys = new Map<string, Set<string>>();
  private readonly qaProfileCacheKeys = new Map<string, Set<string>>();
  private onLocalJobQueued?: () => void;
  private onProvisioningOpFinished?: (
    kbId: string,
    connectionId: string,
  ) => void;

  constructor(deps: {
    db: DatabaseStore;
    config: ServerConfig;
    authService: AuthService;
    storageManager: StorageManager;
    indexer: SectionIndexer;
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

  requireWorkspacePermission(
    auth: AuthActor,
    wsId: string,
    perm: S.Permission,
  ) {
    return this.wsPerm(auth, wsId, perm);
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

  withKbWriteLock<T>(kbId: string, fn: () => Promise<T>): Promise<T> {
    const held = this.kbWriteLockStore.getStore();
    if (held?.has(kbId)) return fn();
    return this.db.withAdvisoryLock(`kb:git-write:${kbId}`, () => {
      const next = new Set(held);
      next.add(kbId);
      return this.kbWriteLockStore.run(next, fn);
    });
  }

  async _commitWikiBatch(
    kb: S.KnowledgeBase,
    message: string,
    author: { authorName: string; authorEmail?: string },
    fn: (fs: okf.OkfStorageBackend) => Promise<void>,
    syncIndexes = true,
  ) {
    return this.withKbWriteLock(kb.id, async () => {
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
    });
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
    input: string | Uint8Array,
    updatedAt?: string,
  ) {
    await this.indexer.indexPage(kb, rel, input);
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

  async readFreshKbRevision(kbId: string) {
    const kb = await this.db.getKnowledgeBase(kbId);
    if (!kb) throw notFound(`Knowledge base "${kbId}" not found.`);
    const st = this.storageManager.getKbStorage(kb.id);
    const headSha = (await st.getHeadSha().catch(() => null))?.trim() ?? "";
    if (!headSha) {
      throw conflict("知识库尚未形成已提交版本，无法生成或运行评测");
    }
    const status = await runGit(["status", "--porcelain"], {
      cwd: st.rootDir,
      timeoutMs: 10_000,
      maxBuffer: 1024 * 1024,
    }).catch(() => null);
    if (!status) {
      throw conflict("知识库尚未形成已提交版本，无法生成或运行评测");
    }
    if (status.stdout.trim().length > 0) {
      throw conflict("知识库存在未提交的草稿写入，请等待提交完成后再运行评测");
    }
    this.storageManager.setHeadSha(kb.id, headSha);
    const versionTag = `${headSha}:${kb.updatedAt}`;
    return { kb, headSha, versionTag };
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

  setOnProvisioningOpFinished(
    handler: (kbId: string, connectionId: string) => void,
  ) {
    this.onProvisioningOpFinished = handler;
  }

  _notifyProvisioningOpFinished(kbId: string, connectionId: string) {
    this.onProvisioningOpFinished?.(kbId, connectionId);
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
    const s = await this.db.checkWorkspaceTokenQuotaSerialized({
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

  async submitKnowledgeRequest(
    auth: AuthActor,
    kbId: string,
    question: string,
  ) {
    const r = await this.requireKbPermission(auth, kbId, "kb:read");
    const now = new Date().toISOString();
    const request = {
      id: u.makeId("req"),
      kbId,
      question,
      answer: null,
      sourcePage: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.db.createKnowledgeRequest(request, requesterId(auth));
    await this.auditKb(
      auth,
      r,
      "request.submit",
      "knowledge_request",
      request.id,
      { kbId },
    );
    return { request };
  }

  async listKnowledgeRequests(
    auth: AuthActor,
    kbId: string,
    params: {
      scope?: "mine" | "team";
      status?: S.RequestStatus;
      q?: string;
      page?: number;
      pageSize?: number;
    },
  ): Promise<S.KnowledgeRequestList> {
    const team = params.scope === "team";
    await this.requireKbPermission(auth, kbId, team ? "page:write" : "kb:read");
    const { page = 1, pageSize = 20 } = params;
    const offset = (page - 1) * pageSize;
    const { items, total } = await this.db.listKnowledgeRequests(kbId, {
      requester: team ? undefined : requesterId(auth),
      status: params.status,
      q: params.q,
      limit: pageSize,
      offset,
    });
    return { items, pagination: buildPaginationMeta(total, offset, pageSize) };
  }

  async getKnowledgeRequest(
    auth: AuthActor,
    kbId: string,
    id: string,
    scope?: "mine" | "team",
  ): Promise<{ request: S.KnowledgeRequest }> {
    const { permissions } = await this.requireKbPermission(
      auth,
      kbId,
      "kb:read",
    );
    const request = await this.db.getKnowledgeRequest(
      kbId,
      id,
      scope === "mine" || !permissions.has("page:write")
        ? requesterId(auth)
        : undefined,
    );
    if (!request) throw notFound(`Knowledge request "${id}" not found.`);
    return { request };
  }

  async replyToRequest(
    auth: AuthActor,
    kbId: string,
    id: string,
    input: S.ReplyToRequestInput,
  ) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    if (input.sourcePage) {
      const page = (await this.listPagesForKb(r.kb)).find(
        (p) => p.path === input.sourcePage,
      );
      if (!page || publicationState(page) !== "current")
        throw badRequest("关联文档须为本库的现行文档。");
      const { issues } = await this._getPageClaims(
        kbId,
        page.path,
        page.versionHash,
      );
      if (issues.length)
        throw badRequest("关联文档的依据已变更或缺失，请先复核文档。");
    }
    const request = await this.db.replyToRequest(kbId, id, input);
    if (!request) throw conflict("这条需求已处理或不存在，请刷新列表。");
    await this.auditKb(auth, r, "request.reply", "knowledge_request", id, {
      kbId,
      sourcePage: input.sourcePage,
    });
    return { request };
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

  async createFaq(
    auth: AuthActor,
    kbId: string,
    input: S.CreateKbFaqInput & { feedbackId?: string },
  ) {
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
      ...(input.feedbackId && { feedbackId: input.feedbackId }),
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

  async listAuditLogsPaginated(
    auth: AuthActor,
    wsId: string,
    query: ParsedPaginationQuery & AuditFilters,
  ) {
    await this.wsPerm(auth, wsId, "audit:read");
    const term = query.q?.toLowerCase();
    const actions = term
      ? Object.keys(AUDIT_ACTIONS).filter((action) =>
          AUDIT_ACTIONS[action].toLowerCase().includes(term),
        )
      : undefined;
    const { items: logs, total } = await this.db.listAuditLogs(wsId, {
      ...pageOpts(query, "createdAt"),
      role: query.role,
      authType: query.authType,
      actions,
    });
    return {
      logs,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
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
      await this.withKbWriteLock(kb.id, () =>
        this.storageManager.removeKbStorage(kb.id),
      );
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

  async getKbActivity(auth: AuthActor, kbId: string): Promise<S.KbActivity> {
    const { kb, permissions } = await this.requireKbPermission(
      auth,
      kbId,
      "kb:read",
    );
    const review = permissions.has("page:write");
    const quality = review || permissions.has("compile:run");
    const [activity, pages, claims] = await Promise.all([
      this.db.getKbActivity(kbId),
      review ? this.listPagesForKb(kb) : [],
      quality ? this.claimsService.inspectKbClaims(kbId) : undefined,
    ]);
    const attention = new Set(claims?.issues.map((i) => i.page));
    for (const page of pages) {
      const status = publicationState(page);
      if (status === "expired" || status === "draft") attention.add(page.path);
    }
    return {
      ...activity,
      ...(!review && {
        openProposalCount: 0,
        openRequestCount: 0,
        openFeedbackCount: 0,
      }),
      qualityCount: attention.size,
    };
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

  async prepareKnowledgeBaseRecord(
    auth: AuthActor,
    wsId: string,
    input: S.CreateKnowledgeBaseInput,
  ): Promise<{ kb: S.KnowledgeBase; resolved: ResolvedWorkspacePermissions }> {
    if (toPrincipal(auth).allowedKbIds != null) {
      throw forbidden(
        "API keys restricted to specific knowledge bases cannot create new knowledge bases.",
      );
    }
    const { resolved } = await this.wsPerm(auth, wsId, "kb:create");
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
    return { kb, resolved };
  }

  async createKnowledgeBase(
    auth: AuthActor,
    wsId: string,
    input: S.CreateKnowledgeBaseInput,
  ): Promise<S.KnowledgeBase> {
    const { kb, resolved: r } = await this.prepareKnowledgeBaseRecord(
      auth,
      wsId,
      input,
    );
    await this.withKbWriteLock(kb.id, () =>
      this.storageManager.initializeKbStorage(kb.id),
    );
    await this.db.createKnowledgeBase(kb);
    await this._invalidateKbMeta(kb.id, wsId);
    await this._audit(
      auth,
      wsId,
      "kb.create",
      "knowledge_base",
      kb.id,
      { slug: kb.slug, name: kb.name, mode: kb.mode },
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
    const updated = await this.withKbWriteLock(kbId, async () => {
      const next = await this.db.updateKnowledgeBase(kbId, {
        ...input,
        updatedAt: u.nextUpdatedAt(r.kb.updatedAt),
      });
      if (!next) throw notFound(`Knowledge base "${kbId}" not found.`);
      await this._invalidateKbMeta(kbId, next.workspaceId);
      await this.invalidateQaProfileCache(kbId);
      return next;
    });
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
    await this.withKbWriteLock(kbId, async () => {
      await this.db.deleteKbSections(kbId);
      await this.db.deleteKnowledgeBase(kbId);
      await this.storageManager.removeKbStorage(kbId);
      await this.cache.delete(`faqs:enabled:${kbId}`);
      await this._invalidateKbMeta(kbId, r.kb.workspaceId);
      await this.invalidateQaProfileCache(kbId);
    });
    await this.auditKb(auth, r, "kb.delete", "knowledge_base", kbId, {
      name: r.kb.name,
    });
  }

  async sourceSnapshots(
    kb: S.KnowledgeBase,
    preloadedSources?: readonly S.DataSource[],
  ) {
    const [sources, snap] = await Promise.all([
      preloadedSources ?? this.db.listDataSources(kb.id),
      this.getKbSnapshotBackend(kb),
    ]);
    const refs = okf.snapshotSources(sources);
    for (const { path, content } of snap.getMarkdownFiles()) {
      if (okf.isRawPath(path))
        refs.set(okf.sourceKey(path), {
          title: u.buildOkfPage(path, content).title,
          version: u.sha256Hex(content),
        });
    }
    return refs;
  }

  async scenariosForKb(
    kb: S.KnowledgeBase,
    pages?: readonly S.OkfPageSummary[],
    knownIssues?: ReadonlySet<string>,
    preloadedSnapshots?: ReadonlyMap<string, okf.SourceSnapshot>,
  ) {
    const docs = pages ?? (await this.listPagesForKb(kb));
    const refs = docs.flatMap((page) =>
      page.scenario
        ? [
            page.path,
            page.scenario.domain,
            ...page.scenario.steps
              .filter((st) => !st.refKbId || st.refKbId === kb.id)
              .map((st) => st.page),
            ...(page.scenario.chains ?? []).flatMap((ch) =>
              ch.steps
                .filter((st) => !st.refKbId || st.refKbId === kb.id)
                .map((st) => st.page),
            ),
            ...(page.scenario.sharedDependencies ?? [])
              .filter((dep) => !dep.kbId || dep.kbId === kb.id)
              .map((dep) => dep.page),
          ]
        : [],
    );
    if (!refs.length) return [];
    const [outdated, snapshots, { lookup }] = await Promise.all([
      knownIssues ??
        this.claimsService
          .inspectKbClaims(kb.id, [...new Set(refs)])
          .then(({ issues }) => new Set(issues.map((i) => i.page))),
      preloadedSnapshots ?? this.sourceSnapshots(kb),
      scenarios.loadWorkspaceKbPages(this, null, kb, [], { basePages: docs }),
    ]);
    return okf.inspectScenarios(kb.id, docs, outdated, snapshots, lookup);
  }

  async listScenarios(auth: AuthActor, kbId: string) {
    const { kb, permissions } = await this.requireKbPermission(
      auth,
      kbId,
      "kb:read",
    );
    const docs = await this.listPagesForKb(kb);
    const [items, pending] = await Promise.all([
      this.scenariosForKb(kb, docs),
      permissions.has("page:write") ? this.db.openProposalPaths(kb.id) : [],
    ]);
    const byPath = new Map(pending.map((p) => [p.path, p.id]));
    for (const item of items) item.proposalId = byPath.get(item.path);
    return {
      domains: okf.businessDomains(docs),
      items,
      invalid: docs.filter((p) => p.scenario === null).map((p) => p.path),
    };
  }

  async reviewMonitoredScenarios(kb: S.KnowledgeBase) {
    const pages = await this.listPagesForKb(kb);
    if (!pages.some((p) => p.scenario?.research?.autoUpdate)) return "";
    return scenarios.reviewMonitored(this, kb, pages).then(
      ({ created, skipped }) =>
        ` · 场景修订提案 ${created}，需手动处理 ${skipped}`,
      (err: unknown) => {
        this.logger.warn("scenario_review_failed", {
          kbId: kb.id,
          error: errorMessage(err),
        });
        return " · 场景复核失败，请在业务场景中手动检查";
      },
    );
  }

  compileScenario(auth: AuthActor, kbId: string, input: S.ScenarioCompile) {
    return scenarios.compileScenario(this, auth, kbId, input);
  }

  async readScenarioEvidence(
    auth: AuthActor,
    kbId: string,
    input: S.ReadScenarioEvidence,
  ): Promise<S.ScenarioEvidenceResult> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const report = (await this.scenariosForKb(kb)).find(
      (r) => r.path === input.scenario,
    );
    const evidence = report?.evidence.find(
      (e) =>
        e.resource === input.resource ||
        e.citations.some((c) => c.resource === input.resource),
    );
    if (!evidence?.currentVersion)
      throw notFound("该场景没有可读的这份原始依据");
    const key = okf.sourceKey(evidence.resource);
    let content: string;
    if (okf.isRawPath(key)) {
      const raw = (await this.getKbSnapshotBackend(kb)).getFile(key);
      if (raw === undefined) throw notFound("原始依据已经移除");
      content = raw;
    } else if (key.startsWith("repo://")) {
      const resolved = await (
        await this.claimsService.createEvidenceResolver(kb.id)
      ).resolve(key);
      if (!resolved) throw notFound("当前仓库中未找到该文件");
      content = resolved.content;
    } else if (evidence.sourceId) {
      const { markdown, source } = await this.getSourceContent(
        auth,
        kb.id,
        evidence.sourceId,
      );
      if (source.contentHash !== evidence.currentVersion)
        throw conflict("原文已更新，请重新读取场景");
      content = markdown;
    } else throw notFound("请先同步原始依据");
    const range = /#L(\d+)(?:-L(\d+))?$/u.exec(input.resource);
    const startLine = input.startLine ?? Number(range?.[1] ?? 1);
    const totalLines = content.split(/\r?\n/u).length;
    const endLine = Math.min(
      totalLines,
      input.endLine ??
        (!input.startLine && range
          ? Number(range[2] ?? range[1])
          : startLine + 199),
    );
    if (endLine < startLine)
      throw badRequest("指定行范围超出原文，请重新定位证据");
    return {
      evidence,
      startLine,
      endLine,
      totalLines,
      untrusted: true,
      text: okf.formatUntrustedSnippet(
        evidence.resource,
        u.sliceSourceText(content, { startLine, endLine }),
        "lines",
      ),
    };
  }

  async evaluationHistory(
    auth: AuthActor,
    kbId: string,
    params: { page?: number; pageSize?: number } = {},
  ): Promise<S.EvaluationHistory> {
    await this.requireKbPermission(auth, kbId, "page:write");
    const { page = 1, pageSize = 20 } = params;
    const offset = (page - 1) * pageSize;
    const { items, total } = await this.db.listScenarioEvaluations(
      kbId,
      pageSize,
      offset,
    );
    return { items, pagination: buildPaginationMeta(total, offset, pageSize) };
  }

  async getEvaluation(auth: AuthActor, kbId: string, id: string) {
    await this.requireKbPermission(auth, kbId, "page:write");
    const run = await this.db.getScenarioEvaluation(kbId, id);
    if (!run) throw notFound("在当前知识库中没有找到这次评测");
    return run;
  }

  runScenarioEvaluation(
    auth: AuthActor,
    kbId: string,
    input: S.RunEvaluation,
  ): Promise<S.EvaluationRun> {
    return this.runScenarioEvaluationInternal(auth, kbId, input);
  }

  async runScenarioEvaluationInternal(
    auth: AuthActor,
    kbId: string,
    input: S.RunEvaluation,
    internalOpts?: {
      suiteId?: string | null;
      skipSave?: boolean;
      requireWrite?: boolean;
    },
  ): Promise<S.EvaluationRun> {
    const r = await this.requireKbPermission(auth, kbId, "kb:read");
    if (input.save || input.replay || internalOpts?.requireWrite) {
      await this.requireKbPermission(auth, kbId, "page:write");
    }
    const prior = input.replay
      ? await this.getEvaluation(auth, kbId, input.replay)
      : undefined;
    const tasks = prior ? evaluationTasks(prior) : input.cases!;
    const maxTokens = input.maxTokens ?? prior?.maxTokens ?? 6000;
    const before = await this.readFreshKbRevision(kbId);
    const revision = before.versionTag;
    const catalog = await this.scenariosForKb(before.kb);
    const { cases, ...scores } = await evaluateScenarios(
      tasks,
      catalog,
      (task) => this.packContext(auth, { ...task, kbId, maxTokens }),
    );
    const after = await this.readFreshKbRevision(kbId);
    if (
      after.versionTag !== before.versionTag ||
      after.headSha !== before.headSha
    ) {
      throw conflict("评测过程中知识库已更新，请重新运行以使用同一版本");
    }
    const evaluatedRevisionSha = after.headSha;
    const suiteId = internalOpts?.suiteId ?? prior?.suiteId ?? null;
    const run: S.EvaluationRun = u.clean({
      ...(input.save ? { id: u.makeId("eval") } : {}),
      kbId,
      revision,
      evaluatedRevisionSha,
      suiteId,
      actor: auth.actorName,
      name: input.name ?? prior?.name ?? "场景评测",
      maxTokens,
      createdAt: new Date().toISOString(),
      replay: prior?.id,
      cases,
      scores,
    });
    if (!input.save || internalOpts?.skipSave) return run;
    const saved = { ...run, id: run.id ?? u.makeId("eval") };
    await this.db.saveScenarioEvaluation(saved);
    await this.auditKb(
      auth,
      r,
      "scenario.evaluate",
      "scenario_evaluation",
      saved.id,
      { kbId, revision, total: scores.total, passed: scores.passed },
    );
    return saved;
  }

  saveBusinessPage(
    auth: AuthActor,
    kbId: string,
    input: S.SaveScenario | S.SaveDomain,
  ) {
    return scenarios.saveBusinessPage(this, auth, kbId, input);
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
    const extraFiles: string[] = [];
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
        else if (d.isFile()) {
          if (d.name.toLowerCase().endsWith(".md"))
            pending.push({ vp: virt, abs });
          else extraFiles.push(virt);
        }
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
    return new u.InMemorySnapshotBackend(files, extraFiles);
  }

  async getKbSnapshotBackend(kb: S.KnowledgeBase) {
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

  async _lintPage(kb: S.KnowledgeBase, rel: string, markdown: string) {
    const snapshot = await this.getKbSnapshotBackend(kb);
    const existingPages = new Set(
      snapshot.getMarkdownFiles().map((p) => p.path),
    );
    existingPages.add(rel);
    const bundleFiles = snapshot.getBundleFiles();
    bundleFiles.add(rel);
    return okf.lintOkfPage(rel, markdown, { existingPages, bundleFiles });
  }

  async withScenarioTrust(kb: S.KnowledgeBase, page: S.OkfPage) {
    if (page.scenario === undefined) return page;
    const stale = okf.staleScenes([page], await this.scenariosForKb(kb));
    return stale.has(page.path)
      ? { ...page, trustTier: "unverified" as const, isStale: true }
      : page;
  }

  async getPageContent(auth: AuthActor, kbId: string, rawPath: string) {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const rel = u.normalizePagePath(rawPath);
    const { page, validation } = await this._getPageRecord(kb, rel);
    const [{ claims }, lintWarnings] = await Promise.all([
      this._getPageClaims(kbId, rel, page.versionHash),
      this._lintPage(kb, rel, page.markdown),
    ]);
    return {
      page: await this.withScenarioTrust(kb, page),
      claims,
      validation,
      lintWarnings,
    };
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
    const { storedMd, rep } = await this.withKbWriteLock(kb.id, async () => {
      const liveKb = (await this.db.getKnowledgeBase(kbId)) ?? kb;
      const st = await this.storageManager.initializeKbStorage(kbId);
      const exists = await st.exists(rel);
      this._assertKbPageLimit(liveKb, exists);
      const existingMd = exists ? await st.read(rel) : null;
      if (
        liveKb.protectStablePages === true &&
        toPrincipal(auth).kind === "api_key" &&
        !input.force
      ) {
        if (existingMd !== null) {
          const ep = u.buildOkfPage(rel, existingMd);
          if (u.isProtectedOkfPage(ep))
            throw new ProposalRequiredError(kbId, rel);
        } else {
          const lowerRel = rel.toLowerCase();
          for (const existingPath of await st.listAllFiles("/")) {
            if (existingPath.toLowerCase() !== lowerRel) continue;
            const ep = u.buildOkfPage(
              existingPath,
              await st.read(existingPath),
            );
            if (u.isProtectedOkfPage(ep))
              throw new ProposalRequiredError(kbId, existingPath);
          }
        }
      }
      if (
        input.ifMatch !== undefined ||
        input.expectedVersionHash !== undefined
      ) {
        const curHash = existingMd !== null ? u.sha256Hex(existingMd) : null;
        if (input.ifMatch !== undefined) {
          const etag = exists
            ? makeStrongEtag(
                liveKb.id,
                await this.getKbVersionTag(liveKb),
                "page",
                rel,
              )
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
      const nextRep = u.preparePageEdit(
        existingMd,
        input.markdown,
        rel,
        liveKb.language,
      );
      const author = u.clean({
        authorName: input.authorName ?? auth.actorName,
        authorEmail: input.authorEmail,
      });
      await this._commitWikiBatch(
        liveKb,
        input.commitMessage ?? `Update ${rel}`,
        author,
        (fs) => fs.write(rel, nextRep.content),
      );
      const nextStoredBytes = await st.readBytes(rel);
      const nextStoredMd = Buffer.from(nextStoredBytes).toString("utf8");
      await this.afterPageWrite(liveKb, rel, nextStoredBytes);
      return { storedMd: nextStoredMd, rep: nextRep };
    });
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
    input: S.VerifyPageInput & { page?: string; path?: string },
  ): Promise<S.VerifyPageResponse> {
    const r = await this.requireKbPermission(auth, kbId, "kb:update");
    const { kb } = r;
    const rawPage = input.page ?? input.path ?? "";
    const rel = u.normalizePagePath(rawPage);
    const p = toPrincipal(auth);
    const humanId = u.resolveHumanVerifierId(
      input.humanId,
      p.email ?? p.userId ?? auth.actorName,
    );
    const verifiedAt = new Date().toISOString();
    const note = input.note?.trim() || undefined;
    const staleAfter = input.staleAfter?.trim() || undefined;
    if (staleAfter && (okf.parseOkfTimestampMs(staleAfter) ?? 0) <= Date.now())
      throw badRequest(
        "staleAfter must be a future ISO 8601 timestamp or YYYY-MM-DD date.",
      );
    const verifiedBy = humanId.startsWith("human:")
      ? humanId
      : `human:${humanId}`;
    const { commitSha, storedMd } = await this.withKbWriteLock(
      kb.id,
      async () => {
        const st = await this.storageManager.initializeKbStorage(kbId);
        if (!(await st.exists(rel))) throw notFound(`Page "${rel}" not found.`);
        const rawMd = await st.read(rel);
        if (
          input.expectedVersionHash &&
          u.sha256Hex(rawMd) !== input.expectedVersionHash
        ) {
          throw new PageVersionConflictError(
            409,
            `Version conflict: page "${rel}" has been modified.`,
            u.sha256Hex(rawMd),
          );
        }
        let baseMd = okf.repairOkfFrontmatter(
          rawMd,
          rel,
          okf.resolveConceptTypeLabel(kb.language),
        ).content;
        if (input.publish) {
          const fields = okf.parseFrontmatterFields(baseMd);
          if (
            typeof fields?.status !== "string" ||
            fields.status.trim().toLowerCase() !== "draft"
          )
            throw badRequest("Only a draft can be published.");
          baseMd = okf.setFrontmatterField(baseMd, "status", "stable");
        }
        if (staleAfter)
          baseMd = okf.setFrontmatterField(baseMd, "stale_after", staleAfter);
        const scenario = okf.readScenario(
          okf.parseFrontmatterFields(baseMd) ?? {},
        );
        if (scenario === null)
          throw badRequest("场景元数据无效，请先修正 x-okfkb-scenario");
        if (scenario) {
          if (
            (await this.db.openProposalPaths(kbId)).some((p) => p.path === rel)
          )
            throw conflict("该场景有待审批的修订，请先审核提案再核验");
          const [docs, initialSources] = await Promise.all([
            this.listPagesForKb(kb),
            this.db.listDataSources(kb.id),
          ]);
          const initialSnapshots = await this.sourceSnapshots(
            kb,
            initialSources,
          );
          const report = (
            await this.scenariosForKb(kb, docs, undefined, initialSnapshots)
          ).find((r) => r.path === rel);
          if (
            !report ||
            report.questions.length ||
            report.reasons.includes("drift") ||
            report.state === "historical"
          )
            throw badRequest("请先核对场景状态、原始依据和待确认问题");
          const crossKbIds = [
            ...scenario.steps.flatMap((step) =>
              step.refKbId ? [step.refKbId] : [],
            ),
            ...(scenario.chains ?? []).flatMap((chain) =>
              chain.steps.flatMap((step) =>
                step.refKbId ? [step.refKbId] : [],
              ),
            ),
            ...(scenario.sharedDependencies ?? []).flatMap((dep) =>
              dep.kbId ? [dep.kbId] : [],
            ),
          ];
          const workspaceLookup =
            crossKbIds.length || scenario.sharedDependencies?.length
              ? (
                  await scenarios.loadWorkspaceKbPages(
                    this,
                    auth,
                    kb,
                    crossKbIds,
                    {
                      basePages: docs,
                    },
                  )
                ).lookup
              : null;
          const pin = (
            page: string,
            state: S.ScenarioStep["state"],
            version?: string,
            refKbId?: string,
            requiredInExpected = true,
          ) => {
            const depKey =
              refKbId && refKbId !== kb.id ? `${refKbId}:${page}` : page;
            if (!version || !["pending", "changed", "current"].includes(state))
              throw badRequest("关联文档需要先处理：" + depKey);
            if (input.expectedDependencies) {
              const hasExpected =
                Object.hasOwn(input.expectedDependencies, depKey) ||
                Object.hasOwn(input.expectedDependencies, page);
              const expectedVal =
                input.expectedDependencies[depKey] ??
                input.expectedDependencies[page];
              if (
                (requiredInExpected || hasExpected) &&
                expectedVal !== version
              )
                throw conflict("核验期间关联文档已变更，请重新核对：" + depKey);
            }
            return version;
          };
          const domainVersion = pin(
            report.domainPath,
            report.domainState,
            report.currentDomainVersion,
          );
          const steps = scenario.steps.map((step, i) => {
            const ref = report.steps[i]!;
            return {
              ...step,
              version: pin(
                step.page,
                ref.state,
                ref.currentVersion,
                step.refKbId,
              ),
            };
          });
          const chains = scenario.chains?.map((chain, ci) => {
            const reportChain = report.chains?.[ci];
            return {
              ...chain,
              steps: chain.steps.map((step, si) => {
                const ref = reportChain?.steps[si];
                if (!ref) throw badRequest("关联文档需要先处理：" + step.page);
                return {
                  ...step,
                  version: pin(
                    step.page,
                    ref.state,
                    ref.currentVersion,
                    step.refKbId,
                    false,
                  ),
                };
              }),
            };
          });
          const sharedDependencies = scenario.sharedDependencies?.map(
            (dep, i) => {
              const targetKbId = dep.kbId ?? kb.id;
              const depKey =
                targetKbId !== kb.id ? `${targetKbId}:${dep.page}` : dep.page;
              const refReport = report.sharedDependencies?.[i];
              const targetPage = workspaceLookup?.(targetKbId, dep.page);
              if (
                !targetPage ||
                okf.isBusinessDomain(targetPage) ||
                !refReport ||
                refReport.state === "missing" ||
                !refReport.currentVersion
              )
                throw badRequest("关联共享依赖需要先处理：" + depKey);
              if (
                workspaceLookup &&
                okf.hasScenarioCycle(
                  kb.id,
                  rel,
                  [{ kbId: targetKbId, page: dep.page }],
                  workspaceLookup,
                )
              )
                throw badRequest("场景依赖存在循环引用：" + depKey);
              if (publicationState(targetPage) !== "current")
                throw badRequest("关联共享依赖须为现行文档：" + depKey);
              if (input.expectedDependencies) {
                const hasExpected =
                  Object.hasOwn(input.expectedDependencies, depKey) ||
                  (targetKbId === kb.id &&
                    Object.hasOwn(input.expectedDependencies, dep.page));
                const expectedVal =
                  input.expectedDependencies[depKey] ??
                  (targetKbId === kb.id
                    ? input.expectedDependencies[dep.page]
                    : undefined);
                if (hasExpected && expectedVal !== refReport.currentVersion)
                  throw conflict(
                    "核验期间关联共享依赖已变更，请重新核对：" + depKey,
                  );
              }
              return u.clean({ ...dep, version: refReport.currentVersion });
            },
          );
          const claimBindings = scenario.claimBindings?.map((binding, i) => {
            const rep = report.claimBindings?.[i];
            if (rep?.state === "missing")
              throw badRequest(
                "请先恢复或更换已失效的声明依据：" + binding.resource,
              );
            const resKey = okf.sourceKey(binding.resource);
            if (
              input.expectedDependencies &&
              Object.hasOwn(input.expectedDependencies, resKey) &&
              rep?.currentVersion &&
              input.expectedDependencies[resKey] !== rep.currentVersion
            )
              throw conflict("核验期间声明依据已变更：" + resKey);
            return u.clean({
              ...binding,
              version: rep?.currentVersion ?? binding.version,
              revision: rep?.currentRevision ?? binding.revision,
            });
          });
          let repoBaselines = scenario.repoBaselines;
          if (scenario.repoBaselines?.length) {
            const gitSources = initialSources.filter(
              (src) => src.status === "ready" && src.type === "git",
            );
            const normRepo = (value: string) =>
              value.trim().replace(/\/+$/u, "");
            const extGitSplitRe =
              /^([a-z][a-z0-9+.-]*:\/\/(?:(?:[^@/]+@)?[^@/]*\/[^@]+)|(?!(?:https?|ssh|file):\/\/)[a-z][a-z0-9+.-]*:\/\/[^@]+)@(.+)$/iu;
            const explicitCommitOf = (src: S.DataSource) =>
              (typeof src.metadata.commitSha === "string"
                ? src.metadata.commitSha.trim()
                : "") ||
              (typeof src.metadata.sourceVersion === "string"
                ? src.metadata.sourceVersion.trim()
                : "") ||
              undefined;
            const sourceBranchOf = (src: S.DataSource) => {
              const mb =
                typeof src.metadata.branch === "string"
                  ? src.metadata.branch.trim()
                  : "";
              if (mb) return mb;
              const cb =
                typeof src.config.branch === "string"
                  ? src.config.branch.trim()
                  : "";
              if (cb) return cb;
              const metaPath =
                typeof src.metadata.path === "string"
                  ? src.metadata.path.trim().replace(/^\/+/u, "")
                  : "";
              const branchFromUri = (raw: string) => {
                const afterAt = raw
                  ? extGitSplitRe.exec(raw.replace(/#.*$/u, ""))?.[2]?.trim()
                  : undefined;
                if (!afterAt) return undefined;
                if (metaPath && afterAt.endsWith(`/${metaPath}`)) {
                  const branch = afterAt
                    .slice(0, afterAt.length - metaPath.length - 1)
                    .trim();
                  if (branch) return branch;
                }
                const slashIdx = afterAt.indexOf("/");
                const head = (
                  slashIdx >= 0 ? afterAt.slice(0, slashIdx) : afterAt
                ).trim();
                return head || undefined;
              };
              const extUri =
                typeof src.metadata.externalUri === "string"
                  ? src.metadata.externalUri.trim()
                  : "";
              const extBranch = branchFromUri(extUri);
              if (extBranch) return extBranch;
              return branchFromUri(src.uri?.trim() ?? "");
            };
            const compareIsoTimestamp = (a?: string, b?: string) => {
              const pa = a ? Date.parse(a) : Number.NaN;
              const pb = b ? Date.parse(b) : Number.NaN;
              if (!Number.isNaN(pa) && !Number.isNaN(pb)) return pa - pb;
              if (!Number.isNaN(pa)) return 1;
              if (!Number.isNaN(pb)) return -1;
              return (a ?? "").localeCompare(b ?? "");
            };
            const preferGitSource = (cand: S.DataSource, cur: S.DataSource) => {
              const candExplicit = Boolean(explicitCommitOf(cand));
              const curExplicit = Boolean(explicitCommitOf(cur));
              if (candExplicit !== curExplicit) return candExplicit;
              const syncCmp = compareIsoTimestamp(
                cand.lastSyncedAt || cand.updatedAt || cand.createdAt,
                cur.lastSyncedAt || cur.updatedAt || cur.createdAt,
              );
              if (syncCmp !== 0) return syncCmp > 0;
              const updatedCmp = compareIsoTimestamp(
                cand.updatedAt,
                cur.updatedAt,
              );
              if (updatedCmp !== 0) return updatedCmp > 0;
              return compareIsoTimestamp(cand.createdAt, cur.createdAt) > 0;
            };
            const matchesBaseRepo = (src: S.DataSource, baseRepo: string) => {
              if (!baseRepo) return false;
              const extUri =
                typeof src.metadata.externalUri === "string"
                  ? normRepo(src.metadata.externalUri)
                  : "";
              const uri = src.uri ? normRepo(src.uri) : "";
              const repoUrl =
                typeof src.config.repoUrl === "string"
                  ? normRepo(src.config.repoUrl)
                  : "";
              const repoPath =
                typeof src.config.repoPath === "string"
                  ? normRepo(src.config.repoPath)
                  : "";
              const extPrefix = extUri
                ? extGitSplitRe.exec(extUri)?.[1]
                : undefined;
              const uriPrefix = uri ? extGitSplitRe.exec(uri)?.[1] : undefined;
              const candidates = [
                extPrefix ? normRepo(extPrefix) : "",
                extUri,
                uriPrefix ? normRepo(uriPrefix) : "",
                uri,
                repoUrl,
                repoPath,
              ].filter(Boolean);
              if (!candidates.length) {
                const nameRepo = normRepo(src.name);
                if (nameRepo) candidates.push(nameRepo, `repo://${nameRepo}`);
              }
              return candidates.some(
                (cand) =>
                  cand === baseRepo || okf.matchesRepository(cand, baseRepo),
              );
            };
            repoBaselines = await Promise.all(
              scenario.repoBaselines.map(async (base) => {
                const baseRepo = normRepo(base.repository);
                const baseBranch = base.branch?.trim();
                const byId = base.sourceId
                  ? gitSources.find(
                      (src) =>
                        src.id === base.sourceId &&
                        (!baseBranch ||
                          !sourceBranchOf(src) ||
                          sourceBranchOf(src) === baseBranch),
                    )
                  : undefined;
                const matched =
                  byId ??
                  (() => {
                    const repoMatches = gitSources.filter((src) =>
                      matchesBaseRepo(src, baseRepo),
                    );
                    if (!repoMatches.length) return undefined;
                    const branchMatches = baseBranch
                      ? repoMatches.filter(
                          (src) => sourceBranchOf(src) === baseBranch,
                        )
                      : [];
                    const pool = baseBranch
                      ? branchMatches.length
                        ? branchMatches
                        : repoMatches.filter((src) => !sourceBranchOf(src))
                      : repoMatches;
                    if (!pool.length) return undefined;
                    return pool.reduce((best, cand) =>
                      preferGitSource(cand, best) ? cand : best,
                    );
                  })();
                if (!matched) return base;
                const resolved =
                  typeof matched.metadata.repoRoot === "string"
                    ? null
                    : await readSourceDocumentWithRetry(
                        this.db,
                        this.storageManager,
                        kb.id,
                        matched,
                      );
                if (
                  resolved &&
                  (resolved.source.status !== "ready" ||
                    resolved.source.contentHash !== matched.contentHash ||
                    resolved.source.metadata.commitSha !==
                      matched.metadata.commitSha ||
                    resolved.source.metadata.sourceVersion !==
                      matched.metadata.sourceVersion ||
                    sourceDocKeyFromMetadata(resolved.source.metadata) !==
                      sourceDocKeyFromMetadata(matched.metadata))
                ) {
                  throw conflict("核验期间代码仓库基线已变更，请重新核对");
                }
                const rawRoot =
                  typeof matched.metadata.repoRoot === "string"
                    ? matched.metadata.repoRoot
                    : resolved?.document.repoRoot;
                const hasRoot = rawRoot
                  ? await stat(rawRoot).then(
                      (info) => info.isDirectory(),
                      () => false,
                    )
                  : false;
                const gitQuery = (args: readonly string[]) =>
                  runGit(args, {
                    cwd: rawRoot!,
                    timeoutMs: 15_000,
                    maxBuffer: 1024 * 1024,
                  }).then(
                    ({ stdout }) => stdout.trim() || undefined,
                    (err: unknown) => {
                      if (
                        err instanceof SubprocessError &&
                        err.code === "exit"
                      ) {
                        return undefined;
                      }
                      throw err;
                    },
                  );
                const [liveSha, liveBranch] = hasRoot
                  ? await Promise.all([
                      gitQuery(["rev-parse", "HEAD"]),
                      gitQuery(["rev-parse", "--abbrev-ref", "HEAD"]),
                    ])
                  : [undefined, undefined];
                const latest = await this.db.getDataSource(kb.id, matched.id);
                if (
                  !latest ||
                  latest.status !== "ready" ||
                  latest.contentHash !== matched.contentHash ||
                  latest.metadata.commitSha !== matched.metadata.commitSha ||
                  latest.metadata.sourceVersion !==
                    matched.metadata.sourceVersion ||
                  sourceDocKeyFromMetadata(latest.metadata) !==
                    sourceDocKeyFromMetadata(matched.metadata)
                ) {
                  throw conflict("核验期间代码仓库基线已变更，请重新核对");
                }
                const metaSha = explicitCommitOf(matched);
                const metaBranch = sourceBranchOf(matched);
                const resolvedBranch =
                  (liveBranch && liveBranch !== "HEAD"
                    ? liveBranch
                    : undefined) ?? metaBranch;
                if (
                  baseBranch &&
                  resolvedBranch &&
                  resolvedBranch !== baseBranch
                ) {
                  return base;
                }
                return u.clean({
                  ...base,
                  sourceId: matched.id,
                  branch: resolvedBranch ?? base.branch,
                  commitSha:
                    liveSha ?? metaSha ?? matched.contentHash ?? base.commitSha,
                });
              }),
            );
          }
          const inputs = new Map<string, S.ScenarioPin>();
          for (const ev of report.evidence) {
            if (ev.state === "missing")
              throw badRequest("请先恢复或更换已失效的来源：" + ev.resource);
            if (!ev.currentVersion) continue;
            const resource = okf.sourceKey(ev.resource);
            if (
              input.expectedDependencies &&
              input.expectedDependencies[resource] !== ev.currentVersion
            )
              throw conflict("核验期间原始依据已变更：" + resource);
            inputs.set(
              resource,
              u.clean({
                resource,
                version: ev.currentVersion,
                revision: ev.currentRevision,
              }),
            );
          }
          const nextScenario: S.ScenarioDefinition = u.clean({
            ...scenario,
            candidate: undefined,
            domainVersion,
            steps,
            chains,
            claimBindings,
            sharedDependencies,
            repoBaselines,
            inputs: inputs.size ? [...inputs.values()] : undefined,
            baseline: (await st.getHeadSha()) ?? undefined,
          });
          baseMd = okf.setFrontmatterValue(baseMd, SCENARIO_KEY, nextScenario);
          baseMd = okf.setFrontmatterField(
            baseMd,
            "updated",
            verifiedAt.slice(0, 10),
          );
          const { block, body } = okf.splitFrontmatter(baseMd);
          const prose = scenarioBody(body);
          if (prose !== body.trim()) {
            baseMd = await scenarios.renderReferences(
              this,
              kb,
              rel,
              nextScenario,
              `---\n${block}\n---\n\n${prose}`,
              new Map(docs.map((p) => [p.path, p])),
              initialSnapshots,
            );
          }
          if (!okf.validateOkfFrontmatter(baseMd).valid)
            throw badRequest("写入关联版本后超出 OKF 元数据限制");
        }
        let stampedMd: string;
        try {
          stampedMd = okf.stampHumanVerification(baseMd, humanId, verifiedAt);
        } catch (err) {
          throw badRequest(errorMessage(err));
        }
        const msg =
          input.commitMessage?.trim() ||
          `${input.publish ? "Publish and verify" : "Verify"} ${rel}${note ? `: ${note}` : ""}`;
        const { commitSha: sha } = await this._commitWikiBatch(
          kb,
          msg,
          { authorName: auth.actorName },
          async (fs) => {
            await fs.write(rel, stampedMd);
            await u.prependKbLogEntry(fs, {
              at: verifiedAt,
              action: "verify",
              summary: `${input.publish ? "Published and verified" : "Verified"} \`${rel}\` by \`${verifiedBy}\`${staleAfter ? ` · review by ${staleAfter}` : ""}${note ? ` — ${note}` : ""}`,
            });
          },
        );
        const nextStoredBytes = await st.readBytes(rel);
        const nextStoredMd = Buffer.from(nextStoredBytes).toString("utf8");
        await this.afterPageWrite(kb, rel, nextStoredBytes, verifiedAt);
        return { commitSha: sha, storedMd: nextStoredMd };
      },
    );
    const trustTier = okf.deriveTrustTier(okf.parseFrontmatterFields(storedMd));
    await this.auditKb(
      auth,
      r,
      input.publish ? "page.publish" : "page.verify",
      "okf_page",
      `${kbId}:${rel}`,
      u.clean({
        kbId,
        path: rel,
        verifiedBy,
        trustTier,
        note,
        commitSha,
        staleAfter,
      }),
    );
    return {
      kbId: kb.id,
      page: rel,
      verifiedBy,
      verifiedAt,
      trustTier,
      published: input.publish,
      staleAfter,
      commitSha,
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
    const now = new Date().toISOString();
    const actor = `okf-kb/human/${auth.actorName}`;
    const opCount = input.operations.length;
    const { record, inspected, storedMd } = await this.withKbWriteLock(
      kb.id,
      async () => {
        const st = await this.storageManager.initializeKbStorage(kbId);
        if (!(await st.exists(rel))) throw notFound(`Page "${rel}" not found.`);
        const {
          record: nextRecord,
          resByPage,
          inspected: nextInspected,
          verByPage,
        } = await this._reconcileClaimsForSync(
          kbId,
          rel,
          input.operations,
          await st.read(rel),
          actor,
          now,
        );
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
            const summary = `Updated claims for \`${rel}\` (${opCount} operation(s), ${nextRecord.claims.length} total claim(s), ${nextInspected.issues.length} issue(s))`;
            await u.prependKbLogEntry(fs, {
              at: now,
              action: "claims",
              summary,
            });
          },
        );
        const nextStoredBytes = await st.readBytes(rel);
        const nextStoredMd = Buffer.from(nextStoredBytes).toString("utf8");
        await this.afterPageWrite(kb, rel, nextStoredBytes, now);
        return {
          record: nextRecord,
          inspected: nextInspected,
          storedMd: nextStoredMd,
        };
      },
    );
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

  private async updatePageReferences(
    kbId: string,
    paths: string[],
    destination: string | null,
  ) {
    await this.db.updatePageReferences(kbId, paths, destination);
    await this.cache.delete(`faqs:enabled:${kbId}`);
  }

  async deletePageContent(auth: AuthActor, kbId: string, rawPath: string) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const rel = u.normalizePagePath(rawPath);
    await this.withKbWriteLock(kb.id, async () => {
      if (!(await this.storageManager.getKbStorage(kbId).exists(rel)))
        throw notFound(`Page "${rel}" not found.`);
      await this._commitWikiBatch(
        kb,
        `Delete ${rel}`,
        { authorName: auth.actorName },
        (fs) => fs.delete(rel),
      );
      await this.updatePageReferences(kbId, [rel], null);
      await this.indexer.deletePage(kbId, rel);
      await this.db.deletePageClaims(kbId, rel);
      await this._refreshKbPageCount(kbId, kb.workspaceId);
      await this._invalidatePageClaims(kbId, rel);
    });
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
    const rewriteLinks = input.rewriteLinks !== false;
    const dirChanged =
      path.posix.dirname(`/${fromPath}`) !== path.posix.dirname(`/${toPath}`);
    const { commitSha, rewrittenPages } = await this.withKbWriteLock(
      kb.id,
      async () => {
        const liveKb = (await this.db.getKnowledgeBase(kbId)) ?? kb;
        const st = await this.storageManager.initializeKbStorage(kbId);
        if (!(await st.exists(fromPath)))
          throw notFound(`Page "${fromPath}" not found.`);
        if (await st.exists(toPath))
          throw conflict(`Target page "${toPath}" already exists.`);
        const movedMd = u.rewriteMovedPageLinks(
          await st.read(fromPath),
          fromPath,
          toPath,
          dirChanged,
          rewriteLinks,
        );
        const nextRewritten: Array<{ path: string; content: string }> = [];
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
            if (rw.changed)
              nextRewritten.push({ path: rel, content: rw.content });
          }
          nextRewritten.sort((a, b) => a.path.localeCompare(b.path));
        }
        const msg = input.commitMessage ?? `Move ${fromPath} to ${toPath}`;
        const { commitSha: sha } = await this._commitWikiBatch(
          liveKb,
          msg,
          { authorName: auth.actorName },
          async (fs) => {
            await fs.write(toPath, movedMd);
            await fs.delete(fromPath);
            for (const e of nextRewritten) await fs.write(e.path, e.content);
          },
        );
        const storedMovedBytes = await st.readBytes(toPath);
        const storedMoved = Buffer.from(storedMovedBytes).toString("utf8");
        const storedRewritten = await Promise.all(
          nextRewritten.map(async (e) => ({
            path: e.path,
            bytes: await st.readBytes(e.path),
          })),
        );
        await this.updatePageReferences(kbId, [fromPath], toPath);
        const curClaims = await this.db.getPageClaims(kbId, fromPath);
        if (curClaims) {
          await this.db.upsertPageClaims(kbId, toPath, {
            ...curClaims,
            pageVersion: okf.hashConceptBody(storedMoved),
          });
          await this.db.deletePageClaims(kbId, fromPath);
        }
        await this.indexer.deletePage(kbId, fromPath);
        await this.indexer.indexPage(liveKb, toPath, storedMovedBytes);
        for (const e of storedRewritten)
          await this.indexer.indexPage(liveKb, e.path, e.bytes);
        await this.db.updateKnowledgeBase(kbId, {
          updatedAt: u.nextUpdatedAt(liveKb.updatedAt),
        });
        await this._invalidateKbMeta(kbId, liveKb.workspaceId);
        await this._invalidatePageClaims(kbId);
        return {
          commitSha: sha,
          rewrittenPages: nextRewritten.map((e) => e.path),
        };
      },
    );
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
    const md = await this.withKbWriteLock(kb.id, async () => {
      const liveKb = (await this.db.getKnowledgeBase(kbId)) ?? kb;
      const st = this.storageManager.getKbStorage(kbId);
      const targetRef = input.revisionSha.trim();
      if (!/^(?:[0-9a-fA-F]{4,64}|HEAD(?:~\d+)?)$/u.test(targetRef)) {
        throw badRequest(
          `Invalid Git revision reference: ${input.revisionSha}`,
        );
      }
      let revision: S.PageRevision | null;
      try {
        const snapshot = await st.listCommittedTreeFiles(targetRef);
        const targetFile = snapshot.files.find((f) => f.path === rel);
        if (!targetFile) {
          throw new Error(`Path "${rel}" not found at revision ${targetRef}.`);
        }
        const opts = {
          message:
            input.message ?? `Rollback ${rel} to ${targetRef.slice(0, 8)}`,
          authorName: input.authorName ?? auth.actorName,
          authorEmail: input.authorEmail,
        };
        revision = await st.writeBytesAndCommit(rel, targetFile.bytes, opts);
      } catch (err) {
        throw badRequest(errorMessage(err));
      }
      const headSha = (await st.getHeadSha()) ?? revision?.sha;
      if (headSha) this.storageManager.setHeadSha(kbId, headSha);
      const nextBytes = await st.readBytes(rel);
      await this.afterPageWrite(
        liveKb,
        rel,
        nextBytes,
        u.nextUpdatedAt(liveKb.updatedAt),
      );
      return Buffer.from(nextBytes).toString("utf8");
    });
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

  async _getCachedDuplicateIndexForKb(
    kb: S.KnowledgeBase,
  ): Promise<okf.PreparedDuplicateEntry[]> {
    const key = `dup-index:${kb.id}:${await this.getKbVersionTag(kb)}`;
    const build = async () =>
      (await this.getGraphForKb(kb)).nodes
        .filter((n) => okf.isWikiConceptPath(n.id + ".md"))
        .map((n) =>
          okf.prepareDuplicateEntry({
            path: `${n.id}.md`,
            title: n.title,
            description: n.description,
            tags: n.tags,
            aliases: n.aliases,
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
      aliases: input.aliases,
    });
    const opts = u.clean({ threshold: input.threshold, limit: input.limit });
    const { createSafety, matches: candidates } = okf.checkDuplicateSafety(
      target,
      await this._getCachedDuplicateIndexForKb(kb),
      opts,
    );
    const hasDuplicates = candidates.length > 0;
    return {
      kbId,
      createSafety,
      hasDuplicates,
      hasPotentialDuplicates: hasDuplicates,
      candidates,
    };
  }

  runFactSweep(auth: AuthActor, kbId: string, input: FactSweepInput) {
    return gov.runFactSweepImpl(this, auth, kbId, input);
  }
  migrateOkfV03(
    auth: AuthActor,
    kbId: string,
    input: S.MigrateOkfV03Input = {},
  ) {
    return gov.migrateOkfV03Impl(this, auth, kbId, input);
  }
  sharePattern(auth: AuthActor, kbId: string, input: S.SharePatternInput) {
    return gov.sharePatternImpl(this, auth, kbId, input);
  }
  pullPatterns(auth: AuthActor, kbId: string, input: S.PullPatternsInput) {
    return gov.pullPatternsImpl(this, auth, kbId, input);
  }

  private async resolveCommittedHeadSha(
    kb: S.KnowledgeBase,
  ): Promise<{ st: okf.GitOkfStorage; headSha: string }> {
    const st = this.storageManager.getKbStorage(kb.id);
    const hasGit = await stat(path.join(st.rootDir, ".git")).then(
      () => true,
      () => false,
    );
    let headSha = hasGit
      ? ((await st.getHeadSha().catch(() => null))?.trim() ?? "")
      : "";
    if (!headSha) {
      await this.withKbWriteLock(kb.id, () =>
        this.storageManager.initializeKbStorage(kb.id),
      );
      headSha = (await st.getHeadSha().catch(() => null))?.trim() ?? "";
    }
    if (!headSha) {
      throw conflict(
        `Knowledge base "${kb.id}" does not have a committed revision yet.`,
      );
    }
    return { st, headSha };
  }

  private async readCommittedTreeSnapshot(
    st: okf.GitOkfStorage,
    kbId: string,
    headSha: string,
  ): Promise<okf.CommittedTreeSnapshot> {
    try {
      return await st.listCommittedTreeFiles(headSha);
    } catch (err) {
      throw conflict(
        `Failed to read committed OKF tree for "${kbId}": ${errorMessage(err)}`,
      );
    }
  }

  private assertNoProtectedPageMutation(
    auth: AuthActor,
    kb: S.KnowledgeBase,
    existingFiles: ReadonlyMap<string, okf.CommittedTreeFile>,
    incoming: ReadonlyMap<string, { bytes: Uint8Array; text?: string }>,
    deletedPaths: readonly string[],
  ) {
    if (kb.protectStablePages !== true || toPrincipal(auth).kind !== "api_key")
      return;
    const assertEditable = (p: string, existing: okf.CommittedTreeFile) => {
      if (!p.toLowerCase().endsWith(".md")) return;
      const existingMd =
        existing.encoding === "utf8"
          ? (existing.text ?? Buffer.from(existing.bytes).toString("utf8"))
          : undefined;
      if (existingMd === undefined) return;
      const ep = u.buildOkfPage(p, existingMd);
      if (u.isProtectedOkfPage(ep)) {
        throw new AppError(
          409,
          "proposal_required" as unknown as ErrorCode,
          `Page "${p}" is protected (stable or verified). Submit changes via POST /api/v1/kbs/${kb.id}/proposals or MCP tool kb_propose_page.`,
          { path: p },
        );
      }
    };
    const existingByLower = new Map<string, okf.CommittedTreeFile[]>();
    for (const existing of existingFiles.values()) {
      const key = existing.path.toLowerCase();
      const list = existingByLower.get(key);
      if (list) list.push(existing);
      else existingByLower.set(key, [existing]);
    }
    for (const p of deletedPaths) {
      for (const existing of existingByLower.get(p.toLowerCase()) ?? []) {
        assertEditable(existing.path, existing);
      }
    }
    for (const [p, entry] of incoming) {
      for (const existing of existingByLower.get(p.toLowerCase()) ?? []) {
        if (
          existing.path === p &&
          Buffer.compare(existing.bytes, entry.bytes) === 0
        ) {
          continue;
        }
        assertEditable(existing.path, existing);
      }
    }
  }

  async exportOkfBundle(
    auth: AuthActor,
    kbId: string,
  ): Promise<S.ExportOkfBundleResponse> {
    return this.exportOkfBundleForKb(
      (await this.requireKbPermission(auth, kbId, "kb:read")).kb,
    );
  }

  async exportOkfBundleForKb(
    kb: S.KnowledgeBase,
  ): Promise<S.ExportOkfBundleResponse> {
    const { st, headSha } = await this.resolveCommittedHeadSha(kb);
    return this.cache.getOrSet(`export:${kb.id}:${headSha}`, async () => {
      const snap = await this.readCommittedTreeSnapshot(st, kb.id, headSha);
      const files: S.OkfBundleFile[] = snap.files.map((f) => {
        if (f.encoding === "base64") {
          return {
            path: f.path,
            content: Buffer.from(f.bytes).toString("base64"),
            encoding: "base64" as const,
            sha256: f.sha256,
            sizeBytes: f.bytes.byteLength,
          };
        }
        const text = f.text ?? Buffer.from(f.bytes).toString("utf8");
        if (f.path === "index.md") {
          const { block } = okf.splitFrontmatter(text);
          if (okf.parseFrontmatterBlock(block)) {
            const patched = okf.setFrontmatterField(
              text,
              "x-okfkb-kb-id",
              kb.id,
            );
            if (patched !== text) {
              const patchedBytes = Buffer.from(patched, "utf8");
              return {
                path: f.path,
                content: patched,
                sha256: u.sha256Hex(patchedBytes),
                sizeBytes: patchedBytes.byteLength,
              };
            }
          }
        }
        return {
          path: f.path,
          content: text,
          sha256: f.sha256,
          sizeBytes: f.bytes.byteLength,
        };
      });
      return {
        okfVersion: okf.OKF_VERSION,
        kbId: kb.id,
        headSha: snap.headSha,
        files,
      };
    });
  }

  async exportOkfViz(auth: AuthActor, kbId: string) {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const { st, headSha } = await this.resolveCommittedHeadSha(kb);
    const snap = await this.readCommittedTreeSnapshot(st, kb.id, headSha);
    const files: okf.OkfVizFileInput[] = snap.files.map((f) =>
      f.encoding === "base64"
        ? {
            path: f.path,
            content: Buffer.from(f.bytes).toString("base64"),
            encoding: "base64" as const,
            sha256: f.sha256,
            sizeBytes: f.bytes.byteLength,
          }
        : {
            path: f.path,
            content: f.text ?? Buffer.from(f.bytes).toString("utf8"),
            encoding: "utf8" as const,
            sha256: f.sha256,
            sizeBytes: f.bytes.byteLength,
          },
    );
    const { html, cspHeader } = okf.renderOkfVizHtml({
      kbId: kb.id,
      kbName: kb.name,
      headSha: snap.headSha,
      okfVersion: okf.OKF_VERSION,
      files,
    });
    return {
      html,
      cspHeader,
      headSha: snap.headSha,
      filename: `okf-viz-${kb.id.replace(/[^A-Za-z0-9._-]+/gu, "_")}.html`,
    };
  }

  async importOkfBundle(
    auth: AuthActor,
    kbId: string,
    input: S.ImportOkfBundleInput,
  ): Promise<S.ImportOkfBundleResponse> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const mode = input.mode ?? "merge";
    const incoming = u.prepareIncomingBundleFiles(input.files);
    return this.withKbWriteLock(kb.id, async () => {
      const liveKb = (await this.db.getKnowledgeBase(kbId)) ?? kb;
      const st = this.storageManager.getKbStorage(kbId);
      const hasGit = await stat(path.join(st.rootDir, ".git")).then(
        () => true,
        () => false,
      );
      let headSha = hasGit
        ? ((await st.getHeadSha().catch(() => null))?.trim() ?? "")
        : "";
      if (!input.dryRun && (!hasGit || !headSha)) {
        await this.storageManager.initializeKbStorage(kbId);
        headSha = (await st.getHeadSha().catch(() => null))?.trim() ?? "";
      }
      if ((hasGit || !input.dryRun) && !(await st.isWorkingTreeClean())) {
        throw conflict(
          "Knowledge base has uncommitted changes; retry after the active write completes.",
        );
      }
      const existing = headSha
        ? await st.listCommittedTreeFiles(headSha)
        : { headSha: "", files: [] as okf.CommittedTreeFile[] };
      const existingByPath = new Map(existing.files.map((f) => [f.path, f]));
      const removed =
        mode === "replace"
          ? input.portable === true
            ? existing.files
                .map((f) => f.path)
                .filter((p) => !incoming.has(p) && p !== "index.md")
            : existing.files
                .filter((f) => {
                  if (incoming.has(f.path) || !okf.isWikiConceptPath(f.path))
                    return false;
                  const text =
                    f.encoding === "utf8"
                      ? (f.text ?? Buffer.from(f.bytes).toString("utf8"))
                      : undefined;
                  return (
                    text !== undefined && okf.isOkfConceptDocument(f.path, text)
                  );
                })
                .map((f) => f.path)
          : [];
      const removedSet = new Set(removed);
      this.assertNoProtectedPageMutation(
        auth,
        liveKb,
        existingByPath,
        incoming,
        removed,
      );
      u.assertNoCaseInsensitivePathCollisions(
        incoming.keys(),
        existingByPath.keys(),
      );
      const projected = new Map<string, { bytes: number; text?: string }>();
      for (const f of existing.files) {
        if (removedSet.has(f.path)) continue;
        projected.set(f.path, {
          bytes: f.bytes.byteLength,
          text:
            f.encoding === "utf8"
              ? (f.text ?? Buffer.from(f.bytes).toString("utf8"))
              : undefined,
        });
      }
      for (const [p, entry] of incoming) {
        projected.set(p, { bytes: entry.bytes.byteLength, text: entry.text });
      }
      u.assertNoBundlePathCollisions(projected.keys());
      let projectedTotalBytes = 0;
      let projectedConceptCount = 0;
      for (const [p, entry] of projected) {
        projectedTotalBytes += entry.bytes;
        if (
          okf.isWikiConceptPath(p) &&
          entry.text !== undefined &&
          okf.isOkfConceptDocument(p, entry.text)
        ) {
          projectedConceptCount += 1;
        }
      }
      u.assertBundleTotalBytes(projectedTotalBytes);
      if (
        this.config.kbMaxPages > 0 &&
        projectedConceptCount > this.config.kbMaxPages
      ) {
        throw new AppError(
          422,
          "unprocessable_entity",
          "Knowledge base page limit reached",
          {
            kbId: liveKb.id,
            pageCount: projectedConceptCount,
            maxPages: this.config.kbMaxPages,
          },
        );
      }
      if (input.dryRun === true) {
        let sectionCount = 0;
        for (const [p, entry] of projected) {
          if (entry.text === undefined) continue;
          const isRawMd = p.toLowerCase().endsWith(".md") && okf.isRawPath(p);
          const isConcept =
            okf.isWikiConceptPath(p) && okf.isOkfConceptDocument(p, entry.text);
          if (!isRawMd && !isConcept) continue;
          sectionCount += okf.splitH2Sections(entry.text, p, {
            maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
            includeNonCurrent: true,
          }).length;
        }
        return {
          kbId,
          mode,
          importedFiles: incoming.size,
          removedFiles: removed.length,
          pageCount: projectedConceptCount,
          sectionCount,
          commitSha: null,
          dryRun: true,
        };
      }
      const msg =
        input.commitMessage ??
        `Import OKF bundle (${input.files.length} files)`;
      const { revision } = await st.runBatch(
        msg,
        async (fs) => {
          for (const p of removed) {
            await fs.delete(p);
            await pruneEmptyParentDirs(st.rootDir, p);
          }
          for (const [p, entry] of incoming) {
            await fs.writeBytes(p, entry.bytes);
          }
        },
        { authorName: auth.actorName },
      );
      const commitSha = revision?.sha ?? null;
      if (commitSha) this.storageManager.setHeadSha(kbId, commitSha);
      const removedMd = removed.filter((p) => p.toLowerCase().endsWith(".md"));
      if (removedMd.length) {
        await this.updatePageReferences(kbId, removedMd, null);
        await Promise.all(
          removedMd.map((p) => this.db.deletePageClaims(kbId, p)),
        );
      }
      const { sectionCount } = await this.indexer.reindexKnowledgeBase(
        liveKb,
        st,
      );
      const pageCount = projectedConceptCount;
      await this.db.updateKnowledgeBase(kbId, {
        pageCount,
        updatedAt: u.nextUpdatedAt(liveKb.updatedAt),
      });
      await this._invalidateKbMeta(kbId, liveKb.workspaceId);
      await this._invalidatePageClaims(kbId);
      const removedFiles = removed.length;
      const res: S.ImportOkfBundleResponse = {
        kbId,
        mode,
        importedFiles: incoming.size,
        removedFiles,
        pageCount,
        sectionCount,
        commitSha,
        dryRun: false,
      };
      await this.auditKb(auth, r, "kb.import_okf", "knowledge_base", kbId, {
        ...res,
      });
      return res;
    });
  }

  async pushOkfBundle(
    auth: AuthActor,
    kbId: string,
    input: S.PushOkfBundleInput,
  ): Promise<S.PushOkfBundleResponse> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const upsertMap = u.prepareIncomingBundleFiles(input.upserts);
    const upsertByLower = new Map<string, string>();
    for (const p of upsertMap.keys()) {
      upsertByLower.set(p.toLowerCase(), p);
    }
    const deleteSet = new Set<string>();
    const deletePaths: string[] = [];
    for (const rawPath of input.deletes) {
      const p = u.normalizeBundleFilePath(rawPath);
      if (deleteSet.has(p)) {
        throw badRequest(`Duplicate bundle delete path: "${p}"`);
      }
      const conflictingUpsert = upsertByLower.get(p.toLowerCase());
      if (conflictingUpsert !== undefined) {
        throw badRequest(
          conflictingUpsert === p
            ? `Bundle path "${p}" cannot appear in both upserts and deletes.`
            : `Case-insensitive bundle path conflict between upsert "${conflictingUpsert}" and delete "${p}".`,
        );
      }
      deleteSet.add(p);
      deletePaths.push(p);
    }
    u.assertNoCaseInsensitivePathCollisions(deletePaths);
    return this.withKbWriteLock(kb.id, async () => {
      const liveKb = (await this.db.getKnowledgeBase(kbId)) ?? kb;
      const st = this.storageManager.getKbStorage(kbId);
      const hasGit = await stat(path.join(st.rootDir, ".git")).then(
        () => true,
        () => false,
      );
      if (!hasGit) {
        throw conflict(
          `Knowledge base "${kbId}" does not have a committed revision yet.`,
        );
      }
      const currentHeadSha =
        (await st.getHeadSha().catch(() => null))?.trim() ?? "";
      if (!currentHeadSha) {
        throw conflict(
          `Knowledge base "${kbId}" does not have a committed revision yet.`,
        );
      }
      if (!(await st.isWorkingTreeClean())) {
        throw conflict(
          "Knowledge base has uncommitted changes; retry after the active write completes.",
        );
      }
      if (currentHeadSha !== input.expectedHeadSha) {
        throw conflict(
          "Remote KB head has advanced; pull and merge before pushing.",
          {
            expectedHeadSha: input.expectedHeadSha,
            currentHeadSha,
          },
        );
      }
      const committed = await this.readCommittedTreeSnapshot(
        st,
        kbId,
        currentHeadSha,
      );
      const existingByPath = new Map(committed.files.map((f) => [f.path, f]));
      this.assertNoProtectedPageMutation(
        auth,
        liveKb,
        existingByPath,
        upsertMap,
        deletePaths,
      );
      u.assertNoCaseInsensitivePathCollisions(
        [...upsertMap.keys(), ...deletePaths],
        existingByPath.keys(),
      );
      const actualDeletes = deletePaths.filter((p) => existingByPath.has(p));
      const actualDeleteSet = new Set(actualDeletes);
      const projected = new Map<string, { bytes: number; text?: string }>();
      for (const f of committed.files) {
        if (actualDeleteSet.has(f.path)) continue;
        projected.set(f.path, {
          bytes: f.bytes.byteLength,
          text:
            f.encoding === "utf8"
              ? (f.text ?? Buffer.from(f.bytes).toString("utf8"))
              : undefined,
        });
      }
      for (const [p, entry] of upsertMap) {
        projected.set(p, { bytes: entry.bytes.byteLength, text: entry.text });
      }
      u.assertNoBundlePathCollisions(projected.keys());
      let projectedTotalBytes = 0;
      let projectedConceptCount = 0;
      for (const [p, entry] of projected) {
        projectedTotalBytes += entry.bytes;
        if (
          okf.isWikiConceptPath(p) &&
          entry.text !== undefined &&
          okf.isOkfConceptDocument(p, entry.text)
        ) {
          projectedConceptCount += 1;
        }
      }
      u.assertBundleTotalBytes(projectedTotalBytes);
      if (
        this.config.kbMaxPages > 0 &&
        projectedConceptCount > this.config.kbMaxPages
      ) {
        throw new AppError(
          422,
          "unprocessable_entity",
          "Knowledge base page limit reached",
          {
            kbId: liveKb.id,
            pageCount: projectedConceptCount,
            maxPages: this.config.kbMaxPages,
          },
        );
      }
      if (input.dryRun) {
        return {
          kbId,
          headSha: currentHeadSha,
          previousHeadSha: currentHeadSha,
          upsertedCount: upsertMap.size,
          deletedCount: actualDeletes.length,
          pageCount: projectedConceptCount,
          sectionCount: 0,
          dryRun: true,
        };
      }
      const msg =
        input.commitMessage ??
        `Push OKF bundle (${upsertMap.size} upsert(s), ${actualDeletes.length} delete(s))`;
      const { revision } = await st.runBatch(
        msg,
        async (fs) => {
          for (const p of actualDeletes) {
            await fs.delete(p);
            await pruneEmptyParentDirs(st.rootDir, p);
          }
          for (const [p, entry] of upsertMap) {
            await fs.writeBytes(p, entry.bytes);
          }
        },
        { authorName: auth.actorName },
      );
      const headSha =
        revision?.sha ?? (await st.getHeadSha()) ?? currentHeadSha;
      this.storageManager.setHeadSha(kbId, headSha);
      const deletedMd = actualDeletes.filter((p) =>
        p.toLowerCase().endsWith(".md"),
      );
      if (deletedMd.length) {
        await this.updatePageReferences(kbId, deletedMd, null);
        await Promise.all(
          deletedMd.map((p) => this.db.deletePageClaims(kbId, p)),
        );
      }
      const { sectionCount } = await this.indexer.reindexKnowledgeBase(
        liveKb,
        st,
      );
      const pageCount = projectedConceptCount;
      await this.db.updateKnowledgeBase(kbId, {
        pageCount,
        updatedAt: u.nextUpdatedAt(liveKb.updatedAt),
      });
      await this._invalidateKbMeta(kbId, liveKb.workspaceId);
      await this._invalidatePageClaims(kbId);
      const res: S.PushOkfBundleResponse = {
        kbId,
        headSha,
        previousHeadSha: currentHeadSha,
        upsertedCount: upsertMap.size,
        deletedCount: actualDeletes.length,
        pageCount,
        sectionCount,
        dryRun: false,
      };
      await this.auditKb(auth, r, "kb.bundle_push", "knowledge_base", kbId, {
        ...res,
      });
      return res;
    });
  }

  listAttestedComputations(
    auth: AuthActor,
    kbId: string,
  ): Promise<S.AttestedComputationListResponse> {
    return attestation.listAttestedComputationsImpl(this, auth, kbId);
  }

  approveComputationDefinition(
    auth: AuthActor,
    kbId: string,
    input: S.ApproveComputationDefinitionInput,
  ): Promise<S.ComputationApprovalRecord> {
    return attestation.approveComputationDefinitionImpl(
      this,
      auth,
      kbId,
      input,
    );
  }

  recordComputationReceipt(
    auth: AuthActor,
    kbId: string,
    input: S.RecordComputationReceiptInput,
  ): Promise<S.RecordComputationReceiptResponse> {
    return attestation.recordComputationReceiptImpl(this, auth, kbId, input);
  }

  attestComputation(
    auth: AuthActor,
    kbId: string,
    input: S.AttestComputationInput,
  ): Promise<S.AttestComputationVerdict> {
    return attestation.attestComputationImpl(this, auth, kbId, input);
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
  rebaseProposal(auth: AuthActor, kbId: string, proposalId: string) {
    return gov.rebaseProposalImpl(this, auth, kbId, proposalId);
  }
  openVerificationLedger(
    auth: AuthActor,
    kbId: string,
    input: S.OpenLedgerInput,
  ) {
    return ledgers.openVerificationLedgerImpl(this, auth, kbId, input);
  }
  getVerificationLedger(auth: AuthActor, kbId: string, ledgerId: string) {
    return ledgers.getVerificationLedgerImpl(this, auth, kbId, ledgerId);
  }
  listVerificationLedgers(
    auth: AuthActor,
    kbId: string,
    query: Parameters<typeof ledgers.listVerificationLedgersImpl>[3] = {},
  ) {
    return ledgers.listVerificationLedgersImpl(this, auth, kbId, query);
  }
  recordLedgerEvent(
    auth: AuthActor,
    kbId: string,
    ledgerId: string,
    input: S.RecordLedgerEventInput,
  ) {
    return ledgers.recordLedgerEventImpl(this, auth, kbId, ledgerId, input);
  }
  getBusinessGraph(
    auth: AuthActor,
    kbId: string,
    query: S.BusinessGraphQuery = {},
  ) {
    return graphOps.getBusinessGraphImpl(this, auth, kbId, query);
  }
  analyzeImpact(auth: AuthActor, kbId: string, query: S.ImpactAnalysisQuery) {
    return graphOps.analyzeImpactImpl(this, auth, kbId, query);
  }
  runScenarioSelfAudit(
    auth: AuthActor,
    kbId: string,
    input: S.ScenarioAuditRequest = {},
  ) {
    return audits.runScenarioSelfAuditImpl(this, auth, kbId, input);
  }
  listScenarioAudits(
    auth: AuthActor,
    kbId: string,
    params: { page?: number; pageSize?: number } = {},
  ) {
    return audits.listScenarioAuditsImpl(this, auth, kbId, params);
  }
  getScenarioAudit(auth: AuthActor, kbId: string, auditId: string) {
    return audits.getScenarioAuditImpl(this, auth, kbId, auditId);
  }
  runBenchmark(auth: AuthActor, kbId: string, input: S.RunBenchmarkInput) {
    return benchmarks.runBenchmarkImpl(this, auth, kbId, input);
  }
  rerunBenchmark(auth: AuthActor, kbId: string, input: S.RerunBenchmarkInput) {
    return benchmarks.rerunBenchmarkImpl(this, auth, kbId, input);
  }
  listBenchmarks(
    auth: AuthActor,
    kbId: string,
    opts?: {
      limit?: number;
      offset?: number;
      page?: number;
      pageSize?: number;
    },
  ) {
    return benchmarks.listBenchmarksImpl(this, auth, kbId, opts);
  }
  getBenchmark(auth: AuthActor, kbId: string, runId: string) {
    return benchmarks.getBenchmarkImpl(this, auth, kbId, runId);
  }
  generateEvalSuite(
    auth: AuthActor,
    kbId: string,
    input: S.GenerateEvalSuiteInput,
  ): Promise<S.GenerateEvalSuiteResponse> {
    return evalOps.generateEvalSuiteImpl(this, auth, kbId, input);
  }
  listEvalSuites(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery,
  ): Promise<S.EvalSuiteListResponse> {
    return evalOps.listEvalSuitesImpl(this, auth, kbId, query);
  }
  getEvalSuite(
    auth: AuthActor,
    kbId: string,
    suiteId: string,
  ): Promise<S.EvalSuite> {
    return evalOps.getEvalSuiteImpl(this, auth, kbId, suiteId);
  }
  deleteEvalSuite(
    auth: AuthActor,
    kbId: string,
    suiteId: string,
  ): Promise<{ deleted: true; suiteId: string }> {
    return evalOps.deleteEvalSuiteImpl(this, auth, kbId, suiteId);
  }
  runEvalSuite(
    auth: AuthActor,
    kbId: string,
    suiteId: string,
    input?: S.RunEvalSuiteInput,
  ): Promise<S.EvalSuiteRunResponse> {
    return evalOps.runEvalSuiteImpl(this, auth, kbId, suiteId, input);
  }
  runPostSyncAutoEval(
    kbId: string,
    suiteId: string,
    opts: { expectedHeadSha?: string } = {},
  ): Promise<evalOps.PostSyncAutoEvalResult> {
    return evalOps.runPostSyncAutoEvalImpl(this, kbId, suiteId, opts);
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

  async listRawFiles(auth: AuthActor, kbId: string) {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const snapshot = await this.getKbSnapshotBackend(kb);
    const files = snapshot
      .getMarkdownFiles()
      .filter((file) => okf.isRawPath(file.path))
      .map(({ path, content }) => ({
        path,
        title: u.buildOkfPage(path, content).title,
      }));
    return { files };
  }

  async getSourceContent(auth: AuthActor, kbId: string, sourceId: string) {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const source = await this.db.getDataSource(kbId, sourceId);
    if (!source) throw notFound(`Data source "${sourceId}" not found.`);
    const resolved = await readSourceDocumentWithRetry(
      this.db,
      this.storageManager,
      kbId,
      source,
    );
    if (!resolved) throw notFound(`Source text for "${sourceId}" not found.`);
    return {
      source: resolved.source,
      markdown: resolved.document.markdown,
      untrusted: true,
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

  private async prepareSourceDocumentChunks(
    kbId: string,
    sourceId: string,
    sourceName: string,
    fetched: Awaited<ReturnType<typeof fetchSourceContent>>,
    versionKey: string,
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
    const records = chunks.map((c) => ({
      id: `${sourceId}_chunk_${c.chunkIndex}`,
      sourceId,
      kbId,
      chunkIndex: c.chunkIndex,
      content: c.content,
      metadata: c.metadata,
    }));
    const sourceDocObjectKey = await this.storageManager.saveSourceDocument(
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
      versionKey,
    );
    return {
      records,
      chunkCount: chunks.length,
      sourceDocObjectKey,
    };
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
      const resolved = match
        ? await readSourceDocumentWithRetry(
            this.db,
            this.storageManager,
            kbId,
            match,
          )
        : null;
      const expectedHash = direct ? rawSha256 : match?.contentHash;
      const matchesExpectedRevision =
        match !== null &&
        resolved !== null &&
        resolved.source.status === "ready" &&
        Boolean(expectedHash) &&
        resolved.source.contentHash === expectedHash &&
        typeof resolved.document.contentHash === "string" &&
        resolved.document.contentHash.length > 0 &&
        resolved.document.contentHash === expectedHash &&
        (direct !== null || resolved.source.metadata.rawSha256 === rawSha256);
      if (matchesExpectedRevision && resolved) {
        const { source: matchedSource, document: doc } = resolved;
        deduplicatedFrom = matchedSource.id;
        const mimeType =
          typeof matchedSource.metadata.mimeType === "string"
            ? matchedSource.metadata.mimeType
            : (input.mimeType ?? "text/markdown");
        const {
          externalConnectionId: _matchConnId,
          connectorType: _matchConnectorType,
          externalUri: _matchExternalUri,
          legacyExternalUris: _matchLegacyUris,
          sourceDocObjectKey: _matchDocKey,
          rawObjectKey: _matchRawKey,
          ...matchMeta
        } = matchedSource.metadata;
        fetched = {
          markdown: doc.markdown,
          pages: doc.pages,
          contentHash: doc.contentHash,
          uri: input.uri ?? `doc://${sourceId}`,
          mimeType,
          metadata: {
            ...matchMeta,
            deduplicatedFrom: matchedSource.id,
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
    const versionKey = makeVersionKey(fetched.contentHash);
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
            versionKey,
          )
        : undefined;
    let sourceDocObjectKey: string | undefined;
    let source: S.DataSource;
    try {
      const prepared = await this.prepareSourceDocumentChunks(
        kbId,
        sourceId,
        input.name,
        fetched,
        versionKey,
        rawObjectKey,
      );
      sourceDocObjectKey = prepared.sourceDocObjectKey;
      const metadata = u.clean({
        ...fetched.metadata,
        mimeType: fetched.mimeType,
        chunkCount: prepared.chunkCount,
        objectStoreBackend: this.storageManager.objectStore.backend,
        rawObjectKey,
        sourceDocObjectKey,
        deduplicatedFrom,
      });
      source = u.clean({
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
      await this.db.persistSyncedDataSourceAtomic(
        kbId,
        source,
        prepared.records,
      );
    } catch (err) {
      await Promise.all([
        sourceDocObjectKey
          ? this.storageManager.deleteObjectKey(sourceDocObjectKey)
          : Promise.resolve(),
        rawObjectKey
          ? this.storageManager.deleteObjectKey(rawObjectKey)
          : Promise.resolve(),
      ]);
      throw err;
    }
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
    const locked = await this.db.tryWithAdvisoryLock(
      `source:sync:${kbId}:${sourceId}`,
      async () => {
        const existing = await this.db.getDataSource(kbId, sourceId);
        if (!existing) throw notFound(`Data source "${sourceId}" not found.`);
        const connectionId = existing.config.externalConnectionId;
        if (typeof connectionId === "string" && connectionId)
          throw badRequest(
            `This source is managed by a sync connection. Use okfkb sync run ${connectionId} --kb ${kbId}.`,
          );
        const now = new Date().toISOString();
        let updated: S.DataSource;
        if (existing.type !== "upload") {
          const prevDocKey =
            sourceDocKeyFromMetadata(existing.metadata) ??
            this.storageManager.sourceObjectKey(kbId, sourceId);
          let newDocKey: string | undefined;
          let sourceMissing = false;
          try {
            const fetched = await fetchSourceContent({
              type: existing.type,
              name: existing.name,
              uri: existing.uri,
              config: existing.config,
              ...this.fetchBase(kbId, sourceId, auth),
            });
            const versionKey = makeVersionKey(fetched.contentHash);
            const prepared = await this.prepareSourceDocumentChunks(
              kbId,
              sourceId,
              existing.name,
              fetched,
              versionKey,
            );
            newDocKey = prepared.sourceDocObjectKey;
            updated = {
              ...existing,
              ...(fetched.uri ? { uri: fetched.uri } : {}),
              status: "ready",
              contentHash: fetched.contentHash,
              metadata: {
                ...existing.metadata,
                ...fetched.metadata,
                mimeType: fetched.mimeType,
                chunkCount: prepared.chunkCount,
                sourceDocObjectKey: newDocKey,
              },
              lastSyncedAt: now,
              error: undefined,
              updatedAt: now,
            };
            if (!(await this.db.getDataSource(kbId, sourceId))) {
              sourceMissing = true;
              throw notFound(`Data source "${sourceId}" not found.`);
            }
            await this.db.persistSyncedDataSourceAtomic(
              kbId,
              updated,
              prepared.records,
            );
          } catch (err) {
            if (newDocKey) {
              await this.storageManager.deleteObjectKey(newDocKey);
            }
            if (
              sourceMissing ||
              (err instanceof AppError &&
                err.status === 409 &&
                typeof err.details === "object" &&
                err.details !== null &&
                (err.details as { reason?: unknown }).reason ===
                  "source_sync_busy")
            ) {
              throw err;
            }
            const current = await this.db.getDataSource(kbId, sourceId);
            if (
              current &&
              current.contentHash === existing.contentHash &&
              sourceDocKeyFromMetadata(current.metadata) ===
                sourceDocKeyFromMetadata(existing.metadata)
            ) {
              await this.db.upsertDataSource({
                ...current,
                status: "error",
                error: errorMessage(err),
                updatedAt: now,
              });
            }
            throw err;
          }
          if (newDocKey && prevDocKey !== newDocKey) {
            await this.storageManager.deleteObjectKey(prevDocKey);
          }
        } else {
          updated = { ...existing, lastSyncedAt: now, updatedAt: now };
          await this.db.upsertDataSource(updated);
        }
        return { existing, updated, now };
      },
    );
    if (!locked.acquired) {
      throw conflict("Data source sync is already in progress.", {
        reason: "source_sync_busy",
      });
    }
    const { existing, updated, now } = locked.value;
    const { issues } = await this.claimsService.inspectKbClaims(kbId);
    await this._invalidatePageClaims(kbId);
    const summary = `Synced source \`${existing.name}\` (\`${sourceId}\`, drift issues: ${issues.length})`;
    await this._commitWikiBatch(
      kb,
      `Log source sync for ${existing.name}`,
      { authorName: auth.actorName },
      (fs) => u.prependKbLogEntry(fs, { at: now, action: "sync", summary }),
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
    const locked = await this.db.tryWithAdvisoryLock(
      `source:sync:${kbId}:${sourceId}`,
      async () => {
        const existing = await this.db.getDataSource(kbId, sourceId);
        if (!existing || !(await this.db.deleteDataSource(kbId, sourceId)))
          throw notFound(`Data source "${sourceId}" not found.`);
        await this.storageManager.deleteSourceDocument(
          kbId,
          sourceId,
          sourceDocKeyFromMetadata(existing.metadata),
          typeof existing.metadata.rawObjectKey === "string"
            ? existing.metadata.rawObjectKey
            : undefined,
        );
      },
    );
    if (!locked.acquired) {
      throw conflict(
        "Data source sync is in progress; retry deletion after sync completes.",
        { reason: "source_sync_busy" },
      );
    }
    await this._invalidatePageClaims(kbId);
    await this.auditKb(auth, r, "source.delete", "data_source", sourceId, {
      kbId,
    });
  }

  async reindexKnowledgeBase(auth: AuthActor, kbId: string) {
    const r = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = r;
    const { pageCount, sectionCount } = await this.withKbWriteLock(
      kb.id,
      async () => {
        const liveKb = (await this.db.getKnowledgeBase(kb.id)) ?? kb;
        const st = await this.storageManager.initializeKbStorage(kb.id);
        const counts = await this.indexer.reindexKnowledgeBase(liveKb, st);
        const headSha = await st.getHeadSha();
        if (headSha) this.storageManager.setHeadSha(kb.id, headSha);
        await this.db.updateKnowledgeBase(kb.id, {
          pageCount: counts.pageCount,
          updatedAt: u.nextUpdatedAt(liveKb.updatedAt),
        });
        await this._invalidateKbMeta(kb.id, liveKb.workspaceId);
        await this._invalidatePageClaims(kb.id);
        return counts;
      },
    );
    const summary = { pageCount, sectionCount };
    await this.auditKb(auth, r, "kb.reindex", "knowledge_base", kb.id, summary);
    return { kbId: kb.id, pageCount, sectionCount };
  }

  async triggerCompile(
    auth: AuthActor,
    kbId: string,
    params: TriggerCompileParams & {
      autoEvalSuiteId?: string | null;
      provisioningLink?: { opId: string; now: string; detail?: string };
      clearNeedsCompileConnectionId?: string;
    } = {},
  ): Promise<S.CompileJob> {
    const r = await this.requireKbPermission(auth, kbId, "compile:run");
    const { kb } = r;
    await this.assertWorkspaceTokenQuota(kb.workspaceId);
    const {
      provisioningLink,
      clearNeedsCompileConnectionId,
      autoEvalSuiteId,
      ...compileParams
    } = params;
    if (compileParams.resumeJobId) {
      const prior = await this.db.getCompileJob(compileParams.resumeJobId);
      if (!prior)
        throw notFound(`Compile job "${compileParams.resumeJobId}" not found.`);
      if (prior.kbId !== kb.id)
        throw badRequest(
          `Compile job "${compileParams.resumeJobId}" does not belong to knowledge base "${kb.id}".`,
        );
    }
    const now = new Date().toISOString();
    const job: S.CompileJob = {
      id: u.makeId("job"),
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      type: compileParams.type ?? "compile",
      status: "pending",
      progress: 0,
      currentStep: "queued",
      message: "Compile job queued",
      createdAt: now,
      updatedAt: now,
    };
    const link =
      provisioningLink ??
      (compileParams.provisioningOperationId
        ? { opId: compileParams.provisioningOperationId, now }
        : undefined);
    await this.db.createCompileJobWithOptions(
      job,
      { ...compileParams, autoEvalSuiteId: autoEvalSuiteId ?? null },
      link,
      clearNeedsCompileConnectionId,
    );
    this.metrics?.recordJobQueued();
    await this.auditKb(auth, r, "compile.trigger", "compile_job", job.id, {
      kbId: kb.id,
      mode: compileParams.mode ?? "full",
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
          this.executeCompileJob(job, kb, compileParams),
        );
    }
    return job;
  }

  async claimNextPendingJob(): Promise<{
    job: S.CompileJob;
    options: TriggerCompileParams;
    claimToken: string;
  } | null> {
    const claimed = await this.db.claimNextPendingCompileJob(
      this.config.compileJobStaleSec,
    );
    return claimed
      ? {
          job: claimed.job,
          claimToken: claimed.claimToken,
          options: await this.db.getCompileJobOptions(claimed.job.id),
        }
      : null;
  }

  async runClaimedCompileJob(
    job: S.CompileJob,
    params: TriggerCompileParams,
    claimToken?: string,
  ) {
    const kb = await this.db.getKnowledgeBase(job.kbId);
    if (kb) return this.executeCompileJob(job, kb, params, claimToken);
    const now = new Date().toISOString();
    const err = `Knowledge base "${job.kbId}" not found.`;
    const failedJob: S.CompileJob = {
      ...job,
      status: "failed",
      currentStep: "failed",
      error: err,
      message: `Compile failed: ${err}`,
      finishedAt: now,
      updatedAt: now,
    };
    if (claimToken) {
      await this.db.completeCompileJobAndProvisioningOp(
        failedJob,
        undefined,
        undefined,
        undefined,
        claimToken,
      );
    } else {
      await this.db.upsertCompileJob(failedJob);
    }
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
    claimToken?: string,
  ) {
    const start = performance.now();
    const span = {
      jobId: initialJob.id,
      kbId: kb.id,
      mode: params.mode ?? "full",
    };
    return withSpan(this.logger, "kb.compile", span, () =>
      executeCompileJobInner(this, initialJob, kb, params, start, claimToken),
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
    kbs: readonly S.KnowledgeBase[],
  ): KbSearchPort {
    return ret.buildQaSearchPort(this, auth, kbs);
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

  private async assertMcpPathsNotProtected(
    auth: AuthActor,
    kbId: string,
    st: okf.GitOkfStorage,
    targetPaths: readonly string[],
    options: { committedOnly?: boolean } = {},
  ) {
    if (!targetPaths.length || toPrincipal(auth).kind !== "api_key") return;
    const liveKb = await this.db.getKnowledgeBase(kbId);
    if (liveKb?.protectStablePages !== true) return;
    const targetLowers = new Set(targetPaths.map((p) => p.toLowerCase()));
    const assertProtected = (pagePath: string, markdown: string) => {
      if (!pagePath.toLowerCase().endsWith(".md")) return;
      if (u.isProtectedOkfPage(u.buildOkfPage(pagePath, markdown))) {
        throw new AppError(
          409,
          "proposal_required" as unknown as ErrorCode,
          `Page "${pagePath}" is protected (stable or verified). Submit changes via POST /api/v1/kbs/${liveKb.id}/proposals or MCP tool kb_propose_page.`,
          { path: pagePath },
        );
      }
    };
    const headSha = (await st.getHeadSha().catch(() => null))?.trim() ?? "";
    if (headSha) {
      const committed = await st.listCommittedTreeFiles(headSha);
      for (const file of committed.files) {
        if (!targetLowers.has(file.path.toLowerCase())) continue;
        if (file.encoding !== "utf8") continue;
        assertProtected(
          file.path,
          file.text ?? Buffer.from(file.bytes).toString("utf8"),
        );
      }
    }
    if (options.committedOnly) return;
    for (const existingPath of await st.listAllFiles("/")) {
      const rel = existingPath.replace(/^\/+/u, "");
      if (!targetLowers.has(rel.toLowerCase())) continue;
      if (!rel.toLowerCase().endsWith(".md")) continue;
      const md = await st.read(existingPath).catch(() => null);
      if (md !== null) assertProtected(rel, md);
    }
  }

  async mcpSubmitPlan(
    auth: AuthActor,
    input: {
      sessionId: string;
      pages: S.KbPlanPageEntry[];
      removePages?: string[];
    },
  ) {
    const initialRun = await this.requireActiveRun(auth, input.sessionId);
    const pages = input.pages.map((e) => ({
      ...e,
      path: u.normalizePagePath(e.path),
    }));
    const removePages = (input.removePages ?? []).map(u.normalizePagePath);
    return this.withKbWriteLock(initialRun.kbId, async () => {
      const run = await this.requireActiveRun(auth, input.sessionId);
      if (removePages.length) {
        const st = await this.storageManager.initializeKbStorage(run.kbId);
        await this.assertMcpPathsNotProtected(auth, run.kbId, st, removePages);
        const fs = new okf.FsOkfStorage(st.rootDir);
        for (const p of removePages) {
          if (await fs.exists(p)) await fs.delete(p);
          await this.db.deletePageClaims(run.kbId, p);
        }
        await this.updatePageReferences(run.kbId, removePages, null);
        await this._invalidatePageClaims(run.kbId);
      }
      const prevPlan = run.plan as
        (NonNullable<KbRunRecord["plan"]> & { touchedPages?: string[] }) | null;
      const allRemovePages = Array.from(
        new Set([...(prevPlan?.removePages ?? []), ...removePages]),
      );
      const allTouchedPages = Array.from(
        new Set([...(prevPlan?.touchedPages ?? []), ...run.completedPages]),
      );
      const nextPlan: NonNullable<KbRunRecord["plan"]> & {
        touchedPages?: string[];
      } = {
        pages,
        removePages: allRemovePages,
        ...(allTouchedPages.length ? { touchedPages: allTouchedPages } : {}),
      };
      await this.db.updateKbRun({
        ...run,
        plan: nextPlan,
        completedPages: [],
        updatedAt: new Date().toISOString(),
      });
      return {
        sessionId: run.id,
        accepted: pages.length,
        removed: removePages,
        remaining: pages.length,
      };
    });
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
    const initialRun = await this.requireActiveRun(auth, input.sessionId);
    const rel = u.normalizePagePath(input.page);
    return this.withKbWriteLock(initialRun.kbId, async () => {
      const run = await this.requireActiveRun(auth, input.sessionId);
      const st = await this.storageManager.initializeKbStorage(run.kbId);
      await this.assertMcpPathsNotProtected(auth, run.kbId, st, [rel]);
      const rep = okf.repairOkfFrontmatter(
        input.markdown,
        rel,
        okf.resolveConceptTypeLabel(run.language),
      );
      const fs = new okf.FsOkfStorage(st.rootDir);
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
      await this._invalidatePageClaims(run.kbId, rel);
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
    });
  }

  async mcpFinishRun(
    auth: AuthActor,
    input: { sessionId: string; summary?: string },
  ) {
    const initialRun = await this.requireActiveRun(auth, input.sessionId);
    const { kb } = await this.requireKbPermission(
      auth,
      initialRun.kbId,
      "page:write",
    );
    return this.withKbWriteLock(kb.id, async () => {
      const run = await this.requireActiveRun(auth, input.sessionId);
      const liveKb = (await this.db.getKnowledgeBase(kb.id)) ?? kb;
      const prevPlan = run.plan as
        (NonNullable<KbRunRecord["plan"]> & { touchedPages?: string[] }) | null;
      const submittedPages = Array.from(
        new Set([...(prevPlan?.touchedPages ?? []), ...run.completedPages]),
      );
      const extraPaths = Array.from(
        new Set([...submittedPages, ...(prevPlan?.removePages ?? [])]),
      );
      if (extraPaths.length) {
        const st = await this.storageManager.initializeKbStorage(liveKb.id);
        await this.assertMcpPathsNotProtected(auth, liveKb.id, st, extraPaths, {
          committedOnly: true,
        });
      }
      const msg =
        input.summary?.trim() ||
        `Finalize collaborative MCP run ${run.id} (${submittedPages.length} pages)`;
      const fin = await finalizeKbBundle(this, liveKb, {
        initialProvenance: okf.deserializeGeneratedProvenance(
          run.initialProvenance,
        ),
        language: run.language,
        producerActor: `okf-kb/mcp/${auth.actorName}`,
        commitMessage: msg,
        extraPaths,
        enforceProtectedPages: toPrincipal(auth).kind === "api_key",
        protectHumanVerified: false,
      });
      const now = new Date().toISOString();
      await this.db.updateKbRun({
        ...run,
        completedPages: submittedPages,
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
        completedPages: submittedPages,
        pageCount: fin.pageCount,
        indexedSections: fin.sectionCount,
        summary: input.summary || undefined,
      });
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
