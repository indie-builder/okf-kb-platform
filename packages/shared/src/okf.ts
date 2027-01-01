import { z } from "zod";
import {
  E,
  arr as a,
  dUni,
  ew,
  lit,
  lo,
  n,
  o,
  s,
  s1,
  trim,
  uni,
} from "./_z.js";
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
export const SCENARIO_KEY = "x-okfkb-scenario";
export const DOMAIN_TAG = "business-domain";
export const SCENARIO_TAG = "business-scenario";
export const SHARED_CAPABILITY_TAG = "shared-capability";
export const DOMAIN_OWNER_KEY = "x-okfkb-owner";
export const SCENARIO_LINK_HEADING = "## 场景核验路径";
export function scenarioBody(body: string) {
  const start = body.lastIndexOf(
    "\n" + SCENARIO_LINK_HEADING + "\n\n业务域 · [",
  );
  const end = start < 0 ? -1 : body.indexOf("\n\n---", start);
  return (end < 0 ? body : body.slice(0, start) + body.slice(end + 5)).trim();
}
export const [DEPENDENCY_KINDS, DependencyKindSchema] = E(
  "rule api event config data implementation exception",
);
export const [STEP_REF_KINDS, StepRefKindSchema] = E(
  "page scenario shared_capability",
);
export type StepRefKind = I<typeof StepRefKindSchema>;
export const [STEP_DIRECTIONS, StepDirectionSchema] = E(
  "calls publishes consumes reads writes compensates gated_by",
);
export type StepDirection = I<typeof StepDirectionSchema>;
const StepInput = o(
  "action:t500 page:page when:t500? symbol:t200? refKbId:s1? chainId:t120?",
  {
    kind: DependencyKindSchema.optional(),
    refKind: StepRefKindSchema.optional(),
    direction: StepDirectionSchema.optional(),
  },
);
export const ScenarioStepInputSchema = StepInput;
export type ScenarioStepInput = I<typeof StepInput>;
export const [SCENARIO_CONTROL_KINDS, ScenarioControlKindSchema] = E(
  "feature_flag gray_release env config compat",
);
export type ScenarioControlKind = I<typeof ScenarioControlKindSchema>;
export const ScenarioRuntimeControlSchema = o(
  "id:t120 key:t200 condition:t500 resource:s1? defaultValue:d200?",
  {
    kind: ScenarioControlKindSchema,
    environments: a(trim(120)).default([]),
  },
);
export type ScenarioRuntimeControl = I<typeof ScenarioRuntimeControlSchema>;
export const ScenarioBranchSchema = o(
  "condition:t500 targetChainId:t120 rationale:t500?",
);
export type ScenarioBranch = I<typeof ScenarioBranchSchema>;
export const [SCENARIO_CHAIN_KINDS, ScenarioChainKindSchema] = E(
  "sync async branch compensation fallback",
);
export type ScenarioChainKind = I<typeof ScenarioChainKindSchema>;
const ScenarioChainStepSchema = StepInput.extend({ version: s1.optional() });
export const ScenarioChainSchema = o(
  "id:t120 name:t200 entry:t300 condition:t500?",
  {
    kind: ScenarioChainKindSchema,
    controlIds: a(trim(120)).optional(),
    steps: a(ScenarioChainStepSchema),
    branches: a(ScenarioBranchSchema).optional(),
  },
);
export type ScenarioChain = I<typeof ScenarioChainSchema>;
export const ScenarioClaimBindingSchema = o(
  "id:t120 statement:t300 chainId:t120? resource:s1 revision:s1? version:s1? environment:t120?",
  {
    controlIds: a(trim(120)).optional(),
  },
);
export type ScenarioClaimBinding = I<typeof ScenarioClaimBindingSchema>;
export const [SCENARIO_SHARED_REF_KINDS, ScenarioSharedRefKindSchema] = E(
  "scenario shared_capability",
);
export type ScenarioSharedRefKind = I<typeof ScenarioSharedRefKindSchema>;
export const ScenarioSharedRefSchema = o(
  "id:t120 kbId:s1? page:page version:s1? role:t300 chainId:t120?",
  {
    kind: ScenarioSharedRefKindSchema,
  },
);
export type ScenarioSharedRef = I<typeof ScenarioSharedRefSchema>;
export const ScenarioRepoBaselineSchema = o(
  "repository:t1000 sourceId:s1? branch:t200? commitSha:s1 environment:t120? configUnit:t200?",
);
export type ScenarioRepoBaseline = I<typeof ScenarioRepoBaselineSchema>;
export const [SCENARIO_HYDRATION_STATES, ScenarioHydrationStateSchema] = E(
  "confirmed unconfirmed changed missing",
);
export type ScenarioHydrationState = I<typeof ScenarioHydrationStateSchema>;
export const ScenarioClaimBindingReportSchema =
  ScenarioClaimBindingSchema.extend({
    state: ScenarioHydrationStateSchema,
    currentVersion: s1.optional(),
    currentRevision: s1.optional(),
  });
