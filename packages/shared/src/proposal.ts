import { z } from "zod";
import { ClaimOperationSchema } from "./claims.js";
import { PaginationMetaSchema } from "./common.js";

export const KB_PROPOSAL_STATUSES = [
  "open",
  "approved",
  "rejected",
  "superseded",
] as const;
export const KbProposalStatusSchema = z.enum(KB_PROPOSAL_STATUSES);
export type KbProposalStatus = z.infer<typeof KbProposalStatusSchema>;

export const OKF_LINT_WARNING_CODES = [
  "broken_link",
  "orphan_page",
  "expired_stale_after",
  "invalid_mermaid",
  "stale_verification",
  "dlp_leak",
  "table_escaped_pipe",
] as const;
export const OkfLintWarningCodeSchema = z.enum(OKF_LINT_WARNING_CODES);
export type OkfLintWarningCode = z.infer<typeof OkfLintWarningCodeSchema>;

export const OkfLintWarningSchema = z.object({
  code: OkfLintWarningCodeSchema,
  page: z.string().min(1),
  message: z.string().min(1),
  target: z.string().optional(),
  staleAfter: z.string().optional(),
});
export type OkfLintWarningDto = z.infer<typeof OkfLintWarningSchema>;

export const KbProposalPreflightSummarySchema = z.object({
  totalClaims: z.number().int().nonnegative(),
  staleCount: z.number().int().nonnegative(),
  unresolvedCount: z.number().int().nonnegative(),
});
export type KbProposalPreflightSummary = z.infer<
  typeof KbProposalPreflightSummarySchema
>;

export const KbProposalSchema = z.object({
  id: z.string().min(1),
  kbId: z.string().min(1),
  workspaceId: z.string().min(1),
  path: z.string().min(1),
  title: z.string(),
  summary: z.string(),
  status: KbProposalStatusSchema,
  baseVersionHash: z.string().nullable(),
  proposedMarkdown: z.string(),
  diffText: z.string(),
  lintWarnings: z.array(OkfLintWarningSchema),
  preflightSummary: KbProposalPreflightSummarySchema.nullable(),
  proposerUserId: z.string().nullable(),
  proposerEmail: z.string().nullable(),
  proposerKeyId: z.string().nullable(),
  proposerKind: z.string().min(1),
  reviewerUserId: z.string().nullable(),
  reviewerEmail: z.string().nullable(),
  reviewNote: z.string().nullable(),
  appliedCommitSha: z.string().nullable(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  reviewedAt: z.string().nullable(),
});
export type KbProposal = z.infer<typeof KbProposalSchema>;

export const KbProposalListResponseSchema = z.object({
  items: z.array(KbProposalSchema),
  pagination: PaginationMetaSchema,
  openCount: z.number().int().nonnegative(),
});
export type KbProposalListResponse = z.infer<
  typeof KbProposalListResponseSchema
>;

export const CreateProposalInputSchema = z.object({
  path: z.string().min(1),
  markdown: z.string().min(1),
  summary: z.string().max(400).optional(),
  baseVersionHash: z.string().optional(),
  claimOps: z.array(ClaimOperationSchema).optional(),
});
export type CreateProposalInput = z.infer<typeof CreateProposalInputSchema>;

export const ReviewProposalInputSchema = z.object({
  note: z.string().max(1000).optional(),
  force: z.boolean().optional(),
});
export type ReviewProposalInput = z.infer<typeof ReviewProposalInputSchema>;

export const CheckDiffHunkSchema = z.object({
  start: z.number().int().min(1),
  end: z.number().int().min(1),
});
export type CheckDiffHunk = z.infer<typeof CheckDiffHunkSchema>;

export const CheckDiffChangedFileSchema = z.object({
  path: z.string().min(1),
  deleted: z.boolean().optional(),
  hunks: z.array(CheckDiffHunkSchema).optional(),
});
export type CheckDiffChangedFile = z.infer<typeof CheckDiffChangedFileSchema>;

export const CheckDiffRequestSchema = z.object({
  gitDiff: z.string().optional(),
  changedFiles: z.array(CheckDiffChangedFileSchema).optional(),
  includePrompt: z.boolean().optional(),
});
export type CheckDiffRequest = z.infer<typeof CheckDiffRequestSchema>;

export const DIFF_AFFECTED_CLAIM_REASONS = [
  "line_overlap",
  "file_changed",
  "file_deleted",
] as const;
export const DiffAffectedClaimReasonSchema = z.enum(
  DIFF_AFFECTED_CLAIM_REASONS,
);
export type DiffAffectedClaimReason = z.infer<
  typeof DiffAffectedClaimReasonSchema
>;

export const DiffAffectedClaimSchema = z.object({
  claimId: z.string().min(1),
  statement: z.string(),
  evidenceUri: z.string().min(1),
  reason: DiffAffectedClaimReasonSchema,
});
export type DiffAffectedClaim = z.infer<typeof DiffAffectedClaimSchema>;

export const DiffAffectedPageSchema = z.object({
  path: z.string().min(1),
  title: z.string(),
  status: z.string(),
  verifiedCount: z.number().int().nonnegative(),
  affectedClaims: z.array(DiffAffectedClaimSchema),
  matchedSources: z.array(z.string()),
  suggestedAction: z.string(),
});
export type DiffAffectedPage = z.infer<typeof DiffAffectedPageSchema>;

export const CheckDiffResponseSchema = z.object({
  kbId: z.string().min(1),
  kbName: z.string(),
  checkedFiles: z.array(z.string()),
  affectedPages: z.array(DiffAffectedPageSchema),
  hasDrift: z.boolean(),
  totalAffectedPages: z.number().int().nonnegative(),
  totalAffectedClaims: z.number().int().nonnegative(),
  repairPrompt: z.string().optional(),
});
export type CheckDiffResponse = z.infer<typeof CheckDiffResponseSchema>;
