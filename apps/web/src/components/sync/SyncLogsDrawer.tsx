import * as L from "lucide-react";
import { PageState } from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/drawer";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import * as T from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type {
  ExternalSyncConnection,
  PaginationMeta,
  SyncRunLog,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import * as H from "./sync-helpers";

interface SyncLogsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conn: ExternalSyncConnection | null;
  logs: SyncRunLog[];
  pagination?: PaginationMeta;
  loading: boolean;
  failed: boolean;
  forbidden?: boolean;
  errorMessage?: string | null;
  refreshError?: string | null;
  onRefresh: () => void;
  onPageChange: (page: number) => void;
  onCopyTraceId: (traceId: string) => void;
  onNavigateJobs?: (id: string) => void;
}

const COLS = [
  "状态",
  "触发 / 模式",
  "变更统计",
  "依据变更 / 编译任务",
  "Trace ID",
  "开始时间",
];
const BTN =
  "inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-mono text-[12px] transition-[transform,scale,background-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100";

export function SyncLogsDrawer(p: SyncLogsDrawerProps) {
  const Td = T.TableCell;

  const row = (log: SyncRunLog) => {
    const job = log.compileJobId;
    const v =
      log.status === "success"
        ? "success"
        : log.status === "failed"
          ? "destructive"
          : "warning";
    return (
      <T.TableRow key={log.id} className="align-top text-[12px]">
        <Td>
          <Badge variant={v}>{H.localizeSyncRunStatus(log.status)}</Badge>
          {log.errorMessage && (
            <details className="mt-1 max-w-[240px] rounded-[6px] border border-err-border bg-err-bg px-2 py-1 text-[12px] text-err">
              <summary className="min-w-0 cursor-pointer truncate font-medium">
                {log.errorMessage}
              </summary>
              <pre className="m-0 mt-1 rounded-[6px] border-t border-err-border bg-surface p-1.5 font-mono break-words whitespace-pre-wrap text-foreground">
                {log.errorMessage}
              </pre>
            </details>
          )}
        </Td>
        <Td>
          <div className="text-foreground">
            {H.localizeSyncTrigger(log.trigger)}
          </div>
          <div className="text-muted-foreground">
            {log.syncMode === "incremental" ? "增量" : "全量"}
          </div>
        </Td>
        <Td className="font-mono tabular-nums">
          <div className="text-foreground">
            新增 {log.itemsAdded} · 更新 {log.itemsUpdated}
          </div>
          <span className="text-text-secondary">移除 {log.itemsDeleted}</span>
          <span className="text-muted-foreground">
            {" "}
            · 跳过 {log.itemsSkipped}
          </span>
        </Td>
        <Td className="space-y-1">
          <div>
            {log.driftIssueCount > 0 ? (
              <Badge variant="warning">{log.driftIssueCount} 项依据有变</Badge>
            ) : (
              <span className="text-muted-foreground">依据无变更</span>
            )}
          </div>
          {job &&
            (p.onNavigateJobs ? (
              <button
                type="button"
                className={cn(
                  BTN,
                  "text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent",
                )}
                title={job}
                onClick={() => {
                  p.onOpenChange(false);
                  p.onNavigateJobs?.(job);
                }}
              >
                查看编译任务
                {H.ic(L.ArrowUpRight, 11)}
              </button>
            ) : (
              <code className="rounded-[6px] border border-border-subtle bg-surface-subtle/60 px-1.5 py-0.5 font-mono text-[12px] text-text-secondary">
                {job}
              </code>
            ))}
        </Td>
        <Td>
          {log.traceId ? (
            <button
              type="button"
              className={cn(
                BTN,
                "text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
              )}
              aria-label={`复制跟踪 ID ${log.traceId}`}
              title={log.traceId}
              onClick={() => p.onCopyTraceId(log.traceId!)}
            >
              {H.ic(L.Copy, 11)}
              {log.traceId.slice(0, 10)}
            </button>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </Td>
        <Td className="text-right font-mono tabular-nums text-muted-foreground">
          <time
            dateTime={log.startedAt}
            title={new Date(log.startedAt).toLocaleString()}
          >
            {formatRelativeTime(log.startedAt)}
          </time>
        </Td>
      </T.TableRow>
    );
  };

  return (
    <D.Drawer side="right" open={p.open} onOpenChange={p.onOpenChange}>
      <D.DrawerBackdrop />
      <D.DrawerContent initialFocus="content" className="w-[min(860px,94vw)]">
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface-subtle/60 px-5 py-2.5">
          <div className="min-w-0 flex-1">
            <D.DrawerTitle className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
              {H.ic(L.History, 15, "shrink-0 text-accent-foreground")}
              <span className="truncate">同步记录 · {p.conn?.name ?? ""}</span>
            </D.DrawerTitle>
            <D.DrawerDescription className="truncate font-sans text-[12px] text-muted-foreground">
              查看每次同步的资料变化与编译结果。
            </D.DrawerDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {p.conn &&
              H.xbtn(p.loading ? "刷新中..." : "刷新", p.onRefresh, p.loading)}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭同步日志抽屉"
              onClick={() => p.onOpenChange(false)}
            >
              {H.ic(L.X, 15)}
            </Button>
          </div>
        </div>
        <ScrollArea className="min-h-0 flex-1 bg-surface">
          <div className="space-y-4 p-5">
            {p.failed ? (
              <PageState
                icon={p.forbidden ? H.ic(L.Shield, 20) : undefined}
                title={
                  p.forbidden ? "没有权限查看同步记录" : "无法加载同步记录"
                }
                description={p.errorMessage ?? undefined}
                retry={p.onRefresh}
              />
            ) : p.loading && !p.logs.length ? (
              <Skeleton className="h-28 w-full rounded-[10px]" />
            ) : (
              <>
                {p.refreshError && H.errBox(p.refreshError)}
                {!p.logs.length ? (
                  <div className="py-12 text-center text-[13px] text-muted-foreground">
                    暂无同步执行记录。
                  </div>
                ) : (
                  <>
                    <div className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface">
                      <T.Table>
                        <T.TableHeader className="border-b border-border-subtle">
                          <T.TableRow className="[@media(hover:hover)_and_(pointer:fine)]:hover:bg-transparent">
                            {COLS.map((c, i) => (
                              <T.TableHead
                                key={c}
                                className={i === 5 ? "text-right" : undefined}
                              >
                                {c}
                              </T.TableHead>
                            ))}
                          </T.TableRow>
                        </T.TableHeader>
                        <T.TableBody>{p.logs.map(row)}</T.TableBody>
                      </T.Table>
                    </div>
                    {p.conn &&
                      H.pagBar(
                        p.pagination,
                        "同步日志分页导航",
                        p.onPageChange,
                      )}
                  </>
                )}
              </>
            )}
          </div>
        </ScrollArea>
      </D.DrawerContent>
    </D.Drawer>
  );
}
