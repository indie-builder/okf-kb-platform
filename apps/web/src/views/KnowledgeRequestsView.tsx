import { publicationState } from "@okf-kb/shared";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Loader2,
  MessageCircleQuestion,
  RefreshCw,
  Reply,
  RotateCcw,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
  PageToolbar,
} from "@/components/layout/PageShell";
import {
  useQueue,
  filterSelect,
  Modal,
  useBusy,
  type NotifyFn,
} from "@/components/quality/QualitySectionShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn, middleTruncate } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

type PinnedLookupState =
  | { status: "idle" }
  | { status: "loading"; id: string; scope: "team" | "mine" }
  | {
      status: "found";
      id: string;
      scope: "team" | "mine";
      request: T.KnowledgeRequest;
    }
  | { status: "not_found"; id: string; scope: "team" | "mine" }
  | { status: "error"; id: string; scope: "team" | "mine"; message: string };

export function KnowledgeRequestsView(p: {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  canReply: boolean;
  mine?: boolean;
  selectedRequestId?: string;
  onSelectRequestId?: (requestId?: string, replace?: boolean) => void;
  onScopeChange: (mine: boolean, requestId?: string) => void;
  onOpenPage: (path: string) => void;
  onChanged: () => void;
  onNotify: NotifyFn;
}) {
  const { config, kb, canReply, onNotify } = p;
  const stableConfig = useMemo(
    () => ({ serverUrl: config.serverUrl, apiKey: config.apiKey }),
    [config.serverUrl, config.apiKey],
  );
  const scope = canReply && !p.mine ? "team" : "mine";
  const [status, setStatus] = useState<T.RequestStatus | "all">(
    scope === "team" ? "open" : "all",
  );
  const queue = useQueue(
    { config, kbId: kb.id },
    "知识需求",
    scope + "-" + status,
    (opts) =>
      api.listKnowledgeRequests(config, kb.id, {
        ...opts,
        scope,
        status: status === "all" ? undefined : status,
      }),
  );
  const { data, refresh } = queue;
  const [item, setItem] = useState<T.KnowledgeRequest | null>(null);
  const [pages, setPages] = useState<T.OkfPageSummary[]>();
  const [sourcePage, select] = useState("");
  const [busy, run] = useBusy(onNotify);

  const targetRequestId = p.selectedRequestId?.trim() || undefined;
  const [dismissedId, setDismissedId] = useState<string | undefined>(undefined);
  const activeRequestId =
    targetRequestId && targetRequestId !== dismissedId
      ? targetRequestId
      : undefined;
  const [pinnedLookup, setPinnedLookup] = useState<PinnedLookupState>({
    status: "idle",
  });
  const [locateNonce, setLocateNonce] = useState(0);

  const locateSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const selectedArticleRef = useRef<HTMLElement | null>(null);
  const lastScrolledKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      locateSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    locateSeqRef.current += 1;
    setPinnedLookup({ status: "idle" });
    setDismissedId(undefined);
    lastScrolledKeyRef.current = null;
    return () => {
      locateSeqRef.current += 1;
    };
  }, [kb.id]);

  useEffect(() => {
    setDismissedId(undefined);
    lastScrolledKeyRef.current = null;
  }, [p.selectedRequestId]);

  const listItems = data?.items ?? [];
  const inLoadedList = Boolean(
    activeRequestId && listItems.some((r) => r.id === activeRequestId),
  );
  const queueFailed = Boolean(queue.failure);
  const queueLoaded = Boolean(data);

  useEffect(() => {
    if (!activeRequestId || inLoadedList) {
      locateSeqRef.current += 1;
      setPinnedLookup((prev) =>
        prev.status === "idle" ? prev : { status: "idle" },
      );
      return;
    }
    if (!queueLoaded || queue.loading || queueFailed) return;

    const seq = ++locateSeqRef.current;
    setPinnedLookup((prev) =>
      prev.status === "found" &&
      prev.id === activeRequestId &&
      prev.scope === scope
        ? prev
        : { status: "loading", id: activeRequestId, scope },
    );

    void api
      .getKnowledgeRequest(stableConfig, kb.id, activeRequestId, scope)
      .then(
        (request) => {
          if (locateSeqRef.current !== seq || !mountedRef.current) return;
          setPinnedLookup({
            status: "found",
            id: activeRequestId,
            scope,
            request,
          });
        },
        (err: unknown) => {
          if (locateSeqRef.current !== seq || !mountedRef.current) return;
          if (
            err instanceof api.ApiClientError &&
            (err.status === 404 || err.status === 403)
          ) {
            setPinnedLookup({
              status: "not_found",
              id: activeRequestId,
              scope,
            });
            return;
          }
          const message =
            err instanceof Error && err.message.trim()
              ? err.message
              : "无法加载指定工单";
          setPinnedLookup({
            status: "error",
            id: activeRequestId,
            scope,
            message,
          });
        },
      );

    return () => {
      locateSeqRef.current += 1;
    };
  }, [
    activeRequestId,
    inLoadedList,
    queueLoaded,
    queue.loading,
    queueFailed,
    stableConfig,
    kb.id,
    scope,
    locateNonce,
  ]);

  const pager = data?.pagination;

  useEffect(() => {
    if (!activeRequestId || !inLoadedList) return;
    const scrollKey = `${kb.id}:${activeRequestId}:${pager?.page ?? 1}`;
    if (lastScrolledKeyRef.current === scrollKey) return;
    const el = selectedArticleRef.current;
    if (!el) return;
    lastScrolledKeyRef.current = scrollKey;
    el.scrollIntoView({ block: "nearest" });
  }, [activeRequestId, inLoadedList, kb.id, pager?.page]);

  useEffect(() => {
    if (!item) return;
    let active = true;
    void api.listPages(config, kb.id).then(
      (list) => {
        if (active)
          setPages(list.filter((x) => publicationState(x) === "current"));
      },
      () => {
        if (active) {
          setPages([]);
          onNotify("暂时无法加载文档，可关闭后重试", "error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [config, kb.id, item, onNotify]);

  const handleClearSelection = () => {
    setDismissedId(targetRequestId);
    locateSeqRef.current += 1;
    setPinnedLookup({ status: "idle" });
    lastScrolledKeyRef.current = null;
    p.onSelectRequestId?.(undefined);
  };

  const renderRequestBody = (
    r: T.KnowledgeRequest,
    options?: { inlineSelected?: boolean },
  ) => (
    <>
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex flex-wrap items-center gap-2.5 text-xs">
          {options?.inlineSelected && (
            <Badge variant="accent">已定位工单</Badge>
          )}
          {r.answer ? (
            <span className="inline-flex items-center gap-1 rounded-[5px] border border-ok-border bg-ok-bg px-1.5 py-0.5 text-[11.5px] font-medium text-ok">
              <CheckCircle2 size={12} aria-hidden />
              已回复
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-[5px] border border-warn-border bg-warn-bg px-1.5 py-0.5 text-[11.5px] font-medium text-warn">
              <Clock3 size={12} aria-hidden />
              待回复
            </span>
          )}
          <time
            dateTime={r.createdAt}
            title={new Date(r.createdAt).toLocaleString()}
            className="tabular-nums text-muted-foreground"
          >
            {formatRelativeTime(r.createdAt)} 提交
          </time>
          {options?.inlineSelected && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-1.5 text-[11.5px] text-muted-foreground hover:text-foreground"
              onClick={handleClearSelection}
            >
              <X size={12} aria-hidden />
              <span>清除定位</span>
            </Button>
          )}
        </div>
        <h2 className="text-[14.5px] font-semibold leading-snug tracking-[-0.01em] whitespace-pre-wrap wrap-anywhere text-foreground">
          {r.question}
        </h2>
        {r.answer && (
          <div className="mt-2.5 rounded-[8px] border border-border-subtle bg-surface-subtle px-3.5 py-2.5">
            <p className="mb-1 text-xs tabular-nums text-muted-foreground">
              维护者回复 · {formatRelativeTime(r.updatedAt)}
            </p>
            <p className="text-[13.5px] leading-6 whitespace-pre-wrap wrap-anywhere text-text-secondary">
              {r.answer}
            </p>
            {r.sourcePage && (
              <Button
                type="button"
                size="sm"
                variant="link"
                className="mt-1 h-auto max-w-full px-0 text-left whitespace-normal wrap-anywhere"
                onClick={() => p.onOpenPage(r.sourcePage!)}
              >
                {r.sourcePage.split("/").at(-1)?.replace(/\.md$/iu, "")}
                <ArrowUpRight size={14} aria-hidden />
              </Button>
            )}
          </div>
        )}
      </div>
      {canReply && !r.answer && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => {
            setPages(undefined);
            select("");
            setItem(r);
          }}
        >
          <Reply size={14} aria-hidden />
          回复
        </Button>
      )}
    </>
  );

  const showPinnedLoading =
    Boolean(activeRequestId) &&
    !inLoadedList &&
    pinnedLookup.status === "loading" &&
    pinnedLookup.id === activeRequestId &&
    pinnedLookup.scope === scope;
  const pinnedRequest =
    activeRequestId &&
    !inLoadedList &&
    pinnedLookup.status === "found" &&
    pinnedLookup.id === activeRequestId &&
    pinnedLookup.scope === scope
      ? pinnedLookup.request
      : null;
  const showPinnedNotFound =
    Boolean(activeRequestId) &&
    !inLoadedList &&
    pinnedLookup.status === "not_found" &&
    pinnedLookup.id === activeRequestId &&
    pinnedLookup.scope === scope;
  const showPinnedError =
    Boolean(activeRequestId) &&
    !inLoadedList &&
    pinnedLookup.status === "error" &&
    pinnedLookup.id === activeRequestId &&
    pinnedLookup.scope === scope;
  const hasPinnedSection = Boolean(
    showPinnedLoading || pinnedRequest || showPinnedNotFound || showPinnedError,
  );

  const pinnedSection = hasPinnedSection ? (
    <div className="mx-auto max-w-[1120px] px-6 pt-4 max-[860px]:px-4">
      {showPinnedLoading && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-accent-border bg-accent px-4 py-3 text-xs text-accent-foreground"
        >
          <div className="flex items-center gap-2">
            <Loader2
              size={14}
              className="animate-spin text-accent-foreground"
              aria-hidden
            />
            <span>正在定位知识工单…</span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={handleClearSelection}
          >
            <X size={12} aria-hidden />
            <span>清除定位</span>
          </Button>
        </div>
      )}

      {pinnedRequest && (
        <section
          aria-label="已定位知识工单"
          className="rounded-[10px] border border-accent-border bg-accent/70 p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-accent-border pb-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Badge variant="accent">已定位知识工单</Badge>
              <span
                title={pinnedRequest.id}
                className="font-mono text-[11.5px] tabular-nums text-muted-foreground"
              >
                #{middleTruncate(pinnedRequest.id, 28)}
              </span>
              {pinnedRequest.answer && status === "open" && (
                <span className="text-xs text-text-secondary">
                  该工单已回复，不在当前「待回复」筛选中
                </span>
              )}
              {!pinnedRequest.answer && status === "answered" && (
                <span className="text-xs text-text-secondary">
                  该工单尚未回复，不在当前「已回复」筛选中
                </span>
              )}
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="bg-surface"
              onClick={handleClearSelection}
            >
              <X size={12} aria-hidden />
              <span>清除定位</span>
            </Button>
          </div>
          <article className="flex items-start gap-4">
            {renderRequestBody(pinnedRequest)}
          </article>
        </section>
      )}

      {(showPinnedNotFound || showPinnedError) && activeRequestId && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-warn-border bg-warn-bg px-4 py-3 text-xs text-warn"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle
              size={16}
              className="mt-0.5 shrink-0 text-warn"
              aria-hidden
            />
            <div className="min-w-0 space-y-0.5">
              <div className="text-[13px] font-semibold text-warn">
                未找到指定工单或当前范围不可见
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-warn">
                <span
                  title={activeRequestId}
                  className="font-mono text-[11px] tabular-nums"
                >
                  工单 ID：{middleTruncate(activeRequestId, 32)}
                </span>
                {showPinnedError && pinnedLookup.status === "error" && (
                  <span className="truncate">{pinnedLookup.message}</span>
                )}
                {showPinnedNotFound && canReply && scope === "mine" && (
                  <span>当前仅查看「我提交的」，可切换至全库需求查找。</span>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {showPinnedNotFound && canReply && scope === "mine" && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="bg-surface"
                onClick={() => p.onScopeChange(false, p.selectedRequestId)}
              >
                切换全库需求
              </Button>
            )}
            {showPinnedError && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="bg-surface"
                onClick={() => setLocateNonce((n) => n + 1)}
              >
                <RotateCcw size={12} aria-hidden />
                <span>重试</span>
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="bg-surface"
              onClick={handleClearSelection}
            >
              <X size={12} aria-hidden />
              <span>清除定位</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  ) : null;

  const waiting = scope === "team" && status === "open";
  return (
    <PageShell>
      <PageHeader
        title="知识需求"
        icon={<MessageCircleQuestion size={17} />}
        count={
          pager &&
          `${pager.total} 条${status === "open" ? "待回复" : status === "answered" ? "已回复" : "需求"}`
        }
        actions={
          <>
            <Button
              type="button"
              aria-label="刷新知识需求"
              size="icon"
              variant="ghost"
              onClick={() => {
                refresh();
                setLocateNonce((n) => n + 1);
                p.onChanged();
              }}
            >
              <RefreshCw size={15} />
            </Button>
            <KnowledgeRequestButton
              config={config}
              kbs={[kb]}
              onNotify={onNotify}
              onCreated={() => {
                p.onScopeChange(true);
                setStatus("all");
                queue.reset();
                p.onChanged();
              }}
            />
          </>
        }
      />
      <PageToolbar
        left={
          <>
            {canReply &&
              filterSelect(
                scope,
                (v) => {
                  p.onScopeChange(v === "mine", activeRequestId);
                  setStatus(v === "mine" ? "all" : "open");
                },
                [
                  ["team", "全库需求"],
                  ["mine", "我提交的"],
                ],
                "查看范围",
                "h-9 w-30",
              )}
            {filterSelect(
              status,
              setStatus,
              [
                ["all", "全部状态"],
                ["open", "待回复"],
                ["answered", "已回复"],
              ],
              "需求状态",
              "h-9 w-30",
            )}
            {queue.search}
          </>
        }
        right={queue.controls}
      />
      {queue.failure ? (
        queue.failure
      ) : queue.loading && !data ? (
        <PageLoading label="正在加载知识需求" />
      ) : (
        <ScrollArea className="min-h-0 flex-1" key={pager?.page}>
          {pinnedSection}
          {queue.loading ? (
            <PageLoading label="正在加载知识需求" />
          ) : data && data.items.length > 0 ? (
            <div className="mx-auto max-w-[1120px] px-6 max-[860px]:px-4">
              {data.items.map((r, idx) => {
                const isSelected = activeRequestId === r.id;
                const nextIsSelected =
                  data.items[idx + 1]?.id === activeRequestId;
                return (
                  <article
                    key={r.id}
                    ref={isSelected ? selectedArticleRef : undefined}
                    className={cn(
                      "flex items-start gap-4 py-4 transition-colors duration-150",
                      isSelected
                        ? "-mx-3 my-1.5 rounded-[8px] border border-accent-border bg-accent/75 px-3.5 py-3.5"
                        : !nextIsSelected &&
                            "border-b border-border-subtle last:border-b-0",
                    )}
                  >
                    {renderRequestBody(r, { inlineSelected: isSelected })}
                  </article>
                );
              })}
            </div>
          ) : data && !queue.query ? (
            <PageState
              className={hasPinnedSection ? "min-h-48 py-10" : undefined}
              icon={
                waiting ? (
                  <CheckCircle2 size={20} />
                ) : (
                  <MessageCircleQuestion size={20} />
                )
              }
              title={
                status === "open"
                  ? "暂无待回复的问题"
                  : status === "answered"
                    ? "暂无已回复的问题"
                    : "还没有知识需求"
              }
              description={
                waiting
                  ? "读者通过搜索、CLI 或 MCP 提交的问题会出现在这里。"
                  : scope === "mine"
                    ? "查不到需要的内容时，可提交问题，在这里查看维护者的回复。"
                    : "可在这里查看本库收到的问题和回复。"
              }
            />
          ) : (
            queue.state
          )}
        </ScrollArea>
      )}
      {item && (
        <Modal
          open
          onClose={() => setItem(null)}
          title="回复知识需求"
          closeLabel="关闭回复"
          busy={!!busy}
          desc="回复对提交人和本库维护者可见。需要让所有成员检索到的知识，请另行整理为文档或标准问答。"
          specs={[
            [
              "answer",
              "回复内容",
              "写明处理结果、适用条件或下一步。",
              "r5 req",
            ],
          ]}
          submitLabel="提交回复"
          onSubmit={(values) =>
            void run(
              item.id,
              async () => {
                await api.replyToRequest(config, kb.id, item.id, {
                  answer: values.answer!.trim(),
                  sourcePage: sourcePage || undefined,
                });
                setItem(null);
                onNotify("已回复知识需求", "success");
                refresh();
                setLocateNonce((n) => n + 1);
                p.onChanged();
              },
              "提交回复失败",
            )
          }
        >
          <p className="max-h-32 overflow-auto rounded-[8px] border border-border-subtle bg-surface-subtle px-3 py-2.5 text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
            {item.question}
          </p>
          <div className="flex flex-col gap-1.5 text-[13px] font-medium text-foreground">
            关联现行文档（可选）
            {filterSelect(
              sourcePage,
              select,
              [
                [
                  "",
                  !pages
                    ? "正在加载文档…"
                    : pages.length
                      ? "不关联文档"
                      : "暂无现行文档",
                ],
                ...(pages ?? []).map((pg) => [pg.path, pg.title] as const),
              ],
              "关联现行文档",
              "h-9 w-full",
              !!busy || !pages?.length,
            )}
            {sourcePage && (
              <span className="text-xs wrap-anywhere text-muted-foreground">
                {sourcePage}
              </span>
            )}
          </div>
        </Modal>
      )}
    </PageShell>
  );
}
