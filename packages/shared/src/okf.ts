import { z } from "zod";

export const OKF_STATUSES = ["draft", "stable", "deprecated"] as const;
export const OkfStatusSchema = z.enum(OKF_STATUSES);
export type OkfStatus = z.infer<typeof OkfStatusSchema>;

export const OkfActorEventSchema = z.object({
  by: z.string().min(1),
  at: z.string().min(1).optional(),
  note: z.string().min(1).max(1000).optional(),
});
export type OkfActorEvent = z.infer<typeof OkfActorEventSchema>;

export const OkfSourceSchema = z.looseObject({
  id: z.string().min(1).optional(),
  resource: z.string().min(1),
  label: z.string().min(1).optional(),
});
export type OkfSource = z.infer<typeof OkfSourceSchema>;

export const OkfPageSchema = z.object({
  path: z.string().min(1),
  title: z.string().min(1),
  type: z.string().min(1),
  description: z.string().optional(),
  tags: z.array(z.string().min(1)),
  status: z.union([OkfStatusSchema, z.string().min(1)]).optional(),
  sources: z.array(OkfSourceSchema),
  verified: z.array(OkfActorEventSchema),
  generated: OkfActorEventSchema.optional(),
  markdown: z.string(),
  versionHash: z.string().min(1),
});
export type OkfPage = z.infer<typeof OkfPageSchema>;

export const OkfPageSummarySchema = OkfPageSchema.omit({ markdown: true });
export type OkfPageSummary = z.infer<typeof OkfPageSummarySchema>;

export const UpsertOkfPageInputSchema = z.object({
  path: z.string().min(1).max(1000),
  markdown: z.string(),
  commitMessage: z.string().min(1).max(500).optional(),
  authorName: z.string().min(1).max(120).optional(),
  authorEmail: z.string().email().optional(),
  expectedVersionHash: z.string().min(1).optional(),
});
export type UpsertOkfPageInput = z.infer<typeof UpsertOkfPageInputSchema>;

export const PageRevisionSchema = z.object({
  sha: z.string().min(1),
  pagePath: z.string().min(1).optional(),
  message: z.string(),
  authorName: z.string().min(1),
  authorEmail: z.string().optional(),
  committedAt: z.string().min(1),
  parentSha: z.string().min(1).optional(),
});
export type PageRevision = z.infer<typeof PageRevisionSchema>;

export const PageDiffSchema = z.object({
  pagePath: z.string().min(1),
  fromSha: z.string().min(1),
  toSha: z.string().min(1),
  unifiedDiff: z.string(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  beforeContent: z.string().optional(),
  afterContent: z.string().optional(),
});
export type PageDiff = z.infer<typeof PageDiffSchema>;

export const RollbackPageInputSchema = z.object({
  targetSha: z.string().min(1),
  message: z.string().min(1).max(500).optional(),
  authorName: z.string().min(1).max(120).optional(),
  authorEmail: z.string().email().optional(),
});
export type RollbackPageInput = z.infer<typeof RollbackPageInputSchema>;
