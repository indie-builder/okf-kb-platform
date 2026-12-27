import {
  extractQueryTerms,
  extractRelevantExcerpt,
  listWikiConceptPaths,
  normalizeSearchText,
  type OkfStorageBackend,
  splitH2Sections,
} from "@okf-kb/okf-core";
import {
  type KbSearchMode,
  type KbSearchResponse,
  type KbSearchResult,
  type KnowledgeBase,
  RETRIEVAL_LIMITS,
} from "@okf-kb/shared";
import type { DatabaseStore, SectionIndexEntry } from "../db/types.js";

export function hashSectionContent(entry: {
  title: string;
  heading: string;
  description: string;
  prose: string;
  identifiers?: string;
  sourcePaths?: readonly string[];
}): string {
  return new Bun.CryptoHasher("sha256")
    .update(
      [
        entry.title,
        entry.heading,
        entry.description,
        entry.identifiers ?? "",
        (entry.sourcePaths ?? []).join("\0"),
        entry.prose,
      ].join("\0"),
    )
    .digest("hex");
}

export function computePathBoost(
  sourcePaths: readonly string[],
  pagePath: string,
  hintPaths?: readonly string[],
): number {
  if (!hintPaths || hintPaths.length === 0) return 1;
  const normalizedHints = hintPaths
    .map((hint) =>
      hint
        .replaceAll("\\", "/")
        .replace(/^\/+|^\.\//u, "")
        .toLowerCase(),
    )
    .filter(Boolean);
  if (normalizedHints.length === 0) return 1;

  const normalizedPage = pagePath.toLowerCase();
  const matched = normalizedHints.some(
    (hint) =>
      normalizedPage.includes(hint) ||
      sourcePaths.some((src) => src.toLowerCase().includes(hint)),
  );
  return matched ? 1.45 : 1;
}

export class SectionIndexer {
  private readonly db: DatabaseStore;

  constructor(db: DatabaseStore) {
    this.db = db;
  }

  async indexPage(
    kb: KnowledgeBase,
    pagePath: string,
    markdown: string,
  ): Promise<number> {
    const normalizedPage = pagePath.replace(/^\/+/u, "");
    const entries = this.buildEntriesForPage(kb, normalizedPage, markdown);
    await this.db.replacePageSections(kb.id, normalizedPage, entries);
    return entries.length;
  }

  async reindexKnowledgeBase(
    kb: KnowledgeBase,
    storage: OkfStorageBackend,
  ): Promise<{ pageCount: number; sectionCount: number }> {
    const conceptPaths = await listWikiConceptPaths(storage, "/");
    const entries: SectionIndexEntry[] = [];

    for (const fullPath of conceptPaths) {
      const normalizedPage = fullPath.replace(/^\/+/u, "");
      const markdown = await storage.read(fullPath);
      const units = splitH2Sections(markdown, normalizedPage, {
        maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
      });
      for (const unit of units) {
        const identifiers = normalizeSearchText(unit.identifiers);
        entries.push({
          kbId: kb.id,
          workspaceId: kb.workspaceId,
          page: unit.page,
          section: unit.section,
          ref: unit.ref,
          title: unit.title,
          heading: unit.heading,
          description: unit.description,
          identifiers,
          prose: unit.prose,
          sourcePaths: unit.sourcePaths,
          excerpt: unit.excerpt,
          contentHash: hashSectionContent({
            title: unit.title,
            heading: unit.heading,
            description: unit.description,
            prose: unit.prose,
            identifiers,
            sourcePaths: unit.sourcePaths,
          }),
        });
      }
    }

    await this.db.replaceKbSectionsBatch(kb.id, entries);
    return { pageCount: conceptPaths.length, sectionCount: entries.length };
  }

  async deletePage(kbId: string, pagePath: string): Promise<void> {
    await this.db.deletePageSections(kbId, pagePath.replace(/^\/+/u, ""));
  }

  async search(input: {
    workspaceId?: string;
    kbIds?: string[];
    query: string;
    paths?: string[];
    limit?: number;
    mode?: KbSearchMode;
    kbNameById: ReadonlyMap<string, string>;
  }): Promise<KbSearchResponse> {
    const mode: KbSearchMode = input.mode ?? "bm25";
    const limit = Math.min(
      RETRIEVAL_LIMITS.searchResults,
      Math.max(1, input.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
    );
    const terms = extractQueryTerms(input.query, RETRIEVAL_LIMITS.queryTerms);

    const hits = await this.db.searchSections({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      paths: input.paths,
      limit,
      mode,
    });

    const results: KbSearchResult[] = hits.map((hit) => {
      const excerpt =
        extractRelevantExcerpt(
          hit.prose,
          terms,
          RETRIEVAL_LIMITS.excerptCharacters,
        ) || hit.excerpt;
      const kbName = input.kbNameById.get(hit.kbId);
      return {
        kind: "section",
        kbId: hit.kbId,
        ...(kbName ? { kbName } : {}),
        page: hit.page,
        section: hit.section,
        ref: [hit.page, hit.section],
        title: hit.title,
        ...(hit.heading ? { heading: hit.heading } : {}),
        ...(hit.description ? { description: hit.description } : {}),
        content: excerpt,
        score: Number(hit.score.toFixed(6)),
        ...(hit.sourcePaths.length > 0 ? { sources: hit.sourcePaths } : {}),
      };
    });

    if (results.length < limit) {
      const coveredSourceRefs = new Set<string>();
      for (const item of results) {
        for (const src of item.sources ?? []) {
          coveredSourceRefs.add(src.toLowerCase());
        }
      }
      const remaining = limit - results.length;
      const chunkHits = await this.db.searchSourceChunks({
        workspaceId: input.workspaceId,
        kbIds: input.kbIds,
        query: input.query,
        terms,
        limit: remaining * 2,
        mode,
      });

      const uncoveredChunks = chunkHits
        .filter((chunk) => {
          const idLower = chunk.sourceId.toLowerCase();
          const uriLower = chunk.sourceUri?.toLowerCase();
          for (const covered of coveredSourceRefs) {
            if (covered.includes(idLower)) return false;
            if (
              uriLower &&
              covered.includes(
                uriLower.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, ""),
              )
            ) {
              return false;
            }
          }
          return true;
        })
        .slice(0, remaining);

      if (uncoveredChunks.length > 0) {
        const minSectionScore =
          results.length > 0
            ? Math.min(...results.map((r) => r.score))
            : undefined;
        const maxChunkScore = Math.max(
          ...uncoveredChunks.map((c) => c.score),
          1,
        );

        for (const chunk of uncoveredChunks) {
          const kbName = input.kbNameById.get(chunk.kbId);
          const excerpt =
            extractRelevantExcerpt(
              chunk.content,
              terms,
              RETRIEVAL_LIMITS.excerptCharacters,
            ) || chunk.content.slice(0, RETRIEVAL_LIMITS.excerptCharacters);
          const normalized = chunk.score / maxChunkScore;
          const rawWeighted = Math.max(0.0001, chunk.score * 0.35);
          const weightedScore =
            minSectionScore !== undefined
              ? Math.min(
                  rawWeighted,
                  minSectionScore * 0.5 * (0.5 + 0.5 * normalized),
                )
              : rawWeighted;
          const sourceRef = chunk.sourceUri ?? `doc://${chunk.sourceId}`;
          const chunkSection = `chunk-${chunk.chunkIndex}`;
          const chunkPage = `sources/${chunk.sourceId}`;
          results.push({
            kind: "source_chunk",
            kbId: chunk.kbId,
            ...(kbName ? { kbName } : {}),
            page: chunkPage,
            section: chunkSection,
            ref: [sourceRef, chunkSection],
            title: chunk.sourceName,
            heading: `Source Chunk #${chunk.chunkIndex + 1}`,
            description: "Uncompiled source chunk",
            content: excerpt,
            score: Number(weightedScore.toFixed(6)),
            sources: [sourceRef],
            sourceId: chunk.sourceId,
            chunkIndex: chunk.chunkIndex,
          });
        }
      }
    }

    return {
      results,
      total: results.length,
    };
  }

  private buildEntriesForPage(
    kb: KnowledgeBase,
    pagePath: string,
    markdown: string,
  ): SectionIndexEntry[] {
    const units = splitH2Sections(markdown, pagePath, {
      maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
    });
    return units.map((unit) => {
      const identifiers = normalizeSearchText(unit.identifiers);
      return {
        kbId: kb.id,
        workspaceId: kb.workspaceId,
        page: unit.page,
        section: unit.section,
        ref: unit.ref,
        title: unit.title,
        heading: unit.heading,
        description: unit.description,
        identifiers,
        prose: unit.prose,
        sourcePaths: unit.sourcePaths,
        excerpt: unit.excerpt,
        contentHash: hashSectionContent({
          title: unit.title,
          heading: unit.heading,
          description: unit.description,
          prose: unit.prose,
          identifiers,
          sourcePaths: unit.sourcePaths,
        }),
      };
    });
  }
}
