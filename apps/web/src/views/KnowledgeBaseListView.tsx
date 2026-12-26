import {
  Activity,
  ArrowRight,
  BookOpen,
  Code2,
  Download,
  FileText,
  FolderKanban,
  Layers,
  LayoutGrid,
  List,
  MessageSquareText,
  Play,
  Plug,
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
  listAuditLogs,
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
  AuditLog,
  KbWithStats,
  KnowledgeBaseMode,
  RbacRole,
  Workspace,
  WorkspaceOverview,
} from "@/types";
import { formatRelativeTime, localizeAuditAction } from "@/utils/markdown";

interface KnowledgeBaseListViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  refreshTick: number;
  onOpenCreateKb: () => void;
  onEnterKb: (kbId: string, tab?: KbDetailTab) => void;
  onNavigateToChat: () => void;
  onNavigateToMcp: () => void;
  onKbsChanged: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ModeFilter = "all" | KnowledgeBaseMode;
type ViewMode = "grid" | "list";

const MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};

const ROLE_LABELS: Record<RbacRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读",
};

function ModeIconBadge({ mode }: { mode: KnowledgeBaseMode }) {
  if (mode === "docs") {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#E6F9EE] text-[#007A33]">
        <FileText size={18} aria-hidden="true" />
      </div>
    );
  }
  if (mode === "code") {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
        <Code2 size={18} aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
      <Layers size={18} aria-hidden="true" />
    </div>
  );
}

