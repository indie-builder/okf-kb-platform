import {
  type UseQueryResult,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  CornerUpLeft,
  GitBranch,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiClientError,
  approveKbProposal,
  getApiConnectionScope,
  getAuthSessionEpoch,
  rebaseProposal,
  rejectKbProposal,
} from "@/api";
import { PageLoading, PageState } from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  captureCacheGuard,
  invalidateKbData,
  invalidateQueryFamily,
  isTerminalAccessError,
  kbProposalQuery,
  kbProposalsQuery,
  purgeQueryData,
  purgeQueryFamily,
  qk,
} from "@/lib/queries";
import { cn, middleTruncate } from "@/lib/utils";
import type { ApiConfig, KbProposal, KbProposalStatus } from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

type ProposalFilter = KbProposalStatus | "all";

type BusyState = {
  id: string;
  action: "approve" | "rebase" | "reject";
};

type RebaseOutcome =
  | {
      kind: "proposal_changed";
      currentCandidateCommitSha?: string;
      currentUpdatedAt?: string;
    }
  | {
      kind: "needs_rebase";
      message: string;
      candidateBaseSha?: string;
      currentHeadSha?: string;
      conflictFiles?: string[];
    }
  | {
      kind: "dependency_drift";
      code?: string;
      message: string;
    }
  | {
      kind: "rebased_verified";
      headSha: string;
      reverifiedAt: string | null;
    }
  | {
      kind: "rebased_deps_pending";
      headSha: string;
      reverifiedAt: string | null;
      dependenciesCurrent: boolean;
    }
  | {
      kind: "conflict";
      headSha: string;
      conflictFiles: string[];
    };

const CLOSED: Record<
  Exclude<KbProposalStatus, "open">,
  [string, string, string]
> = {
  approved: ["bg-ok-dot", "已合并", "font-medium text-ok"],
  rejected: ["bg-err-dot", "已驳回", "font-medium text-err"],
  superseded: ["bg-muted-foreground", "已替代", "text-muted-foreground"],
};

const isPermissionError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

const isScenarioPath = (path: string) => {
  const norm = normalizeWikiPath(path);
  return (
    norm.startsWith("wiki/synthesis/") || norm.startsWith("wiki/entities/")
  );
};

const shortSha = (sha: string) => sha.slice(0, 8);

const formatFullTime = (iso?: string | null) => {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
};

function parseConflictInfo(e: ApiClientError) {
  const raw =
    e.details && typeof e.details === "object"
      ? (e.details as Record<string, unknown>)
      : null;
  const nested =
    raw?.details && typeof raw.details === "object"
      ? (raw.details as Record<string, unknown>)
      : raw?.error && typeof raw.error === "object"
        ? (raw.error as Record<string, unknown>)
        : raw;
  const nestedCode = typeof nested?.code === "string" ? nested.code : undefined;
  const reason = typeof nested?.reason === "string" ? nested.reason : undefined;
  const knownCode = (v?: string) =>
    v === "proposal_changed" ||
    v === "rebase_required" ||
    v === "dependency_drift" ||
    v === "version_conflict"
      ? v
      : undefined;
  const code =
    knownCode(e.code) ??
    knownCode(nestedCode) ??
    knownCode(reason) ??
    e.code ??
    nestedCode ??
    reason;
  const candidateBaseSha =
    typeof nested?.candidateBaseSha === "string" && nested.candidateBaseSha
      ? nested.candidateBaseSha
      : undefined;
  const currentHeadSha =
    typeof nested?.currentHeadSha === "string" && nested.currentHeadSha
      ? nested.currentHeadSha
      : undefined;
  const currentCandidateCommitSha =
    typeof nested?.currentCandidateCommitSha === "string" &&
    nested.currentCandidateCommitSha
      ? nested.currentCandidateCommitSha
      : undefined;
  const currentUpdatedAt =
    typeof nested?.currentUpdatedAt === "string" && nested.currentUpdatedAt
      ? nested.currentUpdatedAt
      : undefined;
  const conflictFiles = Array.isArray(nested?.conflictFiles)
    ? nested.conflictFiles.filter(
        (f): f is string => typeof f === "string" && f.length > 0,
      )
    : undefined;
  return {
    code,
    candidateBaseSha,
    currentHeadSha,
    currentCandidateCommitSha,
    currentUpdatedAt,
    conflictFiles,
  };
}

export interface KbProposalQueueProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onOpenCountChange?: (count: number) => void;
  onProposalApplied?: () => void;
  onNotify: Q.NotifyFn;
  selectedProposalId?: string;
  onSelectProposalId?: (proposalId?: string, replace?: boolean) => void;
  onOpenScenarioPage?: (pagePath: string) => void;
}

