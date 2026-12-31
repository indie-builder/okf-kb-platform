import {
  extractQueryTerms,
  extractRelevantExcerpt,
  formatUntrustedSnippet,
  GitOkfStorage,
  isOkfConceptDocument,
  isRawPath,
  isWikiConceptPath,
  normalizeSearchText,
  type OkfStorageBackend,
  RAW_NOTE_WEIGHT,
  splitH2Sections,
  tokenizeOkfBm25,
} from "@okf-kb/okf-core";
import {
  type KbSearchMode,
  type KbSearchResponse,
  type KbSearchResult,
  type KnowledgeBase,
  RETRIEVAL_LIMITS,
} from "@okf-kb/shared";
import type { DatabaseStore, SectionIndexEntry } from "../db/types.js";
import type { Logger } from "../lib/logger.js";

type SearchInput = {
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  paths?: string[];
  limit?: number;
  mode?: KbSearchMode;
  includeRaw?: boolean;
  eligiblePages?: ReadonlySet<string>;
  kbNameById: ReadonlyMap<string, string>;
};

const sha256 = (s: string) =>
  new Bun.CryptoHasher("sha256").update(s).digest("hex");

export const hashSectionContent = (e: {
  title: string;
  heading: string;
  description: string;
  prose: string;
  identifiers?: string;
  sourcePaths?: readonly string[];
}) =>
  sha256(
    [
      e.title,
      e.heading,
      e.description,
      e.identifiers ?? "",
      (e.sourcePaths ?? []).join("\0"),
      e.prose,
    ].join("\0"),
  );

export function computePathBoost(
  sourcePaths: readonly string[],
  pagePath: string,
  hintPaths?: readonly string[],
): number {
  const hints = (hintPaths ?? [])
    .map((h) =>
      h
        .replaceAll("\\", "/")
        .replace(/^\/+|^\.\//u, "")
        .toLowerCase(),
    )
    .filter(Boolean);
  if (!hints.length) return 1;
  const page = pagePath.toLowerCase();
  return hints.some(
    (h) =>
      page.includes(h) || sourcePaths.some((s) => s.toLowerCase().includes(h)),
  )
    ? 1.45
    : 1;
}

export const hashSourceChunkContent = (sourceName: string, content: string) =>
  sha256(`${sourceName}\0${content}`);

const UTF8_STRICT_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

function decodeStrictUtf8Markdown(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    const text = UTF8_STRICT_DECODER.decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

async function listStorageFiles(storage: OkfStorageBackend): Promise<string[]> {
  if (storage.listAllFiles) return storage.listAllFiles("/");
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await storage.list(dir)) {
      const rel = entry.path.replace(/^\/+|\/+$/gu, "");
      const name = rel.slice(rel.lastIndexOf("/") + 1);
      if (!name || name.startsWith(".")) continue;
      if (entry.isDir) {
        await walk(`/${rel}`);
      } else {
        out.push(rel);
      }
    }
  };
  await walk("/");
  return out.sort((a, b) => a.localeCompare(b));
}

export class SectionIndexer {
  readonly logger?: Logger;

  constructor(
    private readonly db: DatabaseStore,
    options: { logger?: Logger } = {},
  ) {
    this.logger = options.logger;
  }

  async indexPage(
    kb: KnowledgeBase,
    pagePath: string,
    input: string | Uint8Array,
  ) {
    const page = pagePath.replace(/^\/+/u, "");
    const markdown =
      input instanceof Uint8Array
        ? decodeStrictUtf8Markdown(input)
        : input.includes("\0")
          ? null
          : input;
    if (markdown === null) {
      await this.db.deletePageSections(kb.id, page);
      return 0;
    }
    const entries = this.buildEntriesForPage(kb, page, markdown);
    await this.db.replacePageSections(kb.id, page, entries);
    return entries.length;
  }

  async reindexKnowledgeBase(kb: KnowledgeBase, storage: OkfStorageBackend) {
    if (storage instanceof GitOkfStorage) {
      const head = await storage.getHeadSha();
      if (!head) {
        await this.db.replaceKbSectionsBatch(kb.id, []);
        return { pageCount: 0, sectionCount: 0 };
      }
      const { files } = await storage.listCommittedTreeFiles(head);
      const entries: SectionIndexEntry[] = [];
      let pageCount = 0;
      for (const file of files) {
        if (!file.path.toLowerCase().endsWith(".md")) continue;
        if (file.encoding === "base64") continue;
        const markdown =
          file.text !== undefined
            ? file.text.includes("\0")
              ? null
              : file.text
            : decodeStrictUtf8Markdown(file.bytes);
        if (markdown === null) continue;
        const raw = isRawPath(file.path);
        if (
          !raw &&
          (!isWikiConceptPath(file.path) ||
            !isOkfConceptDocument(file.path, markdown))
        ) {
          continue;
        }
        if (!raw) pageCount += 1;
        entries.push(...this.buildEntriesForPage(kb, file.path, markdown));
      }
      await this.db.replaceKbSectionsBatch(kb.id, entries);
      return { pageCount, sectionCount: entries.length };
    }
    const paths = await listStorageFiles(storage);
    const entries: SectionIndexEntry[] = [];
    let pageCount = 0;
    for (const rawPath of paths) {
      const rel = rawPath.replace(/^\/+/u, "");
      if (
        !rel.toLowerCase().endsWith(".md") ||
        rel.split("/").some((seg) => !seg || seg.startsWith("."))
      ) {
        continue;
      }
      const vp = `/${rel}`;
      const markdown = storage.readBytes
        ? decodeStrictUtf8Markdown(await storage.readBytes(vp))
        : await storage.read(vp).then((t) => (t.includes("\0") ? null : t));
      if (markdown === null) continue;
      const raw = isRawPath(rel);
      if (
        !raw &&
        (!isWikiConceptPath(rel) || !isOkfConceptDocument(rel, markdown))
      ) {
        continue;
      }
      if (!raw) pageCount += 1;
      entries.push(...this.buildEntriesForPage(kb, rel, markdown));
    }
    await this.db.replaceKbSectionsBatch(kb.id, entries);
    return {
      pageCount,
      sectionCount: entries.length,
    };
  }

