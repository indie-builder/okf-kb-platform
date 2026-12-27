import * as L from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { listSourceChunks } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as Dr from "@/components/ui/drawer";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as Pg from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import { formatCompactCharCount, localizeSourceStatus } from "@/utils/markdown";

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
  reloadTick?: number;
  syncing?: boolean;
  onSyncSource?: (source: T.DataSource) => void;
  onClose: () => void;
}

const ic = (
  I: ComponentType<{ size?: number; className?: string }>,
  size = 12,
  className?: string,
) => <I size={size} className={className} aria-hidden />;

const BLUE = "bg-[#E6F0FF]|text-[#1B5FD6]";
const DARK = "bg-[#F3F4F6]|text-[#0F0F10]";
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
  [/\.pdf$/, "pdf", "PDF", "bg-[#FEF3F2]|text-[#B42318]"],
  [/\.docx?$/, "docx", "DOC", BLUE],
  [/\.(xlsx?|csv)$/, "xlsx", "XLS", "bg-[#E6F9EE]|text-[#007A33]"],
  [/\.pptx$/, "pptx", "PPT", "bg-[#FFF7E6]|text-[#9A4A00]"],
  [/\.mdx?$/, "markdown", "MD", BLUE],
  [
    /\.(ts|tsx|js|jsx|py|go|rs|java|sql|json|ya?ml)$/,
    "",
    "CODE",
    "bg-[#F3E8FF]|text-[#6D28D9]",
  ],
];
const PARSERS: Record<string, string> = {
  markdown: "Markdown 解析",
  pdf: "PDF 解析",
  docx: "Word 解析",
  xlsx: "Excel 解析",
  pptx: "PPT 解析",
  html: "网页正文解析",
  web: "网页正文解析",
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
    : mkFmt("TXT", "bg-[#F3F4F6]|text-[#4B5563]");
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
        className="rounded-[3px] bg-[#E6F0FF] px-0.5 text-[#1B5FD6]"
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

const EMPTY = {
  source: null as T.DataSource | null,
  chunks: [] as T.SourceChunkItem[],
  pagination: null as T.PaginationMeta | null,
  loading: false,
  error: null as string | null,
  missed: false,
};

const CODE_CLS =
  "rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2.5 font-mono text-[12px] leading-relaxed";
const HL_CLS =
  "border-[#3782FF] bg-[#E6F0FF]/45 shadow-[inset_0_0_0_1px_#3782FF]";
const CP_BTN =
  "size-6 text-[#6B7280] transition-opacity duration-150 hover:text-[#0F0F10]";

export function SourceChunkDrawer(p: SourceChunkDrawerProps) {
  const { config, kbId, sourceId, initialSource, highlightLines, onClose } = p;
  const reloadTick = p.reloadTick ?? 0;
  const syncing = p.syncing ?? false;

  const [st, setSt] = useState(() => ({
    ...EMPTY,
    source: initialSource ?? null,
  }));
  const [qState, setQState] = useState({ input: "", applied: "", page: 1 });
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const reqSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const hlRef = useRef<HTMLDivElement | null>(null);
  const copyT = useRef<number | null>(null);
  const searchT = useRef<number | null>(null);
  const stopT = (r: { current: number | null }) => {
    if (r.current !== null) {
      window.clearTimeout(r.current);
      r.current = null;
    }
  };

  useEffect(
    () => () => {
      abortRef.current?.abort();
      stopT(copyT);
      stopT(searchT);
    },
    [],
  );

  const loadChunks = useCallback(
    async (
      id: string,
      page: number,
      q: string,
      range?: SourceChunkHighlight | null,
    ) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const seq = ++reqSeq.current;
      const stale = () => ctrl.signal.aborted || reqSeq.current !== seq;
      setSt((prev) => ({ ...prev, loading: true, error: null, missed: false }));
      try {
        const pageSize = range ? 50 : 15;
        const res = await listSourceChunks(config, kbId, id, {
          page,
          pageSize,
          q: q || undefined,
        });
        if (stale()) return;
        let { chunks, pagination } = res;
        let missed = false;
        if (range) {
          let found = chunks.some((c) => overlaps(c, range));
          for (
            let np = 2;
            !found && np <= Math.min(pagination.totalPages, 8);
            np += 1
          ) {
            if (stale()) return;
            const next = await listSourceChunks(config, kbId, id, {
              page: np,
              pageSize,
            });
            if (stale()) return;
            if (next.chunks.some((c) => overlaps(c, range))) {
              found = true;
              setQState((s) => ({ ...s, page: np }));
              chunks = next.chunks;
              pagination = next.pagination;
            }
          }
          missed = !found;
        }
        if (!stale())
          setSt({
            source: res.source,
            chunks,
            pagination,
            loading: false,
            error: null,
            missed,
          });
      } catch (err) {
        if (!stale())
          setSt((prev) => ({
            ...prev,
            chunks: [],
            pagination: null,
            loading: false,
            error: err instanceof Error ? err.message : "加载原文失败",
          }));
      }
    },
    [config, kbId],
  );

  useEffect(() => {
    stopT(searchT);
    if (!sourceId) {
      abortRef.current?.abort();
      reqSeq.current += 1;
      setSt(EMPTY);
      return;
    }
    setSt((prev) => ({ ...prev, source: initialSource ?? null }));
    setQState({ input: "", applied: "", page: 1 });
    void loadChunks(sourceId, 1, "", highlightLines);
  }, [sourceId, initialSource, highlightLines, reloadTick, loadChunks]);

  useEffect(() => {
    if (!highlightLines || st.loading || !st.chunks.length) return;
    const f = window.requestAnimationFrame(() =>
      hlRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }),
    );
    return () => window.cancelAnimationFrame(f);
  }, [highlightLines, st.loading, st.chunks]);

  const runSearch = (q: string) => {
    if (!sourceId) return;
    setQState((s) => ({ ...s, applied: q, page: 1 }));
    void loadChunks(sourceId, 1, q);
  };

  const scheduleSearch = (raw: string) => {
    setQState((s) => ({ ...s, input: raw }));
    stopT(searchT);
    if (!sourceId) return;
    const q = raw.trim();
    if (!q) {
      if (qState.applied) runSearch("");
      return;
    }
    searchT.current = window.setTimeout(() => runSearch(q), 300);
  };

  const copyChunk = async (chunk: T.SourceChunkItem) => {
    try {
      await navigator.clipboard.writeText(chunk.content);
      setCopiedId(chunk.id);
      stopT(copyT);
      copyT.current = window.setTimeout(
        () => setCopiedId((cur) => (cur === chunk.id ? null : cur)),
        1600,
      );
    } catch {
      return;
    }
  };

  const { source, chunks, pagination, loading, error, missed } = st;
  const fmt = source ? getSourceFormatMeta(source) : null;
  const sub = source ? formatSourceSubtitle(source) : null;
  const chars = source ? getNumericMeta(source, "char_count") : 0;
  const pRaw = source?.metadata?.parser;
  const parser =
    typeof pRaw === "string" && pRaw.trim()
      ? (PARSERS[pRaw.trim().toLowerCase()] ?? `${pRaw} 解析`)
      : "文档解析";
  const desc = source
    ? `${parser} · ${getNumericMeta(source, "chunkCount") || pagination?.total || 0} 段原文${chars > 0 ? ` · ${formatCompactCharCount(chars)}` : ""}${sub ? ` · ${sub}` : ""}`
    : "正在加载原始资料信息...";

  const chunkRow = (c: T.SourceChunkItem) => {
    const loc = chunkLoc(c);
    const hl = overlaps(c, highlightLines);
    const len =
      typeof c.metadata?.charCount === "number"
        ? c.metadata.charCount
        : c.content.length;
    const copied = copiedId === c.id;
    const cpCls = copied
      ? "opacity-100 text-[#007A33]"
      : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100";
    return (
      <div
        key={c.id}
        ref={hl ? hlRef : undefined}
        data-chunk-highlighted={hl ? "true" : undefined}
        className={cn(
          "group px-5 py-4 transition-colors duration-100",
          hl ? HL_CLS : "bg-white hover:bg-[#FAFBFD]",
        )}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            <span className="font-mono font-semibold tabular-nums text-[#1B5FD6]">
              段落 #{c.chunkIndex + 1}
            </span>
            {loc && <span className="tabular-nums text-[#6B7280]">{loc}</span>}
            {hl && (
              <span className="rounded-md bg-[#E6F0FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1B5FD6]">
                命中引用行范围
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] tabular-nums text-[#9CA3AF]">
              {len} 字
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`复制段落 #${c.chunkIndex + 1}`}
              className={cn(CP_BTN, cpCls)}
              onClick={() => void copyChunk(c)}
            >
              {ic(copied ? L.Check : L.Copy)}
            </Button>
          </div>
        </div>
        <div
          className={cn(
            "whitespace-pre-wrap break-words text-[#1F2937]",
            fmt?.label === "CODE" ? CODE_CLS : "text-[13.5px] leading-[1.68]",
          )}
        >
          {highlightText(c.content, qState.applied)}
        </div>
      </div>
    );
  };

  const body = loading ? (
    <div className="divide-y divide-[#ECEEF2] bg-white">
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
      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
        <span>{error}</span>
        {sourceId && (
          <Button
            variant="outline"
            size="xs"
            className="shrink-0 border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
            onClick={() =>
              void loadChunks(
                sourceId,
                qState.page,
                qState.applied,
                qState.applied ? undefined : highlightLines,
              )
            }
          >
            {ic(L.RefreshCw)}重试
          </Button>
        )}
      </div>
    </div>
  ) : !chunks.length ? (
    <div className="flex flex-col items-center gap-2 py-14 text-center text-[#6B7280]">
      {ic(L.Layers, 22, "text-[#9CA3AF]")}
      <div className="text-[13.5px] font-medium text-[#0F0F10]">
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
    <div className="divide-y divide-[#ECEEF2] bg-white">
      {chunks.map(chunkRow)}
    </div>
  );

  return (
    <Dr.Drawer
      side="right"
      open={sourceId !== null}
      onOpenChange={(o) => !o && onClose()}
    >
      <Dr.DrawerBackdrop />
      <Dr.DrawerContent initialFocus="content" className="w-[min(780px,92vw)]">
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {fmt && (
              <span
                className={cn(
                  "flex h-6 w-9 shrink-0 items-center justify-center rounded-md font-mono text-[10.5px] font-semibold",
                  fmt.bg,
                  fmt.text,
                )}
              >
                {fmt.label}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Dr.DrawerTitle className="truncate text-[14.5px] font-semibold text-[#0F0F10]">
                  {source?.name ?? sourceId ?? "原文预览"}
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
              <Dr.DrawerDescription className="truncate font-sans text-[11.5px] text-[#6B7280]">
                {desc}
              </Dr.DrawerDescription>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {source && p.onSyncSource && (
              <Button
                variant="outline"
                size="xs"
                disabled={syncing}
                onClick={() => p.onSyncSource?.(source)}
              >
                {ic(L.RefreshCw, 12, syncing ? "animate-spin" : "")}重新同步
              </Button>
            )}
            <Dr.DrawerClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭原文预览抽屉"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              {ic(L.X, 15)}
            </Dr.DrawerClose>
          </div>
        </div>

        <div className="flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-5">
          <form
            className="flex min-w-0 flex-1 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              stopT(searchT);
              runSearch(qState.input.trim());
            }}
          >
            <InputGroup className="h-7 max-w-sm flex-1 bg-white">
              {ic(L.Search, 12, "shrink-0 text-[#6B7280]")}
              <Input
                aria-label="搜索原文内容"
                className="h-7 text-[12.5px]"
                value={qState.input}
                onValueChange={scheduleSearch}
                placeholder="搜索原文内容..."
              />
              <InputClear aria-label="清空原文搜索">{ic(L.X, 11)}</InputClear>
            </InputGroup>
          </form>
          <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[#6B7280]">
            {pagination
              ? `${qState.applied ? "命中" : "共"} ${pagination.total} 段原文`
              : ""}
          </span>
        </div>

        {missed && highlightLines && !loading && !error && (
          <div className="shrink-0 border-b border-[#FCD99B]/60 bg-[#FFF7E6] px-5 py-2 text-[12px] text-[#9A4A00]">
            未在前 400 段原文内定位到第 {lineTag(highlightLines)} 行，当前展示第
            1 页；可使用上方搜索框快速定位。
          </div>
        )}

        <ScrollArea className="min-h-0 flex-1 bg-white">{body}</ScrollArea>

        {pagination && pagination.totalPages > 1 && sourceId && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#EAECEF] bg-[#FAFAFB] px-5 py-2.5">
            <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
              第 {qState.page} / {pagination.totalPages} 页 · 共{" "}
              {pagination.total} 段原文
            </span>
            <Pg.Pagination
              aria-label="原文分页导航"
              page={pagination.page}
              pageCount={pagination.totalPages}
              onPageChange={(next) => {
                setQState((s) => ({ ...s, page: next }));
                void loadChunks(sourceId, next, qState.applied);
              }}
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
