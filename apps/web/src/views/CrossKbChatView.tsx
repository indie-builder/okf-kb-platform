import {
  ArrowUpRight,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronRight,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  MoreHorizontal,
  Send,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { readKbSections, streamAsk } from "@/api";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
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
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  KbAskMessage,
  KbAskStreamEvent,
  KbCitation,
  KbReadResponse,
  KnowledgeBase,
  Workspace,
} from "@/types";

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

interface ToolTraceItem {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  summary?: string;
  done: boolean;
}

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolTraces: ToolTraceItem[];
  citations: KbCitation[];
  mode?: "claude-agent-sdk" | "extractive-fallback";
  streaming?: boolean;
  error?: string;
}

interface ChatSession {
  id: string;
  title: string;
  updatedAt: string;
  turns: ChatTurn[];
}

function sessionStorageKey(wsId: string): string {
  return `okf_kb_chat_sessions_v1_${wsId}`;
}

function loadSessions(wsId: string): ChatSession[] {
  try {
    const raw = window.localStorage.getItem(sessionStorageKey(wsId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ChatSession[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [allKbsSelected, setAllKbsSelected] = useState(true);
  const [selectedKbIds, setSelectedKbIds] = useState<string[]>([]);

  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<KbReadResponse | null>(null);
  const [pendingDeleteSession, setPendingDeleteSession] =
    useState<ChatSession | null>(null);

  useEffect(() => {
    const loaded = loadSessions(wsId);
    setSessions(loaded);
    setActiveSessionId(loaded[0]?.id ?? "");
    setAllKbsSelected(true);
    setSelectedKbIds([]);
  }, [wsId]);

  useEffect(() => {
    const storable = sessions.slice(0, 20).map((s) => ({
      ...s,
      turns: s.turns.map((t) => ({ ...t, streaming: false })),
    }));
    try {
      window.localStorage.setItem(
        sessionStorageKey(wsId),
        JSON.stringify(storable),
      );
    } catch {
      return;
    }
  }, [sessions, wsId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const turns = useMemo(() => activeSession?.turns ?? [], [activeSession]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  const toggleKbSelection = (kbId: string, checked: boolean) => {
    setAllKbsSelected(false);
    setSelectedKbIds((prev) => {
      if (checked) return prev.includes(kbId) ? prev : [...prev, kbId];
      return prev.filter((id) => id !== kbId);
    });
  };

  const handleNewSession = () => {
    if (asking) return;
    setActiveSessionId("");
    setQuestion("");
  };

  const handleDeleteSession = (sessionId: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSessionId === sessionId) {
      setActiveSessionId("");
    }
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

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || asking) return;
    if (kbs.length === 0) {
      onNotify("当前项目暂无知识库，请先创建并编译知识库", "error");
      return;
    }

    const effectiveKbIds =
      allKbsSelected || selectedKbIds.length === 0
        ? kbs.map((k) => k.id)
        : selectedKbIds;

    const history: KbAskMessage[] = turns
      .filter((t) => t.content.trim().length > 0 && !t.error)
      .map((t) => ({ role: t.role, content: t.content }));

    const targetSessionId = activeSessionId || `chat-${Date.now()}`;
    const userId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now() + 1}`;
    const nowIso = new Date().toISOString();

    const newTurns: ChatTurn[] = [
      {
        id: userId,
        role: "user",
        content: trimmed,
        toolTraces: [],
        citations: [],
      },
      {
        id: assistantId,
        role: "assistant",
        content: "",
        toolTraces: [],
        citations: [],
        streaming: true,
      },
    ];

    setQuestion("");
    setAsking(true);
    setActiveSessionId(targetSessionId);
    setSessions((prev) => {
      const exists = prev.some((s) => s.id === targetSessionId);
      if (exists) {
        return prev.map((s) =>
          s.id === targetSessionId
            ? { ...s, updatedAt: nowIso, turns: [...s.turns, ...newTurns] }
            : s,
        );
      }
      return [
        {
          id: targetSessionId,
          title: trimmed.slice(0, 32),
          updatedAt: nowIso,
          turns: newTurns,
        },
        ...prev,
      ];
    });

    const controller = new AbortController();
    abortRef.current = controller;

    const updateAssistant = (updater: (turn: ChatTurn) => ChatTurn) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                turns: s.turns.map((turn) =>
                  turn.id === assistantId ? updater(turn) : turn,
                ),
              }
            : s,
        ),
      );
    };

    const handleEvent = (ev: KbAskStreamEvent) => {
      switch (ev.type) {
        case "tool_call":
          updateAssistant((turn) => ({
            ...turn,
            toolTraces: [
              ...turn.toolTraces,
              {
                id: `${assistantId}-tc-${turn.toolTraces.length}`,
                tool: ev.tool,
                input: ev.input,
                done: false,
              },
            ],
          }));
          break;
        case "tool_result":
          updateAssistant((turn) => {
            const idx = [...turn.toolTraces]
              .reverse()
              .findIndex((item) => item.tool === ev.tool && !item.done);
            if (idx === -1) {
              return {
                ...turn,
                toolTraces: [
                  ...turn.toolTraces,
                  {
                    id: `${assistantId}-tr-${turn.toolTraces.length}`,
                    tool: ev.tool,
                    input: {},
                    summary: ev.summary,
                    done: true,
                  },
                ],
              };
            }
            const actualIndex = turn.toolTraces.length - 1 - idx;
            return {
              ...turn,
              toolTraces: turn.toolTraces.map((item, i) =>
                i === actualIndex
                  ? { ...item, summary: ev.summary, done: true }
                  : item,
              ),
            };
          });
          break;
        case "delta":
          updateAssistant((turn) => ({
            ...turn,
            content: turn.content + ev.text,
          }));
          break;
        case "citations":
          updateAssistant((turn) => ({
            ...turn,
            citations: ev.citations,
          }));
          break;
        case "done":
          updateAssistant((turn) => ({
            ...turn,
            content: ev.answer || turn.content,
            citations: ev.citations.length > 0 ? ev.citations : turn.citations,
            mode: ev.mode,
            streaming: false,
            toolTraces: turn.toolTraces.map((t) => ({ ...t, done: true })),
          }));
          break;
        case "error":
          updateAssistant((turn) => ({
            ...turn,
            error: ev.message,
            streaming: false,
          }));
          break;
      }
    };

    try {
      await streamAsk(
        config,
        {
          kbIds: effectiveKbIds,
          workspaceId: workspace?.id,
          question: trimmed,
          conversationHistory: history.length > 0 ? history : undefined,
        },
        handleEvent,
        controller.signal,
      );
      updateAssistant((turn) => ({ ...turn, streaming: false }));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        updateAssistant((turn) => ({ ...turn, streaming: false }));
      } else {
        const message = err instanceof Error ? err.message : "智能问答请求失败";
        updateAssistant((turn) => ({
          ...turn,
          error: message,
          streaming: false,
        }));
        onNotify(message, "error");
      }
    } finally {
      setAsking(false);
      abortRef.current = null;
    }
  };

  const handleAsk = async (event: React.FormEvent) => {
    event.preventDefault();
    await submitQuestion(question);
  };

  const scopeSummary =
    allKbsSelected || selectedKbIds.length === 0
      ? `全部知识库（${kbs.length} 个）`
      : `已选 ${selectedKbIds.length} 个知识库`;

  return (
    <PageShell>
      <PageHeader
        icon={<MessageSquareText size={16} />}
        title="跨库智能问答"
        meta={
          <>
            <Badge variant="accent">{scopeSummary}</Badge>
            <span className="text-[12px] text-[#6B7280]">
              {workspace?.name ?? "默认项目"}
            </span>
          </>
        }
        actions={
          <Button size="sm" disabled={asking} onClick={handleNewSession}>
            <MessageSquarePlus size={14} aria-hidden="true" />
            新建对话
          </Button>
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white max-[860px]:flex-col">
        <aside className="flex w-[252px] shrink-0 flex-col border-r border-[#EAECEF] bg-[#FAFAFB] max-[860px]:h-[220px] max-[860px]:w-full max-[860px]:border-r-0 max-[860px]:border-b">
          <div className="flex flex-col gap-2 border-b border-[#EAECEF] px-4 py-3.5">
            <div className="text-xs font-semibold text-muted-foreground">
              知识库检索范围
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium text-foreground">
              <Checkbox
                aria-label="选择全部知识库"
                checked={allKbsSelected}
                onCheckedChange={(checked) => {
                  setAllKbsSelected(Boolean(checked));
                  if (checked) setSelectedKbIds([]);
                }}
              />
              <span>全部知识库（{kbs.length}）</span>
            </label>
            {kbs.length > 0 && (
              <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto pl-1">
                {kbs.map((kb) => {
                  const isChecked =
                    allKbsSelected || selectedKbIds.includes(kb.id);
                  return (
                    <label
                      key={kb.id}
                      className="flex cursor-pointer items-center gap-2 text-xs text-foreground/80"
                    >
                      <Checkbox
                        aria-label={`纳入知识库 ${kb.name}`}
                        checked={isChecked}
                        onCheckedChange={(checked) =>
                          toggleKbSelection(kb.id, Boolean(checked))
                        }
                      />
                      <span className="min-w-0 flex-1 truncate">{kb.name}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {kb.mode}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <div className="px-4 pt-3 pb-1.5 text-xs font-semibold text-muted-foreground">
              近期会话 ({sessions.length})
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
              {sessions.length === 0 ? (
                <div className="px-2 py-6 text-center text-xs text-muted-foreground">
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
                            ? "border-[#b8d4ff] bg-[#E6F0FF]"
                            : "border-transparent hover:bg-secondary",
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="xs"
                          className="h-auto min-w-0 flex-1 justify-start p-0 text-left font-normal hover:bg-transparent"
                          onClick={() => setActiveSessionId(session.id)}
                        >
                          <span className="truncate text-[13px] font-medium text-foreground">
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
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-6">
            {turns.length === 0 ? (
              <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center gap-5 py-10 text-center">
                <div className="flex flex-col items-center gap-2.5">
                  <div className="flex size-12 items-center justify-center rounded-2xl bg-[#E6F0FF] text-[#256FE8]">
                    <Bot size={24} aria-hidden="true" />
                  </div>
                  <h2 className="m-0 text-lg font-bold tracking-tight text-foreground">
                    基于项目 OKF v0.3 知识体系进行跨库问答
                  </h2>
                  <p className="m-0 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
                    在左侧勾选需要检索的知识库范围，Agent
                    将自动执行章节混合检索与原文精读，流式生成带可溯源引用的回答。
                  </p>
                </div>

                <div className="grid w-full grid-cols-3 gap-3 text-left max-[920px]:grid-cols-1">
                  {STARTER_PROMPTS.map((item) => (
                    <Button
                      key={item.prompt}
                      variant="ghost"
                      className="flex h-auto flex-col items-start justify-between gap-2.5 rounded-2xl border border-border bg-card p-4 text-left whitespace-normal hover:border-[#b8d4ff] hover:bg-card"
                      onClick={() => void submitQuestion(item.prompt)}
                    >
                      <span className="text-[13px] font-semibold text-foreground">
                        {item.title}
                      </span>
                      <span className="inline-flex w-full items-center justify-between gap-2 text-xs font-normal text-muted-foreground">
                        <span className="line-clamp-2">{item.prompt}</span>
                        <ArrowUpRight
                          size={14}
                          className="shrink-0 text-[#3782FF]"
                          aria-hidden="true"
                        />
                      </span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
                {turns.map((turn) => (
                  <div
                    key={turn.id}
                    className={cn(
                      "flex flex-col gap-2.5 rounded-2xl border border-border px-5 py-4",
                      turn.role === "user" ? "ml-10 bg-background" : "bg-card",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-foreground">
                        {turn.role === "user" ? "我" : "OKF Agent"}
                      </span>
                      {turn.mode && (
                        <Badge
                          variant={
                            turn.mode === "claude-agent-sdk"
                              ? "success"
                              : "warning"
                          }
                        >
                          {turn.mode === "claude-agent-sdk"
                            ? "Claude Agent SDK"
                            : "Extractive Fallback"}
                        </Badge>
                      )}
                      {turn.streaming && (
                        <span className="inline-flex items-center gap-1 text-xs text-[#1B5FD6]">
                          <Loader2
                            size={12}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                          流式生成中
                        </span>
                      )}
                    </div>

                    {turn.toolTraces.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        {turn.toolTraces.map((trace) => (
                          <Collapsible key={trace.id}>
                            <CollapsibleTrigger className="group">
                              <ChevronRight
                                size={13}
                                className="shrink-0 transition-transform duration-150 group-data-open:rotate-90"
                                aria-hidden="true"
                              />
                              {trace.done ? (
                                <CheckCircle2
                                  size={13}
                                  className="shrink-0 text-[#00C352]"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Loader2
                                  size={13}
                                  className="shrink-0 animate-spin text-[#3782FF]"
                                  aria-hidden="true"
                                />
                              )}
                              <Wrench
                                size={12}
                                className="shrink-0"
                                aria-hidden="true"
                              />
                              <code className="font-mono font-semibold text-foreground">
                                {trace.tool}
                              </code>
                              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                {trace.summary
                                  ? trace.summary.slice(0, 88)
                                  : Object.keys(trace.input).length > 0
                                    ? JSON.stringify(trace.input).slice(0, 80)
                                    : "执行中..."}
                              </span>
                            </CollapsibleTrigger>
                            <CollapsiblePanel>
                              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                                调用参数
                              </div>
                              <pre className="m-0 mb-2 overflow-x-auto rounded-lg bg-background p-2 font-mono text-xs">
                                {JSON.stringify(trace.input, null, 2)}
                              </pre>
                              {trace.summary && (
                                <>
                                  <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                                    返回摘要
                                  </div>
                                  <p className="m-0 text-xs text-foreground/80">
                                    {trace.summary}
                                  </p>
                                </>
                              )}
                            </CollapsiblePanel>
                          </Collapsible>
                        ))}
                      </div>
                    )}

                    {turn.error && (
                      <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]">
                        {turn.error}
                      </div>
                    )}

                    {turn.role === "user" ? (
                      <p className="m-0 whitespace-pre-wrap text-sm">
                        {turn.content}
                      </p>
                    ) : turn.content ? (
                      <MarkdownView
                        markdown={turn.content}
                        compact
                        onNavigateWiki={(page, section) => {
                          const fallbackKb = selectedKbIds[0] ?? kbs[0]?.id;
                          if (fallbackKb)
                            onJumpToCitation(fallbackKb, page, section);
                        }}
                      />
                    ) : turn.streaming ? (
                      <p className="m-0 text-[13px] text-muted-foreground">
                        正在检索并综合 OKF 知识库章节...
                      </p>
                    ) : null}

                    {turn.citations.length > 0 && (
                      <>
                        <Separator />
                        <div className="flex flex-col gap-1.5">
                          <span className="text-xs font-semibold text-muted-foreground">
                            引用章节（点击查看溯源或跳转页面）
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {turn.citations.map((cit) => (
                              <Button
                                key={cit.ref}
                                variant="outline"
                                size="xs"
                                className="border-[#b8d4ff] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#d6e7ff]"
                                title={cit.excerpt ?? cit.ref}
                                onClick={() => void openCitationProvenance(cit)}
                              >
                                <BookOpen size={12} aria-hidden="true" />
                                <span>{cit.title ?? cit.page}</span>
                                {cit.section && (
                                  <code className="font-mono text-[11px]">
                                    #{cit.section}
                                  </code>
                                )}
                              </Button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                ))}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>

          <form className="px-6 pt-2 pb-5" onSubmit={handleAsk}>
            <div className="mx-auto max-w-3xl rounded-2xl border border-[#D8DCE3] bg-white p-3 shadow-[0_8px_24px_-6px_rgba(15,15,16,0.08)] transition-[border-color,box-shadow] duration-150 focus-within:border-[#3782FF] focus-within:shadow-[inset_0_0_0_1px_#3782FF,0_8px_24px_-6px_rgba(15,15,16,0.08)]">
              <Textarea
                aria-label="向跨库智能问答 Agent 提问"
                rows={2}
                className="min-h-[54px] w-full resize-none rounded-none border-0 bg-transparent px-1.5 py-1 text-sm shadow-none focus:border-0 focus:shadow-none"
                value={question}
                onValueChange={setQuestion}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void submitQuestion(question);
                  }
                }}
                placeholder="输入业务或技术问题（Enter 发送，Shift+Enter 换行）..."
                disabled={asking}
              />
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#F0F1F3] pt-2.5">
                <Badge variant="secondary" className="font-normal">
                  范围：{scopeSummary}
                </Badge>
                {asking ? (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => abortRef.current?.abort()}
                  >
                    <Square size={12} aria-hidden="true" />
                    停止生成
                  </Button>
                ) : (
                  <Button type="submit" size="sm" disabled={!question.trim()}>
                    <Send size={13} aria-hidden="true" />
                    发送提问
                  </Button>
                )}
              </div>
            </div>
          </form>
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
