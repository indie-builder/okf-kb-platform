import { parse, stringify } from "yaml";
import type { OkfStorageBackend } from "./storage.js";

const OKF_STRING_FIELDS = [
  "type",
  "title",
  "description",
  "resource",
  "timestamp",
];

const OKF_OPTIONAL_STRING_FIELDS = [
  "description",
  "resource",
  "timestamp",
] as const;

const OKF_CURRENT_STATUS_VALUES = ["draft", "stable"];

const ISO_DATETIME_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/u;

const ISO_FULL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

export const OPENWIKI_GENERATED_FIELD = "openwiki_generated";

export const OPENWIKI_TRANSLATION_PENDING_FIELD =
  "openwiki_translation_pending";

const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

const COMPACT_SEQUENCE_ITEM = /^-(?:\s|$)/u;

type BunYamlParse = (input: string) => unknown;

function getBunYamlParse(): BunYamlParse | undefined {
  const bun = (globalThis as { Bun?: { YAML?: { parse?: unknown } } }).Bun;
  return typeof bun?.YAML?.parse === "function"
    ? (bun.YAML.parse as BunYamlParse)
    : undefined;
}

function canUseFastBunYaml(
  block: string,
  allowNestedMappings: boolean,
): boolean {
  if (block.includes("*")) return false;
  const seen = new Set<string>();
  for (const line of block.split(/\r?\n/u)) {
    if (!line.trim() || /^\s*#/u.test(line)) continue;
    if (/^\s/u.test(line)) {
      if (!allowNestedMappings && /^\s+[^-\s][^:]*:/u.test(line)) return false;
      continue;
    }
    if (COMPACT_SEQUENCE_ITEM.test(line)) {
      if (!allowNestedMappings && /^-\s+[^:]+:/u.test(line)) return false;
      continue;
    }
    const keyMatch = /^([^:\s][^:]*?)\s*:(.*)$/u.exec(line);
    if (!keyMatch) return false;
    const rawKey = keyMatch[1];
    const rest = keyMatch[2];
    if (
      rawKey.startsWith('"') ||
      rawKey.startsWith("'") ||
      rawKey.startsWith("?")
    ) {
      return false;
    }
    if (!allowNestedMappings && rest.includes("{")) return false;
    if (seen.has(rawKey)) return false;
    seen.add(rawKey);
  }
  return true;
}

function parseYamlFrontmatter(
  block: string,
  options: { strictNestedUniqueKeys: boolean },
): unknown {
  const bunParse = getBunYamlParse();
  if (bunParse && canUseFastBunYaml(block, !options.strictNestedUniqueKeys)) {
    return bunParse(block);
  }
  return parse(`\n${block}`, {
    maxAliasCount: 100,
    schema: "core",
    uniqueKeys: true,
  }) as unknown;
}

interface DerivedFrontmatter {
  title: string;
  type: string;
}

export interface FrontmatterIssue {
  code: string;
  line?: number;
  message: string;
}

export type FrontmatterValidation =
  { valid: true } | { valid: false; issues: FrontmatterIssue[] };

export interface FrontmatterRepair {
  changed: boolean;
  content: string;
}

export interface PersistedFrontmatterRepair {
  changed: boolean;
  validation: FrontmatterValidation;
}

export function validateOkfFrontmatter(content: string): FrontmatterValidation {
  const lines = content.split(/\r?\n/u);
  if (lines[0] !== "---") {
    return invalid(
      "missing_opening_delimiter",
      "File must begin with `---`.",
      1,
    );
  }

  const closingLine = lines.indexOf("---", 1);
  if (closingLine === -1) {
    return invalid(
      "missing_closing_delimiter",
      "Opening front matter has no closing `---` delimiter.",
    );
  }

  let fields: unknown;
  try {
    fields = parseYamlFrontmatter(lines.slice(1, closingLine).join("\n"), {
      strictNestedUniqueKeys: true,
    });
  } catch (error) {
    return invalid("invalid_yaml", errorMessage(error));
  }
  if (!isRecord(fields)) {
    return invalid("invalid_yaml_root", "Front matter must be a YAML mapping.");
  }

  const issues: FrontmatterIssue[] = [];

  if (!Object.hasOwn(fields, "type")) {
    issues.push(issue("missing_type", "Required field `type` is missing."));
  }
  for (const field of OKF_STRING_FIELDS) {
    if (
      Object.hasOwn(fields, field) &&
      (typeof fields[field] !== "string" || !fields[field].trim())
    ) {
      issues.push(
        issue(
          `invalid_${field}`,
          `Field \`${field}\` must be a non-empty string.`,
        ),
      );
    }
  }
  if (
    Object.hasOwn(fields, "tags") &&
    (!Array.isArray(fields.tags) ||
      fields.tags.some((tag) => typeof tag !== "string" || !tag.trim()))
  ) {
    issues.push(
      issue(
        "invalid_tags",
        "Field `tags` must be a YAML list of non-empty strings.",
      ),
    );
  }
  validateTrustFamilies(fields, issues);

  return issues.length === 0 ? { valid: true } : { issues, valid: false };
}

function validateTrustFamilies(
  fields: Record<string, unknown>,
  issues: FrontmatterIssue[],
): void {
  if (Object.hasOwn(fields, "generated") && !isActorEvent(fields.generated)) {
    issues.push(
      issue(
        "invalid_generated",
        "Field `generated` must be a mapping with a non-empty string `by` (actor) and an optional `at` timestamp: an ISO 8601 datetime with an explicit UTC offset or a `YYYY-MM-DD` date.",
      ),
    );
  }
  if (Object.hasOwn(fields, "verified")) {
    const events = Array.isArray(fields.verified)
      ? fields.verified
      : [fields.verified];
    if (!events.every(isActorEvent)) {
      issues.push(
        issue(
          "invalid_verified",
          "Field `verified` must be a `{by, at}` mapping or a YAML list of them, each with a non-empty string `by` (actor) and any `at` value as a timestamp: an ISO 8601 datetime with an explicit UTC offset or a `YYYY-MM-DD` date.",
        ),
      );
    }
  }
  if (
    Object.hasOwn(fields, "sources") &&
    (!Array.isArray(fields.sources) ||
      fields.sources.some(
        (entry) => !isRecord(entry) || !isNonEmptyString(entry.resource),
      ))
  ) {
    issues.push(
      issue(
        "invalid_sources",
        "Field `sources` must be a YAML list of mappings, each with a non-empty string `resource`.",
      ),
    );
  }
  if (Object.hasOwn(fields, "status") && isAbsentEquivalent(fields.status)) {
    issues.push(
      issue(
        "invalid_status",
        "Field `status` must not be null, blank, or an empty list; omit it to mean `stable`.",
      ),
    );
  }
  if (
    Object.hasOwn(fields, "stale_after") &&
    !isOkfTimestamp(fields.stale_after)
  ) {
    issues.push(
      issue(
        "invalid_stale_after",
        "Field `stale_after` must be an ISO 8601 datetime with an explicit UTC offset or a `YYYY-MM-DD` date.",
      ),
    );
  }
}

export function isCurrentOkfStatus(value: unknown): boolean {
  return (
    value === undefined ||
    isAbsentEquivalent(value) ||
    (typeof value === "string" && OKF_CURRENT_STATUS_VALUES.includes(value))
  );
}

function isAbsentEquivalent(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

function isActorEvent(value: unknown): boolean {
  return (
    isRecord(value) &&
    isNonEmptyString(value.by) &&
    (!Object.hasOwn(value, "at") || isOkfTimestamp(value.at))
  );
}

function isOkfTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (isIsoDateTimeWithOffset(value) || isIsoFullDate(value))
  );
}

