import type {
  ApiKey,
  CompileJob,
  DataSource,
  KbPlanPageEntry,
  KbSearchMode,
  KnowledgeBase,
  PageClaims,
  RbacRole,
  SyncConnectionStatus,
  SyncMode,
  SyncRunLog,
  SyncRunStatus,
  Workspace,
  WorkspaceMember,
} from "@okf-kb/shared";
import type { PersistedGeneratedProvenanceSnapshot } from "@okf-kb/okf-core";
import type { MigrationResult } from "./migrator.js";

export interface AuditLogRecord {
  id: string;
  workspaceId: string;
  actorKeyId: string | null;
  actorRole: RbacRole;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  traceId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface DbPingResult {
  ok: boolean;
  latencyMs: number;
  detail?: string;
}

export interface StoredApiKeyRecord {
  apiKey: ApiKey;
  keyHash: string;
  isGlobalDevKey: boolean;
}

export interface SourceChunkRecord {
  id: string;
  sourceId: string;
  kbId: string;
  chunkIndex: number;
  content: string;
  metadata: Record<string, unknown>;
}

export interface SectionIndexEntry {
  kbId: string;
  workspaceId: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  identifiers: string;
  prose: string;
  sourcePaths: string[];
  excerpt: string;
  contentHash?: string;
}

export interface SectionSearchQuery {
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  terms: string[];
  paths?: string[];
  limit: number;
  mode: KbSearchMode;
}

export interface IndexedSectionHit {
  kbId: string;
  workspaceId: string;
  page: string;
  section: string;
  ref: string;
  title: string;
  heading: string;
  description: string;
  excerpt: string;
  prose: string;
  sourcePaths: string[];
  score: number;
}

export interface SourceChunkSearchQuery {
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  terms: string[];
  limit: number;
  mode: KbSearchMode;
}

export interface IndexedSourceChunkHit {
  chunkId: string;
  kbId: string;
  workspaceId: string;
  sourceId: string;
  sourceName: string;
  sourceUri?: string;
  chunkIndex: number;
  content: string;
  score: number;
}

export interface SqlPaginationOptions {
  limit: number;
  offset: number;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  q?: string;
}

export interface WorkspaceKbAggregate {
  kbId: string;
  sourceCount: number;
  sourcesDigest: string;
  claimsPageCount: number;
  claimsDigest: string;
  lastJobStatus: string | null;
  lastCompiledAt: string | null;
}

export interface KbRunPlan {
  pages: KbPlanPageEntry[];
  removePages?: string[];
}

export interface KbRunRecord {
  id: string;
  kbId: string;
  workspaceId: string;
  mode: "full" | "incremental";
  language: string;
  status: "active" | "finished" | "aborted";
  initialProvenance: PersistedGeneratedProvenanceSnapshot;
  plan: KbRunPlan | null;
  completedPages: string[];
  summary?: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
}

export interface StoredSyncConnection {
  id: string;
  workspaceId: string;
  kbId: string;
  name: string;
  type: string;
  status: SyncConnectionStatus;
  syncMode: SyncMode;
  syncSchedule: string | null;
  autoCompile: boolean;
  syncDeletions: boolean;
  encryptedConfig: string;
  lastSyncAt: string | null;
  lastSyncStatus: SyncRunStatus | null;
  lastSyncCursor: Record<string, unknown> | null;
  lastSyncSummary: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseStore {
  init(): Promise<MigrationResult>;
  close(): Promise<void>;
  ping(): Promise<DbPingResult>;

  listWorkspaces(): Promise<Workspace[]>;
  getWorkspace(id: string): Promise<Workspace | null>;
  getWorkspaceBySlug(slug: string): Promise<Workspace | null>;
  createWorkspace(workspace: Workspace): Promise<Workspace>;
  updateWorkspace(
    id: string,
    patch: Partial<Pick<Workspace, "name" | "description" | "updatedAt">>,
  ): Promise<Workspace | null>;

  listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMember[]>;
  getWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<WorkspaceMember | null>;
  createWorkspaceMember(member: WorkspaceMember): Promise<WorkspaceMember>;
  updateWorkspaceMemberRole(
    workspaceId: string,
    memberId: string,
    role: RbacRole,
    updatedAt: string,
  ): Promise<WorkspaceMember | null>;
  deleteWorkspaceMember(
    workspaceId: string,
    memberId: string,
  ): Promise<boolean>;

  listApiKeys(workspaceId: string): Promise<ApiKey[]>;
  getApiKeyByHash(keyHash: string): Promise<StoredApiKeyRecord | null>;
  createApiKey(record: StoredApiKeyRecord): Promise<ApiKey>;
  touchApiKeyLastUsed(id: string, timestamp: string): Promise<void>;
  revokeApiKey(
    workspaceId: string,
    keyId: string,
    revokedAt: string,
  ): Promise<boolean>;

  listKnowledgeBases(workspaceId?: string): Promise<KnowledgeBase[]>;
  getKnowledgeBase(kbId: string): Promise<KnowledgeBase | null>;
  createKnowledgeBase(kb: KnowledgeBase): Promise<KnowledgeBase>;
  updateKnowledgeBase(
    kbId: string,
    patch: Partial<
      Pick<
        KnowledgeBase,
        "name" | "description" | "mode" | "language" | "pageCount" | "updatedAt"
      >
    >,
  ): Promise<KnowledgeBase | null>;
  deleteKnowledgeBase(kbId: string): Promise<boolean>;

  listDataSources(kbId: string): Promise<DataSource[]>;
  listDataSourcesPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: DataSource[]; total: number }>;
  getKbSourcesDigest(kbId: string): Promise<string>;
  getDataSource(kbId: string, sourceId: string): Promise<DataSource | null>;
  findDataSourceByContentHash(
    kbId: string,
    contentHash: string,
  ): Promise<DataSource | null>;
  findDataSourceByExternalUri(
    kbId: string,
    externalUri: string,
  ): Promise<DataSource | null>;
  listDataSourcesByExternalConnection(
    kbId: string,
    connectionId: string,
  ): Promise<DataSource[]>;
  upsertDataSource(source: DataSource): Promise<DataSource>;
  deleteDataSource(kbId: string, sourceId: string): Promise<boolean>;
  replaceSourceChunks(
    kbId: string,
    sourceId: string,
    chunks: readonly SourceChunkRecord[],
  ): Promise<void>;
  listSourceChunks(
    kbId: string,
    sourceId: string,
  ): Promise<SourceChunkRecord[]>;
  listSourceChunksPaginated(
    kbId: string,
    sourceId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: SourceChunkRecord[]; total: number }>;

