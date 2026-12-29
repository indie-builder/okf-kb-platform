import * as L from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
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
  SyncConnectionListResponse,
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

export function ExternalSyncPanel(p: ExternalSyncPanelProps) {
  const manage = p.canManageSync ?? true;
  const emb = p.embedded ?? false;
  const focus = p.focusSync ?? false;
  const [data, setData] = useState({
    plugins: [] as ConnectorPluginManifest[],
    conns: [] as ExternalSyncConnection[],
    pg: undefined as PaginationMeta | undefined,
    loading: true,
  });
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(focus);
  const [wiz, setWiz] = useState({
    open: false,
    plugin: null as ConnectorPluginManifest | null,
    editing: null as ExternalSyncConnection | null,
  });
  const [busy, setBusy] = useState<{
    id: string;
    kind: "run" | "test" | "toggle";
  } | null>(null);
  const [del, setDel] = useState<ExternalSyncConnection | null>(null);
  const [logs, setLogs] = useState({
    open: false,
    conn: null as ExternalSyncConnection | null,
    items: [] as SyncRunLog[],
    pg: undefined as PaginationMeta | undefined,
    page: 1,
    loading: false,
  });

  const stripRef = useRef<HTMLElement | null>(null);
  const sig = (p.openWizardSignal ?? 0) + (p.openAddSignal ?? 0);
  const ref = useRef({ p, scrolled: false, sig });
  ref.current.p = p;
  const pluginById = useMemo(
    () => new Map(data.plugins.map((pl) => [pl.id, pl])),
    [data.plugins],
  );
  const countByType = new Map<string, number>();
  for (const c of data.conns)
    countByType.set(c.type, (countByType.get(c.type) ?? 0) + 1);

  const loadData = useCallback(
    async (pg = page) => {
      setData((d) => ({ ...d, loading: true }));
      const [plugins, cRes] = await Promise.all([
        api
          .listConnectorPlugins(p.config)
          .catch((): ConnectorPluginManifest[] => []),
        api
          .listSyncConnections(p.config, p.kb.id, {
            page: pg,
            pageSize: emb ? 50 : 12,
          })
          .catch((): SyncConnectionListResponse => ({ connections: [] })),
      ]);
      setData({
        plugins,
        conns: cRes.connections,
        pg: cRes.pagination,
        loading: false,
      });
      ref.current.p.onPluginsLoaded?.(plugins);
      ref.current.p.onConnectionsCountChange?.(
        cRes.pagination?.total ?? cRes.connections.length,
      );
    },
    [p.config, p.kb.id, page, emb],
  );

  useEffect(() => {
    void loadData(page);
  }, [loadData, page, p.refreshSignal]);
  useEffect(() => {
    if (focus) setExpanded(true);
    if (
      emb &&
      focus &&
      !data.loading &&
      !ref.current.scrolled &&
      stripRef.current
    ) {
      ref.current.scrolled = true;
      stripRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [emb, focus, data.loading, data.conns.length]);
  useEffect(() => {
    if (sig === ref.current.sig) return;
    ref.current.sig = sig;
    if (manage)
      setWiz({
        open: true,
        editing: null,
        plugin: p.openWizardPluginId
          ? (pluginById.get(p.openWizardPluginId) ?? null)
          : null,
      });
  }, [sig, p.openWizardPluginId, pluginById, manage]);

  const runAction = async (
    conn: ExternalSyncConnection,
    kind: "run" | "test" | "toggle",
  ) => {
    if (!manage) return;
    setBusy({ id: conn.id, kind });
    try {
      if (kind === "run") {
        const { syncRun: r, compileJob } = await api.runSyncConnection(
          p.config,
          p.kb.id,
          conn.id,
        );
        const sp = Boolean(compileJob || r.compileJobId);
        p.onNotify(
          `「${conn.name}」同步完成（+${r.itemsAdded}/~${r.itemsUpdated}/-${r.itemsDeleted}）${sp ? "，已触发编译" : ""}`,
          "success",
        );
        await loadData(page);
        p.onSyncCompleted(sp);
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
      setBusy(null);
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
      .catch((e) => {
        p.onNotify(H.errMessage(e, "加载日志失败"), "error");
        setLogs((s) => ({ ...s, loading: false }));
      });
  };

  const confirmDel = () => {
    const t = del;
    setDel(null);
    if (!t || !manage) return;
    void api
      .deleteSyncConnection(p.config, p.kb.id, t.id)
      .then(() => {
        p.onNotify(`已删除「${t.name}」`, "info");
        if (data.conns.length === 1 && page > 1)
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

  const renderRow = (conn: ExternalSyncConnection, compact: boolean) => {
    const plugin = pluginById.get(conn.type);
    const kind = busy?.id === conn.id ? busy.kind : undefined;
    const isRun = kind === "run";
    const [targets, counts, st] = [
      H.summarizeConnectionTarget(conn),
      H.extractLastSyncCounts(conn.lastSyncSummary),
      H.getConnectionStatusMeta(conn, isRun),
    ];
    const extra = compact
      ? ""
      : ` · ${conn.syncMode === "incremental" ? "增量" : "全量"}${conn.autoCompile ? " · 自动编译" : ""}${conn.configSummary.hasToken || conn.configSummary.hasAppSecret ? " · 已加密" : ""}`;
    const meta = `${H.formatScheduleLabel(conn.syncSchedule)}${extra} · 最近：${conn.lastSyncAt ? formatRelativeTime(conn.lastSyncAt) : "未同步"}${counts ? ` · +${counts.added}/~${counts.updated}/-${counts.deleted}` : ""}`;
    return (
      <div
        key={conn.id}
        className={cn(
          "space-y-1.5 hover:bg-slate-50",
          compact ? "px-3.5 py-2.5" : "px-4 py-3.5",
        )}
      >
        <div className="flex flex-wrap items-center gap-3">
          <H.PlatformBrandEmblem
            pluginId={conn.type}
            category={plugin?.category ?? "custom"}
          />
          <div className="min-w-0 flex-1 text-xs">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="truncate text-sm font-semibold text-gray-950">
                {conn.name}
              </span>
              <span className="text-gray-500">
                {plugin ? H.getLocalizedPluginMeta(plugin).title : conn.type}
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1 font-medium",
                  st.text,
                )}
              >
                <i className={cn("size-1.5 rounded-full", st.dot)} />
                {st.label}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-gray-500">
              {(compact ? targets.slice(0, 2) : targets).map((s) => (
                <span
                  key={s}
                  className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-600"
                >
                  {s}
                </span>
              ))}
              <span>{meta}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {manage &&
              H.xbtn(
                <>
                  {H.ic(
                    isRun ? L.Loader2 : L.Play,
                    12,
                    isRun ? "animate-spin" : "",
                  )}
                  {isRun ? "同步中..." : "立即同步"}
                </>,
                () => void runAction(conn, "run"),
                isRun,
              )}
            <DM.DropdownMenu>
              <DM.DropdownMenuTrigger
                aria-label={`更多操作 ${conn.name}`}
                className="text-gray-400 hover:text-gray-950"
              >
                {H.ic(L.MoreHorizontal, 15)}
              </DM.DropdownMenuTrigger>
              <DM.DropdownMenuContent>
                {mi(L.ScrollText, "同步日志", () => loadLogs(conn, 1, true))}
                {manage && (
                  <>
                    {mi(
                      L.Wrench,
                      kind === "test" ? "测试中..." : "测试连接",
                      () => void runAction(conn, "test"),
                      kind === "test",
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
                    {mi(L.Trash2, "删除连接", () => setDel(conn), false, true)}
                  </>
                )}
              </DM.DropdownMenuContent>
            </DM.DropdownMenu>
          </div>
        </div>
        {conn.errorMessage &&
          H.errBox(conn.errorMessage, "ml-12 rounded-lg py-1.5 text-[11.5px]")}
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
        onRefresh={() => logs.conn && loadLogs(logs.conn, logs.page)}
        onPageChange={(pg) => logs.conn && loadLogs(logs.conn, pg)}
        onCopyTraceId={copyTrace}
        onNavigateJobs={p.onNavigateQuality ?? p.onNavigateJobs}
      />
      <AD.AlertDialog
        open={del !== null}
        onOpenChange={(o) => !o && setDel(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>
            确认删除同步连接「{del?.name ?? ""}」？
          </AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            将停止自动同步并删除加密凭据，已生成的知识文档不受影响。
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose>取消</AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`删除知识库 ${p.kb.name} 的外部同步连接 ${del?.name ?? ""}`}
              onClick={confirmDel}
            >
              确认删除
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </>
  );

  if (emb) {
    const visible =
      expanded || data.conns.length <= 3 ? data.conns : data.conns.slice(0, 3);
    const hidden = Math.max(0, data.conns.length - 3);
    return (
      <>
        {data.conns.length > 0 ? (
          <section
            ref={stripRef}
            className={cn(
              "border-b border-gray-200 px-6 py-3.5 max-[860px]:px-4",
              focus ? "bg-blue-50/40" : "bg-gray-50/70",
            )}
          >
            <div className="mb-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-gray-950">
                {H.ic(L.Plug, 13, "text-gray-500")}自动同步通道 (
                {data.pg?.total ?? data.conns.length})
              </div>
              {hidden > 0 &&
                H.xbtn(expanded ? "收起" : `展开其余 ${hidden} 个`, () =>
                  setExpanded((v) => !v),
                )}
            </div>
            <div className={H.LIST_BOX}>
              {visible.map((c) => renderRow(c, true))}
            </div>
          </section>
        ) : !data.loading && !p.emptySources && focus ? (
          <section
            ref={stripRef}
            className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-200 bg-blue-50/40 px-6 py-3 text-xs max-[860px]:px-4"
          >
            <span className="flex items-center gap-2 font-medium text-gray-950">
              {H.ic(L.Plug, 14, "text-blue-600")}尚未配置自动同步通道
            </span>
            {manage && H.xbtn("连接外部平台", () => openWiz(null))}
          </section>
        ) : null}
        {modals}
      </>
    );
  }

  const body =
    data.loading && !data.conns.length && !data.plugins.length ? (
      <Skeleton className="h-36 w-full rounded-xl" />
    ) : !data.conns.length ? (
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="m-0 text-sm font-semibold text-gray-950">
            选择同步平台
          </h2>
          <span className="text-xs text-gray-500">
            共 {data.plugins.length} 个连接器
          </span>
        </div>
        {data.plugins.length ? (
          H.pluginList(data.plugins, "接入配置", openWiz, undefined, manage)
        ) : (
          <div className="rounded-xl border border-gray-200 bg-gray-50 py-10 text-center text-sm text-gray-500">
            暂无可用外部平台连接器。
          </div>
        )}
      </section>
    ) : (
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="m-0 text-sm font-semibold text-gray-950">
            已接入的同步通道 ({data.pg?.total ?? data.conns.length})
          </h2>
          {manage &&
            p.openAddSignal === undefined &&
            p.openWizardSignal === undefined &&
            H.xbtn(<>{H.ic(L.Plus, 12)}添加同步通道</>, () => openWiz(null))}
        </div>
        <div className={H.LIST_BOX}>
          {data.conns.map((c) => renderRow(c, false))}
        </div>
        {H.pagBar(data.pg, "外部同步连接分页导航", setPage, "pt-2")}
      </section>
    );

  return (
    <ScrollArea className="min-h-0 flex-1 bg-white">
      <div className="mx-auto w-full max-w-[960px] space-y-6 px-6 py-6 max-[860px]:px-4 max-[860px]:py-5">
        {body}
      </div>
      {modals}
    </ScrollArea>
  );
}
