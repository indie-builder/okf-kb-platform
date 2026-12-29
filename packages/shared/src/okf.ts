import { z } from "zod";
import { E, arr as a, dUni, ew, lit, lo, n, o, s, s1, uni } from "./_z.js";
import type { I } from "./_z.js";

export const [OKF_STATUSES, OkfStatusSchema] = E("draft stable deprecated");
export type OkfStatus = I<typeof OkfStatusSchema>;
export const [OKF_TRUST_TIERS, OkfTrustTierSchema] = E(
  "unverified machine-confirmed human-reviewed",
);
export type OkfTrustTier = I<typeof OkfTrustTierSchema>;
export const OkfActorEventSchema = o("by:s1 at:s1? note:page?");
export type OkfActorEvent = I<typeof OkfActorEventSchema>;
export const OkfSourceSchema = lo("id:s1? resource:s1 label:s1?");
export type OkfSource = I<typeof OkfSourceSchema>;
export const OkfPageSchema = o(
  "path:s1 title:s1 type:s1 description:s? tags:s1A aliases:s1A? isStale:b? supersededBy:s1? markdown:s versionHash:s1",
  {
    status: uni([OkfStatusSchema, s1]).optional(),
    trustTier: OkfTrustTierSchema.optional(),
    sources: a(OkfSourceSchema),
    verified: a(OkfActorEventSchema),
    generated: OkfActorEventSchema.optional(),
  },
);
export type OkfPage = I<typeof OkfPageSchema>;
export const OkfPageSummarySchema = OkfPageSchema.omit({ markdown: true });
export type OkfPageSummary = I<typeof OkfPageSummarySchema>;
export const UpsertOkfPageInputSchema = o(
  "path:page markdown:s commitMessage:msg? authorName:n120? authorEmail:email? expectedVersionHash:s1?",
);
export type UpsertOkfPageInput = I<typeof UpsertOkfPageInputSchema>;
export const PageRevisionSchema = o(
  "sha:s1 pagePath:s1? message:s authorName:s1 authorEmail:s? committedAt:s1 parentSha:s1?",
);
export type PageRevision = I<typeof PageRevisionSchema>;
export const PageDiffSchema = o(
  "pagePath:s1 fromSha:s1 toSha:s1 unifiedDiff:s additions:nni deletions:nni beforeContent:s? afterContent:s?",
);
export type PageDiff = I<typeof PageDiffSchema>;
export const RollbackPageInputSchema = o(
  "targetSha:s1 message:msg? authorName:n120? authorEmail:email?",
);
export type RollbackPageInput = I<typeof RollbackPageInputSchema>;
export const ImportOkfFileSchema = o("path:page content:s");
export type ImportOkfFile = I<typeof ImportOkfFileSchema>;
const importMode = ew("merge replace");
export const ImportOkfBundleInputSchema = o("commitMessage:msg?", {
  files: a(ImportOkfFileSchema).min(1).max(2000),
  mode: importMode.optional(),
});
export type ImportOkfBundleInput = I<typeof ImportOkfBundleInputSchema>;
export const ImportOkfBundleResponseSchema = o(
  "kbId:s1 importedFiles:nni removedFiles:nni pageCount:nni sectionCount:nni commitSha:s~",
  { mode: importMode },
);
export type ImportOkfBundleResponse = I<typeof ImportOkfBundleResponseSchema>;
export const MoveOkfPageInputSchema = o(
  "fromPath:page toPath:page rewriteLinks:b? commitMessage:msg?",
);
export type MoveOkfPageInput = I<typeof MoveOkfPageInputSchema>;
export const MoveOkfPageResponseSchema = o(
  "kbId:s1 fromPath:s1 toPath:s1 rewrittenPages:sA commitSha:s~",
);
export type MoveOkfPageResponse = I<typeof MoveOkfPageResponseSchema>;
export const VerifyPageInputSchema = o(
  "humanId:s1? note:d1000? commitMessage:msg?",
);
export type VerifyPageInput = I<typeof VerifyPageInputSchema>;
export const VerifyPageResponseSchema = o(
  "kbId:s1 page:s1 verifiedBy:s1 verifiedAt:s1 commitSha:s~",
  { trustTier: OkfTrustTierSchema },
);
export type VerifyPageResponse = I<typeof VerifyPageResponseSchema>;
export const MigrateOkfV03InputSchema = o(
  "dryRun:b? portableLinks:b? commitMessage:msg?",
);
export type MigrateOkfV03Input = I<typeof MigrateOkfV03InputSchema>;
export const MigrateOkfV03ResponseSchema = o(
  "kbId:s1 dryRun:b migratedPages:sA portableLinksConverted:nni warnings:sA commitSha:s~",
);
export type MigrateOkfV03Response = I<typeof MigrateOkfV03ResponseSchema>;
export const SharePatternInputSchema = o(
  "page:page targetKbId:s1? targetPath:page? customDenylist:s1A? allowedDomains:s1A? dryRun:b?",
  { entityReplacements: z.record(s, s).optional() },
);
export type SharePatternInput = I<typeof SharePatternInputSchema>;
export const SharePatternResponseSchema = o(
  "sourceKbId:s1 sourcePage:s1 targetKbId:s1? targetPath:s1? dryRun:b blocked:b findings:sA replacementsApplied:nni sanitizedMarkdown:s commitSha:s~?",
);
export type SharePatternResponse = I<typeof SharePatternResponseSchema>;
export const PullPatternsInputSchema = o(
  "sourceKbId:s1 prefix:s? dryRun:b? overwrite:b?",
);
export type PullPatternsInput = I<typeof PullPatternsInputSchema>;
export const PullPatternSkippedSchema = o("page:s1 reason:s1");
export type PullPatternSkipped = I<typeof PullPatternSkippedSchema>;
export const PullPatternBlockedSchema = o("page:s1 findings:sA");
export type PullPatternBlocked = I<typeof PullPatternBlockedSchema>;
export const PullPatternsResponseSchema = o(
  "targetKbId:s1 sourceKbId:s1 dryRun:b pulled:sA commitSha:s~?",
  {
    skippedDuplicates: a(PullPatternSkippedSchema),
    blocked: a(PullPatternBlockedSchema),
  },
);
export type PullPatternsResponse = I<typeof PullPatternsResponseSchema>;

