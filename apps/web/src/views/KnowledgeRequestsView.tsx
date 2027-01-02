import { publicationState } from "@okf-kb/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import {
  invalidateQueryFamily,
  isKbPageWriteDenied,
  isTerminalAccessError,
  kbPagesQuery,
  kbRequestQuery,
  kbRequestsQuery,
  purgeKbCache,
  purgeKbPageWriteCaches,
  purgeQueryData,
  qk,
  recoverKbCache,
  setKbPageWriteDenied,
  subscribeKbPageWriteDenied,
} from "@/lib/queries";
import { cn, middleTruncate } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

const isAccessDeniedError = (error: unknown): error is api.ApiClientError =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

const isTeamRequestListQuery = (queryKey: readonly unknown[]) =>
  (queryKey[4] as { scope?: string } | undefined)?.scope === "team";

const isTeamRequestDetailQuery = (queryKey: readonly unknown[]) =>
  queryKey[5] === "team";

export function KnowledgeRequestsView(p: {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  canReply: boolean;
  mine?: boolean;
  selectedRequestId?: string;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onSelectRequestId?: (requestId?: string, replace?: boolean) => void;
  onScopeChange: (mine: boolean, requestId?: string) => void;
  onOpenPage: (path: string) => void;
  onChanged: () => void;
  onNotify: NotifyFn;
}) {
  const { config, kb, canReply, onKbAccessDenied, onRetryKbAccess, onNotify } =
    p;
  const scope = canReply && !p.mine ? "team" : "mine";
  const [status, setStatus] = useState<T.RequestStatus | "all">(
    scope === "team" ? "open" : "all",
  );
  const queryClient = useQueryClient();
  const [item, setItem] = useState<T.KnowledgeRequest | null>(null);
  const [sourcePage, select] = useState("");
  const [busy, run] = useBusy(onNotify);
  const kbDenied = Boolean(p.kbAccessDenied);
  const [queueAccessDenied, setQueueAccessDenied] = useState(false);
  const [teamQueueDenied, setTeamQueueDenied] = useState(false);
  const [teamQueueRetrying, setTeamQueueRetrying] = useState(false);
  const persistedPageWriteDenied = useSyncExternalStore(
    subscribeKbPageWriteDenied,
    () => isKbPageWriteDenied(config, kb.id),
    () => false,
  );
  const effectiveCanReply = canReply && !persistedPageWriteDenied;
  const pagesQuery = useQuery({
    ...kbPagesQuery(config, kb.id),
    enabled:
      Boolean(item) && effectiveCanReply && !kbDenied && !queueAccessDenied,
  });
  const pagesAccessDenied =
    Boolean(item) &&
    !pagesQuery.isFetching &&
    isAccessDeniedError(pagesQuery.error);
  const targetRequestId = p.selectedRequestId?.trim() || undefined;
  const [dismissedId, setDismissedId] = useState<string | undefined>(undefined);
  const activeRequestId =
    targetRequestId && targetRequestId !== dismissedId
      ? targetRequestId
      : undefined;
  const selectedArticleRef = useRef<HTMLElement | null>(null);
  const lastScrolledKeyRef = useRef<string | null>(null);
  const lastPagesDeniedSigRef = useRef("");
  const lastPinnedDeniedSigRef = useRef("");
  const pagesErrorAtRef = useRef(0);
  const prevKbDeniedRef = useRef(kbDenied);
  const prevAccessDeniedRef = useRef(false);

  const teamRequestDetailFamilyKey = [
    api.getApiConnectionScope(config),
    "kb",
    kb.id,
    "request",
  ] as const;

  const resetTeamQueueQueries = () => {
    void queryClient.resetQueries({
      queryKey: qk.kbRequests(config, kb.id),
      predicate: (q) => isTeamRequestListQuery(q.queryKey),
    });
    void queryClient.resetQueries({
      queryKey: teamRequestDetailFamilyKey,
      predicate: (q) => isTeamRequestDetailQuery(q.queryKey),
    });
  };

  const retryTeamQueue = () => {
    resetTeamQueueQueries();
    setTeamQueueDenied(false);
    setTeamQueueRetrying(true);
  };

  const queueEnabled =
    !kbDenied &&
    !queueAccessDenied &&
    !pagesAccessDenied &&
    (scope === "mine" ||
      (!teamQueueDenied && (!persistedPageWriteDenied || teamQueueRetrying)));

  const queue = useQueue(
    { config, kbId: kb.id },
    "知识需求",
    scope + "-" + status,
    (opts) =>
      kbRequestsQuery(config, kb.id, {
        ...opts,
        scope,
        status: status === "all" ? undefined : status,
      }),
    undefined,
    {
      enabled: queueEnabled,
      onError: (err) => {
        if (kbDenied || pagesAccessDenied || queueAccessDenied) return;
        if (isAccessDeniedError(err)) {
          if (scope === "team" && err.status === 403) {
            setTeamQueueDenied(true);
            setTeamQueueRetrying(false);
            select("");
            setItem(null);
            purgeKbPageWriteCaches(queryClient, config, kb.id);
            return;
          }
          setTeamQueueDenied(false);
          setTeamQueueRetrying(false);
          setQueueAccessDenied(true);
          purgeKbCache(queryClient, config, kb.id);
          onKbAccessDenied?.();
          return;
        }
        setTeamQueueDenied(false);
        setTeamQueueRetrying(false);
      },
    },
  );
  const { data, refresh } = queue;

  const teamQueueForbiddenNow =
    !queue.isFetching &&
    scope === "team" &&
    queue.error instanceof api.ApiClientError &&
    queue.error.status === 403;
  const queueKbDeniedNow =
    !queue.isFetching &&
    isAccessDeniedError(queue.error) &&
    !(scope === "team" && queue.error.status === 403);
  const accessDenied =
    kbDenied || pagesAccessDenied || queueAccessDenied || queueKbDeniedNow;
  const showTeamQueueDenied =
    !accessDenied &&
    scope === "team" &&
    (teamQueueDenied || teamQueueForbiddenNow || persistedPageWriteDenied);
  const replyOpen = Boolean(item) && !accessDenied && effectiveCanReply;
  const pagesTerminalError =
    replyOpen && pagesQuery.isError && isTerminalAccessError(pagesQuery.error);
  const pagesBlocked = accessDenied || pagesTerminalError;
  const pagesDeniedSig = pagesAccessDenied
    ? `${pagesQuery.errorUpdatedAt}:${pagesQuery.errorUpdateCount}`
    : "";

  const safeData =
    accessDenied || showTeamQueueDenied || isTerminalAccessError(queue.error)
      ? null
      : data;
  const listItems = safeData?.items ?? [];
  const matchedInList = Boolean(
    activeRequestId && listItems.some((r) => r.id === activeRequestId),
  );
  const queueFailed =
    Boolean(queue.failure) && !safeData && !showTeamQueueDenied;
  const pinnedEnabled = Boolean(
    activeRequestId &&
    !matchedInList &&
    !accessDenied &&
    !showTeamQueueDenied &&
    safeData &&
    !queue.loading &&
    !queueFailed,
  );
  const pinnedQuery = useQuery({
    ...kbRequestQuery(config, kb.id, activeRequestId ?? "", scope),
    enabled: pinnedEnabled,
  });
  const pinnedDenied = pinnedEnabled && isAccessDeniedError(pinnedQuery.error);
  const pinnedNotFound =
    pinnedEnabled &&
    pinnedQuery.error instanceof api.ApiClientError &&
    pinnedQuery.error.status === 404;
  const pinnedTerminalError =
    pinnedEnabled &&
    pinnedQuery.isError &&
    isTerminalAccessError(pinnedQuery.error);
  const pinnedDeniedSig =
    pinnedEnabled && !pinnedQuery.isFetching && pinnedDenied
      ? `${pinnedQuery.errorUpdatedAt}:${pinnedQuery.errorUpdateCount}`
      : "";

  useEffect(() => {
    lastPagesDeniedSigRef.current = "";
    lastPinnedDeniedSigRef.current = "";
    setQueueAccessDenied(false);
    setTeamQueueDenied(false);
    setTeamQueueRetrying(false);
    const pagesState = queryClient.getQueryState(qk.kbPages(config, kb.id));
    if (isAccessDeniedError(pagesState?.error)) {
      void queryClient.resetQueries({
        queryKey: qk.kbPages(config, kb.id),
        exact: true,
      });
    }
  }, [queryClient, config, kb.id]);

  useEffect(() => {
    if (scope === "mine") {
      setTeamQueueDenied(false);
      setTeamQueueRetrying(false);
    }
  }, [scope]);

  useEffect(() => {
    if (
      scope !== "team" ||
      !teamQueueRetrying ||
      !queue.data ||
      queue.isError ||
      queue.isFetching
    ) {
      return;
    }
    if (isKbPageWriteDenied(config, kb.id)) {
      setKbPageWriteDenied(config, kb.id, false);
    }
    setTeamQueueDenied(false);
    setTeamQueueRetrying(false);
  }, [
    scope,
    teamQueueRetrying,
    queue.data,
    queue.isError,
    queue.isFetching,
    config,
    kb.id,
  ]);

  useEffect(() => {
    const wasDenied = prevKbDeniedRef.current;
    prevKbDeniedRef.current = kbDenied;
    if (wasDenied && !kbDenied) {
      lastPagesDeniedSigRef.current = "";
      lastPinnedDeniedSigRef.current = "";
      setQueueAccessDenied(false);
      setTeamQueueDenied(false);
      setTeamQueueRetrying(false);
      if (isAccessDeniedError(pagesQuery.error)) {
        void queryClient.resetQueries({
          queryKey: qk.kbPages(config, kb.id),
          exact: true,
        });
      }
      if (isAccessDeniedError(queue.error)) {
        void queryClient.resetQueries({
          queryKey: qk.kbRequests(config, kb.id),
        });
      }
      if (activeRequestId && isAccessDeniedError(pinnedQuery.error)) {
        void queryClient.resetQueries({
          queryKey: qk.kbRequest(config, kb.id, activeRequestId, scope),
          exact: true,
        });
      }
    }
  }, [
    kbDenied,
    pagesQuery.error,
    queue.error,
    pinnedQuery.error,
    activeRequestId,
    scope,
    queryClient,
    config,
    kb.id,
  ]);

  useEffect(() => {
    if (!pagesDeniedSig || pagesDeniedSig === lastPagesDeniedSigRef.current) {
      return;
    }
    lastPagesDeniedSigRef.current = pagesDeniedSig;
    setTeamQueueDenied(false);
    setTeamQueueRetrying(false);
    setQueueAccessDenied(true);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [pagesDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);

  useEffect(() => {
    if (
      !pinnedDeniedSig ||
      pinnedDeniedSig === lastPinnedDeniedSigRef.current
    ) {
      return;
    }
    lastPinnedDeniedSigRef.current = pinnedDeniedSig;
    setTeamQueueDenied(false);
    setTeamQueueRetrying(false);
    setQueueAccessDenied(true);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [pinnedDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);

  useEffect(() => {
    if (!pagesTerminalError || isAccessDeniedError(pagesQuery.error)) return;
    purgeQueryData(queryClient, qk.kbPages(config, kb.id));
  }, [
    pagesTerminalError,
    pagesQuery.error,
    pagesQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  useEffect(() => {
    if (!pinnedEnabled || !pinnedNotFound || !activeRequestId) return;
    purgeQueryData(
      queryClient,
      qk.kbRequest(config, kb.id, activeRequestId, scope),
    );
  }, [
    pinnedEnabled,
    pinnedNotFound,
    activeRequestId,
    scope,
    pinnedQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  useEffect(() => {
    if (
      !replyOpen ||
      accessDenied ||
      !pagesQuery.isError ||
      pagesQuery.errorUpdatedAt === pagesErrorAtRef.current
    )
      return;
    pagesErrorAtRef.current = pagesQuery.errorUpdatedAt;
    onNotify("暂时无法加载文档，可关闭后重试", "error");
  }, [
    replyOpen,
    accessDenied,
    pagesQuery.isError,
    pagesQuery.errorUpdatedAt,
    onNotify,
  ]);

  const pagesData = replyOpen && !pagesBlocked ? pagesQuery.data : undefined;
  const pagesLoading =
    replyOpen &&
    !pagesBlocked &&
    (pagesQuery.isPending || (!pagesData && pagesQuery.isFetching));
  const pages = useMemo(
    () =>
      pagesData
        ? pagesData.filter((x) => publicationState(x) === "current")
        : undefined,
    [pagesData],
  );
  const sourcePageValid =
    !pagesBlocked &&
    sourcePage !== "" &&
    Boolean(pages?.some((pg) => pg.path === sourcePage));

  useEffect(() => {
    if (!replyOpen || sourcePage === "") return;
    if (
      pagesBlocked ||
      (!pagesQuery.isPending &&
        !(pages ?? []).some((pg) => pg.path === sourcePage))
    ) {
      select("");
    }
  }, [replyOpen, pagesBlocked, pagesQuery.isPending, pages, sourcePage]);

  useEffect(() => {
    setDismissedId(undefined);
    lastScrolledKeyRef.current = null;
  }, [kb.id, p.selectedRequestId]);

  useEffect(() => {
    if (!accessDenied) return;
    if (pagesQuery.data !== undefined) {
      purgeQueryData(queryClient, qk.kbPages(config, kb.id));
    }
    select("");
    setItem(null);
    setTeamQueueDenied(false);
    setTeamQueueRetrying(false);
    lastScrolledKeyRef.current = null;
  }, [accessDenied, pagesQuery.data, queryClient, config, kb.id]);

  useEffect(() => {
    if (!showTeamQueueDenied && effectiveCanReply) return;
    select("");
    setItem(null);
  }, [showTeamQueueDenied, effectiveCanReply]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    const wasDenied = prevAccessDeniedRef.current;
    prevAccessDeniedRef.current = accessDenied;
    if (!wasDenied || accessDenied) return;
    lastPagesDeniedSigRef.current = "";
    lastPinnedDeniedSigRef.current = "";
    refreshRef.current();
  }, [accessDenied]);

  const pager = safeData?.pagination;

  useEffect(() => {
    if (!activeRequestId || !matchedInList) return;
    const scrollKey = `${kb.id}:${activeRequestId}:${pager?.page ?? 1}`;
    if (lastScrolledKeyRef.current === scrollKey) return;
    const el = selectedArticleRef.current;
    if (!el) return;
    lastScrolledKeyRef.current = scrollKey;
    el.scrollIntoView({ block: "nearest" });
  }, [activeRequestId, matchedInList, kb.id, pager?.page]);

  const handleClearSelection = () => {
    setDismissedId(targetRequestId);
    lastScrolledKeyRef.current = null;
    p.onSelectRequestId?.(undefined);
  };

  const renderRequestBody = (
    r: T.KnowledgeRequest,
    options?: { inlineSelected?: boolean },
  ) => {
    const tailMatch = /\s*((?:\[(?:scope|scenario):\s*[^\]]+\]\s*)+)$/u.exec(
      r.question,
    );
    const metaTags =
      tailMatch && r.question.slice(0, tailMatch.index).trim() && tailMatch[1]
        ? [
            ...tailMatch[1].matchAll(/\[(scope|scenario):\s*([^\]]+)\]/gu),
          ].flatMap((m) => {
            const key = m[1];
            const value = m[2]?.trim();
            return key && value ? [{ key, value }] : [];
          })
        : [];
    const questionTitle =
      metaTags.length > 0 && tailMatch
        ? r.question.slice(0, tailMatch.index).trimEnd()
        : r.question;

    return (
      <>
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-2.5 text-[12px]">
            {options?.inlineSelected && (
              <Badge variant="accent">已定位工单</Badge>
            )}
            {r.answer ? (
              <span className="inline-flex items-center gap-1 rounded-[6px] border border-ok-border bg-ok-bg px-1.5 py-0.5 text-[12px] font-medium text-ok">
                <CheckCircle2 size={12} aria-hidden />
                已回复
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-[6px] border border-warn-border bg-warn-bg px-1.5 py-0.5 text-[12px] font-medium text-warn">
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
                className="h-6 px-1.5 text-[12px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                onClick={handleClearSelection}
              >
                <X size={12} aria-hidden />
                <span>清除定位</span>
              </Button>
            )}
          </div>
          <h2 className="text-[15px] font-semibold leading-snug tracking-normal whitespace-pre-wrap wrap-anywhere text-foreground">
            {questionTitle}
          </h2>
          {metaTags.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {metaTags.map((tag, idx) => (
                <span
                  key={`${tag.key}:${tag.value}:${idx}`}
                  title={`${tag.key}: ${tag.value}`}
                  className="inline-flex max-w-full items-center gap-1 rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 text-[12px] text-muted-foreground"
                >
                  <span className="shrink-0 font-medium">{tag.key}:</span>
                  <span className="truncate font-mono">{tag.value}</span>
                </span>
              ))}
            </div>
          )}
          {r.answer && (
            <div className="mt-2.5 rounded-[10px] border border-border-subtle bg-surface-subtle/60 px-3.5 py-2.5">
              <p className="mb-1 text-[12px] tabular-nums text-muted-foreground">
                维护者回复 · {formatRelativeTime(r.updatedAt)}
              </p>
              <p className="text-[13px] leading-6 whitespace-pre-wrap wrap-anywhere text-text-secondary">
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
        {effectiveCanReply && !r.answer && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            disabled={accessDenied || !effectiveCanReply}
            onClick={() => {
              if (accessDenied || !effectiveCanReply) return;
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
  };

  const pinnedRequest =
    pinnedEnabled && !pinnedTerminalError ? (pinnedQuery.data ?? null) : null;
  const showPinnedLoading =
    pinnedEnabled &&
    !pinnedTerminalError &&
    (pinnedQuery.isPending || (!pinnedRequest && pinnedQuery.isFetching));
  const showPinnedNotFound = pinnedEnabled && pinnedNotFound;
  const showPinnedError =
    pinnedEnabled &&
    pinnedQuery.isError &&
    !pinnedRequest &&
    !pinnedNotFound &&
    !pinnedDenied;
  const pinnedRefreshWarning =
    pinnedEnabled &&
    pinnedQuery.isError &&
    Boolean(pinnedRequest) &&
    !pinnedTerminalError;
  const pinnedErrorMessage =
    pinnedQuery.error instanceof Error && pinnedQuery.error.message.trim()
      ? pinnedQuery.error.message
      : "无法加载指定工单";
  const hasPinnedSection = Boolean(
    showPinnedLoading || pinnedRequest || showPinnedNotFound || showPinnedError,
  );

  const hasListItems = Boolean(safeData && safeData.items.length > 0);
  const pinnedSection = hasPinnedSection ? (
    <div
      className={cn("bg-surface-subtle/35 px-6 pt-4", !hasListItems && "pb-4")}
    >
      <div className="mx-auto max-w-[1120px]">
        {showPinnedLoading && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-accent-border bg-accent px-4 py-3 text-[12px] text-accent-foreground"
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
            className="rounded-[10px] border border-accent-border bg-accent/60 p-4 shadow-[inset_2px_0_0_var(--brand-blue)]"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-accent-border/80 pb-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge variant="accent">已定位知识工单</Badge>
                <span
                  title={pinnedRequest.id}
                  className="font-mono text-[12px] tabular-nums text-muted-foreground"
                >
                  #{middleTruncate(pinnedRequest.id, 28)}
                </span>
                {pinnedRequest.answer && status === "open" && (
                  <span className="text-[12px] text-text-secondary">
                    该工单已回复，不在当前「待回复」筛选中
                  </span>
                )}
                {!pinnedRequest.answer && status === "answered" && (
                  <span className="text-[12px] text-text-secondary">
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
            {pinnedRefreshWarning && (
              <div
                role="alert"
                className="mb-3 flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
              >
                <span className="min-w-0 truncate">
                  工单刷新失败，当前保留上次内容
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 shrink-0 bg-surface px-2"
                  onClick={() => void pinnedQuery.refetch()}
                >
                  重试
                </Button>
              </div>
            )}
            <article className="flex items-start gap-4">
              {renderRequestBody(pinnedRequest)}
            </article>
          </section>
        )}

        {(showPinnedNotFound || showPinnedError) && activeRequestId && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-warn-border bg-warn-bg px-4 py-3 text-[12px] text-warn"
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
                    className="font-mono text-[12px] tabular-nums"
                  >
                    工单 ID：{middleTruncate(activeRequestId, 32)}
                  </span>
                  {showPinnedError && (
                    <span className="truncate">{pinnedErrorMessage}</span>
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
                  onClick={() => void pinnedQuery.refetch()}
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
    </div>
  ) : null;

  const handleRetryAccess = () => {
    lastPagesDeniedSigRef.current = "";
    lastPinnedDeniedSigRef.current = "";
    setQueueAccessDenied(false);
    setTeamQueueDenied(false);
    setTeamQueueRetrying(false);
    if (isAccessDeniedError(pagesQuery.error)) {
      void queryClient.resetQueries({
        queryKey: qk.kbPages(config, kb.id),
        exact: true,
      });
    }
    if (isAccessDeniedError(queue.error)) {
      void queryClient.resetQueries({
        queryKey: qk.kbRequests(config, kb.id),
      });
    }
    if (activeRequestId && isAccessDeniedError(pinnedQuery.error)) {
      void queryClient.resetQueries({
        queryKey: qk.kbRequest(config, kb.id, activeRequestId, scope),
        exact: true,
      });
    }
    onRetryKbAccess?.();
    void recoverKbCache(queryClient, config, kb.id);
  };

  if (accessDenied) {
    return (
      <PageShell>
        <PageHeader
          title="知识需求"
          icon={<MessageCircleQuestion size={17} />}
          meta={kb.name}
        />
        <PageState
          title="没有访问权限"
          description="当前账号没有查看此知识库需求的权限，请联系工作区管理员或重试。"
          retry={handleRetryAccess}
        />
      </PageShell>
    );
  }

  const waiting = scope === "team" && status === "open";
  return (
    <PageShell>
      <PageHeader
        title="知识需求"
        icon={<MessageCircleQuestion size={17} />}
        meta={kb.name}
        count={
          pager && pager.total > 0
            ? `${pager.total} 条${status === "open" ? "待回复" : status === "answered" ? "已回复" : "需求"}`
            : undefined
        }
        actions={
          <>
            <Button
              type="button"
              aria-label="刷新知识需求"
              size="icon"
              variant="ghost"
              onClick={() => {
                if (showTeamQueueDenied) {
                  retryTeamQueue();
                } else {
                  setTeamQueueDenied(false);
                  refresh();
                }
                if (pinnedEnabled) void pinnedQuery.refetch();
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
                resetTeamQueueQueries();
                setTeamQueueDenied(false);
                setTeamQueueRetrying(false);
                p.onScopeChange(true);
                setStatus("all");
                queue.reset();
                void invalidateQueryFamily(
                  queryClient,
                  qk.kbRequests(config, kb.id),
                );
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
                  if (teamQueueDenied || teamQueueForbiddenNow) {
                    resetTeamQueueQueries();
                  }
                  setTeamQueueDenied(false);
                  setTeamQueueRetrying(false);
                  p.onScopeChange(v === "mine", activeRequestId);
                  setStatus(v === "mine" ? "all" : "open");
                },
                [
                  ["team", "全库需求"],
                  ["mine", "我提交的"],
                ],
                "查看范围",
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
            )}
            {queue.search}
          </>
        }
        right={safeData ? queue.controls : null}
      />
      {safeData && queue.refreshWarning}
      {!safeData && queue.loading ? (
        <PageLoading label="正在加载知识需求" />
      ) : showTeamQueueDenied ? (
        <PageState
          title="没有查看全库需求的权限"
          description="查看全库知识需求需要本库编辑权限，你可以重试或切换查看自己提交的需求。"
          retry={retryTeamQueue}
        >
          <Button
            type="button"
            size="sm"
            onClick={() => {
              resetTeamQueueQueries();
              setTeamQueueDenied(false);
              setTeamQueueRetrying(false);
              p.onScopeChange(true, activeRequestId);
              setStatus("all");
            }}
          >
            查看我提交的
          </Button>
        </PageState>
      ) : queue.failure ? (
        queue.failure
      ) : (
        <ScrollArea className="min-h-0 flex-1" key={pager?.page}>
          {pinnedSection}
          {queue.loading ? (
            <PageLoading label="正在加载知识需求" />
          ) : safeData && safeData.items.length > 0 ? (
            <div className="bg-surface-subtle/35 px-6 py-5">
              <div className="mx-auto max-w-[1120px] divide-y divide-border-subtle overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
                {safeData.items.map((r) => {
                  const isSelected = activeRequestId === r.id;
                  return (
                    <article
                      key={r.id}
                      ref={isSelected ? selectedArticleRef : undefined}
                      className={cn(
                        "flex items-start gap-4 px-5 py-4 transition-colors duration-[160ms] ease-[var(--ease-out)]",
                        isSelected
                          ? "bg-accent/55 shadow-[inset_2px_0_0_var(--brand-blue)]"
                          : "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/50",
                      )}
                    >
                      {renderRequestBody(r, { inlineSelected: isSelected })}
                    </article>
                  );
                })}
              </div>
            </div>
          ) : safeData && !queue.query ? (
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
                status === "answered"
                  ? "当前筛选状态下暂无已回复的需求工单。"
                  : "团队成员在阅读或问答中发现知识缺口时，提交的需求工单将汇总于此。"
              }
            />
          ) : (
            queue.state
          )}
        </ScrollArea>
      )}
      {item && !accessDenied && effectiveCanReply && (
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
                if (!effectiveCanReply) return;
                const reqConfig = config;
                const reqKbId = kb.id;
                const repliedId = item.id;
                const authEpoch = api.getAuthSessionEpoch();
                const res = await api
                  .replyToRequest(reqConfig, reqKbId, repliedId, {
                    answer: values.answer!.trim(),
                    sourcePage: sourcePageValid ? sourcePage : undefined,
                  })
                  .then(
                    () => ({ ok: true as const }),
                    (err: unknown) => ({ ok: false as const, err }),
                  );
                if (!res.ok) {
                  const sameAuth = api.getAuthSessionEpoch() === authEpoch;
                  if (sameAuth && res.err instanceof api.ApiClientError) {
                    if (res.err.status === 403) {
                      purgeKbPageWriteCaches(queryClient, reqConfig, reqKbId);
                      select("");
                      setItem(null);
                      onNotify(
                        res.err.message.trim() || "提交回复失败",
                        "error",
                      );
                      return;
                    }
                    if (res.err.status === 401) {
                      purgeKbCache(queryClient, reqConfig, reqKbId);
                      select("");
                      setItem(null);
                      onKbAccessDenied?.();
                      onNotify(
                        res.err.message.trim() || "提交回复失败",
                        "error",
                      );
                      return;
                    }
                  }
                  if (!sameAuth) return;
                  throw res.err;
                }
                if (api.getAuthSessionEpoch() !== authEpoch) return;
                setItem(null);
                onNotify("已回复知识需求", "success");
                await Promise.all([
                  invalidateQueryFamily(
                    queryClient,
                    qk.kbRequests(reqConfig, reqKbId),
                  ),
                  invalidateQueryFamily(
                    queryClient,
                    qk.kbActivity(reqConfig, reqKbId),
                  ),
                  invalidateQueryFamily(
                    queryClient,
                    qk.kbRequest(reqConfig, reqKbId, repliedId),
                  ),
                ]);
                p.onChanged();
              },
              "提交回复失败",
            )
          }
        >
          <p className="max-h-32 overflow-auto rounded-[10px] border border-border-subtle bg-surface-subtle/60 px-3 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground">
            {item.question}
          </p>
          <div className="flex flex-col gap-1.5 text-[13px] font-medium text-foreground">
            关联现行文档（可选）
            {filterSelect(
              sourcePageValid ? sourcePage : "",
              (v) => select(pagesBlocked ? "" : v),
              [
                [
                  "",
                  pagesLoading
                    ? "正在加载文档…"
                    : pages?.length
                      ? "不关联文档"
                      : "暂无现行文档",
                ],
                ...(pages ?? []).map((pg) => [pg.path, pg.title] as const),
              ],
              "关联现行文档",
              "h-9 w-full",
              !!busy || pagesBlocked || !pages?.length,
            )}
            {sourcePageValid && (
              <span className="text-[12px] wrap-anywhere text-muted-foreground">
                {sourcePage}
              </span>
            )}
          </div>
        </Modal>
      )}
    </PageShell>
  );
}
