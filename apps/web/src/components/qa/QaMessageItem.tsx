import { isDynamicToolUIPart } from "ai";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Code2,
  Copy,
  FileSearch,
  FileText,
  Layers,
  Pencil,
  RotateCcw,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtSearchResult,
  ChainOfThoughtSearchResults,
  ChainOfThoughtStep,
  Message,
  MessageAction,
  MessageActions,
  MessageBranch,
  MessageBranchContent,
  MessageBranchNext,
  MessageBranchPage,
  MessageBranchPrevious,
  MessageBranchSelector,
  MessageContent,
  MessageResponse,
  Shimmer,
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
  Tool,
  ToolContent,
  ToolInput,
  ToolOutput,
} from "@/components/ai-elements";
import { Button } from "@/components/ui/button";
import { CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ChatFeedback,
  ChatMessage,
  EffectiveQaProfile,
  KbCitation,
} from "@/types";
import { OkfInlineCitationTag } from "./OkfInlineCitationTag";
import { QaFeedbackPopover } from "./QaFeedbackPopover";
import {
  extractCitations,
  extractMessageText,
  extractMeta,
  formatDurationMs,
  formatMessageMarkdown,
  injectInlineCitationLinks,
  type OkfChatUIMessage,
  parseToolOutput,
  trustStatusMeta,
} from "./qa-helpers";

function summarizeToolTrajectory(
  toolParts: ReturnType<OkfChatUIMessage["parts"]["filter"]>,
  totalLatencyMs?: number | null,
): string {
  let searchCount = 0;
  let readCount = 0;
  let totalHits = 0;
  for (const part of toolParts) {
    if (!isDynamicToolUIPart(part)) continue;
    const output =
      part.state === "output-available" ? parseToolOutput(part.output) : null;
    if (part.toolName.includes("search")) {
      searchCount += 1;
      totalHits += output?.count ?? output?.topHits?.length ?? 0;
    } else if (part.toolName.includes("read")) {
      readCount += 1;
    }
  }
  const segments: string[] = [];
  if (readCount > 0 && searchCount === 0) {
    segments.push(`已查阅 ${readCount} 处 OKF 章节`);
  } else {
    if (searchCount > 0) {
      segments.push(
        totalHits > 0
          ? `已检索 ${searchCount} 次（命中 ${totalHits} 条）`
          : `已检索 ${searchCount} 次`,
      );
    }
    if (readCount > 0) {
      segments.push(`查阅 ${readCount} 处 OKF 章节`);
    }
  }
  if (segments.length === 0) {
    segments.push(`已查阅 ${toolParts.length} 步检索记录`);
  }
  const dur = formatDurationMs(totalLatencyMs);
  if (dur) segments.push(dur);
  return segments.join(" · ");
}

