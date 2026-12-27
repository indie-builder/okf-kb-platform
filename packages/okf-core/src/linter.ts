import path from "node:path";
import { parseFrontmatterFields, splitFrontmatter } from "./frontmatter.js";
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
const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
]);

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

export interface DetectDuplicatePagesOptions {
  threshold?: number;
  limit?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeRelativePage(rawPath: string): string {
  return normalizeVirtualPath(rawPath).replace(/^\/+/u, "");
}

function stripFencedCodeBlocks(body: string): string {
  return body.replace(FENCED_CODE_BLOCK, "");
}

function extractRelativeMarkdownTargets(body: string): string[] {
  const cleaned = stripFencedCodeBlocks(body);
  const targets: string[] = [];
  for (const match of cleaned.matchAll(MARKDOWN_LINK)) {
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

function resolveLinkTarget(fromPage: string, rawTarget: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget);
  } catch {
    decoded = rawTarget;
  }
  const fromDir = path.posix.dirname(`/${normalizeRelativePage(fromPage)}`);
  const resolved = decoded.startsWith("/")
    ? path.posix.normalize(decoded)
    : path.posix.resolve(fromDir, decoded);
  return resolved.replace(/^\/+/u, "");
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
    .replace(/\|[^|]*\|/gu, "")
    .replace(/(?<=[A-Za-z0-9_])>[^\]\n]+\]/gu, "");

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
  const headerMatch = /^([A-Za-z0-9_-]+)(?=$|[\s:{])/u.exec(headerLine.trimmed);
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
      if (/^subgraph(?:\s|$)/iu.test(trimmed)) {
        blockDepth += 1;
      } else if (/^end(?:\s*;)?$/iu.test(trimmed)) {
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
      } else if (/^end$/u.test(trimmed)) {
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

export function lintMermaidBlocks(
  pagePath: string,
  markdown: string,
): OkfLintWarning[] {
  const page = normalizeRelativePage(pagePath);
  const { body } = splitFrontmatter(markdown);
  const lines = body.split(/\r?\n/u);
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
      const openMatch = /^[ \t]*(`{3,}|~{3,})(.*)$/u.exec(line);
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

    const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u.exec(line);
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

  const normalized = markdown
    .normalize("NFKC")
    .replace(HTML_COMMENT, "")
    .replace(INVISIBLE_UNICODE_CHARS, "");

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

function lintTableEscapedPipes(
  page: string,
  markdown: string,
): OkfLintWarning[] {
  const { body } = splitFrontmatter(markdown);
  const lines = body.split(/\r?\n/u);
  const warnings: OkfLintWarning[] = [];
  let activeFence: { char: string; length: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!activeFence) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})/u.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        activeFence = { char: fence[0]!, length: fence.length };
        continue;
      }
    } else {
      const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u.exec(line);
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
    for (const match of line.matchAll(TABLE_ESCAPED_PIPE_WIKILINK)) {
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
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .toLowerCase();

  for (const match of splitCamel.matchAll(LATIN_TOKEN)) {
    const token = match[0];
    if (token.length >= 2 && !STOPWORDS.has(token)) {
      tokens.add(token);
    }
  }

  for (const match of text.matchAll(CJK_RUN)) {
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

function extractHeadings(body: string): string[] {
  const cleaned = stripFencedCodeBlocks(body);
  return [...cleaned.matchAll(MARKDOWN_HEADING)]
    .map((match) => (match[1] ?? "").trim())
    .filter((heading) => heading.length > 0);
}

function jaccardSimilarity(
  a: ReadonlySet<string>,
  b: ReadonlySet<string>,
): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function detectDuplicatePages(
  candidate: DuplicateCheckCandidateInput,
  existingPages: ReadonlyArray<DuplicateCheckExistingPage>,
  options: DetectDuplicatePagesOptions = {},
): DuplicateCandidate[] {
  const threshold = options.threshold ?? 0.42;
  const limit = options.limit ?? 5;
  const normalizedCandidatePath = candidate.path
    ? normalizeRelativePage(candidate.path)
    : undefined;

  const fields = parseFrontmatterFields(candidate.markdown);
  const { body: candidateBody } = splitFrontmatter(candidate.markdown);
  const candidateDescription =
    typeof fields?.description === "string" ? fields.description : "";
  const candidateTags = Array.isArray(fields?.tags)
    ? fields.tags.filter((tag): tag is string => typeof tag === "string")
    : typeof fields?.tags === "string"
      ? [fields.tags]
      : [];

  const candidateTitleNorm = candidate.title.trim().toLowerCase();
  const candidateTitleTokens = tokenizeIdentifierAware(candidate.title);
  const candidateBodyTokens = tokenizeIdentifierAware(
    `${candidateDescription}\n${stripFencedCodeBlocks(candidateBody)}`,
  );
  const candidateStructureTokens = tokenizeIdentifierAware(
    [...extractHeadings(candidateBody), ...candidateTags].join("\n"),
  );

  const matches: DuplicateCandidate[] = [];

  for (const existing of existingPages) {
    const normalizedExistingPath = normalizeRelativePage(existing.path);
    if (
      normalizedCandidatePath !== undefined &&
      normalizedExistingPath === normalizedCandidatePath
    ) {
      continue;
    }

    const existingTitleNorm = existing.title.trim().toLowerCase();
    const titleSim =
      candidateTitleNorm.length > 0 && candidateTitleNorm === existingTitleNorm
        ? 1
        : jaccardSimilarity(
            candidateTitleTokens,
            tokenizeIdentifierAware(existing.title),
          );

    const bodySim = jaccardSimilarity(
      candidateBodyTokens,
      tokenizeIdentifierAware(
        `${existing.description ?? ""}\n${stripFencedCodeBlocks(existing.body)}`,
      ),
    );

    const structureSim = jaccardSimilarity(
      candidateStructureTokens,
      tokenizeIdentifierAware(
        [...extractHeadings(existing.body), ...(existing.tags ?? [])].join(
          "\n",
        ),
      ),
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
      path: normalizedExistingPath,
      title: existing.title,
      score,
      reasons,
    });
  }

  return matches
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit);
}

export function lintOkfPage(
  pagePath: string,
  markdown: string,
  options: LintOkfPageOptions = {},
): OkfLintWarning[] {
  const page = normalizeRelativePage(pagePath);
  const warnings: OkfLintWarning[] = [];
  const fields = parseFrontmatterFields(markdown);
  const nowMs = (options.now ?? new Date()).getTime();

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
  warnings.push(...lintTableEscapedPipes(page, markdown));
  warnings.push(...lintMermaidBlocks(page, markdown));

  if (options.existingPages) {
    const { body } = splitFrontmatter(markdown);
    const seenBroken = new Set<string>();
    for (const rawTarget of extractRelativeMarkdownTargets(body)) {
      const resolved = resolveLinkTarget(page, rawTarget);
      if (
        !options.existingPages.has(resolved) &&
        path.posix.basename(resolved).toLowerCase() !== "index.md" &&
        !seenBroken.has(rawTarget)
      ) {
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

  return warnings;
}

export async function lintOkfBundle(
  backend: OkfStorageBackend,
  options: LintOkfBundleOptions = {},
): Promise<OkfBundleLintReport> {
  const rootPath = normalizeVirtualPath(options.rootPath ?? "/");
  const now = options.now ?? new Date();
  const conceptPaths = await listWikiConceptPaths(backend, rootPath);
  const pages = conceptPaths.map((fullPath) =>
    path.posix.relative(rootPath, fullPath).replace(/^\/+/u, ""),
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
    warnings.push(...lintOkfPage(page, markdown, { existingPages, now }));

    const { body } = splitFrontmatter(markdown);
    const linkedTargets = new Set<string>();
    for (const rawTarget of extractRelativeMarkdownTargets(body)) {
      const resolved = resolveLinkTarget(page, rawTarget);
      if (resolved !== page && existingPages.has(resolved)) {
        linkedTargets.add(resolved);
      } else if (
        !existingPages.has(resolved) &&
        path.posix.basename(resolved).toLowerCase() !== "index.md"
      ) {
        let refs = wantedRefs.get(resolved);
        if (!refs) {
          refs = new Set();
          wantedRefs.set(resolved, refs);
        }
        refs.add(page);
      }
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
