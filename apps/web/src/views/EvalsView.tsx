import {
  BENCHMARK_ARMS,
  BENCHMARK_STAGES,
  FIRST_DIVERGENCE_KINDS,
  RerunBenchmarkInputSchema,
  RunBenchmarkInputSchema,
  ScenarioCasesSchema,
  evaluationTasks,
} from "@okf-kb/shared";
import * as I from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as api from "@/api";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn, formatTokenCount, middleTruncate } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";

export type EvalTabKey = "routing" | "benchmark";

export interface EvalsViewProps {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  canWrite: boolean;
  initialTab?: EvalTabKey;
  selectedRunId?: string;
  selectedTaskId?: string;
  selectedArm?: string;
  onSyncRoute?: (
    params: {
      evalTab?: EvalTabKey;
      runId?: string;
      taskId?: string;
      arm?: string;
    },
    replace?: boolean,
  ) => void;
  onOpenScenarioPage: (pagePath?: string) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  onOpenWikiPage: (pagePath: string, section?: string) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    pagePath: string,
    section?: string,
  ) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type RoutingSubMode = "history" | "run";
type BenchmarkSubMode = "history" | "new";
type MobilePane = "list" | "detail";
type TriBool = "" | "pass" | "fail";
type TaskMatrixFilter = "all" | "failed" | "rerun";

interface RoutingCaseDraft {
  uid: string;
  query: string;
  expected: string[];
  expectedDomains?: string[];
  expectedRepos?: string[];
  expectedChains?: string[];
  requiredPages?: string[];
  requiredFacts?: string[];
  repository?: string;
  activeFiles?: string[];
  strictLevels?: boolean;
  requireSteps: boolean;
  correct: TriBool;
  baseline: TriBool;
  assisted: TriBool;
  reference: string;
}

interface BenchmarkTaskDraft {
  uid: string;
  spec: T.BenchmarkTaskSpec;
}

const OUTCOME_META = {
  pass: { label: "符合预期", variant: "success" as const },
  uncovered: { label: "场景未覆盖", variant: "warning" as const },
  review: { label: "尚未生效", variant: "warning" as const },
  truncated: { label: "结果被截断", variant: "warning" as const },
  miss: { label: "定位偏差", variant: "destructive" as const },
  evidence: { label: "依据不全", variant: "warning" as const },
  incorrect: { label: "回答有误", variant: "destructive" as const },
  task_failed: { label: "任务未完成", variant: "destructive" as const },
};

const ROUTING_LEVELS = [
  ["domain", "业务域"],
  ["scenario", "场景"],
  ["repo", "仓库"],
  ["coreChain", "核心链路"],
] as const;

const ARM_LABELS: Record<T.BenchmarkArm, string> = {
  "no-kb": "无知识库",
  rag: "RAG",
  "scenario-kb": "场景知识库",
};

const EVAL_SUITE_KIND_LABELS: Record<T.EvalSuiteKind, string> = {
  routing: "路由评测",
  benchmark: "上下文与规划基准",
  both: "路由 + 基准",
};

const EVAL_SUITES_PAGE_SIZE = 20;
const BENCH_HISTORY_PAGE_SIZE = 10;
const BENCH_SUMMARY_SCAN_PAGE_SIZE = 100;
const BENCH_SUMMARY_SCAN_MAX_PAGES = 20;

const EXEC_MODE_OPTIONS: Array<{
  value: T.BenchmarkExecutionMode;
  label: string;
}> = [
  { value: "auto", label: "自动 (auto)" },
  { value: "deterministic-sim", label: "确定性仿真 (deterministic-sim)" },
  { value: "llm", label: "LLM 代理 (llm)" },
];

const RESOLVED_EXEC_MODE_LABELS: Record<
  T.BenchmarkResolvedExecutionMode,
  string
> = {
  "claude-agent-sdk": "LLM 代理",
  "deterministic-sim": "确定性仿真",
};

const STAGE_LABELS: Record<T.BenchmarkStage, string> = {
  understand: "理解",
  route: "路由",
  retrieve: "检索",
  verify: "核验",
  plan: "规划",
  code: "实现",
  test: "测试",
};

const DIVERGENCE_META: Record<
  T.FirstDivergenceKind,
  { label: string; variant: "warning" | "destructive"; hint: string }
> = {
  missing_knowledge: {
    label: "缺资料",
    variant: "warning",
    hint: "补充对应场景约束、事实依据或关联文档后定向复跑。",
  },
  routing_error: {
    label: "路由偏差",
    variant: "destructive",
    hint: "核对业务域映射、场景别名或仓库基线配置。",
  },
  verification_gap: {
    label: "核验缺口",
    variant: "warning",
    hint: "补齐运行时开关、源码证据或核验断言绑定。",
  },
  coding_error: {
    label: "编码失误",
    variant: "destructive",
    hint: "检查代码实现规范、兼容约束及测试用例覆盖。",
  },
};

const ROUTING_LEVEL_FIELDS = [
  ["expectedDomains", "预期业务域", "如 domains/refund.md"],
  ["expectedRepos", "预期仓库", "如 org/payments"],
  ["expectedChains", "预期核心链路", "如 callback-sync"],
] as const;

const TASK_LIST_FIELDS = [
  ["expectedDomains", "预期业务域（逗号分隔）", "domains/refund.md"],
  ["expectedScenarios", "预期场景（逗号分隔）", "scenarios/refund-callback.md"],
  ["expectedRepos", "预期仓库（逗号分隔）", "org/payments-repo"],
  ["expectedChains", "预期核心链路（逗号分隔）", "callback-sync"],
  ["requiredFacts", "必需事实（逗号分隔）", "退款幂等键必须包含商户单号"],
  ["requiredPages", "必需页面（逗号分隔）", "specs/refund-api.md"],
  ["requiredControls", "必需运行时开关（逗号分隔）", "refund.gray.enabled"],
  [
    "requiredEvidenceResources",
    "必需源码证据（逗号分隔）",
    "repo://payments/src/refund.ts#L10-L35",
  ],
  [
    "compatibilityConstraints",
    "兼容与安全约束（逗号分隔）",
    "保持旧版回调签名兼容",
  ],
] as const;

const REVIEW_OPTIONS_CORRECT: Array<{ value: TriBool; label: string }> = [
  { value: "", label: "未记录" },
  { value: "pass", label: "正确" },
  { value: "fail", label: "错误" },
];

const REVIEW_OPTIONS_TASK: Array<{ value: TriBool; label: string }> = [
  { value: "", label: "未记录" },
  { value: "pass", label: "任务通过" },
  { value: "fail", label: "未通过" },
];

const FIELD_CLS =
  "flex min-w-0 flex-col gap-1.5 text-[12.5px] font-medium text-[#474B54]";

const MD_PATH_RE = /(?:[a-zA-Z0-9_-]+:)?[a-zA-Z0-9_./-]+\.md\b/gu;

const errMsg = (err: unknown, fallback: string) =>
  err instanceof Error && err.message.trim() ? err.message : fallback;

const isBenchmarkArm = (value?: string): value is T.BenchmarkArm =>
  value === "no-kb" || value === "rag" || value === "scenario-kb";

const normalizeArm = (value?: string): T.BenchmarkArm | undefined =>
  isBenchmarkArm(value) ? value : undefined;

const isSuiteBackedBenchmark = (
  item?: Pick<T.BenchmarkRunSummary, "suiteId" | "suiteBacked"> | null,
) => Boolean(item?.suiteId || item?.suiteBacked);

const isForbiddenError = (err: unknown) =>
  err instanceof api.ApiClientError && err.status === 403;

const scanBenchmarkSummary = async (
  config: T.ApiConfig,
  kbId: string,
  runId: string,
  isCurrent: () => boolean,
) => {
  let page = 1;
  let totalPages = 1;
  let scannedCount = 0;
  while (page <= Math.min(totalPages, BENCH_SUMMARY_SCAN_MAX_PAGES)) {
    const res = await api.listBenchmarks(config, kbId, {
      page,
      pageSize: BENCH_SUMMARY_SCAN_PAGE_SIZE,
    });
    if (!isCurrent()) return { status: "cancelled" as const };
    const matched = res.items.find((item) => item.id === runId);
    if (matched) return { status: "found" as const, summary: matched };
    scannedCount += res.items.length;
    totalPages = res.pagination.totalPages;
    if (
      !res.pagination.hasNext ||
      page >= totalPages ||
      res.items.length === 0
    ) {
      return { status: "not_found" as const };
    }
    page += 1;
  }
  return { status: "limit_reached" as const, scannedCount };
};

const pct = (n: number | null) =>
  n === null ? "—" : `${(100 * n).toFixed(1)}%`;

const formatMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;

const splitList = (value: string) =>
  value
    .split(/[，,\n]/u)
    .map((s) => s.trim())
    .filter(Boolean);

const joinList = (items?: readonly string[]) => (items ?? []).join(", ");

const optText = (value?: string) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const cleanList = (items?: readonly string[]) => {
  const cleaned = (items ?? []).map((s) => s.trim()).filter(Boolean);
  return cleaned.length ? cleaned : undefined;
};

const cleanOptionalList = (items?: readonly string[]) =>
  items === undefined ? undefined : items.map((s) => s.trim()).filter(Boolean);

const uniqueStrings = (values: ReadonlyArray<string | undefined | null>) => {
  const seen = new Set<string>();
  return values.flatMap((raw) => {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) return [];
    seen.add(trimmed);
    return [trimmed];
  });
};

const bumpVersion = (version: string) => {
  const match = /^(.*?)(\d+)$/u.exec(version.trim());
  return match
    ? `${match[1]}${Number(match[2]) + 1}`
    : `${version.trim() || "sut"}-rerun`;
};

const deltaTone = (delta: number) =>
  delta > 0
    ? "text-[#007A33]"
    : delta < 0
      ? "text-[#B42318]"
      : "text-[#5C626E]";

const formatScoreDelta = (delta: number) =>
  `${delta > 0 ? "+" : ""}${delta.toFixed(1)}`;

const formatPctDelta = (delta: number) =>
  `${delta > 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;

const toTriBool = (v?: boolean): TriBool =>
  v === undefined ? "" : v ? "pass" : "fail";

const fromTriBool = (v: TriBool) => (v ? v === "pass" : undefined);

const yesNoLabel = (v?: boolean) =>
  v === undefined ? "未记录" : v ? "通过" : "未通过";

function parseJsonSafe(
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

const parseCrossKbPath = (raw: string) => {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("://")) return null;
  const idx = trimmed.indexOf(":");
  if (idx <= 0) return null;
  const kbId = trimmed.slice(0, idx).trim();
  const pagePath = normalizeWikiPath(trimmed.slice(idx + 1).trim());
  if (!kbId || !pagePath.endsWith(".md")) return null;
  return { kbId, pagePath };
};

const extractMdPaths = (text?: string) => {
  if (!text) return [];
  const found = text.match(MD_PATH_RE) ?? [];
  return found.filter((p) => !p.includes("://"));
};

const makeDraftUid = () =>
  `case-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function createEmptyRoutingDraft(scenarioPath?: string): RoutingCaseDraft {
  return {
    uid: makeDraftUid(),
    query: "",
    expected: scenarioPath ? [scenarioPath] : [],
    requireSteps: false,
    correct: "",
    baseline: "",
    assisted: "",
    reference: "",
  };
}

function draftsToScenarioCases(
  drafts: readonly RoutingCaseDraft[],
  catalogByPath: ReadonlyMap<string, T.ScenarioReport>,
): T.ScenarioCases {
  return drafts.map((d) => {
    const primary = d.expected[0]
      ? catalogByPath.get(d.expected[0])
      : undefined;
    const stepPages =
      d.requireSteps && primary ? primary.steps.map((s) => s.page) : [];
    const requiredPages = cleanList([...(d.requiredPages ?? []), ...stepPages]);
    const hasObservation = Boolean(d.correct || d.baseline || d.assisted);
    const expectedDomains = cleanOptionalList(d.expectedDomains);
    const expectedRepos = cleanOptionalList(d.expectedRepos);
    const expectedChains = cleanOptionalList(d.expectedChains);
    return {
      query: d.query.trim(),
      expected: cleanList(d.expected) ?? [],
      ...(expectedDomains !== undefined ? { expectedDomains } : {}),
      ...(expectedRepos !== undefined ? { expectedRepos } : {}),
      ...(expectedChains !== undefined ? { expectedChains } : {}),
      ...(requiredPages ? { requiredPages } : {}),
      ...(cleanList(d.requiredFacts)
        ? { requiredFacts: cleanList(d.requiredFacts) }
        : {}),
      ...(optText(d.repository) ? { repository: optText(d.repository) } : {}),
      ...(cleanList(d.activeFiles)
        ? { activeFiles: cleanList(d.activeFiles) }
        : {}),
      ...(d.strictLevels !== undefined ? { strictLevels: d.strictLevels } : {}),
      ...(hasObservation
        ? {
            observation: {
              correct: fromTriBool(d.correct),
              baseline: fromTriBool(d.baseline),
              assisted: fromTriBool(d.assisted),
              reference: d.reference.trim(),
            },
          }
        : {}),
    };
  });
}

function scenarioCasesToDrafts(cases: T.ScenarioCases): RoutingCaseDraft[] {
  return cases.map((c) => ({
    uid: makeDraftUid(),
    query: c.query,
    expected: [...c.expected],
    expectedDomains:
      c.expectedDomains !== undefined ? [...c.expectedDomains] : undefined,
    expectedRepos:
      c.expectedRepos !== undefined ? [...c.expectedRepos] : undefined,
    expectedChains:
      c.expectedChains !== undefined ? [...c.expectedChains] : undefined,
    requiredPages: c.requiredPages ? [...c.requiredPages] : undefined,
    requiredFacts: c.requiredFacts ? [...c.requiredFacts] : undefined,
    repository: c.repository,
    activeFiles: c.activeFiles ? [...c.activeFiles] : undefined,
    strictLevels: c.strictLevels,
    requireSteps: false,
    correct: toTriBool(c.observation?.correct),
    baseline: toTriBool(c.observation?.baseline),
    assisted: toTriBool(c.observation?.assisted),
    reference: c.observation?.reference ?? "",
  }));
}

function buildRoutingSampleCases(
  catalog: readonly T.ScenarioReport[],
): T.ScenarioCases {
  const sample = catalog[0];
  if (!sample)
    return [
      {
        query: "示例业务问题：退款回调幂等校验在哪里实现？",
        expected: [],
        requiredFacts: [],
      },
    ];
  const repos = (sample.repoBaselines ?? [])
    .map((b) => b.repository.trim())
    .filter(Boolean);
  const chains = (sample.chains ?? []).map((c) => c.id);
  return [
    {
      query: sample.aliases[0] ?? sample.title,
      expected: [sample.path],
      expectedDomains: [sample.domainPath],
      ...(repos.length ? { expectedRepos: repos } : {}),
      ...(chains.length ? { expectedChains: chains } : {}),
      ...(sample.steps.length
        ? { requiredPages: sample.steps.map((s) => s.page) }
        : {}),
      requiredFacts: [],
    },
  ];
}

function buildTaskFromScenario(
  sample: T.ScenarioReport,
  index: number,
): T.BenchmarkTaskSpec {
  const repos = (sample.repoBaselines ?? [])
    .map((b) => b.repository.trim())
    .filter(Boolean);
  const firstChain = sample.chains?.[0]?.id;
  const controls = (sample.controls ?? [])
    .map((c) => c.key.trim())
    .filter(Boolean);
  const pages = sample.steps.map((s) => s.page).filter(Boolean);
  return {
    id: `task-${index}`,
    title: sample.title,
    query: sample.aliases[0] ?? sample.title,
    scenario: sample.path,
    ...(firstChain ? { chain: firstChain } : {}),
    ...(repos[0] ? { repository: repos[0] } : {}),
    expectedDomains: [sample.domainPath],
    expectedScenarios: [sample.path],
    ...(repos.length ? { expectedRepos: repos } : {}),
    ...(firstChain ? { expectedChains: [firstChain] } : {}),
    ...(pages.length ? { requiredPages: pages } : {}),
    ...(controls.length ? { requiredControls: controls } : {}),
    requiredFacts: [],
  };
}

function buildInitialBenchmarkTasks(
  catalog: readonly T.ScenarioReport[],
): T.BenchmarkTaskSpec[] {
  const sample = catalog[0];
  if (sample) return [buildTaskFromScenario(sample, 1)];
  return [
    {
      id: "task-1",
      title: "核心交付任务 1",
      query: "",
      expectedScenarios: [],
      requiredFacts: [],
    },
  ];
}

function buildInitialBenchmarkTaskDrafts(
  catalog: readonly T.ScenarioReport[],
): BenchmarkTaskDraft[] {
  return buildInitialBenchmarkTasks(catalog).map((spec) => ({
    uid: makeDraftUid(),
    spec,
  }));
}

function toBenchmarkTaskDrafts(
  tasks: readonly T.BenchmarkTaskSpec[],
): BenchmarkTaskDraft[] {
  return tasks.map((spec) => ({ uid: makeDraftUid(), spec }));
}

function sanitizeBenchmarkTask(task: T.BenchmarkTaskSpec): T.BenchmarkTaskSpec {
  const scenario = optText(task.scenario);
  const prompt = optText(task.prompt);
  const chain = optText(task.chain);
  const environment = optText(task.environment);
  const repository = optText(task.repository);
  const checkCommand = optText(task.checkCommand);
  return {
    id: task.id.trim(),
    title: task.title.trim(),
    query: task.query.trim(),
    ...(prompt ? { prompt } : {}),
    ...(scenario ? { scenario } : {}),
    ...(chain ? { chain } : {}),
    ...(environment ? { environment } : {}),
    ...(repository ? { repository } : {}),
    ...(checkCommand ? { checkCommand } : {}),
    ...(cleanList(task.activeFiles)
      ? { activeFiles: cleanList(task.activeFiles) }
      : {}),
    ...(cleanList(task.expectedDomains)
      ? { expectedDomains: cleanList(task.expectedDomains) }
      : {}),
    ...(cleanList(task.expectedScenarios)
      ? { expectedScenarios: cleanList(task.expectedScenarios) }
      : {}),
    ...(cleanList(task.expectedRepos)
      ? { expectedRepos: cleanList(task.expectedRepos) }
      : {}),
    ...(cleanList(task.expectedChains)
      ? { expectedChains: cleanList(task.expectedChains) }
      : {}),
    ...(cleanList(task.requiredPages)
      ? { requiredPages: cleanList(task.requiredPages) }
      : {}),
    ...(cleanList(task.requiredFacts)
      ? { requiredFacts: cleanList(task.requiredFacts) }
      : {}),
    ...(cleanList(task.requiredControls)
      ? { requiredControls: cleanList(task.requiredControls) }
      : {}),
    ...(cleanList(task.requiredEvidenceResources)
      ? {
          requiredEvidenceResources: cleanList(task.requiredEvidenceResources),
        }
      : {}),
    ...(cleanList(task.compatibilityConstraints)
      ? {
          compatibilityConstraints: cleanList(task.compatibilityConstraints),
        }
      : {}),
    ...(cleanList(task.tags) ? { tags: cleanList(task.tags) } : {}),
  };
}

function parseBenchmarkTasksJson(
  raw: string,
): { ok: true; tasks: T.BenchmarkTaskSpec[] } | { ok: false; error: string } {
  const parsed = parseJsonSafe(raw);
  if (!parsed.ok)
    return { ok: false, error: "任务列表 JSON 格式无效，请检查语法。" };
  const checked = RunBenchmarkInputSchema.shape.tasks.safeParse(parsed.value);
  if (!checked.success)
    return {
      ok: false,
      error:
        "任务列表结构有误，每条任务需包含非空的 id、title 和 query，且至少包含 1 条任务。",
    };
  return { ok: true, tasks: checked.data };
}

function parseRoutingCasesJson(
  raw: string,
): { ok: true; cases: T.ScenarioCases } | { ok: false; error: string } {
  const parsed = parseJsonSafe(raw);
  if (!parsed.ok)
    return { ok: false, error: "用例列表 JSON 格式无效，请检查语法。" };
  const checked = ScenarioCasesSchema.safeParse(parsed.value);
  if (!checked.success)
    return {
      ok: false,
      error:
        "任务格式有误，每条用例需包含非空 query 与 expected 字符串数组，且至少包含 1 条用例。",
    };
  return { ok: true, cases: checked.data };
}

function primaryArmsForTask(
  task: T.BenchmarkTaskResult,
  targetArms: readonly T.BenchmarkArm[],
): T.BenchmarkArmResult[] {
  if (targetArms.includes("scenario-kb")) {
    const scenarioArm = task.arms.find((a) => a.arm === "scenario-kb");
    if (scenarioArm) return [scenarioArm];
  }
  const selected = task.arms.filter((a) => targetArms.includes(a.arm));
  return selected.length ? selected : task.arms;
}

function JsonDownloadButton(p: {
  data: unknown;
  filename: string;
  label: string;
}) {
  const href = useMemo(
    () =>
      `data:application/json;charset=utf-8,${encodeURIComponent(
        JSON.stringify(p.data, null, 2),
      )}`,
    [p.data],
  );
  return (
    <Button
      variant="ghost"
      size="xs"
      render={<a href={href} download={`${p.filename}.json`} />}
    >
      <I.FileDown size={13} aria-hidden />
      <span>{p.label}</span>
    </Button>
  );
}

