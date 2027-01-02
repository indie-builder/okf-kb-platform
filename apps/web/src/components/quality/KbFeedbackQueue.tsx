import { useQueryClient } from "@tanstack/react-query";
import {
  BookPlus,
  CheckCircle2,
  Flag,
  MessageSquare,
  RotateCcw,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ApiClientError,
  createKbFaqFromFeedback,
  getApiConnectionScope,
  getAuthSessionEpoch,
  getChatSession,
  updateKbFeedback,
} from "@/api";
import { MessageResponse } from "@/components/ai-elements/message";
import { PageState } from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import {
  invalidateQueryFamily,
  isKbPageWriteDenied,
  kbFeedbackQuery,
  purgeKbCache,
  purgeKbPageWriteCaches,
  qk,
  setKbPageWriteDenied,
  subscribeKbPageWriteDenied,
} from "@/lib/queries";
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
  "rounded-[6px] border border-border-subtle bg-surface px-2 py-0.5 text-[12px] text-accent-foreground transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] [@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent motion-reduce:active:scale-100";

interface KbFeedbackQueueProps {
  config: ApiConfig;
  kbId: string;
  canGovern: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  highlightFeedbackId?: string | null;
  onNavigateWiki: (pagePath: string, openProvenance?: boolean) => void;
  onFeedbackUpdated?: () => void;
  onFaqCreated?: () => void;
  onKbAccessDenied?: () => void;
  onNotify: Q.NotifyFn;
}

const isPermissionError = (error: unknown): error is ApiClientError =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

