import { query } from "@anthropic-ai/claude-agent-sdk";
import { createKbQueryMcpServer, KB_QUERY_ALLOWED_TOOLS } from "./mcp-tools.js";
import {
  rewriteConversationalQuery,
  type QueryRewriteResult,
} from "./query-rewrite.js";
import type {
  EffectiveQaProfile,
  KbCitation,
  KbQaAgentOptions,
  KbQaMode,
  KbQaResult,
  KbQaStreamEvent,
  KbQaToolCallRecord,
  KbQaToolHitSummary,
  KbQaToolOutput,
  ReadSectionResult,
  SearchHit,
} from "./types.js";

const BASE_QA_SYSTEM_PROMPT = [
  "You are a grounded Knowledge Base Q&A agent operating over Open Knowledge Format (OKF v0.3) wikis.",
  "Always retrieve evidence using the provided MCP tools (kb_list_kbs, kb_search, kb_read) before answering.",
  "Prefer reading full relevant sections via kb_read after locating candidates with kb_search.",
  "Annotate every factual statement inline with 1-indexed citation markers like [1], [2] corresponding to the retrieved OKF sections, and include exact page paths and section anchors (for example `architecture/overview.md#runtime`).",
  "Answer concisely in the same language as the user's question.",
];

export function buildAdaptiveSystemPrompt(options: KbQaAgentOptions): string {
  const lines = [...BASE_QA_SYSTEM_PROMPT];
  const profile: EffectiveQaProfile =
    options.profile ??
    (options.kbId
      ? "docs"
      : options.kbIds && options.kbIds.length === 1
        ? "docs"
        : "cross-kb");

  if (profile === "code") {
    lines.push(
      "Active profile: CODEBASE. Prioritize `architecture`, `api`, and `reference` pages. Include exact repository file paths (`repo://...`), symbol names, line numbers, and fenced code snippets where helpful.",
    );
  } else if (profile === "docs") {
    lines.push(
      "Active profile: BUSINESS/DOCS. Lead with a direct conclusion followed by structured SOP steps, policy rules, or prerequisites. If any cited page has `trustStatus` of `stale`, `unresolved`, or `draft`, explicitly warn the user about freshness or verification risk.",
    );
  } else {
    lines.push(
      "Active profile: CROSS-KB. Decompose the question across relevant knowledge bases, retrieve and verify from each, and explicitly attribute every conclusion to its owning knowledge base. If different knowledge bases conflict in version or definition, highlight the discrepancy side by side.",
    );
  }

  if (options.strictCitation) {
    lines.push(
      "STRICT CITATION MODE ENABLED: Every factual claim must be directly supported by retrieved OKF evidence. If the knowledge base lacks sufficient evidence, clearly decline to speculate and explain what evidence is missing.",
    );
  } else {
    lines.push(
      "If the knowledge base does not contain sufficient evidence to answer the question, state that clearly instead of guessing.",
    );
  }

  if (options.verifiedOnly) {
    lines.push(
      'VERIFIED-PRIORITY MODE ENABLED: Prioritize pages and sections with `trustStatus: "verified"`. If only AI-generated or stale content is available, clearly note that human verification is pending.',
    );
  }

  if (options.includeMermaid) {
    lines.push(
      "Include a concise, syntactically valid Mermaid diagram (`flowchart TD` or `sequenceDiagram`) inside a ```mermaid fenced block when explaining architecture, workflows, or call chains.",
    );
  }

  if (options.pathHints && options.pathHints.length > 0) {
    lines.push(
      `Prioritize these path/module hints in kb_search \`paths\`: ${options.pathHints.join(", ")}.`,
    );
  }

  if (options.compareMode) {
    lines.push(
      "COMPARE MODE ENABLED: Present a structured side-by-side comparison across the relevant knowledge bases or approaches, calling out similarities, differences, and any conflicting definitions.",
    );
  }

  if (options.answerTemplate?.trim()) {
    lines.push(
      `Follow this answer template:\n${options.answerTemplate.trim()}`,
    );
  }

  if (options.customInstructions?.trim()) {
    lines.push(
      `Additional knowledge base instructions:\n${options.customInstructions.trim()}`,
    );
  }

  return lines.join("\n");
}

