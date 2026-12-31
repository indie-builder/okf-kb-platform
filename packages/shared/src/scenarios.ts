import { tokenizeOkfBm25 } from "./tokens.js";
import { z } from "zod";
import { PaginationMetaSchema } from "./common.js";
import {
  ContextPackRequestSchema,
  type ContextPackRequest,
  type ContextPackResponse,
} from "./retrieval.js";
import type { ScenarioReport } from "./okf.js";
import { E, arr as a, n, nni, o, s, s1, sMax, trim } from "./_z.js";
import type { I } from "./_z.js";

const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

export function scenarioTermScore(
  terms: readonly string[],
  title: string,
  text: string,
) {
  let primary = 0,
    total = 0;
  for (const term of terms) {
    if (term.length < 2) continue;
    if (title.includes(term)) primary++;
    else if (!text.includes(term)) continue;
    total++;
  }
  return primary && total >= 2 ? primary + total : 0;
}
export function matchScenarioText(
  reports: readonly ScenarioReport[],
  query: string,
) {
  const q = key(query);
  const matches = new Map<ScenarioReport, number>();
  if (!q) return matches;
  const includes = (s: string) => s && (q.includes(s) || s.includes(q));
  const entries = reports.map((r) => {
    const names = [r.title, ...r.aliases].map(key);
    const details = [
      r.domain,
      r.owner,
      ...r.steps.flatMap((s) => [
        s.action,
        s.title ?? "",
        s.symbol ?? "",
        s.when ?? "",
      ]),
    ].map(key);
    if (names.includes(q)) matches.set(r, 0);
    else if (names.some(includes)) matches.set(r, 1);
    else if (details.some(includes)) matches.set(r, 2);
    return { r, names, details };
  });
  if (matches.size) return matches;
  const terms = [...new Set(tokenizeOkfBm25(query))];
  let best = 0;
  for (const { r, names, details } of entries) {
    const score = scenarioTermScore(terms, names.join(" "), details.join(" "));
    if (!score || score < best) continue;
    if (score > best) matches.clear();
    best = score;
    matches.set(r, 3);
  }
  return matches;
}

const ObservationSchema = o(
  "reference:t2000 correct:b? baseline:b? assisted:b?",
).refine(
  (o) =>
    o.correct !== undefined ||
    o.assisted !== undefined ||
    o.baseline !== undefined,
  "Record a reviewed answer or a task outcome.",
);
export const CaseSchema = z.object({
  query: trim(2000),
  activeFiles: ContextPackRequestSchema.shape.activeFiles,
  repository: ContextPackRequestSchema.shape.repository,
  expected: z.array(trim(1000)),
  expectedDomains: z.array(trim(1000)).optional(),
  expectedRepos: z.array(trim(1000)).optional(),
  expectedChains: z.array(trim(200)).optional(),
  requiredPages: z.array(trim(1000)).optional(),
  requiredFacts: z.array(trim(1000)).optional(),
  strictLevels: z.boolean().optional(),
  observation: ObservationSchema.optional(),
});
export type ScenarioCase = z.infer<typeof CaseSchema>;
export const ScenarioCasesSchema = z.array(CaseSchema).min(1);
export type ScenarioCases = z.infer<typeof ScenarioCasesSchema>;
export const RunEvaluationSchema = z
  .object({
    name: trim(200).optional(),
    cases: ScenarioCasesSchema.optional(),
    replay: s1.optional(),
    save: z.boolean().optional(),
    maxTokens: ContextPackRequestSchema.shape.maxTokens,
  })
  .refine(
    (i) => Boolean(i.cases) !== Boolean(i.replay),
    "Supply cases or an evaluation ID to replay.",
  );
