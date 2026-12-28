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
  MigrateOkfV03InputSchema,
  PullPatternsInputSchema,
  SharePatternInputSchema,
  VerifyPageInputSchema,
} from "@okf-kb/shared";
import type { Context } from "hono";
import { z } from "zod";
import type { AppVariables } from "../services/auth.js";
import { badRequest, errorMessage, HttpError } from "../services/errors.js";
import type { AuthActor, KbService } from "../services/kb-service.js";

const toJson = (v: unknown) => JSON.stringify(v, null, 2);
const fail = (msg: string): never => {
  throw badRequest(msg);
};
const decodeVar = (v: string | string[] | undefined) =>
  (Array.isArray(v) ? v.join("/") : (v ?? ""))
    .split("/")
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    })
    .join("/");
const encSegs = (p: string) =>
  p.split("/").filter(Boolean).map(encodeURIComponent).join("/");
const resText = (u: URL, mimeType: string, text: string) => ({
  contents: [{ uri: u.toString(), mimeType, text }],
});
const promptMsg = (
  description: string,
  ...parts: (string | false | undefined)[]
) => {
  const text = parts.filter(Boolean).join("\n");
  const content = { type: "text" as const, text };
  return { description, messages: [{ role: "user" as const, content }] };
};

async function runTool(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return { content: [{ type: "text", text: toJson(await work()) }] };
  } catch (e) {
    const body =
      e instanceof HttpError
        ? { error: e.code, status: e.status, message: e.message }
        : { error: "tool_error", message: errorMessage(e) };
    return { isError: true, content: [{ type: "text", text: toJson(body) }] };
  }
}

async function runResource<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof McpError) throw e;
    if (!(e instanceof HttpError))
      throw new McpError(ErrorCode.InternalError, errorMessage(e));
    const code =
      e.status === 404
        ? -32002
        : e.status >= 400 && e.status < 500
          ? ErrorCode.InvalidParams
          : ErrorCode.InternalError;
    throw new McpError(code, e.message, { code: e.code, status: e.status });
  }
}

const formatFallbackIndex = (
  kb: { id: string; name: string; description?: string },
  pages: ReadonlyArray<{ path: string; title: string; description?: string }>,
) => {
  const base = `okf://kbs/${encodeURIComponent(kb.id)}/pages/`;
  const rows = pages.map(
    (p) =>
      `- [${p.title}](${base}${encSegs(p.path)}) (\`${p.path}\`)${p.description ? ` — ${p.description}` : ""}`,
  );
  return `# ${kb.name}\n\n${kb.description ? `${kb.description}\n\n` : ""}## Pages (${pages.length})\n\n${rows.length ? rows.join("\n") : "_No pages yet._"}`;
};

const s1 = z.string().min(1);
const boolOpt = z.boolean().optional();
const optDesc = (d: string) => z.string().optional().describe(d);
const sOpt = (n: number) => z.string().max(n).optional();
const intOpt = (max?: number) =>
  (max ? z.number().int().min(1).max(max) : z.number().int().min(1)).optional();
const optKb = { kbId: s1.optional() };
const kbIdArg = optDesc("Target Knowledge Base ID.");
const pageArgs = { page: intOpt(), pageSize: intOpt(100) };
const STATUSES = ["open", "approved", "rejected", "superseded", "all"] as const;
const stOpt = z.enum(STATUSES).optional();
const kbObj = <T extends z.ZodRawShape>(shape: T) =>
  z.object({ kbId: s1, ...shape });
