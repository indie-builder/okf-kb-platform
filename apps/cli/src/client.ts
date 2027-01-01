import { errMsg, isRecord } from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import {
  clientContract,
  type ContractPaginationQuery,
  type IngestSourceJsonRequestSchema,
  IngestSourceResponseSchema,
  KbClaimsFullResponseSchema,
  type KbSearchWireRequestSchema,
  type UpsertPageContentInputSchema,
} from "@okf-kb/shared/contract";
import {
  createORPCClient,
  MalformedResponseError,
  ORPCError,
  type StandardHeaders,
  type StandardLazyResponse,
} from "@orpc/client";
import {
  getProcedureContractOrThrow,
  type RouterContractClient,
  type SchemaIssue,
  ValidationError,
} from "@orpc/contract";
import { ResponseValidationLinkPlugin } from "@orpc/contract/plugins";
import { getOpenAPIMeta } from "@orpc/openapi";
import { OpenAPILink } from "@orpc/openapi/fetch";
import { z } from "zod";
import {
  CliError,
  parseJson,
  parsePagination,
  tryJson,
  type ParsedArgs,
} from "./args.js";
import { loadConfig, resolveKbId, type CliConfig } from "./config.js";

const KbClaimItemSchema = z.union([S.InspectedClaimSchema, S.ClaimSchema]);
const LegacyKbClaimsPagesSchema = z.union([
  z.record(
    z.string(),
    z.union([
      z.object({ claims: z.array(KbClaimItemSchema) }),
      z.array(KbClaimItemSchema),
    ]),
  ),
  z.array(z.object({ page: z.string(), claims: z.array(KbClaimItemSchema) })),
]);
const LegacyKbClaimsResponseSchema = z.object({
  pages: LegacyKbClaimsPagesSchema,
  issues: z.array(S.GroundingIssueSchema),
});
type LegacyKbClaimsPages = z.infer<typeof LegacyKbClaimsPagesSchema>;
type KbClaimsFullResult =
  | z.infer<typeof KbClaimsFullResponseSchema>
  | { pages: LegacyKbClaimsPages; issues: S.GroundingIssue[] };
type KbClaimsIssuesResult = { pages?: never; issues: S.GroundingIssue[] };
type KbClaimsResult = KbClaimsFullResult | KbClaimsIssuesResult;

type CliRpcContext = {
  timeoutMs?: number;
  signal?: AbortSignal;
  captureLegacyClaims?: { pages?: LegacyKbClaimsPages };
};

type PaginationQueryInput = S.PaginationQuery | ContractPaginationQuery;

const enc = encodeURIComponent;

export type HealthResponse = {
  status: string;
  runtime?: string;
  storageMode?: "postgres";
  version?: string;
};
export type HealthCheckStatus = S.HealthCheckStatus & {
  backend?: string;
  bucket?: string;
  endpoint?: string;
};
export type HealthReadyResponse = {
  status: "ok" | "degraded";
  runtime?: string;
  role?: "all" | "api" | "worker";
  storageMode?: "postgres";
  version?: string;
  checks: Record<"database" | "redis" | "docreader", HealthCheckStatus> & {
    objectStore?: HealthCheckStatus;
  };
};

const so = (x: unknown) => (typeof x === "string" && x ? x : undefined);
const normCits = (v: unknown): S.KbCitation[] =>
  Array.isArray(v)
    ? v.filter(isRecord).map((r) => {
        const page = so(r.page) ?? so(r.pagePath) ?? so(r.ref) ?? "unknown";
        const section = so(r.section) ?? so(r.sectionAnchor);
        return {
          kbId: so(r.kbId),
          page,
          section,
          ref: so(r.ref) ?? (section ? `${page}#${section}` : page),
          title: so(r.title),
          excerpt: so(r.excerpt),
        };
      })
    : [];

