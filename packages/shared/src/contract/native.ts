import { oc } from "@orpc/contract";
import { type JsonSchema, openapi } from "@orpc/openapi";
import { z } from "zod";
import {
  HealthLiveResponseSchema,
  HealthReadyResponseSchema,
  PaginationMetaSchema,
  StandardErrorEnvelopeSchema,
} from "../common.js";
import {
  CompileJobSchema,
  DataSourceSchema,
  DataSourceTypeSchema,
  OkfPageSummarySchema,
  OkfTrustTierSchema,
} from "../okf.js";
import { OkfLintWarningSchema } from "../proposal.js";
import {
  ChatMetaDataPartSchema,
  ChatProfileDataPartSchema,
  ChatSessionDataPartSchema,
  EpistemicEdgeTypeSchema,
  KbAskMessageSchema,
  KbAskStreamEventSchema,
  KbCitationSchema,
  RETRIEVAL_LIMITS,
} from "../retrieval.js";
import { SyncRunLogSchema } from "../sync.js";
import {
  IdempotencyHeadersSchema,
  type NativeHeaderSpec,
  type NativeOperationSpec,
  type NativeParameterSpec,
  namedSchema,
  ORPC_ERROR_STATUSES,
  OkfActorEventWireSchema,
  type OrpcErrorCode,
  PaginationQuerySchema,
  v1Contract,
  withErrors,
} from "./common.js";

const s1 = z.string().min(1);

export const ConditionalCacheRequestHeadersSchema = z.object({
  "if-none-match": z.string().optional(),
});

export const ConditionalCacheResponseHeadersSchema = z.object({
  etag: z.string().min(1).meta({
    description: "Entity tag for conditional cache revalidation",
  }),
  "cache-control": z.string().min(1).meta({
    description: "Cache revalidation policy",
  }),
});

const OkfPageSummaryModelSchema = namedSchema(
  "OkfPageSummary",
  OkfPageSummarySchema.extend({
    verified: z.array(OkfActorEventWireSchema),
    generated: OkfActorEventWireSchema.optional(),
  }),
);
const PaginationMetaModelSchema = namedSchema(
  "PaginationMeta",
  PaginationMetaSchema,
);

export const KbPageListResponseSchema = namedSchema(
  "KbPageListResponse",
  z.object({
    pages: z.array(OkfPageSummaryModelSchema),
    pagination: PaginationMetaModelSchema,
  }),
);

export const WikiGraphNodeSchema = namedSchema(
  "WikiGraphNode",
  z.object({
    id: z.string(),
    title: z.string(),
    type: z.string(),
    description: z.string(),
    tags: z.array(z.string()),
    aliases: z.array(z.string()),
    trustTier: OkfTrustTierSchema,
    isStale: z.boolean(),
    staleAfterMs: z.number().optional(),
    generatedAt: z.string().optional(),
    status: z.string().optional(),
    supersededBy: z.string().optional(),
    body: z.string(),
    size: z.number().int().nonnegative(),
    links: z.array(z.string()),
    backlinks: z.array(z.string()),
  }),
);

export const WikiGraphEdgeSchema = namedSchema(
  "WikiGraphEdge",
  z.object({
    source: z.string(),
    target: z.string(),
    relation: EpistemicEdgeTypeSchema.optional(),
  }),
);

export const WikiGraphSchema = namedSchema(
  "WikiGraph",
  z.object({
    root: z.string(),
    generatedAt: z.string(),
    types: z.array(z.string()),
    nodes: z.array(WikiGraphNodeSchema),
    edges: z.array(WikiGraphEdgeSchema),
  }),
);

export const WikiGraphLinkNodeSchema = namedSchema(
  "WikiGraphLinkNode",
  z.object({
    id: z.string(),
    title: z.string(),
    links: z.array(z.string()),
    backlinks: z.array(z.string()),
  }),
);

export const WikiGraphLinksResponseSchema = namedSchema(
  "WikiGraphLinksResponse",
  z.object({
    nodes: z.array(WikiGraphLinkNodeSchema),
  }),
);

export const KbGraphResponseSchema = namedSchema(
  "KbGraphResponse",
  z.union([WikiGraphSchema, WikiGraphLinksResponseSchema]),
);

export const OkfWantedPageSchema = namedSchema(
  "OkfWantedPage",
  z.object({
    target: z.string(),
    count: z.number().int().nonnegative(),
    referencedBy: z.array(z.string()),
  }),
);

export const OkfBundleLintReportSchema = namedSchema(
  "OkfBundleLintReport",
  z.object({
    pageCount: z.number().int().nonnegative(),
    warnings: z.array(OkfLintWarningSchema),
    wantedPages: z.array(OkfWantedPageSchema),
  }),
);

