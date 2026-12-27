import type {
  AddWorkspaceMemberInput,
  ApiConfig,
  ApiKey,
  AuditLog,
  AuditLogListResponse,
  BrowseSyncResourcesInput,
  BrowseSyncResourcesResponse,
  CompileJob,
  ConnectorPluginManifest,
  CreateApiKeyInput,
  CreateKnowledgeBaseInput,
  CreateSyncConnectionInput,
  CreateWorkspaceInput,
  DataSource,
  DataSourceType,
  ExternalSyncConnection,
  GroundingIssue,
  HealthReadyResponse,
  HealthResponse,
  KbAskMessage,
  KbAskStreamEvent,
  KbCitation,
  KbClaimsResponse,
  KbReadResponse,
  KbSearchMode,
  KbSearchResponse,
  KnowledgeBase,
  OkfExportResponse,
  OkfPage,
  OkfPageSummary,
  PageContentResponse,
  PageDiff,
  PageRevision,
  RbacRole,
  SourceChunkListResponse,
  SyncConnectionListResponse,
  SyncMode,
  SyncRunLogListResponse,
  TestSyncConnectionInput,
  TestSyncConnectionResponse,
  TriggerSyncRunResponse,
  UpdateKnowledgeBaseInput,
  UpdateSyncConnectionInput,
  UpsertPageResponse,
  WikiGraph,
  Workspace,
  WorkspaceDetailResponse,
  WorkspaceMember,
  WorkspaceOverview,
} from "./types";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly traceId?: string;
  readonly details: unknown;

  constructor(
    status: number,
    message: string,
    options?: {
      code?: string;
      requestId?: string;
      traceId?: string;
      details?: unknown;
    },
  ) {
    const tags: string[] = [];
    if (options?.requestId) tags.push(`req: ${options.requestId}`);
    if (options?.traceId) tags.push(`trace: ${options.traceId}`);
    const formatted =
      tags.length > 0 ? `${message} [${tags.join(" | ")}]` : message;
    super(formatted);
    this.name = "ApiClientError";
    this.status = status;
    this.code = options?.code;
    this.requestId = options?.requestId;
    this.traceId = options?.traceId;
    this.details = options?.details;
  }
}

export const ApiError = ApiClientError;

function resolveBaseUrl(config: ApiConfig): string {
  return config.serverUrl.trim().replace(/\/+$/, "");
}

function buildHeaders(
  config: ApiConfig,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const key = config.apiKey.trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
    headers["X-API-Key"] = key;
  }
  return headers;
}

function parseTraceIdFromHeader(
  traceparent?: string | null,
): string | undefined {
  if (!traceparent) return undefined;
  const parts = traceparent.trim().split("-");
  if (parts.length >= 4 && /^[0-9a-f]{32}$/i.test(parts[1])) {
    return parts[1];
  }
  return undefined;
}

function extractErrorInfo(
  payload: unknown,
  fallback: string,
  headerRequestId?: string | null,
  headerTraceparent?: string | null,
): {
  message: string;
  code?: string;
  requestId?: string;
  traceId?: string;
  details?: unknown;
} {
  const defaultReqId = headerRequestId?.trim() || undefined;
  const defaultTraceId = parseTraceIdFromHeader(headerTraceparent);
  if (typeof payload === "string" && payload.trim()) {
    return {
      message: payload.trim(),
      requestId: defaultReqId,
      traceId: defaultTraceId,
    };
  }
  if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    const topReqId =
      typeof rec.requestId === "string" && rec.requestId.trim()
        ? rec.requestId.trim()
        : defaultReqId;
    const topTraceId =
      typeof rec.traceId === "string" && rec.traceId.trim()
        ? rec.traceId.trim()
        : defaultTraceId;
    if (rec.error && typeof rec.error === "object") {
      const nested = rec.error as Record<string, unknown>;
      const message =
        typeof nested.message === "string" && nested.message.trim()
          ? nested.message.trim()
          : fallback;
      const code =
        typeof nested.code === "string" && nested.code.trim()
          ? nested.code.trim()
          : undefined;
      const requestId =
        typeof nested.requestId === "string" && nested.requestId.trim()
          ? nested.requestId.trim()
          : topReqId;
      const traceId =
        typeof nested.traceId === "string" && nested.traceId.trim()
          ? nested.traceId.trim()
          : topTraceId;
      return {
        message,
        code,
        requestId,
        traceId,
        details: nested.details ?? payload,
      };
    }
    if (typeof rec.error === "string" && rec.error.trim()) {
      return {
        message: rec.error.trim(),
        requestId: topReqId,
        traceId: topTraceId,
        details: payload,
      };
    }
    if (typeof rec.message === "string" && rec.message.trim()) {
      return {
        message: rec.message.trim(),
        requestId: topReqId,
        traceId: topTraceId,
        details: payload,
      };
    }
  }
  return {
    message: fallback,
    requestId: defaultReqId,
    traceId: defaultTraceId,
    details: payload,
  };
}

