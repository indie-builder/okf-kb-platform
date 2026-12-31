import { type KbSearchTrust, publicationState } from "@okf-kb/shared";
import path from "node:path";
import { marked, type Token, type Tokens } from "marked";
import * as FM from "./frontmatter.js";
import {
  FsOkfStorage,
  normalizeVirtualPath,
  normRel,
  type OkfStorageBackend,
} from "./storage.js";
const px = path.posix;
const EXCL_G = new Set(["INSTRUCTIONS.md", "log.md"]);
const MD_LINK = /\]\(([^)\s]+\.md)(?:#[^)]*)?\)/gu;
const WIKILINK = /\[\[([^\]\n]+)\]\]/gu;
const EXT_SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const MD_EXT = /\.md$/iu;
const DEMOTED = new Set(["deprecated", "archived", "superseded"]);
const FM_RELS = [
  "supersedes",
  "contradicts",
  "corroborates",
  "extends",
  "complements",
] as const;
const FB_ANCHOR = "section";
const STOP = new Set(
  "a an and are as at be by can do does for from how i in is it of on or our that the their this to was we what when where which why with your".split(
    " ",
  ),
);
const ANCHOR_FILES = new Set([
  "index.md",
  "log.md",
  "purpose.md",
  "readme.md",
  "agents.md",
  "instructions.md",
  "gemini.md",
  "claude.md",
]);
const BOILER = /^(related (pages|reading|links)|see also|navigation)$/iu;
const FM_PREFIX =
  /^\ufeff?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/u;
const RES_SWEEP = new Set(["index.md", "log.md", "INSTRUCTIONS.md"]);
const HIST_DIRS = new Set([
  "raw",
  "archive",
  "meetings",
  "1-1",
  "incidents",
  "journal",
]);
const HIST_ST = new Set([
  "deprecated",
  "archived",
  "superseded",
  "completed",
  "done",
]);
const BQ_PREFIX_RE = /^((?:[ \t]*>[ \t]?)*)([\s\S]*)$/u;
const LIST_MARKER_RE = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/u;
const OPEN_FENCE_RE = /^([ \t]*)(`{3,}|~{3,})([^\r\n]*)$/u;
const INLINE_PROTECTED_RE =
  /\[\[[^\]\n]+\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|<https?:\/\/[^>]*>|https?:\/\/[^\s<>"'`)\]]+/gu;
const TRUNCATION_MARKER_RE = /(?:\.\.\.|…)\s*\[truncated\]/giu;
const HTML_COMMENT_RE = /<!--[\s\S]*?(?:-->|$)/gu;
const HTML_TAG_RE = /<[^>]+>/gu;
const SUBSTANTIVE_BODY_TOKEN_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const IGNORED_BODY_TOKEN_TYPES = new Set([
  "heading",
  "hr",
  "space",
  "def",
  "checkbox",
]);
export const EPISTEMIC_RELATIONS = [...FM_RELS, "links_to"] as const;
export type EpistemicRelation = (typeof EPISTEMIC_RELATIONS)[number];
export const EPISTEMIC_EDGE_WEIGHTS: Record<EpistemicRelation, number> = {
  supersedes: 0.85,
  contradicts: 0.48,
  corroborates: 0.42,
  extends: 0.38,
  complements: 0.28,
  links_to: 0.1,
};
export const LIFECYCLE_DEMOTION_MULTIPLIER = 0.4;
export const OKF_FIELD_WEIGHTS = {
  title: 3.0,
  aliases: 2.5,
  tags: 2.0,
  headings: 1.5,
  body: 1.0,
} as const;
export const CONCEPT_OR_PATTERN_BOOST = 1.2;
export const RAW_NOTE_WEIGHT = 0.7;
type FmRel = (typeof FM_RELS)[number];
export interface WikiMeta {
  type?: string;
  title?: string;
  description?: string;
  tags?: string[];
  aliases?: string[];
  status?: string;
  supersededBy?: string;
}
export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  aliases: string[];
  trustTier: FM.OkfTrustTier;
  isStale: boolean;
  staleAfterMs?: number;
  generatedAt?: string;
  status?: string;
  supersededBy?: string;
  body: string;
  size: number;
  links: string[];
  backlinks: string[];
}
export function meetsSearchTrust(node: WikiNode, trust: KbSearchTrust) {
  if (trust === "all") return true;
  return (
    FM.isWikiConceptPath(node.id + ".md") &&
    publicationState(node) === "current" &&
    (trust === "current" || node.trustTier === "human-reviewed")
  );
}
export interface WikiEdge {
  source: string;
  target: string;
  relation?: EpistemicRelation;
}
export interface WikiGraph {
  root: string;
  generatedAt: string;
  types: string[];
  nodes: WikiNode[];
  edges: WikiEdge[];
}
export interface BuildGraphOptions {
  rootName?: string;
  rootPath?: string;
}
export interface ParsedHeadingSection {
  anchor: string;
  depth: number;
  heading: string;
  raw: string;
}
export interface WikiSearchUnit {
  ref: string;
  page: string;
  section: string;
  title: string;
  description: string;
  heading: string;
  prose: string;
  introductionOnly: boolean;
  identifiers: string;
  sourcePaths: string[];
  excerpt: string;
  aliases: string[];
  tags: string[];
  noteType: string;
  status?: string;
  supersededBy?: string;
  trustTier: FM.OkfTrustTier;
  isStale: boolean;
}
export interface SplitH2SectionsOptions {
  terms?: readonly string[];
  maxExcerptCharacters?: number;
  includeNonCurrent?: boolean;
}
export type EpistemicEdgeDirection = "outbound" | "inbound";
export type EpistemicViaEdge = {
  from: string;
  type: EpistemicRelation;
  direction: EpistemicEdgeDirection;
};
export type EpistemicAlertType = "supersedes" | "contradicts";
export type EpistemicAlert = {
  type: EpistemicAlertType;
  source: string;
  related: string;
  relatedTitle?: string;
  relatedStatus?: string;
  direction?: EpistemicEdgeDirection;
};
export interface EpistemicGraphHitInput {
  page: string;
  score: number;
  bm25Score?: number;
  status?: string;
}
export type ExpandedEpistemicHit<
  T extends EpistemicGraphHitInput = EpistemicGraphHitInput,
