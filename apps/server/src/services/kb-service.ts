import { randomUUID } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  compileKnowledgeBaseWithAgent,
  runKbQaAgent,
  streamKbQaAgent,
  type KbCitation as AgentCitation,
  type KbQaMessage,
  type KbQaStreamEvent,
  type KbSearchPort,
  type SourceDescriptor,
  type SourceReadRange,
  type WikiCompilerPorts,
  type WikiPlan,
} from "@okf-kb/agent-runtime";
import {
  applyClaimOperations,
  buildGraphFromStorage,
  CODE_CLAIMS_SCHEMA_VERSION,
  createMapClaimsPreflightStore,
  createStorageVerificationPageStore,
  deserializeGeneratedProvenance,
  detectDuplicatePagesPrepared,
  EPISTEMIC_EDGE_WEIGHTS,
  EvidenceResourceError,
  finalizeGeneratedProvenance,
  FsOkfStorage,
  hashConceptBody,
  isDemotedOkfStatus,
  isExternalEvidenceUri,
  LIFECYCLE_DEMOTION_MULTIPLIER,
  lintOkfBundle,
  lintOkfPage,
  listWikiConceptPaths,
  normalizeVirtualPath,
  OKF_VERSION,
  planTriStateFactSweep,
  type ClaimsVerificationEvent,
  type DuplicateCandidate,
  type EpistemicRelation,
  type FactSweepHistoricalRecord,
  type FrontmatterValidation,
  type OkfBundleLintReport,
  type OkfFileEntry,
  type OkfLintWarning,
  type OkfStorageBackend,
  type ParsedHeadingSection,
  parseFrontmatterFields,
  parseMarkdownSections,
  type PreparedDuplicateEntry,
  prepareDuplicateEntry,
  repairOkfFrontmatter,
  resolveConceptTypeLabel,
  resolveIndexLabels,
  runClaimsPreflight,
  serializeGeneratedProvenance,
  setOkfVerified,
  snapshotGeneratedProvenance,
  synchronizeClaimsVerification,
  synchronizeClaimSources,
  synchronizeWikiIndexes,
  validateOkfFrontmatter,
  type WikiGraph,
  type WikiNode,
} from "@okf-kb/okf-core";
import {
  type AddWorkspaceMemberInput,
  type ApiKey,
  type BatchReadItemResult,
  type BatchReadRequest,
  type BatchReadResponse,
  type ChatFeedback,
  type ChatProfileBadge,
  type CheckDiffChangedFile,
  type CheckDiffRequest,
  type CheckDiffResponse,
  type CitationTrustStatus,
  type ClaimOperation,
  type CompileJob,
  type ContextPackMatchedPage,
  type ContextPackNeighborPage,
  type ContextPackRequest,
  type ContextPackResponse,
  type CreateApiKeyInput,
  type CreateKbFaqInput,
  type CreateKnowledgeBaseInput,
  type CreateProposalInput,
  type CreateWorkspaceInput,
  type CreateWorkspaceInvitationInput,
  type DataSource,
  type DataSourceType,
  type DiffAffectedClaim,
  type DiffAffectedPage,
  type EffectiveQaProfile,
  type GroundingIssue,
  type ImportOkfBundleInput,
  type ImportOkfBundleResponse,
  type InspectedClaim,
  type KbAskStreamEvent,
  type KbCitation,
  type KbFaq,
  type KbFaqListResponse,
  type KbPlanPageEntry,
  type KbProposal,
  type KbProposalListResponse,
  type KbProposalPreflightSummary,
  type KbProposalStatus,
  type KbQaConfig,
  type KbQaProfileResponse,
  type KbReadProvenance,
  type KbReadResponse,
  type KbSearchMode,
  type KbSearchResponse,
  type KbSearchResult,
  type KnowledgeBase,
  type MoveOkfPageInput,
  type MoveOkfPageResponse,
  type OkfActorEvent,
  type OkfPage,
  type OkfPageSummary,
  type OkfSource,
  type PageClaims,
  type PageDiff,
  type PageRevision,
  type Permission,
  type RbacRole,
  RETRIEVAL_LIMITS,
  type ReviewProposalInput,
  type TransferOwnershipInput,
  type UpdateKbFaqInput,
  type UpdateKnowledgeBaseInput,
  type UpdateWorkspaceInput,
  type UsageEventKind,
  type Workspace,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceUsageSummary,
} from "@okf-kb/shared";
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
  type PaginationMeta,
  paginateItems,
  type ParsedPaginationQuery,
} from "../lib/pagination.js";
import { EmbeddingService } from "../rag/embeddings.js";
import type { SectionIndexer } from "../rag/indexer.js";
import { splitSourceText } from "../rag/splitter.js";
import {
  type AuthContext,
  type AuthPrincipal,
  type AuthService,
  authContextToPrincipal,
  DEFAULT_OWNER_USER_ID,
  type ResolvedKbPermissions,
  type ResolvedWorkspacePermissions,
} from "./auth.js";
import type {
  ClaimsService,
  InspectedPageClaimsEntry,
} from "./claims-service.js";
import {
  AppError,
  badRequest,
  conflict,
  errorMessage,
  forbidden,
  notFound,
  tooManyRequests,
} from "./errors.js";
import {
  canGrantPermissions,
  canManageRole,
  computeEffectivePermissions,
  isRoleAtMost,
} from "./permissions.js";
import type { StorageManager } from "./storage-manager.js";

export type AuthActor = AuthPrincipal | AuthContext;

function toPrincipal(actor: AuthActor): AuthPrincipal {
  if ("kind" in actor && typeof actor.kind === "string" && !("role" in actor)) {
    return actor;
  }
  return authContextToPrincipal(actor);
}

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UTF8_ENCODER = new TextEncoder();
const EXTERNAL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const KB_META_TTL_SEC = 10;
const ENABLED_FAQS_TTL_SEC = 300;

function isPreparedDuplicateEntryList(
  value: unknown,
): value is PreparedDuplicateEntry[] {
  return (
    Array.isArray(value) &&
    (value.length === 0 ||
      (typeof value[0] === "object" &&
        value[0] !== null &&
        (value[0] as { titleTokens?: unknown }).titleTokens instanceof Set))
  );
}

interface PageLifecycleMeta {
  status?: string;
  supersededBy?: string;
}

class InMemorySnapshotBackend implements OkfStorageBackend {
  private readonly files: Map<string, string>;
  private readonly dirEntries: Map<string, OkfFileEntry[]>;

  constructor(files: Map<string, string>) {
    this.files = files;
    this.dirEntries = new Map();
    const dirSets = new Map<string, Map<string, OkfFileEntry>>();
    const ensureDir = (dir: string): Map<string, OkfFileEntry> => {
      let entries = dirSets.get(dir);
      if (!entries) {
        entries = new Map();
        dirSets.set(dir, entries);
      }
      return entries;
    };
    ensureDir("/");

    for (const [virtualPath, content] of files) {
      const normalized = normalizeVirtualPath(virtualPath);
      const parts = normalized.slice(1).split("/");
      let currentDir = "/";
      for (let i = 0; i < parts.length - 1; i += 1) {
        const segment = parts[i]!;
        const childDir =
          currentDir === "/" ? `/${segment}` : `${currentDir}/${segment}`;
        ensureDir(currentDir).set(childDir, {
          path: childDir,
          isDir: true,
        });
        ensureDir(childDir);
        currentDir = childDir;
      }
      ensureDir(currentDir).set(normalized, {
        path: normalized,
        isDir: false,
        size: Buffer.byteLength(content, "utf8"),
      });
    }

    for (const [dir, entriesMap] of dirSets) {
      this.dirEntries.set(
        dir,
        Array.from(entriesMap.values()).sort((a, b) =>
          a.path.localeCompare(b.path),
        ),
      );
    }
  }

  async read(filePath: string): Promise<string> {
    const normalized = normalizeVirtualPath(filePath);
    const content = this.files.get(normalized);
    if (content === undefined) {
      throw new Error(`File not found in snapshot: ${filePath}`);
    }
    return content;
  }

  async write(): Promise<void> {
    throw new Error("InMemorySnapshotBackend is read-only.");
  }

  async delete(): Promise<void> {
    throw new Error("InMemorySnapshotBackend is read-only.");
  }

  async list(dirPath = "/"): Promise<OkfFileEntry[]> {
    const normalized = normalizeVirtualPath(dirPath);
    return this.dirEntries.get(normalized) ?? [];
  }

  async exists(filePath: string): Promise<boolean> {
    const normalized = normalizeVirtualPath(filePath);
    return this.files.has(normalized) || this.dirEntries.has(normalized);
  }

  getFile(filePath: string): string | undefined {
    return this.files.get(normalizeVirtualPath(filePath));
  }

  getMarkdownFiles(): Array<{ path: string; content: string }> {
    const out: Array<{ path: string; content: string }> = [];
    for (const [virtualPath, content] of this.files) {
      if (virtualPath.toLowerCase().endsWith(".md")) {
        out.push({ path: virtualPath.replace(/^\/+/u, ""), content });
      }
    }
    out.sort((a, b) => a.path.localeCompare(b.path));
    return out;
  }
}

function normalizeLifecycleRef(raw: string): string {
  const trimmed = raw.trim();
  const wikiMatch = /^\[\[([^\]]+)\]\]$/u.exec(trimmed);
  if (!wikiMatch) return trimmed;
  const withoutAlias = (wikiMatch[1] ?? "").split(/\\?\|/u, 1)[0] ?? "";
  return (withoutAlias.split("#", 1)[0] ?? "").trim();
}

function readLifecycleRefList(value: unknown): string[] {
  if (typeof value === "string") {
    const normalized = normalizeLifecycleRef(value);
    return normalized ? [normalized] : [];
  }
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => normalizeLifecycleRef(item))
      .filter((item) => item.length > 0);
  }
  return [];
}

async function extractPageLifecycleMeta(
  markdown: string,
  cleanPath: string,
  nodeId: string,
  existsCheck: (virtualPath: string) => Promise<boolean>,
): Promise<PageLifecycleMeta> {
  const fields = parseFrontmatterFields(markdown) ?? {};
  const status =
    typeof fields.status === "string" && fields.status.trim()
      ? fields.status.trim()
      : undefined;
  const supersededByRefs = [
    ...readLifecycleRefList(fields.superseded_by),
    ...readLifecycleRefList(fields["x-kc-superseded_by"]),
    ...readLifecycleRefList(fields["x-kc-superseded-by"]),
  ];
  let supersededBy = supersededByRefs[0];
  if (supersededByRefs.length > 0) {
    const fileDir = path.posix.dirname(`/${cleanPath}`);
    for (const rawRef of supersededByRefs) {
      const trimmed = rawRef.trim();
      if (!trimmed || EXTERNAL_SCHEME_RE.test(trimmed)) continue;
      const withoutFragment =
        trimmed.split("#", 1)[0]?.split("?", 1)[0]?.trim() ?? "";
      if (!withoutFragment) continue;
      let decoded: string;
      try {
        decoded = decodeURIComponent(withoutFragment);
      } catch {
        decoded = withoutFragment;
      }
      const resolvedTarget = decoded.startsWith("/")
        ? path.posix.normalize(decoded)
        : path.posix.resolve(fileDir, decoded);
      const relativeId = resolvedTarget
        .replace(/^\/+/u, "")
        .replace(/\.md$/iu, "");
      if (
        relativeId &&
        relativeId !== nodeId &&
        (await existsCheck(`${relativeId}.md`))
      ) {
        supersededBy = relativeId;
        break;
      }
      const rootId = decoded.replace(/^\/+/u, "").replace(/\.md$/iu, "");
      if (
        rootId &&
        rootId !== nodeId &&
        rootId !== relativeId &&
        (await existsCheck(`${rootId}.md`))
      ) {
        supersededBy = rootId;
        break;
      }
    }
  }
  return {
    ...(status ? { status } : {}),
    ...(supersededBy ? { supersededBy } : {}),
  };
}

const ROLE_TO_KB_PERMISSION: Record<RbacRole, Permission> = {
  viewer: "kb:read",
  editor: "kb:update",
  admin: "kb:delete",
  owner: "workspace:delete",
};

export interface IngestSourceParams {
  type: DataSourceType;
  name: string;
  uri?: string;
  filename?: string;
  content?: string;
  contentBase64?: string;
  rawBytes?: Uint8Array;
  mimeType?: string;
  config?: Record<string, unknown>;
}

export interface TriggerCompileParams {
  mode?: "full" | "incremental" | "init" | "update";
  force?: boolean;
  language?: string;
  compilerMode?: "auto" | "claude-agent-sdk" | "fallback";
  type?: CompileJob["type"];
  instructions?: string;
  maxPages?: number;
  sourceIds?: string[];
  resumeJobId?: string;
}

export class PageVersionConflictError extends Error {
  readonly status: 412 | 409;
  readonly currentVersionHash: string | null;

  constructor(
    status: 412 | 409,
    message: string,
    currentVersionHash: string | null,
  ) {
    super(message);
    this.name = "PageVersionConflictError";
    this.status = status;
    this.currentVersionHash = currentVersionHash;
  }
}

export class ProposalRequiredError extends Error {
  readonly status = 409 as const;
  readonly code = "proposal_required" as const;
  readonly path: string;

  constructor(kbId: string, pagePath: string) {
    super(
      `Page "${pagePath}" is protected (stable or verified). Submit changes via POST /api/v1/kbs/${kbId}/proposals or MCP tool kb_propose_page.`,
    );
    this.name = "ProposalRequiredError";
    this.path = pagePath;
  }
}

export interface SearchParams {
  workspaceId?: string;
  kbId?: string;
  kbIds?: string[];
  query: string;
  paths?: string[];
  limit?: number;
  mode?: KbSearchMode;
}

export interface AskParams {
  workspaceId?: string;
  kbId?: string;
  kbIds?: string[];
  question: string;
  maxTurns?: number;
  mode?: "auto" | "claude-agent-sdk" | "fallback";
  history?: KbQaMessage[];
}

export interface WorkspaceKbStats {
  pageCount: number;
  sourceCount: number;
  claimIssueCount: number;
  lastJobStatus: string | null;
  lastCompiledAt: string | null;
}

export interface WorkspaceKbOverviewItem extends KnowledgeBase {
  stats: WorkspaceKbStats;
}

export interface WorkspaceOverview {
  workspace: Workspace;
  summary: {
    kbCount: number;
    totalSources: number;
    totalPages: number;
    totalClaimIssues: number;
    memberCount: number;
    apiKeyCount: number;
  };
  kbs: WorkspaceKbOverviewItem[];
}

export interface CheckDuplicatePagesInput {
  path?: string;
  title: string;
  markdown: string;
  threshold?: number;
  limit?: number;
}

export interface CheckDuplicatePagesResponse {
  kbId: string;
  hasDuplicates: boolean;
  candidates: DuplicateCandidate[];
}

export interface FactSweepInput {
  targetPath: string;
  staleClaim: string;
  newFact: string;
  applyAsProposals?: boolean;
  summary?: string;
}

export interface FactSweepPlannedEdit {
  path: string;
  classification: "authoritative" | "restatement";
  matchCount: number;
  baseVersionHash?: string;
  diffText: string;
}

export interface FactSweepCreatedProposal extends KbProposal {
  classification: "authoritative" | "restatement";
}

export interface FactSweepResponse {
  kbId: string;
  applied: boolean;
  targetPath: string;
  targetTitle: string;
  staleClaim: string;
  newFact: string;
  totalScanned: number;
  totalAffected: number;
  authoritative: FactSweepPlannedEdit | null;
  restatements: FactSweepPlannedEdit[];
  plannedEdits: FactSweepPlannedEdit[];
  historicalPreserved: FactSweepHistoricalRecord[];
  createdProposals: FactSweepCreatedProposal[];
}

export interface CreateFaqFromFeedbackInput {
  feedbackId: string;
  question?: string;
  answer: string;
  similarQuestions?: string[];
  sourcePage?: string;
  tags?: string[];
  resolveFeedback?: boolean;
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
  private readonly logger: Logger;
  private readonly metrics?: MetricsRegistry;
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
      deps.embeddingService ??
      new EmbeddingService({
        embeddingProvider: deps.config.embeddingProvider,
        embeddingApiUrl: deps.config.embeddingApiUrl,
        embeddingApiKey: deps.config.embeddingApiKey,
        embeddingModel: deps.config.embeddingModel,
        embeddingDimensions: deps.config.embeddingDimensions,
        rerankApiUrl: deps.config.rerankApiUrl,
        rerankApiKey: deps.config.rerankApiKey,
        rerankModel: deps.config.rerankModel,
      });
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

  async getKbVersionTag(kb: KnowledgeBase): Promise<string> {
    const headSha = await this.storageManager.getCachedHeadSha(kb.id);
    return `${headSha}:${kb.updatedAt}`;
  }

