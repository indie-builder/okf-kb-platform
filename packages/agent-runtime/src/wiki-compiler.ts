import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  createWikiPageWorkerMcpServer,
  createWikiPlannerMcpServer,
  normalizeWikiPagePath,
  WIKI_PLANNER_ALLOWED_TOOLS,
  WIKI_WORKER_ALLOWED_TOOLS,
} from "./mcp-tools.js";
import type {
  CompiledPageOutcome,
  CompileKnowledgeBaseOptions,
  CompileKnowledgeBaseResult,
  PlannedPage,
  ProposedClaim,
  SourceDescriptor,
  WikiCompileProgress,
  WikiCompilerMode,
  WikiPlan,
} from "./types.js";

export type WikiCompilerRunOptions = CompileKnowledgeBaseOptions & {
  compileMode?: "full" | "incremental";
  force?: boolean;
  targetSourceIds?: string[];
  changedSourceIds?: string[];
  driftPages?: string[];
  driftSummary?: string[];
  protectedVerifiedPages?: string[];
  existingPageTitles?: Record<string, string>;
};

function resolveCompilerMode(
  options: WikiCompilerRunOptions,
): WikiCompilerMode {
  if (options.mode === "fallback") {
    return "template-fallback";
  }
  if (options.mode === "claude-agent-sdk") {
    return "claude-agent-sdk";
  }
  const apiKey = options.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY;
  return apiKey && apiKey.trim().length > 0
    ? "claude-agent-sdk"
    : "template-fallback";
}

async function emitProgress(
  options: CompileKnowledgeBaseOptions,
  progress: WikiCompileProgress,
): Promise<void> {
  await options.onProgress?.(progress);
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  });

  await Promise.all(runners);
  return results;
}

function matchesSourceIdSet(
  sourceId: string,
  targetSet: ReadonlySet<string>,
): boolean {
  if (targetSet.has(sourceId)) return true;
  const separatorIndex = sourceId.indexOf("::");
  if (separatorIndex > 0) {
    return targetSet.has(sourceId.slice(0, separatorIndex));
  }
  return false;
}

function buildPlannerSystemPrompt(
  options: WikiCompilerRunOptions,
  protectedPages: ReadonlySet<string>,
): string {
  const maxPages = options.maxPages ?? 12;
  const isIncremental = options.compileMode === "incremental";
  return [
    "You are an Open Knowledge Format (OKF v0.3) Knowledge Base Architect.",
    "Inspect available sources using list_sources and read_source, and inspect existing wiki pages using list_existing_pages and read_page.",
    "For Git repository sources (especially large repositories), use list_repo_files to discover the directory structure and read_repo_file (with line ranges) to inspect key files on demand instead of reading huge concatenated source blobs.",
    isIncremental
      ? `This is an INCREMENTAL compilation run (at most ${maxPages} pages). Plan ONLY pages affected by new/changed sources or claim drift issues; omit untouched pages so they remain intact.`
      : "Design a clean, non-overlapping concept graph of Markdown pages (at most " +
        `${maxPages} pages) that always includes quickstart.md as the top-level orientation-guide.`,
    "Organize topic pages under concise category folders such as architecture/, concepts/, workflows/, guides/, or topics/.",
    "Assign every planned page concrete seedSourceIds and relatedPages for cross-linking.",
    "You are strictly read-only over pages. Call submit_plan exactly once when your plan is ready.",
    ...(protectedPages.size > 0
      ? [
          `Do NOT plan or overwrite these human-verified pages: ${[...protectedPages].join(", ")}.`,
        ]
      : []),
    ...(options.language
      ? [`Author all titles and summaries in language: ${options.language}.`]
      : []),
    ...(options.instructions
      ? [`Additional project instructions:\n${options.instructions}`]
      : []),
  ].join("\n");
}

function buildWorkerSystemPrompt(
  options: CompileKnowledgeBaseOptions,
  page: PlannedPage,
  allPages: readonly PlannedPage[],
): string {
  const siblingList = allPages
    .filter((candidate) => candidate.path !== page.path)
    .map((candidate) => `- ${candidate.path} (${candidate.title})`)
    .join("\n");

  return [
    "You are an OKF v0.3 Wiki Page Author working in a strict single-page sandbox.",
    `Your ONLY writable page path is: ${page.path}`,
    "Workflow:",
    "1. Call inspect_claims for your assigned page to review any existing claims.",
    "2. Read relevant ingested sources with read_source (and any related wiki pages with read_page). For Git repositories, use list_repo_files and read_repo_file with line ranges on demand instead of reading huge concatenated repository blobs.",
    "3. Author complete OKF v0.3 Markdown and save it via write_page with path strictly equal to your assigned path.",
    "4. If write_page returns lintWarnings (e.g. invalid_mermaid, dlp_leak, broken_link, table_escaped_pipe), fix all reported warnings and re-run write_page before calling submit_page.",
    "5. Submit grounded claims via submit_page.",
    "",
    "OKF v0.3 Markdown requirements:",
    "- Begin with YAML frontmatter containing: type, title, description, and tags (YAML list).",
    "- Use clear H1/H2 structure and concise, verifiable technical prose.",
    "- Include relative Markdown links to related concept pages.",
    "- Every substantive factual claim submitted via submit_page MUST cite concrete evidence URIs:",
    "  * Use `doc://<sourceId>#L<start>-L<end>` (or `doc://<sourceId>#page-<n>`) for document, upload, URL, Feishu, or Notion sources.",
    "  * Use `repo://<path>#L<start>-L<end>` for Git repository source files.",
    ...(siblingList ? ["", "Other pages in this wiki plan:", siblingList] : []),
    ...(options.language
      ? ["", `Write page content in language: ${options.language}.`]
      : []),
    ...(options.instructions
      ? ["", `Additional instructions:\n${options.instructions}`]
      : []),
  ].join("\n");
}

