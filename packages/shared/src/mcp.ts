import { z } from "zod";
import { ClaimOperationSchema } from "./claims.js";
import {
  KbAskRequestSchema,
  KbReadRequestSchema,
  KbSearchRequestSchema,
} from "./retrieval.js";
import { DataSourceTypeSchema } from "./sources.js";

export const KbListWorkspacesToolInputSchema = z.object({});
export type KbListWorkspacesToolInput = z.infer<
  typeof KbListWorkspacesToolInputSchema
>;

export const KbListKbsToolInputSchema = z.object({
  workspaceId: z.string().min(1).optional(),
});
export type KbListKbsToolInput = z.infer<typeof KbListKbsToolInputSchema>;

export const KbSearchToolInputSchema = KbSearchRequestSchema;
export type KbSearchToolInput = z.infer<typeof KbSearchToolInputSchema>;

export const KbReadToolInputSchema = KbReadRequestSchema;
export type KbReadToolInput = z.infer<typeof KbReadToolInputSchema>;

export const KbAskToolInputSchema = KbAskRequestSchema.pick({
  kbId: true,
  workspaceId: true,
  question: true,
  maxTurns: true,
  mode: true,
});
export type KbAskToolInput = z.infer<typeof KbAskToolInputSchema>;

export const KbIngestSourceToolInputSchema = z.object({
  kbId: z.string().min(1),
  type: DataSourceTypeSchema,
  name: z.string().min(1).max(255),
  uri: z.string().min(1).max(2048).optional(),
  content: z.string().optional(),
  contentBase64: z.string().optional(),
  mimeType: z.string().min(1).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type KbIngestSourceToolInput = z.infer<
  typeof KbIngestSourceToolInputSchema
>;

export const KbCompileStatusToolInputSchema = z.object({
  kbId: z.string().min(1),
  jobId: z.string().min(1).optional(),
});
export type KbCompileStatusToolInput = z.infer<
  typeof KbCompileStatusToolInputSchema
>;

export const KbBeginToolInputSchema = z.object({
  kbId: z.string().min(1),
  mode: z.enum(["full", "incremental"]).optional(),
  language: z.string().min(1).max(32).optional(),
});
export type KbBeginToolInput = z.infer<typeof KbBeginToolInputSchema>;

export const KbPlanPageEntrySchema = z.object({
  path: z.string().min(1).max(1000),
  title: z.string().min(1).max(255),
  type: z.string().min(1).max(64).optional(),
  description: z.string().max(1000).optional(),
  sourceIds: z.array(z.string().min(1)).optional(),
});
export type KbPlanPageEntry = z.infer<typeof KbPlanPageEntrySchema>;

export const KbSubmitPlanToolInputSchema = z.object({
  sessionId: z.string().min(1),
  pages: z.array(KbPlanPageEntrySchema).min(1),
  removePages: z.array(z.string().min(1)).optional(),
});
export type KbSubmitPlanToolInput = z.infer<typeof KbSubmitPlanToolInputSchema>;

export const KbNextPageToolInputSchema = z.object({
  sessionId: z.string().min(1),
});
export type KbNextPageToolInput = z.infer<typeof KbNextPageToolInputSchema>;

export const KbInspectPageClaimsToolInputSchema = z.object({
  kbId: z.string().min(1),
  page: z.string().min(1).max(1000),
  sessionId: z.string().min(1).optional(),
});
export type KbInspectPageClaimsToolInput = z.infer<
  typeof KbInspectPageClaimsToolInputSchema
>;

export const KbSubmitPageToolInputSchema = z.object({
  sessionId: z.string().min(1),
  page: z.string().min(1).max(1000),
  markdown: z.string(),
  claims: z.array(ClaimOperationSchema).optional(),
  commitMessage: z.string().min(1).max(500).optional(),
});
export type KbSubmitPageToolInput = z.infer<typeof KbSubmitPageToolInputSchema>;

export const KbFinishToolInputSchema = z.object({
  sessionId: z.string().min(1),
  summary: z.string().max(2000).optional(),
});
export type KbFinishToolInput = z.infer<typeof KbFinishToolInputSchema>;

export const MCP_TOOL_SCHEMAS = {
  kb_list_workspaces: KbListWorkspacesToolInputSchema,
  kb_list_kbs: KbListKbsToolInputSchema,
  kb_search: KbSearchToolInputSchema,
  kb_read: KbReadToolInputSchema,
  kb_ask: KbAskToolInputSchema,
  kb_ingest_source: KbIngestSourceToolInputSchema,
  kb_compile_status: KbCompileStatusToolInputSchema,
  kb_begin: KbBeginToolInputSchema,
  kb_submit_plan: KbSubmitPlanToolInputSchema,
  kb_next_page: KbNextPageToolInputSchema,
  kb_inspect_page_claims: KbInspectPageClaimsToolInputSchema,
  kb_submit_page: KbSubmitPageToolInputSchema,
  kb_finish: KbFinishToolInputSchema,
} as const;

export type McpToolName = keyof typeof MCP_TOOL_SCHEMAS;
