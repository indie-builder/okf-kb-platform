import * as L from "lucide-react";
import {
  SearchTrustHint,
  SearchTrustPicker,
} from "@/components/SearchTrustPicker";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import { LibraryMark } from "@/components/BrandEmblem";
import * as P from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import * as DM from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as SC from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import { matchesKb, useWorkspaceSearch } from "@/lib/workspace-search";
import { useAuth, usePermissions } from "@/lib/auth-context";
import { KB_VIEW_LABELS, type KbSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import { highlight, sanitizePlain } from "@/utils/search-text";

interface KnowledgeBaseListViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  refreshTick: number;
  queue: boolean;
  onOpenTasks: () => void;
  onOpenLibrary: () => void;
  onOpenJob: (id: string, jobId: string) => void;
  query: string;
  trust: T.KbSearchTrust;
  onQueryChange: (query: string, trust?: T.KbSearchTrust) => void;
  onOpenPage: (kbId: string, page: string, section?: string) => void;
  onOpenMyRequests: (kbId: string) => void;
  lastRead?: { kbId: string; title: string; page: string };
  onClearLastRead: () => void;
  onOpenMembers: () => void;
  onOpenAccess: () => void;
  onOpenCreateKb: () => void;
  onEnterKb: (kbId: string, view?: KbSubView) => void;
  onKbsChanged: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ModeFilter = "all" | T.KnowledgeBaseMode;
type ViewMode = "list" | "grid";

const VIEW_KEY = "okf_kb_list_view_mode_v1";
const ACTIVE = new Set("pending planning generating finalizing".split(" "));
const MODES: Record<T.KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};
const FILTERS: Array<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  ...(["hybrid", "docs", "code"] as const).map((value) => ({
    value,
    label: MODES[value],
  })),
];
type Task = {
  kb: T.KbWithStats;
  view: KbSubView;
  label: string;
  icon: L.LucideIcon;
  failed?: boolean;
};

