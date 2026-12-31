import { createHash } from "node:crypto";
import type { AttestationFreshness, ComputationSource } from "@okf-kb/shared";
import { marked, type Tokens } from "marked";
import * as FM from "./frontmatter.js";
import { isLosslessUtf8, normRel, validateRawBundlePath } from "./storage.js";

const ATX_HEADING_RE = /^[ \t]{0,3}#{1,6}(?:[ \t]|$)/u;
const FENCED_CODE_RE = /^[ \t]{0,3}(?:`{3,}|~{3,})/u;
const STRICT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const STRICT_ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/u;
const UTF8_DECODER = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

export interface ParsedComputationParameter {
  name: string;
  type: string;
  required: boolean;
  description?: string;
  default?: unknown;
  [key: string]: unknown;
}

export interface ParseAttestedComputationOptions {
  readBundleFile: (relPath: string) => Uint8Array | string | undefined;
  hasBundleFile: (relPath: string) => boolean;
  now?: Date;
}

export interface ParsedAttestedComputation {
  pagePath: string;
  title: string;
  description?: string;
  runtime: string;
  parameters: ParsedComputationParameter[];
  computationSource: ComputationSource;
  computationPath?: string;
  computationContent?: string;
  computationBytes?: Uint8Array;
  computationLang?: string;
  computationDigest?: string;
  contractDigest: string;
  executorResource?: string;
  executorReceiptFields: string[];
  attesterResource?: string;
  status?: string;
  staleAfter?: string;
  trustTier: FM.OkfTrustTier;
  freshness: AttestationFreshness;
  issues: string[];
  warnings: string[];
}

export interface InlineComputationFenceResult {
  found: boolean;
  fenceCount: number;
  code?: string;
  lang?: string;
}

export type ValidateComputationParametersResult =
  | { ok: true; bound: Record<string, unknown> }
  | { ok: false; errors: string[] };

const sha256Bytes = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  FM.isRecord(v) && Object.prototype.toString.call(v) === "[object Object]";

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((el) => canonicalJson(el === undefined ? null : el)).join(",")}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`;
}

