import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import {
  BusinessGraphResponseSchema,
  GRAPH_DIRECTIONS,
  ImpactAnalysisQuerySchema,
  ImpactAnalysisResponseSchema,
} from "../graph.js";
import {
  ApproveComputationDefinitionInputSchema,
  AttestComputationInputSchema,
  AttestComputationVerdictSchema,
  AttestedComputationContractSchema,
  ComputationApprovalRecordSchema,
  RecordComputationReceiptInputSchema,
  RecordComputationReceiptResponseSchema,
} from "../okf.js";
import {
  RebaseProposalResultSchema,
  ScenarioAuditHistorySchema,
  ScenarioAuditRequestSchema,
  ScenarioAuditRunSchema,
} from "../proposal.js";
import {
  LedgerEventResponseSchema,
  LedgerListResponseSchema,
  OpenLedgerInputSchema,
  RecordLedgerEventInputSchema,
  VERIFICATION_LEDGER_STATUSES,
  VerificationLedgerSchema,
} from "../retrieval.js";
import {
  BenchmarkHistorySchema,
  BenchmarkRunSchema,
  EvalSuiteListResponseSchema,
  EvalSuiteRunResponseSchema,
  EvalSuiteSchema,
  GenerateEvalSuiteInputSchema,
  GenerateEvalSuiteResponseSchema,
  RerunBenchmarkInputSchema,
  RunBenchmarkInputSchema,
  RunEvalSuiteInputSchema,
} from "../scenarios.js";
import {
  PageAlignedPaginationQuerySchema,
  PaginationQuerySchema,
  namedSchema,
  optionalJsonBody,
  optionalTrimmedEnumQuery,
  v1Contract,
  v1MutationContract,
} from "./common.js";

const livexBase = v1Contract.meta(openapi({ tags: ["OKF Pages"] }));
const livexMutationBase = v1MutationContract.meta(
  openapi({ tags: ["OKF Pages"] }),
);

const KbParamsSchema = z.object({
  kbId: z.string().min(1),
});

const RepeatedStringQuerySchema = z
  .union([z.string(), z.array(z.string())])
  .optional();

const VerificationLedgerRef = namedSchema(
  "VerificationLedger",
  VerificationLedgerSchema,
);
const LedgerListResponseRef = namedSchema(
  "LedgerListResponse",
  LedgerListResponseSchema,
);
const LedgerEventResponseRef = namedSchema(
  "LedgerEventResponse",
  LedgerEventResponseSchema,
);
const BusinessGraphResponseRef = namedSchema(
  "BusinessGraphResponse",
  BusinessGraphResponseSchema,
);
const ImpactAnalysisResponseRef = namedSchema(
  "ImpactAnalysisResponse",
  ImpactAnalysisResponseSchema,
);
const ScenarioAuditRunRef = namedSchema(
  "ScenarioAuditRun",
  ScenarioAuditRunSchema,
);
const ScenarioAuditHistoryRef = namedSchema(
  "ScenarioAuditHistory",
  ScenarioAuditHistorySchema,
);
const RebaseProposalResultRef = namedSchema(
  "RebaseProposalResult",
  RebaseProposalResultSchema,
);
const BenchmarkRunRef = namedSchema("BenchmarkRun", BenchmarkRunSchema);
const BenchmarkHistoryRef = namedSchema(
  "BenchmarkHistory",
  BenchmarkHistorySchema,
);
const GenerateEvalSuiteResponseRef = namedSchema(
  "GenerateEvalSuiteResponse",
  GenerateEvalSuiteResponseSchema,
);
const EvalSuiteListResponseRef = namedSchema(
  "EvalSuiteList",
  EvalSuiteListResponseSchema,
);
const EvalSuiteRef = namedSchema("EvalSuite", EvalSuiteSchema);
const EvalSuiteRunResponseRef = namedSchema(
  "EvalSuiteRunResponse",
  EvalSuiteRunResponseSchema,
);
export const OkfComputationParamWireSchema = namedSchema(
  "OkfComputationParamWire",
  z.looseObject({
    name: z.string().min(1),
    type: z.string().min(1),
    required: z.boolean(),
    description: z.string().optional(),
    default: z.unknown().optional(),
  }),
);

