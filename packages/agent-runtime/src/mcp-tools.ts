import {
  createSdkMcpServer,
  tool,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type {
  KbSearchPort,
  PlannedPage,
  ReadSectionResult,
  SearchHit,
  SourceReadRange,
  SubmitPageInput,
  WikiCompilerPorts,
  WikiPlan,
} from "./types.js";

export const KB_QUERY_ALLOWED_TOOLS = [
  "mcp__okf-kb__kb_list_kbs",
  "mcp__okf-kb__kb_search",
  "mcp__okf-kb__kb_read",
] as const;

export const WIKI_PLANNER_ALLOWED_TOOLS = [
  "mcp__okf-wiki-planner__list_sources",
  "mcp__okf-wiki-planner__read_source",
  "mcp__okf-wiki-planner__list_repo_files",
  "mcp__okf-wiki-planner__read_repo_file",
  "mcp__okf-wiki-planner__list_existing_pages",
  "mcp__okf-wiki-planner__read_page",
  "mcp__okf-wiki-planner__submit_plan",
] as const;

export const WIKI_WORKER_ALLOWED_TOOLS = [
  "mcp__okf-wiki-worker__read_source",
  "mcp__okf-wiki-worker__list_repo_files",
  "mcp__okf-wiki-worker__read_repo_file",
  "mcp__okf-wiki-worker__read_page",
  "mcp__okf-wiki-worker__write_page",
  "mcp__okf-wiki-worker__inspect_claims",
  "mcp__okf-wiki-worker__submit_page",
] as const;

export interface KbQueryMcpServerHooks {
  onSearchHits?: (hits: SearchHit[]) => void;
  onReadResult?: (result: ReadSectionResult) => void;
}

export interface WikiPlannerMcpServerHooks {
  onPlanSubmitted?: (plan: WikiPlan, result: { accepted: number }) => void;
}

export interface WikiPageWorkerMcpServerHooks {
  onPageWritten?: (path: string, markdown: string) => void;
  onPageSubmitted?: (
    input: SubmitPageInput,
    result: { completed: boolean; remaining: number },
  ) => void;
}

export function normalizeWikiPagePath(rawPath: string): string {
  const cleaned = rawPath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(\.\/|\/)+/u, "")
    .replace(/\/+/gu, "/");

  if (!cleaned) {
    throw new Error("Wiki page path must not be empty");
  }

  const segments = cleaned.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    throw new Error(`Invalid wiki page path: ${rawPath}`);
  }

  return segments.join("/");
}

function toJsonToolResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function toErrorToolResult(
  code: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: code, message, ...details }, null, 2),
      },
    ],
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractSourceRange(args: {
  startLine?: number;
  endLine?: number;
  startChar?: number;
  endChar?: number;
  page?: number;
}): SourceReadRange | undefined {
  const range: SourceReadRange = {};
  if (args.startLine !== undefined) range.startLine = args.startLine;
  if (args.endLine !== undefined) range.endLine = args.endLine;
  if (args.startChar !== undefined) range.startChar = args.startChar;
  if (args.endChar !== undefined) range.endChar = args.endChar;
  if (args.page !== undefined) range.page = args.page;
  return Object.keys(range).length > 0 ? range : undefined;
}

const sourceRangeSchema = {
  sourceId: z
    .string()
    .min(1)
    .describe("Source identifier returned by list_sources"),
  startLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based starting line number"),
  endLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based inclusive ending line number"),
  startChar: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("0-based starting character offset"),
  endChar: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Exclusive ending character offset"),
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("1-based document page number"),
};

