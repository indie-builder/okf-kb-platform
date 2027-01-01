import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import {
  CreateKbFaqInputSchema,
  KbFaqListResponseSchema,
  KbFaqSchema,
  KnowledgeRequestListSchema,
  KnowledgeRequestSchema,
  PaginationMetaSchema,
  ReplyToRequestInputSchema,
  RequestKnowledgeInputSchema,
  RequestStatusSchema,
  UpdateKbFaqInputSchema,
} from "../common.js";
import {
  ClaimOperationSchema,
  CompileJobSchema,
  DataSourceSchema,
  ExportOkfBundleResponseSchema,
  GroundingIssueSchema,
  ImportOkfBundleInputSchema,
  ImportOkfBundleResponseSchema,
  InspectedClaimSchema,
  MigrateOkfV03InputSchema,
  MigrateOkfV03ResponseSchema,
  MoveOkfPageInputSchema,
  MoveOkfPageResponseSchema,
  OkfPageSchema,
  PageClaimsSchema,
  PageDiffSchema,
  PageRevisionSchema,
  PullPatternsInputSchema,
  PullPatternsResponseSchema,
  PushOkfBundleInputSchema,
  PushOkfBundleResponseSchema,
  ReadScenarioEvidenceSchema,
  SaveDomainSchema,
  SaveScenarioSchema,
  ScenarioCompilationSchema,
  ScenarioCompileSchema,
  ScenarioEvidenceResultSchema,
  ScenarioListSchema,
  SharePatternInputSchema,
  SharePatternResponseSchema,
  TriggerCompileJobInputSchema,
  UpsertOkfPageInputSchema,
  VerifyPageInputSchema,
  VerifyPageResponseSchema,
} from "../okf.js";
import {
  CheckDiffRequestSchema,
  CheckDiffResponseSchema,
  CreateProposalInputSchema,
  KbProposalListResponseSchema,
  KbProposalSchema,
  OkfLintWarningSchema,
  ReviewProposalInputSchema,
} from "../proposal.js";
import { ChatFeedbackSchema, KbQaProfileResponseSchema } from "../retrieval.js";
import {
  EvaluationHistorySchema,
  EvaluationRunSchema,
  RunEvaluationSchema,
} from "../scenarios.js";
import {
  KnowledgeBaseSchema,
  UpdateKnowledgeBaseInputSchema,
} from "../tenant.js";
import {
  DeletedResponseSchema,
  IdempotencyHeadersSchema,
  OkfActorEventWireSchema,
  PageAlignedPaginationQuerySchema,
  PaginationQuerySchema,
  namedSchema,
  optionalJsonBody,
  v1Contract,
  v1MutationContract,
  withErrors,
  withIdempotencyResponseHeader,
} from "./common.js";

const kbBase = v1Contract.meta(openapi({ tags: ["Knowledge Bases"] }));
const kbMutationBase = v1MutationContract.meta(
  openapi({ tags: ["Knowledge Bases"] }),
);
const pageBase = v1Contract.meta(openapi({ tags: ["OKF Pages"] }));
const pageMutationBase = v1MutationContract.meta(
  openapi({ tags: ["OKF Pages"] }),
);
const sourceBase = v1Contract.meta(openapi({ tags: ["Sources & Compile"] }));
const sourceMutationBase = v1MutationContract.meta(
  openapi({ tags: ["Sources & Compile"] }),
);

const KbParamsSchema = z.object({
  kbId: z.string().min(1),
});

const IfNoneMatchHeadersSchema = z
  .object({
    "if-none-match": z.string().optional(),
  })
  .optional();

const EtagResponseHeadersSchema = z
  .object({
    etag: z.string().optional(),
    "cache-control": z.string().optional(),
  })
  .optional();

