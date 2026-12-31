import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient } from "../client.js";

const USAGE = `Usage: okfkb eval <subcommand> [options]
Subcommands:
  generate [--kb <kbId>] [--kind routing|benchmark|both] [--name <name>] [--description <text>]
           [--max-cases <n>] [--abstentions <n>] [--no-abstentions] [--mode deterministic|hybrid]
           [--no-save] [--run] [--exec-mode auto|deterministic-sim|llm] [--arms <csv>] [--max-tokens <n>] [--json]
  suites   [--kb <kbId>] [--page <n>] [--page-size <n>] [--json]
  suite    <suiteId> [--kb <kbId>] [--json]
  delete   <suiteId> [--kb <kbId>] [--json]
  run      <suiteId> [--kb <kbId>] [--kind routing|benchmark|both] [--name <name>]
           [--mode auto|deterministic-sim|llm] [--arms <csv>] [--max-tokens <n>]
           [--sut-version <v>] [--evaluator-version <v>] [--allow-leakage] [--no-save] [--json]
  history  [--kb <kbId>] [--kind routing|benchmark] [--page <n>] [--page-size <n>] [--json]
  show     <runId> [--kb <kbId>] [--kind routing|benchmark] [--json]
  trace    <runId> [--task <taskId>] [--arm no-kb|rag|scenario-kb] [--kb <kbId>] [--json]
  rerun    <runId> [--kb <kbId>] [--task-ids <csv>] [--arms <csv>] [--all]
           [--sut-version <v>] [--evaluator-version <v>] [--no-save] [--json]`;

const pct = (v: number | null) =>
  v === null ? "—" : `${(v * 100).toFixed(1)}%`;

const signedNum = (v?: number) =>
  v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;

const parseNonNegInt = (raw: string, flag: string) => {
  const v = Number.parseInt(raw, 10);
  if (!Number.isFinite(v) || v < 0 || String(v) !== raw.trim())
    throw new A.CliError(`Option --${flag} must be a non-negative integer.`);
  return v;
};

const parseArms = (vals: readonly string[] | undefined) => {
  if (!vals?.length) return undefined;
  const raw = vals.flatMap(A.splitCsv);
  if (!raw.length)
    throw new A.CliError(
      `Option --arms requires at least one of: ${S.BENCHMARK_ARMS.join(", ")}.`,
    );
  return [
    ...new Set(raw.map((a) => A.parseEnum(a, S.BENCHMARK_ARMS, "--arms"))),
  ];
};

const fmtLeakage = (report: S.EvalSuiteLeakageReport) => {
  const errs = report.findings.filter((f) => f.severity === "error").length;
  const warns = report.findings.filter((f) => f.severity === "warning").length;
  return `${report.passed ? "PASS" : "FAIL"} (${report.checkedTasks} tasks checked, ${errs} error(s), ${warns} warning(s))`;
};

const fmtAbstention = (
  scores: S.ScenarioScores,
  cases?: S.EvaluationRun["cases"],
) => {
  if (scores.abstentionTotal !== undefined) {
    const passed = scores.abstentionPassed ?? 0;
    const rate =
      scores.abstentionRate ??
      (scores.abstentionTotal ? passed / scores.abstentionTotal : null);
    return `${passed}/${scores.abstentionTotal} (${pct(rate)})`;
  }
  if (!cases) return "—";
  const abs = cases.filter((c) => c.expected.length === 0);
  const passed = abs.filter((c) => c.outcome === "pass").length;
  return `${passed}/${abs.length} (${pct(abs.length ? passed / abs.length : null)})`;
};