let defTimeout: number | undefined;
export const setDefaultRequestTimeoutMs = (ms: number | undefined) => {
  defTimeout = ms;
};
const getTimeout = () => {
  if (defTimeout !== undefined) return defTimeout;
  const v = Number.parseInt(process.env.OKFKB_TIMEOUT_MS?.trim() ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : undefined;
};

const TP_RE = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/iu;
const traceOf = (h: Headers) =>
  h.get("x-trace-id")?.trim() ||
  TP_RE.exec(h.get("traceparent")?.trim() ?? "")?.[1];
const stdHeader = (h: StandardHeaders, name: string) => {
  const v = h[name] ?? h[name.toLowerCase()];
  const s = Array.isArray(v) ? v[0] : v;
  return s?.trim() || undefined;
};
const traceOfStd = (h: StandardHeaders) =>
  stdHeader(h, "x-trace-id") ||
  TP_RE.exec(stdHeader(h, "traceparent") ?? "")?.[1];

const sseData = (b: string) =>
  b
    .split(/\r?\n/u)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trimStart())
    .join("\n")
    .trim();

function parseErr(body: string, status: number, hReq?: string, hTr?: string) {
  const t = body.trim();
  const mk = (m: string, requestId = hReq, traceId = hTr, code?: string) => {
    const ps = [
      requestId && `requestId: ${requestId}`,
      traceId && `traceId: ${traceId}`,
    ].filter(Boolean);
    return {
      message: `${m}${ps.length ? ` (${ps.join(", ")})` : ""}`,
      code,
      requestId,
      traceId,
      status,
    };
  };
  if (!t) return mk(`HTTP ${status}`);
  const j = tryJson(t);
  if (!j.ok) return mk(`HTTP ${status}: ${t.slice(0, 300)}`);
  const st = S.StandardErrorEnvelopeSchema.safeParse(j.val);
  if (st.success)
    return mk(
      `HTTP ${status} [${st.data.error.code}]: ${st.data.error.message}`,
      st.data.error.requestId ?? hReq,
      st.data.error.traceId ?? hTr,
      st.data.error.code,
    );
  if (isRecord(j.val)) {
    const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const msg = s(j.val.error) || s(j.val.message);
    if (msg)
      return mk(
        `HTTP ${status}: ${msg}`,
        s(j.val.requestId) || hReq,
        s(j.val.traceId) || hTr,
      );
  }
  return mk(`HTTP ${status}: ${t.slice(0, 300)}`);
}

function decodeCliError(body: unknown, response: StandardLazyResponse): Error {
  const raw =
    typeof body === "string"
      ? body
      : body === undefined || body === null
        ? ""
        : JSON.stringify(body);
  const info = parseErr(
    raw,
    response.status,
    stdHeader(response.headers, "x-request-id"),
    traceOfStd(response.headers),
  );
  return new CliError(info.message, 1, info);
}

const fmtIssues = (issues: readonly SchemaIssue[]) =>
  issues
    .map((i) => {
      const p = (i.path ?? [])
        .map((seg) =>
          String(typeof seg === "object" && seg !== null ? seg.key : seg),
        )
        .join(".");
      return `${p || "root"}: ${i.message}`;
    })
    .join("; ");

const contractPathOf = (path: readonly string[]) => {
  const proc = getProcedureContractOrThrow(clientContract, path);
  const meta = getOpenAPIMeta(proc);
  return `${meta?.prefix ?? ""}${meta?.path ?? ""}` || path.join(".");
};

export function toContractPaginationQuery(
  query?: PaginationQueryInput,
): ContractPaginationQuery | undefined {
  if (!query) return undefined;
  const out: ContractPaginationQuery = {};
  if (query.page !== undefined) out.page = String(query.page);
  if (query.pageSize !== undefined) out.pageSize = String(query.pageSize);
  else if (query.limit !== undefined) out.limit = String(query.limit);
  if (query.offset !== undefined) out.offset = String(query.offset);
  if (query.cursor !== undefined) out.cursor = query.cursor;
  if (query.q !== undefined) out.q = query.q;
  if (query.sortBy !== undefined) out.sortBy = query.sortBy;
  if (query.sortOrder !== undefined) out.sortOrder = query.sortOrder;
  return Object.keys(out).length ? out : undefined;
}

export class OkfKbClient {
  private readonly url: string;
  private readonly tok: string;
  private readonly ms?: number;
  readonly rpc: RouterContractClient<typeof clientContract, CliRpcContext>;

