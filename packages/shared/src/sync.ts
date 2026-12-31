import { z } from "zod";
import {
  E,
  arr as a,
  ew,
  lo,
  n,
  o,
  obj,
  pi,
  rec,
  s,
  s1,
  trim,
  uni,
  wrap,
} from "./_z.js";
import type { I } from "./_z.js";
import { PaginationMetaSchema } from "./common.js";
import { CompileJobSchema } from "./okf.js";
import { KnowledgeBaseSchema } from "./tenant.js";

export const [BUILTIN_CONNECTOR_TYPES, BuiltinConnectorTypeSchema] = E(
  "github gitlab feishu lark web-crawl",
);
export type BuiltinConnectorType = I<typeof BuiltinConnectorTypeSchema>;
export const ExternalConnectorTypeSchema = trim(64).regex(
  /^[a-z0-9][a-z0-9_-]*$/u,
);
export type ExternalConnectorType = I<typeof ExternalConnectorTypeSchema>;
export const [SYNC_MODES, SyncModeSchema] = E("incremental full");
export type SyncMode = I<typeof SyncModeSchema>;
export const [SYNC_CONNECTION_STATUSES, SyncConnectionStatusSchema] = E(
  "active paused error",
);
export type SyncConnectionStatus = I<typeof SyncConnectionStatusSchema>;
export const [SYNC_RUN_STATUSES, SyncRunStatusSchema] = E(
  "running success partial failed canceled",
);
export type SyncRunStatus = I<typeof SyncRunStatusSchema>;
export const [SYNC_TRIGGERS, SyncTriggerSchema] = E("manual schedule webhook");
export type SyncTrigger = I<typeof SyncTriggerSchema>;
export const [CONNECTOR_CONFIG_FIELD_TYPES, ConnectorConfigFieldTypeSchema] = E(
  "text secret url select string-list boolean",
);
export type ConnectorConfigFieldType = I<typeof ConnectorConfigFieldTypeSchema>;
const cfOpt = o("value:s1 label:s1");
export const ConnectorConfigFieldOptionSchema = cfOpt;
export type ConnectorConfigFieldOption = I<typeof cfOpt>;
export const [CONNECTOR_CONFIG_FIELD_GROUPS, ConnectorConfigFieldGroupSchema] =
  E("auth scope advanced");
export type ConnectorConfigFieldGroup = I<
  typeof ConnectorConfigFieldGroupSchema
>;
export const ConnectorConfigFieldSchema = o(
  "key:s1 label:s1 required:b placeholder:s? helpText:s?",
  {
    type: ConnectorConfigFieldTypeSchema,
    group: ConnectorConfigFieldGroupSchema.optional(),
    defaultValue: uni([s, o("a:b").shape.a]).optional(),
    options: a(cfOpt).optional(),
  },
);
export type ConnectorConfigField = I<typeof ConnectorConfigFieldSchema>;
export const [CONNECTOR_PLUGIN_CATEGORIES, ConnectorPluginCategorySchema] = E(
  "git docs cloud-drive custom",
);
export type ConnectorPluginCategory = I<typeof ConnectorPluginCategorySchema>;
const cap = o("incremental:b browse:b deletions:b webhook:b");
export const ConnectorPluginCapabilitiesSchema = cap;
export type ConnectorPluginCapabilities = I<typeof cap>;
export const ConnectorPluginManifestSchema = o(
  "name:s1 description:s uriScheme:s1",
  {
    id: ExternalConnectorTypeSchema,
    category: ConnectorPluginCategorySchema,
    capabilities: cap,
    configFields: a(ConnectorConfigFieldSchema),
  },
);
export type ConnectorPluginManifest = I<typeof ConnectorPluginManifestSchema>;
const plRes = wrap("plugins", ConnectorPluginManifestSchema);
export const ConnectorPluginListResponseSchema = plRes;
export type ConnectorPluginListResponse = I<typeof plRes>;
const gitBase =
  "repoUrl:s1? baseUrl:s1? branch:s1? pathPrefixes:s1A? includeExtensions:s1A? token:s? webhookSecret:s?";