function isIsoFullDate(value: string): boolean {
  const match = ISO_FULL_DATE.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
  );
}

function isIsoDateTimeWithOffset(value: string): boolean {
  const match = ISO_DATETIME_WITH_OFFSET.exec(value);
  if (!match) return false;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText] =
    match;
  const offsetHourText = match[7];
  const offsetMinuteText = match[8];
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute =
    offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);

  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 60 &&
    offsetHour <= 23 &&
    offsetMinute <= 59
  );
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export async function validatePersistedFile(
  backend: OkfStorageBackend,
  filePath: string,
): Promise<FrontmatterValidation> {
  let content: string;
  try {
    content = await backend.read(filePath);
  } catch (error) {
    return invalid(
      "file_read_failed",
      `Could not read the final Markdown text: ${errorMessage(error)}.`,
    );
  }
  return validateOkfFrontmatter(content);
}

export async function repairPersistedFile(
  backend: OkfStorageBackend,
  filePath: string,
  conceptType = "Reference",
): Promise<PersistedFrontmatterRepair> {
  let content: string;
  try {
    content = await backend.read(filePath);
  } catch (error) {
    return {
      changed: false,
      validation: invalid(
        "file_read_failed",
        `Could not read the final Markdown text: ${errorMessage(error)}.`,
      ),
    };
  }

  const repaired = repairOkfFrontmatter(content, filePath, conceptType);
  if (!repaired.changed) {
    return { changed: false, validation: validateOkfFrontmatter(content) };
  }

  try {
    await backend.write(filePath, repaired.content);
  } catch (error) {
    return {
      changed: false,
      validation: invalid(
        "file_write_failed",
        `Could not persist repaired Markdown text: ${errorMessage(error)}.`,
      ),
    };
  }

  return {
    changed: true,
    validation: await validatePersistedFile(backend, filePath),
  };
}

