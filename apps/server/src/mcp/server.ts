import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  type CallToolResult,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import {
  BatchReadItemInputSchema,
  BatchReadRequestSchema,
  CheckDiffRequestSchema,
  ContextPackRequestSchema,
  CreateProposalInputSchema,
  MCP_TOOL_SCHEMAS,
} from "@okf-kb/shared";
import type { Context } from "hono";
import { z } from "zod";
import type { AppVariables } from "../services/auth.js";
import { badRequest, errorMessage, HttpError } from "../services/errors.js";
import type { AuthActor, KbService } from "../services/kb-service.js";

function okToolResult(payload: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function errorToolResult(error: unknown): CallToolResult {
  const body =
    error instanceof HttpError
      ? { error: error.code, status: error.status, message: error.message }
      : { error: "tool_error", message: errorMessage(error) };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
  };
}

async function runTool(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return okToolResult(await work());
  } catch (error) {
    return errorToolResult(error);
  }
}

async function runResource<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof McpError) {
      throw error;
    }
    if (error instanceof HttpError) {
      const code =
        error.status === 404
          ? -32002
          : error.status >= 400 && error.status < 500
            ? ErrorCode.InvalidParams
            : ErrorCode.InternalError;
      throw new McpError(code, error.message, {
        code: error.code,
        status: error.status,
      });
    }
    throw new McpError(ErrorCode.InternalError, errorMessage(error));
  }
}

function decodeTemplateVar(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value.join("/") : (value ?? "");
  return raw
    .split("/")
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
}