function resolveQaMode(options: KbQaAgentOptions): KbQaMode {
  if (options.mode === "fallback") {
    return "extractive-fallback";
  }
  if (options.mode === "claude-agent-sdk") {
    return "claude-agent-sdk";
  }
  const apiKey = options.anthropicApiKey ?? process.env.ANTHROPIC_API_KEY;
  return apiKey && apiKey.trim().length > 0
    ? "claude-agent-sdk"
    : "extractive-fallback";
}

function buildQaPrompt(
  options: KbQaAgentOptions,
  rewrite?: QueryRewriteResult,
): string {
  const parts: string[] = [];

  if (options.kbId) {
    parts.push(`Target knowledge base ID: ${options.kbId}`);
  } else if (options.kbIds && options.kbIds.length > 0) {
    parts.push(`Target knowledge base IDs: ${options.kbIds.join(", ")}`);
  }

  if (options.pathHints && options.pathHints.length > 0) {
    parts.push(`Path hints: ${options.pathHints.join(", ")}`);
  }

  if (options.history && options.history.length > 0) {
    const formattedHistory = options.history
      .map(
        (entry) =>
          `${entry.role === "user" ? "User" : "Assistant"}: ${entry.content}`,
      )
      .join("\n\n");
    parts.push(`Conversation history:\n${formattedHistory}`);
  }

  parts.push(`Question:\n${options.question}`);
  if (rewrite?.wasRewritten) {
    parts.push(`[Disambiguated search query hint: ${rewrite.rewritten}]`);
  }
  return parts.join("\n\n");
}

function mapHitsToSummaries(hits: unknown[]): KbQaToolHitSummary[] {
  return hits.slice(0, 5).flatMap((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return [];
    }
    const record = item as Record<string, unknown>;
    const kbId = typeof record.kbId === "string" ? record.kbId : "";
    const page = typeof record.pagePath === "string" ? record.pagePath : "";
    const title = typeof record.title === "string" ? record.title : page;
    const score = typeof record.score === "number" ? record.score : 0;
    if (!kbId || !page) return [];
    return [
      {
        kbId,
        ...(typeof record.kbName === "string" ? { kbName: record.kbName } : {}),
        page,
        ...(typeof record.sectionAnchor === "string"
          ? { section: record.sectionAnchor }
          : {}),
        title,
        score,
      },
    ];
  });
}