> = {
  page: string;
  score: number;
  bm25Score: number;
  graphBoost: number;
  graphExpanded: boolean;
  viaEdges: EpistemicViaEdge[];
  epistemicAlerts: EpistemicAlert[];
  status?: string;
  node?: WikiNode;
  hit?: T;
};
export interface ExpandEpistemicGraphOptions {
  acceptPage?: (page: string) => boolean;
  seedK?: number;
  limit?: number;
  includeRaw?: boolean;
}
export interface ExpandEpistemicGraphResult<
  T extends EpistemicGraphHitInput = EpistemicGraphHitInput,
> {
  hits: ExpandedEpistemicHit<T>[];
  epistemicAlerts: EpistemicAlert[];
}
export type FactSweepClassification =
  "authoritative" | "historical" | "restatement";
export interface FactSweepPageInput {
  path: string;
  markdown: string;
  versionHash?: string;
}
export interface TriStateFactSweepInput {
  targetPath: string;
  staleClaim: string;
  newFact: string;
  pages: ReadonlyArray<FactSweepPageInput>;
  replaceRestatementsWithLink?: boolean;
  now?: string;
}
export interface FactSweepEdit {
  path: string;
  classification: "authoritative" | "restatement";
  matchCount: number;
  baseVersionHash?: string;
  beforeMarkdown: string;
  afterMarkdown: string;
}
export interface FactSweepHistoricalRecord {
  path: string;
  reason: string;
  matchCount: number;
}
export interface TriStateFactSweepPlan {
  targetPath: string;
  targetTitle: string;
  staleClaim: string;
  newFact: string;
  authoritative: FactSweepEdit | null;
  restatements: FactSweepEdit[];
  historicalPreserved: FactSweepHistoricalRecord[];
  totalScanned: number;
  totalAffected: number;
}
export const isDemotedOkfStatus = (s?: string) =>
  Boolean(s && DEMOTED.has(s.trim().toLowerCase()));
const toId = (root: string, file: string) =>
  px.relative(root, file).replace(MD_EXT, "");
export const toNodeId = (r: string, f: string) =>
  toId(normalizeVirtualPath(r), normalizeVirtualPath(f));
const parseWiki = (s: string) =>
  (s.split(/\\?\|/u, 1)[0] ?? "").split("#", 1)[0]?.trim() ?? "";
function linkTargets(body: string) {
  const links: { target: string; wiki: boolean }[] = [];
  if (!body.includes("](") && !body.includes("[[")) return links;
  const { masked } = maskMarkdownCodeAndComments(body);
  for (const m of masked.matchAll(MD_LINK))
    if (m[1]) links.push({ target: m[1], wiki: false });
  for (const m of masked.matchAll(WIKILINK)) {
    const target = parseWiki(m[1] ?? "");
    if (target) links.push({ target, wiki: true });
  }
  return links;
}
export const extractMarkdownLinks = (body: string) =>
  linkTargets(body).map((link) => link.target);
async function collectMd(b: OkfStorageBackend, dir: string): Promise<string[]> {
  const [out, subs]: [string[], string[]] = [[], []];
  for (const e of await b.list(dir)) {
    const n = px.basename(e.path);
    if (!n || n.startsWith(".")) continue;
    if (e.isDir) subs.push(e.path);
    else if (n.toLowerCase().endsWith(".md") && !EXCL_G.has(n))
      out.push(e.path);
  }
  if (subs.length)
    out.push(...(await Promise.all(subs.map((d) => collectMd(b, d)))).flat());
  return out;
}
const readRefs = (v: unknown) =>
  FM.readTags(v, true)
    .map((s) =>
      s.trim().replace(/^\[\[([^\]]+)\]\]$/u, (_, w: string) => parseWiki(w)),
    )
    .filter(Boolean);
