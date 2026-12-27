import { Check, Copy, Layers, RefreshCw, Search, X } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { listSourceChunks } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  DataSource,
  PaginationMeta,
  SourceChunkItem,
} from "@/types";
import { formatCompactCharCount, localizeSourceStatus } from "@/utils/markdown";

export interface SourceChunkHighlight {
  from: number;
  to: number;
}

interface SourceChunkDrawerProps {
  config: ApiConfig;
  kbId: string;
  sourceId: string | null;
  initialSource?: DataSource | null;
  highlightLines?: SourceChunkHighlight | null;
  reloadTick?: number;
  syncing?: boolean;
  onSyncSource?: (source: DataSource) => void;
  onClose: () => void;
}

export function getSourceFilename(src: DataSource): string | undefined {
  if (typeof src.metadata?.filename === "string" && src.metadata.filename) {
    return src.metadata.filename;
  }
  if (typeof src.config?.filename === "string" && src.config.filename) {
    return src.config.filename;
  }
  return undefined;
}

export function formatSourceSubtitle(src: DataSource): string | null {
  const filename = getSourceFilename(src);
  if (filename) return filename;
  if (!src.uri || src.uri.startsWith("doc://")) return null;
  if (/^https?:\/\//i.test(src.uri)) {
    try {
      const parsed = new URL(src.uri);
      return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
    } catch {
      return src.uri;
    }
  }
  return src.uri;
}

export function getSourceFormatMeta(src: DataSource): {
  label: string;
  bg: string;
  text: string;
} {
  if (src.type === "url") {
    return { label: "WEB", bg: "bg-[#E6F0FF]", text: "text-[#1B5FD6]" };
  }
  if (src.type === "git") {
    return { label: "GIT", bg: "bg-[#F3F4F6]", text: "text-[#0F0F10]" };
  }
  if (src.type === "feishu") {
    return { label: "飞书", bg: "bg-[#E6F0FF]", text: "text-[#1B5FD6]" };
  }
  if (src.type === "notion") {
    return { label: "DOC", bg: "bg-[#F3F4F6]", text: "text-[#0F0F10]" };
  }
  const filename = (getSourceFilename(src) ?? src.name).toLowerCase();
  const parser =
    typeof src.metadata?.parser === "string"
      ? src.metadata.parser.toLowerCase()
      : "";
  if (filename.endsWith(".pdf") || parser === "pdf") {
    return { label: "PDF", bg: "bg-[#FEF3F2]", text: "text-[#B42318]" };
  }
  if (
    filename.endsWith(".docx") ||
    filename.endsWith(".doc") ||
    parser === "docx"
  ) {
    return { label: "DOC", bg: "bg-[#E6F0FF]", text: "text-[#1B5FD6]" };
  }
  if (
    filename.endsWith(".xlsx") ||
    filename.endsWith(".xls") ||
    filename.endsWith(".csv") ||
    parser === "xlsx"
  ) {
    return { label: "XLS", bg: "bg-[#E6F9EE]", text: "text-[#007A33]" };
  }
  if (filename.endsWith(".pptx") || parser === "pptx") {
    return { label: "PPT", bg: "bg-[#FFF7E6]", text: "text-[#9A4A00]" };
  }
  if (
    filename.endsWith(".md") ||
    filename.endsWith(".mdx") ||
    parser === "markdown"
  ) {
    return { label: "MD", bg: "bg-[#E6F0FF]", text: "text-[#1B5FD6]" };
  }
  if (/\.(ts|tsx|js|jsx|py|go|rs|java|sql|json|ya?ml)$/.test(filename)) {
    return { label: "CODE", bg: "bg-[#F3E8FF]", text: "text-[#6D28D9]" };
  }
  return { label: "TXT", bg: "bg-[#F3F4F6]", text: "text-[#4B5563]" };
}

