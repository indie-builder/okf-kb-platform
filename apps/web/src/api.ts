import type * as T from "./types";

type C = T.ApiConfig;
type S = string;
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type QVal = S | number | boolean | readonly S[] | undefined;
type Pg = { page?: number; pageSize?: number };
interface Opts {
  body?: unknown;
  headers?: Record<S, S>;
  signal?: AbortSignal;
  idem?: S | true;
  clear?: boolean;
}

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
const inflight = new Map<S, Promise<unknown>>();
const recentGets = new Map<S, { exp: number; data: unknown }>();
const unauthCbs = new Set<() => void>();

const e = encodeURIComponent;
const baseUrl = (c: C) => c.serverUrl.trim().replace(/\/+$/, "");
const wsP = (id: S, sub = "") => `/api/v1/workspaces/${e(id)}${sub}`;
const kbP = (id: S, sub = "") => `/api/v1/kbs/${e(id)}${sub}`;
const authP = (sub: S) => `/api/v1/auth/${sub}`;
const chatP = (sub: S) => `/api/v1/chat/${sub}`;
const str = (v: unknown) =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

const authHeaders = (c: C, extra?: Record<S, S>): Record<S, S> => {
  const k = c.apiKey.trim();
  return k
    ? { ...extra, Authorization: `Bearer ${k}`, "X-API-Key": k }
    : { ...extra };
};

function parseErr(payload: unknown, fb: S, rHdr?: S | null, tHdr?: S | null) {
  const req0 = rHdr?.trim() || undefined;
  const tp = tHdr?.trim().split("-");
  const tr0 =
    tp && tp.length >= 4 && /^[0-9a-f]{32}$/i.test(tp[1] ?? "")
      ? tp[1]
      : undefined;
  if (typeof payload === "string" && payload.trim())
    return { message: payload.trim(), requestId: req0, traceId: tr0 };
  if (payload && typeof payload === "object") {
    const r = payload as Record<S, unknown>;
    const requestId = str(r.requestId) ?? req0;
    const traceId = str(r.traceId) ?? tr0;
    if (r.error && typeof r.error === "object") {
      const n = r.error as Record<S, unknown>;
      return {
        message: str(n.message) ?? fb,
        code: str(n.code),
        requestId: str(n.requestId) ?? requestId,
        traceId: str(n.traceId) ?? traceId,
        details: n.details ?? payload,
      };
    }
    const msg = str(r.error) ?? str(r.message);
    if (msg) return { message: msg, requestId, traceId, details: payload };
  }
  return { message: fb, requestId: req0, traceId: tr0, details: payload };
}

export const onApiUnauthorized = (h: () => void): (() => void) => {
  unauthCbs.add(h);
  return () => void unauthCbs.delete(h);
};
export const clearApiCaches = (): void => {
  etagCache.clear();
  recentGets.clear();
  inflight.clear();
};

const SELF_AUTH = new Set(
  ["status", "me", "login", "register", "setup"].map(authP),
);
const NO_PRE = [
  "/api/v1/jobs/",
  "/health",
  "/api/v1/auth/",
  "/api/v1/users/me",
  "/api/v1/chat/",
];
const NO_SUB = [
  "/chat/sessions",
  "/proposals",
  "/faqs",
  "/usage",
  "/lint",
  "/ledgers",
  "/scenarios/audits",
  "/benchmarks",
  "/eval-suites",
  "/sync/operations",
];
const cacheable = (p: S) =>
  !NO_PRE.some((x) => p.startsWith(x)) && !NO_SUB.some((x) => p.includes(x));
