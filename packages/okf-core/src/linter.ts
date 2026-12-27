import path from "node:path";
import { parse as parseYaml } from "yaml";
import { splitFrontmatter } from "./frontmatter.js";
import { listWikiConceptPaths } from "./index-sync.js";
import { normalizeVirtualPath, type OkfStorageBackend } from "./storage.js";

const FENCED_CODE_BLOCK = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu;
const MARKDOWN_LINK = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const ISO_FULL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const INVISIBLE_UNICODE_CHARS =
  /\u00ad|\u034f|\u061c|\u180e|\u200b|\u200c|\u200d|\u200e|\u200f|[\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const HTML_COMMENT = /<!--[\s\S]*?-->/gu;
const TABLE_ESCAPED_PIPE_WIKILINK = /\[\[[^\]]*\\\|[^\]]*\]\]/gu;
const MARKDOWN_HEADING = /^#{1,6}\s+(.+?)\s*$/gmu;
const CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const LATIN_TOKEN = /[a-z0-9]+/gu;
const CAMEL_BOUNDARY_1 = /([a-z0-9])([A-Z])/gu;
const CAMEL_BOUNDARY_2 = /([A-Z]+)([A-Z][a-z])/gu;
const LINE_SPLIT = /\r?\n/u;
const LEADING_SLASHES = /^\/+/u;
const COMPACT_SEQUENCE_ITEM = /^-(?:\s|$)/u;
const FRONTMATTER_KEY_LINE = /^([^:\s][^:]*?)\s*:(.*)$/u;
const MERMAID_FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/u;
const TABLE_FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/u;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u;
const MERMAID_HEADER_NAME = /^([A-Za-z0-9_-]+)(?=$|[\s:{])/u;
const MERMAID_SUBGRAPH = /^subgraph(?:\s|$)/iu;
const MERMAID_FLOWCHART_END = /^end(?:\s*;)?$/iu;
const MERMAID_SEQUENCE_END = /^end$/u;
const MERMAID_EDGE_LABEL = /\|[^|]*\|/gu;
const MERMAID_ASYMMETRIC_NODE = /(?<=[A-Za-z0-9_])>[^\]\n]+\]/gu;
const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
]);

const bunYamlParse = (() => {
  const bun = (globalThis as { Bun?: { YAML?: { parse?: unknown } } }).Bun;
  return typeof bun?.YAML?.parse === "function"
    ? (bun.YAML.parse as (input: string) => unknown)
    : undefined;
})();

