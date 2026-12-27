import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Code2,
  FileText,
  Layers,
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
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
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
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[#EAECEF] bg-white px-4">
        <SegmentedControl
          value={tab}
          onValueChange={(value) => {
            if (value === "source" || value === "claims" || value === "trace") {
              setTab(value);
            }
          }}
        >
          <SegmentedControlItem value="source" className="px-2 py-0.5">
            原文
          </SegmentedControlItem>
          <SegmentedControlItem value="claims" className="px-2 py-0.5">
            Claims
            {claimsCount > 0 && (
              <span className="font-mono text-[10.5px] tabular-nums text-[#6B7280]">
                {claimsCount}
              </span>
            )}
          </SegmentedControlItem>
          <SegmentedControlItem value="trace" className="px-2 py-0.5">
            轨迹
            {toolHits.length > 0 && (
              <span className="font-mono text-[10.5px] tabular-nums text-[#6B7280]">
                {toolHits.length}
              </span>
            )}
          </SegmentedControlItem>
        </SegmentedControl>

        <div className="flex shrink-0 items-center gap-1">
          {citations.length > 0 && (
            <div className="inline-flex items-center gap-0.5 text-[#6B7280]">
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 text-[#6B7280] hover:text-[#0F0F10]"
                disabled={citations.length <= 1}
                aria-label="上一条引用"
                onClick={() =>
                  onSelectIndex(
                    (safeIndex - 1 + citations.length) % citations.length,
                  )
                }
              >
                <ChevronLeft size={13} aria-hidden="true" />
              </Button>
              <span className="min-w-[28px] text-center font-mono text-[11px] tabular-nums text-[#4B5563]">
                {safeIndex + 1}/{citations.length}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 text-[#6B7280] hover:text-[#0F0F10]"
                disabled={citations.length <= 1}
                aria-label="下一条引用"
                onClick={() =>
                  onSelectIndex((safeIndex + 1) % citations.length)
                }
              >
                <ChevronRight size={13} aria-hidden="true" />
              </Button>
            </div>
          )}

          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 text-[#6B7280] hover:text-[#0F0F10]"
            aria-label="关闭证据检查器"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {tab === "trace" ? (
          <div className="flex flex-col px-5 py-4">
            {meta && (
              <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-[#F1F2F4] pb-4">
                <div>
                  <div className="text-[11px] text-[#9CA3AF]">推理模式</div>
                  <div className="mt-0.5 text-xs font-medium text-[#0F0F10]">
                    {meta.mode === "claude-agent-sdk"
                      ? "Claude Agent"
                      : "快速检索综合"}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#9CA3AF]">端到端耗时</div>
                  <div className="mt-0.5 font-mono text-xs tabular-nums text-[#0F0F10]">
                    {formatDurationMs(meta.latencyMs) || "-"}
                    {meta.ttftMs != null
                      ? ` · TTFT ${formatDurationMs(meta.ttftMs)}`
                      : ""}
                  </div>
                </div>
                {(meta.inputTokens != null || meta.outputTokens != null) && (
                  <div>
                    <div className="text-[11px] text-[#9CA3AF]">Token 消耗</div>
                    <div className="mt-0.5 font-mono text-xs tabular-nums text-[#0F0F10]">
                      In {meta.inputTokens ?? 0} / Out {meta.outputTokens ?? 0}
                    </div>
                  </div>
                )}
                {meta.traceId && (
                  <div>
                    <div className="text-[11px] text-[#9CA3AF]">Trace ID</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#4B5563]">
                      {meta.traceId}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="pt-4">
              <div className="mb-2 text-[11.5px] font-medium text-[#6B7280]">
                全部检索命中 ({toolHits.length})
              </div>

              {toolHits.length === 0 ? (
                <div className="py-6 text-center text-xs text-[#9CA3AF]">
                  当前回答暂无结构化检索命中记录。
                </div>
              ) : (
                <div className="divide-y divide-[#F1F2F4]">
                  {toolHits.map((hit, idx) => (
                    <button
                      key={`${hit.kbId}:${hit.page}:${hit.section ?? ""}:${idx}`}
                      type="button"
                      onClick={() =>
                        onOpenInWiki(hit.kbId, hit.page, hit.section)
                      }
                      className="flex w-full cursor-pointer flex-col gap-1 py-2.5 text-left transition-colors duration-150 hover:bg-[#FAFAFB]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                          <span className="mr-1.5 font-mono text-[11px] text-[#9CA3AF]">
                            #{idx + 1}
                          </span>
                          {hit.title || hit.page}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[#1B5FD6]">
                          {hit.score.toFixed(2)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[11.5px] text-[#6B7280]">
                        {hit.kbName && (
                          <span className="truncate text-[#4B5563]">
                            {hit.kbName}
                          </span>
                        )}
                        <span className="truncate font-mono text-[11px] text-[#9CA3AF]">
                          {hit.page}
                          {hit.section ? `#${hit.section}` : ""}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : !activeCitation ? (
          <div className="px-6 py-12 text-center text-xs leading-relaxed text-[#9CA3AF]">
            点击回答中的上标引用（如 [1]）或底部引用来源，即可在此核验完整 OKF
            章节、Grounded Claims 与原始资料切片。
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="flex flex-col gap-2 border-b border-[#F1F2F4] px-5 pt-4 pb-3.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#6B7280]">
                <span className="font-mono text-[11.5px] font-semibold tabular-nums text-[#1B5FD6]">
                  [{activeCitation.index ?? safeIndex + 1}]
                </span>
                <span className="text-[#D1D5DB]">·</span>
                <KbIcon
                  size={11.5}
                  className="shrink-0 text-[#6B7280]"
                  aria-hidden="true"
                />
                <span className="max-w-[160px] truncate font-medium text-[#374151]">
                  {activeCitation.kbName ?? resolvedKbId ?? "知识库"}
                </span>
                <span className="text-[#D1D5DB]">·</span>
                <span className="inline-flex items-center gap-1">
                  <span
                    className={cn("size-1.5 rounded-full", trust.dotClass)}
                    aria-hidden="true"
                  />
                  <span>{trust.label}</span>
                </span>
              </div>

              <div>
                <h3 className="m-0 text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[#0F0F10]">
                  {activeCitation.title ?? activeCitation.page}
                </h3>
                <div className="mt-1 break-all font-mono text-[11.5px] text-[#6B7280]">
                  {activeCitation.page}
                  {activeCitation.section ? `#${activeCitation.section}` : ""}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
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
                      {new Date(activeCitation.generatedAt).toLocaleDateString(
                        "zh-CN",
                      )}
                    </span>
                  )}
                </div>

                {resolvedKbId && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenInWiki(
                        resolvedKbId,
                        activeCitation.page,
                        activeCitation.section,
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-[#1B5FD6] transition-colors duration-150 hover:text-[#256FE8]"
                  >
                    <span>在 Wiki 中打开</span>
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div className="px-5 py-4">
              {loading && (
                <div className="flex flex-col gap-2.5">
                  <Skeleton className="h-4 w-2/3" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-5/6" />
                  <Skeleton className="h-24 w-full" />
                </div>
              )}

              {error && (
                <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                  {error}
                </div>
              )}

              {!loading && !error && tab === "source" && (
                <div className="flex flex-col gap-4">
                  {activeCitation.sources &&
                    activeCitation.sources.length > 0 && (
                      <div className="flex flex-col gap-1.5 border-b border-[#F1F2F4] pb-3.5">
                        <div className="text-[11px] font-medium text-[#9CA3AF]">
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
                                  className="cursor-pointer rounded-md bg-[#EBF2FF] px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6] transition-colors duration-150 hover:bg-[#DCE9FF]"
                                >
                                  {src}
                                </button>
                              );
                            }
                            return (
                              <code
                                key={src}
                                className="break-all rounded-md bg-[#F5F7FA] px-2 py-0.5 font-mono text-[11px] text-[#374151]"
                              >
                                {src}
                              </code>
                            );
                          })}
                        </div>
                      </div>
                    )}

                  {data && data.sections.length > 0 ? (
                    <div className="divide-y divide-[#F1F2F4]">
                      {data.sections.map((sec) => {
                        const isAnchored =
                          activeCitation.section &&
                          sec.section === activeCitation.section;
                        return (
                          <div
                            key={sec.section}
                            className="py-3.5 first:pt-0 last:pb-0"
                          >
                            <div className="mb-2 flex items-center justify-between gap-2">
                              <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                                {sec.heading ?? sec.section}
                              </span>
                              <code
                                className={cn(
                                  "rounded px-1.5 py-0.5 font-mono text-[11px]",
                                  isAnchored
                                    ? "bg-[#EBF2FF] text-[#1B5FD6]"
                                    : "bg-[#F5F7FA] text-[#6B7280]",
                                )}
                              >
                                #{sec.section}
                              </code>
                            </div>
                            <div className="text-[13.5px] leading-[1.7] text-[#1A1B1E]">
                              <MessageResponse
                                mode="static"
                                linkSafety={{ enabled: false }}
                              >
                                {sec.content}
                              </MessageResponse>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : activeCitation.excerpt ? (
                    <div className="text-[13.5px] leading-[1.7] text-[#374151]">
                      {activeCitation.excerpt}
                    </div>
                  ) : null}
                </div>
              )}

              {!loading && !error && tab === "claims" && (
                <div className="flex flex-col gap-4">
                  {!data?.provenance || data.provenance.claims.length === 0 ? (
                    <div className="py-6 text-center text-xs text-[#9CA3AF]">
                      该页面暂未关联 Grounded Claims。
                    </div>
                  ) : (
                    <div className="divide-y divide-[#F1F2F4]">
                      {data.provenance.claims.map((claim) => (
                        <div
                          key={claim.id}
                          className="py-3 first:pt-0 last:pb-0"
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <code className="font-mono text-[11px] text-[#6B7280]">
                              {claim.id}
                            </code>
                            <span className="inline-flex items-center gap-1 text-[11px] text-[#6B7280]">
                              <span
                                className={cn(
                                  "size-1.5 rounded-full",
                                  trust.dotClass,
                                )}
                                aria-hidden="true"
                              />
                              {trust.label}
                            </span>
                          </div>
                          {claim.statement && (
                            <p className="m-0 mb-2 text-[13px] leading-relaxed text-[#1A1B1E]">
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
                                    className="cursor-pointer rounded bg-[#EBF2FF] px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6] transition-colors duration-150 hover:bg-[#DCE9FF]"
                                  >
                                    {ev.resource}
                                  </button>
                                );
                              }
                              return (
                                <code
                                  key={`${ev.resource}-${ev.version}`}
                                  className="break-all rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[11px] text-[#4B5563]"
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
                    <div className="border-t border-[#F1F2F4] pt-4">
                      <div className="mb-2 text-[11.5px] font-medium text-[#6B7280]">
                        OKF 证据源 ({data.provenance.sources.length})
                      </div>
                      <div className="divide-y divide-[#F1F2F4]">
                        {data.provenance.sources.map((src) => {
                          const docSourceId = extractDocSourceId(src.resource);
                          return (
                            <div
                              key={`${src.id ?? ""}-${src.resource}`}
                              className="flex flex-wrap items-center gap-1.5 py-2 first:pt-0 last:pb-0"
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
                  )}
                </div>
              )}
            </div>
          </div>
        )}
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