function ensureQuickstartInPlan(
  plan: WikiPlan,
  options: CompileKnowledgeBaseOptions,
  sources: readonly SourceDescriptor[],
): { plan: WikiPlan; changed: boolean } {
  const hasQuickstart = plan.pages.some(
    (page) => page.path === "quickstart.md",
  );
  if (hasQuickstart) {
    return { plan, changed: false };
  }

  const quickstart: PlannedPage = {
    path: "quickstart.md",
    title: `${options.kbName} Quickstart`,
    type: "orientation-guide",
    purpose: `Top-level orientation guide and navigation map for ${options.kbName}.`,
    seedSourceIds: sources.map((source) => source.id),
    relatedPages: plan.pages.map((page) => page.path),
  };

  return {
    plan: {
      summary: plan.summary,
      pages: [quickstart, ...plan.pages],
    },
    changed: true,
  };
}

class AdaptiveConcurrencyGate {
  private readonly maxConcurrency: number;
  private currentConcurrency: number;
  private activeCount = 0;
  private consecutiveSuccesses = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(maxConcurrency: number) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
    this.currentConcurrency = this.maxConcurrency;
  }

  async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw new Error("Compilation aborted");
    }
    if (this.activeCount < this.currentConcurrency) {
      this.activeCount += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const idx = this.waiters.indexOf(wake);
        if (idx >= 0) {
          this.waiters.splice(idx, 1);
        }
        reject(new Error("Compilation aborted"));
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.waiters.push(wake);
    });
  }

  release(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    this.drainWaiters();
  }

  recordRateLimit(): void {
    this.consecutiveSuccesses = 0;
    this.currentConcurrency = 1;
  }

  recordSuccess(): void {
    this.consecutiveSuccesses += 1;
    if (
      this.currentConcurrency < this.maxConcurrency &&
      this.consecutiveSuccesses >= 2
    ) {
      this.currentConcurrency += 1;
      this.consecutiveSuccesses = 0;
      this.drainWaiters();
    }
  }

  private drainWaiters(): void {
    while (
      this.activeCount < this.currentConcurrency &&
      this.waiters.length > 0
    ) {
      const next = this.waiters.shift();
      if (next) {
        this.activeCount += 1;
        next();
      }
    }
  }
}

function getErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRateLimitOrOverloadError(error: unknown): boolean {
  const msg = getErrorText(error).toLowerCase();
  return (
    /\b429\b/u.test(msg) ||
    /rate[_ -]?limit/u.test(msg) ||
    msg.includes("too many requests") ||
    msg.includes("overloaded") ||
    /\b529\b/u.test(msg)
  );
}

function isTransientSdkError(error: unknown): boolean {
  const msg = getErrorText(error).toLowerCase();
  return (
    /\b50[234]\b/u.test(msg) ||
    msg.includes("service unavailable") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("epipe") ||
    msg.includes("socket hang up") ||
    msg.includes("stream reset") ||
    msg.includes("connection reset") ||
    msg.includes("network error") ||
    msg.includes("fetch failed")
  );
}

function extractRetryAfterMs(error: unknown): number | null {
  const msg = getErrorText(error);
  const match =
    /retry[-_ ]after\s*[:=]\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/iu.exec(
      msg,
    );
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] ?? "s").toLowerCase();
  const rawMs = unit === "ms" ? Math.ceil(value) : Math.ceil(value * 1000);
  return Math.min(120_000, rawMs);
}

