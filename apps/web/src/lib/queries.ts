import { QueryClient, queryOptions } from "@tanstack/react-query";
import {
  analyzeImpact,
  ApiClientError,
  getApiConnectionScope,
  getAuthSessionEpoch,
  getBenchmark,
  getBusinessGraph,
  getClaimIssues,
  getClaims,
  getGraph,
  getHealthReady,
  getJob,
  getKbActivity,
  getKbProposal,
  getKbQaProfile,
  getKnowledgeRequest,
  getLedger,
  getPageContent,
  getPageDiff,
  getPageHistory,
  getPageLinks,
  getPageSample,
  getScenarioAudit,
  getScenarioEvaluation,
  getScenarioEvaluations,
  getSourceContent,
  getSourceSample,
  getWorkspaceOverview,
  getWorkspaceUsage,
  getWorkspaceWithMembers,
  type ListAuditLogsParams,
  type ListKbFaqsParams,
  type ListKbFeedbackParams,
  type ListKbProposalsParams,
  type ListKnowledgeRequestsParams,
  type ListPlatformUsersParams,
  type ListProvisioningOperationsParams,
  type ListSourceChunksParams,
  type ListSyncConnectionsParams,
  type ListSyncLogsParams,
  lintKnowledgeBase,
  listApiKeys,
  listAuditLogs,
  listBenchmarks,
  listEvalSuites,
  listInvitations,
  listJobsPage,
  listJobsWithTotal,
  listKbFaqs,
  listKbFeedback,
  listKbProposals,
  listKbs,
  listKnowledgeRequests,
  listLedgers,
  listPages,
  listPlatformUsers,
  listProvisioningOperations,
  listRawFiles,
  listScenarioAudits,
  listScenarios,
  listSessions,
  listSourceChunks,
  listSources,
  listSyncConnections,
  listSyncLogs,
  listWorkspaces,
  readScenarioEvidence,
  resetAuthSessionCaches,
} from "@/api";
import type {
  ApiConfig,
  BusinessGraphQuery,
  ImpactAnalysisQuery,
  ListLedgersQuery,
  PaginationQuery,
  ReadScenarioEvidence,
} from "@/types";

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
  workspaceMembers: (config: ApiConfig, wsId: string) =>
    [getApiConnectionScope(config), "workspace", wsId, "members"] as const,
  workspaceInvitations: (config: ApiConfig, wsId: string) =>
    [getApiConnectionScope(config), "workspace", wsId, "invitations"] as const,
  workspaceApiKeys: (config: ApiConfig, wsId: string) =>
    [getApiConnectionScope(config), "workspace", wsId, "api-keys"] as const,
  workspaceAuditLogs: (
    config: ApiConfig,
    wsId: string,
    params?: ListAuditLogsParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "workspace",
          wsId,
          "audit-logs",
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "workspace",
          wsId,
          "audit-logs",
        ] as const),
  workspaceUsage: (config: ApiConfig, wsId: string, days: number) =>
    [getApiConnectionScope(config), "workspace", wsId, "usage", days] as const,
  platformUsers: (config: ApiConfig, params?: ListPlatformUsersParams) =>
    params
      ? ([getApiConnectionScope(config), "platform-users", params] as const)
      : ([getApiConnectionScope(config), "platform-users"] as const),
  authSessions: (config: ApiConfig) =>
    [getApiConnectionScope(config), "auth", "sessions"] as const,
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
  kbProposals: (
    config: ApiConfig,
    kbId: string,
    params?: ListKbProposalsParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "proposals",
          params,
        ] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "proposals"] as const),
  kbProposal: (config: ApiConfig, kbId: string, proposalId: string) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "proposal",
      proposalId,
    ] as const,
  kbFeedback: (
    config: ApiConfig,
    kbId: string,
    params?: ListKbFeedbackParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "feedback",
          params,
        ] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "feedback"] as const),
  kbLint: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "lint"] as const,
  kbRequests: (
    config: ApiConfig,
    kbId: string,
    params?: ListKnowledgeRequestsParams,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "requests",
          params,
        ] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "requests"] as const),
  kbRequest: (
    config: ApiConfig,
    kbId: string,
    requestId: string,
    scope?: "mine" | "team",
  ) =>
    scope
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "request",
          requestId,
          scope,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "request",
          requestId,
        ] as const),
  kbScenarios: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "scenarios"] as const,
  kbScenarioEvidence: (
    config: ApiConfig,
    kbId: string,
    params: ReadScenarioEvidence,
  ) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "scenario-evidence",
      params,
    ] as const,
  kbPageSample: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "page-sample"] as const,
  kbSourceSample: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "source-sample"] as const,
  kbAudits: (config: ApiConfig, kbId: string, params?: PaginationQuery) =>
    params
      ? ([getApiConnectionScope(config), "kb", kbId, "audits", params] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "audits"] as const),
  kbAudit: (config: ApiConfig, kbId: string, auditId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "audit", auditId] as const,
  kbLedgers: (config: ApiConfig, kbId: string, params?: ListLedgersQuery) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "ledgers",
          params,
        ] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "ledgers"] as const),
  kbLedger: (config: ApiConfig, kbId: string, ledgerId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "ledger", ledgerId] as const,
  kbWikiGraph: (config: ApiConfig, kbId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "graph", "wiki"] as const,
  kbBusinessGraph: (
    config: ApiConfig,
    kbId: string,
    params?: BusinessGraphQuery,
  ) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "graph",
          "business",
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "graph",
          "business",
        ] as const),
  kbImpact: (config: ApiConfig, kbId: string, params: ImpactAnalysisQuery) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "graph",
      "impact",
      params,
    ] as const,
  kbEvalSuites: (config: ApiConfig, kbId: string, params?: PaginationQuery) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "eval-suites",
          params,
        ] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "eval-suites"] as const),
  kbScenarioEvaluations: (config: ApiConfig, kbId: string, params?: number) =>
    params !== undefined
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "scenario-evaluations",
          params,
        ] as const)
      : ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "scenario-evaluations",
        ] as const),
  kbScenarioEvaluation: (config: ApiConfig, kbId: string, evalId: string) =>
    [
      getApiConnectionScope(config),
      "kb",
      kbId,
      "scenario-evaluation",
      evalId,
    ] as const,
  kbBenchmarks: (config: ApiConfig, kbId: string, params?: PaginationQuery) =>
    params
      ? ([
          getApiConnectionScope(config),
          "kb",
          kbId,
          "benchmarks",
          params,
        ] as const)
      : ([getApiConnectionScope(config), "kb", kbId, "benchmarks"] as const),
  kbBenchmark: (config: ApiConfig, kbId: string, runId: string) =>
    [getApiConnectionScope(config), "kb", kbId, "benchmark", runId] as const,
};

