import * as L from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import * as api from "@/api";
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
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ExternalSyncConnection,
  KnowledgeBase,
  PaginationMeta,
  SyncRunLog,
} from "@/types";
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

export function ExternalSyncPanel(p: ExternalSyncPanelProps) {
  const { hasPermission } = usePermissions(p.kb.workspaceId);
  const canReadKb = hasPermission("kb:read");
  const [loadError, setLoadError] = useState(false);
  const [data, setData] = useState({
    conns: [] as ExternalSyncConnection[],
    pg: undefined as PaginationMeta | undefined,
    loading: true,
  });
  const [page, setPage] = useState(1);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [logs, setLogs] = useState({
    open: false,
    conn: null as ExternalSyncConnection | null,
    items: [] as SyncRunLog[],
    pg: undefined as PaginationMeta | undefined,
    page: 1,
    loading: false,
    failed: false,
  });

  const provisionCmd = `okfkb sync provision github --kb ${p.kb.id} --repo-url <repo> --wait`;

  const loadData = useCallback(
    async (pg: number) => {
      setData((d) => ({ ...d, loading: true }));
      setLoadError(false);
      await api
        .listSyncConnections(p.config, p.kb.id, {
          page: pg,
          pageSize: 12,
          q: p.connectionId,
        })
        .then(
          (r) => {
            setData({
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
        className="@container px-5 py-4 transition-colors duration-150 hover:bg-surface-subtle max-[640px]:px-4"
      >
        <div className="flex flex-wrap items-start gap-x-3 gap-y-3">
          <H.PlatformBrandEmblem pluginId={conn.type} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className="truncate text-[15px] font-semibold tracking-[-0.01em] text-foreground"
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
            {H.xbtn("同步记录", () => loadLogs(conn, 1, true))}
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
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-1.5 py-0.5 font-mono text-xs text-text-secondary transition-colors duration-150 hover:bg-surface-subtle hover:text-foreground"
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

  const cliBanner = (
    <section
      aria-label="CLI 与 MCP 同步接入"
      className="rounded-[10px] border border-border bg-surface-subtle px-4 py-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          {H.ic(L.Terminal, 14, "shrink-0 text-muted-foreground")}
          <span>通过 CLI 或 MCP 配置并触发外围同步</span>
        </div>
        <span className="text-xs text-muted-foreground">
          MCP：
          <code className="rounded-[4px] border border-border bg-surface px-1 py-0.5 font-mono text-[11.5px] text-foreground">
            kb_sync_upsert
          </code>{" "}
          /{" "}
          <code className="rounded-[4px] border border-border bg-surface px-1 py-0.5 font-mono text-[11.5px] text-foreground">
            kb_sync_provision
          </code>
        </span>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-[8px] border border-border bg-surface px-3 py-2">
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
      title="同步连接加载失败"
      description="请检查网络连接后重试。"
      retry={() => void loadData(page)}
    />
  ) : data.loading && !data.conns.length ? (
    <Skeleton className="h-36 w-full rounded-[10px]" />
  ) : !data.conns.length && p.connectionId ? (
    <p className="text-sm text-text-secondary">
      原同步连接已移除，已同步的资料仍可查阅。
    </p>
  ) : !data.conns.length ? (
    <div className="space-y-4">
      <PageState
        className="min-h-56"
        icon={H.ic(L.Cable, 21)}
        title="暂未配置外部同步连接"
        description="使用 CLI 或 MCP 接入代码仓库、协同文档或网页抓取后，可在此追踪同步状态、日志与编译任务。"
      >
        {canReadKb && (
          <Button variant="outline" size="sm" onClick={() => p.onOpenSources()}>
            查看原始资料
          </Button>
        )}
      </PageState>
      {cliBanner}
    </div>
  ) : (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-sm font-semibold tracking-[-0.01em] tabular-nums text-foreground">
          已配置连接 ({data.pg?.total ?? data.conns.length})
        </h2>
      </div>
      <div className={H.LIST_BOX}>{data.conns.map(renderRow)}</div>
      {H.pagBar(data.pg, "外部同步连接分页导航", setPage, "pt-1")}
      {!p.connectionId && cliBanner}
    </section>
  );

  return (
    <PageShell>
      <PageHeader
        title="同步连接"
        icon={<L.Cable size={17} aria-hidden />}
        count={data.pg?.total ?? (data.conns.length || undefined)}
        meta={p.kb.name}
        actions={
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={data.loading}
            aria-label="刷新同步连接"
            onClick={() => void loadData(page)}
          >
            {H.ic(L.RefreshCw, 14, data.loading ? "animate-spin" : "")}
          </Button>
        }
      />
      <ScrollArea className="min-h-0 flex-1 bg-surface">
        <div className="mx-auto w-full max-w-[1120px] space-y-5 px-8 py-7 max-[860px]:px-4 max-[860px]:py-5">
          {p.connectionId && (
            <div className="flex items-center justify-between border-b border-border pb-3 text-sm text-text-secondary">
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
        onNavigateJobs={canReadKb ? p.onNavigateJobs : undefined}
      />
    </PageShell>
  );
}