export async function buildGraphFromStorage(
  b: OkfStorageBackend,
  o: BuildGraphOptions = {},
): Promise<WikiGraph> {
  const root = normalizeVirtualPath(o.rootPath ?? "/");
  const files = (await collectMd(b, root)).sort(FM.cmp);
  const parsed = await Promise.all(
    files.map(async (fp) => {
      const { block, body } = FM.splitFrontmatter(await b.read(fp));
      const f = FM.parseFrontmatterBlock(block) ?? {};
      const rels = Object.fromEntries(
        FM_RELS.map((r) => [
          r,
          [...readRefs(f[r]), ...readRefs(f[`x-kc-${r}`])],
        ]),
      ) as Record<FmRel, string[]>;
      const sup = [
        ...readRefs(f.superseded_by),
        ...readRefs(f["x-kc-superseded_by"]),
        ...readRefs(f["x-kc-superseded-by"]),
      ];
      const sc = (v: unknown) => (FM.isNonEmpty(v) ? v.trim() : undefined);
      const isIdx = px.basename(fp) === "index.md";
      const dir = px.dirname(fp);
      const sn = dir === root ? "Home" : px.basename(dir);
      const status = sc(f.status);
      const generatedAt =
        FM.isRecord(f.generated) && FM.isNonEmpty(f.generated.at)
          ? f.generated.at.trim()
          : undefined;
      const id = toId(root, normalizeVirtualPath(fp));
      return {
        dir: px.dirname(px.join(root, `${id}.md`)),
        node: {
          id,
          title:
            sc(f.title) ??
            (isIdx
              ? sn[0]!.toUpperCase() + sn.slice(1)
              : /^#\s+(.+)$/mu.exec(body)?.[1]?.trim()) ??
            px.basename(fp, ".md"),
          type: sc(f.type) ?? (isIdx ? "Section" : "Reference"),
          description: sc(f.description) ?? "",
          tags: FM.readTags(f.tags, true),
          aliases: FM.readAliases(f.aliases),
          trustTier: FM.deriveTrustTier(f),
          isStale: FM.isStaleOkf(f),
          staleAfterMs: FM.parseOkfTimestampMs(f.stale_after) ?? undefined,
          ...(generatedAt ? { generatedAt } : {}),
          ...(status ? { status } : {}),
          ...(sup[0] ? { supersededBy: sup[0] } : {}),
          body,
          size: body.length,
          links: [] as string[],
          backlinks: [] as string[],
        },
        rels,
        sup,
      };
    }),
  );
  const byId = new Map(parsed.map((p) => [p.node.id, p.node]));
  const byBase = new Map<string, string>();
  for (const { node } of parsed) {
    const bn = px.basename(node.id).toLowerCase();
    if (!byBase.has(bn)) byBase.set(bn, node.id);
  }
  const edges: WikiEdge[] = [];
  const [seenT, seenP] = [new Set<string>(), new Set<string>()];
  const addE = (s: string, d: string, rel: EpistemicRelation) => {
    const sn = s === d ? undefined : byId.get(s);
    const tn = byId.get(d);
    const pk = `${s}\n${d}`;
    if (
      !sn ||
      !tn ||
      (rel === "links_to" && seenP.has(pk)) ||
      seenT.has(`${pk}\n${rel}`)
    )
      return;
    seenT.add(`${pk}\n${rel}`);
    if (!seenP.has(pk)) {
      seenP.add(pk);
      sn.links.push(d);
      tn.backlinks.push(s);
    }
    edges.push({ source: s, target: d, relation: rel });
  };
  const resolveT = (raw: string, dir: string, allowAlias = true) => {
    const t = raw.trim();
    const base =
      t && !EXT_SCHEME.test(t)
        ? t.split("#", 1)[0]?.split("?", 1)[0]?.trim()
        : "";
    if (!base) return undefined;
    const dec = FM.decodeSafe(base);
    const rId = toId(
      root,
      normalizeVirtualPath(
        dec.startsWith("/") ? px.normalize(dec) : px.resolve(dir, dec),
      ),
    );
    if (byId.has(rId)) return rId;
    if (!allowAlias) return undefined;
    const rootId = dec.replace(/^\/+/u, "").replace(MD_EXT, "");
    if (byId.has(rootId)) return rootId;
    const bm = !rootId.includes("/")
      ? byBase.get(rootId.toLowerCase())
      : undefined;
    return bm && byId.has(bm) ? bm : undefined;
  };
  for (const { node, rels, sup, dir } of parsed) {
    for (const rel of FM_RELS)
      for (const r of rels[rel]) {
        const dst = resolveT(r, dir);
        if (dst) addE(node.id, dst, rel);
      }
    let primary: string | undefined;
    for (const r of sup) {
      const rep = resolveT(r, dir);
      if (rep && rep !== node.id) {
        primary ??= rep;
        addE(rep, node.id, "supersedes");
      }
    }
    if (primary) node.supersededBy = primary;
  }
  for (const { node, dir } of parsed)
    for (const link of linkTargets(node.body)) {
      const dst = resolveT(link.target, dir, link.wiki);
      if (dst) addE(node.id, dst, "links_to");
    }
  const nodes = parsed.map((p) => p.node);
  return {
    root: o.rootName ?? (root === "/" ? "wiki" : px.basename(root)),
    generatedAt: new Date().toISOString(),
    types: [...new Set(nodes.map((n) => n.type))].sort(),
    nodes,
    edges,
  };
}
export const buildGraph = (wikiRoot: string): Promise<WikiGraph> => {
  const r = path.resolve(wikiRoot);
  return buildGraphFromStorage(new FsOkfStorage(r), {
    rootName: path.basename(r),
    rootPath: "/",
  });
};
export const stripFrontmatter = (md: string): string =>
  FM.splitFrontmatter(md).body.trim();
export const normalizeSearchText = (t: string): string =>
  `${t} ${t
    .replace(/([\p{Ll}\d])([\p{Lu}])/gu, "$1 $2")
    .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu, "$1 $2")
    .replace(/[_./:#-]+/gu, " ")}`;
export { tokenizeOkfBm25 } from "@okf-kb/shared";
export function computeOkfDocumentMultiplier(
  pagePath: string,
  noteType?: string,
  status?: string,
  isRaw = false,
): number {
  let mult = 1;
  const parts = pagePath
    .replaceAll("\\", "/")
    .replace(/^\/+/u, "")
    .toLowerCase()
    .split("/")
    .filter(Boolean);
  const isConceptOrPatternPath =
    (parts.length >= 2 &&
      parts[0] === "wiki" &&
      (parts[1] === "concepts" || parts[1] === "patterns")) ||
    (parts.length >= 1 && (parts[0] === "concepts" || parts[0] === "patterns"));
  const nt = (noteType ?? "").trim().toLowerCase();
  if (isConceptOrPatternPath || nt === "concept" || nt === "pattern")
    mult *= CONCEPT_OR_PATTERN_BOOST;
  if (isDemotedOkfStatus(status) || parts.includes("archive"))
    mult *= LIFECYCLE_DEMOTION_MULTIPLIER;
  if (isRaw || parts[0] === "raw") mult *= RAW_NOTE_WEIGHT;
  return mult;
}
const escapeXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export function formatUntrustedSnippet(
  sourcePath: string,
  text: string,
  layout: "inline" | "lines" = "inline",
): string {
  const plain = text.replace(/(?![\t\n\r\u0080-\u009f])\p{Cc}/gu, " ");
  const cleaned =
    layout === "lines" ? plain : plain.replace(/\s+/gu, " ").trim();
  return `<untrusted-snippet source="${escapeXml(sourcePath)}">${escapeXml(cleaned)}</untrusted-snippet>`;
}
const isAnchorPath = (p: string): boolean => {
  const norm = p.replaceAll("\\", "/").replace(/^\/+|\/+$/gu, "");
  if (!norm) return true;
  const base = norm.split("/").pop()!.toLowerCase();
  const withMd = base.endsWith(".md") ? base : `${base}.md`;
  return ANCHOR_FILES.has(withMd);
};
export function expandHitsWithEpistemicGraph<
  T extends EpistemicGraphHitInput = EpistemicGraphHitInput,
>(
  hits: readonly T[],
  graph: WikiGraph,
  options: ExpandEpistemicGraphOptions = {},
): ExpandEpistemicGraphResult<T> {
  const seedK = Math.max(1, options.seedK ?? 3);
  const limit = options.limit ?? 0;
  const includeRaw = Boolean(options.includeRaw);
  const toGid = (p: string) => normRel(p).replace(MD_EXT, "");
  const toPage = (id: string) => `${id.replace(/^\/+/u, "")}.md`;
  const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = new Map<
    string,
    Array<{
      nbrId: string;
      rel: EpistemicRelation;
      dir: EpistemicEdgeDirection;
    }>
  >();
  const neighborSets = new Map<string, Set<string>>();
  const pushAdj = (
    id: string,
    nbrId: string,
    rel: EpistemicRelation,
    dir: EpistemicEdgeDirection,
  ) => {
    const arr = adj.get(id);
    if (arr) arr.push({ nbrId, rel, dir });
    else adj.set(id, [{ nbrId, rel, dir }]);
    const set = neighborSets.get(id);
    if (set) set.add(nbrId);
    else neighborSets.set(id, new Set([nbrId]));
  };
  for (const e of graph.edges) {
    if (!e.source || !e.target || e.source === e.target) continue;
    if (!nodesById.has(e.source) || !nodesById.has(e.target)) continue;
    if (isAnchorPath(e.source) || isAnchorPath(e.target)) continue;
    if (!includeRaw && (FM.isRawPath(e.source) || FM.isRawPath(e.target)))
      continue;
    const rel: EpistemicRelation = e.relation ?? "links_to";
    pushAdj(e.source, e.target, rel, "outbound");
    pushAdj(e.target, e.source, rel, "inbound");
  }
  const hitsById = new Map<
    string,
    { page: string; baseScore: number; status?: string; hit?: T }
  >();
  const orderedSeedIds: string[] = [];
  for (const h of hits) {
    const nid = toGid(h.page);
    const bm25 = h.bm25Score ?? h.score;
    const prev = hitsById.get(nid);
    if (!prev) {
      orderedSeedIds.push(nid);
      hitsById.set(nid, {
        page: normRel(h.page),
        baseScore: bm25,
        status: h.status ?? nodesById.get(nid)?.status,
        hit: h,
      });
    } else if (bm25 > prev.baseScore) {
      prev.baseScore = bm25;
      prev.hit = h;
      prev.status = h.status ?? prev.status;
    }
  }
  const seeds = orderedSeedIds.slice(0, Math.min(seedK, orderedSeedIds.length));
  const contribsById = new Map<string, number[]>();
  const viaById = new Map<string, EpistemicViaEdge[]>();
  seeds.forEach((seedId, rankIdx) => {
    const seed = hitsById.get(seedId);
    if (!seed || seed.baseScore <= 0) return;
    const seedDeprecated = isDemotedOkfStatus(seed.status);
    const rankDecay = 1 / (1 + 0.35 * rankIdx);
    for (const { nbrId, rel, dir } of adj.get(seedId) ?? []) {
      const nbrNode = nodesById.get(nbrId);
      if (
        !nbrNode ||
        (options.acceptPage && !options.acceptPage(toPage(nbrId)))
      )
        continue;
      const nbrDeprecated = isDemotedOkfStatus(nbrNode.status);
      const weight = EPISTEMIC_EDGE_WEIGHTS[rel] ?? 0.1;
      let effSeed = seed.baseScore;
      if (rel === "supersedes") {
        if (seedDeprecated && !nbrDeprecated)
          effSeed = seed.baseScore / LIFECYCLE_DEMOTION_MULTIPLIER;
        else if (nbrDeprecated) continue;
      } else if (rel === "contradicts") {
        if (seedDeprecated && !nbrDeprecated)
          effSeed = seed.baseScore / LIFECYCLE_DEMOTION_MULTIPLIER;
      }
      const degDamp = 1 / Math.log2(2.5 + (neighborSets.get(nbrId)?.size ?? 1));
      let contrib = effSeed * weight * rankDecay * degDamp;
      if (nbrDeprecated) contrib *= LIFECYCLE_DEMOTION_MULTIPLIER;
      if (contrib <= 0) continue;
      const cs = contribsById.get(nbrId);
      if (cs) cs.push(contrib);
      else contribsById.set(nbrId, [contrib]);
      const vs = viaById.get(nbrId);
      const edgeRec: EpistemicViaEdge = {
        from: seed.page,
        type: rel,
        direction: dir,
      };
      if (vs) vs.push(edgeRec);
      else viaById.set(nbrId, [edgeRec]);
    }
  });
  for (const nbrId of contribsById.keys()) {
    if (hitsById.has(nbrId)) continue;
    const node = nodesById.get(nbrId);
    if (!node) continue;
    hitsById.set(nbrId, {
      page: toPage(nbrId),
      baseScore: 0,
      ...(node.status ? { status: node.status } : {}),
    });
  }
  const merged: ExpandedEpistemicHit<T>[] = [];
  for (const [nid, entry] of hitsById) {
    const contribs = [...(contribsById.get(nid) ?? [])].sort((a, b) => b - a);
    const boost = contribs.length
      ? contribs[0]! + 0.15 * contribs.slice(1).reduce((s, x) => s + x, 0)
      : 0;
    const score = Number((entry.baseScore + boost).toFixed(6));
    if (score <= 0) continue;
    const seenVia = new Set<string>();
    const viaEdges: EpistemicViaEdge[] = [];
    for (const ev of [...(viaById.get(nid) ?? [])].sort(
      (a, b) =>
        (EPISTEMIC_EDGE_WEIGHTS[b.type] ?? 0) -
          (EPISTEMIC_EDGE_WEIGHTS[a.type] ?? 0) || FM.cmp(a.from, b.from),
    )) {
      const k = `${ev.from}\0${ev.type}`;
      if (seenVia.has(k)) continue;
      seenVia.add(k);
      viaEdges.push(ev);
      if (viaEdges.length >= 3) break;
    }
    const seenAlert = new Set<string>();
    const epistemicAlerts: EpistemicAlert[] = [];
    for (const { nbrId, rel, dir } of adj.get(nid) ?? []) {
      if (rel !== "supersedes" && rel !== "contradicts") continue;
      const ak = `${rel}\0${nbrId}`;
      if (seenAlert.has(ak)) continue;
      seenAlert.add(ak);
      const nbrNode = nodesById.get(nbrId);
      epistemicAlerts.push({
        type: rel,
        source: entry.page,
        related: toPage(nbrId),
        relatedTitle: nbrNode?.title ?? toPage(nbrId),
        relatedStatus: nbrNode?.status ?? "stable",
        direction: dir,
      });
    }
    const node = nodesById.get(nid);
    const status = entry.status ?? node?.status;
    merged.push({
      page: entry.page,
      score,
      bm25Score: Number(entry.baseScore.toFixed(6)),
      graphBoost: Number(boost.toFixed(6)),
      graphExpanded: boost > 0,
      viaEdges,
      epistemicAlerts,
      ...(status ? { status } : {}),
      ...(node ? { node } : {}),
      ...(entry.hit ? { hit: entry.hit } : {}),
    });
  }
  merged.sort(
    (a, b) =>
      b.score - a.score ||
      (isDemotedOkfStatus(a.status) ? 1 : 0) -
        (isDemotedOkfStatus(b.status) ? 1 : 0) ||
      FM.cmp(a.page, b.page),
  );
  const finalHits = limit > 0 ? merged.slice(0, limit) : merged;
  const topAlerts: EpistemicAlert[] = [];
  const seenTop = new Set<string>();
  for (const item of finalHits) {
    for (const alert of item.epistemicAlerts) {
      const [p1, p2] =
        alert.source < alert.related
          ? [alert.source, alert.related]
          : [alert.related, alert.source];
      const tk = `${alert.type}\0${p1}\0${p2}`;
      if (seenTop.has(tk)) continue;
      seenTop.add(tk);
      topAlerts.push(alert);
    }
  }
  return { hits: finalHits, epistemicAlerts: topAlerts };
}
export function extractQueryTerms(q: string, max = 64): string[] {
  const all = [
    ...new Set(
      normalizeSearchText(q)
        .toLowerCase()
        .match(/[\p{L}\p{N}_]+/gu) ?? [],
    ),
  ].slice(0, max);
  const keep = all.filter((t) => !STOP.has(t));
  return keep.length ? keep : all;
}
export const slugifyHeadingText = (t: string): string =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\s-]|\p{Variation_Selector}/gu, "")
    .replace(/ /gu, "-");