const KnowledgeBaseRef = namedSchema("KnowledgeBase", KnowledgeBaseSchema);
const PaginationMetaRef = namedSchema("PaginationMeta", PaginationMetaSchema);
const OkfPageRef = namedSchema(
  "OkfPage",
  OkfPageSchema.extend({
    verified: z.array(OkfActorEventWireSchema),
    generated: OkfActorEventWireSchema.optional(),
  }),
);
const PageRevisionRef = namedSchema("PageRevision", PageRevisionSchema);
const PageDiffRef = namedSchema("PageDiff", PageDiffSchema);
const KbProposalRef = namedSchema("KbProposal", KbProposalSchema);
const OkfLintWarningRef = namedSchema("OkfLintWarning", OkfLintWarningSchema);
const InspectedClaimRef = namedSchema("InspectedClaim", InspectedClaimSchema);
const GroundingIssueRef = namedSchema("GroundingIssue", GroundingIssueSchema);
const PageClaimsRef = namedSchema(
  "PageClaims",
  PageClaimsSchema.extend({
    verification: OkfActorEventWireSchema.optional(),
  }),
);
const DataSourceRef = namedSchema("DataSource", DataSourceSchema);
const CompileJobRef = namedSchema("CompileJob", CompileJobSchema);
const KnowledgeRequestRef = namedSchema(
  "KnowledgeRequest",
  KnowledgeRequestSchema,
);
const KbFaqRef = namedSchema("KbFaq", KbFaqSchema);
const ChatFeedbackRef = namedSchema("ChatFeedback", ChatFeedbackSchema);
const ScenarioListRef = namedSchema("ScenarioCatalog", ScenarioListSchema);
const ScenarioCompilationRef = namedSchema(
  "ScenarioCompilation",
  ScenarioCompilationSchema,
);
const ScenarioEvidenceRef = namedSchema(
  "ScenarioEvidence",
  ScenarioEvidenceResultSchema,
);
const EvaluationRunRef = namedSchema("ScenarioEvaluation", EvaluationRunSchema);
const EvaluationHistoryRef = namedSchema(
  "ScenarioHistory",
  EvaluationHistorySchema,
);
const KbQaProfileResponseRef = namedSchema(
  "KbQaProfileResponse",
  KbQaProfileResponseSchema,
);
const VerifyPageResponseRef = namedSchema(
  "VerifyPageResponse",
  VerifyPageResponseSchema,
);
const MoveOkfPageResponseRef = namedSchema(
  "MoveOkfPageResponse",
  MoveOkfPageResponseSchema,
);
const MigrateOkfV03ResponseRef = namedSchema(
  "MigrateOkfV03Response",
  MigrateOkfV03ResponseSchema,
);
const SharePatternResponseRef = namedSchema(
  "SharePatternResponse",
  SharePatternResponseSchema,
);
const PullPatternsResponseRef = namedSchema(
  "PullPatternsResponse",
  PullPatternsResponseSchema,
);
const ExportOkfBundleResponseRef = namedSchema(
  "ExportOkfBundleResponse",
  ExportOkfBundleResponseSchema,
);
const ImportOkfBundleResponseRef = namedSchema(
  "ImportOkfBundleResponse",
  ImportOkfBundleResponseSchema,
);
const PushOkfBundleResponseRef = namedSchema(
  "PushOkfBundleResponse",
  PushOkfBundleResponseSchema,
);
const CheckDiffResponseRef = namedSchema(
  "CheckDiffResponse",
  CheckDiffResponseSchema,
);
const KbProposalListResponseRef = namedSchema(
  "KbProposalListResponse",
  KbProposalListResponseSchema,
);
const KnowledgeRequestListRef = namedSchema(
  "KnowledgeRequestList",
  KnowledgeRequestListSchema,
);
const KbFaqListResponseRef = namedSchema(
  "KbFaqListResponse",
  KbFaqListResponseSchema,
);

export const KbActivitySchema = namedSchema(
  "KbActivity",
  z.object({
    hasSources: z.boolean(),
    activeJobId: z.string().nullable(),
    openProposalCount: z.number().int().nonnegative(),
    openFeedbackCount: z.number().int().nonnegative(),
    openRequestCount: z.number().int().nonnegative(),
    qualityCount: z.number().int().nonnegative(),
  }),
);

export const FrontmatterIssueSchema = namedSchema(
  "FrontmatterIssue",
  z.object({
    code: z.string(),
    line: z.number().int().optional(),
    message: z.string(),
  }),
);

