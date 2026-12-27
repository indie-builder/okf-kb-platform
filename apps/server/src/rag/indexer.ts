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
  IndexedSourceChunkHit,
  KbEmbeddingRecord,
  KbEmbeddingTargetKind,
  SectionIndexEntry,
} from "../db/types.js";
import type { Logger } from "../lib/logger.js";
import { errorMessage } from "../services/errors.js";
import {
  decodeVector,
  dotProductAt,
  type EmbeddingService,
  encodeVector,
  normalizeVector,
  reciprocalRankFusion,
} from "./embeddings.js";

const MAX_VECTOR_MATRIX_CACHE_ENTRIES = 128;
const MAX_VECTOR_MATRIX_CACHE_BYTES = 256 * 1024 * 1024;
const NORM_EPSILON = 1e-5;

interface PackedVectorRef {
  id: string;
  targetId: string;
  kbId: string;
  pagePath: string;
  sectionAnchor: string;
}

interface PackedVectorMatrix {
  dimensions: number;
  count: number;
  data: Float32Array;
  refs: PackedVectorRef[];
}

interface ScoredVectorRef {
  ref: PackedVectorRef;
  similarity: number;
}

const EMPTY_PACKED_VECTOR_MATRIX: PackedVectorMatrix = {
  dimensions: 0,
  count: 0,
  data: new Float32Array(0),
  refs: [],
};

function ensureNormalizedVector(vec: Float32Array): Float32Array {
  const normSq = dotProductAt(vec, 0, vec, vec.length);
  if (normSq === 0 || Math.abs(normSq - 1) <= NORM_EPSILON) {
    return vec;
  }
  return normalizeVector(vec);
}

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

export function hashSourceChunkContent(
  sourceName: string,
  content: string,
): string {
  return new Bun.CryptoHasher("sha256")
    .update(`${sourceName}\0${content}`)
    .digest("hex");
}

function makeSourceChunkEmbeddingId(
  kbId: string,
  chunkId: string,
  model: string,
): string {
  const digest = new Bun.CryptoHasher("sha256")
    .update(`${kbId}\0source_chunk\0${chunkId}\0${model}`)
    .digest("hex")
    .slice(0, 32);
  return `emb_${digest}`;
}

