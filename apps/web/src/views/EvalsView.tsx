import {
  BENCHMARK_STAGES,
  FIRST_DIVERGENCE_KINDS,
  RerunBenchmarkInputSchema,
  evaluationTasks,
} from "@okf-kb/shared";
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as I from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import {
  captureCacheGuard,
  invalidateQueryFamily,
  isKbPageWriteDenied,
  isTerminalAccessError,
  kbBenchmarkQuery,
  kbBenchmarksQuery,
  kbEvalSuitesQuery,
  kbScenarioEvaluationQuery,
  kbScenarioEvaluationsQuery,
  kbScenariosQuery,
  purgeKbCache,
  purgeKbPageWriteCaches,
  purgeQueryData,
  purgeQueryFamily,
  qk,
  recoverKbCache,
  setKbPageWriteDenied,
  subscribeKbPageWriteDenied,
} from "@/lib/queries";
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
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type MobilePane = "list" | "detail";
type TaskMatrixFilter = "all" | "failed" | "rerun";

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

const isUnauthorizedError = (err: unknown) =>
  err instanceof api.ApiClientError && err.status === 401;

const isForbiddenError = (err: unknown) =>
  err instanceof api.ApiClientError && err.status === 403;

const isAccessDeniedError = (err: unknown) =>
  err instanceof api.ApiClientError &&
  (err.status === 401 || err.status === 403);

const purgeSuiteBackedBenchmarkDetailsForKb = (
  queryClient: QueryClient,
  config: T.ApiConfig,
  apiScope: string,
  kbId: string,
  extraSummary?: T.BenchmarkRunSummary | null,
) => {
  const knownOrdinaryIds = new Set<string>();
  const targetIds = new Set<string>();
  const inspectSummary = (summary: T.BenchmarkRunSummary) => {
    if (summary.kbId !== kbId) return;
    if (isSuiteBackedBenchmark(summary)) targetIds.add(summary.id);
    else knownOrdinaryIds.add(summary.id);
  };
  if (extraSummary) inspectSummary(extraSummary);
  queryClient
    .getQueryCache()
    .findAll({ queryKey: qk.kbBenchmarks(config, kbId) })
    .forEach((q) => {
      if (q.queryKey[4] === "summary-scan") {
        const scanData = q.state.data as
          | { status: "found"; summary: T.BenchmarkRunSummary }
          | { status: "not_found" }
          | { status: "limit_reached"; scannedCount: number }
          | undefined;
        if (scanData?.status === "found") inspectSummary(scanData.summary);
        return;
      }
      const histData = q.state.data as T.BenchmarkHistory | undefined;
      histData?.items.forEach(inspectSummary);
    });
  queryClient
    .getQueryCache()
    .findAll({ queryKey: [apiScope, "kb", kbId, "benchmark"] })
    .forEach((q) => {
      const runId = q.queryKey[4];
      if (typeof runId !== "string" || !runId) return;
      const run = q.state.data as T.BenchmarkRun | undefined;
      if (run) {
        if (isSuiteBackedBenchmark(run)) targetIds.add(runId);
        else targetIds.delete(runId);
      } else if (
        !knownOrdinaryIds.has(runId) &&
        q.state.fetchStatus === "fetching"
      ) {
        targetIds.add(runId);
      }
    });
  if (targetIds.size === 0) return;
  purgeQueryFamily(
    queryClient,
    [apiScope, "kb", kbId, "benchmark"],
    (q) => typeof q.queryKey[4] === "string" && targetIds.has(q.queryKey[4]),
  );
};

const purgePageWriteDeniedForKb = (
  queryClient: QueryClient,
  config: T.ApiConfig,
  apiScope: string,
  kbId: string,
  extraSummary?: T.BenchmarkRunSummary | null,
) => {
  purgeKbPageWriteCaches(queryClient, config, kbId);
  purgeSuiteBackedBenchmarkDetailsForKb(
    queryClient,
    config,
    apiScope,
    kbId,
    extraSummary,
  );
};

const purgeKbAccessDeniedForKb = (
  queryClient: QueryClient,
  config: T.ApiConfig,
  apiScope: string,
  kbId: string,
) => {
  purgeQueryFamily(queryClient, qk.kbBenchmarks(config, kbId));
  purgeQueryFamily(queryClient, [apiScope, "kb", kbId, "benchmark"]);
  purgeQueryFamily(queryClient, qk.kbScenarioEvaluations(config, kbId));
  purgeQueryFamily(queryClient, [apiScope, "kb", kbId, "scenario-evaluation"]);
  purgeKbCache(queryClient, config, kbId);
};