const optKbCache = new WeakMap<object, z.ZodType>();
const optKbOf = <T extends z.ZodRawShape>(schema: z.ZodObject<T>) => {
  const c = optKbCache.get(schema) ?? schema.extend(optKb);
  optKbCache.set(schema, c);
  return c;
};
const SCOPED_BATCH_READ = BatchReadRequestSchema.extend({
  items: z.array(BatchReadItemInputSchema.extend(optKb)).min(1).max(30),
});
const TOOL_SCHEMAS = {
  ...MCP_TOOL_SCHEMAS,
  kb_read_batch: BatchReadRequestSchema,
  kb_context: ContextPackRequestSchema,
  kb_propose_page: CreateProposalInputSchema.extend({
    kbId: s1,
    blockOnDlp: boolOpt,
  }),
  kb_list_proposals: kbObj({ status: stOpt, ...pageArgs }),
  kb_check_diff: CheckDiffRequestSchema.extend({ kbId: s1 }),
  kb_check_duplicate: kbObj({
    path: s1.max(1000).optional(),
    title: z.string().trim().min(1).max(500),
    markdown: z.string(),
    aliases: z.array(s1).max(50).optional(),
    threshold: z.number().min(0).max(1).optional(),
    limit: intOpt(50),
  }),
  kb_fact_sweep: kbObj({
    targetPath: s1.max(1000),
    staleClaim: s1.max(2000),
    newFact: s1.max(2000),
    applyAsProposals: boolOpt,
    replaceRestatementsWithLink: boolOpt,
    summary: sOpt(400),
  }),
  kb_list_faqs: kbObj({ enabledOnly: boolOpt, q: sOpt(500), ...pageArgs }),
  kb_verify_page: VerifyPageInputSchema.extend({
    kbId: s1,
    page: s1.max(1000),
  }),
  kb_migrate_v03: MigrateOkfV03InputSchema.extend({ kbId: s1 }),
  kb_share_pattern: SharePatternInputSchema.extend({ kbId: s1 }),
  kb_pull_patterns: PullPatternsInputSchema.extend({ kbId: s1 }),
};