async function sleepAbortable(
  delayMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (delayMs <= 0) return;
  if (signal?.aborted) {
    throw new Error("Compilation aborted");
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Compilation aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

async function consumeSdkQuery(
  prompt: string,
  sdkOptions: Parameters<typeof query>[0]["options"],
): Promise<string> {
  let finalText = "";
  for await (const message of query({ prompt, options: sdkOptions })) {
    if (message.type === "result") {
      if (message.subtype === "success") {
        if (message.is_error) {
          throw new Error(
            message.result || "Claude Agent SDK execution failed",
          );
        }
        finalText = message.result;
      } else {
        throw new Error(
          message.errors.join("; ") ||
            `Claude Agent SDK execution ended with ${message.subtype}`,
        );
      }
    }
  }
  return finalText;
}

async function consumeSdkQueryWithRetry(
  prompt: string,
  sdkOptions: Parameters<typeof query>[0]["options"],
  retryConfig: {
    maxRetries: number;
    baseRetryDelayMs: number;
    signal?: AbortSignal;
  },
  gate: AdaptiveConcurrencyGate,
): Promise<string> {
  let attempt = 0;
  for (;;) {
    await gate.acquire(retryConfig.signal);
    try {
      const result = await consumeSdkQuery(prompt, sdkOptions);
      gate.recordSuccess();
      gate.release();
      return result;
    } catch (error) {
      const rateLimited = isRateLimitOrOverloadError(error);
      if (rateLimited) {
        gate.recordRateLimit();
      }
      gate.release();

      const canRetry =
        attempt < retryConfig.maxRetries &&
        !retryConfig.signal?.aborted &&
        (rateLimited || isTransientSdkError(error));
      if (!canRetry) {
        throw error;
      }

      const retryAfterMs = extractRetryAfterMs(error);
      const expDelay = retryConfig.baseRetryDelayMs * 2 ** attempt;
      const baseDelay = retryAfterMs !== null ? retryAfterMs : expDelay;
      const jitter = Math.floor(
        Math.random() * Math.max(50, Math.floor(baseDelay * 0.25)),
      );
      attempt += 1;
      await sleepAbortable(baseDelay + jitter, retryConfig.signal);
    }
  }
}

function normalizeInitialPlan(initialPlan: WikiPlan): WikiPlan {
  return {
    summary: initialPlan.summary,
    pages: initialPlan.pages.map((page) => ({
      ...page,
      path: normalizeWikiPagePath(page.path),
      relatedPages: page.relatedPages?.map(normalizeWikiPagePath),
    })),
  };
}

async function compileWithClaudeSdk(
  options: WikiCompilerRunOptions,
): Promise<CompileKnowledgeBaseResult> {
  const mode: WikiCompilerMode = "claude-agent-sdk";
  const env = options.anthropicApiKey
    ? { ...process.env, ANTHROPIC_API_KEY: options.anthropicApiKey }
    : undefined;
  const maxConcurrency = Math.max(1, options.concurrency ?? 3);
  const gate = new AdaptiveConcurrencyGate(maxConcurrency);
  const retryConfig = {
    maxRetries: Math.max(0, options.maxRetries ?? 3),
    baseRetryDelayMs: Math.max(100, options.baseRetryDelayMs ?? 1500),
    signal: options.abortController?.signal,
  };
  const preCompletedSet = new Set(
    (options.completedPagePaths ?? []).map(normalizeWikiPagePath),
  );

  let plan: WikiPlan;

  if (options.initialPlan) {
    plan = normalizeInitialPlan(options.initialPlan);
  } else {
    await emitProgress(options, {
      phase: "planning",
      mode,
      message: `Planning OKF wiki structure for ${options.kbName}`,
    });

    const sources = await options.ports.listSources();
    const existingPages = (await options.ports.listExistingPages()).map(
      normalizeWikiPagePath,
    );
    const existingSet = new Set(existingPages);
    const isIncremental =
      options.compileMode === "incremental" && existingPages.length > 0;
    const protectedPages = options.force
      ? new Set<string>()
      : new Set(
          (options.protectedVerifiedPages ?? []).map(normalizeWikiPagePath),
        );

    let submittedPlan: WikiPlan | null = null;

    const plannerServer = createWikiPlannerMcpServer(options.ports, {
      onPlanSubmitted: (planned) => {
        submittedPlan = planned;
      },
    });

    const plannerPrompt = [
      `Knowledge base name: ${options.kbName}`,
      ...(options.kbDescription
        ? [`Description: ${options.kbDescription}`]
        : []),
      ...(options.kbMode ? [`Knowledge base mode: ${options.kbMode}`] : []),
      `Compile mode: ${isIncremental ? "incremental" : "full"}`,
      `Ingested source count: ${sources.length}`,
      `Existing page count: ${existingPages.length}`,
      ...(options.targetSourceIds && options.targetSourceIds.length > 0
        ? [`Target source IDs: ${options.targetSourceIds.join(", ")}`]
        : []),
      ...(options.changedSourceIds && options.changedSourceIds.length > 0
        ? [`Changed/new source IDs: ${options.changedSourceIds.join(", ")}`]
        : []),
      ...(options.driftPages && options.driftPages.length > 0
        ? [`Pages with claim drift: ${options.driftPages.join(", ")}`]
        : []),
      ...(options.driftSummary && options.driftSummary.length > 0
        ? [
            `Drift issues:\n${options.driftSummary
              .slice(0, 20)
              .map((line) => `- ${line}`)
              .join("\n")}`,
          ]
        : []),
      ...(protectedPages.size > 0
        ? [
            `Protected human-verified pages (do not overwrite): ${[...protectedPages].join(", ")}`,
          ]
        : []),
      "Inspect the sources and existing pages, then call submit_plan with the finalized wiki plan.",
    ].join("\n");

    await consumeSdkQueryWithRetry(
      plannerPrompt,
      {
        mcpServers: {
          "okf-wiki-planner": plannerServer,
        },
        tools: [],
        allowedTools: [...WIKI_PLANNER_ALLOWED_TOOLS],
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
        strictMcpConfig: true,
        persistSession: false,
        settingSources: [],
        maxTurns: options.plannerMaxTurns ?? 12,
        systemPrompt: buildPlannerSystemPrompt(options, protectedPages),
        ...(options.model ? { model: options.model } : {}),
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.abortController
          ? { abortController: options.abortController }
          : {}),
        ...(env ? { env } : {}),
      },
      retryConfig,
      gate,
    );

    if (!submittedPlan) {
      throw new Error(
        "Wiki planner agent finished without calling submit_plan",
      );
    }

    const rawPlan = submittedPlan as WikiPlan;
    const filteredPages = rawPlan.pages.filter(
      (page) => !protectedPages.has(normalizeWikiPagePath(page.path)),
    );
    const basePlan: WikiPlan = {
      summary: rawPlan.summary,
      pages: filteredPages,
    };
    const shouldEnsureQuickstart =
      (!isIncremental || !existingSet.has("quickstart.md")) &&
      !protectedPages.has("quickstart.md");
    const ensured = shouldEnsureQuickstart
      ? ensureQuickstartInPlan(basePlan, options, sources)
      : {
          plan: basePlan,
          changed: filteredPages.length !== rawPlan.pages.length,
        };
    plan = ensured.plan;
    if (ensured.changed || filteredPages.length !== rawPlan.pages.length) {
      await options.ports.submitPlan(plan);
    }
    await options.onPlanCreated?.(plan);
  }

  if (plan.pages.length === 0) {
    await emitProgress(options, {
      phase: "complete",
      mode,
      totalPages: 0,
      completedPages: 0,
      message: "Incremental compile skipped: no affected unprotected pages",
    });
    return {
      mode,
      plan,
      pages: [],
      completedCount: 0,
      failedCount: 0,
    };
  }

  const totalPages = plan.pages.length;
  const preCompletedOutcomes: CompiledPageOutcome[] = plan.pages
    .filter((page) => preCompletedSet.has(page.path))
    .map((page) => ({
      path: page.path,
      title: page.title,
      status: "completed" as const,
      claimsSubmitted: 0,
    }));
  let completedPages = preCompletedOutcomes.length;

  await emitProgress(options, {
    phase: "generating",
    mode,
    totalPages,
    completedPages,
    message:
      completedPages > 0
        ? `Resuming compilation (${completedPages}/${totalPages} already completed)`
        : `Generating ${totalPages} OKF page(s) with bounded concurrency`,
  });

  const executeWorker = async (
    page: PlannedPage,
  ): Promise<CompiledPageOutcome> => {
    let pageWritten = false;
    let pageSubmitted = false;
    let claimsSubmitted = 0;

    const workerServer = createWikiPageWorkerMcpServer(
      options.ports,
      page.path,
      {
        onPageWritten: () => {
          pageWritten = true;
        },
        onPageSubmitted: (input) => {
          pageSubmitted = true;
          claimsSubmitted =
            (input.claims?.length ?? 0) +
            (input.confirmedClaimIds?.length ?? 0);
        },
      },
    );

    const workerPrompt = [
      `Assigned page path: ${page.path}`,
      `Page title: ${page.title}`,
      `OKF type: ${page.type ?? (page.path === "quickstart.md" ? "orientation-guide" : "concept")}`,
      `Purpose: ${page.purpose}`,
      ...(page.seedSourceIds && page.seedSourceIds.length > 0
        ? [`Seed source IDs: ${page.seedSourceIds.join(", ")}`]
        : []),
      ...(page.relatedPages && page.relatedPages.length > 0
        ? [`Related pages to cross-link: ${page.relatedPages.join(", ")}`]
        : []),
      ...(page.instructions && page.instructions.length > 0
        ? [
            `Page instructions:\n${page.instructions.map((item) => `- ${item}`).join("\n")}`,
          ]
        : []),
      "Read the relevant sources, inspect existing claims, write the OKF v0.3 page via write_page, and finalize via submit_page.",
    ].join("\n");

    let outcome: CompiledPageOutcome;
    try {
      await consumeSdkQueryWithRetry(
        workerPrompt,
        {
          mcpServers: {
            "okf-wiki-worker": workerServer,
          },
          tools: [],
          allowedTools: [...WIKI_WORKER_ALLOWED_TOOLS],
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
          strictMcpConfig: true,
          persistSession: false,
          settingSources: [],
          maxTurns: options.workerMaxTurns ?? 15,
          systemPrompt: buildWorkerSystemPrompt(options, page, plan.pages),
          ...(options.model ? { model: options.model } : {}),
          ...(options.cwd ? { cwd: options.cwd } : {}),
          ...(options.abortController
            ? { abortController: options.abortController }
            : {}),
          ...(env ? { env } : {}),
        },
        retryConfig,
        gate,
      );

      if (!pageWritten) {
        throw new Error(`Worker finished without writing ${page.path}`);
      }

      if (!pageSubmitted) {
        await options.ports.submitPage({
          path: page.path,
          summary: `Generated ${page.title}`,
          claims: [],
        });
      }

      completedPages += 1;
      await emitProgress(options, {
        phase: "generating",
        mode,
        totalPages,
        completedPages,
        currentPage: page.path,
        message: `Completed ${page.path} (${completedPages}/${totalPages})`,
      });

      outcome = {
        path: page.path,
        title: page.title,
        status: "completed",
        claimsSubmitted,
      };
    } catch (error) {
      const errorMessage = getErrorText(error);
      completedPages += 1;
      await emitProgress(options, {
        phase: "generating",
        mode,
        totalPages,
        completedPages,
        currentPage: page.path,
        message: `Failed ${page.path}: ${errorMessage}`,
      });
      outcome = {
        path: page.path,
        title: page.title,
        status: "failed",
        claimsSubmitted,
        error: errorMessage,
      };
    }

    await options.onPageCompleted?.(outcome);
    return outcome;
  };

  const topicPages = plan.pages.filter(
    (page) => page.path !== "quickstart.md" && !preCompletedSet.has(page.path),
  );
  const quickstartPages = plan.pages.filter(
    (page) => page.path === "quickstart.md" && !preCompletedSet.has(page.path),
  );

  const topicOutcomes = await runWithConcurrency(
    topicPages,
    maxConcurrency,
    executeWorker,
  );

  const quickstartOutcomes: CompiledPageOutcome[] = [];
  for (const page of quickstartPages) {
    quickstartOutcomes.push(await executeWorker(page));
  }

  const outcomeByPath = new Map(
    [...preCompletedOutcomes, ...topicOutcomes, ...quickstartOutcomes].map(
      (outcome) => [outcome.path, outcome],
    ),
  );
  const orderedOutcomes = plan.pages.map(
    (page) =>
      outcomeByPath.get(page.path) ?? {
        path: page.path,
        title: page.title,
        status: "failed" as const,
        claimsSubmitted: 0,
        error: "Page was not executed",
      },
  );

  await emitProgress(options, {
    phase: "finalizing",
    mode,
    totalPages,
    completedPages: totalPages,
    message: "Finalizing compiled knowledge base",
  });

  const completedCount = orderedOutcomes.filter(
    (item) => item.status === "completed",
  ).length;
  const failedCount = orderedOutcomes.length - completedCount;

  await emitProgress(options, {
    phase: "complete",
    mode,
    totalPages,
    completedPages: completedCount,
    message: `Compiled ${completedCount}/${totalPages} page(s) using Claude Agent SDK`,
  });

  return {
    mode,
    plan,
    pages: orderedOutcomes,
    completedCount,
    failedCount,
  };
}

function slugifySegment(value: string, fallback: string): string {
  const ascii = value
    .toLowerCase()
    .replace(/\.[a-z0-9]{1,8}$/iu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  if (ascii.length >= 2) {
    return ascii;
  }
  const fallbackSlug = fallback
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  return fallbackSlug || "topic";
}

function formatEvidenceUri(
  source: SourceDescriptor,
  startLine: number,
  endLine: number,
): string {
  const safeStart = Math.max(1, startLine);
  const safeEnd = Math.max(safeStart, endLine);
  if (source.kind === "git" && source.path) {
    const cleanRepoPath = normalizeWikiPagePath(source.path);
    return `repo://${cleanRepoPath}#L${safeStart}-L${safeEnd}`;
  }
  return `doc://${source.id}#L${safeStart}-L${safeEnd}`;
}

function relativeMarkdownLink(fromPage: string, toPage: string): string {
  const fromDir = path.posix.dirname(fromPage);
  const relative = path.posix.relative(fromDir === "." ? "" : fromDir, toPage);
  return relative.startsWith(".") ? relative : `./${relative}`;
}

function yamlString(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/gu, " ").trim());
}

