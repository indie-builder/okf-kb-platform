import {
  E,
  arr as a,
  lo,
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

export const [BUILTIN_CONNECTOR_TYPES, BuiltinConnectorTypeSchema] = E(
  "github gitlab feishu lark",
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
export const ExternalSyncConfigInputSchema = rec;
export type ExternalSyncConfigInput = I<typeof ExternalSyncConfigInputSchema>;
const crSync = o(
  "name:t160 config:rec syncSchedule:t120~? autoCompile:b? syncDeletions:b?",
  { type: ExternalConnectorTypeSchema, syncMode: SyncModeSchema.optional() },
);
export const CreateSyncConnectionInputSchema = crSync;
export type CreateSyncConnectionInput = I<typeof crSync>;
const upSync = crSync
  .omit({ type: true })
  .partial()
  .extend({ status: SyncConnectionStatusSchema.optional() });
export const UpdateSyncConnectionInputSchema = upSync;
export type UpdateSyncConnectionInput = I<typeof upSync>;
const cfgSum = lo("hasToken:b hasAppSecret:b hasWebhookSecret:b?");
export const SyncConnectionConfigSummarySchema = cfgSum;
export type SyncConnectionConfigSummary = I<typeof cfgSum>;
export const ExternalSyncConnectionSchema = o(
  "id:s1 workspaceId:s1 kbId:s1 name:s1 syncSchedule:s~ autoCompile:b syncDeletions:b lastSyncAt:s~ lastSyncCursor:rec~ lastSyncSummary:rec~ errorMessage:s~ createdAt:s1 updatedAt:s1",
  {
    type: ExternalConnectorTypeSchema,
    status: SyncConnectionStatusSchema,
    syncMode: SyncModeSchema,
    configSummary: cfgSum,
    lastSyncStatus: SyncRunStatusSchema.nullable(),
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
