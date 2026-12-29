import type { KbQaMessage } from "@okf-kb/agent-runtime";
import type {
  DuplicateCandidate,
  DuplicateCreateSafety,
  FactSweepHistoricalRecord,
} from "@okf-kb/okf-core";
import type * as S from "@okf-kb/shared";
import {
  type AuthContext,
  type AuthPrincipal,
  authContextToPrincipal,
} from "../auth.js";

export type AuthActor = AuthPrincipal | AuthContext;

export const toPrincipal = (actor: AuthActor): AuthPrincipal =>
  "kind" in actor && typeof actor.kind === "string" && !("role" in actor)
    ? actor
    : authContextToPrincipal(actor);

export interface IngestSourceParams {
  type: S.DataSourceType;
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
  type?: S.CompileJob["type"];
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
  mode?: S.KbSearchMode;
  expandHops?: 0 | 1;
  includeRaw?: boolean;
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

export interface WorkspaceKbOverviewItem extends S.KnowledgeBase {
  stats: WorkspaceKbStats;
}

export interface WorkspaceOverview {
  workspace: S.Workspace;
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
  aliases?: string[];
  threshold?: number;
  limit?: number;
}

export interface CheckDuplicatePagesResponse {
  kbId: string;
  createSafety: DuplicateCreateSafety;
  hasDuplicates: boolean;
  hasPotentialDuplicates: boolean;
  candidates: DuplicateCandidate[];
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

export interface FactSweepCreatedProposal extends S.KbProposal {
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
