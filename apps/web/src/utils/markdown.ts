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

const TYPE_COLORS: Record<string, string> = {
  section: "#4A7FF3",
  overview: "#3782FF",
  "orientation-guide": "#3782FF",
  reference: "#00C352",
  guide: "#10B981",
  concept: "#7C3AED",
  architecture: "#256FE8",
  tutorial: "#F59E0B",
  runbook: "#D92D20",
  api: "#0EA5E9",
};
const OKF_TYPES: Record<string, string> = {
  "orientation-guide": "导览指南",
  "attested computation": "可核验计算",
  "raw-source": "原始资料",
  "source-summary": "资料摘要",
  entity: "实体",
  synthesis: "综合分析",
  pattern: "实践模式",
  overview: "总览文档",
  concept: "概念文档",
  reference: "参考文档",
  section: "目录索引",
  guide: "操作指南",
  scenario: "业务场景",
  architecture: "架构设计",
  runbook: "运维手册",
  tutorial: "上手教程",
  api: "接口文档",
};
const SRC_TYPES: Record<string, string> = {
  upload: "本地上传",
  git: "代码仓库",
  url: "网页抓取",
  github: "GitHub",
  gitlab: "GitLab",
  feishu: "飞书文档",
  lark: "Lark 文档",
  notion: "Notion",
};
const SRC_STATUS: Record<string, string> = {
  ready: "已就绪",
  pending: "处理中",
  syncing: "同步中",
  error: "异常",
};
const JOB_STATUS: Record<string, string> = {
  pending: "排队中",
  planning: "内容规划",
  generating: "文档合成",
  finalizing: "图谱与索引",
  complete: "已完成",
  failed: "执行失败",
};
const lookup = (m: Record<string, string>) => (v: string) =>
  m[v.trim().toLowerCase()] ?? v;
