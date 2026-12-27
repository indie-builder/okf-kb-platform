import { z } from "zod";
import { PaginationMetaSchema } from "./common.js";

export const BUILTIN_CONNECTOR_TYPES = [
  "github",
  "gitlab",
  "feishu",
  "lark",
] as const;
export const BuiltinConnectorTypeSchema = z.enum(BUILTIN_CONNECTOR_TYPES);
export type BuiltinConnectorType = z.infer<typeof BuiltinConnectorTypeSchema>;

export const ExternalConnectorTypeSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/u);
export type ExternalConnectorType = z.infer<typeof ExternalConnectorTypeSchema>;

export const SYNC_MODES = ["incremental", "full"] as const;
export const SyncModeSchema = z.enum(SYNC_MODES);
export type SyncMode = z.infer<typeof SyncModeSchema>;

export const SYNC_CONNECTION_STATUSES = ["active", "paused", "error"] as const;
export const SyncConnectionStatusSchema = z.enum(SYNC_CONNECTION_STATUSES);
export type SyncConnectionStatus = z.infer<typeof SyncConnectionStatusSchema>;

export const SYNC_RUN_STATUSES = [
  "running",
  "success",
  "partial",
  "failed",
  "canceled",
] as const;
export const SyncRunStatusSchema = z.enum(SYNC_RUN_STATUSES);
export type SyncRunStatus = z.infer<typeof SyncRunStatusSchema>;

export const SYNC_TRIGGERS = ["manual", "schedule", "webhook"] as const;
export const SyncTriggerSchema = z.enum(SYNC_TRIGGERS);
export type SyncTrigger = z.infer<typeof SyncTriggerSchema>;

export const CONNECTOR_CONFIG_FIELD_TYPES = [
  "text",
  "secret",
  "url",
  "select",
  "string-list",
  "boolean",
] as const;
export const ConnectorConfigFieldTypeSchema = z.enum(
  CONNECTOR_CONFIG_FIELD_TYPES,
);
export type ConnectorConfigFieldType = z.infer<
  typeof ConnectorConfigFieldTypeSchema
>;

export const ConnectorConfigFieldOptionSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
});
export type ConnectorConfigFieldOption = z.infer<
  typeof ConnectorConfigFieldOptionSchema
>;

export const CONNECTOR_CONFIG_FIELD_GROUPS = [
  "auth",
  "scope",
  "advanced",
] as const;
export const ConnectorConfigFieldGroupSchema = z.enum(
  CONNECTOR_CONFIG_FIELD_GROUPS,
);
export type ConnectorConfigFieldGroup = z.infer<
  typeof ConnectorConfigFieldGroupSchema
>;

export const ConnectorConfigFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: ConnectorConfigFieldTypeSchema,
  group: ConnectorConfigFieldGroupSchema.optional(),
  required: z.boolean(),
  placeholder: z.string().optional(),
  helpText: z.string().optional(),
  defaultValue: z.union([z.string(), z.boolean()]).optional(),
  options: z.array(ConnectorConfigFieldOptionSchema).optional(),
});
export type ConnectorConfigField = z.infer<typeof ConnectorConfigFieldSchema>;

export const CONNECTOR_PLUGIN_CATEGORIES = [
  "git",
  "docs",
  "cloud-drive",
  "custom",
] as const;
export const ConnectorPluginCategorySchema = z.enum(
  CONNECTOR_PLUGIN_CATEGORIES,
);
export type ConnectorPluginCategory = z.infer<
  typeof ConnectorPluginCategorySchema
>;

export const ConnectorPluginCapabilitiesSchema = z.object({
  incremental: z.boolean(),
  browse: z.boolean(),
  deletions: z.boolean(),
  webhook: z.boolean(),
});
export type ConnectorPluginCapabilities = z.infer<
  typeof ConnectorPluginCapabilitiesSchema
>;

