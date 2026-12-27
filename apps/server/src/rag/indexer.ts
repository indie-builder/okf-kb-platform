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

const MAX_CACHE_ENTRIES = 128;
const MAX_CACHE_BYTES = 256 * 1024 * 1024;
const NORM_EPS = 1e-5;

type PackedRef = {
  id: string;
  targetId: string;
  kbId: string;
  pagePath: string;
  sectionAnchor: string;
};
type PackedMatrix = {
  dimensions: number;
  count: number;
  data: Float32Array;
  refs: PackedRef[];
};
type SyncItem = {
  id: string;
  targetId: string;
  pagePath: string;
  sectionAnchor: string;
  contentHash: string;
  text: string;
  key: string;
};
type SearchInput = {
  workspaceId?: string;
  kbIds?: string[];
  query: string;
  paths?: string[];
  limit?: number;
  mode?: KbSearchMode;
  kbNameById: ReadonlyMap<string, string>;
};

const EMPTY_MATRIX: PackedMatrix = {
  dimensions: 0,
  count: 0,
  data: new Float32Array(0),
  refs: [],
};
const sha256 = (s: string) =>
  new Bun.CryptoHasher("sha256").update(s).digest("hex");
const embId = (...p: string[]) => `emb_${sha256(p.join("\0")).slice(0, 32)}`;
const ensureUnit = (v: Float32Array) => {
  const n = dotProductAt(v, 0, v, v.length);
  return n === 0 || Math.abs(n - 1) <= NORM_EPS ? v : normalizeVector(v);
};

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

