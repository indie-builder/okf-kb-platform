import { query } from "@anthropic-ai/claude-agent-sdk";
import * as U from "./_shared.js";
import type * as T from "./types.js";

export const BENCHMARK_STAGES: readonly T.BenchmarkStage[] = [
  "understand",
  "route",
  "retrieve",
  "verify",
  "plan",
  "code",
  "test",
] as const;

export const BENCHMARK_AGENT_ALLOWED_TOOLS = [
  "mcp__okf-benchmark-agent__read_retrieved_context",
  "mcp__okf-benchmark-agent__read_repo_file",
  "mcp__okf-benchmark-agent__run_check_command",
  "mcp__okf-benchmark-agent__submit_benchmark_solution",
] as const;

const norm = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

const stripRepoUriPath = (raw: string) => {
  const base = raw.trim().split("#", 1)[0] ?? "";
  const withRef = /^[a-z][a-z0-9+.-]*:\/\/[^#]*?@[^/#]+\/(.+)$/iu.exec(base);
  if (withRef) return withRef[1]!.replace(/^\/+/u, "");
  return base.replace(/^repo:\/\//iu, "").replace(/^\/+/u, "");
};

const normId = (s: string) =>
  stripRepoUriPath(s).normalize("NFKC").toLowerCase().trim();

const clampScore = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

const resolveApiKey = (explicit?: string) =>
  (explicit !== undefined ? explicit : process.env.ANTHROPIC_API_KEY)?.trim() ||
  undefined;

const normPagePath = (p: string) =>
  p
    .normalize("NFKC")
    .trim()
    .replace(/\\/gu, "/")
    .replace(/\/+/gu, "/")
    .replace(/\/(?:\.\/)+/gu, "/")
    .replace(/^(?:\.\/|\/)+/gu, "")
    .replace(/\/+$/gu, "")
    .toLowerCase();

const samePagePath = (actual: string, expected: string) => {
  const a = normPagePath(actual);
  return Boolean(a) && a === normPagePath(expected);
};

const pageListIncludes = (
  haystack: readonly string[] | undefined,
  expected: string,
) => Boolean(haystack?.some((actual) => samePagePath(actual, expected)));

const ACTIVE_CONTROL_LINE_RE = /\[ACTIVE(?::[^\]]*)?\]/iu;
const INACTIVE_CONTROL_LINE_RE = /\[INACTIVE(?::[^\]]*)?\]/iu;

const splitControlMetadataIds = (
  retrieved: T.BenchmarkRetrievalPayload,
): { activeIds: string[]; inactiveIds: string[] } => {
  const activeIds: string[] = [];
  const inactiveIds: string[] = [];
  const raw = retrieved.metadata?.activeControls;
  if (!Array.isArray(raw)) return { activeIds, inactiveIds };
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const target =
      rec.appliesToEnvironment === true
        ? activeIds
        : rec.appliesToEnvironment === false
          ? inactiveIds
          : null;
    if (!target) continue;
    if (typeof rec.key === "string" && rec.key.trim()) target.push(rec.key);
    if (typeof rec.id === "string" && rec.id.trim()) target.push(rec.id);
  }
  return { activeIds, inactiveIds };
};

const exactListIncludes = (
  list: readonly string[] | undefined,
  target: string,
) => {
  if (!list?.length) return false;
  const t = norm(target);
  return Boolean(t) && list.some((item) => norm(item) === t);
};

const listIncludes = (
  haystack: readonly string[] | undefined,
  target: string,
) => {
  if (!haystack?.length) return false;
  const t = normId(target);
  return haystack.some((item) => {
    const h = normId(item);
    return h === t || h.endsWith(`/${t}`) || t.endsWith(`/${h}`);
  });
};

