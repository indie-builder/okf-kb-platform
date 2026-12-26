import { marked, type Token, type Tokens } from "marked";
import {
  isCurrentOkfStatus,
  parseFrontmatterFields,
  splitFrontmatter,
} from "./frontmatter.js";

const SYMBOL_ONLY_HEADING_ANCHOR = "section";
const DEFAULT_EXCERPT_CHARACTERS = 600;
const DEFAULT_MAX_QUERY_TERMS = 64;

const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from how i in is it of on or our that the their this to was we what when where which why with your".split(
    " ",
  ),
);

const BOILERPLATE_HEADING =
  /^(related (pages|reading|links)|see also|navigation)$/iu;

export interface ParsedHeadingSection {
  anchor: string;
  depth: number;
  heading: string;
  raw: string;
}

export interface WikiSearchUnit {
  ref: string;
  page: string;
  section: string;
  title: string;
  description: string;
  heading: string;
  prose: string;
  introductionOnly: boolean;
  identifiers: string;
  sourcePaths: string[];
  excerpt: string;
}

export interface SplitH2SectionsOptions {
  terms?: readonly string[];
  maxExcerptCharacters?: number;
  includeNonCurrent?: boolean;
}

interface LocatedHeading {
  anchor: string;
  depth: number;
  heading: string;
  index: number;
}

export function stripFrontmatter(markdown: string): string {
  return splitFrontmatter(markdown).body.trim();
}

export function normalizeSearchText(text: string): string {
  return `${text} ${text
    .replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
    .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu, "$1 $2")
    .replace(/[_./:#-]+/gu, " ")}`;
}

export function extractQueryTerms(
  query: string,
  maxTerms = DEFAULT_MAX_QUERY_TERMS,
): string[] {
  const all = [
    ...new Set(
      normalizeSearchText(query)
        .toLowerCase()
        .match(/[\p{L}\p{N}_]+/gu) ?? [],
    ),
  ].slice(0, maxTerms);
  const meaningful = all.filter((term) => !STOP_WORDS.has(term));
  return meaningful.length > 0 ? meaningful : all;
}

export function headingSlug(heading: Tokens.Heading): string {
  return slugifyHeadingText(inlineHeadingText(heading.tokens));
}

export function slugifyHeadingText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]|\p{Variation_Selector}/gu, "")
    .replace(/ /gu, "-");
}

export function parseMarkdownSections(
  markdown: string,
): ParsedHeadingSection[] {
  const body = stripFrontmatter(markdown);
  if (!body) return [];
  return headingSectionsFromTokens(marked.lexer(body));
}

export function splitH2Sections(
  markdown: string,
  pagePath: string,
  options: SplitH2SectionsOptions = {},
): WikiSearchUnit[] {
  const fields = parseFrontmatterFields(markdown) ?? {};
  if (!options.includeNonCurrent && !isCurrentOkfStatus(fields.status)) {
    return [];
  }
  const body = stripFrontmatter(markdown);
  if (!body) return [];

  const relativePage = pagePath.replace(/^\/+/u, "");
  const title = stringField(fields.title) ?? relativePage;
  const description = stringField(fields.description) ?? "";
  const tags = tagList(fields.tags);
  const sourcePaths = extractSourcePaths(fields);
  const tokens = marked.lexer(body);
  const headings = headingSectionsFromTokens(tokens);
  const h2Sections = headings.filter(
    ({ depth, heading }) =>
      depth === 2 && !BOILERPLATE_HEADING.test(heading.trim()),
  );
  const firstH1 = headings.find(({ depth }) => depth === 1);
  const pageTokens = firstH1 ? marked.lexer(firstH1.raw) : [];
  const introduction = pageTokens
    .slice(0, firstLevelTwoIndex(pageTokens))
    .filter((token) => token.type !== "heading")
    .map((token) => token.raw)
    .join("");

  const identifiers = [relativePage, ...tags, ...sourcePaths].join(" ");
  const terms = options.terms ?? [];
  const maxExcerptCharacters =
    options.maxExcerptCharacters ?? DEFAULT_EXCERPT_CHARACTERS;

  const toUnit = (
    section: ParsedHeadingSection,
    introductionOnly: boolean,
  ): WikiSearchUnit => ({
    ref: `${relativePage}#${section.anchor}`,
    page: relativePage,
    section: section.anchor,
    title,
    description,
    heading: section.depth === 1 ? "" : section.heading,
    prose: section.raw,
    introductionOnly,
    identifiers,
    sourcePaths,
    excerpt: extractRelevantExcerpt(section.raw, terms, maxExcerptCharacters),
  });

  if (h2Sections.length > 0) {
    const units = h2Sections.map((section) => toUnit(section, false));
    if (firstH1 && introduction.trim()) {
      units.unshift(toUnit({ ...firstH1, raw: introduction }, true));
    }
    return units;
  }

  if (firstH1) {
    return [toUnit({ ...firstH1, raw: body }, false)];
  }

  return [
    toUnit(
      {
        anchor: SYMBOL_ONLY_HEADING_ANCHOR,
        depth: 1,
        heading: title,
        raw: body,
      },
      false,
    ),
  ];
}