function canUseFastBunYaml(block: string): boolean {
  if (block.includes("*")) return false;
  const seen = new Set<string>();
  for (const line of block.split(LINE_SPLIT)) {
    if (!line.trim() || /^\s*#/u.test(line)) continue;
    if (/^\s/u.test(line) || COMPACT_SEQUENCE_ITEM.test(line)) continue;
    const keyMatch = FRONTMATTER_KEY_LINE.exec(line);
    if (!keyMatch) return false;
    const rawKey = keyMatch[1]!;
    if (
      rawKey.startsWith('"') ||
      rawKey.startsWith("'") ||
      rawKey.startsWith("?")
    ) {
      return false;
    }
    if (seen.has(rawKey)) return false;
    seen.add(rawKey);
  }
  return true;
}

function parseFrontmatterBlock(
  block: string | undefined,
): Record<string, unknown> | undefined {
  if (block === undefined) return undefined;
  let fields: unknown;
  try {
    fields =
      bunYamlParse && canUseFastBunYaml(block)
        ? bunYamlParse(block)
        : parseYaml(`\n${block}`, {
            maxAliasCount: 100,
            schema: "core",
            uniqueKeys: true,
          });
  } catch {
    return undefined;
  }
  return isRecord(fields) ? fields : undefined;
}

interface DlpRule {
  id: string;
  label: string;
  pattern: RegExp;
}

const DLP_RULES: readonly DlpRule[] = [
  {
    id: "local_workstation_path",
    label: "local workstation path",
    pattern:
      /(?<![a-zA-Z0-9._-])(?:\/Users\/[a-zA-Z0-9._-]+|\/home\/[a-zA-Z0-9._-]+)|[A-Za-z]:\\Users\\[a-zA-Z0-9._-]+/gu,
  },
  {
    id: "github_token",
    label: "GitHub personal access token",
    pattern: /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/gu,
  },
  {
    id: "gitlab_token",
    label: "GitLab personal access token",
    pattern: /glpat-[A-Za-z0-9_-]{20,}/gu,
  },
  {
    id: "anthropic_api_key",
    label: "Anthropic API key",
    pattern: /sk-ant-[A-Za-z0-9_-]{20,}/gu,
  },
  {
    id: "openai_api_key",
    label: "OpenAI API key",
    pattern: /sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{24,}/gu,
  },
  {
    id: "aws_access_key",
    label: "AWS access key ID",
    pattern: /\bAKIA[0-9A-Z]{16}\b/gu,
  },
  {
    id: "google_api_key",
    label: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/gu,
  },
  {
    id: "private_google_docs_url",
    label: "private Google Docs/Sheets URL",
    pattern:
      /docs\.google\.com\/(?:spreadsheets|document)\/d\/[a-zA-Z0-9_-]{20,}/gu,
  },
];

const MERMAID_DIAGRAM_HEADERS = new Set([
  "graph",
  "flowchart",
  "sequenceDiagram",
  "classDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "gantt",
  "pie",
  "journey",
  "gitGraph",
  "mindmap",
  "timeline",
  "quadrantChart",
  "requirementDiagram",
  "C4Context",
  "C4Container",
  "C4Component",
  "C4Dynamic",
  "C4Deployment",
  "sankey-beta",
  "xychart-beta",
  "block-beta",
  "packet-beta",
  "architecture-beta",
  "kanban",
  "radar-beta",
]);

const MERMAID_FLOWCHART_DIRECTIVE_PREFIX =
  /^(?:subgraph|end|direction|style|linkStyle|classDef|class|click|accTitle|accDescr)(?:\s|:|$)/u;
const MERMAID_SEQUENCE_BLOCK_OPEN =
  /^(?:loop|alt|opt|par|critical|break|rect|box)(?:\s|$)/u;
const MERMAID_MULTILINE_BRACE_HEADERS = new Set([
  "classDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "requirementDiagram",
  "C4Context",
  "C4Container",
  "C4Component",
  "C4Dynamic",
  "C4Deployment",
  "architecture-beta",
  "block-beta",
]);

export type OkfLintWarningCode =
  | "broken_link"
  | "orphan_page"
  | "expired_stale_after"
  | "invalid_mermaid"
  | "stale_verification"
  | "dlp_leak"
  | "table_escaped_pipe";

export interface OkfLintWarning {
  code: OkfLintWarningCode;
  page: string;
  message: string;
  target?: string;
  staleAfter?: string;
}

export interface OkfWantedPage {
  target: string;
  count: number;
  referencedBy: string[];
}

export interface OkfBundleLintReport {
  pageCount: number;
  warnings: OkfLintWarning[];
  wantedPages: OkfWantedPage[];
}

export interface LintOkfBundleOptions {
  rootPath?: string;
  now?: Date;
}

export interface LintOkfPageOptions {
  existingPages?: ReadonlySet<string>;
  now?: Date;
}

export interface DuplicateCandidate {
  path: string;
  title: string;
  score: number;
  reasons: string[];
}

export interface DuplicateCheckCandidateInput {
  path?: string;
  title: string;
  markdown: string;
}

export interface DuplicateCheckExistingPage {
  path: string;
  title: string;
  description?: string;
  tags?: readonly string[];
  body: string;
}

export interface PreparedDuplicateEntry {
  path: string;
  title: string;
  titleNorm: string;
  titleTokens: ReadonlySet<string>;
  bodyTokens: ReadonlySet<string>;
  structureTokens: ReadonlySet<string>;
}

export interface DetectDuplicatePagesOptions {
  threshold?: number;
  limit?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeRelativePage(rawPath: string): string {
  return normalizeVirtualPath(rawPath).replace(LEADING_SLASHES, "");
}

function stripFencedCodeBlocks(body: string): string {
  if (!body.includes("```") && !body.includes("~~~")) return body;
  return body.replace(FENCED_CODE_BLOCK, "");
}

function extractRelativeMarkdownTargetsFromCleaned(cleaned: string): string[] {
  if (!cleaned.includes("](")) return [];
  const targets: string[] = [];
  MARKDOWN_LINK.lastIndex = 0;
  for (
    let match = MARKDOWN_LINK.exec(cleaned);
    match !== null;
    match = MARKDOWN_LINK.exec(cleaned)
  ) {
    const rawTarget = (match[1] ?? "").trim();
    if (!rawTarget || rawTarget.startsWith("#")) continue;
    if (EXTERNAL_SCHEME.test(rawTarget)) continue;
    const withoutFragment = rawTarget.split("#", 1)[0]?.split("?", 1)[0] ?? "";
    if (!withoutFragment || !withoutFragment.toLowerCase().endsWith(".md")) {
      continue;
    }
    targets.push(withoutFragment);
  }
  return targets;
}

function resolveLinkTargetFromDir(fromDir: string, rawTarget: string): string {
  let decoded: string;
  if (rawTarget.includes("%")) {
    try {
      decoded = decodeURIComponent(rawTarget);
    } catch {
      decoded = rawTarget;
    }
  } else {
    decoded = rawTarget;
  }
  const resolved = decoded.startsWith("/")
    ? path.posix.normalize(decoded)
    : path.posix.resolve(fromDir, decoded);
  return resolved.replace(LEADING_SLASHES, "");
}

function parseStaleAfterTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const dateMatch = ISO_FULL_DATE.exec(trimmed);
  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    return Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

function hasUnbalancedDoubleQuotes(line: string): boolean {
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\\" && inQuotes) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
    }
  }
  return inQuotes;
}