  async computeKbEtag(
    auth: AuthActor,
    kbId: string,
    ...qualifiers: readonly string[]
  ): Promise<{ kb: KnowledgeBase; versionTag: string; etag: string }> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const versionTag = await this.getKbVersionTag(kb);
    const etag = makeStrongEtag(kb.id, versionTag, ...qualifiers);
    return { kb, versionTag, etag };
  }

  async getOrSetJsonBytes(
    endpoint: string,
    kbId: string,
    versionTag: string,
    queryKey: string,
    loader: () => Promise<unknown>,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const cacheKey = `json:${endpoint}:${kbId}:${versionTag}:${queryKey}`;
    const cached = await this.cache.get<unknown>(cacheKey);
    if (cached instanceof Uint8Array) {
      return cached as Uint8Array<ArrayBuffer>;
    }
    const encoded = await this.cache.getOrSet(cacheKey, async () => {
      const payload = await loader();
      return UTF8_ENCODER.encode(
        JSON.stringify(payload),
      ) as Uint8Array<ArrayBuffer>;
    });
    if (encoded instanceof Uint8Array) {
      return encoded as Uint8Array<ArrayBuffer>;
    }
    const payload = await loader();
    const fresh = UTF8_ENCODER.encode(
      JSON.stringify(payload),
    ) as Uint8Array<ArrayBuffer>;
    await this.cache.set(cacheKey, fresh);
    return fresh;
  }

  private async getCachedKnowledgeBase(
    kbId: string,
  ): Promise<KnowledgeBase | null> {
    const cacheKey = `kb:meta:${kbId}`;
    const cached = await this.cache.get<KnowledgeBase>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const kb = await this.db.getKnowledgeBase(kbId);
    if (kb) {
      await this.cache.set(cacheKey, kb, KB_META_TTL_SEC);
    }
    return kb;
  }

  private async getCachedWorkspaceKnowledgeBases(
    workspaceId: string,
  ): Promise<KnowledgeBase[]> {
    return this.cache.getOrSet(
      `ws:kbs:${workspaceId}`,
      () => this.db.listKnowledgeBases(workspaceId),
      KB_META_TTL_SEC,
    );
  }

  private async getCachedAllKnowledgeBases(): Promise<KnowledgeBase[]> {
    return this.cache.getOrSet(
      "ws:kbs:__all__",
      () => this.db.listKnowledgeBases(),
      KB_META_TTL_SEC,
    );
  }

  private async invalidateKbMetaCache(
    kbId: string,
    workspaceId?: string,
  ): Promise<void> {
    await this.cache.delete(`kb:meta:${kbId}`);
    await this.cache.delete("ws:kbs:__all__");
    if (workspaceId) {
      await this.cache.delete(`ws:kbs:${workspaceId}`);
    }
  }

  private async getCachedEnabledFaqsForKbs(
    kbIds: readonly string[],
  ): Promise<KbFaq[]> {
    if (kbIds.length === 0) return [];
    if (kbIds.length === 1) {
      const kbId = kbIds[0]!;
      return this.cache.getOrSet(
        `faqs:enabled:${kbId}`,
        () => this.db.listEnabledKbFaqsForSearch([kbId]),
        ENABLED_FAQS_TTL_SEC,
      );
    }
    const lists = await Promise.all(
      kbIds.map((kbId) =>
        this.cache.getOrSet(
          `faqs:enabled:${kbId}`,
          () => this.db.listEnabledKbFaqsForSearch([kbId]),
          ENABLED_FAQS_TTL_SEC,
        ),
      ),
    );
    return lists.flat();
  }

  setOnLocalJobQueued(handler: () => void): void {
    this.onLocalJobQueued = handler;
  }

  async recordUsageBestEffort(
    workspaceId: string,
    kbId: string | null | undefined,
    kind: UsageEventKind,
    inputTokens: number,
    outputTokens: number,
    model?: string | null,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    const safeInput = Math.max(0, Math.round(inputTokens));
    const safeOutput = Math.max(0, Math.round(outputTokens));
    const totalTokens = safeInput + safeOutput;
    this.metrics?.recordTokens(kind, totalTokens);
    await this.db
      .recordUsageEvent({
        id: `usg_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
        workspaceId,
        kbId: kbId ?? null,
        kind,
        model: model ?? null,
        inputTokens: safeInput,
        outputTokens: safeOutput,
        totalTokens,
        metadata,
        createdAt: new Date().toISOString(),
      })
      .catch(() => undefined);
  }

  async assertWorkspaceTokenQuota(workspaceId: string): Promise<void> {
    const monthlyQuotaTokens = this.config.workspaceMonthlyTokenQuota;
    if (monthlyQuotaTokens <= 0) return;
    const sinceIso = new Date(
      Date.now() - 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const summary = await this.db.getWorkspaceUsageSummary({
      workspaceId,
      sinceIso,
      periodDays: 30,
      monthlyQuotaTokens,
    });
    if (summary.quotaExceeded) {
      throw tooManyRequests("Workspace monthly token quota exceeded");
    }
  }

  async getWorkspaceUsage(
    auth: AuthActor,
    workspaceId: string,
    days?: number,
  ): Promise<WorkspaceUsageSummary> {
    await this.authService.assertWorkspacePermission(
      auth,
      workspaceId,
      "kb:read",
    );
    const workspace = await this.db.getWorkspace(workspaceId);
    if (!workspace) {
      throw notFound(`Workspace "${workspaceId}" not found.`);
    }
    const periodDays = Math.min(365, Math.max(1, Math.trunc(days ?? 30)));
    const sinceIso = new Date(
      Date.now() - periodDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    return this.db.getWorkspaceUsageSummary({
      workspaceId,
      sinceIso,
      periodDays,
      monthlyQuotaTokens: this.config.workspaceMonthlyTokenQuota,
    });
  }

  private assertKbPageLimit(kb: KnowledgeBase, pageExists: boolean): void {
    if (this.config.kbMaxPages <= 0 || pageExists) return;
    const currentCount = kb.pageCount ?? 0;
    if (currentCount >= this.config.kbMaxPages) {
      throw new AppError(
        422,
        "unprocessable_entity",
        "Knowledge base page limit reached",
        {
          kbId: kb.id,
          pageCount: currentCount,
          maxPages: this.config.kbMaxPages,
        },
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
  ): Promise<KbFaqListResponse> {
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
    input: CreateKbFaqInput,
  ): Promise<{ faq: KbFaq }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const principal = toPrincipal(auth);
    const now = new Date().toISOString();
    const faq: KbFaq = {
      id: `faq_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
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
      createdBy:
        principal.email ?? principal.userId ?? principal.actorName ?? null,
      createdAt: now,
      updatedAt: now,
    };
    const created = await this.db.createKbFaq(faq);
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "faq.create",
      "kb_faq",
      created.id,
      { kbId: kb.id, question: created.question },
      resolved,
    );
    return { faq: created };
  }

  async updateFaq(
    auth: AuthActor,
    kbId: string,
    faqId: string,
    input: UpdateKbFaqInput,
  ): Promise<{ faq: KbFaq }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const patch: Partial<KbFaq> = {
      updatedAt: new Date().toISOString(),
      ...(input.question !== undefined
        ? { question: input.question.trim() }
        : {}),
      ...(input.similarQuestions !== undefined
        ? {
            similarQuestions: input.similarQuestions
              .map((q) => q.trim())
              .filter(Boolean),
          }
        : {}),
      ...(input.answer !== undefined ? { answer: input.answer.trim() } : {}),
      ...(input.sourcePage !== undefined
        ? { sourcePage: input.sourcePage ? input.sourcePage.trim() : null }
        : {}),
      ...(input.tags !== undefined
        ? { tags: input.tags.map((t) => t.trim()).filter(Boolean) }
        : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    };
    const updated = await this.db.updateKbFaq(kbId, faqId, patch);
    if (!updated) {
      throw notFound(`FAQ "${faqId}" not found.`);
    }
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "faq.update",
      "kb_faq",
      faqId,
      { kbId, fields: Object.keys(input) },
      resolved,
    );
    return { faq: updated };
  }

  async deleteFaq(
    auth: AuthActor,
    kbId: string,
    faqId: string,
  ): Promise<{ deleted: true }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const deleted = await this.db.deleteKbFaq(kbId, faqId);
    if (!deleted) {
      throw notFound(`FAQ "${faqId}" not found.`);
    }
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "faq.delete",
      "kb_faq",
      faqId,
      { kbId },
      resolved,
    );
    return { deleted: true };
  }

  async createFaqFromFeedback(
    auth: AuthActor,
    kbId: string,
    input: CreateFaqFromFeedbackInput,
  ): Promise<{ faq: KbFaq; feedback: ChatFeedback }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const feedback = await this.db.getChatFeedbackById(input.feedbackId);
    if (
      !feedback ||
      feedback.workspaceId !== kb.workspaceId ||
      (feedback.targetKbId && feedback.targetKbId !== kb.id)
    ) {
      throw notFound(
        `Feedback "${input.feedbackId}" not found in knowledge base "${kbId}".`,
      );
    }

    let question = input.question?.trim() ?? "";
    if (!question) {
      const [message, sessionMessages, session] = await Promise.all([
        this.db.getChatMessage(feedback.messageId),
        this.db.listChatMessages(feedback.sessionId),
        this.db.getChatSession(feedback.sessionId),
      ]);
      if (message?.parentMessageId) {
        const parent = sessionMessages.find(
          (item) => item.id === message.parentMessageId,
        );
        if (parent?.plainText?.trim()) {
          question = parent.plainText.trim();
        }
      }
      if (!question) {
        const msgIdx = sessionMessages.findIndex(
          (item) => item.id === feedback.messageId,
        );
        const searchPool =
          msgIdx > 0 ? sessionMessages.slice(0, msgIdx) : sessionMessages;
        const nearestUser = [...searchPool]
          .reverse()
          .find(
            (item) => item.role === "user" && item.plainText.trim().length > 0,
          );
        if (nearestUser) {
          question = nearestUser.plainText.trim();
        }
      }
      if (!question && session?.title?.trim()) {
        question = session.title.trim();
      }
    }

    if (!question) {
      throw badRequest(
        "Unable to infer question from feedback; provide 'question' explicitly.",
      );
    }

    const { faq } = await this.createFaq(auth, kbId, {
      question,
      answer: input.answer,
      similarQuestions: input.similarQuestions,
      sourcePage: input.sourcePage ?? feedback.targetPage ?? undefined,
      tags: input.tags ?? feedback.tags,
    });
    await this.cache.delete(`faqs:enabled:${kbId}`);

    let updatedFeedback: ChatFeedback = feedback;
    if (input.resolveFeedback !== false) {
      const now = new Date().toISOString();
      const noteSuffix = `Resolved via FAQ ${faq.id}`;
      const nextComment = feedback.comment?.trim()
        ? `${feedback.comment.trim()} (${noteSuffix})`
        : noteSuffix;
      const persisted = await this.db.updateChatFeedbackGovernance(
        feedback.targetKbId ?? kb.id,
        feedback.id,
        {
          governanceStatus: "resolved",
          comment: nextComment,
          updatedAt: now,
        },
      );
      if (persisted) {
        updatedFeedback = persisted;
      } else {
        updatedFeedback = await this.db.upsertChatFeedback({
          ...feedback,
          targetKbId: feedback.targetKbId ?? kb.id,
          governanceStatus: "resolved",
          comment: nextComment,
          updatedAt: now,
        });
      }
    }

    return { faq, feedback: updatedFeedback };
  }

  private async recordAudit(
    auth: AuthActor,
    workspaceId: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    metadata: Record<string, unknown> = {},
    resolved?: ResolvedWorkspacePermissions,
  ): Promise<void> {
    const principal = toPrincipal(auth);
    const traceCtx = getRequestContext();
    const actorRole: RbacRole =
      resolved?.role ??
      principal.scopedRole ??
      (principal.systemRole === "platform_admin" ? "owner" : "viewer");
    const finalMetadata = resolved?.platformAdminOverride
      ? { ...metadata, platformAdminOverride: true }
      : metadata;
    const entry: AuditLogRecord = {
      id: `aud_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId,
      actorKeyId: principal.apiKeyId ?? null,
      actorUserId: principal.userId ?? null,
      actorEmail: principal.email ?? null,
      authType: principal.kind,
      actorRole,
      action,
      resourceType,
      resourceId,
      requestId: principal.requestId ?? traceCtx?.requestId ?? null,
      traceId: principal.traceId ?? traceCtx?.traceId ?? null,
      metadata: finalMetadata,
      createdAt: new Date().toISOString(),
    };
    await this.db.createAuditLog(entry);
  }

  async listAuditLogs(
    auth: AuthActor,
    wsId: string,
    limit = 50,
  ): Promise<AuditLogRecord[]> {
    await this.authService.assertWorkspacePermission(auth, wsId, "audit:read");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    return this.db.listAuditLogs(wsId, limit);
  }

  async listAuditLogsPaginated(
    auth: AuthActor,
    wsId: string,
    query: ParsedPaginationQuery,
  ): Promise<{ logs: AuditLogRecord[]; pagination: PaginationMeta }> {
    await this.authService.assertWorkspacePermission(auth, wsId, "audit:read");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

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
      filterText: (entry) =>
        [
          entry.action,
          entry.resourceType,
          entry.resourceId ?? "",
          entry.actorRole,
          entry.actorEmail ?? "",
          entry.authType ?? "",
          entry.requestId ?? "",
          entry.traceId ?? "",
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

  async listWorkspaces(auth: AuthActor): Promise<Workspace[]> {
    const principal = toPrincipal(auth);
    if (
      principal.kind === "dev_fallback" ||
      principal.kind === "system" ||
      principal.isGlobalDev ||
      (principal.kind === "session" &&
        principal.systemRole === "platform_admin")
    ) {
      return this.db.listWorkspaces();
    }
    if (principal.kind === "session") {
      if (!principal.userId) return [];
      const memberships = await this.db.listUserWorkspaces(principal.userId);
      return memberships.map((item) => item.workspace);
    }
    if (!principal.scopedWorkspaceId) return [];
    const workspace = await this.db.getWorkspace(principal.scopedWorkspaceId);
    return workspace ? [workspace] : [];
  }

  async createWorkspace(
    auth: AuthActor,
    input: CreateWorkspaceInput,
  ): Promise<Workspace> {
    const principal = toPrincipal(auth);
    const allowed =
      principal.kind === "dev_fallback" ||
      principal.kind === "system" ||
      principal.isGlobalDev ||
      (principal.kind === "session" &&
        (principal.systemRole === "platform_admin" ||
          this.config.allowUserWorkspaceCreate));
    if (!allowed) {
      throw forbidden(
        principal.kind === "api_key"
          ? "Workspace-scoped API keys cannot create new workspaces."
          : "Workspace creation is restricted to platform administrators.",
      );
    }

    const slug = input.slug ?? slugify(input.name, "workspace");
    const existing = await this.db.getWorkspaceBySlug(slug);
    if (existing) {
      throw conflict(`Workspace slug "${slug}" already exists.`);
    }
    const now = new Date().toISOString();
    const workspace: Workspace = {
      id: `ws_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      slug,
      name: input.name,
      ...(input.description ? { description: input.description } : {}),
      createdAt: now,
      updatedAt: now,
    };
    const ownerMember: WorkspaceMember = {
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: workspace.id,
      userId: principal.userId ?? DEFAULT_OWNER_USER_ID,
      email: principal.email ?? "owner@okf-kb.local",
      name: principal.actorName,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    };
    await this.db.createWorkspaceWithOwner(workspace, ownerMember);
    await this.recordAudit(
      principal,
      workspace.id,
      "workspace.create",
      "workspace",
      workspace.id,
      { slug: workspace.slug, name: workspace.name },
      {
        role: "owner",
        permissions: computeEffectivePermissions("owner", null),
        platformAdminOverride: false,
      },
    );
    return workspace;
  }

  async updateWorkspace(
    auth: AuthActor,
    wsId: string,
    input: UpdateWorkspaceInput,
  ): Promise<Workspace> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "workspace:update",
    );
    const updated = await this.db.updateWorkspace(wsId, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw notFound(`Workspace "${wsId}" not found.`);
    await this.recordAudit(
      auth,
      wsId,
      "workspace.update",
      "workspace",
      wsId,
      { fields: Object.keys(input) },
      resolved,
    );
    return updated;
  }

  async deleteWorkspace(auth: AuthActor, wsId: string): Promise<void> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "workspace:delete",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const kbs = await this.db.listKnowledgeBases(wsId);
    for (const kb of kbs) {
      await this.db.deleteKbSections(kb.id);
      await this.storageManager.removeKbStorage(kb.id);
      await this.cache.delete(`faqs:enabled:${kb.id}`);
      await this.invalidateKbMetaCache(kb.id, wsId);
    }

    const deleted = await this.db.deleteWorkspace(wsId);
    if (!deleted) throw notFound(`Workspace "${wsId}" not found.`);
    await this.cache.delete(`ws:kbs:${wsId}`);
    await this.cache.delete("ws:kbs:__all__");

    const principal = toPrincipal(auth);
    this.logger.info("workspace.delete", {
      workspaceId: wsId,
      slug: workspace.slug,
      kbCount: kbs.length,
      actorUserId: principal.userId ?? null,
      actorEmail: principal.email ?? null,
      actorKeyId: principal.apiKeyId ?? null,
      authType: principal.kind,
      platformAdminOverride: resolved.platformAdminOverride,
    });
  }

  async transferWorkspaceOwnership(
    auth: AuthActor,
    wsId: string,
    input: TransferOwnershipInput,
  ): Promise<WorkspaceMember[]> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "workspace:transfer",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const principal = toPrincipal(auth);
    let callerMember = principal.userId
      ? await this.db.getWorkspaceMemberByUserId(wsId, principal.userId)
      : null;
    if (!callerMember && principal.isGlobalDev) {
      callerMember = await this.db.getWorkspaceMemberByUserId(
        wsId,
        DEFAULT_OWNER_USER_ID,
      );
    }
    if (!callerMember || callerMember.role !== "owner") {
      throw forbidden(
        "Only an existing workspace owner member can transfer ownership.",
      );
    }

    const demoteSelfTo = input.demoteSelfTo ?? "admin";
    const members = await this.db.transferWorkspaceOwnership(
      wsId,
      callerMember.id,
      input.targetMemberId,
      demoteSelfTo,
      new Date().toISOString(),
    );

    await this.recordAudit(
      auth,
      wsId,
      "workspace.transfer_ownership",
      "workspace",
      wsId,
      {
        fromMemberId: callerMember.id,
        targetMemberId: input.targetMemberId,
        demoteSelfTo,
      },
      resolved,
    );
    return members;
  }

  async getWorkspaceWithMembers(
    auth: AuthActor,
    wsId: string,
  ): Promise<{ workspace: Workspace; members: WorkspaceMember[] }> {
    await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "workspace:read",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    const members = await this.db.listWorkspaceMembers(wsId);
    return { workspace, members };
  }

  private trackPageClaimsCacheKey(kbId: string, key: string): void {
    let keys = this.pageClaimsCacheKeys.get(kbId);
    if (!keys) {
      keys = new Set<string>();
      this.pageClaimsCacheKeys.set(kbId, keys);
    }
    if (keys.size > 512) {
      const oldest = keys.values().next().value;
      if (oldest) keys.delete(oldest);
    }
    keys.add(key);
  }

  private async invalidatePageClaimsCache(
    kbId: string,
    page?: string,
  ): Promise<void> {
    const keys = this.pageClaimsCacheKeys.get(kbId);
    if (keys && keys.size > 0) {
      const prefix = page
        ? `page-claims:${kbId}:${page}:`
        : `page-claims:${kbId}:`;
      const toDelete = [...keys].filter((k) => k.startsWith(prefix));
      for (const key of toDelete) {
        keys.delete(key);
        await this.cache.delete(key);
      }
      if (keys.size === 0) {
        this.pageClaimsCacheKeys.delete(kbId);
      }
    }
    await this.invalidateQaProfileCache(kbId);
  }

  private trackQaProfileCacheKey(kbId: string, key: string): void {
    let keys = this.qaProfileCacheKeys.get(kbId);
    if (!keys) {
      keys = new Set<string>();
      this.qaProfileCacheKeys.set(kbId, keys);
    }
    if (keys.size > 64) {
      const oldest = keys.values().next().value;
      if (oldest) keys.delete(oldest);
    }
    keys.add(key);
  }

  async invalidateQaProfileCache(kbId: string): Promise<void> {
    const keys = this.qaProfileCacheKeys.get(kbId);
    if (!keys || keys.size === 0) return;
    for (const key of keys) {
      await this.cache.delete(key);
    }
    this.qaProfileCacheKeys.delete(kbId);
  }

  private async getCachedPageClaims(
    kbId: string,
    relative: string,
    versionHash: string,
  ): Promise<{ claims: InspectedClaim[]; issues: GroundingIssue[] }> {
    const claimsUpdatedAt = await this.db.getPageClaimsUpdatedAt(
      kbId,
      relative,
    );
    if (!claimsUpdatedAt) {
      return { claims: [], issues: [] };
    }
    const sourcesDigest = await this.db.getKbSourcesDigest(kbId);
    const cacheKey = `page-claims:${kbId}:${relative}:${versionHash}:${sourcesDigest}:${claimsUpdatedAt}`;
    this.trackPageClaimsCacheKey(kbId, cacheKey);
    return this.cache.getOrSet(cacheKey, () =>
      this.claimsService.inspectPageClaims(kbId, relative),
    );
  }

  async getWorkspaceOverview(
    auth: AuthActor,
    wsId: string,
  ): Promise<WorkspaceOverview> {
    await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "workspace:read",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const principal = toPrincipal(auth);
    const [allKbs, members, apiKeys, aggregates] = await Promise.all([
      this.db.listKnowledgeBases(wsId),
      this.db.listWorkspaceMembers(wsId),
      this.db.listApiKeys(wsId),
      this.db.getWorkspaceKbAggregates(wsId),
    ]);
    const allowSet =
      principal.allowedKbIds != null ? new Set(principal.allowedKbIds) : null;
    const kbs = allowSet ? allKbs.filter((kb) => allowSet.has(kb.id)) : allKbs;

    const kbItems: WorkspaceKbOverviewItem[] = await Promise.all(
      kbs.map(async (kb) => {
        const agg = aggregates.get(kb.id);
        let claimIssueCount = 0;
        if (agg && agg.claimsPageCount > 0) {
          const versionTag = await this.getKbVersionTag(kb);
          claimIssueCount = await this.cache.getOrSet(
            `claims-issues-count:${kb.id}:${versionTag}:${agg.sourcesDigest}:${agg.claimsDigest}`,
            async () => {
              const inspected = await this.claimsService.inspectKbClaims(kb.id);
              return inspected.issues.length;
            },
          );
        }

        const pageCount = kb.pageCount ?? 0;
        const sourceCount = agg?.sourceCount ?? 0;

        return {
          ...kb,
          pageCount,
          stats: {
            pageCount,
            sourceCount,
            claimIssueCount,
            lastJobStatus: agg?.lastJobStatus ?? null,
            lastCompiledAt: agg?.lastCompiledAt ?? null,
          },
        };
      }),
    );

    const summary = {
      kbCount: kbItems.length,
      totalSources: kbItems.reduce(
        (sum, item) => sum + item.stats.sourceCount,
        0,
      ),
      totalPages: kbItems.reduce((sum, item) => sum + item.stats.pageCount, 0),
      totalClaimIssues: kbItems.reduce(
        (sum, item) => sum + item.stats.claimIssueCount,
        0,
      ),
      memberCount: members.length,
      apiKeyCount: apiKeys.length,
    };

    return {
      workspace,
      summary,
      kbs: kbItems,
    };
  }

  async listWorkspaceInvitations(
    auth: AuthActor,
    wsId: string,
  ): Promise<WorkspaceInvitation[]> {
    await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    return this.db.listWorkspaceInvitations(wsId);
  }

  async createWorkspaceInvitation(
    auth: AuthActor,
    wsId: string,
    input: CreateWorkspaceInvitationInput,
  ): Promise<{ invitation: WorkspaceInvitation; inviteUrl: string }> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    if (!isRoleAtMost(input.role, resolved.role)) {
      throw forbidden(
        `Cannot invite a member with role "${input.role}" exceeding your own role "${resolved.role}".`,
      );
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    const existingMembers = await this.db.listWorkspaceMembers(wsId);
    if (
      existingMembers.some(
        (member) => member.email.trim().toLowerCase() === normalizedEmail,
      )
    ) {
      throw conflict("User is already a member of this workspace.");
    }

    const principal = toPrincipal(auth);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + INVITATION_TTL_MS).toISOString();
    const { rawToken, tokenHash } = this.authService.createInvitationToken();

    const invitation: WorkspaceInvitation = {
      id: `inv_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: wsId,
      email: normalizedEmail,
      role: input.role,
      invitedByUserId: principal.userId ?? null,
      expiresAt,
      acceptedAt: null,
      revokedAt: null,
      createdAt: nowIso,
    };

    const created = await this.db.createWorkspaceInvitation({
      invitation,
      tokenHash,
    });
    const inviteUrl = `/invite/${rawToken}`;

    await this.recordAudit(
      auth,
      wsId,
      "member.invite_create",
      "workspace_invitation",
      created.id,
      {
        email: created.email,
        role: created.role,
        expiresAt: created.expiresAt,
      },
      resolved,
    );
    return { invitation: created, inviteUrl };
  }

  async revokeWorkspaceInvitation(
    auth: AuthActor,
    wsId: string,
    inviteId: string,
  ): Promise<void> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const existing = await this.db.getWorkspaceInvitationById(wsId, inviteId);
    if (!existing) throw notFound(`Invitation "${inviteId}" not found.`);
    if (!isRoleAtMost(existing.role, resolved.role)) {
      throw forbidden(
        `Cannot revoke invitation with role "${existing.role}" exceeding your own role "${resolved.role}".`,
      );
    }
    const revoked = await this.db.revokeWorkspaceInvitation(
      wsId,
      inviteId,
      new Date().toISOString(),
    );
    if (!revoked) {
      throw conflict("Invitation is already accepted or revoked.");
    }
    await this.recordAudit(
      auth,
      wsId,
      "member.invite_revoke",
      "workspace_invitation",
      inviteId,
      { email: existing.email, role: existing.role },
      resolved,
    );
  }

  async addWorkspaceMember(
    auth: AuthActor,
    wsId: string,
    input: AddWorkspaceMemberInput,
  ): Promise<WorkspaceMember> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    if (!isRoleAtMost(input.role, resolved.role)) {
      throw forbidden(
        `Cannot assign role "${input.role}" exceeding your own role "${resolved.role}".`,
      );
    }
    const normalizedEmail = input.email.trim().toLowerCase();
    const existingMembers = await this.db.listWorkspaceMembers(wsId);
    if (
      existingMembers.some(
        (member) =>
          member.email.trim().toLowerCase() === normalizedEmail ||
          (input.userId !== undefined && member.userId === input.userId),
      )
    ) {
      throw conflict("User is already a member of this workspace.");
    }
    const now = new Date().toISOString();
    const member: WorkspaceMember = {
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: wsId,
      userId:
        input.userId ?? `user_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      email: normalizedEmail,
      ...(input.name ? { name: input.name } : {}),
      role: input.role,
      createdAt: now,
      updatedAt: now,
    };
    const created = await this.db.createWorkspaceMember(member);
    await this.recordAudit(
      auth,
      wsId,
      "member.add",
      "workspace_member",
      created.id,
      { email: created.email, role: created.role },
      resolved,
    );
    return created;
  }

  async updateWorkspaceMemberRole(
    auth: AuthActor,
    wsId: string,
    memberId: string,
    role: RbacRole,
  ): Promise<WorkspaceMember> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const target = await this.db.getWorkspaceMember(wsId, memberId);
    if (!target) throw notFound(`Member "${memberId}" not found.`);
    if (!canManageRole(resolved.role, target.role, role)) {
      throw forbidden(
        `Cannot change role from "${target.role}" to "${role}" with your role "${resolved.role}".`,
      );
    }
    const updated = await this.db.updateWorkspaceMemberRoleSafe(
      wsId,
      memberId,
      role,
      new Date().toISOString(),
    );
    if (!updated) throw notFound(`Member "${memberId}" not found.`);
    await this.recordAudit(
      auth,
      wsId,
      "member.role_update",
      "workspace_member",
      updated.id,
      { email: updated.email, previousRole: target.role, role: updated.role },
      resolved,
    );
    return updated;
  }

  async removeWorkspaceMember(
    auth: AuthActor,
    wsId: string,
    memberId: string,
  ): Promise<void> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "member:manage",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    const target = await this.db.getWorkspaceMember(wsId, memberId);
    if (!target) throw notFound(`Member "${memberId}" not found.`);
    if (!canManageRole(resolved.role, target.role)) {
      throw forbidden(
        `Cannot remove member with role "${target.role}" exceeding your own role "${resolved.role}".`,
      );
    }

    const deleted = await this.db.deleteWorkspaceMemberSafe(wsId, memberId);
    if (!deleted) throw notFound(`Member "${memberId}" not found.`);

    await this.recordAudit(
      auth,
      wsId,
      "member.remove",
      "workspace_member",
      target.id,
      { email: target.email, role: target.role },
      resolved,
    );
  }

  async listApiKeys(auth: AuthActor, wsId: string): Promise<ApiKey[]> {
    await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "apikey:manage",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    return this.db.listApiKeys(wsId);
  }

  async createApiKey(
    auth: AuthActor,
    wsId: string,
    input: CreateApiKeyInput,
  ): Promise<{ apiKey: ApiKey; secretKey: string }> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "apikey:manage",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const principal = toPrincipal(auth);
    const targetRole = input.role ?? "editor";
    if (!isRoleAtMost(targetRole, resolved.role)) {
      throw forbidden(
        `Cannot create API key with role "${targetRole}" exceeding your own role "${resolved.role}".`,
      );
    }

    const normalizedScopes = input.scopes
      ? Array.from(new Set(input.scopes))
      : undefined;
    const targetPermissions = computeEffectivePermissions(
      targetRole,
      normalizedScopes ?? null,
    );
    if (!canGrantPermissions(resolved.permissions, targetPermissions)) {
      throw forbidden(
        "Cannot create API key with permissions exceeding your own effective permissions.",
      );
    }

    let normalizedAllowedKbIds: string[] | undefined;
    if (input.allowedKbIds !== undefined) {
      normalizedAllowedKbIds = Array.from(new Set(input.allowedKbIds));
      if (principal.allowedKbIds != null) {
        const callerKbSet = new Set(principal.allowedKbIds);
        for (const kbId of normalizedAllowedKbIds) {
          if (!callerKbSet.has(kbId)) {
            throw forbidden(
              `Cannot grant access to knowledge base "${kbId}" outside your own allowlist.`,
            );
          }
        }
      }
      if (normalizedAllowedKbIds.length > 0) {
        const workspaceKbs = await this.db.listKnowledgeBases(wsId);
        const workspaceKbIds = new Set(workspaceKbs.map((kb) => kb.id));
        for (const kbId of normalizedAllowedKbIds) {
          if (!workspaceKbIds.has(kbId)) {
            throw badRequest(
              `Knowledge base "${kbId}" does not belong to workspace "${wsId}".`,
            );
          }
        }
      }
    } else if (principal.allowedKbIds != null) {
      throw forbidden(
        "KB-restricted API key cannot create an unrestricted API key; specify allowedKbIds within your allowlist.",
      );
    }

    if (input.expiresAt !== undefined) {
      const parsedTs = Date.parse(input.expiresAt);
      if (Number.isNaN(parsedTs) || parsedTs <= Date.now()) {
        throw badRequest("expiresAt must be a valid future ISO-8601 date.");
      }
    }

    const created = await this.authService.createWorkspaceApiKey(
      wsId,
      {
        ...input,
        role: targetRole,
        ...(normalizedScopes !== undefined ? { scopes: normalizedScopes } : {}),
        ...(normalizedAllowedKbIds !== undefined
          ? { allowedKbIds: normalizedAllowedKbIds }
          : {}),
      },
      principal.userId,
    );
    await this.recordAudit(
      auth,
      wsId,
      "api_key.create",
      "api_key",
      created.apiKey.id,
      {
        name: created.apiKey.name,
        role: created.apiKey.role,
        ...(created.apiKey.scopes ? { scopes: created.apiKey.scopes } : {}),
        ...(created.apiKey.allowedKbIds
          ? { allowedKbIds: created.apiKey.allowedKbIds }
          : {}),
        ...(created.apiKey.expiresAt
          ? { expiresAt: created.apiKey.expiresAt }
          : {}),
      },
      resolved,
    );
    return created;
  }

  async revokeApiKey(
    auth: AuthActor,
    wsId: string,
    keyId: string,
  ): Promise<void> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "apikey:manage",
    );
    const existingKeys = await this.db.listApiKeys(wsId);
    const target = existingKeys.find((key) => key.id === keyId);
    if (target && !isRoleAtMost(target.role, resolved.role)) {
      throw forbidden(
        `Cannot revoke API key with role "${target.role}" exceeding your own role "${resolved.role}".`,
      );
    }
    const revoked = await this.db.revokeApiKey(
      wsId,
      keyId,
      new Date().toISOString(),
    );
    if (!revoked) throw notFound(`API key "${keyId}" not found.`);
    await this.recordAudit(
      auth,
      wsId,
      "api_key.revoke",
      "api_key",
      keyId,
      {},
      resolved,
    );
  }

  async listKnowledgeBases(
    auth: AuthActor,
    wsId?: string,
  ): Promise<KnowledgeBase[]> {
    const principal = toPrincipal(auth);
    let kbs: KnowledgeBase[];

    if (wsId) {
      await this.authService.assertWorkspacePermission(auth, wsId, "kb:read");
      kbs = await this.getCachedWorkspaceKnowledgeBases(wsId);
    } else if (
      principal.kind === "dev_fallback" ||
      principal.kind === "system" ||
      (principal.kind === "session" &&
        principal.systemRole === "platform_admin")
    ) {
      kbs = await this.getCachedAllKnowledgeBases();
    } else if (principal.kind === "session") {
      if (!principal.userId) return [];
      const memberships = await this.db.listUserWorkspaces(principal.userId);
      const lists = await Promise.all(
        memberships.map((m) =>
          this.getCachedWorkspaceKnowledgeBases(m.workspace.id),
        ),
      );
      kbs = lists.flat();
    } else if (principal.isGlobalDev) {
      const perms = computeEffectivePermissions(
        principal.scopedRole ?? "owner",
        principal.allowedScopes ?? null,
      );
      if (!perms.has("kb:read")) {
        throw forbidden('Action requires permission "kb:read".');
      }
      kbs = await this.getCachedAllKnowledgeBases();
    } else {
      if (!principal.scopedWorkspaceId) return [];
      await this.authService.assertWorkspacePermission(
        principal,
        principal.scopedWorkspaceId,
        "kb:read",
      );
      kbs = await this.getCachedWorkspaceKnowledgeBases(
        principal.scopedWorkspaceId,
      );
    }

    if (principal.allowedKbIds != null) {
      const allowSet = new Set(principal.allowedKbIds);
      return kbs.filter((kb) => allowSet.has(kb.id));
    }
    return kbs;
  }

  async createKnowledgeBase(
    auth: AuthActor,
    wsId: string,
    input: CreateKnowledgeBaseInput,
  ): Promise<KnowledgeBase> {
    const resolved = await this.authService.assertWorkspacePermission(
      auth,
      wsId,
      "kb:create",
    );
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const existing = await this.db.listKnowledgeBases(wsId);
    const baseSlug = input.slug ?? slugify(input.name, "kb");
    let slug = baseSlug;
    let suffix = 2;
    while (existing.some((kb) => kb.slug === slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    const id = `kb_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = new Date().toISOString();
    const storagePath = this.storageManager.kbRootDir(id);
    const kb: KnowledgeBase = {
      id,
      workspaceId: wsId,
      slug,
      name: input.name,
      ...(input.description ? { description: input.description } : {}),
      mode: input.mode ?? "hybrid",
      language: input.language ?? "en",
      storagePath,
      gitBranch: "main",
      pageCount: 0,
      ...(input.qaConfig ? { qaConfig: input.qaConfig } : {}),
      createdAt: now,
      updatedAt: now,
    };

    await this.storageManager.initializeKbStorage(id);
    await this.db.createKnowledgeBase(kb);
    await this.invalidateKbMetaCache(kb.id, wsId);
    await this.recordAudit(
      auth,
      wsId,
      "kb.create",
      "knowledge_base",
      kb.id,
      {
        slug: kb.slug,
        name: kb.name,
        mode: kb.mode,
      },
      resolved,
    );
    return kb;
  }

  async requireKbPermission(
    auth: AuthActor,
    kbId: string,
    permission: Permission,
  ): Promise<ResolvedKbPermissions> {
    if (permission === "kb:read") {
      const kb = await this.getCachedKnowledgeBase(kbId);
      if (!kb) {
        throw notFound(`Knowledge base "${kbId}" not found.`);
      }
      const resolved = await this.authService.assertWorkspacePermission(
        auth,
        kb.workspaceId,
        permission,
      );
      const principal = toPrincipal(auth);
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
    return this.authService.assertKbPermission(auth, kbId, permission);
  }

  async requireKnowledgeBase(
    auth: AuthActor,
    kbId: string,
    minRole: RbacRole,
  ): Promise<KnowledgeBase> {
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
    input: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBase> {
    const resolved = await this.requireKbPermission(auth, kbId, "kb:update");
    const updated = await this.db.updateKnowledgeBase(kbId, {
      ...input,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw notFound(`Knowledge base "${kbId}" not found.`);
    await this.invalidateKbMetaCache(kbId, resolved.kb.workspaceId);
    await this.invalidateQaProfileCache(kbId);
    await this.recordAudit(
      auth,
      resolved.kb.workspaceId,
      "kb.update",
      "knowledge_base",
      kbId,
      { fields: Object.keys(input) },
      resolved,
    );
    return updated;
  }

  async getKbQaProfile(
    auth: AuthActor,
    kbId: string,
  ): Promise<KbQaProfileResponse> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const [versionTag, sourcesDigest] = await Promise.all([
      this.getKbVersionTag(kb),
      this.db.getKbSourcesDigest(kb.id),
    ]);
    const cacheKey = `qa-profile:${kb.id}:${versionTag}:${sourcesDigest}:${kb.updatedAt}`;
    this.trackQaProfileCacheKey(kb.id, cacheKey);

    return this.cache.getOrSet(cacheKey, async () => {
      const [sources, syncConns, pages, jobs, claimsReport, indexMarkdown] =
        await Promise.all([
          this.db.listDataSources(kb.id),
          this.db.listExternalSyncConnections(kb.id),
          this.getCachedPagesForKb(kb),
          this.db.listCompileJobs(kb.id),
          this.claimsService.inspectKbClaims(kb.id),
          this.readKbIndexMarkdown(kb.id),
        ]);

      const sourceStats = computeKbSourceStats(kb.mode, sources, syncConns);
      const inferredProfile: "code" | "docs" =
        kb.mode === "code"
          ? "code"
          : kb.mode === "docs"
            ? "docs"
            : sourceStats.codeRatio >= 0.6
              ? "code"
              : "docs";
      const qaConfig: KbQaConfig = kb.qaConfig ?? {};
      const effectiveProfile: EffectiveQaProfile =
        qaConfig.profileMode === "code" || qaConfig.profileMode === "docs"
          ? qaConfig.profileMode
          : inferredProfile;

      const issuesByPage = new Map<string, GroundingIssue[]>();
      for (const issue of claimsReport.issues) {
        const list = issuesByPage.get(issue.page) ?? [];
        list.push(issue);
        issuesByPage.set(issue.page, list);
      }

      const verifiedPageCount = pages.filter((page) => {
        const pageIssues = issuesByPage.get(page.path) ?? [];
        return (
          computePageTrustMetadata(page, pageIssues).trustStatus === "verified"
        );
      }).length;

      const lastCompleteJob = jobs.find((job) => job.status === "complete");
      const lastCompiledAt =
        lastCompleteJob?.finishedAt ?? lastCompleteJob?.updatedAt ?? null;

      const starterQuestions = deriveStarterQuestions({
        kb,
        effectiveProfile,
        pages,
        sources,
        indexMarkdown,
        qaConfig,
      });

      const welcomeTitle =
        qaConfig.welcomeTitle?.trim() ||
        (effectiveProfile === "code"
          ? `Explore ${kb.name} architecture & code`
          : `Ask ${kb.name} docs & workflows`);
      const welcomeSubtitle =
        qaConfig.welcomeSubtitle?.trim() ||
        (effectiveProfile === "code"
          ? "Trace call chains, inspect APIs, and cite exact repository files and OKF sections."
          : "Get grounded SOP steps, policy answers, and verified OKF citations.");

      return {
        kbId: kb.id,
        kbName: kb.name,
        kbMode: kb.mode,
        effectiveProfile,
        inferredProfile,
        welcomeTitle,
        welcomeSubtitle,
        starterQuestions,
        sourceStats,
        readiness: {
          compiled: pages.length > 0,
          pageCount: pages.length,
          verifiedPageCount,
          driftIssueCount: claimsReport.issues.length,
          lastCompiledAt,
        },
        qaConfig,
      };
    });
  }

  async resolveChatScopeProfile(
    auth: AuthActor,
    accessibleKbs: readonly KnowledgeBase[],
  ): Promise<{
    profile: EffectiveQaProfile;
    kbBadges: ChatProfileBadge[];
    qaConfig?: KbQaConfig;
  }> {
    if (accessibleKbs.length === 1) {
      const single = accessibleKbs[0]!;
      const kbProfile = await this.getKbQaProfile(auth, single.id);
      return {
        profile: kbProfile.effectiveProfile,
        kbBadges: [
          {
            id: single.id,
            name: single.name,
            mode: single.mode,
            ...(kbProfile.sourceStats.dominantSource
              ? { dominantSource: kbProfile.sourceStats.dominantSource }
              : {}),
          },
        ],
        qaConfig: kbProfile.qaConfig,
      };
    }

    const kbBadges = await Promise.all(
      accessibleKbs.slice(0, 20).map(async (kb) => {
        const sources = await this.db.listDataSources(kb.id);
        const stats = computeKbSourceStats(kb.mode, sources, []);
        return {
          id: kb.id,
          name: kb.name,
          mode: kb.mode,
          ...(stats.dominantSource
            ? { dominantSource: stats.dominantSource }
            : {}),
        };
      }),
    );

    return {
      profile: "cross-kb",
      kbBadges,
    };
  }

  private async readKbIndexMarkdown(kbId: string): Promise<string | null> {
    const storage = this.storageManager.getKbStorage(kbId);
    if (!(await storage.exists("index.md"))) {
      return null;
    }
    return storage.read("index.md");
  }

  async deleteKnowledgeBase(auth: AuthActor, kbId: string): Promise<void> {
    const resolved = await this.requireKbPermission(auth, kbId, "kb:delete");
    await this.db.deleteKbSections(kbId);
    await this.db.deleteKnowledgeBase(kbId);
    await this.storageManager.removeKbStorage(kbId);
    await this.cache.delete(`faqs:enabled:${kbId}`);
    await this.invalidateKbMetaCache(kbId, resolved.kb.workspaceId);
    await this.invalidateQaProfileCache(kbId);
    await this.recordAudit(
      auth,
      resolved.kb.workspaceId,
      "kb.delete",
      "knowledge_base",
      kbId,
      { name: resolved.kb.name },
      resolved,
    );
  }

  async listPages(auth: AuthActor, kbId: string): Promise<OkfPageSummary[]> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    return this.getCachedPagesForKb(kb);
  }

  async listPagesForKb(kb: KnowledgeBase): Promise<OkfPageSummary[]> {
    return this.getCachedPagesForKb(kb);
  }

  private async loadKbSnapshot(kbId: string): Promise<InMemorySnapshotBackend> {
    const storage = this.storageManager.getKbStorage(kbId);
    const rootDir = storage.rootDir;
    const files = new Map<string, string>();
    const pendingReads: Array<{ virtualPath: string; absolutePath: string }> =
      [];

    const walk = async (absDir: string, virtualDir: string): Promise<void> => {
      let dirents;
      try {
        dirents = await readdir(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      const subdirs: Array<{ abs: string; virt: string }> = [];
      for (const dirent of dirents) {
        if (!dirent.name || dirent.name.startsWith(".")) continue;
        const entryAbs = path.join(absDir, dirent.name);
        const entryVirt =
          virtualDir === "/"
            ? `/${dirent.name}`
            : `${virtualDir}/${dirent.name}`;
        if (dirent.isDirectory()) {
          subdirs.push({ abs: entryAbs, virt: entryVirt });
        } else if (
          dirent.isFile() &&
          dirent.name.toLowerCase().endsWith(".md")
        ) {
          pendingReads.push({ virtualPath: entryVirt, absolutePath: entryAbs });
        }
      }
      if (subdirs.length > 0) {
        await Promise.all(subdirs.map((d) => walk(d.abs, d.virt)));
      }
    };

    await walk(rootDir, "/");

    if (pendingReads.length > 0) {
      const contents = await Promise.all(
        pendingReads.map((item) => Bun.file(item.absolutePath).text()),
      );
      for (let i = 0; i < pendingReads.length; i += 1) {
        files.set(pendingReads[i]!.virtualPath, contents[i]!);
      }
    }

    return new InMemorySnapshotBackend(files);
  }

  private async getKbSnapshotBackend(
    kb: KnowledgeBase,
  ): Promise<InMemorySnapshotBackend> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `snapshot:${kb.id}:${versionTag}`;
    const cached = await this.cache.getOrSet(cacheKey, () =>
      this.loadKbSnapshot(kb.id),
    );
    if (cached instanceof InMemorySnapshotBackend) {
      return cached;
    }
    const fresh = await this.loadKbSnapshot(kb.id);
    await this.cache.set(cacheKey, fresh);
    return fresh;
  }

  private async getCachedPagesForKb(
    kb: KnowledgeBase,
  ): Promise<OkfPageSummary[]> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `pages:${kb.id}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const snapshot = await this.getKbSnapshotBackend(kb);
      const paths = await listWikiConceptPaths(snapshot, "/");
      return Promise.all(
        paths.map(async (virtualPath) => {
          const markdown = await snapshot.read(virtualPath);
          const full = buildOkfPage(virtualPath, markdown);
          const { markdown: _omitted, ...summary } = full;
          return summary;
        }),
      );
    });
  }

  private async getCachedPageRecord(
    kb: KnowledgeBase,
    relative: string,
  ): Promise<{
    page: OkfPage;
    validation: FrontmatterValidation;
    parsedSections: ParsedHeadingSection[];
  }> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `page:${kb.id}:${versionTag}:${relative}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const storage = this.storageManager.getKbStorage(kb.id);
      if (!(await storage.exists(relative))) {
        throw notFound(
          `Page "${relative}" not found in knowledge base "${kb.id}".`,
        );
      }
      const markdown = await storage.read(relative);
      const page = buildOkfPage(relative, markdown);
      const validation = validateOkfFrontmatter(markdown);
      const parsedSections = parseMarkdownSections(markdown);
      return { page, validation, parsedSections };
    });
  }

  async getPageContent(
    auth: AuthActor,
    kbId: string,
    rawPath: string,
  ): Promise<{
    page: OkfPage;
    claims: InspectedClaim[];
    validation: FrontmatterValidation;
    lintWarnings: OkfLintWarning[];
  }> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const relative = normalizePagePath(rawPath);
    const [{ page, validation }, allPages] = await Promise.all([
      this.getCachedPageRecord(kb, relative),
      this.getCachedPagesForKb(kb),
    ]);
    const { claims } = await this.getCachedPageClaims(
      kbId,
      relative,
      page.versionHash,
    );
    const existingPages = new Set(allPages.map((p) => p.path));
    const lintWarnings = lintOkfPage(relative, page.markdown, {
      existingPages,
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
  ): Promise<{
    page: OkfPage;
    validation: FrontmatterValidation;
    repaired: boolean;
  }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const relative = normalizePagePath(input.path);
    const storage = await this.storageManager.initializeKbStorage(kbId);
    const exists = await storage.exists(relative);
    this.assertKbPageLimit(kb, exists);
    const existingMarkdown = exists ? await storage.read(relative) : null;

    if (
      kb.protectStablePages === true &&
      existingMarkdown !== null &&
      toPrincipal(auth).kind === "api_key" &&
      !input.force
    ) {
      const existingPage = buildOkfPage(relative, existingMarkdown);
      if (
        existingPage.status === "stable" ||
        existingPage.verified.length > 0
      ) {
        throw new ProposalRequiredError(kbId, relative);
      }
    }

    if (
      input.ifMatch !== undefined ||
      input.expectedVersionHash !== undefined
    ) {
      const currentVersionHash =
        existingMarkdown !== null
          ? new Bun.CryptoHasher("sha256")
              .update(existingMarkdown)
              .digest("hex")
          : null;

      if (input.ifMatch !== undefined) {
        const versionTag = await this.getKbVersionTag(kb);
        const currentEtag = exists
          ? makeStrongEtag(kb.id, versionTag, "page", relative)
          : null;
        if (
          !matchesIfMatchHeader(
            input.ifMatch,
            currentEtag,
            currentVersionHash,
            exists,
          )
        ) {
          throw new PageVersionConflictError(
            412,
            `Precondition failed: page "${relative}" has been modified.`,
            currentVersionHash,
          );
        }
      }

      if (
        input.expectedVersionHash !== undefined &&
        currentVersionHash !== input.expectedVersionHash
      ) {
        throw new PageVersionConflictError(
          409,
          `Version conflict: page "${relative}" has been modified.`,
          currentVersionHash,
        );
      }
    }

    const conceptType = resolveConceptTypeLabel(kb.language);
    const repairResult = repairOkfFrontmatter(
      input.markdown,
      relative,
      conceptType,
    );
    const finalMarkdown = repairResult.content;
    const validation = validateOkfFrontmatter(finalMarkdown);

    const { revision } = await storage.runBatch(
      input.commitMessage ?? `Update ${relative}`,
      async (fsBackend) => {
        await fsBackend.write(relative, finalMarkdown);
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType,
        });
      },
      {
        authorName: input.authorName ?? auth.actorName,
        ...(input.authorEmail ? { authorEmail: input.authorEmail } : {}),
      },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    const storedMarkdown = await storage.read(relative);
    await this.indexer.indexPage(kb, relative, storedMarkdown);
    await this.refreshKbPageCount(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId, relative);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.upsert",
      "okf_page",
      `${kbId}:${relative}`,
      { kbId, path: relative, repaired: repairResult.changed },
      resolved,
    );

    return {
      page: buildOkfPage(relative, storedMarkdown),
      validation,
      repaired: repairResult.changed,
    };
  }

  async verifyPage(
    auth: AuthActor,
    kbId: string,
    input: { path: string; note?: string },
  ): Promise<{
    page: OkfPage;
    validation: FrontmatterValidation;
    verified: OkfActorEvent;
  }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const relative = normalizePagePath(input.path);
    const storage = await this.storageManager.initializeKbStorage(kbId);
    if (!(await storage.exists(relative))) {
      throw notFound(`Page "${relative}" not found.`);
    }

    const now = new Date().toISOString();
    const actor = resolveHumanVerifierActor(auth.actorName);
    const trimmedNote = input.note?.trim();
    const verifiedEvent: OkfActorEvent = {
      by: actor,
      at: now,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    };

    const rawMarkdown = await storage.read(relative);
    const existingFields = parseFrontmatterFields(rawMarkdown) ?? {};
    const existingVerified = extractActorEvents(existingFields.verified).filter(
      (entry) => entry.by !== actor,
    );
    const nextVerified: Record<string, unknown>[] = [
      ...existingVerified.map((entry) => ({
        by: entry.by,
        ...(entry.at ? { at: entry.at } : {}),
        ...(entry.note ? { note: entry.note } : {}),
      })),
      {
        by: verifiedEvent.by,
        at: verifiedEvent.at,
        ...(verifiedEvent.note ? { note: verifiedEvent.note } : {}),
      },
    ];
    const conceptType = resolveConceptTypeLabel(kb.language);
    const updatedMarkdown = repairOkfFrontmatter(
      setOkfVerified(rawMarkdown, nextVerified),
      relative,
      conceptType,
    ).content;
    const validation = validateOkfFrontmatter(updatedMarkdown);

    const { revision } = await storage.runBatch(
      trimmedNote ? `Verify ${relative}: ${trimmedNote}` : `Verify ${relative}`,
      async (fsBackend) => {
        await fsBackend.write(relative, updatedMarkdown);
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType,
        });
        await appendKbLogEntry(fsBackend, {
          at: now,
          action: "verify",
          summary: `Verified \`${relative}\` by \`${actor}\`${trimmedNote ? ` — ${trimmedNote}` : ""}`,
        });
      },
      { authorName: auth.actorName },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    const storedMarkdown = await storage.read(relative);
    await this.indexer.indexPage(kb, relative, storedMarkdown);
    await this.db.updateKnowledgeBase(kbId, { updatedAt: now });
    await this.invalidateKbMetaCache(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId, relative);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.verify",
      "okf_page",
      `${kbId}:${relative}`,
      {
        kbId,
        path: relative,
        by: actor,
        ...(trimmedNote ? { note: trimmedNote } : {}),
      },
      resolved,
    );

    return {
      page: buildOkfPage(relative, storedMarkdown),
      validation,
      verified: verifiedEvent,
    };
  }

  async applyPageClaims(
    auth: AuthActor,
    kbId: string,
    input: { path: string; operations: ClaimOperation[] },
  ): Promise<{
    page: OkfPage;
    claims: InspectedClaim[];
    issues: GroundingIssue[];
    record: PageClaims;
  }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const relative = normalizePagePath(input.path);
    const storage = await this.storageManager.initializeKbStorage(kbId);
    if (!(await storage.exists(relative))) {
      throw notFound(`Page "${relative}" not found.`);
    }

    const rawMarkdown = await storage.read(relative);
    const pageVersion = hashConceptBody(rawMarkdown);
    const actor = `okf-kb/human/${auth.actorName}`;

    let record: PageClaims;
    try {
      record = await this.claimsService.reconcilePageClaims(
        kbId,
        relative,
        input.operations,
        pageVersion,
        actor,
      );
    } catch (error) {
      if (error instanceof EvidenceResourceError) {
        throw badRequest(error.message);
      }
      throw badRequest(errorMessage(error));
    }

    const now = new Date().toISOString();
    const resourcesByPage =
      await this.claimsService.collectSourceResourcesByPage(kbId);
    const inspected = await this.claimsService.inspectPageClaims(
      kbId,
      relative,
    );
    const fullPath = `/${relative}`;
    const verificationByPage = new Map<string, ClaimsVerificationEvent | null>([
      [
        fullPath,
        record.claims.length > 0 && inspected.issues.length === 0
          ? {
              by: record.verification?.by ?? actor,
              at: record.verification?.at ?? now,
            }
          : null,
      ],
    ]);

    const { revision } = await storage.runBatch(
      `Update claims for ${relative} (${input.operations.length} op(s))`,
      async (fsBackend) => {
        await synchronizeClaimSources(fsBackend, resourcesByPage, "/");
        await synchronizeClaimsVerification(
          createStorageVerificationPageStore(fsBackend, "/"),
          verificationByPage,
        );
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType: resolveConceptTypeLabel(kb.language),
        });
        await appendKbLogEntry(fsBackend, {
          at: now,
          action: "claims",
          summary: `Updated claims for \`${relative}\` (${input.operations.length} operation(s), ${record.claims.length} total claim(s), ${inspected.issues.length} issue(s))`,
        });
      },
      { authorName: auth.actorName },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    const storedMarkdown = await storage.read(relative);
    await this.indexer.indexPage(kb, relative, storedMarkdown);
    await this.db.updateKnowledgeBase(kbId, { updatedAt: now });
    await this.invalidateKbMetaCache(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId, relative);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.claims_update",
      "okf_page",
      `${kbId}:${relative}`,
      {
        kbId,
        path: relative,
        operationsCount: input.operations.length,
        claimsCount: record.claims.length,
        issueCount: inspected.issues.length,
      },
      resolved,
    );

    return {
      page: buildOkfPage(relative, storedMarkdown),
      claims: inspected.claims,
      issues: inspected.issues,
      record,
    };
  }

  async deletePageContent(
    auth: AuthActor,
    kbId: string,
    rawPath: string,
  ): Promise<void> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const relative = normalizePagePath(rawPath);
    const storage = this.storageManager.getKbStorage(kbId);
    if (!(await storage.exists(relative))) {
      throw notFound(`Page "${relative}" not found.`);
    }

    const { revision } = await storage.runBatch(
      `Delete ${relative}`,
      async (fsBackend) => {
        await fsBackend.delete(relative);
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType: resolveConceptTypeLabel(kb.language),
        });
      },
      { authorName: auth.actorName },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    await this.indexer.deletePage(kbId, relative);
    await this.db.deletePageClaims(kbId, relative);
    await this.refreshKbPageCount(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId, relative);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.delete",
      "okf_page",
      `${kbId}:${relative}`,
      { kbId, path: relative },
      resolved,
    );
  }

  async movePage(
    auth: AuthActor,
    kbId: string,
    input: MoveOkfPageInput,
  ): Promise<MoveOkfPageResponse> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const fromPath = normalizeMovablePagePath(input.fromPath);
    const toPath = normalizeMovablePagePath(input.toPath);
    if (fromPath === toPath) {
      throw badRequest("fromPath and toPath must be different.");
    }

    const storage = await this.storageManager.initializeKbStorage(kbId);
    if (!(await storage.exists(fromPath))) {
      throw notFound(`Page "${fromPath}" not found.`);
    }
    if (await storage.exists(toPath)) {
      throw conflict(`Target page "${toPath}" already exists.`);
    }

    const rewriteLinks = input.rewriteLinks !== false;
    const originalMarkdown = await storage.read(fromPath);
    const fromDirChanged =
      path.posix.dirname(`/${fromPath}`) !== path.posix.dirname(`/${toPath}`);
    const movedMarkdown = rewriteMovedPageLinks(
      originalMarkdown,
      fromPath,
      toPath,
      fromDirChanged,
      rewriteLinks,
    );

    const rewrittenEntries: Array<{ path: string; content: string }> = [];
    if (rewriteLinks) {
      const conceptPaths = await listWikiConceptPaths(storage, "/");
      for (const fullPath of conceptPaths) {
        const relative = fullPath.replace(/^\/+/u, "");
        if (relative === fromPath) continue;
        const pageMarkdown = await storage.read(relative);
        const rewritten = rewriteReferencingPageLinks(
          pageMarkdown,
          relative,
          fromPath,
          toPath,
        );
        if (rewritten.changed) {
          rewrittenEntries.push({ path: relative, content: rewritten.content });
        }
      }
      rewrittenEntries.sort((a, b) => a.path.localeCompare(b.path));
    }

    const { revision } = await storage.runBatch(
      input.commitMessage ?? `Move ${fromPath} to ${toPath}`,
      async (fsBackend) => {
        await fsBackend.write(toPath, movedMarkdown);
        await fsBackend.delete(fromPath);
        for (const entry of rewrittenEntries) {
          await fsBackend.write(entry.path, entry.content);
        }
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType: resolveConceptTypeLabel(kb.language),
        });
      },
      { authorName: auth.actorName },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    const storedMovedMarkdown = await storage.read(toPath);
    const existingClaims = await this.db.getPageClaims(kbId, fromPath);
    if (existingClaims) {
      await this.db.upsertPageClaims(kbId, toPath, {
        ...existingClaims,
        pageVersion: hashConceptBody(storedMovedMarkdown),
      });
      await this.db.deletePageClaims(kbId, fromPath);
    }

    await this.indexer.deletePage(kbId, fromPath);
    await this.indexer.indexPage(kb, toPath, storedMovedMarkdown);
    for (const entry of rewrittenEntries) {
      const storedRef = await storage.read(entry.path);
      await this.indexer.indexPage(kb, entry.path, storedRef);
    }

    const now = new Date().toISOString();
    const updatedAt =
      now === kb.updatedAt ? new Date(Date.parse(now) + 1).toISOString() : now;
    await this.db.updateKnowledgeBase(kbId, { updatedAt });
    await this.invalidateKbMetaCache(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId);

    const rewrittenPages = rewrittenEntries.map((entry) => entry.path);
    const commitSha = revision?.sha ?? null;
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.move",
      "okf_page",
      `${kbId}:${toPath}`,
      {
        kbId,
        fromPath,
        toPath,
        rewriteLinks,
        rewrittenPages,
        commitSha,
      },
      resolved,
    );

    return {
      kbId,
      fromPath,
      toPath,
      rewrittenPages,
      commitSha,
    };
  }

  async getPageHistory(
    auth: AuthActor,
    kbId: string,
    rawPath?: string,
    limit = 50,
  ): Promise<PageRevision[]> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const storage = this.storageManager.getKbStorage(kbId);
    const relative = rawPath ? normalizePagePath(rawPath) : undefined;
    return storage.log(relative, limit);
  }

  async getPageDiff(
    auth: AuthActor,
    kbId: string,
    rawPath: string,
    fromSha: string,
    toSha = "HEAD",
  ): Promise<PageDiff> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const relative = normalizePagePath(rawPath);
    const storage = this.storageManager.getKbStorage(kbId);
    try {
      return await storage.diff(relative, fromSha, toSha);
    } catch (error) {
      throw badRequest(errorMessage(error));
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
  ): Promise<OkfPage> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const relative = normalizePagePath(input.path);
    const storage = this.storageManager.getKbStorage(kbId);

    let revisionSha: string;
    try {
      const revision = await storage.rollback(relative, input.revisionSha, {
        message: input.message,
        authorName: input.authorName ?? auth.actorName,
        authorEmail: input.authorEmail,
      });
      revisionSha = revision.sha;
    } catch (error) {
      throw badRequest(errorMessage(error));
    }

    this.storageManager.setHeadSha(kbId, revisionSha);
    await this.db.updateKnowledgeBase(kbId, {
      updatedAt: new Date().toISOString(),
    });
    await this.invalidateKbMetaCache(kbId, kb.workspaceId);
    const markdown = await storage.read(relative);
    await this.indexer.indexPage(kb, relative, markdown);
    await this.invalidatePageClaimsCache(kbId, relative);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.rollback",
      "okf_page",
      `${kbId}:${relative}`,
      { kbId, path: relative, revisionSha: input.revisionSha },
      resolved,
    );
    return buildOkfPage(relative, markdown);
  }

  private async getCachedGraphForKb(kb: KnowledgeBase): Promise<WikiGraph> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `graph:${kb.id}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const snapshot = await this.getKbSnapshotBackend(kb);
      return buildGraphFromStorage(snapshot, {
        rootName: kb.name,
        rootPath: "/",
      });
    });
  }

  async getGraphForKb(kb: KnowledgeBase): Promise<WikiGraph> {
    return this.getCachedGraphForKb(kb);
  }

  private async applyLifecycleDemotion(
    accessibleKbs: readonly KnowledgeBase[],
    results: readonly KbSearchResult[],
  ): Promise<KbSearchResult[]> {
    const kbById = new Map(accessibleKbs.map((kb) => [kb.id, kb]));
    const pagesByKbId = new Map<string, Set<string>>();
    for (const hit of results) {
      if (hit.kind !== "section" || !kbById.has(hit.kbId)) continue;
      let pages = pagesByKbId.get(hit.kbId);
      if (!pages) {
        pages = new Set<string>();
        pagesByKbId.set(hit.kbId, pages);
      }
      pages.add(hit.page);
    }
    if (pagesByKbId.size === 0) {
      return [...results];
    }

    const metaEntries = await Promise.all(
      Array.from(pagesByKbId.entries()).map(async ([kbId, pages]) => {
        const kb = kbById.get(kbId)!;
        const versionTag = await this.getKbVersionTag(kb);
        const cachedGraph = await this.cache.get<WikiGraph>(
          `graph:${kb.id}:${versionTag}`,
        );
        if (cachedGraph) {
          const nodeMap = new Map<string, PageLifecycleMeta>();
          for (const node of cachedGraph.nodes) {
            if (node.status || node.supersededBy) {
              nodeMap.set(node.id, {
                ...(node.status ? { status: node.status } : {}),
                ...(node.supersededBy
                  ? { supersededBy: node.supersededBy }
                  : {}),
              });
            }
          }
          return [kbId, nodeMap] as const;
        }

        const cachedSnapshot = await this.cache.get<unknown>(
          `snapshot:${kb.id}:${versionTag}`,
        );
        const snapshot =
          cachedSnapshot instanceof InMemorySnapshotBackend
            ? cachedSnapshot
            : null;
        const storage = snapshot
          ? null
          : this.storageManager.getKbStorage(kbId);
        const nodeMap = new Map<string, PageLifecycleMeta>();

        await Promise.all(
          Array.from(pages).map(async (rawPage) => {
            const cleanPath = rawPage.replace(/^\/+/u, "");
            const nodeId = cleanPath.replace(/\.md$/iu, "");
            const meta = await this.cache.getOrSet<PageLifecycleMeta | null>(
              `page-meta:${kb.id}:${versionTag}:${cleanPath}`,
              async () => {
                let rawMarkdown: string | undefined;
                if (snapshot) {
                  rawMarkdown = snapshot.getFile(cleanPath);
                } else if (storage && (await storage.exists(cleanPath))) {
                  rawMarkdown = await storage.read(cleanPath);
                }
                if (rawMarkdown === undefined) {
                  return null;
                }
                return extractPageLifecycleMeta(
                  rawMarkdown,
                  cleanPath,
                  nodeId,
                  async (virtualPath) =>
                    snapshot
                      ? snapshot.exists(virtualPath)
                      : Boolean(storage && (await storage.exists(virtualPath))),
                );
              },
            );
            if (meta && (meta.status || meta.supersededBy)) {
              nodeMap.set(nodeId, meta);
            }
          }),
        );

        return [kbId, nodeMap] as const;
      }),
    );
    const metaByKbId = new Map(metaEntries);

    return results
      .map((hit) => {
        if (hit.kind !== "section") return hit;
        const nodeId = hit.page.replace(/^\/+/u, "").replace(/\.md$/iu, "");
        const meta = metaByKbId.get(hit.kbId)?.get(nodeId);
        if (!meta) return hit;
        const score = isDemotedOkfStatus(meta.status)
          ? Number((hit.score * LIFECYCLE_DEMOTION_MULTIPLIER).toFixed(6))
          : hit.score;
        return {
          ...hit,
          score,
          ...(meta.status ? { status: meta.status } : {}),
          ...(meta.supersededBy ? { supersededBy: meta.supersededBy } : {}),
        };
      })
      .sort((a, b) => b.score - a.score);
  }

  async getGraph(auth: AuthActor, kbId: string): Promise<WikiGraph> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    return this.getCachedGraphForKb(kb);
  }

  async lintKnowledgeBaseForKb(
    kb: KnowledgeBase,
  ): Promise<OkfBundleLintReport> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `lint:${kb.id}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const snapshot = await this.getKbSnapshotBackend(kb);
      return lintOkfBundle(snapshot, { rootPath: "/" });
    });
  }

  async lintKnowledgeBase(
    auth: AuthActor,
    kbId: string,
  ): Promise<OkfBundleLintReport> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    return this.lintKnowledgeBaseForKb(kb);
  }

  private async getCachedDuplicateIndexForKb(
    kb: KnowledgeBase,
  ): Promise<PreparedDuplicateEntry[]> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `dup-index:${kb.id}:${versionTag}`;
    const buildIndex = async (): Promise<PreparedDuplicateEntry[]> => {
      const graph = await this.getCachedGraphForKb(kb);
      return graph.nodes
        .filter((node) => node.id !== "index" && !node.id.endsWith("/index"))
        .map((node) =>
          prepareDuplicateEntry({
            path: `${node.id}.md`,
            title: node.title,
            description: node.description,
            tags: node.tags,
            body: node.body,
          }),
        );
    };
    const cached = await this.cache.getOrSet(cacheKey, buildIndex);
    if (isPreparedDuplicateEntryList(cached)) {
      return cached;
    }
    const fresh = await buildIndex();
    await this.cache.set(cacheKey, fresh);
    return fresh;
  }

  async checkDuplicatePages(
    auth: AuthActor,
    kbId: string,
    input: CheckDuplicatePagesInput,
  ): Promise<CheckDuplicatePagesResponse> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const preparedEntries = await this.getCachedDuplicateIndexForKb(kb);
    const candidates = detectDuplicatePagesPrepared(
      {
        ...(input.path ? { path: normalizePagePath(input.path) } : {}),
        title: input.title,
        markdown: input.markdown,
      },
      preparedEntries,
      {
        ...(input.threshold !== undefined
          ? { threshold: input.threshold }
          : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      },
    );
    return {
      kbId,
      hasDuplicates: candidates.length > 0,
      candidates,
    };
  }

  async runFactSweep(
    auth: AuthActor,
    kbId: string,
    input: FactSweepInput,
  ): Promise<FactSweepResponse> {
    const applyAsProposals = Boolean(input.applyAsProposals);
    const permission: Permission = applyAsProposals ? "page:write" : "kb:read";
    await this.requireKbPermission(auth, kbId, permission);

    const targetPath = normalizePagePath(input.targetPath);
    if (!input.staleClaim.trim()) {
      throw badRequest("staleClaim must not be empty.");
    }
    if (!input.newFact.trim()) {
      throw badRequest("newFact must not be empty.");
    }

    const storage = this.storageManager.getKbStorage(kbId);
    const conceptPaths = await listWikiConceptPaths(storage, "/");
    const pages = await Promise.all(
      conceptPaths.map(async (fullPath) => {
        const relative = fullPath.replace(/^\/+/u, "");
        const markdown = await storage.read(fullPath);
        const versionHash = new Bun.CryptoHasher("sha256")
          .update(markdown)
          .digest("hex");
        return { path: relative, markdown, versionHash };
      }),
    );

    const plan = planTriStateFactSweep({
      targetPath,
      staleClaim: input.staleClaim,
      newFact: input.newFact,
      pages,
    });

    const toPlannedEdit = (
      edit: NonNullable<typeof plan.authoritative>,
    ): FactSweepPlannedEdit => ({
      path: edit.path,
      classification: edit.classification,
      matchCount: edit.matchCount,
      ...(edit.baseVersionHash !== undefined
        ? { baseVersionHash: edit.baseVersionHash }
        : {}),
      diffText: buildUnifiedDiff(
        edit.path,
        edit.beforeMarkdown,
        edit.afterMarkdown,
      ),
    });

    const authoritative = plan.authoritative
      ? toPlannedEdit(plan.authoritative)
      : null;
    const restatements = plan.restatements.map(toPlannedEdit);
    const plannedEdits: FactSweepPlannedEdit[] = [
      ...(authoritative ? [authoritative] : []),
      ...restatements,
    ];

    const createdProposals: FactSweepCreatedProposal[] = [];
    if (applyAsProposals) {
      const rawEdits = [
        ...(plan.authoritative ? [plan.authoritative] : []),
        ...plan.restatements,
      ];
      for (const edit of rawEdits) {
        const rawSummary =
          input.summary?.trim() ||
          (edit.classification === "authoritative"
            ? `Fact sweep (authoritative): update "${plan.staleClaim}" -> "${plan.newFact}"`
            : `Fact sweep (restatement): align with ${plan.targetPath}`);
        const { proposal } = await this.createProposal(auth, kbId, {
          path: edit.path,
          markdown: edit.afterMarkdown,
          summary: rawSummary.slice(0, 400),
          ...(edit.baseVersionHash !== undefined
            ? { baseVersionHash: edit.baseVersionHash }
            : {}),
        });
        createdProposals.push({
          ...proposal,
          classification: edit.classification,
        });
      }
    }

    return {
      kbId,
      applied: applyAsProposals,
      targetPath: plan.targetPath,
      targetTitle: plan.targetTitle,
      staleClaim: plan.staleClaim,
      newFact: plan.newFact,
      totalScanned: plan.totalScanned,
      totalAffected: plan.totalAffected,
      authoritative,
      restatements,
      plannedEdits,
      historicalPreserved: plan.historicalPreserved,
      createdProposals,
    };
  }

  async exportOkfBundle(
    auth: AuthActor,
    kbId: string,
  ): Promise<{
    okfVersion: string;
    kbId: string;
    files: Array<{ path: string; content: string }>;
  }> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    return this.exportOkfBundleForKb(kb);
  }

  async exportOkfBundleForKb(kb: KnowledgeBase): Promise<{
    okfVersion: string;
    kbId: string;
    files: Array<{ path: string; content: string }>;
  }> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `export:${kb.id}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      let snapshot = await this.getKbSnapshotBackend(kb);
      let files = snapshot.getMarkdownFiles();
      if (files.length === 0) {
        await this.storageManager.initializeKbStorage(kb.id);
        snapshot = await this.loadKbSnapshot(kb.id);
        files = snapshot.getMarkdownFiles();
      }

      return {
        okfVersion: OKF_VERSION,
        kbId: kb.id,
        files,
      };
    });
  }

  async importOkfBundle(
    auth: AuthActor,
    kbId: string,
    input: ImportOkfBundleInput,
  ): Promise<ImportOkfBundleResponse> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const mode = input.mode ?? "merge";

    const incomingByPath = new Map<string, string>();
    for (const file of input.files) {
      const safePath = normalizeImportFilePath(file.path);
      incomingByPath.set(safePath, file.content);
    }

    const storage = await this.storageManager.initializeKbStorage(kbId);
    const existingConceptPaths = (await listWikiConceptPaths(storage, "/")).map(
      (fullPath) => fullPath.replace(/^\/+/u, ""),
    );
    const incomingConceptPaths = [...incomingByPath.keys()].filter(
      (filePath) =>
        !RESERVED_WIKI_FILENAMES.has(
          path.posix.basename(filePath).toLowerCase(),
        ),
    );

    const projectedPageCount =
      mode === "replace"
        ? incomingConceptPaths.length
        : new Set([...existingConceptPaths, ...incomingConceptPaths]).size;
    if (
      this.config.kbMaxPages > 0 &&
      projectedPageCount > this.config.kbMaxPages
    ) {
      throw new AppError(
        422,
        "unprocessable_entity",
        "Knowledge base page limit reached",
        {
          kbId: kb.id,
          pageCount: projectedPageCount,
          maxPages: this.config.kbMaxPages,
        },
      );
    }

    const removedPaths =
      mode === "replace"
        ? existingConceptPaths.filter(
            (existingPath) => !incomingByPath.has(existingPath),
          )
        : [];

    const { revision } = await storage.runBatch(
      input.commitMessage ?? `Import OKF bundle (${input.files.length} files)`,
      async (fsBackend) => {
        for (const removedPath of removedPaths) {
          await fsBackend.delete(removedPath);
        }
        for (const [filePath, content] of incomingByPath) {
          await fsBackend.write(filePath, content);
        }
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType: resolveConceptTypeLabel(kb.language),
        });
      },
      { authorName: auth.actorName },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    if (removedPaths.length > 0) {
      await Promise.all(
        removedPaths.map((removedPath) =>
          this.db.deletePageClaims(kbId, removedPath),
        ),
      );
    }

    const { pageCount, sectionCount } = await this.indexer.reindexKnowledgeBase(
      kb,
      storage,
    );
    const now = new Date().toISOString();
    const updatedAt =
      now === kb.updatedAt ? new Date(Date.parse(now) + 1).toISOString() : now;
    await this.db.updateKnowledgeBase(kbId, {
      pageCount,
      updatedAt,
    });
    await this.invalidateKbMetaCache(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId);

    const commitSha = revision?.sha ?? null;
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "kb.import_okf",
      "knowledge_base",
      kbId,
      {
        kbId,
        mode,
        importedFiles: incomingByPath.size,
        removedFiles: removedPaths.length,
        pageCount,
        sectionCount,
        commitSha,
      },
      resolved,
    );

    return {
      kbId,
      mode,
      importedFiles: incomingByPath.size,
      removedFiles: removedPaths.length,
      pageCount,
      sectionCount,
      commitSha,
    };
  }

  async getClaims(
    auth: AuthActor,
    kbId: string,
  ): Promise<{
    pages: InspectedPageClaimsEntry[];
    issues: GroundingIssue[];
  }> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.claimsService.inspectKbClaims(kbId);
  }

  async createProposal(
    auth: AuthActor,
    kbId: string,
    input: CreateProposalInput & { blockOnDlp?: boolean },
  ): Promise<{ proposal: KbProposal }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const relative = normalizePagePath(input.path);
    const storage = await this.storageManager.initializeKbStorage(kbId);
    const exists = await storage.exists(relative);
    const existingMarkdown = exists ? await storage.read(relative) : null;
    const currentVersionHash =
      existingMarkdown !== null
        ? new Bun.CryptoHasher("sha256").update(existingMarkdown).digest("hex")
        : null;
    const baseVersionHash = input.baseVersionHash?.trim() || currentVersionHash;

    const diffText = buildUnifiedDiff(
      relative,
      existingMarkdown,
      input.markdown,
    );
    const existingPages = new Set(
      (await listWikiConceptPaths(storage, "/")).map((p) =>
        p.replace(/^\/+/u, ""),
      ),
    );
    existingPages.add(relative);
    const lintWarnings = lintOkfPage(relative, input.markdown, {
      existingPages,
    });
    const dlpWarnings = lintWarnings.filter(
      (warning) => warning.code === "dlp_leak",
    );
    if (input.blockOnDlp && dlpWarnings.length > 0) {
      throw new AppError(
        422,
        "unprocessable_entity",
        `Proposal blocked by DLP guard (dlp_violation): ${dlpWarnings.map((warning) => warning.message).join("; ")}`,
        {
          reason: "dlp_violation",
          warnings: dlpWarnings,
        },
      );
    }

    let preflightSummary: KbProposalPreflightSummary | null = null;
    const claimOps =
      input.claimOps && input.claimOps.length > 0 ? input.claimOps : null;
    if (claimOps) {
      try {
        const existingClaims = await this.db.getPageClaims(kbId, relative);
        const resolver = await this.claimsService.createEvidenceResolver(kbId);
        const nextClaims = await applyClaimOperations({
          claims: existingClaims?.claims ?? [],
          operations: claimOps,
          resolver,
        });
        const previewRecord: PageClaims = {
          schemaVersion: CODE_CLAIMS_SCHEMA_VERSION,
          pageVersion: hashConceptBody(input.markdown),
          claims: nextClaims,
        };
        const preflight = await runClaimsPreflight(
          createMapClaimsPreflightStore(
            [relative],
            new Map([[relative, previewRecord]]),
          ),
          resolver,
        );
        preflightSummary = {
          totalClaims: nextClaims.length,
          staleCount: preflight.issues.filter((issue) => issue.kind === "stale")
            .length,
          unresolvedCount: preflight.issues.filter(
            (issue) => issue.kind === "unresolved",
          ).length,
        };
      } catch (error) {
        if (error instanceof EvidenceResourceError) {
          throw badRequest(error.message);
        }
        throw badRequest(errorMessage(error));
      }
    }

    const parsedPage = buildOkfPage(relative, input.markdown);
    const principal = toPrincipal(auth);
    const now = new Date().toISOString();
    const proposal: KbProposal = {
      id: `prop_${randomUUID().replaceAll("-", "").slice(0, 14)}`,
      kbId,
      workspaceId: kb.workspaceId,
      path: relative,
      title: parsedPage.title,
      summary: input.summary?.trim() ?? "",
      status: "open",
      baseVersionHash,
      proposedMarkdown: input.markdown,
      diffText,
      lintWarnings,
      preflightSummary,
      proposerUserId: principal.userId ?? null,
      proposerEmail: principal.email ?? null,
      proposerKeyId: principal.apiKeyId ?? null,
      proposerKind: principal.kind,
      reviewerUserId: null,
      reviewerEmail: null,
      reviewNote: null,
      appliedCommitSha: null,
      createdAt: now,
      updatedAt: now,
      reviewedAt: null,
    };

    await this.db.createKbProposal(proposal, claimOps);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "proposal.create",
      "kb_proposal",
      proposal.id,
      {
        kbId,
        path: relative,
        lintWarningCount: lintWarnings.length,
        hasClaimOps: Boolean(claimOps),
      },
      resolved,
    );

    return { proposal };
  }

  async listProposals(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery & { status?: string },
  ): Promise<KbProposalListResponse> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    let statusFilter: KbProposalStatus | undefined;
    if (query.status && query.status !== "all") {
      if (
        query.status === "open" ||
        query.status === "approved" ||
        query.status === "rejected" ||
        query.status === "superseded"
      ) {
        statusFilter = query.status;
      } else {
        throw badRequest(`Invalid proposal status filter "${query.status}".`);
      }
    }

    const [{ items, total }, openCount] = await Promise.all([
      this.db.listKbProposals(kbId, {
        limit: query.pageSize,
        offset: query.offset,
        sortBy: query.sortBy ?? "createdAt",
        sortOrder: query.sortOrder,
        q: query.q,
        status: statusFilter,
      }),
      this.db.countOpenKbProposals(kbId),
    ]);

    return {
      items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
      openCount,
    };
  }

  async getProposal(
    auth: AuthActor,
    kbId: string,
    proposalId: string,
  ): Promise<{ proposal: KbProposal }> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const record = await this.db.getKbProposal(kbId, proposalId);
    if (!record) {
      throw notFound(`Proposal "${proposalId}" not found.`);
    }
    return { proposal: record.proposal };
  }

  async approveProposal(
    auth: AuthActor,
    kbId: string,
    proposalId: string,
    input: ReviewProposalInput = {},
  ): Promise<{ proposal: KbProposal; page: OkfPage }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const record = await this.db.getKbProposal(kbId, proposalId);
    if (!record) {
      throw notFound(`Proposal "${proposalId}" not found.`);
    }
    const { proposal, claimOps } = record;
    if (proposal.status !== "open") {
      throw conflict(`Proposal "${proposalId}" is already ${proposal.status}.`);
    }

    const storage = await this.storageManager.initializeKbStorage(kbId);
    const exists = await storage.exists(proposal.path);
    this.assertKbPageLimit(kb, exists);
    const currentVersionHash = exists
      ? new Bun.CryptoHasher("sha256")
          .update(await storage.read(proposal.path))
          .digest("hex")
      : null;

    if (!input.force && proposal.baseVersionHash !== currentVersionHash) {
      throw new PageVersionConflictError(
        409,
        `Version conflict: page "${proposal.path}" has been modified since this proposal was created.`,
        currentVersionHash,
      );
    }

    const now = new Date().toISOString();
    const conceptType = resolveConceptTypeLabel(kb.language);
    const repairResult = repairOkfFrontmatter(
      proposal.proposedMarkdown,
      proposal.path,
      conceptType,
    );
    const finalMarkdown = repairResult.content;

    let resourcesByPage: Map<string, string[]> | null = null;
    let verificationByPage: Map<string, ClaimsVerificationEvent | null> | null =
      null;
    if (claimOps && claimOps.length > 0) {
      const actor = `okf-kb/human/${auth.actorName}`;
      try {
        const claimsRecord = await this.claimsService.reconcilePageClaims(
          kbId,
          proposal.path,
          claimOps,
          hashConceptBody(finalMarkdown),
          actor,
        );
        resourcesByPage =
          await this.claimsService.collectSourceResourcesByPage(kbId);
        const inspected = await this.claimsService.inspectPageClaims(
          kbId,
          proposal.path,
        );
        verificationByPage = new Map<string, ClaimsVerificationEvent | null>([
          [
            `/${proposal.path}`,
            claimsRecord.claims.length > 0 && inspected.issues.length === 0
              ? {
                  by: claimsRecord.verification?.by ?? actor,
                  at: claimsRecord.verification?.at ?? now,
                }
              : null,
          ],
        ]);
      } catch (error) {
        if (error instanceof EvidenceResourceError) {
          throw badRequest(error.message);
        }
        throw badRequest(errorMessage(error));
      }
    }

    const principal = toPrincipal(auth);
    const commitMessage = proposal.summary
      ? `Approve proposal ${proposalId}: ${proposal.summary}`
      : `Approve proposal ${proposalId}: ${proposal.path}`;

    const { revision } = await storage.runBatch(
      commitMessage,
      async (fsBackend) => {
        await fsBackend.write(proposal.path, finalMarkdown);
        if (resourcesByPage && verificationByPage) {
          await synchronizeClaimSources(fsBackend, resourcesByPage, "/");
          await synchronizeClaimsVerification(
            createStorageVerificationPageStore(fsBackend, "/"),
            verificationByPage,
          );
        }
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(kb.language),
          conceptType,
        });
      },
      {
        authorName: auth.actorName,
        ...(principal.email ? { authorEmail: principal.email } : {}),
      },
    );
    if (revision?.sha) {
      this.storageManager.setHeadSha(kbId, revision.sha);
    }

    const storedMarkdown = await storage.read(proposal.path);
    await this.indexer.indexPage(kb, proposal.path, storedMarkdown);
    await this.refreshKbPageCount(kbId, kb.workspaceId);
    await this.invalidatePageClaimsCache(kbId, proposal.path);

    const updated = await this.db.updateKbProposalStatus(kbId, proposalId, {
      status: "approved",
      reviewerUserId: principal.userId ?? null,
      reviewerEmail: principal.email ?? null,
      reviewNote: input.note?.trim() || null,
      appliedCommitSha: revision?.sha ?? null,
      reviewedAt: now,
      updatedAt: now,
    });
    if (!updated) {
      throw notFound(`Proposal "${proposalId}" not found.`);
    }

    await this.recordAudit(
      auth,
      kb.workspaceId,
      "proposal.approve",
      "kb_proposal",
      proposalId,
      {
        kbId,
        path: proposal.path,
        appliedCommitSha: revision?.sha ?? null,
        forced: Boolean(input.force),
      },
      resolved,
    );

    return {
      proposal: updated,
      page: buildOkfPage(proposal.path, storedMarkdown),
    };
  }

  async rejectProposal(
    auth: AuthActor,
    kbId: string,
    proposalId: string,
    input: ReviewProposalInput = {},
  ): Promise<{ proposal: KbProposal }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const record = await this.db.getKbProposal(kbId, proposalId);
    if (!record) {
      throw notFound(`Proposal "${proposalId}" not found.`);
    }
    if (record.proposal.status !== "open") {
      throw conflict(
        `Proposal "${proposalId}" is already ${record.proposal.status}.`,
      );
    }

    const principal = toPrincipal(auth);
    const now = new Date().toISOString();
    const updated = await this.db.updateKbProposalStatus(kbId, proposalId, {
      status: "rejected",
      reviewerUserId: principal.userId ?? null,
      reviewerEmail: principal.email ?? null,
      reviewNote: input.note?.trim() || null,
      appliedCommitSha: null,
      reviewedAt: now,
      updatedAt: now,
    });
    if (!updated) {
      throw notFound(`Proposal "${proposalId}" not found.`);
    }

    await this.recordAudit(
      auth,
      kb.workspaceId,
      "proposal.reject",
      "kb_proposal",
      proposalId,
      {
        kbId,
        path: record.proposal.path,
        reviewNote: input.note?.trim() || null,
      },
      resolved,
    );

    return { proposal: updated };
  }

  async checkDiffDrift(
    auth: AuthActor,
    kbId: string,
    input: CheckDiffRequest,
  ): Promise<CheckDiffResponse> {
    const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
    const parsedFiles = mergeDiffFiles(input.gitDiff, input.changedFiles);
    const checkedFiles = parsedFiles.map((entry) => entry.path);

    if (parsedFiles.length === 0) {
      return {
        kbId: kb.id,
        kbName: kb.name,
        checkedFiles: [],
        affectedPages: [],
        hasDrift: false,
        totalAffectedPages: 0,
        totalAffectedClaims: 0,
      };
    }

    const [pages, allPageClaims] = await Promise.all([
      this.getCachedPagesForKb(kb),
      this.db.listKbPageClaims(kb.id),
    ]);

    const pagesByPath = new Map<string, OkfPageSummary>(
      pages.map((page) => [page.path, page]),
    );
    const candidatePaths = new Set<string>([
      ...pagesByPath.keys(),
      ...allPageClaims.keys(),
    ]);

    const affectedPages: DiffAffectedPage[] = [];

    for (const pagePath of candidatePaths) {
      const pageSummary = pagesByPath.get(pagePath);
      const claimsRecord = allPageClaims.get(pagePath);
      const affectedClaims: DiffAffectedClaim[] = [];
      const seenClaimEvidence = new Set<string>();

      for (const claim of claimsRecord?.claims ?? []) {
        for (const ev of claim.evidence) {
          const parsedEvidence = parseEvidenceFileAndRange(ev.resource);
          if (!parsedEvidence) continue;

          for (const changed of parsedFiles) {
            if (!pathsMatch(parsedEvidence.path, changed.path)) continue;
            let reason: DiffAffectedClaim["reason"] | null = null;
            if (changed.deleted) {
              reason = "file_deleted";
            } else if (parsedEvidence.range && changed.hunks.length > 0) {
              const overlaps = changed.hunks.some(
                (hunk) =>
                  hunk.start <= parsedEvidence.range!.end &&
                  hunk.end >= parsedEvidence.range!.start,
              );
              if (overlaps) {
                reason = "line_overlap";
              }
            } else {
              reason = "file_changed";
            }

            if (!reason) continue;
            const dedupeKey = `${claim.id}::${ev.resource}::${reason}`;
            if (seenClaimEvidence.has(dedupeKey)) continue;
            seenClaimEvidence.add(dedupeKey);
            affectedClaims.push({
              claimId: claim.id,
              statement: claim.statement,
              evidenceUri: ev.resource,
              reason,
            });
          }
        }
      }

      const matchedSources: string[] = [];
      const seenSources = new Set<string>();
      for (const source of pageSummary?.sources ?? []) {
        const parsedSource = parseEvidenceFileAndRange(source.resource);
        if (!parsedSource) continue;
        if (
          parsedFiles.some((changed) =>
            pathsMatch(parsedSource.path, changed.path),
          )
        ) {
          if (!seenSources.has(source.resource)) {
            seenSources.add(source.resource);
            matchedSources.push(source.resource);
          }
        }
      }

      if (affectedClaims.length === 0 && matchedSources.length === 0) {
        continue;
      }

      const status = pageSummary?.status ?? "draft";
      const verifiedCount = pageSummary?.verified.length ?? 0;
      const isProtected =
        kb.protectStablePages === true &&
        (status === "stable" || verifiedCount > 0);
      const hasDeletion = affectedClaims.some(
        (item) => item.reason === "file_deleted",
      );
      const suggestedAction = hasDeletion
        ? "Source file deleted — inspect claims with kb_inspect_page_claims, retract or re-anchor evidence, and submit an update via kb_propose_page."
        : affectedClaims.length > 0
          ? isProtected
            ? "Protected page has drifted claims — inspect with kb_inspect_page_claims and submit a proposal via kb_propose_page."
            : "Inspect drifted claims with kb_inspect_page_claims and update documentation and claims."
          : "Referenced source file changed — verify page accuracy and update claims if behavior changed.";

      affectedPages.push({
        path: pagePath,
        title: pageSummary?.title ?? path.posix.basename(pagePath, ".md"),
        status,
        verifiedCount,
        affectedClaims,
        matchedSources,
        suggestedAction,
      });
    }

    affectedPages.sort(
      (a, b) =>
        b.affectedClaims.length - a.affectedClaims.length ||
        a.path.localeCompare(b.path),
    );

    const totalAffectedPages = affectedPages.length;
    const totalAffectedClaims = affectedPages.reduce(
      (sum, item) => sum + item.affectedClaims.length,
      0,
    );
    const hasDrift = totalAffectedPages > 0;

    return {
      kbId: kb.id,
      kbName: kb.name,
      checkedFiles,
      affectedPages,
      hasDrift,
      totalAffectedPages,
      totalAffectedClaims,
      ...(input.includePrompt && hasDrift
        ? {
            repairPrompt: buildDriftRepairPrompt(
              kb,
              checkedFiles,
              affectedPages,
            ),
          }
        : {}),
    };
  }

  async listSources(auth: AuthActor, kbId: string): Promise<DataSource[]> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.db.listDataSources(kbId);
  }

  async listSourcesPaginated(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery,
  ): Promise<{ sources: DataSource[]; pagination: PaginationMeta }> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const { items, total } = await this.db.listDataSourcesPaginated(kbId, {
      limit: query.pageSize,
      offset: query.offset,
      sortBy: query.sortBy ?? "createdAt",
      sortOrder: query.sortOrder,
      q: query.q,
    });
    return {
      sources: items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async listSourceChunks(
    auth: AuthActor,
    kbId: string,
    sourceId: string,
  ): Promise<{
    source: DataSource;
    chunks: Array<{
      id: string;
      sourceId: string;
      kbId: string;
      chunkIndex: number;
      content: string;
      heading?: string;
      metadata: Record<string, unknown>;
    }>;
  }> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const source = await this.db.getDataSource(kbId, sourceId);
    if (!source) throw notFound(`Data source "${sourceId}" not found.`);
    const rawChunks = await this.db.listSourceChunks(kbId, sourceId);
    const chunks = rawChunks.map((chunk) => {
      const metadata = chunk.metadata;
      const heading =
        typeof metadata.heading === "string" ? metadata.heading : undefined;
      return {
        id: chunk.id,
        sourceId: chunk.sourceId,
        kbId: chunk.kbId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        ...(heading ? { heading } : {}),
        metadata,
      };
    });
    return { source, chunks };
  }

  async listSourceChunksPaginated(
    auth: AuthActor,
    kbId: string,
    sourceId: string,
    query: ParsedPaginationQuery,
  ): Promise<{
    source: DataSource;
    chunks: Array<{
      id: string;
      sourceId: string;
      kbId: string;
      chunkIndex: number;
      content: string;
      heading?: string;
      metadata: Record<string, unknown>;
    }>;
    pagination: PaginationMeta;
  }> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const source = await this.db.getDataSource(kbId, sourceId);
    if (!source) throw notFound(`Data source "${sourceId}" not found.`);
    const { items, total } = await this.db.listSourceChunksPaginated(
      kbId,
      sourceId,
      {
        limit: query.pageSize,
        offset: query.offset,
        sortBy: query.sortBy ?? "chunkIndex",
        sortOrder: query.sortOrder,
        q: query.q,
      },
    );
    const chunks = items.map((chunk) => {
      const metadata = chunk.metadata;
      const heading =
        typeof metadata.heading === "string" ? metadata.heading : undefined;
      return {
        id: chunk.id,
        sourceId: chunk.sourceId,
        kbId: chunk.kbId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        ...(heading ? { heading } : {}),
        metadata,
      };
    });
    return {
      source,
      chunks,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async ingestSource(
    auth: AuthActor,
    kbId: string,
    input: IngestSourceParams,
  ): Promise<DataSource> {
    const resolved = await this.requireKbPermission(auth, kbId, "source:write");
    const { kb } = resolved;
    const sourceId = `src_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const now = new Date().toISOString();
    const config = {
      ...(input.config ?? {}),
      ...(input.filename ? { filename: input.filename } : {}),
    };

    const rawSha256 = computeUploadRawHash(input);
    let deduplicatedFrom: string | undefined;
    let fetched: Awaited<ReturnType<typeof fetchSourceContent>> | null = null;

    if (input.type === "upload" && rawSha256) {
      const existingMatch = await this.findReusableUploadSource(
        kbId,
        rawSha256,
      );
      if (existingMatch) {
        const storedDoc = await this.storageManager.readSourceDocument(
          kbId,
          existingMatch.id,
        );
        if (storedDoc) {
          deduplicatedFrom = existingMatch.id;
          fetched = {
            markdown: storedDoc.markdown,
            pages: storedDoc.pages,
            contentHash: storedDoc.contentHash,
            uri: input.uri ?? `doc://${sourceId}`,
            mimeType:
              typeof existingMatch.metadata.mimeType === "string"
                ? existingMatch.metadata.mimeType
                : (input.mimeType ?? "text/markdown"),
            metadata: {
              ...existingMatch.metadata,
              deduplicatedFrom: existingMatch.id,
              rawSha256,
            },
          };
        }
      }
    }

    if (!fetched) {
      fetched = await withSpan(
        this.logger,
        "docreader.parse",
        { kbId, sourceId, sourceType: input.type, name: input.name },
        () =>
          fetchSourceContent({
            type: input.type,
            name: input.name,
            kbId,
            sourceId,
            uri: input.uri,
            filename: input.filename,
            content: input.content,
            contentBase64: input.contentBase64,
            rawBytes: input.rawBytes,
            mimeType: input.mimeType,
            config,
            dataDir: this.config.dataDir,
            docreaderUrl: this.config.docreaderUrl,
            docreaderAuthToken: this.config.docreaderAuthToken,
            docreaderTimeoutMs: this.config.docreaderTimeoutMs,
            requestId: auth.requestId,
          }),
      );
      if (rawSha256) {
        fetched.metadata = { ...fetched.metadata, rawSha256 };
      }
    }

    const splitChunks = await splitSourceText(fetched.markdown, {
      sourceId,
      name: input.name,
      mimeType: fetched.mimeType,
    });

    let rawObjectKey: string | undefined;
    const rawFilename = input.filename ?? `${input.name}.md`;
    if (input.rawBytes) {
      rawObjectKey = await this.storageManager.saveRawSourceArtifact(
        kbId,
        sourceId,
        rawFilename,
        input.rawBytes,
        input.mimeType,
      );
    } else if (input.contentBase64) {
      rawObjectKey = await this.storageManager.saveRawSourceArtifact(
        kbId,
        sourceId,
        rawFilename,
        new Uint8Array(Buffer.from(input.contentBase64, "base64")),
        input.mimeType,
      );
    } else if (input.content !== undefined) {
      rawObjectKey = await this.storageManager.saveRawSourceArtifact(
        kbId,
        sourceId,
        rawFilename,
        input.content,
        input.mimeType ?? "text/markdown",
      );
    }

    await this.storageManager.saveSourceDocument(kbId, {
      sourceId,
      markdown: fetched.markdown,
      pages: fetched.pages,
      contentHash: fetched.contentHash,
      uri: fetched.uri,
      ...(typeof fetched.metadata.repoRoot === "string"
        ? { repoRoot: fetched.metadata.repoRoot }
        : {}),
      ...(rawObjectKey ? { rawObjectKey } : {}),
    });

    const source: DataSource = {
      id: sourceId,
      kbId,
      type: input.type,
      name: input.name,
      ...(fetched.uri ? { uri: fetched.uri } : {}),
      status: "ready",
      config,
      contentHash: fetched.contentHash,
      metadata: {
        ...fetched.metadata,
        mimeType: fetched.mimeType,
        chunkCount: splitChunks.length,
        objectStoreBackend: this.storageManager.objectStore.backend,
        ...(rawObjectKey ? { rawObjectKey } : {}),
        ...(deduplicatedFrom ? { deduplicatedFrom } : {}),
      },
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.upsertDataSource(source);
    const chunkRecords = splitChunks.map((chunk) => ({
      id: `${sourceId}_chunk_${chunk.chunkIndex}`,
      sourceId,
      kbId,
      chunkIndex: chunk.chunkIndex,
      content: chunk.content,
      metadata: chunk.metadata,
    }));
    await this.db.replaceSourceChunks(kbId, sourceId, chunkRecords);
    await this.indexer.syncSourceChunkEmbeddings(
      kbId,
      sourceId,
      source.name,
      chunkRecords,
    );

    await this.invalidatePageClaimsCache(kbId);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "source.create",
      "data_source",
      source.id,
      { kbId, type: source.type, name: source.name },
      resolved,
    );

    return source;
  }

  async syncSource(
    auth: AuthActor,
    kbId: string,
    sourceId: string,
  ): Promise<{ source: DataSource; driftIssues: GroundingIssue[] }> {
    const resolved = await this.requireKbPermission(auth, kbId, "source:write");
    const { kb } = resolved;
    const existing = await this.db.getDataSource(kbId, sourceId);
    if (!existing) throw notFound(`Data source "${sourceId}" not found.`);

    const now = new Date().toISOString();
    let updatedSource: DataSource;

    if (existing.type !== "upload") {
      try {
        const fetched = await fetchSourceContent({
          type: existing.type,
          name: existing.name,
          kbId,
          sourceId,
          uri: existing.uri,
          config: existing.config,
          dataDir: this.config.dataDir,
          docreaderUrl: this.config.docreaderUrl,
          docreaderAuthToken: this.config.docreaderAuthToken,
          docreaderTimeoutMs: this.config.docreaderTimeoutMs,
          requestId: auth.requestId,
        });

        const splitChunks = await splitSourceText(fetched.markdown, {
          sourceId,
          name: existing.name,
          mimeType: fetched.mimeType,
        });

        await this.storageManager.saveSourceDocument(kbId, {
          sourceId,
          markdown: fetched.markdown,
          pages: fetched.pages,
          contentHash: fetched.contentHash,
          uri: fetched.uri,
          ...(typeof fetched.metadata.repoRoot === "string"
            ? { repoRoot: fetched.metadata.repoRoot }
            : {}),
        });

        updatedSource = {
          ...existing,
          ...(fetched.uri ? { uri: fetched.uri } : {}),
          status: "ready",
          contentHash: fetched.contentHash,
          metadata: {
            ...existing.metadata,
            ...fetched.metadata,
            mimeType: fetched.mimeType,
            chunkCount: splitChunks.length,
          },
          lastSyncedAt: now,
          error: undefined,
          updatedAt: now,
        };
        await this.db.upsertDataSource(updatedSource);
        const chunkRecords = splitChunks.map((chunk) => ({
          id: `${sourceId}_chunk_${chunk.chunkIndex}`,
          sourceId,
          kbId,
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          metadata: chunk.metadata,
        }));
        await this.db.replaceSourceChunks(kbId, sourceId, chunkRecords);
        await this.indexer.syncSourceChunkEmbeddings(
          kbId,
          sourceId,
          updatedSource.name,
          chunkRecords,
        );
      } catch (error) {
        updatedSource = {
          ...existing,
          status: "error",
          error: errorMessage(error),
          updatedAt: now,
        };
        await this.db.upsertDataSource(updatedSource);
        throw error;
      }
    } else {
      updatedSource = {
        ...existing,
        lastSyncedAt: now,
        updatedAt: now,
      };
      await this.db.upsertDataSource(updatedSource);
    }

    const { issues } = await this.claimsService.inspectKbClaims(kbId);
    await this.invalidatePageClaimsCache(kbId);
    const storage = await this.storageManager.initializeKbStorage(kbId);
    const { revision: syncRev } = await storage.runBatch(
      `Log source sync for ${existing.name}`,
      async (fsBackend) => {
        await appendKbLogEntry(fsBackend, {
          at: now,
          action: "sync",
          summary: `Synced source \`${existing.name}\` (\`${sourceId}\`, drift issues: ${issues.length})`,
        });
      },
      { authorName: auth.actorName },
    );
    if (syncRev?.sha) {
      this.storageManager.setHeadSha(kbId, syncRev.sha);
    }
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "source.sync",
      "data_source",
      sourceId,
      { kbId, driftIssueCount: issues.length },
      resolved,
    );
    return { source: updatedSource, driftIssues: issues };
  }

  async deleteSource(
    auth: AuthActor,
    kbId: string,
    sourceId: string,
  ): Promise<void> {
    const resolved = await this.requireKbPermission(auth, kbId, "source:write");
    const { kb } = resolved;
    const deleted = await this.db.deleteDataSource(kbId, sourceId);
    if (!deleted) throw notFound(`Data source "${sourceId}" not found.`);
    await this.indexer.deleteSourceChunkEmbeddings(kbId, sourceId);
    await this.storageManager.deleteSourceDocument(kbId, sourceId);
    await this.invalidatePageClaimsCache(kbId);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "source.delete",
      "data_source",
      sourceId,
      { kbId },
      resolved,
    );
  }

  async reindexKnowledgeBase(
    auth: AuthActor,
    kbId: string,
  ): Promise<{
    kbId: string;
    pageCount: number;
    sectionCount: number;
    sourceChunkCount: number;
    embeddingCount: number;
    hybridEnabled: boolean;
    rerankEnabled: boolean;
    embeddingModel?: string;
  }> {
    const resolved = await this.requireKbPermission(auth, kbId, "page:write");
    const { kb } = resolved;
    const storage = await this.storageManager.initializeKbStorage(kb.id);

    const { pageCount, sectionCount } = await this.indexer.reindexKnowledgeBase(
      kb,
      storage,
    );
    const { sourceChunkCount } =
      await this.indexer.reindexSourceChunkEmbeddings(kb.id);

    const hybridEnabled = this.embeddingService.isEnabled();
    const rerankEnabled = this.embeddingService.isRerankEnabled();
    const embeddingModel = hybridEnabled
      ? this.embeddingService.getModelId()
      : undefined;
    const embeddingCount = embeddingModel
      ? await this.db.countKbEmbeddings(kb.id, embeddingModel)
      : 0;

    const headSha = await storage.getHeadSha();
    if (headSha) {
      this.storageManager.setHeadSha(kb.id, headSha);
    }

    const now = new Date().toISOString();
    const updatedAt =
      now === kb.updatedAt ? new Date(Date.parse(now) + 1).toISOString() : now;
    await this.db.updateKnowledgeBase(kb.id, {
      pageCount,
      updatedAt,
    });
    await this.invalidateKbMetaCache(kb.id, kb.workspaceId);
    await this.invalidatePageClaimsCache(kb.id);

    await this.recordAudit(
      auth,
      kb.workspaceId,
      "kb.reindex",
      "knowledge_base",
      kb.id,
      {
        pageCount,
        sectionCount,
        sourceChunkCount,
        embeddingCount,
        hybridEnabled,
        rerankEnabled,
        ...(embeddingModel ? { embeddingModel } : {}),
      },
      resolved,
    );

    return {
      kbId: kb.id,
      pageCount,
      sectionCount,
      sourceChunkCount,
      embeddingCount,
      hybridEnabled,
      rerankEnabled,
      ...(embeddingModel ? { embeddingModel } : {}),
    };
  }

  async triggerCompile(
    auth: AuthActor,
    kbId: string,
    params: TriggerCompileParams = {},
  ): Promise<CompileJob> {
    const resolved = await this.requireKbPermission(auth, kbId, "compile:run");
    const { kb } = resolved;
    await this.assertWorkspaceTokenQuota(kb.workspaceId);
    if (params.resumeJobId) {
      const priorJob = await this.db.getCompileJob(params.resumeJobId);
      if (!priorJob) {
        throw notFound(`Compile job "${params.resumeJobId}" not found.`);
      }
      if (priorJob.kbId !== kb.id) {
        throw badRequest(
          `Compile job "${params.resumeJobId}" does not belong to knowledge base "${kb.id}".`,
        );
      }
    }
    const now = new Date().toISOString();
    const job: CompileJob = {
      id: `job_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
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
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "compile.trigger",
      "compile_job",
      job.id,
      { kbId: kb.id, mode: params.mode ?? "full" },
      resolved,
    );
    await this.jobQueue.publishEvent({
      jobId: job.id,
      kbId: kb.id,
      status: job.status,
      progress: job.progress,
      message: job.message,
    });
    await this.jobQueue.notifyWorkerWakeup(job.id);

    if (this.config.serverRole !== "api") {
      if (this.onLocalJobQueued) {
        this.onLocalJobQueued();
      } else {
        this.jobQueue.enqueue(kb.id, job.id, async () => {
          await this.executeCompileJob(job, kb, params);
        });
      }
    }

    return job;
  }

  async claimNextPendingJob(): Promise<{
    job: CompileJob;
    options: TriggerCompileParams;
  } | null> {
    const job = await this.db.claimNextPendingCompileJob();
    if (!job) return null;
    const rawOptions = await this.db.getCompileJobOptions(job.id);
    const options: TriggerCompileParams = rawOptions;
    return { job, options };
  }

  async runClaimedCompileJob(
    job: CompileJob,
    params: TriggerCompileParams,
  ): Promise<void> {
    const kb = await this.db.getKnowledgeBase(job.kbId);
    if (!kb) {
      await this.db.upsertCompileJob({
        ...job,
        status: "failed",
        currentStep: "failed",
        error: `Knowledge base "${job.kbId}" not found.`,
        message: `Compile failed: knowledge base "${job.kbId}" not found.`,
        finishedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      return;
    }
    await this.executeCompileJob(job, kb, params);
  }

  async listCompileJobs(auth: AuthActor, kbId: string): Promise<CompileJob[]> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    return this.db.listCompileJobs(kbId);
  }

  async listCompileJobsPaginated(
    auth: AuthActor,
    kbId: string,
    query: ParsedPaginationQuery,
  ): Promise<{ jobs: CompileJob[]; pagination: PaginationMeta }> {
    await this.requireKbPermission(auth, kbId, "kb:read");
    const { items, total } = await this.db.listCompileJobsPaginated(kbId, {
      limit: query.pageSize,
      offset: query.offset,
      sortBy: query.sortBy ?? "createdAt",
      sortOrder: query.sortOrder,
      q: query.q,
    });
    return {
      jobs: items,
      pagination: buildPaginationMeta(total, query.offset, query.pageSize),
    };
  }

  async getCompileJob(auth: AuthActor, jobId: string): Promise<CompileJob> {
    const job = await this.db.getCompileJob(jobId);
    if (!job) throw notFound(`Compile job "${jobId}" not found.`);
    const kb = await this.db.getKnowledgeBase(job.kbId);
    if (kb) {
      await this.authService.assertKbPermission(auth, job.kbId, "kb:read");
    } else {
      await this.authService.assertWorkspacePermission(
        auth,
        job.workspaceId,
        "kb:read",
      );
      const principal = toPrincipal(auth);
      if (
        principal.allowedKbIds != null &&
        !principal.allowedKbIds.includes(job.kbId)
      ) {
        throw forbidden(
          `API key is not authorized for knowledge base "${job.kbId}".`,
        );
      }
    }
    return job;
  }

  private async executeCompileJob(
    initialJob: CompileJob,
    kb: KnowledgeBase,
    params: TriggerCompileParams,
  ): Promise<void> {
    const jobStart = performance.now();
    await withSpan(
      this.logger,
      "kb.compile",
      { jobId: initialJob.id, kbId: kb.id, mode: params.mode ?? "full" },
      async () => {
        await this.executeCompileJobInner(initialJob, kb, params, jobStart);
      },
    );
  }

  private async executeCompileJobInner(
    initialJob: CompileJob,
    kb: KnowledgeBase,
    params: TriggerCompileParams,
    jobStart: number,
  ): Promise<void> {
    let job: CompileJob = {
      ...initialJob,
      status: "planning",
      progress: 5,
      currentStep: "planning",
      message: "Preparing knowledge base compilation",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const persistJob = async (patch: Partial<CompileJob>): Promise<void> => {
      job = {
        ...job,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      await this.db.upsertCompileJob(job);
      await this.jobQueue.publishEvent({
        jobId: job.id,
        kbId: kb.id,
        status: job.status,
        progress: job.progress,
        message: job.message,
      });
    };

    await persistJob({});

    try {
      const storage = await this.storageManager.initializeKbStorage(kb.id);
      const fsBackend = new FsOkfStorage(storage.rootDir);
      const language = params.language ?? kb.language ?? "en";
      const compileMode: "full" | "incremental" =
        params.mode === "incremental" || params.mode === "update"
          ? "incremental"
          : "full";
      const initialProvenance = await snapshotGeneratedProvenance(
        fsBackend,
        "/",
      );
      const [sources, existingJobs] = await Promise.all([
        this.db.listDataSources(kb.id),
        this.db.listCompileJobs(kb.id),
      ]);
      const existingConceptPaths = await listWikiConceptPaths(fsBackend, "/");
      const existingPages = existingConceptPaths.map((p) =>
        p.replace(/^\/+/u, ""),
      );

      const kbInstructions = (await fsBackend.exists("/INSTRUCTIONS.md"))
        ? (await fsBackend.read("/INSTRUCTIONS.md")).trim()
        : "";
      const mergedInstructions = [kbInstructions, params.instructions?.trim()]
        .filter((part): part is string => Boolean(part && part.length > 0))
        .join("\n\n");

      const protectedVerifiedPages: string[] = [];
      const existingPageTitles: Record<string, string> = {};
      const referencedSourceIds = new Set<string>();
      for (const relPage of existingPages) {
        const md = await fsBackend.read(relPage);
        const fields = parseFrontmatterFields(md) ?? {};
        if (typeof fields.title === "string" && fields.title.trim()) {
          existingPageTitles[relPage] = fields.title.trim();
        }
        if (hasHumanVerification(extractActorEvents(fields.verified))) {
          protectedVerifiedPages.push(relPage);
        }
        for (const src of extractOkfSources(fields.sources)) {
          const docMatch = /^doc:\/\/([^/#]+)/u.exec(src.resource);
          if (docMatch?.[1]) {
            referencedSourceIds.add(decodeURIComponent(docMatch[1]));
          }
        }
      }
      const protectedVerifiedSet = params.force
        ? new Set<string>()
        : new Set(protectedVerifiedPages);

      const { issues: driftIssues } =
        existingPages.length > 0
          ? await this.claimsService.inspectKbClaims(kb.id, existingPages)
          : { issues: [] };
      const driftPages = Array.from(
        new Set(driftIssues.map((issue) => issue.page)),
      );
      const driftSummary = driftIssues.map(
        (issue) =>
          `${issue.page}: ${issue.kind} claim ${issue.claimId} (${issue.resources.join(", ")})`,
      );

      const persistedClaims = await this.db.listKbPageClaims(kb.id);
      for (const record of persistedClaims.values()) {
        for (const claim of record.claims) {
          for (const ev of claim.evidence) {
            const docMatch = /^doc:\/\/([^/#]+)/u.exec(ev.resource);
            if (docMatch?.[1]) {
              referencedSourceIds.add(decodeURIComponent(docMatch[1]));
            }
          }
        }
      }

      const lastCompleteJob = existingJobs.find(
        (candidate) => candidate.status === "complete",
      );
      const lastCompiledAt =
        lastCompleteJob?.finishedAt ?? lastCompleteJob?.updatedAt ?? null;
      const changedSourceIds = sources
        .filter((source) => {
          if (source.status !== "ready") return false;
          if (!lastCompiledAt) return true;
          if (source.updatedAt > lastCompiledAt) return true;
          if (source.lastSyncedAt && source.lastSyncedAt > lastCompiledAt) {
            return true;
          }
          return !referencedSourceIds.has(source.id);
        })
        .map((source) => source.id);

      const externalUriBySourceId = new Map<string, string>();
      for (const source of sources) {
        const candidate =
          typeof source.metadata.externalUri === "string"
            ? source.metadata.externalUri
            : source.uri;
        if (candidate && isExternalEvidenceUri(candidate)) {
          externalUriBySourceId.set(source.id, candidate.replace(/#.*$/u, ""));
        }
      }

      const mapEvidenceResource = (resource: string): string => {
        const docMatch = /^doc:\/\/([^/#]+)(#.*)?$/u.exec(resource);
        if (!docMatch) return resource;
        const sourceId = decodeURIComponent(docMatch[1] ?? "");
        const externalBase = externalUriBySourceId.get(sourceId);
        return externalBase ? `${externalBase}${docMatch[2] ?? ""}` : resource;
      };

      const { descriptors, contentReaders } =
        await this.buildCompilerSourceCatalog(kb.id, sources);
      const repoExplorer = await this.buildCompilerRepoExplorer(kb.id, sources);

      const persistedOptions: Record<string, unknown> = {
        ...(await this.db.getCompileJobOptions(job.id)),
        ...params,
      };
      let resumedCheckpoint: CompileCheckpoint | null = null;
      if (params.resumeJobId) {
        const priorJob = await this.db.getCompileJob(params.resumeJobId);
        if (!priorJob) {
          throw new Error(
            `Resume compile job "${params.resumeJobId}" not found.`,
          );
        }
        if (priorJob.kbId !== kb.id) {
          throw new Error(
            `Resume compile job "${params.resumeJobId}" does not belong to knowledge base "${kb.id}".`,
          );
        }
        const priorOptions = await this.db.getCompileJobOptions(
          params.resumeJobId,
        );
        resumedCheckpoint = extractCompileCheckpoint(priorOptions);
      }

      let checkpointPlan: WikiPlan | undefined = resumedCheckpoint?.plan;
      const checkpointCompletedPages = new Set<string>(
        (resumedCheckpoint?.completedPages ?? []).map(normalizePagePath),
      );
      const saveCheckpoint = async (): Promise<void> => {
        const checkpoint: CompileCheckpoint = {
          ...(checkpointPlan ? { plan: checkpointPlan } : {}),
          completedPages: Array.from(checkpointCompletedPages),
        };
        await this.db.saveCompileJobOptions(job.id, {
          ...persistedOptions,
          checkpoint,
        });
      };
      if (checkpointPlan || checkpointCompletedPages.size > 0) {
        await saveCheckpoint();
      }

      let plannedPaths: string[] = checkpointPlan
        ? checkpointPlan.pages.map((p) => normalizePagePath(p.path))
        : [];
      const completedPaths = new Set<string>(checkpointCompletedPages);
      const producerActor = "okf-kb/compiler";
      let compileInputTokens = 0;
      let compileOutputTokens = 0;

      const ports: WikiCompilerPorts = {
        listSources: async () => descriptors,
        readSource: async (sourceId, range) => {
          const reader = contentReaders.get(sourceId);
          if (!reader) {
            throw new Error(`Source not found: ${sourceId}`);
          }
          const fullText = await reader();
          const sliced = sliceSourceText(fullText, range);
          compileInputTokens += estimateTokens(sliced);
          return sliced;
        },
        listRepoFiles: (input) => repoExplorer.listRepoFiles(input),
        readRepoFile: (input) => repoExplorer.readRepoFile(input),
        listExistingPages: async () => {
          const paths = await listWikiConceptPaths(fsBackend, "/");
          return paths.map((p) => p.replace(/^\/+/u, ""));
        },
        readPage: async (pagePath) => {
          const clean = normalizePagePath(pagePath);
          if (!(await fsBackend.exists(clean))) return null;
          return fsBackend.read(clean);
        },
        writePage: async (pagePath, markdown) => {
          const clean = normalizePagePath(pagePath);
          if (protectedVerifiedSet.has(clean)) {
            return;
          }
          const repaired = repairOkfFrontmatter(
            markdown,
            clean,
            resolveConceptTypeLabel(language),
          ).content;
          compileOutputTokens += estimateTokens(repaired);
          await fsBackend.write(clean, repaired);
        },
        lintPage: async (pagePath, markdown) => {
          const clean = normalizePagePath(pagePath);
          const existing = new Set(
            (await listWikiConceptPaths(fsBackend, "/")).map((p) =>
              p.replace(/^\/+/u, ""),
            ),
          );
          existing.add(clean);
          return lintOkfPage(clean, markdown, { existingPages: existing }).map(
            ({ code, message }) => ({ code, message }),
          );
        },
        submitPlan: async (plan: WikiPlan) => {
          plannedPaths = plan.pages.map((p) => normalizePagePath(p.path));
          await persistJob({
            status: "generating",
            progress: 15,
            totalPages: plannedPaths.length,
            completedPages: 0,
            currentStep: "generating",
            message: `Planned ${plannedPaths.length} OKF page(s)`,
          });
          return { accepted: plannedPaths.length };
        },
        inspectClaims: async (pagePath) => {
          const clean = normalizePagePath(pagePath);
          const { claims } = await this.claimsService.inspectPageClaims(
            kb.id,
            clean,
          );
          return claims.map((claim) => ({
            id: claim.id,
            pagePath: clean,
            statement: claim.statement,
            status: claim.issue ? claim.issue.kind : "verified",
            evidence: claim.evidence.map((resource) => ({ resource })),
          }));
        },
        submitPage: async (input) => {
          const clean = normalizePagePath(input.path);
          completedPaths.add(clean);
          const pageContent = (await fsBackend.exists(clean))
            ? await fsBackend.read(clean)
            : "";
          const pageVersion = hashConceptBody(pageContent);

          const existingClaims =
            (await this.db.getPageClaims(kb.id, clean))?.claims ?? [];
          const existingByStatement = new Map(
            existingClaims.map((claim) => [claim.statement.trim(), claim.id]),
          );
          const targeted = new Set<string>();
          const operations: ClaimOperation[] = [];
          for (const id of input.retractedClaimIds ?? []) {
            if (!targeted.has(id)) {
              targeted.add(id);
              operations.push({ op: "retract", id });
            }
          }
          for (const id of input.confirmedClaimIds ?? []) {
            if (!targeted.has(id)) {
              targeted.add(id);
              operations.push({ op: "confirm", id });
            }
          }
          for (const proposed of input.claims ?? []) {
            if (proposed.evidence.length === 0) continue;
            const mappedEvidence = proposed.evidence.map((ev) => ({
              resource: mapEvidenceResource(ev.resource),
            }));
            const duplicateId = existingByStatement.get(
              proposed.statement.trim(),
            );
            if (duplicateId && !targeted.has(duplicateId)) {
              targeted.add(duplicateId);
              operations.push({
                op: "update",
                id: duplicateId,
                statement: proposed.statement,
                evidence: mappedEvidence,
              });
            } else if (!duplicateId) {
              operations.push({
                op: "add",
                statement: proposed.statement,
                evidence: mappedEvidence,
              });
            }
          }

          if (operations.length > 0) {
            await this.reconcileBestEffortClaims(
              kb.id,
              clean,
              operations,
              pageVersion,
              producerActor,
            );
          }

          const remaining = Math.max(
            0,
            plannedPaths.length - completedPaths.size,
          );
          return { completed: true, remaining };
        },
      };

      const result = await compileKnowledgeBaseWithAgent({
        kbName: kb.name,
        kbDescription: kb.description,
        kbMode: kb.mode,
        language,
        ports,
        mode: params.compilerMode ?? "auto",
        compileMode,
        force: params.force,
        targetSourceIds: params.sourceIds,
        changedSourceIds,
        driftPages,
        driftSummary,
        protectedVerifiedPages,
        existingPageTitles,
        maxPages: params.maxPages,
        ...(mergedInstructions ? { instructions: mergedInstructions } : {}),
        anthropicApiKey: this.config.anthropicApiKey,
        ...(checkpointPlan ? { initialPlan: checkpointPlan } : {}),
        ...(checkpointCompletedPages.size > 0
          ? { completedPagePaths: Array.from(checkpointCompletedPages) }
          : {}),
        onPlanCreated: async (plan) => {
          checkpointPlan = plan;
          await saveCheckpoint();
        },
        onPageCompleted: async (outcome) => {
          if (outcome.status === "completed") {
            checkpointCompletedPages.add(normalizePagePath(outcome.path));
            await saveCheckpoint();
          }
        },
        onProgress: async (progress) => {
          const pct =
            progress.phase === "planning"
              ? 10
              : progress.phase === "generating" && progress.totalPages
                ? Math.min(
                    80,
                    15 +
                      Math.round(
                        ((progress.completedPages ?? 0) / progress.totalPages) *
                          65,
                      ),
                  )
                : progress.phase === "finalizing"
                  ? 85
                  : progress.phase === "complete"
                    ? 90
                    : job.progress;
          await persistJob({
            status:
              progress.phase === "complete" ? "finalizing" : progress.phase,
            progress: pct,
            ...(progress.totalPages !== undefined
              ? { totalPages: progress.totalPages }
              : {}),
            ...(progress.completedPages !== undefined
              ? { completedPages: progress.completedPages }
              : {}),
            currentStep: progress.currentPage ?? progress.phase,
            message: progress.message,
          });
        },
      });

      await persistJob({
        status: "finalizing",
        progress: 90,
        currentStep: "finalizing",
        message: "Running OKF finalizer, Git commit, and H2 section indexing",
      });

      const finalized = await this.finalizeKbBundle(kb, {
        initialProvenance,
        language,
        producerActor: `okf-kb/${result.mode}`,
        commitMessage: `Compile OKF wiki (${compileMode}, ${result.completedCount} pages, ${result.mode})`,
        logAction: "compile",
        logSummary: `Compiled (${compileMode}, ${result.mode}): ${result.completedCount} page(s) updated`,
      });

      const lintSuffix =
        finalized.lintWarnings.length > 0
          ? ` (${finalized.lintWarnings.length} lint warning(s))`
          : "";
      await persistJob({
        status: "complete",
        progress: 100,
        totalPages: result.plan.pages.length,
        completedPages: result.completedCount,
        currentStep: "complete",
        message: `Compiled ${result.completedCount} page(s) and indexed ${finalized.sectionCount} H2 section(s)${lintSuffix}`,
        finishedAt: new Date().toISOString(),
      });
      this.metrics?.recordJobOutcome(
        "complete",
        Math.round((performance.now() - jobStart) * 100) / 100,
      );
      const fallbackInputChars = sources.reduce((sum, source) => {
        const count = source.metadata.char_count;
        return sum + (typeof count === "number" && count > 0 ? count : 0);
      }, 0);
      const estimatedInputTokens =
        compileInputTokens > 0
          ? compileInputTokens
          : Math.ceil(fallbackInputChars / 4);
      await this.recordUsageBestEffort(
        kb.workspaceId,
        kb.id,
        "compile",
        estimatedInputTokens,
        compileOutputTokens,
        result.mode,
        {
          jobId: job.id,
          compileMode,
          completedPages: result.completedCount,
        },
      );
    } catch (error) {
      await persistJob({
        status: "failed",
        currentStep: "failed",
        error: errorMessage(error),
        message: `Compile failed: ${errorMessage(error)}`,
        finishedAt: new Date().toISOString(),
      });
      this.metrics?.recordJobOutcome(
        "failed",
        Math.round((performance.now() - jobStart) * 100) / 100,
      );
    }
  }

  private async reconcileBestEffortClaims(
    kbId: string,
    page: string,
    operations: readonly ClaimOperation[],
    pageVersion: string,
    actor: string,
  ): Promise<void> {
    try {
      await this.claimsService.reconcilePageClaims(
        kbId,
        page,
        operations,
        pageVersion,
        actor,
      );
      return;
    } catch {
      // Fall back to applying operations individually so one unresolvable URI does not drop valid claims
      for (const op of operations) {
        try {
          await this.claimsService.reconcilePageClaims(
            kbId,
            page,
            [op],
            pageVersion,
            actor,
          );
        } catch (opError) {
          this.logger.warn("claims_operation_skipped", {
            kbId,
            page,
            op: op.op,
            error: errorMessage(opError),
          });
        }
      }
    }
  }

  private async finalizeKbBundle(
    kb: KnowledgeBase,
    options: {
      initialProvenance: Awaited<
        ReturnType<typeof snapshotGeneratedProvenance>
      >;
      language: string;
      producerActor: string;
      commitMessage: string;
      logAction?: string;
      logSummary?: string;
    },
  ): Promise<{
    revisionSha: string | null;
    pageCount: number;
    sectionCount: number;
    lintWarnings: OkfLintWarning[];
  }> {
    const storage = await this.storageManager.initializeKbStorage(kb.id);
    const now = new Date().toISOString();
    const resourcesByPage =
      await this.claimsService.collectSourceResourcesByPage(kb.id);
    const allClaims = await this.db.listKbPageClaims(kb.id);
    const { issues } = await this.claimsService.inspectKbClaims(kb.id);
    const pagesWithIssues = new Set(issues.map((issue) => issue.page));

    const verificationByPage = new Map<
      string,
      ClaimsVerificationEvent | null
    >();
    for (const [page, record] of allClaims) {
      const fullPath = `/${page.replace(/^\/+/u, "")}`;
      if (record.claims.length > 0 && !pagesWithIssues.has(page)) {
        verificationByPage.set(fullPath, {
          by: record.verification?.by ?? options.producerActor,
          at: record.verification?.at ?? now,
        });
      } else {
        verificationByPage.set(fullPath, null);
      }
    }

    let lintWarnings: OkfLintWarning[] = [];

    const { revision } = await storage.runBatch(
      options.commitMessage,
      async (fsBackend) => {
        await synchronizeClaimSources(fsBackend, resourcesByPage, "/");
        await synchronizeClaimsVerification(
          createStorageVerificationPageStore(fsBackend, "/"),
          verificationByPage,
        );
        await finalizeGeneratedProvenance(
          fsBackend,
          options.initialProvenance,
          now,
          options.producerActor,
          { rootPath: "/" },
        );
        await synchronizeWikiIndexes(fsBackend, {
          rootPath: "/",
          labels: resolveIndexLabels(options.language),
          conceptType: resolveConceptTypeLabel(options.language),
        });
        const lintReport = await lintOkfBundle(fsBackend, { rootPath: "/" });
        lintWarnings = lintReport.warnings;
        await appendKbLogEntry(fsBackend, {
          at: now,
          action: options.logAction ?? "finalize",
          summary: `${options.logSummary ?? options.commitMessage} — ${lintReport.pageCount} total page(s), ${lintWarnings.length} lint warning(s)`,
        });
      },
      { authorName: "OKF KB Compiler" },
    );

    const revisionSha = revision?.sha ?? (await storage.getHeadSha());
    if (revisionSha) {
      this.storageManager.setHeadSha(kb.id, revisionSha);
    }

    const { pageCount, sectionCount } = await this.indexer.reindexKnowledgeBase(
      kb,
      storage,
    );
    await this.db.updateKnowledgeBase(kb.id, {
      pageCount,
      updatedAt: new Date().toISOString(),
    });
    await this.invalidateKbMetaCache(kb.id, kb.workspaceId);
    await this.invalidatePageClaimsCache(kb.id);

    return {
      revisionSha,
      pageCount,
      sectionCount,
      lintWarnings,
    };
  }

  private async buildCompilerRepoExplorer(
    kbId: string,
    sources: readonly DataSource[],
  ): Promise<{
    listRepoFiles: NonNullable<WikiCompilerPorts["listRepoFiles"]>;
    readRepoFile: NonNullable<WikiCompilerPorts["readRepoFile"]>;
  }> {
    interface ResolvedGitRepo {
      sourceId: string;
      canonicalRoot: string;
      files: Array<{ path: string; bytes?: number }>;
    }

    const repos: ResolvedGitRepo[] = [];
    for (const source of sources) {
      if (source.status !== "ready" || source.type !== "git") continue;
      let rawRoot =
        typeof source.metadata.repoRoot === "string"
          ? source.metadata.repoRoot
          : undefined;
      if (!rawRoot) {
        const stored = await this.storageManager.readSourceDocument(
          kbId,
          source.id,
        );
        rawRoot = stored?.repoRoot;
      }
      if (!rawRoot) continue;
      const canonicalRoot = await realpath(rawRoot).catch(() => null);
      if (!canonicalRoot) continue;

      let files: Array<{ path: string; bytes?: number }> = [];
      if (Array.isArray(source.metadata.fileManifest)) {
        for (const item of source.metadata.fileManifest) {
          if (typeof item !== "object" || item === null) continue;
          const record = item as Record<string, unknown>;
          if (typeof record.path !== "string") continue;
          const clean = sanitizeRepoRelativePath(record.path);
          if (!clean) continue;
          files.push({
            path: clean,
            ...(typeof record.bytes === "number"
              ? { bytes: record.bytes }
              : {}),
          });
        }
      } else if (Array.isArray(source.metadata.files)) {
        for (const item of source.metadata.files) {
          if (typeof item !== "string") continue;
          const clean = sanitizeRepoRelativePath(item);
          if (clean) files.push({ path: clean });
        }
      } else {
        files = await walkRepoFilesSafe(canonicalRoot, this.config.maxGitFiles);
      }

      repos.push({ sourceId: source.id, canonicalRoot, files });
    }

    const selectRepos = (sourceId?: string): ResolvedGitRepo[] => {
      if (!sourceId) return repos;
      const cleanId = sourceId.trim();
      const matched = repos.filter(
        (repo) =>
          repo.sourceId === cleanId || cleanId.startsWith(`${repo.sourceId}::`),
      );
      if (matched.length === 0) {
        throw new Error(`Git repository source not found: ${sourceId}`);
      }
      return matched;
    };

    return {
      listRepoFiles: async (input = {}) => {
        const targetRepos = selectRepos(input.sourceId);
        const dirFilter =
          input.dir !== undefined && input.dir.trim().length > 0
            ? assertSafeRepoDir(input.dir)
            : undefined;
        const patternMatcher =
          input.pattern !== undefined && input.pattern.trim().length > 0
            ? buildRepoPatternMatcher(input.pattern.trim())
            : undefined;
        const limit = Math.min(
          500,
          Math.max(1, Math.floor(input.limit ?? 200)),
        );

        const matched: Array<{
          sourceId: string;
          path: string;
          bytes?: number;
        }> = [];
        for (const repo of targetRepos) {
          for (const entry of repo.files) {
            if (
              dirFilter &&
              entry.path !== dirFilter &&
              !entry.path.startsWith(`${dirFilter}/`)
            ) {
              continue;
            }
            if (patternMatcher && !patternMatcher(entry.path)) {
              continue;
            }
            matched.push({
              sourceId: repo.sourceId,
              path: entry.path,
              ...(entry.bytes !== undefined ? { bytes: entry.bytes } : {}),
            });
          }
        }

        const total = matched.length;
        return {
          files: matched.slice(0, limit),
          total,
          truncated: total > limit,
        };
      },

      readRepoFile: async (input) => {
        const cleanPath = assertSafeRepoRelativePath(input.path);
        const targetRepos = selectRepos(input.sourceId);
        if (targetRepos.length === 0) {
          throw new Error("No ingested Git repositories available for KB.");
        }

        let resolvedTarget: {
          sourceId: string;
          realPath: string;
        } | null = null;
        let lastSecurityError: Error | null = null;

        for (const repo of targetRepos) {
          const candidateAbs = path.resolve(repo.canonicalRoot, cleanPath);
          if (
            candidateAbs !== repo.canonicalRoot &&
            !candidateAbs.startsWith(`${repo.canonicalRoot}${path.sep}`)
          ) {
            lastSecurityError = new Error(
              `Path traversal rejected: ${input.path}`,
            );
            continue;
          }
          const realTarget = await realpath(candidateAbs).catch(() => null);
          if (!realTarget) continue;
          if (!realTarget.startsWith(`${repo.canonicalRoot}${path.sep}`)) {
            lastSecurityError = new Error(
              `Symlink escapes repository root: ${input.path}`,
            );
            continue;
          }
          const relativeReal = path
            .relative(repo.canonicalRoot, realTarget)
            .replaceAll("\\", "/");
          if (!sanitizeRepoRelativePath(relativeReal)) {
            lastSecurityError = new Error(
              `Forbidden repository path rejected: ${input.path}`,
            );
            continue;
          }
          const info = await stat(realTarget).catch(() => null);
          if (!info?.isFile()) continue;
          resolvedTarget = { sourceId: repo.sourceId, realPath: realTarget };
          break;
        }

        if (!resolvedTarget) {
          if (lastSecurityError) throw lastSecurityError;
          throw new Error(`Repository file not found: ${cleanPath}`);
        }

        const text = await Bun.file(resolvedTarget.realPath).text();
        const lines = text.length === 0 ? [] : text.split(/\r?\n/u);
        const totalLines = lines.length;
        if (totalLines === 0) {
          return {
            sourceId: resolvedTarget.sourceId,
            path: cleanPath,
            content: "",
            totalLines: 0,
            startLine: 1,
            endLine: 0,
          };
        }

        const startLine = Math.max(1, Math.floor(input.startLine ?? 1));
        if (startLine > totalLines) {
          return {
            sourceId: resolvedTarget.sourceId,
            path: cleanPath,
            content: "",
            totalLines,
            startLine,
            endLine: totalLines,
          };
        }

        const requestedEnd =
          input.endLine !== undefined
            ? Math.floor(input.endLine)
            : startLine + 199;
        const endLine = Math.min(
          totalLines,
          startLine + 399,
          Math.max(startLine, requestedEnd),
        );

        return {
          sourceId: resolvedTarget.sourceId,
          path: cleanPath,
          content: lines.slice(startLine - 1, endLine).join("\n"),
          totalLines,
          startLine,
          endLine,
        };
      },
    };
  }

  private async buildCompilerSourceCatalog(
    kbId: string,
    sources: readonly DataSource[],
  ): Promise<{
    descriptors: SourceDescriptor[];
    contentReaders: Map<string, () => Promise<string>>;
  }> {
    const descriptors: SourceDescriptor[] = [];
    const contentReaders = new Map<string, () => Promise<string>>();

    for (const source of sources) {
      if (source.status !== "ready") continue;
      const stored = await this.storageManager.readSourceDocument(
        kbId,
        source.id,
      );
      if (!stored) continue;

      if (
        source.type === "git" &&
        stored.repoRoot &&
        Array.isArray(source.metadata.files) &&
        source.metadata.files.length > 0
      ) {
        const files = source.metadata.files
          .filter((item): item is string => typeof item === "string")
          .slice(0, 20);
        for (const relPath of files) {
          const entryId = `${source.id}::${relPath}`;
          const repoRoot = stored.repoRoot;
          descriptors.push({
            id: entryId,
            title: relPath,
            kind: "git",
            path: relPath,
            uri: `repo://${relPath}`,
            mimeType: "text/plain",
          });
          contentReaders.set(entryId, async () =>
            Bun.file(path.join(repoRoot, relPath)).text(),
          );
        }
        continue;
      }

      descriptors.push({
        id: source.id,
        title: source.name,
        kind: source.type,
        uri: source.uri,
        mimeType:
          typeof source.metadata.mimeType === "string"
            ? source.metadata.mimeType
            : "text/markdown",
        charCount: stored.markdown.length,
        pageCount: stored.pages.length,
      });
      contentReaders.set(source.id, async () => stored.markdown);
    }

    return { descriptors, contentReaders };
  }

  async validateRetrievalScope(
    auth: AuthActor,
    scope: { workspaceId?: string; kbId?: string; kbIds?: string[] },
  ): Promise<{ accessibleKbs: KnowledgeBase[]; scopedKbIds: string[] }> {
    const requestedKbIds = Array.from(
      new Set([...(scope.kbId ? [scope.kbId] : []), ...(scope.kbIds ?? [])]),
    );

    if (scope.workspaceId) {
      await this.authService.assertWorkspacePermission(
        auth,
        scope.workspaceId,
        "kb:read",
      );
    }

    if (requestedKbIds.length > 0) {
      const kbs: KnowledgeBase[] = [];
      for (const id of requestedKbIds) {
        const { kb } = await this.requireKbPermission(auth, id, "kb:read");
        if (scope.workspaceId && kb.workspaceId !== scope.workspaceId) {
          throw forbidden(
            `Knowledge base "${id}" does not belong to workspace "${scope.workspaceId}".`,
          );
        }
        kbs.push(kb);
      }
      return { accessibleKbs: kbs, scopedKbIds: requestedKbIds };
    }

    const accessibleKbs = await this.listKnowledgeBases(
      auth,
      scope.workspaceId,
    );
    return {
      accessibleKbs,
      scopedKbIds: accessibleKbs.map((kb) => kb.id),
    };
  }

  async search(
    auth: AuthActor,
    params: SearchParams,
  ): Promise<KbSearchResponse> {
    return withSpan(
      this.logger,
      "kb.search",
      {
        kbId: params.kbId,
        mode: normalizeSearchMode(params.mode),
        limit: params.limit,
      },
      async () => this.searchInner(auth, params),
    );
  }

  private async searchInner(
    auth: AuthActor,
    params: SearchParams,
  ): Promise<KbSearchResponse> {
    const { accessibleKbs, scopedKbIds } = await this.validateRetrievalScope(
      auth,
      {
        workspaceId: params.workspaceId,
        kbId: params.kbId,
        kbIds: params.kbIds,
      },
    );
    if (scopedKbIds.length === 0) {
      return { results: [], total: 0 };
    }

    const kbNameById = new Map(accessibleKbs.map((kb) => [kb.id, kb.name]));
    const sortedKbs = [...accessibleKbs].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const versionParts = await Promise.all(
      sortedKbs.map(async (kb) => {
        const [versionTag, sourcesDigest] = await Promise.all([
          this.getKbVersionTag(kb),
          this.db.getKbSourcesDigest(kb.id),
        ]);
        return `${kb.id}:${versionTag}:${sourcesDigest}`;
      }),
    );
    const headShasHash = new Bun.CryptoHasher("sha256")
      .update(versionParts.join("|"))
      .digest("hex")
      .slice(0, 16);
    const mode = normalizeSearchMode(params.mode);
    const queryHash = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify({
          q: params.query,
          p: params.paths ?? [],
          l: params.limit ?? null,
          m: mode,
          e:
            mode === "hybrid" && this.embeddingService.isEnabled()
              ? `${this.embeddingService.getModelId()}:${this.embeddingService.isRerankEnabled()}`
              : "off",
        }),
      )
      .digest("hex")
      .slice(0, 24);
    const scopeKey = `kbs:${[...scopedKbIds].sort().join(",")}`;
    const cacheKey = `search:${scopeKey}:${headShasHash}:${queryHash}`;

    const effectiveLimit = Math.min(
      RETRIEVAL_LIMITS.searchResults,
      Math.max(1, params.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
    );
    const candidateLimit = Math.min(
      RETRIEVAL_LIMITS.searchResults,
      Math.max(effectiveLimit * 2, effectiveLimit),
    );

    const baseResponse = await this.cache.getOrSet(cacheKey, async () => {
      const raw = await this.indexer.search({
        kbIds: scopedKbIds,
        query: params.query,
        paths: params.paths,
        limit: candidateLimit,
        mode,
        kbNameById,
      });
      if (raw.hybridUsed) {
        const usageWorkspaceId =
          params.workspaceId ?? accessibleKbs[0]?.workspaceId;
        if (usageWorkspaceId) {
          void this.recordUsageBestEffort(
            usageWorkspaceId,
            scopedKbIds.length === 1 ? scopedKbIds[0] : null,
            "embedding",
            Math.max(1, estimateTokens(params.query)),
            0,
            this.embeddingService.getModelId(),
            { mode },
          );
        }
      }
      const ranked = await this.applyLifecycleDemotion(
        accessibleKbs,
        raw.results,
      );
      const results = ranked.slice(0, effectiveLimit);
      return {
        ...raw,
        results,
        total: results.length,
      };
    });

    const enabledFaqs = await this.getCachedEnabledFaqsForKbs(scopedKbIds);
    let finalResponse = baseResponse;
    if (enabledFaqs.length > 0) {
      const matchedFaqs = enabledFaqs
        .map((faq) => ({ faq, score: scoreFaqMatch(params.query, faq) }))
        .filter((entry) => entry.score >= 0.52)
        .sort(
          (a, b) =>
            b.score - a.score ||
            b.faq.hitCount - a.faq.hitCount ||
            b.faq.updatedAt.localeCompare(a.faq.updatedAt),
        )
        .slice(0, Math.min(2, effectiveLimit));

      if (matchedFaqs.length > 0) {
        const topScore = baseResponse.results.reduce(
          (max, item) => Math.max(max, item.score),
          0,
        );
        const faqHits: KbSearchResult[] = matchedFaqs.map(({ faq, score }) => {
          void this.db
            .incrementKbFaqHit(faq.kbId, faq.id)
            .catch(() => undefined);
          return {
            kind: "section",
            kbId: faq.kbId,
            kbName: kbNameById.get(faq.kbId),
            page: `faq/${faq.id}`,
            section: "faq",
            ref: [`faq/${faq.id}`, "faq"],
            title: faq.question,
            heading: "标准问答 FAQ",
            content: faq.answer,
            score: Math.max(topScore * 1.15, score * 10),
            ...(faq.sourcePage ? { sources: [faq.sourcePage] } : {}),
          };
        });
        const merged = [...faqHits, ...baseResponse.results].slice(
          0,
          effectiveLimit,
        );
        finalResponse = {
          ...baseResponse,
          results: merged,
          total: merged.length,
        };
      }
    }

    this.metrics?.recordSearch(
      mode,
      Boolean(finalResponse.hybridUsed),
      Boolean(finalResponse.reranked),
    );
    return finalResponse;
  }

  private async findReusableUploadSource(
    kbId: string,
    rawSha256: string,
  ): Promise<DataSource | null> {
    const direct = await this.db.findDataSourceByContentHash(kbId, rawSha256);
    if (direct) return direct;
    const sources = await this.db.listDataSources(kbId);
    return (
      sources.find(
        (candidate) =>
          candidate.status === "ready" &&
          candidate.metadata.rawSha256 === rawSha256,
      ) ?? null
    );
  }

  async readSections(
    auth: AuthActor,
    input: {
      kbId: string;
      page: string;
      sections: string[];
      includeProvenance?: boolean;
    },
  ): Promise<KbReadResponse> {
    return withSpan(
      this.logger,
      "kb.read",
      {
        kbId: input.kbId,
        page: input.page,
        sectionCount: input.sections.length,
      },
      async () => this.readSectionsInner(auth, input),
    );
  }

  private async readSectionsInner(
    auth: AuthActor,
    input: {
      kbId: string;
      page: string;
      sections: string[];
      includeProvenance?: boolean;
    },
  ): Promise<KbReadResponse> {
    const { kb } = await this.requireKbPermission(auth, input.kbId, "kb:read");
    const faqId = extractFaqPageId(input.page);
    if (faqId) {
      const faq = await this.db.getKbFaq(input.kbId, faqId);
      if (!faq) {
        throw notFound(
          `FAQ "${faqId}" not found in knowledge base "${input.kbId}".`,
        );
      }
      return {
        kbId: input.kbId,
        page: `faq/${faq.id}`,
        title: faq.question,
        sections: [
          {
            section: "faq",
            heading: "标准问答 FAQ",
            content: faq.answer,
          },
        ],
        ...(input.includeProvenance
          ? {
              provenance: {
                sources: faq.sourcePage
                  ? [{ resource: faq.sourcePage, label: faq.question }]
                  : [],
                claims: [],
              },
            }
          : {}),
      };
    }
    const sourceChunkId = extractSourceChunkPageId(input.page);
    if (sourceChunkId) {
      const source = await this.db.getDataSource(input.kbId, sourceChunkId);
      if (!source) {
        throw notFound(
          `Data source "${sourceChunkId}" not found in knowledge base "${input.kbId}".`,
        );
      }
      const chunks = await this.db.listSourceChunks(input.kbId, sourceChunkId);
      const byAnchor = new Map(
        chunks.map((chunk) => [
          `chunk-${chunk.chunkIndex}`,
          {
            section: `chunk-${chunk.chunkIndex}`,
            heading: `Source Chunk #${chunk.chunkIndex + 1}`,
            content: chunk.content,
          },
        ]),
      );
      const matchedSections = input.sections.map((requestedAnchor) => {
        const clean = requestedAnchor.replace(/^#/u, "").trim().toLowerCase();
        const found = byAnchor.get(clean);
        if (!found) {
          throw notFound(
            `Chunk "${requestedAnchor}" not found in source "${sourceChunkId}".`,
          );
        }
        return found;
      });
      return {
        kbId: input.kbId,
        page: `sources/${sourceChunkId}`,
        title: source.name,
        sections: matchedSections,
        ...(input.includeProvenance
          ? {
              provenance: {
                sources: [
                  {
                    resource: source.uri ?? `doc://${source.id}`,
                    label: source.name,
                  },
                ],
                claims: [],
              },
            }
          : {}),
      };
    }

    const relative = normalizePagePath(input.page);
    const { page, parsedSections } = await this.getCachedPageRecord(
      kb,
      relative,
    );
    const title = page.title;
    const byAnchor = new Map(
      parsedSections.map((section) => [section.anchor.toLowerCase(), section]),
    );

    const matchedSections = input.sections.map((requestedAnchor) => {
      const normalizedAnchor = requestedAnchor
        .replace(/^#/u, "")
        .trim()
        .toLowerCase();
      const found =
        byAnchor.get(normalizedAnchor) ??
        parsedSections.find(
          (candidate) =>
            candidate.heading.trim().toLowerCase() === normalizedAnchor,
        );
      if (!found) {
        if (parsedSections.length > 0 && normalizedAnchor === "section") {
          return {
            section: parsedSections[0].anchor,
            heading: parsedSections[0].heading,
            content: parsedSections[0].raw,
          };
        }
        throw notFound(
          `Section "${requestedAnchor}" not found in "${relative}". Available sections: ${parsedSections.map((s) => s.anchor).join(", ") || "none"}`,
        );
      }
      return {
        section: found.anchor,
        ...(found.heading ? { heading: found.heading } : {}),
        content: found.raw,
      };
    });

    let provenance: KbReadProvenance | undefined;
    if (input.includeProvenance) {
      const pageClaims = await this.db.getPageClaims(input.kbId, relative);
      provenance = {
        sources: page.sources,
        claims: (pageClaims?.claims ?? []).map((claim) => ({
          id: claim.id,
          statement: claim.statement,
          evidence: claim.evidence,
        })),
      };
    }

    return {
      kbId: input.kbId,
      page: relative,
      ...(title ? { title } : {}),
      sections: matchedSections,
      ...(provenance ? { provenance } : {}),
    };
  }

  async readBatch(
    auth: AuthActor,
    input: BatchReadRequest,
  ): Promise<BatchReadResponse> {
    return withSpan(
      this.logger,
      "kb.read_batch",
      {
        itemCount: input.items.length,
        maxTokens: input.maxTokens ?? 6000,
      },
      async () => this.readBatchInner(auth, input),
    );
  }

  private async readBatchInner(
    auth: AuthActor,
    input: BatchReadRequest,
  ): Promise<BatchReadResponse> {
    const maxTokens = input.maxTokens ?? 6000;
    const uniqueKbIds = Array.from(
      new Set(input.items.map((item) => item.kbId)),
    );
    const kbById = new Map<string, KnowledgeBase>();
    for (const kbId of uniqueKbIds) {
      const { kb } = await this.requireKbPermission(auth, kbId, "kb:read");
      kbById.set(kbId, kb);
    }

    type BatchCandidate = Omit<BatchReadItemResult, "tokens" | "truncated">;
    const candidates: BatchCandidate[] = [];
    const seenKeys = new Set<string>();
    const pageCache = new Map<
      string,
      {
        page: OkfPage;
        parsedSections: ParsedHeadingSection[];
        claims: InspectedClaim[];
        trustStatus: CitationTrustStatus;
      }
    >();

    for (const item of input.items) {
      const kb = kbById.get(item.kbId)!;
      const faqId = extractFaqPageId(item.page);
      if (faqId) {
        const faq = await this.db.getKbFaq(kb.id, faqId);
        if (!faq) {
          throw notFound(
            `FAQ "${faqId}" not found in knowledge base "${kb.id}".`,
          );
        }
        const pagePath = `faq/${faq.id}`;
        const sectionKey = `${kb.id}\0${pagePath}\0faq`;
        if (!seenKeys.has(sectionKey)) {
          seenKeys.add(sectionKey);
          candidates.push({
            kbId: kb.id,
            kbName: kb.name,
            page: pagePath,
            title: faq.question,
            section: "faq",
            heading: "标准问答 FAQ",
            content: faq.answer,
            trustStatus: "verified",
            ...(item.includeProvenance
              ? {
                  sources: faq.sourcePage ? [faq.sourcePage] : [],
                  claims: [],
                }
              : {}),
          });
        }
        continue;
      }
      const sourceChunkId = extractSourceChunkPageId(item.page);

      if (sourceChunkId) {
        const source = await this.db.getDataSource(kb.id, sourceChunkId);
        if (!source) {
          throw notFound(
            `Data source "${sourceChunkId}" not found in knowledge base "${kb.id}".`,
          );
        }
        const chunks = await this.db.listSourceChunks(kb.id, sourceChunkId);
        const pagePath = `sources/${sourceChunkId}`;
        const sourceList = [source.uri ?? `doc://${source.id}`];

        if (item.sections && item.sections.length > 0) {
          const byAnchor = new Map(
            chunks.map((chunk) => [
              `chunk-${chunk.chunkIndex}`,
              {
                section: `chunk-${chunk.chunkIndex}`,
                heading: `Source Chunk #${chunk.chunkIndex + 1}`,
                content: chunk.content,
              },
            ]),
          );
          for (const requestedAnchor of item.sections) {
            const clean = requestedAnchor
              .replace(/^#/u, "")
              .trim()
              .toLowerCase();
            const found = byAnchor.get(clean);
            if (!found) {
              throw notFound(
                `Chunk "${requestedAnchor}" not found in source "${sourceChunkId}".`,
              );
            }
            const wholeKey = `${kb.id}\0${pagePath}\0*`;
            const sectionKey = `${kb.id}\0${pagePath}\0${found.section}`;
            if (seenKeys.has(wholeKey) || seenKeys.has(sectionKey)) continue;
            seenKeys.add(sectionKey);
            candidates.push({
              kbId: kb.id,
              kbName: kb.name,
              page: pagePath,
              title: source.name,
              section: found.section,
              heading: found.heading,
              content: found.content,
              trustStatus: "generated",
              ...(item.includeProvenance
                ? { sources: sourceList, claims: [] }
                : {}),
            });
          }
        } else {
          const wholeKey = `${kb.id}\0${pagePath}\0*`;
          if (seenKeys.has(wholeKey)) continue;
          seenKeys.add(wholeKey);
          candidates.push({
            kbId: kb.id,
            kbName: kb.name,
            page: pagePath,
            title: source.name,
            content: chunks.map((chunk) => chunk.content).join("\n\n"),
            trustStatus: "generated",
            ...(item.includeProvenance
              ? { sources: sourceList, claims: [] }
              : {}),
          });
        }
        continue;
      }

      const relative = normalizePagePath(item.page);
      const cacheKey = `${kb.id}\0${relative}`;
      let loaded = pageCache.get(cacheKey);
      if (!loaded) {
        const { page, parsedSections } = await this.getCachedPageRecord(
          kb,
          relative,
        );
        const { claims, issues } = await this.getCachedPageClaims(
          kb.id,
          relative,
          page.versionHash,
        );
        const trust = computePageTrustMetadata(page, issues);
        loaded = {
          page,
          parsedSections,
          claims,
          trustStatus: trust.trustStatus,
        };
        pageCache.set(cacheKey, loaded);
      }

      const { page, parsedSections, claims, trustStatus } = loaded;
      const sourceResources = page.sources.map((s) => s.resource);

      if (item.sections && item.sections.length > 0) {
        const byAnchor = new Map(
          parsedSections.map((section) => [
            section.anchor.toLowerCase(),
            section,
          ]),
        );
        for (const requestedAnchor of item.sections) {
          const normalizedAnchor = requestedAnchor
            .replace(/^#/u, "")
            .trim()
            .toLowerCase();
          const found =
            byAnchor.get(normalizedAnchor) ??
            parsedSections.find(
              (candidate) =>
                candidate.heading.trim().toLowerCase() === normalizedAnchor,
            ) ??
            (parsedSections.length > 0 && normalizedAnchor === "section"
              ? parsedSections[0]
              : undefined);
          if (!found) {
            throw notFound(
              `Section "${requestedAnchor}" not found in "${relative}". Available sections: ${parsedSections.map((s) => s.anchor).join(", ") || "none"}`,
            );
          }
          const wholeKey = `${kb.id}\0${relative}\0*`;
          const sectionKey = `${kb.id}\0${relative}\0${found.anchor.toLowerCase()}`;
          if (seenKeys.has(wholeKey) || seenKeys.has(sectionKey)) continue;
          seenKeys.add(sectionKey);
          candidates.push({
            kbId: kb.id,
            kbName: kb.name,
            page: relative,
            title: page.title,
            section: found.anchor,
            ...(found.heading ? { heading: found.heading } : {}),
            content: found.raw,
            trustStatus,
            ...(item.includeProvenance
              ? { sources: sourceResources, claims }
              : {}),
          });
        }
      } else {
        const wholeKey = `${kb.id}\0${relative}\0*`;
        if (seenKeys.has(wholeKey)) continue;
        seenKeys.add(wholeKey);
        candidates.push({
          kbId: kb.id,
          kbName: kb.name,
          page: relative,
          title: page.title,
          content: page.markdown,
          trustStatus,
          ...(item.includeProvenance
            ? { sources: sourceResources, claims }
            : {}),
        });
      }
    }

    const items: BatchReadItemResult[] = [];
    let totalTokens = 0;
    let truncated = false;
    let omittedCount = 0;
    const minPartialTokens = 40;

    for (const candidate of candidates) {
      const remaining = maxTokens - totalTokens;
      if (remaining <= 0) {
        omittedCount += 1;
        truncated = true;
        continue;
      }

      const fullTokens = estimateTokens(candidate.content);
      if (fullTokens <= remaining) {
        items.push({
          ...candidate,
          tokens: fullTokens,
          truncated: false,
        });
        totalTokens += fullTokens;
        continue;
      }

      if (items.length > 0 && remaining < minPartialTokens) {
        omittedCount += 1;
        truncated = true;
        continue;
      }

      const trimmed = trimTextToTokenBudget(candidate.content, remaining);
      if (!trimmed.content) {
        omittedCount += 1;
        truncated = true;
        continue;
      }

      items.push({
        ...candidate,
        content: trimmed.content,
        tokens: trimmed.tokens,
        truncated: true,
      });
      totalTokens += trimmed.tokens;
      truncated = true;
    }

    return {
      items,
      totalTokens,
      maxTokens,
      truncated,
      omittedCount,
    };
  }

  async packContext(
    auth: AuthActor,
    input: ContextPackRequest,
  ): Promise<ContextPackResponse> {
    return withSpan(
      this.logger,
      "kb.context_pack",
      {
        kbId: input.kbId,
        workspaceId: input.workspaceId,
        maxTokens: input.maxTokens ?? 6000,
      },
      async () => this.packContextInner(auth, input),
    );
  }

  private async packContextInner(
    auth: AuthActor,
    input: ContextPackRequest,
  ): Promise<ContextPackResponse> {
    const maxTokens = input.maxTokens ?? 6000;
    const includeGraphNeighbors = input.includeGraphNeighbors ?? true;
    const includeProvenance = input.includeProvenance ?? true;

    const { accessibleKbs, scopedKbIds } = await this.validateRetrievalScope(
      auth,
      {
        workspaceId: input.workspaceId,
        kbId: input.kbId,
        kbIds: input.kbIds,
      },
    );

    if (scopedKbIds.length === 0) {
      return {
        packedMarkdown: "",
        budget: { maxTokens, usedTokens: 0, truncated: false },
        matchedPages: [],
        neighborPages: [],
        citations: [],
        warnings: [
          "No accessible knowledge bases matched the requested scope.",
        ],
      };
    }

    const kbById = new Map(accessibleKbs.map((kb) => [kb.id, kb]));
    const kbNameById = new Map(accessibleKbs.map((kb) => [kb.id, kb.name]));

    const extractedPaths = extractNormalizedContextPaths(
      input.activeFiles,
      input.gitDiff,
    );
    const trimmedQuery = input.query?.trim() ?? "";
    const effectiveQuery =
      trimmedQuery || deriveContextQuery(extractedPaths, input.gitDiff);

    interface PageCandidate {
      kb: KnowledgeBase;
      page: string;
      title: string;
      description?: string;
      reason: "file_match" | "search_match";
      score: number;
      preferredSections: string[];
      matchedFiles: string[];
      sourceChunkContent?: string;
      sourceChunkHeading?: string;
      sourceChunkRef?: string;
    }

    const candidateMap = new Map<string, PageCandidate>();

    if (extractedPaths.length > 0) {
      await Promise.all(
        accessibleKbs.map(async (kb) => {
          const [pages, claimsByPage] = await Promise.all([
            this.getCachedPagesForKb(kb),
            this.db.listKbPageClaims(kb.id),
          ]);
          const pageByPath = new Map(pages.map((p) => [p.path, p]));

          for (const page of pages) {
            const sourceHits = new Set<string>();
            for (const src of page.sources) {
              const resourcePath = extractPathFromResource(src.resource);
              for (const target of extractedPaths) {
                if (pathsMatch(resourcePath, target)) {
                  sourceHits.add(target);
                }
              }
            }
            const pageLower = page.path.toLowerCase();
            for (const target of extractedPaths) {
              if (pathsMatch(pageLower, target)) {
                sourceHits.add(target);
              }
            }

            const claimRecord = claimsByPage.get(page.path);
            const claimHits = new Set<string>();
            if (claimRecord) {
              for (const claim of claimRecord.claims) {
                for (const ev of claim.evidence) {
                  const resourcePath = extractPathFromResource(ev.resource);
                  for (const target of extractedPaths) {
                    if (pathsMatch(resourcePath, target)) {
                      claimHits.add(target);
                    }
                  }
                }
              }
            }

            const matchedFiles = Array.from(
              new Set([...claimHits, ...sourceHits]),
            );
            if (matchedFiles.length === 0) continue;

            const score =
              100 + matchedFiles.length * 10 + (claimHits.size > 0 ? 5 : 0);
            const key = `${kb.id}\0${page.path}`;
            candidateMap.set(key, {
              kb,
              page: page.path,
              title: page.title,
              ...(page.description ? { description: page.description } : {}),
              reason: "file_match",
              score,
              preferredSections: [],
              matchedFiles,
            });
          }

          for (const [claimPage, claimRecord] of claimsByPage) {
            const key = `${kb.id}\0${claimPage}`;
            if (candidateMap.has(key) || pageByPath.has(claimPage)) continue;
            const matchedFiles = new Set<string>();
            for (const claim of claimRecord.claims) {
              for (const ev of claim.evidence) {
                const resourcePath = extractPathFromResource(ev.resource);
                for (const target of extractedPaths) {
                  if (pathsMatch(resourcePath, target)) {
                    matchedFiles.add(target);
                  }
                }
              }
            }
            if (matchedFiles.size === 0) continue;
            candidateMap.set(key, {
              kb,
              page: claimPage,
              title: path.posix.basename(claimPage, ".md"),
              reason: "file_match",
              score: 105 + matchedFiles.size * 10,
              preferredSections: [],
              matchedFiles: Array.from(matchedFiles),
            });
          }
        }),
      );
    }

    if (effectiveQuery) {
      const searchRes = await this.indexer.search({
        kbIds: scopedKbIds,
        query: effectiveQuery,
        paths:
          extractedPaths.length > 0
            ? extractedPaths.slice(0, RETRIEVAL_LIMITS.sourcePathHints)
            : undefined,
        limit: RETRIEVAL_LIMITS.searchResults,
        mode: this.embeddingService.isEnabled() ? "hybrid" : "bm25",
        kbNameById,
      });
      const demotedHits = await this.applyLifecycleDemotion(
        accessibleKbs,
        searchRes.results,
      );

      for (const hit of demotedHits) {
        const kb = kbById.get(hit.kbId);
        if (!kb) continue;
        const key = `${kb.id}\0${hit.page}`;
        const existing = candidateMap.get(key);
        if (existing) {
          existing.score = Number((existing.score + hit.score).toFixed(6));
          if (!existing.preferredSections.includes(hit.section)) {
            existing.preferredSections.push(hit.section);
          }
        } else if (hit.kind === "section") {
          candidateMap.set(key, {
            kb,
            page: hit.page,
            title: hit.title,
            ...(hit.description ? { description: hit.description } : {}),
            reason: "search_match",
            score: hit.score,
            preferredSections: [hit.section],
            matchedFiles: [],
          });
        } else {
          candidateMap.set(key, {
            kb,
            page: hit.page,
            title: hit.title,
            ...(hit.description ? { description: hit.description } : {}),
            reason: "search_match",
            score: hit.score,
            preferredSections: [hit.section],
            matchedFiles: [],
            sourceChunkContent: hit.content,
            sourceChunkHeading: hit.heading,
            sourceChunkRef: hit.sources?.[0],
          });
        }
      }
    }

    if (candidateMap.size === 0) {
      for (const kb of accessibleKbs.slice(0, 5)) {
        const pages = await this.getCachedPagesForKb(kb);
        for (const page of pages.slice(0, 6)) {
          const key = `${kb.id}\0${page.path}`;
          candidateMap.set(key, {
            kb,
            page: page.path,
            title: page.title,
            ...(page.description ? { description: page.description } : {}),
            reason: "search_match",
            score: 0.1,
            preferredSections: [],
            matchedFiles: [],
          });
        }
      }
    }

    const rankedCandidates = Array.from(candidateMap.values())
      .sort((a, b) => {
        if (a.reason !== b.reason) {
          return a.reason === "file_match" ? -1 : 1;
        }
        return (
          b.score - a.score ||
          a.kb.id.localeCompare(b.kb.id) ||
          a.page.localeCompare(b.page)
        );
      })
      .slice(0, 12);

    interface ResolvedPageDetail {
      candidate: PageCandidate;
      page?: OkfPage;
      sections: Array<{
        anchor: string;
        heading?: string;
        content: string;
      }>;
      trustStatus: CitationTrustStatus;
      verifiedAt?: string;
      generatedAt?: string;
      sources: string[];
      driftIssueCount: number;
      unresolvedIssueCount: number;
      relation?: string;
      epistemicAlert?: "supersedes" | "contradicts";
    }

    const resolvedDetails: ResolvedPageDetail[] = [];
    const warnings: string[] = [];

    for (const candidate of rankedCandidates) {
      if (candidate.sourceChunkContent !== undefined) {
        resolvedDetails.push({
          candidate,
          sections: [
            {
              anchor: candidate.preferredSections[0] ?? "chunk-0",
              ...(candidate.sourceChunkHeading
                ? { heading: candidate.sourceChunkHeading }
                : {}),
              content: candidate.sourceChunkContent,
            },
          ],
          trustStatus: "generated",
          sources: candidate.sourceChunkRef ? [candidate.sourceChunkRef] : [],
          driftIssueCount: 0,
          unresolvedIssueCount: 0,
        });
        continue;
      }

      const storage = this.storageManager.getKbStorage(candidate.kb.id);
      if (!(await storage.exists(candidate.page))) continue;

      const { page, parsedSections } = await this.getCachedPageRecord(
        candidate.kb,
        candidate.page,
      );
      const { issues } = await this.getCachedPageClaims(
        candidate.kb.id,
        candidate.page,
        page.versionHash,
      );
      const trust = computePageTrustMetadata(page, issues);
      const sources = page.sources.map((s) => s.resource);

      if (trust.driftIssueCount > 0) {
        warnings.push(
          `[stale] ${candidate.kb.name}/${candidate.page}: ${trust.driftIssueCount} stale claim(s) detected against source evidence.`,
        );
      }
      if (trust.unresolvedIssueCount > 0) {
        warnings.push(
          `[unresolved] ${candidate.kb.name}/${candidate.page}: ${trust.unresolvedIssueCount} claim(s) reference unresolved evidence.`,
        );
      }

      const byAnchor = new Map(
        parsedSections.map((s) => [s.anchor.toLowerCase(), s]),
      );
      const selected: Array<{
        anchor: string;
        heading?: string;
        content: string;
      }> = [];
      const pickedAnchors = new Set<string>();

      for (const anchor of candidate.preferredSections) {
        const found = byAnchor.get(anchor.toLowerCase());
        if (found && !pickedAnchors.has(found.anchor)) {
          pickedAnchors.add(found.anchor);
          selected.push({
            anchor: found.anchor,
            ...(found.heading ? { heading: found.heading } : {}),
            content: found.raw,
          });
        }
      }

      const h2Sections = parsedSections.filter(
        (s) =>
          s.depth === 2 &&
          !/^(related (pages|reading|links)|see also|navigation)$/iu.test(
            s.heading.trim(),
          ),
      );
      const fallbackPool = h2Sections.length > 0 ? h2Sections : parsedSections;
      const maxSectionsPerPage = candidate.reason === "file_match" ? 4 : 2;
      for (const sec of fallbackPool) {
        if (selected.length >= maxSectionsPerPage) break;
        if (pickedAnchors.has(sec.anchor)) continue;
        pickedAnchors.add(sec.anchor);
        selected.push({
          anchor: sec.anchor,
          ...(sec.heading ? { heading: sec.heading } : {}),
          content: sec.raw,
        });
      }

      if (selected.length === 0) {
        selected.push({
          anchor: "section",
          heading: page.title,
          content: page.markdown,
        });
      }

      resolvedDetails.push({
        candidate: {
          ...candidate,
          title: page.title,
          ...(page.description ? { description: page.description } : {}),
        },
        page,
        sections: selected,
        trustStatus: trust.trustStatus,
        ...(trust.verifiedAt ? { verifiedAt: trust.verifiedAt } : {}),
        ...(trust.generatedAt ? { generatedAt: trust.generatedAt } : {}),
        sources,
        driftIssueCount: trust.driftIssueCount,
        unresolvedIssueCount: trust.unresolvedIssueCount,
      });
    }

    const neighborCandidates: ContextPackNeighborPage[] = [];
    if (resolvedDetails.length > 0) {
      const matchedPagesByKb = new Map<string, Set<string>>();
      for (const detail of resolvedDetails) {
        if (detail.candidate.sourceChunkContent !== undefined) continue;
        const set = matchedPagesByKb.get(detail.candidate.kb.id) ?? new Set();
        set.add(detail.candidate.page.replace(/\.md$/iu, ""));
        matchedPagesByKb.set(detail.candidate.kb.id, set);
      }

      interface IncidentEdge {
        otherId: string;
        relation: EpistemicRelation;
        weight: number;
        direction: "out" | "in";
      }

      interface GraphIndex {
        nodeById: Map<string, WikiNode>;
        edgesByNodeId: Map<string, IncidentEdge[]>;
      }

      const graphIndexByKbId = new Map<string, GraphIndex>();
      await Promise.all(
        Array.from(matchedPagesByKb.keys()).map(async (kbId) => {
          const kb = kbById.get(kbId);
          if (!kb) return;
          const graph = await this.getCachedGraphForKb(kb);
          const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
          const edgesByNodeId = new Map<string, IncidentEdge[]>();
          const pushEdge = (nodeId: string, edge: IncidentEdge) => {
            const list = edgesByNodeId.get(nodeId);
            if (list) {
              list.push(edge);
            } else {
              edgesByNodeId.set(nodeId, [edge]);
            }
          };
          for (const edge of graph.edges) {
            const relation: EpistemicRelation = edge.relation ?? "links_to";
            const weight = EPISTEMIC_EDGE_WEIGHTS[relation];
            pushEdge(edge.source, {
              otherId: edge.target,
              relation,
              weight,
              direction: "out",
            });
            pushEdge(edge.target, {
              otherId: edge.source,
              relation,
              weight,
              direction: "in",
            });
          }
          graphIndexByKbId.set(kbId, { nodeById, edgesByNodeId });
        }),
      );

      for (const detail of resolvedDetails) {
        if (detail.candidate.sourceChunkContent !== undefined) continue;
        const graphIndex = graphIndexByKbId.get(detail.candidate.kb.id);
        if (!graphIndex) continue;
        const nodeId = detail.candidate.page.replace(/\.md$/iu, "");
        const node = graphIndex.nodeById.get(nodeId);
        const incidentEdges = graphIndex.edgesByNodeId.get(nodeId) ?? [];

        const hasSupersedesEdge = incidentEdges.some(
          (edge) => edge.relation === "supersedes",
        );
        const contradictedPages = Array.from(
          new Set(
            incidentEdges
              .filter((edge) => edge.relation === "contradicts")
              .map((edge) => `${edge.otherId}.md`),
          ),
        ).sort((a, b) => a.localeCompare(b));
        const hasContradictsEdge = contradictedPages.length > 0;
        const hasSupersededBy = Boolean(node?.supersededBy);

        if (hasSupersedesEdge || hasSupersededBy) {
          detail.epistemicAlert = "supersedes";
        } else if (hasContradictsEdge) {
          detail.epistemicAlert = "contradicts";
        }

        if (detail.epistemicAlert) {
          detail.relation = detail.epistemicAlert;
        } else {
          let strongestRelation: EpistemicRelation | undefined;
          let strongestWeight = EPISTEMIC_EDGE_WEIGHTS.links_to;
          for (const edge of incidentEdges) {
            if (edge.weight > strongestWeight) {
              strongestWeight = edge.weight;
              strongestRelation = edge.relation;
            }
          }
          if (strongestRelation) {
            detail.relation = strongestRelation;
          }
        }

        if (node && (isDemotedOkfStatus(node.status) || hasSupersededBy)) {
          const incomingSuperseder = incidentEdges.find(
            (edge) => edge.relation === "supersedes" && edge.direction === "in",
          )?.otherId;
          const rawReplacement = node.supersededBy ?? incomingSuperseder;
          const replacementPage = rawReplacement
            ? graphIndex.nodeById.has(rawReplacement)
              ? `${rawReplacement}.md`
              : rawReplacement
            : undefined;
          const statusLabel = node.status ?? "superseded";
          if (replacementPage) {
            warnings.push(
              `[${statusLabel}] ${detail.candidate.kb.name}/${detail.candidate.page}: page is ${statusLabel} — superseded by \`${replacementPage}\`.`,
            );
          } else {
            warnings.push(
              `[${statusLabel}] ${detail.candidate.kb.name}/${detail.candidate.page}: page status is "${statusLabel}" and may be outdated.`,
            );
          }
        }

        if (hasContradictsEdge) {
          warnings.push(
            `[contradicts] ${detail.candidate.kb.name}/${detail.candidate.page}: contradicts ${contradictedPages.map((p) => `\`${p}\``).join(", ")} — verify which page is authoritative.`,
          );
        }
      }

      if (includeGraphNeighbors) {
        interface ScoredNeighbor {
          kbId: string;
          page: string;
          title: string;
          description?: string;
          maxWeight: number;
          bestRelation: EpistemicRelation;
          matchedSources: Set<string>;
          hasSupersedes: boolean;
          hasContradicts: boolean;
        }

        const neighborScores = new Map<string, ScoredNeighbor>();

        for (const [kbId, matchedNodeIds] of matchedPagesByKb) {
          const graphIndex = graphIndexByKbId.get(kbId);
          if (!graphIndex) continue;

          for (const nodeId of matchedNodeIds) {
            const incidentEdges = graphIndex.edgesByNodeId.get(nodeId) ?? [];
            for (const edge of incidentEdges) {
              const adjId = edge.otherId;
              if (
                matchedNodeIds.has(adjId) ||
                adjId === "index" ||
                adjId.endsWith("/index")
              ) {
                continue;
              }
              const adjNode = graphIndex.nodeById.get(adjId);
              if (!adjNode) continue;
              const key = `${kbId}\0${adjId}`;
              const edgeIsSupersedes =
                edge.relation === "supersedes" || Boolean(adjNode.supersededBy);
              const edgeIsContradicts = edge.relation === "contradicts";
              const existing = neighborScores.get(key);
              if (existing) {
                existing.matchedSources.add(nodeId);
                if (edge.weight > existing.maxWeight) {
                  existing.maxWeight = edge.weight;
                  existing.bestRelation = edge.relation;
                }
                if (edgeIsSupersedes) existing.hasSupersedes = true;
                if (edgeIsContradicts) existing.hasContradicts = true;
              } else {
                neighborScores.set(key, {
                  kbId,
                  page: `${adjNode.id}.md`,
                  title: adjNode.title,
                  ...(adjNode.description
                    ? { description: adjNode.description }
                    : {}),
                  maxWeight: edge.weight,
                  bestRelation: edge.relation,
                  matchedSources: new Set([nodeId]),
                  hasSupersedes: edgeIsSupersedes,
                  hasContradicts: edgeIsContradicts,
                });
              }
            }
          }
        }

        const sortedNeighbors = Array.from(neighborScores.values())
          .sort(
            (a, b) =>
              b.maxWeight - a.maxWeight ||
              b.matchedSources.size - a.matchedSources.size ||
              a.kbId.localeCompare(b.kbId) ||
              a.page.localeCompare(b.page),
          )
          .slice(0, 12)
          .map((entry): ContextPackNeighborPage => {
            const epistemicAlert = entry.hasSupersedes
              ? "supersedes"
              : entry.hasContradicts
                ? "contradicts"
                : undefined;
            return {
              kbId: entry.kbId,
              page: entry.page,
              title: entry.title,
              ...(entry.description ? { description: entry.description } : {}),
              relation: entry.bestRelation,
              ...(epistemicAlert ? { epistemicAlert } : {}),
            };
          });
        neighborCandidates.push(...sortedNeighbors);
      }
    }

    const warningsBlock =
      warnings.length > 0
        ? `## Provenance & Drift Warnings\n\n${warnings.map((w) => `- ${w}`).join("\n")}`
        : "";
    const reservedWarningTokens = warningsBlock
      ? Math.min(estimateTokens(warningsBlock) + 2, Math.floor(maxTokens * 0.2))
      : 0;
    const neighborHeading = "## Related Pages (1-hop Neighbors)\n";
    const neighborPreview =
      includeGraphNeighbors && neighborCandidates.length > 0
        ? `${neighborHeading}\n${neighborCandidates
            .slice(0, 6)
            .map(
              (neighbor) =>
                `- **${neighbor.title}** (\`${neighbor.page}\`)${neighbor.description ? ` — ${neighbor.description}` : ""}`,
            )
            .join("\n")}`
        : "";
    const reservedNeighborTokens = neighborPreview
      ? Math.min(
          estimateTokens(neighborPreview) + 2,
          Math.floor(maxTokens * 0.12),
        )
      : 0;

    const l0Lines: string[] = [
      "# OKF Context Pack",
      "",
      `- Scope: ${accessibleKbs.map((kb) => `${kb.name} (\`${kb.id}\`)`).join(", ")}`,
    ];
    if (trimmedQuery) {
      l0Lines.push(`- Query: ${trimmedQuery}`);
    }
    if (extractedPaths.length > 0) {
      const shownPaths = extractedPaths.slice(0, 10);
      const extraCount = extractedPaths.length - shownPaths.length;
      l0Lines.push(
        `- Active Files: ${shownPaths.map((p) => `\`${p}\``).join(", ")}${extraCount > 0 ? ` (+${extraCount} more)` : ""}`,
      );
    }
    if (resolvedDetails.length > 0) {
      l0Lines.push("", "## Index", "");
      for (const detail of resolvedDetails) {
        const desc = detail.candidate.description
          ? ` — ${detail.candidate.description}`
          : "";
        const trustNote = includeProvenance
          ? `, trust: \`${detail.trustStatus}\``
          : "";
        l0Lines.push(
          `- **${detail.candidate.title}** (\`${detail.candidate.page}\`, ${detail.candidate.kb.name}, ${detail.candidate.reason}${trustNote})${desc}`,
        );
      }
    }

    const parts: string[] = [];
    let usedTokens = 0;
    let truncated = false;
    const l2BudgetLimit = Math.max(1, maxTokens - reservedWarningTokens);
    const contentBudgetLimit = Math.max(
      1,
      l2BudgetLimit - reservedNeighborTokens,
    );

    const l0Raw = l0Lines.join("\n");
    const l0BudgetLimit = Math.min(
      contentBudgetLimit,
      Math.max(80, Math.floor(maxTokens * 0.25)),
    );
    const l0Trimmed = trimTextToTokenBudget(l0Raw, l0BudgetLimit);
    if (l0Trimmed.content) {
      parts.push(l0Trimmed.content);
      usedTokens += l0Trimmed.tokens;
      if (l0Trimmed.truncated) truncated = true;
    }

    const matchedPages: ContextPackMatchedPage[] = [];
    const citations: KbCitation[] = [];
    const l1Blocks: string[] = [];

    for (const detail of resolvedDetails) {
      const remainingForContent = contentBudgetLimit - usedTokens;
      const includedSections: string[] = [];

      if (remainingForContent > 30) {
        const pageHeaderLines = [
          `### ${detail.candidate.title} (\`${detail.candidate.page}\`)`,
        ];
        if (includeProvenance) {
          const provParts = [
            `KB: ${detail.candidate.kb.name}`,
            `Match: ${detail.candidate.reason}`,
            `Trust: \`${detail.trustStatus}\``,
          ];
          if (detail.verifiedAt) {
            provParts.push(`Verified: ${detail.verifiedAt}`);
          }
          if (detail.sources.length > 0) {
            provParts.push(
              `Sources: ${detail.sources
                .slice(0, 4)
                .map((s) => `\`${s}\``)
                .join(", ")}`,
            );
          }
          pageHeaderLines.push(`> ${provParts.join(" | ")}`);
        }
        const pageHeader = pageHeaderLines.join("\n");
        const headerTokens = estimateTokens(pageHeader) + 2;

        if (headerTokens < remainingForContent) {
          const pageChunks: string[] = [pageHeader];
          let pageUsed = headerTokens;

          for (const sec of detail.sections) {
            const secRemaining = contentBudgetLimit - usedTokens - pageUsed - 2;
            if (secRemaining <= 0) {
              truncated = true;
              break;
            }
            const secTokens = estimateTokens(sec.content);
            if (secTokens <= secRemaining) {
              pageChunks.push(sec.content);
              pageUsed += secTokens + 2;
              includedSections.push(sec.anchor);
              citations.push({
                index: citations.length + 1,
                kbId: detail.candidate.kb.id,
                kbName: detail.candidate.kb.name,
                kbMode: detail.candidate.kb.mode,
                page: detail.candidate.page,
                section: sec.anchor,
                ...(sec.heading ? { heading: sec.heading } : {}),
                ref: `${detail.candidate.page}#${sec.anchor}`,
                title: detail.candidate.title,
                excerpt: sec.content.slice(0, 240),
                ...(includeProvenance
                  ? {
                      trustStatus: detail.trustStatus,
                      ...(detail.verifiedAt
                        ? { verifiedAt: detail.verifiedAt }
                        : {}),
                      ...(detail.generatedAt
                        ? { generatedAt: detail.generatedAt }
                        : {}),
                      ...(detail.sources.length > 0
                        ? { sources: detail.sources }
                        : {}),
                    }
                  : {}),
              });
            } else if (secRemaining >= 50) {
              const trimmedSec = trimTextToTokenBudget(
                sec.content,
                secRemaining,
              );
              if (trimmedSec.content) {
                pageChunks.push(trimmedSec.content);
                pageUsed += trimmedSec.tokens + 2;
                includedSections.push(sec.anchor);
                citations.push({
                  index: citations.length + 1,
                  kbId: detail.candidate.kb.id,
                  kbName: detail.candidate.kb.name,
                  kbMode: detail.candidate.kb.mode,
                  page: detail.candidate.page,
                  section: sec.anchor,
                  ...(sec.heading ? { heading: sec.heading } : {}),
                  ref: `${detail.candidate.page}#${sec.anchor}`,
                  title: detail.candidate.title,
                  excerpt: trimmedSec.content.slice(0, 240),
                  ...(includeProvenance
                    ? {
                        trustStatus: detail.trustStatus,
                        ...(detail.verifiedAt
                          ? { verifiedAt: detail.verifiedAt }
                          : {}),
                        ...(detail.generatedAt
                          ? { generatedAt: detail.generatedAt }
                          : {}),
                        ...(detail.sources.length > 0
                          ? { sources: detail.sources }
                          : {}),
                      }
                    : {}),
                });
              }
              truncated = true;
              break;
            } else {
              truncated = true;
              break;
            }
          }

          if (includedSections.length > 0) {
            l1Blocks.push(pageChunks.join("\n\n"));
            usedTokens += pageUsed;
          }
        } else {
          truncated = true;
        }
      } else {
        truncated = true;
      }

      matchedPages.push({
        kbId: detail.candidate.kb.id,
        kbName: detail.candidate.kb.name,
        page: detail.candidate.page,
        title: detail.candidate.title,
        reason: detail.candidate.reason,
        score: Number(detail.candidate.score.toFixed(6)),
        sections: includedSections,
        ...(includeProvenance ? { trustStatus: detail.trustStatus } : {}),
        ...(detail.relation ? { relation: detail.relation } : {}),
        ...(detail.epistemicAlert
          ? { epistemicAlert: detail.epistemicAlert }
          : {}),
      });
    }

    if (l1Blocks.length > 0) {
      parts.push(`## Sections\n\n${l1Blocks.join("\n\n")}`);
    }

    const neighborPages: ContextPackNeighborPage[] = [];
    if (includeGraphNeighbors && neighborCandidates.length > 0) {
      const neighborLines: string[] = [];
      const currentTokens = estimateTokens(parts.join("\n\n"));
      const headingTokens = estimateTokens(neighborHeading) + 2;
      let neighborUsed = headingTokens;

      for (const neighbor of neighborCandidates) {
        const relationTag =
          neighbor.relation && neighbor.relation !== "links_to"
            ? ` [${neighbor.relation}]`
            : "";
        const line = `- **${neighbor.title}** (\`${neighbor.page}\`)${relationTag}${neighbor.description ? ` — ${neighbor.description}` : ""}`;
        const lineTokens = estimateTokens(line) + 1;
        if (currentTokens + neighborUsed + lineTokens <= l2BudgetLimit) {
          neighborLines.push(line);
          neighborPages.push(neighbor);
          neighborUsed += lineTokens;
        } else {
          truncated = true;
          break;
        }
      }

      if (neighborLines.length > 0) {
        parts.push(`${neighborHeading}\n${neighborLines.join("\n")}`);
      }
    }

    if (warningsBlock) {
      const remainingForWarnings =
        maxTokens - estimateTokens(parts.join("\n\n"));
      if (remainingForWarnings > 10) {
        const trimmedWarnings = trimTextToTokenBudget(
          warningsBlock,
          remainingForWarnings,
        );
        if (trimmedWarnings.content) {
          parts.push(trimmedWarnings.content);
          if (trimmedWarnings.truncated) truncated = true;
        }
      } else {
        truncated = true;
      }
    }

    let packedMarkdown = parts.join("\n\n");
    let finalTokens = estimateTokens(packedMarkdown);
    if (finalTokens > maxTokens) {
      const finalTrimmed = trimTextToTokenBudget(packedMarkdown, maxTokens);
      packedMarkdown = finalTrimmed.content;
      finalTokens = finalTrimmed.tokens;
      truncated = true;
    }

    return {
      packedMarkdown,
      budget: {
        maxTokens,
        usedTokens: finalTokens,
        truncated,
      },
      matchedPages,
      neighborPages,
      citations,
      warnings,
    };
  }

  buildQaSearchPort(
    auth: AuthActor,
    scope: { workspaceId?: string; kbId?: string; kbIds?: string[] },
  ): KbSearchPort {
    return {
      search: async (input) => {
        const targetScope = {
          workspaceId: scope.workspaceId,
          kbId: input.kbId ?? scope.kbId,
          kbIds: input.kbIds ?? scope.kbIds,
        };
        const [res, validated] = await Promise.all([
          this.search(auth, {
            ...targetScope,
            query: input.query,
            paths: input.paths,
            limit: input.limit,
            mode: this.embeddingService.isEnabled() ? "hybrid" : "bm25",
          }),
          this.validateRetrievalScope(auth, targetScope),
        ]);
        const kbModeById = new Map(
          validated.accessibleKbs.map((kb) => [kb.id, kb.mode]),
        );
        return res.results.map((hit) => ({
          kbId: hit.kbId,
          kbName: hit.kbName,
          kbMode: kbModeById.get(hit.kbId),
          pagePath: hit.page,
          title: hit.title,
          sectionAnchor: hit.section,
          sectionHeading: hit.heading,
          excerpt: hit.content,
          score: hit.score,
          sources: hit.sources,
        }));
      },
      read: async (input) => {
        const { kb } = await this.requireKbPermission(
          auth,
          input.kbId,
          "kb:read",
        );
        const faqId = extractFaqPageId(input.pagePath);
        if (faqId) {
          const faq = await this.db.getKbFaq(input.kbId, faqId);
          if (!faq) {
            throw notFound(`FAQ "${faqId}" not found in KB "${input.kbId}".`);
          }
          return {
            kbId: input.kbId,
            kbName: kb.name,
            kbMode: kb.mode,
            pagePath: `faq/${faq.id}`,
            title: faq.question,
            type: "faq",
            description: "Standard FAQ entry",
            tags: faq.tags,
            content: faq.answer,
            sections: [
              {
                anchor: "faq",
                heading: "标准问答 FAQ",
                content: faq.answer,
              },
            ],
            sources: faq.sourcePage ? [faq.sourcePage] : [],
            verified: faq.createdBy ? [faq.createdBy] : [],
            trustStatus: "verified",
            availableAnchors: ["faq"],
          };
        }
        const sourceChunkId = extractSourceChunkPageId(input.pagePath);
        if (sourceChunkId) {
          const source = await this.db.getDataSource(input.kbId, sourceChunkId);
          if (!source) {
            throw notFound(
              `Data source "${sourceChunkId}" not found in KB "${input.kbId}".`,
            );
          }
          const chunks = await this.db.listSourceChunks(
            input.kbId,
            sourceChunkId,
          );
          const allSections = chunks.map((chunk) => ({
            anchor: `chunk-${chunk.chunkIndex}`,
            heading: `Source Chunk #${chunk.chunkIndex + 1}`,
            content: chunk.content,
          }));
          const availableAnchors = allSections.map((s) => s.anchor);
          const wanted =
            input.sections && input.sections.length > 0
              ? new Set(
                  input.sections.map((s) => s.replace(/^#/u, "").toLowerCase()),
                )
              : null;
          const selected = wanted
            ? allSections.filter((s) => wanted.has(s.anchor.toLowerCase()))
            : allSections;
          const active = selected.length > 0 ? selected : allSections;
          return {
            kbId: input.kbId,
            kbName: kb.name,
            kbMode: kb.mode,
            pagePath: `sources/${sourceChunkId}`,
            title: source.name,
            type: "source_chunk",
            description: "Uncompiled source chunk",
            tags: [source.type],
            content: active.map((s) => s.content).join("\n\n"),
            sections: active,
            sources: [source.uri ?? `doc://${source.id}`],
            verified: [],
            trustStatus: "generated",
            availableAnchors,
          };
        }

        const relative = normalizePagePath(input.pagePath);
        const { page, parsedSections } = await this.getCachedPageRecord(
          kb,
          relative,
        );
        const { issues } = await this.getCachedPageClaims(
          kb.id,
          relative,
          page.versionHash,
        );
        const trust = computePageTrustMetadata(page, issues);
        const markdown = page.markdown;
        const availableAnchors = parsedSections.map((s) => s.anchor);

        const baseResult = {
          kbId: input.kbId,
          kbName: kb.name,
          kbMode: kb.mode,
          pagePath: relative,
          title: page.title,
          type: page.type,
          description: page.description,
          tags: page.tags,
          sources: page.sources.map((s) => s.resource),
          verified: page.verified.map((v) => v.by),
          trustStatus: trust.trustStatus,
          ...(trust.verifiedAt ? { verifiedAt: trust.verifiedAt } : {}),
          ...(trust.generatedAt ? { generatedAt: trust.generatedAt } : {}),
          driftIssueCount: trust.driftIssueCount,
          unresolvedIssueCount: trust.unresolvedIssueCount,
          availableAnchors,
        };

        if (input.sections && input.sections.length > 0) {
          const wanted = new Set(
            input.sections.map((s) => s.replace(/^#/u, "").toLowerCase()),
          );
          const selected = parsedSections.filter((s) =>
            wanted.has(s.anchor.toLowerCase()),
          );
          return {
            ...baseResult,
            content:
              selected.length > 0
                ? selected.map((s) => s.raw).join("\n\n")
                : markdown,
            sections: selected.map((s) => ({
              anchor: s.anchor,
              heading: s.heading,
              content: s.raw,
            })),
          };
        }

        return {
          ...baseResult,
          content: markdown,
          sections: parsedSections.map((s) => ({
            anchor: s.anchor,
            heading: s.heading,
            content: s.raw,
          })),
        };
      },
      listKbs: async () => {
        const kbs = await this.listKnowledgeBases(auth, scope.workspaceId);
        return kbs.map((kb) => ({
          id: kb.id,
          workspaceId: kb.workspaceId,
          name: kb.name,
          slug: kb.slug,
          description: kb.description,
          mode: kb.mode,
          pageCount: kb.pageCount,
        }));
      },
      listPages: async (kbId) => {
        const pages = await this.listPages(auth, kbId);
        return pages.map((p) => p.path);
      },
    };
  }

  async *streamAsk(
    auth: AuthActor,
    params: AskParams,
  ): AsyncGenerator<KbAskStreamEvent, void, void> {
    const { accessibleKbs } = await this.validateRetrievalScope(auth, {
      workspaceId: params.workspaceId,
      kbId: params.kbId,
      kbIds: params.kbIds,
    });
    const workspaceIds = Array.from(
      new Set(
        params.workspaceId
          ? [params.workspaceId]
          : accessibleKbs.map((kb) => kb.workspaceId),
      ),
    );
    for (const wsId of workspaceIds) {
      await this.assertWorkspaceTokenQuota(wsId);
    }
    const ports = this.buildQaSearchPort(auth, {
      workspaceId: params.workspaceId,
      kbId: params.kbId,
      kbIds: params.kbIds,
    });

    try {
      for await (const event of streamKbQaAgent({
        question: params.question,
        ports,
        kbId: params.kbId,
        kbIds: params.kbIds,
        history: params.history,
        maxTurns: params.maxTurns,
        mode: params.mode ?? "auto",
        anthropicApiKey: this.config.anthropicApiKey,
      })) {
        if (event.type === "done") {
          const targetWsId = workspaceIds[0];
          if (targetWsId) {
            const inputTokens =
              event.inputTokens && event.inputTokens > 0
                ? event.inputTokens
                : estimateTokens(params.question);
            const outputTokens =
              event.outputTokens && event.outputTokens > 0
                ? event.outputTokens
                : estimateTokens(event.answer);
            await this.recordUsageBestEffort(
              targetWsId,
              params.kbId ??
                (accessibleKbs.length === 1 ? accessibleKbs[0]?.id : null),
              "qa",
              inputTokens,
              outputTokens,
              event.mode,
              { stream: true },
            );
          }
        }
        yield mapAgentStreamEvent(event);
      }
    } catch (error) {
      yield { type: "error", message: errorMessage(error) };
    }
  }

  async runAsk(
    auth: AuthActor,
    params: AskParams,
  ): Promise<{
    answer: string;
    citations: KbCitation[];
    toolCalls: Array<{
      tool: string;
      input: Record<string, unknown>;
      summary?: string;
    }>;
    mode: "claude-agent-sdk" | "extractive-fallback";
  }> {
    const { accessibleKbs } = await this.validateRetrievalScope(auth, {
      workspaceId: params.workspaceId,
      kbId: params.kbId,
      kbIds: params.kbIds,
    });
    const workspaceIds = Array.from(
      new Set(
        params.workspaceId
          ? [params.workspaceId]
          : accessibleKbs.map((kb) => kb.workspaceId),
      ),
    );
    for (const wsId of workspaceIds) {
      await this.assertWorkspaceTokenQuota(wsId);
    }
    const ports = this.buildQaSearchPort(auth, {
      workspaceId: params.workspaceId,
      kbId: params.kbId,
      kbIds: params.kbIds,
    });

    const result = await runKbQaAgent({
      question: params.question,
      ports,
      kbId: params.kbId,
      kbIds: params.kbIds,
      history: params.history,
      maxTurns: params.maxTurns,
      mode: params.mode ?? "auto",
      anthropicApiKey: this.config.anthropicApiKey,
    });

    const targetWsId = workspaceIds[0];
    if (targetWsId) {
      const inputTokens =
        result.inputTokens && result.inputTokens > 0
          ? result.inputTokens
          : estimateTokens(params.question);
      const outputTokens =
        result.outputTokens && result.outputTokens > 0
          ? result.outputTokens
          : estimateTokens(result.answer);
      await this.recordUsageBestEffort(
        targetWsId,
        params.kbId ??
          (accessibleKbs.length === 1 ? accessibleKbs[0]?.id : null),
        "qa",
        inputTokens,
        outputTokens,
        result.mode,
      );
    }

    return {
      answer: result.answer,
      citations: result.citations.map(mapCitation),
      toolCalls: result.toolCalls.map((call) => ({
        tool: call.tool,
        input: toRecord(call.input),
        ...(call.summary !== undefined ? { summary: call.summary } : {}),
      })),
      mode: result.mode,
    };
  }

  async mcpBeginRun(
    auth: AuthActor,
    input: { kbId: string; mode?: "full" | "incremental"; language?: string },
  ): Promise<{
    sessionId: string;
    kbId: string;
    mode: "full" | "incremental";
    language: string;
    sources: Array<{ id: string; name: string; type: string; uri?: string }>;
    existingPages: string[];
    claimsIssues: GroundingIssue[];
  }> {
    const { kb } = await this.requireKbPermission(
      auth,
      input.kbId,
      "page:write",
    );
    const storage = await this.storageManager.initializeKbStorage(kb.id);
    const snapshot = await snapshotGeneratedProvenance(storage, "/");
    const existingPages = (await listWikiConceptPaths(storage, "/")).map((p) =>
      p.replace(/^\/+/u, ""),
    );
    const sources = await this.db.listDataSources(kb.id);
    const { issues } = await this.claimsService.inspectKbClaims(kb.id);

    const now = new Date().toISOString();
    const run: KbRunRecord = {
      id: `run_${randomUUID().replaceAll("-", "").slice(0, 14)}`,
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      mode: input.mode ?? "incremental",
      language: input.language ?? kb.language ?? "en",
      status: "active",
      initialProvenance: serializeGeneratedProvenance(snapshot),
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
      sources: sources.map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        ...(s.uri ? { uri: s.uri } : {}),
      })),
      existingPages,
      claimsIssues: issues,
    };
  }

  async mcpSubmitPlan(
    auth: AuthActor,
    input: {
      sessionId: string;
      pages: KbPlanPageEntry[];
      removePages?: string[];
    },
  ): Promise<{
    sessionId: string;
    accepted: number;
    removed: string[];
    remaining: number;
  }> {
    const run = await this.requireActiveRun(auth, input.sessionId);
    const normalizedPages = input.pages.map((entry) => ({
      ...entry,
      path: normalizePagePath(entry.path),
    }));
    const removePages = (input.removePages ?? []).map(normalizePagePath);

    if (removePages.length > 0) {
      const storage = this.storageManager.getKbStorage(run.kbId);
      const fsBackend = new FsOkfStorage(storage.rootDir);
      for (const pagePath of removePages) {
        if (await fsBackend.exists(pagePath)) {
          await fsBackend.delete(pagePath);
        }
        await this.db.deletePageClaims(run.kbId, pagePath);
      }
    }

    const updated: KbRunRecord = {
      ...run,
      plan: { pages: normalizedPages, removePages },
      completedPages: [],
      updatedAt: new Date().toISOString(),
    };
    await this.db.updateKbRun(updated);

    return {
      sessionId: run.id,
      accepted: normalizedPages.length,
      removed: removePages,
      remaining: normalizedPages.length,
    };
  }

  async mcpNextPage(
    auth: AuthActor,
    sessionId: string,
  ): Promise<{
    sessionId: string;
    done: boolean;
    remaining: number;
    page: KbPlanPageEntry | null;
    existingMarkdown?: string;
    existingClaims?: InspectedClaim[];
  }> {
    const run = await this.requireActiveRun(auth, sessionId);
    const planned = run.plan?.pages ?? [];
    const completedSet = new Set(run.completedPages);
    const pending = planned.filter((entry) => !completedSet.has(entry.path));

    if (pending.length === 0) {
      return {
        sessionId: run.id,
        done: true,
        remaining: 0,
        page: null,
      };
    }

    const next = pending[0];
    const storage = this.storageManager.getKbStorage(run.kbId);
    const existingMarkdown = (await storage.exists(next.path))
      ? await storage.read(next.path)
      : undefined;
    const { claims } = await this.claimsService.inspectPageClaims(
      run.kbId,
      next.path,
    );

    return {
      sessionId: run.id,
      done: false,
      remaining: pending.length,
      page: next,
      ...(existingMarkdown !== undefined ? { existingMarkdown } : {}),
      existingClaims: claims,
    };
  }

  async mcpInspectPageClaims(
    auth: AuthActor,
    input: { kbId: string; page: string; sessionId?: string },
  ): Promise<{
    kbId: string;
    page: string;
    claims: InspectedClaim[];
    issues: GroundingIssue[];
  }> {
    await this.requireKbPermission(auth, input.kbId, "kb:read");
    const normalized = normalizePagePath(input.page);
    const { claims, issues } = await this.claimsService.inspectPageClaims(
      input.kbId,
      normalized,
    );
    return { kbId: input.kbId, page: normalized, claims, issues };
  }

  async mcpSubmitPage(
    auth: AuthActor,
    input: {
      sessionId: string;
      page: string;
      markdown: string;
      claims?: ClaimOperation[];
      commitMessage?: string;
    },
  ): Promise<{
    sessionId: string;
    page: string;
    completed: boolean;
    remaining: number;
    validation: FrontmatterValidation;
    repaired: boolean;
    claimsCount: number;
  }> {
    const run = await this.requireActiveRun(auth, input.sessionId);
    const relative = normalizePagePath(input.page);
    const storage = await this.storageManager.initializeKbStorage(run.kbId);
    const fsBackend = new FsOkfStorage(storage.rootDir);

    const repairResult = repairOkfFrontmatter(
      input.markdown,
      relative,
      resolveConceptTypeLabel(run.language),
    );
    await fsBackend.write(relative, repairResult.content);
    const validation = validateOkfFrontmatter(repairResult.content);

    let claimsCount = 0;
    if (input.claims && input.claims.length > 0) {
      const pageVersion = hashConceptBody(repairResult.content);
      const saved = await this.claimsService.reconcilePageClaims(
        run.kbId,
        relative,
        input.claims,
        pageVersion,
        `okf-kb/mcp/${auth.actorName}`,
      );
      claimsCount = saved.claims.length;
    }

    const completedPages = Array.from(
      new Set([...run.completedPages, relative]),
    );
    const updated: KbRunRecord = {
      ...run,
      completedPages,
      updatedAt: new Date().toISOString(),
    };
    await this.db.updateKbRun(updated);

    const planned = run.plan?.pages ?? [];
    const completedSet = new Set(completedPages);
    const remaining = planned.filter((p) => !completedSet.has(p.path)).length;

    return {
      sessionId: run.id,
      page: relative,
      completed: true,
      remaining,
      validation,
      repaired: repairResult.changed,
      claimsCount,
    };
  }

  async mcpFinishRun(
    auth: AuthActor,
    input: { sessionId: string; summary?: string },
  ): Promise<{
    sessionId: string;
    kbId: string;
    status: "finished";
    revisionSha: string | null;
    completedPages: string[];
    pageCount: number;
    indexedSections: number;
    summary?: string;
  }> {
    const run = await this.requireActiveRun(auth, input.sessionId);
    const { kb } = await this.requireKbPermission(auth, run.kbId, "page:write");
    const initialProvenance = deserializeGeneratedProvenance(
      run.initialProvenance,
    );

    const finalized = await this.finalizeKbBundle(kb, {
      initialProvenance,
      language: run.language,
      producerActor: `okf-kb/mcp/${auth.actorName}`,
      commitMessage:
        input.summary?.trim() ||
        `Finalize collaborative MCP run ${run.id} (${run.completedPages.length} pages)`,
    });

    const now = new Date().toISOString();
    const finished: KbRunRecord = {
      ...run,
      status: "finished",
      summary: input.summary,
      updatedAt: now,
      finishedAt: now,
    };
    await this.db.updateKbRun(finished);

    return {
      sessionId: run.id,
      kbId: run.kbId,
      status: "finished",
      revisionSha: finalized.revisionSha,
      completedPages: run.completedPages,
      pageCount: finalized.pageCount,
      indexedSections: finalized.sectionCount,
      ...(input.summary ? { summary: input.summary } : {}),
    };
  }

  private async requireActiveRun(
    auth: AuthActor,
    sessionId: string,
  ): Promise<KbRunRecord> {
    const run = await this.db.getKbRun(sessionId);
    if (!run) throw notFound(`Run session "${sessionId}" not found.`);
    await this.authService.assertKbPermission(auth, run.kbId, "page:write");
    if (run.status !== "active") {
      throw badRequest(`Run session "${sessionId}" is already ${run.status}.`);
    }
    return run;
  }

  private async refreshKbPageCount(
    kbId: string,
    workspaceId?: string,
  ): Promise<number> {
    const storage = this.storageManager.getKbStorage(kbId);
    const count = (await listWikiConceptPaths(storage, "/")).length;
    await this.db.updateKnowledgeBase(kbId, {
      pageCount: count,
      updatedAt: new Date().toISOString(),
    });
    await this.invalidateKbMetaCache(kbId, workspaceId);
    return count;
  }
}