  constructor(
    cfg: Pick<CliConfig, "serverUrl"> & { apiKey?: string; token?: string },
    opts?: { timeoutMs?: number },
  ) {
    this.url = cfg.serverUrl.replace(/\/+$/u, "");
    this.tok = (cfg.token ?? cfg.apiKey ?? "").trim();
    this.ms = opts?.timeoutMs;
    const link = new OpenAPILink<CliRpcContext>(clientContract, {
      headers: () => this.hdrs({ Accept: "application/json" }),
      fetch: (url, init, options) => this.fetchOrpc(url, init, options.context),
      errorResponseBodyDecoder: decodeCliError,
      interceptors: [
        async ({ next, path }) => {
          try {
            return await next();
          } catch (e) {
            if (e instanceof CliError) throw e;
            const ep = contractPathOf(path);
            if (e instanceof ORPCError && e.cause instanceof ValidationError)
              throw new CliError(
                `Unexpected response from ${ep}: ${fmtIssues(e.cause.issues)}`,
              );
            if (e instanceof MalformedResponseError || e instanceof SyntaxError)
              throw new CliError(
                `Unexpected response from ${ep}: ${e.message}`,
              );
            throw e;
          }
        },
      ],
      plugins: [
        new ResponseValidationLinkPlugin<CliRpcContext>(clientContract),
      ],
    });
    this.rpc = createORPCClient(link);
  }

  private hdrs = (extra?: Record<string, string>) => ({
    ...(this.tok ? { Authorization: `Bearer ${this.tok}` } : {}),
    ...extra,
  });

  private async fetchRaw(
    ep: string,
    init: RequestInit = {},
    connOnly = false,
    timeoutMs?: number,
    extraSignal?: AbortSignal,
  ) {
    const u = `${this.url}${ep}`;
    const baseMs = this.ms ?? getTimeout();
    const ms =
      timeoutMs !== undefined && baseMs !== undefined
        ? Math.min(timeoutMs, baseMs)
        : (timeoutMs ?? baseMs);
    if (ms !== undefined && ms <= 0)
      throw new CliError(`Request to ${u} timed out after ${ms}ms`, 1, {
        code: "TIMEOUT",
      });
    let tmr: ReturnType<typeof setTimeout> | undefined;
    let tSig: AbortSignal | undefined;
    if (ms !== undefined) {
      if (connOnly) {
        const c = new AbortController();
        tmr = setTimeout(
          () =>
            c.abort(
              new DOMException(
                `Request to ${u} timed out after ${ms}ms`,
                "TimeoutError",
              ),
            ),
          ms,
        );
        tSig = c.signal;
      } else tSig = AbortSignal.timeout(ms);
    }
    const signals = [init.signal, extraSignal, tSig].filter(
      (s): s is AbortSignal => s !== undefined && s !== null,
    );
    const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    try {
      const res = await fetch(u, { ...init, ...(signal ? { signal } : {}) });
      if (connOnly) {
        if (tmr) clearTimeout(tmr);
        return res;
      }
      const noBody =
        res.status === 204 ||
        res.status === 205 ||
        res.status === 304 ||
        init.method?.toUpperCase() === "HEAD";
      if (noBody) return res;
      const body = await res.arrayBuffer();
      const headers = new Headers(res.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");
      return new Response(body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    } catch (e) {
      if (tmr) clearTimeout(tmr);
      if (
        ms !== undefined &&
        (tSig?.aborted ||
          (e instanceof Error &&
            (e.name === "TimeoutError" || e.name === "AbortError") &&
            !init.signal?.aborted &&
            !extraSignal?.aborted))
      )
        throw new CliError(`Request to ${u} timed out after ${ms}ms`, 1, {
          code: "TIMEOUT",
        });
      throw new CliError(`Failed to connect to ${u}: ${errMsg(e)}`);
    }
  }

  private async fetchOrpc(
    ep: string,
    init: RequestInit,
    context?: CliRpcContext,
  ) {
    const res = await this.fetchRaw(
      ep,
      init,
      false,
      context?.timeoutMs,
      context?.signal,
    );
    if (res.status < 400) {
      if (
        res.status >= 200 &&
        res.status < 300 &&
        res.status !== 204 &&
        res.status !== 205
      ) {
        if (context?.captureLegacyClaims) {
          const text = await res.clone().text();
          const parsedJson = tryJson(text);
          if (
            parsedJson.ok &&
            isRecord(parsedJson.val) &&
            (isRecord(parsedJson.val.pages) ||
              (Array.isArray(parsedJson.val.pages) &&
                !KbClaimsFullResponseSchema.safeParse(parsedJson.val).success))
          ) {
            const validated = LegacyKbClaimsResponseSchema.safeParse(
              parsedJson.val,
            );
            if (!validated.success)
              throw new CliError(
                `Unexpected response from ${ep}: ${validated.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`,
              );
            context.captureLegacyClaims.pages = validated.data.pages;
            const headers = new Headers(res.headers);
            headers.delete("content-length");
            headers.set("content-type", "application/json; charset=utf-8");
            return new Response(
              JSON.stringify({ pages: [], issues: validated.data.issues }),
              { status: res.status, statusText: res.statusText, headers },
            );
          }
        }
        const ct = (res.headers.get("content-type") ?? "").toLowerCase();
        if (!ct.includes("application/json")) {
          const text = await res.clone().text();
          const trimmed = text.trim();
          if (
            (trimmed.startsWith("{") || trimmed.startsWith("[")) &&
            tryJson(trimmed).ok
          ) {
            const headers = new Headers(res.headers);
            headers.delete("content-length");
            headers.set("content-type", "application/json; charset=utf-8");
            return new Response(text, {
              status: res.status,
              statusText: res.statusText,
              headers,
            });
          }
        }
      }
      return res;
    }
    const text = await res.text();
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.delete("standard-server");
    headers.set("content-type", "application/json");
    const jsonText = tryJson(text).ok ? text : JSON.stringify(text);
    return new Response(jsonText, { status: res.status, headers });
  }

  private async okRaw(
    ep: string,
    init: RequestInit = {},
    connOnly = false,
    timeoutMs?: number,
  ) {
    const res = await this.fetchRaw(ep, init, connOnly, timeoutMs);
    if (!res.ok) {
      const info = parseErr(
        await res.text(),
        res.status,
        res.headers.get("x-request-id")?.trim() || undefined,
        traceOf(res.headers),
      );
      throw new CliError(info.message, 1, info);
    }
    return res;
  }

  async paginateRpc<T>(
    fetchPage: (
      page: number,
      pageSize: number,
    ) => Promise<{ items: readonly T[]; pagination?: S.PaginationMeta }>,
    pageSize = 100,
  ): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page += 1) {
      const d = await fetchPage(page, pageSize);
      items.push(...d.items);
      if (!d.pagination?.hasNext || !d.items.length) break;
    }
    return items;
  }

