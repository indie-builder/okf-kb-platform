import path from "node:path";
import {
  type KbSearchPort,
  runKbQaAgent,
  streamKbQaAgent,
} from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import { publicationState, RETRIEVAL_LIMITS } from "@okf-kb/shared";
import type * as S from "@okf-kb/shared";
import { badRequest, errorMessage, notFound } from "../errors.js";
import type { KbService } from "../kb-service.js";
import * as d from "./diff-utils.js";
import * as u from "./text-utils.js";
import type { AskParams, AuthActor, SearchParams } from "./types.js";

interface ReadablePage {
  kind: "faq" | "source" | "page";
  page: string;
  title: string;
  type: string;
  description?: string;
  tags: string[];
  fullText: string;
  sections: Array<{ anchor: string; heading?: string; content: string }>;
  sources: S.OkfSource[];
  sourceResources: string[];
  verified: string[];
  trustStatus: S.CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  driftIssueCount?: number;
  unresolvedIssueCount?: number;
  inspectedClaims?: S.InspectedClaim[];
}

async function loadReadablePage(
  svc: KbService,
  kb: S.KnowledgeBase,
  rawPage: string,
  needClaims = false,
): Promise<ReadablePage> {
  const faqId = u.extractFaqPageId(rawPage);
  if (faqId) {
    const faq = await svc.db.getKbFaq(kb.id, faqId);
    if (!faq)
      throw notFound(`FAQ "${faqId}" not found in knowledge base "${kb.id}".`);
    const sp = faq.sourcePage;
    return {
      kind: "faq",
      page: `faq/${faq.id}`,
      title: faq.question,
      type: "faq",
      description: "Standard FAQ entry",
      tags: faq.tags,
      fullText: faq.answer,
      sections: [
        { anchor: "faq", heading: "标准问答 FAQ", content: faq.answer },
      ],
      sources: sp ? [{ resource: sp, label: faq.question }] : [],
      sourceResources: sp ? [sp] : [],
      verified: faq.createdBy ? [faq.createdBy] : [],
      trustStatus: "verified",
      inspectedClaims: [],
    };
  }
  const srcId = u.extractSourceChunkPageId(rawPage);
  if (srcId) {
    const src = await svc.db.getDataSource(kb.id, srcId);
    if (!src)
      throw notFound(
        `Data source "${srcId}" not found in knowledge base "${kb.id}".`,
      );
    const chunks = await svc.db.listSourceChunks(kb.id, srcId);
    const res = src.uri ?? `doc://${src.id}`;
    const sections = chunks.map((c) => ({
      anchor: `chunk-${c.chunkIndex}`,
      heading: `Source Chunk #${c.chunkIndex + 1}`,
      content: okf.formatUntrustedSnippet(res, c.content),
    }));
    return {
      kind: "source",
      page: `sources/${srcId}`,
      title: src.name,
      type: "source_chunk",
      description: "Uncompiled source chunk",
      tags: [src.type],
      fullText: okf.formatUntrustedSnippet(
        res,
        chunks.map((c) => c.content).join("\n\n"),
      ),
      sections,
      sources: [{ resource: res, label: src.name }],
      sourceResources: [res],
      verified: [],
      trustStatus: "generated",
      inspectedClaims: [],
    };
  }
  const rel = u.normalizePagePath(rawPage);
  const { page: stored, parsedSections } = await svc._getPageRecord(kb, rel);
  const page = await svc.withScenarioTrust(kb, stored);
  const raw = okf.isRawPath(rel);
  const ci =
    needClaims && !raw
      ? await svc._getPageClaims(kb.id, rel, page.versionHash)
      : null;
  const trust = ci
    ? u.computePageTrustMetadata(page, ci.issues)
    : { trustStatus: "generated" as const };
  const sections = parsedSections.map((s) =>
    u.clean({
      anchor: s.anchor,
      heading: s.heading || undefined,
      content: raw ? okf.formatUntrustedSnippet(rel, s.raw) : s.raw,
    }),
  );
  return u.clean({
    kind: "page" as const,
    page: rel,
    title: page.title,
    type: page.type,
    description: page.description,
    tags: page.tags,
    fullText: raw
      ? okf.formatUntrustedSnippet(rel, page.markdown)
      : page.markdown,
    sections,
    sources: page.sources,
    sourceResources: page.sources.map((s) => s.resource),
    verified:
      trust.trustStatus === "verified" ? page.verified.map((v) => v.by) : [],
    ...trust,
    inspectedClaims: ci?.claims ?? [],
  });
}