export type ScenarioClaimBindingReport = I<
  typeof ScenarioClaimBindingReportSchema
>;
export const ScenarioSharedRefReportSchema = ScenarioSharedRefSchema.extend({
  title: s1.optional(),
  currentVersion: s1.optional(),
  trustTier: OkfTrustTierSchema.optional(),
  state: ScenarioHydrationStateSchema,
});
export type ScenarioSharedRefReport = I<typeof ScenarioSharedRefReportSchema>;
const SourcePinSchema = o("resource:s1 version:s1 revision:s1?");
export type ScenarioPin = I<typeof SourcePinSchema>;
const EvidenceSchema = o(
  "resource:s1 page:page title:s? sourceId:s1? version:s1? revision:s1? currentVersion:s1? currentRevision:s1?",
  {
    state: ew("pending current changed missing unlinked offline"),
    citations: a(o("page:page resource:s1")),
  },
);
export type ScenarioEvidence = I<typeof EvidenceSchema>;
export const ScenarioResearchSchema = o(
  "query:t2000 environment:t200? autoUpdate:b?",
  {
    symbols: a(trim(200)).default([]),
  },
);
export type ScenarioResearch = I<typeof ScenarioResearchSchema>;
export const ReadScenarioEvidenceSchema = o(
  "scenario:page resource:s1 startLine:pi? endLine:pi?",
);
export type ReadScenarioEvidence = I<typeof ReadScenarioEvidenceSchema>;
export const ScenarioEvidenceResultSchema = o(
  "text:s startLine:nni endLine:nni totalLines:nni",
  { evidence: EvidenceSchema, untrusted: lit(true) },
);
export type ScenarioEvidenceResult = I<typeof ScenarioEvidenceResultSchema>;
export const ScenarioDefinitionSchema = o(
  "domain:page owner:t120 baseline:s1? domainVersion:s1?",
  {
    steps: a(StepInput.extend({ version: s1.optional() })).min(1),
    inputs: a(SourcePinSchema).optional(),
    research: ScenarioResearchSchema.optional(),
    candidate: s1.optional(),
    questions: a(trim(1000)).default([]),
    chains: a(ScenarioChainSchema).optional(),
    controls: a(ScenarioRuntimeControlSchema).optional(),
    claimBindings: a(ScenarioClaimBindingSchema).optional(),
    sharedDependencies: a(ScenarioSharedRefSchema).optional(),
    repoBaselines: a(ScenarioRepoBaselineSchema).optional(),
  },
);
export type ScenarioDefinition = I<typeof ScenarioDefinitionSchema>;
const editFields = o(
  "path:page? expectedVersionHash:s1? title:t200 owner:t120 body:t50000",
  {
    aliases: a(trim(200)).default([]),
  },
);
const hasEditVersion = (v: I<typeof editFields>) =>
  Boolean(v.path) === Boolean(v.expectedVersionHash);
const versionMessage =
  "When editing, supply both path and expectedVersionHash.";
export const SaveDomainSchema = editFields.refine(
  hasEditVersion,
  versionMessage,
);
export type SaveDomain = I<typeof SaveDomainSchema>;
export const SaveScenarioSchema = editFields
  .extend({
    domain: ScenarioDefinitionSchema.shape.domain,
    research: ScenarioResearchSchema.optional(),
    expectedDependencies: z.record(s1, s1).optional(),
    questions: ScenarioDefinitionSchema.shape.questions,
    steps: a(StepInput).min(1),
    chains: a(ScenarioChainSchema).optional(),
    controls: a(ScenarioRuntimeControlSchema).optional(),
    claimBindings: a(ScenarioClaimBindingSchema).optional(),
    sharedDependencies: a(ScenarioSharedRefSchema).optional(),
    repoBaselines: a(ScenarioRepoBaselineSchema).optional(),
  })
  .refine(hasEditVersion, versionMessage);