export type RunEvaluation = z.infer<typeof RunEvaluationSchema>;
const score = n.nullable();
export const RoutingLevelScoreSchema = o(
  "total:nni hits:nni retrieved:nni relevant:nni",
  {
    precision: score,
    recall: score,
    f1: score,
  },
);
export type RoutingLevelScore = z.infer<typeof RoutingLevelScoreSchema>;
export const RoutingLevelsSchema = z.object({
  domain: RoutingLevelScoreSchema,
  scenario: RoutingLevelScoreSchema,
  repo: RoutingLevelScoreSchema,
  coreChain: RoutingLevelScoreSchema,
});
export type RoutingLevels = z.infer<typeof RoutingLevelsSchema>;
export const CaseLevelPassSchema = o(
  "domain:b? scenario:b? repo:b? coreChain:b?",
);
export type CaseLevelPass = z.infer<typeof CaseLevelPassSchema>;
export const ScenarioScoresSchema = o(
  "total:pi passed:nni positive:nni covered:nni ready:nni requiredFacts:nni matchedFacts:nni assessed:nni paired:nni tokens:nni",
  {
    coverage: score,
    readyCoverage: score,
    precision: score,
    recall: score,
    f1: score,
    factCoverage: score,
    answerAccuracy: score,
    baselineSuccess: score,
    assistedSuccess: score,
    successDelta: score,
    levels: RoutingLevelsSchema.optional(),
    abstentionTotal: nni.optional(),
    abstentionPassed: nni.optional(),
    abstentionRate: n.min(0).max(1).nullable().optional(),
  },
);
export type ScenarioScores = z.infer<typeof ScenarioScoresSchema>;
const OutcomeSchema = z.enum([
  "pass",
  "uncovered",
  "review",
  "truncated",
  "miss",
  "evidence",
  "incorrect",
  "task_failed",
]);
const ResultSchema = CaseSchema.extend({
  ...o(
    "actual:sA missing:sA unavailable:sA retrievedPages:sA missingPages:sA missingFacts:sA tokens:nni actualDomains:sA? actualRepos:sA? actualChains:sA?",
  ).shape,
  levelPass: CaseLevelPassSchema.optional(),
  outcome: OutcomeSchema,
});
export const ScenarioEvaluationSchema = ScenarioScoresSchema.extend({
  cases: z.array(ResultSchema),
});
export type ScenarioEvaluation = z.infer<typeof ScenarioEvaluationSchema>;
export const RunSummarySchema = o(
  "id:s1? kbId:s1 name:s1 createdAt:s1 actor:s1 revision:s1 replay:s1? suiteId:s1~? evaluatedRevisionSha:s1? maxTokens:pi",
  {
    scores: ScenarioScoresSchema,
  },
);
export type RunSummary = z.infer<typeof RunSummarySchema>;
export const EvaluationRunSchema = RunSummarySchema.extend({
  cases: ScenarioEvaluationSchema.shape.cases,
});
export type EvaluationRun = z.infer<typeof EvaluationRunSchema>;
export const EvaluationHistorySchema = z.object({
  items: z.array(RunSummarySchema),
  pagination: PaginationMetaSchema,
});
export type EvaluationHistory = z.infer<typeof EvaluationHistorySchema>;
export const evaluationTasks = (run: EvaluationRun) =>
  ScenarioCasesSchema.parse(run.cases.map(({ observation: _o, ...c }) => c));

const normRepo = (value: string) => value.trim().replace(/\/+$/u, "");