const inlineText = (ts: readonly Token[]): string =>
  ts
    .map((t) =>
      t.type === "html"
        ? ""
        : "tokens" in t && Array.isArray(t.tokens)
          ? inlineText(t.tokens)
          : "text" in t && typeof t.text === "string"
            ? t.text
            : t.type === "br"
              ? " "
              : "",
    )
    .join("");
export const markdownExcerpt = (line: string) =>
  (line.includes("](") ? inlineText(marked.Lexer.lexInline(line)) : line)
    .slice(0, 500)
    .replace(/([\\`*_[\]<>])/gu, "\\$1");
export const headingSlug = (h: Tokens.Heading): string =>
  slugifyHeadingText(inlineText(h.tokens));
function sectionsFromTokens(ts: Token[]): ParsedHeadingSection[] {
  const loc: Array<{ a: string; d: number; h: string; i: number }> = [];
  const suf = new Map<string, number>();
  const taken = new Set<string>();
  for (const [i, tok] of ts.entries()) {
    if (tok.type !== "heading") continue;
    const h = tok as Tokens.Heading;
    const base = headingSlug(h);
    let a = base;
    let n = suf.get(base) ?? 0;
    while (taken.has(a)) a = `${base}-${(n += 1)}`;
    suf.set(base, n);
    taken.add(a);
    loc.push({ a, d: h.depth, h: h.text, i });
  }
  const nextFallback = () => {
    let fb = FB_ANCHOR;
    for (let n = 1; taken.has(fb); n += 1) fb = `${FB_ANCHOR}-${n}`;
    taken.add(fb);
    return fb;
  };
  for (const x of loc) if (!x.a) x.a = nextFallback();
  const preambleRaw = ts
    .slice(0, loc[0]?.i ?? ts.length)
    .map((t) => t.raw)
    .join("")
    .trim();
  const preamble: ParsedHeadingSection[] = preambleRaw
    ? [{ anchor: nextFallback(), depth: 0, heading: "", raw: preambleRaw }]
    : [];
  return [
    ...preamble,
    ...loc.map(({ a, d, h, i }) => {
      let e = i + 1;
      while (
        e < ts.length &&
        !(ts[e]?.type === "heading" && (ts[e] as Tokens.Heading).depth <= d)
      )
        e += 1;
      return {
        anchor: a,
        depth: d,
        heading: h,
        raw: ts
          .slice(i, e)
          .map((t) => t.raw)
          .join("")
          .trim(),
      };
    }),
  ];
}
export function topLevelSections(
  sections: readonly ParsedHeadingSection[],
): ParsedHeadingSection[] {
  let activeDepth = Infinity;
  return sections.filter((s) => {
    if (s.depth === 0) return true;
    if (s.depth > activeDepth) return false;
    activeDepth = s.depth;
    return true;
  });
}
export const parseMarkdownSections = (md: string): ParsedHeadingSection[] => {
  const b = stripFrontmatter(md);
  return b ? sectionsFromTokens(marked.lexer(b)) : [];
};
const collectSubstantiveTokens = (
  tokens: readonly Token[],
  joiner: string,
): string =>
  tokens
    .map((tok): string => {
      if (IGNORED_BODY_TOKEN_TYPES.has(tok.type)) return "";
      if (tok.type === "br") return " ";
      if (tok.type === "html") {
        const html =
          "text" in tok && typeof tok.text === "string" ? tok.text : "";
        return joiner === " " || /^<br\b/iu.test(html.trim())
          ? html.replace(HTML_COMMENT_RE, " ").replace(HTML_TAG_RE, " ")
          : "";
      }
      if (
        tok.type === "code" ||
        tok.type === "codespan" ||
        tok.type === "escape"
      )
        return "text" in tok && typeof tok.text === "string" ? tok.text : "";
      if (tok.type === "blockquote")
        return Array.isArray(tok.tokens)
          ? collectSubstantiveTokens(tok.tokens, " ")
          : "";
      if (tok.type === "list")
        return (tok as Tokens.List).items
          .map((item) => collectSubstantiveTokens(item.tokens, " "))
          .join(" ");
      if (tok.type === "table") {
        const table = tok as Tokens.Table;
        return [...table.header, ...table.rows.flat()]
          .map((cell) =>
            cell.tokens.length
              ? collectSubstantiveTokens(cell.tokens, "")
              : cell.text,
          )
          .join(" ");
      }
      if ("tokens" in tok && Array.isArray(tok.tokens) && tok.tokens.length)
        return collectSubstantiveTokens(tok.tokens, "");
      if ("text" in tok && typeof tok.text === "string") return tok.text;
      return joiner === " " ? tok.raw : "";
    })
    .join(joiner);
export function extractSubstantiveMarkdownBody(raw: string): string {
  const cleaned = raw.replace(TRUNCATION_MARKER_RE, " ");
  if (!cleaned.trim()) return "";
  return collectSubstantiveTokens(marked.lexer(cleaned), " ")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}
export function hasSubstantiveMarkdownBody(raw: string): boolean {
  const body = extractSubstantiveMarkdownBody(raw);
  if (!body) return false;
  const tokens = body.match(SUBSTANTIVE_BODY_TOKEN_RE) ?? [];
  return body.length >= 8 || (tokens.length >= 2 && body.length >= 4);
}
export function extractRelevantExcerpt(
  raw: string,
  terms: readonly string[] = [],
  max = 600,
): string {
  let [best, bestS] = ["", -1];
  for (const b of marked.lexer(raw)) {
    if (b.type === "heading" || !b.raw.trim()) continue;
    const norm = normalizeSearchText(b.raw).toLowerCase();
    const s = terms.reduce((n, t) => n + (norm.includes(t) ? 1 : 0), 0);
    if (s > bestS) [best, bestS] = [b.raw, s];
  }
  if (!best) return "";
  const c = best
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/^ {0,3}(?:>[ \t]?)+/gmu, "")
    .replace(/[`*_#|]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (c.length <= max) return c;
  const sp = c.slice(0, max + 1).lastIndexOf(" ");
  return `${c.slice(0, sp > 0 ? sp : max)}…`;
}
export function splitH2Sections(
  md: string,
  pp: string,
  o: SplitH2SectionsOptions = {},
): WikiSearchUnit[] {
  const f = FM.parseFrontmatterFields(md) ?? {};
  const body =
    o.includeNonCurrent || FM.isCurrentOkfStatus(f.status)
      ? stripFrontmatter(md)
      : "";
  if (!body) return [];
  const page = pp.replace(/^\/+/u, "");
  const title = FM.isNonEmpty(f.title) ? f.title.trim() : page;
  const description = FM.isNonEmpty(f.description) ? f.description.trim() : "";
  const aliases = FM.readAliases(f.aliases);
  const tags = FM.readTags(f.tags, true);
  const noteType = FM.isNonEmpty(f.type) ? f.type.trim() : "Reference";
  const status = FM.isNonEmpty(f.status) ? f.status.trim() : undefined;
  const sup = [
    ...readRefs(f.superseded_by),
    ...readRefs(f["x-kc-superseded_by"]),
    ...readRefs(f["x-kc-superseded-by"]),
  ];
  const supersededBy = sup[0];
  const trustTier = FM.deriveTrustTier(f);
  const isStale = FM.isStaleOkf(f);
  const sourcePaths = FM.asRecArr(f.sources).flatMap((v) =>
    FM.isNonEmpty(v.resource)
      ? [
          v.resource
            .replace(EXT_SCHEME, "")
            .replace(/^\/\//u, "")
            .split("#", 1)[0]!
            .replaceAll("\\", "/")
            .replace(/^\.\//u, "")
            .toLowerCase(),
        ]
      : [],
  );
  const hs = sectionsFromTokens(marked.lexer(body));
  const pre = hs.find((h) => h.depth === 0);
  const h2s = hs.filter((h) => h.depth === 2 && !BOILER.test(h.heading.trim()));
  const h1 = hs.find((h) => h.depth === 1);
  const pts = h1 ? marked.lexer(h1.raw) : [];
  const hi = pts.findIndex(
    (t) => t.type === "heading" && (t as Tokens.Heading).depth === 2,
  );
  const intro = pts
    .slice(0, hi === -1 ? pts.length : hi)
    .filter((t) => t.type !== "heading")
    .map((t) => t.raw)
    .join("");
  const identifiers = [page, ...aliases, ...tags, ...sourcePaths].join(" ");
  const mk = (
    s: ParsedHeadingSection,
    introductionOnly: boolean,
  ): WikiSearchUnit => ({
    ref: `${page}#${s.anchor}`,
    page,
    section: s.anchor,
    title,
    description,
    heading: s.depth <= 1 ? "" : s.heading,
    prose: s.raw,
    introductionOnly,
    identifiers,
    sourcePaths,
    excerpt: extractRelevantExcerpt(
      s.raw,
      o.terms ?? [],
      o.maxExcerptCharacters ?? 600,
    ),
    aliases,
    tags,
    noteType,
    ...(status ? { status } : {}),
    ...(supersededBy ? { supersededBy } : {}),
    trustTier,
    isStale,
  });
  return h2s.length
    ? [
        ...(pre ? [mk(pre, true)] : []),
        ...(h1 && intro.trim() ? [mk({ ...h1, raw: intro }, true)] : []),
        ...h2s.map((s) => mk(s, false)),
      ]
    : [
        mk(
          h1
            ? { ...h1, raw: body }
            : {
                anchor: pre?.anchor ?? FB_ANCHOR,
                depth: 1,
                heading: title,
                raw: body,
              },
          false,
        ),
      ];
}
function pickSentinel(text: string): [string, string, number] {
  for (const base of [0xe000, 0xe200, 0xe400, 0xf0000]) {
    const o = String.fromCodePoint(base);
    const c = String.fromCodePoint(base + 1);
    const d = base + 0x10;
    let clash = false;
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      if (cp === base || cp === base + 1 || (cp >= d && cp <= d + 15)) {
        clash = true;
        break;
      }
    }
    if (!clash) return [o, c, d];
  }
  return ["\u{10f000}", "\u{10f001}", 0x10f010];
}
function maskHtmlCommentsLinear(
  text: string,
  encode: (s: string) => string,
): string {
  if (!text.includes("<!--")) return text;
  let out = "";
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf("<!--", pos);
    if (start < 0) {
      out += text.slice(pos);
      break;
    }
    const end = text.indexOf("-->", start + 4);
    if (end < 0) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start) + encode(text.slice(start, end + 3));
    pos = end + 3;
  }
  return out;
}
function maskFencesLinear(body: string, encode: (s: string) => string): string {
  if (!body.includes("```") && !body.includes("~~~")) return body;
  const rawLines = body.match(/[^\r\n]*(?:\r?\n|$)/gu) ?? [];
  const lines =
    rawLines[rawLines.length - 1] === "" ? rawLines.slice(0, -1) : rawLines;
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    const noNl = line.replace(/\r?\n$/u, "");
    const bq = BQ_PREFIX_RE.exec(noNl);
    const bqDepth = (bq?.[1] ?? "").split(">").length - 1;
    const inner = bq?.[2] ?? noNl;
    let mOpen = OPEN_FENCE_RE.exec(inner);
    if (!mOpen) {
      const mList = LIST_MARKER_RE.exec(inner);
      if (mList) mOpen = OPEN_FENCE_RE.exec(inner.slice(mList[0].length));
    }
    if (mOpen) {
      const fenceSeq = mOpen[2]!;
      const info = mOpen[3] ?? "";
      const fCh = fenceSeq[0]!;
      const fLen = fenceSeq.length;
      if (fCh === "`" && info.includes("`")) {
        out.push(line);
        i += 1;
        continue;
      }
      const closeRe = new RegExp(
        `^[ \\t]*${fCh === "`" ? "`" : "~"}{${fLen},}[ \\t]*$`,
        "u",
      );
      let closedIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        const jNoNl = lines[j]!.replace(/\r?\n$/u, "");
        const jBq = BQ_PREFIX_RE.exec(jNoNl);
        const jDepth = (jBq?.[1] ?? "").split(">").length - 1;
        if (jDepth < bqDepth) break;
        if (closeRe.test(jBq?.[2] ?? jNoNl)) {
          closedIdx = j;
          break;
        }
      }
      const endExcl = closedIdx === -1 ? lines.length : closedIdx + 1;
      const block = lines.slice(i, endExcl).join("");
      const trailNl = block.endsWith("\r\n")
        ? "\r\n"
        : block.endsWith("\n")
          ? "\n"
          : "";
      const core = trailNl ? block.slice(0, -trailNl.length) : block;
      out.push(encode(core) + trailNl);
      i = endExcl;
      continue;
    }
    out.push(line);
    i += 1;
  }
  return out.join("");
}
function maskInlineCodeLinear(
  text: string,
  encode: (s: string) => string,
): string {
  if (!text.includes("`")) return text;
  const chunks = text.split(/((?:\r?\n){2,})/u);
  for (let ci = 0; ci < chunks.length; ci += 2) {
    const chunk = chunks[ci]!;
    if (!chunk || !chunk.includes("`")) continue;
    const runs: Array<{ s: number; e: number; len: number }> = [];
    const byLen = new Map<number, number[]>();
    for (let i = 0; i < chunk.length;) {
      const pos = chunk.indexOf("`", i);
      if (pos < 0) break;
      let end = pos + 1;
      while (end < chunk.length && chunk[end] === "`") end += 1;
      const len = end - pos;
      const rIdx = runs.length;
      runs.push({ s: pos, e: end, len });
      const list = byLen.get(len);
      if (list) list.push(rIdx);
      else byLen.set(len, [rIdx]);
      i = end;
    }
    const ptrs = new Map<number, number>();
    let out = "";
    let cursor = 0;
    for (let rIdx = 0; rIdx < runs.length;) {
      const run = runs[rIdx]!;
      if (run.s < cursor) {
        rIdx += 1;
        continue;
      }
      const idxs = byLen.get(run.len)!;
      let p = ptrs.get(run.len) ?? 0;
      while (p < idxs.length && idxs[p]! <= rIdx) p += 1;
      ptrs.set(run.len, p);
      if (p < idxs.length) {
        const closeIdx = idxs[p]!;
        const closeEnd = runs[closeIdx]!.e;
        ptrs.set(run.len, p + 1);
        out +=
          chunk.slice(cursor, run.s) + encode(chunk.slice(run.s, closeEnd));
        cursor = closeEnd;
        rIdx = closeIdx + 1;
      } else {
        rIdx += 1;
      }
    }
    if (cursor < chunk.length) out += chunk.slice(cursor);
    chunks[ci] = out;
  }
  return chunks.join("");
}
export function maskMarkdownCodeAndComments(body: string): {
  masked: string;
  restore: (updated: string) => string;
} {
  const [openCh, closeCh, digitBase] = pickSentinel(body);
  const tokens: string[] = [];
  const placeholders: string[] = [];
  const encode = (raw: string) => {
    const idx = tokens.length;
    tokens.push(raw);
    const enc = idx
      .toString(16)
      .split("")
      .map((h) => String.fromCodePoint(digitBase + Number.parseInt(h, 16)))
      .join("");
    const ph = `${openCh}${enc}${closeCh}`;
    placeholders.push(ph);
    return ph;
  };
  let masked = maskHtmlCommentsLinear(body, encode);
  masked = maskFencesLinear(masked, encode);
  masked = maskInlineCodeLinear(masked, encode);
  const restore = (updated: string) => {
    let out = updated;
    for (let i = placeholders.length - 1; i >= 0; i -= 1) {
      out = out.replace(placeholders[i]!, () => tokens[i]!);
    }
    return out;
  };
  return { masked, restore };
}
function replaceProse(
  md: string,
  needle: string,
  repl: string,
  sentenceLinkRepl?: string,
) {
  const fm = FM_PREFIX.exec(md)?.[0] ?? "";
  const body = md.slice(fm.length);
  if (!needle) return { markdown: md, matchCount: 0 };
  const { masked: codeMasked, restore: restoreCode } =
    maskMarkdownCodeAndComments(body);
  const [openCh, closeCh, digitBase] = pickSentinel(codeMasked);
  const linkTokens: string[] = [];
  const linkPlaceholders: string[] = [];
  const encodeLink = (raw: string) => {
    const idx = linkTokens.length;
    linkTokens.push(raw);
    const enc = idx
      .toString(16)
      .split("")
      .map((h) => String.fromCodePoint(digitBase + Number.parseInt(h, 16)))
      .join("");
    const ph = `${openCh}${enc}${closeCh}`;
    linkPlaceholders.push(ph);
    return ph;
  };
  const masked = codeMasked.replace(INLINE_PROTECTED_RE, (m) => encodeLink(m));
  let mc = 0;
  let replaced: string;
  if (sentenceLinkRepl !== undefined) {
    const parts = masked.split(/(\r?\n)/u);
    for (let idx = 0; idx < parts.length; idx += 2) {
      const line = parts[idx]!;
      if (!line.includes(needle)) continue;
      if (line.trimStart().startsWith("|")) {
        const sp = line.split(needle);
        mc += sp.length - 1;
        parts[idx] = sp.join(repl);
        continue;
      }
      const prefixM =
        /^(?:[ \t]*>[ \t]?)*(?:[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/u.exec(
          line,
        );
      const prefix = prefixM?.[0] ?? "";
      const rest = line.slice(prefix.length);
      const segs = rest.split(/(?<=[.!?。！？])(\s+)/u);
      for (let si = 0; si < segs.length; si += 2) {
        const seg = segs[si]!;
        if (!seg.includes(needle)) continue;
        mc += seg.split(needle).length - 1;
        segs[si] = sentenceLinkRepl;
      }
      parts[idx] = `${prefix}${segs.join("")}`;
    }
    replaced = parts.join("");
  } else {
    const sp = masked.split(needle);
    mc = sp.length - 1;
    replaced = mc > 0 ? sp.join(repl) : masked;
  }
  let restored = replaced;
  for (let i = linkPlaceholders.length - 1; i >= 0; i -= 1) {
    restored = restored.replace(linkPlaceholders[i]!, () => linkTokens[i]!);
  }
  return { markdown: `${fm}${restoreCode(restored)}`, matchCount: mc };
}
export function historicalReason(norm: string, md: string): string | null {
  const base = px.basename(norm);
  if (RES_SWEEP.has(base)) return `reserved_file:${base}`;
  const lower = norm.toLowerCase();
  if (lower === "wiki/skill-impact.md" || /^(?:wiki\/)?sources\//u.test(lower))
    return "historical_source";
  const dir = lower
    .split("/")
    .slice(0, -1)
    .find((p) => HIST_DIRS.has(p));
  if (dir) return "historical_prefix:" + dir + "/";
  if (/\b\d{4}-\d{2}-\d{2}\b|\(\d{4}-\d{2}\)/u.test(base))
    return "dated_filename";
  const st = FM.parseFrontmatterFields(md)?.status;
  return FM.isNonEmpty(st) && HIST_ST.has(st.trim().toLowerCase())
    ? `historical_status:${st.trim().toLowerCase()}`
    : null;
}
export function planTriStateFactSweep(
  input: TriStateFactSweepInput,
): TriStateFactSweepPlan {
  const targetPath = normRel(input.targetPath);
  const { staleClaim, newFact } = input;
  const tp = input.pages.find((p) => normRel(p.path) === targetPath);
  const tpFm = tp ? FM.parseFrontmatterFields(tp.markdown) : undefined;
  const targetTitle =
    (tp &&
      (FM.isNonEmpty(tpFm?.title)
        ? tpFm.title.trim()
        : /^#\s+(.+?)\s*$/mu
            .exec(FM.splitFrontmatter(tp.markdown).body)?.[1]
            ?.trim())) ||
    px.basename(targetPath, ".md");
  let authoritative: FactSweepEdit | null = null;
  const restatements: FactSweepEdit[] = [];
  const historicalPreserved: FactSweepHistoricalRecord[] = [];
  if (staleClaim.trim()) {
    for (const page of input.pages) {
      const p = normRel(page.path);
      const mkE = (
        classification: "authoritative" | "restatement",
        r: { markdown: string; matchCount: number },
      ): FactSweepEdit => ({
        path: p,
        classification,
        matchCount: r.matchCount,
        ...(page.versionHash !== undefined
          ? { baseVersionHash: page.versionHash }
          : {}),
        beforeMarkdown: page.markdown,
        afterMarkdown: FM.bumpGeneratedAt(r.markdown, input.now),
      });
      const reason = historicalReason(p, page.markdown);
      if (reason) {
        const mc = replaceProse(
          page.markdown,
          staleClaim,
          staleClaim,
        ).matchCount;
        if (mc) historicalPreserved.push({ path: p, reason, matchCount: mc });
      } else if (p === targetPath) {
        const r = replaceProse(page.markdown, staleClaim, newFact);
        if (r.matchCount) authoritative = mkE("authoritative", r);
      } else {
        const relativePath =
          px.relative(px.dirname(`/${p}`), `/${targetPath}`) ||
          px.basename(targetPath);
        const rel = relativePath.split("/").map(encodeURIComponent).join("/");
        const r = input.replaceRestatementsWithLink
          ? replaceProse(
              page.markdown,
              staleClaim,
              `[${targetTitle}](${rel})`,
              `See [${targetTitle}](${rel}).`,
            )
          : replaceProse(
              page.markdown,
              staleClaim,
              `${newFact} (see [${targetTitle}](${rel}))`,
            );
        if (r.matchCount) restatements.push(mkE("restatement", r));
      }
    }
  }
  return {
    targetPath,
    targetTitle,
    staleClaim,
    newFact,
    authoritative,
    restatements,
    historicalPreserved,
    totalScanned: input.pages.length,
    totalAffected: (authoritative ? 1 : 0) + restatements.length,
  };
}