  async deletePage(kbId: string, pagePath: string) {
    await this.db.deletePageSections(kbId, pagePath.replace(/^\/+/u, ""));
  }

  async search(input: SearchInput): Promise<KbSearchResponse> {
    const mode: KbSearchMode = input.mode ?? "bm25";
    const limit = Math.min(
      RETRIEVAL_LIMITS.searchResults,
      Math.max(1, input.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
    );
    const okfTerms = Array.from(new Set(tokenizeOkfBm25(input.query))).slice(
      0,
      RETRIEVAL_LIMITS.queryTerms,
    );
    const terms = okfTerms.length
      ? okfTerms
      : extractQueryTerms(input.query, RETRIEVAL_LIMITS.queryTerms);
    const dbMode = mode === "exact" ? "exact" : "bm25";
    const lexical = await this.db.searchSections({
      includeRaw: Boolean(input.includeRaw),
      eligiblePages: input.eligiblePages,
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      paths: input.paths,
      limit,
      mode: dbMode,
    });

    const results: KbSearchResult[] = lexical.slice(0, limit).map((h) => {
      const kbName = input.kbNameById.get(h.kbId);
      const score = Number(h.score.toFixed(6));
      return {
        kind: "section",
        kbId: h.kbId,
        ...(kbName ? { kbName } : {}),
        page: h.page,
        section: h.section,
        ref: [h.page, h.section],
        title: h.title,
        ...(h.heading ? { heading: h.heading } : {}),
        ...(h.description ? { description: h.description } : {}),
        content:
          extractRelevantExcerpt(
            h.prose,
            terms,
            RETRIEVAL_LIMITS.excerptCharacters,
          ) || h.excerpt,
        score,
        bm25Score: score,
        ...(h.sourcePaths.length ? { sources: h.sourcePaths } : {}),
      };
    });

    if (input.includeRaw !== false && !input.eligiblePages) {
      await this.appendFallbackSourceChunks(
        results,
        input,
        limit,
        terms,
        dbMode,
      );
    }

    return { results, total: results.length };
  }

  private async appendFallbackSourceChunks(
    results: KbSearchResult[],
    input: SearchInput,
    limit: number,
    terms: string[],
    mode: "bm25" | "exact",
  ) {
    if (results.length >= limit) return;
    const covered = [
      ...new Set(
        results.flatMap((i) => (i.sources ?? []).map((s) => s.toLowerCase())),
      ),
    ];
    const remaining = limit - results.length;
    const chunkHits = await this.db.searchSourceChunks({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      limit: remaining * 2,
      mode,
    });

    const uncovered = chunkHits
      .filter((c) => {
        const idL = c.sourceId.toLowerCase();
        const uriL = c.sourceUri
          ?.toLowerCase()
          .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "");
        return !covered.some(
          (s) => s.includes(idL) || Boolean(uriL && s.includes(uriL)),
        );
      })
      .slice(0, remaining);
    if (!uncovered.length) return;

    const minSec = results.length
      ? Math.min(...results.map((r) => r.score))
      : undefined;
    const maxChunk = Math.max(...uncovered.map((c) => c.score), 1);
    for (const c of uncovered) {
      const kbName = input.kbNameById.get(c.kbId);
      const raw = Math.max(0.0001, c.score * RAW_NOTE_WEIGHT);
      const score =
        minSec !== undefined
          ? Math.min(
              raw,
              minSec * RAW_NOTE_WEIGHT * (0.5 + 0.5 * (c.score / maxChunk)),
            )
          : raw;
      const srcRef = c.sourceUri ?? `doc://${c.sourceId}`;
      const sec = `chunk-${c.chunkIndex}`;
      const excerpt =
        extractRelevantExcerpt(
          c.content,
          terms,
          RETRIEVAL_LIMITS.excerptCharacters,
        ) || c.content.slice(0, RETRIEVAL_LIMITS.excerptCharacters);
      const rounded = Number(score.toFixed(6));
      results.push({
        kind: "source_chunk",
        kbId: c.kbId,
        ...(kbName ? { kbName } : {}),
        page: `sources/${c.sourceId}`,
        section: sec,
        ref: [srcRef, sec],
        title: c.sourceName,
        heading: `Source Chunk #${c.chunkIndex + 1}`,
        description: "Uncompiled source chunk",
        content: formatUntrustedSnippet(srcRef, excerpt),
        score: rounded,
        bm25Score: rounded,
        sources: [srcRef],
        sourceId: c.sourceId,
        chunkIndex: c.chunkIndex,
        untrusted: true,
      });
    }
  }

  private buildEntriesForPage(
    kb: KnowledgeBase,
    pagePath: string,
    markdown: string,
  ): SectionIndexEntry[] {
    return splitH2Sections(markdown, pagePath, {
      maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
      includeNonCurrent: true,
    }).map((u) => {
      const identifiers = normalizeSearchText(u.identifiers);
      return {
        kbId: kb.id,
        workspaceId: kb.workspaceId,
        page: u.page,
        section: u.section,
        ref: u.ref,
        title: u.title,
        heading: u.heading,
        description: u.description,
        identifiers,
        prose: u.prose,
        sourcePaths: u.sourcePaths,
        excerpt: u.excerpt,
        contentHash: hashSectionContent({ ...u, identifiers }),
      };
    });
  }
}