export const cachedKbReadContract = oc.router({
  pages: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/pages",
        operationId: "kbs.listPages",
        tags: ["OKF Pages"],
        summary: "List OKF concept pages",
        outputStructure: "detailed",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: s1 }),
        query: PaginationQuerySchema.optional(),
        headers: ConditionalCacheRequestHeadersSchema.optional(),
      }),
    )
    .output(
      z.union([
        z.object({
          status: z.literal(200).meta({ description: "OKF page summaries" }),
          headers: ConditionalCacheResponseHeadersSchema,
          body: KbPageListResponseSchema,
        }),
        z.object({
          status: z.literal(304).meta({ description: "Not Modified" }),
          headers: ConditionalCacheResponseHeadersSchema,
        }),
      ]),
    ),

  graph: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/graph",
        operationId: "kbs.getGraph",
        tags: ["OKF Pages"],
        summary: "Knowledge graph nodes and typed epistemic edges",
        outputStructure: "detailed",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: s1 }),
        query: z
          .object({
            view: z.literal("links").optional(),
          })
          .optional(),
        headers: ConditionalCacheRequestHeadersSchema.optional(),
      }),
    )
    .output(
      z.union([
        z.object({
          status: z
            .literal(200)
            .meta({ description: "WikiGraph or compact link graph view" }),
          headers: ConditionalCacheResponseHeadersSchema,
          body: KbGraphResponseSchema,
        }),
        z.object({
          status: z.literal(304).meta({ description: "Not Modified" }),
          headers: ConditionalCacheResponseHeadersSchema,
        }),
      ]),
    ),

  lint: v1Contract
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/lint",
        operationId: "kbs.lint",
        tags: ["OKF Pages"],
        summary:
          "Run strict OKF v0.3 bundle linter returning warnings across all 10 OKF v0.3 lint codes and wantedPages",
        outputStructure: "detailed",
      }),
    )
    .input(
      z.object({
        params: z.object({ kbId: s1 }),
        headers: ConditionalCacheRequestHeadersSchema.optional(),
      }),
    )
    .output(
      z.union([
        z.object({
          status: z
            .literal(200)
            .meta({ description: "OKF bundle lint report" }),
          headers: ConditionalCacheResponseHeadersSchema,
          body: OkfBundleLintReportSchema,
        }),
        z.object({
          status: z.literal(304).meta({ description: "Not Modified" }),
          headers: ConditionalCacheResponseHeadersSchema,
        }),
      ]),
    ),
});

export const SyncWebhookPayloadSchema = namedSchema(
  "SyncWebhookPayload",
  z.record(z.string(), z.unknown()),
);

export const SyncWebhookIgnoredResponseSchema = namedSchema(
  "SyncWebhookIgnoredResponse",
  z.object({
    ok: z.literal(true),
    event: z.string(),
    ignored: z.boolean().optional(),
  }),
);

export const SyncWebhookAcceptedResponseSchema = namedSchema(
  "SyncWebhookAcceptedResponse",
  z.object({
    accepted: z.literal(true),
    queuedFollowUp: z.literal(true).optional(),
    operationId: s1.optional(),
    syncRun: namedSchema("SyncRunLog", SyncRunLogSchema).nullable(),
    compileJob: namedSchema("CompileJob", CompileJobSchema).nullable(),
  }),
);

export const AskWireRequestSchema = namedSchema(
  "KbAskWireRequest",
  z.object({
    kbId: s1.optional(),
    kbIds: z.array(s1).optional(),
    workspaceId: s1.optional(),
    question: z.string().trim().min(1).max(RETRIEVAL_LIMITS.questionCharacters),
    maxTurns: z.number().int().min(1).max(20).optional(),
    mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
    stream: z.boolean().optional(),
    conversationHistory: z.array(KbAskMessageSchema).optional(),
    history: z.array(KbAskMessageSchema).optional(),
  }),
);

export const KbAskToolCallSchema = namedSchema(
  "KbAskToolCall",
  z.object({
    tool: s1,
    input: z.record(z.string(), z.unknown()),
    summary: z.string().optional(),
  }),
);

export const KbAskResponseSchema = namedSchema(
  "KbAskResponse",
  z.object({
    answer: z.string(),
    citations: z.array(KbCitationSchema),
    toolCalls: z.array(KbAskToolCallSchema),
    mode: z.enum(["claude-agent-sdk", "extractive-fallback"]),
  }),
);

export const ChatInputMessagePartSchema = z.looseObject({
  type: s1,
  text: z.string().optional(),
});

export const ChatInputMessageSchema = namedSchema(
  "ChatInputMessage",
  z.looseObject({
    id: z.string().optional(),
    role: z.enum(["user", "assistant", "system"]),
    parts: z.array(ChatInputMessagePartSchema).optional(),
    content: z.string().optional(),
  }),
);

export const ChatStreamRequestSchema = namedSchema(
  "ChatStreamRequest",
  z.object({
    kbId: s1.optional(),
    kbIds: z.array(s1).optional(),
    workspaceId: s1.optional(),
    id: z.string().optional(),
    sessionId: s1.optional(),
    parentMessageId: s1.nullable().optional(),
    messages: z.array(ChatInputMessageSchema).min(1),
    mode: z.enum(["auto", "claude-agent-sdk", "fallback"]).optional(),
    maxTurns: z.number().int().min(1).max(20).optional(),
    strictCitation: z.boolean().optional(),
    verifiedOnly: z.boolean().optional(),
    includeMermaid: z.boolean().optional(),
    pathHints: z
      .array(s1.max(RETRIEVAL_LIMITS.sourcePathCharacters))
      .max(RETRIEVAL_LIMITS.sourcePathHints)
      .optional(),
    compareMode: z.boolean().optional(),
  }),
);

