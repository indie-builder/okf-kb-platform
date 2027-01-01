import { QueryClient, queryOptions } from "@tanstack/react-query";
import {
  ApiClientError,
  getApiConnectionScope,
  getClaimIssues,
  getClaims,
  getHealthReady,
  getJob,
  getKbActivity,
  getKbQaProfile,
  getPageContent,
  getPageDiff,
  getPageHistory,
  getPageLinks,
  getSourceContent,
  getWorkspaceOverview,
  type ListKbFaqsParams,
  type ListProvisioningOperationsParams,
  type ListSourceChunksParams,
  type ListSyncConnectionsParams,
  type ListSyncLogsParams,
  listJobsPage,
  listJobsWithTotal,
  listKbFaqs,
  listKbs,
  listPages,
  listProvisioningOperations,
  listRawFiles,
  listSourceChunks,
  listSources,
  listSyncConnections,
  listSyncLogs,
  listWorkspaces,
  resetAuthSessionCaches,
} from "@/api";
import type { ApiConfig } from "@/types";

export function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        staleTime: 1_200,
        gcTime: 5 * 60_000,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

export const qk = {
  healthReady: (config: ApiConfig) =>
    [getApiConnectionScope(config), "health", "ready"] as const,
  workspaces: (config: ApiConfig) =>
    [getApiConnectionScope(config), "workspaces"] as const,
  workspaceOverview: (config: ApiConfig, wsId: string) =>
    [getApiConnectionScope(config), "workspace", wsId, "overview"] as const,
  workspaceKbs: (config: ApiConfig, wsId: string) =>
    [getApiConnectionScope(config), "workspace", wsId, "kbs"] as const,
  workspaceProvisioningOps: (
    config: ApiConfig,
    wsId: string,
    params?: ListProvisioningOperationsParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "workspace",
          wsId,
          "provisioning-ops",
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "workspace",
          wsId,
          "provisioning-ops",
        ] as const),
  kb: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId] as const,
  kbActivity: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "activity"] as const,
  kbSources: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "sources"] as const,
  kbPages: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "pages"] as const,
  kbJobs: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "jobs"] as const,
  kbLatestJobHead: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "jobs", "head"] as const,
  kbJob: (config: ApiConfig, jobId: string) =>
    [getApiConnectionScope(config), "job", jobId] as const,
  kbClaims: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "claims"] as const,
  kbClaimIssues: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "claim-issues"] as const,
  kbRawFiles: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "raw-files"] as const,
  sourceContent: (config: ApiConfig, kbId: string, sourceId: string) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "source",
      sourceId,
      "content",
    ] as const,
  sourceChunks: (
    config: ApiConfig,
    kbId: string,
    sourceId: string,
    params?: ListSourceChunksParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "source",
          sourceId,
          "chunks",
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "source",
          sourceId,
          "chunks",
        ] as const),
  kbSync: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "sync"] as const,
  kbSyncConnections: (
    config: ApiConfig,
    kbId: string,
    params?: ListSyncConnectionsParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "sync",
          "connections",
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "sync",
          "connections",
        ] as const),
  syncRunLogs: (
    config: ApiConfig,
    kbId: string,
    connId: string,
    params?: ListSyncLogsParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "sync",
          "logs",
          connId,
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "sync",
          "logs",
          connId,
        ] as const),
  kbPageContents: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "page-content"] as const,
  pageContent: (config: ApiConfig, kbId: string, path: string) =>
    [getApiConnectionScope(config), "kb", kbId, "page-content", path] as const,
  pageHistory: (config: ApiConfig, kbId: string, path: string) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "page",
      path,
      "history",
    ] as const,
  pageDiff: (
    config: ApiConfig,
    kbId: string,
    path: string,
    from: string,
    to: string,
  ) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "page",
      path,
      "diff",
      from,
      to,
    ] as const,
  kbPageLinks: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "page-links"] as const,
  kbQaProfile: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "qa-profile"] as const,
  kbFaqs: (config: ApiConfig, kbId: string, params?: ListKbFaqsParams) =>
    params
      ? ([getApiConnectionScope(config), "kb", kbId, "faqs", params] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "faqs"] as const),
};