function extractFaqPageId(rawPath: string): string | null {
  const clean = rawPath.trim().replace(/^\/+/u, "");
  const match = /^faq\/([^/]+)$/u.exec(clean);
  return match?.[1] ?? null;
}

function extractSourceChunkPageId(rawPath: string): string | null {
  const clean = rawPath.trim().replace(/^\/+/u, "");
  const match = /^sources\/([^/]+)$/u.exec(clean);
  return match?.[1] ?? null;
}

const FAQ_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "do",
  "does",
  "did",
  "can",
  "could",
  "should",
  "would",
  "how",
  "what",
  "where",
  "when",
  "why",
  "who",
  "to",
  "of",
  "in",
  "on",
  "for",
  "with",
  "at",
  "by",
  "from",
  "i",
  "we",
  "you",
]);

function normalizeFaqText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(
      /[^\p{Letter}\p{Number}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\s]/gu,
      " ",
    )
    .replace(/\s+/gu, " ")
    .trim();
}

function extractFaqWordTokens(normalized: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of normalized.matchAll(/[a-z0-9]+/gu)) {
    const token = match[0];
    if (token.length >= 2 && !FAQ_STOP_WORDS.has(token)) {
      tokens.add(token);
    }
  }
  return tokens;
}

function extractCjkBigrams(normalized: string): Set<string> {
  const runs = normalized.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu,
  );
  const bigrams = new Set<string>();
  if (!runs) return bigrams;
  for (const run of runs) {
    const chars = Array.from(run);
    if (chars.length === 1) {
      bigrams.add(chars[0]!);
      continue;
    }
    for (let i = 0; i < chars.length - 1; i += 1) {
      bigrams.add(`${chars[i]}${chars[i + 1]}`);
    }
  }
  return bigrams;
}

