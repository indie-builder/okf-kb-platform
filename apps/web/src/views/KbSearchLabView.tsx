import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Layers,
  Link2,
  Loader2,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { listPages, listSources, readKbSections, searchKb } from "@/api";
import {
  PageHeader,
  PageShell,
  PageToolbar,
} from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  DataSource,
  KbReadResponse,
  KbSearchMode,
  KbSearchResult,
  KnowledgeBase,
  KnowledgeBaseMode,
  OkfPageSummary,
  Workspace,
} from "@/types";
import {
  buildSourceDisplayMap,
  localizeOkfType,
  resolveSourceReference,
} from "@/utils/markdown";

interface KbSearchLabViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string, section?: string) => void;
}

const SEARCH_MODES: Array<{ value: KbSearchMode; label: string }> = [
  { value: "bm25", label: "智能检索" },
  { value: "exact", label: "精确匹配" },
];

const SEARCH_MODE_LABELS: Record<KbSearchMode, string> = {
  bm25: "智能检索",
  exact: "精确匹配",
};

const RESULT_LIMITS = [
  { value: "5", label: "Top 5" },
  { value: "10", label: "Top 10" },
  { value: "20", label: "Top 20" },
];

const KB_MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};

function recentStorageKey(kbId: string): string {
  return `okf_kb_recent_queries_${kbId}`;
}