async function requestJson<T>(
  config: ApiConfig,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${resolveBaseUrl(config)}${path}`;
  const isFormData = init.body instanceof FormData;
  const baseHeaders = buildHeaders(
    config,
    isFormData || !init.body
      ? undefined
      : { "Content-Type": "application/json" },
  );
  const response = await fetch(url, {
    ...init,
    headers: {
      ...baseHeaders,
      ...(init.headers as Record<string, string> | undefined),
    },
  });

  const text = await response.text();
  let parsed: unknown = undefined;
  if (text) {
    const contentType = response.headers.get("content-type") ?? "";
    if (
      contentType.includes("application/json") ||
      text.startsWith("{") ||
      text.startsWith("[")
    ) {
      parsed = JSON.parse(text) as unknown;
    } else {
      parsed = text;
    }
  }

  if (!response.ok) {
    const info = extractErrorInfo(
      parsed,
      `Request failed (${response.status})`,
      response.headers.get("x-request-id"),
      response.headers.get("traceparent"),
    );
    throw new ApiClientError(response.status, info.message, {
      code: info.code,
      requestId: info.requestId,
      traceId: info.traceId,
      details: info.details,
    });
  }

  return parsed as T;
}

export async function checkHealth(config: ApiConfig): Promise<HealthResponse> {
  return requestJson<HealthResponse>(config, "/health");
}

export async function getHealthReady(
  config: ApiConfig,
): Promise<HealthReadyResponse> {
  const url = `${resolveBaseUrl(config)}/health/ready`;
  const response = await fetch(url, { headers: buildHeaders(config) });
  const text = await response.text();
  let parsed: unknown = undefined;
  if (
    text &&
    (text.startsWith("{") ||
      (response.headers.get("content-type") ?? "").includes("application/json"))
  ) {
    parsed = JSON.parse(text) as unknown;
  }

  if (
    parsed &&
    typeof parsed === "object" &&
    "status" in parsed &&
    (response.ok || response.status === 503)
  ) {
    return parsed as HealthReadyResponse;
  }

  if (response.status === 404) {
    const fallback = await checkHealth(config);
    const storageMode =
      fallback.storageMode === "postgres" || fallback.storageMode === "sqlite"
        ? fallback.storageMode
        : undefined;
    return {
      status: fallback.status === "ok" ? "ok" : "degraded",
      runtime: fallback.runtime,
      storageMode,
      version: fallback.version,
    };
  }

  const info = extractErrorInfo(
    parsed ?? text,
    `Health probe failed (${response.status})`,
    response.headers.get("x-request-id"),
    response.headers.get("traceparent"),
  );
  throw new ApiClientError(response.status, info.message, {
    code: info.code,
    requestId: info.requestId,
    traceId: info.traceId,
    details: info.details,
  });
}

export async function listAuditLogs(
  config: ApiConfig,
  workspaceId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<AuditLogListResponse> {
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 25;
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  }).toString();
  const data = await requestJson<AuditLogListResponse | AuditLog[]>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/audit-logs?${query}`,
  );
  if (Array.isArray(data)) {
    return { logs: data };
  }
  return {
    logs: data.logs ?? [],
    pagination: data.pagination,
  };
}

export async function listWorkspaces(config: ApiConfig): Promise<Workspace[]> {
  const data = await requestJson<{ workspaces?: Workspace[] } | Workspace[]>(
    config,
    "/api/v1/workspaces",
  );
  return Array.isArray(data) ? data : (data.workspaces ?? []);
}