function setOverlapMetrics(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): { jaccard: number; dice: number } {
  if (left.size === 0 || right.size === 0) {
    return { jaccard: 0, dice: 0 };
  }
  let intersection = 0;
  for (const item of left) {
    if (right.has(item)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return {
    jaccard: union > 0 ? intersection / union : 0,
    dice: (2 * intersection) / (left.size + right.size),
  };
}

function scoreFaqPair(queryNorm: string, candidateNorm: string): number {
  if (!queryNorm || !candidateNorm) return 0;
  if (queryNorm === candidateNorm) return 1;

  const minLen = Math.min(queryNorm.length, candidateNorm.length);
  const maxLen = Math.max(queryNorm.length, candidateNorm.length);
  const hasCjk =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
      queryNorm,
    );
  const minSubstrLen = hasCjk ? 2 : 3;
  if (
    minLen >= minSubstrLen &&
    (candidateNorm.includes(queryNorm) || queryNorm.includes(candidateNorm))
  ) {
    return Math.min(0.99, 0.95 + 0.04 * (minLen / maxLen));
  }

  const qWords = extractFaqWordTokens(queryNorm);
  const cWords = extractFaqWordTokens(candidateNorm);
  const qCjk = extractCjkBigrams(queryNorm);
  const cCjk = extractCjkBigrams(candidateNorm);

  const qCombined = new Set<string>([...qWords, ...qCjk]);
  const cCombined = new Set<string>([...cWords, ...cCjk]);
  const combined = setOverlapMetrics(qCombined, cCombined);
  const cjkMetrics = setOverlapMetrics(qCjk, cCjk);
  const wordMetrics = setOverlapMetrics(qWords, cWords);

  return Math.max(
    combined.jaccard,
    wordMetrics.jaccard,
    cjkMetrics.dice * 0.92,
    combined.dice * 0.85,
  );
}

export function scoreFaqMatch(
  query: string,
  faq: Pick<KbFaq, "question" | "similarQuestions">,
): number {
  const queryNorm = normalizeFaqText(query);
  if (!queryNorm) return 0;
  let best = scoreFaqPair(queryNorm, normalizeFaqText(faq.question));
  for (const similar of faq.similarQuestions) {
    const candidateScore = scoreFaqPair(queryNorm, normalizeFaqText(similar));
    if (candidateScore > best) {
      best = candidateScore;
    }
  }
  return Math.round(best * 1000) / 1000;
}

export function normalizePagePath(rawPath: string): string {
  const normalized = normalizeVirtualPath(rawPath).replace(/^\/+/u, "");
  if (!normalized || !normalized.toLowerCase().endsWith(".md")) {
    throw badRequest(`OKF page path must be a .md file path: ${rawPath}`);
  }
  return normalized;
}

const RESERVED_WIKI_FILENAMES = new Set([
  "index.md",
  "log.md",
  "instructions.md",
]);

function normalizeImportFilePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    throw badRequest(`Invalid OKF import path: "${rawPath}"`);
  }
  const posixPath = trimmed.replaceAll("\\", "/");
  const segments = posixPath.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.startsWith("."),
    )
  ) {
    throw badRequest(`Invalid OKF import path: "${rawPath}"`);
  }
  if (!posixPath.toLowerCase().endsWith(".md")) {
    throw badRequest(`OKF import path must end with .md: "${rawPath}"`);
  }
  return posixPath;
}

