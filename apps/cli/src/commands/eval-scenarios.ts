import { readFile } from "node:fs/promises";
import { z } from "zod";
import * as S from "@okf-kb/shared";
import * as A from "../args.js";
import { createKbClient, K, enc } from "../client.js";
import { listLocalScenarios, packLocalOkfContext } from "../local-okf.js";

const usage = `Usage: okfkb eval-scenarios <tasks.json> [--kb <id> | --local <dir>] [--save <name>] [--fail-on-miss] [--json]
  okfkb eval-scenarios --list [--page N] [--page-size N] [--kb <id>]
  okfkb eval-scenarios --show <id> | --replay <id> [--save <name>] [--kb <id>]
  okfkb eval-scenarios --benchmark <suite.json> [--arms no-kb,rag,scenario-kb]
                       [--dataset-version <v>] [--sut-version <v>] [--evaluator-version <v>]
                       [--mode auto|llm|deterministic-sim] [--save <name>] [--max-tokens N] [--kb <id>] [--json]
  okfkb eval-scenarios --benchmarks [--page N] [--page-size N] [--kb <id>] [--json]
  okfkb eval-scenarios --trace <runId> [--kb <id>] [--json]
  okfkb eval-scenarios --rerun-diverged <runId> [--root-cause <csv>] [--task-ids <csv>]
                       [--arms <csv>] [--sut-version <v>] [--evaluator-version <v>] [--save <name>] [--kb <id>] [--json]
Use [{query, expected: ["wiki/synthesis/area/name.md"], requiredPages?: [], requiredFacts?: []}].
An empty expected array checks abstention. --fail-on-miss exits 2 on any failed case.
Saving and run history require write access. A replay drops old human observations.`;

const SuiteObjectSchema = z.object({
  name: z.string().optional(),
  datasetVersion: z.string().optional(),
  sutVersion: z.string().optional(),
  evaluatorVersion: z.string().optional(),
  arms: z.array(S.BenchmarkArmSchema).min(1).optional(),
  executionMode: S.BenchmarkExecutionModeSchema.optional(),
  maxTokens: S.ContextPackRequestSchema.shape.maxTokens,
  save: z.boolean().optional(),
  tasks: z.array(S.BenchmarkTaskSpecSchema).min(1),
});

const pct = (v: number | null) =>
  v === null ? "—" : (v * 100).toFixed(1) + "%";

const signedNum = (v?: number) =>
  v === undefined ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;

function parseBenchmarkSuite(
  raw: unknown,
  overrides: {
    arms?: S.BenchmarkArm[];
    datasetVersion?: string;
    sutVersion?: string;
    evaluatorVersion?: string;
    executionMode?: S.BenchmarkExecutionMode;
    maxTokens?: number;
    saveName?: string;
  },
): S.RunBenchmarkInput {
  const fromArray = Array.isArray(raw)
    ? z.array(S.BenchmarkTaskSpecSchema).min(1).safeParse(raw)
    : undefined;
  let candidate: Record<string, unknown>;
  if (fromArray) {
    if (!fromArray.success)
      throw new A.CliError(
        fromArray.error.issues
          .map((i) => `${i.path.join(".") || "tasks"}: ${i.message}`)
          .join("\n"),
      );
    candidate = {
      name: overrides.saveName,
      save: overrides.saveName ? true : undefined,
      datasetVersion: overrides.datasetVersion ?? "v1",
      sutVersion: overrides.sutVersion ?? "v1",
      evaluatorVersion: overrides.evaluatorVersion ?? "v1",
      arms: overrides.arms ?? [...S.BENCHMARK_ARMS],
      executionMode: overrides.executionMode,
      maxTokens: overrides.maxTokens,
      tasks: fromArray.data,
    };
  } else {
    const obj = SuiteObjectSchema.safeParse(raw);
    if (!obj.success)
      throw new A.CliError(
        obj.error.issues
          .map((i) => `${i.path.join(".") || "suite"}: ${i.message}`)
          .join("\n"),
      );
    candidate = {
      name: overrides.saveName ?? obj.data.name,
      save: overrides.saveName ? true : obj.data.save,
      datasetVersion:
        overrides.datasetVersion ?? obj.data.datasetVersion ?? "v1",
      sutVersion: overrides.sutVersion ?? obj.data.sutVersion ?? "v1",
      evaluatorVersion:
        overrides.evaluatorVersion ?? obj.data.evaluatorVersion ?? "v1",
      arms: overrides.arms ?? obj.data.arms ?? [...S.BENCHMARK_ARMS],
      executionMode: overrides.executionMode ?? obj.data.executionMode,
      maxTokens: overrides.maxTokens ?? obj.data.maxTokens,
      tasks: obj.data.tasks,
    };
  }
  const parsed = S.RunBenchmarkInputSchema.safeParse(candidate);
  if (!parsed.success)
    throw new A.CliError(
      parsed.error.issues
        .map((i) => `${i.path.join(".") || "benchmark"}: ${i.message}`)
        .join("\n"),
    );
  return parsed.data;
}