export async function createWorkspace(
  config: ApiConfig,
  input: CreateWorkspaceInput,
): Promise<Workspace> {
  const data = await requestJson<
    { workspace?: Workspace } & Partial<Workspace>
  >(config, "/api/v1/workspaces", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.workspace ?? (data as Workspace);
}

export async function getWorkspaceOverview(
  config: ApiConfig,
  workspaceId: string,
): Promise<WorkspaceOverview> {
  try {
    return await requestJson<WorkspaceOverview>(
      config,
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/overview`,
    );
  } catch (err) {
    if (err instanceof ApiClientError && err.status === 404) {
      const [detail, kbs, keys] = await Promise.all([
        getWorkspaceWithMembers(config, workspaceId),
        listKbs(config, workspaceId),
        listApiKeys(config, workspaceId).catch(() => []),
      ]);
      const enriched = kbs.map((kb) => ({
        ...kb,
        stats: {
          pageCount: kb.pageCount ?? 0,
          sourceCount: 0,
          claimIssueCount: 0,
          lastJobStatus: null,
          lastCompiledAt: null,
        },
      }));
      return {
        workspace: detail.workspace,
        summary: {
          kbCount: enriched.length,
          totalSources: 0,
          totalPages: enriched.reduce((sum, k) => sum + k.stats.pageCount, 0),
          totalClaimIssues: 0,
          memberCount: detail.members.length,
          apiKeyCount: keys.length,
        },
        kbs: enriched,
      };
    }
    throw err;
  }
}

export async function getWorkspaceWithMembers(
  config: ApiConfig,
  workspaceId: string,
): Promise<WorkspaceDetailResponse> {
  return requestJson<WorkspaceDetailResponse>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,
  );
}

export async function addWorkspaceMember(
  config: ApiConfig,
  workspaceId: string,
  input: AddWorkspaceMemberInput,
): Promise<WorkspaceMember> {
  const data = await requestJson<
    { member?: WorkspaceMember } & Partial<WorkspaceMember>
  >(config, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.member ?? (data as WorkspaceMember);
}

export async function updateWorkspaceMemberRole(
  config: ApiConfig,
  workspaceId: string,
  memberId: string,
  role: RbacRole,
): Promise<WorkspaceMember> {
  const data = await requestJson<
    { member?: WorkspaceMember } & Partial<WorkspaceMember>
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    },
  );
  return data.member ?? (data as WorkspaceMember);
}

export async function removeWorkspaceMember(
  config: ApiConfig,
  workspaceId: string,
  memberId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberId)}`,
    { method: "DELETE" },
  );
}

export async function listApiKeys(
  config: ApiConfig,
  workspaceId: string,
): Promise<ApiKey[]> {
  const data = await requestJson<{ apiKeys?: ApiKey[] } | ApiKey[]>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`,
  );
  return Array.isArray(data) ? data : (data.apiKeys ?? []);
}

export async function createApiKey(
  config: ApiConfig,
  workspaceId: string,
  input: CreateApiKeyInput,
): Promise<{ apiKey: ApiKey; secretKey: string }> {
  const data = await requestJson<{
    apiKey: ApiKey;
    secretKey?: string;
    key?: string;
  }>(config, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return {
    apiKey: data.apiKey,
    secretKey: data.secretKey ?? data.key ?? "",
  };
}

export async function deleteApiKey(
  config: ApiConfig,
  workspaceId: string,
  keyId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys/${encodeURIComponent(keyId)}`,
    { method: "DELETE" },
  );
}

export async function listKbs(
  config: ApiConfig,
  workspaceId: string,
): Promise<KnowledgeBase[]> {
  const data = await requestJson<{ kbs?: KnowledgeBase[] } | KnowledgeBase[]>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/kbs`,
  );
  return Array.isArray(data) ? data : (data.kbs ?? []);
}

export async function createKb(
  config: ApiConfig,
  workspaceId: string,
  input: CreateKnowledgeBaseInput,
): Promise<KnowledgeBase> {
  const data = await requestJson<
    { kb?: KnowledgeBase } & Partial<KnowledgeBase>
  >(config, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/kbs`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.kb ?? (data as KnowledgeBase);
}

export async function updateKb(
  config: ApiConfig,
  kbId: string,
  input: UpdateKnowledgeBaseInput,
): Promise<KnowledgeBase> {
  const data = await requestJson<
    { kb?: KnowledgeBase } & Partial<KnowledgeBase>
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return data.kb ?? (data as KnowledgeBase);
}

export async function deleteKb(config: ApiConfig, kbId: string): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}`,
    { method: "DELETE" },
  );
}

export async function listPages(
  config: ApiConfig,
  kbId: string,
): Promise<OkfPageSummary[]> {
  const data = await requestJson<
    { pages?: OkfPageSummary[] } | OkfPageSummary[]
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/pages`);
  return Array.isArray(data) ? data : (data.pages ?? []);
}