function stripDoubleQuotedSegments(line: string): string {
  let out = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "\\" && inQuotes) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) {
      out += ch;
    }
  }
  return out;
}

function findBracketMismatch(line: string): string | null {
  const cleaned = stripDoubleQuotedSegments(line)
    .replace(MERMAID_EDGE_LABEL, "")
    .replace(MERMAID_ASYMMETRIC_NODE, "");

  const stack: string[] = [];
  const expectedClose: Record<string, string> = {
    "(": ")",
    "[": "]",
    "{": "}",
  };

  for (const ch of cleaned) {
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push(ch);
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const top = stack.pop();
      if (!top || expectedClose[top] !== ch) {
        return `unexpected closing "${ch}"`;
      }
    }
  }

  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1]!;
    return `unclosed "${unclosed}"`;
  }
  return null;
}

function validateMermaidBlock(
  page: string,
  blockIndex: number,
  lines: readonly string[],
): OkfLintWarning[] {
  const warnings: OkfLintWarning[] = [];
  const target = `mermaid#${blockIndex}`;
  const meaningful: Array<{ lineNo: number; trimmed: string }> = [];
  let inDirective = false;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    if (inDirective) {
      if (trimmed.includes("}%%")) {
        inDirective = false;
      }
      continue;
    }
    if (trimmed.startsWith("%%{")) {
      if (!trimmed.includes("}%%")) {
        inDirective = true;
      }
      continue;
    }
    if (trimmed.startsWith("%%")) {
      continue;
    }
    meaningful.push({ lineNo: i + 1, trimmed });
  }

  let startIndex = 0;
  if (meaningful[0]?.trimmed === "---") {
    const closingIdx = meaningful.findIndex(
      (entry, idx) => idx > 0 && entry.trimmed === "---",
    );
    if (closingIdx > 0) {
      startIndex = closingIdx + 1;
    }
  }

  const contentLines = meaningful.slice(startIndex);
  if (contentLines.length === 0) {
    warnings.push({
      code: "invalid_mermaid",
      page,
      target,
      message: `Mermaid block #${blockIndex} in "${page}" is empty.`,
    });
    return warnings;
  }

  const headerLine = contentLines[0]!;
  const headerMatch = MERMAID_HEADER_NAME.exec(headerLine.trimmed);
  const diagramType = headerMatch?.[1] ?? "";
  if (!MERMAID_DIAGRAM_HEADERS.has(diagramType)) {
    warnings.push({
      code: "invalid_mermaid",
      page,
      target,
      message: `Mermaid block #${blockIndex} in "${page}" starts with unknown diagram header "${headerLine.trimmed}".`,
    });
    return warnings;
  }

  const isFlowchart = diagramType === "graph" || diagramType === "flowchart";
  const isSequence = diagramType === "sequenceDiagram";
  const tracksBraces = MERMAID_MULTILINE_BRACE_HEADERS.has(diagramType);

  let blockDepth = 0;
  let braceDepth = 0;

  for (let i = 0; i < contentLines.length; i += 1) {
    const { lineNo, trimmed } = contentLines[i]!;

    const unbalancedQuote = hasUnbalancedDoubleQuotes(trimmed);
    if (unbalancedQuote) {
      warnings.push({
        code: "invalid_mermaid",
        page,
        target,
        message: `Mermaid block #${blockIndex} in "${page}" has unbalanced double quotes on line ${lineNo}.`,
      });
    }

    if (i === 0) {
      continue;
    }

    if (isFlowchart) {
      if (MERMAID_SUBGRAPH.test(trimmed)) {
        blockDepth += 1;
      } else if (MERMAID_FLOWCHART_END.test(trimmed)) {
        if (blockDepth === 0) {
          warnings.push({
            code: "invalid_mermaid",
            page,
            target,
            message: `Mermaid block #${blockIndex} in "${page}" has unmatched "end" on line ${lineNo}.`,
          });
        } else {
          blockDepth -= 1;
        }
      } else if (
        !unbalancedQuote &&
        !MERMAID_FLOWCHART_DIRECTIVE_PREFIX.test(trimmed)
      ) {
        const bracketIssue = findBracketMismatch(trimmed);
        if (bracketIssue) {
          warnings.push({
            code: "invalid_mermaid",
            page,
            target,
            message: `Mermaid block #${blockIndex} in "${page}" has mismatched brackets (${bracketIssue}) on line ${lineNo}.`,
          });
        }
      }
    } else if (isSequence) {
      if (MERMAID_SEQUENCE_BLOCK_OPEN.test(trimmed)) {
        blockDepth += 1;
      } else if (MERMAID_SEQUENCE_END.test(trimmed)) {
        if (blockDepth === 0) {
          warnings.push({
            code: "invalid_mermaid",
            page,
            target,
            message: `Mermaid block #${blockIndex} in "${page}" has unmatched "end" on line ${lineNo}.`,
          });
        } else {
          blockDepth -= 1;
        }
      }
    } else if (tracksBraces && !unbalancedQuote) {
      const stripped = stripDoubleQuotedSegments(trimmed);
      for (const ch of stripped) {
        if (ch === "{") {
          braceDepth += 1;
        } else if (ch === "}") {
          if (braceDepth === 0) {
            warnings.push({
              code: "invalid_mermaid",
              page,
              target,
              message: `Mermaid block #${blockIndex} in "${page}" has unexpected closing "}" on line ${lineNo}.`,
            });
          } else {
            braceDepth -= 1;
          }
        }
      }
    }
  }

  if (blockDepth > 0) {
    const blockKind = isFlowchart ? "subgraph" : "sequence";
    warnings.push({
      code: "invalid_mermaid",
      page,
      target,
      message: `Mermaid block #${blockIndex} in "${page}" has ${blockDepth} unclosed ${blockKind} block(s) missing "end".`,
    });
  }

  if (tracksBraces && braceDepth > 0) {
    warnings.push({
      code: "invalid_mermaid",
      page,
      target,
      message: `Mermaid block #${blockIndex} in "${page}" has ${braceDepth} unclosed "{" block(s).`,
    });
  }

  return warnings;
}

