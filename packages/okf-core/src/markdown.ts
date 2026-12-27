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
const BOILER = /^(related (pages|reading|links)|see also|navigation)$/iu;
const FM_PREFIX = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;
const RES_SWEEP = new Set(["index.md", "log.md", "INSTRUCTIONS.md"]);
const HIST_PRE = [
  "raw/",
  "archive/",
  "meetings/",
  "incidents/",
  "journal/",
  "sources/",
];
const HIST_ST = new Set(["deprecated", "archived", "superseded", "completed"]);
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
type FmRel = (typeof FM_RELS)[number];
export interface WikiMeta {
  type?: string;
  title?: string;
  description?: string;
  tags?: string[];
  status?: string;
  supersededBy?: string;
}
export interface WikiNode {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  status?: string;
  supersededBy?: string;
  body: string;
  size: number;
  links: string[];
  backlinks: string[];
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
}
export interface SplitH2SectionsOptions {
  terms?: readonly string[];
  maxExcerptCharacters?: number;
  includeNonCurrent?: boolean;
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
export function extractMarkdownLinks(body: string): string[] {
  const ls: string[] = [];
  if (body.includes("]("))
    for (const m of body.matchAll(MD_LINK)) if (m[1]) ls.push(m[1]);
  if (body.includes("[["))
    for (const m of body.matchAll(WIKILINK)) {
      const t = parseWiki(m[1] ?? "");
      if (t) ls.push(t);
    }
  return ls;
}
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
  const resolveT = (raw: string, dir: string) => {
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
    for (const l of extractMarkdownLinks(node.body)) {
      const dst = resolveT(l, dir);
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
  for (const x of loc) {
    if (x.a) continue;
    let fb = FB_ANCHOR;
    for (let n = 1; taken.has(fb); n += 1) fb = `${FB_ANCHOR}-${n}`;
    taken.add(fb);
    x.a = fb;
  }
  return loc.map(({ a, d, h, i }) => {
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
  });
}
export const parseMarkdownSections = (md: string): ParsedHeadingSection[] => {
  const b = stripFrontmatter(md);
  return b ? sectionsFromTokens(marked.lexer(b)) : [];
};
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
    .replace(/[`*_>#|]/gu, " ")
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
  const identifiers = [page, ...FM.readTags(f.tags), ...sourcePaths].join(" ");
  const mk = (
    s: ParsedHeadingSection,
    introductionOnly: boolean,
  ): WikiSearchUnit => ({
    ref: `${page}#${s.anchor}`,
    page,
    section: s.anchor,
    title,
    description,
    heading: s.depth === 1 ? "" : s.heading,
    prose: s.raw,
    introductionOnly,
    identifiers,
    sourcePaths,
    excerpt: extractRelevantExcerpt(
      s.raw,
      o.terms ?? [],
      o.maxExcerptCharacters ?? 600,
    ),
  });
  return h2s.length
    ? [
        ...(h1 && intro.trim() ? [mk({ ...h1, raw: intro }, true)] : []),
        ...h2s.map((s) => mk(s, false)),
      ]
    : [
        mk(
          h1
            ? { ...h1, raw: body }
            : { anchor: FB_ANCHOR, depth: 1, heading: title, raw: body },
          false,
        ),
      ];
}
function scanDelim(line: string, start: number, open: string, close: string) {
  for (let i = start, d = 0; i < line.length; i += 1) {
    if (line[i] === "\\") i += 1;
    else if (line[i] === open) d += 1;
    else if (line[i] === close && (d -= 1) === 0) return i + 1;
  }
  return null;
}
function protectedEnd(line: string, i: number): number | null {
  const ch = line[i];
  if (ch === "`") {
    let k = 0;
    while (line[i + k] === "`") k += 1;
    for (let c = i + k; c < line.length;) {
      if (line[c] === "`") {
        let r = 0;
        while (line[c + r] === "`") r += 1;
        if (r === k) return c + r;
        c += r;
      } else c += 1;
    }
    return i + k;
  }
  const m =
    /^(?:\[\[.*?\]\]|<https?:\/\/[^>]*>|https?:\/\/[^\s<>"'`)\]]+)/u.exec(
      line.slice(i),
    );
  if (m) return i + m[0].length;
  if (ch === "[" || (ch === "!" && line[i + 1] === "[")) {
    const b = scanDelim(line, ch === "!" ? i + 1 : i, "[", "]");
    return b !== null && line[b] === "(" ? scanDelim(line, b, "(", ")") : null;
  }
  return null;
}
function replaceProse(md: string, needle: string, repl: string) {
  const fm = FM_PREFIX.exec(md)?.[0] ?? "";
  const parts = md.slice(fm.length).split(/(\r?\n)/u);
  let fn: [string, number] | null = null;
  let mc = 0;
  for (let idx = 0; idx < parts.length; idx += 2) {
    const line = parts[idx]!;
    if (fn) {
      const cl = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u.exec(line)?.[1];
      if (cl && cl[0] === fn[0] && cl.length >= fn[1]) fn = null;
      continue;
    }
    const o = /^[ \t]*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (o) {
      fn = [o[0]!, o.length];
      continue;
    }
    let [out, st] = ["", 0];
    const flush = (e: number) => {
      if (e <= st) return;
      const seg = line.slice(st, e);
      if (!needle || !seg.includes(needle)) out += seg;
      else {
        const sp = seg.split(needle);
        mc += sp.length - 1;
        out += sp.join(repl);
      }
    };
    for (let i = 0; i < line.length;) {
      const e = protectedEnd(line, i);
      if (e !== null) {
        flush(i);
        out += line.slice(i, e);
        i = st = e;
      } else i += 1;
    }
    flush(line.length);
    parts[idx] = out;
  }
  return { markdown: `${fm}${parts.join("")}`, matchCount: mc };
}
function historicalReason(norm: string, md: string): string | null {
  const base = px.basename(norm);
  if (RES_SWEEP.has(base)) return `reserved_file:${base}`;
  const pre = HIST_PRE.find((p) => norm.toLowerCase().startsWith(p));
  if (pre) return `historical_prefix:${pre}`;
  if (/^\d{4}-\d{2}-\d{2}/u.test(base)) return "dated_filename";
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
        afterMarkdown: r.markdown,
      });
      if (p === targetPath) {
        const r = replaceProse(page.markdown, staleClaim, newFact);
        if (r.matchCount) authoritative = mkE("authoritative", r);
      } else {
        const reason = historicalReason(p, page.markdown);
        if (reason !== null) {
          const mc = replaceProse(
            page.markdown,
            staleClaim,
            staleClaim,
          ).matchCount;
          if (mc) historicalPreserved.push({ path: p, reason, matchCount: mc });
        } else {
          const rel =
            px.relative(px.dirname(`/${p}`), `/${targetPath}`) ||
            px.basename(targetPath);
          const r = replaceProse(
            page.markdown,
            staleClaim,
            `${newFact} (see [${targetTitle}](${rel}))`,
          );
          if (r.matchCount) restatements.push(mkE("restatement", r));
        }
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