export const ChatUiStreamChunkSchema = namedSchema(
  "ChatUiStreamChunk",
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("start") }),
    z.object({
      type: z.literal("data-session"),
      data: ChatSessionDataPartSchema,
    }),
    z.object({
      type: z.literal("data-profile"),
      data: ChatProfileDataPartSchema,
    }),
    z.object({
      type: z.literal("data-citations"),
      data: z.object({ citations: z.array(KbCitationSchema) }),
    }),
    z.object({
      type: z.literal("source-document"),
      sourceId: z.string(),
      mediaType: z.string(),
      title: z.string(),
      filename: z.string().optional(),
    }),
    z.object({ type: z.literal("text-start"), id: z.string() }),
    z.object({
      type: z.literal("text-delta"),
      id: z.string(),
      delta: z.string(),
    }),
    z.object({ type: z.literal("text-end"), id: z.string() }),
    z.object({
      type: z.literal("tool-input-available"),
      toolCallId: z.string(),
      toolName: z.string(),
      input: z.record(z.string(), z.unknown()),
      dynamic: z.boolean().optional(),
    }),
    z.object({
      type: z.literal("tool-output-available"),
      toolCallId: z.string(),
      output: z.unknown(),
      dynamic: z.boolean().optional(),
    }),
    z.object({ type: z.literal("data-meta"), data: ChatMetaDataPartSchema }),
    z.object({
      type: z.literal("finish"),
      finishReason: z.enum(["stop", "other"]),
    }),
    z.object({ type: z.literal("error"), errorText: z.string() }),
  ]),
);

export const IngestSourceJsonRequestSchema = namedSchema(
  "IngestSourceJsonRequest",
  z.object({
    type: DataSourceTypeSchema.default("upload"),
    name: s1.max(255).optional(),
    uri: s1.max(2048).optional(),
    url: s1.max(2048).optional(),
    repoUrl: s1.max(2048).optional(),
    filename: s1.max(512).optional(),
    content: z.string().optional(),
    contentBase64: z.string().optional(),
    mimeType: s1.optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  }),
);

export const IngestSourceMultipartJsonSchema: JsonSchema = {
  type: "object",
  required: ["file"],
  properties: {
    file: {
      type: "string",
      contentEncoding: "binary",
      description: "Uploaded source file",
    },
    name: {
      type: "string",
      minLength: 1,
      maxLength: 255,
      description: "Optional display name overriding the uploaded filename",
    },
  },
};

export const IngestSourceResponseSchema = namedSchema(
  "IngestSourceResponse",
  z.object({
    source: namedSchema("DataSource", DataSourceSchema),
  }),
);

export const HealthBasicResponseSchema = namedSchema(
  "HealthBasicResponse",
  z.object({
    status: z.literal("ok"),
    runtime: z.literal("bun"),
    storageMode: z.literal("postgres"),
    version: s1,
  }),
);

export const OpenApiDocumentSchema = namedSchema(
  "OpenApiDocument",
  z.looseObject({
    openapi: s1,
    info: z.looseObject({
      title: z.string(),
      version: z.string(),
    }),
    paths: z.record(z.string(), z.record(z.string(), z.unknown())),
  }),
);

export const McpJsonRpcIdSchema = z.union([z.string(), z.number().int()]);

const McpJsonRpcParamsSchema = namedSchema(
  "McpJsonRpcParams",
  z.looseObject({
    _meta: z
      .looseObject({
        progressToken: McpJsonRpcIdSchema.optional(),
        "io.modelcontextprotocol/related-task": z
          .object({ taskId: z.string() })
          .optional(),
      })
      .optional(),
  }),
);

const NON_INITIALIZE_METHOD_RE = /^(?!initialize$)[\s\S]*$/;

export const McpJsonRpcRequestMessageSchema = namedSchema(
  "McpJsonRpcRequestMessage",
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: McpJsonRpcIdSchema.optional(),
    method: z.string(),
    params: McpJsonRpcParamsSchema.optional(),
  }),
);

const McpJsonRpcBatchRequestMessageSchema = namedSchema(
  "McpJsonRpcBatchRequestMessage",
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: McpJsonRpcIdSchema.optional(),
    method: z.string().regex(NON_INITIALIZE_METHOD_RE),
    params: McpJsonRpcParamsSchema.optional(),
  }),
);

export const McpJsonRpcErrorObjectSchema = namedSchema(
  "McpJsonRpcErrorObject",
  z.object({
    code: z.number().int(),
    message: z.string(),
    data: z.unknown().optional(),
  }),
);