function matchSection(rp: ReadablePage, req: string) {
  const n = req.replace(/^#/u, "").trim().toLowerCase();
  const byAnchor = rp.sections.find((s) => s.anchor.toLowerCase() === n);
  const byHead =
    rp.kind === "page"
      ? rp.sections.find((s) => s.heading?.trim().toLowerCase() === n)
      : undefined;
  const found =
    byAnchor ??
    byHead ??
    (rp.kind === "page" && n === "section" ? rp.sections[0] : undefined);
  if (found) return found;
  if (rp.kind === "source")
    throw notFound(`Chunk "${req}" not found in source "${rp.page.slice(8)}".`);
  const avail = rp.sections.map((s) => s.anchor).join(", ") || "none";
  throw notFound(
    `Section "${req}" not found in "${rp.page}". Available sections: ${avail}`,
  );
}

function nodeToEnrichMeta(n: okf.WikiNode): u.PageEnrichMeta {
  return u.clean({
    aliases: n.aliases,
    tags: n.tags,
    noteType: n.type,
    status: n.status,
    supersededBy: n.supersededBy,
    trustTier: n.trustTier,
    isStale: n.isStale || publicationState(n) === "expired",
  });
}

function collectDeduplicatedAlerts(
  hits: readonly S.KbSearchResult[],
): S.SearchEpistemicAlert[] {
  const out: S.SearchEpistemicAlert[] = [];
  const seen = new Set<string>();
  for (const hit of hits) {
    for (const alert of hit.epistemicAlerts ?? []) {
      const [p1, p2] =
        alert.source < alert.related
          ? [alert.source, alert.related]
          : [alert.related, alert.source];
      const key = `${alert.type}\0${p1}\0${p2}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(alert);
    }
  }
  return out;
}

function synthesizeGraphNeighborHit(
  kbId: string,
  kbName: string | undefined,
  eh: okf.ExpandedEpistemicHit<S.KbSearchResult>,
  terms: readonly string[],
): S.KbSearchResult | null {
  const node = eh.node;
  if (!node) return null;
  const parsed = okf.parseMarkdownSections(node.body);
  const picked = parsed.find((s) => s.depth === 2) ?? parsed[0];
  const section = picked?.anchor ?? "section";
  const heading = picked && picked.depth > 1 ? picked.heading : undefined;
  const content =
    okf.extractRelevantExcerpt(
      picked?.raw ?? node.body,
      terms,
      RETRIEVAL_LIMITS.excerptCharacters,
    ) ||
    node.description ||
    node.body.slice(0, RETRIEVAL_LIMITS.excerptCharacters);
  return u.clean({
    kind: "section" as const,
    kbId,
    kbName,
    page: eh.page,
    section,
    ref: [eh.page, section] as [string, string],
    title: node.title,
    heading,
    description: node.description || undefined,
    content,
    score: eh.score,
    status: eh.status,
    supersededBy: node.supersededBy,
    aliases: node.aliases.length ? node.aliases : undefined,
    tags: node.tags.length ? node.tags : undefined,
    trustTier: node.trustTier,
    isStale: node.isStale || publicationState(node) === "expired",
    bm25Score: eh.bm25Score,
    graphBoost: eh.graphBoost,
    graphExpanded: eh.graphExpanded,
    viaEdges: eh.viaEdges.length ? eh.viaEdges : undefined,
    epistemicAlerts: eh.epistemicAlerts.length ? eh.epistemicAlerts : undefined,
  });
}

async function documentScope(
  svc: KbService,
  kbs: readonly S.KnowledgeBase[],
  trust?: S.KbSearchTrust,
) {
  if (!trust || trust === "all") return;
  const refs = await Promise.all(
    kbs.map(async (kb) => {
      const graph = await svc.getGraphForKb(kb);
      const candidates = graph.nodes
        .filter((n) => okf.meetsSearchTrust(n, trust))
        .map((n) => n.id + ".md");
      if (!candidates.length) return [];
      const { issues } = await svc.claimsService.inspectKbClaims(
        kb.id,
        candidates,
      );
      const outdated = new Set(issues.map((i) => i.page));
      const docs = await svc.listPagesForKb(kb);
      for (const page of docs)
        if (page.scenario === null) outdated.add(page.path);
      for (const report of await svc.scenariosForKb(kb, docs, outdated))
        if (!okf.scenarioEligible(report, trust)) outdated.add(report.path);
      return candidates
        .filter((page) => !outdated.has(page))
        .map((page) => kb.id + "/" + page);
    }),
  );
  return new Set(refs.flat());
}

async function enrichAndExpandSearchResults(
  svc: KbService,
  kbs: readonly S.KnowledgeBase[],
  rawResults: readonly S.KbSearchResult[],
  options: {
    query: string;
    expandHops: 0 | 1;
    includeRaw: boolean;
    eligiblePages?: ReadonlySet<string>;
    limit: number;
    kbNameById: ReadonlyMap<string, string>;
  },
): Promise<{
  results: S.KbSearchResult[];
  epistemicAlerts: S.SearchEpistemicAlert[];
}> {
  const kbById = new Map(kbs.map((kb) => [kb.id, kb]));
  const sectionHits = rawResults.filter((h) => h.kind === "section");
  const rawChunkHits = rawResults.filter((h) => h.kind !== "section");
  const pagesByKb = new Map<string, Set<string>>();
  for (const h of sectionHits) {
    if (!kbById.has(h.kbId)) continue;
    (
      pagesByKb.get(h.kbId) ?? pagesByKb.set(h.kbId, new Set()).get(h.kbId)!
    ).add(h.page);
  }
  if (!pagesByKb.size) {
    return {
      results: rawChunkHits.slice(0, options.limit),
      epistemicAlerts: [],
    };
  }

  const graphsByKb = new Map<string, okf.WikiGraph>();
  const metaByKb = new Map<string, Map<string, u.PageEnrichMeta>>();
  await Promise.all(
    Array.from(pagesByKb.entries()).map(async ([kbId, pages]) => {
      const kb = kbById.get(kbId)!;
      const vt = await svc.getKbVersionTag(kb);
      const map = new Map<string, u.PageEnrichMeta>();
      const g =
        options.expandHops >= 1
          ? await svc.getGraphForKb(kb)
          : await svc.cache.get<okf.WikiGraph>(`graph:${kb.id}:${vt}`);
      if (g) {
        graphsByKb.set(kbId, g);
        for (const n of g.nodes) map.set(n.id, nodeToEnrichMeta(n));
        metaByKb.set(kbId, map);
        return;
      }
      const snapRaw = await svc.cache.get<unknown>(`snapshot:${kb.id}:${vt}`);
      const snap =
        snapRaw instanceof u.InMemorySnapshotBackend ? snapRaw : null;
      const st = snap ? null : svc.storageManager.getKbStorage(kbId);
      const exists = async (vp: string) =>
        snap ? snap.exists(vp) : Boolean(st && (await st.exists(vp)));
      await Promise.all(
        Array.from(pages).map(async (rawPage) => {
          const cleanPath = rawPage.replace(/^\/+/u, "");
          const nid = cleanPath.replace(/\.md$/iu, "");
          const meta = await svc.cache.getOrSet<u.PageEnrichMeta | null>(
            `page-enrich-meta:${kb.id}:${vt}:${cleanPath}`,
            async () => {
              const md = snap
                ? snap.getFile(cleanPath)
                : st && (await st.exists(cleanPath))
                  ? await st.read(cleanPath)
                  : undefined;
              return md === undefined
                ? null
                : u.extractPageEnrichMeta(md, cleanPath, nid, exists);
            },
          );
          if (meta) map.set(nid, meta);
        }),
      );
      metaByKb.set(kbId, map);
    }),
  );

  const enrichedSections = sectionHits
    .map((h): S.KbSearchResult => {
      const nid = h.page.replace(/^\/+/u, "").replace(/\.md$/iu, "");
      const meta = metaByKb.get(h.kbId)?.get(nid);
      const mult = okf.computeOkfDocumentMultiplier(
        h.page,
        meta?.noteType,
        meta?.status,
        okf.isRawPath(h.page),
      );
      const bm25Score = Number((h.score * mult).toFixed(6));
      return u.clean({
        ...h,
        score: bm25Score,
        bm25Score,
        aliases: meta?.aliases.length ? meta.aliases : undefined,
        tags: meta?.tags.length ? meta.tags : undefined,
        status: meta?.status,
        supersededBy: meta?.supersededBy,
        trustTier: meta?.trustTier,
        isStale: meta?.isStale,
      });
    })
    .sort((a, b) => b.score - a.score);

  if (options.expandHops === 0) {
    const results = [...enrichedSections, ...rawChunkHits]
      .sort((a, b) => b.score - a.score)
      .slice(0, options.limit);
    return { results, epistemicAlerts: [] };
  }

  const bm25Terms = okf.tokenizeOkfBm25(options.query);
  const terms = bm25Terms.length
    ? bm25Terms
    : okf.extractQueryTerms(options.query, RETRIEVAL_LIMITS.queryTerms);
  const hitsByKb = new Map<string, S.KbSearchResult[]>();
  for (const hit of enrichedSections) {
    (hitsByKb.get(hit.kbId) ?? hitsByKb.set(hit.kbId, []).get(hit.kbId)!).push(
      hit,
    );
  }
  const expandedSections: S.KbSearchResult[] = [];
  for (const [kbId, kbHits] of hitsByKb) {
    const graph = graphsByKb.get(kbId);
    if (!graph) {
      expandedSections.push(...kbHits);
      continue;
    }
    const exp = okf.expandHitsWithEpistemicGraph(kbHits, graph, {
      seedK: 3,
      limit: Math.min(RETRIEVAL_LIMITS.searchResults, options.limit * 2),
      includeRaw: options.includeRaw,
      acceptPage: options.eligiblePages
        ? (page) => options.eligiblePages!.has(kbId + "/" + page)
        : undefined,
    });
    const kbName = options.kbNameById.get(kbId);
    for (const eh of exp.hits) {
      if (eh.hit) {
        expandedSections.push(
          u.clean({
            ...eh.hit,
            score: eh.score,
            bm25Score: eh.bm25Score,
            graphBoost: eh.graphBoost,
            graphExpanded: eh.graphExpanded,
            viaEdges: eh.viaEdges.length ? eh.viaEdges : undefined,
            epistemicAlerts: eh.epistemicAlerts.length
              ? eh.epistemicAlerts
              : undefined,
          }),
        );
      } else {
        const synth = synthesizeGraphNeighborHit(kbId, kbName, eh, terms);
        if (synth) expandedSections.push(synth);
      }
    }
  }
  const results = [...expandedSections, ...rawChunkHits]
    .sort(
      (a, b) =>
        b.score - a.score ||
        (okf.isDemotedOkfStatus(a.status) ? 1 : 0) -
          (okf.isDemotedOkfStatus(b.status) ? 1 : 0) ||
        a.page.localeCompare(b.page),
    )
    .slice(0, options.limit);
  return {
    results,
    epistemicAlerts: collectDeduplicatedAlerts(results),
  };
}

export async function searchInner(
  svc: KbService,
  auth: AuthActor,
  params: SearchParams,
): Promise<S.KbSearchResponse> {
  const { accessibleKbs, scopedKbIds } = await svc.validateRetrievalScope(
    auth,
    params,
  );
  const mode = u.normalizeSearchMode(params.mode);
  const expandHops: 0 | 1 = params.expandHops ?? (mode === "graph" ? 1 : 0);
  const includeRaw = Boolean(params.includeRaw);
  if (includeRaw && params.trust && params.trust !== "all")
    throw badRequest("includeRaw requires trust=all.");
  const eligiblePages = await documentScope(svc, accessibleKbs, params.trust);
  if (!scopedKbIds.length || eligiblePages?.size === 0)
    return { results: [], total: 0, expandHops, epistemicAlerts: [] };

  const kbNameById = new Map(accessibleKbs.map((kb) => [kb.id, kb.name]));
  const sorted = [...accessibleKbs].sort((a, b) => a.id.localeCompare(b.id));
  const digests = await svc.db.getKbSourcesDigests(sorted.map((kb) => kb.id));
  const vParts = await Promise.all(
    sorted.map(async (kb) => {
      const vt = await svc.getKbVersionTag(kb);
      return `${kb.id}:${vt}:${digests.get(kb.id) ?? "empty"}`;
    }),
  );
  const qHash = u
    .sha256Hex(
      JSON.stringify({
        q: params.query,
        p: params.paths ?? [],
        l: params.limit ?? null,
        m: mode,
        h: expandHops,
        r: includeRaw,
        allowed: eligiblePages ? [...eligiblePages] : undefined,
      }),
    )
    .slice(0, 24);
  const vHash = u.sha256Hex(vParts.join("|")).slice(0, 16);
  const cacheKey = `search:kbs:${[...scopedKbIds].sort().join(",")}:${vHash}:${qHash}`;
  const effLimit = Math.min(
    RETRIEVAL_LIMITS.searchResults,
    Math.max(1, params.limit ?? RETRIEVAL_LIMITS.defaultSearchResults),
  );

  const base = await svc.cache.getOrSet(cacheKey, async () => {
    const raw = await svc.indexer.search({
      kbIds: scopedKbIds,
      query: params.query,
      eligiblePages,
      paths: params.paths,
      limit: Math.min(RETRIEVAL_LIMITS.searchResults, effLimit * 2),
      mode,
      includeRaw,
      kbNameById,
    });
    const expanded = await enrichAndExpandSearchResults(
      svc,
      accessibleKbs,
      raw.results,
      {
        query: params.query,
        expandHops,
        includeRaw,
        eligiblePages,
        limit: effLimit,
        kbNameById,
      },
    );
    return {
      results: expanded.results.map((hit) =>
        okf.isRawPath(hit.page)
          ? {
              ...hit,
              untrusted: true,
              trustTier: "unverified" as const,
              content: okf.formatUntrustedSnippet(hit.page, hit.content),
            }
          : hit,
      ),
      total: expanded.results.length,
      expandHops,
      epistemicAlerts: expanded.epistemicAlerts,
    };
  });

  const faqs = eligiblePages ? [] : await svc._getEnabledFaqs(scopedKbIds);
  let finalRes: S.KbSearchResponse = base;
  if (faqs.length) {
    const matched = faqs
      .map((faq) => ({ faq, score: u.scoreFaqMatch(params.query, faq) }))
      .filter((e) => e.score >= 0.52)
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.faq.hitCount - a.faq.hitCount ||
          b.faq.updatedAt.localeCompare(a.faq.updatedAt),
      )
      .slice(0, Math.min(2, effLimit));
    if (matched.length) {
      const top = base.results.reduce((m, i) => Math.max(m, i.score), 0);
      const faqHits: S.KbSearchResult[] = matched.map(({ faq, score }) => {
        void svc.db.incrementKbFaqHit(faq.kbId, faq.id).catch(() => undefined);
        const page = `faq/${faq.id}`;
        return u.clean({
          kind: "section" as const,
          kbId: faq.kbId,
          kbName: kbNameById.get(faq.kbId),
          page,
          section: "faq",
          ref: [page, "faq"] as [string, string],
          title: faq.question,
          heading: "标准问答 FAQ",
          content: faq.answer,
          score: Math.max(top * 1.15, score * 10),
          sources: faq.sourcePage ? [faq.sourcePage] : undefined,
        });
      });
      const results = [...faqHits, ...base.results].slice(0, effLimit);
      finalRes = {
        ...base,
        results,
        total: results.length,
        epistemicAlerts: collectDeduplicatedAlerts(results),
      };
    }
  }
  if (!eligiblePages && finalRes.results.length) {
    const hits = new Map<string, Set<string>>();
    for (const hit of finalRes.results) {
      const set = hits.get(hit.kbId) ?? new Set<string>();
      set.add(hit.page);
      hits.set(hit.kbId, set);
    }
    const stale = new Map<string, Set<string>>();
    await Promise.all(
      accessibleKbs.map(async (kb) => {
        const matched = hits.get(kb.id);
        if (!matched) return;
        const pages = await svc.listPagesForKb(kb);
        if (!pages.some((p) => p.scenario !== undefined && matched.has(p.path)))
          return;
        stale.set(
          kb.id,
          okf.staleScenes(pages, await svc.scenariosForKb(kb, pages)),
        );
      }),
    );
    if (stale.size)
      finalRes = {
        ...finalRes,
        results: finalRes.results.map((h) =>
          stale.get(h.kbId)?.has(h.page)
            ? { ...h, isStale: true, trustTier: "unverified" }
            : h,
        ),
      };
  }
  svc.metrics?.recordSearch(mode, expandHops > 0);
  return finalRes;
}

export async function readSectionsInner(
  svc: KbService,
  auth: AuthActor,
  input: {
    kbId: string;
    page: string;
    sections: string[];
    includeProvenance?: boolean;
  },
): Promise<S.KbReadResponse> {
  const { kb } = await svc.requireKbPermission(auth, input.kbId, "kb:read");
  const rp = await loadReadablePage(svc, kb, input.page, false);
  const sections =
    rp.kind === "faq"
      ? [{ section: "faq", heading: "标准问答 FAQ", content: rp.fullText }]
      : input.sections.map((a) => {
          const s = matchSection(rp, a);
          return u.clean({
            section: s.anchor,
            heading: s.heading,
            content: s.content,
          });
        });
  let provenance: S.KbReadProvenance | undefined;
  if (input.includeProvenance) {
    const rawClaims =
      rp.kind === "page"
        ? ((await svc.db.getPageClaims(kb.id, rp.page))?.claims ?? [])
        : [];
    const claims = rawClaims.map(({ id, statement, evidence }) => ({
      id,
      statement,
      evidence,
    }));
    provenance = { sources: rp.sources, claims };
  }
  return u.clean({
    kbId: kb.id,
    page: rp.page,
    title: rp.title || undefined,
    sections,
    provenance,
  });
}

export async function readBatchInner(
  svc: KbService,
  auth: AuthActor,
  input: S.BatchReadRequest,
): Promise<S.BatchReadResponse> {
  const maxTokens = input.maxTokens ?? 6000;
  const kbById = new Map<string, S.KnowledgeBase>();
  for (const kbId of new Set(input.items.map((i) => i.kbId))) {
    kbById.set(kbId, (await svc.requireKbPermission(auth, kbId, "kb:read")).kb);
  }
  const cands: Array<Omit<S.BatchReadItemResult, "tokens" | "truncated">> = [];
  const seen = new Set<string>();
  const rpCache = new Map<string, ReadablePage>();
  const push = (
    wk: string,
    sk: string,
    cand: Omit<S.BatchReadItemResult, "tokens" | "truncated">,
  ) => {
    if (!seen.has(wk) && !seen.has(sk)) {
      seen.add(sk);
      cands.push(cand);
    }
  };
  for (const item of input.items) {
    const kb = kbById.get(item.kbId)!;
    const ck = `${kb.id}\0${item.page}`;
    const rp =
      rpCache.get(ck) ?? (await loadReadablePage(svc, kb, item.page, true));
    rpCache.set(ck, rp);
    const prov = item.includeProvenance
      ? { sources: rp.sourceResources, claims: rp.inspectedClaims ?? [] }
      : {};
    const base = {
      kbId: kb.id,
      kbName: kb.name,
      page: rp.page,
      title: rp.title,
      trustStatus: rp.trustStatus,
      ...prov,
    };
    const wk = `${kb.id}\0${rp.page}\0*`;
    if (rp.kind === "faq") {
      push(wk, `${kb.id}\0${rp.page}\0faq`, {
        ...base,
        section: "faq",
        heading: "标准问答 FAQ",
        content: rp.fullText,
      });
    } else if (item.sections?.length) {
      for (const a of item.sections) {
        const s = matchSection(rp, a);
        const sk = `${kb.id}\0${rp.page}\0${s.anchor.toLowerCase()}`;
        push(
          wk,
          sk,
          u.clean({
            ...base,
            section: s.anchor,
            heading: s.heading,
            content: s.content,
          }),
        );
      }
    } else {
      push(wk, wk, { ...base, content: rp.fullText });
    }
  }
  const items: S.BatchReadItemResult[] = [];
  let totalTokens = 0;
  let truncated = false;
  let omittedCount = 0;
  for (const cand of cands) {
    const rem = maxTokens - totalTokens;
    const full = u.estimateTokens(cand.content);
    if (rem > 0 && full <= rem) {
      items.push({ ...cand, tokens: full, truncated: false });
      totalTokens += full;
      continue;
    }
    truncated = true;
    const tr =
      rem > 0 && (!items.length || rem >= 40)
        ? u.trimTextToTokenBudget(cand.content, rem)
        : null;
    if (!tr?.content) {
      omittedCount += 1;
      continue;
    }
    items.push({
      ...cand,
      content: tr.content,
      tokens: tr.tokens,
      truncated: true,
    });
    totalTokens += tr.tokens;
  }
  return { items, totalTokens, maxTokens, truncated, omittedCount };
}

type PackCand = {
  kb: S.KnowledgeBase;
  page: string;
  title: string;
  description?: string;
  reason: "file_match" | "search_match" | "scenario";
  score: number;
  preferredSections: string[];
  chunkContent?: string;
  chunkHeading?: string;
  chunkRef?: string;
};

type PackDetail = {
  cand: PackCand;
  sections: Array<{ anchor: string; heading?: string; content: string }>;
  trustStatus: S.CitationTrustStatus;
  verifiedAt?: string;
  generatedAt?: string;
  sources: string[];
  relation?: string;
  epistemicAlert?: "supersedes" | "contradicts";
};

async function collectPackCandidates(
  svc: KbService,
  accessibleKbs: readonly S.KnowledgeBase[],
  scopedKbIds: readonly string[],
  extractedPaths: readonly string[],
  effectiveQuery: string,
  eligiblePages?: ReadonlySet<string>,
  repository?: string,
) {
  const kbById = new Map(accessibleKbs.map((kb) => [kb.id, kb]));
  const kbNameById = new Map(accessibleKbs.map((kb) => [kb.id, kb.name]));
  const map = new Map<string, PackCand>();
  const matchPaths = (resources: Iterable<string>) => {
    const hits = new Set<string>();
    for (const r of resources) {
      if (!okf.matchesRepository(r, repository)) continue;
      const rp = d.extractPathFromResource(r);
      for (const t of extractedPaths) if (d.pathsMatch(rp, t)) hits.add(t);
    }
    return hits;
  };
  if (extractedPaths.length) {
    await Promise.all(
      accessibleKbs.map(async (kb) => {
        const [pages, claimsMap, sources] = await Promise.all([
          svc.listPagesForKb(kb),
          svc.db.listKbPageClaims(kb.id),
          svc.db.listDataSources(kb.id).then(okf.snapshotSources),
        ]);
        const byPath = new Map(pages.map((p) => [p.path, p]));
        for (const p of new Set([...byPath.keys(), ...claimsMap.keys()])) {
          if (eligiblePages && !eligiblePages.has(kb.id + "/" + p)) continue;
          const pg = byPath.get(p);
          const sHits = pg
            ? matchPaths([
                ...pg.sources.map((s) =>
                  okf.canonicalEvidence(s.resource, sources),
                ),
                pg.path,
              ])
            : new Set<string>();
          const cRes = (claimsMap.get(p)?.claims ?? []).flatMap((c) =>
            c.evidence.map((e) => e.resource),
          );
          const cHits = matchPaths(
            cRes.map((r) => okf.canonicalEvidence(r, sources)),
          );
          const cnt = new Set([...cHits, ...sHits]).size;
          if (!cnt) continue;
          const title = pg?.title ?? path.posix.basename(p, ".md");
          const score = 100 + cnt * 10 + (cHits.size ? 5 : 0);
          map.set(
            `${kb.id}\0${p}`,
            u.clean({
              kb,
              page: p,
              title,
              description: pg?.description,
              reason: "file_match" as const,
              score,
              preferredSections: [],
            }),
          );
        }
      }),
    );
  }
  let searchAlerts: S.SearchEpistemicAlert[] = [];
  if (effectiveQuery) {
    const hints = extractedPaths.length
      ? extractedPaths.slice(0, RETRIEVAL_LIMITS.sourcePathHints)
      : undefined;
    const res = await svc.indexer.search({
      kbIds: [...scopedKbIds],
      query: effectiveQuery,
      eligiblePages,
      paths: hints,
      limit: RETRIEVAL_LIMITS.searchResults,
      mode: "graph",
      kbNameById,
    });
    const expanded = await enrichAndExpandSearchResults(
      svc,
      accessibleKbs,
      res.results,
      {
        query: effectiveQuery,
        eligiblePages,
        expandHops: 1,
        includeRaw: false,
        limit: RETRIEVAL_LIMITS.searchResults,
        kbNameById,
      },
    );
    searchAlerts = expanded.epistemicAlerts;
    for (const h of expanded.results) {
      const kb = kbById.get(h.kbId);
      if (!kb) continue;
      const key = `${kb.id}\0${h.page}`;
      const cur = map.get(key);
      if (cur) {
        cur.score = Number((cur.score + h.score).toFixed(6));
        if (!cur.preferredSections.includes(h.section))
          cur.preferredSections.push(h.section);
      } else {
        const isChunk = h.kind !== "section";
        const fencedChunk =
          isChunk && !h.content.startsWith("<untrusted-snippet")
            ? okf.formatUntrustedSnippet(h.sources?.[0] ?? h.page, h.content)
            : h.content;
        map.set(
          key,
          u.clean({
            kb,
            page: h.page,
            title: h.title,
            description: h.description,
            reason: "search_match" as const,
            score: h.score,
            preferredSections: [h.section],
            chunkContent: isChunk ? fencedChunk : undefined,
            chunkHeading: isChunk ? h.heading : undefined,
            chunkRef: isChunk ? h.sources?.[0] : undefined,
          }),
        );
      }
    }
  }
  if (
    !map.size &&
    !eligiblePages &&
    !effectiveQuery &&
    !extractedPaths.length
  ) {
    for (const kb of accessibleKbs.slice(0, 5)) {
      for (const p of (await svc.listPagesForKb(kb)).slice(0, 6)) {
        map.set(
          `${kb.id}\0${p.path}`,
          u.clean({
            kb,
            page: p.path,
            title: p.title,
            description: p.description,
            reason: "search_match" as const,
            score: 0.1,
            preferredSections: [],
          }),
        );
      }
    }
  }
  return {
    candidates: Array.from(map.values())
      .sort((a, b) =>
        a.reason !== b.reason
          ? a.reason === "file_match"
            ? -1
            : 1
          : b.score - a.score ||
            a.kb.id.localeCompare(b.kb.id) ||
            a.page.localeCompare(b.page),
      )
      .slice(0, 12),
    epistemicAlerts: searchAlerts,
  };
}

async function applyGraphToPack(
  svc: KbService,
  kbById: ReadonlyMap<string, S.KnowledgeBase>,
  details: PackDetail[],
  warnings: string[],
  includeNeighbors: boolean,
  eligiblePages?: ReadonlySet<string>,
): Promise<S.ContextPackNeighborPage[]> {
  const matchedByKb = new Map<string, Set<string>>();
  for (const det of details) {
    if (det.cand.chunkContent !== undefined) continue;
    const set =
      matchedByKb.get(det.cand.kb.id) ??
      matchedByKb.set(det.cand.kb.id, new Set()).get(det.cand.kb.id)!;
    set.add(det.cand.page.replace(/\.md$/iu, ""));
  }
  type Edge = {
    otherId: string;
    rel: okf.EpistemicRelation;
    w: number;
    dir: "out" | "in";
  };
  const gByKb = new Map<
    string,
    { nodes: Map<string, okf.WikiNode>; edges: Map<string, Edge[]> }
  >();
  await Promise.all(
    Array.from(matchedByKb.keys()).map(async (kbId) => {
      const kb = kbById.get(kbId);
      if (!kb) return;
      const g = await svc.getGraphForKb(kb);
      const edges = new Map<string, Edge[]>();
      const push = (id: string, e: Edge) =>
        (edges.get(id) ?? edges.set(id, []).get(id)!).push(e);
      for (const e of g.edges) {
        const rel: okf.EpistemicRelation = e.relation ?? "links_to";
        const w = okf.EPISTEMIC_EDGE_WEIGHTS[rel];
        push(e.source, { otherId: e.target, rel, w, dir: "out" });
        push(e.target, { otherId: e.source, rel, w, dir: "in" });
      }
      gByKb.set(kbId, { nodes: new Map(g.nodes.map((n) => [n.id, n])), edges });
    }),
  );
  for (const det of details) {
    if (det.cand.chunkContent !== undefined) continue;
    const idx = gByKb.get(det.cand.kb.id);
    if (!idx) continue;
    const nid = det.cand.page.replace(/\.md$/iu, "");
    const node = idx.nodes.get(nid);
    const edges = idx.edges.get(nid) ?? [];
    const con = Array.from(
      new Set(
        edges
          .filter((e) => e.rel === "contradicts")
          .map((e) => `${e.otherId}.md`),
      ),
    ).sort();
    const hasSup = Boolean(node?.supersededBy);
    det.epistemicAlert =
      edges.some((e) => e.rel === "supersedes") || hasSup
        ? "supersedes"
        : con.length
          ? "contradicts"
          : undefined;
    det.relation =
      det.epistemicAlert ??
      edges
        .filter((e) => e.w > okf.EPISTEMIC_EDGE_WEIGHTS.links_to)
        .sort((a, b) => b.w - a.w)[0]?.rel;
    if (node && (okf.isDemotedOkfStatus(node.status) || hasSup)) {
      const rawRep =
        node.supersededBy ??
        edges.find((e) => e.rel === "supersedes" && e.dir === "in")?.otherId;
      const rep = rawRep
        ? idx.nodes.has(rawRep)
          ? `${rawRep}.md`
          : rawRep
        : undefined;
      const lbl = node.status ?? "superseded";
      const pref = `[${lbl}] ${det.cand.kb.name}/${det.cand.page}:`;
      warnings.push(
        rep
          ? `${pref} page is ${lbl} — superseded by \`${rep}\`.`
          : `${pref} page status is "${lbl}" and may be outdated.`,
      );
    }
    if (con.length) {
      warnings.push(
        `[contradicts] ${det.cand.kb.name}/${det.cand.page}: contradicts ${con.map((p) => `\`${p}\``).join(", ")} — verify which page is authoritative.`,
      );
    }
  }
  if (!includeNeighbors) return [];
  const scores = new Map<
    string,
    {
      kbId: string;
      page: string;
      title: string;
      description?: string;
      maxW: number;
      bestRel: okf.EpistemicRelation;
      srcs: Set<string>;
      sup: boolean;
      con: boolean;
    }
  >();
  for (const [kbId, matchedIds] of matchedByKb) {
    const idx = gByKb.get(kbId);
    if (!idx) continue;
    for (const nid of matchedIds) {
      for (const e of idx.edges.get(nid) ?? []) {
        if (
          matchedIds.has(e.otherId) ||
          (eligiblePages &&
            !eligiblePages.has(kbId + "/" + e.otherId + ".md")) ||
          !okf.isWikiConceptPath(e.otherId + ".md")
        )
          continue;
        const adj = idx.nodes.get(e.otherId);
        if (!adj) continue;
        const key = `${kbId}\0${e.otherId}`;
        const sup = e.rel === "supersedes" || Boolean(adj.supersededBy);
        const con = e.rel === "contradicts";
        const cur = scores.get(key);
        if (cur) {
          cur.srcs.add(nid);
          if (e.w > cur.maxW) {
            cur.maxW = e.w;
            cur.bestRel = e.rel;
          }
          cur.sup ||= sup;
          cur.con ||= con;
        } else {
          scores.set(key, {
            kbId,
            page: `${adj.id}.md`,
            title: adj.title,
            description: adj.description,
            maxW: e.w,
            bestRel: e.rel,
            srcs: new Set([nid]),
            sup,
            con,
          });
        }
      }
    }
  }
  return Array.from(scores.values())
    .sort(
      (a, b) =>
        b.maxW - a.maxW ||
        b.srcs.size - a.srcs.size ||
        a.kbId.localeCompare(b.kbId) ||
        a.page.localeCompare(b.page),
    )
    .slice(0, 12)
    .map((e) => {
      const epistemicAlert = e.sup
        ? ("supersedes" as const)
        : e.con
          ? ("contradicts" as const)
          : undefined;
      return u.clean({
        kbId: e.kbId,
        page: e.page,
        title: e.title,
        description: e.description,
        relation: e.bestRel,
        epistemicAlert,
      });
    });
}

const SCENARIO_VERIFICATION_PROTOCOL: S.VerificationProtocol = {
  maxEvidenceReads: 12,
  stopConditions: [
    "Stop once all claims for the active chain and target environment are confirmed against live sources in the task ledger.",
    "Stop when visited evidence reads reach maxEvidenceReads (12) or ledger returns stopRecommended=true.",
    "Stop immediately on an unresolved contradiction between KB claims and live code/config, or when required scope is uncovered.",
  ],
  dedupRule:
    "Record every visited scenario and evidence resource via kb_ledger_record(op='mark_visited'); never re-read a target when deduplicated=true.",
  contradictionRule:
    "When live code/config conflicts with a confirmed fact or KB claim, record via kb_ledger_record(op='record_contradiction'), halt assumptions, and escalate.",
  gapReportTool: "kb_ledger_record",
};

function findScenarioChain(
  chains: readonly S.ScenarioReportChain[] | undefined,
  requested?: string,
) {
  const needle = requested?.trim();
  if (!needle || !chains?.length) return undefined;
  const lower = needle.toLowerCase();
  return chains.find(
    (c) =>
      c.id === needle ||
      c.entry === needle ||
      c.id.toLowerCase() === lower ||
      c.entry.toLowerCase() === lower ||
      c.name.toLowerCase() === lower,
  );
}

function controlAppliesToEnvironment(
  environments: readonly string[],
  targetEnv?: string,
) {
  const target = targetEnv?.trim().toLowerCase();
  if (!target) return undefined;
  if (!environments.length) return true;
  return environments.some((env) => {
    const val = env.trim().toLowerCase();
    return val === "*" || val === "all" || val === target;
  });
}

export async function packContextInner(
  svc: KbService,
  auth: AuthActor,
  input: S.ContextPackRequest,
): Promise<S.ContextPackResponse> {
  const maxTokens = input.maxTokens ?? 6000;
  const includeNeighbors = input.includeGraphNeighbors ?? true;
  const includeProv = input.includeProvenance ?? true;
  const { accessibleKbs, scopedKbIds } = await svc.validateRetrievalScope(
    auth,
    input,
  );
  if (!scopedKbIds.length) {
    return {
      packedMarkdown: "",
      budget: { maxTokens, usedTokens: 0, truncated: false },
      matchedPages: [],
      neighborPages: [],
      citations: [],
      warnings: ["No accessible knowledge bases matched the requested scope."],
    };
  }
  const kbById = new Map(accessibleKbs.map((kb) => [kb.id, kb]));
  const extractedPaths = d.extractNormalizedContextPaths(
    input.activeFiles,
    input.gitDiff,
  );
  const trimmedQuery = input.query?.trim() ?? "";
  const effectiveQuery =
    trimmedQuery || d.deriveContextQuery(extractedPaths, input.gitDiff);
  const eligiblePages = await documentScope(svc, accessibleKbs, input.trust);

  if (input.scenario && (accessibleKbs.length !== 1 || input.scenariosOnly))
    throw badRequest(
      "Select one knowledge base and omit scenariosOnly when opening a scenario.",
    );
  const [scope, initial] = await Promise.all([
    Promise.all(accessibleKbs.map((kb) => svc.scenariosForKb(kb))),
    input.scenario || (input.scenariosOnly && !extractedPaths.length)
      ? { candidates: [], epistemicAlerts: [] }
      : collectPackCandidates(
          svc,
          accessibleKbs,
          scopedKbIds,
          extractedPaths,
          input.scenariosOnly ? "" : effectiveQuery,
          eligiblePages,
          input.repository,
        ),
  ]);
  const reports = scope.flat();
  const touched = new Set(
    initial.candidates
      .filter((p) => p.reason === "file_match")
      .map((p) => p.kb.id + "/" + p.page),
  );
  const routes = okf.routeScenarios(
    reports,
    input,
    touched,
    extractedPaths.length > 0,
  );
  const chosen = input.scenario ? routes[0] : undefined;
  if (input.scenariosOnly || (input.scenario && !chosen))
    return okf.scenarioIndex(routes, maxTokens, u.estimateTokens);
  const suggestions = okf.scenarioIndex(routes, maxTokens, u.estimateTokens);
  const searchAlerts = initial.epistemicAlerts;
  const ranked: PackCand[] = initial.candidates;
  const expandedKbById = new Map(kbById);
  const crossKbCache = new Map<string, S.KnowledgeBase | null>();
  const crossEligibleCache = new Map<string, ReadonlySet<string> | undefined>();
  const guidance = chosen
    ? okf.scenarioGuide(chosen, {
        chain: input.chain,
        environment: input.environment,
      })
    : undefined;
  const warnings: string[] = [...(guidance?.warnings ?? [])];
  let activeChain: S.ContextPackActiveChain | undefined;
  let excludedChains: S.ContextPackExcludedChain[] | undefined;
  let activeControls: S.ContextPackActiveControl[] | undefined;
  const sharedEntries = new Map<
    string,
    {
      kbId: string;
      page: string;
      title: string;
      kind: S.ScenarioSharedRefKind;
      role: string;
    }
  >();
  const acceptedSharedKeys = new Set<string>();

  if (chosen) {
    const baseKb = kbById.get(chosen.kbId)!;
    crossKbCache.set(baseKb.id, baseKb);
    crossEligibleCache.set(baseKb.id, eligiblePages);
    const matchedChain = findScenarioChain(chosen.chains, input.chain);
    if (matchedChain) {
      activeChain = u.clean({
        id: matchedChain.id,
        name: matchedChain.name,
        entry: matchedChain.entry,
        kind: matchedChain.kind,
        condition: matchedChain.condition,
      });
      excludedChains = (chosen.chains ?? [])
        .filter((c) => c.id !== matchedChain.id)
        .map((ex) => {
          const branch = matchedChain.branches?.find(
            (b) => b.targetChainId === ex.id,
          );
          const reason =
            branch?.rationale ??
            branch?.condition ??
            ex.condition ??
            `Not selected while active chain is ${matchedChain.id}`;
          return {
            id: ex.id,
            name: ex.name,
            entry: ex.entry,
            kind: ex.kind,
            reason,
          };
        });
    }
    if (chosen.controls?.length) {
      activeControls = chosen.controls.map((ctrl) =>
        u.clean({
          ...ctrl,
          appliesToEnvironment: controlAppliesToEnvironment(
            ctrl.environments,
            input.environment,
          ),
        }),
      );
    }

    const shouldExpandShared =
      input.includeShared !== false || input.expandDependencies === true;
    const visited = new Set<string>();
    const stepQueuedKeys = new Set<string>();

    const queueBasePage = (page: string, score = 1, isStep = false) => {
      const key = `${baseKb.id}\0${page}`;
      if (visited.has(key)) return;
      if (eligiblePages && !eligiblePages.has(`${baseKb.id}/${page}`)) return;
      visited.add(key);
      if (isStep) stepQueuedKeys.add(key);
      ranked.push({
        kb: baseKb,
        page,
        title: page,
        reason: "scenario",
        score,
        preferredSections: [],
      });
    };

    const resolveWorkspaceKb = async (targetKbId: string) => {
      if (crossKbCache.has(targetKbId)) return crossKbCache.get(targetKbId)!;
      const perm = await svc
        .requireKbPermission(auth, targetKbId, "kb:read")
        .catch(() => null);
      const resolved =
        perm && perm.kb.workspaceId === baseKb.workspaceId ? perm.kb : null;
      crossKbCache.set(targetKbId, resolved);
      if (resolved) expandedKbById.set(resolved.id, resolved);
      return resolved;
    };

    const isEligibleInKb = async (targetKb: S.KnowledgeBase, page: string) => {
      if (!input.trust || input.trust === "all") return true;
      if (!crossEligibleCache.has(targetKb.id)) {
        crossEligibleCache.set(
          targetKb.id,
          await documentScope(svc, [targetKb], input.trust),
        );
      }
      const allowed = crossEligibleCache.get(targetKb.id);
      return !allowed || allowed.has(`${targetKb.id}/${page}`);
    };

    const tryQueueRefPage = async (
      targetKbId: string,
      page: string,
      meta: {
        kind: S.ScenarioSharedRefKind;
        role: string;
        title?: string;
        shouldInclude: boolean;
      },
    ) => {
      const key = `${targetKbId}\0${page}`;
      const prev = sharedEntries.get(key);
      sharedEntries.set(key, {
        kbId: targetKbId,
        page,
        title: prev?.title ?? meta.title ?? page,
        kind: meta.kind,
        role: meta.role,
      });
      if (!meta.shouldInclude) return;
      if (visited.has(key)) {
        if (stepQueuedKeys.has(key)) acceptedSharedKeys.add(key);
        return;
      }
      const targetKb = await resolveWorkspaceKb(targetKbId);
      if (!targetKb) {
        warnings.push(
          `[shared:forbidden] Cannot access workspace dependency ${targetKbId}:${page}.`,
        );
        return;
      }
      if (!(await svc.storageManager.getKbStorage(targetKb.id).exists(page)))
        return;
      if (!(await isEligibleInKb(targetKb, page))) return;
      const rec = await svc._getPageRecord(targetKb, page).catch(() => null);
      if (!rec || okf.isBusinessDomain(rec.page)) return;
      const cur = sharedEntries.get(key);
      if (cur) cur.title = rec.page.title;
      visited.add(key);
      stepQueuedKeys.add(key);
      acceptedSharedKeys.add(key);
      ranked.push(
        u.clean({
          kb: targetKb,
          page,
          title: rec.page.title,
          description: rec.page.description,
          reason: "scenario" as const,
          score: 0.95,
          preferredSections: [],
        }),
      );
    };

    queueBasePage(chosen.path);
    visited.add(`${baseKb.id}\0${chosen.path}`);
    if (chosen.currentDomainVersion && chosen.domainState !== "missing") {
      queueBasePage(chosen.domainPath);
    }

    const activeSteps: S.ScenarioStep[] = matchedChain
      ? matchedChain.steps.length
        ? matchedChain.steps
        : (() => {
            const tagged = chosen.steps.filter(
              (s) => s.chainId === matchedChain.id,
            );
            return tagged.length
              ? tagged
              : chosen.steps.filter((s) => !s.chainId);
          })()
      : [
          ...chosen.steps,
          ...(chosen.chains ?? []).flatMap((chain) => chain.steps),
        ];

    for (const step of activeSteps) {
      if (step.state === "nested" || step.state === "cycle") continue;
      const targetKbId = step.refKbId ?? chosen.kbId;
      const isRefStep =
        step.refKind === "scenario" ||
        step.refKind === "shared_capability" ||
        targetKbId !== chosen.kbId;
      if (isRefStep) {
        await tryQueueRefPage(targetKbId, step.page, {
          kind: step.refKind === "scenario" ? "scenario" : "shared_capability",
          role: step.action,
          title: step.title,
          shouldInclude: shouldExpandShared,
        });
      } else if (step.currentVersion) {
        queueBasePage(step.page, 1, true);
      }
    }

    for (const dep of chosen.sharedDependencies ?? []) {
      const targetKbId = dep.kbId ?? chosen.kbId;
      const excludedByChain = Boolean(
        matchedChain && dep.chainId && dep.chainId !== matchedChain.id,
      );
      await tryQueueRefPage(targetKbId, dep.page, {
        kind: dep.kind,
        role: dep.role,
        title: dep.title,
        shouldInclude: shouldExpandShared && !excludedByChain,
      });
    }
  }
  const details: PackDetail[] = [];
  for (const cand of ranked) {
    if (cand.chunkContent !== undefined) {
      const sec = u.clean({
        anchor: cand.preferredSections[0] ?? "chunk-0",
        heading: cand.chunkHeading,
        content: cand.chunkContent,
      });
      details.push({
        cand,
        sections: [sec],
        trustStatus: "generated",
        sources: cand.chunkRef ? [cand.chunkRef] : [],
      });
      continue;
    }
    if (!(await svc.storageManager.getKbStorage(cand.kb.id).exists(cand.page)))
      continue;
    const { page, parsedSections } = await svc._getPageRecord(
      cand.kb,
      cand.page,
    );
    const { issues } = await svc._getPageClaims(
      cand.kb.id,
      cand.page,
      page.versionHash,
    );
    const trust = u.computePageTrustMetadata(page, issues);
    const scenario =
      page.scenario &&
      reports.find((r) => r.path === cand.page && r.kbId === cand.kb.id);
    if (scenario && scenario.state !== "ready") {
      trust.trustStatus = "unresolved";
      if (!chosen) warnings.push(...okf.scenarioGuide(scenario).warnings);
    }
    if (publicationState(page) === "draft")
      warnings.push(
        `[draft] ${cand.kb.name}/${cand.page}: this page is a draft.`,
      );
    if (publicationState(page) === "expired")
      warnings.push(
        `[stale] ${cand.kb.name}/${cand.page}: stale_after has passed or is invalid.`,
      );
    if (trust.driftIssueCount)
      warnings.push(
        `[stale] ${cand.kb.name}/${cand.page}: ${trust.driftIssueCount} stale claim(s) detected against source evidence.`,
      );
    if (trust.unresolvedIssueCount)
      warnings.push(
        `[unresolved] ${cand.kb.name}/${cand.page}: ${trust.unresolvedIssueCount} claim(s) reference unresolved evidence.`,
      );
    const byAnchor = new Map(
      parsedSections.map((s) => [s.anchor.toLowerCase(), s]),
    );
    const selected: Array<{
      anchor: string;
      heading?: string;
      content: string;
    }> = [];
    const picked = new Set<string>();
    const addSec = (s: okf.ParsedHeadingSection) => {
      if (!picked.has(s.anchor)) {
        picked.add(s.anchor);
        selected.push(
          u.clean({
            anchor: s.anchor,
            heading: s.heading || undefined,
            content: s.raw,
          }),
        );
      }
    };
    for (const a of cand.preferredSections) {
      const f = byAnchor.get(a.toLowerCase());
      if (f) addSec(f);
    }
    const h2 = parsedSections.filter(
      (s) =>
        s.depth === 0 ||
        (s.depth === 2 &&
          !/^(related (pages|reading|links)|see also|navigation)$/iu.test(
            s.heading.trim(),
          )),
    );
    const maxSec =
      cand.reason === "scenario"
        ? Infinity
        : cand.reason === "file_match"
          ? 4
          : 2;
    const ordered =
      cand.reason === "scenario"
        ? okf.topLevelSections(parsedSections)
        : h2.length
          ? h2
          : parsedSections;
    for (const sec of ordered) {
      if (selected.length >= maxSec) break;
      addSec(sec);
    }
    if (!selected.length)
      selected.push({
        anchor: "section",
        heading: page.title,
        content: okf.stripFrontmatter(page.markdown) || page.markdown,
      });
    details.push(
      u.clean({
        cand: u.clean({
          ...cand,
          title: page.title,
          description: page.description,
        }),
        sections: selected,
        trustStatus: trust.trustStatus,
        verifiedAt: trust.verifiedAt,
        generatedAt: trust.generatedAt,
        sources: page.sources.map((s) => s.resource),
      }),
    );
  }

  const mergedEligiblePages = eligiblePages
    ? new Set([
        ...eligiblePages,
        ...[...crossEligibleCache.values()].flatMap((set) =>
          set ? [...set] : [],
        ),
      ])
    : undefined;
  const neighborCands = details.length
    ? await applyGraphToPack(
        svc,
        expandedKbById,
        details,
        warnings,
        includeNeighbors,
        mergedEligiblePages,
      )
    : [];
  if (!details.length)
    warnings.push(
      eligiblePages
        ? `No matching knowledge met the selected trust filter (${input.trust}).`
        : "No knowledge matched this query or the provided files.",
    );
  for (const alert of searchAlerts) {
    const label = `[${alert.type}] \`${alert.source}\` <-> \`${alert.related}\`${alert.relatedStatus ? ` (${alert.relatedStatus})` : ""}`;
    if (
      !warnings.some(
        (w) =>
          w.includes(`[${alert.type}]`) &&
          w.includes(alert.source) &&
          w.includes(alert.related),
      )
    ) {
      warnings.push(label);
    }
  }
  const warnBlock = warnings.length
    ? `## Provenance & Drift Warnings\n\n${warnings.map((w) => `- ${w}`).join("\n")}`
    : "";
  const resWarn = warnBlock
    ? Math.min(u.estimateTokens(warnBlock) + 2, Math.floor(maxTokens * 0.2))
    : 0;
  const nHead = "## Related Pages (1-hop Neighbors)\n";
  const fmtN = (n: S.ContextPackNeighborPage, withRel: boolean) => {
    const tag =
      withRel && n.relation && n.relation !== "links_to"
        ? ` [${n.relation}]`
        : "";
    return `- **${n.title}** (\`${n.page}\`)${tag}${n.description ? ` — ${n.description}` : ""}`;
  };
  const nPreview =
    includeNeighbors && neighborCands.length
      ? `${nHead}\n${neighborCands
          .slice(0, 6)
          .map((n) => fmtN(n, false))
          .join("\n")}`
      : "";
  const resNeigh = nPreview
    ? Math.min(u.estimateTokens(nPreview) + 2, Math.floor(maxTokens * 0.12))
    : 0;

  const l0 = [
    "# OKF Context Pack",
    "",
    `- Scope: ${accessibleKbs.map((kb) => `${kb.name} (\`${kb.id}\`)`).join(", ")}`,
  ];
  const targetEnv = input.environment?.trim();
  if (targetEnv) {
    l0.push(`- Environment: ${targetEnv}`);
    const matchingControls = (activeControls ?? []).filter(
      (c) => c.appliesToEnvironment,
    );
    if (matchingControls.length) {
      l0.push(
        `- Active Runtime Controls (${targetEnv}): ${matchingControls.map((c) => `\`${c.key}\` (${c.kind}: ${c.condition})`).join("; ")}`,
      );
    }
  }
  if (guidance) l0.push("", guidance.guide);
  else if (suggestions.scenarios?.length)
    l0.push("", "## Business scenarios", suggestions.packedMarkdown);
  if (trimmedQuery) l0.push(`- Query: ${trimmedQuery}`);
  if (extractedPaths.length) {
    const shown = extractedPaths
      .slice(0, 10)
      .map((p) => `\`${p}\``)
      .join(", ");
    l0.push(
      `- Active Files: ${shown}${extractedPaths.length > 10 ? ` (+${extractedPaths.length - 10} more)` : ""}`,
    );
  }
  if (details.length) {
    l0.push("", "## Index", "");
    for (const det of details) {
      const { title, page, kb, reason, description } = det.cand;
      const tr = includeProv ? `, trust: \`${det.trustStatus}\`` : "";
      l0.push(
        `- **${title}** (\`${page}\`, ${kb.name}, ${reason}${tr})${description ? ` — ${description}` : ""}`,
      );
    }
  }

  const parts: string[] = [];
  let usedTokens = 0;
  let truncated = false;
  const l2Budget = Math.max(1, maxTokens - resWarn);
  const contentBudget = Math.max(1, l2Budget - resNeigh);
  const hasRichScenarioMeta = Boolean(
    chosen &&
    (chosen.chains?.length ||
      chosen.controls?.length ||
      chosen.sharedDependencies?.length),
  );
  const l0Ratio = hasRichScenarioMeta ? 0.35 : 0.25;
  const l0Trim = u.trimTextToTokenBudget(
    l0.join("\n"),
    Math.min(contentBudget, Math.max(80, Math.floor(maxTokens * l0Ratio))),
  );
  truncated ||= l0Trim.truncated;
  if (l0Trim.content) {
    parts.push(l0Trim.content);
    usedTokens += l0Trim.tokens;
  }

  const matchedPages: S.ContextPackMatchedPage[] = [];
  const citations: S.KbCitation[] = [];
  const l1Blocks: string[] = [];
  const addCit = (
    det: PackDetail,
    sec: { anchor: string; heading?: string },
    content: string,
  ) => {
    const { kb, page, title } = det.cand;
    const prov = includeProv
      ? {
          trustStatus: det.trustStatus,
          verifiedAt: det.verifiedAt,
          generatedAt: det.generatedAt,
          sources: det.sources.length ? det.sources : undefined,
        }
      : {};
    citations.push(
      u.clean({
        index: citations.length + 1,
        kbId: kb.id,
        kbName: kb.name,
        kbMode: kb.mode,
        page,
        section: sec.anchor,
        heading: sec.heading,
        ref: `${page}#${sec.anchor}`,
        title,
        excerpt: content.slice(0, 240),
        ...prov,
      }),
    );
  };

  for (const det of details) {
    const { kb, page, title, reason, score } = det.cand;
    const rem = contentBudget - usedTokens;
    const incSec: string[] = [];
    const provMeta = includeProv
      ? [
          `KB: ${kb.name}`,
          `Match: ${reason}`,
          `Trust: \`${det.trustStatus}\``,
          ...(det.verifiedAt ? [`Verified: ${det.verifiedAt}`] : []),
          ...(det.sources.length
            ? [
                `Sources: ${det.sources
                  .slice(0, 4)
                  .map((s) => `\`${s}\``)
                  .join(", ")}`,
              ]
            : []),
        ].join(" | ")
      : "";
    const header = provMeta
      ? `### ${title} (\`${page}\`)\n> ${provMeta}`
      : `### ${title} (\`${page}\`)`;
    const hTok = u.estimateTokens(header) + 2;
    if (rem > 30 && hTok < rem) {
      const chunks = [header];
      let pUsed = hTok;
      for (const sec of det.sections) {
        const sRem = contentBudget - usedTokens - pUsed - 2;
        const sTok = u.estimateTokens(sec.content);
        if (sRem > 0 && sTok <= sRem) {
          chunks.push(sec.content);
          pUsed += sTok + 2;
          incSec.push(sec.anchor);
          addCit(det, sec, sec.content);
        } else {
          if (sRem >= 50) {
            const tr = u.trimTextToTokenBudget(sec.content, sRem);
            if (tr.content) {
              chunks.push(tr.content);
              pUsed += tr.tokens + 2;
              incSec.push(sec.anchor);
              addCit(det, sec, tr.content);
            }
          }
          truncated = true;
          break;
        }
      }
      if (incSec.length) {
        l1Blocks.push(chunks.join("\n\n"));
        usedTokens += pUsed;
      }
    } else truncated = true;

    matchedPages.push(
      u.clean({
        kbId: kb.id,
        kbName: kb.name,
        page,
        title,
        reason,
        score: Number(score.toFixed(6)),
        sections: incSec,
        trustStatus: includeProv ? det.trustStatus : undefined,
        relation: det.relation,
        epistemicAlert: det.epistemicAlert,
      }),
    );
  }

  if (l1Blocks.length) parts.push(`## Sections\n\n${l1Blocks.join("\n\n")}`);
  const neighborPages: S.ContextPackNeighborPage[] = [];
  if (includeNeighbors && neighborCands.length) {
    const nLines: string[] = [];
    const curTok = u.estimateTokens(parts.join("\n\n"));
    let nUsed = u.estimateTokens(nHead) + 2;
    for (const n of neighborCands) {
      const line = fmtN(n, true);
      const lTok = u.estimateTokens(line) + 1;
      if (curTok + nUsed + lTok <= l2Budget) {
        nLines.push(line);
        neighborPages.push(n);
        nUsed += lTok;
      } else {
        truncated = true;
        break;
      }
    }
    if (nLines.length) parts.push(`${nHead}\n${nLines.join("\n")}`);
  }
  if (warnBlock) {
    const remW = maxTokens - u.estimateTokens(parts.join("\n\n"));
    const tr = remW > 10 ? u.trimTextToTokenBudget(warnBlock, remW) : null;
    if (tr?.content) {
      parts.push(tr.content);
      truncated ||= tr.truncated;
    } else truncated = true;
  }
  let packedMarkdown = parts.join("\n\n");
  let used = u.estimateTokens(packedMarkdown);
  if (used > maxTokens) {
    const tr = u.trimTextToTokenBudget(packedMarkdown, maxTokens);
    packedMarkdown = tr.content;
    used = tr.tokens;
    truncated = true;
  }
  const packedPageKeys = new Set(
    matchedPages
      .filter((m) => m.sections.length > 0)
      .map((m) => `${m.kbId}\0${m.page}`),
  );
  const loadedTitleByKey = new Map(
    matchedPages.map((m) => [`${m.kbId}\0${m.page}`, m.title]),
  );
  const sharedDependencies: S.ContextPackSharedDependency[] | undefined =
    sharedEntries.size
      ? [...sharedEntries.entries()].map(([key, entry]) => ({
          kbId: entry.kbId,
          page: entry.page,
          title: loadedTitleByKey.get(key) ?? entry.title,
          kind: entry.kind,
          role: entry.role,
          included: acceptedSharedKeys.has(key) && packedPageKeys.has(key),
        }))
      : undefined;

  return {
    packedMarkdown,
    ...(chosen
      ? {
          scenario: chosen,
          ...(activeChain ? { activeChain } : {}),
          ...(excludedChains ? { excludedChains } : {}),
          ...(activeControls?.length ? { activeControls } : {}),
          ...(sharedDependencies?.length ? { sharedDependencies } : {}),
          verificationProtocol: SCENARIO_VERIFICATION_PROTOCOL,
        }
      : suggestions.scenarios?.length
        ? { scenarios: suggestions.scenarios }
        : {}),
    budget: { maxTokens, usedTokens: used, truncated },
    matchedPages,
    neighborPages,
    citations,
    warnings,
  };
}

