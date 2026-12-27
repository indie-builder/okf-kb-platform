import { z } from "zod";

export const DATA_SOURCE_TYPES = [
  "upload",
  "git",
  "url",
  "feishu",
  "notion",
] as const;
export const DataSourceTypeSchema = z.enum(DATA_SOURCE_TYPES);
export type DataSourceType = z.infer<typeof DataSourceTypeSchema>;

export const DATA_SOURCE_STATUSES = [
  "pending",
  "syncing",
  "ready",
  "error",
] as const;
export const DataSourceStatusSchema = z.enum(DATA_SOURCE_STATUSES);
export type DataSourceStatus = z.infer<typeof DataSourceStatusSchema>;

export const DataSourceSchema = z.object({
  id: z.string().min(1),
  kbId: z.string().min(1),
  type: DataSourceTypeSchema,
  name: z.string().min(1),
  uri: z.string().min(1).optional(),
  status: DataSourceStatusSchema,
  config: z.record(z.string(), z.unknown()),
  contentHash: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()),
  lastSyncedAt: z.string().min(1).optional(),
  error: z.string().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type DataSource = z.infer<typeof DataSourceSchema>;

export const CreateDataSourceInputSchema = z.object({
  type: DataSourceTypeSchema,
  name: z.string().min(1).max(255),
  uri: z.string().min(1).max(2048).optional(),
  content: z.string().optional(),
  contentBase64: z.string().optional(),
  mimeType: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type CreateDataSourceInput = z.infer<typeof CreateDataSourceInputSchema>;

export const COMPILE_JOB_STATUSES = [
  "pending",
  "planning",
  "generating",
  "finalizing",
  "complete",
  "failed",
] as const;
export const CompileJobStatusSchema = z.enum(COMPILE_JOB_STATUSES);
export type CompileJobStatus = z.infer<typeof CompileJobStatusSchema>;

export const COMPILE_JOB_TYPES = ["compile", "sync", "verify"] as const;
export const CompileJobTypeSchema = z.enum(COMPILE_JOB_TYPES);
export type CompileJobType = z.infer<typeof CompileJobTypeSchema>;

export const CompileJobSchema = z.object({
  id: z.string().min(1),
  kbId: z.string().min(1),
  workspaceId: z.string().min(1),
  type: CompileJobTypeSchema,
  status: CompileJobStatusSchema,
  progress: z.number().min(0).max(100),
  totalPages: z.number().int().nonnegative().optional(),
  completedPages: z.number().int().nonnegative().optional(),
  currentStep: z.string().optional(),
  message: z.string().optional(),
  error: z.string().optional(),
  startedAt: z.string().min(1).optional(),
  finishedAt: z.string().min(1).optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type CompileJob = z.infer<typeof CompileJobSchema>;

export const TriggerCompileJobInputSchema = z.object({
  type: CompileJobTypeSchema.optional(),
  mode: z.enum(["full", "incremental"]).optional(),
  sourceIds: z.array(z.string().min(1)).optional(),
  language: z.string().min(1).max(32).optional(),
  resumeJobId: z.string().min(1).optional(),
});
export type TriggerCompileJobInput = z.infer<
  typeof TriggerCompileJobInputSchema
>;
