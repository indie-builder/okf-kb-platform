import { z } from "zod";
import {
  ApproveComputationDefinitionInputSchema,
  AttestComputationInputSchema,
  AttestComputationVerdictSchema,
  AttestedComputationContractSchema,
  AttestedComputationListResponseSchema,
  ComputationApprovalRecordSchema,
  ExportOkfBundleResponseSchema,
  PushOkfBundleInputSchema,
  PushOkfBundleResponseSchema,
  RecordComputationReceiptInputSchema,
  RecordComputationReceiptResponseSchema,
  SaveScenarioSchema,
  SaveDomainSchema,
  ScenarioCompileSchema,
  ScenarioCompilationSchema,
  RunEvaluationSchema,
  EvaluationRunSchema,
  EvaluationHistorySchema,
  ReadScenarioEvidenceSchema,
  ScenarioEvidenceResultSchema,
  ScenarioListSchema,
  EvalSuiteSchema,
  EvalSuiteListResponseSchema,
  GenerateEvalSuiteInputSchema,
  GenerateEvalSuiteResponseSchema,
  RunEvalSuiteInputSchema,
  EvalSuiteRunResponseSchema,
} from "@okf-kb/shared";
type Schema = Record<string, unknown>;
type Param = {
  name: string;
  in: "path" | "query" | "header";
  required?: boolean;
  schema: Schema;
};
type RouteExtra = {
  params?: Param[];
  body?: Record<string, unknown>;
  responses?: Record<string, unknown>;
};

const STR: Schema = { type: "string" };
const INT: Schema = { type: "integer" };
const BOOL: Schema = { type: "boolean" };

const TYPES: Record<string, Schema> = {
  str: STR,
  "str?": { type: ["string", "null"] },
  int: INT,
  int0: { type: "integer", minimum: 0 },
  num: { type: "number" },
  bool: BOOL,
  "bool=true": { type: "boolean", default: true },
  email: { type: "string", format: "email" },
  dt: { type: "string", format: "date-time" },
  "str[]": { type: "array", items: STR },
  "obj[]": { type: "array", items: { type: "object" } },
  "obj*": { type: "object", additionalProperties: true },
  "obj?": { type: ["object", "null"] },
  any: {},
};

const ref = (name: string): Schema => ({
  $ref: `#/components/schemas/${name}`,
});
const enm = (values: string, extra?: Schema): Schema => ({
  type: "string",
  enum: values.split(" "),
  ...extra,
});
const int = (extra?: Schema): Schema => ({ type: "integer", ...extra });
const arr = (items: Schema, extra?: Schema): Schema => ({
  type: "array",
  ...extra,
  items,
});
const obj = (props: Record<string, Schema>, req?: string): Schema => {
  const required = req === "*" ? Object.keys(props) : req?.split(" ");
  return required?.length
    ? { type: "object", required, properties: props }
    : { type: "object", properties: props };
};
const model = (
  spec: string,
  req?: string,
  custom?: Record<string, Schema>,
): Schema => {
  const props: Record<string, Schema> = {};
  for (const token of spec.split(" ")) {
    const colon = token.indexOf(":");
    const name = colon === -1 ? token : token.slice(0, colon);
    const kind = colon === -1 ? "str" : token.slice(colon + 1);
    if (kind === "$") {
      props[name] = custom![name]!;
    } else if (kind.includes("|")) {
      props[name] = { type: "string", enum: kind.split("|") };
    } else if (kind.startsWith("#") && kind.endsWith("[]")) {
      props[name] = arr(ref(kind.slice(1, -2)));
    } else if (kind.startsWith("#")) {
      props[name] = ref(kind.slice(1));
    } else {
      props[name] = TYPES[kind]!;
    }
  }
  return obj(props, req);
};

const qp = (name: string, schema: Schema = STR, required?: boolean): Param =>
  required === undefined
    ? { name, in: "query", schema }
    : { name, in: "query", required, schema };
const hp = (name: string, schema: Schema = STR, required?: boolean): Param =>
  required === undefined
    ? { name, in: "header", schema }
    : { name, in: "header", required, schema };

const body = (
  spec: string,
  req?: string,
  custom?: Record<string, Schema>,
  required = true,
): RouteExtra => ({
  body: {
    required,
    content: { "application/json": { schema: model(spec, req, custom) } },
  },
});
const jsonResp = (description: string, schema: Schema) => ({
  description,
  content: { "application/json": { schema } },
});
const ERROR_RESPONSE = jsonResp(
  "Standard error envelope",
  ref("StandardErrorEnvelope"),
);

const TAGS = `
Health | Liveness, readiness, and API docs
Auth | First-run setup, email/password login, session lifecycle, invitations & user profile
Admin | Platform administrator user management
Workspaces | Multi-tenant workspaces, invitations, RBAC, scoped API keys & audit logs
Knowledge Bases | OKF v0.3 knowledge bases
OKF Pages | Git-versioned OKF pages, history, diff, rollback, graph, claims & export
Sources & Compile | Document/Git/URL/Feishu/Notion ingestion and async agentic compilation
External Sync | Pluggable external platform connectors (GitHub, GitLab, Feishu, Lark & custom plugins) with incremental sync-to-OKF compilation
Retrieval & Q&A | Pure OKF v0.3 H2 section multi-field BM25 + 1-hop typed epistemic graph search, exact section read & Claude Agent SDK Q&A
MCP | Remote Streamable HTTP Model Context Protocol endpoint (35 tools with agent, read, and full profiles, 4 resources, and 5 prompts)
`
  .trim()
  .split("\n")
  .map((line) => {
    const [name = "", description = ""] = line.split(" | ");
    return { name, description };
  });

const SECURITY_SCHEMES = {
  cookieAuth: { type: "apiKey", in: "cookie", name: "okf_session" },
  bearerAuth: {
    type: "http",
    scheme: "bearer",
    bearerFormat: "Session Token or API Key",
  },
  apiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
};

