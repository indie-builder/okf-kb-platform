import {
  CheckCircle2,
  ExternalLink,
  FileText,
  Flag,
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
      { value: "all", label: `全部 (${counts.all})` },
      { value: "resolved", label: `已解决 (${counts.resolved})` },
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

  const filterSelect = canGovern ? (
    <Select
      items={filterItems}
      value={filter}
      onValueChange={(val) => {
        if (val === "pending" || val === "resolved" || val === "all") {
          setFilter(val);
        }
      }}
    >
      <SelectTrigger
        aria-label="按状态筛选问答反馈"
        className="h-7 w-[124px] bg-white text-[12.5px]"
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
  ) : null;

  if (!canGovern) {
    return (
      <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 text-[12.5px] max-[860px]:px-4">
        <div className="flex items-center gap-2">
          <span className="font-medium text-[#0F0F10]">问答反馈</span>
          <span className="text-[#D1D5DB]" aria-hidden="true">
            ·
          </span>
          <span className="text-[#6B7280]">仅编辑者及以上角色可处理</span>
        </div>
      </section>
    );
  }

  if (loading && items.length === 0) {
    return (
      <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-3.5 w-16" />
          <Skeleton className="h-3.5 w-28" />
        </div>
        <Skeleton className="h-7 w-[124px] rounded-md" />
      </section>
    );
  }

  if (visibleItems.length === 0) {
    const emptyLabel =
      filter === "pending"
        ? "暂无待处理反馈"
        : filter === "resolved"
          ? "暂无已解决反馈"
          : "暂无问答反馈";

    return (
      <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
        <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
          <span className="shrink-0 font-medium text-[#0F0F10]">问答反馈</span>
          <span className="text-[#D1D5DB]" aria-hidden="true">
            ·
          </span>
          <span className="truncate text-[#6B7280]">{emptyLabel}</span>
          {filter !== "all" && items.length > 0 && (
            <button
              type="button"
              onClick={() => setFilter("all")}
              className="shrink-0 cursor-pointer text-[12px] text-[#1B5FD6] hover:underline"
            >
              查看全部 ({items.length})
            </button>
          )}
        </div>
        {filterSelect}
      </section>
    );
  }

  return (
    <section className="flex flex-col border-b border-[#EAECEF] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5 max-[860px]:px-4">
        <div className="flex items-center gap-2.5">
          <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            问答反馈
          </h2>
          <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
            {counts.pending} 条待处理 · 共 {counts.all} 条
          </span>
        </div>
        {filterSelect}
      </div>

      <div className="divide-y divide-[#ECEEF2]">
        {visibleItems.map((item) => {
          const statusMeta = GOVERNANCE_STATUS_META[item.governanceStatus];
          const isHighlighted = highlightFeedbackId === item.id;
          const isBusy = updatingId === item.id;
          const targetPage = item.targetPage?.trim() || null;
          const resolvedTitle = targetPage
            ? (pageTitleMap.get(normalizeWikiPath(targetPage)) ?? targetPage)
            : null;

          return (
            <div
              key={item.id}
              ref={(node) => {
                if (node) rowRefs.current.set(item.id, node);
                else rowRefs.current.delete(item.id);
              }}
              className={cn(
                "flex flex-col gap-2.5 px-6 py-3.5 transition-colors duration-150 max-[860px]:px-4",
                isHighlighted
                  ? "bg-[#E6F0FF]/35 shadow-[inset_3px_0_0_0_#3782FF]"
                  : "hover:bg-[#F8FAFC]",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.governanceStatus === "resolved" ? (
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#4B5563]">
                        <span
                          className="size-1.5 rounded-full bg-[#00C352]"
                          aria-hidden="true"
                        />
                        {statusMeta.label}
                      </span>
                    ) : (
                      <Badge variant={statusMeta.variant}>
                        {statusMeta.label}
                      </Badge>
                    )}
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
                      <ExternalLink size={12} aria-hidden="true" />
                      去文档修订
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
                      onClick={() => void handleStatusChange(item, "triaged")}
                    >
                      <Flag size={11} aria-hidden="true" />
                      标记分诊
                    </Button>
                  )}
                  {item.governanceStatus !== "resolved" ? (
                    <Button
                      variant="outline"
                      size="xs"
                      className="bg-white text-[#4B5563] hover:text-[#0F0F10]"
                      disabled={isBusy}
                      onClick={() => void handleStatusChange(item, "resolved")}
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
    </section>
  );
}
