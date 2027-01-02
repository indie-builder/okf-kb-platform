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
    "cursor-pointer rounded-[6px] border border-accent-border bg-accent px-2 py-0.5 font-mono text-[12px] text-accent-foreground transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:border-[var(--brand-blue)] hover:text-[var(--brand-blue-hover)]",
    "break-all rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 font-mono text-[12px] text-text-secondary",
  ],
  [
    "cursor-pointer rounded-[6px] border border-accent-border bg-accent px-1.5 py-0.5 font-mono text-[12px] text-accent-foreground transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:border-[var(--brand-blue)] hover:text-[var(--brand-blue-hover)]",
    "break-all rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-text-secondary",
  ],
  [
    "cursor-pointer font-mono text-[12px] text-accent-foreground transition-colors duration-[140ms] ease-[var(--ease-out)] hover:text-[var(--brand-blue-hover)] hover:underline",
    "break-all font-mono text-[12px] text-text-secondary",
  ],
];
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("zh-CN");
const SKELS = ["h-4 w-2/3", "h-3 w-full", "h-3 w-5/6", "h-24 w-full"];
const SUB = "mb-2 text-[12px] font-medium text-muted-foreground";
const EMPTY = "py-6 text-center text-[12px] text-muted-foreground";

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
    setSt({ loading: true, error: null, data: null });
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
          "回答方式",
          m.mode === "claude-agent-sdk" ? "Claude Agent" : "原文摘录",
          "text-[12px] font-medium text-foreground",
        ],
        [
          "端到端耗时",
          `${H.formatDurationMs(m.latencyMs) || "-"}${m.ttftMs != null ? ` · TTFT ${H.formatDurationMs(m.ttftMs)}` : ""}`,
          "font-mono text-[12px] tabular-nums text-foreground",
        ],
        (m.inputTokens != null || m.outputTokens != null) && [
          "Token 消耗",
          `In ${m.inputTokens ?? 0} / Out ${m.outputTokens ?? 0}`,
          "font-mono text-[12px] tabular-nums text-foreground",
        ],
        m.traceId && [
          "Trace ID",
          m.traceId,
          "truncate font-mono text-[12px] tabular-nums text-text-secondary",
        ],
      ].filter((r): r is [string, string, string] => Boolean(r))
    : [];

  const prov =
    st.data?.page === cit?.page && st.data?.kbId === kbId
      ? st.data?.provenance
      : undefined;
  const isFaq = cit?.page.startsWith("faq/");
  const doc = isFaq ? prov?.sources[0]?.resource : cit?.page;
  const canOpen = kbId && doc && doc.toLowerCase().endsWith(".md");
  const tabs: ReadonlyArray<[InspectorTab, string, number]> = [
    ["source", "原文", 0],
    ["claims", "依据", prov?.claims.length ?? 0],
    ["trace", "检索记录", p.toolHits.length],
  ];
  const step = (d: number) => () => p.onSelectIndex((idx + d + len) % len);

  const traceBody = (
    <div className="flex flex-col px-5 py-4">
      {metaRows.length > 0 && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-border-subtle pb-4">
          {metaRows.map(([l, v, c]) => (
            <div key={l}>
              <div className="text-[12px] text-muted-foreground">{l}</div>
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
          <div className="divide-y divide-border-subtle">
            {p.toolHits.map((h, i) => {
              const open = H.hitAction(
                h,
                p.citations,
                p.onOpenInWiki,
                (index) => {
                  p.onSelectIndex(index);
                  setTab("source");
                },
              );
              return (
                <button
                  key={`${h.kbId}:${h.page}:${h.section ?? ""}:${i}`}
                  type="button"
                  disabled={!open}
                  onClick={open}
                  className="flex w-full flex-col gap-1 rounded-[8px] px-2 py-2.5 text-left transition-colors duration-[140ms] ease-[var(--ease-out)] enabled:cursor-pointer enabled:hover:bg-surface-hover"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      <span className="mr-1.5 font-mono text-[12px] text-muted-foreground">
                        #{i + 1}
                      </span>
                      {h.title || h.page}
                    </span>
                    <span className="shrink-0 font-mono text-[12px] font-medium tabular-nums text-accent-foreground">
                      {h.score.toFixed(2)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                    {h.kbName && (
                      <span className="truncate text-text-secondary">
                        {h.kbName}
                      </span>
                    )}
                    <span className="truncate font-mono text-[12px] text-muted-foreground">
                      {h.page.startsWith("faq/")
                        ? "标准问答"
                        : h.page + (h.section ? `#${h.section}` : "")}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  const sourceBody = cit && (
    <div className="flex flex-col gap-4">
      {!isFaq && !!cit.sources?.length && (
        <div className="flex flex-col gap-1.5 border-b border-border-subtle pb-3.5">
          <div className="text-[12px] font-medium text-muted-foreground">
            {p.profile === "code" ? "代码与仓库定位" : "来源地址"}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {cit.sources.map((s) => evNode(s, s, 0))}
          </div>
        </div>
      )}
      {st.data?.sections.length ? (
        <div className="flex flex-col gap-3">
          {st.data.sections.map((sec) => (
            <div
              key={sec.section}
              className="rounded-[10px] border border-border-subtle bg-surface p-3.5 shadow-[var(--shadow-card)]"
            >
              {!isFaq && (
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold tracking-normal text-foreground">
                    {sec.heading ?? sec.section}
                  </span>
                  <code
                    className={`rounded-[6px] border px-1.5 py-0.5 font-mono text-[12px] ${cit.section && sec.section === cit.section ? "border-accent-border bg-accent text-accent-foreground" : "border-border-subtle bg-surface-subtle text-muted-foreground"}`}
                  >
                    #{sec.section}
                  </code>
                </div>
              )}
              <div className="text-[13px] leading-[1.7] text-foreground">
                <MessageResponse mode="static" linkSafety={{ enabled: false }}>
                  {sec.content}
                </MessageResponse>
              </div>
            </div>
          ))}
        </div>
      ) : cit.excerpt ? (
        <div className="rounded-[10px] border border-border-subtle bg-surface p-3.5 text-[13px] leading-[1.7] text-text-secondary shadow-[var(--shadow-card)]">
          {cit.excerpt}
        </div>
      ) : null}
    </div>
  );

  const claimsBody = cit && (
    <div className="flex flex-col gap-4">
      {!prov?.claims.length ? (
        <div className={EMPTY}>
          {isFaq
            ? canOpen
              ? "请打开关联文档核对原文与依据。"
              : "这条标准问答未关联文档。"
            : "这篇文档还没有关联核验依据。"}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {prov.claims.map((cl) => (
            <div
              key={cl.id}
              className="rounded-[10px] border border-border-subtle bg-surface p-3 shadow-[var(--shadow-card)]"
            >
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <code className="font-mono text-[12px] text-muted-foreground">
                  {cl.id}
                </code>
                <TrustDot
                  status={cit.trustStatus}
                  withLabel
                  className="text-[12px] text-muted-foreground"
                />
              </div>
              {cl.statement && (
                <p className="m-0 mb-2 text-[13px] leading-relaxed text-foreground">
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
        <div className="border-t border-border-subtle pt-4">
          <div className={SUB}>OKF 证据源 ({prov.sources.length})</div>
          <div className="divide-y divide-border-subtle">
            {prov.sources.map((src) => (
              <div
                key={`${src.id ?? ""}-${src.resource}`}
                className="flex flex-wrap items-center gap-1.5 py-2 first:pt-0 last:pb-0"
              >
                {evNode(src.resource, src.resource, 2)}
                {src.label && (
                  <span className="text-[12px] text-muted-foreground">
                    {src.label}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-subtle/60">
      <div className="flex h-[54px] shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/60 px-4">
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
                <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                  {n}
                </span>
              )}
            </SC.SegmentedControlItem>
          ))}
        </SC.SegmentedControl>
        <div className="flex shrink-0 items-center gap-1">
          {len > 0 && (
            <div className="inline-flex items-center gap-0.5 text-muted-foreground">
              {iconBtn(
                I.ChevronLeft,
                "上一条引用",
                step(-1),
                13,
                "size-6",
                len <= 1,
              )}
              <span className="min-w-[28px] text-center font-mono text-[12px] tabular-nums text-text-secondary">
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
          <div className="px-6 py-12 text-center text-[12px] leading-relaxed text-muted-foreground">
            选择回答中的引用编号或下方的来源，查看对应章节、核验依据和原始资料。
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="flex flex-col gap-2 border-b border-border-subtle px-5 pt-4 pb-3.5">
              {dotSep(
                [
                  <span
                    key="i"
                    className="font-mono text-[12px] font-semibold tabular-nums text-accent-foreground"
                  >
                    [{cit.index ?? idx + 1}]
                  </span>,
                  <span key="k" className="inline-flex items-center gap-1.5">
                    <KbModeIcon
                      mode={cit.kbMode}
                      size={11.5}
                      className="shrink-0 text-muted-foreground"
                    />
                    <span className="max-w-[160px] truncate font-medium text-text-secondary">
                      {cit.kbName ?? kbId ?? "知识库"}
                    </span>
                  </span>,
                  isFaq && "标准问答",
                  <TrustDot key="t" status={cit.trustStatus} withLabel />,
                ],
                "flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground",
              )}
              <div>
                <h3 className="m-0 text-[15px] font-semibold leading-snug tracking-normal text-foreground">
                  {cit.title ?? cit.page}
                </h3>
                {!isFaq && (
                  <div className="mt-1 break-all font-mono text-[12px] text-muted-foreground">
                    {cit.page}
                    {cit.section ? `#${cit.section}` : ""}
                  </div>
                )}
              </div>
              {(cit.verifiedAt || cit.generatedAt || canOpen) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[12px] tabular-nums text-muted-foreground">
                    {isFaq && doc && (
                      <span
                        title={doc}
                        className="inline-flex min-w-0 items-center gap-1"
                      >
                        <I.FileText
                          size={13}
                          className="shrink-0"
                          aria-hidden
                        />
                        <span className="truncate">
                          {doc.split("/").at(-1)?.replace(/\.md$/iu, "")}
                        </span>
                      </span>
                    )}
                    {cit.verifiedAt && (
                      <span className="inline-flex items-center gap-1 rounded-[6px] border border-ok-border bg-ok-bg px-1.5 py-0.5 font-medium text-ok">
                        <I.ShieldCheck size={11} aria-hidden />
                        核验于 {fmtDate(cit.verifiedAt)}
                      </span>
                    )}
                    {cit.generatedAt && (
                      <span>编译于 {fmtDate(cit.generatedAt)}</span>
                    )}
                  </div>
                  {canOpen && (
                    <button
                      type="button"
                      onClick={() =>
                        p.onOpenInWiki(
                          kbId,
                          doc,
                          isFaq ? undefined : cit.section,
                        )
                      }
                      className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium text-accent-foreground transition-[transform,scale,color,background-color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:bg-accent hover:text-[var(--brand-blue-hover)]"
                    >
                      在文档中打开
                      <I.ArrowUpRight size={12} aria-hidden />
                    </button>
                  )}
                </div>
              )}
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
                <div className="rounded-[8px] border border-err-border bg-err-bg px-3 py-2 text-[12px] text-err">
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
