import {
  ApiKeySchema,
  AuthMeResponseSchema,
  AuthStatusSchema,
  BatchReadResponseSchema,
  BrowseSyncResourcesResponseSchema,
  CheckDiffResponseSchema,
  ClaimSchema,
  CompileJobSchema,
  ConnectorPluginListResponseSchema,
  ContextPackResponseSchema,
  CreateApiKeyResponseSchema,
  DataSourceSchema,
  ExternalSyncConnectionSchema,
  GroundingIssueSchema,
  KbFaqListResponseSchema,
  KbFaqSchema,
  KbProposalListResponseSchema,
  KbProposalSchema,
  KbReadResponseSchema,
  KbSearchResponseSchema,
  KnowledgeBaseSchema,
  OkfLintWarningSchema,
  OkfPageSchema,
  OkfPageSummarySchema,
  PageClaimsSchema,
  PageDiffSchema,
  PageRevisionSchema,
  PermissionSchema,
  RbacRoleSchema,
  SyncConnectionListResponseSchema,
  SyncRunLogListResponseSchema,
  SyncRunLogSchema,
  TestSyncConnectionResponseSchema,
  UserSchema,
  WorkspaceSchema,
  WorkspaceUsageSummarySchema,
  type ApiKey,
  type AuthMeResponse,
  type AuthStatus,
  type BatchReadRequest,
  type BatchReadResponse,
  type BrowseSyncResourcesInput,
  type CheckDiffRequest,
  type CheckDiffResponse,
  type Claim,
  type CompileJob,
  type ConnectorPluginManifest,
  type ContextPackRequest,
  type ContextPackResponse,
  type CreateApiKeyInput,
  type CreateApiKeyResponse,
  type CreateDataSourceInput,
  type CreateKbFaqInput,
  type CreateKnowledgeBaseInput,
  type CreateProposalInput,
  type CreateSyncConnectionInput,
  type CreateWorkspaceInput,
  type DataSource,
  type ExternalResourceItem,
  type ExternalSyncConnection,
  type GroundingIssue,
  type KbAskStreamEvent,
  type KbCitation,
  type KbFaq,
  type KbFaqListResponse,
  type KbProposal,
  type KbProposalListResponse,
  type KbProposalStatus,
  type KbReadRequest,
  type KbReadResponse,
  type KbSearchMode,
  type KbSearchResponse,
  type KnowledgeBase,
  type OkfLintWarningDto,
  type OkfPage,
  type OkfPageSummary,
  type PageDiff,
  type PageRevision,
  type ReviewProposalInput,
  type SyncConnectionListResponse,
  type SyncRunLog,
  type SyncRunLogListResponse,
  type TestSyncConnectionInput,
  type TestSyncConnectionResponse,
  type TriggerSyncRunInput,
  type UpdateKbFaqInput,
  type UpdateKnowledgeBaseInput,
  type UpdateSyncConnectionInput,
  type UpsertOkfPageInput,
  type Workspace,
  type WorkspaceUsageSummary,
} from "@okf-kb/shared";
import { z } from "zod";
import { CliError, type SortOrder } from "./args.js";
import type { CliConfig } from "./config.js";

const HealthResponseSchema = z.looseObject({
  status: z.string(),
  runtime: z.string().optional(),
  storageMode: z.string().optional(),
  version: z.string().optional(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

const HealthCheckStatusSchema = z.looseObject({
  ok: z.boolean(),
  configured: z.boolean().optional(),
  latencyMs: z.number().optional(),
  url: z.string().optional(),
  detail: z.string().optional(),
  backend: z.string().optional(),
  bucket: z.string().optional(),
  endpoint: z.string().optional(),
});

export type HealthCheckStatus = z.infer<typeof HealthCheckStatusSchema>;

const HealthReadyCapabilitiesSchema = z.object({
  hybridSearch: z.boolean(),
  rerank: z.boolean(),
  embeddingModel: z.string().optional(),
});

export type HealthReadyCapabilities = z.infer<
  typeof HealthReadyCapabilitiesSchema
>;

const HealthReadyResponseSchema = z.looseObject({
  status: z.enum(["ok", "degraded"]),
  runtime: z.string().optional(),
  role: z.enum(["all", "api", "worker"]).optional(),
  storageMode: z.enum(["sqlite", "postgres"]).optional(),
  version: z.string().optional(),
  checks: z.object({
    database: HealthCheckStatusSchema,
    redis: HealthCheckStatusSchema,
    docreader: HealthCheckStatusSchema,
    objectStore: HealthCheckStatusSchema.optional(),
  }),
  capabilities: HealthReadyCapabilitiesSchema.optional(),
});

export type HealthReadyResponse = z.infer<typeof HealthReadyResponseSchema>;

const KbReindexResultSchema = z.object({
  kbId: z.string().min(1),
  pageCount: z.number().int().nonnegative(),
  sectionCount: z.number().int().nonnegative(),
  sourceChunkCount: z.number().int().nonnegative(),
  embeddingCount: z.number().int().nonnegative(),
  hybridEnabled: z.boolean(),
  rerankEnabled: z.boolean(),
  embeddingModel: z.string().optional(),
});

export type KbReindexResult = z.infer<typeof KbReindexResultSchema>;

const PaginationMetaSchema = z.object({
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  hasNext: z.boolean(),
  hasPrev: z.boolean(),
  nextCursor: z.string().nullable(),
});

export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export interface ListPaginationParams {
  page?: number;
  pageSize?: number;
  sortOrder?: SortOrder;
}

export interface ListProposalsParams extends ListPaginationParams {
  status?: KbProposalStatus | "all";
}

export interface ListFaqsParams {
  q?: string;
  page?: number;
  pageSize?: number;
  enabledOnly?: boolean;
}

const ProposalEnvelopeSchema = z.object({
  proposal: KbProposalSchema,
});

const FaqEnvelopeSchema = z.object({
  faq: KbFaqSchema,
});

const AuditLogSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  actorKeyId: z.string().nullable(),
  actorRole: RbacRoleSchema,
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().nullable(),
  requestId: z.string().nullable(),
  traceId: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string().min(1),
});

export type AuditLog = z.infer<typeof AuditLogSchema>;

const AuditLogListResponseSchema = z.object({
  logs: z.array(AuditLogSchema),
  pagination: PaginationMetaSchema.optional(),
});

const StructuredErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().min(1).optional(),
    traceId: z.string().min(1).optional(),
    details: z.unknown().optional(),
  }),
});