function buildOkfFrontmatter(input: {
  type: string;
  title: string;
  description: string;
  tags: string[];
}): string {
  const uniqueTags = Array.from(
    new Set(
      input.tags
        .map((tag) =>
          tag
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_-]+/gu, "-")
            .replace(/^-+|-+$/gu, ""),
        )
        .filter((tag) => tag.length > 0),
    ),
  ).slice(0, 8);

  const renderedTags =
    uniqueTags.length > 0
      ? `[${uniqueTags.map((tag) => yamlString(tag)).join(", ")}]`
      : "[]";

  return [
    "---",
    `type: ${yamlString(input.type)}`,
    `title: ${yamlString(input.title)}`,
    `description: ${yamlString(input.description)}`,
    `tags: ${renderedTags}`,
    "---",
  ].join("\n");
}

interface ExtractedSection {
  heading: string;
  startLine: number;
  endLine: number;
  body: string;
}

function extractSourceSections(
  rawContent: string,
  fallbackHeading: string,
): ExtractedSection[] {
  const lines = rawContent.split(/\r?\n/u);
  const sections: ExtractedSection[] = [];
  let currentHeading = fallbackHeading;
  let currentStart = 1;
  let buffer: string[] = [];

  const flush = (endLine: number) => {
    const body = buffer.join("\n").trim();
    if (body.length > 0) {
      sections.push({
        heading: currentHeading,
        startLine: currentStart,
        endLine: Math.max(currentStart, endLine),
        body,
      });
    }
    buffer = [];
  };

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const headingMatch = /^(#{1,3})\s+(.+?)\s*$/u.exec(line);
    if (headingMatch) {
      flush(lineNumber - 1);
      currentHeading = headingMatch[2].trim();
      currentStart = lineNumber;
      return;
    }
    buffer.push(line);
  });

  flush(lines.length);

  if (sections.length === 0) {
    const fallbackBody =
      rawContent.trim() || "Source contains no extracted text content.";
    return [
      {
        heading: fallbackHeading,
        startLine: 1,
        endLine: Math.max(1, lines.length),
        body: fallbackBody,
      },
    ];
  }

  return sections.slice(0, 6);
}