function buildSourceChunkEmbeddingText(
  sourceName: string,
  content: string,
): string {
  const parts = sourceName ? [sourceName, content] : [content];
  return parts.join("\n\n").slice(0, 8000);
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
  private readonly vectorMatrixCache = new Map<string, PackedVectorMatrix>();
  private readonly vectorMatrixInFlight = new Map<
    string,
    Promise<PackedVectorMatrix>
  >();
  private vectorMatrixCacheBytes = 0;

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
    if (this.embeddingService !== embeddingService) {
      this.invalidateEmbeddingCache();
    }
    this.embeddingService = embeddingService;
    if (logger) {
      this.logger = logger;
    }
  }

  invalidateEmbeddingCache(kbId?: string): void {
    if (!kbId) {
      this.vectorMatrixCache.clear();
      this.vectorMatrixInFlight.clear();
      this.vectorMatrixCacheBytes = 0;
      return;
    }
    const prefix = `${kbId}\0`;
    for (const [key, matrix] of this.vectorMatrixCache) {
      if (key.startsWith(prefix)) {
        this.vectorMatrixCache.delete(key);
        this.vectorMatrixCacheBytes -= matrix.data.byteLength;
      }
    }
    for (const key of this.vectorMatrixInFlight.keys()) {
      if (key.startsWith(prefix)) {
        this.vectorMatrixInFlight.delete(key);
      }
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
    this.invalidateEmbeddingCache(kbId);
  }

  async syncSourceChunkEmbeddings(
    kbId: string,
    sourceId: string,
    sourceName: string,
    chunks: ReadonlyArray<{
      id: string;
      chunkIndex: number;
      content: string;
      contentHash?: string;
    }>,
  ): Promise<number> {
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) return 0;

    let mutated = false;
    try {
      const pagePath = `sources/${sourceId}`;
      if (chunks.length === 0) {
        mutated = true;
        await this.db.deleteKbEmbeddingsBySource(kbId, sourceId);
        return 0;
      }

      const model = embedder.getModelId();
      const existingAll = await this.db.listKbEmbeddings({
        kbIds: [kbId],
        model,
        targetKind: "source_chunk",
      });
      const existingSourceRows = existingAll.filter(
        (row) => row.pagePath === pagePath,
      );
      const existingByTargetId = new Map(
        existingSourceRows.map((row) => [row.targetId, row]),
      );

      const resolvedChunks = chunks.map((chunk) => ({
        id: chunk.id,
        sourceId,
        sourceName,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        pagePath,
        sectionAnchor: `chunk-${chunk.chunkIndex}`,
        contentHash:
          chunk.contentHash ??
          hashSourceChunkContent(sourceName, chunk.content),
      }));

      const nextTargetIds = new Set(resolvedChunks.map((chunk) => chunk.id));
      const hasRemovedChunks = existingSourceRows.some(
        (row) => !nextTargetIds.has(row.targetId),
      );
      const changedChunks = resolvedChunks.filter((chunk) => {
        const current = existingByTargetId.get(chunk.id);
        return (
          !current ||
          current.contentHash !== chunk.contentHash ||
          current.sectionAnchor !== chunk.sectionAnchor
        );
      });

      if (!hasRemovedChunks && changedChunks.length === 0) {
        return existingSourceRows.length;
      }

      const newlyEmbedded = await this.embedSourceChunkEntries(
        kbId,
        model,
        changedChunks,
      );
      const changedIds = new Set(changedChunks.map((chunk) => chunk.id));
      const keptUnchanged = existingSourceRows.filter(
        (row) =>
          nextTargetIds.has(row.targetId) && !changedIds.has(row.targetId),
      );

      mutated = true;
      if (hasRemovedChunks) {
        await this.db.deleteKbEmbeddingsBySource(kbId, sourceId);
        await this.db.upsertKbEmbeddingsBatch([
          ...keptUnchanged,
          ...newlyEmbedded,
        ]);
      } else {
        await this.db.upsertKbEmbeddingsBatch(newlyEmbedded);
      }

      return keptUnchanged.length + newlyEmbedded.length;
    } catch (error) {
      this.logger?.warn("embedding_source_chunk_sync_failed", {
        kbId,
        sourceId,
        error: errorMessage(error),
      });
      return 0;
    } finally {
      if (mutated) {
        this.invalidateEmbeddingCache(kbId);
      }
    }
  }

  async deleteSourceChunkEmbeddings(
    kbId: string,
    sourceId: string,
  ): Promise<void> {
    await this.db.deleteKbEmbeddingsBySource(kbId, sourceId);
    this.invalidateEmbeddingCache(kbId);
  }

  async reindexSourceChunkEmbeddings(
    kbId: string,
  ): Promise<{ sourceChunkCount: number; embeddingCount: number }> {
    const allChunks = await this.db.listKbSourceChunks(kbId);
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) {
      this.invalidateEmbeddingCache(kbId);
      return { sourceChunkCount: allChunks.length, embeddingCount: 0 };
    }

    try {
      const model = embedder.getModelId();
      const existingRows = await this.db.listKbEmbeddings({
        kbIds: [kbId],
        model,
        targetKind: "source_chunk",
      });

      const existingByTargetId = new Map<string, KbEmbeddingRecord>();
      const existingByPage = new Map<string, KbEmbeddingRecord[]>();
      for (const row of existingRows) {
        existingByTargetId.set(row.targetId, row);
        const list = existingByPage.get(row.pagePath) ?? [];
        list.push(row);
        existingByPage.set(row.pagePath, list);
      }

      const resolvedChunks = allChunks.map((chunk) => ({
        id: chunk.chunkId,
        sourceId: chunk.sourceId,
        sourceName: chunk.sourceName,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        pagePath: `sources/${chunk.sourceId}`,
        sectionAnchor: `chunk-${chunk.chunkIndex}`,
        contentHash: hashSourceChunkContent(chunk.sourceName, chunk.content),
      }));

      const nextTargetIdsByPage = new Map<string, Set<string>>();
      for (const chunk of resolvedChunks) {
        const set =
          nextTargetIdsByPage.get(chunk.pagePath) ?? new Set<string>();
        set.add(chunk.id);
        nextTargetIdsByPage.set(chunk.pagePath, set);
      }

      const pagesToReset = new Set<string>();
      for (const [pagePath, rows] of existingByPage) {
        const nextIds = nextTargetIdsByPage.get(pagePath);
        if (!nextIds) {
          if (pagePath.startsWith("sources/")) {
            await this.db.deleteKbEmbeddingsBySource(
              kbId,
              pagePath.slice("sources/".length),
            );
          } else {
            await this.db.deleteKbEmbeddingsByPage(kbId, pagePath);
          }
          continue;
        }
        if (rows.some((row) => !nextIds.has(row.targetId))) {
          pagesToReset.add(pagePath);
        }
      }

      const changedChunks = resolvedChunks.filter((chunk) => {
        const current = existingByTargetId.get(chunk.id);
        return (
          !current ||
          current.contentHash !== chunk.contentHash ||
          current.pagePath !== chunk.pagePath ||
          current.sectionAnchor !== chunk.sectionAnchor
        );
      });

      if (pagesToReset.size === 0 && changedChunks.length === 0) {
        return {
          sourceChunkCount: allChunks.length,
          embeddingCount: resolvedChunks.length,
        };
      }

      const newlyEmbedded = await this.embedSourceChunkEntries(
        kbId,
        model,
        changedChunks,
      );
      const changedIds = new Set(changedChunks.map((chunk) => chunk.id));

      const keptFromResetPages: KbEmbeddingRecord[] = [];
      for (const pagePath of pagesToReset) {
        if (pagePath.startsWith("sources/")) {
          await this.db.deleteKbEmbeddingsBySource(
            kbId,
            pagePath.slice("sources/".length),
          );
        } else {
          await this.db.deleteKbEmbeddingsByPage(kbId, pagePath);
        }
        const nextIds = nextTargetIdsByPage.get(pagePath);
        for (const row of existingByPage.get(pagePath) ?? []) {
          if (nextIds?.has(row.targetId) && !changedIds.has(row.targetId)) {
            keptFromResetPages.push(row);
          }
        }
      }

      await this.db.upsertKbEmbeddingsBatch([
        ...keptFromResetPages,
        ...newlyEmbedded,
      ]);

      const keptUnchangedCount = resolvedChunks.length - changedChunks.length;
      return {
        sourceChunkCount: allChunks.length,
        embeddingCount: keptUnchangedCount + newlyEmbedded.length,
      };
    } catch (error) {
      this.logger?.warn("embedding_kb_source_chunks_sync_failed", {
        kbId,
        error: errorMessage(error),
      });
      return { sourceChunkCount: allChunks.length, embeddingCount: 0 };
    } finally {
      this.invalidateEmbeddingCache(kbId);
    }
  }

  private async syncPageEmbeddingsBestEffort(
    kbId: string,
    pagePath: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) return;

    let mutated = false;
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

      mutated = true;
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
    } finally {
      if (mutated) {
        this.invalidateEmbeddingCache(kbId);
      }
    }
  }

  private async syncKbEmbeddingsBestEffort(
    kbId: string,
    entries: readonly SectionIndexEntry[],
  ): Promise<void> {
    const embedder = this.embeddingService;
    if (!embedder?.isEnabled()) {
      this.invalidateEmbeddingCache(kbId);
      return;
    }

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
    } finally {
      this.invalidateEmbeddingCache(kbId);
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

  private async embedSourceChunkEntries(
    kbId: string,
    model: string,
    chunks: ReadonlyArray<{
      id: string;
      sourceName: string;
      pagePath: string;
      sectionAnchor: string;
      content: string;
      contentHash: string;
    }>,
  ): Promise<KbEmbeddingRecord[]> {
    const embedder = this.embeddingService;
    if (!embedder || chunks.length === 0) return [];
    const texts = chunks.map((chunk) =>
      buildSourceChunkEmbeddingText(chunk.sourceName, chunk.content),
    );
    const vectors = await embedder.embedTexts(texts);
    const now = new Date().toISOString();

    return chunks.flatMap((chunk, idx): KbEmbeddingRecord[] => {
      const vec = vectors[idx];
      if (!vec || vec.length === 0) return [];
      return [
        {
          id: makeSourceChunkEmbeddingId(kbId, chunk.id, model),
          kbId,
          targetKind: "source_chunk",
          targetId: chunk.id,
          pagePath: chunk.pagePath,
          sectionAnchor: chunk.sectionAnchor,
          model,
          dimensions: vec.length,
          contentHash: chunk.contentHash,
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
    const normalizedQueryVec = ensureNormalizedVector(queryVec);
    const matrices = await this.getPackedVectorMatrices(
      candidateKbIds,
      model,
      "section",
    );
    const scoredEmbeddings = this.scoreMatricesTopK(
      matrices,
      normalizedQueryVec,
      poolLimit,
    );

    let vectorHits: IndexedSectionHit[] = [];
    if (scoredEmbeddings.length > 0) {
      const sectionRows = await this.db.getSectionsByRefs(
        scoredEmbeddings.map(({ ref }) => ({
          kbId: ref.kbId,
          page: ref.pagePath,
          section: ref.sectionAnchor,
        })),
      );
      const sectionByKey = new Map(
        sectionRows.map((row) => [
          `${row.kbId}\0${row.page}\0${row.section}`,
          row,
        ]),
      );
      vectorHits = scoredEmbeddings
        .flatMap(({ ref, similarity }): IndexedSectionHit[] => {
          const hit = sectionByKey.get(
            `${ref.kbId}\0${ref.pagePath}\0${ref.sectionAnchor}`,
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
    await this.appendFallbackSourceChunks(
      results,
      input,
      limit,
      terms,
      "hybrid",
      normalizedQueryVec,
    );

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
    queryVec?: Float32Array,
  ): Promise<void> {
    if (results.length >= limit) return;

    const coveredSourceRefs = new Set<string>();
    for (const item of results) {
      for (const src of item.sources ?? []) {
        coveredSourceRefs.add(src.toLowerCase());
      }
    }
    const remaining = limit - results.length;
    const useHybrid =
      mode === "hybrid" &&
      Boolean(this.embeddingService?.isEnabled()) &&
      Boolean(queryVec);
    const poolLimit = useHybrid ? Math.max(remaining * 3, 20) : remaining * 2;
    const lexicalChunks = await this.db.searchSourceChunks({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      limit: poolLimit,
      mode: mode === "hybrid" ? "bm25" : mode,
    });

    let chunkHits: IndexedSourceChunkHit[] = lexicalChunks;
    if (useHybrid && queryVec && this.embeddingService) {
      const candidateKbIds = input.kbIds ?? [];
      const normalizedQueryVec = ensureNormalizedVector(queryVec);
      const matrices = await this.getPackedVectorMatrices(
        candidateKbIds,
        this.embeddingService.getModelId(),
        "source_chunk",
      );
      const scoredEmbeddings = this.scoreMatricesTopK(
        matrices,
        normalizedQueryVec,
        poolLimit,
      );

      let vectorChunks: IndexedSourceChunkHit[] = [];
      if (scoredEmbeddings.length > 0) {
        const resolvedChunks = await this.db.getSourceChunksByIds(
          scoredEmbeddings.map(({ ref }) => ref.targetId),
        );
        const chunkById = new Map(
          resolvedChunks.map((row) => [row.chunkId, row]),
        );
        vectorChunks = scoredEmbeddings.flatMap(
          ({ ref, similarity }): IndexedSourceChunkHit[] => {
            const hit = chunkById.get(ref.targetId);
            if (!hit) return [];
            if (input.workspaceId && hit.workspaceId !== input.workspaceId) {
              return [];
            }
            return [{ ...hit, score: similarity }];
          },
        );
      }

      const fused = reciprocalRankFusion<IndexedSourceChunkHit>(
        [
          lexicalChunks.map((chunk) => ({
            key: chunk.chunkId,
            item: chunk,
          })),
          vectorChunks.map((chunk) => ({
            key: chunk.chunkId,
            item: chunk,
          })),
        ],
        60,
      );
      chunkHits = fused.map((entry) => ({
        ...entry.item,
        score: entry.score,
      }));
    }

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

  private getCachedVectorMatrix(
    kbId: string,
    model: string,
    targetKind: KbEmbeddingTargetKind,
  ): PackedVectorMatrix | undefined {
    const key = `${kbId}\0${model}\0${targetKind}`;
    const hit = this.vectorMatrixCache.get(key);
    if (!hit) return undefined;
    this.vectorMatrixCache.delete(key);
    this.vectorMatrixCache.set(key, hit);
    return hit;
  }

  private setCachedVectorMatrix(key: string, matrix: PackedVectorMatrix): void {
    const existing = this.vectorMatrixCache.get(key);
    if (existing) {
      this.vectorMatrixCacheBytes -= existing.data.byteLength;
      this.vectorMatrixCache.delete(key);
    }
    const entryBytes = matrix.data.byteLength;
    if (entryBytes > MAX_VECTOR_MATRIX_CACHE_BYTES) {
      return;
    }
    while (
      this.vectorMatrixCache.size >= MAX_VECTOR_MATRIX_CACHE_ENTRIES ||
      (this.vectorMatrixCache.size > 0 &&
        this.vectorMatrixCacheBytes + entryBytes >
          MAX_VECTOR_MATRIX_CACHE_BYTES)
    ) {
      const oldestKey = this.vectorMatrixCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.vectorMatrixCache.get(oldestKey);
      this.vectorMatrixCache.delete(oldestKey);
      if (oldest) {
        this.vectorMatrixCacheBytes -= oldest.data.byteLength;
      }
    }
    this.vectorMatrixCache.set(key, matrix);
    this.vectorMatrixCacheBytes += entryBytes;
  }

  private loadPackedVectorMatrix(
    kbId: string,
    model: string,
    targetKind: KbEmbeddingTargetKind,
  ): Promise<PackedVectorMatrix> {
    const key = `${kbId}\0${model}\0${targetKind}`;
    const cached = this.getCachedVectorMatrix(kbId, model, targetKind);
    if (cached) {
      return Promise.resolve(cached);
    }
    const pending = this.vectorMatrixInFlight.get(key);
    if (pending) {
      return pending;
    }

    const promise = Promise.resolve().then(
      async (): Promise<PackedVectorMatrix> => {
        try {
          const records = await this.db.listKbEmbeddings({
            kbIds: [kbId],
            model,
            targetKind,
          });
          let matrix = EMPTY_PACKED_VECTOR_MATRIX;
          if (records.length > 0) {
            let dimensions = 0;
            for (const record of records) {
              const len = Math.floor(record.vectorBlob.byteLength / 4);
              if (len > 0) {
                dimensions = len;
                break;
              }
            }
            if (dimensions > 0) {
              const rawData = new Float32Array(records.length * dimensions);
              const refs: PackedVectorRef[] = [];
              let count = 0;
              for (const record of records) {
                const vec = decodeVector(record.vectorBlob);
                if (vec.length !== dimensions) continue;
                const normSq = dotProductAt(vec, 0, vec, dimensions);
                if (normSq === 0) continue;
                const rowOffset = count * dimensions;
                if (Math.abs(normSq - 1) <= NORM_EPSILON) {
                  rawData.set(vec, rowOffset);
                } else {
                  const invNorm = 1 / Math.sqrt(normSq);
                  for (let j = 0; j < dimensions; j += 1) {
                    rawData[rowOffset + j] = vec[j] * invNorm;
                  }
                }
                refs.push({
                  id: record.id,
                  targetId: record.targetId,
                  kbId: record.kbId,
                  pagePath: record.pagePath,
                  sectionAnchor: record.sectionAnchor,
                });
                count += 1;
              }
              if (count > 0) {
                matrix = {
                  dimensions,
                  count,
                  data:
                    count === records.length
                      ? rawData
                      : rawData.slice(0, count * dimensions),
                  refs,
                };
              }
            }
          }
          if (this.vectorMatrixInFlight.get(key) === promise) {
            this.setCachedVectorMatrix(key, matrix);
          }
          return matrix;
        } finally {
          if (this.vectorMatrixInFlight.get(key) === promise) {
            this.vectorMatrixInFlight.delete(key);
          }
        }
      },
    );

    this.vectorMatrixInFlight.set(key, promise);
    return promise;
  }

  private async getPackedVectorMatrices(
    kbIds: readonly string[],
    model: string,
    targetKind: KbEmbeddingTargetKind,
  ): Promise<PackedVectorMatrix[]> {
    if (kbIds.length === 0) return [];
    const uniqueKbIds = kbIds.length === 1 ? kbIds : Array.from(new Set(kbIds));
    let missing: string[] | null = null;
    const matrices: PackedVectorMatrix[] = [];
    for (const kbId of uniqueKbIds) {
      const cached = this.getCachedVectorMatrix(kbId, model, targetKind);
      if (cached) {
        matrices.push(cached);
      } else {
        if (!missing) missing = [];
        missing.push(kbId);
      }
    }
    if (missing) {
      const loaded = await Promise.all(
        missing.map((kbId) =>
          this.loadPackedVectorMatrix(kbId, model, targetKind),
        ),
      );
      for (const matrix of loaded) {
        matrices.push(matrix);
      }
    }
    return matrices;
  }

  private scoreMatricesTopK(
    matrices: readonly PackedVectorMatrix[],
    queryVec: Float32Array,
    topKLimit: number,
  ): ScoredVectorRef[] {
    if (topKLimit <= 0 || queryVec.length === 0) return [];
    const queryDims = queryVec.length;
    const top: ScoredVectorRef[] = [];
    let minScore = 0;

    for (let m = 0; m < matrices.length; m += 1) {
      const matrix = matrices[m];
      if (matrix.count === 0 || matrix.dimensions !== queryDims) continue;
      const data = matrix.data;
      const refs = matrix.refs;
      const count = matrix.count;
      for (let i = 0, offset = 0; i < count; i += 1, offset += queryDims) {
        const similarity = dotProductAt(data, offset, queryVec, queryDims);
        if (!(similarity > minScore)) continue;
        const ref = refs[i];
        if (top.length < topKLimit) {
          let pos = top.length;
          while (pos > 0 && top[pos - 1].similarity < similarity) {
            pos -= 1;
          }
          top.splice(pos, 0, { ref, similarity });
          if (top.length === topKLimit) {
            minScore = top[topKLimit - 1].similarity;
          }
        } else {
          const reused = top[topKLimit - 1];
          reused.ref = ref;
          reused.similarity = similarity;
          let pos = topKLimit - 1;
          while (pos > 0 && top[pos - 1].similarity < similarity) {
            top[pos] = top[pos - 1];
            pos -= 1;
          }
          top[pos] = reused;
          minScore = top[topKLimit - 1].similarity;
        }
      }
    }

    return top;
  }

  private buildEntriesForPage(
    kb: KnowledgeBase,
    pagePath: string,
    markdown: string,
  ): SectionIndexEntry[] {
    const units = splitH2Sections(markdown, pagePath, {
      maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
      includeNonCurrent: true,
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