  async pageOrAllRpc<T>(
    fetchPage: (
      query: ContractPaginationQuery,
    ) => Promise<{ items: readonly T[]; pagination?: S.PaginationMeta }>,
    p: ParsedArgs,
    defSize = 100,
  ): Promise<{ items: T[]; pagination: S.PaginationMeta | undefined }> {
    if (p.booleans.all)
      return {
        items: await this.paginateRpc(
          (page, pageSize) =>
            fetchPage({ page: String(page), pageSize: String(pageSize) }),
          100,
        ),
        pagination: undefined,
      };
    const d = await fetchPage(
      toContractPaginationQuery(parsePagination(p.strings, defSize)) ?? {},
    );
    return { items: [...d.items], pagination: d.pagination };
  }

  async health(): Promise<HealthResponse> {
    const res = await this.okRaw("/health", {
      method: "GET",
      headers: this.hdrs({ Accept: "application/json" }),
    });
    return (await res.json()) as HealthResponse;
  }

  getAuthMe = () => this.rpc.auth.me();
  listWorkspaces = () =>
    this.paginateRpc(async (page, pageSize) => {
      const d = await this.rpc.workspaces.list({
        query: { page: String(page), pageSize: String(pageSize) },
      });
      return { items: d.workspaces, pagination: d.pagination };
    });
  createWorkspace = async (body: S.CreateWorkspaceInput) =>
    (await this.rpc.workspaces.create({ body })).workspace;
  listKbs = (id: string) =>
    this.paginateRpc(async (page, pageSize) => {
      const d = await this.rpc.workspaces.listKbs({
        params: { wsId: id },
        query: { page: String(page), pageSize: String(pageSize) },
      });
      return { items: d.kbs, pagination: d.pagination };
    });
  createKb = async (id: string, body: S.CreateKnowledgeBaseInput) =>
    (await this.rpc.workspaces.createKb({ params: { wsId: id }, body })).kb;
  listPages = async (id: string, query?: PaginationQueryInput) => {
    const res = await this.rpc.cachedKbRead.pages({
      params: { kbId: id },
      query: toContractPaginationQuery(query),
    });
    if (res.status !== 200)
      throw new CliError(
        `Unexpected ${res.status} response from /api/v1/kbs/${enc(id)}/pages`,
      );
    return res.body;
  };
  getJob = async (id: string) =>
    (await this.rpc.retrieval.getCompileJob({ params: { jobId: id } })).job;
  compileKb = async (
    id: string,
    body: z.input<typeof S.TriggerCompileJobInputSchema> = {},
  ) => (await this.rpc.kbs.triggerCompile({ params: { kbId: id }, body })).job;
  verifyPage = (
    id: string,
    body: S.VerifyPageInput & { page: string; path?: string },
  ) =>
    this.rpc.kbs.verifyPage({
      params: { kbId: id },
      body: { ...body, path: body.path ?? body.page },
    });
  migrateOkfV03 = (
    id: string,
    body: z.input<typeof S.MigrateOkfV03InputSchema> = {},
  ) => this.rpc.kbs.migrateV03({ params: { kbId: id }, body });
  sharePattern = (
    id: string,
    body: z.input<typeof S.SharePatternInputSchema>,
  ) => this.rpc.kbs.sharePattern({ params: { kbId: id }, body });
  pullPatterns = (
    id: string,
    body: z.input<typeof S.PullPatternsInputSchema>,
  ) => this.rpc.kbs.pullPatterns({ params: { kbId: id }, body });
  search = (body: z.input<typeof KbSearchWireRequestSchema>) =>
    this.rpc.retrieval.search({ body });
  read = (body: z.input<typeof S.KbReadRequestSchema>) =>
    this.rpc.retrieval.read({ body });
  packContext = (body: S.ContextPackRequest) =>
    this.rpc.retrieval.packContext({ body });
  compileScenario = (id: string, body: S.ScenarioCompile = {}) =>
    this.rpc.kbs.compileScenario({ params: { kbId: id }, body });
  rebaseProposal = (id: string, proposalId: string) =>
    this.rpc.livex.rebaseProposal({ params: { kbId: id, proposalId } });
  analyzeImpact = (id: string, body: S.ImpactAnalysisQuery) =>
    this.rpc.livex.analyzeImpact({ params: { kbId: id }, body });
  runScenarioAudit = (id: string, body: S.ScenarioAuditRequest = {}) =>
    this.rpc.livex.runScenarioAudit({ params: { kbId: id }, body });
  listScenarioAudits = (id: string, query?: PaginationQueryInput) =>
    this.rpc.livex.listScenarioAudits({
      params: { kbId: id },
      query: toContractPaginationQuery(query),
    });
  getScenarioAudit = (id: string, auditId: string) =>
    this.rpc.livex.getScenarioAudit({ params: { kbId: id, auditId } });
  openLedger = (id: string, body: S.OpenLedgerInput) =>
    this.rpc.livex.openLedger({ params: { kbId: id }, body });
  listLedgers = (
    id: string,
    query?: PaginationQueryInput & {
      taskKey?: string;
      status?: S.VerificationLedgerStatus;
      scenarioPath?: string;
    },
  ) =>
    this.rpc.livex.listLedgers({
      params: { kbId: id },
      query: query
        ? {
            ...toContractPaginationQuery(query),
            ...(query.taskKey !== undefined ? { taskKey: query.taskKey } : {}),
            ...(query.status !== undefined ? { status: query.status } : {}),
            ...(query.scenarioPath !== undefined
              ? { scenarioPath: query.scenarioPath }
              : {}),
          }
        : undefined,
    });
  getLedger = (id: string, ledgerId: string) =>
    this.rpc.livex.getLedger({ params: { kbId: id, ledgerId } });
  recordLedgerEvent = (
    id: string,
    ledgerId: string,
    body: S.RecordLedgerEventInput,
  ) =>
    this.rpc.livex.recordLedgerEvent({
      params: { kbId: id, ledgerId },
      body,
    });
  runBenchmark = (id: string, body: S.RunBenchmarkInput) =>
    this.rpc.livex.runBenchmark({ params: { kbId: id }, body });
  rerunBenchmark = (id: string, body: S.RerunBenchmarkInput) =>
    this.rpc.livex.rerunBenchmark({ params: { kbId: id }, body });
  listBenchmarks = (id: string, query?: PaginationQueryInput) =>
    this.rpc.livex.listBenchmarks({
      params: { kbId: id },
      query: toContractPaginationQuery(query),
    });
  getBenchmark = (id: string, runId: string) =>
    this.rpc.livex.getBenchmark({ params: { kbId: id, runId } });
  generateEvalSuite = (
    id: string,
    body: z.input<typeof S.GenerateEvalSuiteInputSchema> = {},
  ) => this.rpc.livex.generateEvalSuite({ params: { kbId: id }, body });
  listEvalSuites = (id: string, query?: PaginationQueryInput) =>
    this.rpc.livex.listEvalSuites({
      params: { kbId: id },
      query: toContractPaginationQuery(query),
    });
  getEvalSuite = (id: string, suiteId: string) =>
    this.rpc.livex.getEvalSuite({ params: { kbId: id, suiteId } });
  deleteEvalSuite = (id: string, suiteId: string) =>
    this.rpc.livex.deleteEvalSuite({ params: { kbId: id, suiteId } });
  runEvalSuite = (
    id: string,
    suiteId: string,
    body: z.input<typeof S.RunEvalSuiteInputSchema> = {},
  ) => this.rpc.livex.runEvalSuite({ params: { kbId: id, suiteId }, body });
  listScenarioEvaluations = (id: string, query?: PaginationQueryInput) =>
    this.rpc.kbs.listScenarioEvaluations({
      params: { kbId: id },
      query: toContractPaginationQuery(query),
    });
  getScenarioEvaluation = (id: string, runId: string) =>
    this.rpc.kbs.getScenarioEvaluation({ params: { kbId: id, runId } });
  exportOkfBundle = async (id: string) => {
    const res = await this.rpc.kbs.exportOkf({ params: { kbId: id } });
    if (res.status !== 200)
      throw new CliError(
        `Unexpected ${res.status} response from /api/v1/kbs/${enc(id)}/export/okf`,
      );
    return res.body;
  };
  exportOkfViz = async (id: string) => {
    const res = await this.okRaw(`/api/v1/kbs/${enc(id)}/export/viz`, {
      method: "GET",
      headers: this.hdrs({
        Accept: "text/html, application/json;q=0.5",
      }),
    });
    return res.text();
  };
  pushOkfBundle = (
    id: string,
    body: z.input<typeof S.PushOkfBundleInputSchema>,
  ) => this.rpc.kbs.pushBundle({ params: { kbId: id }, body });
  listComputations = (id: string) =>
    this.rpc.livex.listComputations({ params: { kbId: id } });
  approveComputation = (
    id: string,
    body: S.ApproveComputationDefinitionInput,
  ) => this.rpc.livex.approveComputation({ params: { kbId: id }, body });
  recordComputationReceipt = (
    id: string,
    body: z.input<typeof S.RecordComputationReceiptInputSchema>,
  ) => this.rpc.livex.recordComputationReceipt({ params: { kbId: id }, body });
  attestComputation = (
    id: string,
    body: z.input<typeof S.AttestComputationInputSchema>,
  ) => this.rpc.livex.attestComputation({ params: { kbId: id }, body });
  getPageContent = async (id: string, path: string) => {
    const res = await this.rpc.kbs.getPageContent({
      params: { kbId: id },
      query: { path },
    });
    if (res.status !== 200)
      throw new CliError(
        `Unexpected ${res.status} response from /api/v1/kbs/${enc(id)}/pages/content`,
      );
    return res.body;
  };
  upsertPageContent = async (
    id: string,
    body: z.input<typeof UpsertPageContentInputSchema>,
    opts?: { force?: boolean; ifMatch?: string },
  ) =>
    (
      await this.rpc.kbs.upsertPageContent({
        params: { kbId: id },
        body,
        ...(opts?.force !== undefined
          ? { query: { force: String(opts.force) } }
          : {}),
        ...(opts?.ifMatch ? { headers: { "if-match": opts.ifMatch } } : {}),
      })
    ).body;
  deletePageContent = (id: string, path: string) =>
    this.rpc.kbs.deletePageContent({ params: { kbId: id }, query: { path } });

