import {
  type ClientLink,
  type ClientOptions,
  createORPCClient,
} from "@orpc/client";
import {
  ProcedureContract,
  type RouterContractClient,
  getRouterContract,
} from "@orpc/contract";
import { getOpenAPIMeta } from "@orpc/openapi";
import { OpenAPILink } from "@orpc/openapi/fetch";
import { OpenAPILinkCodec } from "@orpc/openapi/standard";
import {
  type WireHeaderMap,
  extractErrorEnvelopeFields,
  extractRequestIdFromStandardHeaders,
  extractTraceparentTraceId,
  normalizeBaseUrl,
  readStandardHeader,
  serializePaginationQuery,
} from "@okf-kb/shared/client";
import { CHAT_PATH, clientContractRoutes } from "@okf-kb/shared/client-routes";
import type { ClientContract } from "@okf-kb/shared/contract";
import type * as T from "./types";

type C = T.ApiConfig;
type S = string;
type Pg = { page?: number; pageSize?: number };

interface CallMeta {
  reqEpoch: number;
  reqAuthEpoch: number;
  reqPath: S;
  isGet: boolean;
  cached?: { etag: S; data: unknown };
  status: number;
  etag: S | null;
}

export type ApiReadOptions = {
  signal?: AbortSignal;
};

type WebCallContext = {
  clear?: boolean;
  resetAuth?: boolean;
  _meta?: CallMeta;
};

type ApiClient = RouterContractClient<ClientContract, WebCallContext>;

export class ApiClientError extends Error {
  readonly status: number;
  readonly code?: S;
  readonly requestId?: S;
  readonly traceId?: S;
  readonly details: unknown;

  constructor(
    status: number,
    message: S,
    o?: { code?: S; requestId?: S; traceId?: S; details?: unknown },
  ) {
    const tags = [
      o?.requestId && `req: ${o.requestId}`,
      o?.traceId && `trace: ${o.traceId}`,
    ].filter(Boolean);
    super(tags.length ? `${message} [${tags.join(" | ")}]` : message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = o?.code;
    this.requestId = o?.requestId;
    this.traceId = o?.traceId;
    this.details = o?.details;
  }
}

export const ApiError = ApiClientError;

const etagCache = new Map<S, { etag: S; data: unknown }>();
const unauthCbs = new Set<() => void>();
const apiKeyIds = new Map<S, number>();
let nextApiKeyId = 0;
let cacheEpoch = 0;
let authSessionEpoch = 0;

const urlCodec = new OpenAPILinkCodec(clientContractRoutes);

export function getApiConnectionScope(c: C): S {
  const origin = normalizeBaseUrl(c.serverUrl);
  const key = c.apiKey.trim();
  let id = apiKeyIds.get(key);
  if (id === undefined) {
    id = nextApiKeyId;
    nextApiKeyId += 1;
    apiKeyIds.set(key, id);
  }
  return `${origin}#k${id}`;
}

const readCallOptions = (o?: ApiReadOptions) =>
  o?.signal ? { signal: o.signal } : undefined;
const optStr = (v?: S) => {
  const s = v?.trim();
  return s || undefined;
};
const trimList = (v?: readonly S[]) => {
  const items = v?.map((x) => x.trim()).filter(Boolean);
  return items?.length ? items : undefined;
};

const keyHeaders = (k: S, extra?: Record<S, S>): Record<S, S> =>
  k ? { ...extra, Authorization: `Bearer ${k}`, "X-API-Key": k } : { ...extra };

const authHeaders = (c: C, extra?: Record<S, S>): Record<S, S> =>
  keyHeaders(c.apiKey.trim(), extra);

function parseErr(payload: unknown, fb: S, rHdr?: S, tHdr?: S) {
  const fields = extractErrorEnvelopeFields(payload);
  const isRawText = typeof payload === "string" && Boolean(fields.message);
  return {
    message: fields.message ?? fb,
    code: fields.code,
    requestId: fields.requestId ?? rHdr,
    traceId: fields.traceId ?? tHdr,
    ...(isRawText ? {} : { details: fields.details ?? payload }),
  };
}

const WEB_PG_QUERY_OPTIONS = {
  trim: true,
  allowBothPageSizeAndLimit: true,
};

function decodeApiError(
  body: unknown,
  response: { status: number; headers: WireHeaderMap },
) {
  const info = parseErr(
    body,
    `Request failed (${response.status})`,
    extractRequestIdFromStandardHeaders(response.headers),
    extractTraceparentTraceId(
      readStandardHeader(response.headers, "traceparent"),
    ),
  );
  return new ApiClientError(response.status, info.message, info);
}

export const onApiUnauthorized = (h: () => void): (() => void) => {
  unauthCbs.add(h);
  return () => void unauthCbs.delete(h);
};

export const clearApiCaches = (): void => {
  cacheEpoch += 1;
  etagCache.clear();
};

export const resetAuthSessionCaches = (): void => {
  authSessionEpoch += 1;
  clearApiCaches();
};

export const getAuthSessionEpoch = (): number => authSessionEpoch;

function setEtagEntry(key: S, entry: { etag: S; data: unknown }) {
  etagCache.delete(key);
  etagCache.set(key, entry);
  while (etagCache.size > 200) {
    const oldest = etagCache.keys().next().value;
    if (oldest !== undefined) etagCache.delete(oldest);
  }
}

const SELF_AUTH = new Set([
  "/api/v1/auth/status",
  "/api/v1/auth/me",
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/setup",
]);

const parseBody = (t: S, ct: S): unknown => {
  const trimmed = t.trim();
  if (!trimmed) return undefined;
  if (
    ct.toLowerCase().includes("application/json") ||
    trimmed[0] === "{" ||
    trimmed[0] === "["
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return t;
    }
  }
  return t;
};

function isGetProcedure(path: S[]): boolean {
  const proc = getRouterContract(clientContractRoutes, path);
  if (!(proc instanceof ProcedureContract)) return false;
  return (getOpenAPIMeta(proc)?.method ?? "POST").toUpperCase() === "GET";
}