function deriveReportRepos(report: ScenarioReport) {
  const repos = new Set(
    (report.repoBaselines ?? []).map((b) => normRepo(b.repository)),
  );
  const hasBaselines = repos.size > 0;
  for (const ev of report.evidence) {
    const base = ev.resource.replace(/#.*$/u, "");
    const at = base.indexOf("@");
    if (at > 0 && /^[a-z][a-z0-9+.-]*:\/\//iu.test(base)) {
      repos.add(normRepo(base.slice(0, at)));
      continue;
    }
    if (!hasBaselines && base.startsWith("repo://")) {
      const rest = base.slice(7);
      const slash = rest.indexOf("/");
      if (slash > 0) repos.add(rest.slice(0, slash));
    }
  }
  return [...repos].filter(Boolean);
}

function matchReportChains(
  report: ScenarioReport,
  query: string,
  activeFiles?: readonly string[],
) {
  const chains = report.chains ?? [];
  if (!chains.length)
    return [
      ...new Set(
        report.steps.flatMap((step) => (step.chainId ? [step.chainId] : [])),
      ),
    ];
  const q = key(query);
  const fileSet = new Set(activeFiles ?? []);
  const direct = chains.filter((chain) => {
    const fields = [chain.id, chain.name, chain.entry].map(key);
    const textHit =
      Boolean(q) &&
      fields.some((f) => Boolean(f) && (q.includes(f) || f.includes(q)));
    const fileHit =
      fileSet.size > 0 &&
      chain.steps.some(
        (step) =>
          fileSet.has(step.page) ||
          (step.symbol ? fileSet.has(step.symbol) : false),
      );
    return textHit || fileHit;
  });
  if (direct.length) return direct.map((c) => c.id);
  const terms = [...new Set(tokenizeOkfBm25(query))];
  let best = 0;
  const scored: string[] = [];
  for (const chain of chains) {
    const title = [chain.id, chain.name, chain.entry].map(key).join(" ");
    const detail = [
      chain.condition ?? "",
      ...chain.steps.flatMap((step) => [
        step.action,
        step.symbol ?? "",
        step.when ?? "",
      ]),
    ]
      .map(key)
      .join(" ");
    const value = scenarioTermScore(terms, title, detail);
    if (!value || value < best) continue;
    if (value > best) {
      scored.length = 0;
      best = value;
    }
    scored.push(chain.id);
  }
  return scored.length ? scored : chains.map((c) => c.id);
}

export async function evaluateScenarios(
  inputs: ScenarioCases,
  catalog: readonly ScenarioReport[],
  context: (input: ContextPackRequest) => Promise<ContextPackResponse>,
): Promise<ScenarioEvaluation> {
  const byPath = new Map(catalog.map((s) => [s.path, s]));
  const states = new Map(catalog.map((s) => [s.path, s.state]));
  const cases: ScenarioEvaluation["cases"] = [];
  const levelAcc = {
    domain: { total: 0, hits: 0, retrieved: 0, relevant: 0 },
    scenario: { total: 0, hits: 0, retrieved: 0, relevant: 0 },
    repo: { total: 0, hits: 0, retrieved: 0, relevant: 0 },
    coreChain: { total: 0, hits: 0, retrieved: 0, relevant: 0 },
  };
  let relevant = 0,
    retrieved = 0,
    correct = 0,
    requiredFacts = 0,
    matchedFacts = 0,
    abstentionTotal = 0,
    abstentionPassed = 0;
  for (const input of inputs) {
    const { query, activeFiles, repository } = input;
    const result = await context({
      query,
      activeFiles,
      repository,
      scenariosOnly: true,
      trust: "current",
    });
    if (!result.scenarios)
      throw new Error("服务未返回场景索引，请检查服务端版本");
    const actual = result.scenarios.map((s) => s.path);
    const actualDomains = [
      ...new Set(result.scenarios.map((s) => s.domainPath)),
    ];
    const matchedReports = actual.flatMap((path) => {
      const report = byPath.get(path);
      return report ? [report] : [];
    });
    const actualRepos = [
      ...new Set(matchedReports.flatMap((report) => deriveReportRepos(report))),
    ];
    const expected = [...new Set(input.expected)];
    const isAbstention = expected.length === 0;
    const missing = expected.filter((path) => !states.has(path));
    const unavailable = expected.filter(
      (path) => states.has(path) && states.get(path) !== "ready",
    );
    const hits = actual.filter((path) => expected.includes(path)).length;
    const needsEvidence =
      !isAbstention &&
      Boolean(input.requiredPages?.length || input.requiredFacts?.length);
    const pages = new Set<string>();
    const focusedChains = new Map<string, string>();
    let content = "",
      tokens = result.budget.usedTokens,
      truncated = result.budget.truncated;
    if (needsEvidence)
      for (const path of actual) {
        if (!expected.includes(path)) continue;
        const focused = await context({ scenario: path, trust: "current" });
        tokens += focused.budget.usedTokens;
        truncated ||= focused.budget.truncated;
        if (focused.activeChain)
          focusedChains.set(path, focused.activeChain.id);
        for (const item of focused.matchedPages) pages.add(item.page);
        content += "\n" + focused.packedMarkdown;
      }
    const actualChains = [
      ...new Set(
        matchedReports.flatMap((report) => {
          const active = focusedChains.get(report.path);
          return active
            ? [active]
            : matchReportChains(report, query, activeFiles);
        }),
      ),
    ];
    const missingPages = isAbstention
      ? []
      : (input.requiredPages ?? []).filter((page) => !pages.has(page));
    const norm = (s: string) =>
      s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
    const packed = norm(content);
    const facts = isAbstention ? [] : (input.requiredFacts ?? []);
    const missingFacts = facts.filter((f) => !packed.includes(norm(f)));
    requiredFacts += facts.length;
    matchedFacts += facts.length - missingFacts.length;
    if (
      !isAbstention &&
      !missing.length &&
      !unavailable.length &&
      !result.budget.truncated
    ) {
      relevant += expected.length;
      retrieved += actual.length;
      correct += hits;
      levelAcc.scenario.total += 1;
      levelAcc.scenario.relevant += expected.length;
      levelAcc.scenario.retrieved += actual.length;
      levelAcc.scenario.hits += hits;
    }
    const abstentionHit = actual.length === 0 && !result.budget.truncated;
    if (isAbstention) {
      abstentionTotal += 1;
      abstentionPassed += abstentionHit ? 1 : 0;
    }
    const levelPass: CaseLevelPass = {
      scenario: isAbstention
        ? abstentionHit
        : hits === expected.length && hits === actual.length,
    };
    if (
      !isAbstention &&
      input.expectedDomains !== undefined &&
      !result.budget.truncated
    ) {
      const expDomains = [...new Set(input.expectedDomains)];
      const domainHits = actualDomains.filter((d) =>
        expDomains.includes(d),
      ).length;
      levelAcc.domain.total += 1;
      levelAcc.domain.relevant += expDomains.length;
      levelAcc.domain.retrieved += actualDomains.length;
      levelAcc.domain.hits += domainHits;
      levelPass.domain =
        domainHits === expDomains.length && domainHits === actualDomains.length;
    }
    if (
      !isAbstention &&
      input.expectedRepos !== undefined &&
      !result.budget.truncated
    ) {
      const expRepos = [...new Set(input.expectedRepos.map(normRepo))];
      const repoHits = actualRepos.filter((r) => expRepos.includes(r)).length;
      levelAcc.repo.total += 1;
      levelAcc.repo.relevant += expRepos.length;
      levelAcc.repo.retrieved += actualRepos.length;
      levelAcc.repo.hits += repoHits;
      levelPass.repo =
        repoHits === expRepos.length && repoHits === actualRepos.length;
    }
    if (
      !isAbstention &&
      input.expectedChains !== undefined &&
      !result.budget.truncated
    ) {
      const expChains = [...new Set(input.expectedChains)];
      const chainHits = actualChains.filter((c) =>
        expChains.includes(c),
      ).length;
      levelAcc.coreChain.total += 1;
      levelAcc.coreChain.relevant += expChains.length;
      levelAcc.coreChain.retrieved += actualChains.length;
      levelAcc.coreChain.hits += chainHits;
      levelPass.coreChain =
        chainHits === expChains.length && chainHits === actualChains.length;
    }
    const strictLevelFailed =
      input.strictLevels === true &&
      (levelPass.domain === false ||
        levelPass.repo === false ||
        levelPass.coreChain === false);
    const outcome = isAbstention
      ? result.budget.truncated
        ? "truncated"
        : actual.length > 0
          ? "miss"
          : input.observation?.correct === false
            ? "incorrect"
            : input.observation?.assisted === false
              ? "task_failed"
              : "pass"
      : missing.length
        ? "uncovered"
        : unavailable.length
          ? "review"
          : truncated
            ? "truncated"
            : hits !== expected.length ||
                hits !== actual.length ||
                strictLevelFailed
              ? "miss"
              : missingPages.length || missingFacts.length
                ? "evidence"
                : input.observation?.correct === false
                  ? "incorrect"
                  : input.observation?.assisted === false
                    ? "task_failed"
                    : "pass";
    cases.push({
      ...input,
      expected,
      actual,
      actualDomains,
      actualRepos,
      actualChains,
      levelPass,
      missing,
      unavailable,
      retrievedPages: [...pages],
      missingPages,
      missingFacts,
      tokens,
      outcome,
    });
  }
  const positives = cases.filter((c) => c.expected.length > 0);
  const covered = positives.filter((c) => !c.missing.length);
  const ready = covered.filter((c) => !c.unavailable.length);
  const ratio = (num: number, den: number) => (den ? num / den : null);
  const buildLevel = (acc: (typeof levelAcc)["domain"]): RoutingLevelScore => ({
    total: acc.total,
    hits: acc.hits,
    retrieved: acc.retrieved,
    relevant: acc.relevant,
    precision: ratio(acc.hits, acc.retrieved),
    recall: ratio(acc.hits, acc.relevant),
    f1: ratio(2 * acc.hits, acc.relevant + acc.retrieved),
  });
  const observations = cases.flatMap((c) =>
    c.observation ? [c.observation] : [],
  );
  const assessed = observations.filter((o) => o.correct !== undefined);
  const paired = observations.filter(
    (o) => o.baseline !== undefined && o.assisted !== undefined,
  );
  const before = paired.filter((o) => o.baseline).length,
    after = paired.filter((o) => o.assisted).length;
  return {
    total: cases.length,
    passed: cases.filter((c) => c.outcome === "pass").length,
    positive: positives.length,
    covered: covered.length,
    ready: ready.length,
    coverage: ratio(covered.length, positives.length),
    readyCoverage: ratio(ready.length, positives.length),
    precision: ratio(correct, retrieved),
    recall: ratio(correct, relevant),
    f1: ratio(2 * correct, relevant + retrieved),
    requiredFacts,
    matchedFacts,
    factCoverage: ratio(matchedFacts, requiredFacts),
    assessed: assessed.length,
    answerAccuracy: ratio(
      assessed.filter((o) => o.correct).length,
      assessed.length,
    ),
    paired: paired.length,
    baselineSuccess: ratio(before, paired.length),
    assistedSuccess: ratio(after, paired.length),
    successDelta: ratio(after - before, paired.length),
    tokens: cases.reduce((t, c) => t + c.tokens, 0),
    levels: {
      domain: buildLevel(levelAcc.domain),
      scenario: buildLevel(levelAcc.scenario),
      repo: buildLevel(levelAcc.repo),
      coreChain: buildLevel(levelAcc.coreChain),
    },
    abstentionTotal,
    abstentionPassed,
    abstentionRate: ratio(abstentionPassed, abstentionTotal),
    cases,
  };
}

export const [BENCHMARK_ARMS, BenchmarkArmSchema] = E("no-kb rag scenario-kb");
export type BenchmarkArm = I<typeof BenchmarkArmSchema>;
export const [FIRST_DIVERGENCE_KINDS, FirstDivergenceKindSchema] = E(
  "missing_knowledge routing_error verification_gap coding_error",
);
export type FirstDivergenceKind = I<typeof FirstDivergenceKindSchema>;
export const [BENCHMARK_STAGES, BenchmarkStageSchema] = E(
  "understand route retrieve verify plan code test",
);
export type BenchmarkStage = I<typeof BenchmarkStageSchema>;
export const [BENCHMARK_EXECUTION_MODES, BenchmarkExecutionModeSchema] = E(
  "auto llm deterministic-sim",
);
export type BenchmarkExecutionMode = I<typeof BenchmarkExecutionModeSchema>;
export const [
  BENCHMARK_RESOLVED_EXECUTION_MODES,
  BenchmarkResolvedExecutionModeSchema,
] = E("claude-agent-sdk deterministic-sim");
export type BenchmarkResolvedExecutionMode = I<
  typeof BenchmarkResolvedExecutionModeSchema
>;

export const BenchmarkTaskSpecSchema = o(
  "id:t120 title:t200 query:t2000 prompt:t4000? scenario:page? chain:t200? environment:t120? repository:t1000? checkCommand:t500?",
  {
    sourceScenarioPath: s1.optional(),
    activeFiles: a(sMax(500)).max(100).optional(),
    expectedDomains: a(trim(1000)).optional(),
    expectedScenarios: a(trim(1000)).optional(),
    expectedRepos: a(trim(1000)).optional(),
    expectedChains: a(trim(200)).optional(),
    requiredPages: a(trim(1000)).optional(),
    requiredFacts: a(trim(1000)).optional(),
    requiredControls: a(trim(200)).optional(),
    requiredEvidenceResources: a(trim(1000)).optional(),
    compatibilityConstraints: a(trim(500)).optional(),
    tags: a(trim(100)).optional(),
  },
);
export type BenchmarkTaskSpec = I<typeof BenchmarkTaskSpecSchema>;

export const BenchmarkTraceEventSchema = o(
  "stepIndex:nni ok:b summary:s expected:s? actual:s? tokens:nni?",
  {
    stage: BenchmarkStageSchema,
  },
);
export type BenchmarkTraceEvent = I<typeof BenchmarkTraceEventSchema>;

const dimScore = n.min(0).max(100);
export const BenchmarkDimensionsSchema = z.object({
  functional: dimScore,
  implementation: dimScore,
  compatibilitySafety: dimScore,
  engineeringQuality: dimScore,
  overall: dimScore,
});
export type BenchmarkDimensions = I<typeof BenchmarkDimensionsSchema>;

export const BenchmarkFirstDivergenceSchema = o(
  "stepIndex:nni explanation:s1",
  {
    stage: BenchmarkStageSchema,
    rootCause: FirstDivergenceKindSchema,
  },
);
export type BenchmarkFirstDivergence = I<typeof BenchmarkFirstDivergenceSchema>;

export const BenchmarkArmResultSchema = o("passed:b tokens:nni latencyMs:nn", {
  arm: BenchmarkArmSchema,
  dimensions: BenchmarkDimensionsSchema,
  trace: a(BenchmarkTraceEventSchema),
  firstDivergence: BenchmarkFirstDivergenceSchema.optional(),
});
export type BenchmarkArmResult = I<typeof BenchmarkArmResultSchema>;

export const RunBenchmarkInputSchema = o(
  "name:t200? datasetVersion:t120 sutVersion:t120 evaluatorVersion:t120 save:b?",
  {
    arms: a(BenchmarkArmSchema).min(1),
    executionMode: BenchmarkExecutionModeSchema.optional(),
    maxTokens: ContextPackRequestSchema.shape.maxTokens,
    tasks: a(BenchmarkTaskSpecSchema).min(1),
  },
);
export type RunBenchmarkInput = I<typeof RunBenchmarkInputSchema>;

export const RerunBenchmarkInputSchema = o(
  "parentRunId:s1 sutVersion:t120? evaluatorVersion:t120? save:b? name:t200?",
  {
    taskIds: a(trim(120)).optional(),
    rootCauses: a(FirstDivergenceKindSchema).optional(),
    arms: a(BenchmarkArmSchema).min(1).optional(),
  },
);
export type RerunBenchmarkInput = I<typeof RerunBenchmarkInputSchema>;

export const BenchmarkTaskResultSchema = o(
  "taskId:s1 title:s1 query:s1 reusedFromParent:b?",
  {
    evaluatedRevision: z.string().min(1).optional(),
    task: BenchmarkTaskSpecSchema,
    arms: a(BenchmarkArmResultSchema),
  },
);
export type BenchmarkTaskResult = I<typeof BenchmarkTaskResultSchema>;

export const BenchmarkArmSummarySchema = o(
  "totalTasks:nni passedTasks:nni totalTokens:nni avgLatencyMs:nn overallDelta:n? passRateDelta:n?",
  {
    arm: BenchmarkArmSchema,
    passRate: n.min(0).max(1),
    avgDimensions: BenchmarkDimensionsSchema,
    divergenceCounts: z.record(s, nni),
  },
);
export type BenchmarkArmSummary = I<typeof BenchmarkArmSummarySchema>;

export const BenchmarkRunSummarySchema = o(
  "id:s1 kbId:s1 name:s1 datasetVersion:s1 sutVersion:s1 evaluatorVersion:s1 parentRunId:s1~? suiteId:s1~? evaluatedRevisionSha:s1? revision:s1? createdAt:s1 totalTasks:nni rerunTaskCount:nni? latencyMs:nn? scenarioVsNoKbDelta:n? scenarioVsRagDelta:n?",
  {
    suiteBacked: z.boolean().optional(),
    maxTokens: z.number().int().min(200).max(128000).optional(),
    executionMode: BenchmarkResolvedExecutionModeSchema,
    arms: a(BenchmarkArmSchema),
    armSummaries: a(BenchmarkArmSummarySchema),
  },
);
export type BenchmarkRunSummary = I<typeof BenchmarkRunSummarySchema>;

export const BenchmarkRunSchema = BenchmarkRunSummarySchema.extend({
  tasks: a(BenchmarkTaskResultSchema),
});
export type BenchmarkRun = I<typeof BenchmarkRunSchema>;

export const BenchmarkHistorySchema = z.object({
  items: a(BenchmarkRunSummarySchema),
  pagination: PaginationMetaSchema,
});
export type BenchmarkHistory = I<typeof BenchmarkHistorySchema>;

export const [EVAL_SUITE_KINDS, EvalSuiteKindSchema] = E(
  "routing benchmark both",
);
export type EvalSuiteKind = I<typeof EvalSuiteKindSchema>;
export const [EVAL_SUITE_GENERATION_MODES, EvalSuiteGenerationModeSchema] = E(
  "deterministic hybrid",
);
export type EvalSuiteGenerationMode = I<typeof EvalSuiteGenerationModeSchema>;

export const EvalSuiteLeakageFindingSchema = o(
  "taskId:s1 field:s1 leakedToken:s1 message:s1",
  {
    severity: z.enum(["error", "warning"]),
  },
);
export type EvalSuiteLeakageFinding = I<typeof EvalSuiteLeakageFindingSchema>;

export const EvalSuiteLeakageReportSchema = o("checkedTasks:nni passed:b", {
  findings: a(EvalSuiteLeakageFindingSchema),
});
export type EvalSuiteLeakageReport = I<typeof EvalSuiteLeakageReportSchema>;

export const EvalSuiteProvenanceSchema = o(
  "generatorVersion:s1 generatedFromRevisionSha:s1 generatedAt:s1 sourceScenarioCount:nni sourcePageCount:nni llmEnriched:b",
  {
    generationMode: EvalSuiteGenerationModeSchema,
    benchmarkScopeLabel: z.literal("context-and-planning"),
  },
);
export type EvalSuiteProvenance = I<typeof EvalSuiteProvenanceSchema>;

export const EvalSuiteSchema = o(
  "id:s1 workspaceId:s1 kbId:s1 name:s1 description:s1? datasetVersion:s1 generatedFromRevisionSha:s1 positiveCount:nni abstentionCount:nni createdBy:s1 createdAt:s1",
  {
    kind: EvalSuiteKindSchema,
    routingCases: a(CaseSchema),
    benchmarkTasks: a(BenchmarkTaskSpecSchema),
    leakageReport: EvalSuiteLeakageReportSchema,
    provenance: EvalSuiteProvenanceSchema,
  },
);
export type EvalSuite = I<typeof EvalSuiteSchema>;

export const EvalSuiteSummarySchema = o(
  "id:s1 workspaceId:s1 kbId:s1 name:s1 description:s1? datasetVersion:s1 generatedFromRevisionSha:s1 routingCaseCount:nni benchmarkTaskCount:nni positiveCount:nni abstentionCount:nni leakagePassed:b leakageErrorCount:nni createdBy:s1 createdAt:s1",
  {
    kind: EvalSuiteKindSchema,
    provenance: EvalSuiteProvenanceSchema,
  },
);
export type EvalSuiteSummary = I<typeof EvalSuiteSummarySchema>;

export const EvalSuiteListResponseSchema = z.object({
  items: a(EvalSuiteSummarySchema),
  pagination: PaginationMetaSchema,
});
export type EvalSuiteListResponse = I<typeof EvalSuiteListResponseSchema>;

export const GenerateEvalSuiteInputSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(1000).optional(),
  kind: EvalSuiteKindSchema.default("both"),
  maxCases: z.number().int().min(1).max(50).default(12),
  includeAbstentions: z.boolean().default(true),
  abstentionCount: z.number().int().min(0).max(10).default(2),
  generationMode: EvalSuiteGenerationModeSchema.default("deterministic"),
  save: z.boolean().default(true),
  runImmediately: z.boolean().default(false),
  executionMode: BenchmarkExecutionModeSchema.optional(),
  arms: z.array(BenchmarkArmSchema).min(1).max(3).optional(),
  maxTokens: z.number().int().min(200).max(128000).optional(),
});
export type GenerateEvalSuiteInput = I<typeof GenerateEvalSuiteInputSchema>;

