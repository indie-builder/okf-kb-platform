import path from "node:path";
import * as okf from "@okf-kb/okf-core";
import * as S from "@okf-kb/shared";
import { ZodError } from "zod";
import { redactUrlSecrets } from "../../connectors/external/index.js";
import { AppError, errorMessage } from "../errors.js";
import type { KbService } from "../kb-service.js";
import { saveBusinessPage } from "./scenario-ops.js";
import * as u from "./text-utils.js";
import {
  type AuthActor,
  PageVersionConflictError,
  ProposalRequiredError,
} from "./types.js";

const AUTO_OWNER = "auto-sync";
const MAX_DOMAINS = 6;
const MAX_STEPS = 8;
const MAX_CLAIM_BINDINGS = 12;
const MAX_REPO_BASELINES = 8;
const MAX_ALIASES = 6;
const MAX_FILENAME_BYTES = 180;
const MD_EXT_BYTES = Buffer.byteLength(".md", "utf8");

const EXT_GIT_URI_RE = /^([a-z][a-z0-9+.-]*:\/\/[^@]+)@([^/]+)\/(.+)$/iu;
const EXT_GIT_SPLIT_RE = /^([a-z][a-z0-9+.-]*:\/\/[^@]+)@(.+)$/iu;
const EXTERNAL_GIT_URI_SCHEME_RE =
  /^(?:github|gitlab|git|git\+https?|git\+ssh|https?|ssh):\/\//iu;
const EXPLICIT_GIT_SCHEME_RE =
  /^(?:github|gitlab|git|git\+https?|git\+ssh|ssh):\/\//iu;