const scanBenchmarkSummary = async (
  queryClient: QueryClient,
  config: T.ApiConfig,
  kbId: string,
  runId: string,
  signal: AbortSignal,
) => {
  const staleMs = 1_200;
  let page = 1;
  let totalPages = 1;
  let scannedCount = 0;
  while (page <= Math.min(totalPages, BENCH_SUMMARY_SCAN_MAX_PAGES)) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const pageParams = { page, pageSize: BENCH_SUMMARY_SCAN_PAGE_SIZE };
    const pageKey = qk.kbBenchmarks(config, kbId, pageParams);
    const cachedState = queryClient.getQueryState<T.BenchmarkHistory>(pageKey);
    const cachedData =
      cachedState &&
      !cachedState.isInvalidated &&
      Date.now() - cachedState.dataUpdatedAt < staleMs
        ? cachedState.data
        : undefined;
    const res =
      cachedData !== undefined
        ? cachedData
        : await api.listBenchmarks(config, kbId, pageParams, {
            signal,
          });
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    if (cachedData === undefined) {
      queryClient.setQueryData(pageKey, res);
    }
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

const uniqueStrings = (values: ReadonlyArray<string | undefined | null>) => {
  const seen = new Set<string>();
  return values.flatMap((raw) => {
    const trimmed = raw?.trim();
    if (!trimmed || seen.has(trimmed)) return [];
    seen.add(trimmed);
    return [trimmed];
  });
};

const deltaTone = (delta: number) =>
  delta > 0 ? "text-ok" : delta < 0 ? "text-err" : "text-muted-foreground";

const formatScoreDelta = (delta: number) =>
  `${delta > 0 ? "+" : ""}${delta.toFixed(1)}`;

const formatPctDelta = (delta: number) =>
  `${delta > 0 ? "+" : ""}${(delta * 100).toFixed(1)}%`;

const yesNoLabel = (v?: boolean) =>
  v === undefined ? "未记录" : v ? "通过" : "未通过";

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
            "border-border-subtle bg-surface-subtle font-mono font-normal text-text-secondary",
            p.compact ? "px-1.5 py-0 text-[10.5px]" : "text-[11px]",
          )}
        >
          <I.Layers
            size={p.compact ? 10 : 11}
            className="text-accent-foreground"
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
            "border-border-subtle bg-surface-subtle font-mono font-normal tabular-nums text-text-secondary",
            p.compact ? "px-1.5 py-0 text-[10.5px]" : "text-[11px]",
          )}
        >
          <I.GitCommitHorizontal
            size={p.compact ? 10 : 11}
            className="text-muted-foreground"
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
      className="flex flex-col gap-2.5 border-t border-border-subtle pt-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0 text-[13.5px] font-semibold tracking-normal text-foreground">
          四层路由评分矩阵
        </h3>
        <span className="text-xs text-muted-foreground">
          独立统计业务域 / 场景 / 仓库 / 核心链路的精确率、召回率与 F1
        </span>
      </div>
      <div className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface">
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
                <TableRow
                  key={k}
                  className={empty ? "text-muted-foreground" : ""}
                >
                  <TableCell
                    className={cn(
                      "pl-4 font-medium",
                      empty ? "text-muted-foreground" : "text-foreground",
                    )}
                  >
                    {label}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-text-secondary">
                    {lv.total}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-text-secondary">
                    {empty
                      ? "—"
                      : `${lv.hits} / ${lv.retrieved} / ${lv.relevant}`}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-text-secondary">
                    {pct(lv.precision)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-text-secondary">
                    {pct(lv.recall)}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "pr-4 text-right tabular-nums",
                      empty
                        ? "font-medium text-muted-foreground"
                        : "font-semibold text-foreground",
                    )}
                  >
                    {pct(lv.f1)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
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
      className="flex min-w-0 flex-col gap-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[17px] font-semibold tracking-normal text-foreground wrap-anywhere">
              {run.name}
            </h2>
            <Badge
              variant={scores.passed === scores.total ? "success" : "warning"}
              className="tabular-nums"
            >
              {scores.passed}/{scores.total} 通过
            </Badge>
            {run.replay && <Badge variant="accent">重放记录</Badge>}
            <RunSuiteRevisionBadges
              suiteId={run.suiteId}
              evaluatedRevisionSha={run.evaluatedRevisionSha}
              suiteName={
                run.suiteId ? p.suiteNameById?.get(run.suiteId) : undefined
              }
            />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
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
                className="font-mono text-[11px] text-muted-foreground"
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
            filename={`routing-tasks-${(run.id ?? "run").slice(0, 8)}`}
            label="导出任务"
          />
          <JsonDownloadButton
            data={run}
            filename={`routing-eval-${(run.id ?? "run").slice(0, 8)}`}
            label="导出结果"
          />
        </div>
      </div>

      {previous && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-[8px] border border-accent-border bg-accent px-3.5 py-2.5 text-xs text-accent-foreground"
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
          "grid grid-cols-2 gap-px overflow-hidden rounded-[10px] bg-border-subtle",
          hasAbstentions ? "lg:grid-cols-5" : "lg:grid-cols-4",
        )}
      >
        <div className="bg-surface-subtle/65 px-4 py-3.5">
          <div className="text-[11.5px] font-medium text-muted-foreground">
            {hasAbstentions ? "正向场景覆盖 / 可用" : "场景覆盖率 / 可用覆盖"}
          </div>
          <div className="mt-1 font-mono text-[19px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">
            {pct(scores.coverage)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
            {hasAbstentions ? "正向可用" : "可用"} {pct(scores.readyCoverage)} (
            {scores.ready}/{scores.positive})
          </div>
        </div>
        <div className="bg-surface-subtle/65 px-4 py-3.5">
          <div className="text-[11.5px] font-medium text-muted-foreground">
            场景定位 F1
          </div>
          <div className="mt-1 font-mono text-[19px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">
            {pct(scores.f1)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
            P {pct(scores.precision)} · R {pct(scores.recall)}
          </div>
        </div>
        {hasAbstentions && (
          <div className="bg-surface-subtle/65 px-4 py-3.5">
            <div className="text-[11.5px] font-medium text-muted-foreground">
              拒答准确度
            </div>
            <div className="mt-1 font-mono text-[19px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">
              {pct(abstentionRate)}
            </div>
            <div className="mt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
              {abstentionPassed} / {abstentionTotal} 负例正确拒答
            </div>
          </div>
        )}
        <div className="bg-surface-subtle/65 px-4 py-3.5">
          <div className="text-[11.5px] font-medium text-muted-foreground">
            必需事实命中率
          </div>
          <div className="mt-1 font-mono text-[19px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">
            {pct(scores.factCoverage)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
            命中 {scores.matchedFacts} / {scores.requiredFacts}
          </div>
        </div>
        <div className="bg-surface-subtle/65 px-4 py-3.5">
          <div className="text-[11.5px] font-medium text-muted-foreground">
            总 Token 消耗
          </div>
          <div className="mt-1 font-mono text-[19px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">
            {formatTokenCount(scores.tokens)}
          </div>
          <div className="mt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
            单次预算 {formatTokenCount(run.maxTokens)}
          </div>
        </div>
      </div>

      {(scores.assessed > 0 || scores.paired > 0) && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[10px] bg-surface-subtle/60 px-4 py-2.5 text-xs tabular-nums text-text-secondary">
          <span>
            回答正确率（{scores.assessed} 次判定）：
            <strong className="ml-1 font-semibold text-foreground">
              {pct(scores.answerAccuracy)}
            </strong>
          </span>
          <span>
            任务成功率（{scores.paired} 对）：
            <strong className="ml-1 font-semibold text-foreground">
              {scores.paired
                ? `${pct(scores.baselineSuccess)} → ${pct(scores.assistedSuccess)}`
                : "—"}
            </strong>
          </span>
        </div>
      )}

      {scores.levels && <RoutingLevelMatrix levels={scores.levels} />}

      <p className="m-0 text-xs leading-5 text-muted-foreground">
        {hasAbstentions
          ? "正向覆盖率与定位 F1 仅统计正向用例，负例拒答准确度独立计分，不与未覆盖正向场景混淆；未覆盖和待复核的任务不计入定位精度；无对应真值或实测记录时显示「—」。"
          : "未覆盖和待复核的任务不计入定位精度；无对应真值或实测记录时显示「—」。"}
      </p>

      <div className="flex flex-col gap-3 border-t border-border-subtle pt-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold tracking-normal text-foreground">
            用例路由明细（{run.cases.length}）
          </h3>
        </div>

        <div className="divide-y divide-border-subtle border-y border-border-subtle">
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
                className="flex flex-col gap-2.5 px-1 py-4 text-[13px] transition-[background-color] duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-subtle/50"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      #{idx + 1}
                    </span>
                    <strong className="min-w-0 flex-1 font-semibold text-foreground wrap-anywhere">
                      {c.query}
                    </strong>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-xs tabular-nums text-muted-foreground">
                      {formatTokenCount(c.tokens)} tok
                    </span>
                    {c.strictLevels && (
                      <Badge
                        variant="outline"
                        className="border-border-subtle bg-surface-subtle text-[11px] font-normal text-text-secondary"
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

                <div className="grid grid-cols-1 gap-2 rounded-[8px] bg-surface-subtle/65 px-3.5 py-2.5 text-xs md:grid-cols-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-text-secondary">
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
                      <span className="text-muted-foreground">不应命中</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-text-secondary">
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
                      <span className="text-muted-foreground">无命中</span>
                    )}
                  </div>
                </div>

                {extraLevels.length > 0 && (
                  <div className="flex flex-col gap-1 rounded-[8px] bg-surface-subtle/50 px-3.5 py-2 text-xs">
                    {extraLevels.map(([label, exp, act]) => (
                      <div
                        key={label}
                        className="flex flex-wrap items-center gap-x-3 gap-y-0.5 wrap-anywhere"
                      >
                        <span className="font-medium text-text-secondary">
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

                {(c.missing.length > 0 || c.unavailable.length > 0) && (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-warn wrap-anywhere">
                    {c.missing.length > 0 && (
                      <span>缺失场景：{c.missing.join("、")}</span>
                    )}
                    {c.unavailable.length > 0 && (
                      <span>尚未生效：{c.unavailable.join("、")}</span>
                    )}
                  </div>
                )}

                {(c.missingPages.length > 0 || c.missingFacts.length > 0) && (
                  <p className="m-0 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-1.5 text-xs text-warn wrap-anywhere">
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
                      <div className="space-y-1.5 text-xs text-text-secondary wrap-anywhere">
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
                  <p className="m-0 text-xs text-muted-foreground wrap-anywhere">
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
    <div className="flex min-w-0 flex-col gap-3.5 rounded-[10px] border border-border-subtle bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-border-subtle pb-3">
        <span className="text-[13.5px] font-semibold tracking-normal text-foreground">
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
        <span className="inline-flex items-center gap-1 rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
          <span>综合 {armResult.dimensions.overall}</span>
          {overallDelta !== undefined && overallDelta !== 0 && (
            <span className={deltaTone(overallDelta)}>
              ({formatScoreDelta(overallDelta)})
            </span>
          )}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
          <span>功能 {armResult.dimensions.functional}</span>
          <span>实现 {armResult.dimensions.implementation}</span>
          <span>兼容安全 {armResult.dimensions.compatibilitySafety}</span>
          <span>工程 {armResult.dimensions.engineeringQuality}</span>
          <span className="text-border-strong">·</span>
          <span>{formatTokenCount(armResult.tokens)} tok</span>
          <span>{formatMs(armResult.latencyMs)}</span>
        </div>
      </div>

      <div
        aria-label={`${ARM_LABELS[armResult.arm]} 7 阶段概览`}
        className="grid grid-cols-7 gap-1.5 max-[640px]:grid-cols-4"
      >
        {BENCHMARK_STAGES.map((stage, i) => {
          const st = stageStatus.get(stage);
          return (
            <div
              key={stage}
              className={cn(
                "relative flex flex-col items-center justify-center gap-0.5 rounded-[7px] px-1.5 py-2 text-center text-[11px] leading-tight",
                st === "divergence"
                  ? "bg-warn-bg font-semibold text-warn shadow-[inset_0_0_0_1.5px_var(--warn-dot)]"
                  : st === "fail"
                    ? "bg-err-bg font-medium text-err shadow-[inset_0_0_0_1px_var(--err-border)]"
                    : st === "ok"
                      ? "bg-ok-bg/85 text-ok shadow-[inset_0_0_0_1px_var(--ok-border)]"
                      : "bg-surface-subtle text-muted-foreground",
              )}
            >
              <span className="inline-flex items-center gap-1 font-mono text-[10px] tabular-nums">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    st === "divergence"
                      ? "bg-warn-dot"
                      : st === "fail"
                        ? "bg-err-dot"
                        : st === "ok"
                          ? "bg-ok-dot"
                          : "bg-border-strong",
                  )}
                />
                <span>
                  {i + 1}.{stage}
                </span>
              </span>
              <span>{STAGE_LABELS[stage]}</span>
            </div>
          );
        })}
      </div>

      {fd && (
        <div
          className={cn(
            "flex flex-col gap-2 rounded-[8px] px-3.5 py-3 text-xs",
            DIVERGENCE_META[fd.rootCause].variant === "destructive"
              ? "bg-err-bg/60 shadow-[inset_3px_0_0_var(--err-dot)]"
              : "bg-warn-bg/65 shadow-[inset_3px_0_0_var(--warn-dot)]",
          )}
        >
          <div className="flex flex-wrap items-center gap-2">
            <I.AlertTriangle
              size={14}
              className={cn(
                "shrink-0",
                DIVERGENCE_META[fd.rootCause].variant === "destructive"
                  ? "text-err"
                  : "text-warn",
              )}
              aria-hidden
            />
            <span className="font-semibold tabular-nums text-foreground">
              首次分叉 · 第 {fd.stepIndex + 1} 步 · {STAGE_LABELS[fd.stage]} (
              {fd.stage})
            </span>
            <DivergencePill rootCause={fd.rootCause} showCode />
          </div>
          <p className="m-0 leading-5 text-foreground wrap-anywhere">
            {fd.explanation}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-text-secondary">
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

      <ol className="relative m-0 list-none space-y-2 border-l border-border-subtle pl-4">
        {armResult.trace.map((ev) => {
          const isDivergence = fd?.stepIndex === ev.stepIndex;
          return (
            <li
              key={`${ev.stepIndex}-${ev.stage}`}
              className={cn(
                "relative rounded-[8px] px-3.5 py-2.5 text-xs",
                isDivergence
                  ? "bg-warn-bg/60 shadow-[inset_0_0_0_1px_var(--warn-border)]"
                  : ev.ok
                    ? "bg-surface-subtle/60"
                    : "bg-err-bg/55 shadow-[inset_0_0_0_1px_var(--err-border)]",
              )}
            >
              <span
                className="absolute top-2.5 -left-[25px] flex size-4 items-center justify-center rounded-full bg-surface"
                aria-hidden="true"
              >
                {ev.ok ? (
                  <I.CheckCircle2 size={14} className="text-ok" />
                ) : (
                  <I.XCircle size={14} className="text-err" />
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                  #{ev.stepIndex + 1}
                </span>
                <Badge variant={ev.ok ? "outline" : "destructive"}>
                  {STAGE_LABELS[ev.stage]} · {ev.stage}
                </Badge>
                {isDivergence && fd && (
                  <DivergencePill rootCause={fd.rootCause} />
                )}
                {ev.tokens !== undefined && (
                  <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
                    {formatTokenCount(ev.tokens)} tok
                  </span>
                )}
              </div>
              <p className="m-0 mt-1.5 leading-5 text-foreground wrap-anywhere">
                {ev.summary}
              </p>
              {(ev.expected || ev.actual) && (
                <div className="mt-2 grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                  {ev.expected && (
                    <div className="rounded-[7px] border border-border-subtle bg-surface px-2.5 py-1.5 text-text-secondary wrap-anywhere">
                      <div>
                        <span className="font-medium text-foreground">
                          预期：
                        </span>
                        <span className="font-mono">{ev.expected}</span>
                      </div>
                      {renderInlinePathActions(ev.expected)}
                    </div>
                  )}
                  {ev.actual && (
                    <div className="rounded-[7px] border border-border-subtle bg-surface px-2.5 py-1.5 text-text-secondary wrap-anywhere">
                      <div>
                        <span className="font-medium text-foreground">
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
  canWrite: boolean;
  parentRun?: T.BenchmarkRun;
  parentError?: string;
  onRetryParent?: () => void;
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
  const [rerunError, setRerunError] = useState("");
  const [matrixFilter, setMatrixFilter] = useState<TaskMatrixFilter>("all");

  const failedTasks = useMemo(
    () =>
      run.tasks.filter((t) =>
        primaryArmsForTask(t, run.arms).some((a) => !a.passed),
      ),
    [run.tasks, run.arms],
  );

  const divergenceTaskCounts = useMemo(
    () =>
      Object.fromEntries(
        FIRST_DIVERGENCE_KINDS.map((kind) => [
          kind,
          run.tasks.filter((t) =>
            primaryArmsForTask(t, run.arms).some(
              (a) => a.firstDivergence?.rootCause === kind,
            ),
          ).length,
        ]),
      ) as Record<T.FirstDivergenceKind, number>,
    [run.tasks, run.arms],
  );

  const hasExplicitRerunFilter =
    rerunRootCauses.length > 0 || rerunTaskIds.length > 0;

  const previewAffectedCount = useMemo(() => {
    return run.tasks.filter((t) => {
      if (!hasExplicitRerunFilter)
        return primaryArmsForTask(t, run.arms).some((a) => !a.passed);
      if (rerunTaskIds.includes(t.taskId)) return true;
      return (
        rerunRootCauses.length > 0 &&
        primaryArmsForTask(t, run.arms).some(
          (a) =>
            a.firstDivergence !== undefined &&
            rerunRootCauses.includes(a.firstDivergence.rootCause),
        )
      );
    }).length;
  }, [
    run.tasks,
    run.arms,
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

  return (
    <section aria-label="交付基准详情" className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[17px] font-semibold tracking-normal text-foreground wrap-anywhere">
              {run.name}
            </h2>
            <Badge variant="outline">
              {RESOLVED_EXEC_MODE_LABELS[run.executionMode]}
            </Badge>
            {run.parentRunId && <Badge variant="accent">复跑记录</Badge>}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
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
              disabled={p.busy}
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
        <div className="flex flex-col gap-2 rounded-[10px] bg-accent/55 px-4 py-3 text-xs shadow-[inset_2px_0_0_var(--brand-blue)]">
          <div className="flex flex-wrap items-center gap-2">
            <I.GitBranch
              size={14}
              className="shrink-0 text-accent-foreground"
              aria-hidden
            />
            <span className="font-semibold text-accent-foreground">
              父运行关联
            </span>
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
            {matchedParent &&
              (matchedParent.sutVersion !== run.sutVersion ? (
                <span className="inline-flex items-center gap-1 text-foreground">
                  被测系统 {matchedParent.sutVersion}
                  <I.ArrowRight size={12} aria-hidden />
                  {run.sutVersion}
                </span>
              ) : matchedParent.revision &&
                run.revision &&
                matchedParent.revision !== run.revision ? (
                <span className="inline-flex items-center gap-1 font-mono text-foreground">
                  知识库版本 {matchedParent.revision.slice(0, 8)}
                  <I.ArrowRight size={12} aria-hidden />
                  {run.revision.slice(0, 8)}
                </span>
              ) : null)}
            {run.rerunTaskCount !== undefined && (
              <span className="tabular-nums text-text-secondary">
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
                    className="inline-flex items-center gap-1.5 rounded-[5px] border border-accent-border bg-surface px-2 py-0.5 text-foreground"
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
          {p.parentError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-warn-border bg-warn-bg px-3 py-1.5 text-xs text-warn"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                {matchedParent
                  ? `父运行对照刷新失败，当前保留上次内容：${p.parentError}`
                  : `父运行对照加载失败：${p.parentError}`}
              </span>
              {p.onRetryParent && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 shrink-0 bg-surface px-2"
                  onClick={p.onRetryParent}
                >
                  重试
                </Button>
              )}
            </div>
          )}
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
              ...(rerunRootCauses.length
                ? { rootCauses: rerunRootCauses }
                : {}),
              ...(rerunTaskIds.length ? { taskIds: rerunTaskIds } : {}),
              save: true,
            });
            if (!checked.success) {
              setRerunError("复跑参数有误，请检查筛选条件后重试。");
              return;
            }
            p.onRerun(checked.data);
          }}
          className="flex flex-col gap-3.5 rounded-[10px] border border-border-subtle bg-surface-subtle/60 p-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="m-0 text-[13.5px] font-semibold tracking-normal text-foreground">
              复跑受影响任务（基于 {run.name}）
            </h3>
            <span className="text-xs text-muted-foreground">
              沿用父运行的对照组与版本配置（{run.datasetVersion} /{" "}
              {run.sutVersion}），仅重跑命中筛选或受知识变更影响的任务
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-text-secondary">
              按首次分叉根因筛选
            </span>
            <div className="flex flex-wrap gap-3">
              {FIRST_DIVERGENCE_KINDS.map((kind) => (
                <label
                  key={kind}
                  className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-foreground"
                >
                  <Checkbox
                    aria-label={`根因筛选 ${DIVERGENCE_META[kind].label}`}
                    checked={rerunRootCauses.includes(kind)}
                    disabled={p.busy}
                    onCheckedChange={(v) => toggleRootCause(kind, Boolean(v))}
                  />
                  <span>{DIVERGENCE_META[kind].label}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    ({kind})
                  </span>
                  <span className="font-mono tabular-nums text-muted-foreground">
                    · {divergenceTaskCounts[kind]}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-text-secondary">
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
            <div className="flex max-h-40 flex-col divide-y divide-border-subtle overflow-y-auto overscroll-contain rounded-[8px] border border-border-subtle bg-surface">
              {run.tasks.map((task) => {
                const failedArms = task.arms.filter((a) => !a.passed);
                return (
                  <label
                    key={task.taskId}
                    className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-xs transition-[background-color] duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-hover"
                  >
                    <Checkbox
                      aria-label={`选择复跑任务 ${task.taskId}`}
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

          {rerunError && (
            <p
              role="alert"
              className="m-0 rounded-[8px] border border-err-border bg-err-bg px-3 py-2 text-xs text-err"
            >
              {rerunError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs">
              {hasExplicitRerunFilter ? (
                <Badge variant="accent" className="tabular-nums">
                  预计复跑 {previewAffectedCount} / {run.totalTasks}{" "}
                  个受影响任务
                </Badge>
              ) : (
                <span className="rounded-[6px] border border-accent-border bg-accent px-2.5 py-1 font-medium tabular-nums text-accent-foreground">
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

      <section
        aria-label="三组对照总览"
        className="flex flex-col gap-2.5 border-t border-border-subtle pt-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold tracking-normal text-foreground">
            三臂对照总览
          </h3>
          <span className="text-xs text-muted-foreground">
            对比无知识库 / RAG / 场景知识库在四项质量维度、通过率与 Token
            成本上的差异
          </span>
        </div>
        <div className="overflow-hidden rounded-[10px] border border-border-subtle bg-surface">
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
                          ? "bg-accent/60 hover:bg-accent"
                          : ""
                      }
                    >
                      <TableCell className="pl-4">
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
                        <div className="font-medium text-foreground">
                          {summary.passedTasks}/{summary.totalTasks} (
                          {pct(summary.passRate)})
                        </div>
                        {passRateDelta !== undefined && (
                          <div
                            className={cn(
                              "mt-0.5 inline-flex rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium",
                              passRateDelta > 0
                                ? "bg-ok-bg text-ok"
                                : passRateDelta < 0
                                  ? "bg-err-bg text-err"
                                  : "bg-surface-muted text-muted-foreground",
                            )}
                          >
                            {formatPctDelta(passRateDelta)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-text-secondary">
                        {summary.avgDimensions.functional}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-text-secondary">
                        {summary.avgDimensions.implementation}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-text-secondary">
                        {summary.avgDimensions.compatibilitySafety}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-text-secondary">
                        {summary.avgDimensions.engineeringQuality}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <div className="font-semibold text-foreground">
                          {summary.avgDimensions.overall}
                        </div>
                        {overallDelta !== undefined && (
                          <div
                            className={cn(
                              "mt-0.5 inline-flex rounded-[4px] px-1.5 py-0.5 text-[11px] font-medium",
                              overallDelta > 0
                                ? "bg-ok-bg text-ok"
                                : overallDelta < 0
                                  ? "bg-err-bg text-err"
                                  : "bg-surface-muted text-muted-foreground",
                            )}
                          >
                            {formatScoreDelta(overallDelta)}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="pr-4 text-right font-mono text-xs tabular-nums text-muted-foreground">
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

      <section
        aria-label="任务对照矩阵"
        className="flex flex-col gap-3 border-t border-border-subtle pt-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 text-[13.5px] font-semibold tracking-normal text-foreground">
              任务对照矩阵（{filteredTasks.length} / {run.tasks.length}）
            </h3>
            <span className="text-xs text-muted-foreground">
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

        <div className="hidden overflow-x-auto overscroll-x-contain rounded-[10px] border border-border-subtle bg-surface lg:block">
          <table className="w-full min-w-[760px] border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-border-subtle bg-surface-subtle/70">
                <th className="sticky left-0 z-10 min-w-[240px] max-w-[300px] border-r border-border-subtle bg-surface-subtle px-3 py-2 text-left text-[12px] font-medium text-muted-foreground">
                  任务
                </th>
                {run.arms.map((arm) => (
                  <th
                    key={arm}
                    className="min-w-[140px] px-3 py-2 text-left text-[12px] font-medium text-muted-foreground"
                  >
                    {ARM_LABELS[arm]}
                  </th>
                ))}
                <th className="min-w-[132px] px-3 py-2 text-left text-[12px] font-medium text-muted-foreground">
                  首次分叉归因
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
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
                      "group transition-[background-color] duration-[160ms] ease-[var(--ease-out)]",
                      isSelected ? "bg-accent/65" : "hover:bg-surface-subtle",
                    )}
                  >
                    <td
                      className={cn(
                        "sticky left-0 z-10 min-w-[240px] max-w-[300px] border-r border-border-subtle px-2.5 py-2 align-top transition-[background-color,box-shadow] duration-[160ms] ease-[var(--ease-out)]",
                        isSelected
                          ? "bg-accent shadow-[inset_2px_0_0_var(--brand-blue)]"
                          : "bg-surface group-hover:bg-surface-subtle",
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
                          <span className="font-mono text-[11px] text-muted-foreground">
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
                          className="line-clamp-1 font-semibold text-foreground"
                          title={task.title}
                        >
                          {task.title}
                        </span>
                        <span
                          className="line-clamp-1 text-xs text-muted-foreground"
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
                            className="px-3 py-2.5 align-middle text-xs text-muted-foreground"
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
                              "flex h-auto w-full flex-col items-start gap-1 whitespace-normal rounded-[6px] border px-2.5 py-2 text-left font-normal active:scale-100 motion-reduce:transition-none",
                              cellSelected
                                ? "border-accent-border bg-accent text-foreground shadow-[inset_0_0_0_1.5px_var(--brand-blue)] hover:bg-accent"
                                : "border-transparent hover:border-border-subtle hover:bg-surface",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-1.5 tabular-nums">
                              <span
                                className={cn(
                                  "font-mono text-xs font-semibold",
                                  armRes.passed ? "text-ok" : "text-err",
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
                            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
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
                  "flex flex-col gap-2.5 rounded-[10px] border p-3.5",
                  isSelected
                    ? "border-accent-border/75 bg-accent/55 shadow-[inset_2px_0_0_var(--brand-blue)]"
                    : "border-border-subtle bg-surface-subtle/40",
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
                      <span className="font-mono text-[11px] text-muted-foreground">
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
                    <span className="text-[13.5px] font-semibold text-foreground wrap-anywhere">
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
                <p className="m-0 text-xs text-muted-foreground wrap-anywhere">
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
                            "border-accent-border bg-accent text-foreground shadow-[inset_0_0_0_1.5px_var(--brand-blue)] hover:bg-accent",
                        )}
                      >
                        <div className="flex w-full items-center justify-between gap-1 text-xs">
                          <span className="font-medium text-foreground">
                            {ARM_LABELS[armRes.arm]}
                          </span>
                          <span
                            className={cn(
                              "font-mono font-semibold tabular-nums",
                              armRes.passed ? "text-ok" : "text-err",
                            )}
                          >
                            {armRes.passed ? "✓" : "✗"}{" "}
                            {armRes.dimensions.overall}
                          </span>
                        </div>
                        <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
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
          className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-warn-border bg-warn-bg px-4 py-3 text-xs text-warn"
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
          className="flex flex-col gap-4 rounded-[10px] border border-border-subtle border-t-2 border-t-[var(--brand-blue)] bg-surface-subtle/50 p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="accent">7 阶段轨迹对照</Badge>
                <span className="font-mono text-xs text-muted-foreground">
                  {activeTask.taskId}
                </span>
                <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground wrap-anywhere">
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
              <p className="m-0 text-xs text-text-secondary wrap-anywhere">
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
              <span className="text-xs font-medium text-muted-foreground">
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
                <span className="text-xs font-medium text-muted-foreground">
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
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-surface-subtle/60 px-4 py-3 text-xs text-text-secondary">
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
      className="flex min-w-0 flex-col gap-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[17px] font-semibold tracking-normal text-foreground wrap-anywhere">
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
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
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
        <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-accent-border bg-accent px-4 py-2.5 text-xs">
          <I.GitBranch
            size={14}
            className="shrink-0 text-accent-foreground"
            aria-hidden
          />
          <span className="font-semibold text-accent-foreground">
            父运行关联
          </span>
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
              className="font-mono text-foreground"
            >
              {middleTruncate(summary.parentRunId, 32)}
            </span>
          )}
          {summary.rerunTaskCount !== undefined && (
            <span className="tabular-nums text-text-secondary">
              复跑 {summary.rerunTaskCount} / {summary.totalTasks} 任务
            </span>
          )}
        </div>
      )}

      <div
        role="note"
        className="flex items-start gap-3 rounded-[10px] bg-surface-subtle/65 px-4 py-3 text-[13px] leading-5 text-text-secondary shadow-[inset_2px_0_0_var(--brand-blue)]"
      >
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-surface text-accent-foreground">
          <I.Lock size={14} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-foreground">
            受保护评测套件 · 只读汇总视图
          </div>
          <p className="m-0 mt-0.5 text-xs leading-5 text-muted-foreground">
            该评测关联受保护的评测套件，仅具写入权限的维护者可查看原始任务真值与完整轨迹
          </p>
        </div>
      </div>

      <section
        aria-label="三臂对照总览"
        className="flex flex-col gap-3 border-t border-border-subtle pt-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold tracking-normal text-foreground">
            三臂对照汇总
          </h3>
          <span className="text-xs text-muted-foreground">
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
                    ? "border-accent-border/75 bg-accent/45 shadow-[inset_2px_0_0_var(--brand-blue)]"
                    : "border-border-subtle bg-surface-subtle/50",
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[13.5px] font-semibold text-foreground">
                      {ARM_LABELS[armSummary.arm]}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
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
                    <div className="text-[11px] text-muted-foreground">
                      综合
                    </div>
                    <div className="flex items-baseline justify-end gap-1">
                      <span className="font-mono text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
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

                <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border-subtle pt-3 text-xs tabular-nums">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">功能正确性</span>
                    <span className="font-mono font-medium text-foreground">
                      {armSummary.avgDimensions.functional}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">实现完整度</span>
                    <span className="font-mono font-medium text-foreground">
                      {armSummary.avgDimensions.implementation}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">兼容与安全</span>
                    <span className="font-mono font-medium text-foreground">
                      {armSummary.avgDimensions.compatibilitySafety}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">工程质量</span>
                    <span className="font-mono font-medium text-foreground">
                      {armSummary.avgDimensions.engineeringQuality}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2 border-t border-border-subtle pt-2.5">
                  <div className="flex items-center justify-between gap-2 font-mono text-[11.5px] tabular-nums text-muted-foreground">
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
  kbAccessDenied = false,
  onKbAccessDenied,
  onRetryKbAccess,
  onNotify,
}: EvalsViewProps) {
  const queryClient = useQueryClient();
  const apiScope = api.getApiConnectionScope(config);
  const kbScope = `${apiScope}:${kb.id}`;
  const [localKbDeniedScope, setLocalKbDeniedScope] = useState<string | null>(
    null,
  );
  const [localRoutingDeniedScope, setLocalRoutingDeniedScope] = useState<
    string | null
  >(() => (isKbPageWriteDenied(config, kb.id) ? kbScope : null));
  const [routingRetrying, setRoutingRetrying] = useState(false);
  const [routingRetryError, setRoutingRetryError] = useState("");
  const [activeTab, setActiveTab] = useState<EvalTabKey>(
    initialTab ?? "routing",
  );
  const [routingMobilePane, setRoutingMobilePane] = useState<MobilePane>(
    initialTab !== "benchmark" && selectedRunId ? "detail" : "list",
  );
  const [benchMobilePane, setBenchMobilePane] = useState<MobilePane>(
    initialTab === "benchmark" && selectedRunId ? "detail" : "list",
  );

  const [evalSuitesPage, setEvalSuitesPage] = useState(1);
  const [suiteActionBusy, setSuiteActionBusy] = useState<string | null>(null);
  const [quickEvalError, setQuickEvalError] = useState("");

  const [routingPage, setRoutingPage] = useState(1);
  const [localRoutingRunId, setLocalRoutingRunId] = useState<
    string | undefined
  >(initialTab !== "benchmark" ? selectedRunId : undefined);
  const [previousRoutingRun, setPreviousRoutingRun] =
    useState<T.EvaluationRun>();
  const [routingReplaying, setRoutingReplaying] = useState(false);

  const [benchPage, setBenchPage] = useState(1);
  const [localBenchRunId, setLocalBenchRunId] = useState<string | undefined>(
    initialTab === "benchmark" ? selectedRunId : undefined,
  );
  const [localBenchTaskId, setLocalBenchTaskId] = useState<string | undefined>(
    initialTab === "benchmark" ? selectedTaskId : undefined,
  );
  const [localBenchArm, setLocalBenchArm] = useState<
    T.BenchmarkArm | undefined
  >(initialTab === "benchmark" ? normalizeArm(selectedArm) : undefined);
  const [cachedBenchSummary, setCachedBenchSummary] =
    useState<T.BenchmarkRunSummary | null>(null);
  const [benchRerunning, setBenchRerunning] = useState(false);

  const suiteActionSeqRef = useRef(0);
  const routingRunSeqRef = useRef(0);
  const benchRunSeqRef = useRef(0);
  const routingRetrySeqRef = useRef(0);
  const prevKbIdRef = useRef(kb.id);
  const prevKbScopeRef = useRef(kbScope);
  const prevKbAccessDeniedRef = useRef(Boolean(kbAccessDenied));
  const prevCanWriteRef = useRef(canWrite);
  const lastKbDeniedSigRef = useRef("");
  const lastRoutingDeniedSigRef = useRef("");
  const prevRoutingDeniedEffectiveRef = useRef(false);
  const prevInitialTabRef = useRef(initialTab);
  const prevSelectedRunIdRef = useRef(selectedRunId);
  const prevSelectedTaskIdRef = useRef(selectedTaskId);
  const prevSelectedArmRef = useRef(selectedArm);

  useEffect(() => {
    if (prevKbScopeRef.current === kbScope) return;
    prevKbScopeRef.current = kbScope;
    routingRetrySeqRef.current += 1;
    setLocalKbDeniedScope(null);
    setLocalRoutingDeniedScope(
      isKbPageWriteDenied(config, kb.id) ? kbScope : null,
    );
    setRoutingRetrying(false);
    setRoutingRetryError("");
    lastKbDeniedSigRef.current = "";
    lastRoutingDeniedSigRef.current = "";
    prevRoutingDeniedEffectiveRef.current = false;
  }, [kbScope, config, kb.id]);

  useEffect(() => {
    const wasDenied = prevKbAccessDeniedRef.current;
    prevKbAccessDeniedRef.current = Boolean(kbAccessDenied);
    if (wasDenied && !kbAccessDenied) {
      routingRetrySeqRef.current += 1;
      setLocalKbDeniedScope(null);
      setLocalRoutingDeniedScope(
        isKbPageWriteDenied(config, kb.id) ? kbScope : null,
      );
      setRoutingRetrying(false);
      setRoutingRetryError("");
      void queryClient.resetQueries({
        queryKey: qk.kb(config, kb.id),
        predicate: (q) =>
          q.queryKey[3] !== "sync" && isAccessDeniedError(q.state.error),
      });
    }
  }, [kbAccessDenied, queryClient, config, kb.id, kbScope]);

  useEffect(() => {
    const prev = prevCanWriteRef.current;
    prevCanWriteRef.current = canWrite;
    if (prev && !canWrite) {
      routingRetrySeqRef.current += 1;
      setLocalRoutingDeniedScope(
        isKbPageWriteDenied(config, kb.id) ? kbScope : null,
      );
      setRoutingRetrying(false);
      setRoutingRetryError("");
      setPreviousRoutingRun(undefined);
    } else if (!prev && canWrite) {
      setLocalRoutingDeniedScope(
        isKbPageWriteDenied(config, kb.id) ? kbScope : null,
      );
    }
  }, [canWrite, config, kb.id, kbScope]);

  useEffect(
    () => () => {
      suiteActionSeqRef.current += 1;
      routingRunSeqRef.current += 1;
      benchRunSeqRef.current += 1;
      routingRetrySeqRef.current += 1;
    },
    [kb.id],
  );

  useEffect(() => {
    if (prevKbIdRef.current === kb.id) return;
    prevKbIdRef.current = kb.id;
    suiteActionSeqRef.current += 1;
    routingRunSeqRef.current += 1;
    benchRunSeqRef.current += 1;
    routingRetrySeqRef.current += 1;

    const nextTab = initialTab ?? "routing";
    setActiveTab(nextTab);
    setEvalSuitesPage(1);
    setSuiteActionBusy(null);
    setQuickEvalError("");
    setRoutingPage(1);
    setLocalRoutingRunId(nextTab === "routing" ? selectedRunId : undefined);
    setPreviousRoutingRun(undefined);
    setRoutingReplaying(false);
    setRoutingMobilePane(
      nextTab === "routing" && selectedRunId ? "detail" : "list",
    );
    setLocalKbDeniedScope(null);
    setLocalRoutingDeniedScope(
      isKbPageWriteDenied(config, kb.id) ? kbScope : null,
    );
    setRoutingRetrying(false);
    setRoutingRetryError("");
    lastKbDeniedSigRef.current = "";
    lastRoutingDeniedSigRef.current = "";
    prevRoutingDeniedEffectiveRef.current = false;

    setBenchPage(1);
    setLocalBenchRunId(nextTab === "benchmark" ? selectedRunId : undefined);
    setLocalBenchTaskId(nextTab === "benchmark" ? selectedTaskId : undefined);
    setLocalBenchArm(
      nextTab === "benchmark" ? normalizeArm(selectedArm) : undefined,
    );
    setCachedBenchSummary(null);
    setBenchRerunning(false);
    setBenchMobilePane(
      nextTab === "benchmark" && selectedRunId ? "detail" : "list",
    );
  }, [
    kb.id,
    kbScope,
    config,
    initialTab,
    selectedRunId,
    selectedTaskId,
    selectedArm,
  ]);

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
        if (selectedRunId) setRoutingMobilePane("detail");
      }
    } else {
      if (runChanged || tabChanged) {
        setLocalBenchRunId(selectedRunId);
        if (selectedRunId) setBenchMobilePane("detail");
      }
      if (taskChanged || tabChanged) setLocalBenchTaskId(selectedTaskId);
      if (armChanged || tabChanged) setLocalBenchArm(normalizeArm(selectedArm));
    }
  }, [initialTab, selectedRunId, selectedTaskId, selectedArm]);

  const kbDenied = Boolean(kbAccessDenied) || localKbDeniedScope === kbScope;

  const scenariosQuery = useQuery({
    ...kbScenariosQuery(config, kb.id),
    enabled: !kbDenied,
  });
  const scenariosTerminalError =
    !kbDenied &&
    scenariosQuery.isError &&
    isTerminalAccessError(scenariosQuery.error);

  useEffect(() => {
    if (!scenariosTerminalError || isAccessDeniedError(scenariosQuery.error)) {
      return;
    }
    purgeQueryData(queryClient, qk.kbScenarios(config, kb.id));
  }, [
    scenariosTerminalError,
    scenariosQuery.error,
    scenariosQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  const catalogByPath = useMemo(
    () =>
      new Map(
        (!kbDenied && !scenariosTerminalError
          ? (scenariosQuery.data?.items ?? [])
          : []
        ).map((s) => [s.path, s]),
      ),
    [kbDenied, scenariosQuery.data, scenariosTerminalError],
  );

  const evalSuitesParams = useMemo(
    () => ({ page: evalSuitesPage, pageSize: EVAL_SUITES_PAGE_SIZE }),
    [evalSuitesPage],
  );
  const evalSuitesQuery = useQuery({
    ...kbEvalSuitesQuery(config, kb.id, evalSuitesParams),
    enabled: !kbDenied,
  });
  const evalSuitesTerminalError =
    !kbDenied &&
    evalSuitesQuery.isError &&
    isTerminalAccessError(evalSuitesQuery.error);

  useEffect(() => {
    if (
      !evalSuitesTerminalError ||
      isAccessDeniedError(evalSuitesQuery.error)
    ) {
      return;
    }
    purgeQueryData(
      queryClient,
      qk.kbEvalSuites(config, kb.id, evalSuitesParams),
    );
  }, [
    evalSuitesTerminalError,
    evalSuitesQuery.error,
    evalSuitesQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    evalSuitesParams,
  ]);

  useEffect(() => {
    const res = evalSuitesQuery.data;
    if (!res || kbDenied || evalSuitesTerminalError) return;
    if (res.pagination.total === 0) {
      if (evalSuitesPage !== 1) setEvalSuitesPage(1);
      return;
    }
    const maxPage = Math.max(1, res.pagination.totalPages);
    if (res.items.length === 0 && evalSuitesPage > maxPage) {
      setEvalSuitesPage(maxPage);
    }
  }, [evalSuitesQuery.data, kbDenied, evalSuitesTerminalError, evalSuitesPage]);

  const evalSuitesData =
    !kbDenied && !evalSuitesTerminalError ? evalSuitesQuery.data : undefined;
  const evalSuites = useMemo(
    () => evalSuitesData?.items ?? [],
    [evalSuitesData],
  );
  const evalSuitesTotal = evalSuitesData?.pagination.total ?? 0;
  const evalSuitesPagination = evalSuitesData?.pagination ?? null;
  const evalSuitesLoaded = evalSuitesData !== undefined;
  const evalSuitesLoading =
    !kbDenied &&
    (evalSuitesQuery.isPending ||
      (!evalSuitesData && evalSuitesQuery.isFetching));
  const evalSuitesRefreshing =
    !kbDenied && evalSuitesLoaded && evalSuitesQuery.isFetching;
  const evalSuitesError =
    !kbDenied && evalSuitesQuery.isError
      ? errMsg(evalSuitesQuery.error, "无法加载已保存评测集列表")
      : "";
  const evalSuitesRefreshError =
    evalSuitesError && !evalSuitesTerminalError && evalSuites.length > 0
      ? evalSuitesError
      : "";
  const suiteNameById = useMemo(
    () => new Map(evalSuites.map((s) => [s.id, s.name])),
    [evalSuites],
  );

  const routingHistoryQuery = useQuery({
    ...kbScenarioEvaluationsQuery(config, kb.id, routingPage),
    enabled: canWrite && !kbDenied,
  });
  const routingHistTerminalError =
    canWrite &&
    !kbDenied &&
    routingHistoryQuery.isError &&
    isTerminalAccessError(routingHistoryQuery.error);

  useEffect(() => {
    if (
      !routingHistTerminalError ||
      isAccessDeniedError(routingHistoryQuery.error)
    ) {
      return;
    }
    purgeQueryData(
      queryClient,
      qk.kbScenarioEvaluations(config, kb.id, routingPage),
    );
  }, [
    routingHistTerminalError,
    routingHistoryQuery.error,
    routingHistoryQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    routingPage,
  ]);

  const routingHistDeniedActive =
    canWrite &&
    !kbDenied &&
    !routingHistoryQuery.isFetching &&
    isAccessDeniedError(routingHistoryQuery.error);

  const persistedPageWriteDenied = useSyncExternalStore(
    subscribeKbPageWriteDenied,
    () => isKbPageWriteDenied(config, kb.id),
    () => false,
  );
  const baseRoutingItems =
    canWrite &&
    !kbDenied &&
    !routingHistDeniedActive &&
    localRoutingDeniedScope !== kbScope &&
    !persistedPageWriteDenied &&
    !routingHistTerminalError
      ? (routingHistoryQuery.data?.items ?? [])
      : [];
  const effectiveRoutingRunId =
    localRoutingRunId ??
    (activeTab === "routing" ? selectedRunId : undefined) ??
    baseRoutingItems[0]?.id;

  const routingDetailCachedState =
    canWrite && !kbDenied && effectiveRoutingRunId
      ? queryClient.getQueryState(
          qk.kbScenarioEvaluation(config, kb.id, effectiveRoutingRunId),
        )
      : undefined;
  const routingDetailCachedError =
    routingDetailCachedState?.fetchStatus !== "fetching"
      ? routingDetailCachedState?.error
      : undefined;
  const routingAccessDenied =
    canWrite &&
    !kbDenied &&
    (localRoutingDeniedScope === kbScope ||
      persistedPageWriteDenied ||
      routingHistDeniedActive ||
      isAccessDeniedError(routingDetailCachedError));

  const routingHistory =
    canWrite && !kbDenied && !routingAccessDenied && !routingHistTerminalError
      ? routingHistoryQuery.data
      : undefined;
  const routingHistLoaded =
    !canWrite ||
    (!kbDenied && !routingAccessDenied && routingHistory !== undefined);
  const routingHistLoading =
    canWrite &&
    !kbDenied &&
    !routingAccessDenied &&
    (routingHistoryQuery.isPending ||
      (!routingHistory && routingHistoryQuery.isFetching));
  const routingHistRefreshing =
    canWrite &&
    !kbDenied &&
    !routingAccessDenied &&
    routingHistLoaded &&
    routingHistoryQuery.isFetching;
  const routingHistError =
    canWrite && !kbDenied && !routingAccessDenied && routingHistoryQuery.isError
      ? errMsg(routingHistoryQuery.error, "无法加载四层路由评测历史")
      : "";

  const benchHistoryParams = useMemo(
    () => ({ page: benchPage, pageSize: BENCH_HISTORY_PAGE_SIZE }),
    [benchPage],
  );
  const benchHistoryQuery = useQuery({
    ...kbBenchmarksQuery(config, kb.id, benchHistoryParams),
    enabled: !kbDenied,
  });
  const benchHistDeniedActive =
    kbDenied ||
    (!benchHistoryQuery.isFetching &&
      isAccessDeniedError(benchHistoryQuery.error));
  const benchHistTerminalError =
    !kbDenied &&
    benchHistoryQuery.isError &&
    isTerminalAccessError(benchHistoryQuery.error);

  useEffect(() => {
    if (
      !benchHistTerminalError ||
      isAccessDeniedError(benchHistoryQuery.error)
    ) {
      return;
    }
    purgeQueryData(
      queryClient,
      qk.kbBenchmarks(config, kb.id, benchHistoryParams),
    );
  }, [
    benchHistTerminalError,
    benchHistoryQuery.error,
    benchHistoryQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    benchHistoryParams,
  ]);

  const benchHistory =
    !benchHistDeniedActive && !benchHistTerminalError
      ? benchHistoryQuery.data
      : undefined;
  const benchHistLoaded = benchHistory !== undefined;
  const benchHistLoading =
    !benchHistDeniedActive &&
    (benchHistoryQuery.isPending ||
      (!benchHistory && benchHistoryQuery.isFetching));
  const benchHistRefreshing =
    !benchHistDeniedActive && benchHistLoaded && benchHistoryQuery.isFetching;
  const benchHistError =
    !benchHistDeniedActive && benchHistoryQuery.isError
      ? errMsg(benchHistoryQuery.error, "无法加载交付基准对照历史")
      : "";

  const routingDetailEnabled =
    canWrite &&
    !kbDenied &&
    !routingAccessDenied &&
    Boolean(effectiveRoutingRunId);
  const routingDetailQuery = useQuery({
    ...kbScenarioEvaluationQuery(config, kb.id, effectiveRoutingRunId ?? ""),
    enabled: routingDetailEnabled,
  });
  const routingDetailTerminalError =
    canWrite &&
    !kbDenied &&
    Boolean(effectiveRoutingRunId) &&
    routingDetailQuery.isError &&
    isTerminalAccessError(routingDetailQuery.error);

  useEffect(() => {
    if (
      !routingDetailTerminalError ||
      !effectiveRoutingRunId ||
      isAccessDeniedError(routingDetailQuery.error)
    ) {
      return;
    }
    purgeQueryData(
      queryClient,
      qk.kbScenarioEvaluation(config, kb.id, effectiveRoutingRunId),
    );
  }, [
    routingDetailTerminalError,
    effectiveRoutingRunId,
    routingDetailQuery.error,
    routingDetailQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  const routingDetailForbidden =
    canWrite &&
    !kbDenied &&
    Boolean(effectiveRoutingRunId) &&
    !routingDetailQuery.isFetching &&
    isAccessDeniedError(routingDetailQuery.error);
  const routingAccessDeniedEffective =
    routingAccessDenied || routingDetailForbidden;
  const effectiveCanWrite = canWrite && !routingAccessDeniedEffective;

  const displayedRoutingRun =
    routingDetailEnabled &&
    !routingAccessDeniedEffective &&
    !routingDetailTerminalError &&
    routingDetailQuery.data?.kbId === kb.id &&
    routingDetailQuery.data.id === effectiveRoutingRunId
      ? routingDetailQuery.data
      : null;

  const routingItems = useMemo(() => {
    if (kbDenied || routingAccessDeniedEffective) return [];
    const base = routingHistory?.items ?? [];
    if (
      displayedRoutingRun?.id &&
      displayedRoutingRun.kbId === kb.id &&
      !base.some((item) => item.id === displayedRoutingRun.id)
    )
      return [displayedRoutingRun, ...base];
    return base;
  }, [
    kbDenied,
    routingAccessDeniedEffective,
    routingHistory,
    displayedRoutingRun,
    kb.id,
  ]);

  const routingHistRefreshError =
    routingHistError && !routingHistTerminalError && Boolean(routingHistory)
      ? routingHistError
      : "";

  const routingDetailRawError =
    routingDetailEnabled &&
    !routingAccessDeniedEffective &&
    routingDetailQuery.isError
      ? errMsg(
          routingDetailQuery.error,
          "无法加载该路由评测记录，可能不存在或当前账号无权访问",
        )
      : "";
  const routingDetailBlockingError =
    routingDetailRawError &&
    (routingDetailTerminalError || !displayedRoutingRun)
      ? routingDetailRawError
      : "";
  const routingDetailRefreshError =
    routingDetailRawError &&
    !routingDetailTerminalError &&
    Boolean(displayedRoutingRun)
      ? routingDetailRawError
      : "";
  const routingDetailPending = Boolean(
    routingDetailEnabled &&
    !routingAccessDeniedEffective &&
    !displayedRoutingRun &&
    !routingDetailBlockingError &&
    (routingDetailQuery.isPending || routingDetailQuery.isFetching),
  );

  const baseBenchItems = useMemo(
    () => benchHistory?.items ?? [],
    [benchHistory],
  );
  const defaultBenchRunId = effectiveCanWrite
    ? baseBenchItems[0]?.id
    : (baseBenchItems.find((item) => !isSuiteBackedBenchmark(item))?.id ??
      baseBenchItems[0]?.id);

  const effectiveBenchRunId =
    localBenchRunId ??
    (activeTab === "benchmark" ? selectedRunId : undefined) ??
    defaultBenchRunId;

  const liveBenchSummary = useMemo(
    () =>
      effectiveBenchRunId
        ? (baseBenchItems.find((item) => item.id === effectiveBenchRunId) ??
          null)
        : null,
    [baseBenchItems, effectiveBenchRunId],
  );

  useEffect(() => {
    if (liveBenchSummary) setCachedBenchSummary(liveBenchSummary);
  }, [liveBenchSummary]);

  const knownBenchSummary =
    liveBenchSummary ??
    (!benchHistDeniedActive &&
    !benchHistTerminalError &&
    cachedBenchSummary &&
    cachedBenchSummary.kbId === kb.id &&
    cachedBenchSummary.id === effectiveBenchRunId
      ? cachedBenchSummary
      : null);

  const benchSummaryScanKey = useMemo(
    () =>
      [
        ...qk.kbBenchmarks(config, kb.id),
        "summary-scan",
        effectiveBenchRunId ?? "",
      ] as const,
    [config, kb.id, effectiveBenchRunId],
  );
  const benchHistTransientError =
    !benchHistDeniedActive &&
    benchHistoryQuery.isError &&
    !benchHistTerminalError;
  const benchSummaryScanCached =
    !effectiveCanWrite &&
    !benchHistDeniedActive &&
    !benchHistTerminalError &&
    effectiveBenchRunId
      ? queryClient.getQueryData<
          Awaited<ReturnType<typeof scanBenchmarkSummary>>
        >(benchSummaryScanKey)
      : undefined;
  const hasScannedSummaryCached =
    benchSummaryScanCached?.status === "found" &&
    benchSummaryScanCached.summary.id === effectiveBenchRunId &&
    benchSummaryScanCached.summary.kbId === kb.id;
  const viewerScanAllowed =
    benchHistLoaded || benchHistTransientError || hasScannedSummaryCached;

  const viewerNeedsSummaryWait =
    !effectiveCanWrite &&
    !benchHistDeniedActive &&
    Boolean(effectiveBenchRunId) &&
    !knownBenchSummary &&
    !viewerScanAllowed &&
    !benchHistTerminalError;
  const viewerScanNeeded =
    !effectiveCanWrite &&
    !benchHistDeniedActive &&
    Boolean(effectiveBenchRunId) &&
    !knownBenchSummary &&
    viewerScanAllowed;
  const benchSummaryScanQuery = useQuery({
    queryKey: benchSummaryScanKey,
    enabled: viewerScanNeeded,
    staleTime: 1_200,
    queryFn: ({ signal }) =>
      scanBenchmarkSummary(
        queryClient,
        config,
        kb.id,
        effectiveBenchRunId ?? "",
        signal,
      ),
  });
  const benchSummaryScanTerminalError =
    viewerScanNeeded &&
    benchSummaryScanQuery.isError &&
    isTerminalAccessError(benchSummaryScanQuery.error);

  useEffect(() => {
    if (
      !benchSummaryScanTerminalError ||
      isAccessDeniedError(benchSummaryScanQuery.error)
    ) {
      return;
    }
    purgeQueryData(queryClient, benchSummaryScanKey);
  }, [
    benchSummaryScanTerminalError,
    benchSummaryScanQuery.error,
    benchSummaryScanQuery.errorUpdatedAt,
    queryClient,
    benchSummaryScanKey,
  ]);

  const scannedBenchSummary =
    viewerScanNeeded &&
    !benchSummaryScanTerminalError &&
    benchSummaryScanQuery.data?.status === "found" &&
    benchSummaryScanQuery.data.summary.id === effectiveBenchRunId &&
    benchSummaryScanQuery.data.summary.kbId === kb.id
      ? benchSummaryScanQuery.data.summary
      : null;

  const benchSummaryScanRefreshError =
    viewerScanNeeded &&
    benchSummaryScanQuery.isError &&
    !benchSummaryScanTerminalError &&
    Boolean(benchSummaryScanQuery.data)
      ? errMsg(
          benchSummaryScanQuery.error,
          "无法刷新基准摘要索引，当前保留上次内容",
        )
      : "";

  const selectedBenchSummary = !benchHistDeniedActive
    ? (knownBenchSummary ?? scannedBenchSummary)
    : null;

  const displayedSuiteBackedSummary =
    !effectiveCanWrite &&
    selectedBenchSummary &&
    isSuiteBackedBenchmark(selectedBenchSummary)
      ? selectedBenchSummary
      : null;

  const benchDetailEnabled =
    !benchHistDeniedActive &&
    Boolean(effectiveBenchRunId) &&
    !displayedSuiteBackedSummary &&
    !viewerNeedsSummaryWait &&
    (effectiveCanWrite || Boolean(selectedBenchSummary));

  const benchDetailQuery = useQuery({
    ...kbBenchmarkQuery(config, kb.id, effectiveBenchRunId ?? ""),
    enabled: benchDetailEnabled,
  });
  const benchDetailTerminalError =
    !benchHistDeniedActive &&
    Boolean(effectiveBenchRunId) &&
    benchDetailQuery.isError &&
    isTerminalAccessError(benchDetailQuery.error);

  useEffect(() => {
    if (!benchDetailTerminalError || !effectiveBenchRunId) return;
    purgeQueryData(
      queryClient,
      qk.kbBenchmark(config, kb.id, effectiveBenchRunId),
    );
  }, [
    benchDetailTerminalError,
    effectiveBenchRunId,
    benchDetailQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  const displayedBenchRun =
    benchDetailEnabled &&
    !benchDetailTerminalError &&
    benchDetailQuery.data?.kbId === kb.id &&
    benchDetailQuery.data.id === effectiveBenchRunId &&
    (effectiveCanWrite || !isSuiteBackedBenchmark(benchDetailQuery.data))
      ? benchDetailQuery.data
      : null;

  const benchDetailProvesSuiteBacked = Boolean(
    (selectedBenchSummary && isSuiteBackedBenchmark(selectedBenchSummary)) ||
    (benchDetailQuery.data && isSuiteBackedBenchmark(benchDetailQuery.data)),
  );
  const benchDetailProvesOrdinary = Boolean(
    (selectedBenchSummary && !isSuiteBackedBenchmark(selectedBenchSummary)) ||
    (benchDetailQuery.data && !isSuiteBackedBenchmark(benchDetailQuery.data)),
  );
  const benchDetail403IsKbDenied = benchDetailProvesOrdinary;
  const benchDetail403IsPageWriteDenied =
    benchDetailProvesSuiteBacked || !benchDetailProvesOrdinary;

  const benchItems = useMemo(() => {
    if (benchHistDeniedActive) return [];
    const base = benchHistory?.items ?? [];
    if (
      displayedBenchRun &&
      displayedBenchRun.kbId === kb.id &&
      !base.some((item) => item.id === displayedBenchRun.id)
    )
      return [displayedBenchRun, ...base];
    return base;
  }, [benchHistDeniedActive, benchHistory, displayedBenchRun, kb.id]);

  const benchHistRefreshError =
    benchHistError && !benchHistTerminalError && Boolean(benchHistory)
      ? benchHistError
      : "";

  const benchDetailRestriction:
    | { runId: string; reason: "forbidden" }
    | { runId: string; reason: "scan_limit"; scannedCount: number }
    | null = (() => {
    if (
      effectiveCanWrite ||
      benchHistDeniedActive ||
      displayedSuiteBackedSummary ||
      !effectiveBenchRunId
    ) {
      return null;
    }
    if (
      viewerScanNeeded &&
      !benchSummaryScanTerminalError &&
      benchSummaryScanQuery.data?.status === "limit_reached"
    ) {
      return {
        runId: effectiveBenchRunId,
        reason: "scan_limit",
        scannedCount: benchSummaryScanQuery.data.scannedCount,
      };
    }
    if (
      !benchDetailProvesOrdinary &&
      !benchDetailQuery.isFetching &&
      benchDetailQuery.isError &&
      isForbiddenError(benchDetailQuery.error)
    ) {
      return { runId: effectiveBenchRunId, reason: "forbidden" };
    }
    return null;
  })();

  const benchDetailForbidden = benchDetailRestriction !== null;

  const benchDetailBlockingError = (() => {
    if (
      benchHistDeniedActive ||
      benchDetailForbidden ||
      displayedSuiteBackedSummary
    ) {
      return "";
    }
    if (viewerScanNeeded && !selectedBenchSummary) {
      if (
        benchSummaryScanQuery.isError &&
        (benchSummaryScanTerminalError || !benchSummaryScanQuery.data)
      ) {
        return errMsg(
          benchSummaryScanQuery.error,
          "无法加载该交付基准记录，可能不存在或当前账号无权访问",
        );
      }
      if (benchSummaryScanQuery.data?.status === "not_found") {
        return "未找到该交付基准记录，可能已被删除或不属于当前知识库";
      }
    }
    if (
      benchDetailEnabled &&
      benchDetailQuery.isError &&
      (benchDetailTerminalError || !displayedBenchRun)
    ) {
      return errMsg(
        benchDetailQuery.error,
        "无法加载该交付基准记录，可能不存在或当前账号无权访问",
      );
    }
    return "";
  })();

  const benchDetailRefreshError =
    benchDetailEnabled &&
    benchDetailQuery.isError &&
    !benchDetailTerminalError &&
    Boolean(displayedBenchRun)
      ? errMsg(
          benchDetailQuery.error,
          "无法加载该交付基准记录，可能不存在或当前账号无权访问",
        )
      : "";

  const benchDetailPending = Boolean(
    !benchHistDeniedActive &&
    !displayedSuiteBackedSummary &&
    !benchDetailForbidden &&
    !benchDetailBlockingError &&
    ((viewerScanNeeded &&
      !selectedBenchSummary &&
      (benchSummaryScanQuery.isPending || benchSummaryScanQuery.isFetching)) ||
      (benchDetailEnabled &&
        !displayedBenchRun &&
        (benchDetailQuery.isPending || benchDetailQuery.isFetching))),
  );

  const parentRunId = displayedBenchRun?.parentRunId ?? undefined;
  const knownParentSummary = useMemo(() => {
    if (!parentRunId || benchHistDeniedActive) return undefined;
    return (
      benchItems.find((item) => item.id === parentRunId) ??
      (!benchHistTerminalError &&
      cachedBenchSummary?.kbId === kb.id &&
      cachedBenchSummary.id === parentRunId
        ? cachedBenchSummary
        : undefined)
    );
  }, [
    benchItems,
    benchHistDeniedActive,
    benchHistTerminalError,
    cachedBenchSummary,
    kb.id,
    parentRunId,
  ]);

  const parentScanNeeded =
    !effectiveCanWrite &&
    !benchHistDeniedActive &&
    Boolean(parentRunId) &&
    !knownParentSummary;
  const parentSummaryScanKey = useMemo(
    () =>
      [
        ...qk.kbBenchmarks(config, kb.id),
        "summary-scan",
        parentRunId ?? "",
      ] as const,
    [config, kb.id, parentRunId],
  );
  const parentSummaryScanQuery = useQuery({
    queryKey: parentSummaryScanKey,
    enabled: parentScanNeeded,
    staleTime: 1_200,
    queryFn: ({ signal }) =>
      scanBenchmarkSummary(
        queryClient,
        config,
        kb.id,
        parentRunId ?? "",
        signal,
      ),
  });
  const parentSummaryScanTerminalError =
    parentScanNeeded &&
    parentSummaryScanQuery.isError &&
    isTerminalAccessError(parentSummaryScanQuery.error);

  useEffect(() => {
    if (
      !parentSummaryScanTerminalError ||
      isAccessDeniedError(parentSummaryScanQuery.error)
    ) {
      return;
    }
    purgeQueryData(queryClient, parentSummaryScanKey);
  }, [
    parentSummaryScanTerminalError,
    parentSummaryScanQuery.error,
    parentSummaryScanQuery.errorUpdatedAt,
    queryClient,
    parentSummaryScanKey,
  ]);

  const resolvedParentSummary =
    knownParentSummary ??
    (parentScanNeeded &&
    !parentSummaryScanTerminalError &&
    parentSummaryScanQuery.data?.status === "found" &&
    parentSummaryScanQuery.data.summary.id === parentRunId &&
    parentSummaryScanQuery.data.summary.kbId === kb.id
      ? parentSummaryScanQuery.data.summary
      : undefined);
  const parentSummaryScanDenied =
    parentScanNeeded &&
    !parentSummaryScanQuery.isFetching &&
    isAccessDeniedError(parentSummaryScanQuery.error);
  const parentSummaryScanError =
    parentScanNeeded &&
    parentSummaryScanQuery.isError &&
    !parentSummaryScanQuery.isFetching &&
    !parentSummaryScanDenied
      ? errMsg(
          parentSummaryScanQuery.error,
          parentSummaryScanQuery.data
            ? "无法刷新父运行摘要，当前保留上次内容"
            : "无法加载父运行摘要",
        )
      : "";
  const parentDetailEnabled =
    !benchHistDeniedActive &&
    Boolean(parentRunId) &&
    (effectiveCanWrite ||
      (Boolean(resolvedParentSummary) &&
        !isSuiteBackedBenchmark(resolvedParentSummary)));
  const benchParentQuery = useQuery({
    ...kbBenchmarkQuery(config, kb.id, parentRunId ?? ""),
    enabled: parentDetailEnabled,
  });
  const benchParentProvesSuiteBacked = Boolean(
    (resolvedParentSummary && isSuiteBackedBenchmark(resolvedParentSummary)) ||
    (benchParentQuery.data && isSuiteBackedBenchmark(benchParentQuery.data)) ||
    (displayedBenchRun && isSuiteBackedBenchmark(displayedBenchRun)) ||
    (selectedBenchSummary && isSuiteBackedBenchmark(selectedBenchSummary)),
  );
  const benchParentProvesOrdinary = Boolean(
    (resolvedParentSummary && !isSuiteBackedBenchmark(resolvedParentSummary)) ||
    (benchParentQuery.data && !isSuiteBackedBenchmark(benchParentQuery.data)) ||
    (!resolvedParentSummary &&
      !benchParentQuery.data &&
      displayedBenchRun &&
      !isSuiteBackedBenchmark(displayedBenchRun)),
  );
  const benchParent403IsKbDenied = benchParentProvesOrdinary;
  const benchParent403IsPageWriteDenied =
    benchParentProvesSuiteBacked || !benchParentProvesOrdinary;
  const benchParentTerminalError =
    !benchHistDeniedActive &&
    Boolean(parentRunId) &&
    benchParentQuery.isError &&
    isTerminalAccessError(benchParentQuery.error);

  useEffect(() => {
    if (!benchParentTerminalError || !parentRunId) return;
    purgeQueryData(queryClient, qk.kbBenchmark(config, kb.id, parentRunId));
  }, [
    benchParentTerminalError,
    parentRunId,
    benchParentQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  const benchParentRun =
    parentDetailEnabled &&
    !benchParentTerminalError &&
    benchParentQuery.data?.kbId === kb.id &&
    benchParentQuery.data.id === parentRunId &&
    (effectiveCanWrite || !isSuiteBackedBenchmark(benchParentQuery.data))
      ? benchParentQuery.data
      : undefined;

  const benchParentDenied =
    !benchHistDeniedActive &&
    Boolean(parentRunId) &&
    benchParentQuery.isError &&
    isAccessDeniedError(benchParentQuery.error);

  const benchParentError =
    !benchHistDeniedActive &&
    parentDetailEnabled &&
    Boolean(parentRunId) &&
    benchParentQuery.isError &&
    !benchParentQuery.isFetching &&
    !benchParentDenied
      ? errMsg(benchParentQuery.error, "无法加载父运行对照详情")
      : "";

  const kbDeniedParts: string[] = [];
  if (
    !kbDenied &&
    !scenariosQuery.isFetching &&
    isAccessDeniedError(scenariosQuery.error)
  ) {
    kbDeniedParts.push(
      `scenarios:${scenariosQuery.errorUpdatedAt}:${scenariosQuery.errorUpdateCount}`,
    );
  }
  if (
    !kbDenied &&
    !evalSuitesQuery.isFetching &&
    isAccessDeniedError(evalSuitesQuery.error)
  ) {
    kbDeniedParts.push(
      `eval-suites:${evalSuitesQuery.errorUpdatedAt}:${evalSuitesQuery.errorUpdateCount}`,
    );
  }
  if (
    !kbDenied &&
    !benchHistoryQuery.isFetching &&
    isAccessDeniedError(benchHistoryQuery.error)
  ) {
    kbDeniedParts.push(
      `benchmarks:${benchHistoryQuery.errorUpdatedAt}:${benchHistoryQuery.errorUpdateCount}`,
    );
  }
  if (
    viewerScanNeeded &&
    !benchSummaryScanQuery.isFetching &&
    isAccessDeniedError(benchSummaryScanQuery.error)
  ) {
    kbDeniedParts.push(
      `bench-scan:${benchSummaryScanQuery.errorUpdatedAt}:${benchSummaryScanQuery.errorUpdateCount}`,
    );
  }
  if (
    parentScanNeeded &&
    !parentSummaryScanQuery.isFetching &&
    isAccessDeniedError(parentSummaryScanQuery.error)
  ) {
    kbDeniedParts.push(
      `parent-scan:${parentSummaryScanQuery.errorUpdatedAt}:${parentSummaryScanQuery.errorUpdateCount}`,
    );
  }
  if (
    canWrite &&
    !kbDenied &&
    !routingHistoryQuery.isFetching &&
    isUnauthorizedError(routingHistoryQuery.error)
  ) {
    kbDeniedParts.push(
      `routing-hist-401:${routingHistoryQuery.errorUpdatedAt}:${routingHistoryQuery.errorUpdateCount}`,
    );
  }
  if (
    canWrite &&
    !kbDenied &&
    Boolean(effectiveRoutingRunId) &&
    !routingDetailQuery.isFetching &&
    isUnauthorizedError(routingDetailQuery.error)
  ) {
    kbDeniedParts.push(
      `routing-detail-401:${routingDetailQuery.errorUpdatedAt}:${routingDetailQuery.errorUpdateCount}`,
    );
  }
  if (
    !benchHistDeniedActive &&
    Boolean(effectiveBenchRunId) &&
    !benchDetailQuery.isFetching &&
    (benchDetail403IsKbDenied
      ? isAccessDeniedError(benchDetailQuery.error)
      : isUnauthorizedError(benchDetailQuery.error))
  ) {
    kbDeniedParts.push(
      `bench-detail-denied:${benchDetailQuery.errorUpdatedAt}:${benchDetailQuery.errorUpdateCount}`,
    );
  }
  if (
    !benchHistDeniedActive &&
    Boolean(parentRunId) &&
    !benchParentQuery.isFetching &&
    (benchParent403IsKbDenied
      ? isAccessDeniedError(benchParentQuery.error)
      : isUnauthorizedError(benchParentQuery.error))
  ) {
    kbDeniedParts.push(
      `bench-parent-denied:${benchParentQuery.errorUpdatedAt}:${benchParentQuery.errorUpdateCount}`,
    );
  }
  const kbDeniedSig = kbDeniedParts.join("|");
  const effectiveKbDenied = kbDenied || Boolean(kbDeniedSig);

  const routingDeniedParts: string[] = [];
  if (
    canWrite &&
    !effectiveKbDenied &&
    !routingHistoryQuery.isFetching &&
    isForbiddenError(routingHistoryQuery.error)
  ) {
    routingDeniedParts.push(
      `hist:${routingHistoryQuery.errorUpdatedAt}:${routingHistoryQuery.errorUpdateCount}`,
    );
  }
  if (
    canWrite &&
    !effectiveKbDenied &&
    Boolean(effectiveRoutingRunId) &&
    !routingDetailQuery.isFetching &&
    isForbiddenError(routingDetailQuery.error)
  ) {
    routingDeniedParts.push(
      `detail:${effectiveRoutingRunId}:${routingDetailQuery.errorUpdatedAt}:${routingDetailQuery.errorUpdateCount}`,
    );
  }
  if (
    !effectiveKbDenied &&
    !benchHistDeniedActive &&
    Boolean(effectiveBenchRunId) &&
    !benchDetailQuery.isFetching &&
    benchDetail403IsPageWriteDenied &&
    isForbiddenError(benchDetailQuery.error)
  ) {
    routingDeniedParts.push(
      `bench-detail:${effectiveBenchRunId}:${benchDetailQuery.errorUpdatedAt}:${benchDetailQuery.errorUpdateCount}`,
    );
  }
  if (
    !effectiveKbDenied &&
    !benchHistDeniedActive &&
    Boolean(parentRunId) &&
    !benchParentQuery.isFetching &&
    benchParent403IsPageWriteDenied &&
    isForbiddenError(benchParentQuery.error)
  ) {
    routingDeniedParts.push(
      `bench-parent:${parentRunId}:${benchParentQuery.errorUpdatedAt}:${benchParentQuery.errorUpdateCount}`,
    );
  }
  const routingDeniedSig = routingDeniedParts.join("|");

  const applyLocalKbAccessDenied = useCallback((targetScope: string) => {
    routingRetrySeqRef.current += 1;
    setLocalKbDeniedScope(targetScope);
    setRoutingRetrying(false);
    setRoutingRetryError("");
    setCachedBenchSummary(null);
    setPreviousRoutingRun(undefined);
  }, []);

  const applyLocalPageWriteDenied = useCallback((targetScope: string) => {
    routingRetrySeqRef.current += 1;
    setLocalRoutingDeniedScope(targetScope);
    setRoutingRetrying(false);
    setRoutingRetryError("");
    setPreviousRoutingRun(undefined);
  }, []);

  const triggerKbAccessDenied = useCallback(() => {
    applyLocalKbAccessDenied(kbScope);
    purgeKbAccessDeniedForKb(queryClient, config, apiScope, kb.id);
    onKbAccessDenied?.();
  }, [
    apiScope,
    applyLocalKbAccessDenied,
    config,
    kb.id,
    kbScope,
    onKbAccessDenied,
    queryClient,
  ]);

  useEffect(() => {
    if (!kbAccessDenied) return;
    setCachedBenchSummary(null);
    setPreviousRoutingRun(undefined);
    purgeKbCache(queryClient, config, kb.id);
  }, [kbAccessDenied, queryClient, config, kb.id]);

  useEffect(() => {
    if (!kbDeniedSig) {
      lastKbDeniedSigRef.current = "";
      return;
    }
    if (kbDeniedSig === lastKbDeniedSigRef.current) return;
    lastKbDeniedSigRef.current = kbDeniedSig;
    triggerKbAccessDenied();
  }, [kbDeniedSig, triggerKbAccessDenied]);

  const triggerPageWriteDenied = useCallback(() => {
    applyLocalPageWriteDenied(kbScope);
    purgePageWriteDeniedForKb(
      queryClient,
      config,
      apiScope,
      kb.id,
      cachedBenchSummary,
    );
  }, [
    apiScope,
    applyLocalPageWriteDenied,
    cachedBenchSummary,
    config,
    kb.id,
    kbScope,
    queryClient,
  ]);

  useEffect(() => {
    if (!routingDeniedSig) {
      lastRoutingDeniedSigRef.current = "";
      return;
    }
    if (routingDeniedSig === lastRoutingDeniedSigRef.current) return;
    lastRoutingDeniedSigRef.current = routingDeniedSig;
    triggerPageWriteDenied();
  }, [routingDeniedSig, triggerPageWriteDenied]);

  useEffect(() => {
    if (!canWrite || effectiveKbDenied) return;
    const persistedDenied = isKbPageWriteDenied(config, kb.id);
    if (localRoutingDeniedScope !== kbScope && !persistedDenied) return;
    if (
      !routingHistoryQuery.isSuccess ||
      routingHistoryQuery.isFetching ||
      isAccessDeniedError(routingHistoryQuery.error)
    ) {
      if (persistedDenied && localRoutingDeniedScope !== kbScope) {
        setLocalRoutingDeniedScope(kbScope);
      }
      return;
    }
    setKbPageWriteDenied(config, kb.id, false);
    setLocalRoutingDeniedScope(null);
    setRoutingRetrying(false);
    setRoutingRetryError("");
    lastRoutingDeniedSigRef.current = "";
    void queryClient.resetQueries({
      queryKey: qk.kbScenarioEvaluations(config, kb.id),
      predicate: (q) => isForbiddenError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: [apiScope, "kb", kb.id, "scenario-evaluation"],
      predicate: (q) => isForbiddenError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: [apiScope, "kb", kb.id, "benchmark"],
      predicate: (q) => isForbiddenError(q.state.error),
    });
  }, [
    apiScope,
    canWrite,
    config,
    effectiveKbDenied,
    kb.id,
    kbScope,
    localRoutingDeniedScope,
    queryClient,
    routingHistoryQuery.error,
    routingHistoryQuery.isFetching,
    routingHistoryQuery.isSuccess,
  ]);

  useEffect(() => {
    const wasDenied = prevRoutingDeniedEffectiveRef.current;
    prevRoutingDeniedEffectiveRef.current = routingAccessDeniedEffective;
    if (!wasDenied && routingAccessDeniedEffective && !effectiveKbDenied) {
      purgeSuiteBackedBenchmarkDetailsForKb(
        queryClient,
        config,
        apiScope,
        kb.id,
        cachedBenchSummary,
      );
    }
  }, [
    apiScope,
    cachedBenchSummary,
    config,
    effectiveKbDenied,
    kb.id,
    queryClient,
    routingAccessDeniedEffective,
  ]);

  const retryKbAccess = () => {
    routingRetrySeqRef.current += 1;
    lastKbDeniedSigRef.current = "";
    lastRoutingDeniedSigRef.current = "";
    setLocalKbDeniedScope(null);
    setLocalRoutingDeniedScope(
      isKbPageWriteDenied(config, kb.id) ? kbScope : null,
    );
    setRoutingRetrying(false);
    setRoutingRetryError("");
    void queryClient.resetQueries({
      queryKey: qk.kb(config, kb.id),
      predicate: (q) =>
        q.queryKey[3] !== "sync" && isAccessDeniedError(q.state.error),
    });
    onRetryKbAccess?.();
    void recoverKbCache(queryClient, config, kb.id);
    if (!kbAccessDenied || !onRetryKbAccess) {
      void Promise.all([
        scenariosQuery.refetch({ cancelRefetch: false }),
        evalSuitesQuery.refetch({ cancelRefetch: false }),
        benchHistoryQuery.refetch({ cancelRefetch: false }),
        ...(canWrite
          ? [routingHistoryQuery.refetch({ cancelRefetch: false })]
          : []),
      ]);
    }
  };

  const retryRoutingAccess = () => {
    if (routingRetrying) return;
    const seq = ++routingRetrySeqRef.current;
    setRoutingRetrying(true);
    setRoutingRetryError("");
    void queryClient.resetQueries({
      queryKey: [apiScope, "kb", kb.id, "scenario-evaluation"],
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void routingHistoryQuery.refetch({ cancelRefetch: false }).then((res) => {
      if (routingRetrySeqRef.current !== seq) return;
      setRoutingRetrying(false);
      if (res.isError && !isAccessDeniedError(res.error)) {
        setRoutingRetryError(errMsg(res.error, "无法加载四层路由评测历史"));
      }
    });
  };

  const retryBenchDetail = () => {
    if (
      viewerScanNeeded &&
      (benchSummaryScanQuery.isError ||
        benchSummaryScanQuery.data?.status === "not_found" ||
        benchSummaryScanQuery.data?.status === "limit_reached")
    ) {
      void benchSummaryScanQuery.refetch();
      return;
    }
    void benchDetailQuery.refetch();
  };

  const refreshEvalSuites = () => {
    void evalSuitesQuery.refetch().then((res) => {
      if (res.isError) {
        onNotify(errMsg(res.error, "无法加载已保存评测集列表"), "error");
      }
    });
  };

  const refreshRoutingHistory = () => {
    void routingHistoryQuery.refetch().then((res) => {
      if (res.isError) {
        onNotify(errMsg(res.error, "无法加载四层路由评测历史"), "error");
      }
    });
  };

  const refreshBenchHistory = () => {
    void benchHistoryQuery.refetch().then((res) => {
      if (res.isError) {
        onNotify(errMsg(res.error, "无法加载交付基准对照历史"), "error");
      }
    });
  };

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
        runId: effectiveRoutingRunId,
      });
    } else {
      onSyncRoute?.({
        evalTab: "benchmark",
        runId: effectiveBenchRunId,
        taskId: localBenchTaskId,
        arm: localBenchArm,
      });
    }
  };

  const selectRoutingRun = (runId?: string, replace?: boolean) => {
    setLocalRoutingRunId(runId);
    setPreviousRoutingRun(undefined);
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
      runId: displayedBenchRun?.id ?? effectiveBenchRunId,
      taskId,
      arm: taskId ? arm : undefined,
    });
  };

  const selectBenchmarkArm = (arm?: T.BenchmarkArm) => {
    setLocalBenchArm(arm);
    onSyncRoute?.(
      {
        evalTab: "benchmark",
        runId: displayedBenchRun?.id ?? effectiveBenchRunId,
        taskId: localBenchTaskId,
        arm,
      },
      true,
    );
  };

  const handleReplayRoutingEval = (sourceRun: T.EvaluationRun) => {
    if (
      !effectiveCanWrite ||
      !sourceRun.id ||
      routingReplaying ||
      !displayedRoutingRun ||
      displayedRoutingRun.id !== sourceRun.id ||
      (effectiveRoutingRunId && sourceRun.id !== effectiveRoutingRunId)
    )
      return;
    const seq = ++routingRunSeqRef.current;
    const reqConfig = config;
    const reqApiScope = apiScope;
    const reqKbId = kb.id;
    const reqKbScope = kbScope;
    const reqBenchSummary = cachedBenchSummary;
    const canPublishCache = captureCacheGuard(reqConfig, reqKbId);
    const authEpoch = api.getAuthSessionEpoch();
    setRoutingReplaying(true);
    void api
      .evaluateScenarios(reqConfig, reqKbId, {
        replay: sourceRun.id,
        save: true,
      })
      .then(
        (next) => {
          if (canPublishCache() && next.id) {
            queryClient.setQueryData(
              qk.kbScenarioEvaluation(reqConfig, reqKbId, next.id),
              next,
            );
          }
          if (api.getAuthSessionEpoch() === authEpoch) {
            void invalidateQueryFamily(
              queryClient,
              qk.kbScenarioEvaluations(reqConfig, reqKbId),
            );
          }
          if (
            routingRunSeqRef.current !== seq ||
            !canPublishCache() ||
            isKbPageWriteDenied(reqConfig, reqKbId)
          )
            return;
          setPreviousRoutingRun(sourceRun);
          setLocalRoutingRunId(next.id);
          setRoutingPage(1);
          if (next.id) onSyncRoute?.({ evalTab: "routing", runId: next.id });
          onNotify(
            `重放完成：${next.scores.passed}/${next.scores.total} 通过`,
            next.scores.passed >= sourceRun.scores.passed ? "success" : "info",
          );
        },
        (err: unknown) => {
          const sameAuth = api.getAuthSessionEpoch() === authEpoch;
          const canShowError =
            canPublishCache() && !isKbPageWriteDenied(reqConfig, reqKbId);
          if (sameAuth) {
            if (isForbiddenError(err)) {
              purgePageWriteDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
                reqBenchSummary,
              );
            } else if (isUnauthorizedError(err)) {
              purgeKbAccessDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
              );
              onKbAccessDenied?.();
            }
          }
          if (routingRunSeqRef.current !== seq) return;
          if (sameAuth) {
            if (isForbiddenError(err)) applyLocalPageWriteDenied(reqKbScope);
            else if (isUnauthorizedError(err))
              applyLocalKbAccessDenied(reqKbScope);
          }
          if (!canShowError) return;
          onNotify(errMsg(err, "重放评测失败，请重试"), "error");
        },
      )
      .finally(() => {
        if (routingRunSeqRef.current === seq) setRoutingReplaying(false);
      });
  };

  const syncSuiteRunCache = (
    runRes: T.EvalSuiteRunResponse,
    canPublishCache: () => boolean,
    authEpoch: number,
  ) => {
    const canSeed = canPublishCache();
    const canInvalidate = api.getAuthSessionEpoch() === authEpoch;
    const routingId =
      runRes.routingRun?.id ?? runRes.evaluationRunId ?? undefined;
    const benchmarkId =
      runRes.benchmarkRun?.id ?? runRes.benchmarkRunId ?? undefined;

    if (canSeed && runRes.routingRun && routingId) {
      queryClient.setQueryData(
        qk.kbScenarioEvaluation(config, kb.id, routingId),
        runRes.routingRun,
      );
    }
    if (canInvalidate && routingId) {
      void invalidateQueryFamily(
        queryClient,
        qk.kbScenarioEvaluations(config, kb.id),
      );
    }

    if (canSeed && runRes.benchmarkRun) {
      queryClient.setQueryData(
        qk.kbBenchmark(config, kb.id, runRes.benchmarkRun.id),
        runRes.benchmarkRun,
      );
    }
    if (canInvalidate && benchmarkId) {
      void invalidateQueryFamily(queryClient, qk.kbBenchmarks(config, kb.id));
    }
  };

  const applySuiteRunResult = (
    runRes: T.EvalSuiteRunResponse,
    preferredTab: EvalTabKey,
  ) => {
    const routingId =
      runRes.routingRun?.id ?? runRes.evaluationRunId ?? undefined;
    const benchmarkId =
      runRes.benchmarkRun?.id ?? runRes.benchmarkRunId ?? undefined;

    if (routingId) {
      setPreviousRoutingRun(undefined);
      setLocalRoutingRunId(routingId);
      setRoutingPage(1);
    }

    if (benchmarkId) {
      setLocalBenchRunId(benchmarkId);
      setLocalBenchTaskId(undefined);
      setLocalBenchArm(undefined);
      setBenchPage(1);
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
      setBenchMobilePane("detail");
      onSyncRoute?.({
        evalTab: "benchmark",
        runId: benchmarkId,
        taskId: undefined,
        arm: undefined,
      });
    } else {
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

  const handleQuickGenerate = (kind: "routing" | "benchmark") => {
    if (!effectiveCanWrite || suiteActionBusy) return;
    const seq = ++suiteActionSeqRef.current;
    const reqConfig = config;
    const reqApiScope = apiScope;
    const reqKbId = kb.id;
    const reqKbScope = kbScope;
    const reqBenchSummary = cachedBenchSummary;
    const canPublishCache = captureCacheGuard(reqConfig, reqKbId);
    const authEpoch = api.getAuthSessionEpoch();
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
    void api
      .generateEvalSuite(reqConfig, reqKbId, input)
      .then(
        (res) => {
          if (res.saved && api.getAuthSessionEpoch() === authEpoch) {
            void invalidateQueryFamily(
              queryClient,
              qk.kbEvalSuites(reqConfig, reqKbId),
            );
          }
          if (res.run) {
            syncSuiteRunCache(res.run, canPublishCache, authEpoch);
          }
          if (
            suiteActionSeqRef.current !== seq ||
            !canPublishCache() ||
            isKbPageWriteDenied(reqConfig, reqKbId)
          )
            return;
          if (res.saved && evalSuitesPage !== 1) setEvalSuitesPage(1);
          if (res.run) {
            applySuiteRunResult(res.run, kind);
          } else {
            onNotify(`已生成评测集「${res.suite.name}」`, "success");
          }
        },
        (err: unknown) => {
          const sameAuth = api.getAuthSessionEpoch() === authEpoch;
          const canShowError =
            canPublishCache() && !isKbPageWriteDenied(reqConfig, reqKbId);
          if (sameAuth) {
            if (isForbiddenError(err)) {
              purgePageWriteDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
                reqBenchSummary,
              );
            } else if (isUnauthorizedError(err)) {
              purgeKbAccessDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
              );
              onKbAccessDenied?.();
            }
          }
          if (suiteActionSeqRef.current !== seq) return;
          if (sameAuth) {
            if (isForbiddenError(err)) applyLocalPageWriteDenied(reqKbScope);
            else if (isUnauthorizedError(err))
              applyLocalKbAccessDenied(reqKbScope);
          }
          if (!canShowError) return;
          const msg = errMsg(
            err,
            kind === "routing"
              ? "一键生成并运行路由冒烟评测失败"
              : "运行上下文与规划基准评测失败",
          );
          setQuickEvalError(msg);
          onNotify(msg, "error");
        },
      )
      .finally(() => {
        if (suiteActionSeqRef.current === seq) setSuiteActionBusy(null);
      });
  };

  const handleRunEvalSuite = (suite: T.EvalSuiteSummary) => {
    if (!effectiveCanWrite || suiteActionBusy) return;
    const seq = ++suiteActionSeqRef.current;
    const reqConfig = config;
    const reqApiScope = apiScope;
    const reqKbId = kb.id;
    const reqKbScope = kbScope;
    const reqBenchSummary = cachedBenchSummary;
    const canPublishCache = captureCacheGuard(reqConfig, reqKbId);
    const authEpoch = api.getAuthSessionEpoch();
    setQuickEvalError("");
    setSuiteActionBusy(`run:${suite.id}`);
    const input: Partial<T.RunEvalSuiteInput> =
      suite.kind === "routing"
        ? { save: true }
        : { save: true, executionMode: "deterministic-sim" };
    void api
      .runEvalSuite(reqConfig, reqKbId, suite.id, input)
      .then(
        (runRes) => {
          if (api.getAuthSessionEpoch() === authEpoch) {
            void invalidateQueryFamily(
              queryClient,
              qk.kbEvalSuites(reqConfig, reqKbId),
            );
          }
          syncSuiteRunCache(runRes, canPublishCache, authEpoch);
          if (
            api.getAuthSessionEpoch() === authEpoch &&
            !runRes.routingRun?.id &&
            !runRes.evaluationRunId
          ) {
            void invalidateQueryFamily(
              queryClient,
              qk.kbScenarioEvaluations(reqConfig, reqKbId),
            );
          }
          if (
            suiteActionSeqRef.current !== seq ||
            !canPublishCache() ||
            isKbPageWriteDenied(reqConfig, reqKbId)
          )
            return;
          const preferredTab: EvalTabKey =
            suite.kind === "benchmark"
              ? "benchmark"
              : suite.kind === "routing"
                ? "routing"
                : activeTab;
          applySuiteRunResult(runRes, preferredTab);
        },
        (err: unknown) => {
          const sameAuth = api.getAuthSessionEpoch() === authEpoch;
          const canShowError =
            canPublishCache() && !isKbPageWriteDenied(reqConfig, reqKbId);
          if (sameAuth) {
            if (isForbiddenError(err)) {
              purgePageWriteDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
                reqBenchSummary,
              );
            } else if (isUnauthorizedError(err)) {
              purgeKbAccessDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
              );
              onKbAccessDenied?.();
            }
          }
          if (suiteActionSeqRef.current !== seq) return;
          if (sameAuth) {
            if (isForbiddenError(err)) applyLocalPageWriteDenied(reqKbScope);
            else if (isUnauthorizedError(err))
              applyLocalKbAccessDenied(reqKbScope);
          }
          if (!canShowError) return;
          const msg = errMsg(err, `运行评测集「${suite.name}」失败`);
          setQuickEvalError(msg);
          onNotify(msg, "error");
        },
      )
      .finally(() => {
        if (suiteActionSeqRef.current === seq) setSuiteActionBusy(null);
      });
  };

  const handleRerunBenchmark = (input: T.RerunBenchmarkInput) => {
    if (
      !effectiveCanWrite ||
      benchRerunning ||
      !displayedBenchRun ||
      displayedBenchRun.id !== input.parentRunId ||
      (effectiveBenchRunId && input.parentRunId !== effectiveBenchRunId)
    )
      return;
    const seq = ++benchRunSeqRef.current;
    const reqConfig = config;
    const reqApiScope = apiScope;
    const reqKbId = kb.id;
    const reqKbScope = kbScope;
    const reqBenchSummary = cachedBenchSummary;
    const canPublishCache = captureCacheGuard(reqConfig, reqKbId);
    const authEpoch = api.getAuthSessionEpoch();
    setBenchRerunning(true);
    void api
      .rerunBenchmark(reqConfig, reqKbId, input)
      .then(
        (next) => {
          if (canPublishCache()) {
            queryClient.setQueryData(
              qk.kbBenchmark(reqConfig, reqKbId, next.id),
              next,
            );
          }
          if (api.getAuthSessionEpoch() === authEpoch) {
            void invalidateQueryFamily(
              queryClient,
              qk.kbBenchmarks(reqConfig, reqKbId),
            );
          }
          if (
            benchRunSeqRef.current !== seq ||
            !canPublishCache() ||
            isKbPageWriteDenied(reqConfig, reqKbId)
          )
            return;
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
          onNotify(
            `定向复跑完成：重跑 ${next.rerunTaskCount ?? 0} / ${next.totalTasks} 个任务`,
            "success",
          );
        },
        (err: unknown) => {
          const sameAuth = api.getAuthSessionEpoch() === authEpoch;
          const canShowError =
            canPublishCache() && !isKbPageWriteDenied(reqConfig, reqKbId);
          if (sameAuth) {
            if (isForbiddenError(err)) {
              purgePageWriteDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
                reqBenchSummary,
              );
            } else if (isUnauthorizedError(err)) {
              purgeKbAccessDeniedForKb(
                queryClient,
                reqConfig,
                reqApiScope,
                reqKbId,
              );
              onKbAccessDenied?.();
            }
          }
          if (benchRunSeqRef.current !== seq) return;
          if (sameAuth) {
            if (isForbiddenError(err)) applyLocalPageWriteDenied(reqKbScope);
            else if (isUnauthorizedError(err))
              applyLocalKbAccessDenied(reqKbScope);
          }
          if (!canShowError) return;
          onNotify(errMsg(err, "复跑受影响任务失败，请重试"), "error");
        },
      )
      .finally(() => {
        if (benchRunSeqRef.current === seq) setBenchRerunning(false);
      });
  };

  const routingTotal = routingHistory?.pagination.total ?? routingItems.length;
  const benchTotal = benchHistory?.pagination.total ?? benchItems.length;
  const headerCount = effectiveKbDenied
    ? undefined
    : activeTab === "routing"
      ? canWrite && !routingAccessDeniedEffective && routingHistLoaded
        ? routingTotal
        : undefined
      : benchHistLoaded
        ? benchTotal
        : undefined;

  const routingInitialLoading =
    canWrite &&
    !effectiveKbDenied &&
    !routingAccessDeniedEffective &&
    routingHistLoading &&
    !routingHistLoaded &&
    !displayedRoutingRun &&
    !routingDetailBlockingError;

  const benchInitialLoading =
    !effectiveKbDenied &&
    !benchHistDeniedActive &&
    benchHistLoading &&
    !benchHistLoaded &&
    !displayedBenchRun &&
    !displayedSuiteBackedSummary &&
    !benchDetailForbidden &&
    !benchDetailBlockingError;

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

  if (effectiveKbDenied) {
    return (
      <PageShell>
        <PageHeader
          icon={<I.ListChecks size={17} />}
          title="评测与基准"
          meta={
            <span className="truncate text-[12px] text-muted-foreground">
              {kb.name}
            </span>
          }
        />
        <PageState
          icon={<I.Lock size={20} />}
          title="没有访问权限"
          description="当前账号没有查看此知识库评测内容的权限，请联系工作区管理员或重试。"
          retry={retryKbAccess}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        icon={<I.ListChecks size={17} />}
        title="评测与基准"
        count={headerCount}
        meta={
          <span className="truncate text-[12px] text-muted-foreground">
            {kb.name}
          </span>
        }
      />

      <section
        aria-label="快速评测与已保存评测集"
        className="shrink-0 border-b border-border-subtle bg-surface-subtle/60"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-6 py-2.5 max-[860px]:px-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-accent text-accent-foreground">
              <I.Sparkles size={13} aria-hidden />
            </span>
            <span className="text-[13px] font-semibold tracking-normal text-foreground">
              快速评测与评测集
            </span>
            {evalSuitesLoaded && (
              <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                共 {evalSuitesTotalCount} 套
              </span>
            )}
            <span className="rounded-[5px] bg-surface-muted px-2 py-0.5 text-[11px] text-muted-foreground">
              上下文与规划评测 · 确定性仿真
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {effectiveCanWrite ? (
              <>
                <Button
                  type="button"
                  size="xs"
                  disabled={Boolean(suiteActionBusy)}
                  data-agent-confirm="自动生成路由冒烟评测集并立即执行评测"
                  onClick={() => handleQuickGenerate("routing")}
                >
                  {suiteActionBusy === "generate-routing" ? (
                    <I.Loader2 size={12} className="animate-spin" aria-hidden />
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
                  title="上下文与规划评测 · 确定性仿真"
                  data-agent-confirm="自动生成上下文与规划基准评测集并以确定性仿真模式立即运行"
                  onClick={() => handleQuickGenerate("benchmark")}
                >
                  {suiteActionBusy === "generate-benchmark" ? (
                    <I.Loader2 size={12} className="animate-spin" aria-hidden />
                  ) : (
                    <I.FlaskConical
                      size={12}
                      className="text-accent-foreground"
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
              <span className="inline-flex items-center gap-1 text-[11.5px] text-muted-foreground">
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
              onClick={refreshEvalSuites}
            >
              <I.RefreshCw
                size={12}
                className={cn(
                  (evalSuitesLoading || evalSuitesRefreshing) && "animate-spin",
                )}
                aria-hidden
              />
            </Button>
          </div>
        </div>

        {quickEvalError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 border-t border-err-border bg-err-bg px-6 py-2 text-xs text-err max-[860px]:px-4"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">
              {quickEvalError}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="关闭快速评测错误提示"
              className="size-6 text-err hover:bg-err-bg hover:text-err"
              onClick={() => setQuickEvalError("")}
            >
              <I.X size={12} aria-hidden />
            </Button>
          </div>
        )}

        <div className="border-t border-border-subtle bg-surface">
          {evalSuitesLoading && !evalSuites.length ? (
            <div className="flex items-center gap-2 px-6 py-2 text-xs text-muted-foreground max-[860px]:px-4">
              <I.Loader2 size={12} className="animate-spin" aria-hidden />
              <span>正在加载已保存评测集…</span>
            </div>
          ) : evalSuitesError && !evalSuites.length ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-6 py-2 text-xs text-err max-[860px]:px-4">
              <span className="min-w-0 flex-1">{evalSuitesError}</span>
              <div className="flex shrink-0 items-center gap-2">
                {evalSuitesPage > 1 &&
                  evalSuitesQuery.isError &&
                  !evalSuitesQuery.data &&
                  !evalSuitesTerminalError && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6"
                      disabled={Boolean(suiteActionBusy)}
                      onClick={() =>
                        setEvalSuitesPage((p) => Math.max(1, p - 1))
                      }
                    >
                      上一页
                    </Button>
                  )}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6"
                  onClick={() => void evalSuitesQuery.refetch()}
                >
                  重试
                </Button>
              </div>
            </div>
          ) : !evalSuites.length ? (
            <div className="px-6 py-2 text-xs text-muted-foreground max-[860px]:px-4">
              {effectiveCanWrite
                ? "尚无已保存评测集；点击上方一键操作可按当前知识库版本自动生成并保存，或通过 CLI / MCP（okfkb eval / kb_eval_*）管理自定义评测集。"
                : "当前知识库尚无已保存评测集。"}
            </div>
          ) : (
            <>
              {evalSuitesRefreshError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-err-border bg-err-bg px-6 py-2 text-xs text-err max-[860px]:px-4"
                >
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {evalSuitesRefreshError}
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="h-6 border-err-border bg-surface text-err hover:bg-err-bg"
                    onClick={() => void evalSuitesQuery.refetch()}
                  >
                    重试
                  </Button>
                </div>
              )}
              <div
                aria-label="已保存评测集列表"
                className="max-h-[140px] divide-y divide-border-subtle overflow-y-auto overscroll-contain"
              >
                {evalSuites.map((suite) => {
                  const isActiveSuite =
                    (activeTab === "routing" &&
                      displayedRoutingRun?.suiteId === suite.id) ||
                    (activeTab === "benchmark" &&
                      (displayedBenchRun?.suiteId ??
                        displayedSuiteBackedSummary?.suiteId) === suite.id);
                  const runningThis = suiteActionBusy === `run:${suite.id}`;
                  return (
                    <div
                      key={suite.id}
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-6 py-2 text-xs transition-[background-color,box-shadow] duration-[160ms] ease-[var(--ease-out)] max-[860px]:px-4",
                        isActiveSuite
                          ? "bg-accent/60 shadow-[inset_2px_0_0_var(--brand-blue)]"
                          : "bg-surface hover:bg-surface-hover",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                        <span
                          className="max-w-[240px] truncate font-medium text-foreground"
                          title={suite.name}
                        >
                          {suite.name}
                        </span>
                        <Badge
                          variant="outline"
                          className="border-border-subtle bg-surface-subtle text-[11px] font-normal text-text-secondary"
                        >
                          {EVAL_SUITE_KIND_LABELS[suite.kind]}
                        </Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {suite.datasetVersion}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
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
                          className="inline-flex items-center gap-1 rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground"
                        >
                          <I.GitCommitHorizontal size={10} aria-hidden />
                          <span>
                            {suite.generatedFromRevisionSha.slice(0, 8)}
                          </span>
                        </span>
                      </div>

                      {effectiveCanWrite && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={Boolean(suiteActionBusy)}
                            className="h-6 px-2 text-[11.5px] hover:border-accent-border hover:text-accent-foreground"
                            aria-label={`运行评测集 ${suite.name}`}
                            data-agent-confirm={`运行已保存评测集「${suite.name}」`}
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
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {showEvalSuitesPagination && (
                <div
                  aria-label="已保存评测集分页"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle bg-surface-subtle/50 px-6 py-1.5 text-xs tabular-nums text-muted-foreground max-[860px]:px-4"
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
                      className="h-6 px-2 text-[11.5px]"
                      disabled={
                        evalSuitesLoading ||
                        evalSuitesRefreshing ||
                        Boolean(suiteActionBusy) ||
                        !evalSuitesHasPrev
                      }
                      onClick={() => {
                        setEvalSuitesPage(
                          Math.max(1, evalSuitesDisplayedPage - 1),
                        );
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
                      className="h-6 px-2 text-[11.5px]"
                      disabled={
                        evalSuitesLoading ||
                        evalSuitesRefreshing ||
                        Boolean(suiteActionBusy) ||
                        !evalSuitesHasNext
                      }
                      onClick={() => {
                        setEvalSuitesPage(
                          Math.min(
                            evalSuitesTotalPages,
                            evalSuitesDisplayedPage + 1,
                          ),
                        );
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
      </section>

      <Tabs
        value={activeTab}
        onValueChange={handleTopTabChange}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface px-6 max-[860px]:px-4">
          <TabsList
            variant="underline"
            aria-label="评测与基准工作台视图"
            className="gap-1"
          >
            <TabsTab variant="underline" value="routing">
              <I.Compass size={14} aria-hidden />
              <span>四层路由评测</span>
              {canWrite && routingHistLoaded && routingTotal > 0 && (
                <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums text-muted-foreground">
                  {routingTotal}
                </span>
              )}
            </TabsTab>
            <TabsTab variant="underline" value="benchmark">
              <I.FlaskConical size={14} aria-hidden />
              <span>交付基准对照</span>
              {benchHistLoaded && benchTotal > 0 && (
                <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums text-muted-foreground">
                  {benchTotal}
                </span>
              )}
            </TabsTab>
          </TabsList>
          {effectiveCanWrite ? (
            <span className="hidden items-center gap-1.5 text-[11.5px] text-muted-foreground lg:inline-flex">
              <I.Terminal size={12} aria-hidden />
              <span>
                自定义评测集维护请使用{" "}
                <code className="font-mono text-[11px] text-text-secondary">
                  okfkb eval
                </code>{" "}
                /{" "}
                <code className="font-mono text-[11px] text-text-secondary">
                  kb_eval_*
                </code>
              </span>
            </span>
          ) : (
            <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
              <I.Lock size={12} aria-hidden />
              <span>
                {activeTab === "routing"
                  ? "只读模式：查看路由评测历史需要编辑权限"
                  : "只读模式：可查阅非套件基准完整轨迹及套件评测汇总"}
              </span>
            </span>
          )}
        </div>

        <TabsPanel
          value="routing"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {!canWrite ? (
            <PageState
              icon={<I.Lock size={20} />}
              title="查看路由评测历史需要编辑权限"
              description="当前账号为只读权限（需要 page:write 才能读取四层路由评测历史或发起一键评测）。您可以切换到「交付基准对照」只读查阅基准运行详情。"
            >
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
          ) : routingAccessDeniedEffective ? (
            <PageState
              icon={<I.Lock size={20} />}
              title="暂无权限查看四层路由评测"
              description={
                routingRetrying
                  ? "正在重新检查 page:write 权限，当前仍保持只读限制…"
                  : routingRetryError
                    ? `权限校验重试失败：${routingRetryError}。当前仍保持只读限制，请稍后重试或切换到「交付基准对照」继续只读浏览。`
                    : "当前账号缺少 page:write 权限或权限已被收回，已清除本地路由评测缓存。您可重试检查权限，或切换到「交付基准对照」继续只读浏览。"
              }
              retry={retryRoutingAccess}
            >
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
              retry={() => void routingHistoryQuery.refetch()}
            >
              {routingPage > 1 && !routingHistory && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setRoutingPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
              )}
            </PageState>
          ) : (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <aside
                aria-label="四层路由评测历史列表"
                className={cn(
                  "flex min-h-0 w-[280px] shrink-0 flex-col border-r border-border-subtle bg-surface-subtle/40 max-md:w-full max-md:border-r-0 xl:w-[320px]",
                  routingMobilePane === "detail" &&
                    (displayedRoutingRun ||
                      routingDetailBlockingError ||
                      routingDetailPending) &&
                    "max-md:hidden",
                )}
              >
                <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle px-4">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-text-secondary">
                      历史记录
                    </span>
                    <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                      {routingTotal}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新路由评测历史"
                    disabled={routingHistLoading || routingHistRefreshing}
                    onClick={refreshRoutingHistory}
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

                {routingHistRefreshError && (
                  <div
                    role="alert"
                    className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn"
                  >
                    <span
                      className="min-w-0 truncate"
                      title={routingHistRefreshError}
                    >
                      列表刷新失败，当前保留上次内容
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6 shrink-0 bg-surface px-2"
                      onClick={() => void routingHistoryQuery.refetch()}
                    >
                      重试
                    </Button>
                  </div>
                )}

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {routingHistError && !routingHistory ? (
                    <div
                      role="alert"
                      className="flex flex-col items-center gap-2 px-3 py-10 text-center"
                    >
                      <div className="flex size-10 items-center justify-center rounded-[10px] border border-err-border bg-err-bg text-err">
                        <I.AlertTriangle size={18} aria-hidden />
                      </div>
                      <p className="m-0 text-[13px] font-medium text-foreground">
                        未能加载第 {routingPage} 页路由评测历史
                      </p>
                      <p className="m-0 wrap-anywhere text-xs leading-5 text-muted-foreground">
                        {routingHistError}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {routingPage > 1 && (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              setRoutingPage((p) => Math.max(1, p - 1))
                            }
                          >
                            上一页
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={routingHistLoading}
                          onClick={() => void routingHistoryQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    </div>
                  ) : !routingItems.length ? (
                    <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
                      <div className="flex size-10 items-center justify-center rounded-[10px] bg-surface-muted text-muted-foreground">
                        <I.Compass size={18} aria-hidden />
                      </div>
                      <p className="m-0 text-[13px] font-medium text-foreground">
                        尚无已保存的路由评测
                      </p>
                      <p className="m-0 text-xs leading-5 text-muted-foreground">
                        运行一键路由冒烟评测、选择已保存评测集，或通过 CLI / MCP
                        沉淀版本回归记录。
                      </p>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={Boolean(suiteActionBusy)}
                        data-agent-confirm="自动生成路由冒烟评测集并立即执行评测"
                        onClick={() => handleQuickGenerate("routing")}
                      >
                        <I.Zap size={12} aria-hidden />
                        <span>一键运行路由冒烟评测</span>
                      </Button>
                    </div>
                  ) : (
                    <div className="divide-y divide-border-subtle">
                      {routingItems.map((item) => {
                        const id = item.id ?? item.createdAt;
                        const isSelected =
                          Boolean(item.id) && effectiveRoutingRunId === item.id;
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
                              "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-none border-0 px-4 py-3 text-left font-normal transition-[background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-100 motion-reduce:transition-none",
                              isSelected
                                ? "bg-accent/65 text-foreground shadow-[inset_2px_0_0_var(--brand-blue)] hover:bg-accent/80"
                                : "bg-transparent text-foreground hover:bg-surface-hover",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <span
                                className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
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
                            <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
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
                                title={new Date(item.createdAt).toLocaleString(
                                  "zh-CN",
                                )}
                                className="ml-auto text-muted-foreground"
                              >
                                {formatRelativeTime(item.createdAt)}
                              </time>
                            </div>
                            <div className="truncate text-[11px] text-muted-foreground">
                              {item.actor} · 版本 {item.revision.slice(0, 8)}
                            </div>
                            {(item.suiteId || item.evaluatedRevisionSha) && (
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

                {routingHistory && routingHistory.pagination.totalPages > 1 && (
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle px-3 py-2 text-xs tabular-nums text-muted-foreground">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={
                        routingHistLoading || !routingHistory.pagination.hasPrev
                      }
                      onClick={() => {
                        setRoutingPage(Math.max(1, routingPage - 1));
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
                        routingHistLoading || !routingHistory.pagination.hasNext
                      }
                      onClick={() => {
                        setRoutingPage(routingPage + 1);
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
                  "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-surface",
                  routingMobilePane === "list" &&
                    routingItems.length > 0 &&
                    "max-md:hidden",
                )}
              >
                {routingDetailBlockingError ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex items-center border-b border-border-subtle px-4 py-2.5 md:hidden">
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
                          ? `${routingDetailBlockingError}（记录标识：${middleTruncate(effectiveRoutingRunId, 32)}）`
                          : routingDetailBlockingError
                      }
                      retry={() => void routingDetailQuery.refetch()}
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
                    </PageState>
                  </div>
                ) : routingDetailPending ? (
                  <PageLoading variant="list" label="正在加载路由评测详情" />
                ) : !displayedRoutingRun ? (
                  <PageState
                    icon={<I.Compass size={20} />}
                    title="尚未产生四层路由评测"
                    description="使用上方一键路由冒烟评测或已保存评测集，验证业务域、场景、仓库与核心链路四层路由精度与必需事实命中率。"
                  >
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(suiteActionBusy)}
                      data-agent-confirm="自动生成路由冒烟评测集并立即执行评测"
                      onClick={() => handleQuickGenerate("routing")}
                    >
                      {suiteActionBusy === "generate-routing" ? (
                        <I.Loader2
                          size={14}
                          className="animate-spin"
                          aria-hidden
                        />
                      ) : (
                        <I.Zap size={14} aria-hidden />
                      )}
                      <span>
                        {suiteActionBusy === "generate-routing"
                          ? "生成并运行路由冒烟中…"
                          : "一键生成并运行路由冒烟评测"}
                      </span>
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
                    {routingDetailRefreshError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3.5 py-2 text-xs text-warn"
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          刷新失败，当前保留上次内容：
                          {routingDetailRefreshError}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 shrink-0 bg-surface px-2"
                          onClick={() => void routingDetailQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    )}
                    <RoutingRunDetail
                      key={
                        displayedRoutingRun.id ?? displayedRoutingRun.createdAt
                      }
                      run={displayedRoutingRun}
                      previous={
                        routingAccessDeniedEffective
                          ? undefined
                          : previousRoutingRun
                      }
                      canWrite={effectiveCanWrite}
                      replaying={routingReplaying}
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
          value="benchmark"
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
              retry={() => void benchHistoryQuery.refetch()}
            >
              {benchPage > 1 && !benchHistory && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setBenchPage((p) => Math.max(1, p - 1))}
                >
                  上一页
                </Button>
              )}
            </PageState>
          ) : (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <aside
                aria-label="交付基准历史列表"
                className={cn(
                  "flex min-h-0 w-[280px] shrink-0 flex-col border-r border-border-subtle bg-surface-subtle/40 max-md:w-full max-md:border-r-0 xl:w-[320px]",
                  benchMobilePane === "detail" &&
                    (displayedBenchRun ||
                      displayedSuiteBackedSummary ||
                      benchDetailForbidden ||
                      benchDetailBlockingError ||
                      benchDetailPending) &&
                    "max-md:hidden",
                )}
              >
                <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle px-4">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-text-secondary">
                      基准历史
                    </span>
                    <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                      {benchTotal}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新交付基准历史"
                    disabled={benchHistLoading || benchHistRefreshing}
                    onClick={refreshBenchHistory}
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

                {benchHistRefreshError && (
                  <div
                    role="alert"
                    className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn"
                  >
                    <span
                      className="min-w-0 truncate"
                      title={benchHistRefreshError}
                    >
                      列表刷新失败，当前保留上次内容
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6 shrink-0 bg-surface px-2"
                      onClick={() => void benchHistoryQuery.refetch()}
                    >
                      重试
                    </Button>
                  </div>
                )}

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {benchHistError && !benchHistory ? (
                    <div
                      role="alert"
                      className="flex flex-col items-center gap-2 px-3 py-10 text-center"
                    >
                      <div className="flex size-10 items-center justify-center rounded-[10px] border border-err-border bg-err-bg text-err">
                        <I.AlertTriangle size={18} aria-hidden />
                      </div>
                      <p className="m-0 text-[13px] font-medium text-foreground">
                        未能加载第 {benchPage} 页交付基准历史
                      </p>
                      <p className="m-0 wrap-anywhere text-xs leading-5 text-muted-foreground">
                        {benchHistError}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {benchPage > 1 && (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              setBenchPage((p) => Math.max(1, p - 1))
                            }
                          >
                            上一页
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={benchHistLoading}
                          onClick={() => void benchHistoryQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    </div>
                  ) : !benchItems.length ? (
                    <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
                      <div className="flex size-10 items-center justify-center rounded-[10px] bg-surface-muted text-muted-foreground">
                        <I.FlaskConical size={18} aria-hidden />
                      </div>
                      <p className="m-0 text-[13px] font-medium text-foreground">
                        尚无交付基准对照记录
                      </p>
                      <p className="m-0 text-xs leading-5 text-muted-foreground">
                        {effectiveCanWrite
                          ? "运行一键上下文与规划基准或已保存评测集，量化三臂交付质量差异与首次分叉根因。"
                          : "当前知识库尚无已保存的交付基准对照记录。"}
                      </p>
                      {effectiveCanWrite && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={Boolean(suiteActionBusy)}
                          data-agent-confirm="自动生成上下文与规划基准评测集并以确定性仿真模式立即运行"
                          onClick={() => handleQuickGenerate("benchmark")}
                        >
                          <I.FlaskConical size={12} aria-hidden />
                          <span>按需运行基准评测</span>
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="divide-y divide-border-subtle">
                      {benchItems.map((item) => {
                        const isSelected = effectiveBenchRunId === item.id;
                        const suiteBacked = isSuiteBackedBenchmark(item);
                        return (
                          <Button
                            key={item.id}
                            type="button"
                            variant="ghost"
                            aria-current={isSelected ? "true" : undefined}
                            onClick={() => selectBenchmarkRun(item.id)}
                            className={cn(
                              "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-none border-0 px-4 py-3 text-left font-normal transition-[background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-100 motion-reduce:transition-none",
                              isSelected
                                ? "bg-accent/65 text-foreground shadow-[inset_2px_0_0_var(--brand-blue)] hover:bg-accent/80"
                                : "bg-transparent text-foreground hover:bg-surface-hover",
                            )}
                          >
                            <div className="flex w-full items-center gap-1.5">
                              <span
                                className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
                                title={item.name}
                              >
                                {item.name}
                              </span>
                              {item.parentRunId && (
                                <Badge variant="accent">复跑</Badge>
                              )}
                              {!effectiveCanWrite && suiteBacked && (
                                <Badge
                                  variant="outline"
                                  className="shrink-0 border-border-subtle bg-surface-subtle px-1.5 py-0 text-[10.5px] font-normal text-muted-foreground"
                                >
                                  <I.Lock size={10} aria-hidden />
                                  <span>仅摘要</span>
                                </Badge>
                              )}
                            </div>
                            <div className="flex w-full flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span>{item.datasetVersion}</span>
                              <span>·</span>
                              <span>{item.sutVersion}</span>
                              <time
                                dateTime={item.createdAt}
                                title={new Date(item.createdAt).toLocaleString(
                                  "zh-CN",
                                )}
                                className="ml-auto tabular-nums text-muted-foreground"
                              >
                                {formatRelativeTime(item.createdAt)}
                              </time>
                            </div>
                            <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                              {item.armSummaries.map((s) => (
                                <span key={s.arm}>
                                  {ARM_LABELS[s.arm]}{" "}
                                  <strong className="font-semibold text-foreground">
                                    {s.avgDimensions.overall}
                                  </strong>
                                </span>
                              ))}
                              {item.scenarioVsRagDelta !== undefined && (
                                <span
                                  className={`ml-auto font-semibold ${deltaTone(item.scenarioVsRagDelta)}`}
                                >
                                  vs RAG{" "}
                                  {formatScoreDelta(item.scenarioVsRagDelta)}
                                </span>
                              )}
                            </div>
                            {(item.suiteId || item.evaluatedRevisionSha) && (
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
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle px-3 py-2 text-xs tabular-nums text-muted-foreground">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={
                        benchHistLoading || !benchHistory.pagination.hasPrev
                      }
                      onClick={() => {
                        setBenchPage(Math.max(1, benchPage - 1));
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
                        setBenchPage(benchPage + 1);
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
                  "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-surface",
                  benchMobilePane === "list" &&
                    benchItems.length > 0 &&
                    "max-md:hidden",
                )}
              >
                {benchDetailRestriction ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex items-center border-b border-border-subtle px-4 py-2.5 md:hidden">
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
                ) : benchDetailBlockingError ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex items-center border-b border-border-subtle px-4 py-2.5 md:hidden">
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
                          ? `${benchDetailBlockingError}（记录标识：${middleTruncate(effectiveBenchRunId, 32)}）`
                          : benchDetailBlockingError
                      }
                      retry={retryBenchDetail}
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
                  <PageLoading variant="list" label="正在加载交付基准详情" />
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
                    {benchSummaryScanRefreshError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3.5 py-2 text-xs text-warn"
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          基准摘要刷新失败，当前保留上次内容：
                          {benchSummaryScanRefreshError}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 shrink-0 bg-surface px-2"
                          onClick={() => void benchSummaryScanQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    )}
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
                      effectiveCanWrite
                        ? "通过无知识库、RAG 与场景知识库三组对照，量化功能正确性、实现完整度、兼容安全与工程质量，并定位 7 阶段首次分叉。"
                        : "当前知识库尚无历史交付基准对照记录。"
                    }
                  >
                    {effectiveCanWrite && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={Boolean(suiteActionBusy)}
                        data-agent-confirm="自动生成上下文与规划基准评测集并以确定性仿真模式立即运行"
                        onClick={() => handleQuickGenerate("benchmark")}
                      >
                        {suiteActionBusy === "generate-benchmark" ? (
                          <I.Loader2
                            size={14}
                            className="animate-spin"
                            aria-hidden
                          />
                        ) : (
                          <I.FlaskConical size={14} aria-hidden />
                        )}
                        <span>
                          {suiteActionBusy === "generate-benchmark"
                            ? "运行上下文与规划基准中…"
                            : "按需运行上下文与规划基准评测"}
                        </span>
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
                    {benchSummaryScanRefreshError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3.5 py-2 text-xs text-warn"
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          基准摘要刷新失败，当前保留上次内容：
                          {benchSummaryScanRefreshError}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 shrink-0 bg-surface px-2"
                          onClick={() => void benchSummaryScanQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    )}
                    {benchDetailRefreshError && (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3.5 py-2 text-xs text-warn"
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">
                          刷新失败，当前保留上次内容：{benchDetailRefreshError}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 shrink-0 bg-surface px-2"
                          onClick={() => void benchDetailQuery.refetch()}
                        >
                          重试
                        </Button>
                      </div>
                    )}
                    <BenchmarkDetailSection
                      key={displayedBenchRun.id}
                      run={displayedBenchRun}
                      canWrite={effectiveCanWrite}
                      parentRun={benchParentRun}
                      parentError={parentSummaryScanError || benchParentError}
                      onRetryParent={
                        parentSummaryScanError
                          ? () => void parentSummaryScanQuery.refetch()
                          : () => void benchParentQuery.refetch()
                      }
                      selectedTaskId={localBenchTaskId}
                      selectedArm={localBenchArm}
                      busy={benchRerunning}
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
      </Tabs>
    </PageShell>
  );
}
