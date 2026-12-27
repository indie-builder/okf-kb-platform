import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  extractMarkdownLinks,
  isCurrentOkfStatus,
  normalizeSearchText,
  parseFrontmatterFields,
  parseMarkdownSections,
  splitFrontmatter,
  splitH2Sections,
  type ParsedHeadingSection,
  type WikiSearchUnit,
} from "@okf-kb/okf-core";
import {
  RETRIEVAL_LIMITS,
  type CitationTrustStatus,
  type ContextPackBudget,
  type KbCitation,
  type KbSearchMode,
  type KbSearchResponse,
  type KbSearchResult,
} from "@okf-kb/shared";
import { CliError } from "./args.js";

const EXCLUDED_DIRS = new Set([".git", "node_modules"]);
const EXCLUDED_FILES = new Set(["index.md", "log.md", "INSTRUCTIONS.md"]);
const BOILERPLATE_HEADING =
  /^(related (pages|reading|links)|see also|navigation)$/iu;
const WIKILINK_PATTERN = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/gu;
const CJK_RUN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const LATIN_WORD_PATTERN = /[a-z0-9]+/gu;
const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from how i in is it of on or our that the their this to was we what when where which why with your".split(
    " ",
  ),
);

const BM25_K1 = 1.2;
const BM25_B = 0.75;
const DEFAULT_LOCAL_MAX_TOKENS = 8_000;
const DEFAULT_LOCAL_MAX_PAGES = 12;
const DEMOTED_LIFECYCLE_MULTIPLIER = 0.4;
const DEMOTED_LIFECYCLE_STATUSES = new Set([
  "deprecated",
  "archived",
  "superseded",
]);

export type LocalEpistemicRelation =
  "supersedes" | "contradicts" | "corroborates" | "extends" | "complements";

export type LocalNeighborRelation = LocalEpistemicRelation | "link";

const EPISTEMIC_EDGE_WEIGHTS: Record<LocalNeighborRelation, number> = {
  supersedes: 0.85,
  contradicts: 0.48,
  corroborates: 0.42,
  extends: 0.38,
  complements: 0.28,
  link: 0.1,
};

const EPISTEMIC_RELATION_KEY_MAP: ReadonlyArray<
  readonly [LocalEpistemicRelation, readonly string[]]
> = [
  ["supersedes", ["supersedes", "x-kc-supersedes", "x_kc_supersedes"]],
  ["contradicts", ["contradicts", "x-kc-contradicts", "x_kc_contradicts"]],
  ["corroborates", ["corroborates", "x-kc-corroborates", "x_kc_corroborates"]],
  ["extends", ["extends", "x-kc-extends", "x_kc_extends"]],
  ["complements", ["complements", "x-kc-complements", "x_kc_complements"]],
];

const SUPERSEDED_BY_KEYS = [
  "superseded_by",
  "x-kc-superseded-by",
  "x-kc-superseded_by",
  "x_kc_superseded_by",
] as const;

const RELATION_CONTAINER_KEYS = [
  "relations",
  "x-kc-relations",
  "x_kc_relations",
] as const;

export interface LocalSearchOptions {
  query: string;
  paths?: readonly string[];
  limit?: number;
  mode?: KbSearchMode;
}

export type LocalContextMatchReason =
  "file_match" | "search_match" | "link_neighbor";

export interface LocalContextPackOptions {
  query?: string;
  activeFiles?: readonly string[];
  gitDiff?: string;
  maxTokens?: number;
  maxPages?: number;
  includeNeighbors?: boolean;
  includeProvenance?: boolean;
}

export interface LocalContextMatchedPage {
  kbId: string;
  kbName: string;
  page: string;
  title: string;
  reason: LocalContextMatchReason;
  score: number;
  sections: string[];
  trustStatus?: CitationTrustStatus;
  status?: string;
}

export interface LocalContextNeighborPage {
  kbId: string;
  page: string;
  title: string;
  description?: string;
  reason: "link_neighbor";
  relation?: LocalNeighborRelation;
  weight?: number;
}

export interface LocalContextPackResponse {
  packedMarkdown: string;
  budget: ContextPackBudget;
  matchedPages: LocalContextMatchedPage[];
  neighborPages: LocalContextNeighborPage[];
  citations: KbCitation[];
  warnings: string[];
}

interface RawEpistemicRelation {
  relation: LocalEpistemicRelation;
  target: string;
  inverseSupersedes?: boolean;
}

interface LocalOkfPage {
  path: string;
  title: string;
  description: string;
  status?: string;
  supersededBy?: string;
  rawSupersededBy?: string;
  rawRelations: RawEpistemicRelation[];
  rawSources: string[];
  sourcePaths: string[];
  tags: string[];
  body: string;
  parsedSections: ParsedHeadingSection[];
  units: WikiSearchUnit[];
  trustStatus: CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  staleAfter?: string;
  links: string[];
  backlinks: string[];
  neighborEdges: Map<string, LocalNeighborRelation>;
  contradictsPeers: Set<string>;
}

interface LocalOkfBundle {
  rootDir: string;
  bundleName: string;
  pages: LocalOkfPage[];
  units: WikiSearchUnit[];
  pageByPath: Map<string, LocalOkfPage>;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function normalizePathValue(raw: string): string {
  return raw
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .split("#", 1)[0]
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "")
    .replace(/^\/+/u, "")
    .toLowerCase();
}

