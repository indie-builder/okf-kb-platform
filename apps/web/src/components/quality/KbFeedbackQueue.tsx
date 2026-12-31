import {
  BookPlus,
  CheckCircle2,
  ExternalLink,
  Flag,
  Play,
  RotateCcw,
} from "lucide-react";
import { useState } from "react";
import {
  getChatSession,
  createKbFaqFromFeedback,
  listKbFeedback,
  updateKbFeedback,
} from "@/api";
import { MessageResponse } from "@/components/ai-elements/message";
import { Badge } from "@/components/ui/badge";
import type {
  ApiConfig,
  ChatFeedback,
  ChatFeedbackTag,
  ChatGovernanceStatus,
} from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

type FeedbackFilter = "pending" | ChatGovernanceStatus | "all" | "selected";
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
  triaged: ["处理中", "accent", "已标记为分诊中"],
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
const DOC_CLS =
  "rounded-[5px] border border-[#E4E6EB] bg-white px-2 py-0.5 text-xs text-[#1D63DF] transition-colors duration-150 hover:border-[#C9DDFE] hover:bg-[#EEF4FF]";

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
  onFeedbackUpdated?: () => void;
  onFaqCreated?: () => void;
  onNotify: Q.NotifyFn;
}

export function KbFeedbackQueue(p: KbFeedbackQueueProps) {
  const { config, kbId, canGovern, onNotify } = p;
  const [filter, setFilter] = useState<FeedbackFilter>(
    p.highlightFeedbackId ? "selected" : "pending",
  );
  const [busyId, runBusy] = Q.useBusy(onNotify);
  const [conv, setConv] = useState<ChatFeedback | null>(null);
  const [original, setOriginal] = useState<{
    id: string;
    question: string;
    answer: string;
  } | null>(null);
  const queue = Q.useQueue(
    p,
    "问答反馈",
    filter,
    (opts) =>
      listKbFeedback(config, kbId, {
        ...opts,
        rating: "down",
        status: filter === "all" || filter === "selected" ? undefined : filter,
        feedbackId:
          filter === "selected"
            ? (p.highlightFeedbackId ?? undefined)
            : undefined,
      }),
    filter === "pending"
      ? "暂无待处理反馈"
      : filter === "resolved"
        ? "暂无已解决反馈"
        : "暂无问答反馈",
  );
  const inspect = (item: ChatFeedback, convert = false) => {
    if (original?.id === item.id) {
      if (convert) setConv(item);
      else setOriginal(null);
      return;
    }
    void runBusy(
      item.id,
      async () => {
        const { messages } = await getChatSession(config, item.sessionId);
        const idx = messages.findIndex((m) => m.id === item.messageId);
        const answer = messages[idx];
        if (!answer) throw new Error("未找到原问答。");
        const question =
          messages.find((m) => m.id === answer.parentMessageId) ??
          messages.slice(0, idx).findLast((m) => m.role === "user");
        setOriginal({
          id: item.id,
          question: question?.plainText ?? "",
          answer: answer.plainText,
        });
        if (convert) setConv(item);
      },
      "暂时无法读取原问答",
    );
  };
  const setStatus = (item: ChatFeedback, next: ChatGovernanceStatus) =>
    canGovern &&
    void runBusy(
      item.id,
      async () => {
        await updateKbFeedback(config, kbId, item.id, {
          governanceStatus: next,
        });
        queue.refresh();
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
        await createKbFaqFromFeedback(config, kbId, {
          feedbackId: t.id,
          ...(q ? { question: q } : {}),
          answer: v.a.trim(),
          ...(sp ? { sourcePage: sp } : {}),
          resolveFeedback: true,
        });
        queue.refresh();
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
        ? "bg-[#EEF4FF] text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE] hover:bg-[#EEF4FF]"
        : "";
    const st = (s: ChatGovernanceStatus) => () => setStatus(item, s);
    const navDoc = () => doc && p.onNavigateWiki(doc, true);
    const b = Q.btn;
    const btns = (
      <>
        {b(
          original?.id === item.id ? "收起问答" : "查看原问答",
          () => inspect(item),
          undefined,
          busy,
        )}
        {doc && b("核对文档", navDoc, ExternalLink)}
        {p.canCompile &&
          !res &&
          b("增量重编", p.onTriggerCompile, Play, p.compileBusy)}
        {item.governanceStatus === "open" &&
          b("开始处理", st("triaged"), Flag, busy)}
        {!res &&
          b("转为 FAQ", () => inspect(item, true), BookPlus, busy, "muted")}
        {!res && b("标记已解决", st("resolved"), CheckCircle2, busy, "muted")}
        {res && b("重新打开", st("open"), RotateCcw, busy, "ghost")}
      </>
    );
    return (
      <div key={item.id} className={`${Q.CLS.row} ${hi}`}>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {res ? (
              Q.dot("bg-[#00C352]", statusLabel, "font-medium text-[#007A33]")
            ) : (
              <Badge variant={statusVariant}>{statusLabel}</Badge>
            )}
            {(item.tags.length > 0 ? item.tags : [null]).map((t) => (
              <span
                key={t ?? "d"}
                className={`inline-flex rounded-[5px] border border-[#E4E6EB] bg-[#F7F8FA] px-2 py-0.5 text-xs ${t ? "font-medium text-[#474B54]" : "text-[#5C626E]"}`}
              >
                {t ? (TAGS[t] ?? t) : "回答有误"}
              </span>
            ))}
            <span className={`${Q.CLS.mono} text-[#666B76]`}>
              · {formatRelativeTime(item.createdAt)}
            </span>
          </div>
          <p
            className={
              item.comment
                ? "text-[13px] text-[#0F0F10]"
                : "text-xs text-[#5C626E]"
            }
          >
            {item.comment || "用户未填写额外备注"}
          </p>
          {original?.id === item.id && (
            <div className="mt-1 max-h-64 overflow-auto rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] p-3 text-[13px] leading-relaxed wrap-anywhere">
              <h3 className="mb-2 font-semibold whitespace-pre-wrap text-[#0F0F10]">
                {original.question || "原提问不可用"}
              </h3>
              <MessageResponse
                mode="static"
                className="h-auto space-y-2 text-[#474B54] [&_h3]:text-sm"
              >
                {original.answer || "未保存回答正文"}
              </MessageResponse>
            </div>
          )}
          {doc && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[#5C626E]">关联文档：</span>
              {Q.pageLink(title ?? doc, navDoc, DOC_CLS)}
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
  const filters: Array<readonly [FeedbackFilter, string]> = [
    ["pending", "待处理"],
    ["all", "全部状态"],
    ["open", "未处理"],
    ["triaged", "处理中"],
    ["resolved", "已解决"],
  ];
  if (p.highlightFeedbackId) filters.unshift(["selected", "指定反馈"]);
  const initConv = {
    q: conv?.id === original?.id ? (original?.question ?? "") : "",
    a: "",
    src: conv?.targetPage?.trim() ?? "",
  };

  return (
    <>
      {queue.toolbar(
        Q.filterSelect(
          filter,
          setFilter,
          filters,
          "按状态筛选问答反馈",
          "h-8 w-28",
        ),
        null,
        () => {
          queue.refresh();
          p.onFeedbackUpdated?.();
        },
      )}
      {queue.state || (
        <div className="divide-y divide-[#ECEEF2]">
          {queue.data?.feedback.map(renderItem)}
        </div>
      )}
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
          <div className={`px-3 py-2 text-xs text-[#474B54] ${Q.CLS.box}`}>
            <div className="font-medium text-[#0F0F10]">原反馈上下文</div>
            {conv.comment && (
              <p className="mt-1 leading-relaxed">{conv.comment}</p>
            )}
            {conv.tags.length > 0 && (
              <div className="mt-1 text-[#5C626E]">
                标签 · {conv.tags.map((t) => TAGS[t] ?? t).join(" · ")}
              </div>
            )}
          </div>
        )}
      </Q.Modal>
    </>
  );
}
