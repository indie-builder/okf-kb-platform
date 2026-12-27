import { z } from "zod";
import { PaginationMetaSchema } from "./common.js";

export const KbFaqSchema = z.object({
  id: z.string().min(1),
  kbId: z.string().min(1),
  workspaceId: z.string().min(1),
  question: z.string().min(1),
  similarQuestions: z.array(z.string()),
  answer: z.string().min(1),
  sourcePage: z.string().nullable().optional(),
  tags: z.array(z.string()),
  enabled: z.boolean(),
  hitCount: z.number().int().nonnegative(),
  createdBy: z.string().nullable().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type KbFaq = z.infer<typeof KbFaqSchema>;

export const CreateKbFaqInputSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  similarQuestions: z
    .array(z.string().trim().min(1).max(2000))
    .max(50)
    .optional(),
  answer: z.string().trim().min(1).max(50000),
  sourcePage: z.string().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  enabled: z.boolean().optional(),
});
export type CreateKbFaqInput = z.infer<typeof CreateKbFaqInputSchema>;

export const UpdateKbFaqInputSchema = z.object({
  question: z.string().trim().min(1).max(2000).optional(),
  similarQuestions: z
    .array(z.string().trim().min(1).max(2000))
    .max(50)
    .optional(),
  answer: z.string().trim().min(1).max(50000).optional(),
  sourcePage: z.string().max(1000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateKbFaqInput = z.infer<typeof UpdateKbFaqInputSchema>;

export const KbFaqListResponseSchema = z.object({
  items: z.array(KbFaqSchema),
  pagination: PaginationMetaSchema,
});
export type KbFaqListResponse = z.infer<typeof KbFaqListResponseSchema>;

export const USAGE_EVENT_KINDS = [
  "compile",
  "qa",
  "embedding",
  "rerank",
] as const;
export const UsageEventKindSchema = z.enum(USAGE_EVENT_KINDS);
export type UsageEventKind = z.infer<typeof UsageEventKindSchema>;

export const UsageKindBreakdownSchema = z.object({
  kind: UsageEventKindSchema,
  count: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});
export type UsageKindBreakdown = z.infer<typeof UsageKindBreakdownSchema>;

export const UsageKbBreakdownSchema = z.object({
  kbId: z.string().min(1),
  totalEvents: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});
export type UsageKbBreakdown = z.infer<typeof UsageKbBreakdownSchema>;

export const WorkspaceUsageSummarySchema = z.object({
  workspaceId: z.string().min(1),
  periodDays: z.number().int().positive(),
  totalEvents: z.number().int().nonnegative(),
  totalInputTokens: z.number().int().nonnegative(),
  totalOutputTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  monthlyQuotaTokens: z.number().int().nonnegative(),
  quotaExceeded: z.boolean(),
  byKind: z.array(UsageKindBreakdownSchema),
  byKb: z.array(UsageKbBreakdownSchema),
});
export type WorkspaceUsageSummary = z.infer<typeof WorkspaceUsageSummarySchema>;
