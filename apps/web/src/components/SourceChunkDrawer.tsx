import * as L from "lucide-react";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { getPageContent, getSourceContent, listSourceChunks } from "@/api";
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
  reloadTick?: number;
  syncing?: boolean;
  relatedPages?: T.OkfPageSummary[];
  onOpenPage?: (path: string) => void;
  onSyncSource?: (source: T.DataSource) => void;
  onClose: () => void;
}

const ic = (
  I: ComponentType<{ size?: number; className?: string }>,
  size = 12,
  className?: string,
) => <I size={size} className={className} aria-hidden />;

const BLUE = "border-[#C9DDFE] bg-[#EEF4FF]|text-[#1D63DF]";
const DARK = "border-[#E4E6EB] bg-[#F2F4F7]|text-[#0F0F10]";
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
  [/\.pdf$/, "pdf", "PDF", "border-[#FECDCA] bg-[#FEF3F2]|text-[#B42318]"],
  [/\.docx?$/, "docx", "DOC", BLUE],
  [
    /\.(xlsx?|csv)$/,
    "xlsx",
    "XLS",
    "border-[#A7F3C4] bg-[#ECFDF3]|text-[#007A33]",
  ],
  [/\.pptx$/, "pptx", "PPT", "border-[#FCD99B] bg-[#FFF7E6]|text-[#9A4A00]"],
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
    : mkFmt("TXT", "border-[#E4E6EB] bg-[#F7F8FA]|text-[#474B54]");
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
        className="rounded-[3px] bg-[#EEF4FF] px-0.5 text-[#1D63DF]"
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
  markdown: "",
  title: "",
};

const CODE_CLS =
  "rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[#0F0F10]";
const HL_CLS = "bg-[#EEF4FF] text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE]";
const CP_BTN = "size-6 text-[#5C626E] hover:text-[#0F0F10]";