const EXPLICIT_URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//iu;
const DOC_URI_RE = /^doc:\/\/([^/#]+)/iu;
const SCHEME_OR_ABS_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/iu;
const DOMAIN_REV_LINE_RE =
  /^\s*-\s*(?:编译基线：|Compiled revision:\s*)`[^`]*`\s*$/gmu;
const UNGROUNDED_GAP_ZH =
  "该场景尚未匹配到直接来源依据，请人工核对并补充引用来源。";
const UNGROUNDED_GAP_EN =
  "No direct source evidence matched for this scenario; please review manually and add source citations.";
const UNRESOLVED_EXPLICIT_PREFIX_ZH = "未解析到明确的引用来源：";
const UNRESOLVED_EXPLICIT_PREFIX_EN = "Unresolved explicit source reference: ";
const AMBIGUOUS_REF_PREFIX_ZH = "存在多个同名候选来源，无法唯一匹配：";
const AMBIGUOUS_REF_PREFIX_EN =
  "Ambiguous source reference matching multiple sources: ";

const EXCLUDED_BASENAMES = new Set([
  "index.md",
  "log.md",
  "purpose.md",
  "gemini.md",
  "instructions.md",
]);

const GENERIC_WIKI_BUCKETS = new Set([
  "concepts",
  "guides",
  "entities",
  "code",
  "docs",
  "patterns",
  "reference",
  "references",
]);

const GENERIC_BUCKET_ZH: Record<string, string> = {
  concepts: "核心概念",
  guides: "操作指南",
  entities: "业务实体",
  code: "代码实现",
  docs: "文档资料",
  patterns: "设计模式",
  reference: "技术参考",
  references: "技术参考",
};

interface DomainGroup {
  key: string;
  label: string;
  alias?: string;
  pages: S.OkfPageSummary[];
}

interface EvidenceEntry {
  displayUri: string;
  bindingUri: string;
  label: string;
  sourceId?: string;
  version?: string;
  revision?: string;
  resolvable: boolean;
}

export interface AutoScenarioGenerationResult {
  revisionSha: string;
  generatedDomainCount: number;
  generatedScenarioCount: number;
  proposalCount: number;
  failedWriteCount: number;
  writeFailures: Array<{ target: string; error: string }>;
  skippedReason?: string;
}

export function resolveAutoScenarioOutcome(
  res: AutoScenarioGenerationResult,
  startedAt: string,
  finishedAt: string,
): {
  status: "completed" | "partial" | "failed";
  stage: S.ProvisionStage;
  errorMessage: string | null;
} {
  if (res.skippedReason === "no_compiled_pages") {
    return {
      status: "completed",
      stage: {
        status: "skipped",
        startedAt: null,
        finishedAt,
        detail: "no_compiled_pages",
        error: null,
      },
      errorMessage: null,
    };
  }
  if (res.failedWriteCount > 0) {
    const totalWritten =
      res.generatedDomainCount + res.generatedScenarioCount + res.proposalCount;
    const summaryText =
      res.writeFailures
        .slice(0, 3)
        .map((f) => `${f.target}: ${f.error}`)
        .join("; ") +
      (res.failedWriteCount > 3 ? ` (+${res.failedWriteCount - 3} more)` : "");
    const error = redactUrlSecrets(
      summaryText || `${res.failedWriteCount} scenario write failure(s)`,
    );
    const detail = `${res.generatedDomainCount} domain(s), ${res.generatedScenarioCount} scenario(s), ${res.proposalCount} proposal(s), ${res.failedWriteCount} write failure(s)`;
    if (totalWritten === 0) {
      return {
        status: "failed",
        stage: {
          status: "failed",
          startedAt,
          finishedAt,
          detail,
          error,
        },
        errorMessage: error,
      };
    }
    return {
      status: "partial",
      stage: {
        status: "completed",
        startedAt,
        finishedAt,
        detail,
        error,
      },
      errorMessage: error,
    };
  }
  const detail =
    res.skippedReason ??
    `${res.generatedDomainCount} domain(s), ${res.generatedScenarioCount} scenario(s), ${res.proposalCount} proposal(s)`;
  return {
    status: "completed",
    stage: {
      status: "completed",
      startedAt,
      finishedAt,
      detail,
      error: null,
    },
    errorMessage: null,
  };
}

const normKey = (value: string) =>
  value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const collapseWs = (value: string) => value.replace(/\s+/gu, " ").trim();

const normRepo = (value: string) => value.trim().replace(/\/+$/u, "");

const isAutoOwned = (owner: string | undefined) =>
  owner?.trim().toLowerCase() === AUTO_OWNER;

const isAutoEvidenceGapQuestion = (q: string) =>
  q === UNGROUNDED_GAP_ZH ||
  q === UNGROUNDED_GAP_EN ||
  q.startsWith(UNRESOLVED_EXPLICIT_PREFIX_ZH) ||
  q.startsWith(UNRESOLVED_EXPLICIT_PREFIX_EN) ||
  q.startsWith(AMBIGUOUS_REF_PREFIX_ZH) ||
  q.startsWith(AMBIGUOUS_REF_PREFIX_EN);

const normalizeDomainBodyForDiff = (body: string) =>
  body
    .replace(/\r\n/gu, "\n")
    .replace(DOMAIN_REV_LINE_RE, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();

const normalizeRelSourcePath = (value: string) =>
  value
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+/u, "")
    .replace(/^raw\//iu, "")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/\/+$/u, "");

const normalizeGitRelPath = (value: string) =>
  value
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\/+/u, "")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/\/+$/u, "");

const exactSaveSlug = (title: string) =>
  okf.slugifyHeadingText(title).replace(/\s+/gu, "-");

const isReservedSlug = (slug: string) =>
  !slug ||
  slug.startsWith(".") ||
  EXCLUDED_BASENAMES.has(`${slug.toLowerCase()}.md`);

const isQuickstartPath = (pagePath: string) => {
  const lower = pagePath.toLowerCase();
  return lower === "wiki/quickstart.md" || lower === "quickstart.md";
};

const isExcludedSystemPath = (pagePath: string) => {
  const lower = pagePath.toLowerCase();
  if (
    lower.startsWith("raw/") ||
    lower.startsWith("wiki/domains/") ||
    lower.startsWith("wiki/synthesis/")
  )
    return true;
  return EXCLUDED_BASENAMES.has(path.posix.basename(lower));
};

const arraysEqual = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, idx) => item === b[idx]);

const sortedUnique = (values: readonly string[]) =>
  [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));

function isRecoverableSaveError(err: unknown) {
  if (
    err instanceof PageVersionConflictError ||
    err instanceof ProposalRequiredError ||
    err instanceof ZodError
  )
    return true;
  if (err instanceof AppError)
    return err.status === 400 || err.status === 409 || err.status === 422;
  return false;
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(input, "utf8") <= maxBytes) return input;
  let bytes = 0;
  let out = "";
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function boundTitleForFilename(
  title: string,
  maxFilenameBytes = MAX_FILENAME_BYTES,
): string {
  const maxSlugBytes = Math.max(0, maxFilenameBytes - MD_EXT_BYTES);
  let bounded = collapseWs(truncateUtf8Bytes(collapseWs(title), maxSlugBytes));
  if (bounded.length > 200) {
    bounded = collapseWs([...bounded].slice(0, 200).join(""));
  }
  while (
    bounded &&
    Buffer.byteLength(`${exactSaveSlug(bounded)}.md`, "utf8") > maxFilenameBytes
  ) {
    const chars = [...bounded];
    chars.pop();
    bounded = collapseWs(chars.join(""));
  }
  return bounded;
}

function fitTitleWithSuffix(
  base: string,
  suffix: string,
  separator = " ",
  maxFilenameBytes = MAX_FILENAME_BYTES,
): string {
  const cleanBaseRaw = collapseWs(base);
  const cleanSuffix = collapseWs(suffix);
  if (!cleanSuffix)
    return boundTitleForFilename(cleanBaseRaw, maxFilenameBytes);
  if (!cleanBaseRaw)
    return boundTitleForFilename(cleanSuffix, maxFilenameBytes);
  const direct = collapseWs(`${cleanBaseRaw}${separator}${cleanSuffix}`);
  if (
    direct.length <= 200 &&
    Buffer.byteLength(`${exactSaveSlug(direct)}.md`, "utf8") <= maxFilenameBytes
  )
    return direct;
  const maxSlugBytes = Math.max(0, maxFilenameBytes - MD_EXT_BYTES);
  const tailBytes = Math.max(
    Buffer.byteLength(`${separator}${cleanSuffix}`, "utf8"),
    Buffer.byteLength(exactSaveSlug(`${separator}${cleanSuffix}`), "utf8"),
  );
  const baseBudget = Math.max(0, maxSlugBytes - tailBytes);
  const cleanBase = collapseWs(truncateUtf8Bytes(cleanBaseRaw, baseBudget));
  if (!cleanBase) return boundTitleForFilename(cleanSuffix, maxFilenameBytes);
  let candidate = collapseWs(`${cleanBase}${separator}${cleanSuffix}`);
  const baseChars = [...cleanBase];
  while (
    baseChars.length > 0 &&
    (candidate.length > 200 ||
      Buffer.byteLength(`${exactSaveSlug(candidate)}.md`, "utf8") >
        maxFilenameBytes)
  ) {
    baseChars.pop();
    const trimmedBase = collapseWs(baseChars.join(""));
    candidate = trimmedBase
      ? collapseWs(`${trimmedBase}${separator}${cleanSuffix}`)
      : boundTitleForFilename(cleanSuffix, maxFilenameBytes);
  }
  return candidate;
}

function sanitizeBaseTitle(
  raw: string,
  fallback: string,
  suffix: string,
): string {
  const boundedSuffix = boundTitleForFilename(suffix);
  const candidate =
    boundTitleForFilename(raw) ||
    boundTitleForFilename(fallback) ||
    boundedSuffix;
  const slug = exactSaveSlug(candidate);
  if (!isReservedSlug(slug)) return candidate;
  const withSuffix = fitTitleWithSuffix(candidate, boundedSuffix);
  if (!isReservedSlug(exactSaveSlug(withSuffix))) return withSuffix;
  return boundedSuffix;
}

function resolveUniqueTitle(
  baseTitle: string,
  dir: string,
  occupiedPaths: ReadonlySet<string>,
  suffix: string,
): string {
  const cleanBase = sanitizeBaseTitle(baseTitle, suffix, suffix);
  const candidatePath = (title: string) => `${dir}/${exactSaveSlug(title)}.md`;
  if (!occupiedPaths.has(candidatePath(cleanBase))) return cleanBase;
  const suffixed = fitTitleWithSuffix(cleanBase, suffix);
  if (
    !isReservedSlug(exactSaveSlug(suffixed)) &&
    !occupiedPaths.has(candidatePath(suffixed))
  )
    return suffixed;
  for (let i = 2; i < 100; i += 1) {
    const numbered = fitTitleWithSuffix(cleanBase, String(i));
    if (
      !isReservedSlug(exactSaveSlug(numbered)) &&
      !occupiedPaths.has(candidatePath(numbered))
    )
      return numbered;
  }
  return fitTitleWithSuffix(cleanBase, okf.sha256(cleanBase).slice(0, 8));
}

function humanizeSegment(segment: string, isZh: boolean) {
  const trimmed = collapseWs(segment);
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (isZh && GENERIC_BUCKET_ZH[lower]) return GENERIC_BUCKET_ZH[lower];
  if (
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
      trimmed,
    )
  )
    return trimmed;
  return trimmed
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function extractTopSubdir(pagePath: string): string | undefined {
  const parts = pagePath.replace(/^\/+/u, "").split("/").filter(Boolean);
  if (parts.length >= 3 && parts[0]!.toLowerCase() === "wiki") return parts[1];
  if (parts.length >= 2 && parts[0]!.toLowerCase() !== "wiki") return parts[0];
  return undefined;
}

function groupCandidatePages(
  candidates: readonly S.OkfPageSummary[],
  kb: S.KnowledgeBase,
  isZh: boolean,
): DomainGroup[] {
  const subdirPairs = candidates.map((page) => ({
    page,
    subdir: extractTopSubdir(page.path),
  }));
  const meaningfulMap = new Map<string, string>();
  const allSubdirMap = new Map<string, string>();
  for (const { subdir } of subdirPairs) {
    if (!subdir) continue;
    const lower = subdir.toLowerCase();
    if (!allSubdirMap.has(lower)) allSubdirMap.set(lower, subdir);
    if (!GENERIC_WIKI_BUCKETS.has(lower) && !meaningfulMap.has(lower))
      meaningfulMap.set(lower, subdir);
  }

  const kbLabel =
    collapseWs(kb.name) || collapseWs(kb.slug) || "Knowledge Base";
  const groups = new Map<string, DomainGroup>();
  const addToGroup = (
    key: string,
    label: string,
    page: S.OkfPageSummary,
    alias?: string,
  ) => {
    const existing = groups.get(key);
    if (existing) {
      existing.pages.push(page);
      return;
    }
    groups.set(key, { key, label, alias, pages: [page] });
  };

  if (meaningfulMap.size >= 1) {
    for (const { page, subdir } of subdirPairs) {
      const lower = subdir?.toLowerCase();
      if (lower && meaningfulMap.has(lower)) {
        const rawSeg = meaningfulMap.get(lower)!;
        addToGroup(
          lower,
          humanizeSegment(rawSeg, isZh) || rawSeg,
          page,
          rawSeg,
        );
      } else {
        addToGroup("__kb__", kbLabel, page, kb.slug);
      }
    }
  } else if (allSubdirMap.size >= 2) {
    for (const { page, subdir } of subdirPairs) {
      const lower = subdir?.toLowerCase();
      if (lower && allSubdirMap.has(lower)) {
        const rawSeg = allSubdirMap.get(lower)!;
        const human = humanizeSegment(rawSeg, isZh) || rawSeg;
        addToGroup(
          lower,
          fitTitleWithSuffix(kbLabel, human, " · "),
          page,
          rawSeg,
        );
      } else {
        addToGroup("__kb__", kbLabel, page, kb.slug);
      }
    }
  } else {
    for (const page of candidates) {
      addToGroup("__kb__", kbLabel, page, kb.slug);
    }
  }

  const rankPage = (p: S.OkfPageSummary) =>
    (p.sources.length > 0 ? 0 : 1) + (isQuickstartPath(p.path) ? 2 : 0);

  return [...groups.values()]
    .map((group) => ({
      ...group,
      pages: [...group.pages].sort(
        (a, b) => rankPage(a) - rankPage(b) || a.path.localeCompare(b.path),
      ),
    }))
    .sort(
      (a, b) => b.pages.length - a.pages.length || a.key.localeCompare(b.key),
    )
    .slice(0, MAX_DOMAINS);
}

function inferStepKind(page: S.OkfPageSummary): S.ScenarioStepInput["kind"] {
  const hay = `${page.type} ${page.path}`.toLowerCase();
  if (/config|env|flag|setting/u.test(hay)) return "config";
  if (/api|endpoint|route|rpc|http/u.test(hay)) return "api";
  if (/event|queue|mq|webhook|topic/u.test(hay)) return "event";
  if (/schema|model|table|data|db|storage/u.test(hay)) return "data";
  if (/error|exception|fallback|retry|troubleshoot/u.test(hay))
    return "exception";
  if (/code|reference|impl|service|module/u.test(hay)) return "implementation";
  return "rule";
}

function buildStepAction(page: S.OkfPageSummary, isZh: boolean) {
  const title = collapseWs(page.title) || path.posix.basename(page.path, ".md");
  const desc = page.description ? collapseWs(page.description) : "";
  const raw = isZh
    ? desc
      ? `核验「${title}」：${desc}`
      : `核验「${title}」的关键规则与实现`
    : desc
      ? `Verify "${title}": ${desc}`
      : `Verify key rules and implementation in "${title}"`;
  return raw.slice(0, 500);
}

interface BaselineCandidate {
  key: string;
  repository: string;
  branch?: string;
  commitSha: string;
  hasExplicitCommit: boolean;
  src: S.DataSource;
}

const compareIsoTimestamp = (a?: string, b?: string) => {
  const pa = a ? Date.parse(a) : Number.NaN;
  const pb = b ? Date.parse(b) : Number.NaN;
  if (!Number.isNaN(pa) && !Number.isNaN(pb)) return pa - pb;
  if (!Number.isNaN(pa)) return 1;
  if (!Number.isNaN(pb)) return -1;
  return (a ?? "").localeCompare(b ?? "");
};

function splitExternalGitUri(value: string) {
  const trimmed = value.trim();
  if (!EXTERNAL_GIT_URI_SCHEME_RE.test(trimmed)) return null;
  return EXT_GIT_SPLIT_RE.exec(trimmed);
}

const isWebCrawlSource = (src: S.DataSource) => {
  const provider =
    typeof src.metadata.provider === "string"
      ? src.metadata.provider.trim().toLowerCase()
      : "";
  const connectorType =
    typeof src.metadata.connectorType === "string"
      ? src.metadata.connectorType.trim().toLowerCase()
      : "";
  const configConnectorType =
    typeof src.config.connectorType === "string"
      ? src.config.connectorType.trim().toLowerCase()
      : "";
  return (
    provider === "web-crawl" ||
    connectorType === "web-crawl" ||
    configConnectorType === "web-crawl"
  );
};

function parseExternalGitUri(src: S.DataSource, rawUri: string) {
  if (isWebCrawlSource(src)) {
    return {
      matched: false,
      repo: undefined,
      branch: undefined,
      rel: undefined,
      uriRel: undefined,
    };
  }
  const trimmed = rawUri.trim();
  const split = splitExternalGitUri(trimmed);
  const repoPart = split?.[1]?.trim();
  const afterAt = split?.[2];
  const metaBranch =
    (typeof src.metadata.branch === "string" && src.metadata.branch.trim()) ||
    (typeof src.config.branch === "string" && src.config.branch.trim()) ||
    undefined;
  const metaPath =
    (typeof src.metadata.path === "string" &&
      src.metadata.path.trim().replace(/^\/+/u, "")) ||
    undefined;
  const fallback = split ? EXT_GIT_URI_RE.exec(trimmed) : null;

  if (metaBranch) {
    const relFromUri =
      afterAt && afterAt.startsWith(`${metaBranch}/`)
        ? afterAt.slice(metaBranch.length + 1).replace(/^\/+/u, "") || undefined
        : undefined;
    return {
      matched: Boolean(fallback),
      repo: repoPart ?? fallback?.[1]?.trim(),
      branch: metaBranch,
      rel: metaPath || relFromUri,
      uriRel: relFromUri,
    };
  }

  if (metaPath && afterAt && afterAt.endsWith(`/${metaPath}`)) {
    const branch =
      afterAt.slice(0, afterAt.length - metaPath.length - 1).trim() ||
      undefined;
    return {
      matched: true,
      repo: repoPart,
      branch,
      rel: metaPath,
      uriRel: metaPath,
    };
  }

  return {
    matched: Boolean(fallback),
    repo: fallback?.[1]?.trim(),
    branch: fallback?.[2]?.trim() || undefined,
    rel: fallback?.[3] || metaPath,
    uriRel: fallback?.[3],
  };
}

function extractGitRepoBaselineInfo(
  src: S.DataSource,
  revisionSha: string,
): BaselineCandidate | null {
  if (isWebCrawlSource(src)) return null;
  const extUri =
    typeof src.metadata.externalUri === "string"
      ? src.metadata.externalUri.trim()
      : "";
  const parsedExt = parseExternalGitUri(src, extUri);
  const isGitLike = src.type === "git" || parsedExt.matched;
  if (!isGitLike) return null;
  const parsedUri =
    !parsedExt.repo && src.uri?.trim()
      ? parseExternalGitUri(src, src.uri.trim())
      : null;
  const rawRepo =
    parsedExt.repo ??
    parsedUri?.repo ??
    src.uri?.trim() ??
    (typeof src.config.repoUrl === "string"
      ? src.config.repoUrl.trim()
      : typeof src.config.repoPath === "string"
        ? src.config.repoPath.trim()
        : `repo://${src.name}`);
  const repository = normRepo(rawRepo).slice(0, 1000);
  const branchRaw = parsedExt.branch ?? parsedUri?.branch ?? "";
  const branch = branchRaw ? branchRaw.slice(0, 200) : undefined;
  const explicitCommit =
    (typeof src.metadata.commitSha === "string"
      ? src.metadata.commitSha.trim()
      : "") ||
    (typeof src.metadata.sourceVersion === "string"
      ? src.metadata.sourceVersion.trim()
      : "");
  const commitSha =
    explicitCommit || src.contentHash?.trim() || revisionSha.trim();
  if (!repository || !commitSha) return null;
  return {
    key: `${repository}|${branch ?? ""}`,
    repository,
    branch,
    commitSha,
    hasExplicitCommit: Boolean(explicitCommit),
    src,
  };
}

