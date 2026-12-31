import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { type LookupFunction, isIP } from "node:net";
import path from "node:path";
import type * as S from "@okf-kb/shared";
import { ConnectorPluginManifestSchema } from "@okf-kb/shared";
import type { Logger } from "../../lib/logger.js";

export type Obj = Record<string, unknown>;
export type Hdrs = Record<string, string>;
export type Dict = Partial<Record<string, string>>;
type ResKind = S.ExternalResourceItem["kind"];
type ResList = S.ExternalResourceItem[];
type ResTuple = [string, string, string, ResKind, string?, string?];
export type JsonGet = <T>(
  u: string,
) => Promise<{ status: number; headers: Headers; data: T }>;

export interface ExternalSyncItem {
  externalUri: string;
  legacyExternalUris?: string[];
  filename: string;
  title: string;
  content: string;
  contentHash: string;
  sourceVersion?: string;
  mimeType?: string;
  metadata: Obj;
}
export interface ExternalFetchResult {
  added: ExternalSyncItem[];
  updated: ExternalSyncItem[];
  deleted: string[];
  deletedLegacyUris?: Record<string, string[]>;
  presentExternalUris?: string[];
  skipped: number;
  nextCursor: Obj | null;
  truncated?: boolean;
  truncationReason?: "page_budget" | "transient_failure";
  totalDiscovered?: number;
}
export type SyncBatchWriter = (
  items: Pick<ExternalFetchResult, "added" | "updated">,
) => Promise<void>;
export interface ConnectorSourceIdentity {
  key: string;
  defaultName: string;
  defaultDescription?: string;
}
export interface ConnectorPlugin<TConfig extends Obj = Obj> {
  readonly manifest: S.ConnectorPluginManifest;
  validateConfig(raw: Obj): TConfig;
  validateDiscoveryConfig?(raw: Obj): TConfig;
  maskConfig(config: TConfig): S.SyncConnectionConfigSummary;
  canonicalIdentity?(config: TConfig): ConnectorSourceIdentity;
  canonicalIdentityFromRaw?(raw: Obj): ConnectorSourceIdentity | null;
  testConnection(config: TConfig): Promise<S.TestSyncConnectionResponse>;
  listResources(c: TConfig, parentId?: string): Promise<ResList>;
  fetchChanges(
    c: TConfig,
    cur: Obj | null,
    m: S.SyncMode,
    write?: SyncBatchWriter,
  ): Promise<ExternalFetchResult>;
}

export const DEFAULT_TEXT_EXTENSIONS: readonly string[] =
  ".md .mdx .txt .rst .adoc .json .yaml .yml .toml .ts .tsx .js .jsx .py .go .rs .java .sql .sh .html .csv".split(
    " ",
  );
const SYNC_BATCH_SIZE = 200;
export const DEFAULT_FETCH_CONCURRENCY = 6;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const FKEYS = "key label type group placeholder helpText defaultValue".split(
  " ",
);
function deny(msg: string, cause?: unknown): never {
  throw cause !== undefined ? new Error(msg, { cause }) : new Error(msg);
}
export const str = (v: unknown, fb = "") => (typeof v === "string" ? v : fb);
export const tryOr = <T>(fn: () => T, fb: T): T => {
  try {
    return fn();
  } catch {
    return fb;
  }
};
export const omitEmpty = <T extends Obj>(o: T) =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== ""),
  );
export const qs = (o: Obj) => `${new URLSearchParams(omitEmpty(o) as Hdrs)}`;
export const mapRes = <T>(
  list: readonly T[] | undefined,
  to: (x: T) => ResTuple | null,
): ResList =>
  (list ?? []).flatMap((x) => {
    const r = to(x);
    if (!r) return [];
    const [id, name, p, kind, url, updatedAt] = r;
    return [{ id, name, path: p, kind, ...omitEmpty({ url, updatedAt }) }];
  });
export const formatMarkdownTable = (rows: readonly (readonly string[])[]) =>
  rows.length
    ? [rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)]
        .map((r) => `| ${r.join(" | ")} |`)
        .join("\n")
    : "";
export const parseFields = (t: string): S.ConnectorConfigField[] =>
  t
    .trim()
    .split("\n")
    .map((l) => {
      const p = l.trim().split("|");
      const o: Obj = { required: p[7] === "1" };
      for (let i = 0; i < 7; i += 1) if (p[i]) o[FKEYS[i]!] = p[i];
      return o as unknown as S.ConnectorConfigField;
    });
export const safeDecodeUri = (s: string) =>
  tryOr(() => decodeURIComponent(s), s);
export const tryParseHttpUrl = (s: string) => {
  const t = s.trim();
  if (!/^https?:\/\/[^/\s]/iu.test(t)) return null;
  const u = tryOr(() => new URL(t), null);
  return u && (u.protocol === "http:" || u.protocol === "https:") && u.hostname
    ? u
    : null;
};
export function parseTreePath(segs: readonly string[]) {
  if (segs[0] !== "tree" || !segs[1]) return {};
  const sub = segs
    .slice(2)
    .join("/")
    .replace(/^\/+|\/+$/gu, "");
  return { branch: segs[1], ...(sub ? { pathPrefixes: [sub] } : {}) };
}
export const hashContent = (t: string) =>
  new Bun.CryptoHasher("sha256").update(t).digest("hex");
export const isRecord = (v: unknown): v is Obj =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);
export const normalizePathPrefixes = (p?: readonly string[]) =>
  (p ?? []).map((x) => x.trim().replace(/^\/+|\/+$/gu, "")).filter(Boolean);