export function KbProposalQueue(p: KbProposalQueueProps) {
  const { config, kbId, canWritePages, onNotify, selectedProposalId } = p;
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<ProposalFilter>("open");
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(selectedProposalId ? [selectedProposalId] : []),
  );
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [conflict, setConflict] = useState<KbProposal | null>(null);
  const [reject, setReject] = useState<KbProposal | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [overrides, setOverrides] = useState<Record<string, KbProposal>>({});
  const [rebaseOutcomes, setRebaseOutcomes] = useState<
    Record<string, RebaseOutcome>
  >({});
  const [recentMerged, setRecentMerged] = useState<KbProposal | null>(null);
  const [permissionError, setPermissionError] = useState<Error | null>(null);
  const [failedDetailIds, setFailedDetailIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const openCb = useRef(p.onOpenCountChange);
  openCb.current = p.onOpenCountChange;
  const prevKbIdRef = useRef(kbId);
  const lastLocalSelectRef = useRef<string | null>(null);
  const selectedCardRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (prevKbIdRef.current === kbId) return;
    prevKbIdRef.current = kbId;
    setExpanded(new Set(selectedProposalId ? [selectedProposalId] : []));
    setBusy(null);
    setConflict(null);
    setReject(null);
    setRejectNote("");
    setOverrides({});
    setRebaseOutcomes({});
    setRecentMerged(null);
    setPermissionError(null);
  }, [kbId, selectedProposalId]);

  const scope = getApiConnectionScope(config);
  const scopeKbKey = `${scope}:${kbId}`;
  const prevScopeKbKeyRef = useRef(scopeKbKey);
  useEffect(() => {
    if (prevScopeKbKeyRef.current === scopeKbKey) return;
    prevScopeKbKeyRef.current = scopeKbKey;
    setFailedDetailIds((prev) => (prev.size === 0 ? prev : new Set()));
  }, [scopeKbKey]);
  const queue = Q.useQueue(
    p,
    "修订提案",
    filter,
    (opts) => kbProposalsQuery(config, kbId, { ...opts, status: filter }),
    filter === "open" ? "暂无待审批提案" : "当前状态下没有提案",
    { familyKey: qk.kbProposals(config, kbId) },
  );
  const openCount = queue.data?.openCount;
  useEffect(() => {
    if (openCount !== undefined) openCb.current?.(openCount);
  }, [openCount]);

  const listItems = queue.data?.items ?? [];
  const listItemsRef = useRef(listItems);
  listItemsRef.current = listItems;
  const matchedInList = selectedProposalId
    ? listItems.find((it) => it.id === selectedProposalId)
    : undefined;
  const selectedInList = Boolean(matchedInList);
  const queuePermissionDenied =
    !queue.isFetching && isPermissionError(queue.error);
  useEffect(() => {
    if (queue.data && !queue.isError && !queuePermissionDenied) {
      setPermissionError(null);
    }
  }, [queue.data, queue.isError, queuePermissionDenied]);

  const prevFilterRef = useRef(filter);
  const prevPermissionRefreshRef = useRef(p.refreshSignal);
  useEffect(() => {
    const filterChanged = prevFilterRef.current !== filter;
    const refreshChanged = prevPermissionRefreshRef.current !== p.refreshSignal;
    prevFilterRef.current = filter;
    prevPermissionRefreshRef.current = p.refreshSignal;
    if (filterChanged || refreshChanged) setPermissionError(null);
  }, [filter, p.refreshSignal]);
  const observedProposalIds = useMemo(
    () => [
      ...new Set([
        ...(selectedProposalId ? [selectedProposalId] : []),
        ...expanded,
      ]),
    ],
    [selectedProposalId, expanded],
  );
  const detailQueriesEnabled = !queuePermissionDenied && !permissionError;
  const detailQueries = useQueries({
    queries: observedProposalIds.map((id) => ({
      ...kbProposalQuery(config, kbId, id),
      enabled: detailQueriesEnabled,
    })),
  });
  const detailQueryById = useMemo(() => {
    const map = new Map<string, UseQueryResult<KbProposal>>();
    observedProposalIds.forEach((id, index) => {
      const q = detailQueries[index];
      if (q) map.set(id, q);
    });
    return map;
  }, [observedProposalIds, detailQueries]);
  useEffect(() => {
    setFailedDetailIds((prev) => {
      let next: Set<string> | null = null;
      observedProposalIds.forEach((id, index) => {
        const detailQ = detailQueries[index];
        if (!detailQ || detailQ.isFetching) return;
        const shouldMarkFailed =
          isTerminalAccessError(detailQ.error) ||
          (detailQ.isError && !detailQ.data);
        const shouldClearFailed = detailQ.isSuccess && Boolean(detailQ.data);
        if (shouldMarkFailed && !prev.has(id)) {
          next ??= new Set(prev);
          next.add(id);
        } else if (shouldClearFailed && prev.has(id)) {
          next ??= new Set(prev);
          next.delete(id);
        }
      });
      return next ?? prev;
    });
  }, [detailQueries, observedProposalIds]);
  const selectedDetailQuery = selectedProposalId
    ? detailQueryById.get(selectedProposalId)
    : undefined;
  const selectedDetailTerminalError = Boolean(
    selectedDetailQuery && isTerminalAccessError(selectedDetailQuery.error),
  );
  const selectedDetailPermissionDenied = Boolean(
    selectedDetailQuery &&
    !selectedDetailQuery.isFetching &&
    isPermissionError(selectedDetailQuery.error),
  );
  const deepPermissionDenied = detailQueries.some(
    (q) => !q.isFetching && isPermissionError(q.error),
  );
  const proposalAccessDenied = queuePermissionDenied || deepPermissionDenied;
  const accessBlocked = proposalAccessDenied || Boolean(permissionError);
  const activeConflict = accessBlocked ? null : conflict;
  const activeReject = accessBlocked ? null : reject;
  const activeRecentMerged = accessBlocked ? null : recentMerged;
  const selectedDeepProposal =
    selectedDetailTerminalError || queuePermissionDenied || permissionError
      ? undefined
      : selectedDetailQuery?.data;

  useEffect(() => {
    if (!proposalAccessDenied) return;
    purgeQueryFamily(queryClient, [scope, "kb", kbId, "proposal"]);
    purgeQueryFamily(queryClient, [scope, "kb", kbId, "proposals"]);
    setOverrides({});
    setRecentMerged(null);
    setRebaseOutcomes({});
    setConflict(null);
    setReject(null);
    setRejectNote("");
  }, [queryClient, scope, kbId, proposalAccessDenied]);

  const terminalMissingIdsKey = observedProposalIds
    .filter((id) => {
      const q = detailQueryById.get(id);
      if (!q) return false;
      return (
        !q.isFetching &&
        isTerminalAccessError(q.error) &&
        !isPermissionError(q.error)
      );
    })
    .join("\0");

  useEffect(() => {
    if (!terminalMissingIdsKey) return;
    const missingIds = terminalMissingIdsKey.split("\0");
    missingIds.forEach((id) => {
      purgeQueryData(queryClient, [scope, "kb", kbId, "proposal", id]);
    });
    setOverrides((prev) => {
      const toDelete = missingIds.filter((id) => id in prev);
      if (toDelete.length === 0) return prev;
      const next = { ...prev };
      toDelete.forEach((id) => {
        delete next[id];
      });
      return next;
    });
  }, [queryClient, scope, kbId, terminalMissingIdsKey]);

  const prevDeepRefreshRef = useRef(p.refreshSignal);
  const detailQueriesRef = useRef(detailQueries);
  detailQueriesRef.current = detailQueries;
  const detailQueriesEnabledRef = useRef(detailQueriesEnabled);
  detailQueriesEnabledRef.current = detailQueriesEnabled;
  useEffect(() => {
    if (prevDeepRefreshRef.current === p.refreshSignal) return;
    prevDeepRefreshRef.current = p.refreshSignal;
    if (detailQueriesEnabledRef.current) {
      detailQueriesRef.current.forEach((q) => {
        void q.refetch();
      });
    }
  }, [p.refreshSignal]);

  const removeFromExpanded = (id: string) => {
    setExpanded((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  const prevSelectedProposalIdRef = useRef(selectedProposalId);
  useEffect(() => {
    const prevId = prevSelectedProposalIdRef.current;
    prevSelectedProposalIdRef.current = selectedProposalId;
    if (
      prevId &&
      prevId !== selectedProposalId &&
      !listItemsRef.current.some((it) => it.id === prevId)
    ) {
      removeFromExpanded(prevId);
    }
    if (!selectedProposalId) return;
    setExpanded((s) =>
      s.has(selectedProposalId) ? s : new Set([...s, selectedProposalId]),
    );
  }, [selectedProposalId]);

  useEffect(() => {
    if (!selectedDeepProposal) return;
    setExpanded((s) =>
      s.has(selectedDeepProposal.id)
        ? s
        : new Set([...s, selectedDeepProposal.id]),
    );
  }, [selectedDeepProposal]);

  const selectedDetailStatus = selectedDetailQuery?.status;
  useEffect(() => {
    if (!selectedProposalId) return;
    if (lastLocalSelectRef.current === selectedProposalId) {
      lastLocalSelectRef.current = null;
      return;
    }
    const el = selectedCardRef.current;
    if (!el) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    el.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "nearest",
    });
  }, [selectedProposalId, selectedDetailStatus]);

  const invalidateProposal = (
    proposalId: string,
    mode: "refresh" | "applied" | "rejected" = "refresh",
  ) => {
    void invalidateQueryFamily(queryClient, qk.kbProposals(config, kbId));
    void invalidateQueryFamily(
      queryClient,
      qk.kbProposal(config, kbId, proposalId),
    );
    if (mode === "applied") {
      void invalidateKbData(queryClient, config, kbId, undefined, {
        skipSubkeys: ["proposals", "proposal"],
      });
      return;
    }
    if (mode === "rejected") {
      void invalidateQueryFamily(queryClient, qk.kbScenarios(config, kbId));
      void invalidateQueryFamily(queryClient, qk.kbActivity(config, kbId));
    }
  };

  const handleProposalTerminalError = (proposalId: string, err: unknown) => {
    if (isPermissionError(err)) {
      purgeQueryFamily(queryClient, [scope, "kb", kbId, "proposal"]);
      purgeQueryFamily(queryClient, [scope, "kb", kbId, "proposals"]);
      setOverrides({});
      setRecentMerged(null);
      setRebaseOutcomes({});
      setConflict(null);
      setReject(null);
      setRejectNote("");
      setPermissionError(
        err instanceof Error ? err : new Error("无法加载修订提案"),
      );
      return;
    }
    purgeQueryData(queryClient, qk.kbProposal(config, kbId, proposalId));
    setOverrides((prev) => {
      if (!(proposalId in prev)) return prev;
      const next = { ...prev };
      delete next[proposalId];
      return next;
    });
    setRebaseOutcomes((prev) => {
      if (!(proposalId in prev)) return prev;
      const next = { ...prev };
      delete next[proposalId];
      return next;
    });
    setRecentMerged((prev) => (prev?.id === proposalId ? null : prev));
    void invalidateQueryFamily(queryClient, qk.kbProposals(config, kbId));
  };

  const fetchFreshProposal = async (proposalId: string) => {
    const queryKey = qk.kbProposal(config, kbId, proposalId);
    await queryClient.cancelQueries({ queryKey, exact: true });
    return queryClient.fetchQuery({
      ...kbProposalQuery(config, kbId, proposalId),
      staleTime: 0,
    });
  };

  const retryAccess = () => {
    setPermissionError(null);
    queue.refresh();
    if (!queuePermissionDenied) {
      detailQueries.forEach((q) => {
        void q.refetch();
      });
    }
  };

  const copyText = (key: string, text: string) => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedKey(key);
        if (copyTimerRef.current !== null)
          window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey((cur) => (cur === key ? null : cur));
        }, 1800);
      },
      () => onNotify("复制失败，请允许浏览器访问剪贴板", "error"),
    );
  };

  const resolveTitle = (item: KbProposal) =>
    item.title.trim() ||
    p.pageTitleMap.get(normalizeWikiPath(item.path)) ||
    item.path;

  const mergeFreshProposal = (
    base: KbProposal,
    detailQ?: UseQueryResult<KbProposal>,
  ): KbProposal => {
    const ov = overrides[base.id];
    const detailBlocked =
      accessBlocked || Boolean(detailQ && isTerminalAccessError(detailQ.error));
    const cachedState = detailBlocked
      ? undefined
      : queryClient.getQueryState<KbProposal>(
          qk.kbProposal(config, kbId, base.id),
        );
    const cached =
      cachedState && !isTerminalAccessError(cachedState.error)
        ? cachedState.data
        : undefined;
    const deep = detailBlocked ? undefined : (detailQ?.data ?? cached);
    let best = base;
    if (deep && deep.updatedAt >= best.updatedAt) best = deep;
    if (ov && ov.updatedAt >= best.updatedAt) best = ov;
    return best;
  };

  const approve = async (item: KbProposal, force = false) => {
    if (!canWritePages || busy) return;
    setBusy({ id: item.id, action: "approve" });
    const canPublishCache = captureCacheGuard(config, kbId);
    const authEpoch = getAuthSessionEpoch();
    try {
      const approved = await approveKbProposal(config, kbId, item.id, {
        ...(force ? { force: true } : {}),
        expectedUpdatedAt: item.updatedAt,
        ...(item.candidateCommitSha
          ? { expectedCandidateCommitSha: item.candidateCommitSha }
          : {}),
      });
      if (getAuthSessionEpoch() !== authEpoch) return;
      if (canPublishCache()) {
        setOverrides((prev) => ({ ...prev, [item.id]: approved }));
        if (detailQueryById.has(item.id)) {
          queryClient.setQueryData(
            qk.kbProposal(config, kbId, item.id),
            approved,
          );
        }
        setRebaseOutcomes((prev) => {
          if (!(item.id in prev)) return prev;
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setRecentMerged(approved);
      }
      invalidateProposal(item.id, "applied");
      if (canPublishCache()) {
        p.onProposalApplied?.();
        onNotify(`已合入提案「${resolveTitle(approved)}」`, "success");
      }
    } catch (e) {
      if (getAuthSessionEpoch() !== authEpoch) return;
      if (e instanceof ApiClientError && e.status === 409) {
        const info = parseConflictInfo(e);
        if (info.code === "proposal_changed") {
          let fresh: KbProposal | null = null;
          let refreshErr: unknown = null;
          if (canPublishCache()) {
            try {
              fresh = await fetchFreshProposal(item.id);
            } catch (fetchErr) {
              if (
                prevKbIdRef.current !== kbId ||
                getAuthSessionEpoch() !== authEpoch
              )
                return;
              if (isTerminalAccessError(fetchErr)) {
                const canNotify = canPublishCache();
                handleProposalTerminalError(item.id, fetchErr);
                if (canNotify) {
                  onNotify(Q.errMsg(fetchErr, "获取最新提案失败"), "error");
                }
                return;
              }
              refreshErr = fetchErr;
            }
            if (
              prevKbIdRef.current !== kbId ||
              getAuthSessionEpoch() !== authEpoch
            )
              return;
          }
          if (canPublishCache()) {
            if (fresh) {
              setOverrides((prev) => ({ ...prev, [item.id]: fresh }));
            }
            setRebaseOutcomes((prev) => ({
              ...prev,
              [item.id]: {
                kind: "proposal_changed",
                currentCandidateCommitSha:
                  info.currentCandidateCommitSha ??
                  fresh?.candidateCommitSha ??
                  undefined,
                currentUpdatedAt: info.currentUpdatedAt ?? fresh?.updatedAt,
              },
            }));
            setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
          }
          invalidateProposal(item.id);
          if (canPublishCache()) {
            onNotify(
              refreshErr
                ? Q.errMsg(
                    refreshErr,
                    "提案内容或候选分支已更新，但刷新最新差异失败，请稍后重试",
                  )
                : "提案内容或候选分支已更新，请先核对最新差异后再批准合入",
              "error",
            );
          }
          return;
        }
        if (info.code === "rebase_required") {
          if (canPublishCache()) {
            setRebaseOutcomes((prev) => ({
              ...prev,
              [item.id]: {
                kind: "needs_rebase",
                message: e.message,
                candidateBaseSha:
                  info.candidateBaseSha ?? item.candidateBaseSha ?? undefined,
                currentHeadSha: info.currentHeadSha,
                conflictFiles: info.conflictFiles,
              },
            }));
            setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
            onNotify("候选分支落后于主干，请先执行变基复核", "error");
          }
          return;
        }
        if (info.code === "dependency_drift" || item.candidateBranch) {
          if (canPublishCache()) {
            setRebaseOutcomes((prev) => ({
              ...prev,
              [item.id]: {
                kind: "dependency_drift",
                code: info.code,
                message: e.message,
              },
            }));
            setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
            onNotify(Q.errMsg(e, "合入提案失败"), "error");
          }
          return;
        }
        if (!force && (info.code === "version_conflict" || !info.code)) {
          if (canPublishCache()) setConflict(item);
          return;
        }
      }
      if (canPublishCache()) {
        onNotify(Q.errMsg(e, "合入提案失败"), "error");
      }
    } finally {
      setBusy(null);
    }
  };

  const rebase = async (item: KbProposal) => {
    if (!canWritePages || busy || !item.candidateBranch) return;
    setBusy({ id: item.id, action: "rebase" });
    setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
    const canPublishCache = captureCacheGuard(config, kbId);
    const authEpoch = getAuthSessionEpoch();
    try {
      const res = await rebaseProposal(config, kbId, item.id);
      if (getAuthSessionEpoch() !== authEpoch) return;
      if (!res.rebased) {
        if (canPublishCache()) {
          setRebaseOutcomes((prev) => ({
            ...prev,
            [item.id]: {
              kind: "conflict",
              headSha: res.headSha,
              conflictFiles: res.conflictFiles,
            },
          }));
          onNotify(
            `候选分支变基存在 ${res.conflictFiles.length} 个冲突文件，请先处理冲突`,
            "error",
          );
        }
        return;
      }
      let fresh = res.proposal;
      let refreshFailed = false;
      if (canPublishCache()) {
        try {
          fresh = await fetchFreshProposal(item.id);
        } catch (fetchErr) {
          if (
            prevKbIdRef.current !== kbId ||
            getAuthSessionEpoch() !== authEpoch
          )
            return;
          if (isTerminalAccessError(fetchErr)) {
            const canNotify = canPublishCache();
            handleProposalTerminalError(item.id, fetchErr);
            if (canNotify) {
              onNotify(Q.errMsg(fetchErr, "刷新变基后提案失败"), "error");
            }
            return;
          }
          refreshFailed = true;
          if (canPublishCache()) {
            onNotify(
              Q.errMsg(
                fetchErr,
                "变基成功，但刷新最新提案详情失败，暂显示变基返回结果",
              ),
              "error",
            );
          }
        }
        if (prevKbIdRef.current !== kbId || getAuthSessionEpoch() !== authEpoch)
          return;
      }
      const depsVerified =
        res.dependenciesCurrent && Boolean(fresh.reverifiedAt);
      if (canPublishCache()) {
        setOverrides((prev) => ({ ...prev, [item.id]: fresh }));
        setRebaseOutcomes((prev) => ({
          ...prev,
          [item.id]: depsVerified
            ? {
                kind: "rebased_verified",
                headSha: res.headSha,
                reverifiedAt: fresh.reverifiedAt ?? null,
              }
            : {
                kind: "rebased_deps_pending",
                headSha: res.headSha,
                reverifiedAt: fresh.reverifiedAt ?? null,
                dependenciesCurrent: res.dependenciesCurrent,
              },
        }));
      }
      invalidateProposal(item.id);
      if (!refreshFailed && canPublishCache()) {
        onNotify(
          depsVerified
            ? "候选分支变基并复核通过"
            : "候选分支已完成变基，但存在待复核依赖",
          depsVerified ? "success" : "info",
        );
      }
    } catch (e) {
      if (getAuthSessionEpoch() !== authEpoch) return;
      if (canPublishCache()) {
        onNotify(Q.errMsg(e, "候选分支变基复核失败"), "error");
      }
    } finally {
      setBusy(null);
    }
  };

  const submitReject = async () => {
    if (!canWritePages || !reject || busy) return;
    const target = reject;
    const note = rejectNote.trim();
    setBusy({ id: target.id, action: "reject" });
    const canPublishCache = captureCacheGuard(config, kbId);
    const authEpoch = getAuthSessionEpoch();
    try {
      const rejected = await rejectKbProposal(
        config,
        kbId,
        target.id,
        note ? { note } : {},
      );
      if (getAuthSessionEpoch() !== authEpoch) return;
      if (canPublishCache()) {
        setOverrides((prev) => ({ ...prev, [target.id]: rejected }));
        if (detailQueryById.has(target.id)) {
          queryClient.setQueryData(
            qk.kbProposal(config, kbId, target.id),
            rejected,
          );
        }
        setRebaseOutcomes((prev) => {
          if (!(target.id in prev)) return prev;
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
      }
      invalidateProposal(target.id, "rejected");
      if (canPublishCache()) {
        setReject(null);
        setRejectNote("");
        onNotify(`已驳回提案「${resolveTitle(target)}」`, "info");
      }
    } catch (e) {
      if (getAuthSessionEpoch() !== authEpoch) return;
      if (canPublishCache()) {
        onNotify(Q.errMsg(e, "驳回提案失败"), "error");
      }
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) => {
    const isExpanded = expanded.has(id);
    setExpanded(
      (s) => new Set(isExpanded ? [...s].filter((x) => x !== id) : [...s, id]),
    );
    if (isExpanded) {
      if (selectedProposalId === id) p.onSelectProposalId?.(undefined);
    } else {
      lastLocalSelectRef.current = id;
      p.onSelectProposalId?.(id);
    }
  };

  const delta = (a: number, d: number) => (
    <span className={`inline-flex shrink-0 gap-1.5 font-medium ${Q.CLS.mono}`}>
      <span className="text-ok">+{a}</span>
      <span className="text-err">-{d}</span>
    </span>
  );

  const renderCopyButton = (key: string, value: string, label: string) => {
    const copied = copiedKey === key;
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="h-6 min-w-[60px] px-1.5 text-[12px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        aria-label={label}
        onClick={() => copyText(key, value)}
      >
        {copied ? (
          <>
            <Check size={11} className="text-ok" aria-hidden="true" />
            已复制
          </>
        ) : (
          <>
            <Copy size={11} aria-hidden="true" />
            复制
          </>
        )}
      </Button>
    );
  };

  const renderReturnActions = (
    item: KbProposal,
    emphasize: boolean,
    includeBoth = false,
  ) => {
    const canReturnScenario =
      Boolean(p.onOpenScenarioPage) && isScenarioPath(item.path);
    if (canReturnScenario) {
      return (
        <>
          <Button
            type="button"
            variant={emphasize ? "default" : "ghost"}
            size="xs"
            className={cn(
              "min-w-[82px]",
              !emphasize &&
                "text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
            )}
            onClick={() => p.onOpenScenarioPage?.(item.path)}
          >
            <CornerUpLeft size={12} aria-hidden="true" />
            回到场景
          </Button>
          {includeBoth && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="min-w-[82px] bg-surface"
              onClick={() => p.onNavigateWiki(item.path)}
            >
              <ArrowUpRight size={12} aria-hidden="true" />
              查看文档
            </Button>
          )}
        </>
      );
    }
    if (!emphasize && !includeBoth) return null;
    return (
      <Button
        type="button"
        variant={emphasize ? "default" : "ghost"}
        size="xs"
        className={cn(
          "min-w-[82px]",
          !emphasize &&
            "text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
        )}
        onClick={() => p.onNavigateWiki(item.path)}
      >
        <ArrowUpRight size={12} aria-hidden="true" />
        查看文档
      </Button>
    );
  };

  const renderMergedBanner = (merged: KbProposal, inline: boolean) => (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2.5 border-ok-border bg-ok-bg px-6 py-2.5 text-[12px] text-ok",
        inline ? "border-t" : "border-b",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <CheckCircle2
          size={15}
          className="shrink-0 text-ok"
          aria-hidden="true"
        />
        <span className="font-medium text-foreground">
          已合入提案「{resolveTitle(merged)}」
        </span>
        {merged.appliedCommitSha && (
          <span
            title={merged.appliedCommitSha}
            className="rounded-[6px] border border-ok-border bg-surface px-1.5 py-0.5 font-mono text-[12px] text-ok tabular-nums"
          >
            提交 {shortSha(merged.appliedCommitSha)}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {renderReturnActions(merged, true, true)}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-ok [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/80 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
          aria-label="关闭合入确认提示"
          onClick={() => setRecentMerged(null)}
        >
          <X size={13} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );

  const renderRebaseButton = (
    item: KbProposal,
    prominent: boolean,
    disabled = false,
  ) => {
    const isRebasing = busy?.id === item.id && busy.action === "rebase";
    return (
      <Button
        type="button"
        variant={prominent ? "default" : "outline"}
        size="xs"
        className={cn("min-w-[94px]", !prominent && "bg-surface")}
        disabled={busy !== null || disabled}
        onClick={() => void rebase(item)}
      >
        {isRebasing ? (
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
        ) : (
          <GitBranch size={12} aria-hidden="true" />
        )}
        {isRebasing ? "变基中..." : "变基复核"}
      </Button>
    );
  };

  const renderOutcomeBanner = (
    item: KbProposal,
    outcome: RebaseOutcome,
    canAct: boolean,
    drift: number,
    staleCount: number,
    unresolvedCount: number,
    detailFetching: boolean,
  ) => {
    if (outcome.kind === "proposal_changed") {
      return (
        <div
          role="alert"
          aria-live="polite"
          className="space-y-1 rounded-[10px] border border-warn-border bg-warn-bg/85 px-3.5 py-2.5 text-[12px] text-warn"
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle
              size={14}
              className="shrink-0 text-warn"
              aria-hidden="true"
            />
            <Badge variant="warning">提案已更新</Badge>
            <span className="font-mono text-[12px] text-warn">
              proposal_changed
            </span>
          </div>
          <p className="m-0 leading-relaxed text-warn">
            提案内容或候选分支已更新，请先核对最新差异后再批准合入
          </p>
          {(outcome.currentCandidateCommitSha || outcome.currentUpdatedAt) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] text-warn tabular-nums">
              {outcome.currentCandidateCommitSha && (
                <span title={outcome.currentCandidateCommitSha}>
                  最新提交 {shortSha(outcome.currentCandidateCommitSha)}
                </span>
              )}
              {outcome.currentUpdatedAt && (
                <span title={formatFullTime(outcome.currentUpdatedAt)}>
                  更新时间 {formatRelativeTime(outcome.currentUpdatedAt)}
                </span>
              )}
            </div>
          )}
        </div>
      );
    }

    if (outcome.kind === "needs_rebase") {
      return (
        <div
          role="alert"
          aria-live="polite"
          className="flex flex-wrap items-start justify-between gap-3 rounded-[10px] border border-warn-border bg-warn-bg/85 px-3.5 py-2.5 text-[12px] text-warn"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <AlertTriangle
                size={14}
                className="shrink-0 text-warn"
                aria-hidden="true"
              />
              <Badge variant="warning">需先变基复核</Badge>
              <span className="font-mono text-[12px] text-warn">
                rebase_required
              </span>
            </div>
            <p className="m-0 leading-relaxed text-warn">
              候选分支基线已落后于当前主干，需先执行变基复核并核对更新后的差异，再批准合入。
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] text-warn tabular-nums">
              {outcome.candidateBaseSha && (
                <span title={outcome.candidateBaseSha}>
                  候选基线 {shortSha(outcome.candidateBaseSha)}
                </span>
              )}
              {outcome.currentHeadSha && (
                <span title={outcome.currentHeadSha}>
                  主干 HEAD {shortSha(outcome.currentHeadSha)}
                </span>
              )}
            </div>
            {!outcome.currentHeadSha && outcome.message && (
              <div className="font-mono text-[12px] wrap-anywhere text-warn">
                {outcome.message}
              </div>
            )}
            {outcome.conflictFiles && outcome.conflictFiles.length > 0 && (
              <div className="mt-1.5 space-y-1">
                <div className="font-medium text-warn tabular-nums">
                  涉及冲突文件（{outcome.conflictFiles.length}）：
                </div>
                <ul className="m-0 list-none space-y-1 p-0">
                  {outcome.conflictFiles.map((file) => (
                    <li
                      key={`${item.id}:need:${file}`}
                      className="flex flex-wrap items-center gap-1.5 rounded-[7px] border border-warn-border bg-surface px-2 py-1"
                    >
                      <code
                        title={file}
                        className="min-w-0 flex-1 truncate font-mono text-[12px] text-foreground"
                      >
                        {middleTruncate(file, 44)}
                      </code>
                      {renderCopyButton(
                        `need:${item.id}:${file}`,
                        file,
                        `复制文件路径 ${file}`,
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {canAct && item.candidateBranch && (
            <div className="shrink-0">
              {renderRebaseButton(item, true, detailFetching)}
            </div>
          )}
        </div>
      );
    }

    if (outcome.kind === "dependency_drift") {
      return (
        <div
          role="alert"
          aria-live="polite"
          className="space-y-1.5 rounded-[10px] border border-err-border bg-err-bg/85 px-3.5 py-2.5 text-[12px] text-err"
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle
              size={14}
              className="shrink-0 text-err"
              aria-hidden="true"
            />
            <Badge variant="destructive">
              {outcome.code === "dependency_drift"
                ? "关联依赖已漂移"
                : "无法直接合入"}
            </Badge>
            {outcome.code && (
              <span className="font-mono text-[12px] text-err">
                {outcome.code}
              </span>
            )}
          </div>
          <p className="m-0 leading-relaxed wrap-anywhere text-err">
            {outcome.message}
          </p>
        </div>
      );
    }

    if (outcome.kind === "rebased_verified") {
      return (
        <div
          role="status"
          aria-live="polite"
          className="space-y-1 rounded-[10px] border border-ok-border bg-ok-bg/85 px-3.5 py-2.5 text-[12px] text-ok"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">变基成功</Badge>
            <Badge variant="success">已复核</Badge>
            <span
              title={outcome.headSha}
              className="font-mono text-[12px] text-ok tabular-nums"
            >
              主干 HEAD {shortSha(outcome.headSha)}
            </span>
          </div>
          <p className="m-0 leading-relaxed text-ok">
            候选分支已同步至最新主干且依赖校验通过，请审阅下方刷新后的差异并点击「批准合入」。
          </p>
        </div>
      );
    }

    if (outcome.kind === "rebased_deps_pending") {
      return (
        <div
          role="status"
          aria-live="polite"
          className="space-y-1.5 rounded-[10px] border border-warn-border bg-warn-bg/85 px-3.5 py-2.5 text-[12px] text-warn"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="warning">已变基 · 依赖待复核</Badge>
            <span
              title={outcome.headSha}
              className="font-mono text-[12px] text-warn tabular-nums"
            >
              主干 HEAD {shortSha(outcome.headSha)}
            </span>
          </div>
          <p className="m-0 leading-relaxed text-warn">
            Git
            候选分支已同步至最新主干，但依赖或声明复核未全部通过，请在批准合入前逐项核对：
          </p>
          <ul className="m-0 list-disc space-y-0.5 pl-4 text-warn">
            {!outcome.dependenciesCurrent && (
              <li>
                候选文档校验或关联声明预检未通过，依赖状态与当前主干可能存在漂移。
              </li>
            )}
            {!outcome.reverifiedAt && (
              <li>服务端未记录复核时间戳，请人工复核完整变更内容。</li>
            )}
            {item.preflightSummary && drift > 0 && (
              <li className="tabular-nums">
                依据预检：共 {item.preflightSummary.totalClaims} 条声明，
                {staleCount > 0 ? `${staleCount} 条过期` : ""}
                {staleCount > 0 && unresolvedCount > 0 ? "、" : ""}
                {unresolvedCount > 0 ? `${unresolvedCount} 条未解析` : ""}。
              </li>
            )}
            {item.lintWarnings.map((w, i) => (
              <li key={`${item.id}:dep-lint:${w.code}:${w.target ?? i}`}>
                格式校验提醒：{w.message}
              </li>
            ))}
          </ul>
        </div>
      );
    }

    return (
      <div
        role="alert"
        aria-live="polite"
        className="space-y-2 rounded-[10px] border border-err-border bg-err-bg/85 px-3.5 py-2.5 text-[12px] text-err"
      >
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle
            size={14}
            className="shrink-0 text-err"
            aria-hidden="true"
          />
          <Badge variant="destructive">变基冲突</Badge>
          <span
            title={outcome.headSha}
            className="font-mono text-[12px] text-err tabular-nums"
          >
            主干 HEAD {shortSha(outcome.headSha)}
          </span>
        </div>
        <p className="m-0 leading-relaxed text-err tabular-nums">
          候选分支无法自动变基至最新主干，共 {outcome.conflictFiles.length}{" "}
          个文件存在合并冲突。已保留当前差异与审阅上下文，请先解决冲突或驳回后重新生成提案。
        </p>
        {outcome.conflictFiles.length > 0 && (
          <ul className="m-0 list-none space-y-1 p-0">
            {outcome.conflictFiles.map((file) => (
              <li
                key={`${item.id}:conflict:${file}`}
                className="flex flex-wrap items-center gap-1.5 rounded-[7px] border border-err-border bg-surface px-2.5 py-1"
              >
                <code
                  title={file}
                  className="min-w-0 flex-1 truncate font-mono text-[12px] text-foreground"
                >
                  {middleTruncate(file, 44)}
                </code>
                {renderCopyButton(
                  `conflict:${item.id}:${file}`,
                  file,
                  `复制冲突文件路径 ${file}`,
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const renderItem = (rawItem: KbProposal, pinned = false) => {
    const detailQ = detailQueryById.get(rawItem.id);
    const item = mergeFreshProposal(rawItem, detailQ);
    const isSelected = selectedProposalId === item.id;
    const exp = expanded.has(item.id);
    const cachedDetailState = detailQ
      ? undefined
      : queryClient.getQueryState<KbProposal>(
          qk.kbProposal(config, kbId, item.id),
        );
    const cachedDetailTerminal = Boolean(
      cachedDetailState && isTerminalAccessError(cachedDetailState.error),
    );
    const cachedDetailUnverifiedError = Boolean(
      cachedDetailState &&
      cachedDetailState.status === "error" &&
      !cachedDetailState.data,
    );
    const isItemDetailFetching = Boolean(detailQ?.isFetching);
    const isItemDetailTerminal = Boolean(
      detailQ && !detailQ.isFetching && isTerminalAccessError(detailQ.error),
    );
    const actionsDisabled =
      failedDetailIds.has(item.id) ||
      isItemDetailFetching ||
      isItemDetailTerminal ||
      Boolean(detailQ?.isError && !detailQ.data) ||
      cachedDetailTerminal ||
      cachedDetailUnverifiedError;
    const isItemDetailError =
      !pinned &&
      Boolean(
        detailQ &&
        !detailQ.isFetching &&
        detailQ.isError &&
        !isPermissionError(detailQ.error),
      );
    const isApproving = busy?.id === item.id && busy.action === "approve";
    const anyBusy = busy !== null;
    const title = resolveTitle(item);
    const [diffLines, add, del] = Q.parseDiff(item.diffText);
    const staleCount = item.preflightSummary?.staleCount ?? 0;
    const unresolvedCount = item.preflightSummary?.unresolvedCount ?? 0;
    const drift = staleCount + unresolvedCount;
    const closed = item.status === "open" ? null : CLOSED[item.status];
    const canAct = canWritePages && item.status === "open";
    const outcome = rebaseOutcomes[item.id];
    const isNeedsRebase = outcome?.kind === "needs_rebase";
    const showInlineMerged = activeRecentMerged?.id === item.id;
    const canShowRowReturn =
      (item.status === "open" || item.status === "approved") &&
      !showInlineMerged;

    return (
      <div
        key={item.id}
        ref={isSelected ? selectedCardRef : undefined}
        className={cn(
          "bg-surface transition-colors duration-[140ms] ease-[var(--ease-out)]",
          isSelected &&
            "bg-surface-subtle text-foreground shadow-[inset_2px_0_0_var(--primary),inset_0_0_0_1px_var(--border-strong)]",
        )}
      >
        {pinned && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/80 px-6 py-1.5 text-[12px] text-foreground">
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-medium">已定位提案</span>
              <span
                title={item.id}
                className="font-mono text-[12px] text-text-secondary tabular-nums"
              >
                {middleTruncate(item.id, 32)}
              </span>
            </div>
            {p.onSelectProposalId && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-6 px-2 text-[12px] text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/80 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                onClick={() => p.onSelectProposalId?.(undefined)}
              >
                返回列表
              </Button>
            )}
          </div>
        )}

        <div
          className={cn(
            Q.CLS.row,
            isSelected &&
              "[@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/80",
          )}
        >
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {closed ? (
                Q.dot(closed[0], closed[1], closed[2])
              ) : (
                <Badge variant="warning">待审批</Badge>
              )}
              {item.candidateBranch && (
                <Badge variant="accent">
                  <GitBranch size={11} aria-hidden="true" />
                  候选分支隔离提案
                </Badge>
              )}
              {item.candidateBranch &&
                (!outcome || outcome.kind === "proposal_changed") &&
                (item.reverifiedAt ? (
                  <Badge variant="success">已复核</Badge>
                ) : item.rebasedFromSha ? (
                  <Badge variant="warning">已变基 · 依赖待复核</Badge>
                ) : (
                  item.status === "open" && (
                    <Badge variant="outline">待变基复核</Badge>
                  )
                ))}
              {Q.pageLink(
                title,
                () => p.onNavigateWiki(item.path),
                "text-[13px]",
              )}
              <span
                title={item.path}
                className="truncate font-mono text-[12px] text-muted-foreground"
              >
                {middleTruncate(item.path, 48)}
              </span>
              {item.lintWarnings.length > 0 &&
                Q.dot(
                  "bg-warn-dot",
                  <span className="tabular-nums">
                    {item.lintWarnings.length} 项格式提醒
                  </span>,
                  "font-medium text-warn",
                )}
              {drift > 0 &&
                Q.dot(
                  "bg-warn-dot",
                  <span className="tabular-nums">{drift} 条依据待复核</span>,
                  "text-warn",
                )}
            </div>
            {item.summary.trim() && (
              <p className="text-[13px] text-foreground">{item.summary}</p>
            )}
            {Q.meta([
              item.proposerEmail?.trim() || "Agent API Key",
              <span className={`${Q.CLS.mono} text-muted-foreground`}>
                {formatRelativeTime(item.createdAt)}
              </span>,
              (add > 0 || del > 0) && delta(add, del),
              item.appliedCommitSha && (
                <span
                  title={item.appliedCommitSha}
                  className={`${Q.CLS.mono} text-ok`}
                >
                  合入 {shortSha(item.appliedCommitSha)}
                </span>
              ),
              item.reviewNote?.trim() && (
                <span className="truncate text-text-secondary">
                  备注：{item.reviewNote}
                </span>
              ),
            ])}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="min-w-[84px] text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              aria-expanded={exp}
              onClick={() => toggle(item.id)}
            >
              <ChevronRight
                size={12}
                aria-hidden="true"
                className={cn(
                  "transition-transform duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                  exp && "rotate-90",
                )}
              />
              {exp ? "收起变更" : "查看变更"}
            </Button>
            {canShowRowReturn && renderReturnActions(item, false)}
            {canAct &&
              item.candidateBranch &&
              !isNeedsRebase &&
              renderRebaseButton(item, false, actionsDisabled)}
            {canAct && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="min-w-[60px] text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err"
                disabled={anyBusy || actionsDisabled}
                data-agent-confirm={`驳回修订提案「${title}」（${item.path}）`}
                onClick={() => {
                  setRejectNote("");
                  setReject(item);
                }}
              >
                驳回
              </Button>
            )}
            {canAct && (
              <Button
                type="button"
                variant="default"
                size="xs"
                className="min-w-[92px]"
                disabled={anyBusy || actionsDisabled}
                data-agent-confirm={`批准并合入修订提案「${title}」（${item.path}）`}
                onClick={() => void approve(item)}
              >
                {isApproving ? (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Check size={12} aria-hidden="true" />
                )}
                {isApproving ? "合入中..." : "批准合入"}
              </Button>
            )}
          </div>
        </div>

        {outcome && (
          <div className="border-t border-border-subtle bg-surface-subtle/60 px-6 py-2.5">
            {renderOutcomeBanner(
              item,
              outcome,
              canAct,
              drift,
              staleCount,
              unresolvedCount,
              actionsDisabled,
            )}
          </div>
        )}

        {showInlineMerged &&
          activeRecentMerged &&
          renderMergedBanner(activeRecentMerged, true)}

        {exp && (
          <div className="border-t border-border-subtle bg-surface">
            {item.candidateBranch && (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border-subtle bg-surface-subtle/60 px-6 py-2 text-[12px] text-text-secondary">
                <span className="inline-flex max-w-full items-center gap-1 rounded-[6px] border border-accent-border bg-accent/80 px-2 py-0.5">
                  <GitBranch
                    size={12}
                    className="shrink-0 text-accent-foreground"
                    aria-hidden="true"
                  />
                  <code
                    title={item.candidateBranch}
                    className="truncate font-mono text-[12px] font-medium text-accent-foreground"
                  >
                    {middleTruncate(item.candidateBranch, 44)}
                  </code>
                </span>
                {renderCopyButton(
                  `branch:${item.id}`,
                  item.candidateBranch,
                  `复制候选分支 ${item.candidateBranch}`,
                )}
                {item.candidateCommitSha && (
                  <span
                    title={item.candidateCommitSha}
                    className="font-mono text-[12px] text-text-secondary tabular-nums"
                  >
                    提交 {shortSha(item.candidateCommitSha)}
                  </span>
                )}
                {item.candidateBaseSha && (
                  <span
                    title={item.candidateBaseSha}
                    className="font-mono text-[12px] text-text-secondary tabular-nums"
                  >
                    基线 {shortSha(item.candidateBaseSha)}
                  </span>
                )}
                {item.rebasedFromSha && (
                  <span
                    title={item.rebasedFromSha}
                    className="font-mono text-[12px] text-text-secondary tabular-nums"
                  >
                    原基线 {shortSha(item.rebasedFromSha)}
                  </span>
                )}
                {item.reverifiedAt && (
                  <span
                    title={formatFullTime(item.reverifiedAt)}
                    className="font-mono text-[12px] text-muted-foreground tabular-nums"
                  >
                    复核时间 {formatRelativeTime(item.reverifiedAt)}
                  </span>
                )}
              </div>
            )}
            {item.lintWarnings.length > 0 && (
              <div className="flex flex-col gap-1 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn">
                {item.lintWarnings.map((w, i) => (
                  <div
                    key={`${item.id}-${w.code}-${w.target ?? i}`}
                    className="flex items-center gap-1.5"
                  >
                    <AlertTriangle
                      size={12}
                      className="shrink-0 text-warn"
                      aria-hidden="true"
                    />
                    <span>{w.message}</span>
                  </div>
                ))}
              </div>
            )}
            {item.preflightSummary && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border-subtle bg-surface-subtle/60 px-6 py-1.5 text-[12px] text-text-secondary tabular-nums">
                <span>声明预检：共 {item.preflightSummary.totalClaims} 条</span>
                <span
                  className={
                    staleCount > 0
                      ? "font-medium text-warn"
                      : "text-muted-foreground"
                  }
                >
                  过期 {staleCount}
                </span>
                <span
                  className={
                    unresolvedCount > 0
                      ? "font-medium text-warn"
                      : "text-muted-foreground"
                  }
                >
                  未解析 {unresolvedCount}
                </span>
              </div>
            )}
            {isItemDetailError && detailQ && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn"
              >
                <span className="min-w-0 truncate">
                  {isItemDetailTerminal
                    ? "未找到该提案或已被移除"
                    : detailQ.data
                      ? "刷新最新提案详情失败，当前保留上次内容"
                      : "刷新最新提案详情失败，当前展示列表内容"}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 shrink-0 bg-surface px-2"
                  onClick={() => void detailQ.refetch()}
                >
                  重试
                </Button>
              </div>
            )}
            <div
              className={`flex items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/60 px-6 py-1.5 text-muted-foreground ${Q.CLS.mono}`}
            >
              <span title={item.path} className="truncate">
                {item.path}
              </span>
              <span className="inline-flex shrink-0 items-center gap-2">
                {isItemDetailFetching && (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1 text-[12px] text-muted-foreground"
                  >
                    <Loader2
                      size={11}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                    同步最新差异...
                  </span>
                )}
                {delta(add, del)}
              </span>
            </div>
            <Q.DiffView
              lines={diffLines}
              keyPrefix={item.id}
              lineNums
              cls="max-h-[380px] py-1.5 text-[12px] leading-relaxed"
              empty="无文本差异内容。"
            />
          </div>
        )}
      </div>
    );
  };

  const pinnedDeepProposal =
    selectedProposalId && !selectedInList && selectedDeepProposal
      ? selectedDeepProposal
      : null;
  const showDeepLoading =
    Boolean(selectedProposalId) &&
    !selectedInList &&
    !queuePermissionDenied &&
    !permissionError &&
    Boolean(
      selectedDetailQuery &&
      (selectedDetailQuery.isPending ||
        (!selectedDeepProposal && selectedDetailQuery.isFetching)),
    );
  const showDeepError =
    Boolean(selectedProposalId) &&
    Boolean(selectedDetailQuery?.isError) &&
    (!selectedInList || selectedDetailPermissionDenied) &&
    (!selectedDeepProposal || selectedDetailTerminalError);
  const deepErrorMessage = Q.errMsg(
    selectedDetailQuery?.error,
    "未找到该提案或无权查看",
  );
  const showDeepRefreshWarning =
    Boolean(pinnedDeepProposal) &&
    Boolean(selectedDetailQuery?.isError) &&
    !selectedDetailTerminalError;
  const mergedRenderedInline = Boolean(
    activeRecentMerged &&
    (listItems.some((it) => it.id === activeRecentMerged.id) ||
      pinnedDeepProposal?.id === activeRecentMerged.id),
  );
  const showTopMergedBanner = Boolean(
    activeRecentMerged && !mergedRenderedInline,
  );
  const hasTopContext = Boolean(
    pinnedDeepProposal ||
    showDeepLoading ||
    showDeepError ||
    showTopMergedBanner,
  );

  const statusSelect = Q.filterSelect(
    filter,
    setFilter,
    [
      ["open", "待审批"],
      ["all", "全部状态"],
      ["approved", "已合并"],
      ["rejected", "已驳回"],
      ["superseded", "已替代"],
    ],
    "按状态筛选修订提案",
  );
  const isCalmEmpty =
    !queue.failure &&
    !permissionError &&
    !deepPermissionDenied &&
    !hasTopContext &&
    !queue.query.trim() &&
    listItems.length === 0 &&
    queue.data?.pagination?.total === 0;
  const hideToolbar = isCalmEmpty && filter === "open";

  return (
    <>
      {hideToolbar ? queue.refreshWarning : queue.toolbar(statusSelect)}

      {showTopMergedBanner &&
        activeRecentMerged &&
        renderMergedBanner(activeRecentMerged, false)}

      {showDeepLoading && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-border-subtle bg-surface-subtle/80 px-6 py-3 text-[12px] text-foreground"
        >
          <Loader2
            size={14}
            className="animate-spin text-accent-foreground"
            aria-hidden="true"
          />
          <span>正在加载定位提案详情...</span>
        </div>
      )}

      {showDeepError && selectedProposalId && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-warn-border bg-warn-bg px-6 py-3.5 text-[12px] text-warn"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle
              size={16}
              className="mt-0.5 shrink-0 text-warn"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-0.5">
              <div className="text-[13px] font-semibold text-foreground">
                未找到该提案或无权查看
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-warn">
                <span
                  title={selectedProposalId}
                  className="font-mono text-[12px] tabular-nums"
                >
                  提案 ID：{middleTruncate(selectedProposalId, 36)}
                </span>
                {deepErrorMessage &&
                  deepErrorMessage !== "未找到该提案或无权查看" && (
                    <span className="truncate">{deepErrorMessage}</span>
                  )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="min-w-[68px] bg-surface"
              onClick={() => {
                const recoverList =
                  selectedDetailPermissionDenied ||
                  deepPermissionDenied ||
                  Boolean(permissionError);
                setPermissionError(null);
                void selectedDetailQuery?.refetch();
                if (recoverList && !queue.data && !queue.isFetching) {
                  queue.refresh();
                }
              }}
            >
              <RotateCcw size={12} aria-hidden="true" />
              重试
            </Button>
            {p.onSelectProposalId && (
              <Button
                type="button"
                variant="default"
                size="xs"
                className="min-w-[96px]"
                onClick={() => {
                  if (deepPermissionDenied || permissionError) {
                    setPermissionError(null);
                    queue.refresh();
                  }
                  removeFromExpanded(selectedProposalId);
                  p.onSelectProposalId?.(undefined, true);
                }}
              >
                返回提案列表
              </Button>
            )}
          </div>
        </div>
      )}

      {showDeepRefreshWarning && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn"
        >
          <span className="min-w-0 truncate" title={deepErrorMessage}>
            定位提案刷新失败，当前保留上次内容
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-6 shrink-0 bg-surface px-2"
            onClick={() => void selectedDetailQuery?.refetch()}
          >
            重试
          </Button>
        </div>
      )}

      {pinnedDeepProposal && (
        <div
          className={cn(
            "bg-surface-subtle/40 px-6 pt-5",
            listItems.length === 0 && "pb-5",
          )}
        >
          <div className="overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
            {renderItem(pinnedDeepProposal, true)}
          </div>
        </div>
      )}

      {queue.failure ? (
        queue.failure
      ) : permissionError || deepPermissionDenied ? (
        showDeepError ? null : (
          <PageState
            className="border-b border-border-subtle py-6"
            title="无法加载修订提案"
            retry={retryAccess}
          />
        )
      ) : !queue.data && queue.loading ? (
        <PageLoading label="正在加载修订提案" />
      ) : listItems.length > 0 ? (
        <div className="bg-surface-subtle/40 px-6 py-5">
          <div className="divide-y divide-border-subtle overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
            {listItems.map((it) => renderItem(it, false))}
          </div>
        </div>
      ) : hasTopContext ? (
        <div className="flex flex-col items-center gap-2 px-6 py-6 text-center text-[12px] text-muted-foreground">
          <span>
            {queue.query
              ? "当前搜索条件下没有其他修订提案"
              : filter === "open"
                ? "当前筛选下暂无其他待审批提案"
                : "当前状态下没有其他提案"}
          </span>
          {queue.query && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={queue.reset}
            >
              清空搜索
            </Button>
          )}
        </div>
      ) : !queue.query && queue.data?.pagination?.total === 0 ? (
        <PageState
          className="min-h-72"
          icon={<GitBranch size={20} aria-hidden />}
          title={filter === "open" ? "暂无待审批提案" : "当前状态下没有提案"}
          description={
            filter === "open"
              ? "当协作者或自动同步提交文档修订时，待审批变更将汇总于此。"
              : "当前筛选状态下暂无修订提案记录。"
          }
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
            onClick={() => setFilter(filter === "open" ? "all" : "open")}
          >
            {filter === "open" ? "查看全部历史提案" : "返回待审批"}
          </Button>
        </PageState>
      ) : (
        queue.state
      )}

      <AD.AlertDialog
        open={activeConflict !== null}
        onOpenChange={(o) => !o && !busy && setConflict(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>检测到文档版本冲突</AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            文档「{activeConflict?.path ?? ""}
            」在提案提交后已有新版本。是否强制覆盖并合入此提案？
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose disabled={busy !== null}>
              取消
            </AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`强制覆盖并合入修订提案「${activeConflict ? resolveTitle(activeConflict) : ""}」（${activeConflict?.path ?? ""}）`}
              onClick={() => {
                const t = activeConflict;
                setConflict(null);
                if (t) void approve(t, true);
              }}
            >
              强制合入
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>

      <D.Dialog
        open={activeReject !== null}
        onOpenChange={(o) => {
          if (!o && !busy) {
            setReject(null);
            setRejectNote("");
          }
        }}
      >
        <D.DialogBackdrop />
        <D.DialogContent className="max-w-md">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <D.DialogTitle>驳回修订提案</D.DialogTitle>
              {activeReject && (
                <D.DialogDescription>
                  {resolveTitle(activeReject)}
                </D.DialogDescription>
              )}
            </div>
            <D.DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭驳回提案弹窗"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </D.DialogClose>
          </div>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submitReject();
            }}
          >
            <Field name="note">
              <FieldLabel>驳回说明（可选）</FieldLabel>
              <Textarea
                rows={3}
                className="resize-none"
                autoFocus
                data-autofocus=""
                value={activeReject ? rejectNote : ""}
                disabled={busy !== null}
                onValueChange={setRejectNote}
                placeholder="填写需要补充或修正的原因..."
              />
            </Field>
            <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-4">
              <D.DialogClose
                render={
                  <Button variant="ghost" size="sm" disabled={busy !== null} />
                }
              >
                取消
              </D.DialogClose>
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                className="min-w-[88px]"
                disabled={busy !== null}
                data-agent-confirm={`确认驳回修订提案「${activeReject ? resolveTitle(activeReject) : ""}」（${activeReject?.path ?? ""}）`}
              >
                {busy?.action === "reject" && (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
                {busy?.action === "reject" ? "提交中..." : "确认驳回"}
              </Button>
            </div>
          </form>
        </D.DialogContent>
      </D.Dialog>
    </>
  );
}