const TOOL_DESC: Record<string, string> = Object.fromEntries(
  [
    "kb_list_workspaces: List workspaces accessible to the authenticated API key.",
    "kb_list_kbs: List OKF knowledge bases in a workspace or across accessible workspaces.",
    "kb_search: Pure OKF v0.3 multi-field BM25 + 1-hop typed epistemic graph search (modes: graph | bm25 | exact, optional expandHops 0|1 and includeRaw), returning trust tiers, viaEdges, epistemicAlerts, and fenced untrusted snippets.",
    "kb_read: Read exact H2 sections from an OKF wiki page, optionally including OKF sources and claim provenance.",
    "kb_read_batch: Read multiple OKF pages or H2 sections in a single token-budgeted call with deduplication and optional provenance.",
    "kb_context: Assemble a token-budgeted coding-agent context pack (packedMarkdown + matched pages, 1-hop graph neighbors, citations, and drift warnings) from a query, active files, and/or unified git diff.",
    "kb_ask: Ask a grounded question answered by the Claude Agent SDK Q&A runtime with citations.",
    "kb_ingest_source: Ingest a document, URL, Git repository, Feishu doc, or Notion page into a knowledge base.",
    "kb_compile_status: Check status of a specific compile job or recent compile jobs for a knowledge base.",
    "kb_begin: Begin a collaborative OKF wiki authoring session, snapshotting provenance and preflight claim issues.",
    "kb_submit_plan: Submit the planned OKF page graph and optional page removals for an active collaborative run.",
    "kb_next_page: Fetch the next pending planned page in an active collaborative run along with existing content and claims.",
    "kb_inspect_page_claims: Inspect grounded claims and evidence drift status for a specific OKF page.",
    "kb_submit_page: Submit an authored OKF v0.3 page and claim reconciliation operations within an active collaborative run.",
    "kb_finish: Finalize an active collaborative run: synchronize claim sources, verification, generated provenance, directory indexes, Git commit, and H2 search index.",
    "kb_propose_page: Submit a draft OKF page revision proposal with unified diff, lint report, and optional claim operations for human review and approval.",
    "kb_list_proposals: List page revision proposals for a knowledge base filtered by status (open, approved, rejected, superseded, all).",
    "kb_check_diff: Check a unified git diff or list of changed files against KB grounded claims and page sources to detect documentation drift and optionally generate a repair prompt.",
    "kb_check_duplicate: Check a candidate OKF page title, aliases, and Markdown draft against existing KB pages with createSafety (exists | probable | unknown) before writing.",
    "kb_fact_sweep: Plan or apply a tri-state fact sweep updating an authoritative page and restatement pages (optionally replacing restatements with relative links) while strictly preserving historical records.",
    "kb_list_faqs: List curated FAQ standard Q&A entries for a knowledge base with optional search filter and pagination.",
    "kb_verify_page: Stamp an OKF v0.3 human verification event (human:<id>) on a page, commit to Git, reindex, and prepend log.md.",
    "kb_migrate_v03: Migrate a knowledge base bundle to OKF v0.3 (frontmatter sources, epistemic keys, newest-first log.md, optional RFC-3986 portable links; supports dryRun).",
    "kb_share_pattern: Sanitize and anonymize a pattern page with DLP checks and optionally publish it into a target knowledge base.",
    "kb_pull_patterns: Pull sanitized, non-blocked, duplicate-safe pattern pages from a source knowledge base into a target knowledge base.",
  ].map((l) => [l.slice(0, l.indexOf(": ")), l.slice(l.indexOf(": ") + 2)]),
);
const RES_META: Record<string, string[]> = Object.fromEntries(
  [
    "kb_index|okf://kbs/{kbId}/index|text/markdown|Knowledge Base Index|Read the KB index.md or synthesized Markdown table of contents.|OKF table of contents for knowledge base ",
    "kb_page|okf://kbs/{kbId}/pages/{+path}|text/markdown|OKF Wiki Page|Read the full OKF v0.3 Markdown content of a KB page.",
    "kb_graph|okf://kbs/{kbId}/graph|application/json|Knowledge Base Link Graph|Read the OKF WikiGraph (nodes with links/backlinks and edges) for a KB.|OKF page link graph (nodes and edges) for knowledge base ",
    "kb_page_claims|okf://kbs/{kbId}/claims/{+path}|application/json|Page Grounded Claims & Drift|Read grounded claims, stale/unresolved drift issues, and preflight summary for an OKF page.",
  ].map((r) => [
    r.slice(0, r.indexOf("|")),
    r.slice(r.indexOf("|") + 1).split("|"),
  ]),
);
const CTX_PROMPTS = [
  "kb-orient-task|Orient on Coding Task|Orient on architecture, invariants, and affected modules before editing code.|task|Coding task or goal to orient on.|Comma-separated active file paths in the repository.|Orient on architecture, invariants, and affected modules via kb_context.|Orient on this coding task using the OKF Knowledge Base before making any code edits.|Task|2. Review the packed architecture summary, matched sections, 1-hop graph neighbors, and any stale/unresolved claim warnings.\n3. If deeper detail is needed on specific pages or sections, call `kb_read_batch` or read `okf://kbs/{kbId}/pages/{+path}`.\n4. Summarize the relevant modules, contracts, invariants, risks, and affected files before proposing or applying edits.",
  "kb-debug-trace|Debug & Trace Issue|Trace call paths, failure modes, and runbooks for an observed symptom.|symptom|Observed bug, error message, or runtime symptom.|Comma-separated suspected or active file paths.|Trace call paths and runbooks via kb_context and kb_read_batch.|Investigate and trace the following issue using the OKF Knowledge Base.|Symptom|2. Identify candidate call paths, failure modes, and runbooks from matched pages and 1-hop graph neighbors.\n3. Call `kb_read_batch` to fetch exact sections across the call path and related runbooks within one token-budgeted call (or inspect `okf://kbs/{kbId}/graph` for broader dependencies).\n4. Present a grounded call trace, ranked root-cause hypotheses with page/section citations, and concrete verification steps.",
  "kb-update-docs|Update OKF Documentation & Claims|Inspect affected pages and grounded claims and update OKF documentation cleanly.|summary|Summary of code or behavior changes to document.|Comma-separated changed file paths.|Inspect affected pages/claims and update OKF documentation cleanly.|Update the OKF Knowledge Base documentation and reconcile grounded claims for the following changes.|Change summary|2. For each impacted page, call `kb_inspect_page_claims` (or read `okf://kbs/{kbId}/claims/{+path}`) to review existing grounded claims and stale/unresolved evidence.\n3. Read full target pages via `okf://kbs/{kbId}/pages/{+path}` or `kb_read_batch` before editing.\n4. Run the collaborative authoring workflow (`kb_begin` -> `kb_submit_plan` -> `kb_next_page` -> `kb_submit_page` with `add`/`confirm`/`update`/`retract` claim ops -> `kb_finish`) to commit clean OKF v0.3 updates.|changedFiles|Changed files| to locate impacted pages and drift warnings.",
];