function getNumericMeta(src: DataSource, key: string): number {
  const val = src.metadata?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

function localizeParserName(parser?: unknown): string {
  if (typeof parser !== "string" || !parser.trim()) return "文档解析";
  const lower = parser.trim().toLowerCase();
  if (lower === "markdown") return "Markdown 解析";
  if (lower === "pdf") return "PDF 解析";
  if (lower === "docx") return "Word 解析";
  if (lower === "xlsx") return "Excel 解析";
  if (lower === "pptx") return "PPT 解析";
  if (lower === "html" || lower === "web") return "网页正文解析";
  return `${parser} 解析`;
}

function formatChunkLocation(chunk: SourceChunkItem): string | null {
  const lines = chunk.metadata?.loc?.lines;
  if (lines && typeof lines.from === "number" && typeof lines.to === "number") {
    return lines.from === lines.to
      ? `L${lines.from}`
      : `L${lines.from}–L${lines.to}`;
  }
  const pageNum = chunk.metadata?.pageNumber ?? chunk.metadata?.loc?.pageNumber;
  if (typeof pageNum === "number" && pageNum > 0) {
    return `第 ${pageNum} 页`;
  }
  const heading = chunk.metadata?.heading ?? chunk.metadata?.loc?.heading;
  if (typeof heading === "string" && heading.trim()) {
    return heading.trim();
  }
  return null;
}

function chunkOverlapsLines(
  chunk: SourceChunkItem,
  range: SourceChunkHighlight | null | undefined,
): boolean {
  if (!range) return false;
  const lines = chunk.metadata?.loc?.lines;
  if (!lines) return false;
  return lines.from <= range.to && lines.to >= range.from;
}

export function parseEvidenceLineRange(
  resource: string,
): SourceChunkHighlight | null {
  const hashIdx = resource.indexOf("#");
  if (hashIdx === -1) return null;
  const anchor = resource.slice(hashIdx + 1);
  const rangeMatch = /^L(\d+)-L(\d+)$/i.exec(anchor);
  if (rangeMatch) {
    return {
      from: Number(rangeMatch[1]),
      to: Number(rangeMatch[2]),
    };
  }
  const singleMatch = /^L(\d+)$/i.exec(anchor);
  if (singleMatch) {
    const line = Number(singleMatch[1]);
    return { from: line, to: line };
  }
  return null;
}

function renderHighlightedContent(content: string, query: string): ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return content;
  const lowerContent = content.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lowerContent.indexOf(lowerQuery, cursor);
  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      parts.push(content.slice(cursor, matchIdx));
    }
    parts.push(
      <mark
        key={`${matchIdx}-${cursor}`}
        className="rounded-[3px] bg-[#E6F0FF] px-0.5 text-[#1B5FD6]"
      >
        {content.slice(matchIdx, matchIdx + trimmed.length)}
      </mark>,
    );
    cursor = matchIdx + trimmed.length;
    matchIdx = lowerContent.indexOf(lowerQuery, cursor);
  }
  if (parts.length === 0) return content;
  if (cursor < content.length) {
    parts.push(content.slice(cursor));
  }
  return parts;
}

