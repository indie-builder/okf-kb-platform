import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import * as U from "./_shared.js";
import type * as T from "./types.js";

export const SCENARIO_INVESTIGATOR_ALLOWED_TOOLS = [
  "mcp__okf-scenario-investigator__list_sources",
  "mcp__okf-scenario-investigator__read_source",
  "mcp__okf-scenario-investigator__list_repo_files",
  "mcp__okf-scenario-investigator__read_repo_file",
  "mcp__okf-scenario-investigator__search_repo_symbol",
  "mcp__okf-scenario-investigator__list_pages",
  "mcp__okf-scenario-investigator__read_page",
  "mcp__okf-scenario-investigator__submit_scenario_synthesis",
] as const;

const LINE_S = { startLine: U.iMin(1), endLine: U.iMin(1) };

const DEPENDENCY_KIND_S = z.enum([
  "rule",
  "api",
  "event",
  "config",
  "data",
  "implementation",
  "exception",
]);

const STEP_REF_KIND_S = z.enum(["page", "scenario", "shared_capability"]);

const STEP_DIRECTION_S = z.enum([
  "calls",
  "publishes",
  "consumes",
  "reads",
  "writes",
  "compensates",
  "gated_by",
]);

const CONTROL_KIND_S = z.enum([
  "feature_flag",
  "gray_release",
  "env",
  "config",
  "compat",
]);

const CHAIN_KIND_S = z.enum([
  "sync",
  "async",
  "branch",
  "compensation",
  "fallback",
]);

const STEP_SCHEMA = z.object({
  action: U.s1,
  page: U.s1,
  when: U.s1o,
  symbol: U.s1o,
  kind: DEPENDENCY_KIND_S.optional(),
  refKind: STEP_REF_KIND_S.optional(),
  refKbId: U.s1o,
  direction: STEP_DIRECTION_S.optional(),
  chainId: U.s1o,
});

const BRANCH_SCHEMA = z.object({
  condition: U.s1,
  targetChainId: U.s1,
  rationale: U.s1o,
});

const CHAIN_SCHEMA = z.object({
  id: U.s1,
  name: U.s1,
  entry: U.s1,
  kind: CHAIN_KIND_S,
  condition: U.s1o,
  controlIds: U.s1a,
  steps: z.array(STEP_SCHEMA),
  branches: z.array(BRANCH_SCHEMA).optional(),
});

const CONTROL_SCHEMA = z.object({
  id: U.s1,
  kind: CONTROL_KIND_S,
  key: U.s1,
  environments: z.array(U.s1),
  condition: U.s1,
  resource: U.s1o,
  defaultValue: U.so,
});

const CLAIM_BINDING_SCHEMA = z.object({
  id: U.s1,
  statement: U.s1,
  chainId: U.s1o,
  controlIds: U.s1a,
  resource: U.s1,
  revision: U.s1o,
  version: U.s1o,
  environment: U.s1o,
});

const SHARED_REF_SCHEMA = z.object({
  id: U.s1,
  kind: z.enum(["scenario", "shared_capability"]),
  kbId: U.s1o,
  page: U.s1,
  version: U.s1o,
  role: U.s1,
  chainId: U.s1o,
});

const ESCALATION_SCHEMA = z.object({
  kind: U.s1,
  question: U.s1,
  evidenceRef: U.s1o,
  blocking: z.boolean(),
});

const slugId = (raw: string, fallback: string) => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return cleaned || fallback;
};

const normalizeChainId = (raw: string, fallback: string) => {
  const trimmed = raw.trim();
  return trimmed && trimmed.length <= 120
    ? trimmed
    : U.trunc(slugId(raw, fallback), 120);
};

