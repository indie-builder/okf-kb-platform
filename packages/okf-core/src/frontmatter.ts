import { createHash } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  isMap,
  isNode,
  isScalar,
  parseDocument,
  parse as parseYaml,
  Scalar,
  stringify,
  YAMLMap,
} from "yaml";
import {
  normalizeVirtualPath,
  normRel,
  type OkfFileEntry,
  type OkfStorageBackend,
} from "./storage.js";
const px = path.posix;
const COMPACT_SEQ = /^-(?:\s|$)/u;
const FM_KEY = /^([^:\s][^:]*?)\s*:(.*)$/u;
const FAST_YAML_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/u;
const YAML_CORE_KEYWORD = /^(?:true|false|null)$/iu;
const STR_FIELDS = [
  "type",
  "title",
  "description",
  "resource",
  "timestamp",
] as const;
const OPT_STR = ["description", "resource", "timestamp"] as const;
const ISO_DT =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/u;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const FM_BLOCK =
  /^\ufeff?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/u;
const BLOCK_SCALAR_HDR = /^[|>](?:[-+][1-9]?|[1-9][-+]*|[0-9]*)$/u;
const ACTOR_RE = /^([^\s/:]+\/\S+|[A-Za-z][A-Za-z0-9+.-]*:\S+)$/u;
const HUMAN_ID_RE = /^[A-Za-z0-9._@-]+$/u;
const CTRL_CHAR_RE =
  /(?:(?![\u0080-\u0084\u0086-\u009f])\p{Cc}|[\u2028\u2029])/u;
const PATH_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;
const LOG_OPEN_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/u;
const LOG_H2 = /^[ \t]{0,3}##[ \t]+(.+?)[ \t]*$/u;
const LOG_DATE_HEADING =
  /^(?:\[(\d{4}-\d{2}-\d{2})\]|(\d{4}-\d{2}-\d{2}))(?=$|[ \t|—\-:])/u;
const YAML_RESERVED_SLUGS = new Set([
  "null",
  "true",
  "false",
  "yes",
  "no",
  "on",
  "off",
  "y",
  "n",
]);
const TS_DESC =
  "an ISO 8601 datetime with an explicit UTC offset or a `YYYY-MM-DD` date";
const INDEX_FILE = "index.md";
const RESERVED_BUNDLE = new Set([INDEX_FILE, "log.md"]);
const EXCLUDED = new Set([INDEX_FILE, "log.md", "instructions.md"]);
export const isRawPath = (p: string) => /^\/?raw\//iu.test(p);
const hasInvalidConceptPath = (p: string): boolean => {
  if (!p || p.includes("\0") || p.startsWith("\\")) return true;
  const norm = p.replaceAll("\\", "/");
  const trimmed = norm.startsWith("/") ? norm.slice(1) : norm;
  if (!trimmed || !/\.md$/iu.test(trimmed)) return true;
  return trimmed.split("/").some((seg) => !seg || seg.startsWith("."));
};
export const isWikiConceptPath = (p: string) => {
  if (hasInvalidConceptPath(p)) return false;
  const norm = p.replaceAll("\\", "/");
  const trimmed = norm.startsWith("/") ? norm.slice(1) : norm;
  return (
    !isRawPath(trimmed) &&
    !/^(?:purpose|gemini)\.md$/iu.test(trimmed) &&
    !EXCLUDED.has(px.basename(trimmed).toLowerCase())
  );
};
export const isOkfConceptDocument = (
  relPath: string,
  markdown: string,
): boolean => {
  if (hasInvalidConceptPath(relPath)) return false;
  const norm = relPath.replaceAll("\\", "/");
  const trimmed = norm.startsWith("/") ? norm.slice(1) : norm;
  if (isReservedBundleFile(trimmed)) return false;
  const fm = parseFrontmatterFields(markdown);
  return Boolean(fm && isNonEmpty(fm.type));
};
const bunYaml = (() => {
  const b = (globalThis as { Bun?: { YAML?: { parse?: unknown } } }).Bun;
  return typeof b?.YAML?.parse === "function"
    ? (b.YAML.parse as (input: string) => unknown)
    : undefined;
})();
export const OKF_VERSION = "0.3";
export const MAX_FRONTMATTER_BYTES = 16 * 1024;
export const MAX_YAML_NESTING_DEPTH = 64;
export const OKF_TRUST_TIERS = [
  "unverified",
  "machine-confirmed",
  "human-reviewed",
] as const;
export type OkfTrustTier = (typeof OKF_TRUST_TIERS)[number];
export const OKF_GENERATED_FIELD = "okf_generated";
export const OKF_TRANSLATION_PENDING_FIELD = "okf_translation_pending";
export const ENGLISH_INDEX_LABELS: IndexLabels = {
  files: "Files",
  directories: "Directories",
};
export const ENGLISH_CONCEPT_TYPE = "Reference";
export const has = Object.hasOwn;
export const cmp = (a: string, b: string) => a.localeCompare(b);
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
export const isNonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";
export const errMsg = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);
export const sha256 = (s: string): string =>
  createHash("sha256").update(s).digest("hex");
