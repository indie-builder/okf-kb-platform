import * as L from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import * as P from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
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
import { usePermissions } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import {
  buildSourceDisplayMap,
  resolveSourceReference,
  type SourceDisplayInfo,
} from "@/utils/markdown";

interface KbSearchLabViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  kb: T.KnowledgeBase;
  initialQuery?: string;
  modeSwitcher?: ReactNode;
  onQueryExecuted?: (query: string) => void;
  onOpenInWiki: (pagePath: string, section?: string) => void;
}

const MODES: Array<{ value: T.KbSearchMode; label: string }> = [
  { value: "graph", label: "图谱增强 (Graph)" },
  { value: "bm25", label: "多字段 BM25" },
  { value: "exact", label: "精确匹配 (Exact)" },
];
const TRUST_META: Record<
  T.OkfTrustTier,
  [string, "success" | "accent" | "secondary"]
> = {
  "human-reviewed": ["人工核验", "success"],
  "machine-confirmed": ["机器确认", "accent"],
  unverified: ["未核验", "secondary"],
};
const EDGE_META: Record<
  T.EpistemicEdgeType,
  [string, "warning" | "destructive" | "success" | "accent" | "secondary"]
> = {
  supersedes: ["SUPERSEDES", "warning"],
  contradicts: ["CONTRADICTS", "destructive"],
  corroborates: ["CORROBORATES", "success"],
  extends: ["EXTENDS", "accent"],
  complements: ["COMPLEMENTS", "accent"],
  links_to: ["LINKS_TO", "secondary"],
};
const LIMITS = ["5", "10", "20"].map((v) => ({ value: v, label: `${v} 条` }));
const STOP = new Set(
  "upload git url feishu lark notion github gitlab overview quickstart orientation docs code index readme okf markdown md json".split(
    " ",
  ),
);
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
    ...pages.filter((x) => x.path !== "quickstart.md" && x.path !== "index.md"),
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

