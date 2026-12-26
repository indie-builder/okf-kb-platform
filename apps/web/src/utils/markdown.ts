import { Marked, Renderer } from "marked";

export const OKF_TYPE_PALETTE = [
  "#3782FF",
  "#00C352",
  "#4A7FF3",
  "#F59E0B",
  "#7C3AED",
  "#0EA5E9",
  "#D92D20",
  "#EC4899",
] as const;

const KNOWN_TYPE_COLORS: Record<string, string> = {
  Section: "#4A7FF3",
  Overview: "#3782FF",
  Reference: "#00C352",
  Guide: "#10B981",
  Concept: "#7C3AED",
  Architecture: "#256FE8",
  Tutorial: "#F59E0B",
  Runbook: "#D92D20",
  API: "#0EA5E9",
};

export function colorForType(
  type: string,
  allTypes?: readonly string[],
): string {
  const known = KNOWN_TYPE_COLORS[type];
  if (known) return known;
  if (allTypes) {
    const idx = allTypes.indexOf(type);
    if (idx >= 0) return OKF_TYPE_PALETTE[idx % OKF_TYPE_PALETTE.length];
  }
  let hash = 0;
  for (let i = 0; i < type.length; i += 1) {
    hash = (hash * 31 + type.charCodeAt(i)) >>> 0;
  }
  return OKF_TYPE_PALETTE[hash % OKF_TYPE_PALETTE.length];
}

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return hex;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return normalized;
  }
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return normalized;
  const after = normalized.indexOf("\n", end + 4);
  return after === -1 ? "" : normalized.slice(after + 1).replace(/^\n+/, "");
}

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function isSafeUrl(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("vbscript:") ||
    trimmed.startsWith("data:")
  ) {
    return false;
  }
  return true;
}

export interface MarkdownTocItem {
  depth: 2 | 3;
  text: string;
  slug: string;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function extractMarkdownToc(markdown: string): MarkdownTocItem[] {
  const body = stripFrontmatter(markdown);
  const seenSlugs = new Map<string, number>();
  const items: MarkdownTocItem[] = [];
  const renderer = new Renderer();

  renderer.heading = function ({ tokens, depth }) {
    const html = this.parser.parseInline(tokens);
    const plain = html.replace(/<[^>]+>/g, "");
    const base = slugifyHeading(plain) || `section-${depth}`;
    const count = seenSlugs.get(base) ?? 0;
    seenSlugs.set(base, count + 1);
    const slug = count === 0 ? base : `${base}-${count}`;
    if (depth === 2 || depth === 3) {
      items.push({
        depth,
        text: decodeHtmlEntities(plain).trim(),
        slug,
      });
    }
    return "";
  };

  const instance = new Marked({
    gfm: true,
    breaks: false,
    renderer,
  });
  instance.parse(body, { async: false });
  return items;
}

export function renderMarkdownHtml(markdown: string): string {
  const body = stripFrontmatter(markdown);
  const seenSlugs = new Map<string, number>();
  const renderer = new Renderer();

  renderer.html = ({ text }) => escapeHtml(text);

  renderer.heading = function ({ tokens, depth }) {
    const html = this.parser.parseInline(tokens);
    const plain = html.replace(/<[^>]+>/g, "");
    const base = slugifyHeading(plain) || `section-${depth}`;
    const count = seenSlugs.get(base) ?? 0;
    seenSlugs.set(base, count + 1);
    const id = count === 0 ? base : `${base}-${count}`;
    return `<h${depth} id="${escapeHtml(id)}">${html}</h${depth}>\n`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const label = this.parser.parseInline(tokens);
    const safeHref = href ?? "";
    if (!isSafeUrl(safeHref)) return label;
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
    if (/^https?:\/\//i.test(safeHref)) {
      return `<a href="${escapeHtml(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    if (safeHref.startsWith("#")) {
      return `<a href="${escapeHtml(safeHref)}"${titleAttr} data-section-href="${escapeHtml(safeHref.slice(1))}">${label}</a>`;
    }
    return `<a href="${escapeHtml(safeHref)}"${titleAttr} class="wiki-link" data-wiki-href="${escapeHtml(safeHref)}">${label}</a>`;
  };

  const instance = new Marked({
    gfm: true,
    breaks: false,
    renderer,
  });

  const output = instance.parse(body);
  return typeof output === "string" ? output : "";
}

export function normalizeWikiPath(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+/g, "/");
}

export function resolveRelativeWikiPath(
  currentPath: string,
  rawHref: string,
): { path: string; section?: string } {
  const [rawTarget, rawHash] = rawHref.split("#");
  const section = rawHash ? decodeURIComponent(rawHash) : undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawTarget);
  } catch {
    decoded = rawTarget;
  }

  const normalizedCurrent = normalizeWikiPath(currentPath);
  const baseSegments = normalizedCurrent.includes("/")
    ? normalizedCurrent.split("/").slice(0, -1)
    : [];
  const incoming = decoded.startsWith("/")
    ? decoded.slice(1).split("/")
    : [...baseSegments, ...decoded.split("/")];

  const resolved: string[] = [];
  for (const segment of incoming) {
    if (!segment || segment === ".") continue;
    if (segment === "..") resolved.pop();
    else resolved.push(segment);
  }

  let joined = resolved.join("/");
  if (joined && !joined.endsWith(".md")) {
    joined = `${joined}.md`;
  }
  return { path: joined || normalizedCurrent, section };
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return "从未";
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const diffSec = Math.floor((Date.now() - time) / 1000);
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(time).toLocaleDateString("zh-CN");
}