function printEvalSuite(suite: S.EvalSuite, opts?: { saved?: boolean }) {
  A.outLines(
    `EvalSuite ${suite.id} · ${suite.name} [${suite.kind}]${opts?.saved !== undefined ? (opts.saved ? " (saved)" : " (not saved)") : ""}`,
    suite.description && `  Description:        ${suite.description}`,
    `  Dataset version:    ${suite.datasetVersion}`,
    `  Generated from rev: ${suite.generatedFromRevisionSha}`,
    `  Benchmark scope:    ${suite.provenance.benchmarkScopeLabel}`,
    `  Generation:         mode=${suite.provenance.generationMode}, generator=${suite.provenance.generatorVersion}, llmEnriched=${suite.provenance.llmEnriched ? "yes" : "no"}, sources=${suite.provenance.sourceScenarioCount} scenarios / ${suite.provenance.sourcePageCount} pages`,
    `  Cases:              ${suite.routingCases.length} routing (${suite.positiveCount} positive, ${suite.abstentionCount} abstention), ${suite.benchmarkTasks.length} benchmark`,
    `  Leakage:            ${fmtLeakage(suite.leakageReport)}`,
    `  Created:            ${suite.createdAt} (${suite.createdBy})`,
  );
  if (suite.leakageReport.findings.length) {
    A.out("");
    A.printTable(
      "SEVERITY|TASK|FIELD|LEAKED TOKEN|MESSAGE",
      suite.leakageReport.findings.map((f) => [
        f.severity,
        f.taskId,
        f.field,
        f.leakedToken,
        A.trunc(f.message, 60),
      ]),
    );
  }
  if (suite.routingCases.length) {
    A.out("");
    A.printTable(
      "#|TYPE|QUERY|EXPECTED|REQUIRED FACTS",
      suite.routingCases.map((c, idx) => [
        String(idx + 1),
        c.expected.length === 0 ? "abstention" : "positive",
        A.trunc(c.query, 48),
        c.expected.join(", ") || "—",
        (c.requiredFacts ?? []).join(", ") || "—",
      ]),
    );
  }
  if (suite.benchmarkTasks.length) {
    A.out("");
    A.printTable(
      "TASK ID|TITLE|SCENARIO|CHAIN|EXPECTED SCENARIOS",
      suite.benchmarkTasks.map((t) => [
        t.id,
        A.trunc(t.title, 36),
        t.scenario ?? "—",
        t.chain ?? "—",
        (t.expectedScenarios ?? []).join(", ") || "—",
      ]),
    );
  }
}

function printRoutingRun(run: S.EvaluationRun) {
  const sc = run.scores;
  A.outLines(
    `Routing Evaluation · ${run.name}${run.id ? ` · ${run.id}` : ""}`,
    run.suiteId && `  Suite ID:           ${run.suiteId}`,
    `  Evaluated revision: ${run.evaluatedRevisionSha ?? run.revision}`,
    `  Created:            ${run.createdAt} (actor=${run.actor}, maxTokens=${run.maxTokens})`,
    run.replay && `  Replay of:          ${run.replay}`,
    `  Passed:             ${sc.passed}/${sc.total}  positive=${sc.positive}  covered=${sc.covered} (${pct(sc.coverage)})  ready=${sc.ready} (${pct(sc.readyCoverage)})`,
    `  Routing P/R/F1:     P=${pct(sc.precision)}  R=${pct(sc.recall)}  F1=${pct(sc.f1)}  facts=${sc.matchedFacts}/${sc.requiredFacts} (${pct(sc.factCoverage)})  tokens=${sc.tokens}`,
    `  Abstention:         ${fmtAbstention(sc, run.cases)}`,
  );
  if (sc.levels) {
    const levelRows: ReadonlyArray<[string, S.RoutingLevelScore]> = [
      ["domain", sc.levels.domain],
      ["scenario", sc.levels.scenario],
      ["repo", sc.levels.repo],
      ["coreChain", sc.levels.coreChain],
    ];
    A.printTable(
      "LEVEL|TOTAL|HITS|RELEVANT|PRECISION|RECALL|F1",
      levelRows.map(([label, lv]) => [
        label,
        String(lv.total),
        String(lv.hits),
        String(lv.relevant),
        pct(lv.precision),
        pct(lv.recall),
        pct(lv.f1),
      ]),
    );
  }
  A.printTable(
    "TYPE|OUTCOME|QUERY|EXPECTED|ACTUAL|MISSING",
    run.cases.map((c) => [
      c.expected.length === 0 ? "abstention" : "positive",
      c.outcome,
      A.trunc(c.query, 44),
      c.expected.join(", ") || "—",
      c.actual.join(", ") || "—",
      [...c.missingPages, ...c.missingFacts].join(", ") || "—",
    ]),
  );
}

