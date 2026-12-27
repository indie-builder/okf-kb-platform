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
  section: "#4A7FF3",
  Overview: "#3782FF",
  "orientation-guide": "#3782FF",
  Reference: "#00C352",
  reference: "#00C352",
  Guide: "#10B981",
  guide: "#10B981",
  Concept: "#7C3AED",
  concept: "#7C3AED",
  Architecture: "#256FE8",
  architecture: "#256FE8",
  Tutorial: "#F59E0B",
  tutorial: "#F59E0B",
  Runbook: "#D92D20",
  runbook: "#D92D20",
  API: "#0EA5E9",
  api: "#0EA5E9",
};

const OKF_TYPE_LABELS: Record<string, string> = {
  "orientation-guide": "导览指南",
  overview: "总览文档",
  concept: "概念文档",
  reference: "参考文档",
  section: "目录索引",
  guide: "操作指南",
  architecture: "架构设计",
  runbook: "运维手册",
  tutorial: "上手教程",
  api: "接口文档",
};

const SOURCE_TYPE_LABELS: Record<string, string> = {
  upload: "本地上传",
  git: "代码仓库",
  url: "网页抓取",
  github: "GitHub",
  gitlab: "GitLab",
  feishu: "飞书文档",
  lark: "Lark 文档",
  notion: "Notion",
};

const SOURCE_STATUS_LABELS: Record<string, string> = {
  ready: "已就绪",
  pending: "处理中",
  syncing: "同步中",
  error: "异常",
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
  "workspace.create": "创建项目空间",
  "kb.create": "新建知识库",
  "kb.update": "更新知识库配置",
  "kb.delete": "删除知识库",
  "page.upsert": "保存并提交 OKF 文档",
  "page.delete": "删除 OKF 文档",
  "page.rollback": "回滚文档版本",
  "source.create": "接入新资料源",
  "source.sync": "同步数据源",
  "source.delete": "移除数据源",
  "compile.trigger": "触发 OKF v0.3 编译",
  "sync_connection.create": "接入外部平台同步",
  "sync_connection.update": "更新同步连接配置",
  "sync_connection.delete": "删除外部同步连接",
  "sync_connection.run": "执行外部平台同步",
  "member.add": "添加项目成员",
  "member.update": "调整成员权限",
  "member.role_update": "调整成员角色",
  "member.remove": "移除项目成员",
  "api_key.create": "创建 API 密钥",
  "api_key.delete": "吊销 API 密钥",
  "api_key.revoke": "吊销 API 密钥",
};

export function localizeOkfType(type: string): string {
  const mapped = OKF_TYPE_LABELS[type.trim().toLowerCase()];
  return mapped ?? type;
}

export function localizeSourceType(type: string): string {
  return SOURCE_TYPE_LABELS[type.trim().toLowerCase()] ?? type;
}

export function localizeSourceStatus(status: string): string {
  return SOURCE_STATUS_LABELS[status.trim().toLowerCase()] ?? status;
}

export function localizeAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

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