export const normalizeExtensions = (e?: readonly string[]) =>
  new Set(
    (e?.length ? e : DEFAULT_TEXT_EXTENSIONS)
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean)
      .map((x) => (x[0] === "." ? x : `.${x}`)),
  );
const HTTP_URL_IN_TEXT_RE = /https?:\/\/[^\s<>"`]+/giu;
const TRAILING_PUNCT_RE = /[.,;:!?]$/u;
const CLOSE_TO_OPEN: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
};
const countChar = (s: string, ch: string) => {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) if (s[i] === ch) n += 1;
  return n;
};
export function redactUrlSecrets(raw: string): string {
  return raw.replace(
    HTTP_URL_IN_TEXT_RE,
    (match, offset: number, source: string) => {
      let end = match.length;
      while (end > 0) {
        const ch = match[end - 1]!;
        if (TRAILING_PUNCT_RE.test(ch)) {
          end -= 1;
          continue;
        }
        const open = CLOSE_TO_OPEN[ch];
        if (open) {
          const slice = match.slice(0, end);
          if (countChar(slice, ch) > countChar(slice, open)) {
            end -= 1;
            continue;
          }
        }
        break;
      }
      if (offset > 0 && source[offset - 1] === "'") {
        if (end > 0 && match[end - 1] === "'") {
          end -= 1;
        } else {
          end = match.length;
        }
      }
      const candidate = match.slice(0, end);
      const rawTrailing = match.slice(end);
      const trailing = /https?:\/\//iu.test(rawTrailing)
        ? redactUrlSecrets(rawTrailing)
        : rawTrailing;
      const u = tryOr(() => new URL(candidate), null);
      if (
        u &&
        (u.protocol === "http:" || u.protocol === "https:") &&
        u.hostname
      )
        return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/u, "")}${trailing}`;
      return `${candidate
        .replace(/[?#].*$/u, "")
        .replace(/^(https?:\/\/)[^/]*@/iu, "$1")}${trailing}`;
    },
  );
}
const GITLAB_DEFAULT_URL = "https://gitlab.com";
export function normalizeGitLabApiBaseUrl(rawUrl?: string): string {
  const base = assertHttpBaseUrl(rawUrl, GITLAB_DEFAULT_URL);
  return `${base.replace(/\/api\/v4$/iu, "")}/api/v4`;
}
export function assertHttpBaseUrl(
  rawUrl: string | undefined,
  defaultUrl: string,
): string {
  const v = (rawUrl ?? "").trim() || defaultUrl.trim();
  const parsed = tryOr(() => new URL(v), null);
  const safe = redactUrlSecrets(v.replace(/[?#].*$/u, ""));
  if (!parsed) deny(`Invalid URL "${safe}": must be a valid http(s) URL.`);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    deny(
      `Invalid URL protocol "${parsed.protocol}": only http: and https: are allowed.`,
    );
  if (!/^https?:\/\/[^/\s]/iu.test(v) || !parsed.hostname)
    deny(`Invalid URL "${safe}": must be a valid http(s) URL.`);
  return `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/u, "")}`;
}
export const normalizeCanonicalBaseUrl = assertHttpBaseUrl;
export const normalizeBaseUrl = assertHttpBaseUrl;
export function buildCanonicalIdentityKey(
  connectorId: string,
  label: string,
  canonicalTuple: readonly unknown[],
): string {
  const safeLabel =
    redactUrlSecrets(label)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._/@-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 64) || "source";
  const hash16 = hashContent(JSON.stringify(canonicalTuple)).slice(0, 16);
  return `${connectorId}:${safeLabel}#${hash16}`;
}
const SECRET_KEY_RE =
  /^(?:has(?:token|appsecret|webhooksecret|secret|password|apikey|credential)|token|(?:access|refresh|auth|bearer|api|bot|private|session|id|csrf|webhook)[_-]?token|user[_-]?password|passwd|pwd)$|(?:secret|password|passwd|api[_-]?key|private[_-]?key|authorization|cookie|credential)/iu;
const SENSITIVE_QUERY_PARAM_RE =
  /^(?:x[-_]amz[-_]|x[-_]goog[-_]|xamz[a-z0-9]+|xgoog[a-z0-9]+)|(?:^|[_-])(?:[a-z0-9]*token(?:id)?|[a-z0-9]*jwt|[a-z0-9]*sess(?:ion)?(?:id|key|token)?|key|secret|password|passwd|passphrase|(?:user|admin|db|api|auth|login|app|client|proxy|smtp|ftp|ssh)?pwd|(?:auth|api|hmac|sas|url|req(?:uest)?|token|oauth|webhook|aws|gcp|azure|cloud|cdn|cf|policy)?sig(?:nature)?|(?:basic|o)?auth(?:orization|header|pass|user|verifier)?|(?:auth|pass|access|security|secret|oauth|login|signin|verify|verification|invite|otp|pin|mfa|2fa)code|bearer|cookie|credentials?|sas)(?:$|[_-])|(?:access|auth|secret|session|api|app|private|client|sign(?:ing)?|master|admin|service|svc|webhook|pass|hmac|shared|consumer|sub(?:scription)?|licen[cs]e|enc(?:ryption)?|bearer|oauth|sas|token|cred(?:ential)?)key(?:id)?(?:$|[_-])/iu;
