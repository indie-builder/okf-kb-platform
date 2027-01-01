import { QueryClient, queryOptions } from "@tanstack/react-query";
import {
  getApiConnectionScope,
  getHealthReady,
  getKbActivity,
  getWorkspaceOverview,
  type ListProvisioningOperationsParams,
  listKbs,
  listProvisioningOperations,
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
  kbActivity: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "activity"] as const,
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