const extractRawFencedCode = (
  body: string,
  tokens: ReadonlyArray<{ raw?: string }>,
  targetIndex: number,
  fallbackText: string,
): string => {
  const targetRaw = tokens[targetIndex]?.raw;
  if (targetRaw === undefined) return fallbackText;
  let normStart = 0;
  for (let k = 0; k < targetIndex; k += 1) {
    normStart += tokens[k]?.raw?.length ?? 0;
  }
  const normEnd = normStart + targetRaw.length;
  let r = 0;
  let n = 0;
  let rawStart = -1;
  while (n < normEnd && r < body.length) {
    if (n === normStart) rawStart = r;
    if (body[r] === "\r" && body[r + 1] === "\n") {
      r += 2;
    } else {
      r += 1;
    }
    n += 1;
  }
  if (rawStart === -1 && n === normStart) rawStart = r;
  if (rawStart === -1 || n !== normEnd) return fallbackText;
  const rawFence = body.slice(rawStart, r);
  if (rawFence.replace(/\r\n|\r/gu, "\n") !== targetRaw) return fallbackText;
  const lines: Array<{ content: string; eol: string }> = [];
  let start = 0;
  for (let i = 0; i < rawFence.length; i += 1) {
    const ch = rawFence[i]!;
    if (ch === "\r") {
      const eol = rawFence[i + 1] === "\n" ? "\r\n" : "\r";
      lines.push({ content: rawFence.slice(start, i), eol });
      i += eol.length - 1;
      start = i + 1;
    } else if (ch === "\n") {
      lines.push({ content: rawFence.slice(start, i), eol: "\n" });
      start = i + 1;
    }
  }
  if (start < rawFence.length) {
    lines.push({ content: rawFence.slice(start), eol: "" });
  }
  if (lines.length <= 1) return "";
  const openMatch = /^( {0,3})(`{3,}|~{3,})/u.exec(lines[0]!.content);
  if (!openMatch) return fallbackText;
  const indent = openMatch[1]!.length;
  const fenceChar = openMatch[2]![0]!;
  const fenceLen = openMatch[2]!.length;
  const lastLine = lines[lines.length - 1]!;
  const closeFenceRe = new RegExp(
    `^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`,
    "u",
  );
  const bodyLines = closeFenceRe.test(lastLine.content)
    ? lines.slice(1, -1)
    : lines.slice(1);
  if (!bodyLines.length) return "";
  let out = "";
  for (let i = 0; i < bodyLines.length; i += 1) {
    const { content, eol } = bodyLines[i]!;
    let stripped = content;
    if (indent > 0) {
      const prefix = /^[ \t]{1,3}/u.exec(content)?.[0];
      if (prefix) {
        const tabIdx = prefix.indexOf("\t");
        stripped =
          tabIdx !== -1 && tabIdx < indent
            ? " ".repeat(4 - indent) + content.slice(tabIdx + 1)
            : content.slice(Math.min(prefix.length, indent));
      }
    }
    if (i < bodyLines.length - 1 || stripped === "") {
      out += stripped + eol;
    } else {
      out += stripped;
    }
  }
  return out;
};

export function extractInlineComputationFence(
  body: string,
): InlineComputationFenceResult {
  const tokens = marked.lexer(body);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.type !== "heading") continue;
    const h = tok as Tokens.Heading;
    if (!ATX_HEADING_RE.test(h.raw)) continue;
    if (h.text.trim().toLowerCase() !== "computation") continue;
    const fences: Array<{ token: Tokens.Code; index: number }> = [];
    for (let j = i + 1; j < tokens.length; j += 1) {
      const cur = tokens[j]!;
      if (cur.type === "heading" && (cur as Tokens.Heading).depth <= h.depth) {
        break;
      }
      if (cur.type === "code") {
        const c = cur as Tokens.Code;
        if (c.codeBlockStyle !== "indented" && FENCED_CODE_RE.test(c.raw)) {
          fences.push({ token: c, index: j });
        }
      }
    }
    if (!fences.length) return { found: false, fenceCount: 0 };
    const first = fences[0]!;
    return {
      found: true,
      fenceCount: fences.length,
      code: extractRawFencedCode(body, tokens, first.index, first.token.text),
      ...(first.token.lang?.trim() ? { lang: first.token.lang.trim() } : {}),
    };
  }
  return { found: false, fenceCount: 0 };
}

function resolveValidatedComputationPath(
  rawComputation: string,
  normPagePath: string,
): string | null {
  const resolved = FM.resolveOkfPath(rawComputation, normPagePath, true);
  if (resolved === null) return null;
  try {
    return validateRawBundlePath(resolved);
  } catch {
    return null;
  }
}

export function parseAttestedComputation(
  pagePath: string,
  markdown: string,
  opts: ParseAttestedComputationOptions,
): ParsedAttestedComputation | null {
  const { block, body } = FM.splitFrontmatter(markdown);
  const fm = FM.parseFrontmatterBlock(block);
  if (
    !fm ||
    typeof fm.type !== "string" ||
    fm.type.trim().toLowerCase() !== "attested computation"
  ) {
    return null;
  }
  const normPath = normRel(pagePath);
  const title = FM.isNonEmpty(fm.title)
    ? fm.title.trim()
    : FM.deriveMinimalFrontmatter(body, normPath).title;
  const description = FM.isNonEmpty(fm.description)
    ? fm.description.trim()
    : undefined;
  const issues: string[] = [];
  const warnings: string[] = [];
  const runtime = FM.isNonEmpty(fm.runtime) ? fm.runtime.trim() : "";
  if (!runtime) {
    issues.push("Missing required field `runtime`.");
  }
  const parameters: ParsedComputationParameter[] = [];
  if (
    FM.has(fm, "parameters") &&
    fm.parameters !== undefined &&
    fm.parameters !== null
  ) {
    const rawItems = Array.isArray(fm.parameters)
      ? fm.parameters
      : FM.isRecord(fm.parameters)
        ? [fm.parameters]
        : null;
    if (!rawItems) {
      issues.push(
        "Field `parameters` must be a mapping or list of parameter mappings.",
      );
    } else {
      const seenNames = new Set<string>();
      rawItems.forEach((item, idx) => {
        if (!FM.isRecord(item)) {
          issues.push(`Parameter at index ${idx} must be a mapping.`);
          return;
        }
        const name = FM.isNonEmpty(item.name) ? item.name.trim() : "";
        if (!name) {
          issues.push(
            `Parameter at index ${idx} is missing a non-empty string \`name\`.`,
          );
          return;
        }
        if (seenNames.has(name)) {
          issues.push(`Duplicate parameter name "${name}".`);
          return;
        }
        seenNames.add(name);
        const paramType = FM.isNonEmpty(item.type) ? item.type.trim() : "";
        if (!paramType) {
          issues.push(
            `Parameter "${name}" is missing a non-empty string \`type\`.`,
          );
          return;
        }
        let required = false;
        if (FM.has(item, "required") && item.required !== undefined) {
          if (typeof item.required === "boolean") {
            required = item.required;
          } else {
            issues.push(
              `Parameter "${name}" field \`required\` must be a boolean.`,
            );
          }
        }
        const param: ParsedComputationParameter = {
          ...item,
          name,
          type: paramType,
          required,
        };
        if (FM.has(item, "description")) {
          if (FM.isNonEmpty(item.description)) {
            param.description = item.description.trim();
          } else {
            delete param.description;
          }
        }
        if (!FM.has(item, "default") || item.default === undefined) {
          delete param.default;
        }
        parameters.push(param);
      });
    }
  }
  let executorResource: string | undefined;
  const executorReceiptFields: string[] = [];
  if (FM.isRecord(fm.executor)) {
    if (FM.isNonEmpty(fm.executor.resource)) {
      executorResource = fm.executor.resource.trim();
    }
    const rawReceipt = fm.executor.receipt;
    if (Array.isArray(rawReceipt)) {
      for (const entry of rawReceipt) {
        if (FM.isNonEmpty(entry)) executorReceiptFields.push(entry.trim());
        else
          issues.push(
            "Field `executor.receipt` entries must be non-empty strings.",
          );
      }
    } else if (FM.isNonEmpty(rawReceipt)) {
      executorReceiptFields.push(rawReceipt.trim());
    }
  } else if (FM.isNonEmpty(fm.executor)) {
    executorResource = fm.executor.trim();
  }
  const attesterResource = FM.isRecord(fm.attester)
    ? FM.isNonEmpty(fm.attester.resource)
      ? fm.attester.resource.trim()
      : undefined
    : FM.isNonEmpty(fm.attester)
      ? fm.attester.trim()
      : undefined;
  const status = FM.isNonEmpty(fm.status) ? fm.status.trim() : undefined;
  const staleAfter = FM.isNonEmpty(fm.stale_after)
    ? fm.stale_after.trim()
    : undefined;
  const trustTier = FM.deriveTrustTier(fm);
  const freshness: AttestationFreshness = FM.isStaleOkf(
    fm,
    opts.now ?? new Date(),
  )
    ? "stale"
    : "fresh";
  let computationSource: ComputationSource = "missing";
  let computationPath: string | undefined;
  let computationContent: string | undefined;
  let computationBytes: Uint8Array | undefined;
  let computationLang: string | undefined;
  let computationDigest: string | undefined;
  if (
    FM.has(fm, "computation") &&
    fm.computation !== undefined &&
    fm.computation !== null
  ) {
    if (!FM.isNonEmpty(fm.computation)) {
      issues.push("Field `computation` must be a non-empty file path.");
    } else {
      const resolved = resolveValidatedComputationPath(
        fm.computation,
        normPath,
      );
      if (resolved === null) {
        issues.push(`Invalid computation file path "${fm.computation}".`);
      } else {
        computationPath = resolved;
        if (!opts.hasBundleFile(resolved)) {
          issues.push(
            `Declared computation file "${resolved}" was not found in bundle.`,
          );
        } else {
          const rawFile = opts.readBundleFile(resolved);
          if (rawFile === undefined) {
            issues.push(
              `Declared computation file "${resolved}" could not be read.`,
            );
          } else {
            const bytes =
              typeof rawFile === "string"
                ? new Uint8Array(Buffer.from(rawFile, "utf8"))
                : new Uint8Array(rawFile);
            computationSource = "file";
            computationBytes = bytes;
            computationDigest = sha256Bytes(bytes);
            if (typeof rawFile === "string") {
              computationContent = rawFile;
            } else if (isLosslessUtf8(bytes)) {
              computationContent = UTF8_DECODER.decode(bytes);
            }
          }
        }
      }
    }
  } else {
    const inline = extractInlineComputationFence(body);
    if (!inline.found || inline.code === undefined) {
      issues.push(
        "Missing computation file or fenced code block under ATX Computation heading.",
      );
    } else {
      if (inline.fenceCount > 1) {
        warnings.push(
          `Multiple fenced code blocks (${inline.fenceCount}) found under Computation heading; using the first block.`,
        );
      }
      computationSource = "inline";
      computationContent = inline.code;
      computationBytes = new Uint8Array(Buffer.from(inline.code, "utf8"));
      computationLang = inline.lang;
      computationDigest = sha256Bytes(computationBytes);
    }
  }
  const digestBundleResource = (resource?: string): string | null => {
    if (!resource) return null;
    const resolved = FM.resolveOkfPath(resource, normPath, true);
    if (!resolved || !opts.hasBundleFile(resolved)) return null;
    const rawFile = opts.readBundleFile(resolved);
    if (rawFile === undefined) return null;
    const bytes =
      typeof rawFile === "string"
        ? new Uint8Array(Buffer.from(rawFile, "utf8"))
        : new Uint8Array(rawFile);
    return sha256Bytes(bytes);
  };
  const executorDigest = digestBundleResource(executorResource);
  const attesterDigest = digestBundleResource(attesterResource);
  const contractDigest = FM.sha256(
    canonicalJson({
      pagePath: normPath,
      runtime,
      parameters,
      computationPath: computationPath ?? null,
      executorResource: executorResource ?? null,
      executorDigest,
      executorReceiptFields,
      attesterResource: attesterResource ?? null,
      attesterDigest,
      status: status ?? null,
      staleAfter: staleAfter ?? null,
    }),
  );
  return {
    pagePath: normPath,
    title,
    ...(description !== undefined ? { description } : {}),
    runtime,
    parameters,
    computationSource,
    ...(computationPath !== undefined ? { computationPath } : {}),
    ...(computationContent !== undefined ? { computationContent } : {}),
    ...(computationBytes !== undefined ? { computationBytes } : {}),
    ...(computationLang !== undefined ? { computationLang } : {}),
    ...(computationDigest !== undefined ? { computationDigest } : {}),
    contractDigest,
    ...(executorResource !== undefined ? { executorResource } : {}),
    executorReceiptFields,
    ...(attesterResource !== undefined ? { attesterResource } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(staleAfter !== undefined ? { staleAfter } : {}),
    trustTier,
    freshness,
    issues,
    warnings,
  };
}