const isSensitiveQueryParam = (name: string) => {
  const trimmed = name.trim();
  const decamelled = trimmed
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1_$2");
  return (
    SECRET_KEY_RE.test(trimmed) ||
    SECRET_KEY_RE.test(decamelled) ||
    SENSITIVE_QUERY_PARAM_RE.test(trimmed) ||
    SENSITIVE_QUERY_PARAM_RE.test(decamelled)
  );
};
export function sanitizePublishedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = tryOr(() => new URL(trimmed), null);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname
  ) {
    return redactUrlSecrets(trimmed);
  }
  parsed.username = "";
  parsed.password = "";
  parsed.hash = "";
  if (!parsed.search) return parsed.toString();
  const kept = new URLSearchParams();
  const redacted: Array<[string, string]> = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    if (isSensitiveQueryParam(k)) redacted.push([k, v]);
    else kept.append(k, v);
  }
  if (!redacted.length) return parsed.toString();
  redacted.sort(([ka, va], [kb, vb]) =>
    ka < kb ? -1 : ka > kb ? 1 : va < vb ? -1 : va > vb ? 1 : 0,
  );
  kept.set("_redacted", hashContent(JSON.stringify(redacted)).slice(0, 12));
  parsed.search = kept.toString();
  return parsed.toString();
}
const canonicalizeIdentityValue = (v: unknown): unknown => {
  if (typeof v === "string") {
    const s = redactUrlSecrets(v.trim());
    if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(s)) return s;
    const u = tryParseHttpUrl(s);
    if (!u)
      return s
        .replace(/[?#].*$/u, "")
        .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/iu, "$1")
        .replace(/\/+$/u, "");
    return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/u, "")}`;
  }
  if (Array.isArray(v)) return v.map(canonicalizeIdentityValue);
  if (!isRecord(v)) return v;
  return Object.fromEntries(
    Object.keys(v)
      .filter((k) => v[k] !== undefined && !SECRET_KEY_RE.test(k))
      .sort()
      .map((k) => [k, canonicalizeIdentityValue(v[k])]),
  );
};
export function resolveConnectorSourceIdentity<TConfig extends Obj>(
  plugin: ConnectorPlugin<TConfig>,
  config: TConfig,
): ConnectorSourceIdentity {
  if (plugin.canonicalIdentity) return plugin.canonicalIdentity(config);
  const masked = plugin.maskConfig(config);
  const digest = hashContent(JSON.stringify(canonicalizeIdentityValue(masked)));
  return {
    key: `${plugin.manifest.id}:${digest}`,
    defaultName: `${plugin.manifest.name} (${digest.slice(0, 8)})`,
    defaultDescription: `Auto-synced from ${plugin.manifest.name}`,
  };
}
export function resolveConnectorSourceIdentityFromRaw<TConfig extends Obj>(
  plugin: ConnectorPlugin<TConfig>,
  raw: Obj,
): ConnectorSourceIdentity | null {
  if (plugin.canonicalIdentityFromRaw)
    return plugin.canonicalIdentityFromRaw(raw);
  const validated = tryOr(() => plugin.validateConfig(raw), null);
  return validated ? resolveConnectorSourceIdentity(plugin, validated) : null;
}
export function shouldIncludeFilePath(
  fp: string,
  pfxs: readonly string[],
  exts: ReadonlySet<string>,
) {
  const c = fp.replace(/^\/+/u, "");
  if (!c || /(?:^|\/)\.git\/|node_modules\//u.test(c)) return false;
  if (pfxs.length && !pfxs.some((p) => c === p || c.startsWith(`${p}/`)))
    return false;
  return !exts.size || exts.has(path.posix.extname(c).toLowerCase());
}

function isBlockedIpv4(ip: string) {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true;
  const [a, b, c] = p as [number, number, number, number];
  const r1 = [0, 10, 127].includes(a) || a >= 224 || (a === 169 && b === 254);
  const r2 =
    (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31);
  return (
    r1 ||
    r2 ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && ((!b && !c) || b === 168))
  );
}
function isBlockedIpv6(raw: string) {
  const u = tryParseHttpUrl(`http://[${raw.split("%")[0]}]`);
  if (!u) return true;
  const [l, r] = u.hostname
    .slice(1, -1)
    .split("::")
    .map((s) => (s ? s.split(":").map((h) => parseInt(h, 16)) : []));
  const g = r
    ? [...l!, ...Array<number>(8 - l!.length - r.length).fill(0), ...r]
    : l!;
  const z = (n: number) => g.slice(0, n).every((x) => !x);
  if (z(7) && g[7]! <= 1) return true;
  const nat =
    g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => !x);
  const v4 = `${g[6]! >> 8}.${g[6]! & 255}.${g[7]! >> 8}.${g[7]! & 255}`;
  if ((z(5) && g[5] === 0xffff) || (z(6) && (g[6] !== 0 || g[7]! > 1)) || nat)
    return isBlockedIpv4(v4);
  return [0xfc00, 0xfe80, 0xff00].some(
    (p, i) => (g[0]! & [0xfe00, 0xffc0, 0xff00][i]!) === p,
  );
}
const isBlockedIp = (ip: string) => {
  const v = isIP(ip);
  return v === 4 ? isBlockedIpv4(ip) : v === 6 ? isBlockedIpv6(ip) : true;
};

export interface ResolvedOutboundTarget {
  url: URL;
  address?: string;
  family?: 4 | 6;
}
export interface SafeFetchWithPolicyOptions {
  method?: string;
  headers?: Hdrs;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  policy?: (url: URL) => void | Promise<void>;
}
export interface SafeFetchWithPolicyResult {
  status: number;
  finalUrl: string;
  headers: Headers;
  body: Uint8Array;
}

const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "private-token",
]);

function abortErrorOf(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const err = new Error(
    typeof signal.reason === "string" && signal.reason
      ? signal.reason
      : "Outbound request timed out or aborted.",
  );
  err.name = "AbortError";
  return err;
}