const buildCtxPrompt = (
  m: string[],
  args: Record<string, string | undefined>,
  kb0?: string,
) => {
  const query = args[m[3]!] ?? "";
  const kbId = args.kbId?.trim() || kb0;
  const files = (args[m[10] || "activeFiles"] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const ctx = Object.assign(
    { query, includeGraphNeighbors: true, includeProvenance: true },
    kbId && { kbId },
    files.length && { activeFiles: files },
  );
  return promptMsg(
    m[6]!,
    `${m[7]}\n\n${m[8]}: ${query}`,
    files.length > 0 && `${m[11] || "Active files"}: ${files.join(", ")}`,
    kbId && `Target KB: ${kbId}`,
    `\nSteps:\n1. Call \`kb_context\` with: \`${JSON.stringify(ctx)}\`${m[12] || "."}\n${m[9]}`,
  );
};

export const MCP_PROFILES = ["agent", "read", "full"] as const;
export type McpProfile = (typeof MCP_PROFILES)[number];

const pSet = (s: string) => new Set(s.split(" "));
const MCP_PROFILE_TOOLS: Record<McpProfile, ReadonlySet<string> | null> = {
  agent: pSet(
    "kb_context kb_search kb_read_batch kb_check_diff kb_check_duplicate kb_propose_page",
  ),
  read: pSet("kb_context kb_search kb_read kb_read_batch"),
  full: null,
};
function parseMcpProfile(raw?: string | null): McpProfile {
  const v = raw?.trim().toLowerCase() || "full";
  if (v === "agent" || v === "read" || v === "full") return v;
  throw badRequest(
    `Invalid MCP profile "${raw}". Allowed profiles: ${MCP_PROFILES.join(", ")}.`,
  );
}

type ToolKey = keyof typeof TOOL_SCHEMAS;
type ToolArgs<K extends ToolKey> = z.infer<(typeof TOOL_SCHEMAS)[K]>;
type OmitKb<K extends ToolKey> = Omit<ToolArgs<K>, "kbId">;
type Vars = Record<string, string | string[]>;

export function createScopedMcpServer(
  kbService: KbService,
  auth: AuthActor,
  defaultKbId?: string,
  profile: McpProfile = "full",
): McpServer {
  const server = new McpServer({ name: "okf-kb-platform", version: "0.1.0" });
  const allowed = MCP_PROFILE_TOOLS[profile];
  const s = kbService;
  const kb0 = defaultKbId;
  const kb = (id?: string) => id?.trim() || kb0 || fail("kbId is required.");
  const listKbs = (wsId?: string) =>
    s
      .listKnowledgeBases(auth, wsId)
      .then((all) => (kb0 ? all.filter((k) => k.id === kb0) : all));
  const add = <K extends ToolKey>(
    name: K,
    fn: (a: ToolArgs<K>) => Promise<unknown>,
    opt?: boolean | z.ZodType,
  ) => {
    if (allowed !== null && !allowed.has(name)) return;
    const base = TOOL_SCHEMAS[name];
    const inputSchema: z.ZodType =
      kb0 && opt ? (opt === true ? optKbOf(base) : opt) : base;
    server.registerTool(
      name,
      { description: TOOL_DESC[name], inputSchema },
      (a) => runTool(() => fn(a as ToolArgs<K>)),
    );
  };
  const skb = <K extends ToolKey>(
    name: K,
    fn: (k: string, i: OmitKb<K>) => Promise<unknown>,
  ) =>
    add(
      name,
      (a) => {
        const { kbId, ...i } = a as OmitKb<K> & { kbId?: string };
        return fn(kb(kbId), i as OmitKb<K>);
      },
      true,
    );
  const wrap = (k: string, p: Promise<unknown>) => p.then((v) => ({ [k]: v }));
  add("kb_list_workspaces", () => wrap("workspaces", s.listWorkspaces(auth)));
  add("kb_list_kbs", ({ workspaceId }) => wrap("kbs", listKbs(workspaceId)));
  add("kb_search", (a) =>
    s.search(auth, {
      ...a,
      kbId: a.kbId ?? kb0,
      expandHops: a.expandHops === 0 ? 0 : a.expandHops === 1 ? 1 : undefined,
    }),
  );
  skb("kb_read", (kbId, a) => s.readSections(auth, { ...a, kbId }));
  add(
    "kb_read_batch",
    (a) =>
      s.readBatch(auth, {
        ...a,
        items: a.items.map((i) => ({ ...i, kbId: kb(i.kbId) })),
      }),
    SCOPED_BATCH_READ,
  );
  add("kb_context", (a) =>
    s.packContext(auth, {
      ...a,
      kbId: a.kbId ?? (a.kbIds?.length ? undefined : kb0),
    }),
  );
  add("kb_ask", (a) => s.runAsk(auth, { ...a, kbId: a.kbId ?? kb0 }));
  skb("kb_ingest_source", (k, i) => wrap("source", s.ingestSource(auth, k, i)));
  add(
    "kb_compile_status",
    async ({ jobId, kbId }) =>
      jobId
        ? { job: await s.getCompileJob(auth, jobId) }
        : s
            .listCompileJobs(auth, kb(kbId))
            .then((jobs) => ({ latest: jobs[0] ?? null, jobs })),
    true,
  );
  skb("kb_begin", (kbId, a) => s.mcpBeginRun(auth, { ...a, kbId }));
  add("kb_submit_plan", (a) => s.mcpSubmitPlan(auth, a));
  add("kb_next_page", (a) => s.mcpNextPage(auth, a.sessionId));
  skb("kb_inspect_page_claims", (kbId, a) =>
    s.mcpInspectPageClaims(auth, { ...a, kbId }),
  );
  add("kb_submit_page", (a) => s.mcpSubmitPage(auth, a));
  add("kb_finish", (a) => s.mcpFinishRun(auth, a));
  skb("kb_propose_page", (k, i) => s.createProposal(auth, k, i));
  skb("kb_list_proposals", (k, { status, page = 1, pageSize = 20 }) =>
    s.listProposals(auth, k, {
      page,
      pageSize,
      offset: (page - 1) * pageSize,
      sortOrder: "desc",
      ...(status ? { status } : {}),
    }),
  );
  skb("kb_check_diff", (k, i) => s.checkDiffDrift(auth, k, i));
  skb("kb_check_duplicate", (k, i) => s.checkDuplicatePages(auth, k, i));
  skb("kb_fact_sweep", (k, i) => s.runFactSweep(auth, k, i));
  skb("kb_list_faqs", (k, i) => s.listFaqs(auth, k, i));
  skb("kb_verify_page", (k, i) => s.verifyPage(auth, k, i));
  skb("kb_migrate_v03", (k, i) => s.migrateOkfV03(auth, k, i));
  skb("kb_share_pattern", (k, i) => s.sharePattern(auth, k, i));
  skb("kb_pull_patterns", (k, i) => s.pullPatterns(auth, k, i));
  const reqKb = (v: Vars) =>
    decodeVar(v.kbId).trim() || fail("kbId is required.");
  const reqKbPath = (v: Vars) => {
    const [k, p] = [decodeVar(v.kbId).trim(), decodeVar(v.path).trim()];
    return k && p ? ([k, p] as const) : fail("kbId and path are required.");
  };
  const addRes = (name: string, read: (v: Vars) => Promise<string>) => {
    const [uri, mimeType, title, description, listPfx] = RES_META[name]!;
    const suf = uri!.slice(uri!.lastIndexOf("/") + 1);
    const lbl = `${suf[0]!.toUpperCase()}${suf.slice(1)}`;
    const list = listPfx
      ? () =>
          runResource(async () => ({
            resources: (await listKbs()).map((k) => ({
              uri: `okf://kbs/${encodeURIComponent(k.id)}/${suf}`,
              name: `${k.name} ${lbl}`,
              description:
                (name === "kb_index" ? k.description : undefined) ??
                `${listPfx}${k.name}.`,
              mimeType: mimeType!,
            })),
          }))
      : undefined;
    server.registerResource(
      name,
      new ResourceTemplate(uri!, { list }),
      { title, description, mimeType },
      (u, v) => runResource(async () => resText(u, mimeType!, await read(v))),
    );
  };
  addRes("kb_index", async (v) => {
    const kbId = reqKb(v);
    const { kb: meta } = await s.requireKbPermission(auth, kbId, "kb:read");
    try {
      return (await s.getPageContent(auth, kbId, "index.md")).page.markdown;
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 404) throw e;
      return formatFallbackIndex(meta, await s.listPages(auth, kbId));
    }
  });
  addRes(
    "kb_page",
    async (v) => (await s.getPageContent(auth, ...reqKbPath(v))).page.markdown,
  );
  addRes("kb_graph", async (v) => toJson(await s.getGraph(auth, reqKb(v))));
  addRes("kb_page_claims", async (v) => {
    const [kbId, page] = reqKbPath(v);
    const res = await s.mcpInspectPageClaims(auth, { kbId, page });
    const cnt = (k: string) => res.issues.filter((i) => i.kind === k).length;
    const summary = {
      totalClaims: res.claims.length,
      staleCount: cnt("stale"),
      unresolvedCount: cnt("unresolved"),
      hasDrift: res.issues.length > 0,
    };
    return toJson({ ...res, summary });
  });
  const kbOf = (id?: string) => id?.trim() || kb0;
  for (const row of CTX_PROMPTS) {
    const m = row.split("|");
    const argsSchema = {
      [m[3]!]: s1.describe(m[4]!),
      [m[10] || "activeFiles"]: optDesc(m[5]!),
      kbId: kbIdArg,
    };
    server.registerPrompt(
      m[0]!,
      { title: m[1], description: m[2], argsSchema },
      (a) => buildCtxPrompt(m, a, kb0),
    );
  }
  const diffArgs = {
    diff: s1.describe("Unified git diff to review."),
    kbId: kbIdArg,
  };
  server.registerPrompt(
    "kb-review-diff",
    {
      title: "Review Diff Against Knowledge Base",
      description:
        "Review a git diff for architectural drift, contract violations, and stale documentation.",
      argsSchema: diffArgs,
    },
    ({ diff, kbId }) => {
      const k = kbOf(kbId);
      const hint = k ? `, "kbId": ${JSON.stringify(k)}` : "";
      return promptMsg(
        "Review a git diff for architectural drift, contract violations, and stale docs.",
        "Review the following unified git diff against the OKF Knowledge Base for architectural drift, contract violations, and stale documentation.",
        k && `Target KB: ${k}`,
        `\nSteps:\n1. Call \`kb_context\` with \`gitDiff\` set to the diff below (\`{ "gitDiff": "<diff>", "includeGraphNeighbors": true, "includeProvenance": true${hint} }\`).\n2. Compare the diff against documented architecture, invariants, API contracts, and grounded claims.\n3. For any impacted page with warnings, inspect \`okf://kbs/{kbId}/claims/{+path}\` or call \`kb_inspect_page_claims\`.\n4. Report findings grouped into: (a) Contract / invariant violations, (b) Architectural drift & edge cases, (c) Documentation pages and claims that need updating.\n\n\`\`\`diff\n${diff}\n\`\`\``,
      );
    },
  );
  const distillArgs = {
    kbId: kbIdArg,
    topic: optDesc("Primary topic or subsystem covered in this session."),
    findingsSummary: optDesc(
      "Concise summary of verified engineering findings, decisions, or root causes to distill.",
    ),
  };
  server.registerPrompt(
    "okf_distill_session",
    {
      title: "Distill Session Findings into OKF",
      description:
        "Distill verified engineering findings into OKF knowledge base proposals with duplicate guard, contradiction/fact-sweep check, and DLP hygiene.",
      argsSchema: distillArgs,
    },
    (args) => {
      const k = kbOf(args.kbId);
      const topic = args.topic?.trim();
      const summary = args.findingsSummary?.trim();
      const kf = k ? { kbId: k } : {};
      return promptMsg(
        "Distill session findings through duplicate guard, contradiction/fact-sweep check, DLP hygiene, and kb_propose_page.",
        "Distill the verified engineering findings from this session into clean OKF v0.3 knowledge base proposals.",
        k && `Target KB: ${k}`,
        topic && `Topic: ${topic}`,
        summary && `Findings Summary: ${summary}`,
        `\nWorkflow:\n1. **Duplicate Guard**: Call \`kb_check_duplicate\` with ${JSON.stringify({ ...kf, title: topic || "<candidate title>", markdown: "<draft markdown>" })} before creating any new page. If strong duplicate candidates exist, update the existing canonical page instead of fragmenting the wiki.\n2. **Contradiction & Fact-Sweep Check**: Call \`kb_context\` (or \`kb_search\`) to inspect existing claims, epistemic alerts (\`supersedes\`/\`contradicts\`), and deprecated pages. If a core fact changed across multiple pages, run \`kb_fact_sweep\` in dry-run mode (\`applyAsProposals: false\`) first, inspect authoritative vs. restatement edits and preserved historical pages, then re-run with \`applyAsProposals: true\` if appropriate. Set \`supersedes\`/\`contradicts\`/\`superseded_by\` frontmatter when superseding outdated docs.\n3. **DLP & Lint Hygiene**: Ensure the draft contains zero secrets, API keys, tokens, local workstation paths (\`/Users/...\`, \`/home/...\`), private Google Docs URLs, invisible/bidi Unicode characters, escaped-pipe wikilinks inside Markdown tables, broken relative links, or malformed Mermaid blocks.\n4. **Submit Proposal**: Call \`kb_propose_page\` with ${JSON.stringify({ ...kf, path: "<target.md>", markdown: "<final OKF v0.3 markdown>", summary: "<concise change summary>", blockOnDlp: true })} (plus \`claimOps\` when grounding code claims) for human review.`,
      );
    },
  );
  return server;
}

export function createMcpRequestHandler(kbService: KbService) {
  return async (c: Context<{ Variables: AppVariables }>): Promise<Response> => {
    const actor = c.get("principal") ?? c.get("auth");
    const req = c.req;
    const kbId =
      req.query("kbId")?.trim() ||
      req.header("x-okf-kb-id")?.trim() ||
      undefined;
    const profile = parseMcpProfile(
      req.query("profile") ?? req.header("x-okf-mcp-profile"),
    );
    if (kbId) await kbService.requireKbPermission(actor, kbId, "kb:read");
    const server = createScopedMcpServer(kbService, actor, kbId, profile);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    const close = async () => {
      await transport.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    };
    try {
      const res = await transport.handleRequest(req.raw);
      const ct = res.headers.get("content-type") ?? "";
      if (ct.includes("text/event-stream")) {
        transport.onclose = () => {
          void server.close().catch(() => undefined);
        };
      } else await close();
      return res;
    } catch (error) {
      await close();
      throw error;
    }
  };
}