const cleanExcerpt = (raw?: string) =>
  (raw ?? "")
    .replace(/<untrusted-snippet[^>]*>|<\/untrusted-snippet>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

const formatResourceWithLine = (resource: string, line?: number) =>
  line && line > 0 && !resource.includes("#")
    ? `${resource}#L${line}`
    : resource;

const resolveApiKey = (explicit?: string) =>
  (explicit !== undefined ? explicit : process.env.ANTHROPIC_API_KEY)?.trim() ||
  undefined;

const normalizeStep = (
  step: T.ScenarioSynthesisStep,
): T.ScenarioSynthesisStep => ({
  action: U.trunc(step.action.trim(), 500),
  page: U.normPath(step.page),
  ...U.def({
    when: step.when?.trim() ? U.trunc(step.when.trim(), 500) : undefined,
    symbol: step.symbol?.trim() ? U.trunc(step.symbol.trim(), 200) : undefined,
    kind: step.kind,
    refKind: step.refKind,
    refKbId: step.refKbId?.trim() || undefined,
    direction: step.direction,
    chainId: step.chainId?.trim()
      ? U.trunc(step.chainId.trim(), 120)
      : undefined,
  }),
});

const normalizeBranch = (
  b: T.ScenarioSynthesisBranch,
): T.ScenarioSynthesisBranch => ({
  condition: U.trunc(b.condition.trim(), 500),
  targetChainId: normalizeChainId(b.targetChainId, b.targetChainId.trim()),
  ...U.def({
    rationale: b.rationale?.trim()
      ? U.trunc(b.rationale.trim(), 500)
      : undefined,
  }),
});

const normalizeControl = (
  c: T.ScenarioSynthesisControl,
  idx: number,
): T.ScenarioSynthesisControl => ({
  id: U.trunc(slugId(c.id, `ctrl-${idx + 1}`), 120),
  kind: c.kind,
  key: U.trunc(c.key.trim(), 200),
  environments: [
    ...new Set(
      c.environments.map((e) => U.trunc(e.trim(), 120)).filter(Boolean),
    ),
  ],
  condition: U.trunc(c.condition.replace(/\s+/gu, " ").trim(), 500),
  ...U.def({
    resource: c.resource?.trim() || undefined,
    defaultValue:
      c.defaultValue !== undefined ? U.trunc(c.defaultValue, 200) : undefined,
  }),
});

const normalizeChain = (
  c: T.ScenarioSynthesisChain,
  idx: number,
): T.ScenarioSynthesisChain => {
  const id = normalizeChainId(c.id, `chain-${idx + 1}`);
  const branches = c.branches
    ?.map(normalizeBranch)
    .filter((b) => b.condition && b.targetChainId);
  return {
    id,
    name: U.trunc(c.name.trim(), 200),
    entry: U.trunc(c.entry.trim(), 300),
    kind: c.kind,
    ...U.def({
      condition: c.condition?.trim()
        ? U.trunc(c.condition.trim(), 500)
        : undefined,
      controlIds: c.controlIds?.length
        ? [
            ...new Set(
              c.controlIds.map((x) => U.trunc(x.trim(), 120)).filter(Boolean),
            ),
          ]
        : undefined,
      branches: branches?.length ? branches : undefined,
    }),
    steps: c.steps.map((s) =>
      normalizeStep({ ...s, chainId: s.chainId ?? id }),
    ),
  };
};

const normalizeClaimBinding = (
  b: T.ScenarioSynthesisClaimBinding,
  idx: number,
): T.ScenarioSynthesisClaimBinding => ({
  id: U.trunc(slugId(b.id, `claim-${idx + 1}`), 120),
  statement: U.trunc(b.statement.replace(/\s+/gu, " ").trim(), 300),
  resource: b.resource.trim(),
  ...U.def({
    chainId: b.chainId?.trim() ? U.trunc(b.chainId.trim(), 120) : undefined,
    controlIds: b.controlIds?.length
      ? [
          ...new Set(
            b.controlIds.map((id) => U.trunc(id.trim(), 120)).filter(Boolean),
          ),
        ]
      : undefined,
    revision: b.revision?.trim() || undefined,
    version: b.version?.trim() || undefined,
    environment: b.environment?.trim()
      ? U.trunc(b.environment.trim(), 120)
      : undefined,
  }),
});

const normalizeSharedRef = (
  ref: T.ScenarioSynthesisSharedRef,
  idx: number,
): T.ScenarioSynthesisSharedRef => ({
  id: U.trunc(slugId(ref.id, `shared-${idx + 1}`), 120),
  kind: ref.kind,
  page: U.normPath(ref.page),
  role: U.trunc(ref.role.trim(), 300),
  ...U.def({
    kbId: ref.kbId?.trim() || undefined,
    version: ref.version?.trim() || undefined,
    chainId: ref.chainId?.trim() ? U.trunc(ref.chainId.trim(), 120) : undefined,
  }),
});

const normalizeRepoBaseline = (
  b: T.ScenarioSynthesisRepoBaseline,
): T.ScenarioSynthesisRepoBaseline => ({
  repository: U.trunc(b.repository.trim(), 1000),
  commitSha: b.commitSha.trim(),
  ...U.def({
    sourceId: b.sourceId?.trim() || undefined,
    branch: b.branch?.trim() ? U.trunc(b.branch.trim(), 200) : undefined,
    environment: b.environment?.trim()
      ? U.trunc(b.environment.trim(), 120)
      : undefined,
    configUnit: b.configUnit?.trim()
      ? U.trunc(b.configUnit.trim(), 200)
      : undefined,
  }),
});

async function searchRepoSymbolFallback(
  ports: T.ScenarioInvestigatorPorts,
  input: T.SearchRepoSymbolInput,
): Promise<T.SearchRepoSymbolResult> {
  const limit = Math.max(1, Math.min(input.limit ?? 30, 100));
  const needle = input.symbol.trim();
  const needleLow = needle.toLowerCase();
  const listed = await ports.listRepoFiles!({
    sourceId: input.sourceId,
    dir: input.pathPrefix,
    limit: 80,
  });
  const matches: T.SearchRepoSymbolHit[] = [];
  let truncated = listed.truncated;
  for (const file of listed.files) {
    if (matches.length >= limit) {
      truncated = true;
      break;
    }
    const read = await ports.readRepoFile!({
      sourceId: file.sourceId,
      path: file.path,
      startLine: 1,
      endLine: 400,
    });
    const lines = read.content.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!line.toLowerCase().includes(needleLow)) continue;
      matches.push({
        sourceId: read.sourceId,
        path: read.path,
        line: read.startLine + i,
        snippet: U.trunc(line.trim(), 240),
      });
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
    }
  }
  return { symbol: needle, matches, truncated };
}

