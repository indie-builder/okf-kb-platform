import { useState } from "react";
import {
  BENCHMARK_ARMS,
  FIRST_DIVERGENCE_KINDS,
  RerunBenchmarkInputSchema,
  RunBenchmarkInputSchema,
  ScenarioCasesSchema,
  evaluationTasks,
} from "@okf-kb/shared";
import type * as T from "@/types";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileDown,
  FileUp,
  FlaskConical,
  GitBranch,
  History,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { PageLoading } from "@/components/layout/PageShell";
import * as Q from "@/components/quality/QualitySectionShell";
import * as api from "@/api";

type DialogTab = "eval" | "history" | "benchmark";
type BenchmarkSubView = "new" | "history" | "detail";

const outcome = {
  pass: "符合预期",
  uncovered: "场景未覆盖",
  review: "尚未生效",
  truncated: "结果被截断",
  miss: "定位偏差",
  evidence: "依据不全",
  incorrect: "回答有误",
  task_failed: "任务未完成",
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

const EXEC_MODE_OPTIONS: ReadonlyArray<
  readonly [T.BenchmarkExecutionMode, string]
> = [
  ["auto", "自动 (auto)"],
  ["deterministic-sim", "确定性仿真 (deterministic-sim)"],
  ["llm", "LLM 代理 (llm)"],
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
  { label: string; variant: "warning" | "destructive" }
> = {
  missing_knowledge: { label: "缺资料", variant: "warning" },
  routing_error: { label: "路由错误", variant: "destructive" },
  verification_gap: { label: "核验缺口", variant: "warning" },
  coding_error: { label: "实现错误", variant: "destructive" },
};

const pct = (n: number | null) =>
  n === null ? "—" : (100 * n).toFixed(1) + "%";

const formatMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;

const splitList = (value: string) =>
  value
    .split(/[，,\n]/u)
    .map((s) => s.trim())
    .filter(Boolean);

const optList = (value: string) => {
  const list = splitList(value);
  return list.length ? list : undefined;
};

const joinList = (items?: readonly string[]) => (items ?? []).join(", ");

const optText = (value?: string) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const cleanList = (items?: readonly string[]) => {
  const cleaned = (items ?? []).map((s) => s.trim()).filter(Boolean);
  return cleaned.length ? cleaned : undefined;
};

const bumpVersion = (version: string) => {
  const match = /^(.*?)(\d+)$/u.exec(version.trim());
  return match
    ? `${match[1]}${Number(match[2]) + 1}`
    : `${version.trim() || "sut"}-rerun`;
};

const deltaTone = (delta: number) =>
  delta > 0
    ? "text-emerald-700"
    : delta < 0
      ? "text-destructive"
      : "text-muted-foreground";

const formatScoreDelta = (delta: number) =>
  `${delta > 0 ? "+" : ""}${delta.toFixed(1)}`;

const formatPctDelta = (delta: number) =>
  `${delta > 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;

const download = (data: unknown, filename: string, text: string) => (
  <a
    href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(data, null, 2))}`}
    download={filename + ".json"}
    className="inline-flex items-center gap-1.5 text-[13px] text-primary hover:underline"
  >
    <FileDown size={15} />
    {text}
  </a>
);

const field =
  "flex min-w-0 flex-col gap-1.5 text-[13px] font-medium text-[#394B60]";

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
  catalog: T.ScenarioReport[],
  initial?: string,
): T.BenchmarkTaskSpec[] {
  const sample = catalog.find((s) => s.path === initial) ?? catalog[0];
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "任务列表 JSON 格式无效，请检查语法。" };
  }
  const checked = RunBenchmarkInputSchema.shape.tasks.safeParse(parsed);
  if (!checked.success)
    return {
      ok: false,
      error:
        "任务列表结构有误，每条任务需包含非空的 id、title 和 query，且至少包含 1 条任务。",
    };
  return { ok: true, tasks: checked.data };
}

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

