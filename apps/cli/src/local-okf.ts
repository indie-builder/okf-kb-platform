import { stat } from "node:fs/promises";
import path from "node:path";
import * as C from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { CliError } from "./args.js";
const BOILER = /^(related (pages|reading|links)|see also|navigation)$/iu;
const DIFF_RE = /^(?:diff --git a\/(.+?) b\/(.+)|(?:\+\+\+ b|--- a)\/(.+))$/u;
type Rel = C.EpistemicRelation | "link";
const r6 = (n: number) => Number(n.toFixed(6));
const ew = (r: Rel) => C.EPISTEMIC_EDGE_WEIGHTS[r === "link" ? "links_to" : r];
const est = (t: string) => Math.ceil(t.length / 4);
const lm = (st?: string) =>
  C.isDemotedOkfStatus(st) ? C.LIFECYCLE_DEMOTION_MULTIPLIER : 1;
const sf = (v: unknown) => (C.isNonEmpty(v) ? v.trim() : undefined);
const lc = (s: string) => s.toLowerCase();
const np = (r: string) => {
  const s = r
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "")
    .split("#", 1)[0];
  return lc(s.replaceAll("\\", "/").replace(/^(?:\.\/|\/+)/u, ""));
};
const pm = (a: string, b: string) =>
  Boolean(a && b) &&
  (a === b ||
    a.endsWith(`/${b}`) ||
    b.endsWith(`/${a}`) ||
    a.startsWith(`${b}/`));
const atOf = (v: unknown) =>
  C.asRecArr(v)
    .map((x) => sf(x.at))
    .findLast(Boolean);
