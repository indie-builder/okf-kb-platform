import type {
  AcceptInvitationInput,
  AcceptInvitationResponse,
  AddWorkspaceMemberInput,
  ApiConfig,
  ApiKey,
  AuditLog,
  AuditLogListResponse,
  AuthMeResponse,
  AuthStatus,
  BrowseSyncResourcesInput,
  BrowseSyncResourcesResponse,
  ChangePasswordInput,
  ChatFeedback,
  ChatFeedbackRating,
  ChatGovernanceStatus,
  ChatSession,
  ChatSessionDetailResponse,
  ChatSessionListResponse,
  CheckDuplicatePagesInput,
  CheckDuplicatePagesResponse,
  ClaimOperation,
  CompileJob,
  ConnectorPluginManifest,
  CreateApiKeyInput,
  CreateChatSessionInput,
  CreateInvitationResponse,
  CreateKbFaqFromFeedbackInput,
  CreateKbFaqInput,
  CreateKnowledgeBaseInput,
  CreateSyncConnectionInput,
  CreateWorkspaceInput,
  CreateWorkspaceInvitationInput,
  DataSource,
  DataSourceType,
  ExternalSyncConnection,
  FactSweepInput,
  FactSweepResponse,
  GroundingIssue,
  HealthReadyResponse,
  HealthResponse,
  ImportChatSessionsInput,
  ImportChatSessionsResponse,
  ImportOkfBundleInput,
  ImportOkfBundleResponse,
  InvitationPreviewResponse,
  KbClaimsResponse,
  KbFaq,
  KbFaqListResponse,
  KbFeedbackListResponse,
  KbProposal,
  KbProposalListResponse,
  KbProposalStatus,
  KbQaProfileResponse,
  KbReadResponse,
  KbReindexResult,
  KbSearchMode,
  KbSearchResponse,
  KnowledgeBase,
  LoginInput,
  LoginResponse,
  MoveOkfPageInput,
  MoveOkfPageResponse,
  OkfExportResponse,
  OkfLintReportResponse,
  OkfPage,
  OkfPageSummary,
  PageContentResponse,
  PageDiff,
  PageRevision,
  PaginationMeta,
  RbacRole,
  ReconcilePageClaimsResponse,
  RegisterInput,
  RegisterResponse,
  ReviewProposalInput,
  ServerCapabilities,
  SessionInfo,
  SetupInput,
  SetupResponse,
  ShareChatSessionInput,
  ShareChatSessionResponse,
  SharedChatSessionResponse,
  SourceChunkListResponse,
  SubmitChatFeedbackInput,
  SyncConnectionListResponse,
  SyncMode,
  SyncRunLogListResponse,
  TestSyncConnectionInput,
  TestSyncConnectionResponse,
  TransferOwnershipInput,
  TriggerCompileOptions,
  TriggerSyncRunResponse,
  UpdateChatFeedbackGovernanceInput,
  UpdateChatSessionInput,
  UpdateKbFaqInput,
  UpdateKnowledgeBaseInput,
  UpdateProfileInput,
  UpdateSyncConnectionInput,
  UpdateWorkspaceInput,
  UpsertPageResponse,
  User,
  VerifyPageResponse,
  WikiGraph,
  Workspace,
  WorkspaceDetailResponse,
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceOverview,
  WorkspaceUsageSummary,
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

type UnauthorizedHandler = () => void;
const unauthorizedHandlers = new Set<UnauthorizedHandler>();

export function onApiUnauthorized(handler: UnauthorizedHandler): () => void {
  unauthorizedHandlers.add(handler);
  return () => {
    unauthorizedHandlers.delete(handler);
  };
}

export function clearApiCaches(): void {
  etagCache.clear();
  recentGets.clear();
  inflightGets.clear();
}

function isSelfHandledAuthPath(path: string): boolean {
  return (
    path === "/api/v1/auth/status" ||
    path === "/api/v1/auth/me" ||
    path === "/api/v1/auth/login" ||
    path === "/api/v1/auth/register" ||
    path === "/api/v1/auth/setup" ||
    path.startsWith("/api/v1/auth/invitations/")
  );
}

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
  return (
    !path.startsWith("/api/v1/jobs/") &&
    !path.startsWith("/health") &&
    !path.startsWith("/api/v1/auth/") &&
    !path.startsWith("/api/v1/users/me") &&
    !path.startsWith("/api/v1/chat/") &&
    !path.includes("/chat/sessions") &&
    !path.includes("/proposals") &&
    !path.includes("/faqs") &&
    !path.includes("/usage") &&
    !path.includes("/lint")
  );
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
      credentials: "include",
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
      if (response.status === 401 && !isSelfHandledAuthPath(path)) {
        for (const handler of unauthorizedHandlers) {
          handler();
        }
      }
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
  const response = await fetch(url, {
    credentials: "include",
    headers: buildHeaders(config),
  });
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

export async function fetchServerCapabilities(
  config: ApiConfig,
): Promise<ServerCapabilities> {
  return getHealthReady(config)
    .then((ready): ServerCapabilities => {
      const cap = ready.capabilities;
      if (!cap) {
        return { hybridSearch: false, rerank: false };
      }
      return {
        hybridSearch: Boolean(cap.hybridSearch),
        rerank: Boolean(cap.rerank),
        ...(typeof cap.embeddingModel === "string" && cap.embeddingModel
          ? { embeddingModel: cap.embeddingModel }
          : {}),
      };
    })
    .catch((): ServerCapabilities => ({
      hybridSearch: false,
      rerank: false,
    }));
}

export async function getAuthStatus(config: ApiConfig): Promise<AuthStatus> {
  return requestJson<AuthStatus>(config, "/api/v1/auth/status");
}

export async function setupAdmin(
  config: ApiConfig,
  input: SetupInput,
): Promise<SetupResponse> {
  const data = await requestJson<SetupResponse>(config, "/api/v1/auth/setup", {
    method: "POST",
    body: JSON.stringify(input),
  });
  clearApiCaches();
  return data;
}

export async function login(
  config: ApiConfig,
  input: LoginInput,
): Promise<LoginResponse> {
  const data = await requestJson<LoginResponse>(config, "/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
  clearApiCaches();
  return data;
}

export async function register(
  config: ApiConfig,
  input: RegisterInput,
): Promise<RegisterResponse> {
  const data = await requestJson<RegisterResponse>(
    config,
    "/api/v1/auth/register",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  clearApiCaches();
  return data;
}

export async function logout(config: ApiConfig): Promise<{ ok: boolean }> {
  const data = await requestJson<{ ok: boolean }>(
    config,
    "/api/v1/auth/logout",
    {
      method: "POST",
    },
  );
  clearApiCaches();
  return data;
}

export async function logoutAll(
  config: ApiConfig,
): Promise<{ revokedCount: number }> {
  const data = await requestJson<{ revokedCount: number }>(
    config,
    "/api/v1/auth/logout-all",
    {
      method: "POST",
    },
  );
  clearApiCaches();
  return data;
}

export async function getAuthMe(config: ApiConfig): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>(config, "/api/v1/auth/me");
}

export async function listSessions(config: ApiConfig): Promise<SessionInfo[]> {
  const data = await requestJson<{ sessions?: SessionInfo[] } | SessionInfo[]>(
    config,
    "/api/v1/auth/sessions",
  );
  return Array.isArray(data) ? data : (data.sessions ?? []);
}

export async function revokeSession(
  config: ApiConfig,
  sessionId: string,
): Promise<void> {
  await requestJson<{ revoked?: boolean }>(
    config,
    `/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

export async function getInvitation(
  config: ApiConfig,
  token: string,
): Promise<InvitationPreviewResponse> {
  return requestJson<InvitationPreviewResponse>(
    config,
    `/api/v1/auth/invitations/${encodeURIComponent(token)}`,
  );
}

export async function acceptInvitation(
  config: ApiConfig,
  token: string,
  input: AcceptInvitationInput,
): Promise<AcceptInvitationResponse> {
  const data = await requestJson<AcceptInvitationResponse>(
    config,
    `/api/v1/auth/invitations/${encodeURIComponent(token)}/accept`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  clearApiCaches();
  return data;
}

export async function updateMyProfile(
  config: ApiConfig,
  input: UpdateProfileInput,
): Promise<User> {
  const data = await requestJson<{ user?: User } & Partial<User>>(
    config,
    "/api/v1/users/me",
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.user ?? (data as User);
}

export async function changeMyPassword(
  config: ApiConfig,
  input: ChangePasswordInput,
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(config, "/api/v1/users/me/password", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateWorkspace(
  config: ApiConfig,
  workspaceId: string,
  input: UpdateWorkspaceInput,
): Promise<Workspace> {
  const data = await requestJson<
    { workspace?: Workspace } & Partial<Workspace>
  >(config, `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return data.workspace ?? (data as Workspace);
}

export async function deleteWorkspace(
  config: ApiConfig,
  workspaceId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,
    { method: "DELETE" },
  );
  clearApiCaches();
}

export async function transferWorkspaceOwnership(
  config: ApiConfig,
  workspaceId: string,
  input: TransferOwnershipInput,
): Promise<WorkspaceMember[]> {
  const data = await requestJson<
    { members?: WorkspaceMember[] } | WorkspaceMember[]
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/transfer-ownership`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return Array.isArray(data) ? data : (data.members ?? []);
}

export async function listInvitations(
  config: ApiConfig,
  workspaceId: string,
): Promise<WorkspaceInvitation[]> {
  const data = await requestJson<
    { invitations?: WorkspaceInvitation[] } | WorkspaceInvitation[]
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
  );
  return Array.isArray(data) ? data : (data.invitations ?? []);
}

export async function createInvitation(
  config: ApiConfig,
  workspaceId: string,
  input: CreateWorkspaceInvitationInput,
): Promise<CreateInvitationResponse> {
  return requestJson<CreateInvitationResponse>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function revokeInvitation(
  config: ApiConfig,
  workspaceId: string,
  inviteId: string,
): Promise<void> {
  await requestJson<{ revoked?: boolean }>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(inviteId)}`,
    { method: "DELETE" },
  );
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

export async function reindexKnowledgeBase(
  config: ApiConfig,
  kbId: string,
): Promise<KbReindexResult> {
  return requestJson<KbReindexResult>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/reindex`,
    {
      method: "POST",
    },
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

export async function importOkfBundle(
  config: ApiConfig,
  kbId: string,
  input: ImportOkfBundleInput,
): Promise<ImportOkfBundleResponse> {
  const data = await requestJson<ImportOkfBundleResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/import/okf`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  clearApiCaches();
  return data;
}

export async function moveOkfPage(
  config: ApiConfig,
  kbId: string,
  input: MoveOkfPageInput,
): Promise<MoveOkfPageResponse> {
  const data = await requestJson<MoveOkfPageResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/move`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  clearApiCaches();
  return data;
}

export async function lintKnowledgeBase(
  config: ApiConfig,
  kbId: string,
): Promise<OkfLintReportResponse> {
  return requestJson<OkfLintReportResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/lint`,
  );
}

export async function checkDuplicatePages(
  config: ApiConfig,
  kbId: string,
  input: CheckDuplicatePagesInput,
  signal?: AbortSignal,
): Promise<CheckDuplicatePagesResponse> {
  return requestJson<CheckDuplicatePagesResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/pages/check-duplicate`,
    {
      method: "POST",
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
}

export async function runFactSweep(
  config: ApiConfig,
  kbId: string,
  input: FactSweepInput,
): Promise<FactSweepResponse> {
  const data = await requestJson<FactSweepResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/facts/sweep`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  if (input.applyAsProposals) {
    clearApiCaches();
  }
  return data;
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

export async function listChatSessions(
  config: ApiConfig,
  workspaceId: string,
  options: {
    q?: string;
    kbId?: string;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<ChatSessionListResponse> {
  const params = new URLSearchParams();
  if (options.q?.trim()) params.set("q", options.q.trim());
  if (options.kbId?.trim()) params.set("kbId", options.kbId.trim());
  if (options.page !== undefined) params.set("page", String(options.page));
  if (options.pageSize !== undefined) {
    params.set("pageSize", String(options.pageSize));
  }
  const qs = params.toString();
  const data = await requestJson<ChatSessionListResponse | ChatSession[]>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chat/sessions${qs ? `?${qs}` : ""}`,
  );
  if (Array.isArray(data)) {
    return { sessions: data };
  }
  return {
    sessions: data.sessions ?? [],
    pagination: data.pagination,
  };
}

export async function createChatSession(
  config: ApiConfig,
  workspaceId: string,
  input: CreateChatSessionInput = {},
): Promise<ChatSession> {
  const data = await requestJson<
    { session?: ChatSession } & Partial<ChatSession>
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chat/sessions`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.session ?? (data as ChatSession);
}

export async function getChatSession(
  config: ApiConfig,
  sessionId: string,
): Promise<ChatSessionDetailResponse> {
  return requestJson<ChatSessionDetailResponse>(
    config,
    `/api/v1/chat/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function updateChatSession(
  config: ApiConfig,
  sessionId: string,
  input: UpdateChatSessionInput,
): Promise<ChatSession> {
  const data = await requestJson<
    { session?: ChatSession } & Partial<ChatSession>
  >(config, `/api/v1/chat/sessions/${encodeURIComponent(sessionId)}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
  return data.session ?? (data as ChatSession);
}

export async function deleteChatSession(
  config: ApiConfig,
  sessionId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/chat/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

export async function importChatSessions(
  config: ApiConfig,
  workspaceId: string,
  input: ImportChatSessionsInput,
): Promise<ImportChatSessionsResponse> {
  return requestJson<ImportChatSessionsResponse>(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/chat/sessions/import`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function createChatShare(
  config: ApiConfig,
  sessionId: string,
  input: ShareChatSessionInput = {},
): Promise<ShareChatSessionResponse> {
  return requestJson<ShareChatSessionResponse>(
    config,
    `/api/v1/chat/sessions/${encodeURIComponent(sessionId)}/share`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function revokeChatShare(
  config: ApiConfig,
  sessionId: string,
): Promise<void> {
  await requestJson<{ revoked?: boolean }>(
    config,
    `/api/v1/chat/sessions/${encodeURIComponent(sessionId)}/share`,
    { method: "DELETE" },
  );
}

export async function getSharedChatSession(
  config: ApiConfig,
  shareToken: string,
): Promise<SharedChatSessionResponse> {
  return requestJson<SharedChatSessionResponse>(
    config,
    `/api/v1/chat/shared/${encodeURIComponent(shareToken)}`,
  );
}

export async function submitChatFeedback(
  config: ApiConfig,
  messageId: string,
  input: SubmitChatFeedbackInput,
): Promise<ChatFeedback> {
  const data = await requestJson<
    { feedback?: ChatFeedback } & Partial<ChatFeedback>
  >(config, `/api/v1/chat/messages/${encodeURIComponent(messageId)}/feedback`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return data.feedback ?? (data as ChatFeedback);
}

export async function getKbQaProfile(
  config: ApiConfig,
  kbId: string,
): Promise<KbQaProfileResponse> {
  return requestJson<KbQaProfileResponse>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/qa-profile`,
  );
}

export async function listKbFeedback(
  config: ApiConfig,
  kbId: string,
  options: {
    page?: number;
    pageSize?: number;
    status?: ChatGovernanceStatus;
    rating?: ChatFeedbackRating;
    q?: string;
  } = {},
): Promise<KbFeedbackListResponse> {
  const params = new URLSearchParams();
  if (options.page !== undefined) params.set("page", String(options.page));
  if (options.pageSize !== undefined) {
    params.set("pageSize", String(options.pageSize));
  }
  if (options.status) params.set("status", options.status);
  if (options.rating) params.set("rating", options.rating);
  if (options.q?.trim()) params.set("q", options.q.trim());
  const qs = params.toString();
  const data = await requestJson<KbFeedbackListResponse | ChatFeedback[]>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/feedback${qs ? `?${qs}` : ""}`,
  );
  if (Array.isArray(data)) {
    return { feedback: data };
  }
  return {
    feedback: data.feedback ?? [],
    pagination: data.pagination,
  };
}

export async function updateKbFeedback(
  config: ApiConfig,
  kbId: string,
  feedbackId: string,
  input: UpdateChatFeedbackGovernanceInput,
): Promise<ChatFeedback> {
  const data = await requestJson<
    { feedback?: ChatFeedback } & Partial<ChatFeedback>
  >(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/feedback/${encodeURIComponent(feedbackId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.feedback ?? (data as ChatFeedback);
}

export async function listKbProposals(
  config: ApiConfig,
  kbId: string,
  params: {
    status?: KbProposalStatus | "all";
    page?: number;
    pageSize?: number;
  } = {},
): Promise<KbProposalListResponse> {
  const query = new URLSearchParams();
  if (params.status) query.set("status", params.status);
  if (params.page !== undefined) query.set("page", String(params.page));
  if (params.pageSize !== undefined) {
    query.set("pageSize", String(params.pageSize));
  }
  const qs = query.toString();
  const data = await requestJson<KbProposalListResponse | KbProposal[]>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals${qs ? `?${qs}` : ""}`,
  );
  if (Array.isArray(data)) {
    return {
      items: data,
      openCount: data.filter((item) => item.status === "open").length,
    };
  }
  const items = data.items ?? [];
  return {
    items,
    pagination: data.pagination,
    openCount:
      data.openCount ?? items.filter((item) => item.status === "open").length,
  };
}

export async function getKbProposal(
  config: ApiConfig,
  kbId: string,
  proposalId: string,
): Promise<KbProposal> {
  const data = await requestJson<
    { proposal?: KbProposal } & Partial<KbProposal>
  >(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals/${encodeURIComponent(proposalId)}`,
  );
  return data.proposal ?? (data as KbProposal);
}

export async function approveKbProposal(
  config: ApiConfig,
  kbId: string,
  proposalId: string,
  input: ReviewProposalInput = {},
): Promise<KbProposal> {
  const data = await requestJson<
    { proposal?: KbProposal } & Partial<KbProposal>
  >(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals/${encodeURIComponent(proposalId)}/approve`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.proposal ?? (data as KbProposal);
}

export async function rejectKbProposal(
  config: ApiConfig,
  kbId: string,
  proposalId: string,
  input: ReviewProposalInput = {},
): Promise<KbProposal> {
  const data = await requestJson<
    { proposal?: KbProposal } & Partial<KbProposal>
  >(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/proposals/${encodeURIComponent(proposalId)}/reject`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.proposal ?? (data as KbProposal);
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

export async function listKbFaqs(
  config: ApiConfig,
  kbId: string,
  params: {
    q?: string;
    enabledOnly?: boolean;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<KbFaqListResponse> {
  const query = new URLSearchParams();
  if (params.q?.trim()) query.set("q", params.q.trim());
  if (params.enabledOnly !== undefined) {
    query.set("enabledOnly", String(params.enabledOnly));
  }
  if (params.page !== undefined) query.set("page", String(params.page));
  if (params.pageSize !== undefined) {
    query.set("pageSize", String(params.pageSize));
  }
  const qs = query.toString();
  const data = await requestJson<KbFaqListResponse | KbFaq[]>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs${qs ? `?${qs}` : ""}`,
  );
  if (Array.isArray(data)) {
    return {
      items: data,
      pagination: {
        page: params.page ?? 1,
        pageSize: params.pageSize ?? Math.max(data.length, 1),
        total: data.length,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
        nextCursor: null,
      },
    };
  }
  return {
    items: data.items ?? [],
    pagination: data.pagination,
  };
}

export async function createKbFaq(
  config: ApiConfig,
  kbId: string,
  input: CreateKbFaqInput,
): Promise<KbFaq> {
  const data = await requestJson<{ faq?: KbFaq } & Partial<KbFaq>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return data.faq ?? (data as KbFaq);
}

export async function updateKbFaq(
  config: ApiConfig,
  kbId: string,
  faqId: string,
  input: UpdateKbFaqInput,
): Promise<KbFaq> {
  const data = await requestJson<{ faq?: KbFaq } & Partial<KbFaq>>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs/${encodeURIComponent(faqId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
  return data.faq ?? (data as KbFaq);
}

export async function deleteKbFaq(
  config: ApiConfig,
  kbId: string,
  faqId: string,
): Promise<void> {
  await requestJson<{ deleted?: boolean }>(
    config,
    `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs/${encodeURIComponent(faqId)}`,
    { method: "DELETE" },
  );
}

export async function createKbFaqFromFeedback(
  config: ApiConfig,
  kbId: string,
  input: CreateKbFaqFromFeedbackInput,
): Promise<{ faq: KbFaq; feedback?: ChatFeedback }> {
  const data = await requestJson<
    { faq?: KbFaq; feedback?: ChatFeedback } & Partial<KbFaq>
  >(config, `/api/v1/kbs/${encodeURIComponent(kbId)}/faqs/from-feedback`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return {
    faq: data.faq ?? (data as KbFaq),
    feedback: data.feedback,
  };
}

export async function getWorkspaceUsage(
  config: ApiConfig,
  workspaceId: string,
  days = 30,
): Promise<WorkspaceUsageSummary> {
  const query = new URLSearchParams({ days: String(days) }).toString();
  const data = await requestJson<
    { usage?: WorkspaceUsageSummary } & Partial<WorkspaceUsageSummary>
  >(
    config,
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/usage?${query}`,
  );
  return data.usage ?? (data as WorkspaceUsageSummary);
}
