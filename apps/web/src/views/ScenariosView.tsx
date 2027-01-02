import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as I from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as api from "@/api";
import {
  invalidateQueryFamily,
  isTerminalAccessError,
  kbBusinessGraphQuery,
  kbProposalQuery,
  kbScenarioEvidenceQuery,
  kbScenariosQuery,
  pageContentQuery,
  pageDiffQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
  workspaceKbsQuery,
} from "@/lib/queries";
import type * as T from "@/types";
import type { KbSubView } from "@/lib/router";
import { usePermissions } from "@/lib/auth-context";
import { useShell } from "@/lib/shell-context";
import { cn, middleTruncate } from "@/lib/utils";
import { evidenceOrigin, stripFrontmatter } from "@/utils/markdown";
import { shellArg } from "@/utils/cli";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  LocalMiniGraph,
  type MiniGraphNeighbor,
} from "@/components/LocalMiniGraph";
import {
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MarkdownView } from "@/components/MarkdownView";
import * as Q from "@/components/quality/QualitySectionShell";
import { matchScenarioText, scenarioBody } from "@okf-kb/shared";
import { normalizeWikiPath } from "@okf-kb/shared/markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";

const STALE_CONFIRM_WARNING =
  "内容或依赖已更新，请关闭并重新审阅最新内容后再确认发布";

const SURFACE_CARD_CLS =
  "overflow-hidden rounded-[12px] border border-border-subtle bg-surface";

type ReviewedScenarioSnapshot = {
  path: string;
  title: string;
  versionHash: string;
  dependencyHashes: Record<string, string>;
  dependencySignature: string;
};

type ConfirmPanelState =
  | {
      kind: "verify";
      path: string;
      title: string;
      versionHash: string;
      publish: boolean;
      expired: boolean;
      stepCount: number;
      dependencyHashes: Record<string, string>;
      dependencySignature: string;
      kbScope: string;
    }
  | {
      kind: "publish-domain";
      path: string;
      title: string;
      versionHash: string;
      scenarios: ReviewedScenarioSnapshot[];
      kbScope: string;
    };

const scenarioDependencySignature = (r: T.ScenarioReport) =>
  JSON.stringify({
    state: r.state,
    proposalId: r.proposalId ?? "",
    domainPath: r.domainPath,
    domainState: r.domainState,
    domainVersion: r.domainVersion ?? "",
    currentDomainVersion: r.currentDomainVersion ?? "",
    reasons: r.reasons,
    questions: r.questions,
    steps: r.steps.map((s) => [
      s.refKbId ?? "",
      s.page,
      s.version ?? "",
      s.currentVersion ?? "",
      s.state,
    ]),
    chains: (r.chains ?? []).map((c) => [
      c.id,
      c.steps.map((s) => [
        s.refKbId ?? "",
        s.page,
        s.version ?? "",
        s.currentVersion ?? "",
        s.state,
      ]),
    ]),
    sharedDependencies: (r.sharedDependencies ?? []).map((d) => [
      d.id,
      d.kbId ?? "",
      d.page,
      d.version ?? "",
      d.currentVersion ?? "",
      d.state,
    ]),
    claimBindings: (r.claimBindings ?? []).map((b) => [
      b.id,
      b.resource,
      b.version ?? "",
      b.revision ?? "",
      b.currentVersion ?? "",
      b.currentRevision ?? "",
      b.state,
    ]),
    evidence: r.evidence.map((e) => [
      e.resource,
      e.version ?? "",
      e.revision ?? "",
      e.currentVersion ?? "",
      e.currentRevision ?? "",
      e.state,
    ]),
    repoBaselines: (r.repoBaselines ?? []).map((b) => [
      b.repository,
      b.branch ?? "",
      b.commitSha,
      b.environment ?? "",
      b.configUnit ?? "",
    ]),
  });

const collectReviewedDependencyHashes = (r: T.ScenarioReport) => {
  const hashes: Record<string, string> = {};
  const addPageDep = (page: string, version?: string, targetKbId?: string) => {
    if (!version) return;
    const depKey =
      targetKbId && targetKbId !== r.kbId ? `${targetKbId}:${page}` : page;
    hashes[depKey] = version;
  };
  const sourceKey = (resource: string) =>
    resource.replace(/#.*$/u, "").replace(/^\/(?=raw\/)/u, "");
  addPageDep(r.domainPath, r.currentDomainVersion);
  r.steps.forEach((step) =>
    addPageDep(step.page, step.currentVersion, step.refKbId),
  );
  (r.chains ?? []).forEach((chain) =>
    chain.steps.forEach((step) =>
      addPageDep(step.page, step.currentVersion, step.refKbId),
    ),
  );
  (r.sharedDependencies ?? []).forEach((dep) =>
    addPageDep(dep.page, dep.currentVersion, dep.kbId),
  );
  (r.claimBindings ?? []).forEach((binding) => {
    if (!binding.currentVersion) return;
    hashes[sourceKey(binding.resource)] = binding.currentVersion;
  });
  r.evidence.forEach((ev) => {
    if (!ev.currentVersion) return;
    hashes[sourceKey(ev.resource)] = ev.currentVersion;
  });
  return hashes;
};

const dependencyHashesEqual = (
  a: Record<string, string>,
  b: Record<string, string>,
) => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
};

const captureScenarioSnapshot = (
  r: T.ScenarioReport,
): ReviewedScenarioSnapshot => ({
  path: r.path,
  title: r.title,
  versionHash: r.versionHash,
  dependencyHashes: collectReviewedDependencyHashes(r),
  dependencySignature: scenarioDependencySignature(r),
});

const scenarioMatchesSnapshot = (
  live: T.ScenarioReport | undefined,
  snapshot: ReviewedScenarioSnapshot,
) =>
  live !== undefined &&
  live.path === snapshot.path &&
  live.title === snapshot.title &&
  live.versionHash === snapshot.versionHash &&
  scenarioDependencySignature(live) === snapshot.dependencySignature &&
  dependencyHashesEqual(
    collectReviewedDependencyHashes(live),
    snapshot.dependencyHashes,
  );

const isAccessDeniedError = (error: unknown): error is api.ApiClientError =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

const displayExcerpt = (text: string) =>
  text.startsWith("<untrusted-snippet ")
    ? text
        .replace(/^<untrusted-snippet [^>]*>|<\/untrusted-snippet>$/gu, "")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&")
    : text;

const kindLabel: Record<T.ScenarioStepInput["kind"] & string, string> = {
  rule: "业务规则",
  api: "接口",
  event: "消息事件",
  config: "配置与实验",
  data: "数据表",
  implementation: "代码实现",
  exception: "异常与补偿",
};

const chainKindLabel: Record<T.ScenarioChainKind, string> = {
  sync: "同步主链",
  async: "异步链路",
  branch: "条件分支",
  compensation: "异常补偿",
  fallback: "降级兜底",
};

const controlKindLabel: Record<T.ScenarioControlKind, string> = {
  feature_flag: "功能开关",
  gray_release: "灰度发布",
  env: "环境变量",
  config: "配置项",
  compat: "兼容策略",
};

const stepRefKindLabel: Record<T.StepRefKind, string> = {
  page: "知识文档",
  scenario: "业务场景",
  shared_capability: "共享能力",
};

const stepDirectionLabel: Record<T.StepDirection, string> = {
  calls: "调用",
  publishes: "发布事件",
  consumes: "消费事件",
  reads: "读取",
  writes: "写入",
  compensates: "补偿",
  gated_by: "受控于",
};

const sharedRefKindLabel: Record<T.ScenarioSharedRefKind, string> = {
  scenario: "业务场景",
  shared_capability: "共享能力",
};

const hydrationStateLabel: Record<T.ScenarioHydrationState, string> = {
  confirmed: "已确认",
  unconfirmed: "待确认",
  changed: "已变化",
  missing: "依据缺失",
};

const pill = (dot: string, text: string, cls: string) => (
  <span
    className={cn(
      "inline-flex items-center gap-1.5 text-[12px] font-medium tabular-nums whitespace-nowrap",
      cls,
    )}
  >
    <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden />
    {text}
  </span>
);

const state = {
  ready: pill("bg-ok-dot", "已核验", "text-ok"),
  review: pill("bg-warn-dot", "需复核", "text-warn"),
  draft: pill("bg-muted-foreground/65", "草稿", "text-muted-foreground"),
  historical: pill("bg-muted-foreground/65", "已归档", "text-muted-foreground"),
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

const bizNodeKindLabel: Record<T.BusinessNodeKind, string> = {
  domain: "业务域",
  scenario: "业务场景",
  shared_capability: "共享能力",
  page: "知识文档",
  symbol: "代码标识",
  event: "消息事件",
  config_flag: "配置/开关",
  repo: "代码仓库",
};

function RefreshWarning(p: {
  label: string;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn",
        p.className,
      )}
    >
      <span className="min-w-0 truncate">{p.label}</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="h-6 shrink-0 bg-surface px-2"
        onClick={p.onRetry}
      >
        重试
      </Button>
    </div>
  );
}