export function createScenarioInvestigatorMcpServer(
  ports: T.ScenarioInvestigatorPorts,
  hooks?: T.ScenarioInvestigatorMcpServerHooks,
): U.McpCfg {
  return U.mkServer("okf-scenario-investigator", [
    U.rro(
      "list_sources",
      "List all ingested document and repository sources available in this knowledge base.",
      {},
      async () => {
        const sources = await ports.listSources();
        return U.ok({ total: sources.length, sources });
      },
    ),
    U.rro(
      "read_source",
      "Read text or a bounded line/page range from an ingested source.",
      {
        sourceId: U.s1,
        ...LINE_S,
        startChar: U.iMin(0),
        endChar: U.iMin(0),
        page: U.iMin(1),
      },
      async ({ sourceId, ...rest }) => {
        const range = U.def(rest) as T.SourceReadRange;
        const effective = Object.keys(range).length ? range : undefined;
        const content = await ports.readSource(sourceId, effective);
        return U.ok({
          sourceId,
          range: effective ?? null,
          charCount: content.length,
          content,
        });
      },
    ),
    U.rro(
      "list_repo_files",
      "List files in ingested Git repositories with optional directory or glob filters.",
      { sourceId: U.s1o, dir: U.s1o, pattern: U.s1o, limit: U.iMin(1, 500) },
      async (a) =>
        ports.listRepoFiles
          ? U.ok(await ports.listRepoFiles(a))
          : U.err(
              "repo_tools_unavailable",
              "Repository file listing is not available for this knowledge base.",
            ),
    ),
    U.rro(
      "read_repo_file",
      "Read a file or line range from an ingested Git repository.",
      { sourceId: U.s1o, path: U.s1, ...LINE_S },
      async (a) =>
        ports.readRepoFile
          ? U.ok(await ports.readRepoFile(a))
          : U.err(
              "repo_tools_unavailable",
              "Repository file reading is not available for this knowledge base.",
            ),
    ),
    U.rro(
      "search_repo_symbol",
      "Search for symbol definitions, call sites, MQ topics, or config keys across ingested repositories.",
      {
        symbol: U.s1,
        sourceId: U.s1o,
        pathPrefix: U.s1o,
        limit: U.iMin(1, 100),
      },
      async (a) => {
        if (ports.searchRepoSymbol)
          return U.ok(await ports.searchRepoSymbol(a));
        if (ports.listRepoFiles && ports.readRepoFile)
          return U.ok(await searchRepoSymbolFallback(ports, a));
        return U.err(
          "repo_tools_unavailable",
          "Repository symbol search is not available for this knowledge base.",
        );
      },
    ),
    U.rro(
      "list_pages",
      "List OKF Markdown pages in the current or specified cross-KB knowledge base.",
      { kbId: U.s1o },
      async (a) => {
        const pages = await ports.listPages(a.kbId);
        return U.ok({ kbId: a.kbId ?? null, total: pages.length, pages });
      },
    ),
    U.rro(
      "read_page",
      "Read an OKF Markdown page in the current or specified cross-KB knowledge base (read-only).",
      { path: U.s1, kbId: U.s1o },
      async (a) => {
        const p = U.normPath(a.path);
        const markdown = await ports.readPage(p, a.kbId);
        return U.ok({
          path: p,
          kbId: a.kbId ?? null,
          exists: markdown !== null,
          markdown,
        });
      },
    ),
    U.reg(
      "submit_scenario_synthesis",
      "Submit the synthesized business scenario Markdown prose and structured chains, controls, claim bindings, shared dependencies, questions, and escalation candidates.",
      {
        title: U.s1o,
        body: U.s1,
        aliases: U.s1a,
        steps: z.array(STEP_SCHEMA).optional(),
        chains: z.array(CHAIN_SCHEMA).optional(),
        controls: z.array(CONTROL_SCHEMA).optional(),
        claimBindings: z.array(CLAIM_BINDING_SCHEMA).optional(),
        sharedDependencies: z.array(SHARED_REF_SCHEMA).optional(),
        questions: U.s1a,
        escalationCandidates: z.array(ESCALATION_SCHEMA).optional(),
      },
      async (a) => {
        const submission: T.ScenarioSynthesisSubmission = {
          body: a.body.trim(),
          ...U.def({
            title: a.title?.trim() ? U.trunc(a.title.trim(), 200) : undefined,
            aliases: a.aliases
              ?.map((x) => U.trunc(x.trim(), 200))
              .filter(Boolean),
            steps: a.steps?.map(normalizeStep),
            chains: a.chains?.map(normalizeChain),
            controls: a.controls?.map(normalizeControl),
            claimBindings: a.claimBindings
              ?.map(normalizeClaimBinding)
              .slice(0, 32),
            sharedDependencies: a.sharedDependencies?.map(normalizeSharedRef),
            questions: a.questions
              ?.map((q) => U.trunc(q.trim(), 1000))
              .filter(Boolean),
            escalationCandidates: a.escalationCandidates?.map((e) => ({
              kind: e.kind.trim(),
              question: U.trunc(e.question.trim(), 1000),
              blocking: e.blocking,
              ...U.def({ evidenceRef: e.evidenceRef?.trim() }),
            })),
          }),
        };
        hooks?.onSynthesisSubmitted?.(submission);
        return U.ok({
          accepted: true,
          chains: submission.chains?.length ?? 0,
          controls: submission.controls?.length ?? 0,
          claimBindings: submission.claimBindings?.length ?? 0,
          sharedDependencies: submission.sharedDependencies?.length ?? 0,
          escalationCandidates: submission.escalationCandidates?.length ?? 0,
        });
      },
    ),
  ]);
}

function inferDirection(
  candidate: T.ScenarioDiscoveryCandidate,
  discovery: T.ScenarioStaticDiscovery,
): T.ScenarioStepDirection {
  const syms = new Set(candidate.symbols ?? []);
  const res = candidate.resource ?? "";
  const mqHit = (discovery.mqConsumers ?? []).find(
    (m) =>
      syms.has(m.topic) ||
      syms.has(m.handler) ||
      (m.resource && res && m.resource.includes(res)),
  );
  if (mqHit) return mqHit.role === "publisher" ? "publishes" : "consumes";
  if (candidate.kind === "exception") return "compensates";
  if (candidate.kind === "config") return "gated_by";
  if (candidate.kind === "event") {
    const txt = `${candidate.title} ${candidate.excerpt ?? ""}`;
    return /publish|emit|produce|send|发布|推送/iu.test(txt)
      ? "publishes"
      : "consumes";
  }
  if (candidate.kind === "data") {
    const txt = `${candidate.title} ${candidate.excerpt ?? ""}`;
    return /insert|update|delete|write|落库|写入|更新/iu.test(txt)
      ? "writes"
      : "reads";
  }
  return "calls";
}

function dedupControls(
  controls: readonly T.ScenarioSynthesisControl[],
): T.ScenarioSynthesisControl[] {
  const byKey = new Map<string, T.ScenarioSynthesisControl>();
  controls.forEach((raw, idx) => {
    const ctrl = normalizeControl(raw, idx);
    const k = `${ctrl.kind}:${ctrl.key.toLowerCase()}`;
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, {
        ...ctrl,
        environments: ctrl.environments.length
          ? ctrl.environments
          : ["default"],
      });
    } else {
      byKey.set(k, {
        ...prev,
        environments: [
          ...new Set([...prev.environments, ...ctrl.environments]),
        ],
        resource: prev.resource ?? ctrl.resource,
        defaultValue: prev.defaultValue ?? ctrl.defaultValue,
      });
    }
  });
  return [...byKey.values()];
}