function buildPageWindow(
  current: number,
  total: number,
): Array<number | "ellipsis"> {
  if (total <= 5) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages: Array<number | "ellipsis"> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push("ellipsis");
  for (let p = start; p <= end; p += 1) {
    pages.push(p);
  }
  if (end < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

export function SourceChunkDrawer({
  config,
  kbId,
  sourceId,
  initialSource,
  highlightLines,
  reloadTick = 0,
  syncing = false,
  onSyncSource,
  onClose,
}: SourceChunkDrawerProps) {
  const [source, setSource] = useState<DataSource | null>(
    initialSource ?? null,
  );
  const [chunks, setChunks] = useState<SourceChunkItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlightMissed, setHighlightMissed] = useState(false);
  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [copiedChunkId, setCopiedChunkId] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const highlightedChunkRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const loadChunks = useCallback(
    async (
      targetSourceId: string,
      targetPage: number,
      q: string,
      autoFindRange?: SourceChunkHighlight | null,
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      const isStale = () =>
        controller.signal.aborted || requestSeqRef.current !== seq;

      setLoading(true);
      setError(null);
      setHighlightMissed(false);
      try {
        const pageSize = autoFindRange ? 50 : 15;
        const res = await listSourceChunks(config, kbId, targetSourceId, {
          page: targetPage,
          pageSize,
          q: q || undefined,
        });
        if (isStale()) return;

        setSource(res.source);
        setChunks(res.chunks);
        setPagination(res.pagination);

        if (autoFindRange) {
          let found = res.chunks.some((c) =>
            chunkOverlapsLines(c, autoFindRange),
          );
          if (!found && res.pagination.totalPages > 1) {
            const maxScan = Math.min(res.pagination.totalPages, 8);
            for (let nextP = 2; nextP <= maxScan; nextP += 1) {
              if (isStale()) return;
              const scanRes = await listSourceChunks(
                config,
                kbId,
                targetSourceId,
                {
                  page: nextP,
                  pageSize,
                },
              );
              if (isStale()) return;
              if (
                scanRes.chunks.some((c) => chunkOverlapsLines(c, autoFindRange))
              ) {
                found = true;
                setPage(nextP);
                setChunks(scanRes.chunks);
                setPagination(scanRes.pagination);
                break;
              }
            }
          }
          if (!isStale() && !found) {
            setHighlightMissed(true);
          }
        }
      } catch (err) {
        if (isStale()) return;
        setError(err instanceof Error ? err.message : "加载原文失败");
        setChunks([]);
        setPagination(null);
      } finally {
        if (!isStale()) {
          setLoading(false);
        }
      }
    },
    [config, kbId],
  );

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (!sourceId) {
      abortRef.current?.abort();
      requestSeqRef.current += 1;
      setSource(null);
      setChunks([]);
      setPagination(null);
      setError(null);
      setHighlightMissed(false);
      return;
    }
    setSource(initialSource ?? null);
    setQueryInput("");
    setAppliedQuery("");
    setPage(1);
    void loadChunks(sourceId, 1, "", highlightLines);
  }, [sourceId, initialSource, highlightLines, reloadTick, loadChunks]);

  useEffect(() => {
    if (!highlightLines || loading || chunks.length === 0) return;
    const frame = window.requestAnimationFrame(() => {
      highlightedChunkRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [highlightLines, loading, chunks]);

  const scheduleSearch = (nextRaw: string) => {
    setQueryInput(nextRaw);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (!sourceId) return;
    const trimmed = nextRaw.trim();
    if (!trimmed) {
      if (appliedQuery) {
        setAppliedQuery("");
        setPage(1);
        void loadChunks(sourceId, 1, "");
      }
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      setAppliedQuery(trimmed);
      setPage(1);
      void loadChunks(sourceId, 1, trimmed);
    }, 300);
  };

  const handleCopyChunk = async (chunk: SourceChunkItem) => {
    try {
      await navigator.clipboard.writeText(chunk.content);
      setCopiedChunkId(chunk.id);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedChunkId((curr) => (curr === chunk.id ? null : curr));
      }, 1600);
    } catch {
      return;
    }
  };

  const formatMeta = source ? getSourceFormatMeta(source) : null;
  const isCodeSource = formatMeta?.label === "CODE";
  const pageWindow = pagination
    ? buildPageWindow(pagination.page, pagination.totalPages)
    : [];

  return (
    <Drawer
      side="right"
      open={sourceId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerBackdrop />
      <DrawerContent initialFocus="content" className="w-[min(780px,92vw)]">
        <div className="flex min-h-[52px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {formatMeta && (
              <span
                className={cn(
                  "flex h-6 w-9 shrink-0 items-center justify-center rounded-md font-mono text-[10.5px] font-semibold",
                  formatMeta.bg,
                  formatMeta.text,
                )}
              >
                {formatMeta.label}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <DrawerTitle className="truncate text-[14.5px] font-semibold text-[#0F0F10]">
                  {source?.name ?? sourceId ?? "原文预览"}
                </DrawerTitle>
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
                    L{highlightLines.from}
                    {highlightLines.to !== highlightLines.from
                      ? `-L${highlightLines.to}`
                      : ""}
                  </Badge>
                )}
              </div>
              <DrawerDescription className="truncate font-sans text-[11.5px] text-[#6B7280]">
                {source ? (
                  <>
                    {localizeParserName(source.metadata?.parser)} ·{" "}
                    {getNumericMeta(source, "chunkCount") ||
                      pagination?.total ||
                      0}{" "}
                    段原文
                    {getNumericMeta(source, "char_count") > 0
                      ? ` · ${formatCompactCharCount(getNumericMeta(source, "char_count"))}`
                      : ""}
                    {formatSourceSubtitle(source)
                      ? ` · ${formatSourceSubtitle(source)}`
                      : ""}
                  </>
                ) : (
                  "正在加载原始资料信息..."
                )}
              </DrawerDescription>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {source && onSyncSource && (
              <Button
                variant="outline"
                size="xs"
                disabled={syncing}
                onClick={() => onSyncSource(source)}
              >
                <RefreshCw
                  size={12}
                  className={syncing ? "animate-spin" : ""}
                  aria-hidden="true"
                />
                重新同步
              </Button>
            )}
            <DrawerClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭原文预览抽屉"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </DrawerClose>
          </div>
        </div>

        <div className="flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-5">
          <form
            className="flex min-w-0 flex-1 items-center"
            onSubmit={(e) => {
              e.preventDefault();
              if (debounceTimerRef.current !== null) {
                window.clearTimeout(debounceTimerRef.current);
                debounceTimerRef.current = null;
              }
              if (!sourceId) return;
              const q = queryInput.trim();
              setAppliedQuery(q);
              setPage(1);
              void loadChunks(sourceId, 1, q);
            }}
          >
            <InputGroup className="h-7 max-w-sm flex-1 bg-white">
              <Search
                size={12}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="搜索原文内容"
                className="h-7 text-[12.5px]"
                value={queryInput}
                onValueChange={scheduleSearch}
                placeholder="搜索原文内容..."
              />
              <InputClear aria-label="清空原文搜索">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>
          </form>

          <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[#6B7280]">
            {pagination
              ? appliedQuery
                ? `命中 ${pagination.total} 段原文`
                : `共 ${pagination.total} 段原文`
              : ""}
          </span>
        </div>

        {highlightMissed && highlightLines && !loading && !error && (
          <div className="shrink-0 border-b border-[#FCD99B]/60 bg-[#FFF7E6] px-5 py-2 text-[12px] text-[#9A4A00]">
            未在前 400 段原文内定位到第 L{highlightLines.from}
            {highlightLines.to !== highlightLines.from
              ? `-L${highlightLines.to}`
              : ""}{" "}
            行，当前展示第 1 页；可使用上方搜索框快速定位。
          </div>
        )}

        <ScrollArea className="min-h-0 flex-1 bg-white">
          {loading ? (
            <div className="divide-y divide-[#ECEEF2] bg-white">
              {["s1", "s2", "s3", "s4"].map((id) => (
                <div key={id} className="flex flex-col gap-2.5 px-5 py-4">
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
                        page,
                        appliedQuery,
                        appliedQuery ? undefined : highlightLines,
                      )
                    }
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    重试
                  </Button>
                )}
              </div>
            </div>
          ) : chunks.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-14 text-center text-[#6B7280]">
              <Layers size={22} className="text-[#9CA3AF]" aria-hidden="true" />
              <div className="text-[13.5px] font-medium text-[#0F0F10]">
                {appliedQuery
                  ? `未找到包含「${appliedQuery}」的原文段落`
                  : "暂无原文内容"}
              </div>
              {appliedQuery && sourceId && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => scheduleSearch("")}
                >
                  清空搜索条件
                </Button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#ECEEF2] bg-white">
              {chunks.map((chunk) => {
                const locLabel = formatChunkLocation(chunk);
                const highlighted = chunkOverlapsLines(chunk, highlightLines);
                const charCount =
                  typeof chunk.metadata?.charCount === "number"
                    ? chunk.metadata.charCount
                    : chunk.content.length;
                const isCopied = copiedChunkId === chunk.id;
                return (
                  <div
                    key={chunk.id}
                    ref={highlighted ? highlightedChunkRef : undefined}
                    data-chunk-highlighted={highlighted ? "true" : undefined}
                    className={cn(
                      "group px-5 py-4 transition-colors duration-100",
                      highlighted
                        ? "border-[#3782FF] bg-[#E6F0FF]/45 shadow-[inset_0_0_0_1px_#3782FF]"
                        : "bg-white hover:bg-[#FAFBFD]",
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                        <span className="font-mono font-semibold tabular-nums text-[#1B5FD6]">
                          段落 #{chunk.chunkIndex + 1}
                        </span>
                        {locLabel && (
                          <span className="tabular-nums text-[#6B7280]">
                            {locLabel}
                          </span>
                        )}
                        {highlighted && (
                          <span className="rounded-md bg-[#E6F0FF] px-1.5 py-0.5 text-[11px] font-medium text-[#1B5FD6]">
                            命中引用行范围
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                          {charCount} 字
                        </span>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`复制段落 #${chunk.chunkIndex + 1}`}
                          className={cn(
                            "size-6 text-[#6B7280] transition-opacity duration-150 hover:text-[#0F0F10]",
                            isCopied
                              ? "opacity-100 text-[#007A33]"
                              : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                          )}
                          onClick={() => void handleCopyChunk(chunk)}
                        >
                          {isCopied ? (
                            <Check size={12} aria-hidden="true" />
                          ) : (
                            <Copy size={12} aria-hidden="true" />
                          )}
                        </Button>
                      </div>
                    </div>
                    <div
                      className={cn(
                        "whitespace-pre-wrap break-words text-[#1F2937]",
                        isCodeSource
                          ? "rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2.5 font-mono text-[12px] leading-relaxed"
                          : "text-[13.5px] leading-[1.68]",
                      )}
                    >
                      {renderHighlightedContent(chunk.content, appliedQuery)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>

        {pagination && pagination.totalPages > 1 && sourceId && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#EAECEF] bg-[#FAFAFB] px-5 py-2.5">
            <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
              第 {page} / {pagination.totalPages} 页 · 共 {pagination.total}{" "}
              段原文
            </span>
            <Pagination
              aria-label="原文分页导航"
              page={pagination.page}
              pageCount={pagination.totalPages}
              onPageChange={(next) => {
                setPage(next);
                void loadChunks(sourceId, next, appliedQuery);
              }}
            >
              <PaginationList>
                <PaginationItem>
                  <PaginationPrevious>上一页</PaginationPrevious>
                </PaginationItem>
                {pageWindow.map((entry, idx) =>
                  entry === "ellipsis" ? (
                    <PaginationItem key={`ellipsis-${idx}`}>
                      <PaginationEllipsis />
                    </PaginationItem>
                  ) : (
                    <PaginationItem key={entry}>
                      <PaginationLink page={entry}>{entry}</PaginationLink>
                    </PaginationItem>
                  ),
                )}
                <PaginationItem>
                  <PaginationNext>下一页</PaginationNext>
                </PaginationItem>
              </PaginationList>
            </Pagination>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}
