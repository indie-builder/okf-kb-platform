import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { ApiClientError, getApiConnectionScope } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as Dr from "@/components/ui/drawer";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as Pg from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import {
  isTerminalAccessError,
  pageContentQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
  sourceChunksQuery,
  sourceContentQuery,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import {
  formatCompactCharCount,
  isRawPath,
  localizeSourceStatus,
} from "@/utils/markdown";

export interface SourceChunkHighlight {
  from: number;
  to: number;
}

interface SourceChunkDrawerProps {
  config: T.ApiConfig;
  kbId: string;
  sourceId: string | null;
  initialSource?: T.DataSource | null;
  highlightLines?: SourceChunkHighlight | null;
  relatedPages?: T.OkfPageSummary[];
  onOpenPage?: (path: string) => void;
  onKbAccessDenied?: () => void;
  onClose: () => void;
}

const isAccessDeniedError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

const ic = (
  I: ComponentType<{ size?: number; className?: string }>,
  size = 12,
  className?: string,
) => <I size={size} className={className} aria-hidden />;

const BLUE = "bg-accent ring-accent-border|text-accent-foreground";
const DARK = "bg-surface-muted ring-border|text-text-secondary";
const mkFmt = (label: string, pair: string) => {
  const [bg, text] = pair.split("|");
  return { label, bg, text };
};
const TYPE_FMT: Record<string, [string, string]> = {
  url: ["WEB", BLUE],
  git: ["GIT", DARK],
  feishu: ["飞书", BLUE],
  notion: ["DOC", DARK],
};
const FILE_FMT: Array<[RegExp, string, string, string]> = [
  [/\.pdf$/, "pdf", "PDF", "bg-err-bg ring-err-border|text-err"],
  [/\.docx?$/, "docx", "DOC", BLUE],
  [/\.(xlsx?|csv)$/, "xlsx", "XLS", "bg-ok-bg ring-ok-border|text-ok"],
  [/\.pptx$/, "pptx", "PPT", "bg-warn-bg ring-warn-border|text-warn"],
  [/\.mdx?$/, "markdown", "MD", BLUE],
  [/\.(ts|tsx|js|jsx|py|go|rs|java|sql|json|ya?ml)$/, "", "CODE", DARK],
];
const PARSERS: Record<string, string> = {
  markdown: "Markdown 解析",
  pdf: "PDF 解析",
  docx: "Word 解析",
  xlsx: "Excel 解析",
  pptx: "PPT 解析",
  html: "网页正文解析",
  web: "网页正文解析",
  "inline-fallback": "文本解析",
  fallback: "文本解析",
  text: "文本解析",
  plain: "文本解析",
  txt: "文本解析",
};

export const getSourceFilename = (src: T.DataSource) => {
  const f = src.metadata?.filename ?? src.config?.filename;
  return typeof f === "string" && f ? f : undefined;
};

export function formatSourceSubtitle(src: T.DataSource): string | null {
  const fn = getSourceFilename(src);
  if (fn) return fn;
  if (!src.uri || src.uri.startsWith("doc://")) return null;
  if (!/^https?:\/\//i.test(src.uri)) return src.uri;
  try {
    const u = new URL(src.uri);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return src.uri;
  }
}

export function getSourceFormatMeta(src: T.DataSource) {
  const tf = TYPE_FMT[src.type];
  if (tf) return mkFmt(tf[0], tf[1]);
  const name = (getSourceFilename(src) ?? src.name).toLowerCase();
  const p =
    typeof src.metadata?.parser === "string"
      ? src.metadata.parser.toLowerCase()
      : "";
  const hit = FILE_FMT.find(([re, mp]) => re.test(name) || (mp && mp === p));
  return hit
    ? mkFmt(hit[2], hit[3])
    : mkFmt("TXT", "bg-surface-muted ring-border|text-text-secondary");
}

export const getNumericMeta = (src: T.DataSource, key: string) => {
  const v = src.metadata?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
};

function chunkLoc(chunk: T.SourceChunkItem): string | null {
  const m = chunk.metadata;
  const l = m?.loc?.lines;
  if (l && typeof l.from === "number" && typeof l.to === "number")
    return l.from === l.to ? `L${l.from}` : `L${l.from}–L${l.to}`;
  const pg = m?.pageNumber ?? m?.loc?.pageNumber;
  if (typeof pg === "number" && pg > 0) return `第 ${pg} 页`;
  const h = m?.heading ?? m?.loc?.heading;
  return typeof h === "string" && h.trim() ? h.trim() : null;
}

const overlaps = (c: T.SourceChunkItem, r?: SourceChunkHighlight | null) => {
  const l = c.metadata?.loc?.lines;
  return Boolean(r && l && l.from <= r.to && l.to >= r.from);
};

export function parseEvidenceLineRange(
  resource: string,
): SourceChunkHighlight | null {
  const i = resource.indexOf("#");
  const m = i >= 0 ? /^L(\d+)(?:-L(\d+))?$/i.exec(resource.slice(i + 1)) : null;
  if (!m) return null;
  const from = Number(m[1]);
  return { from, to: m[2] ? Number(m[2]) : from };
}

function highlightText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const low = text.toLowerCase();
  const lq = q.toLowerCase();
  const out: ReactNode[] = [];
  let pos = 0;
  for (let i = low.indexOf(lq); i !== -1; i = low.indexOf(lq, pos)) {
    if (i > pos) out.push(text.slice(pos, i));
    out.push(
      <mark
        key={i}
        className="rounded-[4px] bg-accent px-0.5 text-accent-foreground ring-1 ring-inset ring-accent-border/75"
      >
        {text.slice(i, i + q.length)}
      </mark>,
    );
    pos = i + q.length;
  }
  return out.length
    ? pos < text.length
      ? [...out, text.slice(pos)]
      : out
    : text;
}

function pageWindow(cur: number, total: number) {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);
  const s = Math.max(2, cur - 1);
  const e = Math.min(total - 1, cur + 1);
  return [
    1,
    ...(s > 2 ? (["ellipsis"] as const) : []),
    ...Array.from({ length: e - s + 1 }, (_, i) => s + i),
    ...(e < total - 1 ? (["ellipsis"] as const) : []),
    total,
  ];
}

