import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, getApiConnectionScope } from "@/api";
import {
  PageHeader,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { usePermissions } from "@/lib/auth-context";
import {
  isTerminalAccessError,
  kbSyncConnectionsQuery,
  purgeKbSyncCache,
  purgeQueryData,
  qk,
  syncRunLogsQuery,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import type { ApiConfig, ExternalSyncConnection, KnowledgeBase } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import * as H from "./sync/sync-helpers";
import { SyncLogsDrawer } from "./sync/SyncLogsDrawer";

interface ExternalSyncPanelProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  connectionId?: string;
  onShowAll: () => void;
  onOpenSources: (connectionId?: string) => void;
  onNavigateJobs?: (id: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const isAccessDeniedError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

export function ExternalSyncPanel(p: ExternalSyncPanelProps) {
  const queryClient = useQueryClient();
  const { hasPermission } = usePermissions(p.kb.workspaceId);
  const canReadKb = hasPermission("kb:read");
  const scope = `${p.kb.id}:${p.connectionId ?? ""}`;
  const [pageState, setPageState] = useState({ scope, page: 1 });
  const page = pageState.scope === scope ? pageState.page : 1;
  const setPage = (next: number) => setPageState({ scope, page: next });
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [syncDenied, setSyncDenied] = useState<{
    scope: string;
    message: string;
  } | null>(null);
  const handledDeniedAtRef = useRef<Map<string, number>>(new Map());
  const [logs, setLogs] = useState<{
    kbId: string;
    open: boolean;
    conn: ExternalSyncConnection | null;
    page: number;
  }>({
    kbId: p.kb.id,
    open: false,
    conn: null,
    page: 1,
  });

  const provisionCmd = `okfkb sync provision github --kb ${p.kb.id} --repo-url <repo> --wait`;
  const syncScope = `${getApiConnectionScope(p.config)}:${p.kb.id}`;
  const syncDeniedActive = syncDenied?.scope === syncScope;

  const connsQuery = useQuery({
    ...kbSyncConnectionsQuery(p.config, p.kb.id, {
      page,
      pageSize: 12,
      q: p.connectionId,
    }),
    enabled: !syncDeniedActive,
  });
  const connsDenied =
    !syncDeniedActive &&
    !connsQuery.isFetching &&
    connsQuery.isError &&
    isAccessDeniedError(connsQuery.error);
  const connsNotFound =
    !syncDeniedActive &&
    connsQuery.isError &&
    isTerminalAccessError(connsQuery.error) &&
    !isAccessDeniedError(connsQuery.error);
  const connsBlocked = syncDeniedActive || connsDenied || connsNotFound;
  const connsForbidden = syncDeniedActive || connsDenied;
  const hasConnsData = !connsBlocked && connsQuery.data !== undefined;
  const conns = hasConnsData ? connsQuery.data.connections : [];
  const pg = hasConnsData ? connsQuery.data.pagination : undefined;
  const loadError =
    !connsQuery.isFetching &&
    (syncDeniedActive || (connsQuery.isError && !hasConnsData));
  const loading = !loadError && (connsQuery.isPending || connsQuery.isFetching);
  const refreshError =
    !syncDeniedActive &&
    connsQuery.isError &&
    !connsQuery.isFetching &&
    hasConnsData;

  useEffect(() => {
    if (!connsNotFound) return;
    purgeQueryData(
      queryClient,
      qk.kbSyncConnections(p.config, p.kb.id, {
        page,
        pageSize: 12,
        q: p.connectionId,
      }),
    );
  }, [
    connsNotFound,
    connsQuery.errorUpdatedAt,
    p.config,
    p.kb.id,
    page,
    p.connectionId,
    queryClient,
  ]);

  const logsOpen = logs.kbId === p.kb.id && logs.open;
  const selectedConn = logs.kbId === p.kb.id ? logs.conn : null;
  const logsPage = logs.kbId === p.kb.id ? logs.page : 1;
  const selectedConnId = selectedConn?.id ?? "";

  const logsQuery = useQuery({
    ...syncRunLogsQuery(p.config, p.kb.id, selectedConnId, {
      page: logsPage,
      pageSize: 15,
    }),
    enabled: logsOpen && Boolean(selectedConnId) && !syncDeniedActive,
  });
  const logsDenied =
    logsOpen &&
    Boolean(selectedConnId) &&
    !syncDeniedActive &&
    !logsQuery.isFetching &&
    logsQuery.isError &&
    isAccessDeniedError(logsQuery.error);
  const logsNotFound =
    Boolean(selectedConnId) &&
    !syncDeniedActive &&
    logsQuery.isError &&
    isTerminalAccessError(logsQuery.error) &&
    !isAccessDeniedError(logsQuery.error);
  const logsBlocked =
    Boolean(selectedConnId) && (syncDeniedActive || logsDenied || logsNotFound);
  const logsForbidden =
    Boolean(selectedConn) && (syncDeniedActive || logsDenied);
  const hasLogsData =
    Boolean(selectedConn) && !logsBlocked && logsQuery.data !== undefined;
  const logsFailed =
    Boolean(selectedConn) &&
    !logsQuery.isFetching &&
    (syncDeniedActive || (logsQuery.isError && !hasLogsData));
  const logsRefreshError =
    Boolean(selectedConn) &&
    !syncDeniedActive &&
    logsQuery.isError &&
    !logsQuery.isFetching &&
    hasLogsData
      ? "同步记录刷新失败，当前展示上次加载结果。"
      : null;

  useEffect(() => {
    const deniedEntries: Array<[string, number, string]> = [
      ...(connsDenied && connsQuery.errorUpdatedAt > 0
        ? ([
            [
              `${syncScope}:conns:${page}:${p.connectionId ?? ""}`,
              connsQuery.errorUpdatedAt,
              H.errMessage(
                connsQuery.error,
                "当前账号没有查看同步连接的权限。",
              ),
            ],
          ] as Array<[string, number, string]>)
        : []),
      ...(logsDenied && logsQuery.errorUpdatedAt > 0
        ? ([
            [
              `${syncScope}:logs:${selectedConnId}:${logsPage}`,
              logsQuery.errorUpdatedAt,
              H.errMessage(logsQuery.error, "当前账号没有查看同步记录的权限。"),
            ],
          ] as Array<[string, number, string]>)
        : []),
    ];
    const freshEntries = deniedEntries.filter(
      ([key, at]) => at > (handledDeniedAtRef.current.get(key) ?? 0),
    );
    if (!freshEntries.length) return;
    freshEntries.forEach(([key, at]) =>
      handledDeniedAtRef.current.set(key, at),
    );
    setSyncDenied({ scope: syncScope, message: freshEntries[0][2] });
    purgeKbSyncCache(queryClient, p.config, p.kb.id);
  }, [
    p.config,
    p.kb.id,
    syncScope,
    p.connectionId,
    page,
    selectedConnId,
    logsPage,
    connsDenied,
    connsQuery.error,
    connsQuery.errorUpdatedAt,
    logsDenied,
    logsQuery.error,
    logsQuery.errorUpdatedAt,
    queryClient,
  ]);

  useEffect(() => {
    if (!selectedConnId || !logsNotFound) return;
    purgeQueryData(
      queryClient,
      qk.syncRunLogs(p.config, p.kb.id, selectedConnId, {
        page: logsPage,
        pageSize: 15,
      }),
    );
  }, [
    logsNotFound,
    logsQuery.errorUpdatedAt,
    p.config,
    p.kb.id,
    selectedConnId,
    logsPage,
    queryClient,
  ]);

  const retryConnections = () => {
    setSyncDenied(null);
    void Promise.all([
      connsQuery.refetch(),
      ...(logsOpen && selectedConnId ? [logsQuery.refetch()] : []),
    ]);
  };

  const retryLogs = () => {
    const recoverConnections = syncDeniedActive || connsDenied;
    setSyncDenied(null);
    void Promise.all([
      logsQuery.refetch(),
      ...(recoverConnections ? [connsQuery.refetch()] : []),
    ]);
  };

  const openLogs = (conn: ExternalSyncConnection) => {
    setLogs({ kbId: p.kb.id, open: true, conn, page: 1 });
  };

  const copyTrace = (id: string) =>
    void navigator.clipboard
      .writeText(id)
      .then(() => p.onNotify(`已复制 ${id.slice(0, 12)}`, "info"))
      .catch(() => p.onNotify("复制失败", "error"));

  const copyProvisionCmd = () =>
    void navigator.clipboard
      .writeText(provisionCmd)
      .then(() => {
        setCopiedCmd(true);
        p.onNotify("已复制同步接入命令", "success");
        window.setTimeout(() => setCopiedCmd(false), 1800);
      })
      .catch(() => p.onNotify("复制失败，请检查剪贴板权限", "error"));

  const renderRow = (conn: ExternalSyncConnection) => {
    const targets = H.summarizeConnectionTarget(conn);
    const counts = H.extractLastSyncCounts(conn.lastSyncSummary);
    const st = H.getConnectionStatusMeta(conn);
    const job = H.asString(conn.lastSyncSummary?.compileJobId);
    const traceId = H.asString(conn.lastSyncSummary?.traceId);
    const truncationMsg = H.formatTruncationReason(conn.lastSyncSummary);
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
    const hasAutoBadges =
      conn.autoCompile ||
      conn.autoGenerateScenarios ||
      Boolean(conn.autoEvalSuiteId);

    return (
      <div
        key={conn.id}
        className="@container px-5 py-4 transition-colors duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-hover max-[640px]:px-4"
      >
        <div className="flex flex-wrap items-start gap-x-3 gap-y-3">
          <H.PlatformBrandEmblem pluginId={conn.type} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className="truncate text-[14px] font-semibold tracking-normal text-foreground"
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
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground">
              <span>{H.getConnectorLabel(conn.type)}</span>
              <span className="text-border-strong" aria-hidden="true">
                ·
              </span>
              <span title={conn.syncSchedule ?? undefined}>
                {H.formatScheduleLabel(conn.syncSchedule)}
              </span>
              <span className="text-border-strong" aria-hidden="true">
                ·
              </span>
              <span>
                {conn.syncMode === "incremental" ? "增量同步" : "全量同步"}
              </span>
              {conn.syncDeletions && (
                <span className="font-medium text-warn">同步删除已开启</span>
              )}
            </div>
            {hasAutoBadges && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {conn.autoCompile && <Badge variant="accent">自动编译</Badge>}
                {conn.autoGenerateScenarios && (
                  <Badge variant="secondary">自动生成场景</Badge>
                )}
                {conn.autoEvalSuiteId && (
                  <Badge variant="secondary" title={conn.autoEvalSuiteId}>
                    自动评测
                  </Badge>
                )}
              </div>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 @max-[630px]:order-last @max-[630px]:w-full">
            {H.xbtn("同步记录", () => openLogs(conn))}
            {canReadKb &&
              conn.lastSyncAt &&
              H.xbtn("查看原文", () => p.onOpenSources(conn.id))}
          </div>
          <div className="flex w-full flex-col gap-1.5 text-[13px] @min-[631px]:pl-12">
            {scope && (
              <div className="flex min-w-0 items-baseline gap-3">
                <span className="shrink-0 text-muted-foreground">同步范围</span>
                <span className="min-w-0 break-words text-text-secondary [overflow-wrap:anywhere]">
                  {scope}
                </span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-muted-foreground">上次同步</span>
              <span
                className="tabular-nums text-text-secondary"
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
                  <span className="tabular-nums text-text-secondary">
                    {changes || "内容无变化"}
                  </span>
                )}
              {traceId && (
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-mono text-xs text-text-secondary transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] hover:bg-surface-hover hover:text-foreground motion-reduce:active:scale-100"
                  aria-label="复制跟踪 ID"
                  title={traceId}
                  onClick={() => copyTrace(traceId)}
                >
                  {H.ic(L.Copy, 11)}
                  {traceId.slice(0, 10)}
                </button>
              )}
              {canReadKb && job && p.onNavigateJobs && (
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
            {truncationMsg && (
              <p className="m-0 text-xs font-medium text-warn">
                {truncationMsg}
              </p>
            )}
          </div>
        </div>
        {conn.errorMessage &&
          H.errBox(conn.errorMessage, "mt-3 py-2 text-xs @min-[631px]:ml-12")}
      </div>
    );
  };

  const cliBanner = (centered = false) => (
    <section
      aria-label="CLI 与 MCP 同步接入"
      className={cn(
        "rounded-[12px] border border-border-subtle bg-surface-subtle/60 p-3.5 text-left",
        centered && "mx-auto w-full max-w-[600px]",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          {H.ic(L.Terminal, 14, "shrink-0 text-muted-foreground")}
          <span>通过 CLI 或 MCP 配置并触发外围同步</span>
        </div>
        <span className="text-xs text-muted-foreground">
          MCP：
          <code className="rounded-[6px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
            kb_sync_upsert
          </code>{" "}
          /{" "}
          <code className="rounded-[6px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[11.5px] text-foreground">
            kb_sync_provision
          </code>
        </span>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[8px] border border-border-subtle bg-surface px-3 py-2">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12px] leading-5 text-foreground select-all">
          {provisionCmd}
        </code>
        <Button
          variant="outline"
          size="xs"
          className="h-7 shrink-0 gap-1.5 px-2.5 text-[12px]"
          onClick={copyProvisionCmd}
        >
          {H.ic(
            copiedCmd ? L.Check : L.Copy,
            12,
            copiedCmd ? "text-ok" : "text-muted-foreground",
          )}
          {copiedCmd ? "已复制" : "复制命令"}
        </Button>
      </div>
      <p className="m-0 mt-2 text-xs text-muted-foreground">
        支持 GitHub、GitLab、飞书/Lark 与网页抓取（
        <code className="font-mono text-foreground">
          okfkb sync provision web-crawl --kb {p.kb.id} --seed-url &lt;url&gt;
          --wait
        </code>
        ）。Web 端仅展示只读同步遥测。
      </p>
    </section>
  );

  const body = loadError ? (
    <PageState
      icon={connsForbidden ? H.ic(L.Shield, 20) : undefined}
      title={connsForbidden ? "没有权限查看同步连接" : "同步连接加载失败"}
      description={
        syncDeniedActive
          ? syncDenied.message
          : connsBlocked
            ? H.errMessage(
                connsQuery.error,
                connsForbidden
                  ? "当前账号没有查看同步连接的权限。"
                  : "无法访问该知识库的同步连接。",
              )
            : "请检查网络连接后重试。"
      }
      retry={retryConnections}
    />
  ) : loading && !conns.length ? (
    <Skeleton className="h-36 w-full rounded-[10px]" />
  ) : !conns.length && p.connectionId ? (
    <div className="space-y-4">
      {refreshError && H.errBox("同步连接刷新失败，当前展示上次加载结果。")}
      <p className="text-sm text-text-secondary">
        原同步连接已移除，已同步的资料仍可查阅。
      </p>
    </div>
  ) : !conns.length ? (
    <div className="space-y-4">
      {refreshError && H.errBox("同步连接刷新失败，当前展示上次加载结果。")}
      <PageState
        className="min-h-72"
        icon={H.ic(L.Cable, 21)}
        title="暂未配置外部同步连接"
        description="使用 CLI 或 MCP 接入代码仓库、协同文档或网页抓取后，可在此追踪同步状态、日志与编译任务。"
      >
        <div className="flex w-full flex-col items-center gap-3">
          {cliBanner(true)}
          {canReadKb && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => p.onOpenSources()}
            >
              查看原始资料
            </Button>
          )}
        </div>
      </PageState>
    </div>
  ) : (
    <section className="space-y-4">
      {refreshError && H.errBox("同步连接刷新失败，当前展示上次加载结果。")}
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-[15px] font-semibold tracking-normal tabular-nums text-foreground">
          已配置连接 ({pg?.total ?? conns.length})
        </h2>
      </div>
      <div className={H.LIST_BOX}>{conns.map(renderRow)}</div>
      {H.pagBar(pg, "外部同步连接分页导航", setPage, "pt-1")}
      {!p.connectionId && cliBanner()}
    </section>
  );

  return (
    <PageShell>
      <PageHeader
        title="同步连接"
        icon={<L.Cable size={17} aria-hidden />}
        count={pg?.total ?? (conns.length || undefined)}
        meta={p.kb.name}
        actions={
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={loading}
            aria-label="刷新同步连接"
            onClick={retryConnections}
          >
            {H.ic(L.RefreshCw, 14, loading ? "animate-spin" : "")}
          </Button>
        }
      />
      <ScrollArea className="min-h-0 flex-1 bg-surface">
        <div className="mx-auto w-full max-w-[1120px] space-y-5 px-4 py-5 min-[860px]:px-6 min-[860px]:py-7">
          {p.connectionId && (
            <div className="flex items-center justify-between border-b border-border-subtle pb-3 text-sm text-text-secondary">
              原始资料所属连接
              <Button variant="outline" size="xs" onClick={p.onShowAll}>
                查看全部连接
              </Button>
            </div>
          )}
          {body}
        </div>
      </ScrollArea>
      <SyncLogsDrawer
        open={logsOpen}
        onOpenChange={(open) =>
          setLogs((s) =>
            s.kbId === p.kb.id
              ? { ...s, open }
              : { kbId: p.kb.id, open: false, conn: null, page: 1 },
          )
        }
        conn={selectedConn}
        logs={hasLogsData ? logsQuery.data.logs : []}
        pagination={hasLogsData ? logsQuery.data.pagination : undefined}
        loading={
          logsOpen &&
          Boolean(selectedConn) &&
          !logsFailed &&
          (logsQuery.isPending || logsQuery.isFetching)
        }
        failed={logsFailed}
        forbidden={logsForbidden}
        errorMessage={
          logsFailed && logsBlocked
            ? syncDeniedActive
              ? syncDenied.message
              : H.errMessage(logsQuery.error, "无法访问该连接的同步记录。")
            : null
        }
        refreshError={logsRefreshError}
        onRefresh={retryLogs}
        onPageChange={(nextPage) =>
          setLogs((s) => (s.kbId === p.kb.id ? { ...s, page: nextPage } : s))
        }
        onCopyTraceId={copyTrace}
        onNavigateJobs={canReadKb ? p.onNavigateJobs : undefined}
      />
    </PageShell>
  );
}
