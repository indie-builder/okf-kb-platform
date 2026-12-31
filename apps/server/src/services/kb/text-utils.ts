import { SCENARIO_KEY, DOMAIN_OWNER_KEY } from "@okf-kb/shared";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type {
  KbCitation as AgentCitation,
  KbQaStreamEvent,
  SourceReadRange,
  WikiPlan,
} from "@okf-kb/agent-runtime";
import * as okf from "@okf-kb/okf-core";
import { publicationState } from "@okf-kb/shared";
import type * as S from "@okf-kb/shared";
import { badRequest, conflict, payloadTooLarge } from "../errors.js";

const EXT_RE = /^[a-z][a-z0-9+.-]*:/iu;
const FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/u;
const LINK_RE = /(`+)(?:(?!\1)[^\n])+\1|(!?\[[^\]\n]*\]\()([^)\n]+)(\))/gu;
const MGD_RE = /^okf-kb\//u;
const CJK_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const FAQ_STRIP =
  /[^\p{Letter}\p{Number}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\s]/gu;
const CODE_TYPES = new Set(["git", "github", "gitlab"]);
const FAQ_STOP = new Set(
  "a an the is are was were be do does did can could should would how what where when why who to of in on for with at by from i we you".split(
    " ",
  ),
);
export const FORBIDDEN_REPO_SEGMENTS = new Set([
  ".git",
  "node_modules",
  "..",
  ".",
]);

export interface PageEnrichMeta {
  aliases: string[];
  tags: string[];
  noteType: string;
  status?: string;
  supersededBy?: string;
  trustTier: okf.OkfTrustTier;
  isStale: boolean;
}
export interface CompileCheckpoint {
  plan?: WikiPlan;
  completedPages?: string[];
}

export function clean<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as T;
}

export const makeId = (pre: string, len = 12) =>
  `${pre}_${randomUUID().replaceAll("-", "").slice(0, len)}`;
export const sha256Hex = (d: string | Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(d).digest("hex");
export const nextUpdatedAt = (prev?: string) => {
  const now = new Date().toISOString();
  return prev && now === prev
    ? new Date(Date.parse(now) + 1).toISOString()
    : now;
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown) =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;
const strArr = (v: unknown) =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : undefined;

export const isPreparedDuplicateEntryList = (
  v: unknown,
): v is okf.PreparedDuplicateEntry[] =>
  Array.isArray(v) &&
  (!v.length ||
    (isObj(v[0]) &&
      (v[0] as { titleTokens?: unknown }).titleTokens instanceof Set));

export class InMemorySnapshotBackend implements okf.OkfStorageBackend {
  private readonly files: Map<string, string>;
  private readonly assetPaths = new Set<string>();
  private readonly dirs = new Map<string, okf.OkfFileEntry[]>();

  constructor(files: Map<string, string>, extraFiles: Iterable<string> = []) {
    this.files = files;
    const map = new Map<string, Map<string, okf.OkfFileEntry>>([
      ["/", new Map()],
    ]);
    const dirOf = (d: string) => map.get(d) ?? map.set(d, new Map()).get(d)!;
    const addEntry = (vp: string, size?: number) => {
      const norm = okf.normalizeVirtualPath(vp);
      const parts = norm.slice(1).split("/");
      let dir = "/";
      for (let i = 0; i < parts.length - 1; i += 1) {
        const child = dir === "/" ? `/${parts[i]!}` : `${dir}/${parts[i]!}`;
        dirOf(dir).set(child, { path: child, isDir: true });
        dirOf(child);
        dir = child;
      }
      dirOf(dir).set(norm, {
        path: norm,
        isDir: false,
        ...(size !== undefined ? { size } : {}),
      });
    };
    for (const [vp, content] of files)
      addEntry(vp, Buffer.byteLength(content, "utf8"));
    for (const vp of extraFiles) {
      const norm = okf.normalizeVirtualPath(vp);
      if (this.files.has(norm)) continue;
      this.assetPaths.add(norm);
      addEntry(norm);
    }
    for (const [d, m] of map)
      this.dirs.set(
        d,
        Array.from(m.values()).sort((a, b) => a.path.localeCompare(b.path)),
      );
  }

  async read(p: string) {
    const c = this.files.get(okf.normalizeVirtualPath(p));
    if (c === undefined) throw new Error(`File not found in snapshot: ${p}`);
    return c;
  }
  async write() {
    throw new Error("InMemorySnapshotBackend is read-only.");
  }
  async delete() {
    throw new Error("InMemorySnapshotBackend is read-only.");
  }
  async list(d = "/") {
    return this.dirs.get(okf.normalizeVirtualPath(d)) ?? [];
  }
  async exists(p: string) {
    const n = okf.normalizeVirtualPath(p);
    return this.files.has(n) || this.assetPaths.has(n) || this.dirs.has(n);
  }
  getFile(p: string) {
    return this.files.get(okf.normalizeVirtualPath(p));
  }
  getBundleFiles() {
    const out = new Set<string>();
    for (const vp of this.files.keys()) out.add(vp.replace(/^\/+/u, ""));
    for (const vp of this.assetPaths) out.add(vp.replace(/^\/+/u, ""));
    return out;
  }
  getMarkdownFiles() {
    const out: Array<{ path: string; content: string }> = [];
    for (const [vp, content] of this.files)
      if (vp.toLowerCase().endsWith(".md"))
        out.push({ path: vp.replace(/^\/+/u, ""), content });
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

function extractSupersededByRefs(f: Record<string, unknown>): string[] {
  return [f.superseded_by, f["x-kc-superseded_by"], f["x-kc-superseded-by"]]
    .flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v : []))
    .filter((i): i is string => typeof i === "string")
    .map((s) => {
      const t = s.trim();
      const w = /^\[\[([^\]]+)\]\]$/u.exec(t)?.[1];
      return w
        ? ((w.split(/\\?\|/u, 1)[0] ?? "").split("#", 1)[0] ?? "").trim()
        : t;
    })
    .filter(Boolean);
}

export async function extractPageEnrichMeta(
  md: string,
  cleanPath: string,
  nodeId: string,
  exists: (vp: string) => Promise<boolean>,
): Promise<PageEnrichMeta> {
  const f = okf.parseFrontmatterFields(md) ?? {};
  const status = nonEmpty(f.status);
  const aliases = okf.readAliases(f.aliases);
  const tags = okf.readTags(f.tags, true);
  const noteType = nonEmpty(f.type) ?? "Reference";
  const trustTier = okf.deriveTrustTier(f);
  const isStale = okf.isStaleOkf(f);
  const refs = extractSupersededByRefs(f);
  let supersededBy = refs[0];
  const fileDir = path.posix.dirname(`/${cleanPath}`);
  for (const r of refs) {
    if (EXT_RE.test(r)) continue;
    const base = r.split("#", 1)[0]?.split("?", 1)[0]?.trim();
    if (!base) continue;
    let dec: string;
    try {
      dec = decodeURIComponent(base);
    } catch {
      dec = base;
    }
    const rel = dec.startsWith("/")
      ? path.posix.normalize(dec)
      : path.posix.resolve(fileDir, dec);
    for (const id of new Set([
      rel.replace(/^\/+/u, "").replace(/\.md$/iu, ""),
      dec.replace(/^\/+/u, "").replace(/\.md$/iu, ""),
    ])) {
      if (id && id !== nodeId && (await exists(`${id}.md`))) {
        supersededBy = id;
        return clean({
          aliases,
          tags,
          noteType,
          status,
          supersededBy,
          trustTier,
          isStale,
        });
      }
    }
  }
  return clean({
    aliases,
    tags,
    noteType,
    status,
    supersededBy,
    trustTier,
    isStale,
  });
}

export const extractFaqPageId = (p: string) =>
  /^faq\/([^/]+)$/u.exec(p.trim().replace(/^\/+/u, ""))?.[1] ?? null;
export const extractSourceChunkPageId = (p: string) =>
  /^sources\/([^/]+)$/u.exec(p.trim().replace(/^\/+/u, ""))?.[1] ?? null;

export function scoreFaqMatch(
  query: string,
  faq: Pick<S.KbFaq, "question" | "similarQuestions">,
) {
  const norm = (t: string) =>
    t
      .normalize("NFKC")
      .toLowerCase()
      .replace(FAQ_STRIP, " ")
      .replace(/\s+/gu, " ")
      .trim();
  const q = norm(query);
  if (!q) return 0;
  const words = (s: string) =>
    new Set(
      Array.from(s.matchAll(/[a-z0-9]+/gu), (m) => m[0]).filter(
        (t) => t.length >= 2 && !FAQ_STOP.has(t),
      ),
    );
  const cjk = (s: string) => {
    const out = new Set<string>();
    for (const run of s.match(CJK_RUN) ?? []) {
      const ch = Array.from(run);
      if (ch.length === 1) out.add(ch[0]!);
      else
        for (let i = 0; i < ch.length - 1; i += 1)
          out.add(`${ch[i]}${ch[i + 1]}`);
    }
    return out;
  };
  const ov = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
    if (!a.size || !b.size) return { j: 0, d: 0 };
    let n = 0;
    for (const x of a) if (b.has(x)) n += 1;
    return { j: n / (a.size + b.size - n), d: (2 * n) / (a.size + b.size) };
  };
  const score = (c: string) => {
    if (!c) return 0;
    if (q === c) return 1;
    const [mn, mx] = [
      Math.min(q.length, c.length),
      Math.max(q.length, c.length),
    ];
    CJK_RE.lastIndex = 0;
    if (mn >= (CJK_RE.test(q) ? 2 : 3) && (c.includes(q) || q.includes(c)))
      return Math.min(0.99, 0.95 + 0.04 * (mn / mx));
    const [qw, cw, qc, cc] = [words(q), words(c), cjk(q), cjk(c)];
    const comb = ov(new Set([...qw, ...qc]), new Set([...cw, ...cc]));
    return Math.max(comb.j, ov(qw, cw).j, ov(qc, cc).d * 0.92, comb.d * 0.85);
  };
  let best = score(norm(faq.question));
  for (const s of faq.similarQuestions) best = Math.max(best, score(norm(s)));
  return Math.round(best * 1000) / 1000;
}

const hasControlChar = (s: string) =>
  Array.from(s).some((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return c <= 0x1f || (c >= 0x7f && c <= 0x9f);
  });

export function normalizePagePath(raw: string) {
  if (
    typeof raw !== "string" ||
    !raw ||
    raw.trim() !== raw ||
    raw.includes("\\") ||
    hasControlChar(raw)
  ) {
    throw badRequest(`Invalid OKF page path: ${String(raw)}`);
  }
  const stripped = raw.startsWith("./")
    ? raw.slice(2)
    : raw.startsWith("/")
      ? raw.slice(1)
      : raw;
  if (
    !stripped ||
    stripped.trim() !== stripped ||
    /^[A-Za-z]:\//u.test(stripped)
  ) {
    throw badRequest(`Invalid OKF page path: ${raw}`);
  }
  const segs = stripped.split("/");
  if (
    segs.some(
      (seg) =>
        !seg ||
        seg.trim() !== seg ||
        seg === "." ||
        seg === ".." ||
        seg.startsWith("."),
    )
  ) {
    throw badRequest(`Invalid OKF page path: ${raw}`);
  }
  if (!stripped.toLowerCase().endsWith(".md")) {
    throw badRequest(`OKF page path must be a .md file path: ${raw}`);
  }
  const canonical = okf.normalizeVirtualPath(stripped).replace(/^\/+/u, "");
  if (canonical !== stripped) {
    throw badRequest(`Invalid OKF page path: ${raw}`);
  }
  return canonical;
}

const badDot = (p: string) =>
  p.split("/").some((s) => !s || s === "." || s === ".." || s.startsWith("."));

export const MAX_BUNDLE_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_BUNDLE_TOTAL_BYTES = 16 * 1024 * 1024;

const UTF8_BUNDLE_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

export function normalizeBundleFilePath(raw: string): string {
  try {
    return okf.validateRawBundlePath(raw);
  } catch (err) {
    throw badRequest(
      err instanceof Error ? err.message : `Invalid OKF bundle path: "${raw}"`,
    );
  }
}

export function assertNoCaseInsensitivePathCollisions(
  incomingPaths: Iterable<string>,
  existingPaths: Iterable<string> = [],
): void {
  const incomingLower = new Map<string, string>();
  for (const p of incomingPaths) {
    const lower = p.toLowerCase();
    const prev = incomingLower.get(lower);
    if (prev !== undefined) {
      throw badRequest(
        prev === p
          ? `Duplicate bundle file path: "${p}"`
          : `Case-insensitive duplicate bundle file path: "${prev}" and "${p}"`,
      );
    }
    incomingLower.set(lower, p);
  }
  const existingLower = new Map<string, string[]>();
  for (const existing of existingPaths) {
    const lower = existing.toLowerCase();
    const list = existingLower.get(lower);
    if (list) list.push(existing);
    else existingLower.set(lower, [existing]);
  }
  for (const [lower, incoming] of incomingLower) {
    for (const existing of existingLower.get(lower) ?? []) {
      if (existing !== incoming) {
        throw conflict(
          `Case-insensitive path collision between "${incoming}" and existing path "${existing}".`,
          { path: incoming, existingPath: existing },
        );
      }
    }
  }
}

export function assertNoBundlePathCollisions(paths: Iterable<string>): void {
  const seen = new Set<string>();
  const dirs = new Map<string, string>();
  for (const p of paths) {
    if (seen.has(p)) {
      throw badRequest(`Duplicate bundle file path: "${p}"`);
    }
    seen.add(p);
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join("/");
      const dirLower = dir.toLowerCase();
      if (!dirs.has(dirLower)) dirs.set(dirLower, dir);
    }
  }
  for (const p of seen) {
    const dir = dirs.get(p.toLowerCase());
    if (dir !== undefined) {
      throw badRequest(
        `Bundle path collision between file "${p}" and directory "${dir}/".`,
      );
    }
  }
}

export function decodeBundleFileBytes(file: {
  path: string;
  content: string;
  encoding?: "utf8" | "base64";
}): Uint8Array {
  let bytes: Uint8Array;
  if (file.encoding === "base64") {
    try {
      bytes = okf.decodeStrictBase64(file.content);
    } catch (err) {
      throw badRequest(
        `Invalid base64 content for "${file.path}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    bytes = new Uint8Array(Buffer.from(file.content, "utf8"));
  }
  if (bytes.byteLength > MAX_BUNDLE_FILE_BYTES) {
    throw payloadTooLarge(
      `Bundle file "${file.path}" exceeds maximum allowed size (${MAX_BUNDLE_FILE_BYTES} bytes).`,
    );
  }
  return bytes;
}

