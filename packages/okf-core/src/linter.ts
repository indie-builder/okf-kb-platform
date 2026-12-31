import path from "node:path";
import { extractInlineComputationFence } from "./computations.js";
import * as FM from "./frontmatter.js";
import { maskMarkdownCodeAndComments, tokenizeOkfBm25 } from "./markdown.js";
import {
  normalizeVirtualPath,
  normRel,
  type OkfFileEntry,
  type OkfStorageBackend,
  validateRawBundlePath,
} from "./storage.js";
const px = path.posix;
const FENCED = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu;
const MD_LINK = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
const PORTABLE_WIKILINK = /(?<!!)\[\[([^\]\n]+)\]\]/gu;
const EXT = /^[a-z][a-z0-9+.-]*:/iu;
const INVIS =
  /\u00ad|\u034f|\u061c|\u180e|\u200b|\u200c|\u200d|\u200e|\u200f|[\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const TABLE_WL = /\[\[[^\]]*\\\|[^\]]*\]\]/gu;
const FOOTNOTE_DEF = /^[ \t]*\[\^([^\]\s]+)\]:/gmu;
const FOOTNOTE_REF = /\[\^([^\]\s]+)\](?!:)/gu;
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/u;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u;
const FLOW_DIR =
  /^(?:subgraph|end|direction|style|linkStyle|classDef|class|click|accTitle|accDescr)(?:\s|:|$)/u;
