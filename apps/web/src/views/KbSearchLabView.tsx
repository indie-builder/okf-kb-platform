import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  SearchTrustHint,
  SearchTrustPicker,
} from "@/components/SearchTrustPicker";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import * as P from "@/components/layout/PageShell";
import { MarkdownPreview } from "@/components/MarkdownPreview";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as Col from "@/components/ui/collapsible";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as R from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import * as Sh from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useAuth, usePermissions } from "@/lib/auth-context";
import {
  isTerminalAccessError,
  kbPagesQuery,
  kbSourcesQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import type { SearchOptions } from "@/lib/router";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import { LibraryMark } from "@/components/BrandEmblem";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import { highlight, sanitizePlain } from "@/utils/search-text";
import {
  buildSourceDisplayMap,
  isRawPath,
  resolveSourceReference,
  type SourceDisplayInfo,
} from "@/utils/markdown";

interface KbSearchLabViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  kb: T.KnowledgeBase;
  initialQuery?: string;
  options?: SearchOptions;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onRequested: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
  onQueryExecuted: (query: string, options?: SearchOptions) => void;
  onOpenInWiki: (pagePath: string, section?: string) => void;
}

const MODES: Array<{ value: T.KbSearchMode; label: string }> = [
  { value: "graph", label: "图谱增强" },
  { value: "bm25", label: "关键词匹配" },
  { value: "exact", label: "精确匹配" },
];
const TRUST_META: Record<
  T.OkfTrustTier,
  [string, "success" | "accent" | "secondary"]
> = {
  "human-reviewed": ["人工核验", "success"],
  "machine-confirmed": ["机器确认", "accent"],
  unverified: ["未核验", "secondary"],
};
const EDGE_META: Record<T.EpistemicEdgeType, string> = {
  supersedes: "替代",
  contradicts: "冲突",
  corroborates: "佐证",
  extends: "扩展",
  complements: "补充",
  links_to: "引用",
};
const LIMITS = ["5", "10", "20"].map((v) => ({ value: v, label: `${v} 条` }));
const STOP = new Set(
  "upload git url feishu lark notion github gitlab overview quickstart orientation docs code index readme okf markdown md json".split(
    " ",
  ),
);
const EMPTY_PAGES: T.OkfPageSummary[] = [];
const EMPTY_SOURCES: T.DataSource[] = [];
const EMPTY_SEARCH = {
  executedQuery: "",
  searching: false,
  results: [] as T.KbSearchResult[],
  total: null as number | null,
  expandHops: null as number | null,
  epistemicAlerts: [] as T.SearchEpistemicAlert[],
  error: null as string | null,
};
const EMPTY_PREVIEW = {
  hitKey: null as string | null,
  claimsOpen: false,
  mobileOpen: false,
  loading: false,
  error: null as string | null,
  data: null as T.KbReadResponse | null,
};
const P_SKEL = [
  "h-6 w-2/3",
  "h-4 w-5/6",
  "mt-2 h-4 w-full",
  "h-4 w-11/12",
  "h-4 w-4/5",
];
const rKey = (id: string) => `okf_kb_recent_queries_${id}`;
const isAbort = (e: unknown) =>
  (e instanceof DOMException || e instanceof Error) && e.name === "AbortError";
const isAccessDeniedError = (error: unknown) =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