const SCHEMAS: Record<string, Schema> = {
  ScenarioCatalog: z.toJSONSchema(ScenarioListSchema),
  ScenarioCompilation: z.toJSONSchema(ScenarioCompilationSchema),
  ScenarioEvidence: z.toJSONSchema(ScenarioEvidenceResultSchema),
  ScenarioEvaluation: z.toJSONSchema(EvaluationRunSchema),
  ScenarioHistory: z.toJSONSchema(EvaluationHistorySchema),
  EvalSuite: z.toJSONSchema(EvalSuiteSchema),
  EvalSuiteList: z.toJSONSchema(EvalSuiteListResponseSchema),
  GenerateEvalSuiteResponse: z.toJSONSchema(GenerateEvalSuiteResponseSchema),
  EvalSuiteRunResponse: z.toJSONSchema(EvalSuiteRunResponseSchema),
  ExportOkfBundleResponse: z.toJSONSchema(ExportOkfBundleResponseSchema),
  PushOkfBundleResponse: z.toJSONSchema(PushOkfBundleResponseSchema),
  AttestedComputationContract: z.toJSONSchema(
    AttestedComputationContractSchema,
  ),
  AttestedComputationListResponse: z.toJSONSchema(
    AttestedComputationListResponseSchema,
  ),
  ComputationApprovalRecord: z.toJSONSchema(ComputationApprovalRecordSchema),
  RecordComputationReceiptResponse: z.toJSONSchema(
    RecordComputationReceiptResponseSchema,
  ),
  AttestComputationVerdict: z.toJSONSchema(AttestComputationVerdictSchema),
  ErrorCode: enm(
    "bad_request validation_error unauthorized forbidden not_found conflict payload_too_large unprocessable_entity rate_limited bad_gateway service_unavailable gateway_timeout internal_error",
  ),
  StandardErrorEnvelope: obj(
    {
      error: model(
        "code:#ErrorCode message requestId traceId details:any",
        "code message",
      ),
    },
    "*",
  ),
  PaginationMeta: model(
    "page:$ pageSize:$ total:int0 totalPages:int0 hasNext:bool hasPrev:bool nextCursor:str?",
    "*",
    { page: int({ minimum: 1 }), pageSize: int({ minimum: 1, maximum: 100 }) },
  ),
  HealthCheckStatus: model(
    "ok:bool configured:bool latencyMs:num url detail",
    "ok",
  ),
  HealthReadyResponse: model(
    "status:ok|degraded runtime:$ role:all|api|worker storageMode:$ version checks:$ capabilities:$",
    "status runtime role storageMode version checks",
    {
      runtime: { type: "string", const: "bun" },
      storageMode: { type: "string", const: "postgres" },
      checks: model(
        "database:#HealthCheckStatus redis:#HealthCheckStatus docreader:#HealthCheckStatus",
      ),
      capabilities: model(
        "okfVersion epistemicGraph:bool bm25:bool",
        "okfVersion epistemicGraph bm25",
      ),
    },
  ),
  AuditLog: model(
    "id workspaceId actorKeyId:str? actorUserId:str? actorEmail:str? authType:session|api_key|dev_fallback|system actorRole:owner|admin|editor|viewer action resourceType resourceId:str? requestId:str? traceId:str? metadata:obj* createdAt:dt",
    "id workspaceId actorKeyId actorRole action resourceType resourceId requestId metadata createdAt",
  ),
  User: model(
    "id email:email name avatarUrl:str? systemRole:platform_admin|user status:active|disabled lastLoginAt:str? createdAt:dt updatedAt:dt",
    "id email name systemRole status createdAt updatedAt",
  ),
  WorkspaceInvitation: model(
    "id workspaceId email:email role:admin|editor|viewer invitedByUserId:str? expiresAt:dt acceptedAt:str? revokedAt:str? createdAt:dt",
    "id workspaceId email role expiresAt createdAt",
  ),
  Workspace: model(
    "id slug name description createdAt updatedAt",
    "id slug name createdAt updatedAt",
  ),
  KnowledgeBase: model(
    "id workspaceId slug name description mode:docs|code|hybrid language pageCount:int qaConfig:obj* protectStablePages:bool createdAt updatedAt",
    "id workspaceId slug name mode language createdAt updatedAt",
  ),
  KbProposal: model(
    "id kbId workspaceId path title summary status:open|approved|rejected|superseded baseVersionHash:str? proposedMarkdown diffText lintWarnings:obj[] preflightSummary:$ proposerUserId:str? proposerEmail:str? proposerKeyId:str? proposerKind reviewerUserId:str? reviewerEmail:str? reviewNote:str? appliedCommitSha:str? createdAt updatedAt reviewedAt:str?",
    "*",
    {
      preflightSummary: {
        type: ["object", "null"],
        properties: { totalClaims: INT, staleCount: INT, unresolvedCount: INT },
      },
    },
  ),
  CheckDiffResponse: model(
    "kbId kbName checkedFiles:str[] affectedPages:obj[] hasDrift:bool totalAffectedPages:int totalAffectedClaims:int repairPrompt",
    "kbId kbName checkedFiles affectedPages hasDrift totalAffectedPages totalAffectedClaims",
  ),
  OkfBundleLintReport: model(
    "pageCount:int warnings:obj[] wantedPages:$",
    "*",
    {
      wantedPages: arr(model("target count:int referencedBy:str[]", "*")),
    },
  ),
  CheckDuplicateResponse: model(
    "kbId createSafety:exists|probable|unknown hasDuplicates:bool hasPotentialDuplicates:bool candidates:$",
    "*",
    {
      candidates: arr(model("path title score:num reasons:str[]", "*")),
    },
  ),
  VerifyPageResponse: model(
    "kbId page verifiedBy verifiedAt trustTier:unverified|machine-confirmed|human-reviewed commitSha:str? published:bool staleAfter",
    "*",
  ),
  MigrateOkfV03Response: model(
    "kbId dryRun:bool migratedPages:str[] portableLinksConverted:int0 warnings:str[] commitSha:str?",
    "*",
  ),
  SharePatternResponse: model(
    "sourceKbId sourcePage targetKbId targetPath dryRun:bool blocked:bool findings:str[] replacementsApplied:int0 sanitizedMarkdown commitSha:str?",
    "sourceKbId sourcePage dryRun blocked findings replacementsApplied sanitizedMarkdown",
  ),
  PullPatternsResponse: model(
    "targetKbId sourceKbId dryRun:bool pulled:str[] skippedDuplicates:$ blocked:$ commitSha:str?",
    "targetKbId sourceKbId dryRun pulled skippedDuplicates blocked",
    {
      skippedDuplicates: arr(model("page reason", "*")),
      blocked: arr(model("page findings:str[]", "*")),
    },
  ),
  SearchEpistemicAlert: model(
    "type:supersedes|contradicts source related relatedTitle relatedStatus direction:outbound|inbound",
    "type source related",
  ),
  KbSearchResponse: model(
    "results:obj[] total:int0 expandHops:int0 epistemicAlerts:#SearchEpistemicAlert[]",
    "results total",
  ),
  ImportOkfBundleResponse: model(
    "kbId mode:merge|replace importedFiles:int0 removedFiles:int0 pageCount:int0 sectionCount:int0 commitSha:str?",
    "*",
  ),
  MoveOkfPageResponse: model(
    "kbId fromPath toPath rewrittenPages:str[] commitSha:str?",
    "*",
  ),
  FactSweepResponse: model(
    "kbId applied:bool targetPath targetTitle staleClaim newFact totalScanned:int totalAffected:int authoritative:obj? restatements:obj[] plannedEdits:obj[] historicalPreserved:obj[] createdProposals:#KbProposal[]",
    "*",
  ),
  ChatSession: model(
    "id workspaceId title kbIds:str[] activeProfile:code|docs|cross-kb pinned:bool shareToken:str? shareExpiresAt:str? messageCount:int lastMessageAt:str? createdAt updatedAt",
    "id workspaceId title kbIds activeProfile pinned messageCount createdAt updatedAt",
  ),
  ChatFeedback: model(
    "id workspaceId sessionId messageId rating:up|down tags:str[] comment:str? targetKbId:str? targetPage:str? governanceStatus:open|triaged|resolved createdAt updatedAt",
    "id workspaceId sessionId messageId rating tags governanceStatus createdAt",
  ),
  KbFaq: model(
    "id kbId workspaceId question similarQuestions:str[] answer sourcePage:str? tags:str[] enabled:bool hitCount:int0 createdBy:str? createdAt updatedAt",
    "id kbId workspaceId question similarQuestions answer tags enabled hitCount createdAt updatedAt",
  ),
  WorkspaceUsageSummary: model(
    "workspaceId periodDays:$ totalEvents:int0 totalInputTokens:int0 totalOutputTokens:int0 totalTokens:int0 monthlyQuotaTokens:int0 quotaExceeded:bool byKind:obj[] byKb:obj[]",
    "*",
    { periodDays: int({ minimum: 1 }) },
  ),
};