function pathsMatch(candidatePath: string, targetPath: string): boolean {
  if (!candidatePath || !targetPath) return false;
  if (candidatePath === targetPath) return true;
  if (candidatePath.endsWith(`/${targetPath}`)) return true;
  if (targetPath.endsWith(`/${candidatePath}`)) return true;
  if (candidatePath.startsWith(`${targetPath}/`)) return true;
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isDemotedLifecycleStatus(status: string | undefined): boolean {
  return status !== undefined && DEMOTED_LIFECYCLE_STATUSES.has(status);
}

function lifecycleMultiplier(status: string | undefined): number {
  return isDemotedLifecycleStatus(status) ? DEMOTED_LIFECYCLE_MULTIPLIER : 1;
}

function isEpistemicRelation(value: string): value is LocalEpistemicRelation {
  return (
    value === "supersedes" ||
    value === "contradicts" ||
    value === "corroborates" ||
    value === "extends" ||
    value === "complements"
  );
}

function normalizeRelationTarget(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const unwrapped =
    trimmed.startsWith("[[") && trimmed.endsWith("]]")
      ? trimmed.slice(2, -2).split("|", 1)[0]
      : trimmed;
  const cleaned = unwrapped.split("#", 1)[0].trim();
  return cleaned || undefined;
}

function extractRelationTargets(value: unknown): string[] {
  if (typeof value === "string") {
    const normalized = normalizeRelationTarget(value);
    return normalized ? [normalized] : [];
  }
  if (Array.isArray(value)) {
    return [
      ...new Set(value.flatMap((entry) => extractRelationTargets(entry))),
    ];
  }
  if (isRecord(value)) {
    const candidate =
      stringField(value.target) ??
      stringField(value.page) ??
      stringField(value.path) ??
      stringField(value.ref) ??
      stringField(value.resource);
    const normalized = candidate
      ? normalizeRelationTarget(candidate)
      : undefined;
    return normalized ? [normalized] : [];
  }
  return [];
}

function extractEpistemicMetadata(fields: Record<string, unknown>): {
  rawSupersededBy?: string;
  rawRelations: RawEpistemicRelation[];
} {
  const rawRelations: RawEpistemicRelation[] = [];
  const supersededByTargets = SUPERSEDED_BY_KEYS.flatMap((key) =>
    extractRelationTargets(fields[key]),
  );
  let rawSupersededBy = supersededByTargets[0];

  for (const target of supersededByTargets) {
    rawRelations.push({
      relation: "supersedes",
      target,
      inverseSupersedes: true,
    });
  }

  for (const [relation, keys] of EPISTEMIC_RELATION_KEY_MAP) {
    for (const key of keys) {
      for (const target of extractRelationTargets(fields[key])) {
        rawRelations.push({ relation, target });
      }
    }
  }

  for (const containerKey of RELATION_CONTAINER_KEYS) {
    const container = fields[containerKey];
    if (Array.isArray(container)) {
      for (const entry of container) {
        if (!isRecord(entry)) continue;
        const relRaw = (
          stringField(entry.type) ??
          stringField(entry.relation) ??
          stringField(entry.kind)
        )?.toLowerCase();
        if (!relRaw) continue;
        const isSupersededBy =
          relRaw === "superseded_by" || relRaw === "superseded-by";
        const relation: LocalEpistemicRelation | undefined = isSupersededBy
          ? "supersedes"
          : isEpistemicRelation(relRaw)
            ? relRaw
            : undefined;
        if (!relation) continue;
        for (const target of extractRelationTargets(entry)) {
          if (isSupersededBy && !rawSupersededBy) {
            rawSupersededBy = target;
          }
          rawRelations.push({
            relation,
            target,
            ...(isSupersededBy ? { inverseSupersedes: true } : {}),
          });
        }
      }
    } else if (isRecord(container)) {
      for (const [key, value] of Object.entries(container)) {
        const normalizedKey = key
          .trim()
          .toLowerCase()
          .replace(/^x[-_]kc[-_]/u, "");
        const isSupersededBy =
          normalizedKey === "superseded_by" ||
          normalizedKey === "superseded-by";
        const relation: LocalEpistemicRelation | undefined = isSupersededBy
          ? "supersedes"
          : isEpistemicRelation(normalizedKey)
            ? normalizedKey
            : undefined;
        if (!relation) continue;
        for (const target of extractRelationTargets(value)) {
          if (isSupersededBy && !rawSupersededBy) {
            rawSupersededBy = target;
          }
          rawRelations.push({
            relation,
            target,
            ...(isSupersededBy ? { inverseSupersedes: true } : {}),
          });
        }
      }
    }
  }

  return {
    ...(rawSupersededBy ? { rawSupersededBy } : {}),
    rawRelations,
  };
}

function extractRawSources(fields: Record<string, unknown>): string[] {
  const raw = fields.sources;
  const list = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  const resources: string[] = [];
  for (const entry of list) {
    if (typeof entry === "string" && entry.trim()) {
      resources.push(entry.trim());
    } else if (isRecord(entry)) {
      const resource = stringField(entry.resource);
      if (resource) resources.push(resource);
    }
  }
  return [...new Set(resources)];
}

function extractTags(fields: Record<string, unknown>): string[] {
  if (typeof fields.tags === "string" && fields.tags.trim()) {
    return [fields.tags.trim()];
  }
  if (!Array.isArray(fields.tags)) return [];
  return fields.tags
    .filter(
      (item): item is string =>
        typeof item === "string" && item.trim().length > 0,
    )
    .map((item) => item.trim());
}

function extractActorTimestamp(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const timestamps = value
      .map((item) => extractActorTimestamp(item))
      .filter((item): item is string => item !== undefined);
    return timestamps[timestamps.length - 1];
  }
  if (!isRecord(value)) return undefined;
  return stringField(value.at);
}

