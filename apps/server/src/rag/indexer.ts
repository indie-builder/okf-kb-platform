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
import type {
  DatabaseStore,
  IndexedSectionHit,
  KbEmbeddingRecord,
  SectionIndexEntry,
} from "../db/types.js";
import type { Logger } from "../lib/logger.js";
import { errorMessage } from "../services/errors.js";
import {
  cosineSimilarity,
  decodeVector,
  type EmbeddingService,
  encodeVector,
  reciprocalRankFusion,
} from "./embeddings.js";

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

function makeSectionEmbeddingId(
  kbId: string,
  page: string,
  section: string,
  model: string,
): string {
  const digest = new Bun.CryptoHasher("sha256")
    .update(`${kbId}\0section\0${page}\0${section}\0${model}`)
    .digest("hex")
    .slice(0, 32);
  return `emb_${digest}`;
}

function buildSectionEmbeddingText(entry: SectionIndexEntry): string {
  const parts = [entry.title];
  if (entry.heading && entry.heading !== entry.title) {
    parts.push(entry.heading);
  }
  if (entry.description) {
    parts.push(entry.description);
  }
  if (entry.prose) {
    parts.push(entry.prose);
  }
  return parts.join("\n\n").slice(0, 8000);
}

function buildRerankDocText(hit: IndexedSectionHit): string {
  const parts = [hit.title];
  if (hit.heading && hit.heading !== hit.title) {
    parts.push(hit.heading);
  }
  if (hit.description) {
    parts.push(hit.description);
  }
  if (hit.prose) {
    parts.push(hit.prose.slice(0, 2000));
  }
  return parts.join("\n\n");
}

export class SectionIndexer {
  private readonly db: DatabaseStore;
  private embeddingService?: EmbeddingService;
  private logger?: Logger;

  constructor(
    db: DatabaseStore,
    options: { embeddingService?: EmbeddingService; logger?: Logger } = {},
  ) {
    this.db = db;
    this.embeddingService = options.embeddingService;
    this.logger = options.logger;
  }

  setEmbeddingService(
    embeddingService: EmbeddingService,
    logger?: Logger,
  ): void {
    this.embeddingService = embeddingService;
    if (logger) {
      this.logger = logger;
    }
  }

  async indexPage(
    kb: KnowledgeBase,
    pagePath: string,
    markdown: string,
  ): Promise<number> {
    const normalizedPage = pagePath.replace(/^\/+/u, "");
    const entries = this.buildEntriesForPage(kb, normalizedPage, markdown);
    await this.db.replacePageSections(kb.id, normalizedPage, entries);
    await this.syncPageEmbeddingsBestEffort(kb.id, normalizedPage, entries);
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
      entries.push(...this.buildEntriesForPage(kb, normalizedPage, markdown));
    }

