import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Code2,
  Database,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
type ViewMode = "grid" | "list";

const MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "混合库 hybrid",
  docs: "文档库 docs",
  code: "代码库 code",
};

function ModeIcon({ mode }: { mode: KnowledgeBaseMode }) {
  if (mode === "code") {
    return <Code2 size={15} className="text-[#3782FF]" aria-hidden="true" />;
  }
  if (mode === "docs") {
    return <FileText size={15} className="text-[#00C352]" aria-hidden="true" />;
  }
  return <Layers size={15} className="text-[#3782FF]" aria-hidden="true" />;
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
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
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
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background">
      <header className="border-b border-border bg-card px-6 py-4 max-[860px]:px-4">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <div className="mt-0.5 shrink-0 max-[860px]:hidden">
              {sidebarToggle}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="m-0 text-xl font-bold tracking-tight text-foreground">
                  {workspace?.name ?? "默认项目"} · 知识库体系
                </h1>
                {workspace && (
                  <code className="rounded-lg border border-border bg-secondary px-2 py-0.5 font-mono text-xs text-muted-foreground">
                    {workspace.id}
                  </code>
                )}
              </div>
              <p className="m-0 mt-1 text-[13px] text-muted-foreground">
                {workspace?.description ||
                  "按项目维度构建、整理与维护多个 OKF v0.3 知识库，统一管理多源资料摄入、外部同步、Claims 校验与可读文档体系。"}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadOverview()}
              disabled={loading}
            >
              <RefreshCw
                size={14}
                className={loading ? "animate-spin" : ""}
                aria-hidden="true"
              />
              刷新总览
            </Button>
            <Button onClick={onOpenCreateKb}>
              <Plus size={15} aria-hidden="true" />
              新建知识库
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 px-6 py-6 max-[860px]:px-4">
        <div className="grid grid-cols-4 gap-4 max-[1120px]:grid-cols-2 max-[640px]:grid-cols-1">
          <Card className="gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>知识库总数</span>
              <FolderKanban
                size={15}
                className="text-[#3782FF]"
                aria-hidden="true"
              />
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-foreground">
              {summary.kbCount}
            </div>
          </Card>

          <Card className="gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>可读 OKF 文档</span>
              <BookOpen
                size={15}
                className="text-[#3782FF]"
                aria-hidden="true"
              />
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-foreground">
              {summary.totalPages}
            </div>
          </Card>

          <Card className="gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>接入数据源</span>
              <Database
                size={15}
                className="text-[#00C352]"
                aria-hidden="true"
              />
            </div>
            <div className="font-mono text-2xl font-bold tabular-nums text-foreground">
              {summary.totalSources}
            </div>
          </Card>

          <Card className="gap-1.5 p-4">
            <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              <span>Claims 漂移告警</span>
              {summary.totalClaimIssues > 0 ? (
                <AlertTriangle
                  size={15}
                  className="text-[#F59E0B]"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2
                  size={15}
                  className="text-[#00C352]"
                  aria-hidden="true"
                />
              )}
            </div>
            <div
              className={cn(
                "font-mono text-2xl font-bold tabular-nums",
                summary.totalClaimIssues > 0
                  ? "text-[#9A4A00]"
                  : "text-[#007A33]",
              )}
            >
              {summary.totalClaimIssues}
            </div>
          </Card>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <InputGroup className="w-full max-w-sm">
            <Search
              size={14}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="筛选知识库"
              value={keyword}
              onValueChange={setKeyword}
              placeholder="按知识库名称、描述或标识筛选..."
            />
            <InputClear aria-label="清空知识库筛选">
              <X size={12} aria-hidden="true" />
            </InputClear>
          </InputGroup>

          <div className="flex flex-wrap items-center gap-2.5">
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
              <SegmentedControlItem value="hybrid">
                混合库 hybrid
              </SegmentedControlItem>
              <SegmentedControlItem value="docs">
                文档库 docs
              </SegmentedControlItem>
              <SegmentedControlItem value="code">
                代码库 code
              </SegmentedControlItem>
            </SegmentedControl>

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
          </div>
        </div>

        {loading && kbs.length === 0 ? (
          <div className="grid grid-cols-3 gap-4 max-[1120px]:grid-cols-2 max-[720px]:grid-cols-1">
            {["s1", "s2", "s3"].map((id) => (
              <Card key={id} className="h-[224px] animate-pulse bg-card/80 p-5">
                <div className="h-5 w-1/2 rounded-md bg-secondary" />
                <div className="h-4 w-5/6 rounded-md bg-secondary" />
                <div className="mt-auto h-8 w-full rounded-md bg-secondary" />
              </Card>
            ))}
          </div>
        ) : kbs.length === 0 ? (
          <Card className="items-center py-14 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[#E6F0FF] text-[#3782FF]">
              <FolderKanban size={24} aria-hidden="true" />
            </div>
            <h2 className="m-0 mt-1 text-base font-semibold text-foreground">
              当前项目尚未建立知识库
            </h2>
            <p className="m-0 max-w-md text-[13px] text-muted-foreground">
              按业务领域创建独立的文档库、代码库或混合知识库，接入多源资料并自动编译为可验证的
              OKF v0.3 知识体系。
            </p>
            <Button className="mt-2" onClick={onOpenCreateKb}>
              <Plus size={15} aria-hidden="true" />
              创建第一个知识库
            </Button>
          </Card>
        ) : filteredKbs.length === 0 ? (
          <Card className="items-center py-12 text-center">
            <p className="m-0 text-sm font-medium text-foreground">
              未找到匹配「{keyword || modeFilter}」的知识库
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
          </Card>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-3 gap-4 max-[1120px]:grid-cols-2 max-[720px]:grid-cols-1">
            {filteredKbs.map((kb) => {
              const hasDrift = kb.stats.claimIssueCount > 0;
              const smartDefaultTab: KbDetailTab =
                kb.stats.pageCount > 0 ? "wiki" : "sources";
              return (
                <Card
                  key={kb.id}
                  className="justify-between gap-4 p-5 transition-[border-color] duration-150 hover:border-[#b8d4ff]"
                >
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-background">
                          <ModeIcon mode={kb.mode} />
                        </div>
                        <div className="min-w-0">
                          <Button
                            variant="ghost"
                            className="h-auto max-w-full justify-start p-0 text-[15px] font-semibold text-foreground hover:bg-transparent hover:text-[#1B5FD6]"
                            onClick={() => onEnterKb(kb.id, smartDefaultTab)}
                          >
                            <span className="truncate">{kb.name}</span>
                          </Button>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <Badge variant="accent">
                              {MODE_LABELS[kb.mode]}
                            </Badge>
                            <Badge variant="secondary" className="font-mono">
                              {kb.language}
                            </Badge>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={
                          kb.stats.pageCount > 0 ? "success" : "secondary"
                        }
                      >
                        <BookOpen size={11} aria-hidden="true" />
                        {kb.stats.pageCount} 篇可读文档 · OKF v0.3
                      </Badge>
                    </div>

                    <p className="m-0 line-clamp-2 min-h-[38px] text-[13px] leading-relaxed text-muted-foreground">
                      {kb.description ||
                        "面向团队协作与 Agent 检索的 OKF v0.3 结构化知识库。"}
                    </p>

                    <div className="grid grid-cols-3 gap-2 rounded-xl border border-border bg-background px-3 py-2 text-xs">
                      <div>
                        <div className="text-[11px] text-muted-foreground">
                          OKF 文档
                        </div>
                        <div className="font-mono font-semibold tabular-nums text-foreground">
                          {kb.stats.pageCount} 篇
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">
                          数据源
                        </div>
                        <div className="font-mono font-semibold tabular-nums text-foreground">
                          {kb.stats.sourceCount} 个
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">
                          Claims 状态
                        </div>
                        <div
                          className={cn(
                            "font-mono font-semibold tabular-nums",
                            hasDrift ? "text-[#9A4A00]" : "text-[#007A33]",
                          )}
                        >
                          {hasDrift
                            ? `${kb.stats.claimIssueCount} 项漂移`
                            : "正常"}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        最近编译：
                        {kb.stats.lastJobStatus ? (
                          <span className="font-mono text-foreground">
                            {kb.stats.lastJobStatus}
                          </span>
                        ) : (
                          "尚未编译"
                        )}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatRelativeTime(
                          kb.stats.lastCompiledAt ?? kb.updatedAt,
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => onEnterKb(kb.id, "wiki")}
                      >
                        <BookOpen size={13} aria-hidden="true" />
                        阅读文档
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onEnterKb(kb.id, "sources")}
                      >
                        <FolderKanban size={13} aria-hidden="true" />
                        管理资料
                      </Button>
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="icon-sm"
                        disabled={compilingKbId === kb.id}
                        onClick={() => void handleCompile(kb)}
                        aria-label={`立即编译知识库 ${kb.name}`}
                      >
                        <Play size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        variant="outline"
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
                              variant: "outline",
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
        ) : (
          <Card className="overflow-hidden p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>知识库</TableHead>
                  <TableHead>类型 / 语言</TableHead>
                  <TableHead>可读文档</TableHead>
                  <TableHead>数据源</TableHead>
                  <TableHead>Claims 状态</TableHead>
                  <TableHead>最近更新</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredKbs.map((kb) => {
                  const hasDrift = kb.stats.claimIssueCount > 0;
                  const smartDefaultTab: KbDetailTab =
                    kb.stats.pageCount > 0 ? "wiki" : "sources";
                  return (
                    <TableRow key={kb.id}>
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
                            <ModeIcon mode={kb.mode} />
                          </div>
                          <div className="min-w-0">
                            <Button
                              variant="ghost"
                              className="h-auto p-0 text-sm font-semibold text-foreground hover:bg-transparent hover:text-[#1B5FD6]"
                              onClick={() => onEnterKb(kb.id, smartDefaultTab)}
                            >
                              {kb.name}
                            </Button>
                            <div className="max-w-xs truncate text-xs text-muted-foreground">
                              {kb.description || "OKF v0.3 结构化知识库"}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <Badge variant="accent">{kb.mode}</Badge>
                          <Badge variant="secondary" className="font-mono">
                            {kb.language}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        {kb.stats.pageCount} 篇
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        {kb.stats.sourceCount} 个
                      </TableCell>
                      <TableCell>
                        <Badge variant={hasDrift ? "warning" : "success"}>
                          {hasDrift
                            ? `${kb.stats.claimIssueCount} 项漂移`
                            : "正常"}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                        {formatRelativeTime(
                          kb.stats.lastCompiledAt ?? kb.updatedAt,
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-1.5">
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
                            管理资料
                          </Button>
                          <Button
                            variant="outline"
                            size="icon-sm"
                            disabled={compilingKbId === kb.id}
                            onClick={() => void handleCompile(kb)}
                            aria-label={`编译知识库 ${kb.name}`}
                          >
                            <Play size={12} aria-hidden="true" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon-sm"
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
                                  variant: "outline",
                                  size: "icon-sm",
                                }),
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
                                此操作将永久移除「{kb.name}」下的全部 OKF
                                页面、Git 历史、数据源与索引数据，无法恢复。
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
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}
      </div>
    </div>
  );
}