function validateParamValue(
  name: string,
  declaredType: string,
  value: unknown,
): string | null {
  const t = declaredType.trim().toLowerCase();
  if (t === "integer" || t === "int") {
    return typeof value === "number" && Number.isInteger(value)
      ? null
      : `Parameter "${name}" must be an integer.`;
  }
  if (t === "number" || t === "float" || t === "double") {
    return typeof value === "number" && Number.isFinite(value)
      ? null
      : `Parameter "${name}" must be a finite number.`;
  }
  if (t === "string") {
    return typeof value === "string"
      ? null
      : `Parameter "${name}" must be a string.`;
  }
  if (t === "boolean" || t === "bool") {
    return typeof value === "boolean"
      ? null
      : `Parameter "${name}" must be a boolean.`;
  }
  if (t === "date") {
    return typeof value === "string" &&
      STRICT_ISO_DATE_RE.test(value) &&
      FM.parseOkfTimestampMs(value) !== null
      ? null
      : `Parameter "${name}" must be an ISO date string (YYYY-MM-DD).`;
  }
  if (t === "datetime" || t === "timestamp") {
    return typeof value === "string" &&
      STRICT_ISO_DATETIME_RE.test(value) &&
      FM.parseOkfTimestampMs(value) !== null
      ? null
      : `Parameter "${name}" must be a parseable ISO datetime string.`;
  }
  if (t === "array") {
    return Array.isArray(value)
      ? null
      : `Parameter "${name}" must be an array.`;
  }
  if (t === "object") {
    return isPlainObject(value)
      ? null
      : `Parameter "${name}" must be a plain object.`;
  }
  return `Unsupported parameter type "${declaredType}" for "${name}".`;
}