  async getKbClaims(
    kbId: string,
    opts: { view: "issues" },
  ): Promise<KbClaimsIssuesResult>;
  async getKbClaims(
    kbId: string,
    opts?: { view?: undefined },
  ): Promise<KbClaimsFullResult>;
  async getKbClaims(
    kbId: string,
    opts?: { view?: "issues" },
  ): Promise<KbClaimsResult>;
  async getKbClaims(
    kbId: string,
    opts?: { view?: "issues" },
  ): Promise<KbClaimsResult> {
    if (opts?.view === "issues") {
      const res = await this.rpc.kbs.getClaims({
        params: { kbId },
        query: { view: "issues" },
      });
      return { issues: res.issues };
    }
    const captureLegacyClaims: { pages?: LegacyKbClaimsPages } = {};
    const res = await this.rpc.kbs.getClaims(
      { params: { kbId } },
      { context: { captureLegacyClaims } },
    );
    if (captureLegacyClaims.pages !== undefined)
      return { pages: captureLegacyClaims.pages, issues: res.issues };
    if (!("pages" in res) || !Array.isArray(res.pages))
      throw new CliError(
        `Unexpected response from /api/v1/kbs/${kbId}/claims: missing pages`,
        1,
      );
    return { pages: res.pages, issues: res.issues };
  }

