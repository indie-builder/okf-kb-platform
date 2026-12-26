import {
  ClaimSchema,
  CompileJobSchema,
  ConnectorPluginListResponseSchema,
  DataSourceSchema,
  ExternalSyncConnectionSchema,
  GroundingIssueSchema,
  KbReadResponseSchema,
  KbSearchResponseSchema,
  KnowledgeBaseSchema,
  OkfPageSummarySchema,
  PageClaimsSchema,
  RbacRoleSchema,
  SyncConnectionListResponseSchema,
  SyncRunLogListResponseSchema,
  SyncRunLogSchema,
  TestSyncConnectionResponseSchema,
  WorkspaceSchema,
  type Claim,
  type CompileJob,
  type ConnectorPluginManifest,
  type CreateDataSourceInput,
  type CreateKnowledgeBaseInput,
  type CreateSyncConnectionInput,
  type CreateWorkspaceInput,
  type DataSource,
  type ExternalSyncConnection,
  type GroundingIssue,
  type KbAskStreamEvent,
  type KbCitation,
  type KbReadRequest,
  type KbReadResponse,
  type KbSearchMode,
  type KbSearchResponse,
  type KnowledgeBase,
  type OkfPageSummary,
  type SyncConnectionListResponse,
  type SyncRunLog,
  type SyncRunLogListResponse,
  type TestSyncConnectionResponse,
  type TriggerSyncRunInput,
  type Workspace,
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
});

export type HealthCheckStatus = z.infer<typeof HealthCheckStatusSchema>;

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
  }),
});

export type HealthReadyResponse = z.infer<typeof HealthReadyResponseSchema>;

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
  private readonly apiKey: string;
  private readonly timeoutMs?: number;

  constructor(
    config: Pick<CliConfig, "serverUrl" | "apiKey">,
    options?: { timeoutMs?: number },
  ) {
    this.serverUrl = config.serverUrl.replace(/\/+$/u, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = options?.timeoutMs;
  }

  private effectiveTimeoutMs(): number | undefined {
    return this.timeoutMs ?? getDefaultRequestTimeoutMs();
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      ...extra,
    };
  }

  private async fetchEndpoint(
    endpoint: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const url = `${this.serverUrl}${endpoint}`;
    const timeoutMs = this.effectiveTimeoutMs();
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
  ): Promise<Response> {
    const response = await this.fetchEndpoint(endpoint, init);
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
    const data = await this.listWorkspacesPage();
    return data.workspaces;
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
    const data = await this.listKbsPage(workspaceId);
    return data.kbs;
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

  async askJson(input: AskPayload): Promise<AskJsonResponse> {
    return this.requestJson("/api/v1/ask", AskJsonResponseSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, stream: false }),
    });
  }

  async *askStream(input: AskPayload): AsyncGenerator<KbAskStreamEvent> {
    const response = await this.requestRaw("/api/v1/ask", {
      method: "POST",
      headers: this.headers({
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      }),
      body: JSON.stringify({ ...input, stream: true }),
    });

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

  async listPages(kbId: string): Promise<OkfPageSummary[]> {
    const data = await this.requestJson(
      `/api/v1/kbs/${encodeURIComponent(kbId)}/pages`,
      PagesEnvelopeSchema,
      { method: "GET" },
    );
    return data.pages;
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
}

export type { KbCitation, SyncRunLog };