export function assertBundleTotalBytes(totalBytes: number): void {
  if (totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    throw payloadTooLarge(
      `Total bundle size exceeds maximum allowed size (${MAX_BUNDLE_TOTAL_BYTES} bytes).`,
    );
  }
}

export function prepareIncomingBundleFiles(
  files: ReadonlyArray<{
    path: string;
    content: string;
    encoding?: "utf8" | "base64";
  }>,
): Map<string, { bytes: Uint8Array; text?: string }> {
  const incoming = new Map<string, { bytes: Uint8Array; text?: string }>();
  const seenLower = new Map<string, string>();
  let totalBytes = 0;
  for (const f of files) {
    const p = normalizeBundleFilePath(f.path);
    if (incoming.has(p)) {
      throw badRequest(`Duplicate bundle file path: "${p}"`);
    }
    const lower = p.toLowerCase();
    const prev = seenLower.get(lower);
    if (prev !== undefined) {
      throw badRequest(
        `Case-insensitive duplicate bundle file path: "${prev}" and "${p}"`,
      );
    }
    seenLower.set(lower, p);
    const bytes = decodeBundleFileBytes({ ...f, path: p });
    totalBytes += bytes.byteLength;
    assertBundleTotalBytes(totalBytes);
    const isMd = p.toLowerCase().endsWith(".md");
    const text = isMd
      ? f.encoding === "base64"
        ? okf.isLosslessUtf8(bytes)
          ? UTF8_BUNDLE_DECODER.decode(bytes)
          : undefined
        : f.content.includes("\0")
          ? undefined
          : f.content
      : undefined;
    incoming.set(p, { bytes, text });
  }
  assertNoBundlePathCollisions(incoming.keys());
  return incoming;
}

