import {
  AlertTriangle,
  Check,
  ChevronRight,
  FileText,
  Loader2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiClientError,
  approveKbProposal,
  listKbProposals,
  rejectKbProposal,
} from "@/api";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ApiConfig, KbProposal, KbProposalStatus } from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";

type ProposalFilter = "open" | "all" | "approved" | "rejected";

interface ParsedDiffLine {
  id: string;
  kind: "meta" | "hunk" | "add" | "del" | "context";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

function parseUnifiedDiff(diffText: string): {
  lines: ParsedDiffLine[];
  additions: number;
  deletions: number;
} {
  if (!diffText.trim()) {
    return { lines: [], additions: 0, deletions: 0 };
  }
  const rawLines = diffText.split("\n");
  let oldNum: number | null = null;
  let newNum: number | null = null;
  let additions = 0;
  let deletions = 0;

  const lines = rawLines.map((line, idx): ParsedDiffLine => {
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("diff ") ||
      line.startsWith("index ")
    ) {
      return {
        id: `m-${idx}`,
        kind: "meta",
        oldLine: null,
        newLine: null,
        text: line,
      };
    }
    if (line.startsWith("@@")) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      oldNum = match ? Number(match[1]) : null;
      newNum = match ? Number(match[2]) : null;
      return {
        id: `h-${idx}`,
        kind: "hunk",
        oldLine: null,
        newLine: null,
        text: line,
      };
    }
    if (line.startsWith("+")) {
      additions += 1;
      const currentNew = newNum;
      if (newNum !== null) newNum += 1;
      return {
        id: `a-${currentNew ?? idx}-${idx}`,
        kind: "add",
        oldLine: null,
        newLine: currentNew,
        text: line,
      };
    }
    if (line.startsWith("-")) {
      deletions += 1;
      const currentOld = oldNum;
      if (oldNum !== null) oldNum += 1;
      return {
        id: `d-${currentOld ?? idx}-${idx}`,
        kind: "del",
        oldLine: currentOld,
        newLine: null,
        text: line,
      };
    }
    const currentOld = oldNum;
    const currentNew = newNum;
    if (oldNum !== null) oldNum += 1;
    if (newNum !== null) newNum += 1;
    return {
      id: `c-${currentOld ?? idx}-${currentNew ?? idx}-${idx}`,
      kind: "context",
      oldLine: currentOld,
      newLine: currentNew,
      text: line,
    };
  });

  return { lines, additions, deletions };
}

function formatProposerLabel(proposal: KbProposal): string {
  if (proposal.proposerEmail?.trim()) return proposal.proposerEmail.trim();
  return "Agent API Key";
}

function renderStatusIndicator(status: KbProposalStatus) {
  if (status === "open") {
    return <Badge variant="warning">待审批</Badge>;
  }
  if (status === "approved") {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#4B5563]">
        <span
          className="size-1.5 rounded-full bg-[#00C352]"
          aria-hidden="true"
        />
        已合并
      </span>
    );
  }
  if (status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#6B7280]">
        <span
          className="size-1.5 rounded-full bg-[#D92D20]"
          aria-hidden="true"
        />
        已驳回
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#6B7280]">
      <span className="size-1.5 rounded-full bg-[#9CA3AF]" aria-hidden="true" />
      已替代
    </span>
  );
}

