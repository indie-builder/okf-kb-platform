import type * as S from "@okf-kb/shared";

export type * from "@okf-kb/shared";

export type ListLedgersQuery = S.PaginationQuery & {
  taskKey?: string;
  status?: S.VerificationLedgerStatus;
  scenarioPath?: string;
};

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

export interface ChatSessionDetailResponse {
  session: S.ChatSession;
  messages: S.ChatMessage[];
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
  items: S.KbProposal[];
  pagination?: PaginationMeta;
  openCount?: number;
}

export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  aliases?: string[];
  trustTier?: S.OkfTrustTier;
  isStale?: boolean;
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
  page: S.OkfPage;
  claims?: S.PageClaims | S.InspectedClaim[];
  validation?: OkfValidationResult;
}

export interface KbClaimsPageEntry {
  page: string;
  pageVersion?: string;
  schemaVersion?: number;
  claims?: Array<{
    id: string;
    statement: string;
    evidence: Array<string | S.ClaimEvidence>;
  }>;
  verification?: S.OkfActorEvent;
  issues?: S.GroundingIssue[];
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
  source: S.DataSource;
  chunks: SourceChunkItem[];
  pagination: PaginationMeta;
}

export interface KbClaimsResponse {
  pages: Record<string, S.PageClaims> | KbClaimsPageEntry[];
  issues: S.GroundingIssue[];
}

export interface OkfWantedPage {
  target: string;
  count: number;
  referencedBy: string[];
}

export interface OkfLintReportResponse {
  pageCount: number;
  warnings: S.OkfLintWarningDto[];
  wantedPages: OkfWantedPage[];
}

export interface FactSweepInput {
  targetPath: string;
  staleClaim: string;
  newFact: string;
  applyAsProposals?: boolean;
  replaceRestatementsWithLink?: boolean;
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

export type FactSweepCreatedProposal = S.KbProposal & {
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
  storageMode?: "postgres";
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

export interface KbReindexResult {
  kbId: string;
  pageCount: number;
  sectionCount: number;
}

export interface HealthReadyResponse {
  status: "ok" | "degraded";
  runtime?: string;
  role?: "all" | "api" | "worker";
  storageMode?: "postgres";
  version?: string;
  checks?: {
    database?: HealthCheckStatus;
    redis?: HealthCheckStatus;
    docreader?: HealthCheckStatus;
    objectStore?: HealthCheckStatus;
  };
}

export interface WorkspaceDetailResponse {
  workspace: S.Workspace;
  members: S.WorkspaceMember[];
}

export interface AuditLog {
  id: string;
  workspaceId: string;
  actorKeyId: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  authType?: S.AuthType;
  actorRole: S.RbacRole;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  traceId?: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SetupResponse {
  user: S.User;
  workspace: S.Workspace;
}

export interface LoginResponse {
  user: S.User;
  workspaces: S.AuthMeWorkspace[];
  token?: string;
}

export interface RegisterResponse {
  user: S.User;
  workspace: S.Workspace;
}

export interface InvitationPreviewResponse {
  workspaceName: string;
  role: S.InvitationRole;
  emailMasked: string;
  expiresAt: string;
  userExists: boolean;
}

export interface AcceptInvitationResponse {
  user: S.User;
  workspace: S.Workspace;
  member: S.WorkspaceMember;
}

export interface CreateInvitationResponse {
  invitation: S.WorkspaceInvitation;
  inviteUrl: string;
}

export interface ApiConfig {
  apiKey: string;
  serverUrl: string;
}
