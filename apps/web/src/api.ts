import type {
  AddWorkspaceMemberInput,
  ApiConfig,
  ApiKey,
  AuditLog,
  AuditLogListResponse,
  BrowseSyncResourcesInput,
  BrowseSyncResourcesResponse,
  ClaimOperation,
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
  PaginationMeta,
  RbacRole,
  ReconcilePageClaimsResponse,
  SourceChunkListResponse,
  SyncConnectionListResponse,
  SyncMode,
  SyncRunLogListResponse,
  TestSyncConnectionInput,
  TestSyncConnectionResponse,
  TriggerCompileOptions,
  TriggerSyncRunResponse,
  UpdateKnowledgeBaseInput,
  UpdateSyncConnectionInput,
  UpsertPageResponse,
  VerifyPageResponse,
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

const MAX_ETAG_ENTRIES = 200;
const SHORT_DEDUP_TTL_MS = 1200;
const MAX_AUTO_PAGES = 50;
const DEFAULT_FETCH_PAGE_SIZE = 100;

const etagCache = new Map<string, { etag: string; data: unknown }>();
const inflightGets = new Map<string, Promise<unknown>>();
const recentGets = new Map<string, { expiresAt: number; data: unknown }>();

function generateIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `okf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function setEtagCache(key: string, etag: string, data: unknown): void {
  if (etagCache.has(key)) etagCache.delete(key);
  etagCache.set(key, { etag, data });
  if (etagCache.size > MAX_ETAG_ENTRIES) {
    const oldest = etagCache.keys().next().value;
    if (oldest !== undefined) etagCache.delete(oldest);
  }
}

function shouldUseShortCache(path: string): boolean {
  return !path.startsWith("/api/v1/jobs/") && !path.startsWith("/health");
}

async function requestJson<T>(
  config: ApiConfig,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const url = `${resolveBaseUrl(config)}${path}`;
  const method = (init.method ?? "GET").toUpperCase();
  const isGet = method === "GET";
  const cacheKey = `${url}\0${config.apiKey.trim()}`;

  if (!isGet) {
    recentGets.clear();
  }

  if (isGet && !init.signal) {
    const inflight = inflightGets.get(cacheKey);
    if (inflight) {
      return inflight as Promise<T>;
    }
    if (shouldUseShortCache(path)) {
      const recent = recentGets.get(cacheKey);
      if (recent && recent.expiresAt > Date.now()) {
        return recent.data as T;
      }
      if (recent) recentGets.delete(cacheKey);
    }
  }

  const execute = async (): Promise<T> => {
    const isFormData = init.body instanceof FormData;
    const baseHeaders = buildHeaders(
      config,
      isFormData || !init.body
        ? undefined
        : { "Content-Type": "application/json" },
    );
    const mergedHeaders: Record<string, string> = {
      ...baseHeaders,
      ...(init.headers as Record<string, string> | undefined),
    };
    const cachedEtag = isGet ? etagCache.get(cacheKey) : undefined;
    if (cachedEtag && !mergedHeaders["If-None-Match"]) {
      mergedHeaders["If-None-Match"] = cachedEtag.etag;
    }

    const response = await fetch(url, {
      ...init,
      headers: mergedHeaders,
    });

    if (response.status === 304 && cachedEtag) {
      if (isGet && shouldUseShortCache(path)) {
        recentGets.set(cacheKey, {
          expiresAt: Date.now() + SHORT_DEDUP_TTL_MS,
          data: cachedEtag.data,
        });
      }
      return cachedEtag.data as T;
    }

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

    if (isGet) {
      const responseEtag = response.headers.get("etag");
      if (responseEtag) {
        setEtagCache(cacheKey, responseEtag, parsed);
      }
      if (shouldUseShortCache(path)) {
        recentGets.set(cacheKey, {
          expiresAt: Date.now() + SHORT_DEDUP_TTL_MS,
          data: parsed,
        });
      }
    }

    return parsed as T;
  };

  if (isGet && !init.signal) {
    const promise = execute().finally(() => {
      inflightGets.delete(cacheKey);
    });
    inflightGets.set(cacheKey, promise);
    return promise;
  }

  return execute();
}

function appendPaginationParams(
  basePath: string,
  page: number,
  pageSize: number,
): string {
  const sep = basePath.includes("?") ? "&" : "?";
  return `${basePath}${sep}page=${page}&pageSize=${pageSize}`;
}

async function fetchAllPages<T, R extends { pagination?: PaginationMeta }>(
  config: ApiConfig,
  basePath: string,
  extract: (payload: R | T[]) => {
    items: T[];
    pagination?: PaginationMeta;
  },
): Promise<T[]> {
  const collected: T[] = [];
  for (let page = 1; page <= MAX_AUTO_PAGES; page += 1) {
    const data = await requestJson<R | T[]>(
      config,
      appendPaginationParams(basePath, page, DEFAULT_FETCH_PAGE_SIZE),
    );
    const { items, pagination } = extract(data);
    collected.push(...items);
    const hasMore = Boolean(pagination?.hasNext || pagination?.hasMore);
    if (!hasMore || items.length === 0) {
      break;
    }
  }
  return collected;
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
  return fetchAllPages<
    Workspace,
    { workspaces?: Workspace[]; pagination?: PaginationMeta }
  >(config, "/api/v1/workspaces", (data) =>
    Array.isArray(data)
      ? { items: data }
      : { items: data.workspaces ?? [], pagination: data.pagination },
  );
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
  return fetchAllPages<
    ApiKey,
    { apiKeys?: ApiKey[]; pagination?: PaginationMeta }
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/api-keys`,
    (data) =>
      Array.isArray(data)
        ? { items: data }
        : { items: data.apiKeys ?? [], pagination: data.pagination },
  );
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
  return fetchAllPages<
    KnowledgeBase,
    { kbs?: KnowledgeBase[]; pagination?: PaginationMeta }
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/kbs`,
    (data) =>
      Array.isArray(data)
        ? { items: data }
        : { items: data.kbs ?? [], pagination: data.pagination },
  );
}

export async function createKb(
  config: ApiConfig,
  workspaceId: string,
  input: CreateKnowledgeBaseInput,
  idempotencyKey?: string,
): Promise<KnowledgeBase> {
  const data = await requestJson<
    { kb?: KnowledgeBase } & Partial<KnowledgeBase>
  >(config, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/kbs`, {
    method: "POST",
    headers: {
      "Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
    },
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
  return fetchAllPages<
    OkfPageSummary,
    { pages?: OkfPageSummary[]; pagination?: PaginationMeta }
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/pages`, (data) =>
    Array.isArray(data)
      ? { items: data }
      : { items: data.pages ?? [], pagination: data.pagination },
  );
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
  input: {
    path: string;
    markdown: string;
    commitMessage?: string;
    expectedVersionHash?: string;
  },
): Promise<UpsertPageResponse> {
  const headers: Record<string, string> = {};
  if (input.expectedVersionHash) {
    headers["If-Match"] = `"${input.expectedVersionHash}"`;
  }
  return requestJson<UpsertPageResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/content`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify(input),
    },
  );
}