export function validateComputationParameters(
  parameters: ReadonlyArray<
    Pick<ParsedComputationParameter, "name" | "type" | "required" | "default">
  >,
  rawParams: Record<string, unknown>,
): ValidateComputationParametersResult {
  if (!isPlainObject(rawParams)) {
    return {
      ok: false,
      errors: ["Parameters payload must be a plain object."],
    };
  }
  const declared = new Map(parameters.map((p) => [p.name, p]));
  const errors: string[] = [];
  for (const key of Object.keys(rawParams)) {
    if (!declared.has(key)) {
      errors.push(`Undeclared parameter "${key}".`);
    }
  }
  const bound: Record<string, unknown> = {};
  for (const param of parameters) {
    const provided =
      FM.has(rawParams, param.name) && rawParams[param.name] !== undefined;
    if (!provided) {
      if (FM.has(param, "default") && param.default !== undefined) {
        const err = validateParamValue(param.name, param.type, param.default);
        if (err) errors.push(err);
        else bound[param.name] = param.default;
      } else if (param.required === true) {
        errors.push(`Missing required parameter "${param.name}".`);
      }
      continue;
    }
    const val = rawParams[param.name];
    const err = validateParamValue(param.name, param.type, val);
    if (err) errors.push(err);
    else bound[param.name] = val;
  }
  return errors.length ? { ok: false, errors } : { ok: true, bound };
}