function shouldPreferBaselineCandidate(
  candidate: BaselineCandidate,
  current: BaselineCandidate,
): boolean {
  if (candidate.hasExplicitCommit !== current.hasExplicitCommit) {
    return candidate.hasExplicitCommit;
  }
  const candSync =
    candidate.src.lastSyncedAt ||
    candidate.src.updatedAt ||
    candidate.src.createdAt;
  const curSync =
    current.src.lastSyncedAt || current.src.updatedAt || current.src.createdAt;
  const syncCmp = compareIsoTimestamp(candSync, curSync);
  if (syncCmp !== 0) return syncCmp > 0;
  const updatedCmp = compareIsoTimestamp(
    candidate.src.updatedAt,
    current.src.updatedAt,
  );
  if (updatedCmp !== 0) return updatedCmp > 0;
  return (
    compareIsoTimestamp(candidate.src.createdAt, current.src.createdAt) > 0
  );
}

function buildRepoBaselines(
  sources: readonly S.DataSource[],
  revisionSha: string,
  allReadySources?: readonly S.DataSource[],
): S.ScenarioRepoBaseline[] {
  const targetKeys: string[] = [];
  const targetKeySet = new Set<string>();
  for (const src of sources) {
    const info = extractGitRepoBaselineInfo(src, revisionSha);
    if (!info || targetKeySet.has(info.key)) continue;
    targetKeySet.add(info.key);
    targetKeys.push(info.key);
    if (targetKeys.length >= MAX_REPO_BASELINES) break;
  }
  if (!targetKeys.length) return [];

  const bestByKey = new Map<string, BaselineCandidate>();
  for (const src of allReadySources ?? sources) {
    const info = extractGitRepoBaselineInfo(src, revisionSha);
    if (!info || !targetKeySet.has(info.key)) continue;
    const current = bestByKey.get(info.key);
    if (!current || shouldPreferBaselineCandidate(info, current)) {
      bestByKey.set(info.key, info);
    }
  }

  const out: S.ScenarioRepoBaseline[] = [];
  for (const key of targetKeys) {
    const chosen = bestByKey.get(key);
    if (!chosen) continue;
    out.push(
      u.clean({
        repository: chosen.repository,
        sourceId: chosen.src.id,
        branch: chosen.branch,
        commitSha: chosen.commitSha,
      }),
    );
  }
  return out;
}

function sourceCandidatePaths(src: S.DataSource): string[] {
  const rawPaths: string[] = [];
  if (typeof src.config.filename === "string" && src.config.filename.trim())
    rawPaths.push(src.config.filename);
  if (typeof src.metadata.filename === "string" && src.metadata.filename.trim())
    rawPaths.push(src.metadata.filename);
  if (typeof src.metadata.path === "string" && src.metadata.path.trim())
    rawPaths.push(src.metadata.path);
  const extUri =
    typeof src.metadata.externalUri === "string"
      ? src.metadata.externalUri.trim()
      : "";
  if (extUri) {
    const extGit = parseExternalGitUri(src, okf.sourceKey(extUri));
    if (extGit.uriRel) rawPaths.push(extGit.uriRel);
  }
  const uri = src.uri?.trim() ?? "";
  if (uri) {
    const uriGit = parseExternalGitUri(src, okf.sourceKey(uri));
    if (uriGit.uriRel) rawPaths.push(uriGit.uriRel);
    else if (!EXPLICIT_URI_SCHEME_RE.test(uri)) rawPaths.push(uri);
  }
  if (src.type === "git" && Array.isArray(src.metadata.files)) {
    for (const file of src.metadata.files) {
      if (typeof file === "string") {
        const cleanFile = u.sanitizeRepoRelativePath(file);
        if (cleanFile) rawPaths.push(cleanFile);
      }
    }
  }
  if (src.name.trim() && !EXPLICIT_URI_SCHEME_RE.test(src.name.trim()))
    rawPaths.push(src.name);
  const normalizePath =
    src.type === "git" ? normalizeGitRelPath : normalizeRelSourcePath;
  return sortedUnique(rawPaths.map(normalizePath).filter(Boolean));
}

interface SourceIndexEntry {
  src: S.DataSource;
  extKey?: string;
  uriKey?: string;
  repoKey?: string;
  branch: string;
  commitSha: string;
  hasExplicitFilesManifest: boolean;
  gitManifestPaths: Set<string>;
  relPathsLower: Set<string>;
  basenamesLower: Set<string>;
  nameKey: string;
}

interface ExplicitGitRefMatch {
  matchedPath?: string;
  hasExactPath: boolean;
  maxPrefixLen: number;
}

function matchExplicitGitRef(
  item: SourceIndexEntry,
  targetRepo: string,
  afterAt: string,
  rawKey: string,
  canonicalKey: string,
): ExplicitGitRefMatch | null {
  if (isWebCrawlSource(item.src)) return null;
  if (item.extKey !== undefined) {
    if (item.extKey !== rawKey && item.extKey !== canonicalKey) return null;
    const parsed = parseExternalGitUri(item.src, item.extKey);
    const rawRel = parsed.rel ? normalizeGitRelPath(parsed.rel) : undefined;
    const matchedPath = rawRel
      ? item.gitManifestPaths.has(rawRel)
        ? rawRel
        : (u.sanitizeRepoRelativePath(rawRel) ?? undefined)
      : undefined;
    return {
      matchedPath,
      hasExactPath: Boolean(matchedPath),
      maxPrefixLen: Math.max(item.branch.length, item.commitSha.length),
    };
  }

  if (item.src.type !== "git") return null;

  const repoCandidates = [
    item.uriKey ? normRepo(item.uriKey) : "",
    item.repoKey ?? "",
  ].filter(Boolean);
  const repoMatches = repoCandidates.some(
    (repo) =>
      repo === targetRepo ||
      okf.matchesRepository(rawKey, repo) ||
      okf.matchesRepository(canonicalKey, repo),
  );
  if (!repoMatches) return null;

  const matchedPrefixes = [item.branch, item.commitSha].flatMap(
    (prefix): ExplicitGitRefMatch[] => {
      if (!prefix) return [];
      if (afterAt === prefix) {
        return [{ hasExactPath: false, maxPrefixLen: prefix.length }];
      }
      if (!afterAt.startsWith(`${prefix}/`)) return [];
      const rem = normalizeGitRelPath(afterAt.slice(prefix.length + 1));
      if (item.hasExplicitFilesManifest || item.gitManifestPaths.size > 0) {
        if (!item.gitManifestPaths.has(rem)) return [];
        return [
          {
            matchedPath: rem,
            hasExactPath: true,
            maxPrefixLen: prefix.length,
          },
        ];
      }
      return [
        {
          matchedPath: u.sanitizeRepoRelativePath(rem) ?? undefined,
          hasExactPath: false,
          maxPrefixLen: prefix.length,
        },
      ];
    },
  );

  if (matchedPrefixes.length > 0) {
    const exactPrefixes = matchedPrefixes.filter((entry) => entry.hasExactPath);
    const pool = exactPrefixes.length > 0 ? exactPrefixes : matchedPrefixes;
    return pool.reduce((best, entry) =>
      entry.maxPrefixLen > best.maxPrefixLen ? entry : best,
    );
  }

  if (item.branch === "" && item.commitSha === "") {
    const afterAtPath = normalizeGitRelPath(afterAt);
    if (item.gitManifestPaths.has(afterAtPath)) {
      return { matchedPath: afterAtPath, hasExactPath: true, maxPrefixLen: 0 };
    }
    const suffixMatches = [...item.gitManifestPaths].filter((rel) =>
      afterAtPath.endsWith(`/${rel}`),
    );
    if (suffixMatches.length === 1) {
      return {
        matchedPath: suffixMatches[0]!,
        hasExactPath: true,
        maxPrefixLen: 0,
      };
    }
  }

  return null;
}