const McpInitializeEnvelopeSchema = z.looseObject({
  result: z
    .looseObject({
      protocolVersion: z.string().optional(),
      serverInfo: z
        .looseObject({
          name: z.string().optional(),
          version: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  error: z
    .looseObject({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

export interface McpPingResult {
  latencyMs: number;
  protocolVersion?: string;
  serverName?: string;
  serverVersion?: string;
  requestId?: string;
}

export interface HealthReadyProbeResult {
  statusCode: number;
  latencyMs: number;
  ready: HealthReadyResponse;
  requestId?: string;
}

const WorkspacesEnvelopeSchema = z.object({
  workspaces: z.array(WorkspaceSchema),
  pagination: PaginationMetaSchema.optional(),
});

const LoginWorkspaceSchema = WorkspaceSchema.extend({
  role: RbacRoleSchema.optional(),
  permissions: z.array(PermissionSchema).optional(),
});

const LoginResponseSchema = z.object({
  user: UserSchema,
  workspaces: z.array(LoginWorkspaceSchema),
  token: z.string().min(1),
});

export type LoginResponse = z.infer<typeof LoginResponseSchema>;

const LogoutResponseSchema = z.object({
  ok: z.boolean(),
});

const WorkspaceEnvelopeSchema = z.object({
  workspace: WorkspaceSchema,
});

const KbsEnvelopeSchema = z.object({
  kbs: z.array(KnowledgeBaseSchema),
  pagination: PaginationMetaSchema.optional(),
});

const KbEnvelopeSchema = z.object({
  kb: KnowledgeBaseSchema,
});

const SourceEnvelopeSchema = z.object({
  source: DataSourceSchema,
});

const JobEnvelopeSchema = z.object({
  job: CompileJobSchema,
});

const SyncConnectionEnvelopeSchema = z.object({
  connection: ExternalSyncConnectionSchema,
});

const TriggerSyncRunResponseSchema = z.object({
  syncRun: SyncRunLogSchema,
  compileJob: CompileJobSchema.nullable().optional(),
});

export type TriggerSyncRunResponse = z.infer<
  typeof TriggerSyncRunResponseSchema
>;

const DeletedEnvelopeSchema = z.object({
  deleted: z.boolean(),
});

const PagesEnvelopeSchema = z.object({
  pages: z.array(OkfPageSummarySchema),
  pagination: PaginationMetaSchema.optional(),
});

const FrontmatterValidationSchema = z.looseObject({
  valid: z.boolean(),
  issues: z.array(z.looseObject({ code: z.string(), message: z.string() })),
});

const InspectedClaimSchema = z.looseObject({
  id: z.string().min(1),
  statement: z.string().optional(),
  status: z.string().optional(),
  evidence: z
    .array(
      z.looseObject({
        resource: z.string().min(1),
        version: z.string().optional(),
      }),
    )
    .optional(),
});

const PageContentResponseSchema = z.object({
  page: OkfPageSchema,
  claims: z.array(InspectedClaimSchema),
  validation: FrontmatterValidationSchema,
});

export type PageContentResponse = z.infer<typeof PageContentResponseSchema>;

const UpsertPageResponseSchema = z.object({
  page: OkfPageSchema,
  validation: FrontmatterValidationSchema,
  repaired: z.boolean(),
});

export type UpsertPageResponse = z.infer<typeof UpsertPageResponseSchema>;

const PageHistoryEnvelopeSchema = z.object({
  revisions: z.array(PageRevisionSchema),
  pagination: PaginationMetaSchema.optional(),
});

const PageDiffEnvelopeSchema = z.object({
  diff: PageDiffSchema,
});

const PageEnvelopeSchema = z.object({
  page: OkfPageSchema,
});

const SourcesEnvelopeSchema = z.object({
  sources: z.array(DataSourceSchema),
  pagination: PaginationMetaSchema.optional(),
});

const SourceChunkSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  kbId: z.string().min(1),
  chunkIndex: z.number().int().nonnegative(),
  content: z.string(),
  heading: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()),
});

export type SourceChunk = z.infer<typeof SourceChunkSchema>;

const SourceChunksEnvelopeSchema = z.object({
  source: DataSourceSchema,
  chunks: z.array(SourceChunkSchema),
  pagination: PaginationMetaSchema.optional(),
});

const SyncSourceResponseSchema = z.object({
  source: DataSourceSchema,
  driftIssues: z.array(GroundingIssueSchema),
});

export type SyncSourceResponse = z.infer<typeof SyncSourceResponseSchema>;

const JobsEnvelopeSchema = z.object({
  jobs: z.array(CompileJobSchema),
  pagination: PaginationMetaSchema.optional(),
});

const ApiKeysEnvelopeSchema = z.object({
  apiKeys: z.array(ApiKeySchema),
  pagination: PaginationMetaSchema.optional(),
});

const ClaimsArrayItemSchema = z.looseObject({
  page: z.string().min(1),
  claims: z.array(ClaimSchema),
});

const ClaimsEnvelopeSchema = z.object({
  pages: z.union([
    z.record(z.string(), PageClaimsSchema),
    z.array(ClaimsArrayItemSchema),
  ]),
  issues: z.array(GroundingIssueSchema),
});

export type ClaimsEnvelope = {
  pages: Record<string, { claims: Claim[] }>;
  issues: GroundingIssue[];
};

const OkfExportFileSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

const OkfExportResponseSchema = z.object({
  okfVersion: z.string().min(1),
  kbId: z.string().min(1),
  files: z.array(OkfExportFileSchema),
});

export type OkfExportResponse = z.infer<typeof OkfExportResponseSchema>;

export interface ImportOkfFile {
  path: string;
  content: string;
}

export interface ImportOkfBundlePayload {
  files: ImportOkfFile[];
  mode?: "merge" | "replace";
  commitMessage?: string;
}

const ImportOkfBundleResponseSchema = z.object({
  kbId: z.string().min(1),
  mode: z.enum(["merge", "replace"]),
  importedFiles: z.number().int().nonnegative(),
  removedFiles: z.number().int().nonnegative(),
  pageCount: z.number().int().nonnegative(),
  sectionCount: z.number().int().nonnegative(),
  commitSha: z.string().nullable(),
});

export type ImportOkfBundleResponse = z.infer<
  typeof ImportOkfBundleResponseSchema
>;

export interface MovePagePayload {
  fromPath: string;
  toPath: string;
  rewriteLinks?: boolean;
  commitMessage?: string;
}

const MovePageResponseSchema = z.object({
  kbId: z.string().min(1),
  fromPath: z.string().min(1),
  toPath: z.string().min(1),
  rewrittenPages: z.array(z.string()),
  commitSha: z.string().nullable(),
});

export type MovePageResponse = z.infer<typeof MovePageResponseSchema>;

const GraphNodeSchema = z.looseObject({
  id: z.string().min(1),
  path: z.string().min(1),
  title: z.string().min(1),
  type: z.string().min(1),
});

const GraphEdgeSchema = z.looseObject({
  source: z.string().min(1),
  target: z.string().min(1),
});

const GraphResponseSchema = z.looseObject({
  root: z.string(),
  generatedAt: z.string(),
  types: z.array(z.string()),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
});

export type GraphResponse = z.infer<typeof GraphResponseSchema>;

const OkfWantedPageSchema = z.looseObject({
  target: z.string().min(1),
  count: z.number().int().nonnegative(),
  referencedBy: z.array(z.string()).default([]),
});

export type OkfWantedPageDto = z.infer<typeof OkfWantedPageSchema>;

const KbLintResponseSchema = z.looseObject({
  pageCount: z.number().int().nonnegative(),
  warnings: z.array(OkfLintWarningSchema),
  wantedPages: z.array(OkfWantedPageSchema).default([]),
});

export interface KbLintResponse {
  pageCount: number;
  warnings: OkfLintWarningDto[];
  wantedPages: OkfWantedPageDto[];
}

const DuplicateCandidateSchema = z.looseObject({
  path: z.string().min(1),
  title: z.string(),
  score: z.number(),
  reasons: z.array(z.string()).default([]),
});

export type DuplicateCandidateDto = z.infer<typeof DuplicateCandidateSchema>;

const CheckDuplicateResponseSchema = z.looseObject({
  kbId: z.string().min(1).optional(),
  hasDuplicates: z.boolean(),
  candidates: z.array(DuplicateCandidateSchema),
});

export type CheckDuplicateResponse = z.infer<
  typeof CheckDuplicateResponseSchema
>;

export interface CheckDuplicatePayload {
  path?: string;
  title: string;
  markdown: string;
  threshold?: number;
  limit?: number;
}

const FactSweepPlannedEditSchema = z.looseObject({
  path: z.string().min(1),
  classification: z.enum(["authoritative", "restatement"]),
  matchCount: z.number().int().nonnegative(),
  baseVersionHash: z.string().optional(),
  diffText: z.string().optional(),
});

export type FactSweepPlannedEditDto = z.infer<
  typeof FactSweepPlannedEditSchema
>;

const FactSweepHistoricalRecordSchema = z.looseObject({
  path: z.string().min(1),
  reason: z.string().min(1),
  matchCount: z.number().int().nonnegative(),
});

export type FactSweepHistoricalRecordDto = z.infer<
  typeof FactSweepHistoricalRecordSchema
>;

const FactSweepCreatedProposalSchema = z.looseObject({
  id: z.string().min(1),
  path: z.string().min(1),
  status: z.string().min(1).optional(),
  classification: z.enum(["authoritative", "restatement"]).optional(),
  summary: z.string().optional(),
});

export type FactSweepCreatedProposalDto = z.infer<
  typeof FactSweepCreatedProposalSchema
>;

const FactSweepResponseSchema = z.looseObject({
  kbId: z.string().min(1).optional(),
  applied: z.boolean().default(false),
  targetPath: z.string().min(1),
  targetTitle: z.string().optional(),
  staleClaim: z.string(),
  newFact: z.string(),
  totalScanned: z.number().int().nonnegative().default(0),
  totalAffected: z.number().int().nonnegative().default(0),
  authoritative: FactSweepPlannedEditSchema.nullable().optional(),
  restatements: z.array(FactSweepPlannedEditSchema).optional(),
  plannedEdits: z.array(FactSweepPlannedEditSchema).default([]),
  historicalPreserved: z.array(FactSweepHistoricalRecordSchema).default([]),
  createdProposals: z.array(FactSweepCreatedProposalSchema).default([]),
});

export type FactSweepResponse = z.infer<typeof FactSweepResponseSchema>;

export interface FactSweepPayload {
  targetPath: string;
  staleClaim: string;
  newFact: string;
  applyAsProposals?: boolean;
  summary?: string;
}

const WireCitationSchema = z
  .looseObject({
    kbId: z.string().min(1).optional(),
    page: z.string().min(1).optional(),
    pagePath: z.string().min(1).optional(),
    section: z.string().min(1).optional(),
    sectionAnchor: z.string().min(1).optional(),
    ref: z.string().min(1).optional(),
    title: z.string().optional(),
    excerpt: z.string().optional(),
  })
  .transform((raw): KbCitation => {
    const page = raw.page ?? raw.pagePath ?? raw.ref ?? "unknown";
    const section = raw.section ?? raw.sectionAnchor;
    const ref = raw.ref ?? (section ? `${page}#${section}` : page);
    return {
      ...(raw.kbId ? { kbId: raw.kbId } : {}),
      page,
      ...(section ? { section } : {}),
      ref,
      ...(raw.title ? { title: raw.title } : {}),
      ...(raw.excerpt ? { excerpt: raw.excerpt } : {}),
    };
  });

const WireAskStreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("tool_call"),
    tool: z.string().min(1),
    input: z.unknown(),
  }),
  z.object({
    type: z.literal("tool_result"),
    tool: z.string().min(1),
    summary: z.string(),
  }),
  z.object({
    type: z.literal("delta"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("citations"),
    citations: z.array(WireCitationSchema),
  }),
  z.object({
    type: z.literal("done"),
    answer: z.string(),
    citations: z.array(WireCitationSchema),
    mode: z.enum(["claude-agent-sdk", "extractive-fallback"]),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
  }),
]);

const AskJsonResponseSchema = z.object({
  answer: z.string(),
  citations: z.array(WireCitationSchema),
  mode: z.enum(["claude-agent-sdk", "extractive-fallback"]),
  toolCalls: z
    .array(
      z.object({
        tool: z.string(),
        input: z.unknown(),
        summary: z.string().optional(),
      }),
    )
    .optional(),
});

export type AskJsonResponse = z.infer<typeof AskJsonResponseSchema>;

export interface SearchPayload {
  query: string;
  workspaceId?: string;
  kbId?: string;
  kbIds?: string[];
  paths?: string[];
  limit?: number;
  mode?: KbSearchMode;
}

export interface AskPayload {
  question: string;
  workspaceId?: string;
  kbId?: string;
  kbIds?: string[];
  mode?: "auto" | "claude-agent-sdk" | "fallback";
  maxTurns?: number;
  stream?: boolean;
}

export interface CompilePayload {
  mode?: "init" | "update" | "full" | "incremental";
  force?: boolean;
  language?: string;
  compilerMode?: "auto" | "claude-agent-sdk" | "fallback";
  instructions?: string;
  maxPages?: number;
}

export interface RollbackPagePayload {
  path: string;
  revisionSha: string;
  message?: string;
  authorName?: string;
  authorEmail?: string;
}

async function fetchAllPages<T>(
  fetchPage: (
    page: number,
    pageSize: number,
  ) => Promise<{ items: T[]; pagination?: PaginationMeta }>,
  pageSize = 100,
): Promise<T[]> {
  const all: T[] = [];
  let page = 1;
  while (true) {
    const { items, pagination } = await fetchPage(page, pageSize);
    all.push(...items);
    if (!pagination || !pagination.hasNext || items.length === 0) break;
    page += 1;
  }
  return all;
}

let defaultRequestTimeoutMs: number | undefined;

export function setDefaultRequestTimeoutMs(
  timeoutMs: number | undefined,
): void {
  defaultRequestTimeoutMs = timeoutMs;
}

export function getDefaultRequestTimeoutMs(): number | undefined {
  if (defaultRequestTimeoutMs !== undefined) {
    return defaultRequestTimeoutMs;
  }
  const raw = process.env.OKFKB_TIMEOUT_MS?.trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

interface ParsedApiError {
  message: string;
  code?: string;
  requestId?: string;
  traceId?: string;
  status: number;
}

const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/iu;

function extractTraceIdFromHeaders(headers: Headers): string | undefined {
  const direct = headers.get("x-trace-id")?.trim();
  if (direct) return direct;
  const traceparent = headers.get("traceparent")?.trim();
  if (!traceparent) return undefined;
  const match = TRACEPARENT_PATTERN.exec(traceparent);
  return match?.[1];
}

function formatCorrelationSuffix(requestId?: string, traceId?: string): string {
  const parts: string[] = [];
  if (requestId) parts.push(`requestId: ${requestId}`);
  if (traceId) parts.push(`traceId: ${traceId}`);
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

function parseApiError(
  body: string,
  status: number,
  headerRequestId?: string,
  headerTraceId?: string,
): ParsedApiError {
  const trimmed = body.trim();

  if (!trimmed) {
    return {
      message: `HTTP ${status}${formatCorrelationSuffix(headerRequestId, headerTraceId)}`,
      ...(headerRequestId ? { requestId: headerRequestId } : {}),
      ...(headerTraceId ? { traceId: headerTraceId } : {}),
      status,
    };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    const structured = StructuredErrorSchema.safeParse(parsed);
    if (structured.success) {
      const { code, message } = structured.data.error;
      const requestId = structured.data.error.requestId ?? headerRequestId;
      const traceId = structured.data.error.traceId ?? headerTraceId;
      return {
        message: `HTTP ${status} [${code}]: ${message}${formatCorrelationSuffix(requestId, traceId)}`,
        code,
        ...(requestId ? { requestId } : {}),
        ...(traceId ? { traceId } : {}),
        status,
      };
    }

    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      const bodyRequestId =
        typeof record.requestId === "string" && record.requestId.trim()
          ? record.requestId.trim()
          : headerRequestId;
      const bodyTraceId =
        typeof record.traceId === "string" && record.traceId.trim()
          ? record.traceId.trim()
          : headerTraceId;
      if (typeof record.error === "string" && record.error.trim()) {
        return {
          message: `HTTP ${status}: ${record.error}${formatCorrelationSuffix(bodyRequestId, bodyTraceId)}`,
          ...(bodyRequestId ? { requestId: bodyRequestId } : {}),
          ...(bodyTraceId ? { traceId: bodyTraceId } : {}),
          status,
        };
      }
      if (typeof record.message === "string" && record.message.trim()) {
        return {
          message: `HTTP ${status}: ${record.message}${formatCorrelationSuffix(bodyRequestId, bodyTraceId)}`,
          ...(bodyRequestId ? { requestId: bodyRequestId } : {}),
          ...(bodyTraceId ? { traceId: bodyTraceId } : {}),
          status,
        };
      }
    }
  } catch {
    return {
      message: `HTTP ${status}: ${trimmed.slice(0, 300)}${formatCorrelationSuffix(headerRequestId, headerTraceId)}`,
      ...(headerRequestId ? { requestId: headerRequestId } : {}),
      ...(headerTraceId ? { traceId: headerTraceId } : {}),
      status,
    };
  }

  return {
    message: `HTTP ${status}: ${trimmed.slice(0, 300)}${formatCorrelationSuffix(headerRequestId, headerTraceId)}`,
    ...(headerRequestId ? { requestId: headerRequestId } : {}),
    ...(headerTraceId ? { traceId: headerTraceId } : {}),
    status,
  };
}

function buildListQuery(
  params?: ListPaginationParams & { limit?: number },
): string {
  if (!params) return "";
  const query = new URLSearchParams();
  if (params.page !== undefined) query.set("page", String(params.page));
  if (params.pageSize !== undefined) {
    query.set("pageSize", String(params.pageSize));
  }
  if (params.limit !== undefined && params.pageSize === undefined) {
    query.set("limit", String(params.limit));
  }
  if (params.sortOrder !== undefined) query.set("sortOrder", params.sortOrder);
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  );
}

export class OkfKbClient {
  private readonly serverUrl: string;
  private readonly token: string;
  private readonly timeoutMs?: number;

  constructor(
    config: Pick<CliConfig, "serverUrl"> & {
      apiKey?: string;
      token?: string;
    },
    options?: { timeoutMs?: number },
  ) {
    this.serverUrl = config.serverUrl.replace(/\/+$/u, "");
    this.token = (config.token ?? config.apiKey ?? "").trim();
    this.timeoutMs = options?.timeoutMs;
  }

  private effectiveTimeoutMs(): number | undefined {
    return this.timeoutMs ?? getDefaultRequestTimeoutMs();
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...extra,
    };
  }

  private async fetchEndpoint(
    endpoint: string,
    init: RequestInit = {},
    options?: { connectTimeoutOnly?: boolean },
  ): Promise<Response> {
    const url = `${this.serverUrl}${endpoint}`;
    const timeoutMs = this.effectiveTimeoutMs();

    if (options?.connectTimeoutOnly && timeoutMs !== undefined) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort(
          new DOMException(
            `Request to ${url} timed out after ${timeoutMs}ms`,
            "TimeoutError",
          ),
        );
      }, timeoutMs);
      const signal = init.signal
        ? AbortSignal.any([init.signal, controller.signal])
        : controller.signal;

      try {
        const response = await fetch(url, { ...init, signal });
        clearTimeout(timer);
        return response;
      } catch (error) {
        clearTimeout(timer);
        if (isTimeoutError(error)) {
          throw new CliError(
            `Request to ${url} timed out after ${timeoutMs}ms`,
          );
        }
        const detail = error instanceof Error ? error.message : String(error);
        throw new CliError(`Failed to connect to ${url}: ${detail}`);
      }
    }

    const timeoutSignal =
      timeoutMs !== undefined ? AbortSignal.timeout(timeoutMs) : undefined;
    const signal =
      init.signal && timeoutSignal
        ? AbortSignal.any([init.signal, timeoutSignal])
        : (init.signal ?? timeoutSignal);

    try {
      return await fetch(url, {
        ...init,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (timeoutMs !== undefined && isTimeoutError(error)) {
        throw new CliError(`Request to ${url} timed out after ${timeoutMs}ms`);
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new CliError(`Failed to connect to ${url}: ${detail}`);
    }
  }

  private async requestRaw(
    endpoint: string,
    init: RequestInit = {},
    options?: { connectTimeoutOnly?: boolean },
  ): Promise<Response> {
    const response = await this.fetchEndpoint(endpoint, init, options);
    if (!response.ok) {
      const headerRequestId =
        response.headers.get("x-request-id")?.trim() || undefined;
      const headerTraceId = extractTraceIdFromHeaders(response.headers);
      const body = await response.text();
      const info = parseApiError(
        body,
        response.status,
        headerRequestId,
        headerTraceId,
      );
      throw new CliError(info.message, 1, info);
    }
    return response;
  }

  private async requestJson<T>(
    endpoint: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
  ): Promise<T> {
    const existingHeaders =
      init.headers instanceof Headers
        ? Object.fromEntries(init.headers.entries())
        : ((init.headers as Record<string, string> | undefined) ?? {});
    const response = await this.requestRaw(endpoint, {
      ...init,
      headers: this.headers({
        Accept: "application/json",
        ...existingHeaders,
      }),
    });
    const raw: unknown = await response.json();
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new CliError(
        `Unexpected response from ${endpoint}: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ")}`,
      );
    }
    return parsed.data;
  }

  async health(): Promise<HealthResponse> {
    return this.requestJson("/health", HealthResponseSchema, { method: "GET" });
  }

  async getAuthStatus(): Promise<AuthStatus> {
    return this.requestJson("/api/v1/auth/status", AuthStatusSchema, {
      method: "GET",
    });
  }

  async loginWithPassword(
    email: string,
    password: string,
  ): Promise<LoginResponse> {
    return this.requestJson("/api/v1/auth/login", LoginResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, clientType: "cli" }),
    });
  }

  async logout(): Promise<{ ok: boolean }> {
    return this.requestJson("/api/v1/auth/logout", LogoutResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  }

  async getAuthMe(): Promise<AuthMeResponse> {
    return this.requestJson("/api/v1/auth/me", AuthMeResponseSchema, {
      method: "GET",
    });
  }

  async healthReady(): Promise<HealthReadyProbeResult> {
    const started = performance.now();
    const response = await this.fetchEndpoint("/health/ready", {
      method: "GET",
      headers: this.headers({ Accept: "application/json" }),
    });
    const latencyMs = Math.round(performance.now() - started);
    const requestId = response.headers.get("x-request-id")?.trim() || undefined;
    const traceId = extractTraceIdFromHeaders(response.headers);
    const text = await response.text();

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      const info = parseApiError(text, response.status, requestId, traceId);
      throw new CliError(info.message, 1, info);
    }

    const parsed = HealthReadyResponseSchema.safeParse(raw);
    if (!parsed.success) {
      if (!response.ok) {
        const info = parseApiError(text, response.status, requestId, traceId);
        throw new CliError(info.message, 1, info);
      }
      throw new CliError(
        `Unexpected response from /health/ready: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ")}`,
      );
    }

    return {
      statusCode: response.status,
      latencyMs,
      ready: parsed.data,
      ...(requestId ? { requestId } : {}),
    };
  }

  async listAuditLogsPage(
    workspaceId: string,
    params?: ListPaginationParams & { limit?: number },
  ): Promise<{ logs: AuditLog[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/audit-logs${query}`,
      AuditLogListResponseSchema,
      { method: "GET" },
    );
  }

  async listAuditLogs(
    workspaceId: string,
    limit?: number,
  ): Promise<AuditLog[]> {
    const data = await this.listAuditLogsPage(
      workspaceId,
      limit !== undefined ? { limit } : undefined,
    );
    return data.logs;
  }

  async pingMcp(): Promise<McpPingResult> {
    const started = performance.now();
    const response = await this.requestRaw("/mcp", {
      method: "POST",
      headers: this.headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "okfkb-doctor", version: "0.1.0" },
        },
      }),
    });
    const latencyMs = Math.round(performance.now() - started);
    const requestId = response.headers.get("x-request-id")?.trim() || undefined;
    const contentType = response.headers.get("content-type") ?? "";
    const bodyText = await response.text();

    let payloadText = bodyText.trim();
    if (contentType.includes("text/event-stream")) {
      const firstDataBlock = bodyText
        .split(/\r?\n\r?\n/u)
        .map((block) =>
          block
            .split(/\r?\n/u)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n")
            .trim(),
        )
        .find((entry) => entry.length > 0 && entry !== "[DONE]");
      if (!firstDataBlock) {
        throw new CliError("MCP endpoint returned an empty SSE stream.");
      }
      payloadText = firstDataBlock;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(payloadText);
    } catch {
      throw new CliError(
        `MCP endpoint returned invalid JSON: ${payloadText.slice(0, 200)}`,
      );
    }

    const parsed = McpInitializeEnvelopeSchema.safeParse(raw);
    if (!parsed.success) {
      throw new CliError(
        "MCP endpoint returned an unexpected JSON-RPC payload.",
      );
    }
    if (parsed.data.error) {
      throw new CliError(
        `MCP initialize error (${parsed.data.error.code ?? "unknown"}): ${parsed.data.error.message ?? "unknown error"}`,
      );
    }
    if (!parsed.data.result) {
      throw new CliError("MCP initialize response missing result object.");
    }

    return {
      latencyMs,
      ...(parsed.data.result.protocolVersion
        ? { protocolVersion: parsed.data.result.protocolVersion }
        : {}),
      ...(parsed.data.result.serverInfo?.name
        ? { serverName: parsed.data.result.serverInfo.name }
        : {}),
      ...(parsed.data.result.serverInfo?.version
        ? { serverVersion: parsed.data.result.serverInfo.version }
        : {}),
      ...(requestId ? { requestId } : {}),
    };
  }

  async listWorkspacesPage(
    params?: ListPaginationParams,
  ): Promise<{ workspaces: Workspace[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/workspaces${query}`,
      WorkspacesEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listWorkspaces(): Promise<Workspace[]> {
    return fetchAllPages(async (page, pageSize) => {
      const data = await this.listWorkspacesPage({ page, pageSize });
      return { items: data.workspaces, pagination: data.pagination };
    });
  }

  async createWorkspace(input: CreateWorkspaceInput): Promise<Workspace> {
    const data = await this.requestJson(
      "/api/v1/workspaces",
      WorkspaceEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.workspace;
  }

  async listApiKeysPage(
    workspaceId: string,
    params?: ListPaginationParams,
  ): Promise<{ apiKeys: ApiKey[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys${query}`,
      ApiKeysEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listApiKeys(workspaceId: string): Promise<ApiKey[]> {
    return fetchAllPages(async (page, pageSize) => {
      const data = await this.listApiKeysPage(workspaceId, { page, pageSize });
      return { items: data.apiKeys, pagination: data.pagination };
    });
  }

  async createApiKey(
    workspaceId: string,
    input: CreateApiKeyInput,
  ): Promise<CreateApiKeyResponse> {
    return this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`,
      CreateApiKeyResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async revokeApiKey(
    workspaceId: string,
    keyId: string,
  ): Promise<{ deleted: boolean }> {
    return this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys/${encodeURIComponent(keyId)}`,
      DeletedEnvelopeSchema,
      { method: "DELETE" },
    );
  }

  async listKbsPage(
    workspaceId: string,
    params?: ListPaginationParams,
  ): Promise<{ kbs: KnowledgeBase[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/kbs${query}`,
      KbsEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listKbs(workspaceId: string): Promise<KnowledgeBase[]> {
    return fetchAllPages(async (page, pageSize) => {
      const data = await this.listKbsPage(workspaceId, { page, pageSize });
      return { items: data.kbs, pagination: data.pagination };
    });
  }

  async createKb(
    workspaceId: string,
    input: CreateKnowledgeBaseInput,
  ): Promise<KnowledgeBase> {
    const data = await this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/kbs`,
      KbEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.kb;
  }

  async updateKb(
    kbId: string,
    input: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBase> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}`,
      KbEnvelopeSchema,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.kb;
  }

  async deleteKb(kbId: string): Promise<{ deleted: boolean }> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}`,
      DeletedEnvelopeSchema,
      { method: "DELETE" },
    );
  }

  async reindexKb(kbId: string): Promise<KbReindexResult> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/reindex`,
      KbReindexResultSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    );
  }

  async listSourcesPage(
    kbId: string,
    params?: ListPaginationParams,
  ): Promise<{ sources: DataSource[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sources${query}`,
      SourcesEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listSources(kbId: string): Promise<DataSource[]> {
    return fetchAllPages(async (page, pageSize) => {
      const data = await this.listSourcesPage(kbId, { page, pageSize });
      return { items: data.sources, pagination: data.pagination };
    });
  }

  async listSourceChunksPage(
    kbId: string,
    sourceId: string,
    params?: ListPaginationParams,
  ): Promise<{
    source: DataSource;
    chunks: SourceChunk[];
    pagination?: PaginationMeta;
  }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sources/${encodeURIComponent(sourceId)}/chunks${query}`,
      SourceChunksEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listSourceChunks(
    kbId: string,
    sourceId: string,
  ): Promise<{ source: DataSource; chunks: SourceChunk[] }> {
    let source: DataSource | undefined;
    const chunks = await fetchAllPages(async (page, pageSize) => {
      const data = await this.listSourceChunksPage(kbId, sourceId, {
        page,
        pageSize,
      });
      source = data.source;
      return { items: data.chunks, pagination: data.pagination };
    });
    if (!source) {
      const first = await this.listSourceChunksPage(kbId, sourceId, {
        page: 1,
        pageSize: 1,
      });
      source = first.source;
    }
    return { source, chunks };
  }

  async syncSource(
    kbId: string,
    sourceId: string,
  ): Promise<SyncSourceResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sources/${encodeURIComponent(sourceId)}/sync`,
      SyncSourceResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    );
  }

  async deleteSource(
    kbId: string,
    sourceId: string,
  ): Promise<{ deleted: boolean }> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sources/${encodeURIComponent(sourceId)}`,
      DeletedEnvelopeSchema,
      { method: "DELETE" },
    );
  }

  async pushSourceJson(
    kbId: string,
    input: CreateDataSourceInput & { filename?: string },
  ): Promise<DataSource> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sources`,
      SourceEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.source;
  }

  async pushSourceFile(
    kbId: string,
    filename: string,
    bytes: Uint8Array,
    mimeType: string,
    name?: string,
  ): Promise<DataSource> {
    const form = new FormData();
    const fileBytes = Uint8Array.from(bytes);
    form.append("file", new File([fileBytes], filename, { type: mimeType }));
    if (name) {
      form.append("name", name);
    }
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sources`,
      SourceEnvelopeSchema,
      {
        method: "POST",
        body: form,
      },
    );
    return data.source;
  }

  async compileKb(
    kbId: string,
    input: CompilePayload = {},
  ): Promise<CompileJob> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/compile`,
      JobEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.job;
  }

  async getJob(jobId: string): Promise<CompileJob> {
    const data = await this.requestJson(
      `/api/v1/jobs/${encodeURIComponent(jobId)}`,
      JobEnvelopeSchema,
      { method: "GET" },
    );
    return data.job;
  }

  async listJobsPage(
    kbId: string,
    params?: ListPaginationParams,
  ): Promise<{ jobs: CompileJob[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/jobs${query}`,
      JobsEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listJobs(kbId: string): Promise<CompileJob[]> {
    return fetchAllPages(async (page, pageSize) => {
      const data = await this.listJobsPage(kbId, { page, pageSize });
      return { items: data.jobs, pagination: data.pagination };
    });
  }

  async search(input: SearchPayload): Promise<KbSearchResponse> {
    return this.requestJson("/api/v1/search", KbSearchResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async read(input: KbReadRequest): Promise<KbReadResponse> {
    return this.requestJson("/api/v1/read", KbReadResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async readBatch(input: BatchReadRequest): Promise<BatchReadResponse> {
    return this.requestJson("/api/v1/read/batch", BatchReadResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async packContext(input: ContextPackRequest): Promise<ContextPackResponse> {
    return this.requestJson("/api/v1/context/pack", ContextPackResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  async askJson(input: AskPayload): Promise<AskJsonResponse> {
    return this.requestJson("/api/v1/ask", AskJsonResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, stream: false }),
    });
  }

  async *askStream(input: AskPayload): AsyncGenerator<KbAskStreamEvent> {
    const response = await this.requestRaw(
      "/api/v1/ask",
      {
        method: "POST",
        headers: this.headers({
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        }),
        body: JSON.stringify({ ...input, stream: true }),
      },
      { connectTimeoutOnly: true },
    );

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const raw: unknown = await response.json();
      const parsed = AskJsonResponseSchema.parse(raw);
      for (const call of parsed.toolCalls ?? []) {
        const toolInput =
          typeof call.input === "object" && call.input !== null
            ? (call.input as Record<string, unknown>)
            : { value: call.input };
        yield { type: "tool_call", tool: call.tool, input: toolInput };
        if (call.summary) {
          yield { type: "tool_result", tool: call.tool, summary: call.summary };
        }
      }
      if (parsed.citations.length > 0) {
        yield { type: "citations", citations: parsed.citations };
      }
      yield {
        type: "done",
        answer: parsed.answer,
        citations: parsed.citations,
        mode: parsed.mode,
      };
      return;
    }

    if (!response.body) {
      throw new CliError("Empty SSE response stream from /api/v1/ask.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const parseBlock = (block: string): KbAskStreamEvent | null => {
      const dataLines = block
        .split(/\r?\n/u)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart());
      if (dataLines.length === 0) return null;
      const payload = dataLines.join("\n").trim();
      if (!payload || payload === "[DONE]") return null;
      const parsedJson: unknown = JSON.parse(payload);
      const parsed = WireAskStreamEventSchema.safeParse(parsedJson);
      if (!parsed.success) {
        throw new CliError(
          `Invalid SSE event from /api/v1/ask: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
        );
      }
      if (parsed.data.type === "tool_call") {
        const input =
          typeof parsed.data.input === "object" && parsed.data.input !== null
            ? (parsed.data.input as Record<string, unknown>)
            : { value: parsed.data.input };
        return { type: "tool_call", tool: parsed.data.tool, input };
      }
      return parsed.data;
    };

    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer += decoder.decode(value, { stream: !done });
      } else if (done) {
        buffer += decoder.decode();
      }

      const blocks = buffer.split(/\r?\n\r?\n/u);
      buffer = done ? "" : (blocks.pop() ?? "");

      for (const block of blocks) {
        const event = parseBlock(block);
        if (event) yield event;
      }

      if (done) break;
    }

    if (buffer.trim()) {
      const event = parseBlock(buffer);
      if (event) yield event;
    }
  }

  async exportOkf(kbId: string): Promise<OkfExportResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/export/okf`,
      OkfExportResponseSchema,
      { method: "GET" },
    );
  }

  async importOkfBundle(
    kbId: string,
    payload: ImportOkfBundlePayload,
  ): Promise<ImportOkfBundleResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/import/okf`,
      ImportOkfBundleResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
  }

  async movePage(
    kbId: string,
    payload: MovePagePayload,
  ): Promise<MovePageResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/move`,
      MovePageResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
  }

  async listPagesPage(
    kbId: string,
    params?: ListPaginationParams,
  ): Promise<{ pages: OkfPageSummary[]; pagination?: PaginationMeta }> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages${query}`,
      PagesEnvelopeSchema,
      { method: "GET" },
    );
  }

  async listPages(kbId: string): Promise<OkfPageSummary[]> {
    return fetchAllPages(async (page, pageSize) => {
      const data = await this.listPagesPage(kbId, { page, pageSize });
      return { items: data.pages, pagination: data.pagination };
    });
  }

  async getPageContent(
    kbId: string,
    pagePath: string,
  ): Promise<PageContentResponse> {
    const query = new URLSearchParams({ path: pagePath }).toString();
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content?${query}`,
      PageContentResponseSchema,
      { method: "GET" },
    );
  }

  async upsertPageContent(
    kbId: string,
    input: UpsertOkfPageInput,
  ): Promise<UpsertPageResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content`,
      UpsertPageResponseSchema,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async deletePageContent(
    kbId: string,
    pagePath: string,
  ): Promise<{ deleted: boolean }> {
    const query = new URLSearchParams({ path: pagePath }).toString();
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content?${query}`,
      DeletedEnvelopeSchema,
      { method: "DELETE" },
    );
  }

  async getPageHistoryPage(
    kbId: string,
    pagePath?: string,
    params?: ListPaginationParams,
  ): Promise<{ revisions: PageRevision[]; pagination?: PaginationMeta }> {
    const query = new URLSearchParams();
    if (pagePath) query.set("path", pagePath);
    if (params?.page !== undefined) query.set("page", String(params.page));
    if (params?.pageSize !== undefined) {
      query.set("pageSize", String(params.pageSize));
    }
    if (params?.sortOrder !== undefined) {
      query.set("sortOrder", params.sortOrder);
    }
    const qs = query.toString();
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/history${qs ? `?${qs}` : ""}`,
      PageHistoryEnvelopeSchema,
      { method: "GET" },
    );
  }

  async getPageDiff(
    kbId: string,
    pagePath: string,
    fromSha: string,
    toSha = "HEAD",
  ): Promise<PageDiff> {
    const query = new URLSearchParams({
      path: pagePath,
      from: fromSha,
      to: toSha,
    }).toString();
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/diff?${query}`,
      PageDiffEnvelopeSchema,
      { method: "GET" },
    );
    return data.diff;
  }

  async rollbackPage(
    kbId: string,
    input: RollbackPagePayload,
  ): Promise<OkfPage> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/rollback`,
      PageEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.page;
  }

  async getClaims(kbId: string): Promise<ClaimsEnvelope> {
    const raw = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/claims`,
      ClaimsEnvelopeSchema,
      { method: "GET" },
    );
    const pages: Record<string, { claims: Claim[] }> = Array.isArray(raw.pages)
      ? Object.fromEntries(
          raw.pages.map((entry) => [entry.page, { claims: entry.claims }]),
        )
      : raw.pages;
    return { pages, issues: raw.issues };
  }

  async getGraph(kbId: string): Promise<GraphResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/graph`,
      GraphResponseSchema,
      { method: "GET" },
    );
  }

  async listConnectorPlugins(): Promise<ConnectorPluginManifest[]> {
    const data = await this.requestJson(
      "/api/v1/connectors/plugins",
      ConnectorPluginListResponseSchema,
      { method: "GET" },
    );
    return data.plugins;
  }

  async listSyncConnectionsPage(
    kbId: string,
    params?: ListPaginationParams,
  ): Promise<SyncConnectionListResponse> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections${query}`,
      SyncConnectionListResponseSchema,
      { method: "GET" },
    );
  }

  async createSyncConnection(
    kbId: string,
    input: CreateSyncConnectionInput,
  ): Promise<ExternalSyncConnection> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections`,
      SyncConnectionEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.connection;
  }

  async updateSyncConnection(
    kbId: string,
    connId: string,
    input: UpdateSyncConnectionInput,
  ): Promise<ExternalSyncConnection> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}`,
      SyncConnectionEnvelopeSchema,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.connection;
  }

  async testSyncConnectionAdHoc(
    kbId: string,
    input: TestSyncConnectionInput,
  ): Promise<TestSyncConnectionResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/test`,
      TestSyncConnectionResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async browseSyncResourcesAdHoc(
    kbId: string,
    input: BrowseSyncResourcesInput,
  ): Promise<ExternalResourceItem[]> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/browse`,
      BrowseSyncResourcesResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.items;
  }

  async browseSyncResources(
    kbId: string,
    connId: string,
    parentId?: string,
  ): Promise<ExternalResourceItem[]> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/browse`,
      BrowseSyncResourcesResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parentId ? { parentId } : {}),
      },
    );
    return data.items;
  }

  async testSyncConnection(
    kbId: string,
    connId: string,
  ): Promise<TestSyncConnectionResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/test`,
      TestSyncConnectionResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    );
  }

  async runSyncConnection(
    kbId: string,
    connId: string,
    input: TriggerSyncRunInput = {},
  ): Promise<TriggerSyncRunResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/run`,
      TriggerSyncRunResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async listSyncLogsPage(
    kbId: string,
    connId: string,
    params?: ListPaginationParams,
  ): Promise<SyncRunLogListResponse> {
    const query = buildListQuery(params);
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/logs${query}`,
      SyncRunLogListResponseSchema,
      { method: "GET" },
    );
  }

  async deleteSyncConnection(
    kbId: string,
    connId: string,
  ): Promise<{ deleted: boolean }> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}`,
      DeletedEnvelopeSchema,
      { method: "DELETE" },
    );
  }

  async checkDiffDrift(
    kbId: string,
    input: CheckDiffRequest,
  ): Promise<CheckDiffResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/claims/check-diff`,
      CheckDiffResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  }

  async createProposal(
    kbId: string,
    input: CreateProposalInput,
  ): Promise<KbProposal> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals`,
      ProposalEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.proposal;
  }

  async listProposals(
    kbId: string,
    params?: ListProposalsParams,
  ): Promise<KbProposalListResponse> {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.page !== undefined) query.set("page", String(params.page));
    if (params?.pageSize !== undefined) {
      query.set("pageSize", String(params.pageSize));
    }
    if (params?.sortOrder !== undefined) {
      query.set("sortOrder", params.sortOrder);
    }
    const qs = query.toString();
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals${qs ? `?${qs}` : ""}`,
      KbProposalListResponseSchema,
      { method: "GET" },
    );
  }

  async getProposal(kbId: string, proposalId: string): Promise<KbProposal> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals/${encodeURIComponent(proposalId)}`,
      ProposalEnvelopeSchema,
      { method: "GET" },
    );
    return data.proposal;
  }

  async approveProposal(
    kbId: string,
    proposalId: string,
    input: ReviewProposalInput = {},
  ): Promise<KbProposal> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals/${encodeURIComponent(proposalId)}/approve`,
      ProposalEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.proposal;
  }

  async rejectProposal(
    kbId: string,
    proposalId: string,
    input: ReviewProposalInput = {},
  ): Promise<KbProposal> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals/${encodeURIComponent(proposalId)}/reject`,
      ProposalEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.proposal;
  }

  async lintKb(kbId: string): Promise<KbLintResponse> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/lint`,
      KbLintResponseSchema,
      { method: "GET" },
    );
    return {
      pageCount: data.pageCount,
      warnings: data.warnings,
      wantedPages: data.wantedPages,
    };
  }

  async checkDuplicate(
    kbId: string,
    payload: CheckDuplicatePayload,
  ): Promise<CheckDuplicateResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/check-duplicate`,
      CheckDuplicateResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
  }

  async factSweep(
    kbId: string,
    payload: FactSweepPayload,
  ): Promise<FactSweepResponse> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/facts/sweep`,
      FactSweepResponseSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
  }

  async listFaqs(
    kbId: string,
    params?: ListFaqsParams,
  ): Promise<KbFaqListResponse> {
    const query = new URLSearchParams();
    const q = params?.q?.trim();
    if (q) query.set("q", q);
    if (params?.page !== undefined) query.set("page", String(params.page));
    if (params?.pageSize !== undefined) {
      query.set("pageSize", String(params.pageSize));
    }
    if (params?.enabledOnly !== undefined) {
      query.set("enabledOnly", String(params.enabledOnly));
    }
    const qs = query.toString();
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs${qs ? `?${qs}` : ""}`,
      KbFaqListResponseSchema,
      { method: "GET" },
    );
  }

  async createFaq(kbId: string, input: CreateKbFaqInput): Promise<KbFaq> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs`,
      FaqEnvelopeSchema,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.faq;
  }

  async updateFaq(
    kbId: string,
    faqId: string,
    input: UpdateKbFaqInput,
  ): Promise<KbFaq> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs/${encodeURIComponent(faqId)}`,
      FaqEnvelopeSchema,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
    return data.faq;
  }

  async deleteFaq(kbId: string, faqId: string): Promise<{ deleted: boolean }> {
    return this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs/${encodeURIComponent(faqId)}`,
      DeletedEnvelopeSchema,
      { method: "DELETE" },
    );
  }

  async getWorkspaceUsage(
    workspaceId: string,
    days?: number,
  ): Promise<WorkspaceUsageSummary> {
    const query = new URLSearchParams();
    if (days !== undefined) query.set("days", String(days));
    const qs = query.toString();
    return this.requestJson(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/usage${qs ? `?${qs}` : ""}`,
      WorkspaceUsageSummarySchema,
      { method: "GET" },
    );
  }
}

export type {
  AuthMeResponse,
  AuthStatus,
  CheckDiffResponse,
  CreateKbFaqInput,
  KbCitation,
  KbFaq,
  KbFaqListResponse,
  KbProposal,
  KbProposalListResponse,
  SyncRunLog,
  UpdateKbFaqInput,
  WorkspaceUsageSummary,
};
