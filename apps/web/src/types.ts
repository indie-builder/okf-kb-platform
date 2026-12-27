export type {
  AcceptInvitationInput,
  AddWorkspaceMemberInput,
  ApiKey,
  ApiKeyScope,
  AuthMeResponse,
  AuthMeWorkspace,
  AuthPrincipalInfo,
  AuthRegistrationMode,
  AuthStatus,
  AuthType,
  BrowseSyncResourcesInput,
  BrowseSyncResourcesResponse,
  ChangePasswordInput,
  ChatFeedback,
  ChatFeedbackRating,
  ChatFeedbackTag,
  ChatGovernanceStatus,
  ChatMessage,
  ChatMessageRole,
  ChatMetaDataPart,
  ChatProfileBadge,
  ChatProfileDataPart,
  ChatRequestOptions,
  ChatSession,
  ChatSessionDataPart,
  ChatToolHitSummary,
  ChatToolOutput,
  CitationTrustStatus,
  Claim,
  ClaimEvidence,
  ClaimOperation,
  CompileJob,
  CompileJobStatus,
  ConnectorConfigField,
  ConnectorPluginCategory,
  ConnectorPluginManifest,
  CreateApiKeyInput,
  CreateChatSessionInput,
  CreateKbFaqInput,
  CreateKnowledgeBaseInput,
  CreateProposalInput,
  CreateSyncConnectionInput,
  CreateWorkspaceInput,
  CreateWorkspaceInvitationInput,
  DataSource,
  DataSourceStatus,
  DataSourceType,
  EffectiveQaProfile,
  ExternalResourceItem,
  ExternalSyncConfigInput,
  ExternalSyncConnection,
  GroundingIssue,
  ImportChatMessageInput,
  ImportChatSessionEntry,
  ImportChatSessionsInput,
  ImportChatSessionsResponse,
  InspectedClaim,
  InvitationRole,
  KbAskMessage,
  KbAskStreamEvent,
  KbCitation,
  KbFaq,
  KbFaqListResponse,
  KbProposal,
  KbProposalStatus,
  KbQaConfig,
  KbQaProfileMode,
  KbQaProfileReadiness,
  KbQaProfileResponse,
  KbQaProfileSourceStats,
  KbReadProvenance,
  KbReadResponse,
  KbSearchMode,
  KbSearchResponse,
  KbSearchResult,
  KnowledgeBase,
  KnowledgeBaseMode,
  LoginInput,
  OkfActorEvent,
  OkfLintWarningCode,
  OkfLintWarningDto,
  OkfPage,
  OkfPageSummary,
  OkfSource,
  PageClaims,
  PageDiff,
  PageRevision,
  Permission,
  RbacRole,
  RegisterInput,
  ReviewProposalInput,
  SessionClientType,
  SessionInfo,
  SetupInput,
  ShareChatSessionInput,
  ShareChatSessionResponse,
  SharedChatSession,
  SharedChatSessionResponse,
  SubmitChatFeedbackInput,
  SyncConnectionListResponse,
  SyncConnectionStatus,
  SyncMode,
  SyncRunLog,
  SyncRunLogListResponse,
  SyncRunStatus,
  SystemRole,
  TestSyncConnectionInput,
  TestSyncConnectionResponse,
  TransferOwnershipInput,
  TriggerSyncRunInput,
  UpdateChatFeedbackGovernanceInput,
  UpdateChatSessionInput,
  UpdateKbFaqInput,
  UpdateKnowledgeBaseInput,
  UpdateProfileInput,
  UpdateSyncConnectionInput,
  UpdateWorkspaceInput,
  UsageEventKind,
  UsageKbBreakdown,
  UsageKindBreakdown,
  User,
  UserStatus,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceUsageSummary,
} from "@okf-kb/shared";

export interface ChatSessionListResponse {
  sessions: import("@okf-kb/shared").ChatSession[];
  pagination?: PaginationMeta;
}

