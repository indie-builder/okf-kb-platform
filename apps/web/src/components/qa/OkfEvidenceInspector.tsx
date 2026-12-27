import * as I from "lucide-react";
import { useEffect, useState } from "react";
import { readKbSections } from "@/api";
import { MessageResponse } from "@/components/ai-elements/message";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as SC from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import type * as T from "@/types";
import { dotSep, iconBtn, KbModeIcon, TrustDot } from "./OkfInlineCitationTag";
import * as H from "./qa-helpers";

export type InspectorTab = "source" | "claims" | "trace";
const EV: ReadonlyArray<[string, string]> = [
  [
    "cursor-pointer rounded-md bg-[#EBF2FF] px-2 py-0.5 font-mono text-[11px] text-[#1B5FD6] transition-colors hover:bg-[#DCE9FF]",
    "break-all rounded-md bg-[#F5F7FA] px-2 py-0.5 font-mono text-[11px] text-[#374151]",
  ],
  [
    "cursor-pointer rounded bg-[#EBF2FF] px-1.5 py-0.5 font-mono text-[11px] text-[#1B5FD6] transition-colors hover:bg-[#DCE9FF]",
    "break-all rounded bg-[#F5F7FA] px-1.5 py-0.5 font-mono text-[11px] text-[#4B5563]",
  ],
  [
    "cursor-pointer font-mono text-[11px] text-[#1B5FD6] hover:underline",
    "break-all font-mono text-[11px] text-[#374151]",
  ],
];
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("zh-CN");
const SKELS = ["h-4 w-2/3", "h-3 w-full", "h-3 w-5/6", "h-24 w-full"];
const SUB = "mb-2 text-[11.5px] font-medium text-[#6B7280]";
const EMPTY = "py-6 text-center text-xs text-[#9CA3AF]";

