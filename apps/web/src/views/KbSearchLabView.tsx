import {
  BookOpen,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Layers,
  Link2,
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
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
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
  initialQuery?: string;
  modeSwitcher?: ReactNode;
  onQueryExecuted?: (query: string) => void;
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
    const cjkRuns = token.match(/[\u4e00-\u9fff]+/g);
    if (cjkRuns) {
      for (const run of cjkRuns) {
        if (run.length >= 2) terms.add(run);
        if (run.length >= 3) {
          for (let i = 0; i <= run.length - 2; i += 1) {
            terms.add(run.slice(i, i + 2));
          }
        }
      }
    }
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
        className="rounded bg-[#E6F0FF] px-0.5 font-medium text-[#1B5FD6]"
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
  initialQuery,
  modeSwitcher,
  onQueryExecuted,
  onOpenInWiki,
}: KbSearchLabViewProps) {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 960px)").matches
      : true,
  );
  const [query, setQuery] = useState(() => initialQuery?.trim() ?? "");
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
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<KbReadResponse | null>(null);
  const [chunkTarget, setChunkTarget] = useState<{
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const resultsListRef = useRef<HTMLDivElement | null>(null);
  const appliedInitialQueryRef = useRef<string>("");

  useEffect(() => {
    const media = window.matchMedia("(min-width: 960px)");
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) setMobilePreviewOpen(false);
    };
    setIsDesktop(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const resetSearchState = useCallback(() => {
    searchAbortRef.current?.abort();
    previewAbortRef.current?.abort();
    searchSeqRef.current += 1;
    previewSeqRef.current += 1;
    setSearching(false);
    setResults([]);
    setTotalHits(null);
    setLatencyMs(null);
    setExecutedQuery("");
    setSelectedHitKey(null);
    setPreviewData(null);
    setPreviewError(null);
    setPreviewLoading(false);
    setSearchError(null);
    setMobilePreviewOpen(false);
  }, []);

  useEffect(() => {
    let active = true;
    resetSearchState();
    appliedInitialQueryRef.current = "";
    setQuery("");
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
  }, [config, kb.id, resetSearchState]);

  const sourceMap = useMemo(() => buildSourceDisplayMap(sources), [sources]);
  const starterQueries = useMemo(() => deriveStarterQueries(pages), [pages]);

  const maxResultScore = useMemo(() => {
    if (results.length === 0) return 1;
    const top = Math.max(...results.map((r) => r.score));
    return top > 0 ? top : 1;
  }, [results]);

  const openEvidenceSource = useCallback(
    (resource: string) => {
      const resolved = resolveSourceReference(resource, sourceMap);
      const directMatch = /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(
        resource.split("#")[0] ?? "",
      );
      const sourceId = resolved.sourceId ?? directMatch?.[1];
      if (!sourceId) return;
      setChunkTarget({
        sourceId,
        highlightLines: parseEvidenceLineRange(resource),
      });
    },
    [sourceMap],
  );

  const loadSectionPreview = useCallback(
    async (hit: KbSearchResult, openSheetOnMobile = false) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = ++previewSeqRef.current;

      setSelectedHitKey(`${hit.page}#${hit.section}`);
      if (openSheetOnMobile && !isDesktop) {
        setMobilePreviewOpen(true);
      }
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
    [config, isDesktop, kb.id],
  );

  const executeSearch = useCallback(
    async (
      rawQuery: string,
      options?: { mode?: KbSearchMode; limit?: number },
    ) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) {
        resetSearchState();
        onQueryExecuted?.("");
        return;
      }
      onQueryExecuted?.(trimmed);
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
          void loadSectionPreview(response.results[0], false);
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
    [
      config,
      kb.id,
      workspace?.id,
      searchMode,
      resultLimit,
      loadSectionPreview,
      onQueryExecuted,
      resetSearchState,
    ],
  );

  const executeSearchRef = useRef(executeSearch);
  executeSearchRef.current = executeSearch;

  useEffect(() => {
    const trimmed = initialQuery?.trim() ?? "";
    if (!trimmed || trimmed === appliedInitialQueryRef.current) return;
    appliedInitialQueryRef.current = trimmed;
    setQuery(trimmed);
    void executeSearchRef.current(trimmed);
  }, [kb.id, initialQuery]);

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
      const inEditable = Boolean(
        target?.closest(
          "input, textarea, select, [contenteditable='true'], [role='combobox']",
        ),
      );
      const inPopup = Boolean(
        target?.closest(
          "[role='listbox'], [role='menu'], [role='dialog'], [role='alertdialog']",
        ) ||
        document.querySelector(
          "[role='listbox'][data-open], [role='listbox'][data-state='open'], [role='dialog'][data-open], [role='dialog'][data-state='open']",
        ),
      );
      const inInteractive = Boolean(
        target?.closest(
          "button, a, input, textarea, select, [role='button'], [role='option'], [role='menuitem'], [contenteditable='true']",
        ),
      );

      if (inPopup) return;

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (inEditable) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          selectedIndex < 0
            ? 0
            : (selectedIndex + delta + results.length) % results.length;
        const nextHit = results[nextIdx];
        if (nextHit) {
          void loadSectionPreview(nextHit, false);
          const el = resultsListRef.current?.querySelector<HTMLElement>(
            `[data-search-hit-index="${nextIdx}"]`,
          );
          el?.scrollIntoView({ block: "nearest" });
        }
        return;
      }

      if (event.key === "Enter" && selectedHit) {
        if (event.metaKey || event.ctrlKey || !inInteractive) {
          event.preventDefault();
          onOpenInWiki(selectedHit.page, selectedHit.section);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [results, selectedIndex, selectedHit, loadSectionPreview, onOpenInWiki]);

  const resultsPane = (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11.5px] font-medium text-[#6B7280]">
        <span>排序召回结果</span>
        <span className="font-mono tabular-nums">
          {totalHits !== null
            ? `${results.length} / ${totalHits} 章节 · ${SEARCH_MODE_LABELS[searchMode]}${latencyMs !== null ? ` · ${latencyMs} ms` : ""}`
            : `${SEARCH_MODE_LABELS[searchMode]} · Top ${resultLimit}`}
        </span>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div ref={resultsListRef}>
          {searching ? (
            <div className="flex flex-col divide-y divide-[#ECEEF2]">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-2 px-5 py-4">
                  <div className="flex items-center justify-between gap-3">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-12" />
                  </div>
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-4/5" />
                </div>
              ))}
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
                    : "检索结果按相关度得分降序展示，点击任意命中项即可查看完整原文与可信溯源。"}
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
                  Math.min(100, Math.round((hit.score / maxResultScore) * 100)),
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
                    onClick={() => void loadSectionPreview(hit, true)}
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
      </ScrollArea>

      {results.length > 0 && (
        <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11px] text-[#6B7280]">
          <span>↑↓ 切换命中章节</span>
          <span>⌘↵ 在文档中打开</span>
        </div>
      )}
    </div>
  );

  const previewPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-white">
      {!selectedHit ? (
        <ScrollArea className="min-h-0 flex-1">
          <div className="mx-auto flex max-w-[640px] flex-col gap-6 px-8 py-8 max-[860px]:px-5">
            <div className="flex items-start justify-between gap-3 border-b border-[#EAECEF] pb-5">
              <div>
                <div className="flex items-center gap-2">
                  <Layers
                    size={16}
                    className="text-[#3782FF]"
                    aria-hidden="true"
                  />
                  <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                    检索索引概览
                  </h2>
                </div>
                <p className="m-0 mt-1 text-[12.5px] text-[#6B7280]">
                  {pages.length > 0
                    ? "支持按 H2 章节粒度实时验证召回相关度与原文溯源。"
                    : "当前知识库尚无已编译文档，接入资料并编译后即可在此测试检索召回。"}
                </p>
              </div>
              {pages.length > 0 ? (
                <Badge variant="success">
                  <CheckCircle2 size={11} aria-hidden="true" />
                  索引就绪
                </Badge>
              ) : (
                <Badge variant="secondary">尚无索引</Badge>
              )}
            </div>

            <div className="grid grid-cols-3 divide-x divide-[#EAECEF] border-b border-[#EAECEF] pb-5">
              <div className="flex flex-col gap-0.5 pr-4">
                <span className="text-[11.5px] text-[#6B7280]">已索引文档</span>
                <span className="font-mono text-[17px] font-semibold tabular-nums text-[#0F0F10]">
                  {pages.length} 篇
                </span>
              </div>
              <div className="flex flex-col gap-0.5 px-4">
                <span className="text-[11.5px] text-[#6B7280]">
                  关联原始资料
                </span>
                <span className="font-mono text-[17px] font-semibold tabular-nums text-[#0F0F10]">
                  {sources.length} 份
                </span>
              </div>
              <div className="flex flex-col gap-0.5 pl-4">
                <span className="text-[11.5px] text-[#6B7280]">知识库模式</span>
                <span className="text-[15px] font-semibold text-[#0F0F10]">
                  {KB_MODE_LABELS[kb.mode]}
                </span>
              </div>
            </div>

            {pages.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="text-[12px] font-semibold text-[#4B5563]">
                  已入库核心文档
                </div>
                <div className="divide-y divide-[#ECEEF2] border-t border-[#ECEEF2]">
                  {pages.slice(0, 6).map((page) => (
                    <Button
                      key={page.path}
                      variant="ghost"
                      className="h-auto w-full justify-between gap-3 rounded-none px-1 py-2.5 text-left hover:bg-[#FAFAFB]"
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
        </ScrollArea>
      ) : (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 max-[860px]:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-mono text-[12px] text-[#6B7280]">
                {selectedHit.page}
              </span>
              <Badge
                variant="accent"
                className="shrink-0 font-mono tabular-nums"
              >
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

          <ScrollArea className="min-h-0 flex-1">
            <div className="px-7 py-6 max-[860px]:px-4">
              {previewLoading ? (
                <div className="mx-auto flex max-w-[72ch] flex-col gap-4">
                  <Skeleton className="h-6 w-2/3" />
                  <Skeleton className="h-4 w-5/6" />
                  <Skeleton className="mt-2 h-4 w-full" />
                  <Skeleton className="h-4 w-11/12" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="mt-3 h-24 w-full rounded-xl" />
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
                            const clickable =
                              Boolean(resolved.sourceId) ||
                              /^doc:\/\/src_/i.test(src.resource);
                            if (clickable) {
                              return (
                                <button
                                  key={`${src.id ?? ""}-${src.resource}`}
                                  type="button"
                                  onClick={() =>
                                    openEvidenceSource(src.resource)
                                  }
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#b8d4ff] bg-[#E6F0FF]/45 px-2 py-0.5 text-[11.5px] font-medium text-[#1B5FD6] transition-colors hover:bg-[#E6F0FF]"
                                >
                                  <FileText
                                    size={11}
                                    className="text-[#3782FF]"
                                    aria-hidden="true"
                                  />
                                  <span>{resolved.name}</span>
                                  {resolved.detail && (
                                    <span className="font-normal text-[#4B5563]">
                                      · {resolved.detail}
                                    </span>
                                  )}
                                </button>
                              );
                            }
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
                                {resolved.detail ? ` · ${resolved.detail}` : ""}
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
                        <div key={sec.section} className="flex flex-col gap-2">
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
                      <div className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold text-[#0F0F10]">
                        <ShieldCheck
                          size={15}
                          className="text-[#3782FF]"
                          aria-hidden="true"
                        />
                        <span>
                          可信溯源声明 ({previewData.provenance.claims.length})
                        </span>
                      </div>

                      {previewData.provenance.claims.length === 0 ? (
                        <p className="m-0 text-[12.5px] text-[#6B7280]">
                          该章节暂无显式溯源声明条目。
                        </p>
                      ) : (
                        <div className="divide-y divide-[#ECEEF2] border-t border-[#ECEEF2]">
                          {previewData.provenance.claims.map((claim, idx) => (
                            <div
                              key={claim.id}
                              className="flex flex-col gap-1.5 py-3"
                            >
                              <div className="flex items-baseline gap-2">
                                <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[#6B7280]">
                                  #{idx + 1}
                                </span>
                                <span className="text-[13px] leading-relaxed text-[#0F0F10]">
                                  {claim.statement || "关联知识声明"}
                                </span>
                              </div>
                              {claim.evidence.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pl-6">
                                  {claim.evidence.map((ev) => {
                                    const resolved = resolveSourceReference(
                                      ev.resource,
                                      sourceMap,
                                    );
                                    const clickable =
                                      Boolean(resolved.sourceId) ||
                                      /^doc:\/\/src_/i.test(ev.resource);
                                    if (clickable) {
                                      return (
                                        <button
                                          key={`${ev.resource}-${ev.version}`}
                                          type="button"
                                          onClick={() =>
                                            openEvidenceSource(ev.resource)
                                          }
                                          title={`点击查看原文：${ev.resource}`}
                                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#b8d4ff] bg-[#E6F0FF]/45 px-2 py-0.5 text-[11.5px] text-[#1B5FD6] transition-colors hover:bg-[#E6F0FF]"
                                        >
                                          <FileText
                                            size={11}
                                            className="text-[#3782FF]"
                                            aria-hidden="true"
                                          />
                                          <span className="font-medium">
                                            {resolved.name}
                                          </span>
                                          {resolved.detail && (
                                            <span className="text-[#4B5563]">
                                              · {resolved.detail}
                                            </span>
                                          )}
                                        </button>
                                      );
                                    }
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
          </ScrollArea>
        </>
      )}
    </div>
  );

  return (
    <PageShell>
      <PageHeader
        icon={modeSwitcher ? <BookOpen size={16} /> : <Search size={16} />}
        title={modeSwitcher ? "知识文档" : "知识检索"}
        count={
          !modeSwitcher && totalHits !== null ? `${totalHits} 命中` : undefined
        }
        meta={
          <>
            {modeSwitcher}
            {totalHits !== null ? (
              <span className="shrink-0 rounded-full bg-[#F3F4F6] px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-[#6B7280]">
                {totalHits} 命中
              </span>
            ) : (
              <span className="text-[12px] text-[#6B7280]">
                {modeSwitcher
                  ? kb.name
                  : "测试本库 OKF 章节检索排序、匹配相关度与原文溯源"}
              </span>
            )}
          </>
        }
        actions={
          modeSwitcher ? (
            <span className="hidden max-[640px]:inline-flex">
              {modeSwitcher}
            </span>
          ) : undefined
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
                onValueChange={(next) => {
                  setQuery(next);
                  if (!next.trim()) {
                    resetSearchState();
                  }
                }}
                placeholder={`在「${kb.name}」中输入关键词或业务问题...`}
              />
              <InputClear
                aria-label="清空知识检索输入"
                onClick={() => {
                  setQuery("");
                  resetSearchState();
                }}
              >
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Button
              type="submit"
              size="xs"
              className="h-7 px-3"
              disabled={searching || !query.trim()}
            >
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

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
        {isDesktop ? (
          <ResizablePanelGroup
            orientation="horizontal"
            className="min-h-0 flex-1"
          >
            <ResizablePanel
              id="search-results"
              defaultSize="42%"
              minSize="30%"
              maxSize="60%"
            >
              {resultsPane}
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="search-preview" minSize="40%">
              {previewPane}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : (
          <div className="min-h-0 min-w-0 flex-1">{resultsPane}</div>
        )}
      </div>

      {!isDesktop && (
        <Sheet open={mobilePreviewOpen} onOpenChange={setMobilePreviewOpen}>
          <SheetContent
            side="right"
            showCloseButton={false}
            className="w-full max-w-[92vw] gap-0 p-0"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>
                {selectedHit?.title ?? "章节原文与溯源预览"}
              </SheetTitle>
              <SheetDescription>
                查看命中章节的完整原文与可信溯源
              </SheetDescription>
            </SheetHeader>
            {previewPane}
          </SheetContent>
        </Sheet>
      )}

      <SourceChunkDrawer
        config={config}
        kbId={kb.id}
        sourceId={chunkTarget?.sourceId ?? null}
        initialSource={
          chunkTarget
            ? (sources.find((s) => s.id === chunkTarget.sourceId) ?? null)
            : null
        }
        highlightLines={chunkTarget?.highlightLines}
        onClose={() => setChunkTarget(null)}
      />
    </PageShell>
  );
}