export function KnowledgeBaseListView({
  config,
  workspace,
  refreshTick,
  onOpenCreateKb,
  onEnterKb,
  onNavigateToChat,
  onNavigateToMcp,
  onKbsChanged,
  onNotify,
}: KnowledgeBaseListViewProps) {
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [recentEvents, setRecentEvents] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState("");
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [compilingKbId, setCompilingKbId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    if (!workspace) {
      setOverview(null);
      setRecentEvents([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [data, auditRes] = await Promise.all([
        getWorkspaceOverview(config, workspace.id),
        listAuditLogs(config, workspace.id, { page: 1, pageSize: 5 }).catch(
          () => ({ logs: [] }),
        ),
      ]);
      setOverview(data);
      setRecentEvents(auditRes.logs);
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

  const primaryKb = kbs[0] ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background">
      <header className="border-b border-border bg-card px-7 py-5 max-[860px]:px-4">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="m-0 text-xl font-bold tracking-tight text-foreground">
                {workspace?.name ?? "默认项目"} · 知识库体系
              </h1>
              {workspace && (
                <code className="rounded-lg border border-border bg-background px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  {workspace.id}
                </code>
              )}
            </div>
            <p className="m-0 mt-1 text-[13px] text-muted-foreground">
              {workspace?.description ||
                "按项目维度构建、整理与维护多个 OKF v0.3 知识库，统一管理资料同步、证据校验与在线文档体系。"}
            </p>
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
              刷新
            </Button>
            <Button onClick={onOpenCreateKb}>
              <Plus size={15} aria-hidden="true" />
              新建知识库
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-6 px-7 py-6 max-[860px]:px-4">
        <section
          aria-label="项目知识库关键指标"
          className="grid grid-cols-4 divide-x divide-[#EFEFF1] rounded-2xl border border-border bg-card max-[1024px]:grid-cols-2 max-[1024px]:divide-x-0 max-[1024px]:divide-y max-[640px]:grid-cols-1"
        >
          <div className="flex flex-col gap-1 px-5 py-4">
            <span className="text-xs font-medium text-muted-foreground">
              知识库规模
            </span>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-2xl font-bold tabular-nums text-foreground">
                {summary.kbCount}
              </span>
              <span className="text-xs text-muted-foreground">
                个知识库 · 混合/文档/代码
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1 px-5 py-4">
            <span className="text-xs font-medium text-muted-foreground">
              可读 OKF 文档
            </span>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-2xl font-bold tabular-nums text-foreground">
                {summary.totalPages}
              </span>
              <span className="text-xs text-muted-foreground">
                篇 OKF v0.3 · 已结构化
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1 px-5 py-4">
            <span className="text-xs font-medium text-muted-foreground">
              已接入数据源
            </span>
            <div className="flex items-baseline gap-2">
              <span className="font-mono text-2xl font-bold tabular-nums text-foreground">
                {summary.totalSources}
              </span>
              <span className="text-xs text-muted-foreground">
                个数据源 · 含外部同步
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1 px-5 py-4">
            <span className="text-xs font-medium text-muted-foreground">
              Claims 证据校验
            </span>
            <div className="flex items-baseline gap-2">
              <span
                className={cn(
                  "font-mono text-2xl font-bold tabular-nums",
                  summary.totalClaimIssues > 0
                    ? "text-[#9A4A00]"
                    : "text-[#007A33]",
                )}
              >
                {summary.totalClaimIssues}
              </span>
              <span
                className={cn(
                  "text-xs",
                  summary.totalClaimIssues > 0
                    ? "text-[#9A4A00]"
                    : "text-[#007A33]",
                )}
              >
                {summary.totalClaimIssues === 0
                  ? "项漂移 · 100% 可信"
                  : "项漂移 · 建议复核"}
              </span>
            </div>
          </div>
        </section>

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
              placeholder="按名称、描述或语言筛选知识库..."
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
              <SegmentedControlItem value="hybrid">混合库</SegmentedControlItem>
              <SegmentedControlItem value="docs">文档库</SegmentedControlItem>
              <SegmentedControlItem value="code">代码库</SegmentedControlItem>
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
          <div className="grid grid-cols-3 gap-5 max-[1120px]:grid-cols-2 max-[720px]:grid-cols-1">
            {["s1", "s2", "s3"].map((id) => (
              <Card key={id} className="h-[204px] animate-pulse p-5">
                <div className="h-6 w-1/2 rounded-md bg-secondary" />
                <div className="h-4 w-5/6 rounded-md bg-secondary" />
                <div className="mt-auto h-9 w-full rounded-md bg-secondary" />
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
              按业务领域创建文档库、代码库或混合知识库，接入本地文件或
              GitHub/GitLab/飞书同步，自动整理为可读可验的 OKF v0.3 知识体系。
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
          <div className="grid grid-cols-3 gap-5 max-[1160px]:grid-cols-2 max-[720px]:grid-cols-1">
            {filteredKbs.map((kb) => {
              const hasDrift = kb.stats.claimIssueCount > 0;
              const smartDefaultTab: KbDetailTab =
                kb.stats.pageCount > 0 ? "wiki" : "sources";
              return (
                <Card
                  key={kb.id}
                  className="justify-between gap-4 p-5 transition-[border-color] duration-150 hover:border-[#b8d4ff]"
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-3">
                        <ModeIconBadge mode={kb.mode} />
                        <div className="min-w-0">
                          <Button
                            variant="ghost"
                            className="h-auto max-w-full justify-start p-0 text-[15px] font-semibold text-foreground hover:bg-transparent hover:text-[#1B5FD6]"
                            onClick={() => onEnterKb(kb.id, smartDefaultTab)}
                          >
                            <span className="truncate">{kb.name}</span>
                          </Button>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                            <span className="text-muted-foreground">
                              {MODE_LABELS[kb.mode]}
                            </span>
                            <span className="text-border">·</span>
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
                              <span className="inline-flex items-center gap-1 text-muted-foreground">
                                <span
                                  className="size-1.5 rounded-full bg-[#3782FF]"
                                  aria-hidden="true"
                                />
                                待编译
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-foreground"
                          disabled={compilingKbId === kb.id}
                          onClick={() => void handleCompile(kb)}
                          aria-label={`编译知识库 ${kb.name}`}
                        >
                          <Play size={13} aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-foreground"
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
                              "text-muted-foreground hover:text-[#B42318]",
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
                    </div>

                    <p className="m-0 line-clamp-2 min-h-[40px] text-[13px] leading-relaxed text-[#4B5563]">
                      {kb.description ||
                        "面向团队协作与 Agent 检索的 OKF v0.3 结构化知识库。"}
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 border-t border-[#F0F1F3] pt-3.5">
                    <div className="flex items-center justify-between gap-2 font-mono text-xs tabular-nums text-muted-foreground">
                      <span>
                        <span className="font-medium text-foreground">
                          {kb.stats.pageCount} 篇文档
                        </span>
                        {" · "}
                        <span>{kb.stats.sourceCount} 数据源</span>
                      </span>
                      <span>
                        {formatRelativeTime(
                          kb.stats.lastCompiledAt ?? kb.updatedAt,
                        )}
                        更新
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        className="flex-1"
                        onClick={() => onEnterKb(kb.id, "wiki")}
                      >
                        <BookOpen size={13} aria-hidden="true" />
                        阅读文档
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        onClick={() => onEnterKb(kb.id, "sources")}
                      >
                        管理资料
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}

            <Button
              variant="ghost"
              className="flex h-auto min-h-[196px] flex-col items-center justify-center gap-2 rounded-2xl border-[1.5px] border-dashed border-[#D1D5DB] bg-card/65 p-5 text-center whitespace-normal hover:border-[#3782FF] hover:bg-[#E6F0FF]/40"
              onClick={onOpenCreateKb}
            >
              <span className="flex size-10 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
                <Plus size={18} aria-hidden="true" />
              </span>
              <span className="text-sm font-semibold text-foreground">
                新建知识库
              </span>
              <span className="max-w-[220px] text-xs font-normal text-muted-foreground">
                快速创建文档库、代码库或混合知识库，接入多源资料并整理 OKF 文档
              </span>
            </Button>
          </div>
        ) : (
          <Card className="overflow-hidden p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>知识库</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>可读文档</TableHead>
                  <TableHead>数据源</TableHead>
                  <TableHead>校验状态</TableHead>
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
                        <div className="flex items-center gap-3">
                          <ModeIconBadge mode={kb.mode} />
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
                        <Badge variant="secondary">
                          {MODE_LABELS[kb.mode]}
                        </Badge>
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
                            : "已验证"}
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
                            阅读文档
                          </Button>
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => onEnterKb(kb.id, "sources")}
                          >
                            管理资料
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}

        <section
          aria-label="项目动态与快捷入口"
          className="grid grid-cols-[1.35fr_1fr] items-start gap-5 max-[1080px]:grid-cols-1"
        >
          <Card className="gap-3 p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity
                  size={15}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
                <h2 className="m-0 text-[15px] font-semibold text-foreground">
                  项目近期动态
                </h2>
              </div>
              <span className="text-xs text-muted-foreground">
                最近 {recentEvents.length} 条记录
              </span>
            </div>

            {recentEvents.length === 0 ? (
              <p className="m-0 py-6 text-center text-[13px] text-muted-foreground">
                暂无项目操作记录，创建知识库、接入资料或编译文档后将实时呈现。
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col divide-y divide-[#F0F1F3] p-0">
                {recentEvents.map((ev) => (
                  <li
                    key={ev.id}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-0"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span className="truncate text-[13px] font-medium text-foreground">
                        {localizeAuditAction(ev.action)}
                      </span>
                      {ev.resourceId && (
                        <code className="max-w-[160px] truncate rounded bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                          {ev.resourceId}
                        </code>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                      <Badge variant="secondary">
                        {ROLE_LABELS[ev.actorRole] ?? ev.actorRole}
                      </Badge>
                      <span className="font-mono tabular-nums">
                        {formatRelativeTime(ev.createdAt)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <div className="flex flex-col gap-3">
            <Button
              variant="ghost"
              className="flex h-auto w-full items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3.5 text-left whitespace-normal hover:border-[#b8d4ff] hover:bg-card"
              onClick={() => {
                if (primaryKb) onEnterKb(primaryKb.id, "sources");
                else onOpenCreateKb();
              }}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
                  <Plug size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-foreground">
                    接入 GitHub / GitLab / 飞书同步
                  </div>
                  <div className="text-xs font-normal text-muted-foreground">
                    增量拉取远端文档与代码，自动编译为 OKF v0.3
                  </div>
                </div>
              </div>
              <ArrowRight
                size={15}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </Button>

            <Button
              variant="ghost"
              className="flex h-auto w-full items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3.5 text-left whitespace-normal hover:border-[#b8d4ff] hover:bg-card"
              onClick={onNavigateToMcp}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F9EE] text-[#007A33]">
                  <Workflow size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-foreground">
                    连接 Cursor / Claude Code (MCP)
                  </div>
                  <div className="text-xs font-normal text-muted-foreground">
                    一键复制 Remote MCP 配置与 okfkb CLI 命令
                  </div>
                </div>
              </div>
              <ArrowRight
                size={15}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </Button>

            <Button
              variant="ghost"
              className="flex h-auto w-full items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3.5 text-left whitespace-normal hover:border-[#b8d4ff] hover:bg-card"
              onClick={onNavigateToChat}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
                  <MessageSquareText size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-foreground">
                    发起跨库智能问答
                  </div>
                  <div className="text-xs font-normal text-muted-foreground">
                    跨多个知识库流式推理并返回可追溯章节引用
                  </div>
                </div>
              </div>
              <ArrowRight
                size={15}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
