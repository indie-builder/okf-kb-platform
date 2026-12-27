import {
  AlertTriangle,
  ChevronDown,
  Clock,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plug,
  Plus,
  ScrollText,
  Trash2,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deleteSyncConnection,
  listConnectorPlugins,
  listSyncConnections,
  listSyncLogs,
  runSyncConnection,
  testSyncConnection,
  updateSyncConnection,
} from "@/api";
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
import {
  Pagination,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ConnectorPluginManifest,
  ExternalSyncConnection,
  KnowledgeBase,
  PaginationMeta,
  SyncConnectionListResponse,
  SyncRunLog,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import {
  CATEGORY_LABELS,
  extractLastSyncCounts,
  formatScheduleLabel,
  getLocalizedPluginMeta,
  PlatformBrandEmblem,
  summarizeConnectionTarget,
} from "./sync/sync-helpers";
import { SyncLogsDrawer } from "./sync/SyncLogsDrawer";
import { SyncWizardSheet } from "./sync/SyncWizardSheet";

interface ExternalSyncPanelProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  canManageSync?: boolean;
  embedded?: boolean;
  focusSync?: boolean;
  emptySources?: boolean;
  refreshSignal?: number;
  openAddSignal?: number;
  openWizardSignal?: number;
  openWizardPluginId?: string | null;
  onSyncCompleted: (spawnedCompileJob: boolean) => void;
  onConnectionsCountChange?: (count: number) => void;
  onPluginsLoaded?: (plugins: ConnectorPluginManifest[]) => void;
  onNavigateQuality?: () => void;
  onNavigateJobs?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function ExternalSyncPanel({
  config,
  kb,
  canManageSync = true,
  embedded = false,
  focusSync = false,
  emptySources = false,
  refreshSignal = 0,
  openAddSignal,
  openWizardSignal,
  openWizardPluginId,
  onSyncCompleted,
  onConnectionsCountChange,
  onPluginsLoaded,
  onNavigateQuality,
  onNavigateJobs,
  onNotify,
}: ExternalSyncPanelProps) {
  const [plugins, setPlugins] = useState<ConnectorPluginManifest[]>([]);
  const [connections, setConnections] = useState<ExternalSyncConnection[]>([]);
  const [connPagination, setConnPagination] = useState<
    PaginationMeta | undefined
  >(undefined);
  const [connPage, setConnPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [stripExpanded, setStripExpanded] = useState(focusSync);
  const stripRef = useRef<HTMLElement | null>(null);
  const didScrollFocusRef = useRef(false);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardPlugin, setWizardPlugin] =
    useState<ConnectorPluginManifest | null>(null);
  const [editingConn, setEditingConn] = useState<ExternalSyncConnection | null>(
    null,
  );

  const [runningConnId, setRunningConnId] = useState<string | null>(null);
  const [testingConnId, setTestingConnId] = useState<string | null>(null);
  const [togglingConnId, setTogglingConnId] = useState<string | null>(null);
  const [pendingDeleteConn, setPendingDeleteConn] =
    useState<ExternalSyncConnection | null>(null);

  const [logsDrawerOpen, setLogsDrawerOpen] = useState(false);
  const [logsConn, setLogsConn] = useState<ExternalSyncConnection | null>(null);
  const [logs, setLogs] = useState<SyncRunLog[]>([]);
  const [logsPagination, setLogsPagination] = useState<
    PaginationMeta | undefined
  >(undefined);
  const [logsPage, setLogsPage] = useState(1);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const onConnectionsCountChangeRef = useRef(onConnectionsCountChange);
  onConnectionsCountChangeRef.current = onConnectionsCountChange;
  const onPluginsLoadedRef = useRef(onPluginsLoaded);
  onPluginsLoadedRef.current = onPluginsLoaded;
  const wizardSignalTotal = (openWizardSignal ?? 0) + (openAddSignal ?? 0);
  const lastAddSignalRef = useRef(wizardSignalTotal);

  const pluginById = useMemo(
    () => new Map(plugins.map((p) => [p.id, p])),
    [plugins],
  );

  const connectedCountByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const conn of connections) {
      map.set(conn.type, (map.get(conn.type) ?? 0) + 1);
    }
    return map;
  }, [connections]);

  const loadData = useCallback(
    async (targetPage = connPage) => {
      setLoading(true);
      try {
        const [pluginList, connRes] = await Promise.all([
          listConnectorPlugins(config).catch(
            (): ConnectorPluginManifest[] => [],
          ),
          listSyncConnections(config, kb.id, {
            page: targetPage,
            pageSize: embedded ? 50 : 12,
          }).catch((): SyncConnectionListResponse => ({ connections: [] })),
        ]);
        setPlugins(pluginList);
        onPluginsLoadedRef.current?.(pluginList);
        setConnections(connRes.connections);
        setConnPagination(connRes.pagination);
        onConnectionsCountChangeRef.current?.(
          connRes.pagination?.total ?? connRes.connections.length,
        );
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "加载外部同步平台失败",
          "error",
        );
      } finally {
        setLoading(false);
      }
    },
    [config, kb.id, connPage, embedded, onNotify],
  );

  useEffect(() => {
    void loadData(connPage);
  }, [loadData, connPage, refreshSignal]);

  useEffect(() => {
    if (focusSync) {
      setStripExpanded(true);
    }
  }, [focusSync]);

  useEffect(() => {
    if (!embedded || !focusSync || loading || didScrollFocusRef.current) return;
    if (stripRef.current) {
      didScrollFocusRef.current = true;
      stripRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [embedded, focusSync, loading, connections.length]);

  useEffect(() => {
    if (wizardSignalTotal !== lastAddSignalRef.current) {
      lastAddSignalRef.current = wizardSignalTotal;
      if (canManageSync) {
        setEditingConn(null);
        setWizardPlugin(
          openWizardPluginId
            ? (pluginById.get(openWizardPluginId) ?? null)
            : null,
        );
        setWizardOpen(true);
      }
    }
  }, [wizardSignalTotal, openWizardPluginId, pluginById, canManageSync]);

  const openCreateWizard = (plugin: ConnectorPluginManifest | null) => {
    if (!canManageSync) return;
    setEditingConn(null);
    setWizardPlugin(plugin);
    setWizardOpen(true);
  };

  const openEditWizard = (conn: ExternalSyncConnection) => {
    if (!canManageSync) return;
    const plugin = pluginById.get(conn.type);
    if (!plugin) {
      onNotify(`未找到插件「${conn.type}」的配置定义`, "error");
      return;
    }
    setEditingConn(conn);
    setWizardPlugin(plugin);
    setWizardOpen(true);
  };

  const handleRunSync = useCallback(
    async (conn: ExternalSyncConnection) => {
      if (!canManageSync) return;
      setRunningConnId(conn.id);
      try {
        const res = await runSyncConnection(config, kb.id, conn.id);
        const run = res.syncRun;
        const spawnedCompile = Boolean(res.compileJob || run.compileJobId);
        const summaryMsg = `+${run.itemsAdded} 新增 · ~${run.itemsUpdated} 更新 · -${run.itemsDeleted} 删除`;
        onNotify(
          spawnedCompile
            ? `「${conn.name}」同步完成（${summaryMsg}），已自动触发 OKF 编译`
            : `「${conn.name}」同步完成（${summaryMsg}）`,
          "success",
        );
        await loadData(connPage);
        onSyncCompleted(spawnedCompile);
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "执行外部同步失败",
          "error",
        );
        await loadData(connPage);
      } finally {
        setRunningConnId(null);
      }
    },
    [
      canManageSync,
      config,
      kb.id,
      connPage,
      loadData,
      onNotify,
      onSyncCompleted,
    ],
  );

  const handleTestExisting = async (conn: ExternalSyncConnection) => {
    if (!canManageSync) return;
    setTestingConnId(conn.id);
    try {
      const res = await testSyncConnection(config, kb.id, conn.id);
      onNotify(
        res.ok
          ? `「${conn.name}」连接正常：${res.message ?? "认证有效"}`
          : `「${conn.name}」连接异常：${res.message ?? "请检查凭据"}`,
        res.ok ? "success" : "error",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "测试连接失败", "error");
    } finally {
      setTestingConnId(null);
    }
  };

  const handleToggleStatus = async (conn: ExternalSyncConnection) => {
    if (!canManageSync) return;
    setTogglingConnId(conn.id);
    const nextStatus = conn.status === "paused" ? "active" : "paused";
    try {
      await updateSyncConnection(config, kb.id, conn.id, {
        status: nextStatus,
      });
      onNotify(
        nextStatus === "paused"
          ? `已暂停「${conn.name}」定时同步`
          : `已恢复「${conn.name}」同步状态`,
        "info",
      );
      await loadData(connPage);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "更新状态失败", "error");
    } finally {
      setTogglingConnId(null);
    }
  };

  const handleDeleteConn = async (conn: ExternalSyncConnection) => {
    if (!canManageSync) return;
    try {
      await deleteSyncConnection(config, kb.id, conn.id);
      onNotify(`已删除同步连接「${conn.name}」`, "info");
      if (connections.length === 1 && connPage > 1) {
        setConnPage((p) => Math.max(1, p - 1));
      } else {
        await loadData(connPage);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除连接失败", "error");
    }
  };

  const loadSyncLogs = useCallback(
    async (conn: ExternalSyncConnection, page: number) => {
      setLoadingLogs(true);
      try {
        const res = await listSyncLogs(config, kb.id, conn.id, {
          page,
          pageSize: 15,
        });
        setLogs(res.logs);
        setLogsPagination(res.pagination);
      } catch (err) {
        onNotify(
          err instanceof Error ? err.message : "加载同步日志失败",
          "error",
        );
      } finally {
        setLoadingLogs(false);
      }
    },
    [config, kb.id, onNotify],
  );

  const openLogsDrawer = (conn: ExternalSyncConnection) => {
    setLogsConn(conn);
    setLogs([]);
    setLogsPagination(undefined);
    setLogsPage(1);
    setLogsDrawerOpen(true);
    void loadSyncLogs(conn, 1);
  };

  const handleCopyTraceId = async (traceId: string) => {
    try {
      await navigator.clipboard.writeText(traceId);
      onNotify(`已复制 traceId ${traceId.slice(0, 12)}`, "info");
    } catch {
      onNotify("复制失败，请手动复制", "error");
    }
  };

  const navigateToQuality = onNavigateQuality ?? onNavigateJobs;

  const modals = (
    <>
      <SyncWizardSheet
        open={wizardOpen}
        onOpenChange={setWizardOpen}
        config={config}
        kb={kb}
        plugins={plugins}
        initialPlugin={wizardPlugin}
        editingConn={editingConn}
        connectedCountByType={connectedCountByType}
        onSaved={(savedConn, runImmediately) => {
          setConnPage(1);
          void loadData(1).then(() => {
            if (savedConn && runImmediately) {
              void handleRunSync(savedConn);
            }
          });
        }}
        onNotify={onNotify}
      />

      <SyncLogsDrawer
        open={logsDrawerOpen}
        onOpenChange={setLogsDrawerOpen}
        conn={logsConn}
        logs={logs}
        pagination={logsPagination}
        loading={loadingLogs}
        onRefresh={() => {
          if (logsConn) void loadSyncLogs(logsConn, logsPage);
        }}
        onPageChange={(next) => {
          setLogsPage(next);
          if (logsConn) void loadSyncLogs(logsConn, next);
        }}
        onCopyTraceId={(traceId) => void handleCopyTraceId(traceId)}
        onNavigateJobs={navigateToQuality}
      />

      <AlertDialog
        open={pendingDeleteConn !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteConn(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认删除同步连接「{pendingDeleteConn?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            将停止「{pendingDeleteConn?.name ?? ""}
            」的后续自动同步并删除已保存的加密连接凭据。已生成的 OKF
            文档不会被删除。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`删除知识库 ${kb.name} 的外部同步连接 ${pendingDeleteConn?.name ?? ""}`}
              onClick={() => {
                const target = pendingDeleteConn;
                setPendingDeleteConn(null);
                if (target) void handleDeleteConn(target);
              }}
            >
              确认删除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  if (embedded) {
    const visibleConnections =
      stripExpanded || connections.length <= 3
        ? connections
        : connections.slice(0, 3);
    const hiddenCount = Math.max(0, connections.length - 3);

    return (
      <>
        {connections.length > 0 ? (
          <section
            ref={stripRef}
            className={cn(
              "border-b border-[#EAECEF] px-6 py-3.5 max-[860px]:px-4",
              focusSync ? "bg-[#F7FAFF]" : "bg-[#FAFAFB]/70",
            )}
          >
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Plug size={13} className="text-[#6B7280]" aria-hidden="true" />
                <h2 className="m-0 text-[12.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                  自动同步通道
                </h2>
                <span className="rounded-full bg-[#ECEEF2] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#4B5563]">
                  {connPagination?.total ?? connections.length}
                </span>
              </div>

              {hiddenCount > 0 && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 px-2 text-[12px] text-[#4B5563]"
                  onClick={() => setStripExpanded((prev) => !prev)}
                >
                  <ChevronDown
                    size={13}
                    className={cn(
                      "transition-transform duration-150",
                      stripExpanded && "rotate-180",
                    )}
                    aria-hidden="true"
                  />
                  {stripExpanded
                    ? "收起通道"
                    : `展开其余 ${hiddenCount} 个通道`}
                </Button>
              )}
            </div>

            <div className="divide-y divide-[#ECEEF2] overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
              {visibleConnections.map((conn) => {
                const plugin = pluginById.get(conn.type);
                const localizedPlugin = plugin
                  ? getLocalizedPluginMeta(plugin)
                  : null;
                const targets = summarizeConnectionTarget(conn);
                const counts = extractLastSyncCounts(conn.lastSyncSummary);
                const isRunning = runningConnId === conn.id;
                const isTesting = testingConnId === conn.id;
                const isToggling = togglingConnId === conn.id;

                const statusDotColor = isRunning
                  ? "bg-[#3782FF]"
                  : conn.status === "error" || conn.lastSyncStatus === "failed"
                    ? "bg-[#D92D20]"
                    : conn.status === "paused"
                      ? "bg-[#9CA3AF]"
                      : "bg-[#00C352]";
                const statusTextColor = isRunning
                  ? "text-[#1B5FD6]"
                  : conn.status === "error" || conn.lastSyncStatus === "failed"
                    ? "text-[#B42318]"
                    : conn.status === "paused"
                      ? "text-[#6B7280]"
                      : "text-[#007A33]";
                const statusLabel = isRunning
                  ? "同步中"
                  : conn.status === "error" || conn.lastSyncStatus === "failed"
                    ? "同步异常"
                    : conn.status === "paused"
                      ? "已暂停"
                      : "运行中";

                return (
                  <div
                    key={conn.id}
                    className="group flex flex-col gap-1.5 px-3.5 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <PlatformBrandEmblem
                          pluginId={conn.type}
                          category={plugin?.category ?? "custom"}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span className="truncate text-[13.5px] font-semibold text-[#0F0F10]">
                              {conn.name}
                            </span>
                            <span className="text-[11.5px] text-[#6B7280]">
                              {localizedPlugin?.title ?? conn.type}
                            </span>
                            {targets.slice(0, 2).map((seg) => (
                              <span
                                key={seg}
                                className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#4B5563]"
                              >
                                {seg}
                              </span>
                            ))}
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 text-[11.5px] font-medium",
                                statusTextColor,
                              )}
                            >
                              <span
                                className={cn(
                                  "size-1.5 rounded-full",
                                  statusDotColor,
                                )}
                                aria-hidden="true"
                              />
                              {statusLabel}
                            </span>
                          </div>

                          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px] text-[#6B7280]">
                            <span className="inline-flex items-center gap-1">
                              <Clock size={11} aria-hidden="true" />
                              {formatScheduleLabel(conn.syncSchedule)}
                            </span>
                            <span>
                              最近同步：
                              <span className="font-mono tabular-nums text-[#4B5563]">
                                {conn.lastSyncAt
                                  ? formatRelativeTime(conn.lastSyncAt)
                                  : "尚未同步"}
                              </span>
                            </span>
                            {counts && (
                              <span className="font-mono tabular-nums text-[#4B5563]">
                                +{counts.added} · ~{counts.updated} · -
                                {counts.deleted}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {canManageSync && (
                          <Button
                            variant="outline"
                            size="xs"
                            className="bg-white"
                            disabled={isRunning}
                            onClick={() => void handleRunSync(conn)}
                          >
                            {isRunning ? (
                              <Loader2
                                size={12}
                                className="animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <Play size={11} aria-hidden="true" />
                            )}
                            {isRunning ? "同步中..." : "立即同步"}
                          </Button>
                        )}

                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多同步操作 ${conn.name}`}
                            className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100"
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              onSelect={() => openLogsDrawer(conn)}
                            >
                              <ScrollText size={13} aria-hidden="true" />
                              同步日志
                            </DropdownMenuItem>
                            {canManageSync && (
                              <>
                                <DropdownMenuItem
                                  disabled={isTesting}
                                  onSelect={() => void handleTestExisting(conn)}
                                >
                                  <Wrench size={13} aria-hidden="true" />
                                  {isTesting ? "测试中..." : "测试连接"}
                                </DropdownMenuItem>
                                {plugin && (
                                  <DropdownMenuItem
                                    onSelect={() => openEditWizard(conn)}
                                  >
                                    <Pencil size={13} aria-hidden="true" />
                                    编辑配置
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  disabled={isToggling}
                                  onSelect={() => void handleToggleStatus(conn)}
                                >
                                  {conn.status === "paused" ? (
                                    <>
                                      <Play size={13} aria-hidden="true" />
                                      启用同步
                                    </>
                                  ) : (
                                    <>
                                      <Pause size={13} aria-hidden="true" />
                                      暂停同步
                                    </>
                                  )}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  destructive
                                  onSelect={() => setPendingDeleteConn(conn)}
                                >
                                  <Trash2 size={13} aria-hidden="true" />
                                  删除连接
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    {conn.errorMessage && (
                      <div className="ml-12 flex items-start gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-2.5 py-1.5 text-[11.5px] text-[#B42318]">
                        <AlertTriangle
                          size={12}
                          className="mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="break-words">{conn.errorMessage}</span>
                      </div>
                    )}
                  </div>
                );
              })}

              {hiddenCount > 0 && !stripExpanded && (
                <div className="bg-[#FAFAFB] px-3.5 py-2 text-center">
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 text-[12px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                    onClick={() => setStripExpanded(true)}
                  >
                    展开其余 {hiddenCount} 个通道
                  </Button>
                </div>
              )}
            </div>
          </section>
        ) : !loading && !emptySources && focusSync ? (
          <section
            ref={stripRef}
            className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D6E6FF] bg-[#F7FAFF] px-6 py-3 max-[860px]:px-4"
          >
            <div className="flex items-center gap-2.5 text-[12.5px]">
              <Plug size={14} className="text-[#256FE8]" aria-hidden="true" />
              <span className="font-medium text-[#0F0F10]">
                尚未配置自动同步通道
              </span>
              <span className="text-[#6B7280]">
                可连接 GitHub、GitLab、飞书或 Notion 实现定时增量更新
              </span>
            </div>
            {canManageSync && (
              <Button
                variant="outline"
                size="xs"
                className="bg-white"
                onClick={() => openCreateWizard(null)}
              >
                <Plug size={12} aria-hidden="true" />
                连接外部平台
              </Button>
            )}
          </section>
        ) : null}

        {modals}
      </>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1 bg-white">
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-6 py-6 max-[860px]:px-4 max-[860px]:py-5">
        {loading && connections.length === 0 && plugins.length === 0 ? (
          <div className="flex flex-col gap-4">
            <Skeleton className="h-5 w-44" />
            <div className="grid grid-cols-2 gap-4 max-[760px]:grid-cols-1">
              {["p1", "p2", "p3", "p4"].map((id) => (
                <div
                  key={id}
                  className="flex h-[132px] flex-col justify-between rounded-xl border border-[#EAECEF] bg-white p-4"
                >
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-9 rounded-xl" />
                    <div className="flex flex-col gap-1.5">
                      <Skeleton className="h-4 w-28" />
                      <Skeleton className="h-3 w-16" />
                    </div>
                  </div>
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-7 w-20 self-end rounded-lg" />
                </div>
              ))}
            </div>
          </div>
        ) : connections.length === 0 ? (
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                  选择同步平台
                </h2>
                <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                  凭据加密托管，2
                  步完成授权与范围配置，按计划自动增量更新并整理知识文档。
                </p>
              </div>
              <span className="text-[12px] text-[#6B7280]">
                共 {plugins.length} 个官方连接器
              </span>
            </div>

            {plugins.length === 0 ? (
              <div className="rounded-xl border border-[#EAECEF] bg-[#FAFAFB] py-10 text-center text-[13px] text-[#6B7280]">
                当前暂无可用的外部平台连接器。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 max-[760px]:grid-cols-1">
                {plugins.map((plugin) => {
                  const meta = getLocalizedPluginMeta(plugin);
                  return (
                    <div
                      key={plugin.id}
                      className="flex flex-col justify-between gap-4 rounded-xl border border-[#EAECEF] bg-white p-4 transition-[border-color,background-color] duration-150 hover:border-[#C7D2E2] hover:bg-[#FAFBFD]"
                    >
                      <div className="flex flex-col gap-2.5">
                        <div className="flex items-center gap-3">
                          <PlatformBrandEmblem
                            pluginId={plugin.id}
                            category={plugin.category}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[14px] font-semibold text-[#0F0F10]">
                              {meta.title}
                            </div>
                            <div className="text-[11.5px] text-[#6B7280]">
                              {CATEGORY_LABELS[plugin.category]}
                            </div>
                          </div>
                        </div>

                        <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[#4B5563]">
                          {meta.description}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-[#F1F2F4] pt-3">
                        <span className="truncate text-[11.5px] text-[#6B7280]">
                          {meta.capabilitiesText}
                        </span>
                        {canManageSync && (
                          <Button
                            variant="outline"
                            size="xs"
                            className="shrink-0 bg-white"
                            onClick={() => openCreateWizard(plugin)}
                          >
                            <Plug size={12} aria-hidden="true" />
                            接入配置
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                  已接入的同步通道 (
                  {connPagination?.total ?? connections.length})
                </h2>
                <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                  按定时策略或手动触发增量拉取，同步完成后自动更新知识文档与溯源状态。
                </p>
              </div>
              {canManageSync &&
                openAddSignal === undefined &&
                openWizardSignal === undefined && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => openCreateWizard(null)}
                  >
                    <Plus size={12} aria-hidden="true" />
                    添加同步通道
                  </Button>
                )}
            </div>

            <div className="divide-y divide-[#ECEEF2] overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
              {connections.map((conn) => {
                const plugin = pluginById.get(conn.type);
                const localizedPlugin = plugin
                  ? getLocalizedPluginMeta(plugin)
                  : null;
                const targets = summarizeConnectionTarget(conn);
                const counts = extractLastSyncCounts(conn.lastSyncSummary);
                const hasSecret =
                  conn.configSummary.hasToken ||
                  conn.configSummary.hasAppSecret;
                const isRunning = runningConnId === conn.id;
                const isTesting = testingConnId === conn.id;
                const isToggling = togglingConnId === conn.id;

                const statusDotColor = isRunning
                  ? "bg-[#3782FF]"
                  : conn.status === "error" || conn.lastSyncStatus === "failed"
                    ? "bg-[#D92D20]"
                    : conn.status === "paused"
                      ? "bg-[#9CA3AF]"
                      : "bg-[#00C352]";
                const statusTextColor = isRunning
                  ? "text-[#1B5FD6]"
                  : conn.status === "error" || conn.lastSyncStatus === "failed"
                    ? "text-[#B42318]"
                    : conn.status === "paused"
                      ? "text-[#6B7280]"
                      : "text-[#007A33]";
                const statusLabel = isRunning
                  ? "同步中"
                  : conn.status === "error" || conn.lastSyncStatus === "failed"
                    ? "同步异常"
                    : conn.status === "paused"
                      ? "已暂停"
                      : "运行中";

                return (
                  <div
                    key={conn.id}
                    className="group flex flex-col gap-2 px-4 py-3.5 transition-colors duration-100 hover:bg-[#F8FAFC]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <PlatformBrandEmblem
                          pluginId={conn.type}
                          category={plugin?.category ?? "custom"}
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-[#0F0F10]">
                              {conn.name}
                            </span>
                            <span className="text-[12px] text-[#6B7280]">
                              {localizedPlugin?.title ?? conn.type}
                            </span>
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5 text-[12px] font-medium",
                                statusTextColor,
                              )}
                            >
                              <span
                                className={cn(
                                  "size-1.5 rounded-full",
                                  statusDotColor,
                                )}
                                aria-hidden="true"
                              />
                              {statusLabel}
                            </span>
                          </div>

                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-[#6B7280]">
                            {targets.map((seg) => (
                              <span
                                key={seg}
                                className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#4B5563]"
                              >
                                {seg}
                              </span>
                            ))}
                            <span className="inline-flex items-center gap-1">
                              <Clock size={11} aria-hidden="true" />
                              {formatScheduleLabel(conn.syncSchedule)}
                            </span>
                            <span>
                              ·{" "}
                              {conn.syncMode === "incremental"
                                ? "增量"
                                : "全量"}
                            </span>
                            {conn.autoCompile && <span>· 自动编译</span>}
                            {hasSecret && (
                              <span className="inline-flex items-center gap-1">
                                · <KeyRound size={11} aria-hidden="true" />
                                凭据已加密
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {canManageSync && (
                          <Button
                            variant="outline"
                            size="xs"
                            disabled={isRunning}
                            onClick={() => void handleRunSync(conn)}
                          >
                            {isRunning ? (
                              <Loader2
                                size={12}
                                className="animate-spin"
                                aria-hidden="true"
                              />
                            ) : (
                              <Play size={12} aria-hidden="true" />
                            )}
                            {isRunning ? "同步中..." : "立即同步"}
                          </Button>
                        )}

                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多同步操作 ${conn.name}`}
                            className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100"
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              onSelect={() => openLogsDrawer(conn)}
                            >
                              <ScrollText size={13} aria-hidden="true" />
                              同步日志
                            </DropdownMenuItem>
                            {canManageSync && (
                              <>
                                <DropdownMenuItem
                                  disabled={isTesting}
                                  onSelect={() => void handleTestExisting(conn)}
                                >
                                  <Wrench size={13} aria-hidden="true" />
                                  {isTesting ? "测试中..." : "测试连接"}
                                </DropdownMenuItem>
                                {plugin && (
                                  <DropdownMenuItem
                                    onSelect={() => openEditWizard(conn)}
                                  >
                                    <Pencil size={13} aria-hidden="true" />
                                    编辑配置
                                  </DropdownMenuItem>
                                )}
                                <DropdownMenuItem
                                  disabled={isToggling}
                                  onSelect={() => void handleToggleStatus(conn)}
                                >
                                  {conn.status === "paused" ? (
                                    <>
                                      <Play size={13} aria-hidden="true" />
                                      启用同步
                                    </>
                                  ) : (
                                    <>
                                      <Pause size={13} aria-hidden="true" />
                                      暂停同步
                                    </>
                                  )}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  destructive
                                  onSelect={() => setPendingDeleteConn(conn)}
                                >
                                  <Trash2 size={13} aria-hidden="true" />
                                  删除连接
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-12 text-[12px] text-[#6B7280]">
                      <span>
                        最近同步：
                        <span className="font-mono tabular-nums text-[#4B5563]">
                          {conn.lastSyncAt
                            ? formatRelativeTime(conn.lastSyncAt)
                            : "尚未同步"}
                        </span>
                      </span>
                      {counts && (
                        <span className="font-mono tabular-nums text-[#4B5563]">
                          +{counts.added} 新增 · ~{counts.updated} 更新 · -
                          {counts.deleted} 移除
                        </span>
                      )}
                    </div>

                    {conn.errorMessage && (
                      <div className="ml-12 flex items-start gap-2 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                        <AlertTriangle
                          size={13}
                          className="mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="break-words">{conn.errorMessage}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {connPagination && connPagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                  第 {connPagination.page} / {connPagination.totalPages} 页 · 共{" "}
                  {connPagination.total} 条
                </span>
                <Pagination
                  aria-label="外部同步连接分页导航"
                  page={connPagination.page}
                  pageCount={connPagination.totalPages}
                  onPageChange={(next) => setConnPage(next)}
                >
                  <PaginationList>
                    <PaginationItem>
                      <PaginationPrevious>上一页</PaginationPrevious>
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationLink page={connPagination.page}>
                        {connPagination.page}
                      </PaginationLink>
                    </PaginationItem>
                    <PaginationItem>
                      <PaginationNext>下一页</PaginationNext>
                    </PaginationItem>
                  </PaginationList>
                </Pagination>
              </div>
            )}
          </section>
        )}
      </div>

      {modals}
    </ScrollArea>
  );
}