function VersionDialog(p: {
  config: T.ApiConfig;
  kbId: string;
  page: string;
  from: string;
  onAccessDenied?: () => void;
  close: () => void;
}) {
  const queryClient = useQueryClient();
  const to = "HEAD";
  const enabled = Boolean(p.page && p.from && to);
  const diffQuery = useQuery({
    ...pageDiffQuery(p.config, p.kbId, p.page, p.from, to),
    enabled,
  });
  const accessDenied =
    enabled && !diffQuery.isFetching && isAccessDeniedError(diffQuery.error);
  const accessDeniedSig = accessDenied
    ? `${p.page}:${p.from}:${to}:${diffQuery.errorUpdatedAt}:${diffQuery.errorUpdateCount}`
    : "";
  const lastDeniedSigRef = useRef("");
  const onAccessDeniedRef = useRef(p.onAccessDenied);
  onAccessDeniedRef.current = p.onAccessDenied;
  useEffect(() => {
    if (!accessDeniedSig || accessDeniedSig === lastDeniedSigRef.current)
      return;
    lastDeniedSigRef.current = accessDeniedSig;
    onAccessDeniedRef.current?.();
  }, [accessDeniedSig]);
  const terminalError =
    enabled && diffQuery.isError && isTerminalAccessError(diffQuery.error);
  useEffect(() => {
    if (!enabled || !terminalError || isAccessDeniedError(diffQuery.error))
      return;
    purgeQueryData(
      queryClient,
      qk.pageDiff(p.config, p.kbId, p.page, p.from, to),
    );
  }, [
    enabled,
    terminalError,
    diffQuery.error,
    diffQuery.errorUpdatedAt,
    queryClient,
    p.config,
    p.kbId,
    p.page,
    p.from,
    to,
  ]);
  const diff = enabled && !terminalError ? (diffQuery.data ?? null) : null;
  const loading =
    enabled &&
    !terminalError &&
    (diffQuery.isPending || (!diff && diffQuery.isFetching));
  const retry = () => void diffQuery.refetch();
  const error =
    enabled && diffQuery.isError && (!diff || terminalError) ? (
      <PageState
        className="border-b border-border py-6"
        title="无法读取原先的版本记录。若文档已移动，请从版本历史核对。"
        retry={retry}
      />
    ) : null;
  const refreshWarning =
    enabled && diffQuery.isError && Boolean(diff) && !terminalError;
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
            {refreshWarning && (
              <RefreshWarning
                label="版本差异刷新失败，当前保留上次内容"
                onRetry={retry}
              />
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
              <span>
                上次核验 <code>{p.from.slice(0, 8)}</code> 至当前版本
              </span>
              <span className="text-ok">新增 {diff.additions} 行</span>
              <span className="text-err">删除 {diff.deletions} 行</span>
            </div>
            <Q.DiffView
              lines={
                Q.parseDiff(
                  diff.unifiedDiff.match(/^@@ [\s\S]*/mu)?.[0] ?? "",
                )[0]
              }
              keyPrefix={p.page}
              lineNums
              cls="max-h-[56vh] border border-border rounded-[8px]"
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
  onAccessDenied?: () => void;
  close: () => void;
}) {
  const [start, setStart] = useState<number>();
  const queryClient = useQueryClient();
  const enabled = Boolean(p.page && p.resource);
  const evidenceParams =
    start !== undefined
      ? { scenario: p.page, resource: p.resource, startLine: start }
      : { scenario: p.page, resource: p.resource };
  const evidenceQuery = useQuery({
    ...kbScenarioEvidenceQuery(p.config, p.kbId, evidenceParams),
    enabled,
  });
  const accessDenied =
    enabled &&
    !evidenceQuery.isFetching &&
    isAccessDeniedError(evidenceQuery.error);
  const accessDeniedSig = accessDenied
    ? `${p.page}:${p.resource}:${start ?? 1}:${evidenceQuery.errorUpdatedAt}:${evidenceQuery.errorUpdateCount}`
    : "";
  const lastDeniedSigRef = useRef("");
  const onAccessDeniedRef = useRef(p.onAccessDenied);
  onAccessDeniedRef.current = p.onAccessDenied;
  useEffect(() => {
    if (!accessDeniedSig || accessDeniedSig === lastDeniedSigRef.current)
      return;
    lastDeniedSigRef.current = accessDeniedSig;
    onAccessDeniedRef.current?.();
  }, [accessDeniedSig]);
  const terminalError =
    enabled &&
    evidenceQuery.isError &&
    isTerminalAccessError(evidenceQuery.error);
  useEffect(() => {
    if (!enabled || !terminalError || isAccessDeniedError(evidenceQuery.error))
      return;
    purgeQueryData(
      queryClient,
      qk.kbScenarioEvidence(
        p.config,
        p.kbId,
        start !== undefined
          ? { scenario: p.page, resource: p.resource, startLine: start }
          : { scenario: p.page, resource: p.resource },
      ),
    );
  }, [
    enabled,
    terminalError,
    evidenceQuery.error,
    evidenceQuery.errorUpdatedAt,
    queryClient,
    p.config,
    p.kbId,
    p.page,
    p.resource,
    start,
  ]);
  const entry = enabled && !terminalError ? (evidenceQuery.data ?? null) : null;
  const loading =
    enabled &&
    !terminalError &&
    (evidenceQuery.isPending || (!entry && evidenceQuery.isFetching));
  const retry = () => void evidenceQuery.refetch();
  const error =
    enabled && evidenceQuery.isError && (!entry || terminalError) ? (
      <PageState
        className="border-b border-border py-6"
        title="读取失败。请确认原始资料仍然存在。"
        retry={retry}
      />
    ) : null;
  const refreshWarning =
    enabled && evidenceQuery.isError && Boolean(entry) && !terminalError;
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
            {refreshWarning && (
              <RefreshWarning
                label="原始依据刷新失败，当前保留上次内容"
                onRetry={retry}
              />
            )}
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px] text-muted-foreground">
              <span>原始资料 · 未经核验</span>
              <span>
                第 {entry.startLine}–{entry.endLine} 行，共 {entry.totalLines}{" "}
                行
              </span>
            </div>
            <pre className="max-h-[50vh] overflow-auto rounded-[8px] border border-border bg-surface-subtle p-4 font-mono text-[13px] leading-6 text-foreground whitespace-pre-wrap wrap-anywhere">
              {displayExcerpt(entry.text)
                .split("\n")
                .map((line, index) => (
                  <span className="flex" key={entry.startLine + index}>
                    <span
                      aria-hidden="true"
                      className="mr-3 w-9 shrink-0 border-r border-border pr-2 text-right text-muted-foreground tabular-nums select-none"
                    >
                      {entry.startLine + index}
                    </span>
                    <span className="min-w-0">{line}</span>
                  </span>
                ))}
            </pre>
            <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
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
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onChange: (
    page?: string,
    query?: string,
    review?: boolean,
    replace?: boolean,
  ) => void;
  onOpenPage: (path: string, section?: string, prov?: boolean) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    pagePath: string,
    section?: string,
  ) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  onOpenAudit?: (auditId?: string) => void;
  onOpenProposal?: (proposalId: string) => void;
  onOpenEvals?: (params?: {
    evalTab?: "routing" | "benchmark";
    runId?: string;
    taskId?: string;
    arm?: string;
  }) => void;
  onOpenLedgers?: (scenarioPath?: string) => void;
  onOpenBusinessGraph?: (params?: {
    root?: string;
    scope?: "kb" | "workspace";
    depth?: number;
  }) => void;
  onOpenGraphImpact?: (params?: {
    scope?: "kb" | "workspace";
    target?: string;
    targetKind?: string;
    direction?: "reverse" | "forward" | "both";
    impactDepth?: number;
  }) => void;
  onView: (view: KbSubView) => void;
  onRequested: () => void;
  onUpdated: () => Promise<void>;
  onNotify: Q.NotifyFn;
}) {
  const {
    config,
    kb,
    canWrite,
    kbAccessDenied,
    onKbAccessDenied,
    onRetryKbAccess,
  } = p;
  const { hasPermission } = usePermissions(kb.workspaceId);
  const { setAskPageContext } = useShell();
  const canReadSync = hasPermission("sync:read");
  const [panel, show] = useState<ConfirmPanelState | null>(null);
  const lastPublishPanelRef = useRef<Extract<
    ConfirmPanelState,
    { kind: "publish-domain" }
  > | null>(null);
  const lastVerifyPanelRef = useRef<Extract<
    ConfirmPanelState,
    { kind: "verify" }
  > | null>(null);
  if (panel?.kind === "publish-domain") lastPublishPanelRef.current = panel;
  if (panel?.kind === "verify") lastVerifyPanelRef.current = panel;
  const publishPanel =
    panel?.kind === "publish-domain" ? panel : lastPublishPanelRef.current;
  const verifyPanel =
    panel?.kind === "verify" ? panel : lastVerifyPanelRef.current;
  const [diff, compare] = useState<{ page: string; from: string }>();
  const [evidence, read] = useState<{ page: string; resource: string }>();
  const [chainFilter, setChainFilter] = useState<{
    scenario: string;
    chainId: string;
  }>({ scenario: "", chainId: "__all__" });
  const [date, setDate] = useState("");
  const [error, report] = useState("");
  const [busy, run] = Q.useBusy(report);
  const queryClient = useQueryClient();
  const kbDenied = Boolean(kbAccessDenied);
  const [localAccessDenied, setLocalAccessDenied] = useState(false);
  const lastCatalogDeniedSigRef = useRef("");
  const lastContentDeniedSigRef = useRef("");
  const lastProposalDeniedSigRef = useRef("");
  const lastMiniGraphDeniedSigRef = useRef("");
  const prevKbDeniedRef = useRef(kbDenied);
  const kbScope = `${api.getApiConnectionScope(config)}:${kb.id}`;
  const prevSelectedVersionRef = useRef<{
    scope: string;
    path: string;
    versionHash: string;
  } | null>(null);
  const ctx = { config, kbId: kb.id };
  const catalogEnabled = !kbDenied && !localAccessDenied;
  const catalogQuery = useQuery({
    ...kbScenariosQuery(config, kb.id),
    enabled: catalogEnabled,
  });
  const catalogAccessDenied =
    catalogEnabled &&
    !catalogQuery.isFetching &&
    isAccessDeniedError(catalogQuery.error);
  const catalogDeniedSig = catalogAccessDenied
    ? `${catalogQuery.errorUpdatedAt}:${catalogQuery.errorUpdateCount}`
    : "";
  const catalogTerminalError =
    catalogEnabled &&
    catalogQuery.isError &&
    isTerminalAccessError(catalogQuery.error);
  useEffect(() => {
    if (
      !catalogEnabled ||
      !catalogTerminalError ||
      isAccessDeniedError(catalogQuery.error)
    )
      return;
    purgeQueryData(queryClient, qk.kbScenarios(config, kb.id));
  }, [
    catalogEnabled,
    catalogTerminalError,
    catalogQuery.error,
    catalogQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);
  const catalogBlocked = kbDenied || localAccessDenied || catalogAccessDenied;
  const catalog =
    catalogBlocked || catalogTerminalError ? null : (catalogQuery.data ?? null);
  const loading =
    !catalogBlocked &&
    !catalogTerminalError &&
    (catalogQuery.isPending || (!catalog && catalogQuery.isFetching));
  const failed =
    !catalogBlocked &&
    catalogQuery.isError &&
    (!catalog || catalogTerminalError) ? (
      <PageState
        className="border-b border-border py-6"
        title="场景加载失败"
        retry={() => void catalogQuery.refetch()}
      />
    ) : null;
  const catalogRefreshWarning =
    !catalogBlocked &&
    catalogQuery.isError &&
    Boolean(catalog) &&
    !catalogTerminalError;
  const wsKbsEnabled = Boolean(kb.workspaceId) && !catalogBlocked;
  const workspaceKbsQ = useQuery({
    ...workspaceKbsQuery(config, kb.workspaceId),
    enabled: wsKbsEnabled,
  });
  const wsKbsTerminalError =
    wsKbsEnabled &&
    workspaceKbsQ.isError &&
    isTerminalAccessError(workspaceKbsQ.error);
  useEffect(() => {
    if (!wsKbsEnabled || !wsKbsTerminalError) return;
    purgeQueryData(queryClient, qk.workspaceKbs(config, kb.workspaceId));
  }, [
    wsKbsEnabled,
    wsKbsTerminalError,
    workspaceKbsQ.errorUpdatedAt,
    queryClient,
    config,
    kb.workspaceId,
  ]);
  const workspaceKbs =
    wsKbsEnabled && !wsKbsTerminalError ? (workspaceKbsQ.data ?? []) : [];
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
  const normalizedRequestedPage = p.page ? normalizeWikiPath(p.page) : "";
  const inCatalog =
    Boolean(normalizedRequestedPage) &&
    (all.some(
      (item) => normalizeWikiPath(item.path) === normalizedRequestedPage,
    ) ||
      domains.some(
        (d) => normalizeWikiPath(d.path) === normalizedRequestedPage,
      ));
  const active = catalogBlocked
    ? undefined
    : p.page
      ? filtered.find((c) => c.path === p.page)
      : (filtered.find((c) => c.state === "ready") ?? filtered[0]);
  const selectedDomain =
    catalogBlocked || active
      ? undefined
      : domainMap.get(p.page ?? groups.keys().next().value ?? "");
  const missingFromCatalog =
    catalogQuery.isSuccess &&
    !catalogBlocked &&
    Boolean(normalizedRequestedPage) &&
    !active &&
    !selectedDomain &&
    !inCatalog;
  const selected = active ?? selectedDomain;
  const selectedPath = selected?.path ?? "";
  const selectedVersionHash = selected?.versionHash ?? "";
  const contentEnabled = !catalogBlocked && Boolean(selectedPath);
  const contentQuery = useQuery({
    ...pageContentQuery(config, kb.id, selectedPath),
    enabled: contentEnabled,
  });
  const contentAccessDenied =
    contentEnabled &&
    !contentQuery.isFetching &&
    isAccessDeniedError(contentQuery.error);
  const contentDeniedSig = contentAccessDenied
    ? `${selectedPath}:${contentQuery.errorUpdatedAt}:${contentQuery.errorUpdateCount}`
    : "";
  const baseAccessDenied = catalogBlocked || contentAccessDenied;
  const proposalId = active?.proposalId ?? "";
  const proposalEnabled = !baseAccessDenied && Boolean(proposalId);
  const proposalQuery = useQuery({
    ...kbProposalQuery(config, kb.id, proposalId),
    enabled: proposalEnabled,
  });
  const proposalAccessDenied =
    proposalEnabled &&
    !proposalQuery.isFetching &&
    isAccessDeniedError(proposalQuery.error);
  const proposalDeniedSig = proposalAccessDenied
    ? `${proposalId}:${proposalQuery.errorUpdatedAt}:${proposalQuery.errorUpdateCount}`
    : "";
  const miniGraphRootId = active
    ? `scenario:${kb.id}:${normalizeWikiPath(active.path)}`
    : "";
  const miniGraphParams: T.BusinessGraphQuery = miniGraphRootId
    ? {
        rootId: miniGraphRootId,
        depth: 1,
        direction: "both",
        includeWorkspace: false,
      }
    : { depth: 1, direction: "both", includeWorkspace: false };
  const miniGraphEnabled =
    !baseAccessDenied && !proposalAccessDenied && Boolean(miniGraphRootId);
  const miniGraphQuery = useQuery({
    ...kbBusinessGraphQuery(config, kb.id, miniGraphParams),
    enabled: miniGraphEnabled,
  });
  const miniGraphAccessDenied =
    miniGraphEnabled &&
    !miniGraphQuery.isFetching &&
    isAccessDeniedError(miniGraphQuery.error);
  const miniGraphDeniedSig = miniGraphAccessDenied
    ? `${miniGraphRootId}:${miniGraphQuery.errorUpdatedAt}:${miniGraphQuery.errorUpdateCount}`
    : "";
  const miniGraphTerminalError =
    miniGraphEnabled &&
    miniGraphQuery.isError &&
    isTerminalAccessError(miniGraphQuery.error);
  useEffect(() => {
    if (
      !miniGraphEnabled ||
      !miniGraphTerminalError ||
      isAccessDeniedError(miniGraphQuery.error)
    )
      return;
    purgeQueryData(
      queryClient,
      qk.kbBusinessGraph(config, kb.id, {
        rootId: miniGraphRootId,
        depth: 1,
        direction: "both",
        includeWorkspace: false,
      }),
    );
  }, [
    miniGraphEnabled,
    miniGraphTerminalError,
    miniGraphQuery.error,
    miniGraphQuery.errorUpdatedAt,
    miniGraphRootId,
    queryClient,
    config,
    kb.id,
  ]);
  const accessDenied =
    baseAccessDenied || proposalAccessDenied || miniGraphAccessDenied;
  useEffect(() => {
    if (active && !accessDenied)
      setAskPageContext({
        kbId: kb.id,
        path: active.path,
        title: active.title,
      });
    else setAskPageContext(null);
    return () => setAskPageContext(null);
  }, [active, accessDenied, kb.id, setAskPageContext]);
  const contentTerminalError =
    contentEnabled &&
    contentQuery.isError &&
    isTerminalAccessError(contentQuery.error);
  useEffect(() => {
    if (
      !contentEnabled ||
      !contentTerminalError ||
      isAccessDeniedError(contentQuery.error)
    )
      return;
    purgeQueryData(queryClient, qk.pageContent(config, kb.id, selectedPath));
  }, [
    contentEnabled,
    contentTerminalError,
    contentQuery.error,
    contentQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    selectedPath,
  ]);
  useEffect(() => {
    const prev = prevSelectedVersionRef.current;
    if (!selectedPath || !selectedVersionHash) {
      if (prev && prev.scope !== kbScope) {
        prevSelectedVersionRef.current = null;
      }
      return;
    }
    if (
      prev &&
      prev.scope === kbScope &&
      prev.path === selectedPath &&
      prev.versionHash !== selectedVersionHash
    ) {
      void invalidateQueryFamily(
        queryClient,
        qk.pageContent(config, kb.id, selectedPath),
      );
    }
    prevSelectedVersionRef.current = {
      scope: kbScope,
      path: selectedPath,
      versionHash: selectedVersionHash,
    };
  }, [kbScope, queryClient, config, kb.id, selectedPath, selectedVersionHash]);
  const res =
    contentEnabled && !accessDenied && !contentTerminalError
      ? (contentQuery.data ?? null)
      : null;
  const pending =
    contentEnabled &&
    !accessDenied &&
    !contentTerminalError &&
    (contentQuery.isPending || (!res && contentQuery.isFetching));
  const failure =
    contentEnabled &&
    !accessDenied &&
    contentQuery.isError &&
    (!res || contentTerminalError) ? (
      <PageState
        className="border-b border-border py-6"
        title="正文加载失败"
        retry={() => void contentQuery.refetch()}
      />
    ) : null;
  const contentRefreshWarning =
    contentEnabled &&
    !accessDenied &&
    contentQuery.isError &&
    Boolean(res) &&
    !contentTerminalError;
  const refresh = () => {
    if (accessDenied) return;
    void catalogQuery.refetch();
    if (contentEnabled)
      void invalidateQueryFamily(
        queryClient,
        qk.pageContent(config, kb.id, selectedPath),
      );
    if (proposalEnabled) void proposalQuery.refetch();
  };
  const refreshSelected = refresh;
  const resetDeniedQueries = () => {
    lastCatalogDeniedSigRef.current = "";
    lastContentDeniedSigRef.current = "";
    lastProposalDeniedSigRef.current = "";
    lastMiniGraphDeniedSigRef.current = "";
    setLocalAccessDenied(false);
    prevSelectedVersionRef.current = null;
    if (isAccessDeniedError(catalogQuery.error)) {
      void queryClient.resetQueries({
        queryKey: qk.kbScenarios(config, kb.id),
        exact: true,
      });
    }
    void queryClient.resetQueries({
      queryKey: qk.kbPageContents(config, kb.id),
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: [
        api.getApiConnectionScope(config),
        "kb",
        kb.id,
        "scenario-evidence",
      ],
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: [api.getApiConnectionScope(config), "kb", kb.id, "page"],
      predicate: (q) =>
        q.queryKey[5] === "diff" && isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: [api.getApiConnectionScope(config), "kb", kb.id, "proposal"],
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: qk.kbBusinessGraph(config, kb.id),
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
  };
  const triggerLocalAccessDenied = () => {
    setLocalAccessDenied(true);
    read(undefined);
    compare(undefined);
    show(null);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  };
  useEffect(() => {
    lastCatalogDeniedSigRef.current = "";
    lastContentDeniedSigRef.current = "";
    lastProposalDeniedSigRef.current = "";
    lastMiniGraphDeniedSigRef.current = "";
    setLocalAccessDenied(false);
    show(null);
  }, [queryClient, config, kb.id]);
  useEffect(() => {
    const wasDenied = prevKbDeniedRef.current;
    prevKbDeniedRef.current = kbDenied;
    if (wasDenied && !kbDenied) {
      lastCatalogDeniedSigRef.current = "";
      lastContentDeniedSigRef.current = "";
      lastProposalDeniedSigRef.current = "";
      lastMiniGraphDeniedSigRef.current = "";
      setLocalAccessDenied(false);
      prevSelectedVersionRef.current = null;
      if (isAccessDeniedError(catalogQuery.error)) {
        void queryClient.resetQueries({
          queryKey: qk.kbScenarios(config, kb.id),
          exact: true,
        });
      }
      void queryClient.resetQueries({
        queryKey: qk.kbPageContents(config, kb.id),
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: [
          api.getApiConnectionScope(config),
          "kb",
          kb.id,
          "scenario-evidence",
        ],
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: [api.getApiConnectionScope(config), "kb", kb.id, "page"],
        predicate: (q) =>
          q.queryKey[5] === "diff" && isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: [api.getApiConnectionScope(config), "kb", kb.id, "proposal"],
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: qk.kbBusinessGraph(config, kb.id),
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
    }
  }, [kbDenied, catalogQuery.error, queryClient, config, kb.id]);
  useEffect(() => {
    if (
      !catalogDeniedSig ||
      catalogDeniedSig === lastCatalogDeniedSigRef.current
    )
      return;
    lastCatalogDeniedSigRef.current = catalogDeniedSig;
    setLocalAccessDenied(true);
    read(undefined);
    compare(undefined);
    show(null);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [catalogDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);
  useEffect(() => {
    if (
      !contentDeniedSig ||
      contentDeniedSig === lastContentDeniedSigRef.current
    )
      return;
    lastContentDeniedSigRef.current = contentDeniedSig;
    setLocalAccessDenied(true);
    read(undefined);
    compare(undefined);
    show(null);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [contentDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);
  useEffect(() => {
    if (
      !proposalDeniedSig ||
      proposalDeniedSig === lastProposalDeniedSigRef.current
    )
      return;
    lastProposalDeniedSigRef.current = proposalDeniedSig;
    setLocalAccessDenied(true);
    read(undefined);
    compare(undefined);
    show(null);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [proposalDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);
  useEffect(() => {
    if (
      !miniGraphDeniedSig ||
      miniGraphDeniedSig === lastMiniGraphDeniedSigRef.current
    )
      return;
    lastMiniGraphDeniedSigRef.current = miniGraphDeniedSig;
    setLocalAccessDenied(true);
    read(undefined);
    compare(undefined);
    show(null);
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDenied?.();
  }, [miniGraphDeniedSig, queryClient, config, kb.id, onKbAccessDenied]);
  useEffect(() => {
    if (!accessDenied) return;
    read(undefined);
    compare(undefined);
    show(null);
  }, [accessDenied]);
  const proposalTerminalError =
    proposalEnabled &&
    proposalQuery.isError &&
    isTerminalAccessError(proposalQuery.error);
  useEffect(() => {
    if (
      !proposalEnabled ||
      !proposalTerminalError ||
      isAccessDeniedError(proposalQuery.error)
    )
      return;
    purgeQueryData(queryClient, qk.kbProposal(config, kb.id, proposalId));
  }, [
    proposalEnabled,
    proposalTerminalError,
    proposalQuery.error,
    proposalQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    proposalId,
  ]);
  const pendingProposal =
    proposalEnabled && !proposalTerminalError
      ? (proposalQuery.data ?? null)
      : null;
  const proposalRefreshWarning =
    proposalEnabled &&
    proposalQuery.isError &&
    Boolean(pendingProposal) &&
    !proposalTerminalError;
  const wsKbsRefreshWarning =
    wsKbsEnabled &&
    workspaceKbsQ.isError &&
    Boolean(workspaceKbsQ.data) &&
    !wsKbsTerminalError;
  const current =
    selected && res?.page.path === selected.path ? res.page : null;
  const loaded = current && current.versionHash === selected?.versionHash;
  const bodyReady =
    Boolean(loaded) &&
    !pending &&
    !contentQuery.isFetching &&
    !catalogQuery.isFetching &&
    !catalogQuery.isError &&
    !contentQuery.isError;
  const isSnapshotDrifted = (
    snapshot: ConfirmPanelState,
    liveCatalog: T.ScenarioList | null,
    livePage: T.OkfPage | null,
    liveSelectedPath: string,
    liveBusy: boolean,
  ) => {
    if (
      snapshot.kbScope !== kbScope ||
      accessDenied ||
      catalogBlocked ||
      catalogTerminalError ||
      contentTerminalError ||
      liveBusy ||
      !liveCatalog ||
      !livePage ||
      liveSelectedPath !== snapshot.path ||
      livePage.path !== snapshot.path ||
      livePage.versionHash !== snapshot.versionHash
    )
      return true;
    if (snapshot.kind === "verify") {
      const liveScenario = liveCatalog.items.find(
        (item) => item.path === snapshot.path,
      );
      return !scenarioMatchesSnapshot(liveScenario, snapshot);
    }
    const liveDomain = liveCatalog.domains.find(
      (item) => item.path === snapshot.path,
    );
    if (
      !liveDomain ||
      liveDomain.title !== snapshot.title ||
      liveDomain.versionHash !== snapshot.versionHash ||
      liveDomain.state !== "draft"
    )
      return true;
    const liveScenarios = liveCatalog.items
      .filter((item) => item.domainPath === snapshot.path)
      .sort((a, b) => a.path.localeCompare(b.path));
    return (
      liveScenarios.length !== snapshot.scenarios.length ||
      snapshot.scenarios.some(
        (expected, i) => !scenarioMatchesSnapshot(liveScenarios[i], expected),
      )
    );
  };
  const panelCatalogState = queryClient.getQueryState(
    qk.kbScenarios(config, kb.id),
  );
  const panelContentState = panel
    ? queryClient.getQueryState(qk.pageContent(config, kb.id, panel.path))
    : undefined;
  const panelDrifted =
    panel !== null &&
    isSnapshotDrifted(
      panel,
      catalog,
      current,
      selectedPath,
      pending ||
        catalogQuery.isFetching ||
        contentQuery.isFetching ||
        catalogQuery.isError ||
        contentQuery.isError ||
        Boolean(panelCatalogState?.isInvalidated) ||
        panelCatalogState?.fetchStatus === "fetching" ||
        Boolean(panelContentState?.isInvalidated) ||
        panelContentState?.fetchStatus === "fetching",
    );
  const hasLiveSnapshotDrift = (snapshot: ConfirmPanelState) => {
    const catalogKey = kbScenariosQuery(config, kb.id).queryKey;
    const contentKey = pageContentQuery(config, kb.id, snapshot.path).queryKey;
    const liveCatalogState = queryClient.getQueryState(catalogKey);
    const liveContentState = queryClient.getQueryState(contentKey);
    return isSnapshotDrifted(
      snapshot,
      queryClient.getQueryData(catalogKey) ?? null,
      queryClient.getQueryData(contentKey)?.page ?? null,
      selectedPath,
      pending ||
        catalogQuery.isFetching ||
        contentQuery.isFetching ||
        liveCatalogState?.status === "error" ||
        liveContentState?.status === "error" ||
        Boolean(liveCatalogState?.isInvalidated) ||
        liveCatalogState?.fetchStatus === "fetching" ||
        Boolean(liveContentState?.isInvalidated) ||
        liveContentState?.fetchStatus === "fetching",
    );
  };
  const showStaleWarning = panelDrifted || error === STALE_CONFIRM_WARNING;
  const openExternalWiki = (
    targetKbId: string,
    pagePath: string,
    section?: string,
  ) => {
    if (p.onOpenExternalWikiPage)
      p.onOpenExternalWikiPage(targetKbId, pagePath, section);
    else p.onNotify(`无法跳转至跨库文档 ${targetKbId}/${pagePath}`, "info");
  };
  const openExternalScenario = (targetKbId: string, pagePath?: string) => {
    if (p.onOpenExternalScenario)
      p.onOpenExternalScenario(targetKbId, pagePath);
    else if (pagePath && p.onOpenExternalWikiPage)
      p.onOpenExternalWikiPage(targetKbId, pagePath);
    else
      p.onNotify(
        `无法跳转至跨库场景 ${targetKbId}${pagePath ? `/${pagePath}` : ""}`,
        "info",
      );
  };
  const change = async (path: string) => {
    show(null);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: qk.kbScenarios(config, kb.id),
      }),
      queryClient.invalidateQueries({
        queryKey: qk.kbPageContents(config, kb.id),
      }),
      queryClient.invalidateQueries({
        queryKey: qk.kbPages(config, kb.id),
      }),
      queryClient.invalidateQueries({
        queryKey: qk.kbBusinessGraph(config, kb.id),
      }),
    ]);
    await p.onUpdated();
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
  const publish = active?.state === "draft";
  const onClose = () => show(null);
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
  const domainByNormPath = new Map(
    domains.map((d) => [normalizeWikiPath(d.path), d]),
  );
  const scenarioByNormPath = new Map(
    all.map((item) => [normalizeWikiPath(item.path), item]),
  );
  const miniGraphData =
    miniGraphEnabled && !accessDenied && !miniGraphTerminalError
      ? miniGraphQuery.data
      : undefined;
  const miniGraphNodesById = new Map(
    (miniGraphData?.nodes ?? []).map((node) => [node.id, node]),
  );
  const miniNeighbors: MiniGraphNeighbor[] = (
    miniGraphData?.edges ?? []
  ).flatMap((edge) => {
    const isOut = edge.from === miniGraphRootId;
    const isIn = edge.to === miniGraphRootId;
    if (!isOut && !isIn) return [];
    const targetId = isOut ? edge.to : edge.from;
    if (targetId === miniGraphRootId) return [];
    const node = miniGraphNodesById.get(targetId);
    if (!node) return [];
    const isCrossKb = Boolean(node.kbId && node.kbId !== kb.id);
    const localScenario =
      !isCrossKb && node.path && node.kind === "scenario"
        ? scenarioByNormPath.get(normalizeWikiPath(node.path))
        : undefined;
    const localDomain =
      !isCrossKb && node.path && node.kind === "domain"
        ? domainByNormPath.get(normalizeWikiPath(node.path))
        : undefined;
    const onSelect = !node.path
      ? undefined
      : node.kind === "scenario"
        ? isCrossKb && node.kbId
          ? () => openExternalScenario(node.kbId!, node.path)
          : localScenario
            ? () => p.onChange(localScenario.path, "", false)
            : undefined
        : node.kind === "domain"
          ? isCrossKb
            ? undefined
            : localDomain
              ? () => p.onChange(localDomain.path, "", false)
              : undefined
          : node.kind === "page" || node.kind === "shared_capability"
            ? isCrossKb && node.kbId
              ? () => openExternalWiki(node.kbId!, node.path!)
              : () => p.onOpenPage(node.path!)
            : undefined;
    return [
      {
        id: node.id,
        label: node.label,
        direction: isOut && isIn ? "both" : isOut ? "out" : "in",
        kind: bizNodeKindLabel[node.kind],
        onSelect,
      },
    ];
  });
  const uniqueMiniNeighborCount = new Set(miniNeighbors.map((n) => n.id)).size;
  const miniGraphNode =
    active && uniqueMiniNeighborCount > 0 ? (
      <LocalMiniGraph
        center={{ id: miniGraphRootId, label: active.title }}
        neighbors={miniNeighbors}
        fullGraphLabel="打开完整业务图谱"
        onOpenFullGraph={() =>
          p.onOpenBusinessGraph
            ? p.onOpenBusinessGraph({ root: miniGraphRootId })
            : p.onView("graph")
        }
      />
    ) : null;

  const activeProposal =
    active?.proposalId && pendingProposal?.id === active.proposalId
      ? pendingProposal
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

  const domainDetail = selectedDomain && (
    <div
      key={selectedDomain.path}
      className="min-w-0 flex-1 overflow-y-auto bg-surface"
    >
      <div className="mx-auto flex max-w-[960px] flex-col gap-6 px-10 py-8 @max-[930px]/scenes:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-5">
          <div className="min-w-0">
            <h1 className="m-0 text-[28px] font-bold leading-[1.2] tracking-[-0.03em] wrap-anywhere text-foreground">
              {selectedDomain.title}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[13px] text-muted-foreground">
              <span>
                业务域 ·{" "}
                {
                  {
                    current: "已发布",
                    draft: "草稿",
                    expired: "已到复核期",
                    historical: "已归档",
                  }[selectedDomain.state]
                }
              </span>
              {selectedDomain.owner && <span>{selectedDomain.owner}</span>}
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1 text-text-secondary transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                onClick={() => p.onOpenPage(selectedDomain.path)}
              >
                查看源文档
                <I.ArrowUpRight aria-hidden size={13} />
              </button>
            </div>
          </div>
          {canWrite && selectedDomain.state === "draft" && (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!bodyReady}
                size="sm"
                onClick={() => {
                  if (
                    !bodyReady ||
                    !current ||
                    current.path !== selectedDomain.path ||
                    current.versionHash !== selectedDomain.versionHash
                  )
                    return;
                  report("");
                  show({
                    kind: "publish-domain",
                    path: selectedDomain.path,
                    title: selectedDomain.title,
                    versionHash: selectedDomain.versionHash,
                    scenarios: all
                      .filter((item) => item.domainPath === selectedDomain.path)
                      .map(captureScenarioSnapshot)
                      .sort((a, b) => a.path.localeCompare(b.path)),
                    kbScope,
                  });
                }}
              >
                核验并发布业务域
              </Button>
            </div>
          )}
        </div>
        {pending || (!loaded && contentQuery.isFetching) ? (
          <PageLoading />
        ) : (
          failure ||
          (!loaded ? (
            <PageState title="内容已变化" retry={refreshSelected} />
          ) : (
            <>
              {contentRefreshWarning && (
                <RefreshWarning
                  label="正文刷新失败，当前保留上次内容"
                  onRetry={() => void contentQuery.refetch()}
                />
              )}
              <MarkdownView
                markdown={current.markdown}
                compact
                omitLeadingTitle={selectedDomain.title}
                currentPath={selectedDomain.path}
                onNavigateWiki={p.onOpenPage}
              />
            </>
          ))
        )}
        {selectedDomain.aliases.length > 0 && (
          <p className="text-[13px] text-muted-foreground">
            常用叫法　{selectedDomain.aliases.join("、")}
          </p>
        )}
        <section className="space-y-2.5">
          <h3 className="text-[15px] font-semibold text-foreground">
            所属场景
          </h3>
          {all.some((item) => item.domainPath === selectedDomain.path) ? (
            <div
              className={cn(SURFACE_CARD_CLS, "divide-y divide-border-subtle")}
            >
              {all
                .filter((item) => item.domainPath === selectedDomain.path)
                .map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => p.onChange(item.path, "", false)}
                    className="group flex w-full cursor-pointer flex-wrap items-center gap-3 px-4 py-3.5 text-left text-[13px] font-medium text-foreground transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/60"
                  >
                    <I.Route
                      size={14}
                      className="shrink-0 text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                    />
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {item.title}
                    </span>
                    <span className="text-[12px] font-normal text-muted-foreground">
                      {item.owner}
                    </span>
                    {state[item.state]}
                    <I.ChevronRight
                      size={14}
                      className="text-muted-foreground transition-[transform,translate,color] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                    />
                  </button>
                ))}
            </div>
          ) : (
            <div className="py-6 text-[13px] leading-6 text-muted-foreground">
              该业务域还没有场景。
              {selectedDomain.state === "draft" && canWrite
                ? "先核对业务边界并发布，再通过 CLI / MCP 同步并编纂场景。"
                : "可通过 CLI / MCP 自动同步接入并编纂业务场景。"}
            </div>
          )}
        </section>
      </div>
    </div>
  );

  const detail = active && (
    <div
      key={active.path}
      className="min-w-0 flex-1 overflow-y-auto bg-surface"
    >
      <div
        className={cn(
          "mx-auto grid w-full grid-cols-1 items-start gap-7 px-8 py-8 @min-[1100px]/scenes:gap-8 @min-[1100px]/scenes:px-10",
          miniGraphNode
            ? "max-w-[1140px] @min-[920px]/scenes:grid-cols-[minmax(0,1fr)_256px]"
            : "max-w-[780px]",
        )}
      >
        <div className="flex min-w-0 flex-col gap-6 pb-6">
          <div className="border-b border-border-subtle pb-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h1 className="m-0 text-[28px] font-bold leading-[1.2] tracking-[-0.03em] wrap-anywhere text-foreground">
                {active.title}
              </h1>
              <div className="flex shrink-0 flex-wrap gap-1.5">
                {canWrite && active.proposalId && (
                  <Button
                    size="sm"
                    onClick={() =>
                      p.onOpenProposal
                        ? p.onOpenProposal(active.proposalId!)
                        : p.onView("review")
                    }
                  >
                    <I.GitPullRequest size={14} />
                    处理待审修订
                  </Button>
                )}
                {canWrite && canVerify && active.state !== "ready" && (
                  <Button
                    size="sm"
                    disabled={!bodyReady}
                    onClick={() => {
                      if (
                        !bodyReady ||
                        !current ||
                        current.path !== active.path ||
                        current.versionHash !== active.versionHash
                      )
                        return;
                      setDate("");
                      report("");
                      show({
                        kind: "verify",
                        ...captureScenarioSnapshot(active),
                        publish,
                        expired: active.reasons.includes("expired"),
                        stepCount: active.steps.length,
                        kbScope,
                      });
                    }}
                  >
                    <I.CheckCheck size={15} />
                    {publish ? "核验并发布" : "重新核验"}
                  </Button>
                )}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-muted-foreground">
              {state[active.state]}
              <button
                type="button"
                className="cursor-pointer wrap-anywhere transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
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
                className="group/src inline-flex cursor-pointer items-center gap-1 text-text-secondary transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                onClick={() => p.onOpenPage(active.path)}
              >
                查看源文档
                <I.ArrowUpRight
                  aria-hidden
                  size={13}
                  className="text-muted-foreground transition-[transform,translate,color] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover/src:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/src:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/src:text-foreground"
                />
              </button>
            </div>
          </div>

          {wsKbsRefreshWarning && (
            <RefreshWarning
              label="工作区知识库名称刷新失败，当前保留上次内容"
              onRetry={() => void workspaceKbsQ.refetch()}
            />
          )}

          {activeProposal?.candidateBranch && (
            <div className="space-y-2 rounded-[12px] border border-border-subtle bg-surface-subtle/80 px-4 py-3 text-[12px] text-foreground">
              {proposalRefreshWarning && (
                <RefreshWarning
                  label="待审提案刷新失败，当前保留上次内容"
                  onRetry={() => void proposalQuery.refetch()}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <I.GitBranch
                    size={14}
                    className="shrink-0 text-text-secondary"
                  />
                  <span className="font-semibold">候选分支隔离提案</span>
                  <code
                    title={activeProposal.candidateBranch}
                    className="rounded-[6px] border border-border-subtle bg-surface px-1.5 py-0.5 font-mono text-[12px] text-foreground"
                  >
                    {middleTruncate(activeProposal.candidateBranch, 44)}
                  </code>
                  {activeProposal.candidateCommitSha && (
                    <span className="font-mono tabular-nums text-text-secondary">
                      提交 {activeProposal.candidateCommitSha.slice(0, 8)}
                    </span>
                  )}
                  {activeProposal.candidateBaseSha && (
                    <span className="font-mono tabular-nums text-text-secondary">
                      基线 {activeProposal.candidateBaseSha.slice(0, 8)}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {activeProposal.reverifiedAt ? (
                    <Badge variant="success">
                      已复核 ·{" "}
                      {new Date(activeProposal.reverifiedAt).toLocaleString()}
                    </Badge>
                  ) : activeProposal.rebasedFromSha ? (
                    <Badge variant="warning">已变基 · 依赖待复核</Badge>
                  ) : null}
                  {canWrite && (
                    <Button
                      size="xs"
                      variant="outline"
                      className="bg-surface"
                      onClick={() =>
                        p.onOpenProposal
                          ? p.onOpenProposal(activeProposal.id)
                          : p.onView("review")
                      }
                    >
                      <I.GitPullRequest size={12} aria-hidden />
                      复核提案
                    </Button>
                  )}
                </div>
              </div>
              {activeProposal.rebasedFromSha && (
                <div className="font-mono text-[12px] tabular-nums text-text-secondary">
                  已从基线 {activeProposal.rebasedFromSha.slice(0, 8)}{" "}
                  变基到最新主干
                </div>
              )}
            </div>
          )}

          {active.state === "review" && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-[12px] border border-warn-border/80 bg-warn-bg/50 px-4 py-3 text-[13px] leading-relaxed text-warn"
            >
              <I.AlertCircle size={15} className="mt-0.5 shrink-0" />
              <div>
                <strong>暂不作为现行场景使用</strong>
                <p className="mt-1">
                  {active.reasons.map((r) => issue[r]).join("")}
                </p>
              </div>
            </div>
          )}
          {pending || (!loaded && contentQuery.isFetching) ? (
            <div role="status" className="flex flex-col gap-2.5 py-0.5">
              <span className="sr-only">正在加载业务规则</span>
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : (
            failure ||
            (!loaded ? (
              <PageState title="文档版本已变化" retry={refreshSelected} />
            ) : (
              <div className="min-w-0 text-[13px] leading-7 text-foreground">
                {contentRefreshWarning && (
                  <RefreshWarning
                    className="mb-3"
                    label="正文刷新失败，当前保留上次内容"
                    onRetry={() => void contentQuery.refetch()}
                  />
                )}
                <MarkdownView
                  markdown={scenarioBody(stripFrontmatter(current.markdown))}
                  currentPath={active.path}
                  compact
                  omitLeadingTitle={active.title}
                  onNavigateWiki={p.onOpenPage}
                />
                {!!active.aliases.length && (
                  <p className="mt-2 text-[13px] wrap-anywhere text-muted-foreground">
                    常用叫法　{active.aliases.join("、")}
                  </p>
                )}
              </div>
            ))
          )}
          {active.domainState !== "current" &&
            active.domainState !== "pending" && (
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-warn">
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
                      compare({
                        page: active.domainPath,
                        from: active.baseline!,
                      })
                    }
                  >
                    查看变化
                  </Button>
                )}
              </div>
            )}
          {!!active.questions.length && (
            <div className="rounded-[12px] border border-warn-border/80 bg-warn-bg/50 px-4 py-3 text-[13px] leading-relaxed text-warn">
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
              <h3 className="text-[15px] font-semibold tracking-normal text-foreground">
                运行时开关与环境控制
              </h3>
              <div
                className={cn(
                  SURFACE_CARD_CLS,
                  "divide-y divide-border-subtle",
                )}
              >
                {active.controls.map((ctrl) => (
                  <div
                    key={ctrl.id}
                    className="space-y-1.5 px-4 py-3.5 text-[12px] transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/55"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-[12px] font-medium text-text-secondary">
                        {controlKindLabel[ctrl.kind]}
                      </span>
                      <code className="font-mono text-[13px] font-semibold text-foreground">
                        {ctrl.key}
                      </code>
                      {(ctrl.environments.length > 0 ||
                        ctrl.defaultValue !== undefined) && (
                        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 font-mono text-[12px] tabular-nums text-muted-foreground">
                          {ctrl.environments.map((env) => (
                            <span key={env}>{env}</span>
                          ))}
                          {ctrl.defaultValue !== undefined && (
                            <span>默认: {ctrl.defaultValue}</span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <p className="min-w-0 text-[13px] text-text-secondary wrap-anywhere">
                        {ctrl.condition}
                      </p>
                      {ctrl.resource && (
                        <span className="font-mono text-[12px] text-muted-foreground wrap-anywhere">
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
            {(() => {
              const selectedChainCard = selectedChain && (
                <div
                  className={cn(
                    SURFACE_CARD_CLS,
                    "mb-3 space-y-2 px-4 py-3 text-[12px]",
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={
                        selectedChain.kind === "fallback" ||
                        selectedChain.kind === "compensation"
                          ? "warning"
                          : "secondary"
                      }
                    >
                      {chainKindLabel[selectedChain.kind]}
                    </Badge>
                    <span className="text-[13px] font-semibold text-foreground">
                      {selectedChain.name}
                    </span>
                    <code className="rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-text-secondary">
                      入口: {selectedChain.entry}
                    </code>
                  </div>
                  {selectedChain.condition && (
                    <p className="text-[13px] text-text-secondary">
                      触发条件：{selectedChain.condition}
                    </p>
                  )}
                  {!!selectedChain.controlIds?.length && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-muted-foreground">受控开关：</span>
                      {selectedChain.controlIds.map((cid) => {
                        const ctrl = controlsById.get(cid);
                        return (
                          <code
                            key={cid}
                            className="rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-text-secondary"
                          >
                            {ctrl ? `${ctrl.key} (${cid})` : cid}
                          </code>
                        );
                      })}
                    </div>
                  )}
                  {!!selectedChain.branches?.length && (
                    <div className="space-y-1 border-t border-border-subtle pt-2">
                      <span className="font-medium text-foreground">
                        分支跳转：
                      </span>
                      {selectedChain.branches.map((br, bi) => {
                        const targetExists = activeChains.some(
                          (c) => c.id === br.targetChainId,
                        );
                        return (
                          <div
                            key={bi}
                            className="flex flex-wrap items-center gap-1.5 text-text-secondary"
                          >
                            <span>当「{br.condition}」→</span>
                            {targetExists ? (
                              <button
                                type="button"
                                className="cursor-pointer font-medium text-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                                onClick={() =>
                                  setChainFilter({
                                    scenario: active.path,
                                    chainId: br.targetChainId,
                                  })
                                }
                              >
                                {activeChains.find(
                                  (c) => c.id === br.targetChainId,
                                )?.name ?? br.targetChainId}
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
              );

              const stepsList = displayedSteps.length > 0 && (
                <ol
                  className={cn(
                    SURFACE_CARD_CLS,
                    "divide-y divide-border-subtle",
                  )}
                >
                  {displayedSteps.map((s, i) => {
                    const warning =
                      s.state !== "current" && s.state !== "pending";
                    const stepKbId = s.refKbId;
                    const isCrossKb = !!stepKbId && stepKbId !== kb.id;
                    return (
                      <li
                        key={i}
                        className="group flex items-start gap-3.5 px-4 py-3.5 transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/55"
                      >
                        <span
                          className={cn(
                            "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border text-[12px] font-medium tabular-nums",
                            warning
                              ? "border-warn-border/80 bg-warn-bg text-warn"
                              : s.state === "current"
                                ? "border-ok-border/70 bg-ok-bg text-ok"
                                : "border-border-subtle bg-surface-subtle text-text-secondary",
                          )}
                        >
                          {i + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                            <h4 className="text-[15px] leading-6 font-medium wrap-anywhere text-foreground">
                              {s.action}
                            </h4>
                            <span
                              className={cn(
                                "inline-flex items-center gap-1 text-[12px]",
                                warning
                                  ? "font-medium text-warn"
                                  : s.state === "current"
                                    ? "font-medium text-ok"
                                    : "text-muted-foreground",
                              )}
                            >
                              {s.state === "current" ? (
                                <I.Check size={13} className="text-ok" />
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
                                className="group/lnk inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] break-all text-text-secondary transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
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
                                  <I.Route
                                    size={14}
                                    className="shrink-0 text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                  />
                                ) : (
                                  <I.FileText
                                    size={14}
                                    className="shrink-0 text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                  />
                                )}
                                {s.title}
                                <I.ArrowUpRight
                                  size={13}
                                  className="shrink-0 text-muted-foreground transition-[color,transform,translate] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                />
                              </button>
                            ) : isCrossKb && stepKbId ? (
                              <button
                                type="button"
                                title={`${stepKbId}/${s.page}`}
                                className="group/lnk inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-[13px] break-all text-text-secondary transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                                onClick={() =>
                                  s.refKind === "scenario"
                                    ? openExternalScenario(stepKbId, s.page)
                                    : openExternalWiki(stepKbId, s.page)
                                }
                              >
                                {s.refKind === "scenario" ? (
                                  <I.Route
                                    size={14}
                                    className="shrink-0 text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                    aria-hidden
                                  />
                                ) : (
                                  <I.FileText
                                    size={14}
                                    className="shrink-0 text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                    aria-hidden
                                  />
                                )}
                                <span>{s.title ?? s.page}</span>
                                <I.ArrowUpRight
                                  size={13}
                                  className="shrink-0 text-muted-foreground transition-[color,transform,translate] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                  aria-hidden
                                />
                              </button>
                            ) : (
                              <span className="text-[12px] break-all text-muted-foreground">
                                {s.title ? `${s.title} (${s.page})` : s.page}
                              </span>
                            )}
                            {!isCrossKb &&
                              s.state === "changed" &&
                              active.baseline && (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                                  onClick={() =>
                                    compare({
                                      page: s.page,
                                      from: active.baseline!,
                                    })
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
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-5 wrap-anywhere text-muted-foreground">
                              {s.refKind && s.refKind !== "page" && (
                                <span className="rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-[12px] font-medium text-text-secondary">
                                  {stepRefKindLabel[s.refKind]}
                                </span>
                              )}
                              {s.direction && (
                                <span className="font-medium text-text-secondary">
                                  {stepDirectionLabel[s.direction]}
                                </span>
                              )}
                              {isCrossKb && s.refKbId && (
                                <span>
                                  跨库: {kbNameMap.get(s.refKbId) ?? s.refKbId}
                                </span>
                              )}
                              {!selectedChain && s.chainId && (
                                <span className="font-mono text-[12px]">
                                  链路: {s.chainId}
                                </span>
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
              );

              if (activeChains.length === 0) {
                return (
                  <>
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-[15px] font-semibold text-foreground">
                        核验步骤
                      </h3>
                    </div>
                    {stepsList}
                  </>
                );
              }

              return (
                <Tabs
                  value={selectedChainId}
                  onValueChange={(value) => {
                    if (typeof value === "string")
                      setChainFilter({ scenario: active.path, chainId: value });
                  }}
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[15px] font-semibold text-foreground">
                      链路与核验步骤
                    </h3>
                    <TabsList
                      aria-label="选择业务链路"
                      className="min-h-8 flex-wrap"
                    >
                      <TabsTab
                        value="__all__"
                        className="h-[26px] py-0 tabular-nums"
                      >
                        全部步骤 ({active.steps.length})
                      </TabsTab>
                      {activeChains.map((ch) => (
                        <TabsTab
                          key={ch.id}
                          value={ch.id}
                          className="h-[26px] gap-1 py-0"
                        >
                          {ch.name}
                          <span className="text-[12px] tabular-nums opacity-80">
                            ({ch.steps.length})
                          </span>
                        </TabsTab>
                      ))}
                    </TabsList>
                  </div>
                  <TabsPanel value="__all__">
                    {selectedChainId === "__all__" && stepsList}
                  </TabsPanel>
                  {activeChains.map((ch) => (
                    <TabsPanel key={ch.id} value={ch.id}>
                      {selectedChainId === ch.id && (
                        <>
                          {selectedChainCard}
                          {stepsList}
                        </>
                      )}
                    </TabsPanel>
                  ))}
                </Tabs>
              );
            })()}
          </section>

          {!!active.sharedDependencies?.length && (
            <section className="space-y-2.5">
              <h3 className="text-[15px] font-semibold text-foreground">
                跨场景与共享能力依赖
              </h3>
              <div
                className={cn(
                  SURFACE_CARD_CLS,
                  "divide-y divide-border-subtle",
                )}
              >
                {active.sharedDependencies.map((dep) => {
                  const depKbId = dep.kbId;
                  const isCrossKb = !!depKbId && depKbId !== kb.id;
                  return (
                    <div
                      key={dep.id}
                      className="group flex flex-wrap items-start justify-between gap-2 px-4 py-3.5 text-[13px] transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/55"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary">
                            {sharedRefKindLabel[dep.kind]}
                          </Badge>
                          {!isCrossKb ? (
                            <button
                              type="button"
                              className="cursor-pointer font-medium text-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                              onClick={() =>
                                dep.kind === "scenario"
                                  ? p.onChange(dep.page, "", false)
                                  : p.onOpenPage(dep.page)
                              }
                            >
                              {dep.title ?? dep.page}
                            </button>
                          ) : depKbId ? (
                            <button
                              type="button"
                              title={`${depKbId}/${dep.page}`}
                              className="group/lnk inline-flex cursor-pointer items-center gap-1 font-medium text-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                              onClick={() =>
                                dep.kind === "scenario"
                                  ? openExternalScenario(depKbId, dep.page)
                                  : openExternalWiki(depKbId, dep.page)
                              }
                            >
                              <span>{dep.title ?? dep.page}</span>
                              <I.ArrowUpRight
                                size={13}
                                className="shrink-0 text-muted-foreground transition-[color,transform,translate] duration-[140ms] ease-[var(--ease-out)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/lnk:text-foreground"
                                aria-hidden
                              />
                            </button>
                          ) : (
                            <span className="font-medium text-foreground">
                              {dep.title ?? dep.page}
                            </span>
                          )}
                          {isCrossKb && dep.kbId && (
                            <span className="text-[12px] text-muted-foreground">
                              跨库: {kbNameMap.get(dep.kbId) ?? dep.kbId}
                            </span>
                          )}
                          {dep.chainId && (
                            <span className="font-mono text-[12px] text-muted-foreground">
                              链路: {dep.chainId}
                            </span>
                          )}
                        </div>
                        <p className="text-[12px] text-muted-foreground wrap-anywhere">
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
            <section className="space-y-2.5">
              <h3 className="text-[15px] font-semibold text-foreground">
                逐断言依据绑定
              </h3>
              <div
                className={cn(
                  SURFACE_CARD_CLS,
                  "divide-y divide-border-subtle",
                )}
              >
                {active.claimBindings.map((binding) => {
                  const readable = active.evidence.some(
                    (ev) =>
                      ev.resource === binding.resource && !!ev.currentVersion,
                  );
                  return (
                    <div
                      key={binding.id}
                      className="group flex flex-wrap items-start justify-between gap-2 px-4 py-3.5 text-[13px] transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/55"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[12px] text-muted-foreground">
                            {binding.id}
                          </span>
                          <span className="font-medium text-foreground wrap-anywhere">
                            {binding.statement}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground wrap-anywhere">
                          <code className="font-mono">{binding.resource}</code>
                          {binding.chainId && (
                            <span className="font-mono text-[12px] text-muted-foreground">
                              链路: {binding.chainId}
                            </span>
                          )}
                          {binding.environment && (
                            <span className="font-mono text-[12px] text-muted-foreground">
                              {binding.environment}
                            </span>
                          )}
                          {binding.revision && (
                            <span className="font-mono">
                              基线 {binding.revision.slice(0, 10)}
                            </span>
                          )}
                          {binding.currentRevision &&
                            binding.currentRevision !== binding.revision && (
                              <span className="font-mono text-warn">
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
                            variant="ghost"
                            size="xs"
                            className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-active [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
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
            <section>
              <Collapsible className={SURFACE_CARD_CLS}>
                <CollapsibleTrigger className="group justify-between px-4 py-3 text-[13px] font-medium text-foreground">
                  <span className="inline-flex items-center gap-2">
                    <span>多仓库基线快照</span>
                    <span className="rounded-[5px] bg-surface-muted px-1.5 py-0.5 font-mono text-[12px] font-normal tabular-nums text-muted-foreground">
                      {active.repoBaselines.length}
                    </span>
                  </span>
                  <I.ChevronDown
                    size={14}
                    aria-hidden
                    className="shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] group-data-open:rotate-180 motion-reduce:transition-none"
                  />
                </CollapsibleTrigger>
                <CollapsiblePanel className="divide-y divide-border-subtle p-0">
                  {active.repoBaselines.map((baseline, idx) => (
                    <div
                      key={idx}
                      className="space-y-1.5 px-4 py-3 text-[12px]"
                    >
                      <div className="font-mono font-semibold text-foreground wrap-anywhere">
                        {baseline.repository}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] tabular-nums text-muted-foreground">
                        {baseline.branch && (
                          <span>分支: {baseline.branch}</span>
                        )}
                        <span className="rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-text-secondary">
                          Commit: {baseline.commitSha.slice(0, 12)}
                        </span>
                        {baseline.environment && (
                          <span>{baseline.environment}</span>
                        )}
                        {baseline.configUnit && (
                          <span className="rounded-[6px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 text-text-secondary">
                            {baseline.configUnit}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </CollapsiblePanel>
              </Collapsible>
            </section>
          )}

          {!!active.evidence.length && (
            <section className="space-y-2.5">
              <h3 className="text-[15px] font-semibold text-foreground">
                原始依据
              </h3>
              <div
                className={cn(
                  SURFACE_CARD_CLS,
                  "divide-y divide-border-subtle",
                )}
              >
                {active.evidence.map((entry, i) => (
                  <div
                    key={i}
                    className="group flex flex-wrap items-center gap-2 px-4 py-3.5 text-[13px] transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/55"
                  >
                    <div className="min-w-0 flex-1 basis-48">
                      <div className="font-medium wrap-anywhere text-foreground">
                        {entry.title ?? entry.resource}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] wrap-anywhere text-muted-foreground">
                        <span>{evidenceOrigin(entry.resource)}</span>
                        {entry.title && <span>{entry.resource}</span>}
                        {entry.state === "changed" && (
                          <span title={entry.version}>
                            版本{" "}
                            {(entry.revision ?? entry.version)?.slice(0, 12)} →
                          </span>
                        )}
                        {entry.currentVersion && (
                          <span
                            title={
                              entry.currentRevision ?? entry.currentVersion
                            }
                          >
                            版本{" "}
                            {(
                              entry.currentRevision ?? entry.currentVersion
                            ).slice(0, 12)}
                          </span>
                        )}
                      </div>
                    </div>
                    <span
                      className={cn(
                        "text-[12px]",
                        ["changed", "missing", "unlinked"].includes(entry.state)
                          ? "font-medium text-warn"
                          : "text-muted-foreground",
                      )}
                    >
                      {sourceLabels[entry.state]}
                    </span>
                    {entry.currentVersion && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:group-hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-active [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                        onClick={() =>
                          read({ page: active.path, resource: entry.resource })
                        }
                      >
                        查看原文
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
          {active.evidence.some((entry) => entry.state === "unlinked") && (
            <p className="text-[13px] leading-6 text-warn">
              有来源尚未接入，当前只能核对文档版本。严格核验检索会排除这些场景。
              {canReadSync && (
                <Button
                  size="xs"
                  variant="link"
                  onClick={() => p.onView("sync")}
                >
                  查看同步状态
                </Button>
              )}
            </p>
          )}
          {miniGraphNode && (
            <Collapsible className="@min-[920px]/scenes:hidden">
              <CollapsibleTrigger className="group justify-between py-2 text-[13px] font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <I.Network
                    size={13}
                    className="text-muted-foreground"
                    aria-hidden
                  />
                  <span>关联业务图谱</span>
                  <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                    {uniqueMiniNeighborCount}
                  </span>
                </span>
                <I.ChevronDown
                  size={13}
                  aria-hidden
                  className="shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] group-data-open:rotate-180 motion-reduce:transition-none"
                />
              </CollapsibleTrigger>
              <CollapsiblePanel className="border-t border-border-subtle bg-transparent px-0 pt-3 pb-1">
                {miniGraphNode}
              </CollapsiblePanel>
            </Collapsible>
          )}
        </div>
        {miniGraphNode && (
          <aside className="sticky top-6 hidden w-[256px] shrink-0 @min-[920px]/scenes:block">
            {miniGraphNode}
          </aside>
        )}
      </div>
    </div>
  );

  if (accessDenied) {
    return (
      <PageShell>
        <header className="@container/navigation apple-glass flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border-subtle/70 px-6">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px] text-muted-foreground">
            <I.Route
              size={13}
              className="shrink-0 text-muted-foreground/80"
              aria-hidden
            />
            <h1 className="m-0 shrink-0 text-[12px] font-medium text-foreground">
              业务场景
            </h1>
            {kb.name && (
              <>
                <I.ChevronRight
                  size={12}
                  className="shrink-0 text-border-strong"
                  aria-hidden
                />
                <span className="truncate">{kb.name}</span>
              </>
            )}
          </div>
        </header>
        <PageState
          title="没有访问权限"
          description="当前账号没有查看此知识库业务场景的权限，请联系工作区管理员或重试。"
          retry={() => {
            resetDeniedQueries();
            onRetryKbAccess?.();
            void recoverKbCache(queryClient, config, kb.id);
          }}
        />
      </PageShell>
    );
  }

  const isEmptyCatalog =
    !loading &&
    !failed &&
    !all.length &&
    !domains.length &&
    !catalog?.invalid.length;
  const hasDetailHeading = Boolean(
    !loading && !failed && (detail || domainDetail),
  );
  const topDomainTitle = hasDetailHeading
    ? (active?.domain ?? selectedDomain?.title)
    : undefined;
  const copyCli = () => {
    if (!active) return;
    copy(
      `okfkb context --kb ${kb.id} --scenario ${shellArg(active.path)}${selectedChain ? ` --chain ${shellArg(selectedChain.id)}` : ""}${active.research?.environment ? ` --environment ${shellArg(active.research.environment)}` : ""}${active.state === "ready" ? " --trust current" : ""}`,
    );
  };
  const copyMcp = () => {
    if (!active) return;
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
    );
  };

  return (
    <PageShell>
      <header className="@container/navigation apple-glass flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border-subtle/70 px-6">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px] text-muted-foreground">
          <I.Route
            size={13}
            className="shrink-0 text-muted-foreground/80"
            aria-hidden
          />
          {hasDetailHeading ? (
            <span className="shrink-0 whitespace-nowrap text-[12px] text-muted-foreground">
              业务场景
            </span>
          ) : (
            <h1 className="m-0 shrink-0 whitespace-nowrap text-[12px] font-medium text-foreground">
              业务场景
            </h1>
          )}
          {topDomainTitle && (
            <>
              <I.ChevronRight
                size={12}
                className="shrink-0 text-border-strong"
                aria-hidden
              />
              {active && domainMap.has(active.domainPath) ? (
                <button
                  type="button"
                  onClick={() => p.onChange(active.domainPath, "", false)}
                  className="min-w-0 cursor-pointer truncate text-[12px] font-medium text-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                >
                  {topDomainTitle}
                </button>
              ) : (
                <span className="min-w-0 truncate text-[12px] font-medium text-foreground">
                  {topDomainTitle}
                </span>
              )}
            </>
          )}
        </div>
        {all.length ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              aria-label="全量自查"
              size="xs"
              variant="ghost"
              className="h-7 shrink-0 gap-1.5 px-2 text-[12px] font-medium text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              onClick={() =>
                p.onOpenAudit ? p.onOpenAudit() : p.onView("audits")
              }
            >
              <I.ShieldAlert size={13} />
              <span className="@max-[560px]/navigation:hidden">全量自查</span>
              <span className="hidden @max-[560px]/navigation:inline">
                自查
              </span>
            </Button>
            <Button
              aria-label="变更影响"
              size="xs"
              variant="ghost"
              className="h-7 shrink-0 gap-1.5 px-2 text-[12px] font-medium text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              onClick={() =>
                p.onOpenGraphImpact
                  ? p.onOpenGraphImpact({
                      target: active?.path,
                      targetKind: active ? "scenario" : undefined,
                    })
                  : p.onView("graph")
              }
            >
              <I.GitCompare size={13} />
              <span className="@max-[560px]/navigation:hidden">变更影响</span>
              <span className="hidden @max-[560px]/navigation:inline">
                影响
              </span>
            </Button>
            <Button
              aria-label="任务评测"
              size="xs"
              variant="ghost"
              className="h-7 shrink-0 gap-1.5 px-2 text-[12px] font-medium text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              onClick={() =>
                p.onOpenEvals ? p.onOpenEvals() : p.onView("evals")
              }
            >
              <I.ListChecks size={13} />
              <span className="@max-[560px]/navigation:hidden">任务评测</span>
              <span className="hidden @max-[560px]/navigation:inline">
                评测
              </span>
            </Button>
            <Button
              aria-label="核验台账"
              size="xs"
              variant="ghost"
              className="h-7 shrink-0 gap-1.5 px-2 text-[12px] font-medium text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              onClick={() =>
                p.onOpenLedgers
                  ? p.onOpenLedgers(active?.path)
                  : p.onView("ledgers")
              }
            >
              <I.ClipboardCheck size={13} aria-hidden />
              <span className="@max-[560px]/navigation:hidden">核验台账</span>
              <span className="hidden @max-[560px]/navigation:inline">
                台账
              </span>
            </Button>
            {active && (
              <>
                <span
                  aria-hidden
                  className="mx-1 h-3.5 w-px shrink-0 bg-border-subtle"
                />
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="更多操作"
                    className="size-7 text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                  >
                    <I.MoreHorizontal size={14} aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem onSelect={copyCli}>
                      <I.Terminal size={13} aria-hidden />
                      复制 CLI 命令
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={copyMcp}>
                      <I.Copy size={13} aria-hidden />
                      复制 MCP 调用
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </div>
        ) : isEmptyCatalog ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="刷新场景"
            disabled={catalogQuery.isFetching}
            onClick={refresh}
          >
            <I.RefreshCw size={14} />
          </Button>
        ) : null}
      </header>
      {loading ? (
        <PageLoading />
      ) : (
        failed || (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {catalogRefreshWarning && (
              <RefreshWarning
                className="shrink-0 rounded-none border-x-0 border-t-0"
                label="场景列表刷新失败，当前保留上次内容"
                onRetry={refresh}
              />
            )}
            {!missingFromCatalog &&
            !all.length &&
            !domains.length &&
            !catalog?.invalid.length ? (
              <PageState
                title="还没有业务场景"
                icon={<I.Route size={20} />}
                description="业务域与场景由 CLI / MCP 自动同步接入并编纂生成。你可以先查阅源文档、查看同步连接状态，或提交知识需求。"
              >
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => p.onView("wiki")}
                >
                  查阅文档
                </Button>
                {canReadSync && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => p.onView("sync")}
                  >
                    查看同步状态
                  </Button>
                )}
                {request}
              </PageState>
            ) : (
              <div className="@container/scenes flex min-h-0 min-w-0 flex-1">
                {detail || domainDetail || (
                  <PageState
                    title={
                      missingFromCatalog
                        ? "未在业务场景目录中找到该文档"
                        : p.page
                          ? "这个场景已移除或不在当前筛选范围"
                          : "没有可显示的场景"
                    }
                    description={
                      missingFromCatalog
                        ? "该路径可能是普通源文档、格式尚未通过校验，或已被移除。"
                        : "调整筛选条件或从左侧重新选择。"
                    }
                  >
                    {missingFromCatalog && p.page && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => p.onOpenPage(p.page!)}
                      >
                        在 Wiki 中打开此文档
                      </Button>
                    )}
                  </PageState>
                )}
              </div>
            )}
          </div>
        )
      )}
      {diff && (
        <VersionDialog
          {...ctx}
          {...diff}
          onAccessDenied={triggerLocalAccessDenied}
          close={() => compare(undefined)}
        />
      )}
      {evidence && (
        <EvidenceDialog
          {...ctx}
          {...evidence}
          onAccessDenied={triggerLocalAccessDenied}
          close={() => read(undefined)}
        />
      )}
      <Q.Modal
        open={panel?.kind === "publish-domain"}
        busy={!!busy}
        title="发布业务域"
        desc={
          publishPanel
            ? `确认「${publishPanel.title}」的业务边界与维护人。发布后，场景可以引用这版业务域。`
            : undefined
        }
        closeLabel="关闭发布"
        onClose={onClose}
      >
        {showStaleWarning && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[13px] leading-relaxed text-warn"
          >
            <I.AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>{STALE_CONFIRM_WARNING}</span>
          </p>
        )}
        {error && error !== STALE_CONFIRM_WARNING && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={!!busy}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={!!busy || showStaleWarning}
            data-agent-confirm={
              publishPanel
                ? `核验并发布业务域「${publishPanel.title}」`
                : undefined
            }
            onClick={() => {
              if (panel?.kind !== "publish-domain") return;
              const snapshot = panel;
              void run(
                "domain",
                async () => {
                  if (hasLiveSnapshotDrift(snapshot)) {
                    report(STALE_CONFIRM_WARNING);
                    return;
                  }
                  await api.verifyPage(config, kb.id, {
                    page: snapshot.path,
                    publish: true,
                    expectedVersionHash: snapshot.versionHash,
                  });
                  p.onNotify("业务域已发布", "success");
                  await change(snapshot.path);
                },
                "业务域发布失败",
              );
            }}
          >
            确认发布
          </Button>
        </div>
      </Q.Modal>
      <Q.Modal
        open={panel?.kind === "verify"}
        busy={!!busy}
        title={verifyPanel?.publish ? "核验并发布场景" : "重新核验场景"}
        desc="确认已逐项核对业务规则与关联文档。系统将记录你的身份和本次核验的文档版本。"
        closeLabel="关闭核验"
        onClose={onClose}
      >
        {verifyPanel && (
          <p className="text-[13px] font-medium wrap-anywhere">
            {verifyPanel.title} · {verifyPanel.stepCount} 个步骤
          </p>
        )}
        <label className="flex flex-col gap-1 text-[13px]">
          下次复核日期{!verifyPanel?.expired && "（选填）"}
          <Input
            type="date"
            aria-label="下次复核日期"
            autoFocus
            data-autofocus=""
            value={date}
            onValueChange={setDate}
          />
        </label>
        {showStaleWarning && (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[13px] leading-relaxed text-warn"
          >
            <I.AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>{STALE_CONFIRM_WARNING}</span>
          </p>
        )}
        {error && error !== STALE_CONFIRM_WARNING && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
          <Button size="sm" variant="ghost" onClick={onClose} disabled={!!busy}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={
              !!busy ||
              showStaleWarning ||
              (!date && Boolean(verifyPanel?.expired))
            }
            data-agent-confirm={
              verifyPanel
                ? verifyPanel.publish
                  ? `核验并发布业务场景「${verifyPanel.title}」`
                  : `重新核验业务场景「${verifyPanel.title}」`
                : undefined
            }
            onClick={() => {
              if (panel?.kind !== "verify") return;
              const snapshot = panel;
              void run(
                "verify",
                async () => {
                  if (hasLiveSnapshotDrift(snapshot)) {
                    report(STALE_CONFIRM_WARNING);
                    return;
                  }
                  await api.verifyPage(config, kb.id, {
                    page: snapshot.path,
                    publish: snapshot.publish || undefined,
                    expectedVersionHash: snapshot.versionHash,
                    expectedDependencies: snapshot.dependencyHashes,
                    staleAfter: date || undefined,
                  });
                  p.onNotify(
                    snapshot.publish ? "已核验并发布场景" : "场景核验已更新",
                    "success",
                  );
                  await change(snapshot.path);
                },
                "核验失败，请重新检查当前版本",
              );
            }}
          >
            {busy
              ? "正在核验…"
              : verifyPanel?.publish
                ? "确认发布"
                : "确认核验"}
          </Button>
        </div>
      </Q.Modal>
    </PageShell>
  );
}
