import * as L from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type {
  ConnectorPluginCategory,
  ExternalSyncConnection,
  PaginationMeta,
} from "@/types";

type Opt<T extends string = string> = { value: T; label: string };
const ps = (s: string) => s.split(",").map((x) => x.split("|"));
const toOpts = <T extends string>(s: string): Opt<T>[] =>
  ps(s).map(([value, label]) => ({ value: value as T, label }));
const toMap = <K extends string>(s: string) =>
  Object.fromEntries(ps(s)) as Record<K, string>;

export const SCHEDULE_PRESETS = toOpts(
  "manual|仅手动,every:15m|每 15 分钟,every:1h|每小时,every:6h|每 6 小时,every:24h|每天",
);
export const LIST_BOX =
  "divide-y divide-border-subtle overflow-hidden rounded-[10px] border border-border-subtle bg-surface";

const CONNECTOR_LABELS: Record<string, string> = {
  github: "GitHub 代码仓",
  gitlab: "GitLab 仓库",
  feishu: "飞书知识库",
  lark: "Lark 知识库",
  "web-crawl": "网页抓取",
};

const BRAND: Record<string, [string, string | L.LucideIcon]> = {
  github: [
    "bg-foreground font-mono text-[12px] font-bold text-primary-foreground",
    "GH",
  ],
  gitlab: [
    "border border-warn-border bg-warn-bg font-mono text-[12px] font-bold text-warn",
    "GL",
  ],
  feishu: [
    "border border-accent-border bg-accent text-[13px] font-bold text-accent-foreground",
    "飞",
  ],
  lark: [
    "border border-accent-border bg-accent text-accent-foreground",
    L.BookOpen,
  ],
  "web-crawl": [
    "border border-accent-border bg-accent text-accent-foreground",
    L.Globe,
  ],
};

const RUN_ST = toMap<string>(
  "success|成功,partial|部分同步,failed|失败,running|执行中,canceled|已取消",
);
const TRIG = toMap<string>(
  "manual|手动触发,schedule|定时调度,scheduled|定时调度,webhook|事件触发",
);
const ICONS = {
  git: L.GitBranch,
  docs: L.FileText,
  "cloud-drive": L.Cloud,
  custom: L.Plug,
} as const;
const STATUS = ps(
  "bg-[var(--brand-blue)]|text-accent-foreground|同步中,bg-err-dot|text-err|同步异常,bg-muted-foreground|text-muted-foreground|已暂停,bg-ok-dot|text-ok|已启用,bg-warn-dot|text-warn|部分同步",
).map(([dot, text, label]) => ({ dot, text, label }));
const EMB = "flex size-9 shrink-0 items-center justify-center rounded-[8px]";
const ERR =
  "flex items-start gap-2 rounded-[10px] border border-err-border bg-err-bg px-3 py-2 text-[12px] text-err";

export const ic = (C: L.LucideIcon, sz = 12, cls?: string) => (
  <C size={sz} className={cls} aria-hidden="true" />
);
export const errMessage = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;
export const localizeSyncRunStatus = (s: string) =>
  RUN_ST[s.toLowerCase()] ?? s;
export const localizeSyncTrigger = (t: string) => TRIG[t.toLowerCase()] ?? t;
export const asString = (v: unknown) => (typeof v === "string" ? v.trim() : "");
export const getConnectorLabel = (type: string) =>
  CONNECTOR_LABELS[type] ?? type;
export const formatScheduleLabel = (s: string | null) =>
  !s
    ? "仅手动"
    : (SCHEDULE_PRESETS.find((p) => p.value === s)?.label ?? `Cron: ${s}`);
export const getConnectionStatusMeta = (
  c: ExternalSyncConnection,
  run = false,
) =>
  STATUS[
    run || c.lastSyncStatus === "running"
      ? 0
      : c.status === "error" || c.lastSyncStatus === "failed"
        ? 1
        : c.status === "paused"
          ? 2
          : c.lastSyncStatus === "partial"
            ? 4
            : 3
  ];

export function PlatformBrandEmblem(p: {
  pluginId: string;
  category?: ConnectorPluginCategory;
}) {
  const b = BRAND[p.pluginId];
  return (
    <span
      className={cn(
        EMB,
        b?.[0] ?? "border border-border-subtle bg-surface-subtle/60",
      )}
    >
      {b
        ? typeof b[1] === "string"
          ? b[1]
          : ic(b[1], 16)
        : ic(ICONS[p.category ?? "custom"], 16, "text-accent-foreground")}
    </span>
  );
}

export const asStringList = (v: unknown): string[] =>
  (Array.isArray(v)
    ? v.filter((i): i is string => typeof i === "string")
    : typeof v === "string"
      ? v.split(/[\n,]+/)
      : []
  )
    .map((s) => s.trim())
    .filter(Boolean);

