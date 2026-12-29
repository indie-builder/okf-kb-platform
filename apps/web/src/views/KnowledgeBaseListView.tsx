import * as L from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "@/api";
import * as P from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import * as DM from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as SC from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tbl from "@/components/ui/table";
import { usePermissions } from "@/lib/auth-context";
import type { KbSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface KnowledgeBaseListViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  refreshTick: number;
  onOpenCreateKb: () => void;
  onEnterKb: (kbId: string, view?: KbSubView) => void;
  onKbsChanged: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ModeFilter = "all" | T.KnowledgeBaseMode;
type ViewMode = "list" | "grid";

const {
  Table,
  TableBody,
  TableCell: Td,
  TableHead: Th,
  TableHeader,
  TableRow: Tr,
} = Tbl;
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
const COLS = [
  ["知识库", "min-w-[260px] pl-6"],
  ["类型", "w-[88px] whitespace-nowrap"],
  ["文档 / 资料", "w-[116px] whitespace-nowrap text-right"],
  ["状态", "w-[120px] whitespace-nowrap"],
  ["更新时间", "w-[112px] whitespace-nowrap"],
  ["操作", "w-[112px] pr-6 text-right"],
] as const;
const S = {
  ask: "px-2 text-[12px] text-[#1B5FD6] opacity-0 transition-opacity duration-150 hover:bg-[#E6F0FF] group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100",
  name: "h-auto max-w-full justify-start p-0 font-semibold text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]",
  grid: "grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] items-start gap-4 px-6 py-5 max-[860px]:px-4",
  mono: "whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]",
};

const loadView = (): ViewMode => {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
};
const isInteractive = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  !!el.closest(
    'button,a,input,select,textarea,[role="menuitem"],[data-stop-card-nav]',
  );

const ModeIcon = (p: { mode: T.KnowledgeBaseMode; md?: boolean }) => {
  const Icon =
    p.mode === "docs" ? L.FileText : p.mode === "code" ? L.Code2 : L.Layers;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-[#F3F4F6] text-[#4B5563]",
        p.md ? "size-8" : "size-7",
      )}
    >
      <Icon size={p.md ? 15 : 14} aria-hidden />
    </div>
  );
};

const StatusDot = (p: { kb: T.KbWithStats; compact?: boolean }) => {
  const { lastJobStatus: st, claimIssueCount: ci, pageCount: pc } = p.kb.stats;
  const [label, dot, text] =
    st && ACTIVE.has(st)
      ? ["编译中", "bg-[#3782FF]", "font-medium text-[#1B5FD6]"]
      : st === "failed"
        ? ["更新失败", "bg-[#EF4444]", "font-medium text-[#B42318]"]
        : ci > 0
          ? [`${ci} 项待更新`, "bg-[#F59E0B]", "font-medium text-[#9A4A00]"]
          : pc === 0
            ? ["待初始化", "bg-[#3782FF]", "text-[#1B5FD6]"]
            : ["正常", "bg-[#D1D5DB]", "text-[#6B7280]"];
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap text-[12px]",
        p.compact ? "gap-1" : "gap-1.5",
        text,
      )}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
      {label}
    </span>
  );
};

const THEAD = (
  <TableHeader>
    <Tr className="border-b border-[#EAECEF] bg-[#FAFAFB] hover:bg-[#FAFAFB]">
      {COLS.map(([lbl, cls]) => (
        <Th
          key={lbl}
          className={cn("text-[11.5px] font-medium text-[#6B7280]", cls)}
        >
          {lbl}
        </Th>
      ))}
    </Tr>
  </TableHeader>
);