  async ingestSource(
    id: string,
    body: FormData | z.input<typeof IngestSourceJsonRequestSchema>,
    opts?: { timeoutMs?: number },
  ): Promise<S.DataSource> {
    const path = `/api/v1/kbs/${enc(id)}/sources`;
    const isF = body instanceof FormData;
    const res = await this.okRaw(
      path,
      {
        method: "POST",
        headers: this.hdrs({
          Accept: "application/json",
          ...(!isF ? { "Content-Type": "application/json" } : {}),
        }),
        body: isF ? body : JSON.stringify(body),
      },
      false,
      opts?.timeoutMs,
    );
    const raw: unknown = await res.json();
    const parsed = IngestSourceResponseSchema.safeParse(raw);
    if (!parsed.success)
      throw new CliError(
        `Unexpected response from ${path}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`,
      );
    return parsed.data.source;
  }

  async healthReady() {
    const t0 = performance.now();
    const res = await this.fetchRaw("/health/ready", {
      method: "GET",
      headers: this.hdrs({ Accept: "application/json" }),
    });
    const latencyMs = Math.round(performance.now() - t0);
    const requestId = res.headers.get("x-request-id")?.trim() || undefined;
    const txt = await res.text();
    const j = tryJson(txt);
    if (
      j.ok &&
      isRecord(j.val) &&
      (j.val.status === "ok" || j.val.status === "degraded") &&
      isRecord(j.val.checks)
    )
      return {
        statusCode: res.status,
        latencyMs,
        ready: j.val as HealthReadyResponse,
        requestId,
      };
    if (res.ok && j.ok)
      throw new CliError("Unexpected response from /health/ready.");
    const info = parseErr(txt, res.status, requestId, traceOf(res.headers));
    throw new CliError(info.message, 1, info);
  }