const MCP_PROFILE = enm("agent read full", { default: "full" });
const PAGE_1 = int({ default: 1 });
const PAGE_SIZE_20 = int({ default: 20, maximum: 100 });
const PAGE_SIZE_50 = int({ default: 50, maximum: 100 });
const MAX_TOKENS = int({ minimum: 200, maximum: 32000, default: 6000 });

const requestBody = (schema: z.ZodType): RouteExtra => ({
  body: {
    required: true,
    content: {
      "application/json": { schema: z.toJSONSchema(schema, { io: "input" }) },
    },
  },
});
const ROUTE_EXTRAS: Record<string, Param[] | RouteExtra> = {
  "GET /metrics": {
    responses: {
      "200": {
        description: "Prometheus text format metrics",
        content: { "text/plain": { schema: STR } },
      },
    },
  },
  "GET /api/v1/workspaces": [
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_20),
    qp("cursor"),
    qp("sortBy"),
    qp("sortOrder", enm("asc desc")),
    qp("q"),
  ],
  "POST /api/v1/workspaces": [hp("Idempotency-Key"), hp("traceparent")],
  "GET /api/v1/workspaces/{wsId}/usage": [
    qp("days", int({ minimum: 1, maximum: 365, default: 30 }), false),
  ],
  "GET /api/v1/workspaces/{wsId}/audit-logs": [
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_50),
    qp("limit", PAGE_SIZE_50),
    qp("cursor"),
    qp("sortOrder", enm("asc desc")),
    qp("q"),
    qp("role", enm("owner admin editor viewer")),
    qp("authType", enm("session api_key dev_fallback system")),
    qp("sortBy", enm("createdAt action resourceType")),
  ],
  "POST /api/v1/kbs/{kbId}/domains": requestBody(SaveDomainSchema),
  "POST /api/v1/kbs/{kbId}/scenarios": requestBody(SaveScenarioSchema),
  "POST /api/v1/kbs/{kbId}/scenarios/compile": requestBody(
    ScenarioCompileSchema,
  ),
  "POST /api/v1/kbs/{kbId}/scenarios/evidence": requestBody(
    ReadScenarioEvidenceSchema,
  ),
  "POST /api/v1/kbs/{kbId}/scenarios/evaluate":
    requestBody(RunEvaluationSchema),
  "GET /api/v1/kbs/{kbId}/scenarios/evaluations": [
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_20),
  ],
  "POST /api/v1/kbs/{kbId}/eval-suites/generate": {
    body: {
      required: false,
      content: {
        "application/json": {
          schema: z.toJSONSchema(GenerateEvalSuiteInputSchema, { io: "input" }),
        },
      },
    },
  },
  "GET /api/v1/kbs/{kbId}/eval-suites": [
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_20),
    qp("q"),
    qp("sortBy", enm("createdAt name")),
    qp("sortOrder", enm("asc desc")),
  ],
  "POST /api/v1/kbs/{kbId}/eval-suites/{suiteId}/run": {
    body: {
      required: false,
      content: {
        "application/json": {
          schema: z.toJSONSchema(RunEvalSuiteInputSchema, { io: "input" }),
        },
      },
    },
  },
  "GET /api/v1/kbs/{kbId}/graph": [qp("view", enm("links"))],
  "GET /api/v1/kbs/{kbId}/claims": [qp("view", enm("issues"))],
  "GET /api/v1/kbs/{kbId}/pages/content": [qp("path", STR, true)],
  "DELETE /api/v1/kbs/{kbId}/pages/content": [qp("path", STR, true)],
  "GET /api/v1/kbs/{kbId}/pages/history": [qp("path")],
  "GET /api/v1/kbs/{kbId}/pages/diff": [
    qp("path", STR, true),
    qp("from", STR, true),
    qp("to", { type: "string", default: "HEAD" }),
  ],
  "POST /api/v1/kbs/{kbId}/pages/verify": body(
    "page path humanId note commitMessage staleAfter publish:bool expectedVersionHash expectedDependencies:obj*",
  ),
  "POST /api/v1/kbs/{kbId}/pages/check-duplicate": body(
    "path title markdown aliases:str[] threshold:$ limit:$",
    "title markdown",
    {
      threshold: { type: "number", minimum: 0, maximum: 1 },
      limit: int({ minimum: 1, maximum: 50 }),
    },
  ),
  "POST /api/v1/kbs/{kbId}/pages/move": body(
    "fromPath toPath rewriteLinks:bool=true commitMessage",
    "fromPath toPath",
  ),
  "POST /api/v1/kbs/{kbId}/facts/sweep": body(
    "targetPath staleClaim newFact applyAsProposals:bool replaceRestatementsWithLink:bool summary",
    "targetPath staleClaim newFact",
  ),
  "POST /api/v1/kbs/{kbId}/migrate-v03": body(
    "dryRun:bool portableLinks:bool commitMessage",
    undefined,
    undefined,
    false,
  ),
  "POST /api/v1/kbs/{kbId}/patterns/share": body(
    "page targetKbId targetPath entityReplacements:obj* customDenylist:str[] allowedDomains:str[] dryRun:bool",
    "page",
  ),
  "POST /api/v1/kbs/{kbId}/patterns/pull": body(
    "sourceKbId prefix dryRun:bool overwrite:bool",
    "sourceKbId",
  ),
  "GET /api/v1/kbs/{kbId}/export/viz": {
    responses: {
      "200": {
        description:
          "Offline sanitized OKF v0.3 HTML visualizer attachment with strict CSP header",
        content: { "text/html": { schema: STR } },
      },
    },
  },
  "POST /api/v1/kbs/{kbId}/bundle/push": requestBody(PushOkfBundleInputSchema),
  "POST /api/v1/kbs/{kbId}/computations/approve": requestBody(
    ApproveComputationDefinitionInputSchema,
  ),
  "POST /api/v1/kbs/{kbId}/computations/receipts": requestBody(
    RecordComputationReceiptInputSchema,
  ),
  "POST /api/v1/kbs/{kbId}/computations/attest": requestBody(
    AttestComputationInputSchema,
  ),
  "POST /api/v1/kbs/{kbId}/import/okf": body(
    "files:$ mode:$ commitMessage portable:bool",
    "files",
    {
      files: arr(model("path content encoding:utf8|base64", "path content"), {
        minItems: 1,
        maxItems: 2000,
      }),
      mode: enm("merge replace", { default: "merge" }),
    },
  ),
  "POST /api/v1/kbs/{kbId}/claims/check-diff": body(
    "gitDiff repository changedFiles:$ includePrompt:bool",
    undefined,
    {
      changedFiles: arr(
        model("path deleted:bool hunks:$", "path", {
          hunks: arr(model("start:int end:int", "*")),
        }),
      ),
    },
  ),
  "GET /api/v1/kbs/{kbId}/proposals": [
    qp("status", enm("open approved rejected superseded all"), false),
    qp("page", INT, false),
    qp("pageSize", INT, false),
  ],
  "POST /api/v1/kbs/{kbId}/proposals": body(
    "path markdown summary baseVersionHash claimOps:obj[] blockOnDlp:bool",
    "path markdown",
  ),
  "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/approve": body(
    "note force:bool",
    undefined,
    undefined,
    false,
  ),
  "POST /api/v1/kbs/{kbId}/proposals/{proposalId}/reject": body(
    "note",
    undefined,
    undefined,
    false,
  ),
  "GET /api/v1/kbs/{kbId}/sources/{sourceId}/chunks": [
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_20),
    qp("q"),
  ],
  "POST /api/v1/kbs/{kbId}/compile": body(
    "type:compile|sync|verify mode:full|incremental|init|update force:bool language compilerMode:auto|claude-agent-sdk|fallback instructions maxPages:$ sourceIds:str[] resumeJobId",
    undefined,
    { maxPages: int({ minimum: 1, maximum: 100 }) },
    false,
  ),
  "POST /api/v1/kbs/{kbId}/reindex": {
    responses: {
      "200": jsonResp(
        "OKF section reindex summary",
        model("kbId pageCount:int sectionCount:int", "*"),
      ),
    },
  },
  "POST /api/v1/search": body(
    "kbId kbIds:str[] workspaceId query paths:str[] limit:$ mode:$ expandHops:$ includeRaw:bool trust:$",
    "query",
    {
      limit: int({ minimum: 1, maximum: 20 }),
      mode: enm("graph bm25 exact", { default: "graph" }),
      expandHops: int({ minimum: 0, maximum: 1 }),
      trust: enm("all current reviewed"),
    },
  ),
  "POST /api/v1/read/batch": body("items:$ maxTokens:$", "items", {
    items: arr(
      model("kbId page sections:str[] includeProvenance:bool", "kbId page"),
      {
        minItems: 1,
        maxItems: 30,
      },
    ),
    maxTokens: MAX_TOKENS,
  }),
  "POST /api/v1/context/pack": body(
    "workspaceId kbId kbIds:str[] query activeFiles:str[] repository gitDiff scenariosOnly:bool scenario trust:$ maxTokens:$ includeGraphNeighbors:bool=true includeProvenance:bool=true",
    undefined,
    { maxTokens: MAX_TOKENS, trust: enm("all current reviewed") },
  ),
  "POST /api/v1/kbs/{kbId}/sync-connections": [hp("Idempotency-Key")],
  "GET /api/v1/workspaces/{wsId}/chat/sessions": [qp("kbId"), qp("q")],
  "GET /api/v1/kbs/{kbId}/feedback": [
    qp("status", enm("pending open triaged resolved")),
    qp("feedbackId"),
    qp("q"),
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_20),
    qp("rating", enm("up down")),
  ],
  "GET /api/v1/kbs/{kbId}/requests": [
    qp("scope", enm("mine team")),
    qp("status", enm("open answered")),
    qp("q"),
    qp("page", PAGE_1),
    qp("pageSize", PAGE_SIZE_20),
  ],
  "POST /api/v1/kbs/{kbId}/requests": body("question", "question"),
  "POST /api/v1/kbs/{kbId}/requests/{requestId}/reply": body(
    "answer sourcePage:str?",
    "answer",
  ),
  "GET /api/v1/kbs/{kbId}/faqs": [
    qp("enabledOnly", BOOL, false),
    qp("q", STR, false),
    qp("page", PAGE_1, false),
    qp("pageSize", PAGE_SIZE_20, false),
  ],
  "POST /api/v1/kbs/{kbId}/faqs": body(
    "question similarQuestions:str[] answer sourcePage:str? tags:str[] enabled:bool",
    "question answer",
  ),
  "POST /api/v1/kbs/{kbId}/faqs/from-feedback": body(
    "feedbackId question answer similarQuestions:str[] sourcePage tags:str[] resolveFeedback:bool=true",
    "feedbackId answer",
  ),
  "POST /mcp": [
    qp("workspaceId", STR, false),
    hp("X-OKF-Workspace-Id", STR, false),
    qp("kbId", STR, false),
    hp("X-OKF-KB-Id", STR, false),
    qp("profile", MCP_PROFILE, false),
    hp("X-OKF-MCP-Profile", MCP_PROFILE, false),
  ],
};