function normalizeMovablePagePath(rawPath: string): string {
  const trimmed = rawPath.trim().replaceAll("\\", "/").replace(/^\/+/u, "");
  if (!trimmed) {
    throw badRequest(`OKF page path must be a .md file path: ${rawPath}`);
  }
  const segments = trimmed.split("/");
  if (
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment === ".." ||
        segment.startsWith("."),
    )
  ) {
    throw badRequest(`Invalid OKF page path: "${rawPath}"`);
  }
  if (!trimmed.toLowerCase().endsWith(".md")) {
    throw badRequest(`OKF page path must be a .md file path: ${rawPath}`);
  }
  const baseName = path.posix.basename(trimmed).toLowerCase();
  if (RESERVED_WIKI_FILENAMES.has(baseName)) {
    throw badRequest(`Reserved OKF file cannot be moved: "${trimmed}"`);
  }
  return trimmed;
}

const EXTERNAL_LINK_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/iu;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/u;
const INLINE_CODE_OR_MD_LINK_RE =
  /(`+)(?:(?!\1)[^\n])+\1|(!?\[[^\]\n]*\]\()([^)\n]+)(\))/gu;

function decodeLinkPath(value: string): string {
  return value.replace(/%[0-9a-fA-F]{2}(?:%[0-9a-fA-F]{2})*/gu, (seq) => {
    const bytes = new Uint8Array(
      seq
        .slice(1)
        .split("%")
        .map((hex) => Number.parseInt(hex, 16)),
    );
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  });
}

function formatMdHrefPath(relPath: string, isAngle: boolean): string {
  if (isAngle) return relPath;
  return relPath
    .split("/")
    .map((segment) =>
      /[\s()<>]/u.test(segment) ? encodeURIComponent(segment) : segment,
    )
    .join("/");
}

function rewriteMarkdownLinksOutsideFences(
  markdown: string,
  sourcePagePath: string,
  transformTarget: (
    resolvedTarget: string,
    isRootRelative: boolean,
  ) => string | null,
): { content: string; changed: boolean } {
  const lines = markdown.split("\n");
  const sourceDir = path.posix.dirname(`/${sourcePagePath}`);
  let changed = false;
  let inFrontmatter = false;
  let fenceChar: string | null = null;
  let fenceLen = 0;

  const rewrittenLines = lines.map((line, index) => {
    const lineNoCr = line.endsWith("\r") ? line.slice(0, -1) : line;
    const cr = line.endsWith("\r") ? "\r" : "";

    if (index === 0 && lineNoCr.trim() === "---") {
      inFrontmatter = true;
      return line;
    }
    if (inFrontmatter) {
      if (lineNoCr.trim() === "---" || lineNoCr.trim() === "...") {
        inFrontmatter = false;
      }
      return line;
    }

    if (fenceChar !== null) {
      const closePattern = new RegExp(
        `^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`,
        "u",
      );
      if (closePattern.test(lineNoCr)) {
        fenceChar = null;
        fenceLen = 0;
      }
      return line;
    }

    const openMatch = FENCE_OPEN_RE.exec(lineNoCr);
    if (openMatch?.[1]) {
      const marker = openMatch[1];
      const ch = marker[0] ?? "`";
      const rest = lineNoCr.slice(openMatch[0].length);
      if (ch !== "`" || !rest.includes("`")) {
        fenceChar = ch;
        fenceLen = marker.length;
        return line;
      }
    }

    const updatedLine = lineNoCr.replace(
      INLINE_CODE_OR_MD_LINK_RE,
      (
        fullMatch: string,
        codeTicks: string | undefined,
        linkPrefix: string | undefined,
        rawInsideParens: string | undefined,
        linkSuffix: string | undefined,
      ) => {
        if (codeTicks || !linkPrefix || !rawInsideParens || !linkSuffix) {
          return fullMatch;
        }
        if (linkPrefix.startsWith("!")) {
          return fullMatch;
        }

        const targetMatch = /^(\s*)(?:<([^>\n]+)>|([^\s)]+))([\s\S]*)$/u.exec(
          rawInsideParens,
        );
        if (!targetMatch) {
          return fullMatch;
        }
        const leadingSpace = targetMatch[1] ?? "";
        const isAngle = targetMatch[2] !== undefined;
        const rawHref = targetMatch[2] ?? targetMatch[3] ?? "";
        const trailing = targetMatch[4] ?? "";

        const hashIdx = rawHref.indexOf("#");
        const queryIdx = rawHref.indexOf("?");
        const splitIdx =
          hashIdx === -1
            ? queryIdx
            : queryIdx === -1
              ? hashIdx
              : Math.min(hashIdx, queryIdx);
        const pathPart = splitIdx === -1 ? rawHref : rawHref.slice(0, splitIdx);
        const suffix = splitIdx === -1 ? "" : rawHref.slice(splitIdx);

        if (!pathPart || EXTERNAL_LINK_SCHEME_RE.test(pathPart)) {
          return fullMatch;
        }
        const decodedPath = decodeLinkPath(pathPart);
        if (!decodedPath.toLowerCase().endsWith(".md")) {
          return fullMatch;
        }

        const isRootRelative = decodedPath.startsWith("/");
        const resolvedVirtual = isRootRelative
          ? path.posix.normalize(decodedPath)
          : path.posix.resolve(sourceDir, decodedPath);
        if (
          !resolvedVirtual.startsWith("/") ||
          resolvedVirtual === "/.." ||
          resolvedVirtual.startsWith("/../")
        ) {
          return fullMatch;
        }

        const resolvedTarget = resolvedVirtual.slice(1);
        const nextRelPath = transformTarget(resolvedTarget, isRootRelative);
        if (nextRelPath === null) {
          return fullMatch;
        }

        const formattedHref = `${formatMdHrefPath(nextRelPath, isAngle)}${suffix}`;
        const wrappedHref = isAngle ? `<${formattedHref}>` : formattedHref;
        const replacement = `${linkPrefix}${leadingSpace}${wrappedHref}${trailing}${linkSuffix}`;
        if (replacement !== fullMatch) {
          changed = true;
        }
        return replacement;
      },
    );

    return `${updatedLine}${cr}`;
  });

  return {
    content: changed ? rewrittenLines.join("\n") : markdown,
    changed,
  };
}