export const ConnectorPluginManifestSchema = z.object({
  id: ExternalConnectorTypeSchema,
  name: z.string().min(1),
  description: z.string(),
  category: ConnectorPluginCategorySchema,
  uriScheme: z.string().min(1),
  capabilities: ConnectorPluginCapabilitiesSchema,
  configFields: z.array(ConnectorConfigFieldSchema),
});
export type ConnectorPluginManifest = z.infer<
  typeof ConnectorPluginManifestSchema
>;

export const ConnectorPluginListResponseSchema = z.object({
  plugins: z.array(ConnectorPluginManifestSchema),
});
export type ConnectorPluginListResponse = z.infer<
  typeof ConnectorPluginListResponseSchema
>;

export const GitHubSyncConfigSchema = z.looseObject({
  repoUrl: z.string().min(1).optional(),
  baseUrl: z.string().min(1).optional(),
  owner: z.string().min(1),
  repo: z.string().min(1),
  branch: z.string().min(1).optional(),
  pathPrefixes: z.array(z.string().min(1)).optional(),
  includeExtensions: z.array(z.string().min(1)).optional(),
  token: z.string().optional(),
  webhookSecret: z.string().optional(),
});
export type GitHubSyncConfig = z.infer<typeof GitHubSyncConfigSchema>;

export const GitLabSyncConfigSchema = z.looseObject({
  repoUrl: z.string().min(1).optional(),
  baseUrl: z.string().min(1).optional(),
  projectId: z.union([z.string().min(1), z.number().int().positive()]),
  branch: z.string().min(1).optional(),
  pathPrefixes: z.array(z.string().min(1)).optional(),
  includeExtensions: z.array(z.string().min(1)).optional(),
  token: z.string().optional(),
  webhookSecret: z.string().optional(),
});
export type GitLabSyncConfig = z.infer<typeof GitLabSyncConfigSchema>;

export const FeishuSyncConfigSchema = z.looseObject({
  baseUrl: z.string().min(1).optional(),
  spaceId: z.string().min(1).optional(),
  folderToken: z.string().min(1).optional(),
  documentIds: z.array(z.string().min(1)).optional(),
  appId: z.string().min(1).optional(),
  appSecret: z.string().optional(),
  accessToken: z.string().optional(),
});
export type FeishuSyncConfig = z.infer<typeof FeishuSyncConfigSchema>;

export const ExternalSyncConfigInputSchema = z.record(z.string(), z.unknown());
export type ExternalSyncConfigInput = z.infer<
  typeof ExternalSyncConfigInputSchema
>;

export const CreateSyncConnectionInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  type: ExternalConnectorTypeSchema,
  config: ExternalSyncConfigInputSchema,
  syncMode: SyncModeSchema.optional(),
  syncSchedule: z.string().trim().min(1).max(120).nullable().optional(),
  autoCompile: z.boolean().optional(),
  syncDeletions: z.boolean().optional(),
});
export type CreateSyncConnectionInput = z.infer<
  typeof CreateSyncConnectionInputSchema
>;

export const UpdateSyncConnectionInputSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  config: ExternalSyncConfigInputSchema.optional(),
  status: SyncConnectionStatusSchema.optional(),
  syncMode: SyncModeSchema.optional(),
  syncSchedule: z.string().trim().min(1).max(120).nullable().optional(),
  autoCompile: z.boolean().optional(),
  syncDeletions: z.boolean().optional(),
});
export type UpdateSyncConnectionInput = z.infer<
  typeof UpdateSyncConnectionInputSchema
>;

export const SyncConnectionConfigSummarySchema = z.looseObject({
  hasToken: z.boolean(),
  hasAppSecret: z.boolean(),
  hasWebhookSecret: z.boolean().optional(),
});
export type SyncConnectionConfigSummary = z.infer<
  typeof SyncConnectionConfigSummarySchema
>;

