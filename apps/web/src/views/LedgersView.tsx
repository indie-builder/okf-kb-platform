import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as I from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiClientError, getApiConnectionScope } from "@/api";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
} from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import {
  isTerminalAccessError,
  kbLedgerQuery,
  kbLedgersQuery,
  purgeKbCache,
  purgeQueryData,
  purgeQueryFamily,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import { cn, middleTruncate } from "@/lib/utils";
import type {
  ApiConfig,
  ExcludedPath,
  KnowledgeBase,
  LedgerContradiction,
  LedgerContradictionStatus,
  VerificationFact,
  VerificationFactStatus,
  VerificationLedger,
  VerificationLedgerStatus,
} from "@/types";
import {
  evidenceOrigin,
  formatRelativeTime,
  formatSourceAnchor,
  isRawPath,
  normalizeWikiPath,
} from "@/utils/markdown";

export interface LedgersViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  selectedLedgerId?: string;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  initialScenarioPath?: string;
  onSyncRoute?: (
    params: { ledgerId?: string; scenarioPath?: string },
    replace?: boolean,
  ) => void;
  onOpenScenarioPage: (pagePath?: string) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  onOpenWikiPage: (pagePath: string, section?: string) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    pagePath: string,
    section?: string,
  ) => void;
  onOpenRequests: (mine?: boolean, requestId?: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type LedgerStatusFilter = "all" | VerificationLedgerStatus;
type DetailSectionTab =
  "all" | "facts" | "contradictions" | "resources" | "gaps";

interface KbPageTarget {
  kbId?: string;
  pagePath: string;
  section?: string;
}

const MAX_EVIDENCE_VISITS = 12;
const BUDGET_LIMIT_LABEL = "证据访问预算已达上限（12/12，建议停止扩展）";
const LEDGER_PAGE_SIZE = 50;
const LINE_ANCHOR_RE = /^L\d+(?:-L\d+)?$/iu;
const OKF_PAGE_URI_RE = /^okf:\/\/kbs\/([^/#]+)\/pages\/([^#]+)(?:#(.+))?$/iu;

const LEDGER_STATUS_META: Record<
  VerificationLedgerStatus,
  {
    label: string;
    variant: "accent" | "success" | "destructive" | "warning";
  }
> = {
  open: { label: "进行中", variant: "accent" },
  verified: { label: "已核验", variant: "success" },
  blocked: { label: "已阻断", variant: "destructive" },
  gap_reported: { label: "已上报缺口", variant: "warning" },
};

const STATUS_FILTER_OPTIONS: Array<{
  value: LedgerStatusFilter;
  label: string;
}> = [
  { value: "all", label: "全部状态" },
  { value: "open", label: "进行中" },
  { value: "blocked", label: "已阻断" },
  { value: "verified", label: "已核验" },
  { value: "gap_reported", label: "已上报缺口" },
];

const getLedgerStopReasonMeta = (
  ledger: VerificationLedger,
): { label: string; variant: "destructive" | "warning" } | null => {
  if (ledger.status === "blocked") {
    if (ledger.contradictions.length > 0)
      return { label: "冲突阻断", variant: "destructive" };
    if (ledger.uncoveredScope.length > 0)
      return { label: "未覆盖范围阻断", variant: "warning" };
    return { label: "已阻断", variant: "destructive" };
  }
  if (!ledger.stopRecommended) return null;
  if (new Set(ledger.visitedResources).size >= MAX_EVIDENCE_VISITS) return null;
  return { label: "建议停止扩展", variant: "warning" };
};

const FACT_STATUS_META: Record<
  VerificationFactStatus,
  { label: string; variant: "success" | "warning" | "destructive" }
> = {
  confirmed: { label: "已确认", variant: "success" },
  unconfirmed_lead: { label: "未核实线索", variant: "warning" },
  contradicted: { label: "存在冲突", variant: "destructive" },
};

const CONTRADICTION_STATUS_META: Record<
  LedgerContradictionStatus,
  { label: string; variant: "destructive" | "warning" }
> = {
  open: { label: "未解决冲突", variant: "destructive" },
  escalated: { label: "已升级处理", variant: "warning" },
};

const errMsg = (err: unknown, fallback: string) =>
  err instanceof Error && err.message.trim() ? err.message : fallback;

const isAccessDeniedError = (err: unknown) =>
  err instanceof ApiClientError && (err.status === 401 || err.status === 403);

const normalizeScenarioFilter = (raw?: string) => {
  const trimmed = raw?.trim();
  return trimmed ? normalizeWikiPath(trimmed) : undefined;
};

const formatDateTime = (iso: string) => {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? iso : new Date(ts).toLocaleString("zh-CN");
};

const extractAnchorLabel = (resource?: string) => {
  if (!resource) return undefined;
  const idx = resource.indexOf("#");
  if (idx < 0) return undefined;
  const raw = resource.slice(idx + 1).trim();
  return raw ? (formatSourceAnchor(raw) ?? raw) : undefined;
};

const parseKbPageTarget = (raw?: string): KbPageTarget | null => {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const okfMatch = OKF_PAGE_URI_RE.exec(trimmed);
  if (okfMatch) {
    const targetKbId = (okfMatch[1] ?? "").trim();
    const pagePath = normalizeWikiPath((okfMatch[2] ?? "").trim());
    const rawHash = okfMatch[3]?.trim();
    const section =
      rawHash && !LINE_ANCHOR_RE.test(rawHash) ? rawHash : undefined;
    if (targetKbId && pagePath.endsWith(".md") && !isRawPath(pagePath))
      return { kbId: targetKbId, pagePath, section };
    return null;
  }

  if (trimmed.includes("://")) return null;

  const hashIdx = trimmed.indexOf("#");
  const base = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).trim();
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : undefined;
  const section =
    rawHash && !LINE_ANCHOR_RE.test(rawHash) ? rawHash : undefined;

  const colonIdx = base.indexOf(":");
  if (colonIdx > 0) {
    const targetKbId = base.slice(0, colonIdx).trim();
    const pagePath = normalizeWikiPath(base.slice(colonIdx + 1).trim());
    if (targetKbId && pagePath.endsWith(".md") && !isRawPath(pagePath))
      return { kbId: targetKbId, pagePath, section };
    return null;
  }

  const pagePath = normalizeWikiPath(base);
  if (!pagePath.endsWith(".md") || isRawPath(pagePath)) return null;
  return { pagePath, section };
};

export function LedgersView({
  config,
  kb,
  selectedLedgerId,
  kbAccessDenied,
  onKbAccessDenied,
  onRetryKbAccess,
  initialScenarioPath,
  onSyncRoute,
  onOpenScenarioPage,
  onOpenExternalScenario,
  onOpenWikiPage,
  onOpenExternalWikiPage,
  onOpenRequests,
}: LedgersViewProps) {
  const queryClient = useQueryClient();
  const stableConfig = useMemo(
    () => ({ serverUrl: config.serverUrl, apiKey: config.apiKey }),
    [config.serverUrl, config.apiKey],
  );
  const normalizedInitialScenario =
    normalizeScenarioFilter(initialScenarioPath);

  const [statusFilter, setStatusFilter] = useState<LedgerStatusFilter>("all");
  const [scenarioFilter, setScenarioFilter] = useState<string | undefined>(
    normalizedInitialScenario,
  );
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const filterKey = `${kb.id}\0${statusFilter}\0${scenarioFilter ?? ""}\0${debouncedQuery}`;
  const [pageState, setPageState] = useState({ key: filterKey, page: 1 });
  const currentPage = pageState.key === filterKey ? pageState.page : 1;
  const setPage = useCallback(
    (next: number | ((prev: number) => number)) => {
      setPageState((prev) => {
        const base = prev.key === filterKey ? prev.page : 1;
        const resolved = typeof next === "function" ? next(base) : next;
        return { key: filterKey, page: Math.max(1, resolved) };
      });
    },
    [filterKey],
  );

  const [localSelectedId, setLocalSelectedId] = useState<string | undefined>(
    selectedLedgerId,
  );
  const [detailTab, setDetailTab] = useState<DetailSectionTab>("all");

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const prevKbIdRef = useRef(kb.id);
  const prevSelectedPropRef = useRef(selectedLedgerId);
  const prevScenarioPropRef = useRef(normalizedInitialScenario);
  const deniedScope = `${getApiConnectionScope(stableConfig)}\0${kb.id}`;
  const [localDeniedScope, setLocalDeniedScope] = useState<string | null>(null);
  const lastDeniedSigRef = useRef("");
  const shellKbDenied = Boolean(kbAccessDenied);
  const prevShellDeniedRef = useRef(shellKbDenied);
  const prevDeniedScopeRef = useRef(deniedScope);
  const accessDenied = shellKbDenied || localDeniedScope === deniedScope;
  const ledgerDetailFamilyKey = useMemo(
    () => [getApiConnectionScope(stableConfig), "kb", kb.id, "ledger"] as const,
    [stableConfig, kb.id],
  );

  useEffect(() => {
    if (prevDeniedScopeRef.current === deniedScope) return;
    prevDeniedScopeRef.current = deniedScope;
    lastDeniedSigRef.current = "";
    setLocalDeniedScope(null);
  }, [deniedScope]);

  useEffect(() => {
    const wasShellDenied = prevShellDeniedRef.current;
    prevShellDeniedRef.current = shellKbDenied;
    if (wasShellDenied && !shellKbDenied) {
      lastDeniedSigRef.current = "";
      setLocalDeniedScope(null);
      void queryClient.resetQueries({
        queryKey: qk.kbLedgers(stableConfig, kb.id),
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: ledgerDetailFamilyKey,
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
    }
  }, [shellKbDenied, queryClient, stableConfig, kb.id, ledgerDetailFamilyKey]);

  useEffect(() => {
    if (prevKbIdRef.current === kb.id) return;
    prevKbIdRef.current = kb.id;
    prevSelectedPropRef.current = selectedLedgerId;
    prevScenarioPropRef.current = normalizedInitialScenario;
    setStatusFilter("all");
    setScenarioFilter(normalizedInitialScenario);
    setSearchInput("");
    setDebouncedQuery("");
    setPageState({
      key: `${kb.id}\0all\0${normalizedInitialScenario ?? ""}\0`,
      page: 1,
    });
    setLocalSelectedId(selectedLedgerId);
    setDetailTab("all");
  }, [kb.id, normalizedInitialScenario, selectedLedgerId]);

  useEffect(() => {
    if (prevSelectedPropRef.current === selectedLedgerId) return;
    prevSelectedPropRef.current = selectedLedgerId;
    setLocalSelectedId(selectedLedgerId);
    setDetailTab("all");
  }, [selectedLedgerId]);

  useEffect(() => {
    if (prevScenarioPropRef.current === normalizedInitialScenario) return;
    prevScenarioPropRef.current = normalizedInitialScenario;
    setScenarioFilter(normalizedInitialScenario);
  }, [normalizedInitialScenario]);

  useEffect(() => {
    const trimmed = searchInput.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const listParams = useMemo(
    () => ({
      page: currentPage,
      pageSize: LEDGER_PAGE_SIZE,
      ...(statusFilter !== "all" ? { status: statusFilter } : {}),
      ...(scenarioFilter ? { scenarioPath: scenarioFilter } : {}),
      ...(debouncedQuery ? { q: debouncedQuery } : {}),
    }),
    [currentPage, statusFilter, scenarioFilter, debouncedQuery],
  );
  const listQuery = useQuery({
    ...kbLedgersQuery(stableConfig, kb.id, listParams),
    enabled: !accessDenied,
  });
  const { refetch: refetchList } = listQuery;
  const listTerminal =
    listQuery.isError && isTerminalAccessError(listQuery.error);
  const listDeniedNow =
    !accessDenied &&
    !listQuery.isFetching &&
    listQuery.isError &&
    isAccessDeniedError(listQuery.error);
  const listRaw = listTerminal ? undefined : listQuery.data;
  const listRawItems = listRaw?.items ?? [];

  const activeLedgerIdFallback =
    selectedLedgerId !== undefined
      ? selectedLedgerId
      : localSelectedId &&
          listRawItems.some((item) => item.id === localSelectedId)
        ? localSelectedId
        : listRawItems[0]?.id;

  const detailQuery = useQuery({
    ...kbLedgerQuery(stableConfig, kb.id, activeLedgerIdFallback ?? ""),
    enabled: !accessDenied && Boolean(activeLedgerIdFallback),
  });
  const { refetch: refetchDetail } = detailQuery;
  const detailTerminal =
    Boolean(activeLedgerIdFallback) &&
    detailQuery.isError &&
    isTerminalAccessError(detailQuery.error);
  const detailDeniedNow =
    !accessDenied &&
    Boolean(activeLedgerIdFallback) &&
    !detailQuery.isFetching &&
    detailQuery.isError &&
    isAccessDeniedError(detailQuery.error);
  const kbDenied = accessDenied || listDeniedNow || detailDeniedNow;

  const listData = kbDenied ? undefined : listRaw;
  const ledgers = useMemo(() => listData?.items ?? [], [listData]);
  const listPagination = listData?.pagination ?? null;
  const listLoaded = listData !== undefined;
  const listLoading =
    !kbDenied && (listQuery.isPending || listQuery.isFetching) && !listLoaded;
  const listRefreshing = !kbDenied && listQuery.isFetching && listLoaded;
  const listError =
    !kbDenied &&
    !listQuery.isFetching &&
    listQuery.isError &&
    (!listLoaded || listTerminal)
      ? errMsg(listQuery.error, "无法加载核验台账列表")
      : "";
  const listRefreshWarning =
    !kbDenied &&
    !listQuery.isFetching &&
    listQuery.isError &&
    !listTerminal &&
    listLoaded
      ? errMsg(
          listQuery.error,
          "核验台账列表刷新失败，当前显示上次加载的数据。",
        )
      : "";

  const deniedParts: string[] = [];
  if (listDeniedNow) {
    deniedParts.push(
      `ledgers:${listQuery.errorUpdatedAt}:${listQuery.errorUpdateCount}`,
    );
  }
  if (detailDeniedNow) {
    deniedParts.push(
      `ledger:${activeLedgerIdFallback ?? ""}:${detailQuery.errorUpdatedAt}:${detailQuery.errorUpdateCount}`,
    );
  }
  const deniedSig = deniedParts.join("|");

  useEffect(() => {
    if (!deniedSig || deniedSig === lastDeniedSigRef.current) return;
    lastDeniedSigRef.current = deniedSig;
    purgeQueryFamily(queryClient, qk.kbLedgers(stableConfig, kb.id));
    purgeQueryFamily(queryClient, ledgerDetailFamilyKey);
    purgeKbCache(queryClient, stableConfig, kb.id);
    setLocalDeniedScope(deniedScope);
    onKbAccessDenied?.();
  }, [
    deniedSig,
    queryClient,
    stableConfig,
    kb.id,
    ledgerDetailFamilyKey,
    deniedScope,
    onKbAccessDenied,
  ]);

  useEffect(() => {
    if (!listTerminal || listDeniedNow) return;
    purgeQueryData(queryClient, qk.kbLedgers(stableConfig, kb.id, listParams));
  }, [
    listTerminal,
    listDeniedNow,
    listQuery.errorUpdatedAt,
    queryClient,
    stableConfig,
    kb.id,
    listParams,
  ]);

  useEffect(() => {
    if (
      listData &&
      currentPage > 1 &&
      listData.pagination.totalPages < currentPage
    )
      setPage(Math.max(1, listData.pagination.totalPages));
  }, [listData, currentPage, setPage]);

  const hasActiveServerFilters =
    statusFilter !== "all" ||
    Boolean(scenarioFilter) ||
    Boolean(debouncedQuery);
  const hasActiveFilters =
    hasActiveServerFilters || Boolean(searchInput.trim());

  const detailLedger =
    kbDenied || detailTerminal ? null : (detailQuery.data ?? null);
  const detailLoading =
    !kbDenied &&
    Boolean(activeLedgerIdFallback) &&
    detailQuery.isFetching &&
    !detailLedger;
  const detailRefreshing =
    !kbDenied &&
    Boolean(activeLedgerIdFallback) &&
    detailQuery.isFetching &&
    Boolean(detailLedger);
  const detailError =
    !kbDenied &&
    Boolean(activeLedgerIdFallback) &&
    !detailQuery.isFetching &&
    detailQuery.isError &&
    (!detailLedger || detailTerminal)
      ? detailQuery.error instanceof ApiClientError &&
        (detailQuery.error.status === 404 || detailQuery.error.status === 403)
        ? "未找到该核验台账或无权访问"
        : errMsg(detailQuery.error, "未找到该核验台账或无权访问")
      : "";
  const detailRefreshWarning =
    !kbDenied &&
    Boolean(activeLedgerIdFallback) &&
    !detailQuery.isFetching &&
    detailQuery.isError &&
    !detailTerminal &&
    Boolean(detailLedger)
      ? errMsg(
          detailQuery.error,
          "核验台账详情刷新失败，当前显示上次加载的数据。",
        )
      : "";

  useEffect(() => {
    if (!detailTerminal || detailDeniedNow || !activeLedgerIdFallback) return;
    purgeQueryData(
      queryClient,
      qk.kbLedger(stableConfig, kb.id, activeLedgerIdFallback),
    );
  }, [
    detailTerminal,
    detailDeniedNow,
    detailQuery.errorUpdatedAt,
    queryClient,
    stableConfig,
    kb.id,
    activeLedgerIdFallback,
  ]);

  useEffect(() => {
    setDetailTab("all");
  }, [activeLedgerIdFallback]);

  const visibleLedgers = useMemo(() => {
    const synced =
      detailLedger && detailLedger.kbId === kb.id
        ? ledgers.map((item) =>
            item.id === detailLedger.id ? detailLedger : item,
          )
        : ledgers;
    if (
      currentPage === 1 &&
      !hasActiveServerFilters &&
      detailLedger &&
      detailLedger.kbId === kb.id &&
      !synced.some((item) => item.id === detailLedger.id)
    )
      return [detailLedger, ...synced];
    return synced;
  }, [currentPage, hasActiveServerFilters, detailLedger, kb.id, ledgers]);

  const activeLedgerId =
    selectedLedgerId !== undefined
      ? selectedLedgerId
      : localSelectedId &&
          visibleLedgers.some((item) => item.id === localSelectedId)
        ? localSelectedId
        : visibleLedgers[0]?.id;

  const activeDetail =
    activeLedgerId &&
    detailLedger &&
    detailLedger.id === activeLedgerId &&
    detailLedger.kbId === kb.id
      ? detailLedger
      : null;

  const openScenarioTarget = useCallback(
    (rawPath: string) => {
      const target = parseKbPageTarget(rawPath);
      if (target?.kbId && target.kbId !== kb.id && onOpenExternalScenario) {
        onOpenExternalScenario(target.kbId, target.pagePath);
        return;
      }
      onOpenScenarioPage(target ? target.pagePath : normalizeWikiPath(rawPath));
    },
    [kb.id, onOpenExternalScenario, onOpenScenarioPage],
  );

  const openWikiTarget = useCallback(
    (target: KbPageTarget) => {
      if (target.kbId && target.kbId !== kb.id) {
        onOpenExternalWikiPage?.(target.kbId, target.pagePath, target.section);
        return;
      }
      onOpenWikiPage(target.pagePath, target.section);
    },
    [kb.id, onOpenExternalWikiPage, onOpenWikiPage],
  );

  const canOpenTarget = useCallback(
    (target: KbPageTarget | null): target is KbPageTarget =>
      Boolean(
        target &&
        (!target.kbId || target.kbId === kb.id || onOpenExternalWikiPage),
      ),
    [kb.id, onOpenExternalWikiPage],
  );

  const selectLedger = (ledgerId?: string, replace?: boolean) => {
    setLocalSelectedId(ledgerId);
    setDetailTab("all");
    onSyncRoute?.({ ledgerId, scenarioPath: scenarioFilter }, replace);
  };

  const handleClearScenarioFilter = () => {
    setScenarioFilter(undefined);
    setLocalSelectedId(undefined);
    onSyncRoute?.({ ledgerId: undefined, scenarioPath: undefined });
  };

  const handleResetFilters = () => {
    setStatusFilter("all");
    setScenarioFilter(undefined);
    setSearchInput("");
    setDebouncedQuery("");
    setLocalSelectedId(undefined);
    onSyncRoute?.({ ledgerId: undefined, scenarioPath: undefined });
  };

  const handleReturnToList = () => {
    setLocalSelectedId(undefined);
    onSyncRoute?.({ ledgerId: undefined, scenarioPath: scenarioFilter }, true);
  };

  const handleRefresh = () => {
    void refetchList();
    if (activeLedgerIdFallback) void refetchDetail();
  };

  const listTotal = listPagination?.total ?? 0;
  const totalPages = Math.max(
    1,
    listPagination?.totalPages ?? Math.ceil(listTotal / LEDGER_PAGE_SIZE),
  );
  const showPagination =
    listLoaded && (listTotal > LEDGER_PAGE_SIZE || totalPages > 1);
  const hasPrevPage = listPagination ? listPagination.hasPrev : currentPage > 1;
  const hasNextPage = listPagination
    ? listPagination.hasNext
    : currentPage < totalPages;

  const rawHeaderCount = listLoaded
    ? hasActiveServerFilters
      ? listTotal
      : Math.max(listTotal, visibleLedgers.length)
    : undefined;
  const headerCount = rawHeaderCount || undefined;

  const initialSplitLoading =
    listLoading && !listLoaded && !activeDetail && !detailError;
  const isTrulyEmpty =
    !initialSplitLoading &&
    !(
      listError &&
      !visibleLedgers.length &&
      !activeDetail &&
      !selectedLedgerId
    ) &&
    !visibleLedgers.length &&
    !selectedLedgerId &&
    !hasActiveFilters;

  const visitedResources = useMemo(
    () => (activeDetail ? [...new Set(activeDetail.visitedResources)] : []),
    [activeDetail],
  );
  const visitedScenarios = useMemo(
    () => (activeDetail ? [...new Set(activeDetail.visitedScenarios)] : []),
    [activeDetail],
  );
  const uncoveredScope = useMemo(
    () => (activeDetail ? [...new Set(activeDetail.uncoveredScope)] : []),
    [activeDetail],
  );
  const gapRequestIds = useMemo(
    () => (activeDetail ? [...new Set(activeDetail.gapRequestIds)] : []),
    [activeDetail],
  );

  const renderResourceLink = (resource?: string, maxLen = 54) => {
    if (!resource) return null;
    const wikiTarget = parseKbPageTarget(resource);
    const openable = canOpenTarget(wikiTarget);
    const isExternal = Boolean(wikiTarget?.kbId && wikiTarget.kbId !== kb.id);
    const anchorLabel = extractAnchorLabel(resource);

    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span
          title={resource}
          className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono text-[12px] text-muted-foreground"
        >
          <I.FileCode2
            size={12}
            className="shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="truncate">{middleTruncate(resource, maxLen)}</span>
        </span>
        {anchorLabel && (
          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
            {anchorLabel}
          </span>
        )}
        {openable && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent"
            onClick={() => openWikiTarget(wikiTarget)}
          >
            {isExternal ? (
              <I.ExternalLink size={12} aria-hidden />
            ) : (
              <I.FileText size={12} aria-hidden />
            )}
            <span>{isExternal ? "打开跨库文档" : "打开文档"}</span>
          </Button>
        )}
      </div>
    );
  };

  const renderFactCard = (fact: VerificationFact) => {
    const statusMeta = FACT_STATUS_META[fact.status];
    const lineLabel = fact.lineRange
      ? (formatSourceAnchor(fact.lineRange) ?? fact.lineRange)
      : undefined;
    return (
      <article
        key={fact.id}
        className={cn(
          "flex min-w-0 flex-col gap-2 px-4 py-3.5 transition-[background-color,box-shadow] duration-[160ms] ease-[var(--ease-out)]",
          fact.status === "contradicted"
            ? "bg-err-bg/45 shadow-[inset_2px_0_0_var(--err-dot)]"
            : fact.status === "unconfirmed_lead"
              ? "shadow-[inset_2px_0_0_var(--warn-dot)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/70"
              : "shadow-[inset_2px_0_0_var(--ok-dot)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/70",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
            {fact.chainId && (
              <span className="font-mono text-[12px] text-muted-foreground">
                链路 {middleTruncate(fact.chainId, 24)}
              </span>
            )}
            {fact.environment && (
              <span className="font-mono text-[12px] text-muted-foreground">
                {fact.environment}
              </span>
            )}
            {fact.revision && (
              <span
                title={fact.revision}
                className="font-mono text-[12px] tabular-nums text-muted-foreground"
              >
                @{middleTruncate(fact.revision, 14)}
              </span>
            )}
            {lineLabel && (
              <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                {lineLabel}
              </span>
            )}
          </div>
          <time
            dateTime={fact.verifiedAt}
            title={formatDateTime(fact.verifiedAt)}
            className="shrink-0 text-[12px] tabular-nums text-muted-foreground"
          >
            {formatRelativeTime(fact.verifiedAt)}
          </time>
        </div>
        <p className="m-0 break-words text-[13px] leading-relaxed text-foreground">
          {fact.statement}
        </p>
        {fact.resource && renderResourceLink(fact.resource)}
      </article>
    );
  };

  const renderContradictionCard = (item: LedgerContradiction) => {
    const statusMeta = CONTRADICTION_STATUS_META[item.resolutionStatus];
    return (
      <article
        key={item.id}
        className="flex min-w-0 flex-col gap-3 rounded-[10px] border border-err-border/75 bg-err-bg/45 p-4 shadow-[inset_2px_0_0_var(--err-dot)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <I.AlertOctagon
              size={15}
              className="shrink-0 text-err"
              aria-hidden
            />
            <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
          </div>
          <span
            title={item.id}
            className="font-mono text-[12px] tabular-nums text-err"
          >
            #{middleTruncate(item.id, 22)}
          </span>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-2.5">
          <div className="flex min-w-0 flex-col gap-2 rounded-[8px] border border-err-border/60 bg-surface p-3.5">
            <span className="inline-flex w-fit items-center gap-1 rounded-[5px] bg-err-bg px-1.5 py-0.5 text-[12px] font-semibold tracking-normal text-err">
              冲突主张 A
            </span>
            <p className="m-0 break-words text-[13px] leading-relaxed text-foreground">
              {item.claimA}
            </p>
            {item.resourceA && renderResourceLink(item.resourceA, 42)}
          </div>
          <div className="flex items-center justify-center px-0.5">
            <span className="rounded-full bg-surface px-2 py-0.5 font-mono text-[12px] font-semibold uppercase text-err shadow-[inset_0_0_0_1px_var(--err-border)]">
              vs
            </span>
          </div>
          <div className="flex min-w-0 flex-col gap-2 rounded-[8px] border border-err-border/60 bg-surface p-3.5">
            <span className="inline-flex w-fit items-center gap-1 rounded-[5px] bg-err-bg px-1.5 py-0.5 text-[12px] font-semibold tracking-normal text-err">
              冲突主张 B
            </span>
            <p className="m-0 break-words text-[13px] leading-relaxed text-foreground">
              {item.claimB}
            </p>
            {item.resourceB && renderResourceLink(item.resourceB, 42)}
          </div>
        </div>
      </article>
    );
  };

  const renderExcludedPathCard = (item: ExcludedPath) => {
    const key = `${item.chainId ?? ""}\0${item.path ?? ""}\0${item.reason}\0${item.evidenceRef ?? ""}`;
    const pathTarget = parseKbPageTarget(item.path);
    const canOpenPath = canOpenTarget(pathTarget);
    const isExternalPath = Boolean(
      pathTarget?.kbId && pathTarget.kbId !== kb.id,
    );
    return (
      <article key={key} className="flex min-w-0 flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant="secondary">已排除</Badge>
            {item.chainId && (
              <span className="font-mono text-[12px] text-muted-foreground">
                链路 {middleTruncate(item.chainId, 24)}
              </span>
            )}
            {item.path && (
              <span
                title={item.path}
                className="min-w-0 truncate font-mono text-[12px] font-medium text-foreground"
              >
                {middleTruncate(item.path, 52)}
              </span>
            )}
          </div>
          {canOpenPath && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent"
              onClick={() => openWikiTarget(pathTarget)}
            >
              {isExternalPath ? (
                <I.ExternalLink size={12} aria-hidden />
              ) : (
                <I.FileText size={12} aria-hidden />
              )}
              <span>{isExternalPath ? "打开跨库文档" : "打开文档"}</span>
            </Button>
          )}
        </div>
        <p className="m-0 break-words text-[13px] leading-relaxed text-text-secondary">
          {item.reason}
        </p>
        {item.evidenceRef && (
          <div className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-muted-foreground">
              排除依据
            </span>
            {renderResourceLink(item.evidenceRef)}
          </div>
        )}
      </article>
    );
  };

  const renderContradictionsSection = (ledger: VerificationLedger) => (
    <section
      aria-label="冲突与矛盾记录"
      className="flex flex-col gap-3 border-t border-border-subtle pt-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <I.Scale
            size={15}
            className={
              ledger.contradictions.length > 0
                ? "text-err"
                : "text-muted-foreground"
            }
            aria-hidden
          />
          <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
            冲突与矛盾记录
          </h3>
          <span
            className={cn(
              "rounded-[5px] px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums",
              ledger.contradictions.length > 0
                ? "bg-err-bg text-err"
                : "bg-surface-muted text-muted-foreground",
            )}
          >
            {ledger.contradictions.length}
          </span>
        </div>
      </div>
      {ledger.contradictions.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          {ledger.contradictions.map(renderContradictionCard)}
        </div>
      ) : (
        <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
          当前未记录事实冲突或证据矛盾。
        </p>
      )}
    </section>
  );

  const renderFactsSection = (
    ledger: VerificationLedger,
    omitEmpty = false,
  ) => (
    <div className="flex flex-col gap-6">
      {(!omitEmpty || ledger.confirmedFacts.length > 0) && (
        <section
          aria-label="已确认事实"
          className="flex flex-col gap-2.5 border-t border-border-subtle pt-4"
        >
          <div className="flex items-center gap-2">
            <I.CheckCircle2 size={15} className="text-ok" aria-hidden />
            <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
              已确认事实
            </h3>
            <span className="rounded-[5px] bg-ok-bg px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-ok">
              {ledger.confirmedFacts.length}
            </span>
          </div>
          {ledger.confirmedFacts.length > 0 ? (
            <div className="divide-y divide-border-subtle overflow-hidden rounded-[10px] bg-surface-subtle/35">
              {ledger.confirmedFacts.map(renderFactCard)}
            </div>
          ) : (
            <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
              暂无已确认事实记录。
            </p>
          )}
        </section>
      )}

      {(!omitEmpty || ledger.unconfirmedLeads.length > 0) && (
        <section
          aria-label="未核实线索"
          className="flex flex-col gap-2.5 border-t border-border-subtle pt-4"
        >
          <div className="flex items-center gap-2">
            <I.HelpCircle size={15} className="text-warn" aria-hidden />
            <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
              未核实线索
            </h3>
            <span className="rounded-[5px] bg-warn-bg px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-warn">
              {ledger.unconfirmedLeads.length}
            </span>
          </div>
          {ledger.unconfirmedLeads.length > 0 ? (
            <div className="divide-y divide-border-subtle overflow-hidden rounded-[10px] bg-surface-subtle/35">
              {ledger.unconfirmedLeads.map(renderFactCard)}
            </div>
          ) : (
            <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
              暂无待进一步核实的线索。
            </p>
          )}
        </section>
      )}

      {(!omitEmpty || ledger.excludedPaths.length > 0) && (
        <section
          aria-label="已排除路径"
          className="flex flex-col gap-2.5 border-t border-border-subtle pt-4"
        >
          <div className="flex items-center gap-2">
            <I.Ban size={15} className="text-muted-foreground" aria-hidden />
            <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
              已排除路径
            </h3>
            <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-muted-foreground">
              {ledger.excludedPaths.length}
            </span>
          </div>
          {ledger.excludedPaths.length > 0 ? (
            <div className="divide-y divide-border-subtle overflow-hidden rounded-[10px] bg-surface-subtle/55">
              {ledger.excludedPaths.map(renderExcludedPathCard)}
            </div>
          ) : (
            <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
              暂无已排除的调用链路或分支路径。
            </p>
          )}
        </section>
      )}
    </div>
  );

  const renderVisitedResourcesSection = () => (
    <section
      aria-label="已访问证据资源"
      className="flex flex-col gap-3 border-t border-border-subtle pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <I.FolderSearch
            size={15}
            className="text-accent-foreground"
            aria-hidden
          />
          <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
            已访问证据资源
          </h3>
          <span className="rounded-[5px] bg-accent px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-accent-foreground">
            {visitedResources.length} / {MAX_EVIDENCE_VISITS}
          </span>
        </div>
        {visitedResources.length >= MAX_EVIDENCE_VISITS && (
          <Badge variant="warning">{BUDGET_LIMIT_LABEL}</Badge>
        )}
      </div>

      {visitedResources.length > 0 ? (
        <div className="divide-y divide-border-subtle overflow-hidden rounded-[10px] bg-surface-subtle/35">
          {visitedResources.map((resource, idx) => {
            const wikiTarget = parseKbPageTarget(resource);
            const openable = canOpenTarget(wikiTarget);
            const isExternal = Boolean(
              wikiTarget?.kbId && wikiTarget.kbId !== kb.id,
            );
            const anchorLabel = extractAnchorLabel(resource);
            return (
              <div
                key={resource}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 shadow-[inset_2px_0_0_var(--brand-blue)] transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/35"
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <span className="w-6 shrink-0 font-mono text-[12px] font-medium tabular-nums text-accent-foreground">
                    {String(idx + 1).padStart(2, "0")}
                  </span>
                  <Badge variant="accent" className="shrink-0 text-[12px]">
                    {wikiTarget ? "OKF 文档" : evidenceOrigin(resource)}
                  </Badge>
                  <span
                    title={resource}
                    className="min-w-0 truncate font-mono text-[12px] text-foreground"
                  >
                    {middleTruncate(resource, 60)}
                  </span>
                  {anchorLabel && (
                    <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                      {anchorLabel}
                    </span>
                  )}
                </div>
                {openable && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent"
                    onClick={() => openWikiTarget(wikiTarget)}
                  >
                    {isExternal ? (
                      <I.ExternalLink size={12} aria-hidden />
                    ) : (
                      <I.FileText size={12} aria-hidden />
                    )}
                    <span>{isExternal ? "打开跨库文档" : "打开文档"}</span>
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
          尚未记录已访问的证据资源。
        </p>
      )}

      {visitedScenarios.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
            <I.Route size={13} aria-hidden />
            <span>已访问业务场景</span>
            <span className="font-mono tabular-nums">
              {visitedScenarios.length}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {visitedScenarios.map((scenario) => (
              <Button
                key={scenario}
                type="button"
                size="xs"
                variant="outline"
                title={scenario}
                onClick={() => openScenarioTarget(scenario)}
              >
                <I.Route size={12} aria-hidden />
                <span className="font-mono">
                  {middleTruncate(scenario, 40)}
                </span>
              </Button>
            ))}
          </div>
        </div>
      )}
    </section>
  );

  const renderGapsSection = () => (
    <section
      aria-label="未覆盖与已上报缺口"
      className="flex flex-col gap-3 border-t border-border-subtle pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <I.MessageCircleQuestion
            size={15}
            className="text-warn"
            aria-hidden
          />
          <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
            未覆盖与已上报缺口
          </h3>
          <span className="rounded-[5px] bg-warn-bg px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-warn">
            {uncoveredScope.length + gapRequestIds.length}
          </span>
        </div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => onOpenRequests()}
        >
          <I.MessageCircleQuestion size={12} aria-hidden />
          <span>查看知识工单</span>
        </Button>
      </div>

      {uncoveredScope.length === 0 && gapRequestIds.length === 0 ? (
        <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
          暂无未覆盖范围或已上报的知识缺口工单。
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {uncoveredScope.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-[10px] bg-warn-bg/60 p-4 shadow-[inset_2px_0_0_var(--warn-dot)]">
              <div className="text-[12px] font-semibold text-warn">
                未覆盖范围（{uncoveredScope.length}）
              </div>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[13px] leading-relaxed text-foreground">
                {uncoveredScope.map((scope) => (
                  <li key={scope} className="break-words">
                    {scope}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {gapRequestIds.length > 0 && (
            <div className="flex flex-col gap-2.5 rounded-[10px] bg-surface-subtle/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-foreground">
                  已创建知识需求工单（{gapRequestIds.length}）
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  onClick={() => onOpenRequests()}
                >
                  <span>前往知识需求处理</span>
                  <I.ArrowRight size={12} aria-hidden />
                </Button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {gapRequestIds.map((reqId) => (
                  <Button
                    key={reqId}
                    type="button"
                    size="xs"
                    variant="outline"
                    title={reqId}
                    className="[@media(hover:hover)_and_(pointer:fine)]:hover:border-accent-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground"
                    onClick={() => onOpenRequests(false, reqId)}
                  >
                    <I.Ticket size={12} aria-hidden />
                    <span className="font-mono tabular-nums">
                      {middleTruncate(reqId, 28)}
                    </span>
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );

  const handleRetryKbAccess = () => {
    lastDeniedSigRef.current = "";
    setLocalDeniedScope(null);
    void queryClient.resetQueries({
      queryKey: qk.kbLedgers(stableConfig, kb.id),
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: ledgerDetailFamilyKey,
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    onRetryKbAccess?.();
    void recoverKbCache(queryClient, stableConfig, kb.id);
  };

  if (kbDenied) {
    return (
      <PageShell>
        <PageHeader
          icon={<I.ClipboardCheck size={17} />}
          title="核验台账"
          meta={
            <span className="truncate text-[12px] text-muted-foreground">
              {kb.name}
            </span>
          }
        />
        <PageState
          title="没有访问权限"
          description="当前账号没有查看此知识库核验台账的权限，请联系工作区管理员或重试。"
          retry={handleRetryKbAccess}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        icon={<I.ClipboardCheck size={17} />}
        title="核验台账"
        count={headerCount}
        meta={
          <span className="truncate text-[12px] text-muted-foreground">
            {kb.name}
          </span>
        }
        actions={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="刷新核验台账"
            title="刷新"
            disabled={listLoading || listRefreshing}
            onClick={handleRefresh}
          >
            <I.RefreshCw
              size={14}
              className={cn((listLoading || listRefreshing) && "animate-spin")}
              aria-hidden
            />
          </Button>
        }
      />

      {listLoaded && !isTrulyEmpty && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-border-subtle bg-surface px-6 py-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <Select<LedgerStatusFilter>
              items={STATUS_FILTER_OPTIONS}
              value={statusFilter}
              onValueChange={(val) => {
                if (val === null) return;
                setStatusFilter(val);
                setLocalSelectedId(undefined);
                onSyncRoute?.(
                  { ledgerId: undefined, scenarioPath: scenarioFilter },
                  true,
                );
              }}
            >
              <SelectTrigger
                aria-label="按状态筛选核验台账"
                className="h-8 w-[132px] bg-surface text-[12px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTER_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <InputGroup className="h-8 w-[240px] bg-surface">
              <I.Search
                size={13}
                className="shrink-0 text-muted-foreground"
                aria-hidden
              />
              <Input
                aria-label="搜索核验台账"
                className="h-8 text-[13px]"
                placeholder="搜索任务标识、场景路径或执行者…"
                value={searchInput}
                onValueChange={(next, details) => {
                  setSearchInput(next);
                  if (details.reason === "clear-press" || !next.trim())
                    setDebouncedQuery("");
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter")
                    setDebouncedQuery(searchInput.trim());
                  if (event.key === "Escape" && searchInput) {
                    setSearchInput("");
                    setDebouncedQuery("");
                  }
                }}
              />
              <InputClear
                aria-label="清空搜索关键词"
                onClick={() => {
                  setSearchInput("");
                  setDebouncedQuery("");
                }}
              >
                <I.X size={12} aria-hidden />
              </InputClear>
            </InputGroup>

            {scenarioFilter && (
              <div className="inline-flex max-w-full items-center gap-1.5 rounded-[7px] border border-accent-border bg-accent py-0.5 pl-2.5 pr-1 text-[12px] text-accent-foreground">
                <I.Route size={12} className="shrink-0" aria-hidden />
                <span className="shrink-0 font-medium">场景</span>
                <span
                  title={scenarioFilter}
                  className="min-w-0 truncate font-mono text-[12px]"
                >
                  {middleTruncate(scenarioFilter, 36)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 rounded-[5px] px-1.5 text-[12px] text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground"
                  onClick={handleClearScenarioFilter}
                >
                  <I.X size={12} aria-hidden />
                  <span>清除场景筛选</span>
                </Button>
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {hasActiveFilters && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={handleResetFilters}
              >
                <I.RotateCcw size={12} aria-hidden />
                <span>重置筛选</span>
              </Button>
            )}
            <span className="inline-flex items-center gap-1 text-[12px] tabular-nums text-muted-foreground">
              <I.Lock size={12} aria-hidden />
              <span>只读核验 · 预算上限 {MAX_EVIDENCE_VISITS}</span>
            </span>
          </div>
        </div>
      )}

      {initialSplitLoading ? (
        <PageLoading variant="split" label="正在加载核验台账" />
      ) : listError &&
        !visibleLedgers.length &&
        !activeDetail &&
        !selectedLedgerId ? (
        <PageState
          title="未能加载核验台账"
          description={listError}
          retry={() => void refetchList()}
        >
          {currentPage > 1 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              <I.ChevronLeft
                size={14}
                className="motion-reduce:transition-none"
                aria-hidden
              />
              <span>上一页</span>
            </Button>
          )}
        </PageState>
      ) : !visibleLedgers.length && !selectedLedgerId && !hasActiveFilters ? (
        <PageState
          icon={<I.ClipboardCheck size={20} />}
          title="暂无核验台账"
          description={
            <>
              智能体或研发成员通过 CLI（
              <code className="whitespace-nowrap rounded-[4px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-foreground">
                okfkb scenario ledger open
              </code>
              ）或 MCP（
              <code className="whitespace-nowrap rounded-[4px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-foreground">
                kb_ledger_open
              </code>
              ）开启任务核验后，已确认事实、未核实线索、阻断原因、证据访问预算与缺口工单会自动汇总在此。
            </>
          }
        >
          <Button
            type="button"
            size="sm"
            variant="default"
            onClick={() => onOpenScenarioPage()}
          >
            <I.Route size={14} aria-hidden />
            <span>前往业务场景</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenRequests()}
          >
            <I.MessageCircleQuestion size={14} aria-hidden />
            <span>查看知识工单</span>
          </Button>
        </PageState>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            aria-label="核验台账列表"
            className="flex min-h-0 w-[328px] shrink-0 flex-col border-r border-border-subtle bg-surface-subtle/40"
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle px-4">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-semibold text-text-secondary">
                  台账记录
                </span>
                <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] font-medium tabular-nums text-muted-foreground">
                  {headerCount ?? visibleLedgers.length}
                </span>
              </div>
              {listRefreshing && (
                <I.Loader2
                  size={12}
                  className="animate-spin text-muted-foreground"
                  aria-label="正在刷新列表"
                />
              )}
            </div>

            {listRefreshWarning && (
              <div
                role="alert"
                className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
              >
                <span className="min-w-0 truncate" title={listRefreshWarning}>
                  列表刷新失败，当前保留上次内容
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 shrink-0 bg-surface px-2"
                  onClick={() => void refetchList()}
                >
                  重试
                </Button>
              </div>
            )}

            <div
              ref={listScrollRef}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
            >
              {listError && !ledgers.length ? (
                <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                  <p className="m-0 text-[13px] font-medium text-foreground">
                    未能加载核验台账列表
                  </p>
                  <p className="m-0 text-[12px] leading-5 text-muted-foreground">
                    {listError}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => void refetchList()}
                    >
                      重试
                    </Button>
                    {currentPage > 1 && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setPage((p) => Math.max(1, p - 1));
                          listScrollRef.current?.scrollTo({ top: 0 });
                        }}
                      >
                        <I.ChevronLeft
                          size={12}
                          className="motion-reduce:transition-none"
                          aria-hidden
                        />
                        <span>上一页</span>
                      </Button>
                    )}
                  </div>
                </div>
              ) : !visibleLedgers.length ? (
                <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                  <div className="flex size-10 items-center justify-center rounded-[10px] bg-surface-muted text-muted-foreground">
                    <I.ClipboardCheck size={18} aria-hidden />
                  </div>
                  <p className="m-0 text-[13px] font-medium text-foreground">
                    {hasActiveFilters ? "未找到匹配的核验台账" : "暂无核验台账"}
                  </p>
                  <p className="m-0 text-[12px] leading-5 text-muted-foreground">
                    {hasActiveFilters
                      ? "请调整状态、场景路径或关键词筛选条件。"
                      : "使用 okfkb scenario ledger open 或 kb_ledger_open 创建核验台账。"}
                  </p>
                  {hasActiveFilters ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="mt-1"
                      onClick={handleResetFilters}
                    >
                      重置筛选
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="mt-1"
                      onClick={() => onOpenScenarioPage()}
                    >
                      前往业务场景
                    </Button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-border-subtle">
                  {visibleLedgers.map((item) => {
                    const statusMeta = LEDGER_STATUS_META[item.status];
                    const stopReasonMeta = getLedgerStopReasonMeta(item);
                    const isSelected = activeLedgerId === item.id;
                    const visitedCount = new Set(item.visitedResources).size;
                    const budgetExhausted = visitedCount >= MAX_EVIDENCE_VISITS;

                    return (
                      <Button
                        key={item.id}
                        type="button"
                        variant="ghost"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => selectLedger(item.id)}
                        className={cn(
                          "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-none border-0 px-4 py-3 text-left font-normal transition-[background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-100 motion-reduce:transition-none",
                          isSelected
                            ? "bg-accent/65 text-foreground shadow-[inset_2px_0_0_var(--primary)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/80"
                            : "bg-transparent text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover",
                        )}
                      >
                        <div className="flex w-full items-start justify-between gap-2">
                          <span
                            title={item.taskKey}
                            className="line-clamp-2 min-w-0 flex-1 text-[13px] font-semibold leading-snug text-foreground"
                          >
                            {item.taskKey}
                          </span>
                          <Badge
                            variant={statusMeta.variant}
                            className="shrink-0"
                          >
                            {statusMeta.label}
                          </Badge>
                        </div>

                        {((stopReasonMeta &&
                          stopReasonMeta.label !== statusMeta.label) ||
                          budgetExhausted ||
                          item.environment) && (
                          <div className="flex w-full flex-wrap items-center gap-1.5">
                            {stopReasonMeta &&
                              stopReasonMeta.label !== statusMeta.label && (
                                <Badge
                                  variant={stopReasonMeta.variant}
                                  title={item.stopReason}
                                  className="px-1.5 py-0 text-[12px]"
                                >
                                  <I.OctagonAlert size={11} aria-hidden />
                                  <span>{stopReasonMeta.label}</span>
                                </Badge>
                              )}
                            {budgetExhausted && (
                              <Badge
                                variant="warning"
                                className="px-1.5 py-0 text-[12px]"
                              >
                                <I.Gauge size={11} aria-hidden />
                                <span>{BUDGET_LIMIT_LABEL}</span>
                              </Badge>
                            )}
                            {item.environment && (
                              <Badge
                                variant="outline"
                                className="px-1.5 py-0 text-[12px]"
                              >
                                {item.environment}
                              </Badge>
                            )}
                          </div>
                        )}

                        {(stopReasonMeta || budgetExhausted) &&
                          item.stopReason?.trim() && (
                            <span
                              title={item.stopReason}
                              className="line-clamp-1 w-full text-[12px] leading-4 text-err"
                            >
                              {item.stopReason.trim()}
                            </span>
                          )}

                        <div className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] tabular-nums text-text-secondary">
                          <span
                            className={cn(
                              "font-mono",
                              budgetExhausted && "font-semibold text-err",
                            )}
                          >
                            证据 {visitedCount}/{MAX_EVIDENCE_VISITS}
                          </span>
                          <span>事实 {item.confirmedFacts.length}</span>
                          {item.contradictions.length > 0 && (
                            <span className="font-semibold text-err">
                              冲突 {item.contradictions.length}
                            </span>
                          )}
                          {item.gapRequestIds.length > 0 && (
                            <span className="font-medium text-warn">
                              工单 {item.gapRequestIds.length}
                            </span>
                          )}
                        </div>

                        <div className="flex w-full items-center justify-between gap-2 text-[12px] text-muted-foreground">
                          <span
                            title={item.scenarioPath ?? item.actor}
                            className="inline-flex min-w-0 items-center gap-1 truncate font-mono"
                          >
                            {item.scenarioPath ? (
                              <>
                                <I.Route
                                  size={11}
                                  className="shrink-0"
                                  aria-hidden
                                />
                                <span className="truncate">
                                  {middleTruncate(item.scenarioPath, 26)}
                                </span>
                              </>
                            ) : (
                              <span className="truncate">{item.actor}</span>
                            )}
                          </span>
                          <time
                            dateTime={item.updatedAt}
                            title={formatDateTime(item.updatedAt)}
                            className="shrink-0 tabular-nums"
                          >
                            {formatRelativeTime(item.updatedAt)}
                          </time>
                        </div>
                      </Button>
                    );
                  })}
                </div>
              )}
            </div>

            {showPagination && (
              <div
                role="navigation"
                aria-label="核验台账分页"
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-surface-subtle/40 px-4 py-2 text-[12px] tabular-nums text-muted-foreground"
              >
                <span className="whitespace-nowrap text-[12px]">
                  第 {currentPage} / {totalPages} 页 · 共 {listTotal} 条
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={listLoading || listRefreshing || !hasPrevPage}
                    onClick={() => {
                      setPage((p) => Math.max(1, p - 1));
                      listScrollRef.current?.scrollTo({ top: 0 });
                    }}
                  >
                    <I.ChevronLeft
                      size={12}
                      className="motion-reduce:transition-none"
                      aria-hidden
                    />
                    <span>上一页</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={listLoading || listRefreshing || !hasNextPage}
                    onClick={() => {
                      setPage((p) => Math.min(totalPages, p + 1));
                      listScrollRef.current?.scrollTo({ top: 0 });
                    }}
                  >
                    <span>下一页</span>
                    <I.ChevronRight
                      size={12}
                      className="motion-reduce:transition-none"
                      aria-hidden
                    />
                  </Button>
                </div>
              </div>
            )}
          </aside>

          <section
            aria-label="核验台账详情"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-surface"
          >
            {detailError ? (
              <PageState
                icon={<I.AlertTriangle size={20} />}
                title="未找到该核验台账或无权访问"
                description={
                  activeLedgerId
                    ? `${detailError}（台账标识：${middleTruncate(activeLedgerId, 32)}）`
                    : detailError
                }
                retry={() => void refetchDetail()}
              >
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  onClick={handleReturnToList}
                >
                  返回台账列表
                </Button>
              </PageState>
            ) : !activeDetail && (detailLoading || Boolean(activeLedgerId)) ? (
              <PageLoading variant="list" label="正在加载核验台账详情" />
            ) : !activeDetail ? (
              <PageState
                icon={<I.ClipboardCheck size={20} />}
                title={
                  hasActiveFilters
                    ? "当前筛选条件下无核验台账"
                    : "选择一条核验台账查看详情"
                }
                description={
                  hasActiveFilters
                    ? "请清除或调整筛选条件以查看其他任务核验记录。"
                    : "在左侧列表选择核验台账，或前往业务场景查看关联的核验记录。"
                }
              >
                {hasActiveFilters ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleResetFilters}
                  >
                    重置筛选
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onOpenScenarioPage()}
                  >
                    <I.Route size={14} aria-hidden />
                    <span>前往业务场景</span>
                  </Button>
                )}
              </PageState>
            ) : (
              (() => {
                const statusMeta = LEDGER_STATUS_META[activeDetail.status];
                const stopReasonMeta = getLedgerStopReasonMeta(activeDetail);
                const visitedCount = visitedResources.length;
                const budgetExhausted = visitedCount >= MAX_EVIDENCE_VISITS;
                const budgetPercent = Math.min(
                  100,
                  Math.round((visitedCount / MAX_EVIDENCE_VISITS) * 100),
                );
                const isDangerBanner =
                  activeDetail.status === "blocked" ||
                  activeDetail.contradictions.length > 0;
                const showAlertBanner = Boolean(
                  stopReasonMeta || budgetExhausted,
                );
                const alertDescription =
                  activeDetail.stopReason?.trim() ||
                  (activeDetail.status === "blocked"
                    ? activeDetail.contradictions.length > 0
                      ? `检测到 ${activeDetail.contradictions.length} 项事实冲突，已阻断继续扩展以避免基于错误前提推进。`
                      : uncoveredScope.length > 0
                        ? `存在 ${uncoveredScope.length} 项未覆盖范围，请先补充知识或通过知识工单上报缺口。`
                        : "当前核验台账已处于阻断状态，请先复核阻断原因与关联证据后再继续推进。"
                    : budgetExhausted
                      ? `已达到单任务证据资源访问上限（${MAX_EVIDENCE_VISITS}/${MAX_EVIDENCE_VISITS}），建议停止扩展并基于现有事实收敛结论。`
                      : activeDetail.contradictions.length > 0
                        ? `检测到 ${activeDetail.contradictions.length} 项事实冲突，建议停止扩展并先核实冲突依据。`
                        : "当前台账已触发停止规则，请复核已确认事实与证据状态后再决定是否继续。");

                return (
                  <div className="@container mx-auto flex w-full max-w-[980px] flex-col gap-6 px-6 py-6">
                    {detailRefreshWarning && (
                      <div
                        role="alert"
                        className="flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn"
                      >
                        <span
                          className="min-w-0 truncate"
                          title={detailRefreshWarning}
                        >
                          详情刷新失败，当前保留上次加载的内容。
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 shrink-0 bg-surface px-2"
                          onClick={() => void refetchDetail()}
                        >
                          重试
                        </Button>
                      </div>
                    )}
                    <div className="flex flex-col gap-3 border-b border-border-subtle pb-4 @[560px]:flex-row @[560px]:items-start @[560px]:justify-between">
                      <div className="flex w-full min-w-0 flex-col gap-1.5 @[560px]:flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={statusMeta.variant}>
                            {statusMeta.label}
                          </Badge>
                          {stopReasonMeta &&
                            stopReasonMeta.label !== statusMeta.label && (
                              <Badge variant={stopReasonMeta.variant}>
                                <I.OctagonAlert size={11} aria-hidden />
                                <span>{stopReasonMeta.label}</span>
                              </Badge>
                            )}
                          {budgetExhausted && (
                            <Badge variant="warning">
                              <I.Gauge size={11} aria-hidden />
                              <span>{BUDGET_LIMIT_LABEL}</span>
                            </Badge>
                          )}
                          {activeDetail.environment && (
                            <Badge variant="outline">
                              {activeDetail.environment}
                            </Badge>
                          )}
                          {detailRefreshing && (
                            <I.Loader2
                              size={13}
                              className="animate-spin text-muted-foreground"
                              aria-label="正在刷新台账详情"
                            />
                          )}
                        </div>

                        <h2 className="m-0 break-words text-[18px] font-semibold leading-snug tracking-normal text-foreground">
                          {activeDetail.taskKey}
                        </h2>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
                          <span
                            title={activeDetail.id}
                            className="font-mono text-[12px] tabular-nums text-text-secondary"
                          >
                            #{middleTruncate(activeDetail.id, 26)}
                          </span>
                          <span>执行者：{activeDetail.actor}</span>
                          <time
                            dateTime={activeDetail.updatedAt}
                            title={`更新于 ${formatDateTime(activeDetail.updatedAt)}`}
                            className="tabular-nums"
                          >
                            更新于 {formatRelativeTime(activeDetail.updatedAt)}
                          </time>
                          <time
                            dateTime={activeDetail.createdAt}
                            title={`创建于 ${formatDateTime(activeDetail.createdAt)}`}
                            className="font-mono text-[12px] tabular-nums text-muted-foreground"
                          >
                            {formatDateTime(activeDetail.createdAt)}
                          </time>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2 @[560px]:justify-end">
                        {activeDetail.scenarioPath && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            title={activeDetail.scenarioPath}
                            onClick={() =>
                              openScenarioTarget(activeDetail.scenarioPath!)
                            }
                          >
                            <I.Route size={14} aria-hidden />
                            <span>打开关联场景</span>
                          </Button>
                        )}
                        {(gapRequestIds.length > 0 ||
                          uncoveredScope.length > 0) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => onOpenRequests()}
                          >
                            <I.MessageCircleQuestion size={14} aria-hidden />
                            <span>查看知识工单</span>
                          </Button>
                        )}
                      </div>
                    </div>

                    {showAlertBanner && (
                      <div
                        role="alert"
                        className={cn(
                          "flex flex-wrap items-start justify-between gap-3 rounded-[10px] border p-4",
                          isDangerBanner
                            ? "border-err-border bg-err-bg text-err"
                            : "border-warn-border bg-warn-bg text-warn",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <I.OctagonAlert
                            size={18}
                            className="mt-0.5 shrink-0"
                            aria-hidden
                          />
                          <div className="flex min-w-0 flex-col gap-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold">
                              <span>
                                {activeDetail.status === "blocked"
                                  ? "核验已阻断"
                                  : "建议停止继续扩展检索"}
                              </span>
                              {stopReasonMeta && (
                                <Badge
                                  variant={stopReasonMeta.variant}
                                  className="bg-surface"
                                >
                                  {stopReasonMeta.label}
                                </Badge>
                              )}
                              {budgetExhausted && (
                                <Badge variant="warning" className="bg-surface">
                                  {BUDGET_LIMIT_LABEL}
                                </Badge>
                              )}
                            </div>
                            <p className="m-0 break-words text-[12px] leading-5">
                              {alertDescription}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {activeDetail.contradictions.length > 0 && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              className="border-err-border bg-surface text-err [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg"
                              onClick={() => setDetailTab("contradictions")}
                            >
                              <span>
                                查看 {activeDetail.contradictions.length} 项冲突
                              </span>
                            </Button>
                          )}
                          {gapRequestIds.length > 0 && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              className="bg-surface"
                              onClick={() => onOpenRequests()}
                            >
                              <span>查看知识工单</span>
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-3">
                      <section
                        aria-label="证据资源访问预算"
                        className={cn(
                          "flex flex-col justify-between gap-3 rounded-[10px] p-4",
                          budgetExhausted
                            ? "bg-err-bg/55 shadow-[inset_2px_0_0_var(--err-dot)]"
                            : "bg-surface-subtle/60",
                        )}
                      >
                        <Progress
                          value={Math.min(visitedCount, MAX_EVIDENCE_VISITS)}
                          max={MAX_EVIDENCE_VISITS}
                          className="gap-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <ProgressLabel className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
                              <I.Gauge
                                size={14}
                                className={
                                  budgetExhausted
                                    ? "text-err"
                                    : "text-accent-foreground"
                                }
                                aria-hidden
                              />
                              <span>证据资源访问预算</span>
                            </ProgressLabel>
                            <div className="flex items-center gap-2">
                              <span
                                className={cn(
                                  "font-mono text-[15px] font-semibold tabular-nums",
                                  budgetExhausted
                                    ? "text-err"
                                    : "text-foreground",
                                )}
                              >
                                {visitedCount} / {MAX_EVIDENCE_VISITS}
                              </span>
                              <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                                {budgetPercent}%
                              </span>
                            </div>
                          </div>
                          <ProgressTrack className="h-2 bg-border">
                            <ProgressIndicator
                              className={
                                budgetExhausted
                                  ? "bg-err-dot"
                                  : visitedCount >= 9
                                    ? "bg-warn-dot"
                                    : "bg-[var(--brand-blue)]"
                              }
                            />
                          </ProgressTrack>
                        </Progress>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[12px] tabular-nums text-muted-foreground">
                            已去重访问 {visitedCount} 项证据资源 ·{" "}
                            {visitedScenarios.length} 个关联场景
                          </span>
                          {budgetExhausted && (
                            <Badge variant="warning">
                              <I.Gauge size={11} aria-hidden />
                              <span>{BUDGET_LIMIT_LABEL}</span>
                            </Badge>
                          )}
                        </div>
                      </section>

                      <section
                        aria-label="核验统计摘要"
                        className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] bg-border-subtle"
                      >
                        <div className="bg-surface-subtle/60 px-4 py-3">
                          <div className="text-[12px] font-medium text-muted-foreground">
                            已确认事实
                          </div>
                          <div
                            className={cn(
                              "mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums",
                              activeDetail.confirmedFacts.length > 0
                                ? "text-ok"
                                : "text-muted-foreground",
                            )}
                          >
                            {activeDetail.confirmedFacts.length}
                          </div>
                        </div>
                        <div className="bg-surface-subtle/60 px-4 py-3">
                          <div className="text-[12px] font-medium text-muted-foreground">
                            未核实线索
                          </div>
                          <div
                            className={cn(
                              "mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums",
                              activeDetail.unconfirmedLeads.length > 0
                                ? "text-warn"
                                : "text-muted-foreground",
                            )}
                          >
                            {activeDetail.unconfirmedLeads.length}
                          </div>
                        </div>
                        <div className="bg-surface-subtle/60 px-4 py-3">
                          <div className="text-[12px] font-medium text-muted-foreground">
                            冲突记录
                          </div>
                          <div
                            className={cn(
                              "mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums",
                              activeDetail.contradictions.length > 0
                                ? "text-err"
                                : "text-muted-foreground",
                            )}
                          >
                            {activeDetail.contradictions.length}
                          </div>
                        </div>
                        <div className="bg-surface-subtle/60 px-4 py-3">
                          <div className="text-[12px] font-medium text-muted-foreground">
                            未覆盖 / 工单
                          </div>
                          <div
                            className={cn(
                              "mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums",
                              uncoveredScope.length + gapRequestIds.length > 0
                                ? "text-foreground"
                                : "text-muted-foreground",
                            )}
                          >
                            {uncoveredScope.length} / {gapRequestIds.length}
                          </div>
                        </div>
                      </section>
                    </div>

                    {activeDetail.scenarioPath &&
                      (() => {
                        const normalizedDetailScenario =
                          normalizeScenarioFilter(activeDetail.scenarioPath);
                        return (
                          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] bg-surface-subtle/60 px-4 py-2.5">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <I.Route
                                size={15}
                                className="shrink-0 text-accent-foreground"
                                aria-hidden
                              />
                              <span className="shrink-0 text-[12px] font-medium text-muted-foreground">
                                所属业务场景
                              </span>
                              <span
                                title={activeDetail.scenarioPath}
                                className="min-w-0 truncate font-mono text-[12px] font-medium text-foreground"
                              >
                                {middleTruncate(activeDetail.scenarioPath, 60)}
                              </span>
                            </div>
                            {normalizedDetailScenario &&
                              scenarioFilter !== normalizedDetailScenario && (
                                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => {
                                      setScenarioFilter(
                                        normalizedDetailScenario,
                                      );
                                      onSyncRoute?.({
                                        ledgerId: activeDetail.id,
                                        scenarioPath: normalizedDetailScenario,
                                      });
                                    }}
                                  >
                                    <I.Filter size={12} aria-hidden />
                                    <span>筛选同场景台账</span>
                                  </Button>
                                </div>
                              )}
                          </div>
                        );
                      })()}

                    <Tabs
                      value={detailTab}
                      onValueChange={(value) => {
                        if (
                          value === "all" ||
                          value === "facts" ||
                          value === "contradictions" ||
                          value === "resources" ||
                          value === "gaps"
                        )
                          setDetailTab(value);
                      }}
                      className="gap-4"
                    >
                      <TabsList
                        aria-label="核验台账内容分组"
                        className="h-8 max-w-full self-start overflow-x-auto border-border-subtle bg-surface-subtle/80 p-0.5"
                      >
                        <TabsTab
                          value="all"
                          className="h-full px-2.5 py-0 text-[12px]"
                        >
                          全部总览
                        </TabsTab>
                        <TabsTab
                          value="facts"
                          className="h-full px-2.5 py-0 text-[12px]"
                        >
                          <span>事实与路径</span>
                          <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] leading-none tabular-nums text-muted-foreground">
                            {activeDetail.confirmedFacts.length +
                              activeDetail.unconfirmedLeads.length +
                              activeDetail.excludedPaths.length}
                          </span>
                        </TabsTab>
                        <TabsTab
                          value="contradictions"
                          className="h-full px-2.5 py-0 text-[12px]"
                        >
                          <span>冲突记录</span>
                          <span
                            className={cn(
                              "rounded-[5px] px-1.5 py-0.5 font-mono text-[12px] leading-none tabular-nums",
                              activeDetail.contradictions.length > 0
                                ? "bg-err-bg font-semibold text-err"
                                : "bg-surface-muted text-muted-foreground",
                            )}
                          >
                            {activeDetail.contradictions.length}
                          </span>
                        </TabsTab>
                        <TabsTab
                          value="resources"
                          className="h-full px-2.5 py-0 text-[12px]"
                        >
                          <span>已访问资源</span>
                          <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] leading-none tabular-nums text-muted-foreground">
                            {visitedCount}/{MAX_EVIDENCE_VISITS}
                          </span>
                        </TabsTab>
                        <TabsTab
                          value="gaps"
                          className="h-full px-2.5 py-0 text-[12px]"
                        >
                          <span>缺口与工单</span>
                          <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] leading-none tabular-nums text-muted-foreground">
                            {uncoveredScope.length + gapRequestIds.length}
                          </span>
                        </TabsTab>
                      </TabsList>

                      <TabsPanel value="all" className="flex flex-col gap-6">
                        {activeDetail.contradictions.length > 0 ||
                        activeDetail.confirmedFacts.length > 0 ||
                        activeDetail.unconfirmedLeads.length > 0 ||
                        activeDetail.excludedPaths.length > 0 ||
                        visitedResources.length > 0 ||
                        visitedScenarios.length > 0 ||
                        uncoveredScope.length > 0 ||
                        gapRequestIds.length > 0 ? (
                          <>
                            {activeDetail.contradictions.length > 0 &&
                              renderContradictionsSection(activeDetail)}
                            {(activeDetail.confirmedFacts.length > 0 ||
                              activeDetail.unconfirmedLeads.length > 0 ||
                              activeDetail.excludedPaths.length > 0) &&
                              renderFactsSection(activeDetail, true)}
                            {(visitedResources.length > 0 ||
                              visitedScenarios.length > 0) &&
                              renderVisitedResourcesSection()}
                            {(uncoveredScope.length > 0 ||
                              gapRequestIds.length > 0) &&
                              renderGapsSection()}
                          </>
                        ) : (
                          <p className="m-0 rounded-[8px] bg-surface-subtle/55 px-4 py-3 text-[12px] text-muted-foreground">
                            当前台账尚未记录事实、冲突、证据资源或知识缺口。
                          </p>
                        )}
                      </TabsPanel>

                      <TabsPanel value="facts">
                        {renderFactsSection(activeDetail)}
                      </TabsPanel>

                      <TabsPanel value="contradictions">
                        {renderContradictionsSection(activeDetail)}
                      </TabsPanel>

                      <TabsPanel value="resources">
                        {renderVisitedResourcesSection()}
                      </TabsPanel>

                      <TabsPanel value="gaps">{renderGapsSection()}</TabsPanel>
                    </Tabs>
                  </div>
                );
              })()
            )}
          </section>
        </div>
      )}
    </PageShell>
  );
}
