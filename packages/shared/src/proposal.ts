import { z } from "zod";
import { E, arr as a, en, ew, nni, o, obj, s, trim } from "./_z.js";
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
  "id:s1 kbId:s1 workspaceId:s1 path:s1 title:s summary:s baseVersionHash:s~ proposedMarkdown:s diffText:s proposerUserId:s~ proposerEmail:s~ proposerKeyId:s~ proposerKind:s1 reviewerUserId:s~ reviewerEmail:s~ reviewNote:s~ appliedCommitSha:s~ candidateBranch:s~? candidateCommitSha:s~? candidateBaseSha:s~? rebasedFromSha:s~? reverifiedAt:s~? createdAt:s1 updatedAt:s1 reviewedAt:s~",
  {
    status: KbProposalStatusSchema,
    lintWarnings: a(OkfLintWarningSchema),
    preflightSummary: preflight.nullable(),
  },
);
export type KbProposal = I<typeof KbProposalSchema>;
export const RebaseProposalResultSchema = o(
  "rebased:b conflictFiles:sA headSha:s1 dependenciesCurrent:b",
  { proposal: KbProposalSchema },
);
export type RebaseProposalResult = I<typeof RebaseProposalResultSchema>;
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
export const ReviewProposalInputSchema = o(
  "note:d1000? force:b? expectedCandidateCommitSha:t128? expectedUpdatedAt:t64?",
);
export type ReviewProposalInput = I<typeof ReviewProposalInputSchema>;
export const CheckDiffHunkSchema = o("start:pi end:pi");
export type CheckDiffHunk = I<typeof CheckDiffHunkSchema>;
export const CheckDiffChangedFileSchema = o("path:s1 deleted:b?", {
  hunks: a(CheckDiffHunkSchema).optional(),
});
export type CheckDiffChangedFile = I<typeof CheckDiffChangedFileSchema>;
export const CheckDiffRequestSchema = o(
  "repository:t1000? gitDiff:s? includePrompt:b?",
  {
    changedFiles: a(CheckDiffChangedFileSchema).optional(),
  },
);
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
  {
    affectedPages: a(DiffAffectedPageSchema),
    affectedScenarios: a(
      o("path:s1 title:s1 domain:s1 owner:s1 affectedPages:s1A"),
    ).optional(),
  },
);
export type CheckDiffResponse = I<typeof CheckDiffResponseSchema>;

export const [SCENARIO_AUDIT_FINDING_KINDS, ScenarioAuditFindingKindSchema] = E(
  "unregistered_consumer unregistered_entrypoint unregistered_compensation config_control_changed repo_baseline_behind shared_dependency_changed",
);
export type ScenarioAuditFindingKind = I<typeof ScenarioAuditFindingKindSchema>;
export const ScenarioAuditFindingSchema = o(
  "id:s1 scenarioPath:s1 scenarioTitle:s1? message:s1 resource:s1? symbol:s1? repository:s1? controlKey:s1? chainId:s1? recommendedAction:s1? proposalId:s1? requestId:s1?",
  {
    kind: ScenarioAuditFindingKindSchema,
    severity: ew("info warning critical"),
    resourceKind: ew("scenario shared_capability page").optional(),
  },
);
export type ScenarioAuditFinding = I<typeof ScenarioAuditFindingSchema>;
export const [SCENARIO_AUDIT_MODES, ScenarioAuditModeSchema] = E(
  "incremental full_self_audit",
);
export type ScenarioAuditMode = I<typeof ScenarioAuditModeSchema>;
export const [SCENARIO_AUDIT_TRIGGERS, ScenarioAuditTriggerSchema] = E(
  "manual scheduled sync",
);
export type ScenarioAuditTrigger = I<typeof ScenarioAuditTriggerSchema>;
export const [SCENARIO_AUDIT_STATUSES, ScenarioAuditStatusSchema] = E(
  "clean findings_detected proposed failed",
);
export type ScenarioAuditStatus = I<typeof ScenarioAuditStatusSchema>;
export const ScenarioAuditRequestSchema = o("autoPropose:b? escalateGaps:b?", {
  mode: ScenarioAuditModeSchema.optional(),
  scenarioPaths: a(trim(1000)).optional(),
});
export type ScenarioAuditRequest = I<typeof ScenarioAuditRequestSchema>;
export const ScenarioAuditSummarySchema = o(
  "scannedScenarios:nni scannedFiles:nni totalFindings:nni createdProposalIds:s1A createdRequestIds:s1A",
  { countsByKind: z.record(s, nni) },
);
export type ScenarioAuditSummary = I<typeof ScenarioAuditSummarySchema>;
export const ScenarioAuditRunSchema = o("id:s1 kbId:s1 createdAt:s1", {
  trigger: ScenarioAuditTriggerSchema,
  mode: ScenarioAuditModeSchema,
  status: ScenarioAuditStatusSchema,
  summary: ScenarioAuditSummarySchema,
  findings: a(ScenarioAuditFindingSchema),
});
export type ScenarioAuditRun = I<typeof ScenarioAuditRunSchema>;
export const ScenarioAuditHistorySchema = obj({
  items: a(ScenarioAuditRunSchema),
  pagination: PaginationMetaSchema,
});
export type ScenarioAuditHistory = I<typeof ScenarioAuditHistorySchema>;