export function extractRelevantExcerpt(
  raw: string,
  terms: readonly string[] = [],
  maxCharacters = DEFAULT_EXCERPT_CHARACTERS,
): string {
  const blocks = marked
    .lexer(raw)
    .filter((token) => token.type !== "heading" && token.raw.trim());
  const best = blocks
    .map((block, index) => ({
      block,
      index,
      score: terms.reduce(
        (score, term) =>
          score +
          (normalizeSearchText(block.raw).toLowerCase().includes(term) ? 1 : 0),
        0,
      ),
    }))
    .sort(
      (left, right) => right.score - left.score || left.index - right.index,
    )[0]?.block.raw;

  if (!best) return "";
  const compact = best
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/[`*_>#|]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (compact.length <= maxCharacters) return compact;
  const shortened = compact.slice(0, maxCharacters + 1);
  const boundary = shortened.lastIndexOf(" ");
  return `${shortened.slice(0, boundary > 0 ? boundary : maxCharacters)}…`;
}

function headingSectionsFromTokens(tokens: Token[]): ParsedHeadingSection[] {
  const headings: LocatedHeading[] = [];
  const suffixes = new Map<string, number>();
  const taken = new Set<string>();

  for (const [index, token] of tokens.entries()) {
    if (token.type !== "heading") continue;
    const heading = token as Tokens.Heading;
    const base = headingSlug(heading);
    let anchor = base;
    let suffix = suffixes.get(base) ?? 0;
    while (taken.has(anchor)) {
      suffix += 1;
      anchor = `${base}-${suffix}`;
    }
    suffixes.set(base, suffix);
    taken.add(anchor);
    headings.push({
      anchor,
      depth: heading.depth,
      heading: heading.text,
      index,
    });
  }

  for (const unaddressable of headings) {
    if (unaddressable.anchor) continue;
    let fallback = SYMBOL_ONLY_HEADING_ANCHOR;
    for (let suffix = 1; taken.has(fallback); suffix += 1) {
      fallback = `${SYMBOL_ONLY_HEADING_ANCHOR}-${suffix}`;
    }
    taken.add(fallback);
    unaddressable.anchor = fallback;
  }

  return headings.map((heading) => {
    let end = heading.index + 1;
    while (end < tokens.length) {
      const next = tokens[end];
      if (
        next?.type === "heading" &&
        (next as Tokens.Heading).depth <= heading.depth
      ) {
        break;
      }
      end += 1;
    }
    return {
      anchor: heading.anchor,
      depth: heading.depth,
      heading: heading.heading,
      raw: tokens
        .slice(heading.index, end)
        .map((token) => token.raw)
        .join("")
        .trim(),
    };
  });
}

function firstLevelTwoIndex(tokens: Token[]): number {
  const index = tokens.findIndex(
    (token) =>
      token.type === "heading" && (token as Tokens.Heading).depth === 2,
  );
  return index === -1 ? tokens.length : index;
}

function inlineHeadingText(tokens: readonly Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === "html") return "";
      if ("tokens" in token && Array.isArray(token.tokens)) {
        return inlineHeadingText(token.tokens);
      }
      if ("text" in token && typeof token.text === "string") {
        return token.text;
      }
      return token.type === "br" ? " " : "";
    })
    .join("");
}

function extractSourcePaths(fields: Record<string, unknown>): string[] {
  if (!Array.isArray(fields.sources)) return [];
  return fields.sources.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const resource = (value as Record<string, unknown>).resource;
    if (typeof resource !== "string" || !resource.trim()) return [];
    return [
      resource
        .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
        .split("#", 1)[0]
        .replaceAll("\\", "/")
        .replace(/^\.\//u, "")
        .toLowerCase(),
    ];
  });
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function tagList(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}