export const healthReadyQuery = (config: ApiConfig) =>
  queryOptions({
    queryKey: qk.healthReady(config),
    queryFn: ({ signal }) => getHealthReady(config, { signal }),
    staleTime: 0,
  });

export const workspacesQuery = (config: ApiConfig) =>
  queryOptions({
    queryKey: qk.workspaces(config),
    queryFn: ({ signal }) => listWorkspaces(config, { signal }),
    staleTime: 1_200,
  });

export const workspaceOverviewQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceOverview(config, wsId),
    queryFn: ({ signal }) => getWorkspaceOverview(config, wsId, { signal }),
    staleTime: 1_200,
  });

export const workspaceKbsQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceKbs(config, wsId),
    queryFn: ({ signal }) => listKbs(config, wsId, { signal }),
    staleTime: 1_200,
  });

export const workspaceMembersQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceMembers(config, wsId),
    queryFn: ({ signal }) => getWorkspaceWithMembers(config, wsId, { signal }),
    staleTime: 0,
  });

export const workspaceInvitationsQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceInvitations(config, wsId),
    queryFn: ({ signal }) => listInvitations(config, wsId, { signal }),
    staleTime: 0,
  });

export const workspaceApiKeysQuery = (config: ApiConfig, wsId: string) =>
  queryOptions({
    queryKey: qk.workspaceApiKeys(config, wsId),
    queryFn: ({ signal }) => listApiKeys(config, wsId, { signal }),
    staleTime: 0,
  });

export const workspaceAuditLogsQuery = (
  config: ApiConfig,
  wsId: string,
  params?: ListAuditLogsParams,
) =>
  queryOptions({
    queryKey: qk.workspaceAuditLogs(config, wsId, params),
    queryFn: ({ signal }) => listAuditLogs(config, wsId, params, { signal }),
    staleTime: 0,
  });

export const workspaceUsageQuery = (
  config: ApiConfig,
  wsId: string,
  days: number,
) =>
  queryOptions({
    queryKey: qk.workspaceUsage(config, wsId, days),
    queryFn: ({ signal }) => getWorkspaceUsage(config, wsId, days, { signal }),
    staleTime: 1_200,
  });