export async function getPageContent(
  config: ApiConfig,
  kbId: string,
  pagePath: string,
): Promise<PageContentResponse> {
  const query = new URLSearchParams({ path: pagePath }).toString();
  return requestJson<PageContentResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content?${query}`,
  );
}

export async function savePageContent(
  config: ApiConfig,
  kbId: string,
  input: { path: string; markdown: string; commitMessage?: string },
): Promise<UpsertPageResponse> {
  return requestJson<UpsertPageResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
}

export async function deletePage(
  config: ApiConfig,
  kbId: string,
  pagePath: string,
): Promise<void> {
  const query = new URLSearchParams({ path: pagePath }).toString();
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content?${query}`,
    { method: "DELETE" },
  );
}

export async function getPageHistory(
  config: ApiConfig,
  kbId: string,
  pagePath: string,
): Promise<PageRevision[]> {
  const query = new URLSearchParams({ path: pagePath }).toString();
  const data = await requestJson<
    { revisions?: PageRevision[] } | PageRevision[]
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/history?${query}`);
  return Array.isArray(data) ? data : (data.revisions ?? []);
}

export async function getPageDiff(
  config: ApiConfig,
  kbId: string,
  pagePath: string,
  fromSha: string,
  toSha: string,
): Promise<PageDiff> {
  const query = new URLSearchParams({
    path: pagePath,
    from: fromSha,
    to: toSha,
  }).toString();
  const data = await requestJson<{ diff?: PageDiff } & Partial<PageDiff>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/diff?${query}`,
  );
  return data.diff ?? (data as PageDiff);
}

export async function rollbackPage(
  config: ApiConfig,
  kbId: string,
  pagePath: string,
  sha: string,
  message?: string,
): Promise<OkfPage> {
  const data = await requestJson<{ page?: OkfPage } & Partial<OkfPage>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/rollback`,
    {
      method: "POST",
      body: JSON.stringify({
        path: pagePath,
        targetSha: sha,
        revisionSha: sha,
        message,
      }),
    },
  );
  return data.page ?? (data as OkfPage);
}

export async function getGraph(
  config: ApiConfig,
  kbId: string,
): Promise<WikiGraph> {
  return requestJson<WikiGraph>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/graph`,
  );
}

export async function getClaims(
  config: ApiConfig,
  kbId: string,
): Promise<KbClaimsResponse> {
  return requestJson<KbClaimsResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/claims`,
  );
}

export async function exportOkf(
  config: ApiConfig,
  kbId: string,
): Promise<OkfExportResponse> {
  return requestJson<OkfExportResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/export/okf`,
  );
}

export async function listSources(
  config: ApiConfig,
  kbId: string,
): Promise<DataSource[]> {
  const data = await requestJson<{ sources?: DataSource[] } | DataSource[]>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sources`,
  );
  return Array.isArray(data) ? data : (data.sources ?? []);
}

export async function listSourceChunks(
  config: ApiConfig,
  kbId: string,
  sourceId: string,
  options: { page?: number; pageSize?: number; q?: string } = {},
): Promise<SourceChunkListResponse> {
  const params = new URLSearchParams();
  if (options.page !== undefined) params.set("page", String(options.page));
  if (options.pageSize !== undefined) {
    params.set("pageSize", String(options.pageSize));
  }
  if (options.q?.trim()) params.set("q", options.q.trim());
  const qs = params.toString();
  return requestJson<SourceChunkListResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sources/${encodeURIComponent(sourceId)}/chunks${qs ? `?${qs}` : ""}`,
  );
}

export async function uploadSourceFile(
  config: ApiConfig,
  kbId: string,
  file: File,
  name?: string,
): Promise<DataSource> {
  const form = new FormData();
  form.append("file", file);
  if (name?.trim()) form.append("name", name.trim());
  const data = await requestJson<{ source?: DataSource } & Partial<DataSource>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sources`,
    {
      method: "POST",
      body: form,
    },
  );
  return data.source ?? (data as DataSource);
}

export interface CreateSourceJsonPayload {
  type: DataSourceType;
  name: string;
  uri?: string;
  content?: string;
  filename?: string;
  mimeType?: string;
  url?: string;
  repoUrl?: string;
  config?: Record<string, unknown>;
}

export async function createSourceJson(
  config: ApiConfig,
  kbId: string,
  payload: CreateSourceJsonPayload,
): Promise<DataSource> {
  const data = await requestJson<{ source?: DataSource } & Partial<DataSource>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sources`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return data.source ?? (data as DataSource);
}