function invalid(
  code: string,
  message: string,
  line?: number,
): FrontmatterValidation {
  return { issues: [issue(code, message, line)], valid: false };
}

function issue(code: string, message: string, line?: number): FrontmatterIssue {
  return { code, ...(line ? { line } : {}), message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function splitFrontmatter(content: string): {
  block?: string;
  body: string;
} {
  const match = FRONTMATTER_BLOCK.exec(content);
  if (!match) return { body: content };
  return { block: match[1], body: content.slice(match[0].length) };
}

export function parseFrontmatterFields(
  content: string,
): Record<string, unknown> | undefined {
  const { block } = splitFrontmatter(content);
  if (block === undefined) return undefined;

  let fields: unknown;
  try {
    fields = parseYamlFrontmatter(block, { strictNestedUniqueKeys: false });
  } catch {
    return undefined;
  }
  return isRecord(fields) ? fields : undefined;
}

export function readFrontmatterField(
  content: string,
  key: string,
): string | undefined {
  const value = parseFrontmatterFields(content)?.[key];
  return typeof value === "string" ? value : undefined;
}

export function setFrontmatterField(
  content: string,
  key: string,
  value: string,
): string {
  const line = `${key}: ${JSON.stringify(value)}`;
  return replaceFrontmatterFieldBlock(content, key, [line]);
}

export function setGeneratedEvent(
  content: string,
  by: string,
  at?: string,
): string {
  const members =
    at === undefined
      ? `by: ${JSON.stringify(by)}`
      : `by: ${JSON.stringify(by)}, at: ${JSON.stringify(at)}`;
  const line = `generated: { ${members} }`;
  return replaceFrontmatterFieldBlock(content, "generated", [line]);
}

export function setOkfSources(
  content: string,
  sources: readonly Record<string, unknown>[],
): string {
  if (sources.length === 0) {
    return replaceFrontmatterFieldBlock(content, "sources", []);
  }

  const valueLines = stringify([...sources], { lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line) => `  ${line}`);
  return replaceFrontmatterFieldBlock(content, "sources", [
    "sources:",
    ...valueLines,
  ]);
}

export function setOkfVerified(
  content: string,
  events: readonly Record<string, unknown>[],
): string {
  if (events.length === 0) {
    return replaceFrontmatterFieldBlock(content, "verified", []);
  }

  const valueLines = stringify([...events], { lineWidth: 0 })
    .trimEnd()
    .split("\n")
    .map((line) => `  ${line}`);
  return replaceFrontmatterFieldBlock(content, "verified", [
    "verified:",
    ...valueLines,
  ]);
}

export function removeFrontmatterField(content: string, key: string): string {
  return replaceFrontmatterFieldBlock(content, key, []);
}

function replaceFrontmatterFieldBlock(
  content: string,
  key: string,
  replacement: readonly string[],
): string {
  const { block, body } = splitFrontmatter(content);
  if (block === undefined) {
    if (replacement.length === 0) return content;
    return `---\n${replacement.join("\n")}\n---\n\n${content}`;
  }

  const lines = block.split("\n");
  const start = lines.findIndex((line) => isFieldLine(line, key));
  if (start === -1) {
    if (replacement.length === 0) return content;
    return `---\n${[...lines, ...replacement].join("\n")}\n---\n${body}`;
  }

  const end = findFrontmatterFieldEnd(lines, start);
  const next = [...lines.slice(0, start), ...replacement, ...lines.slice(end)];
  if (next.length === 0) return body.replace(/^\r?\n/u, "");
  return `---\n${next.join("\n")}\n---\n${body}`;
}

function setFrontmatterValue(
  content: string,
  key: string,
  value: unknown,
): string {
  const replacement = stringify({ [key]: value }, { lineWidth: 0 })
    .trimEnd()
    .split("\n");
  return replaceFrontmatterFieldBlock(content, key, replacement);
}

function findFrontmatterFieldEnd(
  lines: readonly string[],
  start: number,
): number {
  let end = start + 1;
  while (
    end < lines.length &&
    (lines[end] === "" ||
      /^\s/u.test(lines[end]) ||
      COMPACT_SEQUENCE_ITEM.test(lines[end]))
  ) {
    end += 1;
  }
  return end;
}

function isFieldLine(line: string, key: string): boolean {
  return new RegExp(`^${escapeRegExp(key)}\\s*:`, "u").test(line);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function firstHeading(body: string): string | undefined {
  const match = /^#\s+(.+?)\s*$/mu.exec(body);
  return match ? match[1].trim() : undefined;
}

function titleFromFilename(filePath: string): string {
  const base = filePath.replace(/^.*\//u, "").replace(/\.md$/iu, "");
  const spaced = base.replace(/[-_]+/gu, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : base;
}

export function deriveMinimalFrontmatter(
  body: string,
  filePath: string,
  conceptType = "Reference",
): DerivedFrontmatter {
  return {
    type: conceptType,
    title: firstHeading(body) ?? titleFromFilename(filePath),
  };
}

export function renderFrontmatter(
  fields: DerivedFrontmatter,
  options: { generated: boolean },
): string {
  const lines = [
    `type: ${JSON.stringify(fields.type)}`,
    `title: ${JSON.stringify(fields.title)}`,
  ];
  if (options.generated) lines.push(`${OPENWIKI_GENERATED_FIELD}: true`);
  return `---\n${lines.join("\n")}\n---\n\n`;
}

export function normalizeConceptContent(
  content: string,
  filePath: string,
  conceptType = "Reference",
): FrontmatterRepair {
  return repairOkfFrontmatter(content, filePath, conceptType);
}

export function repairOkfFrontmatter(
  content: string,
  filePath: string,
  conceptType = "Reference",
): FrontmatterRepair {
  if (validateOkfFrontmatter(content).valid) {
    return { changed: false, content };
  }

  const fields = parseFrontmatterFields(content);
  const { body } = splitFrontmatter(content);
  const fallbackType = isNonEmptyString(conceptType)
    ? conceptType
    : "Reference";
  const derived = deriveMinimalFrontmatter(body, filePath, fallbackType);
  if (!fields) return rebuildMinimalConcept(content, body, derived);

  let repaired = content;
  const typeWasDerived = !isNonEmptyString(fields.type);
  if (typeWasDerived) {
    repaired = setFrontmatterField(repaired, "type", derived.type);
    repaired = setFrontmatterValue(repaired, OPENWIKI_GENERATED_FIELD, true);
  }
  if (
    (typeWasDerived && !Object.hasOwn(fields, "title")) ||
    (Object.hasOwn(fields, "title") && !isNonEmptyString(fields.title))
  ) {
    repaired = setFrontmatterField(repaired, "title", derived.title);
  }
  for (const field of OKF_OPTIONAL_STRING_FIELDS) {
    if (Object.hasOwn(fields, field) && !isNonEmptyString(fields[field])) {
      repaired = removeFrontmatterField(repaired, field);
    }
  }

  if (Object.hasOwn(fields, "tags")) {
    const tags = Array.isArray(fields.tags)
      ? fields.tags.filter(isNonEmptyString)
      : isNonEmptyString(fields.tags)
        ? [fields.tags]
        : [];
    repaired =
      tags.length > 0
        ? setFrontmatterValue(repaired, "tags", tags)
        : removeFrontmatterField(repaired, "tags");
  }
  if (Object.hasOwn(fields, "generated") && !isActorEvent(fields.generated)) {
    repaired = removeFrontmatterField(repaired, "generated");
  }
  if (Object.hasOwn(fields, "verified")) {
    const candidates = Array.isArray(fields.verified)
      ? fields.verified
      : [fields.verified];
    const events = candidates.filter(
      (event): event is Record<string, unknown> =>
        isRecord(event) && isActorEvent(event),
    );
    repaired = setOkfVerified(repaired, events);
  }
  if (Object.hasOwn(fields, "sources")) {
    const candidates = Array.isArray(fields.sources)
      ? fields.sources
      : isRecord(fields.sources)
        ? [fields.sources]
        : [];
    const sources = candidates.filter(
      (source): source is Record<string, unknown> =>
        isRecord(source) && isNonEmptyString(source.resource),
    );
    repaired = setOkfSources(repaired, sources);
  }
  if (Object.hasOwn(fields, "status") && isAbsentEquivalent(fields.status)) {
    repaired = removeFrontmatterField(repaired, "status");
  }
  if (
    Object.hasOwn(fields, "stale_after") &&
    !isOkfTimestamp(fields.stale_after)
  ) {
    repaired = removeFrontmatterField(repaired, "stale_after");
  }

  if (validateOkfFrontmatter(repaired).valid) {
    return { changed: repaired !== content, content: repaired };
  }
  return rebuildMinimalConcept(content, body, derived);
}

function rebuildMinimalConcept(
  original: string,
  body: string,
  derived: DerivedFrontmatter,
): FrontmatterRepair {
  const rebuilt = `${renderFrontmatter(derived, { generated: true })}${body}`;
  return { changed: rebuilt !== original, content: rebuilt };
}