const ROUTE_TABLE = `
@Health
!GET /health | Basic service health | Healthy
!GET /health/live | Liveness probe | Process is alive
!GET /health/ready | Readiness probe (DB, Redis, Docreader) | 200:#HealthReadyResponse:Database ready; 503:Database unavailable
!GET /openapi.json | OpenAPI 3.1 JSON specification | OpenAPI document
!GET /docs | Interactive API Explorer | HTML explorer
!GET /metrics | Prometheus text exposition metrics (optional Bearer or X-Metrics-Token auth when METRICS_TOKEN is set) |  | 401
@Auth
!GET /api/v1/auth/status | Get authentication mode, setup state, and registration policy | Auth status
!POST /api/v1/auth/setup | Complete one-time first-run platform admin setup | 201:Platform admin created and signed in | 403,429
!POST /api/v1/auth/login | Authenticate with email and password (web sets okf_session cookie; cli returns bearer token) | Authenticated user and workspaces | 401,403,429
!POST /api/v1/auth/register | Register a new user account (enabled when AUTH_REGISTRATION_MODE=open) | 201:User and personal workspace created | 403,409,429
!GET /api/v1/auth/invitations/{token} | Inspect a pending workspace invitation by raw token | Masked invitation metadata | 404,409
!POST /api/v1/auth/invitations/{token}/accept | Accept a workspace invitation and sign in | Invitation accepted | 401,404,409,429
GET /api/v1/auth/me | Inspect active principal, user profile, and accessible workspaces with effective permissions | Principal, user, and workspaces | 401
POST /api/v1/auth/logout | Revoke current session and clear okf_session cookie | Logged out
POST /api/v1/auth/logout-all | Revoke all active sessions for the current user | Revoked session count | 403
GET /api/v1/auth/sessions | List active sessions for the current user | Active sessions | 403
DELETE /api/v1/auth/sessions/{sessionId} | Revoke a specific session owned by the current user | Session revoked | 404
PATCH /api/v1/users/me | Update current user display name or avatar URL | Updated user | 403
POST /api/v1/users/me/password | Change current user password and revoke all other active sessions | Password updated | 401,403
@Admin
GET /api/v1/admin/users | List all users (platform_admin only, paginated) | Users list with pagination | 403
PATCH /api/v1/admin/users/{userId} | Update user status or systemRole (platform_admin only; protects sole admin and sole workspace owner) | Updated user | 403,404,409
@Workspaces
GET /api/v1/workspaces | List accessible workspaces (paginated) | Workspaces list with pagination | 401
POST /api/v1/workspaces | Create workspace (human session respecting ALLOW_USER_WORKSPACE_CREATE or platform_admin; forbidden for workspace-scoped API keys; supports Idempotency-Key) | 201:Workspace created | 400,403,409
GET /api/v1/workspaces/{wsId} | Get workspace with members (workspace:read) | Workspace and members | 404
PATCH /api/v1/workspaces/{wsId} | Update workspace name or description (workspace:update, admin+) | Updated workspace | 403,404
DELETE /api/v1/workspaces/{wsId} | Delete workspace and all associated KBs and storage (workspace:delete, owner only) | Workspace deleted | 403,404
POST /api/v1/workspaces/{wsId}/transfer-ownership | Atomically transfer workspace ownership to another member (workspace:transfer, owner only) | Updated workspace members | 403,404,409
GET /api/v1/workspaces/{wsId}/invitations | List pending workspace invitations (member:manage, admin+) | Pending invitations | 403
POST /api/v1/workspaces/{wsId}/invitations | Create a 7-day workspace invitation link (member:manage, admin+; owner role disallowed) | 201:Invitation and one-time inviteUrl | 403,409
DELETE /api/v1/workspaces/{wsId}/invitations/{inviteId} | Revoke a pending workspace invitation (member:manage, admin+) | Invitation revoked | 403,404
GET /api/v1/workspaces/{wsId}/overview | Get workspace project overview with aggregated KPI summary and per-KB stats (viewer+) | Workspace overview with summary KPIs and KB stats | 403,404
GET /api/v1/workspaces/{wsId}/usage | Get workspace token usage summary and monthly quota status (kb:read) | 200:#WorkspaceUsageSummary:Workspace usage summary | 403,404
POST /api/v1/workspaces/{wsId}/members | Add workspace member (admin/owner) | 201:Member added | 403
PATCH /api/v1/workspaces/{wsId}/members/{memberId} | Update workspace member RBAC role | Role updated | 404
DELETE /api/v1/workspaces/{wsId}/members/{memberId} | Remove workspace member (admin/owner; prevents removing last owner) | Member removed | 403,404,409
GET /api/v1/workspaces/{wsId}/api-keys | List active workspace API keys | API keys
POST /api/v1/workspaces/{wsId}/api-keys | Create scoped workspace API key (apikey:manage, supports role, scopes, allowedKbIds & expiresAt with anti-escalation) | 201:API key and one-time secretKey | 403
DELETE /api/v1/workspaces/{wsId}/api-keys/{keyId} | Revoke workspace API key | Revoked
GET /api/v1/workspaces/{wsId}/audit-logs | List workspace audit logs (admin/owner, paginated) | Audit log list with pagination | 403
@Knowledge Bases
GET /api/v1/workspaces/{wsId}/kbs | List knowledge bases in workspace | Knowledge bases
POST /api/v1/workspaces/{wsId}/kbs | Create OKF v0.3 knowledge base | 201:Knowledge base created
GET /api/v1/kbs/{kbId} | Get knowledge base | Knowledge base
PATCH /api/v1/kbs/{kbId} | Update knowledge base metadata | Updated knowledge base
DELETE /api/v1/kbs/{kbId} | Delete knowledge base and Git storage (kb:delete, admin+) | Deleted | 403
@OKF Pages
GET /api/v1/kbs/{kbId}/activity | Check for sources and an active compile job, plus maintenance counts for authorized roles | Library activity | 403,404
POST /api/v1/kbs/{kbId}/domains | Save an OKF business domain. Existing published pages require review | Draft or proposal | 400,403,409
GET /api/v1/kbs/{kbId}/scenarios | Read domain and scenario dependencies, evidence and readiness | 200:#ScenarioCatalog:Scoped catalog | 403,404
POST /api/v1/kbs/{kbId}/scenarios | Save scenario draft or propose changes to a published version | Draft or proposal | 400,403,409,422
POST /api/v1/kbs/{kbId}/scenarios/compile | Preview linked evidence using the current source and document versions | 200:#ScenarioCompilation:Preview only | 400,403,409
POST /api/v1/kbs/{kbId}/scenarios/evidence | Read untrusted source text for an exact scenario reference | 200:#ScenarioEvidence:Source excerpt | 400,403,404,409
POST /api/v1/kbs/{kbId}/scenarios/evaluate | Run cases or replay a saved suite. Save and replay require page write permission | 200:#ScenarioEvaluation:Results and measured outcomes | 400,403,404,409
GET /api/v1/kbs/{kbId}/scenarios/evaluations | List saved evaluations for maintainers | 200:#ScenarioHistory:Saved run summaries | 403,404
GET /api/v1/kbs/{kbId}/scenarios/evaluations/{runId} | Read a saved evaluation and individual tasks | 200:#ScenarioEvaluation:Saved run | 403,404
POST /api/v1/kbs/{kbId}/eval-suites/generate | Generate a standardized leakage-checked evaluation suite from ready business scenarios (kb:read + page:write) | 200:#GenerateEvalSuiteResponse:Generated evaluation suite and optional immediate run | 400,403,404,409
GET /api/v1/kbs/{kbId}/eval-suites | List saved evaluation suite summaries without ground truth (kb:read) | 200:#EvalSuiteList:Paginated evaluation suite summaries | 403,404
GET /api/v1/kbs/{kbId}/eval-suites/{suiteId} | Read a full saved evaluation suite including routing cases and benchmark tasks (kb:read + page:write) | 200:#EvalSuite:Full evaluation suite | 403,404
DELETE /api/v1/kbs/{kbId}/eval-suites/{suiteId} | Delete an unreferenced saved evaluation suite (page:write; 409 if bound to an external sync connection) | Evaluation suite deleted | 403,404,409
POST /api/v1/kbs/{kbId}/eval-suites/{suiteId}/run | Run a saved evaluation suite against the current KB revision with leakage and drift guards (kb:read + page:write) | 200:#EvalSuiteRunResponse:Evaluation suite run results | 400,403,404,409
GET /api/v1/kbs/{kbId}/pages | List OKF concept pages | Page summaries
GET /api/v1/kbs/{kbId}/pages/content | Read OKF page markdown, claims, and validation | Page content
PUT /api/v1/kbs/{kbId}/pages/content | Upsert OKF page with repair, Git commit, index sync, and H2 re-index | Saved page
DELETE /api/v1/kbs/{kbId}/pages/content | Delete OKF page | Deleted
GET /api/v1/kbs/{kbId}/pages/history | Git revision history for KB or page | Revisions
GET /api/v1/kbs/{kbId}/pages/diff | Unified Git diff between two revisions | Unified diff
POST /api/v1/kbs/{kbId}/pages/verify | Verify a page and optionally publish a draft or renew stale_after (kb:update, editor+) | 200:#VerifyPageResponse:Verified page stamp | 400,403,404,409
POST /api/v1/kbs/{kbId}/pages/claims | Apply grounded claim mutations to OKF page (page:write, editor+) | Updated page claims | 403
POST /api/v1/kbs/{kbId}/pages/check-duplicate | Pre-write duplicate guard checking candidate title, aliases, and Markdown against existing KB pages with createSafety (kb:read) | 200:#CheckDuplicateResponse:Duplicate check candidates | 400,403
POST /api/v1/kbs/{kbId}/pages/rollback | Rollback OKF page to prior Git revision | Rolled back page
POST /api/v1/kbs/{kbId}/pages/move | Move/rename an OKF page atomically with relative Markdown link rewriting and claims migration (page:write, editor+) | 200:#MoveOkfPageResponse:Page moved and links rewritten | 400,403,404,409
GET /api/v1/kbs/{kbId}/graph | Knowledge graph nodes and typed epistemic edges | WikiGraph
GET /api/v1/kbs/{kbId}/lint | Run strict OKF v0.3 bundle linter returning warnings across all 10 OKF v0.3 lint codes and wantedPages | 200:#OkfBundleLintReport:OKF bundle lint report
POST /api/v1/kbs/{kbId}/facts/sweep | Plan or apply a tri-state fact sweep across authoritative and restatement pages while preserving historical pages (kb:read for dry-run, page:write for applyAsProposals: true) | 200:#FactSweepResponse:Dry-run fact sweep plan; 201:#FactSweepResponse:Fact sweep applied and proposals created | 400,403
POST /api/v1/kbs/{kbId}/migrate-v03 | Migrate knowledge base bundle to OKF v0.3 with optional RFC-3986 portable link conversion (kb:update, editor+) | 200:#MigrateOkfV03Response:OKF v0.3 migration result | 400,403,404
POST /api/v1/kbs/{kbId}/patterns/share | Sanitize and anonymize a pattern page with DLP guard and optionally publish into targetKbId (kb:read on source, kb:update on target when writing) | 200:#SharePatternResponse:Pattern sanitization and share report | 400,403,404,409
POST /api/v1/kbs/{kbId}/patterns/pull | Pull sanitized, non-blocked, duplicate-safe pattern pages from sourceKbId into this KB (kb:update on target, kb:read on source) | 200:#PullPatternsResponse:Pattern pull report | 400,403,404,422
GET /api/v1/kbs/{kbId}/export/okf | Export complete portable OKF v0.3 bundle from committed HEAD with headSha and UTF-8/base64 files | 200:#ExportOkfBundleResponse:Portable OKF v0.3 bundle snapshot | 403,404,409
GET /api/v1/kbs/{kbId}/export/viz | Export offline sanitized OKF v0.3 single-file HTML visualizer from committed HEAD (kb:read) |  | 403,404,409
POST /api/v1/kbs/{kbId}/import/okf | Import an OKF v0.3 portable bundle in merge or replace mode with atomic Git commit and full reindex (page:write, editor+) | 200:#ImportOkfBundleResponse:OKF bundle imported and reindexed | 400,403,404,413,422
POST /api/v1/kbs/{kbId}/bundle/push | Atomically push portable OKF v0.3 bundle upserts and deletes with optimistic expectedHeadSha check (kb:read + page:write) | 200:#PushOkfBundleResponse:OKF bundle pushed or dry-run validated | 400,403,404,409,413,422
GET /api/v1/kbs/{kbId}/computations | List OKF v0.3 Attested Computation contracts and definition approval states from committed HEAD (kb:read) | 200:#AttestedComputationListResponse:Attested computation contracts | 403,404,409
POST /api/v1/kbs/{kbId}/computations/approve | Approve a committed OKF v0.3 Attested Computation definition bound to revision and digests (kb:read + attestation:approve) | 200:#ComputationApprovalRecord:Computation definition approval record | 400,403,404,409
POST /api/v1/kbs/{kbId}/computations/receipts | Record an immutable execution receipt for an OKF v0.3 Attested Computation (attestation:record only) | 200:#RecordComputationReceiptResponse:Recorded or deduplicated computation receipt | 400,403,404,409
POST /api/v1/kbs/{kbId}/computations/attest | Attest an execution jobId against a committed OKF v0.3 Attested Computation contract and authoritative receipt (kb:read) | 200:#AttestComputationVerdict:Attestation verdict and gate decision | 400,403,404,409
GET /api/v1/kbs/{kbId}/claims | Inspect grounded claims and evidence drift | Claims and grounding issues
POST /api/v1/kbs/{kbId}/claims/check-diff | Check a unified git diff or changed file list against KB claims and sources for drift | 200:#CheckDiffResponse:Drift gate report and optional repair prompt
GET /api/v1/kbs/{kbId}/proposals | List page revision proposals for a knowledge base | Paginated proposals with openCount
POST /api/v1/kbs/{kbId}/proposals | Create a draft OKF page revision proposal | 201:Proposal created | 422
GET /api/v1/kbs/{kbId}/proposals/{proposalId} | Get a page revision proposal by ID | Proposal detail | 404
POST /api/v1/kbs/{kbId}/proposals/{proposalId}/approve | Approve and merge an open page revision proposal into Git | Proposal approved and committed | 409
POST /api/v1/kbs/{kbId}/proposals/{proposalId}/reject | Reject an open page revision proposal | Proposal rejected | 409
@Sources & Compile
GET /api/v1/kbs/{kbId}/sources | List ingested data sources | Data sources
POST /api/v1/kbs/{kbId}/sources | Ingest source (multipart upload or JSON upload/url/git/feishu/notion) | 201:Source ingested
GET /api/v1/kbs/{kbId}/raw-files | List Markdown files from the raw directory of the imported knowledge bundle (viewer+) | Raw paths and titles
GET /api/v1/kbs/{kbId}/sources/{sourceId}/content | Read the full stored source text before compilation (viewer+) | Source metadata and untrusted Markdown text | 404
GET /api/v1/kbs/{kbId}/sources/{sourceId}/chunks | List paginated source chunks with optional search filtering (viewer+) | Source metadata, chunks, and pagination | 404
POST /api/v1/kbs/{kbId}/sources/{sourceId}/sync | Refresh a standalone source and run claims drift preflight | Synced source and driftIssues | 400,404
DELETE /api/v1/kbs/{kbId}/sources/{sourceId} | Delete data source | Deleted
POST /api/v1/kbs/{kbId}/compile | Enqueue async OKF wiki compile job (supports resumeJobId checkpoint resume) | 202:Compile job queued
POST /api/v1/kbs/{kbId}/reindex | Rebuild KB OKF H2 section index (editor+) |  | 403,404
GET /api/v1/kbs/{kbId}/jobs | List compile jobs for KB | Compile jobs
GET /api/v1/jobs/{jobId} | Get compile job status | Compile job | 404
@Retrieval & Q&A
POST /api/v1/search | Pure OKF v0.3 multi-field BM25 + 1-hop typed epistemic graph search (graph, bm25, or exact) over OKF H2 sections | 200:#KbSearchResponse:Ranked H2 section hits with graphBoost, viaEdges, trustTier, and epistemicAlerts
POST /api/v1/read | Read exact H2 sections with optional OKF source & claim provenance | Section content and provenance
POST /api/v1/read/batch | Batch-read multiple OKF pages/sections with deduplication and maxTokens budget trimming | Token-budgeted batch section items and totals | 400,403,404
POST /api/v1/context/pack | Assemble progressive L0-L3 token-budgeted OKF context from activeFiles, gitDiff, and/or query | Packed Markdown context with budget stats, matchedPages, neighborPages, citations, and drift warnings | 400,403
POST /api/v1/ask | Grounded Q&A powered by Claude Agent SDK (JSON or SSE stream) | Answer JSON or text/event-stream
POST /api/v1/chat | Vercel AI SDK UI Message Stream chat endpoint wrapping Claude Agent SDK Q&A (viewer+) | SSE UI Message Stream (x-vercel-ai-ui-message-stream: v1) | 400,403
@External Sync
!POST /api/v1/webhooks/sync/{connId} | Receive GitHub (X-Hub-Signature-256) or GitLab (X-Gitlab-Token) push webhooks to trigger incremental sync | 200:Ping or ignored non-push event; 202:Webhook verified and incremental sync executed | 400,401,404
GET /api/v1/connectors/plugins | List registered external connector plugins and their schema-driven configFields | Registered connector plugin manifests
GET /api/v1/kbs/{kbId}/sync-connections | List external sync connections for a KB (paginated) | Masked sync connections and pagination | 404
POST /api/v1/kbs/{kbId}/sync-connections | Create an external sync connection (editor+, credentials AES-256-GCM encrypted, Idempotency-Key supported) | 201:Sync connection created (secrets masked) | 400,403
POST /api/v1/kbs/{kbId}/sync-connections/test | Test draft connector credentials before saving (editor+) | Connection test result
POST /api/v1/kbs/{kbId}/sync-connections/browse | Browse remote resources using draft connector credentials (editor+) | Remote resources list
PATCH /api/v1/kbs/{kbId}/sync-connections/{connId} | Update sync connection config, status, or schedule (editor+) | Updated sync connection | 404
DELETE /api/v1/kbs/{kbId}/sync-connections/{connId} | Delete an external sync connection (editor+) | Deleted | 404
POST /api/v1/kbs/{kbId}/sync-connections/{connId}/test | Test a saved external sync connection (editor+) | Connection test result | 404
POST /api/v1/kbs/{kbId}/sync-connections/{connId}/browse | Browse remote resources for a saved connection (editor+) | Remote resources list | 404
POST /api/v1/kbs/{kbId}/sync-connections/{connId}/run | Trigger an external sync run with automatic Claims drift check and OKF v0.3 compile (editor+) | Sync run log and optional spawned compileJob | 404
GET /api/v1/kbs/{kbId}/sync-connections/{connId}/logs | List paginated run logs for an external sync connection | Sync run logs and pagination | 404
@Knowledge Bases
GET /api/v1/kbs/{kbId}/qa-profile | Get adaptive QA profile, source composition, readiness, and starter questions for a knowledge base | KB QA profile response | 403,404
@Retrieval & Q&A
GET /api/v1/workspaces/{wsId}/chat/sessions | List persisted chat sessions in a workspace (pinned first, searchable by title and message text) | Chat sessions and pagination | 403
POST /api/v1/workspaces/{wsId}/chat/sessions | Create a new persisted chat session in a workspace | 201:Created chat session | 403
POST /api/v1/workspaces/{wsId}/chat/sessions/import | Bulk import legacy localStorage chat sessions into server storage | 201:Import summary | 403
GET /api/v1/chat/sessions/{sessionId} | Get a chat session and its full message tree with feedback | Session and messages | 404
PATCH /api/v1/chat/sessions/{sessionId} | Update chat session title, pinned state, or KB scope | Updated chat session | 404
DELETE /api/v1/chat/sessions/{sessionId} | Delete a chat session and cascade delete its messages and feedback | Deleted | 404
POST /api/v1/chat/sessions/{sessionId}/share | Create a read-only share token for a chat session (editor+) | 201:Share token metadata | 403,404
DELETE /api/v1/chat/sessions/{sessionId}/share | Revoke a chat session share token (editor+) | Share revoked | 403,404
GET /api/v1/chat/shared/{shareToken} | Read a shared chat session snapshot (redacts actor credentials) | Shared chat session snapshot | 404
POST /api/v1/chat/messages/{messageId}/feedback | Submit or update structured feedback on a chat message | 201:Saved chat feedback | 404
@Knowledge Bases
GET /api/v1/kbs/{kbId}/feedback | List Q&A feedback governance items targeting a knowledge base (editor+) | KB feedback list and pagination | 403
PATCH /api/v1/kbs/{kbId}/feedback/{feedbackId} | Update governance status on a KB Q&A feedback item (editor+) | Updated feedback item | 403,404
GET /api/v1/kbs/{kbId}/requests | List my knowledge requests or the team queue with page:write | Paginated requests | 400,403,404
POST /api/v1/kbs/{kbId}/requests | Ask library maintainers to fill a knowledge gap (kb:read) | 201:Submitted request | 400,403,404
POST /api/v1/kbs/{kbId}/requests/{requestId}/reply | Reply to a pending request and optionally link a current OKF page (page:write) | Answered request | 400,403,404,409
GET /api/v1/kbs/{kbId}/faqs | List curated FAQ entries for a knowledge base (kb:read) | Paginated FAQ list | 403,404
POST /api/v1/kbs/{kbId}/faqs | Create a curated FAQ entry (page:write) | 201:FAQ created | 403,404
PATCH /api/v1/kbs/{kbId}/faqs/{faqId} | Update a curated FAQ entry (page:write) | Updated FAQ | 403,404
DELETE /api/v1/kbs/{kbId}/faqs/{faqId} | Delete a curated FAQ entry (page:write) | FAQ deleted | 403,404
POST /api/v1/kbs/{kbId}/faqs/from-feedback | Convert a chat feedback item into a curated FAQ entry and optionally resolve the feedback (page:write) | 201:FAQ created from feedback | 403,404
@MCP
POST /mcp | Remote Streamable HTTP MCP JSON-RPC endpoint with optional workspaceId, kbId and profile=agent|read|full | MCP JSON-RPC response
`;