export const GitHubSyncConfigSchema = lo(`${gitBase} owner:s1 repo:s1`);
export type GitHubSyncConfig = I<typeof GitHubSyncConfigSchema>;
export const GitLabSyncConfigSchema = lo(gitBase, { projectId: uni([s1, pi]) });
export type GitLabSyncConfig = I<typeof GitLabSyncConfigSchema>;
export const FeishuSyncConfigSchema = lo(
  "baseUrl:s1? spaceId:s1? wikiNodeTokens:s1A? folderToken:s1? documentIds:s1A? appId:s1? appSecret:s? accessToken:s?",
);
export type FeishuSyncConfig = I<typeof FeishuSyncConfigSchema>;
const webCrawlSeedUrl = s
  .trim()
  .min(1)
  .max(2048)
  .pipe(z.url({ protocol: /^https?$/u }))
  .refine((val) => /^https?:\/\/[^/\s\\]/iu.test(val), {
    message: "Only http(s) URLs with a hostname are allowed.",
  })
  .refine((val) => !/^https?:\/\/[^/?#\\]*@/iu.test(val), {
    message: "URLs with embedded credentials are not allowed.",
  });
const webCrawlNonEmpty = s.trim().min(1);
export const WebCrawlSyncConfigSchema = obj({
  seedUrls: a(webCrawlSeedUrl).min(1).max(20),
  allowedHosts: a(webCrawlNonEmpty).optional(),
  allowedPathPrefixes: a(webCrawlNonEmpty).optional(),
  deniedPathSubstrings: a(webCrawlNonEmpty).optional(),
  maxDepth: n.int().min(0).max(5).default(2),
  maxPages: n.int().min(1).max(200).default(30),
  maxPageBytes: n.int().min(4096).max(2097152).default(524288),
  timeoutMs: n.int().min(1000).max(30000).default(10000),
}).strict();
export type WebCrawlSyncConfig = I<typeof WebCrawlSyncConfigSchema>;
export const ExternalSyncConfigInputSchema = rec;
export type ExternalSyncConfigInput = I<typeof ExternalSyncConfigInputSchema>;
const autoEvalSuiteId = s.trim().min(1).nullable().optional();
const crSync = o(
  "name:t160 config:rec syncSchedule:t120~? autoCompile:b? autoGenerateScenarios:b? syncDeletions:b?",
  {
    type: ExternalConnectorTypeSchema,
    syncMode: SyncModeSchema.optional(),
    autoEvalSuiteId,
  },
);
export const CreateSyncConnectionInputSchema = crSync;
export type CreateSyncConnectionInput = I<typeof crSync>;
const upSync = crSync
  .omit({ type: true })
  .partial()
  .extend({ status: ew("active paused").optional() });
export const UpdateSyncConnectionInputSchema = upSync;
export type UpdateSyncConnectionInput = I<typeof upSync>;
const cfgSum = lo("hasToken:b hasAppSecret:b hasWebhookSecret:b?");
export const SyncConnectionConfigSummarySchema = cfgSum;
export type SyncConnectionConfigSummary = I<typeof cfgSum>;
export const ExternalSyncConnectionSchema = o(
  "id:s1 workspaceId:s1 kbId:s1 name:s1 sourceIdentityKey:s~? syncSchedule:s~ autoCompile:b autoGenerateScenarios:b? syncDeletions:b lastSyncAt:s~ lastSyncCursor:rec~ lastSyncSummary:rec~ errorMessage:s~ createdAt:s1 updatedAt:s1",
  {
    type: ExternalConnectorTypeSchema,
    status: SyncConnectionStatusSchema,
    syncMode: SyncModeSchema,
    configSummary: cfgSum,
    lastSyncStatus: SyncRunStatusSchema.nullable(),
    autoEvalSuiteId,
  },
);
export type ExternalSyncConnection = I<typeof ExternalSyncConnectionSchema>;
export const [EXTERNAL_RESOURCE_KINDS, ExternalResourceKindSchema] = E(
  "repo project space folder file doc branch",
);
export type ExternalResourceKind = I<typeof ExternalResourceKindSchema>;
export const ExternalResourceItemSchema = o(
  "id:s1 name:s1 path:s url:s? updatedAt:s?",
  { kind: ExternalResourceKindSchema },
);
export type ExternalResourceItem = I<typeof ExternalResourceItemSchema>;
export const SyncRunLogSchema = o(
  "id:s1 connectionId:s1 kbId:s1 workspaceId:s1 itemsAdded:nni itemsUpdated:nni itemsDeleted:nni itemsSkipped:nni compileJobId:s1~ driftIssueCount:nni errorMessage:s~ traceId:s1~ startedAt:s1 finishedAt:s~",
  {
    status: SyncRunStatusSchema,
    trigger: SyncTriggerSchema,
    syncMode: SyncModeSchema,
  },
);
export type SyncRunLog = I<typeof SyncRunLogSchema>;
export const TestSyncConnectionInputSchema = o("config:rec", {
  type: ExternalConnectorTypeSchema,
});
export type TestSyncConnectionInput = I<typeof TestSyncConnectionInputSchema>;
const testRes = o("ok:b message:s? details:rec?");
export const TestSyncConnectionResponseSchema = testRes;
export type TestSyncConnectionResponse = I<typeof testRes>;
export const BrowseSyncResourcesInputSchema =
  TestSyncConnectionInputSchema.partial().extend(o("parentId:s1?").shape);