function collectGroundedEvidence(
  stepPages: readonly S.OkfPageSummary[],
  readySources: readonly S.DataSource[],
  snapshots: ReadonlyMap<string, okf.SourceSnapshot>,
  pagesByPath: ReadonlyMap<string, S.OkfPageSummary>,
  revisionSha: string,
) {
  const readySourcesById = new Map(readySources.map((src) => [src.id, src]));
  const sourceIndex: SourceIndexEntry[] = readySources.map((src) => {
    const extKey =
      typeof src.metadata.externalUri === "string" &&
      src.metadata.externalUri.trim()
        ? okf.sourceKey(src.metadata.externalUri.trim())
        : undefined;
    const uriKey = src.uri?.trim() ? okf.sourceKey(src.uri.trim()) : undefined;
    const repoKey = extractGitRepoBaselineInfo(src, revisionSha)?.repository;
    const branch =
      parseExternalGitUri(src, extKey ?? uriKey ?? "").branch ?? "";
    const commitSha =
      (typeof src.metadata.commitSha === "string"
        ? src.metadata.commitSha.trim()
        : "") ||
      (typeof src.metadata.sourceVersion === "string"
        ? src.metadata.sourceVersion.trim()
        : "");
    const hasExplicitFilesManifest =
      src.type === "git" && Array.isArray(src.metadata.files);
    const gitManifestPaths = new Set<string>();
    if (hasExplicitFilesManifest && Array.isArray(src.metadata.files)) {
      for (const file of src.metadata.files) {
        if (typeof file !== "string") continue;
        const cleanFile = u.sanitizeRepoRelativePath(file);
        if (cleanFile) gitManifestPaths.add(normalizeGitRelPath(cleanFile));
      }
    } else if (
      typeof src.metadata.path === "string" &&
      src.metadata.path.trim()
    ) {
      const cleanMetaPath = u.sanitizeRepoRelativePath(
        normalizeGitRelPath(src.metadata.path),
      );
      if (cleanMetaPath)
        gitManifestPaths.add(normalizeGitRelPath(cleanMetaPath));
    }
    const relPaths = sourceCandidatePaths(src);
    return {
      src,
      extKey,
      uriKey,
      repoKey,
      branch,
      commitSha,
      hasExplicitFilesManifest,
      gitManifestPaths,
      relPathsLower: new Set(relPaths.map((p) => p.toLowerCase())),
      basenamesLower: new Set(
        relPaths.map((p) => path.posix.basename(p).toLowerCase()),
      ),
      nameKey: src.name ? normKey(src.name) : "",
    };
  });
  const sourceIndexById = new Map(
    sourceIndex.map((item) => [item.src.id, item]),
  );

  const matchedById = new Map<string, S.DataSource>();
  const matchedGitPathsBySourceId = new Map<string, Set<string>>();
  const unresolvedExplicitRefs = new Set<string>();
  const unresolvedExplicitKeys = new Set<string>();
  const ambiguousRefs = new Set<string>();
  const resolvedRefResources = new Set<string>();

  const recordMatchedGitPath = (
    item: SourceIndexEntry,
    matchedPath?: string,
  ) => {
    if (item.src.type !== "git" || item.extKey || !matchedPath) return;
    const paths = matchedGitPathsBySourceId.get(item.src.id);
    if (paths) paths.add(matchedPath);
    else matchedGitPathsBySourceId.set(item.src.id, new Set([matchedPath]));
  };

  for (const page of stepPages) {
    for (const ref of page.sources) {
      const rawResource = ref.resource.trim();
      if (!rawResource) continue;
      const rawKey = okf.sourceKey(rawResource);
      const canonical = okf.canonicalEvidence(rawResource, snapshots);
      const canonicalKey = okf.sourceKey(canonical);

      const propSourceId =
        typeof ref.sourceId === "string" && ref.sourceId.trim()
          ? ref.sourceId.trim()
          : undefined;
      const docMatch = DOC_URI_RE.exec(rawResource);
      const docSourceId = docMatch?.[1]
        ? okf.decodeSafe(docMatch[1]).trim()
        : undefined;
      const explicitSourceId = propSourceId ?? docSourceId;
      const hasScheme =
        EXPLICIT_URI_SCHEME_RE.test(rawKey) ||
        EXPLICIT_URI_SCHEME_RE.test(canonicalKey);
      const isExplicit = Boolean(hasScheme || explicitSourceId);

      if (isExplicit) {
        let resolved: S.DataSource[] = [];
        const isRepoRaw = rawKey.toLowerCase().startsWith("repo://");
        if (explicitSourceId) {
          const item = sourceIndexById.get(explicitSourceId);
          if (item) {
            if (isRepoRaw) {
              if (item.src.type === "git") {
                const repoPath = normalizeGitRelPath(
                  rawKey.slice("repo://".length),
                );
                if (
                  item.hasExplicitFilesManifest ||
                  item.gitManifestPaths.size > 0
                ) {
                  if (item.gitManifestPaths.has(repoPath)) {
                    resolved = [item.src];
                    recordMatchedGitPath(item, repoPath);
                  }
                } else {
                  const cleanRepoPath = u.sanitizeRepoRelativePath(repoPath);
                  if (cleanRepoPath) {
                    resolved = [item.src];
                    recordMatchedGitPath(item, cleanRepoPath);
                  }
                }
              }
            } else if (
              (item.extKey !== undefined &&
                (item.extKey === rawKey || item.extKey === canonicalKey)) ||
              (item.uriKey !== undefined &&
                (item.uriKey === rawKey || item.uriKey === canonicalKey))
            ) {
              resolved = [item.src];
            } else if (docSourceId) {
              if (docSourceId === explicitSourceId) {
                resolved = [item.src];
              }
            } else if (hasScheme) {
              const isExplicitGitScheme =
                EXPLICIT_GIT_SCHEME_RE.test(rawKey) ||
                EXPLICIT_GIT_SCHEME_RE.test(canonicalKey);
              if (item.src.type === "git" || isExplicitGitScheme) {
                const gitSplit =
                  splitExternalGitUri(rawKey) ??
                  splitExternalGitUri(canonicalKey);
                if (gitSplit?.[1] && gitSplit[2]) {
                  const match = matchExplicitGitRef(
                    item,
                    normRepo(gitSplit[1]),
                    gitSplit[2],
                    rawKey,
                    canonicalKey,
                  );
                  if (match) {
                    resolved = [item.src];
                    recordMatchedGitPath(item, match.matchedPath);
                  }
                }
              } else {
                const webTarget = rawKey.toLowerCase().startsWith("web://")
                  ? rawKey.slice("web://".length)
                  : undefined;
                if (
                  (webTarget !== undefined &&
                    ((item.extKey !== undefined && item.extKey === webTarget) ||
                      (item.uriKey !== undefined &&
                        item.uriKey === webTarget))) ||
                  (snapshots.get(canonicalKey) ?? snapshots.get(rawKey))
                    ?.sourceId === item.src.id
                ) {
                  resolved = [item.src];
                }
              }
            } else if (
              item.src.type === "git" &&
              (item.hasExplicitFilesManifest || item.gitManifestPaths.size > 0)
            ) {
              const gitRel = normalizeGitRelPath(rawKey);
              if (gitRel) {
                if (item.gitManifestPaths.has(gitRel)) {
                  resolved = [item.src];
                  recordMatchedGitPath(item, gitRel);
                } else if (!gitRel.includes("/")) {
                  const baseMatches = [...item.gitManifestPaths].filter(
                    (p) => path.posix.basename(p) === gitRel,
                  );
                  if (baseMatches.length === 1) {
                    resolved = [item.src];
                    recordMatchedGitPath(item, baseMatches[0]);
                  }
                }
              }
            } else {
              resolved = [item.src];
            }
          }
        } else {
          const snap = snapshots.get(canonicalKey) ?? snapshots.get(rawKey);
          const snapSrc = snap?.sourceId
            ? readySourcesById.get(snap.sourceId)
            : undefined;
          if (snapSrc && (!isRepoRaw || snapSrc.type === "git")) {
            const snapItem = sourceIndexById.get(snapSrc.id);
            const repoRef = isRepoRaw
              ? rawKey
              : canonicalKey.toLowerCase().startsWith("repo://")
                ? canonicalKey
                : undefined;
            if (repoRef && snapItem) {
              if (snapItem.src.type === "git") {
                const repoPath = normalizeGitRelPath(
                  repoRef.slice("repo://".length),
                );
                if (
                  snapItem.hasExplicitFilesManifest ||
                  snapItem.gitManifestPaths.size > 0
                ) {
                  if (snapItem.gitManifestPaths.has(repoPath)) {
                    resolved = [snapSrc];
                    recordMatchedGitPath(snapItem, repoPath);
                  }
                } else {
                  const cleanRepoPath = u.sanitizeRepoRelativePath(repoPath);
                  if (cleanRepoPath) {
                    resolved = [snapSrc];
                    recordMatchedGitPath(snapItem, cleanRepoPath);
                  }
                }
              }
            } else {
              resolved = [snapSrc];
            }
          } else {
            const exactMatches = sourceIndex
              .filter(
                (item) =>
                  (!isRepoRaw ||
                    (item.src.type === "git" &&
                      !(
                        item.hasExplicitFilesManifest ||
                        item.gitManifestPaths.size > 0
                      ))) &&
                  ((item.extKey !== undefined &&
                    (item.extKey === rawKey || item.extKey === canonicalKey)) ||
                    (item.uriKey !== undefined &&
                      (item.uriKey === rawKey ||
                        item.uriKey === canonicalKey))),
              )
              .map((item) => item.src);
            if (exactMatches.length > 0) {
              resolved = exactMatches;
            } else if (!isRepoRaw) {
              const gitSplit =
                splitExternalGitUri(rawKey) ??
                splitExternalGitUri(canonicalKey);
              if (gitSplit?.[1] && gitSplit[2]) {
                const targetRepo = normRepo(gitSplit[1]);
                const afterAt = gitSplit[2];
                const refMatches = sourceIndex.flatMap((item) => {
                  if (item.extKey !== undefined) return [];
                  const match = matchExplicitGitRef(
                    item,
                    targetRepo,
                    afterAt,
                    rawKey,
                    canonicalKey,
                  );
                  return match ? [{ item, match }] : [];
                });
                const pinnedMatches = refMatches.filter(
                  (entry) => entry.match.maxPrefixLen > 0,
                );
                let winner:
                  | { item: SourceIndexEntry; match: ExplicitGitRefMatch }
                  | undefined;
                if (pinnedMatches.length > 0) {
                  const pathMatches = pinnedMatches.filter(
                    (entry) => entry.match.hasExactPath,
                  );
                  const pool =
                    pathMatches.length > 0 ? pathMatches : pinnedMatches;
                  if (pool.length === 1) {
                    winner = pool[0];
                  } else {
                    const maxLen = Math.max(
                      ...pool.map((entry) => entry.match.maxPrefixLen),
                    );
                    const longest = pool.filter(
                      (entry) => entry.match.maxPrefixLen === maxLen,
                    );
                    if (longest.length === 1) winner = longest[0];
                  }
                } else if (refMatches.length === 1) {
                  winner = refMatches[0];
                }
                if (winner) {
                  resolved = [winner.item.src];
                  recordMatchedGitPath(winner.item, winner.match.matchedPath);
                }
              }
            }
          }
        }

        if (resolved.length > 0) {
          for (const src of resolved) matchedById.set(src.id, src);
          resolvedRefResources.add(rawKey);
        } else {
          const gapTarget =
            hasScheme || !explicitSourceId
              ? rawKey
              : `${rawKey} (sourceId=${explicitSourceId})`;
          unresolvedExplicitRefs.add(gapTarget);
          unresolvedExplicitKeys.add(rawKey);
        }
        continue;
      }

      const refPath = normalizeRelSourcePath(rawKey);
      const refPathLower = refPath.toLowerCase();
      const refHasSlash = refPath.includes("/");
      const gitRefPath = normalizeGitRelPath(rawKey);
      const gitRefHasSlash = gitRefPath.includes("/");
      const refLabelKey = ref.label?.trim() ? normKey(ref.label) : "";
      const refRawNameKey = normKey(rawKey);

      const gitMatches = sourceIndex.flatMap((item) => {
        if (item.src.type !== "git" || !gitRefPath) return [];
        if (item.gitManifestPaths.has(gitRefPath)) {
          return [{ item, matchedPath: gitRefPath }];
        }
        if (!gitRefHasSlash) {
          const baseMatches = [...item.gitManifestPaths].filter(
            (p) => path.posix.basename(p) === gitRefPath,
          );
          if (baseMatches.length === 1) {
            return [{ item, matchedPath: baseMatches[0]! }];
          }
        }
        return [];
      });

      let nonGitMatches: SourceIndexEntry[];
      if (refHasSlash) {
        nonGitMatches = sourceIndex.filter(
          (item) =>
            item.src.type !== "git" && item.relPathsLower.has(refPathLower),
        );
        if (
          nonGitMatches.length === 0 &&
          gitMatches.length === 0 &&
          refLabelKey
        ) {
          nonGitMatches = sourceIndex.filter(
            (item) =>
              item.src.type !== "git" &&
              item.nameKey !== "" &&
              item.nameKey === refLabelKey,
          );
        }
      } else {
        nonGitMatches = sourceIndex.filter(
          (item) =>
            item.src.type !== "git" &&
            ((refPathLower !== "" &&
              (item.relPathsLower.has(refPathLower) ||
                item.basenamesLower.has(refPathLower))) ||
              (refRawNameKey !== "" && item.nameKey === refRawNameKey) ||
              (refLabelKey !== "" && item.nameKey === refLabelKey)),
        );
      }

      const totalMatches = gitMatches.length + nonGitMatches.length;
      if (totalMatches === 1) {
        if (gitMatches.length === 1) {
          const { item: matchedItem, matchedPath } = gitMatches[0]!;
          matchedById.set(matchedItem.src.id, matchedItem.src);
          resolvedRefResources.add(rawKey);
          recordMatchedGitPath(matchedItem, matchedPath);
        } else {
          const matchedSrc = nonGitMatches[0]!.src;
          matchedById.set(matchedSrc.id, matchedSrc);
          resolvedRefResources.add(rawKey);
        }
      } else if (totalMatches > 1) {
        ambiguousRefs.add(rawKey);
      }
    }
  }

  const directSources = readySources.filter((src) => matchedById.has(src.id));
  const matchedSources = directSources.slice(0, MAX_CLAIM_BINDINGS);

  const repoBaselines = buildRepoBaselines(
    matchedSources,
    revisionSha,
    readySources,
  );
  const baselineByKey = new Map<string, S.ScenarioRepoBaseline>(
    repoBaselines.map((b) => [`${b.repository}|${b.branch ?? ""}`, b]),
  );
  const baselineBySourceId = new Map(
    repoBaselines.flatMap((b) =>
      b.sourceId ? [[b.sourceId, b] as const] : [],
    ),
  );

  const entries: EvidenceEntry[] = [];
  const seenBinding = new Set<string>();

  for (const src of matchedSources) {
    if (entries.length >= MAX_CLAIM_BINDINGS) break;
    const extUri =
      typeof src.metadata.externalUri === "string"
        ? src.metadata.externalUri.trim()
        : "";
    const uri = src.uri?.trim() ?? "";
    const displayUri = uri || extUri || `repo://${src.name}`;
    const baselineInfo = extractGitRepoBaselineInfo(src, revisionSha);
    const baseline =
      (baselineInfo ? baselineByKey.get(baselineInfo.key) : undefined) ??
      baselineBySourceId.get(src.id);
    const firstGitFile =
      src.type === "git" && Array.isArray(src.metadata.files)
        ? (src.metadata.files
            .map((file) =>
              typeof file === "string"
                ? u.sanitizeRepoRelativePath(file)
                : null,
            )
            .find((file): file is string => file !== null) ?? null)
        : null;

    if (
      !extUri &&
      src.type === "git" &&
      baseline &&
      SCHEME_OR_ABS_RE.test(baseline.repository)
    ) {
      const matchedPaths = sortedUnique([
        ...(matchedGitPathsBySourceId.get(src.id) ?? []),
      ]);
      const gitFiles =
        matchedPaths.length > 0
          ? matchedPaths
          : firstGitFile
            ? [firstGitFile]
            : [];
      if (gitFiles.length > 0) {
        for (const gitFile of gitFiles) {
          if (entries.length >= MAX_CLAIM_BINDINGS) break;
          const srcCommitSha = baselineInfo?.commitSha ?? baseline.commitSha;
          const bindingUri = `${baselineInfo?.repository ?? baseline.repository}@${srcCommitSha}/${gitFile}`;
          const normBinding = okf.sourceKey(bindingUri);
          if (seenBinding.has(normBinding)) continue;
          seenBinding.add(normBinding);

          const repoSnap = snapshots.get(`repo://${gitFile}`);
          const snap =
            snapshots.get(normBinding) ??
            (repoSnap?.sourceId === src.id ? repoSnap : undefined) ??
            snapshots.get(`doc://${src.id}`);
          entries.push({
            displayUri,
            bindingUri,
            label: src.name,
            sourceId: src.id,
            version: snap?.version ?? src.contentHash,
            revision: snap?.revision,
            resolvable: Boolean(snap),
          });
        }
        continue;
      }
    }

    let bindingUri: string;
    if (extUri) {
      bindingUri = okf.sourceKey(extUri);
    } else if (src.type !== "git" && uri) {
      bindingUri = okf.sourceKey(uri);
    } else {
      bindingUri = `doc://${src.id}`;
    }

    const normBinding = okf.sourceKey(bindingUri);
    if (seenBinding.has(normBinding)) continue;
    seenBinding.add(normBinding);

    const snap = snapshots.get(normBinding) ?? snapshots.get(`doc://${src.id}`);
    entries.push({
      displayUri,
      bindingUri,
      label: src.name,
      sourceId: src.id,
      version: snap?.version ?? src.contentHash,
      revision: snap?.revision,
      resolvable: Boolean(snap),
    });
  }

  for (const page of stepPages) {
    for (const ref of page.sources) {
      const rawResource = ref.resource.trim();
      const rawKey = okf.sourceKey(rawResource);
      if (!rawKey || resolvedRefResources.has(rawKey)) continue;
      const canonical = okf.canonicalEvidence(rawResource, snapshots);
      const normBinding = okf.sourceKey(canonical);
      if (!normBinding || seenBinding.has(normBinding)) continue;
      const refSourceId =
        typeof ref.sourceId === "string" && ref.sourceId.trim()
          ? ref.sourceId.trim()
          : undefined;
      const rawSnap = snapshots.get(normBinding) ?? snapshots.get(rawKey);
      const snap =
        rawSnap?.sourceId &&
        readySourcesById.has(rawSnap.sourceId) &&
        (!refSourceId || rawSnap.sourceId === refSourceId) &&
        !unresolvedExplicitKeys.has(rawKey)
          ? rawSnap
          : undefined;
      const pageRef = pagesByPath.get(normBinding);
      seenBinding.add(normBinding);
      entries.push({
        displayUri: canonical,
        bindingUri: normBinding,
        label: ref.label ?? snap?.title ?? pageRef?.title ?? page.title,
        sourceId: snap?.sourceId,
        version: snap?.version ?? pageRef?.versionHash,
        revision: snap?.revision,
        resolvable: Boolean(snap || pageRef),
      });
    }
  }

  return {
    entries,
    repoBaselines,
    directSourceCount: directSources.length,
    unresolvedExplicitRefs: sortedUnique([...unresolvedExplicitRefs]),
    ambiguousRefs: sortedUnique([...ambiguousRefs]),
  };
}