function printBenchmarkRun(run: S.BenchmarkRun) {
  A.outLines(
    `Benchmark Run · ${run.name} · ${run.id} [${run.executionMode}]`,
    "  Benchmark scope:    context-and-planning",
    `  Dataset version:    ${run.datasetVersion}  sut=${run.sutVersion}  evaluator=${run.evaluatorVersion}`,
    run.suiteId && `  Suite ID:           ${run.suiteId}`,
    `  Evaluated revision: ${run.evaluatedRevisionSha ?? run.revision ?? "(unknown)"}`,
    (run.parentRunId || run.rerunTaskCount !== undefined) &&
      `  Parent run:         ${run.parentRunId ?? "(none)"}${run.rerunTaskCount !== undefined ? ` (rerun ${run.rerunTaskCount}/${run.totalTasks} tasks)` : ""}`,
    `  Deltas:             vs no-kb=${signedNum(run.scenarioVsNoKbDelta)}  vs rag=${signedNum(run.scenarioVsRagDelta)}`,
  );
  A.printTable(
    "ARM|PASSED|PASS RATE|FUNC|IMPL|SAFETY|QUALITY|OVERALL|TOKENS|AVG MS|DELTA",
    run.armSummaries.map((a) => [
      a.arm,
      `${a.passedTasks}/${a.totalTasks}`,
      pct(a.passRate),
      a.avgDimensions.functional.toFixed(1),
      a.avgDimensions.implementation.toFixed(1),
      a.avgDimensions.compatibilitySafety.toFixed(1),
      a.avgDimensions.engineeringQuality.toFixed(1),
      a.avgDimensions.overall.toFixed(1),
      String(a.totalTokens),
      String(Math.round(a.avgLatencyMs)),
      signedNum(a.overallDelta),
    ]),
  );
  A.printTable(
    ["TASK", "REUSED", ...run.arms],
    run.tasks.map((t) => [
      `${t.taskId}: ${A.trunc(t.title, 36)}`,
      t.reusedFromParent ? "yes" : "no",
      ...run.arms.map((arm) => {
        const r = t.arms.find((x) => x.arm === arm);
        if (!r) return "—";
        const tag = r.passed
          ? "pass"
          : `fail${r.firstDivergence ? `:${r.firstDivergence.rootCause}` : ""}`;
        return `${tag} (${r.dimensions.overall.toFixed(0)})`;
      }),
    ]),
  );
}

function printBenchmarkTrace(
  run: S.BenchmarkRun,
  filters?: { taskId?: string; arm?: S.BenchmarkArm },
) {
  A.outLines(
    `Benchmark Trace · ${run.name} · ${run.id} [${run.executionMode}]`,
    "  Benchmark scope:    context-and-planning",
    `  Dataset version:    ${run.datasetVersion}  sut=${run.sutVersion}  evaluator=${run.evaluatorVersion}`,
    run.suiteId && `  Suite ID:           ${run.suiteId}`,
    `  Evaluated revision: ${run.evaluatedRevisionSha ?? run.revision ?? "(unknown)"}`,
    run.parentRunId && `  Parent run:         ${run.parentRunId}`,
  );
  if (!run.tasks.length) {
    A.out(
      `No tasks matched${filters?.taskId ? ` --task ${filters.taskId}` : ""}.`,
    );
    return;
  }
  for (const task of run.tasks) {
    A.out(
      `\n=== ${task.taskId}: ${task.title}${task.reusedFromParent ? " (reused)" : ""} ===`,
    );
    A.out(`Query: ${task.query}`);
    if (!task.arms.length) {
      A.out(
        `No arm results matched${filters?.arm ? ` --arm ${filters.arm}` : ""}.`,
      );
      continue;
    }
    for (const armRes of task.arms) {
      const d = armRes.dimensions;
      A.out(
        `[${armRes.arm}] ${armRes.passed ? "PASS" : "FAIL"} · overall=${d.overall.toFixed(1)} (func=${d.functional.toFixed(1)}, impl=${d.implementation.toFixed(1)}, safety=${d.compatibilitySafety.toFixed(1)}, quality=${d.engineeringQuality.toFixed(1)}) · tokens=${armRes.tokens} · ${Math.round(armRes.latencyMs)}ms`,
      );
      if (armRes.firstDivergence)
        A.out(
          `  Divergence: step #${armRes.firstDivergence.stepIndex} [${armRes.firstDivergence.stage}] rootCause=${armRes.firstDivergence.rootCause} — ${armRes.firstDivergence.explanation}`,
        );
      A.printTable(
        "STEP|STAGE|OK|TOKENS|SUMMARY|EXPECTED|ACTUAL",
        armRes.trace.map((ev) => [
          String(ev.stepIndex),
          ev.stage,
          ev.ok ? "ok" : "FAIL",
          ev.tokens !== undefined ? String(ev.tokens) : "-",
          A.trunc(ev.summary, 48),
          ev.expected ? A.trunc(ev.expected, 32) : "-",
          ev.actual ? A.trunc(ev.actual, 32) : "-",
        ]),
        "No trace events",
      );
    }
  }
}