function lintMermaidBlocksBody(
  page: string,
  body: string,
  preSplitLines?: readonly string[],
): OkfLintWarning[] {
  if (!body.includes("```")) return [];
  const lines = preSplitLines ?? body.split(LINE_SPLIT);
  const warnings: OkfLintWarning[] = [];

  let activeFence: {
    char: string;
    length: number;
    isMermaid: boolean;
    blockIndex: number;
    lines: string[];
  } | null = null;
  let mermaidBlockCount = 0;

  for (const line of lines) {
    if (!activeFence) {
      const openMatch = MERMAID_FENCE_OPEN.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        const info = (openMatch[2] ?? "").trim();
        const fenceChar = fence[0]!;
        const lang = info.split(/\s+/u)[0]?.toLowerCase() ?? "";
        const isMermaid = fenceChar === "`" && lang === "mermaid";
        if (isMermaid) {
          mermaidBlockCount += 1;
        }
        activeFence = {
          char: fenceChar,
          length: fence.length,
          isMermaid,
          blockIndex: mermaidBlockCount,
          lines: [],
        };
      }
      continue;
    }

    const closeMatch = FENCE_CLOSE.exec(line);
    if (
      closeMatch &&
      closeMatch[1]![0] === activeFence.char &&
      closeMatch[1]!.length >= activeFence.length
    ) {
      if (activeFence.isMermaid) {
        warnings.push(
          ...validateMermaidBlock(
            page,
            activeFence.blockIndex,
            activeFence.lines,
          ),
        );
      }
      activeFence = null;
      continue;
    }

    if (activeFence.isMermaid) {
      activeFence.lines.push(line);
    }
  }

  if (activeFence?.isMermaid) {
    warnings.push({
      code: "invalid_mermaid",
      page,
      target: `mermaid#${activeFence.blockIndex}`,
      message: `Mermaid block #${activeFence.blockIndex} in "${page}" is missing a closing code fence.`,
    });
  }

  return warnings;
}

