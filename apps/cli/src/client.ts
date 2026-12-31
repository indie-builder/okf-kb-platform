import { errMsg, isRecord } from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { z } from "zod";
import {
  CliError,
  parseJson,
  parsePagination,
  tryJson,
  type ParsedArgs,
} from "./args.js";
import { loadConfig, resolveKbId, type CliConfig } from "./config.js";
export const enc = encodeURIComponent;
export const K = (id: string, p = "") => `/api/v1/kbs/${enc(id)}${p}`;
export const W = (id: string, p = "") => `/api/v1/workspaces/${enc(id)}${p}`;
export const C = (id: string, cid = "", p = "") =>
  `${K(id, "/sync-connections")}${cid ? `/${enc(cid)}` : ""}${p}`;
const wrap = <K extends string, T extends z.ZodType>(k: K, t: T) =>
  z.object({ [k]: t } as Record<K, T>);
export const wpg = <K extends string, T extends z.ZodType>(k: K, t: T) =>
  z.object({
    [k]: z.array(t),
    pagination: S.PaginationMetaSchema.optional(),
  } as { [P in K]: z.ZodArray<T> } & {
    pagination: z.ZodOptional<typeof S.PaginationMetaSchema>;
  });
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
function qs(params?: object) {
  if (!params) return "";
  const rec = params as Record<string, unknown>;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(rec)) {
    if (v == null || (k === "limit" && rec.pageSize !== undefined)) continue;
    const str = String(v).trim();
    if (str) q.set(k, str);
  }
  return q.size ? `?${q.toString()}` : "";
}
export class OkfKbClient {
  private readonly url: string;
  private readonly tok: string;
  private readonly ms?: number;
  constructor(
    cfg: Pick<CliConfig, "serverUrl"> & { apiKey?: string; token?: string },
    opts?: { timeoutMs?: number },
  ) {
    this.url = cfg.serverUrl.replace(/\/+$/u, "");
    this.tok = (cfg.token ?? cfg.apiKey ?? "").trim();
    this.ms = opts?.timeoutMs;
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
    const signal =
      init.signal && tSig
        ? AbortSignal.any([init.signal, tSig])
        : (init.signal ?? tSig);
    try {
      const res = await fetch(u, { ...init, ...(signal ? { signal } : {}) });
      if (tmr) clearTimeout(tmr);
      return res;
    } catch (e) {
      if (tmr) clearTimeout(tmr);
      if (
        ms !== undefined &&
        e instanceof Error &&
        (e.name === "TimeoutError" || e.name === "AbortError")
      )
        throw new CliError(`Request to ${u} timed out after ${ms}ms`, 1, {
          code: "TIMEOUT",
        });
      throw new CliError(`Failed to connect to ${u}: ${errMsg(e)}`);
    }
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
  async req<T>(
    method: string,
    ep: string,
    opts: {
      schema?: z.ZodType<T>;
      body?: unknown;
      query?: object;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const path = `${ep}${qs(opts.query)}`;
    const body = opts.body;
    const isF = body instanceof FormData;
    const res = await this.okRaw(
      path,
      {
        method,
        headers: this.hdrs({
          Accept: "application/json",
          ...(!isF && body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        }),
        ...(body !== undefined
          ? { body: isF ? body : JSON.stringify(body) }
          : {}),
      },
      false,
      opts.timeoutMs,
    );
    const raw: unknown = await res.json();
    if (!opts.schema) return raw as T;
    const r = opts.schema.safeParse(raw);
    if (!r.success)
      throw new CliError(
        `Unexpected response from ${path}: ${r.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ")}`,
      );
    return r.data;
  }
  g = <T>(
    ep: string,
    schema?: z.ZodType<T>,
    query?: object,
    opts?: { timeoutMs?: number },
  ) => this.req<T>("GET", ep, { schema, query, ...opts });
  p = <T>(
    ep: string,
    schema?: z.ZodType<T>,
    body?: unknown,
    opts?: { timeoutMs?: number },
  ) => this.req<T>("POST", ep, { schema, body, ...opts });
  d = (ep: string, query?: object, opts?: { timeoutMs?: number }) =>
    this.req<{ deleted: boolean }>("DELETE", ep, { query, ...opts });
  u = async <K extends string, T>(
    m: string,
    ep: string,
    k: K,
    sc: z.ZodType<T>,
    body?: unknown,
    query?: object,
    opts?: { timeoutMs?: number },
  ) =>
    (
      (await this.req(m, ep, {
        schema: wrap(k, sc),
        body,
        query,
        ...opts,
      })) as Record<K, T>
    )[k];
  async all<K extends string, T>(
    ep: string,
    key: K,
    sc: z.ZodType<T>,
  ): Promise<T[]> {
    const items: T[] = [];
    const env = wpg(key, sc);
    for (let page = 1; ; page += 1) {
      const d = (await this.g(ep, env, { page, pageSize: 100 })) as Record<
        K,
        T[]
      > & { pagination?: S.PaginationMeta };
      items.push(...d[key]);
      if (!d.pagination?.hasNext || !d[key].length) break;
    }
    return items;
  }
  async pageOrAll<K extends string, T>(
    ep: string,
    key: K,
    sc: z.ZodType<T>,
    p: ParsedArgs,
    defSize = 100,
  ) {
    if (p.booleans.all)
      return { items: await this.all(ep, key, sc), pagination: undefined };
    const d = (await this.g(
      ep,
      wpg(key, sc),
      parsePagination(p.strings, defSize),
    )) as Record<K, T[]> & { pagination?: S.PaginationMeta };
    return { items: d[key], pagination: d.pagination };
  }
  health = () => this.g<HealthResponse>("/health");
  getAuthMe = () => this.g("/api/v1/auth/me", S.AuthMeResponseSchema);
  listWorkspaces = () =>
    this.all("/api/v1/workspaces", "workspaces", S.WorkspaceSchema);
  listKbs = (id: string) =>
    this.all(W(id, "/kbs"), "kbs", S.KnowledgeBaseSchema);
  getJob = (id: string) =>
    this.u("GET", `/api/v1/jobs/${enc(id)}`, "job", S.CompileJobSchema);
  compileKb = (id: string, b: Record<string, unknown> = {}) =>
    this.u("POST", K(id, "/compile"), "job", S.CompileJobSchema, b);
  verifyPage = (
    id: string,
    body: S.VerifyPageInput & { page: string; path?: string },
  ) =>
    this.p(K(id, "/pages/verify"), S.VerifyPageResponseSchema, {
      ...body,
      path: body.path ?? body.page,
    });
  migrateOkfV03 = (id: string, body: S.MigrateOkfV03Input = {}) =>
    this.p(K(id, "/migrate-v03"), S.MigrateOkfV03ResponseSchema, body);
  sharePattern = (id: string, body: S.SharePatternInput) =>
    this.p(K(id, "/patterns/share"), S.SharePatternResponseSchema, body);
  pullPatterns = (id: string, body: S.PullPatternsInput) =>
    this.p(K(id, "/patterns/pull"), S.PullPatternsResponseSchema, body);
  packContext = (body: S.ContextPackRequest) =>
    this.p("/api/v1/context/pack", S.ContextPackResponseSchema, body);
  compileScenario = (id: string, body: S.ScenarioCompile = {}) =>
    this.p(K(id, "/scenarios/compile"), S.ScenarioCompilationSchema, body);
  rebaseProposal = (id: string, proposalId: string) =>
    this.p(
      K(id, `/proposals/${enc(proposalId)}/rebase`),
      S.RebaseProposalResultSchema,
      {},
    );
  getBusinessGraph = (id: string, query?: S.BusinessGraphQuery) =>
    this.g(K(id, "/business-graph"), S.BusinessGraphResponseSchema, query);
  analyzeImpact = (id: string, body: S.ImpactAnalysisQuery) =>
    this.p(K(id, "/impact-analysis"), S.ImpactAnalysisResponseSchema, body);
  runScenarioAudit = (id: string, body: S.ScenarioAuditRequest = {}) =>
    this.p(K(id, "/scenarios/audit"), S.ScenarioAuditRunSchema, body);
  listScenarioAudits = (id: string, query?: S.PaginationQuery) =>
    this.g(K(id, "/scenarios/audits"), S.ScenarioAuditHistorySchema, query);
  getScenarioAudit = (id: string, auditId: string) =>
    this.g(
      K(id, `/scenarios/audits/${enc(auditId)}`),
      S.ScenarioAuditRunSchema,
    );
  openLedger = (id: string, body: S.OpenLedgerInput) =>
    this.p(K(id, "/ledgers"), S.VerificationLedgerSchema, body);
  listLedgers = (
    id: string,
    query?: S.PaginationQuery & {
      taskKey?: string;
      status?: S.VerificationLedgerStatus;
      scenarioPath?: string;
    },
  ) => this.g(K(id, "/ledgers"), S.LedgerListResponseSchema, query);
  getLedger = (id: string, ledgerId: string) =>
    this.g(K(id, `/ledgers/${enc(ledgerId)}`), S.VerificationLedgerSchema);
  recordLedgerEvent = (
    id: string,
    ledgerId: string,
    body: S.RecordLedgerEventInput,
  ) =>
    this.p(
      K(id, `/ledgers/${enc(ledgerId)}/events`),
      S.LedgerEventResponseSchema,
      body,
    );
  runBenchmark = (id: string, body: S.RunBenchmarkInput) =>
    this.p(K(id, "/benchmarks/run"), S.BenchmarkRunSchema, body);
  rerunBenchmark = (id: string, body: S.RerunBenchmarkInput) =>
    this.p(K(id, "/benchmarks/rerun"), S.BenchmarkRunSchema, body);
  listBenchmarks = (id: string, query?: S.PaginationQuery) =>
    this.g(K(id, "/benchmarks"), S.BenchmarkHistorySchema, query);
  getBenchmark = (id: string, runId: string) =>
    this.g(K(id, `/benchmarks/${enc(runId)}`), S.BenchmarkRunSchema);
  generateEvalSuite = (
    id: string,
    body: z.input<typeof S.GenerateEvalSuiteInputSchema> = {},
  ) =>
    this.p(
      K(id, "/eval-suites/generate"),
      S.GenerateEvalSuiteResponseSchema,
      body,
    );
  listEvalSuites = (id: string, query?: S.PaginationQuery) =>
    this.g(K(id, "/eval-suites"), S.EvalSuiteListResponseSchema, query);
  getEvalSuite = (id: string, suiteId: string) =>
    this.g(K(id, `/eval-suites/${enc(suiteId)}`), S.EvalSuiteSchema);
  deleteEvalSuite = (id: string, suiteId: string) =>
    this.req("DELETE", K(id, `/eval-suites/${enc(suiteId)}`), {
      schema: z.object({ deleted: z.boolean(), suiteId: z.string() }),
    });
  runEvalSuite = (
    id: string,
    suiteId: string,
    body: z.input<typeof S.RunEvalSuiteInputSchema> = {},
  ) =>
    this.p(
      K(id, `/eval-suites/${enc(suiteId)}/run`),
      S.EvalSuiteRunResponseSchema,
      body,
    );
  listScenarioEvaluations = (id: string, query?: S.PaginationQuery) =>
    this.g(K(id, "/scenarios/evaluations"), S.EvaluationHistorySchema, query);
  getScenarioEvaluation = (id: string, runId: string) =>
    this.g(
      K(id, `/scenarios/evaluations/${enc(runId)}`),
      S.EvaluationRunSchema,
    );
  exportOkfBundle = (id: string) =>
    this.g(K(id, "/export/okf"), S.ExportOkfBundleResponseSchema);
  exportOkfViz = async (id: string) => {
    const res = await this.okRaw(K(id, "/export/viz"), {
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
  ) => this.p(K(id, "/bundle/push"), S.PushOkfBundleResponseSchema, body);
  listComputations = (id: string) =>
    this.g(K(id, "/computations"), S.AttestedComputationListResponseSchema);
  approveComputation = (
    id: string,
    body: S.ApproveComputationDefinitionInput,
  ) =>
    this.p(
      K(id, "/computations/approve"),
      S.ComputationApprovalRecordSchema,
      body,
    );
  recordComputationReceipt = (
    id: string,
    body: z.input<typeof S.RecordComputationReceiptInputSchema>,
  ) =>
    this.p(
      K(id, "/computations/receipts"),
      S.RecordComputationReceiptResponseSchema,
      body,
    );
  attestComputation = (
    id: string,
    body: z.input<typeof S.AttestComputationInputSchema>,
  ) =>
    this.p(
      K(id, "/computations/attest"),
      S.AttestComputationVerdictSchema,
      body,
    );
  getPageContent = (id: string, path: string) =>
    this.g<{
      page: S.OkfPage;
      claims: Array<{
        id: string;
        statement?: string;
        status?: string;
        evidence?: Array<{ resource: string; version?: string }>;
      }>;
      validation: {
        valid: boolean;
        issues: Array<{ code: string; message: string }>;
      };
    }>(K(id, "/pages/content"), undefined, { path });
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
    const raw = await this.p<Record<string, unknown>>(
      "/api/v1/ask",
      undefined,
      { ...b, stream: false },
    );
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
