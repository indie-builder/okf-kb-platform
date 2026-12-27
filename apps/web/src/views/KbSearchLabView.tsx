import {
  BookOpen,
  ChevronRight,
  Clock,
  CornerDownLeft,
  ExternalLink,
  FileText,
  Link2,
  Search,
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
import {
  fetchServerCapabilities,
  listPages,
  listSources,
  readKbSections,
  searchKb,
} from "@/api";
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
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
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
  OkfPageSummary,
  ServerCapabilities,
  Workspace,
} from "@/types";
import {
  buildSourceDisplayMap,
  resolveSourceReference,
  type SourceDisplayInfo,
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
  { value: "hybrid", label: "混合检索" },
  { value: "bm25", label: "智能匹配" },
  { value: "exact", label: "精确匹配" },
];

const RESULT_LIMITS = [
  { value: "5", label: "5 条" },
  { value: "10", label: "10 条" },
  { value: "20", label: "20 条" },
];

const INTERNAL_STARTER_TOKENS = new Set([
  "upload",
  "git",
  "url",
  "feishu",
  "lark",
  "notion",
  "github",
  "gitlab",
  "overview",
  "quickstart",
  "orientation",
  "hybrid",
  "docs",
  "code",
  "index",
  "readme",
  "okf",
  "markdown",
  "md",
  "json",
]);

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
    if (INTERNAL_STARTER_TOKENS.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const page of pages) {
    if (page.path !== "quickstart.md" && page.path !== "index.md") {
      addCandidate(page.title);
    }
    if (out.length >= 4) break;
  }

  if (out.length < 4) {
    for (const page of pages) {
      addCandidate(page.title);
      if (out.length >= 4) break;
    }
  }

  return out.slice(0, 4);
}