export type SaveScenario = I<typeof SaveScenarioSchema>;
export const DependencyStateSchema = ew(
  "current pending changed missing draft historical expired drift nested cycle",
);
export type DependencyState = I<typeof DependencyStateSchema>;
export const ScenarioStepSchema = StepInput.extend({
  ...o("version:s1? currentVersion:s1? title:s1?").shape,
  state: DependencyStateSchema,
  trustTier: OkfTrustTierSchema.optional(),
});
export type ScenarioStep = I<typeof ScenarioStepSchema>;
export const ScenarioReportChainSchema = ScenarioChainSchema.extend({
  steps: a(ScenarioStepSchema),
});
export type ScenarioReportChain = I<typeof ScenarioReportChainSchema>;
export const ScenarioSummarySchema = o(
  "kbId:s1 path:s1 title:s1 domain:s1 domainPath:s1 owner:s1 aliases:s1A versionHash:s1",
  {
    state: ew("draft ready review historical"),
    reasons: a(
      ew("expired unverified drift questions dependency domain source shared"),
    ),
  },
);
export type ScenarioSummary = I<typeof ScenarioSummarySchema>;
export const ScenarioReportSchema = ScenarioSummarySchema.extend({
  baseline: s1.optional(),
  domainState: DependencyStateSchema,
  proposalId: s1.optional(),
  research: ScenarioResearchSchema.optional(),
  domainVersion: s1.optional(),
  currentDomainVersion: s1.optional(),
  domainTrust: OkfTrustTierSchema.optional(),
  evidence: a(EvidenceSchema),
  questions: a(s1),
  steps: a(ScenarioStepSchema),
  chains: a(ScenarioReportChainSchema).optional(),
  controls: a(ScenarioRuntimeControlSchema).optional(),
  claimBindings: a(ScenarioClaimBindingReportSchema).optional(),
  sharedDependencies: a(ScenarioSharedRefReportSchema).optional(),
  repoBaselines: a(ScenarioRepoBaselineSchema).optional(),
});
export type ScenarioReport = I<typeof ScenarioReportSchema>;
export const BusinessDomainSchema = o(
  "path:s1 title:s1 owner:s? description:s? aliases:s1A versionHash:s1",
  {
    state: ew("draft current historical expired"),
    trustTier: OkfTrustTierSchema.optional(),
  },
);
export type BusinessDomain = I<typeof BusinessDomainSchema>;
export const ScenarioListSchema = o("invalid:sA", {
  domains: a(BusinessDomainSchema),
  items: a(ScenarioReportSchema),
});
export type ScenarioList = I<typeof ScenarioListSchema>;
export const [SCENARIO_COMPILE_MODES, ScenarioCompileModeSchema] =
  E("auto llm fallback");