export function normalizeImportFilePath(raw: string) {
  const t = raw.trim();
  const p = t.replaceAll("\\", "/");
  if (!t || t.startsWith("/") || t.startsWith("\\") || badDot(p))
    throw badRequest(`Invalid OKF import path: "${raw}"`);
  if (!p.toLowerCase().endsWith(".md"))
    throw badRequest(`OKF import path must end with .md: "${raw}"`);
  return p;
}

export function normalizeMovablePagePath(raw: string) {
  const t = raw.trim().replaceAll("\\", "/").replace(/^\/+/u, "");
  if (!t) throw badRequest(`OKF page path must be a .md file path: ${raw}`);
  if (badDot(t)) throw badRequest(`Invalid OKF page path: "${raw}"`);
  if (!t.toLowerCase().endsWith(".md"))
    throw badRequest(`OKF page path must be a .md file path: ${raw}`);
  if (!okf.isWikiConceptPath(t))
    throw badRequest(`Reserved OKF file cannot be moved: "${t}"`);
  return t;
}

function rewriteLinksOutsideFences(
  md: string,
  srcPath: string,
  transform: (target: string, isRoot: boolean) => string | null,
) {
  const srcDir = path.posix.dirname(`/${srcPath}`);
  let [changed, inFm, fCh, fLen] = [false, false, null as string | null, 0];
  const decode = (v: string) =>
    v.replace(/%[0-9a-fA-F]{2}(?:%[0-9a-fA-F]{2})*/gu, (seq) =>
      new TextDecoder("utf-8", { fatal: false }).decode(
        new Uint8Array(
          seq
            .slice(1)
            .split("%")
            .map((h) => Number.parseInt(h, 16)),
        ),
      ),
    );
  const out = md.split("\n").map((line, i) => {
    const cr = line.endsWith("\r") ? "\r" : "";
    const raw = cr ? line.slice(0, -1) : line;
    if (i === 0 && raw.trim() === "---") {
      inFm = true;
      return line;
    }
    if (inFm) {
      if (raw.trim() === "---" || raw.trim() === "...") inFm = false;
      return line;
    }
    if (fCh) {
      if (new RegExp(`^[ ]{0,3}${fCh}{${fLen},}[ \\t]*$`, "u").test(raw)) {
        fCh = null;
        fLen = 0;
      }
      return line;
    }
    const open = FENCE_RE.exec(raw);
    if (
      open?.[1] &&
      (open[1][0] !== "`" || !raw.slice(open[0].length).includes("`"))
    ) {
      [fCh, fLen] = [open[1][0]!, open[1].length];
      return line;
    }
    const upd = raw.replace(LINK_RE, (full, ticks, pre, inside, suf) => {
      if (ticks || !pre || !inside || !suf || pre.startsWith("!")) return full;
      const m = /^(\s*)(?:<([^>\n]+)>|([^\s)]+))([\s\S]*)$/u.exec(inside);
      if (!m) return full;
      const isAngle = m[2] !== undefined;
      const href = m[2] ?? m[3] ?? "";
      const idxs = [href.indexOf("#"), href.indexOf("?")].filter(
        (x) => x !== -1,
      );
      const split = idxs.length ? Math.min(...idxs) : -1;
      const pathPart = split === -1 ? href : href.slice(0, split);
      if (!pathPart || EXT_RE.test(pathPart)) return full;
      const dec = decode(pathPart);
      if (!dec.toLowerCase().endsWith(".md")) return full;
      const isRoot = dec.startsWith("/");
      const virt = isRoot
        ? path.posix.normalize(dec)
        : path.posix.resolve(srcDir, dec);
      if (!virt.startsWith("/") || virt === "/.." || virt.startsWith("/../"))
        return full;
      const next = transform(virt.slice(1), isRoot);
      if (next === null) return full;
      const fmtP = isAngle
        ? next
        : next
            .split("/")
            .map((s) => (/[\s()<>]/u.test(s) ? encodeURIComponent(s) : s))
            .join("/");
      const fmtH = `${fmtP}${split === -1 ? "" : href.slice(split)}`;
      const rep = `${pre}${m[1] ?? ""}${isAngle ? `<${fmtH}>` : fmtH}${m[4] ?? ""}${suf}`;
      if (rep !== full) changed = true;
      return rep;
    });
    return `${upd}${cr}`;
  });
  return { content: changed ? out.join("\n") : md, changed };
}