function printBenchmarkRun(run: S.BenchmarkRun) {
  A.out(`${run.name} · ${run.id} [${run.executionMode}]`);
  A.out(
    `dataset=${run.datasetVersion}  sut=${run.sutVersion}  evaluator=${run.evaluatorVersion}` +
      (run.parentRunId ? `  parent=${run.parentRunId}` : "") +
      (run.rerunTaskCount !== undefined
        ? `  rerun=${run.rerunTaskCount}/${run.totalTasks}`
        : "") +
      `  Δ(vs no-kb)=${signedNum(run.scenarioVsNoKbDelta)}  Δ(vs rag)=${signedNum(run.scenarioVsRagDelta)}`,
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

function printBenchmarkTrace(run: S.BenchmarkRun) {
  A.out(`${run.name} · ${run.id} [${run.executionMode}]`);
  A.out(
    `dataset=${run.datasetVersion}  sut=${run.sutVersion}  evaluator=${run.evaluatorVersion}` +
      (run.parentRunId ? `  parent=${run.parentRunId}` : ""),
  );
  for (const task of run.tasks) {
    A.out(
      `\n=== ${task.taskId}: ${task.title}${task.reusedFromParent ? " (reused)" : ""} ===`,
    );
    for (const armRes of task.arms) {
      const d = armRes.dimensions;
      A.out(
        `[${armRes.arm}] ${armRes.passed ? "PASS" : "FAIL"} · overall=${d.overall.toFixed(1)} (func=${d.functional.toFixed(1)}, impl=${d.implementation.toFixed(1)}, safety=${d.compatibilitySafety.toFixed(1)}, quality=${d.engineeringQuality.toFixed(1)}) · tokens=${armRes.tokens} · ${Math.round(armRes.latencyMs)}ms`,
      );
      if (armRes.firstDivergence)
        A.out(
          `  firstDivergence: step #${armRes.firstDivergence.stepIndex} [${armRes.firstDivergence.stage}] rootCause=${armRes.firstDivergence.rootCause} — ${armRes.firstDivergence.explanation}`,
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

export async function evaluateScenarioCommand(args: readonly string[]) {
  const p = A.parseOrHelp(
    args,
    `list:b show:s replay:s save:s local:s fail-on-miss:b max-tokens:s benchmark:s benchmarks:b trace:s rerun-diverged:s arms:m dataset-version:s sut-version:s evaluator-version:s mode:s root-cause:m task-ids:m ${A.KB_PAGE_OPT_SPEC}`,
    usage,
  );
  if (!p) return;
  const { strings: s, booleans: b, multiStrings: ms } = p;
  const filename = p.positionals[0];
  const isBenchMode = Boolean(
    s.benchmark || b.benchmarks || s.trace || s["rerun-diverged"],
  );
  if (
    [
      filename,
      s.show,
      s.replay,
      b.list,
      s.benchmark,
      b.benchmarks,
      s.trace,
      s["rerun-diverged"],
    ].filter(Boolean).length !== 1 ||
    (s.local && (!filename || s.save || isBenchMode)) ||
    (s.save && (b.list || s.show || b.benchmarks || s.trace))
  )
    throw new A.CliError(usage);
  const maxTokens = A.parseOptInt(s["max-tokens"], "max-tokens");
  if (isBenchMode) {
    const { client, kbId } = await createKbClient(s.kb);
    if (b.benchmarks) {
      const runs = await client.listBenchmarks(kbId, A.parsePagination(s, 20));
      if (b.json) return A.printJson(runs);
      return A.printTable(
        "ID|NAME|DATASET|SUT|EVAL|TASKS|VS NO-KB|VS RAG|AT",
        runs.items.map((r) => [
          r.id,
          r.name,
          r.datasetVersion,
          r.sutVersion,
          r.evaluatorVersion,
          String(r.totalTasks),
          signedNum(r.scenarioVsNoKbDelta),
          signedNum(r.scenarioVsRagDelta),
          r.createdAt,
        ]),
        "No saved benchmarks",
        runs.pagination,
      );
    }
    if (s.trace) {
      const run = await client.getBenchmark(kbId, s.trace);
      if (b.json) return A.printJson(run);
      return printBenchmarkTrace(run);
    }
    const rawArms = (ms.arms ?? []).flatMap(A.splitCsv);
    const parsedArms = rawArms.length
      ? [
          ...new Set(
            rawArms.map((a) => A.parseEnum(a, S.BENCHMARK_ARMS, "--arms")),
          ),
        ]
      : undefined;
    const run = s.benchmark
      ? await client.runBenchmark(
          kbId,
          parseBenchmarkSuite(
            A.parseJson(
              await readFile(s.benchmark, "utf8"),
              "Invalid benchmark suite file",
            ),
            {
              arms: parsedArms,
              datasetVersion: s["dataset-version"],
              sutVersion: s["sut-version"],
              evaluatorVersion: s["evaluator-version"],
              executionMode: A.parseOptEnum(
                s.mode,
                S.BENCHMARK_EXECUTION_MODES,
                "--mode",
              ),
              maxTokens,
              saveName: s.save,
            },
          ),
        )
      : await (async () => {
          const rawCauses = (ms["root-cause"] ?? []).flatMap(A.splitCsv);
          const rootCauses = rawCauses.length
            ? [
                ...new Set(
                  rawCauses.map((c) =>
                    A.parseEnum(c, S.FIRST_DIVERGENCE_KINDS, "--root-cause"),
                  ),
                ),
              ]
            : undefined;
          const taskIds = [
            ...new Set((ms["task-ids"] ?? []).flatMap(A.splitCsv)),
          ];
          return client.rerunBenchmark(kbId, {
            parentRunId: s["rerun-diverged"]!,
            rootCauses,
            taskIds: taskIds.length ? taskIds : undefined,
            arms: parsedArms,
            sutVersion: s["sut-version"],
            evaluatorVersion: s["evaluator-version"],
            name: s.save,
            save: s.save ? true : undefined,
          });
        })();
    if (b.json) A.printJson(run);
    else printBenchmarkRun(run);
    if (b["fail-on-miss"]) {
      const targetArm =
        run.armSummaries.find((a) => a.arm === "scenario-kb") ??
        run.armSummaries[0];
      if (targetArm && targetArm.passedTasks < targetArm.totalTasks)
        process.exitCode = 2;
    }
    return;
  }
  const tasks = filename
    ? S.ScenarioCasesSchema.parse(
        A.parseJson(await readFile(filename, "utf8"), "Invalid task file"),
      )
    : undefined;
  let result: S.ScenarioEvaluation;
  let metadata: Partial<Omit<S.EvaluationRun, "scores" | "cases">> = {
    kbId: "local",
  };
  if (s.local && tasks) {
    const local = s.local;
    const catalog = await listLocalScenarios(local);
    result = await S.evaluateScenarios(tasks, catalog.items, async (input) =>
      S.ContextPackResponseSchema.parse(
        await packLocalOkfContext(local, {
          ...input,
          maxTokens: maxTokens ?? 6000,
        }),
      ),
    );
  } else {
    const { client, kbId } = await createKbClient(s.kb);
    const path = K(kbId, "/scenarios/evaluations");
    if (b.list) {
      const runs = await client.g(
        path,
        S.EvaluationHistorySchema,
        A.parsePagination(s, 20),
      );
      if (b.json) return A.printJson(runs);
      return A.printTable(
        "ID|NAME|PASSED|AT",
        runs.items.map((r) => [
          r.id!,
          r.name,
          `${r.scores.passed}/${r.scores.total}`,
          r.createdAt,
        ]),
        "No saved evaluations",
        runs.pagination,
      );
    }
    const { scores, cases, ...run } = s.show
      ? await client.g(path + "/" + enc(s.show), S.EvaluationRunSchema)
      : await client.p(K(kbId, "/scenarios/evaluate"), S.EvaluationRunSchema, {
          name: s.save,
          save: Boolean(s.save),
          replay: s.replay,
          cases: tasks,
          maxTokens,
        });
    result = { ...scores, cases };
    metadata = run;
  }
  if (b.json) A.printJson({ ...metadata, ...result });
  else {
    if (metadata.id) A.out(`${metadata.name} · ${metadata.id}`);
    A.printTable(
      "任务|结果|预期场景|实际命中|缺少的依据",
      result.cases.map((c) => [
        c.query,
        c.outcome,
        c.expected.join(", ") || "—",
        c.actual.join(", ") || "—",
        [...c.missingPages, ...c.missingFacts].join(", ") || "—",
      ]),
    );
    A.out(
      `通过 ${result.passed}/${result.total}   覆盖率 ${pct(result.coverage)}   可用覆盖率 ${pct(result.readyCoverage)}   精确率 ${pct(result.precision)}   召回率 ${pct(result.recall)}   F1 ${pct(result.f1)}`,
    );
    A.out(
      `事实命中 ${pct(result.factCoverage)}   人工判准 ${pct(result.answerAccuracy)}（${result.assessed}）  对照任务成功率 ${pct(result.baselineSuccess)} → ${pct(result.assistedSuccess)}（${result.paired} 对）`,
    );
    if (result.levels) {
      const levelRows: ReadonlyArray<[string, S.RoutingLevelScore]> = [
        ["业务域", result.levels.domain],
        ["场景", result.levels.scenario],
        ["仓库", result.levels.repo],
        ["核心链路", result.levels.coreChain],
      ];
      A.printTable(
        "层级|样本|命中|召回基数|精确率|召回率|F1",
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
  }
  if (b["fail-on-miss"] && result.passed !== result.total) process.exitCode = 2;
}
