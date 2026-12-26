import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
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
} from "lucide-react";
import { readKbSections, searchKb, streamAsk } from "../api";
import { MarkdownView } from "../components/MarkdownView";
import { ProvenanceDrawer } from "../components/ProvenanceDrawer";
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
} from "../types";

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
  const [expandedTraces, setExpandedTraces] = useState<Set<string>>(
    () => new Set(),
  );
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

  const toggleTrace = (id: string) => {
    setExpandedTraces((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="search-ask-layout">
      <section className="search-column">
        <div className="column-head">
          <div className="column-title-row">
            <FileSearch size={16} />
            <h2>Hybrid Section Search</h2>
          </div>
          <div
            className="segmented-control"
            role="radiogroup"
            aria-label="Search mode"
          >
            {SEARCH_MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                className={
                  searchMode === m.value ? "seg-item active" : "seg-item"
                }
                onClick={() => setSearchMode(m.value)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <form className="search-bar-form" onSubmit={handleSearch}>
          <div className="search-input-wrap flex-1">
            <Search size={14} className="input-icon" />
            <input
              type="text"
              className="input input-with-icon"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search H2 sections in ${searchScope === "kb" ? kb.name : (workspace?.name ?? "workspace")}...`}
            />
          </div>
          <select
            className="select select-sm"
            value={searchScope}
            onChange={(e) =>
              setSearchScope(
                e.target.value === "workspace" ? "workspace" : "kb",
              )
            }
          >
            <option value="kb">Current KB</option>
            <option value="workspace">All KBs</option>
          </select>
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={searching}
          >
            {searching ? "Searching..." : "Search"}
          </button>
        </form>

        <div className="search-results-scroll">
          {searchError && (
            <div className="alert alert-error">{searchError}</div>
          )}

          {totalHits !== null && !searching && (
            <div className="results-summary-bar">
              <span>
                {totalHits} {totalHits === 1 ? "section hit" : "section hits"} (
                {searchMode})
              </span>
            </div>
          )}

          {results.length === 0 && !searching ? (
            <div className="empty-state compact">
              <Search size={22} />
              <p>
                Search ranked OKF H2 sections with BM25, Vector, or Hybrid RRF.
              </p>
              <p className="muted-copy">
                Inspect exact section provenance and linked grounded claims in
                one click.
              </p>
            </div>
          ) : (
            <div className="hit-list">
              {results.map((hit, idx) => (
                <article
                  key={`${hit.kbId}-${hit.page}-${hit.section}-${idx}`}
                  className="hit-card"
                >
                  <div className="hit-card-top">
                    <div className="hit-title-stack">
                      <h3 className="hit-title">
                        {hit.title}
                        {hit.heading ? ` / ${hit.heading}` : ""}
                      </h3>
                      <div className="hit-meta-line">
                        <code className="mono-subtext">
                          {hit.page}#{hit.section}
                        </code>
                        {hit.kbName && (
                          <span className="muted-copy">in {hit.kbName}</span>
                        )}
                      </div>
                    </div>
                    <span className="score-cell tabular-mono">
                      {hit.score.toFixed(3)}
                    </span>
                  </div>

                  {hit.description && (
                    <p className="hit-description">{hit.description}</p>
                  )}

                  <p className="hit-excerpt">{hit.content}</p>

                  {hit.sources && hit.sources.length > 0 && (
                    <div className="hit-sources">
                      {hit.sources.slice(0, 3).map((src, sIdx) => (
                        <code key={`${src}-${sIdx}`} className="inline-code">
                          {src}
                        </code>
                      ))}
                    </div>
                  )}

                  <div className="hit-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() =>
                        openProvenance(hit.kbId, hit.page, hit.section)
                      }
                    >
                      <BookOpen size={13} />
                      Read Full Section + Provenance
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() =>
                        onOpenInWiki(hit.kbId, hit.page, hit.section)
                      }
                    >
                      <ExternalLink size={13} />
                      Open in Wiki
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="ask-column">
        <div className="column-head">
          <div className="column-title-row">
            <Sparkles size={16} />
            <h2>Claude Agent Q&A</h2>
          </div>
          {turns.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              disabled={asking}
              onClick={() => setTurns([])}
            >
              <Trash2 size={13} />
              Clear chat
            </button>
          )}
        </div>

        <div className="chat-transcript">
          {turns.length === 0 ? (
            <div className="empty-state compact">
              <Bot size={26} />
              <h3>Ask grounded questions across {kb.name}</h3>
              <p className="muted-copy">
                Streams live agent tool calls (kb_search, kb_read), synthesized
                Markdown answers, and clickable OKF section citations.
              </p>
            </div>
          ) : (
            turns.map((turn) => (
              <div
                key={turn.id}
                className={
                  turn.role === "user"
                    ? "chat-turn chat-turn-user"
                    : "chat-turn chat-turn-assistant"
                }
              >
                <div className="chat-turn-head">
                  <span className="chat-role">
                    {turn.role === "user" ? "You" : "OKF Agent"}
                  </span>
                  {turn.mode && (
                    <span
                      className={
                        turn.mode === "claude-agent-sdk"
                          ? "status-pill status-ok"
                          : "status-pill status-warn"
                      }
                    >
                      {turn.mode === "claude-agent-sdk"
                        ? "Claude Agent SDK"
                        : "Extractive Fallback"}
                    </span>
                  )}
                  {turn.streaming && (
                    <span className="streaming-indicator">
                      <Loader2 size={12} className="spin" />
                      Streaming
                    </span>
                  )}
                </div>

                {turn.toolTraces.length > 0 && (
                  <div className="tool-trace-list">
                    {turn.toolTraces.map((trace) => {
                      const isOpen = expandedTraces.has(trace.id);
                      return (
                        <div key={trace.id} className="tool-trace-item">
                          <button
                            type="button"
                            className="tool-trace-head"
                            onClick={() => toggleTrace(trace.id)}
                          >
                            {isOpen ? (
                              <ChevronDown size={13} />
                            ) : (
                              <ChevronRight size={13} />
                            )}
                            {trace.done ? (
                              <CheckCircle2 size={13} className="trace-ok" />
                            ) : (
                              <Loader2
                                size={13}
                                className="spin trace-running"
                              />
                            )}
                            <Wrench size={12} />
                            <code className="trace-tool-name">
                              {trace.tool}
                            </code>
                            <span className="trace-summary-preview">
                              {trace.summary
                                ? trace.summary.slice(0, 80)
                                : Object.keys(trace.input).length > 0
                                  ? JSON.stringify(trace.input).slice(0, 72)
                                  : "Running..."}
                            </span>
                          </button>
                          {isOpen && (
                            <div className="tool-trace-detail">
                              <div className="trace-detail-label">Input</div>
                              <pre className="trace-pre">
                                {JSON.stringify(trace.input, null, 2)}
                              </pre>
                              {trace.summary && (
                                <>
                                  <div className="trace-detail-label">
                                    Result
                                  </div>
                                  <p className="trace-result-text">
                                    {trace.summary}
                                  </p>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {turn.error && (
                  <div className="alert alert-error">{turn.error}</div>
                )}

                {turn.role === "user" ? (
                  <p className="user-message-text">{turn.content}</p>
                ) : turn.content ? (
                  <MarkdownView
                    markdown={turn.content}
                    compact
                    onNavigateWiki={(page, section) =>
                      onOpenInWiki(kb.id, page, section)
                    }
                  />
                ) : turn.streaming ? (
                  <p className="muted-copy">Searching OKF knowledge base...</p>
                ) : null}

                {turn.citations.length > 0 && (
                  <div className="citations-bar">
                    <span className="citations-label">Citations</span>
                    <div className="citations-list">
                      {turn.citations.map((cit, cIdx) => (
                        <button
                          key={`${cit.ref}-${cIdx}`}
                          type="button"
                          className="citation-btn"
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
                          <BookOpen size={12} />
                          <span>{cit.title ?? cit.page}</span>
                          {cit.section && (
                            <code className="citation-sec">#{cit.section}</code>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
          <div ref={chatEndRef} />
        </div>

        <form className="chat-composer" onSubmit={handleAsk}>
          <textarea
            className="chat-input"
            rows={2}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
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
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => abortRef.current?.abort()}
            >
              <Square size={13} />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={!question.trim()}
            >
              <Send size={13} />
              Ask
            </button>
          )}
        </form>
      </section>

      {drawerOpen && (
        <ProvenanceDrawer
          loading={drawerLoading}
          error={drawerError}
          data={drawerData}
          onClose={() => setDrawerOpen(false)}
          onOpenInWiki={onOpenInWiki}
        />
      )}
    </div>
  );
}