function createRepoExplorationTools(ports: WikiCompilerPorts) {
  const listRepoFilesTool = tool(
    "list_repo_files",
    "List files in ingested Git repositories with optional directory, pattern, and limit filters.",
    {
      sourceId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional Git source ID to filter files"),
      dir: z
        .string()
        .min(1)
        .optional()
        .describe("Optional repository directory prefix to filter files"),
      pattern: z
        .string()
        .min(1)
        .optional()
        .describe("Optional path or filename substring/pattern filter"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .describe("Maximum number of file entries to return"),
    },
    async (args) => {
      if (!ports.listRepoFiles) {
        return toErrorToolResult(
          "repo_tools_unavailable",
          "Repository file listing is not available for this knowledge base.",
        );
      }
      try {
        const result = await ports.listRepoFiles({
          sourceId: args.sourceId,
          dir: args.dir,
          pattern: args.pattern,
          limit: args.limit,
        });
        return toJsonToolResult(result);
      } catch (error) {
        return toErrorToolResult(
          "list_repo_files_failed",
          getErrorMessage(error),
        );
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const readRepoFileTool = tool(
    "read_repo_file",
    "Read a specific file (or line range) from an ingested Git repository on demand.",
    {
      sourceId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional Git source ID when multiple repositories exist"),
      path: z
        .string()
        .min(1)
        .describe("Repository-relative file path returned by list_repo_files"),
      startLine: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("1-based starting line number"),
      endLine: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("1-based inclusive ending line number"),
    },
    async (args) => {
      if (!ports.readRepoFile) {
        return toErrorToolResult(
          "repo_tools_unavailable",
          "Repository file reading is not available for this knowledge base.",
        );
      }
      try {
        const result = await ports.readRepoFile({
          sourceId: args.sourceId,
          path: args.path,
          startLine: args.startLine,
          endLine: args.endLine,
        });
        return toJsonToolResult(result);
      } catch (error) {
        return toErrorToolResult(
          "read_repo_file_failed",
          getErrorMessage(error),
        );
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  return [listRepoFilesTool, readRepoFileTool] as const;
}

export function createKbQueryMcpServer(
  ports: KbSearchPort,
  hooks?: KbQueryMcpServerHooks,
): McpSdkServerConfigWithInstance {
  const listKbsTool = tool(
    "kb_list_kbs",
    "List available knowledge bases. Pass kbId to also list all wiki page paths in that knowledge base.",
    {
      kbId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional knowledge base ID to also list its page paths"),
    },
    async (args) => {
      const startedAt = performance.now();
      try {
        const kbs = await ports.listKbs();
        const durationMs =
          Math.round((performance.now() - startedAt) * 100) / 100;
        if (args.kbId) {
          const pages = await ports.listPages(args.kbId);
          return toJsonToolResult({
            kbs,
            kbId: args.kbId,
            pages,
            count: pages.length,
            durationMs,
          });
        }
        return toJsonToolResult({ kbs, count: kbs.length, durationMs });
      } catch (error) {
        return toErrorToolResult("kb_list_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const searchTool = tool(
    "kb_search",
    "Search indexed OKF wiki pages and sections across one or more knowledge bases.",
    {
      query: z
        .string()
        .min(1)
        .describe("Natural-language query, symbol, or topic to search for"),
      kbId: z
        .string()
        .min(1)
        .optional()
        .describe("Optional single knowledge base ID filter"),
      kbIds: z
        .array(z.string().min(1))
        .optional()
        .describe("Optional list of knowledge base IDs to restrict search"),
      paths: z
        .array(z.string().min(1))
        .optional()
        .describe("Optional source or wiki path hints"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Maximum number of ranked hits to return"),
    },
    async (args) => {
      const startedAt = performance.now();
      try {
        const hits = await ports.search({
          query: args.query,
          kbId: args.kbId,
          kbIds: args.kbIds,
          paths: args.paths,
          limit: args.limit,
        });
        const durationMs =
          Math.round((performance.now() - startedAt) * 100) / 100;
        hooks?.onSearchHits?.(hits);
        return toJsonToolResult({
          query: args.query,
          total: hits.length,
          count: hits.length,
          durationMs,
          hits,
        });
      } catch (error) {
        return toErrorToolResult("kb_search_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const readTool = tool(
    "kb_read",
    "Read full content or specific H2 section anchors from a knowledge base OKF page.",
    {
      kbId: z.string().min(1).describe("Knowledge base ID containing the page"),
      pagePath: z
        .string()
        .min(1)
        .describe("Relative Markdown path of the wiki page"),
      sections: z
        .array(z.string().min(1))
        .optional()
        .describe("Optional H2 heading anchor slugs to extract"),
    },
    async (args) => {
      const startedAt = performance.now();
      try {
        const pagePath = normalizeWikiPagePath(args.pagePath);
        const result = await ports.read({
          kbId: args.kbId,
          pagePath,
          sections: args.sections,
        });
        const durationMs =
          Math.round((performance.now() - startedAt) * 100) / 100;
        hooks?.onReadResult?.(result);
        return toJsonToolResult({
          ...result,
          count: result.sections?.length ?? 1,
          durationMs,
        });
      } catch (error) {
        return toErrorToolResult("kb_read_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  return createSdkMcpServer({
    name: "okf-kb",
    version: "0.1.0",
    alwaysLoad: true,
    tools: [listKbsTool, searchTool, readTool],
  });
}

export function createWikiPlannerMcpServer(
  ports: WikiCompilerPorts,
  hooks?: WikiPlannerMcpServerHooks,
): McpSdkServerConfigWithInstance {
  const listSourcesTool = tool(
    "list_sources",
    "List all ingested knowledge sources available for wiki compilation.",
    {},
    async () => {
      try {
        const sources = await ports.listSources();
        return toJsonToolResult({ total: sources.length, sources });
      } catch (error) {
        return toErrorToolResult("list_sources_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const readSourceTool = tool(
    "read_source",
    "Read content or a line/page range from an ingested source document or repository file.",
    sourceRangeSchema,
    async (args) => {
      try {
        const range = extractSourceRange(args);
        const content = await ports.readSource(args.sourceId, range);
        return toJsonToolResult({
          sourceId: args.sourceId,
          range: range ?? null,
          charCount: content.length,
          content,
        });
      } catch (error) {
        return toErrorToolResult("read_source_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const listExistingPagesTool = tool(
    "list_existing_pages",
    "List relative paths of existing OKF Markdown pages in the knowledge base.",
    {},
    async () => {
      try {
        const pages = await ports.listExistingPages();
        return toJsonToolResult({ total: pages.length, pages });
      } catch (error) {
        return toErrorToolResult(
          "list_existing_pages_failed",
          getErrorMessage(error),
        );
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const readPageTool = tool(
    "read_page",
    "Read an existing OKF Markdown page (read-only) to inspect structure and existing coverage.",
    {
      path: z.string().min(1).describe("Wiki-relative Markdown path to read"),
    },
    async (args) => {
      try {
        const normalized = normalizeWikiPagePath(args.path);
        const markdown = await ports.readPage(normalized);
        return toJsonToolResult({
          path: normalized,
          exists: markdown !== null,
          markdown,
        });
      } catch (error) {
        return toErrorToolResult("read_page_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const submitPlanTool = tool(
    "submit_plan",
    "Submit the ordered compilation plan of OKF Markdown pages to be authored by page workers.",
    {
      summary: z
        .string()
        .optional()
        .describe("Concise overview of the planned wiki structure"),
      pages: z
        .array(
          z.object({
            path: z
              .string()
              .min(1)
              .describe("Wiki-relative .md path for the page"),
            title: z.string().min(1).describe("Human-readable title"),
            type: z
              .string()
              .min(1)
              .optional()
              .describe(
                "OKF concept type, e.g. orientation-guide, architecture, concept, workflow, reference",
              ),
            purpose: z
              .string()
              .min(1)
              .describe("Concrete documentation scope for this page"),
            seedSourceIds: z
              .array(z.string().min(1))
              .optional()
              .describe("Primary source IDs this page worker should inspect"),
            relatedPages: z
              .array(z.string().min(1))
              .optional()
              .describe("Related wiki page paths to cross-link"),
            instructions: z
              .array(z.string().min(1))
              .optional()
              .describe("Optional authoring constraints for the page worker"),
          }),
        )
        .min(1),
    },
    async (args) => {
      try {
        const seen = new Set<string>();
        const normalizedPages: PlannedPage[] = [];

        for (const page of args.pages) {
          const normalizedPath = normalizeWikiPagePath(page.path);
          if (!normalizedPath.endsWith(".md")) {
            return toErrorToolResult(
              "invalid_page_path",
              `Planned page path must end with .md: ${page.path}`,
            );
          }
          if (seen.has(normalizedPath)) {
            continue;
          }
          seen.add(normalizedPath);
          normalizedPages.push({
            path: normalizedPath,
            title: page.title.trim(),
            type: page.type?.trim(),
            purpose: page.purpose.trim(),
            seedSourceIds: page.seedSourceIds,
            relatedPages: page.relatedPages?.map((rel) =>
              normalizeWikiPagePath(rel),
            ),
            instructions: page.instructions,
          });
        }

        const plan: WikiPlan = {
          summary: args.summary?.trim(),
          pages: normalizedPages,
        };
        const result = await ports.submitPlan(plan);
        hooks?.onPlanSubmitted?.(plan, result);
        return toJsonToolResult({
          accepted: result.accepted,
          pages: normalizedPages.map((page) => page.path),
        });
      } catch (error) {
        return toErrorToolResult("submit_plan_failed", getErrorMessage(error));
      }
    },
  );

  const [listRepoFilesTool, readRepoFileTool] =
    createRepoExplorationTools(ports);

  return createSdkMcpServer({
    name: "okf-wiki-planner",
    version: "0.1.0",
    alwaysLoad: true,
    tools: [
      listSourcesTool,
      readSourceTool,
      listRepoFilesTool,
      readRepoFileTool,
      listExistingPagesTool,
      readPageTool,
      submitPlanTool,
    ],
  });
}

export function createWikiPageWorkerMcpServer(
  ports: WikiCompilerPorts,
  assignedPath: string,
  hooks?: WikiPageWorkerMcpServerHooks,
): McpSdkServerConfigWithInstance {
  const normalizedAssignedPath = normalizeWikiPagePath(assignedPath);

  const readSourceTool = tool(
    "read_source",
    "Read content or a line/page range from an ingested source document or repository file.",
    sourceRangeSchema,
    async (args) => {
      try {
        const range = extractSourceRange(args);
        const content = await ports.readSource(args.sourceId, range);
        return toJsonToolResult({
          sourceId: args.sourceId,
          range: range ?? null,
          charCount: content.length,
          content,
        });
      } catch (error) {
        return toErrorToolResult("read_source_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const readPageTool = tool(
    "read_page",
    "Read any existing wiki page for cross-linking or update context.",
    {
      path: z.string().min(1).describe("Wiki-relative Markdown path to read"),
    },
    async (args) => {
      try {
        const normalized = normalizeWikiPagePath(args.path);
        const markdown = await ports.readPage(normalized);
        return toJsonToolResult({
          path: normalized,
          exists: markdown !== null,
          markdown,
        });
      } catch (error) {
        return toErrorToolResult("read_page_failed", getErrorMessage(error));
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const writePageTool = tool(
    "write_page",
    `Write OKF v0.3 Markdown strictly to the assigned page path (${normalizedAssignedPath}). Writing to any other path is rejected.`,
    {
      path: z
        .string()
        .min(1)
        .describe("Target wiki page path; must equal the assigned path"),
      markdown: z
        .string()
        .min(1)
        .describe("Full OKF v0.3 Markdown including YAML frontmatter"),
    },
    async (args) => {
      try {
        const requested = normalizeWikiPagePath(args.path);
        if (requested !== normalizedAssignedPath) {
          return toErrorToolResult(
            "sandbox_violation",
            `Page worker may only write to assigned path "${normalizedAssignedPath}", got "${requested}"`,
            { assignedPath: normalizedAssignedPath, requestedPath: requested },
          );
        }
        await ports.writePage(normalizedAssignedPath, args.markdown);
        hooks?.onPageWritten?.(normalizedAssignedPath, args.markdown);
        const lintWarnings = ports.lintPage
          ? await ports.lintPage(normalizedAssignedPath, args.markdown)
          : undefined;
        return toJsonToolResult({
          written: true,
          path: normalizedAssignedPath,
          bytes: Buffer.byteLength(args.markdown, "utf8"),
          ...(lintWarnings !== undefined
            ? {
                ...(lintWarnings.length > 0 ? { lintWarnings } : {}),
                needsRepair: lintWarnings.length > 0,
              }
            : {}),
        });
      } catch (error) {
        return toErrorToolResult("write_page_failed", getErrorMessage(error));
      }
    },
  );

  const inspectClaimsTool = tool(
    "inspect_claims",
    "Inspect existing grounded claims recorded for a wiki page (defaults to the assigned page).",
    {
      pagePath: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Wiki-relative page path; defaults to the worker's assigned page",
        ),
    },
    async (args) => {
      try {
        const targetPath = args.pagePath
          ? normalizeWikiPagePath(args.pagePath)
          : normalizedAssignedPath;
        const claims = await ports.inspectClaims(targetPath);
        return toJsonToolResult({
          pagePath: targetPath,
          total: claims.length,
          claims,
        });
      } catch (error) {
        return toErrorToolResult(
          "inspect_claims_failed",
          getErrorMessage(error),
        );
      }
    },
    { annotations: { readOnlyHint: true } },
  );

  const submitPageTool = tool(
    "submit_page",
    `Submit completed work and grounded claims for the assigned page (${normalizedAssignedPath}).`,
    {
      path: z
        .string()
        .min(1)
        .optional()
        .describe("Page path; when provided must equal the assigned path"),
      summary: z
        .string()
        .optional()
        .describe("Concise summary of page updates"),
      confirmedClaimIds: z
        .array(z.string().min(1))
        .optional()
        .describe("IDs of existing claims re-verified against current sources"),
      claims: z
        .array(
          z.object({
            id: z
              .string()
              .min(1)
              .optional()
              .describe("Existing claim ID when revising"),
            statement: z
              .string()
              .min(1)
              .describe(
                "Atomic verifiable factual statement asserted by the page",
              ),
            evidence: z
              .array(
                z.object({
                  resource: z
                    .string()
                    .min(1)
                    .describe(
                      "Evidence URI such as doc://<sourceId>#L1-L20 or repo://<path>#L10-L35",
                    ),
                  excerpt: z
                    .string()
                    .optional()
                    .describe("Optional concise supporting quote"),
                }),
              )
              .min(1),
          }),
        )
        .optional()
        .describe("New or revised grounded claims"),
      retractedClaimIds: z
        .array(z.string().min(1))
        .optional()
        .describe("IDs of obsolete claims removed from the page"),
    },
    async (args) => {
      try {
        if (args.path) {
          const requested = normalizeWikiPagePath(args.path);
          if (requested !== normalizedAssignedPath) {
            return toErrorToolResult(
              "sandbox_violation",
              `Page worker may only submit assigned path "${normalizedAssignedPath}", got "${requested}"`,
              {
                assignedPath: normalizedAssignedPath,
                requestedPath: requested,
              },
            );
          }
        }

        const payload: SubmitPageInput = {
          path: normalizedAssignedPath,
          summary: args.summary?.trim(),
          confirmedClaimIds: args.confirmedClaimIds,
          claims: args.claims,
          retractedClaimIds: args.retractedClaimIds,
        };
        const result = await ports.submitPage(payload);
        hooks?.onPageSubmitted?.(payload, result);
        return toJsonToolResult({
          path: normalizedAssignedPath,
          ...result,
        });
      } catch (error) {
        return toErrorToolResult("submit_page_failed", getErrorMessage(error));
      }
    },
  );

  const [listRepoFilesTool, readRepoFileTool] =
    createRepoExplorationTools(ports);

  return createSdkMcpServer({
    name: "okf-wiki-worker",
    version: "0.1.0",
    alwaysLoad: true,
    tools: [
      readSourceTool,
      listRepoFilesTool,
      readRepoFileTool,
      readPageTool,
      writePageTool,
      inspectClaimsTool,
      submitPageTool,
    ],
  });
}