function loadRecent(kbId: string): string[] {
  try {
    const raw: unknown = JSON.parse(
      window.localStorage.getItem(rKey(kbId)) ?? "[]",
    );
    return Array.isArray(raw)
      ? raw
          .filter((x): x is string => typeof x === "string" && !!x.trim())
          .slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

function saveRecent(kbId: string, q: string[]) {
  try {
    window.localStorage.setItem(rKey(kbId), JSON.stringify(q.slice(0, 6)));
  } catch {
    return;
  }
}

function deriveStarters(pages: T.OkfPageSummary[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of [
    ...pages.filter(
      (x) =>
        x.path !== "quickstart.md" &&
        x.path !== "wiki/quickstart.md" &&
        x.path !== "index.md",
    ),
    ...pages,
  ]) {
    const clean = p.title.trim();
    const k = clean.toLowerCase();
    if (
      clean.length >= 2 &&
      clean.length <= 36 &&
      !STOP.has(k) &&
      !seen.has(k)
    ) {
      seen.add(k);
      out.push(clean);
      if (out.length >= 4) break;
    }
  }
  return out;
}

const EvidenceChip = (p: {
  resource: string;
  label?: string;
  map: Map<string, SourceDisplayInfo>;
  onOpen: (r: string) => void;
  tip?: boolean;
}) => {
  const r = resolveSourceReference(p.resource, p.map, p.label);
  const click = Boolean(r.sourceId) || /^doc:\/\/src_/i.test(p.resource);
  const inner = (
    <>
      <L.FileText
        size={11}
        className={click ? "text-accent-foreground" : "text-muted-foreground"}
        aria-hidden
      />
      <span className={click ? "font-medium" : "font-medium text-foreground"}>
        {r.name}
      </span>
      {r.detail && (
        <span className="font-normal text-muted-foreground">· {r.detail}</span>
      )}
    </>
  );
  return click ? (
    <button
      type="button"
      onClick={() => p.onOpen(p.resource)}
      title={p.tip ? `查看原文：${r.name}` : undefined}
      className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 text-xs font-medium text-accent-foreground transition-[background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] hover:border-accent-border hover:bg-accent"
    >
      {inner}
    </button>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 text-xs text-text-secondary">
      {inner}
    </span>
  );
};

const MiniSelect = (p: {
  aria: string;
  items: Array<{ value: string; label: string }>;
  val: string;
  cls: string;
  set: (v: string) => void;
}) => (
  <Sel.Select
    items={p.items}
    value={p.val}
    onValueChange={(v) => typeof v === "string" && v && p.set(v)}
  >
    <Sel.SelectTrigger aria-label={p.aria} className={p.cls}>
      <Sel.SelectValue />
    </Sel.SelectTrigger>
    <Sel.SelectContent>
      {p.items.map((i) => (
        <Sel.SelectItem key={i.value} value={i.value}>
          {i.label}
        </Sel.SelectItem>
      ))}
    </Sel.SelectContent>
  </Sel.Select>
);

export function KbSearchLabView({
  config,
  workspace,
  kb,
  initialQuery,
  options,
  kbAccessDenied,
  onKbAccessDenied,
  onRetryKbAccess,
  onRequested,
  onNotify,
  onQueryExecuted,
  onOpenInWiki,
}: KbSearchLabViewProps) {
  const { hasPermission } = usePermissions(kb.workspaceId);
  const { user, principal } = useAuth();
  const historyKey = `${user?.id ?? principal?.apiKeyId ?? "local"}.${kb.id}`;
  const canWrite = hasPermission("page:write");
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 960px)").matches
      : true,
  );
  const [query, setQuery] = useState(() => initialQuery?.trim() ?? "");
  const [searchMode, setSearchMode] = useState<T.KbSearchMode>(
    options?.mode ?? "graph",
  );
  const [trust, setTrust] = useState<T.KbSearchTrust>(options?.trust ?? "all");
  const [includeRaw, setIncludeRaw] = useState(options?.includeRaw ?? false);
  const [reindexing, setReindexing] = useState(false);
  const [reindexMsg, setReindexMsg] = useState<string | null>(null);
  const [limit, setLimit] = useState(options?.limit ?? 10);
  const [search, setSearch] = useState(EMPTY_SEARCH);
  const [preview, setPreview] = useState(EMPTY_PREVIEW);
  const [actionDenied, setActionDenied] = useState(false);
  const queryClient = useQueryClient();
  const kbDenied = Boolean(kbAccessDenied);
  const pagesQuery = useQuery({
    ...kbPagesQuery(config, kb.id),
    enabled: !kbDenied,
  });
  const sourcesQuery = useQuery({
    ...kbSourcesQuery(config, kb.id),
    enabled: !kbDenied,
  });
  const pagesForbidden = isAccessDeniedError(pagesQuery.error);
  const sourcesForbidden = isAccessDeniedError(sourcesQuery.error);
  const pagesBlocked = kbDenied || isTerminalAccessError(pagesQuery.error);
  const sourcesBlocked = kbDenied || isTerminalAccessError(sourcesQuery.error);
  const searchDenied =
    kbDenied || pagesForbidden || sourcesForbidden || actionDenied;
  const searchDeniedRef = useRef(searchDenied);
  searchDeniedRef.current = searchDenied;
  const queryDeniedParts: string[] = [];
  if (!pagesQuery.isFetching && isAccessDeniedError(pagesQuery.error)) {
    queryDeniedParts.push(
      `pages:${pagesQuery.errorUpdatedAt}:${pagesQuery.errorUpdateCount}`,
    );
  }
  if (!sourcesQuery.isFetching && isAccessDeniedError(sourcesQuery.error)) {
    queryDeniedParts.push(
      `sources:${sourcesQuery.errorUpdatedAt}:${sourcesQuery.errorUpdateCount}`,
    );
  }
  const queryDeniedSig = queryDeniedParts.join("|");
  const lastQueryDeniedSigRef = useRef("");
  const prevShellDeniedRef = useRef(kbDenied);

  useEffect(() => {
    const wasShellDenied = prevShellDeniedRef.current;
    prevShellDeniedRef.current = kbDenied;
    if (wasShellDenied && !kbDenied) {
      setActionDenied(false);
      lastQueryDeniedSigRef.current = "";
    }
  }, [kbDenied]);

  useEffect(() => {
    if (!queryDeniedSig || queryDeniedSig === lastQueryDeniedSigRef.current) {
      return;
    }
    lastQueryDeniedSigRef.current = queryDeniedSig;
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [queryDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);

  useEffect(() => {
    if ((searchDenied || pagesBlocked) && pagesQuery.data !== undefined) {
      purgeQueryData(queryClient, qk.kbPages(config, kb.id));
    }
    if ((searchDenied || sourcesBlocked) && sourcesQuery.data !== undefined) {
      purgeQueryData(queryClient, qk.kbSources(config, kb.id));
    }
  }, [
    queryClient,
    config,
    kb.id,
    searchDenied,
    pagesBlocked,
    pagesQuery.data,
    sourcesBlocked,
    sourcesQuery.data,
  ]);
  const pages =
    !searchDenied && !pagesBlocked
      ? (pagesQuery.data ?? EMPTY_PAGES)
      : EMPTY_PAGES;
  const sources =
    !searchDenied && !sourcesBlocked
      ? (sourcesQuery.data ?? EMPTY_SOURCES)
      : EMPTY_SOURCES;
  const [recent, setRecent] = useState(() => loadRecent(historyKey));
  const [chunk, setChunk] = useState<{
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const sAbort = useRef<AbortController | null>(null);
  const pAbort = useRef<AbortController | null>(null);
  const sSeq = useRef(0);
  const pSeq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const initRef = useRef("");
  const executedQueryRef = useRef("");
  const pendingHitRef = useRef<string | null>(null);
  const recoveryRef = useRef<{ query: string; hitKey: string | null } | null>(
    null,
  );
  const prevDeniedRef = useRef(false);
  const latestSearchContextRef = useRef({
    initialQuery: initialQuery ?? "",
    hitKey: preview.hitKey,
    routeHit: options?.hit ?? null,
  });
  latestSearchContextRef.current = {
    initialQuery: initialQuery ?? "",
    hitKey: preview.hitKey,
    routeHit: options?.hit ?? null,
  };

  useEffect(() => {
    const m = window.matchMedia("(min-width: 960px)");
    const h = (e: MediaQueryListEvent) => {
      setIsDesktop(e.matches);
      if (e.matches) setPreview((p) => ({ ...p, mobileOpen: false }));
    };
    setIsDesktop(m.matches);
    m.addEventListener("change", h);
    return () => m.removeEventListener("change", h);
  }, []);

  const reset = useCallback(() => {
    sAbort.current?.abort();
    pAbort.current?.abort();
    sSeq.current += 1;
    pSeq.current += 1;
    setSearch(EMPTY_SEARCH);
    setPreview(EMPTY_PREVIEW);
  }, []);

  useEffect(() => {
    reset();
    initRef.current = "";
    executedQueryRef.current = "";
    pendingHitRef.current = null;
    recoveryRef.current = null;
    prevDeniedRef.current = false;
    lastQueryDeniedSigRef.current = "";
    setActionDenied(false);
    setQuery("");
    setRecent(loadRecent(historyKey));
    return () => {
      sAbort.current?.abort();
      pAbort.current?.abort();
    };
  }, [config, kb.id, historyKey, reset]);

  useEffect(() => {
    const wasDenied = prevDeniedRef.current;
    prevDeniedRef.current = searchDenied;
    if (!searchDenied) return;
    if (!wasDenied) {
      const ctx = latestSearchContextRef.current;
      const recoverableQuery =
        executedQueryRef.current.trim() || ctx.initialQuery.trim();
      const targetHitKey = ctx.hitKey ?? pendingHitRef.current ?? ctx.routeHit;
      recoveryRef.current = recoverableQuery
        ? { query: recoverableQuery, hitKey: targetHitKey }
        : null;
      initRef.current = "";
    }
    reset();
    setChunk(null);
  }, [searchDenied, reset]);

  const sourceMap = useMemo(() => buildSourceDisplayMap(sources), [sources]);
  const starters = useMemo(() => deriveStarters(pages), [pages]);

  const openEvidence = useCallback(
    (res: string) => {
      const id =
        resolveSourceReference(res, sourceMap).sourceId ??
        /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(res.split("#")[0] ?? "")?.[1];
      if (id)
        setChunk({ sourceId: id, highlightLines: parseEvidenceLineRange(res) });
    },
    [sourceMap],
  );

  const loadPreview = useCallback(
    async (hit: T.KbSearchResult, openMobile = false) => {
      if (searchDeniedRef.current) return;
      pAbort.current?.abort();
      const ctrl = new AbortController();
      pAbort.current = ctrl;
      const seq = ++pSeq.current;
      const hitKey = `${hit.page}#${hit.section}`;
      pendingHitRef.current = hitKey;
      setPreview((p) => ({
        ...p,
        hitKey,
        claimsOpen: false,
        mobileOpen: openMobile && !isDesktop ? true : p.mobileOpen,
        loading: !hit.untrusted && hit.kind !== "source_chunk",
        error: null,
        data:
          hit.kind === "source_chunk" || hit.untrusted
            ? {
                kbId: hit.kbId,
                page: hit.page,
                title: hit.title,
                sections: [
                  {
                    section: hit.section,
                    heading: hit.heading,
                    content: sanitizePlain(hit.content, sourceMap),
                  },
                ],
              }
            : p.data,
      }));
      if (hit.kind === "source_chunk" || hit.untrusted) return;
      try {
        const data = await api.readKbSections(config, {
          kbId: kb.id,
          page: hit.page,
          sections: [hit.section],
          includeProvenance: true,
          signal: ctrl.signal,
        });
        if (seq === pSeq.current && !searchDeniedRef.current)
          setPreview((p) => ({ ...p, loading: false, data }));
      } catch (err) {
        if (
          isAbort(err) ||
          ctrl.signal.aborted ||
          seq !== pSeq.current ||
          searchDeniedRef.current
        )
          return;
        if (isAccessDeniedError(err)) {
          setActionDenied(true);
          purgeKbCache(queryClient, config, kb.id);
          onKbAccessDenied?.();
          return;
        }
        setPreview((p) => ({
          ...p,
          loading: false,
          data: null,
          error: err instanceof Error ? err.message : "加载章节内容失败",
        }));
      }
    },
    [config, isDesktop, kb.id, sourceMap, queryClient, onKbAccessDenied],
  );

  const runSearch = useCallback(
    async (raw: string, opts?: Partial<SearchOptions>) => {
      if (searchDeniedRef.current) return;
      const trimmed = raw.trim();
      initRef.current = trimmed;
      if (!trimmed) {
        executedQueryRef.current = "";
        pendingHitRef.current = null;
        reset();
        onQueryExecuted("");
        return;
      }
      executedQueryRef.current = trimmed;
      pendingHitRef.current = opts?.hit ?? null;
      sAbort.current?.abort();
      pAbort.current?.abort();
      const ctrl = new AbortController();
      sAbort.current = ctrl;
      const seq = ++sSeq.current;
      const effMode = opts?.mode ?? searchMode;
      const effectiveTrust = opts?.trust ?? trust;
      const effIncludeRaw =
        effectiveTrust === "all" && (opts?.includeRaw ?? includeRaw);
      const effLimit = opts?.limit ?? limit;
      onQueryExecuted(trimmed, {
        mode: effMode,
        trust: effectiveTrust,
        includeRaw: effIncludeRaw,
        limit: effLimit,
        hit: opts?.hit,
      });
      pSeq.current++;
      setPreview(EMPTY_PREVIEW);
      setRecent((prev) => {
        const next = [
          trimmed,
          ...prev.filter((i) => i.toLowerCase() !== trimmed.toLowerCase()),
        ].slice(0, 6);
        saveRecent(historyKey, next);
        return next;
      });
      setSearch({
        ...EMPTY_SEARCH,
        searching: true,
        error: null,
        executedQuery: trimmed,
      });
      try {
        const res = await api.searchKb(config, {
          query: trimmed,
          mode: effMode,
          trust: effectiveTrust,
          expandHops: effMode === "graph" ? 1 : 0,
          includeRaw: effIncludeRaw,
          workspaceId: workspace?.id,
          kbId: kb.id,
          limit: effLimit,
          signal: ctrl.signal,
        });
        if (seq !== sSeq.current || searchDeniedRef.current) return;
        setSearch({
          executedQuery: trimmed,
          searching: false,
          results: res.results,
          total: res.total,
          expandHops: res.expandHops ?? (effMode === "graph" ? 1 : 0),
          epistemicAlerts: res.epistemicAlerts ?? [],
          error: null,
        });
        const preferredHit = opts?.hit ?? null;
        const exactIndex = preferredHit
          ? res.results.findIndex(
              (r) => `${r.page}#${r.section}` === preferredHit,
            )
          : 0;
        const fallbackIndex =
          preferredHit && exactIndex < 0
            ? res.results.findIndex(
                (r) =>
                  (r.heading && `${r.page}#${r.heading}` === preferredHit) ||
                  r.page === preferredHit,
              )
            : exactIndex;
        const index = fallbackIndex >= 0 ? fallbackIndex : 0;
        const first = res.results[index] ?? res.results[0];
        if (first) void loadPreview(first);
        if (index > 0)
          window.requestAnimationFrame(() =>
            listRef.current
              ?.querySelector(`[data-search-hit-index="${index}"]`)
              ?.scrollIntoView({ block: "nearest" }),
          );
      } catch (err) {
        if (
          isAbort(err) ||
          ctrl.signal.aborted ||
          seq !== sSeq.current ||
          searchDeniedRef.current
        )
          return;
        if (isAccessDeniedError(err)) {
          setActionDenied(true);
          purgeKbCache(queryClient, config, kb.id);
          onKbAccessDenied?.();
          return;
        }
        setSearch({
          ...EMPTY_SEARCH,
          executedQuery: trimmed,
          error: err instanceof Error ? err.message : "搜索请求失败",
        });
      }
    },
    [
      config,
      kb.id,
      workspace?.id,
      searchMode,
      trust,
      includeRaw,
      limit,
      loadPreview,
      onQueryExecuted,
      historyKey,
      reset,
      queryClient,
      onKbAccessDenied,
    ],
  );

  const execRef = useRef(runSearch);
  execRef.current = runSearch;
  useEffect(() => {
    if (searchDenied) return;
    const recovered = recoveryRef.current;
    if (recovered) {
      recoveryRef.current = null;
      if (recovered.query) {
        initRef.current = recovered.query;
        setQuery(recovered.query);
        void execRef.current(recovered.query, {
          ...options,
          hit: recovered.hitKey ?? options?.hit,
        });
        return;
      }
    }
    const t = initialQuery?.trim() ?? "";
    if (t === initRef.current) return;
    setQuery(t);
    void execRef.current(t, options);
  }, [kb.id, initialQuery, options, searchDenied]);

  const selectHit = useCallback(
    (hit: T.KbSearchResult, open = false) => {
      onQueryExecuted(search.executedQuery, {
        mode: searchMode,
        trust,
        includeRaw,
        limit,
        hit: `${hit.page}#${hit.section}`,
      });
      void loadPreview(hit, open);
    },
    [
      onQueryExecuted,
      search.executedQuery,
      searchMode,
      trust,
      includeRaw,
      limit,
      loadPreview,
    ],
  );

  const selIdx = useMemo(
    () =>
      search.results.findIndex(
        (r) => `${r.page}#${r.section}` === preview.hitKey,
      ),
    [search.results, preview.hitKey],
  );
  const selHit = selIdx >= 0 ? search.results[selIdx] : null;
  const originalId =
    selHit?.sourceId ?? (selHit && isRawPath(selHit.page) ? selHit.page : null);
  const docPath =
    selHit && !selHit.untrusted && selHit.kind !== "source_chunk"
      ? selHit.page.startsWith("faq/")
        ? selHit.sources?.[0]
        : selHit.page
      : undefined;

  useEffect(() => {
    if (!search.results.length) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.isComposing || el?.closest("nav")) return;
      if (
        el?.closest(
          "[role='listbox'],[role='menu'],[role='dialog'],[role='alertdialog']",
        ) ||
        document.querySelector(
          "[role='listbox'][data-open],[role='listbox'][data-state='open'],[role='dialog'][data-open],[role='dialog'][data-state='open']",
        )
      )
        return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (
          el?.closest(
            "input,textarea,select,[contenteditable='true'],[role='combobox']",
          )
        )
          return;
        e.preventDefault();
        const next =
          selIdx < 0
            ? 0
            : (selIdx +
                (e.key === "ArrowDown" ? 1 : -1) +
                search.results.length) %
              search.results.length;
        const hit = search.results[next];
        if (hit) {
          selectHit(hit);
          listRef.current
            ?.querySelector<HTMLElement>(`[data-search-hit-index="${next}"]`)
            ?.focus();
        }
      } else if (e.key === "Enter" && selHit && docPath) {
        const inter = Boolean(
          el?.closest(
            "button,a,input,textarea,select,[role='button'],[role='option'],[role='menuitem'],[contenteditable='true']",
          ),
        );
        if (
          e.metaKey ||
          e.ctrlKey ||
          !inter ||
          (isDesktop && el?.hasAttribute("data-search-hit-index"))
        ) {
          e.preventDefault();
          onOpenInWiki(
            docPath,
            docPath === selHit.page ? selHit.section : undefined,
          );
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    search.results,
    selIdx,
    selHit,
    docPath,
    selectHit,
    onOpenInWiki,
    isDesktop,
  ]);

  const setMode = (v: string, rerun: boolean) => {
    if (v !== "graph" && v !== "bm25" && v !== "exact") return;
    setSearchMode(v);
    if (rerun && query.trim()) void runSearch(query, { mode: v });
  };
  const toggleIncludeRaw = (checked: boolean, rerun: boolean) => {
    setIncludeRaw(checked);
    if (rerun && query.trim()) void runSearch(query, { includeRaw: checked });
  };
  const chooseTrust = (value: T.KbSearchTrust) => {
    setTrust(value);
    if (value !== "all") setIncludeRaw(false);
    if (search.executedQuery && query.trim())
      void runSearch(query, { trust: value });
  };
  const handleReindex = async () => {
    if (!canWrite || reindexing || searchDeniedRef.current) return;
    setReindexing(true);
    setReindexMsg(null);
    try {
      const r = await api.reindexKnowledgeBase(config, kb.id);
      setReindexMsg(
        `已重建 ${r.pageCount} 篇文档、${r.sectionCount} 个章节索引`,
      );
    } catch (err) {
      setReindexMsg(err instanceof Error ? err.message : "重建索引失败");
    } finally {
      setReindexing(false);
    }
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };
  const runQuick = (q: string) => {
    setQuery(q);
    void runSearch(q);
  };
  const clearAll = () => {
    setQuery("");
    void runSearch("");
    inputRef.current?.focus();
  };

  const resultsPane = (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle bg-surface-subtle/40 px-5 text-xs font-medium text-muted-foreground">
        <span>搜索结果</span>
        <span className="flex items-center gap-1.5 font-mono tabular-nums">
          {search.total !== null && (
            <span>
              {search.total > search.results.length
                ? `${search.results.length} / ${search.total} 条`
                : `${search.results.length} 条`}
            </span>
          )}
          {!search.searching &&
            search.expandHops !== null &&
            search.expandHops > 0 && (
              <span className="font-sans font-normal text-muted-foreground">
                · 含关联文档
              </span>
            )}
        </span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div ref={listRef} className="divide-y divide-border-subtle">
          {search.searching
            ? [0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-2 px-5 py-4">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-4/5" />
                </div>
              ))
            : search.results.map((hit, idx) => {
                const key = `${hit.page}#${hit.section}`;
                const active = key === preview.hitKey;
                const snippet = sanitizePlain(hit.content, sourceMap);
                const trust =
                  !hit.untrusted &&
                  hit.trustTier &&
                  hit.trustTier !== "unverified"
                    ? TRUST_META[hit.trustTier]
                    : null;
                const relations = [
                  ...new Set(hit.viaEdges?.map((edge) => EDGE_META[edge.type])),
                ];
                return (
                  <Button
                    key={key}
                    type="button"
                    variant="ghost"
                    data-search-hit-index={idx}
                    className={cn(
                      "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 rounded-none px-5 py-3.5 text-left font-normal whitespace-normal text-foreground hover:bg-surface-subtle hover:text-foreground active:scale-100 focus-visible:outline-offset-[-2px]",
                      active &&
                        "bg-accent/70 shadow-[inset_2px_0_0_var(--brand-blue)] hover:bg-accent/80",
                    )}
                    aria-pressed={active}
                    onClick={() => selectHit(hit, true)}
                  >
                    <div className="min-w-0">
                      <div className="flex items-baseline justify-between gap-2">
                        <div
                          className={cn(
                            "min-w-0 truncate text-[13.5px] font-semibold",
                            active
                              ? "text-accent-foreground"
                              : "text-foreground",
                          )}
                        >
                          {hit.title}
                        </div>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                          {hit.score.toFixed(2)}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[12px] font-normal text-muted-foreground">
                        {hit.page.startsWith("faq/")
                          ? "标准问答"
                          : hit.kind === "source_chunk"
                            ? hit.heading || "原始资料"
                            : hit.heading && hit.heading !== hit.title
                              ? hit.heading
                              : hit.page}
                      </div>
                    </div>
                    {(trust ||
                      hit.isStale ||
                      hit.untrusted ||
                      hit.status === "deprecated" ||
                      relations.length > 0) && (
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        {trust && (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 font-medium",
                              trust[1] === "success"
                                ? "text-ok"
                                : "text-accent-foreground",
                            )}
                          >
                            {trust[1] === "success" && (
                              <span
                                aria-hidden
                                className="size-1.5 rounded-full bg-ok-dot"
                              />
                            )}
                            {trust[0]}
                          </span>
                        )}
                        {hit.isStale && (
                          <span className="text-warn">需重新核验</span>
                        )}
                        {hit.status === "deprecated" && (
                          <span className="text-err">已弃用</span>
                        )}
                        {hit.untrusted && (
                          <span className="inline-flex items-center gap-1 text-warn">
                            <L.ShieldAlert size={12} aria-hidden />
                            原始资料，未经核验
                          </span>
                        )}
                        {relations.length > 0 && (
                          <span
                            className="inline-flex items-center gap-1 font-normal text-muted-foreground"
                            title={hit.viaEdges
                              ?.map(
                                (ed) => EDGE_META[ed.type] + " · " + ed.from,
                              )
                              .join("\n")}
                          >
                            <L.Network size={12} aria-hidden />
                            {relations.join(" · ")}
                          </span>
                        )}
                      </div>
                    )}
                    {snippet && (
                      <p className="m-0 line-clamp-2 text-[12.5px] font-normal leading-relaxed text-text-secondary">
                        {highlight(snippet, search.executedQuery)}
                      </p>
                    )}
                  </Button>
                );
              })}
        </div>
      </ScrollArea>
      {search.results.length > 0 && (
        <div className="hidden h-8 shrink-0 items-center justify-between border-t border-border-subtle bg-surface-subtle/40 px-5 text-xs text-muted-foreground min-[960px]:flex">
          <span>↑↓ 切换结果</span>
          {docPath && (
            <span>
              {/Mac/.test(navigator.platform) ? "⌘" : "Ctrl"} + Enter 打开文档
            </span>
          )}
        </div>
      )}
    </div>
  );

  const pData = preview.data;
  const isFaq = selHit ? selHit.page.startsWith("faq/") : false;
  const previewPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface">
      {selHit && (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface-subtle/40 px-6 max-[860px]:px-4">
            {isFaq ? (
              <Badge variant="secondary" className="shrink-0">
                标准问答
              </Badge>
            ) : (
              <span className="min-w-0 truncate font-mono text-[12px] text-muted-foreground">
                {selHit.page}
              </span>
            )}
            {originalId && (
              <Button
                size="xs"
                variant="outline"
                className="shrink-0 bg-surface"
                onClick={() =>
                  setChunk({ sourceId: originalId, highlightLines: null })
                }
              >
                <L.FileText size={12} aria-hidden />
                查看完整原文
              </Button>
            )}
            {docPath && (
              <Button
                size="xs"
                variant="outline"
                className="shrink-0 bg-surface"
                onClick={() =>
                  onOpenInWiki(
                    docPath,
                    docPath === selHit.page ? selHit.section : undefined,
                  )
                }
              >
                <L.ExternalLink size={12} aria-hidden />
                {docPath === selHit.page ? "在文档中打开" : "查看依据"}
              </Button>
            )}
          </div>
          <ScrollArea className="min-h-0 flex-1">
            <div className="px-7 py-6 max-[860px]:px-4">
              {preview.loading ? (
                <div className="mx-auto flex max-w-[72ch] flex-col gap-4">
                  {P_SKEL.map((c) => (
                    <Skeleton key={c} className={c} />
                  ))}
                </div>
              ) : preview.error ? (
                <P.PageState
                  title="未能加载章节"
                  description={preview.error}
                  retry={() => void loadPreview(selHit)}
                />
              ) : pData ? (
                <div className="mx-auto flex max-w-[72ch] flex-col gap-6">
                  <div className="border-b border-border-subtle pb-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="m-0 text-[18px] font-semibold tracking-normal text-foreground">
                        {pData.title ?? pData.page}
                        {!isFaq && selHit.heading ? ` · ${selHit.heading}` : ""}
                      </h2>
                      {!selHit.untrusted && selHit.trustTier && (
                        <Badge variant={TRUST_META[selHit.trustTier][1]}>
                          {TRUST_META[selHit.trustTier][0]}
                        </Badge>
                      )}
                      {selHit.isStale && (
                        <Badge variant="warning">已过期</Badge>
                      )}
                      {selHit.untrusted && (
                        <Badge variant="warning">
                          <L.ShieldAlert size={11} aria-hidden />
                          原始资料，未经核验
                        </Badge>
                      )}
                    </div>
                    {selHit.description && (
                      <p className="m-0 mt-1.5 text-[13.5px] leading-relaxed text-text-secondary">
                        {selHit.description}
                      </p>
                    )}
                    {pData.provenance &&
                      pData.provenance.sources.length > 0 && (
                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          <L.Link2
                            size={12}
                            className="text-muted-foreground"
                            aria-hidden
                          />
                          {pData.provenance.sources.map((src) => (
                            <EvidenceChip
                              key={`${src.id ?? ""}-${src.resource}`}
                              resource={src.resource}
                              label={src.label}
                              map={sourceMap}
                              onOpen={openEvidence}
                            />
                          ))}
                        </div>
                      )}
                  </div>
                  <div className="flex flex-col gap-5">
                    {pData.sections.map((sec) => (
                      <div key={sec.section} className="flex flex-col gap-2">
                        {!isFaq && !/^\s*#{1,3}\s+/.test(sec.content) && (
                          <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
                            {sec.heading ?? sec.section}
                          </h3>
                        )}
                        {selHit.untrusted || selHit.kind === "source_chunk" ? (
                          <p className="m-0 text-[14px] leading-relaxed break-words whitespace-pre-wrap text-foreground">
                            {sec.content}
                          </p>
                        ) : (
                          <MarkdownPreview
                            markdown={sec.content}
                            currentPath={pData.page}
                            sourceMap={sourceMap}
                            sources={pData.provenance?.sources}
                            onOpenSource={openEvidence}
                            compact
                            onNavigateWiki={onOpenInWiki}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                  {pData.provenance && pData.provenance.claims.length > 0 && (
                    <div className="border-t border-border-subtle pt-5">
                      <Col.Collapsible
                        open={preview.claimsOpen}
                        onOpenChange={(claimsOpen) =>
                          setPreview((p) => ({ ...p, claimsOpen }))
                        }
                        className="rounded-[10px] border border-border-subtle bg-surface-subtle/50"
                      >
                        <Col.CollapsibleTrigger className="px-3 py-2 text-[12.5px] font-medium text-text-secondary">
                          <L.ChevronRight
                            size={13}
                            className={cn(
                              "shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                              preview.claimsOpen && "rotate-90",
                            )}
                            aria-hidden
                          />
                          <span>
                            引用依据 ({pData.provenance.claims.length})
                          </span>
                        </Col.CollapsibleTrigger>
                        <Col.CollapsiblePanel className="px-3.5 py-1">
                          <div className="divide-y divide-border-subtle">
                            {pData.provenance.claims.map((c) => (
                              <div
                                key={c.id}
                                className="flex flex-col gap-1.5 py-2.5"
                              >
                                <p className="m-0 text-[12.5px] leading-relaxed text-foreground">
                                  {sanitizePlain(
                                    c.statement || "关联引用依据",
                                    sourceMap,
                                  )}
                                </p>
                                {c.evidence.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {c.evidence.map((ev) => (
                                      <EvidenceChip
                                        key={`${ev.resource}-${ev.version}`}
                                        resource={ev.resource}
                                        map={sourceMap}
                                        onOpen={openEvidence}
                                        tip
                                      />
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </Col.CollapsiblePanel>
                      </Col.Collapsible>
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

  const hasSearch = search.executedQuery.length > 0;
  const rawToggle = (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-text-secondary select-none">
      <Switch
        size="sm"
        disabled={trust !== "all"}
        checked={includeRaw}
        onCheckedChange={(checked) =>
          toggleIncludeRaw(Boolean(checked), hasSearch)
        }
        aria-label="含原始资料"
      />
      <span>含原始资料</span>
    </label>
  );

  if (searchDenied) {
    return (
      <P.PageShell>
        <P.PageHeader
          icon={<L.Search size={16} />}
          title="全文检索"
          meta={kb.name}
        />
        <P.PageState
          title="没有访问权限"
          description="当前账号没有查看此知识库内容的权限，请联系工作区管理员或重试。"
          retry={() => {
            setActionDenied(false);
            lastQueryDeniedSigRef.current = "";
            onRetryKbAccess?.();
            void recoverKbCache(queryClient, config, kb.id);
            void Promise.all([
              pagesQuery.refetch({ cancelRefetch: false }),
              sourcesQuery.refetch({ cancelRefetch: false }),
            ]);
          }}
        />
      </P.PageShell>
    );
  }

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.Search size={16} />}
        title="全文检索"
        count={
          hasSearch && search.total !== null
            ? `${search.total} 条结果`
            : undefined
        }
        meta={kb.name}
        actions={
          <div className="flex items-center gap-2">
            {reindexMsg && (
              <span className="hidden text-[12px] text-muted-foreground md:inline">
                {reindexMsg}
              </span>
            )}
            {canWrite && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={reindexing}
                onClick={() => void handleReindex()}
              >
                <L.RefreshCw
                  size={12}
                  className={cn(reindexing && "animate-spin")}
                  aria-hidden
                />
                {reindexing ? "重建中…" : "重建索引"}
              </Button>
            )}
          </div>
        }
      />

      <div className="@container/search shrink-0 border-b border-border-subtle bg-surface px-6 py-3.5 max-[860px]:px-4">
        <div className="flex items-center gap-3 @max-[885px]/search:flex-col @max-[885px]/search:items-stretch @max-[885px]/search:gap-2.5">
          <form className="flex min-w-0 flex-1 gap-2" onSubmit={onSubmit}>
            <InputGroup className="h-10 min-w-0 flex-1 rounded-[10px] bg-surface px-3">
              <L.Search
                size={16}
                className="shrink-0 text-muted-foreground"
                aria-hidden
              />
              <Input
                ref={inputRef}
                aria-label="搜索知识库文档"
                className="text-sm"
                placeholder={
                  includeRaw ? "搜索文档、章节和原始资料" : "搜索文档和章节"
                }
                value={query}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") clearAll();
                  if (e.key === "ArrowDown" && search.results.length) {
                    e.preventDefault();
                    e.stopPropagation();
                    listRef.current
                      ?.querySelector<HTMLButtonElement>(
                        `[data-search-hit-index="${Math.max(selIdx, 0)}"]`,
                      )
                      ?.focus();
                  }
                }}
                onValueChange={(value) => {
                  if (!value.trim() && search.executedQuery) clearAll();
                  else setQuery(value);
                }}
              />
              <InputClear aria-label="清空搜索输入" onClick={clearAll}>
                <L.X size={14} aria-hidden />
              </InputClear>
            </InputGroup>
            <Button
              type="submit"
              className="h-10 rounded-[10px] px-4 text-sm"
              disabled={search.searching || !query.trim()}
            >
              {search.searching ? (
                <L.Loader2
                  size={15}
                  className="animate-spin"
                  aria-label="搜索中"
                />
              ) : (
                "搜索"
              )}
            </Button>
          </form>
          <div className="flex flex-wrap items-center gap-2 @max-[450px]/search:grid @max-[450px]/search:grid-cols-2 @max-[450px]/search:gap-1.5 @max-[450px]/search:[&>button]:w-full">
            {rawToggle}
            <SearchTrustPicker value={trust} onChange={chooseTrust} />
            <MiniSelect
              aria="匹配模式"
              items={MODES}
              val={searchMode}
              cls="h-8 w-[110px] max-[410px]:w-[100px] bg-surface text-[12.5px]"
              set={(v) => setMode(v, hasSearch)}
            />
            <MiniSelect
              aria="结果数量"
              items={LIMITS}
              val={String(limit)}
              cls="h-8 w-[76px] max-[410px]:w-[68px] bg-surface text-[12.5px]"
              set={(v) => {
                const n = Number(v);
                if (n === 5 || n === 10 || n === 20) {
                  setLimit(n);
                  if (hasSearch && query.trim())
                    void runSearch(query, { limit: n });
                }
              }}
            />
          </div>
        </div>
        <SearchTrustHint value={trust} />
      </div>

      {hasSearch && !search.searching && search.epistemicAlerts.length > 0 && (
        <details
          key={search.executedQuery}
          className="group shrink-0 border-b border-warn-border bg-warn-bg px-6 text-[13px] text-warn max-[860px]:px-4"
        >
          <summary className="flex cursor-pointer list-none items-center gap-2 py-2.5 font-medium">
            <L.AlertTriangle size={14} aria-hidden />
            {search.epistemicAlerts.length} 处文档冲突或替代关系
            <L.ChevronDown
              size={14}
              className="group-open:rotate-180"
              aria-hidden
            />
          </summary>
          <div className="flex max-h-[23vh] flex-col gap-2 overflow-y-auto pb-3">
            {search.epistemicAlerts.map((al) => (
              <div
                key={[al.type, al.source, al.related].join("#")}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
              >
                <button
                  type="button"
                  title={al.source}
                  className="cursor-pointer text-left font-medium text-accent-foreground hover:underline"
                  onClick={() => onOpenInWiki(al.source)}
                >
                  {pages.find((pg) => pg.path === al.source)?.title ??
                    al.source.split("/").at(-1)?.replace(/\.md$/i, "")}
                </button>
                <span>
                  {al.type === "contradicts"
                    ? "与此文档有冲突"
                    : al.direction === "inbound"
                      ? "已被以下文档替代"
                      : "替代了"}
                </span>
                <button
                  type="button"
                  title={al.related}
                  className="cursor-pointer text-left font-medium text-accent-foreground hover:underline"
                  onClick={() => onOpenInWiki(al.related)}
                >
                  {al.relatedTitle || al.related}
                </button>
                {al.relatedStatus === "deprecated" && (
                  <span className="text-xs">已弃用</span>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden bg-surface">
        {search.error ? (
          <P.PageState
            title="未能完成检索"
            description={search.error}
            retry={() => void runSearch(search.executedQuery)}
          />
        ) : !hasSearch ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-surface">
            <div className="mx-auto flex w-full max-w-[708px] flex-col gap-7 px-6 py-10 max-[640px]:px-4 max-[640px]:py-6">
              <div className="flex items-center gap-3 border-b border-border-subtle pb-5">
                <LibraryMark mode={kb.mode} size={40} />
                <div className="min-w-0">
                  <h2 className="m-0 truncate text-[18px] font-semibold tracking-normal text-foreground">
                    {kb.name}
                  </h2>
                  <p className="m-0 mt-1 text-[13px] leading-relaxed text-muted-foreground">
                    {searchMode === "exact"
                      ? "按原文连续匹配，适合查编号、接口名和固定表述。"
                      : searchMode === "bm25"
                        ? "按关键词相关度排序，适合找包含多个关键词的章节。"
                        : "先查找相关章节，再沿文档链接寻找关联内容。"}
                  </p>
                </div>
              </div>
              {starters.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-[12px] font-medium text-muted-foreground">
                    从当前库的文档标题开始
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {starters.map((s) => (
                      <Button
                        key={s}
                        variant="outline"
                        size="xs"
                        className="h-auto max-w-full justify-start rounded-[8px] border-border bg-surface px-3 py-2 text-left text-[13px] font-normal whitespace-normal text-foreground hover:border-accent-border hover:bg-accent hover:text-accent-foreground"
                        onClick={() => runQuick(s)}
                      >
                        <L.Search size={13} aria-hidden />
                        <span className="wrap-anywhere">{s}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {recent.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-border-subtle pt-5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
                      <L.Clock size={12} aria-hidden />
                      最近搜索
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-5 px-1.5 text-xs text-muted-foreground"
                      onClick={() => {
                        setRecent([]);
                        saveRecent(historyKey, []);
                      }}
                    >
                      清空
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recent.map((item) => (
                      <Button
                        key={item}
                        variant="ghost"
                        size="xs"
                        className="h-8 max-w-full rounded-[6px] border border-border bg-surface-subtle px-2.5 text-[12px] font-normal text-text-secondary hover:border-accent-border hover:bg-accent hover:text-accent-foreground"
                        onClick={() => runQuick(item)}
                      >
                        <span className="truncate">{item}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : !search.searching && search.results.length === 0 ? (
          <P.PageState
            icon={<L.Search size={20} />}
            title="没有匹配的内容"
            description={
              <span className="wrap-anywhere">
                「{search.executedQuery}」在当前搜索范围内没有结果。
              </span>
            }
          >
            {trust !== "all" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => chooseTrust("all")}
              >
                恢复默认范围
              </Button>
            )}
            {!includeRaw && trust === "all" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => toggleIncludeRaw(true, true)}
              >
                同时搜索原始资料
              </Button>
            )}
            {searchMode !== "graph" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setMode("graph", true)}
              >
                改用图谱增强
              </Button>
            )}
            <KnowledgeRequestButton
              config={config}
              kbs={[kb]}
              initial={search.executedQuery}
              onNotify={onNotify}
              onCreated={onRequested}
            />
            <Button variant="ghost" size="sm" onClick={clearAll}>
              清空搜索
            </Button>
          </P.PageState>
        ) : isDesktop ? (
          <R.ResizablePanelGroup
            orientation="horizontal"
            className="min-h-0 flex-1"
          >
            <R.ResizablePanel
              id="search-results"
              defaultSize="40%"
              minSize="28%"
              maxSize="56%"
            >
              {resultsPane}
            </R.ResizablePanel>
            <R.ResizableHandle aria-label="调整检索结果与预览面板宽度" />
            <R.ResizablePanel id="search-preview" minSize="44%">
              {previewPane}
            </R.ResizablePanel>
          </R.ResizablePanelGroup>
        ) : (
          <div className="min-h-0 min-w-0 flex-1">{resultsPane}</div>
        )}
      </div>

      {!isDesktop && (
        <Sh.Sheet
          open={preview.mobileOpen}
          onOpenChange={(mobileOpen) =>
            setPreview((p) => ({ ...p, mobileOpen }))
          }
        >
          <Sh.SheetContent
            side="right"
            showCloseButton={false}
            className="w-full max-w-[92vw] gap-0 p-0"
          >
            <Sh.SheetHeader className="sr-only">
              <Sh.SheetTitle>{selHit?.title ?? "文档章节预览"}</Sh.SheetTitle>
              <Sh.SheetDescription>
                查看匹配章节的文档内容与引用依据
              </Sh.SheetDescription>
            </Sh.SheetHeader>
            {previewPane}
          </Sh.SheetContent>
        </Sh.Sheet>
      )}

      <SourceChunkDrawer
        config={config}
        kbId={kb.id}
        sourceId={chunk?.sourceId ?? null}
        initialSource={
          chunk ? (sources.find((s) => s.id === chunk.sourceId) ?? null) : null
        }
        highlightLines={chunk?.highlightLines}
        onKbAccessDenied={onKbAccessDenied}
        onClose={() => setChunk(null)}
      />
    </P.PageShell>
  );
}