function extractStructuredToolOutput(rawContent: unknown): KbQaToolOutput {
  const text = extractToolResultText(rawContent).trim();
  if (!text) {
    return { summary: "Completed with empty output", count: 0 };
  }

  if (text.startsWith("{")) {
    const parsed = safeParseJsonRecord(text);
    if (parsed) {
      const durationMs =
        typeof parsed.durationMs === "number" ? parsed.durationMs : undefined;
      if (typeof parsed.error === "string") {
        const message =
          typeof parsed.message === "string" ? parsed.message : parsed.error;
        return {
          summary: `Error: ${message}`,
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
      }
      if (Array.isArray(parsed.hits)) {
        const topHits = mapHitsToSummaries(parsed.hits);
        return {
          summary: `Found ${parsed.hits.length} search hit(s)`,
          count: parsed.hits.length,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(topHits.length > 0 ? { topHits } : {}),
        };
      }
      if (Array.isArray(parsed.kbs)) {
        const pagesSuffix = Array.isArray(parsed.pages)
          ? `, ${parsed.pages.length} page(s)`
          : "";
        return {
          summary: `Listed ${parsed.kbs.length} knowledge base(s)${pagesSuffix}`,
          count: Array.isArray(parsed.pages)
            ? parsed.pages.length
            : parsed.kbs.length,
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
      }
      if (
        typeof parsed.pagePath === "string" &&
        typeof parsed.content === "string"
      ) {
        const sectionCount = Array.isArray(parsed.sections)
          ? parsed.sections.length
          : 1;
        return {
          summary: `Read ${parsed.pagePath} (${parsed.content.length} chars)`,
          count: sectionCount,
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
      }
    }
  }

  const singleLine = text.replace(/\s+/gu, " ");
  return {
    summary:
      singleLine.length > 160 ? `${singleLine.slice(0, 157)}...` : singleLine,
  };
}

function extractToolResultText(rawContent: unknown): string {
  if (typeof rawContent === "string") {
    return rawContent;
  }
  if (!Array.isArray(rawContent)) {
    return "";
  }
  return rawContent
    .flatMap((item) => {
      if (
        typeof item === "object" &&
        item !== null &&
        "type" in item &&
        item.type === "text" &&
        "text" in item &&
        typeof item.text === "string"
      ) {
        return [item.text];
      }
      return [];
    })
    .join("\n");
}

function safeParseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function mergeCitations(
  reads: ReadSectionResult[],
  hits: SearchHit[],
  verifiedOnly?: boolean,
): KbCitation[] {
  const seen = new Set<string>();
  const citations: KbCitation[] = [];
  const hitMetaByKb = new Map<
    string,
    { kbName?: string; kbMode?: "docs" | "code" | "hybrid" }
  >();
  for (const hit of hits) {
    if (!hitMetaByKb.has(hit.kbId)) {
      hitMetaByKb.set(hit.kbId, { kbName: hit.kbName, kbMode: hit.kbMode });
    }
  }

  for (const page of reads) {
    const fallbackMeta = hitMetaByKb.get(page.kbId);
    const kbName = page.kbName ?? fallbackMeta?.kbName;
    const kbMode = page.kbMode ?? fallbackMeta?.kbMode;
    if (page.sections && page.sections.length > 0) {
      for (const section of page.sections) {
        const key = `${page.kbId}:${page.pagePath}#${section.anchor}`;
        if (seen.has(key)) continue;
        seen.add(key);
        citations.push({
          kbId: page.kbId,
          ...(kbName ? { kbName } : {}),
          ...(kbMode ? { kbMode } : {}),
          pagePath: page.pagePath,
          title: page.title,
          sectionAnchor: section.anchor,
          sectionHeading: section.heading,
          excerpt: compactExcerpt(section.content, 240),
          ...(page.trustStatus ? { trustStatus: page.trustStatus } : {}),
          ...(page.verifiedAt ? { verifiedAt: page.verifiedAt } : {}),
          ...(page.generatedAt ? { generatedAt: page.generatedAt } : {}),
          ...(page.sources ? { sources: page.sources } : {}),
        });
      }
    } else {
      const key = `${page.kbId}:${page.pagePath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      citations.push({
        kbId: page.kbId,
        ...(kbName ? { kbName } : {}),
        ...(kbMode ? { kbMode } : {}),
        pagePath: page.pagePath,
        title: page.title,
        excerpt: compactExcerpt(page.content, 240),
        ...(page.trustStatus ? { trustStatus: page.trustStatus } : {}),
        ...(page.verifiedAt ? { verifiedAt: page.verifiedAt } : {}),
        ...(page.generatedAt ? { generatedAt: page.generatedAt } : {}),
        ...(page.sources ? { sources: page.sources } : {}),
      });
    }
  }

  for (const hit of hits) {
    const pageKey = `${hit.kbId}:${hit.pagePath}`;
    const sectionKey = hit.sectionAnchor
      ? `${pageKey}#${hit.sectionAnchor}`
      : pageKey;
    if (seen.has(sectionKey) || (citations.length > 0 && seen.has(pageKey))) {
      continue;
    }
    seen.add(sectionKey);
    citations.push({
      kbId: hit.kbId,
      ...(hit.kbName ? { kbName: hit.kbName } : {}),
      ...(hit.kbMode ? { kbMode: hit.kbMode } : {}),
      pagePath: hit.pagePath,
      title: hit.title,
      ...(hit.sectionAnchor ? { sectionAnchor: hit.sectionAnchor } : {}),
      ...(hit.sectionHeading ? { sectionHeading: hit.sectionHeading } : {}),
      excerpt: compactExcerpt(hit.excerpt, 240),
      ...(hit.sources ? { sources: hit.sources } : {}),
    });
  }

  const ordered = verifiedOnly
    ? [...citations].sort((left, right) => {
        const leftScore = left.trustStatus === "verified" ? 0 : 1;
        const rightScore = right.trustStatus === "verified" ? 0 : 1;
        return leftScore - rightScore;
      })
    : citations;

  return ordered.slice(0, 12).map((citation, idx) => ({
    ...citation,
    index: idx + 1,
  }));
}

function compactExcerpt(text: string, maxChars: number): string {
  const cleaned = stripFrontmatter(text)
    .replace(/^#+\s+/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return `${cleaned.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, "");
}

function tokenizeQuery(text: string): string[] {
  const lowered = text.toLowerCase();
  const latinTokens = lowered
    .split(/[^a-z0-9_.-]+/u)
    .filter((token) => token.length >= 2);
  const cjkRuns = lowered.match(/[\u4e00-\u9fff]+/gu) ?? [];
  const cjkTokens = cjkRuns.flatMap((run) => {
    if (run.length <= 2) return [run];
    const bigrams: string[] = [];
    for (let index = 0; index < run.length - 1; index += 1) {
      bigrams.push(run.slice(index, index + 2));
    }
    return [run, ...bigrams];
  });
  return Array.from(new Set([...latinTokens, ...cjkTokens]));
}

function scorePassage(passage: string, tokens: string[]): number {
  if (tokens.length === 0) return 1;
  const lowered = passage.toLowerCase();
  return tokens.reduce(
    (score, token) =>
      lowered.includes(token) ? score + Math.min(token.length, 6) : score,
    0,
  );
}

function extractBestPassages(
  markdown: string,
  tokens: string[],
  limit: number,
): string[] {
  const body = stripFrontmatter(markdown);
  const blocks = body
    .split(/\r?\n\s*\r?\n/u)
    .map((block) => block.trim())
    .filter(
      (block) =>
        block.length > 0 && !block.startsWith("#") && !block.startsWith("---"),
    );

  if (blocks.length === 0) {
    const trimmed = body.trim();
    return trimmed ? [compactExcerpt(trimmed, 420)] : [];
  }

  return blocks
    .map((block, index) => ({
      block,
      index,
      score: scorePassage(block, tokens),
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, limit)
    .map((entry) => compactExcerpt(entry.block, 420));
}

function buildExtractiveAnswer(
  options: KbQaAgentOptions,
  reads: ReadSectionResult[],
  hits: SearchHit[],
  citations: KbCitation[],
  searchQuery?: string,
): string {
  const tokens = tokenizeQuery(searchQuery ?? options.question);

  if (reads.length === 0 && hits.length === 0) {
    if (options.strictCitation) {
      return `Insufficient grounded evidence in the selected knowledge base(s) to answer: "${options.question}". Strict citation mode prevented speculation; ingest or compile relevant sources first.`;
    }
    return `No matching knowledge base entries were found for: "${options.question}". Try ingesting additional documents or refining your search terms.`;
  }

  const citationIndexByKey = new Map<string, number>();
  for (const citation of citations) {
    const key = citation.sectionAnchor
      ? `${citation.kbId}:${citation.pagePath}#${citation.sectionAnchor}`
      : `${citation.kbId}:${citation.pagePath}`;
    if (citation.index !== undefined) {
      citationIndexByKey.set(key, citation.index);
      const pageKey = `${citation.kbId}:${citation.pagePath}`;
      if (!citationIndexByKey.has(pageKey)) {
        citationIndexByKey.set(pageKey, citation.index);
      }
    }
  }

  const groundedEntries = reads.map((page) => {
    const primarySection =
      page.sections && page.sections.length > 0 ? page.sections[0] : undefined;
    const targetText = primarySection ? primarySection.content : page.content;
    const passages = extractBestPassages(targetText, tokens, 2);
    const bestPassage = passages[0] || compactExcerpt(targetText, 320);
    const ref = primarySection
      ? `${page.pagePath}#${primarySection.anchor}`
      : page.pagePath;
    const key = primarySection
      ? `${page.kbId}:${page.pagePath}#${primarySection.anchor}`
      : `${page.kbId}:${page.pagePath}`;
    return {
      index:
        citationIndexByKey.get(key) ??
        citationIndexByKey.get(`${page.kbId}:${page.pagePath}`) ??
        1,
      kbName: page.kbName,
      title: page.title,
      ref,
      passage: bestPassage,
      trustStatus: page.trustStatus,
      sources: page.sources ?? [],
    };
  });

  const fallbackEntries =
    groundedEntries.length > 0
      ? groundedEntries
      : hits.slice(0, 3).map((hit, idx) => {
          const ref = hit.sectionAnchor
            ? `${hit.pagePath}#${hit.sectionAnchor}`
            : hit.pagePath;
          const key = hit.sectionAnchor
            ? `${hit.kbId}:${hit.pagePath}#${hit.sectionAnchor}`
            : `${hit.kbId}:${hit.pagePath}`;
          return {
            index: citationIndexByKey.get(key) ?? idx + 1,
            kbName: hit.kbName,
            title: hit.title,
            ref,
            passage: compactExcerpt(hit.excerpt, 320),
            trustStatus: undefined,
            sources: hit.sources ?? [],
          };
        });

  const lead = fallbackEntries[0];
  const lines: string[] = [
    `Based on the indexed knowledge base (\`${lead.ref}\`) [${lead.index}], ${lead.passage}`,
  ];

  const hasStale = fallbackEntries.some(
    (entry) =>
      entry.trustStatus === "stale" || entry.trustStatus === "unresolved",
  );
  if (hasStale) {
    lines.push(
      "",
      "> Freshness notice: One or more cited pages have stale or unresolved claims. Verify against the latest source before acting.",
    );
  } else if (
    options.verifiedOnly &&
    fallbackEntries.every((entry) => entry.trustStatus !== "verified")
  ) {
    lines.push(
      "",
      "> Verification notice: No human-verified pages matched this query; showing AI-compiled OKF content.",
    );
  }

  lines.push(
    "",
    "### Supporting Evidence",
    ...fallbackEntries.map((entry) => {
      const kbPrefix = entry.kbName ? `[${entry.kbName}] ` : "";
      const sourceNote =
        entry.sources.length > 0
          ? ` (sources: ${entry.sources
              .slice(0, 2)
              .map((src) => `\`${src}\``)
              .join(", ")})`
          : "";
      return `- [${entry.index}] ${kbPrefix}**${entry.title}** (\`${entry.ref}\`): ${entry.passage}${sourceNote}`;
    }),
  );

  return lines.join("\n");
}

function splitForStreaming(answer: string): string[] {
  const chunks = answer.match(/[^\n]+\n*|\n+/gu);
  return chunks && chunks.length > 0 ? chunks : [answer];
}

function extractUsageTokens(message: {
  usage?: { input_tokens?: number; output_tokens?: number };
  modelUsage?: Record<string, { inputTokens?: number; outputTokens?: number }>;
}): { inputTokens?: number; outputTokens?: number } {
  if (message.modelUsage && Object.keys(message.modelUsage).length > 0) {
    let inputTokens = 0;
    let outputTokens = 0;
    let found = false;
    for (const usage of Object.values(message.modelUsage)) {
      if (typeof usage.inputTokens === "number") {
        inputTokens += usage.inputTokens;
        found = true;
      }
      if (typeof usage.outputTokens === "number") {
        outputTokens += usage.outputTokens;
        found = true;
      }
    }
    if (found) {
      return { inputTokens, outputTokens };
    }
  }
  const inputTokens =
    typeof message.usage?.input_tokens === "number"
      ? message.usage.input_tokens
      : undefined;
  const outputTokens =
    typeof message.usage?.output_tokens === "number"
      ? message.usage.output_tokens
      : undefined;
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  };
}

async function* streamWithClaudeSdk(
  options: KbQaAgentOptions,
): AsyncGenerator<KbQaStreamEvent, void, void> {
  const startedAt = performance.now();
  const rewrite = rewriteConversationalQuery(options.question, options.history);
  let ttftMs: number | undefined;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  const observedHits: SearchHit[] = [];
  const observedReads: ReadSectionResult[] = [];
  const toolNamesById = new Map<string, string>();

  const mcpServer = createKbQueryMcpServer(options.ports, {
    onSearchHits: (hits) => {
      observedHits.push(...hits);
    },
    onReadResult: (result) => {
      observedReads.push(result);
    },
  });

  const env = options.anthropicApiKey
    ? { ...process.env, ANTHROPIC_API_KEY: options.anthropicApiKey }
    : undefined;

  const queryStream = query({
    prompt: buildQaPrompt(options, rewrite),
    options: {
      mcpServers: {
        "okf-kb": mcpServer,
      },
      tools: [],
      allowedTools: [...KB_QUERY_ALLOWED_TOOLS],
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      strictMcpConfig: true,
      persistSession: false,
      settingSources: [],
      includePartialMessages: true,
      maxTurns: options.maxTurns ?? 8,
      systemPrompt: options.systemPrompt ?? buildAdaptiveSystemPrompt(options),
      ...(options.model ? { model: options.model } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.abortController
        ? { abortController: options.abortController }
        : {}),
      ...(env ? { env } : {}),
    },
  });

  let streamedText = "";
  let assistantText = "";
  let resultText = "";
  let aborted = false;

  try {
    for await (const message of queryStream) {
      if (options.abortController?.signal.aborted) {
        aborted = true;
        break;
      }

      if (message.type === "stream_event") {
        if (
          message.event.type === "content_block_delta" &&
          message.event.delta.type === "text_delta" &&
          message.event.delta.text.length > 0
        ) {
          if (ttftMs === undefined) {
            ttftMs = Math.round((performance.now() - startedAt) * 100) / 100;
          }
          streamedText += message.event.delta.text;
          yield { type: "delta", text: message.event.delta.text };
        }
        continue;
      }

      if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") {
            toolNamesById.set(block.id, block.name);
            yield {
              type: "tool_call",
              tool: block.name,
              input: block.input,
            };
          } else if (block.type === "text" && block.text.length > 0) {
            assistantText = block.text;
          }
        }
        continue;
      }

      if (message.type === "user" && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (
            typeof block === "object" &&
            block !== null &&
            block.type === "tool_result"
          ) {
            const toolName = toolNamesById.get(block.tool_use_id) ?? "unknown";
            const output = extractStructuredToolOutput(block.content);
            yield {
              type: "tool_result",
              tool: toolName,
              summary: output.summary,
              output,
            };
          }
        }
        continue;
      }

      if (message.type === "result") {
        const tokens = extractUsageTokens(message);
        inputTokens = tokens.inputTokens ?? inputTokens;
        outputTokens = tokens.outputTokens ?? outputTokens;
        if (message.subtype === "success") {
          if (message.is_error) {
            throw new Error(
              message.result || "Claude Agent SDK query returned an error",
            );
          }
          if (ttftMs === undefined && typeof message.ttft_ms === "number") {
            ttftMs = message.ttft_ms;
          }
          resultText = message.result;
        } else {
          throw new Error(
            message.errors.join("; ") ||
              `Claude Agent SDK query stopped with ${message.subtype}`,
          );
        }
      }
    }
  } catch (error) {
    if (options.abortController?.signal.aborted) {
      aborted = true;
    } else {
      throw error;
    }
  }

  const answer = resultText || streamedText || assistantText;
  if (!aborted && !streamedText && answer) {
    if (ttftMs === undefined) {
      ttftMs = Math.round((performance.now() - startedAt) * 100) / 100;
    }
    yield { type: "delta", text: answer };
  }

  const citations = mergeCitations(
    observedReads,
    observedHits,
    options.verifiedOnly,
  );
  yield { type: "citations", citations };
  yield {
    type: "done",
    answer,
    citations,
    mode: "claude-agent-sdk",
    latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    aborted,
  };
}