function dedupSharedRefs(
  refs: readonly T.ScenarioSynthesisSharedRef[],
): T.ScenarioSynthesisSharedRef[] {
  const seen = new Set<string>();
  const out: T.ScenarioSynthesisSharedRef[] = [];
  refs.forEach((raw, idx) => {
    const ref = normalizeSharedRef(raw, idx);
    const key = `${ref.kbId ?? ""}:${ref.page}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(ref);
  });
  return out;
}

function dedupBaselines(
  baselines: readonly T.ScenarioSynthesisRepoBaseline[],
): T.ScenarioSynthesisRepoBaseline[] {
  const seen = new Set<string>();
  const out: T.ScenarioSynthesisRepoBaseline[] = [];
  for (const raw of baselines) {
    const b = normalizeRepoBaseline(raw);
    const key = `${b.repository}:${b.branch ?? ""}:${b.commitSha}:${b.configUnit ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
  }
  return out;
}

function dedupEscalations(
  items: readonly T.ScenarioEscalationCandidate[],
): T.ScenarioEscalationCandidate[] {
  const seen = new Set<string>();
  const out: T.ScenarioEscalationCandidate[] = [];
  for (const item of items) {
    const key = `${item.kind}:${item.question}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function ensureRequiredSections(
  body: string,
  fallbackSections: Record<string, string>,
): string {
  const headings = [
    "## 业务边界与核心规则",
    "## 主链路与分支路径",
    "## 运行时开关与生效环境",
    "## 异常与补偿机制",
  ];
  const parts = [body.trim()];
  for (const h of headings) {
    if (!body.includes(h) && fallbackSections[h])
      parts.push(`${h}\n\n${fallbackSections[h]}`);
  }
  return parts.filter(Boolean).join("\n\n").trim();
}

function buildDeterministicSynthesis(opts: T.SynthesizeScenarioOptions): Omit<
  T.SynthesizeScenarioResult,
  "synthesisMode" | "latencyMs"
> & {
  sectionBodies: Record<string, string>;
} {
  const d = opts.discovery;
  const ex = opts.existingScenario;
  const title = U.trunc(
    opts.title?.trim() || ex?.title?.trim() || opts.query.trim() || "业务场景",
    200,
  );
  const aliases = [
    ...new Set(
      [
        ...(opts.aliases ?? []),
        ...(opts.symbols ?? []).slice(0, 6),
        ...(d.registrations ?? []).map((r) => r.target).slice(0, 4),
      ]
        .map((s) => U.trunc(s.trim(), 200))
        .filter((s) => s && s !== title),
    ),
  ].slice(0, 12);

  const inferredConfigControls: T.ScenarioSynthesisControl[] = d.candidates
    .filter((c) => c.kind === "config")
    .map((c, idx) => ({
      id: slugId(c.symbols?.[0] ?? c.title, `ctrl-cfg-${idx + 1}`),
      kind: /gray|canary|灰度/iu.test(`${c.title} ${c.excerpt ?? ""}`)
        ? "gray_release"
        : /flag|switch|开关/iu.test(`${c.title} ${c.excerpt ?? ""}`)
          ? "feature_flag"
          : /env|process\.env/iu.test(`${c.title} ${c.excerpt ?? ""}`)
            ? "env"
            : "config",
      key: c.symbols?.[0] ?? c.title,
      environments: opts.environment ? [opts.environment] : ["default"],
      condition:
        cleanExcerpt(c.excerpt) || `参见配置文档 ${c.title} 中的生效条件`,
      ...U.def({
        resource: c.resource
          ? formatResourceWithLine(c.resource, c.line)
          : undefined,
      }),
    }));

  const controls = dedupControls([
    ...(ex?.controls ?? []),
    ...(d.detectedControls ?? []),
    ...inferredConfigControls,
  ]);

  const sharedDependencies = dedupSharedRefs([
    ...(ex?.sharedDependencies ?? []),
    ...(d.sharedDependencies ?? []),
    ...(ex?.steps ?? [])
      .filter(
        (
          s,
        ): s is T.ScenarioSynthesisStep & {
          refKind: "scenario" | "shared_capability";
        } => s.refKind === "scenario" || s.refKind === "shared_capability",
      )
      .map((s, idx) => ({
        id: slugId(s.symbol ?? s.page, `shared-step-${idx + 1}`),
        kind: s.refKind,
        page: U.normPath(s.page),
        role: s.action,
        ...U.def({ kbId: s.refKbId, chainId: s.chainId }),
      })),
  ]);

  const relations = d.relations ?? [];
  const baseSteps: T.ScenarioSynthesisStep[] = [
    ...(ex?.steps ?? []).map(normalizeStep),
  ];
  for (const c of d.candidates) {
    const page = U.normPath(c.page);
    if (baseSteps.some((s) => s.page === page)) continue;
    const via = relations.find(
      (r) => U.normPath(r.to) === page && r.via !== "markdown",
    )?.via;
    baseSteps.push(
      normalizeStep({
        page,
        kind: c.kind,
        symbol: via ?? c.symbols?.[0],
        direction: inferDirection(c, d),
        action: `核对${c.title}`,
      }),
    );
  }

  const controlIds = controls.map((c) => c.id);
  const registrations = d.registrations ?? [];
  const callChains = d.callChains ?? [];
  const reverseCallers = d.reverseCallers ?? [];
  const mqConsumers = d.mqConsumers ?? [];
  const compensations = d.compensations ?? [];

  let chains: T.ScenarioSynthesisChain[];
  if (ex?.chains?.length) {
    const coveredPages = new Set(
      ex.chains.flatMap((c) => c.steps.map((s) => U.normPath(s.page))),
    );
    const extraSteps = baseSteps.filter((s) => !coveredPages.has(s.page));
    const primaryIdx = ex.chains.findIndex((c) => c.steps.length > 0);
    chains = ex.chains.map((chain, idx) => {
      const id = normalizeChainId(chain.id, `chain-${idx + 1}`);
      return {
        ...chain,
        id,
        controlIds: chain.controlIds?.length
          ? chain.controlIds
          : idx === primaryIdx && controlIds.length
            ? controlIds
            : undefined,
        steps:
          chain.steps.length === 0
            ? []
            : [
                ...chain.steps.map((s) =>
                  normalizeStep({ ...s, chainId: s.chainId ?? id }),
                ),
                ...(idx === primaryIdx
                  ? extraSteps.map((s) => ({ ...s, chainId: id }))
                  : []),
              ],
      };
    });
    if (primaryIdx === -1 && extraSteps.length > 0) {
      const existingIds = new Set(
        chains.flatMap((c) => [c.id, c.id.toLowerCase()]),
      );
      const primaryReg =
        registrations.find((r) => r.kind !== "cron") ?? registrations[0];
      const baseId = slugId(primaryReg?.kind ?? "main-sync", "main-sync");
      let syncId = baseId;
      for (let n = 2; existingIds.has(syncId); n += 1) {
        syncId = U.trunc(`${baseId}-${n}`, 120);
      }
      const primaryEntry =
        primaryReg?.target ??
        callChains[0]?.from ??
        extraSteps[0]?.symbol ??
        title;
      chains.push({
        id: syncId,
        name: primaryReg ? `主链路 (${primaryReg.target})` : "主同步链路",
        entry: primaryEntry,
        kind: "sync",
        ...U.def({
          condition: opts.environment
            ? `默认入口（环境：${opts.environment}）`
            : "业务主入口触发",
          controlIds: controlIds.length ? controlIds : undefined,
        }),
        steps: extraSteps.map((s) => ({ ...s, chainId: syncId })),
      });
    }
  } else {
    chains = [];
    const asyncSteps = baseSteps.filter(
      (s) =>
        s.kind === "event" ||
        s.direction === "publishes" ||
        s.direction === "consumes",
    );
    const compSteps = baseSteps.filter(
      (s) => s.kind === "exception" || s.direction === "compensates",
    );
    const asyncSet = new Set(asyncSteps.map((s) => s.page));
    const compSet = new Set(compSteps.map((s) => s.page));
    const syncSteps = baseSteps.filter(
      (s) => !asyncSet.has(s.page) && !compSet.has(s.page),
    );

    const hasAsync =
      asyncSteps.length > 0 ||
      mqConsumers.length > 0 ||
      registrations.some((r) => r.kind === "cron");
    const hasComp = compSteps.length > 0 || compensations.length > 0;

    const primaryReg =
      registrations.find((r) => r.kind !== "cron") ?? registrations[0];
    const primaryEntry =
      primaryReg?.target ??
      callChains[0]?.from ??
      syncSteps[0]?.symbol ??
      baseSteps[0]?.symbol ??
      title;
    const syncId = slugId(primaryReg?.kind ?? "main-sync", "main-sync");
    const asyncId = "async-event";
    const compId = "compensation-fallback";

    const syncBranches: T.ScenarioSynthesisBranch[] = [
      ...(hasAsync
        ? [
            {
              condition: mqConsumers.length
                ? `触发事件 ${mqConsumers[0]!.topic} 或进入异步消费链路`
                : "异步任务 / 定时调度触发",
              targetChainId: asyncId,
              rationale: "异步解耦或后台续处理路径",
            },
          ]
        : []),
      ...(hasComp
        ? [
            {
              condition: compensations.length
                ? `主链路异常或超时，触发 ${compensations[0]!.symbol}`
                : "主链路失败或拒绝时触发补偿/兜底",
              targetChainId: compId,
              rationale: "异常兜底、重试或对账补偿路径",
            },
          ]
        : []),
    ];

    const effectiveSyncSteps = syncSteps.length
      ? syncSteps
      : !hasAsync && !hasComp
        ? baseSteps
        : [];

    if (effectiveSyncSteps.length || !hasAsync) {
      chains.push({
        id: syncId,
        name: primaryReg ? `主链路 (${primaryReg.target})` : "主同步链路",
        entry: primaryEntry,
        kind: "sync",
        ...U.def({
          condition: opts.environment
            ? `默认入口（环境：${opts.environment}）`
            : "业务主入口触发",
          controlIds: controlIds.length ? controlIds : undefined,
          branches: syncBranches.length ? syncBranches : undefined,
        }),
        steps: effectiveSyncSteps.map((s) => ({ ...s, chainId: syncId })),
      });
    }

    if (hasAsync) {
      const cronReg = registrations.find((r) => r.kind === "cron");
      const asyncEntry =
        mqConsumers[0]?.topic ??
        cronReg?.target ??
        asyncSteps[0]?.symbol ??
        "async-consumer";
      chains.push({
        id: asyncId,
        name: mqConsumers.length
          ? `异步事件链路 (${mqConsumers[0]!.topic})`
          : "异步处理链路",
        entry: asyncEntry,
        kind: "async",
        ...U.def({
          condition: mqConsumers.length
            ? `消费/发布主题 ${mqConsumers
                .map((m) => m.topic)
                .slice(0, 3)
                .join(", ")}`
            : "定时任务或事件回调触发",
          controlIds: controlIds.length ? controlIds : undefined,
          branches: hasComp
            ? [
                {
                  condition: "异步消费失败或死信重放触发补偿",
                  targetChainId: compId,
                  rationale: "保障最终一致性",
                },
              ]
            : undefined,
        }),
        steps: asyncSteps.map((s) => ({ ...s, chainId: asyncId })),
      });
    }

    if (hasComp) {
      const compEntry =
        compensations[0]?.symbol ?? compSteps[0]?.symbol ?? "compensation";
      chains.push({
        id: compId,
        name: compensations.length
          ? `异常补偿链路 (${compensations[0]!.symbol})`
          : "异常与补偿链路",
        entry: compEntry,
        kind:
          compensations[0]?.kind === "fallback" ? "fallback" : "compensation",
        condition: "主链路/异步链路失败、超时或状态不一致时执行",
        steps: compSteps.map((s) => ({ ...s, chainId: compId })),
      });
    }
  }

  chains = chains.map(normalizeChain);

  const pageToChain = new Map<string, string>();
  for (const chain of chains)
    for (const s of chain.steps)
      if (!pageToChain.has(s.page)) pageToChain.set(s.page, chain.id);

  const primaryChainId =
    chains.find((c) => c.steps.length > 0)?.id ?? chains[0]?.id;

  const steps = baseSteps.map((s) =>
    normalizeStep({
      ...s,
      chainId: s.chainId ?? pageToChain.get(s.page) ?? primaryChainId,
    }),
  );

  const rawClaims: T.ScenarioSynthesisClaimBinding[] = (
    ex?.claimBindings ?? []
  ).map(normalizeClaimBinding);
  const seenClaims = new Set(
    rawClaims.map((c) => `${c.resource}|${c.statement}`),
  );
  const addClaim = (item: T.ScenarioSynthesisClaimBinding) => {
    const norm = normalizeClaimBinding(item, rawClaims.length);
    const k = `${norm.resource}|${norm.statement}`;
    if (seenClaims.has(k) || rawClaims.length >= 24) return;
    seenClaims.add(k);
    rawClaims.push(norm);
  };

  for (const c of d.candidates) {
    const res = c.resource
      ? formatResourceWithLine(c.resource, c.line)
      : U.normPath(c.page);
    const exText = cleanExcerpt(c.excerpt);
    const stmt = exText
      ? `${c.title}：${exText}`
      : `场景依赖文档「${c.title}」（类型：${c.kind}）`;
    addClaim({
      id: slugId(c.symbols?.[0] ?? c.title, `claim-${rawClaims.length + 1}`),
      statement: stmt,
      resource: res,
      ...U.def({
        chainId: pageToChain.get(U.normPath(c.page)) ?? primaryChainId,
        controlIds:
          c.kind === "config" && controlIds.length ? controlIds : undefined,
        revision: c.revision,
        version: c.sourceVersion ?? c.version,
        environment: opts.environment,
      }),
    });
  }

  for (const ctrl of controls) {
    if (!ctrl.resource) continue;
    addClaim({
      id: slugId(`ctrl-${ctrl.key}`, `claim-ctrl-${rawClaims.length + 1}`),
      statement: `运行时控制 ${ctrl.key}（${ctrl.kind}，环境：${ctrl.environments.join("/")}）：${ctrl.condition}`,
      resource: ctrl.resource,
      controlIds: [ctrl.id],
      ...U.def({
        chainId: primaryChainId,
        environment: opts.environment ?? ctrl.environments[0],
      }),
    });
  }

  const escalations = dedupEscalations([
    ...(d.escalationCandidates ?? []),
    ...(d.uncompiled ?? []).map((id) => ({
      kind: "uncompiled_source",
      question: `原始资料 ${id} 尚未编译为 OKF 文档，缺少可核验知识页`,
      evidenceRef: id,
      blocking: true,
    })),
    ...(d.unresolved ?? []).map((msg) => ({
      kind: "unresolved_evidence",
      question: msg,
      blocking: true,
    })),
    ...(!compensations.length &&
    !steps.some((s) => s.kind === "exception") &&
    (mqConsumers.length > 0 || steps.some((s) => s.direction === "writes"))
      ? [
          {
            kind: "missing_compensation",
            question: "未识别到明确的失败重试、对账或异常补偿机制，请补充确认",
            blocking: false,
          },
        ]
      : []),
    ...(controls.length > 0 && !opts.environment
      ? [
          {
            kind: "ambiguous_environment",
            question:
              "检测到运行时开关/灰度配置但未指定目标环境，请确认生产及灰度环境生效值",
            blocking: false,
          },
        ]
      : []),
  ]);

  const questions = [
    ...new Set(
      [
        ...(ex?.questions ?? []),
        ...(d.unresolved ?? []),
        ...escalations.map((e) => e.question),
      ]
        .map((q) => U.trunc(q.trim(), 1000))
        .filter(Boolean),
    ),
  ];

  const repoBaselines = dedupBaselines(d.repoBaselines ?? []);

  const ruleSteps = steps.filter((s) => s.kind === "rule");
  const boundarySection = U.joinLines([
    `- **业务目标**：${opts.query.trim()}`,
    opts.domainTitle &&
      `- **所属业务域**：${opts.domainTitle}${opts.domainPath ? `（\`${opts.domainPath}\`）` : ""}`,
    opts.environment && `- **目标生效环境**：\`${opts.environment}\``,
    ruleSteps.length > 0 &&
      `- **核心规则约束**：${ruleSteps.map((s) => s.action).join("；")}`,
    sharedDependencies.length > 0 &&
      `- **跨场景 / 公共能力依赖**：${sharedDependencies.map((r) => `${r.role}（\`${r.kbId ? `${r.kbId}:` : ""}${r.page}\`）`).join("；")}`,
    reverseCallers.length > 0 &&
      `- **上游调用方 / 反向入口**：${reverseCallers
        .slice(0, 8)
        .map(
          (rc) =>
            `\`${rc.caller}\` -> \`${rc.target}\`${rc.resource ? `（\`${formatResourceWithLine(rc.resource, rc.line)}\`）` : ""}`,
        )
        .join("；")}`,
  ]);

  const chainSection = U.joinLines([
    ...chains.map((chain) => {
      const head = `### ${chain.name}（\`${chain.id}\` · ${chain.kind}）`;
      const meta = [
        `- **入口**：\`${chain.entry}\``,
        chain.condition && `- **触发条件**：${chain.condition}`,
        chain.controlIds?.length &&
          `- **关联开关**：${chain.controlIds.map((id) => `\`${id}\``).join("、")}`,
      ].filter(Boolean);
      const stepLines = chain.steps.map(
        (s, i) =>
          `${i + 1}. ${s.action}（\`${s.page}\`${s.symbol ? ` · \`${s.symbol}\`` : ""}${s.direction ? ` · ${s.direction}` : ""}）`,
      );
      const branchLines = (chain.branches ?? []).map(
        (b) =>
          `- 分支跳转 -> \`${b.targetChainId}\`：${b.condition}${b.rationale ? `（${b.rationale}）` : ""}`,
      );
      return U.joinLines([head, ...meta, ...stepLines, ...branchLines]);
    }),
    registrations.length > 0 &&
      U.joinLines([
        "### 注册入口与回调",
        ...registrations
          .slice(0, 12)
          .map(
            (r) =>
              `- [${r.kind}] \`${r.target}\`${r.resource ? ` · \`${formatResourceWithLine(r.resource, r.line)}\`` : ""}`,
          ),
      ]),
    callChains.length > 0 &&
      U.joinLines([
        "### 关键调用链",
        ...callChains
          .slice(0, 12)
          .map(
            (c) =>
              `- \`${c.from}\` -> \`${c.to}\`（\`${c.symbol}\` · ${c.kind}${c.resource ? ` · \`${formatResourceWithLine(c.resource, c.line)}\`` : ""}）`,
          ),
      ]),
    mqConsumers.length > 0 &&
      U.joinLines([
        "### 消息主题与消费关系",
        ...mqConsumers
          .slice(0, 12)
          .map(
            (m) =>
              `- [${m.role}] \`${m.topic}\` -> \`${m.handler}\`${m.resource ? ` · \`${formatResourceWithLine(m.resource, m.line)}\`` : ""}`,
          ),
      ]),
  ]);

  const controlsSection = controls.length
    ? U.joinLines(
        controls.map(
          (c) =>
            `- **${c.key}**（\`${c.kind}\` · 环境：${c.environments.join(" / ")}）：${c.condition}${c.defaultValue !== undefined ? `（默认：\`${c.defaultValue}\`）` : ""}${c.resource ? ` · \`${c.resource}\`` : ""}`,
        ),
      )
    : "- 静态代码与文档扫描暂未发现显式特性开关或灰度配置；变更前请结合目标环境配置中心二次核验。";

  const compSection = U.joinLines([
    ...(compensations.length
      ? compensations.map(
          (c) =>
            `- [${c.kind}] \`${c.symbol}\`${c.resource ? ` · \`${formatResourceWithLine(c.resource, c.line)}\`` : ""}`,
        )
      : []),
    ...steps
      .filter((s) => s.kind === "exception" || s.direction === "compensates")
      .map(
        (s) =>
          `- ${s.action}（\`${s.page}\`${s.symbol ? ` · \`${s.symbol}\`` : ""}）`,
      ),
    ...(!compensations.length &&
    !steps.some((s) => s.kind === "exception" || s.direction === "compensates")
      ? [
          "- 当前资料尚未记录显式失败重试、对账或异常兜底路径，请人工核验补偿策略。",
        ]
      : []),
    ...(escalations.length
      ? [
          "",
          "### 待人工核验与缺口清单",
          ...escalations.map(
            (e) =>
              `- [${e.blocking ? "阻断" : "建议"}]（${e.kind}）${e.question}${e.evidenceRef ? ` · \`${e.evidenceRef}\`` : ""}`,
          ),
        ]
      : []),
  ]);

  const sectionBodies: Record<string, string> = {
    "## 业务边界与核心规则": boundarySection,
    "## 主链路与分支路径":
      chainSection || "- 暂未发现完整调用链，请补充入口文档。",
    "## 运行时开关与生效环境": controlsSection,
    "## 异常与补偿机制": compSection,
  };

  const existingLead = ex?.body
    ? ex.body.split(/\r?\n(?=##\s)/u)[0]?.trim()
    : "";
  const hasPreHeadingRule =
    Boolean(existingLead) && !existingLead.startsWith("## ");

  const body = U.joinLines([
    hasPreHeadingRule && existingLead,
    hasPreHeadingRule && "",
    `## 业务边界与核心规则\n\n${sectionBodies["## 业务边界与核心规则"]}`,
    "",
    `## 主链路与分支路径\n\n${sectionBodies["## 主链路与分支路径"]}`,
    "",
    `## 运行时开关与生效环境\n\n${sectionBodies["## 运行时开关与生效环境"]}`,
    "",
    `## 异常与补偿机制\n\n${sectionBodies["## 异常与补偿机制"]}`,
  ]);

  return {
    title,
    body,
    aliases,
    steps,
    chains,
    controls,
    claimBindings: rawClaims,
    sharedDependencies,
    repoBaselines,
    questions,
    escalationCandidates: escalations,
    sectionBodies,
  };
}