function sanitizeMarkdownPlainText(
  raw: string,
  sourceMap?: Map<string, SourceDisplayInfo>,
): string {
  const emptyMap = sourceMap ?? new Map<string, SourceDisplayInfo>();
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/^---[\s\S]*?\n---\n*/m, "")
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/^```[^\n]*\n?/, "").replace(/```$/, ""),
    )
    .replace(/^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?\s*$/gm, " ")
    .replace(/-{3,}/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(
      /doc:\/\/src[_ ]([a-zA-Z0-9_-]+)(?:[#\s]+(L?\d+(?:[-–]L?\d+)?))?/gi,
      (_match, id: string, range?: string) => {
        const resolved = resolveSourceReference(
          `doc://src_${id}${range ? `#${range}` : ""}`,
          emptyMap,
        );
        return resolved.detail
          ? `${resolved.name} · ${resolved.detail}`
          : resolved.name;
      },
    )
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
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
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(
    null,
  );
  const [resultLimit, setResultLimit] = useState<number>(10);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<KbSearchResult[]>([]);
  const [totalHits, setTotalHits] = useState<number | null>(null);
  const [lastSearchMeta, setLastSearchMeta] = useState<{
    hybridUsed: boolean;
    reranked: boolean;
  } | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [recentQueries, setRecentQueries] = useState<string[]>(() =>
    loadRecentQueries(kb.id),
  );

  const [selectedHitKey, setSelectedHitKey] = useState<string | null>(null);
  const [claimsExpanded, setClaimsExpanded] = useState(false);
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
  const userChangedModeRef = useRef(false);

  useEffect(() => {
    let active = true;
    void fetchServerCapabilities(config).then((cap) => {
      if (!active) return;
      setCapabilities(cap);
      if (cap.hybridSearch && !userChangedModeRef.current) {
        setSearchMode("hybrid");
      }
    });
    return () => {
      active = false;
    };
  }, [config]);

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
    setLastSearchMeta(null);
    setExecutedQuery("");
    setSelectedHitKey(null);
    setClaimsExpanded(false);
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
      setClaimsExpanded(false);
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
          err instanceof Error ? err.message : "加载章节内容失败",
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
        setResults(response.results);
        setTotalHits(response.total);
        setLastSearchMeta({
          hybridUsed: Boolean(response.hybridUsed),
          reranked: Boolean(response.reranked),
        });
        if (response.results.length > 0) {
          void loadSectionPreview(response.results[0], false);
        } else {
          setSelectedHitKey(null);
          setPreviewData(null);
        }
      } catch (err) {
        if (isAbortError(err) || seq !== searchSeqRef.current) return;
        setSearchError(err instanceof Error ? err.message : "搜索请求失败");
        setResults([]);
        setTotalHits(null);
        setLastSearchMeta(null);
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
        <span>搜索结果</span>
        <span className="flex items-center gap-1.5 font-mono tabular-nums">
          {totalHits !== null && (
            <span>
              {totalHits > results.length
                ? `${results.length} / ${totalHits} 条`
                : `${results.length} 条`}
            </span>
          )}
          {!searching && lastSearchMeta?.hybridUsed && (
            <span className="font-sans font-normal text-[#6B7280]">
              {lastSearchMeta.reranked ? "· 混合检索 + 重排" : "· 混合检索"}
            </span>
          )}
        </span>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div ref={resultsListRef}>
          {searching ? (
            <div className="flex flex-col divide-y divide-[#ECEEF2]">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-2 px-5 py-4">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-4/5" />
                </div>
              ))}
            </div>
          ) : (
            <div className="divide-y divide-[#ECEEF2]">
              {results.map((hit, idx) => {
                const key = `${hit.page}#${hit.section}`;
                const active = key === selectedHitKey;
                const cleanSnippet = sanitizeMarkdownPlainText(
                  hit.content,
                  sourceMap,
                );
                return (
                  <Button
                    key={key}
                    data-search-hit-index={idx}
                    variant="ghost"
                    className={cn(
                      "flex h-auto w-full flex-col items-stretch gap-1.5 rounded-none px-5 py-3.5 text-left whitespace-normal transition-colors duration-100 hover:bg-[#FAFAFB]",
                      active && "bg-[#E6F0FF]/45 hover:bg-[#E6F0FF]/60",
                    )}
                    onClick={() => void loadSectionPreview(hit, true)}
                  >
                    <div className="min-w-0">
                      <div
                        className={cn(
                          "truncate text-[13.5px] font-semibold",
                          active ? "text-[#1B5FD6]" : "text-[#0F0F10]",
                        )}
                      >
                        {hit.title}
                      </div>
                      <div className="mt-0.5 truncate text-[12px] font-normal text-[#6B7280]">
                        {hit.heading
                          ? `${hit.page} · ${hit.heading}`
                          : hit.page}
                      </div>
                    </div>

                    {cleanSnippet && (
                      <p className="m-0 line-clamp-2 text-[12.5px] font-normal leading-relaxed text-[#4B5563]">
                        {renderHighlightedSnippet(cleanSnippet, executedQuery)}
                      </p>
                    )}
                  </Button>
                );
              })}
            </div>
          )}
        </div>
      </ScrollArea>

      {results.length > 0 && (
        <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11px] text-[#6B7280]">
          <span>↑↓ 切换结果</span>
          <span>⌘↵ 在文档中打开</span>
        </div>
      )}
    </div>
  );

  const previewPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-white">
      {selectedHit && (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 max-[860px]:px-4">
            <span className="min-w-0 truncate font-mono text-[12px] text-[#6B7280]">
              {selectedHit.page}
            </span>
            <Button
              size="xs"
              variant="outline"
              className="shrink-0 bg-white"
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
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] font-medium text-[#1B5FD6] transition-colors hover:border-[#b8d4ff] hover:bg-[#E6F0FF]/50"
                                >
                                  <FileText
                                    size={11}
                                    className="text-[#3782FF]"
                                    aria-hidden="true"
                                  />
                                  <span>{resolved.name}</span>
                                  {resolved.detail && (
                                    <span className="font-normal text-[#6B7280]">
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
                                  className="text-[#6B7280]"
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
                            sourceMap={sourceMap}
                            onOpenSource={openEvidenceSource}
                            compact
                            onNavigateWiki={(page, section) =>
                              onOpenInWiki(page, section)
                            }
                          />
                        </div>
                      );
                    })}
                  </div>

                  {previewData.provenance &&
                    previewData.provenance.claims.length > 0 && (
                      <div className="border-t border-[#EAECEF] pt-5">
                        <Collapsible
                          open={claimsExpanded}
                          onOpenChange={setClaimsExpanded}
                          className="rounded-lg border border-[#EAECEF] bg-[#FAFAFB]"
                        >
                          <CollapsibleTrigger className="px-3 py-2 text-[12.5px] font-medium text-[#4B5563]">
                            <ChevronRight
                              size={13}
                              className={cn(
                                "shrink-0 text-[#6B7280] transition-transform duration-150",
                                claimsExpanded && "rotate-90",
                              )}
                              aria-hidden="true"
                            />
                            <span>
                              引用依据 ({previewData.provenance.claims.length})
                            </span>
                          </CollapsibleTrigger>
                          <CollapsiblePanel className="px-3.5 py-1">
                            <div className="divide-y divide-[#ECEEF2]">
                              {previewData.provenance.claims.map((claim) => (
                                <div
                                  key={claim.id}
                                  className="flex flex-col gap-1.5 py-2.5"
                                >
                                  <p className="m-0 text-[12.5px] leading-relaxed text-[#0F0F10]">
                                    {sanitizeMarkdownPlainText(
                                      claim.statement || "关联引用依据",
                                      sourceMap,
                                    )}
                                  </p>
                                  {claim.evidence.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5">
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
                                              title={`查看原文：${resolved.name}`}
                                              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] text-[#1B5FD6] transition-colors hover:border-[#b8d4ff] hover:bg-[#E6F0FF]/50"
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
                                                <span className="text-[#6B7280]">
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
                          </CollapsiblePanel>
                        </Collapsible>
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

  const hasExecutedSearch = executedQuery.length > 0;
  const showHybridFallbackHint =
    searchMode === "hybrid" &&
    capabilities !== null &&
    !capabilities.hybridSearch;

  return (
    <PageShell>
      <PageHeader
        icon={modeSwitcher ? <BookOpen size={16} /> : <Search size={16} />}
        title={modeSwitcher ? "知识文档" : "搜索"}
        count={
          !modeSwitcher && totalHits !== null ? `${totalHits} 条` : undefined
        }
        meta={
          <>
            {modeSwitcher}
            {hasExecutedSearch && totalHits !== null ? (
              <span className="shrink-0 rounded-full bg-[#F3F4F6] px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-[#6B7280]">
                {totalHits} 条结果
              </span>
            ) : !modeSwitcher ? (
              <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
            ) : null}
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

      {hasExecutedSearch && (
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
                  aria-label="搜索知识库文档"
                  className="h-7 text-[12.5px]"
                  value={query}
                  onValueChange={(next) => {
                    setQuery(next);
                    if (!next.trim()) {
                      resetSearchState();
                    }
                  }}
                  placeholder={`搜索「${kb.name}」中的文档...`}
                />
                <InputClear
                  aria-label="清空搜索输入"
                  onClick={() => {
                    setQuery("");
                    resetSearchState();
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </InputClear>
                <button
                  type="submit"
                  disabled={searching || !query.trim()}
                  aria-label="执行搜索"
                  className="mr-1 inline-flex h-5 shrink-0 cursor-pointer items-center rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 font-mono text-[10.5px] text-[#6B7280] transition-colors hover:border-[#D1D5DB] hover:text-[#0F0F10] disabled:cursor-default disabled:opacity-45"
                >
                  <CornerDownLeft size={10} aria-hidden="true" />
                </button>
              </InputGroup>
            </form>
          }
          right={
            <div className="flex items-center gap-2">
              <Select
                items={SEARCH_MODES}
                value={searchMode}
                onValueChange={(val) => {
                  if (val === "hybrid" || val === "bm25" || val === "exact") {
                    userChangedModeRef.current = true;
                    setSearchMode(val);
                    if (query.trim()) {
                      void executeSearch(query, { mode: val });
                    }
                  }
                }}
              >
                <SelectTrigger
                  aria-label="匹配模式"
                  className="h-7 w-[108px] bg-white text-[12.5px]"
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
                  aria-label="结果数量"
                  className="h-7 w-[82px] bg-white text-[12.5px]"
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
      )}

      {hasExecutedSearch && showHybridFallbackHint && (
        <div className="shrink-0 border-b border-[#EAECEF] bg-white px-6 py-1.5 text-[12px] text-[#6B7280] max-[860px]:px-4">
          未配置向量模型，将自动回退词法检索
        </div>
      )}

      {searchError && (
        <div className="shrink-0 border-b border-[#FECDCA] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]">
          {searchError}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
        {!hasExecutedSearch ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
            <div className="mx-auto flex w-full max-w-[600px] flex-col gap-6 px-6 pt-[12vh] pb-16 max-[640px]:pt-12">
              <div className="flex flex-col gap-1 text-center">
                <h2 className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-[#0F0F10]">
                  搜索知识库文档
                </h2>
                <p className="m-0 text-[13px] text-[#6B7280]">
                  在「{kb.name}」中按章节查找文档与原文依据
                </p>
              </div>

              <form className="flex items-center gap-2" onSubmit={handleSearch}>
                <InputGroup className="h-11 min-w-0 flex-1 rounded-xl border-[#DCE0E5] bg-white px-3 shadow-[0_1px_2px_rgba(15,15,16,0.04)]">
                  <Search
                    size={15}
                    className="shrink-0 text-[#6B7280]"
                    aria-hidden="true"
                  />
                  <Input
                    aria-label="搜索知识库文档"
                    className="h-10 text-[14px]"
                    value={query}
                    onValueChange={setQuery}
                    placeholder="输入关键词，按 Enter 搜索..."
                  />
                  <InputClear
                    aria-label="清空搜索输入"
                    onClick={() => setQuery("")}
                  >
                    <X size={13} aria-hidden="true" />
                  </InputClear>
                  <button
                    type="submit"
                    disabled={searching || !query.trim()}
                    aria-label="按回车搜索"
                    className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-1.5 font-mono text-[11px] text-[#6B7280] transition-colors hover:border-[#D1D5DB] hover:text-[#0F0F10] disabled:cursor-default disabled:opacity-45"
                  >
                    <CornerDownLeft size={11} aria-hidden="true" />
                  </button>
                </InputGroup>

                <Select
                  items={SEARCH_MODES}
                  value={searchMode}
                  onValueChange={(val) => {
                    if (val === "hybrid" || val === "bm25" || val === "exact") {
                      userChangedModeRef.current = true;
                      setSearchMode(val);
                    }
                  }}
                >
                  <SelectTrigger
                    aria-label="匹配模式"
                    className="h-11 w-[108px] shrink-0 rounded-xl bg-white text-[12.5px]"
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
              </form>

              {showHybridFallbackHint && (
                <p className="m-0 -mt-3.5 text-[12px] text-[#6B7280]">
                  未配置向量模型，将自动回退词法检索
                </p>
              )}

              {starterQueries.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-[12px] font-medium text-[#6B7280]">
                    快捷搜索
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {starterQueries.map((sample) => (
                      <Button
                        key={sample}
                        variant="outline"
                        size="xs"
                        className="h-7 rounded-lg border-[#EAECEF] bg-[#FAFAFB] px-2.5 text-[12.5px] font-normal text-[#0F0F10] hover:border-[#3782FF]/50 hover:bg-[#E6F0FF]/45 hover:text-[#1B5FD6]"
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
                <div className="flex flex-col gap-2 border-t border-[#EAECEF] pt-5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#6B7280]">
                      <Clock size={12} aria-hidden="true" />
                      最近搜索
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-5 px-1.5 text-[11.5px] text-[#6B7280]"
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
                        className="h-7 rounded-md bg-[#F3F4F6] px-2.5 text-[12px] font-normal text-[#4B5563] hover:bg-[#E6F0FF] hover:text-[#1B5FD6]"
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
          </div>
        ) : !searching && results.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
            <Search size={22} className="text-[#9CA3AF]" aria-hidden="true" />
            <div className="text-[14px] font-semibold text-[#0F0F10]">
              未找到与「{executedQuery}」相关的文档
            </div>
            <p className="m-0 text-[12.5px] text-[#6B7280]">
              尝试更换更简洁的关键词，或切换为「智能匹配」重新搜索
            </p>
            <Button
              variant="outline"
              size="xs"
              className="mt-1"
              onClick={() => {
                setQuery("");
                resetSearchState();
              }}
            >
              清空搜索
            </Button>
          </div>
        ) : isDesktop ? (
          <ResizablePanelGroup
            orientation="horizontal"
            className="min-h-0 flex-1"
          >
            <ResizablePanel
              id="search-results"
              defaultSize="40%"
              minSize="28%"
              maxSize="56%"
            >
              {resultsPane}
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="search-preview" minSize="44%">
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
              <SheetTitle>{selectedHit?.title ?? "文档章节预览"}</SheetTitle>
              <SheetDescription>
                查看匹配章节的文档内容与引用依据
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