function computeTrustStatus(fields: Record<string, unknown>): {
  trustStatus: CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  staleAfter?: string;
} {
  const staleAfter = stringField(fields.stale_after);
  const verifiedAt = extractActorTimestamp(fields.verified);
  const generatedAt = extractActorTimestamp(fields.generated);
  const hasVerified =
    fields.verified !== undefined &&
    (!Array.isArray(fields.verified) || fields.verified.length > 0);

  if (staleAfter) {
    const parsedTime = Date.parse(staleAfter);
    if (Number.isFinite(parsedTime) && parsedTime < Date.now()) {
      return {
        trustStatus: "stale",
        ...(verifiedAt ? { verifiedAt } : {}),
        ...(generatedAt ? { generatedAt } : {}),
        staleAfter,
      };
    }
  }

  return {
    trustStatus: hasVerified ? "verified" : "generated",
    ...(verifiedAt ? { verifiedAt } : {}),
    ...(generatedAt ? { generatedAt } : {}),
    ...(staleAfter ? { staleAfter } : {}),
  };
}

function firstH1Heading(body: string): string | undefined {
  const match = /^#\s+(.+?)\s*$/mu.exec(body);
  return match ? match[1].trim() : undefined;
}

async function collectMarkdownFiles(
  rootDir: string,
  currentDir: string,
  out: string[],
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      await collectMarkdownFiles(
        rootDir,
        path.join(currentDir, entry.name),
        out,
      );
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith(".md")) continue;
    if (EXCLUDED_FILES.has(entry.name)) continue;
    const absPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, absPath).split(path.sep).join("/");
    out.push(relPath);
  }
}

function extractWikilinks(body: string): string[] {
  const targets: string[] = [];
  for (const match of body.matchAll(WIKILINK_PATTERN)) {
    const raw = match[1]?.trim();
    if (raw) targets.push(raw);
  }
  return targets;
}

function resolvePageLinks(pages: LocalOkfPage[]): void {
  const exactMap = new Map<string, LocalOkfPage>();
  const stemMap = new Map<string, LocalOkfPage>();
  const baseMap = new Map<string, LocalOkfPage>();

  for (const page of pages) {
    const lowerPath = page.path.toLowerCase();
    const stem = lowerPath.replace(/\.md$/u, "");
    const base = path.posix.basename(stem);
    exactMap.set(lowerPath, page);
    stemMap.set(stem, page);
    if (!baseMap.has(base)) {
      baseMap.set(base, page);
    }
  }

  const findTarget = (
    fromPage: LocalOkfPage,
    rawLink: string,
    isWikilink: boolean,
  ): LocalOkfPage | undefined => {
    if (!isWikilink && /^[a-z][a-z0-9+.-]*:/iu.test(rawLink)) {
      return undefined;
    }
    let decoded = rawLink.trim();
    if (!isWikilink) {
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        decoded = rawLink.trim();
      }
    }
    decoded = decoded.split("#", 1)[0].replaceAll("\\", "/").trim();
    if (!decoded) return undefined;

    const fromDir = path.posix.dirname(fromPage.path);
    const resolvedRelative = path.posix
      .normalize(fromDir === "." ? decoded : path.posix.join(fromDir, decoded))
      .replace(/^\/+/u, "")
      .toLowerCase();
    const rootRelative = decoded.replace(/^\/+/u, "").toLowerCase();

    const directCandidates = [
      resolvedRelative,
      resolvedRelative.endsWith(".md")
        ? resolvedRelative
        : `${resolvedRelative}.md`,
      rootRelative,
      rootRelative.endsWith(".md") ? rootRelative : `${rootRelative}.md`,
    ];

    for (const candidate of directCandidates) {
      const hit = exactMap.get(candidate);
      if (hit) return hit;
    }

    const stemCandidates = [
      resolvedRelative.replace(/\.md$/u, ""),
      rootRelative.replace(/\.md$/u, ""),
    ];
    for (const candidate of stemCandidates) {
      const hit = stemMap.get(candidate);
      if (hit) return hit;
    }

    if (isWikilink) {
      const base = path.posix.basename(rootRelative.replace(/\.md$/u, ""));
      return baseMap.get(base);
    }

    return undefined;
  };

  const recordNeighborEdge = (
    page: LocalOkfPage,
    peerPath: string,
    relation: LocalNeighborRelation,
  ): void => {
    const existing = page.neighborEdges.get(peerPath);
    if (
      !existing ||
      EPISTEMIC_EDGE_WEIGHTS[relation] > EPISTEMIC_EDGE_WEIGHTS[existing]
    ) {
      page.neighborEdges.set(peerPath, relation);
    }
  };

  for (const page of pages) {
    if (page.rawSupersededBy) {
      const target = findTarget(page, page.rawSupersededBy, true);
      page.supersededBy = target ? target.path : page.rawSupersededBy;
    }

    const linked = new Set<string>();
    const addEdge = (target: LocalOkfPage | undefined): void => {
      if (!target || target.path === page.path || linked.has(target.path)) {
        return;
      }
      linked.add(target.path);
      page.links.push(target.path);
      target.backlinks.push(page.path);
      recordNeighborEdge(page, target.path, "link");
      recordNeighborEdge(target, page.path, "link");
    };

    for (const mdLink of extractMarkdownLinks(page.body)) {
      addEdge(findTarget(page, mdLink, false));
    }
    for (const wikiLink of extractWikilinks(page.body)) {
      addEdge(findTarget(page, wikiLink, true));
    }

    for (const rel of page.rawRelations) {
      const target = findTarget(page, rel.target, true);
      if (!target || target.path === page.path) continue;
      recordNeighborEdge(page, target.path, rel.relation);
      recordNeighborEdge(target, page.path, rel.relation);
      if (rel.relation === "contradicts") {
        page.contradictsPeers.add(target.path);
        target.contradictsPeers.add(page.path);
      }
      if (
        rel.relation === "supersedes" &&
        !rel.inverseSupersedes &&
        isDemotedLifecycleStatus(target.status) &&
        !target.supersededBy
      ) {
        target.supersededBy = page.path;
      }
    }
  }
}