const isAsciiDigitCode = (code: number): boolean =>
  code >= 0x30 && code <= 0x39;
const isAsciiIdentStartCode = (code: number): boolean =>
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x5f;
const isDollarTagStartCode = (code: number): boolean =>
  isAsciiIdentStartCode(code) || code >= 0x80;
const isDollarTagCharCode = (code: number): boolean =>
  isAsciiDigitCode(code) || isDollarTagStartCode(code);
const isSqlIdentCharCode = (code: number): boolean =>
  code === 0x24 || isDollarTagCharCode(code);

const isSqlFamilyRuntime = (r: string): boolean =>
  r === "sql" ||
  r === "bigquery" ||
  r === "postgres" ||
  r === "postgresql" ||
  r === "dbt" ||
  r === "duckdb" ||
  r === "snowflake" ||
  r === "sqlite" ||
  r === "mysql" ||
  r === "mariadb" ||
  r === "spark" ||
  r === "hive" ||
  r.includes("sql") ||
  r.startsWith("bigquery") ||
  r.startsWith("postgres") ||
  r.startsWith("dbt") ||
  r.startsWith("duckdb") ||
  r.startsWith("snowflake") ||
  r.startsWith("sqlite") ||
  r.startsWith("mysql") ||
  r.startsWith("mariadb") ||
  r.startsWith("hive");

const matchDollarQuoteTag = (src: string, start: number): string | null => {
  if (src[start] !== "$") return null;
  if (start > 0 && isDollarTagCharCode(src.charCodeAt(start - 1))) return null;
  let j = start + 1;
  if (j < src.length && src[j] === "$") return "$$";
  if (j >= src.length || !isDollarTagStartCode(src.charCodeAt(j))) return null;
  j += 1;
  while (j < src.length && isDollarTagCharCode(src.charCodeAt(j))) j += 1;
  return j < src.length && src[j] === "$" ? src.slice(start, j + 1) : null;
};

const scanQuotedLiteral = (
  src: string,
  openIndex: number,
  quote: "'" | '"' | "`",
  allowBackslashEscape: boolean,
): number | null => {
  for (let i = openIndex + 1; i < src.length; i += 1) {
    const ch = src[i]!;
    if (ch === "\\") {
      if (allowBackslashEscape) {
        if (i + 1 >= src.length) return null;
        i += 1;
        continue;
      }
      if (i + 1 < src.length && src[i + 1] === quote) {
        return null;
      }
      continue;
    }
    if (ch === quote) {
      if (i + 1 < src.length && src[i + 1] === quote) {
        i += 1;
        continue;
      }
      return i;
    }
  }
  return null;
};