function parseOutboundUrl(
  rawUrl: string | URL,
  allowCredentials: boolean,
): URL {
  const rawStr = typeof rawUrl === "string" ? rawUrl : rawUrl.toString();
  const parsed =
    rawUrl instanceof URL
      ? new URL(rawUrl.toString())
      : tryOr(() => new URL(rawUrl), null);
  if (!parsed) deny(`Invalid outbound URL: ${redactUrlSecrets(rawStr)}`);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    deny(`Unsupported protocol "${parsed.protocol}" for outbound request.`);
  if (!allowCredentials && (parsed.username || parsed.password))
    deny(
      `Blocked outbound request with embedded credentials: ${redactUrlSecrets(rawStr)}`,
    );
  return parsed;
}

async function lookupHostWithSignal(host: string, signal?: AbortSignal) {
  if (signal?.aborted) throw abortErrorOf(signal);
  const dnsPromise = lookup(host, { all: true, verbatim: true });
  if (!signal) return dnsPromise;
  dnsPromise.catch(() => undefined);
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortErrorOf(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([dnsPromise, abortPromise]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function resolveOutboundTargetInternal(
  rawUrl: string | URL,
  allowCredentials: boolean,
  signal?: AbortSignal,
): Promise<ResolvedOutboundTarget> {
  if (signal?.aborted) throw abortErrorOf(signal);
  const parsed = parseOutboundUrl(rawUrl, allowCredentials);
  const host = parsed.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  if (!host)
    deny(
      `Outbound URL is missing a hostname: ${redactUrlSecrets(typeof rawUrl === "string" ? rawUrl : rawUrl.toString())}`,
    );
  const env = (k: string) => process.env[k]?.trim().toLowerCase() ?? "";
  const pv = env("ALLOW_PRIVATE_NETWORK_FETCH");
  const allowPrivate =
    /^(?:true|1)$/u.test(pv) ||
    (!/^(?:false|0)$/u.test(pv) && env("NODE_ENV") === "test");
  const ipVer = isIP(host);
  if (allowPrivate) {
    if (ipVer === 4 || ipVer === 6)
      return { url: parsed, address: host, family: ipVer };
    return { url: parsed };
  }
  const blk = (w: string) => deny(`Blocked outbound request to ${w}.`);
  if (/^(?:localhost|.*\.localhost|.*\.local)$/u.test(host))
    blk(`private/local hostname "${host}"`);
  if (ipVer !== 0) {
    if (isBlockedIp(host)) blk(`private or restricted IP "${host}"`);
    return { url: parsed, address: host, family: ipVer as 4 | 6 };
  }
  const addrs = await lookupHostWithSignal(host, signal).catch((e) => {
    if (signal?.aborted) throw e;
    deny(
      `Failed to resolve hostname "${host}": ${e instanceof Error ? e.message : String(e)}`,
      e,
    );
  });
  if (!addrs.length)
    deny(`Hostname "${host}" did not resolve to any IP address.`);
  for (const { address } of addrs)
    if (isBlockedIp(address))
      blk(`"${host}" resolving to private or restricted IP "${address}"`);
  const primary = addrs.find((a) => isIP(a.address) === 4) ?? addrs[0]!;
  const family = isIP(primary.address);
  if (family !== 4 && family !== 6)
    deny(
      `Hostname "${host}" resolved to invalid IP address "${primary.address}".`,
    );
  return { url: parsed, address: primary.address, family };
}

export async function resolveSafeOutboundTarget(
  rawUrl: string | URL,
  signal?: AbortSignal,
): Promise<ResolvedOutboundTarget> {
  return resolveOutboundTargetInternal(rawUrl, false, signal);
}

export async function assertSafeOutboundUrl(rawUrl: string): Promise<URL> {
  return (await resolveOutboundTargetInternal(rawUrl, true)).url;
}

type PinnedHopResult =
  | { kind: "redirect"; status: number; location: string; headers: Headers }
  | { kind: "response"; status: number; headers: Headers; body: Uint8Array };

function toWebHeaders(raw: http.IncomingHttpHeaders): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) {
      for (const item of v) out.append(k, item);
    } else if (v !== undefined) {
      out.set(k, v);
    }
  }
  return out;
}