async function loadLocalOkfBundle(dir: string): Promise<LocalOkfBundle> {
  const rootDir = path.resolve(dir);
  let info;
  try {
    info = await stat(rootDir);
  } catch {
    throw new CliError(`Local OKF directory not found: ${rootDir}`);
  }
  if (!info.isDirectory()) {
    throw new CliError(`Local OKF path is not a directory: ${rootDir}`);
  }

  const relPaths: string[] = [];
  await collectMarkdownFiles(rootDir, rootDir, relPaths);
  relPaths.sort((a, b) => a.localeCompare(b));

  const pages: LocalOkfPage[] = [];
  const units: WikiSearchUnit[] = [];

  for (const relPath of relPaths) {
    const absPath = path.join(rootDir, ...relPath.split("/"));
    const raw = await readFile(absPath, "utf8");
    const fields = parseFrontmatterFields(raw) ?? {};
    const status = stringField(fields.status)?.toLowerCase();
    if (
      !isCurrentOkfStatus(fields.status) &&
      !isDemotedLifecycleStatus(status)
    ) {
      continue;
    }

    const { body } = splitFrontmatter(raw);
    const trimmedBody = body.trim();
    if (!trimmedBody) continue;

    const title =
      stringField(fields.title) ??
      firstH1Heading(trimmedBody) ??
      path.posix.basename(relPath, ".md");
    const description = stringField(fields.description) ?? "";
    const epistemic = extractEpistemicMetadata(fields);
    const rawSources = extractRawSources(fields);
    const sourcePaths = [
      ...new Set(
        rawSources
          .map((resource) => normalizePathValue(resource))
          .filter((item) => item.length > 0),
      ),
    ];
    const tags = extractTags(fields);
    const trust = computeTrustStatus(fields);
    const parsedSections = parseMarkdownSections(raw);
    const rawUnits = splitH2Sections(raw, relPath, {
      includeNonCurrent: true,
    });

    const enrichedUnits = rawUnits.map((unit) => {
      const mergedSources = [...new Set([...unit.sourcePaths, ...sourcePaths])];
      const identifiers = [relPath, ...tags, ...mergedSources].join(" ");
      return {
        ...unit,
        title,
        description,
        sourcePaths: mergedSources,
        identifiers,
      };
    });

    const page: LocalOkfPage = {
      path: relPath,
      title,
      description,
      ...(status ? { status } : {}),
      ...(epistemic.rawSupersededBy
        ? { rawSupersededBy: epistemic.rawSupersededBy }
        : {}),
      rawRelations: epistemic.rawRelations,
      rawSources,
      sourcePaths,
      tags,
      body: trimmedBody,
      parsedSections,
      units: enrichedUnits,
      trustStatus: trust.trustStatus,
      ...(trust.verifiedAt ? { verifiedAt: trust.verifiedAt } : {}),
      ...(trust.generatedAt ? { generatedAt: trust.generatedAt } : {}),
      ...(trust.staleAfter ? { staleAfter: trust.staleAfter } : {}),
      links: [],
      backlinks: [],
      neighborEdges: new Map(),
      contradictsPeers: new Set(),
    };

    pages.push(page);
    units.push(...enrichedUnits);
  }

  resolvePageLinks(pages);

  return {
    rootDir,
    bundleName: path.basename(rootDir) || "local",
    pages,
    units,
    pageByPath: new Map(pages.map((page) => [page.path, page])),
  };
}

function tokenizeBm25(text: string, filterStopWords: boolean): string[] {
  const normalized = normalizeSearchText(text).toLowerCase();
  const latinRaw = normalized.match(LATIN_WORD_PATTERN) ?? [];
  const latinFiltered = filterStopWords
    ? latinRaw.filter((token) => !STOP_WORDS.has(token))
    : latinRaw;
  const latin = latinFiltered.length > 0 ? latinFiltered : latinRaw;

  const cjkTokens: string[] = [];
  for (const match of text.matchAll(CJK_RUN_PATTERN)) {
    const run = match[0];
    const chars = [...run];
    if (chars.length === 1) {
      cjkTokens.push(chars[0]);
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        cjkTokens.push(`${chars[i]}${chars[i + 1]}`);
      }
    }
  }

  return [...latin, ...cjkTokens];
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let offset = 0;
  while (true) {
    const index = haystack.indexOf(needle, offset);
    if (index === -1) break;
    count += 1;
    offset = index + needle.length;
  }
  return count;
}