function rewriteMovedPageLinks(
  markdown: string,
  fromPath: string,
  toPath: string,
  fromDirChanged: boolean,
  rewriteSelfLinks: boolean,
): string {
  if (!fromDirChanged && !rewriteSelfLinks) {
    return markdown;
  }
  const toDir = path.posix.dirname(`/${toPath}`);
  return rewriteMarkdownLinksOutsideFences(
    markdown,
    fromPath,
    (resolvedTarget, isRootRelative) => {
      const isSelf = resolvedTarget === fromPath;
      if (!fromDirChanged && !isSelf) {
        return null;
      }
      const effectiveTarget =
        isSelf && rewriteSelfLinks ? toPath : resolvedTarget;
      if (isRootRelative) {
        return isSelf && rewriteSelfLinks ? `/${effectiveTarget}` : null;
      }
      return path.posix.relative(toDir, `/${effectiveTarget}`);
    },
  ).content;
}

function rewriteReferencingPageLinks(
  markdown: string,
  referencingPath: string,
  fromPath: string,
  toPath: string,
): { content: string; changed: boolean } {
  const referencingDir = path.posix.dirname(`/${referencingPath}`);
  return rewriteMarkdownLinksOutsideFences(
    markdown,
    referencingPath,
    (resolvedTarget, isRootRelative) => {
      if (resolvedTarget !== fromPath) {
        return null;
      }
      return isRootRelative
        ? `/${toPath}`
        : path.posix.relative(referencingDir, `/${toPath}`);
    },
  );
}