export const platformUsersQuery = (
  config: ApiConfig,
  params?: ListPlatformUsersParams,
) =>
  queryOptions({
    queryKey: qk.platformUsers(config, params),
    queryFn: ({ signal }) =>
      listPlatformUsers(config, params?.page ?? 1, params?.q ?? "", { signal }),
    staleTime: 0,
  });

export const authSessionsQuery = (config: ApiConfig) =>
  queryOptions({
    queryKey: qk.authSessions(config),
    queryFn: ({ signal }) => listSessions(config, { signal }),
    staleTime: 0,
  });

export const workspaceProvisioningOpsQuery = (
  config: ApiConfig,
  wsId: string,
  params?: ListProvisioningOperationsParams,
) =>
  queryOptions({
    queryKey: qk.workspaceProvisioningOps(config, wsId, params),
    queryFn: ({ signal }) =>
      listProvisioningOperations(config, wsId, params, { signal }),
    staleTime: 0,
  });

export const kbActivityQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbActivity(config, kbId),
    queryFn: ({ signal }) => getKbActivity(config, kbId, { signal }),
    staleTime: 0,
  });

export const kbSourcesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbSources(config, kbId),
    queryFn: ({ signal }) => listSources(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbPagesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbPages(config, kbId),
    queryFn: ({ signal }) => listPages(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbJobsQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbJobs(config, kbId),
    queryFn: ({ signal }) => listJobsWithTotal(config, kbId, { signal }),
    staleTime: 0,
  });

export const kbLatestJobHeadQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbLatestJobHead(config, kbId),
    queryFn: ({ signal }) =>
      listJobsPage(config, kbId, { page: 1, pageSize: 1 }, { signal }),
    staleTime: 0,
  });

export const kbJobQuery = (config: ApiConfig, jobId: string) =>
  queryOptions({
    queryKey: qk.kbJob(config, jobId),
    queryFn: ({ signal }) => getJob(config, jobId, { signal }),
    staleTime: 1_000,
  });

export const kbClaimsQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbClaims(config, kbId),
    queryFn: ({ signal }) => getClaims(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbClaimIssuesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbClaimIssues(config, kbId),
    queryFn: ({ signal }) => getClaimIssues(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbRawFilesQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbRawFiles(config, kbId),
    queryFn: ({ signal }) => listRawFiles(config, kbId, { signal }),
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
      getSourceContent(config, kbId, sourceId, { signal }),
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
      listSourceChunks(config, kbId, sourceId, params, { signal }),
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
      listSyncConnections(config, kbId, params, { signal }),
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
      listSyncLogs(config, kbId, connId, params, { signal }),
    staleTime: 0,
  });

export const pageContentQuery = (
  config: ApiConfig,
  kbId: string,
  path: string,
) =>
  queryOptions({
    queryKey: qk.pageContent(config, kbId, path),
    queryFn: ({ signal }) => getPageContent(config, kbId, path, { signal }),
    staleTime: 1_200,
  });

export const pageHistoryQuery = (
  config: ApiConfig,
  kbId: string,
  path: string,
) =>
  queryOptions({
    queryKey: qk.pageHistory(config, kbId, path),
    queryFn: ({ signal }) => getPageHistory(config, kbId, path, { signal }),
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
      getPageDiff(config, kbId, path, from, to, { signal }),
    staleTime: 1_200,
  });

