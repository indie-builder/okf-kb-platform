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
import type { EmbeddingProvider } from "./embeddings.js";

const EMBEDDING_BATCH_SIZE = 64;

export function hashSectionContent(entry: {
  title: string;
  heading: string;
  description: string;
  prose: string;
}): string {
  return new Bun.CryptoHasher("sha256")
    .update(
      [entry.title, entry.heading, entry.description, entry.prose].join("\0"),
    )
    .digest("hex");
}

export class SectionIndexer {
  private readonly db: DatabaseStore;
  private readonly embeddings: EmbeddingProvider;

  constructor(db: DatabaseStore, embeddings: EmbeddingProvider) {
    this.db = db;
    this.embeddings = embeddings;
  }

  async indexPage(
    kb: KnowledgeBase,
    pagePath: string,
    markdown: string,
  ): Promise<number> {
    const normalizedPage = pagePath.replace(/^\/+/u, "");
    const entries = await this.buildEntriesForPage(
      kb,
      normalizedPage,
      markdown,
    );
    await this.db.replacePageSections(kb.id, normalizedPage, entries);
    return entries.length;
  }

  async reindexKnowledgeBase(
    kb: KnowledgeBase,
    storage: OkfStorageBackend,
  ): Promise<{ pageCount: number; sectionCount: number }> {
    const conceptPaths = await listWikiConceptPaths(storage, "/");
    const rawEntries: SectionIndexEntry[] = [];

    for (const fullPath of conceptPaths) {
      const normalizedPage = fullPath.replace(/^\/+/u, "");
      const markdown = await storage.read(fullPath);
      const units = splitH2Sections(markdown, normalizedPage, {
        maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
      });
      for (const unit of units) {
        const contentHash = hashSectionContent(unit);
        rawEntries.push({
          kbId: kb.id,
          workspaceId: kb.workspaceId,
          page: unit.page,
          section: unit.section,
          ref: unit.ref,
          title: unit.title,
          heading: unit.heading,
          description: unit.description,
          identifiers: normalizeSearchText(unit.identifiers),
          prose: unit.prose,
          sourcePaths: unit.sourcePaths,
          excerpt: unit.excerpt,
          contentHash,
        });
      }
    }

    const entries = await this.attachEmbeddings(kb.id, rawEntries);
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
    const mode: KbSearchMode = input.mode ?? "hybrid";
    const limit = Math.min(
      RETRIEVAL_LIMITS.searchResults,
      Math.max(1, input.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
    );
    const terms = extractQueryTerms(input.query, RETRIEVAL_LIMITS.queryTerms);
    const queryEmbedding =
      mode !== "lexical" && this.embeddings.enabled
        ? await this.embeddings.embedQuery(input.query)
        : null;

    const hits = await this.db.searchSections({
      workspaceId: input.workspaceId,
      kbIds: input.kbIds,
      query: input.query,
      terms,
      queryEmbedding: queryEmbedding ?? undefined,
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

    return {
      results,
      total: results.length,
    };
  }

  private async buildEntriesForPage(
    kb: KnowledgeBase,
    normalizedPage: string,
    markdown: string,
  ): Promise<SectionIndexEntry[]> {
    const units = splitH2Sections(markdown, normalizedPage, {
      maxExcerptCharacters: RETRIEVAL_LIMITS.excerptCharacters,
    });
    const rawEntries: SectionIndexEntry[] = units.map((unit) => ({
      kbId: kb.id,
      workspaceId: kb.workspaceId,
      page: unit.page,
      section: unit.section,
      ref: unit.ref,
      title: unit.title,
      heading: unit.heading,
      description: unit.description,
      identifiers: normalizeSearchText(unit.identifiers),
      prose: unit.prose,
      sourcePaths: unit.sourcePaths,
      excerpt: unit.excerpt,
      contentHash: hashSectionContent(unit),
    }));
    return this.attachEmbeddings(kb.id, rawEntries);
  }

  private async attachEmbeddings(
    kbId: string,
    entries: SectionIndexEntry[],
  ): Promise<SectionIndexEntry[]> {
    if (!this.embeddings.enabled || entries.length === 0) {
      return entries;
    }

    const hashes = entries.flatMap((entry) =>
      entry.contentHash ? [entry.contentHash] : [],
    );
    const cachedByHash = await this.db.getSectionEmbeddingsByHash(kbId, hashes);

    const missingEntries: SectionIndexEntry[] = [];
    const seenMissingHash = new Set<string>();
    for (const entry of entries) {
      const hash = entry.contentHash;
      if (hash && (cachedByHash.has(hash) || seenMissingHash.has(hash))) {
        continue;
      }
      if (hash) seenMissingHash.add(hash);
      missingEntries.push(entry);
    }

    const computedByHash = new Map<string, number[]>();
    for (let i = 0; i < missingEntries.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = missingEntries.slice(i, i + EMBEDDING_BATCH_SIZE);
      const texts = batch.map((entry) =>
        [entry.title, entry.heading, entry.description, entry.prose]
          .filter(Boolean)
          .join("\n\n")
          .slice(0, 6000),
      );
      const vectors = await this.embeddings.embedDocuments(texts);
      batch.forEach((entry, idx) => {
        const vector = vectors[idx];
        if (vector && entry.contentHash) {
          computedByHash.set(entry.contentHash, vector);
        }
      });
    }

    return entries.map((entry) => {
      const hash = entry.contentHash;
      const vector = hash
        ? (cachedByHash.get(hash) ?? computedByHash.get(hash))
        : undefined;
      return vector ? { ...entry, embedding: vector } : entry;
    });
  }
}
