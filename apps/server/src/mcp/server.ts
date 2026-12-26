import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MCP_TOOL_SCHEMAS } from "@okf-kb/shared";
import type { Context } from "hono";
import type { AppVariables, AuthContext } from "../services/auth.js";
import { errorMessage, HttpError } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";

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

export function createScopedMcpServer(
  kbService: KbService,
  auth: AuthContext,
): McpServer {
  const server = new McpServer({
    name: "okf-kb-platform",
    version: "0.1.0",
  });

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
      runTool(async () => ({
        kbs: await kbService.listKnowledgeBases(auth, args.workspaceId),
      })),
  );

  server.registerTool(
    "kb_search",
    {
      description:
        "Hybrid BM25 + semantic search over indexed OKF v0.3 H2 sections, returning compact refs and excerpts.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_search,
    },
    async (args) =>
      runTool(() =>
        kbService.search(auth, {
          kbId: args.kbId,
          workspaceId: args.workspaceId,
          query: args.query,
          paths: args.paths,
          limit: args.limit,
          mode: args.mode,
        }),
      ),
  );

  server.registerTool(
    "kb_read",
    {
      description:
        "Read exact H2 sections from an OKF wiki page, optionally including OKF sources and claim provenance.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_read,
    },
    async (args) => runTool(() => kbService.readSections(auth, args)),
  );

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
          kbId: args.kbId,
          workspaceId: args.workspaceId,
          question: args.question,
          maxTurns: args.maxTurns,
          mode: args.mode,
        }),
      ),
  );

  server.registerTool(
    "kb_ingest_source",
    {
      description:
        "Ingest a document, URL, Git repository, Feishu doc, or Notion page into a knowledge base.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_ingest_source,
    },
    async (args) =>
      runTool(async () => ({
        source: await kbService.ingestSource(auth, args.kbId, {
          type: args.type,
          name: args.name,
          uri: args.uri,
          content: args.content,
          contentBase64: args.contentBase64,
          mimeType: args.mimeType,
          config: args.config,
        }),
      })),
  );

  server.registerTool(
    "kb_compile_status",
    {
      description:
        "Check status of a specific compile job or recent compile jobs for a knowledge base.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_compile_status,
    },
    async (args) =>
      runTool(async () => {
        if (args.jobId) {
          const job = await kbService.getCompileJob(auth, args.jobId);
          return { job };
        }
        const jobs = await kbService.listCompileJobs(auth, args.kbId);
        return { latest: jobs[0] ?? null, jobs };
      }),
  );

  server.registerTool(
    "kb_begin",
    {
      description:
        "Begin a collaborative OKF wiki authoring session, snapshotting provenance and preflight claim issues.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_begin,
    },
    async (args) => runTool(() => kbService.mcpBeginRun(auth, args)),
  );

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

  server.registerTool(
    "kb_inspect_page_claims",
    {
      description:
        "Inspect grounded claims and evidence drift status for a specific OKF page.",
      inputSchema: MCP_TOOL_SCHEMAS.kb_inspect_page_claims,
    },
    async (args) => runTool(() => kbService.mcpInspectPageClaims(auth, args)),
  );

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
    const auth = c.get("auth");
    const mcpServer = createScopedMcpServer(kbService, auth);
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