async function* streamWithExtractiveFallback(
  options: KbQaAgentOptions,
): AsyncGenerator<KbQaStreamEvent, void, void> {
  const startedAt = performance.now();
  const rewrite = rewriteConversationalQuery(options.question, options.history);
  let ttftMs: number | undefined;
  let aborted = false;
  let discoveredKbIds: string[] = [];

  if (!options.kbId && (!options.kbIds || options.kbIds.length === 0)) {
    if (options.abortController?.signal.aborted) {
      aborted = true;
    } else {
      yield {
        type: "tool_call",
        tool: "mcp__okf-kb__kb_list_kbs",
        input: {},
      };
      const t0 = performance.now();
      const kbs = await options.ports.listKbs();
      const durationMs = Math.round((performance.now() - t0) * 100) / 100;
      discoveredKbIds = kbs.map((kb) => kb.id);
      const output: KbQaToolOutput = {
        summary: `Listed ${kbs.length} knowledge base(s)`,
        count: kbs.length,
        durationMs,
      };
      yield {
        type: "tool_result",
        tool: "mcp__okf-kb__kb_list_kbs",
        summary: output.summary,
        output,
      };
    }
  }

  const searchInput = {
    query: rewrite.rewritten,
    ...(options.kbId ? { kbId: options.kbId } : {}),
    ...(options.kbIds && options.kbIds.length > 0
      ? { kbIds: options.kbIds }
      : {}),
    ...(options.pathHints && options.pathHints.length > 0
      ? { paths: options.pathHints }
      : {}),
    limit: options.maxSearchResults ?? 5,
  };

  let hits: SearchHit[] = [];
  if (!aborted && !options.abortController?.signal.aborted) {
    yield {
      type: "tool_call",
      tool: "mcp__okf-kb__kb_search",
      input: searchInput,
    };
    const t0 = performance.now();
    hits = await options.ports.search(searchInput);
    const durationMs = Math.round((performance.now() - t0) * 100) / 100;
    const output: KbQaToolOutput = {
      summary: `Found ${hits.length} matching section(s)`,
      count: hits.length,
      durationMs,
      topHits: hits.slice(0, 5).map((hit) => ({
        kbId: hit.kbId,
        ...(hit.kbName ? { kbName: hit.kbName } : {}),
        page: hit.pagePath,
        ...(hit.sectionAnchor ? { section: hit.sectionAnchor } : {}),
        title: hit.title,
        score: hit.score,
      })),
    };
    yield {
      type: "tool_result",
      tool: "mcp__okf-kb__kb_search",
      summary: output.summary,
      output,
    };
  } else {
    aborted = true;
  }

  const readTargets = new Map<
    string,
    { kbId: string; pagePath: string; sections: string[] }
  >();

  for (const hit of hits) {
    const key = `${hit.kbId}::${hit.pagePath}`;
    const existing = readTargets.get(key);
    if (existing) {
      if (hit.sectionAnchor && !existing.sections.includes(hit.sectionAnchor)) {
        existing.sections.push(hit.sectionAnchor);
      }
      continue;
    }
    if (readTargets.size >= 3) {
      break;
    }
    readTargets.set(key, {
      kbId: hit.kbId,
      pagePath: hit.pagePath,
      sections: hit.sectionAnchor ? [hit.sectionAnchor] : [],
    });
  }

  if (!aborted && readTargets.size === 0 && !options.strictCitation) {
    const fallbackKbId =
      options.kbId ?? options.kbIds?.[0] ?? discoveredKbIds[0];
    if (fallbackKbId) {
      const pages = await options.ports.listPages(fallbackKbId);
      const preferredPage = pages.includes("quickstart.md")
        ? "quickstart.md"
        : pages[0];
      if (preferredPage) {
        readTargets.set(`${fallbackKbId}::${preferredPage}`, {
          kbId: fallbackKbId,
          pagePath: preferredPage,
          sections: [],
        });
      }
    }
  }

  const reads: ReadSectionResult[] = [];
  for (const target of readTargets.values()) {
    if (options.abortController?.signal.aborted) {
      aborted = true;
      break;
    }
    const readInput = {
      kbId: target.kbId,
      pagePath: target.pagePath,
      ...(target.sections.length > 0 ? { sections: target.sections } : {}),
    };
    yield {
      type: "tool_call",
      tool: "mcp__okf-kb__kb_read",
      input: readInput,
    };
    const t0 = performance.now();
    const page = await options.ports.read(readInput);
    const durationMs = Math.round((performance.now() - t0) * 100) / 100;
    reads.push(page);
    const output: KbQaToolOutput = {
      summary: `Read ${page.pagePath} (${page.content.length} chars)`,
      count: page.sections?.length ?? 1,
      durationMs,
    };
    yield {
      type: "tool_result",
      tool: "mcp__okf-kb__kb_read",
      summary: output.summary,
      output,
    };
  }

  const citations = mergeCitations(reads, hits, options.verifiedOnly);
  const fullAnswer = buildExtractiveAnswer(
    options,
    reads,
    hits,
    citations,
    rewrite.rewritten,
  );
  let streamedAnswer = "";

  if (!aborted) {
    for (const chunk of splitForStreaming(fullAnswer)) {
      if (options.abortController?.signal.aborted) {
        aborted = true;
        break;
      }
      if (ttftMs === undefined) {
        ttftMs = Math.round((performance.now() - startedAt) * 100) / 100;
      }
      streamedAnswer += chunk;
      yield { type: "delta", text: chunk };
    }
  }

  yield { type: "citations", citations };
  yield {
    type: "done",
    answer: aborted ? streamedAnswer : fullAnswer,
    citations,
    mode: "extractive-fallback",
    latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
    ...(ttftMs !== undefined ? { ttftMs } : {}),
    aborted,
  };
}

