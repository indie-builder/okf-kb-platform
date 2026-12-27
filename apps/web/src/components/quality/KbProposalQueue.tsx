import { AlertTriangle, Check, ChevronRight, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import {
  ApiClientError,
  approveKbProposal,
  listKbProposals,
  rejectKbProposal,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import type { ApiConfig, KbProposal, KbProposalStatus } from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

type ProposalFilter = "open" | "all" | "approved" | "rejected";
const EMPTY: Record<ProposalFilter, string> = {
  open: "暂无待审批提案",
  approved: "暂无已合并提案",
  rejected: "暂无已驳回提案",
  all: "暂无修订提案",
};
const CLOSED: Record<
  Exclude<KbProposalStatus, "open">,
  [string, string, string]
> = {
  approved: ["bg-emerald-500", "已合并", "text-slate-600"],
  rejected: ["bg-red-600", "已驳回", "text-slate-500"],
  superseded: ["bg-slate-400", "已替代", "text-slate-500"],
};
const REJECT_F: Q.FieldSpec[] = [
  ["note", "驳回说明（可选）", "填写需要补充或修正的原因...", "r3"],
];
const INIT = { items: [] as KbProposal[], open: null as number | null };

interface KbProposalQueueProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onOpenCountChange?: (count: number) => void;
  onProposalApplied?: () => void;
  onNotify: Q.NotifyFn;
}

export function KbProposalQueue(p: KbProposalQueueProps) {
  const { config, kbId, canWritePages, onNotify } = p;
  const [filter, setFilter] = useState<ProposalFilter>("open");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [busyId, runBusy, setBusyId] = Q.useBusy(onNotify);
  const [conflict, setConflict] = useState<KbProposal | null>(null);
  const [reject, setReject] = useState<KbProposal | null>(null);
  const openCb = useRef(p.onOpenCountChange);
  openCb.current = p.onOpenCountChange;

  const [data, setData, loading] = Q.useLoad(
    p,
    INIT,
    async () => {
      const r = await listKbProposals(config, kbId, {
        status: "all",
        pageSize: 100,
      });
      const open =
        r.openCount ?? r.items.filter((e) => e.status === "open").length;
      openCb.current?.(open);
      return { items: r.items, open };
    },
    "加载修订提案队列失败",
  );

  const { items } = data;
  const cnt = (s: KbProposalStatus) =>
    items.filter((i) => i.status === s).length;
  const openCount = data.open ?? cnt("open");
  const visible =
    filter === "all" ? items : items.filter((i) => i.status === filter);

  const apply = (u: KbProposal) =>
    setData((prev) => {
      const next = prev.items.map((e) => (e.id === u.id ? u : e));
      const open = next.filter((e) => e.status === "open").length;
      openCb.current?.(open);
      return { items: next, open };
    });

  const approve = async (item: KbProposal, force = false) => {
    if (!canWritePages || busyId) return;
    setBusyId(item.id);
    try {
      apply(
        await approveKbProposal(
          config,
          kbId,
          item.id,
          force ? { force: true } : {},
        ),
      );
      p.onProposalApplied?.();
      onNotify(`已合入提案「${item.title || item.path}」`, "success");
    } catch (e) {
      if (
        !force &&
        e instanceof ApiClientError &&
        e.status === 409 &&
        (e.code === "version_conflict" || !e.code)
      )
        setConflict(item);
      else onNotify(Q.errMsg(e, "合入提案失败"), "error");
    } finally {
      setBusyId(null);
    }
  };

  const onReject = (v: Record<string, string>) => {
    if (!canWritePages || !reject) return;
    const note = (v.note ?? "").trim();
    const t = reject;
    void runBusy(
      t.id,
      async () => {
        apply(await rejectKbProposal(config, kbId, t.id, note ? { note } : {}));
        setReject(null);
        onNotify(`已驳回提案「${t.title || t.path}」`, "info");
      },
      "驳回提案失败",
    );
  };

  const toggle = (id: string) =>
    setExpanded(
      (s) => new Set(s.has(id) ? [...s].filter((x) => x !== id) : [...s, id]),
    );
  const delta = (a: number, d: number) => (
    <span className={`inline-flex shrink-0 gap-1.5 font-medium ${Q.CLS.mono}`}>
      <span className="text-emerald-700">+{a}</span>
      <span className="text-red-700">-{d}</span>
    </span>
  );

  const renderItem = (item: KbProposal) => {
    const exp = expanded.has(item.id);
    const busy = busyId === item.id;
    const title =
      item.title.trim() ||
      p.pageTitleMap.get(normalizeWikiPath(item.path)) ||
      item.path;
    const [diffLines, add, del] = Q.parseDiff(item.diffText);
    const drift =
      (item.preflightSummary?.staleCount ?? 0) +
      (item.preflightSummary?.unresolvedCount ?? 0);
    const closed = item.status === "open" ? null : CLOSED[item.status];
    const canAct = canWritePages && item.status === "open";
    const b = Q.btn;
    const btns = (
      <>
        {b(
          exp ? "收起变更" : "查看变更",
          () => toggle(item.id),
          ChevronRight,
          false,
          "out",
          exp ? "rotate-90" : "",
          exp,
        )}
        {canAct && b("驳回", () => setReject(item), null, busy, "danger")}
        {canAct &&
          b(
            "批准合入",
            () => void approve(item),
            busy ? Loader2 : Check,
            busy,
            "primary",
          )}
      </>
    );
    return (
      <div key={item.id} className="bg-white">
        <div className={Q.CLS.row}>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {closed ? (
                Q.dot(closed[0], closed[1], closed[2])
              ) : (
                <Badge variant="warning">待审批</Badge>
              )}
              {Q.pageLink(
                title,
                () => p.onNavigateWiki(item.path),
                "text-[13.5px]",
              )}
              <span className="truncate font-mono text-xs text-slate-500">
                {item.path}
              </span>
              {item.lintWarnings.length > 0 &&
                Q.dot(
                  "bg-amber-500",
                  `${item.lintWarnings.length} 项格式提醒`,
                  "font-medium text-amber-800",
                )}
              {drift > 0 &&
                Q.dot(
                  "bg-amber-500",
                  `${drift} 条依据待复核`,
                  "text-amber-800",
                )}
            </div>
            {item.summary.trim() && (
              <p className="text-[13px] text-slate-900">{item.summary}</p>
            )}
            {Q.meta([
              item.proposerEmail?.trim() || "Agent API Key",
              <span className={`${Q.CLS.mono} text-slate-400`}>
                {formatRelativeTime(item.createdAt)}
              </span>,
              (add > 0 || del > 0) && delta(add, del),
              item.reviewNote?.trim() && (
                <span className="truncate text-slate-600">
                  备注：{item.reviewNote}
                </span>
              ),
            ])}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {btns}
          </div>
        </div>
        {exp && (
          <div className="border-t border-slate-200 bg-white">
            {item.lintWarnings.length > 0 && (
              <div className="flex flex-col gap-1 border-b border-amber-200 bg-amber-50/50 px-4 py-2 text-xs text-amber-800 md:px-6">
                {item.lintWarnings.map((w, i) => (
                  <div
                    key={`${item.id}-${w.code}-${w.target ?? i}`}
                    className="flex items-center gap-1.5"
                  >
                    <AlertTriangle
                      size={12}
                      className="shrink-0 text-amber-500"
                    />
                    <span>{w.message}</span>
                  </div>
                ))}
              </div>
            )}
            <div
              className={`flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-1.5 text-slate-500 md:px-6 ${Q.CLS.mono}`}
            >
              <span className="truncate">{item.path}</span>
              {delta(add, del)}
            </div>
            <Q.DiffView
              lines={diffLines}
              keyPrefix={item.id}
              lineNums
              cls="max-h-[380px] py-1.5 text-xs leading-relaxed"
              empty="无文本差异内容。"
            />
          </div>
        )}
      </div>
    );
  };

  const fOpts: Array<readonly [ProposalFilter, string]> = [
    ["open", `待审批 (${openCount})`],
    ["all", `全部 (${items.length})`],
    ["approved", `已合并 (${cnt("approved")})`],
    ["rejected", `已驳回 (${cnt("rejected")})`],
  ];

  return (
    <>
      <Q.QualitySectionShell
        title="修订提案"
        loading={loading && items.length === 0}
        collapsed={visible.length === 0}
        empty={EMPTY[filter]}
        total={items.length}
        summary={`${openCount} 条待审批 · 共 ${items.length} 条`}
        filter={[filter, setFilter, "按状态筛选修订提案", fOpts]}
      >
        <div className="divide-y divide-slate-200">
          {visible.map(renderItem)}
        </div>
      </Q.QualitySectionShell>

      <Q.Confirm
        open={conflict !== null}
        onClose={() => setConflict(null)}
        title="检测到文档版本冲突"
        confirmLabel="强制合入"
        desc={`文档「${conflict?.path ?? ""}」在提案提交后已有新版本。是否强制覆盖并合入此提案？`}
        onConfirm={() => {
          const t = conflict;
          setConflict(null);
          if (t) void approve(t, true);
        }}
      />

      <Q.Modal
        open={reject !== null}
        onClose={() => setReject(null)}
        title="驳回修订提案"
        desc={reject?.title || reject?.path}
        closeLabel="关闭驳回提案弹窗"
        cls="max-w-md"
        specs={REJECT_F}
        busy={busyId !== null}
        variant="destructive"
        submitLabel={busyId !== null ? "提交中..." : "确认驳回"}
        onSubmit={onReject}
      />
    </>
  );
}