function CsvInput(p: {
  value?: readonly string[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  preserveEmpty?: boolean;
  onChange: (next: string[] | undefined) => void;
}) {
  const joined = joinList(p.value);
  const [text, setText] = useState(joined);
  const syncedRef = useRef(joined);

  useEffect(() => {
    if (syncedRef.current !== joined) {
      syncedRef.current = joined;
      setText(joined);
    }
  }, [joined]);

  return (
    <Input
      aria-label={p.ariaLabel}
      disabled={p.disabled}
      placeholder={p.placeholder}
      value={text}
      onBlur={() => setText(joined)}
      onValueChange={(v) => {
        setText(v);
        const list = splitList(v);
        const parsed = list.length
          ? list
          : p.preserveEmpty && p.value?.length === 0
            ? []
            : undefined;
        syncedRef.current = joinList(parsed);
        p.onChange(parsed);
      }}
    />
  );
}

function DivergencePill(p: {
  rootCause: T.FirstDivergenceKind;
  showCode?: boolean;
}) {
  const meta = DIVERGENCE_META[p.rootCause];
  return (
    <Badge variant={meta.variant} title={p.rootCause}>
      <span>{meta.label}</span>
      {p.showCode && (
        <span className="font-mono text-[11px]">{p.rootCause}</span>
      )}
    </Badge>
  );
}

function RunSuiteRevisionBadges(p: {
  suiteId?: string | null;
  evaluatedRevisionSha?: string;
  suiteName?: string;
  compact?: boolean;
}) {
  if (!p.suiteId && !p.evaluatedRevisionSha) return null;
  return (
    <>
      {p.suiteId && (
        <Badge
          variant="outline"
          title={
            p.suiteName
              ? `关联评测集：${p.suiteName} (${p.suiteId})`
              : `关联评测集：${p.suiteId}`
          }
          className={cn(
            "border-[#e5e7eb] bg-[#fafbfd] font-mono font-normal text-[#474b54]",
            p.compact ? "px-1.5 py-0 text-[10.5px]" : "text-[11px]",
          )}
        >
          <I.Layers
            size={p.compact ? 10 : 11}
            className="text-[#5e6ad2]"
            aria-hidden
          />
          <span>suite:{middleTruncate(p.suiteId, p.compact ? 10 : 16)}</span>
        </Badge>
      )}
      {p.evaluatedRevisionSha && (
        <Badge
          variant="outline"
          title={`评测修订版本：${p.evaluatedRevisionSha}`}
          className={cn(
            "border-[#e5e7eb] bg-[#fafbfd] font-mono font-normal tabular-nums text-[#474b54]",
            p.compact ? "px-1.5 py-0 text-[10.5px]" : "text-[11px]",
          )}
        >
          <I.GitCommitHorizontal
            size={p.compact ? 10 : 11}
            className="text-[#5c626e]"
            aria-hidden
          />
          <span>rev:{p.evaluatedRevisionSha.slice(0, 8)}</span>
        </Badge>
      )}
    </>
  );
}

function RoutingLevelMatrix(p: { levels: T.RoutingLevels }) {
  return (
    <section
      aria-label="四层路由评分矩阵"
      className="overflow-hidden rounded-[10px] border border-[#E4E6EB] bg-white"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#ECEEF2] bg-[#FAFBFD] px-4 py-2.5">
        <h3 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
          四层路由评分矩阵
        </h3>
        <span className="text-xs text-[#5C626E]">
          独立统计业务域 / 场景 / 仓库 / 核心链路的精确率、召回率与 F1
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">定位层级</TableHead>
            <TableHead className="text-right">样本数</TableHead>
            <TableHead className="text-right">命中 / 召回 / 预期</TableHead>
            <TableHead className="text-right">精确率 (P)</TableHead>
            <TableHead className="text-right">召回率 (R)</TableHead>
            <TableHead className="pr-4 text-right">F1</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ROUTING_LEVELS.map(([k, label]) => {
            const lv = p.levels[k];
            const empty = lv.total === 0;
            return (
              <TableRow key={k} className={empty ? "text-[#666B76]" : ""}>
                <TableCell
                  className={cn(
                    "pl-4 font-medium",
                    empty ? "text-[#5C626E]" : "text-[#0F0F10]",
                  )}
                >
                  {label}
                </TableCell>
                <TableCell className="text-right tabular-nums text-[#474B54]">
                  {lv.total}
                </TableCell>
                <TableCell className="text-right tabular-nums text-[#474B54]">
                  {empty
                    ? "—"
                    : `${lv.hits} / ${lv.retrieved} / ${lv.relevant}`}
                </TableCell>
                <TableCell className="text-right tabular-nums text-[#474B54]">
                  {pct(lv.precision)}
                </TableCell>
                <TableCell className="text-right tabular-nums text-[#474B54]">
                  {pct(lv.recall)}
                </TableCell>
                <TableCell
                  className={cn(
                    "pr-4 text-right tabular-nums",
                    empty
                      ? "font-medium text-[#666B76]"
                      : "font-semibold text-[#0F0F10]",
                  )}
                >
                  {pct(lv.f1)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

function RoutingRunDetail(p: {
  run: T.EvaluationRun;
  previous?: T.EvaluationRun;
  canWrite: boolean;
  replaying: boolean;
  catalogByPath: ReadonlyMap<string, T.ScenarioReport>;
  suiteNameById?: ReadonlyMap<string, string>;
  onReplay: (run: T.EvaluationRun) => void;
  onOpenScenario: (path: string) => void;
  onOpenWiki: (path: string, section?: string) => void;
}) {
  const { run, previous, catalogByPath } = p;
  const { scores } = run;
  const exportTasks = useMemo(() => evaluationTasks(run), [run]);
  const abstentionTotal = scores.abstentionTotal ?? 0;
  const abstentionPassed = scores.abstentionPassed ?? 0;
  const abstentionRate =
    scores.abstentionRate !== undefined
      ? scores.abstentionRate
      : abstentionTotal > 0
        ? abstentionPassed / abstentionTotal
        : null;
  const hasAbstentions = abstentionTotal > 0;

  return (
    <section
      aria-label="四层路由评测结果"
      className="flex min-w-0 flex-col gap-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#ECEEF2] pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[16px] font-semibold tracking-[-0.015em] text-[#0F0F10] wrap-anywhere">
              {run.id ? run.name : "临时四层路由评测"}
            </h2>
            <Badge
              variant={scores.passed === scores.total ? "success" : "warning"}
              className="tabular-nums"
            >
              {scores.passed}/{scores.total} 通过
            </Badge>
            {run.replay && <Badge variant="accent">重放记录</Badge>}
            {!run.id && <Badge variant="secondary">未保存</Badge>}
            <RunSuiteRevisionBadges
              suiteId={run.suiteId}
              evaluatedRevisionSha={run.evaluatedRevisionSha}
              suiteName={
                run.suiteId ? p.suiteNameById?.get(run.suiteId) : undefined
              }
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#5C626E] tabular-nums">
            <time dateTime={run.createdAt}>
              {new Date(run.createdAt).toLocaleString("zh-CN")}
            </time>
            <span>执行人 {run.actor}</span>
            <span title={run.revision} className="font-mono">
              版本 {run.revision.slice(0, 8)}
            </span>
            <span>单次预算 {formatTokenCount(run.maxTokens)} tokens</span>
            {run.id && (
              <span
                title={run.id}
                className="font-mono text-[11px] text-[#666B76]"
              >
                #{middleTruncate(run.id, 24)}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {p.canWrite && run.id && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={p.replaying}
              className="min-w-[104px] justify-center"
              data-agent-confirm="重放该四层路由评测并保存新记录"
              onClick={() => p.onReplay(run)}
            >
              {p.replaying ? (
                <I.Loader2 size={14} className="animate-spin" aria-hidden />
              ) : (
                <I.RotateCcw size={14} aria-hidden />
              )}
              <span>{p.replaying ? "重放中…" : "重放评测"}</span>
            </Button>
          )}
          <JsonDownloadButton
            data={exportTasks}
            filename={`routing-tasks-${(run.id ?? "draft").slice(0, 8)}`}
            label="导出任务"
          />
          <JsonDownloadButton
            data={run}
            filename={`routing-eval-${(run.id ?? "draft").slice(0, 8)}`}
            label="导出结果"
          />
        </div>
      </div>

      {previous && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF] px-3.5 py-2.5 text-xs text-[#1D63DF]"
        >
          <I.GitBranch size={14} className="shrink-0" aria-hidden />
          <span className="tabular-nums">
            重放对照：上次通过 {previous.scores.passed}/{previous.scores.total}
            ，本次通过 {scores.passed}/{scores.total}
            。重放仅重跑检索和证据核验，不沿用旧的人工判定与任务成果。
          </span>
        </div>
      )}

      <div
        className={cn(
          "grid grid-cols-2 gap-2.5",
          hasAbstentions ? "lg:grid-cols-5" : "lg:grid-cols-4",
        )}
      >
        <div className="rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3.5 py-3">
          <div className="text-[11.5px] font-medium text-[#5C626E]">
            {hasAbstentions ? "正向场景覆盖 / 可用" : "场景覆盖率 / 可用覆盖"}
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums text-[#0F0F10]">
            {pct(scores.coverage)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-[#666B76]">
            {hasAbstentions ? "正向可用" : "可用"} {pct(scores.readyCoverage)} (
            {scores.ready}/{scores.positive})
          </div>
        </div>
        <div className="rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3.5 py-3">
          <div className="text-[11.5px] font-medium text-[#5C626E]">
            场景定位 F1
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums text-[#0F0F10]">
            {pct(scores.f1)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-[#666B76]">
            P {pct(scores.precision)} · R {pct(scores.recall)}
          </div>
        </div>
        {hasAbstentions && (
          <div className="rounded-[8px] border border-[#e5e7eb] bg-[#fafbfd] px-3.5 py-3">
            <div className="text-[11.5px] font-medium text-[#5c626e]">
              拒答准确度
            </div>
            <div className="mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums text-[#0d0f14]">
              {pct(abstentionRate)}
            </div>
            <div className="mt-0.5 text-[11.5px] tabular-nums text-[#666b76]">
              {abstentionPassed} / {abstentionTotal} 负例正确拒答
            </div>
          </div>
        )}
        <div className="rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3.5 py-3">
          <div className="text-[11.5px] font-medium text-[#5C626E]">
            必需事实命中率
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums text-[#0F0F10]">
            {pct(scores.factCoverage)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-[#666B76]">
            命中 {scores.matchedFacts} / {scores.requiredFacts}
          </div>
        </div>
        <div className="rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3.5 py-3">
          <div className="text-[11.5px] font-medium text-[#5C626E]">
            总 Token 消耗
          </div>
          <div className="mt-1 font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums text-[#0F0F10]">
            {formatTokenCount(scores.tokens)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-[#666B76]">
            单次预算 {formatTokenCount(run.maxTokens)}
          </div>
        </div>
      </div>

      {(scores.assessed > 0 || scores.paired > 0) && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-4 py-2.5 text-xs tabular-nums text-[#474B54]">
          <span>
            回答正确率（{scores.assessed} 次判定）：
            <strong className="ml-1 font-semibold text-[#0F0F10]">
              {pct(scores.answerAccuracy)}
            </strong>
          </span>
          <span>
            任务成功率（{scores.paired} 对）：
            <strong className="ml-1 font-semibold text-[#0F0F10]">
              {scores.paired
                ? `${pct(scores.baselineSuccess)} → ${pct(scores.assistedSuccess)}`
                : "—"}
            </strong>
          </span>
        </div>
      )}

      {scores.levels && <RoutingLevelMatrix levels={scores.levels} />}

      <p className="m-0 text-xs leading-5 text-[#5C626E]">
        {hasAbstentions
          ? "正向覆盖率与定位 F1 仅统计正向用例，负例拒答准确度独立计分，不与未覆盖正向场景混淆；未覆盖和待复核的任务不计入定位精度；无对应真值或实测记录时显示「—」。"
          : "未覆盖和待复核的任务不计入定位精度；无对应真值或实测记录时显示「—」。"}
      </p>

      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            用例路由明细（{run.cases.length}）
          </h3>
        </div>

        <div className="divide-y divide-[#ECEEF2] overflow-hidden rounded-[10px] border border-[#E4E6EB] bg-white">
          {run.cases.map((c, idx) => {
            const om = OUTCOME_META[c.outcome];
            const levelBadges = ROUTING_LEVELS.flatMap(([k, label]) => {
              const pass = c.levelPass?.[k];
              return pass === undefined ? [] : [[k, label, pass] as const];
            });
            const extraLevels = (
              [
                ["业务域", c.expectedDomains, c.actualDomains],
                ["仓库", c.expectedRepos, c.actualRepos],
                ["核心链路", c.expectedChains, c.actualChains],
              ] as const
            ).filter(([, exp]) => exp !== undefined);
            const scenarioTargets = uniqueStrings([...c.expected, ...c.actual]);
            const docTargets = uniqueStrings([
              ...c.retrievedPages,
              ...c.missingPages,
              ...(c.requiredPages ?? []),
            ]);

            return (
              <article
                key={`${idx}-${c.query}`}
                className="flex flex-col gap-2.5 p-4 text-[13px] transition-colors duration-150 hover:bg-[#FAFBFD]/60"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="font-mono text-xs tabular-nums text-[#666B76]">
                      #{idx + 1}
                    </span>
                    <strong className="min-w-0 flex-1 font-semibold text-[#0F0F10] wrap-anywhere">
                      {c.query}
                    </strong>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-xs tabular-nums text-[#5C626E]">
                      {formatTokenCount(c.tokens)} tok
                    </span>
                    {c.strictLevels && (
                      <Badge
                        variant="outline"
                        className="border-[#E4E6EB] bg-[#FAFBFD] text-[11px] font-normal text-[#474B54]"
                      >
                        严格 4 层匹配
                      </Badge>
                    )}
                    {c.expected.length === 0 && (
                      <Badge variant="secondary">拒答负例</Badge>
                    )}
                    <Badge variant={om.variant}>{om.label}</Badge>
                  </div>
                </div>

                {levelBadges.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {levelBadges.map(([k, label, pass]) => (
                      <Badge key={k} variant={pass ? "success" : "warning"}>
                        {label} {pass ? "✓" : "✗"}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2 rounded-[8px] border border-[#ECEEF2] bg-[#FAFBFD] px-3 py-2 text-xs md:grid-cols-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-[#474B54]">
                      预期场景：
                    </span>
                    {c.expected.length ? (
                      c.expected.map((path) => (
                        <Badge
                          key={path}
                          variant="outline"
                          title={path}
                          className="max-w-full"
                        >
                          <span className="truncate">
                            {catalogByPath.get(path)?.title ??
                              middleTruncate(path, 34)}
                          </span>
                        </Badge>
                      ))
                    ) : (
                      <span className="text-[#666B76]">不应命中</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-[#474B54]">
                      实际命中：
                    </span>
                    {c.actual.length ? (
                      c.actual.map((path) => (
                        <Badge
                          key={path}
                          variant={
                            c.expected.includes(path) ? "success" : "warning"
                          }
                          title={path}
                          className="max-w-full"
                        >
                          <span className="truncate">
                            {catalogByPath.get(path)?.title ??
                              middleTruncate(path, 34)}
                          </span>
                        </Badge>
                      ))
                    ) : (
                      <span className="text-[#666B76]">无命中</span>
                    )}
                  </div>
                </div>

                {extraLevels.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-[8px] border border-[#ECEEF2] bg-[#FAFBFD] px-3 py-2 text-xs">
                    {extraLevels.map(([label, exp, act]) => (
                      <div
                        key={label}
                        className="flex flex-wrap items-center gap-x-3 gap-y-0.5 wrap-anywhere"
                      >
                        <span className="font-medium text-[#474B54]">
                          {label}
                        </span>
                        <span className="text-[#5C626E]">
                          预期：{exp?.length ? exp.join("、") : "无"}
                        </span>
                        <span className="text-[#5C626E]">
                          实际：{act?.length ? act.join("、") : "无"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {(c.missing.length > 0 || c.unavailable.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#9A4A00] wrap-anywhere">
                    {c.missing.length > 0 && (
                      <span>缺失场景：{c.missing.join("、")}</span>
                    )}
                    {c.unavailable.length > 0 && (
                      <span>尚未生效：{c.unavailable.join("、")}</span>
                    )}
                  </div>
                )}

                {(c.missingPages.length > 0 || c.missingFacts.length > 0) && (
                  <p className="m-0 rounded-[8px] border border-[#FCD99B] bg-[#FFF7E6] px-3 py-1.5 text-xs text-[#9A4A00] wrap-anywhere">
                    未命中依据：
                    {[...c.missingPages, ...c.missingFacts].join("、")}
                  </p>
                )}

                {(scenarioTargets.length > 0 || docTargets.length > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {scenarioTargets.map((path) => {
                      const title = catalogByPath.get(path)?.title;
                      return (
                        <Button
                          key={`sc:${path}`}
                          type="button"
                          variant="outline"
                          size="xs"
                          title={path}
                          onClick={() => p.onOpenScenario(path)}
                        >
                          <I.Compass size={12} aria-hidden />
                          <span>
                            打开场景 ·{" "}
                            {title
                              ? middleTruncate(title, 22)
                              : middleTruncate(path, 26)}
                          </span>
                        </Button>
                      );
                    })}
                    {docTargets.map((pagePath) => (
                      <Button
                        key={`doc:${pagePath}`}
                        type="button"
                        variant="ghost"
                        size="xs"
                        title={pagePath}
                        onClick={() => p.onOpenWiki(pagePath)}
                      >
                        <I.FileText size={12} aria-hidden />
                        <span>打开文档 · {middleTruncate(pagePath, 26)}</span>
                      </Button>
                    ))}
                  </div>
                )}

                {(c.retrievedPages.length > 0 ||
                  (c.requiredFacts?.length ?? 0) > 0) && (
                  <Collapsible>
                    <CollapsibleTrigger>
                      <I.FileSearch size={13} aria-hidden />
                      <span className="tabular-nums">
                        核对证据 · {c.retrievedPages.length} 篇文档 ·{" "}
                        {formatTokenCount(c.tokens)} tokens
                      </span>
                    </CollapsibleTrigger>
                    <CollapsiblePanel>
                      <div className="space-y-1.5 text-xs text-[#474B54] wrap-anywhere">
                        {c.retrievedPages.map((path) => (
                          <div
                            key={path}
                            className="flex flex-wrap items-center justify-between gap-2"
                          >
                            <span title={path}>
                              已读取 ·{" "}
                              {catalogByPath.get(path)?.title ??
                                middleTruncate(path, 48)}
                            </span>
                            <Button
                              type="button"
                              variant="link"
                              size="xs"
                              className="h-auto p-0"
                              title={path}
                              onClick={() => p.onOpenWiki(path)}
                            >
                              打开文档
                            </Button>
                          </div>
                        ))}
                        {c.requiredFacts?.map((fact, fi) => {
                          const missed = c.missingFacts.includes(fact);
                          return (
                            <div
                              key={`${fi}-${fact}`}
                              className="flex items-start gap-1.5"
                            >
                              <Badge variant={missed ? "warning" : "success"}>
                                {missed ? "缺少" : "已包含"}
                              </Badge>
                              <span>{fact}</span>
                            </div>
                          );
                        })}
                      </div>
                    </CollapsiblePanel>
                  </Collapsible>
                )}

                {c.observation && (
                  <p className="m-0 text-xs text-[#5C626E] wrap-anywhere">
                    人工判定：{c.observation.reference} · 无知识库{" "}
                    {yesNoLabel(c.observation.baseline)} · 接入后{" "}
                    {yesNoLabel(c.observation.assisted)} · 回答{" "}
                    {yesNoLabel(c.observation.correct)}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function BenchmarkTaskEditor(p: {
  catalog: readonly T.ScenarioReport[];
  tasks: BenchmarkTaskDraft[];
  jsonMode: boolean;
  jsonText: string;
  busy: boolean;
  onTasksChange: (tasks: BenchmarkTaskDraft[]) => void;
  onJsonTextChange: (value: string) => void;
  onToggleMode: (toJson: boolean) => void;
  onImportFile: (file: File) => void;
  onAppendScenarioTask: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  const updateTask = (uid: string, patch: Partial<T.BenchmarkTaskSpec>) => {
    p.onTasksChange(
      p.tasks.map((item) =>
        item.uid === uid ? { ...item, spec: { ...item.spec, ...patch } } : item,
      ),
    );
  };

  const fillFromScenario = (uid: string, idx: number, path: string) => {
    const sc = p.catalog.find((c) => c.path === path);
    if (!sc) return;
    const base = buildTaskFromScenario(sc, idx + 1);
    const cur = p.tasks.find((item) => item.uid === uid)?.spec;
    if (!cur) return;
    updateTask(uid, {
      scenario: sc.path,
      title: cur.title.trim() ? cur.title : base.title,
      query: cur.query.trim() ? cur.query : base.query,
      chain: base.chain,
      repository: base.repository,
      expectedDomains: base.expectedDomains,
      expectedScenarios: base.expectedScenarios,
      expectedRepos: base.expectedRepos,
      expectedChains: base.expectedChains,
      requiredPages: base.requiredPages,
      requiredControls: base.requiredControls,
    });
  };

  const scenarioOptions = useMemo(
    () => [
      { value: "", label: "不指定场景" },
      ...p.catalog.map((c) => ({
        value: c.path,
        label: `${c.domain} / ${c.title}`,
      })),
    ],
    [p.catalog],
  );

  const sanitizedForDownload = useMemo(
    () => p.tasks.map((item) => sanitizeBenchmarkTask(item.spec)),
    [p.tasks],
  );

  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold text-[#0F0F10]">
          对照任务集
        </span>
        <div className="inline-flex rounded-[7px] border border-[#E4E6EB] bg-white p-0.5">
          <Button
            type="button"
            variant={!p.jsonMode ? "secondary" : "ghost"}
            size="xs"
            disabled={p.busy}
            onClick={() => p.onToggleMode(false)}
          >
            结构化编辑 ({p.tasks.length})
          </Button>
          <Button
            type="button"
            variant={p.jsonMode ? "secondary" : "ghost"}
            size="xs"
            disabled={p.busy}
            onClick={() => p.onToggleMode(true)}
          >
            JSON 编辑
          </Button>
        </div>

        <input
          ref={fileRef}
          type="file"
          aria-label="导入基准任务 JSON 文件"
          className="hidden"
          disabled={p.busy}
          accept=".json,application/json"
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            if (chosen) p.onImportFile(chosen);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="ml-auto"
          disabled={p.busy}
          onClick={() => fileRef.current?.click()}
        >
          <I.FileUp size={13} aria-hidden />
          <span>导入 JSON</span>
        </Button>
        <JsonDownloadButton
          data={sanitizedForDownload}
          filename="benchmark-tasks"
          label="下载样例"
        />
      </div>

      {p.jsonMode ? (
        <div className="flex flex-col gap-1.5">
          <Textarea
            aria-label="基准任务 JSON"
            rows={11}
            className="font-mono text-xs leading-5"
            disabled={p.busy}
            value={p.jsonText}
            onValueChange={p.onJsonTextChange}
            placeholder='[{"id":"task-1","title":"退款回调","query":"...","expectedScenarios":["..."]}]'
          />
          <p className="m-0 text-xs text-[#5C626E]">
            提交 BenchmarkTaskSpec[] JSON 数组；支持 expectedDomains /
            expectedScenarios / expectedRepos / expectedChains / requiredFacts /
            requiredControls / requiredEvidenceResources /
            compatibilityConstraints。
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {p.tasks.map((item, idx) => {
            const task = item.spec;
            const matchedScenario = p.catalog.find(
              (c) => c.path === task.scenario,
            );
            const chainHint = matchedScenario?.chains?.length
              ? `如 ${matchedScenario.chains.map((c) => c.id).join(" / ")}`
              : "如 callback-sync";
            const advancedCount = [
              task.expectedDomains?.length,
              task.expectedScenarios?.length,
              task.expectedRepos?.length,
              task.expectedChains?.length,
              task.requiredPages?.length,
              task.requiredFacts?.length,
              task.requiredControls?.length,
              task.requiredEvidenceResources?.length,
              task.compatibilityConstraints?.length,
              task.prompt?.trim(),
              task.checkCommand?.trim(),
            ].filter(Boolean).length;

            return (
              <div
                key={item.uid}
                className="flex flex-col gap-3 rounded-[8px] border border-[#E4E6EB] bg-white p-3.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="tabular-nums">
                    任务 {idx + 1}
                  </Badge>
                  {matchedScenario && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={p.busy}
                      onClick={() =>
                        fillFromScenario(item.uid, idx, matchedScenario.path)
                      }
                    >
                      从所选场景填充真值
                    </Button>
                  )}
                  {p.tasks.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="ml-auto text-[#5C626E] hover:text-[#B42318]"
                      disabled={p.busy}
                      aria-label={`删除任务 ${idx + 1}`}
                      onClick={() =>
                        p.onTasksChange(
                          p.tasks.filter((row) => row.uid !== item.uid),
                        )
                      }
                    >
                      <I.Trash2 size={13} aria-hidden />
                      <span>删除</span>
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-[0.7fr_1.1fr_1.6fr]">
                  <label className={FIELD_CLS}>
                    任务 ID
                    <Input
                      aria-label={`任务 ${idx + 1} ID`}
                      disabled={p.busy}
                      value={task.id}
                      placeholder="task-1"
                      onValueChange={(v) => updateTask(item.uid, { id: v })}
                    />
                  </label>
                  <label className={FIELD_CLS}>
                    任务标题
                    <Input
                      aria-label={`任务 ${idx + 1} 标题`}
                      disabled={p.busy}
                      value={task.title}
                      placeholder="输入任务简称"
                      onValueChange={(v) => updateTask(item.uid, { title: v })}
                    />
                  </label>
                  <label className={FIELD_CLS}>
                    任务查询 (query)
                    <Input
                      aria-label={`任务 ${idx + 1} 查询`}
                      disabled={p.busy}
                      value={task.query}
                      placeholder="描述工程交付需求或问题"
                      onValueChange={(v) => updateTask(item.uid, { query: v })}
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <div className={FIELD_CLS}>
                    <span>关联场景</span>
                    <Select<string>
                      items={scenarioOptions}
                      value={task.scenario ?? ""}
                      disabled={p.busy}
                      onValueChange={(v) => {
                        if (v !== null)
                          updateTask(item.uid, { scenario: v || undefined });
                      }}
                    >
                      <SelectTrigger
                        aria-label={`任务 ${idx + 1} 关联场景`}
                        className="h-8 w-full bg-white text-xs"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {scenarioOptions.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <label className={FIELD_CLS}>
                    目标链路 (chain)
                    <Input
                      aria-label={`任务 ${idx + 1} 目标链路`}
                      disabled={p.busy}
                      value={task.chain ?? ""}
                      placeholder={chainHint}
                      onValueChange={(v) =>
                        updateTask(item.uid, { chain: v || undefined })
                      }
                    />
                  </label>
                  <label className={FIELD_CLS}>
                    生效环境
                    <Input
                      aria-label={`任务 ${idx + 1} 生效环境`}
                      disabled={p.busy}
                      value={task.environment ?? ""}
                      placeholder="如 prod-east"
                      onValueChange={(v) =>
                        updateTask(item.uid, { environment: v || undefined })
                      }
                    />
                  </label>
                  <label className={FIELD_CLS}>
                    目标仓库
                    <Input
                      aria-label={`任务 ${idx + 1} 目标仓库`}
                      disabled={p.busy}
                      value={task.repository ?? ""}
                      placeholder="如 org/service"
                      onValueChange={(v) =>
                        updateTask(item.uid, { repository: v || undefined })
                      }
                    />
                  </label>
                </div>

                <Collapsible>
                  <CollapsibleTrigger>
                    <I.SlidersHorizontal size={12} aria-hidden />
                    <span>
                      任务 {idx + 1} 预期定位与核验约束（选填
                      {advancedCount ? ` · 已填 ${advancedCount} 项` : ""}）
                    </span>
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    <div className="flex flex-col gap-3 py-1">
                      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                        {TASK_LIST_FIELDS.map(([key, label, placeholder]) => (
                          <label key={key} className={FIELD_CLS}>
                            {label}
                            <CsvInput
                              ariaLabel={`任务 ${idx + 1} ${label}`}
                              disabled={p.busy}
                              value={task[key]}
                              placeholder={placeholder}
                              onChange={(next) =>
                                updateTask(item.uid, { [key]: next })
                              }
                            />
                          </label>
                        ))}
                        <label className={FIELD_CLS}>
                          校验命令 (checkCommand)
                          <Input
                            aria-label={`任务 ${idx + 1} 校验命令`}
                            disabled={p.busy}
                            value={task.checkCommand ?? ""}
                            placeholder="bun test tests/refund.test.ts"
                            onValueChange={(v) =>
                              updateTask(item.uid, {
                                checkCommand: v || undefined,
                              })
                            }
                          />
                        </label>
                      </div>
                      <label className={FIELD_CLS}>
                        补充执行指令 (prompt)
                        <Textarea
                          aria-label={`任务 ${idx + 1} 补充执行指令`}
                          rows={2}
                          disabled={p.busy}
                          value={task.prompt ?? ""}
                          placeholder="选填：提供额外验收标准或上下文说明"
                          onValueChange={(v) =>
                            updateTask(item.uid, { prompt: v || undefined })
                          }
                        />
                      </label>
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              </div>
            );
          })}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={p.busy}
              onClick={() =>
                p.onTasksChange([
                  ...p.tasks,
                  {
                    uid: makeDraftUid(),
                    spec: {
                      id: `task-${p.tasks.length + 1}`,
                      title: `交付任务 ${p.tasks.length + 1}`,
                      query: "",
                      expectedScenarios: [],
                      requiredFacts: [],
                    },
                  },
                ])
              }
            >
              <I.Plus size={13} aria-hidden />
              <span>添加任务</span>
            </Button>
            {p.catalog.length > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={p.busy}
                onClick={p.onAppendScenarioTask}
              >
                从场景目录追加样例
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function BenchmarkArmTraceCard(p: {
  armResult: T.BenchmarkArmResult;
  parentArmResult?: T.BenchmarkArmResult;
  primaryScenario?: string;
  primaryDoc?: string;
  onOpenScenario: (path: string) => void;
  onOpenWiki: (path: string, section?: string) => void;
  catalogByPath: ReadonlyMap<string, T.ScenarioReport>;
}) {
  const { armResult, parentArmResult, catalogByPath } = p;
  const fd = armResult.firstDivergence;
  const overallDelta = parentArmResult
    ? armResult.dimensions.overall - parentArmResult.dimensions.overall
    : undefined;
  const stageStatus = useMemo(() => {
    const map = new Map<T.BenchmarkStage, "ok" | "fail" | "divergence">();
    for (const ev of armResult.trace) {
      if (fd && fd.stepIndex === ev.stepIndex) map.set(ev.stage, "divergence");
      else if (!ev.ok && map.get(ev.stage) !== "divergence")
        map.set(ev.stage, "fail");
      else if (!map.has(ev.stage)) map.set(ev.stage, "ok");
    }
    return map;
  }, [armResult.trace, fd]);

  const renderInlinePathActions = (text?: string) => {
    const paths = uniqueStrings(extractMdPaths(text));
    if (!paths.length) return null;
    return (
      <div className="mt-1 flex flex-wrap gap-1">
        {paths.map((path) => {
          const isScenario =
            catalogByPath.has(path) || path.startsWith("scenarios/");
          return (
            <Button
              key={path}
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 text-[11px]"
              title={path}
              onClick={() =>
                isScenario ? p.onOpenScenario(path) : p.onOpenWiki(path)
              }
            >
              {isScenario ? "打开场景" : "打开文档"} ·{" "}
              {middleTruncate(path, 28)}
            </Button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[10px] border border-[#E4E6EB] bg-white p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
          {ARM_LABELS[armResult.arm]}
        </span>
        <Badge variant={armResult.passed ? "success" : "destructive"}>
          {armResult.passed ? "通过" : "未通过"}
        </Badge>
        {parentArmResult && parentArmResult.passed !== armResult.passed && (
          <Badge variant={armResult.passed ? "success" : "warning"}>
            {parentArmResult.passed ? "通过 → 未通过" : "未通过 → 通过"}
          </Badge>
        )}
        <span className="font-mono text-xs font-semibold tabular-nums text-[#0F0F10]">
          综合 {armResult.dimensions.overall}
          {overallDelta !== undefined && overallDelta !== 0 && (
            <span className={`ml-1 ${deltaTone(overallDelta)}`}>
              ({formatScoreDelta(overallDelta)})
            </span>
          )}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[#5C626E]">
          <span>功能 {armResult.dimensions.functional}</span>
          <span>实现 {armResult.dimensions.implementation}</span>
          <span>兼容安全 {armResult.dimensions.compatibilitySafety}</span>
          <span>工程 {armResult.dimensions.engineeringQuality}</span>
          <span>{formatTokenCount(armResult.tokens)} tok</span>
          <span>{formatMs(armResult.latencyMs)}</span>
        </div>
      </div>

      <div
        aria-label={`${ARM_LABELS[armResult.arm]} 7 阶段概览`}
        className="grid grid-cols-7 gap-1 max-[640px]:grid-cols-4"
      >
        {BENCHMARK_STAGES.map((stage, i) => {
          const st = stageStatus.get(stage);
          return (
            <div
              key={stage}
              className={cn(
                "flex flex-col items-center justify-center rounded-[6px] border px-1 py-1 text-center text-[11px] leading-tight",
                st === "divergence"
                  ? "border-[#FCD99B] bg-[#FFF7E6] font-semibold text-[#9A4A00]"
                  : st === "fail"
                    ? "border-[#FECDCA] bg-[#FEF3F2] font-medium text-[#B42318]"
                    : st === "ok"
                      ? "border-[#A7F3C4] bg-[#ECFDF3] text-[#007A33]"
                      : "border-[#ECEEF2] bg-[#FAFBFD] text-[#666B76]",
              )}
            >
              <span className="font-mono text-[10px] tabular-nums">
                {i + 1}.{stage}
              </span>
              <span>{STAGE_LABELS[stage]}</span>
            </div>
          );
        })}
      </div>

      {fd && (
        <div
          className={cn(
            "flex flex-col gap-2 rounded-[8px] border px-3 py-2.5 text-xs",
            DIVERGENCE_META[fd.rootCause].variant === "destructive"
              ? "border-[#FECDCA] bg-[#FEF3F2]"
              : "border-[#FCD99B] bg-[#FFF7E6]",
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            <I.AlertTriangle
              size={14}
              className={cn(
                "shrink-0",
                DIVERGENCE_META[fd.rootCause].variant === "destructive"
                  ? "text-[#B42318]"
                  : "text-[#9A4A00]",
              )}
              aria-hidden
            />
            <span className="font-semibold tabular-nums text-[#0F0F10]">
              首次分叉 · 第 {fd.stepIndex + 1} 步 · {STAGE_LABELS[fd.stage]} (
              {fd.stage})
            </span>
            <DivergencePill rootCause={fd.rootCause} showCode />
          </div>
          <p className="m-0 leading-5 text-[#0F0F10] wrap-anywhere">
            {fd.explanation}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#474B54]">
            <span>建议：{DIVERGENCE_META[fd.rootCause].hint}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {p.primaryScenario && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  title={p.primaryScenario}
                  onClick={() => p.onOpenScenario(p.primaryScenario!)}
                >
                  <I.Compass size={12} aria-hidden />
                  <span>前往修复场景</span>
                </Button>
              )}
              {p.primaryDoc && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  title={p.primaryDoc}
                  onClick={() => p.onOpenWiki(p.primaryDoc!)}
                >
                  <I.FileText size={12} aria-hidden />
                  <span>打开关联文档</span>
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      <ol className="relative m-0 list-none space-y-2 border-l border-[#E4E6EB] pl-4">
        {armResult.trace.map((ev) => {
          const isDivergence = fd?.stepIndex === ev.stepIndex;
          return (
            <li
              key={`${ev.stepIndex}-${ev.stage}`}
              className={cn(
                "relative rounded-[8px] border px-3 py-2 text-xs",
                isDivergence
                  ? "border-[#FCD99B] bg-[#FFF7E6]"
                  : ev.ok
                    ? "border-[#ECEEF2] bg-[#FAFBFD]"
                    : "border-[#FECDCA] bg-[#FEF3F2]",
              )}
            >
              <span
                className="absolute top-2.5 -left-[25px] flex size-4 items-center justify-center rounded-full bg-white"
                aria-hidden="true"
              >
                {ev.ok ? (
                  <I.CheckCircle2 size={14} className="text-[#007A33]" />
                ) : (
                  <I.XCircle size={14} className="text-[#D92D20]" />
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] tabular-nums text-[#5C626E]">
                  #{ev.stepIndex + 1}
                </span>
                <Badge variant={ev.ok ? "outline" : "destructive"}>
                  {STAGE_LABELS[ev.stage]} · {ev.stage}
                </Badge>
                {isDivergence && fd && (
                  <DivergencePill rootCause={fd.rootCause} />
                )}
                {ev.tokens !== undefined && (
                  <span className="ml-auto font-mono text-[11px] tabular-nums text-[#5C626E]">
                    {formatTokenCount(ev.tokens)} tok
                  </span>
                )}
              </div>
              <p className="m-0 mt-1 leading-5 text-[#0F0F10] wrap-anywhere">
                {ev.summary}
              </p>
              {(ev.expected || ev.actual) && (
                <div className="mt-1.5 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                  {ev.expected && (
                    <div className="rounded-[6px] border border-[#E4E6EB] bg-white px-2.5 py-1.5 text-[#474B54] wrap-anywhere">
                      <div>
                        <span className="font-medium text-[#0F0F10]">
                          预期：
                        </span>
                        <span className="font-mono">{ev.expected}</span>
                      </div>
                      {renderInlinePathActions(ev.expected)}
                    </div>
                  )}
                  {ev.actual && (
                    <div className="rounded-[6px] border border-[#E4E6EB] bg-white px-2.5 py-1.5 text-[#474B54] wrap-anywhere">
                      <div>
                        <span className="font-medium text-[#0F0F10]">
                          实际：
                        </span>
                        <span className="font-mono">{ev.actual}</span>
                      </div>
                      {renderInlinePathActions(ev.actual)}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function BenchmarkDetailSection(p: {
  run: T.BenchmarkRun;
  saved: boolean;
  canWrite: boolean;
  parentRun?: T.BenchmarkRun;
  selectedTaskId?: string;
  selectedArm?: T.BenchmarkArm;
  busy: boolean;
  catalogByPath: ReadonlyMap<string, T.ScenarioReport>;
  suiteNameById?: ReadonlyMap<string, string>;
  onSelectParent: (runId: string) => void;
  onSelectTask: (taskId?: string, arm?: T.BenchmarkArm) => void;
  onSelectArm: (arm?: T.BenchmarkArm) => void;
  onRerun: (input: T.RerunBenchmarkInput) => void;
  onOpenScenario: (path: string) => void;
  onOpenWiki: (path: string, section?: string) => void;
}) {
  const { run, parentRun, catalogByPath } = p;
  const matchedParent =
    parentRun && run.parentRunId && parentRun.id === run.parentRunId
      ? parentRun
      : undefined;

  const [rerunOpen, setRerunOpen] = useState(false);
  const [rerunRootCauses, setRerunRootCauses] = useState<
    T.FirstDivergenceKind[]
  >([]);
  const [rerunTaskIds, setRerunTaskIds] = useState<string[]>([]);
  const [rerunSutVersion, setRerunSutVersion] = useState(() =>
    bumpVersion(run.sutVersion),
  );
  const [rerunEvalVersion, setRerunEvalVersion] = useState(
    run.evaluatorVersion,
  );
  const [rerunName, setRerunName] = useState("");
  const [rerunArms, setRerunArms] = useState<T.BenchmarkArm[]>(run.arms);
  const [rerunError, setRerunError] = useState("");
  const [matrixFilter, setMatrixFilter] = useState<TaskMatrixFilter>("all");

  const failedTasks = useMemo(
    () =>
      run.tasks.filter((t) =>
        primaryArmsForTask(t, rerunArms).some((a) => !a.passed),
      ),
    [run.tasks, rerunArms],
  );

  const divergenceTaskCounts = useMemo(
    () =>
      Object.fromEntries(
        FIRST_DIVERGENCE_KINDS.map((kind) => [
          kind,
          run.tasks.filter((t) =>
            primaryArmsForTask(t, rerunArms).some(
              (a) => a.firstDivergence?.rootCause === kind,
            ),
          ).length,
        ]),
      ) as Record<T.FirstDivergenceKind, number>,
    [run.tasks, rerunArms],
  );

  const hasExplicitRerunFilter =
    rerunRootCauses.length > 0 || rerunTaskIds.length > 0;

  const previewAffectedCount = useMemo(() => {
    return run.tasks.filter((t) => {
      const byMissingArm = rerunArms.some(
        (arm) => !t.arms.some((a) => a.arm === arm),
      );
      if (byMissingArm) return true;
      if (!hasExplicitRerunFilter)
        return primaryArmsForTask(t, rerunArms).some((a) => !a.passed);
      if (rerunTaskIds.includes(t.taskId)) return true;
      return (
        rerunRootCauses.length > 0 &&
        primaryArmsForTask(t, rerunArms).some(
          (a) =>
            a.firstDivergence !== undefined &&
            rerunRootCauses.includes(a.firstDivergence.rootCause),
        )
      );
    }).length;
  }, [
    run.tasks,
    rerunArms,
    rerunRootCauses,
    rerunTaskIds,
    hasExplicitRerunFilter,
  ]);

  const armSummariesWithDeltas = useMemo(
    () =>
      run.armSummaries.map((summary) => {
        const prevArm = matchedParent?.armSummaries.find(
          (a) => a.arm === summary.arm,
        );
        const overallDelta =
          summary.overallDelta ??
          (prevArm
            ? summary.avgDimensions.overall - prevArm.avgDimensions.overall
            : undefined);
        const passRateDelta =
          summary.passRateDelta ??
          (prevArm ? summary.passRate - prevArm.passRate : undefined);
        return { summary, overallDelta, passRateDelta };
      }),
    [run.armSummaries, matchedParent],
  );

  const newlyPassedByArm = useMemo(() => {
    if (!matchedParent) return [];
    return run.arms
      .map((arm) => {
        const flipped = run.tasks.filter((task) => {
          const cur = task.arms.find((a) => a.arm === arm);
          const prev = matchedParent.tasks
            .find((pt) => pt.taskId === task.taskId)
            ?.arms.find((a) => a.arm === arm);
          return Boolean(cur?.passed && prev && !prev.passed);
        }).length;
        return [arm, flipped] as const;
      })
      .filter(([, count]) => count > 0);
  }, [matchedParent, run.arms, run.tasks]);

  const filteredTasks = useMemo(() => {
    if (matrixFilter === "failed")
      return run.tasks.filter((t) => t.arms.some((a) => !a.passed));
    if (matrixFilter === "rerun")
      return run.tasks.filter((t) => !t.reusedFromParent);
    return run.tasks;
  }, [run.tasks, matrixFilter]);

  const activeTask = useMemo(
    () =>
      p.selectedTaskId
        ? run.tasks.find((t) => t.taskId === p.selectedTaskId)
        : undefined,
    [run.tasks, p.selectedTaskId],
  );

  const activeParentTask = useMemo(
    () =>
      activeTask
        ? matchedParent?.tasks.find((pt) => pt.taskId === activeTask.taskId)
        : undefined,
    [activeTask, matchedParent],
  );

  const activeTaskLinks = useMemo(() => {
    if (!activeTask) return { scenarios: [] as string[], docs: [] as string[] };
    const traceMd = activeTask.arms.flatMap((a) => [
      ...extractMdPaths(a.firstDivergence?.explanation),
      ...a.trace.flatMap((ev) => [
        ...extractMdPaths(ev.expected),
        ...extractMdPaths(ev.actual),
      ]),
    ]);
    const scenarios = uniqueStrings([
      activeTask.task.scenario,
      ...(activeTask.task.expectedScenarios ?? []),
      ...traceMd.filter(
        (path) => catalogByPath.has(path) || path.startsWith("scenarios/"),
      ),
    ]);
    const scenarioSet = new Set(scenarios);
    const docs = uniqueStrings([
      ...(activeTask.task.expectedDomains ?? []),
      ...(activeTask.task.requiredPages ?? []),
      ...traceMd.filter((path) => !scenarioSet.has(path)),
    ]);
    return { scenarios, docs };
  }, [activeTask, catalogByPath]);

  const visibleInspectorArms = useMemo(() => {
    if (!activeTask) return [];
    if (p.selectedArm) {
      const matched = activeTask.arms.filter((a) => a.arm === p.selectedArm);
      if (matched.length) return matched;
    }
    return activeTask.arms;
  }, [activeTask, p.selectedArm]);

  const toggleRootCause = (kind: T.FirstDivergenceKind, checked: boolean) =>
    setRerunRootCauses((prev) =>
      checked ? [...new Set([...prev, kind])] : prev.filter((k) => k !== kind),
    );

  const toggleTaskId = (taskId: string, checked: boolean) =>
    setRerunTaskIds((prev) =>
      checked
        ? [...new Set([...prev, taskId])]
        : prev.filter((id) => id !== taskId),
    );

  const toggleRerunArm = (arm: T.BenchmarkArm, checked: boolean) =>
    setRerunArms((prev) => {
      if (checked) return [...new Set([...prev, arm])];
      return prev.length > 1 ? prev.filter((a) => a !== arm) : prev;
    });

  return (
    <section aria-label="交付基准详情" className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#ECEEF2] pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[16px] font-semibold tracking-[-0.015em] text-[#0F0F10] wrap-anywhere">
              {run.name}
            </h2>
            <Badge variant="outline">
              {RESOLVED_EXEC_MODE_LABELS[run.executionMode]}
            </Badge>
            {run.parentRunId && <Badge variant="accent">复跑记录</Badge>}
            {!p.saved && <Badge variant="secondary">未保存</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-[#5C626E]">
            <time dateTime={run.createdAt}>
              {new Date(run.createdAt).toLocaleString("zh-CN")}
            </time>
            <span>共 {run.totalTasks} 个任务</span>
            {run.rerunTaskCount !== undefined && (
              <span>本次复跑 {run.rerunTaskCount} 个</span>
            )}
            {run.latencyMs !== undefined && (
              <span>总耗时 {formatMs(run.latencyMs)}</span>
            )}
            {run.revision && (
              <span title={run.revision} className="font-mono">
                知识库版本 {run.revision.slice(0, 8)}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {p.canWrite && (
            <Button
              type="button"
              size="sm"
              variant={rerunOpen ? "secondary" : "outline"}
              disabled={p.busy || !p.saved}
              title={p.saved ? undefined : "仅已保存的基准运行支持针对性复跑"}
              onClick={() => {
                setRerunError("");
                setRerunOpen((v) => !v);
              }}
            >
              <I.RotateCcw size={14} aria-hidden />
              <span>复跑受影响任务</span>
            </Button>
          )}
          <JsonDownloadButton
            data={run}
            filename={`benchmark-${run.id.slice(0, 8)}`}
            label="导出结果"
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">数据集 · {run.datasetVersion}</Badge>
        <Badge variant="accent">被测系统 · {run.sutVersion}</Badge>
        <Badge variant="secondary">测评器 · {run.evaluatorVersion}</Badge>
        <RunSuiteRevisionBadges
          suiteId={run.suiteId}
          evaluatedRevisionSha={run.evaluatedRevisionSha}
          suiteName={
            run.suiteId ? p.suiteNameById?.get(run.suiteId) : undefined
          }
        />
        {run.scenarioVsNoKbDelta !== undefined && (
          <Badge
            variant={run.scenarioVsNoKbDelta >= 0 ? "success" : "warning"}
            className="tabular-nums"
          >
            场景知识库 vs 无知识库 {formatScoreDelta(run.scenarioVsNoKbDelta)}{" "}
            分
          </Badge>
        )}
        {run.scenarioVsRagDelta !== undefined && (
          <Badge
            variant={run.scenarioVsRagDelta >= 0 ? "success" : "warning"}
            className="tabular-nums"
          >
            场景知识库 vs RAG {formatScoreDelta(run.scenarioVsRagDelta)} 分
          </Badge>
        )}
      </div>

      {run.parentRunId && (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF] px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <I.GitBranch
              size={14}
              className="shrink-0 text-[#1D63DF]"
              aria-hidden
            />
            <span className="font-semibold text-[#1D63DF]">父运行关联</span>
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 font-mono text-xs"
              disabled={p.busy}
              title={run.parentRunId}
              onClick={() => {
                if (run.parentRunId) p.onSelectParent(run.parentRunId);
              }}
            >
              {middleTruncate(run.parentRunId, 32)}
            </Button>
            {matchedParent && (
              <span className="inline-flex items-center gap-1 text-[#0F0F10]">
                被测系统 {matchedParent.sutVersion}
                <I.ArrowRight size={12} aria-hidden />
                {run.sutVersion}
              </span>
            )}
            {run.rerunTaskCount !== undefined && (
              <span className="tabular-nums text-[#474B54]">
                复跑 {run.rerunTaskCount} / {run.totalTasks} 任务
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 tabular-nums">
            {armSummariesWithDeltas.map(
              ({ summary, overallDelta, passRateDelta }) =>
                (overallDelta !== undefined || passRateDelta !== undefined) && (
                  <span
                    key={summary.arm}
                    className="inline-flex items-center gap-1.5 rounded-[5px] border border-[#C9DDFE] bg-white px-2 py-0.5 text-[#0F0F10]"
                  >
                    <span className="font-medium">
                      {ARM_LABELS[summary.arm]}
                    </span>
                    {overallDelta !== undefined && (
                      <span className={deltaTone(overallDelta)}>
                        综合 {formatScoreDelta(overallDelta)}
                      </span>
                    )}
                    {passRateDelta !== undefined && (
                      <span className={deltaTone(passRateDelta)}>
                        通过率 {formatPctDelta(passRateDelta)}
                      </span>
                    )}
                  </span>
                ),
            )}
            {newlyPassedByArm.map(([arm, count]) => (
              <Badge key={arm} variant="success" className="tabular-nums">
                {ARM_LABELS[arm]} 新增通过 +{count}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {rerunOpen && p.canWrite && (
        <form
          aria-label="复跑受影响任务"
          onSubmit={(e) => {
            e.preventDefault();
            if (p.busy) return;
            setRerunError("");
            const checked = RerunBenchmarkInputSchema.safeParse({
              parentRunId: run.id,
              taskIds: rerunTaskIds.length ? rerunTaskIds : undefined,
              rootCauses: rerunRootCauses.length ? rerunRootCauses : undefined,
              arms: rerunArms.length ? rerunArms : undefined,
              sutVersion: optText(rerunSutVersion),
              evaluatorVersion:
                optText(rerunEvalVersion) !== run.evaluatorVersion
                  ? optText(rerunEvalVersion)
                  : undefined,
              name: optText(rerunName),
              save: true,
            });
            if (!checked.success) {
              setRerunError("复跑参数有误，请检查版本号长度与对照组选择。");
              return;
            }
            p.onRerun(checked.data);
          }}
          className="flex flex-col gap-3.5 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] p-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
              复跑受影响任务（基于 {run.name}）
            </h3>
            <span className="text-xs text-[#5C626E]">
              仅重跑命中筛选的任务，其余任务沿用父运行结果并保持数据集版本{" "}
              {run.datasetVersion}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className={FIELD_CLS}>
              新被测系统版本
              <Input
                aria-label="复跑被测系统版本"
                disabled={p.busy}
                value={rerunSutVersion}
                placeholder={bumpVersion(run.sutVersion)}
                onValueChange={setRerunSutVersion}
              />
            </label>
            <label className={FIELD_CLS}>
              测评器版本
              <Input
                aria-label="复跑测评器版本"
                disabled={p.busy}
                value={rerunEvalVersion}
                onValueChange={setRerunEvalVersion}
              />
            </label>
            <label className={FIELD_CLS}>
              复跑名称（选填）
              <Input
                aria-label="复跑名称"
                disabled={p.busy}
                value={rerunName}
                placeholder={`${run.name} (复跑)`}
                onValueChange={setRerunName}
              />
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-[#474B54]">
              按首次分叉根因筛选
            </span>
            <div className="flex flex-wrap gap-3">
              {FIRST_DIVERGENCE_KINDS.map((kind) => (
                <label
                  key={kind}
                  className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-[#0F0F10]"
                >
                  <Checkbox
                    aria-label={`根因筛选 ${DIVERGENCE_META[kind].label}`}
                    checked={rerunRootCauses.includes(kind)}
                    disabled={p.busy}
                    onCheckedChange={(v) => toggleRootCause(kind, Boolean(v))}
                  />
                  <span>{DIVERGENCE_META[kind].label}</span>
                  <span className="font-mono text-[11px] text-[#5C626E]">
                    ({kind})
                  </span>
                  <span className="font-mono tabular-nums text-[#5C626E]">
                    · {divergenceTaskCounts[kind]}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#474B54]">
                按指定任务筛选（选填）
              </span>
              {failedTasks.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={p.busy}
                  onClick={() =>
                    setRerunTaskIds(failedTasks.map((t) => t.taskId))
                  }
                >
                  全选失败任务 ({failedTasks.length})
                </Button>
              )}
              {rerunTaskIds.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={p.busy}
                  onClick={() => setRerunTaskIds([])}
                >
                  清空任务选择
                </Button>
              )}
            </div>
            <div className="flex max-h-40 flex-col divide-y divide-[#ECEEF2] overflow-y-auto overscroll-contain rounded-[8px] border border-[#E4E6EB] bg-white">
              {run.tasks.map((task) => {
                const failedArms = task.arms.filter((a) => !a.passed);
                return (
                  <label
                    key={task.taskId}
                    className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-xs transition-colors duration-100 hover:bg-[#FAFBFD]"
                  >
                    <Checkbox
                      aria-label={`选择复跑任务 ${task.taskId}`}
                      checked={rerunTaskIds.includes(task.taskId)}
                      disabled={p.busy}
                      onCheckedChange={(v) =>
                        toggleTaskId(task.taskId, Boolean(v))
                      }
                    />
                    <span className="font-mono text-[11px] text-[#5C626E]">
                      {task.taskId}
                    </span>
                    <span className="font-medium text-[#0F0F10]">
                      {task.title}
                    </span>
                    {failedArms.length ? (
                      <span className="ml-auto flex flex-wrap gap-1">
                        {failedArms.map((a) => (
                          <Badge key={a.arm} variant="warning">
                            {ARM_LABELS[a.arm]}
                            {a.firstDivergence
                              ? ` · ${DIVERGENCE_META[a.firstDivergence.rootCause].label}`
                              : ""}
                          </Badge>
                        ))}
                      </span>
                    ) : (
                      <Badge variant="success" className="ml-auto">
                        全部通过
                      </Badge>
                    )}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-[#474B54]">对照组</span>
            {BENCHMARK_ARMS.map((arm) => (
              <label
                key={arm}
                className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-[#0F0F10]"
              >
                <Checkbox
                  aria-label={`复跑对照组 ${ARM_LABELS[arm]}`}
                  checked={rerunArms.includes(arm)}
                  disabled={p.busy}
                  onCheckedChange={(v) => toggleRerunArm(arm, Boolean(v))}
                />
                <span>{ARM_LABELS[arm]}</span>
              </label>
            ))}
          </div>

          {rerunError && (
            <p
              role="alert"
              className="m-0 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]"
            >
              {rerunError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ECEEF2] pt-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
              {hasExplicitRerunFilter ? (
                <Badge variant="accent" className="tabular-nums">
                  预计复跑 {previewAffectedCount} / {run.totalTasks}{" "}
                  个受影响任务
                </Badge>
              ) : (
                <span className="rounded-[6px] border border-[#C9DDFE] bg-[#EEF4FF] px-2.5 py-1 font-medium tabular-nums text-[#1D63DF]">
                  自动模式：提交后由服务端结合最新知识变更与历史异常任务计算实际复跑范围（当前历史异常{" "}
                  {failedTasks.length} / {run.totalTasks} 个）
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={p.busy}
                onClick={() => setRerunOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={p.busy}
                className="min-w-[164px] justify-center"
                data-agent-confirm="对受影响任务执行定向基准复跑"
              >
                {p.busy ? (
                  <I.Loader2 size={14} className="animate-spin" aria-hidden />
                ) : (
                  <I.RotateCcw size={14} aria-hidden />
                )}
                <span>{p.busy ? "复跑中…" : "确认复跑受影响任务"}</span>
              </Button>
            </div>
          </div>
        </form>
      )}

      <section aria-label="三组对照总览" className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            三臂对照总览
          </h3>
          <span className="text-xs text-[#5C626E]">
            对比无知识库 / RAG / 场景知识库在四项质量维度、通过率与 Token
            成本上的差异
          </span>
        </div>
        <div className="overflow-hidden rounded-[10px] border border-[#E4E6EB] bg-white">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">对照组</TableHead>
                <TableHead className="text-right">通过率</TableHead>
                <TableHead className="text-right">功能正确性</TableHead>
                <TableHead className="text-right">实现完整度</TableHead>
                <TableHead className="text-right">兼容与安全</TableHead>
                <TableHead className="text-right">工程质量</TableHead>
                <TableHead className="text-right">综合</TableHead>
                <TableHead className="pr-4 text-right">
                  Tokens / 平均耗时
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {armSummariesWithDeltas.map(
                ({ summary, overallDelta, passRateDelta }) => {
                  const divergences = FIRST_DIVERGENCE_KINDS.map(
                    (kind) =>
                      [kind, summary.divergenceCounts[kind] ?? 0] as const,
                  ).filter(([, count]) => count > 0);
                  return (
                    <TableRow
                      key={summary.arm}
                      className={
                        summary.arm === "scenario-kb"
                          ? "bg-[#EEF4FF]/60 hover:bg-[#EEF4FF]"
                          : ""
                      }
                    >
                      <TableCell className="pl-4">
                        <div className="flex flex-col gap-1">
                          <span className="font-semibold text-[#0F0F10]">
                            {ARM_LABELS[summary.arm]}
                          </span>
                          {divergences.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {divergences.map(([kind, count]) => (
                                <Badge
                                  key={kind}
                                  variant={DIVERGENCE_META[kind].variant}
                                  className="tabular-nums"
                                >
                                  {DIVERGENCE_META[kind].label} {count}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-medium text-[#0F0F10]">
                          {summary.passedTasks}/{summary.totalTasks} (
                          {pct(summary.passRate)})
                        </div>
                        {passRateDelta !== undefined && (
                          <div
                            className={`text-xs ${deltaTone(passRateDelta)}`}
                          >
                            {formatPctDelta(passRateDelta)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-[#474B54]">
                        {summary.avgDimensions.functional}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-[#474B54]">
                        {summary.avgDimensions.implementation}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-[#474B54]">
                        {summary.avgDimensions.compatibilitySafety}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-[#474B54]">
                        {summary.avgDimensions.engineeringQuality}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-semibold text-[#0F0F10]">
                          {summary.avgDimensions.overall}
                        </div>
                        {overallDelta !== undefined && (
                          <div className={`text-xs ${deltaTone(overallDelta)}`}>
                            {formatScoreDelta(overallDelta)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="pr-4 text-right font-mono text-xs tabular-nums text-[#5C626E]">
                        {formatTokenCount(summary.totalTokens)} /{" "}
                        {formatMs(summary.avgLatencyMs)}
                      </TableCell>
                    </TableRow>
                  );
                },
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      <section aria-label="任务对照矩阵" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
              任务对照矩阵（{filteredTasks.length} / {run.tasks.length}）
            </h3>
            <span className="text-xs text-[#5C626E]">
              点击任务或指定对照组查看 7 阶段轨迹与首次分叉归因
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant={matrixFilter === "all" ? "secondary" : "ghost"}
              onClick={() => setMatrixFilter("all")}
            >
              全部 ({run.tasks.length})
            </Button>
            <Button
              type="button"
              size="xs"
              variant={matrixFilter === "failed" ? "secondary" : "ghost"}
              onClick={() => setMatrixFilter("failed")}
            >
              含未通过 (
              {run.tasks.filter((t) => t.arms.some((a) => !a.passed)).length})
            </Button>
            {run.parentRunId && (
              <Button
                type="button"
                size="xs"
                variant={matrixFilter === "rerun" ? "secondary" : "ghost"}
                onClick={() => setMatrixFilter("rerun")}
              >
                本次复跑 ({run.tasks.filter((t) => !t.reusedFromParent).length})
              </Button>
            )}
          </div>
        </div>

        <div className="hidden overflow-x-auto overscroll-x-contain rounded-[10px] border border-[#E4E6EB] bg-white lg:block">
          <table className="w-full min-w-[760px] border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-[#E4E6EB] bg-[#FAFBFD]">
                <th className="sticky left-0 z-10 min-w-[240px] max-w-[300px] border-r border-[#ECEEF2] bg-[#FAFBFD] px-3 py-2 text-left text-[12px] font-medium text-[#5C626E]">
                  任务
                </th>
                {run.arms.map((arm) => (
                  <th
                    key={arm}
                    className="min-w-[140px] px-3 py-2 text-left text-[12px] font-medium text-[#5C626E]"
                  >
                    {ARM_LABELS[arm]}
                  </th>
                ))}
                <th className="min-w-[132px] px-3 py-2 text-left text-[12px] font-medium text-[#5C626E]">
                  首次分叉归因
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEEF2]">
              {filteredTasks.map((task) => {
                const isSelected = p.selectedTaskId === task.taskId;
                const parentTask = matchedParent?.tasks.find(
                  (pt) => pt.taskId === task.taskId,
                );
                const primaryDivergence =
                  task.arms.find((a) => a.arm === "scenario-kb")
                    ?.firstDivergence ??
                  task.arms.find((a) => a.firstDivergence)?.firstDivergence;
                return (
                  <tr
                    key={task.taskId}
                    className={cn(
                      "group transition-colors duration-150",
                      isSelected ? "bg-[#EEF4FF]/70" : "hover:bg-[#FAFBFD]",
                    )}
                  >
                    <td
                      className={cn(
                        "sticky left-0 z-10 min-w-[240px] max-w-[300px] border-r border-[#ECEEF2] px-2.5 py-2 align-top transition-colors duration-150",
                        isSelected
                          ? "bg-[#EEF4FF]"
                          : "bg-white group-hover:bg-[#FAFBFD]",
                      )}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => p.onSelectTask(task.taskId)}
                        className="flex h-auto w-full flex-col items-start gap-1 whitespace-normal rounded-[6px] px-2 py-1.5 text-left font-normal active:scale-100"
                      >
                        <div className="flex w-full flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px] text-[#5C626E]">
                            {task.taskId}
                          </span>
                          {run.parentRunId && (
                            <Badge
                              variant={
                                task.reusedFromParent ? "secondary" : "accent"
                              }
                            >
                              {task.reusedFromParent
                                ? "沿用父运行"
                                : "本次复跑"}
                            </Badge>
                          )}
                        </div>
                        <span
                          className="line-clamp-1 font-semibold text-[#0F0F10]"
                          title={task.title}
                        >
                          {task.title}
                        </span>
                        <span
                          className="line-clamp-1 text-xs text-[#5C626E]"
                          title={task.query}
                        >
                          {task.query}
                        </span>
                      </Button>
                    </td>

                    {run.arms.map((arm) => {
                      const armRes = task.arms.find((a) => a.arm === arm);
                      if (!armRes)
                        return (
                          <td
                            key={arm}
                            className="px-3 py-2.5 align-middle text-xs text-[#666B76]"
                          >
                            —
                          </td>
                        );
                      const prevArm = parentTask?.arms.find(
                        (a) => a.arm === arm,
                      );
                      const scoreDiff = prevArm
                        ? armRes.dimensions.overall - prevArm.dimensions.overall
                        : undefined;
                      const improved = Boolean(
                        armRes.passed && prevArm && !prevArm.passed,
                      );
                      const cellSelected =
                        isSelected && p.selectedArm === armRes.arm;
                      return (
                        <td key={arm} className="px-2 py-2 align-top">
                          <Button
                            type="button"
                            variant="ghost"
                            aria-label={`查看 ${task.title} ${ARM_LABELS[arm]} 轨迹`}
                            onClick={() =>
                              p.onSelectTask(task.taskId, armRes.arm)
                            }
                            className={cn(
                              "flex h-auto w-full flex-col items-start gap-1 whitespace-normal rounded-[6px] border px-2.5 py-2 text-left font-normal active:scale-100",
                              cellSelected
                                ? "border-[#C9DDFE] bg-[#EEF4FF] text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE] hover:bg-[#EEF4FF]"
                                : "border-transparent hover:border-[#D3D7DF] hover:bg-white",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-1.5 tabular-nums">
                              <span
                                className={cn(
                                  "font-mono text-xs font-semibold",
                                  armRes.passed
                                    ? "text-[#007A33]"
                                    : "text-[#B42318]",
                                )}
                              >
                                {armRes.passed ? "✓" : "✗"}{" "}
                                {armRes.dimensions.overall}
                              </span>
                              {scoreDiff !== undefined && scoreDiff !== 0 && (
                                <span
                                  className={`font-mono text-[11px] ${deltaTone(scoreDiff)}`}
                                >
                                  {formatScoreDelta(scoreDiff)}
                                </span>
                              )}
                              {improved && (
                                <Badge variant="success">修复</Badge>
                              )}
                            </div>
                            <span className="font-mono text-[11px] tabular-nums text-[#5C626E]">
                              {formatTokenCount(armRes.tokens)} tok ·{" "}
                              {formatMs(armRes.latencyMs)}
                            </span>
                            {armRes.firstDivergence && (
                              <DivergencePill
                                rootCause={armRes.firstDivergence.rootCause}
                              />
                            )}
                          </Button>
                        </td>
                      );
                    })}

                    <td className="px-3 py-2.5 align-middle">
                      <div className="flex flex-col items-start gap-1.5">
                        {primaryDivergence ? (
                          <DivergencePill
                            rootCause={primaryDivergence.rootCause}
                          />
                        ) : (
                          <Badge variant="success">无分叉</Badge>
                        )}
                        <Button
                          type="button"
                          variant={isSelected ? "secondary" : "outline"}
                          size="xs"
                          onClick={() => p.onSelectTask(task.taskId)}
                        >
                          {isSelected ? "当前检查" : "检查轨迹"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col gap-2.5 lg:hidden">
          {filteredTasks.map((task) => {
            const isSelected = p.selectedTaskId === task.taskId;
            const parentTask = matchedParent?.tasks.find(
              (pt) => pt.taskId === task.taskId,
            );
            return (
              <div
                key={task.taskId}
                className={cn(
                  "flex flex-col gap-2.5 rounded-[10px] border bg-white p-3.5",
                  isSelected
                    ? "border-[#C9DDFE] bg-[#EEF4FF]/55 shadow-[inset_0_0_0_1px_#C9DDFE]"
                    : "border-[#E4E6EB]",
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => p.onSelectTask(task.taskId)}
                    className="flex h-auto min-w-0 flex-1 flex-col items-start gap-1 whitespace-normal p-0 text-left font-normal hover:bg-transparent active:scale-100"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[11px] text-[#5C626E]">
                        {task.taskId}
                      </span>
                      {run.parentRunId && (
                        <Badge
                          variant={
                            task.reusedFromParent ? "secondary" : "accent"
                          }
                        >
                          {task.reusedFromParent ? "沿用父运行" : "本次复跑"}
                        </Badge>
                      )}
                    </div>
                    <span className="text-[13.5px] font-semibold text-[#0F0F10] wrap-anywhere">
                      {task.title}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={isSelected ? "secondary" : "outline"}
                    onClick={() => p.onSelectTask(task.taskId)}
                  >
                    {isSelected ? "当前检查" : "检查轨迹"}
                  </Button>
                </div>
                <p className="m-0 text-xs text-[#5C626E] wrap-anywhere">
                  {task.query}
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {task.arms.map((armRes) => {
                    const prevArm = parentTask?.arms.find(
                      (a) => a.arm === armRes.arm,
                    );
                    const improved = Boolean(
                      armRes.passed && prevArm && !prevArm.passed,
                    );
                    const cellSelected =
                      isSelected && p.selectedArm === armRes.arm;
                    return (
                      <Button
                        key={armRes.arm}
                        type="button"
                        variant="outline"
                        aria-label={`查看 ${task.title} ${ARM_LABELS[armRes.arm]} 轨迹`}
                        onClick={() => p.onSelectTask(task.taskId, armRes.arm)}
                        className={cn(
                          "flex h-auto w-full flex-col items-start gap-1 whitespace-normal rounded-[6px] px-2.5 py-2 text-left font-normal active:scale-100",
                          cellSelected &&
                            "border-[#C9DDFE] bg-[#EEF4FF] text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE] hover:bg-[#EEF4FF]",
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-1 text-xs">
                          <span className="font-medium text-[#0F0F10]">
                            {ARM_LABELS[armRes.arm]}
                          </span>
                          <span
                            className={cn(
                              "font-mono font-semibold tabular-nums",
                              armRes.passed
                                ? "text-[#007A33]"
                                : "text-[#B42318]",
                            )}
                          >
                            {armRes.passed ? "✓" : "✗"}{" "}
                            {armRes.dimensions.overall}
                          </span>
                        </div>
                        <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-[#5C626E] tabular-nums">
                          <span>{formatTokenCount(armRes.tokens)} tok</span>
                          {improved && <Badge variant="success">修复</Badge>}
                        </div>
                        {armRes.firstDivergence && (
                          <DivergencePill
                            rootCause={armRes.firstDivergence.rootCause}
                          />
                        )}
                      </Button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {p.selectedTaskId && !activeTask ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#FCD99B] bg-[#FFF7E6] px-4 py-3 text-xs text-[#9A4A00]"
        >
          <span>
            当前基准运行中未找到任务「{middleTruncate(p.selectedTaskId, 32)}」。
          </span>
          <div className="flex items-center gap-2">
            {run.tasks[0] && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => p.onSelectTask(run.tasks[0]!.taskId)}
              >
                查看首个任务
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => p.onSelectTask(undefined)}
            >
              清除筛选
            </Button>
          </div>
        </div>
      ) : activeTask ? (
        <section
          aria-label="7 阶段轨迹与首次分叉检查器"
          className="flex flex-col gap-3.5 rounded-[10px] border border-[#C9DDFE] bg-[#FAFBFD] p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#ECEEF2] pb-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="accent">7 阶段轨迹对照</Badge>
                <span className="font-mono text-xs text-[#5C626E]">
                  {activeTask.taskId}
                </span>
                <h3 className="m-0 text-[14.5px] font-semibold tracking-[-0.01em] text-[#0F0F10] wrap-anywhere">
                  {activeTask.title}
                </h3>
                {run.parentRunId && (
                  <Badge
                    variant={
                      activeTask.reusedFromParent ? "secondary" : "accent"
                    }
                  >
                    {activeTask.reusedFromParent ? "沿用父运行" : "本次复跑"}
                  </Badge>
                )}
              </div>
              <p className="m-0 text-xs text-[#474B54] wrap-anywhere">
                {activeTask.query}
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label="收起轨迹检查器"
              onClick={() => p.onSelectTask(undefined)}
            >
              <I.X size={13} aria-hidden />
              <span>收起</span>
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-medium text-[#5C626E]">
                对照臂视图：
              </span>
              <Button
                type="button"
                size="xs"
                variant={!p.selectedArm ? "secondary" : "ghost"}
                onClick={() => p.onSelectArm(undefined)}
              >
                全部并排对照 ({activeTask.arms.length})
              </Button>
              {activeTask.arms.map((a) => (
                <Button
                  key={a.arm}
                  type="button"
                  size="xs"
                  variant={p.selectedArm === a.arm ? "secondary" : "ghost"}
                  onClick={() => p.onSelectArm(a.arm)}
                >
                  {ARM_LABELS[a.arm]}
                </Button>
              ))}
            </div>

            {(activeTaskLinks.scenarios.length > 0 ||
              activeTaskLinks.docs.length > 0) && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-[#5C626E]">
                  闭环修复入口：
                </span>
                {activeTaskLinks.scenarios.map((path) => (
                  <Button
                    key={`fix-sc:${path}`}
                    type="button"
                    size="xs"
                    variant="outline"
                    title={path}
                    onClick={() => p.onOpenScenario(path)}
                  >
                    <I.Compass size={12} aria-hidden />
                    <span>
                      打开场景 ·{" "}
                      {middleTruncate(
                        catalogByPath.get(path)?.title ?? path,
                        22,
                      )}
                    </span>
                  </Button>
                ))}
                {activeTaskLinks.docs.map((path) => (
                  <Button
                    key={`fix-doc:${path}`}
                    type="button"
                    size="xs"
                    variant="outline"
                    title={path}
                    onClick={() => p.onOpenWiki(path)}
                  >
                    <I.FileText size={12} aria-hidden />
                    <span>打开文档 · {middleTruncate(path, 24)}</span>
                  </Button>
                ))}
              </div>
            )}
          </div>

          <div
            className={cn(
              "grid grid-cols-1 gap-3",
              visibleInspectorArms.length >= 2 && "xl:grid-cols-2",
            )}
          >
            {visibleInspectorArms.map((armRes) => (
              <BenchmarkArmTraceCard
                key={armRes.arm}
                armResult={armRes}
                parentArmResult={activeParentTask?.arms.find(
                  (a) => a.arm === armRes.arm,
                )}
                primaryScenario={activeTaskLinks.scenarios[0]}
                primaryDoc={activeTaskLinks.docs[0]}
                catalogByPath={catalogByPath}
                onOpenScenario={p.onOpenScenario}
                onOpenWiki={p.onOpenWiki}
              />
            ))}
          </div>
        </section>
      ) : (
        run.tasks.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-dashed border-[#D3D7DF] bg-[#FAFBFD] px-4 py-3 text-xs text-[#474B54]">
            <span>
              点击上方任务矩阵中的任意任务或对照组，展开 7
              阶段执行轨迹、首次分叉归因与闭环修复入口。
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() =>
                p.onSelectTask(
                  (run.tasks.find((t) => t.arms.some((a) => !a.passed)) ??
                    run.tasks[0])!.taskId,
                )
              }
            >
              检查首个异常任务
            </Button>
          </div>
        )
      )}
    </section>
  );
}

function BenchmarkSummaryOnlySection(p: {
  summary: T.BenchmarkRunSummary;
  suiteName?: string;
  onSelectParent?: () => void;
}) {
  const { summary } = p;
  return (
    <section
      aria-label="交付基准只读摘要"
      className="flex min-w-0 flex-col gap-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#ECEEF2] pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[16px] font-semibold tracking-[-0.015em] text-[#0F0F10] wrap-anywhere">
              {summary.name}
            </h2>
            <Badge variant="outline">
              {RESOLVED_EXEC_MODE_LABELS[summary.executionMode]}
            </Badge>
            {summary.parentRunId && <Badge variant="accent">复跑记录</Badge>}
            <Badge variant="secondary" className="gap-1">
              <I.Lock size={11} aria-hidden />
              <span>仅摘要</span>
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-[#5C626E]">
            <time dateTime={summary.createdAt}>
              {new Date(summary.createdAt).toLocaleString("zh-CN")}
            </time>
            <span>共 {summary.totalTasks} 个任务</span>
            {summary.rerunTaskCount !== undefined && (
              <span>本次复跑 {summary.rerunTaskCount} 个</span>
            )}
            {summary.latencyMs !== undefined && (
              <span>总耗时 {formatMs(summary.latencyMs)}</span>
            )}
            {summary.revision && (
              <span title={summary.revision} className="font-mono">
                知识库版本 {summary.revision.slice(0, 8)}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">数据集 · {summary.datasetVersion}</Badge>
        <Badge variant="accent">被测系统 · {summary.sutVersion}</Badge>
        <Badge variant="secondary">测评器 · {summary.evaluatorVersion}</Badge>
        <RunSuiteRevisionBadges
          suiteId={summary.suiteId}
          evaluatedRevisionSha={summary.evaluatedRevisionSha}
          suiteName={p.suiteName}
        />
        {summary.scenarioVsNoKbDelta !== undefined && (
          <Badge
            variant={summary.scenarioVsNoKbDelta >= 0 ? "success" : "warning"}
            className="tabular-nums"
          >
            场景知识库 vs 无知识库{" "}
            {formatScoreDelta(summary.scenarioVsNoKbDelta)} 分
          </Badge>
        )}
        {summary.scenarioVsRagDelta !== undefined && (
          <Badge
            variant={summary.scenarioVsRagDelta >= 0 ? "success" : "warning"}
            className="tabular-nums"
          >
            场景知识库 vs RAG {formatScoreDelta(summary.scenarioVsRagDelta)} 分
          </Badge>
        )}
      </div>

      {summary.parentRunId && (
        <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[#C9DDFE] bg-[#EEF4FF] px-4 py-2.5 text-xs">
          <I.GitBranch
            size={14}
            className="shrink-0 text-[#1D63DF]"
            aria-hidden
          />
          <span className="font-semibold text-[#1D63DF]">父运行关联</span>
          {p.onSelectParent ? (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 font-mono text-xs"
              title={summary.parentRunId}
              onClick={p.onSelectParent}
            >
              {middleTruncate(summary.parentRunId, 32)}
            </Button>
          ) : (
            <span
              title={summary.parentRunId}
              className="font-mono text-[#0F0F10]"
            >
              {middleTruncate(summary.parentRunId, 32)}
            </span>
          )}
          {summary.rerunTaskCount !== undefined && (
            <span className="tabular-nums text-[#474B54]">
              复跑 {summary.rerunTaskCount} / {summary.totalTasks} 任务
            </span>
          )}
        </div>
      )}

      <div
        role="note"
        className="flex items-start gap-3 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] px-4 py-3 text-[13px] leading-5 text-[#474B54]"
      >
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-[#E4E6EB] bg-white text-[#5E6AD2]">
          <I.Lock size={14} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-[#0F0F10]">
            受保护评测套件 · 只读汇总视图
          </div>
          <p className="m-0 mt-0.5 text-xs leading-5 text-[#5C626E]">
            该评测关联受保护的评测套件，仅具写入权限的维护者可查看原始任务真值与完整轨迹
          </p>
        </div>
      </div>

      <section aria-label="三臂对照总览" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
            三臂对照汇总
          </h3>
          <span className="text-xs text-[#5C626E]">
            对比各对照组在综合得分、通过率、四项质量维度与 Token
            成本上的汇总表现
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {summary.armSummaries.map((armSummary) => {
            const divergences = FIRST_DIVERGENCE_KINDS.map(
              (kind) => [kind, armSummary.divergenceCounts[kind] ?? 0] as const,
            ).filter(([, count]) => count > 0);
            const isScenario = armSummary.arm === "scenario-kb";
            return (
              <div
                key={armSummary.arm}
                className={cn(
                  "flex flex-col gap-3 rounded-[10px] border p-4",
                  isScenario
                    ? "border-[#C9DDFE] bg-[#EEF4FF]/40"
                    : "border-[#E4E6EB] bg-white",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                      {ARM_LABELS[armSummary.arm]}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#5C626E]">
                      通过 {armSummary.passedTasks}/{armSummary.totalTasks} (
                      {pct(armSummary.passRate)})
                      {armSummary.passRateDelta !== undefined && (
                        <span
                          className={`ml-1 ${deltaTone(armSummary.passRateDelta)}`}
                        >
                          {formatPctDelta(armSummary.passRateDelta)}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-[11px] text-[#5C626E]">综合</div>
                    <div className="flex items-baseline justify-end gap-1">
                      <span className="font-mono text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[#0F0F10]">
                        {armSummary.avgDimensions.overall}
                      </span>
                      {armSummary.overallDelta !== undefined && (
                        <span
                          className={`font-mono text-xs font-medium ${deltaTone(armSummary.overallDelta)}`}
                        >
                          {formatScoreDelta(armSummary.overallDelta)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[#ECEEF2] pt-3 text-xs tabular-nums">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5C626E]">功能正确性</span>
                    <span className="font-mono font-medium text-[#0F0F10]">
                      {armSummary.avgDimensions.functional}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5C626E]">实现完整度</span>
                    <span className="font-mono font-medium text-[#0F0F10]">
                      {armSummary.avgDimensions.implementation}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5C626E]">兼容与安全</span>
                    <span className="font-mono font-medium text-[#0F0F10]">
                      {armSummary.avgDimensions.compatibilitySafety}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#5C626E]">工程质量</span>
                    <span className="font-mono font-medium text-[#0F0F10]">
                      {armSummary.avgDimensions.engineeringQuality}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2 border-t border-[#ECEEF2] pt-2.5">
                  <div className="flex items-center justify-between gap-2 font-mono text-[11.5px] tabular-nums text-[#5C626E]">
                    <span>
                      Token {formatTokenCount(armSummary.totalTokens)}
                    </span>
                    <span>均耗 {formatMs(armSummary.avgLatencyMs)}</span>
                  </div>
                  {divergences.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {divergences.map(([kind, count]) => (
                        <Badge
                          key={kind}
                          variant={DIVERGENCE_META[kind].variant}
                          className="tabular-nums"
                        >
                          {DIVERGENCE_META[kind].label} {count}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </section>
  );
}

export function EvalsView({
  config,
  kb,
  canWrite,
  initialTab,
  selectedRunId,
  selectedTaskId,
  selectedArm,
  onSyncRoute,
  onOpenScenarioPage,
  onOpenExternalScenario,
  onOpenWikiPage,
  onOpenExternalWikiPage,
  onNotify,
}: EvalsViewProps) {
  const [activeTab, setActiveTab] = useState<EvalTabKey>(
    initialTab ?? "routing",
  );
  const [routingSubMode, setRoutingSubMode] = useState<RoutingSubMode>(() =>
    initialTab !== "benchmark" && selectedRunId
      ? "history"
      : canWrite
        ? "history"
        : "run",
  );
  const [benchSubMode, setBenchSubMode] = useState<BenchmarkSubMode>("history");
  const [routingMobilePane, setRoutingMobilePane] = useState<MobilePane>(
    initialTab !== "benchmark" && selectedRunId ? "detail" : "list",
  );
  const [benchMobilePane, setBenchMobilePane] = useState<MobilePane>(
    initialTab === "benchmark" && selectedRunId ? "detail" : "list",
  );

  const [catalog, setCatalog] = useState<T.ScenarioReport[]>([]);
  const catalogByPath = useMemo(
    () => new Map(catalog.map((s) => [s.path, s])),
    [catalog],
  );

  const [evalSuites, setEvalSuites] = useState<T.EvalSuiteSummary[]>([]);
  const [evalSuitesPage, setEvalSuitesPage] = useState(1);
  const [evalSuitesTotal, setEvalSuitesTotal] = useState(0);
  const [evalSuitesPagination, setEvalSuitesPagination] =
    useState<T.PaginationMeta | null>(null);
  const [evalSuitesLoading, setEvalSuitesLoading] = useState(true);
  const [evalSuitesLoaded, setEvalSuitesLoaded] = useState(false);
  const [evalSuitesRefreshing, setEvalSuitesRefreshing] = useState(false);
  const [evalSuitesError, setEvalSuitesError] = useState("");
  const [suiteActionBusy, setSuiteActionBusy] = useState<string | null>(null);
  const [quickEvalError, setQuickEvalError] = useState("");
  const suiteNameById = useMemo(
    () => new Map(evalSuites.map((s) => [s.id, s.name])),
    [evalSuites],
  );

  const [routingPage, setRoutingPage] = useState(1);
  const [routingHistory, setRoutingHistory] =
    useState<T.EvaluationHistory | null>(null);
  const [routingHistLoading, setRoutingHistLoading] = useState(canWrite);
  const [routingHistLoaded, setRoutingHistLoaded] = useState(!canWrite);
  const [routingHistRefreshing, setRoutingHistRefreshing] = useState(false);
  const [routingHistError, setRoutingHistError] = useState("");
  const [routingHistAttempt, setRoutingHistAttempt] = useState(0);

  const [localRoutingRunId, setLocalRoutingRunId] = useState<
    string | undefined
  >(initialTab !== "benchmark" ? selectedRunId : undefined);
  const [routingDetailRun, setRoutingDetailRun] =
    useState<T.EvaluationRun | null>(null);
  const [routingDetailLoading, setRoutingDetailLoading] = useState(false);
  const [routingDetailError, setRoutingDetailError] = useState("");
  const [routingDetailRetryNonce, setRoutingDetailRetryNonce] = useState(0);
  const [previousRoutingRun, setPreviousRoutingRun] =
    useState<T.EvaluationRun>();
  const [ephemeralRoutingRun, setEphemeralRoutingRun] =
    useState<T.EvaluationRun>();

  const [routingDrafts, setRoutingDrafts] = useState<RoutingCaseDraft[]>(() => [
    createEmptyRoutingDraft(),
  ]);
  const [routingJsonMode, setRoutingJsonMode] = useState(false);
  const [routingJsonText, setRoutingJsonText] = useState("[]");
  const [routingSave, setRoutingSave] = useState(false);
  const [routingRunName, setRoutingRunName] = useState("");
  const [routingMaxTokens, setRoutingMaxTokens] = useState("");
  const [routingBusy, setRoutingBusy] = useState<
    null | "evaluate" | "replay" | "import"
  >(null);
  const [routingFormError, setRoutingFormError] = useState("");

  const [benchPage, setBenchPage] = useState(1);
  const [benchHistory, setBenchHistory] = useState<T.BenchmarkHistory | null>(
    null,
  );
  const [benchHistLoading, setBenchHistLoading] = useState(true);
  const [benchHistLoaded, setBenchHistLoaded] = useState(false);
  const [benchHistRefreshing, setBenchHistRefreshing] = useState(false);
  const [benchHistError, setBenchHistError] = useState("");
  const [benchHistAttempt, setBenchHistAttempt] = useState(0);

  const [localBenchRunId, setLocalBenchRunId] = useState<string | undefined>(
    initialTab === "benchmark" ? selectedRunId : undefined,
  );
  const [localBenchTaskId, setLocalBenchTaskId] = useState<string | undefined>(
    initialTab === "benchmark" ? selectedTaskId : undefined,
  );
  const [localBenchArm, setLocalBenchArm] = useState<
    T.BenchmarkArm | undefined
  >(initialTab === "benchmark" ? normalizeArm(selectedArm) : undefined);

  const [benchDetailRun, setBenchDetailRun] = useState<T.BenchmarkRun | null>(
    null,
  );
  const [cachedBenchSummary, setCachedBenchSummary] =
    useState<T.BenchmarkRunSummary | null>(null);
  const [benchParentRun, setBenchParentRun] = useState<T.BenchmarkRun>();
  const [benchRunSaved, setBenchRunSaved] = useState(true);
  const [benchDetailLoading, setBenchDetailLoading] = useState(false);
  const [benchDetailError, setBenchDetailError] = useState("");
  const [benchDetailRestricted, setBenchDetailRestricted] = useState<
    | { runId: string; reason: "forbidden" }
    | { runId: string; reason: "scan_limit"; scannedCount: number }
    | null
  >(null);
  const [benchDetailRetryNonce, setBenchDetailRetryNonce] = useState(0);

  const [benchName, setBenchName] = useState("");
  const [datasetVersion, setDatasetVersion] = useState("dataset-v1");
  const [sutVersion, setSutVersion] = useState("sut-v1");
  const [evaluatorVersion, setEvaluatorVersion] = useState("eval-v1");
  const [benchArms, setBenchArms] = useState<T.BenchmarkArm[]>([
    ...BENCHMARK_ARMS,
  ]);
  const [execMode, setExecMode] = useState<T.BenchmarkExecutionMode>("auto");
  const [benchMaxTokens, setBenchMaxTokens] = useState("");
  const [benchSave, setBenchSave] = useState(true);
  const [benchTasks, setBenchTasks] = useState<BenchmarkTaskDraft[]>(() =>
    buildInitialBenchmarkTaskDrafts([]),
  );
  const benchTasksTouchedRef = useRef(false);
  const [benchJsonMode, setBenchJsonMode] = useState(false);
  const [benchJson, setBenchJson] = useState(() =>
    JSON.stringify(
      buildInitialBenchmarkTasks([]).map(sanitizeBenchmarkTask),
      null,
      2,
    ),
  );
  const [benchBusy, setBenchBusy] = useState<null | "run" | "rerun" | "import">(
    null,
  );
  const [benchFormError, setBenchFormError] = useState("");

  const routingFileRef = useRef<HTMLInputElement>(null);

  const initSeqRef = useRef(0);
  const evalSuitesSeqRef = useRef(0);
  const suiteActionSeqRef = useRef(0);
  const routingHistSeqRef = useRef(0);
  const routingDetailSeqRef = useRef(0);
  const routingRunSeqRef = useRef(0);
  const benchHistSeqRef = useRef(0);
  const benchDetailSeqRef = useRef(0);
  const benchRunSeqRef = useRef(0);
  const routingDetailRunRef = useRef(routingDetailRun);
  routingDetailRunRef.current = routingDetailRun;
  const benchDetailRunRef = useRef(benchDetailRun);
  benchDetailRunRef.current = benchDetailRun;
  const cachedBenchSummaryRef = useRef(cachedBenchSummary);
  cachedBenchSummaryRef.current = cachedBenchSummary;
  const prevRoutingRetryNonceRef = useRef(routingDetailRetryNonce);
  const prevBenchRetryNonceRef = useRef(benchDetailRetryNonce);
  const mountedRef = useRef(true);
  const prevKbIdRef = useRef(kb.id);
  const prevInitialTabRef = useRef(initialTab);
  const prevSelectedRunIdRef = useRef(selectedRunId);
  const prevSelectedTaskIdRef = useRef(selectedTaskId);
  const prevSelectedArmRef = useRef(selectedArm);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      initSeqRef.current += 1;
      evalSuitesSeqRef.current += 1;
      suiteActionSeqRef.current += 1;
      routingHistSeqRef.current += 1;
      routingDetailSeqRef.current += 1;
      routingRunSeqRef.current += 1;
      benchHistSeqRef.current += 1;
      benchDetailSeqRef.current += 1;
      benchRunSeqRef.current += 1;
    };
  }, []);

  useEffect(
    () => () => {
      initSeqRef.current += 1;
      evalSuitesSeqRef.current += 1;
      suiteActionSeqRef.current += 1;
      routingHistSeqRef.current += 1;
      routingDetailSeqRef.current += 1;
      routingRunSeqRef.current += 1;
      benchHistSeqRef.current += 1;
      benchDetailSeqRef.current += 1;
      benchRunSeqRef.current += 1;
    },
    [kb.id],
  );

  useEffect(() => {
    if (prevKbIdRef.current === kb.id) return;
    prevKbIdRef.current = kb.id;
    initSeqRef.current += 1;
    evalSuitesSeqRef.current += 1;
    suiteActionSeqRef.current += 1;
    routingHistSeqRef.current += 1;
    routingDetailSeqRef.current += 1;
    routingRunSeqRef.current += 1;
    benchHistSeqRef.current += 1;
    benchDetailSeqRef.current += 1;
    benchRunSeqRef.current += 1;

    const nextTab = initialTab ?? "routing";
    setActiveTab(nextTab);
    setCatalog([]);
    setEvalSuites([]);
    setEvalSuitesPage(1);
    setEvalSuitesTotal(0);
    setEvalSuitesPagination(null);
    setEvalSuitesLoading(true);
    setEvalSuitesLoaded(false);
    setEvalSuitesRefreshing(false);
    setEvalSuitesError("");
    setSuiteActionBusy(null);
    setQuickEvalError("");
    setRoutingPage(1);
    setRoutingHistory(null);
    setRoutingHistLoading(canWrite);
    setRoutingHistLoaded(!canWrite);
    setRoutingHistRefreshing(false);
    setRoutingHistError("");
    setLocalRoutingRunId(nextTab === "routing" ? selectedRunId : undefined);
    setRoutingDetailRun(null);
    setRoutingDetailLoading(false);
    setRoutingDetailError("");
    setPreviousRoutingRun(undefined);
    setEphemeralRoutingRun(undefined);
    setRoutingDrafts([createEmptyRoutingDraft()]);
    setRoutingJsonMode(false);
    setRoutingJsonText("[]");
    setRoutingFormError("");
    setRoutingBusy(null);
    setRoutingSubMode(
      nextTab === "routing" && selectedRunId
        ? "history"
        : canWrite
          ? "history"
          : "run",
    );
    setRoutingMobilePane(
      nextTab === "routing" && selectedRunId ? "detail" : "list",
    );

    setBenchPage(1);
    setBenchHistory(null);
    setBenchHistLoading(true);
    setBenchHistLoaded(false);
    setBenchHistRefreshing(false);
    setBenchHistError("");
    setLocalBenchRunId(nextTab === "benchmark" ? selectedRunId : undefined);
    setLocalBenchTaskId(nextTab === "benchmark" ? selectedTaskId : undefined);
    setLocalBenchArm(
      nextTab === "benchmark" ? normalizeArm(selectedArm) : undefined,
    );
    setBenchDetailRun(null);
    setCachedBenchSummary(null);
    setBenchParentRun(undefined);
    setBenchRunSaved(true);
    setBenchDetailLoading(false);
    setBenchDetailError("");
    setBenchDetailRestricted(null);
    setBenchTasks(buildInitialBenchmarkTaskDrafts([]));
    benchTasksTouchedRef.current = false;
    setBenchJsonMode(false);
    setBenchJson(
      JSON.stringify(
        buildInitialBenchmarkTasks([]).map(sanitizeBenchmarkTask),
        null,
        2,
      ),
    );
    setBenchFormError("");
    setBenchBusy(null);
    setBenchSubMode("history");
    setBenchMobilePane(
      nextTab === "benchmark" && selectedRunId ? "detail" : "list",
    );
  }, [kb.id, canWrite, initialTab, selectedRunId, selectedTaskId, selectedArm]);

  useEffect(() => {
    const tabChanged = prevInitialTabRef.current !== initialTab;
    const runChanged = prevSelectedRunIdRef.current !== selectedRunId;
    const taskChanged = prevSelectedTaskIdRef.current !== selectedTaskId;
    const armChanged = prevSelectedArmRef.current !== selectedArm;
    if (!tabChanged && !runChanged && !taskChanged && !armChanged) return;
    prevInitialTabRef.current = initialTab;
    prevSelectedRunIdRef.current = selectedRunId;
    prevSelectedTaskIdRef.current = selectedTaskId;
    prevSelectedArmRef.current = selectedArm;

    const nextTab = initialTab ?? "routing";
    if (tabChanged) setActiveTab(nextTab);
    if (nextTab === "routing") {
      if (runChanged || tabChanged) {
        setLocalRoutingRunId(selectedRunId);
        if (selectedRunId) {
          setRoutingSubMode("history");
          setRoutingMobilePane("detail");
        }
      }
    } else {
      if (runChanged || tabChanged) {
        setLocalBenchRunId(selectedRunId);
        setBenchDetailError("");
        setBenchDetailRestricted(null);
        setBenchRunSaved(true);
        if (selectedRunId) {
          setBenchSubMode("history");
          setBenchMobilePane("detail");
        }
      }
      if (taskChanged || tabChanged) setLocalBenchTaskId(selectedTaskId);
      if (armChanged || tabChanged) setLocalBenchArm(normalizeArm(selectedArm));
    }
  }, [initialTab, selectedRunId, selectedTaskId, selectedArm]);

  useEffect(() => {
    const seq = ++initSeqRef.current;
    const sSeq = ++evalSuitesSeqRef.current;
    const rSeq = ++routingHistSeqRef.current;
    const bSeq = ++benchHistSeqRef.current;

    if (canWrite) {
      setRoutingHistLoading(true);
      setRoutingHistError("");
    } else {
      setRoutingHistory(null);
      setRoutingHistLoading(false);
      setRoutingHistLoaded(true);
      setRoutingHistError("");
    }
    setBenchHistLoading(true);
    setBenchHistError("");
    setEvalSuitesLoading(true);
    setEvalSuitesError("");

    void Promise.allSettled([
      canWrite
        ? api.getScenarioEvaluations(config, kb.id, 1)
        : Promise.resolve(null),
      api.listBenchmarks(config, kb.id, {
        page: 1,
        pageSize: BENCH_HISTORY_PAGE_SIZE,
      }),
      api.listScenarios(config, kb.id),
      api.listEvalSuites(config, kb.id, {
        page: 1,
        pageSize: EVAL_SUITES_PAGE_SIZE,
      }),
    ]).then(([evalRes, benchRes, scenarioRes, suiteRes]) => {
      if (initSeqRef.current !== seq || !mountedRef.current) return;

      if (canWrite && routingHistSeqRef.current === rSeq) {
        if (evalRes.status === "fulfilled") {
          setRoutingHistory(evalRes.value);
          setRoutingHistError("");
          setRoutingHistLoaded(true);
        } else {
          setRoutingHistError(
            errMsg(evalRes.reason, "无法加载四层路由评测历史"),
          );
        }
        setRoutingHistLoading(false);
        setRoutingHistRefreshing(false);
      }

      if (benchHistSeqRef.current === bSeq) {
        if (benchRes.status === "fulfilled") {
          setBenchHistory(benchRes.value);
          setBenchHistError("");
          setBenchHistLoaded(true);
        } else {
          setBenchHistError(
            errMsg(benchRes.reason, "无法加载交付基准对照历史"),
          );
        }
        setBenchHistLoading(false);
        setBenchHistRefreshing(false);
      }

      if (scenarioRes.status === "fulfilled") {
        const list = scenarioRes.value.items;
        setCatalog(list);
        if (list.length > 0 && !benchTasksTouchedRef.current) {
          const seeded = buildInitialBenchmarkTaskDrafts(list);
          setBenchTasks(seeded);
          setBenchJson(
            JSON.stringify(
              seeded.map((item) => sanitizeBenchmarkTask(item.spec)),
              null,
              2,
            ),
          );
        }
      }

      if (evalSuitesSeqRef.current === sSeq) {
        if (suiteRes.status === "fulfilled") {
          setEvalSuites(suiteRes.value.items);
          setEvalSuitesTotal(
            suiteRes.value.pagination.total ?? suiteRes.value.items.length,
          );
          setEvalSuitesPage(
            suiteRes.value.pagination.total === 0
              ? 1
              : suiteRes.value.pagination.page,
          );
          setEvalSuitesPagination(suiteRes.value.pagination);
          setEvalSuitesError("");
          setEvalSuitesLoaded(true);
        } else {
          setEvalSuitesError(
            errMsg(suiteRes.reason, "无法加载已保存评测集列表"),
          );
        }
        setEvalSuitesLoading(false);
        setEvalSuitesRefreshing(false);
      }
    });
  }, [config, kb.id, canWrite]);

  const fetchEvalSuites = useCallback(
    (pageNum: number, background: boolean) => {
      const seq = ++evalSuitesSeqRef.current;
      const requestedPage = Math.max(1, pageNum);
      if (background) setEvalSuitesRefreshing(true);
      else {
        setEvalSuitesLoading(true);
        setEvalSuitesError("");
      }
      const load = (targetPage: number) => {
        void api
          .listEvalSuites(config, kb.id, {
            page: targetPage,
            pageSize: EVAL_SUITES_PAGE_SIZE,
          })
          .then(
            (res) => {
              if (evalSuitesSeqRef.current !== seq || !mountedRef.current)
                return;
              if (res.pagination.total === 0) {
                setEvalSuites([]);
                setEvalSuitesTotal(0);
                setEvalSuitesPage(1);
                setEvalSuitesPagination({
                  ...res.pagination,
                  page: 1,
                  hasPrev: false,
                  hasNext: false,
                });
                setEvalSuitesLoaded(true);
                setEvalSuitesError("");
                setEvalSuitesLoading(false);
                setEvalSuitesRefreshing(false);
                return;
              }
              const maxPage = Math.max(1, res.pagination.totalPages);
              if (res.items.length === 0 && targetPage > maxPage) {
                setEvalSuitesPage(maxPage);
                load(maxPage);
                return;
              }
              setEvalSuites(res.items);
              setEvalSuitesTotal(res.pagination.total);
              setEvalSuitesPage(res.pagination.page);
              setEvalSuitesPagination(res.pagination);
              setEvalSuitesLoaded(true);
              setEvalSuitesError("");
              setEvalSuitesLoading(false);
              setEvalSuitesRefreshing(false);
            },
            (err: unknown) => {
              if (evalSuitesSeqRef.current !== seq || !mountedRef.current)
                return;
              const msg = errMsg(err, "无法加载已保存评测集列表");
              setEvalSuitesError(msg);
              setEvalSuitesLoading(false);
              setEvalSuitesRefreshing(false);
              if (background) onNotify(msg, "error");
            },
          );
      };
      load(requestedPage);
    },
    [config, kb.id, onNotify],
  );

  const fetchRoutingHistory = useCallback(
    (pageNum: number, background: boolean) => {
      if (!canWrite) return;
      const seq = ++routingHistSeqRef.current;
      if (background) setRoutingHistRefreshing(true);
      else {
        setRoutingHistLoading(true);
        setRoutingHistError("");
      }
      void api.getScenarioEvaluations(config, kb.id, pageNum).then(
        (res) => {
          if (routingHistSeqRef.current !== seq || !mountedRef.current) return;
          setRoutingHistory(res);
          setRoutingHistLoaded(true);
          setRoutingHistError("");
          setRoutingHistLoading(false);
          setRoutingHistRefreshing(false);
        },
        (err: unknown) => {
          if (routingHistSeqRef.current !== seq || !mountedRef.current) return;
          const msg = errMsg(err, "无法加载四层路由评测历史");
          setRoutingHistError(msg);
          setRoutingHistLoading(false);
          setRoutingHistRefreshing(false);
          if (background) onNotify(msg, "error");
        },
      );
    },
    [config, kb.id, canWrite, onNotify],
  );

  const fetchBenchHistory = useCallback(
    (pageNum: number, background: boolean) => {
      const seq = ++benchHistSeqRef.current;
      if (background) setBenchHistRefreshing(true);
      else {
        setBenchHistLoading(true);
        setBenchHistError("");
      }
      void api
        .listBenchmarks(config, kb.id, {
          page: pageNum,
          pageSize: BENCH_HISTORY_PAGE_SIZE,
        })
        .then(
          (res) => {
            if (benchHistSeqRef.current !== seq || !mountedRef.current) return;
            setBenchHistory(res);
            setBenchHistLoaded(true);
            setBenchHistError("");
            setBenchHistLoading(false);
            setBenchHistRefreshing(false);
          },
          (err: unknown) => {
            if (benchHistSeqRef.current !== seq || !mountedRef.current) return;
            const msg = errMsg(err, "无法加载交付基准对照历史");
            setBenchHistError(msg);
            setBenchHistLoading(false);
            setBenchHistRefreshing(false);
            if (background) onNotify(msg, "error");
          },
        );
    },
    [config, kb.id, onNotify],
  );

  useEffect(() => {
    if (routingHistAttempt > 0) fetchRoutingHistory(routingPage, false);
  }, [fetchRoutingHistory, routingPage, routingHistAttempt]);

  useEffect(() => {
    if (benchHistAttempt > 0) fetchBenchHistory(benchPage, false);
  }, [fetchBenchHistory, benchPage, benchHistAttempt]);

  const routingItems = useMemo(() => {
    const base = routingHistory?.items ?? [];
    if (
      routingDetailRun?.id &&
      routingDetailRun.kbId === kb.id &&
      !base.some((item) => item.id === routingDetailRun.id)
    )
      return [routingDetailRun, ...base];
    return base;
  }, [routingHistory, routingDetailRun, kb.id]);

  const benchItems = useMemo(() => {
    const base = benchHistory?.items ?? [];
    if (
      benchRunSaved &&
      benchDetailRun &&
      benchDetailRun.kbId === kb.id &&
      !base.some((item) => item.id === benchDetailRun.id)
    )
      return [benchDetailRun, ...base];
    return base;
  }, [benchHistory, benchRunSaved, benchDetailRun, kb.id]);

  const benchItemsRef = useRef(benchItems);
  benchItemsRef.current = benchItems;

  const effectiveRoutingRunId =
    localRoutingRunId ??
    (activeTab === "routing" ? selectedRunId : undefined) ??
    routingItems[0]?.id;

  const defaultBenchRunId = canWrite
    ? benchItems[0]?.id
    : (benchItems.find((item) => !isSuiteBackedBenchmark(item))?.id ??
      benchItems[0]?.id);

  const effectiveBenchRunId = benchRunSaved
    ? (localBenchRunId ??
      (activeTab === "benchmark" ? selectedRunId : undefined) ??
      defaultBenchRunId)
    : undefined;

  const liveBenchSummary = useMemo(
    () =>
      effectiveBenchRunId
        ? (benchItems.find((item) => item.id === effectiveBenchRunId) ?? null)
        : null,
    [benchItems, effectiveBenchRunId],
  );

  useEffect(() => {
    if (liveBenchSummary) setCachedBenchSummary(liveBenchSummary);
  }, [liveBenchSummary]);

  const selectedBenchSummary =
    liveBenchSummary ??
    (cachedBenchSummary &&
    cachedBenchSummary.kbId === kb.id &&
    cachedBenchSummary.id === effectiveBenchRunId
      ? cachedBenchSummary
      : null);

  const displayedSuiteBackedSummary =
    !canWrite &&
    benchRunSaved &&
    selectedBenchSummary &&
    isSuiteBackedBenchmark(selectedBenchSummary)
      ? selectedBenchSummary
      : null;

  const isSelectedBenchSuiteBacked = Boolean(displayedSuiteBackedSummary);
  const hasSelectedBenchSummary = Boolean(selectedBenchSummary);
  const benchDetailRestriction =
    !canWrite &&
    benchRunSaved &&
    !displayedSuiteBackedSummary &&
    effectiveBenchRunId &&
    benchDetailRestricted?.runId === effectiveBenchRunId
      ? benchDetailRestricted
      : null;
  const benchDetailForbidden = benchDetailRestriction !== null;

  const displayedRoutingRun =
    routingDetailRun &&
    routingDetailRun.kbId === kb.id &&
    (!effectiveRoutingRunId || routingDetailRun.id === effectiveRoutingRunId)
      ? routingDetailRun
      : null;

  const displayedBenchRun =
    !displayedSuiteBackedSummary &&
    benchDetailRun &&
    benchDetailRun.kbId === kb.id &&
    (!effectiveBenchRunId || benchDetailRun.id === effectiveBenchRunId) &&
    (canWrite || !isSuiteBackedBenchmark(benchDetailRun))
      ? benchDetailRun
      : null;

  const routingDetailPending = Boolean(
    routingDetailLoading ||
    (canWrite &&
      effectiveRoutingRunId &&
      !displayedRoutingRun &&
      !routingDetailError),
  );

  const benchDetailPending = Boolean(
    !displayedSuiteBackedSummary &&
    !benchDetailForbidden &&
    (benchDetailLoading ||
      (effectiveBenchRunId && !displayedBenchRun && !benchDetailError)),
  );

  useEffect(() => {
    const isRetry =
      routingDetailRetryNonce !== prevRoutingRetryNonceRef.current;
    prevRoutingRetryNonceRef.current = routingDetailRetryNonce;
    if (!canWrite) {
      routingDetailSeqRef.current += 1;
      setRoutingDetailRun(null);
      setRoutingDetailLoading(false);
      setRoutingDetailError(
        effectiveRoutingRunId
          ? "查看已保存的四层路由评测记录需要文档编辑权限（page:write）"
          : "",
      );
      return;
    }
    if (!effectiveRoutingRunId) {
      routingDetailSeqRef.current += 1;
      setRoutingDetailRun(null);
      setRoutingDetailError("");
      setRoutingDetailLoading(false);
      return;
    }
    if (
      !isRetry &&
      routingDetailRunRef.current?.id === effectiveRoutingRunId &&
      routingDetailRunRef.current.kbId === kb.id
    ) {
      routingDetailSeqRef.current += 1;
      setRoutingDetailError("");
      setRoutingDetailLoading(false);
      return;
    }
    const seq = ++routingDetailSeqRef.current;
    setRoutingDetailError("");
    setRoutingDetailLoading(true);
    void api.getScenarioEvaluation(config, kb.id, effectiveRoutingRunId).then(
      (loaded) => {
        if (routingDetailSeqRef.current !== seq || !mountedRef.current) return;
        setRoutingDetailRun(loaded);
        setRoutingDetailError("");
        setRoutingDetailLoading(false);
      },
      (err: unknown) => {
        if (routingDetailSeqRef.current !== seq || !mountedRef.current) return;
        setRoutingDetailRun(null);
        setRoutingDetailError(
          errMsg(err, "无法加载该路由评测记录，可能不存在或当前账号无权访问"),
        );
        setRoutingDetailLoading(false);
      },
    );
  }, [config, kb.id, effectiveRoutingRunId, canWrite, routingDetailRetryNonce]);

  useEffect(() => {
    const isRetry = benchDetailRetryNonce !== prevBenchRetryNonceRef.current;
    prevBenchRetryNonceRef.current = benchDetailRetryNonce;
    if (!benchRunSaved) return;
    if (!effectiveBenchRunId) {
      benchDetailSeqRef.current += 1;
      setBenchDetailRun(null);
      setBenchParentRun(undefined);
      setBenchDetailError("");
      setBenchDetailRestricted(null);
      setBenchDetailLoading(false);
      return;
    }
    if (!canWrite && isSelectedBenchSuiteBacked) {
      benchDetailSeqRef.current += 1;
      setBenchDetailRun(null);
      setBenchParentRun(undefined);
      setBenchDetailError("");
      setBenchDetailRestricted(null);
      setBenchDetailLoading(false);
      return;
    }
    if (!canWrite && !hasSelectedBenchSummary && !benchHistLoaded) {
      benchDetailSeqRef.current += 1;
      setBenchDetailLoading(false);
      return;
    }
    if (
      !isRetry &&
      benchDetailRunRef.current?.id === effectiveBenchRunId &&
      benchDetailRunRef.current.kbId === kb.id &&
      (canWrite || !isSuiteBackedBenchmark(benchDetailRunRef.current))
    ) {
      benchDetailSeqRef.current += 1;
      setBenchDetailError("");
      setBenchDetailRestricted(null);
      setBenchDetailLoading(false);
      return;
    }
    const seq = ++benchDetailSeqRef.current;
    const isCurrent = () =>
      benchDetailSeqRef.current === seq && mountedRef.current;

    const loadBenchmarkDetail = () => {
      void api.getBenchmark(config, kb.id, effectiveBenchRunId).then(
        (loaded) => {
          if (!isCurrent()) return;
          setBenchDetailRun(loaded);
          setBenchRunSaved(true);
          setBenchDetailError("");
          setBenchDetailRestricted(null);
          setBenchDetailLoading(false);
          if (!loaded.parentRunId) {
            setBenchParentRun(undefined);
            return;
          }
          const parentRunId = loaded.parentRunId;
          const fetchParent = () => {
            void api.getBenchmark(config, kb.id, parentRunId).then(
              (parent) => {
                if (!isCurrent()) return;
                setBenchParentRun(parent);
              },
              () => {
                if (!isCurrent()) return;
                setBenchParentRun(undefined);
              },
            );
          };
          if (canWrite) {
            fetchParent();
            return;
          }
          const knownParent =
            benchItemsRef.current.find((item) => item.id === parentRunId) ??
            (cachedBenchSummaryRef.current?.kbId === kb.id &&
            cachedBenchSummaryRef.current.id === parentRunId
              ? cachedBenchSummaryRef.current
              : undefined);
          if (knownParent) {
            if (isSuiteBackedBenchmark(knownParent)) {
              setBenchParentRun(undefined);
            } else {
              fetchParent();
            }
            return;
          }
          void scanBenchmarkSummary(config, kb.id, parentRunId, isCurrent).then(
            (scan) => {
              if (!isCurrent()) return;
              if (
                scan.status === "found" &&
                !isSuiteBackedBenchmark(scan.summary)
              ) {
                fetchParent();
              } else {
                setBenchParentRun(undefined);
              }
            },
            () => {
              if (!isCurrent()) return;
              setBenchParentRun(undefined);
            },
          );
        },
        (err: unknown) => {
          if (!isCurrent()) return;
          setBenchDetailRun(null);
          setBenchParentRun(undefined);
          if (!canWrite && isForbiddenError(err)) {
            setBenchDetailRestricted({
              runId: effectiveBenchRunId,
              reason: "forbidden",
            });
            setBenchDetailError("");
          } else {
            setBenchDetailRestricted(null);
            setBenchDetailError(
              errMsg(
                err,
                "无法加载该交付基准记录，可能不存在或当前账号无权访问",
              ),
            );
          }
          setBenchDetailLoading(false);
        },
      );
    };

    setBenchDetailError("");
    setBenchDetailRestricted(null);
    setBenchDetailLoading(true);

    if (!canWrite && !hasSelectedBenchSummary) {
      void scanBenchmarkSummary(
        config,
        kb.id,
        effectiveBenchRunId,
        isCurrent,
      ).then(
        (scan) => {
          if (!isCurrent()) return;
          if (scan.status === "cancelled") return;
          if (scan.status === "found") {
            setCachedBenchSummary(scan.summary);
            if (isSuiteBackedBenchmark(scan.summary)) {
              setBenchDetailRun(null);
              setBenchParentRun(undefined);
              setBenchDetailError("");
              setBenchDetailRestricted(null);
              setBenchDetailLoading(false);
            }
            return;
          }
          if (scan.status === "not_found") {
            setBenchDetailRun(null);
            setBenchParentRun(undefined);
            setBenchDetailRestricted(null);
            setBenchDetailError(
              "未找到该交付基准记录，可能已被删除或不属于当前知识库",
            );
            setBenchDetailLoading(false);
            return;
          }
          setBenchDetailRun(null);
          setBenchParentRun(undefined);
          setBenchDetailError("");
          setBenchDetailRestricted({
            runId: effectiveBenchRunId,
            reason: "scan_limit",
            scannedCount: scan.scannedCount,
          });
          setBenchDetailLoading(false);
        },
        (err: unknown) => {
          if (!isCurrent()) return;
          setBenchDetailRun(null);
          setBenchParentRun(undefined);
          if (isForbiddenError(err)) {
            setBenchDetailRestricted({
              runId: effectiveBenchRunId,
              reason: "forbidden",
            });
            setBenchDetailError("");
          } else {
            setBenchDetailRestricted(null);
            setBenchDetailError(
              errMsg(
                err,
                "无法加载该交付基准记录，可能不存在或当前账号无权访问",
              ),
            );
          }
          setBenchDetailLoading(false);
        },
      );
      return;
    }

    loadBenchmarkDetail();
  }, [
    config,
    kb.id,
    canWrite,
    effectiveBenchRunId,
    benchRunSaved,
    isSelectedBenchSuiteBacked,
    hasSelectedBenchSummary,
    benchHistLoaded,
    benchDetailRetryNonce,
  ]);

  const openScenarioLink = useCallback(
    (rawPath: string) => {
      const cross = parseCrossKbPath(rawPath);
      if (cross && cross.kbId !== kb.id && onOpenExternalScenario) {
        onOpenExternalScenario(cross.kbId, cross.pagePath);
        return;
      }
      onOpenScenarioPage(cross ? cross.pagePath : normalizeWikiPath(rawPath));
    },
    [kb.id, onOpenExternalScenario, onOpenScenarioPage],
  );

  const openWikiLink = useCallback(
    (rawPath: string, section?: string) => {
      const cross = parseCrossKbPath(rawPath);
      if (cross && cross.kbId !== kb.id && onOpenExternalWikiPage) {
        onOpenExternalWikiPage(cross.kbId, cross.pagePath, section);
        return;
      }
      onOpenWikiPage(
        cross ? cross.pagePath : normalizeWikiPath(rawPath),
        section,
      );
    },
    [kb.id, onOpenExternalWikiPage, onOpenWikiPage],
  );

  const handleTopTabChange = (next: string | null) => {
    if (next !== "routing" && next !== "benchmark") return;
    setActiveTab(next);
    if (next === "routing") {
      onSyncRoute?.({
        evalTab: "routing",
        runId: routingSubMode === "history" ? effectiveRoutingRunId : undefined,
      });
    } else {
      onSyncRoute?.({
        evalTab: "benchmark",
        runId: benchSubMode === "history" ? effectiveBenchRunId : undefined,
        taskId: benchSubMode === "history" ? localBenchTaskId : undefined,
        arm: benchSubMode === "history" ? localBenchArm : undefined,
      });
    }
  };

  const selectRoutingRun = (runId?: string, replace?: boolean) => {
    setLocalRoutingRunId(runId);
    setRoutingDetailError("");
    setPreviousRoutingRun(undefined);
    setRoutingSubMode("history");
    setRoutingMobilePane(runId ? "detail" : "list");
    onSyncRoute?.({ evalTab: "routing", runId }, replace);
  };

  const selectBenchmarkRun = (runId?: string, replace?: boolean) => {
    const matched = runId
      ? (benchItems.find((item) => item.id === runId) ?? null)
      : null;
    if (matched) setCachedBenchSummary(matched);
    setLocalBenchRunId(runId);
    setLocalBenchTaskId(undefined);
    setLocalBenchArm(undefined);
    setBenchDetailError("");
    setBenchDetailRestricted(null);
    setBenchRunSaved(true);
    setBenchSubMode("history");
    setBenchMobilePane(runId ? "detail" : "list");
    onSyncRoute?.(
      {
        evalTab: "benchmark",
        runId,
        taskId: undefined,
        arm: undefined,
      },
      replace,
    );
  };

  const selectBenchmarkTask = (taskId?: string, arm?: T.BenchmarkArm) => {
    setLocalBenchTaskId(taskId);
    setLocalBenchArm(taskId ? arm : undefined);
    onSyncRoute?.({
      evalTab: "benchmark",
      runId: benchRunSaved
        ? (displayedBenchRun?.id ?? effectiveBenchRunId)
        : undefined,
      taskId,
      arm: taskId ? arm : undefined,
    });
  };

  const selectBenchmarkArm = (arm?: T.BenchmarkArm) => {
    setLocalBenchArm(arm);
    onSyncRoute?.(
      {
        evalTab: "benchmark",
        runId: benchRunSaved
          ? (displayedBenchRun?.id ?? effectiveBenchRunId)
          : undefined,
        taskId: localBenchTaskId,
        arm,
      },
      true,
    );
  };

  const handleToggleRoutingJson = (toJson: boolean) => {
    setRoutingFormError("");
    if (toJson === routingJsonMode) return;
    if (toJson) {
      const cases = draftsToScenarioCases(routingDrafts, catalogByPath);
      setRoutingJsonText(JSON.stringify(cases, null, 2));
      setRoutingJsonMode(true);
      return;
    }
    const parsed = parseRoutingCasesJson(routingJsonText);
    if (!parsed.ok) {
      setRoutingFormError(parsed.error);
      return;
    }
    setRoutingDrafts(scenarioCasesToDrafts(parsed.cases));
    setRoutingJsonMode(false);
  };

  const handleImportRoutingFile = (file: File) => {
    const seq = ++routingRunSeqRef.current;
    setRoutingFormError("");
    setRoutingBusy("import");
    void file.text().then(
      (text) => {
        if (routingRunSeqRef.current !== seq || !mountedRef.current) return;
        const parsed = parseRoutingCasesJson(text);
        if (!parsed.ok) {
          setRoutingFormError(parsed.error);
          setRoutingBusy(null);
          return;
        }
        setRoutingDrafts(scenarioCasesToDrafts(parsed.cases));
        setRoutingJsonText(JSON.stringify(parsed.cases, null, 2));
        setRoutingBusy(null);
        onNotify(`已导入 ${parsed.cases.length} 条路由评测用例`, "success");
      },
      (err: unknown) => {
        if (routingRunSeqRef.current !== seq || !mountedRef.current) return;
        setRoutingFormError(errMsg(err, "读取任务集 JSON 文件失败"));
        setRoutingBusy(null);
      },
    );
  };

  const handleRunRoutingEval = () => {
    if (routingBusy) return;
    setRoutingFormError("");
    const candidateCases = routingJsonMode
      ? (() => {
          const parsed = parseRoutingCasesJson(routingJsonText);
          if (!parsed.ok) {
            setRoutingFormError(parsed.error);
            return null;
          }
          return parsed.cases;
        })()
      : (() => {
          const raw = draftsToScenarioCases(routingDrafts, catalogByPath);
          const checked = ScenarioCasesSchema.safeParse(raw);
          if (!checked.success) {
            setRoutingFormError(
              "用例配置不完整，请确保每条用例的业务任务（query）非空；若勾选人工判定请填写验收依据。",
            );
            return null;
          }
          return checked.data;
        })();
    if (!candidateCases) return;

    const maxTokensVal = routingMaxTokens.trim()
      ? Number(routingMaxTokens.trim())
      : undefined;
    const willSave = canWrite && routingSave;
    const seq = ++routingRunSeqRef.current;
    setRoutingBusy("evaluate");

    void api
      .evaluateScenarios(config, kb.id, {
        cases: candidateCases,
        save: willSave,
        name: willSave
          ? routingRunName.trim() ||
            candidateCases[0]?.query.slice(0, 200) ||
            "四层路由评测"
          : undefined,
        ...(maxTokensVal !== undefined && Number.isFinite(maxTokensVal)
          ? { maxTokens: Math.trunc(maxTokensVal) }
          : {}),
      })
      .then(
        (assessment) => {
          if (routingRunSeqRef.current !== seq || !mountedRef.current) return;
          setRoutingBusy(null);
          if (assessment.id) {
            routingDetailSeqRef.current += 1;
            setRoutingDetailRun(assessment);
            setRoutingDetailError("");
            setRoutingDetailLoading(false);
            setPreviousRoutingRun(undefined);
            setLocalRoutingRunId(assessment.id);
            setRoutingSubMode("history");
            setRoutingMobilePane("detail");
            setRoutingPage(1);
            onSyncRoute?.({ evalTab: "routing", runId: assessment.id });
            fetchRoutingHistory(1, true);
          } else {
            setEphemeralRoutingRun(assessment);
          }
          onNotify(
            `路由评测完成：${assessment.scores.passed}/${assessment.scores.total} 通过`,
            assessment.scores.passed === assessment.scores.total
              ? "success"
              : "info",
          );
        },
        (err: unknown) => {
          if (routingRunSeqRef.current !== seq || !mountedRef.current) return;
          const msg = errMsg(err, "评测失败，请检查任务集并重试");
          setRoutingFormError(msg);
          setRoutingBusy(null);
          onNotify(msg, "error");
        },
      );
  };

  const handleReplayRoutingEval = (sourceRun: T.EvaluationRun) => {
    if (
      !canWrite ||
      !sourceRun.id ||
      routingBusy ||
      !displayedRoutingRun ||
      displayedRoutingRun.id !== sourceRun.id ||
      (effectiveRoutingRunId && sourceRun.id !== effectiveRoutingRunId)
    )
      return;
    const seq = ++routingRunSeqRef.current;
    setRoutingBusy("replay");
    void api
      .evaluateScenarios(config, kb.id, {
        replay: sourceRun.id,
        save: true,
      })
      .then(
        (next) => {
          if (routingRunSeqRef.current !== seq || !mountedRef.current) return;
          setRoutingBusy(null);
          routingDetailSeqRef.current += 1;
          setPreviousRoutingRun(sourceRun);
          setRoutingDetailRun(next);
          setRoutingDetailError("");
          setRoutingDetailLoading(false);
          setLocalRoutingRunId(next.id);
          setRoutingPage(1);
          if (next.id) onSyncRoute?.({ evalTab: "routing", runId: next.id });
          fetchRoutingHistory(1, true);
          onNotify(
            `重放完成：${next.scores.passed}/${next.scores.total} 通过`,
            next.scores.passed >= sourceRun.scores.passed ? "success" : "info",
          );
        },
        (err: unknown) => {
          if (routingRunSeqRef.current !== seq || !mountedRef.current) return;
          const msg = errMsg(err, "重放评测失败，请重试");
          setRoutingBusy(null);
          onNotify(msg, "error");
        },
      );
  };

  const toggleBenchArm = (arm: T.BenchmarkArm, checked: boolean) =>
    setBenchArms((prev) => {
      if (checked) return [...new Set([...prev, arm])];
      return prev.length > 1 ? prev.filter((a) => a !== arm) : prev;
    });

  const handleToggleBenchJson = (toJson: boolean) => {
    setBenchFormError("");
    if (toJson === benchJsonMode) return;
    if (toJson) {
      setBenchJson(
        JSON.stringify(
          benchTasks.map((item) => sanitizeBenchmarkTask(item.spec)),
          null,
          2,
        ),
      );
      setBenchJsonMode(true);
      return;
    }
    const parsed = parseBenchmarkTasksJson(benchJson);
    if (!parsed.ok) {
      setBenchFormError(parsed.error);
      return;
    }
    setBenchTasks(toBenchmarkTaskDrafts(parsed.tasks));
    benchTasksTouchedRef.current = true;
    setBenchJsonMode(false);
  };

  const handleImportBenchFile = (file: File) => {
    const seq = ++benchRunSeqRef.current;
    setBenchFormError("");
    setBenchBusy("import");
    void file.text().then(
      (text) => {
        if (benchRunSeqRef.current !== seq || !mountedRef.current) return;
        const parsed = parseBenchmarkTasksJson(text);
        if (!parsed.ok) {
          setBenchFormError(parsed.error);
          setBenchBusy(null);
          return;
        }
        setBenchTasks(toBenchmarkTaskDrafts(parsed.tasks));
        benchTasksTouchedRef.current = true;
        setBenchJson(JSON.stringify(parsed.tasks, null, 2));
        setBenchBusy(null);
        onNotify(`已导入 ${parsed.tasks.length} 条基准对照任务`, "success");
      },
      (err: unknown) => {
        if (benchRunSeqRef.current !== seq || !mountedRef.current) return;
        setBenchFormError(errMsg(err, "读取基准任务 JSON 文件失败"));
        setBenchBusy(null);
      },
    );
  };

  const handleRunBenchmark = () => {
    if (!canWrite || benchBusy) return;
    setBenchFormError("");
    let rawTasks: unknown;
    if (benchJsonMode) {
      const parsed = parseBenchmarkTasksJson(benchJson);
      if (!parsed.ok) {
        setBenchFormError(parsed.error);
        return;
      }
      rawTasks = parsed.tasks;
    } else {
      rawTasks = benchTasks.map((item) => sanitizeBenchmarkTask(item.spec));
    }
    const maxTokensVal = benchMaxTokens.trim()
      ? Number(benchMaxTokens.trim())
      : undefined;
    const checked = RunBenchmarkInputSchema.safeParse({
      name: optText(benchName),
      datasetVersion: datasetVersion.trim(),
      sutVersion: sutVersion.trim(),
      evaluatorVersion: evaluatorVersion.trim(),
      arms: benchArms,
      executionMode: execMode,
      maxTokens:
        maxTokensVal !== undefined && Number.isFinite(maxTokensVal)
          ? Math.trunc(maxTokensVal)
          : undefined,
      save: benchSave,
      tasks: rawTasks,
    });
    if (!checked.success) {
      setBenchFormError(
        "基准配置或任务集格式有误，请确认版本号、对照组及每条任务的 id / title / query 均已填写。",
      );
      return;
    }

    const seq = ++benchRunSeqRef.current;
    setBenchBusy("run");
    void api.runBenchmark(config, kb.id, checked.data).then(
      (created) => {
        if (benchRunSeqRef.current !== seq || !mountedRef.current) return;
        setBenchBusy(null);
        benchDetailSeqRef.current += 1;
        setBenchParentRun(undefined);
        setBenchDetailRun(created);
        setBenchRunSaved(benchSave);
        setBenchDetailError("");
        setBenchDetailRestricted(null);
        setBenchDetailLoading(false);
        setLocalBenchTaskId(undefined);
        setLocalBenchArm(undefined);
        setBenchSubMode("history");
        setBenchMobilePane("detail");
        if (benchSave) {
          setLocalBenchRunId(created.id);
          setBenchPage(1);
          onSyncRoute?.({
            evalTab: "benchmark",
            runId: created.id,
            taskId: undefined,
            arm: undefined,
          });
          fetchBenchHistory(1, true);
        } else {
          setLocalBenchRunId(undefined);
        }
        onNotify(
          `交付基准对照完成：共 ${created.totalTasks} 个任务`,
          "success",
        );
      },
      (err: unknown) => {
        if (benchRunSeqRef.current !== seq || !mountedRef.current) return;
        const msg = errMsg(err, "运行交付基准失败，请检查配置与任务集");
        setBenchFormError(msg);
        setBenchBusy(null);
        onNotify(msg, "error");
      },
    );
  };

  const applySuiteRunResult = (
    runRes: T.EvalSuiteRunResponse,
    preferredTab: EvalTabKey,
  ) => {
    const routingId =
      runRes.routingRun?.id ?? runRes.evaluationRunId ?? undefined;
    const benchmarkId =
      runRes.benchmarkRun?.id ?? runRes.benchmarkRunId ?? undefined;

    if (runRes.routingRun) {
      routingDetailSeqRef.current += 1;
      setRoutingDetailRun(runRes.routingRun);
      setRoutingDetailError("");
      setRoutingDetailLoading(false);
      setPreviousRoutingRun(undefined);
      setLocalRoutingRunId(routingId);
      setRoutingPage(1);
      fetchRoutingHistory(1, true);
    } else if (routingId) {
      setLocalRoutingRunId(routingId);
      setRoutingDetailError("");
      setPreviousRoutingRun(undefined);
      setRoutingPage(1);
      fetchRoutingHistory(1, true);
    }

    if (runRes.benchmarkRun) {
      benchDetailSeqRef.current += 1;
      setBenchParentRun(undefined);
      setBenchDetailRun(runRes.benchmarkRun);
      setBenchRunSaved(true);
      setBenchDetailError("");
      setBenchDetailRestricted(null);
      setBenchDetailLoading(false);
      setLocalBenchRunId(runRes.benchmarkRun.id);
      setLocalBenchTaskId(undefined);
      setLocalBenchArm(undefined);
      setBenchPage(1);
      fetchBenchHistory(1, true);
    } else if (benchmarkId) {
      setLocalBenchRunId(benchmarkId);
      setLocalBenchTaskId(undefined);
      setLocalBenchArm(undefined);
      setBenchDetailError("");
      setBenchDetailRestricted(null);
      setBenchRunSaved(true);
      setBenchPage(1);
      fetchBenchHistory(1, true);
    }

    const hasRouting = Boolean(runRes.routingRun || routingId);
    const hasBenchmark = Boolean(runRes.benchmarkRun || benchmarkId);
    const targetTab: EvalTabKey =
      preferredTab === "benchmark"
        ? hasBenchmark
          ? "benchmark"
          : "routing"
        : hasRouting
          ? "routing"
          : hasBenchmark
            ? "benchmark"
            : preferredTab;

    setActiveTab(targetTab);
    if (targetTab === "benchmark") {
      setBenchSubMode("history");
      setBenchMobilePane("detail");
      onSyncRoute?.({
        evalTab: "benchmark",
        runId: benchmarkId,
        taskId: undefined,
        arm: undefined,
      });
    } else {
      setRoutingSubMode("history");
      setRoutingMobilePane("detail");
      onSyncRoute?.({
        evalTab: "routing",
        runId: routingId,
      });
    }

    const revShort = runRes.evaluatedRevisionSha.slice(0, 8);
    const runRefs = [
      routingId && `路由 #${routingId.slice(0, 8)}`,
      benchmarkId && `基准 #${benchmarkId.slice(0, 8)}`,
    ].filter(Boolean);
    const refText = runRefs.length ? ` · ${runRefs.join(" / ")}` : "";
    if (runRes.routingRun && !runRes.benchmarkRun) {
      const { passed, total } = runRes.routingRun.scores;
      onNotify(
        `路由评测完成（rev ${revShort}${refText}）：${passed}/${total} 通过`,
        passed === total ? "success" : "info",
      );
      return;
    }
    if (runRes.benchmarkRun && !runRes.routingRun) {
      onNotify(
        `上下文与规划基准评测完成（rev ${revShort}${refText}）：共 ${runRes.benchmarkRun.totalTasks} 个任务`,
        "success",
      );
      return;
    }
    onNotify(`评测集执行完成（rev ${revShort}${refText}）`, "success");
  };

  const upsertSavedSuite = (suite: T.EvalSuite) => {
    const summary: T.EvalSuiteSummary = {
      id: suite.id,
      workspaceId: suite.workspaceId,
      kbId: suite.kbId,
      name: suite.name,
      description: suite.description,
      datasetVersion: suite.datasetVersion,
      generatedFromRevisionSha: suite.generatedFromRevisionSha,
      kind: suite.kind,
      routingCaseCount: suite.routingCases.length,
      benchmarkTaskCount: suite.benchmarkTasks.length,
      positiveCount: suite.positiveCount,
      abstentionCount: suite.abstentionCount,
      leakagePassed: suite.leakageReport.passed,
      leakageErrorCount: suite.leakageReport.findings.filter(
        (f) => f.severity === "error",
      ).length,
      provenance: suite.provenance,
      createdBy: suite.createdBy,
      createdAt: suite.createdAt,
    };
    const isExisting = evalSuites.some((s) => s.id === suite.id);
    setEvalSuites((prev) =>
      [summary, ...prev.filter((s) => s.id !== suite.id)].slice(
        0,
        EVAL_SUITES_PAGE_SIZE,
      ),
    );
    if (!isExisting) setEvalSuitesTotal((n) => n + 1);
    setEvalSuitesLoaded(true);
    setEvalSuitesError("");
  };

  const handleQuickGenerate = (kind: "routing" | "benchmark") => {
    if (!canWrite || suiteActionBusy) return;
    const seq = ++suiteActionSeqRef.current;
    setQuickEvalError("");
    setSuiteActionBusy(
      kind === "routing" ? "generate-routing" : "generate-benchmark",
    );
    const input: Partial<T.GenerateEvalSuiteInput> =
      kind === "routing"
        ? {
            kind: "routing",
            includeAbstentions: true,
            abstentionCount: 2,
            save: true,
            runImmediately: true,
          }
        : {
            kind: "benchmark",
            includeAbstentions: true,
            save: true,
            runImmediately: true,
            executionMode: "deterministic-sim",
          };
    void api.generateEvalSuite(config, kb.id, input).then(
      (res) => {
        if (suiteActionSeqRef.current !== seq || !mountedRef.current) return;
        setSuiteActionBusy(null);
        if (res.saved) {
          if (evalSuitesPage === 1) upsertSavedSuite(res.suite);
          else setEvalSuitesPage(1);
          fetchEvalSuites(1, true);
        }
        if (res.run) {
          applySuiteRunResult(res.run, kind);
        } else {
          onNotify(`已生成评测集「${res.suite.name}」`, "success");
        }
      },
      (err: unknown) => {
        if (suiteActionSeqRef.current !== seq || !mountedRef.current) return;
        const msg = errMsg(
          err,
          kind === "routing"
            ? "一键生成并运行路由冒烟评测失败"
            : "运行上下文与规划基准评测失败",
        );
        setSuiteActionBusy(null);
        setQuickEvalError(msg);
        onNotify(msg, "error");
      },
    );
  };

  const handleRunEvalSuite = (suite: T.EvalSuiteSummary) => {
    if (!canWrite || suiteActionBusy) return;
    const seq = ++suiteActionSeqRef.current;
    setQuickEvalError("");
    setSuiteActionBusy(`run:${suite.id}`);
    const input: Partial<T.RunEvalSuiteInput> =
      suite.kind === "routing"
        ? { save: true }
        : { save: true, executionMode: "deterministic-sim" };
    void api.runEvalSuite(config, kb.id, suite.id, input).then(
      (runRes) => {
        if (suiteActionSeqRef.current !== seq || !mountedRef.current) return;
        setSuiteActionBusy(null);
        const preferredTab: EvalTabKey =
          suite.kind === "benchmark"
            ? "benchmark"
            : suite.kind === "routing"
              ? "routing"
              : activeTab;
        applySuiteRunResult(runRes, preferredTab);
      },
      (err: unknown) => {
        if (suiteActionSeqRef.current !== seq || !mountedRef.current) return;
        const msg = errMsg(err, `运行评测集「${suite.name}」失败`);
        setSuiteActionBusy(null);
        setQuickEvalError(msg);
        onNotify(msg, "error");
      },
    );
  };

  const handleDeleteEvalSuite = (suite: T.EvalSuiteSummary) => {
    if (!canWrite || suiteActionBusy) return;
    const seq = ++suiteActionSeqRef.current;
    setQuickEvalError("");
    setSuiteActionBusy(`delete:${suite.id}`);
    void api.deleteEvalSuite(config, kb.id, suite.id).then(
      () => {
        if (suiteActionSeqRef.current !== seq || !mountedRef.current) return;
        setSuiteActionBusy(null);
        const pageSize =
          evalSuitesPagination?.pageSize ?? EVAL_SUITES_PAGE_SIZE;
        const currentPage = evalSuitesPagination?.page ?? evalSuitesPage;
        const nextTotal = Math.max(
          0,
          Math.max(evalSuitesTotal, evalSuites.length) - 1,
        );
        const remaining = evalSuites.filter((item) => item.id !== suite.id);
        const maxPage = Math.max(1, Math.ceil(nextTotal / pageSize));
        const targetPage =
          remaining.length === 0 && currentPage > 1
            ? Math.min(currentPage - 1, maxPage)
            : Math.min(currentPage, maxPage);
        if (targetPage !== currentPage) {
          setEvalSuites([]);
          setEvalSuitesTotal(nextTotal);
          setEvalSuitesPage(targetPage);
          setEvalSuitesPagination(null);
          fetchEvalSuites(targetPage, false);
        } else {
          setEvalSuites(remaining);
          setEvalSuitesTotal(nextTotal);
          fetchEvalSuites(targetPage, true);
        }
        onNotify(`已删除评测集「${suite.name}」`, "success");
      },
      (err: unknown) => {
        if (suiteActionSeqRef.current !== seq || !mountedRef.current) return;
        setSuiteActionBusy(null);
        if (err instanceof api.ApiClientError && err.status === 409) {
          const detail = err.message.trim();
          const msg = detail
            ? `无法删除评测集「${suite.name}」：已绑定外部同步连接（${detail}）`
            : `无法删除评测集「${suite.name}」：该评测集已绑定外部同步连接，请先解除绑定`;
          setQuickEvalError(msg);
          onNotify(msg, "error");
          return;
        }
        const msg = errMsg(err, `删除评测集「${suite.name}」失败`);
        setQuickEvalError(msg);
        onNotify(msg, "error");
      },
    );
  };

  const handleRerunBenchmark = (input: T.RerunBenchmarkInput) => {
    if (
      !canWrite ||
      !benchRunSaved ||
      benchBusy ||
      !displayedBenchRun ||
      displayedBenchRun.id !== input.parentRunId ||
      (effectiveBenchRunId && input.parentRunId !== effectiveBenchRunId)
    )
      return;
    const seq = ++benchRunSeqRef.current;
    const previousRun = displayedBenchRun;
    setBenchBusy("rerun");
    void api.rerunBenchmark(config, kb.id, input).then(
      (next) => {
        if (benchRunSeqRef.current !== seq || !mountedRef.current) return;
        setBenchBusy(null);
        benchDetailSeqRef.current += 1;
        setBenchParentRun(previousRun);
        setBenchDetailRun(next);
        setBenchRunSaved(true);
        setBenchDetailError("");
        setBenchDetailRestricted(null);
        setBenchDetailLoading(false);
        setLocalBenchRunId(next.id);
        setLocalBenchTaskId(undefined);
        setLocalBenchArm(undefined);
        setBenchPage(1);
        onSyncRoute?.({
          evalTab: "benchmark",
          runId: next.id,
          taskId: undefined,
          arm: undefined,
        });
        fetchBenchHistory(1, true);
        onNotify(
          `定向复跑完成：重跑 ${next.rerunTaskCount ?? 0} / ${next.totalTasks} 个任务`,
          "success",
        );
      },
      (err: unknown) => {
        if (benchRunSeqRef.current !== seq || !mountedRef.current) return;
        const msg = errMsg(err, "复跑受影响任务失败，请重试");
        setBenchBusy(null);
        onNotify(msg, "error");
      },
    );
  };

  const routingTotal = routingHistory?.pagination.total ?? routingItems.length;
  const benchTotal = benchHistory?.pagination.total ?? benchItems.length;
  const headerCount =
    activeTab === "routing"
      ? canWrite && routingHistLoaded
        ? routingTotal
        : undefined
      : benchHistLoaded
        ? benchTotal
        : undefined;

  const routingSampleCases = useMemo(
    () => buildRoutingSampleCases(catalog),
    [catalog],
  );
  const scenarioSelectOptions = useMemo(
    () => [
      { value: "", label: "不应命中" },
      ...catalog.map((c) => ({
        value: c.path,
        label: `${c.domain} / ${c.title}`,
      })),
    ],
    [catalog],
  );

  const routingInitialLoading =
    canWrite &&
    routingHistLoading &&
    !routingHistLoaded &&
    !displayedRoutingRun &&
    !routingDetailError;

  const benchInitialLoading =
    benchHistLoading &&
    !benchHistLoaded &&
    !displayedBenchRun &&
    !displayedSuiteBackedSummary &&
    !benchDetailForbidden &&
    !benchDetailError;

  const evalSuitesPageSize =
    evalSuitesPagination?.pageSize ?? EVAL_SUITES_PAGE_SIZE;
  const evalSuitesTotalCount = Math.max(evalSuitesTotal, evalSuites.length);
  const evalSuitesTotalPages = Math.max(
    1,
    Math.ceil(evalSuitesTotalCount / evalSuitesPageSize),
  );
  const evalSuitesDisplayedPage = Math.min(
    evalSuitesPagination?.page ?? evalSuitesPage,
    evalSuitesTotalPages,
  );
  const evalSuitesHasPrev = evalSuitesDisplayedPage > 1;
  const evalSuitesHasNext = evalSuitesDisplayedPage < evalSuitesTotalPages;
  const evalSuitesRangeStart =
    evalSuites.length > 0
      ? (evalSuitesDisplayedPage - 1) * evalSuitesPageSize + 1
      : 0;
  const evalSuitesRangeEnd =
    evalSuites.length > 0 ? evalSuitesRangeStart + evalSuites.length - 1 : 0;
  const showEvalSuitesPagination =
    evalSuitesTotalPages > 1 || evalSuitesDisplayedPage > 1;

  const routingCanSubmit =
    !routingBusy &&
    (routingJsonMode
      ? Boolean(routingJsonText.trim())
      : routingDrafts.length > 0 &&
        routingDrafts.every(
          (d) =>
            Boolean(d.query.trim()) &&
            (!(d.correct || d.baseline || d.assisted) ||
              Boolean(d.reference.trim())),
        ));

  const benchCanSubmit =
    canWrite &&
    !benchBusy &&
    Boolean(
      datasetVersion.trim() &&
      sutVersion.trim() &&
      evaluatorVersion.trim() &&
      benchArms.length,
    ) &&
    (benchJsonMode
      ? Boolean(benchJson.trim())
      : benchTasks.length > 0 &&
        benchTasks.every(
          (item) =>
            Boolean(item.spec.id.trim()) &&
            Boolean(item.spec.title.trim()) &&
            Boolean(item.spec.query.trim()),
        ));

  return (
    <PageShell>
      <PageHeader
        icon={<I.ListChecks size={17} />}
        title="评测与基准"
        count={headerCount}
        meta={
          <span className="truncate text-[12px] text-[#5C626E]">{kb.name}</span>
        }
      />

      <section
        aria-label="快速评测与已保存评测集"
        className="shrink-0 border-b border-[#e5e7eb] bg-[#fafbfd] px-6 py-2.5 max-[860px]:px-4"
      >
        <div className="overflow-hidden rounded-[10px] border border-[#e5e7eb] bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] border border-[#e5e7eb] bg-[#f4f5fc] text-[#5e6ad2]">
                <I.Sparkles size={13} aria-hidden />
              </span>
              <span className="text-[13px] font-semibold tracking-[-0.01em] text-[#0d0f14]">
                快速评测与评测集
              </span>
              {evalSuitesLoaded && (
                <span className="rounded-[5px] border border-[#e5e7eb] bg-[#f7f8fa] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#5c626e]">
                  共 {evalSuitesTotalCount} 套
                </span>
              )}
              <span className="rounded-[5px] border border-[#e5e7eb] bg-[#fafbfd] px-2 py-0.5 text-[11px] text-[#5c626e]">
                上下文与规划评测 · 确定性仿真
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canWrite ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    disabled={Boolean(suiteActionBusy)}
                    className="border border-transparent bg-[#5e6ad2] text-white shadow-[0_1px_2px_rgba(13,15,20,0.08)] hover:bg-[#4f5bc0] active:bg-[#434eab]"
                    data-agent-confirm="自动生成路由冒烟评测集并立即执行评测"
                    onClick={() => handleQuickGenerate("routing")}
                  >
                    {suiteActionBusy === "generate-routing" ? (
                      <I.Loader2
                        size={12}
                        className="animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <I.Zap size={12} aria-hidden />
                    )}
                    <span>
                      {suiteActionBusy === "generate-routing"
                        ? "生成并运行路由冒烟中…"
                        : "一键生成并运行路由冒烟评测"}
                    </span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={Boolean(suiteActionBusy)}
                    className="border-[#e5e7eb] bg-white text-[#0d0f14] hover:border-[#c8cdd8] hover:bg-[#fafbfd]"
                    title="上下文与规划评测 · 确定性仿真"
                    data-agent-confirm="自动生成上下文与规划基准评测集并以确定性仿真模式立即运行"
                    onClick={() => handleQuickGenerate("benchmark")}
                  >
                    {suiteActionBusy === "generate-benchmark" ? (
                      <I.Loader2
                        size={12}
                        className="animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <I.FlaskConical
                        size={12}
                        className="text-[#5e6ad2]"
                        aria-hidden
                      />
                    )}
                    <span>
                      {suiteActionBusy === "generate-benchmark"
                        ? "运行上下文与规划基准中…"
                        : "按需运行上下文与规划基准评测"}
                    </span>
                  </Button>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11.5px] text-[#5c626e]">
                  <I.Lock size={11} aria-hidden />
                  <span>只读模式 · 可浏览已保存评测集</span>
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="刷新已保存评测集"
                disabled={evalSuitesLoading || evalSuitesRefreshing}
                onClick={() => fetchEvalSuites(evalSuitesPage, true)}
              >
                <I.RefreshCw
                  size={12}
                  className={cn(
                    (evalSuitesLoading || evalSuitesRefreshing) &&
                      "animate-spin",
                  )}
                  aria-hidden
                />
              </Button>
            </div>
          </div>

          {quickEvalError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 border-t border-[#fecdca] bg-[#fef3f2] px-3.5 py-2 text-xs text-[#b42318]"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                {quickEvalError}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="关闭快速评测错误提示"
                className="size-6 text-[#b42318] hover:bg-[#fee4e2] hover:text-[#b42318]"
                onClick={() => setQuickEvalError("")}
              >
                <I.X size={12} aria-hidden />
              </Button>
            </div>
          )}

          <div className="border-t border-[#e5e7eb]">
            {evalSuitesLoading && !evalSuites.length ? (
              <div className="flex items-center gap-2 px-3.5 py-2 text-xs text-[#5c626e]">
                <I.Loader2 size={12} className="animate-spin" aria-hidden />
                <span>正在加载已保存评测集…</span>
              </div>
            ) : evalSuitesError && !evalSuites.length ? (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs text-[#b42318]">
                <span className="min-w-0 flex-1">{evalSuitesError}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 border-[#e5e7eb]"
                  onClick={() => fetchEvalSuites(evalSuitesPage, false)}
                >
                  重试
                </Button>
              </div>
            ) : !evalSuites.length ? (
              <div className="px-3.5 py-2 text-xs text-[#5c626e]">
                {canWrite
                  ? "尚无已保存评测集；点击上方一键操作可按当前知识库版本自动生成并保存。"
                  : "当前知识库尚无已保存评测集。"}
              </div>
            ) : (
              <>
                {evalSuitesError && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-2 border-b border-[#fecdca] bg-[#fef3f2] px-3.5 py-2 text-xs text-[#b42318]"
                  >
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {evalSuitesError}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6 border-[#fecdca] bg-white text-[#b42318] hover:bg-[#fee4e2]"
                      onClick={() => fetchEvalSuites(evalSuitesPage, false)}
                    >
                      重试
                    </Button>
                  </div>
                )}
                <div
                  aria-label="已保存评测集列表"
                  className="max-h-[136px] divide-y divide-[#e5e7eb] overflow-y-auto overscroll-contain"
                >
                  {evalSuites.map((suite) => {
                    const isActiveSuite =
                      (activeTab === "routing" &&
                        displayedRoutingRun?.suiteId === suite.id) ||
                      (activeTab === "benchmark" &&
                        (displayedBenchRun?.suiteId ??
                          displayedSuiteBackedSummary?.suiteId) === suite.id);
                    const runningThis = suiteActionBusy === `run:${suite.id}`;
                    const deletingThis =
                      suiteActionBusy === `delete:${suite.id}`;
                    return (
                      <div
                        key={suite.id}
                        className={cn(
                          "flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 text-xs transition-colors duration-150",
                          isActiveSuite
                            ? "bg-[#f4f5fc]"
                            : "bg-white hover:bg-[#fafbfd]",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                          <span
                            className="max-w-[240px] truncate font-medium text-[#0d0f14]"
                            title={suite.name}
                          >
                            {suite.name}
                          </span>
                          <Badge
                            variant="outline"
                            className="border-[#e5e7eb] bg-[#fafbfd] text-[11px] font-normal text-[#474b54]"
                          >
                            {EVAL_SUITE_KIND_LABELS[suite.kind]}
                          </Badge>
                          <span className="font-mono text-[11px] text-[#5c626e]">
                            {suite.datasetVersion}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-[#5c626e]">
                            正向 {suite.positiveCount} / 拒答{" "}
                            {suite.abstentionCount}
                          </span>
                          <Badge
                            variant={
                              suite.leakagePassed ? "success" : "destructive"
                            }
                            title={
                              suite.leakagePassed
                                ? "防泄露检查通过"
                                : `检测到 ${suite.leakageErrorCount} 处泄露违规`
                            }
                            className="text-[11px]"
                          >
                            {suite.leakagePassed ? (
                              <I.ShieldCheck size={11} aria-hidden />
                            ) : (
                              <I.ShieldAlert size={11} aria-hidden />
                            )}
                            <span>
                              {suite.leakagePassed ? "无泄露" : "存在泄露"}
                            </span>
                          </Badge>
                          <span
                            title={`生成基线修订：${suite.generatedFromRevisionSha}`}
                            className="inline-flex items-center gap-1 rounded-[5px] border border-[#e5e7eb] bg-[#fafbfd] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[#5c626e]"
                          >
                            <I.GitCommitHorizontal size={10} aria-hidden />
                            <span>
                              {suite.generatedFromRevisionSha.slice(0, 8)}
                            </span>
                          </span>
                        </div>

                        {canWrite && (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={Boolean(suiteActionBusy)}
                              className="h-6 border-[#e5e7eb] bg-white px-2 text-[11.5px] text-[#0d0f14] hover:border-[#5e6ad2]/50 hover:text-[#5e6ad2]"
                              aria-label={`运行评测集 ${suite.name}`}
                              onClick={() => handleRunEvalSuite(suite)}
                            >
                              {runningThis ? (
                                <I.Loader2
                                  size={11}
                                  className="animate-spin"
                                  aria-hidden
                                />
                              ) : (
                                <I.Play size={11} aria-hidden />
                              )}
                              <span>{runningThis ? "运行中…" : "运行"}</span>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={Boolean(suiteActionBusy)}
                              className="h-6 px-2 text-[11.5px] text-[#5c626e] hover:bg-[#fef3f2] hover:text-[#b42318]"
                              aria-label={`删除评测集 ${suite.name}`}
                              data-agent-confirm={`删除评测集「${suite.name}」`}
                              onClick={() => handleDeleteEvalSuite(suite)}
                            >
                              {deletingThis ? (
                                <I.Loader2
                                  size={11}
                                  className="animate-spin"
                                  aria-hidden
                                />
                              ) : (
                                <I.Trash2 size={11} aria-hidden />
                              )}
                              <span>{deletingThis ? "删除中…" : "删除"}</span>
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                {showEvalSuitesPagination && (
                  <div
                    aria-label="已保存评测集分页"
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e5e7eb] bg-[#fafbfd] px-3.5 py-2 text-xs tabular-nums text-[#5c626e]"
                  >
                    <span>
                      第{" "}
                      {evalSuitesRangeStart === evalSuitesRangeEnd
                        ? evalSuitesRangeStart
                        : `${evalSuitesRangeStart}–${evalSuitesRangeEnd}`}{" "}
                      套 · 共 {evalSuitesTotalCount} 套
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-6 border-[#e5e7eb] bg-white px-2 text-[11.5px] text-[#0d0f14] hover:border-[#c8cdd8] hover:bg-[#fafbfd]"
                        disabled={
                          evalSuitesLoading ||
                          evalSuitesRefreshing ||
                          Boolean(suiteActionBusy) ||
                          !evalSuitesHasPrev
                        }
                        onClick={() => {
                          const nextPage = Math.max(
                            1,
                            evalSuitesDisplayedPage - 1,
                          );
                          setEvalSuitesPage(nextPage);
                          fetchEvalSuites(nextPage, false);
                        }}
                      >
                        上一页
                      </Button>
                      <span className="font-mono text-[11.5px]">
                        {evalSuitesDisplayedPage} / {evalSuitesTotalPages}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="h-6 border-[#e5e7eb] bg-white px-2 text-[11.5px] text-[#0d0f14] hover:border-[#c8cdd8] hover:bg-[#fafbfd]"
                        disabled={
                          evalSuitesLoading ||
                          evalSuitesRefreshing ||
                          Boolean(suiteActionBusy) ||
                          !evalSuitesHasNext
                        }
                        onClick={() => {
                          const nextPage = Math.min(
                            evalSuitesTotalPages,
                            evalSuitesDisplayedPage + 1,
                          );
                          setEvalSuitesPage(nextPage);
                          fetchEvalSuites(nextPage, false);
                        }}
                      >
                        下一页
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      <Tabs
        value={activeTab}
        onValueChange={handleTopTabChange}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-[#E4E6EB] bg-white px-6 max-[860px]:px-4">
          <TabsList
            variant="underline"
            aria-label="评测与基准工作台视图"
            className="gap-1"
          >
            <TabsTab variant="underline" value="routing">
              <I.Compass size={14} aria-hidden />
              <span>四层路由评测</span>
              {canWrite && routingHistLoaded && routingTotal > 0 && (
                <span className="rounded-[5px] border border-[#E4E6EB] bg-[#F2F4F7] px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums text-[#5C626E]">
                  {routingTotal}
                </span>
              )}
            </TabsTab>
            <TabsTab variant="underline" value="benchmark">
              <I.FlaskConical size={14} aria-hidden />
              <span>交付基准对照</span>
              {benchHistLoaded && benchTotal > 0 && (
                <span className="rounded-[5px] border border-[#E4E6EB] bg-[#F2F4F7] px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums text-[#5C626E]">
                  {benchTotal}
                </span>
              )}
            </TabsTab>
          </TabsList>
        </div>

        <TabsPanel
          value="routing"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <Tabs
            value={routingSubMode}
            onValueChange={(val) => {
              if (val !== "history" && val !== "run") return;
              setRoutingSubMode(val);
              setRoutingFormError("");
              if (val === "run") {
                onSyncRoute?.({ evalTab: "routing", runId: undefined });
              } else {
                onSyncRoute?.({
                  evalTab: "routing",
                  runId: effectiveRoutingRunId,
                });
              }
            }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="flex min-h-[44px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#ECEEF2] bg-[#FAFBFD] px-6 py-1.5 max-[860px]:px-4">
              <TabsList variant="pill" aria-label="四层路由评测模式">
                <TabsTab variant="pill" value="history">
                  <I.History size={13} aria-hidden />
                  <span>历史记录</span>
                </TabsTab>
                <TabsTab variant="pill" value="run">
                  <I.Play size={13} aria-hidden />
                  <span>运行评测</span>
                </TabsTab>
              </TabsList>
              {!canWrite && (
                <span className="inline-flex items-center gap-1.5 text-xs text-[#5C626E]">
                  <I.Lock size={12} aria-hidden />
                  <span>
                    只读模式：可运行临时路由评测，查看与保存历史需要编辑权限
                  </span>
                </span>
              )}
            </div>

            <TabsPanel
              value="history"
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {!canWrite ? (
                <PageState
                  icon={<I.Lock size={20} />}
                  title="查看路由评测历史需要编辑权限"
                  description="当前账号为只读权限（需要 page:write 才能读取或保存四层路由评测历史）。您可以直接运行临时四层路由评测，或切换到「交付基准对照」只读查阅基准运行详情。"
                >
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setRoutingSubMode("run")}
                  >
                    <I.Play size={14} aria-hidden />
                    <span>前往运行临时评测</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleTopTabChange("benchmark")}
                  >
                    <I.FlaskConical size={14} aria-hidden />
                    <span>查看交付基准对照</span>
                  </Button>
                </PageState>
              ) : routingInitialLoading ? (
                <PageLoading variant="split" label="正在加载路由评测历史" />
              ) : routingHistError &&
                !routingItems.length &&
                !displayedRoutingRun ? (
                <PageState
                  title="未能加载四层路由评测历史"
                  description={routingHistError}
                  retry={() => setRoutingHistAttempt((n) => n + 1)}
                />
              ) : (
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  <aside
                    aria-label="四层路由评测历史列表"
                    className={cn(
                      "flex min-h-0 w-[280px] shrink-0 flex-col border-r border-[#E4E6EB] bg-[#FAFBFD] max-md:w-full max-md:border-r-0 xl:w-[300px]",
                      routingMobilePane === "detail" &&
                        (displayedRoutingRun ||
                          routingDetailError ||
                          routingDetailPending) &&
                        "max-md:hidden",
                    )}
                  >
                    <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#ECEEF2] px-3.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[#474B54]">
                          历史记录
                        </span>
                        <span className="rounded-[5px] border border-[#E4E6EB] bg-[#F2F4F7] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#5C626E]">
                          {routingTotal}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="刷新路由评测历史"
                        disabled={routingHistLoading || routingHistRefreshing}
                        onClick={() => fetchRoutingHistory(routingPage, true)}
                      >
                        <I.RefreshCw
                          size={13}
                          className={cn(
                            (routingHistLoading || routingHistRefreshing) &&
                              "animate-spin",
                          )}
                          aria-hidden
                        />
                      </Button>
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
                      {!routingItems.length ? (
                        <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
                          <div className="flex size-10 items-center justify-center rounded-[10px] border border-[#E4E6EB] bg-[#F7F8FA] text-[#5C626E]">
                            <I.Compass size={18} aria-hidden />
                          </div>
                          <p className="m-0 text-[13px] font-medium text-[#0F0F10]">
                            尚无已保存的路由评测
                          </p>
                          <p className="m-0 text-xs leading-5 text-[#5C626E]">
                            切换到「运行评测」并勾选保存记录，即可按版本持续回归四层路由精度。
                          </p>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setRoutingSubMode("run")}
                          >
                            前往运行评测
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {routingItems.map((item) => {
                            const id = item.id ?? item.createdAt;
                            const isSelected =
                              Boolean(item.id) &&
                              effectiveRoutingRunId === item.id;
                            return (
                              <Button
                                key={id}
                                type="button"
                                variant="ghost"
                                disabled={!item.id}
                                aria-current={isSelected ? "true" : undefined}
                                onClick={() => {
                                  if (item.id) selectRoutingRun(item.id);
                                }}
                                className={cn(
                                  "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-[6px] border px-3 py-2.5 text-left font-normal active:scale-100 motion-reduce:transition-none",
                                  isSelected
                                    ? "border-[#C9DDFE] bg-[#EEF4FF] text-[#0F0F10] hover:bg-[#EEF4FF]"
                                    : "border-transparent bg-transparent text-[#0F0F10] hover:border-[#ECEEF2] hover:bg-white",
                                )}
                              >
                                <div className="flex w-full items-center justify-between gap-2">
                                  <span
                                    className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#0F0F10]"
                                    title={item.name}
                                  >
                                    {item.name}
                                  </span>
                                  <Badge
                                    variant={
                                      item.scores.passed === item.scores.total
                                        ? "success"
                                        : "warning"
                                    }
                                    className="tabular-nums"
                                  >
                                    {item.scores.passed}/{item.scores.total}
                                  </Badge>
                                </div>
                                <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-[#5C626E]">
                                  <span>F1 {pct(item.scores.f1)}</span>
                                  {(item.scores.abstentionTotal ?? 0) > 0 && (
                                    <span>
                                      拒答 {item.scores.abstentionPassed ?? 0}/
                                      {item.scores.abstentionTotal}
                                    </span>
                                  )}
                                  <span>
                                    {formatTokenCount(item.scores.tokens)} tok
                                  </span>
                                  <time
                                    dateTime={item.createdAt}
                                    title={new Date(
                                      item.createdAt,
                                    ).toLocaleString("zh-CN")}
                                    className="ml-auto text-[#666B76]"
                                  >
                                    {formatRelativeTime(item.createdAt)}
                                  </time>
                                </div>
                                <div className="truncate text-[11px] text-[#666B76]">
                                  {item.actor} · 版本{" "}
                                  {item.revision.slice(0, 8)}
                                </div>
                                {(item.suiteId ||
                                  item.evaluatedRevisionSha) && (
                                  <div className="flex w-full flex-wrap items-center gap-1">
                                    <RunSuiteRevisionBadges
                                      suiteId={item.suiteId}
                                      evaluatedRevisionSha={
                                        item.evaluatedRevisionSha
                                      }
                                      suiteName={
                                        item.suiteId
                                          ? suiteNameById.get(item.suiteId)
                                          : undefined
                                      }
                                      compact
                                    />
                                  </div>
                                )}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {routingHistory &&
                      routingHistory.pagination.totalPages > 1 && (
                        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#ECEEF2] px-3 py-2 text-xs tabular-nums text-[#5C626E]">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={
                              routingHistLoading ||
                              !routingHistory.pagination.hasPrev
                            }
                            onClick={() => {
                              const nextPage = Math.max(1, routingPage - 1);
                              setRoutingPage(nextPage);
                              fetchRoutingHistory(nextPage, false);
                            }}
                          >
                            上一页
                          </Button>
                          <span>
                            {routingHistory.pagination.page} /{" "}
                            {routingHistory.pagination.totalPages}
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={
                              routingHistLoading ||
                              !routingHistory.pagination.hasNext
                            }
                            onClick={() => {
                              const nextPage = routingPage + 1;
                              setRoutingPage(nextPage);
                              fetchRoutingHistory(nextPage, false);
                            }}
                          >
                            下一页
                          </Button>
                        </div>
                      )}
                  </aside>

                  <section
                    aria-label="四层路由评测详情面板"
                    className={cn(
                      "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-white",
                      routingMobilePane === "list" &&
                        routingItems.length > 0 &&
                        "max-md:hidden",
                    )}
                  >
                    {routingDetailError ? (
                      <div className="flex min-h-0 flex-1 flex-col">
                        <div className="flex items-center border-b border-[#ECEEF2] px-4 py-2.5 md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setRoutingMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            <span>返回历史列表</span>
                          </Button>
                        </div>
                        <PageState
                          icon={<I.AlertTriangle size={20} />}
                          title="无法打开该路由评测记录"
                          description={
                            effectiveRoutingRunId
                              ? `${routingDetailError}（记录标识：${middleTruncate(effectiveRoutingRunId, 32)}）`
                              : routingDetailError
                          }
                          retry={() => setRoutingDetailRetryNonce((n) => n + 1)}
                        >
                          <Button
                            type="button"
                            size="sm"
                            onClick={() =>
                              selectRoutingRun(routingItems[0]?.id, true)
                            }
                          >
                            {routingItems.length > 0
                              ? "查看最新评测"
                              : "返回历史列表"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setRoutingSubMode("run")}
                          >
                            新建路由评测
                          </Button>
                        </PageState>
                      </div>
                    ) : routingDetailPending ? (
                      <PageLoading
                        variant="list"
                        label="正在加载路由评测详情"
                      />
                    ) : !displayedRoutingRun ? (
                      <PageState
                        icon={<I.Compass size={20} />}
                        title="尚未产生四层路由评测"
                        description="使用真实业务问题检验业务域、场景、仓库与核心链路四层路由精度与必需事实命中率。"
                      >
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setRoutingSubMode("run")}
                        >
                          <I.Play size={14} aria-hidden />
                          <span>新建路由评测</span>
                        </Button>
                      </PageState>
                    ) : (
                      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-6 py-5 max-[860px]:px-4">
                        <div className="flex items-center md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="-ml-2"
                            onClick={() => setRoutingMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            <span>返回历史列表</span>
                          </Button>
                        </div>
                        <RoutingRunDetail
                          key={
                            displayedRoutingRun.id ??
                            displayedRoutingRun.createdAt
                          }
                          run={displayedRoutingRun}
                          previous={previousRoutingRun}
                          canWrite={canWrite}
                          replaying={routingBusy === "replay"}
                          catalogByPath={catalogByPath}
                          suiteNameById={suiteNameById}
                          onReplay={handleReplayRoutingEval}
                          onOpenScenario={openScenarioLink}
                          onOpenWiki={openWikiLink}
                        />
                      </div>
                    )}
                  </section>
                </div>
              )}
            </TabsPanel>

            <TabsPanel
              value="run"
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white"
            >
              <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-6 py-6 max-[860px]:px-4">
                <form
                  aria-label="运行四层路由评测"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleRunRoutingEval();
                  }}
                  className="flex flex-col gap-4"
                >
                  <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] p-3">
                    <span className="text-[13px] font-semibold text-[#0F0F10]">
                      评测用例集
                    </span>
                    <div className="inline-flex rounded-[7px] border border-[#E4E6EB] bg-white p-0.5">
                      <Button
                        type="button"
                        variant={!routingJsonMode ? "secondary" : "ghost"}
                        size="xs"
                        disabled={Boolean(routingBusy)}
                        onClick={() => handleToggleRoutingJson(false)}
                      >
                        结构化编辑 ({routingDrafts.length})
                      </Button>
                      <Button
                        type="button"
                        variant={routingJsonMode ? "secondary" : "ghost"}
                        size="xs"
                        disabled={Boolean(routingBusy)}
                        onClick={() => handleToggleRoutingJson(true)}
                      >
                        JSON 编辑
                      </Button>
                    </div>

                    <input
                      ref={routingFileRef}
                      type="file"
                      aria-label="导入路由评测任务集 JSON"
                      className="hidden"
                      disabled={Boolean(routingBusy)}
                      accept=".json,application/json"
                      onChange={(e) => {
                        const chosen = e.target.files?.[0];
                        if (chosen) handleImportRoutingFile(chosen);
                        e.target.value = "";
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="ml-auto"
                      disabled={Boolean(routingBusy)}
                      onClick={() => routingFileRef.current?.click()}
                    >
                      <I.FileUp size={13} aria-hidden />
                      <span>导入任务集</span>
                    </Button>
                    <JsonDownloadButton
                      data={routingSampleCases}
                      filename="routing-eval-sample"
                      label="下载样例"
                    />
                  </div>

                  {routingJsonMode ? (
                    <div className="flex flex-col gap-1.5">
                      <Textarea
                        aria-label="路由评测用例 JSON"
                        rows={12}
                        className="font-mono text-xs leading-5"
                        disabled={Boolean(routingBusy)}
                        value={routingJsonText}
                        onValueChange={setRoutingJsonText}
                        placeholder='[{"query":"退款回调如何幂等处理？","expected":["scenarios/refund.md"],"expectedDomains":["domains/refund.md"]}]'
                      />
                      <p className="m-0 text-xs text-[#5C626E]">
                        提交 ScenarioCases JSON 数组；支持 query / expected /
                        expectedDomains / expectedRepos / expectedChains /
                        requiredPages / requiredFacts / strictLevels /
                        observation。
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {routingDrafts.map((draft, idx) => {
                        const primaryPath = draft.expected[0] ?? "";
                        const primaryScenario = primaryPath
                          ? catalogByPath.get(primaryPath)
                          : undefined;
                        const levelGtCount = [
                          draft.expectedDomains !== undefined,
                          draft.expectedRepos !== undefined,
                          draft.expectedChains !== undefined,
                          Boolean(draft.repository?.trim()),
                          Boolean(draft.activeFiles?.length),
                        ].filter(Boolean).length;
                        const hasMeasured = Boolean(
                          draft.correct || draft.baseline || draft.assisted,
                        );
                        const updateDraft = (
                          patch: Partial<RoutingCaseDraft>,
                        ) =>
                          setRoutingDrafts((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, ...patch } : item,
                            ),
                          );
                        const sampleRepos = (
                          primaryScenario?.repoBaselines ?? []
                        )
                          .map((b) => b.repository.trim())
                          .filter(Boolean);
                        const sampleChains = (
                          primaryScenario?.chains ?? []
                        ).map((c) => c.id);

                        return (
                          <div
                            key={draft.uid}
                            className="flex flex-col gap-3 rounded-[10px] border border-[#E4E6EB] bg-white p-4"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge
                                variant="secondary"
                                className="tabular-nums"
                              >
                                用例 {idx + 1}
                              </Badge>
                              {primaryScenario && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  disabled={Boolean(routingBusy)}
                                  onClick={() =>
                                    updateDraft({
                                      query: draft.query.trim()
                                        ? draft.query
                                        : (primaryScenario.aliases[0] ??
                                          primaryScenario.title),
                                      expectedDomains: [
                                        primaryScenario.domainPath,
                                      ],
                                      expectedRepos: sampleRepos.length
                                        ? sampleRepos
                                        : undefined,
                                      expectedChains: sampleChains.length
                                        ? sampleChains
                                        : undefined,
                                    })
                                  }
                                >
                                  从预期场景填充四层真值
                                </Button>
                              )}
                              <label
                                className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-[#474B54]"
                                title="开启后，业务域、仓库或核心链路任意一层未匹配即判定该用例未通过"
                              >
                                <Checkbox
                                  aria-label={`用例 ${idx + 1} 严格 4 层匹配`}
                                  checked={Boolean(draft.strictLevels)}
                                  disabled={Boolean(routingBusy)}
                                  onCheckedChange={(v) =>
                                    updateDraft({
                                      strictLevels: v ? true : undefined,
                                    })
                                  }
                                />
                                <span>严格 4 层匹配</span>
                              </label>
                              {routingDrafts.length > 1 && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="ml-auto text-[#5C626E] hover:text-[#B42318]"
                                  disabled={Boolean(routingBusy)}
                                  aria-label={`删除用例 ${idx + 1}`}
                                  onClick={() =>
                                    setRoutingDrafts((prev) =>
                                      prev.filter((_, i) => i !== idx),
                                    )
                                  }
                                >
                                  <I.Trash2 size={13} aria-hidden />
                                  <span>删除</span>
                                </Button>
                              )}
                            </div>

                            <div className="grid grid-cols-1 gap-3 md:grid-cols-[1.5fr_1fr]">
                              <label className={FIELD_CLS}>
                                业务任务
                                <Input
                                  aria-label={`用例 ${idx + 1} 业务任务`}
                                  disabled={Boolean(routingBusy)}
                                  placeholder="输入用户或 Agent 实际提出的问题"
                                  value={draft.query}
                                  onValueChange={(v) =>
                                    updateDraft({ query: v })
                                  }
                                />
                              </label>
                              <div className={FIELD_CLS}>
                                <span>预期场景</span>
                                <Select<string>
                                  items={scenarioSelectOptions}
                                  value={primaryPath}
                                  disabled={Boolean(routingBusy)}
                                  onValueChange={(v) => {
                                    if (v !== null)
                                      updateDraft({
                                        expected: v ? [v] : [],
                                      });
                                  }}
                                >
                                  <SelectTrigger
                                    aria-label={`用例 ${idx + 1} 预期场景`}
                                    className="h-8 w-full bg-white text-xs"
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {scenarioSelectOptions.map((o) => (
                                      <SelectItem key={o.value} value={o.value}>
                                        {o.label}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            {primaryPath && (
                              <div className="flex flex-wrap items-center gap-3">
                                <div className="min-w-0 flex-1 basis-56">
                                  <CsvInput
                                    ariaLabel={`用例 ${idx + 1} 必需事实`}
                                    disabled={Boolean(routingBusy)}
                                    placeholder="必需事实（选填，逗号分隔）"
                                    value={draft.requiredFacts}
                                    onChange={(next) =>
                                      updateDraft({ requiredFacts: next })
                                    }
                                  />
                                </div>
                                <label className="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-[#474B54]">
                                  <Checkbox
                                    aria-label={`用例 ${idx + 1} 核对全部关联文档`}
                                    checked={draft.requireSteps}
                                    disabled={Boolean(routingBusy)}
                                    onCheckedChange={(v) =>
                                      updateDraft({ requireSteps: Boolean(v) })
                                    }
                                  />
                                  <span>核对全部关联文档</span>
                                </label>
                              </div>
                            )}

                            <Collapsible>
                              <CollapsibleTrigger>
                                <I.Layers size={12} aria-hidden />
                                <span>
                                  四层路由真值（业务域 / 仓库 / 核心链路
                                  {levelGtCount
                                    ? ` · 已填 ${levelGtCount} 项`
                                    : "，选填"}
                                  ）
                                </span>
                              </CollapsibleTrigger>
                              <CollapsiblePanel>
                                <div className="grid grid-cols-1 gap-2.5 py-1 md:grid-cols-3">
                                  {ROUTING_LEVEL_FIELDS.map(
                                    ([key, label, placeholder]) => {
                                      const value = draft[key];
                                      const isExplicitEmpty =
                                        value !== undefined &&
                                        value.length === 0;
                                      return (
                                        <div key={key} className={FIELD_CLS}>
                                          <div className="flex min-h-[20px] flex-wrap items-center justify-between gap-1.5">
                                            <span>{label}</span>
                                            {isExplicitEmpty ? (
                                              <span className="inline-flex items-center gap-1">
                                                <Badge
                                                  variant="accent"
                                                  className="px-1.5 py-0 font-mono text-[10.5px] leading-[18px]"
                                                >
                                                  显式空集 []
                                                </Badge>
                                                <button
                                                  type="button"
                                                  disabled={Boolean(
                                                    routingBusy,
                                                  )}
                                                  aria-label={`清除用例 ${idx + 1} ${label}为不限制`}
                                                  title="清除为不限制（省略该字段）"
                                                  className="cursor-pointer rounded-[4px] px-1 py-0 text-[11px] leading-[18px] font-normal text-[#5C626E] transition-colors hover:bg-[#F2F4F7] hover:text-[#0F0F10] disabled:pointer-events-none disabled:opacity-50"
                                                  onClick={() =>
                                                    updateDraft({
                                                      [key]: undefined,
                                                    })
                                                  }
                                                >
                                                  不限制
                                                </button>
                                              </span>
                                            ) : value === undefined ? (
                                              <button
                                                type="button"
                                                disabled={Boolean(routingBusy)}
                                                aria-label={`将用例 ${idx + 1} ${label}设为显式空集`}
                                                title="显式要求该层级返回空集 []"
                                                className="cursor-pointer rounded-[4px] px-1 py-0 text-[11px] leading-[18px] font-normal text-[#5C626E] transition-colors hover:bg-[#F2F4F7] hover:text-[#0F0F10] disabled:pointer-events-none disabled:opacity-50"
                                                onClick={() =>
                                                  updateDraft({ [key]: [] })
                                                }
                                              >
                                                设为空集 []
                                              </button>
                                            ) : null}
                                          </div>
                                          <CsvInput
                                            ariaLabel={`用例 ${idx + 1} ${label}`}
                                            disabled={Boolean(routingBusy)}
                                            placeholder={
                                              isExplicitEmpty
                                                ? "显式空集 []（要求无命中）"
                                                : placeholder
                                            }
                                            preserveEmpty
                                            value={value}
                                            onChange={(next) =>
                                              updateDraft({ [key]: next })
                                            }
                                          />
                                        </div>
                                      );
                                    },
                                  )}
                                  <label className={FIELD_CLS}>
                                    上下文仓库（选填）
                                    <Input
                                      aria-label={`用例 ${idx + 1} 上下文仓库`}
                                      disabled={Boolean(routingBusy)}
                                      placeholder="如 org/payments"
                                      value={draft.repository ?? ""}
                                      onValueChange={(v) =>
                                        updateDraft({
                                          repository: v || undefined,
                                        })
                                      }
                                    />
                                  </label>
                                  <label className={FIELD_CLS}>
                                    活跃文件（选填）
                                    <CsvInput
                                      ariaLabel={`用例 ${idx + 1} 活跃文件`}
                                      disabled={Boolean(routingBusy)}
                                      placeholder="如 src/refund/callback.ts"
                                      value={draft.activeFiles}
                                      onChange={(next) =>
                                        updateDraft({ activeFiles: next })
                                      }
                                    />
                                  </label>
                                  <label className={FIELD_CLS}>
                                    必需页面（选填）
                                    <CsvInput
                                      ariaLabel={`用例 ${idx + 1} 必需页面`}
                                      disabled={Boolean(routingBusy)}
                                      placeholder="如 specs/refund-api.md"
                                      value={draft.requiredPages}
                                      onChange={(next) =>
                                        updateDraft({ requiredPages: next })
                                      }
                                    />
                                  </label>
                                </div>
                              </CollapsiblePanel>
                            </Collapsible>

                            <Collapsible>
                              <CollapsibleTrigger>
                                <I.ClipboardCheck size={12} aria-hidden />
                                <span>
                                  补充人工判定与任务对照
                                  {hasMeasured ? " · 已填写" : "（选填）"}
                                </span>
                              </CollapsibleTrigger>
                              <CollapsiblePanel>
                                <div className="flex flex-col gap-2.5 py-1">
                                  <p className="m-0 text-xs text-[#5C626E]">
                                    填写同一任务在相同模型、代码版本和验收条件下的结果；未测试的项目保持「未记录」。
                                  </p>
                                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                                    {(
                                      [
                                        [
                                          "correct",
                                          "回答是否正确",
                                          REVIEW_OPTIONS_CORRECT,
                                        ],
                                        [
                                          "baseline",
                                          "无知识库",
                                          REVIEW_OPTIONS_TASK,
                                        ],
                                        [
                                          "assisted",
                                          "接入知识库",
                                          REVIEW_OPTIONS_TASK,
                                        ],
                                      ] as const
                                    ).map(([key, label, opts]) => (
                                      <div key={key} className={FIELD_CLS}>
                                        <span>{label}</span>
                                        <Select<TriBool>
                                          items={[...opts]}
                                          value={draft[key]}
                                          disabled={Boolean(routingBusy)}
                                          onValueChange={(v) => {
                                            if (v !== null)
                                              updateDraft({ [key]: v });
                                          }}
                                        >
                                          <SelectTrigger
                                            aria-label={`用例 ${idx + 1} ${label}`}
                                            className="h-8 w-full bg-white text-xs"
                                          >
                                            <SelectValue />
                                          </SelectTrigger>
                                          <SelectContent>
                                            {opts.map((o) => (
                                              <SelectItem
                                                key={o.value}
                                                value={o.value}
                                              >
                                                {o.label}
                                              </SelectItem>
                                            ))}
                                          </SelectContent>
                                        </Select>
                                      </div>
                                    ))}
                                  </div>
                                  {hasMeasured && (
                                    <label className={FIELD_CLS}>
                                      验收依据
                                      <Input
                                        aria-label={`用例 ${idx + 1} 验收依据`}
                                        disabled={Boolean(routingBusy)}
                                        placeholder="填写评审结论或记录编号"
                                        value={draft.reference}
                                        onValueChange={(v) =>
                                          updateDraft({ reference: v })
                                        }
                                      />
                                    </label>
                                  )}
                                </div>
                              </CollapsiblePanel>
                            </Collapsible>
                          </div>
                        );
                      })}

                      <div>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={Boolean(routingBusy)}
                          onClick={() =>
                            setRoutingDrafts((prev) => [
                              ...prev,
                              createEmptyRoutingDraft(),
                            ])
                          }
                        >
                          <I.Plus size={13} aria-hidden />
                          <span>添加用例</span>
                        </Button>
                      </div>
                    </div>
                  )}

                  {routingFormError && (
                    <p
                      role="alert"
                      className="m-0 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]"
                    >
                      {routingFormError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] px-4 py-3">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-[#474B54]">
                      <span>Token 预算</span>
                      <Input
                        aria-label="路由评测 Token 预算"
                        className="w-24"
                        disabled={Boolean(routingBusy)}
                        placeholder="6000"
                        value={routingMaxTokens}
                        onValueChange={setRoutingMaxTokens}
                      />
                    </label>

                    {canWrite ? (
                      <>
                        <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13px] text-[#0F0F10]">
                          <Checkbox
                            aria-label="保存评测记录"
                            checked={routingSave}
                            disabled={Boolean(routingBusy)}
                            onCheckedChange={(v) => setRoutingSave(Boolean(v))}
                          />
                          <span>保存记录</span>
                        </label>
                        {routingSave && (
                          <Input
                            aria-label="记录名称"
                            placeholder="记录名称（选填）"
                            className="w-48"
                            disabled={Boolean(routingBusy)}
                            value={routingRunName}
                            onValueChange={setRoutingRunName}
                          />
                        )}
                      </>
                    ) : (
                      <span className="text-xs text-[#5C626E]">
                        当前为只读权限，将执行临时评测（不保存记录）
                      </span>
                    )}

                    <Button
                      type="submit"
                      size="sm"
                      className="ml-auto min-w-[116px] justify-center"
                      disabled={!routingCanSubmit}
                      data-agent-confirm={
                        canWrite && routingSave
                          ? "运行四层路由评测并保存记录"
                          : undefined
                      }
                    >
                      {routingBusy === "evaluate" ? (
                        <I.Loader2
                          size={14}
                          className="animate-spin"
                          aria-hidden
                        />
                      ) : (
                        <I.Play size={14} aria-hidden />
                      )}
                      <span>
                        {routingBusy === "evaluate" ? "评测中…" : "运行评测"}
                      </span>
                    </Button>
                  </div>
                </form>

                {ephemeralRoutingRun && (
                  <div className="border-t border-[#ECEEF2] pt-5">
                    <RoutingRunDetail
                      run={ephemeralRoutingRun}
                      canWrite={canWrite}
                      replaying={false}
                      catalogByPath={catalogByPath}
                      suiteNameById={suiteNameById}
                      onReplay={handleReplayRoutingEval}
                      onOpenScenario={openScenarioLink}
                      onOpenWiki={openWikiLink}
                    />
                  </div>
                )}
              </div>
            </TabsPanel>
          </Tabs>
        </TabsPanel>

        <TabsPanel
          value="benchmark"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <Tabs
            value={benchSubMode}
            onValueChange={(val) => {
              if (val !== "history" && val !== "new") return;
              setBenchSubMode(val);
              setBenchFormError("");
              if (val === "new") {
                onSyncRoute?.({
                  evalTab: "benchmark",
                  runId: undefined,
                  taskId: undefined,
                  arm: undefined,
                });
              } else {
                onSyncRoute?.({
                  evalTab: "benchmark",
                  runId: effectiveBenchRunId,
                  taskId: localBenchTaskId,
                  arm: localBenchArm,
                });
              }
            }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="flex min-h-[44px] shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#ECEEF2] bg-[#FAFBFD] px-6 py-1.5 max-[860px]:px-4">
              <TabsList variant="pill" aria-label="交付基准对照模式">
                <TabsTab variant="pill" value="history">
                  <I.History size={13} aria-hidden />
                  <span>基准历史与详情</span>
                </TabsTab>
                <TabsTab variant="pill" value="new">
                  <I.Plus size={13} aria-hidden />
                  <span>新建基准对照</span>
                </TabsTab>
              </TabsList>
              {!canWrite && (
                <span className="inline-flex items-center gap-1.5 text-xs text-[#5C626E]">
                  <I.Lock size={12} aria-hidden />
                  <span>
                    只读模式：可查阅非套件基准的完整 7
                    阶段轨迹及套件评测运行的汇总指标，发起运行或复跑需要编辑权限
                  </span>
                </span>
              )}
            </div>

            <TabsPanel
              value="history"
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
            >
              {benchInitialLoading ? (
                <PageLoading variant="split" label="正在加载交付基准历史" />
              ) : benchHistError &&
                !benchItems.length &&
                !displayedBenchRun &&
                !displayedSuiteBackedSummary &&
                !benchDetailForbidden ? (
                <PageState
                  title="未能加载交付基准历史"
                  description={benchHistError}
                  retry={() => setBenchHistAttempt((n) => n + 1)}
                />
              ) : (
                <div className="flex min-h-0 flex-1 overflow-hidden">
                  <aside
                    aria-label="交付基准历史列表"
                    className={cn(
                      "flex min-h-0 w-[272px] shrink-0 flex-col border-r border-[#E4E6EB] bg-[#FAFBFD] max-md:w-full max-md:border-r-0 xl:w-[296px]",
                      benchMobilePane === "detail" &&
                        (displayedBenchRun ||
                          displayedSuiteBackedSummary ||
                          benchDetailForbidden ||
                          benchDetailError ||
                          benchDetailPending) &&
                        "max-md:hidden",
                    )}
                  >
                    <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#ECEEF2] px-3.5">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[#474B54]">
                          基准历史
                        </span>
                        <span className="rounded-[5px] border border-[#E4E6EB] bg-[#F2F4F7] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#5C626E]">
                          {benchTotal}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="刷新交付基准历史"
                        disabled={benchHistLoading || benchHistRefreshing}
                        onClick={() => fetchBenchHistory(benchPage, true)}
                      >
                        <I.RefreshCw
                          size={13}
                          className={cn(
                            (benchHistLoading || benchHistRefreshing) &&
                              "animate-spin",
                          )}
                          aria-hidden
                        />
                      </Button>
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
                      {!benchItems.length ? (
                        <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
                          <div className="flex size-10 items-center justify-center rounded-[10px] border border-[#E4E6EB] bg-[#F7F8FA] text-[#5C626E]">
                            <I.FlaskConical size={18} aria-hidden />
                          </div>
                          <p className="m-0 text-[13px] font-medium text-[#0F0F10]">
                            尚无交付基准对照记录
                          </p>
                          <p className="m-0 text-xs leading-5 text-[#5C626E]">
                            {canWrite
                              ? "发起无知识库 / RAG / 场景知识库三臂对照，量化工程交付质量提升与首次分叉根因。"
                              : "当前知识库尚无已保存的交付基准对照记录。"}
                          </p>
                          {canWrite && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => setBenchSubMode("new")}
                            >
                              新建基准对照
                            </Button>
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {benchItems.map((item) => {
                            const isSelected =
                              benchRunSaved && effectiveBenchRunId === item.id;
                            const suiteBacked = isSuiteBackedBenchmark(item);
                            return (
                              <Button
                                key={item.id}
                                type="button"
                                variant="ghost"
                                aria-current={isSelected ? "true" : undefined}
                                onClick={() => selectBenchmarkRun(item.id)}
                                className={cn(
                                  "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-[6px] border px-3 py-2.5 text-left font-normal active:scale-100 motion-reduce:transition-none",
                                  isSelected
                                    ? "border-[#C9DDFE] bg-[#EEF4FF] text-[#0F0F10] hover:bg-[#EEF4FF]"
                                    : "border-transparent bg-transparent text-[#0F0F10] hover:border-[#ECEEF2] hover:bg-white",
                                )}
                              >
                                <div className="flex w-full items-center gap-1.5">
                                  <span
                                    className="min-w-0 flex-1 truncate text-[13px] font-medium text-[#0F0F10]"
                                    title={item.name}
                                  >
                                    {item.name}
                                  </span>
                                  {item.parentRunId && (
                                    <Badge variant="accent">复跑</Badge>
                                  )}
                                  {!canWrite && suiteBacked && (
                                    <Badge
                                      variant="outline"
                                      className="shrink-0 border-[#E4E6EB] bg-[#F7F8FA] px-1.5 py-0 text-[10.5px] font-normal text-[#5C626E]"
                                    >
                                      <I.Lock size={10} aria-hidden />
                                      <span>仅摘要</span>
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-[#5C626E]">
                                  <span>{item.datasetVersion}</span>
                                  <span>·</span>
                                  <span>{item.sutVersion}</span>
                                  <time
                                    dateTime={item.createdAt}
                                    title={new Date(
                                      item.createdAt,
                                    ).toLocaleString("zh-CN")}
                                    className="ml-auto tabular-nums text-[#666B76]"
                                  >
                                    {formatRelativeTime(item.createdAt)}
                                  </time>
                                </div>
                                <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-[#5C626E]">
                                  {item.armSummaries.map((s) => (
                                    <span key={s.arm}>
                                      {ARM_LABELS[s.arm]}{" "}
                                      <strong className="font-semibold text-[#0F0F10]">
                                        {s.avgDimensions.overall}
                                      </strong>
                                    </span>
                                  ))}
                                  {item.scenarioVsRagDelta !== undefined && (
                                    <span
                                      className={`ml-auto font-semibold ${deltaTone(item.scenarioVsRagDelta)}`}
                                    >
                                      vs RAG{" "}
                                      {formatScoreDelta(
                                        item.scenarioVsRagDelta,
                                      )}
                                    </span>
                                  )}
                                </div>
                                {(item.suiteId ||
                                  item.evaluatedRevisionSha) && (
                                  <div className="flex w-full flex-wrap items-center gap-1">
                                    <RunSuiteRevisionBadges
                                      suiteId={item.suiteId}
                                      evaluatedRevisionSha={
                                        item.evaluatedRevisionSha
                                      }
                                      suiteName={
                                        item.suiteId
                                          ? suiteNameById.get(item.suiteId)
                                          : undefined
                                      }
                                      compact
                                    />
                                  </div>
                                )}
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {benchHistory && benchHistory.pagination.totalPages > 1 && (
                      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[#ECEEF2] px-3 py-2 text-xs tabular-nums text-[#5C626E]">
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={
                            benchHistLoading || !benchHistory.pagination.hasPrev
                          }
                          onClick={() => {
                            const nextPage = Math.max(1, benchPage - 1);
                            setBenchPage(nextPage);
                            fetchBenchHistory(nextPage, false);
                          }}
                        >
                          上一页
                        </Button>
                        <span>
                          {benchHistory.pagination.page} /{" "}
                          {benchHistory.pagination.totalPages}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={
                            benchHistLoading || !benchHistory.pagination.hasNext
                          }
                          onClick={() => {
                            const nextPage = benchPage + 1;
                            setBenchPage(nextPage);
                            fetchBenchHistory(nextPage, false);
                          }}
                        >
                          下一页
                        </Button>
                      </div>
                    )}
                  </aside>

                  <section
                    aria-label="交付基准详情面板"
                    className={cn(
                      "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-white",
                      benchMobilePane === "list" &&
                        benchItems.length > 0 &&
                        "max-md:hidden",
                    )}
                  >
                    {benchDetailRestriction ? (
                      <div className="flex min-h-0 flex-1 flex-col">
                        <div className="flex items-center border-b border-[#ECEEF2] px-4 py-2.5 md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setBenchMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            <span>返回基准列表</span>
                          </Button>
                        </div>
                        <PageState
                          icon={<I.Lock size={20} />}
                          title={
                            benchDetailRestriction.reason === "scan_limit"
                              ? "超出近期历史摘要范围 · 只读限制"
                              : "受保护评测套件 · 只读限制"
                          }
                          description={`${
                            benchDetailRestriction.reason === "scan_limit"
                              ? `该记录超出最近 ${benchDetailRestriction.scannedCount.toLocaleString("zh-CN")} 条历史摘要范围，或仅限具写入权限的维护者（page:write）直接查看，请在左侧历史列表中翻页查找`
                              : "该评测关联受保护的评测套件，仅具写入权限的维护者可查看原始任务真值与完整轨迹"
                          }${
                            effectiveBenchRunId
                              ? `（记录标识：${middleTruncate(effectiveBenchRunId, 32)}）`
                              : ""
                          }`}
                        >
                          <Button
                            type="button"
                            size="sm"
                            onClick={() =>
                              selectBenchmarkRun(defaultBenchRunId, true)
                            }
                          >
                            {benchItems.length > 0
                              ? "查看最新基准"
                              : "返回基准列表"}
                          </Button>
                        </PageState>
                      </div>
                    ) : benchDetailError ? (
                      <div className="flex min-h-0 flex-1 flex-col">
                        <div className="flex items-center border-b border-[#ECEEF2] px-4 py-2.5 md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => setBenchMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            <span>返回基准列表</span>
                          </Button>
                        </div>
                        <PageState
                          icon={<I.AlertTriangle size={20} />}
                          title="无法打开该交付基准记录"
                          description={
                            effectiveBenchRunId
                              ? `${benchDetailError}（记录标识：${middleTruncate(effectiveBenchRunId, 32)}）`
                              : benchDetailError
                          }
                          retry={() => setBenchDetailRetryNonce((n) => n + 1)}
                        >
                          <Button
                            type="button"
                            size="sm"
                            onClick={() =>
                              selectBenchmarkRun(defaultBenchRunId, true)
                            }
                          >
                            {benchItems.length > 0
                              ? "查看最新基准"
                              : "返回基准列表"}
                          </Button>
                        </PageState>
                      </div>
                    ) : benchDetailPending ? (
                      <PageLoading
                        variant="list"
                        label="正在加载交付基准详情"
                      />
                    ) : displayedSuiteBackedSummary ? (
                      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-4 px-6 py-5 max-[860px]:px-4">
                        <div className="flex items-center md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="-ml-2"
                            onClick={() => setBenchMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            <span>返回基准列表</span>
                          </Button>
                        </div>
                        <BenchmarkSummaryOnlySection
                          key={displayedSuiteBackedSummary.id}
                          summary={displayedSuiteBackedSummary}
                          suiteName={
                            displayedSuiteBackedSummary.suiteId
                              ? suiteNameById.get(
                                  displayedSuiteBackedSummary.suiteId,
                                )
                              : undefined
                          }
                          onSelectParent={
                            displayedSuiteBackedSummary.parentRunId
                              ? () => {
                                  if (displayedSuiteBackedSummary.parentRunId)
                                    selectBenchmarkRun(
                                      displayedSuiteBackedSummary.parentRunId,
                                    );
                                }
                              : undefined
                          }
                        />
                      </div>
                    ) : !displayedBenchRun ? (
                      <PageState
                        icon={<I.FlaskConical size={20} />}
                        title="尚未产生交付基准对照"
                        description={
                          canWrite
                            ? "通过无知识库、RAG 与场景知识库三组对照，量化功能正确性、实现完整度、兼容安全与工程质量，并定位 7 阶段首次分叉。"
                            : "当前知识库尚无历史交付基准对照记录。"
                        }
                      >
                        {canWrite && (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => setBenchSubMode("new")}
                          >
                            <I.Plus size={14} aria-hidden />
                            <span>新建基准对照</span>
                          </Button>
                        )}
                      </PageState>
                    ) : (
                      <div className="mx-auto flex w-full max-w-[1160px] flex-col gap-4 px-6 py-5 max-[860px]:px-4">
                        <div className="flex items-center md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="-ml-2"
                            onClick={() => setBenchMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            <span>返回基准列表</span>
                          </Button>
                        </div>
                        <BenchmarkDetailSection
                          key={displayedBenchRun.id}
                          run={displayedBenchRun}
                          saved={benchRunSaved}
                          canWrite={canWrite}
                          parentRun={benchParentRun}
                          selectedTaskId={localBenchTaskId}
                          selectedArm={localBenchArm}
                          busy={Boolean(benchBusy)}
                          catalogByPath={catalogByPath}
                          suiteNameById={suiteNameById}
                          onSelectParent={(parentId) =>
                            selectBenchmarkRun(parentId)
                          }
                          onSelectTask={selectBenchmarkTask}
                          onSelectArm={selectBenchmarkArm}
                          onRerun={handleRerunBenchmark}
                          onOpenScenario={openScenarioLink}
                          onOpenWiki={openWikiLink}
                        />
                      </div>
                    )}
                  </section>
                </div>
              )}
            </TabsPanel>

            <TabsPanel
              value="new"
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white"
            >
              {!canWrite ? (
                <PageState
                  icon={<I.Lock size={20} />}
                  title="发起基准对照需要编辑权限"
                  description="当前账号为只读权限（需要 page:write 才能运行或复跑三臂交付基准对照）。请返回「基准历史与详情」查阅已有对照结果。"
                >
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setBenchSubMode("history")}
                  >
                    返回基准历史
                  </Button>
                </PageState>
              ) : (
                <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-5 px-6 py-6 max-[860px]:px-4">
                  <form
                    aria-label="新建交付基准对照"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleRunBenchmark();
                    }}
                    className="flex flex-col gap-4"
                  >
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <label className={FIELD_CLS}>
                        基准名称（选填）
                        <Input
                          aria-label="基准名称"
                          disabled={Boolean(benchBusy)}
                          placeholder="如 退款域 v1 三组对照"
                          value={benchName}
                          onValueChange={setBenchName}
                        />
                      </label>
                      <div className={FIELD_CLS}>
                        <span>执行模式</span>
                        <Select<T.BenchmarkExecutionMode>
                          items={EXEC_MODE_OPTIONS}
                          value={execMode}
                          disabled={Boolean(benchBusy)}
                          onValueChange={(v) => {
                            if (v !== null) setExecMode(v);
                          }}
                        >
                          <SelectTrigger
                            aria-label="执行模式"
                            className="h-8 w-full bg-white text-xs"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {EXEC_MODE_OPTIONS.map((o) => (
                              <SelectItem key={o.value} value={o.value}>
                                {o.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <label className={FIELD_CLS}>
                        单次 Token 预算（选填）
                        <Input
                          aria-label="基准 Token 预算"
                          disabled={Boolean(benchBusy)}
                          placeholder="默认 6000"
                          value={benchMaxTokens}
                          onValueChange={setBenchMaxTokens}
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <label className={FIELD_CLS}>
                        数据集版本
                        <Input
                          aria-label="数据集版本"
                          disabled={Boolean(benchBusy)}
                          placeholder="dataset-v1"
                          value={datasetVersion}
                          onValueChange={setDatasetVersion}
                        />
                      </label>
                      <label className={FIELD_CLS}>
                        被测系统版本
                        <Input
                          aria-label="被测系统版本"
                          disabled={Boolean(benchBusy)}
                          placeholder="sut-v1"
                          value={sutVersion}
                          onValueChange={setSutVersion}
                        />
                      </label>
                      <label className={FIELD_CLS}>
                        测评器版本
                        <Input
                          aria-label="测评器版本"
                          disabled={Boolean(benchBusy)}
                          placeholder="eval-v1"
                          value={evaluatorVersion}
                          onValueChange={setEvaluatorVersion}
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[#E4E6EB] bg-white px-4 py-3 text-[13px]">
                      <span className="font-medium text-[#474B54]">
                        对照组选择
                      </span>
                      {BENCHMARK_ARMS.map((arm) => (
                        <label
                          key={arm}
                          className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[#0F0F10]"
                        >
                          <Checkbox
                            aria-label={`对照组 ${ARM_LABELS[arm]}`}
                            checked={benchArms.includes(arm)}
                            disabled={Boolean(benchBusy)}
                            onCheckedChange={(v) =>
                              toggleBenchArm(arm, Boolean(v))
                            }
                          />
                          <span>{ARM_LABELS[arm]}</span>
                          <span className="font-mono text-xs text-[#5C626E]">
                            ({arm})
                          </span>
                        </label>
                      ))}
                    </div>

                    <BenchmarkTaskEditor
                      catalog={catalog}
                      tasks={benchTasks}
                      jsonMode={benchJsonMode}
                      jsonText={benchJson}
                      busy={Boolean(benchBusy)}
                      onTasksChange={(next) => {
                        setBenchTasks(next);
                        benchTasksTouchedRef.current = true;
                        setBenchJson(
                          JSON.stringify(
                            next.map((item) =>
                              sanitizeBenchmarkTask(item.spec),
                            ),
                            null,
                            2,
                          ),
                        );
                      }}
                      onJsonTextChange={setBenchJson}
                      onToggleMode={handleToggleBenchJson}
                      onImportFile={handleImportBenchFile}
                      onAppendScenarioTask={() => {
                        const sc =
                          catalog[benchTasks.length % catalog.length] ??
                          catalog[0];
                        if (!sc) return;
                        const next = [
                          ...benchTasks,
                          {
                            uid: makeDraftUid(),
                            spec: buildTaskFromScenario(
                              sc,
                              benchTasks.length + 1,
                            ),
                          },
                        ];
                        setBenchTasks(next);
                        benchTasksTouchedRef.current = true;
                        setBenchJson(
                          JSON.stringify(
                            next.map((item) =>
                              sanitizeBenchmarkTask(item.spec),
                            ),
                            null,
                            2,
                          ),
                        );
                      }}
                    />

                    {benchFormError && (
                      <p
                        role="alert"
                        className="m-0 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs text-[#B42318]"
                      >
                        {benchFormError}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#E4E6EB] bg-[#FAFBFD] px-4 py-3">
                      <label className="inline-flex cursor-pointer select-none items-center gap-2 text-[13px] text-[#0F0F10]">
                        <Checkbox
                          aria-label="保存基准记录"
                          checked={benchSave}
                          disabled={Boolean(benchBusy)}
                          onCheckedChange={(v) => setBenchSave(Boolean(v))}
                        />
                        <span>保存基准记录（支持后续针对性复跑）</span>
                      </label>
                      <Button
                        type="submit"
                        size="sm"
                        className="ml-auto min-w-[136px] justify-center"
                        disabled={!benchCanSubmit}
                        data-agent-confirm={
                          benchSave ? "运行交付基准对照并保存记录" : undefined
                        }
                      >
                        {benchBusy === "run" ? (
                          <I.Loader2
                            size={14}
                            className="animate-spin"
                            aria-hidden
                          />
                        ) : (
                          <I.Play size={14} aria-hidden />
                        )}
                        <span>
                          {benchBusy === "run" ? "运行基准中…" : "运行基准对照"}
                        </span>
                      </Button>
                    </div>
                  </form>
                </div>
              )}
            </TabsPanel>
          </Tabs>
        </TabsPanel>
      </Tabs>
    </PageShell>
  );
}