export type ScenarioCompileMode = I<typeof ScenarioCompileModeSchema>;
export const ScenarioCompileSchema = o(
  "query:t2000? scenario:page? domain:page? title:t200? owner:t120? environment:t200? autoUpdate:b? escalateGaps:b?",
  {
    pages: a(trim(1000)).optional(),
    sourceIds: a(s1).optional(),
    symbols: a(trim(200)).optional(),
    aliases: a(trim(200)).optional(),
    mode: ScenarioCompileModeSchema.optional(),
    repoBaselines: a(ScenarioRepoBaselineSchema).optional(),
    includeCrossKbIds: a(s1).optional(),
  },
);
export type ScenarioCompile = I<typeof ScenarioCompileSchema>;
export const [SCENARIO_SYNTHESIS_MODES, ScenarioSynthesisModeSchema] = E(
  "claude-agent-sdk deterministic-fallback",
);
export type ScenarioSynthesisMode = I<typeof ScenarioSynthesisModeSchema>;
export const ScenarioCallChainSchema = o(
  "from:s1 to:s1 symbol:s1 kind:s1 resource:s1? line:pi?",
);
export type ScenarioCallChain = I<typeof ScenarioCallChainSchema>;
export const ScenarioReverseCallerSchema = o(
  "caller:s1 target:s1 resource:s1? line:pi?",
);
export type ScenarioReverseCaller = I<typeof ScenarioReverseCallerSchema>;
export const ScenarioMqConsumerSchema = o(
  "topic:s1 handler:s1 resource:s1? line:pi?",
  { role: ew("publisher consumer") },
);
export type ScenarioMqConsumer = I<typeof ScenarioMqConsumerSchema>;
export const ScenarioRegistrationSchema = o("target:s1 resource:s1? line:pi?", {
  kind: ew("route callback cron webhook"),
});
export type ScenarioRegistration = I<typeof ScenarioRegistrationSchema>;
export const ScenarioCompensationSchema = o("symbol:s1 resource:s1? line:pi?", {
  kind: ew("retry compensate reconcile fallback"),
});
export type ScenarioCompensation = I<typeof ScenarioCompensationSchema>;
export const ScenarioEscalationCandidateSchema = o(
  "kind:s1 question:s1 evidenceRef:s1? blocking:b",
);
export type ScenarioEscalationCandidate = I<
  typeof ScenarioEscalationCandidateSchema