const uniq = (a: string[]) => [...new Set(a.filter(Boolean))];
async function loadBundle(
  dir: string,
  trustFilter: S.KbSearchTrust = "all",
  rootKbId?: string,
) {
  const rootDir = path.resolve(dir);
  const info = await stat(rootDir).catch(() => {
    throw new CliError(`Local OKF directory not found: ${rootDir}`);
  });
  if (!info.isDirectory())
    throw new CliError(`Local OKF path is not a directory: ${rootDir}`);
  const st = new C.FsOkfStorage(rootDir);
  const name = path.basename(rootDir) || "local";
  const explicitRootIds = new Set<string>();
  const optRootKbId = sf(rootKbId);
  if (optRootKbId) {
    if (optRootKbId !== "local") explicitRootIds.add(optRootKbId);
  } else if (await st.exists("/index.md")) {
    const idx = C.parseFrontmatterFields(await st.read("/index.md")) ?? {};
    const idxKbId = sf(idx["x-okfkb-kb-id"]) ?? sf(idx.kb_id) ?? sf(idx.kbId);
    if (idxKbId && idxKbId !== "local") explicitRootIds.add(idxKbId);
  }
  const graph = await C.buildGraphFromStorage(st, { rootName: name });
  const rawNodes = (
    await Promise.all(
      graph.nodes.map(async (n) => {
        const rel = `${n.id}.md`;
        const status = n.status?.toLowerCase();
        if (
          !n.body.trim() ||
          rel.includes("node_modules/") ||
          (!C.isCurrentOkfStatus(n.status) && !C.isDemotedOkfStatus(status))
        )
          return null;
        const raw = await st.read(`/${rel}`);
        const f = C.parseFrontmatterFields(raw) ?? {};
        return { n, rel, raw, f, scenario: C.readScenario(f) };
      }),
    )
  ).filter((x): x is NonNullable<typeof x> => x !== null);
  const allRels = new Set(rawNodes.map((x) => x.rel));
  const topDirs = new Set(
    rawNodes.flatMap((x) => {
      const i = x.rel.indexOf("/");
      return i > 0 ? [x.rel.slice(0, i)] : [];
    }),
  );
  const subKbIds = new Set<string>();
  for (const { rel, scenario } of rawNodes) {
    if (!scenario) continue;
    for (const refKbId of [
      ...scenario.steps.map((s) => s.refKbId),
      ...(scenario.chains ?? []).flatMap((c) => c.steps.map((s) => s.refKbId)),
      ...(scenario.sharedDependencies ?? []).map((d) => d.kbId),
    ]) {
      if (
        refKbId &&
        refKbId !== "local" &&
        !explicitRootIds.has(refKbId) &&
        topDirs.has(refKbId)
      )
        subKbIds.add(refKbId);
    }
    const slash = rel.indexOf("/");
    if (slash > 0) {
      const seg = rel.slice(0, slash);
      if (
        !explicitRootIds.has(seg) &&
        !scenario.domain.startsWith(`${seg}/`) &&
        allRels.has(`${seg}/${scenario.domain}`)
      )
        subKbIds.add(seg);
    }
  }
  const catalog = [];
  const units: C.WikiSearchUnit[] = [];
  const firstUnitByPage = new Map<string, C.WikiSearchUnit>();
  for (const { n, rel, raw, f, scenario } of rawNodes) {
    const slash = rel.indexOf("/");
    const prefix = slash > 0 ? rel.slice(0, slash) : undefined;
    const kbId = prefix && subKbIds.has(prefix) ? prefix : "local";
    const localPath = kbId === "local" ? rel : rel.slice(kbId.length + 1);
    const isRaw = C.isRawPath(localPath);
    if (
      !isRaw &&
      (!C.isWikiConceptPath(localPath) ||
        !C.isOkfConceptDocument(localPath, raw))
    )
      continue;
    const srcs = uniq([
      ...C.readTags(f.sources, true),
      ...C.asRecArr(f.sources).map((x) => sf(x.resource) ?? ""),
    ]);
    const sp = uniq(srcs.map(np));
    const trust: S.CitationTrustStatus = n.isStale
      ? "stale"
      : S.publicationState(n) === "current" && n.trustTier === "human-reviewed"
        ? "verified"
        : "generated";
    for (const u of C.splitH2Sections(raw, rel, { includeNonCurrent: true })) {
      u.title = n.title;
      u.description = n.description;
      u.aliases = n.aliases;
      u.tags = n.tags;
      u.noteType = n.type;
      u.status = n.status;
      u.supersededBy = n.supersededBy;
      u.trustTier = n.trustTier;
      u.isStale = n.isStale;
      u.sourcePaths = sp;
      u.identifiers = [rel, ...n.aliases, ...n.tags, ...sp].join(" ");
      units.push(u);
      if (!firstUnitByPage.has(rel)) firstUnitByPage.set(rel, u);
    }
    catalog.push({
      n,
      rel,
      kbId,
      localPath,
      isRaw,
      raw,
      f,
      scenario,
      srcs,
      sp,
      trust,
      edges: new Map<string, Rel>(),
      contra: new Set<string>(),
    });
  }
  const scenePagesByKb = new Map<string, C.ScenarioPage[]>();
  const sceneByKbAndPath = new Map<string, Map<string, C.ScenarioPage>>();
  for (const item of catalog) {
    const page: C.ScenarioPage = {
      ...item.n,
      path: item.localPath,
      versionHash: C.sha256(item.raw),
      domainOwner: sf(item.f[S.DOMAIN_OWNER_KEY]),
      sources: C.asRecArr(item.f.sources).flatMap((src) =>
        typeof src.resource === "string"
          ? [{ resource: src.resource, id: sf(src.id) }]
          : [],
      ),
      scenario: item.scenario,
    };
    const list = scenePagesByKb.get(item.kbId) ?? [];
    list.push(page);
    scenePagesByKb.set(item.kbId, list);
    const byLocal = sceneByKbAndPath.get(item.kbId) ?? new Map();
    byLocal.set(page.path, page);
    sceneByKbAndPath.set(item.kbId, byLocal);
  }
  const rootKbIds = new Set<string>(["local", ...explicitRootIds]);
  const isRootKb = (kbId?: string) => !kbId || rootKbIds.has(kbId);
  const canonicalKbId = (kbId?: string) => (isRootKb(kbId) ? "local" : kbId!);
  const bundlePath = (pagePath: string, kbId?: string) =>
    isRootKb(kbId) ? pagePath : `${kbId}/${pagePath}`;
  const resolveLocalCrossKb: C.CrossKbPageLookup = (targetKbId, pagePath) =>
    sceneByKbAndPath.get(canonicalKbId(targetKbId))?.get(pagePath);
  const rootScenePages = scenePagesByKb.get("local") ?? [];
  const scenarios = C.inspectScenarios(
    "local",
    rootScenePages,
    new Set(),
    undefined,
    resolveLocalCrossKb,
  );
  const scenarioByPath = new Map<string, S.ScenarioReport>(
    scenarios.map((r) => [r.path, r]),
  );
  const stale = new Set<string>(C.staleScenes(rootScenePages, scenarios));
  const excluded = new Set<string>(
    scenarios
      .filter((r) => !C.scenarioEligible(r, trustFilter))
      .map((r) => r.path),
  );
  const invalidSet = new Set<string>(
    rootScenePages.filter((p) => p.scenario === null).map((p) => p.path),
  );
  for (const subKbId of subKbIds) {
    const subPages = scenePagesByKb.get(subKbId) ?? [];
    const subReports = C.inspectScenarios(
      subKbId,
      subPages,
      new Set(),
      undefined,
      resolveLocalCrossKb,
    );
    const qualify = (p: string) => `${subKbId}/${p}`;
    for (const r of subReports) scenarioByPath.set(qualify(r.path), r);
    for (const p of C.staleScenes(subPages, subReports)) stale.add(qualify(p));
    for (const r of subReports)
      if (!C.scenarioEligible(r, trustFilter)) excluded.add(qualify(r.path));
    for (const p of subPages)
      if (p.scenario === null) invalidSet.add(qualify(p.path));
  }
  if (trustFilter !== "all") for (const rel of invalidSet) excluded.add(rel);
  for (const p of catalog)
    if (stale.has(p.rel)) {
      p.n.isStale = true;
      p.n.trustTier = "unverified";
      p.trust = "stale";
    }
  for (const unit of units)
    if (stale.has(unit.page)) {
      unit.isStale = true;
      unit.trustTier = "unverified";
    }
  const allByPath = new Map(catalog.map((p) => [p.rel, p]));
  const pages = catalog.filter(
    (p) =>
      (trustFilter === "all" ||
        (!p.isRaw && C.meetsSearchTrust(p.n, trustFilter))) &&
      !excluded.has(p.rel),
  );
  const byPath = new Map(pages.map((p) => [p.rel, p]));
  for (const e of graph.edges) {
    const s = byPath.get(`${e.source}.md`);
    const d = byPath.get(`${e.target}.md`);
    if (!s || !d || s === d || s.kbId !== d.kbId) continue;
    const r: Rel =
      e.relation && e.relation !== "links_to" ? e.relation : "link";
    const cur = s.edges.get(d.rel);
    if (!cur || ew(r) > ew(cur)) {
      s.edges.set(d.rel, r);
      d.edges.set(s.rel, r);
    }
    if (r === "contradicts") {
      s.contra.add(d.rel);
      d.contra.add(s.rel);
    }
    if (
      r === "supersedes" &&
      C.isDemotedOkfStatus(d.n.status) &&
      !d.n.supersededBy
    )
      d.n.supersededBy = s.n.id;
  }
  return {
    rootDir,
    name,
    graph,
    pages,
    units: units.filter((u) => byPath.has(u.page)),
    byPath,
    allByPath,
    firstUnitByPage,
    scenarios,
    scenarioByPath,
    domains: C.businessDomains(rootScenePages),
    invalid: rootScenePages
      .filter((p) => p.scenario === null)
      .map((p) => p.path),
    invalidSet,
    rootKbIds,
    isRootKb,
    canonicalKbId,
    bundlePath,
  };
}
export async function listLocalScenarios(
  dir: string,
  rootKbId?: string,
): Promise<S.ScenarioList> {
  const { scenarios, domains, invalid } = await loadBundle(
    dir,
    "all",
    rootKbId,
  );
  return { items: scenarios, domains, invalid };
}
type Bundle = Awaited<ReturnType<typeof loadBundle>>;
type Page = Bundle["pages"][number];
function buildSearchResult(
  b: Bundle,
  u: C.WikiSearchUnit,
  score: number,
  extra?: {
    bm25Score?: number;
    graphBoost?: number;
    graphExpanded?: boolean;
    viaEdges?: S.SearchViaEdge[];
    epistemicAlerts?: S.SearchEpistemicAlert[];
  },
): S.KbSearchResult {
  const pg = b.byPath.get(u.page);
  const srcs = pg?.srcs ?? [];
  const raw = pg ? pg.isRaw : C.isRawPath(u.page);
  const content = raw ? C.formatUntrustedSnippet(u.page, u.prose) : u.prose;
  return {
    kind: "section",
    kbId: "local",
    kbName: b.name,
    page: u.page,
    section: u.section,
    ref: [u.ref],
    title: u.title,
    heading: u.heading || undefined,
    description: u.description || undefined,
    content,
    score: r6(score),
    sources: srcs.length ? srcs : undefined,
    status: u.status,
    supersededBy: u.supersededBy,
    aliases: u.aliases.length ? u.aliases : undefined,
    tags: u.tags.length ? u.tags : undefined,
    trustTier: u.trustTier,
    isStale: u.isStale,
    bm25Score: extra?.bm25Score,
    graphBoost: extra?.graphBoost,
    graphExpanded: extra?.graphExpanded,
    viaEdges: extra?.viaEdges?.length ? extra.viaEdges : undefined,
    epistemicAlerts: extra?.epistemicAlerts?.length
      ? extra.epistemicAlerts
      : undefined,
    untrusted: raw ? true : undefined,
  };
}
function scoreUnits(
  b: Bundle,
  o: {
    query: string;
    paths?: readonly string[];
    limit?: number;
    mode?: S.KbSearchMode;
    expandHops?: 0 | 1;
    includeRaw?: boolean;
    trust?: S.KbSearchTrust;
  },
): S.KbSearchResponse {
  const q = o.query.trim();
  const mode: S.KbSearchMode = o.mode ?? "graph";
  const expandHops = o.expandHops ?? (mode === "graph" ? 1 : 0);
  const includeRaw = Boolean(o.includeRaw);
  const RL = S.RETRIEVAL_LIMITS;
  const lim = Math.min(
    RL.searchResults,
    Math.max(1, o.limit ?? RL.defaultSearchResults),
  );
  const hints = (o.paths ?? []).map(np).filter(Boolean);
  const activeUnits = includeRaw
    ? b.units
    : b.units.filter(
        (u) => !(b.byPath.get(u.page)?.isRaw ?? C.isRawPath(u.page)),
      );
  if (!q || !activeUnits.length) return { results: [], total: 0, expandHops };
  const multOf = (u: C.WikiSearchUnit, s: number) => {
    const h = hints.filter(
      (x) => pm(np(u.page), x) || u.sourcePaths.some((p) => pm(p, x)),
    ).length;
    const withHints = h ? s * (1 + 0.35 * h) + 1.5 * h : s;
    const pg = b.byPath.get(u.page);
    const docMult = C.computeOkfDocumentMultiplier(
      pg?.localPath ?? u.page,
      u.noteType,
      u.status,
      pg?.isRaw ?? C.isRawPath(u.page),
    );
    return r6(withHints * docMult);
  };
  const ql = q.toLowerCase();
  const res: Array<[C.WikiSearchUnit, number]> = [];
  const fieldPairs = (u: C.WikiSearchUnit): ReadonlyArray<[string, number]> => [
    [u.title, C.OKF_FIELD_WEIGHTS.title],
    [u.aliases.join(" "), C.OKF_FIELD_WEIGHTS.aliases],
    [[...u.tags, u.page, ...u.sourcePaths].join(" "), C.OKF_FIELD_WEIGHTS.tags],
    [
      [u.heading, u.description].filter(Boolean).join(" "),
      C.OKF_FIELD_WEIGHTS.headings,
    ],
    [u.prose, C.OKF_FIELD_WEIGHTS.body],
  ];
  if (mode === "exact") {
    for (const u of activeUnits) {
      const sc = fieldPairs(u).reduce(
        (a, [txt, w]) => a + (txt.toLowerCase().split(ql).length - 1) * w,
        0,
      );
      if (sc > 0) res.push([u, multOf(u, sc)]);
    }
  } else {
    const rawTerms = C.tokenizeOkfBm25(q);
    const terms = uniq(
      rawTerms.length ? rawTerms : C.extractQueryTerms(q, 256),
    );
    if (!terms.length) return { results: [], total: 0, expandHops };
    const df = new Map<string, number>();
    const docs = activeUnits.map((u) => {
      const tf = new Map<string, number>();
      let len = 0;
      for (const [txt, w] of fieldPairs(u)) {
        for (const t of C.tokenizeOkfBm25(txt)) {
          tf.set(t, (tf.get(t) ?? 0) + w);
          len += w;
        }
      }
      for (const t of terms) if (tf.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
      return [u, tf, len] as const;
    });
    const avg =
      docs.reduce((a, d) => a + d[2], 0) / Math.max(1, docs.length) || 1;
    for (const [u, tfM, len] of docs) {
      let bm = 0;
      for (const t of terms) {
        const tf = tfM.get(t) ?? 0;
        const n = df.get(t) ?? 0;
        if (tf)
          bm +=
            Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) *
            ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (len / avg))));
      }
      if (bm <= 0) continue;
      if (
        lc(u.title).includes(ql) ||
        lc(u.heading).includes(ql) ||
        u.aliases.some((a) => lc(a).includes(ql))
      )
        bm *= 1.25;
      res.push([u, multOf(u, bm)]);
    }
  }
  res.sort(
    (a, z) =>
      z[1] - a[1] ||
      C.cmp(a[0].page, z[0].page) ||
      C.cmp(a[0].section, z[0].section),
  );
  if (expandHops >= 1 && res.length) {
    const baseHits = res
      .slice(0, Math.min(RL.searchResults, lim * 2))
      .map(([u, score]) => ({
        page: u.page,
        score,
        bm25Score: score,
        status: u.status,
        unit: u,
      }));
    const expanded = C.expandHitsWithEpistemicGraph(baseHits, b.graph, {
      limit: lim,
      includeRaw,
      acceptPage: (page) => b.byPath.has(page),
    });
    const results: S.KbSearchResult[] = [];
    for (const eh of expanded.hits) {
      const unit = eh.hit?.unit ?? b.firstUnitByPage.get(eh.page);
      if (unit) {
        results.push(
          buildSearchResult(b, unit, eh.score, {
            bm25Score: eh.bm25Score,
            graphBoost: eh.graphBoost,
            graphExpanded: eh.graphExpanded,
            viaEdges: eh.viaEdges,
            epistemicAlerts: eh.epistemicAlerts,
          }),
        );
      } else if (eh.node) {
        const raw = C.isRawPath(eh.page);
        const body = eh.node.body.trim().slice(0, RL.excerptCharacters);
        results.push({
          kind: "section",
          kbId: "local",
          kbName: b.name,
          page: eh.page,
          section: "overview",
          ref: [`${eh.page}#overview`],
          title: eh.node.title,
          description: eh.node.description || undefined,
          content: raw ? C.formatUntrustedSnippet(eh.page, body) : body,
          score: eh.score,
          status: eh.status,
          supersededBy: eh.node.supersededBy,
          aliases: eh.node.aliases.length ? eh.node.aliases : undefined,
          tags: eh.node.tags.length ? eh.node.tags : undefined,
          trustTier: eh.node.trustTier,
          isStale: eh.node.isStale,
          bm25Score: eh.bm25Score,
          graphBoost: eh.graphBoost,
          graphExpanded: eh.graphExpanded,
          viaEdges: eh.viaEdges.length ? eh.viaEdges : undefined,
          epistemicAlerts: eh.epistemicAlerts.length
            ? eh.epistemicAlerts
            : undefined,
          untrusted: raw ? true : undefined,
        });
      }
    }
    return {
      total: results.length,
      expandHops,
      results,
      epistemicAlerts: expanded.epistemicAlerts.length
        ? expanded.epistemicAlerts
        : undefined,
    };
  }
  return {
    total: res.length,
    expandHops,
    results: res
      .slice(0, lim)
      .map(([u, s]) => buildSearchResult(b, u, s, { bm25Score: s })),
  };
}
export const searchLocalOkfBundle = async (
  dir: string,
  o: Parameters<typeof scoreUnits>[1],
) => scoreUnits(await loadBundle(dir, o.trust), o);
function pickSecs(p: Page, pref: readonly string[], isFile: boolean) {
  const secs = C.parseMarkdownSections(p.raw);
  const byA = new Map(secs.map((s) => [lc(s.anchor), s]));
  const h2 = secs.filter(
    (s) => s.depth === 0 || (s.depth === 2 && !BOILER.test(s.heading.trim())),
  );
  const out = new Map<string, C.ParsedHeadingSection>();
  const add = (s?: C.ParsedHeadingSection) => {
    if (s && !out.has(s.anchor)) out.set(s.anchor, s);
  };
  pref.forEach((a) => add(byA.get(lc(a))));
  for (const s of h2.length ? h2 : secs) {
    if (out.size >= (isFile ? 4 : 2)) break;
    add(s);
  }
  return out.size
    ? [...out.values()]
    : [{ anchor: "section", depth: 2, heading: "", raw: p.n.body.trim() }];
}
const DEFAULT_VERIFICATION_PROTOCOL: S.VerificationProtocol = {
  maxEvidenceReads: 12,
  stopConditions: [
    "Stop once all claims on the active chain are confirmed against current evidence.",
    "Stop and escalate immediately if a contradiction or stopRecommended flag is raised in the ledger.",
    "Stop reading new evidence after reaching maxEvidenceReads (12) and record uncovered scope.",
  ],
  dedupRule:
    "Never re-read a scenario or resource already marked visited (deduplicated: true) in the verification ledger.",
  contradictionRule:
    "Record conflicting facts via record_contradiction and halt edits until reconciled with the scenario owner.",
  gapReportTool: "kb_ledger_record",
};
const envApplies = (environments: readonly string[], targetEnv?: string) => {
  if (!targetEnv) return undefined;
  if (!environments.length) return true;
  const target = lc(targetEnv.trim());
  return environments.some((env) => {
    const v = lc(env.trim());
    return v === "*" || v === "all" || v === target;
  });
};
function collectCrossKbIssues(b: Bundle, start: S.ScenarioReport) {
  const missing: Array<{ kbId: string; page: string }> = [];
  const other: Array<{ kbId: string; page: string; state: string }> = [];
  const seenMissing = new Set<string>();
  const seenOther = new Set<string>();
  const visited = new Set<string>();
  const walk = (rep: S.ScenarioReport) => {
    const repKey = b.bundlePath(rep.path, rep.kbId);
    if (visited.has(repKey)) return;
    visited.add(repKey);
    const repKb = b.canonicalKbId(rep.kbId);
    const refs = [
      ...[...rep.steps, ...(rep.chains ?? []).flatMap((c) => c.steps)].map(
        (s) => ({
          kbId: s.refKbId,
          page: s.page,
          state: s.state,
          ok: s.state === "current",
        }),
      ),
      ...(rep.sharedDependencies ?? []).map((d) => ({
        kbId: d.kbId,
        page: d.page,
        state: d.state,
        ok: d.state === "confirmed",
      })),
    ];
    for (const ref of refs) {
      const targetKb = ref.kbId ?? repKb;
      const targetKey = b.bundlePath(ref.page, targetKb);
      const subReport = b.scenarioByPath.get(targetKey);
      if (subReport) walk(subReport);
      if (!ref.kbId || b.canonicalKbId(ref.kbId) === repKb) continue;
      if (
        !b.isRootKb(ref.kbId) &&
        (ref.state === "missing" || !b.allByPath.has(targetKey))
      ) {
        if (!seenMissing.has(targetKey)) {
          seenMissing.add(targetKey);
          missing.push({ kbId: ref.kbId, page: ref.page });
        }
      } else if (!ref.ok) {
        const okKey = `${targetKey}\0${ref.state}`;
        if (!seenOther.has(okKey)) {
          seenOther.add(okKey);
          other.push({ kbId: ref.kbId, page: ref.page, state: ref.state });
        }
      }
    }
  };
  walk(start);
  return { missing, other };
}
export async function packLocalOkfContext(
  dir: string,
  o: {
    rootKbId?: string;
    query?: string;
    scenario?: string;
    scenariosOnly?: boolean;
    repository?: string;
    trust?: S.KbSearchTrust;
    activeFiles?: readonly string[];
    gitDiff?: string;
    maxTokens?: number;
    maxPages?: number;
    includeNeighbors?: boolean;
    includeProvenance?: boolean;
    chain?: string;
    includeShared?: boolean;
    expandDependencies?: boolean;
    environment?: string;
  } = {},
) {
  const maxTokens = o.maxTokens ?? 8_000;
  const incNb = o.includeNeighbors ?? true;
  const incPr = o.includeProvenance ?? true;
  const b = await loadBundle(dir, o.trust, o.rootKbId);
  const warnings: string[] = [];
  const warn = (s: string) => warnings.push(s);
  const citations: S.KbCitation[] = [];
  const matchedPages = [];
  const neighborPages = [];
  let cur = "";
  let truncated = false;
  const diffPs: string[] = [];
  const added: string[] = [];
  for (const l of b.pages.length ? (o.gitDiff ?? "").split(/\r?\n/u) : []) {
    const m = DIFF_RE.exec(l);
    if (m) {
      for (const g of m.slice(1))
        if (g && g !== "/dev/null") diffPs.push(np(g));
    } else if (
      l.startsWith("+") &&
      !l.startsWith("+++") &&
      added.length < 40 &&
      l.slice(1).trim()
    )
      added.push(l.slice(1).trim());
  }
  const tgts = uniq([...(o.activeFiles ?? []).map(np), ...diffPs]);
  type Cand = [
    Page,
    "file_match" | "search_match" | "scenario",
    number,
    string[],
  ];
  const cands = new Map<string, Cand>();
  for (const p of tgts.length ? b.pages : []) {
    if (p.isRaw) continue;
    const m = tgts.filter(
      (t) =>
        (!o.repository && pm(np(p.rel), t)) ||
        p.srcs.some(
          (x) => C.matchesRepository(x, o.repository) && pm(np(x), t),
        ),
    );
    if (m.length)
      cands.set(p.rel, [
        p,
        "file_match",
        r6((100 + m.length * 10) * lm(p.n.status)),
        [],
      ]);
  }
  const touchedFiles = new Set<string>();
  for (const [p] of cands.values()) {
    if (b.isRootKb(p.kbId)) {
      for (const rk of b.rootKbIds) touchedFiles.add(`${rk}/${p.localPath}`);
    } else {
      touchedFiles.add(`${p.kbId}/${p.localPath}`);
    }
  }
  const routes = C.routeScenarios(
    b.scenarios,
    o,
    touchedFiles,
    tgts.length > 0,
  );
  const selected = o.scenario ? routes[0] : undefined;
  if (o.scenariosOnly || (o.scenario && !selected)) {
    const idx = C.scenarioIndex(routes, maxTokens, est);
    if (o.scenario && !selected) {
      const rejected = b.scenarioByPath.get(o.scenario);
      if (rejected) {
        const { missing, other } = collectCrossKbIssues(b, rejected);
        const reasonText = rejected.reasons.join(", ") || rejected.state;
        return {
          ...idx,
          warnings: [
            `[scenario:${rejected.state}] ${rejected.path} excluded under --trust ${o.trust ?? "current"} (${reasonText}).`,
            ...missing.map(
              ({ kbId, page }) =>
                `[missing:cross-kb] Missing local cross-KB dependency ${kbId}/${page}; export KB "${kbId}" under ${b.rootDir}/${kbId} to resolve locally.`,
            ),
            ...other.map(
              ({ kbId, page, state }) =>
                `[cross-kb] Cross-KB dependency ${kbId}/${page} (${state}) is not current in the local bundle.`,
            ),
          ],
        };
      }
      if (b.invalidSet.has(o.scenario))
        return {
          ...idx,
          warnings: [
            `[scenario:invalid] ${o.scenario} excluded under --trust ${o.trust ?? "current"} (invalid scenario frontmatter).`,
          ],
        };
    }
    return idx;
  }
  const guidance = selected
    ? C.scenarioGuide(selected, {
        chain: o.chain,
        environment: o.environment,
      })
    : undefined;
  const reqChain = o.chain?.trim();
  const allChains = selected?.chains ?? [];
  const matchedChain =
    selected && reqChain
      ? allChains.find((c) => {
          const needle = lc(reqChain);
          return (
            c.id === reqChain ||
            c.entry === reqChain ||
            lc(c.id) === needle ||
            lc(c.entry) === needle ||
            lc(c.name) === needle
          );
        })
      : undefined;
  const activeChain: S.ContextPackActiveChain | undefined = matchedChain
    ? {
        id: matchedChain.id,
        name: matchedChain.name,
        entry: matchedChain.entry,
        kind: matchedChain.kind,
        ...(matchedChain.condition
          ? { condition: matchedChain.condition }
          : {}),
      }
    : undefined;
  const excludedChains: S.ContextPackExcludedChain[] | undefined = matchedChain
    ? allChains
        .filter((c) => c.id !== matchedChain.id)
        .map((ex) => {
          const br = matchedChain.branches?.find(
            (x) => x.targetChainId === ex.id,
          );
          return {
            id: ex.id,
            name: ex.name,
            entry: ex.entry,
            kind: ex.kind,
            reason:
              br?.rationale ??
              br?.condition ??
              ex.condition ??
              `Not selected while active chain is ${matchedChain.id}`,
          };
        })
    : undefined;
  const activeControls: S.ContextPackActiveControl[] | undefined = selected
    ?.controls?.length
    ? selected.controls
        .map((ctrl) => {
          const applies = envApplies(ctrl.environments, o.environment);
          return {
            ...ctrl,
            ...(applies !== undefined ? { appliesToEnvironment: applies } : {}),
          };
        })
        .sort(
          (a, z) =>
            Number(z.appliesToEnvironment === true) -
            Number(a.appliesToEnvironment === true),
        )
    : undefined;
  const sharedEntries: S.ContextPackSharedDependency[] = [];
  const sharedSeen = new Set<string>();
  const addSharedRecord = (entry: S.ContextPackSharedDependency) => {
    const k = `${b.canonicalKbId(entry.kbId)}\0${entry.page}`;
    if (sharedSeen.has(k)) return;
    sharedSeen.add(k);
    sharedEntries.push(entry);
  };
  if (selected) {
    const includeShared = o.includeShared !== false;
    const expandDeps = Boolean(o.expandDependencies);
    const resolvePage = (pagePath: string, refKbId?: string) =>
      b.byPath.get(b.bundlePath(pagePath, refKbId));
    const crossWarned = new Set<string>();
    const warnSubCrossKbIssues = (sub: S.ScenarioReport) => {
      const { missing, other } = collectCrossKbIssues(b, sub);
      for (const dep of missing) {
        const depRef = `${dep.kbId}/${dep.page}`;
        if (crossWarned.has(depRef)) continue;
        crossWarned.add(depRef);
        warn(
          `[missing:cross-kb] ${selected.path}: missing local cross-KB dependency ${depRef}; export KB "${dep.kbId}" under ${b.rootDir}/${dep.kbId} to resolve locally.`,
        );
      }
      for (const dep of other) {
        const depRef = `${dep.kbId}/${dep.page}`;
        const okKey = `other:${depRef}:${dep.state}`;
        if (crossWarned.has(okKey)) continue;
        crossWarned.add(okKey);
        warn(
          `[cross-kb] ${selected.path}: cross-KB dependency ${depRef} (${dep.state}) is not current in the local bundle.`,
        );
      }
    };
    const warnMissingOrExcludedCrossKb = (
      kbId: string | undefined,
      pagePath: string,
    ) => {
      if (!kbId || b.isRootKb(kbId)) {
        const localSub = b.scenarioByPath.get(pagePath);
        if (localSub) warnSubCrossKbIssues(localSub);
        return;
      }
      const ref = `${kbId}/${pagePath}`;
      if (crossWarned.has(ref)) return;
      crossWarned.add(ref);
      if (b.allByPath.has(ref)) {
        const sub = b.scenarioByPath.get(ref);
        const detail =
          sub && sub.state !== "ready"
            ? `scenario ${sub.state}: ${sub.reasons.join(", ") || sub.state}`
            : `trust filter (${o.trust ?? "all"})`;
        warn(
          `[excluded:cross-kb] ${selected.path}: cross-KB dependency ${ref} excluded under --trust ${o.trust ?? "all"} (${detail}).`,
        );
        if (sub) warnSubCrossKbIssues(sub);
      } else {
        warn(
          `[missing:cross-kb] ${selected.path}: missing local cross-KB dependency ${ref}; export KB "${kbId}" under ${b.rootDir}/${kbId} to resolve locally.`,
        );
      }
    };
    cands.clear();
    const visited = new Set<string>();
    const addCand = (p: Page | undefined) => {
      if (!p || visited.has(p.rel)) return false;
      visited.add(p.rel);
      cands.set(p.rel, [p, "scenario", 1, []]);
      return true;
    };
    const expandNestedScenario = (refPage: Page) => {
      const sub = b.scenarioByPath.get(refPage.rel);
      if (!sub) return;
      const subKb = b.isRootKb(sub.kbId) ? undefined : sub.kbId;
      if (sub.currentDomainVersion && sub.domainState !== "missing")
        addCand(resolvePage(sub.domainPath, subKb));
      for (const s of [
        ...sub.steps,
        ...(sub.chains ?? []).flatMap((c) => c.steps),
      ]) {
        if (s.state === "nested" || s.state === "cycle") continue;
        const stepPage = resolvePage(s.page, s.refKbId ?? subKb);
        if (!stepPage) {
          if (s.refKbId && !b.isRootKb(s.refKbId) && s.refKbId !== subKb)
            warnMissingOrExcludedCrossKb(s.refKbId, s.page);
          else {
            const nestedSub = b.scenarioByPath.get(
              b.bundlePath(s.page, s.refKbId ?? subKb),
            );
            if (nestedSub) warnSubCrossKbIssues(nestedSub);
          }
          continue;
        }
        if (!s.currentVersion) continue;
        const added = addCand(stepPage);
        if (
          added &&
          (s.refKind === "scenario" || b.scenarioByPath.has(stepPage.rel))
        )
          expandNestedScenario(stepPage);
      }
      if (includeShared)
        for (const dep of sub.sharedDependencies ?? []) {
          const depPage = resolvePage(dep.page, dep.kbId ?? subKb);
          if (!depPage) {
            if (dep.kbId && !b.isRootKb(dep.kbId) && dep.kbId !== subKb)
              warnMissingOrExcludedCrossKb(dep.kbId, dep.page);
            else {
              const nestedSub = b.scenarioByPath.get(
                b.bundlePath(dep.page, dep.kbId ?? subKb),
              );
              if (nestedSub) warnSubCrossKbIssues(nestedSub);
            }
            continue;
          }
          const added = addCand(depPage);
          if (
            added &&
            (dep.kind === "scenario" || b.scenarioByPath.has(depPage.rel))
          )
            expandNestedScenario(depPage);
        }
    };
    addCand(b.byPath.get(selected.path));
    if (selected.currentDomainVersion && selected.domainState !== "missing")
      addCand(b.byPath.get(selected.domainPath));
    const activeSteps = matchedChain
      ? matchedChain.steps.length
        ? matchedChain.steps
        : selected.steps.filter(
            (s) => !s.chainId || s.chainId === matchedChain.id,
          )
      : [...selected.steps, ...(selected.chains ?? []).flatMap((c) => c.steps)];
    for (const step of activeSteps) {
      if (step.state === "cycle") {
        warn(
          `[cycle] ${selected.path}: cyclic reference skipped (${step.page}).`,
        );
        continue;
      }
      if (step.state === "nested") continue;
      const target = resolvePage(step.page, step.refKbId);
      const isCrossKb = Boolean(step.refKbId && !b.isRootKb(step.refKbId));
      const isShared =
        step.refKind === "shared_capability" ||
        (target ? C.isSharedCapability({ tags: target.n.tags }) : false);
      const isSubScene =
        step.refKind === "scenario" ||
        Boolean(target && b.scenarioByPath.has(target.rel));
      if (!step.currentVersion && !isShared && !isSubScene && !isCrossKb)
        continue;
      if ((isShared || isCrossKb) && !includeShared) {
        addSharedRecord({
          kbId: step.refKbId ?? "local",
          page: step.page,
          title: step.title ?? target?.n.title ?? step.page,
          kind: isSubScene ? "scenario" : "shared_capability",
          role: step.action,
          included: false,
        });
        continue;
      }
      if (!target) {
        if (isCrossKb || isSubScene)
          warnMissingOrExcludedCrossKb(step.refKbId, step.page);
        if (isShared || isSubScene || isCrossKb)
          addSharedRecord({
            kbId: step.refKbId ?? "local",
            page: step.page,
            title: step.title ?? step.page,
            kind: isSubScene ? "scenario" : "shared_capability",
            role: step.action,
            included: false,
          });
        continue;
      }
      if (target.rel === selected.path) {
        warn(
          `[cycle] ${selected.path}: self-reference skipped (${step.page}).`,
        );
        continue;
      }
      const added = addCand(target);
      if (isShared || isSubScene || isCrossKb) {
        addSharedRecord({
          kbId: step.refKbId ?? "local",
          page: step.page,
          title: step.title ?? target.n.title,
          kind: isSubScene ? "scenario" : "shared_capability",
          role: step.action,
          included: true,
        });
        if (isSubScene && expandDeps && added) expandNestedScenario(target);
      }
    }
    for (const dep of selected.sharedDependencies ?? []) {
      const depKbId = dep.kbId ?? "local";
      const chainAllowed =
        !matchedChain || !dep.chainId || dep.chainId === matchedChain.id;
      const target = resolvePage(dep.page, dep.kbId);
      if (target?.rel === selected.path) {
        warn(
          `[cycle] ${selected.path}: cyclic shared dependency skipped (${dep.page}).`,
        );
        addSharedRecord({
          kbId: depKbId,
          page: dep.page,
          title: dep.title ?? target.n.title,
          kind: dep.kind,
          role: dep.role,
          included: false,
        });
        continue;
      }
      if (includeShared && chainAllowed && target) {
        const added = addCand(target);
        if (dep.kind === "scenario" && expandDeps && added)
          expandNestedScenario(target);
        addSharedRecord({
          kbId: depKbId,
          page: dep.page,
          title: dep.title ?? target.n.title,
          kind: dep.kind,
          role: dep.role,
          included: true,
        });
      } else {
        if (
          includeShared &&
          chainAllowed &&
          !target &&
          ((dep.kbId && !b.isRootKb(dep.kbId)) || dep.kind === "scenario")
        )
          warnMissingOrExcludedCrossKb(dep.kbId, dep.page);
        addSharedRecord({
          kbId: depKbId,
          page: dep.page,
          title: dep.title ?? target?.n.title ?? dep.page,
          kind: dep.kind,
          role: dep.role,
          included: false,
        });
      }
    }
  }
  const tq = o.query?.trim() ?? "";
  const stems = tgts.slice(0, 10).map((t) => t.replace(/\.[^./]+$/u, ""));
  const effQ =
    tq ||
    [...stems, added.join(" ").slice(0, 400)].filter(Boolean).join(" ").trim();
  if (!selected && effQ && b.pages.length) {
    const hits = scoreUnits(b, {
      query: effQ,
      paths: tgts,
      trust: o.trust,
      limit: S.RETRIEVAL_LIMITS.searchResults,
      mode: "bm25",
      expandHops: 0,
    }).results;
    for (const h of hits) {
      const p = b.byPath.get(h.page);
      if (!p) continue;
      const c = cands.get(p.rel) ?? [p, "search_match", 0, []];
      c[2] = r6(c[2] + h.score);
      if (!c[3].includes(h.section)) c[3].push(h.section);
      cands.set(p.rel, c);
    }
  }
  const ranked = selected
    ? [...cands.values()]
    : [...cands.values()]
        .sort((x, y) =>
          x[1] !== y[1]
            ? x[1] === "file_match"
              ? -1
              : 1
            : y[2] - x[2] || C.cmp(x[0].rel, y[0].rel),
        )
        .slice(0, Math.max(1, o.maxPages ?? 12));
  const nbMap = new Map<string, [number, Rel, number]>();
  for (const c of incNb ? ranked : []) {
    for (const [k, rel] of c[0].edges) {
      const nPage = b.byPath.get(k);
      if (!nPage || nPage.isRaw || ranked.some((r) => r[0] === nPage)) continue;
      const bw = ew(rel);
      const x = nbMap.get(k) ?? [0, rel, 0];
      x[0] = r6(x[0] + bw * lm(nPage.n.status));
      if (bw > x[2]) [x[1], x[2]] = [rel, bw];
      nbMap.set(k, x);
    }
  }
  cur = `# OKF Local Context Pack (${b.name})${tq ? `\n- Query: ${tq}` : ""}${tgts.length ? `\n- Active files: ${tgts.slice(0, 10).join(", ")}` : ""}${activeChain ? `\n- Chain: ${activeChain.id}` : ""}${o.environment ? `\n- Environment: ${o.environment}` : ""}`;
  const append = (blk: string, tr: boolean) => {
    const nxt = cur ? `${cur}\n\n${blk}` : blk;
    if (est(nxt) <= maxTokens) {
      cur = nxt;
      return 1;
    }
    truncated = true;
    const suf = "\n…(truncated)";
    const avail = maxTokens * 4 - cur.length - (cur ? 2 : 0);
    if (!tr || avail <= suf.length + 48) return 0;
    cur = `${cur ? `${cur}\n\n` : ""}${blk.slice(0, avail - suf.length).trimEnd()}${suf}`;
    return 2;
  };
  const hints = C.scenarioIndex(routes, maxTokens, est);
  if (guidance) {
    append(guidance.guide, true);
    warnings.push(...guidance.warnings);
  } else if (hints.scenarios?.length)
    append("## Business scenarios\n" + hints.packedMarkdown, true);
  let ci = 1;
  const seenC = new Set<string>();
  for (const [p, reason, score, pref] of ranked) {
    if (truncated) break;
    const st = p.n.status?.toLowerCase();
    const sup = p.n.supersededBy ? `${p.n.supersededBy}.md` : undefined;
    if (p.trust === "stale") {
      const staleAfter =
        p.f.stale_after instanceof Date
          ? p.f.stale_after.toISOString()
          : sf(p.f.stale_after);
      if (
        staleAfter &&
        p.n.staleAfterMs !== undefined &&
        Date.now() >= p.n.staleAfterMs
      )
        warn(`[stale] ${p.rel}: stale_after (${staleAfter}) has passed.`);
      else if (staleAfter && C.isStaleOkf(p.f))
        warn(`[stale] ${p.rel}: stale_after (${staleAfter}) is invalid.`);
      else {
        const sc = b.scenarioByPath.get(p.rel);
        if (sc && sc.state !== "ready")
          warn(
            `[stale] ${p.rel}: scenario requires review (${sc.reasons.join(", ") || sc.state}).`,
          );
        else if (b.invalidSet.has(p.rel))
          warn(
            `[stale] ${p.rel}: scenario metadata is invalid and requires review.`,
          );
        else warn(`[stale] ${p.rel}: page is stale and requires review.`);
      }
    }
    if (C.isDemotedOkfStatus(st))
      warn(
        `[${st}] ${p.rel}: page is ${st}${sup ? `; superseded by ${sup}` : ""}.`,
      );
    else if (st === "draft") warn(`[draft] ${p.rel}: page status is draft.`);
    for (const peer of [...p.contra].sort()) {
      const k = [p.rel, peer].sort().join("\0");
      if (!seenC.has(k)) {
        seenC.add(k);
        warn(
          `[contradicts] ${p.rel} contradicts ${peer}; reconcile conflicting guidance.`,
        );
      }
    }
    const meta = `reason: ${reason} | score: ${score}${st ? ` | status: ${st}` : ""}${incPr ? ` | trust: ${p.trust}` : ""}`;
    const hdr = `## ${p.n.title} (\`${p.rel}\`)\n_${meta}_${p.n.description ? `\n${p.n.description}` : ""}${incPr && p.srcs.length ? `\nSources: ${p.srcs.join(", ")}` : ""}`;
    if (!append(hdr, false)) break;
    const sections: string[] = [];
    const base = {
      kbId: p.kbId,
      kbName: p.kbId === "local" ? b.name : p.kbId,
      page: p.localPath,
      title: p.n.title,
      trustStatus: p.trust,
    };
    for (const s of selected
      ? C.topLevelSections(C.parseMarkdownSections(p.raw))
      : pickSecs(p, pref, reason === "file_match")) {
      const r = append(s.raw, true);
      if (r) {
        sections.push(s.anchor);
        citations.push({
          index: ci++,
          ...base,
          section: s.anchor,
          heading: s.heading || undefined,
          ref: `${p.localPath}#${s.anchor}`,
          verifiedAt: atOf(p.f.verified),
          generatedAt: atOf(p.f.generated),
          sources: p.srcs.length ? p.srcs : undefined,
        });
      }
      if (r !== 1) break;
    }
    matchedPages.push({ ...base, reason, score, sections, status: st });
  }
  if (incNb && nbMap.size && !truncated) {
    const ls: string[] = [];
    const nbH = "## Related Neighbor Pages\n\n";
    for (const [k, [weight, relation]] of [...nbMap].sort(
      (x, y) => y[1][0] - x[1][0] || y[1][2] - x[1][2] || C.cmp(x[0], y[0]),
    )) {
      const p = b.byPath.get(k);
      if (!p) continue;
      const sum =
        p.n.description || p.n.body.replace(/\s+/gu, " ").trim().slice(0, 180);
      const line = `- **${p.n.title}** (\`${p.rel}\`) [${relation === "link" ? "link_neighbor" : `link_neighbor:${relation}`}]${sum ? `: ${sum}` : ""}`;
      const prev = `${nbH}${[...ls, line].join("\n")}`;
      if (est(cur ? `${cur}\n\n${prev}` : prev) > maxTokens) {
        truncated = true;
        break;
      }
      ls.push(line);
      neighborPages.push({
        kbId: p.kbId,
        page: p.localPath,
        title: p.n.title,
        description: p.n.description || undefined,
        reason: "link_neighbor" as const,
        relation,
        weight,
      });
    }
    if (ls.length) append(`${nbH}${ls.join("\n")}`, false);
  }
  if (!ranked.length) {
    cur = "";
    warn(
      b.pages.length
        ? "No matching local OKF pages found for the given inputs."
        : `No OKF markdown pages found in ${b.rootDir}.`,
    );
  }
  if (est(cur) > maxTokens) {
    cur = cur.slice(0, maxTokens * 4).trimEnd();
    truncated = true;
  }
  const packedKeys = new Set(
    matchedPages
      .filter((m) => m.sections.length > 0)
      .map((m) => `${b.canonicalKbId(m.kbId)}\0${m.page}`),
  );
  const sharedDependencies: S.ContextPackSharedDependency[] | undefined =
    sharedEntries.length
      ? sharedEntries.map((entry) => ({
          ...entry,
          included: Boolean(
            entry.included &&
            packedKeys.has(`${b.canonicalKbId(entry.kbId)}\0${entry.page}`),
          ),
        }))
      : undefined;
  return {
    packedMarkdown: cur,
    ...(selected
      ? {
          scenario: selected,
          ...(activeChain ? { activeChain } : {}),
          ...(excludedChains ? { excludedChains } : {}),
          ...(activeControls ? { activeControls } : {}),
          ...(sharedDependencies ? { sharedDependencies } : {}),
          verificationProtocol: DEFAULT_VERIFICATION_PROTOCOL,
        }
      : hints.scenarios?.length
        ? { scenarios: hints.scenarios }
        : {}),
    budget: { maxTokens, usedTokens: est(cur), truncated },
    matchedPages,
    neighborPages,
    citations,
    warnings,
  };
}