export const FrontmatterValidationSchema = namedSchema(
  "FrontmatterValidation",
  z.union([
    z.object({ valid: z.literal(true) }),
    z.object({
      valid: z.literal(false),
      issues: z.array(FrontmatterIssueSchema),
    }),
  ]),
);

export const UpsertPageContentInputSchema = UpsertOkfPageInputSchema.extend({
  force: z.boolean().optional(),
});

export const UpsertPageResponseSchema = namedSchema(
  "UpsertPageResponse",
  z.object({
    page: OkfPageRef,
    validation: FrontmatterValidationSchema,
    repaired: z.boolean(),
  }),
);

export const SaveBusinessPageResponseSchema = namedSchema(
  "SaveBusinessPageResponse",
  z.union([z.object({ proposal: KbProposalRef }), UpsertPageResponseSchema]),
);

export const PageContentResponseSchema = namedSchema(
  "PageContentResponse",
  z.object({
    page: OkfPageRef,
    claims: z.array(InspectedClaimRef),
    validation: FrontmatterValidationSchema,
    lintWarnings: z.array(OkfLintWarningRef),
  }),
);

export const VerifyPageRequestSchema = VerifyPageInputSchema.extend({
  page: z.string().min(1).max(1000).optional(),
  path: z.string().min(1).max(1000).optional(),
}).refine((d) => Boolean(d.page || d.path), {
  message: "Either page or path is required.",
});

export const ApplyPageClaimsInputSchema = z.object({
  path: z.string().min(1).max(1000),
  operations: z.array(ClaimOperationSchema).min(1),
});

export const ApplyPageClaimsResponseSchema = namedSchema(
  "ApplyPageClaimsResponse",
  z.object({
    page: OkfPageRef,
    claims: z.array(InspectedClaimRef),
    issues: z.array(GroundingIssueRef),
    record: PageClaimsRef,
  }),
);