export async function* streamKbQaAgent(
  options: KbQaAgentOptions,
): AsyncGenerator<KbQaStreamEvent, void, void> {
  const mode = resolveQaMode(options);
  if (mode === "claude-agent-sdk") {
    yield* streamWithClaudeSdk(options);
    return;
  }
  yield* streamWithExtractiveFallback(options);
}

export async function runKbQaAgent(
  options: KbQaAgentOptions,
): Promise<KbQaResult> {
  const toolCalls: KbQaToolCallRecord[] = [];
  let finalResult: KbQaResult | null = null;

  for await (const event of streamKbQaAgent(options)) {
    if (event.type === "tool_call") {
      toolCalls.push({ tool: event.tool, input: event.input });
    } else if (event.type === "tool_result") {
      const pending = [...toolCalls]
        .reverse()
        .find(
          (record) =>
            record.tool === event.tool && record.summary === undefined,
        );
      if (pending) {
        pending.summary = event.summary;
        if (event.output) {
          pending.output = event.output;
        }
      }
    } else if (event.type === "done") {
      finalResult = {
        answer: event.answer,
        citations: event.citations,
        mode: event.mode,
        toolCalls,
        ...(event.latencyMs !== undefined
          ? { latencyMs: event.latencyMs }
          : {}),
        ...(event.ttftMs !== undefined ? { ttftMs: event.ttftMs } : {}),
        ...(event.inputTokens !== undefined
          ? { inputTokens: event.inputTokens }
          : {}),
        ...(event.outputTokens !== undefined
          ? { outputTokens: event.outputTokens }
          : {}),
        ...(event.aborted !== undefined ? { aborted: event.aborted } : {}),
      };
    }
  }

  if (!finalResult) {
    throw new Error("KB Q&A agent stream ended without a done event");
  }

  return finalResult;
}