const loadView = (): ViewMode => {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
};
export function KnowledgeBaseListView(p: KnowledgeBaseListViewProps) {
  const { config, workspace, refreshTick, onEnterKb, onKbsChanged, onNotify } =
    p;
  const { user, principal } = useAuth();
  const { hasPermission } = usePermissions(workspace?.id);
  const pinKey = `okf-kb.pins.${user?.id ?? principal?.apiKeyId ?? "local"}.${workspace?.id}`;
  const [pinned, setPinned] = useState(() => {
    try {
      return new Set(localStorage.getItem(pinKey)?.split(",").filter(Boolean));
    } catch {
      return new Set<string>();
    }
  });
  const togglePin = (id: string) => {
    const next = new Set(pinned);
    if (pinned.has(id)) next.delete(id);
    else next.add(id);
    setPinned(next);
    try {
      localStorage.setItem(pinKey, [...next].join(","));
    } catch {
      onNotify("浏览器未允许保存偏好，固定顺序仅本次有效。", "info");
    }
  };
  const canCreate = hasPermission("kb:create");
  const canSources =
    hasPermission("source:write") || hasPermission("sync:manage");
  const canCompile = hasPermission("compile:run");
  const canQuality = canCompile || hasPermission("page:write");
  const canDelete = hasPermission("kb:delete");

  const [overview, setOverview] = useState<T.WorkspaceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const query = p.queue ? "" : p.query.trim();
  const firstFaq = useRef<HTMLElement>(null);
  const { search, retry } = useWorkspaceSearch(
    config,
    workspace?.id,
    query,
    p.trust,
  );
  const [showTasks, setShowTasks] = useState(false);
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>(loadView);
  const [compilingId, setCompilingId] = useState<string | null>(null);
  const [delTarget, setDelTarget] = useState<T.KbWithStats | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_KEY, viewMode);
    } catch {
      return;
    }
  }, [viewMode]);

  const run = useCallback(
    async (fn: () => Promise<void>, fb: string) => {
      try {
        await fn();
      } catch (e) {
        onNotify(e instanceof Error ? e.message : fb, "error");
      }
    },
    [onNotify],
  );

  const loadOverview = useCallback(async () => {
    if (!workspace) {
      setOverview(null);
      return;
    }
    setLoading(true);
    try {
      setOverview(await api.getWorkspaceOverview(config, workspace.id));
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, [config, workspace]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshTick]);

  const kbs = overview?.kbs ?? [];
  const recent = p.lastRead;
  const resume =
    recent && kbs.find((k) => k.id === recent.kbId && k.stats.pageCount > 0);
  const filtered = useMemo(() => {
    const matches = (overview?.kbs ?? []).filter((kb) =>
      query
        ? matchesKb(kb, query)
        : modeFilter === "all" || kb.mode === modeFilter,
    );
    return matches.sort(
      (a, b) =>
        Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
        (canQuality
          ? 0
          : Number(!!b.stats.pageCount) - Number(!!a.stats.pageCount)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  }, [overview, query, pinned, canQuality, modeFilter]);

  const canReview = hasPermission("page:write");
  const tasks: Task[] = [];
  for (const kb of kbs) {
    const s = kb.stats;
    if (
      (s.failedConnectionCount || s.partialConnectionCount) &&
      hasPermission("sync:manage")
    )
      tasks.push({
        kb,
        view: "sync",
        label: [
          s.failedConnectionCount &&
            s.failedConnectionCount + " 个连接同步失败",
          s.partialConnectionCount &&
            s.partialConnectionCount + " 个连接未同步完整",
        ]
          .filter(Boolean)
          .join("，"),
        icon: L.Unplug,
        failed: true,
      });
    if (canSources && s.errorSourceCount)
      tasks.push({
        kb,
        view: "sources",
        label: s.errorSourceCount + " 份资料接入失败",
        icon: L.FileWarning,
        failed: true,
      });
    if (canCompile && !ACTIVE.has(s.lastJobStatus ?? "")) {
      if (s.lastJobStatus === "failed")
        tasks.push({
          kb,
          view: "jobs",
          label: "编译失败，查看原因",
          icon: L.CircleAlert,
          failed: true,
        });
      else if (s.pendingSourceCount)
        tasks.push({
          kb,
          view: "jobs",
          label: s.pendingSourceCount + " 份资料待编译",
          icon: L.Hammer,
        });
    }
    if (
      canQuality &&
      (s.claimIssueCount || s.expiredPageCount || s.draftPageCount)
    )
      tasks.push({
        kb,
        view: "quality",
        label: [
          s.claimIssueCount && s.claimIssueCount + " 项依据待核对",
          s.expiredPageCount && s.expiredPageCount + " 篇文档到期",
          s.draftPageCount && s.draftPageCount + " 篇草稿",
        ]
          .filter(Boolean)
          .join("，"),
        icon: L.ListChecks,
      });
    if (canReview && s.scenarioReviewCount)
      tasks.push({
        kb,
        view: "scenarios",
        label: s.scenarioReviewCount + " 个业务场景需复核",
        icon: L.Route,
      });
    if (canReview && s.openProposalCount)
      tasks.push({
        kb,
        view: "review",
        label: s.openProposalCount + " 条提案待审核",
        icon: L.GitPullRequest,
      });
    if (canReview && s.openRequestCount)
      tasks.push({
        kb,
        view: "requests",
        label: s.openRequestCount + " 条知识需求待回复",
        icon: L.MessageCircleQuestion,
      });
    if (canReview && s.openFeedbackCount)
      tasks.push({
        kb,
        view: "feedback",
        label: s.openFeedbackCount + " 条反馈待处理",
        icon: L.MessagesSquare,
      });
  }
  tasks.sort((a, b) => Number(!!b.failed) - Number(!!a.failed));
  const hasJobs = kbs.some((kb) => ACTIVE.has(kb.stats.lastJobStatus ?? ""));
  useEffect(() => {
    if (!hasJobs || loading) return;
    const timer = window.setTimeout(() => void loadOverview(), 5000);
    return () => window.clearTimeout(timer);
  }, [hasJobs, loading, loadOverview]);

  const onCompile = async (kb: T.KbWithStats) => {
    setCompilingId(kb.id);
    await run(async () => {
      const job = await api.triggerCompile(config, kb.id, {
        mode: "incremental",
        language: kb.language,
      });
      onNotify(`已触发「${kb.name}」增量编译`, "success");
      p.onOpenJob(kb.id, job.id);
    }, "触发编译失败");
    setCompilingId(null);
  };

  const onExport = (kb: T.KbWithStats) =>
    run(async () => {
      const b = await api.exportOkf(config, kb.id);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(b, null, 2)], { type: "application/json" }),
      );
      Object.assign(document.createElement("a"), {
        href: url,
        download: `${kb.slug || kb.id}-export.json`,
      }).click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify(
        `已导出「${kb.name}」知识包（共 ${b.files.length} 个文件）`,
        "success",
      );
    }, "导出知识包失败");

  const onDelete = (kb: T.KbWithStats) =>
    run(async () => {
      await api.deleteKb(config, kb.id);
      onNotify(`已删除知识库「${kb.name}」`, "info");
      await onKbsChanged();
    }, "删除知识库失败");

  const navSpecs: Array<[boolean, KbSubView, L.LucideIcon]> = [
    [true, "search", L.Search],
    [true, "requests", L.MessageCircleQuestion],
    [true, "ask", L.MessageSquareText],
    [true, "integrations", L.PlugZap],
    [true, "sources", L.Database],
    [hasPermission("sync:manage"), "sync", L.Cable],
    [hasPermission("kb:update"), "settings", L.Settings],
  ];

  const renderMenu = (kb: T.KbWithStats) => (
    <DM.DropdownMenu>
      <DM.DropdownMenuTrigger
        aria-label={`更多操作 ${kb.name}`}
        className="size-8 rounded-lg text-[#6B7280] hover:bg-[#F1F2F4] hover:text-[#0F0F10] data-open:text-[#0F0F10]"
      >
        <L.MoreHorizontal size={15} aria-hidden />
      </DM.DropdownMenuTrigger>
      <DM.DropdownMenuContent className="w-48">
        <DM.DropdownMenuItem onSelect={() => togglePin(kb.id)}>
          {pinned.has(kb.id) ? (
            <L.PinOff size={14} aria-hidden />
          ) : (
            <L.Pin size={14} aria-hidden />
          )}
          {pinned.has(kb.id) ? "取消置顶" : "在本机置顶"}
        </DM.DropdownMenuItem>
        <DM.DropdownMenuSeparator />
        {navSpecs.map(([show, v, Icon]) =>
          show ? (
            <DM.DropdownMenuItem key={v} onSelect={() => onEnterKb(kb.id, v)}>
              <Icon size={13} aria-hidden />
              {KB_VIEW_LABELS[v]}
            </DM.DropdownMenuItem>
          ) : null,
        )}
        {canCompile && kb.stats.sourceCount > 0 && (
          <DM.DropdownMenuItem
            disabled={
              compilingId === kb.id || ACTIVE.has(kb.stats.lastJobStatus ?? "")
            }
            onSelect={() => void onCompile(kb)}
          >
            <L.Play size={13} aria-hidden />
            增量编译
          </DM.DropdownMenuItem>
        )}
        <DM.DropdownMenuItem onSelect={() => void onExport(kb)}>
          <L.Download size={13} aria-hidden />
          导出知识包
        </DM.DropdownMenuItem>
        {canDelete && (
          <>
            <DM.DropdownMenuSeparator />
            <DM.DropdownMenuItem destructive onSelect={() => setDelTarget(kb)}>
              <L.Trash2 size={13} aria-hidden />
              删除知识库
            </DM.DropdownMenuItem>
          </>
        )}
      </DM.DropdownMenuContent>
    </DM.DropdownMenu>
  );

  const list = viewMode === "list" || Boolean(query);
  let body: React.ReactNode;
  if (!overview && loading)
    body = (
      <P.PageLoading
        variant={p.queue ? "list" : "cards"}
        label={p.queue ? "正在加载工作区待办" : "正在加载知识库"}
      />
    );
  else if (!overview)
    body = (
      <P.PageState
        title="知识库列表加载失败"
        description="请检查网络后重试。"
        retry={() => void loadOverview()}
      />
    );
  else if (kbs.length === 0)
    body = (
      <P.PageState
        className="min-h-[360px]"
        icon={<L.Library size={21} />}
        title="还没有知识库"
        description={
          canCreate
            ? "从飞书或 GitLab 同步资料，也可以导入已有的 OKF 知识包。"
            : "请联系工作区管理员创建知识库。"
        }
      >
        {canCreate && (
          <Button
            size="sm"
            className="h-9 px-3.5 text-sm"
            onClick={p.onOpenCreateKb}
          >
            <L.Plus size={15} aria-hidden />
            新建知识库
          </Button>
        )}
      </P.PageState>
    );
  else if (!filtered.length)
    body = !query && (
      <div className="flex flex-col items-center gap-3 border-t border-[#EAECEF] py-12 text-sm text-[#4B5563]">
        当前类型下没有知识库
        <Button
          variant="outline"
          size="sm"
          onClick={() => setModeFilter("all")}
        >
          查看所有类型
        </Button>
      </div>
    );
  else
    body = (
      <div
        className={cn(
          "@container",
          list
            ? "divide-y divide-[#EAECEF] border-y border-[#EAECEF]"
            : "grid grid-cols-[repeat(auto-fill,minmax(min(100%,292px),1fr))] gap-4",
        )}
      >
        {filtered.map((kb) => {
          const { pageCount, sourceCount, lastJobStatus, pendingSourceCount } =
            kb.stats;
          const active = canCompile && ACTIVE.has(lastJobStatus ?? "");
          const target =
            active ||
            (canCompile &&
              !pageCount &&
              (pendingSourceCount || lastJobStatus === "failed"))
              ? "jobs"
              : !pageCount && sourceCount
                ? "sources"
                : !pageCount && hasPermission("sync:manage")
                  ? "sync"
                  : "wiki";
          const action = active
            ? "查看进度"
            : target === "jobs"
              ? "查看编译"
              : target === "sync"
                ? "配置同步"
                : target === "sources"
                  ? "查看资料"
                  : pageCount
                    ? "阅读"
                    : canReview
                      ? "添加内容"
                      : "打开";
          const isPinned = pinned.has(kb.id);
          return (
            <article
              key={kb.id}
              className={cn(
                "group relative flex min-w-0 flex-col gap-3 transition-[border-color,box-shadow,background-color] duration-150 focus-within:bg-[#FAFCFF]",
                list
                  ? "py-4 hover:bg-[#FAFBFD] @min-[580px]:flex-row @min-[580px]:items-center"
                  : "rounded-[12px] border border-[#DFE5ED] bg-white p-4 shadow-[0_2px_3px_rgb(24_45_76/0.025)] hover:border-[#AEC4E3] hover:shadow-[0_3px_10px_rgb(24_45_76/0.065)] @min-[720px]:px-5 @min-[720px]:pt-5",
              )}
            >
              <div
                className={cn(
                  "flex min-w-0 items-start gap-3",
                  list && "flex-1",
                )}
              >
                <LibraryMark mode={kb.mode} size={list ? 36 : 44} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      title={kb.name}
                      className="min-w-0 cursor-pointer truncate text-left text-base leading-6 font-semibold text-[#182438] after:absolute after:inset-0 after:rounded-[12px] group-hover:text-[#1B5FD6] focus-visible:after:outline-2 focus-visible:after:outline-ring"
                      onClick={() =>
                        onEnterKb(kb.id, pageCount ? "wiki" : target)
                      }
                    >
                      {kb.name}
                    </button>
                    {isPinned && (
                      <span className="shrink-0 text-[#48628B]" title="已置顶">
                        <L.Pin size={13} aria-label="已置顶" />
                      </span>
                    )}
                    {list && (
                      <span className="shrink-0 text-xs text-[#657185]">
                        {MODES[kb.mode]}
                      </span>
                    )}
                  </div>
                  {!list && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[#637183]">
                      <span>{MODES[kb.mode]}</span>
                      <span className="max-[360px]:hidden" aria-hidden>
                        ·
                      </span>
                      <time
                        className="max-[360px]:hidden"
                        title={new Date(kb.updatedAt).toLocaleString()}
                        dateTime={kb.updatedAt}
                      >
                        {formatRelativeTime(kb.updatedAt)}更新
                      </time>
                    </div>
                  )}
                  {list && kb.description && (
                    <p
                      className="m-0 mt-0.5 min-w-0 line-clamp-2 wrap-anywhere text-[13px] text-[#4B5563]"
                      title={kb.description}
                    >
                      {kb.description}
                    </p>
                  )}
                  {list && (
                    <div className="mt-1.5 flex flex-wrap gap-x-2 text-xs tabular-nums text-[#667085]">
                      <span>
                        {pageCount ? pageCount + " 篇文档" : "暂无文档"}
                      </span>
                      {!!sourceCount && <span>{sourceCount} 份资料</span>}
                      <time dateTime={kb.updatedAt}>
                        {formatRelativeTime(kb.updatedAt)}更新
                      </time>
                    </div>
                  )}
                </div>
                <div className="relative flex shrink-0 items-center gap-0.5">
                  {!!pageCount && (
                    <Button
                      variant="ghost"
                      size="icon"
                      title="接入智能体"
                      aria-label={`接入智能体 ${kb.name}`}
                      className="text-[#5B687C]"
                      onClick={() => onEnterKb(kb.id, "integrations")}
                    >
                      <L.PlugZap size={16} aria-hidden />
                    </Button>
                  )}
                  {renderMenu(kb)}
                </div>
              </div>
              {!list && kb.description && (
                <p
                  className="m-0 mb-1 min-w-0 line-clamp-2 wrap-anywhere text-sm leading-relaxed text-[#46576F]"
                  title={kb.description}
                >
                  {kb.description}
                </p>
              )}
              <div
                className={cn(
                  "relative flex flex-wrap items-center gap-2",
                  list
                    ? "justify-end @max-[579px]:ml-[52px]"
                    : "mt-auto justify-between border-t border-[#EBEEF2] pt-2.5",
                )}
              >
                <div
                  className={
                    list
                      ? "contents"
                      : "flex min-w-0 flex-1 flex-col items-start gap-0.5"
                  }
                >
                  {!list && (
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-[#5F6B7B]">
                      <span className="inline-flex items-center gap-1">
                        <L.BookOpen size={14} aria-hidden />
                        {pageCount ? pageCount + " 篇文档" : "暂无文档"}
                      </span>
                      {!!sourceCount && (
                        <button
                          type="button"
                          className="inline-flex min-h-7 cursor-pointer items-center gap-1 hover:text-[#1B5FD6] hover:underline"
                          onClick={() => onEnterKb(kb.id, "sources")}
                        >
                          <L.Database size={13} aria-hidden />
                          {sourceCount} 份资料
                        </button>
                      )}
                    </div>
                  )}
                  {!!kb.stats.myRequestCount && (
                    <Button
                      size="xs"
                      variant="link"
                      aria-label={`${kb.name}，我的需求，${kb.stats.myAnsweredCount} / ${kb.stats.myRequestCount} 已回复`}
                      className="h-7 gap-1 px-0 tabular-nums text-[#245AB2]"
                      onClick={() => p.onOpenMyRequests(kb.id)}
                    >
                      <L.MessageCircleQuestion size={13} aria-hidden />
                      我的需求 · {kb.stats.myAnsweredCount}/
                      {kb.stats.myRequestCount} 已回复
                    </Button>
                  )}
                </div>
                <Button
                  size="xs"
                  variant={list ? "outline" : "ghost"}
                  className={cn(
                    "h-8 text-[13px]",
                    list
                      ? "px-3"
                      : "gap-1 px-1 text-[#1B5FD6] hover:bg-[#EDF4FF] hover:text-[#134DB1]",
                  )}
                  onClick={() => onEnterKb(kb.id, target)}
                >
                  {active && (
                    <L.Loader2 size={13} className="animate-spin" aria-hidden />
                  )}
                  {action}
                  {!list && !active && <L.ArrowRight size={13} aria-hidden />}
                </Button>
              </div>
            </article>
          );
        })}
      </div>
    );

  if (p.queue) {
    const needle = p.query.trim().toLowerCase();
    const visible = tasks.filter((t) =>
      [t.kb.name, t.label, KB_VIEW_LABELS[t.view]].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
    const sections = [
      { title: "需要排查", items: visible.filter((t) => t.failed) },
      {
        title: "资料与编译",
        items: visible.filter((t) => !t.failed && t.view === "jobs"),
      },
      {
        title: "内容维护",
        items: visible.filter((t) => !t.failed && t.view !== "jobs"),
      },
    ];
    return (
      <P.PageShell>
        <P.PageHeader
          icon={<L.Inbox size={18} />}
          title="工作区待办"
          meta={workspace?.name}
          actions={
            <Button
              size="icon"
              variant="ghost"
              aria-label="刷新待办"
              disabled={loading}
              onClick={() => void loadOverview()}
            >
              <L.RefreshCw
                className={loading ? "animate-spin" : ""}
                size={15}
              />
            </Button>
          }
        />
        {!overview ? (
          body
        ) : (
          <>
            <ScrollArea className="min-h-0 flex-1">
              <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-8 px-8 py-8 max-[720px]:gap-6 max-[720px]:px-4 max-[720px]:py-5">
                {(!!tasks.length || needle) && (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div
                      className="text-sm tabular-nums text-[#526179]"
                      aria-live="polite"
                    >
                      <strong className="text-[#162539]">
                        {new Set(visible.map((t) => t.kb.id)).size} 个知识库
                      </strong>{" "}
                      · {visible.length} 组待办
                    </div>
                    <InputGroup className="h-9 w-[300px] max-[620px]:w-full">
                      <L.Search
                        aria-hidden
                        size={15}
                        className="text-[#607087]"
                      />
                      <Input
                        value={p.query}
                        onValueChange={(q) => p.onQueryChange(q)}
                        aria-label="筛选工作区待办"
                        placeholder="搜索知识库或待办事项"
                      />
                      <InputClear aria-label="清空待办筛选">
                        <L.X size={14} />
                      </InputClear>
                    </InputGroup>
                  </div>
                )}
                {!visible.length && (
                  <P.PageState
                    className="min-h-72"
                    icon={
                      needle ? (
                        <L.Search size={20} />
                      ) : (
                        <L.CheckCheck size={20} />
                      )
                    }
                    title={needle ? "没有匹配的待办" : "当前没有待办"}
                    description={
                      needle
                        ? "可以按库名、知识需求、提案或编译查找。"
                        : "待编译的资料、待审提案和需要回复的问题会显示在这里。"
                    }
                  >
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={
                        needle ? () => p.onQueryChange("") : p.onOpenLibrary
                      }
                    >
                      {needle ? "清空筛选" : "返回知识库"}
                    </Button>
                  </P.PageState>
                )}
                {sections
                  .filter((s) => s.items.length)
                  .map((s) => (
                    <section key={s.title}>
                      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-[#172539]">
                        {s.title}
                        <span className="text-[13px] font-normal tabular-nums text-[#66758B]">
                          {s.items.length}
                        </span>
                      </h2>
                      <div className="divide-y divide-[#E8EDF3] border-y border-[#E1E7EF]">
                        {s.items.map(
                          ({ kb, view, icon: Icon, label, failed }) => (
                            <Button
                              key={kb.id + view}
                              variant="ghost"
                              className="group grid h-auto w-full grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_auto] items-center gap-x-5 gap-y-2 rounded-none px-2 py-4 text-left text-sm hover:bg-[#F7FAFF] max-[620px]:grid-cols-[minmax(0,1fr)_auto] max-[620px]:gap-x-2"
                              onClick={() => onEnterKb(kb.id, view)}
                            >
                              <span
                                className={cn(
                                  "flex min-w-0 items-center gap-3 whitespace-normal font-medium tabular-nums",
                                  failed ? "text-[#B42318]" : "text-[#18263C]",
                                )}
                              >
                                <Icon
                                  aria-hidden
                                  size={17}
                                  className={cn(!failed && "text-[#50688A]")}
                                />
                                {label}
                              </span>
                              <span className="flex min-w-0 items-center gap-2 text-[13px] font-normal text-[#53647D] max-[620px]:col-start-1 max-[620px]:row-start-2 max-[620px]:pl-7">
                                <LibraryMark mode={kb.mode} size={19} />
                                <span className="truncate" title={kb.name}>
                                  {kb.name}
                                </span>
                              </span>
                              <span className="flex items-center gap-1 text-[13px] text-[#1B5FD6] max-[620px]:col-start-2 max-[620px]:row-span-2 max-[620px]:row-start-1">
                                {KB_VIEW_LABELS[view]}
                                <L.ArrowUpRight size={14} aria-hidden />
                              </span>
                            </Button>
                          ),
                        )}
                      </div>
                    </section>
                  ))}
              </div>
            </ScrollArea>
            {unavailable && (
              <div
                role="alert"
                className="flex shrink-0 items-center justify-between gap-3 border-t border-[#FCD99B] bg-[#FFF7E6] px-6 py-2 text-[13px] text-[#884709] max-[720px]:px-4"
              >
                <span className="min-w-0">
                  待办刷新失败，上方保留上次的结果。
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  className="shrink-0 bg-white"
                  onClick={() => void loadOverview()}
                >
                  重试
                </Button>
              </div>
            )}
          </>
        )}
      </P.PageShell>
    );
  }

  const taskList = (
    <div className="divide-y divide-[#E9EDF4] border-t border-[#E5EAF0]">
      {tasks.map(({ kb, label, view, icon: Icon, failed }) => (
        <Button
          key={kb.id + view}
          variant="ghost"
          className="h-auto w-full justify-start gap-3 rounded-none px-1 py-4 text-left whitespace-normal hover:bg-[#F7F9FC]"
          onClick={() => onEnterKb(kb.id, view)}
        >
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-full",
              failed
                ? "bg-[#FEF3F2] text-[#B42318]"
                : view === "jobs"
                  ? "bg-[#E4F4F1] text-[#166C62]"
                  : view === "review"
                    ? "bg-[#F0EDFC] text-[#6653A8]"
                    : "bg-[#EDF3FE] text-[#285DAC]",
            )}
          >
            <Icon size={16} aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span
              className={cn(
                "text-sm font-medium tabular-nums text-[#263549]",
                failed && "text-[#B42318]",
              )}
            >
              {label}
            </span>
            <span
              className="truncate text-xs font-normal text-[#6B7280]"
              title={kb.name}
            >
              {kb.name}
            </span>
          </span>
          <L.ChevronRight className="text-[#8893A4]" size={15} aria-hidden />
        </Button>
      ))}
    </div>
  );
  return (
    <P.PageShell>
      <P.PageHeader
        title={workspace?.name ?? "知识库"}
        meta={
          overview &&
          hasPermission("member:manage") && (
            <Button
              variant="ghost"
              size="xs"
              className="tabular-nums text-[#4B5563]"
              onClick={p.onOpenMembers}
            >
              <L.Users size={14} aria-hidden />
              {overview.summary.memberCount} 名成员
            </Button>
          )
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="刷新知识库列表"
              onClick={() => void onKbsChanged()}
              disabled={loading}
            >
              <L.RefreshCw
                size={14}
                className={loading ? "animate-spin" : ""}
                aria-hidden
              />
            </Button>
            {canCreate && kbs.length > 0 && (
              <Button
                size="sm"
                className="h-9 px-3.5 text-sm"
                onClick={p.onOpenCreateKb}
              >
                <L.Plus size={15} aria-hidden />
                新建知识库
              </Button>
            )}
          </>
        }
      />
      {!overview ? (
        body
      ) : (
        <ScrollArea className="@container min-h-0 flex-1 bg-white">
          <div className="mx-auto flex w-full max-w-[1392px] flex-col gap-6 px-4 py-5 @min-[720px]:gap-8 @min-[720px]:px-8 @min-[720px]:py-8">
            {kbs.length > 0 && (
              <InputGroup className="h-12 w-full min-w-0 gap-2.5 rounded-[10px] border-[#D8E0EB] bg-[#F6F8FB] px-3.5 focus-within:bg-white">
                <L.Search
                  size={17}
                  className="shrink-0 text-[#667085]"
                  aria-hidden
                />
                <Input
                  value={p.query}
                  onValueChange={(q) => p.onQueryChange(q)}
                  id="workspace-search"
                  aria-label="搜索工作区内的知识库和文档"
                  className="text-[14px] placeholder:text-[#6B7280]"
                  placeholder="搜索知识库、文档和章节"
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") p.onQueryChange("");
                    if (e.key !== "Enter" || !query) return;
                    const hit = search?.hits[0];
                    if (filtered[0]) onEnterKb(filtered[0].id, "wiki");
                    else if (hit && !hit.page.startsWith("faq/"))
                      p.onOpenPage(hit.kbId, hit.page, hit.section);
                    else if (hit) {
                      firstFaq.current?.focus();
                      firstFaq.current?.click();
                    }
                  }}
                />
                {!query && (
                  <kbd
                    aria-hidden
                    className="hidden shrink-0 rounded border border-[#D8DFE8] bg-white px-1.5 py-0.5 text-xs text-[#5F6B7B] md:inline"
                  >
                    {/Mac|iPhone|iPad/.test(navigator.platform)
                      ? "⌘ K"
                      : "Ctrl K"}
                  </kbd>
                )}
                <InputClear aria-label="清空搜索">
                  <L.X size={14} aria-hidden />
                </InputClear>
              </InputGroup>
            )}
            <div className="flex min-w-0 flex-col gap-5 @min-[980px]:flex-row @min-[980px]:items-start @min-[980px]:gap-9">
              {tasks.length > 0 && !query && (
                <aside className="order-first min-w-0 @min-[980px]:order-last @min-[980px]:w-[274px] @min-[1150px]:w-[306px]">
                  <h2 className="mb-4 hidden h-8 items-center gap-2 text-[18px] font-semibold @min-[980px]:flex">
                    工作区待办{" "}
                    <span className="rounded-md bg-[#EEF3FB] px-1.5 py-0.5 text-xs font-medium tabular-nums text-[#436395]">
                      {tasks.length}
                    </span>
                    <Button
                      variant="link"
                      size="xs"
                      className="ml-auto pr-0 text-[13px]"
                      onClick={p.onOpenTasks}
                    >
                      查看全部
                      <L.ArrowUpRight size={13} aria-hidden />
                    </Button>
                  </h2>
                  <Button
                    variant="ghost"
                    className="w-full justify-start gap-2 bg-[#F5F7FA] px-3 tabular-nums @min-[980px]:hidden"
                    aria-expanded={showTasks}
                    onClick={() => setShowTasks(!showTasks)}
                  >
                    <L.Inbox size={16} aria-hidden />
                    工作区待办 {tasks.length}
                    <L.ChevronDown
                      size={14}
                      className={cn("ml-auto", showTasks && "rotate-180")}
                      aria-hidden
                    />
                  </Button>
                  <div
                    className={cn(!showTasks && "hidden @min-[980px]:block")}
                  >
                    <div className="max-h-[48vh] overflow-y-auto">
                      {taskList}
                    </div>
                    <Button
                      variant="link"
                      className="w-full @min-[980px]:hidden"
                      size="sm"
                      onClick={p.onOpenTasks}
                    >
                      查看全部待办
                    </Button>
                  </div>
                </aside>
              )}
              {(!query || filtered.length > 0) && (
                <section className="min-w-0 flex-1">
                  {kbs.length > 0 && (
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-baseline gap-2.5">
                        <h2 className="text-[18px] font-semibold tracking-tight">
                          {query ? "匹配的知识库" : "知识库"}
                        </h2>
                        <span className="text-[13px] tabular-nums text-[#6B7280]">
                          {filtered.length} 个
                          {!query && overview && (
                            <span className="max-[520px]:hidden">
                              {" "}
                              ·{" "}
                              {filtered.reduce(
                                (n, kb) => n + kb.stats.pageCount,
                                0,
                              )}{" "}
                              篇文档
                            </span>
                          )}
                        </span>
                      </div>
                      {!query && (
                        <div className="flex items-center gap-2">
                          <Sel.Select
                            items={FILTERS}
                            value={modeFilter}
                            onValueChange={(v) =>
                              (v === "all" ||
                                v === "hybrid" ||
                                v === "docs" ||
                                v === "code") &&
                              setModeFilter(v)
                            }
                          >
                            <Sel.SelectTrigger
                              aria-label="按知识库类型筛选"
                              className="h-8 w-[104px] bg-white text-[12.5px]"
                            >
                              <Sel.SelectValue />
                            </Sel.SelectTrigger>
                            <Sel.SelectContent>
                              {FILTERS.map((i) => (
                                <Sel.SelectItem key={i.value} value={i.value}>
                                  {i.label}
                                </Sel.SelectItem>
                              ))}
                            </Sel.SelectContent>
                          </Sel.Select>
                          <SC.SegmentedControl
                            aria-label="切换列表或卡片展示"
                            value={viewMode}
                            onValueChange={(v) =>
                              (v === "list" || v === "grid") && setViewMode(v)
                            }
                          >
                            <SC.SegmentedControlItem
                              value="grid"
                              aria-label="卡片"
                              className="h-7 px-2"
                              title="卡片视图"
                            >
                              <L.LayoutGrid size={13} aria-hidden />
                            </SC.SegmentedControlItem>
                            <SC.SegmentedControlItem
                              value="list"
                              aria-label="列表"
                              className="h-7 px-2"
                              title="列表视图"
                            >
                              <L.List size={13} aria-hidden />
                            </SC.SegmentedControlItem>
                          </SC.SegmentedControl>
                        </div>
                      )}
                    </div>
                  )}
                  {body}
                </section>
              )}
            </div>
            {query && (
              <section aria-live="polite" className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">文档结果</h2>
                  {!!search?.hits.length && (
                    <span className="text-[13px] tabular-nums text-[#5F6B7B]">
                      按相关度显示 {search.hits.length} 条
                    </span>
                  )}
                  <div className="ml-auto">
                    <SearchTrustPicker
                      value={p.trust}
                      onChange={(trust) => p.onQueryChange(query, trust)}
                    />
                  </div>
                </div>
                <SearchTrustHint value={p.trust} />
                {!search ? (
                  <Skeleton className="h-12" />
                ) : search.error ? (
                  <P.PageState
                    title="暂时无法检索文档"
                    description="请检查网络连接后重试。"
                    retry={retry}
                  />
                ) : !search.hits.length ? (
                  <div className="flex flex-wrap items-center gap-3 py-4 text-sm text-[#6B7280]">
                    <span>未找到相关文档，可缩短关键词或换用同义词。</span>
                    {!!kbs.length && (
                      <KnowledgeRequestButton
                        config={config}
                        kbs={kbs}
                        initial={p.query}
                        onNotify={onNotify}
                        onCreated={p.onOpenMyRequests}
                      />
                    )}
                    <Button
                      size="xs"
                      variant="link"
                      onClick={() => p.onQueryChange("")}
                    >
                      清空搜索
                    </Button>
                  </div>
                ) : (
                  <div className="divide-y divide-[#EAECEF] border-y border-[#EAECEF]">
                    {search.hits.map((hit, i) =>
                      hit.page.startsWith("faq/") ? (
                        <details
                          className="py-4 text-sm"
                          key={hit.kbId + hit.page}
                        >
                          <summary
                            ref={i === 0 ? firstFaq : undefined}
                            className="cursor-pointer font-medium text-[#1B5FD6]"
                          >
                            {hit.kbName} · 常见问题 · {hit.title}
                          </summary>
                          <p className="mt-2 whitespace-pre-wrap leading-relaxed">
                            {hit.content}
                          </p>
                          {hit.sources?.[0] && (
                            <Button
                              variant="link"
                              size="xs"
                              className="px-0"
                              onClick={() =>
                                p.onOpenPage(hit.kbId, hit.sources![0], "")
                              }
                            >
                              查看依据
                            </Button>
                          )}
                        </details>
                      ) : (
                        <Button
                          variant="ghost"
                          key={[hit.kbId, hit.page, hit.section].join("/")}
                          onClick={() =>
                            p.onOpenPage(hit.kbId, hit.page, hit.section)
                          }
                          className="h-auto w-full flex-col items-stretch gap-1.5 rounded-none px-1 py-4 text-left whitespace-normal hover:bg-[#FAFBFD]"
                        >
                          <span
                            className="truncate text-xs font-normal text-[#6B7280]"
                            title={`${hit.kbName ?? kbs.find((kb) => kb.id === hit.kbId)?.name ?? ""} / ${hit.page}`}
                          >
                            {hit.kbName ??
                              kbs.find((kb) => kb.id === hit.kbId)?.name}{" "}
                            / {hit.page}
                          </span>
                          <span className="line-clamp-2 wrap-anywhere text-[15px] font-semibold text-[#1B5FD6]">
                            {hit.title}
                            {hit.heading &&
                              hit.heading !== hit.title &&
                              " · " + hit.heading}
                          </span>
                          <span className="line-clamp-2 text-[13px] leading-relaxed font-normal text-[#4B5563]">
                            {hit.isStale && (
                              <span className="mr-2 font-medium text-[#9A4A00]">
                                需要重新核验
                              </span>
                            )}
                            {hit.status === "deprecated" && (
                              <span className="mr-2 font-medium text-[#9A4A00]">
                                已弃用
                              </span>
                            )}
                            {highlight(sanitizePlain(hit.content), query)}
                          </span>
                        </Button>
                      ),
                    )}
                  </div>
                )}
              </section>
            )}
          </div>
        </ScrollArea>
      )}
      {!query && resume && recent && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#EAECEF] bg-[#FAFBFD] px-6 py-2 text-[13px] max-[720px]:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <L.History
              size={15}
              className="shrink-0 text-[#62718A]"
              aria-hidden
            />
            <span className="shrink-0 text-[#57687E]">继续阅读</span>
            <Button
              variant="link"
              size="sm"
              title={`${resume.name} / ${recent.title}`}
              className="min-w-0 justify-start gap-2 px-0"
              onClick={() => p.onOpenPage(recent.kbId, recent.page)}
            >
              <span className="truncate text-[#4D617B] max-[540px]:hidden">
                {resume.name} /
              </span>
              <span className="truncate">{recent.title}</span>
            </Button>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            className="shrink-0"
            aria-label="清除本次阅读记录"
            onClick={p.onClearLastRead}
          >
            <L.X size={13} aria-hidden />
          </Button>
        </div>
      )}
      {unavailable && overview && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-t border-[#FCD99B] bg-[#FFF7E6] px-6 py-2 text-[13px] text-[#884709] max-[720px]:px-4"
        >
          <span className="min-w-0">刷新失败，当前显示上次加载的数据。</span>
          <Button
            size="xs"
            variant="outline"
            className="shrink-0 bg-white"
            onClick={() => void loadOverview()}
          >
            重试
          </Button>
        </div>
      )}
      <AD.AlertDialog
        open={delTarget !== null}
        onOpenChange={(o) => !o && setDelTarget(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>
            删除知识库「{delTarget?.name ?? ""}」？
          </AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            此操作将永久删除「{delTarget?.name ?? ""}
            」内的全部文档、已接入资料与历史版本，无法恢复。
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose>取消</AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久删除知识库 ${delTarget?.name ?? ""}`}
              onClick={() => {
                const t = delTarget;
                setDelTarget(null);
                if (t) void onDelete(t);
              }}
            >
              确认永久删除
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </P.PageShell>
  );
}