function buildAutoEvidenceGapQuestions(
  hasDirectSources: boolean,
  unresolvedExplicitRefs: readonly string[],
  ambiguousRefs: readonly string[],
  isZh: boolean,
) {
  const out: string[] = [];
  if (!hasDirectSources) out.push(isZh ? UNGROUNDED_GAP_ZH : UNGROUNDED_GAP_EN);
  for (const ref of unresolvedExplicitRefs.slice(0, 8)) {
    const safeRef = redactUrlSecrets(ref).slice(0, 500);
    out.push(
      isZh
        ? `${UNRESOLVED_EXPLICIT_PREFIX_ZH}${safeRef}`
        : `${UNRESOLVED_EXPLICIT_PREFIX_EN}${safeRef}`,
    );
  }
  for (const ref of ambiguousRefs.slice(0, 8)) {
    const safeRef = redactUrlSecrets(ref).slice(0, 500);
    out.push(
      isZh
        ? `${AMBIGUOUS_REF_PREFIX_ZH}${safeRef}`
        : `${AMBIGUOUS_REF_PREFIX_EN}${safeRef}`,
    );
  }
  return out;
}

function buildClaimBindings(
  entries: readonly EvidenceEntry[],
  isZh: boolean,
): S.ScenarioClaimBinding[] {
  return entries
    .filter((entry) => entry.resolvable)
    .slice(0, MAX_CLAIM_BINDINGS)
    .map((entry) =>
      u.clean({
        id: `ev-${okf.sha256(entry.bindingUri).slice(0, 10)}`,
        statement: (isZh
          ? `依据来源「${entry.label}」${entry.sourceId ? ` (${entry.sourceId})` : ""}`
          : `Grounded in "${entry.label}"${entry.sourceId ? ` (${entry.sourceId})` : ""}`
        ).slice(0, 300),
        resource: entry.bindingUri,
        version: entry.version,
        revision: entry.revision,
      }),
    );
}