export function canonicalizeArtifact(
  runtime: string,
  artifact: string,
): string {
  const r = runtime.trim().toLowerCase();
  if (!isSqlFamilyRuntime(r)) {
    return artifact;
  }
  const isBigQuery = r.includes("bigquery");
  const isMySql = r.includes("mysql") || r.includes("mariadb");
  const isSpark =
    r === "spark" ||
    r.startsWith("spark-") ||
    r.startsWith("spark_") ||
    r.includes("sparksql");
  const isHive = r.includes("hive");
  const isSnowflake = r.includes("snowflake");
  const allowHashComment = isBigQuery || isMySql;
  const allowSingleQuoteBackslash =
    isBigQuery || isMySql || isSpark || isHive || isSnowflake;
  const allowDoubleQuoteBackslash = isBigQuery || isMySql || isSpark || isHive;
  const allowBacktickBackslash = isBigQuery || isMySql;
  let out = "";
  let pendingSpace = false;
  let pendingNewline = false;
  const flushPending = () => {
    if (pendingNewline) {
      out += "\n";
    } else if (pendingSpace) {
      out += " ";
    }
    pendingSpace = false;
    pendingNewline = false;
  };
  for (let i = 0; i < artifact.length; i += 1) {
    const ch = artifact[i]!;
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && artifact[i + 1] === "\n") {
        i += 1;
      }
      if (out.length > 0) {
        pendingNewline = true;
        pendingSpace = false;
      }
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (out.length > 0 && !pendingNewline) {
        pendingSpace = true;
      }
      continue;
    }
    flushPending();
    if (
      !allowSingleQuoteBackslash &&
      (ch === "E" || ch === "e") &&
      artifact[i + 1] === "'" &&
      (i === 0 || !isSqlIdentCharCode(artifact.charCodeAt(i - 1)))
    ) {
      const closeIdx = scanQuotedLiteral(artifact, i + 1, "'", true);
      if (closeIdx === null) return artifact;
      out += artifact.slice(i, closeIdx + 1);
      i = closeIdx;
      continue;
    }
    if (
      isBigQuery &&
      (artifact.startsWith("'''", i) || artifact.startsWith('"""', i))
    ) {
      const delim = artifact.slice(i, i + 3);
      let closeIdx = -1;
      for (let j = i + 3; j < artifact.length; j += 1) {
        if (artifact[j] === "\\") {
          if (j + 1 >= artifact.length) return artifact;
          j += 1;
          continue;
        }
        if (artifact.startsWith(delim, j)) {
          closeIdx = j + 2;
          break;
        }
      }
      if (closeIdx === -1) return artifact;
      out += artifact.slice(i, closeIdx + 1);
      i = closeIdx;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const allowBackslash =
        ch === "'"
          ? allowSingleQuoteBackslash
          : ch === '"'
            ? allowDoubleQuoteBackslash
            : allowBacktickBackslash;
      const closeIdx = scanQuotedLiteral(artifact, i, ch, allowBackslash);
      if (closeIdx === null) return artifact;
      out += artifact.slice(i, closeIdx + 1);
      i = closeIdx;
      continue;
    }
    if (ch === "$") {
      if (i > 0 && isDollarTagCharCode(artifact.charCodeAt(i - 1))) {
        let end = i + 1;
        while (
          end < artifact.length &&
          isSqlIdentCharCode(artifact.charCodeAt(end))
        ) {
          end += 1;
        }
        out += artifact.slice(i, end);
        i = end - 1;
        continue;
      }
      const tag = matchDollarQuoteTag(artifact, i);
      if (tag !== null) {
        const closeIdx = artifact.indexOf(tag, i + tag.length);
        if (closeIdx === -1) return artifact;
        out += artifact.slice(i, closeIdx + tag.length);
        i = closeIdx + tag.length - 1;
        continue;
      }
      const next = i + 1;
      if (next >= artifact.length) return artifact;
      const nextCode = artifact.charCodeAt(next);
      let end = next + 1;
      if (isAsciiDigitCode(nextCode)) {
        while (
          end < artifact.length &&
          isAsciiDigitCode(artifact.charCodeAt(end))
        ) {
          end += 1;
        }
      } else if (isAsciiIdentStartCode(nextCode)) {
        while (
          end < artifact.length &&
          (isAsciiIdentStartCode(artifact.charCodeAt(end)) ||
            isAsciiDigitCode(artifact.charCodeAt(end)))
        ) {
          end += 1;
        }
      } else {
        return artifact;
      }
      if (
        end < artifact.length &&
        isSqlIdentCharCode(artifact.charCodeAt(end))
      ) {
        return artifact;
      }
      out += artifact.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === "/" && artifact[i + 1] === "*") {
      let closeIdx = -1;
      for (let j = i + 2; j < artifact.length; j += 1) {
        if (artifact[j] === "/" && artifact[j + 1] === "*") {
          return artifact;
        }
        if (artifact[j] === "*" && artifact[j + 1] === "/") {
          closeIdx = j + 1;
          break;
        }
      }
      if (closeIdx === -1) return artifact;
      out += artifact.slice(i, closeIdx + 1);
      i = closeIdx;
      continue;
    }
    if (
      (ch === "-" && artifact[i + 1] === "-") ||
      (allowHashComment && ch === "#")
    ) {
      let end = i;
      while (
        end < artifact.length &&
        artifact[end] !== "\n" &&
        artifact[end] !== "\r"
      ) {
        end += 1;
      }
      out += artifact.slice(i, end);
      if (end >= artifact.length) break;
      i = artifact[end] === "\r" && artifact[end + 1] === "\n" ? end + 1 : end;
      pendingNewline = true;
      pendingSpace = false;
      continue;
    }
    out += ch;
  }
  return out;
}