  listCompileJobs(kbId: string): Promise<CompileJob[]>;
  listCompileJobsPaginated(
    kbId: string,
    options: SqlPaginationOptions,
  ): Promise<{ items: CompileJob[]; total: number }>;
  getWorkspaceKbAggregates(
    workspaceId: string,
  ): Promise<Map<string, WorkspaceKbAggregate>>;
  getCompileJob(jobId: string): Promise<CompileJob | null>;
  upsertCompileJob(job: CompileJob): Promise<CompileJob>;
  saveCompileJobOptions(
    jobId: string,
    options: Record<string, unknown>,
  ): Promise<void>;
  getCompileJobOptions(jobId: string): Promise<Record<string, unknown>>;
  claimNextPendingCompileJob(): Promise<CompileJob | null>;

  createAuditLog(entry: AuditLogRecord): Promise<void>;
  listAuditLogs(
    workspaceId: string,
    limit: number,
    offset?: number,
    sortOrder?: "asc" | "desc",
  ): Promise<AuditLogRecord[]>;
  countAuditLogs(workspaceId: string): Promise<number>;

  createKbRun(run: KbRunRecord): Promise<KbRunRecord>;
  getKbRun(sessionId: string): Promise<KbRunRecord | null>;
  updateKbRun(run: KbRunRecord): Promise<KbRunRecord>;

  getPageClaims(kbId: string, page: string): Promise<PageClaims | null>;
  getPageClaimsUpdatedAt(kbId: string, page: string): Promise<string | null>;
  listKbPageClaims(kbId: string): Promise<Map<string, PageClaims>>;
  upsertPageClaims(
    kbId: string,
    page: string,
    claims: PageClaims,
  ): Promise<void>;
  deletePageClaims(kbId: string, page: string): Promise<void>;

  replacePageSections(
    kbId: string,
    page: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void>;
  replaceKbSections(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void>;
  replaceKbSectionsBatch(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void>;
  deletePageSections(kbId: string, page: string): Promise<void>;
  deleteKbSections(kbId: string): Promise<void>;
  searchSections(query: SectionSearchQuery): Promise<IndexedSectionHit[]>;
  searchSourceChunks(
    query: SourceChunkSearchQuery,
  ): Promise<IndexedSourceChunkHit[]>;

  listExternalSyncConnections(kbId?: string): Promise<StoredSyncConnection[]>;
  listScheduledSyncConnections(): Promise<StoredSyncConnection[]>;
  getExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<StoredSyncConnection | null>;
  getExternalSyncConnectionById(
    connectionId: string,
  ): Promise<StoredSyncConnection | null>;
  upsertExternalSyncConnection(
    record: StoredSyncConnection,
  ): Promise<StoredSyncConnection>;
  deleteExternalSyncConnection(
    kbId: string,
    connectionId: string,
  ): Promise<boolean>;

  createSyncRunLog(log: SyncRunLog): Promise<SyncRunLog>;
  updateSyncRunLog(log: SyncRunLog): Promise<SyncRunLog>;
  listSyncRunLogs(
    connectionId: string,
    limit: number,
    offset?: number,
  ): Promise<SyncRunLog[]>;
  countSyncRunLogs(connectionId: string): Promise<number>;
}
