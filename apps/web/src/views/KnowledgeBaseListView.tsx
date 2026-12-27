import {
  Activity,
  BookOpen,
  Code2,
  Database,
  Download,
  FileText,
  FolderKanban,
  Layers,
  LayoutGrid,
  List,
  MessageSquareText,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  deleteKb,
  exportOkf,
  getWorkspaceOverview,
  triggerCompile,
} from "@/api";
import {
  PageHeader,
  PageShell,
  PageToolbar,
} from "@/components/layout/PageShell";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { usePermissions } from "@/lib/auth-context";
import type { KbSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  KbWithStats,
  KnowledgeBaseMode,
  Workspace,
  WorkspaceOverview,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface KnowledgeBaseListViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  refreshTick: number;
  onOpenCreateKb: () => void;
  onEnterKb: (kbId: string, view?: KbSubView) => void;
  onKbsChanged: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ModeFilter = "all" | KnowledgeBaseMode;
type ViewMode = "list" | "grid";

const STORAGE_VIEW_MODE_KEY = "okf_kb_list_view_mode_v1";

const ACTIVE_JOB_STATUSES = new Set([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};

const MODE_FILTER_ITEMS: Array<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "hybrid", label: "混合库" },
  { value: "docs", label: "文档库" },
  { value: "code", label: "代码库" },
];

function loadInitialViewMode(): ViewMode {
  try {
    return window.localStorage.getItem(STORAGE_VIEW_MODE_KEY) === "grid"
      ? "grid"
      : "list";
  } catch {
    return "list";
  }
}

function getKbStatus(kb: KbWithStats) {
  if (
    kb.stats.lastJobStatus &&
    ACTIVE_JOB_STATUSES.has(kb.stats.lastJobStatus)
  ) {
    return {
      label: "编译中",
      dotClass: "bg-[#3782FF]",
      textClass: "font-medium text-[#1B5FD6]",
    };
  }
  if (kb.stats.lastJobStatus === "failed") {
    return {
      label: "更新失败",
      dotClass: "bg-[#EF4444]",
      textClass: "font-medium text-[#B42318]",
    };
  }
  if (kb.stats.claimIssueCount > 0) {
    return {
      label: `${kb.stats.claimIssueCount} 项待更新`,
      dotClass: "bg-[#F59E0B]",
      textClass: "font-medium text-[#9A4A00]",
    };
  }
  if (kb.stats.pageCount === 0) {
    return {
      label: "待初始化",
      dotClass: "bg-[#3782FF]",
      textClass: "text-[#1B5FD6]",
    };
  }
  return {
    label: "正常",
    dotClass: "bg-[#D1D5DB]",
    textClass: "text-[#6B7280]",
  };
}

function ModeIcon({
  mode,
  size = "sm",
}: {
  mode: KnowledgeBaseMode;
  size?: "sm" | "md";
}) {
  const box = size === "md" ? "size-8 rounded-lg" : "size-7 rounded-lg";
  const iconSize = size === "md" ? 15 : 14;
  const Icon = mode === "docs" ? FileText : mode === "code" ? Code2 : Layers;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center bg-[#F3F4F6] text-[#4B5563]",
        box,
      )}
    >
      <Icon size={iconSize} aria-hidden="true" />
    </div>
  );
}

function isInteractiveTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    Boolean(
      target.closest(
        'button, a, input, select, textarea, [role="menuitem"], [data-stop-card-nav]',
      ),
    )
  );
}

