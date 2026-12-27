import path from "node:path";
import { parseFrontmatterFields, splitFrontmatter } from "./frontmatter.js";
import { normalizeVirtualPath } from "./storage.js";

const FRONTMATTER_PREFIX = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;
const DATED_FILENAME = /^\d{4}-\d{2}-\d{2}/u;
const RESERVED_FILES = new Set(["index.md", "log.md", "INSTRUCTIONS.md"]);
const HISTORICAL_PREFIXES = [
  "raw/",
  "archive/",
  "meetings/",
  "incidents/",
  "journal/",
  "sources/",
] as const;
const HISTORICAL_STATUSES = new Set([
  "deprecated",
  "archived",
  "superseded",
  "completed",
]);

export type FactSweepClassification =
  "authoritative" | "historical" | "restatement";

export interface FactSweepPageInput {
  path: string;
  markdown: string;
  versionHash?: string;
}

export interface TriStateFactSweepInput {
  targetPath: string;
  staleClaim: string;
  newFact: string;
  pages: ReadonlyArray<FactSweepPageInput>;
}

export interface FactSweepEdit {
  path: string;
  classification: "authoritative" | "restatement";
  matchCount: number;
  baseVersionHash?: string;
  beforeMarkdown: string;
  afterMarkdown: string;
}

export interface FactSweepHistoricalRecord {
  path: string;
  reason: string;
  matchCount: number;
}

export interface TriStateFactSweepPlan {
  targetPath: string;
  targetTitle: string;
  staleClaim: string;
  newFact: string;
  authoritative: FactSweepEdit | null;
  restatements: FactSweepEdit[];
  historicalPreserved: FactSweepHistoricalRecord[];
  totalScanned: number;
  totalAffected: number;
}

function normalizePagePath(rawPath: string): string {
  return normalizeVirtualPath(rawPath).replace(/^\/+/u, "");
}

function extractPageTitle(pagePath: string, markdown: string): string {
  const fields = parseFrontmatterFields(markdown);
  if (typeof fields?.title === "string" && fields.title.trim()) {
    return fields.title.trim();
  }
  const { body } = splitFrontmatter(markdown);
  const headingMatch = /^#\s+(.+?)\s*$/mu.exec(body);
  if (headingMatch?.[1]?.trim()) {
    return headingMatch[1].trim();
  }
  return path.posix.basename(pagePath, ".md");
}

function getHistoricalReason(
  normalizedPath: string,
  markdown: string,
): string | null {
  const baseName = path.posix.basename(normalizedPath);
  if (RESERVED_FILES.has(baseName)) {
    return `reserved_file:${baseName}`;
  }

  const lowerPath = normalizedPath.toLowerCase();
  for (const prefix of HISTORICAL_PREFIXES) {
    if (lowerPath.startsWith(prefix)) {
      return `historical_prefix:${prefix}`;
    }
  }

  if (DATED_FILENAME.test(baseName)) {
    return "dated_filename";
  }

  const fields = parseFrontmatterFields(markdown);
  if (typeof fields?.status === "string" && fields.status.trim()) {
    const normalizedStatus = fields.status.trim().toLowerCase();
    if (HISTORICAL_STATUSES.has(normalizedStatus)) {
      return `historical_status:${normalizedStatus}`;
    }
  }

  return null;
}

function computeRelativeTargetPath(
  fromPagePath: string,
  targetPagePath: string,
): string {
  const fromDir = path.posix.dirname(`/${fromPagePath}`);
  const relative = path.posix.relative(fromDir, `/${targetPagePath}`);
  return relative || path.posix.basename(targetPagePath);
}

function findInlineCodeSpanEnd(line: string, start: number): number {
  let tickCount = 0;
  while (start + tickCount < line.length && line[start + tickCount] === "`") {
    tickCount += 1;
  }
  let cursor = start + tickCount;
  while (cursor < line.length) {
    if (line[cursor] === "`") {
      let run = 0;
      while (cursor + run < line.length && line[cursor + run] === "`") {
        run += 1;
      }
      if (run === tickCount) {
        return cursor + run;
      }
      cursor += run;
    } else {
      cursor += 1;
    }
  }
  return start + tickCount;
}

