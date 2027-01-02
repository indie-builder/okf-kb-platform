import type * as S from "@okf-kb/shared";
import type { FrontmatterIssue } from "@okf-kb/shared/markdown";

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
  HealthCheckStatus,
  HealthReadyResponse,
  HealthResponse,
  InvitationPreviewResponse,
  KbReindexResult,
  LoginResponse,
  OkfLintReportResponse,
  OkfWantedPage,
  RegisterResponse,
  SetupResponse,
  WorkspaceDetailResponse,
} from "@okf-kb/shared/client";
export type {
  FrontmatterIssue,
  WikiEdge,
  WikiGraph,
  WikiNode,
} from "@okf-kb/shared/markdown";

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

export interface ApiConfig {
  apiKey: string;
  serverUrl: string;
}