function loadRecentQueries(kbId: string): string[] {
  try {
    const raw = window.localStorage.getItem(recentStorageKey(kbId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
      .slice(0, 6);
  } catch {
    return [];
  }
}

function saveRecentQueries(kbId: string, queries: string[]): void {
  try {
    window.localStorage.setItem(
      recentStorageKey(kbId),
      JSON.stringify(queries.slice(0, 6)),
    );
  } catch {
    return;
  }
}

function deriveStarterQueries(pages: OkfPageSummary[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (raw: string) => {
    const clean = raw.trim();
    if (!clean || clean.length < 2 || clean.length > 36) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const page of pages) {
    if (page.path !== "quickstart.md" && page.path !== "index.md") {
      addCandidate(page.title);
    }
    if (out.length >= 4) break;
  }

  const skipTags = new Set([
    "overview",
    "quickstart",
    "orientation",
    "hybrid",
    "docs",
    "code",
  ]);
  for (const page of pages) {
    for (const tag of page.tags) {
      if (skipTags.has(tag.toLowerCase())) {
        continue;
      }
      addCandidate(tag);
      if (out.length >= 6) break;
    }
    if (out.length >= 6) break;
  }

  if (out.length === 0) {
    for (const page of pages.slice(0, 4)) {
      addCandidate(page.title);
    }
  }

  return out.slice(0, 6);
}

function extractHighlightTerms(query: string): string[] {
  const cleaned = query.trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const terms = new Set<string>();
  for (const token of rawTokens) {
    if (token.length >= 1) terms.add(token);
  }
  return Array.from(terms).sort((a, b) => b.length - a.length);
}

function renderHighlightedSnippet(text: string, query: string): ReactNode {
  const terms = extractHighlightTerms(query);
  if (terms.length === 0) return text;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={`${idx}-${part}`}
        className="rounded bg-[#FEF08A] px-0.5 font-medium text-[#0F0F10]"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export function KbSearchLabView({
  config,
  workspace,
  kb,
  onOpenInWiki,
}: KbSearchLabViewProps) {
  const [query, setQuery] = useState("");
  const [executedQuery, setExecutedQuery] = useState("");
  const [searchMode, setSearchMode] = useState<KbSearchMode>("bm25");
  const [resultLimit, setResultLimit] = useState<number>(10);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<KbSearchResult[]>([]);
  const [totalHits, setTotalHits] = useState<number | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [recentQueries, setRecentQueries] = useState<string[]>(() =>
    loadRecentQueries(kb.id),
  );

  const [selectedHitKey, setSelectedHitKey] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<KbReadResponse | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const resultsListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    searchAbortRef.current?.abort();
    previewAbortRef.current?.abort();
    setResults([]);
    setTotalHits(null);
    setLatencyMs(null);
    setExecutedQuery("");
    setSelectedHitKey(null);
    setPreviewData(null);
    setSearchError(null);
    setRecentQueries(loadRecentQueries(kb.id));
    Promise.all([
      listPages(config, kb.id).catch((): OkfPageSummary[] => []),
      listSources(config, kb.id).catch((): DataSource[] => []),
    ])
      .then(([pageList, sourceList]) => {
        if (!active) return;
        setPages(pageList);
        setSources(sourceList);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      searchAbortRef.current?.abort();
      previewAbortRef.current?.abort();
    };
  }, [config, kb.id]);

  const sourceMap = useMemo(() => buildSourceDisplayMap(sources), [sources]);
  const starterQueries = useMemo(() => deriveStarterQueries(pages), [pages]);

  const maxResultScore = useMemo(() => {
    if (results.length === 0) return 1;
    const top = Math.max(...results.map((r) => r.score));
    return top > 0 ? top : 1;
  }, [results]);

  const loadSectionPreview = useCallback(
    async (hit: KbSearchResult) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = ++previewSeqRef.current;

      setSelectedHitKey(`${hit.page}#${hit.section}`);
      setPreviewLoading(true);
      setPreviewError(null);
      try {
        const data = await readKbSections(config, {
          kbId: kb.id,
          page: hit.page,
          sections: [hit.section],
          includeProvenance: true,
          signal: controller.signal,
        });
        if (seq !== previewSeqRef.current) return;
        setPreviewData(data);
      } catch (err) {
        if (isAbortError(err) || seq !== previewSeqRef.current) return;
        setPreviewError(
          err instanceof Error ? err.message : "加载章节原文与溯源失败",
        );
        setPreviewData(null);
      } finally {
        if (seq === previewSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [config, kb.id],
  );

  const executeSearch = useCallback(
    async (
      rawQuery: string,
      options?: { mode?: KbSearchMode; limit?: number },
    ) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      const modeToUse = options?.mode ?? searchMode;
      const limitToUse = options?.limit ?? resultLimit;

      searchAbortRef.current?.abort();
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      const seq = ++searchSeqRef.current;

      setRecentQueries((prev) => {
        const next = [
          trimmed,
          ...prev.filter(
            (item) => item.toLowerCase() !== trimmed.toLowerCase(),
          ),
        ].slice(0, 6);
        saveRecentQueries(kb.id, next);
        return next;
      });

      setSearching(true);
      setSearchError(null);
      setExecutedQuery(trimmed);
      const startedAt = performance.now();
      try {
        const response = await searchKb(config, {
          query: trimmed,
          mode: modeToUse,
          workspaceId: workspace?.id,
          kbId: kb.id,
          limit: limitToUse,
          signal: controller.signal,
        });
        if (seq !== searchSeqRef.current) return;
        setLatencyMs(Math.max(1, Math.round(performance.now() - startedAt)));
        setResults(response.results);
        setTotalHits(response.total);
        if (response.results.length > 0) {
          void loadSectionPreview(response.results[0]);
        } else {
          setSelectedHitKey(null);
          setPreviewData(null);
        }
      } catch (err) {
        if (isAbortError(err) || seq !== searchSeqRef.current) return;
        setSearchError(err instanceof Error ? err.message : "检索请求失败");
        setResults([]);
        setTotalHits(null);
        setLatencyMs(null);
        setSelectedHitKey(null);
        setPreviewData(null);
      } finally {
        if (seq === searchSeqRef.current) {
          setSearching(false);
        }
      }
    },
    [config, kb.id, workspace?.id, searchMode, resultLimit, loadSectionPreview],
  );

  const handleSearch = (event: React.FormEvent) => {
    event.preventDefault();
    void executeSearch(query);
  };

  const selectedIndex = useMemo(
    () => results.findIndex((r) => `${r.page}#${r.section}` === selectedHitKey),
    [results, selectedHitKey],
  );

  const selectedHit = selectedIndex >= 0 ? results[selectedIndex] : null;

  useEffect(() => {
    if (results.length === 0) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (target?.tagName === "SELECT" || target?.tagName === "TEXTAREA") {
          return;
        }
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          selectedIndex < 0
            ? 0
            : (selectedIndex + delta + results.length) % results.length;
        const nextHit = results[nextIdx];
        if (nextHit) {
          void loadSectionPreview(nextHit);
          const el = resultsListRef.current?.querySelector<HTMLElement>(
            `[data-search-hit-index="${nextIdx}"]`,
          );
          el?.scrollIntoView({ block: "nearest" });
        }
        return;
      }

      if (event.key === "Enter" && selectedHit) {
        if (!inInput || event.metaKey || event.ctrlKey) {
          event.preventDefault();
          onOpenInWiki(selectedHit.page, selectedHit.section);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [results, selectedIndex, selectedHit, loadSectionPreview, onOpenInWiki]);

  const activePipelineSteps =
    searchMode === "bm25"
      ? ["BM25 倒排权重", "中文三元组切词", "路径加权与 H2 章节定位"]
      : ["精确短语匹配", "标题与锚点加权", "H2 章节级精准定位"];

  return (
    <PageShell>
      <PageHeader
        icon={<Search size={16} />}
        title="知识检索"
        count={totalHits !== null ? `${totalHits} 命中` : undefined}
        meta={
          <span className="text-[12px] text-[#6B7280]">
            测试本库 OKF 章节检索排序、匹配相关度与原文溯源
          </span>
        }
      />

      <PageToolbar
        left={
          <form
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={handleSearch}
          >
            <InputGroup className="h-7 min-w-0 max-w-lg flex-1 bg-white">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="在当前知识库中检索"
                className="h-7 text-[12.5px]"
                value={query}
                onValueChange={setQuery}
                placeholder={`在「${kb.name}」中输入关键词或业务问题...`}
              />
              <InputClear aria-label="清空知识检索输入">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Button
              type="submit"
              size="xs"
              className="h-7 px-3"
              disabled={searching || !query.trim()}
            >
              {searching ? (
                <Loader2
                  size={12}
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              {searching ? "检索中..." : "运行检索"}
            </Button>
          </form>
        }
        right={
          <div className="flex items-center gap-2">
            <Select
              items={SEARCH_MODES}
              value={searchMode}
              onValueChange={(val) => {
                if (val === "bm25" || val === "exact") {
                  setSearchMode(val);
                  if (query.trim()) {
                    void executeSearch(query, { mode: val });
                  }
                }
              }}
            >
              <SelectTrigger
                aria-label="检索模式"
                className="h-7 w-[118px] bg-white text-[12.5px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SEARCH_MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              items={RESULT_LIMITS}
              value={String(resultLimit)}
              onValueChange={(val) => {
                const parsed = Number(val);
                if (parsed === 5 || parsed === 10 || parsed === 20) {
                  setResultLimit(parsed);
                  if (query.trim()) {
                    void executeSearch(query, { limit: parsed });
                  }
                }
              }}
            >
              <SelectTrigger
                aria-label="召回条数"
                className="h-7 w-[92px] bg-white text-[12.5px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RESULT_LIMITS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      />

      {searchError && (
        <div className="shrink-0 border-b border-[#FECDCA] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]">
          {searchError}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white max-[960px]:flex-col">
        <aside className="flex w-[42%] min-w-[320px] shrink-0 flex-col border-r border-[#EAECEF] bg-white max-[960px]:h-[45%] max-[960px]:w-full max-[960px]:border-r-0 max-[960px]:border-b">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11.5px] font-medium text-[#6B7280]">
            <span>排序召回结果</span>
            <span className="font-mono tabular-nums">
              {totalHits !== null
                ? `${results.length} / ${totalHits} 章节 · ${SEARCH_MODE_LABELS[searchMode]}${latencyMs !== null ? ` · ${latencyMs} ms` : ""}`
                : `${SEARCH_MODE_LABELS[searchMode]} · Top ${resultLimit}`}
            </span>
          </div>

          <div ref={resultsListRef} className="min-h-0 flex-1 overflow-y-auto">
            {searching ? (
              <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-[#6B7280]">
                <Loader2
                  size={15}
                  className="animate-spin text-[#3782FF]"
                  aria-hidden="true"
                />
                正在计算章节相关度排序...
              </div>
            ) : results.length === 0 ? (
              <div className="flex flex-col gap-6 px-6 py-8">
                <div className="flex flex-col gap-1.5">
                  <div className="text-[14px] font-semibold text-[#0F0F10]">
                    {totalHits === 0
                      ? "未命中相关知识章节"
                      : "输入关键词验证本库召回效果"}
                  </div>
                  <p className="m-0 text-[12.5px] leading-relaxed text-[#6B7280]">
                    {totalHits === 0
                      ? "建议尝试更简洁的关键词，或在右上角切换为「智能检索」以提升召回覆盖率。"
                      : "检索结果按相关度得分降序展示，点击任意命中项即可在右侧查看完整原文与可信溯源。"}
                  </p>
                </div>

                {starterQueries.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#4B5563]">
                      <Sparkles
                        size={12}
                        className="text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span>推荐测试检索词（来自本库文档）</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {starterQueries.map((sample) => (
                        <Button
                          key={sample}
                          variant="outline"
                          size="xs"
                          className="h-7 rounded-lg bg-[#FAFAFB] px-2.5 text-[12px] font-normal text-[#0F0F10] hover:border-[#3782FF]/60 hover:bg-[#E6F0FF]/50 hover:text-[#1B5FD6]"
                          onClick={() => {
                            setQuery(sample);
                            void executeSearch(sample);
                          }}
                        >
                          {sample}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {recentQueries.length > 0 && (
                  <div className="flex flex-col gap-2 border-t border-[#F1F2F4] pt-5">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#4B5563]">
                        <Clock size={12} aria-hidden="true" />
                        最近检索历史
                      </span>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-5 px-1.5 text-[11px] text-[#6B7280]"
                        onClick={() => {
                          setRecentQueries([]);
                          saveRecentQueries(kb.id, []);
                        }}
                      >
                        清空
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {recentQueries.map((item) => (
                        <Button
                          key={item}
                          variant="ghost"
                          size="xs"
                          className="h-6 rounded-md bg-[#F3F4F6] px-2 text-[11.5px] font-normal text-[#4B5563] hover:bg-[#E6F0FF] hover:text-[#1B5FD6]"
                          onClick={() => {
                            setQuery(item);
                            void executeSearch(item);
                          }}
                        >
                          {item}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2]">
                {results.map((hit, idx) => {
                  const key = `${hit.page}#${hit.section}`;
                  const active = key === selectedHitKey;
                  const relPct = Math.max(
                    12,
                    Math.min(
                      100,
                      Math.round((hit.score / maxResultScore) * 100),
                    ),
                  );
                  return (
                    <Button
                      key={key}
                      data-search-hit-index={idx}
                      variant="ghost"
                      className={cn(
                        "flex h-auto w-full flex-col items-stretch gap-2 rounded-none px-5 py-3.5 text-left whitespace-normal transition-colors duration-100 hover:bg-[#F8FAFC]",
                        active && "bg-[#E6F0FF]/50 hover:bg-[#E6F0FF]/65",
                      )}
                      onClick={() => void loadSectionPreview(hit)}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-baseline gap-2">
                          <span
                            className={cn(
                              "shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums",
                              active
                                ? "bg-[#256FE8] text-white"
                                : "bg-[#F3F4F6] text-[#4B5563]",
                            )}
                          >
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div
                              className={cn(
                                "truncate text-[13.5px] font-semibold",
                                active ? "text-[#1B5FD6]" : "text-[#0F0F10]",
                              )}
                            >
                              {hit.title}
                            </div>
                            {hit.heading && (
                              <div className="truncate text-[12px] font-normal text-[#6B7280]">
                                {hit.heading}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <span className="font-mono text-[11.5px] font-semibold tabular-nums text-[#1B5FD6]">
                            {hit.score.toFixed(3)}
                          </span>
                          <div className="h-1 w-14 overflow-hidden rounded-full bg-[#EAECEF]">
                            <div
                              className="h-full rounded-full bg-[#3782FF]"
                              style={{ width: `${relPct}%` }}
                            />
                          </div>
                        </div>
                      </div>

                      <p className="m-0 line-clamp-2 text-[12.5px] font-normal leading-relaxed text-[#4B5563]">
                        {renderHighlightedSnippet(hit.content, executedQuery)}
                      </p>
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#FAFAFB]/40">
          {!selectedHit ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-8 py-8 max-[860px]:px-4">
              <div className="mx-auto flex max-w-[640px] flex-col gap-6">
                <div className="flex items-start justify-between gap-3 border-b border-[#EAECEF] pb-5">
                  <div>
                    <div className="flex items-center gap-2">
                      <Layers
                        size={16}
                        className="text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                        索引就绪概览
                      </h2>
                    </div>
                    <p className="m-0 mt-1 text-[12.5px] text-[#6B7280]">
                      本知识库已完成 OKF
                      章节切分与全文倒排索引，支持即时验证召回准确度与原文溯源。
                    </p>
                  </div>
                  <Badge variant="success">
                    <CheckCircle2 size={11} aria-hidden="true" />
                    索引就绪
                  </Badge>
                </div>

                <div className="grid grid-cols-3 divide-x divide-[#EAECEF] overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
                  <div className="flex flex-col gap-0.5 px-4 py-3.5">
                    <span className="text-[11.5px] text-[#6B7280]">
                      已索引文档
                    </span>
                    <span className="font-mono text-[17px] font-semibold tabular-nums text-[#0F0F10]">
                      {pages.length} 篇
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 px-4 py-3.5">
                    <span className="text-[11.5px] text-[#6B7280]">
                      关联原始资料
                    </span>
                    <span className="font-mono text-[17px] font-semibold tabular-nums text-[#0F0F10]">
                      {sources.length} 份
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 px-4 py-3.5">
                    <span className="text-[11.5px] text-[#6B7280]">
                      知识库模式
                    </span>
                    <span className="text-[15px] font-semibold text-[#0F0F10]">
                      {KB_MODE_LABELS[kb.mode]}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 rounded-xl border border-[#EAECEF] bg-white p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-[#0F0F10]">
                      当前召回管线 · {SEARCH_MODE_LABELS[searchMode]}
                    </span>
                    <span className="font-mono text-[11.5px] text-[#6B7280]">
                      Top {resultLimit}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activePipelineSteps.map((step, i) => (
                      <div key={step} className="flex items-center gap-2">
                        <span className="rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1 text-[12px] font-medium text-[#0F0F10]">
                          {step}
                        </span>
                        {i < activePipelineSteps.length - 1 && (
                          <ArrowRight
                            size={12}
                            className="text-[#9CA3AF]"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {pages.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <div className="text-[12px] font-semibold text-[#4B5563]">
                      已入库核心文档
                    </div>
                    <div className="divide-y divide-[#ECEEF2] overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
                      {pages.slice(0, 5).map((page) => (
                        <Button
                          key={page.path}
                          variant="ghost"
                          className="h-auto w-full justify-between gap-3 rounded-none px-4 py-2.5 text-left hover:bg-[#F8FAFC]"
                          onClick={() => onOpenInWiki(page.path)}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <BookOpen
                              size={13}
                              className="shrink-0 text-[#3782FF]"
                              aria-hidden="true"
                            />
                            <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                              {page.title}
                            </span>
                          </div>
                          <span className="shrink-0 text-[11.5px] font-normal text-[#6B7280]">
                            {localizeOkfType(page.type)}
                          </span>
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-[13px] font-semibold text-[#0F0F10]">
                    {selectedHit.title}
                    {selectedHit.heading ? ` · ${selectedHit.heading}` : ""}
                  </span>
                  <Badge variant="accent" className="font-mono tabular-nums">
                    相关度 {selectedHit.score.toFixed(3)}
                  </Badge>
                </div>
                <Button
                  size="xs"
                  onClick={() =>
                    onOpenInWiki(selectedHit.page, selectedHit.section)
                  }
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  在文档中打开
                </Button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto bg-white px-7 py-6 max-[860px]:px-4">
                {previewLoading ? (
                  <div className="flex items-center gap-2 py-12 text-[13px] text-[#6B7280]">
                    <Loader2
                      size={15}
                      className="animate-spin text-[#3782FF]"
                      aria-hidden="true"
                    />
                    正在读取完整章节与溯源声明...
                  </div>
                ) : previewError ? (
                  <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
                    {previewError}
                  </div>
                ) : previewData ? (
                  <div className="mx-auto flex max-w-[72ch] flex-col gap-6">
                    <div className="border-b border-[#EAECEF] pb-4">
                      <h2 className="m-0 text-[18px] font-bold tracking-[-0.02em] text-[#0F0F10]">
                        {previewData.title ?? previewData.page}
                        {selectedHit.heading ? ` · ${selectedHit.heading}` : ""}
                      </h2>
                      {selectedHit.description && (
                        <p className="m-0 mt-1.5 text-[13.5px] leading-relaxed text-[#4B5563]">
                          {selectedHit.description}
                        </p>
                      )}
                      {previewData.provenance &&
                        previewData.provenance.sources.length > 0 && (
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            <Link2
                              size={12}
                              className="text-[#6B7280]"
                              aria-hidden="true"
                            />
                            {previewData.provenance.sources.map((src) => {
                              const resolved = resolveSourceReference(
                                src.resource,
                                sourceMap,
                                src.label,
                              );
                              return (
                                <span
                                  key={`${src.id ?? ""}-${src.resource}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] font-medium text-[#0F0F10]"
                                >
                                  <FileText
                                    size={11}
                                    className="text-[#3782FF]"
                                    aria-hidden="true"
                                  />
                                  {resolved.name}
                                  {resolved.detail
                                    ? ` · ${resolved.detail}`
                                    : ""}
                                </span>
                              );
                            })}
                          </div>
                        )}
                    </div>

                    <div className="flex flex-col gap-5">
                      {previewData.sections.map((sec) => {
                        const startsWithHeading = /^\s*#{1,3}\s+/.test(
                          sec.content,
                        );
                        return (
                          <div
                            key={sec.section}
                            className="flex flex-col gap-2"
                          >
                            {!startsWithHeading && (
                              <div className="text-[14px] font-semibold text-[#0F0F10]">
                                {sec.heading ?? sec.section}
                              </div>
                            )}
                            <MarkdownView
                              markdown={sec.content}
                              currentPath={previewData.page}
                              compact
                              onNavigateWiki={(page, section) =>
                                onOpenInWiki(page, section)
                              }
                            />
                          </div>
                        );
                      })}
                    </div>

                    {previewData.provenance && (
                      <div className="border-t border-[#EAECEF] pt-5">
                        <div className="mb-3 flex items-center justify-between">
                          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0F0F10]">
                            <ShieldCheck
                              size={15}
                              className="text-[#00C352]"
                              aria-hidden="true"
                            />
                            <span>
                              可信溯源声明 (
                              {previewData.provenance.claims.length})
                            </span>
                          </div>
                          <Badge variant="success">
                            <CheckCircle2 size={11} aria-hidden="true" />
                            已校验
                          </Badge>
                        </div>

                        {previewData.provenance.claims.length === 0 ? (
                          <p className="m-0 text-[12.5px] text-[#6B7280]">
                            该章节暂无显式溯源声明条目。
                          </p>
                        ) : (
                          <div className="divide-y divide-[#ECEEF2] rounded-xl border border-[#EAECEF] bg-white">
                            {previewData.provenance.claims.map((claim, idx) => (
                              <div
                                key={claim.id}
                                className="flex flex-col gap-1.5 px-4 py-3"
                              >
                                <div className="flex items-baseline gap-2">
                                  <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[#6B7280]">
                                    #{idx + 1}
                                  </span>
                                  <span className="text-[13px] leading-relaxed text-[#0F0F10]">
                                    {claim.statement || "已验证知识声明"}
                                  </span>
                                </div>
                                {claim.evidence.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5 pl-6">
                                    {claim.evidence.map((ev) => {
                                      const resolved = resolveSourceReference(
                                        ev.resource,
                                        sourceMap,
                                      );
                                      return (
                                        <span
                                          key={`${ev.resource}-${ev.version}`}
                                          className="inline-flex items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] text-[#4B5563]"
                                        >
                                          <FileText
                                            size={11}
                                            className="text-[#6B7280]"
                                            aria-hidden="true"
                                          />
                                          <span className="font-medium text-[#0F0F10]">
                                            {resolved.name}
                                          </span>
                                          {resolved.detail && (
                                            <span className="text-[#6B7280]">
                                              · {resolved.detail}
                                            </span>
                                          )}
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            </>
          )}
        </section>
      </div>
    </PageShell>
  );
}