export function lintMermaidBlocks(
  pagePath: string,
  markdown: string,
): OkfLintWarning[] {
  const page = normalizeRelativePage(pagePath);
  const { body } = splitFrontmatter(markdown);
  return lintMermaidBlocksBody(page, body);
}

export function scanDlpLeaks(
  pagePath: string,
  markdown: string,
): OkfLintWarning[] {
  const page = normalizeRelativePage(pagePath);
  const warnings: OkfLintWarning[] = [];

  const invisibleMatches = markdown.match(INVISIBLE_UNICODE_CHARS);
  if (invisibleMatches && invisibleMatches.length > 0) {
    warnings.push({
      code: "dlp_leak",
      page,
      target: "invisible_unicode",
      message: `Page "${page}" contains ${invisibleMatches.length} suspicious invisible or bidi Unicode character(s).`,
    });
  }

  let normalized = markdown.normalize("NFKC");
  if (normalized.includes("<!--")) {
    normalized = normalized.replace(HTML_COMMENT, "");
  }
  if (invisibleMatches !== null || normalized !== markdown) {
    normalized = normalized.replace(INVISIBLE_UNICODE_CHARS, "");
  }

  for (const rule of DLP_RULES) {
    const matches = normalized.match(rule.pattern);
    if (matches && matches.length > 0) {
      warnings.push({
        code: "dlp_leak",
        page,
        target: rule.id,
        message: `Page "${page}" contains ${matches.length} potential ${rule.label} leak(s).`,
      });
    }
  }

  return warnings;
}

function lintStaleVerification(
  page: string,
  fields: Record<string, unknown> | undefined,
): OkfLintWarning[] {
  if (!fields || !isRecord(fields.generated)) return [];
  if (typeof fields.generated.at !== "string" || !fields.generated.at.trim()) {
    return [];
  }

  const generatedAt = fields.generated.at.trim();
  const generatedMs = Date.parse(generatedAt);
  if (Number.isNaN(generatedMs)) return [];

  const verifiedEntries = Array.isArray(fields.verified)
    ? fields.verified
    : isRecord(fields.verified)
      ? [fields.verified]
      : [];

  let latestVerifiedMs = -Infinity;
  let latestVerifiedAt: string | undefined;

  for (const entry of verifiedEntries) {
    if (!isRecord(entry) || typeof entry.at !== "string" || !entry.at.trim()) {
      continue;
    }
    const atText = entry.at.trim();
    const parsedMs = Date.parse(atText);
    if (!Number.isNaN(parsedMs) && parsedMs > latestVerifiedMs) {
      latestVerifiedMs = parsedMs;
      latestVerifiedAt = atText;
    }
  }

  if (latestVerifiedAt !== undefined && generatedMs > latestVerifiedMs) {
    return [
      {
        code: "stale_verification",
        page,
        message: `Page "${page}" was generated (${generatedAt}) after its latest verification (${latestVerifiedAt}).`,
      },
    ];
  }

  return [];
}

