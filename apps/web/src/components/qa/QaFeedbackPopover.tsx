import * as I from "lucide-react";
import { useEffect, useState } from "react";
import { submitChatFeedback } from "@/api";
import { Button } from "@/components/ui/button";
import * as P from "@/components/ui/popover";
import * as S from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type * as T from "@/types";
import { msgAct } from "./OkfInlineCitationTag";
import type { NotifyFn, WikiJumpFn } from "./qa-helpers";

const TAGS: ReadonlyArray<[T.ChatFeedbackTag, string]> = [
  ["citation_inaccurate", "引用不准"],
  ["content_stale", "内容已过期"],
  ["incomplete", "回答不全"],
  ["ungrounded", "缺少依据"],
  ["unclear", "表达不清晰"],
  ["other", "其他问题"],
];
const TAG_BASE =
  "inline-flex cursor-pointer items-center gap-1 rounded-[7px] border px-2.5 py-1 text-[12px] font-medium transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100";

export function QaFeedbackPopover(p: {
  config: T.ApiConfig;
  messageId: string | null;
  citations: T.KbCitation[];
  initialFeedback?: T.ChatFeedback | null;
  canGovern: boolean;
  onFeedbackSaved?: (feedback: T.ChatFeedback) => void;
  onOpenKbJobs?: (kbId: string, feedbackId?: string) => void;
  onOpenWikiPage?: WikiJumpFn;
  onNotify: NotifyFn;
}) {
  const [fb, setFb] = useState<T.ChatFeedback | null>(
    p.initialFeedback ?? null,
  );
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState<T.ChatFeedbackTag[]>(
    p.initialFeedback?.tags ?? [],
  );
  const [comment, setComment] = useState(p.initialFeedback?.comment ?? "");
  const [targetRef, setTargetRef] = useState(() => {
    const i = p.initialFeedback;
    const target = i?.targetPage;
    if (i?.targetKbId && target) {
      const saved = p.citations.find(
        (c) =>
          c.kbId === i.targetKbId &&
          (c.page === target ||
            (c.page.startsWith("faq/") && c.sources?.includes(target))),
      );
      if (saved) return `${i.targetKbId}::${saved.page}`;
    }
    const c = p.citations.find((x) => x.kbId);
    return c?.kbId ? `${c.kbId}::${c.page}` : "";
  });
  const [busy, setBusy] = useState(false);
  const [downOk, setDownOk] = useState(false);

  useEffect(() => {
    setFb(p.initialFeedback ?? null);
    setTags(p.initialFeedback?.tags ?? []);
    setComment(p.initialFeedback?.comment ?? "");
  }, [p.initialFeedback]);

  const opts = Array.from(
    new Map(
      p.citations
        .filter((c): c is T.KbCitation & { kbId: string } => Boolean(c.kbId))
        .map((c) => {
          const value = `${c.kbId}::${c.page}`;
          return [
            value,
            {
              value,
              label: `${c.title ?? c.page}${c.kbName ? ` (${c.kbName})` : ""}`,
            },
          ];
        }),
    ).values(),
  );
  const govTag =
    tags.includes("content_stale") || tags.includes("citation_inaccurate");
  const [refKb, refPg] = targetRef ? targetRef.split("::") : [];
  const kbId = fb?.targetKbId ?? refKb ?? p.citations[0]?.kbId;
  const page = fb?.targetPage;
  const close = () => setOpen(false);

  const submit = async (rating: "up" | "down") => {
    if (!p.messageId || busy) return;
    setBusy(true);
    try {
      const body =
        rating === "up"
          ? { rating }
          : {
              rating,
              tags,
              comment: comment.trim() || null,
              targetKbId: refKb || null,
              targetPage: refPg || null,
            };
      const saved = await submitChatFeedback(p.config, p.messageId, body);
      setFb(saved);
      setDownOk(rating === "down");
      p.onFeedbackSaved?.(saved);
      p.onNotify(
        rating === "up"
          ? "感谢反馈，已记录为有帮助的回答"
          : "已提交问题反馈并同步至知识库治理记录",
        "success",
      );
      if (rating === "down" && !(p.canGovern && govTag)) close();
    } catch (err) {
      p.onNotify(err instanceof Error ? err.message : "提交反馈失败", "error");
    } finally {
      setBusy(false);
    }
  };

  const upCls =
    fb?.rating === "up"
      ? "bg-ok-bg text-ok hover:opacity-85"
      : "text-muted-foreground hover:bg-surface-hover hover:text-foreground";
  const dnCls =
    fb?.rating === "down"
      ? "bg-err-bg text-err hover:opacity-85"
      : "text-muted-foreground hover:bg-surface-hover hover:text-foreground";
  const govActs = [
    p.canGovern &&
      p.onOpenKbJobs &&
      kbId && [
        I.MessagesSquare,
        "查看反馈",
        () => {
          close();
          p.onOpenKbJobs?.(kbId, fb?.id);
        },
      ],
    p.onOpenWikiPage &&
      kbId &&
      page?.toLowerCase().endsWith(".md") && [
        I.ArrowUpRight,
        "查看文档",
        () => {
          close();
          p.onOpenWikiPage?.(kbId, page);
        },
      ],
  ].filter((x): x is [I.LucideIcon, string, () => void] => Boolean(x));

  return (
    <div className="inline-flex items-center gap-0.5">
      {msgAct(
        "有帮助",
        "有帮助",
        <I.ThumbsUp size={13} aria-hidden />,
        upCls,
        () => void submit("up"),
        !p.messageId || busy,
      )}
      <P.Popover open={open} onOpenChange={setOpen}>
        <P.PopoverTrigger
          render={msgAct(
            "反馈问题",
            "反馈回答问题",
            <I.ThumbsDown size={13} aria-hidden />,
            dnCls,
            undefined,
            !p.messageId,
          )}
        />
        <P.PopoverContent align="start" side="top" className="w-[352px] p-4">
          <div className="flex flex-col gap-3">
            <div>
              <P.PopoverTitle>反馈回答问题</P.PopoverTitle>
              <P.PopoverDescription>
                结构化反馈将沉淀至知识库治理队列，协助定位过期或偏差文档。
              </P.PopoverDescription>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {TAGS.map(([v, lbl]) => {
                const on = tags.includes(v);
                return (
                  <button
                    key={v}
                    type="button"
                    className={`${TAG_BASE} ${on ? "border-accent-border bg-accent text-accent-foreground" : "border-border bg-surface text-text-secondary hover:bg-surface-subtle hover:text-foreground"}`}
                    onClick={() =>
                      setTags((c) =>
                        c.includes(v) ? c.filter((x) => x !== v) : [...c, v],
                      )
                    }
                  >
                    {on && <I.Check size={11} aria-hidden />}
                    {lbl}
                  </button>
                );
              })}
            </div>
            {opts.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-[12px] font-medium text-text-secondary">
                  关联引用
                </span>
                <S.Select
                  items={opts}
                  value={targetRef || opts[0]?.value}
                  onValueChange={(v) =>
                    typeof v === "string" && setTargetRef(v)
                  }
                >
                  <S.SelectTrigger aria-label="选择关联引用">
                    <S.SelectValue />
                  </S.SelectTrigger>
                  <S.SelectContent>
                    {opts.map((o) => (
                      <S.SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </S.SelectItem>
                    ))}
                  </S.SelectContent>
                </S.Select>
              </div>
            )}
            <Textarea
              aria-label="补充问题说明"
              rows={2}
              value={comment}
              onValueChange={setComment}
              placeholder="可选：补充期望的正确答案或过期段落..."
            />
            {downOk && p.canGovern && kbId && govTag && govActs.length > 0 && (
              <div className="flex flex-col gap-2 rounded-[10px] border border-warn-border bg-warn-bg p-3">
                <div className="text-[12px] font-medium text-warn">
                  已记录治理项，可查看反馈队列或核对对应文档：
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {govActs.map(([Ic, lbl, fn]) => (
                    <Button
                      key={lbl}
                      variant="outline"
                      size="xs"
                      className="bg-surface"
                      onClick={fn}
                    >
                      <Ic size={12} aria-hidden />
                      {lbl}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={close}>
                关闭
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void submit("down")}
              >
                {busy ? "提交中..." : "提交反馈"}
              </Button>
            </div>
          </div>
        </P.PopoverContent>
      </P.Popover>
    </div>
  );
}