function countPathHintMatches(
  unit: WikiSearchUnit,
  normalizedHints: readonly string[],
): number {
  if (normalizedHints.length === 0) return 0;
  const pageLower = normalizePathValue(unit.page);
  let matches = 0;
  for (const hint of normalizedHints) {
    const matched =
      pathsMatch(pageLower, hint) ||
      unit.sourcePaths.some((sourcePath) => pathsMatch(sourcePath, hint));
    if (matched) matches += 1;
  }
  return matches;
}

function scoreUnits(
  bundle: LocalOkfBundle,
  options: LocalSearchOptions,
): KbSearchResponse {
  const query = options.query.trim();
  const mode: KbSearchMode = options.mode ?? "bm25";
  const limit = Math.min(
    RETRIEVAL_LIMITS.searchResults,
    Math.max(1, options.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
  );
  const normalizedHints = (options.paths ?? [])
    .map((hint) => normalizePathValue(hint))
    .filter((hint) => hint.length > 0);

  if (!query || bundle.units.length === 0) {
    return { results: [], total: 0 };
  }

  const scored: Array<{ unit: WikiSearchUnit; score: number }> = [];

  if (mode === "exact") {
    const needle = query.toLowerCase();
    for (const unit of bundle.units) {
      const titleHits = countOccurrences(unit.title.toLowerCase(), needle);
      const headingHits = countOccurrences(unit.heading.toLowerCase(), needle);
      const descHits = countOccurrences(unit.description.toLowerCase(), needle);
      const proseHits = countOccurrences(unit.prose.toLowerCase(), needle);
      const idHits = countOccurrences(unit.identifiers.toLowerCase(), needle);
      const totalHits = titleHits + headingHits + descHits + proseHits + idHits;
      if (totalHits === 0) continue;

      let score =
        proseHits +
        titleHits * 3 +
        headingHits * 2.5 +
        descHits * 1.5 +
        idHits * 2;
      const hintMatches = countPathHintMatches(unit, normalizedHints);
      if (hintMatches > 0) {
        score = score * (1 + 0.35 * hintMatches) + 1.5 * hintMatches;
      }
      score *= lifecycleMultiplier(bundle.pageByPath.get(unit.page)?.status);
      scored.push({ unit, score: Number(score.toFixed(6)) });
    }
  } else {
    const queryTerms = [...new Set(tokenizeBm25(query, true))];
    if (queryTerms.length === 0) {
      return { results: [], total: 0 };
    }

    const docEntries = bundle.units.map((unit) => {
      const tf = new Map<string, number>();
      let length = 0;
      const addWeighted = (tokens: readonly string[], weight: number): void => {
        for (const token of tokens) {
          tf.set(token, (tf.get(token) ?? 0) + weight);
          length += weight;
        }
      };

      addWeighted(tokenizeBm25(unit.prose, false), 1);
      addWeighted(tokenizeBm25(unit.title, false), 2.5);
      addWeighted(tokenizeBm25(unit.heading, false), 2.5);
      addWeighted(tokenizeBm25(unit.description, false), 1.5);
      addWeighted(tokenizeBm25(unit.identifiers, false), 1.5);

      return { unit, tf, length };
    });

    const totalDocs = docEntries.length;
    const avgDocLength =
      docEntries.reduce((sum, entry) => sum + entry.length, 0) /
        Math.max(1, totalDocs) || 1;

    const df = new Map<string, number>();
    for (const term of queryTerms) {
      let count = 0;
      for (const entry of docEntries) {
        if (entry.tf.has(term)) count += 1;
      }
      df.set(term, count);
    }

    const queryLower = query.toLowerCase();
    for (const entry of docEntries) {
      let bm25 = 0;
      for (const term of queryTerms) {
        const termFreq = entry.tf.get(term) ?? 0;
        if (termFreq === 0) continue;
        const docFreq = df.get(term) ?? 0;
        const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
        const numerator = termFreq * (BM25_K1 + 1);
        const denominator =
          termFreq +
          BM25_K1 * (1 - BM25_B + BM25_B * (entry.length / avgDocLength));
        bm25 += idf * (numerator / denominator);
      }

      if (bm25 <= 0) continue;

      if (
        entry.unit.title.toLowerCase().includes(queryLower) ||
        entry.unit.heading.toLowerCase().includes(queryLower)
      ) {
        bm25 *= 1.25;
      }

      const hintMatches = countPathHintMatches(entry.unit, normalizedHints);
      if (hintMatches > 0) {
        bm25 = bm25 * (1 + 0.35 * hintMatches) + 1.5 * hintMatches;
      }

      bm25 *= lifecycleMultiplier(
        bundle.pageByPath.get(entry.unit.page)?.status,
      );

      scored.push({ unit: entry.unit, score: Number(bm25.toFixed(6)) });
    }
  }

  scored.sort(
    (left, right) =>
      right.score - left.score ||
      left.unit.page.localeCompare(right.unit.page) ||
      left.unit.section.localeCompare(right.unit.section),
  );

  const results: KbSearchResult[] = scored
    .slice(0, limit)
    .map(({ unit, score }) => {
      const page = bundle.pageByPath.get(unit.page);
      const sources = page?.rawSources ?? unit.sourcePaths;
      return {
        kind: "section",
        kbId: "local",
        kbName: bundle.bundleName,
        page: unit.page,
        section: unit.section,
        ref: [unit.ref],
        title: unit.title,
        ...(unit.heading ? { heading: unit.heading } : {}),
        ...(unit.description ? { description: unit.description } : {}),
        content: unit.prose,
        score,
        ...(sources.length > 0 ? { sources } : {}),
      };
    });

  return {
    results,
    total: scored.length,
  };
}

export async function searchLocalOkfBundle(
  dir: string,
  options: LocalSearchOptions,
): Promise<KbSearchResponse> {
  const bundle = await loadLocalOkfBundle(dir);
  return scoreUnits(bundle, options);
}

function extractDiffPaths(gitDiff?: string): string[] {
  if (!gitDiff) return [];
  const found = new Set<string>();
  for (const line of gitDiff.split(/\r?\n/u)) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/u.exec(line);
    if (gitHeader) {
      if (gitHeader[1] && gitHeader[1] !== "/dev/null") {
        found.add(normalizePathValue(gitHeader[1]));
      }
      if (gitHeader[2] && gitHeader[2] !== "/dev/null") {
        found.add(normalizePathValue(gitHeader[2]));
      }
      continue;
    }
    const plusHeader = /^\+\+\+ b\/(.+)$/u.exec(line);
    if (plusHeader && plusHeader[1] !== "/dev/null") {
      found.add(normalizePathValue(plusHeader[1]));
      continue;
    }
    const minusHeader = /^--- a\/(.+)$/u.exec(line);
    if (minusHeader && minusHeader[1] !== "/dev/null") {
      found.add(normalizePathValue(minusHeader[1]));
    }
  }
  return [...found].filter((item) => item.length > 0);
}