export const ClaimEvidenceSchema = o("resource:s1 version:s1");
export type ClaimEvidence = I<typeof ClaimEvidenceSchema>;
export const ProposedClaimEvidenceSchema = o("resource:s1");
export type ProposedClaimEvidence = I<typeof ProposedClaimEvidenceSchema>;
const propEv = a(ProposedClaimEvidenceSchema).min(1);
export const ClaimSchema = o("id:s1 statement:s1", {
  evidence: a(ClaimEvidenceSchema).min(1),
});
export type Claim = I<typeof ClaimSchema>;
export const GroundingIssueKindSchema = ew("stale unresolved");
export type GroundingIssueKind = I<typeof GroundingIssueKindSchema>;
export const GroundingIssueSchema = o("page:s1 claimId:s1 resources:s1A", {
  kind: GroundingIssueKindSchema,
});
export type GroundingIssue = I<typeof GroundingIssueSchema>;
export const AddClaimOperationSchema = o("statement:s1", {
  op: lit("add"),
  evidence: propEv,
});
export const ConfirmClaimOperationSchema = o("id:s1", { op: lit("confirm") });
export const UpdateClaimOperationSchema = o("id:s1 statement:s1?", {
  op: lit("update"),
  evidence: propEv.optional(),
});
export const RetractClaimOperationSchema = o("id:s1", { op: lit("retract") });
export const ClaimOperationSchema = dUni("op", [
  AddClaimOperationSchema,
  ConfirmClaimOperationSchema,
  UpdateClaimOperationSchema,
  RetractClaimOperationSchema,
]);
export type ClaimOperation = I<typeof ClaimOperationSchema>;
export const ClaimReconciliationInputSchema = o("page:s1", {
  operations: a(ClaimOperationSchema).min(1),
});
export type ClaimReconciliationInput = I<typeof ClaimReconciliationInputSchema>;
export const PageClaimsSchema = o("schemaVersion:pi pageVersion:s1", {
  claims: a(ClaimSchema),
  verification: OkfActorEventSchema.optional(),
});
export type PageClaims = I<typeof PageClaimsSchema>;
export const InspectedClaimIssueSchema = o("resources:s1A", {
  kind: GroundingIssueKindSchema,
});
export type InspectedClaimIssue = I<typeof InspectedClaimIssueSchema>;
export const InspectedClaimSchema = o("id:s1 statement:s1 evidence:s1A", {
  issue: InspectedClaimIssueSchema.optional(),
});
export type InspectedClaim = I<typeof InspectedClaimSchema>;

export const [DATA_SOURCE_TYPES, DataSourceTypeSchema] = E(
  "upload git url feishu notion",
);
export type DataSourceType = I<typeof DataSourceTypeSchema>;
export const [DATA_SOURCE_STATUSES, DataSourceStatusSchema] = E(
  "pending syncing ready error",
);
export type DataSourceStatus = I<typeof DataSourceStatusSchema>;
export const DataSourceSchema = o(
  "id:s1 kbId:s1 name:s1 uri:s1? config:rec contentHash:s1? metadata:rec lastSyncedAt:s1? error:s? createdAt:s1 updatedAt:s1",
  { type: DataSourceTypeSchema, status: DataSourceStatusSchema },
);
export type DataSource = I<typeof DataSourceSchema>;
export const CreateDataSourceInputSchema = o(
  "name:n255 uri:n2048? content:s? contentBase64:s? mimeType:s1? config:rec?",
  { type: DataSourceTypeSchema },
);
export type CreateDataSourceInput = I<typeof CreateDataSourceInputSchema>;
export const [COMPILE_JOB_STATUSES, CompileJobStatusSchema] = E(
  "pending planning generating finalizing complete failed",
);
export type CompileJobStatus = I<typeof CompileJobStatusSchema>;
export const [COMPILE_JOB_TYPES, CompileJobTypeSchema] = E(
  "compile sync verify",
);
export type CompileJobType = I<typeof CompileJobTypeSchema>;
export const CompileJobSchema = o(
  "id:s1 kbId:s1 workspaceId:s1 totalPages:nni? completedPages:nni? currentStep:s? message:s? error:s? startedAt:s1? finishedAt:s1? createdAt:s1 updatedAt:s1",
  {
    type: CompileJobTypeSchema,
    status: CompileJobStatusSchema,
    progress: n.min(0).max(100),
  },
);
export type CompileJob = I<typeof CompileJobSchema>;
export const TriggerCompileJobInputSchema = o(
  "sourceIds:s1A? language:n32? resumeJobId:s1?",
  {
    type: CompileJobTypeSchema.optional(),
    mode: ew("full incremental").optional(),
  },
);
export type TriggerCompileJobInput = I<typeof TriggerCompileJobInputSchema>;
