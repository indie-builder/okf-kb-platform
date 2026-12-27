import { randomUUID } from "node:crypto";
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
  buildGraphFromStorage,
  createStorageVerificationPageStore,
  deserializeGeneratedProvenance,
  finalizeGeneratedProvenance,
  FsOkfStorage,
  hashConceptBody,
  isExternalEvidenceUri,
  listWikiConceptPaths,
  normalizeVirtualPath,
  OKF_VERSION,
  type ParsedHeadingSection,
  parseFrontmatterFields,
  parseMarkdownSections,
  repairOkfFrontmatter,
  resolveConceptTypeLabel,
  resolveIndexLabels,
  serializeGeneratedProvenance,
  snapshotGeneratedProvenance,
  synchronizeClaimsVerification,
  synchronizeClaimSources,
  synchronizeWikiIndexes,
  validateOkfFrontmatter,
  type ClaimsVerificationEvent,
  type FrontmatterValidation,
  type WikiGraph,
} from "@okf-kb/okf-core";
import type {
  AddWorkspaceMemberInput,
  ApiKey,
  ClaimOperation,
  CompileJob,
  CreateApiKeyInput,
  CreateKnowledgeBaseInput,
  CreateWorkspaceInput,
  DataSource,
  DataSourceType,
  GroundingIssue,
  InspectedClaim,
  KbAskStreamEvent,
  KbCitation,
  KbPlanPageEntry,
  KbReadProvenance,
  KbReadResponse,
  KbSearchMode,
  KbSearchResponse,
  KnowledgeBase,
  OkfActorEvent,
  OkfPage,
  OkfPageSummary,
  OkfSource,
  PageDiff,
  PageRevision,
  RbacRole,
  UpdateKnowledgeBaseInput,
  Workspace,
  WorkspaceMember,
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
import type { SectionIndexer } from "../rag/indexer.js";
import { splitSourceText } from "../rag/splitter.js";
import {
  assertRole,
  assertWorkspaceAccess,
  type AuthContext,
  type AuthService,
} from "./auth.js";
import type {
  ClaimsService,
  InspectedPageClaimsEntry,
} from "./claims-service.js";
import { badRequest, conflict, errorMessage, notFound } from "./errors.js";
import type { StorageManager } from "./storage-manager.js";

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
}

export interface SearchParams {
  workspaceId?: string;
  kbId?: string;
  kbIds?: string[];
  query: string;
  paths?: string[];
  limit?: number;
  mode?: KbSearchMode | "bm25" | "vector";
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

export class KbService {
  readonly db: DatabaseStore;
  readonly config: ServerConfig;
  readonly authService: AuthService;
  readonly storageManager: StorageManager;
  readonly indexer: SectionIndexer;
  readonly claimsService: ClaimsService;
  readonly jobQueue: JobQueue;
  readonly cache: TieredCache;
  private readonly logger: Logger;
  private readonly metrics?: MetricsRegistry;
  private onLocalJobQueued?: () => void;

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

  async getKbVersionTag(kb: KnowledgeBase): Promise<string> {
    const headSha = await this.storageManager.getCachedHeadSha(kb.id);
    return `${headSha}:${kb.updatedAt}`;
  }