export const localizeOkfType = lookup(OKF_TYPES);
export const localizeSourceType = lookup(SRC_TYPES);
export function evidenceOrigin(resource?: string) {
  if (!resource) return "OKF 文档";
  const scheme = resource.match(/^([a-z]+):\/\//iu)?.[1]?.toLowerCase();
  if (!scheme || scheme === "doc") return "原始文档";
  if (scheme === "repo") return SRC_TYPES.git;
  return localizeSourceType(scheme);
}
export const localizeSourceStatus = lookup(SRC_STATUS);
export const localizeJobStatus = lookup(JOB_STATUS);

export function colorForType(
  type: string,
  allTypes?: readonly string[],
): string {
  const known = TYPE_COLORS[type.toLowerCase()];
  if (known) return known;
  const idx = allTypes?.indexOf(type) ?? -1;
  if (idx >= 0) return OKF_TYPE_PALETTE[idx % OKF_TYPE_PALETTE.length];
  let h = 0;
  for (let i = 0; i < type.length; i += 1)
    h = (h * 31 + type.charCodeAt(i)) >>> 0;
  return OKF_TYPE_PALETTE[h % OKF_TYPE_PALETTE.length];
}

export function hexToRgba(hex: string, alpha: number): string {
  const c = hex.replace("#", "");
  if (c.length !== 6) return hex;
  return `rgba(${Number.parseInt(c.slice(0, 2), 16)}, ${Number.parseInt(c.slice(2, 4), 16)}, ${Number.parseInt(c.slice(4, 6), 16)}, ${alpha})`;
}

export function stripFrontmatter(md: string): string {
  const norm = md.replace(/\r\n/g, "\n");
  if (!norm.startsWith("---\n") && norm !== "---") return norm;
  const end = norm.indexOf("\n---", 3);
  if (end === -1) return norm;
  const after = norm.indexOf("\n", end + 4);
  return after === -1 ? "" : norm.slice(after + 1).replace(/^\n+/, "");
}

export const slugifyHeading = (text: string) =>
  text
    .toLowerCase()
    .trim()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

export const isSafeUrl = (href: string) => {
  const t = href.trim().toLowerCase();
  return Boolean(t && !/^(?:javascript|vbscript|data):/.test(t));
};

export interface MarkdownTocItem {
  depth: 2 | 3;
  text: string;
  slug: string;
}
export interface RenderMarkdownOptions {
  omitLeadingTitle?: string;
  omitLeadingDescription?: string;
}
export interface SourceDisplayInfo {
  id: string;
  name: string;
  filename?: string;
  type: string;
}

const normCmp = (v: string) =>
  v
    .replace(/[`*_~[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export function prepareMarkdownBody(
  md: string,
  opts?: RenderMarkdownOptions,
): string {
  let out = stripFrontmatter(md).replace(/^\n+/, "");
  const drop = (re: RegExp, target?: string) => {
    if (!target) return;
    const m = re.exec(out);
    if (m && normCmp(m[1]) === normCmp(target))
      out = out.slice(m[0].length).replace(/^\n+/, "");
  };
  drop(/^#\s+([^\n]+)\n*/, opts?.omitLeadingTitle);
  drop(
    /^([^\n#>`*-][^\n]*(?:\n[^\n#>`*-][^\n]*)*)\n*/,
    opts?.omitLeadingDescription,
  );
  return out;
}

export const isRawPath = (path: string) => /^\/?raw\//i.test(path);

export const normalizeWikiPath = (p: string) =>
  p.replace(/^\/+/, "").replace(/\/+/g, "/");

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
  const norm = normalizeWikiPath(currentPath);
  const base = norm.includes("/") ? norm.split("/").slice(0, -1) : [];
  const res: string[] = [];
  for (const seg of decoded.startsWith("/")
    ? decoded.slice(1).split("/")
    : [...base, ...decoded.split("/")]) {
    if (!seg || seg === ".") continue;
    if (seg === "..") res.pop();
    else res.push(seg);
  }
  let joined = res.join("/");
  if (joined && !joined.endsWith(".md")) joined = `${joined}.md`;
  return { path: joined || norm, section };
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return "从未";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diff = Math.floor((Date.now() - t) / 1000);
  const future = diff < -10;
  const sec = future ? -diff : diff;
  if (sec < 60) return future ? "1 分钟内" : "刚刚";
  const suf = future ? "后" : "前";
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟${suf}`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时${suf}`;
  if (sec < 86400 * 30) return `${Math.floor(sec / 86400)} 天${suf}`;
  return new Date(t).toLocaleDateString("zh-CN");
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
) {
  const map = new Map<string, SourceDisplayInfo>();
  for (const s of sources) {
    const filename =
      typeof s.metadata?.filename === "string"
        ? s.metadata.filename
        : typeof s.config?.filename === "string"
          ? s.config.filename
          : undefined;
    const info: SourceDisplayInfo = {
      id: s.id,
      name: s.name,
      filename,
      type: s.type,
    };
    map.set(s.id, info);
    map.set(`doc://${s.id}`, info);
    if (s.uri) map.set(s.uri, info);
  }
  return map;
}

export function formatSourceAnchor(a?: string): string | undefined {
  if (!a) return undefined;
  const r = /^L(\d+)-L(\d+)$/i.exec(a);
  if (r) return `第 ${r[1]}–${r[2]} 行`;
  const l = /^L(\d+)$/i.exec(a);
  if (l) return `第 ${l[1]} 行`;
  const p = /^page[-_]?(\d+)$/i.exec(a);
  return p ? `第 ${p[1]} 页` : a;
}

export function resolveSourceReference(
  resource: string,
  sourceMap: Map<string, SourceDisplayInfo>,
  fallback?: string,
): { name: string; detail?: string; sourceId?: string } {
  const hi = resource.indexOf("#");
  const base = hi >= 0 ? resource.slice(0, hi) : resource;
  const detail = formatSourceAnchor(
    hi >= 0 ? resource.slice(hi + 1) : undefined,
  );
  if (isRawPath(base))
    return {
      name: fallback || base.split("/").pop() || base,
      detail,
      sourceId: normalizeWikiPath(base),
    };
  const byBase = sourceMap.get(base);
  if (byBase) return { name: byBase.name, detail, sourceId: byBase.id };
  const doc = /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(base);
  if (doc) {
    const m = sourceMap.get(doc[1]);
    if (m) return { name: m.name, detail, sourceId: m.id };
    return {
      name:
        fallback && !fallback.startsWith("doc://") ? fallback : "原始参考资料",
      detail,
    };
  }
  if (fallback && !fallback.startsWith("doc://"))
    return { name: fallback, detail };
  if (base.startsWith("repo://")) return { name: base.slice(7), detail };
  if (base.startsWith("web://")) return { name: base.slice(6), detail };
  if (/^https?:\/\//i.test(base)) {
    try {
      const u = new URL(base);
      return {
        name: `${u.host}${u.pathname === "/" ? "" : u.pathname}`,
        detail,
      };
    } catch {
      return { name: base, detail };
    }
  }
  return { name: base, detail };
}

export function humanizeGenerator(by?: string): string {
  const l = by?.trim().toLowerCase() ?? "";
  if (!l || l === "manual" || l.includes("human")) return "人工编纂";
  if (l.includes("template")) return "标准模板整理";
  if (l.includes("claude") || l.includes("agent")) return "AI 智能编译";
  if (l.includes("compiler") || l.includes("okf-kb")) return "自动编译引擎";
  return (by ?? "").replace(/^okf-kb\//i, "");
}

export function localizeJobStep(step?: string, status?: string): string {
  const raw = step?.trim();
  if (!raw) return status ? localizeJobStatus(status) : "";
  const l = raw.toLowerCase();
  if (l in JOB_STATUS) return JOB_STATUS[l];
  if (l === "queued" || l === "pending") return "等待调度";
  if (l.startsWith("compiled")) {
    const n = /(\d+)/.exec(raw)?.[1];
    return n ? `已生成 ${n} 篇知识文档` : "文档编译完成";
  }
  if (l.includes("index")) return "更新检索索引与图谱";
  if (l.includes("planning")) return "规划知识目录结构";
  if (l.includes("generating")) return "合成结构化文档";
  if (l.includes("verify")) return "校验文档溯源声明";
  return raw;
}

export const formatCompactCharCount = (n: number) =>
  !Number.isFinite(n) || n <= 0
    ? "0 字"
    : n < 1000
      ? `${Math.round(n)} 字`
      : `${(n / 1000).toFixed(1)}k 字`;