function deriveFallbackQuery(
  targetPaths: readonly string[],
  gitDiff?: string,
): string {
  const parts: string[] = [];
  for (const filePath of targetPaths.slice(0, 10)) {
    parts.push(filePath.replace(/\.[^./]+$/u, ""));
  }
  if (gitDiff) {
    const addedLines = gitDiff
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .slice(0, 40)
      .map((line) => line.slice(1).trim())
      .filter((line) => line.length > 0);
    if (addedLines.length > 0) {
      parts.push(addedLines.join(" ").slice(0, 400));
    }
  }
  return parts.join(" ").trim();
}

function selectPageSections(
  page: LocalOkfPage,
  preferredAnchors: readonly string[],
  reason: LocalContextMatchReason,
): Array<{ anchor: string; heading?: string; content: string }> {
  const byAnchor = new Map(
    page.parsedSections.map((sec) => [sec.anchor.toLowerCase(), sec]),
  );
  const selected: Array<{ anchor: string; heading?: string; content: string }> =
    [];
  const picked = new Set<string>();

  for (const anchor of preferredAnchors) {
    const found = byAnchor.get(anchor.toLowerCase());
    if (found && !picked.has(found.anchor)) {
      picked.add(found.anchor);
      selected.push({
        anchor: found.anchor,
        ...(found.heading ? { heading: found.heading } : {}),
        content: found.raw,
      });
    }
  }

  const h2Sections = page.parsedSections.filter(
    (sec) => sec.depth === 2 && !BOILERPLATE_HEADING.test(sec.heading.trim()),
  );
  const pool = h2Sections.length > 0 ? h2Sections : page.parsedSections;
  const maxSections = reason === "file_match" ? 4 : 2;

  for (const sec of pool) {
    if (selected.length >= maxSections) break;
    if (picked.has(sec.anchor)) continue;
    picked.add(sec.anchor);
    selected.push({
      anchor: sec.anchor,
      ...(sec.heading ? { heading: sec.heading } : {}),
      content: sec.raw,
    });
  }

  if (selected.length === 0) {
    selected.push({
      anchor: "section",
      content: page.body,
    });
  }

  return selected;
}

