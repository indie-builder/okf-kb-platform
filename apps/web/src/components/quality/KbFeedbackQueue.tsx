import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Flag,
  MessageSquareWarning,
  Play,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listKbFeedback, updateKbFeedback } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ChatFeedback,
  ChatFeedbackTag,
  ChatGovernanceStatus,
} from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";

type FeedbackFilter = "pending" | ChatGovernanceStatus | "all";

const FEEDBACK_TAG_LABELS: Record<ChatFeedbackTag, string> = {
  content_stale: "内容已过期",
  citation_inaccurate: "引用不准",
  incomplete: "回答不全",
  ungrounded: "缺少依据",
  unclear: "表达不清晰",
  other: "其他问题",
};

const GOVERNANCE_STATUS_META: Record<
  ChatGovernanceStatus,
  { label: string; variant: "warning" | "accent" | "success" }
> = {
  open: { label: "待处理", variant: "warning" },
  triaged: { label: "已分诊", variant: "accent" },
  resolved: { label: "已解决", variant: "success" },
};

interface KbFeedbackQueueProps {
  config: ApiConfig;
  kbId: string;
  canGovern: boolean;
  canCompile: boolean;
  compileBusy: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  highlightFeedbackId?: string | null;
  onTriggerCompile: () => void;
  onNavigateWiki: (pagePath: string, openProvenance?: boolean) => void;
  onOpenCountChange?: (count: number) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KbFeedbackQueue({
  config,
  kbId,
  canGovern,
  canCompile,
  compileBusy,
  refreshSignal,
  pageTitleMap,
  highlightFeedbackId,
  onTriggerCompile,
  onNavigateWiki,
  onOpenCountChange,
  onNotify,
}: KbFeedbackQueueProps) {
  const [items, setItems] = useState<ChatFeedback[]>([]);
  const [loading, setLoading] = useState(canGovern);
  const [filter, setFilter] = useState<FeedbackFilter>("pending");
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrolledHighlightRef = useRef<string | null>(null);
  const onOpenCountChangeRef = useRef(onOpenCountChange);
  onOpenCountChangeRef.current = onOpenCountChange;

  const notifyPendingCount = useCallback((list: ChatFeedback[]) => {
    const count = list.filter(
      (item) => item.governanceStatus !== "resolved",
    ).length;
    onOpenCountChangeRef.current?.(count);
  }, []);

  const loadFeedback = useCallback(async () => {
    if (!canGovern) {
      setItems([]);
      setLoading(false);
      onOpenCountChangeRef.current?.(0);
      return;
    }
    setLoading(true);
    try {
      const res = await listKbFeedback(config, kbId, {
        rating: "down",
        pageSize: 100,
      });
      setItems(res.feedback);
      notifyPendingCount(res.feedback);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载问答反馈工单失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [canGovern, config, kbId, notifyPendingCount, onNotify]);

  useEffect(() => {
    void loadFeedback();
  }, [loadFeedback, refreshSignal]);

  const counts = useMemo(() => {
    let open = 0;
    let triaged = 0;
    let resolved = 0;
    for (const item of items) {
      if (item.governanceStatus === "open") open += 1;
      else if (item.governanceStatus === "triaged") triaged += 1;
      else resolved += 1;
    }
    return {
      pending: open + triaged,
      open,
      triaged,
      resolved,
      all: items.length,
    };
  }, [items]);

  useEffect(() => {
    if (!highlightFeedbackId || items.length === 0) return;
    const target = items.find((item) => item.id === highlightFeedbackId);
    if (!target) return;
    if (filter === "pending" && target.governanceStatus === "resolved") {
      setFilter("all");
      return;
    }
    if (
      filter !== "all" &&
      filter !== "pending" &&
      target.governanceStatus !== filter
    ) {
      setFilter("all");
      return;
    }
    if (scrolledHighlightRef.current === highlightFeedbackId) return;
    const el = rowRefs.current.get(highlightFeedbackId);
    if (el) {
      scrolledHighlightRef.current = highlightFeedbackId;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightFeedbackId, items, filter]);

  const filterItems = useMemo(
    () => [
      { value: "pending", label: `待处理 (${counts.pending})` },
      { value: "open", label: `未分诊 (${counts.open})` },
      { value: "triaged", label: `已分诊 (${counts.triaged})` },
      { value: "resolved", label: `已解决 (${counts.resolved})` },
      { value: "all", label: `全部 (${counts.all})` },
    ],
    [counts],
  );

  const visibleItems = useMemo(
    () =>
      items.filter((item) => {
        if (filter === "all") return true;
        if (filter === "pending") {
          return (
            item.governanceStatus === "open" ||
            item.governanceStatus === "triaged"
          );
        }
        return item.governanceStatus === filter;
      }),
    [items, filter],
  );

  const handleStatusChange = async (
    item: ChatFeedback,
    nextStatus: ChatGovernanceStatus,
  ) => {
    if (!canGovern || updatingId) return;
    setUpdatingId(item.id);
    try {
      const updated = await updateKbFeedback(config, kbId, item.id, {
        governanceStatus: nextStatus,
      });
      setItems((prev) => {
        const nextList = prev.map((entry) =>
          entry.id === item.id ? updated : entry,
        );
        notifyPendingCount(nextList);
        return nextList;
      });
      const label =
        nextStatus === "triaged"
          ? "已标记为分诊中"
          : nextStatus === "resolved"
            ? "已标记为已解决"
            : "已重新打开该反馈工单";
      onNotify(label, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "更新反馈状态失败",
        "error",
      );
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
              问答反馈工单队列
            </h2>
            {canGovern && (
              <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                {counts.pending} 项待处理 · 共 {counts.all} 条
              </span>
            )}
          </div>
          <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
            承接智能问答中的点踩反馈，闭环流转修订文档、增量重编与状态归档。
          </p>
        </div>

        {canGovern && (
          <Select
            items={filterItems}
            value={filter}
            onValueChange={(val) => {
              if (
                val === "pending" ||
                val === "open" ||
                val === "triaged" ||
                val === "resolved" ||
                val === "all"
              ) {
                setFilter(val);
              }
            }}
          >
            <SelectTrigger
              aria-label="按治理状态筛选问答反馈"
              className="h-7 w-[144px] bg-white text-[12.5px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {filterItems.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
        {!canGovern ? (
          <div className="px-6 py-8 text-center text-[13px] text-[#6B7280]">
            仅编辑者及以上角色可查看并处理问答反馈治理工单。
          </div>
        ) : loading && items.length === 0 ? (
          <div className="divide-y divide-[#ECEEF2] px-4">
            {["fb1", "fb2", "fb3"].map((id) => (
              <div key={id} className="flex flex-col gap-2 py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-5 w-14 rounded-md" />
                    <Skeleton className="h-5 w-20 rounded-md" />
                    <Skeleton className="h-5 w-16 rounded-md" />
                  </div>
                  <Skeleton className="h-4 w-16" />
                </div>
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3.5 w-44" />
              </div>
            ))}
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-9 text-center">
            <MessageSquareWarning
              size={18}
              className="text-[#9CA3AF]"
              aria-hidden="true"
            />
            <div className="text-[13px] font-medium text-[#4B5563]">
              {filter === "pending"
                ? "暂无待处理问答反馈"
                : "当前筛选条件下暂无问答反馈"}
            </div>
            <p className="m-0 text-[12px] text-[#6B7280]">
              用户在智能问答中点踩反馈的问题会自动汇聚至此队列。
            </p>
            {filter !== "all" && items.length > 0 && (
              <Button
                variant="outline"
                size="xs"
                className="mt-1"
                onClick={() => setFilter("all")}
              >
                查看全部 {items.length} 条记录
              </Button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#ECEEF2]">
            {visibleItems.map((item) => {
              const statusMeta = GOVERNANCE_STATUS_META[item.governanceStatus];
              const isHighlighted = highlightFeedbackId === item.id;
              const isBusy = updatingId === item.id;
              const targetPage = item.targetPage?.trim() || null;
              const resolvedTitle = targetPage
                ? (pageTitleMap.get(normalizeWikiPath(targetPage)) ??
                  targetPage)
                : null;

              return (
                <div
                  key={item.id}
                  ref={(node) => {
                    if (node) rowRefs.current.set(item.id, node);
                    else rowRefs.current.delete(item.id);
                  }}
                  className={cn(
                    "flex flex-col gap-2.5 px-4 py-3.5 transition-colors duration-150",
                    isHighlighted
                      ? "bg-[#E6F0FF]/35 shadow-[inset_3px_0_0_0_#3782FF]"
                      : "hover:bg-[#F8FAFC]",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={statusMeta.variant}>
                          {statusMeta.label}
                        </Badge>
                        {item.tags.length > 0 ? (
                          item.tags.map((tag) => (
                            <span
                              key={tag}
                              className="inline-flex items-center rounded-md border border-[#E5E7EB] bg-[#F9FAFB] px-2 py-0.5 text-[11.5px] font-medium text-[#374151]"
                            >
                              {FEEDBACK_TAG_LABELS[tag] ?? tag}
                            </span>
                          ))
                        ) : (
                          <span className="inline-flex items-center rounded-md border border-[#E5E7EB] bg-[#F9FAFB] px-2 py-0.5 text-[11.5px] text-[#6B7280]">
                            问答点踩
                          </span>
                        )}
                        <span className="font-mono text-[11.5px] tabular-nums text-[#9CA3AF]">
                          · {formatRelativeTime(item.createdAt)}
                        </span>
                      </div>

                      {item.comment ? (
                        <p className="m-0 text-[13px] leading-relaxed text-[#0F0F10]">
                          {item.comment}
                        </p>
                      ) : (
                        <p className="m-0 text-[12.5px] text-[#6B7280]">
                          用户未填写额外备注
                        </p>
                      )}

                      {targetPage && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                          <span className="text-[#6B7280]">关联文档：</span>
                          <button
                            type="button"
                            onClick={() => onNavigateWiki(targetPage, true)}
                            className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-2 py-0.5 text-[12px] font-medium text-[#1B5FD6] transition-colors hover:border-[#B8D4FF] hover:bg-[#E6F0FF]/50"
                          >
                            <FileText
                              size={12}
                              className="shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate">{resolvedTitle}</span>
                            {resolvedTitle !== targetPage && (
                              <span className="truncate font-mono text-[11px] font-normal text-[#6B7280]">
                                ({targetPage})
                              </span>
                            )}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {targetPage && (
                        <Button
                          variant="outline"
                          size="xs"
                          className="bg-white"
                          onClick={() => onNavigateWiki(targetPage, true)}
                        >
                          <ExternalLink size={12} aria-hidden="true" />去 Wiki
                          修订
                        </Button>
                      )}
                      {canCompile && item.governanceStatus !== "resolved" && (
                        <Button
                          variant="outline"
                          size="xs"
                          className="bg-white"
                          disabled={compileBusy}
                          onClick={onTriggerCompile}
                        >
                          <Play size={11} aria-hidden="true" />
                          增量重编
                        </Button>
                      )}
                      {item.governanceStatus === "open" && (
                        <Button
                          variant="outline"
                          size="xs"
                          className="bg-white"
                          disabled={isBusy}
                          onClick={() =>
                            void handleStatusChange(item, "triaged")
                          }
                        >
                          <Flag size={11} aria-hidden="true" />
                          标记分诊
                        </Button>
                      )}
                      {item.governanceStatus !== "resolved" ? (
                        <Button
                          variant="outline"
                          size="xs"
                          className="border-[#9BE8BA] bg-[#F4FDF7] text-[#007A33] hover:bg-[#E6F9EE]"
                          disabled={isBusy}
                          onClick={() =>
                            void handleStatusChange(item, "resolved")
                          }
                        >
                          <CheckCircle2 size={12} aria-hidden="true" />
                          标记已解决
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={isBusy}
                          onClick={() => void handleStatusChange(item, "open")}
                        >
                          <RotateCcw size={11} aria-hidden="true" />
                          重新打开
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
