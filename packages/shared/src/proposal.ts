import { E, arr as a, en, o } from "./_z.js";
import type { I } from "./_z.js";
import { PaginationMetaSchema } from "./common.js";
import { ClaimOperationSchema } from "./okf.js";

export const [KB_PROPOSAL_STATUSES, KbProposalStatusSchema] = E(
  "open approved rejected superseded",
);
export type KbProposalStatus = I<typeof KbProposalStatusSchema>;
export const OKF_LINT_WARNING_CODES = [
  "broken_link",
  "orphan_page",
  "expired_stale_after",
  "invalid_mermaid",
  "stale_verification",
  "dlp_leak",
  "table_escaped_pipe",
  "dangling_footnote",
  "invalid_attested_computation",
  "reserved_file_frontmatter",
] as const;
export const OkfLintWarningCodeSchema = en(OKF_LINT_WARNING_CODES);
export type OkfLintWarningCode = I<typeof OkfLintWarningCodeSchema>;
export const OkfLintWarningSchema = o(
  "page:s1 message:s1 target:s? staleAfter:s?",
  { code: OkfLintWarningCodeSchema },
);
export type OkfLintWarningDto = I<typeof OkfLintWarningSchema>;
const preflight = o("totalClaims:nni staleCount:nni unresolvedCount:nni");
export const KbProposalPreflightSummarySchema = preflight;
export type KbProposalPreflightSummary = I<typeof preflight>;
export const KbProposalSchema = o(
  "id:s1 kbId:s1 workspaceId:s1 path:s1 title:s summary:s baseVersionHash:s~ proposedMarkdown:s diffText:s proposerUserId:s~ proposerEmail:s~ proposerKeyId:s~ proposerKind:s1 reviewerUserId:s~ reviewerEmail:s~ reviewNote:s~ appliedCommitSha:s~ createdAt:s1 updatedAt:s1 reviewedAt:s~",
  {
    status: KbProposalStatusSchema,
    lintWarnings: a(OkfLintWarningSchema),
    preflightSummary: preflight.nullable(),
  },
);
export type KbProposal = I<typeof KbProposalSchema>;
export const KbProposalListResponseSchema = o("openCount:nni", {
  items: a(KbProposalSchema),
  pagination: PaginationMetaSchema,
});
export type KbProposalListResponse = I<typeof KbProposalListResponseSchema>;
export const CreateProposalInputSchema = o(
  "path:s1 markdown:s1 summary:d400? baseVersionHash:s?",
  { claimOps: a(ClaimOperationSchema).optional() },
);
export type CreateProposalInput = I<typeof CreateProposalInputSchema>;
export const ReviewProposalInputSchema = o("note:d1000? force:b?");
export type ReviewProposalInput = I<typeof ReviewProposalInputSchema>;
export const CheckDiffHunkSchema = o("start:pi end:pi");
export type CheckDiffHunk = I<typeof CheckDiffHunkSchema>;
export const CheckDiffChangedFileSchema = o("path:s1 deleted:b?", {
  hunks: a(CheckDiffHunkSchema).optional(),
});
export type CheckDiffChangedFile = I<typeof CheckDiffChangedFileSchema>;
export const CheckDiffRequestSchema = o("gitDiff:s? includePrompt:b?", {
  changedFiles: a(CheckDiffChangedFileSchema).optional(),
});
export type CheckDiffRequest = I<typeof CheckDiffRequestSchema>;
export const [DIFF_AFFECTED_CLAIM_REASONS, DiffAffectedClaimReasonSchema] = E(
  "line_overlap file_changed file_deleted",
);
export type DiffAffectedClaimReason = I<typeof DiffAffectedClaimReasonSchema>;
export const DiffAffectedClaimSchema = o(
  "claimId:s1 statement:s evidenceUri:s1",
  { reason: DiffAffectedClaimReasonSchema },
);
export type DiffAffectedClaim = I<typeof DiffAffectedClaimSchema>;
export const DiffAffectedPageSchema = o(
  "path:s1 title:s status:s verifiedCount:nni matchedSources:sA suggestedAction:s",
  { affectedClaims: a(DiffAffectedClaimSchema) },
);
export type DiffAffectedPage = I<typeof DiffAffectedPageSchema>;
export const CheckDiffResponseSchema = o(
  "kbId:s1 kbName:s checkedFiles:sA hasDrift:b totalAffectedPages:nni totalAffectedClaims:nni repairPrompt:s?",
  { affectedPages: a(DiffAffectedPageSchema) },
);
export type CheckDiffResponse = I<typeof CheckDiffResponseSchema>;
