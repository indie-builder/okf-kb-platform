import { query } from "@anthropic-ai/claude-agent-sdk";
import { createKbQueryMcpServer, KB_QUERY_ALLOWED_TOOLS } from "./mcp-tools.js";
import type {
  KbCitation,
  KbQaAgentOptions,
  KbQaMode,
  KbQaResult,
  KbQaStreamEvent,
  KbQaToolCallRecord,
  ReadSectionResult,
  SearchHit,
} from "./types.js";

const DEFAULT_QA_SYSTEM_PROMPT = [
  "You are a grounded Knowledge Base Q&A agent operating over Open Knowledge Format (OKF v0.3) wikis.",
  "Always retrieve evidence using the provided MCP tools (kb_list_kbs, kb_search, kb_read) before answering.",
  "Prefer reading full relevant sections via kb_read after locating candidates with kb_search.",
  "Cite exact page paths and section anchors (for example `architecture/overview.md#runtime`) for every factual claim.",
  "If the knowledge base does not contain sufficient evidence to answer the question, state that clearly instead of guessing.",
  "Answer concisely in the same language as the user's question.",
].join("\n");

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

function buildQaPrompt(options: KbQaAgentOptions): string {
  const parts: string[] = [];

  if (options.kbId) {
    parts.push(`Target knowledge base ID: ${options.kbId}`);
  } else if (options.kbIds && options.kbIds.length > 0) {
    parts.push(`Target knowledge base IDs: ${options.kbIds.join(", ")}`);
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
  return parts.join("\n\n");
}

function summarizeToolResult(rawContent: unknown): string {
  const text = extractToolResultText(rawContent).trim();
  if (!text) {
    return "Completed with empty output";
  }

  if (text.startsWith("{")) {
    const parsed = safeParseJsonRecord(text);
    if (parsed) {
      if (typeof parsed.error === "string") {
        const message =
          typeof parsed.message === "string" ? parsed.message : parsed.error;
        return `Error: ${message}`;
      }
      if (Array.isArray(parsed.hits)) {
        return `Found ${parsed.hits.length} search hit(s)`;
      }
      if (Array.isArray(parsed.kbs)) {
        const pagesSuffix = Array.isArray(parsed.pages)
          ? `, ${parsed.pages.length} page(s)`
          : "";
        return `Listed ${parsed.kbs.length} knowledge base(s)${pagesSuffix}`;
      }
      if (
        typeof parsed.pagePath === "string" &&
        typeof parsed.content === "string"
      ) {
        return `Read ${parsed.pagePath} (${parsed.content.length} chars)`;
      }
    }
  }

  const singleLine = text.replace(/\s+/gu, " ");
  return singleLine.length > 160
    ? `${singleLine.slice(0, 157)}...`
    : singleLine;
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
): KbCitation[] {
  const seen = new Set<string>();
  const citations: KbCitation[] = [];

  for (const page of reads) {
    if (page.sections && page.sections.length > 0) {
      for (const section of page.sections) {
        const key = `${page.kbId}:${page.pagePath}#${section.anchor}`;
        if (seen.has(key)) continue;
        seen.add(key);
        citations.push({
          kbId: page.kbId,
          pagePath: page.pagePath,
          title: page.title,
          sectionAnchor: section.anchor,
          sectionHeading: section.heading,
          excerpt: compactExcerpt(section.content, 240),
          sources: page.sources,
        });
      }
    } else {
      const key = `${page.kbId}:${page.pagePath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      citations.push({
        kbId: page.kbId,
        pagePath: page.pagePath,
        title: page.title,
        excerpt: compactExcerpt(page.content, 240),
        sources: page.sources,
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
      kbName: hit.kbName,
      pagePath: hit.pagePath,
      title: hit.title,
      sectionAnchor: hit.sectionAnchor,
      sectionHeading: hit.sectionHeading,
      excerpt: compactExcerpt(hit.excerpt, 240),
      sources: hit.sources,
    });
  }

  return citations.slice(0, 12);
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
  question: string,
  reads: ReadSectionResult[],
  hits: SearchHit[],
): string {
  const tokens = tokenizeQuery(question);

  if (reads.length === 0 && hits.length === 0) {
    return `No matching knowledge base entries were found for: "${question}". Try ingesting additional documents or refining your search terms.`;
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
    return {
      title: page.title,
      ref,
      passage: bestPassage,
      sources: page.sources ?? [],
    };
  });

  const fallbackEntries =
    groundedEntries.length > 0
      ? groundedEntries
      : hits.slice(0, 3).map((hit) => ({
          title: hit.title,
          ref: hit.sectionAnchor
            ? `${hit.pagePath}#${hit.sectionAnchor}`
            : hit.pagePath,
          passage: compactExcerpt(hit.excerpt, 320),
          sources: hit.sources ?? [],
        }));

  const lead = fallbackEntries[0];
  const lines: string[] = [
    `Based on the indexed knowledge base (\`${lead.ref}\`), ${lead.passage}`,
    "",
    "### Supporting Evidence",
    ...fallbackEntries.map((entry) => {
      const sourceNote =
        entry.sources.length > 0
          ? ` (sources: ${entry.sources
              .slice(0, 2)
              .map((src) => `\`${src}\``)
              .join(", ")})`
          : "";
      return `- **${entry.title}** (\`${entry.ref}\`): ${entry.passage}${sourceNote}`;
    }),
  ];

  return lines.join("\n");
}

