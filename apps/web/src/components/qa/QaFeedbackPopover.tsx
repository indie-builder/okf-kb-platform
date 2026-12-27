import {
  ArrowUpRight,
  Check,
  ThumbsDown,
  ThumbsUp,
  Wrench,
} from "lucide-react";
import { useEffect, useState } from "react";
import { submitChatFeedback } from "@/api";
import { MessageAction } from "@/components/ai-elements";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ChatFeedback,
  ChatFeedbackTag,
  KbCitation,
} from "@/types";

const FEEDBACK_TAG_OPTIONS: Array<{ value: ChatFeedbackTag; label: string }> = [
  { value: "citation_inaccurate", label: "引用不准" },
  { value: "content_stale", label: "内容已过期" },
  { value: "incomplete", label: "回答不全" },
  { value: "ungrounded", label: "缺少依据" },
  { value: "unclear", label: "表达不清晰" },
  { value: "other", label: "其他问题" },
];

interface QaFeedbackPopoverProps {
  config: ApiConfig;
  messageId: string | null;
  citations: KbCitation[];
  initialFeedback?: ChatFeedback | null;
  canGovern: boolean;
  onFeedbackSaved?: (feedback: ChatFeedback) => void;
  onOpenKbJobs?: (kbId: string, feedbackId?: string) => void;
  onOpenWikiPage?: (kbId: string, page: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function QaFeedbackPopover({
  config,
  messageId,
  citations,
  initialFeedback,
  canGovern,
  onFeedbackSaved,
  onOpenKbJobs,
  onOpenWikiPage,
  onNotify,
}: QaFeedbackPopoverProps) {
  const [feedback, setFeedback] = useState<ChatFeedback | null>(
    initialFeedback ?? null,
  );
  const [open, setOpen] = useState(false);
  const [selectedTags, setSelectedTags] = useState<ChatFeedbackTag[]>(
    initialFeedback?.tags ?? [],
  );
  const [comment, setComment] = useState(initialFeedback?.comment ?? "");
  const [targetRef, setTargetRef] = useState(() => {
    if (initialFeedback?.targetKbId && initialFeedback?.targetPage) {
      return `${initialFeedback.targetKbId}::${initialFeedback.targetPage}`;
    }
    const first = citations.find((c) => c.kbId);
    return first?.kbId ? `${first.kbId}::${first.page}` : "";
  });
  const [submitting, setSubmitting] = useState(false);
  const [submittedDown, setSubmittedDown] = useState(false);

  useEffect(() => {
    setFeedback(initialFeedback ?? null);
    setSelectedTags(initialFeedback?.tags ?? []);
    setComment(initialFeedback?.comment ?? "");
  }, [initialFeedback]);

  const pageOptions = Array.from(
    new Map(
      citations
        .filter((c) => Boolean(c.kbId))
        .map((c) => [
          `${c.kbId}::${c.page}`,
          {
            value: `${c.kbId}::${c.page}`,
            label: `${c.title ?? c.page}${c.kbName ? ` (${c.kbName})` : ""}`,
            kbId: c.kbId as string,
            page: c.page,
            section: c.section,
          },
        ]),
    ).values(),
  );

  const toggleTag = (tag: ChatFeedbackTag) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  };

  const handleThumbUp = async () => {
    if (!messageId || submitting) return;
    setSubmitting(true);
    try {
      const saved = await submitChatFeedback(config, messageId, {
        rating: "up",
      });
      setFeedback(saved);
      setSubmittedDown(false);
      onFeedbackSaved?.(saved);
      onNotify("感谢反馈，已记录为有帮助的回答", "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "提交反馈失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitDown = async () => {
    if (!messageId || submitting) return;
    setSubmitting(true);
    try {
      const [targetKbId, targetPage] = targetRef
        ? targetRef.split("::")
        : [undefined, undefined];
      const saved = await submitChatFeedback(config, messageId, {
        rating: "down",
        tags: selectedTags,
        comment: comment.trim() || null,
        targetKbId: targetKbId || null,
        targetPage: targetPage || null,
      });
      setFeedback(saved);
      setSubmittedDown(true);
      onFeedbackSaved?.(saved);
      onNotify("已提交问题反馈并同步至知识库治理记录", "success");
      const needsGov =
        canGovern &&
        (selectedTags.includes("content_stale") ||
          selectedTags.includes("citation_inaccurate"));
      if (!needsGov) {
        setOpen(false);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "提交反馈失败", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const resolvedKbId =
    feedback?.targetKbId ??
    (targetRef ? targetRef.split("::")[0] : undefined) ??
    citations[0]?.kbId;
  const resolvedPage =
    feedback?.targetPage ??
    (targetRef ? targetRef.split("::")[1] : undefined) ??
    citations[0]?.page;

  const showGovernanceActions =
    submittedDown &&
    canGovern &&
    Boolean(resolvedKbId) &&
    (selectedTags.includes("content_stale") ||
      selectedTags.includes("citation_inaccurate"));

  return (
    <div className="inline-flex items-center gap-0.5">
      <MessageAction
        label="有帮助"
        tooltip="有帮助"
        disabled={!messageId || submitting}
        className={cn(
          feedback?.rating === "up"
            ? "bg-[#E6F9EE] text-[#007A33] hover:bg-[#D5F4E2]"
            : "text-[#9CA3AF] hover:text-[#0F0F10]",
        )}
        onClick={() => void handleThumbUp()}
      >
        <ThumbsUp size={13} aria-hidden="true" />
      </MessageAction>

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <MessageAction
              label="反馈问题"
              tooltip="反馈问题与知识修订"
              disabled={!messageId}
              className={cn(
                feedback?.rating === "down"
                  ? "bg-[#FEF3F2] text-[#B42318] hover:bg-[#FEE4E2]"
                  : "text-[#9CA3AF] hover:text-[#0F0F10]",
              )}
            >
              <ThumbsDown size={13} aria-hidden="true" />
            </MessageAction>
          }
        />
        <PopoverContent align="start" side="top" className="w-[348px] p-4">
          <div className="flex flex-col gap-3">
            <div>
              <PopoverTitle>反馈回答问题</PopoverTitle>
              <PopoverDescription>
                结构化反馈将沉淀至知识库治理队列，协助定位过期或偏差文档。
              </PopoverDescription>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {FEEDBACK_TAG_OPTIONS.map((item) => {
                const selected = selectedTags.includes(item.value);
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => toggleTag(item.value)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                      selected
                        ? "border-[#B8D4FF] bg-[#E6F0FF] text-[#1B5FD6]"
                        : "border-[#E5E7EB] bg-white text-[#4B5563] hover:bg-[#F5F7FA]",
                    )}
                  >
                    {selected && <Check size={11} aria-hidden="true" />}
                    {item.label}
                  </button>
                );
              })}
            </div>

            {pageOptions.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-[#374151]">
                  关联问题文档
                </span>
                <Select
                  items={pageOptions.map((o) => ({
                    value: o.value,
                    label: o.label,
                  }))}
                  value={targetRef || pageOptions[0]?.value}
                  onValueChange={(val) => {
                    if (typeof val === "string") setTargetRef(val);
                  }}
                >
                  <SelectTrigger aria-label="选择关联问题文档">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {pageOptions.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <Textarea
              aria-label="补充问题说明"
              rows={2}
              value={comment}
              onValueChange={setComment}
              placeholder="可选：补充期望的正确答案或过期段落..."
            />

            {showGovernanceActions && resolvedKbId && (
              <div className="flex flex-col gap-2 rounded-lg border border-[#FCD99B] bg-[#FFF7E6] p-2.5">
                <div className="text-xs font-medium text-[#9A4A00]">
                  已记录治理项，可立即修订对应知识库：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {onOpenKbJobs && (
                    <Button
                      variant="outline"
                      size="xs"
                      className="bg-white"
                      onClick={() => {
                        setOpen(false);
                        onOpenKbJobs(resolvedKbId, feedback?.id);
                      }}
                    >
                      <Wrench size={12} aria-hidden="true" />
                      前往更新与质量处置
                    </Button>
                  )}
                  {onOpenWikiPage && resolvedPage && (
                    <Button
                      variant="outline"
                      size="xs"
                      className="bg-white"
                      onClick={() => {
                        setOpen(false);
                        onOpenWikiPage(resolvedKbId, resolvedPage);
                      }}
                    >
                      <ArrowUpRight size={12} aria-hidden="true" />去 Wiki 修订
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                关闭
              </Button>
              <Button
                size="sm"
                disabled={submitting}
                onClick={() => void handleSubmitDown()}
              >
                {submitting ? "提交中..." : "提交反馈"}
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
