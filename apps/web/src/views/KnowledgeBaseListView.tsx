import {
  BookOpen,
  Code2,
  Download,
  FileText,
  FolderKanban,
  Layers,
  LayoutGrid,
  List,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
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
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { KbDetailTab } from "@/lib/router";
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
  sidebarToggle?: React.ReactNode;
  onOpenCreateKb: () => void;
  onEnterKb: (kbId: string, tab?: KbDetailTab) => void;
  onKbsChanged: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ModeFilter = "all" | KnowledgeBaseMode;
type ViewMode = "list" | "grid";

const MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "hybrid",
  docs: "docs",
  code: "code",
};

function ModeIcon({ mode }: { mode: KnowledgeBaseMode }) {
  if (mode === "code") {
    return <Code2 size={14} className="text-[#3782FF]" aria-hidden="true" />;
  }
  if (mode === "docs") {
    return <FileText size={14} className="text-[#00C352]" aria-hidden="true" />;
  }
  return <Layers size={14} className="text-[#3782FF]" aria-hidden="true" />;
}

export function KnowledgeBaseListView({
  config,
  workspace,
  refreshTick,
  sidebarToggle,
  onOpenCreateKb,
  onEnterKb,
  onKbsChanged,
  onNotify,
}: KnowledgeBaseListViewProps) {
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [compilingKbId, setCompilingKbId] = useState<string | null>(null);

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
      URL.revokeObjectURL(url);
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

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
      <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
        <div className="flex min-w-0 items-center gap-2">
          {sidebarToggle}
          <span className="truncate text-[13px] text-muted-foreground max-[640px]:hidden">
            {workspace?.name ?? "默认项目"}
          </span>
          <span className="text-xs text-muted-foreground max-[640px]:hidden">
            /
          </span>
          <h1 className="m-0 truncate text-[13px] font-semibold text-foreground">
            知识库体系
          </h1>
          {workspace && (
            <code className="rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground max-[720px]:hidden">
              {workspace.id}
            </code>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <SegmentedControl
            aria-label="切换列表或卡片视图"
            value={viewMode}
            onValueChange={(val) => {
              if (val === "list" || val === "grid") setViewMode(val);
            }}
          >
            <SegmentedControlItem value="list">
              <List size={12} aria-hidden="true" />
              列表
            </SegmentedControlItem>
            <SegmentedControlItem value="grid">
              <LayoutGrid size={12} aria-hidden="true" />
              卡片
            </SegmentedControlItem>
          </SegmentedControl>

          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void loadOverview()}
            disabled={loading}
            aria-label="刷新知识库总览"
          >
            <RefreshCw
              size={13}
              className={loading ? "animate-spin" : ""}
              aria-hidden="true"
            />
          </Button>

          <Tooltip>
            <TooltipTrigger
              render={
                <Button size="xs" className="px-2.5" onClick={onOpenCreateKb}>
                  <Plus size={13} aria-hidden="true" />
                  新建知识库
                </Button>
              }
            />
            <TooltipContent>
              <span className="inline-flex items-center gap-1.5">
                <span>创建知识库</span>
                <kbd className="rounded border border-[#3E3E3F] bg-[#1C1C1D] px-1 font-mono text-[10px]">
                  C
                </kbd>
              </span>
            </TooltipContent>
          </Tooltip>
        </div>
      </header>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-border bg-[#FAFAFB] px-4 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-muted-foreground">
          <span>
            <strong className="font-semibold text-foreground">
              {summary.kbCount}
            </strong>{" "}
            知识库
          </span>
          <span>·</span>
          <span>
            <strong className="font-semibold text-foreground">
              {summary.totalPages}
            </strong>{" "}
            可读文档
          </span>
          <span>·</span>
          <span>
            <strong className="font-semibold text-foreground">
              {summary.totalSources}
            </strong>{" "}
            数据源
          </span>
          <span>·</span>
          <span
            className={cn(
              "font-medium",
              summary.totalClaimIssues > 0
                ? "text-[#9A4A00]"
                : "text-[#007A33]",
            )}
          >
            {summary.totalClaimIssues} Claims 漂移
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <InputGroup className="h-7 w-52 max-[640px]:w-full">
            <Search
              size={12}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="筛选知识库"
              value={keyword}
              onValueChange={setKeyword}
              placeholder="筛选知识库..."
            />
            <InputClear aria-label="清空知识库筛选">
              <X size={11} aria-hidden="true" />
            </InputClear>
          </InputGroup>

          <SegmentedControl
            aria-label="按知识库类型筛选"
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
            <SegmentedControlItem value="all">全部</SegmentedControlItem>
            <SegmentedControlItem value="hybrid">hybrid</SegmentedControlItem>
            <SegmentedControlItem value="docs">docs</SegmentedControlItem>
            <SegmentedControlItem value="code">code</SegmentedControlItem>
          </SegmentedControl>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && kbs.length === 0 ? (
          <div className="flex flex-col divide-y divide-border">
            {["r1", "r2", "r3", "r4"].map((id) => (
              <div
                key={id}
                className="flex h-11 items-center gap-3 px-4 animate-pulse"
              >
                <div className="size-2 rounded-full bg-secondary" />
                <div className="h-3.5 w-44 rounded bg-secondary" />
                <div className="h-3 w-64 rounded bg-secondary" />
                <div className="ml-auto h-3 w-36 rounded bg-secondary" />
              </div>
            ))}
          </div>
        ) : kbs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 px-6 py-20 text-center">
            <div className="flex size-11 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#3782FF]">
              <FolderKanban size={20} aria-hidden="true" />
            </div>
            <h2 className="m-0 text-sm font-semibold text-foreground">
              当前项目尚未建立知识库
            </h2>
            <p className="m-0 max-w-md text-xs text-muted-foreground">
              按业务领域创建文档库、代码库或混合知识库，接入多源资料并自动编译为可验证的
              OKF v0.3 知识体系。
            </p>
            <Button size="xs" className="mt-1 px-3" onClick={onOpenCreateKb}>
              <Plus size={13} aria-hidden="true" />
              创建第一个知识库
            </Button>
          </div>
        ) : filteredKbs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
            <p className="m-0 text-[13px] font-medium text-foreground">
              未找到匹配「{keyword || modeFilter}」的知识库
            </p>
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setKeyword("");
                setModeFilter("all");
              }}
            >
              重置筛选条件
            </Button>
          </div>
        ) : viewMode === "list" ? (
          <div className="flex flex-col divide-y divide-border">
            {filteredKbs.map((kb) => {
              const hasDrift = kb.stats.claimIssueCount > 0;
              const smartDefaultTab: KbDetailTab =
                kb.stats.pageCount > 0 ? "wiki" : "sources";
              const statusDotColor = hasDrift
                ? "#F59E0B"
                : kb.stats.pageCount > 0
                  ? "#00C352"
                  : "#3782FF";

              return (
                <div
                  key={kb.id}
                  className="group flex min-h-[44px] items-center gap-3 px-4 py-1.5 transition-colors duration-100 hover:bg-[#F6F8FB]"
                >
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: statusDotColor }}
                    title={
                      hasDrift
                        ? `${kb.stats.claimIssueCount} 项 Claims 漂移`
                        : kb.stats.pageCount > 0
                          ? "OKF 文档已就绪"
                          : "等待导入与编译"
                    }
                    aria-hidden="true"
                  />

                  <ModeIcon mode={kb.mode} />

                  <Button
                    variant="ghost"
                    className="h-auto max-w-[240px] shrink-0 justify-start px-0 py-0 text-[13px] font-semibold text-foreground hover:bg-transparent hover:text-[#1B5FD6]"
                    onClick={() => onEnterKb(kb.id, smartDefaultTab)}
                  >
                    <span className="truncate">{kb.name}</span>
                  </Button>

                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground max-[920px]:hidden">
                    {kb.description || "OKF v0.3 结构化知识库"}
                  </span>

                  <div className="ml-auto flex shrink-0 items-center gap-2.5">
                    <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 max-[980px]:opacity-100">
                      <Button
                        size="xs"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => onEnterKb(kb.id, "wiki")}
                      >
                        <BookOpen size={11} aria-hidden="true" />
                        阅读文档
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        className="h-6 px-2 text-[11px]"
                        onClick={() => onEnterKb(kb.id, "sources")}
                      >
                        <FolderKanban size={11} aria-hidden="true" />
                        管理资料
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="size-6"
                        disabled={compilingKbId === kb.id}
                        onClick={() => void handleCompile(kb)}
                        aria-label={`编译知识库 ${kb.name}`}
                      >
                        <Play size={11} aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="size-6"
                        onClick={() => void handleExport(kb)}
                        aria-label={`导出知识库 ${kb.name} OKF 包`}
                      >
                        <Download size={12} aria-hidden="true" />
                      </Button>
                      <AlertDialog>
                        <AlertDialogTrigger
                          aria-label={`删除知识库 ${kb.name}`}
                          className={cn(
                            buttonVariants({
                              variant: "ghost",
                              size: "icon-sm",
                            }),
                            "size-6 text-muted-foreground hover:text-[#B42318]",
                          )}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </AlertDialogTrigger>
                        <AlertDialogBackdrop />
                        <AlertDialogContent>
                          <AlertDialogTitle>
                            删除知识库「{kb.name}」？
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            此操作将永久移除「{kb.name}」下的全部 OKF 页面、Git
                            历史、数据源与索引数据，无法恢复。
                          </AlertDialogDescription>
                          <div className="flex justify-end gap-2">
                            <AlertDialogClose>取消</AlertDialogClose>
                            <AlertDialogClose
                              value="confirm"
                              destructive
                              data-agent-confirm={`永久删除知识库 ${kb.name} 及全部 OKF 页面和索引`}
                              onClick={() => void handleDelete(kb)}
                            >
                              确认永久删除
                            </AlertDialogClose>
                          </div>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>

                    <Separator
                      orientation="vertical"
                      className="h-3.5 max-[760px]:hidden"
                    />

                    <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground max-[760px]:hidden">
                      <span className="text-foreground">
                        {kb.stats.pageCount} 文档
                      </span>
                      <span>·</span>
                      <span>{kb.stats.sourceCount} 源</span>
                      <span>·</span>
                      <Badge
                        variant="secondary"
                        className="h-5 px-1.5 text-[10px]"
                      >
                        {MODE_LABELS[kb.mode]}
                      </Badge>
                      <span>·</span>
                      <span>OKF v0.3</span>
                      <span>·</span>
                      <span className="min-w-[54px] text-right">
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
        ) : (
          <div className="grid grid-cols-3 gap-4 p-5 max-[1120px]:grid-cols-2 max-[720px]:grid-cols-1">
            {filteredKbs.map((kb) => {
              const hasDrift = kb.stats.claimIssueCount > 0;
              const smartDefaultTab: KbDetailTab =
                kb.stats.pageCount > 0 ? "wiki" : "sources";
              return (
                <Card
                  key={kb.id}
                  className="justify-between gap-3.5 p-4 transition-[border-color] duration-150 hover:border-[#b8d4ff]"
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-start gap-2.5">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
                        <ModeIcon mode={kb.mode} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <Button
                          variant="ghost"
                          className="h-auto max-w-full justify-start p-0 text-sm font-semibold text-foreground hover:bg-transparent hover:text-[#1B5FD6]"
                          onClick={() => onEnterKb(kb.id, smartDefaultTab)}
                        >
                          <span className="truncate">{kb.name}</span>
                        </Button>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <Badge variant="accent">{MODE_LABELS[kb.mode]}</Badge>
                          <Badge variant="secondary" className="font-mono">
                            {kb.language}
                          </Badge>
                          <Badge
                            variant={
                              kb.stats.pageCount > 0 ? "success" : "secondary"
                            }
                          >
                            {kb.stats.pageCount} 篇可读文档 · OKF v0.3
                          </Badge>
                        </div>
                      </div>
                    </div>

                    <p className="m-0 line-clamp-2 min-h-[34px] text-xs leading-relaxed text-muted-foreground">
                      {kb.description ||
                        "面向团队协作与 Agent 检索的 OKF v0.3 结构化知识库。"}
                    </p>

                    <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-muted-foreground">
                      <span>
                        {kb.stats.sourceCount} 数据源 ·{" "}
                        <span
                          className={
                            hasDrift ? "text-[#9A4A00]" : "text-[#007A33]"
                          }
                        >
                          {hasDrift
                            ? `${kb.stats.claimIssueCount} 漂移`
                            : "Claims 正常"}
                        </span>
                      </span>
                      <span>
                        {formatRelativeTime(
                          kb.stats.lastCompiledAt ?? kb.updatedAt,
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        onClick={() => onEnterKb(kb.id, "wiki")}
                      >
                        <BookOpen size={12} aria-hidden="true" />
                        阅读文档
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => onEnterKb(kb.id, "sources")}
                      >
                        <FolderKanban size={12} aria-hidden="true" />
                        管理资料
                      </Button>
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        disabled={compilingKbId === kb.id}
                        onClick={() => void handleCompile(kb)}
                        aria-label={`立即编译知识库 ${kb.name}`}
                      >
                        <Play size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => void handleExport(kb)}
                        aria-label={`导出知识库 ${kb.name} OKF 包`}
                      >
                        <Download size={13} aria-hidden="true" />
                      </Button>
                      <AlertDialog>
                        <AlertDialogTrigger
                          aria-label={`删除知识库 ${kb.name}`}
                          className={cn(
                            buttonVariants({
                              variant: "ghost",
                              size: "icon-sm",
                            }),
                          )}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </AlertDialogTrigger>
                        <AlertDialogBackdrop />
                        <AlertDialogContent>
                          <AlertDialogTitle>
                            删除知识库「{kb.name}」？
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            此操作将永久移除「{kb.name}」下的全部 OKF 页面、Git
                            历史、数据源与索引数据，无法恢复。
                          </AlertDialogDescription>
                          <div className="flex justify-end gap-2">
                            <AlertDialogClose>取消</AlertDialogClose>
                            <AlertDialogClose
                              value="confirm"
                              destructive
                              data-agent-confirm={`永久删除知识库 ${kb.name} 及全部 OKF 页面和索引`}
                              onClick={() => void handleDelete(kb)}
                            >
                              确认永久删除
                            </AlertDialogClose>
                          </div>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