function findMarkdownLinkEnd(line: string, start: number): number | null {
  let cursor = start;
  if (line[cursor] === "!") {
    cursor += 1;
  }
  if (line[cursor] !== "[") return null;

  let bracketDepth = 0;
  while (cursor < line.length) {
    const ch = line[cursor];
    if (ch === "\\") {
      cursor += 2;
      continue;
    }
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        cursor += 1;
        break;
      }
    }
    cursor += 1;
  }
  if (bracketDepth !== 0 || line[cursor] !== "(") return null;

  let parenDepth = 0;
  while (cursor < line.length) {
    const ch = line[cursor];
    if (ch === "\\") {
      cursor += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        return cursor + 1;
      }
    }
    cursor += 1;
  }
  return null;
}

function findBareUrlEnd(line: string, start: number): number {
  let cursor = start;
  while (cursor < line.length && !/[\s<>"'`)\]]/u.test(line[cursor]!)) {
    cursor += 1;
  }
  return cursor;
}

function replaceLiteral(
  segment: string,
  needle: string,
  replacement: string,
): { text: string; count: number } {
  if (!needle || !segment.includes(needle)) {
    return { text: segment, count: 0 };
  }
  let out = "";
  let count = 0;
  let cursor = 0;
  while (cursor < segment.length) {
    const idx = segment.indexOf(needle, cursor);
    if (idx === -1) {
      out += segment.slice(cursor);
      break;
    }
    out += segment.slice(cursor, idx) + replacement;
    count += 1;
    cursor = idx + needle.length;
  }
  return { text: out, count };
}

function replaceInLineProse(
  line: string,
  staleClaim: string,
  replacement: string,
): { text: string; count: number } {
  let out = "";
  let totalCount = 0;
  let proseStart = 0;
  let cursor = 0;

  const flushProse = (end: number): void => {
    if (end <= proseStart) return;
    const replaced = replaceLiteral(
      line.slice(proseStart, end),
      staleClaim,
      replacement,
    );
    out += replaced.text;
    totalCount += replaced.count;
  };

  while (cursor < line.length) {
    const ch = line[cursor];

    if (ch === "`") {
      flushProse(cursor);
      const end = findInlineCodeSpanEnd(line, cursor);
      out += line.slice(cursor, end);
      cursor = end;
      proseStart = cursor;
      continue;
    }

    if (line.startsWith("[[", cursor)) {
      const closeIdx = line.indexOf("]]", cursor + 2);
      if (closeIdx !== -1) {
        flushProse(cursor);
        out += line.slice(cursor, closeIdx + 2);
        cursor = closeIdx + 2;
        proseStart = cursor;
        continue;
      }
    }

    if (ch === "[" || (ch === "!" && line[cursor + 1] === "[")) {
      const linkEnd = findMarkdownLinkEnd(line, cursor);
      if (linkEnd !== null) {
        flushProse(cursor);
        out += line.slice(cursor, linkEnd);
        cursor = linkEnd;
        proseStart = cursor;
        continue;
      }
    }

    if (
      line.startsWith("<http://", cursor) ||
      line.startsWith("<https://", cursor)
    ) {
      const closeIdx = line.indexOf(">", cursor + 1);
      if (closeIdx !== -1) {
        flushProse(cursor);
        out += line.slice(cursor, closeIdx + 1);
        cursor = closeIdx + 1;
        proseStart = cursor;
        continue;
      }
    }

    if (
      line.startsWith("http://", cursor) ||
      line.startsWith("https://", cursor)
    ) {
      flushProse(cursor);
      const urlEnd = findBareUrlEnd(line, cursor);
      out += line.slice(cursor, urlEnd);
      cursor = urlEnd;
      proseStart = cursor;
      continue;
    }

    cursor += 1;
  }

  flushProse(line.length);
  return { text: out, count: totalCount };
}

function replaceInMarkdownProse(
  markdown: string,
  staleClaim: string,
  replacement: string,
): { markdown: string; matchCount: number } {
  const fmMatch = FRONTMATTER_PREFIX.exec(markdown);
  const frontmatterPrefix = fmMatch ? fmMatch[0] : "";
  const body = fmMatch ? markdown.slice(frontmatterPrefix.length) : markdown;

  const parts = body.split(/(\r?\n)/u);
  let activeFence: { char: string; length: number } | null = null;
  let totalMatches = 0;

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]!;
    if (!activeFence) {
      const openMatch = /^[ \t]*(`{3,}|~{3,})/u.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        activeFence = { char: fence[0]!, length: fence.length };
        continue;
      }
      const replaced = replaceInLineProse(line, staleClaim, replacement);
      parts[i] = replaced.text;
      totalMatches += replaced.count;
    } else {
      const closeMatch = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u.exec(line);
      if (
        closeMatch &&
        closeMatch[1]![0] === activeFence.char &&
        closeMatch[1]!.length >= activeFence.length
      ) {
        activeFence = null;
      }
    }
  }

  return {
    markdown: `${frontmatterPrefix}${parts.join("")}`,
    matchCount: totalMatches,
  };
}

export function planTriStateFactSweep(
  input: TriStateFactSweepInput,
): TriStateFactSweepPlan {
  const targetPath = normalizePagePath(input.targetPath);
  const staleClaim = input.staleClaim;
  const newFact = input.newFact;

  const targetPage = input.pages.find(
    (page) => normalizePagePath(page.path) === targetPath,
  );
  const targetTitle = targetPage
    ? extractPageTitle(targetPath, targetPage.markdown)
    : path.posix.basename(targetPath, ".md");

  if (!staleClaim.trim()) {
    return {
      targetPath,
      targetTitle,
      staleClaim,
      newFact,
      authoritative: null,
      restatements: [],
      historicalPreserved: [],
      totalScanned: input.pages.length,
      totalAffected: 0,
    };
  }

  let authoritative: FactSweepEdit | null = null;
  const restatements: FactSweepEdit[] = [];
  const historicalPreserved: FactSweepHistoricalRecord[] = [];

  for (const page of input.pages) {
    const normalizedPath = normalizePagePath(page.path);

    if (normalizedPath === targetPath) {
      const result = replaceInMarkdownProse(page.markdown, staleClaim, newFact);
      if (result.matchCount > 0) {
        authoritative = {
          path: normalizedPath,
          classification: "authoritative",
          matchCount: result.matchCount,
          ...(page.versionHash !== undefined
            ? { baseVersionHash: page.versionHash }
            : {}),
          beforeMarkdown: page.markdown,
          afterMarkdown: result.markdown,
        };
      }
      continue;
    }

    const historicalReason = getHistoricalReason(normalizedPath, page.markdown);
    if (historicalReason !== null) {
      const scan = replaceInMarkdownProse(
        page.markdown,
        staleClaim,
        staleClaim,
      );
      if (scan.matchCount > 0) {
        historicalPreserved.push({
          path: normalizedPath,
          reason: historicalReason,
          matchCount: scan.matchCount,
        });
      }
      continue;
    }

    const relativePathToTarget = computeRelativeTargetPath(
      normalizedPath,
      targetPath,
    );
    const restatementReplacement = `${newFact} (see [${targetTitle}](${relativePathToTarget}))`;
    const result = replaceInMarkdownProse(
      page.markdown,
      staleClaim,
      restatementReplacement,
    );
    if (result.matchCount > 0) {
      restatements.push({
        path: normalizedPath,
        classification: "restatement",
        matchCount: result.matchCount,
        ...(page.versionHash !== undefined
          ? { baseVersionHash: page.versionHash }
          : {}),
        beforeMarkdown: page.markdown,
        afterMarkdown: result.markdown,
      });
    }
  }

  return {
    targetPath,
    targetTitle,
    staleClaim,
    newFact,
    authoritative,
    restatements,
    historicalPreserved,
    totalScanned: input.pages.length,
    totalAffected: (authoritative ? 1 : 0) + restatements.length,
  };
}
