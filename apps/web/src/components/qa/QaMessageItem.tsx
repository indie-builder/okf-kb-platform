import { CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { isDynamicToolUIPart } from "ai";
import * as I from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as COT from "@/components/ai-elements/chain-of-thought";
import * as M from "@/components/ai-elements/message";
import { Shimmer } from "@/components/ai-elements/shimmer";
import * as TL from "@/components/ai-elements/tool";
import { Button } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import type * as T from "@/types";
import {
  CitationMarkdown,
  CitationPills,
  menuBtn,
  msgAct,
  UserMsg,
} from "./OkfInlineCitationTag";
import { QaFeedbackPopover } from "./QaFeedbackPopover";
import * as H from "./qa-helpers";

function summarizeTrajectory(
  parts: ReturnType<H.OkfChatUIMessage["parts"]["filter"]>,
  latencyMs?: number | null,
) {
  let s = 0,
    r = 0,
    h = 0;
  for (const part of parts) {
    if (!isDynamicToolUIPart(part)) continue;
    const out =
      part.state === "output-available" ? H.parseToolOutput(part.output) : null;
    if (part.toolName.includes("search")) {
      s += 1;
      h += out?.count ?? out?.topHits?.length ?? 0;
    } else if (part.toolName.includes("read")) r += 1;
  }
  const segs =
    r && !s
      ? [`已查阅 ${r} 处 OKF 章节`]
      : [
          s && (h ? `已检索 ${s} 次（命中 ${h} 条）` : `已检索 ${s} 次`),
          r && `查阅 ${r} 处 OKF 章节`,
        ].filter((x): x is string => Boolean(x));
  if (!segs.length) segs.push(`已查阅 ${parts.length} 步检索记录`);
  const dur = H.formatDurationMs(latencyMs);
  if (dur) segs.push(dur);
  return segs.join(" · ");
}

const PULSE =
  "size-1.5 shrink-0 animate-pulse rounded-full bg-[var(--brand-blue)]";
const UACT =
  "size-6 text-muted-foreground hover:bg-surface-hover hover:text-foreground";
const AACT =
  "size-7 text-muted-foreground hover:bg-surface-hover hover:text-foreground";

export function QaMessageItem(p: {
  config: T.ApiConfig;
  message: H.OkfChatUIMessage;
  serverMessage?: T.ChatMessage;
  profile: T.EffectiveQaProfile;
  isStreaming: boolean;
  isLatestAssistant?: boolean;
  isBusy: boolean;
  canGovern: boolean;
  branchInfo?: {
    branchKey: string;
    siblings: T.ChatMessage[];
    currentIndex: number;
  };
  inspectedMessageId?: string | null;
  inspectedCitationRef?: string | null;
  onSelectBranch?: (branchKey: string, index: number) => void;
  onInspectCitation: (
    messageId: string,
    citations: T.KbCitation[],
    citation: T.KbCitation,
  ) => void;
  onRegenerate?: () => void;
  onEditAndBranch?: (
    parentMessageId: string | null,
    editedText: string,
  ) => void;
  onFeedbackSaved?: (messageId: string, feedback: T.ChatFeedback) => void;
  onOpenKbJobs: (kbId: string, feedbackId?: string) => void;
  onOpenWikiPage: H.WikiJumpFn;
  onNotify: H.NotifyFn;
}) {
  const [copied, setCopied] = useState<"clean" | "footnotes" | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [cotOpen, setCotOpen] = useState(false);
  const wasStreaming = useRef(p.isStreaming);

  useEffect(() => {
    if (!p.isStreaming && wasStreaming.current) setCotOpen(false);
    wasStreaming.current = p.isStreaming;
  }, [p.isStreaming]);

  const text = H.extractMessageText(p.message);
  const cits = useMemo(() => H.extractCitations(p.message), [p.message]);
  const meta = useMemo(() => H.extractMeta(p.message), [p.message]);
  const tools = useMemo(
    () => p.message.parts.filter(isDynamicToolUIPart),
    [p.message.parts],
  );

  const copy = async (fn: boolean) => {
    const md = H.formatMessageMarkdown(p.message, fn);
    if (!md) return;
    if (await H.copyText(md)) {
      setCopied(fn ? "footnotes" : "clean");
      p.onNotify(
        fn ? "已复制含引用脚注的 Markdown" : "已复制纯净 Markdown",
        "success",
      );
      window.setTimeout(() => setCopied(null), 1600);
    } else p.onNotify("复制失败，请检查剪贴板权限", "error");
  };

  const b = p.branchInfo;
  const branch = b && b.siblings.length > 1 && p.onSelectBranch && (
    <M.MessageBranch
      key={`${b.branchKey}:${b.siblings.length}:${b.currentIndex}`}
      defaultBranch={b.currentIndex}
      onBranchChange={(i) => p.onSelectBranch?.(b.branchKey, i)}
      className="w-auto gap-0"
    >
      <M.MessageBranchContent className="hidden">
        {b.siblings.map((s) => (
          <span key={s.id} />
        ))}
      </M.MessageBranchContent>
      <M.MessageBranchSelector className="h-6">
        <M.MessageBranchPrevious className={UACT} />
        <M.MessageBranchPage className="px-1 font-mono text-[12px] tabular-nums text-muted-foreground" />
        <M.MessageBranchNext className={UACT} />
      </M.MessageBranchSelector>
    </M.MessageBranch>
  );

  if (p.message.role === "user") {
    const editBox = editing ? (
      <div className="flex min-w-[260px] flex-col gap-2 sm:min-w-[400px]">
        <Textarea
          aria-label="编辑问题并创建新分支"
          rows={3}
          value={draft}
          onValueChange={setDraft}
          className="bg-surface text-[15px]"
        />
        <div className="flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="xs" onClick={() => setEditing(false)}>
            取消
          </Button>
          <Button
            size="xs"
            disabled={!draft.trim() || p.isBusy}
            onClick={() => {
              setEditing(false);
              p.onEditAndBranch?.(
                p.serverMessage?.parentMessageId ?? null,
                draft.trim(),
              );
            }}
          >
            发送新分支
          </Button>
        </div>
      </div>
    ) : undefined;
    return (
      <UserMsg text={text} body={editBox}>
        {!editing && (
          <div className="okf-hover-reveal flex items-center justify-end gap-1">
            {branch}
            <M.MessageActions className="gap-0.5">
              {msgAct(
                "复制提问",
                "复制提问",
                copied === "clean" ? (
                  <I.Check size={12} aria-hidden />
                ) : (
                  <I.Copy size={12} aria-hidden />
                ),
                UACT,
                () => void copy(false),
              )}
              {p.onEditAndBranch &&
                msgAct(
                  "编辑并分支",
                  "编辑问题并创建新对话分支",
                  <I.Pencil size={12} aria-hidden />,
                  UACT,
                  () => {
                    setDraft(text);
                    setEditing(true);
                  },
                  p.isBusy,
                )}
            </M.MessageActions>
          </div>
        )}
      </UserMsg>
    );
  }

  const msgId = p.serverMessage?.id ?? null;
  const active = tools.find(
    (tp) => tp.state !== "output-available" && tp.state !== "output-error",
  )?.toolName;
  const modeLbl =
    meta?.mode === "claude-agent-sdk"
      ? "Claude Agent"
      : meta?.mode === "extractive-fallback"
        ? "原文摘录"
        : null;
  const timing = [
    modeLbl,
    meta?.latencyMs != null ? H.formatDurationMs(meta.latencyMs) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const inspect = (c: T.KbCitation) =>
    p.onInspectCitation(p.message.id, cits, c);
  const traj = summarizeTrajectory(tools, meta?.latencyMs);

  const cot = tools.length > 0 && (
    <COT.ChainOfThought
      open={cotOpen}
      onOpenChange={setCotOpen}
      className="space-y-1.5"
    >
      <COT.ChainOfThoughtHeader className="w-fit cursor-pointer gap-1.5 rounded-[6px] px-0 py-0.5 text-[13px] font-normal text-muted-foreground hover:text-foreground [&>svg:first-child]:hidden [&>svg:last-child]:size-3.5 [&>svg:last-child]:text-muted-foreground">
        {p.isStreaming ? (
          <span className="inline-flex items-center gap-2">
            <span className={PULSE} aria-hidden />
            <Shimmer as="span" className="text-[13px] font-normal">
              {active
                ? `正在执行 ${active.replace(/^mcp__.*?__/, "")}...`
                : traj}
            </Shimmer>
          </span>
        ) : (
          <span>{traj}</span>
        )}
      </COT.ChainOfThoughtHeader>
      <COT.ChainOfThoughtContent className="mt-1.5 space-y-2.5 pl-1 [&>div:last-child>div:first-child>div]:hidden">
        {tools.map((part) => {
          const out =
            part.state === "output-available"
              ? H.parseToolOutput(part.output)
              : null;
          const run =
            part.state === "input-available" ||
            part.state === "input-streaming";
          const name = part.toolName.replace(/^mcp__.*?__/, "");
          const lbl = run ? (
            <Shimmer
              as="span"
              className="text-[12px]"
            >{`${name} 执行中...`}</Shimmer>
          ) : (
            <span className="font-mono text-[12px] text-text-secondary">
              {name}
              {out?.durationMs != null
                ? ` · ${H.formatDurationMs(out.durationMs)}`
                : ""}
            </span>
          );
          return (
            <COT.ChainOfThoughtStep
              key={part.toolCallId}
              icon={part.toolName.includes("search") ? I.Search : I.FileSearch}
              status={run ? "active" : "complete"}
              className="text-[12px] [&>div:first-child>svg]:size-3.5 [&>div:first-child>svg]:text-muted-foreground"
              label={lbl}
              description={out?.summary}
            >
              {!!out?.topHits?.length && (
                <COT.ChainOfThoughtSearchResults className="gap-1.5">
                  {out.topHits.slice(0, 5).map((h, i) => {
                    const open = H.hitAction(
                      h,
                      cits,
                      p.onOpenWikiPage,
                      (index) => inspect(cits[index]!),
                    );
                    return (
                      <button
                        type="button"
                        key={`${h.kbId}:${h.page}:${i}`}
                        onClick={open}
                        disabled={!open}
                        className="group min-w-0 transition-transform duration-[160ms] ease-[var(--ease-out)] enabled:cursor-pointer enabled:active:scale-[0.97] motion-reduce:enabled:active:scale-100"
                      >
                        <COT.ChainOfThoughtSearchResult className="max-w-full border-border-subtle bg-surface-subtle text-text-secondary group-enabled:group-hover:border-accent-border group-enabled:group-hover:bg-accent group-enabled:group-hover:text-accent-foreground">
                          <span className="max-w-[160px] truncate">
                            {h.title || h.page}
                          </span>
                          <span className="font-mono tabular-nums text-accent-foreground">
                            {h.score.toFixed(1)}
                          </span>
                        </COT.ChainOfThoughtSearchResult>
                      </button>
                    );
                  })}
                </COT.ChainOfThoughtSearchResults>
              )}
              <TL.Tool className="group/raw mb-0 rounded-none border-0 bg-transparent">
                <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] py-0.5 text-[12px] font-normal text-muted-foreground outline-none transition-colors duration-[160ms] ease-[var(--ease-out)] hover:text-foreground focus-visible:text-foreground">
                  查看原始返回
                  <I.ChevronDown
                    size={11}
                    className="transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none group-data-[open]/raw:rotate-180"
                    aria-hidden
                  />
                </CollapsibleTrigger>
                <TL.ToolContent className="mt-1.5 space-y-2.5 rounded-[10px] border border-border-subtle bg-surface-subtle/60 p-3">
                  <TL.ToolInput input={part.input} />
                  <TL.ToolOutput
                    output={
                      part.state === "output-available"
                        ? part.output
                        : undefined
                    }
                    errorText={
                      part.state === "output-error" ? part.errorText : undefined
                    }
                  />
                </TL.ToolContent>
              </TL.Tool>
            </COT.ChainOfThoughtStep>
          );
        })}
      </COT.ChainOfThoughtContent>
    </COT.ChainOfThought>
  );

  return (
    <M.Message from="assistant" className="max-w-full">
      <M.MessageContent className="w-full gap-3">
        {meta?.mode === "extractive-fallback" && !p.isStreaming && (
          <div className="flex items-center gap-1.5 text-[12px] text-text-secondary">
            <I.BookOpen size={14} className="shrink-0" aria-hidden />
            {cits.length
              ? "以下内容摘自知识库，未调用生成模型。"
              : "已在所选知识库中检索，未调用生成模型。"}
          </div>
        )}
        {meta?.aborted && !p.isStreaming && (
          <div className="text-[12px] text-muted-foreground">
            已手动停止生成
          </div>
        )}
        {cot}
        {text ? (
          <CitationMarkdown
            text={text}
            citations={cits}
            messageId={p.message.id}
            profile={p.profile}
            isAnimating={p.isStreaming}
            onSelect={inspect}
          />
        ) : p.isStreaming && !tools.length ? (
          <div className="flex items-center gap-2">
            <span className={PULSE} aria-hidden />
            <Shimmer as="span" className="text-[13px] font-normal">
              正在检索知识库并生成回答...
            </Shimmer>
          </div>
        ) : null}
        {cits.length > 0 && (
          <CitationPills
            citations={cits}
            grouped={p.profile === "cross-kb"}
            showSection
            onSelect={inspect}
          />
        )}
        {!p.isStreaming && text && (
          <div
            className={`flex flex-wrap items-center gap-1.5 pt-0.5 text-muted-foreground ${p.isLatestAssistant || p.serverMessage?.feedback?.rating ? "opacity-100" : "okf-hover-reveal has-[[data-open]]:opacity-100!"}`}
          >
            {branch}
            <M.MessageActions className="gap-0.5">
              {menuBtn(
                [
                  [null, "复制纯净 Markdown", () => void copy(false)],
                  [null, "复制含引用脚注 Markdown", () => void copy(true)],
                ],
                "start",
                <DropdownMenuTrigger
                  render={msgAct(
                    "复制回答",
                    "复制 Markdown",
                    copied ? (
                      <I.Check size={13} className="text-ok" aria-hidden />
                    ) : (
                      <I.Copy size={13} aria-hidden />
                    ),
                    AACT,
                  )}
                />,
              )}
              {p.onRegenerate &&
                msgAct(
                  "重新生成",
                  "基于同一提问重新生成新分支",
                  <I.RotateCcw size={13} aria-hidden />,
                  AACT,
                  p.onRegenerate,
                  p.isBusy,
                )}
              <QaFeedbackPopover
                config={p.config}
                messageId={msgId}
                citations={cits}
                initialFeedback={p.serverMessage?.feedback}
                canGovern={p.canGovern}
                onFeedbackSaved={(fb) =>
                  msgId && p.onFeedbackSaved?.(msgId, fb)
                }
                onOpenKbJobs={p.onOpenKbJobs}
                onOpenWikiPage={p.onOpenWikiPage}
                onNotify={p.onNotify}
              />
            </M.MessageActions>
            {timing && (
              <span className="okf-hover-reveal ml-auto font-mono text-[12px] tabular-nums text-muted-foreground">
                {timing}
              </span>
            )}
          </div>
        )}
      </M.MessageContent>
    </M.Message>
  );
}
