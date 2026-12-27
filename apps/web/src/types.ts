export type {
  AddWorkspaceMemberInput,
  ApiKey,
  BrowseSyncResourcesInput,
  BrowseSyncResourcesResponse,
  Claim,
  ClaimEvidence,
  ClaimOperation,
  CompileJob,
  CompileJobStatus,
  ConnectorConfigField,
  ConnectorPluginCategory,
  ConnectorPluginManifest,
  CreateApiKeyInput,
  CreateKnowledgeBaseInput,
  CreateSyncConnectionInput,
  CreateWorkspaceInput,
  DataSource,
  DataSourceStatus,
  DataSourceType,
  ExternalResourceItem,
  ExternalSyncConfigInput,
  ExternalSyncConnection,
  GroundingIssue,
  InspectedClaim,
  KbAskMessage,
  KbAskStreamEvent,
  KbCitation,
  KbReadProvenance,
  KbReadResponse,
  KbSearchMode,
  KbSearchResponse,
  KbSearchResult,
  KnowledgeBase,
  KnowledgeBaseMode,
  OkfActorEvent,
  OkfPage,
  OkfPageSummary,
  OkfSource,
  PageClaims,
  PageDiff,
  PageRevision,
  RbacRole,
  SyncConnectionListResponse,
  SyncConnectionStatus,
  SyncMode,
  SyncRunLog,
  SyncRunLogListResponse,
  SyncRunStatus,
  TestSyncConnectionInput,
  TestSyncConnectionResponse,
  TriggerSyncRunInput,
  UpdateKnowledgeBaseInput,
  UpdateSyncConnectionInput,
  Workspace,
  WorkspaceMember,
} from "@okf-kb/shared";

export interface TriggerSyncRunResponse {
  syncRun: import("@okf-kb/shared").SyncRunLog;
  compileJob?: import("@okf-kb/shared").CompileJob | null;
}

export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  body: string;
  size: number;
  links: string[];
  backlinks: string[];
}

export interface WikiEdge {
  source: string;
  target: string;
}

export interface WikiGraph {
  root: string;
  generatedAt: string;
  types: string[];
  nodes: WikiNode[];
  edges: WikiEdge[];
}

export interface FrontmatterIssue {
  code: string;
  line?: number;
  message: string;
}

export interface OkfValidationResult {
  valid?: boolean;
  issues?: FrontmatterIssue[];
  errors?: string[];
  warnings?: string[];
}

export interface PageContentResponse {
  page: import("@okf-kb/shared").OkfPage;
  claims?:
    | import("@okf-kb/shared").PageClaims
    | import("@okf-kb/shared").InspectedClaim[];
  validation?: OkfValidationResult;
}

export interface UpsertPageResponse {
  page: import("@okf-kb/shared").OkfPage;
  validation?: OkfValidationResult;
  repaired?: boolean;
}

export interface VerifyPageResponse {
  page: import("@okf-kb/shared").OkfPage;
  verified?: import("@okf-kb/shared").OkfActorEvent;
}

export interface ReconcilePageClaimsResponse {
  page?: import("@okf-kb/shared").OkfPage;
  claims?:
    | import("@okf-kb/shared").PageClaims
    | import("@okf-kb/shared").InspectedClaim[];
  issues?: import("@okf-kb/shared").GroundingIssue[];
}

export interface TriggerCompileOptions {
  mode: "full" | "incremental";
  language?: string;
  compilerMode?: "auto" | "claude-agent-sdk" | "fallback";
  instructions?: string;
  maxPages?: number;
  force?: boolean;
  sourceIds?: string[];
}

export interface KbClaimsPageEntry {
  page: string;
  pageVersion?: string;
  schemaVersion?: number;
  claims?: Array<{
    id: string;
    statement: string;
    evidence: Array<string | import("@okf-kb/shared").ClaimEvidence>;
  }>;
  verification?: import("@okf-kb/shared").OkfActorEvent;
  issues?: import("@okf-kb/shared").GroundingIssue[];
}

export interface SourceChunkLoc {
  lines?: { from: number; to: number };
  pageNumber?: number;
  heading?: string;
}

export interface SourceChunkItem {
  id: string;
  sourceId: string;
  kbId: string;
  chunkIndex: number;
  content: string;
  metadata?: {
    sourceId?: string;
    sourceName?: string;
    loc?: SourceChunkLoc;
    charCount?: number;
    heading?: string;
    pageNumber?: number;
    [key: string]: unknown;
  };
}

export interface SourceChunkListResponse {
  source: import("@okf-kb/shared").DataSource;
  chunks: SourceChunkItem[];
  pagination: PaginationMeta;
}

export interface KbClaimsResponse {
  pages:
    Record<string, import("@okf-kb/shared").PageClaims> | KbClaimsPageEntry[];
  issues: import("@okf-kb/shared").GroundingIssue[];
}

export interface OkfExportResponse {
  okfVersion: string;
  kbId: string;
  files: Array<{ path: string; content: string }>;
}

export interface HealthResponse {
  status: string;
  runtime?: string;
  storageMode?: string;
  version?: string;
}

export interface HealthCheckStatus {
  ok: boolean;
  configured?: boolean;
  latencyMs?: number;
  url?: string;
  backend?: string;
  bucket?: string;
  detail?: string;
}

export interface HealthReadyResponse {
  status: "ok" | "degraded";
  runtime?: string;
  role?: "all" | "api" | "worker";
  storageMode?: "sqlite" | "postgres";
  version?: string;
  checks?: {
    database?: HealthCheckStatus;
    redis?: HealthCheckStatus;
    docreader?: HealthCheckStatus;
    objectStore?: HealthCheckStatus;
  };
}

export interface KbStats {
  pageCount: number;
  sourceCount: number;
  claimIssueCount: number;
  lastJobStatus: string | null;
  lastCompiledAt: string | null;
}

export type KbWithStats = import("@okf-kb/shared").KnowledgeBase & {
  stats: KbStats;
};

export interface WorkspaceOverviewSummary {
  kbCount: number;
  totalSources: number;
  totalPages: number;
  totalClaimIssues: number;
  memberCount: number;
  apiKeyCount: number;
}

export interface WorkspaceOverview {
  workspace: import("@okf-kb/shared").Workspace;
  summary: WorkspaceOverviewSummary;
  kbs: KbWithStats[];
}

export interface WorkspaceDetailResponse {
  workspace: import("@okf-kb/shared").Workspace;
  members: import("@okf-kb/shared").WorkspaceMember[];
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasMore?: boolean;
  hasPrev: boolean;
  nextCursor: string | null;
}

export interface AuditLog {
  id: string;
  workspaceId: string;
  actorKeyId: string | null;
  actorRole: import("@okf-kb/shared").RbacRole;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  traceId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AuditLogListResponse {
  logs: AuditLog[];
  pagination?: PaginationMeta;
}

export interface ApiConfig {
  apiKey: string;
  serverUrl: string;
}

export type ViewTab = "wiki" | "graph" | "search" | "sources" | "settings";

export interface PageNavigationTarget {
  kbId?: string;
  page: string;
  section?: string;
}