export const McpJsonRpcErrorResponseSchema = namedSchema(
  "McpJsonRpcErrorResponse",
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: McpJsonRpcIdSchema.nullable().optional(),
    error: McpJsonRpcErrorObjectSchema,
  }),
);

export const McpJsonRpcMessageErrorResponseSchema = namedSchema(
  "McpJsonRpcMessageErrorResponse",
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: McpJsonRpcIdSchema.optional(),
    error: McpJsonRpcErrorObjectSchema,
  }),
);

export const McpJsonRpcSuccessResponseSchema = namedSchema(
  "McpJsonRpcSuccessResponse",
  z.strictObject({
    jsonrpc: z.literal("2.0"),
    id: McpJsonRpcIdSchema,
    result: z.looseObject({
      _meta: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
);

export const McpJsonRpcMessageSchema = namedSchema(
  "McpJsonRpcMessage",
  z.union([
    McpJsonRpcSuccessResponseSchema,
    McpJsonRpcMessageErrorResponseSchema,
    McpJsonRpcRequestMessageSchema,
  ]),
);

const McpJsonRpcBatchMessageSchema = namedSchema(
  "McpJsonRpcBatchMessage",
  z.union([
    McpJsonRpcSuccessResponseSchema,
    McpJsonRpcMessageErrorResponseSchema,
    McpJsonRpcBatchRequestMessageSchema,
  ]),
);

export const McpJsonRpcRequestSchema = namedSchema(
  "McpJsonRpcRequest",
  z.union([
    McpJsonRpcMessageSchema,
    z.array(McpJsonRpcMessageSchema).length(1),
    z.array(McpJsonRpcBatchMessageSchema).max(100),
  ]),
);

const McpBadRequestResponseSchema = z.union([
  McpJsonRpcErrorResponseSchema,
  StandardErrorEnvelopeSchema,
]);

const McpPayloadTooLargeResponseSchema = z.union([
  StandardErrorEnvelopeSchema,
  McpJsonRpcErrorResponseSchema,
]);

export const McpJsonRpcResponseSchema = namedSchema(
  "McpJsonRpcResponse",
  z.union([
    McpJsonRpcSuccessResponseSchema,
    McpJsonRpcErrorResponseSchema,
    z
      .array(
        z.union([
          McpJsonRpcSuccessResponseSchema,
          McpJsonRpcErrorResponseSchema,
        ]),
      )
      .min(1),
  ]),
);

export interface NativeVersionedOperationSpec extends NativeOperationSpec {
  readonly scope: "versioned";
  readonly cachedContractKey?: keyof typeof cachedKbReadContract;
}

export interface NativeUnversionedOperationSpec extends NativeOperationSpec {
  readonly scope: "non-versioned";
  readonly requiresMetrics?: boolean;
}

const KB_ID_PATH_PARAMETER: NativeParameterSpec = {
  name: "kbId",
  in: "path",
  required: true,
  schema: s1,
};

const IF_NONE_MATCH_PARAMETER: NativeParameterSpec = {
  name: "If-None-Match",
  in: "header",
  required: false,
  description: "Weak or strong ETag for conditional GET revalidation",
  schema: z.string(),
};

const CACHED_JSON_RESPONSE_HEADERS: Readonly<Record<string, NativeHeaderSpec>> =
  {
    ETag: {
      required: true,
      description: "Entity tag for conditional cache revalidation",
      schema: z.string().min(1),
    },
    "Cache-Control": {
      required: true,
      description: "Cache revalidation policy",
      schema: z.string().min(1),
    },
  };

const IDEMPOTENCY_REPLAYED_HEADERS: Readonly<Record<string, NativeHeaderSpec>> =
  {
    "Idempotency-Replayed": {
      description:
        "Set to 'true' when the response was replayed from a prior request with the same Idempotency-Key",
      schema: z.enum(["true"]),
    },
  };

const PAGINATION_PARAMETERS: readonly NativeParameterSpec[] = [
  { name: "page", in: "query", schema: z.string() },
  { name: "pageSize", in: "query", schema: z.string() },
  { name: "limit", in: "query", schema: z.string() },
  { name: "offset", in: "query", schema: z.string() },
  { name: "cursor", in: "query", schema: z.string() },
  { name: "q", in: "query", schema: z.string() },
  { name: "sortBy", in: "query", schema: z.string() },
  { name: "sortOrder", in: "query", schema: z.string() },
];

const MCP_PROFILE_SCHEMA = z.enum(["agent", "read", "full"]);

const MCP_COMMON_PARAMETERS: readonly NativeParameterSpec[] = [
  { name: "workspaceId", in: "query", schema: z.string() },
  { name: "kbId", in: "query", schema: z.string() },
  { name: "profile", in: "query", schema: MCP_PROFILE_SCHEMA },
  { name: "X-OKF-Workspace-Id", in: "header", schema: z.string() },
  { name: "X-OKF-KB-Id", in: "header", schema: z.string() },
  { name: "X-OKF-MCP-Profile", in: "header", schema: MCP_PROFILE_SCHEMA },
  { name: "Mcp-Session-Id", in: "header", schema: z.string() },
  { name: "MCP-Protocol-Version", in: "header", schema: z.string() },
];

export const NATIVE_VERSIONED_OPERATIONS: readonly NativeVersionedOperationSpec[] =
  [
    {
      method: "POST",
      path: "/api/v1/webhooks/sync/{connId}",
      scope: "versioned",
      operationId: "sync.receiveWebhook",
      tags: ["External Sync"],
      summary:
        "Receive signed external connector webhooks (GitHub, GitLab) to trigger incremental sync",
      security: [{ webhookGithubSig: [] }, { webhookGitlabToken: [] }],
      reason:
        "Requires raw request bytes for HMAC signature verification and provider-specific webhook authentication",
      parameters: [
        { name: "connId", in: "path", required: true, schema: s1 },
        {
          name: "X-Hub-Signature-256",
          in: "header",
          description: "GitHub HMAC-SHA256 webhook signature",
          schema: z.string(),
        },
        {
          name: "X-GitHub-Event",
          in: "header",
          description: "GitHub webhook event type",
          schema: z.string(),
        },
        {
          name: "X-GitHub-Delivery",
          in: "header",
          description: "GitHub webhook delivery ID",
          schema: z.string(),
        },
        {
          name: "X-Gitlab-Token",
          in: "header",
          description: "GitLab shared webhook secret token",
          schema: z.string(),
        },
        {
          name: "X-Gitlab-Event",
          in: "header",
          description: "GitLab webhook event type",
          schema: z.string(),
        },
      ],
      requestBody: {
        required: true,
        description: "Raw signed JSON webhook event payload",
        content: {
          "application/json": { schema: SyncWebhookPayloadSchema },
        },
      },
      responses: {
        "200": {
          description: "Webhook ping or ignored non-push event",
          content: {
            "application/json": { schema: SyncWebhookIgnoredResponseSchema },
          },
        },
        "202": {
          description:
            "Webhook verified and incremental sync executed or queued",
          content: {
            "application/json": { schema: SyncWebhookAcceptedResponseSchema },
          },
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_404",
        "HTTP_413",
        "HTTP_429",
        "HTTP_500",
        "HTTP_502",
        "HTTP_504",
      ],
    },
    {
      method: "POST",
      path: "/api/v1/ask",
      scope: "versioned",
      operationId: "retrieval.ask",
      tags: ["Retrieval & Q&A"],
      summary:
        "Grounded Q&A powered by Claude Agent SDK (application/json or text/event-stream SSE)",
      reason:
        "Negotiates between JSON response and raw text/event-stream SSE frames via stream flag or Accept header",
      parameters: [
        {
          name: "Accept",
          in: "header",
          description:
            "Set to text/event-stream to stream SSE events when body.stream is omitted",
          schema: z.string(),
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: AskWireRequestSchema },
        },
      },
      responses: {
        "200": {
          description: "Grounded answer JSON or SSE event stream",
          content: {
            "application/json": { schema: KbAskResponseSchema },
            "text/event-stream": {
              schema: namedSchema("KbAskStreamEvent", KbAskStreamEventSchema),
            },
          },
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_403",
        "HTTP_404",
        "HTTP_413",
        "HTTP_422",
        "HTTP_429",
        "HTTP_500",
        "HTTP_502",
      ],
    },
    {
      method: "POST",
      path: "/api/v1/chat",
      scope: "versioned",
      operationId: "retrieval.chat",
      tags: ["Retrieval & Q&A"],
      summary:
        "Vercel AI SDK UI Message Stream chat endpoint wrapping Claude Agent SDK Q&A (viewer+)",
      reason:
        "Streams Vercel AI SDK UI Message Stream SSE frames with x-vercel-ai-ui-message-stream header",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: ChatStreamRequestSchema },
        },
      },
      responses: {
        "200": {
          description:
            "SSE UI Message Stream (x-vercel-ai-ui-message-stream: v1)",
          headers: {
            "x-vercel-ai-ui-message-stream": {
              description: "Vercel AI SDK UI Message Stream protocol version",
              schema: z.literal("v1"),
            },
          },
          content: {
            "text/event-stream": { schema: ChatUiStreamChunkSchema },
          },
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_403",
        "HTTP_404",
        "HTTP_413",
        "HTTP_422",
        "HTTP_429",
        "HTTP_500",
        "HTTP_502",
      ],
    },
    {
      method: "POST",
      path: "/api/v1/kbs/{kbId}/sources",
      scope: "versioned",
      operationId: "kbs.ingestSource",
      tags: ["Sources & Compile"],
      summary:
        "Ingest source via multipart/form-data file upload or application/json payload",
      reason:
        "Accepts both multipart/form-data raw file uploads and application/json payloads on the same endpoint",
      parameters: [
        KB_ID_PATH_PARAMETER,
        {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description:
            "Optional idempotency key (1-128 alphanumeric, '.', '_', ':', or '-' characters) for safe POST retry deduplication",
          schema: IdempotencyHeadersSchema.shape["idempotency-key"].unwrap(),
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: IngestSourceJsonRequestSchema },
          "multipart/form-data": { schema: IngestSourceMultipartJsonSchema },
        },
      },
      responses: {
        "201": {
          description: "Source ingested",
          headers: IDEMPOTENCY_REPLAYED_HEADERS,
          content: {
            "application/json": { schema: IngestSourceResponseSchema },
          },
        },
        ...Object.fromEntries(
          (
            [
              "HTTP_400",
              "HTTP_401",
              "HTTP_403",
              "HTTP_404",
              "HTTP_409",
              "HTTP_413",
              "HTTP_422",
              "HTTP_429",
            ] as const satisfies readonly OrpcErrorCode[]
          ).map((code) => [
            String(ORPC_ERROR_STATUSES[code]),
            {
              description: withErrors(code)[code].message,
              headers: IDEMPOTENCY_REPLAYED_HEADERS,
              content: {
                "application/json": { schema: StandardErrorEnvelopeSchema },
              },
            },
          ]),
        ),
      },
      errorStatuses: ["HTTP_500", "HTTP_502", "HTTP_504"],
    },
    {
      method: "GET",
      path: "/api/v1/kbs/{kbId}/export/viz",
      scope: "versioned",
      operationId: "kbs.exportViz",
      tags: ["OKF Pages"],
      summary:
        "Export offline sanitized OKF v0.3 single-file HTML visualizer from committed HEAD (kb:read)",
      reason:
        "Returns raw sanitized HTML attachment with strict Content-Security-Policy and Content-Disposition headers",
      parameters: [KB_ID_PATH_PARAMETER],
      responses: {
        "200": {
          description:
            "Offline sanitized OKF v0.3 HTML visualizer attachment with strict CSP header",
          headers: {
            "Content-Disposition": {
              description: "Attachment filename directive",
              schema: z.string(),
            },
            "X-Content-Type-Options": {
              schema: z.literal("nosniff"),
            },
            "Content-Security-Policy": {
              description: "Strict offline visualizer CSP header",
              schema: z.string(),
            },
            "Cache-Control": {
              description: "No-store cache control header",
              schema: z.literal("private, no-store"),
            },
          },
          content: {
            "text/html": { schema: z.string() },
          },
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_403",
        "HTTP_404",
        "HTTP_409",
        "HTTP_429",
        "HTTP_500",
        "HTTP_504",
      ],
    },
    {
      method: "GET",
      path: "/api/v1/kbs/{kbId}/pages",
      scope: "versioned",
      operationId: "kbs.listPages",
      cachedContractKey: "pages",
      tags: ["OKF Pages"],
      summary: "List OKF concept pages",
      reason:
        "Serves pre-serialized JSON bytes directly from the KB tiered byte cache with ETag/304 conditional responses",
      parameters: [
        KB_ID_PATH_PARAMETER,
        ...PAGINATION_PARAMETERS,
        IF_NONE_MATCH_PARAMETER,
      ],
      responses: {
        "200": {
          description: "Paginated OKF page summaries",
          headers: CACHED_JSON_RESPONSE_HEADERS,
          content: {
            "application/json": { schema: KbPageListResponseSchema },
          },
        },
        "304": {
          description: "Not Modified",
          headers: CACHED_JSON_RESPONSE_HEADERS,
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_403",
        "HTTP_404",
        "HTTP_429",
        "HTTP_500",
        "HTTP_504",
      ],
    },
    {
      method: "GET",
      path: "/api/v1/kbs/{kbId}/graph",
      scope: "versioned",
      operationId: "kbs.getGraph",
      cachedContractKey: "graph",
      tags: ["OKF Pages"],
      summary: "Knowledge graph nodes and typed epistemic edges",
      reason:
        "Serves pre-serialized JSON bytes directly from the KB tiered byte cache with ETag/304 conditional responses",
      parameters: [
        KB_ID_PATH_PARAMETER,
        { name: "view", in: "query", schema: z.literal("links") },
        IF_NONE_MATCH_PARAMETER,
      ],
      responses: {
        "200": {
          description: "OKF WikiGraph or compact link graph view",
          headers: CACHED_JSON_RESPONSE_HEADERS,
          content: {
            "application/json": { schema: KbGraphResponseSchema },
          },
        },
        "304": {
          description: "Not Modified",
          headers: CACHED_JSON_RESPONSE_HEADERS,
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_403",
        "HTTP_404",
        "HTTP_429",
        "HTTP_500",
        "HTTP_504",
      ],
    },
    {
      method: "GET",
      path: "/api/v1/kbs/{kbId}/lint",
      scope: "versioned",
      operationId: "kbs.lint",
      cachedContractKey: "lint",
      tags: ["OKF Pages"],
      summary:
        "Run strict OKF v0.3 bundle linter returning warnings across all 10 OKF v0.3 lint codes and wantedPages",
      reason:
        "Serves pre-serialized JSON bytes directly from the KB tiered byte cache with ETag/304 conditional responses",
      parameters: [KB_ID_PATH_PARAMETER, IF_NONE_MATCH_PARAMETER],
      responses: {
        "200": {
          description: "OKF bundle lint report",
          headers: CACHED_JSON_RESPONSE_HEADERS,
          content: {
            "application/json": { schema: OkfBundleLintReportSchema },
          },
        },
        "304": {
          description: "Not Modified",
          headers: CACHED_JSON_RESPONSE_HEADERS,
        },
      },
      errorStatuses: [
        "HTTP_400",
        "HTTP_401",
        "HTTP_403",
        "HTTP_404",
        "HTTP_429",
        "HTTP_500",
        "HTTP_504",
      ],
    },
  ];

export const NATIVE_UNVERSIONED_OPERATIONS: readonly NativeUnversionedOperationSpec[] =
  [
    {
      method: "GET",
      path: "/health",
      scope: "non-versioned",
      operationId: "health.basic",
      tags: ["Health"],
      summary: "Basic service health",
      public: true,
      reason: "Unversioned service health endpoint mounted at server root",
      responses: {
        "200": {
          description: "Healthy",
          content: {
            "application/json": { schema: HealthBasicResponseSchema },
          },
        },
      },
    },
    {
      method: "GET",
      path: "/api/health",
      scope: "non-versioned",
      operationId: "health.apiBasic",
      tags: ["Health"],
      summary: "Basic service health alias under /api/health",
      public: true,
      reason: "Unversioned compatibility health endpoint mounted under /api",
      responses: {
        "200": {
          description: "Healthy",
          content: {
            "application/json": { schema: HealthBasicResponseSchema },
          },
        },
      },
    },
    {
      method: "GET",
      path: "/health/live",
      scope: "non-versioned",
      operationId: "health.live",
      tags: ["Health"],
      summary: "Liveness probe",
      public: true,
      reason: "Unversioned process liveness probe",
      responses: {
        "200": {
          description: "Process is alive",
          content: {
            "application/json": {
              schema: namedSchema(
                "HealthLiveResponse",
                HealthLiveResponseSchema,
              ),
            },
          },
        },
      },
    },
    {
      method: "GET",
      path: "/health/ready",
      scope: "non-versioned",
      operationId: "health.ready",
      tags: ["Health"],
      summary: "Readiness probe (DB, Redis, Docreader, ObjectStore)",
      public: true,
      reason:
        "Unversioned readiness probe returning 200 when ready and 503 when database is unavailable",
      responses: {
        "200": {
          description: "Database ready",
          content: {
            "application/json": { schema: HealthReadyResponseSchema },
          },
        },
        "503": {
          description: "Database unavailable",
          content: {
            "application/json": { schema: HealthReadyResponseSchema },
          },
        },
      },
    },
    {
      method: "GET",
      path: "/metrics",
      scope: "non-versioned",
      operationId: "health.metrics",
      tags: ["Health"],
      summary:
        "Prometheus text exposition metrics (optional Bearer or X-Metrics-Token auth when METRICS_TOKEN is set)",
      requiresMetrics: true,
      security: [{}, { metricsBearerAuth: [] }, { metricsHeaderAuth: [] }],
      reason:
        "Conditionally mounted Prometheus text exposition endpoint with optional static token authentication",
      parameters: [
        {
          name: "Authorization",
          in: "header",
          description: "Optional Bearer token when METRICS_TOKEN is configured",
          schema: z.string(),
        },
        {
          name: "X-Metrics-Token",
          in: "header",
          description:
            "Optional metrics token header when METRICS_TOKEN is configured",
          schema: z.string(),
        },
      ],
      responses: {
        "200": {
          description: "Prometheus text exposition metrics",
          headers: {
            "Cache-Control": { schema: z.literal("no-store") },
          },
          content: {
            "text/plain": { schema: z.string() },
          },
        },
        "401": {
          description: "Invalid or missing metrics token",
          content: {
            "application/json": { schema: StandardErrorEnvelopeSchema },
          },
        },
      },
      errorStatuses: ["HTTP_401"],
    },
    {
      method: "GET",
      path: "/openapi.json",
      scope: "non-versioned",
      operationId: "health.openapi",
      tags: ["Health"],
      summary: "OpenAPI 3.1 JSON specification",
      public: true,
      reason: "Serves the generated OpenAPI 3.1 JSON specification document",
      responses: {
        "200": {
          description: "OpenAPI 3.1 JSON document",
          content: {
            "application/json": { schema: OpenApiDocumentSchema },
          },
        },
      },
    },
    {
      method: "GET",
      path: "/docs",
      scope: "non-versioned",
      operationId: "health.docs",
      tags: ["Health"],
      summary: "Interactive API Explorer",
      public: true,
      reason: "Serves HTML documentation explorer UI",
      responses: {
        "200": {
          description: "HTML API explorer",
          content: {
            "text/html": { schema: z.string() },
          },
        },
      },
    },
    {
      method: "GET",
      path: "/mcp",
      scope: "non-versioned",
      operationId: "mcp.stream",
      tags: ["MCP"],
      summary:
        "Remote Streamable HTTP MCP standalone SSE stream endpoint (server-to-client notifications)",
      reason:
        "MCP Streamable HTTP transport standalone SSE channel handled by WebStandardStreamableHTTPServerTransport",
      parameters: [
        ...MCP_COMMON_PARAMETERS,
        {
          name: "Last-Event-ID",
          in: "header",
          description: "Optional SSE resume event ID",
          schema: z.string(),
        },
        {
          name: "Accept",
          in: "header",
          required: true,
          description: "Must include text/event-stream",
          schema: z.string(),
        },
      ],
      responses: {
        "200": {
          description: "MCP standalone SSE message stream",
          content: {
            "text/event-stream": { schema: McpJsonRpcMessageSchema },
          },
        },
        "400": {
          description:
            "Invalid MCP profile/workspace scope, malformed request, or unsupported MCP-Protocol-Version",
          content: {
            "application/json": { schema: McpBadRequestResponseSchema },
          },
        },
        "404": {
          description: "Scoped knowledge base not found",
          content: {
            "application/json": { schema: StandardErrorEnvelopeSchema },
          },
        },
        "406": {
          description:
            "Not Acceptable: Accept header must include text/event-stream",
          content: {
            "application/json": { schema: McpJsonRpcErrorResponseSchema },
          },
        },
      },
      errorStatuses: ["HTTP_401", "HTTP_403", "HTTP_429", "HTTP_500"],
    },
    {
      method: "POST",
      path: "/mcp",
      scope: "non-versioned",
      operationId: "mcp.rpc",
      tags: ["MCP"],
      summary:
        "Remote Streamable HTTP MCP JSON-RPC endpoint with optional workspaceId, kbId and profile=agent|read|full",
      reason:
        "MCP Streamable HTTP transport JSON-RPC endpoint supporting JSON, SSE streaming, and 202 bodyless notifications",
      parameters: [
        ...MCP_COMMON_PARAMETERS,
        {
          name: "Accept",
          in: "header",
          required: true,
          description:
            "Must include both application/json and text/event-stream (e.g. application/json, text/event-stream)",
          schema: z.string(),
        },
      ],
      requestBody: {
        required: true,
        description:
          "JSON-RPC 2.0 request, notification, response, or batch payload",
        content: {
          "application/json": { schema: McpJsonRpcRequestSchema },
        },
      },
      responses: {
        "200": {
          description: "MCP JSON-RPC response or SSE message stream",
          content: {
            "application/json": { schema: McpJsonRpcResponseSchema },
            "text/event-stream": { schema: McpJsonRpcResponseSchema },
          },
        },
        "202": {
          description:
            "Accepted JSON-RPC notification or response with empty body",
        },
        "400": {
          description:
            "Invalid MCP profile/workspace scope, malformed JSON, invalid JSON-RPC message, or unsupported MCP-Protocol-Version",
          content: {
            "application/json": { schema: McpBadRequestResponseSchema },
          },
        },
        "404": {
          description: "Scoped knowledge base not found",
          content: {
            "application/json": { schema: StandardErrorEnvelopeSchema },
          },
        },
        "406": {
          description:
            "Not Acceptable: Accept header must include both application/json and text/event-stream",
          content: {
            "application/json": { schema: McpJsonRpcErrorResponseSchema },
          },
        },
        "413": {
          description:
            "Payload Too Large: Request body exceeds server or MCP transport size limit",
          content: {
            "application/json": { schema: McpPayloadTooLargeResponseSchema },
          },
        },
        "415": {
          description:
            "Unsupported Media Type: Content-Type must be application/json",
          content: {
            "application/json": { schema: McpJsonRpcErrorResponseSchema },
          },
        },
      },
      errorStatuses: ["HTTP_401", "HTTP_403", "HTTP_429", "HTTP_500"],
    },
    {
      method: "DELETE",
      path: "/mcp",
      scope: "non-versioned",
      operationId: "mcp.terminateSession",
      tags: ["MCP"],
      summary: "Terminate a Streamable HTTP MCP session",
      reason:
        "MCP Streamable HTTP transport session termination handled by WebStandardStreamableHTTPServerTransport",
      parameters: MCP_COMMON_PARAMETERS,
      responses: {
        "200": {
          description: "MCP session terminated (empty body)",
        },
        "400": {
          description:
            "Invalid MCP profile/workspace scope or unsupported MCP-Protocol-Version",
          content: {
            "application/json": { schema: McpBadRequestResponseSchema },
          },
        },
        "404": {
          description: "Scoped knowledge base not found",
          content: {
            "application/json": { schema: StandardErrorEnvelopeSchema },
          },
        },
        "413": {
          description:
            "Payload Too Large: Request body exceeds server or MCP transport size limit",
          content: {
            "application/json": { schema: McpPayloadTooLargeResponseSchema },
          },
        },
      },
      errorStatuses: ["HTTP_401", "HTTP_403", "HTTP_429", "HTTP_500"],
    },
  ];