interface KbProposalQueueProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onOpenCountChange?: (count: number) => void;
  onProposalApplied?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KbProposalQueue({
  config,
  kbId,
  canWritePages,
  refreshSignal,
  pageTitleMap,
  onNavigateWiki,
  onOpenCountChange,
  onProposalApplied,
  onNotify,
}: KbProposalQueueProps) {
  const [items, setItems] = useState<KbProposal[]>([]);
  const [serverOpenCount, setServerOpenCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<ProposalFilter>("open");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [conflictProposal, setConflictProposal] = useState<KbProposal | null>(
    null,
  );
  const [rejectTarget, setRejectTarget] = useState<KbProposal | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const onOpenCountChangeRef = useRef(onOpenCountChange);
  onOpenCountChangeRef.current = onOpenCountChange;

  const loadProposals = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listKbProposals(config, kbId, {
        status: "all",
        pageSize: 100,
      });
      setItems(res.items);
      const nextOpen =
        res.openCount ??
        res.items.filter((entry) => entry.status === "open").length;
      setServerOpenCount(nextOpen);
      onOpenCountChangeRef.current?.(nextOpen);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载修订提案队列失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, kbId, onNotify]);

  useEffect(() => {
    void loadProposals();
  }, [loadProposals, refreshSignal]);

  const counts = useMemo(() => {
    let open = 0;
    let approved = 0;
    let rejected = 0;
    for (const item of items) {
      if (item.status === "open") open += 1;
      else if (item.status === "approved") approved += 1;
      else if (item.status === "rejected") rejected += 1;
    }
    return {
      open: serverOpenCount ?? open,
      approved,
      rejected,
      all: items.length,
    };
  }, [items, serverOpenCount]);

  const filterItems = useMemo(
    () => [
      { value: "open", label: `待审批 (${counts.open})` },
      { value: "all", label: `全部 (${counts.all})` },
      { value: "approved", label: `已合并 (${counts.approved})` },
      { value: "rejected", label: `已驳回 (${counts.rejected})` },
    ],
    [counts],
  );

  const visibleItems = useMemo(
    () =>
      items.filter((item) => {
        if (filter === "all") return true;
        return item.status === filter;
      }),
    [items, filter],
  );

  const diffCache = useMemo(
    () =>
      new Map(
        visibleItems.map((item) => [item.id, parseUnifiedDiff(item.diffText)]),
      ),
    [visibleItems],
  );

  const toggleExpanded = (proposalId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(proposalId)) next.delete(proposalId);
      else next.add(proposalId);
      return next;
    });
  };

  const applyLocalMutation = useCallback((updated: KbProposal) => {
    setItems((prev) => {
      const nextList = prev.map((entry) =>
        entry.id === updated.id ? updated : entry,
      );
      const nextOpen = nextList.filter(
        (entry) => entry.status === "open",
      ).length;
      setServerOpenCount(nextOpen);
      onOpenCountChangeRef.current?.(nextOpen);
      return nextList;
    });
  }, []);

  const handleApprove = async (proposal: KbProposal, force = false) => {
    if (!canWritePages || busyId) return;
    setBusyId(proposal.id);
    try {
      const updated = await approveKbProposal(
        config,
        kbId,
        proposal.id,
        force ? { force: true } : {},
      );
      applyLocalMutation(updated);
      onProposalApplied?.();
      onNotify(`已合入提案「${proposal.title || proposal.path}」`, "success");
    } catch (err) {
      if (
        !force &&
        err instanceof ApiClientError &&
        err.status === 409 &&
        (err.code === "version_conflict" || !err.code)
      ) {
        setConflictProposal(proposal);
      } else {
        onNotify(err instanceof Error ? err.message : "合入提案失败", "error");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectConfirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canWritePages || !rejectTarget || busyId) return;
    const target = rejectTarget;
    const note = rejectNote.trim();
    setBusyId(target.id);
    try {
      const updated = await rejectKbProposal(
        config,
        kbId,
        target.id,
        note ? { note } : {},
      );
      applyLocalMutation(updated);
      setRejectTarget(null);
      setRejectNote("");
      onNotify(`已驳回提案「${target.title || target.path}」`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "驳回提案失败", "error");
    } finally {
      setBusyId(null);
    }
  };

  const filterSelect = (
    <Select
      items={filterItems}
      value={filter}
      onValueChange={(val) => {
        if (
          val === "open" ||
          val === "all" ||
          val === "approved" ||
          val === "rejected"
        ) {
          setFilter(val);
        }
      }}
    >
      <SelectTrigger
        aria-label="按状态筛选修订提案"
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
  );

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
      filter === "open"
        ? "暂无待审批提案"
        : filter === "approved"
          ? "暂无已合并提案"
          : filter === "rejected"
            ? "暂无已驳回提案"
            : "暂无修订提案";

    return (
      <section className="flex min-h-[44px] items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 max-[860px]:px-4">
        <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
          <span className="shrink-0 font-medium text-[#0F0F10]">修订提案</span>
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
    <>
      <section className="flex flex-col border-b border-[#EAECEF] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5 max-[860px]:px-4">
          <div className="flex items-center gap-2.5">
            <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
              修订提案
            </h2>
            <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
              {counts.open} 条待审批 · 共 {counts.all} 条
            </span>
          </div>
          {filterSelect}
        </div>

        <div className="divide-y divide-[#ECEEF2]">
          {visibleItems.map((proposal) => {
            const isExpanded = expandedIds.has(proposal.id);
            const isBusy = busyId === proposal.id;
            const resolvedTitle =
              proposal.title.trim() ||
              pageTitleMap.get(normalizeWikiPath(proposal.path)) ||
              proposal.path;
            const parsedDiff = diffCache.get(proposal.id) ?? {
              lines: [],
              additions: 0,
              deletions: 0,
            };
            const preflightDrift =
              (proposal.preflightSummary?.staleCount ?? 0) +
              (proposal.preflightSummary?.unresolvedCount ?? 0);

            return (
              <div key={proposal.id} className="bg-white">
                <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-3.5 transition-colors duration-150 hover:bg-[#F8FAFC] max-[860px]:px-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {renderStatusIndicator(proposal.status)}

                      <button
                        type="button"
                        onClick={() => onNavigateWiki(proposal.path)}
                        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 text-left text-[13.5px] font-medium text-[#0F0F10] transition-colors hover:text-[#1B5FD6]"
                      >
                        <FileText
                          size={13}
                          className="shrink-0 text-[#9CA3AF]"
                          aria-hidden="true"
                        />
                        <span className="truncate">{resolvedTitle}</span>
                      </button>

                      <span className="truncate font-mono text-[11.5px] text-[#6B7280]">
                        {proposal.path}
                      </span>

                      {proposal.lintWarnings.length > 0 && (
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px] font-medium text-[#9A4A00]">
                          <span
                            className="size-1.5 rounded-full bg-[#F59E0B]"
                            aria-hidden="true"
                          />
                          {proposal.lintWarnings.length} 项格式提醒
                        </span>
                      )}

                      {preflightDrift > 0 && (
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px] text-[#9A4A00]">
                          <span
                            className="size-1.5 rounded-full bg-[#F59E0B]"
                            aria-hidden="true"
                          />
                          {preflightDrift} 条依据待复核
                        </span>
                      )}
                    </div>

                    {proposal.summary.trim() && (
                      <p className="m-0 text-[13px] leading-relaxed text-[#0F0F10]">
                        {proposal.summary}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[#6B7280]">
                      <span>{formatProposerLabel(proposal)}</span>
                      <span className="text-[#D1D5DB]" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-[11.5px] tabular-nums text-[#9CA3AF]">
                        {formatRelativeTime(proposal.createdAt)}
                      </span>
                      {(parsedDiff.additions > 0 ||
                        parsedDiff.deletions > 0) && (
                        <>
                          <span className="text-[#D1D5DB]" aria-hidden="true">
                            ·
                          </span>
                          <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-medium tabular-nums">
                            <span className="text-[#007A33]">
                              +{parsedDiff.additions}
                            </span>
                            <span className="text-[#B42318]">
                              -{parsedDiff.deletions}
                            </span>
                          </span>
                        </>
                      )}
                      {proposal.reviewNote?.trim() && (
                        <>
                          <span className="text-[#D1D5DB]" aria-hidden="true">
                            ·
                          </span>
                          <span className="truncate text-[#4B5563]">
                            备注：{proposal.reviewNote}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="xs"
                      className="bg-white"
                      aria-expanded={isExpanded}
                      onClick={() => toggleExpanded(proposal.id)}
                    >
                      <ChevronRight
                        size={12}
                        className={cn(
                          "transition-transform duration-150",
                          isExpanded && "rotate-90",
                        )}
                        aria-hidden="true"
                      />
                      {isExpanded ? "收起变更" : "查看变更"}
                    </Button>

                    {canWritePages && proposal.status === "open" && (
                      <>
                        <Button
                          variant="outline"
                          size="xs"
                          className="bg-white text-[#4B5563] hover:border-[#FECDCA] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                          disabled={isBusy}
                          onClick={() => {
                            setRejectTarget(proposal);
                            setRejectNote("");
                          }}
                        >
                          驳回
                        </Button>
                        <Button
                          size="xs"
                          disabled={isBusy}
                          onClick={() => void handleApprove(proposal, false)}
                        >
                          {isBusy ? (
                            <Loader2
                              size={11}
                              className="animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <Check size={12} aria-hidden="true" />
                          )}
                          批准合入
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-[#ECEEF2] bg-white">
                    {proposal.lintWarnings.length > 0 && (
                      <div className="flex flex-col gap-1 border-b border-[#F3E2B8] bg-[#FFFDF5] px-6 py-2 text-[12px] text-[#9A4A00] max-[860px]:px-4">
                        {proposal.lintWarnings.map((warn, idx) => (
                          <div
                            key={`${proposal.id}-${warn.code}-${warn.target ?? idx}`}
                            className="flex items-center gap-1.5"
                          >
                            <AlertTriangle
                              size={12}
                              className="shrink-0 text-[#F59E0B]"
                              aria-hidden="true"
                            />
                            <span>{warn.message}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 border-b border-[#F1F2F4] bg-[#FAFAFB] px-6 py-1.5 font-mono text-[11.5px] tabular-nums text-[#6B7280] max-[860px]:px-4">
                      <span className="truncate">{proposal.path}</span>
                      <span className="inline-flex shrink-0 items-center gap-2 font-medium">
                        <span className="text-[#007A33]">
                          +{parsedDiff.additions}
                        </span>
                        <span className="text-[#B42318]">
                          -{parsedDiff.deletions}
                        </span>
                      </span>
                    </div>

                    <div className="max-h-[380px] overflow-auto bg-white py-1.5 font-mono text-[12px] leading-[1.6]">
                      {parsedDiff.lines.length === 0 ? (
                        <div className="px-6 py-4 text-[12.5px] text-[#6B7280] max-[860px]:px-4">
                          无文本差异内容。
                        </div>
                      ) : (
                        parsedDiff.lines.map((line) => (
                          <div
                            key={`${proposal.id}:${line.id}`}
                            className={cn(
                              "flex min-w-max items-stretch",
                              line.kind === "meta" &&
                                "bg-[#FAFAFB] font-semibold text-[#6B7280]",
                              line.kind === "hunk" &&
                                "bg-[#E6F0FF]/70 font-semibold text-[#1B5FD6]",
                              line.kind === "add" &&
                                "bg-[#E6F9EE] text-[#007A33]",
                              line.kind === "del" &&
                                "bg-[#FEF3F2] text-[#B42318]",
                              line.kind === "context" && "text-[#0F0F10]",
                            )}
                          >
                            <span
                              aria-hidden="true"
                              className="w-10 shrink-0 select-none border-r border-[#F1F2F4] pr-2 text-right text-[11px] tabular-nums text-[#9CA3AF]"
                            >
                              {line.oldLine ?? ""}
                            </span>
                            <span
                              aria-hidden="true"
                              className="w-10 shrink-0 select-none border-r border-[#EAECEF] pr-2 text-right text-[11px] tabular-nums text-[#9CA3AF]"
                            >
                              {line.newLine ?? ""}
                            </span>
                            <span className="flex-1 whitespace-pre px-3">
                              {line.text || " "}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <AlertDialog
        open={conflictProposal !== null}
        onOpenChange={(open) => {
          if (!open) setConflictProposal(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>检测到文档版本冲突</AlertDialogTitle>
          <AlertDialogDescription>
            文档「{conflictProposal?.path ?? ""}
            」在提案提交后已有新版本。是否强制覆盖并合入此提案？
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              onClick={() => {
                const target = conflictProposal;
                setConflictProposal(null);
                if (target) void handleApprove(target, true);
              }}
            >
              强制合入
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={rejectTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRejectTarget(null);
            setRejectNote("");
          }
        }}
      >
        <DialogBackdrop />
        <DialogContent className="max-w-md">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>驳回修订提案</DialogTitle>
              <DialogDescription>
                {rejectTarget?.title || rejectTarget?.path}
              </DialogDescription>
            </div>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭驳回提案弹窗"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <form className="flex flex-col gap-3" onSubmit={handleRejectConfirm}>
            <Field name="rejectNote">
              <FieldLabel>驳回说明（可选）</FieldLabel>
              <Textarea
                rows={3}
                value={rejectNote}
                onValueChange={setRejectNote}
                placeholder="填写需要补充或修正的原因..."
              />
            </Field>
            <div className="flex justify-end gap-2">
              <DialogClose render={<Button variant="ghost" size="sm" />}>
                取消
              </DialogClose>
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                disabled={busyId !== null}
              >
                {busyId !== null ? "提交中..." : "确认驳回"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
