import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  SearchTrustHint,
  SearchTrustPicker,
} from "@/components/SearchTrustPicker";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import { LibraryMark } from "@/components/BrandEmblem";
import * as P from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import * as DM from "@/components/ui/dropdown-menu";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as SC from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  matchesKb,
  resolveWorkspaceHitRoute,
  useWorkspaceSearch,
} from "@/lib/workspace-search";
import { useAuth, usePermissions } from "@/lib/auth-context";
import {
  qk,
  workspaceOverviewQuery,
  workspaceProvisioningOpsQuery,
} from "@/lib/queries";
import { KB_VIEW_LABELS, type KbSubView } from "@/lib/router";
import * as R from "@/lib/router";
import { useShell } from "@/lib/shell-context";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";
import { highlight, sanitizePlain } from "@/utils/search-text";

interface KnowledgeBaseListViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  queue: boolean;
  onOpenTasks: () => void;
  onOpenLibrary: () => void;
  onOpenJob: (id: string, jobId: string) => void;
  query: string;
  trust: T.KbSearchTrust;
  onQueryChange: (query: string, trust?: T.KbSearchTrust) => void;
  onOpenPage: (kbId: string, page: string, section?: string) => void;
  onOpenMyRequests: (kbId: string) => void;
  lastRead?: { kbId: string; title: string; page: string };
  onClearLastRead: () => void;
  onOpenMembers: () => void;
  onOpenAccess: () => void;
  onEnterKb: (kbId: string, view?: KbSubView) => void;
  onKbsChanged: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type ModeFilter = "all" | T.KnowledgeBaseMode;
type ViewMode = "list" | "grid";

const VIEW_KEY = "okf_kb_list_view_mode_v1";
const ACTIVE = new Set("pending planning generating finalizing".split(" "));
const ACTIVE_PROVISION = new Set<T.ProvisionRunStatus>([
  "queued",
  "syncing",
  "compiling",
  "generating_scenarios",
]);
const ACTIVE_POLL_MS = 5000;
const IDLE_POLL_MS = 15000;
const FOCUS_REFRESH_THROTTLE_MS = 2000;
const PROVISIONING_OPS_PARAMS = { pageSize: 5 } as const;
const CONNECTOR_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  feishu: "飞书",
  lark: "Lark",
  "web-crawl": "网页抓取",
};
const PROVISION_STATUS_META: Record<
  T.ProvisionRunStatus,
  { label: string; className: string; active?: boolean }
> = {
  queued: {
    label: "排队中",
    className: "border-accent-border bg-accent text-accent-foreground",
    active: true,
  },
  syncing: {
    label: "同步中",
    className: "border-accent-border bg-accent text-accent-foreground",
    active: true,
  },
  compiling: {
    label: "编译中",
    className: "border-accent-border bg-accent text-accent-foreground",
    active: true,
  },
  generating_scenarios: {
    label: "生成场景中",
    className: "border-accent-border bg-accent text-accent-foreground",
    active: true,
  },
  completed: {
    label: "已完成",
    className: "border-ok-border bg-ok-bg text-ok",
  },
  partial: {
    label: "部分完成",
    className: "border-warn-border bg-warn-bg text-warn",
  },
  failed: {
    label: "失败",
    className: "border-err-border bg-err-bg text-err",
  },
};
const STAGE_LABELS = [
  ["sync", "同步"],
  ["compile", "编译"],
  ["scenarios", "场景"],
  ["eval", "评测"],
] as const;
const STAGE_STATUS_META: Record<
  T.ProvisionStageStatus,
  { label: string; textClass: string; Icon: L.LucideIcon; spin?: boolean }
> = {
  pending: {
    label: "待执行",
    textClass: "text-muted-foreground",
    Icon: L.Clock,
  },
  running: {
    label: "进行中",
    textClass: "font-medium text-accent-foreground",
    Icon: L.Loader2,
    spin: true,
  },
  completed: { label: "已完成", textClass: "text-ok", Icon: L.Check },
  skipped: {
    label: "已跳过",
    textClass: "text-muted-foreground",
    Icon: L.Minus,
  },
  failed: {
    label: "失败",
    textClass: "font-medium text-err",
    Icon: L.CircleAlert,
  },
};
const MODES: Record<T.KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};
const FILTERS: Array<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  ...(["hybrid", "docs", "code"] as const).map((value) => ({
    value,
    label: MODES[value],
  })),
];
export type WorkspaceTaskPermissions = {
  canSyncRead: boolean;
  canKbRead: boolean;
  canQuality: boolean;
  canReview: boolean;
};

export type WorkspaceTaskGroup = {
  kb: T.KbWithStats;
  view: KbSubView;
  label: string;
  icon: L.LucideIcon;
  failed?: boolean;
};

export function buildWorkspaceTaskGroups(
  kbs: readonly T.KbWithStats[],
  perms: WorkspaceTaskPermissions,
): WorkspaceTaskGroup[] {
  const tasks = kbs.flatMap((kb) => {
    const s = kb.stats;
    const rows: WorkspaceTaskGroup[] = [];
    if (
      perms.canSyncRead &&
      (s.failedConnectionCount || s.partialConnectionCount)
    )
      rows.push({
        kb,
        view: "sync",
        label: [
          s.failedConnectionCount &&
            s.failedConnectionCount + " 个连接同步失败",
          s.partialConnectionCount &&
            s.partialConnectionCount + " 个连接未同步完整",
        ]
          .filter(Boolean)
          .join("，"),
        icon: L.Unplug,
        failed: true,
      });
    if (perms.canKbRead && s.errorSourceCount)
      rows.push({
        kb,
        view: "sources",
        label: s.errorSourceCount + " 份资料接入失败",
        icon: L.FileWarning,
        failed: true,
      });
    if (perms.canKbRead && !ACTIVE.has(s.lastJobStatus ?? "")) {
      if (s.lastJobStatus === "failed")
        rows.push({
          kb,
          view: "jobs",
          label: "编译失败，查看原因",
          icon: L.CircleAlert,
          failed: true,
        });
      else if (s.pendingSourceCount)
        rows.push({
          kb,
          view: "jobs",
          label: s.pendingSourceCount + " 份资料待编译",
          icon: L.Hammer,
        });
    }
    if (
      perms.canQuality &&
      (s.claimIssueCount || s.expiredPageCount || s.draftPageCount)
    )
      rows.push({
        kb,
        view: "quality",
        label: [
          s.claimIssueCount && s.claimIssueCount + " 项依据待核对",
          s.expiredPageCount && s.expiredPageCount + " 篇文档到期",
          s.draftPageCount && s.draftPageCount + " 篇草稿",
        ]
          .filter(Boolean)
          .join("，"),
        icon: L.ListChecks,
      });
    if (perms.canReview && s.scenarioReviewCount)
      rows.push({
        kb,
        view: "scenarios",
        label: s.scenarioReviewCount + " 个业务场景需复核",
        icon: L.Route,
      });
    if (perms.canReview && s.openProposalCount)
      rows.push({
        kb,
        view: "review",
        label: s.openProposalCount + " 条提案待审核",
        icon: L.GitPullRequest,
      });
    if (perms.canReview && s.openRequestCount)
      rows.push({
        kb,
        view: "requests",
        label: s.openRequestCount + " 条知识需求待回复",
        icon: L.MessageCircleQuestion,
      });
    if (perms.canReview && s.openFeedbackCount)
      rows.push({
        kb,
        view: "feedback",
        label: s.openFeedbackCount + " 条反馈待处理",
        icon: L.MessagesSquare,
      });
    return rows;
  });
  return tasks.sort((a, b) => Number(!!b.failed) - Number(!!a.failed));
}

export const countWorkspaceTasks = (
  kbs: readonly T.KbWithStats[],
  perms: WorkspaceTaskPermissions,
) => buildWorkspaceTaskGroups(kbs, perms).length;

const isTerminalAccessError = (error: unknown) =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403 || error.status === 404);