export function rewriteMovedPageLinks(
  md: string,
  fromP: string,
  toP: string,
  dirChanged: boolean,
  rewriteSelf: boolean,
) {
  if (!dirChanged && !rewriteSelf) return md;
  const toDir = path.posix.dirname(`/${toP}`);
  return rewriteLinksOutsideFences(md, fromP, (target, isRoot) => {
    const isSelf = target === fromP;
    if (!dirChanged && !isSelf) return null;
    const eff = isSelf && rewriteSelf ? toP : target;
    return isRoot
      ? isSelf && rewriteSelf
        ? `/${eff}`
        : null
      : path.posix.relative(toDir, `/${eff}`);
  }).content;
}

export const rewriteReferencingPageLinks = (
  md: string,
  refP: string,
  fromP: string,
  toP: string,
) => {
  const rewrite = rewriteLinksOutsideFences(md, refP, (t, r) =>
    t !== fromP
      ? null
      : r
        ? `/${toP}`
        : path.posix.relative(path.posix.dirname(`/${refP}`), `/${toP}`),
  );
  const info = okf.readScenario(okf.parseFrontmatterFields(md) ?? {});
  if (
    !info ||
    (info.domain !== fromP && !info.steps.some((s) => s.page === fromP))
  )
    return rewrite;
  const steps = info.steps.map((s) =>
    s.page === fromP ? { ...s, page: toP } : s,
  );
  return {
    content: okf.setFrontmatterValue(rewrite.content, SCENARIO_KEY, {
      ...info,
      domain: info.domain === fromP ? toP : info.domain,
      steps,
    }),
    changed: true,
  };
};