function CsvInput(p: {
  value?: readonly string[];
  placeholder?: string;
  disabled?: boolean;
  onChange: (next: string[] | undefined) => void;
}) {
  const joined = joinList(p.value);
  const [text, setText] = useState(joined);
  const [synced, setSynced] = useState(joined);
  if (joined !== synced) {
    setSynced(joined);
    if (joinList(optList(text)) !== joined) setText(joined);
  }
  return (
    <Input
      disabled={p.disabled}
      placeholder={p.placeholder}
      value={text}
      onBlur={() => setText(joined)}
      onValueChange={(v) => {
        setText(v);
        const parsed = optList(v);
        setSynced(joinList(parsed));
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
      {meta.label}
      {p.showCode && (
        <span className="font-mono text-[11px] opacity-80">{p.rootCause}</span>
      )}
    </Badge>
  );
}

function RoutingLevelMatrix(p: { levels: T.RoutingLevels }) {
  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-[13px] font-semibold text-foreground">
          四层路由评分矩阵
        </h4>
        <span className="text-xs text-muted-foreground">
          独立统计业务域 / 场景 / 仓库 / 核心链路的精确率、召回率与 F1
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>定位层级</TableHead>
            <TableHead className="text-right">样本数</TableHead>
            <TableHead className="text-right">命中 / 召回 / 预期</TableHead>
            <TableHead className="text-right">精确率 (P)</TableHead>
            <TableHead className="text-right">召回率 (R)</TableHead>
            <TableHead className="text-right">F1</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {ROUTING_LEVELS.map(([k, label]) => {
            const lv = p.levels[k];
            const empty = lv.total === 0;
            return (
              <TableRow
                key={k}
                className={empty ? "text-muted-foreground" : ""}
              >
                <TableCell className="font-medium">{label}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {lv.total}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {empty
                    ? "—"
                    : `${lv.hits} / ${lv.retrieved} / ${lv.relevant}`}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {pct(lv.precision)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {pct(lv.recall)}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {pct(lv.f1)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function BenchmarkTaskEditor(p: {
  catalog: T.ScenarioReport[];
  tasks: T.BenchmarkTaskSpec[];
  jsonMode: boolean;
  jsonText: string;
  busy: boolean;
  onTasksChange: (tasks: T.BenchmarkTaskSpec[]) => void;
  onJsonTextChange: (value: string) => void;
  onToggleMode: (toJson: boolean) => void;
  onImportFile: (file: File) => void;
  onAppendScenarioTask: () => void;
}) {
  const updateTask = (idx: number, patch: Partial<T.BenchmarkTaskSpec>) => {
    p.onTasksChange(
      p.tasks.map((t, i) => (i === idx ? { ...t, ...patch } : t)),
    );
  };
  const fillFromScenario = (idx: number, path: string) => {
    const sc = p.catalog.find((c) => c.path === path);
    if (!sc) return;
    const base = buildTaskFromScenario(sc, idx + 1);
    const cur = p.tasks[idx];
    if (!cur) return;
    updateTask(idx, {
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
  const scenarioOptions: Array<readonly [string, string]> = [
    ["", "不指定场景"],
    ...p.catalog.map((c) => [c.path, `${c.domain} / ${c.title}`] as const),
  ];

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold text-foreground">
          对照任务集
        </span>
        <div className="inline-flex rounded-lg border border-border bg-white p-0.5">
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
        <label className="ml-auto inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium text-foreground hover:bg-muted">
          <FileUp size={13} />
          导入 JSON
          <input
            type="file"
            aria-label="导入基准任务 JSON"
            className="sr-only"
            disabled={p.busy}
            accept=".json,application/json"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              if (chosen) p.onImportFile(chosen);
              e.target.value = "";
            }}
          />
        </label>
        {download(
          p.tasks.map(sanitizeBenchmarkTask),
          "benchmark-tasks",
          "下载样例",
        )}
      </div>
      {p.jsonMode ? (
        <div className="space-y-1.5">
          <Textarea
            aria-label="基准任务 JSON"
            rows={10}
            className="font-mono text-xs leading-5"
            disabled={p.busy}
            value={p.jsonText}
            onValueChange={p.onJsonTextChange}
            placeholder='[{"id":"task-1","title":"退款回调","query":"...","expectedScenarios":["..."]}]'
          />
          <p className="text-xs text-muted-foreground">
            提交 `BenchmarkTaskSpec[]` JSON 数组；支持 expectedDomains /
            expectedScenarios / expectedRepos / expectedChains / requiredFacts /
            requiredControls / requiredEvidenceResources /
            compatibilityConstraints。
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {p.tasks.map((task, idx) => {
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
                key={idx}
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-white p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">任务 {idx + 1}</Badge>
                  {matchedScenario && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={p.busy}
                      onClick={() =>
                        fillFromScenario(idx, matchedScenario.path)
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
                      className="ml-auto text-muted-foreground hover:text-destructive"
                      disabled={p.busy}
                      aria-label={`删除任务 ${idx + 1}`}
                      onClick={() =>
                        p.onTasksChange(p.tasks.filter((_, i) => i !== idx))
                      }
                    >
                      <Trash2 size={13} />
                      删除
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-[0.7fr_1.1fr_1.6fr] gap-2.5 max-[680px]:grid-cols-1">
                  <label className={field}>
                    任务 ID
                    <Input
                      aria-label={`任务 ${idx + 1} ID`}
                      disabled={p.busy}
                      value={task.id}
                      placeholder="task-1"
                      onValueChange={(v) => updateTask(idx, { id: v })}
                    />
                  </label>
                  <label className={field}>
                    任务标题
                    <Input
                      aria-label={`任务 ${idx + 1} 标题`}
                      disabled={p.busy}
                      value={task.title}
                      placeholder="输入任务简称"
                      onValueChange={(v) => updateTask(idx, { title: v })}
                    />
                  </label>
                  <label className={field}>
                    任务查询 (query)
                    <Input
                      aria-label={`任务 ${idx + 1} 查询`}
                      disabled={p.busy}
                      value={task.query}
                      placeholder="描述工程交付需求或问题"
                      onValueChange={(v) => updateTask(idx, { query: v })}
                    />
                  </label>
                </div>
                <div className="grid grid-cols-4 gap-2.5 max-[760px]:grid-cols-2 max-[520px]:grid-cols-1">
                  <div className={field}>
                    关联场景
                    {Q.filterSelect(
                      task.scenario ?? "",
                      (v) => updateTask(idx, { scenario: v || undefined }),
                      scenarioOptions,
                      `任务 ${idx + 1} 关联场景`,
                      "h-8 w-full bg-white text-xs",
                      p.busy,
                    )}
                  </div>
                  <label className={field}>
                    目标链路 (chain)
                    <Input
                      aria-label={`任务 ${idx + 1} 目标链路`}
                      disabled={p.busy}
                      value={task.chain ?? ""}
                      placeholder={chainHint}
                      onValueChange={(v) =>
                        updateTask(idx, { chain: v || undefined })
                      }
                    />
                  </label>
                  <label className={field}>
                    生效环境
                    <Input
                      aria-label={`任务 ${idx + 1} 生效环境`}
                      disabled={p.busy}
                      value={task.environment ?? ""}
                      placeholder="如 prod-east"
                      onValueChange={(v) =>
                        updateTask(idx, { environment: v || undefined })
                      }
                    />
                  </label>
                  <label className={field}>
                    目标仓库
                    <Input
                      aria-label={`任务 ${idx + 1} 目标仓库`}
                      disabled={p.busy}
                      value={task.repository ?? ""}
                      placeholder="如 org/service"
                      onValueChange={(v) =>
                        updateTask(idx, { repository: v || undefined })
                      }
                    />
                  </label>
                </div>
                <details className="text-xs">
                  <summary className="cursor-pointer py-0.5 font-medium text-[#375475]">
                    预期定位与核验约束（选填
                    {advancedCount ? ` · 已填 ${advancedCount} 项` : ""}）
                  </summary>
                  <div className="mt-2 grid grid-cols-2 gap-2.5 max-[600px]:grid-cols-1">
                    {TASK_LIST_FIELDS.map(([key, label, placeholder]) => (
                      <label key={key} className={field}>
                        {label}
                        <CsvInput
                          disabled={p.busy}
                          value={task[key]}
                          placeholder={placeholder}
                          onChange={(next) => updateTask(idx, { [key]: next })}
                        />
                      </label>
                    ))}
                    <label className={field}>
                      校验命令 (checkCommand)
                      <Input
                        disabled={p.busy}
                        value={task.checkCommand ?? ""}
                        placeholder="bun test tests/refund.test.ts"
                        onValueChange={(v) =>
                          updateTask(idx, { checkCommand: v || undefined })
                        }
                      />
                    </label>
                  </div>
                  <label className={field + " mt-2.5"}>
                    补充执行指令 (prompt)
                    <Textarea
                      rows={2}
                      disabled={p.busy}
                      value={task.prompt ?? ""}
                      placeholder="选填：提供额外验收标准或上下文说明"
                      onValueChange={(v) =>
                        updateTask(idx, { prompt: v || undefined })
                      }
                    />
                  </label>
                </details>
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
                    id: `task-${p.tasks.length + 1}`,
                    title: `交付任务 ${p.tasks.length + 1}`,
                    query: "",
                    expectedScenarios: [],
                    requiredFacts: [],
                  },
                ])
              }
            >
              <Plus size={13} />
              添加任务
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
}) {
  const { armResult, parentArmResult } = p;
  const fd = armResult.firstDivergence;
  const overallDelta = parentArmResult
    ? armResult.dimensions.overall - parentArmResult.dimensions.overall
    : undefined;
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-semibold text-foreground">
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
        <span className="text-xs font-medium tabular-nums text-foreground">
          综合 {armResult.dimensions.overall}
          {overallDelta !== undefined && overallDelta !== 0 && (
            <span className={`ml-1 ${deltaTone(overallDelta)}`}>
              ({formatScoreDelta(overallDelta)})
            </span>
          )}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>功能 {armResult.dimensions.functional}</span>
          <span>实现 {armResult.dimensions.implementation}</span>
          <span>兼容安全 {armResult.dimensions.compatibilitySafety}</span>
          <span>工程质量 {armResult.dimensions.engineeringQuality}</span>
          <span>{armResult.tokens} tok</span>
          <span>{formatMs(armResult.latencyMs)}</span>
        </div>
      </div>
      {fd && (
        <div
          className={`flex flex-col gap-1.5 rounded-md border px-3 py-2 text-xs ${
            DIVERGENCE_META[fd.rootCause].variant === "destructive"
              ? "border-[#fecdca] bg-[#FEF3F2]"
              : "border-[#fcd99b] bg-[#FFF7E6]"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle size={14} className="shrink-0 text-amber-700" />
            <span className="font-semibold text-foreground">
              首次分叉 · 第 {fd.stepIndex + 1} 步 · {STAGE_LABELS[fd.stage]} (
              {fd.stage})
            </span>
            <DivergencePill rootCause={fd.rootCause} showCode />
          </div>
          <p className="leading-5 text-foreground/90 wrap-anywhere">
            {fd.explanation}
          </p>
        </div>
      )}
      <ol className="relative space-y-2 border-l-2 border-border pl-4">
        {armResult.trace.map((ev) => {
          const isDivergence = fd?.stepIndex === ev.stepIndex;
          return (
            <li
              key={`${ev.stepIndex}-${ev.stage}`}
              className={`relative rounded-md border px-2.5 py-2 text-xs ${
                isDivergence
                  ? "border-amber-400 bg-amber-50/70"
                  : ev.ok
                    ? "border-border/70 bg-muted/20"
                    : "border-red-200 bg-red-50/50"
              }`}
            >
              <span
                className="absolute top-2.5 -left-[23px] flex size-4 items-center justify-center rounded-full bg-white"
                aria-hidden="true"
              >
                {ev.ok ? (
                  <CheckCircle2 size={14} className="text-emerald-600" />
                ) : (
                  <XCircle size={14} className="text-destructive" />
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  #{ev.stepIndex + 1}
                </span>
                <Badge variant={ev.ok ? "outline" : "destructive"}>
                  {STAGE_LABELS[ev.stage]} · {ev.stage}
                </Badge>
                {isDivergence && fd && (
                  <DivergencePill rootCause={fd.rootCause} />
                )}
                {ev.tokens !== undefined && (
                  <span className="ml-auto font-mono text-[11px] text-muted-foreground tabular-nums">
                    {ev.tokens} tok
                  </span>
                )}
              </div>
              <p className="mt-1 leading-5 text-foreground/90 wrap-anywhere">
                {ev.summary}
              </p>
              {(ev.expected || ev.actual) && (
                <div className="mt-1.5 grid grid-cols-2 gap-2 text-[11px] max-[600px]:grid-cols-1">
                  {ev.expected && (
                    <div className="rounded bg-white/80 px-2 py-1 text-muted-foreground wrap-anywhere">
                      <span className="font-medium text-foreground">
                        预期:{" "}
                      </span>
                      <span className="font-mono">{ev.expected}</span>
                    </div>
                  )}
                  {ev.actual && (
                    <div className="rounded bg-white/80 px-2 py-1 text-muted-foreground wrap-anywhere">
                      <span className="font-medium text-foreground">
                        实际:{" "}
                      </span>
                      <span className="font-mono">{ev.actual}</span>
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

function BenchmarkDetailView(p: {
  run: T.BenchmarkRun;
  saved: boolean;
  parentRun?: T.BenchmarkRun;
  busy: boolean;
  onOpenParent: (runId: string) => void;
  onRerun: (input: unknown) => void;
}) {
  const { run, parentRun } = p;
  const matchedParent =
    parentRun && run.parentRunId && parentRun.id === run.parentRunId
      ? parentRun
      : undefined;
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() =>
    run.tasks[0] ? { [run.tasks[0].taskId]: true } : {},
  );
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
  const [lastRunId, setLastRunId] = useState(run.id);

  if (lastRunId !== run.id) {
    setLastRunId(run.id);
    setRerunOpen(false);
    setRerunRootCauses([]);
    setRerunTaskIds([]);
    setRerunSutVersion(bumpVersion(run.sutVersion));
    setRerunEvalVersion(run.evaluatorVersion);
    setRerunName("");
    setRerunArms(run.arms);
    setExpanded(run.tasks[0] ? { [run.tasks[0].taskId]: true } : {});
  }

  const primaryArmsForTask = (task: T.BenchmarkTaskResult) => {
    if (rerunArms.includes("scenario-kb")) {
      const scenarioArm = task.arms.find((a) => a.arm === "scenario-kb");
      if (scenarioArm) return [scenarioArm];
    }
    const selected = task.arms.filter((a) => rerunArms.includes(a.arm));
    return selected.length ? selected : task.arms;
  };

  const failedTasks = run.tasks.filter((t) =>
    primaryArmsForTask(t).some((a) => !a.passed),
  );
  const divergenceTaskCounts = Object.fromEntries(
    FIRST_DIVERGENCE_KINDS.map((kind) => [
      kind,
      run.tasks.filter((t) =>
        primaryArmsForTask(t).some(
          (a) => a.firstDivergence?.rootCause === kind,
        ),
      ).length,
    ]),
  ) as Record<T.FirstDivergenceKind, number>;

  const allExpanded =
    run.tasks.length > 0 && run.tasks.every((t) => expanded[t.taskId]);
  const toggleAllTasks = () => {
    const next = !allExpanded;
    setExpanded(Object.fromEntries(run.tasks.map((t) => [t.taskId, next])));
  };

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

  const previewAffectedCount =
    rerunRootCauses.length || rerunTaskIds.length
      ? run.tasks.filter((t) => {
          const byMissingArm = rerunArms.some(
            (arm) => !t.arms.some((a) => a.arm === arm),
          );
          const byId = rerunTaskIds.includes(t.taskId);
          const byCause =
            rerunRootCauses.length > 0 &&
            primaryArmsForTask(t).some(
              (a) =>
                a.firstDivergence &&
                rerunRootCauses.includes(a.firstDivergence.rootCause),
            );
          return byMissingArm || byId || byCause;
        }).length
      : failedTasks.length;

  const armSummariesWithDeltas = run.armSummaries.map((summary) => {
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
  });

  const newlyPassedByArm = matchedParent
    ? run.arms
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
        .filter(([, count]) => count > 0)
    : [];

  return (
    <section aria-label="交付基准结果" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="mr-auto min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold wrap-anywhere">
              {run.name}
            </h3>
            <Badge variant="outline">
              {RESOLVED_EXEC_MODE_LABELS[run.executionMode]}
            </Badge>
            {run.parentRunId && <Badge variant="accent">复跑记录</Badge>}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {new Date(run.createdAt).toLocaleString("zh-CN")} · 共{" "}
            {run.totalTasks} 个任务
            {run.rerunTaskCount !== undefined
              ? `（本次复跑 ${run.rerunTaskCount} 个）`
              : ""}
            {run.latencyMs !== undefined
              ? ` · 总耗时 ${formatMs(run.latencyMs)}`
              : ""}
            {run.revision ? ` · 知识库版本 ${run.revision.slice(0, 8)}` : ""}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant={rerunOpen ? "secondary" : "outline"}
          disabled={p.busy || !p.saved}
          title={p.saved ? undefined : "仅已保存的基准运行支持针对性复跑"}
          onClick={() => setRerunOpen((v) => !v)}
        >
          <RotateCcw size={14} />
          复跑受影响任务
        </Button>
        {download(run, `benchmark-${run.id.slice(0, 8)}`, "导出结果")}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">数据集 · {run.datasetVersion}</Badge>
        <Badge variant="accent">被测系统 · {run.sutVersion}</Badge>
        <Badge variant="secondary">测评器 · {run.evaluatorVersion}</Badge>
        {run.scenarioVsNoKbDelta !== undefined && (
          <Badge variant={run.scenarioVsNoKbDelta >= 0 ? "success" : "warning"}>
            场景知识库 vs 无知识库 {formatScoreDelta(run.scenarioVsNoKbDelta)}{" "}
            分
          </Badge>
        )}
        {run.scenarioVsRagDelta !== undefined && (
          <Badge variant={run.scenarioVsRagDelta >= 0 ? "success" : "warning"}>
            场景知识库 vs RAG {formatScoreDelta(run.scenarioVsRagDelta)} 分
          </Badge>
        )}
      </div>

      {run.parentRunId && (
        <div className="flex flex-col gap-2 rounded-lg border border-[#b8d4ff] bg-[#E6F0FF]/55 px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <GitBranch size={14} className="text-[#1B5FD6]" />
            <span className="font-semibold text-[#1B5FD6]">父运行关联</span>
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 font-mono text-xs"
              disabled={p.busy}
              onClick={() => {
                if (run.parentRunId) p.onOpenParent(run.parentRunId);
              }}
            >
              {run.parentRunId}
            </Button>
            {matchedParent && (
              <span className="inline-flex items-center gap-1 text-foreground">
                被测系统 {matchedParent.sutVersion}
                <ArrowRight size={12} />
                {run.sutVersion}
              </span>
            )}
            {run.rerunTaskCount !== undefined && (
              <span className="text-muted-foreground tabular-nums">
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
                    className="inline-flex items-center gap-1.5 rounded-md bg-white/85 px-2 py-1 text-foreground"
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
              <Badge key={arm} variant="success">
                {ARM_LABELS[arm]} 新增通过 +{count}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {rerunOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (p.busy) return;
            p.onRerun({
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
          }}
          className="flex flex-col gap-3 rounded-lg border border-border bg-muted/25 p-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-[13px] font-semibold text-foreground">
              复跑受影响任务（基于 {run.name}）
            </h4>
            <span className="text-xs text-muted-foreground">
              仅重跑命中筛选的任务，其余任务沿用父运行结果并保留数据集版本{" "}
              {run.datasetVersion}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2.5 max-[640px]:grid-cols-1">
            <label className={field}>
              新被测系统版本 (sutVersion)
              <Input
                aria-label="复跑被测系统版本"
                disabled={p.busy}
                value={rerunSutVersion}
                placeholder={bumpVersion(run.sutVersion)}
                onValueChange={setRerunSutVersion}
              />
            </label>
            <label className={field}>
              测评器版本 (evaluatorVersion)
              <Input
                aria-label="复跑测评器版本"
                disabled={p.busy}
                value={rerunEvalVersion}
                onValueChange={setRerunEvalVersion}
              />
            </label>
            <label className={field}>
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

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#394B60]">
              按首次分叉根因筛选 (rootCauses)
            </span>
            <div className="flex flex-wrap gap-3">
              {FIRST_DIVERGENCE_KINDS.map((kind) => (
                <label
                  key={kind}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-xs"
                >
                  <Checkbox
                    aria-label={`根因筛选 ${DIVERGENCE_META[kind].label}`}
                    checked={rerunRootCauses.includes(kind)}
                    disabled={p.busy}
                    onCheckedChange={(v) => toggleRootCause(kind, Boolean(v))}
                  />
                  <span>
                    {DIVERGENCE_META[kind].label} ({kind})
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    · {divergenceTaskCounts[kind]}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#394B60]">
                按失败任务筛选 (taskIds)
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
                  清空
                </Button>
              )}
            </div>
            <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto rounded-md border border-border bg-white p-2">
              {run.tasks.map((task) => {
                const failedArms = task.arms.filter((a) => !a.passed);
                return (
                  <label
                    key={task.taskId}
                    className="flex cursor-pointer flex-wrap items-center gap-2 text-xs"
                  >
                    <Checkbox
                      aria-label={`选择任务 ${task.taskId}`}
                      checked={rerunTaskIds.includes(task.taskId)}
                      disabled={p.busy}
                      onCheckedChange={(v) =>
                        toggleTaskId(task.taskId, Boolean(v))
                      }
                    />
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {task.taskId}
                    </span>
                    <span className="font-medium text-foreground">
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
            <span className="text-xs font-medium text-[#394B60]">对照组</span>
            {BENCHMARK_ARMS.map((arm) => (
              <label
                key={arm}
                className="inline-flex cursor-pointer items-center gap-1.5 text-xs"
              >
                <Checkbox
                  aria-label={`复跑对照组 ${ARM_LABELS[arm]}`}
                  checked={rerunArms.includes(arm)}
                  disabled={p.busy}
                  onCheckedChange={(v) => toggleRerunArm(arm, Boolean(v))}
                />
                {ARM_LABELS[arm]}
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
            <span className="mr-auto text-xs text-muted-foreground">
              {rerunRootCauses.length || rerunTaskIds.length
                ? `预计复跑 ${previewAffectedCount} 个匹配任务`
                : `未显式勾选条件时将由服务端自动识别受影响任务（当前失败 ${failedTasks.length} 个）`}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={p.busy}
              onClick={() => setRerunOpen(false)}
            >
              取消
            </Button>
            <Button type="submit" size="sm" disabled={p.busy}>
              <RotateCcw size={14} />
              {p.busy ? "复跑中…" : "确认复跑受影响任务"}
            </Button>
          </div>
        </form>
      )}

      <div className="rounded-lg border border-border bg-white">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>对照组</TableHead>
              <TableHead className="text-right">通过率</TableHead>
              <TableHead className="text-right">功能</TableHead>
              <TableHead className="text-right">实现</TableHead>
              <TableHead className="text-right">兼容安全</TableHead>
              <TableHead className="text-right">工程质量</TableHead>
              <TableHead className="text-right">综合</TableHead>
              <TableHead className="text-right">Tokens / 平均耗时</TableHead>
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
                      summary.arm === "scenario-kb" ? "bg-[#E6F0FF]/25" : ""
                    }
                  >
                    <TableCell>
                      <div className="flex flex-col gap-1">
                        <span className="font-semibold text-foreground">
                          {ARM_LABELS[summary.arm]}
                        </span>
                        {divergences.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {divergences.map(([kind, count]) => (
                              <Badge
                                key={kind}
                                variant={DIVERGENCE_META[kind].variant}
                              >
                                {DIVERGENCE_META[kind].label} {count}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div>
                        {summary.passedTasks}/{summary.totalTasks} (
                        {pct(summary.passRate)})
                      </div>
                      {passRateDelta !== undefined && (
                        <div className={`text-xs ${deltaTone(passRateDelta)}`}>
                          {formatPctDelta(passRateDelta)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {summary.avgDimensions.functional}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {summary.avgDimensions.implementation}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {summary.avgDimensions.compatibilitySafety}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {summary.avgDimensions.engineeringQuality}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <div className="font-semibold">
                        {summary.avgDimensions.overall}
                      </div>
                      {overallDelta !== undefined && (
                        <div className={`text-xs ${deltaTone(overallDelta)}`}>
                          {formatScoreDelta(overallDelta)}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                      {summary.totalTokens} / {formatMs(summary.avgLatencyMs)}
                    </TableCell>
                  </TableRow>
                );
              },
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-[13px] font-semibold text-foreground">
            任务执行轨迹与首次分叉归因（{run.tasks.length}）
          </h4>
          {run.tasks.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={toggleAllTasks}
            >
              {allExpanded ? "全部收起" : "全部展开"}
            </Button>
          )}
        </div>
        {run.tasks.map((task) => {
          const isOpen = Boolean(expanded[task.taskId]);
          const parentTask = matchedParent?.tasks.find(
            (pt) => pt.taskId === task.taskId,
          );
          return (
            <div
              key={task.taskId}
              className="rounded-lg border border-border bg-muted/15"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() =>
                  setExpanded((prev) => ({
                    ...prev,
                    [task.taskId]: !prev[task.taskId],
                  }))
                }
                className="flex w-full cursor-pointer flex-col gap-2 px-3 py-2.5 text-left hover:bg-muted/40"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {isOpen ? (
                    <ChevronDown size={15} className="shrink-0" />
                  ) : (
                    <ChevronRight size={15} className="shrink-0" />
                  )}
                  <span className="font-mono text-xs text-muted-foreground">
                    {task.taskId}
                  </span>
                  <strong className="text-[13px] font-semibold text-foreground wrap-anywhere">
                    {task.title}
                  </strong>
                  {run.parentRunId && (
                    <Badge
                      variant={task.reusedFromParent ? "secondary" : "accent"}
                    >
                      {task.reusedFromParent ? "沿用父运行" : "本次复跑"}
                    </Badge>
                  )}
                </div>
                <p className="pl-6 text-xs text-muted-foreground wrap-anywhere">
                  {task.query}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 pl-6">
                  {task.arms.map((armRes) => {
                    const prevArm = parentTask?.arms.find(
                      (a) => a.arm === armRes.arm,
                    );
                    const improved = Boolean(
                      armRes.passed && prevArm && !prevArm.passed,
                    );
                    return (
                      <span
                        key={armRes.arm}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-0.5 text-xs tabular-nums"
                      >
                        <span className="font-medium">
                          {ARM_LABELS[armRes.arm]}
                        </span>
                        <span
                          className={
                            armRes.passed
                              ? "text-emerald-700"
                              : "text-destructive"
                          }
                        >
                          {armRes.passed ? "✓" : "✗"}{" "}
                          {armRes.dimensions.overall}
                        </span>
                        {improved && (
                          <span className="font-medium text-emerald-700">
                            (修复)
                          </span>
                        )}
                        {armRes.firstDivergence && (
                          <DivergencePill
                            rootCause={armRes.firstDivergence.rootCause}
                          />
                        )}
                      </span>
                    );
                  })}
                </div>
              </button>
              {isOpen && (
                <div className="grid grid-cols-1 gap-2.5 border-t border-border p-3">
                  {task.arms.map((armRes) => (
                    <BenchmarkArmTraceCard
                      key={armRes.arm}
                      armResult={armRes}
                      parentArmResult={parentTask?.arms.find(
                        (a) => a.arm === armRes.arm,
                      )}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ScenarioEvaluationDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  catalog: T.ScenarioReport[];
  initial?: string;
  onClose: () => void;
  onView: (page: string) => void;
}) {
  const { config, kbId } = p;
  const [tab, setTab] = useState<DialogTab>("eval");
  const [query, setQuery] = useState("");
  const [expected, setExpected] = useState(p.initial ?? "");
  const [expectedDomains, setExpectedDomains] = useState("");
  const [expectedRepos, setExpectedRepos] = useState("");
  const [expectedChains, setExpectedChains] = useState("");
  const [facts, setFacts] = useState("");
  const [requireSteps, checkSteps] = useState(false);
  const [review, setReview] = useState({
    correct: "",
    baseline: "",
    assisted: "",
    reference: "",
  });
  const measured = !!(review.correct || review.baseline || review.assisted);
  const bool = (v: string) => (v ? v === "pass" : undefined);
  const [save, setSave] = useState(false);
  const [runName, setName] = useState("");
  const [file, select] = useState<File>();
  const [result, setResult] = useState<T.EvaluationRun>();
  const [previous, compare] = useState<T.EvaluationRun>();
  const [page, setPage] = useState(1);

  const [benchSub, setBenchSub] = useState<BenchmarkSubView>("new");
  const [benchPage, setBenchPage] = useState(1);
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
  const [benchTasks, setBenchTasks] = useState<T.BenchmarkTaskSpec[]>(() =>
    buildInitialBenchmarkTasks(p.catalog, p.initial),
  );
  const [benchJsonMode, setBenchJsonMode] = useState(false);
  const [benchJson, setBenchJson] = useState(() =>
    JSON.stringify(
      buildInitialBenchmarkTasks(p.catalog, p.initial).map(
        sanitizeBenchmarkTask,
      ),
      null,
      2,
    ),
  );
  const [benchRun, setBenchRun] = useState<T.BenchmarkRun>();
  const [benchRunSaved, setBenchRunSaved] = useState(true);
  const [parentBenchRun, setParentBenchRun] = useState<T.BenchmarkRun>();

  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const [records, refresh, loading, failure] = Q.useLoad(
    p,
    null,
    () => api.getScenarioEvaluations(config, kbId, page),
    "读取评测历史失败",
    String(page),
  );
  const [benchmarks, refreshBenchmarks, benchLoading, benchFailure] = Q.useLoad(
    p,
    null,
    () => api.listBenchmarks(config, kbId, { page: benchPage, pageSize: 10 }),
    "读取交付基准历史失败",
    `bench:${benchPage}`,
  );

  const names = new Map(p.catalog.map((s) => [s.path, s.title]));
  const show = (paths: string[]) =>
    paths.length
      ? paths.map((path) =>
          names.has(path) ? (
            <Button
              variant="link"
              size="xs"
              key={path}
              className="h-auto max-w-full p-0 whitespace-normal text-left"
              onClick={() => p.onView(path)}
            >
              {names.get(path)}
            </Button>
          ) : (
            <span key={path} className="break-all">
              {path}
            </span>
          ),
        )
      : "无";

  const sample = p.catalog.find((s) => s.path === expected) ?? p.catalog[0];
  const sampleRepos = (sample?.repoBaselines ?? [])
    .map((b) => b.repository.trim())
    .filter(Boolean);
  const sampleChains = (sample?.chains ?? []).map((c) => c.id);
  const tasks = sample
    ? [
        {
          query: sample.aliases[0] ?? sample.title,
          expected: [sample.path],
          expectedDomains: [sample.domainPath],
          ...(sampleRepos.length ? { expectedRepos: sampleRepos } : {}),
          ...(sampleChains.length ? { expectedChains: sampleChains } : {}),
          requiredPages: sample.steps.map((s) => s.page),
          requiredFacts: [],
        },
      ]
    : [];

  const clear = () => {
    report("");
    setResult(undefined);
    compare(undefined);
  };

  const changeTab = (next: DialogTab) => {
    report("");
    if (next !== "benchmark") {
      setResult(undefined);
      compare(undefined);
    }
    setTab(next);
  };

  const toggleBenchArm = (arm: T.BenchmarkArm, checked: boolean) =>
    setBenchArms((prev) => {
      if (checked) return [...new Set([...prev, arm])];
      return prev.length > 1 ? prev.filter((a) => a !== arm) : prev;
    });

  const handleToggleBenchJson = (toJson: boolean) => {
    report("");
    if (toJson === benchJsonMode) return;
    if (toJson) {
      setBenchJson(
        JSON.stringify(benchTasks.map(sanitizeBenchmarkTask), null, 2),
      );
      setBenchJsonMode(true);
      return;
    }
    const parsed = parseBenchmarkTasksJson(benchJson);
    if (!parsed.ok) {
      report(parsed.error);
      return;
    }
    setBenchTasks(parsed.tasks);
    setBenchJsonMode(false);
  };

  const openBenchmarkById = (runId: string) =>
    void run(
      "load-benchmark",
      async () => {
        report("");
        const loaded = await api.getBenchmark(config, kbId, runId);
        const parent = loaded.parentRunId
          ? await api
              .getBenchmark(config, kbId, loaded.parentRunId)
              .catch(() => undefined)
          : undefined;
        setParentBenchRun(parent);
        setBenchRun(loaded);
        setBenchRunSaved(true);
        setBenchSub("detail");
      },
      "读取交付基准详情失败",
    );

  const scores = result?.scores;
  const levelGtCount = [
    optList(expectedDomains),
    optList(expectedRepos),
    optList(expectedChains),
  ].filter(Boolean).length;
  const yesNo = (v: boolean | undefined) =>
    v === undefined ? "未记录" : v ? "通过" : "未通过";

  return (
    <Q.Modal
      open
      title="业务任务评测"
      desc="用实际问题检查四层定位精度与场景依据，并通过三组对照基准量化交付质量与首次分叉根因。"
      cls={tab === "benchmark" ? "max-w-[1040px]" : "max-w-[868px]"}
      closeLabel="关闭任务评测"
      onClose={p.onClose}
      busy={!!busy}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
        <Button
          variant={tab === "eval" ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={tab === "eval"}
          disabled={!!busy}
          onClick={() => changeTab("eval")}
        >
          {tab === "eval" ? "运行评测" : "新建评测"}
        </Button>
        <Button
          variant={tab === "history" ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={tab === "history"}
          disabled={!!busy}
          onClick={() => changeTab("history")}
        >
          <History size={14} />
          历史记录 {records?.pagination.total ?? ""}
        </Button>
        <Button
          variant={tab === "benchmark" ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={tab === "benchmark"}
          disabled={!!busy}
          onClick={() => changeTab("benchmark")}
        >
          <FlaskConical size={14} />
          交付基准对照 {benchmarks?.pagination.total ?? ""}
        </Button>
      </div>

      {tab === "eval" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || (!file && !query.trim())) return;
            clear();
            void run(
              "evaluate",
              async () => {
                const input = ScenarioCasesSchema.safeParse(
                  file
                    ? JSON.parse(await file.text())
                    : [
                        {
                          query,
                          expected: expected ? [expected] : [],
                          expectedDomains: optList(expectedDomains),
                          expectedRepos: optList(expectedRepos),
                          expectedChains: optList(expectedChains),
                          requiredPages:
                            requireSteps && expected && sample
                              ? sample.steps.map((s) => s.page)
                              : undefined,
                          requiredFacts: expected
                            ? facts
                                .split(/[，,]/u)
                                .map((s) => s.trim())
                                .filter(Boolean)
                            : undefined,
                          observation: measured
                            ? {
                                correct: bool(review.correct),
                                baseline: bool(review.baseline),
                                assisted: bool(review.assisted),
                                reference: review.reference.trim(),
                              }
                            : undefined,
                        },
                      ],
                );
                if (!input.success)
                  throw new Error(
                    "任务格式有误。每条需包含 query 和 expected 数组，请对照样例检查。",
                  );
                const assessment = await api.evaluateScenarios(config, kbId, {
                  cases: input.data,
                  save,
                  name: save
                    ? runName.trim() || file?.name || query.slice(0, 200)
                    : undefined,
                });
                setResult(assessment);
                if (save) {
                  setPage(1);
                  refresh();
                }
              },
              "评测失败，请检查任务集并重试",
            );
          }}
          className="flex flex-col gap-3"
        >
          {file ? (
            <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
              <span className="truncate">{file.name}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!!busy}
                onClick={() => {
                  select(undefined);
                  clear();
                }}
              >
                移除文件
              </Button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-[1.4fr_1fr] gap-3 max-[560px]:grid-cols-1">
                <label className={field}>
                  业务任务
                  <Input
                    value={query}
                    aria-label="业务任务"
                    disabled={!!busy}
                    placeholder="输入用户实际提出的问题"
                    onValueChange={(value) => {
                      setQuery(value);
                      clear();
                    }}
                  />
                </label>
                <div className={field}>
                  预期场景
                  {Q.filterSelect(
                    expected,
                    (s) => {
                      setExpected(s);
                      clear();
                    },
                    [
                      ["", "不应命中"],
                      ...p.catalog.map(
                        (c) => [c.path, c.domain + " / " + c.title] as const,
                      ),
                    ],
                    "预期场景",
                    "h-8 w-full bg-white",
                    !!busy,
                  )}
                </div>
              </div>
              {expected && (
                <div className="flex flex-wrap items-center gap-3">
                  <Input
                    className="min-w-0 flex-1 basis-52"
                    aria-label="必须包含的事实"
                    placeholder="必需事实（选填），用逗号分隔"
                    value={facts}
                    onValueChange={(v) => {
                      setFacts(v);
                      clear();
                    }}
                  />
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[13px]">
                    <Checkbox
                      checked={requireSteps}
                      onCheckedChange={(v) => {
                        checkSteps(!!v);
                        clear();
                      }}
                    />
                    核对全部关联文档
                  </label>
                </div>
              )}
              <details className="text-[13px]">
                <summary className="cursor-pointer py-1 font-medium text-[#375475]">
                  四层路由真值（业务域 / 仓库 / 核心链路
                  {levelGtCount ? ` · 已填 ${levelGtCount} 项` : "，选填"}）
                </summary>
                <div className="mt-2 space-y-2.5">
                  <div className="grid min-w-0 grid-cols-3 gap-3 max-[600px]:grid-cols-1">
                    <label className={field}>
                      预期业务域
                      <Input
                        aria-label="预期业务域"
                        disabled={!!busy}
                        placeholder="逗号分隔，如 domains/refund.md"
                        value={expectedDomains}
                        onValueChange={(v) => {
                          setExpectedDomains(v);
                          clear();
                        }}
                      />
                    </label>
                    <label className={field}>
                      预期仓库
                      <Input
                        aria-label="预期仓库"
                        disabled={!!busy}
                        placeholder="逗号分隔，如 org/payments"
                        value={expectedRepos}
                        onValueChange={(v) => {
                          setExpectedRepos(v);
                          clear();
                        }}
                      />
                    </label>
                    <label className={field}>
                      预期核心链路
                      <Input
                        aria-label="预期核心链路"
                        disabled={!!busy}
                        placeholder="逗号分隔，如 callback-sync"
                        value={expectedChains}
                        onValueChange={(v) => {
                          setExpectedChains(v);
                          clear();
                        }}
                      />
                    </label>
                  </div>
                  {expected && sample && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={!!busy}
                      onClick={() => {
                        setExpectedDomains(sample.domainPath);
                        setExpectedRepos(joinList(sampleRepos));
                        setExpectedChains(joinList(sampleChains));
                        clear();
                      }}
                    >
                      从预期场景填充四层真值
                    </Button>
                  )}
                </div>
              </details>
              <details className="text-[13px]">
                <summary className="cursor-pointer py-1 font-medium text-[#375475]">
                  补充人工判定与任务对照{measured ? " · 已填写" : "（选填）"}
                </summary>
                <p className="mb-2 text-xs leading-5 text-muted-foreground">
                  填写同一任务在相同模型、代码版本和验收条件下的结果。未测试的项目保持「未记录」。
                </p>
                <div className="grid min-w-0 grid-cols-3 gap-3 max-[520px]:grid-cols-1">
                  {(
                    [
                      ["correct", "回答是否正确"],
                      ["baseline", "无知识库"],
                      ["assisted", "接入知识库"],
                    ] as const
                  ).map(([key, name]) => (
                    <div key={key} className={field}>
                      {name}
                      {Q.filterSelect(
                        review[key],
                        (v) => {
                          setReview({ ...review, [key]: v });
                          clear();
                        },
                        [
                          ["", "未记录"],
                          ["pass", key === "correct" ? "正确" : "任务通过"],
                          ["fail", key === "correct" ? "错误" : "未通过"],
                        ],
                        name,
                        "h-8 w-full bg-white",
                        !!busy,
                      )}
                    </div>
                  ))}
                </div>
                {measured && (
                  <label className={field + " mt-3"}>
                    验收依据
                    <Input
                      aria-label="验收依据"
                      placeholder="填写评审结论或记录编号"
                      value={review.reference}
                      onValueChange={(v) => {
                        setReview({ ...review, reference: v });
                        clear();
                      }}
                    />
                  </label>
                )}
              </details>
            </>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg text-[13px] font-medium hover:text-primary focus-within:ring-2">
              <FileUp size={15} />
              导入任务集
              <input
                type="file"
                aria-label="导入任务集"
                className="sr-only"
                disabled={!!busy}
                accept=".json,application/json"
                onChange={(e) => {
                  const chosen = e.target.files?.[0];
                  if (chosen) {
                    select(chosen);
                    clear();
                  }
                }}
              />
            </label>
            {download(tasks, "scenarios", "下载样例")}
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px]">
              <Checkbox
                aria-label="保存评测记录"
                checked={save}
                onCheckedChange={(v) => setSave(!!v)}
              />
              保存记录
            </label>
            {save && (
              <Input
                aria-label="记录名称"
                placeholder="记录名称（选填）"
                className="w-40"
                value={runName}
                onValueChange={setName}
              />
            )}
            <Button
              className="ml-auto"
              type="submit"
              size="sm"
              disabled={
                !!busy ||
                (!query.trim() && !file) ||
                (!file && measured && !review.reference.trim())
              }
            >
              <Play size={14} />
              {busy ? "运行中…" : "开始评测"}
            </Button>
          </div>
          {save && (
            <div className="text-xs leading-5 text-muted-foreground">
              任务和结果将保存在当前知识库，具有编辑权限的成员可以查阅。
            </div>
          )}
        </form>
      )}

      {tab === "history" &&
        !result &&
        (loading ? (
          <PageLoading />
        ) : (
          failure || (
            <div>
              {!records?.items.length && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  尚无保存的评测。在运行前勾选「保存记录」即可复跑同一组任务。
                </p>
              )}
              {records?.items.map((r) => (
                <button
                  type="button"
                  className="flex w-full cursor-pointer flex-wrap items-center gap-3 border-b border-border px-2 py-3 text-left text-[13px] hover:bg-muted"
                  key={r.id ?? r.createdAt}
                  disabled={!!busy}
                  onClick={() => {
                    const id = r.id;
                    if (!id) return;
                    void run(
                      "load",
                      async () => {
                        clear();
                        setResult(
                          await api.getScenarioEvaluation(config, kbId, id),
                        );
                      },
                      "读取评测结果失败",
                    );
                  }}
                >
                  <span className="min-w-0 flex-1 basis-40 truncate font-medium">
                    {r.name}
                  </span>
                  <span className="text-muted-foreground">
                    {new Date(r.createdAt).toLocaleString("zh-CN")} · {r.actor}
                  </span>
                  <span className="tabular-nums">
                    {r.scores.passed}/{r.scores.total} 通过
                  </span>
                </button>
              ))}
              {records && records.pagination.totalPages > 1 && (
                <div className="mt-3 flex justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!records.pagination.hasPrev}
                    onClick={() => setPage(page - 1)}
                  >
                    上一页
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!records.pagination.hasNext}
                    onClick={() => setPage(page + 1)}
                  >
                    下一页
                  </Button>
                </div>
              )}
            </div>
          )
        ))}

      {tab === "benchmark" && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant={benchSub === "new" ? "secondary" : "ghost"}
              disabled={!!busy}
              onClick={() => {
                report("");
                setBenchSub("new");
              }}
            >
              新建基准对照
            </Button>
            <Button
              type="button"
              size="xs"
              variant={benchSub === "history" ? "secondary" : "ghost"}
              disabled={!!busy}
              onClick={() => {
                report("");
                setBenchSub("history");
              }}
            >
              <History size={13} />
              基准历史 {benchmarks?.pagination.total ?? ""}
            </Button>
            {benchRun && (
              <Button
                type="button"
                size="xs"
                variant={benchSub === "detail" ? "secondary" : "ghost"}
                disabled={!!busy}
                onClick={() => {
                  report("");
                  setBenchSub("detail");
                }}
              >
                当前对照详情
              </Button>
            )}
          </div>

          {benchSub === "new" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (busy) return;
                report("");
                void run(
                  "benchmark-run",
                  async () => {
                    const rawTasks = benchJsonMode
                      ? JSON.parse(benchJson)
                      : benchTasks.map(sanitizeBenchmarkTask);
                    const maxTokensVal = benchMaxTokens.trim()
                      ? Number(benchMaxTokens.trim())
                      : undefined;
                    const parsed = RunBenchmarkInputSchema.safeParse({
                      name: optText(benchName),
                      datasetVersion: datasetVersion.trim(),
                      sutVersion: sutVersion.trim(),
                      evaluatorVersion: evaluatorVersion.trim(),
                      arms: benchArms,
                      executionMode: execMode,
                      maxTokens:
                        maxTokensVal !== undefined &&
                        Number.isFinite(maxTokensVal)
                          ? Math.trunc(maxTokensVal)
                          : undefined,
                      save: benchSave,
                      tasks: rawTasks,
                    });
                    if (!parsed.success)
                      throw new Error(
                        "基准配置或任务集格式有误，请确认版本号、对照组及每条任务的 id / title / query 均已填写。",
                      );
                    const created = await api.runBenchmark(
                      config,
                      kbId,
                      parsed.data,
                    );
                    setParentBenchRun(undefined);
                    setBenchRun(created);
                    setBenchRunSaved(benchSave);
                    setBenchSub("detail");
                    if (benchSave) {
                      setBenchPage(1);
                      refreshBenchmarks();
                    }
                  },
                  "运行交付基准失败，请检查配置与任务集",
                );
              }}
              className="flex flex-col gap-3"
            >
              <div className="grid grid-cols-3 gap-3 max-[640px]:grid-cols-1">
                <label className={field}>
                  基准名称（选填）
                  <Input
                    aria-label="基准名称"
                    disabled={!!busy}
                    placeholder="如 退款域 v1 三组对照"
                    value={benchName}
                    onValueChange={setBenchName}
                  />
                </label>
                <div className={field}>
                  执行模式
                  {Q.filterSelect(
                    execMode,
                    setExecMode,
                    [...EXEC_MODE_OPTIONS],
                    "执行模式",
                    "h-8 w-full bg-white text-xs",
                    !!busy,
                  )}
                </div>
                <label className={field}>
                  单次 Token 预算（选填）
                  <Input
                    aria-label="基准 Token 预算"
                    disabled={!!busy}
                    placeholder="默认 4000"
                    value={benchMaxTokens}
                    onValueChange={setBenchMaxTokens}
                  />
                </label>
              </div>

              <div className="grid grid-cols-3 gap-3 max-[640px]:grid-cols-1">
                <label className={field}>
                  数据集版本 (datasetVersion)
                  <Input
                    aria-label="数据集版本"
                    disabled={!!busy}
                    placeholder="dataset-v1"
                    value={datasetVersion}
                    onValueChange={setDatasetVersion}
                  />
                </label>
                <label className={field}>
                  被测系统版本 (sutVersion)
                  <Input
                    aria-label="被测系统版本"
                    disabled={!!busy}
                    placeholder="sut-v1"
                    value={sutVersion}
                    onValueChange={setSutVersion}
                  />
                </label>
                <label className={field}>
                  测评器版本 (evaluatorVersion)
                  <Input
                    aria-label="测评器版本"
                    disabled={!!busy}
                    placeholder="eval-v1"
                    value={evaluatorVersion}
                    onValueChange={setEvaluatorVersion}
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-white px-3 py-2 text-[13px]">
                <span className="font-medium text-[#394B60]">对照组选择</span>
                {BENCHMARK_ARMS.map((arm) => (
                  <label
                    key={arm}
                    className="inline-flex cursor-pointer items-center gap-1.5"
                  >
                    <Checkbox
                      aria-label={`对照组 ${ARM_LABELS[arm]}`}
                      checked={benchArms.includes(arm)}
                      disabled={!!busy}
                      onCheckedChange={(v) => toggleBenchArm(arm, Boolean(v))}
                    />
                    <span>{ARM_LABELS[arm]}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      ({arm})
                    </span>
                  </label>
                ))}
              </div>

              <BenchmarkTaskEditor
                catalog={p.catalog}
                tasks={benchTasks}
                jsonMode={benchJsonMode}
                jsonText={benchJson}
                busy={!!busy}
                onTasksChange={(next) => {
                  setBenchTasks(next);
                  setBenchJson(
                    JSON.stringify(next.map(sanitizeBenchmarkTask), null, 2),
                  );
                }}
                onJsonTextChange={setBenchJson}
                onToggleMode={handleToggleBenchJson}
                onImportFile={(chosen) =>
                  void run(
                    "import-bench",
                    async () => {
                      const text = await chosen.text();
                      const parsed = parseBenchmarkTasksJson(text);
                      if (!parsed.ok) throw new Error(parsed.error);
                      setBenchTasks(parsed.tasks);
                      setBenchJson(JSON.stringify(parsed.tasks, null, 2));
                    },
                    "导入基准任务 JSON 失败",
                  )
                }
                onAppendScenarioTask={() => {
                  const sc =
                    p.catalog[benchTasks.length % p.catalog.length] ??
                    p.catalog[0];
                  if (!sc) return;
                  const next = [
                    ...benchTasks,
                    buildTaskFromScenario(sc, benchTasks.length + 1),
                  ];
                  setBenchTasks(next);
                  setBenchJson(
                    JSON.stringify(next.map(sanitizeBenchmarkTask), null, 2),
                  );
                }}
              />

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[13px]">
                  <Checkbox
                    aria-label="保存基准记录"
                    checked={benchSave}
                    disabled={!!busy}
                    onCheckedChange={(v) => setBenchSave(Boolean(v))}
                  />
                  保存基准记录（支持后续针对性复跑）
                </label>
                <Button
                  className="ml-auto"
                  type="submit"
                  size="sm"
                  disabled={
                    !!busy ||
                    !datasetVersion.trim() ||
                    !sutVersion.trim() ||
                    !evaluatorVersion.trim() ||
                    !benchArms.length ||
                    (!benchJsonMode &&
                      (!benchTasks.length ||
                        benchTasks.some(
                          (t) =>
                            !t.id.trim() || !t.title.trim() || !t.query.trim(),
                        ))) ||
                    (benchJsonMode && !benchJson.trim())
                  }
                >
                  <Play size={14} />
                  {busy === "benchmark-run" ? "运行基准中…" : "运行交付基准"}
                </Button>
              </div>
            </form>
          )}

          {benchSub === "history" &&
            (benchLoading ? (
              <PageLoading />
            ) : (
              benchFailure || (
                <div>
                  {!benchmarks?.items.length && (
                    <div className="flex flex-col items-center gap-2 py-8 text-center">
                      <p className="text-sm text-muted-foreground">
                        尚无保存的交付基准对照记录。
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setBenchSub("new")}
                      >
                        新建基准对照
                      </Button>
                    </div>
                  )}
                  {benchmarks?.items.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      disabled={!!busy}
                      onClick={() => openBenchmarkById(item.id)}
                      className="flex w-full cursor-pointer flex-col gap-1.5 border-b border-border px-2 py-3 text-left text-[13px] hover:bg-muted"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {item.name}
                        </span>
                        {item.parentRunId && (
                          <Badge variant="accent">复跑</Badge>
                        )}
                        <Badge variant="outline">
                          {RESOLVED_EXEC_MODE_LABELS[item.executionMode]}
                        </Badge>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {new Date(item.createdAt).toLocaleString("zh-CN")} ·{" "}
                          {item.totalTasks} 任务
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <Badge variant="outline">
                          数据集 {item.datasetVersion}
                        </Badge>
                        <Badge variant="secondary">
                          被测系统 {item.sutVersion}
                        </Badge>
                        <Badge variant="secondary">
                          测评器 {item.evaluatorVersion}
                        </Badge>
                        <span className="ml-auto flex flex-wrap items-center gap-2 text-muted-foreground tabular-nums">
                          {item.armSummaries.map((s) => (
                            <span key={s.arm}>
                              {ARM_LABELS[s.arm]}{" "}
                              <strong className="font-medium text-foreground">
                                {s.avgDimensions.overall}
                              </strong>
                            </span>
                          ))}
                          {item.scenarioVsRagDelta !== undefined && (
                            <span
                              className={deltaTone(item.scenarioVsRagDelta)}
                            >
                              vs RAG {formatScoreDelta(item.scenarioVsRagDelta)}
                            </span>
                          )}
                        </span>
                      </div>
                    </button>
                  ))}
                  {benchmarks && benchmarks.pagination.totalPages > 1 && (
                    <div className="mt-3 flex justify-end gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!benchmarks.pagination.hasPrev}
                        onClick={() => setBenchPage(benchPage - 1)}
                      >
                        上一页
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!benchmarks.pagination.hasNext}
                        onClick={() => setBenchPage(benchPage + 1)}
                      >
                        下一页
                      </Button>
                    </div>
                  )}
                </div>
              )
            ))}

          {benchSub === "detail" && benchRun && (
            <BenchmarkDetailView
              run={benchRun}
              saved={benchRunSaved}
              parentRun={parentBenchRun}
              busy={!!busy}
              onOpenParent={openBenchmarkById}
              onRerun={(candidate) =>
                void run(
                  "benchmark-rerun",
                  async () => {
                    report("");
                    const checked =
                      RerunBenchmarkInputSchema.safeParse(candidate);
                    if (!checked.success)
                      throw new Error(
                        "复跑参数有误，请检查版本号长度与对照组选择。",
                      );
                    const next = await api.rerunBenchmark(
                      config,
                      kbId,
                      checked.data,
                    );
                    setParentBenchRun(benchRun);
                    setBenchRun(next);
                    setBenchRunSaved(true);
                    setBenchPage(1);
                    refreshBenchmarks();
                  },
                  "复跑受影响任务失败，请重试",
                )
              }
            />
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {tab !== "benchmark" && result && scores && (
        <section aria-label="评测结果" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <h3 className="mr-auto min-w-0 text-base font-semibold wrap-anywhere">
              {result.id ? result.name : "本次评测"} · {scores.passed}/
              {scores.total} 通过
            </h3>
            {result.id && (
              <Button
                size="sm"
                disabled={!!busy}
                variant="outline"
                onClick={() =>
                  void run(
                    "replay",
                    async () => {
                      report("");
                      const next = await api.evaluateScenarios(config, kbId, {
                        replay: result.id,
                        save: true,
                      });
                      compare(result);
                      setResult(next);
                      setPage(1);
                      refresh();
                    },
                    "复跑失败，请重新加载评测",
                  )
                }
              >
                <RotateCcw size={14} />
                复跑并保存
              </Button>
            )}
            {download(evaluationTasks(result), "tasks", "导出任务")}
            {download(result, "evaluation", "导出结果")}
          </div>
          {previous && (
            <p role="status" className="text-[13px] text-[#315373]">
              上次通过 {previous.scores.passed}/{previous.scores.total}
              。本次只重跑检索和证据检查，不沿用旧的人工判定与任务成果。
            </p>
          )}
          <div className="grid grid-cols-2 gap-x-6 border-y border-border py-2 text-[13px] tabular-nums max-[520px]:grid-cols-1">
            {[
              ["场景覆盖率", pct(scores.coverage)],
              ["可用场景覆盖率", pct(scores.readyCoverage)],
              [
                "定位精确率 / 召回率",
                pct(scores.precision) + " / " + pct(scores.recall),
              ],
              ["必需事实命中率", pct(scores.factCoverage)],
              [
                `回答正确率（${scores.assessed} 次判定）`,
                pct(scores.answerAccuracy),
              ],
              [
                `任务成功率（${scores.paired} 对）`,
                scores.paired
                  ? pct(scores.baselineSuccess) +
                    " → " +
                    pct(scores.assistedSuccess)
                  : "—",
              ],
            ].map(([k, v]) => (
              <div
                key={k}
                className="flex flex-wrap items-center justify-between gap-1 py-1.5"
              >
                <span className="text-[#52667D]">{k}</span>
                <strong className="font-medium">{v}</strong>
              </div>
            ))}
          </div>
          {scores.levels && <RoutingLevelMatrix levels={scores.levels} />}
          <p className="text-xs leading-5 text-muted-foreground">
            版本 {result.revision.slice(0, 8)} · 单次预算 {result.maxTokens}{" "}
            tokens · 本次估算 {scores.tokens}{" "}
            tokens。未覆盖和待复核的任务不计入定位精度。没有实测记录时显示「—」。
          </p>
          {result.cases.map((c, i) => {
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
            return (
              <div
                key={i}
                className="space-y-2 border-t border-border pt-3 text-[13px]"
              >
                <div className="flex items-start gap-2">
                  <strong className="min-w-0 flex-1 font-medium wrap-anywhere">
                    {i + 1}. {c.query}
                  </strong>
                  <span
                    className={
                      c.outcome === "pass"
                        ? "text-emerald-700"
                        : "text-amber-800"
                    }
                  >
                    {outcome[c.outcome]}
                  </span>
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
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground">预期</span>
                  {show(c.expected)}
                  <span className="text-muted-foreground">实际</span>
                  {show(c.actual)}
                </div>
                {extraLevels.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-md bg-muted/30 px-2.5 py-1.5 text-xs">
                    {extraLevels.map(([label, exp, act]) => (
                      <div
                        key={label}
                        className="flex flex-wrap items-center gap-x-2 gap-y-0.5 wrap-anywhere"
                      >
                        <span className="font-medium text-[#394B60]">
                          {label}
                        </span>
                        <span className="text-muted-foreground">
                          预期：{exp?.length ? exp.join("、") : "无"}
                        </span>
                        <span className="text-muted-foreground">
                          实际：{act?.length ? act.join("、") : "无"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {(!!c.missingPages.length || !!c.missingFacts.length) && (
                  <p className="wrap-anywhere text-amber-800">
                    未找到　{[...c.missingPages, ...c.missingFacts].join("、")}
                  </p>
                )}
                {(c.retrievedPages.length > 0 || !!c.requiredFacts?.length) && (
                  <details className="text-xs text-[#52667D]">
                    <summary className="cursor-pointer">
                      核对证据 · {c.tokens} tokens
                    </summary>
                    <div className="mt-2 space-y-1 leading-5 wrap-anywhere">
                      {c.retrievedPages.map((path) => (
                        <p key={path}>已读取　{names.get(path) ?? path}</p>
                      ))}
                      {c.requiredFacts?.map((fact, n) => (
                        <p key={n}>
                          {c.missingFacts.includes(fact) ? "缺少" : "已包含"}　
                          {fact}
                        </p>
                      ))}
                    </div>
                  </details>
                )}
                {c.observation && (
                  <p className="wrap-anywhere text-muted-foreground">
                    {c.observation.reference} · 无知识库{" "}
                    {yesNo(c.observation.baseline)} · 接入后{" "}
                    {yesNo(c.observation.assisted)} · 回答{" "}
                    {yesNo(c.observation.correct)}
                  </p>
                )}
              </div>
            );
          })}
        </section>
      )}
    </Q.Modal>
  );
}
