import { isDynamicToolUIPart } from "ai";
import {
  AlertTriangle,
  Bot,
  Check,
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
  ToolHeader,
  ToolInput,
  ToolOutput,
  type ToolPart,
} from "@/components/ai-elements";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

function normalizeToolState(state: string): ToolPart["state"] {
  if (state === "output-available") return "output-available";
  if (state === "output-error") return "output-error";
  if (state === "input-available") return "input-available";
  return "input-streaming";
}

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
  if (searchCount > 0) {
    segments.push(
      totalHits > 0
        ? `检索 ${searchCount} 次（命中 ${totalHits} 条）`
        : `检索 ${searchCount} 次`,
    );
  }
  if (readCount > 0) {
    segments.push(`精读 ${readCount} 处 OKF 章节`);
  }
  if (segments.length === 0) {
    segments.push(`执行 ${toolParts.length} 步工具调用`);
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
  const [cotOpen, setCotOpen] = useState(isStreaming);
  const wasStreamingRef = useRef(isStreaming);

  useEffect(() => {
    if (isStreaming) {
      setCotOpen(true);
    } else if (wasStreamingRef.current) {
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
        <MessageBranchSelector className="h-7">
          <MessageBranchPrevious className="size-6" />
          <MessageBranchPage className="px-1.5 font-mono text-[11px] tabular-nums" />
          <MessageBranchNext className="size-6" />
        </MessageBranchSelector>
      </MessageBranch>
    );
  };

  if (message.role === "user") {
    return (
      <Message from="user" className="max-w-[88%]">
        <MessageContent className="rounded-2xl bg-[#F1F2F4] px-4 py-3 text-[#0F0F10]">
          {editing ? (
            <div className="flex min-w-[280px] flex-col gap-2 sm:min-w-[420px]">
              <Textarea
                aria-label="编辑问题并创建新分支"
                rows={3}
                value={editDraft}
                onValueChange={setEditDraft}
                className="bg-white text-[14px]"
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
            <p className="m-0 whitespace-pre-wrap text-[14px] leading-relaxed">
              {textContent}
            </p>
          )}
        </MessageContent>

        {!editing && (
          <div className="flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {renderBranchControl()}
            <MessageActions>
              <MessageAction
                label="复制提问"
                tooltip="复制提问"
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

  return (
    <Message from="assistant" className="max-w-full">
      <MessageContent className="w-full gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex size-5 items-center justify-center rounded-md bg-[#E6F0FF] text-[#256FE8]">
            <Bot size={13} aria-hidden="true" />
          </span>
          <span className="text-[13px] font-semibold text-[#0F0F10]">
            OKF Agent
          </span>
          {meta?.mode && (
            <Badge
              variant={
                meta.mode === "claude-agent-sdk" ? "accent" : "secondary"
              }
            >
              {meta.mode === "claude-agent-sdk"
                ? "Claude Agent"
                : "快速检索综合"}
            </Badge>
          )}
          {meta?.aborted && <Badge variant="warning">已手动停止</Badge>}
          {meta?.latencyMs != null && !isStreaming && (
            <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
              {formatDurationMs(meta.latencyMs)}
              {meta.outputTokens != null ? ` · ${meta.outputTokens} tok` : ""}
            </span>
          )}
          {isStreaming && (
            <Shimmer as="span" className="text-xs font-medium">
              {activeStepName
                ? `正在执行 ${activeStepName}...`
                : "正在检索与生成回答..."}
            </Shimmer>
          )}
        </div>

        {meta?.mode === "extractive-fallback" && !isStreaming && (
          <div className="flex items-center gap-2 rounded-lg border border-[#FCD99B] bg-[#FFF7E6] px-3 py-2 text-xs text-[#9A4A00]">
            <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
            <span>
              当前为「快速检索综合」降级模式（未配置 Claude Agent SDK
              密钥或发生降级），以下回答基于高分 OKF 检索原文直接汇总。
            </span>
          </div>
        )}

        {toolParts.length > 0 && (
          <div className="rounded-xl border border-[#EAECEF] bg-[#FAFAFB] px-3.5 py-2.5">
            <ChainOfThought open={cotOpen} onOpenChange={setCotOpen}>
              <ChainOfThoughtHeader className="text-xs font-medium text-[#374151]">
                {isStreaming ? (
                  <Shimmer as="span" className="text-xs font-medium">
                    {`Agent 检索轨迹 · ${summarizeToolTrajectory(toolParts, meta?.latencyMs)}`}
                  </Shimmer>
                ) : (
                  <span>
                    {summarizeToolTrajectory(toolParts, meta?.latencyMs)}
                  </span>
                )}
              </ChainOfThoughtHeader>
              <ChainOfThoughtContent className="space-y-2 pt-1">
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
                  return (
                    <ChainOfThoughtStep
                      key={part.toolCallId}
                      icon={StepIcon}
                      status={running ? "active" : "complete"}
                      label={
                        running ? (
                          <Shimmer as="span" className="text-xs">
                            {`${part.toolName} 执行中...`}
                          </Shimmer>
                        ) : (
                          <span className="font-mono text-xs text-[#1F2937]">
                            {part.toolName}
                            {output?.durationMs != null
                              ? ` (${formatDurationMs(output.durationMs)})`
                              : ""}
                          </span>
                        )
                      }
                      description={output?.summary}
                    >
                      {output?.topHits && output.topHits.length > 0 && (
                        <ChainOfThoughtSearchResults>
                          {output.topHits.slice(0, 5).map((hit, idx) => (
                            <ChainOfThoughtSearchResult
                              key={`${hit.kbId}:${hit.page}:${idx}`}
                              className="cursor-pointer border-[#E5E7EB] bg-white hover:border-[#B8D4FF] hover:text-[#1B5FD6]"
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
                      <Tool className="mb-0 border-[#EAECEF] bg-white">
                        <ToolHeader
                          type="dynamic-tool"
                          toolName={part.toolName}
                          state={normalizeToolState(part.state)}
                          title="查看原始参数与返回"
                          className="p-2 text-xs"
                        />
                        <ToolContent className="p-3">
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
          </div>
        )}

        {textContent ? (
          <MessageResponse
            isAnimating={isStreaming}
            linkSafety={{ enabled: false }}
            className="text-[15px] leading-[1.72]"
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
        ) : isStreaming ? (
          <Shimmer as="p" className="m-0 text-[13px]">
            正在综合 OKF 知识库章节并核验 Grounded Claims...
          </Shimmer>
        ) : null}

        {citations.length > 0 && (
          <Sources defaultOpen className="mb-0">
            <SourcesTrigger
              count={citations.length}
              className="cursor-pointer text-xs font-medium text-[#4B5563] hover:text-[#0F0F10]"
            >
              <span>引用了 {citations.length} 处 OKF 知识来源</span>
            </SourcesTrigger>
            <SourcesContent className="mt-2 w-full gap-2.5">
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
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#6B7280]">
                        <ModeIcon size={12} aria-hidden="true" />
                        <span>{group.kbName}</span>
                        <span className="font-mono tabular-nums">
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
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1 text-xs text-[#0F0F10] transition-colors hover:border-[#B8D4FF] hover:bg-[#E6F0FF]/60"
                            >
                              <span className="font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                                [{cit.index ?? idx + 1}]
                              </span>
                              <span className="max-w-[200px] truncate font-medium">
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
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1 text-xs text-[#0F0F10] transition-colors hover:border-[#B8D4FF] hover:bg-[#E6F0FF]/60"
                      >
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                          [{cit.index ?? idx + 1}]
                        </span>
                        <span className="max-w-[220px] truncate font-medium">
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
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {renderBranchControl()}
            <MessageActions>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <MessageAction label="复制回答" tooltip="复制 Markdown">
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
          </div>
        )}
      </MessageContent>
    </Message>
  );
}