export const decodeSafe = (s: string): string => {
  if (!s.includes("%")) return s;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export const readTags = (v: unknown, trim = false): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : trim
      ? isNonEmpty(v)
        ? [v.trim()]
        : []
      : typeof v === "string" && v.trim()
        ? [v]
        : [];
export const readAliases = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter(isNonEmpty).map((x) => x.trim())
    : isNonEmpty(v)
      ? [v.trim()]
      : [];
export const asRecArr = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : isRecord(v) ? [v] : []).filter(isRecord);
export const isValidOkfActor = (actor: unknown): actor is string => {
  if (typeof actor !== "string") return false;
  const s = actor.trim();
  return Boolean(s && ACTOR_RE.test(s));
};
export const isReservedBundleFile = (filePath: string): boolean => {
  if (!filePath) return false;
  const leaf = filePath
    .replaceAll("\\", "/")
    .replace(/\/+$/u, "")
    .split("/")
    .pop()
    ?.trim()
    .toLowerCase();
  return Boolean(leaf && RESERVED_BUNDLE.has(leaf));
};
const leadingSpaces = (line: string): number => {
  let n = 0;
  while (n < line.length && line[n] === " ") n += 1;
  return n;
};
const stripBlockHdrComment = (tail: string): string => {
  for (let i = 0; i < tail.length; i += 1) {
    if (
      tail[i] === "#" &&
      (i === 0 || tail[i - 1] === " " || tail[i - 1] === "\t")
    )
      return tail.slice(0, i).trim();
  }
  return tail.trim();
};
function assertSafeYamlFrontmatter(block: string, strict: boolean): void {
  if (Buffer.byteLength(block, "utf8") > MAX_FRONTMATTER_BYTES) {
    throw new Error(
      `YAML frontmatter exceeds maximum allowed size (${MAX_FRONTMATTER_BYTES} bytes).`,
    );
  }
  let inBlockScalar = false;
  let blockParentIndent = 0;
  let blockBaseIndent: number | null = null;
  let inQuote: '"' | "'" | null = null;
  let escaped = false;
  const flowStack: string[] = [];
  const blockIndentStack: number[] = [];
  let atNodeStart = true;
  let inPlainScalar = false;
  let justClosedQuote = false;
  const lines = block.split(/\r?\n/u);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx]!;
    const lineNo = idx + 1;
    if (inBlockScalar) {
      if (!rawLine.trim()) continue;
      const sp = leadingSpaces(rawLine);
      if (
        sp > blockParentIndent &&
        (blockBaseIndent === null || sp >= blockBaseIndent)
      ) {
        if (blockBaseIndent === null) blockBaseIndent = sp;
        continue;
      }
      inBlockScalar = false;
      blockBaseIndent = null;
    }
    if (inQuote === null) {
      if (!rawLine.trim()) {
        if (flowStack.length === 0) {
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
        }
        continue;
      }
      if (/^ *\t/u.test(rawLine)) {
        throw new Error(
          `Tab indentation is not allowed in YAML frontmatter (line ${lineNo}).`,
        );
      }
      if (flowStack.length === 0) {
        const trimmed = rawLine.trim();
        if (
          leadingSpaces(rawLine) === 0 &&
          (trimmed === "..." ||
            trimmed.startsWith("... ") ||
            trimmed.startsWith("...\t") ||
            trimmed.startsWith("...#"))
        ) {
          break;
        }
        atNodeStart = true;
        inPlainScalar = false;
        justClosedQuote = false;
      }
    }
    const lineIndent = leadingSpaces(rawLine);
    if (flowStack.length === 0 && inQuote === null) {
      while (
        blockIndentStack.length > 0 &&
        blockIndentStack[blockIndentStack.length - 1]! >= lineIndent
      ) {
        blockIndentStack.pop();
      }
      if (lineIndent > 0) blockIndentStack.push(lineIndent);
      if (
        blockIndentStack.length > MAX_YAML_NESTING_DEPTH ||
        lineIndent > MAX_YAML_NESTING_DEPTH * 2
      ) {
        throw new Error(
          `YAML block indentation depth exceeds maximum allowed limit (${MAX_YAML_NESTING_DEPTH}) at line ${lineNo}.`,
        );
      }
    }
    let currentKeyCol = lineIndent;
    let sawColonOnLine = false;
    let pendingNodeCol: number | null = null;
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i]!;
      if (inQuote === '"') {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') {
          inQuote = null;
          atNodeStart = false;
          inPlainScalar = false;
          justClosedQuote = true;
        }
        continue;
      }
      if (inQuote === "'") {
        if (ch === "'") {
          if (i + 1 < rawLine.length && rawLine[i + 1] === "'") {
            i += 1;
            continue;
          }
          inQuote = null;
          atNodeStart = false;
          inPlainScalar = false;
          justClosedQuote = true;
        }
        continue;
      }
      if (
        ch === "#" &&
        (i === 0 || rawLine[i - 1] === " " || rawLine[i - 1] === "\t")
      ) {
        break;
      }
      if (ch === " " || ch === "\t") {
        if (
          strict &&
          ch === "\t" &&
          inPlainScalar &&
          flowStack.length === 0 &&
          rawLine.slice(i).trim() === ""
        ) {
          throw new Error(
            `Trailing tab character after plain scalar is not allowed in YAML (line ${lineNo}).`,
          );
        }
        continue;
      }
      if (atNodeStart) {
        if (
          flowStack.length === 0 &&
          (ch === "-" || ch === "?") &&
          (i + 1 === rawLine.length ||
            rawLine[i + 1] === " " ||
            rawLine[i + 1] === "\t")
        ) {
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
          pendingNodeCol = null;
          continue;
        }
        if (pendingNodeCol === null && !sawColonOnLine) pendingNodeCol = i;
        if (
          rawLine.startsWith("<<", i) &&
          /^<<[ \t]*:(?:[ \t,\]]|[}]|$)/u.test(rawLine.slice(i))
        ) {
          throw new Error(
            `YAML merge keys ('<<:') are forbidden in OKF frontmatter (line ${lineNo}).`,
          );
        }
        if (ch === "&" || ch === "*") {
          throw new Error(
            `YAML ${ch === "&" ? "anchor" : "alias"} is forbidden in OKF frontmatter (line ${lineNo}).`,
          );
        }
        if (ch === "!") {
          while (
            i + 1 < rawLine.length &&
            !" \t,]}".includes(rawLine[i + 1]!)
          ) {
            i += 1;
          }
          continue;
        }
        if (ch === '"' || ch === "'") {
          inQuote = ch;
          escaped = false;
          atNodeStart = false;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
        if (ch === "[" || ch === "{") {
          flowStack.push(ch === "[" ? "]" : "}");
          if (flowStack.length > MAX_YAML_NESTING_DEPTH) {
            throw new Error(
              `YAML flow collection nesting depth exceeds maximum allowed limit (${MAX_YAML_NESTING_DEPTH}) at line ${lineNo}.`,
            );
          }
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
        if ((ch === "]" || ch === "}") && flowStack.length > 0) {
          if (flowStack[flowStack.length - 1] !== ch) {
            if (strict)
              throw new Error(
                `Mismatched closing bracket '${ch}' in YAML frontmatter (line ${lineNo}).`,
              );
          } else {
            flowStack.pop();
          }
          atNodeStart = false;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
        if (ch === "," && flowStack.length > 0) {
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
        if (flowStack.length === 0 && (ch === "|" || ch === ">")) {
          const hdr = stripBlockHdrComment(rawLine.slice(i));
          if (BLOCK_SCALAR_HDR.test(hdr)) {
            inBlockScalar = true;
            blockParentIndent = sawColonOnLine ? currentKeyCol : lineIndent;
            const dMatch = /[1-9]/u.exec(hdr.slice(1));
            blockBaseIndent = dMatch ? blockParentIndent + +dMatch[0] : null;
            break;
          }
        }
        if (
          ch === ":" &&
          (i + 1 === rawLine.length ||
            rawLine[i + 1] === " " ||
            rawLine[i + 1] === "\t")
        ) {
          sawColonOnLine = true;
          currentKeyCol = pendingNodeCol ?? lineIndent;
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
        if (strict && (ch === "@" || ch === "`")) {
          throw new Error(
            `Reserved YAML indicator '${ch}' cannot start a plain scalar (line ${lineNo}).`,
          );
        }
        atNodeStart = false;
        inPlainScalar = true;
        justClosedQuote = false;
        continue;
      }
      if (ch === ":") {
        const isMapColon =
          i + 1 === rawLine.length ||
          rawLine[i + 1] === " " ||
          rawLine[i + 1] === "\t" ||
          justClosedQuote ||
          (flowStack.length > 0 && ",]}".includes(rawLine[i + 1]!));
        if (isMapColon) {
          if (!sawColonOnLine && flowStack.length === 0) {
            sawColonOnLine = true;
            currentKeyCol = pendingNodeCol ?? lineIndent;
          }
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
      }
      if (flowStack.length > 0) {
        if (ch === ",") {
          atNodeStart = true;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
        if (ch === "]" || ch === "}") {
          if (flowStack[flowStack.length - 1] !== ch) {
            if (strict)
              throw new Error(
                `Mismatched closing bracket '${ch}' in YAML frontmatter (line ${lineNo}).`,
              );
          } else {
            flowStack.pop();
          }
          atNodeStart = false;
          inPlainScalar = false;
          justClosedQuote = false;
          continue;
        }
      }
      if (strict && justClosedQuote && flowStack.length === 0) {
        throw new Error(
          `Unexpected trailing characters after quoted YAML scalar (line ${lineNo}).`,
        );
      }
      justClosedQuote = false;
    }
  }
  if (strict && inQuote !== null)
    throw new Error("Unclosed quoted string in YAML frontmatter.");
  if (strict && flowStack.length > 0)
    throw new Error("Unclosed flow collection in YAML frontmatter.");
}
function canFastYaml(block: string): boolean {
  if (
    block.includes("*") ||
    block.includes("&") ||
    block.includes("<<") ||
    block.includes("\t") ||
    block.includes("{")
  )
    return false;
  const seen = new Set<string>();
  for (const l of block.split(/\r?\n/u)) {
    if (!l.trim() || /^\s*#/u.test(l)) continue;
    if (/^\s/u.test(l) || COMPACT_SEQ.test(l)) {
      if (
        seen.size === 0 ||
        /:(?:\s|$)/u.test(l) ||
        /^\s*(?:-\s+)*\?(?:\s|$)/u.test(l)
      )
        return false;
      continue;
    }
    const m = FM_KEY.exec(l);
    if (
      !m ||
      !FAST_YAML_KEY.test(m[1]!) ||
      YAML_CORE_KEYWORD.test(m[1]!) ||
      (m[2]! !== "" && !/^\s/u.test(m[2]!)) ||
      seen.has(m[1]!)
    )
      return false;
    seen.add(m[1]!);
  }
  return true;
}
const YAML_OPTS = {
  maxAliasCount: 0,
  merge: false,
  schema: "core",
  uniqueKeys: true,
} as const;
export const parseYamlFast = (block: string, strict = false): unknown => {
  assertSafeYamlFrontmatter(block, strict);
  return bunYaml && canFastYaml(block)
    ? bunYaml(block)
    : parseYaml(`\n${block}`, YAML_OPTS);
};
export const parseFrontmatterBlock = (
  block?: string,
): Record<string, unknown> | undefined => {
  if (block === undefined) return undefined;
  try {
    const f = parseYamlFast(block, false);
    return isRecord(f) ? f : undefined;
  } catch {
    return undefined;
  }
};
type Derived = { title: string; type: string };
export type FrontmatterIssue = { code: string; line?: number; message: string };
export type FrontmatterValidation =
  { valid: true } | { valid: false; issues: FrontmatterIssue[] };
export type FrontmatterRepair = { changed: boolean; content: string };
export type PersistedFrontmatterRepair = {
  changed: boolean;
  validation: FrontmatterValidation;
};
export interface IndexLabels {
  files: string;
  directories: string;
}
export interface WikiFrontmatterReport {
  generatedPages: string[];
  missingDescriptionPages: string[];
}
export interface SynchronizeWikiIndexesOptions {
  rootPath?: string;
  labels?: IndexLabels;
  conceptType?: string;
}
export interface GeneratedEvent {
  by: string;
  at?: string;
}
export interface ConceptSnapshot {
  bodyHash: string;
  generated?: GeneratedEvent;
}
export type GeneratedProvenanceSnapshot = ReadonlyMap<string, ConceptSnapshot>;
export interface PersistedGeneratedProvenanceEntry {
  page: string;
  bodyHash: string;
  generated?: { by: string; at?: string };
}
export type PersistedGeneratedProvenanceSnapshot =
  PersistedGeneratedProvenanceEntry[];
export interface FinalizeGeneratedProvenanceOptions {
  producerActorsByPage?: ReadonlyMap<string, string>;
  rootPath?: string;
}
export interface ClaimsVerificationEvent {
  by: string;
  at: string;
}
export interface ClaimsVerificationPageStore {
  discoverPages(): Promise<string[]>;
  readMarkdown(page: string): Promise<string>;
  writeMarkdown(page: string, content: string): Promise<void>;
}
export type ClaimsVerificationChanges = ReadonlyMap<string, string>;
export interface SynchronizeClaimsVerificationOptions {
  excludedPages?: ReadonlySet<string>;
  managedActorPattern?: RegExp;
}
const mkInvalid = (
  code: string,
  message: string,
  line?: number,
): FrontmatterValidation => ({
  issues: [{ code, ...(line ? { line } : {}), message }],
  valid: false,
});
const isAbsent = (v: unknown) =>
  v === null ||
  (typeof v === "string" && !v.trim()) ||
  (Array.isArray(v) && !v.length);
const okDate = (y: number, m: number, d: number) =>
  m >= 1 &&
  m <= 12 &&
  d >= 1 &&
  d <=
    31 -
      (m === 2
        ? y % 4 || (y % 100 === 0 && y % 400)
          ? 3
          : 2
        : ((m - 1) % 7) % 2);
export function parseOkfTimestampMs(v: unknown): number | null {
  if (v instanceof Date) {
    const ms = v.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof v !== "string" || CTRL_CHAR_RE.test(v)) return null;
  const s = v.trim();
  if (!s) return null;
  const dm = ISO_DATE.exec(s);
  if (dm) {
    const [y, m, d] = [+dm[1]!, +dm[2]!, +dm[3]!];
    return okDate(y, m, d) ? Date.UTC(y, m - 1, d, 0, 0, 0) : null;
  }
  const dt = ISO_DT.exec(s);
  if (
    !dt ||
    !okDate(+dt[1]!, +dt[2]!, +dt[3]!) ||
    +dt[4]! > 23 ||
    +dt[5]! > 59 ||
    +dt[6]! > 60 ||
    (dt[7] !== undefined && +dt[7] > 23) ||
    (dt[8] !== undefined && +dt[8] > 59)
  )
    return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}
function isTs(v: unknown): v is string {
  return typeof v === "string" && parseOkfTimestampMs(v) !== null;
}
const isActor = (v: unknown) =>
  isRecord(v) &&
  isNonEmpty(v.by) &&
  v.by.trim() !== "human:" &&
  (!has(v, "at") || isTs(v.at));
export const isCurrentOkfStatus = (v: unknown) =>
  v === undefined || isAbsent(v) || v === "draft" || v === "stable";
export function hasStaleVerifications(
  fm: Record<string, unknown> | undefined,
): boolean {
  if (!fm || !isRecord(fm) || !isRecord(fm.generated)) return false;
  const genMs = parseOkfTimestampMs(fm.generated.at);
  if (genMs === null) return false;
  const dated: number[] = [];
  for (const e of asRecArr(fm.verified)) {
    if (!isNonEmpty(e.by)) continue;
    const ms = parseOkfTimestampMs(e.at);
    if (ms !== null) dated.push(ms);
  }
  return dated.length > 0 && dated.every((ms) => ms < genMs);
}
export function deriveTrustTier(
  fm: Record<string, unknown> | undefined,
): OkfTrustTier {
  if (!fm || !isRecord(fm)) return "unverified";
  const genMs = isRecord(fm.generated)
    ? parseOkfTimestampMs(fm.generated.at)
    : null;
  let hasMachine = false;
  for (const e of asRecArr(fm.verified)) {
    if (!isNonEmpty(e.by)) continue;
    const verMs = parseOkfTimestampMs(e.at);
    if (verMs === null) continue;
    if (genMs !== null && verMs < genMs) continue;
    const by = e.by.trim();
    if (by.startsWith("human:")) {
      if (by.slice(6).trim()) return "human-reviewed";
    } else {
      hasMachine = true;
    }
  }
  return hasMachine ? "machine-confirmed" : "unverified";
}
export function isStaleOkf(
  fm: Record<string, unknown> | undefined,
  now: Date = new Date(),
): boolean {
  if (!fm || !isRecord(fm)) return false;
  const raw = fm.stale_after;
  if (
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && !raw.trim())
  )
    return false;
  const staleMs = parseOkfTimestampMs(raw);
  if (staleMs === null) return true;
  const nowMs = now.getTime();
  return Number.isNaN(nowMs) ? true : nowMs >= staleMs;
}
export function validateOkfFrontmatter(content: string): FrontmatterValidation {
  const clean = content.startsWith("\ufeff") ? content.slice(1) : content;
  const ls = clean.split(/\r?\n/u);
  if (ls[0]?.trimEnd() !== "---")
    return mkInvalid(
      "missing_opening_delimiter",
      "File must begin with `---`.",
      1,
    );
  const close = ls.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (close === -1)
    return mkInvalid(
      "missing_closing_delimiter",
      "Opening front matter has no closing `---` delimiter.",
    );
  const rawBlock = ls.slice(1, close).join("\n");
  if (Buffer.byteLength(rawBlock, "utf8") > MAX_FRONTMATTER_BYTES)
    return mkInvalid(
      "frontmatter_too_large",
      `Front matter exceeds ${MAX_FRONTMATTER_BYTES} bytes.`,
    );
  let f: unknown;
  try {
    f = parseYamlFast(rawBlock, true);
  } catch (e) {
    return mkInvalid("invalid_yaml", errMsg(e));
  }
  if (!isRecord(f))
    return mkInvalid(
      "invalid_yaml_root",
      "Front matter must be a YAML mapping.",
    );
  const issues: FrontmatterIssue[] = [];
  const add = (cond: boolean, code: string, message: string) => {
    if (cond) issues.push({ code, message });
  };
  add(!has(f, "type"), "missing_type", "Required field `type` is missing.");
  for (const k of STR_FIELDS)
    add(
      has(f, k) && !isNonEmpty(f[k]),
      `invalid_${k}`,
      `Field \`${k}\` must be a non-empty string.`,
    );
  const checks: [string, (v: unknown) => boolean, string][] = [
    [
      "tags",
      (v) => !Array.isArray(v) || v.some((t) => !isNonEmpty(t)),
      "Field `tags` must be a YAML list of non-empty strings.",
    ],
    [
      "aliases",
      (v) => !Array.isArray(v) || v.some((a) => !isNonEmpty(a)),
      "Field `aliases` must be a YAML list of non-empty strings.",
    ],
    [
      "generated",
      (v) => !isActor(v),
      `Field \`generated\` must be a mapping with a non-empty string \`by\` (actor) and an optional \`at\` timestamp: ${TS_DESC}.`,
    ],
    [
      "verified",
      (v) => !(Array.isArray(v) ? v : [v]).every(isActor),
      `Field \`verified\` must be a \`{by, at}\` mapping or a YAML list of them, each with a non-empty string \`by\` (actor) and any \`at\` value as a timestamp: ${TS_DESC}.`,
    ],
    [
      "sources",
      (v) =>
        !Array.isArray(v) ||
        v.some((e) => !isRecord(e) || !isNonEmpty(e.resource)),
      "Field `sources` must be a YAML list of mappings, each with a non-empty string `resource`.",
    ],
    [
      "status",
      isAbsent,
      "Field `status` must not be null, blank, or an empty list; omit it to mean `stable`.",
    ],
    [
      "stale_after",
      (v) => !isTs(v),
      `Field \`stale_after\` must be ${TS_DESC}.`,
    ],
  ];
  for (const [k, bad, m] of checks)
    add(has(f, k) && bad(f[k]), `invalid_${k}`, m);
  return issues.length ? { issues, valid: false } : { valid: true };
}
export const validatePersistedFile = (
  b: OkfStorageBackend,
  p: string,
): Promise<FrontmatterValidation> =>
  b
    .read(p)
    .then(validateOkfFrontmatter, (e) =>
      mkInvalid(
        "file_read_failed",
        `Could not read the final Markdown text: ${errMsg(e)}.`,
      ),
    );
export async function repairPersistedFile(
  b: OkfStorageBackend,
  p: string,
  t = "Reference",
): Promise<PersistedFrontmatterRepair> {
  const fail = (code: string, m: string): PersistedFrontmatterRepair => ({
    changed: false,
    validation: mkInvalid(code, m),
  });
  const c = await b.read(p).catch((e) => new Error(errMsg(e)));
  if (c instanceof Error)
    return fail(
      "file_read_failed",
      `Could not read the final Markdown text: ${c.message}.`,
    );
  const rep = repairOkfFrontmatter(c, p, t);
  if (!rep.changed)
    return { changed: false, validation: validateOkfFrontmatter(c) };
  return b.write(p, rep.content).then(
    async () => ({
      changed: true,
      validation: await validatePersistedFile(b, p),
    }),
    (e) =>
      fail(
        "file_write_failed",
        `Could not persist repaired Markdown text: ${errMsg(e)}.`,
      ),
  );
}
export function splitFrontmatter(c: string): { block?: string; body: string } {
  const m = FM_BLOCK.exec(c);
  return m ? { block: m[1] ?? "", body: c.slice(m[0].length) } : { body: c };
}
export const parseFrontmatterFields = (c: string) =>
  parseFrontmatterBlock(splitFrontmatter(c).block);
export const readFrontmatterField = (
  c: string,
  k: string,
): string | undefined => {
  const v = parseFrontmatterFields(c)?.[k];
  return typeof v === "string" ? v : undefined;
};
function quoteDoubleScalar(value: string): Scalar<string> {
  const scalar = new Scalar(value);
  scalar.type = Scalar.QUOTE_DOUBLE;
  return scalar;
}
function updateYamlFrontmatter(
  c: string,
  mutate: (doc: ReturnType<typeof parseDocument>) => boolean,
): string | undefined {
  const { block, body } = splitFrontmatter(c);
  if (block === undefined) return undefined;
  const doc = parseDocument(block, {
    ...YAML_OPTS,
    intAsBigInt: true,
    prettyErrors: false,
  });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return undefined;
  if (!mutate(doc)) return c;
  const bom = c.startsWith("\ufeff") ? "\ufeff" : "";
  if (doc.contents.items.length === 0)
    return `${bom}${body.replace(/^\r?\n/u, "")}`;
  const nl = /^\ufeff?---[ \t]*\r\n/u.test(c) ? "\r\n" : "\n";
  const rendered = doc
    .toString({ directives: false, lineWidth: 0 })
    .replace(/\n$/u, "")
    .replaceAll("\n", nl);
  return `${bom}---${nl}${rendered}${nl}---${nl}${body}`;
}
function replaceBlock(c: string, key: string, repl: readonly string[]): string {
  const bom = c.startsWith("\ufeff") ? "\ufeff" : "";
  const { block, body } = splitFrontmatter(c);
  if (block === undefined)
    return repl.length
      ? `${bom}---\n${repl.join("\n")}\n---\n\n${c.slice(bom.length)}`
      : c;
  const nl = /^\ufeff?---[ \t]*\r\n/u.test(c) ? "\r\n" : "\n";
  const ls = block ? block.split(/\r?\n/u) : [];
  const start = ls.findIndex((l) =>
    new RegExp(
      `^${key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*:`,
      "u",
    ).test(l),
  );
  if (start === -1)
    return repl.length
      ? `${bom}---${nl}${[...ls, ...repl].join(nl)}${nl}---${nl}${body}`
      : c;
  let end = start + 1;
  while (
    end < ls.length &&
    (ls[end] === "" || /^\s/u.test(ls[end]!) || COMPACT_SEQ.test(ls[end]!))
  )
    end += 1;
  const next = [...ls.slice(0, start), ...repl, ...ls.slice(end)];
  return next.length
    ? `${bom}---${nl}${next.join(nl)}${nl}---${nl}${body}`
    : `${bom}${body.replace(/^\r?\n/u, "")}`;
}
const setList = (
  c: string,
  k: string,
  items: readonly Record<string, unknown>[],
) =>
  items.length
    ? (updateYamlFrontmatter(c, (doc) => {
        doc.set(
          k,
          doc.createNode([...items], { aliasDuplicateObjects: false }),
        );
        return true;
      }) ??
      replaceBlock(c, k, [
        `${k}:`,
        ...stringify([...items], {
          aliasDuplicateObjects: false,
          lineWidth: 0,
        })
          .trimEnd()
          .split("\n")
          .map((l) => `  ${l}`),
      ]))
    : removeFrontmatterField(c, k);
export const setFrontmatterValue = (c: string, k: string, v: unknown) =>
  updateYamlFrontmatter(c, (doc) => {
    doc.set(k, doc.createNode(v, { aliasDuplicateObjects: false }));
    return true;
  }) ??
  replaceBlock(
    c,
    k,
    stringify({ [k]: v }, { aliasDuplicateObjects: false, lineWidth: 0 })
      .trimEnd()
      .split("\n"),
  );
function patchYamlScalarField(
  c: string,
  key: string,
  value: string,
): string | undefined {
  const { block, body } = splitFrontmatter(c);
  if (block === undefined) return undefined;
  const doc = parseDocument(block, {
    ...YAML_OPTS,
    intAsBigInt: true,
    keepSourceTokens: true,
    prettyErrors: false,
  });
  if (doc.errors.length > 0 || !isMap(doc.contents)) return undefined;
  const map = doc.contents;
  const bom = c.startsWith("\ufeff") ? "\ufeff" : "";
  const nl = /^\ufeff?---[ \t]*\r\n/u.test(c) ? "\r\n" : "\n";
  const formatted = JSON.stringify(value);
  const formattedKey =
    FAST_YAML_KEY.test(key) && !YAML_CORE_KEYWORD.test(key)
      ? key
      : JSON.stringify(key);
  const entry = `${formattedKey}: ${formatted}`;
  const pair = map.items.find((p) => isScalar(p.key) && p.key.value === key);
  let nextBlock: string | undefined;

  if (pair) {
    const sep = pair.srcToken?.sep ?? [];
    const colon = sep.find((t) => t.type === "map-value-ind");
    const valRange = isNode(pair.value) ? pair.value.range : undefined;
    const hasVal = Boolean(valRange && valRange[1] > valRange[0]);
    if (colon) {
      const colonEnd = colon.offset + colon.source.length;
      const postColonSep = sep.filter((t) => t.offset >= colonEnd);
      const comments = postColonSep
        .filter((t) => t.type === "comment")
        .map((t) => t.source);
      let endPos = colonEnd;
      if (hasVal) {
        let valEnd = valRange![1];
        if (valEnd > valRange![0] && block[valEnd - 1] === "\n") {
          valEnd -= 1;
          if (valEnd > valRange![0] && block[valEnd - 1] === "\r") valEnd -= 1;
        }
        endPos = Math.max(endPos, valEnd);
      }
      endPos = postColonSep
        .filter(
          (t) =>
            t.type === "tag" || t.type === "anchor" || t.type === "comment",
        )
        .reduce((max, t) => Math.max(max, t.offset + t.source.length), endPos);
      const tail = block.slice(endPos);
      const commentText = comments.length ? ` ${comments.join(`${nl} `)}` : "";
      const breakTail =
        comments.length > 0 &&
        tail.length > 0 &&
        !tail.startsWith("\n") &&
        !tail.startsWith("\r")
          ? nl
          : "";
      nextBlock = `${block.slice(0, colonEnd)} ${formatted}${commentText}${breakTail}${tail}`;
    } else if (isNode(pair.key) && pair.key.range) {
      if (map.flow) {
        const keyEnd = pair.key.range[1];
        nextBlock = `${block.slice(0, keyEnd)}: ${formatted}${block.slice(keyEnd)}`;
      } else {
        const startOff =
          pair.srcToken?.start?.find((t) => t.type === "explicit-key-ind")
            ?.offset ?? pair.key.range[0];
        const lineStart =
          startOff > 0 ? block.lastIndexOf("\n", startOff - 1) + 1 : 0;
        const indent = block.slice(lineStart, startOff);
        if (!/^[ ]*$/u.test(indent)) return undefined;
        const afterKey = pair.key.range[2];
        nextBlock =
          afterKey > 0 && block[afterKey - 1] === "\n"
            ? `${block.slice(0, afterKey)}${indent}: ${formatted}${nl}${block.slice(afterKey)}`
            : `${block.slice(0, afterKey)}${nl}${indent}: ${formatted}${block.slice(afterKey)}`;
      }
    }
  } else if (map.flow) {
    const flowToken =
      map.srcToken?.type === "flow-collection" ? map.srcToken : undefined;
    const closeToken = flowToken?.end.find((t) => t.type === "flow-map-end");
    const closePos = closeToken
      ? closeToken.offset
      : map.range
        ? map.range[1] - 1
        : -1;
    if (closePos < 1 || block[closePos] !== "}") return undefined;
    if (map.items.length === 0) {
      const openEnd = flowToken
        ? flowToken.start.offset + flowToken.start.source.length
        : map.range
          ? map.range[0] + 1
          : -1;
      if (openEnd < 1 || block[openEnd - 1] !== "{") return undefined;
      if (/^\s*$/u.test(block.slice(openEnd, closePos))) {
        nextBlock = `${block.slice(0, openEnd)} ${entry} ${block.slice(closePos)}`;
      } else {
        const leadNl = block[closePos - 1] === "\n" ? "" : nl;
        nextBlock = `${block.slice(0, closePos)}${leadNl}${entry}${nl}${block.slice(closePos)}`;
      }
    } else {
      const lastPair = map.items[map.items.length - 1]!;
      const lastIdx =
        flowToken && lastPair.srcToken
          ? flowToken.items.indexOf(lastPair.srcToken)
          : -1;
      const trailingComma =
        flowToken && lastIdx !== -1
          ? flowToken.items
              .slice(lastIdx + 1)
              .flatMap((it) => it.start)
              .find((t) => t.type === "comma")
          : undefined;
      if (trailingComma) {
        const commaEnd = trailingComma.offset + trailingComma.source.length;
        nextBlock = `${block.slice(0, commaEnd)} ${entry}${block.slice(commaEnd)}`;
      } else {
        const lastValRange = isNode(lastPair.value)
          ? lastPair.value.range
          : undefined;
        let insertPos: number | undefined;
        if (lastValRange && lastValRange[1] > lastValRange[0]) {
          insertPos = lastValRange[1];
        } else {
          const lastSig = [...(lastPair.srcToken?.sep ?? [])]
            .reverse()
            .find(
              (t) =>
                t.type === "map-value-ind" ||
                t.type === "tag" ||
                t.type === "anchor",
            );
          if (lastSig) insertPos = lastSig.offset + lastSig.source.length;
          else if (isNode(lastPair.key) && lastPair.key.range)
            insertPos = lastPair.key.range[1];
        }
        if (insertPos === undefined) return undefined;
        nextBlock = `${block.slice(0, insertPos)}, ${entry}${block.slice(insertPos)}`;
      }
    }
  } else {
    const mapRange = map.range;
    if (!mapRange) return undefined;
    let indent: string;
    if (map.srcToken?.type === "block-map") {
      indent = " ".repeat(map.srcToken.indent);
    } else {
      const firstOff = mapRange[0];
      const lineStart =
        firstOff > 0 ? block.lastIndexOf("\n", firstOff - 1) + 1 : 0;
      indent = block.slice(lineStart, firstOff);
      if (!/^[ ]*$/u.test(indent)) return undefined;
    }
    const insertPos = mapRange[1];
    nextBlock =
      insertPos > 0 && block[insertPos - 1] === "\n"
        ? `${block.slice(0, insertPos)}${indent}${entry}${nl}${block.slice(insertPos)}`
        : `${block.slice(0, insertPos)}${nl}${indent}${entry}${block.slice(insertPos)}`;
  }

  if (nextBlock === undefined) return undefined;
  const check = parseDocument(nextBlock, { ...YAML_OPTS, prettyErrors: false });
  const expectedLen = pair ? map.items.length : map.items.length + 1;
  if (
    check.errors.length > 0 ||
    !isMap(check.contents) ||
    check.contents.items.length !== expectedLen
  )
    return undefined;
  const checked = check.contents.items.find(
    (p) => isScalar(p.key) && p.key.value === key,
  );
  if (!checked || !isScalar(checked.value) || checked.value.value !== value)
    return undefined;
  return `${bom}---${nl}${nextBlock}${nl}---${nl}${body}`;
}
export const setFrontmatterField = (c: string, k: string, v: string) =>
  patchYamlScalarField(c, k, v) ??
  updateYamlFrontmatter(c, (doc) => {
    doc.set(k, quoteDoubleScalar(v));
    return true;
  }) ??
  replaceBlock(c, k, [`${k}: ${JSON.stringify(v)}`]);
export const setGeneratedEvent = (c: string, by: string, at?: string) =>
  updateYamlFrontmatter(c, (doc) => {
    const gen = new YAMLMap();
    gen.flow = true;
    gen.set("by", quoteDoubleScalar(by));
    if (at !== undefined) gen.set("at", quoteDoubleScalar(at));
    doc.set("generated", gen);
    return true;
  }) ??
  replaceBlock(c, "generated", [
    `generated: { by: ${JSON.stringify(by)}${at === undefined ? "" : `, at: ${JSON.stringify(at)}`} }`,
  ]);
export const setOkfSources = (
  c: string,
  s: readonly Record<string, unknown>[],
) => setList(c, "sources", s);
export const setOkfVerified = (
  c: string,
  e: readonly Record<string, unknown>[],
) => setList(c, "verified", e);
export const removeFrontmatterField = (c: string, k: string) =>
  updateYamlFrontmatter(c, (doc) => doc.delete(k)) ?? replaceBlock(c, k, []);
export function stampHumanVerification(
  markdown: string,
  humanId: string,
  at?: string,
): string {
  if (typeof humanId !== "string" || CTRL_CHAR_RE.test(humanId))
    throw new Error(`Invalid human verification actor: ${String(humanId)}`);
  const trimmed = humanId.trim();
  if (!trimmed) throw new Error("Human verification actor cannot be empty.");
  if (trimmed.includes(":") && !trimmed.startsWith("human:"))
    throw new Error(
      `Human verification actor must use 'human:<id>' namespace, got ${trimmed}.`,
    );
  const cleanId = (
    trimmed.startsWith("human:") ? trimmed.slice(6) : trimmed
  ).trim();
  if (!cleanId || !HUMAN_ID_RE.test(cleanId))
    throw new Error(`Invalid human verification actor ID: ${cleanId}`);
  const actor = `human:${cleanId}`;
  const timestamp =
    at === undefined
      ? new Date().toISOString().replace(/\.\d{3}Z$/u, "Z")
      : at.trim();
  if (CTRL_CHAR_RE.test(timestamp) || parseOkfTimestampMs(timestamp) === null)
    throw new Error(`Invalid ISO-8601 verification timestamp: ${timestamp}`);
  const { block } = splitFrontmatter(markdown);
  if (block === undefined)
    throw new Error(
      "Cannot stamp human verification on document without valid YAML frontmatter.",
    );
  const parsed = parseYamlFast(block, true);
  if (!isRecord(parsed)) throw new Error("Frontmatter must be a YAML mapping.");
  const existing = asRecArr(parsed.verified);
  let matched = false;
  const next = existing.map((entry) => {
    const copy = { ...entry };
    if (typeof copy.by === "string" && copy.by.trim() === actor) {
      copy.by = actor;
      copy.at = timestamp;
      matched = true;
    }
    return copy;
  });
  if (!matched) next.push({ by: actor, at: timestamp });
  return setOkfVerified(markdown, next);
}
export function bumpGeneratedAt(markdown: string, at?: string): string {
  const { block } = splitFrontmatter(markdown);
  if (block === undefined) return markdown;
  const fm = parseFrontmatterBlock(block) ?? {};
  let ts: string;
  if (at !== undefined) {
    const clean = at.trim();
    if (CTRL_CHAR_RE.test(clean) || parseOkfTimestampMs(clean) === null)
      throw new Error(`Invalid ISO-8601 timestamp for generated.at: ${at}`);
    ts = clean;
  } else {
    const verSecs = new Set<number>();
    for (const e of asRecArr(fm.verified)) {
      const ms = parseOkfTimestampMs(e.at);
      if (ms !== null) verSecs.add(Math.floor(ms / 1000));
    }
    let sec = Math.floor(Date.now() / 1000);
    while (verSecs.has(sec)) sec += 1;
    ts = new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/u, "Z");
  }
  const gen = isRecord(fm.generated) ? fm.generated : undefined;
  const by = gen && isNonEmpty(gen.by) ? gen.by.trim() : "process:okf-update";
  const extraKeys = gen
    ? Object.keys(gen).filter((k) => k !== "by" && k !== "at")
    : [];
  if (extraKeys.length === 0) return setGeneratedEvent(markdown, by, ts);
  return setFrontmatterValue(markdown, "generated", { ...gen, by, at: ts });
}
function resolveRelPosixChecked(baseDir: string, rel: string): string | null {
  const segs = [
    ...(baseDir ? baseDir.split("/").filter(Boolean) : []),
    ...rel.split("/"),
  ];
  const out: string[] = [];
  for (const s of segs) {
    if (!s || s === ".") continue;
    if (s === "..") {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(s);
    }
  }
  return out.join("/");
}
export function resolveOkfPath(
  rawPath: string,
  pagePath: string,
  isV03 = true,
  existingPaths?: ReadonlySet<string>,
): string | null {
  if (typeof rawPath !== "string") return null;
  const raw = rawPath.trim();
  if (!raw || PATH_SCHEME_RE.test(raw) || raw.startsWith("//")) return null;
  const noFrag = raw.split("#", 1)[0]?.split("?", 1)[0] ?? "";
  const clean = decodeSafe(noFrag).replaceAll("\\", "/");
  const normPage = normRel(pagePath);
  if (!clean) return normPage;
  if (clean.startsWith("/")) return resolveRelPosixChecked("", clean.slice(1));
  const pageDir = px.dirname(`/${normPage}`).replace(/^\/+/u, "");
  const fromDir = resolveRelPosixChecked(pageDir, clean);
  if (existingPaths) {
    if (fromDir !== null && existingPaths.has(fromDir)) return fromDir;
    if (!isV03) {
      const fromRoot = resolveRelPosixChecked("", clean);
      if (fromRoot !== null && existingPaths.has(fromRoot)) return fromRoot;
    }
    return fromDir;
  }
  if (!isV03 && !clean.startsWith("./") && !clean.startsWith("../")) {
    return resolveRelPosixChecked("", clean);
  }
  return fromDir;
}
export function prependOkfLogEntry(
  existingLog: string,
  operation: string,
  summary: string,
  date?: string,
): string {
  const op = operation.trim();
  const sum = summary.replace(/\r?\n/gu, " ").trim();
  const entryLine = op
    ? sum
      ? `- **${op}** | ${sum}`
      : `- **${op}**`
    : sum
      ? `- ${sum}`
      : "";
  const day = (date ?? new Date().toISOString().slice(0, 10)).trim();
  const dm = ISO_DATE.exec(day);
  if (!dm || !okDate(+dm[1]!, +dm[2]!, +dm[3]!))
    throw new Error(`Invalid ISO date for log entry: ${day}`);
  const noBom = existingLog.startsWith("\ufeff")
    ? existingLog.slice(1)
    : existingLog;
  const nl = noBom.includes("\r\n") ? "\r\n" : "\n";
  const workText = splitFrontmatter(noBom).body;
  if (!entryLine) return workText;
  if (!workText.trim())
    return `# Activity Log${nl}${nl}## ${day}${nl}${entryLine}${nl}`;
  const lines = workText.split(/\r?\n/u);
  const todayHeading = `## ${day}`;
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let insertIdx: number | null = null;
  let firstNonDateH2: number | null = null;
  let sawAnyDateH2 = false;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!;
    if (fenceChar === null) {
      const fm = LOG_OPEN_FENCE.exec(line);
      if (fm) {
        const marker = fm[1]!;
        const info = fm[2] ?? "";
        if (!(marker[0] === "`" && info.includes("`"))) {
          fenceChar = marker[0]!;
          fenceLen = marker.length;
          continue;
        }
      }
    } else {
      const strippedL = line.replace(/^[ \t]+/u, "");
      const indentLen = line.length - strippedL.length;
      const strippedAll = strippedL.replace(/[ \t]+$/u, "");
      if (
        indentLen <= 3 &&
        strippedAll.length >= fenceLen &&
        [...strippedAll].every((c) => c === fenceChar)
      ) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    const h2 = LOG_H2.exec(line);
    if (!h2) continue;
    const rest = h2[1]!
      .trim()
      .replace(/[ \t]+#+[ \t]*$/u, "")
      .trim();
    if (rest === day) {
      let at = idx + 1;
      if (
        at < lines.length &&
        !lines[at]!.trim() &&
        at + 1 < lines.length &&
        lines[at + 1]!.trim() &&
        !LOG_H2.test(lines[at + 1]!)
      ) {
        at += 1;
      }
      lines.splice(at, 0, entryLine);
      return `${lines.join(nl).replace(/(?:\r?\n)+$/u, "")}${nl}`;
    }
    const hd = LOG_DATE_HEADING.exec(rest);
    if (hd) {
      const headingDate = hd[1] ?? hd[2]!;
      const hdm = ISO_DATE.exec(headingDate);
      if (!hdm || !okDate(+hdm[1]!, +hdm[2]!, +hdm[3]!)) {
        if (firstNonDateH2 === null) firstNonDateH2 = idx;
        continue;
      }
      sawAnyDateH2 = true;
      if (headingDate <= day && insertIdx === null) {
        insertIdx = idx;
        break;
      }
    } else if (firstNonDateH2 === null) {
      firstNonDateH2 = idx;
    }
  }
  if (insertIdx === null && !sawAnyDateH2) insertIdx = firstNonDateH2;
  if (insertIdx !== null) {
    const block = [todayHeading, entryLine, ""];
    if (insertIdx > 0 && lines[insertIdx - 1]!.trim()) block.unshift("");
    lines.splice(insertIdx, 0, ...block);
    return `${lines.join(nl).replace(/(?:\r?\n)+$/u, "")}${nl}`;
  }
  const base = workText.replace(/(?:\r?\n)+$/u, "");
  return `${base}${nl}${nl}${todayHeading}${nl}${entryLine}${nl}`;
}
function deriveUniqueSourceId(
  resource: string,
  usedIds: Set<string>,
  index: number,
): string {
  let cleaned = resource.trim();
  if (cleaned.startsWith("[[") && cleaned.endsWith("]]"))
    cleaned = cleaned.slice(2, -2).split("|", 1)[0]!.trim();
  cleaned = cleaned
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u, "")
    .split("?", 1)[0]!
    .split("#", 1)[0]!
    .replace(/\/+$/u, "");
  const parts = cleaned.split("/").filter(Boolean);
  const rawCand = (parts[parts.length - 1] ?? `src-${index + 1}`).replace(
    /\.(?:md|pptx|pdf|docx|xlsx|html|mhtml|txt|json|yaml|yml|csv)$/iu,
    "",
  );
  let slug = rawCand
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  if (!slug || /^\d/u.test(slug) || YAML_RESERVED_SLUGS.has(slug))
    slug = slug ? `src-${slug}` : `src-${index + 1}`;
  slug = slug.slice(0, 32).replace(/-+$/u, "") || `src-${index + 1}`;
  const base = slug;
  let counter = 2;
  while (usedIds.has(slug)) {
    slug = `${base}-${counter}`;
    counter += 1;
  }
  usedIds.add(slug);
  return slug;
}
export function migrateLegacySourcesInFrontmatter(
  markdown: string,
): FrontmatterRepair {
  const { block } = splitFrontmatter(markdown);
  if (block === undefined) return { changed: false, content: markdown };
  const fm = parseFrontmatterBlock(block);
  if (!fm || !Array.isArray(fm.sources))
    return { changed: false, content: markdown };
  const hasLegacy = fm.sources.some(
    (item) => typeof item === "string" && item.trim() !== "",
  );
  if (!hasLegacy) return { changed: false, content: markdown };
  const usedIds = new Set<string>();
  for (const item of fm.sources) {
    if (isRecord(item) && isNonEmpty(item.id)) usedIds.add(item.id.trim());
  }
  const migrated: Record<string, unknown>[] = [];
  fm.sources.forEach((item, idx) => {
    if (typeof item === "string") {
      const res = item.trim();
      if (!res) return;
      migrated.push({
        id: deriveUniqueSourceId(res, usedIds, idx),
        resource: res,
      });
    } else if (isRecord(item)) {
      migrated.push({ ...item });
    }
  });
  const next = setOkfSources(markdown, migrated);
  return { changed: next !== markdown, content: next };
}
export function deriveMinimalFrontmatter(
  body: string,
  fp: string,
  t = "Reference",
): Derived {
  const h = /^#\s+(.+?)\s*$/mu.exec(body)?.[1]?.trim();
  const base = fp.replace(/^.*\//u, "").replace(/\.md$/iu, "");
  const sp = base.replace(/[-_]+/gu, " ").trim();
  return {
    type: t,
    title: h ?? (sp ? sp[0]!.toUpperCase() + sp.slice(1) : base),
  };
}
export const renderFrontmatter = (f: Derived, o: { generated: boolean }) =>
  `---\ntype: ${JSON.stringify(f.type)}\ntitle: ${JSON.stringify(f.title)}${o.generated ? `\n${OKF_GENERATED_FIELD}: true` : ""}\n---\n\n`;
export const normalizeConceptContent = (
  c: string,
  p: string,
  t = "Reference",
) => repairOkfFrontmatter(c, p, t);
export function repairOkfFrontmatter(
  content: string,
  fp: string,
  t = "Reference",
): FrontmatterRepair {
  if (validateOkfFrontmatter(content).valid) return { changed: false, content };
  const f = parseFrontmatterFields(content);
  const { body } = splitFrontmatter(content);
  const d = deriveMinimalFrontmatter(body, fp, isNonEmpty(t) ? t : "Reference");
  const rebuild = () => {
    const out = `${renderFrontmatter(d, { generated: true })}${body}`;
    return { changed: out !== content, content: out };
  };
  if (!f) return rebuild();
  let r = content;
  const noType = !isNonEmpty(f.type);
  if (noType)
    r = setFrontmatterValue(
      setFrontmatterField(r, "type", d.type),
      OKF_GENERATED_FIELD,
      true,
    );
  if ((noType && !has(f, "title")) || (has(f, "title") && !isNonEmpty(f.title)))
    r = setFrontmatterField(r, "title", d.title);
  for (const [k, bad] of [
    ...OPT_STR.map((k): [string, boolean] => [k, !isNonEmpty(f[k])]),
    ["generated", !isActor(f.generated)] as [string, boolean],
    ["status", isAbsent(f.status)] as [string, boolean],
    ["stale_after", !isTs(f.stale_after)] as [string, boolean],
  ])
    if (has(f, k) && bad) r = removeFrontmatterField(r, k);
  if (has(f, "tags")) {
    const tags = Array.isArray(f.tags)
      ? f.tags.filter(isNonEmpty)
      : isNonEmpty(f.tags)
        ? [f.tags]
        : [];
    r = tags.length
      ? setFrontmatterValue(r, "tags", tags)
      : removeFrontmatterField(r, "tags");
  }
  if (has(f, "aliases")) {
    const aliases = readAliases(f.aliases);
    r = aliases.length
      ? setFrontmatterValue(r, "aliases", aliases)
      : removeFrontmatterField(r, "aliases");
  }
  if (has(f, "verified"))
    r = setOkfVerified(r, asRecArr(f.verified).filter(isActor));
  if (has(f, "sources"))
    r = setOkfSources(
      r,
      asRecArr(f.sources).filter((s) => isNonEmpty(s.resource)),
    );
  return validateOkfFrontmatter(r).valid
    ? { changed: r !== content, content: r }
    : rebuild();
}
const INDEX_MAP = Object.fromEntries(
  "en:Files|Directories,ar:ملفات|مجلدات,bg:Файлове|Директории,ca:Fitxers|Directoris,cs:Soubory|Adresáře,da:Filer|Mapper,de:Dateien|Verzeichnisse,el:Αρχεία|Κατάλογοι,es:Archivos|Directorios,fi:Tiedostot|Hakemistot,fr:Fichiers|Répertoires,he:קבצים|תיקיות,hi:फ़ाइलें|निर्देशिकाएँ,hr:Datoteke|Direktoriji,hu:Fájlok|Könyvtárak,id:Berkas|Direktori,it:File|Cartelle,ja:ファイル|ディレクトリ,ko:파일|디렉터리,ms:Fail|Direktori,nb:Filer|Mapper,nl:Bestanden|Mappen,no:Filer|Mapper,pl:Pliki|Katalogi,pt:Arquivos|Diretórios,pt-PT:Ficheiros|Diretórios,ro:Fișiere|Directoare,ru:Файлы|Каталоги,sk:Súbory|Adresáre,sl:Datoteke|Mape,sr:Датотеке|Директоријуми,sv:Filer|Kataloger,th:ไฟล์|ไดเรกทอรี,tr:Dosyalar|Dizinler,uk:Файли|Каталоги,vi:Tập tin|Thư mục,zh:文件|目录,zh-TW:檔案|目錄"
    .split(",")
    .map((e) => e.split(":") as [string, string]),
);
const INDEX_HEADINGS = new Set(
  Object.values(INDEX_MAP).flatMap((pair) =>
    pair.split("|").map((label) => "# " + label),
  ),
);
const TYPE_MAP = Object.fromEntries(
  "en:Reference,ar:مرجع,ca:Referència,cs:Reference,da:Reference,de:Referenz,el:Αναφορά,es:Referencia,fr:Référence,hi:संदर्भ,hr:Referenca,id:Referensi,it:Riferimento,ja:リファレンス,ko:참조,ms:Rujukan,nb:Referanse,nl:Referentie,no:Referanse,pt:Referência,ro:Referință,ru:Справочник,sk:Referencia,sr:Референца,sv:Referens,th:อ้างอิง,tr:Referans,uk:Довідник,vi:Tham khảo,zh:参考,zh-TW:參考"
    .split(",")
    .map((e) => e.split(":") as [string, string]),
);
const pickLang = (m: Record<string, string>, lang?: string) => {
  if (!lang) return undefined;
  if (lang in m) return m[lang];
  try {
    return m[new Intl.Locale(lang).language];
  } catch {
    return undefined;
  }
};
export const resolveIndexLabels = (lang?: string): IndexLabels => {
  const v = pickLang(INDEX_MAP, lang);
  if (!v) return ENGLISH_INDEX_LABELS;
  const [files, directories] = v.split("|");
  return { files: files!, directories: directories! };
};
export const resolveConceptTypeLabel = (lang?: string): string =>
  pickLang(TYPE_MAP, lang) ?? ENGLISH_CONCEPT_TYPE;
const eName = (e: OkfFileEntry) => px.basename(e.path.replace(/\/$/u, ""));
const isMarkdownFile = (e: OkfFileEntry, n: string) =>
  !e.isDir &&
  Boolean(n) &&
  !n.startsWith(".") &&
  px.extname(n).toLowerCase() === ".md";
async function normalizeFile(
  b: OkfStorageBackend,
  p: string,
  t = ENGLISH_CONCEPT_TYPE,
) {
  const n = normalizeConceptContent(await b.read(p), p, t);
  if (n.changed) await b.write(p, n.content);
  return n.content;
}
async function collectDirs(
  b: OkfStorageBackend,
  dir: string,
): Promise<Array<{ entries: OkfFileEntry[]; path: string }>> {
  const entries = await b.list(dir);
  const desc = await Promise.all(
    entries
      .filter((e) => e.isDir && !eName(e).startsWith("."))
      .map((e) => collectDirs(b, px.join(dir, eName(e)))),
  );
  return [...desc.flat(), { entries, path: dir }];
}
function renderRootFm(existing: string | null): string {
  const fresh = `---\nokf_version: ${JSON.stringify(OKF_VERSION)}\n---\n\n`;
  const block =
    existing === null ? undefined : splitFrontmatter(existing).block;
  const fields = block === undefined ? undefined : parseFrontmatterBlock(block);
  if (block === undefined || !fields) return fresh;
  const exp = { ...fields, okf_version: OKF_VERSION };
  const ok = (c: string) => isDeepStrictEqual(parseFrontmatterFields(c), exp);
  const kept = `---\n${block}\n---\n`;
  const ed = setFrontmatterField(kept, "okf_version", OKF_VERSION);
  if (ok(ed)) return `${ed}\n`;
  const re = `---\n${stringify(exp, { lineWidth: 0 }).trimEnd()}\n---\n`;
  return `${ok(re) ? re : kept}\n`;
}
function renderLinks(h: string, ls: [string, string, string?][]): string {
  if (!ls.length) return "";
  ls.sort(([a], [b]) => cmp(a, b));
  return `# ${h}\n\n${ls.map(([href, l, d]) => `- [${l.replace(/[\\[\]]/gu, "\\$&")}](${href})${d ? ` - ${d}` : ""}`).join("\n")}`;
}
export async function synchronizeWikiIndexes(
  b: OkfStorageBackend,
  o: SynchronizeWikiIndexesOptions = {},
): Promise<WikiFrontmatterReport> {
  const root = normalizeVirtualPath(o.rootPath ?? "/");
  const labels = o.labels ?? ENGLISH_INDEX_LABELS;
  const t = o.conceptType ?? ENGLISH_CONCEPT_TYPE;
  const report: WikiFrontmatterReport = {
    generatedPages: [],
    missingDescriptionPages: [],
  };
  const wikiFiles: [string, string][] = [];
  for (const dir of await collectDirs(b, root)) {
    if (isRawPath(px.relative(root, dir.path) + "/")) continue;
    const files: [string, string, string?][] = [];
    const dirs: [string, string][] = [];
    for (const e of dir.entries) {
      const n = eName(e);
      if (!n || n.startsWith(".")) continue;
      if (e.isDir) {
        if (dir.path === root && isRawPath(n + "/")) continue;
        dirs.push([`${encodeURIComponent(n)}/`, n]);
        continue;
      }
      if (!isMarkdownFile(e, n)) continue;
      const fp = px.join(dir.path, n);
      const rel = px.relative(root, fp);
      if (!isWikiConceptPath(rel)) continue;
      const raw = await b.read(fp);
      if (!isOkfConceptDocument(rel, raw)) continue;
      const normalized = normalizeConceptContent(raw, fp, t);
      if (normalized.changed) await b.write(fp, normalized.content);
      const f = parseFrontmatterFields(normalized.content);
      const d = isNonEmpty(f?.description) ? f.description : undefined;
      const title = isNonEmpty(f?.title) ? f.title : px.basename(n, ".md");
      files.push([encodeURIComponent(n), title, d]);
      if (rel.startsWith("wiki/"))
        wikiFiles.push([
          rel.split("/").map(encodeURIComponent).join("/"),
          title,
        ]);
      if (f?.[OKF_GENERATED_FIELD] === true) report.generatedPages.push(rel);
      if (d === undefined) report.missingDescriptionPages.push(rel);
    }
    const idx = px.join(dir.path, INDEX_FILE);
    const ex = dir.entries.some((e) => !e.isDir && eName(e) === INDEX_FILE)
      ? await b.read(idx)
      : null;
    if (ex) {
      const lines = splitFrontmatter(ex).body.trim().split(/\r?\n/u);
      if (
        lines.some(
          (line) =>
            line &&
            !INDEX_HEADINGS.has(line) &&
            !/^- \[.+\]\(.+\)(?: - .*)?$/u.test(line),
        )
      )
        continue;
    }
    if (dir.path === root) files.push(...wikiFiles);
    const secs = [
      renderLinks(labels.files, files),
      renderLinks(labels.directories, dirs),
    ]
      .filter(Boolean)
      .join("\n\n");
    const next = `${dir.path === root ? renderRootFm(ex) : ""}${secs || `# ${labels.files}`}\n`;
    if (ex !== next) await b.write(idx, next);
  }
  return report;
}
export async function migrateWikiToOkf(
  b: OkfStorageBackend,
  o: { rootPath?: string; conceptType?: string } = {},
): Promise<void> {
  for (const p of await listWikiConceptPaths(
    b,
    normalizeVirtualPath(o.rootPath ?? "/"),
  ))
    await normalizeFile(b, p, o.conceptType ?? ENGLISH_CONCEPT_TYPE);
}
export async function listWikiConceptPaths(
  b: OkfStorageBackend,
  rootPath = "/",
  includeRaw = false,
): Promise<string[]> {
  const root = normalizeVirtualPath(rootPath);
  const candidates = (await collectDirs(b, root)).flatMap((d) =>
    d.entries.flatMap((e) =>
      isMarkdownFile(e, eName(e)) ? [px.join(d.path, eName(e))] : [],
    ),
  );
  const kept = await Promise.all(
    candidates.map(async (p): Promise<string | null> => {
      const rel = px.relative(root, p);
      if (includeRaw && isRawPath(rel)) return p;
      if (!isWikiConceptPath(rel)) return null;
      const content = await b.read(p).catch(() => null);
      return content !== null && isOkfConceptDocument(rel, content) ? p : null;
    }),
  );
  return kept.filter((p): p is string => p !== null).sort(cmp);
}
const copyGen = (g?: GeneratedEvent) =>
  g ? { generated: { by: g.by, ...(g.at ? { at: g.at } : {}) } } : {};
export const hashConceptBody = (c: string): string =>
  sha256(splitFrontmatter(c).body);
export const serializeGeneratedProvenance = (
  snap: GeneratedProvenanceSnapshot,
): PersistedGeneratedProvenanceSnapshot =>
  [...snap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([page, { bodyHash, generated }]) => ({
      page,
      bodyHash,
      ...copyGen(generated),
    }));
export const deserializeGeneratedProvenance = (
  persisted: PersistedGeneratedProvenanceSnapshot,
): GeneratedProvenanceSnapshot =>
  new Map(
    persisted.map(({ page, bodyHash, generated }) => [
      page,
      { bodyHash, ...copyGen(generated) },
    ]),
  );
function readGen(c: string): GeneratedEvent | undefined {
  const v = parseFrontmatterFields(c)?.generated;
  return isRecord(v) &&
    isNonEmpty(v.by) &&
    (v.at === undefined || isNonEmpty(v.at))
    ? { by: v.by, ...(typeof v.at === "string" && { at: v.at }) }
    : undefined;
}
export async function snapshotGeneratedProvenance(
  b: OkfStorageBackend,
  rootPath = "/",
): Promise<GeneratedProvenanceSnapshot> {
  const out = new Map<string, ConceptSnapshot>();
  for (const p of await listWikiConceptPaths(b, rootPath)) {
    const c = await b.read(p);
    out.set(p, { bodyHash: hashConceptBody(c), generated: readGen(c) });
  }
  return out;
}
export async function finalizeGeneratedProvenance(
  b: OkfStorageBackend,
  initial: GeneratedProvenanceSnapshot,
  now: string,
  actor0: string,
  o: FinalizeGeneratedProvenanceOptions = {},
): Promise<void> {
  const reqActor = (a: string, suffix = "") => {
    if (!a.trim())
      throw new Error(
        `Generated provenance requires a non-empty producer actor${suffix}.`,
      );
  };
  reqActor(actor0);
  for (const [p, a] of o.producerActorsByPage ?? []) reqActor(a, ` for ${p}`);
  for (const p of await listWikiConceptPaths(b, o.rootPath ?? "/")) {
    const c = await b.read(p).catch(() => null);
    if (c === null) continue;
    const init = initial.get(p);
    const actor = o.producerActorsByPage?.get(p) ?? actor0;
    const [prev, cur] = [init?.generated, readGen(c)];
    const cand =
      init === undefined || init.bodyHash !== hashConceptBody(c)
        ? `${removeFrontmatterField(setGeneratedEvent(c, actor, now), "timestamp").replace(/[\r\n]*$/u, "")}\n`
        : prev && cur?.by === prev.by && cur.at === prev.at
          ? c
          : prev
            ? setGeneratedEvent(c, prev.by, prev.at)
            : removeFrontmatterField(c, "generated");
    const rec = repairOkfFrontmatter(cand, p).content;
    if (rec !== c) await b.write(p, rec).catch(() => undefined);
  }
}
export const createStorageVerificationPageStore = (
  b: OkfStorageBackend,
  rootPath = "/",
): ClaimsVerificationPageStore => ({
  discoverPages: () => listWikiConceptPaths(b, rootPath),
  readMarkdown: (p) => b.read(p),
  writeMarkdown: (p, c) => b.write(p, c),
});
export async function synchronizeClaimsVerification(
  store: ClaimsVerificationPageStore,
  verByPage: ReadonlyMap<string, ClaimsVerificationEvent | null>,
  o: SynchronizeClaimsVerificationOptions = {},
): Promise<ClaimsVerificationChanges> {
  const excl = o.excludedPages ?? new Set<string>();
  const re = o.managedActorPattern ?? /^okf-kb\//u;
  const changes = new Map<string, string>();
  for (const p of await store.discoverPages()) {
    if (excl.has(p)) continue;
    const c = await store.readMarkdown(p);
    const rep = repairOkfFrontmatter(c, p).content;
    const raw = parseFrontmatterFields(rep)?.verified;
    const cur = asRecArr(raw).filter(
      (e): e is Record<string, unknown> & { by: string } =>
        isNonEmpty(e.by) && (e.at === undefined || isNonEmpty(e.at)),
    );
    const active = verByPage.get(p);
    const next = [
      ...cur.filter((e) => !re.test(e.by)),
      ...(active ? [{ ...active }] : []),
    ];
    const proj =
      isDeepStrictEqual(cur, next) && (raw === undefined || Array.isArray(raw))
        ? rep
        : repairOkfFrontmatter(setOkfVerified(rep, next), p).content;
    if (proj !== c) {
      await store.writeMarkdown(p, proj);
      changes.set(p, c);
    }
  }
  return changes;
}
export async function rollbackClaimsVerification(
  store: ClaimsVerificationPageStore,
  orig: ClaimsVerificationChanges,
  pages: readonly string[],
): Promise<void> {
  for (const p of pages) {
    const c = orig.get(p);
    if (c !== undefined) await store.writeMarkdown(p, c);
  }
}
