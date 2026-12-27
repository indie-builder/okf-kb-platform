import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  isDynamicToolUIPart,
  isTextUIPart,
  type UIMessage,
} from "ai";
import {
  Bot,
  Check,
  Copy,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  MoreHorizontal,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getChatEndpointConfig, readKbSections } from "@/api";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
  Suggestion,
  Suggestions,
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
  type ToolPart,
} from "@/components/ai-elements";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { ProvenanceDrawer } from "@/components/ProvenanceDrawer";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  KbCitation,
  KbReadResponse,
  KnowledgeBase,
  Workspace,
} from "@/types";

export type OkfChatUIMessage = UIMessage<
  never,
  {
    citations: { citations: KbCitation[] };
    meta: { mode: "claude-agent-sdk" | "extractive-fallback" };
  }
>;

interface ChatSession {
  id: string;
  title: string;
  updatedAt: string;
  messages: OkfChatUIMessage[];
}

interface CrossKbChatViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kbs: KnowledgeBase[];
  onJumpToCitation: (kbId: string, page: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const STARTER_PROMPTS = [
  {
    title: "梳理核心架构与模块职责",
    prompt: "梳理当前知识库的核心架构与模块职责",
  },
  {
    title: "总结鉴权、限流与错误码规范",
    prompt: "总结 API 鉴权、限流与错误码规范",
  },
  {
    title: "了解 Remote MCP 与 CLI 接入",
    prompt: "如何通过 Remote MCP 与 CLI 接入本平台？",
  },
];

function sessionStorageKey(wsId: string): string {
  return `okf_kb_chat_sessions_v2_${wsId}`;
}

function loadSessions(wsId: string): ChatSession[] {
  try {
    const raw = window.localStorage.getItem(sessionStorageKey(wsId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ChatSession[]) : [];
  } catch {
    return [];
  }
}

function extractMessageText(message: OkfChatUIMessage): string {
  return message.parts
    .filter(isTextUIPart)
    .map((part) => part.text)
    .join("");
}

function extractCitations(message: OkfChatUIMessage): KbCitation[] {
  const seen = new Set<string>();
  const out: KbCitation[] = [];
  for (const part of message.parts) {
    if (part.type === "data-citations" && Array.isArray(part.data?.citations)) {
      for (const cit of part.data.citations) {
        if (seen.has(cit.ref)) continue;
        seen.add(cit.ref);
        out.push(cit);
      }
    }
  }
  return out;
}

function extractMode(
  message: OkfChatUIMessage,
): "claude-agent-sdk" | "extractive-fallback" | null {
  for (const part of message.parts) {
    if (part.type === "data-meta" && part.data?.mode) {
      return part.data.mode;
    }
  }
  return null;
}

function normalizeToolState(state: string): ToolPart["state"] {
  if (state === "output-available") return "output-available";
  if (state === "output-error") return "output-error";
  if (state === "input-available") return "input-available";
  return "input-streaming";
}

function extractToolSummary(output: unknown, input: unknown): string {
  if (
    typeof output === "object" &&
    output !== null &&
    "summary" in output &&
    typeof (output as { summary?: unknown }).summary === "string"
  ) {
    return (output as { summary: string }).summary.slice(0, 88);
  }
  if (input && typeof input === "object" && Object.keys(input).length > 0) {
    return JSON.stringify(input).slice(0, 80);
  }
  return "";
}

export function CrossKbChatView({
  config,
  workspace,
  kbs,
  onJumpToCitation,
  onNotify,
}: CrossKbChatViewProps) {
  const wsId = workspace?.id ?? "ws-default";

  const [sessions, setSessions] = useState<ChatSession[]>(() =>
    loadSessions(wsId),
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(
    () => loadSessions(wsId)[0]?.id ?? `chat-${Date.now()}`,
  );
  const [allKbsSelected, setAllKbsSelected] = useState(true);
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<KbReadResponse | null>(null);
  const [pendingDeleteSession, setPendingDeleteSession] =
    useState<ChatSession | null>(null);

  const effectiveKbIds = useMemo(
    () =>
      allKbsSelected || selectedKbIds.length === 0
        ? kbs.map((k) => k.id)
        : selectedKbIds,
    [allKbsSelected, selectedKbIds, kbs],
  );

  const requestBodyRef = useRef<Record<string, unknown>>({});
  requestBodyRef.current = {
    workspaceId: wsId,
    kbIds: effectiveKbIds,
    ...(effectiveKbIds.length === 1 ? { kbId: effectiveKbIds[0] } : {}),
  };

  const configRef = useRef(config);
  configRef.current = config;

  const chatApiUrl = useMemo(() => getChatEndpointConfig(config).api, [config]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<OkfChatUIMessage>({
        api: chatApiUrl,
        credentials: "include",
        headers: () => getChatEndpointConfig(configRef.current).headers,
        body: () => requestBodyRef.current,
      }),
    [chatApiUrl],
  );

  const initialSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const {
    messages,
    status,
    error,
    sendMessage,
    stop,
    regenerate,
    setMessages,
  } = useChat<OkfChatUIMessage>({
    id: activeSessionId,
    messages: initialSession?.messages ?? [],
    transport,
    onError: (err) => {
      onNotify(err.message || "跨库问答请求失败", "error");
    },
  });

  const isBusy = status === "submitted" || status === "streaming";

  useEffect(() => {
    const loaded = loadSessions(wsId);
    const nextId = loaded[0]?.id ?? `chat-${Date.now()}`;
    setSessions(loaded);
    setActiveSessionId(nextId);
    setMessages(loaded[0]?.messages ?? []);
    setAllKbsSelected(true);
    setSelectedKbIds([]);
  }, [wsId, setMessages]);

  useEffect(() => {
    if (messages.length === 0) return;
    const firstUser = messages.find((m) => m.role === "user");
    const derivedTitle = firstUser
      ? extractMessageText(firstUser).slice(0, 32) || "新会话"
      : "新会话";
    const nowIso = new Date().toISOString();
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === activeSessionId);
      const next = exists
        ? prev.map((s) =>
            s.id === activeSessionId
              ? { ...s, title: derivedTitle, updatedAt: nowIso, messages }
              : s,
          )
        : [
            {
              id: activeSessionId,
              title: derivedTitle,
              updatedAt: nowIso,
              messages,
            },
            ...prev,
          ];
      return next.slice(0, 20);
    });
  }, [messages, activeSessionId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        sessionStorageKey(wsId),
        JSON.stringify(sessions.slice(0, 20)),
      );
    } catch {
      return;
    }
  }, [sessions, wsId]);

  const selectSession = (session: ChatSession) => {
    if (isBusy) return;
    setActiveSessionId(session.id);
    setMessages(session.messages);
  };

  const handleNewSession = () => {
    if (isBusy) return;
    const nextId = `chat-${Date.now()}`;
    setActiveSessionId(nextId);
    setMessages([]);
    setInput("");
  };

  const handleDeleteSession = (sessionId: string) => {
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== sessionId);
      if (activeSessionId === sessionId) {
        const fallback = remaining[0];
        if (fallback) {
          setActiveSessionId(fallback.id);
          setMessages(fallback.messages);
        } else {
          setActiveSessionId(`chat-${Date.now()}`);
          setMessages([]);
        }
      }
      return remaining;
    });
  };

  const toggleKbSelection = (kbId: string, checked: boolean) => {
    setAllKbsSelected(false);
    setSelectedKbIds((prev) => {
      if (checked) return prev.includes(kbId) ? prev : [...prev, kbId];
      return prev.filter((id) => id !== kbId);
    });
  };

  const openCitationProvenance = async (cit: KbCitation) => {
    const targetKbId = cit.kbId ?? selectedKbIds[0] ?? kbs[0]?.id;
    if (!targetKbId) return;
    if (!cit.section) {
      onJumpToCitation(targetKbId, cit.page);
      return;
    }
    setDrawerOpen(true);
    setDrawerLoading(true);
    setDrawerError(null);
    setDrawerData(null);
    try {
      const data = await readKbSections(config, {
        kbId: targetKbId,
        page: cit.page,
        sections: [cit.section],
        includeProvenance: true,
      });
      setDrawerData(data);
    } catch (err) {
      setDrawerError(
        err instanceof Error ? err.message : "加载引用章节溯源失败",
      );
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleSubmitText = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || isBusy) return;
    if (kbs.length === 0) {
      onNotify("当前项目暂无知识库，请先创建并编译知识库", "error");
      return;
    }
    setInput("");
    void sendMessage({ text: trimmed });
  };

  const handleCopyMessage = async (msg: OkfChatUIMessage) => {
    const text = extractMessageText(msg);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(msg.id);
      onNotify("已复制回答内容", "success");
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === msg.id ? null : curr));
      }, 1600);
    } catch {
      onNotify("复制失败", "error");
    }
  };

  const scopeSummary =
    allKbsSelected || selectedKbIds.length === 0
      ? `全部知识库 (${kbs.length})`
      : `已选 ${selectedKbIds.length} / ${kbs.length} 个知识库`;

  return (
    <PageShell>
      <PageHeader
        icon={<MessageSquareText size={16} />}
        title="跨库智能问答"
        meta={
          <Badge variant="accent" className="font-normal">
            {scopeSummary}
          </Badge>
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={handleNewSession}
            disabled={isBusy}
          >
            <MessageSquarePlus size={14} aria-hidden="true" />
            新建会话
          </Button>
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white max-[960px]:flex-col">
        <aside className="flex w-[256px] shrink-0 flex-col border-r border-[#EAECEF] bg-[#FAFAFB] max-[960px]:h-[210px] max-[960px]:w-full max-[960px]:border-r-0 max-[960px]:border-b">
          <div className="flex flex-col gap-2 border-b border-[#EAECEF] p-3.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[#6B7280]">
              <span>检索知识库范围</span>
              <span className="font-mono tabular-nums">
                {allKbsSelected || selectedKbIds.length === 0
                  ? kbs.length
                  : selectedKbIds.length}
                /{kbs.length}
              </span>
            </div>

            {kbs.length === 0 ? (
              <p className="m-0 text-xs text-[#6B7280]">当前项目暂无知识库。</p>
            ) : (
              <div className="flex max-h-[168px] flex-col gap-1.5 overflow-y-auto">
                <label className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-[13px] font-medium text-[#0F0F10] hover:bg-[#F1F2F4]">
                  <Checkbox
                    checked={allKbsSelected || selectedKbIds.length === 0}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        setAllKbsSelected(true);
                        setSelectedKbIds([]);
                      } else if (kbs[0]) {
                        setAllKbsSelected(false);
                        setSelectedKbIds([kbs[0].id]);
                      }
                    }}
                  />
                  <span className="truncate">全部知识库</span>
                </label>

                {kbs.map((kb) => {
                  const checked =
                    !allKbsSelected && selectedKbIds.includes(kb.id);
                  return (
                    <label
                      key={kb.id}
                      className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-[13px] text-[#374151] hover:bg-[#F1F2F4]"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(next) =>
                          toggleKbSelection(kb.id, Boolean(next))
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{kb.name}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <div className="px-4 pt-3 pb-1.5 text-xs font-semibold text-[#6B7280]">
              近期会话 ({sessions.length})
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
              {sessions.length === 0 ? (
                <div className="px-2 py-6 text-center text-xs text-[#6B7280]">
                  暂无历史会话，直接在右侧提问即可开始。
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {sessions.map((session) => {
                    const isActive = session.id === activeSessionId;
                    return (
                      <div
                        key={session.id}
                        className={cn(
                          "flex items-center gap-1 rounded-[10px] border px-2 py-1.5",
                          isActive
                            ? "border-[#B8D4FF] bg-[#E6F0FF]"
                            : "border-transparent hover:bg-[#F1F2F4]",
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="xs"
                          className="h-auto min-w-0 flex-1 justify-start p-0 text-left font-normal hover:bg-transparent"
                          onClick={() => selectSession(session)}
                        >
                          <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                            {session.title}
                          </span>
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            className="size-6"
                            aria-label={`更多会话操作 ${session.title}`}
                          >
                            <MoreHorizontal size={13} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              destructive
                              onSelect={() => setPendingDeleteSession(session)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              删除会话
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
          <Conversation>
            {messages.length === 0 ? (
              <ConversationEmptyState
                icon={<Bot size={24} aria-hidden="true" />}
                title="基于项目 OKF v0.3 知识体系进行跨库问答"
                description="在左侧勾选需要检索的知识库范围，Agent 将自动执行 OKF 章节检索与原文精读，流式生成带可溯源引用的回答。"
              >
                <Suggestions>
                  {STARTER_PROMPTS.map((item) => (
                    <Suggestion
                      key={item.prompt}
                      title={item.title}
                      suggestion={item.prompt}
                      disabled={isBusy}
                      onClick={(prompt) => handleSubmitText(prompt)}
                    />
                  ))}
                </Suggestions>
              </ConversationEmptyState>
            ) : (
              <ConversationContent>
                {messages.map((msg, msgIndex) => {
                  const isLast = msgIndex === messages.length - 1;
                  const isStreamingMsg =
                    isLast && msg.role === "assistant" && isBusy;
                  const textContent = extractMessageText(msg);
                  const citations = extractCitations(msg);
                  const mode = extractMode(msg);
                  const toolParts = msg.parts.filter(isDynamicToolUIPart);

                  if (msg.role === "user") {
                    return (
                      <Message key={msg.id} from="user">
                        <MessageContent>
                          <p className="m-0 whitespace-pre-wrap text-[14px]">
                            {textContent}
                          </p>
                        </MessageContent>
                      </Message>
                    );
                  }

                  return (
                    <Message key={msg.id} from="assistant">
                      <MessageContent>
                        <div className="flex items-center gap-2">
                          <span className="inline-flex size-5 items-center justify-center rounded-md bg-[#E6F0FF] text-[#256FE8]">
                            <Bot size={13} aria-hidden="true" />
                          </span>
                          <span className="text-[13px] font-semibold text-[#0F0F10]">
                            OKF Agent
                          </span>
                          {mode && (
                            <Badge
                              variant={
                                mode === "claude-agent-sdk"
                                  ? "success"
                                  : "secondary"
                              }
                            >
                              {mode === "claude-agent-sdk"
                                ? "Claude Agent"
                                : "快速检索综合"}
                            </Badge>
                          )}
                          {isStreamingMsg && (
                            <span className="inline-flex items-center gap-1 text-xs text-[#1B5FD6]">
                              <Loader2
                                size={12}
                                className="animate-spin"
                                aria-hidden="true"
                              />
                              思考与生成中
                            </span>
                          )}
                        </div>

                        {toolParts.length > 0 && (
                          <div className="flex flex-col gap-1.5">
                            {toolParts.map((part) => {
                              const summary = extractToolSummary(
                                part.state === "output-available"
                                  ? part.output
                                  : undefined,
                                part.input,
                              );
                              return (
                                <Tool key={part.toolCallId}>
                                  <ToolHeader
                                    type="dynamic-tool"
                                    toolName={part.toolName}
                                    state={normalizeToolState(part.state)}
                                    title={
                                      summary
                                        ? `${part.toolName} · ${summary}`
                                        : part.toolName
                                    }
                                  />
                                  <ToolContent>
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
                              );
                            })}
                          </div>
                        )}

                        {textContent ? (
                          <MessageResponse isAnimating={isStreamingMsg}>
                            {textContent}
                          </MessageResponse>
                        ) : isStreamingMsg ? (
                          <p className="m-0 text-[13px] text-[#6B7280]">
                            正在检索并综合 OKF 知识库章节...
                          </p>
                        ) : null}

                        {citations.length > 0 && (
                          <Sources defaultOpen>
                            <SourcesTrigger count={citations.length} />
                            <SourcesContent>
                              {citations.map((cit) => (
                                <Source
                                  key={cit.ref}
                                  href={`#${cit.ref}`}
                                  title={cit.title ?? cit.page}
                                  onClick={(event) => {
                                    event.preventDefault();
                                    void openCitationProvenance(cit);
                                  }}
                                >
                                  <span className="truncate font-medium">
                                    {cit.title ?? cit.page}
                                    {cit.section ? ` § ${cit.section}` : ""}
                                  </span>
                                </Source>
                              ))}
                            </SourcesContent>
                          </Sources>
                        )}

                        {!isStreamingMsg && textContent && (
                          <MessageActions>
                            <MessageAction
                              label="复制回答"
                              tooltip="复制 Markdown 内容"
                              onClick={() => void handleCopyMessage(msg)}
                            >
                              {copiedId === msg.id ? (
                                <Check size={12} aria-hidden="true" />
                              ) : (
                                <Copy size={12} aria-hidden="true" />
                              )}
                              <span>
                                {copiedId === msg.id ? "已复制" : "复制"}
                              </span>
                            </MessageAction>
                            {isLast && (
                              <MessageAction
                                label="重新生成回答"
                                tooltip="基于当前上下文重新回答"
                                disabled={isBusy}
                                onClick={() => void regenerate()}
                              >
                                <RotateCcw size={12} aria-hidden="true" />
                                <span>重新生成</span>
                              </MessageAction>
                            )}
                          </MessageActions>
                        )}
                      </MessageContent>
                    </Message>
                  );
                })}

                {error && (
                  <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
                    {error.message || "对话请求失败，请检查服务连接或重试。"}
                  </div>
                )}
              </ConversationContent>
            )}
            <ConversationScrollButton />
          </Conversation>

          <div className="px-6 pt-2 pb-5 max-[860px]:px-4">
            <PromptInput onSubmit={(msg) => handleSubmitText(msg.text)}>
              <PromptInputTextarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                aria-label="向跨库智能问答 Agent 提问"
                disabled={isBusy}
              />
              <PromptInputFooter>
                <PromptInputTools>
                  <Badge variant="secondary" className="font-normal">
                    范围：{scopeSummary}
                  </Badge>
                </PromptInputTools>
                <PromptInputSubmit
                  status={status}
                  disabled={!input.trim()}
                  onStop={() => void stop()}
                />
              </PromptInputFooter>
            </PromptInput>
          </div>
        </section>

        <ProvenanceDrawer
          open={drawerOpen}
          loading={drawerLoading}
          error={drawerError}
          data={drawerData}
          onOpenChange={setDrawerOpen}
          onOpenInWiki={(kbId, page, section) =>
            onJumpToCitation(kbId, page, section)
          }
        />

        <AlertDialog
          open={pendingDeleteSession !== null}
          onOpenChange={(open) => {
            if (!open) setPendingDeleteSession(null);
          }}
        >
          <AlertDialogBackdrop />
          <AlertDialogContent>
            <AlertDialogTitle>
              删除会话「{pendingDeleteSession?.title ?? ""}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              将从当前浏览器本地记录中移除该历史问答会话，无法恢复。
            </AlertDialogDescription>
            <div className="flex justify-end gap-2">
              <AlertDialogClose>取消</AlertDialogClose>
              <AlertDialogClose
                value="confirm"
                destructive
                data-agent-confirm={`删除本地跨库问答会话 ${pendingDeleteSession?.title ?? ""}`}
                onClick={() => {
                  const target = pendingDeleteSession;
                  setPendingDeleteSession(null);
                  if (target) handleDeleteSession(target.id);
                }}
              >
                确认删除
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </PageShell>
  );
}
