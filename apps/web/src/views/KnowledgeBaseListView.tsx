import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  SearchTrustHint,
  SearchTrustPicker,
} from "@/components/SearchTrustPicker";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import * as P from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import * as Dlg from "@/components/ui/dialog";
import * as DM from "@/components/ui/dropdown-menu";
import * as F from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as SC from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { LibraryMark } from "@/components/BrandEmblem";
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
import { cn, formatShortcut } from "@/lib/utils";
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
    label: "更新中",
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
  ["compile", "更新"],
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
const MODE_OPTIONS = (["hybrid", "docs", "code"] as const).map((value) => ({
  value,
  label: MODES[value],
}));
const MODE_CARDS = [
  { value: "hybrid", title: "混合库", subtitle: "文档与源码" },
  { value: "docs", title: "文档库", subtitle: "团队与业务文档" },
  { value: "code", title: "代码库", subtitle: "代码仓与接口" },
] as const;
const FILTERS: Array<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "全部类型" },
  ...MODE_OPTIONS,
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
          label: "更新失败，查看原因",
          icon: L.CircleAlert,
          failed: true,
        });
      else if (s.pendingSourceCount)
        rows.push({
          kb,
          view: "jobs",
          label: s.pendingSourceCount + " 份资料待更新",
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
  const { user, principal } = useAuth();
  const { hasPermission } = usePermissions(workspace?.id);
  const canCreateKb = Boolean(workspace && hasPermission("kb:create"));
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
  const query = p.queue ? "" : p.query.trim();
  const firstFaq = useRef<HTMLElement>(null);
  const modeRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hadActiveProvision = useRef(false);
  const hadActiveJobs = useRef(false);
  const prevKbKey = useRef<string | null>(null);
  const { search, retry } = useWorkspaceSearch(
    config,
    workspace?.id,
    canKbRead ? query : "",
    p.trust,
  );
  const [opsOpen, setOpsOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createMode, setCreateMode] = useState<T.KnowledgeBaseMode>("hybrid");
  const [createDescription, setCreateDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all");
  const [viewMode, setViewMode] = useState<ViewMode>(loadView);
  const [delTarget, setDelTarget] = useState<T.KbWithStats | null>(null);
  const lastDeleteTargetRef = useRef<T.KbWithStats | null>(null);
  if (delTarget !== null) {
    lastDeleteTargetRef.current = delTarget;
  }
  const displayDelTarget = delTarget ?? lastDeleteTargetRef.current;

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
    setOpsOpen(false);
  }, [wsId]);

  const openCreateDialog = () => {
    setCreateName("");
    setCreateMode("hybrid");
    setCreateDescription("");
    setCreateError(null);
    setCreateOpen(true);
  };

  const onCreateKb = async () => {
    if (!workspace || creating) return;
    const trimmedName = createName.trim();
    if (!trimmedName) {
      setCreateError("请输入知识库名称");
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const kb = await api.createKb(config, workspace.id, {
        name: trimmedName,
        description: createDescription.trim() || undefined,
        mode: createMode,
      });
      await onKbsChanged();
      onNotify("已创建知识库", "success");
      setCreateOpen(false);
      onEnterKb(kb.id, "wiki");
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "创建知识库失败");
    } finally {
      setCreating(false);
    }
  };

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

  const renderMenu = (kb: T.KbWithStats) => (
    <DM.DropdownMenu>
      <DM.DropdownMenuTrigger
        aria-label={`更多操作 ${kb.name}`}
        className="okf-hover-reveal relative z-10 size-7 rounded-[6px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground data-open:bg-surface-hover data-open:text-foreground data-open:opacity-100!"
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
        {!!kb.stats.pageCount && (
          <DM.DropdownMenuItem
            onSelect={() => onEnterKb(kb.id, "integrations")}
          >
            <L.PlugZap size={13} aria-hidden />
            接入智能体
          </DM.DropdownMenuItem>
        )}
        <DM.DropdownMenuSeparator />
        {hasPermission("kb:update") && (
          <DM.DropdownMenuItem onSelect={() => onEnterKb(kb.id, "settings")}>
            <L.Settings size={13} aria-hidden />
            知识库设置
          </DM.DropdownMenuItem>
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
        className="min-h-[320px]"
        icon={<L.Library size={18} />}
        title="还没有知识库"
        description="创建你的第一个知识库，开始沉淀文档、业务场景与常见问题。"
      >
        {canCreateKb && (
          <Button size="sm" onClick={openCreateDialog}>
            <L.Plus size={14} aria-hidden />
            新建知识库
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="gap-1 text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
          onClick={p.onOpenAccess}
        >
          开发者集成（API / CLI）
          <L.ArrowUpRight size={13.5} aria-hidden />
        </Button>
      </P.PageState>
    );
  else if (!filtered.length)
    body = !query && (
      <div className="flex flex-col items-center gap-3 border-t border-border-subtle py-12 text-[13px] text-text-secondary">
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
        className={
          list
            ? "divide-y divide-border-subtle border-y border-border-subtle"
            : "grid grid-cols-[repeat(auto-fill,minmax(min(100%,292px),1fr))] gap-4"
        }
      >
        {filtered.map((kb) => {
          const { pageCount, sourceCount, lastJobStatus } = kb.stats;
          const active = canKbRead && ACTIVE.has(lastJobStatus ?? "");
          const failedJob =
            canKbRead && !pageCount && lastJobStatus === "failed";
          const target: KbSubView = active || failedJob ? "jobs" : "wiki";
          const isPinned = pinned.has(kb.id);
          const statusDot = active ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-foreground">
              <span
                aria-hidden
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-[var(--brand-blue)] motion-reduce:animate-none"
              />
              更新中
            </span>
          ) : failedJob ? (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-err">
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-err-dot"
              />
              更新失败
            </span>
          ) : null;
          const metaItems = (
            <>
              {statusDot}
              {statusDot && <span aria-hidden>·</span>}
              <span>{MODES[kb.mode]}</span>
              <span aria-hidden>·</span>
              <span>{pageCount ? `${pageCount} 文档` : "暂无文档"}</span>
              {!!sourceCount && (
                <>
                  <span aria-hidden>·</span>
                  <button
                    type="button"
                    className="relative z-10 cursor-pointer tabular-nums transition-[color] duration-[120ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                    onClick={() => onEnterKb(kb.id, "sources")}
                  >
                    {sourceCount} 资料
                  </button>
                </>
              )}
              <span aria-hidden>·</span>
              <time
                title={new Date(kb.updatedAt).toLocaleString()}
                dateTime={kb.updatedAt}
              >
                {formatRelativeTime(kb.updatedAt)}
              </time>
            </>
          );
          if (list)
            return (
              <article
                key={kb.id}
                className="group relative flex min-w-0 items-center gap-4 px-2 py-3.5 transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle focus-within:bg-surface-subtle"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <LibraryMark mode={kb.mode} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        title={kb.name}
                        className="min-w-0 cursor-pointer truncate text-left text-[15px] leading-6 font-semibold tracking-[-0.015em] text-foreground after:absolute after:inset-0 after:rounded-[6px] focus-visible:after:outline-2 focus-visible:after:outline-solid focus-visible:after:outline-ring"
                        onClick={() =>
                          onEnterKb(kb.id, pageCount ? "wiki" : target)
                        }
                      >
                        {kb.name}
                      </button>
                      {isPinned && (
                        <span
                          className="shrink-0 text-muted-foreground"
                          title="已置顶"
                        >
                          <L.Pin size={12.5} aria-label="已置顶" />
                        </span>
                      )}
                    </div>
                    {kb.description && (
                      <p
                        className="m-0 min-w-0 line-clamp-1 wrap-anywhere text-[13px] text-muted-foreground"
                        title={kb.description}
                      >
                        {kb.description}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] tabular-nums text-muted-foreground">
                  {metaItems}
                  {!!kb.stats.myRequestCount && (
                    <Button
                      size="xs"
                      variant="link"
                      aria-label={`${kb.name}，我的需求，${kb.stats.myAnsweredCount} / ${kb.stats.myRequestCount} 已回复`}
                      className="relative z-10 h-6 gap-1 px-1 text-[12px] tabular-nums text-foreground"
                      onClick={() => p.onOpenMyRequests(kb.id)}
                    >
                      需求 {kb.stats.myAnsweredCount}/{kb.stats.myRequestCount}
                    </Button>
                  )}
                  <L.ArrowUpRight
                    size={14}
                    aria-hidden
                    className="ml-1 shrink-0 text-muted-foreground/70 transition-[transform,translate,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                  />
                  {renderMenu(kb)}
                </div>
              </article>
            );
          return (
            <article
              key={kb.id}
              className="group relative flex min-h-[156px] min-w-0 flex-col rounded-[12px] border border-border-subtle bg-surface p-5 shadow-[var(--shadow-card)] transition-[border-color,box-shadow,transform,translate] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-[1px] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[var(--shadow-card-hover)] focus-within:border-border-strong focus-within:shadow-[var(--shadow-card-hover)]"
            >
              <div className="flex min-w-0 items-center justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <LibraryMark mode={kb.mode} size={30} />
                  <button
                    type="button"
                    title={kb.name}
                    className="min-w-0 cursor-pointer truncate text-left text-[15px] leading-snug font-semibold tracking-[-0.015em] text-foreground after:absolute after:inset-0 after:rounded-[12px] focus-visible:after:outline-2 focus-visible:after:outline-solid focus-visible:after:outline-ring"
                    onClick={() =>
                      onEnterKb(kb.id, pageCount ? "wiki" : target)
                    }
                  >
                    {kb.name}
                  </button>
                  {isPinned && (
                    <span
                      className="shrink-0 text-muted-foreground"
                      title="已置顶"
                    >
                      <L.Pin size={12.5} aria-label="已置顶" />
                    </span>
                  )}
                </div>
                {renderMenu(kb)}
              </div>
              {kb.description && (
                <p
                  className="m-0 mt-3 min-w-0 line-clamp-2 wrap-anywhere text-[13px] leading-relaxed text-muted-foreground"
                  title={kb.description}
                >
                  {kb.description}
                </p>
              )}
              <div className="mt-auto flex flex-col gap-1.5 pt-5">
                {!!kb.stats.myRequestCount && (
                  <Button
                    size="xs"
                    variant="link"
                    aria-label={`${kb.name}，我的需求，${kb.stats.myAnsweredCount} / ${kb.stats.myRequestCount} 已回复`}
                    className="relative z-10 h-6 w-fit gap-1 px-0 text-[12px] tabular-nums text-foreground"
                    onClick={() => p.onOpenMyRequests(kb.id)}
                  >
                    <L.MessageCircleQuestion size={12.5} aria-hidden />
                    我的需求 · {kb.stats.myAnsweredCount}/
                    {kb.stats.myRequestCount} 已回复
                  </Button>
                )}
                <div className="flex min-w-0 items-center justify-between gap-2 text-[12px] tabular-nums text-muted-foreground">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    {metaItems}
                  </div>
                  <L.ArrowUpRight
                    size={14}
                    aria-hidden
                    className="shrink-0 text-muted-foreground/70 transition-[transform,translate,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                  />
                </div>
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
        title: "资料与更新",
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
          meta={
            overview && visible.length > 0 ? (
              <span
                className="truncate whitespace-nowrap text-[13px] tabular-nums text-muted-foreground"
                aria-live="polite"
              >
                {workspace?.name ? `${workspace.name} · ` : ""}
                {new Set(visible.map((t) => t.kb.id)).size} 个知识库 ·{" "}
                {visible.length} 组待办
              </span>
            ) : (
              workspace?.name
            )
          }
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
        {overview && (tasks.length > 5 || Boolean(needle)) && (
          <P.PageToolbar>
            <InputGroup className="h-8 w-[240px] bg-surface">
              <L.Search
                aria-hidden
                size={14}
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
            <div
              className="text-[13px] tabular-nums text-muted-foreground"
              aria-live="polite"
            >
              <strong className="font-semibold text-foreground">
                {new Set(visible.map((t) => t.kb.id)).size} 个知识库
              </strong>{" "}
              · {visible.length} 组待办
            </div>
          </P.PageToolbar>
        )}
        {!overview ? (
          body
        ) : (
          <>
            <ScrollArea className="min-h-0 flex-1 bg-surface">
              <div className="mx-auto flex w-full max-w-[820px] flex-col gap-7 px-6 py-6">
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
                        ? "可以按库名、知识需求、提案或更新记录查找。"
                        : "待更新的资料、待审提案和需要回复的问题会显示在这里。"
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
                      <h2 className="mb-2 flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
                        <span>{s.title}</span>
                        <span className="tabular-nums text-muted-foreground/75">
                          {s.items.length}
                        </span>
                      </h2>
                      <div className="divide-y divide-border-subtle border-y border-border-subtle">
                        {s.items.map(({ kb, view, label, failed }) => (
                          <Button
                            key={kb.id + view}
                            variant="ghost"
                            className="group grid h-auto w-full grid-cols-[minmax(0,1fr)_minmax(0,0.65fr)_auto] items-center gap-x-5 gap-y-1 rounded-none px-2 py-3.5 text-left text-[13px] transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle active:scale-100"
                            onClick={() => onEnterKb(kb.id, view)}
                          >
                            <span className="flex min-w-0 items-center gap-2.5 whitespace-normal font-medium tabular-nums text-foreground">
                              <span
                                aria-hidden
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  failed
                                    ? "bg-err-dot"
                                    : view === "jobs"
                                      ? "bg-[var(--brand-blue)]"
                                      : "bg-warn-dot",
                                )}
                              />
                              <span className="min-w-0">{label}</span>
                            </span>
                            <span
                              className="min-w-0 truncate text-[13px] font-normal text-muted-foreground"
                              title={kb.name}
                            >
                              {kb.name}
                            </span>
                            <span className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground">
                              {KB_VIEW_LABELS[view]}
                              <L.ArrowUpRight
                                size={13.5}
                                aria-hidden
                                className="transition-[transform,translate,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5"
                              />
                            </span>
                          </Button>
                        ))}
                      </div>
                    </section>
                  ))}
              </div>
            </ScrollArea>
            {unavailable && (
              <div
                role="alert"
                className="flex shrink-0 items-center justify-between gap-3 border-t border-warn-border bg-warn-bg px-6 py-2 text-[13px] text-warn"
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
  const taskBreakdown = [
    failedTaskCount > 0 && `${failedTaskCount} 项需排查`,
    compileTaskCount > 0 && `${compileTaskCount} 项待更新`,
    reviewTaskCount > 0 && `${reviewTaskCount} 项待维护`,
  ]
    .filter(Boolean)
    .join(" · ");
  const taskPillLabel =
    failedTaskCount > 0
      ? `${failedTaskCount} 项需排查`
      : tasks.length === compileTaskCount
        ? `待更新 ${compileTaskCount}`
        : `${tasks.length} 项待办`;
  const recentOperationsBlock =
    operations.length > 0 ? (
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 text-[12px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-medium text-text-secondary">
            最近接入运行
            <span className="rounded-[6px] bg-surface-muted px-1.5 py-0.5 text-[12px] font-medium tabular-nums text-text-secondary">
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
                    <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-[5px] border border-border bg-surface-subtle px-1.5 py-0.5 text-[12px] font-medium text-text-secondary">
                      {connectorLabel}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 truncate text-[13px] font-medium text-foreground",
                        clickable &&
                          "[@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground",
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
                        "inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-1.5 py-0.5 text-[12px] font-medium",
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
                        className="text-muted-foreground transition-[transform,translate,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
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
                className="group flex w-full cursor-pointer px-5 py-2.5 text-left transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover/65 focus-visible:bg-surface-subtle focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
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
  return (
    <P.PageShell className="bg-surface [&>header]:border-b-0">
      <P.PageHeader
        title={workspace?.name ?? "知识库"}
        className="mx-auto w-full max-w-[1040px] items-start px-10 pt-7 pb-3 [&>div:first-child]:flex-col [&>div:first-child]:items-start [&>div:first-child]:gap-1.5 [&>div:first-child>div]:w-full [&>div:first-child>div]:flex-none [&>div:last-child]:pt-1 [&_h1]:max-w-full [&_h1]:min-w-0 [&_h1]:truncate [&_h1]:text-[28px] [&_h1]:leading-[1.2] [&_h1]:tracking-[-0.03em]"
        meta={
          overview && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] tabular-nums text-muted-foreground">
              <span className="truncate whitespace-nowrap">
                {overview.summary.kbCount} 个知识库 ·{" "}
                {overview.summary.totalPages} 篇文档
              </span>
              {hasPermission("member:manage") && (
                <>
                  <span aria-hidden className="text-border-strong">
                    ·
                  </span>
                  <button
                    type="button"
                    className="inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap rounded-[4px] tabular-nums text-muted-foreground transition-[color] duration-[120ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                    onClick={p.onOpenMembers}
                  >
                    {overview.summary.memberCount} 名成员
                  </button>
                </>
              )}
            </div>
          )
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              aria-label="开发者集成"
              className="gap-1.5 text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              onClick={p.onOpenAccess}
            >
              <L.PlugZap size={13.5} aria-hidden />
              <span>开发者集成</span>
            </Button>
            {canCreateKb && !(canWsRead && overview && kbs.length === 0) && (
              <Button size="sm" onClick={openCreateDialog}>
                <L.Plus size={14} aria-hidden />
                新建知识库
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="刷新知识库列表"
              className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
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
          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-10 pt-3 pb-10">
            {(kbs.length > 0 || Boolean(query)) && (
              <div className="flex flex-nowrap items-center gap-3">
                <InputGroup className="h-11 w-full max-w-[680px] min-w-0 flex-1 basis-[320px] gap-2.5 rounded-[12px] border border-[var(--border-control)] bg-surface pr-1.5 pl-3.5 shadow-[0_2px_8px_-2px_rgba(15,39,92,0.05)] transition-[border-color,box-shadow] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--border-hover)] focus-within:border-[var(--ring)] focus-within:bg-surface focus-within:shadow-[0_0_0_3px_rgba(55,130,255,0.16)]">
                  <L.Search
                    size={15}
                    className="shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    value={p.query}
                    onValueChange={(q) => p.onQueryChange(q)}
                    id="workspace-search"
                    enterKeyHint="search"
                    aria-label="搜索工作区内的知识库、文档或业务场景"
                    className="text-[13px] text-foreground placeholder:text-[var(--text-placeholder)]"
                    placeholder={
                      canKbRead
                        ? "搜索知识库、文档或业务场景…"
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
                      className="inline-flex shrink-0 items-center rounded-[5px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] leading-none font-medium text-muted-foreground"
                    >
                      {formatShortcut("K")}
                    </kbd>
                  )}
                  {canKbRead && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="h-7.5 shrink-0 gap-1.5 rounded-[8px] border border-border-subtle bg-surface-subtle px-2.5 text-[12px] font-medium text-foreground transition-[background-color,border-color,transform,scale] duration-[120ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                      onClick={() =>
                        query
                          ? openAskDrawer({ prompt: query })
                          : openAskDrawer()
                      }
                    >
                      <L.MessageSquare
                        size={13}
                        className="text-muted-foreground"
                        aria-hidden
                      />
                      知识问答
                    </Button>
                  )}
                </InputGroup>
                {!query && showResumeStrip && resume && recent && (
                  <div className="flex h-8 max-w-[260px] min-w-0 shrink items-center gap-1 rounded-full border border-border-subtle bg-surface-subtle pr-1 pl-3 text-[12px] text-muted-foreground">
                    <L.History
                      size={12.5}
                      className="shrink-0 text-muted-foreground/80"
                      aria-hidden
                    />
                    <button
                      type="button"
                      title={`继续阅读 · ${resume.name} / ${recent.title}`}
                      className="min-w-0 cursor-pointer truncate font-medium text-foreground transition-[color] duration-[120ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
                      onClick={() => p.onOpenPage(recent.kbId, recent.page)}
                    >
                      {recent.title}
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-6 shrink-0 rounded-full text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                      aria-label="清除本次阅读记录"
                      onClick={p.onClearLastRead}
                    >
                      <L.X size={12} aria-hidden />
                    </Button>
                  </div>
                )}
              </div>
            )}
            {!query && canWsRead && highlightedOps.length > 0 && (
              <div className="overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[var(--shadow-card)]">
                <div
                  role="status"
                  aria-live="polite"
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[13px]",
                    hasActiveProvision
                      ? "bg-surface-subtle text-foreground"
                      : hasHardFailedProvision
                        ? "bg-err-bg/70 text-err"
                        : "bg-warn-bg/70 text-warn",
                    opsOpen && "border-b border-border-subtle",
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
                        <span className="opacity-80">
                          {" "}
                          — {latestAlertOp.errorMessage}
                        </span>
                      )}
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-expanded={opsOpen}
                    className="h-7 shrink-0 gap-1 px-2 text-[12px] text-current [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface/65 [@media(hover:hover)_and_(pointer:fine)]:hover:text-current"
                    onClick={() => setOpsOpen((v) => !v)}
                  >
                    {opsOpen ? "收起接入状态" : "查看接入状态"}
                    <L.ChevronDown
                      size={13}
                      className={cn(
                        "transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                        opsOpen && "rotate-180",
                      )}
                      aria-hidden
                    />
                  </Button>
                </div>
                {opsOpen && recentOperationsBlock}
              </div>
            )}
            {!query && !canWsRead && canSyncRead && operations.length > 0 && (
              <section
                aria-label="最近接入运行"
                className="overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[var(--shadow-card)]"
              >
                {recentOperationsBlock}
              </section>
            )}
            {(!query || filtered.length > 0) && (
              <section className="min-w-0 flex-1">
                {kbs.length > 0 && (
                  <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <div className="flex items-center gap-2">
                        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                          {query ? "匹配的知识库" : "知识库"}
                        </h2>
                        <span className="text-[13px] font-normal tabular-nums text-muted-foreground">
                          {filtered.length}
                        </span>
                      </div>
                      {!query && tasks.length > 0 && (
                        <button
                          type="button"
                          title={taskBreakdown}
                          onClick={p.onOpenTasks}
                          className={cn(
                            "group/tasks inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-full border border-border-subtle bg-surface-subtle px-2.5 text-[12px] font-medium tabular-nums transition-[background-color,border-color,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
                            failedTaskCount > 0
                              ? "text-err"
                              : "text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
                          )}
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              failedTaskCount > 0
                                ? "bg-err-dot"
                                : compileTaskCount > 0
                                  ? "bg-[var(--brand-blue)]"
                                  : "bg-warn-dot",
                            )}
                          />
                          <span>{taskPillLabel}</span>
                          <L.ArrowUpRight
                            size={12}
                            className="text-muted-foreground transition-[transform,translate,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover/tasks:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/tasks:-translate-y-0.5"
                            aria-hidden
                          />
                        </button>
                      )}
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
                            className="h-8 w-[112px] bg-surface text-[13px]"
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
                          className="h-8"
                          value={viewMode}
                          onValueChange={(v) =>
                            (v === "list" || v === "grid") && setViewMode(v)
                          }
                        >
                          <SC.SegmentedControlItem
                            value="grid"
                            aria-label="卡片"
                            className="h-full px-2"
                            title="卡片视图"
                          >
                            <L.LayoutGrid size={13} aria-hidden />
                          </SC.SegmentedControlItem>
                          <SC.SegmentedControlItem
                            value="list"
                            aria-label="列表"
                            className="h-full px-2"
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
            {query && canKbRead && (
              <section
                aria-live="polite"
                className="min-w-0 [&_mark]:rounded-[4px] [&_mark]:bg-accent [&_mark]:px-0.5 [&_mark]:font-medium [&_mark]:text-accent-foreground"
              >
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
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
                  <div className="flex flex-wrap items-center gap-3 py-4 text-[13px] text-muted-foreground">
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
                          className="px-2 py-3.5 text-[13px]"
                          key={hit.kbId + hit.page}
                        >
                          <summary
                            ref={i === 0 ? firstFaq : undefined}
                            className="cursor-pointer font-medium text-foreground"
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
                          className="group h-auto w-full flex-col items-stretch gap-1.5 rounded-none px-2 py-3.5 text-left whitespace-normal transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle active:scale-100"
                        >
                          <span className="flex min-w-0 items-center justify-between gap-2">
                            <span
                              className="flex min-w-0 items-center gap-2 truncate text-[12px] font-normal text-muted-foreground"
                              title={`${hit.kbName ?? kbs.find((kb) => kb.id === hit.kbId)?.name ?? ""} / ${hit.page}`}
                            >
                              <span className="truncate">
                                {hit.kbName ??
                                  kbs.find((kb) => kb.id === hit.kbId)
                                    ?.name}{" "}
                                / {hit.page}
                              </span>
                              {isScenario && (
                                <span className="shrink-0 rounded-[5px] border border-accent-border bg-accent px-1.5 py-0.5 text-[12px] font-medium text-accent-foreground">
                                  业务场景
                                </span>
                              )}
                            </span>
                            <L.ArrowUpRight
                              size={14}
                              aria-hidden
                              className="shrink-0 text-muted-foreground/70 transition-[transform,translate,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                            />
                          </span>
                          <span className="line-clamp-2 wrap-anywhere text-[15px] font-semibold text-foreground">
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
          className="flex shrink-0 items-center justify-between gap-3 border-t border-warn-border bg-warn-bg px-6 py-2 text-[13px] text-warn"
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
      <Dlg.Dialog
        open={createOpen}
        onOpenChange={(o) => !creating && setCreateOpen(o)}
      >
        <Dlg.DialogBackdrop />
        <Dlg.DialogContent className="max-w-[480px]">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Dlg.DialogTitle>新建知识库</Dlg.DialogTitle>
              <Dlg.DialogDescription>
                创建后即可开始编写文档、导入资料或配置数据源同步。
              </Dlg.DialogDescription>
            </div>
            <Dlg.DialogClose
              aria-label="关闭新建知识库弹窗"
              disabled={creating}
              className={buttonVariants({
                variant: "ghost",
                size: "icon-sm",
              })}
            >
              <L.X size={15} aria-hidden />
            </Dlg.DialogClose>
          </div>
          <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void onCreateKb();
            }}
          >
            <F.Field>
              <F.FieldLabel htmlFor="create-kb-name">知识库名称</F.FieldLabel>
              <Input
                id="create-kb-name"
                value={createName}
                onValueChange={(v) => {
                  setCreateName(v);
                  if (createError) setCreateError(null);
                }}
                maxLength={120}
                autoFocus
                data-autofocus=""
                disabled={creating}
                aria-invalid={Boolean(createError && !createName.trim())}
                placeholder="例如：产品文档、支付后端服务"
                className="h-9"
              />
            </F.Field>
            <div className="flex flex-col gap-1.5">
              <span
                id="create-kb-mode-label"
                className="text-[13px] leading-snug font-medium text-foreground"
              >
                类型
              </span>
              <div
                role="radiogroup"
                aria-labelledby="create-kb-mode-label"
                className="grid grid-cols-3 gap-2.5"
              >
                {MODE_CARDS.map((opt, index) => {
                  const selected = createMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        modeRadioRefs.current[index] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      disabled={creating}
                      onClick={() => setCreateMode(opt.value)}
                      onKeyDown={(e) => {
                        const delta =
                          e.key === "ArrowRight" || e.key === "ArrowDown"
                            ? 1
                            : e.key === "ArrowLeft" || e.key === "ArrowUp"
                              ? -1
                              : 0;
                        if (!delta) return;
                        e.preventDefault();
                        const nextIndex =
                          (index + delta + MODE_CARDS.length) %
                          MODE_CARDS.length;
                        const next = MODE_CARDS[nextIndex];
                        if (!next) return;
                        setCreateMode(next.value);
                        modeRadioRefs.current[nextIndex]?.focus();
                      }}
                      className={cn(
                        "flex cursor-pointer flex-col items-start gap-2 rounded-[10px] border p-3 text-left transition-[background-color,border-color,box-shadow,transform,scale] duration-[150ms] ease-[var(--ease-out)] active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                        selected
                          ? "border-primary/45 bg-accent/70 shadow-[0_0_0_1px_rgba(37,111,232,0.18)]"
                          : "border-border-subtle bg-surface [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/70",
                      )}
                    >
                      <LibraryMark mode={opt.value} size={24} />
                      <span className="flex flex-col gap-0.5">
                        <span className="text-[13px] font-semibold text-foreground">
                          {opt.title}
                        </span>
                        <span className="text-[12px] text-muted-foreground">
                          {opt.subtitle}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <F.Field>
              <F.FieldLabel htmlFor="create-kb-desc">简介（可选）</F.FieldLabel>
              <Textarea
                id="create-kb-desc"
                value={createDescription}
                onValueChange={(v) => setCreateDescription(v)}
                rows={2}
                maxLength={1000}
                disabled={creating}
                className="resize-none"
                placeholder="简要说明这个知识库涵盖的内容与适用范围"
              />
            </F.Field>
            {createError && (
              <p role="alert" className="m-0 text-[12px] font-medium text-err">
                {createError}
              </p>
            )}
            <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" size="sm" disabled={creating}>
                {creating && (
                  <L.Loader2 size={14} className="animate-spin" aria-hidden />
                )}
                创建知识库
              </Button>
            </div>
          </form>
        </Dlg.DialogContent>
      </Dlg.Dialog>
      <AD.AlertDialog
        open={delTarget !== null}
        onOpenChange={(o) => !o && setDelTarget(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>
            删除知识库「{displayDelTarget?.name ?? ""}」？
          </AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            此操作将永久删除「{displayDelTarget?.name ?? ""}
            」内的全部文档、已接入资料与历史版本，无法恢复。
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose>取消</AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久删除知识库 ${displayDelTarget?.name ?? ""}`}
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