function requestPinnedHop(
  target: ResolvedOutboundTarget,
  method: string,
  headers: Hdrs,
  maxBytes: number,
  signal: AbortSignal,
): Promise<PinnedHopResult> {
  if (signal.aborted) return Promise.reject(abortErrorOf(signal));
  const isHttps = target.url.protocol === "https:";
  const hostname = target.url.hostname.replace(/^\[|\]$/gu, "");
  const port = target.url.port ? Number(target.url.port) : isHttps ? 443 : 80;
  const reqPath = `${target.url.pathname}${target.url.search}`;
  const pinnedLookup: LookupFunction | undefined =
    target.address && target.family
      ? (_host, opts, cb) => {
          const address = target.address!;
          const family = target.family!;
          if (opts?.all) {
            cb(null, [{ address, family }]);
            return;
          }
          cb(null, address, family);
        }
      : undefined;
  const reqHeaders: Hdrs = { ...headers, host: target.url.host };
  return new Promise<PinnedHopResult>((resolve, reject) => {
    let settled = false;
    let activeRes: http.IncomingMessage | undefined;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const ok = (val: PinnedHopResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const baseOpts: http.RequestOptions = {
      hostname,
      port,
      path: reqPath,
      method,
      headers: reqHeaders,
      agent: false,
      signal,
      ...(pinnedLookup ? { lookup: pinnedLookup } : {}),
    };
    const onResponse = (res: http.IncomingMessage) => {
      activeRes = res;
      res.on("error", fail);
      const status = res.statusCode ?? 0;
      const resHeaders = toWebHeaders(res.headers);
      const loc = REDIRECTS.has(status) ? resHeaders.get("location") : null;
      if (loc) {
        ok({ kind: "redirect", status, location: loc, headers: resHeaders });
        res.destroy();
        req.destroy();
        return;
      }
      const rawLen = resHeaders.get("content-length")?.trim();
      if (rawLen && /^\d+$/u.test(rawLen) && Number(rawLen) > maxBytes) {
        fail(
          new Error(
            `Response Content-Length (${rawLen} bytes) exceeds limit of ${maxBytes} bytes.`,
          ),
        );
        res.destroy();
        req.destroy();
        return;
      }
      const chunks: Uint8Array[] = [];
      let received = 0;
      res.on("data", (chunk: Buffer | Uint8Array | string) => {
        if (settled) return;
        const buf =
          typeof chunk === "string"
            ? new TextEncoder().encode(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        received += buf.byteLength;
        if (received > maxBytes) {
          fail(new Error(`Response body exceeded limit of ${maxBytes} bytes.`));
          res.destroy();
          req.destroy();
          return;
        }
        chunks.push(buf);
      });
      res.on("aborted", () =>
        fail(new Error("Response stream aborted prematurely.")),
      );
      res.on("end", () => {
        if (settled) return;
        if (!res.complete) {
          fail(new Error("Response stream ended prematurely."));
          return;
        }
        const body = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        ok({ kind: "response", status, headers: resHeaders, body });
      });
      res.on("close", () => {
        if (!settled)
          fail(new Error("Response connection closed before body completed."));
      });
    };
    const req = isHttps
      ? https.request(
          {
            ...baseOpts,
            ...(isIP(hostname) === 0 ? { servername: hostname } : {}),
          },
          onResponse,
        )
      : http.request(baseOpts, onResponse);
    const onAbort = () => {
      const err = abortErrorOf(signal);
      fail(err);
      activeRes?.destroy();
      req.destroy();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", fail);
    req.end();
  });
}

export async function safeFetchWithPolicy(
  url: string,
  options: SafeFetchWithPolicyOptions = {},
): Promise<SafeFetchWithPolicyResult> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;
  let method = (options.method ?? "GET").toUpperCase();
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  const hopHeaders: Hdrs = {};
  let hasAcceptEncoding = false;
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    const lk = k.toLowerCase();
    if (lk === "host") continue;
    if (lk === "accept-encoding") hasAcceptEncoding = true;
    hopHeaders[k] = v;
  }
  if (!hasAcceptEncoding) hopHeaders["Accept-Encoding"] = "identity";
  let cur: string | URL = url;
  for (let hop = 0; ; hop += 1) {
    if (signal.aborted) throw abortErrorOf(signal);
    const parsedHop = parseOutboundUrl(cur, false);
    if (options.policy) await options.policy(new URL(parsedHop.toString()));
    const target = await resolveSafeOutboundTarget(parsedHop, signal);
    const res = await requestPinnedHop(
      target,
      method,
      hopHeaders,
      maxBytes,
      signal,
    );
    if (res.kind === "response") {
      return {
        status: res.status,
        finalUrl: target.url.toString(),
        headers: res.headers,
        body: res.body,
      };
    }
    if (hop >= maxRedirects)
      deny(`Too many redirects fetching ${redactUrlSecrets(url)}`);
    const nextUrl = tryOr(() => new URL(res.location, target.url), null);
    if (!nextUrl)
      deny(
        `Invalid redirect Location header from ${redactUrlSecrets(target.url.toString())}.`,
      );
    for (const key of Object.keys(hopHeaders)) {
      if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase()))
        delete hopHeaders[key];
    }
    if (res.status === 303 && method !== "GET" && method !== "HEAD")
      method = "GET";
    cur = nextUrl;
  }
}

export async function safeFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<Response> {
  let cur = await assertSafeOutboundUrl(url);
  let headers = new Headers(init.headers);
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
  for (let i = 0; ; i += 1) {
    const req: RequestInit = { ...init, headers, redirect: "manual", signal };
    const res = await fetch(cur.toString(), req);
    const loc = REDIRECTS.has(res.status) ? res.headers.get("location") : null;
    if (!loc) return res;
    if (i === 5) deny(`Too many redirects fetching ${redactUrlSecrets(url)}`);
    const next = await assertSafeOutboundUrl(new URL(loc, cur).toString());
    if (next.origin !== cur.origin) {
      headers = new Headers(headers);
      for (const h of ["authorization", "private-token", "cookie"])
        headers.delete(h);
    }
    cur = next;
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const n = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await worker(items[i]!, i);
      }
    }),
  );
  return out;
}

async function fetchOk(u: string, i: RequestInit = {}, ms = 20_000) {
  const r = await safeFetch(u, i, ms);
  if (r.ok) return r;
  const d = (await r.text().catch(() => "")).slice(0, 240);
  deny(
    `HTTP ${r.status} from ${redactUrlSecrets(u)}${d ? `: ${redactUrlSecrets(d)}` : ""}`,
  );
}
export const fetchJson = async <T>(u: string, i?: RequestInit, ms?: number) => {
  const r = await fetchOk(u, i, ms);
  return { status: r.status, headers: r.headers, data: (await r.json()) as T };
};
export const fetchText = async (u: string, i?: RequestInit, ms?: number) => {
  const r = await fetchOk(u, i, ms);
  return { status: r.status, headers: r.headers, text: await r.text() };
};

