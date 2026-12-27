import { Layers, Loader2, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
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
      ? `第 ${lines.from} 行`
      : `第 ${lines.from}–${lines.to} 行`;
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
  const [queryInput, setQueryInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [page, setPage] = useState(1);

  const loadChunks = useCallback(
    async (
      targetSourceId: string,
      targetPage: number,
      q: string,
      autoFindRange?: SourceChunkHighlight | null,
    ) => {
      setLoading(true);
      setError(null);
      try {
        const pageSize = autoFindRange ? 50 : 15;
        const res = await listSourceChunks(config, kbId, targetSourceId, {
          page: targetPage,
          pageSize,
          q: q || undefined,
        });
        setSource(res.source);
        setChunks(res.chunks);
        setPagination(res.pagination);

        if (
          autoFindRange &&
          !res.chunks.some((c) => chunkOverlapsLines(c, autoFindRange)) &&
          res.pagination.totalPages > 1
        ) {
          const maxScan = Math.min(res.pagination.totalPages, 8);
          for (let nextP = 2; nextP <= maxScan; nextP += 1) {
            const scanRes = await listSourceChunks(
              config,
              kbId,
              targetSourceId,
              {
                page: nextP,
                pageSize,
              },
            );
            if (
              scanRes.chunks.some((c) => chunkOverlapsLines(c, autoFindRange))
            ) {
              setPage(nextP);
              setChunks(scanRes.chunks);
              setPagination(scanRes.pagination);
              break;
            }
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "加载原始资料切片失败");
        setChunks([]);
        setPagination(null);
      } finally {
        setLoading(false);
      }
    },
    [config, kbId],
  );

  useEffect(() => {
    if (!sourceId) {
      setSource(null);
      setChunks([]);
      setPagination(null);
      setError(null);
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
    const el = document.querySelector<HTMLElement>(
      '[data-chunk-highlighted="true"]',
    );
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightLines, loading, chunks]);

  const formatMeta = source ? getSourceFormatMeta(source) : null;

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
        <div className="flex items-start justify-between gap-3 border-b border-[#EAECEF] px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {formatMeta && (
              <span
                className={cn(
                  "mt-0.5 flex h-8 w-10 shrink-0 items-center justify-center rounded-lg font-mono text-[11px] font-bold",
                  formatMeta.bg,
                  formatMeta.text,
                )}
              >
                {formatMeta.label}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <DrawerTitle className="truncate text-[15px]">
                  {source?.name ?? sourceId ?? "原始资料切片"}
                </DrawerTitle>
                {source && (
                  <Badge
                    variant={
                      source.status === "ready"
                        ? "success"
                        : source.status === "error"
                          ? "destructive"
                          : "warning"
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
              <DrawerDescription className="mt-1 font-sans text-[12px] text-[#6B7280]">
                {source ? (
                  <>
                    {localizeParserName(source.metadata?.parser)} ·{" "}
                    {getNumericMeta(source, "chunkCount") ||
                      pagination?.total ||
                      0}{" "}
                    个分块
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
          <div className="flex shrink-0 items-center gap-1.5">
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
              aria-label="关闭资料切片预览抽屉"
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={16} aria-hidden="true" />
            </DrawerClose>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-5 py-2.5">
          <form
            className="flex min-w-0 flex-1 items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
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
                aria-label="搜索切片正文内容"
                className="h-7 text-[12.5px]"
                value={queryInput}
                onValueChange={(next) => {
                  setQueryInput(next);
                  if (!next.trim() && appliedQuery && sourceId) {
                    setAppliedQuery("");
                    setPage(1);
                    void loadChunks(sourceId, 1, "");
                  }
                }}
                placeholder="在分块内容中搜索关键词..."
              />
              <InputClear aria-label="清空切片搜索">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>
            <Button
              type="submit"
              variant="outline"
              size="xs"
              className="h-7 bg-white"
            >
              检索分块
            </Button>
          </form>

          <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
            {pagination
              ? appliedQuery
                ? `命中 ${pagination.total} 个分块`
                : `共 ${pagination.total} 个分块`
              : ""}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-white px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-[#6B7280]">
              <Loader2
                size={15}
                className="animate-spin text-[#3782FF]"
                aria-hidden="true"
              />
              正在加载解析切片...
            </div>
          ) : error ? (
            <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-[13px] text-[#B42318]">
              {error}
            </div>
          ) : chunks.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-14 text-center text-[#6B7280]">
              <Layers size={22} className="text-[#9CA3AF]" aria-hidden="true" />
              <div className="text-[13.5px] font-medium text-[#0F0F10]">
                {appliedQuery
                  ? `未找到包含「${appliedQuery}」的切片`
                  : "该资料暂无已解析切片"}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {chunks.map((chunk) => {
                const locLabel = formatChunkLocation(chunk);
                const highlighted = chunkOverlapsLines(chunk, highlightLines);
                const charCount =
                  typeof chunk.metadata?.charCount === "number"
                    ? chunk.metadata.charCount
                    : chunk.content.length;
                return (
                  <div
                    key={chunk.id}
                    data-chunk-highlighted={highlighted ? "true" : undefined}
                    className={cn(
                      "rounded-xl border p-3.5 transition-colors duration-100",
                      highlighted
                        ? "border-[#3782FF] bg-[#E6F0FF]/45 ring-2 ring-[#3782FF]/20"
                        : "border-[#EAECEF] bg-[#FAFAFB] hover:border-[#D1D5DB]",
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md bg-[#E6F0FF] px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-[#1B5FD6]">
                          #{chunk.chunkIndex + 1}
                        </span>
                        {locLabel && (
                          <span className="rounded-md border border-[#EAECEF] bg-white px-2 py-0.5 text-[11px] font-medium text-[#4B5563]">
                            {locLabel}
                          </span>
                        )}
                        {highlighted && (
                          <Badge variant="accent">命中引用行范围</Badge>
                        )}
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                        {charCount} 字
                      </span>
                    </div>
                    <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#1F2937]">
                      {chunk.content}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {pagination && pagination.totalPages > 1 && sourceId && (
          <div className="flex shrink-0 items-center justify-between border-t border-[#EAECEF] bg-[#FAFAFB] px-5 py-2.5">
            <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
              第 {page} / {pagination.totalPages} 页 · 共 {pagination.total}{" "}
              个分块
            </span>
            <Pagination
              aria-label="切片分页导航"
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
                <PaginationItem>
                  <PaginationLink page={pagination.page}>
                    {pagination.page}
                  </PaginationLink>
                </PaginationItem>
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