function printEvalSuiteRun(res: S.EvalSuiteRunResponse) {
  A.outLines(
    `EvalSuite Run · suite=${res.suiteId} · dataset=${res.suiteDatasetVersion} [${res.triggeredBy}]`,
    `  Generated from rev: ${res.generatedFromRevisionSha}`,
    `  Evaluated revision: ${res.evaluatedRevisionSha}`,
    (res.benchmarkRun || res.benchmarkRunId) &&
      "  Benchmark scope:    context-and-planning",
    `  evaluationRunId:    ${res.evaluationRunId ?? "(none)"}`,
    `  benchmarkRunId:     ${res.benchmarkRunId ?? "(none)"}`,
  );
  if (res.routingRun) {
    A.out("");
    printRoutingRun(res.routingRun);
  }
  if (res.benchmarkRun) {
    A.out("");
    printBenchmarkRun(res.benchmarkRun);
  }
}

function printRoutingHistory(history: S.EvaluationHistory) {
  A.printTable(
    "ID|NAME|SUITE|EVALUATED REV|PASSED|ABSTENTION|F1|AT",
    history.items.map((r) => [
      r.id ?? "-",
      r.name,
      r.suiteId ?? "-",
      r.evaluatedRevisionSha ?? r.revision,
      `${r.scores.passed}/${r.scores.total}`,
      r.scores.abstentionTotal !== undefined
        ? `${r.scores.abstentionPassed ?? 0}/${r.scores.abstentionTotal}`
        : "-",
      pct(r.scores.f1),
      r.createdAt,
    ]),
    "No saved routing evaluations.",
    history.pagination,
  );
}

function printBenchmarkHistory(history: S.BenchmarkHistory) {
  A.printTable(
    "ID|NAME|SUITE|DATASET|EVALUATED REV|SCOPE|MODE|TASKS|VS NO-KB|VS RAG|AT",
    history.items.map((r) => [
      r.id,
      r.name,
      r.suiteId ?? "-",
      r.datasetVersion,
      r.evaluatedRevisionSha ?? r.revision ?? "-",
      "context-and-planning",
      r.executionMode,
      String(r.totalTasks),
      signedNum(r.scenarioVsNoKbDelta),
      signedNum(r.scenarioVsRagDelta),
      r.createdAt,
    ]),
    "No saved benchmark runs.",
    history.pagination,
  );
}