function buildDomainBody(
  title: string,
  pages: readonly S.OkfPageSummary[],
  revisionSha: string,
  isZh: boolean,
) {
  const revNote = revisionSha.trim() ? revisionSha.trim().slice(0, 12) : "";
  const pageLines = pages
    .slice(0, 16)
    .map(
      (p) =>
        `- **${collapseWs(p.title)}** (\`${p.path}\`)${p.description ? ` — ${collapseWs(p.description).slice(0, 140)}` : ""}`,
    );
  const lines = isZh
    ? [
        `## 业务域概述`,
        ``,
        `本业务域由知识库编译流程基于 ${pages.length} 篇已编译文档自动归纳生成，覆盖「${title}」相关规则与实现。`,
        ...(revNote ? [``, `- 编译基线：\`${revNote}\``] : []),
        ``,
        `## 关联知识文档`,
        ``,
        ...pageLines,
      ]
    : [
        `## Domain Overview`,
        ``,
        `Auto-synthesized business domain covering "${title}" across ${pages.length} compiled knowledge page(s).`,
        ...(revNote ? [``, `- Compiled revision: \`${revNote}\``] : []),
        ``,
        `## Covered Pages`,
        ``,
        ...pageLines,
      ];
  return lines.join("\n").slice(0, 50_000);
}

function buildScenarioBody(
  domainTitle: string,
  stepPages: readonly S.OkfPageSummary[],
  evidence: readonly EvidenceEntry[],
  revisionSha: string,
  isZh: boolean,
) {
  const revNote = revisionSha.trim() ? revisionSha.trim().slice(0, 12) : "";
  const evidenceLines = evidence
    .slice(0, 16)
    .map(
      (ev) =>
        `- **${collapseWs(ev.label)}**${ev.sourceId ? ` (\`${ev.sourceId}\`)` : ""}: \`${ev.displayUri.replaceAll("`", "%60")}\``,
    );
  const scopeLines = stepPages.map(
    (p) =>
      `- **${collapseWs(p.title)}** (\`${p.path}\`)${p.description ? ` — ${collapseWs(p.description).slice(0, 140)}` : ""}`,
  );
  const lines = isZh
    ? [
        `## 适用范围`,
        ``,
        `面向「${domainTitle}」业务域的自动核验场景，汇总 ${stepPages.length} 篇已编译文档的核心步骤与原始依据。`,
        ...(revNote ? [``, `- 同步编译基线：\`${revNote}\``] : []),
        ``,
        `## 覆盖文档`,
        ``,
        ...scopeLines,
        ...(evidenceLines.length
          ? [``, `## 依据来源`, ``, ...evidenceLines]
          : []),
      ]
    : [
        `## Scope`,
        ``,
        `Auto-synthesized verification workflow for the "${domainTitle}" business domain covering ${stepPages.length} compiled page(s).`,
        ...(revNote ? [``, `- Compiled revision: \`${revNote}\``] : []),
        ``,
        `## Covered Pages`,
        ``,
        ...scopeLines,
        ...(evidenceLines.length
          ? [``, `## Grounded Evidence`, ``, ...evidenceLines]
          : []),
      ];
  return lines.join("\n").slice(0, 50_000);
}

function matchExistingDomain(
  domains: readonly S.BusinessDomain[],
  baseTitle: string,
  groupAlias?: string,
) {
  const titleNorm = normKey(baseTitle);
  const aliasNorm = groupAlias ? normKey(groupAlias) : "";
  const slug = exactSaveSlug(baseTitle);
  const entityPath = slug ? `wiki/entities/${slug}.md` : "";
  const legacyPath = slug ? `wiki/domains/${slug}.md` : "";
  return domains.find((domain) => {
    if (entityPath && domain.path === entityPath) return true;
    if (legacyPath && domain.path === legacyPath) return true;
    if (normKey(domain.title) === titleNorm) return true;
    if (domain.aliases.some((alias) => normKey(alias) === titleNorm))
      return true;
    if (
      aliasNorm &&
      (normKey(domain.title) === aliasNorm ||
        domain.aliases.some((alias) => normKey(alias) === aliasNorm))
    )
      return true;
    return false;
  });
}

function matchExistingScenario(
  items: readonly S.ScenarioReport[],
  domainPath: string,
  scenarioTitle: string,
) {
  const slug = exactSaveSlug(scenarioTitle);
  const domainSlug = path.posix.basename(domainPath, ".md");
  const expectedPath = slug ? `wiki/synthesis/${domainSlug}/${slug}.md` : "";
  const titleNorm = normKey(scenarioTitle);
  const inDomain = items.filter(
    (item) => item.domainPath === domainPath && item.state !== "historical",
  );
  return (
    inDomain.find(
      (item) =>
        (expectedPath && item.path === expectedPath) ||
        normKey(item.title) === titleNorm ||
        item.aliases.some((alias) => normKey(alias) === titleNorm),
    ) ?? inDomain.find((item) => isAutoOwned(item.owner))
  );
}

