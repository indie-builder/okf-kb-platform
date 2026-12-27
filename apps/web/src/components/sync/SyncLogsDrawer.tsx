import {
  ArrowUpRight,
  ChevronRight,
  Copy,
  History,
  RefreshCw,
  X,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type {
  ExternalSyncConnection,
  PaginationMeta,
  SyncRunLog,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import { localizeSyncRunStatus, localizeSyncTrigger } from "./sync-helpers";

interface SyncLogsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conn: ExternalSyncConnection | null;
  logs: SyncRunLog[];
  pagination?: PaginationMeta;
  loading: boolean;
  onRefresh: () => void;
  onPageChange: (page: number) => void;
  onCopyTraceId: (traceId: string) => void;
  onNavigateJobs?: () => void;
}

export function SyncLogsDrawer({
  open,
  onOpenChange,
  conn,
  logs,
  pagination,
  loading,
  onRefresh,
  onPageChange,
  onCopyTraceId,
  onNavigateJobs,
}: SyncLogsDrawerProps) {
  const [expandedLogIds, setExpandedLogIds] = useState<Set<string>>(
    () => new Set(),
  );

  const toggleExpand = (logId: string, nextOpen: boolean) => {
    setExpandedLogIds((prev) => {
      const next = new Set(prev);
      if (nextOpen) next.add(logId);
      else next.delete(logId);
      return next;
    });
  };

  return (
    <Drawer side="right" open={open} onOpenChange={onOpenChange}>
      <DrawerBackdrop />
      <DrawerContent initialFocus="content" className="w-[min(860px,94vw)]">
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-5 py-2.5">
          <div className="min-w-0 flex-1">
            <DrawerTitle className="flex items-center gap-2 text-[14.5px] font-semibold text-[#0F0F10]">
              <History
                size={15}
                className="shrink-0 text-[#3782FF]"
                aria-hidden="true"
              />
              <span className="truncate">
                同步执行日志 · {conn?.name ?? ""}
              </span>
            </DrawerTitle>
            <DrawerDescription className="truncate font-sans text-[11.5px] text-[#6B7280]">
              展示增量/全量同步变更统计、Claims 漂移计数、关联编译任务与 W3C
              traceId。
            </DrawerDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {conn && (
              <Button
                variant="outline"
                size="xs"
                disabled={loading}
                onClick={onRefresh}
              >
                <RefreshCw
                  size={12}
                  className={loading ? "animate-spin" : ""}
                  aria-hidden="true"
                />
                刷新
              </Button>
            )}
            <DrawerClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭同步日志抽屉"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </DrawerClose>
          </div>
        </div>

        <ScrollArea className="min-h-0 flex-1 bg-white">
          <div className="flex flex-col gap-4 p-5">
            {loading && logs.length === 0 ? (
              <div className="flex flex-col gap-3">
                {["l1", "l2", "l3", "l4"].map((id) => (
                  <div
                    key={id}
                    className="grid grid-cols-5 items-center gap-3 border-b border-[#ECEEF2] pb-3"
                  >
                    <Skeleton className="h-5 w-14" />
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="ml-auto h-4 w-16" />
                  </div>
                ))}
              </div>
            ) : logs.length === 0 ? (
              <div className="py-12 text-center text-[13px] text-[#6B7280]">
                该连接尚无同步执行记录。
              </div>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>状态</TableHead>
                      <TableHead>触发 / 模式</TableHead>
                      <TableHead>变更统计</TableHead>
                      <TableHead>漂移 / 编译任务</TableHead>
                      <TableHead>Trace ID</TableHead>
                      <TableHead className="text-right">开始时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {logs.map((log) => {
                      const isExpanded = expandedLogIds.has(log.id);
                      return (
                        <TableRow key={log.id} className="align-top">
                          <TableCell className="max-w-[260px]">
                            <Badge
                              variant={
                                log.status === "success"
                                  ? "success"
                                  : log.status === "failed"
                                    ? "destructive"
                                    : "warning"
                              }
                            >
                              {localizeSyncRunStatus(log.status)}
                            </Badge>
                            {log.errorMessage && (
                              <Collapsible
                                open={isExpanded}
                                onOpenChange={(next) =>
                                  toggleExpand(log.id, next)
                                }
                                className="mt-1.5 border-[#FECDCA] bg-[#FEF3F2]"
                              >
                                <CollapsibleTrigger className="px-2 py-1 text-[11px] font-medium text-[#B42318] hover:bg-[#FEE4E2]">
                                  <ChevronRight
                                    size={11}
                                    className={cn(
                                      "shrink-0 transition-transform duration-150",
                                      isExpanded && "rotate-90",
                                    )}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">
                                    {isExpanded
                                      ? "收起错误详情"
                                      : log.errorMessage}
                                  </span>
                                </CollapsibleTrigger>
                                <CollapsiblePanel className="border-[#FECDCA] bg-white px-2.5 py-2 font-mono text-[11px] break-words whitespace-pre-wrap text-[#B42318]">
                                  {log.errorMessage}
                                </CollapsiblePanel>
                              </Collapsible>
                            )}
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium text-[#0F0F10]">
                              {localizeSyncTrigger(log.trigger)}
                            </div>
                            <div className="text-[#6B7280]">
                              {log.syncMode === "incremental"
                                ? "增量同步"
                                : "全量同步"}
                            </div>
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            <span className="text-[#007A33]">
                              +{log.itemsAdded}
                            </span>{" "}
                            /{" "}
                            <span className="text-[#1B5FD6]">
                              ~{log.itemsUpdated}
                            </span>{" "}
                            /{" "}
                            <span className="text-[#B42318]">
                              -{log.itemsDeleted}
                            </span>
                            <div className="text-[11px] text-[#6B7280]">
                              跳过 {log.itemsSkipped}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="flex flex-col gap-1">
                              {log.driftIssueCount > 0 ? (
                                <Badge variant="warning">
                                  {log.driftIssueCount} 项漂移
                                </Badge>
                              ) : (
                                <span className="text-[#6B7280]">无漂移</span>
                              )}
                              {log.compileJobId &&
                                (onNavigateJobs ? (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    className="h-6 w-fit px-1.5 font-mono text-[11px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                                    onClick={() => {
                                      onOpenChange(false);
                                      onNavigateJobs();
                                    }}
                                  >
                                    job:{log.compileJobId.slice(0, 10)}
                                    <ArrowUpRight
                                      size={11}
                                      aria-hidden="true"
                                    />
                                  </Button>
                                ) : (
                                  <code className="w-fit rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#0F0F10]">
                                    job:{log.compileJobId.slice(0, 10)}
                                  </code>
                                ))}
                            </div>
                          </TableCell>
                          <TableCell>
                            {log.traceId ? (
                              <Button
                                variant="ghost"
                                size="xs"
                                className="h-6 px-1.5 font-mono text-[11px]"
                                onClick={() => onCopyTraceId(log.traceId!)}
                              >
                                <Copy size={11} aria-hidden="true" />
                                {log.traceId.slice(0, 10)}
                              </Button>
                            ) : (
                              <span className="text-xs text-[#9CA3AF]">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right font-mono text-xs tabular-nums text-[#6B7280]">
                            {formatRelativeTime(log.startedAt)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>

                {pagination && pagination.totalPages > 1 && conn && (
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs tabular-nums text-[#6B7280]">
                      第 {pagination.page} / {pagination.totalPages} 页 · 共{" "}
                      {pagination.total} 条
                    </span>
                    <Pagination
                      aria-label="同步日志分页导航"
                      page={pagination.page}
                      pageCount={pagination.totalPages}
                      onPageChange={onPageChange}
                    >
                      <PaginationList>
                        <PaginationItem>
                          <PaginationPrevious>上一页</PaginationPrevious>
                        </PaginationItem>
                        <PaginationItem>
                          <PaginationLink page={pagination.page}>
                            {pagination.page}
                          </PaginationLink>
                        </PaginationItem>
                        <PaginationItem>
                          <PaginationNext>下一页</PaginationNext>
                        </PaginationItem>
                      </PaginationList>
                    </Pagination>
                  </div>
                )}
              </>
            )}
          </div>
        </ScrollArea>
      </DrawerContent>
    </Drawer>
  );
}
