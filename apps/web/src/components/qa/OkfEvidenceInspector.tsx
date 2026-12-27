import {
  ChevronLeft,
  ChevronRight,
  Code2,
  ExternalLink,
  FileCheck2,
  FileText,
  Layers,
  Link2,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { readKbSections } from "@/api";
import { MessageResponse } from "@/components/ai-elements";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ChatMetaDataPart,
  ChatToolHitSummary,
  EffectiveQaProfile,
  KbCitation,
  KbReadResponse,
} from "@/types";
import {
  extractDocSourceId,
  formatDurationMs,
  trustStatusMeta,
} from "./qa-helpers";

export type InspectorTab = "source" | "claims" | "trace";

interface OkfEvidenceInspectorProps {
  config: ApiConfig;
  citations: KbCitation[];
  activeIndex: number;
  profile: EffectiveQaProfile;
  toolHits: ChatToolHitSummary[];
  meta: ChatMetaDataPart | null;
  fallbackKbId?: string;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
  onOpenInWiki: (kbId: string, page: string, section?: string) => void;
}

export function OkfEvidenceInspector({
  config,
  citations,
  activeIndex,
  profile,
  toolHits,
  meta,
  fallbackKbId,
  onSelectIndex,
  onClose,
  onOpenInWiki,
}: OkfEvidenceInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>("source");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<KbReadResponse | null>(null);
  const [chunkTarget, setChunkTarget] = useState<{
    kbId: string;
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const safeIndex =
    citations.length > 0
      ? Math.max(0, Math.min(activeIndex, citations.length - 1))
      : -1;
  const activeCitation = safeIndex >= 0 ? citations[safeIndex] : null;
  const resolvedKbId = activeCitation?.kbId ?? fallbackKbId;

  useEffect(() => {
    if (!activeCitation || !resolvedKbId) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const sections = activeCitation.section ? [activeCitation.section] : ["_"];
    readKbSections(config, {
      kbId: resolvedKbId,
      page: activeCitation.page,
      sections,
      includeProvenance: true,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setData(null);
        setError(
          err instanceof Error ? err.message : "加载引用章节与溯源信息失败",
        );
        setLoading(false);
      });

    return () => controller.abort();
  }, [
    config,
    resolvedKbId,
    activeCitation?.page,
    activeCitation?.section,
    activeCitation,
  ]);

  const trust = trustStatusMeta(activeCitation?.trustStatus);
  const KbIcon =
    activeCitation?.kbMode === "code"
      ? Code2
      : activeCitation?.kbMode === "docs"
        ? FileText
        : Layers;

  const claimsCount = data?.provenance?.claims.length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#FAFAFB]">
      <div className="flex h-[48px] shrink-0 items-center justify-between gap-2 border-b border-[#EAECEF] bg-white px-3.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="text-[13px] font-semibold text-[#0F0F10]">
            证据与溯源
          </span>
          {citations.length > 0 && (
            <div className="ml-1 inline-flex items-center gap-0.5 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-1 py-0.5">
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-5"
                disabled={citations.length <= 1}
                aria-label="上一条引用"
                onClick={() =>
                  onSelectIndex(
                    (safeIndex - 1 + citations.length) % citations.length,
                  )
                }
              >
                <ChevronLeft size={12} aria-hidden="true" />
              </Button>
              <span className="px-1 font-mono text-[11px] tabular-nums text-[#4B5563]">
                {safeIndex + 1}/{citations.length}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-5"
                disabled={citations.length <= 1}
                aria-label="下一条引用"
                onClick={() =>
                  onSelectIndex((safeIndex + 1) % citations.length)
                }
              >
                <ChevronRight size={12} aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="关闭证据检查器"
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </Button>
      </div>

      <div className="flex shrink-0 items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-3.5 py-2">
        <SegmentedControl
          value={tab}
          onValueChange={(value) => {
            if (value === "source" || value === "claims" || value === "trace") {
              setTab(value);
            }
          }}
        >
          <SegmentedControlItem value="source">原文</SegmentedControlItem>
          <SegmentedControlItem value="claims">
            Claims
            {claimsCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                {claimsCount}
              </span>
            )}
          </SegmentedControlItem>
          <SegmentedControlItem value="trace">
            轨迹
            {toolHits.length > 0 && (
              <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                {toolHits.length}
              </span>
            )}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-4 p-4">
          {tab === "trace" ? (
            <div className="flex flex-col gap-3">
              {meta && (
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#EAECEF] bg-white p-3">
                  <div>
                    <div className="text-[11px] text-[#6B7280]">推理模式</div>
                    <div className="mt-0.5 text-xs font-medium text-[#0F0F10]">
                      {meta.mode === "claude-agent-sdk"
                        ? "Claude Agent"
                        : "快速检索综合"}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#6B7280]">端到端耗时</div>
                    <div className="mt-0.5 font-mono text-xs tabular-nums text-[#0F0F10]">
                      {formatDurationMs(meta.latencyMs) || "-"}
                      {meta.ttftMs != null
                        ? ` · TTFT ${formatDurationMs(meta.ttftMs)}`
                        : ""}
                    </div>
                  </div>
                  {(meta.inputTokens != null || meta.outputTokens != null) && (
                    <div>
                      <div className="text-[11px] text-[#6B7280]">
                        Token 消耗
                      </div>
                      <div className="mt-0.5 font-mono text-xs tabular-nums text-[#0F0F10]">
                        In {meta.inputTokens ?? 0} / Out{" "}
                        {meta.outputTokens ?? 0}
                      </div>
                    </div>
                  )}
                  {meta.traceId && (
                    <div>
                      <div className="text-[11px] text-[#6B7280]">Trace ID</div>
                      <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#4B5563]">
                        {meta.traceId}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#374151]">
                <Search size={13} aria-hidden="true" />
                <span>全部检索命中 ({toolHits.length})</span>
              </div>

              {toolHits.length === 0 ? (
                <div className="rounded-xl border border-[#EAECEF] bg-white p-4 text-center text-xs text-[#6B7280]">
                  当前回答暂无结构化检索命中记录。
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {toolHits.map((hit, idx) => (
                    <button
                      key={`${hit.kbId}:${hit.page}:${hit.section ?? ""}:${idx}`}
                      type="button"
                      onClick={() =>
                        onOpenInWiki(hit.kbId, hit.page, hit.section)
                      }
                      className="flex cursor-pointer flex-col gap-1 rounded-xl border border-[#EAECEF] bg-white p-3 text-left transition-colors hover:border-[#B8D4FF] hover:bg-[#E6F0FF]/25"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[#0F0F10]">
                          #{idx + 1} {hit.title || hit.page}
                        </span>
                        <Badge
                          variant="accent"
                          className="shrink-0 font-mono text-[11px] tabular-nums"
                        >
                          {hit.score.toFixed(2)}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#6B7280]">
                        {hit.kbName && (
                          <span className="truncate font-medium text-[#374151]">
                            {hit.kbName}
                          </span>
                        )}
                        <span className="truncate font-mono">
                          {hit.page}
                          {hit.section ? `#${hit.section}` : ""}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : !activeCitation ? (
            <div className="rounded-xl border border-[#EAECEF] bg-white p-6 text-center text-xs text-[#6B7280]">
              点击回答中的行内引用编号（如 [1]）或底部来源条目，即可在此核验完整
              OKF 章节、Grounded Claims 与原始资料切片。
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2.5 rounded-xl border border-[#EAECEF] bg-white p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Badge variant="accent" className="font-mono tabular-nums">
                      [{activeCitation.index ?? safeIndex + 1}]
                    </Badge>
                    <Badge
                      variant="secondary"
                      className="max-w-[140px] gap-1 text-[11px]"
                    >
                      <KbIcon
                        size={11}
                        className="shrink-0"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        {activeCitation.kbName ?? resolvedKbId ?? "知识库"}
                      </span>
                    </Badge>
                  </div>
                  <Badge variant={trust.variant} className="gap-1 text-[11px]">
                    <span
                      className={cn("size-1.5 rounded-full", trust.dotClass)}
                      aria-hidden="true"
                    />
                    {trust.label}
                  </Badge>
                </div>

                <div>
                  <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                    {activeCitation.title ?? activeCitation.page}
                  </div>
                  <div className="mt-0.5 break-all font-mono text-[11.5px] text-[#6B7280]">
                    {activeCitation.page}
                    {activeCitation.section ? `#${activeCitation.section}` : ""}
                  </div>
                </div>

                {(activeCitation.verifiedAt || activeCitation.generatedAt) && (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[#6B7280]">
                    {activeCitation.verifiedAt && (
                      <span className="inline-flex items-center gap-1 text-[#007A33]">
                        <ShieldCheck size={11} aria-hidden="true" />
                        核验于{" "}
                        {new Date(activeCitation.verifiedAt).toLocaleDateString(
                          "zh-CN",
                        )}
                      </span>
                    )}
                    {activeCitation.generatedAt && (
                      <span>
                        编译于{" "}
                        {new Date(
                          activeCitation.generatedAt,
                        ).toLocaleDateString("zh-CN")}
                      </span>
                    )}
                  </div>
                )}

                {resolvedKbId && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() =>
                        onOpenInWiki(
                          resolvedKbId,
                          activeCitation.page,
                          activeCitation.section,
                        )
                      }
                    >
                      <ExternalLink size={12} aria-hidden="true" />在 Wiki
                      中打开
                    </Button>
                  </div>
                )}
              </div>

              {loading && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-[#EAECEF] bg-white p-4">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-5/6" />
                  <Skeleton className="h-24 w-full" />
                </div>
              )}

              {error && (
                <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-xs text-[#B42318]">
                  {error}
                </div>
              )}

              {!loading && !error && tab === "source" && (
                <div className="flex flex-col gap-3">
                  {activeCitation.sources &&
                    activeCitation.sources.length > 0 && (
                      <div className="flex flex-col gap-1.5 rounded-xl border border-[#EAECEF] bg-white p-3">
                        <div className="text-[11px] font-semibold text-[#6B7280]">
                          {profile === "code"
                            ? "代码与仓库定位"
                            : "原始证据 URI"}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {activeCitation.sources.map((src) => {
                            const docSourceId = extractDocSourceId(src);
                            if (resolvedKbId && docSourceId) {
                              return (
                                <button
                                  key={src}
                                  type="button"
                                  onClick={() =>
                                    setChunkTarget({
                                      kbId: resolvedKbId,
                                      sourceId: docSourceId,
                                      highlightLines:
                                        parseEvidenceLineRange(src),
                                    })
                                  }
                                  className="cursor-pointer rounded-md border border-[#B8D4FF] bg-[#E6F0FF]/60 px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                                >
                                  {src}
                                </button>
                              );
                            }
                            return (
                              <code
                                key={src}
                                className="break-all rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 font-mono text-[11px] text-[#374151]"
                              >
                                {src}
                              </code>
                            );
                          })}
                        </div>
                      </div>
                    )}

                  {data && data.sections.length > 0 ? (
                    data.sections.map((sec) => {
                      const isAnchored =
                        activeCitation.section &&
                        sec.section === activeCitation.section;
                      return (
                        <div
                          key={sec.section}
                          className={cn(
                            "rounded-xl border bg-white p-3.5",
                            isAnchored
                              ? "border-[#B8D4FF] bg-[#E6F0FF]/15"
                              : "border-[#EAECEF]",
                          )}
                        >
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span className="text-[13px] font-semibold text-[#0F0F10]">
                              {sec.heading ?? sec.section}
                            </span>
                            <code className="rounded bg-[#E6F0FF] px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6]">
                              #{sec.section}
                            </code>
                          </div>
                          <div className="text-[13px] leading-relaxed text-[#1F2937]">
                            <MessageResponse
                              mode="static"
                              linkSafety={{ enabled: false }}
                            >
                              {sec.content}
                            </MessageResponse>
                          </div>
                        </div>
                      );
                    })
                  ) : activeCitation.excerpt ? (
                    <div className="rounded-xl border border-[#EAECEF] bg-white p-3.5 text-[13px] leading-relaxed text-[#374151]">
                      {activeCitation.excerpt}
                    </div>
                  ) : null}
                </div>
              )}

              {!loading && !error && tab === "claims" && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#374151]">
                    <FileCheck2 size={13} aria-hidden="true" />
                    <span>
                      Grounded Claims ({data?.provenance?.claims.length ?? 0})
                    </span>
                  </div>

                  {!data?.provenance || data.provenance.claims.length === 0 ? (
                    <div className="rounded-xl border border-[#EAECEF] bg-white p-4 text-center text-xs text-[#6B7280]">
                      该页面暂未关联 Grounded Claims。
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {data.provenance.claims.map((claim) => (
                        <div
                          key={claim.id}
                          className="rounded-xl border border-[#EAECEF] bg-white p-3"
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <code className="rounded bg-[#F1F2F4] px-1.5 py-0.5 font-mono text-[11px] text-[#374151]">
                              {claim.id}
                            </code>
                            <Badge
                              variant={trust.variant}
                              className="text-[11px]"
                            >
                              {trust.label}
                            </Badge>
                          </div>
                          {claim.statement && (
                            <p className="m-0 mb-2 text-[13px] leading-relaxed text-[#0F0F10]">
                              {claim.statement}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-1.5">
                            {claim.evidence.map((ev) => {
                              const docSourceId = extractDocSourceId(
                                ev.resource,
                              );
                              if (resolvedKbId && docSourceId) {
                                return (
                                  <button
                                    key={`${ev.resource}-${ev.version}`}
                                    type="button"
                                    onClick={() =>
                                      setChunkTarget({
                                        kbId: resolvedKbId,
                                        sourceId: docSourceId,
                                        highlightLines: parseEvidenceLineRange(
                                          ev.resource,
                                        ),
                                      })
                                    }
                                    className="cursor-pointer rounded border border-[#B8D4FF] bg-[#E6F0FF]/60 px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                                  >
                                    {ev.resource}
                                  </button>
                                );
                              }
                              return (
                                <code
                                  key={`${ev.resource}-${ev.version}`}
                                  className="break-all rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#4B5563]"
                                >
                                  {ev.resource}
                                </code>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {data?.provenance && data.provenance.sources.length > 0 && (
                    <>
                      <Separator />
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#374151]">
                          <Link2 size={13} aria-hidden="true" />
                          <span>
                            OKF 证据源 ({data.provenance.sources.length})
                          </span>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          {data.provenance.sources.map((src) => {
                            const docSourceId = extractDocSourceId(
                              src.resource,
                            );
                            return (
                              <div
                                key={`${src.id ?? ""}-${src.resource}`}
                                className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-2.5 py-1.5"
                              >
                                {resolvedKbId && docSourceId ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setChunkTarget({
                                        kbId: resolvedKbId,
                                        sourceId: docSourceId,
                                        highlightLines: parseEvidenceLineRange(
                                          src.resource,
                                        ),
                                      })
                                    }
                                    className="cursor-pointer font-mono text-[11px] text-[#1B5FD6] hover:underline"
                                  >
                                    {src.resource}
                                  </button>
                                ) : (
                                  <code className="break-all font-mono text-[11px] text-[#374151]">
                                    {src.resource}
                                  </code>
                                )}
                                {src.label && (
                                  <span className="text-xs text-[#6B7280]">
                                    {src.label}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </ScrollArea>

      {chunkTarget && (
        <SourceChunkDrawer
          config={config}
          kbId={chunkTarget.kbId}
          sourceId={chunkTarget.sourceId}
          highlightLines={chunkTarget.highlightLines}
          onClose={() => setChunkTarget(null)}
        />
      )}
    </div>
  );
}
