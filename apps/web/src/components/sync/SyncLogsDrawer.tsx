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
  "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-xs";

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
      <T.TableRow
        key={log.id}
        className="align-top text-xs max-[760px]:grid max-[760px]:grid-cols-2 max-[760px]:py-2"
      >
        <Td className="max-w-[260px]">
          <Badge variant={v}>{H.localizeSyncRunStatus(log.status)}</Badge>
          {log.errorMessage && (
            <details className="mt-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">
              <summary className="cursor-pointer truncate font-medium">
                {log.errorMessage}
              </summary>
              <pre className="m-0 mt-1 border-t border-red-200 bg-white p-1.5 font-mono break-words whitespace-pre-wrap">
                {log.errorMessage}
              </pre>
            </details>
          )}
        </Td>
        <Td>
          {H.localizeSyncTrigger(log.trigger)}
          <div className="text-gray-500">
            {log.syncMode === "incremental" ? "增量" : "全量"}
          </div>
        </Td>
        <Td className="font-mono tabular-nums">
          <div>
            新增 {log.itemsAdded} · 更新 {log.itemsUpdated}
          </div>
          <span>移除 {log.itemsDeleted}</span>
          <span className="text-gray-500"> · 跳过 {log.itemsSkipped}</span>
        </Td>
        <Td className="space-y-1">
          <div>
            {log.driftIssueCount > 0 ? (
              <Badge variant="warning">{log.driftIssueCount} 项依据有变</Badge>
            ) : (
              <span className="text-gray-500">依据无变更</span>
            )}
          </div>
          {job &&
            (p.onNavigateJobs ? (
              <button
                type="button"
                className={cn(BTN, "text-blue-600 hover:bg-blue-50")}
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
              <code className="rounded border border-gray-200 bg-gray-50 px-1.5 py-0.5 font-mono text-xs">
                {job}
              </code>
            ))}
        </Td>
        <Td>
          {log.traceId ? (
            <button
              type="button"
              className={cn(BTN, "hover:bg-gray-100")}
              aria-label="复制跟踪 ID"
              title={log.traceId}
              onClick={() => p.onCopyTraceId(log.traceId!)}
            >
              {H.ic(L.Copy, 11)}
              {log.traceId.slice(0, 10)}
            </button>
          ) : (
            "—"
          )}
        </Td>
        <Td className="text-right font-mono tabular-nums text-gray-500">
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
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-gray-200 bg-white px-5 py-2.5">
          <div className="min-w-0 flex-1">
            <D.DrawerTitle className="flex items-center gap-2 text-sm font-semibold text-gray-950">
              {H.ic(L.History, 15, "shrink-0 text-blue-500")}
              <span className="truncate">同步记录 · {p.conn?.name ?? ""}</span>
            </D.DrawerTitle>
            <D.DrawerDescription className="truncate text-xs text-gray-500">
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
        <ScrollArea className="min-h-0 flex-1 bg-white">
          <div className="space-y-4 p-5">
            {p.failed ? (
              <PageState title="无法加载同步记录" retry={p.onRefresh} />
            ) : p.loading && !p.logs.length ? (
              <Skeleton className="h-28 w-full" />
            ) : !p.logs.length ? (
              <div className="py-12 text-center text-sm text-gray-500">
                暂无同步执行记录。
              </div>
            ) : (
              <>
                <T.Table className="max-[760px]:block">
                  <T.TableHeader className="max-[760px]:sr-only">
                    <T.TableRow>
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
                  <T.TableBody className="max-[760px]:block">
                    {p.logs.map(row)}
                  </T.TableBody>
                </T.Table>
                {p.conn &&
                  H.pagBar(p.pagination, "同步日志分页导航", p.onPageChange)}
              </>
            )}
          </div>
        </ScrollArea>
      </D.DrawerContent>
    </D.Drawer>
  );
}