export async function synthesizeScenarioWithAgent(
  opts: T.SynthesizeScenarioOptions,
): Promise<T.SynthesizeScenarioResult> {
  const t0 = performance.now();
  const baseline = buildDeterministicSynthesis(opts);
  const apiKey = resolveApiKey(opts.anthropicApiKey);
  const shouldUseSdk =
    opts.mode !== "fallback" && Boolean(apiKey) && Boolean(opts.ports);

  if (!shouldUseSdk) {
    return {
      synthesisMode: "deterministic-fallback",
      title: baseline.title,
      body: baseline.body,
      aliases: baseline.aliases,
      steps: baseline.steps,
      chains: baseline.chains,
      controls: baseline.controls,
      claimBindings: baseline.claimBindings,
      sharedDependencies: baseline.sharedDependencies,
      repoBaselines: baseline.repoBaselines,
      questions: baseline.questions,
      escalationCandidates: baseline.escalationCandidates,
      latencyMs: U.ms(t0),
    };
  }

  let submitted: T.ScenarioSynthesisSubmission | null = null;
  const server = createScenarioInvestigatorMcpServer(opts.ports!, {
    onSynthesisSubmitted: (s) => {
      submitted = s;
    },
  });

  const systemPrompt = U.joinLines([
    "You are a Senior Business Scenario Knowledge Architect operating over an Open Knowledge Format (OKF v0.3) Knowledge Base.",
    "Investigate the business scenario thoroughly using the read-only MCP tools (list_sources, read_source, list_repo_files, read_repo_file, search_repo_symbol, list_pages, read_page).",
    "Verify static discovery hints directly against repository source files, config files, and OKF pages across repositories and KBs:",
    "- Trace forward call chains, reverse callers, MQ publishers/consumers, HTTP/webhook/cron registrations, and failure/retry/reconciliation compensations.",
    "- Identify runtime controls (feature flags, gray releases, environment variables, store/tenant allowlists) with exact keys, environments, and evidence resources.",
    "- Bind each substantive business rule or control to a concrete evidence resource URI in claimBindings (every statement MUST be <= 300 characters to keep frontmatter compact).",
    "- Author concise, grounded multi-section business Markdown containing these four sections: `## 业务边界与核心规则`, `## 主链路与分支路径`, `## 运行时开关与生效环境`, and `## 异常与补偿机制`.",
    "- Report any missing docs, conflicting rules, uncompiled sources, or unverified runtime behavior in questions and escalationCandidates.",
    "- Call submit_scenario_synthesis exactly once when your investigation is complete.",
    opts.language && `Author prose in language: ${opts.language}.`,
  ]);

  const discoveryHint = JSON.stringify(
    {
      candidates: opts.discovery.candidates.slice(0, 20),
      relations: (opts.discovery.relations ?? []).slice(0, 25),
      callChains: (opts.discovery.callChains ?? []).slice(0, 20),
      reverseCallers: (opts.discovery.reverseCallers ?? []).slice(0, 20),
      mqConsumers: (opts.discovery.mqConsumers ?? []).slice(0, 20),
      registrations: (opts.discovery.registrations ?? []).slice(0, 20),
      compensations: (opts.discovery.compensations ?? []).slice(0, 20),
      detectedControls: (opts.discovery.detectedControls ?? []).slice(0, 20),
      sharedDependencies: (opts.discovery.sharedDependencies ?? []).slice(
        0,
        15,
      ),
      repoBaselines: (opts.discovery.repoBaselines ?? []).slice(0, 15),
      unresolved: opts.discovery.unresolved ?? [],
      uncompiled: opts.discovery.uncompiled ?? [],
      escalationCandidates: opts.discovery.escalationCandidates ?? [],
    },
    null,
    2,
  );

  const prompt = U.joinLines([
    `Scenario query: ${opts.query}`,
    opts.title && `Title hint: ${opts.title}`,
    opts.domainPath &&
      `Owning domain: ${opts.domainTitle ?? opts.domainPath} (${opts.domainPath})`,
    opts.environment && `Target environment: ${opts.environment}`,
    opts.owner && `Owner: ${opts.owner}`,
    opts.symbols?.length && `Seed symbols: ${opts.symbols.join(", ")}`,
    opts.existingScenario?.body &&
      `Existing scenario body:\n${U.trunc(opts.existingScenario.body, 2000)}`,
    `Static discovery hints:\n${U.trunc(discoveryHint, 12000)}`,
    "Verify key claims against sources/repo files using the investigator tools, then call submit_scenario_synthesis once with the complete structured result.",
  ]);

  let inputTokens: number | undefined;
  let outputTokens: number | undefined;

  for await (const m of query({
    prompt,
    options: U.sdkOpts(
      {
        model: opts.model,
        cwd: opts.cwd,
        anthropicApiKey: apiKey,
        abortController: opts.abortController,
      },
      "okf-scenario-investigator",
      server,
      SCENARIO_INVESTIGATOR_ALLOWED_TOOLS,
      opts.maxTurns ?? 16,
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
      ) {
        inputTokens = sum("inputTokens");
        outputTokens = sum("outputTokens");
      } else {
        inputTokens = m.usage?.input_tokens ?? inputTokens;
        outputTokens = m.usage?.output_tokens ?? outputTokens;
      }
      if (m.subtype !== "success")
        throw new Error(
          m.errors.join("; ") || `Scenario synthesis stopped with ${m.subtype}`,
        );
      if (m.is_error) throw new Error(m.result || "Scenario synthesis failed");
    }
  }

  if (!submitted)
    throw new Error(
      "Scenario investigator agent finished without calling submit_scenario_synthesis",
    );

  const sub = submitted as T.ScenarioSynthesisSubmission;
  const existingEmptyIds = new Set(
    (opts.existingScenario?.chains ?? [])
      .filter((c) => c.steps.length === 0)
      .map((c) => c.id.trim())
      .filter(Boolean),
  );
  const chains = (sub.chains?.length ? sub.chains : baseline.chains).map((c) =>
    existingEmptyIds.has(c.id) ? { ...c, steps: [] } : c,
  );
  const steps = sub.steps?.length
    ? sub.steps
    : chains.flatMap((c) => c.steps).length
      ? chains.flatMap((c) => c.steps)
      : baseline.steps;
  const controls = dedupControls([
    ...(sub.controls ?? []),
    ...baseline.controls,
  ]);
  const claimBindings = (
    sub.claimBindings?.length ? sub.claimBindings : baseline.claimBindings
  ).slice(0, 32);
  const sharedDependencies = dedupSharedRefs([
    ...(sub.sharedDependencies ?? []),
    ...baseline.sharedDependencies,
  ]);
  const escalationCandidates = dedupEscalations([
    ...(sub.escalationCandidates ?? []),
    ...baseline.escalationCandidates,
  ]);
  const questions = [
    ...new Set([
      ...(sub.questions ?? []),
      ...baseline.questions,
      ...escalationCandidates.map((e) => e.question),
    ]),
  ];

  return {
    synthesisMode: "claude-agent-sdk",
    title: sub.title?.trim() || baseline.title,
    body: ensureRequiredSections(sub.body, baseline.sectionBodies),
    aliases: sub.aliases?.length ? sub.aliases : baseline.aliases,
    steps,
    chains,
    controls,
    claimBindings,
    sharedDependencies,
    repoBaselines: baseline.repoBaselines,
    questions,
    escalationCandidates,
    latencyMs: U.ms(t0),
    ...U.def({ inputTokens, outputTokens }),
  };
}
