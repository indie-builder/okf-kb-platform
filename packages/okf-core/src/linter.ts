import path from "node:path";
import { parseFrontmatterFields, splitFrontmatter } from "./frontmatter.js";
import { listWikiConceptPaths } from "./index-sync.js";
import { normalizeVirtualPath, type OkfStorageBackend } from "./storage.js";

const FENCED_CODE_BLOCK = /```[\s\S]*?```|~~~[\s\S]*?~~~/gu;
const MARKDOWN_LINK = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
const EXTERNAL_SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const ISO_FULL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

export type OkfLintWarningCode =
  "broken_link" | "orphan_page" | "expired_stale_after";

export interface OkfLintWarning {
  code: OkfLintWarningCode;
  page: string;
  message: string;
  target?: string;
  staleAfter?: string;
}

export interface OkfBundleLintReport {
  pageCount: number;
  warnings: OkfLintWarning[];
}

export interface LintOkfBundleOptions {
  rootPath?: string;
  now?: Date;
}

export interface LintOkfPageOptions {
  existingPages?: ReadonlySet<string>;
  now?: Date;
}

function normalizeRelativePage(rawPath: string): string {
  return normalizeVirtualPath(rawPath).replace(/^\/+/u, "");
}

function stripFencedCodeBlocks(body: string): string {
  return body.replace(FENCED_CODE_BLOCK, "");
}

function extractRelativeMarkdownTargets(body: string): string[] {
  const cleaned = stripFencedCodeBlocks(body);
  const targets: string[] = [];
  for (const match of cleaned.matchAll(MARKDOWN_LINK)) {
    const rawTarget = (match[1] ?? "").trim();
    if (!rawTarget || rawTarget.startsWith("#")) continue;
    if (EXTERNAL_SCHEME.test(rawTarget)) continue;
    const withoutFragment = rawTarget.split("#", 1)[0]?.split("?", 1)[0] ?? "";
    if (!withoutFragment || !withoutFragment.toLowerCase().endsWith(".md")) {
      continue;
    }
    targets.push(withoutFragment);
  }
  return targets;
}

function resolveLinkTarget(fromPage: string, rawTarget: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget);
  } catch {
    decoded = rawTarget;
  }
  const fromDir = path.posix.dirname(`/${normalizeRelativePage(fromPage)}`);
  const resolved = decoded.startsWith("/")
    ? path.posix.normalize(decoded)
    : path.posix.resolve(fromDir, decoded);
  return resolved.replace(/^\/+/u, "");
}

function parseStaleAfterTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  const dateMatch = ISO_FULL_DATE.exec(trimmed);
  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    return Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  }
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

export function lintOkfPage(
  pagePath: string,
  markdown: string,
  options: LintOkfPageOptions = {},
): OkfLintWarning[] {
  const page = normalizeRelativePage(pagePath);
  const warnings: OkfLintWarning[] = [];
  const fields = parseFrontmatterFields(markdown);
  const nowMs = (options.now ?? new Date()).getTime();

  if (fields && typeof fields.stale_after === "string") {
    const staleAtMs = parseStaleAfterTimestamp(fields.stale_after);
    if (staleAtMs !== null && staleAtMs < nowMs) {
      warnings.push({
        code: "expired_stale_after",
        page,
        staleAfter: fields.stale_after,
        message: `Page "${page}" expired stale_after date (${fields.stale_after}).`,
      });
    }
  }

  if (options.existingPages) {
    const { body } = splitFrontmatter(markdown);
    const seenBroken = new Set<string>();
    for (const rawTarget of extractRelativeMarkdownTargets(body)) {
      const resolved = resolveLinkTarget(page, rawTarget);
      if (
        !options.existingPages.has(resolved) &&
        path.posix.basename(resolved).toLowerCase() !== "index.md" &&
        !seenBroken.has(rawTarget)
      ) {
        seenBroken.add(rawTarget);
        warnings.push({
          code: "broken_link",
          page,
          target: rawTarget,
          message: `Broken relative link "${rawTarget}" in "${page}" (resolved to "${resolved}").`,
        });
      }
    }
  }

  return warnings;
}

export async function lintOkfBundle(
  backend: OkfStorageBackend,
  options: LintOkfBundleOptions = {},
): Promise<OkfBundleLintReport> {
  const rootPath = normalizeVirtualPath(options.rootPath ?? "/");
  const now = options.now ?? new Date();
  const conceptPaths = await listWikiConceptPaths(backend, rootPath);
  const pages = conceptPaths.map((fullPath) =>
    path.posix.relative(rootPath, fullPath).replace(/^\/+/u, ""),
  );
  const existingPages = new Set(pages);
  const contents = await Promise.all(
    conceptPaths.map((fullPath) => backend.read(fullPath)),
  );

  const inboundCounts = new Map<string, number>(pages.map((p) => [p, 0]));
  const warnings: OkfLintWarning[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!;
    const markdown = contents[i]!;
    warnings.push(...lintOkfPage(page, markdown, { existingPages, now }));

    const { body } = splitFrontmatter(markdown);
    const linkedTargets = new Set<string>();
    for (const rawTarget of extractRelativeMarkdownTargets(body)) {
      const resolved = resolveLinkTarget(page, rawTarget);
      if (resolved !== page && existingPages.has(resolved)) {
        linkedTargets.add(resolved);
      }
    }
    for (const target of linkedTargets) {
      inboundCounts.set(target, (inboundCounts.get(target) ?? 0) + 1);
    }
  }

  if (pages.length > 1) {
    for (const page of pages) {
      if (page === "quickstart.md") continue;
      if ((inboundCounts.get(page) ?? 0) === 0) {
        warnings.push({
          code: "orphan_page",
          page,
          message: `Orphan page "${page}" has no inbound links from other wiki pages.`,
        });
      }
    }
  }

  return {
    pageCount: pages.length,
    warnings,
  };
}