function isScenarioUnchanged(
  existing: S.ScenarioReport,
  nextSteps: readonly S.ScenarioStepInput[],
  stepPages: readonly S.OkfPageSummary[],
  nextClaimBindings: readonly S.ScenarioClaimBinding[],
  nextRepoBaselines: readonly S.ScenarioRepoBaseline[],
  nextQuestions: readonly string[],
  snapshots: ReadonlyMap<string, okf.SourceSnapshot>,
) {
  if (existing.steps.some((step) => step.state === "changed")) return false;

  const existingSteps = sortedUnique(existing.steps.map((st) => st.page));
  const targetSteps = sortedUnique(nextSteps.map((st) => st.page));
  if (!arraysEqual(existingSteps, targetSteps)) return false;

  const existingQuestions = sortedUnique(existing.questions);
  const targetQuestions = sortedUnique(nextQuestions);
  if (!arraysEqual(existingQuestions, targetQuestions)) return false;

  const existingEvidence = sortedUnique([
    ...existing.evidence.map((ev) =>
      okf.sourceKey(okf.canonicalEvidence(ev.resource, snapshots)),
    ),
    ...(existing.claimBindings ?? []).map((cb) =>
      okf.sourceKey(okf.canonicalEvidence(cb.resource, snapshots)),
    ),
  ]);
  const targetEvidence = sortedUnique([
    ...stepPages.flatMap((page) =>
      page.sources.map((src) =>
        okf.sourceKey(okf.canonicalEvidence(src.resource, snapshots)),
      ),
    ),
    ...nextClaimBindings.map((cb) =>
      okf.sourceKey(okf.canonicalEvidence(cb.resource, snapshots)),
    ),
  ]);
  if (!arraysEqual(existingEvidence, targetEvidence)) return false;

  const existingBaselines = sortedUnique(
    (existing.repoBaselines ?? []).map(
      (b) => `${b.repository}|${b.branch ?? ""}|${b.commitSha}`,
    ),
  );
  const targetBaselines = sortedUnique(
    nextRepoBaselines.map(
      (b) => `${b.repository}|${b.branch ?? ""}|${b.commitSha}`,
    ),
  );
  if (!arraysEqual(existingBaselines, targetBaselines)) return false;

  const existingClaims = sortedUnique(
    (existing.claimBindings ?? []).map(
      (cb) =>
        `${okf.sourceKey(okf.canonicalEvidence(cb.resource, snapshots))}|${cb.version ?? ""}|${cb.revision ?? ""}`,
    ),
  );
  const targetClaims = sortedUnique(
    nextClaimBindings.map(
      (cb) =>
        `${okf.sourceKey(okf.canonicalEvidence(cb.resource, snapshots))}|${cb.version ?? ""}|${cb.revision ?? ""}`,
    ),
  );
  return arraysEqual(existingClaims, targetClaims);
}

function sanitizeExistingChains(
  existing: S.ScenarioReport,
  kbId: string,
  pagesByPath: ReadonlyMap<string, S.OkfPageSummary>,
): S.ScenarioChain[] | undefined {
  if (!existing.chains?.length) return undefined;
  const cleaned = existing.chains
    .map((chain) =>
      u.clean({
        id: chain.id,
        name: chain.name,
        entry: chain.entry,
        kind: chain.kind,
        condition: chain.condition,
        controlIds: chain.controlIds,
        branches: chain.branches,
        steps: chain.steps
          .filter((st) => {
            if (st.refKbId && st.refKbId !== kbId) return true;
            const ref = pagesByPath.get(st.page);
            return Boolean(ref && !okf.isBusinessDomain(ref));
          })
          .map((st) =>
            u.clean({
              action: st.action,
              page: st.page,
              when: st.when,
              symbol: st.symbol,
              refKbId: st.refKbId,
              chainId: st.chainId,
              kind: st.kind,
              refKind: st.refKind,
              direction: st.direction,
              version: st.version,
            }),
          ),
      }),
    )
    .filter((chain) => chain.steps.length > 0);
  return cleaned.length ? cleaned : undefined;
}

function sanitizeExistingSharedDeps(
  existing: S.ScenarioReport,
  kbId: string,
  pagesByPath: ReadonlyMap<string, S.OkfPageSummary>,
): S.ScenarioSharedRef[] | undefined {
  if (!existing.sharedDependencies?.length) return undefined;
  const cleaned = existing.sharedDependencies
    .filter((dep) => {
      if (dep.kbId && dep.kbId !== kbId) return true;
      const ref = pagesByPath.get(dep.page);
      return Boolean(ref && !okf.isBusinessDomain(ref));
    })
    .map((dep) =>
      u.clean({
        id: dep.id,
        kind: dep.kind,
        kbId: dep.kbId,
        page: dep.page,
        version: dep.version,
        role: dep.role,
        chainId: dep.chainId,
      }),
    );
  return cleaned.length ? cleaned : undefined;
}