const sectionText = (
  x: { title: string; heading?: string; description?: string; prose?: string },
  proseLimit?: number,
) => {
  const out = [
    x.title,
    x.heading && x.heading !== x.title ? x.heading : "",
    x.description ?? "",
    x.prose ? (proseLimit ? x.prose.slice(0, proseLimit) : x.prose) : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return proseLimit ? out : out.slice(0, 8000);
};

const chunkItem = (
  kbId: string,
  model: string,
  c: {
    id: string;
    sourceId: string;
    sourceName: string;
    chunkIndex: number;
    content: string;
    contentHash?: string;
  },
): SyncItem => ({
  id: embId(kbId, "source_chunk", c.id, model),
  targetId: c.id,
  pagePath: `sources/${c.sourceId}`,
  sectionAnchor: `chunk-${c.chunkIndex}`,
  contentHash: c.contentHash ?? hashSourceChunkContent(c.sourceName, c.content),
  text: (c.sourceName ? `${c.sourceName}\n\n${c.content}` : c.content).slice(
    0,
    8000,
  ),
  key: c.id,
});

const rrfFuse = <T>(a: readonly T[], b: readonly T[], key: (x: T) => string) =>
  reciprocalRankFusion(
    [
      a.map((item) => ({ key: key(item), item })),
      b.map((item) => ({ key: key(item), item })),
    ],
    60,
  ).map((e) => ({ ...e.item, score: e.score }));

export class SectionIndexer {
  private embeddingService?: EmbeddingService;
  private logger?: Logger;
  private readonly cache = new Map<string, PackedMatrix>();
  private readonly inFlight = new Map<string, Promise<PackedMatrix>>();
  private cacheBytes = 0;

  constructor(
    private readonly db: DatabaseStore,
    options: { embeddingService?: EmbeddingService; logger?: Logger } = {},
  ) {
    this.embeddingService = options.embeddingService;
    this.logger = options.logger;
  }

  setEmbeddingService(embeddingService: EmbeddingService, logger?: Logger) {
    if (this.embeddingService !== embeddingService)
      this.invalidateEmbeddingCache();
    this.embeddingService = embeddingService;
    if (logger) this.logger = logger;
  }

  invalidateEmbeddingCache(kbId?: string) {
    if (!kbId) {
      this.cache.clear();
      this.inFlight.clear();
      this.cacheBytes = 0;
      return;
    }
    const p = `${kbId}\0`;
    for (const [k, m] of this.cache) {
      if (k.startsWith(p)) {
        this.cache.delete(k);
        this.cacheBytes -= m.data.byteLength;
      }
    }
    for (const k of this.inFlight.keys())
      if (k.startsWith(p)) this.inFlight.delete(k);
  }

  async indexPage(kb: KnowledgeBase, pagePath: string, markdown: string) {
    const page = pagePath.replace(/^\/+/u, "");
    const entries = this.buildEntriesForPage(kb, page, markdown);
    await this.db.replacePageSections(kb.id, page, entries);
    await this.syncSections(kb.id, entries, page);
    return entries.length;
  }

  async reindexKnowledgeBase(kb: KnowledgeBase, storage: OkfStorageBackend) {
    const paths = await listWikiConceptPaths(storage, "/");
    const entries: SectionIndexEntry[] = [];
    for (const p of paths) {
      entries.push(
        ...this.buildEntriesForPage(
          kb,
          p.replace(/^\/+/u, ""),
          await storage.read(p),
        ),
      );
    }
    await this.db.replaceKbSectionsBatch(kb.id, entries);
    await this.syncSections(kb.id, entries);
    return { pageCount: paths.length, sectionCount: entries.length };
  }

  async deletePage(kbId: string, pagePath: string) {
    const page = pagePath.replace(/^\/+/u, "");
    await this.db.deletePageSections(kbId, page);
    await this.db.deleteKbEmbeddingsByPage(kbId, page);
    this.invalidateEmbeddingCache(kbId);
  }

  async deleteSourceChunkEmbeddings(kbId: string, sourceId: string) {
    await this.db.deleteKbEmbeddingsBySource(kbId, sourceId);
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
    const emb = this.embeddingService;
    if (!emb?.isEnabled()) return 0;
    if (!chunks.length) {
      try {
        await this.db.deleteKbEmbeddingsBySource(kbId, sourceId);
      } catch (e) {
        this.logger?.warn("embedding_source_chunk_sync_failed", {
          kbId,
          sourceId,
          error: errorMessage(e),
        });
      } finally {
        this.invalidateEmbeddingCache(kbId);
      }
      return 0;
    }
    const model = emb.getModelId();
    return this.syncCore(
      kbId,
      model,
      "source_chunk",
      chunks.map((c) => chunkItem(kbId, model, { ...c, sourceId, sourceName })),
      `sources/${sourceId}`,
      "embedding_source_chunk_sync_failed",
      { kbId, sourceId },
    );
  }

  async reindexSourceChunkEmbeddings(kbId: string) {
    const all = await this.db.listKbSourceChunks(kbId);
    const emb = this.embeddingService;
    if (!emb?.isEnabled()) {
      this.invalidateEmbeddingCache(kbId);
      return { sourceChunkCount: all.length, embeddingCount: 0 };
    }
    const model = emb.getModelId();
    const embeddingCount = await this.syncCore(
      kbId,
      model,
      "source_chunk",
      all.map((c) => chunkItem(kbId, model, { ...c, id: c.chunkId })),
      undefined,
      "embedding_kb_source_chunks_sync_failed",
      { kbId },
    );
    return { sourceChunkCount: all.length, embeddingCount };
  }

  private async syncSections(
    kbId: string,
    entries: readonly SectionIndexEntry[],
    onlyPage?: string,
  ) {
    const emb = this.embeddingService;
    if (!emb?.isEnabled()) {
      if (!onlyPage) this.invalidateEmbeddingCache(kbId);
      return;
    }
    const model = emb.getModelId();
    await this.syncCore(
      kbId,
      model,
      "section",
      entries.map((e) => ({
        id: embId(kbId, "section", e.page, e.section, model),
        targetId: `${e.page}#${e.section}`,
        pagePath: e.page,
        sectionAnchor: e.section,
        contentHash: e.contentHash ?? "",
        text: sectionText(e),
        key: `${e.page}\0${e.section}`,
      })),
      onlyPage,
      onlyPage ? "embedding_page_sync_failed" : "embedding_kb_sync_failed",
      onlyPage ? { kbId, pagePath: onlyPage } : { kbId },
    );
  }

  private async syncCore(
    kbId: string,
    model: string,
    targetKind: KbEmbeddingTargetKind,
    items: readonly SyncItem[],
    onlyPage: string | undefined,
    logEvent: string,
    logFields: Record<string, unknown>,
  ): Promise<number> {
    const emb = this.embeddingService;
    if (!emb) return 0;
    const isChunk = targetKind === "source_chunk";
    const rowKey = (r: KbEmbeddingRecord) =>
      isChunk ? r.targetId : `${r.pagePath}\0${r.sectionAnchor}`;
    const delPage = (p: string) =>
      isChunk && p.startsWith("sources/")
        ? this.db.deleteKbEmbeddingsBySource(kbId, p.slice(8))
        : this.db.deleteKbEmbeddingsByPage(kbId, p);
    let mutated = false;
    try {
      const existing = (
        await this.db.listKbEmbeddings({ kbIds: [kbId], model, targetKind })
      ).filter((r) => !onlyPage || r.pagePath === onlyPage);
      const byKey = new Map(existing.map((r) => [rowKey(r), r]));
      const byPage = new Map<string, KbEmbeddingRecord[]>();
      for (const r of existing)
        (
          byPage.get(r.pagePath) ?? byPage.set(r.pagePath, []).get(r.pagePath)!
        ).push(r);
      const nextByPage = new Map<string, Set<string>>();
      for (const it of items)
        (
          nextByPage.get(it.pagePath) ??
          nextByPage.set(it.pagePath, new Set()).get(it.pagePath)!
        ).add(it.key);

      const resetPages = new Set<string>();
      for (const [p, rows] of byPage) {
        const next = nextByPage.get(p);
        if (!next) {
          mutated = true;
          await delPage(p);
        } else if (rows.some((r) => !next.has(rowKey(r)))) {
          resetPages.add(p);
        }
      }
      const changed = items.filter((it) => {
        const cur = byKey.get(it.key);
        if (!cur) return true;
        return isChunk
          ? cur.contentHash !== it.contentHash ||
              cur.pagePath !== it.pagePath ||
              cur.sectionAnchor !== it.sectionAnchor
          : !it.contentHash || cur.contentHash !== it.contentHash;
      });
      if (!resetPages.size && !changed.length) return items.length;

      const vectors = changed.length
        ? await emb.embedTexts(changed.map((i) => i.text))
        : [];
      const now = new Date().toISOString();
      const fresh = changed.flatMap((it, i): KbEmbeddingRecord[] => {
        const v = vectors[i];
        return v?.length
          ? [
              {
                id: it.id,
                kbId,
                targetKind,
                targetId: it.targetId,
                pagePath: it.pagePath,
                sectionAnchor: it.sectionAnchor,
                model,
                dimensions: v.length,
                contentHash: it.contentHash,
                vectorBlob: encodeVector(v),
                updatedAt: now,
              },
            ]
          : [];
      });
      const changedKeys = new Set(changed.map((i) => i.key));
      const kept: KbEmbeddingRecord[] = [];
      for (const p of resetPages) {
        await delPage(p);
        const next = nextByPage.get(p);
        kept.push(
          ...(byPage.get(p) ?? []).filter(
            (r) => next?.has(rowKey(r)) && !changedKeys.has(rowKey(r)),
          ),
        );
      }
      mutated = true;
      await this.db.upsertKbEmbeddingsBatch([...kept, ...fresh]);
      return items.length - changed.length + fresh.length;
    } catch (e) {
      this.logger?.warn(logEvent, { ...logFields, error: errorMessage(e) });
      return 0;
    } finally {
      if (!onlyPage || mutated) this.invalidateEmbeddingCache(kbId);
    }
  }

  async search(input: SearchInput): Promise<KbSearchResponse> {
    const mode: KbSearchMode = input.mode ?? "bm25";
    const limit = Math.min(
      RETRIEVAL_LIMITS.searchResults,
      Math.max(1, input.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
    );
    const terms = extractQueryTerms(input.query, RETRIEVAL_LIMITS.queryTerms);
    const emb = mode === "hybrid" ? this.embeddingService : undefined;
    const hybridReady = Boolean(emb?.isEnabled());
    const poolLimit = Math.max(limit * 3, 20);
    const lexical = await this.db.searchSections({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      paths: input.paths,
      limit: hybridReady ? poolLimit : limit,
      mode: mode === "hybrid" ? "bm25" : mode,
    });

    let queryVec: Float32Array | undefined;
    if (hybridReady && emb) {
      try {
        [queryVec] = await emb.embedTexts([input.query]);
      } catch (e) {
        this.logger?.warn("embedding_query_failed", { error: errorMessage(e) });
      }
    }

    let finalHits = lexical.slice(0, limit);
    let hybridUsed = false;
    let reranked = false;
    let unitQuery: Float32Array | undefined;

    if (mode === "hybrid" && emb && queryVec) {
      unitQuery = ensureUnit(queryVec);
      hybridUsed = true;
      const scored = await this.scoreVectors(
        input.kbIds ?? [],
        emb.getModelId(),
        "section",
        unitQuery,
        poolLimit,
      );
      let vectorHits: IndexedSectionHit[] = [];
      if (scored.length) {
        const rows = await this.db.getSectionsByRefs(
          scored.map(({ ref }) => ({
            kbId: ref.kbId,
            page: ref.pagePath,
            section: ref.sectionAnchor,
          })),
        );
        const byK = new Map(
          rows.map((r) => [`${r.kbId}\0${r.page}\0${r.section}`, r]),
        );
        vectorHits = scored
          .flatMap(({ ref, similarity }) => {
            const h = byK.get(
              `${ref.kbId}\0${ref.pagePath}\0${ref.sectionAnchor}`,
            );
            return h
              ? [
                  {
                    ...h,
                    score:
                      similarity *
                      computePathBoost(h.sourcePaths, h.page, input.paths),
                  },
                ]
              : [];
          })
          .sort((l, r) => r.score - l.score);
      }
      const pool = rrfFuse(
        lexical,
        vectorHits,
        (h) => `${h.kbId}\0${h.page}\0${h.section}`,
      ).slice(0, Math.max(limit * 2, 10));
      finalHits = pool.slice(0, limit);
      if (emb.isRerankEnabled() && pool.length) {
        const rr = await emb.rerank(
          input.query,
          pool.map((e) => sectionText(e, 2000)),
          limit,
        );
        if (rr?.length) {
          finalHits = rr.flatMap((it) =>
            pool[it.index] ? [{ ...pool[it.index]!, score: it.score }] : [],
          );
          reranked = true;
        }
      }
    }

    const results: KbSearchResult[] = finalHits.map((h) => {
      const kbName = input.kbNameById.get(h.kbId);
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
        score: Number(h.score.toFixed(6)),
        ...(h.sourcePaths.length ? { sources: h.sourcePaths } : {}),
      };
    });

    await this.appendFallbackSourceChunks(
      results,
      input,
      limit,
      terms,
      hybridUsed ? "hybrid" : mode === "hybrid" ? "bm25" : mode,
      unitQuery,
    );
    return mode === "hybrid"
      ? { results, total: results.length, hybridUsed, reranked }
      : { results, total: results.length };
  }

  private async appendFallbackSourceChunks(
    results: KbSearchResult[],
    input: SearchInput,
    limit: number,
    terms: string[],
    mode: KbSearchMode,
    queryVec?: Float32Array,
  ) {
    if (results.length >= limit) return;
    const covered = [
      ...new Set(
        results.flatMap((i) => (i.sources ?? []).map((s) => s.toLowerCase())),
      ),
    ];
    const remaining = limit - results.length;
    const useHybrid =
      mode === "hybrid" &&
      Boolean(this.embeddingService?.isEnabled()) &&
      Boolean(queryVec);
    const poolLimit = useHybrid ? Math.max(remaining * 3, 20) : remaining * 2;
    const lexical = await this.db.searchSourceChunks({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      limit: poolLimit,
      mode: mode === "hybrid" ? "bm25" : mode,
    });

    let chunkHits: IndexedSourceChunkHit[] = lexical;
    if (useHybrid && queryVec && this.embeddingService) {
      const scored = await this.scoreVectors(
        input.kbIds ?? [],
        this.embeddingService.getModelId(),
        "source_chunk",
        ensureUnit(queryVec),
        poolLimit,
      );
      let vectorChunks: IndexedSourceChunkHit[] = [];
      if (scored.length) {
        const byId = new Map(
          (
            await this.db.getSourceChunksByIds(
              scored.map((s) => s.ref.targetId),
            )
          ).map((r) => [r.chunkId, r]),
        );
        vectorChunks = scored.flatMap(({ ref, similarity }) => {
          const h = byId.get(ref.targetId);
          return h &&
            (!input.workspaceId || h.workspaceId === input.workspaceId)
            ? [{ ...h, score: similarity }]
            : [];
        });
      }
      chunkHits = rrfFuse(lexical, vectorChunks, (c) => c.chunkId);
    }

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
      const raw = Math.max(0.0001, c.score * 0.35);
      const score =
        minSec !== undefined
          ? Math.min(raw, minSec * 0.5 * (0.5 + 0.5 * (c.score / maxChunk)))
          : raw;
      const srcRef = c.sourceUri ?? `doc://${c.sourceId}`;
      const sec = `chunk-${c.chunkIndex}`;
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
        content:
          extractRelevantExcerpt(
            c.content,
            terms,
            RETRIEVAL_LIMITS.excerptCharacters,
          ) || c.content.slice(0, RETRIEVAL_LIMITS.excerptCharacters),
        score: Number(score.toFixed(6)),
        sources: [srcRef],
        sourceId: c.sourceId,
        chunkIndex: c.chunkIndex,
      });
    }
  }

  private getCached(key: string): PackedMatrix | undefined {
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit;
  }

  private setCached(key: string, matrix: PackedMatrix) {
    const prev = this.cache.get(key);
    if (prev) {
      this.cacheBytes -= prev.data.byteLength;
      this.cache.delete(key);
    }
    const bytes = matrix.data.byteLength;
    if (bytes > MAX_CACHE_BYTES) return;
    while (
      this.cache.size >= MAX_CACHE_ENTRIES ||
      (this.cache.size > 0 && this.cacheBytes + bytes > MAX_CACHE_BYTES)
    ) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cacheBytes -= this.cache.get(oldestKey)?.data.byteLength ?? 0;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, matrix);
    this.cacheBytes += bytes;
  }

  private loadMatrix(
    kbId: string,
    model: string,
    targetKind: KbEmbeddingTargetKind,
  ): Promise<PackedMatrix> {
    const key = `${kbId}\0${model}\0${targetKind}`;
    const cached = this.getCached(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const promise = Promise.resolve().then(async (): Promise<PackedMatrix> => {
      try {
        const records = await this.db.listKbEmbeddings({
          kbIds: [kbId],
          model,
          targetKind,
        });
        let matrix = EMPTY_MATRIX;
        const dims =
          records
            .map((r) => Math.floor(r.vectorBlob.byteLength / 4))
            .find((l) => l > 0) ?? 0;
        if (dims > 0) {
          const data = new Float32Array(records.length * dims);
          const refs: PackedRef[] = [];
          let count = 0;
          for (const r of records) {
            const vec = decodeVector(r.vectorBlob);
            if (vec.length !== dims) continue;
            const normSq = dotProductAt(vec, 0, vec, dims);
            if (normSq === 0) continue;
            const off = count * dims;
            if (Math.abs(normSq - 1) <= NORM_EPS) data.set(vec, off);
            else {
              const inv = 1 / Math.sqrt(normSq);
              for (let j = 0; j < dims; j += 1) data[off + j] = vec[j] * inv;
            }
            refs.push({
              id: r.id,
              targetId: r.targetId,
              kbId: r.kbId,
              pagePath: r.pagePath,
              sectionAnchor: r.sectionAnchor,
            });
            count += 1;
          }
          if (count > 0) {
            matrix = {
              dimensions: dims,
              count,
              data:
                count === records.length ? data : data.slice(0, count * dims),
              refs,
            };
          }
        }
        if (this.inFlight.get(key) === promise) this.setCached(key, matrix);
        return matrix;
      } finally {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private async scoreVectors(
    kbIds: readonly string[],
    model: string,
    targetKind: KbEmbeddingTargetKind,
    queryVec: Float32Array,
    topKLimit: number,
  ): Promise<Array<{ ref: PackedRef; similarity: number }>> {
    if (!kbIds.length || topKLimit <= 0 || !queryVec.length) return [];
    const uniq = kbIds.length === 1 ? kbIds : Array.from(new Set(kbIds));
    const missing: string[] = [];
    const matrices: PackedMatrix[] = [];
    for (const id of uniq) {
      const hit = this.getCached(`${id}\0${model}\0${targetKind}`);
      if (hit) matrices.push(hit);
      else missing.push(id);
    }
    if (missing.length)
      matrices.push(
        ...(await Promise.all(
          missing.map((id) => this.loadMatrix(id, model, targetKind)),
        )),
      );

    const dims = queryVec.length;
    const top: Array<{ ref: PackedRef; similarity: number }> = [];
    let minScore = 0;
    for (let m = 0; m < matrices.length; m += 1) {
      const { data, refs, count, dimensions } = matrices[m];
      if (!count || dimensions !== dims) continue;
      for (let i = 0, off = 0; i < count; i += 1, off += dims) {
        const sim = dotProductAt(data, off, queryVec, dims);
        if (!(sim > minScore)) continue;
        const ref = refs[i];
        let pos = top.length < topKLimit ? top.length : topKLimit - 1;
        const entry =
          top.length < topKLimit
            ? { ref, similarity: sim }
            : Object.assign(top[pos], { ref, similarity: sim });
        if (top.length < topKLimit) top.push(entry);
        while (pos > 0 && top[pos - 1].similarity < sim) {
          top[pos] = top[pos - 1];
          pos -= 1;
        }
        top[pos] = entry;
        if (top.length === topKLimit) minScore = top[topKLimit - 1].similarity;
      }
    }
    return top;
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