export function SourceChunkDrawer(p: SourceChunkDrawerProps) {
  const { config, kbId, sourceId, initialSource, highlightLines, onClose } = p;
  const reloadTick = p.reloadTick ?? 0;
  const syncing = p.syncing ?? false;

  const [st, setSt] = useState(() => ({
    ...EMPTY,
    source: initialSource ?? null,
  }));
  const [showChunks, setShowChunks] = useState(false);
  const [qState, setQState] = useState({ input: "", applied: "", page: 1 });
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const reqSeq = useRef(0);
  const hlRef = useRef<HTMLElement | null>(null);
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
      stopT(copyT);
      stopT(searchT);
    },
    [],
  );

  const load = useCallback(
    async (id: string, page: number, q: string) => {
      const seq = ++reqSeq.current;
      setSt({ ...EMPTY, source: initialSource ?? null, loading: true });
      try {
        if (isRawPath(id)) {
          const { page: file } = await getPageContent(config, kbId, id);
          if (seq === reqSeq.current)
            setSt({ ...EMPTY, title: file.title, markdown: file.markdown });
        } else if (showChunks) {
          const { source, chunks, pagination } = await listSourceChunks(
            config,
            kbId,
            id,
            {
              page,
              pageSize: 15,
              q: q || undefined,
            },
          );
          if (seq === reqSeq.current)
            setSt({ ...EMPTY, source, chunks, pagination });
        } else {
          const { source, markdown } = await getSourceContent(config, kbId, id);
          if (seq === reqSeq.current) setSt({ ...EMPTY, source, markdown });
        }
      } catch (err) {
        if (seq === reqSeq.current)
          setSt((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : "加载原文失败",
          }));
      }
    },
    [config, kbId, initialSource, showChunks],
  );

  useEffect(() => {
    stopT(searchT);
    if (!sourceId) {
      setSt(EMPTY);
      setShowChunks(false);
      return;
    }
    setQState({ input: "", applied: "", page: 1 });
    void load(sourceId, 1, "");
    return () => {
      reqSeq.current += 1;
    };
  }, [sourceId, reloadTick, load]);

  useEffect(() => {
    if (highlightLines && st.markdown)
      hlRef.current?.scrollIntoView({ block: "center" });
  }, [highlightLines, st.markdown]);

  const runSearch = (q: string) => {
    if (!sourceId) return;
    setQState((s) => ({ ...s, applied: q, page: 1 }));
    void load(sourceId, 1, q);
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

  const { source, chunks, pagination, loading, error, markdown } = st;
  const raw = Boolean(sourceId && isRawPath(sourceId));
  const lines = highlightLines ? markdown.split("\n") : [];
  const hasRange =
    highlightLines &&
    highlightLines.from > 0 &&
    highlightLines.from <= lines.length;
  const fmt = source ? getSourceFormatMeta(source) : null;
  const sub = source ? formatSourceSubtitle(source) : null;
  const chars = source ? getNumericMeta(source, "char_count") : 0;
  const pRaw = source?.metadata?.parser;
  const parser =
    typeof pRaw === "string" && pRaw.trim()
      ? (PARSERS[pRaw.trim().toLowerCase()] ?? `${pRaw} 解析`)
      : "文档解析";
  const desc = raw
    ? `知识包原文 · ${sourceId}`
    : source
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
    const cpCls = copied ? "opacity-100 text-[#007A33]" : "okf-hover-reveal";
    return (
      <div
        key={c.id}
        data-chunk-highlighted={hl ? "true" : undefined}
        className={cn(
          "group px-5 py-4 transition-colors duration-100",
          hl ? HL_CLS : "bg-white hover:bg-[#FAFBFD]",
        )}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono font-semibold tabular-nums text-[#1D63DF]">
              段落 #{c.chunkIndex + 1}
            </span>
            {loc && <span className="tabular-nums text-[#5C626E]">{loc}</span>}
            {hl && (
              <span className="rounded-[5px] border border-[#C9DDFE] bg-[#EEF4FF] px-1.5 py-0.5 text-xs font-medium text-[#1D63DF]">
                命中引用行范围
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs tabular-nums text-[#666B76]">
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
            "whitespace-pre-wrap break-words text-[#0F0F10]",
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
      <div className="flex items-center justify-between gap-3 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
        <span>{error}</span>
        {sourceId && (
          <Button
            variant="outline"
            size="xs"
            className="shrink-0 border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
            onClick={() => void load(sourceId, qState.page, qState.applied)}
          >
            {ic(L.RefreshCw)}重试
          </Button>
        )}
      </div>
    </div>
  ) : markdown ? (
    <pre className="m-0 whitespace-pre-wrap px-5 py-5 font-mono text-[13px] leading-6 text-[#0F0F10] [overflow-wrap:anywhere]">
      {hasRange ? (
        <>
          {lines
            .slice(0, highlightLines.from - 1)
            .map((line) => line + "\n")
            .join("")}
          <mark
            ref={hlRef}
            className="rounded-[3px] bg-[#EEF4FF] px-0.5 text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE]"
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
    <div className="flex flex-col items-center gap-2 py-14 text-center text-[#5C626E]">
      {ic(L.Layers, 22, "text-[#666B76]")}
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
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#E4E6EB] bg-white px-5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {fmt && (
              <span
                className={cn(
                  "flex h-6 w-9 shrink-0 items-center justify-center rounded-[5px] border font-mono text-[11px] font-semibold",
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
                  className="truncate text-[14.5px] font-semibold text-[#0F0F10]"
                  title={source?.name || st.title || sourceId || "原文预览"}
                >
                  {source?.name || st.title || sourceId || "原文预览"}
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
                className="truncate font-sans text-xs tabular-nums text-[#5C626E]"
                title={desc}
              >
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
                {ic(L.RefreshCw, 12, syncing ? "animate-spin" : "")}
                {source.config.externalConnectionId ? "到连接同步" : "重新同步"}
              </Button>
            )}
            <Dr.DrawerClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭原文预览抽屉"
                  className="text-[#5C626E] hover:text-[#0F0F10]"
                />
              }
            >
              {ic(L.X, 15)}
            </Dr.DrawerClose>
          </div>
        </div>

        {p.relatedPages && p.relatedPages.length > 0 && (
          <div className="flex max-h-28 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 overflow-auto border-b border-[#ECEEF2] bg-white px-5 py-2 text-xs">
            <span className="text-[#5C626E]">引用此资料的 OKF 文档</span>
            {p.relatedPages.map((pg) => (
              <Button
                key={pg.path}
                size="xs"
                variant="ghost"
                className="max-w-full text-[#1D63DF] hover:bg-[#EEF4FF] hover:text-[#1D63DF]"
                onClick={() => p.onOpenPage?.(pg.path)}
              >
                {ic(L.BookOpenText, 13)}
                <span className="truncate">{pg.title}</span>
                {ic(L.ArrowUpRight)}
              </Button>
            ))}
          </div>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#E4E6EB] bg-[#FAFBFD] px-5 py-2">
          {raw ? (
            <span className="text-xs text-[#5C626E]">原始 Markdown · 只读</span>
          ) : (
            <SegmentedControl
              aria-label="原始资料视图"
              value={showChunks ? "chunks" : "full"}
              onValueChange={(value) => setShowChunks(value === "chunks")}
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
              disabled={!markdown}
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
                  stopT(searchT);
                  runSearch(qState.input.trim());
                }}
              >
                <InputGroup className="h-7 max-w-sm flex-1 bg-white">
                  {ic(L.Search, 12, "shrink-0 text-[#5C626E]")}
                  <Input
                    aria-label="搜索原文内容"
                    className="h-7 text-[12.5px]"
                    value={qState.input}
                    onValueChange={scheduleSearch}
                    placeholder="搜索原文内容..."
                  />
                  <InputClear aria-label="清空原文搜索">
                    {ic(L.X, 11)}
                  </InputClear>
                </InputGroup>
              </form>
              <span className="shrink-0 font-mono text-xs tabular-nums text-[#5C626E]">
                {pagination
                  ? `${qState.applied ? "命中" : "共"} ${pagination.total} 段原文`
                  : ""}
              </span>
            </>
          )}
        </div>

        {highlightLines && markdown && !hasRange && (
          <div className="border-b border-[#FCD99B] bg-[#FFF7E6] px-5 py-2 text-xs text-[#9A4A00]">
            未找到引用的第 {lineTag(highlightLines)} 行，原文可能已更新。
          </div>
        )}
        <ScrollArea className="min-h-0 flex-1 bg-white">{body}</ScrollArea>

        {pagination && pagination.totalPages > 1 && sourceId && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#E4E6EB] bg-[#FAFBFD] px-5 py-2.5">
            <span className="font-mono text-xs tabular-nums text-[#5C626E]">
              第 {qState.page} / {pagination.totalPages} 页 · 共{" "}
              {pagination.total} 段原文
            </span>
            <Pg.Pagination
              aria-label="原文分页导航"
              page={pagination.page}
              pageCount={pagination.totalPages}
              onPageChange={(next) => {
                setQState((s) => ({ ...s, page: next }));
                void load(sourceId, next, qState.applied);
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
