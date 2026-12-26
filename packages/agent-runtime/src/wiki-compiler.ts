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

function resolveCompilerMode(
  options: CompileKnowledgeBaseOptions,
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

function buildPlannerSystemPrompt(
  options: CompileKnowledgeBaseOptions,
): string {
  const maxPages = options.maxPages ?? 12;
  return [
    "You are an Open Knowledge Format (OKF v0.3) Knowledge Base Architect.",
    "Inspect available sources using list_sources and read_source, and inspect existing wiki pages using list_existing_pages and read_page.",
    "Design a clean, non-overlapping concept graph of Markdown pages (at most " +
      `${maxPages} pages) that always includes quickstart.md as the top-level orientation-guide.`,
    "Organize topic pages under concise category folders such as architecture/, concepts/, workflows/, guides/, or topics/.",
    "Assign every planned page concrete seedSourceIds and relatedPages for cross-linking.",
    "You are strictly read-only over pages. Call submit_plan exactly once when your plan is ready.",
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
    "2. Read relevant ingested sources with read_source (and any related wiki pages with read_page).",
    "3. Author complete OKF v0.3 Markdown and save it via write_page with path strictly equal to your assigned path.",
    "4. Submit grounded claims via submit_page.",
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

async function compileWithClaudeSdk(
  options: CompileKnowledgeBaseOptions,
): Promise<CompileKnowledgeBaseResult> {
  const mode: WikiCompilerMode = "claude-agent-sdk";
  const env = options.anthropicApiKey
    ? { ...process.env, ANTHROPIC_API_KEY: options.anthropicApiKey }
    : undefined;

  await emitProgress(options, {
    phase: "planning",
    mode,
    message: `Planning OKF wiki structure for ${options.kbName}`,
  });

  const sources = await options.ports.listSources();
  let submittedPlan: WikiPlan | null = null;

  const plannerServer = createWikiPlannerMcpServer(options.ports, {
    onPlanSubmitted: (plan) => {
      submittedPlan = plan;
    },
  });

  const plannerPrompt = [
    `Knowledge base name: ${options.kbName}`,
    ...(options.kbDescription ? [`Description: ${options.kbDescription}`] : []),
    ...(options.kbMode ? [`Knowledge base mode: ${options.kbMode}`] : []),
    `Ingested source count: ${sources.length}`,
    "Inspect the sources and existing pages, then call submit_plan with the finalized wiki plan.",
  ].join("\n");

  await consumeSdkQuery(plannerPrompt, {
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
    systemPrompt: buildPlannerSystemPrompt(options),
    ...(options.model ? { model: options.model } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.abortController
      ? { abortController: options.abortController }
      : {}),
    ...(env ? { env } : {}),
  });

  if (!submittedPlan) {
    throw new Error("Wiki planner agent finished without calling submit_plan");
  }

  const ensured = ensureQuickstartInPlan(submittedPlan, options, sources);
  const plan = ensured.plan;
  if (ensured.changed) {
    await options.ports.submitPlan(plan);
  }

  const totalPages = plan.pages.length;
  let completedPages = 0;

  await emitProgress(options, {
    phase: "generating",
    mode,
    totalPages,
    completedPages,
    message: `Generating ${totalPages} OKF page(s) with bounded concurrency`,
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

    try {
      await consumeSdkQuery(workerPrompt, {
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
      });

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

      return {
        path: page.path,
        title: page.title,
        status: "completed",
        claimsSubmitted,
      };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      completedPages += 1;
      await emitProgress(options, {
        phase: "generating",
        mode,
        totalPages,
        completedPages,
        currentPage: page.path,
        message: `Failed ${page.path}: ${errorMessage}`,
      });
      return {
        path: page.path,
        title: page.title,
        status: "failed",
        claimsSubmitted,
        error: errorMessage,
      };
    }
  };

  const topicPages = plan.pages.filter((page) => page.path !== "quickstart.md");
  const quickstartPages = plan.pages.filter(
    (page) => page.path === "quickstart.md",
  );

  const topicOutcomes = await runWithConcurrency(
    topicPages,
    options.concurrency ?? 3,
    executeWorker,
  );

  const quickstartOutcomes: CompiledPageOutcome[] = [];
  for (const page of quickstartPages) {
    quickstartOutcomes.push(await executeWorker(page));
  }

  const outcomeByPath = new Map(
    [...topicOutcomes, ...quickstartOutcomes].map((outcome) => [
      outcome.path,
      outcome,
    ]),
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
  options: CompileKnowledgeBaseOptions,
): Promise<CompileKnowledgeBaseResult> {
  const mode: WikiCompilerMode = "template-fallback";

  await emitProgress(options, {
    phase: "planning",
    mode,
    message: `Building deterministic OKF plan for ${options.kbName}`,
  });

  const sources = await options.ports.listSources();
  await options.ports.listExistingPages();

  const maxTopicPages = Math.max(0, (options.maxPages ?? 25) - 1);
  const selectedSources = sources.slice(0, maxTopicPages);
  const usedPaths = new Set<string>(["quickstart.md"]);

  const topicEntries = selectedSources.map((source, index) => {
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

  const topicPaths = topicEntries.map((entry) => entry.planned.path);
  topicEntries.forEach((entry, index) => {
    const peerPaths = topicPaths
      .filter((candidate, candidateIndex) => candidateIndex !== index)
      .slice(0, 4);
    entry.planned.relatedPages = ["quickstart.md", ...peerPaths];
  });

  const quickstartPlan: PlannedPage = {
    path: "quickstart.md",
    title: `${options.kbName} Quickstart`,
    type: "orientation-guide",
    purpose: `Orientation guide and knowledge map for ${options.kbName}.`,
    seedSourceIds: selectedSources.map((source) => source.id),
    relatedPages: topicPaths,
  };

  const plan: WikiPlan = {
    summary: `Deterministic OKF v0.3 wiki plan covering ${selectedSources.length} source(s) across ${topicEntries.length + 1} page(s).`,
    pages: [quickstartPlan, ...topicEntries.map((entry) => entry.planned)],
  };

  await options.ports.submitPlan(plan);

  const totalPages = plan.pages.length;
  let completedPages = 0;

  await emitProgress(options, {
    phase: "generating",
    mode,
    totalPages,
    completedPages,
    message: `Compiling ${totalPages} deterministic OKF v0.3 page(s)`,
  });

  const topicSummaries = new Map<
    string,
    { description: string; evidenceUri: string }
  >();

  const topicOutcomes = await runWithConcurrency(
    topicEntries,
    options.concurrency ?? 3,
    async ({ source, planned }): Promise<CompiledPageOutcome> => {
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

        return {
          path: planned.path,
          title: planned.title,
          status: "completed",
          claimsSubmitted: claims.length,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        completedPages += 1;
        await emitProgress(options, {
          phase: "generating",
          mode,
          totalPages,
          completedPages,
          currentPage: planned.path,
          message: `Failed ${planned.path}: ${message}`,
        });
        return {
          path: planned.path,
          title: planned.title,
          status: "failed",
          claimsSubmitted: 0,
          error: message,
        };
      }
    },
  );

  let quickstartOutcome: CompiledPageOutcome;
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

    const mapLines =
      topicEntries.length > 0
        ? topicEntries.map(({ planned }) => {
            const meta = topicSummaries.get(planned.path);
            const suffix = meta?.description ? ` — ${meta.description}` : "";
            return `- [${planned.title}](${relativeMarkdownLink("quickstart.md", planned.path)})${suffix}`;
          })
        : [
            "- No source documents have been ingested yet. Upload documents or connect a repository and recompile.",
          ];

    const sourceLines =
      selectedSources.length > 0
        ? selectedSources.map((source) => {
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
    const message = error instanceof Error ? error.message : String(error);
    completedPages += 1;
    quickstartOutcome = {
      path: "quickstart.md",
      title: quickstartPlan.title,
      status: "failed",
      claimsSubmitted: 0,
      error: message,
    };
  }

  const orderedOutcomes = [quickstartOutcome, ...topicOutcomes];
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
  options: CompileKnowledgeBaseOptions,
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
