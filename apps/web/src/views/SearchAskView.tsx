import {
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FileSearch,
  Loader2,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { readKbSections, searchKb, streamAsk } from "@/api";
import { MarkdownView } from "@/components/MarkdownView";
import { ProvenanceDrawer } from "@/components/ProvenanceDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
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
  KbAskMessage,
  KbAskStreamEvent,
  KbCitation,
  KbReadResponse,
  KbSearchMode,
  KbSearchResult,
  KnowledgeBase,
  Workspace,
} from "@/types";

interface SearchAskViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  onOpenInWiki: (kbId: string, pagePath: string, section?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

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

const SEARCH_MODES: Array<{ value: KbSearchMode; label: string }> = [
  { value: "hybrid", label: "Hybrid" },
  { value: "lexical", label: "BM25" },
  { value: "semantic", label: "Vector" },
];

const SCOPE_ITEMS = [
  { value: "kb", label: "Current KB" },
  { value: "workspace", label: "All KBs" },
];

export function SearchAskView({
  config,
  workspace,
  kb,
  onOpenInWiki,
  onNotify,
}: SearchAskViewProps) {
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<KbSearchMode>("hybrid");
  const [searchScope, setSearchScope] = useState<"kb" | "workspace">("kb");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<KbSearchResult[]>([]);
  const [totalHits, setTotalHits] = useState<number | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerData, setDrawerData] = useState<KbReadResponse | null>(null);

  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [asking, setAsking] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setSearchError(null);
    try {
      const response = await searchKb(config, {
        query: trimmed,
        mode: searchMode,
        workspaceId: workspace?.id,
        kbId: searchScope === "kb" ? kb.id : undefined,
        limit: 12,
      });
      setResults(response.results);
      setTotalHits(response.total);
    } catch (err) {
      setSearchError(
        err instanceof Error ? err.message : "Search request failed",
      );
      setResults([]);
      setTotalHits(null);
    } finally {
      setSearching(false);
    }
  };

  const openProvenance = async (
    targetKbId: string,
    page: string,
    section: string,
  ) => {
    setDrawerOpen(true);
    setDrawerLoading(true);
    setDrawerError(null);
    setDrawerData(null);
    try {
      const data = await readKbSections(config, {
        kbId: targetKbId,
        page,
        sections: [section],
        includeProvenance: true,
      });
      setDrawerData(data);
    } catch (err) {
      setDrawerError(
        err instanceof Error
          ? err.message
          : "Failed to load section provenance",
      );
    } finally {
      setDrawerLoading(false);
    }
  };

  const handleAsk = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || asking) return;

    const history: KbAskMessage[] = turns
      .filter((t) => t.content.trim().length > 0 && !t.error)
      .map((t) => ({ role: t.role, content: t.content }));

    const userId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now() + 1}`;

    setQuestion("");
    setAsking(true);
    setTurns((prev) => [
      ...prev,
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
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    const updateAssistant = (updater: (turn: ChatTurn) => ChatTurn) => {
      setTurns((prev) =>
        prev.map((turn) => (turn.id === assistantId ? updater(turn) : turn)),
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
          kbId: kb.id,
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
        const message = err instanceof Error ? err.message : "Agent Q&A failed";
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

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.15fr] bg-card max-[1120px]:grid-cols-1">
      <section className="flex min-h-0 flex-col border-r border-border bg-background max-[1120px]:border-r-0 max-[1120px]:border-b">
        <div className="flex items-center justify-between gap-2.5 border-b border-border bg-card px-4 py-3">
          <div className="inline-flex items-center gap-2">
            <FileSearch size={16} aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-foreground">
              Hybrid Section Search
            </h2>
          </div>

          <SegmentedControl
            aria-label="Search retrieval mode"
            value={searchMode}
            onValueChange={(val) => {
              if (val === "hybrid" || val === "lexical" || val === "semantic") {
                setSearchMode(val);
              }
            }}
          >
            {SEARCH_MODES.map((m) => (
              <SegmentedControlItem key={m.value} value={m.value}>
                {m.label}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>

        <form
          className="flex items-center gap-2 border-b border-border bg-card px-4 py-3"
          onSubmit={handleSearch}
        >
          <InputGroup className="min-w-0 flex-1">
            <Search
              size={14}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Search H2 sections"
              value={query}
              onValueChange={setQuery}
              placeholder={`Search H2 sections in ${searchScope === "kb" ? kb.name : (workspace?.name ?? "workspace")}...`}
            />
            <InputClear aria-label="Clear search query">
              <X size={12} aria-hidden="true" />
            </InputClear>
          </InputGroup>

          <Select
            items={SCOPE_ITEMS}
            value={searchScope}
            onValueChange={(val) => {
              if (val === "kb" || val === "workspace") setSearchScope(val);
            }}
          >
            <SelectTrigger aria-label="Search scope" className="w-[116px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SCOPE_ITEMS.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button type="submit" size="sm" disabled={searching}>
            {searching ? "Searching..." : "Search"}
          </Button>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-6">
          {searchError && (
            <div className="mb-3 rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[13px] text-[#b91c1c]">
              {searchError}
            </div>
          )}

          {totalHits !== null && !searching && (
            <div className="mb-2.5 text-xs font-medium tabular-nums text-muted-foreground">
              {totalHits} {totalHits === 1 ? "section hit" : "section hits"} (
              {searchMode})
            </div>
          )}

          {results.length === 0 && !searching ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-muted-foreground">
              <Search size={22} aria-hidden="true" />
              <p className="m-0 text-[13px] text-slate-700">
                Search ranked OKF H2 sections with BM25, Vector, or Hybrid RRF.
              </p>
              <p className="m-0 text-xs">
                Inspect exact section provenance and linked grounded claims in
                one click.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {results.map((hit) => (
                <article
                  key={`${hit.kbId}:${hit.page}#${hit.section}`}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="m-0 mb-0.5 text-sm font-semibold text-foreground">
                        {hit.title}
                        {hit.heading ? ` / ${hit.heading}` : ""}
                      </h3>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-xs text-muted-foreground">
                          {hit.page}#{hit.section}
                        </code>
                        {hit.kbName && (
                          <span className="text-xs text-muted-foreground">
                            in {hit.kbName}
                          </span>
                        )}
                      </div>
                    </div>
                    <Badge variant="accent" className="font-mono tabular-nums">
                      {hit.score.toFixed(3)}
                    </Badge>
                  </div>

                  {hit.description && (
                    <p className="m-0 text-[13px] text-muted-foreground">
                      {hit.description}
                    </p>
                  )}

                  <p className="m-0 line-clamp-4 text-[13px] leading-relaxed text-slate-700">
                    {hit.content}
                  </p>

                  {hit.sources && hit.sources.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {hit.sources.slice(0, 3).map((src) => (
                        <code
                          key={src}
                          className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700"
                        >
                          {src}
                        </code>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        void openProvenance(hit.kbId, hit.page, hit.section)
                      }
                    >
                      <BookOpen size={13} aria-hidden="true" />
                      Read Full Section + Provenance
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        onOpenInWiki(hit.kbId, hit.page, hit.section)
                      }
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                      Open in Wiki
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="flex min-h-0 flex-col bg-card">
        <div className="flex items-center justify-between gap-2.5 border-b border-border bg-card px-4 py-3">
          <div className="inline-flex items-center gap-2">
            <Sparkles size={16} aria-hidden="true" />
            <h2 className="m-0 text-sm font-bold text-foreground">
              Claude Agent Q&A
            </h2>
          </div>
          {turns.length > 0 && (
            <Button
              variant="ghost"
              size="xs"
              disabled={asking}
              onClick={() => setTurns([])}
            >
              <Trash2 size={13} aria-hidden="true" />
              Clear chat
            </Button>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {turns.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-12 text-center text-muted-foreground">
              <Bot size={26} aria-hidden="true" />
              <h3 className="m-0 text-[15px] font-semibold text-foreground">
                Ask grounded questions across {kb.name}
              </h3>
              <p className="m-0 max-w-md text-[13px]">
                Streams live agent tool calls (kb_search, kb_read), synthesized
                Markdown answers, and clickable OKF section citations.
              </p>
            </div>
          ) : (
            turns.map((turn) => (
              <div
                key={turn.id}
                className={cn(
                  "flex flex-col gap-2 rounded-lg border border-border px-4 py-3.5",
                  turn.role === "user" ? "ml-8 bg-background" : "bg-card",
                )}
              >
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-foreground">
                    {turn.role === "user" ? "You" : "OKF Agent"}
                  </span>
                  {turn.mode && (
                    <Badge
                      variant={
                        turn.mode === "claude-agent-sdk" ? "success" : "warning"
                      }
                    >
                      {turn.mode === "claude-agent-sdk"
                        ? "Claude Agent SDK"
                        : "Extractive Fallback"}
                    </Badge>
                  )}
                  {turn.streaming && (
                    <span className="inline-flex items-center gap-1 text-xs text-primary">
                      <Loader2
                        size={12}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                      Streaming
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
                              className="shrink-0 animate-spin text-primary"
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
                              ? trace.summary.slice(0, 80)
                              : Object.keys(trace.input).length > 0
                                ? JSON.stringify(trace.input).slice(0, 72)
                                : "Running..."}
                          </span>
                        </CollapsibleTrigger>
                        <CollapsiblePanel>
                          <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                            Input
                          </div>
                          <pre className="m-0 mb-2 overflow-x-auto rounded bg-background p-2 font-mono text-xs">
                            {JSON.stringify(trace.input, null, 2)}
                          </pre>
                          {trace.summary && (
                            <>
                              <div className="mb-1 text-[11px] font-semibold text-muted-foreground">
                                Result
                              </div>
                              <p className="m-0 text-xs text-slate-700">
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
                  <div className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-[13px] text-[#b91c1c]">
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
                    onNavigateWiki={(page, section) =>
                      onOpenInWiki(kb.id, page, section)
                    }
                  />
                ) : turn.streaming ? (
                  <p className="m-0 text-[13px] text-muted-foreground">
                    Searching OKF knowledge base...
                  </p>
                ) : null}

                {turn.citations.length > 0 && (
                  <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                    <span className="text-xs font-semibold text-muted-foreground">
                      Citations
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {turn.citations.map((cit) => (
                        <Button
                          key={cit.ref}
                          variant="outline"
                          size="xs"
                          className="border-[#b8d4ff] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#d6e7ff]"
                          title={cit.excerpt ?? cit.ref}
                          onClick={() => {
                            const targetKbId = cit.kbId ?? kb.id;
                            if (cit.section) {
                              void openProvenance(
                                targetKbId,
                                cit.page,
                                cit.section,
                              );
                            } else {
                              onOpenInWiki(targetKbId, cit.page, cit.section);
                            }
                          }}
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
                )}
              </div>
            ))
          )}
          <div ref={chatEndRef} />
        </div>

        <form
          className="flex items-end gap-2 border-t border-border bg-background px-4 py-3"
          onSubmit={handleAsk}
        >
          <Textarea
            aria-label="Ask Claude Agent a question"
            rows={2}
            className="min-h-[56px] flex-1 resize-none"
            value={question}
            onValueChange={setQuestion}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleAsk(e);
              }
            }}
            placeholder={`Ask Claude Agent about ${kb.name}... (Enter to send, Shift+Enter for newline)`}
            disabled={asking}
          />
          {asking ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => abortRef.current?.abort()}
            >
              <Square size={13} aria-hidden="true" />
              Stop
            </Button>
          ) : (
            <Button type="submit" size="sm" disabled={!question.trim()}>
              <Send size={13} aria-hidden="true" />
              Ask
            </Button>
          )}
        </form>
      </section>

      <ProvenanceDrawer
        open={drawerOpen}
        loading={drawerLoading}
        error={drawerError}
        data={drawerData}
        onOpenChange={setDrawerOpen}
        onOpenInWiki={onOpenInWiki}
      />
    </div>
  );
}