function buildPaths(): Record<string, Record<string, unknown>> {
  const paths: Record<string, Record<string, unknown>> = {};
  let currentTag = "";
  for (const rawLine of ROUTE_TABLE.trim().split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("@")) {
      currentTag = line.slice(1);
      continue;
    }
    const [head = "", summary = "", respPart = "", errPart = ""] =
      line.split(" | ");
    const isPublic = head.startsWith("!");
    const key = isPublic ? head.slice(1) : head;
    const [methodRaw = "", routePath = ""] = key.split(" ");
    const rawExtra = ROUTE_EXTRAS[key];
    const extra: RouteExtra = Array.isArray(rawExtra)
      ? { params: rawExtra }
      : (rawExtra ?? {});
    const pathParams: Param[] = [...routePath.matchAll(/\{([^}]+)\}/gu)].map(
      (match) => ({ name: match[1]!, in: "path", required: true, schema: STR }),
    );
    const parameters = [...pathParams, ...(extra.params ?? [])];
    const responses: Record<string, unknown> = { ...(extra.responses ?? {}) };
    if (respPart.trim()) {
      for (const entry of respPart.trim().split("; ")) {
        const refMatch = /^(\d{3}):#([^:]+):(.*)$/u.exec(entry);
        if (refMatch) {
          responses[refMatch[1]!] = jsonResp(refMatch[3]!, ref(refMatch[2]!));
        } else if (/^\d{3}:/u.test(entry)) {
          responses[entry.slice(0, 3)] = { description: entry.slice(4) };
        } else {
          responses["200"] = { description: entry };
        }
      }
    }
    if (errPart.trim()) {
      for (const code of errPart.trim().split(",")) {
        responses[code] = ERROR_RESPONSE;
      }
    }
    const operation: Record<string, unknown> = { tags: [currentTag], summary };
    if (isPublic) operation.security = [];
    if (parameters.length) operation.parameters = parameters;
    if (extra.body) operation.requestBody = extra.body;
    operation.responses = responses;
    (paths[routePath] ??= {})[methodRaw.toLowerCase()] = operation;
  }
  return paths;
}