export async function syncSource(
  config: ApiConfig,
  kbId: string,
  sourceId: string,
): Promise<{ source: DataSource; driftIssues?: GroundingIssue[] }> {
  return requestJson<{ source: DataSource; driftIssues?: GroundingIssue[] }>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sources/${encodeURIComponent(sourceId)}/sync`,
    { method: "POST" },
  );
}

export async function deleteSource(
  config: ApiConfig,
  kbId: string,
  sourceId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sources/${encodeURIComponent(sourceId)}`,
    { method: "DELETE" },
  );
}

export async function triggerCompile(
  config: ApiConfig,
  kbId: string,
  input: { mode: "full" | "incremental"; language?: string },
): Promise<CompileJob> {
  const data = await requestJson<{ job?: CompileJob } & Partial<CompileJob>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/compile`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.job ?? (data as CompileJob);
}

export async function listJobs(
  config: ApiConfig,
  kbId: string,
): Promise<CompileJob[]> {
  const data = await requestJson<{ jobs?: CompileJob[] } | CompileJob[]>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/jobs`,
  );
  return Array.isArray(data) ? data : (data.jobs ?? []);
}

export async function getJob(
  config: ApiConfig,
  jobId: string,
): Promise<CompileJob> {
  const data = await requestJson<{ job?: CompileJob } & Partial<CompileJob>>(
    config,
    `/api/v1/jobs/${encodeURIComponent(jobId)}`,
  );
  return data.job ?? (data as CompileJob);
}