export async function packLocalOkfContext(
  dir: string,
  options: LocalContextPackOptions = {},
): Promise<LocalContextPackResponse> {
  const maxTokens = options.maxTokens ?? DEFAULT_LOCAL_MAX_TOKENS;
  const maxPages = Math.max(1, options.maxPages ?? DEFAULT_LOCAL_MAX_PAGES);
  const includeNeighbors = options.includeNeighbors ?? true;
  const includeProvenance = options.includeProvenance ?? true;

  const bundle = await loadLocalOkfBundle(dir);
  if (bundle.pages.length === 0) {
    return {
      packedMarkdown: "",
      budget: { maxTokens, usedTokens: 0, truncated: false },
      matchedPages: [],
      neighborPages: [],
      citations: [],
      warnings: [`No OKF markdown pages found in ${bundle.rootDir}.`],
    };
  }

  const normalizedActive = (options.activeFiles ?? [])
    .map((item) => normalizePathValue(item))
    .filter((item) => item.length > 0);
  const diffPaths = extractDiffPaths(options.gitDiff);
  const targetPaths = [...new Set([...normalizedActive, ...diffPaths])];

  interface PageCandidate {
    page: LocalOkfPage;
    reason: "file_match" | "search_match";
    score: number;
    preferredSections: string[];
    matchedFiles: string[];
  }

  const candidateMap = new Map<string, PageCandidate>();

  if (targetPaths.length > 0) {
    for (const page of bundle.pages) {
      const pageLower = normalizePathValue(page.path);
      const matchedFiles = targetPaths.filter(
        (target) =>
          pathsMatch(pageLower, target) ||
          page.sourcePaths.some((sourcePath) => pathsMatch(sourcePath, target)),
      );
      if (matchedFiles.length === 0) continue;
      candidateMap.set(page.path, {
        page,
        reason: "file_match",
        score: Number(
          (
            (100 + matchedFiles.length * 10) *
            lifecycleMultiplier(page.status)
          ).toFixed(6),
        ),
        preferredSections: [],
        matchedFiles,
      });
    }
  }

  const trimmedQuery = options.query?.trim() ?? "";
  const effectiveQuery =
    trimmedQuery || deriveFallbackQuery(targetPaths, options.gitDiff);

  if (effectiveQuery) {
    const searchRes = scoreUnits(bundle, {
      query: effectiveQuery,
      paths: targetPaths,
      limit: RETRIEVAL_LIMITS.searchResults,
      mode: "bm25",
    });

    for (const hit of searchRes.results) {
      const page = bundle.pageByPath.get(hit.page);
      if (!page) continue;
      const existing = candidateMap.get(page.path);
      if (existing) {
        existing.score = Number((existing.score + hit.score).toFixed(6));
        if (!existing.preferredSections.includes(hit.section)) {
          existing.preferredSections.push(hit.section);
        }
      } else {
        candidateMap.set(page.path, {
          page,
          reason: "search_match",
          score: hit.score,
          preferredSections: [hit.section],
          matchedFiles: [],
        });
      }
    }
  }

  const ranked = [...candidateMap.values()]
    .sort((left, right) => {
      if (left.reason !== right.reason) {
        return left.reason === "file_match" ? -1 : 1;
      }
      return (
        right.score - left.score ||
        left.page.path.localeCompare(right.page.path)
      );
    })
    .slice(0, maxPages);

  const primaryPaths = new Set(ranked.map((item) => item.page.path));
  const neighborScores = new Map<
    string,
    { score: number; relation: LocalNeighborRelation; bestWeight: number }
  >();

  if (includeNeighbors) {
    for (const candidate of ranked) {
      for (const [neighborPath, relation] of candidate.page.neighborEdges) {
        if (primaryPaths.has(neighborPath)) continue;
        const neighborPage = bundle.pageByPath.get(neighborPath);
        if (!neighborPage) continue;
        const baseWeight = EPISTEMIC_EDGE_WEIGHTS[relation];
        const weighted = baseWeight * lifecycleMultiplier(neighborPage.status);
        const existing = neighborScores.get(neighborPath);
        if (existing) {
          existing.score = Number((existing.score + weighted).toFixed(6));
          if (baseWeight > existing.bestWeight) {
            existing.relation = relation;
            existing.bestWeight = baseWeight;
          }
        } else {
          neighborScores.set(neighborPath, {
            score: Number(weighted.toFixed(6)),
            relation,
            bestWeight: baseWeight,
          });
        }
      }
    }
  }

  const rankedNeighbors = [...neighborScores.entries()]
    .sort(
      (left, right) =>
        right[1].score - left[1].score ||
        right[1].bestWeight - left[1].bestWeight ||
        left[0].localeCompare(right[0]),
    )
    .flatMap(([neighborPath, meta]) => {
      const page = bundle.pageByPath.get(neighborPath);
      return page
        ? [{ page, relation: meta.relation, weight: meta.score }]
        : [];
    });

  const warnings: string[] = [];
  const matchedPages: LocalContextMatchedPage[] = [];
  const neighborPages: LocalContextNeighborPage[] = [];
  const citations: KbCitation[] = [];

  const headerLines = [
    `# OKF Local Context Pack (${bundle.bundleName})`,
    ...(trimmedQuery ? [`- Query: ${trimmedQuery}`] : []),
    ...(targetPaths.length > 0
      ? [`- Active files: ${targetPaths.slice(0, 10).join(", ")}`]
      : []),
  ];

  const blocks: string[] = [headerLines.join("\n")];
  let currentText = blocks[0];
  let truncated = false;

  const tryAppendBlock = (
    block: string,
    allowTruncate: boolean,
  ): { appended: boolean; wasTruncated: boolean } => {
    const candidate = currentText ? `${currentText}\n\n${block}` : block;
    if (estimateTokens(candidate) <= maxTokens) {
      blocks.push(block);
      currentText = candidate;
      return { appended: true, wasTruncated: false };
    }
    if (!allowTruncate) {
      truncated = true;
      return { appended: false, wasTruncated: true };
    }
    const maxChars = maxTokens * 4;
    const separatorChars = currentText ? 2 : 0;
    const suffix = "\n…(truncated)";
    const availableChars = maxChars - currentText.length - separatorChars;
    if (availableChars <= suffix.length + 48) {
      truncated = true;
      return { appended: false, wasTruncated: true };
    }
    const sliced = `${block.slice(0, availableChars - suffix.length).trimEnd()}${suffix}`;
    blocks.push(sliced);
    currentText = currentText ? `${currentText}\n\n${sliced}` : sliced;
    truncated = true;
    return { appended: true, wasTruncated: true };
  };

  let citationIndex = 1;
  const seenContradictions = new Set<string>();

  for (const candidate of ranked) {
    if (truncated) break;
    const page = candidate.page;

    if (page.trustStatus === "stale") {
      warnings.push(
        `[stale] ${page.path}: stale_after (${page.staleAfter}) has passed.`,
      );
    }
    if (isDemotedLifecycleStatus(page.status)) {
      const replacementNote = page.supersededBy
        ? `; superseded by ${page.supersededBy}`
        : "";
      warnings.push(
        `[${page.status}] ${page.path}: page is ${page.status}${replacementNote}.`,
      );
    } else if (page.status === "draft") {
      warnings.push(`[draft] ${page.path}: page status is draft.`);
    }
    for (const peerPath of [...page.contradictsPeers].sort((a, b) =>
      a.localeCompare(b),
    )) {
      const pairKey = [page.path, peerPath]
        .sort((a, b) => a.localeCompare(b))
        .join("\0");
      if (seenContradictions.has(pairKey)) continue;
      seenContradictions.add(pairKey);
      warnings.push(
        `[contradicts] ${page.path} contradicts ${peerPath}; reconcile conflicting guidance.`,
      );
    }

    const sections = selectPageSections(
      page,
      candidate.preferredSections,
      candidate.reason,
    );

    const metaParts = [
      `reason: ${candidate.reason}`,
      `score: ${candidate.score}`,
      ...(page.status ? [`status: ${page.status}`] : []),
      ...(includeProvenance ? [`trust: ${page.trustStatus}`] : []),
    ];
    const pageHeaderLines = [
      `## ${page.title} (\`${page.path}\`)`,
      `_${metaParts.join(" | ")}_`,
      ...(page.description ? [page.description] : []),
      ...(includeProvenance && page.rawSources.length > 0
        ? [`Sources: ${page.rawSources.join(", ")}`]
        : []),
    ];

    const headerRes = tryAppendBlock(pageHeaderLines.join("\n"), false);
    if (!headerRes.appended) break;

    const includedAnchors: string[] = [];
    for (const sec of sections) {
      const secRes = tryAppendBlock(sec.content, true);
      if (secRes.appended) {
        includedAnchors.push(sec.anchor);
        citations.push({
          index: citationIndex,
          kbId: "local",
          kbName: bundle.bundleName,
          page: page.path,
          section: sec.anchor,
          ...(sec.heading ? { heading: sec.heading } : {}),
          ref: `${page.path}#${sec.anchor}`,
          title: page.title,
          trustStatus: page.trustStatus,
          ...(page.verifiedAt ? { verifiedAt: page.verifiedAt } : {}),
          ...(page.generatedAt ? { generatedAt: page.generatedAt } : {}),
          ...(page.rawSources.length > 0 ? { sources: page.rawSources } : {}),
        });
        citationIndex += 1;
      }
      if (secRes.wasTruncated) break;
    }

    matchedPages.push({
      kbId: "local",
      kbName: bundle.bundleName,
      page: page.path,
      title: page.title,
      reason: candidate.reason,
      score: candidate.score,
      sections: includedAnchors,
      trustStatus: page.trustStatus,
      ...(page.status ? { status: page.status } : {}),
    });
  }

  if (includeNeighbors && rankedNeighbors.length > 0 && !truncated) {
    const neighborLines: string[] = [];
    for (const entry of rankedNeighbors) {
      const neighbor = entry.page;
      const summary =
        neighbor.description ||
        neighbor.body.replace(/\s+/gu, " ").trim().slice(0, 180);
      const badge =
        entry.relation === "link"
          ? "link_neighbor"
          : `link_neighbor:${entry.relation}`;
      const line = `- **${neighbor.title}** (\`${neighbor.path}\`) [${badge}]${summary ? `: ${summary}` : ""}`;
      const sectionPreview = `## Related Neighbor Pages\n\n${[...neighborLines, line].join("\n")}`;
      const candidateText = currentText
        ? `${currentText}\n\n${sectionPreview}`
        : sectionPreview;
      if (estimateTokens(candidateText) > maxTokens) {
        truncated = true;
        break;
      }
      neighborLines.push(line);
      neighborPages.push({
        kbId: "local",
        page: neighbor.path,
        title: neighbor.title,
        ...(neighbor.description ? { description: neighbor.description } : {}),
        reason: "link_neighbor",
        relation: entry.relation,
        weight: entry.weight,
      });
    }

    if (neighborLines.length > 0) {
      tryAppendBlock(
        `## Related Neighbor Pages\n\n${neighborLines.join("\n")}`,
        false,
      );
    }
  }

  const packedMarkdown = ranked.length > 0 ? currentText : "";
  const usedTokens = estimateTokens(packedMarkdown);

  if (ranked.length === 0) {
    warnings.push("No matching local OKF pages found for the given inputs.");
  }

  return {
    packedMarkdown,
    budget: {
      maxTokens,
      usedTokens,
      truncated,
    },
    matchedPages,
    neighborPages,
    citations,
    warnings,
  };
}