export async function autoGenerateScenariosForKb(
  s: KbService,
  actor: AuthActor,
  kb: S.KnowledgeBase,
  revisionSha: string,
): Promise<AutoScenarioGenerationResult> {
  const { kb: currentKb } = await s.requireKbPermission(
    actor,
    kb.id,
    "page:write",
  );
  const allPages = await s.listPagesForKb(currentKb);
  const nonSystem = allPages.filter(
    (page) =>
      !isExcludedSystemPath(page.path) &&
      !okf.isBusinessDomain(page) &&
      page.scenario === undefined &&
      S.publicationState(page) !== "historical",
  );
  const nonQuickstart = nonSystem.filter(
    (page) => !isQuickstartPath(page.path),
  );
  const candidates = nonQuickstart.length > 0 ? nonQuickstart : nonSystem;

  if (!candidates.length) {
    return {
      revisionSha,
      generatedDomainCount: 0,
      generatedScenarioCount: 0,
      proposalCount: 0,
      failedWriteCount: 0,
      writeFailures: [],
      skippedReason: "no_compiled_pages",
    };
  }

  const [allSources, catalog, openProposals] = await Promise.all([
    s.db.listDataSources(currentKb.id),
    s.listScenarios(actor, currentKb.id),
    s.db.openProposalPaths(currentKb.id),
  ]);
  const readySources = allSources.filter((src) => src.status === "ready");
  const snapshots = okf.snapshotSources(readySources);
  const pagesByPath = new Map(allPages.map((page) => [page.path, page]));
  const occupiedPaths = new Set(allPages.map((page) => page.path));
  const openProposalByPath = new Map(openProposals.map((p) => [p.path, p.id]));
  const knownDomains = [...catalog.domains];
  const isZh = /^zh(?:-|$)/iu.test(currentKb.language);
  const domainGroups = groupCandidatePages(candidates, currentKb, isZh);

  let generatedDomainCount = 0;
  let generatedScenarioCount = 0;
  let proposalCount = 0;
  const writeFailures: Array<{ target: string; error: string }> = [];

  for (const group of domainGroups) {
    const domainSuffix = isZh ? "业务域" : "Domain";
    const baseDomainTitle = sanitizeBaseTitle(
      group.label,
      currentKb.name,
      domainSuffix,
    );
    const existingDomain = matchExistingDomain(
      knownDomains,
      baseDomainTitle,
      group.alias,
    );

    let domainPath = existingDomain?.path;
    let domainTitle = existingDomain?.title ?? baseDomainTitle;

    if (!existingDomain) {
      domainTitle = resolveUniqueTitle(
        baseDomainTitle,
        "wiki/entities",
        occupiedPaths,
        domainSuffix,
      );
      const aliases = sortedUnique(
        [
          baseDomainTitle,
          group.alias ?? "",
          group.key !== "__kb__" ? group.key : "",
        ].filter((alias) => alias && normKey(alias) !== normKey(domainTitle)),
      )
        .map((alias) => alias.slice(0, 200))
        .slice(0, MAX_ALIASES);
      try {
        const domainInput = S.SaveDomainSchema.parse({
          title: domainTitle,
          owner: AUTO_OWNER,
          aliases,
          body: buildDomainBody(domainTitle, group.pages, revisionSha, isZh),
        });
        const saved = await saveBusinessPage(
          s,
          actor,
          currentKb.id,
          domainInput,
        );
        if ("page" in saved) {
          domainPath = saved.page.path;
          domainTitle = saved.page.title;
          generatedDomainCount += 1;
          occupiedPaths.add(saved.page.path);
          pagesByPath.set(saved.page.path, saved.page);
          knownDomains.push({
            path: saved.page.path,
            title: saved.page.title,
            owner: saved.page.domainOwner,
            description: saved.page.description,
            aliases: saved.page.aliases ?? [],
            versionHash: saved.page.versionHash,
            state: S.publicationState(saved.page),
            trustTier: saved.page.trustTier,
          });
        }
      } catch (err) {
        if (!isRecoverableSaveError(err)) throw err;
        const msg = errorMessage(err);
        writeFailures.push({ target: `domain:${domainTitle}`, error: msg });
        s._warn("auto_scenario_domain_skipped", {
          kbId: currentKb.id,
          group: group.key,
          title: domainTitle,
          error: msg,
        });
        continue;
      }
    } else {
      const existingDomainPage = pagesByPath.get(existingDomain.path);
      const isDomainDraft =
        existingDomain.state === "draft" ||
        existingDomainPage?.status?.trim().toLowerCase() === "draft";
      const domainGeneratedBy = existingDomainPage?.generated?.by
        .trim()
        .toLowerCase();
      const hasDomainAutomationOwnership =
        isAutoOwned(existingDomain.owner) &&
        (!domainGeneratedBy || domainGeneratedBy.startsWith("okf-kb/"));
      const canMaintainDomain =
        existingDomain.state !== "historical" &&
        (!isDomainDraft || hasDomainAutomationOwnership) &&
        (isDomainDraft || !openProposalByPath.has(existingDomain.path));

      if (canMaintainDomain) {
        const existingAliasNorms = new Set([
          normKey(existingDomain.title),
          ...existingDomain.aliases.map(normKey),
        ]);
        const extraDomainAliases = [
          baseDomainTitle,
          group.alias ?? "",
          group.key !== "__kb__" ? group.key : "",
        ].filter((alias) => {
          const k = normKey(alias);
          if (!k || existingAliasNorms.has(k)) return false;
          existingAliasNorms.add(k);
          return true;
        });
        const nextDomainAliases = [
          ...existingDomain.aliases,
          ...sortedUnique(extraDomainAliases),
        ]
          .map((alias) => alias.slice(0, 200))
          .slice(0, MAX_ALIASES);
        const nextDomainBody = buildDomainBody(
          domainTitle,
          group.pages,
          revisionSha,
          isZh,
        );
        const existingBody = okf.splitFrontmatter(
          (await s._getPageRecord(currentKb, existingDomain.path)).page
            .markdown,
        ).body;
        const domainChanged =
          normalizeDomainBodyForDiff(existingBody) !==
            normalizeDomainBodyForDiff(nextDomainBody) ||
          !arraysEqual(
            sortedUnique(existingDomain.aliases),
            sortedUnique(nextDomainAliases),
          );
        if (domainChanged) {
          try {
            const domainUpdateInput = S.SaveDomainSchema.parse({
              path: existingDomain.path,
              expectedVersionHash: existingDomain.versionHash,
              title: existingDomain.title.slice(0, 200),
              owner: (existingDomain.owner || AUTO_OWNER).slice(0, 120),
              aliases: nextDomainAliases,
              body: nextDomainBody,
            });
            const saved = await saveBusinessPage(
              s,
              actor,
              currentKb.id,
              domainUpdateInput,
            );
            if ("proposal" in saved) {
              proposalCount += 1;
              openProposalByPath.set(existingDomain.path, saved.proposal.id);
            } else if ("page" in saved) {
              generatedDomainCount += 1;
              domainTitle = saved.page.title;
              pagesByPath.set(saved.page.path, saved.page);
              const idx = knownDomains.findIndex(
                (d) => d.path === existingDomain.path,
              );
              if (idx >= 0) {
                knownDomains[idx] = {
                  path: saved.page.path,
                  title: saved.page.title,
                  owner: saved.page.domainOwner,
                  description: saved.page.description,
                  aliases: saved.page.aliases ?? [],
                  versionHash: saved.page.versionHash,
                  state: S.publicationState(saved.page),
                  trustTier: saved.page.trustTier,
                };
              }
            }
          } catch (err) {
            if (!isRecoverableSaveError(err)) throw err;
            const openProposalConflict =
              !isDomainDraft &&
              err instanceof AppError &&
              err.status === 409 &&
              (await s.db.openProposalPaths(currentKb.id)).some(
                (p) => p.path === existingDomain.path,
              );
            if (openProposalConflict) {
              openProposalByPath.set(existingDomain.path, "open");
            } else {
              const msg = errorMessage(err);
              writeFailures.push({ target: existingDomain.path, error: msg });
              s._warn("auto_scenario_domain_update_skipped", {
                kbId: currentKb.id,
                group: group.key,
                path: existingDomain.path,
                error: msg,
              });
            }
          }
        }
      }
    }

    if (!domainPath) continue;

    const stepPages = group.pages.slice(0, MAX_STEPS);
    if (!stepPages.length) continue;

    const steps: S.ScenarioStepInput[] = stepPages.map((page) =>
      u.clean({
        page: page.path,
        kind: inferStepKind(page),
        action: buildStepAction(page, isZh),
      }),
    );

    const {
      entries: evidenceEntries,
      repoBaselines,
      directSourceCount,
      unresolvedExplicitRefs,
      ambiguousRefs,
    } = collectGroundedEvidence(
      stepPages,
      readySources,
      snapshots,
      pagesByPath,
      revisionSha,
    );
    const hasDirectSources = directSourceCount > 0;
    const claimBindings = hasDirectSources
      ? buildClaimBindings(evidenceEntries, isZh)
      : [];
    const autoGapQuestions = buildAutoEvidenceGapQuestions(
      hasDirectSources,
      unresolvedExplicitRefs,
      ambiguousRefs,
      isZh,
    );

    const scenarioSuffix = isZh ? "核心流程" : "Core Workflow";
    const baseScenarioTitle = sanitizeBaseTitle(
      fitTitleWithSuffix(domainTitle, scenarioSuffix, isZh ? "" : " "),
      fitTitleWithSuffix(domainTitle, scenarioSuffix, " "),
      scenarioSuffix,
    );
    const existingScenario = matchExistingScenario(
      catalog.items,
      domainPath,
      baseScenarioTitle,
    );

    if (existingScenario) {
      const existingPage = pagesByPath.get(existingScenario.path);
      const isDraft =
        existingScenario.state === "draft" ||
        existingPage?.status?.trim().toLowerCase() === "draft";
      const generatedBy = existingPage?.generated?.by.trim().toLowerCase();
      const hasAutomationOwnership =
        isAutoOwned(existingScenario.owner) &&
        (!generatedBy || generatedBy.startsWith("okf-kb/"));
      if (isDraft && !hasAutomationOwnership) continue;
      if (!isDraft && existingScenario.proposalId) continue;
      const nextQuestions = [
        ...existingScenario.questions.filter(
          (q) => !isAutoEvidenceGapQuestion(q),
        ),
        ...autoGapQuestions,
      ];
      if (
        isScenarioUnchanged(
          existingScenario,
          steps,
          stepPages,
          claimBindings,
          repoBaselines,
          nextQuestions,
          snapshots,
        )
      )
        continue;

      const mergedAliases = sortedUnique([
        ...existingScenario.aliases,
        ...(normKey(domainTitle) !== normKey(existingScenario.title)
          ? [domainTitle]
          : []),
      ])
        .map((alias) => alias.slice(0, 200))
        .slice(0, MAX_ALIASES);
      try {
        const research = S.ScenarioResearchSchema.parse(
          u.clean({
            query: (existingScenario.research?.query || domainTitle).slice(
              0,
              2000,
            ),
            environment: existingScenario.research?.environment,
            symbols: existingScenario.research?.symbols ?? [],
            autoUpdate: true,
          }),
        );
        const chains = sanitizeExistingChains(
          existingScenario,
          currentKb.id,
          pagesByPath,
        );
        const sharedDependencies = sanitizeExistingSharedDeps(
          existingScenario,
          currentKb.id,
          pagesByPath,
        );
        const updateInput = S.SaveScenarioSchema.parse(
          u.clean({
            path: existingScenario.path,
            expectedVersionHash: existingScenario.versionHash,
            title: existingScenario.title.slice(0, 200),
            owner: (existingScenario.owner || AUTO_OWNER).slice(0, 120),
            aliases: mergedAliases,
            body: buildScenarioBody(
              domainTitle,
              stepPages,
              evidenceEntries,
              revisionSha,
              isZh,
            ),
            domain: domainPath,
            steps,
            questions: nextQuestions,
            research,
            chains,
            controls: existingScenario.controls?.length
              ? existingScenario.controls
              : undefined,
            claimBindings: claimBindings.length ? claimBindings : undefined,
            sharedDependencies,
            repoBaselines: repoBaselines.length ? repoBaselines : undefined,
          }),
        );
        const saved = await saveBusinessPage(
          s,
          actor,
          currentKb.id,
          updateInput,
        );
        if ("proposal" in saved) proposalCount += 1;
        else if ("page" in saved) generatedScenarioCount += 1;
      } catch (err) {
        if (!isRecoverableSaveError(err)) throw err;
        const msg = errorMessage(err);
        writeFailures.push({ target: existingScenario.path, error: msg });
        s._warn("auto_scenario_update_skipped", {
          kbId: currentKb.id,
          path: existingScenario.path,
          error: msg,
        });
      }
      continue;
    }

    const domainSlug = path.posix.basename(domainPath, ".md");
    const scenarioTitle = resolveUniqueTitle(
      baseScenarioTitle,
      `wiki/synthesis/${domainSlug}`,
      occupiedPaths,
      scenarioSuffix,
    );
    const aliases = sortedUnique(
      [baseScenarioTitle, domainTitle, group.alias ?? ""].filter(
        (alias) => alias && normKey(alias) !== normKey(scenarioTitle),
      ),
    )
      .map((alias) => alias.slice(0, 200))
      .slice(0, MAX_ALIASES);
    try {
      const research = S.ScenarioResearchSchema.parse({
        query: domainTitle.slice(0, 2000),
        symbols: [],
        autoUpdate: true,
      });
      const createInput = S.SaveScenarioSchema.parse(
        u.clean({
          title: scenarioTitle,
          owner: AUTO_OWNER,
          aliases,
          body: buildScenarioBody(
            domainTitle,
            stepPages,
            evidenceEntries,
            revisionSha,
            isZh,
          ),
          domain: domainPath,
          steps,
          questions: autoGapQuestions,
          research,
          claimBindings: claimBindings.length ? claimBindings : undefined,
          repoBaselines: repoBaselines.length ? repoBaselines : undefined,
        }),
      );
      const saved = await saveBusinessPage(s, actor, currentKb.id, createInput);
      if ("proposal" in saved) proposalCount += 1;
      else if ("page" in saved) {
        generatedScenarioCount += 1;
        occupiedPaths.add(saved.page.path);
      }
    } catch (err) {
      if (!isRecoverableSaveError(err)) throw err;
      const msg = errorMessage(err);
      writeFailures.push({
        target: `scenario:${domainPath}:${scenarioTitle}`,
        error: msg,
      });
      s._warn("auto_scenario_create_skipped", {
        kbId: currentKb.id,
        domainPath,
        title: scenarioTitle,
        error: msg,
      });
    }
  }

  return {
    revisionSha,
    generatedDomainCount,
    generatedScenarioCount,
    proposalCount,
    failedWriteCount: writeFailures.length,
    writeFailures,
  };
}