export const CheckDuplicateInputSchema = z.object({
  path: z.string().min(1).max(1000).optional(),
  title: z.string().trim().min(1).max(500),
  markdown: z.string(),
  aliases: z.array(z.string().min(1)).max(50).optional(),
  threshold: z.number().min(0).max(1).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export const DuplicateCandidateSchema = namedSchema(
  "DuplicateCandidate",
  z.object({
    path: z.string(),
    title: z.string(),
    score: z.number(),
    reasons: z.array(z.string()),
  }),
);

export const CheckDuplicateResponseSchema = namedSchema(
  "CheckDuplicateResponse",
  z.object({
    kbId: z.string(),
    createSafety: z.enum(["exists", "probable", "unknown"]),
    hasDuplicates: z.boolean(),
    hasPotentialDuplicates: z.boolean(),
    candidates: z.array(DuplicateCandidateSchema),
  }),
);

export const RollbackPageRequestSchema = z
  .object({
    path: z.string().min(1).max(1000),
    revisionSha: z.string().min(1).optional(),
    targetSha: z.string().min(1).optional(),
    message: z.string().min(1).max(500).optional(),
    commitMessage: z.string().min(1).max(500).optional(),
    authorName: z.string().min(1).max(120).optional(),
    authorEmail: z.string().email().optional(),
  })
  .refine((d) => Boolean(d.revisionSha || d.targetSha), {
    message: "Either revisionSha or targetSha is required.",
  });

export const PageHistoryResponseSchema = namedSchema(
  "PageHistoryResponse",
  z.object({
    revisions: z.array(PageRevisionRef),
    pagination: PaginationMetaRef,
  }),
);

export const FactSweepInputSchema = z.object({
  targetPath: z.string().min(1).max(1000),
  staleClaim: z.string().min(1).max(2000),
  newFact: z.string().min(1).max(2000),
  applyAsProposals: z.boolean().optional(),
  replaceRestatementsWithLink: z.boolean().optional(),
  summary: z.string().max(400).optional(),
});

export const FactSweepPlannedEditSchema = namedSchema(
  "FactSweepPlannedEdit",
  z.object({
    path: z.string(),
    classification: z.enum(["authoritative", "restatement"]),
    matchCount: z.number().int().nonnegative(),
    baseVersionHash: z.string().optional(),
    diffText: z.string(),
  }),
);

export const FactSweepHistoricalRecordSchema = namedSchema(
  "FactSweepHistoricalRecord",
  z.object({
    path: z.string(),
    reason: z.string(),
    matchCount: z.number().int().nonnegative(),
  }),
);

export const FactSweepCreatedProposalSchema = namedSchema(
  "FactSweepCreatedProposal",
  KbProposalSchema.extend({
    classification: z.enum(["authoritative", "restatement"]),
  }),
);

export const FactSweepResponseSchema = namedSchema(
  "FactSweepResponse",
  z.object({
    kbId: z.string(),
    applied: z.boolean(),
    targetPath: z.string(),
    targetTitle: z.string(),
    staleClaim: z.string(),
    newFact: z.string(),
    totalScanned: z.number().int().nonnegative(),
    totalAffected: z.number().int().nonnegative(),
    authoritative: FactSweepPlannedEditSchema.nullable(),
    restatements: z.array(FactSweepPlannedEditSchema),
    plannedEdits: z.array(FactSweepPlannedEditSchema),
    historicalPreserved: z.array(FactSweepHistoricalRecordSchema),
    createdProposals: z.array(FactSweepCreatedProposalSchema),
  }),
);

export const InspectedPageClaimsEntrySchema = namedSchema(
  "InspectedPageClaimsEntry",
  z.object({
    page: z.string(),
    pageVersion: z.string(),
    schemaVersion: z.number().int().positive(),
    claims: z.array(InspectedClaimRef),
    verification: OkfActorEventWireSchema.optional(),
  }),
);

export const KbClaimsFullResponseSchema = namedSchema(
  "KbClaimsResponse",
  z.object({
    pages: z.array(InspectedPageClaimsEntrySchema),
    issues: z.array(GroundingIssueRef),
  }),
);

export const KbClaimsIssuesResponseSchema = z.object({
  issues: z.array(GroundingIssueRef),
});

export const KbClaimsResponseSchema = z.union([
  KbClaimsFullResponseSchema,
  KbClaimsIssuesResponseSchema,
]);

export const CreateProposalRequestSchema = CreateProposalInputSchema.extend({
  blockOnDlp: z.boolean().optional(),
});

export const DataSourceListResponseSchema = namedSchema(
  "DataSourceListResponse",
  z.object({
    sources: z.array(DataSourceRef),
    pagination: PaginationMetaRef,
  }),
);

export const RawFileSummarySchema = namedSchema(
  "RawFileSummary",
  z.object({
    path: z.string(),
    title: z.string(),
  }),
);

export const SourceContentResponseSchema = namedSchema(
  "SourceContentResponse",
  z.object({
    source: DataSourceRef,
    markdown: z.string(),
    untrusted: z.literal(true),
  }),
);

export const SourceChunkSchema = namedSchema(
  "SourceChunk",
  z.object({
    id: z.string(),
    sourceId: z.string(),
    kbId: z.string(),
    chunkIndex: z.number().int().nonnegative(),
    content: z.string(),
    heading: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()),
  }),
);

export const SourceChunkListResponseSchema = namedSchema(
  "SourceChunkListResponse",
  z.object({
    source: DataSourceRef,
    chunks: z.array(SourceChunkSchema),
    pagination: PaginationMetaRef,
  }),
);

export const SyncSourceResponseSchema = namedSchema(
  "SyncSourceResponse",
  z.object({
    source: DataSourceRef,
    driftIssues: z.array(GroundingIssueRef),
  }),
);

export const ReindexResponseSchema = namedSchema(
  "ReindexResponse",
  z.object({
    kbId: z.string(),
    pageCount: z.number().int().nonnegative(),
    sectionCount: z.number().int().nonnegative(),
  }),
);

export const CompileJobListResponseSchema = namedSchema(
  "CompileJobListResponse",
  z.object({
    jobs: z.array(CompileJobRef),
    pagination: PaginationMetaRef,
  }),
);

export const CreateFaqFromFeedbackInputSchema = z.object({
  feedbackId: z.string().trim().min(1),
  question: z.string().trim().min(1).max(2000).optional(),
  answer: z.string().trim().min(1).max(50000),
  similarQuestions: z
    .array(z.string().trim().min(1).max(2000))
    .max(50)
    .optional(),
  sourcePage: z.string().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  resolveFeedback: z.boolean().optional(),
});

export const CreateFaqFromFeedbackResponseSchema = namedSchema(
  "CreateFaqFromFeedbackResponse",
  z.object({
    faq: KbFaqRef,
    feedback: ChatFeedbackRef,
  }),
);

export const kbsContract = oc.router({
  get: kbBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}",
        summary: "Get knowledge base",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(z.object({ kb: KnowledgeBaseRef })),

  getActivity: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/activity",
        summary:
          "Check for sources and an active compile job, plus maintenance counts for authorized roles",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(KbActivitySchema),

  saveDomain: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/domains",
        summary:
          "Save an OKF business domain. Existing published pages require review",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: SaveDomainSchema,
      }),
    )
    .output(SaveBusinessPageResponseSchema),

  compileScenario: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/scenarios/compile",
        summary:
          "Preview linked evidence using the current source and document versions",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: ScenarioCompileSchema,
      }),
    )
    .output(ScenarioCompilationRef),

  readScenarioEvidence: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/scenarios/evidence",
        summary: "Read untrusted source text for an exact scenario reference",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: ReadScenarioEvidenceSchema,
      }),
    )
    .output(ScenarioEvidenceRef),

  evaluateScenarios: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/scenarios/evaluate",
        summary:
          "Run cases or replay a saved suite. Save and replay require page write permission",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: RunEvaluationSchema,
      }),
    )
    .output(EvaluationRunRef),

  listScenarioEvaluations: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/scenarios/evaluations",
        summary: "List saved evaluations for maintainers",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PageAlignedPaginationQuerySchema.optional(),
      }),
    )
    .output(EvaluationHistoryRef),

  getScenarioEvaluation: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/scenarios/evaluations/{runId}",
        summary: "Read a saved evaluation and individual tasks",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          runId: z.string().min(1),
        }),
      }),
    )
    .output(EvaluationRunRef),

  listScenarios: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/scenarios",
        summary:
          "Read domain and scenario dependencies, evidence and readiness",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(ScenarioListRef),

  saveScenario: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/scenarios",
        summary:
          "Save scenario draft or propose changes to a published version",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: SaveScenarioSchema,
      }),
    )
    .output(SaveBusinessPageResponseSchema),

  getQaProfile: kbBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/qa-profile",
        summary:
          "Get adaptive QA profile, source composition, readiness, and starter questions for a knowledge base",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(KbQaProfileResponseRef),

  update: kbMutationBase
    .meta(
      openapi({
        method: "PATCH",
        path: "/kbs/{kbId}",
        summary: "Update knowledge base metadata",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: UpdateKnowledgeBaseInputSchema,
      }),
    )
    .output(z.object({ kb: KnowledgeBaseRef })),

  delete: kbMutationBase
    .meta(
      openapi({
        method: "DELETE",
        path: "/kbs/{kbId}",
        summary: "Delete knowledge base and Git storage (kb:delete, admin+)",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(DeletedResponseSchema),

  getPageContent: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/pages/content",
        outputStructure: "detailed",
        summary: "Read OKF page markdown, claims, and validation",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: z.object({ path: z.string().min(1) }),
        headers: IfNoneMatchHeadersSchema,
      }),
    )
    .output(
      z.union([
        z.object({
          status: z.literal(200).meta({ description: "Page content" }),
          headers: EtagResponseHeadersSchema,
          body: PageContentResponseSchema,
        }),
        z.object({
          status: z.literal(304).meta({ description: "Not Modified" }),
          headers: EtagResponseHeadersSchema,
        }),
      ]),
    ),

  upsertPageContent: pageMutationBase
    .errors(withErrors("HTTP_412"))
    .meta(
      openapi({
        method: "PUT",
        path: "/kbs/{kbId}/pages/content",
        outputStructure: "detailed",
        summary:
          "Upsert OKF page with repair, Git commit, index sync, and H2 re-index",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: z
          .object({
            force: z.string().optional(),
          })
          .optional(),
        headers: z
          .object({
            "if-match": z.string().optional(),
          })
          .optional(),
        body: UpsertPageContentInputSchema,
      }),
    )
    .output(
      z.object({
        status: z.literal(200).meta({ description: "Upserted page content" }),
        headers: z.object({
          etag: z.string().min(1).meta({
            description: "Fresh entity tag for the updated page revision",
          }),
        }),
        body: UpsertPageResponseSchema,
      }),
    ),

  verifyPage: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/pages/verify",
        summary:
          "Verify a page and optionally publish a draft or renew stale_after (kb:update, editor+)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: VerifyPageRequestSchema,
      }),
    )
    .output(VerifyPageResponseRef),

  applyPageClaims: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/pages/claims",
        summary:
          "Apply grounded claim mutations to OKF page (page:write, editor+)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: ApplyPageClaimsInputSchema,
      }),
    )
    .output(ApplyPageClaimsResponseSchema),

  checkDuplicatePages: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/pages/check-duplicate",
        summary:
          "Pre-write duplicate guard checking candidate title, aliases, and Markdown against existing KB pages with createSafety (kb:read)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: CheckDuplicateInputSchema,
      }),
    )
    .output(CheckDuplicateResponseSchema),

  deletePageContent: pageMutationBase
    .meta(
      openapi({
        method: "DELETE",
        path: "/kbs/{kbId}/pages/content",
        summary: "Delete OKF page",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: z.object({ path: z.string().min(1) }),
      }),
    )
    .output(DeletedResponseSchema),

  movePage: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/pages/move",
        summary:
          "Move/rename an OKF page atomically with relative Markdown link rewriting and claims migration (page:write, editor+)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: MoveOkfPageInputSchema,
      }),
    )
    .output(MoveOkfPageResponseRef),

  getPageHistory: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/pages/history",
        summary: "Git revision history for KB or page",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PaginationQuerySchema.extend({
          path: z.string().optional(),
        }).optional(),
      }),
    )
    .output(PageHistoryResponseSchema),

  getPageDiff: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/pages/diff",
        summary: "Unified Git diff between two revisions",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: z.object({
          path: z.string().min(1),
          from: z.string().min(1),
          to: z.string().optional(),
        }),
      }),
    )
    .output(z.object({ diff: PageDiffRef })),

  rollbackPage: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/pages/rollback",
        summary: "Rollback OKF page to prior Git revision",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: RollbackPageRequestSchema,
      }),
    )
    .output(z.object({ page: OkfPageRef })),

  runFactSweep: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/facts/sweep",
        outputStructure: "detailed",
        summary:
          "Plan or apply a tri-state fact sweep across authoritative and restatement pages while preserving historical pages",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: FactSweepInputSchema,
      }),
    )
    .output(
      z.union([
        z.object({
          status: z
            .literal(200)
            .meta({ description: "Dry-run fact sweep plan" }),
          body: FactSweepResponseSchema,
        }),
        z.object({
          status: z
            .literal(201)
            .meta({ description: "Fact sweep applied and proposals created" }),
          body: FactSweepResponseSchema,
        }),
      ]),
    ),

  migrateV03: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/migrate-v03",
        requestBodyHint: "json",
        summary:
          "Migrate knowledge base bundle to OKF v0.3 with optional RFC-3986 portable link conversion (kb:update, editor+)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: optionalJsonBody(MigrateOkfV03InputSchema),
      }),
    )
    .output(MigrateOkfV03ResponseRef),

  sharePattern: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/patterns/share",
        summary:
          "Sanitize and anonymize a pattern page with DLP guard and optionally publish into targetKbId",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: SharePatternInputSchema,
      }),
    )
    .output(SharePatternResponseRef),

  pullPatterns: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/patterns/pull",
        summary:
          "Pull sanitized, non-blocked, duplicate-safe pattern pages from sourceKbId into this KB",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: PullPatternsInputSchema,
      }),
    )
    .output(PullPatternsResponseRef),

  exportOkf: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/export/okf",
        outputStructure: "detailed",
        summary:
          "Export complete portable OKF v0.3 bundle from committed HEAD with headSha and UTF-8/base64 files",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        headers: IfNoneMatchHeadersSchema,
      }),
    )
    .output(
      z.union([
        z.object({
          status: z
            .literal(200)
            .meta({ description: "Portable OKF v0.3 bundle snapshot" }),
          headers: EtagResponseHeadersSchema,
          body: ExportOkfBundleResponseRef,
        }),
        z.object({
          status: z.literal(304).meta({ description: "Not Modified" }),
          headers: EtagResponseHeadersSchema,
        }),
      ]),
    ),

  importOkf: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/import/okf",
        summary:
          "Import an OKF v0.3 portable bundle in merge or replace mode with atomic Git commit and full reindex (page:write, editor+)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: ImportOkfBundleInputSchema,
      }),
    )
    .output(ImportOkfBundleResponseRef),

  pushBundle: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/bundle/push",
        summary:
          "Atomically push portable OKF v0.3 bundle upserts and deletes with optimistic expectedHeadSha check (kb:read + page:write)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: PushOkfBundleInputSchema,
      }),
    )
    .output(PushOkfBundleResponseRef),

  getClaims: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/claims",
        summary: "Inspect grounded claims and evidence drift",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: z
          .object({
            view: z
              .string()
              .meta({
                description:
                  'Set to "issues" to return only grounding issues; other values return full claims and issues.',
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .output(KbClaimsResponseSchema),

  checkDiff: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/claims/check-diff",
        summary:
          "Check a unified git diff or changed file list against KB claims and sources for drift",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: CheckDiffRequestSchema,
      }),
    )
    .output(CheckDiffResponseRef),

  createProposal: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/proposals",
        successStatus: 201,
        summary: "Create a draft OKF page revision proposal",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: CreateProposalRequestSchema,
      }),
    )
    .output(z.object({ proposal: KbProposalRef })),

  listProposals: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/proposals",
        summary: "List page revision proposals for a knowledge base",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PaginationQuerySchema.extend({
          status: z.string().optional(),
        }).optional(),
      }),
    )
    .output(KbProposalListResponseRef),

  getProposal: pageBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/proposals/{proposalId}",
        summary: "Get a page revision proposal by ID",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          proposalId: z.string().min(1),
        }),
      }),
    )
    .output(z.object({ proposal: KbProposalRef })),

  approveProposal: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/proposals/{proposalId}/approve",
        requestBodyHint: "json",
        summary: "Approve and merge an open page revision proposal into Git",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          proposalId: z.string().min(1),
        }),
        body: optionalJsonBody(ReviewProposalInputSchema),
      }),
    )
    .output(z.object({ proposal: KbProposalRef, page: OkfPageRef })),

  rejectProposal: pageMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/proposals/{proposalId}/reject",
        requestBodyHint: "json",
        summary: "Reject an open page revision proposal",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          proposalId: z.string().min(1),
        }),
        body: optionalJsonBody(ReviewProposalInputSchema),
      }),
    )
    .output(z.object({ proposal: KbProposalRef })),

  listSources: sourceBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/sources",
        summary: "List ingested data sources",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(DataSourceListResponseSchema),

  listRawFiles: sourceBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/raw-files",
        summary:
          "List Markdown files from the raw directory of the imported knowledge bundle (viewer+)",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(z.object({ files: z.array(RawFileSummarySchema) })),

  getSourceContent: sourceBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/sources/{sourceId}/content",
        summary:
          "Read the full stored source text before compilation (viewer+)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          sourceId: z.string().min(1),
        }),
      }),
    )
    .output(SourceContentResponseSchema),

  listSourceChunks: sourceBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/sources/{sourceId}/chunks",
        summary:
          "List paginated source chunks with optional search filtering (viewer+)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          sourceId: z.string().min(1),
        }),
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(SourceChunkListResponseSchema),

  syncSource: sourceMutationBase
    .errors(withErrors("HTTP_502"))
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/sources/{sourceId}/sync",
        requestBodyHint: "none",
        summary: "Refresh a standalone source and run claims drift preflight",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          sourceId: z.string().min(1),
        }),
      }),
    )
    .output(SyncSourceResponseSchema),

  deleteSource: sourceMutationBase
    .meta(
      openapi({
        method: "DELETE",
        path: "/kbs/{kbId}/sources/{sourceId}",
        summary: "Delete data source",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          sourceId: z.string().min(1),
        }),
      }),
    )
    .output(DeletedResponseSchema),

  triggerCompile: sourceMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/compile",
        successStatus: 202,
        requestBodyHint: "json",
        summary:
          "Enqueue async OKF wiki compile job (supports resumeJobId checkpoint resume)",
        spec: withIdempotencyResponseHeader,
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        headers: IdempotencyHeadersSchema.optional(),
        body: optionalJsonBody(TriggerCompileJobInputSchema),
      }),
    )
    .output(z.object({ job: CompileJobRef })),

  reindex: sourceMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/reindex",
        requestBodyHint: "none",
        summary: "Rebuild KB OKF H2 section index (editor+)",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(ReindexResponseSchema),

  listJobs: sourceBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/jobs",
        summary: "List compile jobs for KB",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(CompileJobListResponseSchema),

  createRequest: kbMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/requests",
        successStatus: 201,
        summary: "Ask library maintainers to fill a knowledge gap (kb:read)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: RequestKnowledgeInputSchema,
      }),
    )
    .output(z.object({ request: KnowledgeRequestRef })),

  listRequests: kbBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/requests",
        summary: "List my knowledge requests or the team queue with page:write",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PageAlignedPaginationQuerySchema.extend({
          status: RequestStatusSchema.optional(),
          scope: z.enum(["mine", "team"]).optional(),
        }).optional(),
      }),
    )
    .output(KnowledgeRequestListRef),

  getRequest: kbBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/requests/{requestId}",
        summary: "Get a knowledge request by ID",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          requestId: z.string().min(1),
        }),
        query: z
          .object({
            scope: z
              .string()
              .meta({
                description:
                  'Optional visibility scope ("mine" or "team"); other values fall back to default visibility.',
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .output(z.object({ request: KnowledgeRequestRef })),

  replyToRequest: kbMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/requests/{requestId}/reply",
        summary:
          "Reply to a pending request and optionally link a current OKF page (page:write)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          requestId: z.string().min(1),
        }),
        body: ReplyToRequestInputSchema,
      }),
    )
    .output(z.object({ request: KnowledgeRequestRef })),

  listFaqs: kbBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/faqs",
        summary: "List curated FAQ entries for a knowledge base (kb:read)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PageAlignedPaginationQuerySchema.extend({
          enabledOnly: z.string().optional(),
        }).optional(),
      }),
    )
    .output(KbFaqListResponseRef),

  createFaq: kbMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/faqs",
        successStatus: 201,
        summary: "Create a curated FAQ entry (page:write)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: CreateKbFaqInputSchema,
      }),
    )
    .output(z.object({ faq: KbFaqRef })),

  createFaqFromFeedback: kbMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/faqs/from-feedback",
        successStatus: 201,
        summary:
          "Convert a chat feedback item into a curated FAQ entry and optionally resolve the feedback (page:write)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: CreateFaqFromFeedbackInputSchema,
      }),
    )
    .output(CreateFaqFromFeedbackResponseSchema),

  updateFaq: kbMutationBase
    .meta(
      openapi({
        method: "PATCH",
        path: "/kbs/{kbId}/faqs/{faqId}",
        summary: "Update a curated FAQ entry (page:write)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          faqId: z.string().min(1),
        }),
        body: UpdateKbFaqInputSchema,
      }),
    )
    .output(z.object({ faq: KbFaqRef })),

  deleteFaq: kbMutationBase
    .meta(
      openapi({
        method: "DELETE",
        path: "/kbs/{kbId}/faqs/{faqId}",
        summary: "Delete a curated FAQ entry (page:write)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          faqId: z.string().min(1),
        }),
      }),
    )
    .output(DeletedResponseSchema),
});

export type KbsContract = typeof kbsContract;