function encodePathSegments(rawPath: string): string {
  return rawPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function parseCsvList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

const REQUIRED_KB_ID = { kbId: z.string().min(1) };
const OPTIONAL_KB_ID = { kbId: z.string().min(1).optional() };

const PROPOSE_PAGE_SCHEMA = CreateProposalInputSchema.extend({
  ...REQUIRED_KB_ID,
  blockOnDlp: z.boolean().optional(),
});
const LIST_PROPOSALS_SCHEMA = z.object({
  kbId: z.string().min(1),
  status: z
    .enum(["open", "approved", "rejected", "superseded", "all"])
    .optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});
const CHECK_DIFF_SCHEMA = CheckDiffRequestSchema.extend(REQUIRED_KB_ID);
const CHECK_DUPLICATE_SCHEMA = z.object({
  kbId: z.string().min(1),
  path: z.string().min(1).max(1000).optional(),
  title: z.string().trim().min(1).max(500),
  markdown: z.string(),
  threshold: z.number().min(0).max(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
const FACT_SWEEP_SCHEMA = z.object({
  kbId: z.string().min(1),
  targetPath: z.string().min(1).max(1000),
  staleClaim: z.string().min(1).max(2000),
  newFact: z.string().min(1).max(2000),
  applyAsProposals: z.boolean().optional(),
  summary: z.string().max(400).optional(),
});
const LIST_FAQS_SCHEMA = z.object({
  kbId: z.string().min(1),
  enabledOnly: z.boolean().optional(),
  q: z.string().max(500).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
});

const SCOPED_TOOL_SCHEMAS = {
  kb_read: MCP_TOOL_SCHEMAS.kb_read.extend(OPTIONAL_KB_ID),
  kb_read_batch: BatchReadRequestSchema.extend({
    items: z
      .array(BatchReadItemInputSchema.extend(OPTIONAL_KB_ID))
      .min(1)
      .max(30),
  }),
  kb_ingest_source: MCP_TOOL_SCHEMAS.kb_ingest_source.extend(OPTIONAL_KB_ID),
  kb_compile_status: MCP_TOOL_SCHEMAS.kb_compile_status.extend(OPTIONAL_KB_ID),
  kb_begin: MCP_TOOL_SCHEMAS.kb_begin.extend(OPTIONAL_KB_ID),
  kb_inspect_page_claims:
    MCP_TOOL_SCHEMAS.kb_inspect_page_claims.extend(OPTIONAL_KB_ID),
  kb_propose_page: PROPOSE_PAGE_SCHEMA.extend(OPTIONAL_KB_ID),
  kb_list_proposals: LIST_PROPOSALS_SCHEMA.extend(OPTIONAL_KB_ID),
  kb_check_diff: CHECK_DIFF_SCHEMA.extend(OPTIONAL_KB_ID),
  kb_check_duplicate: CHECK_DUPLICATE_SCHEMA.extend(OPTIONAL_KB_ID),
  kb_fact_sweep: FACT_SWEEP_SCHEMA.extend(OPTIONAL_KB_ID),
  kb_list_faqs: LIST_FAQS_SCHEMA.extend(OPTIONAL_KB_ID),
} as const;

export const MCP_PROFILES = ["agent", "read", "full"] as const;
export type McpProfile = (typeof MCP_PROFILES)[number];

const MCP_PROFILE_TOOLS: Record<McpProfile, ReadonlySet<string> | null> = {
  agent: new Set([
    "kb_context",
    "kb_search",
    "kb_read_batch",
    "kb_check_diff",
    "kb_check_duplicate",
    "kb_propose_page",
  ]),
  read: new Set(["kb_context", "kb_search", "kb_read", "kb_read_batch"]),
  full: null,
};

function parseMcpProfile(raw?: string | null): McpProfile {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return "full";
  if (
    normalized === "agent" ||
    normalized === "read" ||
    normalized === "full"
  ) {
    return normalized;
  }
  throw badRequest(
    `Invalid MCP profile "${raw}". Allowed profiles: ${MCP_PROFILES.join(", ")}.`,
  );
}

export function createScopedMcpServer(
  kbService: KbService,
  auth: AuthActor,
  defaultKbId?: string,
  profile: McpProfile = "full",
): McpServer {
  const server = new McpServer({
    name: "okf-kb-platform",
    version: "0.1.0",
  });

  const allowedTools = MCP_PROFILE_TOOLS[profile];
  const includeTool = (name: string): boolean =>
    allowedTools === null || allowedTools.has(name);

  const resolveKbId = (explicitKbId?: string): string => {
    const resolved = explicitKbId?.trim() || defaultKbId;
    if (!resolved) {
      throw badRequest("kbId is required.");
    }
    return resolved;
  };

  if (includeTool("kb_list_workspaces")) {
    server.registerTool(
      "kb_list_workspaces",
      {
        description: "List workspaces accessible to the authenticated API key.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_list_workspaces,
      },
      async () =>
        runTool(async () => ({
          workspaces: await kbService.listWorkspaces(auth),
        })),
    );
  }

  if (includeTool("kb_list_kbs")) {
    server.registerTool(
      "kb_list_kbs",
      {
        description:
          "List OKF knowledge bases in a workspace or across accessible workspaces.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_list_kbs,
      },
      async (args) =>
        runTool(async () => {
          const all = await kbService.listKnowledgeBases(
            auth,
            args.workspaceId,
          );
          return {
            kbs: defaultKbId ? all.filter((kb) => kb.id === defaultKbId) : all,
          };
        }),
    );
  }

  if (includeTool("kb_search")) {
    server.registerTool(
      "kb_search",
      {
        description:
          "BM25 + CJK trigram (or hybrid vector + RRF) search over indexed OKF v0.3 H2 sections with source-path boosting, returning compact refs and excerpts.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_search,
      },
      async (args) =>
        runTool(() =>
          kbService.search(auth, {
            kbId: args.kbId ?? defaultKbId,
            workspaceId: args.workspaceId,
            query: args.query,
            paths: args.paths,
            limit: args.limit,
            mode: args.mode,
          }),
        ),
    );
  }

  if (includeTool("kb_read")) {
    const readDesc =
      "Read exact H2 sections from an OKF wiki page, optionally including OKF sources and claim provenance.";
    const handleRead = (args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_read>) =>
      runTool(() =>
        kbService.readSections(auth, {
          ...args,
          kbId: resolveKbId(args.kbId),
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_read",
        { description: readDesc, inputSchema: SCOPED_TOOL_SCHEMAS.kb_read },
        handleRead,
      );
    } else {
      server.registerTool(
        "kb_read",
        { description: readDesc, inputSchema: MCP_TOOL_SCHEMAS.kb_read },
        handleRead,
      );
    }
  }

  if (includeTool("kb_read_batch")) {
    const readBatchDesc =
      "Read multiple OKF pages or H2 sections in a single token-budgeted call with deduplication and optional provenance.";
    const handleReadBatch = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_read_batch>,
    ) =>
      runTool(() =>
        kbService.readBatch(auth, {
          ...args,
          items: args.items.map((item) => ({
            ...item,
            kbId: resolveKbId(item.kbId),
          })),
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_read_batch",
        {
          description: readBatchDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_read_batch,
        },
        handleReadBatch,
      );
    } else {
      server.registerTool(
        "kb_read_batch",
        {
          description: readBatchDesc,
          inputSchema: BatchReadRequestSchema,
        },
        handleReadBatch,
      );
    }
  }

  if (includeTool("kb_context")) {
    server.registerTool(
      "kb_context",
      {
        description:
          "Assemble a token-budgeted coding-agent context pack (packedMarkdown + matched pages, 1-hop graph neighbors, citations, and drift warnings) from a query, active files, and/or unified git diff.",
        inputSchema: ContextPackRequestSchema,
      },
      async (args) =>
        runTool(() =>
          kbService.packContext(auth, {
            kbId: args.kbId ?? (args.kbIds?.length ? undefined : defaultKbId),
            kbIds: args.kbIds,
            workspaceId: args.workspaceId,
            query: args.query,
            activeFiles: args.activeFiles,
            gitDiff: args.gitDiff,
            maxTokens: args.maxTokens,
            includeGraphNeighbors: args.includeGraphNeighbors,
            includeProvenance: args.includeProvenance,
          }),
        ),
    );
  }

  if (includeTool("kb_ask")) {
    server.registerTool(
      "kb_ask",
      {
        description:
          "Ask a grounded question answered by the Claude Agent SDK Q&A runtime with citations.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_ask,
      },
      async (args) =>
        runTool(() =>
          kbService.runAsk(auth, {
            kbId: args.kbId ?? defaultKbId,
            workspaceId: args.workspaceId,
            question: args.question,
            maxTurns: args.maxTurns,
            mode: args.mode,
          }),
        ),
    );
  }

  if (includeTool("kb_ingest_source")) {
    const ingestDesc =
      "Ingest a document, URL, Git repository, Feishu doc, or Notion page into a knowledge base.";
    const handleIngest = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_ingest_source>,
    ) =>
      runTool(async () => ({
        source: await kbService.ingestSource(auth, resolveKbId(args.kbId), {
          type: args.type,
          name: args.name,
          uri: args.uri,
          content: args.content,
          contentBase64: args.contentBase64,
          mimeType: args.mimeType,
          config: args.config,
        }),
      }));
    if (defaultKbId) {
      server.registerTool(
        "kb_ingest_source",
        {
          description: ingestDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_ingest_source,
        },
        handleIngest,
      );
    } else {
      server.registerTool(
        "kb_ingest_source",
        {
          description: ingestDesc,
          inputSchema: MCP_TOOL_SCHEMAS.kb_ingest_source,
        },
        handleIngest,
      );
    }
  }

  if (includeTool("kb_compile_status")) {
    const compileStatusDesc =
      "Check status of a specific compile job or recent compile jobs for a knowledge base.";
    const handleCompileStatus = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_compile_status>,
    ) =>
      runTool(async () => {
        if (args.jobId) {
          const job = await kbService.getCompileJob(auth, args.jobId);
          return { job };
        }
        const jobs = await kbService.listCompileJobs(
          auth,
          resolveKbId(args.kbId),
        );
        return { latest: jobs[0] ?? null, jobs };
      });
    if (defaultKbId) {
      server.registerTool(
        "kb_compile_status",
        {
          description: compileStatusDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_compile_status,
        },
        handleCompileStatus,
      );
    } else {
      server.registerTool(
        "kb_compile_status",
        {
          description: compileStatusDesc,
          inputSchema: MCP_TOOL_SCHEMAS.kb_compile_status,
        },
        handleCompileStatus,
      );
    }
  }

  if (includeTool("kb_begin")) {
    const beginDesc =
      "Begin a collaborative OKF wiki authoring session, snapshotting provenance and preflight claim issues.";
    const handleBegin = (args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_begin>) =>
      runTool(() =>
        kbService.mcpBeginRun(auth, {
          ...args,
          kbId: resolveKbId(args.kbId),
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_begin",
        { description: beginDesc, inputSchema: SCOPED_TOOL_SCHEMAS.kb_begin },
        handleBegin,
      );
    } else {
      server.registerTool(
        "kb_begin",
        { description: beginDesc, inputSchema: MCP_TOOL_SCHEMAS.kb_begin },
        handleBegin,
      );
    }
  }

  if (includeTool("kb_submit_plan")) {
    server.registerTool(
      "kb_submit_plan",
      {
        description:
          "Submit the planned OKF page graph and optional page removals for an active collaborative run.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_submit_plan,
      },
      async (args) => runTool(() => kbService.mcpSubmitPlan(auth, args)),
    );
  }

  if (includeTool("kb_next_page")) {
    server.registerTool(
      "kb_next_page",
      {
        description:
          "Fetch the next pending planned page in an active collaborative run along with existing content and claims.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_next_page,
      },
      async (args) =>
        runTool(() => kbService.mcpNextPage(auth, args.sessionId)),
    );
  }

  if (includeTool("kb_inspect_page_claims")) {
    const inspectClaimsDesc =
      "Inspect grounded claims and evidence drift status for a specific OKF page.";
    const handleInspectClaims = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_inspect_page_claims>,
    ) =>
      runTool(() =>
        kbService.mcpInspectPageClaims(auth, {
          ...args,
          kbId: resolveKbId(args.kbId),
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_inspect_page_claims",
        {
          description: inspectClaimsDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_inspect_page_claims,
        },
        handleInspectClaims,
      );
    } else {
      server.registerTool(
        "kb_inspect_page_claims",
        {
          description: inspectClaimsDesc,
          inputSchema: MCP_TOOL_SCHEMAS.kb_inspect_page_claims,
        },
        handleInspectClaims,
      );
    }
  }

  if (includeTool("kb_submit_page")) {
    server.registerTool(
      "kb_submit_page",
      {
        description:
          "Submit an authored OKF v0.3 page and claim reconciliation operations within an active collaborative run.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_submit_page,
      },
      async (args) => runTool(() => kbService.mcpSubmitPage(auth, args)),
    );
  }

  if (includeTool("kb_finish")) {
    server.registerTool(
      "kb_finish",
      {
        description:
          "Finalize an active collaborative run: synchronize claim sources, verification, generated provenance, directory indexes, Git commit, and H2 search index.",
        inputSchema: MCP_TOOL_SCHEMAS.kb_finish,
      },
      async (args) => runTool(() => kbService.mcpFinishRun(auth, args)),
    );
  }

  if (includeTool("kb_propose_page")) {
    const proposePageDesc =
      "Submit a draft OKF page revision proposal with unified diff, lint report, and optional claim operations for human review and approval.";
    const handleProposePage = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_propose_page>,
    ) =>
      runTool(() =>
        kbService.createProposal(auth, resolveKbId(args.kbId), {
          path: args.path,
          markdown: args.markdown,
          summary: args.summary,
          baseVersionHash: args.baseVersionHash,
          claimOps: args.claimOps,
          blockOnDlp: args.blockOnDlp,
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_propose_page",
        {
          description: proposePageDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_propose_page,
        },
        handleProposePage,
      );
    } else {
      server.registerTool(
        "kb_propose_page",
        {
          description: proposePageDesc,
          inputSchema: PROPOSE_PAGE_SCHEMA,
        },
        handleProposePage,
      );
    }
  }

  if (includeTool("kb_list_proposals")) {
    const listProposalsDesc =
      "List page revision proposals for a knowledge base filtered by status (open, approved, rejected, superseded, all).";
    const handleListProposals = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_list_proposals>,
    ) =>
      runTool(() => {
        const page = args.page ?? 1;
        const pageSize = args.pageSize ?? 20;
        return kbService.listProposals(auth, resolveKbId(args.kbId), {
          page,
          pageSize,
          offset: (page - 1) * pageSize,
          sortOrder: "desc",
          ...(args.status ? { status: args.status } : {}),
        });
      });
    if (defaultKbId) {
      server.registerTool(
        "kb_list_proposals",
        {
          description: listProposalsDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_list_proposals,
        },
        handleListProposals,
      );
    } else {
      server.registerTool(
        "kb_list_proposals",
        {
          description: listProposalsDesc,
          inputSchema: LIST_PROPOSALS_SCHEMA,
        },
        handleListProposals,
      );
    }
  }

  if (includeTool("kb_check_diff")) {
    const checkDiffDesc =
      "Check a unified git diff or list of changed files against KB grounded claims and page sources to detect documentation drift and optionally generate a repair prompt.";
    const handleCheckDiff = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_check_diff>,
    ) =>
      runTool(() =>
        kbService.checkDiffDrift(auth, resolveKbId(args.kbId), {
          gitDiff: args.gitDiff,
          changedFiles: args.changedFiles,
          includePrompt: args.includePrompt,
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_check_diff",
        {
          description: checkDiffDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_check_diff,
        },
        handleCheckDiff,
      );
    } else {
      server.registerTool(
        "kb_check_diff",
        {
          description: checkDiffDesc,
          inputSchema: CHECK_DIFF_SCHEMA,
        },
        handleCheckDiff,
      );
    }
  }

  if (includeTool("kb_check_duplicate")) {
    const checkDuplicateDesc =
      "Check a candidate OKF page title and Markdown draft against existing KB pages to detect near-duplicates before writing.";
    const handleCheckDuplicate = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_check_duplicate>,
    ) =>
      runTool(() =>
        kbService.checkDuplicatePages(auth, resolveKbId(args.kbId), {
          path: args.path,
          title: args.title,
          markdown: args.markdown,
          threshold: args.threshold,
          limit: args.limit,
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_check_duplicate",
        {
          description: checkDuplicateDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_check_duplicate,
        },
        handleCheckDuplicate,
      );
    } else {
      server.registerTool(
        "kb_check_duplicate",
        {
          description: checkDuplicateDesc,
          inputSchema: CHECK_DUPLICATE_SCHEMA,
        },
        handleCheckDuplicate,
      );
    }
  }

  if (includeTool("kb_fact_sweep")) {
    const factSweepDesc =
      "Plan or apply a tri-state fact sweep updating an authoritative page and restatement pages while strictly preserving historical records (dry-run by default; set applyAsProposals: true to create proposals).";
    const handleFactSweep = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_fact_sweep>,
    ) =>
      runTool(() =>
        kbService.runFactSweep(auth, resolveKbId(args.kbId), {
          targetPath: args.targetPath,
          staleClaim: args.staleClaim,
          newFact: args.newFact,
          applyAsProposals: args.applyAsProposals,
          summary: args.summary,
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_fact_sweep",
        {
          description: factSweepDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_fact_sweep,
        },
        handleFactSweep,
      );
    } else {
      server.registerTool(
        "kb_fact_sweep",
        {
          description: factSweepDesc,
          inputSchema: FACT_SWEEP_SCHEMA,
        },
        handleFactSweep,
      );
    }
  }

  if (includeTool("kb_list_faqs")) {
    const listFaqsDesc =
      "List curated FAQ standard Q&A entries for a knowledge base with optional search filter and pagination.";
    const handleListFaqs = (
      args: z.infer<typeof SCOPED_TOOL_SCHEMAS.kb_list_faqs>,
    ) =>
      runTool(() =>
        kbService.listFaqs(auth, resolveKbId(args.kbId), {
          enabledOnly: args.enabledOnly,
          q: args.q,
          page: args.page,
          pageSize: args.pageSize,
        }),
      );
    if (defaultKbId) {
      server.registerTool(
        "kb_list_faqs",
        {
          description: listFaqsDesc,
          inputSchema: SCOPED_TOOL_SCHEMAS.kb_list_faqs,
        },
        handleListFaqs,
      );
    } else {
      server.registerTool(
        "kb_list_faqs",
        {
          description: listFaqsDesc,
          inputSchema: LIST_FAQS_SCHEMA,
        },
        handleListFaqs,
      );
    }
  }

  const listAccessibleKbs = async () => {
    const all = await kbService.listKnowledgeBases(auth);
    return defaultKbId ? all.filter((kb) => kb.id === defaultKbId) : all;
  };

  server.registerResource(
    "kb_index",
    new ResourceTemplate("okf://kbs/{kbId}/index", {
      list: async () =>
        runResource(async () => {
          const kbs = await listAccessibleKbs();
          return {
            resources: kbs.map((kb) => ({
              uri: `okf://kbs/${encodeURIComponent(kb.id)}/index`,
              name: `${kb.name} Index`,
              description:
                kb.description ??
                `OKF table of contents for knowledge base ${kb.name}.`,
              mimeType: "text/markdown",
            })),
          };
        }),
    }),
    {
      title: "Knowledge Base Index",
      description:
        "Read the KB index.md or synthesized Markdown table of contents.",
      mimeType: "text/markdown",
    },
    async (uri, variables) =>
      runResource(async () => {
        const kbId = decodeTemplateVar(variables.kbId).trim();
        if (!kbId) {
          throw badRequest("kbId is required.");
        }
        const { kb } = await kbService.requireKbPermission(
          auth,
          kbId,
          "kb:read",
        );
        let text: string;
        try {
          const { page } = await kbService.getPageContent(
            auth,
            kbId,
            "index.md",
          );
          text = page.markdown;
        } catch (error) {
          if (!(error instanceof HttpError) || error.status !== 404) {
            throw error;
          }
          const pages = await kbService.listPages(auth, kbId);
          const lines = [`# ${kb.name}`, ""];
          if (kb.description) {
            lines.push(kb.description, "");
          }
          lines.push(`## Pages (${pages.length})`, "");
          if (pages.length === 0) {
            lines.push("_No pages yet._");
          } else {
            const encodedKbId = encodeURIComponent(kb.id);
            for (const page of pages) {
              const pageUri = `okf://kbs/${encodedKbId}/pages/${encodePathSegments(page.path)}`;
              const desc = page.description ? ` — ${page.description}` : "";
              lines.push(
                `- [${page.title}](${pageUri}) (\`${page.path}\`)${desc}`,
              );
            }
          }
          text = lines.join("\n");
        }
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: "text/markdown",
              text,
            },
          ],
        };
      }),
  );

  server.registerResource(
    "kb_page",
    new ResourceTemplate("okf://kbs/{kbId}/pages/{+path}", {
      list: undefined,
    }),
    {
      title: "OKF Wiki Page",
      description: "Read the full OKF v0.3 Markdown content of a KB page.",
      mimeType: "text/markdown",
    },
    async (uri, variables) =>
      runResource(async () => {
        const kbId = decodeTemplateVar(variables.kbId).trim();
        const pagePath = decodeTemplateVar(variables.path).trim();
        if (!kbId || !pagePath) {
          throw badRequest("kbId and path are required.");
        }
        const { page } = await kbService.getPageContent(auth, kbId, pagePath);
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: "text/markdown",
              text: page.markdown,
            },
          ],
        };
      }),
  );

  server.registerResource(
    "kb_graph",
    new ResourceTemplate("okf://kbs/{kbId}/graph", {
      list: async () =>
        runResource(async () => {
          const kbs = await listAccessibleKbs();
          return {
            resources: kbs.map((kb) => ({
              uri: `okf://kbs/${encodeURIComponent(kb.id)}/graph`,
              name: `${kb.name} Graph`,
              description: `OKF page link graph (nodes and edges) for knowledge base ${kb.name}.`,
              mimeType: "application/json",
            })),
          };
        }),
    }),
    {
      title: "Knowledge Base Link Graph",
      description:
        "Read the OKF WikiGraph (nodes with links/backlinks and edges) for a KB.",
      mimeType: "application/json",
    },
    async (uri, variables) =>
      runResource(async () => {
        const kbId = decodeTemplateVar(variables.kbId).trim();
        if (!kbId) {
          throw badRequest("kbId is required.");
        }
        const graph = await kbService.getGraph(auth, kbId);
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: "application/json",
              text: JSON.stringify(graph, null, 2),
            },
          ],
        };
      }),
  );

  server.registerResource(
    "kb_page_claims",
    new ResourceTemplate("okf://kbs/{kbId}/claims/{+path}", {
      list: undefined,
    }),
    {
      title: "Page Grounded Claims & Drift",
      description:
        "Read grounded claims, stale/unresolved drift issues, and preflight summary for an OKF page.",
      mimeType: "application/json",
    },
    async (uri, variables) =>
      runResource(async () => {
        const kbId = decodeTemplateVar(variables.kbId).trim();
        const pagePath = decodeTemplateVar(variables.path).trim();
        if (!kbId || !pagePath) {
          throw badRequest("kbId and path are required.");
        }
        const result = await kbService.mcpInspectPageClaims(auth, {
          kbId,
          page: pagePath,
        });
        const staleCount = result.issues.filter(
          (issue) => issue.kind === "stale",
        ).length;
        const unresolvedCount = result.issues.filter(
          (issue) => issue.kind === "unresolved",
        ).length;
        const payload = {
          ...result,
          summary: {
            totalClaims: result.claims.length,
            staleCount,
            unresolvedCount,
            hasDrift: result.issues.length > 0,
          },
        };
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: "application/json",
              text: JSON.stringify(payload, null, 2),
            },
          ],
        };
      }),
  );

  server.registerPrompt(
    "kb-orient-task",
    {
      title: "Orient on Coding Task",
      description:
        "Orient on architecture, invariants, and affected modules before editing code.",
      argsSchema: {
        task: z.string().min(1).describe("Coding task or goal to orient on."),
        activeFiles: z
          .string()
          .optional()
          .describe("Comma-separated active file paths in the repository."),
        kbId: z.string().optional().describe("Target Knowledge Base ID."),
      },
    },
    async (args) => {
      const targetKbId = args.kbId?.trim() || defaultKbId;
      const files = parseCsvList(args.activeFiles);
      const contextArgs: Record<string, unknown> = {
        query: args.task,
        includeGraphNeighbors: true,
        includeProvenance: true,
      };
      if (targetKbId) contextArgs.kbId = targetKbId;
      if (files.length > 0) contextArgs.activeFiles = files;

      const text = [
        `Orient on this coding task using the OKF Knowledge Base before making any code edits.`,
        "",
        `Task: ${args.task}`,
        ...(files.length > 0 ? [`Active files: ${files.join(", ")}`] : []),
        ...(targetKbId ? [`Target KB: ${targetKbId}`] : []),
        "",
        "Steps:",
        `1. Call \`kb_context\` with: \`${JSON.stringify(contextArgs)}\`.`,
        "2. Review the packed architecture summary, matched sections, 1-hop graph neighbors, and any stale/unresolved claim warnings.",
        "3. If deeper detail is needed on specific pages or sections, call `kb_read_batch` or read `okf://kbs/{kbId}/pages/{+path}`.",
        "4. Summarize the relevant modules, contracts, invariants, risks, and affected files before proposing or applying edits.",
      ].join("\n");

      return {
        description:
          "Orient on architecture, invariants, and affected modules via kb_context.",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );

  server.registerPrompt(
    "kb-review-diff",
    {
      title: "Review Diff Against Knowledge Base",
      description:
        "Review a git diff for architectural drift, contract violations, and stale documentation.",
      argsSchema: {
        diff: z.string().min(1).describe("Unified git diff to review."),
        kbId: z.string().optional().describe("Target Knowledge Base ID."),
      },
    },
    async (args) => {
      const targetKbId = args.kbId?.trim() || defaultKbId;
      const kbHint = targetKbId
        ? `, "kbId": ${JSON.stringify(targetKbId)}`
        : "";
      const text = [
        "Review the following unified git diff against the OKF Knowledge Base for architectural drift, contract violations, and stale documentation.",
        ...(targetKbId ? [`Target KB: ${targetKbId}`] : []),
        "",
        "Steps:",
        `1. Call \`kb_context\` with \`gitDiff\` set to the diff below (\`{ "gitDiff": "<diff>", "includeGraphNeighbors": true, "includeProvenance": true${kbHint} }\`).`,
        "2. Compare the diff against documented architecture, invariants, API contracts, and grounded claims.",
        "3. For any impacted page with warnings, inspect `okf://kbs/{kbId}/claims/{+path}` or call `kb_inspect_page_claims`.",
        "4. Report findings grouped into: (a) Contract / invariant violations, (b) Architectural drift & edge cases, (c) Documentation pages and claims that need updating.",
        "",
        "```diff",
        args.diff,
        "```",
      ].join("\n");

      return {
        description:
          "Review a git diff for architectural drift, contract violations, and stale docs.",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );

  server.registerPrompt(
    "kb-debug-trace",
    {
      title: "Debug & Trace Issue",
      description:
        "Trace call paths, failure modes, and runbooks for an observed symptom.",
      argsSchema: {
        symptom: z
          .string()
          .min(1)
          .describe("Observed bug, error message, or runtime symptom."),
        activeFiles: z
          .string()
          .optional()
          .describe("Comma-separated suspected or active file paths."),
        kbId: z.string().optional().describe("Target Knowledge Base ID."),
      },
    },
    async (args) => {
      const targetKbId = args.kbId?.trim() || defaultKbId;
      const files = parseCsvList(args.activeFiles);
      const contextArgs: Record<string, unknown> = {
        query: args.symptom,
        includeGraphNeighbors: true,
        includeProvenance: true,
      };
      if (targetKbId) contextArgs.kbId = targetKbId;
      if (files.length > 0) contextArgs.activeFiles = files;

      const text = [
        "Investigate and trace the following issue using the OKF Knowledge Base.",
        "",
        `Symptom: ${args.symptom}`,
        ...(files.length > 0 ? [`Active files: ${files.join(", ")}`] : []),
        ...(targetKbId ? [`Target KB: ${targetKbId}`] : []),
        "",
        "Steps:",
        `1. Call \`kb_context\` with: \`${JSON.stringify(contextArgs)}\`.`,
        "2. Identify candidate call paths, failure modes, and runbooks from matched pages and 1-hop graph neighbors.",
        "3. Call `kb_read_batch` to fetch exact sections across the call path and related runbooks within one token-budgeted call (or inspect `okf://kbs/{kbId}/graph` for broader dependencies).",
        "4. Present a grounded call trace, ranked root-cause hypotheses with page/section citations, and concrete verification steps.",
      ].join("\n");

      return {
        description:
          "Trace call paths and runbooks via kb_context and kb_read_batch.",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );

  server.registerPrompt(
    "kb-update-docs",
    {
      title: "Update OKF Documentation & Claims",
      description:
        "Inspect affected pages and grounded claims and update OKF documentation cleanly.",
      argsSchema: {
        summary: z
          .string()
          .min(1)
          .describe("Summary of code or behavior changes to document."),
        changedFiles: z
          .string()
          .optional()
          .describe("Comma-separated changed file paths."),
        kbId: z.string().optional().describe("Target Knowledge Base ID."),
      },
    },
    async (args) => {
      const targetKbId = args.kbId?.trim() || defaultKbId;
      const files = parseCsvList(args.changedFiles);
      const contextArgs: Record<string, unknown> = {
        query: args.summary,
        includeGraphNeighbors: true,
        includeProvenance: true,
      };
      if (targetKbId) contextArgs.kbId = targetKbId;
      if (files.length > 0) contextArgs.activeFiles = files;

      const text = [
        "Update the OKF Knowledge Base documentation and reconcile grounded claims for the following changes.",
        "",
        `Change summary: ${args.summary}`,
        ...(files.length > 0 ? [`Changed files: ${files.join(", ")}`] : []),
        ...(targetKbId ? [`Target KB: ${targetKbId}`] : []),
        "",
        "Steps:",
        `1. Call \`kb_context\` with: \`${JSON.stringify(contextArgs)}\` to locate impacted pages and drift warnings.`,
        "2. For each impacted page, call `kb_inspect_page_claims` (or read `okf://kbs/{kbId}/claims/{+path}`) to review existing grounded claims and stale/unresolved evidence.",
        "3. Read full target pages via `okf://kbs/{kbId}/pages/{+path}` or `kb_read_batch` before editing.",
        "4. Run the collaborative authoring workflow (`kb_begin` -> `kb_submit_plan` -> `kb_next_page` -> `kb_submit_page` with `add`/`confirm`/`update`/`retract` claim ops -> `kb_finish`) to commit clean OKF v0.3 updates.",
      ].join("\n");

      return {
        description:
          "Inspect affected pages/claims and update OKF documentation cleanly.",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );

  server.registerPrompt(
    "okf_distill_session",
    {
      title: "Distill Session Findings into OKF",
      description:
        "Distill verified engineering findings into OKF knowledge base proposals with duplicate guard, contradiction/fact-sweep check, and DLP hygiene.",
      argsSchema: {
        kbId: z.string().optional().describe("Target Knowledge Base ID."),
        topic: z
          .string()
          .optional()
          .describe("Primary topic or subsystem covered in this session."),
        findingsSummary: z
          .string()
          .optional()
          .describe(
            "Concise summary of verified engineering findings, decisions, or root causes to distill.",
          ),
      },
    },
    async (args) => {
      const targetKbId = args.kbId?.trim() || defaultKbId;
      const topic = args.topic?.trim();
      const findingsSummary = args.findingsSummary?.trim();
      const kbField = targetKbId ? { kbId: targetKbId } : {};

      const text = [
        "Distill the verified engineering findings from this session into clean OKF v0.3 knowledge base proposals.",
        ...(targetKbId ? [`Target KB: ${targetKbId}`] : []),
        ...(topic ? [`Topic: ${topic}`] : []),
        ...(findingsSummary ? [`Findings Summary: ${findingsSummary}`] : []),
        "",
        "Workflow:",
        `1. **Duplicate Guard**: Call \`kb_check_duplicate\` with ${JSON.stringify({ ...kbField, title: topic || "<candidate title>", markdown: "<draft markdown>" })} before creating any new page. If strong duplicate candidates exist, update the existing canonical page instead of fragmenting the wiki.`,
        `2. **Contradiction & Fact-Sweep Check**: Call \`kb_context\` (or \`kb_search\`) to inspect existing claims, epistemic alerts (\`supersedes\`/\`contradicts\`), and deprecated pages. If a core fact changed across multiple pages, run \`kb_fact_sweep\` in dry-run mode (\`applyAsProposals: false\`) first, inspect authoritative vs. restatement edits and preserved historical pages, then re-run with \`applyAsProposals: true\` if appropriate. Set \`supersedes\`/\`contradicts\`/\`superseded_by\` frontmatter when superseding outdated docs.`,
        "3. **DLP & Lint Hygiene**: Ensure the draft contains zero secrets, API keys, tokens, local workstation paths (`/Users/...`, `/home/...`), private Google Docs URLs, invisible/bidi Unicode characters, escaped-pipe wikilinks inside Markdown tables, broken relative links, or malformed Mermaid blocks.",
        `4. **Submit Proposal**: Call \`kb_propose_page\` with ${JSON.stringify({ ...kbField, path: "<target.md>", markdown: "<final OKF v0.3 markdown>", summary: "<concise change summary>", blockOnDlp: true })} (plus \`claimOps\` when grounding code claims) for human review.`,
      ].join("\n");

      return {
        description:
          "Distill session findings through duplicate guard, contradiction/fact-sweep check, DLP hygiene, and kb_propose_page.",
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );

  return server;
}

export function createMcpRequestHandler(kbService: KbService) {
  return async (c: Context<{ Variables: AppVariables }>): Promise<Response> => {
    const actor = c.get("principal") ?? c.get("auth");
    const defaultKbId =
      c.req.query("kbId")?.trim() ||
      c.req.header("x-okf-kb-id")?.trim() ||
      undefined;
    const profile = parseMcpProfile(
      c.req.query("profile") ?? c.req.header("x-okf-mcp-profile"),
    );
    if (defaultKbId) {
      await kbService.requireKbPermission(actor, defaultKbId, "kb:read");
    }
    const mcpServer = createScopedMcpServer(
      kbService,
      actor,
      defaultKbId,
      profile,
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await mcpServer.connect(transport);
    try {
      const response = await transport.handleRequest(c.req.raw);
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream")) {
        transport.onclose = () => {
          void mcpServer.close().catch(() => undefined);
        };
      } else {
        await transport.close().catch(() => undefined);
        await mcpServer.close().catch(() => undefined);
      }
      return response;
    } catch (error) {
      await transport.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
      throw error;
    }
  };
}