type Keyed = readonly [string, ...unknown[]];
type Loader<C, P> = (
  c: C,
  p?: P,
) => Promise<{ val: P; item?: ExternalSyncItem }>;
async function loadBatch<C extends Keyed, P>(
  batch: readonly C[],
  prev: Record<string, P>,
  next: Record<string, P>,
  load: Loader<C, P>,
  write?: SyncBatchWriter,
) {
  const added: ExternalSyncItem[] = [];
  const updated: ExternalSyncItem[] = [];
  let skipped = 0;
  const run = async (c: C) => [c[0], await load(c, prev[c[0]])] as const;
  for (let start = 0; start < batch.length; start += SYNC_BATCH_SIZE) {
    const rows = await mapWithConcurrency(
      batch.slice(start, start + SYNC_BATCH_SIZE),
      DEFAULT_FETCH_CONCURRENCY,
      run,
    );
    for (const [k, { val, item }] of rows) {
      next[k] = val;
      if (!item) skipped += 1;
      else (k in prev ? updated : added).push(item);
    }
    if (write && start + SYNC_BATCH_SIZE < batch.length) {
      await write({ added, updated });
      added.length = 0;
      updated.length = 0;
    }
  }
  return { added, updated, skipped };
}
export async function diffSync<C extends Keyed, P>(
  cands: readonly C[],
  prev: Record<string, P>,
  skip: (c: C, p: P) => boolean,
  load: Loader<C, P>,
  o: {
    cur: (m: Record<string, P>) => Obj;
    del?: (k: string) => string;
    trunc?: boolean;
    present?: boolean;
    write?: SyncBatchWriter;
  },
): Promise<ExternalFetchResult> {
  const next: Record<string, P> = {};
  const batch: C[] = [];
  let pre = 0;
  for (const c of cands) {
    const p = prev[c[0]];
    if (p !== undefined && skip(c, p)) {
      next[c[0]] = p;
      pre += 1;
    } else batch.push(c);
  }
  const res = await loadBatch(batch, prev, next, load, o.write);
  const toUri = o.del ?? ((k: string) => k);
  const deleted = o.trunc
    ? []
    : Object.keys(prev)
        .filter((k) => !(k in next))
        .map(toUri);
  const presentExternalUris =
    o.present && !o.trunc
      ? [...new Set(cands.map((c) => toUri(c[0])))]
      : undefined;
  return {
    ...res,
    deleted,
    ...(presentExternalUris !== undefined ? { presentExternalUris } : {}),
    skipped: pre + res.skipped,
    nextCursor: o.cur(next),
    truncated: Boolean(o.trunc),
    totalDiscovered: cands.length,
  };
}

type GitBase = Obj &
  Partial<Record<"baseUrl" | "branch" | "token" | "webhookSecret", string>> & {
    pathPrefixes?: string[];
    includeExtensions?: string[];
  };
type Diff = [string?, string?, boolean?, boolean?, string?];
type TreeRes = { items: Dict[]; truncated?: boolean; shaKey: "sha" | "id" };
type SyncCtx = {
  headSha: string;
  uriBase: string;
  legacyUriBases?: string[];
  metaBase: Obj;
  compare: (p: string) => Promise<Diff[] | null>;
  tree: () => Promise<TreeRes>;
  read: (f: string) => Promise<string>;
};
type GitSpec<T extends GitBase> = {
  id: "github" | "gitlab";
  desc: string;
  authErr: string;
  listErr: string;
  fields: string;
  url: (o: Obj, u: string) => { branch?: string; pathPrefixes?: string[] };
  has: (r: Obj) => boolean;
  parse: (r: Obj) => T;
  mask: (c: T) => Obj;
  canonicalIdentity?: (c: T) => ConnectorSourceIdentity;
  hdrs: (t?: string) => Hdrs;
  repo: (c: T, api: string) => string;
  test: (c: T, d: Obj) => [string, Obj];
  repos: (api: string, get: JsonGet) => Promise<ResList>;
  files: (
    c: T,
    b: string,
    br: string,
    g: JsonGet,
    p?: string,
  ) => Promise<ResList>;
  sync: (c: T, b: string, br: string, g: JsonGet, h: Hdrs) => Promise<SyncCtx>;
};
const strip = (s?: string) => s?.replace(/^\/+/u, "") ?? "";

