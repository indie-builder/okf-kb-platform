import path from "node:path";
import * as FM from "./frontmatter.js";
import {
  normalizeVirtualPath,
  normRel,
  type OkfStorageBackend,
} from "./storage.js";
const px = path.posix;
const FENCED = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu;
const MD_LINK = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
const EXT = /^[a-z][a-z0-9+.-]*:/iu;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const INVIS =
  /\u00ad|\u034f|\u061c|\u180e|\u200b|\u200c|\u200d|\u200e|\u200f|[\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const TABLE_WL = /\[\[[^\]]*\\\|[^\]]*\]\]/gu;
const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})(.*)$/u;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/u;
const FLOW_DIR =
  /^(?:subgraph|end|direction|style|linkStyle|classDef|class|click|accTitle|accDescr)(?:\s|:|$)/u;
const STOP = new Set("the and for with that this from".split(" "));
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
  | "table_escaped_pipe";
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
};
export type DuplicateCheckExistingPage = {
  path: string;
  title: string;
  description?: string;
  tags?: readonly string[];
  body: string;
};
export type PreparedDuplicateEntry = {
  path: string;
  title: string;
  titleNorm: string;
  titleTokens: ReadonlySet<string>;
  bodyTokens: ReadonlySet<string>;
  structureTokens: ReadonlySet<string>;
};
export type DetectDuplicatePagesOptions = {
  threshold?: number;
  limit?: number;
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
  return {
    path: normRel(p.path),
    title: p.title,
    titleNorm: p.title.trim().toLowerCase(),
    titleTokens: tokenize(p.title),
    bodyTokens: tokenize(`${p.description ?? ""}\n${cl}`),
    structureTokens: tokenize([...hs, ...(p.tags ?? [])].join("\n")),
  };
}
export function detectDuplicatePagesPrepared(
  c: DuplicateCheckCandidateInput,
  prepared: ReadonlyArray<PreparedDuplicateEntry>,
  o: DetectDuplicatePagesOptions = {},
): DuplicateCandidate[] {
  const th = o.threshold ?? 0.42;
  const cp = c.path ? normRel(c.path) : undefined;
  const { block, body } = FM.splitFrontmatter(c.markdown);
  const f = FM.parseFrontmatterBlock(block);
  const cand = prepareDuplicateEntry({
    path: cp ?? "",
    title: c.title,
    description: typeof f?.description === "string" ? f.description : "",
    tags: FM.readTags(f?.tags),
    body,
  });
  return prepared
    .flatMap((ex): DuplicateCandidate[] => {
      if (cp !== undefined && ex.path === cp) return [];
      const tS =
        cand.titleNorm && cand.titleNorm === ex.titleNorm
          ? 1
          : jaccard(cand.titleTokens, ex.titleTokens);
      const bS = jaccard(cand.bodyTokens, ex.bodyTokens);
      const sS = jaccard(cand.structureTokens, ex.structureTokens);
      const score = Number((0.45 * tS + 0.35 * bS + 0.2 * sS).toFixed(4));
      if (score < th) return [];
      const rs = [
        tS >= 0.3 && `Title similarity ${Math.round(tS * 100)}%`,
        bS >= 0.25 && `Content token overlap ${Math.round(bS * 100)}%`,
        sS >= 0.25 && `Heading/tag overlap ${Math.round(sS * 100)}%`,
      ].filter((x): x is string => Boolean(x));
      return [
        {
          path: ex.path,
          title: ex.title,
          score,
          reasons: rs.length
            ? rs
            : [`Combined similarity ${Math.round(score * 100)}%`],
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
function lintPageInternal(
  page: string,
  md: string,
  nowMs: number,
  existing?: ReadonlySet<string>,
  onEx?: (t: string) => void,
  onMiss?: (t: string) => void,
): OkfLintWarning[] {
  const out: OkfLintWarning[] = [];
  const { block, body } = FM.splitFrontmatter(md);
  const f = FM.parseFrontmatterBlock(block);
  if (f && FM.isNonEmpty(f.stale_after)) {
    const dm = ISO_DATE.exec(f.stale_after.trim());
    const ms = dm
      ? Date.UTC(+dm[1]!, +dm[2]! - 1, +dm[3]!, 23, 59, 59, 999)
      : Date.parse(f.stale_after.trim());
    if (!Number.isNaN(ms) && ms < nowMs)
      out.push({
        code: "expired_stale_after",
        page,
        staleAfter: f.stale_after,
        message: `Page "${page}" expired stale_after date (${f.stale_after}).`,
      });
  }
  if (f && FM.isRecord(f.generated) && FM.isNonEmpty(f.generated.at)) {
    const gAt = f.generated.at.trim();
    const gMs = Date.parse(gAt);
    if (!Number.isNaN(gMs)) {
      let bestMs = -Infinity;
      let bestAt: string | undefined;
      for (const e of FM.asRecArr(f.verified)) {
        if (!FM.isNonEmpty(e.at)) continue;
        const ms = Date.parse(e.at.trim());
        if (!Number.isNaN(ms) && ms > bestMs) {
          bestMs = ms;
          bestAt = e.at.trim();
        }
      }
      if (bestAt !== undefined && gMs > bestMs)
        out.push({
          code: "stale_verification",
          page,
          message: `Page "${page}" was generated (${gAt}) after its latest verification (${bestAt}).`,
        });
    }
  }
  out.push(
    ...scanDlpLeaks(page, md),
    ...lintFencedBody(page, body, body.includes("```"), body.includes("\\|")),
  );
  const cl = existing ? stripFenced(body) : "";
  if (existing && cl.includes("](")) {
    const dir = px.dirname(`/${page}`);
    const seen = new Set<string>();
    for (const m of cl.matchAll(MD_LINK)) {
      const raw = (m[1] ?? "").trim();
      const base =
        raw && !raw.startsWith("#") && !EXT.test(raw)
          ? (raw.split("#", 1)[0]?.split("?", 1)[0] ?? "")
          : "";
      if (!base.toLowerCase().endsWith(".md")) continue;
      const dec = FM.decodeSafe(base);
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
  );
export async function lintOkfBundle(
  b: OkfStorageBackend,
  o: LintOkfBundleOptions = {},
): Promise<OkfBundleLintReport> {
  const root = normalizeVirtualPath(o.rootPath ?? "/");
  const nowMs = (o.now ?? new Date()).getTime();
  const paths = await FM.listWikiConceptPaths(b, root);
  const pages = paths.map((p) => px.relative(root, p).replace(/^\/+/u, ""));
  const existing = new Set(pages);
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
      ),
    );
    for (const t of linked) inbound.set(t, (inbound.get(t) ?? 0) + 1);
  });
  if (pages.length > 1)
    for (const page of pages)
      if (page !== "quickstart.md" && (inbound.get(page) ?? 0) === 0)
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