export const ExternalSyncConnectionSchema = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  kbId: z.string().min(1),
  name: z.string().min(1),
  type: ExternalConnectorTypeSchema,
  status: SyncConnectionStatusSchema,
  syncMode: SyncModeSchema,
  syncSchedule: z.string().nullable(),
  autoCompile: z.boolean(),
  syncDeletions: z.boolean(),
  configSummary: SyncConnectionConfigSummarySchema,
  lastSyncAt: z.string().nullable(),
  lastSyncStatus: SyncRunStatusSchema.nullable(),
  lastSyncCursor: z.record(z.string(), z.unknown()).nullable(),
  lastSyncSummary: z.record(z.string(), z.unknown()).nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ExternalSyncConnection = z.infer<
  typeof ExternalSyncConnectionSchema
>;

export const EXTERNAL_RESOURCE_KINDS = [
  "repo",
  "project",
  "space",
  "folder",
  "file",
  "doc",
  "branch",
] as const;
export const ExternalResourceKindSchema = z.enum(EXTERNAL_RESOURCE_KINDS);
export type ExternalResourceKind = z.infer<typeof ExternalResourceKindSchema>;

export const ExternalResourceItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string(),
  kind: ExternalResourceKindSchema,
  url: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type ExternalResourceItem = z.infer<typeof ExternalResourceItemSchema>;

export const SyncRunLogSchema = z.object({
  id: z.string().min(1),
  connectionId: z.string().min(1),
  kbId: z.string().min(1),
  workspaceId: z.string().min(1),
  status: SyncRunStatusSchema,
  trigger: SyncTriggerSchema,
  syncMode: SyncModeSchema,
  itemsAdded: z.number().int().nonnegative(),
  itemsUpdated: z.number().int().nonnegative(),
  itemsDeleted: z.number().int().nonnegative(),
  itemsSkipped: z.number().int().nonnegative(),
  compileJobId: z.string().min(1).nullable(),
  driftIssueCount: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  traceId: z.string().min(1).nullable(),
  startedAt: z.string().min(1),
  finishedAt: z.string().nullable(),
});
export type SyncRunLog = z.infer<typeof SyncRunLogSchema>;

export const TestSyncConnectionInputSchema = z.object({
  type: ExternalConnectorTypeSchema,
  config: ExternalSyncConfigInputSchema,
});
export type TestSyncConnectionInput = z.infer<
  typeof TestSyncConnectionInputSchema
>;

export const TestSyncConnectionResponseSchema = z.object({
  ok: z.boolean(),
  message: z.string().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type TestSyncConnectionResponse = z.infer<
  typeof TestSyncConnectionResponseSchema
>;

export const BrowseSyncResourcesInputSchema = z.object({
  type: ExternalConnectorTypeSchema.optional(),
  config: ExternalSyncConfigInputSchema.optional(),
  parentId: z.string().min(1).optional(),
});
export type BrowseSyncResourcesInput = z.infer<
  typeof BrowseSyncResourcesInputSchema
>;

export const BrowseSyncResourcesResponseSchema = z.object({
  items: z.array(ExternalResourceItemSchema),
});
export type BrowseSyncResourcesResponse = z.infer<
  typeof BrowseSyncResourcesResponseSchema
>;

export const TriggerSyncRunInputSchema = z.object({
  syncMode: SyncModeSchema.optional(),
  trigger: SyncTriggerSchema.optional(),
});
export type TriggerSyncRunInput = z.infer<typeof TriggerSyncRunInputSchema>;

export const SyncConnectionListResponseSchema = z.object({
  connections: z.array(ExternalSyncConnectionSchema),
  pagination: PaginationMetaSchema.optional(),
});
export type SyncConnectionListResponse = z.infer<
  typeof SyncConnectionListResponseSchema
>;

export const SyncRunLogListResponseSchema = z.object({
  logs: z.array(SyncRunLogSchema),
  pagination: PaginationMetaSchema.optional(),
});
export type SyncRunLogListResponse = z.infer<
  typeof SyncRunLogListResponseSchema
>;
