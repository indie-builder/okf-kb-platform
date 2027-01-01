import {
  BusinessGraphQuerySchema,
  GenerateEvalSuiteInputSchema,
  RunEvalSuiteInputSchema,
  VerificationLedgerStatusSchema,
} from "@okf-kb/shared";
import { badRequest } from "../services/errors.js";
import { actorOf, livexOs, paginationOf } from "./context.js";

const parseCsvList = (
  values: string | readonly string[] | undefined,
): string[] | undefined => {
  const list: readonly string[] =
    values === undefined ? [] : typeof values === "string" ? [values] : values;
  const items = list
    .flatMap((value) => value.split(","))
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
};

export const livexRouter = livexOs.router({
  openLedger: livexOs.openLedger.handler(({ input, context }) =>
    context.kbService.openVerificationLedger(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  listLedgers: livexOs.listLedgers.handler(({ input, context }) =>
    context.kbService.listVerificationLedgers(
      actorOf(context),
      input.params.kbId,
      {
        ...paginationOf(context),
        taskKey: input.query?.taskKey?.trim() || undefined,
        status: VerificationLedgerStatusSchema.optional().parse(
          input.query?.status?.trim() || undefined,
        ),
        scenarioPath: input.query?.scenarioPath?.trim() || undefined,
      },
    ),
  ),

  getLedger: livexOs.getLedger.handler(({ input, context }) =>
    context.kbService.getVerificationLedger(
      actorOf(context),
      input.params.kbId,
      input.params.ledgerId,
    ),
  ),

  recordLedgerEvent: livexOs.recordLedgerEvent.handler(({ input, context }) =>
    context.kbService.recordLedgerEvent(
      actorOf(context),
      input.params.kbId,
      input.params.ledgerId,
      input.body,
    ),
  ),

  getBusinessGraph: livexOs.getBusinessGraph.handler(({ input, context }) => {
    const rawIncludeWorkspace = input.query?.includeWorkspace;
    const normalizedBool = rawIncludeWorkspace?.trim().toLowerCase();
    let includeWorkspace: boolean | undefined;
    if (normalizedBool) {
      if (normalizedBool === "true" || normalizedBool === "1") {
        includeWorkspace = true;
      } else if (normalizedBool === "false" || normalizedBool === "0") {
        includeWorkspace = false;
      } else {
        throw badRequest(
          `Invalid boolean query parameter "includeWorkspace": "${rawIncludeWorkspace}".`,
        );
      }
    }

    const rawDepth = input.query?.depth;
    const normalizedDepth = rawDepth?.trim();
    let depth: number | undefined;
    if (normalizedDepth) {
      if (!/^\d+$/u.test(normalizedDepth)) {
        throw badRequest(
          `Invalid integer query parameter "depth": "${rawDepth}".`,
        );
      }
      depth = Number.parseInt(normalizedDepth, 10);
    }

    const query = BusinessGraphQuerySchema.parse(
      Object.fromEntries(
        Object.entries({
          includeWorkspace,
          kbIds: parseCsvList(input.query?.kbIds),
          rootId: input.query?.rootId?.trim() || undefined,
          depth,
          direction: input.query?.direction?.trim() || undefined,
          edgeTypes: parseCsvList(input.query?.edgeTypes),
          nodeKinds: parseCsvList(input.query?.nodeKinds),
        }).filter(([, value]) => value !== undefined),
      ),
    );
    return context.kbService.getBusinessGraph(
      actorOf(context),
      input.params.kbId,
      query,
    );
  }),

  analyzeImpact: livexOs.analyzeImpact.handler(({ input, context }) =>
    context.kbService.analyzeImpact(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  runScenarioAudit: livexOs.runScenarioAudit.handler(({ input, context }) =>
    context.kbService.runScenarioSelfAudit(
      actorOf(context),
      input.params.kbId,
      input.body ?? {},
    ),
  ),

  listScenarioAudits: livexOs.listScenarioAudits.handler(({ input, context }) =>
    context.kbService.listScenarioAudits(
      actorOf(context),
      input.params.kbId,
      paginationOf(context),
    ),
  ),

  getScenarioAudit: livexOs.getScenarioAudit.handler(({ input, context }) =>
    context.kbService.getScenarioAudit(
      actorOf(context),
      input.params.kbId,
      input.params.auditId,
    ),
  ),

  rebaseProposal: livexOs.rebaseProposal.handler(({ input, context }) =>
    context.kbService.rebaseProposal(
      actorOf(context),
      input.params.kbId,
      input.params.proposalId,
    ),
  ),

  runBenchmark: livexOs.runBenchmark.handler(({ input, context }) =>
    context.kbService.runBenchmark(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  rerunBenchmark: livexOs.rerunBenchmark.handler(({ input, context }) =>
    context.kbService.rerunBenchmark(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  listBenchmarks: livexOs.listBenchmarks.handler(({ input, context }) =>
    context.kbService.listBenchmarks(
      actorOf(context),
      input.params.kbId,
      paginationOf(context),
    ),
  ),

  getBenchmark: livexOs.getBenchmark.handler(({ input, context }) =>
    context.kbService.getBenchmark(
      actorOf(context),
      input.params.kbId,
      input.params.runId,
    ),
  ),

  generateEvalSuite: livexOs.generateEvalSuite.handler(({ input, context }) =>
    context.kbService.generateEvalSuite(
      actorOf(context),
      input.params.kbId,
      input.body ?? GenerateEvalSuiteInputSchema.parse({}),
    ),
  ),

  listEvalSuites: livexOs.listEvalSuites.handler(({ input, context }) =>
    context.kbService.listEvalSuites(
      actorOf(context),
      input.params.kbId,
      paginationOf(context),
    ),
  ),

  getEvalSuite: livexOs.getEvalSuite.handler(({ input, context }) =>
    context.kbService.getEvalSuite(
      actorOf(context),
      input.params.kbId,
      input.params.suiteId,
    ),
  ),

  deleteEvalSuite: livexOs.deleteEvalSuite.handler(({ input, context }) =>
    context.kbService.deleteEvalSuite(
      actorOf(context),
      input.params.kbId,
      input.params.suiteId,
    ),
  ),

  runEvalSuite: livexOs.runEvalSuite.handler(({ input, context }) =>
    context.kbService.runEvalSuite(
      actorOf(context),
      input.params.kbId,
      input.params.suiteId,
      input.body ?? RunEvalSuiteInputSchema.parse({}),
    ),
  ),

  listComputations: livexOs.listComputations.handler(({ input, context }) =>
    context.kbService.listAttestedComputations(
      actorOf(context),
      input.params.kbId,
    ),
  ),

  approveComputation: livexOs.approveComputation.handler(({ input, context }) =>
    context.kbService.approveComputationDefinition(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),

  recordComputationReceipt: livexOs.recordComputationReceipt.handler(
    ({ input, context }) =>
      context.kbService.recordComputationReceipt(
        actorOf(context),
        input.params.kbId,
        input.body,
      ),
  ),

  attestComputation: livexOs.attestComputation.handler(({ input, context }) =>
    context.kbService.attestComputation(
      actorOf(context),
      input.params.kbId,
      input.body,
    ),
  ),
});