export async function verifyPage(
  config: ApiConfig,
  kbId: string,
  input: { path: string; note?: string },
): Promise<VerifyPageResponse> {
  return requestJson<VerifyPageResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/verify`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function reconcilePageClaims(
  config: ApiConfig,
  kbId: string,
  input: { path: string; operations: ClaimOperation[] },
): Promise<ReconcilePageClaimsResponse> {
  return requestJson<ReconcilePageClaimsResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/claims`,
    {
      method: "POST",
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
  return fetchAllPages<
    DataSource,
    { sources?: DataSource[]; pagination?: PaginationMeta }
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/sources`, (data) =>
    Array.isArray(data)
      ? { items: data }
      : { items: data.sources ?? [], pagination: data.pagination },
  );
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
  input: TriggerCompileOptions,
  idempotencyKey?: string,
): Promise<CompileJob> {
  const data = await requestJson<{ job?: CompileJob } & Partial<CompileJob>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/compile`,
    {
      method: "POST",
      headers: {
        "Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
      },
      body: JSON.stringify(input),
    },
  );
  return data.job ?? (data as CompileJob);
}

export async function listJobs(
  config: ApiConfig,
  kbId: string,
): Promise<CompileJob[]> {
  return fetchAllPages<
    CompileJob,
    { jobs?: CompileJob[]; pagination?: PaginationMeta }
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/jobs`, (data) =>
    Array.isArray(data)
      ? { items: data }
      : { items: data.jobs ?? [], pagination: data.pagination },
  );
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
    signal?: AbortSignal;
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
    signal: input.signal,
  });
}

export async function readKbSections(
  config: ApiConfig,
  input: {
    kbId: string;
    page: string;
    sections: string[];
    includeProvenance?: boolean;
    signal?: AbortSignal;
  },
): Promise<KbReadResponse> {
  const { signal, ...payload } = input;
  return requestJson<KbReadResponse>(config, "/api/v1/read", {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      includeProvenance: payload.includeProvenance ?? true,
    }),
    signal,
  });
}

export function getChatEndpointConfig(config: ApiConfig): {
  api: string;
  headers: Record<string, string>;
} {
  return {
    api: `${resolveBaseUrl(config)}/api/v1/chat`,
    headers: buildHeaders(config),
  };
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
  idempotencyKey?: string,
): Promise<ExternalSyncConnection> {
  const data = await requestJson<
    { connection?: ExternalSyncConnection } & Partial<ExternalSyncConnection>
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/sync-connections`, {
    method: "POST",
    headers: {
      "Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
    },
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