async function normalizeSuccessResponse(res: Response): Promise<Response> {
  if (res.status === 204 || res.status === 205) return res;
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("content-disposition");
  headers.delete("standard-server");
  headers.set("content-type", "application/json; charset=utf-8");
  if (!text) {
    return new Response("", {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  const trimmed = text.trim();
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (
    ct.includes("application/json") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[")
  ) {
    JSON.parse(text);
    return new Response(text, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  return new Response(JSON.stringify(text), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function normalizeErrorResponse(res: Response): Promise<Response> {
  const ct = res.headers.get("content-type") ?? "";
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("content-disposition");
  headers.delete("standard-server");
  headers.set("content-type", "application/json");
  if (!text) {
    return new Response("", {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  const trimmed = text.trim();
  const looksJson =
    ct.includes("application/json") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[");
  if (looksJson) {
    try {
      JSON.parse(text);
      return new Response(text, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    } catch {
      return new Response(JSON.stringify(text), {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    }
  }
  return new Response(JSON.stringify(text), {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

let cachedClient: { key: S; client: ApiClient } | undefined;

function api(c: C): ApiClient {
  const origin = normalizeBaseUrl(c.serverUrl);
  const apiKey = c.apiKey.trim();
  const configKey = `${origin}\0${apiKey}`;
  if (cachedClient?.key === configKey) return cachedClient.client;
  const staticHeaders = keyHeaders(apiKey);

  const rawLink = new OpenAPILink<WebCallContext>(clientContractRoutes, {
    origin,
    headers: () => ({ ...staticHeaders }),
    fetch: async (url, init, options) => {
      const meta = options.context._meta;
      const reqAuthEpoch = meta?.reqAuthEpoch ?? authSessionEpoch;
      const headers = new Headers(init.headers);
      if (meta?.isGet && meta.cached && !headers.has("if-none-match")) {
        headers.set("If-None-Match", meta.cached.etag);
      }
      const res = await fetch(url, {
        ...init,
        headers,
        signal: init.signal ?? options.signal,
        credentials: "include",
      });
      if (meta) {
        meta.status = res.status;
        meta.etag = res.headers.get("etag");
      }
      if (res.status >= 400) {
        const normalized = await normalizeErrorResponse(res);
        const reqPath =
          (meta?.reqPath ?? new URL(url, "http://okf.local").pathname).split(
            "?",
          )[0] ?? "";
        if (
          res.status === 401 &&
          reqAuthEpoch === authSessionEpoch &&
          !SELF_AUTH.has(reqPath) &&
          !reqPath.startsWith("/api/v1/auth/invitations/")
        ) {
          let wrongCurrentPassword = false;
          if (reqPath === "/api/v1/users/me/password") {
            const err = parseErr(
              parseBody(
                await normalized.clone().text(),
                normalized.headers.get("content-type") ?? "",
              ),
              "",
            );
            wrongCurrentPassword =
              err.code === "unauthorized" &&
              err.message === "Current password is incorrect.";
          }
          if (!wrongCurrentPassword && reqAuthEpoch === authSessionEpoch) {
            for (const h of unauthCbs) h();
          }
        }
        return normalized;
      }
      if (res.status >= 200 && res.status < 300) {
        return normalizeSuccessResponse(res);
      }
      return res;
    },
    errorResponseBodyDecoder: (body, response) =>
      decodeApiError(body, response),
  });

  const link: ClientLink<WebCallContext> = {
    call: async (
      path: S[],
      input: unknown,
      options: ClientOptions<WebCallContext>,
    ): Promise<unknown> => {
      const reqEpoch = cacheEpoch;
      const reqAuthEpoch = authSessionEpoch;
      const isGet = isGetProcedure(path);
      const encoded = await urlCodec.encodeInput(input, path, options);
      const reqPath = encoded.url;
      const key = `${origin}${reqPath}\0${apiKey}`;

      const meta: CallMeta = {
        reqEpoch,
        reqAuthEpoch,
        reqPath,
        isGet,
        cached:
          isGet && reqEpoch === cacheEpoch && reqAuthEpoch === authSessionEpoch
            ? etagCache.get(key)
            : undefined,
        status: 0,
        etag: null,
      };
      const output = await rawLink.call(path, input, {
        ...options,
        context: { ...options.context, _meta: meta },
      });
      if (isGet && authSessionEpoch !== reqAuthEpoch) {
        throw new ApiClientError(409, "会话已切换，请求已取消", {
          code: "AUTH_SESSION_CHANGED",
        });
      }
      if (meta.status === 304) {
        if (!meta.cached) {
          throw new ApiClientError(
            304,
            "Unexpected 304 Not Modified without cached response",
          );
        }
        if (reqEpoch === cacheEpoch) {
          setEtagEntry(key, meta.cached);
        }
        return meta.cached.data;
      }
      if (isGet) {
        if (reqEpoch === cacheEpoch && meta.etag) {
          setEtagEntry(key, { etag: meta.etag, data: output });
        }
      } else if (options.context.resetAuth) {
        if (authSessionEpoch !== reqAuthEpoch) {
          if (reqPath.split("?")[0] === "/api/v1/auth/logout-all") {
            throw new ApiClientError(409, "会话已切换，请求已取消", {
              code: "AUTH_SESSION_CHANGED",
            });
          }
        } else {
          resetAuthSessionCaches();
        }
      } else if (options.context.clear) {
        clearApiCaches();
      }
      return output;
    },
  };

  const client = createORPCClient<ApiClient>(link);
  cachedClient = { key: configKey, client };
  return client;
}

function unwrapKey<V>(d: unknown, k: S): V {
  if (d && typeof d === "object" && k in d) {
    const val = (d as Record<S, unknown>)[k];
    if (val !== undefined) return val as V;
  }
  return d as V;
}

function unwrapList<V>(d: unknown, k: S): V[] {
  if (Array.isArray(d)) return d as V[];
  if (d && typeof d === "object" && k in d) {
    const val = (d as Record<S, unknown>)[k];
    if (Array.isArray(val)) return val as V[];
  }
  return [];
}

function unwrapItems<V>(
  d: unknown,
  k: S,
): { items: V[]; pagination?: T.PaginationMeta } {
  if (Array.isArray(d)) return { items: d as V[] };
  const obj = (d && typeof d === "object" ? d : {}) as Record<S, unknown>;
  return {
    items: Array.isArray(obj[k]) ? (obj[k] as V[]) : [],
    pagination: obj.pagination as T.PaginationMeta | undefined,
  };
}

function unwrapPaginated<K extends S, V, R extends Record<K, V[]>>(
  d: R | V[],
  k: K,
): R {
  if (Array.isArray(d)) {
    return { [k]: d } as R;
  }
  return { ...d, [k]: Array.isArray(d[k]) ? d[k] : [] };
}

function unwrap200<B>(res: { status: 200; body: B } | { status: 304 }): B {
  if (res.status === 304) {
    throw new ApiClientError(
      304,
      "Unexpected 304 Not Modified without cached response",
    );
  }
  return res.body;
}

async function collectPages<V>(
  fetchPage: (
    page: S,
    pageSize: S,
    callOpts?: { signal?: AbortSignal },
  ) => Promise<{ items: V[]; pagination?: T.PaginationMeta }>,
  opts?: ApiReadOptions,
): Promise<{ items: V[]; total: number }> {
  const signal = opts?.signal;
  const callOpts = readCallOptions(opts);
  const out: V[] = [];
  let total: number | undefined;
  const startAuthEpoch = authSessionEpoch;
  let startCacheEpoch = cacheEpoch;
  let restarts = 0;
  for (let page = 1; page <= 50; page += 1) {
    signal?.throwIfAborted();
    if (authSessionEpoch !== startAuthEpoch) {
      throw new ApiClientError(409, "Session changed while paginating.");
    }
    const { items, pagination } = await fetchPage(
      String(page),
      "100",
      callOpts,
    );
    signal?.throwIfAborted();
    if (authSessionEpoch !== startAuthEpoch) {
      throw new ApiClientError(409, "Session changed while paginating.");
    }
    if (cacheEpoch !== startCacheEpoch) {
      out.length = 0;
      total = undefined;
      startCacheEpoch = cacheEpoch;
      restarts += 1;
      if (restarts > 3) {
        throw new ApiClientError(409, "Data changed while paginating.");
      }
      page = 0;
      continue;
    }
    out.push(...items);
    if (page === 1 && typeof pagination?.total === "number")
      total = pagination.total;
    if (!(pagination?.hasNext || pagination?.hasMore) || !items.length) break;
  }
  return { items: out, total: total ?? out.length };
}

function parseChunkLoc(v: unknown): T.SourceChunkLoc | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<S, unknown>;
  const linesRaw = r.lines;
  let lines: { from: number; to: number } | undefined;
  if (linesRaw && typeof linesRaw === "object") {
    const lr = linesRaw as Record<S, unknown>;
    if (typeof lr.from === "number" && typeof lr.to === "number") {
      lines = { from: lr.from, to: lr.to };
    }
  }
  return {
    ...(lines ? { lines } : {}),
    ...(typeof r.pageNumber === "number" ? { pageNumber: r.pageNumber } : {}),
    ...(typeof r.heading === "string" ? { heading: r.heading } : {}),
  };
}

function parseChunkMetadata(
  m: Record<S, unknown>,
): T.SourceChunkItem["metadata"] {
  const loc = parseChunkLoc(m.loc);
  return {
    ...m,
    ...(typeof m.sourceId === "string" ? { sourceId: m.sourceId } : {}),
    ...(typeof m.sourceName === "string" ? { sourceName: m.sourceName } : {}),
    ...(loc ? { loc } : {}),
    ...(typeof m.charCount === "number" ? { charCount: m.charCount } : {}),
    ...(typeof m.heading === "string" ? { heading: m.heading } : {}),
    ...(typeof m.pageNumber === "number" ? { pageNumber: m.pageNumber } : {}),
  };
}

export async function getHealthReady(
  c: C,
  opts?: ApiReadOptions,
): Promise<T.HealthReadyResponse> {
  const reqAuthEpoch = authSessionEpoch;
  const origin = normalizeBaseUrl(c.serverUrl);
  const headers = keyHeaders(c.apiKey.trim());
  const res = await fetch(`${origin}/health/ready`, {
    credentials: "include",
    headers,
    signal: opts?.signal,
  });
  const text = await res.text();
  const parsed = parseBody(text, res.headers.get("content-type") ?? "");
  if (
    parsed &&
    typeof parsed === "object" &&
    "status" in parsed &&
    (res.ok || res.status === 503)
  )
    return parsed as T.HealthReadyResponse;
  if (res.status === 404) {
    const fbRes = await fetch(`${origin}/health`, {
      credentials: "include",
      headers,
      signal: opts?.signal,
    });
    const fbText = await fbRes.text();
    const fbParsed = parseBody(fbText, fbRes.headers.get("content-type") ?? "");
    if (!fbRes.ok) {
      if (fbRes.status === 401 && reqAuthEpoch === authSessionEpoch) {
        for (const h of unauthCbs) h();
      }
      const info = parseErr(
        fbParsed ?? fbText,
        `Health probe failed (${fbRes.status})`,
        fbRes.headers.get("x-request-id")?.trim() || undefined,
        extractTraceparentTraceId(fbRes.headers.get("traceparent")),
      );
      throw new ApiClientError(fbRes.status, info.message, info);
    }
    const fb = fbParsed as T.HealthResponse;
    return {
      status: fb.status === "ok" ? "ok" : "degraded",
      runtime: fb.runtime,
      storageMode: fb.storageMode,
      version: fb.version,
    };
  }
  if (res.status === 401 && reqAuthEpoch === authSessionEpoch) {
    for (const h of unauthCbs) h();
  }
  const info = parseErr(
    parsed ?? text,
    `Health probe failed (${res.status})`,
    res.headers.get("x-request-id")?.trim() || undefined,
    extractTraceparentTraceId(res.headers.get("traceparent")),
  );
  throw new ApiClientError(res.status, info.message, info);
}

export const getAuthStatus = (c: C) => api(c).auth.status();
export const setupAdmin = (c: C, b: T.SetupInput) =>
  api(c).auth.setup({ body: b }, { context: { resetAuth: true } });
export const login = (c: C, b: T.LoginInput) =>
  api(c).auth.login({ body: b }, { context: { resetAuth: true } });
export const register = (c: C, b: T.RegisterInput) =>
  api(c).auth.register({ body: b }, { context: { resetAuth: true } });
export const logout = (c: C) =>
  api(c).auth.logout(undefined, { context: { resetAuth: true } });
export const logoutAll = (c: C) =>
  api(c).auth.logoutAll(undefined, { context: { resetAuth: true } });
export const getAuthMe = (c: C) => api(c).auth.me();
export const listSessions = async (c: C, opts?: ApiReadOptions) =>
  unwrapList<T.SessionInfo>(
    await api(c).auth.listSessions(undefined, readCallOptions(opts)),
    "sessions",
  );
export const revokeSession = async (c: C, id: S) => {
  await api(c).auth.revokeSession({ params: { sessionId: id } });
};
export const getInvitation = (c: C, t: S) =>
  api(c).auth.inspectInvitation({ params: { token: t } });
export const acceptInvitation = (c: C, t: S, b: T.AcceptInvitationInput) =>
  api(c).auth.acceptInvitation(
    { params: { token: t }, body: b },
    { context: { resetAuth: true } },
  );
export const updateMyProfile = async (c: C, b: T.UpdateProfileInput) =>
  unwrapKey<T.User>(await api(c).auth.updateProfile({ body: b }), "user");
export const changeMyPassword = (c: C, b: T.ChangePasswordInput) =>
  api(c).auth.changePassword({ body: b });

export const listWorkspaces = async (c: C, opts?: ApiReadOptions) => {
  const client = api(c);
  return (
    await collectPages(
      async (page, pageSize, callOpts) =>
        unwrapItems<T.Workspace>(
          await client.workspaces.list({ query: { page, pageSize } }, callOpts),
          "workspaces",
        ),
      opts,
    )
  ).items;
};
export const createWorkspace = async (c: C, b: T.CreateWorkspaceInput) =>
  unwrapKey<T.Workspace>(
    await api(c).workspaces.create({ body: b }),
    "workspace",
  );
export const updateWorkspace = async (c: C, id: S, b: T.UpdateWorkspaceInput) =>
  unwrapKey<T.Workspace>(
    await api(c).workspaces.update({ params: { wsId: id }, body: b }),
    "workspace",
  );
export const deleteWorkspace = async (c: C, id: S) => {
  await api(c).workspaces.delete(
    { params: { wsId: id } },
    { context: { clear: true } },
  );
};
export const transferWorkspaceOwnership = async (
  c: C,
  id: S,
  b: T.TransferOwnershipInput,
) =>
  unwrapList<T.WorkspaceMember>(
    await api(c).workspaces.transferOwnership({
      params: { wsId: id },
      body: b,
    }),
    "members",
  );
export const listInvitations = async (c: C, id: S, opts?: ApiReadOptions) =>
  unwrapList<T.WorkspaceInvitation>(
    await api(c).workspaces.listInvitations(
      { params: { wsId: id } },
      readCallOptions(opts),
    ),
    "invitations",
  );
export const createInvitation = (
  c: C,
  id: S,
  b: T.CreateWorkspaceInvitationInput,
) => api(c).workspaces.createInvitation({ params: { wsId: id }, body: b });
export const revokeInvitation = async (c: C, w: S, id: S) => {
  await api(c).workspaces.revokeInvitation({
    params: { wsId: w, inviteId: id },
  });
};
export type ListPlatformUsersParams = { page?: number; q?: string };
export const listPlatformUsers = async (
  c: C,
  page: number,
  q: string,
  opts?: ApiReadOptions,
) =>
  unwrapPaginated(
    await api(c).auth.listAdminUsers(
      {
        query: serializePaginationQuery(
          {
            page,
            q: q || undefined,
            pageSize: 25,
          },
          WEB_PG_QUERY_OPTIONS,
        ),
      },
      readCallOptions(opts),
    ),
    "users",
  );
export const updatePlatformUser = async (
  c: C,
  id: S,
  patch: T.AdminUpdateUserInput,
) =>
  unwrapKey<T.User>(
    await api(c).auth.updateAdminUser({ params: { userId: id }, body: patch }),
    "user",
  );
export type ListAuditLogsParams = Pg & {
  q?: string;
  role?: T.RbacRole;
  authType?: T.AuthType;
};
export const listAuditLogs = async (
  c: C,
  id: S,
  o: ListAuditLogsParams = {},
  opts?: ApiReadOptions,
) =>
  unwrapPaginated(
    await api(c).workspaces.listAuditLogs(
      {
        params: { wsId: id },
        query: {
          ...serializePaginationQuery(
            {
              page: o.page ?? 1,
              pageSize: o.pageSize ?? 25,
              q: o.q,
            },
            WEB_PG_QUERY_OPTIONS,
          ),
          ...(o.role ? { role: o.role } : {}),
          ...(o.authType ? { authType: o.authType } : {}),
        },
      },
      readCallOptions(opts),
    ),
    "logs",
  );

export async function getWorkspaceOverview(
  c: C,
  wsId: S,
  opts?: ApiReadOptions,
): Promise<T.WorkspaceOverview> {
  const snap: C = { serverUrl: c.serverUrl, apiKey: c.apiKey };
  try {
    return await api(snap).workspaces.overview(
      { params: { wsId } },
      readCallOptions(opts),
    );
  } catch (err) {
    if (!(err instanceof ApiClientError && err.status === 404)) throw err;
    const [detail, kbs, keys] = await Promise.all([
      getWorkspaceWithMembers(snap, wsId, opts),
      listKbs(snap, wsId, opts),
      listApiKeys(snap, wsId, opts).catch((fallbackErr) => {
        if (opts?.signal?.aborted) throw fallbackErr;
        return [];
      }),
    ]);
    const enriched = kbs.map((kb) => ({
      ...kb,
      stats: {
        pageCount: kb.pageCount ?? 0,
        sourceCount: 0,
        claimIssueCount: 0,
        pendingSourceCount: 0,
        errorSourceCount: 0,
        lastJobStatus: null,
        lastCompiledAt: null,
      },
    }));
    const totalPages = enriched.reduce((s, k) => s + k.stats.pageCount, 0);
    return {
      workspace: detail.workspace,
      summary: {
        kbCount: enriched.length,
        totalSources: 0,
        totalPages,
        totalClaimIssues: 0,
        memberCount: detail.members.length,
        apiKeyCount: keys.length,
      },
      kbs: enriched,
    };
  }
}

export const getWorkspaceWithMembers = (c: C, id: S, opts?: ApiReadOptions) =>
  api(c).workspaces.get({ params: { wsId: id } }, readCallOptions(opts));
export const updateWorkspaceMemberRole = async (
  c: C,
  w: S,
  id: S,
  role: T.RbacRole,
) =>
  unwrapKey<T.WorkspaceMember>(
    await api(c).workspaces.updateMemberRole({
      params: { wsId: w, memberId: id },
      body: { role },
    }),
    "member",
  );
export const removeWorkspaceMember = async (c: C, w: S, id: S) => {
  await api(c).workspaces.removeMember({
    params: { wsId: w, memberId: id },
  });
};
export const listApiKeys = async (c: C, id: S, opts?: ApiReadOptions) => {
  const client = api(c);
  return (
    await collectPages(
      async (page, pageSize, callOpts) =>
        unwrapItems<T.ApiKey>(
          await client.workspaces.listApiKeys(
            {
              params: { wsId: id },
              query: { page, pageSize },
            },
            callOpts,
          ),
          "apiKeys",
        ),
      opts,
    )
  ).items;
};
export async function createApiKey(c: C, id: S, b: T.CreateApiKeyInput) {
  const d = await api(c).workspaces.createApiKey({
    params: { wsId: id },
    body: b,
  });
  return { apiKey: d.apiKey, secretKey: d.secretKey ?? d.key ?? "" };
}
export const deleteApiKey = async (c: C, w: S, id: S) => {
  await api(c).workspaces.revokeApiKey({
    params: { wsId: w, keyId: id },
  });
};

export const listKbs = async (c: C, id: S, opts?: ApiReadOptions) => {
  const client = api(c);
  return (
    await collectPages(
      async (page, pageSize, callOpts) =>
        unwrapItems<T.KnowledgeBase>(
          await client.workspaces.listKbs(
            {
              params: { wsId: id },
              query: { page, pageSize },
            },
            callOpts,
          ),
          "kbs",
        ),
      opts,
    )
  ).items;
};
export const createKb = async (c: C, wsId: S, b: T.CreateKnowledgeBaseInput) =>
  unwrapKey<T.KnowledgeBase>(
    await api(c).workspaces.createKb(
      { params: { wsId }, body: b },
      { context: { clear: true } },
    ),
    "kb",
  );
export const updateKb = async (c: C, id: S, b: T.UpdateKnowledgeBaseInput) =>
  unwrapKey<T.KnowledgeBase>(
    await api(c).kbs.update({ params: { kbId: id }, body: b }),
    "kb",
  );
export const deleteKb = async (c: C, id: S) => {
  await api(c).kbs.delete({ params: { kbId: id } });
};
export const reindexKnowledgeBase = (c: C, id: S) =>
  api(c).kbs.reindex({ params: { kbId: id } });

export const getPageSample = async (c: C, id: S, opts?: ApiReadOptions) =>
  unwrapPaginated(
    unwrap200(
      await api(c).cachedKbRead.pages(
        {
          params: { kbId: id },
          query: { pageSize: "1" },
        },
        readCallOptions(opts),
      ),
    ),
    "pages",
  );
export const getSourceSample = async (c: C, id: S, opts?: ApiReadOptions) =>
  unwrapPaginated(
    await api(c).kbs.listSources(
      {
        params: { kbId: id },
        query: { pageSize: "1" },
      },
      readCallOptions(opts),
    ),
    "sources",
  );
export const checkScenarioImpact = (c: C, id: S, b: T.CheckDiffRequest) =>
  api(c).kbs.checkDiff({ params: { kbId: id }, body: b });
export const listScenarios = (c: C, id: S, opts?: ApiReadOptions) =>
  api(c).kbs.listScenarios({ params: { kbId: id } }, readCallOptions(opts));
export const readScenarioEvidence = (
  c: C,
  id: S,
  b: T.ReadScenarioEvidence,
  opts?: ApiReadOptions,
) =>
  api(c).kbs.readScenarioEvidence(
    { params: { kbId: id }, body: b },
    readCallOptions(opts),
  );
export const evaluateScenarios = (c: C, id: S, b: T.RunEvaluation) =>
  api(c).kbs.evaluateScenarios(
    { params: { kbId: id }, body: b },
    { context: { clear: true } },
  );
export const getScenarioEvaluations = (
  c: C,
  id: S,
  page = 1,
  opts?: ApiReadOptions,
) =>
  api(c).kbs.listScenarioEvaluations(
    {
      params: { kbId: id },
      query: { page: String(page), pageSize: "10" },
    },
    readCallOptions(opts),
  );
export const getScenarioEvaluation = (
  c: C,
  id: S,
  run: S,
  opts?: ApiReadOptions,
) =>
  api(c).kbs.getScenarioEvaluation(
    { params: { kbId: id, runId: run } },
    readCallOptions(opts),
  );
export const runScenarioAudit = (c: C, id: S, b: T.ScenarioAuditRequest = {}) =>
  api(c).livex.runScenarioAudit(
    { params: { kbId: id }, body: b },
    { context: { clear: true } },
  );
export const listScenarioAudits = (
  c: C,
  id: S,
  q: T.PaginationQuery = {},
  opts?: ApiReadOptions,
) =>
  api(c).livex.listScenarioAudits(
    {
      params: { kbId: id },
      query: serializePaginationQuery(q, WEB_PG_QUERY_OPTIONS),
    },
    readCallOptions(opts),
  );
export const getScenarioAudit = (
  c: C,
  id: S,
  auditId: S,
  opts?: ApiReadOptions,
) =>
  api(c).livex.getScenarioAudit(
    { params: { kbId: id, auditId } },
    readCallOptions(opts),
  );
export const listLedgers = (
  c: C,
  id: S,
  q: T.ListLedgersQuery = {},
  opts?: ApiReadOptions,
) => {
  const query = {
    ...serializePaginationQuery(q, WEB_PG_QUERY_OPTIONS),
    ...(optStr(q.taskKey) ? { taskKey: optStr(q.taskKey) } : {}),
    ...(q.status ? { status: q.status } : {}),
    ...(optStr(q.scenarioPath) ? { scenarioPath: optStr(q.scenarioPath) } : {}),
  };
  return api(c).livex.listLedgers(
    {
      params: { kbId: id },
      query: Object.keys(query).length ? query : undefined,
    },
    readCallOptions(opts),
  );
};
export const getLedger = (c: C, id: S, ledgerId: S, opts?: ApiReadOptions) =>
  api(c).livex.getLedger(
    { params: { kbId: id, ledgerId } },
    readCallOptions(opts),
  );
export const getBusinessGraph = (
  c: C,
  id: S,
  q: T.BusinessGraphQuery = {},
  opts?: ApiReadOptions,
) => {
  const kbIds = trimList(q.kbIds);
  const edgeTypes = trimList(q.edgeTypes);
  const nodeKinds = trimList(q.nodeKinds);
  const rootId = optStr(q.rootId);
  const depth = q.depth === undefined ? undefined : String(q.depth);
  const query = {
    ...(q.includeWorkspace !== undefined
      ? { includeWorkspace: String(q.includeWorkspace) }
      : {}),
    ...(kbIds ? { kbIds } : {}),
    ...(rootId ? { rootId } : {}),
    ...(depth ? { depth } : {}),
    ...(q.direction ? { direction: q.direction } : {}),
    ...(edgeTypes ? { edgeTypes } : {}),
    ...(nodeKinds ? { nodeKinds } : {}),
  };
  return api(c).livex.getBusinessGraph(
    {
      params: { kbId: id },
      query: Object.keys(query).length ? query : undefined,
    },
    readCallOptions(opts),
  );
};
export const analyzeImpact = (
  c: C,
  id: S,
  b: T.ImpactAnalysisQuery,
  opts?: ApiReadOptions,
) =>
  api(c).livex.analyzeImpact(
    { params: { kbId: id }, body: b },
    readCallOptions(opts),
  );
export const rerunBenchmark = (c: C, id: S, b: T.RerunBenchmarkInput) =>
  api(c).livex.rerunBenchmark(
    { params: { kbId: id }, body: b },
    { context: { clear: b.save !== false } },
  );
export const listBenchmarks = (
  c: C,
  id: S,
  q: T.PaginationQuery = {},
  opts?: ApiReadOptions,
) =>
  api(c).livex.listBenchmarks(
    {
      params: { kbId: id },
      query: serializePaginationQuery(q, WEB_PG_QUERY_OPTIONS),
    },
    readCallOptions(opts),
  );
export const getBenchmark = (c: C, id: S, runId: S, opts?: ApiReadOptions) =>
  api(c).livex.getBenchmark(
    { params: { kbId: id, runId } },
    readCallOptions(opts),
  );
export const generateEvalSuite = (
  c: C,
  id: S,
  b: Partial<T.GenerateEvalSuiteInput> = {},
) =>
  api(c).livex.generateEvalSuite(
    { params: { kbId: id }, body: b },
    { context: { clear: b.save !== false || Boolean(b.runImmediately) } },
  );
export const listEvalSuites = (
  c: C,
  id: S,
  q: T.PaginationQuery = {},
  opts?: ApiReadOptions,
) =>
  api(c).livex.listEvalSuites(
    {
      params: { kbId: id },
      query: serializePaginationQuery(q, WEB_PG_QUERY_OPTIONS),
    },
    readCallOptions(opts),
  );
export const runEvalSuite = (
  c: C,
  id: S,
  suiteId: S,
  b: Partial<T.RunEvalSuiteInput> = {},
) =>
  api(c).livex.runEvalSuite(
    { params: { kbId: id, suiteId }, body: b },
    { context: { clear: b.save !== false } },
  );

export const listPages = async (c: C, id: S, opts?: ApiReadOptions) => {
  const client = api(c);
  return (
    await collectPages(
      async (page, pageSize, callOpts) =>
        unwrapItems<T.OkfPageSummary>(
          unwrap200(
            await client.cachedKbRead.pages(
              {
                params: { kbId: id },
                query: { page, pageSize },
              },
              callOpts,
            ),
          ),
          "pages",
        ),
      opts,
    )
  ).items;
};
export const getPageContent = async (
  c: C,
  id: S,
  path: S,
  opts?: ApiReadOptions,
): Promise<T.PageContentResponse> =>
  unwrap200(
    await api(c).kbs.getPageContent(
      { params: { kbId: id }, query: { path } },
      readCallOptions(opts),
    ),
  );
export const upsertPageContent = async (
  c: C,
  kbId: S,
  b: T.UpsertOkfPageInput & { force?: boolean },
  opts?: { ifMatch?: S; force?: boolean },
) =>
  unwrap200(
    await api(c).kbs.upsertPageContent(
      {
        params: { kbId },
        query: opts?.force ? { force: "true" } : undefined,
        headers: opts?.ifMatch ? { "if-match": opts.ifMatch } : undefined,
        body: b,
      },
      { context: { clear: true } },
    ),
  );
export const deletePageContent = async (c: C, kbId: S, path: S) => {
  await api(c).kbs.deletePageContent(
    { params: { kbId }, query: { path } },
    { context: { clear: true } },
  );
};
export const rollbackPage = async (
  c: C,
  kbId: S,
  b: { path: S; revisionSha: S; message?: S },
) =>
  unwrapKey<T.OkfPage>(
    await api(c).kbs.rollbackPage(
      { params: { kbId }, body: b },
      { context: { clear: true } },
    ),
    "page",
  );
export const verifyPage = (c: C, id: S, b: T.VerifyPageInput & { page: S }) =>
  api(c).kbs.verifyPage(
    { params: { kbId: id }, body: { ...b, path: b.page } },
    { context: { clear: true } },
  );
export const migrateOkfV03 = (c: C, id: S, b: T.MigrateOkfV03Input = {}) =>
  api(c).kbs.migrateV03(
    { params: { kbId: id }, body: b },
    { context: { clear: !b.dryRun } },
  );
export const sharePattern = (c: C, id: S, b: T.SharePatternInput) =>
  api(c).kbs.sharePattern(
    { params: { kbId: id }, body: b },
    { context: { clear: !b.dryRun } },
  );
export const pullPatterns = (c: C, id: S, b: T.PullPatternsInput) =>
  api(c).kbs.pullPatterns(
    { params: { kbId: id }, body: b },
    { context: { clear: !b.dryRun } },
  );
export const getPageHistory = async (
  c: C,
  id: S,
  path: S,
  opts?: ApiReadOptions,
) =>
  unwrapList<T.PageRevision>(
    await api(c).kbs.getPageHistory(
      { params: { kbId: id }, query: { path } },
      readCallOptions(opts),
    ),
    "revisions",
  );
export const getPageDiff = async (
  c: C,
  id: S,
  path: S,
  from: S,
  to: S,
  opts?: ApiReadOptions,
) =>
  unwrapKey<T.PageDiff>(
    await api(c).kbs.getPageDiff(
      {
        params: { kbId: id },
        query: { path, from, to },
      },
      readCallOptions(opts),
    ),
    "diff",
  );
export const getKbActivity = (c: C, id: S, opts?: ApiReadOptions) =>
  api(c).kbs.getActivity({ params: { kbId: id } }, readCallOptions(opts));
export const getPageLinks = async (
  c: C,
  id: S,
  opts?: ApiReadOptions,
): Promise<{
  nodes: Pick<T.WikiNode, "id" | "title" | "links" | "backlinks">[];
}> => {
  const body = unwrap200(
    await api(c).cachedKbRead.graph(
      {
        params: { kbId: id },
        query: { view: "links" },
      },
      readCallOptions(opts),
    ),
  );
  return { nodes: body.nodes };
};
export const getClaimIssues = async (c: C, id: S, opts?: ApiReadOptions) => {
  const body = await api(c).kbs.getClaims(
    {
      params: { kbId: id },
      query: { view: "issues" },
    },
    readCallOptions(opts),
  );
  return { issues: body.issues };
};
export const getGraph = async (
  c: C,
  id: S,
  opts?: ApiReadOptions,
): Promise<T.WikiGraph> => {
  const body = unwrap200(
    await api(c).cachedKbRead.graph(
      { params: { kbId: id } },
      readCallOptions(opts),
    ),
  );
  if (!("edges" in body)) {
    throw new ApiClientError(500, "Unexpected compact graph response");
  }
  return body;
};
export const getClaims = async (
  c: C,
  id: S,
  opts?: ApiReadOptions,
): Promise<T.KbClaimsResponse> => {
  const body = await api(c).kbs.getClaims(
    { params: { kbId: id } },
    readCallOptions(opts),
  );
  return "pages" in body ? body : { pages: [], issues: body.issues };
};
export const exportOkf = async (c: C, id: S) =>
  unwrap200(await api(c).kbs.exportOkf({ params: { kbId: id } }));
export const lintKnowledgeBase = async (c: C, id: S, opts?: ApiReadOptions) =>
  unwrap200(
    await api(c).cachedKbRead.lint(
      { params: { kbId: id } },
      readCallOptions(opts),
    ),
  );
export const runFactSweep = async (c: C, id: S, b: T.FactSweepInput) =>
  (
    await api(c).kbs.runFactSweep(
      { params: { kbId: id }, body: b },
      { context: { clear: Boolean(b.applyAsProposals) } },
    )
  ).body;

export const listSources = async (c: C, id: S, opts?: ApiReadOptions) => {
  const client = api(c);
  return (
    await collectPages(
      async (page, pageSize, callOpts) =>
        unwrapItems<T.DataSource>(
          await client.kbs.listSources(
            {
              params: { kbId: id },
              query: { page, pageSize },
            },
            callOpts,
          ),
          "sources",
        ),
      opts,
    )
  ).items;
};
async function postSource(
  c: C,
  kbId: S,
  init: RequestInit,
): Promise<T.DataSource> {
  const reqAuthEpoch = authSessionEpoch;
  const res = await fetch(
    `${normalizeBaseUrl(c.serverUrl)}/api/v1/kbs/${encodeURIComponent(kbId)}/sources`,
    {
      ...init,
      method: "POST",
      credentials: "include",
    },
  );
  const text = await res.text();
  const parsed = parseBody(text, res.headers.get("content-type") ?? "");
  if (!res.ok) {
    if (res.status === 401 && reqAuthEpoch === authSessionEpoch) {
      for (const h of unauthCbs) h();
    }
    const info = parseErr(
      parsed ?? text,
      `Request failed (${res.status})`,
      res.headers.get("x-request-id")?.trim() || undefined,
      extractTraceparentTraceId(res.headers.get("traceparent")),
    );
    throw new ApiClientError(res.status, info.message, info);
  }
  clearApiCaches();
  return unwrapKey<T.DataSource>(parsed, "source");
}
export const uploadSourceFile = (
  c: C,
  kbId: S,
  file: File,
  name?: S,
): Promise<T.DataSource> => {
  const formData = new FormData();
  formData.append("file", file);
  const trimmed = optStr(name);
  if (trimmed) formData.append("name", trimmed);
  return postSource(c, kbId, {
    headers: authHeaders(c),
    body: formData,
  });
};
export const ingestUrlSource = (
  c: C,
  kbId: S,
  b: { type?: "url" | "git"; name?: S; uri: S },
): Promise<T.DataSource> =>
  postSource(c, kbId, {
    headers: authHeaders(c, { "Content-Type": "application/json" }),
    body: JSON.stringify({ ...b, type: b.type ?? "url" }),
  });
export const deleteSource = async (c: C, kbId: S, sourceId: S) => {
  await api(c).kbs.deleteSource(
    { params: { kbId, sourceId } },
    { context: { clear: true } },
  );
};
export const triggerCompile = async (
  c: C,
  kbId: S,
  b?: T.TriggerCompileJobInput,
) =>
  unwrapKey<T.CompileJob>(
    await api(c).kbs.triggerCompile(
      { params: { kbId }, body: b },
      { context: { clear: true } },
    ),
    "job",
  );
export const listRawFiles = (c: C, id: S, opts?: ApiReadOptions) =>
  api(c).kbs.listRawFiles({ params: { kbId: id } }, readCallOptions(opts));
export const getSourceContent = (c: C, k: S, id: S, opts?: ApiReadOptions) =>
  api(c).kbs.getSourceContent(
    { params: { kbId: k, sourceId: id } },
    readCallOptions(opts),
  );
export type ListSourceChunksParams = Pg & { q?: S };
export const listSourceChunks = async (
  c: C,
  k: S,
  id: S,
  o: ListSourceChunksParams = {},
  readOpts?: ApiReadOptions,
) => {
  const res = await api(c).kbs.listSourceChunks(
    {
      params: { kbId: k, sourceId: id },
      query: serializePaginationQuery(o, WEB_PG_QUERY_OPTIONS),
    },
    readCallOptions(readOpts),
  );
  return {
    source: res.source,
    chunks: res.chunks.map((ch) => ({
      ...ch,
      metadata: ch.metadata ? parseChunkMetadata(ch.metadata) : undefined,
    })),
    pagination: res.pagination,
  };
};
export const listJobsWithTotal = async (c: C, id: S, opts?: ApiReadOptions) => {
  const client = api(c);
  const { items: jobs, total } = await collectPages(
    async (page, pageSize, callOpts) =>
      unwrapItems<T.CompileJob>(
        await client.kbs.listJobs(
          {
            params: { kbId: id },
            query: { page, pageSize },
          },
          callOpts,
        ),
        "jobs",
      ),
    opts,
  );
  return { jobs, total };
};
export const listJobsPage = async (
  c: C,
  id: S,
  o: Pg = {},
  readOpts?: ApiReadOptions,
) =>
  unwrapPaginated(
    await api(c).kbs.listJobs(
      {
        params: { kbId: id },
        query: {
          page: String(o.page ?? 1),
          pageSize: String(o.pageSize ?? 1),
        },
      },
      readCallOptions(readOpts),
    ),
    "jobs",
  );
export const getJob = async (c: C, id: S, opts?: ApiReadOptions) =>
  unwrapKey<T.CompileJob>(
    await api(c).retrieval.getCompileJob(
      { params: { jobId: id } },
      readCallOptions(opts),
    ),
    "job",
  );

export const searchKb = (
  c: C,
  {
    signal,
    workspaceId,
    kbId,
    limit = 10,
    query,
    mode = "graph",
    trust,
    expandHops,
    includeRaw,
  }: {
    query: S;
    workspaceId?: S;
    kbId?: S;
    limit?: number;
    mode?: T.KbSearchMode;
    trust?: T.KbSearchTrust;
    expandHops?: 0 | 1;
    includeRaw?: boolean;
    signal?: AbortSignal;
  },
) =>
  api(c).retrieval.search(
    {
      body: {
        query,
        mode,
        trust,
        limit,
        ...(expandHops !== undefined && { expandHops }),
        ...(includeRaw !== undefined && { includeRaw }),
        ...(workspaceId && { workspaceId }),
        ...(kbId && { kbId, kbIds: [kbId] }),
      },
    },
    signal ? { signal } : undefined,
  );
export const readKbSections = (
  c: C,
  {
    signal,
    ...p
  }: {
    kbId: S;
    page: S;
    sections: S[];
    includeProvenance?: boolean;
    signal?: AbortSignal;
  },
) =>
  api(c).retrieval.read(
    { body: { ...p, includeProvenance: p.includeProvenance ?? true } },
    signal ? { signal } : undefined,
  );
export const getChatEndpointConfig = (c: C) => ({
  api: `${normalizeBaseUrl(c.serverUrl)}${CHAT_PATH}`,
  headers: authHeaders(c),
});

export const listChatSessions = async (
  c: C,
  id: S,
  o: Pg & { q?: S; kbId?: S } = {},
  opts?: ApiReadOptions,
) => {
  const kbId = optStr(o.kbId);
  const query = {
    ...serializePaginationQuery(o, WEB_PG_QUERY_OPTIONS),
    ...(kbId ? { kbId } : {}),
  };
  return unwrapPaginated(
    await api(c).chat.listSessions(
      {
        params: { wsId: id },
        query: Object.keys(query).length ? query : undefined,
      },
      readCallOptions(opts),
    ),
    "sessions",
  );
};
export const getChatSession = (c: C, id: S, opts?: ApiReadOptions) =>
  api(c).chat.getSession({ params: { sessionId: id } }, readCallOptions(opts));
export const updateChatSession = async (
  c: C,
  id: S,
  b: T.UpdateChatSessionInput,
) =>
  unwrapKey<T.ChatSession>(
    await api(c).chat.updateSession({ params: { sessionId: id }, body: b }),
    "session",
  );
export const deleteChatSession = async (c: C, id: S) => {
  await api(c).chat.deleteSession({ params: { sessionId: id } });
};
export const importChatSessions = (c: C, id: S, b: T.ImportChatSessionsInput) =>
  api(c).chat.importSessions({ params: { wsId: id }, body: b });
export const createChatShare = (c: C, id: S, b: T.ShareChatSessionInput = {}) =>
  api(c).chat.shareSession({ params: { sessionId: id }, body: b });
export const revokeChatShare = async (c: C, id: S) => {
  await api(c).chat.revokeSessionShare({ params: { sessionId: id } });
};
export const getSharedChatSession = (c: C, t: S) =>
  api(c).chat.getSharedSession({ params: { shareToken: t } });
export const submitChatFeedback = async (
  c: C,
  id: S,
  b: T.SubmitChatFeedbackInput,
) =>
  unwrapKey<T.ChatFeedback>(
    await api(c).chat.submitMessageFeedback({
      params: { messageId: id },
      body: b,
    }),
    "feedback",
  );
export const getKbQaProfile = (c: C, id: S, opts?: ApiReadOptions) =>
  api(c).kbs.getQaProfile({ params: { kbId: id } }, readCallOptions(opts));
export type ListKnowledgeRequestsParams = Pg & {
  scope?: "team" | "mine";
  status?: T.RequestStatus;
  q?: S;
};
export const listKnowledgeRequests = (
  c: C,
  id: S,
  o: ListKnowledgeRequestsParams = {},
  opts?: ApiReadOptions,
) => {
  const query = {
    ...serializePaginationQuery(o, WEB_PG_QUERY_OPTIONS),
    ...(o.scope ? { scope: o.scope } : {}),
    ...(o.status ? { status: o.status } : {}),
  };
  return api(c).kbs.listRequests(
    {
      params: { kbId: id },
      query: Object.keys(query).length ? query : undefined,
    },
    readCallOptions(opts),
  );
};
export const getKnowledgeRequest = async (
  c: C,
  kbId: S,
  requestId: S,
  scope?: "mine" | "team",
  opts?: ApiReadOptions,
) =>
  unwrapKey<T.KnowledgeRequest>(
    await api(c).kbs.getRequest(
      {
        params: { kbId, requestId },
        ...(scope ? { query: { scope } } : {}),
      },
      readCallOptions(opts),
    ),
    "request",
  );
export const submitKnowledgeRequest = async (c: C, id: S, b: { question: S }) =>
  unwrapKey<T.KnowledgeRequest>(
    await api(c).kbs.createRequest({ params: { kbId: id }, body: b }),
    "request",
  );
export const replyToRequest = async (
  c: C,
  id: S,
  rid: S,
  b: T.ReplyToRequestInput,
) =>
  unwrapKey<T.KnowledgeRequest>(
    await api(c).kbs.replyToRequest({
      params: { kbId: id, requestId: rid },
      body: b,
    }),
    "request",
  );

export type ListKbFeedbackParams = Pg & {
  status?: T.ChatGovernanceStatus | "pending";
  feedbackId?: S;
  rating?: T.ChatFeedbackRating;
  q?: S;
};
export const listKbFeedback = async (
  c: C,
  id: S,
  o: ListKbFeedbackParams = {},
  readOpts?: ApiReadOptions,
) => {
  const feedbackId = optStr(o.feedbackId);
  const query = {
    ...serializePaginationQuery(o, WEB_PG_QUERY_OPTIONS),
    ...(o.status ? { status: o.status } : {}),
    ...(feedbackId ? { feedbackId } : {}),
    ...(o.rating ? { rating: o.rating } : {}),
  };
  return unwrapPaginated(
    await api(c).chat.listKbFeedback(
      {
        params: { kbId: id },
        query: Object.keys(query).length ? query : undefined,
      },
      readCallOptions(readOpts),
    ),
    "feedback",
  );
};
export const updateKbFeedback = async (
  c: C,
  kb: S,
  id: S,
  b: T.UpdateChatFeedbackGovernanceInput,
) =>
  unwrapKey<T.ChatFeedback>(
    await api(c).chat.updateKbFeedbackGovernance({
      params: { kbId: kb, feedbackId: id },
      body: b,
    }),
    "feedback",
  );

export type ListKbProposalsParams = Pg & {
  status?: T.KbProposalStatus | "all";
  q?: S;
};
export async function listKbProposals(
  c: C,
  id: S,
  p: ListKbProposalsParams = {},
  readOpts?: ApiReadOptions,
): Promise<T.KbProposalListResponse> {
  const query = {
    ...serializePaginationQuery(p, WEB_PG_QUERY_OPTIONS),
    ...(p.status ? { status: p.status } : {}),
  };
  const d: T.KbProposalListResponse | T.KbProposal[] = await api(
    c,
  ).kbs.listProposals(
    {
      params: { kbId: id },
      query: Object.keys(query).length ? query : undefined,
    },
    readCallOptions(readOpts),
  );
  const items = Array.isArray(d) ? d : (d.items ?? []);
  return {
    items,
    pagination: Array.isArray(d) ? undefined : d.pagination,
    openCount:
      (!Array.isArray(d) && d.openCount) ||
      items.filter((i) => i.status === "open").length,
  };
}
export const getKbProposal = async (c: C, k: S, id: S, opts?: ApiReadOptions) =>
  unwrapKey<T.KbProposal>(
    await api(c).kbs.getProposal(
      { params: { kbId: k, proposalId: id } },
      readCallOptions(opts),
    ),
    "proposal",
  );
export const approveKbProposal = async (
  c: C,
  k: S,
  id: S,
  b: T.ReviewProposalInput = {},
) =>
  unwrapKey<T.KbProposal>(
    await api(c).kbs.approveProposal({
      params: { kbId: k, proposalId: id },
      body: b,
    }),
    "proposal",
  );
export const rejectKbProposal = async (
  c: C,
  k: S,
  id: S,
  b: T.ReviewProposalInput = {},
) =>
  unwrapKey<T.KbProposal>(
    await api(c).kbs.rejectProposal({
      params: { kbId: k, proposalId: id },
      body: b,
    }),
    "proposal",
  );
export const rebaseProposal = (c: C, k: S, id: S) =>
  api(c).livex.rebaseProposal(
    { params: { kbId: k, proposalId: id } },
    { context: { clear: true } },
  );

export const listSyncPlugins = async (c: C, opts?: ApiReadOptions) =>
  unwrapList<T.ConnectorPluginManifest>(
    await api(c).sync.listPlugins(undefined, readCallOptions(opts)),
    "plugins",
  );
export const createSyncConnection = async (
  c: C,
  kbId: S,
  b: T.CreateSyncConnectionInput,
) =>
  unwrapKey<T.ExternalSyncConnection>(
    await api(c).sync.createConnection(
      { params: { kbId }, body: b },
      { context: { clear: true } },
    ),
    "connection",
  );
export const deleteSyncConnection = async (c: C, kbId: S, connId: S) => {
  await api(c).sync.deleteConnection(
    { params: { kbId, connId } },
    { context: { clear: true } },
  );
};
export const testSyncConnection = (c: C, kbId: S, connId: S) =>
  api(c).sync.testConnection({ params: { kbId, connId } });
export const runSyncConnection = (c: C, kbId: S, connId: S) =>
  api(c).sync.runSync(
    { params: { kbId, connId } },
    { context: { clear: true } },
  );
export type ListSyncConnectionsParams = Pg & { q?: S };
export const listSyncConnections = async (
  c: C,
  id: S,
  o: ListSyncConnectionsParams = {},
  readOpts?: ApiReadOptions,
) =>
  unwrapPaginated(
    await api(c).sync.listConnections(
      {
        params: { kbId: id },
        query: serializePaginationQuery(o, WEB_PG_QUERY_OPTIONS),
      },
      readCallOptions(readOpts),
    ),
    "connections",
  );
export type ListSyncLogsParams = Pg;
export const listSyncLogs = async (
  c: C,
  k: S,
  id: S,
  o: ListSyncLogsParams = {},
  readOpts?: ApiReadOptions,
) =>
  unwrapPaginated(
    await api(c).sync.listRunLogs(
      {
        params: { kbId: k, connId: id },
        query: serializePaginationQuery(o, WEB_PG_QUERY_OPTIONS),
      },
      readCallOptions(readOpts),
    ),
    "logs",
  );
export type ListProvisioningOperationsParams = Pg & {
  kbId?: S;
  connectionId?: S;
};

export const listProvisioningOperations = (
  c: C,
  wsId: S,
  opts: ListProvisioningOperationsParams = {},
  readOpts?: ApiReadOptions,
) => {
  const kbId = optStr(opts.kbId);
  const connectionId = optStr(opts.connectionId);
  const query = {
    ...serializePaginationQuery(opts, WEB_PG_QUERY_OPTIONS),
    ...(kbId ? { kbId } : {}),
    ...(connectionId ? { connectionId } : {}),
  };
  return api(c).sync.listProvisioningOperations(
    {
      params: { wsId },
      query: Object.keys(query).length ? query : undefined,
    },
    readCallOptions(readOpts),
  );
};

export type ListKbFaqsParams = Pg & { q?: S; enabledOnly?: boolean };
export async function listKbFaqs(
  c: C,
  id: S,
  p: ListKbFaqsParams = {},
  readOpts?: ApiReadOptions,
): Promise<T.KbFaqListResponse> {
  const query = {
    ...serializePaginationQuery(p, WEB_PG_QUERY_OPTIONS),
    ...(p.enabledOnly !== undefined
      ? { enabledOnly: String(p.enabledOnly) }
      : {}),
  };
  const d: T.KbFaqListResponse | T.KbFaq[] = await api(c).kbs.listFaqs(
    {
      params: { kbId: id },
      query: Object.keys(query).length ? query : undefined,
    },
    readCallOptions(readOpts),
  );
  if (!Array.isArray(d))
    return { items: d.items ?? [], pagination: d.pagination };
  return {
    items: d,
    pagination: {
      page: p.page ?? 1,
      pageSize: p.pageSize ?? Math.max(d.length, 1),
      total: d.length,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
      nextCursor: null,
    },
  };
}
export const createKbFaq = async (c: C, id: S, b: T.CreateKbFaqInput) =>
  unwrapKey<T.KbFaq>(
    await api(c).kbs.createFaq({ params: { kbId: id }, body: b }),
    "faq",
  );
export const updateKbFaq = async (c: C, kb: S, id: S, b: T.UpdateKbFaqInput) =>
  unwrapKey<T.KbFaq>(
    await api(c).kbs.updateFaq({ params: { kbId: kb, faqId: id }, body: b }),
    "faq",
  );
export const deleteKbFaq = async (c: C, k: S, id: S) => {
  await api(c).kbs.deleteFaq({ params: { kbId: k, faqId: id } });
};
export async function createKbFaqFromFeedback(
  c: C,
  id: S,
  b: T.CreateKbFaqFromFeedbackInput,
) {
  const d = (await api(c).kbs.createFaqFromFeedback({
    params: { kbId: id },
    body: b,
  })) as { faq?: T.KbFaq; feedback?: T.ChatFeedback } & Partial<T.KbFaq>;
  return { faq: d.faq ?? (d as T.KbFaq), feedback: d.feedback };
}
export const getWorkspaceUsage = async (
  c: C,
  id: S,
  days = 30,
  opts?: ApiReadOptions,
) =>
  unwrapKey<T.WorkspaceUsageSummary>(
    await api(c).workspaces.usage(
      {
        params: { wsId: id },
        query: { days: String(days) },
      },
      readCallOptions(opts),
    ),
    "usage",
  );