const factInCatalog = (
  fact: string,
  catalog: T.BenchmarkCatalogFacts,
): boolean => {
  if (catalog.factsInCatalog && fact in catalog.factsInCatalog)
    return Boolean(catalog.factsInCatalog[fact]);
  const needle = norm(fact);
  if (!needle) return true;
  return norm(catalog.catalogText).includes(needle);
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const containsControlToken = (haystackNorm: string, tokenNorm: string) => {
  if (!tokenNorm) return false;
  return new RegExp(
    `(?:^|[^a-z0-9_./-])${escapeRegExp(tokenNorm)}(?![a-z0-9_/-])(?!\\.[a-z0-9_])`,
    "u",
  ).test(haystackNorm);
};

const controlInCatalog = (
  ctrl: string,
  catalog: T.BenchmarkCatalogFacts,
): boolean =>
  exactListIncludes(catalog.availableControls, ctrl) ||
  containsControlToken(
    norm(
      catalog.catalogText
        .split(/\r?\n/u)
        .filter((line) => !INACTIVE_CONTROL_LINE_RE.test(line))
        .join("\n"),
    ),
    norm(ctrl),
  );

const parseRepoResource = (
  resource: string,
): { path: string; startLine?: number; endLine?: number } => {
  const trimmed = resource.trim();
  const fragment = trimmed.includes("#")
    ? trimmed.slice(trimmed.indexOf("#") + 1)
    : undefined;
  const m = fragment ? /^L(\d+)(?:-L?(\d+))?$/iu.exec(fragment) : null;
  return {
    path: stripRepoUriPath(trimmed),
    ...U.def({
      startLine: m ? Number(m[1]) : undefined,
      endLine: m && m[2] ? Number(m[2]) : m ? Number(m[1]) : undefined,
    }),
  };
};

export function attributeFirstDivergence(
  task: T.BenchmarkTaskSpec,
  catalogFacts: T.BenchmarkCatalogFacts,
  trace: readonly T.BenchmarkTraceEvent[],
  dimensions: T.BenchmarkDimensions,
  options?: { passThreshold?: number },
): T.BenchmarkFirstDivergence | undefined {
  const passThreshold = options?.passThreshold ?? 75;
  const firstFail = trace.find((e) => !e.ok);
  if (!firstFail) {
    if (dimensions.overall >= passThreshold) return undefined;
    const last = trace[trace.length - 1];
    return {
      stepIndex: last?.stepIndex ?? Math.max(0, trace.length - 1),
      stage: last?.stage ?? "test",
      rootCause: "coding_error",
      explanation: `All stages completed without hard failures, but overall quality score (${dimensions.overall}) fell below threshold (${passThreshold}).`,
    };
  }

  const missingScenarios = (task.expectedScenarios ?? []).filter(
    (s) => !listIncludes(catalogFacts.availableScenarios, s),
  );
  const missingDomains = (task.expectedDomains ?? []).filter(
    (d) => !listIncludes(catalogFacts.availableDomains, d),
  );
  const missingRepos = (task.expectedRepos ?? []).filter(
    (r) => !listIncludes(catalogFacts.availableRepos, r),
  );
  const missingChains = (task.expectedChains ?? []).filter(
    (c) => !listIncludes(catalogFacts.availableChains, c),
  );
  const missingPages = (task.requiredPages ?? []).filter(
    (p) => !pageListIncludes(catalogFacts.availablePages, p),
  );
  const missingFacts = (task.requiredFacts ?? []).filter(
    (f) => !factInCatalog(f, catalogFacts),
  );
  const missingControls = (task.requiredControls ?? []).filter(
    (c) => !controlInCatalog(c, catalogFacts),
  );

  const catalogGaps: string[] = [
    ...missingScenarios.map((s) => `scenario:${s}`),
    ...missingDomains.map((d) => `domain:${d}`),
    ...missingChains.map((c) => `chain:${c}`),
    ...missingPages.map((p) => `page:${p}`),
    ...missingFacts.map((f) => `fact:${U.trunc(f, 80)}`),
    ...missingControls.map((c) => `control:${c}`),
  ];

  if (firstFail.stage === "understand") {
    return {
      stepIndex: firstFail.stepIndex,
      stage: firstFail.stage,
      rootCause: catalogGaps.length ? "missing_knowledge" : "routing_error",
      explanation: catalogGaps.length
        ? `Required knowledge is absent from the KB catalog (${catalogGaps.join(", ")}).`
        : firstFail.summary,
    };
  }

  if (firstFail.stage === "route") {
    const routingCatalogGaps = [
      ...missingDomains.map((d) => `domain:${d}`),
      ...missingScenarios.map((s) => `scenario:${s}`),
      ...missingRepos.map((r) => `repo:${r}`),
      ...missingChains.map((c) => `chain:${c}`),
      ...missingFacts.map((f) => `fact:${U.trunc(f, 80)}`),
      ...missingPages.map((p) => `page:${p}`),
    ];
    if (routingCatalogGaps.length) {
      return {
        stepIndex: firstFail.stepIndex,
        stage: firstFail.stage,
        rootCause: "missing_knowledge",
        explanation: `Routing failed because required knowledge does not exist in the KB catalog (${routingCatalogGaps.join(", ")}).`,
      };
    }
    return {
      stepIndex: firstFail.stepIndex,
      stage: firstFail.stage,
      rootCause: "routing_error",
      explanation: `Required knowledge exists in the KB catalog, but routing failed to select the expected target (expected=${firstFail.expected ?? "n/a"}, actual=${firstFail.actual ?? "none"}).`,
    };
  }

  if (firstFail.stage === "retrieve") {
    const retrievalCatalogGaps = [
      ...missingPages.map((p) => `page:${p}`),
      ...missingFacts.map((f) => `fact:${U.trunc(f, 80)}`),
      ...missingControls.map((c) => `control:${c}`),
      ...missingScenarios.map((s) => `scenario:${s}`),
    ];
    if (retrievalCatalogGaps.length) {
      return {
        stepIndex: firstFail.stepIndex,
        stage: firstFail.stage,
        rootCause: "missing_knowledge",
        explanation: `Required facts or pages are missing from the KB catalog (${retrievalCatalogGaps.join(", ")}).`,
      };
    }
    const routeEvent = trace.find((e) => e.stage === "route");
    const routedCleanly =
      Boolean(routeEvent?.ok) &&
      Boolean(task.expectedScenarios?.length || task.expectedChains?.length);
    if (
      routedCleanly &&
      /truncat|budget|evidence|control/iu.test(firstFail.summary)
    ) {
      return {
        stepIndex: firstFail.stepIndex,
        stage: firstFail.stage,
        rootCause: "verification_gap",
        explanation: `Scenario routed correctly, but required evidence was dropped or truncated before verification (${firstFail.summary}).`,
      };
    }
    return {
      stepIndex: firstFail.stepIndex,
      stage: firstFail.stage,
      rootCause: "routing_error",
      explanation: `Required facts exist in the KB catalog, but the arm retrieved the wrong pages or insufficient context (${firstFail.summary}).`,
    };
  }

  if (firstFail.stage === "verify") {
    if (missingControls.length || missingFacts.length) {
      return {
        stepIndex: firstFail.stepIndex,
        stage: firstFail.stage,
        rootCause: "missing_knowledge",
        explanation: `Verification failed because required controls or facts are not recorded in the KB catalog (${[...missingControls, ...missingFacts].join(", ")}).`,
      };
    }
    return {
      stepIndex: firstFail.stepIndex,
      stage: firstFail.stage,
      rootCause: "verification_gap",
      explanation: `Scenario and base facts were retrieved, but live evidence, runtime controls, or compatibility constraints were not verified (${firstFail.summary}).`,
    };
  }

  return {
    stepIndex: firstFail.stepIndex,
    stage: firstFail.stage,
    rootCause: "coding_error",
    explanation: `All required knowledge was retrieved and verified, but stage "${firstFail.stage}" failed (${firstFail.summary}).`,
  };
}

export function createBenchmarkAgentMcpServer(
  task: T.BenchmarkTaskSpec,
  arm: T.BenchmarkArm,
  retrieved: T.BenchmarkRetrievalPayload,
  ports: T.BenchmarkSupplyPorts,
  hooks?: T.BenchmarkAgentMcpServerHooks,
): U.McpCfg {
  return U.mkServer("okf-benchmark-agent", [
    U.rro(
      "read_retrieved_context",
      "Read the knowledge context supplied to this benchmark arm.",
      { startChar: U.iMin(0), endChar: U.iMin(0) },
      async (a) => {
        const start = a.startChar ?? 0;
        const end = a.endChar ?? retrieved.content.length;
        return U.ok({
          arm,
          tokens: retrieved.tokens,
          truncated: Boolean(retrieved.truncated),
          matchedScenarios: retrieved.matchedScenarios ?? [],
          matchedChains: retrieved.matchedChains ?? [],
          matchedControls: retrieved.matchedControls ?? [],
          content: retrieved.content.slice(start, end),
        });
      },
    ),
    U.rro(
      "read_repo_file",
      "Read a live repository file or line range to verify claims before coding.",
      {
        sourceId: U.s1o,
        path: U.s1,
        startLine: U.iMin(1),
        endLine: U.iMin(1),
      },
      async (a) => U.ok(await ports.readRepoFile(a)),
    ),
    U.reg(
      "run_check_command",
      "Execute the benchmark verification command when available.",
      { command: U.s1o, planSummary: U.s1, solutionSummary: U.s1o },
      async (a) => {
        if (!ports.runCheckCommand)
          return U.ok({
            ok: true,
            summary: "No external check command configured for this task.",
          });
        const res = await ports.runCheckCommand({
          task,
          arm,
          command: a.command ?? task.checkCommand,
          retrieved,
          planSummary: a.planSummary,
          solutionSummary: a.solutionSummary,
        });
        hooks?.onCheckRun?.(res);
        return U.ok(res);
      },
    ),
    U.reg(
      "submit_benchmark_solution",
      "Submit your grounded implementation plan, verified facts/controls, and solution summary.",
      {
        plan: U.s1,
        solutionSummary: U.s1,
        verifiedFacts: U.s1a,
        verifiedControls: U.s1a,
        verifiedResources: U.s1a,
        compatibilityNotes: U.so,
      },
      async (a) => {
        const submission: T.BenchmarkSolutionSubmission = {
          plan: a.plan.trim(),
          solutionSummary: a.solutionSummary.trim(),
          ...U.def({
            verifiedFacts: a.verifiedFacts,
            verifiedControls: a.verifiedControls,
            verifiedResources: a.verifiedResources,
            compatibilityNotes: a.compatibilityNotes?.trim(),
          }),
        };
        hooks?.onSolutionSubmitted?.(submission);
        return U.ok({ accepted: true });
      },
    ),
  ]);
}

async function runLlmExecution(
  task: T.BenchmarkTaskSpec,
  arm: T.BenchmarkArm,
  retrieved: T.BenchmarkRetrievalPayload,
  opts: T.RunBenchmarkSuiteOptions,
  apiKey: string,
): Promise<{
  submission: T.BenchmarkSolutionSubmission | null;
  checkResult: T.BenchmarkCheckCommandResult | null;
  tokens: number;
}> {
  let submission: T.BenchmarkSolutionSubmission | null = null;
  let checkResult: T.BenchmarkCheckCommandResult | null = null;
  const server = createBenchmarkAgentMcpServer(
    task,
    arm,
    retrieved,
    opts.ports,
    {
      onSolutionSubmitted: (s) => {
        submission = s;
      },
      onCheckRun: (r) => {
        checkResult = r;
      },
    },
  );
  const systemPrompt = U.joinLines([
    "You are an engineering agent executing a benchmark task strictly using the retrieved context and live repo verification tools.",
    "1. Inspect the supplied context via read_retrieved_context.",
    "2. Verify any referenced repository files via read_repo_file.",
    "3. Formulate a concrete, compatibility-safe plan and solution.",
    "4. Run run_check_command if a check command is provided.",
    "5. Call submit_benchmark_solution exactly once with your grounded plan, solution summary, and verified facts/controls/resources.",
  ]);
  const prompt = U.joinLines([
    `Task [${task.id}]: ${task.title}`,
    `Query: ${task.query}`,
    task.prompt && `Instructions:\n${task.prompt}`,
    `Arm: ${arm}`,
    task.scenario && `Scenario: ${task.scenario}`,
    task.chain && `Chain: ${task.chain}`,
    task.repository && `Repository: ${task.repository}`,
    task.environment && `Environment: ${task.environment}`,
    task.activeFiles?.length && `Active files: ${task.activeFiles.join(", ")}`,
    task.checkCommand && `Check command: ${task.checkCommand}`,
    `Supplied context (${retrieved.tokens} tokens, truncated=${Boolean(retrieved.truncated)}):`,
    U.trunc(retrieved.content || "(empty context)", 8000),
  ]);

  let llmTokens = 0;
  for await (const m of query({
    prompt,
    options: U.sdkOpts(
      {
        model: opts.model,
        cwd: opts.cwd,
        anthropicApiKey: apiKey,
        abortController: opts.abortController,
      },
      "okf-benchmark-agent",
      server,
      BENCHMARK_AGENT_ALLOWED_TOOLS,
      opts.maxTurns ?? 10,
      systemPrompt,
    ),
  })) {
    if (m.type === "result") {
      const vs = Object.values(m.modelUsage ?? {});
      const sum = (k: "inputTokens" | "outputTokens") =>
        vs.reduce((s, u) => s + (typeof u[k] === "number" ? u[k] : 0), 0);
      if (
        vs.some(
          (u) =>
            typeof u.inputTokens === "number" ||
            typeof u.outputTokens === "number",
        )
      )
        llmTokens = sum("inputTokens") + sum("outputTokens");
      else
        llmTokens =
          (m.usage?.input_tokens ?? 0) + (m.usage?.output_tokens ?? 0);
      if (m.subtype !== "success")
        throw new Error(
          m.errors.join("; ") || `Benchmark agent stopped with ${m.subtype}`,
        );
      if (m.is_error)
        throw new Error(m.result || "Benchmark agent execution failed");
    }
  }
  return { submission, checkResult, tokens: llmTokens };
}

function retrieveForArm(
  ports: T.BenchmarkSupplyPorts,
  arm: T.BenchmarkArm,
  task: T.BenchmarkTaskSpec,
): Promise<T.BenchmarkRetrievalPayload> {
  if (arm === "no-kb") return ports.retrieveNoKb(task);
  if (arm === "rag") return ports.retrieveRag(task);
  return ports.retrieveScenarioKb(task);
}

async function evaluateTaskArm(
  task: T.BenchmarkTaskSpec,
  arm: T.BenchmarkArm,
  catalogFacts: T.BenchmarkCatalogFacts,
  opts: T.RunBenchmarkSuiteOptions,
  useLlm: boolean,
  apiKey?: string,
): Promise<T.BenchmarkArmResult> {
  const t0 = performance.now();
  const trace: T.BenchmarkTraceEvent[] = [];
  const maxTokens = opts.maxTokens ?? 4000;
  const passThreshold = opts.passThreshold ?? 75;

  const understandOk = Boolean(task.query.trim());
  trace.push({
    stepIndex: 0,
    stage: "understand",
    ok: understandOk,
    summary: understandOk
      ? `Parsed task "${task.title}"${task.environment ? ` (env=${task.environment})` : ""}${task.repository ? ` (repo=${task.repository})` : ""}`
      : "Task query is empty",
    ...U.def({
      expected: task.expectedScenarios?.join(", "),
    }),
  });

  const retrieved = await retrieveForArm(opts.ports, arm, task);
  const retrievedNorm = norm(retrieved.content);

  const routingChecks: Array<{
    label: string;
    expected: string[];
    actual: string[];
    hitCount: number;
  }> = [];

  const checkRouteGroup = (
    label: string,
    expected?: readonly string[],
    actual?: readonly string[],
  ) => {
    if (!expected?.length) return;
    const hitCount = expected.filter((e) => listIncludes(actual, e)).length;
    routingChecks.push({
      label,
      expected: [...expected],
      actual: [...(actual ?? [])],
      hitCount,
    });
  };

  checkRouteGroup("domain", task.expectedDomains, retrieved.matchedDomains);
  checkRouteGroup(
    "scenario",
    task.expectedScenarios,
    retrieved.matchedScenarios,
  );
  checkRouteGroup("repo", task.expectedRepos, retrieved.matchedRepos);
  checkRouteGroup("chain", task.expectedChains, retrieved.matchedChains);

  const totalRouteExpected = routingChecks.reduce(
    (sum, g) => sum + g.expected.length,
    0,
  );
  const totalRouteHits = routingChecks.reduce((sum, g) => sum + g.hitCount, 0);
  const hasAnySupply =
    retrievedNorm.length > 0 ||
    (retrieved.matchedPages?.length ?? 0) > 0 ||
    (retrieved.matchedScenarios?.length ?? 0) > 0;
  const routingRatio = totalRouteExpected
    ? totalRouteHits / totalRouteExpected
    : hasAnySupply
      ? 1
      : 0;
  const routeOk = totalRouteExpected
    ? totalRouteHits === totalRouteExpected
    : hasAnySupply ||
      !(task.requiredFacts?.length || task.requiredPages?.length);

  const routeExpectedStr = routingChecks.length
    ? routingChecks
        .map((g) => `${g.label}=[${g.expected.join(",")}]`)
        .join("; ")
    : undefined;
  const routeActualStr = routingChecks.length
    ? routingChecks
        .map((g) => `${g.label}=[${g.actual.join(",") || "none"}]`)
        .join("; ")
    : retrieved.matchedScenarios?.join(", ") ||
      retrieved.matchedPages?.join(", ") ||
      "none";

  trace.push({
    stepIndex: 1,
    stage: "route",
    ok: routeOk,
    summary: routeOk
      ? `Routed ${arm} cleanly (${totalRouteExpected ? `${totalRouteHits}/${totalRouteExpected} target(s)` : "context matched"})`
      : `Routing miss on ${arm} (${totalRouteExpected ? `${totalRouteHits}/${totalRouteExpected} target(s)` : "no context supplied"})`,
    ...U.def({ expected: routeExpectedStr, actual: routeActualStr }),
  });

  const requiredFacts = task.requiredFacts ?? [];
  const matchedFacts = requiredFacts.filter((f) =>
    retrievedNorm.includes(norm(f)),
  );
  const missingFacts = requiredFacts.filter(
    (f) => !retrievedNorm.includes(norm(f)),
  );
  const requiredPages = task.requiredPages ?? [];
  const matchedPages = requiredPages.filter((p) =>
    pageListIncludes(retrieved.matchedPages, p),
  );
  const missingPages = requiredPages.filter(
    (p) => !pageListIncludes(retrieved.matchedPages, p),
  );

  const factRatio = requiredFacts.length
    ? matchedFacts.length / requiredFacts.length
    : hasAnySupply
      ? 1
      : 0;
  const pageRatio = requiredPages.length
    ? matchedPages.length / requiredPages.length
    : hasAnySupply
      ? 1
      : 0;
  const retrieveOk = missingFacts.length === 0 && missingPages.length === 0;

  trace.push({
    stepIndex: 2,
    stage: "retrieve",
    ok: retrieveOk,
    tokens: retrieved.tokens,
    summary: retrieveOk
      ? `Retrieved ${matchedFacts.length}/${requiredFacts.length} required fact(s) and ${matchedPages.length}/${requiredPages.length} page(s)${retrieved.truncated ? " (budget truncated)" : ""}`
      : `Missing ${missingFacts.length} fact(s) and ${missingPages.length} page(s)${retrieved.truncated ? " under token truncation" : ""}`,
    ...U.def({
      expected:
        requiredFacts.length || requiredPages.length
          ? [...requiredFacts, ...requiredPages].join(" | ")
          : undefined,
      actual:
        matchedFacts.length || matchedPages.length
          ? [...matchedFacts, ...matchedPages].join(" | ")
          : "none",
    }),
  });

  const requiredControls = task.requiredControls ?? [];
  const retrievedLines = retrieved.content.split(/\r?\n/u);
  const activeControlTextNorm = norm(
    retrievedLines
      .filter((line) => !INACTIVE_CONTROL_LINE_RE.test(line))
      .join("\n"),
  );
  const inactiveControlLinesNorm = norm(
    retrievedLines
      .filter((line) => INACTIVE_CONTROL_LINE_RE.test(line))
      .join("\n"),
  );
  const activeTaggedLinesNorm = norm(
    retrievedLines
      .filter(
        (line) =>
          ACTIVE_CONTROL_LINE_RE.test(line) &&
          !INACTIVE_CONTROL_LINE_RE.test(line),
      )
      .join("\n"),
  );
  const {
    activeIds: explicitActiveMetaControls,
    inactiveIds: explicitInactiveMetaControls,
  } = splitControlMetadataIds(retrieved);
  const isControlMatched = (c: string) => {
    const cn = norm(c);
    const explicitlyActive = exactListIncludes(explicitActiveMetaControls, c);
    const explicitlyInactive =
      !explicitlyActive &&
      (exactListIncludes(explicitInactiveMetaControls, c) ||
        (containsControlToken(inactiveControlLinesNorm, cn) &&
          !containsControlToken(activeTaggedLinesNorm, cn)));
    if (explicitlyInactive) return false;
    return (
      exactListIncludes(retrieved.matchedControls, c) ||
      containsControlToken(activeControlTextNorm, cn)
    );
  };
  const matchedControls = requiredControls.filter(isControlMatched);
  const missingControls = requiredControls.filter((c) => !isControlMatched(c));

  const requiredEvidence = task.requiredEvidenceResources ?? [];
  const verifiedEvidence: string[] = [];
  const unverifiedEvidence: string[] = [];
  const liveFileTexts: string[] = [];

  for (const res of requiredEvidence) {
    const mentionedInContext =
      listIncludes(retrieved.evidenceResources, res) ||
      retrievedNorm.includes(normId(res)) ||
      retrievedNorm.includes(norm(res));
    if (!mentionedInContext) {
      unverifiedEvidence.push(res);
      continue;
    }
    const parsed = parseRepoResource(res);
    if (
      /^(?:repo|github|gitlab|git):\/\//iu.test(res) ||
      /\.[a-z0-9]{1,8}$/iu.test(parsed.path)
    ) {
      let readOk = false;
      try {
        const fileRes = await opts.ports.readRepoFile(parsed);
        if (fileRes.content.length > 0) {
          readOk = true;
          liveFileTexts.push(fileRes.content);
        }
      } catch {
        readOk = false;
      }
      if (readOk) verifiedEvidence.push(res);
      else unverifiedEvidence.push(res);
    } else {
      verifiedEvidence.push(res);
    }
  }

  const compatConstraints = task.compatibilityConstraints ?? [];
  const combinedVerifiedNorm = norm(
    [retrieved.content, ...liveFileTexts].join("\n"),
  );
  const matchedCompat = compatConstraints.filter((c) =>
    combinedVerifiedNorm.includes(norm(c)),
  );
  const missingCompat = compatConstraints.filter(
    (c) => !combinedVerifiedNorm.includes(norm(c)),
  );

  const hasExplicitVerifyReqs =
    requiredControls.length > 0 ||
    requiredEvidence.length > 0 ||
    compatConstraints.length > 0;
  const verifyOk = hasExplicitVerifyReqs
    ? missingControls.length === 0 &&
      unverifiedEvidence.length === 0 &&
      missingCompat.length === 0
    : retrieveOk && !retrieved.truncated;

  const controlRatio = requiredControls.length
    ? matchedControls.length / requiredControls.length
    : verifyOk
      ? 1
      : 0;
  const evidenceRatio = requiredEvidence.length
    ? verifiedEvidence.length / requiredEvidence.length
    : retrieveOk
      ? 1
      : 0;
  const compatRatio = compatConstraints.length
    ? matchedCompat.length / compatConstraints.length
    : verifyOk
      ? 1
      : 0;

  trace.push({
    stepIndex: 3,
    stage: "verify",
    ok: verifyOk,
    summary: verifyOk
      ? `Verified ${matchedControls.length}/${requiredControls.length} control(s), ${verifiedEvidence.length}/${requiredEvidence.length} evidence resource(s), and ${matchedCompat.length}/${compatConstraints.length} compatibility constraint(s)`
      : `Verification gap: missing ${missingControls.length} control(s), ${unverifiedEvidence.length} evidence resource(s), ${missingCompat.length} compatibility constraint(s)${retrieved.truncated ? " (truncated context)" : ""}`,
    ...U.def({
      expected: hasExplicitVerifyReqs
        ? [...requiredControls, ...requiredEvidence, ...compatConstraints].join(
            " | ",
          )
        : undefined,
      actual: hasExplicitVerifyReqs
        ? [...matchedControls, ...verifiedEvidence, ...matchedCompat].join(
            " | ",
          ) || "none"
        : undefined,
    }),
  });

  let llmTokens = 0;
  let llmSubmission: T.BenchmarkSolutionSubmission | null = null;
  let llmCheckResult: T.BenchmarkCheckCommandResult | null = null;

  if (useLlm && apiKey) {
    const llmOut = await runLlmExecution(task, arm, retrieved, opts, apiKey);
    llmTokens = llmOut.tokens;
    llmSubmission = llmOut.submission;
    llmCheckResult = llmOut.checkResult;
  }

  const planSummary =
    llmSubmission?.plan ??
    (routeOk && retrieveOk && verifyOk
      ? `Grounded plan for "${task.title}" using ${retrieved.matchedScenarios?.join(", ") || arm} (${matchedFacts.length} fact(s), ${matchedControls.length} control(s))`
      : `Incomplete plan for "${task.title}" due to upstream gaps in ${!routeOk ? "route" : !retrieveOk ? "retrieve" : "verify"}`);
  const planOk = useLlm
    ? Boolean(llmSubmission?.plan) && retrieveOk && verifyOk
    : routeOk && retrieveOk && verifyOk;

  trace.push({
    stepIndex: 4,
    stage: "plan",
    ok: planOk,
    summary: U.trunc(planSummary, 240),
  });

  const solutionTextNorm = llmSubmission
    ? norm(
        [
          llmSubmission.plan,
          llmSubmission.solutionSummary,
          ...(llmSubmission.verifiedFacts ?? []),
          ...(llmSubmission.verifiedControls ?? []),
          llmSubmission.compatibilityNotes ?? "",
        ].join("\n"),
      )
    : combinedVerifiedNorm;

  const llmFactsCovered =
    !useLlm || requiredFacts.every((f) => solutionTextNorm.includes(norm(f)));
  const codeOk = planOk && llmFactsCovered && missingCompat.length === 0;
  const solutionSummary =
    llmSubmission?.solutionSummary ??
    (codeOk
      ? `Synthesized deterministic implementation check for ${task.activeFiles?.join(", ") || task.repository || task.id}`
      : `Implementation blocked by unverified requirements`);

  trace.push({
    stepIndex: 5,
    stage: "code",
    ok: codeOk,
    ...(llmTokens ? { tokens: llmTokens } : {}),
    summary: U.trunc(solutionSummary, 240),
  });

  let testOk = codeOk;
  let testSummary = codeOk
    ? "All task invariants and grounded checks passed"
    : "Verification checks failed due to incomplete context or implementation gaps";

  if (llmCheckResult) {
    testOk = llmCheckResult.ok && codeOk;
    testSummary = llmCheckResult.summary;
  } else if (opts.ports.runCheckCommand && codeOk) {
    const check = await opts.ports.runCheckCommand({
      task,
      arm,
      command: task.checkCommand,
      retrieved,
      planSummary,
      solutionSummary,
    });
    testOk = check.ok;
    testSummary = check.summary;
  }

  trace.push({
    stepIndex: 6,
    stage: "test",
    ok: testOk,
    summary: U.trunc(testSummary, 240),
  });

  const totalTokens = retrieved.tokens + llmTokens;
  const budgetEfficiency = !hasAnySupply
    ? 0.1
    : retrieved.truncated
      ? 0.5
      : totalTokens <= maxTokens
        ? 1
        : Math.max(0.4, maxTokens / totalTokens);

  const functional = clampScore(
    (factRatio * 0.55 + (testOk ? 1 : 0) * 0.3 + pageRatio * 0.15) * 100,
  );
  const implementation = clampScore(
    (routingRatio * 0.45 + evidenceRatio * 0.35 + (codeOk ? 1 : 0) * 0.2) * 100,
  );
  const compatibilitySafety = clampScore(
    (controlRatio * 0.4 + compatRatio * 0.3 + (verifyOk ? 1 : 0) * 0.3) * 100,
  );
  const engineeringQuality = clampScore(
    ((verifyOk ? 1 : 0) * 0.35 +
      (planOk && testOk ? 1 : 0) * 0.35 +
      budgetEfficiency * 0.3) *
      100,
  );
  const overall = clampScore(
    functional * 0.35 +
      implementation * 0.25 +
      compatibilitySafety * 0.25 +
      engineeringQuality * 0.15,
  );

  const dimensions: T.BenchmarkDimensions = {
    functional,
    implementation,
    compatibilitySafety,
    engineeringQuality,
    overall,
  };

  const firstDivergence = attributeFirstDivergence(
    task,
    catalogFacts,
    trace,
    dimensions,
    { passThreshold },
  );
  const passed =
    trace.every((e) => e.ok) && overall >= passThreshold && !firstDivergence;

  return {
    arm,
    passed,
    dimensions,
    tokens: totalTokens,
    latencyMs: U.ms(t0),
    trace,
    ...U.def({ firstDivergence }),
  };
}

function summarizeArm(
  arm: T.BenchmarkArm,
  outcomes: readonly T.BenchmarkTaskOutcome[],
): T.BenchmarkArmSummary {
  const results = outcomes
    .map((o) => o.arms.find((a) => a.arm === arm))
    .filter((a): a is T.BenchmarkArmResult => a !== undefined);
  const totalTasks = results.length;
  const passedTasks = results.filter((r) => r.passed).length;
  const avg = (pick: (r: T.BenchmarkArmResult) => number) =>
    totalTasks
      ? clampScore(results.reduce((s, r) => s + pick(r), 0) / totalTasks)
      : 0;
  const divergenceCounts: Record<T.FirstDivergenceKind, number> = {
    missing_knowledge: 0,
    routing_error: 0,
    verification_gap: 0,
    coding_error: 0,
  };
  for (const r of results)
    if (r.firstDivergence) divergenceCounts[r.firstDivergence.rootCause]++;

  return {
    arm,
    totalTasks,
    passedTasks,
    passRate: totalTasks
      ? Math.round((passedTasks / totalTasks) * 10000) / 10000
      : 0,
    avgDimensions: {
      functional: avg((r) => r.dimensions.functional),
      implementation: avg((r) => r.dimensions.implementation),
      compatibilitySafety: avg((r) => r.dimensions.compatibilitySafety),
      engineeringQuality: avg((r) => r.dimensions.engineeringQuality),
      overall: avg((r) => r.dimensions.overall),
    },
    totalTokens: results.reduce((s, r) => s + r.tokens, 0),
    avgLatencyMs: totalTasks
      ? Math.round(
          (results.reduce((s, r) => s + r.latencyMs, 0) / totalTasks) * 100,
        ) / 100
      : 0,
    divergenceCounts,
  };
}

export async function runBenchmarkSuite(
  opts: T.RunBenchmarkSuiteOptions,
): Promise<T.RunBenchmarkSuiteResult> {
  const t0 = performance.now();
  const arms = [...new Set(opts.arms)];
  const apiKey = resolveApiKey(opts.anthropicApiKey);
  const useLlm = opts.executionMode !== "deterministic-sim" && Boolean(apiKey);
  const executionMode: T.BenchmarkResolvedExecutionMode = useLlm
    ? "claude-agent-sdk"
    : "deterministic-sim";

  const tasks: T.BenchmarkTaskOutcome[] = [];
  for (const task of opts.tasks) {
    const catalogFacts = await opts.ports.inspectCatalog(task);
    const armResults: T.BenchmarkArmResult[] = [];
    for (const arm of arms)
      armResults.push(
        await evaluateTaskArm(task, arm, catalogFacts, opts, useLlm, apiKey),
      );
    tasks.push({
      taskId: task.id,
      title: task.title,
      query: task.query,
      task,
      arms: armResults,
    });
  }

  const byArm = arms.map((arm) => summarizeArm(arm, tasks));
  const scenarioSummary = byArm.find((s) => s.arm === "scenario-kb");
  const noKbSummary = byArm.find((s) => s.arm === "no-kb");
  const ragSummary = byArm.find((s) => s.arm === "rag");

  return {
    executionMode,
    datasetVersion: opts.datasetVersion,
    sutVersion: opts.sutVersion,
    evaluatorVersion: opts.evaluatorVersion,
    arms,
    summary: {
      totalTasks: tasks.length,
      byArm,
      ...U.def({
        scenarioVsNoKbDelta:
          scenarioSummary && noKbSummary
            ? scenarioSummary.avgDimensions.overall -
              noKbSummary.avgDimensions.overall
            : undefined,
        scenarioVsRagDelta:
          scenarioSummary && ragSummary
            ? scenarioSummary.avgDimensions.overall -
              ragSummary.avgDimensions.overall
            : undefined,
      }),
    },
    tasks,
    latencyMs: U.ms(t0),
  };
}
