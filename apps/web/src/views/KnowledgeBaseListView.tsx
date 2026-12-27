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
import { Badge } from "@/components/ui/badge";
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
type ViewMode = "grid" | "list";

const STORAGE_VIEW_MODE_KEY = "okf_kb_list_view_mode_v1";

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
    return window.localStorage.getItem(STORAGE_VIEW_MODE_KEY) === "list"
      ? "list"
      : "grid";
  } catch {
    return "grid";
  }
}

function ModeIcon({
  mode,
  size = "sm",
}: {
  mode: KnowledgeBaseMode;
  size?: "sm" | "md";
}) {
  const box = size === "md" ? "size-9 rounded-xl" : "size-8 rounded-lg";
  const iconSize = size === "md" ? 17 : 15;
  if (mode === "docs") {
    return (
      <div
        className={cn(
          "flex shrink-0 items-center justify-center bg-[#F1F5F9] text-[#475569]",
          box,
        )}
      >
        <FileText size={iconSize} aria-hidden="true" />
      </div>
    );
  }
  if (mode === "code") {
    return (
      <div
        className={cn(
          "flex shrink-0 items-center justify-center bg-[#E6F0FF] text-[#256FE8]",
          box,
        )}
      >
        <Code2 size={iconSize} aria-hidden="true" />
      </div>
    );
  }
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center bg-[#E6F0FF] text-[#256FE8]",
        box,
      )}
    >
      <Layers size={iconSize} aria-hidden="true" />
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
        err instanceof Error ? err.message : "加载项目知识库总览失败",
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
      onNotify(`已触发「${kb.name}」OKF v0.3 编译任务`, "success");
      await loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "触发编译失败", "error");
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
      a.download = `${kb.slug || kb.id}-okf-v${bundle.okfVersion}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify(
        `已导出「${kb.name}」OKF 包（共 ${bundle.files.length} 个文件）`,
        "success",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "导出 OKF 包失败", "error");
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

  const summary = overview?.summary ?? {
    kbCount: kbs.length,
    totalSources: 0,
    totalPages: 0,
    totalClaimIssues: 0,
    memberCount: 0,
    apiKeyCount: 0,
  };

  const emptyFilterLabel =
    keyword.trim() || (modeFilter === "all" ? "" : MODE_LABELS[modeFilter]);

  const renderKbMenu = (kb: KbWithStats, triggerClassName?: string) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`更多操作 ${kb.name}`}
        className={triggerClassName}
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "wiki")}>
          <BookOpen size={13} aria-hidden="true" />
          阅读文档
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onEnterKb(kb.id, "ask")}>
          <MessageSquareText size={13} aria-hidden="true" />
          向此库提问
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
          开放接入
        </DropdownMenuItem>
        {canCompileKb && (
          <DropdownMenuItem
            disabled={compilingKbId === kb.id}
            onSelect={() => void handleCompile(kb)}
          >
            <Play size={13} aria-hidden="true" />
            增量编译
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => void handleExport(kb)}>
          <Download size={13} aria-hidden="true" />
          导出 OKF 包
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
        count={summary.kbCount}
        meta={
          workspace ? (
            <span className="text-[12px] text-[#6B7280]">{workspace.name}</span>
          ) : undefined
        }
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
            <InputGroup className="h-8 w-[220px] bg-white max-[640px]:w-full">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="筛选知识库"
                className="h-8 text-[12.5px]"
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
                className="h-8 w-[112px] bg-white text-[12.5px]"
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

            <div className="ml-1 hidden items-center gap-2 font-mono text-[12px] tabular-nums text-[#6B7280] min-[960px]:flex">
              <span>{summary.totalPages} 篇文档</span>
              <span className="text-[#D1D5DB]">·</span>
              <span>{summary.totalSources} 数据源</span>
              <span className="text-[#D1D5DB]">·</span>
              <span
                className={
                  summary.totalClaimIssues > 0
                    ? "font-medium text-[#9A4A00]"
                    : "font-medium text-[#007A33]"
                }
              >
                {summary.totalClaimIssues === 0
                  ? "0 漂移 · 已验证"
                  : `${summary.totalClaimIssues} 项漂移`}
              </span>
            </div>
          </>
        }
        right={
          <SegmentedControl
            aria-label="切换卡片或列表展示"
            value={viewMode}
            onValueChange={(val) => {
              if (val === "grid" || val === "list") setViewMode(val);
            }}
          >
            <SegmentedControlItem value="grid">
              <LayoutGrid size={13} aria-hidden="true" />
              卡片
            </SegmentedControlItem>
            <SegmentedControlItem value="list">
              <List size={13} aria-hidden="true" />
              列表
            </SegmentedControlItem>
          </SegmentedControl>
        }
      />

      <ScrollArea className="min-h-0 flex-1 bg-white">
        {loading && kbs.length === 0 ? (
          viewMode === "grid" ? (
            <div className="grid grid-cols-3 gap-4 px-6 py-5 max-[1160px]:grid-cols-2 max-[720px]:grid-cols-1 max-[860px]:px-4">
              {["g1", "g2", "g3"].map((id) => (
                <div
                  key={id}
                  className="flex flex-col justify-between gap-4 rounded-xl border border-[#EAECEF] bg-white p-4"
                >
                  <div className="flex items-center gap-2.5">
                    <Skeleton className="size-9 rounded-xl" />
                    <div className="flex flex-1 flex-col gap-1.5">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-3 w-24" />
                    </div>
                  </div>
                  <Skeleton className="h-3.5 w-full" />
                  <div className="flex items-center justify-between border-t border-[#F1F2F4] pt-3">
                    <Skeleton className="h-3 w-28" />
                    <Skeleton className="h-3 w-14" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                  <TableHead className="pl-6">知识库名称</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>规模</TableHead>
                  <TableHead>证据状态</TableHead>
                  <TableHead>最近更新</TableHead>
                  <TableHead className="pr-6 text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {["l1", "l2", "l3"].map((id) => (
                  <TableRow key={id}>
                    <TableCell className="pl-6">
                      <div className="flex items-center gap-3">
                        <Skeleton className="size-8 rounded-lg" />
                        <Skeleton className="h-4 w-40" />
                      </div>
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-5 w-14 rounded-full" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-4 w-20" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-4 w-16" />
                    </TableCell>
                    <TableCell>
                      <Skeleton className="h-4 w-16" />
                    </TableCell>
                    <TableCell className="pr-6">
                      <div className="flex justify-end">
                        <Skeleton className="h-6 w-16" />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )
        ) : kbs.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-16 text-center">
            <div className="flex flex-col items-center gap-2.5">
              <div className="flex size-11 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
                <FolderKanban size={22} aria-hidden="true" />
              </div>
              <h2 className="m-0 text-[16px] font-semibold text-[#0F0F10]">
                当前项目尚未建立知识库
              </h2>
              <p className="m-0 max-w-md text-[13px] leading-relaxed text-[#6B7280]">
                {canCreateKb
                  ? "按业务领域创建文档库、代码库或混合知识库，接入多源资料并自动整理为可读可验的 OKF v0.3 知识体系。"
                  : "当前项目暂无知识库，请联系项目管理员或编辑者创建知识库。"}
              </p>
              {canCreateKb && (
                <Button size="sm" className="mt-1.5" onClick={onOpenCreateKb}>
                  <Plus size={14} aria-hidden="true" />
                  创建第一个知识库
                </Button>
              )}
            </div>

            <ol className="m-0 grid w-full max-w-[740px] list-none grid-cols-3 divide-x divide-[#EAECEF] rounded-xl border border-[#EAECEF] bg-[#FAFAFB] p-0 text-left max-[720px]:grid-cols-1 max-[720px]:divide-x-0 max-[720px]:divide-y">
              <li className="flex flex-col gap-1 px-4 py-3.5">
                <span className="font-mono text-[11px] font-semibold text-[#256FE8]">
                  01 · 接入资料
                </span>
                <span className="text-[13px] font-semibold text-[#0F0F10]">
                  本地上传或外部同步
                </span>
                <span className="text-[12px] text-[#6B7280]">
                  上传文档、粘贴 Markdown，或同步 GitHub / GitLab / 飞书
                </span>
              </li>
              <li className="flex flex-col gap-1 px-4 py-3.5">
                <span className="font-mono text-[11px] font-semibold text-[#256FE8]">
                  02 · 编译知识
                </span>
                <span className="text-[13px] font-semibold text-[#0F0F10]">
                  生成 OKF v0.3 文档
                </span>
                <span className="text-[12px] text-[#6B7280]">
                  自动结构化目录、知识图谱与 Grounded Claims 证据链
                </span>
              </li>
              <li className="flex flex-col gap-1 px-4 py-3.5">
                <span className="font-mono text-[11px] font-semibold text-[#256FE8]">
                  03 · 问答与接入
                </span>
                <span className="text-[13px] font-semibold text-[#0F0F10]">
                  智能问答 & MCP / CLI
                </span>
                <span className="text-[12px] text-[#6B7280]">
                  跨库检索推理，或一键连接 Cursor / Claude Code
                </span>
              </li>
            </ol>
          </div>
        ) : filteredKbs.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 px-6 py-14 text-center">
            <p className="m-0 text-[13.5px] font-medium text-[#0F0F10]">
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
                <TableHead className="min-w-[240px] pl-6">知识库名称</TableHead>
                <TableHead className="w-[96px]">类型</TableHead>
                <TableHead className="w-[136px]">规模</TableHead>
                <TableHead className="w-[120px]">证据状态</TableHead>
                <TableHead className="w-[116px]">最近更新</TableHead>
                <TableHead className="w-[136px] pr-6 text-right">
                  操作
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredKbs.map((kb) => {
                const hasDrift = kb.stats.claimIssueCount > 0;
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
                    className="group cursor-pointer border-[#ECEEF2] hover:bg-[#F8FAFC]"
                    onClick={(event) => {
                      if (isInteractiveTarget(event.target)) return;
                      onEnterKb(kb.id, smartDefaultView);
                    }}
                  >
                    <TableCell className="pl-6">
                      <div className="flex min-w-0 items-center gap-3">
                        <ModeIcon mode={kb.mode} />
                        <div className="min-w-0">
                          <Button
                            variant="ghost"
                            className="h-auto max-w-full justify-start p-0 text-[13.5px] font-semibold text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]"
                            onClick={() => onEnterKb(kb.id, smartDefaultView)}
                          >
                            <span className="truncate">{kb.name}</span>
                          </Button>
                          {description && (
                            <div className="max-w-[380px] truncate text-[12px] text-[#6B7280]">
                              {description}
                            </div>
                          )}
                        </div>
                      </div>
                    </TableCell>

                    <TableCell>
                      <Badge variant="secondary">{MODE_LABELS[kb.mode]}</Badge>
                    </TableCell>

                    <TableCell className="font-mono text-[12px] tabular-nums text-[#4B5563]">
                      <span className="font-medium text-[#0F0F10]">
                        {kb.stats.pageCount}
                      </span>{" "}
                      篇 ·{" "}
                      <span className="font-medium text-[#0F0F10]">
                        {kb.stats.sourceCount}
                      </span>{" "}
                      源
                    </TableCell>

                    <TableCell>
                      {hasDrift ? (
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#9A4A00]">
                          <span
                            className="size-1.5 rounded-full bg-[#F59E0B]"
                            aria-hidden="true"
                          />
                          {kb.stats.claimIssueCount} 项漂移
                        </span>
                      ) : kb.stats.pageCount > 0 ? (
                        <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#007A33]">
                          <span
                            className="size-1.5 rounded-full bg-[#00C352]"
                            aria-hidden="true"
                          />
                          已验证
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-[12px] text-[#6B7280]">
                          <span
                            className="size-1.5 rounded-full bg-[#3782FF]"
                            aria-hidden="true"
                          />
                          待编译
                        </span>
                      )}
                    </TableCell>

                    <TableCell className="font-mono text-[12px] tabular-nums text-[#6B7280]">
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
                          className="text-[#1B5FD6] opacity-0 transition-opacity duration-150 hover:bg-[#E6F0FF] group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                          onClick={() => onEnterKb(kb.id, "ask")}
                        >
                          向此库提问
                        </Button>
                        {canWriteSources && (
                          <Button
                            variant="ghost"
                            size="xs"
                            className="text-[#4B5563] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                            onClick={() => onEnterKb(kb.id, "sources")}
                          >
                            资料接入
                          </Button>
                        )}
                        {renderKbMenu(
                          kb,
                          "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100 max-[860px]:opacity-100",
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <div className="grid grid-cols-3 gap-4 px-6 py-5 max-[1160px]:grid-cols-2 max-[720px]:grid-cols-1 max-[860px]:px-4">
            {filteredKbs.map((kb) => {
              const hasDrift = kb.stats.claimIssueCount > 0;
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
                  className="group flex cursor-pointer flex-col justify-between gap-4 rounded-xl border border-[#EAECEF] bg-white p-4 transition-[border-color,background-color] duration-150 hover:border-[#b8d4ff] hover:bg-[#FAFBFD]"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <ModeIcon mode={kb.mode} size="md" />
                        <div className="min-w-0">
                          <Button
                            variant="ghost"
                            className="h-auto max-w-full justify-start p-0 text-[14px] font-semibold text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]"
                            onClick={() => onEnterKb(kb.id, smartDefaultView)}
                          >
                            <span className="truncate">{kb.name}</span>
                          </Button>
                          <div className="mt-0.5 flex items-center gap-2 text-[12px]">
                            <span className="text-[#6B7280]">
                              {MODE_LABELS[kb.mode]}
                            </span>
                            <span className="text-[#D1D5DB]">·</span>
                            {hasDrift ? (
                              <span className="inline-flex items-center gap-1 font-medium text-[#9A4A00]">
                                <span
                                  className="size-1.5 rounded-full bg-[#F59E0B]"
                                  aria-hidden="true"
                                />
                                {kb.stats.claimIssueCount} 项漂移
                              </span>
                            ) : kb.stats.pageCount > 0 ? (
                              <span className="inline-flex items-center gap-1 font-medium text-[#007A33]">
                                <span
                                  className="size-1.5 rounded-full bg-[#00C352]"
                                  aria-hidden="true"
                                />
                                已验证
                              </span>
                            ) : (
                              <span className="text-[#6B7280]">待编译</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div data-stop-card-nav>
                        {renderKbMenu(
                          kb,
                          "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100 max-[860px]:opacity-100",
                        )}
                      </div>
                    </div>

                    {description && (
                      <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[#4B5563]">
                        {description}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[#F1F2F4] pt-3">
                    <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                      {kb.stats.pageCount} 篇文档 · {kb.stats.sourceCount}{" "}
                      数据源
                    </span>
                    <div
                      data-stop-card-nav
                      className="flex items-center gap-1.5"
                    >
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-6 px-2 text-[11.5px] text-[#1B5FD6] opacity-0 transition-opacity duration-150 hover:bg-[#E6F0FF] group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                        onClick={() => onEnterKb(kb.id, "ask")}
                      >
                        向此库提问
                      </Button>
                      {canWriteSources && (
                        <Button
                          variant="ghost"
                          size="xs"
                          className="h-6 px-2 text-[11.5px] text-[#4B5563] opacity-0 transition-opacity duration-150 hover:text-[#0F0F10] group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                          onClick={() => onEnterKb(kb.id, "sources")}
                        >
                          资料接入
                        </Button>
                      )}
                      <span className="font-mono text-[11.5px] tabular-nums text-[#9CA3AF]">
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
            此操作将永久移除「{pendingDeleteKb?.name ?? ""}」下的全部 OKF
            页面、Git 历史、数据源与索引数据，无法恢复。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久删除知识库 ${pendingDeleteKb?.name ?? ""} 及全部 OKF 页面和索引`}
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