function normalizeSearchMode(mode: SearchParams["mode"]): KbSearchMode {
  if (mode === "exact" || mode === "hybrid") return mode;
  return "bm25";
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return slug || `${fallback}-${randomUUID().slice(0, 6)}`;
}

function buildOkfPage(rawPath: string, markdown: string): OkfPage {
  const cleanPath = rawPath.replace(/^\/+/u, "");
  const fields = parseFrontmatterFields(markdown) ?? {};
  const title =
    typeof fields.title === "string" && fields.title.trim()
      ? fields.title.trim()
      : path.posix.basename(cleanPath, ".md");
  const type =
    typeof fields.type === "string" && fields.type.trim()
      ? fields.type.trim()
      : "Reference";
  const description =
    typeof fields.description === "string" && fields.description.trim()
      ? fields.description.trim()
      : undefined;
  const tags = Array.isArray(fields.tags)
    ? fields.tags.filter(
        (tag): tag is string =>
          typeof tag === "string" && tag.trim().length > 0,
      )
    : [];
  const status =
    typeof fields.status === "string" && fields.status.trim()
      ? fields.status.trim()
      : undefined;
  const sources = extractOkfSources(fields.sources);
  const verified = extractActorEvents(fields.verified);
  const generated = extractSingleActorEvent(fields.generated);
  const versionHash = new Bun.CryptoHasher("sha256")
    .update(markdown)
    .digest("hex");

  return {
    path: cleanPath,
    title,
    type,
    ...(description ? { description } : {}),
    tags,
    ...(status ? { status } : {}),
    sources,
    verified,
    ...(generated ? { generated } : {}),
    markdown,
    versionHash,
  };
}

