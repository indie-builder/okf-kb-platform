import path from "node:path";
import {
  type KbSearchPort,
  runKbQaAgent,
  streamKbQaAgent,
} from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import { RETRIEVAL_LIMITS } from "@okf-kb/shared";
import type * as S from "@okf-kb/shared";
import { errorMessage, notFound } from "../errors.js";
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
      content: c.content,
    }));
    return {
      kind: "source",
      page: `sources/${srcId}`,
      title: src.name,
      type: "source_chunk",
      description: "Uncompiled source chunk",
      tags: [src.type],
      fullText: chunks.map((c) => c.content).join("\n\n"),
      sections,
      sources: [{ resource: res, label: src.name }],
      sourceResources: [res],
      verified: [],
      trustStatus: "generated",
      inspectedClaims: [],
    };
  }
  const rel = u.normalizePagePath(rawPage);
  const { page, parsedSections } = await svc._getPageRecord(kb, rel);
  const ci = needClaims
    ? await svc._getPageClaims(kb.id, rel, page.versionHash)
    : null;
  const trust = ci
    ? u.computePageTrustMetadata(page, ci.issues)
    : { trustStatus: "generated" as const };
  const sections = parsedSections.map((s) =>
    u.clean({
      anchor: s.anchor,
      heading: s.heading || undefined,
      content: s.raw,
    }),
  );
  return u.clean({
    kind: "page" as const,
    page: rel,
    title: page.title,
    type: page.type,
    description: page.description,
    tags: page.tags,
    fullText: page.markdown,
    sections,
    sources: page.sources,
    sourceResources: page.sources.map((s) => s.resource),
    verified: page.verified.map((v) => v.by),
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

export async function applyLifecycleDemotion(
  svc: KbService,
  kbs: readonly S.KnowledgeBase[],
  results: readonly S.KbSearchResult[],
): Promise<S.KbSearchResult[]> {
  const kbById = new Map(kbs.map((kb) => [kb.id, kb]));
  const pagesByKb = new Map<string, Set<string>>();
  for (const h of results) {
    if (h.kind !== "section" || !kbById.has(h.kbId)) continue;
    (
      pagesByKb.get(h.kbId) ?? pagesByKb.set(h.kbId, new Set()).get(h.kbId)!
    ).add(h.page);
  }
  if (!pagesByKb.size) return [...results];

  const loadKbMeta = async ([kbId, pages]: [string, Set<string>]) => {
    const kb = kbById.get(kbId)!;
    const vt = await svc.getKbVersionTag(kb);
    const map = new Map<string, u.PageLifecycleMeta>();
    const g = await svc.cache.get<okf.WikiGraph>(`graph:${kb.id}:${vt}`);
    if (g) {
      for (const n of g.nodes) {
        if (n.status || n.supersededBy)
          map.set(
            n.id,
            u.clean({ status: n.status, supersededBy: n.supersededBy }),
          );
      }
      return [kbId, map] as const;
    }
    const snapRaw = await svc.cache.get<unknown>(`snapshot:${kb.id}:${vt}`);
    const snap = snapRaw instanceof u.InMemorySnapshotBackend ? snapRaw : null;
    const st = snap ? null : svc.storageManager.getKbStorage(kbId);
    const exists = async (vp: string) =>
      snap ? snap.exists(vp) : Boolean(st && (await st.exists(vp)));
    await Promise.all(
      Array.from(pages).map(async (rawPage) => {
        const cleanPath = rawPage.replace(/^\/+/u, "");
        const nid = cleanPath.replace(/\.md$/iu, "");
        const meta = await svc.cache.getOrSet<u.PageLifecycleMeta | null>(
          `page-meta:${kb.id}:${vt}:${cleanPath}`,
          async () => {
            const md = snap
              ? snap.getFile(cleanPath)
              : st && (await st.exists(cleanPath))
                ? await st.read(cleanPath)
                : undefined;
            return md === undefined
              ? null
              : u.extractPageLifecycleMeta(md, cleanPath, nid, exists);
          },
        );
        if (meta && (meta.status || meta.supersededBy)) map.set(nid, meta);
      }),
    );
    return [kbId, map] as const;
  };

  const metaByKb = new Map(
    await Promise.all(Array.from(pagesByKb.entries()).map(loadKbMeta)),
  );
  return results
    .map((h) => {
      if (h.kind !== "section") return h;
      const nid = h.page.replace(/^\/+/u, "").replace(/\.md$/iu, "");
      const meta = metaByKb.get(h.kbId)?.get(nid);
      if (!meta) return h;
      const mult = okf.isDemotedOkfStatus(meta.status)
        ? okf.LIFECYCLE_DEMOTION_MULTIPLIER
        : 1;
      const score = mult === 1 ? h.score : Number((h.score * mult).toFixed(6));
      return u.clean({
        ...h,
        score,
        status: meta.status,
        supersededBy: meta.supersededBy,
      });
    })
    .sort((a, b) => b.score - a.score);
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
  if (!scopedKbIds.length) return { results: [], total: 0 };

  const kbNameById = new Map(accessibleKbs.map((kb) => [kb.id, kb.name]));
  const sorted = [...accessibleKbs].sort((a, b) => a.id.localeCompare(b.id));
  const vParts = await Promise.all(
    sorted.map(async (kb) => {
      const [vt, sd] = await Promise.all([
        svc.getKbVersionTag(kb),
        svc.db.getKbSourcesDigest(kb.id),
      ]);
      return `${kb.id}:${vt}:${sd}`;
    }),
  );
  const mode = u.normalizeSearchMode(params.mode);
  const emb = svc.embeddingService;
  const eKey =
    mode === "hybrid" && emb.isEnabled()
      ? `${emb.getModelId()}:${emb.isRerankEnabled()}`
      : "off";
  const qHash = u
    .sha256Hex(
      JSON.stringify({
        q: params.query,
        p: params.paths ?? [],
        l: params.limit ?? null,
        m: mode,
        e: eKey,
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
      paths: params.paths,
      limit: Math.min(RETRIEVAL_LIMITS.searchResults, effLimit * 2),
      mode,
      kbNameById,
    });
    const wsId = raw.hybridUsed
      ? (params.workspaceId ?? accessibleKbs[0]?.workspaceId)
      : undefined;
    if (wsId) {
      const targetKb = scopedKbIds.length === 1 ? scopedKbIds[0] : null;
      void svc.recordUsageBestEffort(
        wsId,
        targetKb,
        "embedding",
        Math.max(1, u.estimateTokens(params.query)),
        0,
        emb.getModelId(),
        { mode },
      );
    }
    const results = (
      await applyLifecycleDemotion(svc, accessibleKbs, raw.results)
    ).slice(0, effLimit);
    return { ...raw, results, total: results.length };
  });

  const faqs = await svc._getEnabledFaqs(scopedKbIds);
  let finalRes = base;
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
      finalRes = { ...base, results, total: results.length };
    }
  }
  svc.metrics?.recordSearch(
    mode,
    Boolean(finalRes.hybridUsed),
    Boolean(finalRes.reranked),
  );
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
  reason: "file_match" | "search_match";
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
) {
  const kbById = new Map(accessibleKbs.map((kb) => [kb.id, kb]));
  const kbNameById = new Map(accessibleKbs.map((kb) => [kb.id, kb.name]));
  const map = new Map<string, PackCand>();
  const matchPaths = (resources: Iterable<string>) => {
    const hits = new Set<string>();
    for (const r of resources) {
      const rp = d.extractPathFromResource(r);
      for (const t of extractedPaths) if (d.pathsMatch(rp, t)) hits.add(t);
    }
    return hits;
  };
  if (extractedPaths.length) {
    await Promise.all(
      accessibleKbs.map(async (kb) => {
        const [pages, claimsMap] = await Promise.all([
          svc.listPagesForKb(kb),
          svc.db.listKbPageClaims(kb.id),
        ]);
        const byPath = new Map(pages.map((p) => [p.path, p]));
        for (const p of new Set([...byPath.keys(), ...claimsMap.keys()])) {
          const pg = byPath.get(p);
          const sHits = pg
            ? matchPaths([...pg.sources.map((s) => s.resource), pg.path])
            : new Set<string>();
          const cRes = (claimsMap.get(p)?.claims ?? []).flatMap((c) =>
            c.evidence.map((e) => e.resource),
          );
          const cHits = matchPaths(cRes);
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
  if (effectiveQuery) {
    const hints = extractedPaths.length
      ? extractedPaths.slice(0, RETRIEVAL_LIMITS.sourcePathHints)
      : undefined;
    const mode = svc.embeddingService.isEnabled() ? "hybrid" : "bm25";
    const res = await svc.indexer.search({
      kbIds: [...scopedKbIds],
      query: effectiveQuery,
      paths: hints,
      limit: RETRIEVAL_LIMITS.searchResults,
      mode,
      kbNameById,
    });
    for (const h of await applyLifecycleDemotion(
      svc,
      accessibleKbs,
      res.results,
    )) {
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
            chunkContent: isChunk ? h.content : undefined,
            chunkHeading: isChunk ? h.heading : undefined,
            chunkRef: isChunk ? h.sources?.[0] : undefined,
          }),
        );
      }
    }
  }
  if (!map.size) {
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
  return Array.from(map.values())
    .sort((a, b) =>
      a.reason !== b.reason
        ? a.reason === "file_match"
          ? -1
          : 1
        : b.score - a.score ||
          a.kb.id.localeCompare(b.kb.id) ||
          a.page.localeCompare(b.page),
    )
    .slice(0, 12);
}

async function applyGraphToPack(
  svc: KbService,
  kbById: ReadonlyMap<string, S.KnowledgeBase>,
  details: PackDetail[],
  warnings: string[],
  includeNeighbors: boolean,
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
          e.otherId === "index" ||
          e.otherId.endsWith("/index")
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
  const ranked = await collectPackCandidates(
    svc,
    accessibleKbs,
    scopedKbIds,
    extractedPaths,
    effectiveQuery,
  );

  const details: PackDetail[] = [];
  const warnings: string[] = [];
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
        s.depth === 2 &&
        !/^(related (pages|reading|links)|see also|navigation)$/iu.test(
          s.heading.trim(),
        ),
    );
    const maxSec = cand.reason === "file_match" ? 4 : 2;
    for (const sec of h2.length ? h2 : parsedSections) {
      if (selected.length >= maxSec) break;
      addSec(sec);
    }
    if (!selected.length)
      selected.push({
        anchor: "section",
        heading: page.title,
        content: page.markdown,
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

  const neighborCands = details.length
    ? await applyGraphToPack(svc, kbById, details, warnings, includeNeighbors)
    : [];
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
  const l0Trim = u.trimTextToTokenBudget(
    l0.join("\n"),
    Math.min(contentBudget, Math.max(80, Math.floor(maxTokens * 0.25))),
  );
  if (l0Trim.content) {
    parts.push(l0Trim.content);
    usedTokens += l0Trim.tokens;
    truncated ||= l0Trim.truncated;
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
  return {
    packedMarkdown,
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
  scope: { workspaceId?: string; kbId?: string; kbIds?: string[] },
): KbSearchPort {
  return {
    search: async (input) => {
      const target = {
        workspaceId: scope.workspaceId,
        kbId: input.kbId ?? scope.kbId,
        kbIds: input.kbIds ?? scope.kbIds,
      };
      const mode = svc.embeddingService.isEnabled() ? "hybrid" : "bm25";
      const [res, val] = await Promise.all([
        svc.search(auth, {
          ...target,
          query: input.query,
          paths: input.paths,
          limit: input.limit,
          mode,
        }),
        svc.validateRetrievalScope(auth, target),
      ]);
      const modeById = new Map(val.accessibleKbs.map((kb) => [kb.id, kb.mode]));
      return res.results.map((h) => ({
        kbId: h.kbId,
        kbName: h.kbName,
        kbMode: modeById.get(h.kbId),
        pagePath: h.page,
        title: h.title,
        sectionAnchor: h.section,
        sectionHeading: h.heading,
        excerpt: h.content,
        score: h.score,
        sources: h.sources,
      }));
    },
    read: async (input) => {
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
          wanted && active.length
            ? active.map((s) => s.content).join("\n\n")
            : rp.fullText,
        sections: active.map((s) => ({
          anchor: s.anchor,
          heading: s.heading ?? "",
          content: s.content,
        })),
      });
    },
    listKbs: async () =>
      (await svc.listKnowledgeBases(auth, scope.workspaceId)).map((kb) => ({
        id: kb.id,
        workspaceId: kb.workspaceId,
        name: kb.name,
        slug: kb.slug,
        description: kb.description,
        mode: kb.mode,
        pageCount: kb.pageCount,
      })),
    listPages: async (kbId) =>
      (await svc.listPages(auth, kbId)).map((p) => p.path),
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
    ports: buildQaSearchPort(svc, auth, params),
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