function lintTableEscapedPipesBody(
  page: string,
  body: string,
  preSplitLines?: readonly string[],
): OkfLintWarning[] {
  if (!body.includes("\\|")) return [];
  const lines = preSplitLines ?? body.split(LINE_SPLIT);
  const warnings: OkfLintWarning[] = [];
  let activeFence: { char: string; length: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!activeFence) {
      const openMatch = TABLE_FENCE_OPEN.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        activeFence = { char: fence[0]!, length: fence.length };
        continue;
      }
    } else {
      const closeMatch = FENCE_CLOSE.exec(line);
      if (
        closeMatch &&
        closeMatch[1]![0] === activeFence.char &&
        closeMatch[1]!.length >= activeFence.length
      ) {
        activeFence = null;
      }
      continue;
    }

    if (!line.trimStart().startsWith("|")) continue;
    TABLE_ESCAPED_PIPE_WIKILINK.lastIndex = 0;
    for (
      let match = TABLE_ESCAPED_PIPE_WIKILINK.exec(line);
      match !== null;
      match = TABLE_ESCAPED_PIPE_WIKILINK.exec(line)
    ) {
      const token = match[0];
      warnings.push({
        code: "table_escaped_pipe",
        page,
        target: token,
        message: `Page "${page}" contains escaped-pipe wikilink "${token}" inside a Markdown table on line ${i + 1}.`,
      });
    }
  }

  return warnings;
}

function tokenizeIdentifierAware(text: string): Set<string> {
  const tokens = new Set<string>();
  const splitCamel = text
    .replace(CAMEL_BOUNDARY_1, "$1 $2")
    .replace(CAMEL_BOUNDARY_2, "$1 $2")
    .toLowerCase();

  LATIN_TOKEN.lastIndex = 0;
  for (
    let match = LATIN_TOKEN.exec(splitCamel);
    match !== null;
    match = LATIN_TOKEN.exec(splitCamel)
  ) {
    const token = match[0];
    if (token.length >= 2 && !STOPWORDS.has(token)) {
      tokens.add(token);
    }
  }

  CJK_RUN.lastIndex = 0;
  for (
    let match = CJK_RUN.exec(text);
    match !== null;
    match = CJK_RUN.exec(text)
  ) {
    const run = match[0];
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }

  return tokens;
}

function extractHeadingsFromCleaned(cleaned: string): string[] {
  if (!cleaned.includes("#")) return [];
  const headings: string[] = [];
  MARKDOWN_HEADING.lastIndex = 0;
  for (
    let match = MARKDOWN_HEADING.exec(cleaned);
    match !== null;
    match = MARKDOWN_HEADING.exec(cleaned)
  ) {
    const heading = (match[1] ?? "").trim();
    if (heading.length > 0) headings.push(heading);
  }
  return headings;
}

function jaccardSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size <= b.size ? b : a;
  let intersection = 0;
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function prepareDuplicateEntry(
  page: DuplicateCheckExistingPage,
): PreparedDuplicateEntry {
  const cleanedBody = stripFencedCodeBlocks(page.body);
  return {
    path: normalizeRelativePage(page.path),
    title: page.title,
    titleNorm: page.title.trim().toLowerCase(),
    titleTokens: tokenizeIdentifierAware(page.title),
    bodyTokens: tokenizeIdentifierAware(
      `${page.description ?? ""}\n${cleanedBody}`,
    ),
    structureTokens: tokenizeIdentifierAware(
      [...extractHeadingsFromCleaned(cleanedBody), ...(page.tags ?? [])].join(
        "\n",
      ),
    ),
  };
}