export const normalizeSearchMode = (
  m?: S.KbSearchMode | string,
): S.KbSearchMode => (m === "bm25" || m === "exact" ? m : "graph");
export const slugify = (v: string, fb: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64) || `${fb}-${randomUUID().slice(0, 6)}`;

export const extractOkfSources = (v: unknown): S.OkfSource[] =>
  Array.isArray(v)
    ? v.flatMap((e): S.OkfSource[] =>
        isObj(e) && nonEmpty(e.resource)
          ? [
              clean({
                ...e,
                resource: e.resource as string,
                id: nonEmpty(e.id),
                label: nonEmpty(e.label) ?? nonEmpty(e.title),
              }),
            ]
          : [],
      )
    : [];

export const extractSingleActorEvent = (
  v: unknown,
): S.OkfActorEvent | undefined =>
  isObj(v) && nonEmpty(v.by)
    ? clean({ by: v.by as string, at: nonEmpty(v.at), note: nonEmpty(v.note) })
    : undefined;

export const extractActorEvents = (v: unknown): S.OkfActorEvent[] =>
  (Array.isArray(v) ? v : v ? [v] : []).flatMap((i) => {
    const p = extractSingleActorEvent(i);
    return p ? [p] : [];
  });

export function preparePageEdit(
  previous: string | null,
  markdown: string,
  rel: string,
  language: string,
) {
  const repaired = okf.repairOkfFrontmatter(
    markdown,
    rel,
    okf.resolveConceptTypeLabel(language),
  );
  const fields = okf.parseFrontmatterFields(repaired.content) ?? {};
  if (okf.readScenario(fields) === null)
    throw badRequest(
      "场景元数据无效，请检查 x-okfkb-scenario 中的业务域、负责人和核验步骤",
    );
  if (previous === null || okf.deriveTrustTier(fields) === "unverified")
    return repaired;
  const old = okf.parseFrontmatterFields(previous) ?? {};
  const changedScenario =
    (fields[SCENARIO_KEY] ||
      old[SCENARIO_KEY] ||
      fields[DOMAIN_OWNER_KEY] ||
      old[DOMAIN_OWNER_KEY]) &&
    ["title", "aliases", "sources", DOMAIN_OWNER_KEY, SCENARIO_KEY].some(
      (k) => !isDeepStrictEqual(fields[k], old[k]),
    );
  if (
    changedScenario ||
    okf.splitFrontmatter(previous).body !==
      okf.splitFrontmatter(repaired.content).body
  ) {
    repaired.content = okf.bumpGeneratedAt(
      repaired.content,
      new Date().toISOString(),
    );
  }
  return repaired;
}

export function buildOkfPage(rawPath: string, markdown: string): S.OkfPage {
  const p = rawPath.replace(/^\/+/u, "");
  const f = okf.parseFrontmatterFields(markdown) ?? {};
  const tags = Array.isArray(f.tags)
    ? f.tags.filter((t): t is string => Boolean(nonEmpty(t)))
    : [];
  const aliases = okf.readAliases(f.aliases);
  const supersededBy = extractSupersededByRefs(f)[0];
  return clean({
    path: p,
    title: nonEmpty(f.title) ?? path.posix.basename(p, ".md"),
    type: nonEmpty(f.type) ?? "Reference",
    description: nonEmpty(f.description),
    tags,
    aliases,
    status: nonEmpty(f.status),
    trustTier: okf.deriveTrustTier(f),
    isStale: okf.isStaleOkf(f),
    staleAfterMs: okf.parseOkfTimestampMs(f.stale_after) ?? undefined,
    supersededBy,
    domainOwner: nonEmpty(f[DOMAIN_OWNER_KEY]),
    scenario: okf.readScenario(f),
    sources: extractOkfSources(f.sources),
    verified: extractActorEvents(f.verified),
    generated: extractSingleActorEvent(f.generated),
    markdown,
    versionHash: sha256Hex(markdown),
  });
}