export function buildQaSearchPort(
  svc: KbService,
  auth: AuthActor,
  kbs: readonly S.KnowledgeBase[],
): KbSearchPort {
  const modes = new Map(kbs.map((kb) => [kb.id, kb.mode]));
  const check = (id: string) => {
    if (!modes.has(id))
      throw badRequest(
        "Choose a knowledge base in the current question scope.",
      );
  };
  return {
    search: async (input) => {
      const requested = [
        ...(input.kbId ? [input.kbId] : []),
        ...(input.kbIds ?? []),
      ];
      requested.forEach(check);
      if (!modes.size) return [];
      const res = await svc.search(auth, {
        kbIds: requested.length ? requested : [...modes.keys()],
        query: input.query,
        paths: input.paths,
        limit: input.limit,
        mode: input.mode ?? "graph",
        expandHops: input.expandHops === 0 ? 0 : undefined,
        includeRaw: input.includeRaw,
      });
      return res.results.map((h) => ({
        kbId: h.kbId,
        kbName: h.kbName,
        kbMode: modes.get(h.kbId),
        pagePath: h.page,
        title: h.title,
        sectionAnchor: h.section,
        sectionHeading: h.heading,
        excerpt: h.content,
        score: h.score,
        sources: h.sources,
        trustTier: h.trustTier,
        isStale: h.isStale,
        status: h.status,
        supersededBy: h.supersededBy,
        epistemicAlerts: h.epistemicAlerts,
        untrusted: h.untrusted,
      }));
    },
    read: async (input) => {
      check(input.kbId);
      const { kb } = await svc.requireKbPermission(auth, input.kbId, "kb:read");
      const rp = await loadReadablePage(svc, kb, input.pagePath, true);
      const wanted =
        input.sections?.length && rp.kind !== "faq"
          ? new Set(
              input.sections.map((s) => s.replace(/^#/u, "").toLowerCase()),
            )
          : null;
      const sel = wanted
        ? rp.sections.filter((s) => wanted.has(s.anchor.toLowerCase()))
        : rp.sections;
      const active = rp.kind === "source" && !sel.length ? rp.sections : sel;
      const srcRef = rp.sourceResources[0] ?? rp.page;
      const fenceRaw = (text: string) =>
        rp.kind === "source" && !text.startsWith("<untrusted-snippet")
          ? okf.formatUntrustedSnippet(srcRef, text)
          : text;
      const mappedSections = active.map((s) => ({
        anchor: s.anchor,
        heading: s.heading ?? "",
        content: fenceRaw(s.content),
      }));
      return u.clean({
        kbId: kb.id,
        kbName: kb.name,
        kbMode: kb.mode,
        pagePath: rp.page,
        title: rp.title,
        type: rp.type,
        description: rp.description,
        tags: rp.tags,
        sources: rp.sourceResources,
        verified: rp.verified,
        trustStatus: rp.trustStatus,
        verifiedAt: rp.verifiedAt,
        generatedAt: rp.generatedAt,
        driftIssueCount: rp.driftIssueCount,
        unresolvedIssueCount: rp.unresolvedIssueCount,
        availableAnchors: rp.sections.map((s) => s.anchor),
        content:
          wanted && mappedSections.length
            ? mappedSections.map((s) => s.content).join("\n\n")
            : fenceRaw(rp.fullText),
        sections: mappedSections,
      });
    },
    listKbs: async () =>
      kbs.map((kb) => ({
        id: kb.id,
        workspaceId: kb.workspaceId,
        name: kb.name,
        slug: kb.slug,
        description: kb.description,
        mode: kb.mode,
        pageCount: kb.pageCount,
      })),
    listPages: async (kbId) => {
      check(kbId);
      return (await svc.listPages(auth, kbId)).map((p) => p.path);
    },
  };
}

async function prepareAsk(svc: KbService, auth: AuthActor, params: AskParams) {
  const { accessibleKbs } = await svc.validateRetrievalScope(auth, params);
  const wsIds = Array.from(
    new Set(
      params.workspaceId
        ? [params.workspaceId]
        : accessibleKbs.map((kb) => kb.workspaceId),
    ),
  );
  for (const wsId of wsIds) await svc.assertWorkspaceTokenQuota(wsId);
  const opts = {
    question: params.question,
    ports: buildQaSearchPort(svc, auth, accessibleKbs),
    kbId: params.kbId,
    kbIds: params.kbIds,
    history: params.history,
    maxTurns: params.maxTurns,
    mode: params.mode ?? ("auto" as const),
    anthropicApiKey: svc.config.anthropicApiKey,
  };
  const recordUsage = async (
    ev: {
      inputTokens?: number;
      outputTokens?: number;
      answer: string;
      mode: string;
    },
    meta?: Record<string, unknown>,
  ) => {
    if (!wsIds[0]) return;
    const targetKb =
      params.kbId ?? (accessibleKbs.length === 1 ? accessibleKbs[0]?.id : null);
    const inTok =
      ev.inputTokens && ev.inputTokens > 0
        ? ev.inputTokens
        : u.estimateTokens(params.question);
    const outTok =
      ev.outputTokens && ev.outputTokens > 0
        ? ev.outputTokens
        : u.estimateTokens(ev.answer);
    await svc.recordUsageBestEffort(
      wsIds[0],
      targetKb,
      "qa",
      inTok,
      outTok,
      ev.mode,
      meta,
    );
  };
  return { opts, recordUsage };
}

export async function* streamAskImpl(
  svc: KbService,
  auth: AuthActor,
  params: AskParams,
): AsyncGenerator<S.KbAskStreamEvent, void, void> {
  const { opts, recordUsage } = await prepareAsk(svc, auth, params);
  try {
    for await (const ev of streamKbQaAgent(opts)) {
      if (ev.type === "done") await recordUsage(ev, { stream: true });
      yield u.mapAgentStreamEvent(ev);
    }
  } catch (error) {
    yield { type: "error", message: errorMessage(error) };
  }
}

export async function runAskImpl(
  svc: KbService,
  auth: AuthActor,
  params: AskParams,
) {
  const { opts, recordUsage } = await prepareAsk(svc, auth, params);
  const res = await runKbQaAgent(opts);
  await recordUsage(res);
  const toolCalls = res.toolCalls.map((c) =>
    u.clean({ tool: c.tool, input: u.toRecord(c.input), summary: c.summary }),
  );
  return {
    answer: res.answer,
    citations: res.citations.map(u.mapCitation),
    toolCalls,
    mode: res.mode,
  };
}