    await this.db.replaceKbSectionsBatch(kb.id, entries);
    await this.syncKbEmbeddingsBestEffort(kb.id, entries);
    return { pageCount: conceptPaths.length, sectionCount: entries.length };
  }

  async deletePage(kbId: string, pagePath: string): Promise<void> {
    const normalizedPage = pagePath.replace(/^\/+/u, "");
    await this.db.deletePageSections(kbId, normalizedPage);
    await this.db.deleteKbEmbeddingsByPage(kbId, normalizedPage);
  }

  private async syncPageEmbeddingsBestEffort(
    kbId: string,
    pagePath: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) return;

    try {
      const model = embedder.getModelId();
      const existingAll = await this.db.listKbEmbeddings({
        kbIds: [kbId],
        model,
        targetKind: "section",
      });
      const existingPageRows = existingAll.filter(
        (row) => row.pagePath === pagePath,
      );
      const existingBySection = new Map(
        existingPageRows.map((row) => [row.sectionAnchor, row]),
      );

      const nextAnchors = new Set(entries.map((entry) => entry.section));
      const hasRemovedSections = existingPageRows.some(
        (row) => !nextAnchors.has(row.sectionAnchor),
      );
      const changedEntries = entries.filter((entry) => {
        const current = existingBySection.get(entry.section);
        return (
          !current ||
          !entry.contentHash ||
          current.contentHash !== entry.contentHash
        );
      });

      if (!hasRemovedSections && changedEntries.length === 0) {
        return;
      }

      const newlyEmbedded = await this.embedSectionEntries(
        kbId,
        model,
        changedEntries,
      );

      if (hasRemovedSections) {
        await this.db.deleteKbEmbeddingsByPage(kbId, pagePath);
        const keptUnchanged = existingPageRows.filter(
          (row) =>
            nextAnchors.has(row.sectionAnchor) &&
            !changedEntries.some(
              (entry) => entry.section === row.sectionAnchor,
            ),
        );
        await this.db.upsertKbEmbeddingsBatch([
          ...keptUnchanged,
          ...newlyEmbedded,
        ]);
      } else {
        await this.db.upsertKbEmbeddingsBatch(newlyEmbedded);
      }
    } catch (error) {
      this.logger?.warn("embedding_page_sync_failed", {
        kbId,
        pagePath,
        error: errorMessage(error),
      });
    }
  }

  private async syncKbEmbeddingsBestEffort(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) return;

    try {
      const model = embedder.getModelId();
      const existingRows = await this.db.listKbEmbeddings({
        kbIds: [kbId],
        model,
        targetKind: "section",
      });

      const existingByKey = new Map<string, KbEmbeddingRecord>();
      const existingByPage = new Map<string, KbEmbeddingRecord[]>();
      for (const row of existingRows) {
        existingByKey.set(`${row.pagePath}\0${row.sectionAnchor}`, row);
        const list = existingByPage.get(row.pagePath) ?? [];
        list.push(row);
        existingByPage.set(row.pagePath, list);
      }

      const nextAnchorsByPage = new Map<string, Set<string>>();
      for (const entry of entries) {
        const set = nextAnchorsByPage.get(entry.page) ?? new Set<string>();
        set.add(entry.section);
        nextAnchorsByPage.set(entry.page, set);
      }

      const pagesToReset = new Set<string>();
      for (const [pagePath, rows] of existingByPage) {
        const nextAnchors = nextAnchorsByPage.get(pagePath);
        if (!nextAnchors) {
          await this.db.deleteKbEmbeddingsByPage(kbId, pagePath);
          continue;
        }
        if (rows.some((row) => !nextAnchors.has(row.sectionAnchor))) {
          pagesToReset.add(pagePath);
        }
      }

      const changedEntries = entries.filter((entry) => {
        const current = existingByKey.get(`${entry.page}\0${entry.section}`);
        return (
          !current ||
          !entry.contentHash ||
          current.contentHash !== entry.contentHash
        );
      });

      if (pagesToReset.size === 0 && changedEntries.length === 0) {
        return;
      }

      const newlyEmbedded = await this.embedSectionEntries(
        kbId,
        model,
        changedEntries,
      );
      const changedKeys = new Set(
        changedEntries.map((entry) => `${entry.page}\0${entry.section}`),
      );

      const keptFromResetPages: KbEmbeddingRecord[] = [];
      for (const pagePath of pagesToReset) {
        await this.db.deleteKbEmbeddingsByPage(kbId, pagePath);
        const nextAnchors = nextAnchorsByPage.get(pagePath);
        for (const row of existingByPage.get(pagePath) ?? []) {
          if (
            nextAnchors?.has(row.sectionAnchor) &&
            !changedKeys.has(`${row.pagePath}\0${row.sectionAnchor}`)
          ) {
            keptFromResetPages.push(row);
          }
        }
      }

      await this.db.upsertKbEmbeddingsBatch([
        ...keptFromResetPages,
        ...newlyEmbedded,
      ]);
    } catch (error) {
      this.logger?.warn("embedding_kb_sync_failed", {
        kbId,
        error: errorMessage(error),
      });
    }
  }

  private async embedSectionEntries(
    kbId: string,
    model: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<KbEmbeddingRecord[]> {
    const embedder = this.embeddingService;
    if (!embedder || entries.length === 0) return [];
    const texts = entries.map(buildSectionEmbeddingText);
    const vectors = await embedder.embedTexts(texts);
    const now = new Date().toISOString();

    return entries.flatMap((entry, idx): KbEmbeddingRecord[] => {
      const vec = vectors[idx];
      if (!vec || vec.length === 0) return [];
      return [
        {
          id: makeSectionEmbeddingId(kbId, entry.page, entry.section, model),
          kbId,
          targetKind: "section",
          targetId: `${entry.page}#${entry.section}`,
          pagePath: entry.page,
          sectionAnchor: entry.section,
          model,
          dimensions: vec.length,
          contentHash: entry.contentHash ?? "",
          vectorBlob: encodeVector(vec),
          updatedAt: now,
        },
      ];
    });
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

    if (mode === "hybrid") {
      return this.searchHybrid(input, limit, terms);
    }

    const hits = await this.db.searchSections({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      paths: input.paths,
      limit,
      mode,
    });

    const results = this.mapSectionHits(hits, terms, input.kbNameById);
    await this.appendFallbackSourceChunks(results, input, limit, terms, mode);

    return {
      results,
      total: results.length,
    };
  }

  private async searchHybrid(
    input: {
      workspaceId?: string;
      kbIds?: string[];
      query: string;
      paths?: string[];
      limit?: number;
      mode?: KbSearchMode;
      kbNameById: ReadonlyMap<string, string>;
    },
    limit: number,
    terms: string[],
  ): Promise<KbSearchResponse> {
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) {
      const hits = await this.db.searchSections({
        workspaceId: input.workspaceId,
        kbIds: input.kbIds,
        query: input.query,
        terms,
        paths: input.paths,
        limit,
        mode: "bm25",
      });
      const results = this.mapSectionHits(hits, terms, input.kbNameById);
      await this.appendFallbackSourceChunks(
        results,
        input,
        limit,
        terms,
        "bm25",
      );
      return {
        results,
        total: results.length,
        hybridUsed: false,
        reranked: false,
      };
    }

    const poolLimit = Math.max(limit * 3, 20);
    const lexicalHits = await this.db.searchSections({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      paths: input.paths,
      limit: poolLimit,
      mode: "bm25",
    });

    let queryVec: Float32Array | undefined;
    try {
      const [vec] = await embedder.embedTexts([input.query]);
      queryVec = vec;
    } catch (error) {
      this.logger?.warn("embedding_query_failed", {
        error: errorMessage(error),
      });
    }

    if (!queryVec) {
      const results = this.mapSectionHits(
        lexicalHits.slice(0, limit),
        terms,
        input.kbNameById,
      );
      await this.appendFallbackSourceChunks(
        results,
        input,
        limit,
        terms,
        "bm25",
      );
      return {
        results,
        total: results.length,
        hybridUsed: false,
        reranked: false,
      };
    }

    const model = embedder.getModelId();
    const candidateKbIds = input.kbIds ?? [];
    const embeddingRecords =
      candidateKbIds.length > 0
        ? await this.db.listKbEmbeddings({
            kbIds: candidateKbIds,
            model,
            targetKind: "section",
          })
        : [];

    const scoredEmbeddings = embeddingRecords
      .map((record) => ({
        record,
        similarity: cosineSimilarity(queryVec, decodeVector(record.vectorBlob)),
      }))
      .filter((entry) => entry.similarity > 0)
      .sort((left, right) => right.similarity - left.similarity)
      .slice(0, poolLimit);

    let vectorHits: IndexedSectionHit[] = [];
    if (scoredEmbeddings.length > 0) {
      const sectionRows = await this.db.getSectionsByRefs(
        scoredEmbeddings.map(({ record }) => ({
          kbId: record.kbId,
          page: record.pagePath,
          section: record.sectionAnchor,
        })),
      );
      const sectionByKey = new Map(
        sectionRows.map((row) => [
          `${row.kbId}\0${row.page}\0${row.section}`,
          row,
        ]),
      );
      vectorHits = scoredEmbeddings
        .flatMap(({ record, similarity }): IndexedSectionHit[] => {
          const hit = sectionByKey.get(
            `${record.kbId}\0${record.pagePath}\0${record.sectionAnchor}`,
          );
          if (!hit) return [];
          const boosted =
            similarity *
            computePathBoost(hit.sourcePaths, hit.page, input.paths);
          return [{ ...hit, score: boosted }];
        })
        .sort((left, right) => right.score - left.score);
    }

    const fused = reciprocalRankFusion<IndexedSectionHit>(
      [
        lexicalHits.map((hit) => ({
          key: `${hit.kbId}\0${hit.page}\0${hit.section}`,
          item: hit,
        })),
        vectorHits.map((hit) => ({
          key: `${hit.kbId}\0${hit.page}\0${hit.section}`,
          item: hit,
        })),
      ],
      60,
    );

    const rerankPool = fused.slice(0, Math.max(limit * 2, 10));
    let finalHits: IndexedSectionHit[] = rerankPool
      .slice(0, limit)
      .map((entry) => ({
        ...entry.item,
        score: entry.score,
      }));
    let reranked = false;

    if (embedder.isRerankEnabled() && rerankPool.length > 0) {
      const docs = rerankPool.map((entry) => buildRerankDocText(entry.item));
      const rerankResults = await embedder.rerank(input.query, docs, limit);
      if (rerankResults && rerankResults.length > 0) {
        finalHits = rerankResults.flatMap((item): IndexedSectionHit[] => {
          const candidate = rerankPool[item.index];
          if (!candidate) return [];
          return [{ ...candidate.item, score: item.score }];
        });
        reranked = true;
      }
    }

    const results = this.mapSectionHits(finalHits, terms, input.kbNameById);
    await this.appendFallbackSourceChunks(results, input, limit, terms, "bm25");

    return {
      results,
      total: results.length,
      hybridUsed: true,
      reranked,
    };
  }

  private mapSectionHits(
    hits: readonly IndexedSectionHit[],
    terms: readonly string[],
    kbNameById: ReadonlyMap<string, string>,
  ): KbSearchResult[] {
    return hits.map((hit) => {
      const excerpt =
        extractRelevantExcerpt(
          hit.prose,
          terms,
          RETRIEVAL_LIMITS.excerptCharacters,
        ) || hit.excerpt;
      const kbName = kbNameById.get(hit.kbId);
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
  }

  private async appendFallbackSourceChunks(
    results: KbSearchResult[],
    input: {
      workspaceId?: string;
      kbIds?: string[];
      query: string;
      kbNameById: ReadonlyMap<string, string>;
    },
    limit: number,
    terms: string[],
    mode: KbSearchMode,
  ): Promise<void> {
    if (results.length >= limit) return;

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
            covered.includes(uriLower.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, ""))
          ) {
            return false;
          }
        }
        return true;
      })
      .slice(0, remaining);

    if (uncoveredChunks.length === 0) return;

    const minSectionScore =
      results.length > 0 ? Math.min(...results.map((r) => r.score)) : undefined;
    const maxChunkScore = Math.max(...uncoveredChunks.map((c) => c.score), 1);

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
