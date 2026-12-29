import { stat } from "node:fs/promises";
import path from "node:path";
import * as C from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { CliError } from "./args.js";
const EXCL = new Set(["index.md", "log.md", "INSTRUCTIONS.md"]);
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
const isRawPath = (p: string) =>
  p.replaceAll("\\", "/").replace(/^\/+/u, "").toLowerCase().startsWith("raw/");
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
async function loadBundle(dir: string) {
  const rootDir = path.resolve(dir);
  const info = await stat(rootDir).catch(() => {
    throw new CliError(`Local OKF directory not found: ${rootDir}`);
  });
  if (!info.isDirectory())
    throw new CliError(`Local OKF path is not a directory: ${rootDir}`);
  const st = new C.FsOkfStorage(rootDir);
  const name = path.basename(rootDir) || "local";
  const graph = await C.buildGraphFromStorage(st, { rootName: name });
  const pages = [];
  const units: C.WikiSearchUnit[] = [];
  const firstUnitByPage = new Map<string, C.WikiSearchUnit>();
  for (const n of graph.nodes) {
    const rel = `${n.id}.md`;
    const status = n.status?.toLowerCase();
    if (
      !n.body.trim() ||
      rel.includes("node_modules/") ||
      EXCL.has(path.posix.basename(rel))
    )
      continue;
    if (!C.isCurrentOkfStatus(n.status) && !C.isDemotedOkfStatus(status))
      continue;
    const raw = await st.read(`/${rel}`);
    const f = C.parseFrontmatterFields(raw) ?? {};
    const srcs = uniq([
      ...C.readTags(f.sources, true),
      ...C.asRecArr(f.sources).map((x) => sf(x.resource) ?? ""),
    ]);
    const sp = uniq(srcs.map(np));
    const trust: S.CitationTrustStatus = n.isStale
      ? "stale"
      : n.trustTier !== "unverified"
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
    pages.push({
      n,
      rel,
      raw,
      f,
      srcs,
      sp,
      trust,
      edges: new Map<string, Rel>(),
      contra: new Set<string>(),
    });
  }
  const byPath = new Map(pages.map((p) => [p.rel, p]));
  for (const e of graph.edges) {
    const s = byPath.get(`${e.source}.md`);
    const d = byPath.get(`${e.target}.md`);
    if (!s || !d || s === d) continue;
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
  return { rootDir, name, graph, pages, units, byPath, firstUnitByPage };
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
  const raw = isRawPath(u.page);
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
    : b.units.filter((u) => !isRawPath(u.page));
  if (!q || !activeUnits.length) return { results: [], total: 0, expandHops };
  const multOf = (u: C.WikiSearchUnit, s: number) => {
    const h = hints.filter(
      (x) => pm(np(u.page), x) || u.sourcePaths.some((p) => pm(p, x)),
    ).length;
    const withHints = h ? s * (1 + 0.35 * h) + 1.5 * h : s;
    const docMult = C.computeOkfDocumentMultiplier(
      u.page,
      u.noteType,
      u.status,
      isRawPath(u.page),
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
        const raw = isRawPath(eh.page);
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
) => scoreUnits(await loadBundle(dir), o);
function pickSecs(p: Page, pref: readonly string[], isFile: boolean) {
  const secs = C.parseMarkdownSections(p.raw);
  const byA = new Map(secs.map((s) => [lc(s.anchor), s]));
  const h2 = secs.filter(
    (s) => s.depth === 2 && !BOILER.test(s.heading.trim()),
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
export async function packLocalOkfContext(
  dir: string,
  o: {
    query?: string;
    activeFiles?: readonly string[];
    gitDiff?: string;
    maxTokens?: number;
    maxPages?: number;
    includeNeighbors?: boolean;
    includeProvenance?: boolean;
  } = {},
) {
  const maxTokens = o.maxTokens ?? 8_000;
  const incNb = o.includeNeighbors ?? true;
  const incPr = o.includeProvenance ?? true;
  const b = await loadBundle(dir);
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
  type Cand = [Page, "file_match" | "search_match", number, string[]];
  const cands = new Map<string, Cand>();
  for (const p of tgts.length ? b.pages : []) {
    const m = tgts.filter(
      (t) => pm(np(p.rel), t) || p.sp.some((x) => pm(x, t)),
    );
    if (m.length)
      cands.set(p.rel, [
        p,
        "file_match",
        r6((100 + m.length * 10) * lm(p.n.status)),
        [],
      ]);
  }
  const tq = o.query?.trim() ?? "";
  const stems = tgts.slice(0, 10).map((t) => t.replace(/\.[^./]+$/u, ""));
  const effQ =
    tq ||
    [...stems, added.join(" ").slice(0, 400)].filter(Boolean).join(" ").trim();
  if (effQ && b.pages.length) {
    const hits = scoreUnits(b, {
      query: effQ,
      paths: tgts,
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
  const ranked = [...cands.values()]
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
      if (!nPage || ranked.some((r) => r[0] === nPage)) continue;
      const bw = ew(rel);
      const x = nbMap.get(k) ?? [0, rel, 0];
      x[0] = r6(x[0] + bw * lm(nPage.n.status));
      if (bw > x[2]) [x[1], x[2]] = [rel, bw];
      nbMap.set(k, x);
    }
  }
  cur = `# OKF Local Context Pack (${b.name})${tq ? `\n- Query: ${tq}` : ""}${tgts.length ? `\n- Active files: ${tgts.slice(0, 10).join(", ")}` : ""}`;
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
  let ci = 1;
  const seenC = new Set<string>();
  for (const [p, reason, score, pref] of ranked) {
    if (truncated) break;
    const st = p.n.status?.toLowerCase();
    const sup = p.n.supersededBy ? `${p.n.supersededBy}.md` : undefined;
    if (p.trust === "stale")
      warn(
        `[stale] ${p.rel}: stale_after (${sf(p.f.stale_after)}) has passed.`,
      );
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
      kbId: "local",
      kbName: b.name,
      page: p.rel,
      title: p.n.title,
      trustStatus: p.trust,
    };
    for (const s of pickSecs(p, pref, reason === "file_match")) {
      const r = append(s.raw, true);
      if (r) {
        sections.push(s.anchor);
        citations.push({
          index: ci++,
          ...base,
          section: s.anchor,
          heading: s.heading || undefined,
          ref: `${p.rel}#${s.anchor}`,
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
        kbId: "local",
        page: p.rel,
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
  return {
    packedMarkdown: cur,
    budget: { maxTokens, usedTokens: est(cur), truncated },
    matchedPages,
    neighborPages,
    citations,
    warnings,
  };
}