const STOP = new Set("the and for with that this from".split(" "));
const EPISTEMIC_BARE_KEYS = [
  "corroborates",
  "complements",
  "extends",
  "contradicts",
  "supersedes",
] as const;
const LEGACY_LOG_H2 = /^##\s+\[(\d{4}-\d{2}-\d{2})\]\s*(.*)$/u;
const V03_LOG_H2 = /^##\s+(\d{4}-\d{2}-\d{2})\s*$/u;
const M_HEADERS = new Set(
  "graph flowchart sequenceDiagram classDiagram stateDiagram stateDiagram-v2 erDiagram gantt pie journey gitGraph mindmap timeline quadrantChart requirementDiagram C4Context C4Container C4Component C4Dynamic C4Deployment sankey-beta xychart-beta block-beta packet-beta architecture-beta kanban radar-beta".split(
    " ",
  ),
);
const M_BRACES = new Set(
  "classDiagram stateDiagram stateDiagram-v2 requirementDiagram C4Context C4Container C4Component C4Dynamic C4Deployment architecture-beta block-beta".split(
    " ",
  ),
);
const DLP_RULES: readonly [string, string, RegExp][] = [
  [
    "local_workstation_path",
    "local workstation path",
    /(?<![a-zA-Z0-9._-])(?:\/Users\/[a-zA-Z0-9._-]+|\/home\/[a-zA-Z0-9._-]+)|[A-Za-z]:\\Users\\[a-zA-Z0-9._-]+/gu,
  ],
  [
    "github_token",
    "GitHub personal access token",
    /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/gu,
  ],
  [
    "gitlab_token",
    "GitLab personal access token",
    /glpat-[A-Za-z0-9_-]{20,}/gu,
  ],
  ["anthropic_api_key", "Anthropic API key", /sk-ant-[A-Za-z0-9_-]{20,}/gu],
  [
    "openai_api_key",
    "OpenAI API key",
    /sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{24,}/gu,
  ],
  ["aws_access_key", "AWS access key ID", /\bAKIA[0-9A-Z]{16}\b/gu],
  ["google_api_key", "Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/gu],
  [
    "private_google_docs_url",
    "private Google Docs/Sheets URL",
    /docs\.google\.com\/(?:spreadsheets|document)\/d\/[a-zA-Z0-9_-]{20,}/gu,
  ],
];
export type OkfLintWarningCode =
  | "broken_link"
  | "orphan_page"
  | "expired_stale_after"
  | "invalid_mermaid"
  | "stale_verification"
  | "dlp_leak"
  | "table_escaped_pipe"
  | "dangling_footnote"
  | "invalid_attested_computation"
  | "reserved_file_frontmatter";
export type OkfLintWarning = {
  code: OkfLintWarningCode;
  page: string;
  message: string;
  target?: string;
  staleAfter?: string;
};
export type OkfWantedPage = {
  target: string;
  count: number;
  referencedBy: string[];
};
export type OkfBundleLintReport = {
  pageCount: number;
  warnings: OkfLintWarning[];
  wantedPages: OkfWantedPage[];
};
export type LintOkfBundleOptions = { rootPath?: string; now?: Date };
export type LintOkfPageOptions = {
  existingPages?: ReadonlySet<string>;
  bundleFiles?: ReadonlySet<string>;
  now?: Date;
};
export type DuplicateCandidate = {
  path: string;
  title: string;
  score: number;
  reasons: string[];
};
export type DuplicateCheckCandidateInput = {
  path?: string;
  title: string;
  markdown: string;
  aliases?: readonly string[];
};
export type DuplicateCheckExistingPage = {
  path: string;
  title: string;
  description?: string;
  tags?: readonly string[];
  aliases?: readonly string[];
  body: string;
};
export type PreparedDuplicateEntry = {
  path: string;
  title: string;
  titleNorm: string;
  titleTokens: ReadonlySet<string>;
  bodyTokens: ReadonlySet<string>;
  structureTokens: ReadonlySet<string>;
  aliases?: readonly string[];
  exactKeys?: ReadonlySet<string>;
  aliasTokenSets?: ReadonlyArray<ReadonlySet<string>>;
  stemTokens?: ReadonlySet<string>;
};
export type DetectDuplicatePagesOptions = {
  threshold?: number;
  limit?: number;
};
export type DuplicateCreateSafety = "exists" | "probable" | "unknown";
export type DuplicateSafetyResult = {
  createSafety: DuplicateCreateSafety;
  matches: DuplicateCandidate[];
};
export type PortableLinkConversionResult = {
  content: string;
  convertedCount: number;
};
export type MigrateBundleToOkfV03Options = {
  dryRun?: boolean;
  portableLinks?: boolean;
  rootPath?: string;
};
export type OkfV03MigrationResult = {
  dryRun: boolean;
  migratedPages: string[];
  portableLinksConverted: number;
  warnings: string[];
};
const stripFenced = (b: string) =>
  !b.includes("```") && !b.includes("~~~") ? b : b.replace(FENCED, "");
function validateMermaid(
  page: string,
  idx: number,
  ls: readonly string[],
): OkfLintWarning[] {
  const out: OkfLintWarning[] = [];
  const add = (m: string) =>
    out.push({
      code: "invalid_mermaid",
      page,
      target: `mermaid#${idx}`,
      message: `Mermaid block #${idx} in "${page}" ${m}`,
    });
  const keep: [number, string][] = [];
  let inDir = false;
  ls.forEach((raw, i) => {
    const t = raw.trim();
    if (!t || (inDir && !(inDir = !t.includes("}%%")))) return;
    if (t.startsWith("%%{")) return void (inDir = !t.includes("}%%"));
    if (!t.startsWith("%%")) keep.push([i + 1, t]);
  });
  const fmEnd =
    keep[0]?.[1] === "---"
      ? keep.findIndex((e, i) => i > 0 && e[1] === "---")
      : -1;
  const rows = fmEnd > 0 ? keep.slice(fmEnd + 1) : keep;
  if (!rows.length) return (add("is empty."), out);
  const d = /^([A-Za-z0-9_-]+)(?=$|[\s:{])/u.exec(rows[0]![1])?.[1] ?? "";
  if (!M_HEADERS.has(d))
    return (add(`starts with unknown diagram header "${rows[0]![1]}".`), out);
  const isF = d === "graph" || d === "flowchart";
  const isS = d === "sequenceDiagram";
  const openRe = isF
    ? /^subgraph(?:\s|$)/iu
    : isS
      ? /^(?:loop|alt|opt|par|critical|break|rect|box)(?:\s|$)/u
      : null;
  const closeRe = isF ? /^end(?:\s*;)?$/iu : isS ? /^end$/u : null;
  const braces = M_BRACES.has(d);
  const pair: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  let [blk, br] = [0, 0];
  rows.forEach(([ln, t], i) => {
    let [s, q] = ["", false];
    for (let j = 0; j < t.length; j += 1)
      if (t[j] === "\\" && q) j += 1;
      else if (t[j] === '"') q = !q;
      else if (!q) s += t[j]!;
    if (q) add(`has unbalanced double quotes on line ${ln}.`);
    if (i === 0) return;
    if (openRe?.test(t)) blk += 1;
    else if (closeRe?.test(t))
      blk === 0 ? add(`has unmatched "end" on line ${ln}.`) : (blk -= 1);
    else if (isF && !q && !FLOW_DIR.test(t)) {
      const st: string[] = [];
      let err: string | null = null;
      for (const ch of s
        .replace(/\|[^|]*\|/gu, "")
        .replace(/(?<=[A-Za-z0-9_])>[^\]\n]+\]/gu, "")) {
        if (ch in pair) st.push(ch);
        else if (")]}".includes(ch)) {
          const top = st.pop();
          if (!top || pair[top] !== ch) {
            err = `unexpected closing "${ch}"`;
            break;
          }
        }
      }
      if ((err ??= st.length ? `unclosed "${st[st.length - 1]!}"` : null))
        add(`has mismatched brackets (${err}) on line ${ln}.`);
    } else if (braces && !q)
      for (const ch of s)
        if (ch === "{") br += 1;
        else if (ch === "}")
          br === 0
            ? add(`has unexpected closing "}" on line ${ln}.`)
            : (br -= 1);
  });
  if (blk > 0)
    add(
      `has ${blk} unclosed ${isF ? "subgraph" : "sequence"} block(s) missing "end".`,
    );
  if (braces && br > 0) add(`has ${br} unclosed "{" block(s).`);
  return out;
}
function lintFencedBody(
  page: string,
  body: string,
  doM: boolean,
  doT: boolean,
): OkfLintWarning[] {
  if (!doM && !doT) return [];
  const out: OkfLintWarning[] = [];
  let fn: {
    ch: string;
    len: number;
    m: boolean;
    idx: number;
    ls: string[];
  } | null = null;
  let mc = 0;
  for (const [i, line] of body.split(/\r?\n/u).entries()) {
    if (fn) {
      const cl = FENCE_CLOSE.exec(line)?.[1];
      if (cl && cl[0] === fn.ch && cl.length >= fn.len) {
        if (fn.m) out.push(...validateMermaid(page, fn.idx, fn.ls));
        fn = null;
      } else if (fn.m) fn.ls.push(line);
      continue;
    }
    const o = FENCE_OPEN.exec(line);
    if (o) {
      const f = o[1]!;
      const m =
        doM &&
        f[0] === "`" &&
        (o[2] ?? "").trim().split(/\s+/u)[0]?.toLowerCase() === "mermaid";
      fn = { ch: f[0]!, len: f.length, m, idx: m ? (mc += 1) : mc, ls: [] };
    } else if (doT && line.trimStart().startsWith("|"))
      for (const m of line.matchAll(TABLE_WL))
        out.push({
          code: "table_escaped_pipe",
          page,
          target: m[0],
          message: `Page "${page}" contains escaped-pipe wikilink "${m[0]}" inside a Markdown table on line ${i + 1}.`,
        });
  }
  if (fn?.m)
    out.push({
      code: "invalid_mermaid",
      page,
      target: `mermaid#${fn.idx}`,
      message: `Mermaid block #${fn.idx} in "${page}" is missing a closing code fence.`,
    });
  return out;
}
export const lintMermaidBlocks = (p: string, md: string): OkfLintWarning[] => {
  const { body } = FM.splitFrontmatter(md);
  return body.includes("```")
    ? lintFencedBody(normRel(p), body, true, false)
    : [];
};
export function scanDlpLeaks(pagePath: string, md: string): OkfLintWarning[] {
  const page = normRel(pagePath);
  const out: OkfLintWarning[] = [];
  const add = (target: string, message: string) =>
    out.push({ code: "dlp_leak", page, target, message });
  const inv = md.match(INVIS);
  if (inv?.length)
    add(
      "invisible_unicode",
      `Page "${page}" contains ${inv.length} suspicious invisible or bidi Unicode character(s).`,
    );
  let n = md.normalize("NFKC");
  if (n.includes("<!--")) n = n.replace(/<!--[\s\S]*?-->/gu, "");
  if (inv !== null || n !== md) n = n.replace(INVIS, "");
  for (const [t, l, re] of DLP_RULES) {
    const m = n.match(re);
    if (m?.length)
      add(t, `Page "${page}" contains ${m.length} potential ${l} leak(s).`);
  }
  return out;
}
function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const s = text
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .toLowerCase();
  for (const m of s.matchAll(/[a-z0-9]+/gu))
    if (m[0].length >= 2 && !STOP.has(m[0])) out.add(m[0]);
  for (const m of text.matchAll(CJK)) {
    const r = m[0];
    if (r.length === 1) out.add(r);
    else for (let i = 0; i < r.length - 1; i += 1) out.add(r.slice(i, i + 2));
  }
  return out;
}
const normalizeExactDupKey = (s: string): string =>
  tokenizeOkfBm25(s.replace(/\.md$/iu, "")).join(" ");
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  const [sm, lg] = a.size <= b.size ? [a, b] : [b, a];
  let n = 0;
  for (const t of sm) if (lg.has(t)) n += 1;
  return n / (a.size + b.size - n);
}
export function prepareDuplicateEntry(
  p: DuplicateCheckExistingPage,
): PreparedDuplicateEntry {
  const cl = stripFenced(p.body);
  const hs = cl.includes("#")
    ? [...cl.matchAll(/^#{1,6}\s+(.+?)\s*$/gmu)]
        .map((m) => (m[1] ?? "").trim())
        .filter(Boolean)
    : [];
  const normPath = normRel(p.path);
  const stem = px.basename(normPath, ".md");
  const aliases = (p.aliases ?? []).map((a) => a.trim()).filter(Boolean);
  const exactKeys = new Set<string>(
    [p.title, stem, ...aliases].map(normalizeExactDupKey).filter(Boolean),
  );
  return {
    path: normPath,
    title: p.title,
    titleNorm: p.title.trim().toLowerCase(),
    titleTokens: tokenize(p.title),
    bodyTokens: tokenize(`${p.description ?? ""}\n${cl}`),
    structureTokens: tokenize(
      [...hs, ...(p.tags ?? []), ...aliases].join("\n"),
    ),
    aliases,
    exactKeys,
    aliasTokenSets: aliases.map((a) => tokenize(a)),
    stemTokens: tokenize(stem),
  };
}
function scoreDuplicatePair(
  cand: PreparedDuplicateEntry,
  ex: PreparedDuplicateEntry,
): {
  exact: boolean;
  titleSim: number;
  bodySim: number;
  structSim: number;
  weighted: number;
  maxSim: number;
} {
  const exExact =
    ex.exactKeys ??
    new Set<string>(
      [ex.title, px.basename(ex.path, ".md"), ...(ex.aliases ?? [])]
        .map(normalizeExactDupKey)
        .filter(Boolean),
    );
  const candExact = cand.exactKeys ?? new Set<string>();
  let exact = Boolean(cand.titleNorm && cand.titleNorm === ex.titleNorm);
  if (!exact) {
    for (const k of candExact) {
      if (exExact.has(k)) {
        exact = true;
        break;
      }
    }
  }
  let tS = exact ? 1 : jaccard(cand.titleTokens, ex.titleTokens);
  if (!exact) {
    const exStemToks = ex.stemTokens ?? tokenize(px.basename(ex.path, ".md"));
    const candTargets = [cand.titleTokens, ...(cand.aliasTokenSets ?? [])];
    const exTargets = [
      ex.titleTokens,
      exStemToks,
      ...(ex.aliasTokenSets ?? []),
    ];
    for (const ct of candTargets) {
      for (const et of exTargets) {
        const s = jaccard(ct, et);
        if (s > tS) tS = s;
      }
    }
  }
  const bS = jaccard(cand.bodyTokens, ex.bodyTokens);
  const sS = jaccard(cand.structureTokens, ex.structureTokens);
  const weighted = Number(
    (exact
      ? Math.max(1, 0.45 * tS + 0.35 * bS + 0.2 * sS)
      : 0.45 * tS + 0.35 * bS + 0.2 * sS
    ).toFixed(4),
  );
  const maxSim = exact ? 1 : Number(Math.max(tS, weighted).toFixed(4));
  return { exact, titleSim: tS, bodySim: bS, structSim: sS, weighted, maxSim };
}
function buildCandidateEntry(c: DuplicateCheckCandidateInput): {
  cp: string | undefined;
  cand: PreparedDuplicateEntry;
} {
  const cp = c.path ? normRel(c.path) : undefined;
  const { block, body } = FM.splitFrontmatter(c.markdown);
  const f = FM.parseFrontmatterBlock(block);
  const aliases = [...(c.aliases ?? []), ...FM.readAliases(f?.aliases)];
  return {
    cp,
    cand: prepareDuplicateEntry({
      path: cp ?? "",
      title: c.title,
      description: typeof f?.description === "string" ? f.description : "",
      tags: FM.readTags(f?.tags),
      aliases,
      body,
    }),
  };
}
export function detectDuplicatePagesPrepared(
  c: DuplicateCheckCandidateInput,
  prepared: ReadonlyArray<PreparedDuplicateEntry>,
  o: DetectDuplicatePagesOptions = {},
): DuplicateCandidate[] {
  const th = o.threshold ?? 0.42;
  const { cp, cand } = buildCandidateEntry(c);
  return prepared
    .flatMap((ex): DuplicateCandidate[] => {
      if (cp !== undefined && ex.path === cp) return [];
      const { exact, titleSim, bodySim, structSim, weighted } =
        scoreDuplicatePair(cand, ex);
      if (weighted < th) return [];
      const rs = [
        exact && "Exact normalized title/stem/alias match",
        !exact &&
          titleSim >= 0.3 &&
          `Title/alias similarity ${Math.round(titleSim * 100)}%`,
        bodySim >= 0.25 &&
          `Content token overlap ${Math.round(bodySim * 100)}%`,
        structSim >= 0.25 &&
          `Heading/tag overlap ${Math.round(structSim * 100)}%`,
      ].filter((x): x is string => Boolean(x));
      return [
        {
          path: ex.path,
          title: ex.title,
          score: weighted,
          reasons: rs.length
            ? rs
            : [`Combined similarity ${Math.round(weighted * 100)}%`],
        },
      ];
    })
    .sort((a, b) => b.score - a.score || FM.cmp(a.path, b.path))
    .slice(0, o.limit ?? 5);
}
export const detectDuplicatePages = (
  c: DuplicateCheckCandidateInput,
  pages: ReadonlyArray<DuplicateCheckExistingPage>,
  o?: DetectDuplicatePagesOptions,
) => detectDuplicatePagesPrepared(c, pages.map(prepareDuplicateEntry), o);
export function checkDuplicateSafety(
  candidate: DuplicateCheckCandidateInput,
  prepared: ReadonlyArray<PreparedDuplicateEntry>,
  options: DetectDuplicatePagesOptions = {},
): DuplicateSafetyResult {
  const th = options.threshold ?? 0.42;
  const { cp, cand } = buildCandidateEntry(candidate);
  let createSafety: DuplicateCreateSafety = "unknown";
  const matches = prepared
    .flatMap((ex): DuplicateCandidate[] => {
      if (cp !== undefined && ex.path === cp) return [];
      const { exact, titleSim, bodySim, structSim, maxSim } =
        scoreDuplicatePair(cand, ex);
      if (!exact && maxSim < th) return [];
      if (exact || maxSim >= 0.85) createSafety = "exists";
      else if (maxSim >= 0.45 && createSafety === "unknown")
        createSafety = "probable";
      const rs = [
        exact && "Exact normalized title/stem/alias match",
        !exact &&
          titleSim >= 0.3 &&
          `Title/alias similarity ${Math.round(titleSim * 100)}%`,
        bodySim >= 0.25 &&
          `Content token overlap ${Math.round(bodySim * 100)}%`,
        structSim >= 0.25 &&
          `Heading/tag overlap ${Math.round(structSim * 100)}%`,
      ].filter((x): x is string => Boolean(x));
      return [
        {
          path: ex.path,
          title: ex.title,
          score: maxSim,
          reasons: rs.length
            ? rs
            : [`Combined similarity ${Math.round(maxSim * 100)}%`],
        },
      ];
    })
    .sort((a, b) => b.score - a.score || FM.cmp(a.path, b.path))
    .slice(0, options.limit ?? 5);
  return { createSafety, matches };
}
const encodeRfc3986Segment = (seg: string): string =>
  encodeURIComponent(seg).replace(
    /[!'()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
export const encodeRfc3986Path = (relPath: string): string =>
  relPath
    .replaceAll("\\", "/")
    .split("/")
    .map((seg) =>
      seg === "." || seg === ".." ? seg : encodeRfc3986Segment(seg),
    )
    .join("/");
function buildPageLookup(
  existingPages: ReadonlySet<string> | ReadonlyArray<string>,
): Map<string, string> {
  const map = new Map<string, string>();
  const setAlias = (key: string, target: string) => {
    const prev = map.get(key);
    if (
      prev === undefined ||
      target.split("/").length < prev.split("/").length
    ) {
      map.set(key, target);
    }
  };
  for (const raw of existingPages) {
    const rel = normRel(raw);
    const low = rel.toLowerCase();
    const noExt = low.replace(/\.md$/iu, "");
    const base = px.basename(noExt);
    map.set(low, rel);
    setAlias(noExt, rel);
    setAlias(base, rel);
    if (low.startsWith("wiki/")) {
      setAlias(low.slice(5), rel);
      setAlias(noExt.slice(5), rel);
    }
  }
  return map;
}
export function convertWikilinksToPortableLinks(
  markdown: string,
  pagePath: string,
  existingPages: ReadonlySet<string> | ReadonlyArray<string>,
): PortableLinkConversionResult {
  if (!markdown.includes("[[")) return { content: markdown, convertedCount: 0 };
  const lookup = buildPageLookup(existingPages);
  const { block, body } = FM.splitFrontmatter(markdown);
  const fmPrefix =
    block !== undefined ? markdown.slice(0, markdown.length - body.length) : "";
  const { masked, restore } = maskMarkdownCodeAndComments(body);
  const normPage = normRel(pagePath);
  const srcDir = px.dirname(`/${normPage}`);
  let convertedCount = 0;
  const rewritten = masked.replace(PORTABLE_WIKILINK, (full, inner: string) => {
    const rawInner = inner.trim();
    const pipeParts = rawInner.split(/\\?\|/u);
    const rawTarget = (pipeParts[0] ?? "").trim();
    const explicitAlias =
      pipeParts.length > 1 ? pipeParts.slice(1).join("|").trim() : "";
    if (!rawTarget || rawTarget.startsWith("#")) return full;
    const hashIdx = rawTarget.indexOf("#");
    const targetNoFrag = (
      hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget
    ).trim();
    const frag = hashIdx >= 0 ? rawTarget.slice(hashIdx + 1).trim() : "";
    if (!targetNoFrag) return full;
    const cleanKey = targetNoFrag
      .replaceAll("\\", "/")
      .replace(/^\/+/u, "")
      .toLowerCase();
    const noMdKey = cleanKey.replace(/\.md$/iu, "");
    const baseKey = noMdKey.split("/").pop() ?? "";
    const resolved =
      lookup.get(cleanKey) ?? lookup.get(noMdKey) ?? lookup.get(baseKey);
    if (!resolved) return full;
    const relHref =
      px.relative(srcDir, `/${resolved}`) || px.basename(resolved);
    let encoded = encodeRfc3986Path(relHref);
    if (frag) encoded = `${encoded}#${encodeRfc3986Segment(frag)}`;
    const label =
      explicitAlias ||
      targetNoFrag.split("/").pop()?.replace(/\.md$/iu, "").trim() ||
      px.basename(resolved, ".md");
    const safeLabel = label.replaceAll("]", "\\]");
    convertedCount += 1;
    return `[${safeLabel}](${encoded})`;
  });
  if (convertedCount === 0) return { content: markdown, convertedCount: 0 };
  return { content: `${fmPrefix}${restore(rewritten)}`, convertedCount };
}
function migrateLogToV03(content: string): {
  content: string;
  changed: boolean;
} {
  const noBom = content.startsWith("\ufeff") ? content.slice(1) : content;
  const nl = noBom.includes("\r\n") ? "\r\n" : "\n";
  const { block, body } = FM.splitFrontmatter(noBom);
  const hasFm = block !== undefined;
  const rawBody = hasFm ? body : noBom;
  if (!hasFm) {
    const { masked } = maskMarkdownCodeAndComments(rawBody);
    const dates: string[] = [];
    let allV03 = true;
    for (const ln of masked.split(/\r?\n/u)) {
      if (ln.startsWith("## ")) {
        const m = V03_LOG_H2.exec(ln);
        if (!m) {
          allV03 = false;
          break;
        }
        dates.push(m[1]!);
      }
    }
    if (allV03 && dates.every((d, i) => i === 0 || dates[i - 1]! >= d)) {
      return { content, changed: false };
    }
  }
  const lines = rawBody.split(/\r?\n/u);
  const preamble: string[] = [];
  const byDate = new Map<string, string[]>();
  let curDate: string | null = null;
  let inFence: string | null = null;
  let seenH2 = false;
  const fallback = new Date().toISOString().slice(0, 10);
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (
      inFence === null &&
      (trimmed.startsWith("```") || trimmed.startsWith("~~~"))
    ) {
      inFence = trimmed.slice(0, 3);
    } else if (inFence !== null) {
      if (trimmed.startsWith(inFence)) inFence = null;
      if (seenH2 && curDate !== null) byDate.get(curDate)!.push(line);
      else preamble.push(line);
      continue;
    }
    if (inFence === null && line.startsWith("## ")) {
      seenH2 = true;
      const mv = V03_LOG_H2.exec(line);
      const ml = LEGACY_LOG_H2.exec(line);
      if (mv) {
        curDate = mv[1]!;
        if (!byDate.has(curDate)) byDate.set(curDate, []);
      } else if (ml) {
        curDate = ml[1]!;
        const rest = ml[2]!.trim();
        const bucket =
          byDate.get(curDate) ?? byDate.set(curDate, []).get(curDate)!;
        if (rest) {
          const sep = rest.indexOf(" | ");
          bucket.push(
            sep >= 0
              ? `- **${rest.slice(0, sep).trim()}** | ${rest.slice(sep + 3).trim()}`
              : `- ${rest}`,
          );
        }
      } else {
        curDate ??= fallback;
        const bucket =
          byDate.get(curDate) ?? byDate.set(curDate, []).get(curDate)!;
        bucket.push(`- ${line.slice(3).trim()}`);
      }
      continue;
    }
    if (!seenH2) preamble.push(line);
    else if (curDate !== null) byDate.get(curDate)!.push(line);
  }
  while (preamble.length && !preamble[0]!.trim()) preamble.shift();
  while (preamble.length && !preamble[preamble.length - 1]!.trim())
    preamble.pop();
  const chunks: string[] = [
    preamble.length ? preamble.join(nl) : "# Activity Log",
  ];
  for (const d of [...byDate.keys()].sort((a, b) => b.localeCompare(a))) {
    const ls = [...byDate.get(d)!];
    while (ls.length && !ls[0]!.trim()) ls.shift();
    while (ls.length && !ls[ls.length - 1]!.trim()) ls.pop();
    chunks.push(ls.length ? `## ${d}${nl}${nl}${ls.join(nl)}` : `## ${d}`);
  }
  const next = `${chunks.join(`${nl}${nl}`)}${nl}`;
  return { content: next, changed: next !== content };
}
async function collectAllFiles(
  b: OkfStorageBackend,
  dir: string,
): Promise<string[]> {
  const entries: OkfFileEntry[] = await b.list(dir);
  const out: string[] = [];
  const subs: string[] = [];
  for (const e of entries) {
    const name = px.basename(e.path.replace(/\/$/u, ""));
    if (!name || name.startsWith(".")) continue;
    if (e.isDir) subs.push(e.path);
    else out.push(e.path);
  }
  if (subs.length) {
    const nested = await Promise.all(subs.map((s) => collectAllFiles(b, s)));
    out.push(...nested.flat());
  }
  return out.sort(FM.cmp);
}
async function collectAllMdFiles(
  b: OkfStorageBackend,
  dir: string,
): Promise<string[]> {
  return (await collectAllFiles(b, dir)).filter((p) =>
    p.toLowerCase().endsWith(".md"),
  );
}
export async function migrateBundleToOkfV03(
  storage: OkfStorageBackend,
  options: MigrateBundleToOkfV03Options = {},
): Promise<OkfV03MigrationResult> {
  const root = normalizeVirtualPath(options.rootPath ?? "/");
  const dryRun = Boolean(options.dryRun);
  const portableLinks = Boolean(options.portableLinks);
  const allPaths = await collectAllMdFiles(storage, root);
  const relByFull = new Map(
    allPaths.map((fp) => [fp, px.relative(root, fp).replace(/^\/+/u, "")]),
  );
  const existingSet = new Set(relByFull.values());
  const migratedPages: string[] = [];
  const warnings: string[] = [];
  let portableLinksConverted = 0;
  for (const fp of allPaths) {
    const rel = relByFull.get(fp)!;
    if (!FM.isWikiConceptPath(rel) && !FM.isReservedBundleFile(rel)) continue;
    const base = px.basename(rel).toLowerCase();
    const orig = await storage.read(fp);
    let next = orig;
    if (rel === "index.md") {
      const { block, body } = FM.splitFrontmatter(orig);
      const fm = FM.parseFrontmatterBlock(block);
      if (block === undefined || !fm) {
        next = `---\nokf_version: "${FM.OKF_VERSION}"\n---\n\n${body.replace(/^\r?\n+/u, "")}`;
      } else if (fm.okf_version !== FM.OKF_VERSION) {
        next = FM.setFrontmatterField(orig, "okf_version", FM.OKF_VERSION);
      }
    } else if (base === "index.md") {
      const { block, body } = FM.splitFrontmatter(orig);
      if (block !== undefined) next = body.replace(/^\r?\n+/u, "");
    } else if (base === "log.md") {
      next = migrateLogToV03(orig).content;
    } else {
      const srcMig = FM.migrateLegacySourcesInFrontmatter(next);
      next = srcMig.content;
      const { block, body } = FM.splitFrontmatter(next);
      const fm = FM.parseFrontmatterBlock(block);
      if (block !== undefined && fm) {
        const fmPrefixLen = next.length - body.length;
        const lines = block.split("\n");
        let linesChanged = false;
        const existingLower = new Set(
          Object.keys(fm).map((k) => k.toLowerCase()),
        );
        for (const bare of EPISTEMIC_BARE_KEYS) {
          const xKey = `x-kc-${bare}`;
          if (!existingLower.has(bare) || existingLower.has(xKey)) continue;
          const re = new RegExp(`^(${bare})(\\s*:.*)$`, "iu");
          for (let i = 0; i < lines.length; i += 1) {
            if (!lines[i]!.startsWith(" ") && !lines[i]!.startsWith("\t")) {
              const m = re.exec(lines[i]!);
              if (m) {
                lines[i] = `${xKey}${m[2]!}`;
                linesChanged = true;
                break;
              }
            }
          }
        }
        if (linesChanged) {
          const nl = next.slice(0, fmPrefixLen).includes("\r\n")
            ? "\r\n"
            : "\n";
          next = `---${nl}${lines.join(nl)}${nl}---${nl}${body}`;
        }
        const fmNow = FM.parseFrontmatterFields(next) ?? {};
        for (const k of ["superseded_by", "resource", "computation"] as const) {
          const raw = fmNow[k];
          if (
            FM.isNonEmpty(raw) &&
            !raw.startsWith("/") &&
            !raw.startsWith("[[") &&
            !EXT.test(raw)
          ) {
            const v03Res = FM.resolveOkfPath(raw, rel, true, existingSet);
            const v02Res = FM.resolveOkfPath(raw, rel, false, existingSet);
            if (
              v02Res !== null &&
              existingSet.has(v02Res) &&
              (v03Res === null || !existingSet.has(v03Res))
            ) {
              next = FM.setFrontmatterField(next, k, `/${v02Res}`);
            }
          }
        }
        const sources = FM.asRecArr(fmNow.sources);
        if (sources.length) {
          let srcPathChanged = false;
          const updSources = sources.map((s) => {
            const raw = s.resource;
            if (
              FM.isNonEmpty(raw) &&
              !raw.startsWith("/") &&
              !raw.startsWith("[[") &&
              !EXT.test(raw)
            ) {
              const v03Res = FM.resolveOkfPath(raw, rel, true, existingSet);
              const v02Res = FM.resolveOkfPath(raw, rel, false, existingSet);
              if (
                v02Res !== null &&
                existingSet.has(v02Res) &&
                (v03Res === null || !existingSet.has(v03Res))
              ) {
                srcPathChanged = true;
                return { ...s, resource: `/${v02Res}` };
              }
            }
            return s;
          });
          if (srcPathChanged) next = FM.setOkfSources(next, updSources);
        }
      } else if (block !== undefined && !fm) {
        warnings.push(`Skipped unparseable frontmatter in "${rel}".`);
      }
      if (portableLinks) {
        const conv = convertWikilinksToPortableLinks(next, rel, existingSet);
        if (conv.convertedCount > 0) {
          next = conv.content;
          portableLinksConverted += conv.convertedCount;
        }
      }
    }
    if (next !== orig) {
      if (!dryRun) await storage.write(fp, next);
      migratedPages.push(rel);
    }
  }
  return { dryRun, migratedPages, portableLinksConverted, warnings };
}
function lintPageInternal(
  page: string,
  md: string,
  nowMs: number,
  existing?: ReadonlySet<string>,
  onEx?: (t: string) => void,
  onMiss?: (t: string) => void,
  bundleFiles?: ReadonlySet<string>,
): OkfLintWarning[] {
  const out: OkfLintWarning[] = [];
  const { block, body } = FM.splitFrontmatter(md);
  const f = FM.parseFrontmatterBlock(block);
  const base = px.basename(page).toLowerCase();
  if (
    block !== undefined &&
    (base === "log.md" || (base === "index.md" && page.includes("/")))
  ) {
    out.push({
      code: "reserved_file_frontmatter",
      page,
      message: `Reserved OKF metadata file "${page}" must not contain YAML frontmatter.`,
    });
  }
  if (f && FM.isNonEmpty(f.stale_after) && FM.isStaleOkf(f, new Date(nowMs))) {
    out.push({
      code: "expired_stale_after",
      page,
      staleAfter: f.stale_after,
      message: `Page "${page}" expired stale_after date (${f.stale_after}).`,
    });
  }
  if (f && FM.hasStaleVerifications(f)) {
    const gAt =
      FM.isRecord(f.generated) && FM.isNonEmpty(f.generated.at)
        ? f.generated.at.trim()
        : "";
    out.push({
      code: "stale_verification",
      page,
      message: `Page "${page}" was generated (${gAt}) after its latest verification.`,
    });
  }
  const { masked: proseOnly } = maskMarkdownCodeAndComments(body);
  if (proseOnly.includes("[^")) {
    const validIds = new Set<string>();
    for (const s of FM.asRecArr(f?.sources)) {
      if (FM.isNonEmpty(s.id)) validIds.add(s.id.trim());
    }
    for (const m of proseOnly.matchAll(FOOTNOTE_DEF)) {
      if (m[1]) validIds.add(m[1].trim());
    }
    const seenMissing = new Set<string>();
    for (const m of proseOnly.matchAll(FOOTNOTE_REF)) {
      const id = (m[1] ?? "").trim();
      if (!id || validIds.has(id) || seenMissing.has(id)) continue;
      seenMissing.add(id);
      out.push({
        code: "dangling_footnote",
        page,
        target: id,
        message: `Page "${page}" cites footnote [^${id}] with no matching sources[].id or [^${id}]: definition.`,
      });
    }
  }
  if (
    f &&
    typeof f.type === "string" &&
    f.type.trim().toLowerCase() === "attested computation"
  ) {
    const problems: string[] = [];
    if (!FM.isNonEmpty(f.runtime)) problems.push("missing runtime");
    if (
      FM.has(f, "computation") &&
      f.computation !== undefined &&
      f.computation !== null
    ) {
      if (!FM.isNonEmpty(f.computation)) {
        problems.push("invalid computation file path");
      } else {
        const rawRes = FM.resolveOkfPath(f.computation, page, true);
        let resolved: string | null = null;
        if (rawRes !== null) {
          try {
            resolved = validateRawBundlePath(rawRes);
          } catch {
            resolved = null;
          }
        }
        if (resolved === null) {
          problems.push("invalid computation file path");
        } else if (bundleFiles && !bundleFiles.has(resolved)) {
          problems.push(`missing computation file "${resolved}"`);
        }
      }
    } else {
      const inline = extractInlineComputationFence(body);
      if (!inline.found) {
        problems.push(
          "missing computation file or fenced code under Computation",
        );
      } else if (inline.fenceCount > 1) {
        problems.push("multiple computation blocks");
      }
    }
    if (problems.length) {
      out.push({
        code: "invalid_attested_computation",
        page,
        message:
          'Attested Computation "' + page + '": ' + problems.join(", ") + ".",
      });
    }
  }
  out.push(
    ...scanDlpLeaks(page, md),
    ...lintFencedBody(page, body, body.includes("```"), body.includes("\\|")),
  );
  const cl = existing ? proseOnly : "";
  if (existing && cl.includes("](")) {
    const dir = px.dirname(`/${page}`);
    const seen = new Set<string>();
    for (const m of cl.matchAll(MD_LINK)) {
      const raw = (m[1] ?? "").trim();
      const baseLink =
        raw && !raw.startsWith("#") && !EXT.test(raw)
          ? (raw.split("#", 1)[0]?.split("?", 1)[0] ?? "")
          : "";
      if (!baseLink.toLowerCase().endsWith(".md")) continue;
      const dec = FM.decodeSafe(baseLink);
      const res = (
        dec.startsWith("/") ? px.normalize(dec) : px.resolve(dir, dec)
      ).replace(/^\/+/u, "");
      if (existing.has(res)) {
        if (res !== page) onEx?.(res);
      } else if (px.basename(res).toLowerCase() !== "index.md") {
        onMiss?.(res);
        if (!seen.has(raw)) {
          seen.add(raw);
          out.push({
            code: "broken_link",
            page,
            target: raw,
            message: `Broken relative link "${raw}" in "${page}" (resolved to "${res}").`,
          });
        }
      }
    }
  }
  return out;
}
export const lintOkfPage = (
  p: string,
  md: string,
  o: LintOkfPageOptions = {},
) =>
  lintPageInternal(
    normRel(p),
    md,
    (o.now ?? new Date()).getTime(),
    o.existingPages,
    undefined,
    undefined,
    o.bundleFiles,
  );
export async function lintOkfBundle(
  b: OkfStorageBackend,
  o: LintOkfBundleOptions = {},
): Promise<OkfBundleLintReport> {
  const root = normalizeVirtualPath(o.rootPath ?? "/");
  const nowMs = (o.now ?? new Date()).getTime();
  const [paths, allFiles] = await Promise.all([
    FM.listWikiConceptPaths(b, root),
    collectAllFiles(b, root),
  ]);
  const allMd = allFiles.filter((p) => p.toLowerCase().endsWith(".md"));
  const pages = paths.map((p) => px.relative(root, p).replace(/^\/+/u, ""));
  const existing = new Set(allMd.map((p) => px.relative(root, p)));
  const bundleFiles = new Set(
    allFiles.map((p) => px.relative(root, p).replace(/^\/+/u, "")),
  );
  const contents = await Promise.all(paths.map((p) => b.read(p)));
  const inbound = new Map<string, number>(pages.map((p) => [p, 0]));
  const wanted = new Map<string, Set<string>>();
  const warnings: OkfLintWarning[] = [];
  pages.forEach((page, i) => {
    const linked = new Set<string>();
    warnings.push(
      ...lintPageInternal(
        page,
        contents[i]!,
        nowMs,
        existing,
        (t) => linked.add(t),
        (miss) =>
          (wanted.get(miss) ?? wanted.set(miss, new Set()).get(miss)!).add(
            page,
          ),
        bundleFiles,
      ),
    );
    for (const t of linked) inbound.set(t, (inbound.get(t) ?? 0) + 1);
  });
  const reservedPaths = allMd.filter((fp) => {
    const rel = px.relative(root, fp).replace(/^\/+/u, "");
    const base = px.basename(rel).toLowerCase();
    return (
      !FM.isRawPath(rel) &&
      (base === "log.md" || (base === "index.md" && rel.includes("/")))
    );
  });
  await Promise.all(
    reservedPaths.map(async (fp) => {
      const rel = px.relative(root, fp).replace(/^\/+/u, "");
      const md = await b.read(fp);
      if (FM.splitFrontmatter(md).block !== undefined) {
        warnings.push({
          code: "reserved_file_frontmatter",
          page: rel,
          message: `Reserved OKF metadata file "${rel}" must not contain YAML frontmatter.`,
        });
      }
    }),
  );
  if (pages.length > 1)
    for (const page of pages)
      if (
        page !== "quickstart.md" &&
        page !== "wiki/quickstart.md" &&
        (inbound.get(page) ?? 0) === 0
      )
        warnings.push({
          code: "orphan_page",
          page,
          message: `Orphan page "${page}" has no inbound links from other wiki pages.`,
        });
  const wantedPages = [...wanted.entries()]
    .map(([target, refs]) => {
      const referencedBy = [...refs].sort(FM.cmp);
      return { target, count: referencedBy.length, referencedBy };
    })
    .sort((a, b) => b.count - a.count || FM.cmp(a.target, b.target));
  return { pageCount: pages.length, warnings, wantedPages };
}
