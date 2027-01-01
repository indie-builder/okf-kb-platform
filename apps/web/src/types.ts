import type * as S from "@okf-kb/shared";

export type * from "@okf-kb/shared";
export type {
  AcceptInvitationResponse,
  AuditLog,
  ChatSessionDetailResponse,
  CreateInvitationResponse,
  CreateKbFaqFromFeedbackInput,
  FactSweepCreatedProposal,
  FactSweepHistoricalRecord,
  FactSweepInput,
  FactSweepPlannedEdit,
  FactSweepResponse,
  InvitationPreviewResponse,
  KbReindexResult,
  LoginResponse,
  OkfLintReportResponse,
  OkfWantedPage,
  RegisterResponse,
  SetupResponse,
  WorkspaceDetailResponse,
} from "@okf-kb/shared/client";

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

export interface ApiConfig {
  apiKey: string;
  serverUrl: string;
}
