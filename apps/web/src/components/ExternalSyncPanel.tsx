import * as L from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "@/api";
import {
  PageShell,
  PageHeader,
  PageState,
} from "@/components/layout/PageShell";
import { Button } from "@/components/ui/button";
import { usePermissions } from "@/lib/auth-context";
import * as AD from "@/components/ui/alert-dialog";
import * as DM from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ConnectorPluginManifest,
  ExternalSyncConnection,
  KnowledgeBase,
  PaginationMeta,
  SyncRunLog,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import * as H from "./sync/sync-helpers";
import { SyncLogsDrawer } from "./sync/SyncLogsDrawer";
import { SyncWizardSheet } from "./sync/SyncWizardSheet";

const ERR_FB = {
  run: "执行外部同步失败",
  test: "测试连接失败",
  toggle: "更新状态失败",
};

interface ExternalSyncPanelProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onSyncCompleted: () => Promise<void>;
  connectionId?: string;
  onShowAll: () => void;
  onOpenSources: (connectionId?: string) => void;
  onNavigateJobs?: (id: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function ExternalSyncPanel(p: ExternalSyncPanelProps) {
  const manage = usePermissions(p.kb.workspaceId).hasPermission("sync:manage");
  const [loadError, setLoadError] = useState(false);
  const [data, setData] = useState({
    plugins: [] as ConnectorPluginManifest[],
    conns: [] as ExternalSyncConnection[],
    pg: undefined as PaginationMeta | undefined,
    loading: true,
  });
  const [page, setPage] = useState(1);
  const [wiz, setWiz] = useState({
    open: false,
    plugin: null as ConnectorPluginManifest | null,
    editing: null as ExternalSyncConnection | null,
  });
  const [busy, setBusy] = useState<
    Record<string, "run" | "test" | "toggle" | undefined>
  >({});
  const [confirmation, setConfirmation] = useState<{
    conn: ExternalSyncConnection;
    action: "delete" | "full";
  } | null>(null);
  const full = confirmation?.action === "full";
  const [logs, setLogs] = useState({
    open: false,
    conn: null as ExternalSyncConnection | null,
    items: [] as SyncRunLog[],
    pg: undefined as PaginationMeta | undefined,
    page: 1,
    loading: false,
    failed: false,
  });

  const pluginById = useMemo(
    () => new Map(data.plugins.map((pl) => [pl.id, pl])),
    [data.plugins],
  );
  const countByType = new Map<string, number>();
  for (const c of data.conns)
    countByType.set(c.type, (countByType.get(c.type) ?? 0) + 1);

  const loadData = useCallback(
    async (pg: number) => {
      setData((d) => ({ ...d, loading: true }));
      setLoadError(false);
      await Promise.all([
        api.listConnectorPlugins(p.config),
        api.listSyncConnections(p.config, p.kb.id, {
          page: pg,
          pageSize: 12,
          q: p.connectionId,
        }),
      ]).then(
        ([plugins, r]) => {
          setData({
            plugins,
            conns: r.connections,
            pg: r.pagination,
            loading: false,
          });
        },
        () => {
          setData((d) => ({ ...d, loading: false }));
          setLoadError(true);
        },
      );
    },
    [p.config, p.kb.id, p.connectionId],
  );

  useEffect(() => {
    void loadData(page);
  }, [loadData, page]);

  const runAction = async (
    conn: ExternalSyncConnection,
    kind: "run" | "test" | "toggle",
    mode?: "full",
  ) => {
    if (!manage || busy[conn.id]) return;
    setBusy((s) => ({ ...s, [conn.id]: kind }));
    try {
      if (kind === "run") {
        const { syncRun: r, compileJob } = await api.runSyncConnection(
          p.config,
          p.kb.id,
          conn.id,
          mode,
        );
        const sp = Boolean(compileJob || r.compileJobId);
        p.onNotify(
          r.status === "partial"
            ? `「${conn.name}」只同步了部分资料，已保留本地原文，未触发自动编译。`
            : `「${conn.name}」同步完成，新增 ${r.itemsAdded}，更新 ${r.itemsUpdated}，移除 ${r.itemsDeleted}${sp ? "，已触发编译" : ""}`,
          r.status === "partial" ? "info" : "success",
        );
        await loadData(page);
        await p.onSyncCompleted();
      } else if (kind === "test") {
        const r = await api.testSyncConnection(p.config, p.kb.id, conn.id);
        p.onNotify(
          `「${conn.name}」连接${r.ok ? `正常：${r.message ?? "有效"}` : `异常：${r.message ?? "请检查凭据"}`}`,
          r.ok ? "success" : "error",
        );
      } else {
        const status = conn.status === "paused" ? "active" : "paused";
        await api.updateSyncConnection(p.config, p.kb.id, conn.id, { status });
        p.onNotify(
          `${status === "paused" ? "已暂停" : "已恢复"}「${conn.name}」`,
          "info",
        );
        await loadData(page);
      }
    } catch (e) {
      p.onNotify(H.errMessage(e, ERR_FB[kind]), "error");
      if (kind === "run") await loadData(page);
    } finally {
      setBusy((s) => ({ ...s, [conn.id]: undefined }));
    }
  };

  const loadLogs = (
    conn: ExternalSyncConnection,
    pg: number,
    fresh = false,
  ) => {
    setLogs((s) => ({
      ...s,
      open: true,
      conn,
      page: pg,
      loading: true,
      failed: false,
      ...(fresh ? { items: [], pg: undefined } : {}),
    }));
    void api
      .listSyncLogs(p.config, p.kb.id, conn.id, { page: pg, pageSize: 15 })
      .then((res) =>
        setLogs((s) => ({
          ...s,
          items: res.logs,
          pg: res.pagination,
          loading: false,
        })),
      )
      .catch(() => {
        setLogs((s) => ({ ...s, loading: false, failed: true }));
      });
  };

  const confirmAction = () => {
    const t = confirmation?.conn;
    setConfirmation(null);
    if (!t || !manage) return;
    if (full) return void runAction(t, "run", "full");
    void api
      .deleteSyncConnection(p.config, p.kb.id, t.id)
      .then(() => {
        p.onNotify(`已删除「${t.name}」`, "info");
        if (p.connectionId) p.onShowAll();
        else if (data.conns.length === 1 && page > 1)
          setPage((x) => Math.max(1, x - 1));
        else void loadData(page);
      })
      .catch((e) => p.onNotify(H.errMessage(e, "删除失败"), "error"));
  };

  const mi = (
    Icon: L.LucideIcon,
    label: string,
    fn: () => void,
    dis?: boolean,
    red?: boolean,
  ) => (
    <DM.DropdownMenuItem disabled={dis} destructive={red} onSelect={fn}>
      {H.ic(Icon, 13)}
      {label}
    </DM.DropdownMenuItem>
  );

  const renderRow = (conn: ExternalSyncConnection) => {
    const plugin = pluginById.get(conn.type);
    const kind = busy[conn.id];
    const isRun = kind === "run";
    const [targets, counts, st] = [
      H.summarizeConnectionTarget(conn),
      H.extractLastSyncCounts(conn.lastSyncSummary),
      H.getConnectionStatusMeta(conn, isRun),
    ];
    const job =
      conn.lastSyncStatus === "success" &&
      H.asString(conn.lastSyncSummary?.compileJobId);
    const scope = targets.join(" · ");
    const syncTime = conn.lastSyncAt
      ? formatRelativeTime(conn.lastSyncAt)
      : null;
    const changes =
      counts &&
      [
        counts.added && `新增 ${counts.added}`,
        counts.updated && `更新 ${counts.updated}`,
        counts.deleted && `移除 ${counts.deleted}`,
      ]
        .filter(Boolean)
        .join("，");
    return (
      <div
        key={conn.id}
        className="@container px-5 py-4 transition-colors duration-150 hover:bg-[#FAFBFD] max-[640px]:px-4"
      >
        <div className="flex flex-wrap items-start gap-x-3 gap-y-3">
          <H.PlatformBrandEmblem
            pluginId={conn.type}
            category={plugin?.category ?? "custom"}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[#0F0F10]"
                title={conn.name}
              >
                {conn.name}
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 text-xs font-medium",
                  st.text,
                )}
              >
                <i className={cn("size-1.5 rounded-full", st.dot)} />
                {st.label}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-[#5C626E]">
              <span>
                {plugin ? H.getLocalizedPluginMeta(plugin).title : conn.type}
              </span>
              <span className="text-[#C8CDD8]" aria-hidden="true">
                ·
              </span>
              <span title={conn.syncSchedule ?? undefined}>
                {H.formatScheduleLabel(conn.syncSchedule)}
              </span>
              <span className="text-[#C8CDD8]" aria-hidden="true">
                ·
              </span>
              <span>
                {conn.syncMode === "incremental" ? "增量同步" : "全量同步"}
                {conn.autoCompile ? "并自动编译" : ""}
              </span>
              {conn.syncDeletions && (
                <span className="font-medium text-[#9A4A00]">
                  同步删除已开启
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 @max-[630px]:order-last @max-[630px]:w-full @max-[340px]:gap-1 @max-[340px]:[&>button]:px-1.5">
            {H.xbtn("同步记录", () => loadLogs(conn, 1, true))}
            {conn.lastSyncAt &&
              H.xbtn("查看原文", () => p.onOpenSources(conn.id))}
            {manage && (
              <Button
                size="xs"
                className="h-8 min-w-[96px] justify-center @max-[630px]:ml-auto"
                variant="outline"
                disabled={!!kind}
                onClick={() => void runAction(conn, "run")}
              >
                {H.ic(
                  isRun ? L.Loader2 : L.RefreshCw,
                  13,
                  isRun ? "animate-spin" : "",
                )}
                {isRun ? "同步中…" : "立即同步"}
              </Button>
            )}
            <DM.DropdownMenu>
              <DM.DropdownMenuTrigger
                aria-label={`更多操作 ${conn.name}`}
                className="size-8 text-[#5C626E] hover:text-[#0F0F10]"
                disabled={!!kind}
              >
                {H.ic(L.MoreHorizontal, 15)}
              </DM.DropdownMenuTrigger>
              <DM.DropdownMenuContent>
                {manage && (
                  <>
                    {mi(
                      L.Wrench,
                      kind === "test" ? "测试中..." : "测试连接",
                      () => void runAction(conn, "test"),
                      kind === "test",
                    )}
                    {conn.syncMode === "incremental" &&
                      mi(L.RefreshCw, "本次全量同步", () =>
                        setConfirmation({ conn, action: "full" }),
                      )}
                    {plugin &&
                      mi(L.Pencil, "编辑配置", () =>
                        setWiz({ open: true, plugin, editing: conn }),
                      )}
                    {mi(
                      conn.status === "paused" ? L.Play : L.Pause,
                      conn.status === "paused" ? "启用同步" : "暂停同步",
                      () => void runAction(conn, "toggle"),
                      kind === "toggle",
                    )}
                    <DM.DropdownMenuSeparator />
                    {mi(
                      L.Trash2,
                      "删除连接",
                      () => setConfirmation({ conn, action: "delete" }),
                      false,
                      true,
                    )}
                  </>
                )}
              </DM.DropdownMenuContent>
            </DM.DropdownMenu>
          </div>
          <div className="flex w-full flex-col gap-1.5 text-[13px] @min-[631px]:pl-12">
            {scope && (
              <div className="flex min-w-0 items-baseline gap-3">
                <span className="shrink-0 text-[#5C626E]">同步范围</span>
                <span className="min-w-0 break-words text-[#474B54] [overflow-wrap:anywhere]">
                  {scope}
                </span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[#5C626E]">上次同步</span>
              <span
                className="tabular-nums text-[#474B54]"
                title={
                  conn.lastSyncAt
                    ? new Date(conn.lastSyncAt).toLocaleString()
                    : undefined
                }
              >
                {syncTime ?? "尚未同步"}
              </span>
              {syncTime &&
                (conn.lastSyncStatus === "partial" ||
                  conn.lastSyncStatus === "success") && (
                  <span className="tabular-nums text-[#474B54]">
                    {changes || "内容无变化"}
                  </span>
                )}
              {job && p.onNavigateJobs && (
                <Button
                  variant="link"
                  size="xs"
                  className="h-auto gap-0.5 p-0"
                  onClick={() => p.onNavigateJobs?.(job)}
                >
                  查看编译任务 {H.ic(L.ArrowUpRight, 13)}
                </Button>
              )}
            </div>
            {conn.lastSyncSummary?.truncated === true && (
              <p className="m-0 text-xs font-medium text-[#9A4A00]">
                远端清单不完整，已暂停同步删除和自动编译。下次同步会重新核对全部资料。
              </p>
            )}
          </div>
        </div>
        {conn.errorMessage &&
          H.errBox(conn.errorMessage, "mt-3 py-2 text-xs @min-[631px]:ml-12")}
      </div>
    );
  };

  const openWiz = (plugin: ConnectorPluginManifest | null) =>
    setWiz({ open: true, plugin, editing: null });
  const copyTrace = (id: string) =>
    void navigator.clipboard
      .writeText(id)
      .then(() => p.onNotify(`已复制 ${id.slice(0, 12)}`, "info"))
      .catch(() => p.onNotify("复制失败", "error"));
  const onSaved = (saved: ExternalSyncConnection | null, runNow: boolean) => {
    setPage(1);
    void loadData(1).then(
      () => saved && runNow && void runAction(saved, "run"),
    );
  };

  const modals = (
    <>
      <SyncWizardSheet
        open={wiz.open}
        onOpenChange={(open) => setWiz((w) => ({ ...w, open }))}
        config={p.config}
        kb={p.kb}
        plugins={data.plugins}
        initialPlugin={wiz.plugin}
        editingConn={wiz.editing}
        connectedCountByType={countByType}
        onSaved={onSaved}
        onNotify={p.onNotify}
      />
      <SyncLogsDrawer
        open={logs.open}
        onOpenChange={(open) => setLogs((s) => ({ ...s, open }))}
        conn={logs.conn}
        logs={logs.items}
        pagination={logs.pg}
        loading={logs.loading}
        failed={logs.failed}
        onRefresh={() => logs.conn && loadLogs(logs.conn, logs.page)}
        onPageChange={(pg) => logs.conn && loadLogs(logs.conn, pg)}
        onCopyTraceId={copyTrace}
        onNavigateJobs={p.onNavigateJobs}
      />
      <AD.AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => !open && setConfirmation(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>
            {full ? "本次全量同步" : "删除同步连接"}「{confirmation?.conn.name}
            」？
          </AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            {full ? (
              <>
                重新读取当前范围内的全部资料，补齐本地缺失的原文。下次仍按原计划增量同步。
                {confirmation.conn.syncDeletions
                  ? "已开启同步删除，远端已移除的资料会从本库移除。"
                  : "本次不会移除已有资料。"}
                {confirmation.conn.autoCompile
                  ? "有内容变化时将自动编译。"
                  : "同步后需手动编译。"}
              </>
            ) : (
              "将停止自动同步并删除加密凭据，已生成的知识文档不受影响。"
            )}
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose>取消</AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive={!full || confirmation.conn.syncDeletions}
              data-agent-confirm={`${full ? "全量同步" : "删除"}知识库 ${p.kb.name} 的外部同步连接 ${confirmation?.conn.name ?? ""}`}
              onClick={confirmAction}
            >
              {full ? "确认全量同步" : "确认删除"}
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </>
  );

  const body = loadError ? (
    <PageState
      title="同步连接加载失败"
      description="请检查网络连接后重试。"
      retry={() => void loadData(page)}
    />
  ) : data.loading && !data.conns.length && !data.plugins.length ? (
    <Skeleton className="h-36 w-full rounded-[10px]" />
  ) : !data.conns.length && p.connectionId ? (
    <p className="text-sm text-[#474B54]">
      原同步连接已移除，已同步的资料仍可查阅。
    </p>
  ) : !data.conns.length ? (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-sm font-semibold tracking-[-0.01em] text-[#0F0F10]">
          选择来源平台
        </h2>
        <span className="text-xs tabular-nums text-[#5C626E]">
          共 {data.plugins.length} 个连接器
        </span>
      </div>
      {data.plugins.length ? (
        H.pluginList(data.plugins, "配置连接", openWiz, undefined, manage)
      ) : (
        <div className="rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] py-10 text-center text-sm text-[#5C626E]">
          暂无可用外部平台连接器。
        </div>
      )}
    </section>
  ) : (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-sm font-semibold tracking-[-0.01em] tabular-nums text-[#0F0F10]">
          已配置连接 ({data.pg?.total ?? data.conns.length})
        </h2>
      </div>
      <div className={H.LIST_BOX}>{data.conns.map(renderRow)}</div>
      {H.pagBar(data.pg, "外部同步连接分页导航", setPage, "pt-2")}
    </section>
  );

  return (
    <PageShell>
      <PageHeader
        title="同步连接"
        icon={<L.Cable size={17} aria-hidden />}
        meta={p.kb.name}
        actions={
          <>
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={data.loading}
              aria-label="刷新同步连接"
              onClick={() => void loadData(page)}
            >
              {H.ic(L.RefreshCw, 14, data.loading ? "animate-spin" : "")}
            </Button>
            {manage && !p.connectionId && data.conns.length > 0 && (
              <Button size="sm" onClick={() => openWiz(null)}>
                <L.Plus size={14} aria-hidden />
                添加连接
              </Button>
            )}
          </>
        }
      />
      <ScrollArea className="min-h-0 flex-1 bg-white">
        <div className="mx-auto w-full max-w-[1120px] space-y-5 px-8 py-7 max-[860px]:px-4 max-[860px]:py-5">
          {p.connectionId && (
            <div className="flex items-center justify-between border-b border-[#E4E6EB] pb-3 text-sm text-[#474B54]">
              原始资料所属连接
              <Button variant="outline" size="xs" onClick={p.onShowAll}>
                查看全部连接
              </Button>
            </div>
          )}
          {body}
          {!loadError &&
            !data.loading &&
            !data.conns.length &&
            !p.connectionId && (
              <p className="m-0 text-[13px] leading-relaxed text-[#5C626E]">
                同步后可核对原始资料，或选择自动编译成 OKF 文档。
                <Button
                  size="xs"
                  className="px-1"
                  variant="link"
                  onClick={() => p.onOpenSources()}
                >
                  查看原始资料
                </Button>
              </p>
            )}
        </div>
      </ScrollArea>
      {modals}
    </PageShell>
  );
}