>;
export const ScenarioCandidateSchema = o(
  "page:page title:s1 version:s1 excerpt:s line:pi resource:s1? sourceId:s1? revision:s1? sourceVersion:s1? symbols:sA",
  {
    kind: DependencyKindSchema,
    match: ew("selected query identifier linked"),
    status: s.optional(),
  },
);
export type ScenarioCandidate = I<typeof ScenarioCandidateSchema>;
export function scenarioVersions(r: ScenarioReport) {
  return Object.fromEntries(
    [
      [r.domainPath, r.currentDomainVersion],
      ...r.steps.map((step) => [step.page, step.currentVersion]),
      ...r.evidence.map((ev) => [
        ev.resource.replace(/#.*$/u, "").replace(/^\/(?=raw\/)/u, ""),
        ev.currentVersion,
      ]),
    ].filter((entry): entry is [string, string] => !!entry[1]),
  );
}
export const ScenarioCompilationSchema = o(
  "kbId:s1 query:s1 warnings:sA unresolved:sA uncompiled:sA",
  {
    candidates: a(ScenarioCandidateSchema),
    relations: a(o("from:page to:page via:s1")),
    draft: SaveScenarioSchema.optional(),
    synthesisMode: ScenarioSynthesisModeSchema.optional(),
    repoBaselines: a(ScenarioRepoBaselineSchema).optional(),
    callChains: a(ScenarioCallChainSchema).optional(),
    reverseCallers: a(ScenarioReverseCallerSchema).optional(),
    mqConsumers: a(ScenarioMqConsumerSchema).optional(),
    registrations: a(ScenarioRegistrationSchema).optional(),
    compensations: a(ScenarioCompensationSchema).optional(),
    detectedControls: a(ScenarioRuntimeControlSchema).optional(),
    escalationCandidates: a(ScenarioEscalationCandidateSchema).optional(),
    escalatedRequestIds: a(s1).optional(),
  },
);
export type ScenarioCompilation = I<typeof ScenarioCompilationSchema>;
export const OkfPageSchema = o(
  "path:s1 title:s1 type:s1 description:s? tags:s1A aliases:s1A? isStale:b? supersededBy:s1? markdown:s versionHash:s1",
  {
    status: uni([OkfStatusSchema, s1]).optional(),
    staleAfterMs: z.number().optional(),
    trustTier: OkfTrustTierSchema.optional(),
    domainOwner: s1.optional(),
    scenario: ScenarioDefinitionSchema.nullable().optional(),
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
export const [BUNDLE_FILE_ENCODINGS, BundleFileEncodingSchema] =
  E("utf8 base64");
export type BundleFileEncoding = I<typeof BundleFileEncodingSchema>;
export const OkfBundleFileSchema = o(
  "path:t1024 content:s sha256:s1? sizeBytes:nni?",
  { encoding: BundleFileEncodingSchema.optional() },
);
export type OkfBundleFile = I<typeof OkfBundleFileSchema>;
export const ExportOkfBundleResponseSchema = o(
  "okfVersion:s1 kbId:s1 headSha:s1",
  { files: a(OkfBundleFileSchema) },
);
export type ExportOkfBundleResponse = I<typeof ExportOkfBundleResponseSchema>;
export const ImportOkfFileSchema = o("path:page content:s", {
  encoding: BundleFileEncodingSchema.optional(),
});
export type ImportOkfFile = I<typeof ImportOkfFileSchema>;
const importMode = ew("merge replace");
export const ImportOkfBundleInputSchema = o(
  "commitMessage:msg? portable:b? dryRun:b?",
  {
    files: a(ImportOkfFileSchema).min(1).max(2000),
    mode: importMode.default("merge"),
  },
);
export type ImportOkfBundleInput = I<typeof ImportOkfBundleInputSchema>;
export const ImportOkfBundleResponseSchema = o(
  "kbId:s1 importedFiles:nni removedFiles:nni pageCount:nni sectionCount:nni commitSha:s~ dryRun:b?",
  { mode: importMode },
);
export type ImportOkfBundleResponse = I<typeof ImportOkfBundleResponseSchema>;
export const PushOkfBundleInputSchema = o("commitMessage:t500?", {
  expectedHeadSha: s.trim().min(7).max(64),
  upserts: a(OkfBundleFileSchema).max(2000).default([]),
  deletes: a(trim(1024)).max(2000).default([]),
  dryRun: z.boolean().default(false),
});
export type PushOkfBundleInput = I<typeof PushOkfBundleInputSchema>;
export const PushOkfBundleResponseSchema = o(
  "kbId:s1 headSha:s1 previousHeadSha:s1 upsertedCount:nni deletedCount:nni pageCount:nni sectionCount:nni dryRun:b",
);
export type PushOkfBundleResponse = I<typeof PushOkfBundleResponseSchema>;
export const MoveOkfPageInputSchema = o(
  "fromPath:page toPath:page rewriteLinks:b? commitMessage:msg?",
);
export type MoveOkfPageInput = I<typeof MoveOkfPageInputSchema>;
export const MoveOkfPageResponseSchema = o(
  "kbId:s1 fromPath:s1 toPath:s1 rewrittenPages:sA commitSha:s~",
);
export type MoveOkfPageResponse = I<typeof MoveOkfPageResponseSchema>;
export const VerifyPageInputSchema = o(
  "humanId:s1? note:d1000? commitMessage:msg? staleAfter:s1? publish:b? expectedVersionHash:s1?",
  { expectedDependencies: z.record(s1, s1).optional() },
);
export type VerifyPageInput = I<typeof VerifyPageInputSchema>;
export const VerifyPageResponseSchema = o(
  "kbId:s1 page:s1 verifiedBy:s1 verifiedAt:s1 commitSha:s~ published:b? staleAfter:s1?",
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
  "force:b? language:n32? instructions:d4000? resumeJobId:s1?",
  {
    type: CompileJobTypeSchema.optional(),
    mode: ew("full incremental init update").optional(),
    compilerMode: ew("auto claude-agent-sdk fallback").optional(),
    maxPages: n.int().min(1).max(100).optional(),
    sourceIds: a(s1).max(200).optional(),
  },
);
export type TriggerCompileJobInput = I<typeof TriggerCompileJobInputSchema>;

export const [ATTESTATION_VERDICTS, AttestationVerdictSchema] =
  E("attested failed");
export type AttestationVerdict = I<typeof AttestationVerdictSchema>;
export const [ATTESTATION_FRESHNESS, AttestationFreshnessSchema] =
  E("fresh stale");
export type AttestationFreshness = I<typeof AttestationFreshnessSchema>;
export const [ATTESTATION_GATE_DECISIONS, AttestationGateDecisionSchema] = E(
  "allow warn_stale deny",
);
export type AttestationGateDecision = I<typeof AttestationGateDecisionSchema>;
export const [COMPUTATION_SOURCES, ComputationSourceSchema] = E(
  "file inline missing",
);
export type ComputationSource = I<typeof ComputationSourceSchema>;
export const ComputationParameterSchema = lo(
  "name:t200 type:t100 description:d1000?",
  {
    required: z.boolean().default(false),
    default: z.unknown().optional(),
  },
);
export type ComputationParameter = I<typeof ComputationParameterSchema>;
export const AttestedComputationContractSchema = o(
  "pagePath:s1 title:s1 description:s? runtime:s computationPath:s1? computationDigest:s1? contractDigest:s1 executorResource:s1? executorReceiptFields:sA attesterResource:s1? staleAfter:s1? definitionApproved:b approvalRevisionSha:s1~? approvedBy:s1~? approvedAt:s1~? issues:sA",
  {
    parameters: a(ComputationParameterSchema),
    computationSource: ComputationSourceSchema,
    status: uni([OkfStatusSchema, s1]).optional(),
    trustTier: OkfTrustTierSchema,
    freshness: AttestationFreshnessSchema,
  },
);
export type AttestedComputationContract = I<
  typeof AttestedComputationContractSchema
>;
export const AttestedComputationListResponseSchema = o(
  "kbId:s1 revisionSha:s1",
  {
    items: a(AttestedComputationContractSchema),
  },
);
export type AttestedComputationListResponse = I<
  typeof AttestedComputationListResponseSchema
>;
const receiptStatus = ew("succeeded failed");
export const RecordComputationReceiptInputSchema = o(
  "runtime:t100 jobId:t256 pagePath:t1024 computationDigest:t128 contractDigest:t128 executedArtifact:s resultHash:t128? executedAt:t100? jobLogUrl:url?",
  {
    boundParameters: z.record(s, z.unknown()).default({}),
    status: receiptStatus.default("succeeded"),
    receiptFields: z.record(s, z.unknown()).default({}),
    resultValue: z.unknown().optional(),
  },
);
export type RecordComputationReceiptInput = I<
  typeof RecordComputationReceiptInputSchema
>;
export const ComputationReceiptRecordSchema = o(
  "id:s1 workspaceId:s1 kbId:s1 runtime:s1 jobId:s1 pagePath:s~? computationDigest:s~? contractDigest:s~? executedArtifact:s boundParameters:rec receiptFields:rec resultHash:s~? executedAt:s1 executorActor:s1 jobLogUrl:s~? payloadSha256:s1 createdAt:s1",
  {
    status: receiptStatus,
    resultValue: z.unknown().optional(),
  },
);
export type ComputationReceiptRecord = I<typeof ComputationReceiptRecordSchema>;
export const RecordComputationReceiptResponseSchema = o("deduplicated:b", {
  receipt: ComputationReceiptRecordSchema,
});
export type RecordComputationReceiptResponse = I<
  typeof RecordComputationReceiptResponseSchema
>;
export const ApproveComputationDefinitionInputSchema = o("pagePath:t1024", {
  expectedHeadSha: s.trim().min(7).max(64).optional(),
  note: s.trim().max(500).optional(),
});
export type ApproveComputationDefinitionInput = I<
  typeof ApproveComputationDefinitionInputSchema
>;
export const ComputationApprovalRecordSchema = o(
  "id:s1 workspaceId:s1 kbId:s1 pagePath:s1 revisionSha:s1 contractDigest:s1 computationDigest:s1 approvedBy:s1 approvedAt:s1 note:s~?",
);
export type ComputationApprovalRecord = I<
  typeof ComputationApprovalRecordSchema
>;
export const AttestComputationInputSchema = o("pagePath:t1024 jobId:t256", {
  parameters: z.record(s, z.unknown()).default({}),
  claimedResult: z.unknown().optional(),
  expectedHeadSha: s.trim().min(7).max(64).optional(),
});
export type AttestComputationInput = I<typeof AttestComputationInputSchema>;
export const AttestComputationVerdictSchema = o(
  "kbId:s1 pagePath:s1 runtime:s jobId:s1 revisionSha:s1 contractDigest:s1 computationDigest:s~? definitionApproved:b reasons:sA receiptHash:s~? jobLogUrl:s~?",
  {
    attestation: AttestationVerdictSchema,
    trustTier: OkfTrustTierSchema,
    freshness: AttestationFreshnessSchema,
    gateDecision: AttestationGateDecisionSchema,
    resultValue: z.unknown().optional(),
  },
);
export type AttestComputationVerdict = I<typeof AttestComputationVerdictSchema>;