export const isStableStatus = (status: unknown): boolean =>
  typeof status === "string" && status.trim().toLowerCase() === "stable";

export const isProtectedOkfPage = (
  page: Pick<S.OkfPage, "status" | "verified">,
): boolean => isStableStatus(page.status) || page.verified.length > 0;

export const hasHumanVerification = (ev: readonly S.OkfActorEvent[]) =>
  ev.some((e) => !MGD_RE.test(e.by));
export const resolveHumanVerifierId = (
  explicit?: string,
  fallback?: string,
) => {
  if (explicit?.trim()) return explicit.trim();
  const base = (fallback ?? "").trim().replace(/^human:/u, "");
  const sanitized = base
    .replace(/[^A-Za-z0-9._@-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return sanitized || "reviewer";
};

export function matchesIfMatchHeader(
  header: string,
  etag: string | null,
  hash: string | null,
  exists: boolean,
) {
  const t = header.trim();
  if (!t || !exists) return false;
  if (t === "*") return true;
  const norm = etag?.replace(/^W\//u, "").replace(/^"|"$/gu, "") ?? null;
  return t.split(",").some((part) => {
    const tok = part.trim().replace(/^W\//u, "");
    const unq = tok.replace(/^"|"$/gu, "");
    return (
      (etag !== null && (tok === etag || unq === norm)) ||
      (hash !== null && unq === hash)
    );
  });
}

export async function prependKbLogEntry(
  fs: okf.OkfStorageBackend,
  entry: { at?: string; action: string; summary: string },
) {
  const cur = (await fs.exists("/log.md")) ? await fs.read("/log.md") : "";
  const date = (entry.at ?? new Date().toISOString()).slice(0, 10);
  await fs.write(
    "/log.md",
    okf.prependOkfLogEntry(cur, entry.action, entry.summary, date),
  );
}

export function extractCompileCheckpoint(
  options: Record<string, unknown>,
): CompileCheckpoint | null {
  if (!isObj(options.checkpoint)) return null;
  const rec = options.checkpoint;
  let plan: WikiPlan | undefined;
  if (isObj(rec.plan) && Array.isArray(rec.plan.pages)) {
    const pages = rec.plan.pages.flatMap((e) =>
      isObj(e) && typeof e.path === "string" && typeof e.title === "string"
        ? [
            clean({
              path: e.path,
              title: e.title,
              type: typeof e.type === "string" ? e.type : undefined,
              purpose: typeof e.purpose === "string" ? e.purpose : "",
              seedSourceIds: strArr(e.seedSourceIds),
              relatedPages: strArr(e.relatedPages),
              instructions: strArr(e.instructions),
            }),
          ]
        : [],
    );
    plan = clean({
      summary:
        typeof rec.plan.summary === "string" ? rec.plan.summary : undefined,
      pages,
    });
  }
  const completedPages = strArr(rec.completedPages)?.filter((x) => x.trim());
  return !plan && !completedPages?.length
    ? null
    : clean({ plan, completedPages });
}

export function sanitizeRepoRelativePath(raw: string) {
  if (!raw || raw.includes("\0")) return null;
  const norm = raw.trim().replaceAll("\\", "/");
  if (!norm || norm.startsWith("/") || /^[a-zA-Z]:/u.test(norm)) return null;
  const segs = norm
    .replace(/^(?:\.\/)+/u, "")
    .replace(/\/+$/u, "")
    .split("/");
  return !segs[0] || segs.some((s) => !s || FORBIDDEN_REPO_SEGMENTS.has(s))
    ? null
    : segs.join("/");
}

export const assertSafeRepoRelativePath = (raw: string) => {
  const c = sanitizeRepoRelativePath(raw);
  if (!c) throw new Error(`Invalid or forbidden repository path: ${raw}`);
  return c;
};

export const assertSafeRepoDir = (raw: string) => {
  const t = raw
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/gu, "");
  return !t || t === "." ? "" : assertSafeRepoRelativePath(t);
};

export function buildRepoPatternMatcher(
  pattern: string,
): (fp: string) => boolean {
  if (!pattern.includes("*") && !pattern.includes("?")) {
    const needle = pattern.toLowerCase();
    return (fp) => fp.toLowerCase().includes(needle);
  }
  const esc = pattern
    .replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*\*/gu, "\0")
    .replace(/\*/gu, "[^/]*")
    .replace(/\?/gu, "[^/]")
    .replaceAll("\0", ".*");
  const re = new RegExp(`^${esc}$`, "iu");
  return (fp) =>
    re.test(fp) || (!pattern.includes("/") && re.test(path.posix.basename(fp)));
}

export async function walkRepoFilesSafe(root: string, maxFiles: number) {
  const out: Array<{ path: string; bytes: number }> = [];
  const walk = async (dir: string, pre: string) => {
    if (out.length >= maxFiles) return;
    const entries = (
      await readdir(dir, { withFileTypes: true }).catch(() => [])
    ).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= maxFiles) break;
      if (e.isSymbolicLink() || FORBIDDEN_REPO_SEGMENTS.has(e.name)) continue;
      const rel = pre ? `${pre}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith(".")) await walk(abs, rel);
        continue;
      }
      const info = e.isFile() ? await stat(abs).catch(() => null) : null;
      if (info && info.size > 0 && info.size <= 512 * 1024)
        out.push({ path: rel, bytes: info.size });
    }
  };
  await walk(root, "");
  return out;
}

export function sliceSourceText(content: string, r?: SourceReadRange) {
  if (!r) return content;
  if (r.startLine !== undefined || r.endLine !== undefined) {
    const ls = content.split(/\r?\n/u);
    return ls
      .slice(
        Math.max(1, r.startLine ?? 1) - 1,
        Math.min(ls.length, r.endLine ?? ls.length),
      )
      .join("\n");
  }
  return r.startChar !== undefined || r.endChar !== undefined
    ? content.slice(Math.max(0, r.startChar ?? 0), r.endChar ?? content.length)
    : content;
}

export const mapCitation = (c: AgentCitation): S.KbCitation =>
  clean({
    index: c.index,
    kbId: c.kbId,
    kbName: c.kbName || undefined,
    kbMode: c.kbMode || undefined,
    page: c.pagePath,
    section: c.sectionAnchor || undefined,
    heading: c.sectionHeading || undefined,
    ref: c.sectionAnchor ? `${c.pagePath}#${c.sectionAnchor}` : c.pagePath,
    title: c.title,
    excerpt: c.excerpt || undefined,
    trustStatus: c.trustStatus,
    verifiedAt: c.verifiedAt || undefined,
    generatedAt: c.generatedAt || undefined,
    sources: c.sources,
  });

export function computeKbSourceStats(
  kbMode: S.KnowledgeBase["mode"],
  sources: readonly S.DataSource[],
  syncConns: readonly { type: string }[],
) {
  const byType: Record<string, number> = {};
  const entries = sources.length
    ? sources.map((s) =>
        (typeof s.metadata.connectorType === "string"
          ? s.metadata.connectorType
          : s.type
        ).toLowerCase(),
      )
    : syncConns.map((c) => c.type.toLowerCase());
  let [codeSources, docSources] = [0, 0];
  for (const t of entries) {
    byType[t] = (byType[t] ?? 0) + 1;
    if (CODE_TYPES.has(t)) codeSources += 1;
    else docSources += 1;
  }
  const totalSources = entries.length;
  const codeRatio = totalSources
    ? Math.round((codeSources / totalSources) * 1000) / 1000
    : kbMode === "code"
      ? 1
      : 0;
  const dominantSource = Object.entries(byType).sort(
    (a, b) => b[1] - a[1],
  )[0]?.[0];
  return clean({
    totalSources,
    codeSources,
    docSources,
    codeRatio,
    byType,
    dominantSource,
  });
}

export function computePageTrustMetadata(
  page: Pick<
    S.OkfPageSummary,
    | "verified"
    | "generated"
    | "trustTier"
    | "isStale"
    | "status"
    | "staleAfterMs"
    | "supersededBy"
  >,
  issues: readonly S.GroundingIssue[],
) {
  const driftIssueCount = issues.filter((i) => i.kind === "stale").length;
  const unresolvedIssueCount = issues.filter(
    (i) => i.kind === "unresolved",
  ).length;
  const generatedAt = page.generated?.at;
  const verifiedAt = page.verified
    .filter((e) => e.by.startsWith("human:"))
    .map((e) => e.at)
    .filter((a): a is string => Boolean(a))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const stage = publicationState(page);
  const verOk = stage === "current" && page.trustTier === "human-reviewed";
  const trustStatus: S.CitationTrustStatus =
    driftIssueCount || page.isStale || stage === "expired"
      ? "stale"
      : unresolvedIssueCount
        ? "unresolved"
        : verOk
          ? "verified"
          : "generated";
  return clean({
    trustStatus,
    verifiedAt,
    generatedAt,
    driftIssueCount,
    unresolvedIssueCount,
  });
}

export function deriveStarterQuestions(p: {
  kb: S.KnowledgeBase;
  effectiveProfile: S.EffectiveQaProfile;
  pages: readonly S.OkfPageSummary[];
  sources: readonly S.DataSource[];
  indexMarkdown: string | null;
  qaConfig: S.KbQaConfig;
}) {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (q?: string | false) => {
    const t = q ? q.trim() : "";
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  };
  (p.qaConfig.pinnedQuestions ?? []).forEach(add);
  if (p.qaConfig.autoStarterQuestions === false) return out.slice(0, 6);
  const isCode = p.effectiveProfile === "code";
  const topics = p.indexMarkdown
    ? Array.from(
        p.indexMarkdown.matchAll(/\[([^\]]{2,80})\]\(([^)]+\.md)\)/gu),
        (m) => m[1]?.trim() ?? "",
      ).filter((t) => t && t.toLowerCase() !== "index")
    : [];
  const re = isCode
    ? /architecture|api|reference|runtime|design/u
    : /guide|runbook|overview|sop|workflow|policy|concept/u;
  const rank = (x: S.OkfPageSummary) =>
    Number(!re.test(`${x.type} ${x.path}`.toLowerCase()));
  const sorted = p.pages
    .filter((page) => publicationState(page) === "current")
    .sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  const [t1, t2, n] = [
    sorted[0]?.title ?? topics[0] ?? p.sources[0]?.name,
    sorted[1]?.title ?? topics[1] ?? p.sources[1]?.name,
    p.kb.name,
  ];
  (p.kb.language.startsWith("zh")
    ? isCode
      ? [
          t1 && "《" + t1 + "》涉及哪些核心调用？请标出源码位置。",
          t2 && "《" + t2 + "》里的接口怎样使用？",
          "用 Mermaid 展示" + n + "的模块关系。",
          n + "有哪些常见的故障点？",
        ]
      : [
          t1 && "《" + t1 + "》中最重要的结论是什么？",
          t2 && "哪些条件会影响《" + t2 + "》中的做法？",
          "查阅" + n + "时，应该先读哪些文档？",
          n + "中哪些内容已经有了新版本？",
        ]
    : isCode
      ? [
          t1 &&
            `Trace the architecture and execution flow of "${t1}" with file references`,
          t2 && `Explain the key APIs, interfaces, and symbols in "${t2}"`,
          `Draw a Mermaid architecture diagram showing how core modules in "${n}" interact`,
          `What are the key extension points and failure modes in "${n}"?`,
        ]
      : [
          t1 && `Summarize the step-by-step SOP and prerequisites in "${t1}"`,
          t2 &&
            `List the core rules, exceptions, and caveats documented in "${t2}"`,
          `Give a grounded overview of the main topics covered in "${n}"`,
          `Which guidelines or workflows in "${n}" have important edge cases to watch for?`,
        ]
  ).forEach(add);
  return out.slice(0, 4);
}