const lineTag = (r: SourceChunkHighlight) =>
  `L${r.from}${r.to !== r.from ? `-L${r.to}` : ""}`;

const CODE_CLS =
  "rounded-[10px] bg-surface-subtle/80 px-3.5 py-3 font-mono text-[12px] leading-[1.65] text-foreground ring-1 ring-inset ring-border-subtle";
const HL_CLS =
  "bg-accent/70 text-foreground shadow-[inset_3px_0_0_var(--brand-blue),inset_0_-1px_0_var(--accent-border)]";
const CP_BTN =
  "size-6 rounded-[6px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground";

const EMPTY_UI_STATE: {
  scope: string | null;
  showChunks: boolean;
  input: string;
  applied: string;
  page: number;
} = {
  scope: null,
  showChunks: false,
  input: "",
  applied: "",
  page: 1,
};

export function SourceChunkDrawer(p: SourceChunkDrawerProps) {
  const {
    config,
    kbId,
    sourceId,
    initialSource,
    highlightLines,
    onKbAccessDenied,
    onClose,
  } = p;
  const queryClient = useQueryClient();
  const onKbAccessDeniedRef = useRef(onKbAccessDenied);
  onKbAccessDeniedRef.current = onKbAccessDenied;

  const isOpen = sourceId !== null;
  const activeSourceId = sourceId ?? "";
  const raw = Boolean(sourceId && isRawPath(sourceId));
  const scope = isOpen
    ? `${getApiConnectionScope(config)}:${kbId}:${activeSourceId}`
    : null;

  const [uiState, setUiState] = useState(EMPTY_UI_STATE);
  const [blockedScope, setBlockedScope] = useState<{
    scope: string;
    message: string;
    denied: boolean;
  } | null>(null);
  const handledTerminalAtRef = useRef<Map<string, number>>(new Map());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const hlRef = useRef<HTMLElement | null>(null);
  const copyT = useRef<number | null>(null);
  const searchT = useRef<number | null>(null);
  const stopT = (r: { current: number | null }) => {
    if (r.current !== null) {
      window.clearTimeout(r.current);
      r.current = null;
    }
  };

  useEffect(() => {
    setBlockedScope((prev) => (prev && prev.scope !== scope ? null : prev));
    return () => stopT(searchT);
  }, [scope]);
  useEffect(() => () => stopT(copyT), []);
  useEffect(() => {
    if (isOpen) return;
    stopT(searchT);
    setBlockedScope(null);
    setUiState((s) => (s === EMPTY_UI_STATE ? s : EMPTY_UI_STATE));
  }, [isOpen]);

  const sameScope = isOpen && uiState.scope === scope;
  const showChunks = sameScope ? uiState.showChunks : false;
  const qState = sameScope
    ? { input: uiState.input, applied: uiState.applied, page: uiState.page }
    : { input: "", applied: "", page: 1 };
  const scopeBlockedState =
    scope && blockedScope?.scope === scope ? blockedScope : null;

  const rawPageQuery = useQuery({
    ...pageContentQuery(config, kbId, activeSourceId),
    enabled: isOpen && raw && !scopeBlockedState,
  });

  const contentQuery = useQuery({
    ...sourceContentQuery(config, kbId, activeSourceId),
    enabled: isOpen && !raw && !showChunks && !scopeBlockedState,
  });

  const chunksQuery = useQuery({
    ...sourceChunksQuery(config, kbId, activeSourceId, {
      page: qState.page,
      pageSize: 15,
      q: qState.applied || undefined,
    }),
    enabled: isOpen && !raw && showChunks && !scopeBlockedState,
  });

  const rawPageBlocked =
    isOpen &&
    raw &&
    !rawPageQuery.isFetching &&
    rawPageQuery.isError &&
    isTerminalAccessError(rawPageQuery.error);
  const contentBlocked =
    isOpen &&
    !raw &&
    !showChunks &&
    !contentQuery.isFetching &&
    contentQuery.isError &&
    isTerminalAccessError(contentQuery.error);
  const chunksBlocked =
    isOpen &&
    !raw &&
    showChunks &&
    !chunksQuery.isFetching &&
    chunksQuery.isError &&
    isTerminalAccessError(chunksQuery.error);

  const terminalBlockedError = rawPageBlocked
    ? rawPageQuery.error
    : contentBlocked
      ? contentQuery.error
      : chunksBlocked
        ? chunksQuery.error
        : null;
  const terminalBlockedAt = rawPageBlocked
    ? rawPageQuery.errorUpdatedAt
    : contentBlocked
      ? contentQuery.errorUpdatedAt
      : chunksBlocked
        ? chunksQuery.errorUpdatedAt
        : 0;
  const terminalBlockedMessage =
    terminalBlockedError instanceof Error
      ? terminalBlockedError.message
      : "加载原文失败";
  const isScopeBlocked = Boolean(
    scope && (scopeBlockedState || terminalBlockedError),
  );

  useEffect(() => {
    if (!scope || !terminalBlockedError || terminalBlockedAt <= 0) return;
    const errorKey = `${scope}:${raw ? "raw" : showChunks ? "chunks" : "content"}`;
    if (terminalBlockedAt <= (handledTerminalAtRef.current.get(errorKey) ?? 0))
      return;
    handledTerminalAtRef.current.set(errorKey, terminalBlockedAt);
    const denied = isAccessDeniedError(terminalBlockedError);
    setBlockedScope((prev) =>
      prev?.scope === scope &&
      prev.message === terminalBlockedMessage &&
      prev.denied === denied
        ? prev
        : { scope, message: terminalBlockedMessage, denied },
    );
    if (denied) {
      purgeKbCache(queryClient, config, kbId);
      onKbAccessDeniedRef.current?.();
      return;
    }
    const pageContentKey = qk.pageContent(config, kbId, activeSourceId);
    const sourceContentKey = qk.sourceContent(config, kbId, activeSourceId);
    const sourceChunksKey = qk.sourceChunks(config, kbId, activeSourceId);
    const purgeScopeCache = () => {
      if (raw) purgeQueryData(queryClient, pageContentKey);
      purgeQueryData(queryClient, sourceContentKey);
      queryClient
        .getQueryCache()
        .findAll({ queryKey: sourceChunksKey })
        .forEach((query) =>
          query.setState({ data: undefined, dataUpdatedAt: 0 }),
        );
    };
    const cancelPromise = Promise.all([
      queryClient.cancelQueries({ queryKey: pageContentKey, exact: true }),
      queryClient.cancelQueries({ queryKey: sourceContentKey, exact: true }),
      queryClient.cancelQueries({ queryKey: sourceChunksKey }),
    ]);
    purgeScopeCache();
    void cancelPromise.then(purgeScopeCache);
  }, [
    scope,
    raw,
    showChunks,
    terminalBlockedError,
    terminalBlockedAt,
    terminalBlockedMessage,
    config,
    kbId,
    activeSourceId,
    queryClient,
  ]);

  const activeQuery = raw
    ? rawPageQuery
    : showChunks
      ? chunksQuery
      : contentQuery;
  const hasActiveData =
    isOpen && !isScopeBlocked && activeQuery.data !== undefined;

  const contentSource = !isScopeBlocked ? contentQuery.data?.source : undefined;
  const chunksSource = !isScopeBlocked ? chunksQuery.data?.source : undefined;
  const source =
    !isOpen || raw
      ? null
      : ((showChunks ? chunksSource : contentSource) ??
        contentSource ??
        chunksSource ??
        initialSource ??
        null);
  const title =
    isOpen && raw && !isScopeBlocked
      ? (rawPageQuery.data?.page.title ?? "")
      : "";
  const markdown =
    !isOpen || isScopeBlocked
      ? ""
      : raw
        ? (rawPageQuery.data?.page.markdown ?? "")
        : showChunks
          ? ""
          : (contentQuery.data?.markdown ?? "");
  const chunks =
    isOpen && !raw && showChunks && !isScopeBlocked
      ? (chunksQuery.data?.chunks ?? [])
      : [];
  const pagination =
    isOpen && !raw && showChunks && !isScopeBlocked
      ? (chunksQuery.data?.pagination ?? null)
      : null;
  const loading =
    isOpen &&
    !isScopeBlocked &&
    (activeQuery.isPending || (activeQuery.isFetching && !hasActiveData));
  const activeErrorMessage =
    activeQuery.error instanceof Error
      ? activeQuery.error.message
      : "加载原文失败";
  const error = !isOpen
    ? null
    : isScopeBlocked
      ? (scopeBlockedState?.message ?? terminalBlockedMessage)
      : activeQuery.isError && !activeQuery.isFetching && !hasActiveData
        ? activeErrorMessage
        : null;
  const refreshError =
    isOpen &&
    !isScopeBlocked &&
    activeQuery.isError &&
    !activeQuery.isFetching &&
    hasActiveData
      ? activeErrorMessage
      : null;

  const retryActiveQuery = () => {
    const shouldRecoverKb =
      Boolean(scopeBlockedState?.denied) ||
      isAccessDeniedError(terminalBlockedError);
    setBlockedScope(null);
    if (shouldRecoverKb) {
      void recoverKbCache(queryClient, config, kbId);
    }
    if (raw) {
      void rawPageQuery.refetch();
      return;
    }
    if (showChunks) {
      queryClient.removeQueries({
        queryKey: qk.sourceContent(config, kbId, activeSourceId),
        predicate: (query) => query.state.status === "error",
      });
      void chunksQuery.refetch();
      return;
    }
    queryClient.removeQueries({
      queryKey: qk.sourceChunks(config, kbId, activeSourceId),
      predicate: (query) => query.state.status === "error",
    });
    void contentQuery.refetch();
  };

  useEffect(() => {
    if (highlightLines && markdown)
      hlRef.current?.scrollIntoView({ block: "center" });
  }, [highlightLines, markdown]);

  const runSearch = (q: string) => {
    if (!scope) return;
    setUiState((s) => ({
      scope,
      showChunks: s.scope === scope ? s.showChunks : true,
      input: s.scope === scope ? s.input : q,
      applied: q,
      page: 1,
    }));
  };

  const scheduleSearch = (rawInput: string) => {
    if (!scope) return;
    stopT(searchT);
    const q = rawInput.trim();
    setUiState((s) => {
      const cur =
        s.scope === scope
          ? s
          : { scope, showChunks: true, input: "", applied: "", page: 1 };
      if (!q && cur.applied) {
        return { ...cur, input: rawInput, applied: "", page: 1 };
      }
      return { ...cur, input: rawInput };
    });
    if (!q) return;
    searchT.current = window.setTimeout(() => runSearch(q), 300);
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      stopT(copyT);
      copyT.current = window.setTimeout(
        () => setCopiedId((cur) => (cur === id ? null : cur)),
        1600,
      );
    } catch {
      return;
    }
  };

  const lines = highlightLines ? markdown.split("\n") : [];
  const hasRange =
    highlightLines &&
    highlightLines.from > 0 &&
    highlightLines.from <= lines.length;
  const fmt = source ? getSourceFormatMeta(source) : null;
  const sub = source ? formatSourceSubtitle(source) : null;
  const metaSub = raw ? sourceId : sub && sub !== source?.name ? sub : null;
  const chars = source ? getNumericMeta(source, "char_count") : 0;
  const pRaw = source?.metadata?.parser;
  const parser =
    typeof pRaw === "string" && pRaw.trim()
      ? (PARSERS[pRaw.trim().toLowerCase()] ?? `${pRaw} 解析`)
      : "文档解析";
  const desc = raw
    ? `知识包原文${metaSub ? ` · ${metaSub}` : ""}`
    : source
      ? `${parser} · ${getNumericMeta(source, "chunkCount") || pagination?.total || 0} 段原文${chars > 0 ? ` · ${formatCompactCharCount(chars)}` : ""}${metaSub ? ` · ${metaSub}` : ""}`
      : "正在加载原始资料信息...";

  const chunkRow = (c: T.SourceChunkItem) => {
    const loc = chunkLoc(c);
    const hl = overlaps(c, highlightLines);
    const len =
      typeof c.metadata?.charCount === "number"
        ? c.metadata.charCount
        : c.content.length;
    const copied = copiedId === c.id;
    const cpCls = copied ? "opacity-100 text-ok" : "okf-hover-reveal";
    return (
      <div
        key={c.id}
        data-chunk-highlighted={hl ? "true" : undefined}
        className={cn(
          "group px-6 py-4 transition-[background-color] duration-[140ms] ease-[var(--ease-out)]",
          hl
            ? HL_CLS
            : "bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/75",
        )}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="font-mono font-semibold tabular-nums text-accent-foreground">
              段落 #{c.chunkIndex + 1}
            </span>
            {loc && (
              <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] tabular-nums text-text-secondary">
                {loc}
              </span>
            )}
            {hl && (
              <span className="rounded-[6px] bg-surface px-1.5 py-0.5 text-[12px] font-medium text-accent-foreground ring-1 ring-inset ring-accent-border">
                命中引用行范围
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
              {len} 字
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`复制段落 #${c.chunkIndex + 1}`}
              className={cn(CP_BTN, cpCls)}
              onClick={() => void copyText(c.id, c.content)}
            >
              {ic(copied ? L.Check : L.Copy)}
            </Button>
          </div>
        </div>
        <div
          className={cn(
            "whitespace-pre-wrap break-words text-foreground",
            fmt?.label === "CODE" ? CODE_CLS : "text-[13px] leading-[1.68]",
          )}
        >
          {highlightText(c.content, qState.applied)}
        </div>
      </div>
    );
  };

  const body = loading ? (
    <div className="divide-y divide-border-subtle bg-surface">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex flex-col gap-2.5 px-5 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Skeleton className="h-4 w-9" />
              <Skeleton className="h-4 w-20" />
            </div>
            <Skeleton className="h-4 w-12" />
          </div>
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      ))}
    </div>
  ) : error ? (
    <div className="p-5">
      <div className="flex items-center justify-between gap-3 rounded-[8px] border border-err-border bg-err-bg px-4 py-3 text-[13px] text-err">
        <span>{error}</span>
        {sourceId && (
          <Button
            variant="outline"
            size="xs"
            className="shrink-0 border-err-border bg-surface text-err [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg"
            onClick={retryActiveQuery}
          >
            {ic(L.RefreshCw)}重试
          </Button>
        )}
      </div>
    </div>
  ) : markdown ? (
    <pre className="m-0 whitespace-pre-wrap px-6 py-5 font-mono text-[13px] leading-[1.7] text-foreground [overflow-wrap:anywhere]">
      {hasRange ? (
        <>
          {lines
            .slice(0, highlightLines.from - 1)
            .map((line) => line + "\n")
            .join("")}
          <mark
            ref={hlRef}
            className="rounded-[4px] bg-accent px-1 py-0.5 text-foreground shadow-[inset_2px_0_0_var(--brand-blue),inset_0_0_0_1px_var(--accent-border)]"
          >
            {lines.slice(highlightLines.from - 1, highlightLines.to).join("\n")}
          </mark>
          {highlightLines.to < lines.length &&
            "\n" + lines.slice(highlightLines.to).join("\n")}
        </>
      ) : (
        markdown
      )}
    </pre>
  ) : !chunks.length ? (
    <div className="flex flex-col items-center gap-2 py-14 text-center text-muted-foreground">
      {ic(L.Layers, 22, "text-muted-foreground")}
      <div className="text-[13px] font-medium text-foreground">
        {qState.applied
          ? `未找到包含「${qState.applied}」的原文段落`
          : "暂无原文内容"}
      </div>
      {qState.applied && sourceId && (
        <Button variant="outline" size="xs" onClick={() => scheduleSearch("")}>
          清空搜索条件
        </Button>
      )}
    </div>
  ) : (
    <div className="divide-y divide-border-subtle bg-surface">
      {chunks.map(chunkRow)}
    </div>
  );

  return (
    <Dr.Drawer
      side="right"
      open={sourceId !== null}
      onOpenChange={(o) => {
        if (!o) {
          stopT(searchT);
          setBlockedScope(null);
          setUiState(EMPTY_UI_STATE);
          onClose();
        }
      }}
    >
      <Dr.DrawerBackdrop />
      <Dr.DrawerContent initialFocus="content" className="w-[780px]">
        <div className="flex min-h-[60px] shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface px-6 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            {fmt && (
              <span
                className={cn(
                  "flex h-7 min-w-10 shrink-0 items-center justify-center rounded-[6px] px-1.5 font-mono text-[12px] font-semibold ring-1 ring-inset",
                  fmt.bg,
                  fmt.text,
                )}
              >
                {fmt.label}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Dr.DrawerTitle
                  className="truncate text-[15px] font-semibold tracking-normal text-foreground"
                  title={source?.name || title || sourceId || "原文预览"}
                >
                  {source?.name || title || sourceId || "原文预览"}
                </Dr.DrawerTitle>
                {source && source.status !== "ready" && (
                  <Badge
                    variant={
                      source.status === "error" ? "destructive" : "warning"
                    }
                  >
                    {localizeSourceStatus(source.status)}
                  </Badge>
                )}
                {highlightLines && (
                  <Badge variant="accent" className="font-mono tabular-nums">
                    {lineTag(highlightLines)}
                  </Badge>
                )}
              </div>
              <Dr.DrawerDescription
                className="mt-0.5 flex items-center gap-1 truncate font-sans text-[12px] tabular-nums text-muted-foreground"
                title={desc}
              >
                <span className="truncate">
                  {raw
                    ? "知识包原文"
                    : source
                      ? `${parser} · ${getNumericMeta(source, "chunkCount") || pagination?.total || 0} 段原文${chars > 0 ? ` · ${formatCompactCharCount(chars)}` : ""}`
                      : "正在加载原始资料信息..."}
                </span>
                {metaSub && (
                  <span className="min-w-0 max-w-[45%] shrink truncate font-mono text-[12px] text-muted-foreground">
                    · {metaSub}
                  </span>
                )}
              </Dr.DrawerDescription>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Dr.DrawerClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭原文预览抽屉"
                  className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                />
              }
            >
              {ic(L.X, 15)}
            </Dr.DrawerClose>
          </div>
        </div>

        {p.relatedPages && p.relatedPages.length > 0 && (
          <div className="flex max-h-28 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 overflow-auto border-b border-border-subtle bg-surface-subtle/40 px-6 py-2 text-[12px]">
            <span className="text-muted-foreground">引用此资料的文档</span>
            {p.relatedPages.map((pg) => (
              <Button
                key={pg.path}
                size="xs"
                variant="ghost"
                className="max-w-full text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground"
                onClick={() => p.onOpenPage?.(pg.path)}
              >
                {ic(L.BookOpenText, 13)}
                <span className="truncate">{pg.title}</span>
                {ic(L.ArrowUpRight)}
              </Button>
            ))}
          </div>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/65 px-6 py-2.5">
          {raw ? (
            <span className="text-[12px] text-muted-foreground">
              原始 Markdown · 只读
            </span>
          ) : (
            <SegmentedControl
              aria-label="原始资料视图"
              value={showChunks ? "chunks" : "full"}
              onValueChange={(value) => {
                stopT(searchT);
                const nextShowChunks = value === "chunks";
                if (nextShowChunks !== showChunks && activeSourceId) {
                  if (nextShowChunks) {
                    void queryClient.cancelQueries({
                      queryKey: qk.sourceContent(config, kbId, activeSourceId),
                      exact: true,
                    });
                  } else {
                    void queryClient.cancelQueries({
                      queryKey: qk.sourceChunks(config, kbId, activeSourceId),
                    });
                  }
                }
                setUiState({
                  scope,
                  showChunks: nextShowChunks,
                  input: "",
                  applied: "",
                  page: 1,
                });
              }}
            >
              <SegmentedControlItem value="full">完整原文</SegmentedControlItem>
              <SegmentedControlItem value="chunks">
                检索段落
              </SegmentedControlItem>
            </SegmentedControl>
          )}
          {!showChunks || raw ? (
            <Button
              size="xs"
              variant="ghost"
              className="min-w-[88px] justify-center"
              disabled={!markdown || isScopeBlocked}
              onClick={() => void copyText("full", markdown)}
            >
              {ic(copiedId === "full" ? L.Check : L.Copy)}
              {copiedId === "full" ? "已复制" : "复制原文"}
            </Button>
          ) : (
            <>
              <form
                className="flex min-w-40 flex-1 items-center"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (isScopeBlocked) return;
                  stopT(searchT);
                  const q = qState.input.trim();
                  if (q === qState.applied && qState.page === 1) {
                    void chunksQuery.refetch();
                    return;
                  }
                  runSearch(q);
                }}
              >
                <InputGroup className="h-7 max-w-sm flex-1 bg-surface">
                  {ic(L.Search, 12, "shrink-0 text-muted-foreground")}
                  <Input
                    aria-label="搜索原文内容"
                    className="h-7 text-[13px]"
                    disabled={isScopeBlocked}
                    value={qState.input}
                    onValueChange={scheduleSearch}
                    placeholder="搜索原文内容..."
                  />
                  <InputClear aria-label="清空原文搜索">
                    {ic(L.X, 11)}
                  </InputClear>
                </InputGroup>
              </form>
              <span className="shrink-0 font-mono text-[12px] tabular-nums text-muted-foreground">
                {pagination
                  ? `${qState.applied ? "命中" : "共"} ${pagination.total} 段原文`
                  : ""}
              </span>
            </>
          )}
        </div>

        {refreshError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 border-b border-warn-border bg-warn-bg px-5 py-2 text-[12px] text-warn"
          >
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              刷新失败，当前展示上次加载内容：{refreshError}
            </span>
            <Button
              variant="outline"
              size="xs"
              className="shrink-0 border-warn-border bg-surface text-warn [@media(hover:hover)_and_(pointer:fine)]:hover:bg-warn-bg"
              onClick={() => void activeQuery.refetch()}
            >
              {ic(L.RefreshCw)}重试
            </Button>
          </div>
        )}
        {highlightLines && markdown && !hasRange && (
          <div className="border-b border-warn-border bg-warn-bg px-5 py-2 text-[12px] text-warn">
            未找到引用的第 {lineTag(highlightLines)} 行，原文可能已更新。
          </div>
        )}
        <ScrollArea className="min-h-0 flex-1 bg-surface">{body}</ScrollArea>

        {pagination && pagination.totalPages > 1 && sourceId && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border-subtle bg-surface-subtle/60 px-6 py-2.5">
            <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
              第 {qState.page} / {pagination.totalPages} 页 · 共{" "}
              {pagination.total} 段原文
            </span>
            <Pg.Pagination
              aria-label="原文分页导航"
              page={pagination.page}
              pageCount={pagination.totalPages}
              onPageChange={(next) =>
                setUiState((s) =>
                  s.scope === scope
                    ? { ...s, page: next }
                    : {
                        scope,
                        showChunks: true,
                        input: "",
                        applied: "",
                        page: next,
                      },
                )
              }
            >
              <Pg.PaginationList>
                <Pg.PaginationItem>
                  <Pg.PaginationPrevious>上一页</Pg.PaginationPrevious>
                </Pg.PaginationItem>
                {pageWindow(pagination.page, pagination.totalPages).map(
                  (e, i) => (
                    <Pg.PaginationItem key={e === "ellipsis" ? `e-${i}` : e}>
                      {e === "ellipsis" ? (
                        <Pg.PaginationEllipsis />
                      ) : (
                        <Pg.PaginationLink page={e}>{e}</Pg.PaginationLink>
                      )}
                    </Pg.PaginationItem>
                  ),
                )}
                <Pg.PaginationItem>
                  <Pg.PaginationNext>下一页</Pg.PaginationNext>
                </Pg.PaginationItem>
              </Pg.PaginationList>
            </Pg.Pagination>
          </div>
        )}
      </Dr.DrawerContent>
    </Dr.Drawer>
  );
}