function sanitizePlain(raw: string, map: Map<string, SourceDisplayInfo>) {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/<\/?untrusted-snippet[^>]*>/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/^---[\s\S]*?\n---\n*/m, "")
    .replace(/```[\s\S]*?```/g, (b) =>
      b.replace(/^```[^\n]*\n?/, "").replace(/```$/, ""),
    )
    .replace(/^\s*\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)*\s*\|?\s*$/gm, " ")
    .replace(/-{3,}/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(
      /doc:\/\/src[_ ]([a-zA-Z0-9_-]+)(?:[#\s]+(L?\d+(?:[-–]L?\d+)?))?/gi,
      (_m, id: string, r?: string) => {
        const res = resolveSourceReference(
          `doc://src_${id}${r ? `#${r}` : ""}`,
          map,
        );
        return res.detail ? `${res.name} · ${res.detail}` : res.name;
      },
    )
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function highlight(text: string, query: string): ReactNode {
  const terms = new Set<string>();
  for (const tok of query.trim().split(/\s+/).filter(Boolean)) {
    terms.add(tok);
    for (const run of tok.match(/[\u4e00-\u9fff]+/g) ?? []) {
      if (run.length >= 2) terms.add(run);
      for (let i = 0; i <= run.length - 2 && run.length >= 3; i += 1)
        terms.add(run.slice(i, i + 2));
    }
  }
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  if (!sorted.length) return text;
  const rx = new RegExp(
    `(${sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
    "gi",
  );
  const parts = text.split(rx);
  return parts.length === 1
    ? text
    : parts.map((p, i) =>
        i % 2 ? (
          <mark
            key={`${i}-${p}`}
            className="rounded bg-[#E6F0FF] px-0.5 font-medium text-[#1B5FD6]"
          >
            {p}
          </mark>
        ) : (
          p
        ),
      );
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
        className={click ? "text-[#3782FF]" : "text-[#6B7280]"}
        aria-hidden
      />
      <span className={click ? "font-medium" : "font-medium text-[#0F0F10]"}>
        {r.name}
      </span>
      {r.detail && (
        <span className="font-normal text-[#6B7280]">· {r.detail}</span>
      )}
    </>
  );
  return click ? (
    <button
      type="button"
      onClick={() => p.onOpen(p.resource)}
      title={p.tip ? `查看原文：${r.name}` : undefined}
      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] font-medium text-[#1B5FD6] transition-colors hover:border-[#b8d4ff] hover:bg-[#E6F0FF]/50"
    >
      {inner}
    </button>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] text-[#4B5563]">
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

const SearchBox = (p: {
  hero?: boolean;
  q: string;
  ph: string;
  off: boolean;
  set: (v: string) => void;
  clr: () => void;
  sub: (e: FormEvent) => void;
  extra?: ReactNode;
}) => (
  <form
    className={cn("flex items-center gap-2", !p.hero && "min-w-0 flex-1")}
    onSubmit={p.sub}
  >
    <InputGroup
      className={
        p.hero
          ? "h-11 min-w-0 flex-1 rounded-xl border-[#DCE0E5] bg-white px-3 shadow-[0_1px_2px_rgba(15,15,16,0.04)]"
          : "h-7 min-w-0 max-w-lg flex-1 bg-white"
      }
    >
      <L.Search
        size={p.hero ? 15 : 13}
        className="shrink-0 text-[#6B7280]"
        aria-hidden
      />
      <Input
        aria-label="搜索知识库文档"
        className={p.hero ? "h-10 text-[14px]" : "h-7 text-[12.5px]"}
        value={p.q}
        onValueChange={p.set}
        placeholder={p.ph}
      />
      <InputClear aria-label="清空搜索输入" onClick={p.clr}>
        <L.X size={p.hero ? 13 : 11} aria-hidden />
      </InputClear>
      <button
        type="submit"
        disabled={p.off}
        aria-label={p.hero ? "按回车搜索" : "执行搜索"}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center border border-[#EAECEF] bg-[#FAFAFB] px-1.5 font-mono text-[#6B7280] transition-colors hover:border-[#D1D5DB] hover:text-[#0F0F10] disabled:cursor-default disabled:opacity-45",
          p.hero
            ? "h-6 gap-1 rounded-md text-[11px]"
            : "mr-1 h-5 rounded text-[10.5px]",
        )}
      >
        <L.CornerDownLeft size={p.hero ? 11 : 10} aria-hidden />
      </button>
    </InputGroup>
    {p.extra}
  </form>
);

export function KbSearchLabView({
  config,
  workspace,
  kb,
  initialQuery,
  modeSwitcher,
  onQueryExecuted,
  onOpenInWiki,
}: KbSearchLabViewProps) {
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canWrite = hasPermission("page:write");
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 960px)").matches
      : true,
  );
  const [query, setQuery] = useState(() => initialQuery?.trim() ?? "");
  const [searchMode, setSearchMode] = useState<T.KbSearchMode>("graph");
  const [includeRaw, setIncludeRaw] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [reindexMsg, setReindexMsg] = useState<string | null>(null);
  const [limit, setLimit] = useState(10);
  const [search, setSearch] = useState(EMPTY_SEARCH);
  const [preview, setPreview] = useState(EMPTY_PREVIEW);
  const [pages, setPages] = useState<T.OkfPageSummary[]>([]);
  const [sources, setSources] = useState<T.DataSource[]>([]);
  const [recent, setRecent] = useState(() => loadRecent(kb.id));
  const [chunk, setChunk] = useState<{
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const sAbort = useRef<AbortController | null>(null);
  const pAbort = useRef<AbortController | null>(null);
  const sSeq = useRef(0);
  const pSeq = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const initRef = useRef("");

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
    let ok = true;
    reset();
    initRef.current = "";
    setQuery("");
    setRecent(loadRecent(kb.id));
    Promise.all([
      api.listPages(config, kb.id).catch((): T.OkfPageSummary[] => []),
      api.listSources(config, kb.id).catch((): T.DataSource[] => []),
    ])
      .then(([p, s]) => ok && (setPages(p), setSources(s)))
      .catch(() => undefined);
    return () => {
      ok = false;
      sAbort.current?.abort();
      pAbort.current?.abort();
    };
  }, [config, kb.id, reset]);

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
      pAbort.current?.abort();
      const ctrl = new AbortController();
      pAbort.current = ctrl;
      const seq = ++pSeq.current;
      setPreview((p) => ({
        ...p,
        hitKey: `${hit.page}#${hit.section}`,
        claimsOpen: false,
        mobileOpen: openMobile && !isDesktop ? true : p.mobileOpen,
        loading: hit.kind !== "source_chunk",
        error: null,
        data:
          hit.kind === "source_chunk"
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
      if (hit.kind === "source_chunk") return;
      try {
        const data = await api.readKbSections(config, {
          kbId: kb.id,
          page: hit.page,
          sections: [hit.section],
          includeProvenance: true,
          signal: ctrl.signal,
        });
        if (seq === pSeq.current)
          setPreview((p) => ({ ...p, loading: false, data }));
      } catch (err) {
        if (!isAbort(err) && seq === pSeq.current)
          setPreview((p) => ({
            ...p,
            loading: false,
            data: null,
            error: err instanceof Error ? err.message : "加载章节内容失败",
          }));
      }
    },
    [config, isDesktop, kb.id, sourceMap],
  );

  const runSearch = useCallback(
    async (
      raw: string,
      opts?: { mode?: T.KbSearchMode; limit?: number; includeRaw?: boolean },
    ) => {
      const trimmed = raw.trim();
      if (!trimmed) {
        reset();
        onQueryExecuted?.("");
        return;
      }
      onQueryExecuted?.(trimmed);
      sAbort.current?.abort();
      pAbort.current?.abort();
      const ctrl = new AbortController();
      sAbort.current = ctrl;
      const seq = ++sSeq.current;
      const effMode = opts?.mode ?? searchMode;
      const effIncludeRaw = opts?.includeRaw ?? includeRaw;
      setRecent((prev) => {
        const next = [
          trimmed,
          ...prev.filter((i) => i.toLowerCase() !== trimmed.toLowerCase()),
        ].slice(0, 6);
        saveRecent(kb.id, next);
        return next;
      });
      setSearch((s) => ({
        ...s,
        searching: true,
        error: null,
        executedQuery: trimmed,
      }));
      try {
        const res = await api.searchKb(config, {
          query: trimmed,
          mode: effMode,
          expandHops: effMode === "graph" ? 1 : 0,
          includeRaw: effIncludeRaw,
          workspaceId: workspace?.id,
          kbId: kb.id,
          limit: opts?.limit ?? limit,
          signal: ctrl.signal,
        });
        if (seq !== sSeq.current) return;
        setSearch({
          executedQuery: trimmed,
          searching: false,
          results: res.results,
          total: res.total,
          expandHops: res.expandHops ?? (effMode === "graph" ? 1 : 0),
          epistemicAlerts: res.epistemicAlerts ?? [],
          error: null,
        });
        if (res.results.length) void loadPreview(res.results[0], false);
        else setPreview((p) => ({ ...p, hitKey: null, data: null }));
      } catch (err) {
        if (isAbort(err) || seq !== sSeq.current) return;
        setSearch({
          ...EMPTY_SEARCH,
          executedQuery: trimmed,
          error: err instanceof Error ? err.message : "搜索请求失败",
        });
        setPreview((p) => ({ ...p, hitKey: null, data: null }));
      }
    },
    [
      config,
      kb.id,
      workspace?.id,
      searchMode,
      includeRaw,
      limit,
      loadPreview,
      onQueryExecuted,
      reset,
    ],
  );

  const execRef = useRef(runSearch);
  execRef.current = runSearch;
  useEffect(() => {
    const t = initialQuery?.trim() ?? "";
    if (!t || t === initRef.current) return;
    initRef.current = t;
    setQuery(t);
    void execRef.current(t);
  }, [kb.id, initialQuery]);

  const selIdx = useMemo(
    () =>
      search.results.findIndex(
        (r) => `${r.page}#${r.section}` === preview.hitKey,
      ),
    [search.results, preview.hitKey],
  );
  const selHit = selIdx >= 0 ? search.results[selIdx] : null;

  useEffect(() => {
    if (!search.results.length) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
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
          void loadPreview(hit, false);
          listRef.current
            ?.querySelector<HTMLElement>(`[data-search-hit-index="${next}"]`)
            ?.scrollIntoView({ block: "nearest" });
        }
      } else if (e.key === "Enter" && selHit) {
        const inter = Boolean(
          el?.closest(
            "button,a,input,textarea,select,[role='button'],[role='option'],[role='menuitem'],[contenteditable='true']",
          ),
        );
        if (e.metaKey || e.ctrlKey || !inter) {
          e.preventDefault();
          onOpenInWiki(selHit.page, selHit.section);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [search.results, selIdx, selHit, loadPreview, onOpenInWiki]);

  const setMode = (v: string, rerun: boolean) => {
    if (v !== "graph" && v !== "bm25" && v !== "exact") return;
    setSearchMode(v);
    if (rerun && query.trim()) void runSearch(query, { mode: v });
  };
  const toggleIncludeRaw = (checked: boolean, rerun: boolean) => {
    setIncludeRaw(checked);
    if (rerun && query.trim()) void runSearch(query, { includeRaw: checked });
  };
  const handleReindex = async () => {
    if (!canWrite || reindexing) return;
    setReindexing(true);
    setReindexMsg(null);
    try {
      const r = await api.reindexKnowledgeBase(config, kb.id);
      setReindexMsg(
        `已重建 ${r.pageCount} 篇文档、${r.sectionCount} 个章节索引`,
      );
    } catch (err) {
      setReindexMsg(err instanceof Error ? err.message : "重建 OKF 索引失败");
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
    reset();
  };

  const resultsPane = (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11.5px] font-medium text-[#6B7280]">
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
              <span className="font-sans font-normal text-[#6B7280]">
                · 图谱 {search.expandHops}-hop
              </span>
            )}
        </span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div ref={listRef} className="divide-y divide-[#ECEEF2]">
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
                const trust = hit.trustTier ? TRUST_META[hit.trustTier] : null;
                const edges = hit.viaEdges ?? [];
                const showBoost =
                  typeof hit.graphBoost === "number" && hit.graphBoost > 0;
                return (
                  <Button
                    key={key}
                    data-search-hit-index={idx}
                    variant="ghost"
                    className={cn(
                      "flex h-auto w-full flex-col items-stretch gap-1.5 rounded-none px-5 py-3.5 text-left whitespace-normal transition-colors duration-100 hover:bg-[#FAFAFB]",
                      active && "bg-[#E6F0FF]/45 hover:bg-[#E6F0FF]/60",
                    )}
                    onClick={() => void loadPreview(hit, true)}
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
                    {(trust ||
                      hit.isStale ||
                      hit.untrusted ||
                      showBoost ||
                      hit.graphExpanded ||
                      edges.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1">
                        {trust && (
                          <Badge
                            variant={trust[1]}
                            className="px-1.5 py-0 text-[10.5px]"
                          >
                            {trust[0]}
                          </Badge>
                        )}
                        {hit.isStale && (
                          <Badge
                            variant="warning"
                            className="px-1.5 py-0 text-[10.5px]"
                          >
                            已过期
                          </Badge>
                        )}
                        {hit.untrusted && (
                          <Badge
                            variant="warning"
                            className="px-1.5 py-0 text-[10.5px]"
                          >
                            <L.ShieldAlert size={10} aria-hidden />
                            原始资料（未核验）
                          </Badge>
                        )}
                        {(showBoost || hit.graphExpanded) && (
                          <Badge
                            variant="accent"
                            className="px-1.5 py-0 font-mono text-[10.5px] tabular-nums"
                          >
                            {showBoost
                              ? `图谱 +${hit.graphBoost?.toFixed(2)}`
                              : "图谱扩展"}
                          </Badge>
                        )}
                        {edges.map((ed, ei) => {
                          const [lbl, variant] = EDGE_META[ed.type];
                          return (
                            <Badge
                              key={`${ed.type}-${ed.from}-${ei}`}
                              variant={variant}
                              title={`${ed.direction === "inbound" ? "入边" : "出边"} ← ${ed.from}`}
                              className="px-1.5 py-0 font-mono text-[10px]"
                            >
                              {lbl}
                            </Badge>
                          );
                        })}
                      </div>
                    )}
                    {snippet && (
                      <p className="m-0 line-clamp-2 text-[12.5px] font-normal leading-relaxed text-[#4B5563]">
                        {highlight(snippet, search.executedQuery)}
                      </p>
                    )}
                  </Button>
                );
              })}
        </div>
      </ScrollArea>
      {search.results.length > 0 && (
        <div className="flex h-8 shrink-0 items-center justify-between border-t border-[#EAECEF] bg-[#FAFAFB] px-5 text-[11px] text-[#6B7280]">
          <span>↑↓ 切换结果</span>
          <span>⌘↵ 在文档中打开</span>
        </div>
      )}
    </div>
  );

  const pData = preview.data;
  const previewPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-white">
      {selHit && (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 max-[860px]:px-4">
            <span className="min-w-0 truncate font-mono text-[12px] text-[#6B7280]">
              {selHit.page}
            </span>
            <Button
              size="xs"
              variant="outline"
              className="shrink-0 bg-white"
              onClick={() => onOpenInWiki(selHit.page, selHit.section)}
            >
              <L.ExternalLink size={12} aria-hidden />
              在文档中打开
            </Button>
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
                <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
                  {preview.error}
                </div>
              ) : pData ? (
                <div className="mx-auto flex max-w-[72ch] flex-col gap-6">
                  <div className="border-b border-[#EAECEF] pb-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="m-0 text-[18px] font-bold tracking-[-0.02em] text-[#0F0F10]">
                        {pData.title ?? pData.page}
                        {selHit.heading ? ` · ${selHit.heading}` : ""}
                      </h2>
                      {selHit.trustTier && (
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
                          未编译原始资料（不可信数据）
                        </Badge>
                      )}
                    </div>
                    {selHit.description && (
                      <p className="m-0 mt-1.5 text-[13.5px] leading-relaxed text-[#4B5563]">
                        {selHit.description}
                      </p>
                    )}
                    {pData.provenance &&
                      pData.provenance.sources.length > 0 && (
                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          <L.Link2
                            size={12}
                            className="text-[#6B7280]"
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
                        {!/^\s*#{1,3}\s+/.test(sec.content) && (
                          <div className="text-[14px] font-semibold text-[#0F0F10]">
                            {sec.heading ?? sec.section}
                          </div>
                        )}
                        <MarkdownView
                          markdown={sec.content}
                          currentPath={pData.page}
                          sourceMap={sourceMap}
                          onOpenSource={openEvidence}
                          compact
                          onNavigateWiki={onOpenInWiki}
                        />
                      </div>
                    ))}
                  </div>
                  {pData.provenance && pData.provenance.claims.length > 0 && (
                    <div className="border-t border-[#EAECEF] pt-5">
                      <Col.Collapsible
                        open={preview.claimsOpen}
                        onOpenChange={(claimsOpen) =>
                          setPreview((p) => ({ ...p, claimsOpen }))
                        }
                        className="rounded-lg border border-[#EAECEF] bg-[#FAFAFB]"
                      >
                        <Col.CollapsibleTrigger className="px-3 py-2 text-[12.5px] font-medium text-[#4B5563]">
                          <L.ChevronRight
                            size={13}
                            className={cn(
                              "shrink-0 text-[#6B7280] transition-transform duration-150",
                              preview.claimsOpen && "rotate-90",
                            )}
                            aria-hidden
                          />
                          <span>
                            引用依据 ({pData.provenance.claims.length})
                          </span>
                        </Col.CollapsibleTrigger>
                        <Col.CollapsiblePanel className="px-3.5 py-1">
                          <div className="divide-y divide-[#ECEEF2]">
                            {pData.provenance.claims.map((c) => (
                              <div
                                key={c.id}
                                className="flex flex-col gap-1.5 py-2.5"
                              >
                                <p className="m-0 text-[12.5px] leading-relaxed text-[#0F0F10]">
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
  const rawToggle = (rerun: boolean) => (
    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-[#4B5563] select-none">
      <Switch
        size="sm"
        checked={includeRaw}
        onCheckedChange={(checked) => toggleIncludeRaw(Boolean(checked), rerun)}
        aria-label="包含未编译原始资料"
      />
      <span>包含未编译原始资料</span>
    </label>
  );

  return (
    <P.PageShell>
      <P.PageHeader
        icon={modeSwitcher ? <L.BookOpen size={16} /> : <L.Search size={16} />}
        title={modeSwitcher ? "知识文档" : "搜索"}
        count={
          !modeSwitcher && search.total !== null
            ? `${search.total} 条`
            : undefined
        }
        meta={
          <>
            {modeSwitcher}
            {hasSearch && search.total !== null ? (
              <span className="shrink-0 rounded-full bg-[#F3F4F6] px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-[#6B7280]">
                {search.total} 条结果
              </span>
            ) : !modeSwitcher ? (
              <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
            ) : null}
          </>
        }
        actions={
          <div className="flex items-center gap-2">
            {reindexMsg && (
              <span className="hidden text-[12px] text-[#6B7280] md:inline">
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
                {reindexing ? "重建中…" : "重建 OKF 索引"}
              </Button>
            )}
            {modeSwitcher && (
              <span className="hidden max-[640px]:inline-flex">
                {modeSwitcher}
              </span>
            )}
          </div>
        }
      />

      {hasSearch && (
        <P.PageToolbar
          left={
            <SearchBox
              q={query}
              ph={`搜索「${kb.name}」中的文档...`}
              off={search.searching || !query.trim()}
              set={(v) => {
                setQuery(v);
                if (!v.trim()) reset();
              }}
              clr={clearAll}
              sub={onSubmit}
            />
          }
          right={
            <div className="flex flex-wrap items-center gap-2.5">
              {rawToggle(true)}
              <MiniSelect
                aria="匹配模式"
                items={MODES}
                val={searchMode}
                cls="h-7 w-[144px] bg-white text-[12.5px]"
                set={(v) => setMode(v, true)}
              />
              <MiniSelect
                aria="结果数量"
                items={LIMITS}
                val={String(limit)}
                cls="h-7 w-[82px] bg-white text-[12.5px]"
                set={(v) => {
                  const n = Number(v);
                  if (n === 5 || n === 10 || n === 20) {
                    setLimit(n);
                    if (query.trim()) void runSearch(query, { limit: n });
                  }
                }}
              />
            </div>
          }
        />
      )}

      {hasSearch && !search.searching && search.epistemicAlerts.length > 0 && (
        <div
          role="status"
          className="shrink-0 border-b border-[#FCD99B] bg-[#FFF7E6] px-6 py-2.5 text-[12.5px] text-[#9A4A00] max-[860px]:px-4"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <L.AlertTriangle size={13} className="shrink-0" aria-hidden />
            <span>
              认识论告警：检测到 {search.epistemicAlerts.length}{" "}
              项文档替代或冲突关系
            </span>
          </div>
          <div className="mt-1.5 flex flex-col gap-1">
            {search.epistemicAlerts.map((al, i) => (
              <div
                key={`${al.type}-${al.source}-${al.related}-${i}`}
                className="flex flex-wrap items-center gap-1.5 text-[12px]"
              >
                <Badge
                  variant={
                    al.type === "contradicts" ? "destructive" : "warning"
                  }
                  className="px-1.5 py-0 font-mono text-[10px]"
                >
                  {al.type === "contradicts" ? "CONTRADICTS" : "SUPERSEDES"}
                </Badge>
                <button
                  type="button"
                  onClick={() => onOpenInWiki(al.source)}
                  className="cursor-pointer font-mono text-[11.5px] font-medium text-[#1B5FD6] hover:underline"
                >
                  {al.source}
                </button>
                <span className="text-[#9A4A00]">
                  {al.type === "contradicts"
                    ? "与以下文档存在冲突："
                    : "关联替代文档："}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenInWiki(al.related)}
                  className="cursor-pointer font-medium text-[#1B5FD6] hover:underline"
                >
                  {al.relatedTitle
                    ? `${al.relatedTitle} (${al.related})`
                    : al.related}
                </button>
                {al.relatedStatus && (
                  <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10.5px] text-[#6B7280]">
                    {al.relatedStatus}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {search.error && (
        <div className="shrink-0 border-b border-[#FECDCA] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]">
          {search.error}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
        {!hasSearch ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-white">
            <div className="mx-auto flex w-full max-w-[600px] flex-col gap-6 px-6 pt-[12vh] pb-16 max-[640px]:pt-12">
              <div className="flex flex-col gap-1 text-center">
                <h2 className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-[#0F0F10]">
                  搜索知识库文档
                </h2>
                <p className="m-0 text-[13px] text-[#6B7280]">
                  在「{kb.name}」中按多字段 BM25 与 1-hop
                  知识图谱查找文档与原文依据
                </p>
              </div>
              <SearchBox
                hero
                q={query}
                ph="输入关键词，按 Enter 搜索..."
                off={search.searching || !query.trim()}
                set={setQuery}
                clr={() => setQuery("")}
                sub={onSubmit}
                extra={
                  <MiniSelect
                    aria="匹配模式"
                    items={MODES}
                    val={searchMode}
                    cls="h-11 w-[144px] shrink-0 rounded-xl bg-white text-[12.5px]"
                    set={(v) => setMode(v, false)}
                  />
                }
              />
              <div className="-mt-3 flex items-center justify-between gap-2">
                {rawToggle(false)}
              </div>
              {starters.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-[12px] font-medium text-[#6B7280]">
                    快捷搜索
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {starters.map((s) => (
                      <Button
                        key={s}
                        variant="outline"
                        size="xs"
                        className="h-7 rounded-lg border-[#EAECEF] bg-[#FAFAFB] px-2.5 text-[12.5px] font-normal text-[#0F0F10] hover:border-[#3782FF]/50 hover:bg-[#E6F0FF]/45 hover:text-[#1B5FD6]"
                        onClick={() => runQuick(s)}
                      >
                        {s}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {recent.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-[#EAECEF] pt-5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#6B7280]">
                      <L.Clock size={12} aria-hidden />
                      最近搜索
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-5 px-1.5 text-[11.5px] text-[#6B7280]"
                      onClick={() => {
                        setRecent([]);
                        saveRecent(kb.id, []);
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
                        className="h-7 rounded-md bg-[#F3F4F6] px-2.5 text-[12px] font-normal text-[#4B5563] hover:bg-[#E6F0FF] hover:text-[#1B5FD6]"
                        onClick={() => runQuick(item)}
                      >
                        {item}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : !search.searching && search.results.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
            <L.Search size={22} className="text-[#9CA3AF]" aria-hidden />
            <div className="text-[14px] font-semibold text-[#0F0F10]">
              未找到与「{search.executedQuery}」相关的文档
            </div>
            <p className="m-0 text-[12.5px] text-[#6B7280]">
              尝试更换更简洁的关键词，或切换为「图谱增强 (Graph)」重新搜索
            </p>
            <Button
              variant="outline"
              size="xs"
              className="mt-1"
              onClick={clearAll}
            >
              清空搜索
            </Button>
          </div>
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
            <R.ResizableHandle />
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
        onClose={() => setChunk(null)}
      />
    </P.PageShell>
  );
}