export function mapAgentStreamEvent(e: KbQaStreamEvent): S.KbAskStreamEvent {
  if (e.type === "tool_call")
    return { type: "tool_call", tool: e.tool, input: toRecord(e.input) };
  if (e.type === "tool_result" || e.type === "delta") return e;
  if (e.type === "citations")
    return { type: "citations", citations: e.citations.map(mapCitation) };
  return {
    type: "done",
    answer: e.answer,
    citations: e.citations.map(mapCitation),
    mode: e.mode,
  };
}

export const computeUploadRawHash = (i: {
  type: string;
  rawBytes?: Uint8Array;
  contentBase64?: string;
  content?: string;
}) =>
  i.type !== "upload"
    ? null
    : i.rawBytes
      ? sha256Hex(i.rawBytes)
      : i.contentBase64
        ? sha256Hex(Buffer.from(i.contentBase64, "base64"))
        : i.content !== undefined
          ? sha256Hex(i.content)
          : null;

export const toRecord = (v: unknown): Record<string, unknown> =>
  isObj(v) ? v : v === undefined ? {} : { value: v };
export const estimateTokens = (t: string) =>
  t
    ? Math.ceil(
        (t.match(CJK_RE)?.length ?? 0) / 1.5 +
          (t.length - (t.match(CJK_RE)?.length ?? 0)) / 4,
      )
    : 0;