export type BrowseSyncResourcesInput = I<typeof BrowseSyncResourcesInputSchema>;
const brRes = wrap("items", ExternalResourceItemSchema);
export const BrowseSyncResourcesResponseSchema = brRes;
export type BrowseSyncResourcesResponse = I<typeof brRes>;
export const TriggerSyncRunInputSchema = obj({
  syncMode: SyncModeSchema.optional(),
  trigger: SyncTriggerSchema.optional(),
});
export type TriggerSyncRunInput = I<typeof TriggerSyncRunInputSchema>;
const connList = obj({
  connections: a(ExternalSyncConnectionSchema),
  pagination: PaginationMetaSchema.optional(),
});
export const SyncConnectionListResponseSchema = connList;
export type SyncConnectionListResponse = I<typeof connList>;
export const SyncRunLogListResponseSchema = obj({
  logs: a(SyncRunLogSchema),
  pagination: PaginationMetaSchema.optional(),
});
export type SyncRunLogListResponse = I<typeof SyncRunLogListResponseSchema>;
export const [PROVISION_RUN_STATUSES, ProvisionRunStatusSchema] = E(
  "queued syncing compiling generating_scenarios completed partial failed",
);
export type ProvisionRunStatus = I<typeof ProvisionRunStatusSchema>;
export const [PROVISION_STAGE_STATUSES, ProvisionStageStatusSchema] = E(
  "pending running completed skipped failed",
);
export type ProvisionStageStatus = I<typeof ProvisionStageStatusSchema>;
export const [PROVISION_COMPILE_MODES, ProvisionCompileModeSchema] = E(
  "init update full incremental",
);
export type ProvisionCompileMode = I<typeof ProvisionCompileModeSchema>;
const provStage = o("startedAt:s~ finishedAt:s~ detail:s~ error:s~", {
  status: ProvisionStageStatusSchema,
});
export const ProvisionStageSchema = provStage;
export type ProvisionStage = I<typeof provStage>;
const provStages = obj({
  sync: provStage,
  compile: provStage,
  scenarios: provStage,
  eval: provStage.optional(),
});
export const ProvisionStagesSchema = provStages;
export type ProvisionStages = I<typeof provStages>;
const provOp = o(
  "id:s1 workspaceId:s1 kbId:s1 connectionId:s1 sourceIdentityKey:s1 reusedKb:b reusedConnection:b syncRunId:s1~ compileJobId:s1~ evaluatedRevisionSha:s1~ evalEvaluationRunId:s1~? evalBenchmarkRunId:s1~? generatedDomainCount:nni generatedScenarioCount:nni proposalCount:nni errorMessage:s~ traceId:s1~ createdAt:s1 updatedAt:s1 finishedAt:s~",
  {
    connectorType: ExternalConnectorTypeSchema,
    status: ProvisionRunStatusSchema,
    stages: provStages,
  },
);
export const ProvisioningOperationSchema = provOp;
export type ProvisioningOperation = I<typeof provOp>;
const provKbIn = o(
  "config:rec name:t160? description:d500? language:t32? kbId:s1? syncSchedule:t120~? autoCompile:b? autoGenerateScenarios:b? syncDeletions:b?",
  {
    type: ExternalConnectorTypeSchema,
    syncMode: SyncModeSchema.optional(),
    compileMode: ProvisionCompileModeSchema.optional(),
    autoEvalSuiteId,
  },
);
export const ProvisionExternalKbInputSchema = provKbIn;
export type ProvisionExternalKbInput = I<typeof provKbIn>;
const provKbRes = o("deduplicated:b", {
  operation: provOp,
  kb: KnowledgeBaseSchema,
  connection: ExternalSyncConnectionSchema,
  syncRun: SyncRunLogSchema.nullable(),
  compileJob: CompileJobSchema.nullable(),
});
export const ProvisionExternalKbResponseSchema = provKbRes;
export type ProvisionExternalKbResponse = I<typeof provKbRes>;
const provOpList = obj({
  operations: a(provOp),
  pagination: PaginationMetaSchema.optional(),
});
export const ProvisioningOperationListResponseSchema = provOpList;
export type ProvisioningOperationListResponse = I<typeof provOpList>;
const provOpRes = obj({ operation: provOp });
export const ProvisioningOperationResponseSchema = provOpRes;
export type ProvisioningOperationResponse = I<typeof provOpRes>;