export function KnowledgeBaseListView({
  config,
  workspace,
  refreshTick,
  onOpenCreateKb,
  onEnterKb,
  onKbsChanged,
  onNotify,
}: KnowledgeBaseListViewProps) {
  const { hasPermission } = usePermissions(workspace?.id);
  const canCreateKb = hasPermission("kb:create");
  const canWriteSources =
    hasPermission("source:write") || hasPermission("sync:manage");
  const canCompileKb = hasPermission("compile:run");
  const canManageQuality = canCompileKb || hasPermission("page:write");
  const canDeleteKb = hasPermission("kb:delete");

  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    loadInitialViewMode(),
  );
  const [compilingKbId, setCompilingKbId] = useState<string | null>(null);
  const [pendingDeleteKb, setPendingDeleteKb] = useState<KbWithStats | null>(
    null,
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_VIEW_MODE_KEY, viewMode);
    } catch {
      return;
    }
  }, [viewMode]);

  const loadOverview = useCallback(async () => {
    if (!workspace) {
      setOverview(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await getWorkspaceOverview(config, workspace.id);
      setOverview(data);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载知识库列表失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, workspace, onNotify]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshTick]);

  const kbs = useMemo<KbWithStats[]>(() => overview?.kbs ?? [], [overview]);

  const filteredKbs = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return kbs.filter((kb) => {
      const modeOk = modeFilter === "all" || kb.mode === modeFilter;
      if (!modeOk) return false;
      if (!q) return true;
      return `${kb.name} ${kb.slug} ${kb.id} ${kb.description ?? ""} ${kb.language}`
        .toLowerCase()
        .includes(q);
    });
  }, [kbs, keyword, modeFilter]);

  const handleCompile = async (kb: KbWithStats) => {
    setCompilingKbId(kb.id);
    try {
      await triggerCompile(config, kb.id, {
        mode: "incremental",
        language: kb.language,
      });
      onNotify(`已触发「${kb.name}」增量更新`, "success");
      await loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "触发更新失败", "error");
    } finally {
      setCompilingKbId(null);
    }
  };

  const handleExport = async (kb: KbWithStats) => {
    try {
      const bundle = await exportOkf(config, kb.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${kb.slug || kb.id}-export.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify(
        `已导出「${kb.name}」知识包（共 ${bundle.files.length} 个文件）`,
        "success",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "导出知识包失败", "error");
    }
  };

  const handleDelete = async (kb: KbWithStats) => {
    try {
      await deleteKb(config, kb.id);
      onNotify(`已删除知识库「${kb.name}」`, "info");
      await onKbsChanged();
      await loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除知识库失败", "error");
    }
  };

  const kbCount = overview?.summary.kbCount ?? kbs.length;

  const emptyFilterLabel =
    keyword.trim() || (modeFilter === "all" ? "" : MODE_LABELS[modeFilter]);

  const renderKbMenu = (kb: KbWithStats) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`更多操作 ${kb.name}`}
        className="text-[#9CA3AF] hover:text-[#0F0F10] data-open:text-[#0F0F10]"
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "wiki")}>
          <BookOpen size={13} aria-hidden="true" />
          知识文档
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "ask")}>
          <MessageSquareText size={13} aria-hidden="true" />
          智能问答
        </DropdownMenuItem>
        {canWriteSources && (
          <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "sources")}>
            <Database size={13} aria-hidden="true" />
            资料接入
          </DropdownMenuItem>
        )}
        {canManageQuality && (
          <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "quality")}>
            <Activity size={13} aria-hidden="true" />
            更新与质量
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "integrations")}>
          <Workflow size={13} aria-hidden="true" />
          API 与 MCP
        </DropdownMenuItem>
        {canCompileKb && (
          <DropdownMenuItem
            disabled={compilingKbId === kb.id}
            onSelect={() => void handleCompile(kb)}
          >
            <Play size={13} aria-hidden="true" />
            增量更新
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => void handleExport(kb)}>
          <Download size={13} aria-hidden="true" />
          导出知识包
        </DropdownMenuItem>
        {canDeleteKb && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              destructive
              onSelect={() => setPendingDeleteKb(kb)}
            >
              <Trash2 size={13} aria-hidden="true" />
              删除知识库
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <PageShell>
      <PageHeader
        icon={<FolderKanban size={16} />}
        title="知识库体系"
        count={kbCount}
        meta={workspace ? <span>{workspace.name}</span> : undefined}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadOverview()}
              disabled={loading}
            >
              <RefreshCw
                size={13}
                className={loading ? "animate-spin" : ""}
                aria-hidden="true"
              />
              刷新
            </Button>
            {canCreateKb && (
              <Button size="sm" onClick={onOpenCreateKb}>
                <Plus size={14} aria-hidden="true" />
                新建知识库
              </Button>
            )}
          </>
        }
      />

      <PageToolbar
        left={
          <>
            <InputGroup className="h-7 w-[220px] bg-white max-[640px]:w-full">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="筛选知识库"
                className="text-[12.5px]"
                value={keyword}
                onValueChange={setKeyword}
                placeholder="筛选知识库..."
              />
              <InputClear aria-label="清空知识库筛选">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Select
              items={MODE_FILTER_ITEMS}
              value={modeFilter}
              onValueChange={(val) => {
                if (
                  val === "all" ||
                  val === "hybrid" ||
                  val === "docs" ||
                  val === "code"
                ) {
                  setModeFilter(val);
                }
              }}
            >
              <SelectTrigger
                aria-label="按知识库类型筛选"
                className="h-7 w-[108px] bg-white text-[12.5px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODE_FILTER_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
        right={
          <SegmentedControl
            aria-label="切换列表或卡片展示"
            value={viewMode}
            onValueChange={(val) => {
              if (val === "list" || val === "grid") setViewMode(val);
            }}
          >
            <SegmentedControlItem value="list">
              <List size={13} aria-hidden="true" />
              列表
            </SegmentedControlItem>
            <SegmentedControlItem value="grid">
              <LayoutGrid size={13} aria-hidden="true" />
              卡片
            </SegmentedControlItem>
          </SegmentedControl>
        }
      />

      <ScrollArea className="min-h-0 flex-1 bg-white">
        {loading && kbs.length === 0 ? (
          viewMode === "list" ? (
            <Table>
              <TableHeader>
                <TableRow className="border-b border-[#EAECEF] bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                  <TableHead className="pl-6 text-[11.5px] font-medium text-[#6B7280]">
                    知识库
                  </TableHead>
                  <TableHead className="text-[11.5px] font-medium text-[#6B7280]">
                    类型
                  </TableHead>
                  <TableHead className="text-right text-[11.5px] font-medium text-[#6B7280]">
                    文档 / 资料
                  </TableHead>
                  <TableHead className="text-[11.5px] font-medium text-[#6B7280]">
                    状态
                  </TableHead>
                  <TableHead className="text-[11.5px] font-medium text-[#6B7280]">
                    更新时间
                  </TableHead>
                  <TableHead className="pr-6 text-right text-[11.5px] font-medium text-[#6B7280]">
                    操作
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {["l1", "l2", "l3"].map((id) => (
                  <TableRow key={id} className="border-b border-[#EAECEF]">
                    <TableCell className="pl-6">
                      <div className="flex items-center gap-2.5">
                        <Skeleton className="size-7 rounded-lg" />
                        <Skeleton className="h-4 w-40" />
                      </div>
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-3.5 w-12" />
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end">
                        <Skeleton className="h-3.5 w-12" />
                      </div>
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-3.5 w-14" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-3.5 w-16" />
                    </TableCell>
                    <TableCell className="pr-6">
                      <div className="flex justify-end">
                        <Skeleton className="size-6 rounded-md" />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] items-start gap-4 px-6 py-5 max-[860px]:px-4">
              {["g1", "g2", "g3"].map((id) => (
                <div
                  key={id}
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
          )
        ) : kbs.length === 0 ? (
          <div className="flex min-h-[360px] flex-1 flex-col items-center justify-center gap-2.5 px-6 py-16 text-center">
            <div className="flex size-10 items-center justify-center rounded-lg border border-[#EAECEF] bg-[#FAFAFB] text-[#6B7280]">
              <FolderKanban size={18} aria-hidden="true" />
            </div>
            <h2 className="m-0 mt-1 text-[14px] font-semibold text-[#0F0F10]">
              还没有知识库
            </h2>
            <p className="m-0 max-w-sm text-[13px] text-[#6B7280]">
              {canCreateKb
                ? "创建知识库，统一管理团队文档、资料与智能问答。"
                : "当前项目暂无知识库，请联系项目管理员创建。"}
            </p>
            {canCreateKb && (
              <Button size="sm" className="mt-2" onClick={onOpenCreateKb}>
                <Plus size={14} aria-hidden="true" />
                新建知识库
              </Button>
            )}
          </div>
        ) : filteredKbs.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 px-6 py-16 text-center">
            <p className="m-0 text-[13px] font-medium text-[#0F0F10]">
              未找到匹配「{emptyFilterLabel}」的知识库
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
        ) : viewMode === "list" ? (
          <Table>
            <TableHeader>
              <TableRow className="border-b border-[#EAECEF] bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                <TableHead className="min-w-[260px] pl-6 text-[11.5px] font-medium text-[#6B7280]">
                  知识库
                </TableHead>
                <TableHead className="w-[88px] whitespace-nowrap text-[11.5px] font-medium text-[#6B7280]">
                  类型
                </TableHead>
                <TableHead className="w-[116px] whitespace-nowrap text-right text-[11.5px] font-medium text-[#6B7280]">
                  文档 / 资料
                </TableHead>
                <TableHead className="w-[120px] whitespace-nowrap text-[11.5px] font-medium text-[#6B7280]">
                  状态
                </TableHead>
                <TableHead className="w-[112px] whitespace-nowrap text-[11.5px] font-medium text-[#6B7280]">
                  更新时间
                </TableHead>
                <TableHead className="w-[112px] pr-6 text-right text-[11.5px] font-medium text-[#6B7280]">
                  操作
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredKbs.map((kb) => {
                const status = getKbStatus(kb);
                const smartDefaultView: KbSubView =
                  kb.stats.pageCount > 0
                    ? "wiki"
                    : canWriteSources
                      ? "sources"
                      : "wiki";
                const description = kb.description?.trim();
                return (
                  <TableRow
                    key={kb.id}
                    className="group cursor-pointer border-b border-[#EAECEF] hover:bg-[#FAFAFB]"
                    onClick={(event) => {
                      if (isInteractiveTarget(event.target)) return;
                      onEnterKb(kb.id, smartDefaultView);
                    }}
                  >
                    <TableCell className="pl-6">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ModeIcon mode={kb.mode} />
                        <div className="min-w-0">
                          <Button
                            variant="ghost"
                            className="h-auto max-w-full justify-start p-0 text-[13px] font-semibold text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]"
                            onClick={() => onEnterKb(kb.id, smartDefaultView)}
                          >
                            <span className="truncate">{kb.name}</span>
                          </Button>
                          {description && (
                            <div className="max-w-[420px] truncate text-[12px] text-[#6B7280]">
                              {description}
                            </div>
                          )}
                        </div>
                      </div>
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-[12.5px] text-[#6B7280]">
                      {MODE_LABELS[kb.mode]}
                    </TableCell>

                    <TableCell className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-[#6B7280]">
                      <span className="font-medium text-[#0F0F10]">
                        {kb.stats.pageCount}
                      </span>
                      <span className="mx-1 text-[#D1D5DB]">/</span>
                      <span>{kb.stats.sourceCount}</span>
                    </TableCell>

                    <TableCell className="whitespace-nowrap">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 text-[12px]",
                          status.textClass,
                        )}
                      >
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            status.dotClass,
                          )}
                          aria-hidden="true"
                        />
                        {status.label}
                      </span>
                    </TableCell>

                    <TableCell className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]">
                      {formatRelativeTime(
                        kb.stats.lastCompiledAt ?? kb.updatedAt,
                      )}
                    </TableCell>

                    <TableCell className="pr-6">
                      <div
                        data-stop-card-nav
                        className="flex items-center justify-end gap-1"
                      >
                        <Button
                          variant="ghost"
                          size="xs"
                          className="h-7 px-2 text-[12px] text-[#1B5FD6] opacity-0 transition-opacity duration-150 hover:bg-[#E6F0FF] group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                          onClick={() => onEnterKb(kb.id, "ask")}
                        >
                          问答
                        </Button>
                        {renderKbMenu(kb)}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] items-start gap-4 px-6 py-5 max-[860px]:px-4">
            {filteredKbs.map((kb) => {
              const status = getKbStatus(kb);
              const smartDefaultView: KbSubView =
                kb.stats.pageCount > 0
                  ? "wiki"
                  : canWriteSources
                    ? "sources"
                    : "wiki";
              const description = kb.description?.trim();
              return (
                <div
                  key={kb.id}
                  onClick={(event) => {
                    if (isInteractiveTarget(event.target)) return;
                    onEnterKb(kb.id, smartDefaultView);
                  }}
                  className="group flex cursor-pointer flex-col gap-3 rounded-lg border border-[#EAECEF] bg-white p-4 transition-[border-color,background-color] duration-150 hover:border-[#D1D5DB] hover:bg-[#FAFAFB]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <ModeIcon mode={kb.mode} size="md" />
                      <div className="min-w-0">
                        <Button
                          variant="ghost"
                          className="h-auto max-w-full justify-start p-0 text-[13.5px] font-semibold text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]"
                          onClick={() => onEnterKb(kb.id, smartDefaultView)}
                        >
                          <span className="truncate">{kb.name}</span>
                        </Button>
                        <div className="mt-0.5 flex items-center gap-2 text-[12px]">
                          <span className="whitespace-nowrap text-[#6B7280]">
                            {MODE_LABELS[kb.mode]}
                          </span>
                          <span className="text-[#D1D5DB]">·</span>
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 whitespace-nowrap",
                              status.textClass,
                            )}
                          >
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                status.dotClass,
                              )}
                              aria-hidden="true"
                            />
                            {status.label}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div data-stop-card-nav>{renderKbMenu(kb)}</div>
                  </div>

                  {description && (
                    <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[#6B7280]">
                      {description}
                    </p>
                  )}

                  <div className="flex items-center justify-between gap-2 border-t border-[#EAECEF] pt-2.5">
                    <span className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]">
                      {kb.stats.pageCount} 篇文档 · {kb.stats.sourceCount}{" "}
                      份资料
                    </span>
                    <div
                      data-stop-card-nav
                      className="flex items-center gap-1.5"
                    >
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-6 px-2 text-[12px] text-[#1B5FD6] opacity-0 transition-opacity duration-150 hover:bg-[#E6F0FF] group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                        onClick={() => onEnterKb(kb.id, "ask")}
                      >
                        问答
                      </Button>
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
        )}
      </ScrollArea>

      <AlertDialog
        open={pendingDeleteKb !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteKb(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            删除知识库「{pendingDeleteKb?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            此操作将永久删除「{pendingDeleteKb?.name ?? ""}
            」内的全部文档、已接入资料与历史版本，无法恢复。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久删除知识库 ${pendingDeleteKb?.name ?? ""}`}
              onClick={() => {
                const target = pendingDeleteKb;
                setPendingDeleteKb(null);
                if (target) void handleDelete(target);
              }}
            >
              确认永久删除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
