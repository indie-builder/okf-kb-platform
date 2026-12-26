import {
  Activity,
  BookOpen,
  Code2,
  Download,
  FileText,
  FolderKanban,
  Layers,
  LayoutGrid,
  List,
  MoreHorizontal,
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
import type { KbSubView } from "@/lib/router";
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
  onEnterKb: (kbId: string, view?: KbSubView) => void;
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

const MODE_FILTER_ITEMS: Array<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  { value: "hybrid", label: "混合库" },
  { value: "docs", label: "文档库" },
  { value: "code", label: "代码库" },
];

const ROLE_LABELS: Record<RbacRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读",
};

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
          "flex shrink-0 items-center justify-center bg-[#E6F9EE] text-[#007A33]",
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

export function KnowledgeBaseListView({
  config,
  workspace,
  refreshTick,
  onOpenCreateKb,
  onEnterKb,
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
  const [pendingDeleteKb, setPendingDeleteKb] = useState<KbWithStats | null>(
    null,
  );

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

  return (
    <PageShell>
      <PageHeader
        icon={<FolderKanban size={16} />}
        title="知识库体系"
        count={summary.kbCount}
        meta={
          workspace ? (
            <code className="rounded-md bg-[#F3F4F6] px-2 py-0.5 font-mono text-[11px] text-[#6B7280]">
              {workspace.name} · {workspace.id}
            </code>
          ) : undefined
        }
        actions={
          <>
            <Button variant="outline" size="sm" onClick={onNavigateToMcp}>
              <Workflow size={13} aria-hidden="true" />
              MCP 接入
            </Button>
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
            <Button size="sm" onClick={onOpenCreateKb}>
              <Plus size={14} aria-hidden="true" />
              新建知识库
            </Button>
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
                className="h-7 text-[12.5px]"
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
                className="h-7 w-[112px] bg-white text-[12.5px]"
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

            <div className="ml-1 hidden items-center gap-2 font-mono text-[12px] tabular-nums text-[#6B7280] min-[1180px]:flex">
              <span>{summary.kbCount} 知识库</span>
              <span className="text-[#D1D5DB]">·</span>
              <span>{summary.totalPages} OKF 文档</span>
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

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
        {loading && kbs.length === 0 ? (
          <div className="divide-y divide-[#ECEEF2]">
            {["s1", "s2", "s3"].map((id) => (
              <div
                key={id}
                className="flex h-[56px] animate-pulse items-center gap-4 px-6"
              >
                <div className="size-8 rounded-lg bg-[#F3F4F6]" />
                <div className="h-4 w-48 rounded bg-[#F3F4F6]" />
                <div className="ml-auto h-4 w-32 rounded bg-[#F3F4F6]" />
              </div>
            ))}
          </div>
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
                按业务领域创建文档库、代码库或混合知识库，接入多源资料并自动整理为可读可验的
                OKF v0.3 知识体系。
              </p>
              <Button size="sm" className="mt-1.5" onClick={onOpenCreateKb}>
                <Plus size={14} aria-hidden="true" />
                创建第一个知识库
              </Button>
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
          </div>
        ) : viewMode === "list" ? (
          <div className="flex flex-col">
            <div className="grid grid-cols-[minmax(260px,1.8fr)_90px_136px_112px_108px_228px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[1080px]:grid-cols-[1fr_110px_190px] max-[720px]:hidden">
              <span>知识库名称</span>
              <span className="max-[1080px]:hidden">类型</span>
              <span className="max-[1080px]:hidden">规模</span>
              <span>证据状态</span>
              <span className="max-[1080px]:hidden">最近更新</span>
              <span className="text-right">操作</span>
            </div>

            <div className="divide-y divide-[#ECEEF2] border-b border-[#EAECEF]">
              {filteredKbs.map((kb) => {
                const hasDrift = kb.stats.claimIssueCount > 0;
                const smartDefaultView: KbSubView =
                  kb.stats.pageCount > 0 ? "wiki" : "sources";
                return (
                  <div
                    key={kb.id}
                    className="grid grid-cols-[minmax(260px,1.8fr)_90px_136px_112px_108px_228px] items-center gap-3 px-6 py-3 transition-colors duration-100 hover:bg-[#F8FAFC] max-[1080px]:grid-cols-[1fr_110px_190px] max-[720px]:flex max-[720px]:flex-wrap max-[720px]:px-4"
                  >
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
                        <div className="truncate text-[12px] text-[#6B7280]">
                          {kb.description ||
                            "OKF v0.3 结构化知识库 · 支持文档与代码混合编译"}
                        </div>
                      </div>
                    </div>

                    <div className="max-[1080px]:hidden">
                      <Badge variant="secondary">{MODE_LABELS[kb.mode]}</Badge>
                    </div>

                    <div className="font-mono text-[12px] tabular-nums text-[#4B5563] max-[1080px]:hidden">
                      <span className="font-medium text-[#0F0F10]">
                        {kb.stats.pageCount}
                      </span>{" "}
                      篇 ·{" "}
                      <span className="font-medium text-[#0F0F10]">
                        {kb.stats.sourceCount}
                      </span>{" "}
                      源
                    </div>

                    <div>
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
                    </div>

                    <div className="font-mono text-[12px] tabular-nums text-[#6B7280] max-[1080px]:hidden">
                      {formatRelativeTime(
                        kb.stats.lastCompiledAt ?? kb.updatedAt,
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-1.5">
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
                      <DropdownMenu>
                        <DropdownMenuTrigger aria-label={`更多操作 ${kb.name}`}>
                          <MoreHorizontal size={15} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            onSelect={() => onEnterKb(kb.id, "sync")}
                          >
                            <Plug size={13} aria-hidden="true" />
                            配置外部同步
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={compilingKbId === kb.id}
                            onSelect={() => void handleCompile(kb)}
                          >
                            <Play size={13} aria-hidden="true" />
                            编译 OKF
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void handleExport(kb)}
                          >
                            <Download size={13} aria-hidden="true" />
                            导出 OKF
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            destructive
                            onSelect={() => setPendingDeleteKb(kb)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            删除知识库
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-4 border-b border-[#EAECEF] px-6 py-5 max-[1160px]:grid-cols-2 max-[720px]:grid-cols-1 max-[860px]:px-4">
            {filteredKbs.map((kb) => {
              const hasDrift = kb.stats.claimIssueCount > 0;
              const smartDefaultView: KbSubView =
                kb.stats.pageCount > 0 ? "wiki" : "sources";
              return (
                <div
                  key={kb.id}
                  className="flex flex-col justify-between gap-4 rounded-xl border border-[#EAECEF] bg-white p-4 transition-[border-color,background-color] duration-150 hover:border-[#b8d4ff] hover:bg-[#FAFBFD]"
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

                      <DropdownMenu>
                        <DropdownMenuTrigger aria-label={`更多操作 ${kb.name}`}>
                          <MoreHorizontal size={15} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            onSelect={() => onEnterKb(kb.id, "sync")}
                          >
                            <Plug size={13} aria-hidden="true" />
                            配置外部同步
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={compilingKbId === kb.id}
                            onSelect={() => void handleCompile(kb)}
                          >
                            <Play size={13} aria-hidden="true" />
                            编译 OKF
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => void handleExport(kb)}
                          >
                            <Download size={13} aria-hidden="true" />
                            导出 OKF
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            destructive
                            onSelect={() => setPendingDeleteKb(kb)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            删除知识库
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    <p className="m-0 line-clamp-2 min-h-[38px] text-[12.5px] leading-relaxed text-[#4B5563]">
                      {kb.description ||
                        "面向团队协作与 Agent 检索的 OKF v0.3 结构化知识库。"}
                    </p>
                  </div>

                  <div className="flex flex-col gap-3 border-t border-[#F1F2F4] pt-3">
                    <div className="flex items-center justify-between font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                      <span>
                        {kb.stats.pageCount} 篇文档 · {kb.stats.sourceCount}{" "}
                        数据源
                      </span>
                      <span>
                        {formatRelativeTime(
                          kb.stats.lastCompiledAt ?? kb.updatedAt,
                        )}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="xs"
                        className="flex-1"
                        onClick={() => onEnterKb(kb.id, "wiki")}
                      >
                        <BookOpen size={12} aria-hidden="true" />
                        阅读文档
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        className="flex-1"
                        onClick={() => onEnterKb(kb.id, "sources")}
                      >
                        管理资料
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}

            <Button
              variant="ghost"
              className="flex h-auto min-h-[184px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#D1D5DB] bg-[#FAFAFB]/60 p-4 text-center whitespace-normal hover:border-[#3782FF] hover:bg-[#E6F0FF]/30"
              onClick={onOpenCreateKb}
            >
              <span className="flex size-9 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
                <Plus size={17} aria-hidden="true" />
              </span>
              <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                新建知识库
              </span>
              <span className="max-w-[200px] text-[12px] font-normal text-[#6B7280]">
                创建文档库、代码库或混合知识库并自动编译 OKF 文档
              </span>
            </Button>
          </div>
        )}

        {kbs.length > 0 && (
          <section aria-label="近期项目动态" className="flex flex-col">
            <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 max-[860px]:px-4">
              <div className="flex items-center gap-2 text-[12px] font-semibold text-[#4B5563]">
                <Activity
                  size={13}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
                <span>最近项目动态</span>
              </div>
              <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                最近 {recentEvents.length} 条
              </span>
            </div>

            {recentEvents.length === 0 ? (
              <div className="px-6 py-6 text-[13px] text-[#6B7280] max-[860px]:px-4">
                暂无项目操作记录，创建知识库、接入资料或编译文档后将实时呈现。
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2]">
                {recentEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex h-[42px] items-center justify-between gap-3 px-6 transition-colors duration-100 hover:bg-[#F8FAFC] max-[860px]:px-4"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                        {localizeAuditAction(ev.action)}
                      </span>
                      {ev.resourceId && (
                        <code className="max-w-[200px] truncate rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]">
                          {ev.resourceId}
                        </code>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-[12px] text-[#6B7280]">
                      <Badge variant="secondary">
                        {ROLE_LABELS[ev.actorRole] ?? ev.actorRole}
                      </Badge>
                      <span className="w-[72px] text-right font-mono tabular-nums">
                        {formatRelativeTime(ev.createdAt)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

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