export const RunEvalSuiteInputSchema = z.object({
  kind: EvalSuiteKindSchema.optional(),
  name: z.string().trim().min(1).max(200).optional(),
  save: z.boolean().optional(),
  maxTokens: z.number().int().min(200).max(128000).optional(),
  arms: z.array(BenchmarkArmSchema).min(1).max(3).optional(),
  executionMode: BenchmarkExecutionModeSchema.optional(),
  sutVersion: z.string().trim().min(1).max(120).optional(),
  evaluatorVersion: z.string().trim().min(1).max(120).optional(),
  failOnLeakage: z.boolean().default(true),
});
export type RunEvalSuiteInput = I<typeof RunEvalSuiteInputSchema>;

export const EvalSuiteRunResponseSchema = z.object({
  suiteId: s1,
  suiteDatasetVersion: s1,
  generatedFromRevisionSha: s1,
  evaluatedRevisionSha: s1,
  triggeredBy: z.enum(["manual", "auto_sync"]).default("manual"),
  evaluationRunId: s1.nullable().optional(),
  benchmarkRunId: s1.nullable().optional(),
  routingRun: EvaluationRunSchema.optional(),
  benchmarkRun: BenchmarkRunSchema.optional(),
});
export type EvalSuiteRunResponse = I<typeof EvalSuiteRunResponseSchema>;

export const GenerateEvalSuiteResponseSchema = z.object({
  suite: EvalSuiteSchema,
  saved: z.boolean(),
  run: EvalSuiteRunResponseSchema.optional(),
});
export type GenerateEvalSuiteResponse = I<
  typeof GenerateEvalSuiteResponseSchema
>;