export const kbPageLinksQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbPageLinks(config, kbId),
    queryFn: ({ signal }) => getPageLinks(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbQaProfileQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbQaProfile(config, kbId),
    queryFn: ({ signal }) => getKbQaProfile(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbFaqsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListKbFaqsParams,
) =>
  queryOptions({
    queryKey: qk.kbFaqs(config, kbId, params),
    queryFn: ({ signal }) => listKbFaqs(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbProposalsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListKbProposalsParams,
) =>
  queryOptions({
    queryKey: qk.kbProposals(config, kbId, params),
    queryFn: ({ signal }) => listKbProposals(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbProposalQuery = (
  config: ApiConfig,
  kbId: string,
  proposalId: string,
) =>
  queryOptions({
    queryKey: qk.kbProposal(config, kbId, proposalId),
    queryFn: ({ signal }) =>
      getKbProposal(config, kbId, proposalId, { signal }),
    staleTime: 0,
  });

export const kbFeedbackQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListKbFeedbackParams,
) =>
  queryOptions({
    queryKey: qk.kbFeedback(config, kbId, params),
    queryFn: ({ signal }) => listKbFeedback(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbLintQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbLint(config, kbId),
    queryFn: ({ signal }) => lintKnowledgeBase(config, kbId, { signal }),
    staleTime: 0,
  });

export const kbRequestsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListKnowledgeRequestsParams,
) =>
  queryOptions({
    queryKey: qk.kbRequests(config, kbId, params),
    queryFn: ({ signal }) =>
      listKnowledgeRequests(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbRequestQuery = (
  config: ApiConfig,
  kbId: string,
  requestId: string,
  scope?: "mine" | "team",
) =>
  queryOptions({
    queryKey: qk.kbRequest(config, kbId, requestId, scope),
    queryFn: ({ signal }) =>
      getKnowledgeRequest(config, kbId, requestId, scope, { signal }),
    staleTime: 0,
  });

export const kbScenariosQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbScenarios(config, kbId),
    queryFn: ({ signal }) => listScenarios(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbScenarioEvidenceQuery = (
  config: ApiConfig,
  kbId: string,
  params: ReadScenarioEvidence,
) =>
  queryOptions({
    queryKey: qk.kbScenarioEvidence(config, kbId, params),
    queryFn: ({ signal }) =>
      readScenarioEvidence(config, kbId, params, { signal }),
    staleTime: 1_200,
  });

export const kbPageSampleQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbPageSample(config, kbId),
    queryFn: ({ signal }) => getPageSample(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbSourceSampleQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbSourceSample(config, kbId),
    queryFn: ({ signal }) => getSourceSample(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbAuditsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: PaginationQuery,
) =>
  queryOptions({
    queryKey: qk.kbAudits(config, kbId, params),
    queryFn: ({ signal }) =>
      listScenarioAudits(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbAuditQuery = (
  config: ApiConfig,
  kbId: string,
  auditId: string,
) =>
  queryOptions({
    queryKey: qk.kbAudit(config, kbId, auditId),
    queryFn: ({ signal }) =>
      getScenarioAudit(config, kbId, auditId, { signal }),
    staleTime: 0,
  });

export const kbLedgersQuery = (
  config: ApiConfig,
  kbId: string,
  params?: ListLedgersQuery,
) =>
  queryOptions({
    queryKey: qk.kbLedgers(config, kbId, params),
    queryFn: ({ signal }) => listLedgers(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbLedgerQuery = (
  config: ApiConfig,
  kbId: string,
  ledgerId: string,
) =>
  queryOptions({
    queryKey: qk.kbLedger(config, kbId, ledgerId),
    queryFn: ({ signal }) => getLedger(config, kbId, ledgerId, { signal }),
    staleTime: 0,
  });

export const kbWikiGraphQuery = (config: ApiConfig, kbId: string) =>
  queryOptions({
    queryKey: qk.kbWikiGraph(config, kbId),
    queryFn: ({ signal }) => getGraph(config, kbId, { signal }),
    staleTime: 1_200,
  });

export const kbBusinessGraphQuery = (
  config: ApiConfig,
  kbId: string,
  params?: BusinessGraphQuery,
) =>
  queryOptions({
    queryKey: qk.kbBusinessGraph(config, kbId, params),
    queryFn: ({ signal }) => getBusinessGraph(config, kbId, params, { signal }),
    staleTime: 1_200,
  });

export const kbImpactQuery = (
  config: ApiConfig,
  kbId: string,
  params: ImpactAnalysisQuery,
) =>
  queryOptions({
    queryKey: qk.kbImpact(config, kbId, params),
    queryFn: ({ signal }) => analyzeImpact(config, kbId, params, { signal }),
    staleTime: 1_200,
  });

export const kbEvalSuitesQuery = (
  config: ApiConfig,
  kbId: string,
  params?: PaginationQuery,
) =>
  queryOptions({
    queryKey: qk.kbEvalSuites(config, kbId, params),
    queryFn: ({ signal }) => listEvalSuites(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbScenarioEvaluationsQuery = (
  config: ApiConfig,
  kbId: string,
  params?: number,
) =>
  queryOptions({
    queryKey: qk.kbScenarioEvaluations(config, kbId, params),
    queryFn: ({ signal }) =>
      getScenarioEvaluations(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbScenarioEvaluationQuery = (
  config: ApiConfig,
  kbId: string,
  evalId: string,
) =>
  queryOptions({
    queryKey: qk.kbScenarioEvaluation(config, kbId, evalId),
    queryFn: ({ signal }) =>
      getScenarioEvaluation(config, kbId, evalId, { signal }),
    staleTime: 0,
  });

export const kbBenchmarksQuery = (
  config: ApiConfig,
  kbId: string,
  params?: PaginationQuery,
) =>
  queryOptions({
    queryKey: qk.kbBenchmarks(config, kbId, params),
    queryFn: ({ signal }) => listBenchmarks(config, kbId, params, { signal }),
    staleTime: 0,
  });

export const kbBenchmarkQuery = (
  config: ApiConfig,
  kbId: string,
  runId: string,
) =>
  queryOptions({
    queryKey: qk.kbBenchmark(config, kbId, runId),
    queryFn: ({ signal }) => getBenchmark(config, kbId, runId, { signal }),
    staleTime: 0,
  });

export type WorkspaceGovLock = "manage_revoked" | "access_revoked";

let globalResetEpoch = 0;
const kbPurgeEpochs = new Map<string, number>();
const pageWriteDeniedScopes = new Set<string>();
const pageWriteDeniedListeners = new Set<() => void>();
const workspaceGovLocks = new Map<string, WorkspaceGovLock>();
const workspaceGovLockListeners = new Set<() => void>();

function bumpKbPurgeEpoch(scope: string): void {
  kbPurgeEpochs.set(scope, (kbPurgeEpochs.get(scope) ?? 0) + 1);
}

function notifyPageWriteDenied(): void {
  pageWriteDeniedListeners.forEach((listener) => {
    listener();
  });
}

function notifyWorkspaceGovLock(): void {
  workspaceGovLockListeners.forEach((listener) => {
    listener();
  });
}

export function subscribeWorkspaceGovLock(listener: () => void): () => void {
  workspaceGovLockListeners.add(listener);
  return () => {
    workspaceGovLockListeners.delete(listener);
  };
}

export function getWorkspaceGovLock(
  config: ApiConfig,
  wsId: string,
): WorkspaceGovLock | null {
  return (
    workspaceGovLocks.get(`${getApiConnectionScope(config)}:${wsId}`) ?? null
  );
}

export function setWorkspaceGovLock(
  config: ApiConfig,
  wsId: string,
  lock: WorkspaceGovLock | null,
): void {
  const key = `${getApiConnectionScope(config)}:${wsId}`;
  if (lock !== null) {
    bumpKbPurgeEpoch(key);
    if (workspaceGovLocks.get(key) === lock) return;
    workspaceGovLocks.set(key, lock);
    notifyWorkspaceGovLock();
  } else if (workspaceGovLocks.delete(key)) {
    notifyWorkspaceGovLock();
  }
}

export function subscribeKbPageWriteDenied(listener: () => void): () => void {
  pageWriteDeniedListeners.add(listener);
  return () => {
    pageWriteDeniedListeners.delete(listener);
  };
}

export function isKbPageWriteDenied(config: ApiConfig, kbId: string): boolean {
  return pageWriteDeniedScopes.has(`${getApiConnectionScope(config)}:${kbId}`);
}

export function setKbPageWriteDenied(
  config: ApiConfig,
  kbId: string,
  denied: boolean,
): void {
  const key = `${getApiConnectionScope(config)}:${kbId}`;
  if (denied) {
    bumpKbPurgeEpoch(key);
    if (pageWriteDeniedScopes.has(key)) return;
    pageWriteDeniedScopes.add(key);
    notifyPageWriteDenied();
  } else if (pageWriteDeniedScopes.delete(key)) {
    notifyPageWriteDenied();
  }
}

export function captureCacheGuard(
  config?: ApiConfig,
  kbId?: string,
): () => boolean {
  const authEpoch = getAuthSessionEpoch();
  const resetEpoch = globalResetEpoch;
  if (config && kbId) {
    const scope = `${getApiConnectionScope(config)}:${kbId}`;
    const kbEpoch = kbPurgeEpochs.get(scope) ?? 0;
    return () =>
      getAuthSessionEpoch() === authEpoch &&
      globalResetEpoch === resetEpoch &&
      (kbPurgeEpochs.get(scope) ?? 0) === kbEpoch;
  }
  const snapshot = new Map(kbPurgeEpochs);
  return () =>
    getAuthSessionEpoch() === authEpoch &&
    globalResetEpoch === resetEpoch &&
    kbPurgeEpochs.size === snapshot.size &&
    [...kbPurgeEpochs.entries()].every(
      ([key, value]) => snapshot.get(key) === value,
    );
}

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
  bumpKbPurgeEpoch(`${scope}:${kbId}`);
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

export function purgeQueryFamily(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  predicate?: (query: { queryKey: readonly unknown[] }) => boolean,
): void {
  if (
    typeof queryKey[0] === "string" &&
    queryKey[1] === "kb" &&
    typeof queryKey[2] === "string"
  ) {
    bumpKbPurgeEpoch(`${queryKey[0]}:${queryKey[2]}`);
  } else {
    globalResetEpoch += 1;
  }
  const purgeAll = () => {
    clearPurgedQueries(
      queryClient.getQueryCache().findAll({ queryKey, predicate }),
    );
  };
  purgeAll();
  void queryClient
    .cancelQueries({ queryKey, predicate }, { revert: false })
    .then(purgeAll);
}

export async function invalidateQueryFamily(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  predicate?: (query: { queryKey: readonly unknown[] }) => boolean,
): Promise<void> {
  await queryClient.cancelQueries(
    {
      queryKey,
      predicate: (q) =>
        (!predicate || predicate(q)) &&
        q.state.fetchStatus === "fetching" &&
        q.state.data === undefined,
    },
    { revert: false },
  );
  await queryClient.invalidateQueries({ queryKey, predicate });
}

export function purgeKbPageWriteCaches(
  queryClient: QueryClient,
  config: ApiConfig,
  kbId: string,
): void {
  const scope = getApiConnectionScope(config);
  setKbPageWriteDenied(config, kbId, true);
  purgeQueryFamily(queryClient, qk.kbScenarioEvaluations(config, kbId));
  purgeQueryFamily(queryClient, [scope, "kb", kbId, "scenario-evaluation"]);
  purgeQueryFamily(queryClient, qk.kbFeedback(config, kbId));
  purgeQueryFamily(
    queryClient,
    qk.kbRequests(config, kbId),
    (q) => (q.queryKey[4] as { scope?: string } | undefined)?.scope === "team",
  );
  purgeQueryFamily(
    queryClient,
    [scope, "kb", kbId, "request"],
    (q) => q.queryKey[5] === "team",
  );
}

export function purgeKbSyncCache(
  queryClient: QueryClient,
  config: ApiConfig,
  kbId: string,
): void {
  purgeQueryFamily(queryClient, qk.kbSync(config, kbId));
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
  const tasks = [invalidateQueryFamily(queryClient, kbKey, matchesKb)];
  if (wsId) {
    tasks.push(
      invalidateQueryFamily(queryClient, qk.workspaceOverview(config, wsId)),
      invalidateQueryFamily(queryClient, qk.workspaceKbs(config, wsId)),
    );
  }
  await Promise.all(tasks);
}

export function purgeWorkspacePrivilegedCaches(
  queryClient: QueryClient,
  config: ApiConfig,
  wsId: string,
  includeWorkspaceRead: boolean,
): void {
  purgeQueryFamily(queryClient, qk.workspaceInvitations(config, wsId));
  purgeQueryFamily(queryClient, qk.workspaceApiKeys(config, wsId));
  purgeQueryFamily(queryClient, qk.workspaceAuditLogs(config, wsId));
  if (includeWorkspaceRead) {
    purgeQueryFamily(queryClient, qk.workspaceMembers(config, wsId));
    purgeQueryFamily(queryClient, qk.workspaceUsage(config, wsId, 30));
  }
}

export function clearAppQueryCache(queryClient: QueryClient): void {
  globalResetEpoch += 1;
  kbPurgeEpochs.clear();
  const hadDenied = pageWriteDeniedScopes.size > 0;
  pageWriteDeniedScopes.clear();
  const hadGovLocks = workspaceGovLocks.size > 0;
  workspaceGovLocks.clear();
  resetAuthSessionCaches();
  void queryClient.cancelQueries();
  queryClient.clear();
  if (hadDenied) notifyPageWriteDenied();
  if (hadGovLocks) notifyWorkspaceGovLock();
}

export async function resetAppQueryState(
  queryClient: QueryClient,
): Promise<void> {
  globalResetEpoch += 1;
  kbPurgeEpochs.clear();
  const hadDenied = pageWriteDeniedScopes.size > 0;
  pageWriteDeniedScopes.clear();
  const hadGovLocks = workspaceGovLocks.size > 0;
  workspaceGovLocks.clear();
  resetAuthSessionCaches();
  await queryClient.cancelQueries();
  queryClient.clear();
  if (hadDenied) notifyPageWriteDenied();
  if (hadGovLocks) notifyWorkspaceGovLock();
}