export async function evalCommand(argv: readonly string[]): Promise<void> {
  const m = A.matchSub(argv, USAGE, "eval", {
    generate:
      "kb:s kind:s name:s:n description:s:d max-cases:s abstentions:s no-abstentions:b mode:s no-save:b run:b exec-mode:s arms:m max-tokens:s json:b help:b:h",
    suites: A.KB_PAGE_OPT_SPEC,
    suite: A.KB_OPT_SPEC,
    delete: A.KB_OPT_SPEC,
    run: "kb:s kind:s name:s:n mode:s arms:m max-tokens:s sut-version:s evaluator-version:s allow-leakage:b no-save:b json:b help:b:h",
    history: `kind:s ${A.KB_PAGE_OPT_SPEC}`,
    show: `kind:s ${A.KB_OPT_SPEC}`,
    trace: `task:s arm:s ${A.KB_OPT_SPEC}`,
    rerun:
      "kb:s task-ids:m arms:m all:b sut-version:s evaluator-version:s no-save:b json:b help:b:h",
  });
  if (!m) return;
  const { sub, s, b, pos, ms } = m;
  const { client, kbId } = await createKbClient(s.kb);

  if (sub === "generate") {
    if (s.abstentions !== undefined && b["no-abstentions"])
      throw new A.CliError(
        "Cannot specify both --abstentions and --no-abstentions.",
      );
    const abstentionCount = b["no-abstentions"]
      ? 0
      : s.abstentions !== undefined
        ? parseNonNegInt(s.abstentions, "abstentions")
        : undefined;
    const includeAbstentions = b["no-abstentions"]
      ? false
      : abstentionCount !== undefined
        ? abstentionCount > 0
        : undefined;
    const parsed = S.GenerateEvalSuiteInputSchema.safeParse({
      name: s.name,
      description: s.description,
      kind: A.parseOptEnum(s.kind, S.EVAL_SUITE_KINDS, "--kind"),
      maxCases: A.parseOptInt(s["max-cases"], "max-cases"),
      includeAbstentions,
      abstentionCount,
      generationMode: A.parseOptEnum(
        s.mode,
        S.EVAL_SUITE_GENERATION_MODES,
        "--mode",
      ),
      save: b["no-save"] ? false : true,
      runImmediately: Boolean(b.run),
      executionMode: A.parseOptEnum(
        s["exec-mode"],
        S.BENCHMARK_EXECUTION_MODES,
        "--exec-mode",
      ),
      arms: parseArms(ms.arms),
      maxTokens: A.parseOptInt(s["max-tokens"], "max-tokens"),
    });
    if (!parsed.success)
      throw new A.CliError(
        parsed.error.issues
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("\n"),
      );
    const res = await client.generateEvalSuite(kbId, parsed.data);
    if (b.json) return A.printJson(res);
    printEvalSuite(res.suite, { saved: res.saved });
    if (res.run) {
      A.out("");
      printEvalSuiteRun(res.run);
    }
    return;
  }

  if (sub === "suites") {
    const res = await client.listEvalSuites(kbId, A.parsePagination(s, 20));
    if (b.json) return A.printJson(res);
    return A.printTable(
      "ID|NAME|KIND|DATASET|GENERATED REV|SCOPE|ROUTING (POS/ABS)|BENCH|LEAKAGE|CREATED",
      res.items.map((item) => [
        item.id,
        item.name,
        item.kind,
        item.datasetVersion,
        item.generatedFromRevisionSha,
        item.provenance.benchmarkScopeLabel,
        `${item.routingCaseCount} (${item.positiveCount}/${item.abstentionCount})`,
        String(item.benchmarkTaskCount),
        item.leakagePassed ? "PASS" : `FAIL (${item.leakageErrorCount})`,
        item.createdAt,
      ]),
      `No saved eval suites found for KB ${kbId}.`,
      res.pagination,
    );
  }

  if (sub === "suite") {
    const suiteId = A.reqPos(pos, `Suite ID is required.\n\n${USAGE}`);
    const suite = await client.getEvalSuite(kbId, suiteId);
    if (b.json) return A.printJson(suite);
    return printEvalSuite(suite);
  }

  if (sub === "delete") {
    const suiteId = A.reqPos(pos, `Suite ID is required.\n\n${USAGE}`);
    const res = await client.deleteEvalSuite(kbId, suiteId);
    if (b.json) return A.printJson(res);
    return A.out(
      res.deleted
        ? `Deleted eval suite ${res.suiteId} from KB ${kbId}.`
        : `Eval suite ${res.suiteId} was not deleted.`,
    );
  }

  if (sub === "run") {
    const suiteId = A.reqPos(pos, `Suite ID is required.\n\n${USAGE}`);
    const parsed = S.RunEvalSuiteInputSchema.safeParse({
      kind: A.parseOptEnum(s.kind, S.EVAL_SUITE_KINDS, "--kind"),
      name: s.name,
      save: b["no-save"] ? false : undefined,
      maxTokens: A.parseOptInt(s["max-tokens"], "max-tokens"),
      arms: parseArms(ms.arms),
      executionMode: A.parseOptEnum(
        s.mode,
        S.BENCHMARK_EXECUTION_MODES,
        "--mode",
      ),
      sutVersion: s["sut-version"],
      evaluatorVersion: s["evaluator-version"],
      failOnLeakage: b["allow-leakage"] ? false : true,
    });
    if (!parsed.success)
      throw new A.CliError(
        parsed.error.issues
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("\n"),
      );
    const res = await client.runEvalSuite(kbId, suiteId, parsed.data);
    if (b.json) return A.printJson(res);
    return printEvalSuiteRun(res);
  }

  if (sub === "history") {
    const kind = A.parseOptEnum(
      s.kind,
      ["routing", "benchmark"] as const,
      "--kind",
    );
    const pg = A.parsePagination(s, 20);
    if (kind === "routing") {
      const routing = await client.listScenarioEvaluations(kbId, pg);
      if (b.json) return A.printJson(routing);
      return printRoutingHistory(routing);
    }
    if (kind === "benchmark") {
      const benchmark = await client.listBenchmarks(kbId, pg);
      if (b.json) return A.printJson(benchmark);
      return printBenchmarkHistory(benchmark);
    }
    const [routing, benchmark] = await Promise.all([
      client.listScenarioEvaluations(kbId, pg),
      client.listBenchmarks(kbId, pg),
    ]);
    if (b.json) return A.printJson({ routing, benchmark });
    A.out("=== Routing Evaluations ===");
    printRoutingHistory(routing);
    A.out("\n=== Benchmark Runs (context-and-planning) ===");
    printBenchmarkHistory(benchmark);
    return;
  }

  if (sub === "show") {
    const runId = A.reqPos(pos, `Run ID is required.\n\n${USAGE}`);
    const kind = A.parseOptEnum(
      s.kind,
      ["routing", "benchmark"] as const,
      "--kind",
    );
    if (kind === "benchmark" || (!kind && runId.startsWith("bench_"))) {
      const bench = await client.getBenchmark(kbId, runId);
      if (b.json) return A.printJson(bench);
      return printBenchmarkRun(bench);
    }
    if (kind === "routing") {
      const routing = await client.getScenarioEvaluation(kbId, runId);
      if (b.json) return A.printJson(routing);
      return printRoutingRun(routing);
    }
    const routing = await client
      .getScenarioEvaluation(kbId, runId)
      .catch((e: unknown) => {
        if (e instanceof A.CliError && e.status === 404) return null;
        throw e;
      });
    if (routing) {
      if (b.json) return A.printJson(routing);
      return printRoutingRun(routing);
    }
    const bench = await client.getBenchmark(kbId, runId);
    if (b.json) return A.printJson(bench);
    return printBenchmarkRun(bench);
  }

  if (sub === "trace") {
    const runId = A.reqPos(pos, `Run ID is required.\n\n${USAGE}`);
    const armFilter = A.parseOptEnum(s.arm, S.BENCHMARK_ARMS, "--arm");
    const taskFilter = s.task?.trim() || undefined;
    const run = await client.getBenchmark(kbId, runId);
    const filtered =
      taskFilter || armFilter
        ? {
            ...run,
            tasks: run.tasks
              .filter((t) => !taskFilter || t.taskId === taskFilter)
              .map((t) => ({
                ...t,
                arms: armFilter
                  ? t.arms.filter((a) => a.arm === armFilter)
                  : t.arms,
              })),
          }
        : run;
    if (b.json) return A.printJson(filtered);
    return printBenchmarkTrace(filtered, {
      taskId: taskFilter,
      arm: armFilter,
    });
  }

  const runId = A.reqPos(pos, `Run ID is required.\n\n${USAGE}`);
  if (b.all && ms["task-ids"]?.length)
    throw new A.CliError("Cannot specify both --all and --task-ids.");
  const explicitTaskIds = ms["task-ids"]?.length
    ? [...new Set(ms["task-ids"].flatMap(A.splitCsv))]
    : undefined;
  if (ms["task-ids"]?.length && !explicitTaskIds?.length)
    throw new A.CliError("Option --task-ids requires at least one task ID.");
  const allTaskIds = b.all
    ? (await client.getBenchmark(kbId, runId)).tasks.map((t) => t.taskId)
    : undefined;
  const taskIds = b.all
    ? allTaskIds?.length
      ? allTaskIds
      : undefined
    : explicitTaskIds;
  const parsed = S.RerunBenchmarkInputSchema.safeParse({
    parentRunId: runId,
    taskIds,
    arms: parseArms(ms.arms),
    sutVersion: s["sut-version"],
    evaluatorVersion: s["evaluator-version"],
    save: b["no-save"] ? false : undefined,
  });
  if (!parsed.success)
    throw new A.CliError(
      parsed.error.issues
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("\n"),
    );
  const run = await client.rerunBenchmark(kbId, parsed.data);
  if (b.json) return A.printJson(run);
  return printBenchmarkRun(run);
}