export function createGitPlugin<T extends GitBase>(
  s: GitSpec<T>,
): ConnectorPlugin<T> {
  const gh = s.id === "github";
  const def = gh ? "https://api.github.com" : "https://gitlab.com";
  const keys = "baseUrl branch repoUrl token webhookSecret".split(" ");
  keys.push(...(gh ? ["owner", "repo"] : ["projectId"]));
  const ok = (m: string, d: Obj) => ({ ok: true, message: m, details: d });
  const conn = (c: T) => {
    const n = assertHttpBaseUrl(c.baseUrl, def);
    const api = gh ? n : normalizeGitLabApiBaseUrl(c.baseUrl);
    const h = s.hdrs(c.token);
    const get: JsonGet = <R>(u: string) => fetchJson<R>(u, { headers: h });
    return { api, n, h, get, base: s.has(c) ? s.repo(c, api) : "" };
  };
  const brOf = async (c: T, b: string, get: JsonGet) =>
    c.branch ?? (await get<Dict>(b)).data.default_branch ?? "main";
  const norm = (raw: Obj) => {
    const out: Obj = { ...raw };
    for (const k of keys)
      if (typeof out[k] === "string") {
        const t = out[k].trim();
        if (t) out[k] = t;
        else delete out[k];
      }
    if (out.repoUrl !== undefined && typeof out.repoUrl !== "string")
      deny("Invalid repoUrl: expected a URL string.");
    if (typeof out.repoUrl === "string") {
      const p = s.url(out, out.repoUrl);
      if (!out.branch && p.branch) out.branch = p.branch;
      if (
        (!Array.isArray(out.pathPrefixes) || !out.pathPrefixes.length) &&
        p.pathPrefixes
      )
        out.pathPrefixes = p.pathPrefixes;
    }
    return out;
  };
  const parse = (raw: Obj): T => {
    const p = s.parse(raw);
    return {
      ...p,
      baseUrl: assertHttpBaseUrl(p.baseUrl, def),
      ...(p.branch?.trim() ? { branch: p.branch.trim() } : {}),
    };
  };
  return {
    manifest: {
      id: s.id,
      name: gh ? "GitHub" : "GitLab",
      description: s.desc,
      category: "git",
      uriScheme: s.id,
      capabilities: {
        incremental: true,
        browse: true,
        deletions: true,
        webhook: true,
      },
      configFields: parseFields(s.fields),
    },
    validateConfig: (raw) => parse(norm(raw)),
    validateDiscoveryConfig(raw) {
      const n = norm(raw);
      if (s.has(n)) return parse(n);
      if (n.baseUrl !== undefined && typeof n.baseUrl !== "string")
        deny("Invalid baseUrl: expected a URL string.");
      const baseUrl = assertHttpBaseUrl(
        typeof n.baseUrl === "string" ? n.baseUrl : undefined,
        def,
      );
      const token = str(n.token).trim() || deny(s.authErr);
      const empty = gh ? { owner: "", repo: "" } : { projectId: "" };
      return { ...n, ...empty, baseUrl, token } as unknown as T;
    },
    maskConfig: (c) => {
      const extra = s.mask(c);
      const extraRepoUrl =
        typeof extra.repoUrl === "string"
          ? redactUrlSecrets(extra.repoUrl)
          : undefined;
      return omitEmpty({
        baseUrl: tryOr(
          () => assertHttpBaseUrl(c.baseUrl, def),
          redactUrlSecrets(str(c.baseUrl).trim() || def),
        ),
        ...extra,
        ...(extraRepoUrl !== undefined ? { repoUrl: extraRepoUrl } : {}),
        branch: c.branch,
        pathPrefixes: c.pathPrefixes,
        includeExtensions: c.includeExtensions,
        hasToken: !!c.token?.trim(),
        hasAppSecret: false,
        hasWebhookSecret: !!c.webhookSecret?.trim(),
      }) as S.SyncConnectionConfigSummary;
    },
    ...(s.canonicalIdentity
      ? {
          canonicalIdentity: s.canonicalIdentity,
          canonicalIdentityFromRaw(raw: Obj) {
            const cleaned: Obj = { ...raw };
            delete cleaned.token;
            delete cleaned.webhookSecret;
            const cfg = tryOr(() => parse(norm(cleaned)), null);
            return cfg ? s.canonicalIdentity!(cfg) : null;
          },
        }
      : {}),
    async testConnection(c) {
      const { api, n: baseUrl, get, base } = conn(c);
      if (base) {
        const { data: d } = await get<Obj>(base);
        const [label, extra] = s.test(c, d);
        const dBr = str(d.default_branch, "main");
        const opt = omitEmpty({
          branch: c.branch,
          pathPrefixes: c.pathPrefixes,
        });
        return ok(`Connected to ${label}`, {
          ...extra,
          baseUrl,
          defaultBranch: dBr,
          ...opt,
        });
      }
      if (!c.token?.trim()) deny(s.authErr);
      const { data: d } = await get<Obj>(`${api}/user`);
      const uf = gh ? "login" : "username";
      const u = str(d[uf], "user");
      return ok(`Connected as @${u}`, {
        [uf]: u,
        name: str(d.name),
        baseUrl,
        authOnly: true,
      });
    },
    async listResources(c, pid) {
      const { api, get, base } = conn(c);
      if (!base) return c.token?.trim() ? s.repos(api, get) : deny(s.listErr);
      if (pid === "__branches__") {
        const ep = gh ? "/branches" : "/repository/branches";
        const { data } = await get<Dict[]>(`${base}${ep}?per_page=50`);
        return mapRes(data, (b) =>
          b.name ? [b.name, b.name, b.name, "branch"] : null,
        );
      }
      return s.files(c, base, await brOf(c, base, get), get, pid);
    },
    async fetchChanges(c, cur, mode, write) {
      const { h, get, base } = conn(c);
      const br = await brOf(c, base, get);
      const p = await s.sync(c, base, br, get, h);
      const sha = p.headSha;
      const pfxs = normalizePathPrefixes(c.pathPrefixes);
      const exts = normalizeExtensions(c.includeExtensions);
      const prevSha = str(cur?.commitSha) || null;
      const prevBr = str(cur?.branch) || null;
      const prev: Hdrs = {};
      if (isRecord(cur?.files))
        for (const [k, v] of Object.entries(cur.files))
          if (typeof v === "string") prev[k] = v;
      const inc = mode === "incremental";
      const uri = (f: string) => `${p.uriBase}@${br}/${strip(f)}`;
      const legacyBases = [
        ...new Set(
          (p.legacyUriBases ?? []).filter((b) => b && b !== p.uriBase),
        ),
      ];
      const legacyUris = (f: string) =>
        legacyBases.map((b) => `${b}@${br}/${strip(f)}`);
      const mkCur = (files: Hdrs) => ({ commitSha: sha, branch: br, files });
      const prevKeys = Object.keys(prev);
      if (inc && prevSha === sha && prevBr === br)
        return {
          added: [],
          updated: [],
          deleted: [],
          skipped: prevKeys.length,
          nextCursor: mkCur(prev),
        };
      const load = async ([key, fSha]: readonly [string, string]) => {
        const content = await p.read(key);
        const contentHash = hashContent(content);
        const legacy = legacyUris(key);
        const item: ExternalSyncItem = {
          externalUri: uri(key),
          ...(legacy.length ? { legacyExternalUris: legacy } : {}),
          filename: path.posix.basename(key),
          title: key,
          content,
          contentHash,
          sourceVersion: sha,
          mimeType: /\.md$/iu.test(key) ? "text/markdown" : "text/plain",
          metadata: {
            provider: s.id,
            ...p.metaBase,
            branch: br,
            path: key,
            commitSha: sha,
          },
        };
        return { val: fSha || contentHash, item };
      };
      const diffs =
        inc && prevSha && prevBr === br && prevKeys.length
          ? await p.compare(prevSha)
          : null;
      if (diffs) {
        const next = { ...prev };
        const seen = new Set<string>();
        const deleted: string[] = [];
        const deletedLegacyUris: Record<string, string[]> = {};
        const batch: Array<[string, string]> = [];
        const drop = (k: string) => {
          if (k in next) {
            delete next[k];
            const primary = uri(k);
            deleted.push(primary);
            const legacy = legacyUris(k);
            if (legacy.length) deletedLegacyUris[primary] = legacy;
          }
          seen.add(k);
        };
        for (const [rp, op, rem, ren, dSha] of diffs) {
          const curP = strip(rp);
          const oldP = strip(op);
          if (rem && curP) drop(curP);
          else {
            if (ren && oldP) drop(oldP);
            if (curP && shouldIncludeFilePath(curP, pfxs, exts)) {
              seen.add(curP);
              batch.push([curP, dSha ?? ""]);
            }
          }
        }
        const res = await loadBatch(batch, prev, next, load, write);
        const skipped = prevKeys.filter((k) => !seen.has(k)).length;
        return {
          ...res,
          deleted,
          ...(Object.keys(deletedLegacyUris).length
            ? { deletedLegacyUris }
            : {}),
          skipped,
          nextCursor: mkCur(next),
          truncated: false,
          totalDiscovered: Object.keys(next).length,
        };
      }
      const tr = await p.tree();
      const okF = (e: Dict) =>
        e.type === "blob" &&
        !!e.path &&
        shouldIncludeFilePath(e.path, pfxs, exts);
      const cands: Array<[string, string]> = tr.items
        .filter(okF)
        .map((e) => [strip(e.path!), e[tr.shaKey] ?? ""]);
      const out = await diffSync(
        cands,
        prev,
        ([, a], b) => inc && !!a && b === a,
        load,
        {
          cur: mkCur,
          del: uri,
          trunc: tr.truncated,
          present: !tr.truncated && (!inc || !prevKeys.length),
          write,
        },
      );
      if (legacyBases.length && out.deleted.length) {
        const deletedLegacyUris: Record<string, string[]> = {};
        for (const delUri of out.deleted) {
          const suffix = delUri.slice(p.uriBase.length);
          deletedLegacyUris[delUri] = legacyBases.map((b) => `${b}${suffix}`);
        }
        return { ...out, deletedLegacyUris };
      }
      return out;
    },
  };
}