function extractOkfSources(value: unknown): OkfSource[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): OkfSource[] => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return [];
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.resource !== "string" || !record.resource.trim()) {
      return [];
    }
    return [
      {
        ...record,
        resource: record.resource,
        ...(typeof record.id === "string" && record.id.trim()
          ? { id: record.id }
          : {}),
        ...(typeof record.label === "string" && record.label.trim()
          ? { label: record.label }
          : {}),
      },
    ];
  });
}

function extractActorEvents(value: unknown): OkfActorEvent[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.flatMap((item): OkfActorEvent[] => {
    const parsed = extractSingleActorEvent(item);
    return parsed ? [parsed] : [];
  });
}

function extractSingleActorEvent(value: unknown): OkfActorEvent | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.by !== "string" || !record.by.trim()) return undefined;
  return {
    by: record.by,
    ...(typeof record.at === "string" && record.at.trim()
      ? { at: record.at }
      : {}),
    ...(typeof record.note === "string" && record.note.trim()
      ? { note: record.note }
      : {}),
  };
}

const MANAGED_VERIFIER_PATTERN = /^(?:okf-kb|openwiki)\//u;

function hasHumanVerification(events: readonly OkfActorEvent[]): boolean {
  return events.some((event) => !MANAGED_VERIFIER_PATTERN.test(event.by));
}

function resolveHumanVerifierActor(actorName: string): string {
  const trimmed = actorName.trim();
  if (trimmed && !MANAGED_VERIFIER_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return "human/reviewer";
}

function matchesIfMatchHeader(
  header: string,
  currentEtag: string | null,
  currentVersionHash: string | null,
  exists: boolean,
): boolean {
  const trimmed = header.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return exists;
  if (!exists) return false;
  const normalizedEtag = currentEtag
    ? currentEtag.replace(/^W\//u, "").replace(/^"|"$/gu, "")
    : null;
  return trimmed.split(",").some((part) => {
    const token = part.trim().replace(/^W\//u, "");
    const unquoted = token.replace(/^"|"$/gu, "");
    return (
      (currentEtag !== null &&
        (token === currentEtag || unquoted === normalizedEtag)) ||
      (currentVersionHash !== null && unquoted === currentVersionHash)
    );
  });
}

async function appendKbLogEntry(
  fsBackend: OkfStorageBackend,
  entry: { at: string; action: string; summary: string },
): Promise<void> {
  const logPath = "/log.md";
  const existing = (await fsBackend.exists(logPath))
    ? await fsBackend.read(logPath)
    : "# Activity Log\n";
  const prefix = existing.endsWith("\n") ? existing : `${existing}\n`;
  const line = `- **${entry.at}** \`[${entry.action}]\` ${entry.summary}\n`;
  await fsBackend.write(logPath, `${prefix}${line}`);
}

interface CompileCheckpoint {
  plan?: WikiPlan;
  completedPages?: string[];
}

function extractCompileCheckpoint(
  options: Record<string, unknown>,
): CompileCheckpoint | null {
  const raw = options.checkpoint;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  let plan: WikiPlan | undefined;
  if (
    typeof record.plan === "object" &&
    record.plan !== null &&
    !Array.isArray(record.plan)
  ) {
    const planRecord = record.plan as Record<string, unknown>;
    if (Array.isArray(planRecord.pages)) {
      const pages = planRecord.pages.flatMap((entry) => {
        if (
          typeof entry !== "object" ||
          entry === null ||
          Array.isArray(entry)
        ) {
          return [];
        }
        const item = entry as Record<string, unknown>;
        if (typeof item.path !== "string" || typeof item.title !== "string") {
          return [];
        }
        return [
          {
            path: item.path,
            title: item.title,
            ...(typeof item.type === "string" ? { type: item.type } : {}),
            purpose: typeof item.purpose === "string" ? item.purpose : "",
            ...(Array.isArray(item.seedSourceIds)
              ? {
                  seedSourceIds: item.seedSourceIds.filter(
                    (id): id is string => typeof id === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(item.relatedPages)
              ? {
                  relatedPages: item.relatedPages.filter(
                    (p): p is string => typeof p === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(item.instructions)
              ? {
                  instructions: item.instructions.filter(
                    (line): line is string => typeof line === "string",
                  ),
                }
              : {}),
          },
        ];
      });
      plan = {
        ...(typeof planRecord.summary === "string"
          ? { summary: planRecord.summary }
          : {}),
        pages,
      };
    }
  }
  const completedPages = Array.isArray(record.completedPages)
    ? record.completedPages.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : undefined;
  if (!plan && (!completedPages || completedPages.length === 0)) {
    return null;
  }
  return {
    ...(plan ? { plan } : {}),
    ...(completedPages ? { completedPages } : {}),
  };
}

const FORBIDDEN_REPO_SEGMENTS = new Set([".git", "node_modules", "..", "."]);

function sanitizeRepoRelativePath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes("\0")) return null;
  const normalized = rawPath.trim().replaceAll("\\", "/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    /^[a-zA-Z]:/u.test(normalized)
  ) {
    return null;
  }
  const stripped = normalized.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
  if (!stripped) return null;
  const segments = stripped.split("/");
  if (segments.some((seg) => !seg || FORBIDDEN_REPO_SEGMENTS.has(seg))) {
    return null;
  }
  return segments.join("/");
}

function assertSafeRepoRelativePath(rawPath: string): string {
  const clean = sanitizeRepoRelativePath(rawPath);
  if (!clean) {
    throw new Error(`Invalid or forbidden repository path: ${rawPath}`);
  }
  return clean;
}

function assertSafeRepoDir(rawDir: string): string {
  const trimmed = rawDir
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "");
  if (!trimmed || trimmed === ".") return "";
  return assertSafeRepoRelativePath(trimmed);
}

function buildRepoPatternMatcher(
  pattern: string,
): (filePath: string) => boolean {
  const hasGlob = pattern.includes("*") || pattern.includes("?");
  if (!hasGlob) {
    const needle = pattern.toLowerCase();
    return (filePath) => filePath.toLowerCase().includes(needle);
  }
  const regexSource = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*\*/gu, "\0")
    .replace(/\*/gu, "[^/]*")
    .replace(/\?/gu, "[^/]")
    .replaceAll("\0", ".*");
  const regex = new RegExp(`^${regexSource}$`, "iu");
  const matchBasename = !pattern.includes("/");
  return (filePath) =>
    regex.test(filePath) ||
    (matchBasename && regex.test(path.posix.basename(filePath)));
}

async function walkRepoFilesSafe(
  canonicalRoot: string,
  maxFiles: number,
): Promise<Array<{ path: string; bytes: number }>> {
  const results: Array<{ path: string; bytes: number }> = [];

  async function walk(currentDir: string, prefix: string): Promise<void> {
    if (results.length >= maxFiles) return;
    const entries = await readdir(currentDir, { withFileTypes: true }).catch(
      () => [],
    );
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      if (FORBIDDEN_REPO_SEGMENTS.has(entry.name)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".")) continue;
        await walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const info = await stat(abs).catch(() => null);
      if (!info || info.size === 0 || info.size > 512 * 1024) continue;
      results.push({ path: rel, bytes: info.size });
    }
  }

  await walk(canonicalRoot, "");
  return results;
}

function sliceSourceText(content: string, range?: SourceReadRange): string {
  if (!range) return content;
  if (range.startLine !== undefined || range.endLine !== undefined) {
    const lines = content.split(/\r?\n/u);
    const start = Math.max(1, range.startLine ?? 1);
    const end = Math.min(lines.length, range.endLine ?? lines.length);
    return lines.slice(start - 1, end).join("\n");
  }
  if (range.startChar !== undefined || range.endChar !== undefined) {
    const start = Math.max(0, range.startChar ?? 0);
    const end = range.endChar ?? content.length;
    return content.slice(start, end);
  }
  return content;
}

function mapCitation(citation: AgentCitation): KbCitation {
  return {
    ...(citation.index !== undefined ? { index: citation.index } : {}),
    kbId: citation.kbId,
    ...(citation.kbName ? { kbName: citation.kbName } : {}),
    ...(citation.kbMode ? { kbMode: citation.kbMode } : {}),
    page: citation.pagePath,
    ...(citation.sectionAnchor ? { section: citation.sectionAnchor } : {}),
    ...(citation.sectionHeading ? { heading: citation.sectionHeading } : {}),
    ref: citation.sectionAnchor
      ? `${citation.pagePath}#${citation.sectionAnchor}`
      : citation.pagePath,
    title: citation.title,
    ...(citation.excerpt ? { excerpt: citation.excerpt } : {}),
    ...(citation.trustStatus ? { trustStatus: citation.trustStatus } : {}),
    ...(citation.verifiedAt ? { verifiedAt: citation.verifiedAt } : {}),
    ...(citation.generatedAt ? { generatedAt: citation.generatedAt } : {}),
    ...(citation.sources ? { sources: citation.sources } : {}),
  };
}

const CODE_SOURCE_TYPES = new Set(["git", "github", "gitlab"]);

function computeKbSourceStats(
  kbMode: KnowledgeBase["mode"],
  sources: readonly DataSource[],
  syncConns: readonly { type: string }[],
) {
  const byType: Record<string, number> = {};
  const entries =
    sources.length > 0
      ? sources.map((s) => {
          const extType =
            typeof s.metadata.connectorType === "string"
              ? s.metadata.connectorType
              : s.type;
          return extType.toLowerCase();
        })
      : syncConns.map((conn) => conn.type.toLowerCase());

  let codeSources = 0;
  let docSources = 0;
  for (const type of entries) {
    byType[type] = (byType[type] ?? 0) + 1;
    if (CODE_SOURCE_TYPES.has(type)) {
      codeSources += 1;
    } else {
      docSources += 1;
    }
  }

  const totalSources = entries.length;
  const codeRatio =
    totalSources > 0
      ? Math.round((codeSources / totalSources) * 1000) / 1000
      : kbMode === "code"
        ? 1
        : 0;

  let dominantSource: string | undefined;
  let dominantCount = 0;
  for (const [type, count] of Object.entries(byType)) {
    if (count > dominantCount) {
      dominantCount = count;
      dominantSource = type;
    }
  }

  return {
    totalSources,
    codeSources,
    docSources,
    codeRatio,
    byType,
    ...(dominantSource ? { dominantSource } : {}),
  };
}

function computePageTrustMetadata(
  page: Pick<OkfPageSummary, "verified" | "generated">,
  issues: readonly GroundingIssue[],
): {
  trustStatus: CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  driftIssueCount: number;
  unresolvedIssueCount: number;
} {
  const driftIssueCount = issues.filter(
    (issue) => issue.kind === "stale",
  ).length;
  const unresolvedIssueCount = issues.filter(
    (issue) => issue.kind === "unresolved",
  ).length;
  const generatedAt = page.generated?.at;
  const verifiedTimestamps = page.verified
    .map((event) => event.at)
    .filter((at): at is string => typeof at === "string" && at.length > 0)
    .sort();
  const verifiedAt =
    verifiedTimestamps.length > 0
      ? verifiedTimestamps[verifiedTimestamps.length - 1]
      : undefined;

  let trustStatus: CitationTrustStatus;
  if (driftIssueCount > 0) {
    trustStatus = "stale";
  } else if (unresolvedIssueCount > 0) {
    trustStatus = "unresolved";
  } else if (
    page.verified.length > 0 &&
    (!generatedAt || (verifiedAt !== undefined && verifiedAt >= generatedAt))
  ) {
    trustStatus = "verified";
  } else {
    trustStatus = "generated";
  }

  return {
    trustStatus,
    ...(verifiedAt ? { verifiedAt } : {}),
    ...(generatedAt ? { generatedAt } : {}),
    driftIssueCount,
    unresolvedIssueCount,
  };
}

function extractIndexTopics(indexMarkdown: string | null): string[] {
  if (!indexMarkdown) return [];
  const matches = Array.from(
    indexMarkdown.matchAll(/\[([^\]]{2,80})\]\(([^)]+\.md)\)/gu),
  );
  return matches
    .map((match) => match[1]?.trim() ?? "")
    .filter((title) => title.length > 0 && title.toLowerCase() !== "index");
}

function deriveStarterQuestions(params: {
  kb: KnowledgeBase;
  effectiveProfile: EffectiveQaProfile;
  pages: readonly OkfPageSummary[];
  sources: readonly DataSource[];
  indexMarkdown: string | null;
  qaConfig: KbQaConfig;
}): string[] {
  const questions: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    questions.push(trimmed);
  };

  for (const pinned of params.qaConfig.pinnedQuestions ?? []) {
    pushUnique(pinned);
  }

  if (params.qaConfig.autoStarterQuestions === false && questions.length > 0) {
    return questions.slice(0, 6);
  }

  const isCode = params.effectiveProfile === "code";
  const indexTopics = extractIndexTopics(params.indexMarkdown);
  const prioritizedPages = [...params.pages].sort((left, right) => {
    const score = (page: OkfPageSummary) => {
      const token = `${page.type} ${page.path}`.toLowerCase();
      if (isCode) {
        if (/architecture|api|reference|runtime|design/u.test(token)) return 0;
        return 1;
      }
      if (/guide|runbook|overview|sop|workflow|policy|concept/u.test(token)) {
        return 0;
      }
      return 1;
    };
    return score(left) - score(right) || left.path.localeCompare(right.path);
  });

  const primaryTitle =
    prioritizedPages[0]?.title ?? indexTopics[0] ?? params.sources[0]?.name;
  const secondaryTitle =
    prioritizedPages[1]?.title ?? indexTopics[1] ?? params.sources[1]?.name;

  if (isCode) {
    if (primaryTitle) {
      pushUnique(
        `Trace the architecture and execution flow of "${primaryTitle}" with file references`,
      );
    }
    if (secondaryTitle) {
      pushUnique(
        `Explain the key APIs, interfaces, and symbols in "${secondaryTitle}"`,
      );
    }
    pushUnique(
      `Draw a Mermaid architecture diagram showing how core modules in "${params.kb.name}" interact`,
    );
    pushUnique(
      `What are the key extension points and failure modes in "${params.kb.name}"?`,
    );
  } else {
    if (primaryTitle) {
      pushUnique(
        `Summarize the step-by-step SOP and prerequisites in "${primaryTitle}"`,
      );
    }
    if (secondaryTitle) {
      pushUnique(
        `List the core rules, exceptions, and caveats documented in "${secondaryTitle}"`,
      );
    }
    pushUnique(
      `Give a grounded overview of the main topics covered in "${params.kb.name}"`,
    );
    pushUnique(
      `Which guidelines or workflows in "${params.kb.name}" have important edge cases to watch for?`,
    );
  }

  return questions.slice(0, 4);
}

function mapAgentStreamEvent(event: KbQaStreamEvent): KbAskStreamEvent {
  switch (event.type) {
    case "tool_call":
      return {
        type: "tool_call",
        tool: event.tool,
        input: toRecord(event.input),
      };
    case "tool_result":
      return {
        type: "tool_result",
        tool: event.tool,
        summary: event.summary,
      };
    case "delta":
      return {
        type: "delta",
        text: event.text,
      };
    case "citations":
      return {
        type: "citations",
        citations: event.citations.map(mapCitation),
      };
    case "done":
      return {
        type: "done",
        answer: event.answer,
        citations: event.citations.map(mapCitation),
        mode: event.mode,
      };
  }
}

function computeUploadRawHash(input: IngestSourceParams): string | null {
  if (input.type !== "upload") return null;
  if (input.rawBytes) {
    return new Bun.CryptoHasher("sha256").update(input.rawBytes).digest("hex");
  }
  if (input.contentBase64) {
    return new Bun.CryptoHasher("sha256")
      .update(Buffer.from(input.contentBase64, "base64"))
      .digest("hex");
  }
  if (input.content !== undefined) {
    return new Bun.CryptoHasher("sha256").update(input.content).digest("hex");
  }
  return null;
}

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return value === undefined ? {} : { value };
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
  );
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = text.length - cjkCount;
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}

function trimTextToTokenBudget(
  text: string,
  maxTokens: number,
): { content: string; tokens: number; truncated: boolean } {
  const fullTokens = estimateTokens(text);
  if (fullTokens <= maxTokens) {
    return { content: text, tokens: fullTokens, truncated: false };
  }
  if (maxTokens <= 0) {
    return { content: "", tokens: 0, truncated: true };
  }

  const suffix = "\n… [truncated]";
  const suffixTokens = estimateTokens(suffix);

  if (maxTokens <= suffixTokens + 2) {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (estimateTokens(text.slice(0, mid)) <= maxTokens) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const content = text.slice(0, lo).trimEnd();
    return { content, tokens: estimateTokens(content), truncated: true };
  }

  const paragraphs = text.split(/\n{2,}/u);
  const keptParagraphs: string[] = [];

  for (const para of paragraphs) {
    const candidate =
      keptParagraphs.length > 0
        ? `${keptParagraphs.join("\n\n")}\n\n${para}${suffix}`
        : `${para}${suffix}`;
    if (estimateTokens(candidate) <= maxTokens) {
      keptParagraphs.push(para);
      continue;
    }

    const prefix =
      keptParagraphs.length > 0 ? `${keptParagraphs.join("\n\n")}\n\n` : "";
    const lines = para.split("\n");
    const keptLines: string[] = [];
    for (const line of lines) {
      const lineCandidate =
        keptLines.length > 0
          ? `${prefix}${keptLines.join("\n")}\n${line}${suffix}`
          : `${prefix}${line}${suffix}`;
      if (estimateTokens(lineCandidate) <= maxTokens) {
        keptLines.push(line);
      } else {
        break;
      }
    }
    if (keptLines.length > 0) {
      const content = `${prefix}${keptLines.join("\n")}${suffix}`;
      return { content, tokens: estimateTokens(content), truncated: true };
    }

    let lo = 0;
    let hi = para.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (
        estimateTokens(`${prefix}${para.slice(0, mid)}${suffix}`) <= maxTokens
      ) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    if (lo > 0) {
      const slice = para.slice(0, lo).trimEnd();
      if (slice) {
        const content = `${prefix}${slice}${suffix}`;
        return { content, tokens: estimateTokens(content), truncated: true };
      }
    }

    if (keptParagraphs.length > 0) {
      const content = `${keptParagraphs.join("\n\n")}${suffix}`;
      return { content, tokens: estimateTokens(content), truncated: true };
    }
    const content = suffix.trimStart();
    return { content, tokens: estimateTokens(content), truncated: true };
  }

  const content = `${keptParagraphs.join("\n\n")}${suffix}`;
  return { content, tokens: estimateTokens(content), truncated: true };
}

function normalizeRepoFilePath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^"|"$/gu, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .split(/[?#]/u, 1)[0]!
    .replaceAll("\\", "/")
    .replace(/^\/+|^\.\//u, "");
  return cleaned === "dev/null" ? "" : cleaned;
}

function extractNormalizedContextPaths(
  activeFiles?: readonly string[],
  gitDiff?: string,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (raw: string) => {
    const normalized = normalizeRepoFilePath(raw);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(normalized);
  };

  for (const file of activeFiles ?? []) {
    push(file);
  }

  if (gitDiff) {
    for (const line of gitDiff.split(/\r?\n/u)) {
      const diffGitMatch = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/u.exec(line);
      if (diffGitMatch) {
        if (diffGitMatch[1]) push(diffGitMatch[1]);
        if (diffGitMatch[2]) push(diffGitMatch[2]);
        continue;
      }
      const plusMatch = /^\+\+\+ (?:"?b\/)?([^"\t]+)"?/u.exec(line);
      if (plusMatch?.[1] && plusMatch[1] !== "/dev/null") {
        push(plusMatch[1]);
        continue;
      }
      const minusMatch = /^--- (?:"?a\/)?([^"\t]+)"?/u.exec(line);
      if (minusMatch?.[1] && minusMatch[1] !== "/dev/null") {
        push(minusMatch[1]);
      }
    }
  }

  return result;
}

function extractPathFromResource(resource: string): string {
  return normalizeRepoFilePath(resource).toLowerCase();
}

function pathsMatch(resourcePath: string, targetPath: string): boolean {
  if (!resourcePath || !targetPath) return false;
  const target = targetPath.toLowerCase();
  if (resourcePath === target) return true;
  if (resourcePath.endsWith(`/${target}`)) return true;
  if (resourcePath.includes("/") && target.endsWith(`/${resourcePath}`)) {
    return true;
  }
  return false;
}

const GENERIC_PATH_TOKENS = new Set([
  "src",
  "apps",
  "packages",
  "lib",
  "dist",
  "index",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "md",
  "json",
  "yaml",
  "yml",
  "py",
  "go",
  "rs",
]);

function deriveContextQuery(
  extractedPaths: readonly string[],
  gitDiff?: string,
): string {
  const terms: string[] = [];
  const seen = new Set<string>();
  const pushTerm = (token: string) => {
    const clean = token.trim().toLowerCase();
    if (clean.length < 2 || GENERIC_PATH_TOKENS.has(clean) || seen.has(clean)) {
      return;
    }
    seen.add(clean);
    terms.push(clean);
  };

  for (const filePath of extractedPaths) {
    const split = filePath
      .replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
      .split(/[/._-]+|\s+/u);
    for (const part of split) {
      pushTerm(part);
      if (terms.length >= 16) return terms.join(" ");
    }
  }

  if (gitDiff) {
    for (const line of gitDiff.split(/\r?\n/u)) {
      if (terms.length >= 16) break;
      const hunkMatch = /^@@[^@]+@@\s*(.+)$/u.exec(line);
      if (hunkMatch?.[1]) {
        for (const match of hunkMatch[1].matchAll(
          /[A-Za-z_][A-Za-z0-9_]{2,}/gu,
        )) {
          pushTerm(match[0]);
          if (terms.length >= 16) break;
        }
        continue;
      }
      if (line.startsWith("+") && !line.startsWith("+++")) {
        const declMatch =
          /\b(?:function|class|interface|type|const|export|def|async)\s+([A-Za-z_][A-Za-z0-9_]{2,})/u.exec(
            line,
          );
        if (declMatch?.[1]) {
          pushTerm(declMatch[1]);
        }
      }
    }
  }

  return terms.join(" ");
}

function splitDiffLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

interface UnifiedDiffOp {
  type: "equal" | "delete" | "insert";
  line: string;
  oldLine: number;
  newLine: number;
}

function buildUnifiedDiff(
  filePath: string,
  beforeText: string | null,
  afterText: string,
): string {
  if (beforeText === null) {
    const afterLines = splitDiffLines(afterText);
    return [
      "--- /dev/null",
      `+++ b/${filePath}`,
      `@@ -0,0 +1,${afterLines.length} @@`,
      ...afterLines.map((line) => `+${line}`),
    ].join("\n");
  }

  if (beforeText === afterText) {
    return "";
  }

  const beforeLines = splitDiffLines(beforeText);
  const afterLines = splitDiffLines(afterText);
  const ops: UnifiedDiffOp[] = [];

  if (beforeLines.length * afterLines.length <= 2_000_000) {
    const n = beforeLines.length;
    const m = afterLines.length;
    const dp = new Int32Array((n + 1) * (m + 1));
    const stride = m + 1;
    for (let i = n - 1; i >= 0; i -= 1) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = m - 1; j >= 0; j -= 1) {
        if (beforeLines[i] === afterLines[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
        } else {
          const down = dp[nextRowOffset + j]!;
          const right = dp[rowOffset + j + 1]!;
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (beforeLines[i] === afterLines[j]) {
        ops.push({
          type: "equal",
          line: beforeLines[i]!,
          oldLine: i + 1,
          newLine: j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        ops.push({
          type: "delete",
          line: beforeLines[i]!,
          oldLine: i + 1,
          newLine: j + 1,
        });
        i += 1;
      } else {
        ops.push({
          type: "insert",
          line: afterLines[j]!,
          oldLine: i + 1,
          newLine: j + 1,
        });
        j += 1;
      }
    }
    while (i < n) {
      ops.push({
        type: "delete",
        line: beforeLines[i]!,
        oldLine: i + 1,
        newLine: j + 1,
      });
      i += 1;
    }
    while (j < m) {
      ops.push({
        type: "insert",
        line: afterLines[j]!,
        oldLine: i + 1,
        newLine: j + 1,
      });
      j += 1;
    }
  } else {
    for (let i = 0; i < beforeLines.length; i += 1) {
      ops.push({
        type: "delete",
        line: beforeLines[i]!,
        oldLine: i + 1,
        newLine: 1,
      });
    }
    for (let j = 0; j < afterLines.length; j += 1) {
      ops.push({
        type: "insert",
        line: afterLines[j]!,
        oldLine: beforeLines.length + 1,
        newLine: j + 1,
      });
    }
  }

  const changedIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]!.type !== "equal") {
      changedIndices.push(idx);
    }
  }
  if (changedIndices.length === 0) {
    return "";
  }

  const contextLines = 3;
  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const output = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1);
    const oldCount = slice.filter((op) => op.type !== "insert").length;
    const newCount = slice.filter((op) => op.type !== "delete").length;
    const first = slice[0]!;
    const oldStart =
      oldCount === 0 ? Math.max(0, first.oldLine - 1) : first.oldLine;
    const newStart =
      newCount === 0 ? Math.max(0, first.newLine - 1) : first.newLine;
    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) {
      const prefix =
        op.type === "equal" ? " " : op.type === "delete" ? "-" : "+";
      output.push(`${prefix}${op.line}`);
    }
  }

  return output.join("\n");
}

interface ParsedDiffFile {
  path: string;
  deleted: boolean;
  hunks: Array<{ start: number; end: number }>;
}

function mergeDiffFiles(
  gitDiff?: string,
  changedFiles?: readonly CheckDiffChangedFile[],
): ParsedDiffFile[] {
  const byKey = new Map<string, ParsedDiffFile>();
  const upsert = (
    rawPath: string,
    deleted: boolean,
    hunks: Array<{ start: number; end: number }> = [],
  ) => {
    const normalized = normalizeRepoFilePath(rawPath);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        path: normalized,
        deleted,
        hunks: [...hunks],
      });
      return;
    }
    if (deleted) existing.deleted = true;
    for (const hunk of hunks) {
      existing.hunks.push(hunk);
    }
  };

  if (gitDiff) {
    let currentOldPath: string | null = null;
    let currentNewPath: string | null = null;
    let currentDeleted = false;
    let currentHunks: Array<{ start: number; end: number }> = [];

    const flush = () => {
      if (!currentOldPath && !currentNewPath) return;
      if (currentOldPath) {
        upsert(currentOldPath, currentDeleted, currentHunks);
      }
      if (
        currentNewPath &&
        currentNewPath.toLowerCase() !== currentOldPath?.toLowerCase()
      ) {
        upsert(currentNewPath, false, currentHunks);
      }
      currentOldPath = null;
      currentNewPath = null;
      currentDeleted = false;
      currentHunks = [];
    };

    for (const line of gitDiff.split(/\r?\n/u)) {
      const diffGitMatch = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/u.exec(line);
      if (diffGitMatch) {
        flush();
        currentOldPath = diffGitMatch[1] ?? null;
        currentNewPath = diffGitMatch[2] ?? null;
        continue;
      }
      if (line.startsWith("deleted file mode")) {
        currentDeleted = true;
        continue;
      }
      const minusMatch = /^--- (?:"?a\/)?([^"\t]+)"?/u.exec(line);
      if (minusMatch?.[1]) {
        if (minusMatch[1] !== "/dev/null") {
          if (!currentOldPath && !currentNewPath) {
            flush();
          }
          currentOldPath = minusMatch[1];
        }
        continue;
      }
      const plusMatch = /^\+\+\+ (?:"?b\/)?([^"\t]+)"?/u.exec(line);
      if (plusMatch?.[1]) {
        if (plusMatch[1] === "/dev/null") {
          currentDeleted = true;
        } else {
          currentNewPath = plusMatch[1];
        }
        continue;
      }
      const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(
        line,
      );
      if (hunkMatch) {
        const oldStart = Number(hunkMatch[1]);
        const oldLen = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
        const start = Math.max(1, oldStart);
        const end = oldLen > 0 ? oldStart + oldLen - 1 : start;
        currentHunks.push({ start, end });
      }
    }
    flush();
  }

  for (const file of changedFiles ?? []) {
    upsert(file.path, Boolean(file.deleted), file.hunks ?? []);
  }

  return Array.from(byKey.values());
}

const REPO_LINE_RANGE_RE = /#L([1-9]\d*)(?:-L([1-9]\d*))?$/u;

function parseEvidenceFileAndRange(
  uri: string,
): { path: string; range: { start: number; end: number } | null } | null {
  const trimmed = uri.trim();
  if (!trimmed) return null;
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//iu.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme !== "repo" && scheme !== "file") {
      return null;
    }
  }
  const rangeMatch = REPO_LINE_RANGE_RE.exec(trimmed);
  const range = rangeMatch
    ? {
        start: Number(rangeMatch[1]),
        end: Number(rangeMatch[2] ?? rangeMatch[1]),
      }
    : null;
  const normalizedPath = normalizeRepoFilePath(trimmed).toLowerCase();
  if (!normalizedPath) return null;
  return { path: normalizedPath, range };
}

function buildDriftRepairPrompt(
  kb: KnowledgeBase,
  checkedFiles: readonly string[],
  affectedPages: readonly DiffAffectedPage[],
): string {
  const lines: string[] = [
    `Knowledge Base Drift Detected in "${kb.name}" (kbId: ${kb.id}).`,
    `Changed files checked (${checkedFiles.length}): ${checkedFiles.join(", ")}`,
    `Affected pages: ${affectedPages.length}`,
    "",
    "Affected pages and drifted claims:",
  ];

  for (const page of affectedPages) {
    lines.push(
      `- ${page.path} ("${page.title}", status=${page.status}, verified=${page.verifiedCount})`,
    );
    for (const claim of page.affectedClaims) {
      lines.push(
        `  - [${claim.reason}] claim ${claim.claimId} (${claim.evidenceUri}): ${claim.statement}`,
      );
    }
    if (page.matchedSources.length > 0) {
      lines.push(`  - matched sources: ${page.matchedSources.join(", ")}`);
    }
  }

  lines.push(
    "",
    "Required repair steps:",
    `1. For each affected page above, call \`kb_inspect_page_claims\` with \`{ "kbId": "${kb.id}", "page": "<path>" }\` and read the current page content.`,
    "2. Verify how the code changes affect each drifted claim and update the OKF page Markdown so every claim accurately reflects the updated code and line ranges.",
    `3. Submit each updated page via \`kb_propose_page\` with \`{ "kbId": "${kb.id}", "path": "<path>", "markdown": "<updated markdown>", "summary": "<concise summary>", "claimOps": [...] }\` so reviewers can approve and merge the update cleanly.`,
  );

  return lines.join("\n");
}