  async pingMcp() {
    const t0 = performance.now();
    const res = await this.okRaw("/mcp", {
      method: "POST",
      headers: this.hdrs({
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
    const latencyMs = Math.round(performance.now() - t0);
    const requestId = res.headers.get("x-request-id")?.trim() || undefined;
    const txt = await res.text();
    const pl = (res.headers.get("content-type") ?? "").includes(
      "text/event-stream",
    )
      ? (txt
          .split(/\r?\n\r?\n/u)
          .map(sseData)
          .find((e) => e && e !== "[DONE]") ?? "")
      : txt.trim();
    if (!pl) throw new CliError("MCP endpoint returned an empty SSE stream.");
    const raw = parseJson(
      pl,
      `MCP endpoint returned invalid JSON: ${pl.slice(0, 200)}`,
    );
    if (!isRecord(raw))
      throw new CliError(
        "MCP endpoint returned an unexpected JSON-RPC payload.",
      );
    if (isRecord(raw.error))
      throw new CliError(
        `MCP initialize error (${String(raw.error.code ?? "unknown")}): ${String(raw.error.message ?? "unknown error")}`,
      );
    const r = isRecord(raw.result) ? raw.result : undefined;
    if (!r)
      throw new CliError("MCP initialize response missing result object.");
    const info = isRecord(r.serverInfo) ? r.serverInfo : undefined;
    return {
      latencyMs,
      protocolVersion: so(r.protocolVersion),
      serverName: so(info?.name),
      serverVersion: so(info?.version),
      requestId,
    };
  }

  async askJson(b: Record<string, unknown>) {
    const res = await this.okRaw("/api/v1/ask", {
      method: "POST",
      headers: this.hdrs({
        Accept: "application/json",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ ...b, stream: false }),
    });
    const raw = (await res.json()) as Record<string, unknown>;
    return {
      ...(raw as {
        answer: string;
        mode: "claude-agent-sdk" | "extractive-fallback";
        toolCalls?: Array<{ tool: string; input: unknown; summary?: string }>;
      }),
      citations: normCits(raw.citations),
    };
  }

  async *askStream(
    b: Record<string, unknown>,
  ): AsyncGenerator<S.KbAskStreamEvent> {
    const res = await this.okRaw(
      "/api/v1/ask",
      {
        method: "POST",
        headers: this.hdrs({
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        }),
        body: JSON.stringify({ ...b, stream: true }),
      },
      true,
    );
    const obj = (v: unknown): Record<string, unknown> =>
      isRecord(v) ? v : { value: v };
    const doneEv = (r: Record<string, unknown>): S.KbAskStreamEvent => ({
      type: "done",
      answer: String(r.answer ?? ""),
      citations: normCits(r.citations),
      mode: r.mode as "claude-agent-sdk" | "extractive-fallback",
    });
    if ((res.headers.get("content-type") ?? "").includes("application/json")) {
      const raw = (await res.json()) as Record<string, unknown>;
      for (const c of (raw.toolCalls as
        | Array<{ tool: string; input: unknown; summary?: string }>
        | undefined) ?? []) {
        yield { type: "tool_call", tool: c.tool, input: obj(c.input) };
        if (c.summary)
          yield { type: "tool_result", tool: c.tool, summary: c.summary };
      }
      const ev = doneEv(raw);
      if (ev.type === "done" && ev.citations.length)
        yield { type: "citations", citations: ev.citations };
      yield ev;
      return;
    }
    if (!res.body)
      throw new CliError("Empty SSE response stream from /api/v1/ask.");
    const parseBlk = (blk: string): S.KbAskStreamEvent | null => {
      const pl = sseData(blk);
      if (!pl || pl === "[DONE]") return null;
      const raw: unknown = JSON.parse(pl);
      if (!isRecord(raw) || typeof raw.type !== "string")
        throw new CliError("Invalid SSE event from /api/v1/ask");
      if (raw.type === "tool_call")
        return {
          type: "tool_call",
          tool: String(raw.tool),
          input: obj(raw.input),
        };
      if (raw.type === "citations")
        return { type: "citations", citations: normCits(raw.citations) };
      return raw.type === "done" ? doneEv(raw) : (raw as S.KbAskStreamEvent);
    };
    const rdr = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await rdr.read();
      buf += value
        ? dec.decode(value, { stream: !done })
        : done
          ? dec.decode()
          : "";
      const blks = buf.split(/\r?\n\r?\n/u);
      buf = done ? "" : (blks.pop() ?? "");
      for (const blk of blks) {
        const ev = parseBlk(blk);
        if (ev) yield ev;
      }
      if (done) break;
    }
    const last = buf.trim() ? parseBlk(buf) : null;
    if (last) yield last;
  }
}

export const createClient = async () => {
  const config = await loadConfig();
  return { config, client: new OkfKbClient(config) };
};
export const createKbClient = async (explicitKb?: string) => {
  const { config, client } = await createClient();
  return { config, client, kbId: resolveKbId(explicitKb, config) };
};
export type { AuthMeResponse, ImportOkfFile } from "@okf-kb/shared";