export function summarizeConnectionTarget(conn: ExternalSyncConnection) {
  const s = conn.configSummary;
  if (conn.type === "web-crawl") {
    const hosts = asStringList(s.allowedHosts);
    const hostSummary =
      hosts.length > 3
        ? `${hosts.slice(0, 3).join(", ")} 等 ${hosts.length} 个域名`
        : hosts.join(", ");
    const seedCount = typeof s.seedCount === "number" ? s.seedCount : null;
    const maxDepth = typeof s.maxDepth === "number" ? s.maxDepth : null;
    const maxPages = typeof s.maxPages === "number" ? s.maxPages : null;
    return [
      hostSummary,
      seedCount !== null ? `${seedCount} 个种子页` : "",
      maxDepth !== null ? `深度 ≤ ${maxDepth}` : "",
      maxPages !== null ? `上限 ${maxPages} 页` : "",
    ].filter(Boolean);
  }
  const [o, r, p] = [asString(s.owner), asString(s.repo), s.projectId];
  const out = [
    o && r ? `${o}/${r}` : r,
    typeof p === "string" || typeof p === "number" ? `项目 ${p}` : "",
    asString(s.branch) && `@${asString(s.branch)}`,
    asString(s.spaceId) && `知识空间 ${asString(s.spaceId)}`,
    asStringList(s.wikiNodeTokens).length > 0 &&
      `限定 ${asStringList(s.wikiNodeTokens).length} 个节点`,
    asString(s.folderToken) && `文件夹 ${asString(s.folderToken)}`,
    asStringList(s.documentIds).length > 0 &&
      `另选 ${asStringList(s.documentIds).length} 篇文档`,
    ...asStringList(s.pathPrefixes),
    asString(s.baseUrl),
  ].filter((value): value is string => Boolean(value));
  return out.length
    ? out
    : Object.entries(s)
        .filter(
          ([k]) =>
            k !== "hasToken" &&
            k !== "hasAppSecret" &&
            k !== "hasWebhookSecret",
        )
        .flatMap(([k, v]) =>
          typeof v === "string" && v.trim()
            ? [`${k}: ${v}`]
            : Array.isArray(v) && v.length
              ? [`${k}: ${v.length} 项`]
              : [],
        )
        .slice(0, 3);
}

export function extractLastSyncCounts(s: Record<string, unknown> | null) {
  if (!s) return null;
  const n = (a: string, b: string) =>
    typeof s[a] === "number" ? s[a] : typeof s[b] === "number" ? s[b] : null;
  const [a, u, d] = [
    n("itemsAdded", "added"),
    n("itemsUpdated", "updated"),
    n("itemsDeleted", "deleted"),
  ];
  return a === null && u === null && d === null
    ? null
    : { added: a ?? 0, updated: u ?? 0, deleted: d ?? 0 };
}

export function formatTruncationReason(s: Record<string, unknown> | null) {
  const reason = asString(s?.truncationReason);
  if (s?.truncated !== true && !reason) return null;
  if (reason === "page_budget")
    return "抓取页数已达上限（page_budget），已暂停同步删除和自动编译。可调高 maxPages 后重新同步。";
  if (reason === "transient_failure")
    return "部分远端页面抓取失败或超时（transient_failure），已暂停同步删除和自动编译。下次同步将重试核对。";
  return reason
    ? `远端清单不完整（${reason}），已暂停同步删除和自动编译。下次同步会重新核对全部资料。`
    : "远端清单不完整，已暂停同步删除和自动编译。下次同步会重新核对全部资料。";
}

export const errBox = (msg: string, cls?: string) => (
  <div className={cn(ERR, cls)}>
    {ic(L.AlertTriangle, 13, "mt-0.5 shrink-0")}
    <span className="min-w-0 break-words [overflow-wrap:anywhere]">{msg}</span>
  </div>
);
export const xbtn = (c: ReactNode, fn: () => void, dis?: boolean) => (
  <Button
    variant="outline"
    size="xs"
    className="h-8 shrink-0 bg-surface"
    disabled={dis}
    onClick={fn}
  >
    {c}
  </Button>
);

export const pagBar = (
  pg: PaginationMeta | undefined,
  aria: string,
  fn: (p: number) => void,
  cls?: string,
) =>
  !pg || pg.totalPages <= 1 ? null : (
    <nav
      aria-label={aria}
      className={cn(
        "flex items-center justify-between gap-2 text-[12px] text-muted-foreground",
        cls,
      )}
    >
      <span className="font-mono tabular-nums">
        第 {pg.page} / {pg.totalPages} 页 · 共 {pg.total} 条
      </span>
      <span className="flex gap-1.5">
        {xbtn("上一页", () => fn(pg.page - 1), pg.page <= 1)}
        {xbtn("下一页", () => fn(pg.page + 1), pg.page >= pg.totalPages)}
      </span>
    </nav>
  );