export const healthReadyQuery = (config: ApiConfig) =>
  queryOptions({
    queryKey: qk.healthReady(config),
    queryFn: ({ signal }) =>
      getHealthReady(config, { signal, skipLegacyCache: true }),
    staleTime: 0,
  });

export const workspacesQuery = (config: ApiConfig) =>
  queryOptions({
    queryKey: qk.workspaces(config),
    queryFn: ({ signal }) =>
      listWorkspaces(config, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const workspaceOverviewQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceOverview(config, wsId),
    queryFn: ({ signal }) =>
      getWorkspaceOverview(config, wsId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const workspaceKbsQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceKbs(config, wsId),
    queryFn: ({ signal }) =>
      listKbs(config, wsId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const workspaceProvisioningOpsQuery = (
  config: ApiConfig,
  wsId: string,
  params?: ListProvisioningOperationsParams,
) =>
  queryOptions({
    queryKey: qk.workspaceProvisioningOps(config, wsId, params),
    queryFn: ({ signal }) =>
      listProvisioningOperations(config, wsId, params, {
        signal,
        skipLegacyCache: true,
      }),
    staleTime: 0,
  });

export const kbActivityQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbActivity(config, kbId),
    queryFn: ({ signal }) =>
      getKbActivity(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 0,
  });

export const kbSourcesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbSources(config, kbId),
    queryFn: ({ signal }) =>
      listSources(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const kbPagesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbPages(config, kbId),
    queryFn: ({ signal }) =>
      listPages(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const kbJobsQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbJobs(config, kbId),
    queryFn: ({ signal }) =>
      listJobsWithTotal(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 0,
  });

export const kbLatestJobHeadQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbLatestJobHead(config, kbId),
    queryFn: ({ signal }) =>
      listJobsPage(
        config,
        kbId,
        { page: 1, pageSize: 1 },
        { signal, skipLegacyCache: true },
      ),
    staleTime: 0,
  });

export const kbJobQuery = (config: ApiConfig, jobId: string) =>
  queryOptions({
    queryKey: qk.kbJob(config, jobId),
    queryFn: ({ signal }) =>
      getJob(config, jobId, { signal, skipLegacyCache: true }),
    staleTime: 1_000,
  });

export const kbClaimsQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbClaims(config, kbId),
    queryFn: ({ signal }) =>
      getClaims(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const kbClaimIssuesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbClaimIssues(config, kbId),
    queryFn: ({ signal }) =>
      getClaimIssues(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const kbRawFilesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbRawFiles(config, kbId),
    queryFn: ({ signal }) =>
      listRawFiles(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const sourceContentQuery = (
  config: ApiConfig,
  kbId: string,
  sourceId: string,
) =>
  queryOptions({
    queryKey: qk.sourceContent(config, kbId, sourceId),
    queryFn: ({ signal }) =>
      getSourceContent(config, kbId, sourceId, {
        signal,
        skipLegacyCache: true,
      }),
    staleTime: 1_200,
  });

export const sourceChunksQuery = (
  config: ApiConfig,
  kbId: string,
  sourceId: string,
  params?: ListSourceChunksParams,
) =>
  queryOptions({
    queryKey: qk.sourceChunks(config, kbId, sourceId, params),
    queryFn: ({ signal }) =>
      listSourceChunks(config, kbId, sourceId, params, {
        signal,
        skipLegacyCache: true,
      }),
    staleTime: 1_200,
  });

export const kbSyncConnectionsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListSyncConnectionsParams,
) =>
  queryOptions({
    queryKey: qk.kbSyncConnections(config, kbId, params),
    queryFn: ({ signal }) =>
      listSyncConnections(config, kbId, params, {
        signal,
        skipLegacyCache: true,
      }),
    staleTime: 0,
  });

export const syncRunLogsQuery = (
  config: ApiConfig,
  kbId: string,
  connId: string,
  params?: ListSyncLogsParams,
) =>
  queryOptions({
    queryKey: qk.syncRunLogs(config, kbId, connId, params),
    queryFn: ({ signal }) =>
      listSyncLogs(config, kbId, connId, params, {
        signal,
        skipLegacyCache: true,
      }),
    staleTime: 0,
  });

export const pageContentQuery = (
  config: ApiConfig,
  kbId: string,
  path: string,
) =>
  queryOptions({
    queryKey: qk.pageContent(config, kbId, path),
    queryFn: ({ signal }) =>
      getPageContent(config, kbId, path, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const pageHistoryQuery = (
  config: ApiConfig,
  kbId: string,
  path: string,
) =>
  queryOptions({
    queryKey: qk.pageHistory(config, kbId, path),
    queryFn: ({ signal }) =>
      getPageHistory(config, kbId, path, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const pageDiffQuery = (
  config: ApiConfig,
  kbId: string,
  path: string,
  from: string,
  to: string,
) =>
  queryOptions({
    queryKey: qk.pageDiff(config, kbId, path, from, to),
    queryFn: ({ signal }) =>
      getPageDiff(config, kbId, path, from, to, {
        signal,
        skipLegacyCache: true,
      }),
    staleTime: 1_200,
  });

export const kbPageLinksQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbPageLinks(config, kbId),
    queryFn: ({ signal }) =>
      getPageLinks(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const kbQaProfileQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbQaProfile(config, kbId),
    queryFn: ({ signal }) =>
      getKbQaProfile(config, kbId, { signal, skipLegacyCache: true }),
    staleTime: 1_200,
  });

export const kbFaqsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListKbFaqsParams,
) =>
  queryOptions({
    queryKey: qk.kbFaqs(config, kbId, params),
    queryFn: ({ signal }) =>
      listKbFaqs(config, kbId, params, { signal, skipLegacyCache: true }),
    staleTime: 0,
  });

export function isTerminalAccessError(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.status === 401 || error.status === 403 || error.status === 404)
  );
}

export function purgeQueryData(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
): void {
  queryClient
    .getQueryCache()
    .find({ queryKey, exact: true })
    ?.setState({ data: undefined, dataUpdatedAt: 0 });
}

function clearPurgedQueries(
  queries: ReadonlyArray<{
    state: { data: unknown; dataUpdatedAt: number; status: string };
    setState: (
      state:
        | { data: undefined; dataUpdatedAt: 0 }
        | { data: undefined; dataUpdatedAt: 0; status: "pending" },
    ) => void;
  }>,
): void {
  queries
    .filter(
      (q) =>
        q.state.data !== undefined ||
        q.state.dataUpdatedAt !== 0 ||
        q.state.status === "success",
    )
    .forEach((q) => {
      q.setState(
        q.state.status === "error"
          ? { data: undefined, dataUpdatedAt: 0 }
          : { data: undefined, dataUpdatedAt: 0, status: "pending" },
      );
    });
}

export function purgeKbCache(
  queryClient: QueryClient,
  config: ApiConfig,
  kbId: string,
  trackedJobIds?: Iterable<string>,
): void {
  const scope = getApiConnectionScope(config);
  const kbKey = qk.kb(config, kbId);
  const jobScopeKey = [scope, "job"] as const;
  const discoveredJobIds = new Set(
    trackedJobIds ? [...trackedJobIds].filter(Boolean) : [],
  );
  const isNonSyncKbQuery = (q: { queryKey: readonly unknown[] }) =>
    q.queryKey[3] !== "sync";
  const collectJobIds = () => {
    queryClient
      .getQueryCache()
      .findAll({ queryKey: qk.kbJobs(config, kbId) })
      .flatMap((q) => {
        const jobs = (
          q.state.data as { jobs?: ReadonlyArray<{ id?: string }> } | undefined
        )?.jobs;
        return Array.isArray(jobs) ? jobs : [];
      })
      .map((job) => job?.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .forEach((id) => discoveredJobIds.add(id));

    queryClient
      .getQueryCache()
      .findAll({ queryKey: jobScopeKey })
      .map((q) =>
        (q.state.data as { kbId?: string } | undefined)?.kbId === kbId
          ? q.queryKey[2]
          : undefined,
      )
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .forEach((id) => discoveredJobIds.add(id));
  };
  const isKbJobQuery = (q: {
    queryKey: readonly unknown[];
    state: { data: unknown };
  }) =>
    (q.state.data as { kbId?: string } | undefined)?.kbId === kbId ||
    (typeof q.queryKey[2] === "string" && discoveredJobIds.has(q.queryKey[2]));
  const purgeAll = () => {
    collectJobIds();
    clearPurgedQueries([
      ...queryClient
        .getQueryCache()
        .findAll({ queryKey: kbKey, predicate: isNonSyncKbQuery }),
      ...queryClient
        .getQueryCache()
        .findAll({ queryKey: jobScopeKey, predicate: isKbJobQuery }),
    ]);
  };
  purgeAll();
  void Promise.all([
    queryClient.cancelQueries(
      { queryKey: kbKey, predicate: isNonSyncKbQuery },
      { revert: false },
    ),
    queryClient.cancelQueries(
      { queryKey: jobScopeKey, predicate: isKbJobQuery },
      { revert: false },
    ),
  ]).then(purgeAll);
}

export function purgeKbSyncCache(
  queryClient: QueryClient,
  config: ApiConfig,
  kbId: string,
): void {
  const syncKey = qk.kbSync(config, kbId);
  const purgeAll = () => {
    clearPurgedQueries(
      queryClient.getQueryCache().findAll({ queryKey: syncKey }),
    );
  };
  purgeAll();
  void queryClient
    .cancelQueries({ queryKey: syncKey }, { revert: false })
    .then(purgeAll);
}

export async function recoverKbCache(
  queryClient: QueryClient,
  config: ApiConfig,
  kbId: string,
): Promise<void> {
  await queryClient.refetchQueries({
    queryKey: qk.kb(config, kbId),
    type: "active",
    predicate: (q) => q.queryKey[3] !== "sync",
  });
}

export async function invalidateKbData(
  queryClient: QueryClient,
  config: ApiConfig,
  kbId: string,
  wsId?: string,
  options?: {
    skipActivity?: boolean;
    skipSubkeys?: ReadonlyArray<string>;
  },
): Promise<void> {
  const kbKey = qk.kb(config, kbId);
  const skipped = options?.skipSubkeys?.length
    ? new Set(options.skipSubkeys)
    : null;
  const matchesKb = (q: { queryKey: readonly unknown[] }) => {
    if (q.queryKey[3] === "jobs" && q.queryKey[4] === "head") return false;
    if (options?.skipActivity && q.queryKey[3] === "activity") return false;
    if (
      skipped &&
      typeof q.queryKey[3] === "string" &&
      skipped.has(q.queryKey[3])
    ) {
      return false;
    }
    return true;
  };
  const isInitialFetch = (q: {
    state: { fetchStatus: string; data: unknown };
  }) => q.state.fetchStatus === "fetching" && q.state.data === undefined;

  const cancelTasks = [
    queryClient.cancelQueries(
      {
        queryKey: kbKey,
        type: "active",
        predicate: (q) => matchesKb(q) && isInitialFetch(q),
      },
      { revert: false },
    ),
  ];
  if (wsId) {
    cancelTasks.push(
      queryClient.cancelQueries(
        {
          queryKey: qk.workspaceOverview(config, wsId),
          type: "active",
          predicate: isInitialFetch,
        },
        { revert: false },
      ),
      queryClient.cancelQueries(
        {
          queryKey: qk.workspaceKbs(config, wsId),
          type: "active",
          predicate: isInitialFetch,
        },
        { revert: false },
      ),
    );
  }
  await Promise.all(cancelTasks);

  const tasks = [
    queryClient.invalidateQueries({
      queryKey: kbKey,
      predicate: matchesKb,
    }),
  ];
  if (wsId) {
    tasks.push(
      queryClient.invalidateQueries({
        queryKey: qk.workspaceOverview(config, wsId),
      }),
      queryClient.invalidateQueries({
        queryKey: qk.workspaceKbs(config, wsId),
      }),
    );
  }
  await Promise.all(tasks);
}

export function clearAppQueryCache(queryClient: QueryClient): void {
  resetAuthSessionCaches();
  void queryClient.cancelQueries();
  queryClient.clear();
}

export async function resetAppQueryState(
  queryClient: QueryClient,
): Promise<void> {
  resetAuthSessionCaches();
  await queryClient.cancelQueries();
  queryClient.clear();
}