export function trimTextToTokenBudget(text: string, maxTokens: number) {
  const full = estimateTokens(text);
  if (full <= maxTokens)
    return { content: text, tokens: full, truncated: false };
  if (maxTokens <= 0) return { content: "", tokens: 0, truncated: true };
  const fit = (s: string, pre = "", suf = "") => {
    let [lo, hi] = [0, s.length];
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (estimateTokens(`${pre}${s.slice(0, mid)}${suf}`) <= maxTokens)
        lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const suf = "\n… [truncated]";
  if (maxTokens <= estimateTokens(suf) + 2) {
    const content = text.slice(0, fit(text)).trimEnd();
    return { content, tokens: estimateTokens(content), truncated: true };
  }
  const kept: string[] = [];
  for (const para of text.split(/\n{2,}/u)) {
    const pre = kept.length ? `${kept.join("\n\n")}\n\n` : "";
    if (estimateTokens(`${pre}${para}${suf}`) <= maxTokens) {
      kept.push(para);
      continue;
    }
    const ls: string[] = [];
    for (const l of para.split("\n")) {
      if (
        estimateTokens(
          `${pre}${ls.length ? `${ls.join("\n")}\n` : ""}${l}${suf}`,
        ) <= maxTokens
      )
        ls.push(l);
      else break;
    }
    const slice = ls.length
      ? ls.join("\n")
      : para.slice(0, fit(para, pre, suf)).trimEnd();
    const content = slice
      ? `${pre}${slice}${suf}`
      : kept.length
        ? `${kept.join("\n\n")}${suf}`
        : suf.trimStart();
    return { content, tokens: estimateTokens(content), truncated: true };
  }
  const content = `${kept.join("\n\n")}${suf}`;
  return { content, tokens: estimateTokens(content), truncated: true };
}