export function detectDuplicatePagesPrepared(
  candidate: DuplicateCheckCandidateInput,
  preparedEntries: ReadonlyArray<PreparedDuplicateEntry>,
  options: DetectDuplicatePagesOptions = {},
): DuplicateCandidate[] {
  const threshold = options.threshold ?? 0.42;
  const limit = options.limit ?? 5;
  const normalizedCandidatePath = candidate.path
    ? normalizeRelativePage(candidate.path)
    : undefined;

  const { block, body: candidateBody } = splitFrontmatter(candidate.markdown);
  const fields = parseFrontmatterBlock(block);
  const candidateDescription =
    typeof fields?.description === "string" ? fields.description : "";
  const candidateTags = Array.isArray(fields?.tags)
    ? fields.tags.filter((tag): tag is string => typeof tag === "string")
    : typeof fields?.tags === "string"
      ? [fields.tags]
      : [];

  const cleanedCandidateBody = stripFencedCodeBlocks(candidateBody);
  const candidateTitleNorm = candidate.title.trim().toLowerCase();
  const candidateTitleTokens = tokenizeIdentifierAware(candidate.title);
  const candidateBodyTokens = tokenizeIdentifierAware(
    `${candidateDescription}\n${cleanedCandidateBody}`,
  );
  const candidateStructureTokens = tokenizeIdentifierAware(
    [
      ...extractHeadingsFromCleaned(cleanedCandidateBody),
      ...candidateTags,
    ].join("\n"),
  );

  const matches: DuplicateCandidate[] = [];

  for (const existing of preparedEntries) {
    if (
      normalizedCandidatePath !== undefined &&
      existing.path === normalizedCandidatePath
    ) {
      continue;
    }

    const titleSim =
      candidateTitleNorm.length > 0 && candidateTitleNorm === existing.titleNorm
        ? 1
        : jaccardSimilarity(candidateTitleTokens, existing.titleTokens);

    const bodySim = jaccardSimilarity(candidateBodyTokens, existing.bodyTokens);

    const structureSim = jaccardSimilarity(
      candidateStructureTokens,
      existing.structureTokens,
    );

    const score = Number(
      (0.45 * titleSim + 0.35 * bodySim + 0.2 * structureSim).toFixed(4),
    );
    if (score < threshold) continue;

    const reasons: string[] = [];
    if (titleSim >= 0.3) {
      reasons.push(`Title similarity ${Math.round(titleSim * 100)}%`);
    }
    if (bodySim >= 0.25) {
      reasons.push(`Content token overlap ${Math.round(bodySim * 100)}%`);
    }
    if (structureSim >= 0.25) {
      reasons.push(`Heading/tag overlap ${Math.round(structureSim * 100)}%`);
    }
    if (reasons.length === 0) {
      reasons.push(`Combined similarity ${Math.round(score * 100)}%`);
    }

    matches.push({
      path: existing.path,
      title: existing.title,
      score,
      reasons,
    });
  }

  return matches
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

export function detectDuplicatePages(
  candidate: DuplicateCheckCandidateInput,
  existingPages: ReadonlyArray<DuplicateCheckExistingPage>,
  options: DetectDuplicatePagesOptions = {},
): DuplicateCandidate[] {
  return detectDuplicatePagesPrepared(
    candidate,
    existingPages.map(prepareDuplicateEntry),
    options,
  );
}

function lintOkfPageInternal(
  page: string,
  markdown: string,
  nowMs: number,
  existingPages: ReadonlySet<string> | undefined,
  onExistingTarget?: (target: string) => void,
  onMissingTarget?: (target: string) => void,
): OkfLintWarning[] {
  const warnings: OkfLintWarning[] = [];
  const { block, body } = splitFrontmatter(markdown);
  const fields = parseFrontmatterBlock(block);

  if (fields && typeof fields.stale_after === "string") {
    const staleAtMs = parseStaleAfterTimestamp(fields.stale_after);
    if (staleAtMs !== null && staleAtMs < nowMs) {
      warnings.push({
        code: "expired_stale_after",
        page,
        staleAfter: fields.stale_after,
        message: `Page "${page}" expired stale_after date (${fields.stale_after}).`,
      });
    }
  }

  warnings.push(...lintStaleVerification(page, fields));
  warnings.push(...scanDlpLeaks(page, markdown));

  const needsTableCheck = body.includes("\\|");
  const needsMermaidCheck = body.includes("```");
  const sharedLines =
    needsTableCheck && needsMermaidCheck ? body.split(LINE_SPLIT) : undefined;
  if (needsTableCheck) {
    warnings.push(...lintTableEscapedPipesBody(page, body, sharedLines));
  }
  if (needsMermaidCheck) {
    warnings.push(...lintMermaidBlocksBody(page, body, sharedLines));
  }

  if (existingPages) {
    const cleanedBody = stripFencedCodeBlocks(body);
    const rawTargets = extractRelativeMarkdownTargetsFromCleaned(cleanedBody);
    if (rawTargets.length > 0) {
      const fromDir = path.posix.dirname(`/${page}`);
      const seenBroken = new Set<string>();
      for (const rawTarget of rawTargets) {
        const resolved = resolveLinkTargetFromDir(fromDir, rawTarget);
        if (existingPages.has(resolved)) {
          if (resolved !== page) {
            onExistingTarget?.(resolved);
          }
        } else if (path.posix.basename(resolved).toLowerCase() !== "index.md") {
          onMissingTarget?.(resolved);
          if (!seenBroken.has(rawTarget)) {
            seenBroken.add(rawTarget);
            warnings.push({
              code: "broken_link",
              page,
              target: rawTarget,
              message: `Broken relative link "${rawTarget}" in "${page}" (resolved to "${resolved}").`,
            });
          }
        }
      }
    }
  }

  return warnings;
}

export function lintOkfPage(
  pagePath: string,
  markdown: string,
  options: LintOkfPageOptions = {},
): OkfLintWarning[] {
  const page = normalizeRelativePage(pagePath);
  const nowMs = (options.now ?? new Date()).getTime();
  return lintOkfPageInternal(page, markdown, nowMs, options.existingPages);
}

export async function lintOkfBundle(
  backend: OkfStorageBackend,
  options: LintOkfBundleOptions = {},
): Promise<OkfBundleLintReport> {
  const rootPath = normalizeVirtualPath(options.rootPath ?? "/");
  const nowMs = (options.now ?? new Date()).getTime();
  const conceptPaths = await listWikiConceptPaths(backend, rootPath);
  const pages = conceptPaths.map((fullPath) =>
    path.posix.relative(rootPath, fullPath).replace(LEADING_SLASHES, ""),
  );
  const existingPages = new Set(pages);
  const contents = await Promise.all(
    conceptPaths.map((fullPath) => backend.read(fullPath)),
  );

  const inboundCounts = new Map<string, number>(pages.map((p) => [p, 0]));
  const wantedRefs = new Map<string, Set<string>>();
  const warnings: OkfLintWarning[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!;
    const markdown = contents[i]!;
    const linkedTargets = new Set<string>();
    const pageWarnings = lintOkfPageInternal(
      page,
      markdown,
      nowMs,
      existingPages,
      (target) => {
        linkedTargets.add(target);
      },
      (missingTarget) => {
        let refs = wantedRefs.get(missingTarget);
        if (!refs) {
          refs = new Set();
          wantedRefs.set(missingTarget, refs);
        }
        refs.add(page);
      },
    );
    for (const warning of pageWarnings) {
      warnings.push(warning);
    }
    for (const target of linkedTargets) {
      inboundCounts.set(target, (inboundCounts.get(target) ?? 0) + 1);
    }
  }

  if (pages.length > 1) {
    for (const page of pages) {
      if (page === "quickstart.md") continue;
      if ((inboundCounts.get(page) ?? 0) === 0) {
        warnings.push({
          code: "orphan_page",
          page,
          message: `Orphan page "${page}" has no inbound links from other wiki pages.`,
        });
      }
    }
  }

  const wantedPages: OkfWantedPage[] = [...wantedRefs.entries()]
    .map(([target, refs]) => {
      const referencedBy = [...refs].sort((a, b) => a.localeCompare(b));
      return {
        target,
        count: referencedBy.length,
        referencedBy,
      };
    })
    .sort((a, b) => b.count - a.count || a.target.localeCompare(b.target));

  return {
    pageCount: pages.length,
    warnings,
    wantedPages,
  };
}