export function isSafeUrl(href: string): boolean {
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

let activeTocSlugs = new Map<string, number>();
let activeTocItems: MarkdownTocItem[] = [];

const tocRenderer = new Renderer();
tocRenderer.heading = function ({ tokens, depth }) {
  const html = this.parser.parseInline(tokens);
  const plain = html.replace(/<[^>]+>/g, "");
  const base = slugifyHeading(plain) || `section-${depth}`;
  const count = activeTocSlugs.get(base) ?? 0;
  activeTocSlugs.set(base, count + 1);
  const slug = count === 0 ? base : `${base}-${count}`;
  if (depth === 2 || depth === 3) {
    activeTocItems.push({
      depth,
      text: decodeHtmlEntities(plain).trim(),
      slug,
    });
  }
  return "";
};

const sharedTocMarked = new Marked({
  gfm: true,
  breaks: false,
  renderer: tocRenderer,
});

export function extractMarkdownToc(markdown: string): MarkdownTocItem[] {
  const body = stripFrontmatter(markdown);
  activeTocSlugs = new Map();
  activeTocItems = [];
  try {
    sharedTocMarked.parse(body, { async: false });
    return activeTocItems;
  } finally {
    activeTocSlugs = new Map();
    activeTocItems = [];
  }
}

export interface RenderMarkdownOptions {
  omitLeadingTitle?: string;
  omitLeadingDescription?: string;
}

function normalizeComparableText(value: string): string {
  return value
    .replace(/[`*_~[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function stripDuplicateLeadingBlocks(
  body: string,
  options?: RenderMarkdownOptions,
): string {
  let working = body.replace(/^\n+/, "");
  if (options?.omitLeadingTitle) {
    const h1Match = /^#\s+([^\n]+)\n*/.exec(working);
    if (
      h1Match &&
      normalizeComparableText(h1Match[1]) ===
        normalizeComparableText(options.omitLeadingTitle)
    ) {
      working = working.slice(h1Match[0].length).replace(/^\n+/, "");
    }
  }
  if (options?.omitLeadingDescription) {
    const firstParaMatch = /^([^\n#>`*-][^\n]*(?:\n[^\n#>`*-][^\n]*)*)\n*/.exec(
      working,
    );
    if (
      firstParaMatch &&
      normalizeComparableText(firstParaMatch[1]) ===
        normalizeComparableText(options.omitLeadingDescription)
    ) {
      working = working.slice(firstParaMatch[0].length).replace(/^\n+/, "");
    }
  }
  return working;
}

let activeHtmlSlugs = new Map<string, number>();

const htmlRenderer = new Renderer();

htmlRenderer.html = ({ text }) => escapeHtml(text);

htmlRenderer.heading = function ({ tokens, depth }) {
  const html = this.parser.parseInline(tokens);
  const plain = html.replace(/<[^>]+>/g, "");
  const base = slugifyHeading(plain) || `section-${depth}`;
  const count = activeHtmlSlugs.get(base) ?? 0;
  activeHtmlSlugs.set(base, count + 1);
  const id = count === 0 ? base : `${base}-${count}`;
  return `<h${depth} id="${escapeHtml(id)}">${html}</h${depth}>\n`;
};

htmlRenderer.link = function ({ href, title, tokens }) {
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

htmlRenderer.image = ({ href, title, text }) => {
  const safeHref = href ?? "";
  if (!isSafeUrl(safeHref)) return escapeHtml(text || "");
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
  return `<img src="${escapeHtml(safeHref)}" alt="${escapeHtml(text || "")}"${titleAttr} loading="lazy" />`;
};

htmlRenderer.code = ({ text, lang }) => {
  const normalizedLang =
    (lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (normalizedLang === "mermaid") {
    return `<div class="md-mermaid-block" data-mermaid-block data-show-source="false"><div class="md-mermaid-header"><span>mermaid</span><span class="md-code-actions"><button type="button" class="md-code-copy" data-toggle-mermaid>查看源码</button><button type="button" class="md-code-copy" data-copy-code>复制</button></span></div><div class="md-mermaid-diagram"></div><pre><code class="language-mermaid">${escapeHtml(text)}</code></pre></div>\n`;
  }
  const langLabel = normalizedLang || "text";
  const langClass = normalizedLang
    ? ` class="language-${escapeHtml(normalizedLang)}"`
    : "";
  return `<div class="md-code-block"><div class="md-code-header"><span>${escapeHtml(langLabel)}</span><button type="button" class="md-code-copy" data-copy-code>复制</button></div><pre><code${langClass}>${escapeHtml(text)}</code></pre></div>\n`;
};

const sharedHtmlMarked = new Marked({
  gfm: true,
  breaks: false,
  renderer: htmlRenderer,
});

export function prepareMarkdownBody(
  markdown: string,
  options?: RenderMarkdownOptions,
): string {
  return stripDuplicateLeadingBlocks(stripFrontmatter(markdown), options);
}

export function renderMarkdownHtml(
  markdown: string,
  options?: RenderMarkdownOptions,
): string {
  const body = prepareMarkdownBody(markdown, options);
  activeHtmlSlugs = new Map();
  try {
    const output = sharedHtmlMarked.parse(body, { async: false });
    return typeof output === "string" ? output : "";
  } finally {
    activeHtmlSlugs = new Map();
  }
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
  if (diffSec < -10) {
    const aheadSec = -diffSec;
    if (aheadSec < 60) return "1 分钟内";
    if (aheadSec < 3600) return `${Math.floor(aheadSec / 60)} 分钟后`;
    if (aheadSec < 86400) return `${Math.floor(aheadSec / 3600)} 小时后`;
    if (aheadSec < 86400 * 30) return `${Math.floor(aheadSec / 86400)} 天后`;
    return new Date(time).toLocaleDateString("zh-CN");
  }
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(time).toLocaleDateString("zh-CN");
}

export interface SourceDisplayInfo {
  id: string;
  name: string;
  filename?: string;
  type: string;
}

export function buildSourceDisplayMap(
  sources: ReadonlyArray<{
    id: string;
    name: string;
    type: string;
    uri?: string;
    config?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  }>,
): Map<string, SourceDisplayInfo> {
  const map = new Map<string, SourceDisplayInfo>();
  for (const src of sources) {
    const metaFilename =
      typeof src.metadata?.filename === "string"
        ? src.metadata.filename
        : typeof src.config?.filename === "string"
          ? src.config.filename
          : undefined;
    const info: SourceDisplayInfo = {
      id: src.id,
      name: src.name,
      filename: metaFilename,
      type: src.type,
    };
    map.set(src.id, info);
    map.set(`doc://${src.id}`, info);
    if (src.uri) map.set(src.uri, info);
  }
  return map;
}

export function formatSourceAnchor(anchor?: string): string | undefined {
  if (!anchor) return undefined;
  const lineRange = /^L(\d+)-L(\d+)$/i.exec(anchor);
  if (lineRange) return `第 ${lineRange[1]}–${lineRange[2]} 行`;
  const singleLine = /^L(\d+)$/i.exec(anchor);
  if (singleLine) return `第 ${singleLine[1]} 行`;
  const pageNum = /^page[-_]?(\d+)$/i.exec(anchor);
  if (pageNum) return `第 ${pageNum[1]} 页`;
  return anchor;
}

export function resolveSourceReference(
  resource: string,
  sourceMap: Map<string, SourceDisplayInfo>,
  fallbackLabel?: string,
): { name: string; detail?: string; sourceId?: string } {
  const hashIdx = resource.indexOf("#");
  const base = hashIdx >= 0 ? resource.slice(0, hashIdx) : resource;
  const anchor = hashIdx >= 0 ? resource.slice(hashIdx + 1) : undefined;
  const detail = formatSourceAnchor(anchor);

  const byBase = sourceMap.get(base);
  if (byBase) {
    return { name: byBase.name, detail, sourceId: byBase.id };
  }

  const docPrefix = /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(base);
  if (docPrefix) {
    const matched = sourceMap.get(docPrefix[1]);
    if (matched) {
      return { name: matched.name, detail, sourceId: matched.id };
    }
    if (fallbackLabel && !fallbackLabel.startsWith("doc://")) {
      return { name: fallbackLabel, detail };
    }
    return { name: "原始参考资料", detail };
  }

  if (fallbackLabel && !fallbackLabel.startsWith("doc://")) {
    return { name: fallbackLabel, detail };
  }

  if (base.startsWith("repo://")) {
    return { name: base.slice("repo://".length), detail };
  }
  if (base.startsWith("web://")) {
    return { name: base.slice("web://".length), detail };
  }
  if (/^https?:\/\//i.test(base)) {
    try {
      const parsed = new URL(base);
      return {
        name: `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`,
        detail,
      };
    } catch {
      return { name: base, detail };
    }
  }

  return { name: base, detail };
}

export function humanizeGenerator(by?: string): string {
  if (!by) return "人工编纂";
  const lower = by.trim().toLowerCase();
  if (!lower || lower === "manual" || lower.includes("human")) {
    return "人工编纂";
  }
  if (lower.includes("template-fallback") || lower.includes("template")) {
    return "标准模板整理";
  }
  if (lower.includes("claude") || lower.includes("agent")) {
    return "AI 智能编译";
  }
  if (lower.includes("compiler") || lower.includes("okf-kb")) {
    return "自动编译引擎";
  }
  return by.replace(/^okf-kb\//i, "");
}

const JOB_STATUS_LABELS: Record<string, string> = {
  pending: "排队中",
  planning: "内容规划",
  generating: "文档合成",
  finalizing: "图谱与索引",
  complete: "已完成",
  failed: "执行失败",
};

export function localizeJobStatus(status: string): string {
  return JOB_STATUS_LABELS[status.trim().toLowerCase()] ?? status;
}

export function localizeJobStep(step?: string, status?: string): string {
  const raw = step?.trim();
  if (!raw) return status ? localizeJobStatus(status) : "";
  const lower = raw.toLowerCase();
  if (lower in JOB_STATUS_LABELS) {
    return JOB_STATUS_LABELS[lower];
  }
  if (lower === "queued" || lower === "pending") return "等待调度";
  if (lower.startsWith("compiled")) {
    const countMatch = /(\d+)/.exec(raw);
    return countMatch ? `已生成 ${countMatch[1]} 篇知识文档` : "文档编译完成";
  }
  if (lower.includes("indexing") || lower.includes("index")) {
    return "更新检索索引与图谱";
  }
  if (lower.includes("planning")) return "规划知识目录结构";
  if (lower.includes("generating")) return "合成结构化文档";
  if (lower.includes("verifying") || lower.includes("verify")) {
    return "校验文档溯源声明";
  }
  return raw;
}

export function formatCompactCharCount(chars: number): string {
  if (!Number.isFinite(chars) || chars <= 0) return "0 字";
  if (chars < 1000) return `${Math.round(chars)} 字`;
  if (chars < 10000) return `${(chars / 1000).toFixed(1)}k 字`;
  return `${(chars / 1000).toFixed(1)}k 字`;
}