export function OkfEvidenceInspector(p: {
  config: T.ApiConfig;
  citations: T.KbCitation[];
  activeIndex: number;
  profile: T.EffectiveQaProfile;
  toolHits: T.ChatToolHitSummary[];
  meta: T.ChatMetaDataPart | null;
  fallbackKbId?: string;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
  onOpenInWiki: H.WikiJumpFn;
}) {
  const [tab, setTab] = useState<InspectorTab>("source");
  const [st, setSt] = useState<{
    loading: boolean;
    error: string | null;
    data: T.KbReadResponse | null;
  }>({ loading: false, error: null, data: null });
  const [chunk, setChunk] = useState<{
    kbId: string;
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const len = p.citations.length;
  const idx = len ? Math.max(0, Math.min(p.activeIndex, len - 1)) : -1;
  const cit = idx >= 0 ? p.citations[idx] : null;
  const kbId = cit?.kbId ?? p.fallbackKbId;

  useEffect(() => {
    if (!cit || !kbId)
      return setSt({ loading: false, error: null, data: null });
    const ac = new AbortController();
    setSt((s) => ({ ...s, loading: true, error: null }));
    readKbSections(p.config, {
      kbId,
      page: cit.page,
      sections: [cit.section || "_"],
      includeProvenance: true,
      signal: ac.signal,
    })
      .then(
        (data) =>
          !ac.signal.aborted && setSt({ loading: false, error: null, data }),
      )
      .catch(
        (e: unknown) =>
          !ac.signal.aborted &&
          setSt({
            loading: false,
            data: null,
            error:
              e instanceof Error ? e.message : "加载引用章节与溯源信息失败",
          }),
      );
    return () => ac.abort();
  }, [p.config, kbId, cit]);

  const evNode = (res: string, key: string, v: 0 | 1 | 2) => {
    const id = H.extractDocSourceId(res);
    const [bCls, cCls] = EV[v];
    return kbId && id ? (
      <button
        key={key}
        type="button"
        className={bCls}
        onClick={() =>
          setChunk({
            kbId,
            sourceId: id,
            highlightLines: parseEvidenceLineRange(res),
          })
        }
      >
        {res}
      </button>
    ) : (
      <code key={key} className={cCls}>
        {res}
      </code>
    );
  };

  const m = p.meta;
  const metaRows = m
    ? [
        [
          "推理模式",
          m.mode === "claude-agent-sdk" ? "Claude Agent" : "快速检索综合",
          "text-xs font-medium text-[#0F0F10]",
        ],
        [
          "端到端耗时",
          `${H.formatDurationMs(m.latencyMs) || "-"}${m.ttftMs != null ? ` · TTFT ${H.formatDurationMs(m.ttftMs)}` : ""}`,
          "font-mono text-xs tabular-nums text-[#0F0F10]",
        ],
        (m.inputTokens != null || m.outputTokens != null) && [
          "Token 消耗",
          `In ${m.inputTokens ?? 0} / Out ${m.outputTokens ?? 0}`,
          "font-mono text-xs tabular-nums text-[#0F0F10]",
        ],
        m.traceId && [
          "Trace ID",
          m.traceId,
          "truncate font-mono text-[11px] tabular-nums text-[#4B5563]",
        ],
      ].filter((r): r is [string, string, string] => Boolean(r))
    : [];

  const prov = st.data?.provenance;
  const tabs: ReadonlyArray<[InspectorTab, string, number]> = [
    ["source", "原文", 0],
    ["claims", "Claims", prov?.claims.length ?? 0],
    ["trace", "轨迹", p.toolHits.length],
  ];
  const step = (d: number) => () => p.onSelectIndex((idx + d + len) % len);

  const traceBody = (
    <div className="flex flex-col px-5 py-4">
      {metaRows.length > 0 && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-[#F1F2F4] pb-4">
          {metaRows.map(([l, v, c]) => (
            <div key={l}>
              <div className="text-[11px] text-[#9CA3AF]">{l}</div>
              <div className={`mt-0.5 ${c}`}>{v}</div>
            </div>
          ))}
        </div>
      )}
      <div className="pt-4">
        <div className={SUB}>全部检索命中 ({p.toolHits.length})</div>
        {!p.toolHits.length ? (
          <div className={EMPTY}>当前回答暂无结构化检索命中记录。</div>
        ) : (
          <div className="divide-y divide-[#F1F2F4]">
            {p.toolHits.map((h, i) => (
              <button
                key={`${h.kbId}:${h.page}:${h.section ?? ""}:${i}`}
                type="button"
                onClick={() => p.onOpenInWiki(h.kbId, h.page, h.section)}
                className="flex w-full cursor-pointer flex-col gap-1 py-2.5 text-left transition-colors hover:bg-[#FAFAFB]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                    <span className="mr-1.5 font-mono text-[11px] text-[#9CA3AF]">
                      #{i + 1}
                    </span>
                    {h.title || h.page}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[#1B5FD6]">
                    {h.score.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[11.5px] text-[#6B7280]">
                  {h.kbName && (
                    <span className="truncate text-[#4B5563]">{h.kbName}</span>
                  )}
                  <span className="truncate font-mono text-[11px] text-[#9CA3AF]">
                    {h.page}
                    {h.section ? `#${h.section}` : ""}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const sourceBody = cit && (
    <div className="flex flex-col gap-4">
      {!!cit.sources?.length && (
        <div className="flex flex-col gap-1.5 border-b border-[#F1F2F4] pb-3.5">
          <div className="text-[11px] font-medium text-[#9CA3AF]">
            {p.profile === "code" ? "代码与仓库定位" : "原始证据 URI"}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {cit.sources.map((s) => evNode(s, s, 0))}
          </div>
        </div>
      )}
      {st.data?.sections.length ? (
        <div className="divide-y divide-[#F1F2F4]">
          {st.data.sections.map((sec) => (
            <div key={sec.section} className="py-3.5 first:pt-0 last:pb-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                  {sec.heading ?? sec.section}
                </span>
                <code
                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${cit.section && sec.section === cit.section ? "bg-[#EBF2FF] text-[#1B5FD6]" : "bg-[#F5F7FA] text-[#6B7280]"}`}
                >
                  #{sec.section}
                </code>
              </div>
              <div className="text-[13.5px] leading-[1.7] text-[#1A1B1E]">
                <MessageResponse mode="static" linkSafety={{ enabled: false }}>
                  {sec.content}
                </MessageResponse>
              </div>
            </div>
          ))}
        </div>
      ) : cit.excerpt ? (
        <div className="text-[13.5px] leading-[1.7] text-[#374151]">
          {cit.excerpt}
        </div>
      ) : null}
    </div>
  );

  const claimsBody = cit && (
    <div className="flex flex-col gap-4">
      {!prov?.claims.length ? (
        <div className={EMPTY}>该页面暂未关联 Grounded Claims。</div>
      ) : (
        <div className="divide-y divide-[#F1F2F4]">
          {prov.claims.map((cl) => (
            <div key={cl.id} className="py-3 first:pt-0 last:pb-0">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <code className="font-mono text-[11px] text-[#6B7280]">
                  {cl.id}
                </code>
                <TrustDot
                  status={cit.trustStatus}
                  withLabel
                  className="text-[11px] text-[#6B7280]"
                />
              </div>
              {cl.statement && (
                <p className="m-0 mb-2 text-[13px] leading-relaxed text-[#1A1B1E]">
                  {cl.statement}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {cl.evidence.map((e) =>
                  evNode(e.resource, `${e.resource}-${e.version}`, 1),
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!!prov?.sources.length && (
        <div className="border-t border-[#F1F2F4] pt-4">
          <div className={SUB}>OKF 证据源 ({prov.sources.length})</div>
          <div className="divide-y divide-[#F1F2F4]">
            {prov.sources.map((src) => (
              <div
                key={`${src.id ?? ""}-${src.resource}`}
                className="flex flex-wrap items-center gap-1.5 py-2 first:pt-0 last:pb-0"
              >
                {evNode(src.resource, src.resource, 2)}
                {src.label && (
                  <span className="text-xs text-[#6B7280]">{src.label}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 border-b border-[#EAECEF] bg-white px-4">
        <SC.SegmentedControl
          value={tab}
          onValueChange={(v) =>
            (v === "source" || v === "claims" || v === "trace") && setTab(v)
          }
        >
          {tabs.map(([v, l, n]) => (
            <SC.SegmentedControlItem key={v} value={v} className="px-2 py-0.5">
              {l}
              {n > 0 && (
                <span className="font-mono text-[10.5px] tabular-nums text-[#6B7280]">
                  {n}
                </span>
              )}
            </SC.SegmentedControlItem>
          ))}
        </SC.SegmentedControl>
        <div className="flex shrink-0 items-center gap-1">
          {len > 0 && (
            <div className="inline-flex items-center gap-0.5 text-[#6B7280]">
              {iconBtn(
                I.ChevronLeft,
                "上一条引用",
                step(-1),
                13,
                "size-6",
                len <= 1,
              )}
              <span className="min-w-[28px] text-center font-mono text-[11px] tabular-nums text-[#4B5563]">
                {idx + 1}/{len}
              </span>
              {iconBtn(
                I.ChevronRight,
                "下一条引用",
                step(1),
                13,
                "size-6",
                len <= 1,
              )}
            </div>
          )}
          {iconBtn(I.X, "关闭证据检查器", p.onClose)}
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {tab === "trace" ? (
          traceBody
        ) : !cit ? (
          <div className="px-6 py-12 text-center text-xs leading-relaxed text-[#9CA3AF]">
            点击回答中的上标引用（如 [1]）或底部引用来源，即可在此核验完整 OKF
            章节、Grounded Claims 与原始资料。
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="flex flex-col gap-2 border-b border-[#F1F2F4] px-5 pt-4 pb-3.5">
              {dotSep(
                [
                  <span
                    key="i"
                    className="font-mono text-[11.5px] font-semibold tabular-nums text-[#1B5FD6]"
                  >
                    [{cit.index ?? idx + 1}]
                  </span>,
                  <span key="k" className="inline-flex items-center gap-1.5">
                    <KbModeIcon
                      mode={cit.kbMode}
                      size={11.5}
                      className="shrink-0 text-[#6B7280]"
                    />
                    <span className="max-w-[160px] truncate font-medium text-[#374151]">
                      {cit.kbName ?? kbId ?? "知识库"}
                    </span>
                  </span>,
                  <TrustDot key="t" status={cit.trustStatus} withLabel />,
                ],
                "flex flex-wrap items-center gap-1.5 text-[12px] text-[#6B7280]",
              )}
              <div>
                <h3 className="m-0 text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[#0F0F10]">
                  {cit.title ?? cit.page}
                </h3>
                <div className="mt-1 break-all font-mono text-[11.5px] text-[#6B7280]">
                  {cit.page}
                  {cit.section ? `#${cit.section}` : ""}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                  {cit.verifiedAt && (
                    <span className="inline-flex items-center gap-1 text-[#007A33]">
                      <I.ShieldCheck size={11} aria-hidden />
                      核验于 {fmtDate(cit.verifiedAt)}
                    </span>
                  )}
                  {cit.generatedAt && (
                    <span>编译于 {fmtDate(cit.generatedAt)}</span>
                  )}
                </div>
                {kbId && (
                  <button
                    type="button"
                    onClick={() => p.onOpenInWiki(kbId, cit.page, cit.section)}
                    className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-[#1B5FD6] transition-colors hover:text-[#256FE8]"
                  >
                    在 Wiki 中打开
                    <I.ArrowUpRight size={12} aria-hidden />
                  </button>
                )}
              </div>
            </div>
            <div className="px-5 py-4">
              {st.loading && (
                <div className="flex flex-col gap-2.5">
                  {SKELS.map((c) => (
                    <Skeleton key={c} className={c} />
                  ))}
                </div>
              )}
              {st.error && (
                <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]">
                  {st.error}
                </div>
              )}
              {!st.loading &&
                !st.error &&
                (tab === "source" ? sourceBody : claimsBody)}
            </div>
          </div>
        )}
      </ScrollArea>

      {chunk && (
        <SourceChunkDrawer
          config={p.config}
          kbId={chunk.kbId}
          sourceId={chunk.sourceId}
          highlightLines={chunk.highlightLines}
          onClose={() => setChunk(null)}
        />
      )}
    </div>
  );
}