interface QaMessageItemProps {
  config: ApiConfig;
  message: OkfChatUIMessage;
  serverMessage?: ChatMessage;
  profile: EffectiveQaProfile;
  isStreaming: boolean;
  isLatestAssistant?: boolean;
  isBusy: boolean;
  canGovern: boolean;
  branchInfo?: {
    branchKey: string;
    siblings: ChatMessage[];
    currentIndex: number;
  };
  inspectedMessageId?: string | null;
  inspectedCitationRef?: string | null;
  onSelectBranch?: (branchKey: string, index: number) => void;
  onInspectCitation: (
    messageId: string,
    citations: KbCitation[],
    citation: KbCitation,
  ) => void;
  onRegenerate?: () => void;
  onEditAndBranch?: (
    parentMessageId: string | null,
    editedText: string,
  ) => void;
  onFeedbackSaved?: (messageId: string, feedback: ChatFeedback) => void;
  onOpenKbJobs: (kbId: string) => void;
  onOpenWikiPage: (kbId: string, page: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function QaMessageItem({
  config,
  message,
  serverMessage,
  profile,
  isStreaming,
  isLatestAssistant = false,
  isBusy,
  canGovern,
  branchInfo,
  onSelectBranch,
  onInspectCitation,
  onRegenerate,
  onEditAndBranch,
  onFeedbackSaved,
  onOpenKbJobs,
  onOpenWikiPage,
  onNotify,
}: QaMessageItemProps) {
  const [copiedMode, setCopiedMode] = useState<"clean" | "footnotes" | null>(
    null,
  );
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [cotOpen, setCotOpen] = useState(false);
  const wasStreamingRef = useRef(isStreaming);

  useEffect(() => {
    if (!isStreaming && wasStreamingRef.current) {
      setCotOpen(false);
    }
    wasStreamingRef.current = isStreaming;
  }, [isStreaming]);

  const textContent = extractMessageText(message);
  const citations = useMemo(() => extractCitations(message), [message]);
  const meta = useMemo(() => extractMeta(message), [message]);
  const toolParts = useMemo(
    () => message.parts.filter(isDynamicToolUIPart),
    [message.parts],
  );

  const citationByIndex = useMemo(
    () => new Map(citations.map((c, idx) => [c.index ?? idx + 1, c])),
    [citations],
  );

  const enhancedMarkdown = useMemo(
    () => injectInlineCitationLinks(textContent, citations),
    [textContent, citations],
  );

  const groupedCitations = useMemo(() => {
    if (profile !== "cross-kb") return null;
    const map = new Map<
      string,
      { kbName: string; kbMode?: KbCitation["kbMode"]; items: KbCitation[] }
    >();
    for (const cit of citations) {
      const key = cit.kbId ?? cit.kbName ?? "default";
      const entry = map.get(key) ?? {
        kbName: cit.kbName ?? cit.kbId ?? "知识库",
        kbMode: cit.kbMode,
        items: [],
      };
      entry.items.push(cit);
      map.set(key, entry);
    }
    return Array.from(map.values());
  }, [profile, citations]);

  const handleCopy = async (includeFootnotes: boolean) => {
    const formatted = formatMessageMarkdown(message, includeFootnotes);
    if (!formatted) return;
    try {
      await navigator.clipboard.writeText(formatted);
      setCopiedMode(includeFootnotes ? "footnotes" : "clean");
      onNotify(
        includeFootnotes
          ? "已复制含引用脚注的 Markdown"
          : "已复制纯净 Markdown",
        "success",
      );
      window.setTimeout(() => setCopiedMode(null), 1600);
    } catch {
      onNotify("复制失败，请检查剪贴板权限", "error");
    }
  };

  const renderBranchControl = () => {
    if (!branchInfo || branchInfo.siblings.length <= 1 || !onSelectBranch) {
      return null;
    }
    return (
      <MessageBranch
        key={`${branchInfo.branchKey}:${branchInfo.siblings.length}:${branchInfo.currentIndex}`}
        defaultBranch={branchInfo.currentIndex}
        onBranchChange={(idx) => onSelectBranch(branchInfo.branchKey, idx)}
        className="w-auto gap-0"
      >
        <MessageBranchContent className="hidden">
          {branchInfo.siblings.map((sib) => (
            <span key={sib.id} />
          ))}
        </MessageBranchContent>
        <MessageBranchSelector className="h-6">
          <MessageBranchPrevious className="size-6 text-[#6B7280] hover:text-[#0F0F10]" />
          <MessageBranchPage className="px-1 font-mono text-[11px] tabular-nums text-[#6B7280]" />
          <MessageBranchNext className="size-6 text-[#6B7280] hover:text-[#0F0F10]" />
        </MessageBranchSelector>
      </MessageBranch>
    );
  };

  if (message.role === "user") {
    return (
      <Message from="user" className="max-w-[76%]">
        <MessageContent className="rounded-[18px] bg-[#F4F5F7] px-4 py-2.5 text-[#0F0F10]">
          {editing ? (
            <div className="flex min-w-[260px] flex-col gap-2 sm:min-w-[400px]">
              <Textarea
                aria-label="编辑问题并创建新分支"
                rows={3}
                value={editDraft}
                onValueChange={setEditDraft}
                className="bg-white text-[14.5px]"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setEditing(false)}
                >
                  取消
                </Button>
                <Button
                  size="xs"
                  disabled={!editDraft.trim() || isBusy}
                  onClick={() => {
                    const next = editDraft.trim();
                    setEditing(false);
                    onEditAndBranch?.(
                      serverMessage?.parentMessageId ?? null,
                      next,
                    );
                  }}
                >
                  发送新分支
                </Button>
              </div>
            </div>
          ) : (
            <p className="m-0 whitespace-pre-wrap text-[14.5px] leading-[1.6]">
              {textContent}
            </p>
          )}
        </MessageContent>

        {!editing && (
          <div className="flex items-center justify-end gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
            {renderBranchControl()}
            <MessageActions className="gap-0.5">
              <MessageAction
                label="复制提问"
                tooltip="复制提问"
                className="size-6 text-[#6B7280] hover:text-[#0F0F10]"
                onClick={() => void handleCopy(false)}
              >
                {copiedMode === "clean" ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
              </MessageAction>
              {onEditAndBranch && (
                <MessageAction
                  label="编辑并分支"
                  tooltip="编辑问题并创建新对话分支"
                  className="size-6 text-[#6B7280] hover:text-[#0F0F10]"
                  disabled={isBusy}
                  onClick={() => {
                    setEditDraft(textContent);
                    setEditing(true);
                  }}
                >
                  <Pencil size={12} aria-hidden="true" />
                </MessageAction>
              )}
            </MessageActions>
          </div>
        )}
      </Message>
    );
  }

  const resolvedServerMsgId = serverMessage?.id ?? null;
  const activeStepName = toolParts.find(
    (p) => p.state !== "output-available" && p.state !== "output-error",
  )?.toolName;
  const hasFeedback = Boolean(serverMessage?.feedback?.rating);
  const timingSummary = [
    meta?.mode === "claude-agent-sdk"
      ? "Claude Agent"
      : meta?.mode === "extractive-fallback"
        ? "快速检索"
        : null,
    meta?.latencyMs != null ? formatDurationMs(meta.latencyMs) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Message from="assistant" className="max-w-full">
      <MessageContent className="w-full gap-3">
        {meta?.mode === "extractive-fallback" && !isStreaming && (
          <div className="flex items-center gap-1.5 text-[12px] text-[#9A4A00]">
            <AlertTriangle size={12} className="shrink-0" aria-hidden="true" />
            <span>
              当前为快速检索综合降级模式，以下回答基于高分 OKF
              检索原文直接汇总。
            </span>
          </div>
        )}

        {meta?.aborted && !isStreaming && (
          <div className="text-[12px] text-[#9CA3AF]">已手动停止生成</div>
        )}

        {toolParts.length > 0 && (
          <ChainOfThought
            open={cotOpen}
            onOpenChange={setCotOpen}
            className="space-y-1.5"
          >
            <ChainOfThoughtHeader className="w-fit cursor-pointer gap-1.5 rounded-md px-0 py-0.5 text-[12.5px] font-normal text-[#6B7280] hover:text-[#0F0F10] [&>svg:first-child]:hidden [&>svg:last-child]:size-3.5 [&>svg:last-child]:text-[#9CA3AF]">
              {isStreaming ? (
                <span className="inline-flex items-center gap-2">
                  <span
                    className="size-1.5 shrink-0 animate-pulse rounded-full bg-[#3782FF]"
                    aria-hidden="true"
                  />
                  <Shimmer as="span" className="text-[12.5px] font-normal">
                    {activeStepName
                      ? `正在执行 ${activeStepName.replace(/^mcp__.*?__/, "")}...`
                      : summarizeToolTrajectory(toolParts, meta?.latencyMs)}
                  </Shimmer>
                </span>
              ) : (
                <span>
                  {summarizeToolTrajectory(toolParts, meta?.latencyMs)}
                </span>
              )}
            </ChainOfThoughtHeader>
            <ChainOfThoughtContent className="mt-1.5 space-y-2.5 pl-1 [&>div:last-child>div:first-child>div]:hidden">
              {toolParts.map((part) => {
                const output =
                  part.state === "output-available"
                    ? parseToolOutput(part.output)
                    : null;
                const running =
                  part.state === "input-available" ||
                  part.state === "input-streaming";
                const StepIcon = part.toolName.includes("search")
                  ? Search
                  : FileSearch;
                const displayToolName = part.toolName.replace(
                  /^mcp__.*?__/,
                  "",
                );
                return (
                  <ChainOfThoughtStep
                    key={part.toolCallId}
                    icon={StepIcon}
                    status={running ? "active" : "complete"}
                    className="text-xs [&>div:first-child>svg]:size-3.5 [&>div:first-child>svg]:text-[#9CA3AF]"
                    label={
                      running ? (
                        <Shimmer as="span" className="text-xs">
                          {`${displayToolName} 执行中...`}
                        </Shimmer>
                      ) : (
                        <span className="font-mono text-[12px] text-[#374151]">
                          {displayToolName}
                          {output?.durationMs != null
                            ? ` · ${formatDurationMs(output.durationMs)}`
                            : ""}
                        </span>
                      )
                    }
                    description={output?.summary}
                  >
                    {output?.topHits && output.topHits.length > 0 && (
                      <ChainOfThoughtSearchResults className="gap-1.5">
                        {output.topHits.slice(0, 5).map((hit, idx) => (
                          <ChainOfThoughtSearchResult
                            key={`${hit.kbId}:${hit.page}:${idx}`}
                            className="cursor-pointer border-[#EAECEF] bg-white text-[#374151] hover:border-[#C7DCFF] hover:text-[#1B5FD6]"
                            onClick={() =>
                              onOpenWikiPage(hit.kbId, hit.page, hit.section)
                            }
                          >
                            <span className="max-w-[160px] truncate">
                              {hit.title || hit.page}
                            </span>
                            <span className="font-mono tabular-nums text-[#1B5FD6]">
                              {hit.score.toFixed(1)}
                            </span>
                          </ChainOfThoughtSearchResult>
                        ))}
                      </ChainOfThoughtSearchResults>
                    )}

                    <Tool className="group/raw mb-0 rounded-none border-0 bg-transparent">
                      <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1 rounded-md py-0.5 text-[11.5px] font-normal text-[#9CA3AF] outline-none transition-colors hover:text-[#374151] focus-visible:text-[#0F0F10]">
                        <span>查看原始返回</span>
                        <ChevronDown
                          size={11}
                          className="transition-transform duration-150 group-data-[open]/raw:rotate-180"
                          aria-hidden="true"
                        />
                      </CollapsibleTrigger>
                      <ToolContent className="mt-1.5 space-y-2.5 rounded-xl border border-[#EAECEF] bg-[#FAFAFB]/70 p-3">
                        <ToolInput input={part.input} />
                        <ToolOutput
                          output={
                            part.state === "output-available"
                              ? part.output
                              : undefined
                          }
                          errorText={
                            part.state === "output-error"
                              ? part.errorText
                              : undefined
                          }
                        />
                      </ToolContent>
                    </Tool>
                  </ChainOfThoughtStep>
                );
              })}
            </ChainOfThoughtContent>
          </ChainOfThought>
        )}

        {textContent ? (
          <MessageResponse
            isAnimating={isStreaming}
            linkSafety={{ enabled: false }}
            className="text-[15px] leading-[1.75] text-[#1A1B1E] [&_h2]:font-semibold [&_h2]:tracking-[-0.015em] [&_h3]:font-semibold [&_h3]:tracking-[-0.015em]"
            components={{
              a: ({ href, children, ...rest }) => {
                if (href?.startsWith("#okf-cite-")) {
                  const num = Number(href.slice("#okf-cite-".length));
                  const cit = citationByIndex.get(num);
                  if (cit) {
                    return (
                      <OkfInlineCitationTag
                        citation={cit}
                        index={num}
                        messageId={message.id}
                        profile={profile}
                        onSelect={(selected) =>
                          onInspectCitation(message.id, citations, selected)
                        }
                      />
                    );
                  }
                }
                return (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[#1B5FD6] hover:underline"
                    {...rest}
                  >
                    {children}
                  </a>
                );
              },
            }}
          >
            {enhancedMarkdown}
          </MessageResponse>
        ) : isStreaming && toolParts.length === 0 ? (
          <div className="flex items-center gap-2">
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-[#3782FF]"
              aria-hidden="true"
            />
            <Shimmer as="span" className="text-[13px] font-normal">
              正在检索知识库并生成回答...
            </Shimmer>
          </div>
        ) : null}

        {citations.length > 0 && (
          <Sources className="mb-0">
            <SourcesTrigger
              count={citations.length}
              className="group/src inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-full border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1 text-[12px] font-medium text-[#4B5563] outline-none transition-[background-color,border-color,color] duration-150 hover:border-[#D8DCE3] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
            >
              <span>引用来源</span>
              <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                ({citations.length})
              </span>
              <ChevronDown
                size={12}
                className="text-[#9CA3AF] transition-transform duration-150 group-data-[open]/src:rotate-180"
                aria-hidden="true"
              />
            </SourcesTrigger>
            <SourcesContent className="mt-2.5 w-full gap-2.5">
              {groupedCitations ? (
                groupedCitations.map((group) => {
                  const ModeIcon =
                    group.kbMode === "code"
                      ? Code2
                      : group.kbMode === "docs"
                        ? FileText
                        : Layers;
                  return (
                    <div key={group.kbName} className="flex flex-col gap-1.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#6B7280]">
                        <ModeIcon size={11.5} aria-hidden="true" />
                        <span>{group.kbName}</span>
                        <span className="font-mono tabular-nums text-[#9CA3AF]">
                          ({group.items.length})
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {group.items.map((cit, idx) => {
                          const trust = trustStatusMeta(cit.trustStatus);
                          return (
                            <Source
                              key={`${cit.kbId ?? ""}:${cit.ref}`}
                              href={`#${cit.ref}`}
                              onClick={(event) => {
                                event.preventDefault();
                                onInspectCitation(message.id, citations, cit);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5F7FA] px-2.5 py-1 text-xs text-[#1F2937] transition-colors duration-150 hover:bg-[#EBF2FF] hover:text-[#1B5FD6]"
                            >
                              <span className="font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                                [{cit.index ?? idx + 1}]
                              </span>
                              <span className="max-w-[200px] truncate">
                                {cit.title ?? cit.page}
                                {cit.section ? ` § ${cit.section}` : ""}
                              </span>
                              <span
                                className={cn(
                                  "size-1.5 shrink-0 rounded-full",
                                  trust.dotClass,
                                )}
                                title={trust.label}
                                aria-hidden="true"
                              />
                            </Source>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {citations.map((cit, idx) => {
                    const trust = trustStatusMeta(cit.trustStatus);
                    return (
                      <Source
                        key={`${cit.kbId ?? ""}:${cit.ref}`}
                        href={`#${cit.ref}`}
                        onClick={(event) => {
                          event.preventDefault();
                          onInspectCitation(message.id, citations, cit);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5F7FA] px-2.5 py-1 text-xs text-[#1F2937] transition-colors duration-150 hover:bg-[#EBF2FF] hover:text-[#1B5FD6]"
                      >
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                          [{cit.index ?? idx + 1}]
                        </span>
                        <span className="max-w-[220px] truncate">
                          {cit.title ?? cit.page}
                          {cit.section ? ` § ${cit.section}` : ""}
                        </span>
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            trust.dotClass,
                          )}
                          title={trust.label}
                          aria-hidden="true"
                        />
                      </Source>
                    );
                  })}
                </div>
              )}
            </SourcesContent>
          </Sources>
        )}

        {!isStreaming && textContent && (
          <div
            className={cn(
              "flex flex-wrap items-center gap-1.5 pt-0.5 text-[#9CA3AF] transition-opacity duration-150",
              isLatestAssistant || hasFeedback
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
            )}
          >
            {renderBranchControl()}
            <MessageActions className="gap-0.5">
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <MessageAction
                      label="复制回答"
                      tooltip="复制 Markdown"
                      className="size-7 text-[#9CA3AF] hover:text-[#0F0F10]"
                    >
                      {copiedMode ? (
                        <Check
                          size={13}
                          className="text-[#00C352]"
                          aria-hidden="true"
                        />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                    </MessageAction>
                  }
                />
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => void handleCopy(false)}>
                    复制纯净 Markdown
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void handleCopy(true)}>
                    复制含引用脚注 Markdown
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {onRegenerate && (
                <MessageAction
                  label="重新生成"
                  tooltip="基于同一提问重新生成新分支"
                  className="size-7 text-[#9CA3AF] hover:text-[#0F0F10]"
                  disabled={isBusy}
                  onClick={onRegenerate}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                </MessageAction>
              )}

              <QaFeedbackPopover
                config={config}
                messageId={resolvedServerMsgId}
                citations={citations}
                initialFeedback={serverMessage?.feedback}
                canGovern={canGovern}
                onFeedbackSaved={(fb) => {
                  if (resolvedServerMsgId) {
                    onFeedbackSaved?.(resolvedServerMsgId, fb);
                  }
                }}
                onOpenKbJobs={onOpenKbJobs}
                onOpenWikiPage={onOpenWikiPage}
                onNotify={onNotify}
              />
            </MessageActions>

            {timingSummary && (
              <span className="ml-auto font-mono text-[11px] tabular-nums text-[#9CA3AF] opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                {timingSummary}
              </span>
            )}
          </div>
        )}
      </MessageContent>
    </Message>
  );
}