const isPlugin = (v: unknown): v is ConnectorPlugin =>
  isRecord(v) &&
  isRecord(v.manifest) &&
  "validateConfig maskConfig testConnection listResources fetchChanges"
    .split(" ")
    .every((k) => typeof v[k] === "function");

export class ConnectorPluginRegistry {
  private readonly plugins = new Map<string, ConnectorPlugin>();
  register<TConfig extends Obj>(p: ConnectorPlugin<TConfig>) {
    this.plugins.set(
      ConnectorPluginManifestSchema.parse(p.manifest).id,
      p as unknown as ConnectorPlugin<Obj>,
    );
  }
  get = (type: string) => this.plugins.get(type);
  has = (type: string) => this.plugins.has(type);
  listManifests = (): S.ConnectorPluginManifest[] =>
    Array.from(this.plugins.values(), (p) => p.manifest);
  async loadExternalPluginModules(
    specifiers: readonly string[],
    logger?: Logger,
  ) {
    const loaded: string[] = [];
    for (const raw of specifiers) {
      const sp = raw.trim();
      if (!sp) continue;
      try {
        const target = /^[./]/u.test(sp) ? path.resolve(sp) : sp;
        const mod = (await import(target)) as Obj;
        const before = this.plugins.size;
        if (typeof mod.register === "function")
          await (mod.register as (r: ConnectorPluginRegistry) => unknown)(this);
        for (const c of [mod.default, mod.plugin, mod.plugins].flat())
          if (isPlugin(c)) this.register(c);
        const n = this.plugins.size - before;
        if (n > 0) loaded.push(sp);
        const ev = `connector_plugin_module_${n > 0 ? "loaded" : "empty"}`;
        const meta =
          n > 0 ? { specifier: sp, registeredCount: n } : { specifier: sp };
        logger?.[n > 0 ? "info" : "warn"](ev, meta);
      } catch (e) {
        logger?.error("connector_plugin_module_load_failed", {
          specifier: sp,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return loaded;
  }
}