export async function searchKb(
  config: ApiConfig,
  input: {
    query: string;
    workspaceId?: string;
    kbId?: string;
    limit?: number;
    mode: KbSearchMode;
  },
): Promise<KbSearchResponse> {
  const body: Record<string, unknown> = {
    query: input.query,
    mode: input.mode,
    limit: input.limit ?? 10,
  };
  if (input.workspaceId) body.workspaceId = input.workspaceId;
  if (input.kbId) {
    body.kbId = input.kbId;
    body.kbIds = [input.kbId];
  }
  return requestJson<KbSearchResponse>(config, "/api/v1/search", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function readKbSections(
  config: ApiConfig,
  input: {
    kbId: string;
    page: string;
    sections: string[];
    includeProvenance?: boolean;
  },
): Promise<KbReadResponse> {
  return requestJson<KbReadResponse>(config, "/api/v1/read", {
    method: "POST",
    body: JSON.stringify({
      ...input,
      includeProvenance: input.includeProvenance ?? true,
    }),
  });
}

function parseSseDataBlock(block: string): KbAskStreamEvent | null {
  const dataLines = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart());
  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n").trim();
  if (!raw || raw === "[DONE]") return null;
  return JSON.parse(raw) as KbAskStreamEvent;
}

export async function streamAsk(
  config: ApiConfig,
  input: {
    kbId?: string;
    kbIds?: string[];
    workspaceId?: string;
    question: string;
    conversationHistory?: KbAskMessage[];
  },
  onEvent: (event: KbAskStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const url = `${resolveBaseUrl(config)}/api/v1/ask`;
  const effectiveKbIds =
    input.kbIds && input.kbIds.length > 0
      ? input.kbIds
      : input.kbId
        ? [input.kbId]
        : undefined;
  const payload: Record<string, unknown> = {
    workspaceId: input.workspaceId,
    question: input.question,
    stream: true,
    conversationHistory: input.conversationHistory,
  };
  if (effectiveKbIds && effectiveKbIds.length === 1) {
    payload.kbId = effectiveKbIds[0];
    payload.kbIds = effectiveKbIds;
  } else if (effectiveKbIds && effectiveKbIds.length > 1) {
    payload.kbIds = effectiveKbIds;
  }
  const response = await fetch(url, {
    method: "POST",
    signal,
    headers: buildHeaders(config, {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    }),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const text = await response.text();
    let parsed: unknown = text;
    if (text.startsWith("{")) parsed = JSON.parse(text) as unknown;
    const info = extractErrorInfo(
      parsed,
      `Ask request failed (${response.status})`,
      response.headers.get("x-request-id"),
      response.headers.get("traceparent"),
    );
    throw new ApiClientError(response.status, info.message, {
      code: info.code,
      requestId: info.requestId,
      traceId: info.traceId,
      details: info.details,
    });
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json") || !response.body) {
    const json = (await response.json()) as {
      answer?: string;
      citations?: KbCitation[];
      mode?: "claude-agent-sdk" | "extractive-fallback";
      toolCalls?: Array<{
        tool: string;
        input: Record<string, unknown>;
        summary?: string;
      }>;
    };
    if (Array.isArray(json.toolCalls)) {
      json.toolCalls.forEach((call) => {
        onEvent({ type: "tool_call", tool: call.tool, input: call.input });
        if (call.summary) {
          onEvent({
            type: "tool_result",
            tool: call.tool,
            summary: call.summary,
          });
        }
      });
    }
    if (json.answer) onEvent({ type: "delta", text: json.answer });
    if (json.citations?.length) {
      onEvent({ type: "citations", citations: json.citations });
    }
    onEvent({
      type: "done",
      answer: json.answer ?? "",
      citations: json.citations ?? [],
      mode: json.mode ?? "extractive-fallback",
    });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const event = parseSseDataBlock(part);
      if (event) onEvent(event);
    }
  }

  const trailing = buffer + decoder.decode();
  if (trailing.trim()) {
    const event = parseSseDataBlock(trailing);
    if (event) onEvent(event);
  }
}

export async function listConnectorPlugins(
  config: ApiConfig,
): Promise<ConnectorPluginManifest[]> {
  const data = await requestJson<
    { plugins?: ConnectorPluginManifest[] } | ConnectorPluginManifest[]
  >(config, "/api/v1/connectors/plugins");
  return Array.isArray(data) ? data : (data.plugins ?? []);
}

export async function listSyncConnections(
  config: ApiConfig,
  kbId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<SyncConnectionListResponse> {
  const params = new URLSearchParams();
  if (options.page !== undefined) params.set("page", String(options.page));
  if (options.pageSize !== undefined) {
    params.set("pageSize", String(options.pageSize));
  }
  const qs = params.toString();
  const data = await requestJson<
    SyncConnectionListResponse | ExternalSyncConnection[]
  >(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections${qs ? `?${qs}` : ""}`,
  );
  if (Array.isArray(data)) {
    return { connections: data };
  }
  return {
    connections: data.connections ?? [],
    pagination: data.pagination,
  };
}

export async function createSyncConnection(
  config: ApiConfig,
  kbId: string,
  input: CreateSyncConnectionInput,
): Promise<ExternalSyncConnection> {
  const data = await requestJson<
    { connection?: ExternalSyncConnection } & Partial<ExternalSyncConnection>
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.connection ?? (data as ExternalSyncConnection);
}

export async function updateSyncConnection(
  config: ApiConfig,
  kbId: string,
  connId: string,
  input: UpdateSyncConnectionInput,
): Promise<ExternalSyncConnection> {
  const data = await requestJson<
    { connection?: ExternalSyncConnection } & Partial<ExternalSyncConnection>
  >(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.connection ?? (data as ExternalSyncConnection);
}

export async function deleteSyncConnection(
  config: ApiConfig,
  kbId: string,
  connId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}`,
    { method: "DELETE" },
  );
}

export async function testSyncConnectionDraft(
  config: ApiConfig,
  kbId: string,
  input: TestSyncConnectionInput,
): Promise<TestSyncConnectionResponse> {
  return requestJson<TestSyncConnectionResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/test`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function testSyncConnection(
  config: ApiConfig,
  kbId: string,
  connId: string,
): Promise<TestSyncConnectionResponse> {
  return requestJson<TestSyncConnectionResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/test`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export async function browseSyncResources(
  config: ApiConfig,
  kbId: string,
  input: BrowseSyncResourcesInput,
): Promise<BrowseSyncResourcesResponse> {
  return requestJson<BrowseSyncResourcesResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/browse`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function runSyncConnection(
  config: ApiConfig,
  kbId: string,
  connId: string,
  mode?: SyncMode,
): Promise<TriggerSyncRunResponse> {
  return requestJson<TriggerSyncRunResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/run`,
    {
      method: "POST",
      body: JSON.stringify(mode ? { syncMode: mode } : {}),
    },
  );
}

export async function listSyncLogs(
  config: ApiConfig,
  kbId: string,
  connId: string,
  options: { page?: number; pageSize?: number } = {},
): Promise<SyncRunLogListResponse> {
  const params = new URLSearchParams();
  if (options.page !== undefined) params.set("page", String(options.page));
  if (options.pageSize !== undefined) {
    params.set("pageSize", String(options.pageSize));
  }
  const qs = params.toString();
  const data = await requestJson<SyncRunLogListResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections/${encodeURIComponent(connId)}/logs${qs ? `?${qs}` : ""}`,
  );
  return {
    logs: data.logs ?? [],
    pagination: data.pagination,
  };
}