const loadView = (): ViewMode => {
  try {
    return window.localStorage.getItem(VIEW_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
};
export function KnowledgeBaseListView(p: KnowledgeBaseListViewProps) {
  const { config, workspace, onEnterKb, onKbsChanged, onNotify, onOpenPage } =
    p;
  const { openAskDrawer } = useShell();
  const queryClient = useQueryClient();
  const wsId = workspace?.id;
  const wsTarget = wsId || "<workspace-id>";
  const provisionCommands = useMemo(
    () =>
      [
        {
          id: "github",
          badge: "GitHub CLI",
          cmd: `okfkb sync provision github --workspace ${wsTarget} --repo-url <repo> --wait`,
          copyLabel: "已复制 CLI 命令",
        },
        {
          id: "web-crawl",
          badge: "网页抓取 CLI",
          cmd: `okfkb sync provision web-crawl --workspace ${wsTarget} --seed-url <url> --wait`,
          copyLabel: "已复制网页抓取 CLI 命令",
        },
        {
          id: "mcp",
          badge: "MCP 工具",
          cmd: `kb_sync_provision({ "workspaceId": ${JSON.stringify(wsTarget)}, "type": "web-crawl", "config": { "seedUrls": ["<url>"] } })`,
          copyLabel: "已复制 MCP 调用示例",
        },
      ] as const,
    [wsTarget],
  );
  const { user, principal } = useAuth();
  const { hasPermission } = usePermissions(workspace?.id);
  const pinKey = `okf-kb.pins.${user?.id ?? principal?.apiKeyId ?? "local"}.${workspace?.id}`;
  const [pinned, setPinned] = useState(() => {
    try {
      return new Set(localStorage.getItem(pinKey)?.split(",").filter(Boolean));
    } catch {
      return new Set<string>();
    }
  });
  const togglePin = (id: string) => {
    const next = new Set(pinned);
    if (pinned.has(id)) next.delete(id);
    else next.add(id);
    setPinned(next);
    try {
      localStorage.setItem(pinKey, [...next].join(","));
    } catch {
      onNotify("浏览器未允许保存偏好，固定顺序仅本次有效。", "info");
    }
  };
  const canWsRead = hasPermission("workspace:read");
  const canKbRead = hasPermission("kb:read");
  const canSyncRead = hasPermission("sync:read");
  const canQuality =
    hasPermission("compile:run") || hasPermission("page:write");
  const canDelete = hasPermission("kb:delete");

  const overviewEnabled = Boolean(wsId && canWsRead);
  const opsEnabled = Boolean(wsId && !p.queue && canSyncRead);
  const cachedOverviewState =
    overviewEnabled && wsId
      ? queryClient.getQueryState<T.WorkspaceOverview>(
          qk.workspaceOverview(config, wsId),
        )
      : undefined;
  const cachedOverview = isTerminalAccessError(cachedOverviewState?.error)
    ? undefined
    : cachedOverviewState?.data;
  const cachedOpsState =
    opsEnabled && wsId
      ? queryClient.getQueryState<T.ProvisioningOperationListResponse>(
          qk.workspaceProvisioningOps(config, wsId, PROVISIONING_OPS_PARAMS),
        )
      : undefined;
  const cachedOps = isTerminalAccessError(cachedOpsState?.error)
    ? undefined
    : cachedOpsState?.data;
  const isActivePolling =
    Boolean(
      cachedOverview?.kbs.some((kb) =>
        ACTIVE.has(kb.stats.lastJobStatus ?? ""),
      ),
    ) ||
    Boolean(
      cachedOps?.operations.some(
        (op) =>
          ACTIVE_PROVISION.has(op.status) ||
          op.stages.eval?.status === "running",
      ),
    );
  const pollInterval = isActivePolling
    ? ACTIVE_POLL_MS
    : !p.queue && canSyncRead
      ? IDLE_POLL_MS
      : false;

  const purgeQueryData = useCallback(
    (queryKey: readonly unknown[]) => {
      const cached = queryClient
        .getQueryCache()
        .find({ queryKey, exact: true });
      if (cached && cached.state.data !== undefined) {
        cached.setState({ data: undefined, dataUpdatedAt: 0 });
      }
    },
    [queryClient],
  );

  const overviewQuery = useQuery({
    ...workspaceOverviewQuery(config, wsId ?? ""),
    enabled: overviewEnabled,
    refetchInterval: (query) =>
      isTerminalAccessError(query.state.error) ||
      (query.state.status === "error" && !query.state.data)
        ? false
        : pollInterval,
    refetchIntervalInBackground: isActivePolling,
  });
  const overviewBlocked =
    overviewQuery.isError && isTerminalAccessError(overviewQuery.error);
  const overviewFailedWithoutData =
    overviewEnabled && overviewQuery.isError && !overviewQuery.data;
  const overviewForbidden =
    overviewQuery.isError &&
    overviewQuery.error instanceof api.ApiClientError &&
    overviewQuery.error.status === 403;
  const operationsQuery = useQuery({
    ...workspaceProvisioningOpsQuery(
      config,
      wsId ?? "",
      PROVISIONING_OPS_PARAMS,
    ),
    enabled: opsEnabled,
    refetchInterval: (query) =>
      overviewBlocked ||
      overviewFailedWithoutData ||
      isTerminalAccessError(query.state.error) ||
      (query.state.status === "error" && !query.state.data)
        ? false
        : pollInterval,
    refetchIntervalInBackground: isActivePolling,
  });

  const overview =
    overviewEnabled && !overviewBlocked ? (overviewQuery.data ?? null) : null;
  const opsBlocked =
    operationsQuery.isError && isTerminalAccessError(operationsQuery.error);
  const opsFailedWithoutData =
    opsEnabled && operationsQuery.isError && !operationsQuery.data;
  const operations =
    opsEnabled && !opsBlocked ? (operationsQuery.data?.operations ?? []) : [];

  useEffect(() => {
    if (!wsId || !overviewBlocked) return;
    purgeQueryData(qk.workspaceOverview(config, wsId));
  }, [
    wsId,
    overviewBlocked,
    overviewQuery.errorUpdatedAt,
    config,
    purgeQueryData,
  ]);

  useEffect(() => {
    if (!wsId || !opsBlocked) return;
    purgeQueryData(
      qk.workspaceProvisioningOps(config, wsId, PROVISIONING_OPS_PARAMS),
    );
  }, [
    wsId,
    opsBlocked,
    operationsQuery.errorUpdatedAt,
    config,
    purgeQueryData,
  ]);

  const opsAccessRefreshRef = useRef<string | null>(null);
  const opsAccessErrorAt =
    opsEnabled &&
    operationsQuery.isError &&
    operationsQuery.error instanceof api.ApiClientError &&
    (operationsQuery.error.status === 403 ||
      operationsQuery.error.status === 404)
      ? operationsQuery.errorUpdatedAt
      : 0;

  useEffect(() => {
    if (!wsId || !opsAccessErrorAt) return;
    const wsState = queryClient.getQueryState(qk.workspaces(config));
    if (
      wsState &&
      (wsState.fetchStatus === "fetching" ||
        wsState.dataUpdatedAt > opsAccessErrorAt)
    )
      return;
    const failureKey = `${wsId}:${opsAccessErrorAt}`;
    if (opsAccessRefreshRef.current === failureKey) return;
    opsAccessRefreshRef.current = failureKey;
    void queryClient.invalidateQueries({
      queryKey: qk.workspaces(config),
    });
  }, [wsId, opsAccessErrorAt, queryClient, config]);
  const [refreshing, setRefreshing] = useState(false);
  const loading =
    (overviewEnabled &&
      (overviewQuery.isLoading || (!overview && overviewQuery.isFetching))) ||
    refreshing;
  const unavailable = overviewEnabled && overviewQuery.isError;
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const query = p.queue ? "" : p.query.trim();
  const firstFaq = useRef<HTMLElement>(null);
  const copyTimer = useRef<number | null>(null);
  const provisionPanelRef = useRef<HTMLElement>(null);
  const autoExpandedWsRef = useRef<string | null>(null);
  const hadActiveProvision = useRef(false);
  const hadActiveJobs = useRef(false);
  const prevKbKey = useRef<string | null>(null);
  const { search, retry } = useWorkspaceSearch(
    config,
    workspace?.id,
    canKbRead ? query : "",
    p.trust,
  );
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>(loadView);
  const [delTarget, setDelTarget] = useState<T.KbWithStats | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_KEY, viewMode);
    } catch {
      return;
    }
  }, [viewMode]);

  const run = useCallback(
    async (fn: () => Promise<void>, fb: string) => {
      try {
        await fn();
      } catch (e) {
        onNotify(e instanceof Error ? e.message : fb, "error");
      }
    },
    [onNotify],
  );

  const refetchOverview = overviewQuery.refetch;
  const shouldRefreshWorkspaces =
    overviewBlocked ||
    opsBlocked ||
    (!canWsRead && opsEnabled && operationsQuery.isError);
  const handleManualRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (overviewBlocked && wsId) {
        purgeQueryData(qk.workspaceOverview(config, wsId));
      }
      if (opsBlocked && wsId) {
        purgeQueryData(
          qk.workspaceProvisioningOps(config, wsId, PROVISIONING_OPS_PARAMS),
        );
      }
      await Promise.all([
        shouldRefreshWorkspaces
          ? queryClient.invalidateQueries({
              queryKey: qk.workspaces(config),
            })
          : Promise.resolve(),
        canKbRead
          ? onKbsChanged()
          : overviewEnabled && wsId
            ? queryClient.invalidateQueries({
                queryKey: qk.workspaceOverview(config, wsId),
              })
            : Promise.resolve(),
        opsEnabled && wsId
          ? queryClient.invalidateQueries({
              queryKey: qk.workspaceProvisioningOps(
                config,
                wsId,
                PROVISIONING_OPS_PARAMS,
              ),
            })
          : Promise.resolve(),
      ]);
    } finally {
      setRefreshing(false);
    }
  }, [
    overviewBlocked,
    opsBlocked,
    shouldRefreshWorkspaces,
    purgeQueryData,
    canKbRead,
    onKbsChanged,
    overviewEnabled,
    opsEnabled,
    wsId,
    queryClient,
    config,
  ]);

  useEffect(() => {
    hadActiveProvision.current = false;
    hadActiveJobs.current = false;
    prevKbKey.current = null;
    autoExpandedWsRef.current = null;
    setProvisionOpen(false);
  }, [wsId]);

  useEffect(() => {
    if (!wsId || autoExpandedWsRef.current === wsId) return;
    if (
      overviewEnabled &&
      !overviewBlocked &&
      overviewQuery.isSuccess &&
      !overviewQuery.isFetching &&
      overview !== null &&
      overview.workspace.id === wsId
    ) {
      autoExpandedWsRef.current = wsId;
      if (overview.kbs.length === 0) {
        setProvisionOpen(true);
      }
    }
  }, [
    wsId,
    overviewEnabled,
    overviewBlocked,
    overviewQuery.isSuccess,
    overviewQuery.isFetching,
    overview,
  ]);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const kbs = useMemo(() => overview?.kbs ?? [], [overview]);
  const kbById = useMemo(
    () => new Map((overview?.kbs ?? []).map((kb) => [kb.id, kb])),
    [overview],
  );
  const recent = p.lastRead;
  const resume =
    recent && kbs.find((k) => k.id === recent.kbId && k.stats.pageCount > 0);
  const filtered = useMemo(() => {
    const matches = (overview?.kbs ?? []).filter((kb) =>
      query
        ? matchesKb(kb, query)
        : modeFilter === "all" || kb.mode === modeFilter,
    );
    return matches.sort(
      (a, b) =>
        Number(pinned.has(b.id)) - Number(pinned.has(a.id)) ||
        (canQuality
          ? 0
          : Number(!!b.stats.pageCount) - Number(!!a.stats.pageCount)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  }, [overview, query, pinned, canQuality, modeFilter]);

  const canReview = hasPermission("page:write");
  const tasks = useMemo(
    () =>
      buildWorkspaceTaskGroups(kbs, {
        canSyncRead,
        canKbRead,
        canQuality,
        canReview,
      }),
    [kbs, canSyncRead, canKbRead, canQuality, canReview],
  );
  const hasJobs = kbs.some((kb) => ACTIVE.has(kb.stats.lastJobStatus ?? ""));
  const activeOps = operations.filter(
    (op) =>
      ACTIVE_PROVISION.has(op.status) || op.stages.eval?.status === "running",
  );
  const hasActiveProvision = activeOps.length > 0;
  const hardFailedOps = operations.filter((op) => op.status === "failed");
  const partialOps = operations.filter((op) => op.status === "partial");
  const failedOps = [...hardFailedOps, ...partialOps];
  const hasHardFailedProvision = hardFailedOps.length > 0;
  const hasFailedProvision = failedOps.length > 0;
  const highlightedOps = [...activeOps, ...failedOps];
  const openSearchHit = useCallback(
    (hit: T.KbSearchResult) => {
      if (wsId) {
        const route = resolveWorkspaceHitRoute(wsId, hit);
        if (route.section === "kb" && route.kbView === "scenarios") {
          const url = R.buildAppUrl(route);
          const currentStep =
            typeof window.history.state?.okfStep === "number"
              ? window.history.state.okfStep
              : 0;
          const nextState = { okfStep: currentStep + 1 };
          window.history.pushState(nextState, "", url);
          window.dispatchEvent(
            new PopStateEvent("popstate", { state: nextState }),
          );
          return;
        }
        if (route.section === "kb" && route.kbView === "wiki") {
          onOpenPage(route.kbId, route.page ?? hit.page, route.pageSection);
          return;
        }
      }
      onOpenPage(hit.kbId, hit.page, hit.section);
    },
    [wsId, onOpenPage],
  );
  const revealProvisionPanel = useCallback(() => {
    window.requestAnimationFrame(() => {
      const reduced = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      provisionPanelRef.current?.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "nearest",
      });
    });
  }, []);
  const kbKey =
    wsId && overview?.workspace.id === wsId
      ? overview.kbs
          .map((kb) => kb.id)
          .sort()
          .join(",")
      : null;

  useEffect(() => {
    const provisionFinished =
      hadActiveProvision.current && !hasActiveProvision && !opsBlocked;
    const jobFinished = hadActiveJobs.current && !hasJobs && !overviewBlocked;
    hadActiveProvision.current = hasActiveProvision;
    hadActiveJobs.current = hasJobs;
    const kbSetChanged =
      !overviewBlocked &&
      kbKey !== null &&
      prevKbKey.current !== null &&
      prevKbKey.current !== kbKey;
    if (kbKey !== null) prevKbKey.current = kbKey;
    if (provisionFinished) {
      void onKbsChanged();
    } else if ((jobFinished || kbSetChanged) && canKbRead && wsId) {
      void queryClient.invalidateQueries({
        queryKey: qk.workspaceKbs(config, wsId),
      });
    }
  }, [
    hasActiveProvision,
    hasJobs,
    opsBlocked,
    overviewBlocked,
    kbKey,
    onKbsChanged,
    canKbRead,
    wsId,
    queryClient,
    config,
  ]);

  const lastUpdatedAt = Math.max(
    overviewQuery.dataUpdatedAt,
    operationsQuery.dataUpdatedAt,
  );
  const lastUpdatedAtRef = useRef(lastUpdatedAt);
  lastUpdatedAtRef.current = lastUpdatedAt;

  useEffect(() => {
    const overviewPaused =
      !overviewEnabled || overviewBlocked || overviewFailedWithoutData;
    const opsPaused =
      !opsEnabled ||
      opsBlocked ||
      opsFailedWithoutData ||
      overviewBlocked ||
      overviewFailedWithoutData;
    if (!wsId || pollInterval === false || (overviewPaused && opsPaused))
      return;
    let lastWakeAt = Date.now();
    const onWake = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (
        now - Math.max(lastWakeAt, lastUpdatedAtRef.current) <
        FOCUS_REFRESH_THROTTLE_MS
      )
        return;
      lastWakeAt = now;
      if (!overviewPaused) {
        void queryClient.invalidateQueries({
          queryKey: qk.workspaceOverview(config, wsId),
        });
      }
      if (!opsPaused) {
        void queryClient.invalidateQueries({
          queryKey: qk.workspaceProvisioningOps(
            config,
            wsId,
            PROVISIONING_OPS_PARAMS,
          ),
        });
      }
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [
    wsId,
    pollInterval,
    overviewEnabled,
    overviewBlocked,
    overviewFailedWithoutData,
    opsEnabled,
    opsBlocked,
    opsFailedWithoutData,
    queryClient,
    config,
  ]);

  const onCopyProvisionCmd = async (
    id: string,
    cmd: string,
    okLabel: string,
  ) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(id);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => {
        setCopiedCmd(null);
        copyTimer.current = null;
      }, 1800);
      onNotify(okLabel, "success");
    } catch {
      onNotify("复制失败，请手动选中命令复制", "error");
    }
  };

  const onExport = (kb: T.KbWithStats) =>
    run(async () => {
      const b = await api.exportOkf(config, kb.id);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(b, null, 2)], { type: "application/json" }),
      );
      Object.assign(document.createElement("a"), {
        href: url,
        download: `${kb.slug || kb.id}-export.json`,
      }).click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify(
        `已导出「${kb.name}」知识包（共 ${b.files.length} 个文件）`,
        "success",
      );
    }, "导出知识包失败");

  const onDelete = (kb: T.KbWithStats) =>
    run(async () => {
      await api.deleteKb(config, kb.id);
      queryClient.removeQueries({ queryKey: qk.kbActivity(config, kb.id) });
      if (wsId) {
        await Promise.all([
          queryClient.cancelQueries({
            queryKey: qk.workspaceKbs(config, wsId),
          }),
          queryClient.cancelQueries({
            queryKey: qk.workspaceOverview(config, wsId),
          }),
        ]);
        queryClient.setQueryData<T.KnowledgeBase[]>(
          qk.workspaceKbs(config, wsId),
          (prev) => prev?.filter((item) => item.id !== kb.id),
        );
        queryClient.setQueryData<T.WorkspaceOverview>(
          qk.workspaceOverview(config, wsId),
          (prev) => {
            if (!prev) return prev;
            const removed = prev.kbs.find((item) => item.id === kb.id);
            if (!removed) return prev;
            const nextKbs = prev.kbs.filter((item) => item.id !== kb.id);
            return {
              ...prev,
              kbs: nextKbs,
              summary: {
                ...prev.summary,
                kbCount: nextKbs.length,
                totalSources: Math.max(
                  0,
                  prev.summary.totalSources - removed.stats.sourceCount,
                ),
                totalPages: Math.max(
                  0,
                  prev.summary.totalPages - removed.stats.pageCount,
                ),
                totalClaimIssues: Math.max(
                  0,
                  prev.summary.totalClaimIssues - removed.stats.claimIssueCount,
                ),
              },
            };
          },
        );
      }
      onNotify(`已删除知识库「${kb.name}」`, "info");
      await onKbsChanged();
    }, "删除知识库失败");

  const navSpecs: Array<[boolean, KbSubView, L.LucideIcon]> = [
    [true, "search", L.Search],
    [true, "requests", L.MessageCircleQuestion],
    [true, "ask", L.MessageSquareText],
    [true, "integrations", L.PlugZap],
    [canSyncRead, "sync", L.Cable],
    [canKbRead, "sources", L.Database],
    [canKbRead, "jobs", L.Hammer],
    [hasPermission("kb:update"), "settings", L.Settings],
  ];

  const renderMenu = (kb: T.KbWithStats) => (
    <DM.DropdownMenu>
      <DM.DropdownMenuTrigger
        aria-label={`更多操作 ${kb.name}`}
        className="size-7 rounded-[6px] text-muted-foreground hover:bg-surface-hover hover:text-foreground data-open:bg-surface-hover data-open:text-foreground"
      >
        <L.MoreHorizontal size={15} aria-hidden />
      </DM.DropdownMenuTrigger>
      <DM.DropdownMenuContent className="w-48">
        <DM.DropdownMenuItem onSelect={() => togglePin(kb.id)}>
          {pinned.has(kb.id) ? (
            <L.PinOff size={14} aria-hidden />
          ) : (
            <L.Pin size={14} aria-hidden />
          )}
          {pinned.has(kb.id) ? "取消置顶" : "在本机置顶"}
        </DM.DropdownMenuItem>
        <DM.DropdownMenuSeparator />
        {navSpecs.map(([show, v, Icon]) =>
          show ? (
            <DM.DropdownMenuItem key={v} onSelect={() => onEnterKb(kb.id, v)}>
              <Icon size={13} aria-hidden />
              {KB_VIEW_LABELS[v]}
            </DM.DropdownMenuItem>
          ) : null,
        )}
        <DM.DropdownMenuItem onSelect={() => void onExport(kb)}>
          <L.Download size={13} aria-hidden />
          导出知识包
        </DM.DropdownMenuItem>
        {canDelete && (
          <>
            <DM.DropdownMenuSeparator />
            <DM.DropdownMenuItem destructive onSelect={() => setDelTarget(kb)}>
              <L.Trash2 size={13} aria-hidden />
              删除知识库
            </DM.DropdownMenuItem>
          </>
        )}
      </DM.DropdownMenuContent>
    </DM.DropdownMenu>
  );

  const list = viewMode === "list" || Boolean(query);
  let body: React.ReactNode;
  if (!canWsRead)
    body = (
      <P.PageState
        className="min-h-[220px]"
        icon={<L.Shield size={20} />}
        title="当前凭据不含工作区概览权限"
        description={
          canSyncRead
            ? "当前凭据仅包含同步相关权限，可查看上方自动同步接入记录，或直接打开目标知识库的同步连接视图。"
            : "当前凭据缺少 workspace:read 权限，无法查看工作区知识库列表。"
        }
      />
    );
  else if (!overview && loading)
    body = (
      <P.PageLoading
        variant={p.queue ? "list" : "cards"}
        label={p.queue ? "正在加载工作区待办" : "正在加载知识库"}
      />
    );
  else if (!overview)
    body = (
      <P.PageState
        icon={overviewForbidden ? <L.Shield size={20} /> : undefined}
        title={
          overviewForbidden
            ? "没有权限查看此工作区的知识库"
            : "知识库列表加载失败"
        }
        description={
          overviewForbidden
            ? "当前账号没有该工作区的访问权限，请联系工作区管理员或切换工作区。"
            : "请检查网络后重试。"
        }
        retry={() => {
          if (overviewBlocked) {
            if (wsId) purgeQueryData(qk.workspaceOverview(config, wsId));
            void queryClient.invalidateQueries({
              queryKey: qk.workspaces(config),
            });
          }
          void refetchOverview();
        }}
      />
    );
  else if (kbs.length === 0)
    body = (
      <P.PageState
        className="min-h-[220px]"
        icon={<L.Library size={21} />}
        title="还没有知识库"
        description="点击右上角「接入新来源」或使用下方 CLI / MCP（kb_sync_provision）接入 GitHub、GitLab、飞书或网页站点，系统会自动建库、编译 Wiki 并生成业务场景。"
      >
        <Button
          variant="outline"
          size="sm"
          className="h-9 px-3.5 text-sm"
          onClick={p.onOpenAccess}
        >
          <L.PlugZap size={14} aria-hidden />
          查看 MCP 与 CLI 接入
        </Button>
      </P.PageState>
    );
  else if (!filtered.length)
    body = !query && (
      <div className="flex flex-col items-center gap-3 border-t border-border-subtle py-12 text-sm text-text-secondary">
        当前类型下没有知识库
        <Button
          variant="outline"
          size="sm"
          onClick={() => setModeFilter("all")}
        >
          查看所有类型
        </Button>
      </div>
    );
  else
    body = (
      <div
        className={cn(
          "@container",
          list
            ? "divide-y divide-border-subtle border-y border-border-subtle"
            : "grid grid-cols-[repeat(auto-fill,minmax(min(100%,292px),1fr))] gap-4",
        )}
      >
        {filtered.map((kb) => {
          const { pageCount, sourceCount, lastJobStatus, pendingSourceCount } =
            kb.stats;
          const active = canKbRead && ACTIVE.has(lastJobStatus ?? "");
          const target =
            active ||
            (canKbRead &&
              !pageCount &&
              (pendingSourceCount || lastJobStatus === "failed"))
              ? "jobs"
              : !pageCount && sourceCount
                ? "sources"
                : !pageCount && canSyncRead
                  ? "sync"
                  : "wiki";
          const action = active
            ? "查看进度"
            : target === "jobs"
              ? "查看编译"
              : target === "sync"
                ? "查看同步"
                : target === "sources"
                  ? "查看资料"
                  : pageCount
                    ? "阅读"
                    : "打开";
          const isPinned = pinned.has(kb.id);
          return (
            <article
              key={kb.id}
              className={cn(
                "group relative flex min-w-0 flex-col gap-3.5 focus-within:bg-surface-subtle/60",
                list
                  ? "px-3 py-3.5 transition-[background-color] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-hover/65 @min-[580px]:flex-row @min-[580px]:items-center"
                  : "okf-hover-lift rounded-[12px] bg-surface p-5 shadow-[var(--shadow-card)] focus-within:shadow-[var(--shadow-card-hover)]",
              )}
            >
              <div
                className={cn(
                  "flex min-w-0 items-start gap-3",
                  list && "flex-1",
                )}
              >
                <LibraryMark mode={kb.mode} size={list ? 36 : 40} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      title={kb.name}
                      className={cn(
                        "min-w-0 cursor-pointer truncate text-left text-[15px] leading-6 font-semibold tracking-normal text-foreground after:absolute after:inset-0 group-hover:text-accent-foreground focus-visible:after:outline-2 focus-visible:after:outline-ring",
                        list ? "after:rounded-[6px]" : "after:rounded-[12px]",
                      )}
                      onClick={() =>
                        onEnterKb(kb.id, pageCount ? "wiki" : target)
                      }
                    >
                      {kb.name}
                    </button>
                    {isPinned && (
                      <span
                        className="shrink-0 text-accent-foreground"
                        title="已置顶"
                      >
                        <L.Pin size={13} aria-label="已置顶" />
                      </span>
                    )}
                    {list && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {MODES[kb.mode]}
                      </span>
                    )}
                  </div>
                  {!list && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                      <span>{MODES[kb.mode]}</span>
                      <span className="max-[360px]:hidden" aria-hidden>
                        ·
                      </span>
                      <time
                        className="max-[360px]:hidden"
                        title={new Date(kb.updatedAt).toLocaleString()}
                        dateTime={kb.updatedAt}
                      >
                        {formatRelativeTime(kb.updatedAt)}更新
                      </time>
                    </div>
                  )}
                  {list && kb.description && (
                    <p
                      className="m-0 mt-0.5 min-w-0 line-clamp-2 wrap-anywhere text-[13px] text-text-secondary"
                      title={kb.description}
                    >
                      {kb.description}
                    </p>
                  )}
                  {list && (
                    <div className="mt-1.5 flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground">
                      <span>
                        {pageCount ? pageCount + " 篇文档" : "暂无文档"}
                      </span>
                      {!!sourceCount && <span>{sourceCount} 份资料</span>}
                      <time dateTime={kb.updatedAt}>
                        {formatRelativeTime(kb.updatedAt)}更新
                      </time>
                    </div>
                  )}
                </div>
                <div className="relative flex shrink-0 items-center gap-0.5">
                  {!!pageCount && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title="接入智能体"
                      aria-label={`接入智能体 ${kb.name}`}
                      className="okf-hover-reveal text-muted-foreground hover:text-foreground"
                      onClick={() => onEnterKb(kb.id, "integrations")}
                    >
                      <L.PlugZap size={15} aria-hidden />
                    </Button>
                  )}
                  {renderMenu(kb)}
                </div>
              </div>
              {!list && kb.description && (
                <p
                  className="m-0 min-w-0 line-clamp-2 wrap-anywhere text-[13.5px] leading-[1.6] text-text-secondary"
                  title={kb.description}
                >
                  {kb.description}
                </p>
              )}
              <div
                className={cn(
                  "relative flex flex-wrap items-center gap-2",
                  list
                    ? "justify-end @max-[579px]:ml-[48px]"
                    : "mt-auto justify-between border-t border-border-subtle pt-3",
                )}
              >
                <div
                  className={
                    list
                      ? "contents"
                      : "flex min-w-0 flex-1 flex-col items-start gap-0.5"
                  }
                >
                  {!list && (
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <L.BookOpen size={14} aria-hidden />
                        {pageCount ? pageCount + " 篇文档" : "暂无文档"}
                      </span>
                      {!!sourceCount && (
                        <button
                          type="button"
                          className="inline-flex min-h-7 cursor-pointer items-center gap-1 hover:text-accent-foreground hover:underline"
                          onClick={() => onEnterKb(kb.id, "sources")}
                        >
                          <L.Database size={13} aria-hidden />
                          {sourceCount} 份资料
                        </button>
                      )}
                    </div>
                  )}
                  {!!kb.stats.myRequestCount && (
                    <Button
                      size="xs"
                      variant="link"
                      aria-label={`${kb.name}，我的需求，${kb.stats.myAnsweredCount} / ${kb.stats.myRequestCount} 已回复`}
                      className="h-7 gap-1 px-0 tabular-nums text-accent-foreground"
                      onClick={() => p.onOpenMyRequests(kb.id)}
                    >
                      <L.MessageCircleQuestion size={13} aria-hidden />
                      我的需求 · {kb.stats.myAnsweredCount}/
                      {kb.stats.myRequestCount} 已回复
                    </Button>
                  )}
                </div>
                <Button
                  size="xs"
                  variant={list ? "outline" : "ghost"}
                  className={cn(
                    "h-7.5 text-[13px]",
                    list
                      ? "border-border px-3 text-foreground group-hover:border-accent-border group-hover:bg-accent group-hover:text-accent-foreground hover:border-accent-border hover:bg-accent hover:text-accent-foreground"
                      : "gap-1 px-2 text-accent-foreground group-hover:bg-accent hover:bg-accent hover:text-accent-foreground",
                  )}
                  onClick={() => onEnterKb(kb.id, target)}
                >
                  {active && (
                    <L.Loader2 size={13} className="animate-spin" aria-hidden />
                  )}
                  {action}
                  {!list && !active && <L.ArrowRight size={13} aria-hidden />}
                </Button>
              </div>
            </article>
          );
        })}
      </div>
    );

  if (p.queue) {
    const needle = p.query.trim().toLowerCase();
    const visible = tasks.filter((t) =>
      [t.kb.name, t.label, KB_VIEW_LABELS[t.view]].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
    const sections = [
      { title: "需要排查", items: visible.filter((t) => t.failed) },
      {
        title: "资料与编译",
        items: visible.filter((t) => !t.failed && t.view === "jobs"),
      },
      {
        title: "内容维护",
        items: visible.filter((t) => !t.failed && t.view !== "jobs"),
      },
    ];
    return (
      <P.PageShell>
        <P.PageHeader
          icon={<L.Inbox size={18} />}
          title="工作区待办"
          meta={workspace?.name}
          actions={
            <Button
              size="icon"
              variant="ghost"
              aria-label="刷新待办"
              disabled={loading}
              onClick={() => void handleManualRefresh()}
            >
              <L.RefreshCw
                className={loading ? "animate-spin" : ""}
                size={15}
              />
            </Button>
          }
        />
        {overview && (!!tasks.length || needle) && (
          <P.PageToolbar>
            <div
              className="text-[13px] tabular-nums text-muted-foreground"
              aria-live="polite"
            >
              <strong className="font-semibold text-foreground">
                {new Set(visible.map((t) => t.kb.id)).size} 个知识库
              </strong>{" "}
              · {visible.length} 组待办
            </div>
            <InputGroup className="h-9 w-[300px] bg-surface max-[620px]:w-full">
              <L.Search
                aria-hidden
                size={15}
                className="text-muted-foreground"
              />
              <Input
                value={p.query}
                onValueChange={(q) => p.onQueryChange(q)}
                aria-label="筛选工作区待办"
                placeholder="搜索知识库或待办事项"
              />
              <InputClear aria-label="清空待办筛选">
                <L.X size={14} />
              </InputClear>
            </InputGroup>
          </P.PageToolbar>
        )}
        {!overview ? (
          body
        ) : (
          <>
            <ScrollArea className="min-h-0 flex-1">
              <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-8 px-4 py-6 min-[860px]:px-6 max-[720px]:gap-6 max-[720px]:py-5">
                {!visible.length && (
                  <P.PageState
                    className="min-h-72"
                    icon={
                      needle ? (
                        <L.Search size={20} />
                      ) : (
                        <L.CheckCheck size={20} />
                      )
                    }
                    title={needle ? "没有匹配的待办" : "当前没有待办"}
                    description={
                      needle
                        ? "可以按库名、知识需求、提案或编译查找。"
                        : "待编译的资料、待审提案和需要回复的问题会显示在这里。"
                    }
                  >
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={
                        needle ? () => p.onQueryChange("") : p.onOpenLibrary
                      }
                    >
                      {needle ? "清空筛选" : "返回知识库"}
                    </Button>
                  </P.PageState>
                )}
                {sections
                  .filter((s) => s.items.length)
                  .map((s) => (
                    <section key={s.title}>
                      <h2 className="mb-2.5 flex items-center gap-2 text-[15px] font-semibold tracking-normal text-foreground">
                        {s.title}
                        <span className="rounded-[6px] bg-surface-muted px-1.5 py-0.5 text-[11.5px] font-medium tabular-nums text-text-secondary">
                          {s.items.length}
                        </span>
                      </h2>
                      <div className="divide-y divide-border-subtle border-y border-border-subtle">
                        {s.items.map(
                          ({ kb, view, icon: Icon, label, failed }) => (
                            <Button
                              key={kb.id + view}
                              variant="ghost"
                              className="group grid h-auto w-full grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_auto] items-center gap-x-5 gap-y-1.5 rounded-none px-3 py-3 text-left text-[13.5px] transition-[background-color] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-hover/65 active:scale-100 max-[620px]:grid-cols-[minmax(0,1fr)_auto] max-[620px]:gap-x-2"
                              onClick={() => onEnterKb(kb.id, view)}
                            >
                              <span
                                className={cn(
                                  "flex min-w-0 items-center gap-2.5 whitespace-normal font-medium tabular-nums",
                                  failed ? "text-err" : "text-foreground",
                                )}
                              >
                                <Icon
                                  aria-hidden
                                  size={15}
                                  className={cn(
                                    !failed && "text-muted-foreground",
                                  )}
                                />
                                {label}
                              </span>
                              <span className="flex min-w-0 items-center gap-2 text-[13px] font-normal text-text-secondary max-[620px]:col-start-1 max-[620px]:row-start-2 max-[620px]:pl-6">
                                <LibraryMark mode={kb.mode} size={18} />
                                <span className="truncate" title={kb.name}>
                                  {kb.name}
                                </span>
                              </span>
                              <span className="flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[12.5px] font-medium text-accent-foreground transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] group-hover:bg-accent max-[620px]:col-start-2 max-[620px]:row-span-2 max-[620px]:row-start-1">
                                {KB_VIEW_LABELS[view]}
                                <L.ArrowUpRight size={13} aria-hidden />
                              </span>
                            </Button>
                          ),
                        )}
                      </div>
                    </section>
                  ))}
              </div>
            </ScrollArea>
            {unavailable && (
              <div
                role="alert"
                className="flex shrink-0 items-center justify-between gap-3 border-t border-warn-border bg-warn-bg px-6 py-2 text-[13px] text-warn max-[720px]:px-4"
              >
                <span className="min-w-0">
                  待办刷新失败，上方保留上次的结果。
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  className="shrink-0 bg-surface"
                  onClick={() => void refetchOverview()}
                >
                  重试
                </Button>
              </div>
            )}
          </>
        )}
      </P.PageShell>
    );
  }

  const failedTaskCount = tasks.filter((t) => t.failed).length;
  const compileTaskCount = tasks.filter(
    (t) => !t.failed && t.view === "jobs",
  ).length;
  const reviewTaskCount = tasks.filter(
    (t) => !t.failed && t.view !== "jobs",
  ).length;
  const showResumeStrip = Boolean(resume && recent);
  const showActivityStrip = !query && (showResumeStrip || tasks.length > 0);
  const recentOperationsBlock =
    operations.length > 0 ? (
      <div className={cn(provisionOpen && "border-t border-border-subtle")}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 text-[12px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium text-text-secondary">
            最近接入运行
            <span className="rounded-[6px] bg-surface-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-text-secondary">
              {operations.length}
            </span>
          </span>
          {hasActiveProvision && (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-accent-foreground">
              <L.Loader2 size={12} className="animate-spin" aria-hidden />
              执行中 · 自动刷新
            </span>
          )}
        </div>
        <div className="divide-y divide-border-subtle border-t border-border-subtle bg-surface/80">
          {operations.map((op) => {
            const kb = kbById.get(op.kbId);
            const statusMeta = PROVISION_STATUS_META[op.status];
            const connectorLabel =
              CONNECTOR_LABELS[op.connectorType] ?? op.connectorType;
            const targetName = kb?.name ?? op.sourceIdentityKey;
            const canOpenWiki =
              canKbRead &&
              Boolean(op.kbId) &&
              (op.status === "completed" || op.status === "partial");
            const canOpenSync = !canKbRead && canSyncRead && Boolean(op.kbId);
            const canOpenJob =
              !canOpenWiki &&
              !canOpenSync &&
              canKbRead &&
              Boolean(op.kbId) &&
              Boolean(op.compileJobId);
            const clickable = canOpenWiki || canOpenSync || canOpenJob;
            const updatedAt = op.finishedAt ?? op.updatedAt ?? op.createdAt;
            const rowInner = (
              <div className="flex w-full min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 flex-col gap-1.5 @min-[860px]:flex-row @min-[860px]:items-center @min-[860px]:justify-between @min-[860px]:gap-4">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-[5px] border border-border bg-surface-subtle px-1.5 py-0.5 text-[11.5px] font-medium text-text-secondary">
                      {connectorLabel}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 truncate text-[13px] font-medium text-foreground",
                        clickable && "group-hover:text-accent-foreground",
                      )}
                      title={
                        kb
                          ? `${kb.name} (${op.sourceIdentityKey})`
                          : op.sourceIdentityKey
                      }
                    >
                      {targetName}
                    </span>
                    <span
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-1.5 py-0.5 text-[11.5px] font-medium",
                        statusMeta.className,
                      )}
                    >
                      {statusMeta.active && (
                        <L.Loader2
                          size={11}
                          className="animate-spin"
                          aria-hidden
                        />
                      )}
                      {statusMeta.label}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      {STAGE_LABELS.flatMap(([key, label]) => {
                        const stage = op.stages[key];
                        return stage ? ([[key, label, stage]] as const) : [];
                      }).map(([key, label, stage], index) => {
                        const meta = STAGE_STATUS_META[stage.status];
                        const StageIcon = meta.Icon;
                        const stageTip = [
                          `${label}：${meta.label}`,
                          stage.detail,
                          stage.error,
                        ]
                          .filter(Boolean)
                          .join(" · ");
                        return (
                          <span
                            key={key}
                            className="inline-flex items-center gap-1"
                          >
                            {index > 0 && (
                              <span
                                className="mr-0.5 text-border-strong"
                                aria-hidden
                              >
                                ·
                              </span>
                            )}
                            <span
                              title={stageTip}
                              className={cn(
                                "inline-flex items-center gap-1",
                                meta.textClass,
                              )}
                            >
                              <StageIcon
                                size={12}
                                className={
                                  meta.spin ? "animate-spin" : undefined
                                }
                                aria-hidden
                              />
                              {label}
                            </span>
                          </span>
                        );
                      })}
                    </span>
                    <span className="text-text-secondary">
                      {op.generatedDomainCount} 域 · {op.generatedScenarioCount}{" "}
                      场景 · {op.proposalCount} 提案
                    </span>
                    <time
                      className="text-muted-foreground"
                      dateTime={updatedAt}
                      title={new Date(updatedAt).toLocaleString()}
                    >
                      {formatRelativeTime(updatedAt)}
                    </time>
                    {clickable && (
                      <L.ArrowUpRight
                        size={13}
                        className="text-muted-foreground group-hover:text-accent-foreground"
                        aria-hidden
                      />
                    )}
                  </div>
                </div>
                {op.errorMessage && (
                  <p
                    className="m-0 truncate text-[12px] text-err"
                    title={op.errorMessage}
                  >
                    {op.errorMessage}
                  </p>
                )}
              </div>
            );
            return clickable ? (
              <button
                key={op.id}
                type="button"
                className="group flex w-full cursor-pointer px-5 py-2.5 text-left transition-[background-color] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-hover/65 focus-visible:bg-surface-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                onClick={() => {
                  const openTarget = () => {
                    if (canOpenWiki) onEnterKb(op.kbId, "wiki");
                    else if (canOpenSync) onEnterKb(op.kbId, "sync");
                    else if (op.compileJobId)
                      p.onOpenJob(op.kbId, op.compileJobId);
                  };
                  if (kb || !canKbRead) openTarget();
                  else void onKbsChanged().finally(openTarget);
                }}
              >
                {rowInner}
              </button>
            ) : (
              <div key={op.id} className="flex w-full px-5 py-2.5">
                {rowInner}
              </div>
            );
          })}
        </div>
      </div>
    ) : null;
  const latestAlertOp = activeOps[0] ?? hardFailedOps[0] ?? partialOps[0];
  const latestAlertTarget = latestAlertOp
    ? (kbById.get(latestAlertOp.kbId)?.name ?? latestAlertOp.sourceIdentityKey)
    : "";
  const liveStatusSummary = [
    activeOps.length > 0 && `${activeOps.length} 项接入执行中`,
    hardFailedOps.length > 0 && `${hardFailedOps.length} 项接入失败`,
    partialOps.length > 0 && `${partialOps.length} 项部分完成`,
  ]
    .filter(Boolean)
    .join(" · ");
  const provisionPanel = (
    <section
      ref={provisionPanelRef}
      id="workspace-provision-panel"
      aria-labelledby="auto-provision-heading"
      hidden={!provisionOpen}
      className={cn(
        "overflow-hidden rounded-[12px] ring-1 ring-inset",
        kbs.length === 0
          ? "bg-accent/25 ring-accent-border"
          : "bg-surface-subtle/60 ring-border-subtle",
      )}
    >
      <div className="px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2
              id="auto-provision-heading"
              className="flex items-center gap-2 text-[15px] leading-snug font-semibold tracking-normal text-foreground"
            >
              <L.Workflow
                size={15}
                className="shrink-0 text-accent-foreground"
                aria-hidden
              />
              外围自动同步接入
            </h2>
            <p className="m-0 mt-1 text-[13px] leading-relaxed text-text-secondary">
              支持 GitHub、GitLab、飞书与网页抓取（
              <code className="rounded-[5px] bg-surface px-1.5 py-0.5 font-mono text-[12px] text-foreground ring-1 ring-inset ring-border-subtle">
                web-crawl
              </code>
              ）通过 CLI 或 MCP（
              <code className="rounded-[5px] bg-surface px-1.5 py-0.5 font-mono text-[12px] text-foreground ring-1 ring-inset ring-border-subtle">
                kb_sync_provision
              </code>
              ）自动建库、编译 Wiki、生成业务场景草稿并触发可选评测。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="xs"
              className="h-8 gap-1.5 bg-surface px-2.5 text-[12.5px]"
              onClick={p.onOpenAccess}
            >
              <L.PlugZap
                size={13}
                className="text-muted-foreground"
                aria-hidden
              />
              MCP 与 CLI
              <L.ArrowUpRight
                size={13}
                className="text-muted-foreground"
                aria-hidden
              />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="收起接入新来源面板"
              className="text-muted-foreground hover:text-foreground"
              onClick={() => setProvisionOpen(false)}
            >
              <L.X size={14} aria-hidden />
            </Button>
          </div>
        </div>
        <div className="mt-3.5 divide-y divide-border-subtle overflow-hidden rounded-[10px] bg-surface shadow-[var(--shadow-card)]">
          {provisionCommands.map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center gap-3 px-3.5 py-2.5"
            >
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-medium text-text-secondary sm:w-[100px]">
                {item.id === "mcp" ? (
                  <L.PlugZap
                    size={12}
                    className="shrink-0 text-accent-foreground"
                    aria-hidden
                  />
                ) : (
                  <L.Terminal
                    size={12}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                )}
                {item.badge}
              </span>
              <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12.5px] leading-5 text-foreground select-all">
                {item.cmd}
              </code>
              <Button
                variant="ghost"
                size="xs"
                className="h-7 shrink-0 gap-1.5 px-2 text-[12px] text-text-secondary hover:text-foreground"
                aria-label={`复制 ${item.badge} 示例`}
                onClick={() =>
                  void onCopyProvisionCmd(item.id, item.cmd, item.copyLabel)
                }
              >
                {copiedCmd === item.id ? (
                  <L.Check size={13} className="text-ok" aria-hidden />
                ) : (
                  <L.Copy
                    size={13}
                    className="text-muted-foreground"
                    aria-hidden
                  />
                )}
                {copiedCmd === item.id ? "已复制" : "复制"}
              </Button>
            </div>
          ))}
        </div>
      </div>
      {provisionOpen && recentOperationsBlock}
    </section>
  );
  return (
    <P.PageShell>
      <P.PageHeader
        title={workspace?.name ?? "知识库"}
        meta={
          overview && (
            <div className="flex min-w-0 items-center gap-2.5 text-[13px] tabular-nums text-muted-foreground">
              <span className="truncate whitespace-nowrap">
                {overview.summary.kbCount} 个知识库 ·{" "}
                {overview.summary.totalPages} 篇文档
              </span>
              {hasPermission("member:manage") && (
                <>
                  <span aria-hidden className="text-border-strong">
                    ·
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-7 shrink-0 gap-1 px-1.5 whitespace-nowrap tabular-nums text-text-secondary hover:text-foreground"
                    onClick={p.onOpenMembers}
                  >
                    <L.Users size={13.5} aria-hidden />
                    {overview.summary.memberCount} 名成员
                  </Button>
                </>
              )}
            </div>
          )
        }
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              aria-expanded={provisionOpen}
              aria-controls="workspace-provision-panel"
              className={cn(
                "h-8 gap-1.5 border-border bg-surface px-2.5 text-[12.5px] font-medium text-foreground hover:border-[var(--border-hover)] hover:bg-surface-subtle",
                provisionOpen &&
                  "border-[var(--border-hover)] bg-surface-subtle",
              )}
              onClick={() => {
                const next = !provisionOpen;
                setProvisionOpen(next);
                if (next && kbs.length > 0) {
                  revealProvisionPanel();
                }
              }}
            >
              <L.PlugZap
                size={13.5}
                className="text-muted-foreground"
                aria-hidden
              />
              接入新来源
              {(hasActiveProvision || hasFailedProvision) && (
                <>
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 rounded-full",
                      hasActiveProvision
                        ? "bg-[var(--brand-blue)] motion-safe:animate-pulse"
                        : hasHardFailedProvision
                          ? "bg-[var(--err-dot)]"
                          : "bg-[var(--warn-dot)]",
                    )}
                  />
                  <span className="sr-only">
                    {hasActiveProvision
                      ? "（有接入任务执行中）"
                      : hasHardFailedProvision
                        ? "（有接入任务失败）"
                        : "（有接入任务部分完成）"}
                  </span>
                </>
              )}
              <L.ChevronDown
                size={13}
                className={cn(
                  "text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                  provisionOpen && "rotate-180",
                )}
                aria-hidden
              />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="刷新知识库列表"
              onClick={() => void handleManualRefresh()}
              disabled={loading}
            >
              <L.RefreshCw
                size={14}
                className={loading ? "animate-spin" : ""}
                aria-hidden
              />
            </Button>
          </>
        }
      />
      {!overview && canWsRead ? (
        body
      ) : (
        <ScrollArea className="@container min-h-0 flex-1 bg-surface">
          <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5 px-4 py-5 @min-[720px]:gap-6 @min-[720px]:px-8 @min-[720px]:py-6">
            {(kbs.length > 0 || Boolean(query)) && (
              <div className="mx-auto w-full max-w-[820px]">
                <InputGroup className="h-12 w-full min-w-0 gap-2.5 rounded-[12px] border border-[var(--border-control)] bg-surface pr-2 pl-4 shadow-[var(--shadow-card)] hover:border-[var(--border-hover)] focus-within:border-[var(--ring)] focus-within:shadow-[0_0_0_3px_rgba(37,99,235,0.10)]">
                  <L.Search
                    size={16}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    value={p.query}
                    onValueChange={(q) => p.onQueryChange(q)}
                    id="workspace-search"
                    enterKeyHint="search"
                    aria-label="搜索工作区内的知识库、文档与场景"
                    className="text-[14px] text-foreground placeholder:text-[var(--text-placeholder)]"
                    placeholder={
                      canKbRead
                        ? "搜索知识库、文档与场景，或输入问题直接问 AI…"
                        : "搜索知识库名称或描述…"
                    }
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") p.onQueryChange("");
                      if (e.key !== "Enter" || !query) return;
                      const hit = search?.hits[0];
                      if (filtered[0]) onEnterKb(filtered[0].id, "wiki");
                      else if (hit && !hit.page.startsWith("faq/"))
                        openSearchHit(hit);
                      else if (hit) {
                        firstFaq.current?.focus();
                        firstFaq.current?.click();
                      }
                    }}
                  />
                  <InputClear aria-label="清空搜索">
                    <L.X size={14} aria-hidden />
                  </InputClear>
                  {!query && (
                    <kbd
                      aria-hidden
                      className="hidden shrink-0 items-center rounded-[5px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground md:inline-flex"
                    >
                      {/Mac|iPhone|iPad/.test(navigator.platform)
                        ? "⌘ K"
                        : "Ctrl K"}
                    </kbd>
                  )}
                  {canKbRead && (
                    <>
                      <span
                        aria-hidden
                        className="hidden h-5 w-px shrink-0 bg-border-subtle sm:inline-block"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-8 shrink-0 gap-1.5 rounded-[8px] bg-accent/80 px-2.5 text-[12.5px] font-medium text-accent-foreground hover:bg-accent hover:text-accent-foreground"
                        onClick={() =>
                          query
                            ? openAskDrawer({ prompt: query })
                            : openAskDrawer()
                        }
                      >
                        <L.Sparkles
                          size={13.5}
                          className="text-[var(--brand-blue)]"
                          aria-hidden
                        />
                        问 AI
                      </Button>
                    </>
                  )}
                </InputGroup>
              </div>
            )}
            {showActivityStrip && (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[10px] border border-border-subtle bg-surface-subtle/60 px-3.5 py-2 text-[13px]">
                {showResumeStrip && resume && recent && (
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <L.History
                      size={14}
                      className="shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <span className="shrink-0 text-[12.5px] text-muted-foreground">
                      继续阅读
                    </span>
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
                    <Button
                      variant="link"
                      size="xs"
                      title={`${resume.name} / ${recent.title}`}
                      className="h-7 min-w-0 max-w-full justify-start gap-1.5 px-0 text-[13px] font-medium text-foreground no-underline hover:text-accent-foreground hover:underline"
                      onClick={() => p.onOpenPage(recent.kbId, recent.page)}
                    >
                      <span className="truncate font-normal text-text-secondary max-[540px]:hidden">
                        {resume.name} /
                      </span>
                      <span className="truncate">{recent.title}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
                      aria-label="清除本次阅读记录"
                      onClick={p.onClearLastRead}
                    >
                      <L.X size={12.5} aria-hidden />
                    </Button>
                  </div>
                )}
                {showResumeStrip && tasks.length > 0 && (
                  <span
                    aria-hidden
                    className="hidden h-4 w-px shrink-0 bg-border @min-[760px]:inline-block"
                  />
                )}
                {tasks.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {failedTaskCount > 0 && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-7 gap-1 rounded-[6px] border border-err-border bg-err-bg px-2 text-[12px] font-medium tabular-nums text-err hover:bg-err-bg/80 hover:text-err"
                        onClick={p.onOpenTasks}
                      >
                        <L.CircleAlert size={12.5} aria-hidden />
                        需要排查 {failedTaskCount}
                      </Button>
                    )}
                    {compileTaskCount > 0 && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-7 gap-1 rounded-[6px] border border-border bg-surface px-2 text-[12px] font-medium tabular-nums text-foreground hover:bg-surface-hover"
                        onClick={p.onOpenTasks}
                      >
                        <L.Hammer
                          size={12.5}
                          className="text-muted-foreground"
                          aria-hidden
                        />
                        待编译 {compileTaskCount}
                      </Button>
                    )}
                    {reviewTaskCount > 0 && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-7 gap-1 rounded-[6px] border border-border bg-surface px-2 text-[12px] font-medium tabular-nums text-foreground hover:bg-surface-hover"
                        onClick={p.onOpenTasks}
                      >
                        <L.Inbox
                          size={12.5}
                          className="text-muted-foreground"
                          aria-hidden
                        />
                        待维护 {reviewTaskCount}
                      </Button>
                    )}
                    <Button
                      variant="link"
                      size="xs"
                      className="h-7 gap-1 px-1.5 text-[12px] tabular-nums text-accent-foreground no-underline hover:underline"
                      onClick={p.onOpenTasks}
                    >
                      查看待办
                      <L.ArrowUpRight size={12.5} aria-hidden />
                    </Button>
                  </div>
                )}
              </div>
            )}
            {!query &&
              !provisionOpen &&
              canWsRead &&
              highlightedOps.length > 0 && (
                <div
                  role="status"
                  aria-live="polite"
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3.5 py-2 text-[12.5px]",
                    hasActiveProvision
                      ? "border-accent-border bg-accent/45 text-accent-foreground"
                      : hasHardFailedProvision
                        ? "border-err-border bg-err-bg/70 text-err"
                        : "border-warn-border bg-warn-bg/70 text-warn",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {hasActiveProvision ? (
                      <L.Loader2
                        size={13.5}
                        className="shrink-0 animate-spin"
                        aria-hidden
                      />
                    ) : hasHardFailedProvision ? (
                      <L.CircleAlert
                        size={13.5}
                        className="shrink-0"
                        aria-hidden
                      />
                    ) : (
                      <L.AlertTriangle
                        size={13.5}
                        className="shrink-0"
                        aria-hidden
                      />
                    )}
                    <span className="truncate tabular-nums">
                      <span className="font-medium">{liveStatusSummary}</span>
                      {latestAlertTarget && (
                        <span className="opacity-85">
                          {" "}
                          · {latestAlertTarget}
                        </span>
                      )}
                      {latestAlertOp?.errorMessage && !hasActiveProvision && (
                        <span className="opacity-80 max-[640px]:hidden">
                          {" "}
                          — {latestAlertOp.errorMessage}
                        </span>
                      )}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-7 shrink-0 gap-1 px-2 text-[12px] text-current hover:bg-surface/65 hover:text-current"
                    onClick={() => {
                      setProvisionOpen(true);
                      revealProvisionPanel();
                    }}
                  >
                    查看接入状态
                    <L.ChevronDown size={13} aria-hidden />
                  </Button>
                </div>
              )}
            {(!canWsRead || kbs.length === 0) && provisionPanel}
            {!query &&
              !provisionOpen &&
              !canWsRead &&
              canSyncRead &&
              operations.length > 0 && (
                <section
                  aria-label="最近接入运行"
                  className="overflow-hidden rounded-[12px] bg-surface-subtle/60 ring-1 ring-inset ring-border-subtle"
                >
                  {recentOperationsBlock}
                </section>
              )}
            {(!query || filtered.length > 0) && (
              <section className="min-w-0 flex-1">
                {kbs.length > 0 && (
                  <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2.5">
                      <h2 className="text-[15px] font-semibold tracking-normal text-foreground">
                        {query ? "匹配的知识库" : "知识库"}
                      </h2>
                      <span className="text-[13px] tabular-nums text-muted-foreground">
                        {filtered.length} 个
                        {!query && overview && (
                          <span className="max-[520px]:hidden">
                            {" "}
                            ·{" "}
                            {filtered.reduce(
                              (n, kb) => n + kb.stats.pageCount,
                              0,
                            )}{" "}
                            篇文档
                          </span>
                        )}
                      </span>
                    </div>
                    {!query && (
                      <div className="flex items-center gap-2">
                        <Sel.Select
                          items={FILTERS}
                          value={modeFilter}
                          onValueChange={(v) =>
                            (v === "all" ||
                              v === "hybrid" ||
                              v === "docs" ||
                              v === "code") &&
                            setModeFilter(v)
                          }
                        >
                          <Sel.SelectTrigger
                            aria-label="按知识库类型筛选"
                            className="h-8 w-[104px] bg-surface text-[12.5px]"
                          >
                            <Sel.SelectValue />
                          </Sel.SelectTrigger>
                          <Sel.SelectContent>
                            {FILTERS.map((i) => (
                              <Sel.SelectItem key={i.value} value={i.value}>
                                {i.label}
                              </Sel.SelectItem>
                            ))}
                          </Sel.SelectContent>
                        </Sel.Select>
                        <SC.SegmentedControl
                          aria-label="切换列表或卡片展示"
                          value={viewMode}
                          onValueChange={(v) =>
                            (v === "list" || v === "grid") && setViewMode(v)
                          }
                        >
                          <SC.SegmentedControlItem
                            value="grid"
                            aria-label="卡片"
                            className="h-7 px-2"
                            title="卡片视图"
                          >
                            <L.LayoutGrid size={13} aria-hidden />
                          </SC.SegmentedControlItem>
                          <SC.SegmentedControlItem
                            value="list"
                            aria-label="列表"
                            className="h-7 px-2"
                            title="列表视图"
                          >
                            <L.List size={13} aria-hidden />
                          </SC.SegmentedControlItem>
                        </SC.SegmentedControl>
                      </div>
                    )}
                  </div>
                )}
                {body}
              </section>
            )}
            {canWsRead && kbs.length > 0 && provisionPanel}
            {query && canKbRead && (
              <section
                aria-live="polite"
                className="min-w-0 [&_mark]:rounded-[4px] [&_mark]:bg-accent [&_mark]:px-0.5 [&_mark]:font-medium [&_mark]:text-accent-foreground"
              >
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold tracking-normal text-foreground">
                    文档结果
                  </h2>
                  {!!search?.hits.length && (
                    <span className="text-[13px] tabular-nums text-muted-foreground">
                      按相关度显示 {search.hits.length} 条
                    </span>
                  )}
                  <div className="ml-auto">
                    <SearchTrustPicker
                      value={p.trust}
                      onChange={(trust) => p.onQueryChange(query, trust)}
                    />
                  </div>
                </div>
                <SearchTrustHint value={p.trust} />
                {!search ? (
                  <Skeleton className="h-12" />
                ) : search.error ? (
                  <P.PageState
                    title="暂时无法检索文档"
                    description="请检查网络连接后重试。"
                    retry={retry}
                  />
                ) : !search.hits.length ? (
                  <div className="flex flex-wrap items-center gap-3 py-4 text-sm text-muted-foreground">
                    <span>未找到相关文档，可缩短关键词或换用同义词。</span>
                    {!!kbs.length && (
                      <KnowledgeRequestButton
                        config={config}
                        kbs={kbs}
                        initial={p.query}
                        onNotify={onNotify}
                        onCreated={p.onOpenMyRequests}
                      />
                    )}
                    <Button
                      size="xs"
                      variant="link"
                      onClick={() => p.onQueryChange("")}
                    >
                      清空搜索
                    </Button>
                  </div>
                ) : (
                  <div className="divide-y divide-border-subtle border-y border-border-subtle">
                    {search.hits.map((hit, i) => {
                      const route = wsId
                        ? resolveWorkspaceHitRoute(wsId, hit)
                        : null;
                      const isScenario =
                        route?.section === "kb" && route.kbView === "scenarios";
                      return hit.page.startsWith("faq/") ? (
                        <details
                          className="py-3.5 text-sm"
                          key={hit.kbId + hit.page}
                        >
                          <summary
                            ref={i === 0 ? firstFaq : undefined}
                            className="cursor-pointer font-medium text-accent-foreground"
                          >
                            {hit.kbName} · 常见问题 · {hit.title}
                          </summary>
                          <p className="mt-2 whitespace-pre-wrap leading-relaxed text-text-secondary">
                            {hit.content}
                          </p>
                          {hit.sources?.[0] && (
                            <Button
                              variant="link"
                              size="xs"
                              className="px-0"
                              onClick={() =>
                                p.onOpenPage(hit.kbId, hit.sources![0], "")
                              }
                            >
                              查看依据
                            </Button>
                          )}
                        </details>
                      ) : (
                        <Button
                          variant="ghost"
                          key={[hit.kbId, hit.page, hit.section].join("/")}
                          onClick={() => openSearchHit(hit)}
                          className="h-auto w-full flex-col items-stretch gap-1.5 rounded-none px-2.5 py-3.5 text-left whitespace-normal transition-[background-color] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-hover/65 active:scale-100"
                        >
                          <span
                            className="flex items-center gap-2 truncate text-xs font-normal text-muted-foreground"
                            title={`${hit.kbName ?? kbs.find((kb) => kb.id === hit.kbId)?.name ?? ""} / ${hit.page}`}
                          >
                            <span className="truncate">
                              {hit.kbName ??
                                kbs.find((kb) => kb.id === hit.kbId)?.name}{" "}
                              / {hit.page}
                            </span>
                            {isScenario && (
                              <span className="shrink-0 rounded-[5px] border border-accent-border bg-accent px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground">
                                业务场景
                              </span>
                            )}
                          </span>
                          <span className="line-clamp-2 wrap-anywhere text-[14.5px] font-semibold text-accent-foreground">
                            {hit.title}
                            {hit.heading &&
                              hit.heading !== hit.title &&
                              " · " + hit.heading}
                          </span>
                          <span className="line-clamp-2 text-[13px] leading-relaxed font-normal text-text-secondary">
                            {hit.isStale && (
                              <span className="mr-2 font-medium text-warn">
                                需要重新核验
                              </span>
                            )}
                            {hit.status === "deprecated" && (
                              <span className="mr-2 font-medium text-warn">
                                已弃用
                              </span>
                            )}
                            {highlight(sanitizePlain(hit.content), query)}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        </ScrollArea>
      )}
      {unavailable && overview && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-t border-warn-border bg-warn-bg px-6 py-2 text-[13px] text-warn max-[720px]:px-4"
        >
          <span className="min-w-0">刷新失败，当前显示上次加载的数据。</span>
          <Button
            size="xs"
            variant="outline"
            className="shrink-0 bg-surface"
            onClick={() => void refetchOverview()}
          >
            重试
          </Button>
        </div>
      )}
      <AD.AlertDialog
        open={delTarget !== null}
        onOpenChange={(o) => !o && setDelTarget(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>
            删除知识库「{delTarget?.name ?? ""}」？
          </AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            此操作将永久删除「{delTarget?.name ?? ""}
            」内的全部文档、已接入资料与历史版本，无法恢复。
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose>取消</AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久删除知识库 ${delTarget?.name ?? ""}`}
              onClick={() => {
                const t = delTarget;
                setDelTarget(null);
                if (t) void onDelete(t);
              }}
            >
              确认永久删除
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </P.PageShell>
  );
}
