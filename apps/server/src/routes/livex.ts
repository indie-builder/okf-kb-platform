import * as S from "@okf-kb/shared";
import { badRequest } from "../services/errors.js";
import type { KbService } from "../services/kb-service.js";
import * as H from "./helpers.js";

const parseCsv = (c: H.Ctx, key: string) => {
  const items = (c.req.queries(key) ?? [])
    .flatMap((v) => v.split(","))
    .map((x) => x.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
};

const parseBool = (raw: string | undefined, key: string) => {
  const v = raw?.trim().toLowerCase();
  if (!v) return undefined;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  throw badRequest(`Invalid boolean query parameter "${key}": "${raw}".`);
};

const parseIntParam = (raw: string | undefined, key: string) => {
  const v = raw?.trim();
  if (!v) return undefined;
  if (!/^\d+$/u.test(v))
    throw badRequest(`Invalid integer query parameter "${key}": "${raw}".`);
  return Number.parseInt(v, 10);
};

export function createLiveXRoutes(s: KbService) {
  const r = H.createRouter();
  const { g, p, d, pj, oj } = H.bind(r, "/kbs/:kbId");
  const { pq } = H;

  pj(
    "/ledgers",
    S.OpenLedgerInputSchema,
    s.openVerificationLedger.bind(s),
    201,
  );
  g("/ledgers", (a, id, _, c) =>
    s.listVerificationLedgers(a, id, {
      ...pq(c),
      taskKey: c.req.query("taskKey")?.trim() || undefined,
      status: S.VerificationLedgerStatusSchema.optional().parse(
        c.req.query("status")?.trim() || undefined,
      ),
      scenarioPath: c.req.query("scenarioPath")?.trim() || undefined,
    }),
  );
  g("/ledgers/:ledgerId", s.getVerificationLedger.bind(s));
  pj(
    "/ledgers/:ledgerId/events",
    S.RecordLedgerEventInputSchema,
    (a, id, d, lid) => s.recordLedgerEvent(a, id, lid, d),
  );

  g("/business-graph", (a, id, _, c) => {
    const query = S.BusinessGraphQuerySchema.parse(
      H.compact({
        includeWorkspace: parseBool(
          c.req.query("includeWorkspace"),
          "includeWorkspace",
        ),
        kbIds: parseCsv(c, "kbIds"),
        rootId: c.req.query("rootId")?.trim() || undefined,
        depth: parseIntParam(c.req.query("depth"), "depth"),
        direction: c.req.query("direction")?.trim() || undefined,
        edgeTypes: parseCsv(c, "edgeTypes"),
        nodeKinds: parseCsv(c, "nodeKinds"),
      }),
    );
    return s.getBusinessGraph(a, id, query);
  });
  pj("/impact-analysis", S.ImpactAnalysisQuerySchema, s.analyzeImpact.bind(s));

  oj(
    "/scenarios/audit",
    S.ScenarioAuditRequestSchema,
    s.runScenarioSelfAudit.bind(s),
  );
  g("/scenarios/audits", (a, id, _, c) => s.listScenarioAudits(a, id, pq(c)));
  g("/scenarios/audits/:auditId", s.getScenarioAudit.bind(s));

  p("/proposals/:proposalId/rebase", s.rebaseProposal.bind(s));

  pj("/benchmarks/run", S.RunBenchmarkInputSchema, s.runBenchmark.bind(s));
  pj(
    "/benchmarks/rerun",
    S.RerunBenchmarkInputSchema,
    s.rerunBenchmark.bind(s),
  );
  g("/benchmarks", (a, id, _, c) => s.listBenchmarks(a, id, pq(c)));
  g("/benchmarks/:runId", s.getBenchmark.bind(s));

  oj(
    "/eval-suites/generate",
    S.GenerateEvalSuiteInputSchema,
    s.generateEvalSuite.bind(s),
  );
  g("/eval-suites", (a, id, _, c) => s.listEvalSuites(a, id, pq(c)));
  g("/eval-suites/:suiteId", s.getEvalSuite.bind(s));
  d("/eval-suites/:suiteId", s.deleteEvalSuite.bind(s));
  oj(
    "/eval-suites/:suiteId/run",
    S.RunEvalSuiteInputSchema,
    (a, id, body, suiteId) => s.runEvalSuite(a, id, suiteId, body),
  );

  g("/computations", s.listAttestedComputations.bind(s));
  pj(
    "/computations/approve",
    S.ApproveComputationDefinitionInputSchema,
    s.approveComputationDefinition.bind(s),
  );
  pj(
    "/computations/receipts",
    S.RecordComputationReceiptInputSchema,
    s.recordComputationReceipt.bind(s),
  );
  pj(
    "/computations/attest",
    S.AttestComputationInputSchema,
    s.attestComputation.bind(s),
  );

  return r;
}
