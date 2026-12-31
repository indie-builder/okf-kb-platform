import * as I from "lucide-react";
import { useState } from "react";
import * as api from "@/api";
import type * as T from "@/types";
import type { KbSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import { evidenceOrigin, stripFrontmatter } from "@/utils/markdown";
import { shellArg } from "@/utils/cli";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import * as Q from "@/components/quality/QualitySectionShell";
import {
  GRAPH_DIRECTIONS,
  IMPACT_TARGET_KINDS,
  matchScenarioText,
  scenarioBody,
  scenarioVersions,
} from "@okf-kb/shared";
import {
  DomainEditor,
  ScenarioEditor,
  kindLabel,
  chainKindLabel,
  controlKindLabel,
  stepRefKindLabel,
  stepDirectionLabel,
  sharedRefKindLabel,
  hydrationStateLabel,
  displayExcerpt,
} from "@/components/ScenarioEditor";
import { ScenarioEvaluationDialog } from "@/components/ScenarioEvaluationDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";

const state = {
  ready: Q.dot("bg-emerald-600", "已核验", "text-emerald-700"),
  review: Q.dot("bg-amber-600", "需复核", "text-amber-800"),
  draft: Q.dot("bg-slate-400", "草稿", "text-slate-600"),
  historical: Q.dot("bg-slate-400", "已归档", "text-slate-600"),
};

const status: Record<T.DependencyState, string> = {
  current: "版本一致",
  pending: "待核对",
  changed: "版本变更",
  missing: "文档已移除",
  draft: "尚未发布",
  historical: "已归档",
  expired: "已到复核期",
  drift: "原始依据已变化",
  nested: "不能引用业务域",
  cycle: "存在循环依赖",
};

const issue: Record<T.ScenarioSummary["reasons"][number], string> = {
  questions: "还有问题待确认，请将结论写入规则后移除对应问题。",
  unverified: "场景内容尚未核验。",
  drift: "场景的原始依据存在变动或缺失。",
  expired: "场景已到复核期，请核对后设置新的复核日期。",
  dependency: "请核对下方标记的关联文档。",
  source: "原始资料已变化，请对照最新来源。",
  domain: "请确认业务域已发布，且边界仍然适用。",
  shared: "跨场景或跨库共享能力存在变更或缺失，请核对。",
};

const sourceLabels = {
  current: "版本一致",
  missing: "来源已移除",
  pending: "尚未核对",
  changed: "来源更新",
  unlinked: "未连接来源",
  offline: "离线快照",
};

const hydrationBadgeVariant: Record<
  T.ScenarioHydrationState,
  "success" | "secondary" | "warning" | "destructive"
> = {
  confirmed: "success",
  unconfirmed: "secondary",
  changed: "warning",
  missing: "destructive",
};

const directionLabel: Record<T.GraphDirection, string> = {
  reverse: "反向追溯",
  forward: "正向影响",
  both: "双向分析",
};

const targetKindLabel: Record<T.ImpactTargetKind, string> = {
  auto: "自动识别",
  file: "代码/文档路径",
  symbol: "代码标识",
  event: "消息事件",
  config_flag: "配置/开关",
  scenario: "业务场景",
  shared_capability: "共享能力",
};

const businessEdgeLabel: Record<T.BusinessEdgeType, string> = {
  owns_scenario: "归属场景",
  calls: "调用",
  publishes: "发布事件",
  consumes: "消费事件",
  depends_on_scenario: "依赖场景",
  uses_shared_capability: "使用共享能力",
  gated_by: "开关管控",
};

const businessNodeLabel: Record<T.BusinessNodeKind, string> = {
  domain: "业务域",
  scenario: "业务场景",
  shared_capability: "共享能力",
  page: "知识文档",
  symbol: "代码标识",
  event: "消息事件",
  config_flag: "配置/开关",
  repo: "代码仓库",
};

const auditFindingKindLabel: Record<T.ScenarioAuditFindingKind, string> = {
  unregistered_consumer: "未登记消费方",
  unregistered_entrypoint: "未登记入口",
  unregistered_compensation: "未登记补偿",
  config_control_changed: "配置/开关变更",
  repo_baseline_behind: "仓库基线落后",
  shared_dependency_changed: "共享依赖变更",
};

const auditStatusLabel: Record<
  T.ScenarioAuditStatus,
  { label: string; variant: "success" | "warning" | "accent" | "destructive" }
> = {
  clean: { label: "无异常", variant: "success" },
  findings_detected: { label: "发现风险", variant: "warning" },
  proposed: { label: "已生成提案", variant: "accent" },
  failed: { label: "执行失败", variant: "destructive" },
};

const auditTriggerLabel: Record<T.ScenarioAuditTrigger, string> = {
  manual: "手动",
  scheduled: "定时",
  sync: "同步触发",
};

const auditModeLabel: Record<T.ScenarioAuditMode, string> = {
  incremental: "增量自查",
  full_self_audit: "全量自查",
};

const severityBadge: Record<
  T.ScenarioAuditFinding["severity"],
  { label: string; variant: "secondary" | "warning" | "destructive" }
> = {
  info: { label: "提示", variant: "secondary" },
  warning: { label: "警告", variant: "warning" },
  critical: { label: "严重", variant: "destructive" },
};

function ImpactDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  reports: T.ScenarioReport[];
  close: () => void;
  onScene: (path: string) => void;
  onPage: (path: string) => void;
}) {
  const [mode, setMode] = useState<"diff" | "graph">("diff");
  const [text, setText] = useState("");
  const [repository, setRepository] = useState("");
  const [result, setResult] = useState<T.CheckDiffResponse>();
  const [target, setTarget] = useState("");
  const [targetKind, setTargetKind] = useState<T.ImpactTargetKind>("auto");
  const [direction, setDirection] = useState<T.GraphDirection>("reverse");
  const [maxDepth, setMaxDepth] = useState("3");
  const [includeWorkspace, setIncludeWorkspace] = useState(true);
  const [graphResult, setGraphResult] = useState<T.ImpactAnalysisResponse>();
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const projects = [
    ...new Set(
      p.reports.flatMap((r) => [
        ...(r.repoBaselines?.map((b) => b.repository) ?? []),
        ...r.evidence.flatMap((e) => {
          const match = /^((?:gitlab|github):\/\/[^@]+)@/iu.exec(e.resource);
          return match ? [match[1]!] : [];
        }),
      ]),
    ),
  ];
  const isDiff = /^(diff --git |--- a\/|\+\+\+ b\/)/mu.test(text);

  return (
    <Q.Modal
      open
      busy={!!busy}
      title="变更影响分析"
      desc="既可按代码路径/Diff 反查登记断言，也可沿业务知识图谱跨库正向/反向追溯受影响域、场景、消费方与仓库。"
      closeLabel="关闭影响分析"
      cls="max-w-[780px]"
      onClose={p.close}
    >
      <div
        role="tablist"
        aria-label="影响分析模式"
        className="inline-flex self-start rounded-lg border border-[#EAECEF] bg-[#F3F4F6] p-0.5"
      >
        {(
          [
            ["diff", "代码变更影响"],
            ["graph", "正向/反向图谱影响"],
          ] as const
        ).map(([val, labelText]) => (
          <button
            key={val}
            type="button"
            role="tab"
            aria-selected={mode === val}
            onClick={() => {
              setMode(val);
              report("");
            }}
            className={cn(
              "cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              mode === val
                ? "bg-white text-[#0F0F10] shadow-[0_1px_2px_rgba(15,15,16,0.06)]"
                : "text-[#64748B] hover:text-[#0F0F10]",
            )}
          >
            {labelText}
          </button>
        ))}
      </div>

      {mode === "diff" ? (
        <>
          <form
            className="flex min-w-0 flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                "check",
                async () => {
                  report("");
                  const files = [
                    ...new Set(
                      text
                        .split("\n")
                        .map((line) => line.trim())
                        .filter(Boolean),
                    ),
                  ];
                  const response = await api.checkScenarioImpact(
                    p.config,
                    p.kbId,
                    {
                      repository: repository.trim() || undefined,
                      ...(isDiff
                        ? { gitDiff: text }
                        : { changedFiles: files.map((path) => ({ path })) }),
                    },
                  );
                  setResult(response);
                },
                "分析失败，请检查代码路径和仓库范围",
              );
            }}
          >
            {!!projects.length && (
              <div className="flex flex-col gap-1.5 text-[13px]">
                仓库范围
                {Q.filterSelect(
                  repository,
                  (v) => {
                    setRepository(v);
                    setResult(undefined);
                  },
                  [
                    ["", "全部仓库"],
                    ...projects.map((uri) => [uri, uri] as const),
                  ],
                  "仓库范围",
                  "h-8 w-full bg-white",
                )}
              </div>
            )}
            <label className="flex flex-col gap-1.5 text-[13px]">
              变更文件或 Git 差异
              <Textarea
                aria-label="变更文件或 Git 差异"
                rows={4}
                value={text}
                onValueChange={(v) => {
                  setText(v);
                  setResult(undefined);
                }}
                className="font-mono"
                placeholder="粘贴仓库内的相对路径，每行一个，也可以直接粘贴 git diff。"
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {isDiff
                  ? "已识别 Git 差异"
                  : "仅与当前库中已登记的来源和断言匹配"}
              </span>
              <Button size="sm" type="submit" disabled={!text.trim() || !!busy}>
                {busy === "check" ? "分析中…" : "分析影响"}
              </Button>
            </div>
          </form>
          {result && (
            <section className="space-y-3 text-sm" aria-live="polite">
              <h3 className="font-semibold">
                {result.checkedFiles.length} 个文件 ·{" "}
                {result.totalAffectedPages} 篇关联文档 ·{" "}
                {result.affectedScenarios?.length ?? 0} 个场景
              </h3>
              {!result.hasDrift && (
                <p className="text-[13px] text-muted-foreground">
                  当前登记范围没有匹配结果。请核对仓库与相对路径，并查证尚未收录的调用方。
                </p>
              )}
              {result.affectedScenarios?.map((item) => (
                <div key={item.path} className="border-t border-border pt-3">
                  <button
                    type="button"
                    className="cursor-pointer font-medium text-primary hover:underline"
                    onClick={() => p.onScene(item.path)}
                  >
                    {item.title}
                  </button>
                  <span className="ml-3 text-xs text-muted-foreground">
                    {item.domain} · {item.owner}
                  </span>
                  <p className="mt-1 text-[13px] wrap-anywhere text-[#53647A]">
                    {item.affectedPages
                      .map(
                        (path) =>
                          result.affectedPages.find((pg) => pg.path === path)
                            ?.title ?? path,
                      )
                      .join("、")}
                  </p>
                </div>
              ))}
              {!!result.affectedPages.length && (
                <details>
                  <summary className="cursor-pointer text-[13px]">
                    查看变更依据
                  </summary>
                  {result.affectedPages.map((doc) => (
                    <div
                      key={doc.path}
                      className="mt-2 text-xs leading-5 wrap-anywhere"
                    >
                      <button
                        type="button"
                        className="cursor-pointer text-primary hover:underline"
                        onClick={() => p.onPage(doc.path)}
                      >
                        {doc.title}
                      </button>
                      {[
                        ...new Set([
                          ...doc.matchedSources,
                          ...doc.affectedClaims.map((c) => c.evidenceUri),
                        ]),
                      ].map((uri) => (
                        <p key={uri} className="text-muted-foreground">
                          {uri}
                        </p>
                      ))}
                    </div>
                  ))}
                </details>
              )}
            </section>
          )}
        </>
      ) : (
        <>
          <form
            className="flex min-w-0 flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                "graph-impact",
                async () => {
                  report("");
                  const response = await api.analyzeImpact(p.config, p.kbId, {
                    target: target.trim(),
                    targetKind,
                    direction,
                    maxDepth: Number(maxDepth),
                    includeWorkspace,
                  });
                  setGraphResult(response);
                },
                "图谱影响分析失败，请检查目标标识",
              );
            }}
          >
            <label className="flex flex-col gap-1.5 text-[13px]">
              目标实体 / 标识 / 事件 / 文件
              <Input
                aria-label="图谱影响目标"
                value={target}
                onValueChange={(v) => {
                  setTarget(v);
                  setGraphResult(undefined);
                }}
                placeholder="例如 refund.completed、shared/idempotency.md、gray_release 或代码文件路径"
              />
            </label>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <div className="flex flex-col gap-1 text-xs text-[#475569]">
                目标类型
                {Q.filterSelect(
                  targetKind,
                  (v) => setTargetKind(v),
                  IMPACT_TARGET_KINDS.map(
                    (k) => [k, targetKindLabel[k]] as const,
                  ),
                  "目标类型",
                  "h-8 w-full bg-white",
                )}
              </div>
              <div className="flex flex-col gap-1 text-xs text-[#475569]">
                遍历方向
                {Q.filterSelect(
                  direction,
                  (v) => setDirection(v),
                  GRAPH_DIRECTIONS.map((d) => [d, directionLabel[d]] as const),
                  "遍历方向",
                  "h-8 w-full bg-white",
                )}
              </div>
              <div className="flex flex-col gap-1 text-xs text-[#475569]">
                最大跳数
                {Q.filterSelect(
                  maxDepth,
                  (v) => setMaxDepth(v),
                  [
                    ["1", "1 跳"],
                    ["2", "2 跳"],
                    ["3", "3 跳"],
                    ["4", "4 跳"],
                  ],
                  "最大跳数",
                  "h-8 w-full bg-white",
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#394B60]">
                <Checkbox
                  aria-label="跨知识库工作区分析"
                  checked={includeWorkspace}
                  onCheckedChange={(checked) => setIncludeWorkspace(!!checked)}
                />
                <span>跨工作区全部知识库追溯</span>
              </label>
              <Button
                size="sm"
                type="submit"
                disabled={!target.trim() || !!busy}
              >
                {busy === "graph-impact" ? "追溯中…" : "分析图谱影响"}
              </Button>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
          {graphResult && (
            <section
              className="max-h-[48vh] space-y-3 overflow-y-auto border-t border-border pt-3 text-[13px]"
              aria-live="polite"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="accent">
                  {directionLabel[graphResult.direction]}
                </Badge>
                <Badge variant="outline">
                  起点 {graphResult.resolvedNodeIds.length}
                </Badge>
                <Badge variant="outline">
                  业务域 {graphResult.impactedDomains.length}
                </Badge>
                <Badge variant="outline">
                  场景 {graphResult.impactedScenarios.length}
                </Badge>
                <Badge variant="outline">
                  调用/消费方 {graphResult.impactedConsumers.length}
                </Badge>
                <Badge variant="outline">
                  共享能力 {graphResult.impactedSharedCapabilities.length}
                </Badge>
                <Badge variant="outline">
                  仓库 {graphResult.impactedRepos.length}
                </Badge>
              </div>
              {!graphResult.resolvedNodeIds.length && (
                <p className="text-muted-foreground">
                  在当前图谱范围内未匹配到目标节点。可尝试勾选「跨工作区全部知识库追溯」或放宽目标类型。
                </p>
              )}
              {!!graphResult.impactedDomains.length && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-[#334155]">
                    受影响业务域
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {graphResult.impactedDomains.map((d) => (
                      <Badge key={d.nodeId} variant="secondary">
                        {d.title}
                        {d.kbName && d.kbId !== p.kbId ? ` · ${d.kbName}` : ""}
                        {d.owner ? ` (${d.owner})` : ""} · {d.hops} 跳
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {!!graphResult.impactedScenarios.length && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-[#334155]">
                    受影响业务场景
                  </h4>
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {graphResult.impactedScenarios.map((sc) => (
                      <div key={sc.nodeId} className="space-y-1 px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {sc.kbId === p.kbId ? (
                              <button
                                type="button"
                                className="cursor-pointer font-medium text-primary hover:underline"
                                onClick={() => p.onScene(sc.path)}
                              >
                                {sc.title}
                              </button>
                            ) : (
                              <span className="font-medium text-[#1E293B]">
                                {sc.title}
                              </span>
                            )}
                            {sc.kbId !== p.kbId && (
                              <Badge variant="outline">
                                跨库: {sc.kbName ?? sc.kbId}
                              </Badge>
                            )}
                            {sc.domain && (
                              <span className="text-xs text-muted-foreground">
                                {sc.domain}
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-xs text-muted-foreground">
                            {sc.hops} 跳
                          </span>
                        </div>
                        {(sc.affectedChains.length > 0 ||
                          sc.viaEdges.length > 0) && (
                          <div className="flex flex-wrap gap-1">
                            {sc.affectedChains.map((cid) => (
                              <Badge key={cid} variant="accent">
                                链路: {cid}
                              </Badge>
                            ))}
                            {sc.viaEdges.map((et) => (
                              <Badge key={et} variant="secondary">
                                {businessEdgeLabel[et]}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {!!graphResult.impactedConsumers.length && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-[#334155]">
                    受影响调用方 / MQ 消费方
                  </h4>
                  <div className="divide-y divide-border rounded-lg border border-border">
                    {graphResult.impactedConsumers.map((item) => (
                      <div
                        key={item.nodeId}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-[#1E293B]">
                              {item.label}
                            </span>
                            <Badge variant="secondary">
                              {businessNodeLabel[item.kind]}
                            </Badge>
                            <Badge variant="outline">
                              {businessEdgeLabel[item.viaEdge]}
                            </Badge>
                            {item.topic && (
                              <code className="rounded bg-slate-100 px-1 text-[11px]">
                                {item.topic}
                              </code>
                            )}
                          </div>
                          {(item.repository || item.path) && (
                            <div className="font-mono text-[11px] text-muted-foreground wrap-anywhere">
                              {[item.repository, item.path]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          )}
                        </div>
                        <span className="font-mono text-muted-foreground">
                          {item.hops} 跳
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {!!graphResult.impactedSharedCapabilities.length && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-[#334155]">
                    受影响共享能力
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {graphResult.impactedSharedCapabilities.map((cap) =>
                      cap.kbId === p.kbId ? (
                        <Button
                          key={cap.nodeId}
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => p.onPage(cap.path)}
                        >
                          {cap.title} · {cap.hops} 跳
                        </Button>
                      ) : (
                        <Badge key={cap.nodeId} variant="outline">
                          {cap.title} ({cap.kbName ?? cap.kbId}) · {cap.hops} 跳
                        </Badge>
                      ),
                    )}
                  </div>
                </div>
              )}
              {!!graphResult.impactedRepos.length && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-[#334155]">
                    受影响代码仓库
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {graphResult.impactedRepos.map((repo) => (
                      <Badge
                        key={repo.nodeId}
                        variant="outline"
                        className="font-mono"
                      >
                        {repo.repository} · {repo.hops} 跳
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {!!graphResult.traversalPaths.length && (
                <details>
                  <summary className="cursor-pointer text-xs font-medium text-[#1E3A5F]">
                    查看跳数追溯路径（{graphResult.traversalPaths.length} 条）
                  </summary>
                  <div className="mt-2 space-y-1.5 rounded-lg border border-border bg-slate-50 p-2.5 font-mono text-[11px] text-[#334155]">
                    {graphResult.traversalPaths.map((tp, idx) => (
                      <div key={idx} className="wrap-anywhere">
                        <span className="mr-1.5 text-muted-foreground">
                          [{tp.hops}跳]
                        </span>
                        {tp.steps.map((st, si) => (
                          <span key={si}>
                            {si === 0 && <span>{st.from}</span>}
                            <span className="mx-1 text-[#1B5FD6]">
                              —[{businessEdgeLabel[st.edgeType]}
                              {st.chainId ? `#${st.chainId}` : ""}]→
                            </span>
                            <span>{st.to}</span>
                          </span>
                        ))}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </section>
          )}
        </>
      )}
    </Q.Modal>
  );
}

function AuditDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  close: () => void;
  onScene: (path: string) => void;
  onReview: () => void;
  onChanged: () => Promise<void>;
  onNotify: Q.NotifyFn;
}) {
  const ctx = { config: p.config, kbId: p.kbId };
  const [autoPropose, setAutoPropose] = useState(true);
  const [escalateGaps, setEscalateGaps] = useState(true);
  const [selectedRun, setSelectedRun] = useState<T.ScenarioAuditRun | null>(
    null,
  );
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const [history, refreshHistory, loadingHistory, historyFailure] = Q.useLoad(
    ctx,
    null as T.ScenarioAuditHistory | null,
    () => api.listScenarioAudits(p.config, p.kbId, { page: 1, pageSize: 10 }),
    "无法加载历史自查记录",
  );
  const activeRun = selectedRun ?? history?.items[0] ?? null;

  return (
    <Q.Modal
      open
      busy={!!busy}
      title="全量自查与漂移审计"
      desc="扫描全部已接入仓库与配置文件（不限于当前已登记文件），主动识别未登记消费方、配置/灰度开关变更、仓库基线落后与共享依赖漂移。"
      closeLabel="关闭全量自查"
      cls="max-w-[840px]"
      onClose={p.close}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-[#F8FAFC] p-3">
          <div className="flex flex-wrap items-center gap-4 text-[13px] text-[#334155]">
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox
                aria-label="自动生成候选分支修订提案"
                checked={autoPropose}
                onCheckedChange={(checked) => setAutoPropose(!!checked)}
              />
              <span>自动生成候选分支提案</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <Checkbox
                aria-label="自动将缺口升级为知识需求"
                checked={escalateGaps}
                onCheckedChange={(checked) => setEscalateGaps(!!checked)}
              />
              <span>自动升级缺口到知识需求</span>
            </label>
          </div>
          <Button
            size="sm"
            disabled={!!busy}
            onClick={() =>
              void run(
                "audit",
                async () => {
                  report("");
                  const next = await api.runScenarioAudit(p.config, p.kbId, {
                    mode: "full_self_audit",
                    autoPropose,
                    escalateGaps,
                  });
                  setSelectedRun(next);
                  refreshHistory();
                  await p.onChanged();
                  p.onNotify(
                    next.summary.totalFindings > 0
                      ? `全量自查完成，发现 ${next.summary.totalFindings} 项风险`
                      : "全量自查完成，所有场景均无异常",
                    next.summary.totalFindings > 0 ? "info" : "success",
                  );
                },
                "全量自查执行失败",
              )
            }
          >
            <I.ShieldAlert size={14} />
            {busy === "audit" ? "正在扫描仓库与配置…" : "执行全量自查"}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
          <div className="space-y-2 border-r border-border pr-3 max-md:border-r-0 max-md:border-b max-md:pr-0 max-md:pb-3">
            <div className="flex items-center justify-between text-xs font-semibold text-[#475569]">
              <span>审计历史</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="刷新审计历史"
                disabled={loadingHistory}
                onClick={refreshHistory}
              >
                <I.RefreshCw
                  size={12}
                  className={loadingHistory ? "animate-spin" : ""}
                />
              </Button>
            </div>
            {loadingHistory ? (
              <PageLoading label="加载审计历史" />
            ) : (
              historyFailure ||
              (!history?.items.length && !selectedRun ? (
                <p className="py-4 text-xs text-muted-foreground">
                  尚无历史自查记录，点击右上角执行首次全量自查。
                </p>
              ) : (
                <div className="max-h-[360px] space-y-1.5 overflow-y-auto">
                  {[
                    ...(selectedRun &&
                    !history?.items.some((it) => it.id === selectedRun.id)
                      ? [selectedRun]
                      : []),
                    ...(history?.items ?? []),
                  ].map((item) => {
                    const st = auditStatusLabel[item.status];
                    const current = activeRun?.id === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSelectedRun(item)}
                        className={cn(
                          "w-full cursor-pointer rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                          current
                            ? "border-[#93C5FD] bg-[#EFF6FF]"
                            : "border-transparent bg-[#F8FAFC] hover:bg-[#F1F5F9]",
                        )}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <Badge variant={st.variant}>{st.label}</Badge>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {item.summary.totalFindings} 项
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-[#475569]">
                          {auditModeLabel[item.mode]} ·{" "}
                          {auditTriggerLabel[item.trigger]}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                          {new Date(item.createdAt).toLocaleString()}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="min-w-0 space-y-3">
            {!activeRun ? (
              <div className="py-8 text-center text-xs text-muted-foreground">
                选择一条审计记录或立即执行全量自查以查看结果。
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={auditStatusLabel[activeRun.status].variant}>
                    {auditStatusLabel[activeRun.status].label}
                  </Badge>
                  <Badge variant="outline">
                    场景 {activeRun.summary.scannedScenarios}
                  </Badge>
                  <Badge variant="outline">
                    扫描文件 {activeRun.summary.scannedFiles}
                  </Badge>
                  <Badge variant="outline">
                    发现 {activeRun.summary.totalFindings}
                  </Badge>
                  {activeRun.summary.createdProposalIds.length > 0 && (
                    <Badge variant="accent">
                      生成提案 {activeRun.summary.createdProposalIds.length}
                    </Badge>
                  )}
                  {activeRun.summary.createdRequestIds.length > 0 && (
                    <Badge variant="warning">
                      提交需求 {activeRun.summary.createdRequestIds.length}
                    </Badge>
                  )}
                </div>
                {Object.keys(activeRun.summary.countsByKind).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {Object.entries(activeRun.summary.countsByKind).map(
                      ([kind, cnt]) => (
                        <span
                          key={kind}
                          className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-700"
                        >
                          {auditFindingKindLabel[
                            kind as T.ScenarioAuditFindingKind
                          ] ?? kind}
                          ：{cnt}
                        </span>
                      ),
                    )}
                  </div>
                )}
                <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1">
                  {!activeRun.findings.length ? (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-900">
                      本次扫描未发现未登记消费方、配置开关漂移或仓库基线落后问题。
                    </div>
                  ) : (
                    activeRun.findings.map((finding) => {
                      const sev = severityBadge[finding.severity];
                      return (
                        <div
                          key={finding.id}
                          className="space-y-1.5 rounded-lg border border-border bg-white p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Badge variant={sev.variant}>{sev.label}</Badge>
                              <Badge variant="outline">
                                {auditFindingKindLabel[finding.kind]}
                              </Badge>
                              <button
                                type="button"
                                className="cursor-pointer font-medium text-primary hover:underline"
                                onClick={() => p.onScene(finding.scenarioPath)}
                              >
                                {finding.scenarioTitle ?? finding.scenarioPath}
                              </button>
                            </div>
                            {finding.proposalId && (
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                onClick={p.onReview}
                              >
                                查看待审提案
                              </Button>
                            )}
                          </div>
                          <p className="text-[13px] leading-5 text-[#1E293B] wrap-anywhere">
                            {finding.message}
                          </p>
                          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground wrap-anywhere">
                            {finding.resource && (
                              <span>资源: {finding.resource}</span>
                            )}
                            {finding.symbol && (
                              <span>标识: {finding.symbol}</span>
                            )}
                            {finding.controlKey && (
                              <span>开关: {finding.controlKey}</span>
                            )}
                            {finding.repository && (
                              <span>仓库: {finding.repository}</span>
                            )}
                            {finding.chainId && (
                              <span>链路: {finding.chainId}</span>
                            )}
                          </div>
                          {finding.recommendedAction && (
                            <p className="text-[12px] text-[#475569]">
                              建议：{finding.recommendedAction}
                            </p>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </Q.Modal>
  );
}

function VersionDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  page: string;
  from: string;
  close: () => void;
}) {
  const [diff, , loading, error] = Q.useLoad(
    p,
    null,
    () => api.getPageDiff(p.config, p.kbId, p.page, p.from, "HEAD"),
    "无法读取原先的 Git 版本。若文档已移动，请从文档历史核对。",
  );
  return (
    <Q.Modal
      open
      onClose={p.close}
      title="自上次场景核验以来的变化"
      desc={<span className="break-all">{p.page}</span>}
      closeLabel="关闭版本差异"
      cls="max-w-[830px]"
    >
      {loading ? (
        <PageLoading />
      ) : (
        error ||
        (diff && (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
              <span>
                上次核验 <code>{p.from.slice(0, 8)}</code> 至当前版本
              </span>
              <span className="text-emerald-700">新增 {diff.additions} 行</span>
              <span className="text-red-700">删除 {diff.deletions} 行</span>
            </div>
            <Q.DiffView
              lines={
                Q.parseDiff(
                  diff.unifiedDiff.match(/^@@ [\s\S]*/mu)?.[0] ?? "",
                )[0]
              }
              keyPrefix={p.page}
              lineNums
              cls="max-h-[56vh] border border-border rounded-lg"
              empty="这两个版本没有文本差异。"
            />
          </>
        ))
      )}
    </Q.Modal>
  );
}

function EvidenceDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  page: string;
  resource: string;
  close: () => void;
}) {
  const [start, setStart] = useState<number>();
  const [entry, , loading, error] = Q.useLoad(
    p,
    null,
    () =>
      api.readScenarioEvidence(p.config, p.kbId, {
        scenario: p.page,
        resource: p.resource,
        startLine: start,
      }),
    "读取失败。请确认原始资料仍然存在。",
    String(start),
  );
  return (
    <Q.Modal
      open
      onClose={p.close}
      title={entry?.evidence.title ?? "原始依据"}
      desc={<span className="break-all">{p.resource}</span>}
      closeLabel="关闭原始依据"
      cls="max-w-[780px]"
    >
      {loading ? (
        <PageLoading />
      ) : (
        error ||
        (entry && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px] text-muted-foreground">
              <span>原始资料 · 未经核验</span>
              <span>
                第 {entry.startLine}–{entry.endLine} 行，共 {entry.totalLines}{" "}
                行
              </span>
            </div>
            <pre className="max-h-[50vh] overflow-auto rounded-lg bg-slate-50 p-4 font-mono text-[13px] leading-6 whitespace-pre-wrap wrap-anywhere">
              {displayExcerpt(entry.text)
                .split("\n")
                .map((line, index) => (
                  <span className="flex" key={entry.startLine + index}>
                    <span
                      aria-hidden="true"
                      className="mr-3 w-9 shrink-0 border-r border-slate-200 pr-2 text-right text-slate-500 tabular-nums select-none"
                    >
                      {entry.startLine + index}
                    </span>
                    <span className="min-w-0">{line}</span>
                  </span>
                ))}
            </pre>
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={entry.startLine <= 1}
                onClick={() => setStart(Math.max(1, entry.startLine - 200))}
              >
                上一段
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={entry.endLine >= entry.totalLines}
                onClick={() => setStart(entry.endLine + 1)}
              >
                下一段
              </Button>
            </div>
          </>
        ))
      )}
    </Q.Modal>
  );
}

export function ScenariosView(p: {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  page?: string;
  query: string;
  review: boolean;
  canWrite: boolean;
  onChange: (
    page?: string,
    query?: string,
    review?: boolean,
    replace?: boolean,
  ) => void;
  onOpenPage: (path: string, section?: string, prov?: boolean) => void;
  onView: (view: KbSubView) => void;
  onRequested: () => void;
  onUpdated: () => Promise<void>;
  onNotify: Q.NotifyFn;
}) {
  const { config, kb, canWrite } = p;
  const [panel, show] = useState<
    | "new"
    | "edit"
    | "verify"
    | "eval"
    | "impact"
    | "audit"
    | "domain"
    | "rename"
    | "publish-domain"
    | null
  >(null);
  const [diff, compare] = useState<{ page: string; from: string }>();
  const [evidence, read] = useState<{ page: string; resource: string }>();
  const [chainFilter, setChainFilter] = useState<{
    scenario: string;
    chainId: string;
  }>({ scenario: "", chainId: "__all__" });
  const [rebaseInfo, setRebaseInfo] = useState<{
    proposalId: string;
    result: T.RebaseProposalResult;
  }>();
  const [date, setDate] = useState("");
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const ctx = { config, kbId: kb.id };
  const [catalog, refresh, loading, failed] = Q.useLoad(
    ctx,
    null,
    () => api.listScenarios(config, kb.id),
    "场景加载失败",
  );
  const [workspaceKbs] = Q.useLoad(
    ctx,
    [] as T.KnowledgeBase[],
    () => api.listKbs(config, kb.workspaceId),
    "工作区知识库加载失败",
    kb.workspaceId,
  );
  const kbNameMap = new Map(workspaceKbs.map((item) => [item.id, item.name]));
  const all = catalog?.items ?? [];
  const term = p.query.trim().toLowerCase();
  const domains = catalog?.domains ?? [];
  const matches = (fields: string[]) =>
    fields.some((t) => t.toLowerCase().includes(term));
  const domainMap = new Map(domains.map((d) => [d.path, d]));
  const groups = new Map<string, T.ScenarioReport[]>();
  if (!p.review)
    for (const d of domains)
      if (!term || matches([d.title, d.owner ?? "", ...d.aliases]))
        groups.set(d.path, []);
  const byDomain = new Set(groups.keys());
  const included = p.review ? all.filter((r) => r.state === "review") : all;
  const found = matchScenarioText(included, term);
  const filtered = included
    .filter((r) => !term || byDomain.has(r.domainPath) || found.has(r))
    .sort((a, b) => (found.get(a) ?? 4) - (found.get(b) ?? 4));
  for (const item of filtered) {
    const list = groups.get(item.domainPath) ?? [];
    list.push(item);
    groups.set(item.domainPath, list);
  }
  const active = p.page
    ? filtered.find((c) => c.path === p.page)
    : (filtered.find((c) => c.state === "ready") ?? filtered[0]);
  const selectedDomain = active
    ? undefined
    : domainMap.get(p.page ?? groups.keys().next().value ?? "");
  const selected = active ?? selectedDomain;
  const [res, , pending, failure] = Q.useLoad(
    ctx,
    null,
    () =>
      selected
        ? api.getPageContent(config, kb.id, selected.path)
        : Promise.resolve(null),
    "正文加载失败",
    selected?.path + ":" + (selected?.versionHash ?? ""),
  );
  const [pendingProposal, refreshProposal] = Q.useLoad(
    ctx,
    null as T.KbProposal | null,
    () =>
      active?.proposalId
        ? api.getKbProposal(config, kb.id, active.proposalId)
        : Promise.resolve(null),
    "无法加载待审提案详情",
    active?.proposalId ?? "",
  );
  const current =
    selected && res?.page.path === selected.path ? res.page : null;
  const loaded = current && current.versionHash === selected?.versionHash;
  const go = (path?: string) => p.onChange(path, p.query, p.review);
  const change = async (path: string) => {
    show(null);
    await p.onUpdated();
    refresh();
    p.onChange(path, "", false, true);
  };
  const request = (
    <KnowledgeRequestButton
      config={config}
      kbs={[kb]}
      initial={p.query}
      onNotify={p.onNotify}
      onCreated={p.onRequested}
    />
  );
  const create = (
    <Button size="sm" onClick={() => show("new")}>
      <I.Plus size={15} />
      新建场景
    </Button>
  );
  const publish = active?.state === "draft";
  const newDomain = (
    <Button
      aria-label="新建业务域"
      variant="outline"
      size="sm"
      onClick={() => show("domain")}
    >
      <I.FolderPlus size={15} />
      新建业务域
    </Button>
  );
  const saved = (path: string, proposal: boolean) => {
    show(null);
    if (proposal) {
      p.onNotify("修订已提交，批准前保留原版本", "success");
      void p.onUpdated().then(() => p.onView("review"));
    } else {
      p.onNotify("草稿已保存，核验后即可发布", "success");
      void change(path);
    }
  };
  const onClose = () => show(null);
  const editing = { ...ctx, onSaved: saved, onClose };
  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => p.onNotify("已复制", "success"),
      () => p.onNotify("复制失败，请允许浏览器访问剪贴板", "error"),
    );
  const canVerify =
    active &&
    !active.proposalId &&
    !active.questions.length &&
    !active.reasons.includes("drift") &&
    active.state !== "historical" &&
    ["current", "changed", "pending"].includes(active.domainState) &&
    !active.evidence.some((e) => e.state === "missing") &&
    active.steps.every((s) =>
      ["current", "changed", "pending"].includes(s.state),
    ) &&
    !(active.chains ?? []).some((ch) =>
      ch.steps.some(
        (s) => !["current", "changed", "pending"].includes(s.state),
      ),
    );
  const showList = !!p.page && !!selected;

  const activeProposal =
    active?.proposalId && pendingProposal?.id === active.proposalId
      ? pendingProposal
      : null;
  const activeRebase =
    active?.proposalId && rebaseInfo?.proposalId === active.proposalId
      ? rebaseInfo.result
      : null;
  const activeChains = active?.chains ?? [];
  const selectedChainId =
    active &&
    chainFilter.scenario === active.path &&
    activeChains.some((c) => c.id === chainFilter.chainId)
      ? chainFilter.chainId
      : "__all__";
  const selectedChain = activeChains.find((c) => c.id === selectedChainId);
  const displayedSteps = selectedChain
    ? selectedChain.steps
    : (active?.steps ?? []);
  const controlsById = new Map(
    (active?.controls ?? []).map((ctrl) => [ctrl.id, ctrl]),
  );

  const handleRebase = () => {
    if (!active?.proposalId) return;
    const pid = active.proposalId;
    void run(
      "rebase",
      async () => {
        const resRebase = await api.rebaseProposal(config, kb.id, pid);
        setRebaseInfo({ proposalId: pid, result: resRebase });
        refreshProposal();
        refresh();
        await p.onUpdated();
        p.onNotify(
          resRebase.rebased
            ? resRebase.dependenciesCurrent
              ? "候选分支变基并复核通过"
              : "候选分支已完成变基，但存在待复核依赖"
            : `变基存在 ${resRebase.conflictFiles.length} 个冲突文件`,
          resRebase.rebased ? "success" : "error",
        );
      },
      "候选分支变基复核失败",
    );
  };

  const index = (
    <aside
      aria-label="按业务域浏览"
      className={cn(
        "flex min-h-0 min-w-0 flex-col border-r border-[#E5EAF0] bg-[#F8FAFC] @max-[780px]/scenes:border-r-0",
        showList && "@max-[780px]/scenes:hidden",
      )}
    >
      <div className="space-y-3 px-4 pt-5 pb-2">
        <InputGroup className="h-9 w-full bg-white">
          <I.Search aria-hidden size={15} className="text-muted-foreground" />
          <Input
            aria-label="筛选业务场景"
            placeholder="场景、业务域或负责人"
            value={p.query}
            onValueChange={(q) => p.onChange(undefined, q, p.review, true)}
          />
          <InputClear aria-label="清空场景筛选">
            <I.X size={14} />
          </InputClear>
        </InputGroup>
        <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
          <span>
            {groups.size} 个业务域 · {filtered.length} 个场景
          </span>
          {canWrite && (
            <Button
              size="xs"
              variant={p.review ? "secondary" : "ghost"}
              aria-pressed={p.review}
              onClick={() => p.onChange(undefined, p.query, !p.review)}
            >
              <I.ListFilter size={13} />
              需复核 {all.filter((s) => s.state === "review").length}
            </Button>
          )}
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex min-w-0 flex-col gap-5 px-2.5 pt-3 pb-8">
          {[...groups].map(([domain, items]) => (
            <section key={domain}>
              <h2 className="mb-0.5">
                <button
                  type="button"
                  disabled={!domainMap.has(domain)}
                  aria-current={
                    selectedDomain?.path === domain ? "page" : undefined
                  }
                  onClick={() => go(domain)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] font-medium text-[#4A5F7B] hover:bg-[#EDF1F6]",
                    selectedDomain?.path === domain &&
                      "bg-[#E7F0FF] text-[#164CA5]",
                  )}
                >
                  <I.Folder size={15} className="shrink-0" />
                  <span className="truncate">
                    {domainMap.get(domain)?.title ?? "业务域未关联"}
                  </span>
                  <span className="ml-auto shrink-0 text-xs tabular-nums">
                    {domainMap.get(domain)?.state === "draft"
                      ? "草稿"
                      : items.length}
                  </span>
                </button>
              </h2>
              {items.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => go(item.path)}
                  aria-current={item === active ? "page" : undefined}
                  className={cn(
                    "group my-0.5 block w-full min-w-0 cursor-pointer rounded-lg px-2.5 py-3 text-left transition-colors hover:bg-[#EDF1F6] focus-visible:outline-2 focus-visible:outline-primary",
                    item === active &&
                      "bg-[#E7F0FF] hover:bg-[#E7F0FF] @max-[780px]/scenes:bg-transparent",
                  )}
                >
                  <div
                    className={cn(
                      "truncate text-sm font-semibold text-[#213148]",
                      item === active && "text-[#164CA5]",
                    )}
                  >
                    {item.title}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-[#53647A]">
                      {item.owner}
                    </span>
                    <span className="shrink-0">{state[item.state]}</span>
                  </div>
                </button>
              ))}
            </section>
          ))}
          {!groups.size && (
            <div className="flex flex-col items-center gap-3 px-2 py-7 text-center text-[13px] text-muted-foreground">
              {p.review && !term ? "没有待复核的场景" : "没有匹配的场景"}
              <Button
                size="sm"
                variant="outline"
                onClick={() => p.onChange(undefined, "", false, true)}
              >
                查看全部
              </Button>
              {term && request}
            </div>
          )}
          {catalog?.invalid.map((path) => (
            <button
              key={path}
              type="button"
              onClick={() => p.onOpenPage(path)}
              className="cursor-pointer rounded-lg bg-amber-50 p-3 text-left text-xs break-all text-amber-800"
            >
              场景格式有误，打开文档检查
              <br />
              {path}
            </button>
          ))}
        </div>
      </ScrollArea>
      {canWrite && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E1E6EE] px-3 py-3">
          {newDomain}
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新场景"
            disabled={loading}
            onClick={refresh}
          >
            <I.RefreshCw size={15} />
          </Button>
        </div>
      )}
    </aside>
  );

  const back = (
    <Button
      size="sm"
      variant="ghost"
      className="-mb-2 -ml-2 self-start @min-[781px]/scenes:hidden"
      onClick={() => go()}
    >
      <I.ChevronLeft size={15} />
      场景目录
    </Button>
  );

  const domainDetail = selectedDomain && (
    <div
      key={selectedDomain.path}
      className={cn(
        "min-w-0 flex-1 overflow-y-auto",
        !p.page && "@max-[780px]/scenes:hidden",
      )}
    >
      <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-10 py-8 @max-[930px]/scenes:px-6 @max-[780px]/scenes:px-4 @max-[780px]/scenes:pt-3">
        {back}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold wrap-anywhere text-[#142337]">
              {selectedDomain.title}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-[13px] text-[#53647A]">
              业务域 ·{" "}
              {
                {
                  current: "已发布",
                  draft: "草稿",
                  expired: "已到复核期",
                  historical: "已归档",
                }[selectedDomain.state]
              }
              {selectedDomain.owner && <span>{selectedDomain.owner}</span>}
              <button
                type="button"
                className="cursor-pointer text-primary hover:underline"
                onClick={() => p.onOpenPage(selectedDomain.path)}
              >
                查看 OKF 文档
              </button>
            </div>
          </div>
          {canWrite && selectedDomain.state !== "historical" && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!loaded}
                size="sm"
                onClick={() => show("rename")}
              >
                <I.PencilLine size={14} />
                编辑业务域
              </Button>
              {selectedDomain.state === "draft" && (
                <Button
                  disabled={!loaded}
                  size="sm"
                  onClick={() => {
                    show("publish-domain");
                    report("");
                  }}
                >
                  核验并发布业务域
                </Button>
              )}
            </div>
          )}
        </div>
        {pending ? (
          <PageLoading />
        ) : (
          failure ||
          (!loaded ? (
            <PageState title="内容已变化" retry={refresh} />
          ) : (
            <MarkdownView
              markdown={current.markdown}
              compact
              omitLeadingTitle={selectedDomain.title}
              currentPath={selectedDomain.path}
              onNavigateWiki={p.onOpenPage}
            />
          ))
        )}
        {selectedDomain.aliases.length > 0 && (
          <p className="text-[13px] text-muted-foreground">
            常用叫法　{selectedDomain.aliases.join("、")}
          </p>
        )}
        <section>
          <h3 className="border-b border-[#DFE5ED] pb-3 text-base font-semibold text-[#192A40]">
            所属场景
          </h3>
          {all
            .filter((item) => item.domainPath === selectedDomain.path)
            .map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => p.onChange(item.path, "", false)}
                className="flex w-full cursor-pointer flex-wrap items-center gap-3 border-b border-[#E9EDF3] py-4 text-left text-sm font-medium hover:text-primary"
              >
                <I.Route size={16} />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {item.title}
                </span>
                <span className="text-xs font-normal text-[#53647A]">
                  {item.owner}
                </span>
                {state[item.state]}
                <I.ChevronRight size={14} />
              </button>
            ))}
          {!all.some((item) => item.domainPath === selectedDomain.path) && (
            <div className="py-6 text-sm leading-6 text-[#53647A]">
              该业务域还没有场景。
              {canWrite
                ? selectedDomain.state === "draft"
                  ? "先核对业务边界并发布，再添加场景。"
                  : "可从已有业务文档编纂场景，或手动整理核验步骤。"
                : null}
            </div>
          )}
        </section>
      </div>
    </div>
  );

  const detail = active && (
    <div
      key={active.path}
      className={cn(
        "min-w-0 flex-1 overflow-y-auto",
        !p.page && "@max-[780px]/scenes:hidden",
      )}
    >
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-10 py-8 @max-[930px]/scenes:px-6 @max-[780px]/scenes:gap-5 @max-[780px]/scenes:px-4 @max-[780px]/scenes:pt-3">
        {back}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-2xl font-semibold tracking-[-0.02em] wrap-anywhere text-[#142337] @max-[780px]/scenes:text-xl">
              {active.title}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {canWrite &&
                active.proposalId &&
                activeProposal?.candidateBranch &&
                activeProposal.status === "open" && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!busy}
                    onClick={handleRebase}
                  >
                    <I.GitBranch size={14} />
                    {busy === "rebase" ? "变基复核中…" : "变基复核"}
                  </Button>
                )}
              {canWrite && active.proposalId && (
                <Button size="sm" onClick={() => p.onView("review")}>
                  <I.GitPullRequest size={14} />
                  处理待审修订
                </Button>
              )}
              {canWrite &&
                !active.proposalId &&
                active.state !== "historical" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => show("edit")}
                    disabled={!loaded}
                  >
                    <I.PencilLine size={14} />
                    编辑场景
                  </Button>
                )}
              {canWrite && canVerify && active.state !== "ready" && (
                <Button
                  size="sm"
                  disabled={!loaded}
                  onClick={() => {
                    setDate("");
                    report("");
                    show("verify");
                  }}
                >
                  <I.CheckCheck size={15} />
                  {publish ? "核验并发布" : "重新核验"}
                </Button>
              )}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-[#576880]">
            {state[active.state]}
            <button
              type="button"
              className="cursor-pointer wrap-anywhere hover:text-primary hover:underline"
              disabled={!domainMap.has(active.domainPath)}
              onClick={() => p.onChange(active.domainPath, "", false)}
            >
              {active.domain}
            </button>
            {active.research?.environment && (
              <span>{active.research.environment}</span>
            )}
            {active.research?.autoUpdate && (
              <span className="inline-flex items-center gap-1.5">
                <I.RefreshCcw size={13} />
                自动提案
              </span>
            )}
            <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
              <I.UserRound size={14} aria-hidden />
              {active.owner}
            </span>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 text-[#1B5FD6] hover:underline"
              onClick={() => p.onOpenPage(active.path)}
            >
              查看 OKF 文档
              <I.ArrowUpRight aria-hidden size={14} />
            </button>
          </div>
        </div>

        {activeProposal?.candidateBranch && (
          <div className="space-y-2 rounded-lg border border-[#C7DCFF] bg-[#F3F7FF] px-4 py-3 text-xs text-[#1E3A5F]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <I.GitBranch size={14} className="shrink-0 text-[#1B5FD6]" />
                <span className="font-semibold">候选分支隔离提案</span>
                <code className="rounded bg-white px-1.5 py-0.5 text-[11px]">
                  {activeProposal.candidateBranch}
                </code>
                {activeProposal.candidateCommitSha && (
                  <span className="font-mono text-[#475569]">
                    提交 {activeProposal.candidateCommitSha.slice(0, 8)}
                  </span>
                )}
                {activeProposal.candidateBaseSha && (
                  <span className="font-mono text-[#475569]">
                    基线 {activeProposal.candidateBaseSha.slice(0, 8)}
                  </span>
                )}
              </div>
              {activeProposal.reverifiedAt && (
                <Badge variant="success">
                  已复核 ·{" "}
                  {new Date(activeProposal.reverifiedAt).toLocaleString()}
                </Badge>
              )}
            </div>
            {activeProposal.rebasedFromSha && (
              <div className="font-mono text-[11px] text-[#475569]">
                已从基线 {activeProposal.rebasedFromSha.slice(0, 8)}{" "}
                变基到最新主干
              </div>
            )}
            {activeRebase && (
              <div
                className={cn(
                  "rounded-md border px-3 py-2 text-xs",
                  activeRebase.rebased
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-red-200 bg-red-50 text-red-900",
                )}
                aria-live="polite"
              >
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  <span>
                    {activeRebase.rebased
                      ? `变基成功（主干 HEAD ${activeRebase.headSha.slice(0, 8)}）`
                      : "变基失败：存在冲突文件"}
                  </span>
                  <Badge
                    variant={
                      activeRebase.dependenciesCurrent ? "success" : "warning"
                    }
                  >
                    {activeRebase.dependenciesCurrent
                      ? "依赖版本一致"
                      : "存在变动依赖需复核"}
                  </Badge>
                </div>
                {activeRebase.conflictFiles.length > 0 && (
                  <div className="mt-1 font-mono text-[11px] wrap-anywhere">
                    冲突文件：{activeRebase.conflictFiles.join("、")}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {active.state === "review" && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] leading-relaxed text-amber-900"
          >
            <I.AlertCircle size={16} className="mt-0.5 shrink-0" />
            <div>
              <strong>暂不作为现行场景使用</strong>
              <p className="mt-1">
                {active.reasons.map((r) => issue[r]).join("")}
              </p>
            </div>
          </div>
        )}
        {pending ? (
          <PageLoading label="正在加载业务规则" />
        ) : (
          failure ||
          (!loaded ? (
            <PageState title="文档版本已变化" retry={refresh} />
          ) : (
            <div className="min-w-0 text-sm leading-7 text-[#394C62]">
              <MarkdownView
                markdown={scenarioBody(stripFrontmatter(current.markdown))}
                currentPath={active.path}
                compact
                omitLeadingTitle={active.title}
                onNavigateWiki={p.onOpenPage}
              />
              {!!active.aliases.length && (
                <p className="mt-2 text-[13px] wrap-anywhere text-[#5A6B82]">
                  常用叫法　{active.aliases.join("、")}
                </p>
              )}
            </div>
          ))
        )}
        {active.domainState !== "current" &&
          active.domainState !== "pending" && (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-amber-800">
              业务域 · {status[active.domainState]}
              {domainMap.has(active.domainPath) && (
                <Button
                  variant="link"
                  size="xs"
                  onClick={() => p.onChange(active.domainPath)}
                >
                  查看业务域
                </Button>
              )}
              {active.domainState === "changed" && active.baseline && (
                <Button
                  variant="link"
                  size="xs"
                  onClick={() =>
                    compare({ page: active.domainPath, from: active.baseline! })
                  }
                >
                  查看变化
                </Button>
              )}
            </div>
          )}
        {!!active.questions.length && (
          <div className="rounded-lg bg-amber-50 px-4 py-3 text-[13px] leading-relaxed text-amber-950">
            <h3 className="mb-1 font-medium">待确认问题 · 暂不能发布</h3>
            {active.questions.map((q, i) => (
              <p key={i} className="wrap-anywhere">
                {q}
              </p>
            ))}
          </div>
        )}

        {!!active.controls?.length && (
          <section className="space-y-2.5">
            <h3 className="text-base font-semibold text-[#192A40]">
              运行时开关与环境控制
            </h3>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {active.controls.map((ctrl) => (
                <div
                  key={ctrl.id}
                  className="space-y-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="accent">
                      {controlKindLabel[ctrl.kind]}
                    </Badge>
                    <code className="font-mono font-semibold text-[#1E293B]">
                      {ctrl.key}
                    </code>
                    {ctrl.defaultValue !== undefined && (
                      <span className="ml-auto font-mono text-muted-foreground">
                        默认: {ctrl.defaultValue}
                      </span>
                    )}
                  </div>
                  <p className="text-[13px] text-[#334155] wrap-anywhere">
                    {ctrl.condition}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ctrl.environments.map((env) => (
                      <Badge key={env} variant="outline">
                        {env}
                      </Badge>
                    ))}
                    {ctrl.resource && (
                      <span className="font-mono text-[11px] text-muted-foreground wrap-anywhere">
                        {ctrl.resource}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-[#192A40]">
              {activeChains.length > 0 ? "链路与核验步骤" : "核验步骤"}
            </h3>
            {activeChains.length > 0 && (
              <div
                role="tablist"
                aria-label="选择业务链路"
                className="flex flex-wrap items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedChainId === "__all__"}
                  onClick={() =>
                    setChainFilter({
                      scenario: active.path,
                      chainId: "__all__",
                    })
                  }
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    selectedChainId === "__all__"
                      ? "bg-white text-[#0F172A] shadow-xs"
                      : "text-[#64748B] hover:text-[#0F172A]",
                  )}
                >
                  全部步骤 ({active.steps.length})
                </button>
                {activeChains.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedChainId === ch.id}
                    onClick={() =>
                      setChainFilter({ scenario: active.path, chainId: ch.id })
                    }
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                      selectedChainId === ch.id
                        ? "bg-white text-[#1B5FD6] shadow-xs"
                        : "text-[#64748B] hover:text-[#0F172A]",
                    )}
                  >
                    {ch.name}
                    <span className="ml-1 text-[11px] opacity-75">
                      ({ch.steps.length})
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedChain && (
            <div className="mb-3 space-y-2 rounded-lg border border-[#D8E5F8] bg-[#F6F9FE] p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="accent">
                  {chainKindLabel[selectedChain.kind]}
                </Badge>
                <span className="font-semibold text-[#162942]">
                  {selectedChain.name}
                </span>
                <code className="rounded bg-white px-1.5 py-0.5 text-[11px] text-[#334155]">
                  入口: {selectedChain.entry}
                </code>
              </div>
              {selectedChain.condition && (
                <p className="text-[13px] text-[#334155]">
                  触发条件：{selectedChain.condition}
                </p>
              )}
              {!!selectedChain.controlIds?.length && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">受控开关：</span>
                  {selectedChain.controlIds.map((cid) => {
                    const ctrl = controlsById.get(cid);
                    return (
                      <Badge key={cid} variant="outline">
                        {ctrl ? `${ctrl.key} (${cid})` : cid}
                      </Badge>
                    );
                  })}
                </div>
              )}
              {!!selectedChain.branches?.length && (
                <div className="space-y-1 border-t border-[#DCE6F5] pt-2">
                  <span className="font-medium text-[#334155]">分支跳转：</span>
                  {selectedChain.branches.map((br, bi) => {
                    const targetExists = activeChains.some(
                      (c) => c.id === br.targetChainId,
                    );
                    return (
                      <div
                        key={bi}
                        className="flex flex-wrap items-center gap-1.5 text-[#394B60]"
                      >
                        <span>当「{br.condition}」→</span>
                        {targetExists ? (
                          <button
                            type="button"
                            className="cursor-pointer font-medium text-primary hover:underline"
                            onClick={() =>
                              setChainFilter({
                                scenario: active.path,
                                chainId: br.targetChainId,
                              })
                            }
                          >
                            {activeChains.find((c) => c.id === br.targetChainId)
                              ?.name ?? br.targetChainId}
                          </button>
                        ) : (
                          <code>{br.targetChainId}</code>
                        )}
                        {br.rationale && (
                          <span className="text-muted-foreground">
                            （{br.rationale}）
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <ol className="border-t border-[#DFE5ED]">
            {displayedSteps.map((s, i) => {
              const warning = s.state !== "current" && s.state !== "pending";
              const isCrossKb = !!s.refKbId && s.refKbId !== kb.id;
              return (
                <li
                  key={i}
                  className="flex items-start gap-3 border-b border-[#E9EDF3] py-4"
                >
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[#EFF3F8] text-xs font-semibold text-[#415675]">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <h4 className="text-[15px] leading-6 font-medium wrap-anywhere text-[#22344A]">
                        {s.action}
                      </h4>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 text-xs",
                          warning
                            ? "font-medium text-amber-800"
                            : "text-[#617187]",
                        )}
                      >
                        {s.state === "current" ? (
                          <I.Check size={13} className="text-emerald-700" />
                        ) : warning ? (
                          <I.AlertCircle size={13} />
                        ) : null}
                        {status[s.state]}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                      {!isCrossKb && s.title ? (
                        <button
                          type="button"
                          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] break-all text-[#1B5FD6] hover:underline"
                          onClick={() =>
                            s.refKind === "scenario"
                              ? p.onChange(s.page, "", false)
                              : p.onOpenPage(
                                  s.page,
                                  undefined,
                                  s.state === "drift",
                                )
                          }
                        >
                          {s.refKind === "scenario" ? (
                            <I.Route size={14} className="shrink-0" />
                          ) : (
                            <I.FileText size={14} className="shrink-0" />
                          )}
                          {s.title}
                          <I.ArrowUpRight size={13} className="shrink-0" />
                        </button>
                      ) : (
                        <span className="text-xs break-all text-muted-foreground">
                          {s.title ? `${s.title} (${s.page})` : s.page}
                        </span>
                      )}
                      {!isCrossKb &&
                        s.state === "changed" &&
                        active.baseline && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() =>
                              compare({ page: s.page, from: active.baseline! })
                            }
                          >
                            <I.GitCompare size={13} />
                            查看变化
                          </Button>
                        )}
                    </div>
                    {(s.kind ||
                      s.symbol ||
                      s.when ||
                      (s.refKind && s.refKind !== "page") ||
                      s.direction ||
                      isCrossKb ||
                      (!selectedChain && s.chainId)) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs leading-5 wrap-anywhere text-[#53647A]">
                        {s.refKind && s.refKind !== "page" && (
                          <Badge variant="accent">
                            {stepRefKindLabel[s.refKind]}
                          </Badge>
                        )}
                        {s.direction && (
                          <Badge variant="secondary">
                            {stepDirectionLabel[s.direction]}
                          </Badge>
                        )}
                        {isCrossKb && s.refKbId && (
                          <Badge variant="outline">
                            跨库: {kbNameMap.get(s.refKbId) ?? s.refKbId}
                          </Badge>
                        )}
                        {!selectedChain && s.chainId && (
                          <Badge variant="outline">链路: {s.chainId}</Badge>
                        )}
                        {s.kind && <span>{kindLabel[s.kind]}</span>}
                        {s.symbol && <code>{s.symbol}</code>}
                        {s.when && <span>仅当 {s.when}</span>}
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {!!active.sharedDependencies?.length && (
          <section className="space-y-2">
            <h3 className="border-b border-[#DFE5ED] pb-2.5 text-base font-semibold text-[#192A40]">
              跨场景与共享能力依赖
            </h3>
            <div className="divide-y divide-[#E9EDF3]">
              {active.sharedDependencies.map((dep) => {
                const isCrossKb = !!dep.kbId && dep.kbId !== kb.id;
                return (
                  <div
                    key={dep.id}
                    className="flex flex-wrap items-start justify-between gap-2 py-3 text-[13px]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="accent">
                          {sharedRefKindLabel[dep.kind]}
                        </Badge>
                        {!isCrossKb ? (
                          <button
                            type="button"
                            className="cursor-pointer font-medium text-[#1B5FD6] hover:underline"
                            onClick={() =>
                              dep.kind === "scenario"
                                ? p.onChange(dep.page, "", false)
                                : p.onOpenPage(dep.page)
                            }
                          >
                            {dep.title ?? dep.page}
                          </button>
                        ) : (
                          <span className="font-medium text-[#22344A]">
                            {dep.title ?? dep.page}
                          </span>
                        )}
                        {isCrossKb && dep.kbId && (
                          <Badge variant="outline">
                            跨库: {kbNameMap.get(dep.kbId) ?? dep.kbId}
                          </Badge>
                        )}
                        {dep.chainId && (
                          <Badge variant="outline">链路: {dep.chainId}</Badge>
                        )}
                      </div>
                      <p className="text-xs text-[#53647A] wrap-anywhere">
                        {dep.role} ·{" "}
                        <span className="font-mono">{dep.page}</span>
                      </p>
                    </div>
                    <Badge variant={hydrationBadgeVariant[dep.state]}>
                      {hydrationStateLabel[dep.state]}
                    </Badge>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {!!active.claimBindings?.length && (
          <section className="space-y-2">
            <h3 className="border-b border-[#DFE5ED] pb-2.5 text-base font-semibold text-[#192A40]">
              逐断言依据绑定
            </h3>
            <div className="divide-y divide-[#E9EDF3]">
              {active.claimBindings.map((binding) => {
                const readable = active.evidence.some(
                  (ev) =>
                    ev.resource === binding.resource && !!ev.currentVersion,
                );
                return (
                  <div
                    key={binding.id}
                    className="flex flex-wrap items-start justify-between gap-2 py-3 text-[13px]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-xs text-muted-foreground">
                          {binding.id}
                        </span>
                        <span className="font-medium text-[#22344A] wrap-anywhere">
                          {binding.statement}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground wrap-anywhere">
                        <code className="font-mono">{binding.resource}</code>
                        {binding.chainId && (
                          <Badge variant="outline">
                            链路: {binding.chainId}
                          </Badge>
                        )}
                        {binding.environment && (
                          <Badge variant="outline">{binding.environment}</Badge>
                        )}
                        {binding.revision && (
                          <span className="font-mono">
                            基线 {binding.revision.slice(0, 10)}
                          </span>
                        )}
                        {binding.currentRevision &&
                          binding.currentRevision !== binding.revision && (
                            <span className="font-mono text-amber-800">
                              → 当前 {binding.currentRevision.slice(0, 10)}
                            </span>
                          )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge variant={hydrationBadgeVariant[binding.state]}>
                        {hydrationStateLabel[binding.state]}
                      </Badge>
                      {readable && (
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            read({
                              page: active.path,
                              resource: binding.resource,
                            })
                          }
                        >
                          查看原文
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {!!active.repoBaselines?.length && (
          <section className="space-y-2">
            <h3 className="border-b border-[#DFE5ED] pb-2.5 text-base font-semibold text-[#192A40]">
              多仓库基线快照
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {active.repoBaselines.map((baseline, idx) => (
                <div
                  key={idx}
                  className="space-y-1 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2.5 text-xs"
                >
                  <div className="font-mono font-semibold text-[#1E293B] wrap-anywhere">
                    {baseline.repository}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#53647A]">
                    {baseline.branch && <span>分支: {baseline.branch}</span>}
                    <span>Commit: {baseline.commitSha.slice(0, 12)}</span>
                    {baseline.environment && (
                      <Badge variant="outline">{baseline.environment}</Badge>
                    )}
                    {baseline.configUnit && (
                      <Badge variant="secondary">{baseline.configUnit}</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {!!active.evidence.length && (
          <section>
            <h3 className="border-b border-[#DFE5ED] pb-3 text-base font-semibold text-[#192A40]">
              原始依据
            </h3>
            {active.evidence.map((entry, i) => (
              <div
                key={i}
                className="flex flex-wrap items-center gap-2 border-b border-[#E9EDF3] py-3 text-[13px]"
              >
                <div className="min-w-0 flex-1 basis-48">
                  <div className="font-medium wrap-anywhere text-[#22344A]">
                    {entry.title ?? entry.resource}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs wrap-anywhere text-muted-foreground">
                    <span>{evidenceOrigin(entry.resource)}</span>
                    {entry.title && <span>{entry.resource}</span>}
                    {entry.state === "changed" && (
                      <span title={entry.version}>
                        版本 {(entry.revision ?? entry.version)?.slice(0, 12)} →
                      </span>
                    )}
                    {entry.currentVersion && (
                      <span
                        title={entry.currentRevision ?? entry.currentVersion}
                      >
                        版本{" "}
                        {(entry.currentRevision ?? entry.currentVersion).slice(
                          0,
                          12,
                        )}
                      </span>
                    )}
                  </div>
                </div>
                <span
                  className={cn(
                    "text-xs",
                    ["changed", "missing", "unlinked"].includes(entry.state)
                      ? "text-amber-800"
                      : "text-[#53647A]",
                  )}
                >
                  {sourceLabels[entry.state]}
                </span>
                {entry.currentVersion && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      read({ page: active.path, resource: entry.resource })
                    }
                  >
                    查看原文
                  </Button>
                )}
              </div>
            ))}
          </section>
        )}
        {active.evidence.some((entry) => entry.state === "unlinked") && (
          <p className="text-[13px] leading-6 text-amber-800">
            有来源尚未接入，当前只能核对文档版本。严格核验检索会排除这些场景。
            {canWrite && (
              <Button size="xs" variant="link" onClick={() => p.onView("sync")}>
                管理同步连接
              </Button>
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-5">
          <span className="text-[13px] text-muted-foreground">
            {active.state === "ready"
              ? "用本地智能体按步骤查阅"
              : "本场景不在现行检索范围内"}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                copy(
                  `okfkb context --kb ${kb.id} --scenario ${shellArg(active.path)}${selectedChain ? ` --chain ${shellArg(selectedChain.id)}` : ""}${active.research?.environment ? ` --environment ${shellArg(active.research.environment)}` : ""}${active.state === "ready" ? " --trust current" : ""}`,
                )
              }
            >
              <I.Terminal size={14} />
              复制 CLI 命令
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                copy(
                  JSON.stringify(
                    {
                      name: "kb_context",
                      arguments: {
                        kbId: kb.id,
                        scenario: active.path,
                        ...(selectedChain ? { chain: selectedChain.id } : {}),
                        ...(active.research?.environment
                          ? { environment: active.research.environment }
                          : {}),
                        includeShared: true,
                        trust: active.state === "ready" ? "current" : "all",
                      },
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              <I.Copy size={14} />
              复制 MCP 调用
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <PageShell>
      <PageHeader
        title="业务场景"
        icon={<I.Route size={17} />}
        actions={
          canWrite && !!(domains.length || all.length) ? (
            <>
              {!!all.length && (
                <Button
                  aria-label="全量自查"
                  size="sm"
                  variant="outline"
                  onClick={() => show("audit")}
                >
                  <I.ShieldAlert size={15} />
                  <span className="@max-[490px]/navigation:hidden">
                    全量自查
                  </span>
                  <span className="hidden @max-[490px]/navigation:inline">
                    自查
                  </span>
                </Button>
              )}
              {!!all.length && (
                <Button
                  aria-label="变更影响"
                  size="sm"
                  variant="outline"
                  onClick={() => show("impact")}
                >
                  <I.GitCompare size={15} />
                  <span className="@max-[490px]/navigation:hidden">
                    变更影响
                  </span>
                  <span className="hidden @max-[490px]/navigation:inline">
                    影响
                  </span>
                </Button>
              )}
              {!!all.length && (
                <Button
                  aria-label="任务评测"
                  size="sm"
                  variant="outline"
                  onClick={() => show("eval")}
                >
                  <I.ListChecks size={15} />
                  <span className="@max-[490px]/navigation:hidden">
                    任务评测
                  </span>
                  <span className="hidden @max-[490px]/navigation:inline">
                    评测
                  </span>
                </Button>
              )}
              {!!domains.length && create}
            </>
          ) : undefined
        }
      />
      {loading ? (
        <PageLoading />
      ) : (
        failed ||
        (!all.length && !domains.length && !catalog?.invalid.length ? (
          <PageState
            title={canWrite ? "先划分业务域" : "还没有业务场景"}
            icon={<I.Route size={20} />}
            description={
              canWrite
                ? "先写清业务范围和负责团队，再从已有文档编纂场景。"
                : "可以先查阅 OKF 文档，或向维护者提交需要补充的业务流程。"
            }
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => p.onView("wiki")}
            >
              查阅文档
            </Button>
            {canWrite ? newDomain : request}
          </PageState>
        ) : (
          <div className="@container/scenes flex min-h-0 min-w-0 flex-1">
            <div className="grid min-h-0 w-full min-w-0 grid-cols-[268px_minmax(0,1fr)] @max-[780px]/scenes:grid-cols-1">
              {index}
              {detail || domainDetail || (
                <PageState
                  className="@max-[780px]/scenes:hidden"
                  title={
                    p.page
                      ? "这个场景已移除或不在当前筛选范围"
                      : "没有可显示的场景"
                  }
                  description="调整筛选条件或从左侧重新选择。"
                />
              )}
            </div>
          </div>
        ))
      )}
      {diff && (
        <VersionDialog {...ctx} {...diff} close={() => compare(undefined)} />
      )}
      {evidence && (
        <EvidenceDialog {...ctx} {...evidence} close={() => read(undefined)} />
      )}
      {(panel === "domain" || (panel === "rename" && loaded)) && (
        <DomainEditor
          {...editing}
          initial={panel === "rename" ? selectedDomain : undefined}
          body={
            panel === "rename" && current
              ? stripFrontmatter(current.markdown).trim()
              : ""
          }
        />
      )}
      {panel === "publish-domain" && selectedDomain && (
        <Q.Modal
          open
          busy={!!busy}
          title="发布业务域"
          desc={`确认「${selectedDomain.title}」的业务边界与维护人。发布后，场景可以引用这版业务域。`}
          closeLabel="关闭发布"
          onClose={onClose}
        >
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() =>
                void run(
                  "domain",
                  async () => {
                    await api.verifyPage(config, kb.id, {
                      page: selectedDomain.path,
                      publish: true,
                      expectedVersionHash: selectedDomain.versionHash,
                    });
                    p.onNotify("业务域已发布", "success");
                    await change(selectedDomain.path);
                  },
                  "业务域发布失败",
                )
              }
            >
              确认发布
            </Button>
          </div>
        </Q.Modal>
      )}
      {(panel === "new" || (panel === "edit" && loaded)) && (
        <ScenarioEditor
          {...editing}
          workspaceId={kb.workspaceId}
          domains={domains}
          domain={selectedDomain?.path ?? active?.domainPath}
          initial={panel === "edit" ? active : undefined}
          body={
            panel === "edit" && current
              ? scenarioBody(stripFrontmatter(current.markdown))
              : ""
          }
          onDocuments={() => {
            show(null);
            p.onView("wiki");
          }}
        />
      )}
      {panel === "impact" && (
        <ImpactDialog
          {...ctx}
          reports={all}
          close={onClose}
          onScene={(path) => {
            onClose();
            p.onChange(path);
          }}
          onPage={(path) => {
            onClose();
            p.onOpenPage(path);
          }}
        />
      )}
      {panel === "audit" && (
        <AuditDialog
          {...ctx}
          close={onClose}
          onScene={(path) => {
            onClose();
            p.onChange(path);
          }}
          onReview={() => {
            onClose();
            p.onView("review");
          }}
          onChanged={async () => {
            await p.onUpdated();
            refresh();
          }}
          onNotify={p.onNotify}
        />
      )}
      {panel === "eval" && (
        <ScenarioEvaluationDialog
          {...ctx}
          catalog={all}
          initial={active?.path}
          onClose={() => show(null)}
          onView={(path) => {
            show(null);
            p.onChange(path);
          }}
        />
      )}
      {panel === "verify" && active && (
        <Q.Modal
          open
          busy={!!busy}
          title={publish ? "核验并发布场景" : "重新核验场景"}
          desc="确认已逐项核对业务规则与关联文档。系统将记录你的身份和本次核验的文档版本。"
          closeLabel="关闭核验"
          onClose={() => show(null)}
        >
          <p className="text-sm font-medium wrap-anywhere">
            {active.title} · {active.steps.length} 个步骤
          </p>
          <label className="flex flex-col gap-1 text-[13px]">
            下次复核日期{!active.reasons.includes("expired") && "（选填）"}
            <Input
              type="date"
              aria-label="下次复核日期"
              value={date}
              onValueChange={setDate}
            />
          </label>
          {error && (
            <p role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => show(null)}
              disabled={!!busy}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={!!busy || (!date && active.reasons.includes("expired"))}
              onClick={() =>
                void run(
                  "verify",
                  async () => {
                    await api.verifyPage(config, kb.id, {
                      page: active.path,
                      publish: publish || undefined,
                      expectedVersionHash: active.versionHash,
                      expectedDependencies: scenarioVersions(active),
                      staleAfter: date || undefined,
                    });
                    p.onNotify(
                      publish ? "已核验并发布场景" : "场景核验已更新",
                      "success",
                    );
                    await change(active.path);
                  },
                  "核验失败，请重新检查当前版本",
                )
              }
            >
              {busy ? "正在核验…" : publish ? "确认发布" : "确认核验"}
            </Button>
          </div>
        </Q.Modal>
      )}
    </PageShell>
  );
}