  async computeKbEtag(
    auth: AuthContext,
    kbId: string,
    ...qualifiers: readonly string[]
  ): Promise<{ kb: KnowledgeBase; versionTag: string; etag: string }> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "viewer");
    const versionTag = await this.getKbVersionTag(kb);
    const etag = makeStrongEtag(kb.id, versionTag, ...qualifiers);
    return { kb, versionTag, etag };
  }

  setOnLocalJobQueued(handler: () => void): void {
    this.onLocalJobQueued = handler;
  }

  private async recordAudit(
    auth: AuthContext,
    workspaceId: string,
    action: string,
    resourceType: string,
    resourceId: string | null,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    const traceCtx = getRequestContext();
    const entry: AuditLogRecord = {
      id: `aud_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId,
      actorKeyId: auth.apiKeyId ?? null,
      actorRole: auth.role,
      action,
      resourceType,
      resourceId,
      requestId: auth.requestId ?? traceCtx?.requestId ?? null,
      traceId: auth.traceId ?? traceCtx?.traceId ?? null,
      metadata,
      createdAt: new Date().toISOString(),
    };
    await this.db.createAuditLog(entry);
  }

  async listAuditLogs(
    auth: AuthContext,
    wsId: string,
    limit = 50,
  ): Promise<AuditLogRecord[]> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    return this.db.listAuditLogs(wsId, limit);
  }

  async listAuditLogsPaginated(
    auth: AuthContext,
    wsId: string,
    query: ParsedPaginationQuery,
  ): Promise<{ logs: AuditLogRecord[]; pagination: PaginationMeta }> {
    assertWorkspaceAccess(auth, wsId, "admin");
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

  // --- Workspaces & RBAC ---

  async listWorkspaces(auth: AuthContext): Promise<Workspace[]> {
    const all = await this.db.listWorkspaces();
    if (auth.isGlobalDev) return all;
    return all.filter((ws) => ws.id === auth.workspaceId);
  }

  async createWorkspace(
    auth: AuthContext,
    input: CreateWorkspaceInput,
  ): Promise<Workspace> {
    assertRole(auth, "admin");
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
    await this.db.createWorkspace(workspace);
    await this.db.createWorkspaceMember({
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: workspace.id,
      userId: `user_${auth.apiKeyId ?? "owner"}`,
      email: "owner@okf-kb.local",
      name: auth.actorName,
      role: "owner",
      createdAt: now,
      updatedAt: now,
    });
    await this.recordAudit(
      auth,
      workspace.id,
      "workspace.create",
      "workspace",
      workspace.id,
      { slug: workspace.slug, name: workspace.name },
    );
    return workspace;
  }

  async getWorkspaceWithMembers(
    auth: AuthContext,
    wsId: string,
  ): Promise<{ workspace: Workspace; members: WorkspaceMember[] }> {
    assertWorkspaceAccess(auth, wsId, "viewer");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    const members = await this.db.listWorkspaceMembers(wsId);
    return { workspace, members };
  }

  async getWorkspaceOverview(
    auth: AuthContext,
    wsId: string,
  ): Promise<WorkspaceOverview> {
    assertWorkspaceAccess(auth, wsId, "viewer");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);

    const [kbs, members, apiKeys] = await Promise.all([
      this.db.listKnowledgeBases(wsId),
      this.db.listWorkspaceMembers(wsId),
      this.db.listApiKeys(wsId),
    ]);

    const kbItems: WorkspaceKbOverviewItem[] = await Promise.all(
      kbs.map(async (kb) => {
        const [pages, sources, jobs, persistedClaims] = await Promise.all([
          this.getCachedPagesForKb(kb),
          this.db.listDataSources(kb.id),
          this.db.listCompileJobs(kb.id),
          this.db.listKbPageClaims(kb.id),
        ]);

        let claimIssueCount = 0;
        if (persistedClaims.size > 0) {
          const versionTag = await this.getKbVersionTag(kb);
          const sourcesDigest = new Bun.CryptoHasher("sha256")
            .update(
              sources
                .map((s) => `${s.id}:${s.contentHash ?? ""}:${s.updatedAt}`)
                .join("|"),
            )
            .digest("hex")
            .slice(0, 16);
          const claimsDigest = new Bun.CryptoHasher("sha256")
            .update(
              Array.from(persistedClaims.entries())
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([p, c]) => `${p}:${c.pageVersion}:${c.claims.length}`)
                .join("|"),
            )
            .digest("hex")
            .slice(0, 16);
          claimIssueCount = await this.cache.getOrSet(
            `claims-issues-count:${kb.id}:${versionTag}:${sourcesDigest}:${claimsDigest}`,
            async () => {
              const inspected = await this.claimsService.inspectKbClaims(
                kb.id,
                pages.map((p) => p.path),
              );
              return inspected.issues.length;
            },
          );
        }

        const latestJob = jobs[0] ?? null;
        const latestCompleteJob =
          jobs.find((job) => job.status === "complete") ?? null;
        const pageCount = pages.length;

        return {
          ...kb,
          pageCount,
          stats: {
            pageCount,
            sourceCount: sources.length,
            claimIssueCount,
            lastJobStatus: latestJob ? latestJob.status : null,
            lastCompiledAt: latestCompleteJob
              ? (latestCompleteJob.finishedAt ?? latestCompleteJob.updatedAt)
              : null,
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

  async addWorkspaceMember(
    auth: AuthContext,
    wsId: string,
    input: AddWorkspaceMemberInput,
  ): Promise<WorkspaceMember> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    const now = new Date().toISOString();
    const member: WorkspaceMember = {
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      workspaceId: wsId,
      userId:
        input.userId ?? `user_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
      email: input.email,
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
    );
    return created;
  }

  async updateWorkspaceMemberRole(
    auth: AuthContext,
    wsId: string,
    memberId: string,
    role: RbacRole,
  ): Promise<WorkspaceMember> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const updated = await this.db.updateWorkspaceMemberRole(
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
      { role: updated.role },
    );
    return updated;
  }

  async removeWorkspaceMember(
    auth: AuthContext,
    wsId: string,
    memberId: string,
  ): Promise<void> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    const members = await this.db.listWorkspaceMembers(wsId);
    const target = members.find((member) => member.id === memberId);
    if (!target) throw notFound(`Member "${memberId}" not found.`);

    if (target.role === "owner") {
      const ownerCount = members.filter(
        (member) => member.role === "owner",
      ).length;
      if (ownerCount <= 1) {
        throw conflict("Cannot remove the last owner of a workspace.");
      }
    }

    const deleted = await this.db.deleteWorkspaceMember(wsId, memberId);
    if (!deleted) throw notFound(`Member "${memberId}" not found.`);

    await this.recordAudit(
      auth,
      wsId,
      "member.remove",
      "workspace_member",
      target.id,
      { email: target.email, role: target.role },
    );
  }

  async listApiKeys(auth: AuthContext, wsId: string): Promise<ApiKey[]> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    return this.db.listApiKeys(wsId);
  }

  async createApiKey(
    auth: AuthContext,
    wsId: string,
    input: CreateApiKeyInput,
  ): Promise<{ apiKey: ApiKey; secretKey: string }> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const workspace = await this.db.getWorkspace(wsId);
    if (!workspace) throw notFound(`Workspace "${wsId}" not found.`);
    const created = await this.authService.createWorkspaceApiKey(wsId, input);
    await this.recordAudit(
      auth,
      wsId,
      "api_key.create",
      "api_key",
      created.apiKey.id,
      { name: created.apiKey.name, role: created.apiKey.role },
    );
    return created;
  }

  async revokeApiKey(
    auth: AuthContext,
    wsId: string,
    keyId: string,
  ): Promise<void> {
    assertWorkspaceAccess(auth, wsId, "admin");
    const revoked = await this.db.revokeApiKey(
      wsId,
      keyId,
      new Date().toISOString(),
    );
    if (!revoked) throw notFound(`API key "${keyId}" not found.`);
    await this.recordAudit(auth, wsId, "api_key.revoke", "api_key", keyId);
  }

  // --- Knowledge Bases ---

  async listKnowledgeBases(
    auth: AuthContext,
    wsId?: string,
  ): Promise<KnowledgeBase[]> {
    if (wsId) {
      assertWorkspaceAccess(auth, wsId, "viewer");
      return this.db.listKnowledgeBases(wsId);
    }
    if (auth.isGlobalDev) {
      return this.db.listKnowledgeBases();
    }
    return this.db.listKnowledgeBases(auth.workspaceId);
  }

  async createKnowledgeBase(
    auth: AuthContext,
    wsId: string,
    input: CreateKnowledgeBaseInput,
  ): Promise<KnowledgeBase> {
    assertWorkspaceAccess(auth, wsId, "editor");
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
      createdAt: now,
      updatedAt: now,
    };

    await this.storageManager.initializeKbStorage(id);
    await this.db.createKnowledgeBase(kb);
    await this.recordAudit(auth, wsId, "kb.create", "knowledge_base", kb.id, {
      slug: kb.slug,
      name: kb.name,
      mode: kb.mode,
    });
    return kb;
  }

  async requireKnowledgeBase(
    auth: AuthContext,
    kbId: string,
    minRole: RbacRole,
  ): Promise<KnowledgeBase> {
    const kb = await this.db.getKnowledgeBase(kbId);
    if (!kb) throw notFound(`Knowledge base "${kbId}" not found.`);
    assertWorkspaceAccess(auth, kb.workspaceId, minRole);
    return kb;
  }

  async updateKnowledgeBase(
    auth: AuthContext,
    kbId: string,
    input: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBase> {
    const existing = await this.requireKnowledgeBase(auth, kbId, "editor");
    const updated = await this.db.updateKnowledgeBase(kbId, {
      ...input,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) throw notFound(`Knowledge base "${kbId}" not found.`);
    await this.recordAudit(
      auth,
      existing.workspaceId,
      "kb.update",
      "knowledge_base",
      kbId,
      { fields: Object.keys(input) },
    );
    return updated;
  }

  async deleteKnowledgeBase(auth: AuthContext, kbId: string): Promise<void> {
    const existing = await this.requireKnowledgeBase(auth, kbId, "admin");
    await this.db.deleteKbSections(kbId);
    await this.db.deleteKnowledgeBase(kbId);
    await this.storageManager.removeKbStorage(kbId);
    await this.recordAudit(
      auth,
      existing.workspaceId,
      "kb.delete",
      "knowledge_base",
      kbId,
      { name: existing.name },
    );
  }

  // --- OKF Pages, History, Diff, Rollback, Graph, Export, Claims ---

  async listPages(auth: AuthContext, kbId: string): Promise<OkfPageSummary[]> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "viewer");
    return this.getCachedPagesForKb(kb);
  }

  private async getCachedPagesForKb(
    kb: KnowledgeBase,
  ): Promise<OkfPageSummary[]> {
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `pages:${kb.id}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const storage = this.storageManager.getKbStorage(kb.id);
      const paths = await listWikiConceptPaths(storage, "/");
      return Promise.all(
        paths.map(async (virtualPath) => {
          const markdown = await storage.read(virtualPath);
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
    auth: AuthContext,
    kbId: string,
    rawPath: string,
  ): Promise<{
    page: OkfPage;
    claims: InspectedClaim[];
    validation: FrontmatterValidation;
  }> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "viewer");
    const relative = normalizePagePath(rawPath);
    const { page, validation } = await this.getCachedPageRecord(kb, relative);
    const { claims } = await this.claimsService.inspectPageClaims(
      kbId,
      relative,
    );
    return { page, claims, validation };
  }

  async upsertPageContent(
    auth: AuthContext,
    kbId: string,
    input: {
      path: string;
      markdown: string;
      commitMessage?: string;
      authorName?: string;
      authorEmail?: string;
    },
  ): Promise<{
    page: OkfPage;
    validation: FrontmatterValidation;
    repaired: boolean;
  }> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
    const relative = normalizePagePath(input.path);
    const conceptType = resolveConceptTypeLabel(kb.language);
    const repairResult = repairOkfFrontmatter(
      input.markdown,
      relative,
      conceptType,
    );
    const finalMarkdown = repairResult.content;
    const validation = validateOkfFrontmatter(finalMarkdown);

    const storage = await this.storageManager.initializeKbStorage(kbId);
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
    await this.refreshKbPageCount(kbId);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.upsert",
      "okf_page",
      `${kbId}:${relative}`,
      { kbId, path: relative, repaired: repairResult.changed },
    );

    return {
      page: buildOkfPage(relative, storedMarkdown),
      validation,
      repaired: repairResult.changed,
    };
  }

  async deletePageContent(
    auth: AuthContext,
    kbId: string,
    rawPath: string,
  ): Promise<void> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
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
    await this.refreshKbPageCount(kbId);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.delete",
      "okf_page",
      `${kbId}:${relative}`,
      { kbId, path: relative },
    );
  }

  async getPageHistory(
    auth: AuthContext,
    kbId: string,
    rawPath?: string,
    limit = 50,
  ): Promise<PageRevision[]> {
    await this.requireKnowledgeBase(auth, kbId, "viewer");
    const storage = this.storageManager.getKbStorage(kbId);
    const relative = rawPath ? normalizePagePath(rawPath) : undefined;
    return storage.log(relative, limit);
  }

  async getPageDiff(
    auth: AuthContext,
    kbId: string,
    rawPath: string,
    fromSha: string,
    toSha = "HEAD",
  ): Promise<PageDiff> {
    await this.requireKnowledgeBase(auth, kbId, "viewer");
    const relative = normalizePagePath(rawPath);
    const storage = this.storageManager.getKbStorage(kbId);
    try {
      return await storage.diff(relative, fromSha, toSha);
    } catch (error) {
      throw badRequest(errorMessage(error));
    }
  }

  async rollbackPage(
    auth: AuthContext,
    kbId: string,
    input: {
      path: string;
      revisionSha: string;
      message?: string;
      authorName?: string;
      authorEmail?: string;
    },
  ): Promise<OkfPage> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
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
    const markdown = await storage.read(relative);
    await this.indexer.indexPage(kb, relative, markdown);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "page.rollback",
      "okf_page",
      `${kbId}:${relative}`,
      { kbId, path: relative, revisionSha: input.revisionSha },
    );
    return buildOkfPage(relative, markdown);
  }

  async getGraph(auth: AuthContext, kbId: string): Promise<WikiGraph> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "viewer");
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `graph:${kbId}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const storage = this.storageManager.getKbStorage(kbId);
      return buildGraphFromStorage(storage, {
        rootName: kb.name,
        rootPath: "/",
      });
    });
  }

  async exportOkfBundle(
    auth: AuthContext,
    kbId: string,
  ): Promise<{
    okfVersion: string;
    kbId: string;
    files: Array<{ path: string; content: string }>;
  }> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "viewer");
    const versionTag = await this.getKbVersionTag(kb);
    const cacheKey = `export:${kbId}:${versionTag}`;
    return this.cache.getOrSet(cacheKey, async () => {
      const storage = await this.storageManager.initializeKbStorage(kbId);
      const files: Array<{ path: string; content: string }> = [];

      const walk = async (dirPath: string): Promise<void> => {
        const entries = await storage.list(dirPath);
        for (const entry of entries) {
          const name = path.posix.basename(entry.path);
          if (!name || name.startsWith(".")) continue;
          if (entry.isDir) {
            await walk(entry.path);
          } else if (name.toLowerCase().endsWith(".md")) {
            const content = await storage.read(entry.path);
            files.push({
              path: entry.path.replace(/^\/+/u, ""),
              content,
            });
          }
        }
      };

      await walk("/");
      files.sort((a, b) => a.path.localeCompare(b.path));

      return {
        okfVersion: OKF_VERSION,
        kbId,
        files,
      };
    });
  }

  async getClaims(
    auth: AuthContext,
    kbId: string,
  ): Promise<{
    pages: InspectedPageClaimsEntry[];
    issues: GroundingIssue[];
  }> {
    await this.requireKnowledgeBase(auth, kbId, "viewer");
    return this.claimsService.inspectKbClaims(kbId);
  }

  // --- Data Sources ---

  async listSources(auth: AuthContext, kbId: string): Promise<DataSource[]> {
    await this.requireKnowledgeBase(auth, kbId, "viewer");
    return this.db.listDataSources(kbId);
  }

  async listSourceChunks(
    auth: AuthContext,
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
    await this.requireKnowledgeBase(auth, kbId, "viewer");
    const source = await this.db.getDataSource(kbId, sourceId);
    if (!source) throw notFound(`Data source "${sourceId}" not found.`);
    const rawChunks = await this.db.listSourceChunks(kbId, sourceId);
    const chunks = rawChunks.map((chunk) => {
      const { embedding: _omitted, ...metadata } = chunk.metadata;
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

  async ingestSource(
    auth: AuthContext,
    kbId: string,
    input: IngestSourceParams,
  ): Promise<DataSource> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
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
    await this.db.replaceSourceChunks(
      kbId,
      sourceId,
      splitChunks.map((chunk) => ({
        id: `${sourceId}_chunk_${chunk.chunkIndex}`,
        sourceId,
        kbId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        metadata: chunk.metadata,
      })),
    );

    await this.recordAudit(
      auth,
      kb.workspaceId,
      "source.create",
      "data_source",
      source.id,
      { kbId, type: source.type, name: source.name },
    );

    return source;
  }

  async syncSource(
    auth: AuthContext,
    kbId: string,
    sourceId: string,
  ): Promise<{ source: DataSource; driftIssues: GroundingIssue[] }> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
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
        await this.db.replaceSourceChunks(
          kbId,
          sourceId,
          splitChunks.map((chunk) => ({
            id: `${sourceId}_chunk_${chunk.chunkIndex}`,
            sourceId,
            kbId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            metadata: chunk.metadata,
          })),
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
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "source.sync",
      "data_source",
      sourceId,
      { kbId, driftIssueCount: issues.length },
    );
    return { source: updatedSource, driftIssues: issues };
  }

  async deleteSource(
    auth: AuthContext,
    kbId: string,
    sourceId: string,
  ): Promise<void> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
    const deleted = await this.db.deleteDataSource(kbId, sourceId);
    if (!deleted) throw notFound(`Data source "${sourceId}" not found.`);
    await this.storageManager.deleteSourceDocument(kbId, sourceId);
    await this.recordAudit(
      auth,
      kb.workspaceId,
      "source.delete",
      "data_source",
      sourceId,
      { kbId },
    );
  }

  // --- Compile Jobs ---

  async triggerCompile(
    auth: AuthContext,
    kbId: string,
    params: TriggerCompileParams = {},
  ): Promise<CompileJob> {
    const kb = await this.requireKnowledgeBase(auth, kbId, "editor");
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

  async listCompileJobs(
    auth: AuthContext,
    kbId: string,
  ): Promise<CompileJob[]> {
    await this.requireKnowledgeBase(auth, kbId, "viewer");
    return this.db.listCompileJobs(kbId);
  }

  async getCompileJob(auth: AuthContext, jobId: string): Promise<CompileJob> {
    const job = await this.db.getCompileJob(jobId);
    if (!job) throw notFound(`Compile job "${jobId}" not found.`);
    assertWorkspaceAccess(auth, job.workspaceId, "viewer");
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
      const initialProvenance = await snapshotGeneratedProvenance(
        fsBackend,
        "/",
      );
      const sources = await this.db.listDataSources(kb.id);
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

      let plannedPaths: string[] = [];
      const completedPaths = new Set<string>();
      const producerActor = "okf-kb/compiler";

      const ports: WikiCompilerPorts = {
        listSources: async () => descriptors,
        readSource: async (sourceId, range) => {
          const reader = contentReaders.get(sourceId);
          if (!reader) {
            throw new Error(`Source not found: ${sourceId}`);
          }
          const fullText = await reader();
          return sliceSourceText(fullText, range);
        },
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
          const repaired = repairOkfFrontmatter(
            markdown,
            clean,
            resolveConceptTypeLabel(language),
          ).content;
          await fsBackend.write(clean, repaired);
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
        maxPages: params.maxPages,
        instructions: params.instructions,
        anthropicApiKey: this.config.anthropicApiKey,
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
        commitMessage: `Compile OKF wiki (${result.completedCount} pages, ${result.mode})`,
      });

      await persistJob({
        status: "complete",
        progress: 100,
        totalPages: result.plan.pages.length,
        completedPages: result.completedCount,
        currentStep: "complete",
        message: `Compiled ${result.completedCount} page(s) and indexed ${finalized.sectionCount} H2 section(s)`,
        finishedAt: new Date().toISOString(),
      });
      this.metrics?.recordJobOutcome(
        "complete",
        Math.round((performance.now() - jobStart) * 100) / 100,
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
        } catch {
          // Skip unresolvable evidence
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
    },
  ): Promise<{
    revisionSha: string | null;
    pageCount: number;
    sectionCount: number;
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

    return {
      revisionSha,
      pageCount,
      sectionCount,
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

  // --- Retrieval & Claude Agent SDK Q&A ---

  async search(
    auth: AuthContext,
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
    auth: AuthContext,
    params: SearchParams,
  ): Promise<KbSearchResponse> {
    const requestedKbIds = Array.from(
      new Set([...(params.kbId ? [params.kbId] : []), ...(params.kbIds ?? [])]),
    );

    const scopeWorkspaceId = auth.isGlobalDev
      ? params.workspaceId
      : auth.workspaceId;

    if (params.workspaceId && !auth.isGlobalDev) {
      assertWorkspaceAccess(auth, params.workspaceId, "viewer");
    }

    const accessibleKbs = await this.db.listKnowledgeBases(scopeWorkspaceId);
    const accessibleById = new Map(accessibleKbs.map((kb) => [kb.id, kb]));

    let kbIds: string[] | undefined;
    if (requestedKbIds.length > 0) {
      for (const id of requestedKbIds) {
        const kb = await this.requireKnowledgeBase(auth, id, "viewer");
        accessibleById.set(kb.id, kb);
      }
      kbIds = requestedKbIds;
    }

    const kbNameById = new Map(
      [...accessibleById.values()].map((kb) => [kb.id, kb.name]),
    );
    const scopedKbs = kbIds
      ? kbIds
          .map((id) => accessibleById.get(id))
          .filter((kb): kb is KnowledgeBase => kb !== undefined)
      : [...accessibleById.values()];
    const versionParts = await Promise.all(
      scopedKbs
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(async (kb) => `${kb.id}:${await this.getKbVersionTag(kb)}`),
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
        }),
      )
      .digest("hex")
      .slice(0, 24);
    const scopeKey = kbIds
      ? `kbs:${[...kbIds].sort().join(",")}`
      : `ws:${scopeWorkspaceId ?? "all"}`;
    const cacheKey = `search:${scopeKey}:${headShasHash}:${queryHash}`;

    return this.cache.getOrSet(cacheKey, () =>
      this.indexer.search({
        workspaceId: kbIds ? undefined : scopeWorkspaceId,
        kbIds,
        query: params.query,
        paths: params.paths,
        limit: params.limit,
        mode,
        kbNameById,
      }),
    );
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
    auth: AuthContext,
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
    auth: AuthContext,
    input: {
      kbId: string;
      page: string;
      sections: string[];
      includeProvenance?: boolean;
    },
  ): Promise<KbReadResponse> {
    const kb = await this.requireKnowledgeBase(auth, input.kbId, "viewer");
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

  buildQaSearchPort(
    auth: AuthContext,
    scope: { workspaceId?: string; kbId?: string; kbIds?: string[] },
  ): KbSearchPort {
    return {
      search: async (input) => {
        const res = await this.search(auth, {
          workspaceId: scope.workspaceId,
          kbId: input.kbId ?? scope.kbId,
          kbIds: input.kbIds ?? scope.kbIds,
          query: input.query,
          paths: input.paths,
          limit: input.limit,
          mode: "hybrid",
        });
        return res.results.map((hit) => ({
          kbId: hit.kbId,
          kbName: hit.kbName,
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
        await this.requireKnowledgeBase(auth, input.kbId, "viewer");
        const relative = normalizePagePath(input.pagePath);
        const storage = this.storageManager.getKbStorage(input.kbId);
        if (!(await storage.exists(relative))) {
          throw notFound(`Page "${relative}" not found in KB "${input.kbId}".`);
        }
        const markdown = await storage.read(relative);
        const page = buildOkfPage(relative, markdown);
        const parsed = parseMarkdownSections(markdown);
        const availableAnchors = parsed.map((s) => s.anchor);

        if (input.sections && input.sections.length > 0) {
          const wanted = new Set(
            input.sections.map((s) => s.replace(/^#/u, "").toLowerCase()),
          );
          const selected = parsed.filter((s) =>
            wanted.has(s.anchor.toLowerCase()),
          );
          return {
            kbId: input.kbId,
            pagePath: relative,
            title: page.title,
            type: page.type,
            description: page.description,
            tags: page.tags,
            content:
              selected.length > 0
                ? selected.map((s) => s.raw).join("\n\n")
                : markdown,
            sections: selected.map((s) => ({
              anchor: s.anchor,
              heading: s.heading,
              content: s.raw,
            })),
            sources: page.sources.map((s) => s.resource),
            verified: page.verified.map((v) => v.by),
            availableAnchors,
          };
        }

        return {
          kbId: input.kbId,
          pagePath: relative,
          title: page.title,
          type: page.type,
          description: page.description,
          tags: page.tags,
          content: markdown,
          sections: parsed.map((s) => ({
            anchor: s.anchor,
            heading: s.heading,
            content: s.raw,
          })),
          sources: page.sources.map((s) => s.resource),
          verified: page.verified.map((v) => v.by),
          availableAnchors,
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
    auth: AuthContext,
    params: AskParams,
  ): AsyncGenerator<KbAskStreamEvent, void, void> {
    if (params.kbId) {
      await this.requireKnowledgeBase(auth, params.kbId, "viewer");
    }
    if (params.kbIds) {
      for (const id of params.kbIds) {
        await this.requireKnowledgeBase(auth, id, "viewer");
      }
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
        yield mapAgentStreamEvent(event);
      }
    } catch (error) {
      yield { type: "error", message: errorMessage(error) };
    }
  }

  async runAsk(
    auth: AuthContext,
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
    if (params.kbId) {
      await this.requireKnowledgeBase(auth, params.kbId, "viewer");
    }
    if (params.kbIds) {
      for (const id of params.kbIds) {
        await this.requireKnowledgeBase(auth, id, "viewer");
      }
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

  // --- Collaborative MCP Authoring Lifecycle (kb_begin .. kb_finish) ---

  async mcpBeginRun(
    auth: AuthContext,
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
    const kb = await this.requireKnowledgeBase(auth, input.kbId, "editor");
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
    auth: AuthContext,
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
    auth: AuthContext,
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
    auth: AuthContext,
    input: { kbId: string; page: string; sessionId?: string },
  ): Promise<{
    kbId: string;
    page: string;
    claims: InspectedClaim[];
    issues: GroundingIssue[];
  }> {
    await this.requireKnowledgeBase(auth, input.kbId, "viewer");
    const normalized = normalizePagePath(input.page);
    const { claims, issues } = await this.claimsService.inspectPageClaims(
      input.kbId,
      normalized,
    );
    return { kbId: input.kbId, page: normalized, claims, issues };
  }

  async mcpSubmitPage(
    auth: AuthContext,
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
    auth: AuthContext,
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
    const kb = await this.requireKnowledgeBase(auth, run.kbId, "editor");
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
    auth: AuthContext,
    sessionId: string,
  ): Promise<KbRunRecord> {
    const run = await this.db.getKbRun(sessionId);
    if (!run) throw notFound(`Run session "${sessionId}" not found.`);
    assertWorkspaceAccess(auth, run.workspaceId, "editor");
    if (run.status !== "active") {
      throw badRequest(`Run session "${sessionId}" is already ${run.status}.`);
    }
    return run;
  }

  private async refreshKbPageCount(kbId: string): Promise<number> {
    const storage = this.storageManager.getKbStorage(kbId);
    const count = (await listWikiConceptPaths(storage, "/")).length;
    await this.db.updateKnowledgeBase(kbId, {
      pageCount: count,
      updatedAt: new Date().toISOString(),
    });
    return count;
  }
}

export function normalizePagePath(rawPath: string): string {
  const normalized = normalizeVirtualPath(rawPath).replace(/^\/+/u, "");
  if (!normalized || !normalized.toLowerCase().endsWith(".md")) {
    throw badRequest(`OKF page path must be a .md file path: ${rawPath}`);
  }
  return normalized;
}

function normalizeSearchMode(mode: SearchParams["mode"]): KbSearchMode {
  if (mode === "bm25" || mode === "lexical") return "lexical";
  if (mode === "vector" || mode === "semantic") return "semantic";
  return "hybrid";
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
  };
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
    kbId: citation.kbId,
    page: citation.pagePath,
    ...(citation.sectionAnchor ? { section: citation.sectionAnchor } : {}),
    ref: citation.sectionAnchor
      ? `${citation.pagePath}#${citation.sectionAnchor}`
      : citation.pagePath,
    title: citation.title,
    ...(citation.excerpt ? { excerpt: citation.excerpt } : {}),
  };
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