export const OkfComputationDefWireSchema = namedSchema(
  "OkfComputationDefWire",
  AttestedComputationContractSchema.extend({
    parameters: z.array(OkfComputationParamWireSchema),
  }),
);

const AttestedComputationListResponseRef = namedSchema(
  "AttestedComputationListResponse",
  z.object({
    kbId: z.string().min(1),
    revisionSha: z.string().min(1),
    items: z.array(OkfComputationDefWireSchema),
  }),
);
const ComputationApprovalRecordRef = namedSchema(
  "ComputationApprovalRecord",
  ComputationApprovalRecordSchema,
);
const RecordComputationReceiptResponseRef = namedSchema(
  "RecordComputationReceiptResponse",
  RecordComputationReceiptResponseSchema,
);
const AttestComputationVerdictRef = namedSchema(
  "AttestComputationVerdict",
  AttestComputationVerdictSchema,
);

export const ListLedgersWireQuerySchema = PaginationQuerySchema.extend({
  taskKey: z.string().optional(),
  status: optionalTrimmedEnumQuery(VERIFICATION_LEDGER_STATUSES),
  scenarioPath: z.string().optional(),
});

export const BusinessGraphWireQuerySchema = z.object({
  includeWorkspace: z.string().optional(),
  kbIds: RepeatedStringQuerySchema,
  rootId: z.string().optional(),
  depth: z.string().optional(),
  direction: optionalTrimmedEnumQuery(GRAPH_DIRECTIONS),
  edgeTypes: RepeatedStringQuerySchema,
  nodeKinds: RepeatedStringQuerySchema,
});

export const DeleteEvalSuiteResponseSchema = namedSchema(
  "DeleteEvalSuiteResponse",
  z.object({
    deleted: z.literal(true),
    suiteId: z.string().min(1),
  }),
);