function splitForStreaming(answer: string): string[] {
  const chunks = answer.match(/[^\n]+\n*|\n+/gu);
  return chunks && chunks.length > 0 ? chunks : [answer];
}

async function* streamWithClaudeSdk(
  options: KbQaAgentOptions,
): AsyncGenerator<KbQaStreamEvent, void, void> {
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
    prompt: buildQaPrompt(options),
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
      systemPrompt: options.systemPrompt ?? DEFAULT_QA_SYSTEM_PROMPT,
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

  for await (const message of queryStream) {
    if (message.type === "stream_event") {
      if (
        message.event.type === "content_block_delta" &&
        message.event.delta.type === "text_delta" &&
        message.event.delta.text.length > 0
      ) {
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
          yield {
            type: "tool_result",
            tool: toolName,
            summary: summarizeToolResult(block.content),
          };
        }
      }
      continue;
    }

    if (message.type === "result") {
      if (message.subtype === "success") {
        if (message.is_error) {
          throw new Error(
            message.result || "Claude Agent SDK query returned an error",
          );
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

  const answer = resultText || streamedText || assistantText;
  if (!streamedText && answer) {
    yield { type: "delta", text: answer };
  }

  const citations = mergeCitations(observedReads, observedHits);
  yield { type: "citations", citations };
  yield {
    type: "done",
    answer,
    citations,
    mode: "claude-agent-sdk",
  };
}

async function* streamWithExtractiveFallback(
  options: KbQaAgentOptions,
): AsyncGenerator<KbQaStreamEvent, void, void> {
  let discoveredKbIds: string[] = [];

  if (!options.kbId && (!options.kbIds || options.kbIds.length === 0)) {
    yield {
      type: "tool_call",
      tool: "mcp__okf-kb__kb_list_kbs",
      input: {},
    };
    const kbs = await options.ports.listKbs();
    discoveredKbIds = kbs.map((kb) => kb.id);
    yield {
      type: "tool_result",
      tool: "mcp__okf-kb__kb_list_kbs",
      summary: `Listed ${kbs.length} knowledge base(s)`,
    };
  }

  const searchInput = {
    query: options.question,
    ...(options.kbId ? { kbId: options.kbId } : {}),
    ...(options.kbIds && options.kbIds.length > 0
      ? { kbIds: options.kbIds }
      : {}),
    limit: options.maxSearchResults ?? 5,
  };

  yield {
    type: "tool_call",
    tool: "mcp__okf-kb__kb_search",
    input: searchInput,
  };
  const hits = await options.ports.search(searchInput);
  yield {
    type: "tool_result",
    tool: "mcp__okf-kb__kb_search",
    summary: `Found ${hits.length} matching section(s)`,
  };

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

  if (readTargets.size === 0) {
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
    const page = await options.ports.read(readInput);
    reads.push(page);
    yield {
      type: "tool_result",
      tool: "mcp__okf-kb__kb_read",
      summary: `Read ${page.pagePath} (${page.content.length} chars)`,
    };
  }

  const answer = buildExtractiveAnswer(options.question, reads, hits);
  for (const chunk of splitForStreaming(answer)) {
    yield { type: "delta", text: chunk };
  }

  const citations = mergeCitations(reads, hits);
  yield { type: "citations", citations };
  yield {
    type: "done",
    answer,
    citations,
    mode: "extractive-fallback",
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
      }
    } else if (event.type === "done") {
      finalResult = {
        answer: event.answer,
        citations: event.citations,
        mode: event.mode,
        toolCalls,
      };
    }
  }

  if (!finalResult) {
    throw new Error("KB Q&A agent stream ended without a done event");
  }

  return finalResult;
}
