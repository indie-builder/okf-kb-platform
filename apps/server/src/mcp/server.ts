import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MCP_TOOL_SCHEMAS } from "@okf-kb/shared";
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

const OPTIONAL_KB_ID = { kbId: z.string().min(1).optional() };

const SCOPED_TOOL_SCHEMAS = {
  kb_read: MCP_TOOL_SCHEMAS.kb_read.extend(OPTIONAL_KB_ID),
  kb_ingest_source: MCP_TOOL_SCHEMAS.kb_ingest_source.extend(OPTIONAL_KB_ID),
  kb_compile_status: MCP_TOOL_SCHEMAS.kb_compile_status.extend(OPTIONAL_KB_ID),
  kb_begin: MCP_TOOL_SCHEMAS.kb_begin.extend(OPTIONAL_KB_ID),
  kb_inspect_page_claims:
    MCP_TOOL_SCHEMAS.kb_inspect_page_claims.extend(OPTIONAL_KB_ID),
} as const;

export function createScopedMcpServer(
  kbService: KbService,
  auth: AuthActor,
  defaultKbId?: string,
): McpServer {
  const server = new McpServer({
    name: "okf-kb-platform",
    version: "0.1.0",
  });

  const resolveKbId = (explicitKbId?: string): string => {
    const resolved = explicitKbId?.trim() || defaultKbId;
    if (!resolved) {
      throw badRequest("kbId is required.");
    }
    return resolved;
  };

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

  server.registerTool(
    "kb_list_kbs",
    {
      description:
        "List OKF knowledge bases in a workspace or across accessible workspaces.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_list_kbs,
    },
    async (args) =>
      runTool(async () => {
        const all = await kbService.listKnowledgeBases(auth, args.workspaceId);
        return {
          kbs: defaultKbId ? all.filter((kb) => kb.id === defaultKbId) : all,
        };
      }),
  );

  server.registerTool(
    "kb_search",
    {
      description:
        "BM25 + CJK trigram search over indexed OKF v0.3 H2 sections with source-path boosting, returning compact refs and excerpts.",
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

  server.registerTool(
    "kb_submit_plan",
    {
      description:
        "Submit the planned OKF page graph and optional page removals for an active collaborative run.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_submit_plan,
    },
    async (args) => runTool(() => kbService.mcpSubmitPlan(auth, args)),
  );

  server.registerTool(
    "kb_next_page",
    {
      description:
        "Fetch the next pending planned page in an active collaborative run along with existing content and claims.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_next_page,
    },
    async (args) => runTool(() => kbService.mcpNextPage(auth, args.sessionId)),
  );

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

  server.registerTool(
    "kb_submit_page",
    {
      description:
        "Submit an authored OKF v0.3 page and claim reconciliation operations within an active collaborative run.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_submit_page,
    },
    async (args) => runTool(() => kbService.mcpSubmitPage(auth, args)),
  );

  server.registerTool(
    "kb_finish",
    {
      description:
        "Finalize an active collaborative run: synchronize claim sources, verification, generated provenance, directory indexes, Git commit, and H2 search index.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_finish,
    },
    async (args) => runTool(() => kbService.mcpFinishRun(auth, args)),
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
    if (defaultKbId) {
      await kbService.requireKbPermission(actor, defaultKbId, "kb:read");
    }
    const mcpServer = createScopedMcpServer(kbService, actor, defaultKbId);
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