const PATHS = buildPaths();

export function buildOpenApiSpec(serverUrl = "http://localhost:3100") {
  return {
    openapi: "3.1.0",
    info: {
      title: "OKF-KB Platform API",
      version: "0.1.0",
      description:
        "Enterprise Open Knowledge Format (OKF v0.3) Knowledge Base Platform HTTP REST & Remote Streamable HTTP MCP API.",
    },
    servers: [{ url: serverUrl }],
    security: [{ cookieAuth: [] }, { bearerAuth: [] }, { apiKeyAuth: [] }],
    tags: TAGS,
    components: { securitySchemes: SECURITY_SCHEMES, schemas: SCHEMAS },
    paths: PATHS,
  };
}

export function renderOpenApiDocsHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OKF-KB Platform API Explorer</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #f8fafc; color: #0f172a; }
    header { background: #0f172a; color: #f8fafc; padding: 18px 24px; display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; }
    header h1 { margin: 0; font-size: 18px; letter-spacing: -0.01em; }
    header a { color: #93c5fd; font-size: 13px; text-decoration: none; }
    .controls { display: flex; gap: 8px; align-items: center; }
    .controls input { padding: 6px 10px; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; width: 240px; font-size: 13px; }
    main { max-width: 1120px; margin: 20px auto; padding: 0 20px 60px; }
    .tag { margin-top: 24px; }
    .tag h2 { font-size: 15px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
    .op { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; margin: 10px 0; overflow: hidden; }
    .op-head { display: flex; gap: 12px; align-items: center; padding: 10px 14px; cursor: pointer; }
    .op-head:hover { background: #f8fafc; }
    .method { font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; min-width: 54px; text-align: center; }
    .GET { background: #dbeafe; color: #1d4ed8; }
    .POST { background: #dcfce7; color: #15803d; }
    .PUT { background: #fef3c7; color: #b45309; }
    .PATCH { background: #ede9fe; color: #6d28d9; }
    .DELETE { background: #fee2e2; color: #b91c1c; }
    .path { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; font-weight: 600; }
    .summary { color: #64748b; font-size: 13px; margin-left: auto; }
    .op-body { display: none; border-top: 1px solid #e2e8f0; padding: 14px; background: #fcfcfd; }
    .op.open .op-body { display: block; }
    .row { display: flex; gap: 8px; margin-bottom: 10px; }
    .row input, textarea { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; width: 100%; box-sizing: border-box; }
    button { background: #0f172a; color: #fff; border: none; border-radius: 6px; padding: 8px 14px; font-size: 13px; cursor: pointer; }
    button:hover { background: #1e293b; }
    pre { background: #0f172a; color: #e2e8f0; padding: 12px; border-radius: 6px; overflow: auto; font-size: 12px; max-height: 360px; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>OKF-KB Platform API Explorer</h1>
      <a href="/openapi.json" target="_blank" rel="noreferrer">Download OpenAPI 3.1 JSON (/openapi.json)</a>
    </div>
    <div class="controls">
      <label for="apiKey" style="font-size:12px;color:#cbd5e1;">API Key:</label>
      <input id="apiKey" value="okf_dev_local_key" placeholder="okf_dev_local_key" />
    </div>
  </header>
  <main id="app">Loading OpenAPI 3.1 specification...</main>
  <script>
    async function init() {
      const app = document.getElementById("app");
      const res = await fetch("/openapi.json");
      const spec = await res.json();
      const grouped = {};
      for (const [pathStr, methods] of Object.entries(spec.paths || {})) {
        for (const [method, meta] of Object.entries(methods)) {
          const tag = (meta.tags && meta.tags[0]) || "General";
          (grouped[tag] ||= []).push({ method: method.toUpperCase(), path: pathStr, meta });
        }
      }
      app.innerHTML = "";
      for (const [tag, items] of Object.entries(grouped)) {
        const sec = document.createElement("section");
        sec.className = "tag";
        sec.innerHTML = "<h2>" + tag + "</h2>";
        for (const item of items) {
          const card = document.createElement("div");
          card.className = "op";
          const head = document.createElement("div");
          head.className = "op-head";
          head.innerHTML =
            '<span class="method ' + item.method + '">' + item.method + '</span>' +
            '<span class="path">' + item.path + '</span>' +
            '<span class="summary">' + (item.meta.summary || "") + '</span>';
          head.onclick = () => card.classList.toggle("open");

          const body = document.createElement("div");
          body.className = "op-body";
          const pathInput = document.createElement("input");
          pathInput.value = item.path.replace("{wsId}", "ws-default");
          const row = document.createElement("div");
          row.className = "row";
          const sendBtn = document.createElement("button");
          sendBtn.textContent = "Send";
          row.append(pathInput, sendBtn);
          body.append(row);

          let bodyInput = null;
          if (["POST", "PUT", "PATCH"].includes(item.method)) {
            bodyInput = document.createElement("textarea");
            bodyInput.rows = 4;
            bodyInput.placeholder = '{"key": "value"}';
            body.append(bodyInput);
          }

          const out = document.createElement("pre");
          out.style.display = "none";
          body.append(out);

          sendBtn.onclick = async () => {
            const key = document.getElementById("apiKey").value.trim();
            const headers = {};
            if (key) headers["Authorization"] = "Bearer " + key;
            const opts = { method: item.method, headers };
            if (bodyInput && bodyInput.value.trim()) {
              headers["Content-Type"] = "application/json";
              opts.body = bodyInput.value;
            }
            out.style.display = "block";
            out.textContent = "Sending...";
            try {
              const r = await fetch(pathInput.value, opts);
              const txt = await r.text();
              let formatted = txt;
              try { formatted = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
              out.textContent = "HTTP " + r.status + " (X-Request-Id: " + (r.headers.get("x-request-id") || "-") + ")\\n\\n" + formatted;
            } catch (err) {
              out.textContent = String(err);
            }
          };

          card.append(head, body);
          sec.append(card);
        }
        app.append(sec);
      }
    }
    init();
  </script>
</body>
</html>`;
}