export interface ChatSessionDetailResponse {
  session: import("@okf-kb/shared").ChatSession;
  messages: import("@okf-kb/shared").ChatMessage[];
}

export interface KbFeedbackListResponse {
  feedback: import("@okf-kb/shared").ChatFeedback[];
  pagination?: PaginationMeta;
}

export interface CreateKbFaqFromFeedbackInput {
  feedbackId: string;
  question?: string;
  answer: string;
  similarQuestions?: string[];
  sourcePage?: string;
  tags?: string[];
  resolveFeedback?: boolean;
}

export interface KbProposalListResponse {
  items: import("@okf-kb/shared").KbProposal[];
  pagination?: PaginationMeta;
  openCount?: number;
}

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

export interface ImportOkfFile {
  path: string;
  content: string;
}

export type ImportOkfBundleMode = "merge" | "replace";

export interface ImportOkfBundleInput {
  files: ImportOkfFile[];
  mode?: ImportOkfBundleMode;
  commitMessage?: string;
}

export interface ImportOkfBundleResponse {
  kbId: string;
  mode: ImportOkfBundleMode;
  importedFiles: number;
  removedFiles: number;
  pageCount: number;
  sectionCount: number;
  commitSha: string | null;
}

export interface MoveOkfPageInput {
  fromPath: string;
  toPath: string;
  rewriteLinks?: boolean;
  commitMessage?: string;
}

export interface MoveOkfPageResponse {
  kbId: string;
  fromPath: string;
  toPath: string;
  rewrittenPages: string[];
  commitSha: string | null;
}

export interface OkfWantedPage {
  target: string;
  count: number;
  referencedBy: string[];
}

export interface OkfLintReportResponse {
  pageCount: number;
  warnings: import("@okf-kb/shared").OkfLintWarningDto[];
  wantedPages: OkfWantedPage[];
}

export interface CheckDuplicatePagesInput {
  path?: string;
  title: string;
  markdown: string;
  threshold?: number;
  limit?: number;
}

export interface DuplicatePageCandidate {
  path: string;
  title: string;
  score: number;
  reasons: string[];
}

export interface CheckDuplicatePagesResponse {
  kbId: string;
  hasDuplicates: boolean;
  candidates: DuplicatePageCandidate[];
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

export interface FactSweepHistoricalRecord {
  path: string;
  reason: string;
  matchCount: number;
}

export type FactSweepCreatedProposal = import("@okf-kb/shared").KbProposal & {
  classification: "authoritative" | "restatement";
};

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

export interface ServerCapabilities {
  hybridSearch: boolean;
  rerank: boolean;
  embeddingModel?: string;
}

export interface KbReindexResult {
  kbId: string;
  pageCount: number;
  sectionCount: number;
  sourceChunkCount: number;
  embeddingCount: number;
  hybridEnabled: boolean;
  rerankEnabled: boolean;
  embeddingModel?: string;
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
  capabilities?: ServerCapabilities;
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
  actorUserId?: string | null;
  actorEmail?: string | null;
  authType?: import("@okf-kb/shared").AuthType;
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

export interface SetupResponse {
  user: import("@okf-kb/shared").User;
  workspace: import("@okf-kb/shared").Workspace;
}

export interface LoginResponse {
  user: import("@okf-kb/shared").User;
  workspaces: import("@okf-kb/shared").AuthMeWorkspace[];
  token?: string;
}

export interface RegisterResponse {
  user: import("@okf-kb/shared").User;
  workspace: import("@okf-kb/shared").Workspace;
}

export interface InvitationPreviewResponse {
  workspaceName: string;
  role: import("@okf-kb/shared").InvitationRole;
  emailMasked: string;
  expiresAt: string;
  userExists: boolean;
}

export interface AcceptInvitationResponse {
  user: import("@okf-kb/shared").User;
  workspace: import("@okf-kb/shared").Workspace;
  member: import("@okf-kb/shared").WorkspaceMember;
}

export interface CreateInvitationResponse {
  invitation: import("@okf-kb/shared").WorkspaceInvitation;
  inviteUrl: string;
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