export function KnowledgeBaseListView(p: KnowledgeBaseListViewProps) {
  const { config, workspace, refreshTick, onEnterKb, onKbsChanged, onNotify } =
    p;
  const { hasPermission } = usePermissions(workspace?.id);
  const canCreate = hasPermission("kb:create");
  const canSources =
    hasPermission("source:write") || hasPermission("sync:manage");
  const canCompile = hasPermission("compile:run");
  const canQuality = canCompile || hasPermission("page:write");
  const canDelete = hasPermission("kb:delete");

  const [overview, setOverview] = useState<T.WorkspaceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState("");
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
      setLoading(false);
      return;
    }
    setLoading(true);
    await run(
      async () =>
        setOverview(await api.getWorkspaceOverview(config, workspace.id)),
      "加载知识库列表失败",
    );
    setLoading(false);
  }, [config, workspace, run]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshTick]);

  const kbs = overview?.kbs ?? [];
  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return (overview?.kbs ?? []).filter(
      (kb) =>
        (modeFilter === "all" || kb.mode === modeFilter) &&
        (!q ||
          `${kb.name} ${kb.slug} ${kb.id} ${kb.description ?? ""} ${kb.language}`
            .toLowerCase()
            .includes(q)),
    );
  }, [overview, keyword, modeFilter]);

  const onCompile = async (kb: T.KbWithStats) => {
    setCompilingId(kb.id);
    await run(async () => {
      await api.triggerCompile(config, kb.id, {
        mode: "incremental",
        language: kb.language,
      });
      onNotify(`已触发「${kb.name}」增量更新`, "success");
      await loadOverview();
    }, "触发更新失败");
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
      await loadOverview();
    }, "删除知识库失败");

  const defView = (kb: T.KbWithStats): KbSubView =>
    kb.stats.pageCount > 0 ? "wiki" : canSources ? "sources" : "wiki";
  const askBtn = (kb: T.KbWithStats, h: string) => (
    <Button
      variant="ghost"
      size="xs"
      className={cn(S.ask, h)}
      onClick={() => onEnterKb(kb.id, "ask")}
    >
      问答
    </Button>
  );
  const nameBtn = (kb: T.KbWithStats, target: KbSubView, sz: string) => (
    <Button
      variant="ghost"
      className={cn(S.name, sz)}
      onClick={() => onEnterKb(kb.id, target)}
    >
      <span className="truncate">{kb.name}</span>
    </Button>
  );

  const navSpecs: Array<[boolean, KbSubView, L.LucideIcon, string]> = [
    [true, "wiki", L.BookOpen, "知识文档"],
    [true, "ask", L.MessageSquareText, "智能问答"],
    [canSources, "sources", L.Database, "资料接入"],
    [canQuality, "quality", L.Activity, "更新与质量"],
    [true, "integrations", L.Workflow, "API 与 MCP"],
  ];

  const renderMenu = (kb: T.KbWithStats) => (
    <DM.DropdownMenu>
      <DM.DropdownMenuTrigger
        aria-label={`更多操作 ${kb.name}`}
        className="text-[#9CA3AF] hover:text-[#0F0F10] data-open:text-[#0F0F10]"
      >
        <L.MoreHorizontal size={15} aria-hidden />
      </DM.DropdownMenuTrigger>
      <DM.DropdownMenuContent>
        {navSpecs.map(([show, v, Icon, lbl]) =>
          show ? (
            <DM.DropdownMenuItem key={v} onSelect={() => onEnterKb(kb.id, v)}>
              <Icon size={13} aria-hidden />
              {lbl}
            </DM.DropdownMenuItem>
          ) : null,
        )}
        {canCompile && (
          <DM.DropdownMenuItem
            disabled={compilingId === kb.id}
            onSelect={() => void onCompile(kb)}
          >
            <L.Play size={13} aria-hidden />
            增量更新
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

  let body: React.ReactNode;
  if (loading && kbs.length === 0)
    body =
      viewMode === "list" ? (
        <Table>
          {THEAD}
          <TableBody>
            {[0, 1, 2].map((i) => (
              <Tr key={i} className="border-b border-[#EAECEF]">
                <Td className="pl-6">
                  <div className="flex items-center gap-2.5">
                    <Skeleton className="size-7 rounded-lg" />
                    <Skeleton className="h-4 w-40" />
                  </div>
                </Td>
                {["w-12", "ml-auto w-12", "w-14", "w-16"].map((w) => (
                  <Td key={w}>
                    <Skeleton className={cn("h-3.5", w)} />
                  </Td>
                ))}
                <Td className="pr-6">
                  <Skeleton className="ml-auto size-6 rounded-md" />
                </Td>
              </Tr>
            ))}
          </TableBody>
        </Table>
      ) : (
        <div className={S.grid}>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex flex-col gap-3 rounded-lg border border-[#EAECEF] bg-white p-4"
            >
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-8 rounded-lg" />
                <div className="flex flex-1 flex-col gap-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-24" />
                </div>
              </div>
              <div className="flex items-center justify-between border-t border-[#EAECEF] pt-2.5">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-3 w-14" />
              </div>
            </div>
          ))}
        </div>
      );
  else if (kbs.length === 0)
    body = (
      <div className="flex min-h-[360px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-16 text-center">
        <div className="flex size-10 items-center justify-center rounded-lg border border-[#EAECEF] bg-[#FAFAFB] text-[#6B7280]">
          <L.FolderKanban size={18} aria-hidden />
        </div>
        <h2 className="m-0 mt-1 text-[14px] font-semibold text-[#0F0F10]">
          还没有知识库
        </h2>
        <p className="m-0 max-w-sm text-[13px] text-[#6B7280]">
          {canCreate
            ? "创建知识库，统一管理团队文档、资料与智能问答。"
            : "当前项目暂无知识库，请联系项目管理员创建。"}
        </p>
        {canCreate && (
          <Button size="sm" className="mt-2" onClick={p.onOpenCreateKb}>
            <L.Plus size={14} aria-hidden />
            新建知识库
          </Button>
        )}
      </div>
    );
  else if (filtered.length === 0)
    body = (
      <div className="flex flex-col items-center gap-2.5 px-6 py-16 text-center">
        <p className="m-0 text-[13px] font-medium text-[#0F0F10]">
          未找到匹配「
          {keyword.trim() || (modeFilter === "all" ? "" : MODES[modeFilter])}
          」的知识库
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setKeyword("");
            setModeFilter("all");
          }}
        >
          重置筛选条件
        </Button>
      </div>
    );
  else if (viewMode === "list")
    body = (
      <Table>
        {THEAD}
        <TableBody>
          {filtered.map((kb) => {
            const target = defView(kb);
            const desc = kb.description?.trim();
            return (
              <Tr
                key={kb.id}
                className="group cursor-pointer border-b border-[#EAECEF] hover:bg-[#FAFAFB]"
                onClick={(e) =>
                  !isInteractive(e.target) && onEnterKb(kb.id, target)
                }
              >
                <Td className="pl-6">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ModeIcon mode={kb.mode} />
                    <div className="min-w-0">
                      {nameBtn(kb, target, "text-[13px]")}
                      {desc && (
                        <div className="max-w-[420px] truncate text-[12px] text-[#6B7280]">
                          {desc}
                        </div>
                      )}
                    </div>
                  </div>
                </Td>
                <Td className="whitespace-nowrap text-[12.5px] text-[#6B7280]">
                  {MODES[kb.mode]}
                </Td>
                <Td className={cn(S.mono, "text-right")}>
                  <span className="font-medium text-[#0F0F10]">
                    {kb.stats.pageCount}
                  </span>
                  <span className="mx-1 text-[#D1D5DB]">/</span>
                  <span>{kb.stats.sourceCount}</span>
                </Td>
                <Td className="whitespace-nowrap">
                  <StatusDot kb={kb} />
                </Td>
                <Td className={S.mono}>
                  {formatRelativeTime(kb.stats.lastCompiledAt ?? kb.updatedAt)}
                </Td>
                <Td className="pr-6">
                  <div
                    data-stop-card-nav
                    className="flex items-center justify-end gap-1"
                  >
                    {askBtn(kb, "h-7")}
                    {renderMenu(kb)}
                  </div>
                </Td>
              </Tr>
            );
          })}
        </TableBody>
      </Table>
    );
  else
    body = (
      <div className={S.grid}>
        {filtered.map((kb) => {
          const target = defView(kb);
          const desc = kb.description?.trim();
          return (
            <div
              key={kb.id}
              className="group flex cursor-pointer flex-col gap-3 rounded-lg border border-[#EAECEF] bg-white p-4 transition-[border-color,background-color] duration-150 hover:border-[#D1D5DB] hover:bg-[#FAFAFB]"
              onClick={(e) =>
                !isInteractive(e.target) && onEnterKb(kb.id, target)
              }
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <ModeIcon mode={kb.mode} md />
                  <div className="min-w-0">
                    {nameBtn(kb, target, "text-[13.5px]")}
                    <div className="mt-0.5 flex items-center gap-2 text-[12px]">
                      <span className="whitespace-nowrap text-[#6B7280]">
                        {MODES[kb.mode]}
                      </span>
                      <span className="text-[#D1D5DB]">·</span>
                      <StatusDot kb={kb} compact />
                    </div>
                  </div>
                </div>
                <div data-stop-card-nav>{renderMenu(kb)}</div>
              </div>
              {desc && (
                <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[#6B7280]">
                  {desc}
                </p>
              )}
              <div className="flex items-center justify-between gap-2 border-t border-[#EAECEF] pt-2.5">
                <span className={S.mono}>
                  {kb.stats.pageCount} 篇文档 · {kb.stats.sourceCount} 份资料
                </span>
                <div data-stop-card-nav className="flex items-center gap-1.5">
                  {askBtn(kb, "h-6")}
                  <span className="whitespace-nowrap font-mono text-[11.5px] tabular-nums text-[#9CA3AF]">
                    {formatRelativeTime(
                      kb.stats.lastCompiledAt ?? kb.updatedAt,
                    )}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.FolderKanban size={16} />}
        title="知识库体系"
        count={overview?.summary.kbCount ?? kbs.length}
        meta={workspace ? <span>{workspace.name}</span> : undefined}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadOverview()}
              disabled={loading}
            >
              <L.RefreshCw
                size={13}
                className={loading ? "animate-spin" : ""}
                aria-hidden
              />
              刷新
            </Button>
            {canCreate && (
              <Button size="sm" onClick={p.onOpenCreateKb}>
                <L.Plus size={14} aria-hidden />
                新建知识库
              </Button>
            )}
          </>
        }
      />
      <P.PageToolbar
        left={
          <>
            <InputGroup className="h-7 w-[220px] bg-white max-[640px]:w-full">
              <L.Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden
              />
              <Input
                aria-label="筛选知识库"
                className="text-[12.5px]"
                value={keyword}
                onValueChange={setKeyword}
                placeholder="筛选知识库..."
              />
              <InputClear aria-label="清空知识库筛选">
                <L.X size={11} aria-hidden />
              </InputClear>
            </InputGroup>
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
                className="h-7 w-[108px] bg-white text-[12.5px]"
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
          </>
        }
        right={
          <SC.SegmentedControl
            aria-label="切换列表或卡片展示"
            value={viewMode}
            onValueChange={(v) =>
              (v === "list" || v === "grid") && setViewMode(v)
            }
          >
            <SC.SegmentedControlItem value="list">
              <L.List size={13} aria-hidden />
              列表
            </SC.SegmentedControlItem>
            <SC.SegmentedControlItem value="grid">
              <L.LayoutGrid size={13} aria-hidden />
              卡片
            </SC.SegmentedControlItem>
          </SC.SegmentedControl>
        }
      />
      <ScrollArea className="min-h-0 flex-1 bg-white">{body}</ScrollArea>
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
