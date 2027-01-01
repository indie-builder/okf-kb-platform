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
import {
  isTerminalAccessError,
  kbPagesQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import { cn, middleTruncate } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

const isAccessDeniedError = (error: unknown): error is api.ApiClientError =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

const isAbortError = (error: unknown) =>
  (error instanceof DOMException || error instanceof Error) &&
  error.name === "AbortError";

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
  const stableConfig = useMemo(
    () => ({ serverUrl: config.serverUrl, apiKey: config.apiKey }),
    [config.serverUrl, config.apiKey],
  );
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
  const [queueGate, setQueueGate] = useState<"ready" | "cleared" | "failed">(
    kbDenied ? "cleared" : "ready",
  );
  const pagesQuery = useQuery({
    ...kbPagesQuery(config, kb.id),
    enabled: Boolean(item) && !kbDenied,
  });
  const { refetch: refetchPages } = pagesQuery;
  const pagesAccessDenied = isAccessDeniedError(pagesQuery.error);
  const accessDenied = kbDenied || pagesAccessDenied || queueAccessDenied;
  const accessDeniedRef = useRef(accessDenied);
  accessDeniedRef.current = accessDenied;
  const onKbAccessDeniedRef = useRef(onKbAccessDenied);
  onKbAccessDeniedRef.current = onKbAccessDenied;
  const replyOpen = Boolean(item) && !accessDenied;
  const mountedRef = useRef(true);
  const queueLoadSeqRef = useRef(0);
  const queueAbortRef = useRef<AbortController | null>(null);
  const pinnedAbortRef = useRef<AbortController | null>(null);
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
  const selectedArticleRef = useRef<HTMLElement | null>(null);
  const lastScrolledKeyRef = useRef<string | null>(null);
  const queue = useQueue(
    { config, kbId: kb.id },
    "知识需求",
    scope + "-" + status,
    async (opts) => {
      if (accessDeniedRef.current) {
        queueLoadSeqRef.current += 1;
        queueAbortRef.current?.abort();
        queueAbortRef.current = null;
        throw new Error("access_denied");
      }
      queueAbortRef.current?.abort();
      const controller = new AbortController();
      queueAbortRef.current = controller;
      const seq = ++queueLoadSeqRef.current;
      const requestScope = scope;
      try {
        const res = await api.listKnowledgeRequests(
          config,
          kb.id,
          {
            ...opts,
            scope: requestScope,
            status: status === "all" ? undefined : status,
          },
          { signal: controller.signal, skipLegacyCache: true },
        );
        if (
          seq !== queueLoadSeqRef.current ||
          controller.signal.aborted ||
          !mountedRef.current ||
          accessDeniedRef.current
        ) {
          throw new Error("access_denied");
        }
        setTeamQueueDenied(false);
        setQueueGate("ready");
        return res;
      } catch (err) {
        if (
          seq === queueLoadSeqRef.current &&
          !controller.signal.aborted &&
          !isAbortError(err) &&
          mountedRef.current &&
          !accessDeniedRef.current
        ) {
          if (isAccessDeniedError(err)) {
            if (requestScope === "team" && err.status === 403) {
              setTeamQueueDenied(true);
              setQueueGate("failed");
              select("");
              setItem(null);
              pinnedAbortRef.current?.abort();
              pinnedAbortRef.current = null;
              locateSeqRef.current += 1;
              setPinnedLookup((prev) =>
                prev.status === "idle" ? prev : { status: "idle" },
              );
            } else {
              queueAbortRef.current?.abort();
              queueAbortRef.current = null;
              pinnedAbortRef.current?.abort();
              pinnedAbortRef.current = null;
              setTeamQueueDenied(false);
              setQueueAccessDenied(true);
              setQueueGate("cleared");
              purgeKbCache(queryClient, config, kb.id);
              onKbAccessDenied?.();
            }
          } else {
            setTeamQueueDenied(false);
            setQueueGate((prev) => (prev === "cleared" ? "failed" : prev));
          }
        }
        throw err;
      } finally {
        if (queueAbortRef.current === controller) {
          queueAbortRef.current = null;
        }
      }
    },
  );
  const { data, refresh } = queue;
  const pagesTerminalError =
    replyOpen && pagesQuery.isError && isTerminalAccessError(pagesQuery.error);
  const pagesBlocked = accessDenied || pagesTerminalError;
  const pagesDeniedSig =
    !pagesQuery.isFetching && pagesAccessDenied
      ? `${pagesQuery.errorUpdatedAt}:${pagesQuery.errorUpdateCount}`
      : "";
  const lastPagesDeniedSigRef = useRef("");
  const prevKbDeniedRef = useRef(kbDenied);
  const prevAccessDeniedRef = useRef(accessDenied);

  useEffect(() => {
    lastPagesDeniedSigRef.current = "";
    queueAbortRef.current?.abort();
    queueAbortRef.current = null;
    queueLoadSeqRef.current += 1;
    setQueueAccessDenied(false);
    setTeamQueueDenied(false);
    setQueueGate("cleared");
  }, [config, kb.id]);

  useEffect(() => {
    if (scope === "mine") {
      setTeamQueueDenied(false);
    }
    return () => {
      queueAbortRef.current?.abort();
      queueAbortRef.current = null;
      queueLoadSeqRef.current += 1;
    };
  }, [config, kb.id, scope, status]);

  useEffect(() => {
    const wasDenied = prevKbDeniedRef.current;
    prevKbDeniedRef.current = kbDenied;
    if (wasDenied && !kbDenied) {
      lastPagesDeniedSigRef.current = "";
      setQueueAccessDenied(false);
      if (pagesAccessDenied) {
        void queryClient.resetQueries({
          queryKey: qk.kbPages(config, kb.id),
          exact: true,
        });
      }
    }
  }, [kbDenied, pagesAccessDenied, queryClient, config, kb.id]);

  useEffect(() => {
    if (!pagesDeniedSig || pagesDeniedSig === lastPagesDeniedSigRef.current) {
      return;
    }
    lastPagesDeniedSigRef.current = pagesDeniedSig;
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [pagesDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);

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

  const pagesErrorAtRef = useRef(0);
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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueAbortRef.current?.abort();
      queueAbortRef.current = null;
      pinnedAbortRef.current?.abort();
      pinnedAbortRef.current = null;
      locateSeqRef.current += 1;
      queueLoadSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    pinnedAbortRef.current?.abort();
    pinnedAbortRef.current = null;
    locateSeqRef.current += 1;
    setPinnedLookup({ status: "idle" });
    setDismissedId(undefined);
    lastScrolledKeyRef.current = null;
    return () => {
      pinnedAbortRef.current?.abort();
      pinnedAbortRef.current = null;
      locateSeqRef.current += 1;
    };
  }, [kb.id]);

  useEffect(() => {
    setDismissedId(undefined);
    lastScrolledKeyRef.current = null;
  }, [p.selectedRequestId]);

  useEffect(() => {
    if (!accessDenied) return;
    if (pagesQuery.data !== undefined) {
      purgeQueryData(queryClient, qk.kbPages(config, kb.id));
    }
    select("");
    setItem(null);
    setTeamQueueDenied(false);
    queueAbortRef.current?.abort();
    queueAbortRef.current = null;
    pinnedAbortRef.current?.abort();
    pinnedAbortRef.current = null;
    queueLoadSeqRef.current += 1;
    setQueueGate("cleared");
    locateSeqRef.current += 1;
    setPinnedLookup((prev) =>
      prev.status === "idle" ? prev : { status: "idle" },
    );
    lastScrolledKeyRef.current = null;
  }, [accessDenied, pagesQuery.data, queryClient, config, kb.id]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const activeRequestIdRef = useRef(activeRequestId);
  activeRequestIdRef.current = activeRequestId;
  const pagesNeedsRefetchRef = useRef(false);
  pagesNeedsRefetchRef.current =
    pagesQuery.data === undefined || pagesQuery.isError;

  useEffect(() => {
    const wasDenied = prevAccessDeniedRef.current;
    prevAccessDeniedRef.current = accessDenied;
    if (!wasDenied || accessDenied) return;
    lastPagesDeniedSigRef.current = "";
    if (pagesNeedsRefetchRef.current) {
      void refetchPages({ cancelRefetch: false });
    }
    refreshRef.current();
    if (activeRequestIdRef.current) {
      setLocateNonce((n) => n + 1);
    }
  }, [accessDenied, refetchPages]);

  const showTeamQueueDenied = teamQueueDenied && scope === "team";
  const safeData =
    accessDenied || showTeamQueueDenied || queueGate !== "ready" ? null : data;
  const listItems = safeData?.items ?? [];
  const inLoadedList = Boolean(
    activeRequestId && listItems.some((r) => r.id === activeRequestId),
  );
  const queueFailed = Boolean(queue.failure) && queueGate !== "cleared";
  const queueLoaded = Boolean(safeData);

  useEffect(() => {
    if (
      accessDenied ||
      showTeamQueueDenied ||
      !activeRequestId ||
      inLoadedList
    ) {
      pinnedAbortRef.current?.abort();
      pinnedAbortRef.current = null;
      locateSeqRef.current += 1;
      setPinnedLookup((prev) =>
        prev.status === "idle" ? prev : { status: "idle" },
      );
      return;
    }
    if (!queueLoaded || queue.loading || queueFailed) return;

    pinnedAbortRef.current?.abort();
    const controller = new AbortController();
    pinnedAbortRef.current = controller;
    const seq = ++locateSeqRef.current;
    setPinnedLookup((prev) =>
      prev.status === "found" &&
      prev.id === activeRequestId &&
      prev.scope === scope
        ? prev
        : { status: "loading", id: activeRequestId, scope },
    );

    void api
      .getKnowledgeRequest(stableConfig, kb.id, activeRequestId, scope, {
        signal: controller.signal,
        skipLegacyCache: true,
      })
      .then(
        (request) => {
          if (
            locateSeqRef.current !== seq ||
            controller.signal.aborted ||
            !mountedRef.current ||
            accessDeniedRef.current
          ) {
            return;
          }
          setPinnedLookup({
            status: "found",
            id: activeRequestId,
            scope,
            request,
          });
        },
        (err: unknown) => {
          if (
            locateSeqRef.current !== seq ||
            controller.signal.aborted ||
            isAbortError(err) ||
            !mountedRef.current ||
            accessDeniedRef.current
          ) {
            return;
          }
          if (isAccessDeniedError(err)) {
            queueAbortRef.current?.abort();
            queueAbortRef.current = null;
            pinnedAbortRef.current?.abort();
            pinnedAbortRef.current = null;
            queueLoadSeqRef.current += 1;
            locateSeqRef.current += 1;
            setTeamQueueDenied(false);
            setQueueAccessDenied(true);
            setQueueGate("cleared");
            setPinnedLookup({ status: "idle" });
            purgeKbCache(queryClient, stableConfig, kb.id);
            onKbAccessDeniedRef.current?.();
            return;
          }
          if (err instanceof api.ApiClientError && err.status === 404) {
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
      )
      .finally(() => {
        if (pinnedAbortRef.current === controller) {
          pinnedAbortRef.current = null;
        }
      });

    return () => {
      controller.abort();
      if (pinnedAbortRef.current === controller) {
        pinnedAbortRef.current = null;
      }
      locateSeqRef.current += 1;
    };
  }, [
    accessDenied,
    showTeamQueueDenied,
    activeRequestId,
    inLoadedList,
    queueLoaded,
    queue.loading,
    queueFailed,
    stableConfig,
    kb.id,
    scope,
    locateNonce,
    queryClient,
  ]);

  const pager = safeData?.pagination;

  useEffect(() => {
    if (!activeRequestId || !inLoadedList) return;
    const scrollKey = `${kb.id}:${activeRequestId}:${pager?.page ?? 1}`;
    if (lastScrolledKeyRef.current === scrollKey) return;
    const el = selectedArticleRef.current;
    if (!el) return;
    lastScrolledKeyRef.current = scrollKey;
    el.scrollIntoView({ block: "nearest" });
  }, [activeRequestId, inLoadedList, kb.id, pager?.page]);

  const handleClearSelection = () => {
    setDismissedId(targetRequestId);
    pinnedAbortRef.current?.abort();
    pinnedAbortRef.current = null;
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
          disabled={accessDenied}
          onClick={() => {
            if (accessDenied) return;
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

  const handleRetryAccess = () => {
    lastPagesDeniedSigRef.current = "";
    setQueueAccessDenied(false);
    if (pagesAccessDenied) {
      void queryClient.resetQueries({
        queryKey: qk.kbPages(config, kb.id),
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
                setTeamQueueDenied(false);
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
                setTeamQueueDenied(false);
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
        right={safeData ? queue.controls : null}
      />
      {!safeData && (queue.loading || queueGate === "cleared") ? (
        <PageLoading label="正在加载知识需求" />
      ) : showTeamQueueDenied ? (
        <PageState
          title="没有查看全库需求的权限"
          description="查看全库知识需求需要本库编辑权限，你可以重试或切换查看自己提交的需求。"
          retry={() => {
            setTeamQueueDenied(false);
            refresh();
          }}
        >
          <Button
            type="button"
            size="sm"
            onClick={() => {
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
            <div className="mx-auto max-w-[1120px] px-6 max-[860px]:px-4">
              {safeData.items.map((r, idx) => {
                const isSelected = activeRequestId === r.id;
                const nextIsSelected =
                  safeData.items[idx + 1]?.id === activeRequestId;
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
      {item && !accessDenied && (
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
                  sourcePage: sourcePageValid ? sourcePage : undefined,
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