const genIdem = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `okf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function qs(p: Record<S, QVal>) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) {
    const val =
      typeof v === "object"
        ? v
            .map((x) => x.trim())
            .filter(Boolean)
            .join(",")
        : typeof v === "string"
          ? v.trim()
          : v;
    if (val !== undefined && val !== "") sp.set(k, String(val));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
const rawQs = (p: Record<S, S>) => `?${new URLSearchParams(p).toString()}`;
const parseBody = (t: S, ct: S): unknown =>
  !t
    ? undefined
    : ct.includes("application/json") || t[0] === "{" || t[0] === "["
      ? (JSON.parse(t) as unknown)
      : t;

async function req<R>(c: C, method: Method, path: S, o: Opts = {}): Promise<R> {
  const url = `${baseUrl(c)}${path}`;
  const isGet = method === "GET";
  const key = `${url}\0${c.apiKey.trim()}`;

  if (!isGet) recentGets.clear();
  if (isGet && !o.signal) {
    const inf = inflight.get(key);
    if (inf) return inf as Promise<R>;
    if (cacheable(path)) {
      const rec = recentGets.get(key);
      if (rec && rec.exp > Date.now()) return rec.data as R;
      recentGets.delete(key);
    }
  }

  const exec = async (): Promise<R> => {
    const isForm = o.body instanceof FormData;
    const body =
      o.body === undefined
        ? undefined
        : isForm
          ? (o.body as FormData)
          : JSON.stringify(o.body);
    const cached = isGet ? etagCache.get(key) : undefined;
    const headers: Record<S, S> = {
      ...authHeaders(
        c,
        isForm || body === undefined
          ? undefined
          : { "Content-Type": "application/json" },
      ),
      ...(o.idem && {
        "Idempotency-Key": o.idem === true ? genIdem() : o.idem,
      }),
      ...(cached && { "If-None-Match": cached.etag }),
      ...o.headers,
    };
    const res = await fetch(url, {
      method,
      body,
      signal: o.signal,
      credentials: "include",
      headers,
    });
    if (res.status === 304 && cached) {
      if (isGet && cacheable(path))
        recentGets.set(key, { exp: Date.now() + 1200, data: cached.data });
      return cached.data as R;
    }
    const parsed = parseBody(
      await res.text(),
      res.headers.get("content-type") ?? "",
    );
    if (!res.ok) {
      if (
        res.status === 401 &&
        !SELF_AUTH.has(path) &&
        !path.startsWith("/api/v1/auth/invitations/")
      )
        for (const h of unauthCbs) h();
      const info = parseErr(
        parsed,
        `Request failed (${res.status})`,
        res.headers.get("x-request-id"),
        res.headers.get("traceparent"),
      );
      throw new ApiClientError(res.status, info.message, info);
    }
    if (isGet) {
      const etag = res.headers.get("etag");
      if (etag) {
        etagCache.delete(key);
        etagCache.set(key, { etag, data: parsed });
        if (etagCache.size > 200)
          etagCache.delete(etagCache.keys().next().value as S);
      }
      if (cacheable(path))
        recentGets.set(key, { exp: Date.now() + 1200, data: parsed });
    } else if (o.clear) clearApiCaches();
    return parsed as R;
  };

  if (!isGet || o.signal) return exec();
  const p = exec().finally(() => void inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const get = <R>(c: C, p: S) => req<R>(c, "GET", p);
const post = <R>(c: C, p: S, body?: unknown, o?: Opts) =>
  req<R>(c, "POST", p, { ...o, body });
const del = async (c: C, p: S, clear?: boolean) => {
  await req(c, "DELETE", p, clear ? { clear } : undefined);
};
const rk = async <V>(c: C, m: Method, p: S, k: S, o?: Opts): Promise<V> => {
  const d = await req<Record<S, unknown>>(c, m, p, o);
  return (d[k] ?? d) as V;
};
const postK = <V>(c: C, p: S, k: S, body?: unknown, o?: Opts) =>
  rk<V>(c, "POST", p, k, { ...o, body });
const patchK = <V>(c: C, p: S, k: S, body?: unknown) =>
  rk<V>(c, "PATCH", p, k, { body });
const reqL = async <V>(
  c: C,
  m: Method,
  p: S,
  k: S,
  body?: unknown,
): Promise<V[]> => {
  const d = await req<V[] | Record<S, V[] | undefined>>(
    c,
    m,
    p,
    body === undefined ? undefined : { body },
  );
  return Array.isArray(d) ? d : (d[k] ?? []);
};
const getP = async <K extends S, V>(c: C, p: S, k: K) => {
  const d = await get<
    V[] | (Partial<Record<K, V[]>> & { pagination?: T.PaginationMeta })
  >(c, p);
  return (
    Array.isArray(d)
      ? { [k]: d }
      : { [k]: d[k] ?? [], pagination: d.pagination }
  ) as Record<K, V[]> & { pagination?: T.PaginationMeta };
};
async function allP<V>(c: C, base: S, k: S): Promise<V[]> {
  const out: V[] = [];
  const sep = base.includes("?") ? "&" : "?";
  for (let page = 1; page <= 50; page += 1) {
    const d = await get<
      V[] | (Record<S, unknown> & { pagination?: T.PaginationMeta })
    >(c, `${base}${sep}page=${page}&pageSize=100`);
    const items = Array.isArray(d) ? d : ((d[k] as V[] | undefined) ?? []);
    out.push(...items);
    const pg = Array.isArray(d) ? undefined : d.pagination;
    if (!(pg?.hasNext || pg?.hasMore) || !items.length) break;
  }
  return out;
}

const kbGet =
  <R>(sub: S) =>
  (c: C, id: S) =>
    get<R>(c, kbP(id, sub));
const kbAll =
  <V>(sub: S, k: S) =>
  (c: C, id: S) =>
    allP<V>(c, kbP(id, sub), k);
const wsAll =
  <V>(sub: S, k: S) =>
  (c: C, id: S) =>
    allP<V>(c, wsP(id, sub), k);
const kbDel = (sub: S) => (c: C, k: S, id: S) =>
  del(c, kbP(k, `${sub}/${e(id)}`));
const wsDel = (sub: S) => (c: C, w: S, id: S) =>
  del(c, wsP(w, `${sub}/${e(id)}`));
const kbPost =
  <R, B>(sub: S, clear?: boolean) =>
  (c: C, id: S, b: B) =>
    post<R>(c, kbP(id, sub), b, clear ? { clear } : undefined);
const kbPostK =
  <V, B>(sub: S, k: S, idem?: boolean) =>
  (c: C, id: S, b: B, ik?: S) =>
    postK<V>(c, kbP(id, sub), k, b, idem ? { idem: ik ?? true } : undefined);
const kbPatchK =
  <V, B>(sub: S, k: S) =>
  (c: C, kb: S, id: S, b: B) =>
    patchK<V>(c, kbP(kb, `${sub}/${e(id)}`), k, b);
const authPost =
  <R, B>(sub: S) =>
  (c: C, b: B) =>
    post<R>(c, authP(sub), b, { clear: true });

export const checkHealth = (c: C) => get<T.HealthResponse>(c, "/health");

export async function getHealthReady(c: C): Promise<T.HealthReadyResponse> {
  const res = await fetch(`${baseUrl(c)}/health/ready`, {
    credentials: "include",
    headers: authHeaders(c),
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
    const fb = await checkHealth(c);
    return {
      status: fb.status === "ok" ? "ok" : "degraded",
      runtime: fb.runtime,
      storageMode: fb.storageMode,
      version: fb.version,
    };
  }
  const info = parseErr(
    parsed ?? text,
    `Health probe failed (${res.status})`,
    res.headers.get("x-request-id"),
    res.headers.get("traceparent"),
  );
  throw new ApiClientError(res.status, info.message, info);
}

export const getAuthStatus = (c: C) => get<T.AuthStatus>(c, authP("status"));
export const setupAdmin = authPost<T.SetupResponse, T.SetupInput>("setup");
export const login = authPost<T.LoginResponse, T.LoginInput>("login");
export const register = authPost<T.RegisterResponse, T.RegisterInput>(
  "register",
);
export const logout = (c: C) =>
  post<{ ok: boolean }>(c, authP("logout"), undefined, { clear: true });
export const logoutAll = (c: C) =>
  post<{ revokedCount: number }>(c, authP("logout-all"), undefined, {
    clear: true,
  });
export const getAuthMe = (c: C) => get<T.AuthMeResponse>(c, authP("me"));
export const listSessions = (c: C) =>
  reqL<T.SessionInfo>(c, "GET", authP("sessions"), "sessions");
export const revokeSession = (c: C, id: S) =>
  del(c, authP(`sessions/${e(id)}`));
export const getInvitation = (c: C, t: S) =>
  get<T.InvitationPreviewResponse>(c, authP(`invitations/${e(t)}`));
export const acceptInvitation = (c: C, t: S, b: T.AcceptInvitationInput) =>
  post<T.AcceptInvitationResponse>(c, authP(`invitations/${e(t)}/accept`), b, {
    clear: true,
  });
export const updateMyProfile = (c: C, b: T.UpdateProfileInput) =>
  patchK<T.User>(c, "/api/v1/users/me", "user", b);
export const changeMyPassword = (c: C, b: T.ChangePasswordInput) =>
  post<{ ok: boolean }>(c, "/api/v1/users/me/password", b);

export const listWorkspaces = (c: C) =>
  allP<T.Workspace>(c, "/api/v1/workspaces", "workspaces");
export const createWorkspace = (c: C, b: T.CreateWorkspaceInput) =>
  postK<T.Workspace>(c, "/api/v1/workspaces", "workspace", b);
export const updateWorkspace = (c: C, id: S, b: T.UpdateWorkspaceInput) =>
  patchK<T.Workspace>(c, wsP(id), "workspace", b);
export const deleteWorkspace = (c: C, id: S) => del(c, wsP(id), true);
export const transferWorkspaceOwnership = (
  c: C,
  id: S,
  b: T.TransferOwnershipInput,
) =>
  reqL<T.WorkspaceMember>(
    c,
    "POST",
    wsP(id, "/transfer-ownership"),
    "members",
    b,
  );
export const listInvitations = (c: C, id: S) =>
  reqL<T.WorkspaceInvitation>(c, "GET", wsP(id, "/invitations"), "invitations");
export const createInvitation = (
  c: C,
  id: S,
  b: T.CreateWorkspaceInvitationInput,
) => post<T.CreateInvitationResponse>(c, wsP(id, "/invitations"), b);
export const revokeInvitation = wsDel("/invitations");
export const listPlatformUsers = (c: C, page: number, q: string) =>
  getP<"users", T.User>(
    c,
    `/api/v1/admin/users${qs({ page, q: q || undefined, pageSize: 25 })}`,
    "users",
  );
export const updatePlatformUser = (
  c: C,
  id: S,
  patch: T.AdminUpdateUserInput,
) => patchK<T.User>(c, `/api/v1/admin/users/${e(id)}`, "user", patch);
export const listAuditLogs = (
  c: C,
  id: S,
  o: Pg & { q?: string; role?: T.RbacRole; authType?: T.AuthType } = {},
) =>
  getP<"logs", T.AuditLog>(
    c,
    wsP(
      id,
      `/audit-logs${qs({ ...o, page: o.page ?? 1, pageSize: o.pageSize ?? 25 })}`,
    ),
    "logs",
  );

export async function getWorkspaceOverview(
  c: C,
  wsId: S,
): Promise<T.WorkspaceOverview> {
  try {
    return await get<T.WorkspaceOverview>(c, wsP(wsId, "/overview"));
  } catch (err) {
    if (!(err instanceof ApiClientError && err.status === 404)) throw err;
    const [detail, kbs, keys] = await Promise.all([
      getWorkspaceWithMembers(c, wsId),
      listKbs(c, wsId),
      listApiKeys(c, wsId).catch(() => []),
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

export const getWorkspaceWithMembers = (c: C, id: S) =>
  get<T.WorkspaceDetailResponse>(c, wsP(id));
export const addWorkspaceMember = (c: C, id: S, b: T.AddWorkspaceMemberInput) =>
  postK<T.WorkspaceMember>(c, wsP(id, "/members"), "member", b);
export const updateWorkspaceMemberRole = (
  c: C,
  w: S,
  id: S,
  role: T.RbacRole,
) =>
  patchK<T.WorkspaceMember>(c, wsP(w, `/members/${e(id)}`), "member", { role });
export const removeWorkspaceMember = wsDel("/members");
export const listApiKeys = wsAll<T.ApiKey>("/api-keys", "apiKeys");
export async function createApiKey(c: C, id: S, b: T.CreateApiKeyInput) {
  const d = await post<{ apiKey: T.ApiKey; secretKey?: S; key?: S }>(
    c,
    wsP(id, "/api-keys"),
    b,
  );
  return { apiKey: d.apiKey, secretKey: d.secretKey ?? d.key ?? "" };
}
export const deleteApiKey = wsDel("/api-keys");

export const listKbs = wsAll<T.KnowledgeBase>("/kbs", "kbs");
export const createKb = (c: C, id: S, b: T.CreateKnowledgeBaseInput, ik?: S) =>
  postK<T.KnowledgeBase>(c, wsP(id, "/kbs"), "kb", b, { idem: ik ?? true });
export const updateKb = (c: C, id: S, b: T.UpdateKnowledgeBaseInput) =>
  patchK<T.KnowledgeBase>(c, kbP(id), "kb", b);
export const deleteKb = (c: C, id: S) => del(c, kbP(id));
export const reindexKnowledgeBase = (c: C, id: S) =>
  post<T.KbReindexResult>(c, kbP(id, "/reindex"));

export const getPageSample = (c: C, id: S) =>
  getP<"pages", T.OkfPageSummary>(c, kbP(id, "/pages?pageSize=1"), "pages");
export const getSourceSample = (c: C, id: S) =>
  getP<"sources", T.DataSource>(c, kbP(id, "/sources?pageSize=1"), "sources");
export const checkScenarioImpact = kbPost<
  T.CheckDiffResponse,
  T.CheckDiffRequest
>("/claims/check-diff");
export const listScenarios = kbGet<T.ScenarioList>("/scenarios");
export const saveScenario = kbPost<
  T.UpsertPageResponse | { proposal: T.KbProposal },
  T.SaveScenario
>("/scenarios", true);
export const saveDomain = kbPost<
  T.UpsertPageResponse | { proposal: T.KbProposal },
  T.SaveDomain
>("/domains", true);
export const compileScenario = (c: C, id: S, b: T.ScenarioCompile = {}) =>
  post<T.ScenarioCompilation>(
    c,
    kbP(id, "/scenarios/compile"),
    b,
    b.escalateGaps ? { clear: true } : undefined,
  );
export const readScenarioEvidence = kbPost<
  T.ScenarioEvidenceResult,
  T.ReadScenarioEvidence
>("/scenarios/evidence");
export const evaluateScenarios = kbPost<T.EvaluationRun, T.RunEvaluation>(
  "/scenarios/evaluate",
  true,
);
export const getScenarioEvaluations = (c: C, id: S, page: number) =>
  get<T.EvaluationHistory>(
    c,
    kbP(id, `/scenarios/evaluations${qs({ page, pageSize: 10 })}`),
  );
export const getScenarioEvaluation = (c: C, id: S, run: S) =>
  get<T.EvaluationRun>(c, kbP(id, `/scenarios/evaluations/${e(run)}`));
export const runScenarioAudit = (c: C, id: S, b: T.ScenarioAuditRequest = {}) =>
  post<T.ScenarioAuditRun>(c, kbP(id, "/scenarios/audit"), b, { clear: true });
export const listScenarioAudits = (c: C, id: S, q: T.PaginationQuery = {}) =>
  get<T.ScenarioAuditHistory>(c, kbP(id, `/scenarios/audits${qs(q)}`));
export const getScenarioAudit = (c: C, id: S, auditId: S) =>
  get<T.ScenarioAuditRun>(c, kbP(id, `/scenarios/audits/${e(auditId)}`));
export const openLedger = kbPost<T.VerificationLedger, T.OpenLedgerInput>(
  "/ledgers",
);
export const listLedgers = (c: C, id: S, q: T.ListLedgersQuery = {}) =>
  get<T.LedgerListResponse>(c, kbP(id, `/ledgers${qs(q)}`));
export const getLedger = (c: C, id: S, ledgerId: S) =>
  get<T.VerificationLedger>(c, kbP(id, `/ledgers/${e(ledgerId)}`));
export const recordLedgerEvent = (
  c: C,
  id: S,
  ledgerId: S,
  b: T.RecordLedgerEventInput,
) =>
  post<T.LedgerEventResponse>(c, kbP(id, `/ledgers/${e(ledgerId)}/events`), b);
export const getBusinessGraph = (c: C, id: S, q: T.BusinessGraphQuery = {}) =>
  get<T.BusinessGraphResponse>(c, kbP(id, `/business-graph${qs(q)}`));
export const analyzeImpact = kbPost<
  T.ImpactAnalysisResponse,
  T.ImpactAnalysisQuery
>("/impact-analysis");
export const runBenchmark = (c: C, id: S, b: T.RunBenchmarkInput) =>
  post<T.BenchmarkRun>(c, kbP(id, "/benchmarks/run"), b, {
    clear: b.save !== false,
  });
export const rerunBenchmark = (c: C, id: S, b: T.RerunBenchmarkInput) =>
  post<T.BenchmarkRun>(c, kbP(id, "/benchmarks/rerun"), b, {
    clear: b.save !== false,
  });
export const listBenchmarks = (c: C, id: S, q: T.PaginationQuery = {}) =>
  get<T.BenchmarkHistory>(c, kbP(id, `/benchmarks${qs(q)}`));
export const getBenchmark = (c: C, id: S, runId: S) =>
  get<T.BenchmarkRun>(c, kbP(id, `/benchmarks/${e(runId)}`));
export const generateEvalSuite = (
  c: C,
  id: S,
  b: Partial<T.GenerateEvalSuiteInput> = {},
) =>
  post<T.GenerateEvalSuiteResponse>(c, kbP(id, "/eval-suites/generate"), b, {
    clear: b.save !== false || Boolean(b.runImmediately),
  });
export const listEvalSuites = (c: C, id: S, q: T.PaginationQuery = {}) =>
  get<T.EvalSuiteListResponse>(c, kbP(id, `/eval-suites${qs(q)}`));
export const getEvalSuite = (c: C, id: S, suiteId: S) =>
  get<T.EvalSuite>(c, kbP(id, `/eval-suites/${e(suiteId)}`));
export const deleteEvalSuite = (c: C, id: S, suiteId: S) =>
  req<{ deleted: boolean; suiteId: string }>(
    c,
    "DELETE",
    kbP(id, `/eval-suites/${e(suiteId)}`),
    { clear: true },
  );
export const runEvalSuite = (
  c: C,
  id: S,
  suiteId: S,
  b: Partial<T.RunEvalSuiteInput> = {},
) =>
  post<T.EvalSuiteRunResponse>(
    c,
    kbP(id, `/eval-suites/${e(suiteId)}/run`),
    b,
    { clear: b.save !== false },
  );

export const listPages = kbAll<T.OkfPageSummary>("/pages", "pages");
export const getPageContent = (c: C, id: S, path: S) =>
  get<T.PageContentResponse>(c, kbP(id, `/pages/content${rawQs({ path })}`));
export const savePageContent = (
  c: C,
  id: S,
  b: { path: S; markdown: S; commitMessage?: S; expectedVersionHash?: S },
) =>
  req<T.UpsertPageResponse>(c, "PUT", kbP(id, "/pages/content"), {
    body: b,
    headers: b.expectedVersionHash
      ? { "If-Match": `"${b.expectedVersionHash}"` }
      : undefined,
  });
export const verifyPage = (c: C, id: S, b: T.VerifyPageInput & { page: S }) =>
  post<T.VerifyPageResponse>(
    c,
    kbP(id, "/pages/verify"),
    { ...b, path: b.page },
    { clear: true },
  );
export const migrateOkfV03 = (c: C, id: S, b: T.MigrateOkfV03Input = {}) =>
  post<T.MigrateOkfV03Response>(c, kbP(id, "/migrate-v03"), b, {
    clear: !b.dryRun,
  });
export const sharePattern = (c: C, id: S, b: T.SharePatternInput) =>
  post<T.SharePatternResponse>(c, kbP(id, "/patterns/share"), b, {
    clear: !b.dryRun,
  });
export const pullPatterns = (c: C, id: S, b: T.PullPatternsInput) =>
  post<T.PullPatternsResponse>(c, kbP(id, "/patterns/pull"), b, {
    clear: !b.dryRun,
  });
export const reconcilePageClaims = kbPost<
  T.ReconcilePageClaimsResponse,
  { path: S; operations: T.ClaimOperation[] }
>("/pages/claims");
export const deletePage = (c: C, id: S, path: S) =>
  del(c, kbP(id, `/pages/content${rawQs({ path })}`));
export const getPageHistory = (c: C, id: S, path: S) =>
  reqL<T.PageRevision>(
    c,
    "GET",
    kbP(id, `/pages/history${rawQs({ path })}`),
    "revisions",
  );
export const getPageDiff = (c: C, id: S, path: S, from: S, to: S) =>
  rk<T.PageDiff>(
    c,
    "GET",
    kbP(id, `/pages/diff${rawQs({ path, from, to })}`),
    "diff",
  );
export const rollbackPage = (c: C, id: S, path: S, sha: S, message?: S) =>
  postK<T.OkfPage>(c, kbP(id, "/pages/rollback"), "page", {
    path,
    targetSha: sha,
    revisionSha: sha,
    message,
  });
export const getKbActivity = kbGet<T.KbActivity>("/activity");
export const getPageLinks = kbGet<{
  nodes: Pick<T.WikiNode, "id" | "title" | "links" | "backlinks">[];
}>("/graph?view=links");
export const getClaimIssues = kbGet<{ issues: T.GroundingIssue[] }>(
  "/claims?view=issues",
);
export const getGraph = kbGet<T.WikiGraph>("/graph");
export const getClaims = kbGet<T.KbClaimsResponse>("/claims");
export const exportOkf = kbGet<T.ExportOkfBundleResponse>("/export/okf");
export const exportOkfBundle = exportOkf;
export const exportOkfViz = kbGet<string>("/export/viz");
export const importOkfBundle = kbPost<
  T.ImportOkfBundleResponse,
  Omit<T.ImportOkfBundleInput, "files"> & {
    files: Array<T.ImportOkfFile & { encoding?: T.BundleFileEncoding }>;
    portable?: boolean;
  }
>("/import/okf", true);
export const moveOkfPage = kbPost<T.MoveOkfPageResponse, T.MoveOkfPageInput>(
  "/pages/move",
  true,
);
export const lintKnowledgeBase = kbGet<T.OkfLintReportResponse>("/lint");
export const checkDuplicatePages = (
  c: C,
  id: S,
  b: T.CheckDuplicatePagesInput,
  signal?: AbortSignal,
) =>
  post<T.CheckDuplicatePagesResponse>(c, kbP(id, "/pages/check-duplicate"), b, {
    signal,
  });
export const runFactSweep = (c: C, id: S, b: T.FactSweepInput) =>
  post<T.FactSweepResponse>(c, kbP(id, "/facts/sweep"), b, {
    clear: Boolean(b.applyAsProposals),
  });

export const listSources = kbAll<T.DataSource>("/sources", "sources");
export const listRawFiles = kbGet<{ files: { path: string; title: string }[] }>(
  "/raw-files",
);
export const getSourceContent = (c: C, k: S, id: S) =>
  get<{ source: T.DataSource; markdown: string; untrusted: true }>(
    c,
    kbP(k, `/sources/${e(id)}/content`),
  );
export const listSourceChunks = (c: C, k: S, id: S, o: Pg & { q?: S } = {}) =>
  get<T.SourceChunkListResponse>(c, kbP(k, `/sources/${e(id)}/chunks${qs(o)}`));
export function uploadSourceFile(c: C, id: S, file: File, name?: S) {
  const form = new FormData();
  form.append("file", file);
  if (name?.trim()) form.append("name", name.trim());
  return postK<T.DataSource>(c, kbP(id, "/sources"), "source", form);
}

export interface CreateSourceJsonPayload {
  type: T.DataSourceType;
  name: S;
  uri?: S;
  content?: S;
  filename?: S;
  mimeType?: S;
  url?: S;
  repoUrl?: S;
  config?: Record<S, unknown>;
}

export const createSourceJson = kbPostK<T.DataSource, CreateSourceJsonPayload>(
  "/sources",
  "source",
);
export const syncSource = (c: C, k: S, id: S) =>
  post<{ source: T.DataSource; driftIssues?: T.GroundingIssue[] }>(
    c,
    kbP(k, `/sources/${e(id)}/sync`),
  );
export const deleteSource = kbDel("/sources");
export const triggerCompile = kbPostK<T.CompileJob, T.TriggerCompileOptions>(
  "/compile",
  "job",
  true,
);
export const listJobs = kbAll<T.CompileJob>("/jobs", "jobs");
export const getJob = (c: C, id: S) =>
  rk<T.CompileJob>(c, "GET", `/api/v1/jobs/${e(id)}`, "job");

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
  post<T.KbSearchResponse>(
    c,
    "/api/v1/search",
    {
      query,
      mode,
      trust,
      limit,
      ...(expandHops !== undefined && { expandHops }),
      ...(includeRaw !== undefined && { includeRaw }),
      ...(workspaceId && { workspaceId }),
      ...(kbId && { kbId, kbIds: [kbId] }),
    },
    { signal },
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
  post<T.KbReadResponse>(
    c,
    "/api/v1/read",
    { ...p, includeProvenance: p.includeProvenance ?? true },
    { signal },
  );
export const packContext = (
  c: C,
  { signal, ...b }: T.ContextPackRequest & { signal?: AbortSignal },
) => post<T.ContextPackResponse>(c, "/api/v1/context/pack", b, { signal });
export const getChatEndpointConfig = (c: C) => ({
  api: `${baseUrl(c)}/api/v1/chat`,
  headers: authHeaders(c),
});

export const listChatSessions = (
  c: C,
  id: S,
  o: Pg & { q?: S; kbId?: S } = {},
) =>
  getP<"sessions", T.ChatSession>(
    c,
    wsP(id, `/chat/sessions${qs(o)}`),
    "sessions",
  );
export const createChatSession = (
  c: C,
  id: S,
  b: T.CreateChatSessionInput = {},
) => postK<T.ChatSession>(c, wsP(id, "/chat/sessions"), "session", b);
export const getChatSession = (c: C, id: S) =>
  get<T.ChatSessionDetailResponse>(c, chatP(`sessions/${e(id)}`));
export const updateChatSession = (c: C, id: S, b: T.UpdateChatSessionInput) =>
  patchK<T.ChatSession>(c, chatP(`sessions/${e(id)}`), "session", b);
export const deleteChatSession = (c: C, id: S) =>
  del(c, chatP(`sessions/${e(id)}`));
export const importChatSessions = (c: C, id: S, b: T.ImportChatSessionsInput) =>
  post<T.ImportChatSessionsResponse>(c, wsP(id, "/chat/sessions/import"), b);
export const createChatShare = (c: C, id: S, b: T.ShareChatSessionInput = {}) =>
  post<T.ShareChatSessionResponse>(c, chatP(`sessions/${e(id)}/share`), b);
export const revokeChatShare = (c: C, id: S) =>
  del(c, chatP(`sessions/${e(id)}/share`));
export const getSharedChatSession = (c: C, t: S) =>
  get<T.SharedChatSessionResponse>(c, chatP(`shared/${e(t)}`));
export const submitChatFeedback = (c: C, id: S, b: T.SubmitChatFeedbackInput) =>
  postK<T.ChatFeedback>(c, chatP(`messages/${e(id)}/feedback`), "feedback", b);
export const getKbQaProfile = kbGet<T.KbQaProfileResponse>("/qa-profile");
export const listKnowledgeRequests = (
  c: C,
  id: S,
  o: Pg & { scope?: "team" | "mine"; status?: T.RequestStatus; q?: S } = {},
) => get<T.KnowledgeRequestList>(c, kbP(id, `/requests${qs(o)}`));
export const getKnowledgeRequest = (
  c: C,
  kbId: S,
  requestId: S,
  scope?: "mine" | "team",
) =>
  rk<T.KnowledgeRequest>(
    c,
    "GET",
    kbP(kbId, `/requests/${e(requestId)}${qs({ scope })}`),
    "request",
  );
export const submitKnowledgeRequest = kbPostK<
  T.KnowledgeRequest,
  { question: S }
>("/requests", "request");
export const replyToRequest = (c: C, id: S, rid: S, b: T.ReplyToRequestInput) =>
  postK<T.KnowledgeRequest>(
    c,
    kbP(id, `/requests/${e(rid)}/reply`),
    "request",
    b,
  );

export const listKbFeedback = (
  c: C,
  id: S,
  o: Pg & {
    status?: T.ChatGovernanceStatus | "pending";
    feedbackId?: S;
    rating?: T.ChatFeedbackRating;
    q?: S;
  } = {},
) =>
  getP<"feedback", T.ChatFeedback>(c, kbP(id, `/feedback${qs(o)}`), "feedback");
export const updateKbFeedback = kbPatchK<
  T.ChatFeedback,
  T.UpdateChatFeedbackGovernanceInput
>("/feedback", "feedback");

export async function listKbProposals(
  c: C,
  id: S,
  p: Pg & { status?: T.KbProposalStatus | "all"; q?: S } = {},
): Promise<T.KbProposalListResponse> {
  const d = await get<T.KbProposalListResponse | T.KbProposal[]>(
    c,
    kbP(id, `/proposals${qs(p)}`),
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
export const getKbProposal = (c: C, k: S, id: S) =>
  rk<T.KbProposal>(c, "GET", kbP(k, `/proposals/${e(id)}`), "proposal");
export const approveKbProposal = (
  c: C,
  k: S,
  id: S,
  b: T.ReviewProposalInput = {},
) =>
  postK<T.KbProposal>(c, kbP(k, `/proposals/${e(id)}/approve`), "proposal", b);
export const rejectKbProposal = (
  c: C,
  k: S,
  id: S,
  b: T.ReviewProposalInput = {},
) =>
  postK<T.KbProposal>(c, kbP(k, `/proposals/${e(id)}/reject`), "proposal", b);
export const rebaseProposal = (c: C, k: S, id: S) =>
  post<T.RebaseProposalResult>(
    c,
    kbP(k, `/proposals/${e(id)}/rebase`),
    {},
    { clear: true },
  );

export const listConnectorPlugins = (c: C) =>
  reqL<T.ConnectorPluginManifest>(
    c,
    "GET",
    "/api/v1/connectors/plugins",
    "plugins",
  );
export const listSyncConnections = (c: C, id: S, o: Pg & { q?: string } = {}) =>
  getP<"connections", T.ExternalSyncConnection>(
    c,
    kbP(id, `/sync-connections${qs(o)}`),
    "connections",
  );
export const createSyncConnection = kbPostK<
  T.ExternalSyncConnection,
  T.CreateSyncConnectionInput
>("/sync-connections", "connection", true);
export const updateSyncConnection = kbPatchK<
  T.ExternalSyncConnection,
  T.UpdateSyncConnectionInput
>("/sync-connections", "connection");
export const deleteSyncConnection = kbDel("/sync-connections");
export const testSyncConnectionDraft = kbPost<
  T.TestSyncConnectionResponse,
  T.TestSyncConnectionInput
>("/sync-connections/test");
export const testSyncConnection = (c: C, k: S, id: S) =>
  post<T.TestSyncConnectionResponse>(
    c,
    kbP(k, `/sync-connections/${e(id)}/test`),
    {},
  );
export const browseSyncResources = (
  c: C,
  k: S,
  b: T.BrowseSyncResourcesInput,
  connectionId?: string,
) =>
  post<T.BrowseSyncResourcesResponse>(
    c,
    kbP(
      k,
      connectionId
        ? `/sync-connections/${e(connectionId)}/browse`
        : "/sync-connections/browse",
    ),
    connectionId ? { parentId: b.parentId } : b,
  );
export const runSyncConnection = (c: C, k: S, id: S, mode?: T.SyncMode) =>
  post<T.TriggerSyncRunResponse>(
    c,
    kbP(k, `/sync-connections/${e(id)}/run`),
    mode ? { syncMode: mode } : {},
  );
export const listSyncLogs = (c: C, k: S, id: S, o: Pg = {}) =>
  getP<"logs", T.SyncRunLog>(
    c,
    kbP(k, `/sync-connections/${e(id)}/logs${qs(o)}`),
    "logs",
  );
export const listProvisioningOperations = (
  c: C,
  wsId: S,
  opts: Pg & { kbId?: S; connectionId?: S } = {},
) =>
  get<T.ProvisioningOperationListResponse>(
    c,
    wsP(wsId, `/sync/operations${qs(opts)}`),
  );
export const getProvisioningOperation = (c: C, wsId: S, opId: S) =>
  get<T.ProvisioningOperationResponse>(
    c,
    wsP(wsId, `/sync/operations/${e(opId)}`),
  );

export async function listKbFaqs(
  c: C,
  id: S,
  p: Pg & { q?: S; enabledOnly?: boolean } = {},
): Promise<T.KbFaqListResponse> {
  const d = await get<T.KbFaqListResponse | T.KbFaq[]>(
    c,
    kbP(id, `/faqs${qs(p)}`),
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
export const createKbFaq = kbPostK<T.KbFaq, T.CreateKbFaqInput>("/faqs", "faq");
export const updateKbFaq = kbPatchK<T.KbFaq, T.UpdateKbFaqInput>(
  "/faqs",
  "faq",
);
export const deleteKbFaq = kbDel("/faqs");
export async function createKbFaqFromFeedback(
  c: C,
  id: S,
  b: T.CreateKbFaqFromFeedbackInput,
) {
  const d = await post<
    { faq?: T.KbFaq; feedback?: T.ChatFeedback } & Partial<T.KbFaq>
  >(c, kbP(id, "/faqs/from-feedback"), b);
  return { faq: d.faq ?? (d as T.KbFaq), feedback: d.feedback };
}
export const getWorkspaceUsage = (c: C, id: S, days = 30) =>
  rk<T.WorkspaceUsageSummary>(
    c,
    "GET",
    wsP(id, `/usage${qs({ days })}`),
    "usage",
  );
