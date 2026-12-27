import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  Claim,
  ClaimEvidence,
  ClaimOperation,
  GroundingIssue,
  PageClaims,
  ProposedClaimEvidence,
} from "@okf-kb/shared";
import * as FM from "./frontmatter.js";
import { isMissing, type OkfStorageBackend } from "./storage.js";
export const CODE_CLAIMS_SCHEMA_VERSION = 1;
export const REPOSITORY_EVIDENCE_PREFIX = "repo://";
export const DOCUMENT_EVIDENCE_PREFIX = "doc://";
export const WEB_EVIDENCE_PREFIX = "web://";
export const BUILTIN_EXTERNAL_EVIDENCE_SCHEMES = [
  "github",
  "gitlab",
  "feishu",
  "lark",
] as const;
const RP = REPOSITORY_EVIDENCE_PREFIX;
const DP = DOCUMENT_EVIDENCE_PREFIX;
const WP = WEB_EVIDENCE_PREFIX;
const CORE = new Set(["repo", "doc", "web"]);
const EXT_RE = /^([a-z][a-z0-9+.-]*):\/\//iu;
const LINE_RE = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/u;
const SHA_RE = /^[0-9a-f]{64}$/u;
const CTX = 3;
const LINE_PRE = "repo-lines-v1:sha256:";
const MANAGED = ["okf-source-", "openwiki-source-"];
export class ClaimsError extends Error {
  override name = "ClaimsError";
}
export class EvidenceResourceError extends ClaimsError {
  override name = "EvidenceResourceError";
}
export class EvidenceResolutionError extends ClaimsError {
  override name = "EvidenceResolutionError";
}
export class EvidenceSecurityError extends EvidenceResolutionError {
  override name = "EvidenceSecurityError";
}
export class ClaimSessionError extends ClaimsError {
  override name = "ClaimSessionError";
}
export type ClaimEvidenceResources = ReadonlyMap<string, readonly string[]>;
export type ResolvedEvidence = { evidence: ClaimEvidence; content: string };
export type EvidenceResolver = {
  resolve(r: string, prev?: string): Promise<ResolvedEvidence | null>;
};
export type RepositoryLineRange = { startLine: number; endLine: number };
export type RepositoryEvidenceResource = {
  path: string;
  range?: RepositoryLineRange;
};
export type DocumentEvidenceResource = {
  sourceId: string;
  pageNumber?: number;
};
export type DocumentSourcePage = { pageNumber: number; text: string };
export type DocumentSourceContent = {
  text: string;
  pages?: readonly DocumentSourcePage[];
  contentHash?: string;
};
export type DocumentSourceProvider = {
  getDocument(id: string): Promise<DocumentSourceContent | null>;
};
export type WebEvidenceResource = { url: string };
export type WebSnapshotContent = {
  url: string;
  content: string;
  contentHash?: string;
};
export type WebSnapshotProvider = {
  getSnapshot(url: string): Promise<WebSnapshotContent | null>;
};
export type ExternalEvidenceResource = {
  scheme: string;
  locator: string;
  fragment?: string;
  uri: string;
};
export type ExternalEvidenceContent = {
  content: string;
  contentHash?: string;
  sourceVersion?: string;
};
export type ExternalSourceProvider = {
  getExternalResource(
    uri: string,
    parsed: ExternalEvidenceResource,
  ): Promise<ExternalEvidenceContent | null>;
};
export type ExternalEvidenceResolverOptions = {
  provider: ExternalSourceProvider;
  allowedSchemes?: readonly string[];
};
export type RepositoryEvidenceResolverOptions = {
  rootDir: string;
  isIgnored?: (p: string) => boolean;
};
export type CompositeEvidenceResolverOptions = {
  repository?: EvidenceResolver;
  document?: EvidenceResolver;
  web?: EvidenceResolver;
  external?: EvidenceResolver;
  customResolvers?: ReadonlyMap<string, EvidenceResolver>;
};
export type ApplyClaimOperationsInput = {
  claims: readonly Claim[];
  operations: readonly ClaimOperation[];
  resolver: EvidenceResolver;
  createClaimId?: () => string;
};
export type ClaimsPreflightStore = {
  discoverPages(): Promise<string[]>;
  discoverClaimPages(): Promise<string[]>;
  loadPageClaims(page: string): Promise<PageClaims | null>;
};
export type ClaimsPreflightResult = {
  issues: GroundingIssue[];
  persisted: Map<string, PageClaims>;
  orphanPages: string[];
};
type Span = [number, number];
function rErr(m: string): never {
  throw new EvidenceResourceError(m);
}
function sErr(m: string): never {
  throw new EvidenceSecurityError(m);
}
function cErr(m: string): never {
  throw new ClaimSessionError(m);
}
const mkEv = (
  resource: string,
  version: string,
  content: string,
): ResolvedEvidence => ({ evidence: { resource, version }, content });
const hasCtrl = (v: string) => {
  for (let i = 0; i < v.length; i += 1)
    if (v.charCodeAt(i) <= 31 || v.charCodeAt(i) === 127) return true;
  return false;
};
const inside = (root: string, cand: string) => {
  const rel = path.relative(root, cand);
  return (
    rel.length > 0 &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
};
const noDup = (s: Set<string>, k: string, m: string) => {
  if (s.has(k)) cErr(m);
  s.add(k);
};
const canon = (v: string, lbl: string) => {
  if (!v.trim()) cErr(`${lbl} cannot be empty.`);
  if (v !== v.trim()) cErr(`${lbl} cannot contain surrounding whitespace.`);
};
const canonEv = (e: ClaimEvidence, pfx: string) => {
  canon(e.resource, `${pfx} evidence resource`);
  canon(e.version, `${pfx} evidence version`);
};
function parseUri(res: string, pre: string, dec: boolean, lbl: string) {
  if (!res.startsWith(pre)) rErr(`Unsupported ${lbl.toLowerCase()}: ${res}`);
  const b = res.slice(pre.length);
  const idx = b.indexOf("#");
  let main = idx === -1 ? b : b.slice(0, idx);
  let frag = idx === -1 ? undefined : b.slice(idx + 1);
  if (frag?.includes("#"))
    rErr(`${lbl} contains an unescaped fragment delimiter: ${res}`);
  if (dec) {
    try {
      main = decodeURIComponent(main);
      frag = frag === undefined ? undefined : decodeURIComponent(frag);
    } catch {
      rErr(`${lbl} contains invalid percent encoding: ${res}`);
    }
  }
  if (hasCtrl(main) || (frag !== undefined && hasCtrl(frag)))
    rErr(`${lbl} contains a control character: ${res}`);
  return { main, frag };
}
export function formatRepositoryEvidenceResource(
  r: RepositoryEvidenceResource,
): string {
  let enc = "";
  try {
    enc = r.path.split("/").map(encodeURIComponent).join("/");
  } catch {
    rErr("Repository evidence contains an invalid Unicode sequence.");
  }
  let frag = "";
  if (r.range) {
    const { startLine: a, endLine: b } = r.range;
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < a)
      rErr("Repository evidence line range is invalid.");
    frag = `#L${a}-L${b}`;
  }
  const f = `${RP}${enc}${frag}`;
  const p = parseRepositoryEvidenceResource(f);
  if (
    p.path !== r.path ||
    p.range?.startLine !== r.range?.startLine ||
    p.range?.endLine !== r.range?.endLine
  )
    rErr(`Repository evidence is not normalized: ${f}`);
  return f;
}
export function parseRepositoryEvidenceResource(
  res: string,
): RepositoryEvidenceResource {
  const { main, frag } = parseUri(
    res,
    RP,
    true,
    "Repository evidence resource",
  );
  const norm = path.posix
    .normalize(main.replace(/\\/gu, "/"))
    .replace(/^\.\//u, "");
  if (
    !norm ||
    norm === "." ||
    norm.startsWith("../") ||
    path.posix.isAbsolute(norm) ||
    /^[a-z]:\//iu.test(norm)
  )
    rErr(`Evidence path must remain inside the repository: ${res}`);
  if (/^(?:\.git|openwiki)(?:\/|$)/iu.test(norm))
    rErr(
      `Evidence cannot reference Git metadata or generated wiki output: ${res}`,
    );
  if (frag === undefined) return { path: norm };
  const m = LINE_RE.exec(frag);
  if (!m)
    rErr(`Evidence fragment must be a line range such as #L10-L24: ${res}`);
  const [a, b] = [+m[1]!, +(m[2] ?? m[1]!)];
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b))
    rErr(`Evidence line range exceeds the supported integer range: ${res}`);
  if (b < a) rErr(`Evidence line range must end at or after its start: ${res}`);
  return { path: norm, range: { startLine: a, endLine: b } };
}
export function parseDocumentEvidenceResource(
  res: string,
): DocumentEvidenceResource {
  const { main, frag } = parseUri(res, DP, true, "Document evidence resource");
  const sourceId = main.trim();
  if (
    !sourceId ||
    /[/\\]/u.test(sourceId) ||
    sourceId === "." ||
    sourceId === ".."
  )
    rErr(`Document evidence sourceId is invalid: ${res}`);
  if (frag === undefined) return { sourceId };
  const m = /^page-([1-9]\d*)$/u.exec(frag.trim());
  if (!m) rErr(`Document evidence fragment must match #page-N: ${res}`);
  const pageNumber = +m[1]!;
  if (!Number.isSafeInteger(pageNumber))
    rErr(`Document evidence page number exceeds safe integer bounds: ${res}`);
  return { sourceId, pageNumber };
}
export function formatDocumentEvidenceResource(
  r: DocumentEvidenceResource,
): string {
  const f = `${DP}${encodeURIComponent(r.sourceId)}${r.pageNumber === undefined ? "" : `#page-${r.pageNumber}`}`;
  parseDocumentEvidenceResource(f);
  return f;
}
export function parseWebEvidenceResource(res: string): WebEvidenceResource {
  if (!res.startsWith(WP)) rErr(`Unsupported web evidence resource: ${res}`);
  const raw = res.slice(WP.length).trim();
  if (!raw || hasCtrl(raw)) rErr(`Web evidence URL is invalid: ${res}`);
  let u!: URL;
  try {
    u = new URL(/^https?:\/\//iu.test(raw) ? raw : `https://${raw}`);
  } catch {
    rErr(`Web evidence URL is malformed: ${res}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    rErr(`Web evidence only supports http and https URLs: ${res}`);
  u.hash = "";
  return { url: u.toString() };
}
export const formatWebEvidenceResource = (r: WebEvidenceResource) =>
  `${WP}${parseWebEvidenceResource(`${WP}${r.url}`).url}`;
export const isExternalEvidenceUri = (
  res: string,
  allowed?: ReadonlySet<string>,
) => {
  const s = EXT_RE.exec(res)?.[1]?.toLowerCase();
  return Boolean(s && !CORE.has(s) && (!allowed || allowed.has(s)));
};
export function parseExternalEvidenceResource(
  res: string,
  o?: { allowedSchemes?: ReadonlySet<string> },
): ExternalEvidenceResource {
  const m = EXT_RE.exec(res);
  if (!m) rErr(`Unsupported external evidence resource: ${res}`);
  const scheme = m[1]!.toLowerCase();
  if (CORE.has(scheme))
    rErr(
      `Core evidence scheme "${scheme}://" cannot be parsed as an external resource: ${res}`,
    );
  if (o?.allowedSchemes && !o.allowedSchemes.has(scheme))
    rErr(`External evidence scheme "${scheme}://" is not allowed: ${res}`);
  const { main, frag: rf } = parseUri(res, m[0], false, "External evidence");
  const locator = main.trim();
  const frag = rf?.trim() || undefined;
  if (!locator)
    rErr(`External evidence locator or fragment is invalid: ${res}`);
  return {
    scheme,
    locator,
    ...(frag ? { fragment: frag } : {}),
    uri: `${scheme}://${locator}${frag ? `#${frag}` : ""}`,
  };
}
export const formatExternalEvidenceResource = (r: {
  scheme: string;
  locator: string;
  fragment?: string;
}) =>
  parseExternalEvidenceResource(
    `${r.scheme.toLowerCase()}://${r.locator}${r.fragment ? `#${r.fragment}` : ""}`,
  ).uri;
export function toPageLevelEvidenceResource(r: string): string {
  if (r.startsWith(RP))
    return formatRepositoryEvidenceResource({
      path: parseRepositoryEvidenceResource(r).path,
    });
  if (r.startsWith(DP))
    return formatDocumentEvidenceResource({
      sourceId: parseDocumentEvidenceResource(r).sourceId,
    });
  if (r.startsWith(WP))
    return formatWebEvidenceResource(parseWebEvidenceResource(r));
  if (isExternalEvidenceUri(r)) {
    const p = parseExternalEvidenceResource(r);
    return `${p.scheme}://${p.locator}`;
  }
  return r.split("#", 1)[0]!;
}
export async function synchronizeClaimSources(
  b: OkfStorageBackend,
  byPage: ClaimEvidenceResources,
  rootPath = "/",
): Promise<void> {
  const concepts = new Set(await FM.listWikiConceptPaths(b, rootPath));
  for (const p of [...byPage.keys()].sort(FM.cmp)) {
    if (!concepts.has(p)) continue;
    const c = await b.read(p);
    const rep = FM.repairOkfFrontmatter(c, p).content;
    const cur = FM.asRecArr(FM.parseFrontmatterFields(rep)?.sources).filter(
      (e) => FM.isNonEmpty(e.resource),
    );
    const kept = cur.filter(
      (e) =>
        typeof e.id !== "string" ||
        !MANAGED.some((x) => (e.id as string).startsWith(x)),
    );
    const seen = new Set(kept.map((e) => e.resource));
    const next = [
      ...kept,
      ...[...new Set((byPage.get(p) ?? []).map(toPageLevelEvidenceResource))]
        .sort(FM.cmp)
        .filter((r) => !seen.has(r))
        .map((resource) => ({
          id: `okf-source-${FM.sha256(resource).slice(0, 24)}`,
          resource,
        })),
    ];
    const proj = isDeepStrictEqual(cur, next)
      ? rep
      : FM.repairOkfFrontmatter(FM.setOkfSources(rep, next), p).content;
    if (proj !== c) await b.write(p, proj);
  }
}
export class RepositoryEvidenceResolver implements EvidenceResolver {
  private readonly rootDir: string;
  private realRoot?: Promise<string>;
  private readonly isIgnored?: (p: string) => boolean;
  constructor(o: RepositoryEvidenceResolverOptions) {
    if (!path.isAbsolute(o.rootDir))
      rErr("Repository evidence root must be absolute.");
    this.rootDir = path.resolve(o.rootDir);
    this.isIgnored = o.isIgnored;
  }
  async resolve(res: string, prev?: string): Promise<ResolvedEvidence | null> {
    const p = parseRepositoryEvidenceResource(res);
    const canon = formatRepositoryEvidenceResource(p);
    if (this.isIgnored?.(p.path))
      rErr(`Evidence path is excluded by ignore rules: ${p.path}`);
    const abs = path.resolve(this.rootDir, p.path);
    const rel = path.relative(this.rootDir, abs);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
      rErr(`Evidence path escapes the repository: ${p.path}`);
    let src: string;
    try {
      const m = await lstat(abs);
      if (m.isSymbolicLink())
        sErr(`Evidence cannot reference a symbolic link: ${p.path}`);
      if (!m.isFile()) return null;
      this.realRoot ??= realpath(this.rootDir).catch((e) =>
        sErr(
          `Unable to resolve repository root ${this.rootDir}: ${FM.errMsg(e)}`,
        ),
      );
      const rr = await this.realRoot;
      const phys = await realpath(abs);
      if (!inside(rr, phys) || phys !== path.resolve(rr, p.path))
        sErr(
          `Evidence path traverses a symbolic link or filesystem alias: ${p.path}`,
        );
      src = await readFile(phys, "utf8");
    } catch (e) {
      if (isMissing(e)) return null;
      if (e instanceof EvidenceResolutionError) throw e;
      throw new EvidenceResolutionError(
        `Unable to read evidence ${p.path}: ${FM.errMsg(e)}`,
      );
    }
    return p.range
      ? resolveLineRange(p.path, src, p.range.startLine, p.range.endLine, prev)
      : mkEv(canon, `repo-file-v1:sha256:${FM.sha256(src)}`, src);
  }
}
export class DocumentEvidenceResolver implements EvidenceResolver {
  constructor(private readonly provider: DocumentSourceProvider) {}
  async resolve(res: string): Promise<ResolvedEvidence | null> {
    const p = parseDocumentEvidenceResource(res);
    const doc = await this.provider.getDocument(p.sourceId);
    if (!doc) return null;
    const canon = formatDocumentEvidenceResource(p);
    if (p.pageNumber === undefined)
      return mkEv(
        canon,
        `doc-v1:sha256:${doc.contentHash ?? FM.sha256(doc.text)}`,
        doc.text,
      );
    const txt =
      doc.pages?.find((x) => x.pageNumber === p.pageNumber)?.text ??
      (!doc.pages && p.pageNumber === 1 ? doc.text : undefined);
    return txt === undefined
      ? null
      : mkEv(canon, `doc-page-v1:sha256:${FM.sha256(txt)}`, txt);
  }
}
export class WebEvidenceResolver implements EvidenceResolver {
  constructor(private readonly provider: WebSnapshotProvider) {}
  async resolve(res: string): Promise<ResolvedEvidence | null> {
    const p = parseWebEvidenceResource(res);
    const s = await this.provider.getSnapshot(p.url);
    return s
      ? mkEv(
          formatWebEvidenceResource(p),
          `web-v1:sha256:${s.contentHash ?? FM.sha256(s.content)}`,
          s.content,
        )
      : null;
  }
}
export class ExternalEvidenceResolver implements EvidenceResolver {
  private readonly provider: ExternalSourceProvider;
  private readonly allowed?: ReadonlySet<string>;
  constructor(i: ExternalSourceProvider | ExternalEvidenceResolverOptions) {
    this.provider = "provider" in i ? i.provider : i;
    this.allowed =
      "provider" in i && i.allowedSchemes
        ? new Set(i.allowedSchemes.map((s) => s.toLowerCase()))
        : undefined;
  }
  async resolve(res: string): Promise<ResolvedEvidence | null> {
    const p = parseExternalEvidenceResource(res, {
      allowedSchemes: this.allowed,
    });
    const base = `${p.scheme}://${p.locator}`;
    const r =
      (await this.provider.getExternalResource(p.uri, p)) ??
      (p.fragment
        ? await this.provider.getExternalResource(base, {
            scheme: p.scheme,
            locator: p.locator,
            uri: base,
          })
        : null);
    if (!r) return null;
    let c = r.content;
    const m = p.fragment ? LINE_RE.exec(p.fragment) : null;
    if (m) {
      const ls = splitLines(r.content);
      const end = +(m[2] ?? m[1]!);
      if (end > ls.length) return null;
      c = ls.slice(+m[1]! - 1, end).join("");
    }
    return mkEv(
      p.uri,
      `${p.scheme}-v1:sha256:${p.fragment && c !== r.content ? FM.sha256(c) : (r.contentHash ?? FM.sha256(c))}`,
      c,
    );
  }
}
export class CompositeEvidenceResolver implements EvidenceResolver {
  private readonly map = new Map<string, EvidenceResolver>();
  private readonly external?: EvidenceResolver;
  constructor(o: CompositeEvidenceResolverOptions) {
    if (o.repository) this.map.set(RP, o.repository);
    if (o.document) this.map.set(DP, o.document);
    if (o.web) this.map.set(WP, o.web);
    this.external = o.external;
    for (const [k, v] of o.customResolvers ?? []) this.map.set(k, v);
  }
  async resolve(res: string, prev?: string): Promise<ResolvedEvidence | null> {
    for (const [k, r] of this.map)
      if (res.startsWith(k)) return r.resolve(res, prev);
    if (this.external && isExternalEvidenceUri(res))
      return this.external.resolve(res, prev);
    rErr(`No evidence resolver configured for resource: ${res}`);
  }
}
export function cacheEvidenceResolver(
  resolver: EvidenceResolver,
): EvidenceResolver {
  const c = new Map<string, Promise<ResolvedEvidence | null>>();
  return {
    resolve(res, prev) {
      const k = JSON.stringify([res, prev]);
      let p = c.get(k);
      if (!p) c.set(k, (p = resolver.resolve(res, prev)));
      return p;
    },
  };
}
export const cloneClaims = (claims: readonly Claim[]): Claim[] =>
  claims.map((c) => ({ ...c, evidence: c.evidence.map((e) => ({ ...e })) }));
export async function applyClaimOperations(
  input: ApplyClaimOperationsInput,
): Promise<Claim[]> {
  if (!input.operations.length)
    cErr("A claim mutation requires at least one operation.");
  const makeId =
    input.createClaimId ?? (() => `claim_${randomUUID().replaceAll("-", "")}`);
  const ids = new Set<string>();
  for (const c of input.claims) {
    canon(c.id, "Claim id");
    noDup(ids, c.id, `Duplicate claim id: ${c.id}`);
    canon(c.statement, `Claim ${c.id} statement`);
    if (!c.evidence.length)
      cErr(`Claim ${c.id} requires at least one evidence resource.`);
    const seen = new Set<string>();
    for (const e of c.evidence) {
      canonEv(e, `Claim ${c.id}`);
      noDup(seen, e.resource, `Claim ${c.id} repeats evidence ${e.resource}`);
    }
  }
  const work = cloneClaims(input.claims);
  const targeted = new Set<string>();
  for (const op of input.operations) {
    if (op.op !== "add") {
      canon(op.id, `${op.op[0]!.toUpperCase()}${op.op.slice(1)} claim id`);
      noDup(
        targeted,
        op.id,
        `Claim ${op.id} is targeted more than once in one batch.`,
      );
      if (!ids.has(op.id)) cErr(`Unknown claim id: ${op.id}`);
    }
    if (op.op === "add" || op.op === "update") {
      if (
        op.op === "update" &&
        op.statement === undefined &&
        op.evidence === undefined
      )
        cErr("An update requires a statement or evidence change.");
      if (op.statement !== undefined && !op.statement.trim())
        cErr("Claim statement cannot be empty.");
      if (op.evidence !== undefined) {
        if (!op.evidence.length)
          cErr("A claim requires at least one evidence resource.");
        for (const p of op.evidence)
          canon(p.resource, "Proposed evidence resource");
      }
    }
  }
  const resolver = cacheEvidenceResolver(input.resolver);
  const resolved = new Map<number, ClaimEvidence[]>();
  for (const [i, op] of input.operations.entries()) {
    if (op.op === "retract") continue;
    const list: readonly (ProposedClaimEvidence | ClaimEvidence)[] =
      op.op === "add"
        ? op.evidence
        : op.op === "update" && op.evidence !== undefined
          ? op.evidence
          : work.find((c) => c.id === op.id)!.evidence;
    const evs: ClaimEvidence[] = [];
    const inR = new Set<string>();
    const outR = new Set<string>();
    for (const item of list) {
      noDup(inR, item.resource, `Claim evidence repeats ${item.resource}`);
      const r = await resolver.resolve(
        item.resource,
        "version" in item ? item.version : undefined,
      );
      if (!r) cErr(`Evidence does not resolve: ${item.resource}`);
      canonEv(r.evidence, "Resolved");
      noDup(
        outR,
        r.evidence.resource,
        `Claim evidence resolves to duplicate resource ${r.evidence.resource}`,
      );
      evs.push(r.evidence);
    }
    resolved.set(i, evs);
  }
  for (const [i, op] of input.operations.entries()) {
    if (op.op === "add") {
      let id = "";
      for (let a = 0; a < 10 && !id; a += 1) {
        const cand = makeId();
        canon(cand, "Generated claim id");
        if (!ids.has(cand)) {
          ids.add(cand);
          id = cand;
        }
      }
      if (!id) cErr("Unable to allocate a unique claim identifier.");
      work.push({
        id,
        statement: op.statement.trim(),
        evidence: resolved.get(i)!,
      });
      continue;
    }
    const idx = work.findIndex((c) => c.id === op.id);
    if (idx === -1) cErr(`Unknown claim id: ${op.id}`);
    if (op.op === "retract") work.splice(idx, 1);
    else
      work[idx] = {
        id: op.id,
        statement:
          op.op === "update" && op.statement !== undefined
            ? op.statement.trim()
            : work[idx]!.statement,
        evidence: resolved.get(i)!,
      };
  }
  return cloneClaims(work);
}
export const createMapClaimsPreflightStore = (
  pages: readonly string[],
  byPage: ReadonlyMap<string, PageClaims>,
): ClaimsPreflightStore => ({
  discoverPages: async () => [...pages].sort(FM.cmp),
  discoverClaimPages: async () => [...byPage.keys()].sort(FM.cmp),
  loadPageClaims: async (p) => byPage.get(p) ?? null,
});
export async function runClaimsPreflight(
  store: ClaimsPreflightStore,
  resolver: EvidenceResolver,
): Promise<ClaimsPreflightResult> {
  const pages = await store.discoverPages();
  const persisted = new Map<string, PageClaims>();
  for (const p of pages) {
    const pc = await store.loadPageClaims(p);
    if (pc) persisted.set(p, pc);
  }
  const pageSet = new Set(pages);
  const orphanPages = (await store.discoverClaimPages())
    .filter((p) => !pageSet.has(p))
    .sort(FM.cmp);
  const issues: GroundingIssue[] = [];
  const cached = cacheEvidenceResolver(resolver);
  for (const page of pages)
    for (const c of persisted.get(page)?.claims ?? []) {
      const [stale, unres]: [string[], string[]] = [[], []];
      for (const ev of c.evidence) {
        const cur = await cached.resolve(ev.resource, ev.version).catch((e) => {
          if (e instanceof EvidenceSecurityError) return null;
          throw e;
        });
        if (!cur) unres.push(ev.resource);
        else if (cur.evidence.version !== ev.version) stale.push(ev.resource);
      }
      if (unres.length || stale.length)
        issues.push({
          page,
          kind: unres.length ? "unresolved" : "stale",
          claimId: c.id,
          resources: (unres.length ? unres : stale).sort(),
        });
    }
  issues.sort(
    (a, b) =>
      FM.cmp(a.page, b.page) ||
      FM.cmp(a.kind, b.kind) ||
      FM.cmp(a.claimId, b.claimId),
  );
  return { issues, persisted, orphanPages };
}
const splitLines = (src: string): string[] =>
  src.match(/[^\n]*\n|[^\n]+/gu) ?? [];
const fmtSpan = (p: string, [s, e]: Span) =>
  formatRepositoryEvidenceResource({
    path: p,
    range: { startLine: s + 1, endLine: e },
  });
function makeRange(p: string, ls: readonly string[], [s, e]: Span) {
  const content = ls.slice(s, e).join("");
  const [pre, post] = [Math.max(0, s - CTX), Math.min(ls.length, e + CTX)];
  const meta = {
    selectedLineCount: e - s,
    firstSelectedLineHash: FM.sha256(ls[s]!),
    lastSelectedLineHash: FM.sha256(ls[e - 1]!),
    precedingContextLineCount: s - pre,
    precedingContextHash: FM.sha256(ls.slice(pre, s).join("")),
    followingContextLineCount: post - e,
    followingContextHash: FM.sha256(ls.slice(e, post).join("")),
  };
  return mkEv(
    fmtSpan(p, [s, e]),
    `${LINE_PRE}${FM.sha256(content)}:${Buffer.from(JSON.stringify(meta), "utf8").toString("base64url")}`,
    content,
  );
}
function parseRangeVer(v?: string) {
  if (!v?.startsWith(LINE_PRE)) return null;
  const b = v.slice(LINE_PRE.length);
  const sep = b.indexOf(":");
  const ch = sep === -1 ? "" : b.slice(0, sep);
  if (!SHA_RE.test(ch)) return null;
  try {
    const r: unknown = JSON.parse(
      Buffer.from(b.slice(sep + 1), "base64url").toString("utf8"),
    );
    const okI = (x: unknown, lo: number, hi: number) =>
      typeof x === "number" && Number.isSafeInteger(x) && x >= lo && x <= hi;
    if (
      !FM.isRecord(r) ||
      Object.keys(r).length !== 7 ||
      !okI(r.selectedLineCount, 1, Number.MAX_SAFE_INTEGER) ||
      !okI(r.precedingContextLineCount, 0, CTX) ||
      !okI(r.followingContextLineCount, 0, CTX)
    )
      return null;
    const hs = [
      r.firstSelectedLineHash,
      r.lastSelectedLineHash,
      r.precedingContextHash,
      r.followingContextHash,
    ];
    if (!hs.every((x) => typeof x === "string" && SHA_RE.test(x))) return null;
    return [
      ch,
      r.selectedLineCount as number,
      r.precedingContextLineCount as number,
      r.followingContextLineCount as number,
      ...(hs as [string, string, string, string]),
    ] as const;
  } catch {
    return null;
  }
}
function resolveLineRange(
  fp: string,
  src: string,
  start: number,
  end: number,
  prevVer?: string,
): ResolvedEvidence | null {
  const ls = splitLines(src);
  const hinted: Span | null = end <= ls.length ? [start - 1, end] : null;
  const p = parseRangeVer(prevVer);
  if (!p || !prevVer) return hinted ? makeRange(fp, ls, hinted) : null;
  const [ch, n, preN, postN, fH, lH, preH, postH] = p;
  const hS = (a: number, b: number) => FM.sha256(ls.slice(a, b).join(""));
  const ctxOk = (pos: number, cnt: number, h: string, edge: boolean) =>
    cnt === 0
      ? edge
      : pos >= 0 && pos + cnt <= ls.length && hS(pos, pos + cnt) === h;
  let hit: Span | null = null;
  if (hinted && hinted[1] - hinted[0] === n && hS(hinted[0], hinted[1]) === ch)
    hit = hinted;
  else {
    const hs = ls.map(FM.sha256);
    const hits: Span[] = [];
    for (let i = 0; i + n <= ls.length; i += 1)
      if (hs[i] === fH && hs[i + n - 1] === lH && hS(i, i + n) === ch)
        hits.push([i, i + n]);
    const ctx =
      hits.length === 1
        ? hits
        : hits.filter(
            ([s, e]) =>
              ctxOk(s - preN, preN, preH, s === 0) &&
              ctxOk(e, postN, postH, e === ls.length),
          );
    if (ctx.length === 1) hit = ctx[0]!;
  }
  if (hit)
    return mkEv(fmtSpan(fp, hit), prevVer, ls.slice(hit[0], hit[1]).join(""));
  const bounds = (cnt: number, h: string, before: boolean) => {
    if (cnt === 0) return [before ? 0 : ls.length];
    const out: number[] = [];
    for (let i = 0; i + cnt <= ls.length; i += 1)
      if (hS(i, i + cnt) === h) out.push(before ? i + cnt : i);
    return out;
  };
  let chg: Span | null = null;
  for (const s of bounds(preN, preH, true))
    for (const e of bounds(postN, postH, false))
      if (e > s) {
        if (chg) return null;
        chg = [s, e];
      }
  return chg ? makeRange(fp, ls, chg) : null;
}