export const livexContract = oc.router({
  openLedger: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/ledgers",
        successStatus: 201,
        summary: "Open or reuse an active verification ledger for a task",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: OpenLedgerInputSchema,
      }),
    )
    .output(VerificationLedgerRef),

  listLedgers: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/ledgers",
        summary: "List verification ledgers for a knowledge base",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: ListLedgersWireQuerySchema.optional(),
      }),
    )
    .output(LedgerListResponseRef),

  getLedger: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/ledgers/{ledgerId}",
        summary: "Get a verification ledger by ID",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          ledgerId: z.string().min(1),
        }),
      }),
    )
    .output(VerificationLedgerRef),

  recordLedgerEvent: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/ledgers/{ledgerId}/events",
        summary: "Record an atomic verification event on a ledger",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          ledgerId: z.string().min(1),
        }),
        body: RecordLedgerEventInputSchema,
      }),
    )
    .output(LedgerEventResponseRef),

  getBusinessGraph: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/business-graph",
        queryStyles: {
          kbIds: "array",
          edgeTypes: "array",
          nodeKinds: "array",
        },
        summary:
          "Build or expand the business domain, scenario, capability, and dependency graph",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: BusinessGraphWireQuerySchema.optional(),
      }),
    )
    .output(BusinessGraphResponseRef),

  analyzeImpact: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/impact-analysis",
        summary:
          "Analyze downstream and upstream business impact for a file, symbol, event, config flag, or scenario",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: ImpactAnalysisQuerySchema,
      }),
    )
    .output(ImpactAnalysisResponseRef),

  runScenarioAudit: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/scenarios/audit",
        requestBodyHint: "json",
        summary:
          "Run a scenario self-audit detecting drift, unregistered consumers/entrypoints, and optional auto-proposals",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: optionalJsonBody(ScenarioAuditRequestSchema),
      }),
    )
    .output(ScenarioAuditRunRef),

  listScenarioAudits: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/scenarios/audits",
        summary: "List historical scenario self-audit runs",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PageAlignedPaginationQuerySchema.optional(),
      }),
    )
    .output(ScenarioAuditHistoryRef),

  getScenarioAudit: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/scenarios/audits/{auditId}",
        summary: "Get a scenario self-audit run by ID",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          auditId: z.string().min(1),
        }),
      }),
    )
    .output(ScenarioAuditRunRef),

  rebaseProposal: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/proposals/{proposalId}/rebase",
        requestBodyHint: "none",
        summary:
          "Rebase an open proposal candidate branch onto the latest KB HEAD and re-verify dependencies",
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
    .output(RebaseProposalResultRef),

  runBenchmark: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/benchmarks/run",
        summary:
          "Run a multi-arm (no-kb, rag, scenario-kb) benchmark suite against the current committed KB revision",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: RunBenchmarkInputSchema,
      }),
    )
    .output(BenchmarkRunRef),

  rerunBenchmark: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/benchmarks/rerun",
        summary:
          "Rerun selected or affected tasks from a parent benchmark run and compute arm deltas",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: RerunBenchmarkInputSchema,
      }),
    )
    .output(BenchmarkRunRef),

  listBenchmarks: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/benchmarks",
        summary: "List saved benchmark run summaries for a knowledge base",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(BenchmarkHistoryRef),

  getBenchmark: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/benchmarks/{runId}",
        summary: "Get a saved benchmark run and per-task arm results",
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
    .output(BenchmarkRunRef),

  generateEvalSuite: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/eval-suites/generate",
        requestBodyHint: "json",
        summary:
          "Generate a standardized leakage-checked evaluation suite from ready business scenarios (kb:read + page:write)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: optionalJsonBody(GenerateEvalSuiteInputSchema),
      }),
    )
    .output(GenerateEvalSuiteResponseRef),

  listEvalSuites: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/eval-suites",
        summary:
          "List saved evaluation suite summaries without ground truth (kb:read)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        query: PaginationQuerySchema.optional(),
      }),
    )
    .output(EvalSuiteListResponseRef),

  getEvalSuite: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/eval-suites/{suiteId}",
        summary:
          "Read a full saved evaluation suite including routing cases and benchmark tasks (kb:read + page:write)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          suiteId: z.string().min(1),
        }),
      }),
    )
    .output(EvalSuiteRef),

  deleteEvalSuite: livexMutationBase
    .meta(
      openapi({
        method: "DELETE",
        path: "/kbs/{kbId}/eval-suites/{suiteId}",
        summary:
          "Delete an unreferenced saved evaluation suite (page:write; 409 if bound to an external sync connection)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          suiteId: z.string().min(1),
        }),
      }),
    )
    .output(DeleteEvalSuiteResponseSchema),

  runEvalSuite: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/eval-suites/{suiteId}/run",
        requestBodyHint: "json",
        summary:
          "Run a saved evaluation suite against the current KB revision with leakage and drift guards (kb:read + page:write)",
      }),
    )
    .input(
      z.object({
        params: z.object({
          kbId: z.string().min(1),
          suiteId: z.string().min(1),
        }),
        body: optionalJsonBody(RunEvalSuiteInputSchema),
      }),
    )
    .output(EvalSuiteRunResponseRef),

  listComputations: livexBase
    .meta(
      openapi({
        method: "GET",
        path: "/kbs/{kbId}/computations",
        summary:
          "List OKF v0.3 Attested Computation contracts and definition approval states from committed HEAD (kb:read)",
      }),
    )
    .input(z.object({ params: KbParamsSchema }))
    .output(AttestedComputationListResponseRef),

  approveComputation: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/computations/approve",
        summary:
          "Approve a committed OKF v0.3 Attested Computation definition bound to revision and digests (kb:read + attestation:approve)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: ApproveComputationDefinitionInputSchema,
      }),
    )
    .output(ComputationApprovalRecordRef),

  recordComputationReceipt: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/computations/receipts",
        summary:
          "Record an immutable execution receipt for an OKF v0.3 Attested Computation (attestation:record only)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: RecordComputationReceiptInputSchema,
      }),
    )
    .output(RecordComputationReceiptResponseRef),

  attestComputation: livexMutationBase
    .meta(
      openapi({
        method: "POST",
        path: "/kbs/{kbId}/computations/attest",
        summary:
          "Attest an execution jobId against a committed OKF v0.3 Attested Computation contract and authoritative receipt (kb:read)",
      }),
    )
    .input(
      z.object({
        params: KbParamsSchema,
        body: AttestComputationInputSchema,
      }),
    )
    .output(AttestComputationVerdictRef),
});

export type LivexContract = typeof livexContract;