function summarizeParagraph(text: string, maxChars: number): string {
  const singleLine = text
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/^[-*+]\s+/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (singleLine.length <= maxChars) {
    return singleLine;
  }
  return `${singleLine.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function deriveClaimsFromSections(
  source: SourceDescriptor,
  sections: readonly ExtractedSection[],
): ProposedClaim[] {
  return sections
    .flatMap((section): ProposedClaim[] => {
      const summary = summarizeParagraph(section.body, 220);
      if (!summary) {
        return [];
      }
      return [
        {
          statement: `${source.title} (${section.heading}): ${summary}`,
          evidence: [
            {
              resource: formatEvidenceUri(
                source,
                section.startLine,
                section.endLine,
              ),
              excerpt: summarizeParagraph(section.body, 160),
            },
          ],
        },
      ];
    })
    .slice(0, 5);
}

async function compileWithTemplateFallback(
  options: WikiCompilerRunOptions,
): Promise<CompileKnowledgeBaseResult> {
  const mode: WikiCompilerMode = "template-fallback";
  const preCompletedSet = new Set(
    (options.completedPagePaths ?? []).map(normalizeWikiPagePath),
  );

  const sources = await options.ports.listSources();
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const existingPages = (await options.ports.listExistingPages()).map(
    normalizeWikiPagePath,
  );
  const existingSet = new Set(existingPages);
  const isIncremental =
    options.compileMode === "incremental" && existingPages.length > 0;
  const maxTopicPages = Math.max(0, (options.maxPages ?? 25) - 1);
  const candidateSources = sources.slice(0, maxTopicPages);

  let plan: WikiPlan;
  let topicEntries: Array<{ source: SourceDescriptor; planned: PlannedPage }>;
  let allTopicEntries: Array<{
    source: SourceDescriptor;
    planned: PlannedPage;
  }>;
  let quickstartPlan: PlannedPage | undefined;

  if (options.initialPlan) {
    plan = normalizeInitialPlan(options.initialPlan);
    quickstartPlan = plan.pages.find((page) => page.path === "quickstart.md");
    const resolvedEntries = plan.pages
      .filter((page) => page.path !== "quickstart.md")
      .flatMap((planned) => {
        const matchedSource =
          planned.seedSourceIds
            ?.map((id) => sourceById.get(id))
            .find((item): item is SourceDescriptor => item !== undefined) ??
          sources[0];
        return matchedSource ? [{ source: matchedSource, planned }] : [];
      });
    allTopicEntries = resolvedEntries;
    topicEntries = resolvedEntries;
  } else {
    await emitProgress(options, {
      phase: "planning",
      mode,
      message: `Building deterministic OKF plan for ${options.kbName}`,
    });

    const protectedPages = options.force
      ? new Set<string>()
      : new Set(
          (options.protectedVerifiedPages ?? []).map(normalizeWikiPagePath),
        );
    const targetSourceSet = new Set(options.targetSourceIds ?? []);
    const changedSourceSet = new Set(options.changedSourceIds ?? []);
    const driftPageSet = new Set(
      (options.driftPages ?? []).map(normalizeWikiPagePath),
    );
    const usedPaths = new Set<string>(["quickstart.md"]);

    allTopicEntries = candidateSources.map((source, index) => {
      const folder = source.kind === "git" ? "code" : "topics";
      const baseSlug = slugifySegment(
        source.title || source.path || source.id,
        `source-${index + 1}`,
      );
      let candidate = `${folder}/${baseSlug}.md`;
      let suffix = 2;
      while (usedPaths.has(candidate)) {
        candidate = `${folder}/${baseSlug}-${suffix}.md`;
        suffix += 1;
      }
      usedPaths.add(candidate);

      const planned: PlannedPage = {
        path: candidate,
        title: source.title || baseSlug,
        type: source.kind === "git" ? "reference" : "concept",
        purpose: `Synthesize grounded OKF documentation from source ${source.title || source.id}.`,
        seedSourceIds: [source.id],
        relatedPages: ["quickstart.md"],
      };
      return { source, planned };
    });

    const allTopicPaths = allTopicEntries.map((entry) => entry.planned.path);
    allTopicEntries.forEach((entry, index) => {
      const peerPaths = allTopicPaths
        .filter((candidate, candidateIndex) => candidateIndex !== index)
        .slice(0, 4);
      entry.planned.relatedPages = ["quickstart.md", ...peerPaths];
    });

    topicEntries = allTopicEntries.filter(({ source, planned }) => {
      if (protectedPages.has(planned.path)) return false;
      if (targetSourceSet.size > 0) {
        return (
          matchesSourceIdSet(source.id, targetSourceSet) ||
          driftPageSet.has(planned.path)
        );
      }
      if (isIncremental) {
        return (
          matchesSourceIdSet(source.id, changedSourceSet) ||
          driftPageSet.has(planned.path) ||
          !existingSet.has(planned.path)
        );
      }
      return true;
    });

    const selectedSources = topicEntries.map((entry) => entry.source);
    const includeQuickstart =
      !protectedPages.has("quickstart.md") &&
      (!isIncremental ||
        topicEntries.length > 0 ||
        driftPageSet.has("quickstart.md") ||
        !existingSet.has("quickstart.md"));

    quickstartPlan = includeQuickstart
      ? {
          path: "quickstart.md",
          title: `${options.kbName} Quickstart`,
          type: "orientation-guide",
          purpose: `Orientation guide and knowledge map for ${options.kbName}.`,
          seedSourceIds: candidateSources.map((source) => source.id),
          relatedPages: Array.from(
            new Set([
              ...allTopicPaths,
              ...existingPages.filter((p) => p !== "quickstart.md"),
            ]),
          ),
        }
      : undefined;

    const plannedPages = [
      ...(quickstartPlan ? [quickstartPlan] : []),
      ...topicEntries.map((entry) => entry.planned),
    ];

    plan = {
      summary: isIncremental
        ? `Deterministic incremental OKF v0.3 wiki plan updating ${plannedPages.length} affected page(s).`
        : `Deterministic OKF v0.3 wiki plan covering ${selectedSources.length} source(s) across ${plannedPages.length} page(s).`,
      pages: plannedPages,
    };

    await options.ports.submitPlan(plan);
    await options.onPlanCreated?.(plan);
  }

  if (plan.pages.length === 0) {
    await emitProgress(options, {
      phase: "complete",
      mode,
      totalPages: 0,
      completedPages: 0,
      message: "Incremental compile skipped: no affected unprotected pages",
    });
    return {
      mode,
      plan,
      pages: [],
      completedCount: 0,
      failedCount: 0,
    };
  }

  const totalPages = plan.pages.length;
  const preCompletedOutcomes: CompiledPageOutcome[] = plan.pages
    .filter((page) => preCompletedSet.has(page.path))
    .map((page) => ({
      path: page.path,
      title: page.title,
      status: "completed" as const,
      claimsSubmitted: 0,
    }));
  let completedPages = preCompletedOutcomes.length;

  await emitProgress(options, {
    phase: "generating",
    mode,
    totalPages,
    completedPages,
    message:
      completedPages > 0
        ? `Resuming deterministic compilation (${completedPages}/${totalPages} already completed)`
        : `Compiling ${totalPages} deterministic OKF v0.3 page(s)`,
  });

  const topicSummaries = new Map<
    string,
    { description: string; evidenceUri: string }
  >();

  const pendingTopicEntries = topicEntries.filter(
    ({ planned }) => !preCompletedSet.has(planned.path),
  );

  const topicOutcomes = await runWithConcurrency(
    pendingTopicEntries,
    options.concurrency ?? 3,
    async ({ source, planned }): Promise<CompiledPageOutcome> => {
      let outcome: CompiledPageOutcome;
      try {
        await options.ports.inspectClaims(planned.path);
        const rawSource = await options.ports.readSource(source.id);
        const totalLines = Math.max(1, rawSource.split(/\r?\n/u).length);
        const sections = extractSourceSections(rawSource, planned.title);
        const overviewText =
          source.summary?.trim() ||
          summarizeParagraph(sections[0]?.body ?? rawSource, 240) ||
          `Grounded overview derived from ${source.title}.`;
        const primaryEvidenceUri = formatEvidenceUri(
          source,
          1,
          Math.min(totalLines, 40),
        );

        const frontmatter = buildOkfFrontmatter({
          type: planned.type ?? "concept",
          title: planned.title,
          description: summarizeParagraph(overviewText, 160),
          tags: [options.kbMode ?? "docs", source.kind, ...(source.tags ?? [])],
        });

        const relatedLinks = (planned.relatedPages ?? []).map((targetPath) => {
          const targetPlan = plan.pages.find(
            (candidate) => candidate.path === targetPath,
          );
          const label = targetPlan?.title ?? targetPath;
          return `- [${label}](${relativeMarkdownLink(planned.path, targetPath)})`;
        });

        const renderedSections = sections.map((section) => {
          const uri = formatEvidenceUri(
            source,
            section.startLine,
            section.endLine,
          );
          const bodySnippet =
            section.body.length > 1800
              ? `${section.body.slice(0, 1797).trimEnd()}...`
              : section.body;
          return [
            `## ${section.heading}`,
            "",
            bodySnippet,
            "",
            `> Source evidence: \`${uri}\``,
          ].join("\n");
        });

        const markdown = [
          frontmatter,
          "",
          `# ${planned.title}`,
          "",
          "## Overview",
          "",
          overviewText,
          "",
          ...renderedSections.flatMap((block) => [block, ""]),
          "## Evidence & Sources",
          "",
          `- \`${primaryEvidenceUri}\` — ${source.title} (${source.kind})`,
          ...(source.uri ? [`- Original URI: ${source.uri}`] : []),
          "",
          "## Related Pages",
          "",
          ...relatedLinks,
          "",
        ].join("\n");

        const claims = deriveClaimsFromSections(source, sections);
        await options.ports.writePage(planned.path, markdown);
        await options.ports.submitPage({
          path: planned.path,
          summary: `Compiled ${planned.title} from ${source.id}`,
          claims,
        });

        topicSummaries.set(planned.path, {
          description: summarizeParagraph(overviewText, 140),
          evidenceUri: primaryEvidenceUri,
        });

        completedPages += 1;
        await emitProgress(options, {
          phase: "generating",
          mode,
          totalPages,
          completedPages,
          currentPage: planned.path,
          message: `Compiled ${planned.path} (${completedPages}/${totalPages})`,
        });

        outcome = {
          path: planned.path,
          title: planned.title,
          status: "completed",
          claimsSubmitted: claims.length,
        };
      } catch (error) {
        const message = getErrorText(error);
        completedPages += 1;
        await emitProgress(options, {
          phase: "generating",
          mode,
          totalPages,
          completedPages,
          currentPage: planned.path,
          message: `Failed ${planned.path}: ${message}`,
        });
        outcome = {
          path: planned.path,
          title: planned.title,
          status: "failed",
          claimsSubmitted: 0,
          error: message,
        };
      }
      await options.onPageCompleted?.(outcome);
      return outcome;
    },
  );

  let quickstartOutcome: CompiledPageOutcome | null = null;
  if (quickstartPlan && !preCompletedSet.has("quickstart.md")) {
    try {
      await options.ports.inspectClaims("quickstart.md");
      const description =
        options.kbDescription?.trim() ||
        `Orientation guide and grounded concept map for ${options.kbName}.`;

      const frontmatter = buildOkfFrontmatter({
        type: "orientation-guide",
        title: quickstartPlan.title,
        description: summarizeParagraph(description, 160),
        tags: ["quickstart", "orientation", options.kbMode ?? "docs"],
      });

      const knownPageEntries = new Map<
        string,
        { title: string; suffix: string }
      >();
      for (const existingPath of existingPages) {
        if (existingPath === "quickstart.md") continue;
        const fallbackTitle =
          options.existingPageTitles?.[existingPath] ??
          path.posix.basename(existingPath, ".md");
        knownPageEntries.set(existingPath, {
          title: fallbackTitle,
          suffix: "",
        });
      }
      for (const { planned } of allTopicEntries) {
        const meta = topicSummaries.get(planned.path);
        const suffix = meta?.description ? ` — ${meta.description}` : "";
        if (
          existingSet.has(planned.path) ||
          topicSummaries.has(planned.path) ||
          !isIncremental
        ) {
          knownPageEntries.set(planned.path, { title: planned.title, suffix });
        }
      }

      const mapLines =
        knownPageEntries.size > 0
          ? [...knownPageEntries.entries()].map(
              ([pagePath, info]) =>
                `- [${info.title}](${relativeMarkdownLink("quickstart.md", pagePath)})${info.suffix}`,
            )
          : [
              "- No source documents have been ingested yet. Upload documents or connect a repository and recompile.",
            ];

      const sourceLines =
        candidateSources.length > 0
          ? candidateSources.map((source) => {
              const ref = formatEvidenceUri(source, 1, 20);
              return `- **${source.title}** (\`${source.kind}\`): \`${ref}\``;
            })
          : ["- None"];

      const quickstartMarkdown = [
        frontmatter,
        "",
        `# ${quickstartPlan.title}`,
        "",
        "## Overview",
        "",
        description,
        "",
        "## Knowledge Map",
        "",
        ...mapLines,
        "",
        "## Indexed Sources",
        "",
        ...sourceLines,
        "",
      ].join("\n");

      const quickstartClaims: ProposedClaim[] = topicEntries
        .slice(0, 8)
        .map(({ source, planned }) => {
          const meta = topicSummaries.get(planned.path);
          return {
            statement: `${options.kbName} documents "${planned.title}" in ${planned.path} grounded in source ${source.title}.`,
            evidence: [
              {
                resource: meta?.evidenceUri ?? formatEvidenceUri(source, 1, 20),
                excerpt: meta?.description,
              },
            ],
          };
        });

      await options.ports.writePage("quickstart.md", quickstartMarkdown);
      await options.ports.submitPage({
        path: "quickstart.md",
        summary: `Compiled orientation guide for ${options.kbName}`,
        claims: quickstartClaims,
      });

      completedPages += 1;
      await emitProgress(options, {
        phase: "generating",
        mode,
        totalPages,
        completedPages,
        currentPage: "quickstart.md",
        message: `Compiled quickstart.md (${completedPages}/${totalPages})`,
      });

      quickstartOutcome = {
        path: "quickstart.md",
        title: quickstartPlan.title,
        status: "completed",
        claimsSubmitted: quickstartClaims.length,
      };
    } catch (error) {
      const message = getErrorText(error);
      completedPages += 1;
      quickstartOutcome = {
        path: "quickstart.md",
        title: quickstartPlan.title,
        status: "failed",
        claimsSubmitted: 0,
        error: message,
      };
    }
    await options.onPageCompleted?.(quickstartOutcome);
  }

  const outcomeByPath = new Map(
    [
      ...preCompletedOutcomes,
      ...(quickstartOutcome ? [quickstartOutcome] : []),
      ...topicOutcomes,
    ].map((outcome) => [outcome.path, outcome]),
  );
  const orderedOutcomes = plan.pages.map(
    (page) =>
      outcomeByPath.get(page.path) ?? {
        path: page.path,
        title: page.title,
        status: "failed" as const,
        claimsSubmitted: 0,
        error: "Page was not executed",
      },
  );
  const completedCount = orderedOutcomes.filter(
    (item) => item.status === "completed",
  ).length;
  const failedCount = orderedOutcomes.length - completedCount;

  await emitProgress(options, {
    phase: "finalizing",
    mode,
    totalPages,
    completedPages: totalPages,
    message: "Finalizing compiled OKF knowledge base",
  });

  await emitProgress(options, {
    phase: "complete",
    mode,
    totalPages,
    completedPages: completedCount,
    message: `Compiled ${completedCount}/${totalPages} page(s) using template fallback`,
  });

  return {
    mode,
    plan,
    pages: orderedOutcomes,
    completedCount,
    failedCount,
  };
}

export async function compileKnowledgeBaseWithAgent(
  options: WikiCompilerRunOptions,
): Promise<CompileKnowledgeBaseResult> {
  const mode = resolveCompilerMode(options);
  try {
    if (mode === "claude-agent-sdk") {
      return await compileWithClaudeSdk(options);
    }
    return await compileWithTemplateFallback(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await emitProgress(options, {
      phase: "failed",
      mode,
      message,
    });
    throw error;
  }
}