export function KbFeedbackQueue(p: KbFeedbackQueueProps) {
  const { config, kbId, canGovern, onNotify } = p;
  const queryClient = useQueryClient();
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
  const [modalResetKey, setModalResetKey] = useState(0);
  const [deniedSticky, setDeniedSticky] = useState<401 | 403 | null>(null);
  const persistedPageWriteDenied = useSyncExternalStore(
    subscribeKbPageWriteDenied,
    () => isKbPageWriteDenied(config, kbId),
    () => false,
  );
  const sessionSeqRef = useRef(0);
  const sessionAbortRef = useRef<AbortController | null>(null);
  const scopeKey = `${getApiConnectionScope(config)}:${kbId}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const prevScopeKeyRef = useRef(scopeKey);
  const onKbAccessDeniedRef = useRef(p.onKbAccessDenied);
  onKbAccessDeniedRef.current = p.onKbAccessDenied;
  const cancelSessionRead = useCallback(() => {
    sessionSeqRef.current += 1;
    sessionAbortRef.current?.abort();
    sessionAbortRef.current = null;
  }, []);
  const revokeAccess = useCallback(
    (status: 401 | 403, isCurrentScope: boolean) => {
      if (status === 403) {
        purgeKbPageWriteCaches(queryClient, config, kbId);
      } else {
        purgeKbCache(queryClient, config, kbId);
      }
      if (!isCurrentScope) return;
      cancelSessionRead();
      setDeniedSticky(status);
      setConv(null);
      setOriginal(null);
      setModalResetKey((k) => k + 1);
      if (status === 401) onKbAccessDeniedRef.current?.();
    },
    [queryClient, config, kbId, cancelSessionRead],
  );
  const handleMutationError = (
    error: unknown,
    authEpoch: number,
    writeScopeKey: string,
  ) => {
    if (getAuthSessionEpoch() !== authEpoch) return;
    if (isPermissionError(error)) {
      revokeAccess(
        error.status === 403 ? 403 : 401,
        scopeKeyRef.current === writeScopeKey,
      );
    }
    if (scopeKeyRef.current === writeScopeKey) throw error;
  };
  useEffect(() => cancelSessionRead, [cancelSessionRead]);
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    cancelSessionRead();
    setDeniedSticky(null);
    setConv(null);
    setOriginal(null);
    setModalResetKey((k) => k + 1);
  }, [scopeKey, cancelSessionRead]);
  const queue = Q.useQueue(
    p,
    "问答反馈",
    filter,
    (opts) =>
      kbFeedbackQuery(config, kbId, {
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
    {
      familyKey: qk.kbFeedback(config, kbId),
      onError: (error) => {
        if (!isPermissionError(error)) return;
        revokeAccess(error.status === 403 ? 403 : 401, true);
      },
    },
  );
  useEffect(() => {
    if (!queue.data || queue.isError || queue.isFetching) return;
    setDeniedSticky(null);
    setKbPageWriteDenied(config, kbId, false);
  }, [config, kbId, queue.data, queue.isError, queue.isFetching]);
  const queuePermissionDenied =
    !queue.isFetching && isPermissionError(queue.error);
  const accessBlocked =
    queuePermissionDenied || deniedSticky !== null || persistedPageWriteDenied;
  const isUnauthorized =
    deniedSticky === 401 ||
    (!queue.isFetching &&
      queue.error instanceof ApiClientError &&
      queue.error.status === 401);
  const activeConv = accessBlocked ? null : conv;
  const activeOriginal = accessBlocked ? null : original;
  const inspect = (item: ChatFeedback, convert = false) => {
    if (accessBlocked) return;
    if (original?.id === item.id) {
      if (convert) setConv(item);
      else setOriginal(null);
      return;
    }
    void runBusy(
      item.id,
      async () => {
        cancelSessionRead();
        const controller = new AbortController();
        sessionAbortRef.current = controller;
        const seq = sessionSeqRef.current;
        await getChatSession(config, item.sessionId, {
          signal: controller.signal,
        })
          .then(
            ({ messages }) => {
              if (sessionSeqRef.current !== seq || controller.signal.aborted)
                return;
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
            (error: unknown) => {
              if (sessionSeqRef.current !== seq || controller.signal.aborted)
                return;
              throw error;
            },
          )
          .finally(() => {
            if (sessionAbortRef.current === controller) {
              sessionAbortRef.current = null;
            }
          });
      },
      "暂时无法读取原问答",
    );
  };
  const setStatus = (item: ChatFeedback, next: ChatGovernanceStatus) =>
    canGovern &&
    !accessBlocked &&
    void runBusy(
      item.id,
      async () => {
        const authEpoch = getAuthSessionEpoch();
        const writeScopeKey = scopeKeyRef.current;
        try {
          await updateKbFeedback(config, kbId, item.id, {
            governanceStatus: next,
          });
        } catch (error) {
          handleMutationError(error, authEpoch, writeScopeKey);
          return;
        }
        if (getAuthSessionEpoch() !== authEpoch) return;
        void invalidateQueryFamily(queryClient, qk.kbFeedback(config, kbId));
        void invalidateQueryFamily(queryClient, qk.kbActivity(config, kbId));
        if (scopeKeyRef.current !== writeScopeKey) return;
        p.onFeedbackUpdated?.();
        onNotify(STATUS[next][2], "success");
      },
      "更新反馈状态失败",
    );

  const onConvert = (v: Record<string, string>) => {
    if (!canGovern || accessBlocked || !activeConv) return;
    const q = (v.q ?? "").trim();
    const sp = (v.src ?? "").trim();
    const t = activeConv;
    void runBusy(
      "conv",
      async () => {
        const authEpoch = getAuthSessionEpoch();
        const writeScopeKey = scopeKeyRef.current;
        try {
          await createKbFaqFromFeedback(config, kbId, {
            feedbackId: t.id,
            ...(q ? { question: q } : {}),
            answer: v.a.trim(),
            ...(sp ? { sourcePage: sp } : {}),
            resolveFeedback: true,
          });
        } catch (error) {
          handleMutationError(error, authEpoch, writeScopeKey);
          return;
        }
        if (getAuthSessionEpoch() !== authEpoch) return;
        void invalidateQueryFamily(queryClient, qk.kbFeedback(config, kbId));
        void invalidateQueryFamily(queryClient, qk.kbActivity(config, kbId));
        void invalidateQueryFamily(queryClient, qk.kbFaqs(config, kbId));
        if (scopeKeyRef.current !== writeScopeKey) return;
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
        ? "bg-accent/55 text-foreground shadow-[inset_2px_0_0_var(--brand-blue),inset_0_0_0_1px_var(--accent-border)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/70"
        : "";
    const st = (s: ChatGovernanceStatus) => () => setStatus(item, s);
    const navDoc = () => doc && p.onNavigateWiki(doc, true);
    const b = Q.btn;
    const btns = (
      <>
        {b(
          activeOriginal?.id === item.id ? "收起问答" : "查看原问答",
          () => inspect(item),
          undefined,
          busy,
          "ghost",
        )}
        {item.governanceStatus === "open" &&
          b("开始处理", st("triaged"), Flag, busy, "ghost")}
        {!res &&
          b("转为 FAQ", () => inspect(item, true), BookPlus, busy, "out")}
        {!res && b("标记已解决", st("resolved"), CheckCircle2, busy, "muted")}
        {res && b("重新打开", st("open"), RotateCcw, busy, "ghost")}
      </>
    );
    return (
      <div key={item.id} className={`${Q.CLS.row} ${hi}`}>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {res ? (
              Q.dot("bg-ok-dot", statusLabel, "font-medium text-ok")
            ) : (
              <Badge variant={statusVariant}>{statusLabel}</Badge>
            )}
            {(item.tags.length > 0 ? item.tags : [null]).map((t) => (
              <span
                key={t ?? "d"}
                className={`inline-flex rounded-[6px] border border-border-subtle bg-surface-subtle/70 px-2 py-0.5 text-[12px] ${t ? "font-medium text-text-secondary" : "text-muted-foreground"}`}
              >
                {t ? (TAGS[t] ?? t) : "回答有误"}
              </span>
            ))}
            <span className={`${Q.CLS.mono} text-muted-foreground`}>
              · {formatRelativeTime(item.createdAt)}
            </span>
          </div>
          {(item.comment || item.tags.length === 0) && (
            <p
              className={
                item.comment
                  ? "text-[13px] text-foreground"
                  : "text-[12px] text-muted-foreground"
              }
            >
              {item.comment || "未填写备注"}
            </p>
          )}
          {activeOriginal?.id === item.id && (
            <div className="mt-1 max-h-64 overflow-auto rounded-[10px] border border-border-subtle bg-surface-subtle/60 p-3 text-[13px] leading-relaxed wrap-anywhere">
              <h3 className="mb-2 font-semibold whitespace-pre-wrap text-foreground">
                {activeOriginal.question || "原提问不可用"}
              </h3>
              <MessageResponse
                mode="static"
                className="h-auto space-y-2 text-text-secondary [&_h3]:text-[13px]"
              >
                {activeOriginal.answer || "未保存回答正文"}
              </MessageResponse>
            </div>
          )}
          {doc && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="text-muted-foreground">关联文档：</span>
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
    q:
      activeConv && activeConv.id === activeOriginal?.id
        ? (activeOriginal?.question ?? "")
        : "",
    a: "",
    src: activeConv?.targetPage?.trim() ?? "",
  };

  return (
    <>
      {queue.toolbar(
        Q.filterSelect(filter, setFilter, filters, "按状态筛选问答反馈"),
      )}
      {accessBlocked ? (
        <PageState
          className="min-h-64 border-b border-border-subtle py-6"
          title={isUnauthorized ? "无法加载问答反馈" : "无权访问问答反馈"}
          description={
            isUnauthorized
              ? "当前登录凭证无效或已过期，请重新登录后重试。"
              : "当前账号缺少 page:write 权限或权限已被收回，已清除本地问答反馈缓存。"
          }
          retry={() => queue.refresh()}
        />
      ) : !queue.failure &&
        !queue.loading &&
        !queue.query &&
        queue.data?.pagination?.total === 0 ? (
        <PageState
          className="min-h-72"
          icon={<MessageSquare size={20} aria-hidden />}
          title={
            filter === "pending"
              ? "暂无待处理反馈"
              : filter === "resolved"
                ? "暂无已解决反馈"
                : "暂无问答反馈"
          }
          description={
            filter === "pending" || filter === "all"
              ? "用户对问答结果的反馈与纠错建议会汇总于此，支持一键转为常见问题。"
              : "当前筛选状态下暂无用户反馈记录。"
          }
        />
      ) : (
        queue.state ||
        ((queue.data?.feedback.length ?? 0) > 0 && (
          <div className="bg-surface-subtle/35 px-6 py-5">
            <div className="divide-y divide-border-subtle overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
              {queue.data?.feedback.map(renderItem)}
            </div>
          </div>
        ))
      )}
      <Q.Modal
        key={modalResetKey}
        open={activeConv !== null}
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
        {activeConv && (activeConv.comment || activeConv.tags.length > 0) && (
          <div
            className={`px-3 py-2 text-[12px] text-text-secondary ${Q.CLS.box}`}
          >
            <div className="font-medium text-foreground">原反馈上下文</div>
            {activeConv.comment && (
              <p className="mt-1 leading-relaxed">{activeConv.comment}</p>
            )}
            {activeConv.tags.length > 0 && (
              <div className="mt-1 text-muted-foreground">
                标签 · {activeConv.tags.map((t) => TAGS[t] ?? t).join(" · ")}
              </div>
            )}
          </div>
        )}
      </Q.Modal>
    </>
  );
}
