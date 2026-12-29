import {
  BookPlus,
  CheckCircle2,
  ExternalLink,
  Flag,
  Play,
  RotateCcw,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  createKbFaqFromFeedback,
  listKbFeedback,
  updateKbFeedback,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import type {
  ApiConfig,
  ChatFeedback,
  ChatFeedbackTag,
  ChatGovernanceStatus,
} from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

type FeedbackFilter = "pending" | ChatGovernanceStatus | "all";
const TAGS: Record<ChatFeedbackTag, string> = {
  content_stale: "内容已过期",
  citation_inaccurate: "引用不准",
  incomplete: "回答不全",
  ungrounded: "缺少依据",
  unclear: "表达不清晰",
  other: "其他问题",
};
const STATUS: Record<
  ChatGovernanceStatus,
  [string, "warning" | "accent" | "success", string]
> = {
  open: ["待处理", "warning", "已重新打开该反馈工单"],
  triaged: ["已分诊", "accent", "已标记为分诊中"],
  resolved: ["已解决", "success", "已标记为已解决"],
};
const CONV_F: Q.FieldSpec[] = [
  [
    "q",
    "标准问题（留空则自动使用原提问）",
    "输入提炼后的标准问题，或留空自动提取原提问",
  ],
  ["a", "标准答案", "填写准确、可直接复用的标准答案...", "r5 req"],
  ["src", "关联 OKF 文档路径（可选）", "例如：architecture/auth.md", "mono"],
];
const EMPTY: ChatFeedback[] = [];
const DOC_CLS =
  "rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs text-blue-600 hover:border-blue-300 hover:bg-blue-50/50";

interface KbFeedbackQueueProps {
  config: ApiConfig;
  kbId: string;
  canGovern: boolean;
  canCompile: boolean;
  compileBusy: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  highlightFeedbackId?: string | null;
  onTriggerCompile: () => void;
  onNavigateWiki: (pagePath: string, openProvenance?: boolean) => void;
  onOpenCountChange?: (count: number) => void;
  onFeedbackUpdated?: () => void;
  onFaqCreated?: () => void;
  onNotify: Q.NotifyFn;
}

export function KbFeedbackQueue(p: KbFeedbackQueueProps) {
  const { config, kbId, canGovern, onNotify } = p;
  const [filter, setFilter] = useState<FeedbackFilter>("pending");
  const [busyId, runBusy] = Q.useBusy(onNotify);
  const [conv, setConv] = useState<ChatFeedback | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const scrolledRef = useRef<string | null>(null);
  const openCb = useRef(p.onOpenCountChange);
  openCb.current = p.onOpenCountChange;

  const syncOpen = (list: ChatFeedback[]) =>
    openCb.current?.(
      list.filter((i) => i.governanceStatus !== "resolved").length,
    );
  useEffect(() => {
    if (!canGovern) openCb.current?.(0);
  }, [canGovern, p.refreshSignal]);

  const [items, setItems, loading] = Q.useLoad(
    p,
    EMPTY,
    async () => {
      const r = await listKbFeedback(config, kbId, {
        rating: "down",
        pageSize: 100,
      });
      syncOpen(r.feedback);
      return r.feedback;
    },
    "加载问答反馈工单失败",
    canGovern,
  );

  useEffect(() => {
    const id = p.highlightFeedbackId;
    const t = id ? items.find((i) => i.id === id) : null;
    if (!id || !t) return;
    if (
      (filter === "pending" && t.governanceStatus === "resolved") ||
      (filter !== "all" &&
        filter !== "pending" &&
        t.governanceStatus !== filter)
    )
      return setFilter("all");
    if (scrolledRef.current === id) return;
    const el = rowRefs.current.get(id);
    if (el) {
      scrolledRef.current = id;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [p.highlightFeedbackId, items, filter]);

  const resolvedCount = items.filter(
    (i) => i.governanceStatus === "resolved",
  ).length;
  const pendingCount = items.length - resolvedCount;
  const visible = items.filter((i) =>
    filter === "all"
      ? true
      : filter === "pending"
        ? i.governanceStatus !== "resolved"
        : i.governanceStatus === filter,
  );
  const patch = (id: string, next: ChatFeedback) =>
    setItems((prev) => {
      const list = prev.map((e) => (e.id === id ? next : e));
      syncOpen(list);
      return list;
    });

  const setStatus = (item: ChatFeedback, next: ChatGovernanceStatus) =>
    canGovern &&
    void runBusy(
      item.id,
      async () => {
        patch(
          item.id,
          await updateKbFeedback(config, kbId, item.id, {
            governanceStatus: next,
          }),
        );
        p.onFeedbackUpdated?.();
        onNotify(STATUS[next][2], "success");
      },
      "更新反馈状态失败",
    );

  const onConvert = (v: Record<string, string>) => {
    if (!canGovern || !conv) return;
    const q = (v.q ?? "").trim();
    const sp = (v.src ?? "").trim();
    const t = conv;
    void runBusy(
      "conv",
      async () => {
        const r = await createKbFaqFromFeedback(config, kbId, {
          feedbackId: t.id,
          ...(q ? { question: q } : {}),
          answer: v.a.trim(),
          ...(sp ? { sourcePage: sp } : {}),
          resolveFeedback: true,
        });
        patch(t.id, r.feedback ?? { ...t, governanceStatus: "resolved" });
        setConv(null);
        p.onFeedbackUpdated?.();
        p.onFaqCreated?.();
        onNotify("已转为标准问答 FAQ 并解决该反馈", "success");
      },
      "转换为标准问答 FAQ 失败",
    );
  };

  const renderItem = (item: ChatFeedback) => {
    const [statusLabel, statusVariant] = STATUS[item.governanceStatus];
    const res = item.governanceStatus === "resolved";
    const busy = busyId === item.id;
    const doc = item.targetPage?.trim() || null;
    const title = doc
      ? (p.pageTitleMap.get(normalizeWikiPath(doc)) ?? doc)
      : null;
    const hi =
      p.highlightFeedbackId === item.id
        ? "bg-blue-50/50 shadow-[inset_3px_0_0_0_#3782FF] hover:bg-blue-50/50"
        : "";
    const st = (s: ChatGovernanceStatus) => () => setStatus(item, s);
    const navDoc = () => doc && p.onNavigateWiki(doc, true);
    const b = Q.btn;
    const btns = (
      <>
        {doc && b("去文档修订", navDoc, ExternalLink)}
        {p.canCompile &&
          !res &&
          b("增量重编", p.onTriggerCompile, Play, p.compileBusy)}
        {item.governanceStatus === "open" &&
          b("标记分诊", st("triaged"), Flag, busy)}
        {!res && b("转为 FAQ", () => setConv(item), BookPlus, busy, "muted")}
        {!res && b("标记已解决", st("resolved"), CheckCircle2, busy, "muted")}
        {res && b("重新打开", st("open"), RotateCcw, busy, "ghost")}
      </>
    );
    return (
      <div
        key={item.id}
        ref={(n) => void rowRefs.current.set(item.id, n)}
        className={`${Q.CLS.row} ${hi}`}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {res ? (
              Q.dot("bg-emerald-500", statusLabel, "text-slate-600")
            ) : (
              <Badge variant={statusVariant}>{statusLabel}</Badge>
            )}
            {(item.tags.length > 0 ? item.tags : [null]).map((t) => (
              <span
                key={t ?? "d"}
                className={`inline-flex rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs ${t ? "font-medium text-slate-700" : "text-slate-500"}`}
              >
                {t ? (TAGS[t] ?? t) : "问答点踩"}
              </span>
            ))}
            <span className={`${Q.CLS.mono} text-slate-400`}>
              · {formatRelativeTime(item.createdAt)}
            </span>
          </div>
          <p
            className={
              item.comment
                ? "text-[13px] text-slate-900"
                : "text-xs text-slate-500"
            }
          >
            {item.comment || "用户未填写额外备注"}
          </p>
          {doc && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-slate-500">关联文档：</span>
              {Q.pageLink(
                title !== doc ? `${title} (${doc})` : doc,
                navDoc,
                DOC_CLS,
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {btns}
        </div>
      </div>
    );
  };

  const convBusy = busyId === "conv";
  const empty = !canGovern
    ? "仅编辑者及以上角色可处理"
    : filter === "pending"
      ? "暂无待处理反馈"
      : filter === "resolved"
        ? "暂无已解决反馈"
        : "暂无问答反馈";
  const fOpts: Array<readonly [FeedbackFilter, string]> = [
    ["pending", `待处理 (${pendingCount})`],
    ["all", `全部 (${items.length})`],
    ["resolved", `已解决 (${resolvedCount})`],
  ];
  const initConv = {
    q: conv?.comment?.trim() ?? "",
    a: "",
    src: conv?.targetPage?.trim() ?? "",
  };

  return (
    <Q.QualitySectionShell
      title="问答反馈"
      loading={canGovern && loading && items.length === 0}
      collapsed={!canGovern || visible.length === 0}
      empty={empty}
      total={items.length}
      summary={`${pendingCount} 条待处理 · 共 ${items.length} 条`}
      filter={
        canGovern ? [filter, setFilter, "按状态筛选问答反馈", fOpts] : undefined
      }
    >
      <div className="divide-y divide-slate-200">{visible.map(renderItem)}</div>
      <Q.Modal
        open={conv !== null}
        onClose={() => setConv(null)}
        title="将反馈转为标准问答 FAQ"
        desc="保存后将新增一条标准问答并自动将该反馈标记为已解决。"
        closeLabel="关闭转为 FAQ 弹窗"
        specs={CONV_F}
        initial={initConv}
        busy={convBusy}
        submitLabel={convBusy ? "转换中..." : "创建 FAQ 并解决反馈"}
        onSubmit={onConvert}
      >
        {conv && (conv.comment || conv.tags.length > 0) && (
          <div className={`px-3 py-2 text-xs text-slate-600 ${Q.CLS.box}`}>
            <div className="font-medium text-slate-900">原反馈上下文</div>
            {conv.comment && (
              <p className="mt-1 leading-relaxed">{conv.comment}</p>
            )}
            {conv.tags.length > 0 && (
              <div className="mt-1 text-slate-500">
                标签：{conv.tags.map((t) => TAGS[t] ?? t).join(" · ")}
              </div>
            )}
          </div>
        )}
      </Q.Modal>
    </Q.QualitySectionShell>
  );
}
