import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  captureCacheGuard,
  invalidateQueryFamily,
  isKbPageWriteDenied,
  isTerminalAccessError,
  kbAuditQuery,
  kbAuditsQuery,
  purgeKbCache,
  purgeKbPageWriteCaches,
  purgeQueryData,
  purgeQueryFamily,
  qk,
  recoverKbCache,
  subscribeKbPageWriteDenied,
} from "@/lib/queries";
import { cn, middleTruncate } from "@/lib/utils";
import type {
  ApiConfig,
  CheckDiffResponse,
  DiffAffectedClaimReason,
  KnowledgeBase,
  ScenarioAuditFinding,
  ScenarioAuditFindingKind,
  ScenarioAuditMode,
  ScenarioAuditStatus,
  ScenarioAuditTrigger,
} from "@/types";
import {
  formatRelativeTime,
  formatSourceAnchor,
  normalizeWikiPath,
} from "@/utils/markdown";

export interface AuditsViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  canWrite: boolean;
  selectedAuditId?: string;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onSelectAuditId?: (auditId?: string, replace?: boolean) => void;
  onOpenProposal: (proposalId: string) => void;
  onOpenRequests: () => void;
  onOpenScenarioPage: (pagePath?: string) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    pagePath: string,
    section?: string,
  ) => void;
  onOpenWikiPage: (pagePath: string, section?: string) => void;
  onBadgesChanged?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const AUDIT_FINDING_KIND_LABELS: Record<ScenarioAuditFindingKind, string> = {
  unregistered_consumer: "未登记消费方",
  unregistered_entrypoint: "未登记入口",
  unregistered_compensation: "未登记补偿链路",
  config_control_changed: "配置/开关变更",
  repo_baseline_behind: "仓库基线落后",
  shared_dependency_changed: "共享依赖变更",
};

const AUDIT_STATUS_META: Record<
  ScenarioAuditStatus,
  {
    label: string;
    variant: "success" | "warning" | "accent" | "destructive";
    dot: string;
  }
> = {
  clean: { label: "无异常", variant: "success", dot: "bg-ok-dot" },
  findings_detected: {
    label: "发现风险",
    variant: "warning",
    dot: "bg-warn-dot",
  },
  proposed: {
    label: "已生成提案",
    variant: "accent",
    dot: "bg-[var(--brand-blue)]",
  },
  failed: { label: "执行失败", variant: "destructive", dot: "bg-err-dot" },
};

const AUDIT_MODE_LABELS: Record<ScenarioAuditMode, string> = {
  full_self_audit: "全量自查",
  incremental: "增量扫描",
};

const AUDIT_MODE_OPTIONS: Array<{
  value: ScenarioAuditMode;
  label: string;
}> = [
  { value: "full_self_audit", label: "全量自查" },
  { value: "incremental", label: "增量扫描" },
];

const AUDIT_TRIGGER_LABELS: Record<ScenarioAuditTrigger, string> = {
  manual: "手动",
  scheduled: "定时",
  sync: "同步触发",
};

const SEVERITY_META: Record<
  ScenarioAuditFinding["severity"],
  {
    label: string;
    variant: "secondary" | "warning" | "destructive";
    dot: string;
  }
> = {
  info: { label: "提示", variant: "secondary", dot: "bg-[var(--text-subtle)]" },
  warning: { label: "警告", variant: "warning", dot: "bg-warn-dot" },
  critical: { label: "严重", variant: "destructive", dot: "bg-err-dot" },
};

const CLAIM_REASON_META: Record<
  DiffAffectedClaimReason,
  { label: string; variant: "warning" | "destructive" }
> = {
  line_overlap: { label: "代码行重叠", variant: "destructive" },
  file_changed: { label: "文件变更", variant: "warning" },
  file_deleted: { label: "源文件已删除", variant: "destructive" },
};

const PAGE_STATUS_LABELS: Record<string, string> = {
  stable: "稳定",
  draft: "草稿",
  review: "待复核",
  deprecated: "已废弃",
  historical: "已归档",
};

const DIFF_HEADER_RE = /^(diff --git |--- a\/|\+\+\+ b\/|@@ -\d+)/mu;

const errMsg = (err: unknown, fallback: string) =>
  err instanceof Error && err.message.trim() ? err.message : fallback;

const isAccessDeniedError = (err: unknown) =>
  err instanceof api.ApiClientError &&
  (err.status === 401 || err.status === 403);

const parseCrossKbResource = (resource?: string) => {
  if (!resource || resource.includes("://")) return null;
  const idx = resource.indexOf(":");
  if (idx <= 0) return null;
  const kbId = resource.slice(0, idx).trim();
  const pagePath = normalizeWikiPath(resource.slice(idx + 1).trim());
  if (!kbId || !pagePath.endsWith(".md")) return null;
  return { kbId, pagePath };
};

const extractEvidenceLineLabel = (uri: string) => {
  const hashIdx = uri.indexOf("#");
  if (hashIdx < 0) return undefined;
  const raw = uri.slice(hashIdx + 1).trim();
  if (!raw) return undefined;
  return formatSourceAnchor(raw) ?? raw;
};

const formatSideEffectNotice = (
  mode: ScenarioAuditMode,
  autoPropose: boolean,
  escalateGaps: boolean,
) => {
  const modeLabel = AUDIT_MODE_LABELS[mode];
  if (autoPropose && escalateGaps)
    return `执行前说明：本次将以「${modeLabel}」扫描仓库与配置，发现漂移时将自动创建候选分支提案，并将严重/警告缺口上报为知识需求工单。`;
  if (autoPropose)
    return `执行前说明：本次将以「${modeLabel}」扫描仓库与配置，发现漂移时将自动创建候选分支提案，不上报缺口工单。`;
  if (escalateGaps)
    return `执行前说明：本次将以「${modeLabel}」扫描仓库与配置，仅将严重/警告缺口上报为知识需求工单，不创建候选分支提案。`;
  return `执行前说明：本次将以「${modeLabel}」执行只读扫描，仅保存本次审计记录，不创建候选分支提案也不上报缺口工单。`;
};

const AUDIT_LIST_PARAMS = { page: 1, pageSize: 50 };

export function AuditsView({
  config,
  kb,
  canWrite,
  selectedAuditId,
  kbAccessDenied,
  onKbAccessDenied,
  onRetryKbAccess,
  onSelectAuditId,
  onOpenProposal,
  onOpenRequests,
  onOpenScenarioPage,
  onOpenExternalScenario,
  onOpenExternalWikiPage,
  onOpenWikiPage,
  onBadgesChanged,
  onNotify,
}: AuditsViewProps) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"audit" | "diff">("audit");
  const [auditMode, setAuditMode] =
    useState<ScenarioAuditMode>("full_self_audit");
  const [autoPropose, setAutoPropose] = useState(true);
  const [escalateGaps, setEscalateGaps] = useState(true);

  const [localSelectedId, setLocalSelectedId] = useState<string | undefined>(
    selectedAuditId,
  );
  const [kindFilter, setKindFilter] = useState<
    ScenarioAuditFindingKind | "all"
  >("all");
  const [mobilePane, setMobilePane] = useState<"list" | "detail">(
    selectedAuditId ? "detail" : "list",
  );

  const [runningAudit, setRunningAudit] = useState(false);
  const [auditError, setAuditError] = useState("");

  const [diffText, setDiffText] = useState("");
  const [diffRepo, setDiffRepo] = useState("");
  const [diffBusy, setDiffBusy] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [diffResult, setDiffResult] = useState<CheckDiffResponse | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const runSeqRef = useRef(0);
  const driftSeqRef = useRef(0);
  const prevKbIdRef = useRef(kb.id);
  const prevSelectedPropRef = useRef(selectedAuditId);
  const copyTimerRef = useRef<number | null>(null);
  const deniedScope = `${api.getApiConnectionScope(config)}\0${kb.id}`;
  const [localDeniedScope, setLocalDeniedScope] = useState<string | null>(null);
  const lastDeniedSigRef = useRef("");
  const shellKbDenied = Boolean(kbAccessDenied);
  const prevShellDeniedRef = useRef(shellKbDenied);
  const prevDeniedScopeRef = useRef(deniedScope);
  const accessDenied = shellKbDenied || localDeniedScope === deniedScope;
  const persistedPageWriteDenied = useSyncExternalStore(
    subscribeKbPageWriteDenied,
    () => isKbPageWriteDenied(config, kb.id),
    () => false,
  );
  const effectiveCanWrite = canWrite && !persistedPageWriteDenied;
  const auditDetailFamilyKey = useMemo(
    () => [api.getApiConnectionScope(config), "kb", kb.id, "audit"] as const,
    [config, kb.id],
  );

  const clearDriftState = useCallback(() => {
    driftSeqRef.current += 1;
    setDiffBusy(false);
    setDiffError("");
    setDiffResult(null);
    setCopiedPrompt(false);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const triggerKbDenied = useCallback(() => {
    clearDriftState();
    purgeQueryFamily(queryClient, qk.kbAudits(config, kb.id));
    purgeQueryFamily(queryClient, auditDetailFamilyKey);
    purgeKbCache(queryClient, config, kb.id);
    setLocalDeniedScope(deniedScope);
    onKbAccessDenied?.();
  }, [
    clearDriftState,
    queryClient,
    config,
    kb.id,
    auditDetailFamilyKey,
    deniedScope,
    onKbAccessDenied,
  ]);

  useEffect(() => {
    if (prevDeniedScopeRef.current === deniedScope) return;
    prevDeniedScopeRef.current = deniedScope;
    lastDeniedSigRef.current = "";
    setLocalDeniedScope(null);
    clearDriftState();
  }, [deniedScope, clearDriftState]);

  useEffect(() => {
    const wasShellDenied = prevShellDeniedRef.current;
    prevShellDeniedRef.current = shellKbDenied;
    if (wasShellDenied && !shellKbDenied) {
      lastDeniedSigRef.current = "";
      setLocalDeniedScope(null);
      void queryClient.resetQueries({
        queryKey: qk.kbAudits(config, kb.id),
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
      void queryClient.resetQueries({
        queryKey: auditDetailFamilyKey,
        predicate: (q) => isAccessDeniedError(q.state.error),
      });
    }
  }, [shellKbDenied, queryClient, config, kb.id, auditDetailFamilyKey]);

  useEffect(() => {
    return () => {
      runSeqRef.current += 1;
      driftSeqRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(
    () => () => {
      runSeqRef.current += 1;
      driftSeqRef.current += 1;
    },
    [kb.id],
  );

  useEffect(() => {
    if (prevKbIdRef.current === kb.id) return;
    prevKbIdRef.current = kb.id;
    runSeqRef.current += 1;
    setLocalSelectedId(selectedAuditId);
    setKindFilter("all");
    setRunningAudit(false);
    setAuditError("");
    setDiffText("");
    setDiffRepo("");
    clearDriftState();
    setMobilePane(selectedAuditId ? "detail" : "list");
  }, [kb.id, selectedAuditId, clearDriftState]);

  useEffect(() => {
    if (prevSelectedPropRef.current === selectedAuditId) return;
    prevSelectedPropRef.current = selectedAuditId;
    setLocalSelectedId(selectedAuditId);
    if (selectedAuditId) {
      setActiveTab("audit");
      setMobilePane("detail");
    }
  }, [selectedAuditId]);

  const historyQuery = useQuery({
    ...kbAuditsQuery(config, kb.id, AUDIT_LIST_PARAMS),
    enabled: !accessDenied,
  });
  const { refetch: refetchHistory } = historyQuery;
  const historyTerminal =
    historyQuery.isError && isTerminalAccessError(historyQuery.error);
  const historyDeniedNow =
    !accessDenied &&
    !historyQuery.isFetching &&
    historyQuery.isError &&
    isAccessDeniedError(historyQuery.error);
  const historyRaw = historyTerminal ? undefined : historyQuery.data;

  const effectiveAuditId =
    selectedAuditId !== undefined
      ? selectedAuditId
      : (localSelectedId ?? historyRaw?.items[0]?.id);

  const detailQuery = useQuery({
    ...kbAuditQuery(config, kb.id, effectiveAuditId ?? ""),
    enabled: !accessDenied && Boolean(effectiveAuditId),
  });
  const { refetch: refetchDetail } = detailQuery;
  const detailTerminal =
    Boolean(effectiveAuditId) &&
    detailQuery.isError &&
    isTerminalAccessError(detailQuery.error);
  const detailDeniedNow =
    !accessDenied &&
    Boolean(effectiveAuditId) &&
    !detailQuery.isFetching &&
    detailQuery.isError &&
    isAccessDeniedError(detailQuery.error);
  const kbDenied = accessDenied || historyDeniedNow || detailDeniedNow;
  const historyData = kbDenied ? undefined : historyRaw;
  const history = useMemo(() => historyData?.items ?? [], [historyData]);
  const historyTotal = historyData?.pagination.total ?? 0;
  const historyLoaded = historyData !== undefined;
  const historyLoading =
    !kbDenied &&
    (historyQuery.isPending || historyQuery.isFetching) &&
    !historyLoaded;
  const historyRefreshing =
    !kbDenied && historyQuery.isFetching && historyLoaded;
  const historyError =
    !kbDenied &&
    !historyQuery.isFetching &&
    historyQuery.isError &&
    (!historyLoaded || historyTerminal)
      ? errMsg(historyQuery.error, "无法加载自查记录")
      : "";
  const historyRefreshWarning =
    !kbDenied &&
    !historyQuery.isFetching &&
    historyQuery.isError &&
    !historyTerminal &&
    historyLoaded
      ? errMsg(historyQuery.error, "自查历史刷新失败，当前显示上次加载的数据。")
      : "";

  const detailRun =
    kbDenied || detailTerminal ? null : (detailQuery.data ?? null);
  const detailLoading =
    !kbDenied &&
    Boolean(effectiveAuditId) &&
    detailQuery.isFetching &&
    !detailRun;
  const detailRefreshing =
    !kbDenied &&
    Boolean(effectiveAuditId) &&
    detailQuery.isFetching &&
    Boolean(detailRun);
  const detailError =
    !kbDenied &&
    Boolean(effectiveAuditId) &&
    !detailQuery.isFetching &&
    detailQuery.isError &&
    (!detailRun || detailTerminal)
      ? errMsg(
          detailQuery.error,
          "无法加载该自查记录，可能不存在或当前账号无权访问",
        )
      : "";
  const detailRefreshWarning =
    !kbDenied &&
    Boolean(effectiveAuditId) &&
    !detailQuery.isFetching &&
    detailQuery.isError &&
    !detailTerminal &&
    Boolean(detailRun)
      ? errMsg(detailQuery.error, "自查详情刷新失败，当前显示上次加载的数据。")
      : "";

  const deniedParts: string[] = [];
  if (historyDeniedNow) {
    deniedParts.push(
      `audits:${historyQuery.errorUpdatedAt}:${historyQuery.errorUpdateCount}`,
    );
  }
  if (detailDeniedNow) {
    deniedParts.push(
      `audit:${effectiveAuditId ?? ""}:${detailQuery.errorUpdatedAt}:${detailQuery.errorUpdateCount}`,
    );
  }
  const deniedSig = deniedParts.join("|");

  useEffect(() => {
    if (!kbDenied) return;
    clearDriftState();
  }, [kbDenied, clearDriftState]);

  useEffect(() => {
    if (!deniedSig || deniedSig === lastDeniedSigRef.current) return;
    lastDeniedSigRef.current = deniedSig;
    triggerKbDenied();
  }, [deniedSig, triggerKbDenied]);

  useEffect(() => {
    if (!historyTerminal || historyDeniedNow) return;
    purgeQueryData(queryClient, qk.kbAudits(config, kb.id, AUDIT_LIST_PARAMS));
  }, [
    historyTerminal,
    historyDeniedNow,
    historyQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  useEffect(() => {
    if (!detailTerminal || detailDeniedNow || !effectiveAuditId) return;
    purgeQueryData(queryClient, qk.kbAudit(config, kb.id, effectiveAuditId));
  }, [
    detailTerminal,
    detailDeniedNow,
    detailQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    effectiveAuditId,
  ]);

  useEffect(() => {
    setKindFilter("all");
  }, [effectiveAuditId]);

  const visibleHistory = useMemo(() => {
    if (
      detailRun &&
      detailRun.kbId === kb.id &&
      !history.some((item) => item.id === detailRun.id)
    )
      return [detailRun, ...history];
    return history;
  }, [detailRun, history, kb.id]);

  const activeRun = useMemo(() => {
    if (!effectiveAuditId) return null;
    if (detailRun?.id === effectiveAuditId) return detailRun;
    if (detailError || detailTerminal) return null;
    return history.find((item) => item.id === effectiveAuditId) ?? null;
  }, [effectiveAuditId, detailRun, detailError, detailTerminal, history]);

  const activeRepoCount = useMemo(() => {
    if (!activeRun) return 0;
    return new Set(
      activeRun.findings
        .map((item) => item.repository?.trim())
        .filter((repo): repo is string => Boolean(repo)),
    ).size;
  }, [activeRun]);

  const findingKindEntries = useMemo(() => {
    if (!activeRun) return [];
    const fromSummary = Object.entries(activeRun.summary.countsByKind).filter(
      (entry): entry is [ScenarioAuditFindingKind, number] =>
        entry[0] in AUDIT_FINDING_KIND_LABELS && entry[1] > 0,
    );
    if (fromSummary.length > 0) return fromSummary;
    const derived = activeRun.findings.reduce((acc, finding) => {
      acc.set(finding.kind, (acc.get(finding.kind) ?? 0) + 1);
      return acc;
    }, new Map<ScenarioAuditFindingKind, number>());
    return [...derived.entries()];
  }, [activeRun]);

  const filteredFindings = useMemo(() => {
    if (!activeRun) return [];
    if (kindFilter === "all") return activeRun.findings;
    return activeRun.findings.filter((item) => item.kind === kindFilter);
  }, [activeRun, kindFilter]);

  const selectRun = (auditId?: string, replace?: boolean) => {
    setLocalSelectedId(auditId);
    if (auditId) setMobilePane("detail");
    else setMobilePane("list");
    onSelectAuditId?.(auditId, replace);
  };

  const handleRunAudit = () => {
    if (!effectiveCanWrite || runningAudit) return;
    const runSeq = ++runSeqRef.current;
    const reqConfig = config;
    const reqKbId = kb.id;
    const canPublishCache = captureCacheGuard(reqConfig, reqKbId);
    const authEpoch = api.getAuthSessionEpoch();
    setActiveTab("audit");
    setAuditError("");
    setRunningAudit(true);
    void api
      .runScenarioAudit(reqConfig, reqKbId, {
        mode: auditMode,
        autoPropose,
        escalateGaps,
      })
      .then(
        (next) => {
          if (canPublishCache()) {
            queryClient.setQueryData(
              qk.kbAudit(reqConfig, reqKbId, next.id),
              next,
            );
          }
          if (api.getAuthSessionEpoch() === authEpoch) {
            void Promise.all([
              invalidateQueryFamily(
                queryClient,
                qk.kbAudits(reqConfig, reqKbId),
              ),
              invalidateQueryFamily(
                queryClient,
                qk.kbAudit(reqConfig, reqKbId, next.id),
              ),
              invalidateQueryFamily(
                queryClient,
                qk.kbProposals(reqConfig, reqKbId),
              ),
              invalidateQueryFamily(
                queryClient,
                qk.kbRequests(reqConfig, reqKbId),
              ),
              invalidateQueryFamily(
                queryClient,
                qk.kbScenarios(reqConfig, reqKbId),
              ),
              invalidateQueryFamily(
                queryClient,
                qk.kbActivity(reqConfig, reqKbId),
              ),
            ]);
          }
          if (runSeqRef.current !== runSeq || !canPublishCache()) return;
          setLocalSelectedId(next.id);
          setKindFilter("all");
          setMobilePane("detail");
          onSelectAuditId?.(next.id);
          onBadgesChanged?.();
          onNotify(
            next.summary.totalFindings > 0
              ? `${AUDIT_MODE_LABELS[next.mode]}完成，发现 ${next.summary.totalFindings} 项漂移风险`
              : `${AUDIT_MODE_LABELS[next.mode]}完成，未发现漂移异常`,
            next.summary.totalFindings > 0 ? "info" : "success",
          );
        },
        (err: unknown) => {
          if (
            api.getAuthSessionEpoch() === authEpoch &&
            err instanceof api.ApiClientError
          ) {
            if (err.status === 403) {
              purgeKbPageWriteCaches(queryClient, reqConfig, reqKbId);
            } else if (err.status === 401) {
              purgeKbCache(queryClient, reqConfig, reqKbId);
              onKbAccessDenied?.();
            }
          }
          if (runSeqRef.current !== runSeq || !canPublishCache()) return;
          const msg = errMsg(err, "自查执行失败，请检查仓库同步状态后重试");
          setAuditError(msg);
          onNotify(msg, "error");
        },
      )
      .finally(() => {
        if (runSeqRef.current === runSeq) setRunningAudit(false);
      });
  };

  const isUnifiedDiff = DIFF_HEADER_RE.test(diffText);
  const parsedFilePaths = useMemo(
    () => [
      ...new Set(
        diffText
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ],
    [diffText],
  );

  const handleCheckDiff = () => {
    if (diffBusy || kbDenied || !diffText.trim()) return;
    const driftSeq = ++driftSeqRef.current;
    const reqKbId = kb.id;
    setDiffError("");
    setDiffBusy(true);
    setCopiedPrompt(false);
    void api
      .checkScenarioImpact(config, reqKbId, {
        repository: diffRepo.trim() || undefined,
        includePrompt: true,
        ...(isUnifiedDiff
          ? { gitDiff: diffText }
          : { changedFiles: parsedFilePaths.map((path) => ({ path })) }),
      })
      .then(
        (res) => {
          if (driftSeqRef.current !== driftSeq) return;
          setDiffResult(res);
          setDiffError("");
          onNotify(
            res.hasDrift
              ? `检测到 ${res.totalAffectedPages} 篇文档、${res.totalAffectedClaims} 条断言存在漂移`
              : "检测完成，当前变更未命中漂移断言",
            res.hasDrift ? "info" : "success",
          );
        },
        (err: unknown) => {
          if (driftSeqRef.current !== driftSeq) return;
          if (isAccessDeniedError(err)) {
            triggerKbDenied();
            return;
          }
          const msg = errMsg(err, "漂移检测失败，请核对 Diff 格式或路径范围");
          setDiffError(msg);
          onNotify(msg, "error");
        },
      )
      .finally(() => {
        if (driftSeqRef.current === driftSeq) setDiffBusy(false);
      });
  };

  const handleCopyPrompt = () => {
    const text = diffResult?.repairPrompt;
    if (!text) return;
    if (!navigator.clipboard) {
      onNotify("当前环境不支持自动复制，请手动选中文本复制", "error");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedPrompt(true);
        onNotify("已复制修复提示词", "success");
        if (copyTimerRef.current !== null)
          window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedPrompt(false);
          copyTimerRef.current = null;
        }, 2000);
      },
      () => {
        onNotify("复制失败，请手动选中文本复制", "error");
      },
    );
  };

  const headerCount = historyLoaded
    ? Math.max(visibleHistory.length, historyTotal)
    : undefined;
  const primaryCtaLabel =
    auditMode === "incremental" ? "执行增量扫描" : "执行全量自查";
  const initialSplitLoading =
    historyLoading && !historyLoaded && !detailRun && !detailError;

  const handleRetryKbAccess = () => {
    lastDeniedSigRef.current = "";
    setLocalDeniedScope(null);
    void queryClient.resetQueries({
      queryKey: qk.kbAudits(config, kb.id),
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    void queryClient.resetQueries({
      queryKey: auditDetailFamilyKey,
      predicate: (q) => isAccessDeniedError(q.state.error),
    });
    onRetryKbAccess?.();
    void recoverKbCache(queryClient, config, kb.id);
  };

  if (kbDenied) {
    return (
      <PageShell>
        <PageHeader
          icon={<I.ShieldAlert size={17} />}
          title="自查与漂移"
          meta={
            <span className="truncate text-[12px] text-muted-foreground">
              {kb.name}
            </span>
          }
        />
        <PageState
          title="没有访问权限"
          description="当前账号没有查看此知识库自查与漂移数据的权限，请联系工作区管理员或重试。"
          retry={handleRetryKbAccess}
        />
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        icon={<I.ShieldAlert size={17} />}
        title="自查与漂移"
        count={headerCount}
        meta={
          <span className="truncate text-[12px] text-muted-foreground">
            {kb.name}
          </span>
        }
      />

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (value === "audit" || value === "diff") setActiveTab(value);
        }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle bg-surface px-6 max-[860px]:px-4">
          <TabsList
            variant="underline"
            aria-label="自查与漂移工作台视图"
            className="gap-1"
          >
            <TabsTab variant="underline" value="audit">
              <I.ShieldCheck size={14} aria-hidden />
              <span>场景漂移自查</span>
            </TabsTab>
            <TabsTab variant="underline" value="diff">
              <I.GitCompareArrows size={14} aria-hidden />
              <span>Git Diff 漂移检测</span>
            </TabsTab>
          </TabsList>
        </div>

        <TabsPanel
          value="audit"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="shrink-0 border-b border-border-subtle bg-surface-subtle/40 px-6 py-3 max-[860px]:px-4">
            {effectiveCanWrite ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5 text-[13px] text-text-secondary">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="shrink-0 text-xs font-medium text-muted-foreground">
                        扫描模式
                      </span>
                      <Select<ScenarioAuditMode>
                        items={AUDIT_MODE_OPTIONS}
                        value={auditMode}
                        disabled={runningAudit}
                        onValueChange={(val) => {
                          if (val !== null) setAuditMode(val);
                        }}
                      >
                        <SelectTrigger
                          aria-label="扫描模式"
                          className="h-7 w-[116px] bg-surface text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {AUDIT_MODE_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <label className="inline-flex min-h-7 cursor-pointer select-none items-center gap-2">
                      <Checkbox
                        aria-label="自动创建候选分支提案"
                        checked={autoPropose}
                        disabled={runningAudit}
                        onCheckedChange={(checked) => setAutoPropose(!!checked)}
                      />
                      <span>自动创建候选分支提案</span>
                    </label>

                    <label className="inline-flex min-h-7 cursor-pointer select-none items-center gap-2">
                      <Checkbox
                        aria-label="自动上报缺口工单"
                        checked={escalateGaps}
                        disabled={runningAudit}
                        onCheckedChange={(checked) =>
                          setEscalateGaps(!!checked)
                        }
                      />
                      <span>自动上报缺口工单</span>
                    </label>
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    className="min-w-[144px] shrink-0 justify-center"
                    disabled={runningAudit}
                    data-agent-confirm={
                      autoPropose || escalateGaps
                        ? "执行场景自查并自动创建候选提案或上报知识工单"
                        : undefined
                    }
                    onClick={handleRunAudit}
                  >
                    {runningAudit ? (
                      <I.Loader2
                        size={14}
                        className="animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <I.ShieldAlert size={14} aria-hidden />
                    )}
                    <span>{runningAudit ? "正在扫描…" : primaryCtaLabel}</span>
                  </Button>
                </div>

                <div className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                  <I.Info
                    size={13}
                    className="mt-1 shrink-0 text-accent-foreground"
                    aria-hidden
                  />
                  <span>
                    {formatSideEffectNotice(
                      auditMode,
                      autoPropose,
                      escalateGaps,
                    )}
                  </span>
                </div>

                {auditError && (
                  <p
                    role="alert"
                    className="m-0 rounded-[8px] bg-err-bg px-3 py-2 text-xs text-err ring-1 ring-inset ring-err-border/80"
                  >
                    {auditError}
                  </p>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <I.Lock size={13} className="shrink-0" aria-hidden />
                <span>
                  当前账号为只读权限，可查看历次自查与漂移详情；如需执行扫描请联系知识库维护者。
                </span>
              </div>
            )}
          </div>

          {initialSplitLoading ? (
            <PageLoading variant="split" label="正在加载自查记录" />
          ) : historyError && !visibleHistory.length && !detailRun ? (
            <PageState
              title="未能加载自查记录"
              description={historyError}
              retry={() => void refetchHistory()}
            />
          ) : (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <aside
                aria-label="自查历史记录"
                className={cn(
                  "flex min-h-0 w-[300px] shrink-0 flex-col border-r border-border-subtle bg-surface-subtle/40 max-md:w-full max-md:border-r-0 lg:w-[316px]",
                  mobilePane === "detail" &&
                    (activeRun || detailError || detailLoading) &&
                    "max-md:hidden",
                )}
              >
                <div className="flex h-10 shrink-0 items-center justify-between border-b border-border-subtle px-4">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-foreground">
                      自查历史
                    </span>
                    <span className="rounded-[6px] bg-surface-muted/80 px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
                      {Math.max(visibleHistory.length, historyTotal)}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新自查历史"
                    disabled={historyLoading || historyRefreshing}
                    onClick={() => void refetchHistory()}
                  >
                    <I.RefreshCw
                      size={13}
                      className={cn(
                        (historyLoading || historyRefreshing) && "animate-spin",
                      )}
                      aria-hidden
                    />
                  </Button>
                </div>

                {historyRefreshWarning && (
                  <div
                    role="alert"
                    className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn"
                  >
                    <span
                      className="min-w-0 truncate"
                      title={historyRefreshWarning}
                    >
                      列表刷新失败，当前保留上次内容
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="h-6 shrink-0 bg-surface px-2"
                      onClick={() => void refetchHistory()}
                    >
                      重试
                    </Button>
                  </div>
                )}

                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  {historyError && !history.length ? (
                    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                      <p className="m-0 text-[13px] font-medium text-foreground">
                        未能加载自查历史
                      </p>
                      <p className="m-0 text-xs leading-5 text-muted-foreground">
                        {historyError}
                      </p>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="mt-1"
                        onClick={() => void refetchHistory()}
                      >
                        重试
                      </Button>
                    </div>
                  ) : !visibleHistory.length ? (
                    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                      <div className="flex size-10 items-center justify-center rounded-[10px] bg-surface text-muted-foreground ring-1 ring-inset ring-border-subtle">
                        <I.ShieldAlert size={18} aria-hidden />
                      </div>
                      <p className="m-0 text-[13px] font-medium text-foreground">
                        暂无自查记录
                      </p>
                      <p className="m-0 text-xs leading-5 text-muted-foreground">
                        {effectiveCanWrite
                          ? "确认上方扫描选项后，点击「执行全量自查」扫描未登记消费方、配置开关漂移与仓库基线落后。"
                          : "当前知识库尚无自查记录。"}
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col divide-y divide-border-subtle">
                      {visibleHistory.map((run) => {
                        const statusMeta = AUDIT_STATUS_META[run.status];
                        const isSelected = effectiveAuditId === run.id;
                        const proposalCount =
                          run.summary.createdProposalIds.length;
                        const requestCount =
                          run.summary.createdRequestIds.length;
                        return (
                          <Button
                            key={run.id}
                            type="button"
                            variant="ghost"
                            aria-current={isSelected ? "true" : undefined}
                            onClick={() => selectRun(run.id)}
                            className={cn(
                              "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 rounded-none px-4 py-3 text-left font-normal whitespace-normal text-foreground active:scale-100 focus-visible:outline-offset-[-2px]",
                              isSelected
                                ? "bg-accent/60 shadow-[inset_2px_0_0_var(--brand-blue)] hover:bg-accent/60 hover:text-foreground"
                                : "bg-transparent hover:bg-surface/80 hover:text-foreground",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <Badge
                                variant={statusMeta.variant}
                                className="gap-1.5"
                              >
                                <span
                                  className={cn(
                                    "size-1.5 shrink-0 rounded-full",
                                    statusMeta.dot,
                                  )}
                                  aria-hidden
                                />
                                {statusMeta.label}
                              </Badge>
                              <span className="font-mono text-xs font-medium tabular-nums text-foreground">
                                {run.summary.totalFindings} 项风险
                              </span>
                            </div>

                            <div className="flex w-full items-center justify-between gap-2 text-xs text-text-secondary">
                              <span className="truncate font-medium">
                                {AUDIT_MODE_LABELS[run.mode]} ·{" "}
                                {AUDIT_TRIGGER_LABELS[run.trigger]}
                              </span>
                              <time
                                dateTime={run.createdAt}
                                title={new Date(run.createdAt).toLocaleString()}
                                className="shrink-0 text-[11px] tabular-nums text-muted-foreground"
                              >
                                {formatRelativeTime(run.createdAt)}
                              </time>
                            </div>

                            <div className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] tabular-nums text-muted-foreground">
                              <span>提案 {proposalCount}</span>
                              {requestCount > 0 && (
                                <span className="font-medium text-warn">
                                  工单 {requestCount}
                                </span>
                              )}
                              <span>场景 {run.summary.scannedScenarios}</span>
                            </div>
                          </Button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </aside>

              <section
                aria-label="自查详情"
                className={cn(
                  "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-surface",
                  mobilePane === "list" &&
                    visibleHistory.length > 0 &&
                    "max-md:hidden",
                )}
              >
                {detailError ? (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex items-center border-b border-border-subtle px-4 py-2.5 md:hidden">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setMobilePane("list")}
                      >
                        <I.ArrowLeft size={13} aria-hidden />
                        返回记录列表
                      </Button>
                    </div>
                    <PageState
                      icon={<I.AlertTriangle size={20} />}
                      title="无法打开该自查记录"
                      description={
                        effectiveAuditId
                          ? `${detailError}（记录标识：${middleTruncate(effectiveAuditId, 32)}）`
                          : detailError
                      }
                      retry={() => void refetchDetail()}
                    >
                      <Button
                        type="button"
                        size="sm"
                        variant="default"
                        onClick={() => selectRun(history[0]?.id, true)}
                      >
                        {history.length > 0 ? "查看最新自查" : "返回自查列表"}
                      </Button>
                    </PageState>
                  </div>
                ) : !activeRun && detailLoading ? (
                  <PageLoading variant="list" label="正在加载自查详情" />
                ) : !activeRun ? (
                  <PageState
                    icon={<I.ShieldAlert size={20} />}
                    title="尚未产生自查报告"
                    description={
                      effectiveCanWrite
                        ? "确认上方自查选项后，点击「执行全量自查」扫描已接入代码仓库、运行时开关和跨库共享依赖。"
                        : "当前知识库尚无历史自查记录。"
                    }
                  />
                ) : (
                  <div className="mx-auto flex w-full max-w-[980px] flex-col gap-5 px-6 py-5 max-[860px]:px-4">
                    {detailRefreshWarning && (
                      <div
                        role="alert"
                        className="flex items-center justify-between gap-2 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn"
                      >
                        <span
                          className="min-w-0 truncate"
                          title={detailRefreshWarning}
                        >
                          详情刷新失败，当前保留上次加载的内容。
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="h-6 shrink-0 bg-surface px-2"
                          onClick={() => void refetchDetail()}
                        >
                          重试
                        </Button>
                      </div>
                    )}
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-4">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <div className="flex items-center gap-2 md:hidden">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="-ml-2"
                            onClick={() => setMobilePane("list")}
                          >
                            <I.ArrowLeft size={13} aria-hidden />
                            返回记录列表
                          </Button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={
                              AUDIT_STATUS_META[activeRun.status].variant
                            }
                            className="gap-1.5"
                          >
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                AUDIT_STATUS_META[activeRun.status].dot,
                              )}
                              aria-hidden
                            />
                            {AUDIT_STATUS_META[activeRun.status].label}
                          </Badge>
                          <h2 className="m-0 text-[18px] font-semibold leading-snug tracking-normal text-foreground">
                            {AUDIT_MODE_LABELS[activeRun.mode]} ·{" "}
                            {AUDIT_TRIGGER_LABELS[activeRun.trigger]}
                          </h2>
                          {(detailLoading || detailRefreshing) &&
                            detailRun?.id !== activeRun.id && (
                              <I.Loader2
                                size={13}
                                className="animate-spin text-muted-foreground"
                                aria-label="正在同步详情"
                              />
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <time
                            dateTime={activeRun.createdAt}
                            className="font-mono tabular-nums"
                          >
                            {new Date(activeRun.createdAt).toLocaleString()}
                          </time>
                          <span>{formatRelativeTime(activeRun.createdAt)}</span>
                          <span
                            title={activeRun.id}
                            className="font-mono text-[11px] tabular-nums text-muted-foreground"
                          >
                            #{middleTruncate(activeRun.id, 24)}
                          </span>
                        </div>
                      </div>

                      {(activeRun.summary.createdProposalIds.length > 0 ||
                        activeRun.summary.createdRequestIds.length > 0) && (
                        <div className="flex flex-wrap items-center gap-2">
                          {activeRun.summary.createdProposalIds.map(
                            (pid, idx) => (
                              <Button
                                key={pid}
                                type="button"
                                size="sm"
                                variant="outline"
                                title={pid}
                                onClick={() => onOpenProposal(pid)}
                              >
                                <I.GitPullRequest size={14} aria-hidden />
                                <span>
                                  {activeRun.summary.createdProposalIds.length >
                                  1
                                    ? `复核提案 #${idx + 1}`
                                    : "复核提案"}
                                </span>
                              </Button>
                            ),
                          )}
                          {activeRun.summary.createdRequestIds.length > 0 &&
                            !activeRun.findings.some(
                              (f) => f.requestId || f.severity !== "info",
                            ) && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={onOpenRequests}
                              >
                                <I.MessageCircleQuestion
                                  size={14}
                                  aria-hidden
                                />
                                <span>
                                  查看知识需求
                                  {activeRun.summary.createdRequestIds.length >
                                  1
                                    ? ` (${activeRun.summary.createdRequestIds.length})`
                                    : ""}
                                </span>
                              </Button>
                            )}
                        </div>
                      )}
                    </div>

                    <section
                      aria-label="本次自查摘要"
                      className="grid grid-cols-2 gap-px overflow-hidden rounded-[10px] bg-border-subtle ring-1 ring-inset ring-border-subtle lg:grid-cols-4"
                    >
                      <div className="bg-surface-subtle/60 px-4 py-3">
                        <div className="text-[11.5px] font-medium text-muted-foreground">
                          发现漂移项
                        </div>
                        <div className="mt-1 font-mono text-[20px] font-semibold tracking-[-0.02em] tabular-nums text-foreground">
                          {activeRun.summary.totalFindings}
                        </div>
                      </div>

                      <div className="bg-surface-subtle/60 px-4 py-3">
                        <div className="text-[11.5px] font-medium text-muted-foreground">
                          生成候选提案
                        </div>
                        <div className="mt-1 font-mono text-[20px] font-semibold tracking-[-0.02em] tabular-nums text-accent-foreground">
                          {activeRun.summary.createdProposalIds.length}
                        </div>
                      </div>

                      <div className="bg-surface-subtle/60 px-4 py-3">
                        <div className="text-[11.5px] font-medium text-muted-foreground">
                          上报缺口工单
                        </div>
                        <div className="mt-1 font-mono text-[20px] font-semibold tracking-[-0.02em] tabular-nums text-warn">
                          {activeRun.summary.createdRequestIds.length}
                        </div>
                      </div>

                      <div className="bg-surface-subtle/60 px-4 py-3">
                        <div className="text-[11.5px] font-medium text-muted-foreground">
                          扫描范围
                        </div>
                        <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                          {activeRun.summary.scannedScenarios} 场景 ·{" "}
                          {activeRun.summary.scannedFiles} 文件
                        </div>
                        {activeRepoCount > 0 && (
                          <div className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
                            涉及 {activeRepoCount} 个仓库
                          </div>
                        )}
                      </div>
                    </section>

                    {findingKindEntries.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant={kindFilter === "all" ? "default" : "outline"}
                          onClick={() => setKindFilter("all")}
                        >
                          <span>全部</span>
                          <span className="font-mono tabular-nums">
                            {activeRun.findings.length}
                          </span>
                        </Button>
                        {findingKindEntries.map(([kind, count]) => (
                          <Button
                            key={kind}
                            type="button"
                            size="xs"
                            variant={
                              kindFilter === kind ? "default" : "outline"
                            }
                            onClick={() => setKindFilter(kind)}
                          >
                            <span>{AUDIT_FINDING_KIND_LABELS[kind]}</span>
                            <span className="font-mono tabular-nums">
                              {count}
                            </span>
                          </Button>
                        ))}
                      </div>
                    )}

                    {!activeRun.findings.length ? (
                      <div className="flex items-start gap-3 rounded-[10px] bg-ok-bg p-4 ring-1 ring-inset ring-ok-border/75">
                        <I.CheckCircle2
                          size={18}
                          className="mt-0.5 shrink-0 text-ok"
                          aria-hidden
                        />
                        <div className="flex min-w-0 flex-col gap-1.5">
                          <div className="flex items-center gap-2">
                            <Badge variant="success" className="gap-1.5">
                              <span
                                className="size-1.5 shrink-0 rounded-full bg-ok-dot"
                                aria-hidden
                              />
                              无异常
                            </Badge>
                            <span className="text-xs font-medium text-ok">
                              场景与代码基线一致
                            </span>
                          </div>
                          <p className="m-0 text-[13px] leading-5 text-ok">
                            本次扫描未发现未登记消费方、配置开关漂移或仓库基线落后问题。
                          </p>
                        </div>
                      </div>
                    ) : (
                      <div className="divide-y divide-border-subtle border-y border-border-subtle">
                        {filteredFindings.map((finding) => {
                          const sev = SEVERITY_META[finding.severity];
                          const proposalId = finding.proposalId;
                          const hasEscalatedRequest =
                            Boolean(finding.requestId) ||
                            (activeRun.summary.createdRequestIds.length > 0 &&
                              finding.severity !== "info");
                          const crossKbRef = parseCrossKbResource(
                            finding.resource,
                          );
                          const isScenarioResource =
                            finding.resourceKind === "scenario";
                          const localSharedDoc =
                            finding.kind === "shared_dependency_changed" &&
                            !crossKbRef &&
                            finding.resource?.endsWith(".md")
                              ? normalizeWikiPath(finding.resource)
                              : undefined;

                          return (
                            <article
                              key={finding.id}
                              className="flex min-w-0 flex-col gap-2 px-1 py-4 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-subtle/60"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <Badge
                                    variant={sev.variant}
                                    className="gap-1.5"
                                  >
                                    <span
                                      className={cn(
                                        "size-1.5 shrink-0 rounded-full",
                                        sev.dot,
                                      )}
                                      aria-hidden
                                    />
                                    {sev.label}
                                  </Badge>
                                  <Badge variant="outline">
                                    {AUDIT_FINDING_KIND_LABELS[finding.kind]}
                                  </Badge>
                                  <button
                                    type="button"
                                    title={finding.scenarioPath}
                                    onClick={() =>
                                      onOpenScenarioPage(finding.scenarioPath)
                                    }
                                    className="min-w-0 cursor-pointer truncate text-left text-[13px] font-semibold text-accent-foreground hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
                                  >
                                    {finding.scenarioTitle ??
                                      middleTruncate(finding.scenarioPath, 44)}
                                  </button>
                                </div>

                                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                  {proposalId && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="default"
                                      onClick={() => onOpenProposal(proposalId)}
                                    >
                                      <I.GitPullRequest size={12} aria-hidden />
                                      复核提案
                                    </Button>
                                  )}
                                  {hasEscalatedRequest && (
                                    <Button
                                      type="button"
                                      size="xs"
                                      variant="outline"
                                      onClick={onOpenRequests}
                                    >
                                      <I.MessageCircleQuestion
                                        size={12}
                                        aria-hidden
                                      />
                                      查看知识需求
                                    </Button>
                                  )}
                                  {crossKbRef &&
                                    crossKbRef.kbId !== kb.id &&
                                    (isScenarioResource
                                      ? onOpenExternalScenario && (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="outline"
                                            onClick={() =>
                                              onOpenExternalScenario(
                                                crossKbRef.kbId,
                                                crossKbRef.pagePath,
                                              )
                                            }
                                          >
                                            <I.ExternalLink
                                              size={12}
                                              aria-hidden
                                            />
                                            打开跨库场景
                                          </Button>
                                        )
                                      : onOpenExternalWikiPage && (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant="outline"
                                            onClick={() =>
                                              onOpenExternalWikiPage(
                                                crossKbRef.kbId,
                                                crossKbRef.pagePath,
                                              )
                                            }
                                          >
                                            <I.ExternalLink
                                              size={12}
                                              aria-hidden
                                            />
                                            打开跨库文档
                                          </Button>
                                        ))}
                                  {crossKbRef &&
                                    crossKbRef.kbId === kb.id &&
                                    (isScenarioResource ? (
                                      crossKbRef.pagePath !==
                                        normalizeWikiPath(
                                          finding.scenarioPath,
                                        ) && (
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          onClick={() =>
                                            onOpenScenarioPage(
                                              crossKbRef.pagePath,
                                            )
                                          }
                                        >
                                          <I.ArrowUpRight
                                            size={12}
                                            aria-hidden
                                          />
                                          打开关联场景
                                        </Button>
                                      )
                                    ) : (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        onClick={() =>
                                          onOpenWikiPage(crossKbRef.pagePath)
                                        }
                                      >
                                        <I.FileText size={12} aria-hidden />
                                        打开关联文档
                                      </Button>
                                    ))}
                                  {localSharedDoc &&
                                    (isScenarioResource ? (
                                      localSharedDoc !==
                                        normalizeWikiPath(
                                          finding.scenarioPath,
                                        ) && (
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          onClick={() =>
                                            onOpenScenarioPage(localSharedDoc)
                                          }
                                        >
                                          <I.ArrowUpRight
                                            size={12}
                                            aria-hidden
                                          />
                                          打开关联场景
                                        </Button>
                                      )
                                    ) : (
                                      <Button
                                        type="button"
                                        size="xs"
                                        variant="outline"
                                        onClick={() =>
                                          onOpenWikiPage(localSharedDoc)
                                        }
                                      >
                                        <I.FileText size={12} aria-hidden />
                                        打开关联文档
                                      </Button>
                                    ))}
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() =>
                                      onOpenScenarioPage(finding.scenarioPath)
                                    }
                                  >
                                    <I.ArrowUpRight size={12} aria-hidden />
                                    打开场景
                                  </Button>
                                </div>
                              </div>

                              <p className="m-0 text-[13px] leading-5 text-foreground wrap-anywhere">
                                {finding.message}
                              </p>

                              {(finding.symbol ||
                                finding.controlKey ||
                                finding.repository ||
                                finding.resource ||
                                finding.chainId) && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {finding.symbol && (
                                    <span
                                      title={finding.symbol}
                                      className="inline-flex min-w-0 max-w-full items-center rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-text-secondary ring-1 ring-inset ring-border-subtle"
                                    >
                                      <span className="truncate">
                                        标识: {finding.symbol}
                                      </span>
                                    </span>
                                  )}
                                  {finding.controlKey && (
                                    <span
                                      title={finding.controlKey}
                                      className="inline-flex min-w-0 max-w-full items-center rounded-[6px] bg-warn-bg px-2 py-0.5 font-mono text-[11px] text-warn ring-1 ring-inset ring-warn-border/75"
                                    >
                                      <span className="truncate">
                                        开关: {finding.controlKey}
                                      </span>
                                    </span>
                                  )}
                                  {finding.chainId && (
                                    <span
                                      title={finding.chainId}
                                      className="inline-flex min-w-0 max-w-full items-center rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-text-secondary ring-1 ring-inset ring-border-subtle"
                                    >
                                      <span className="truncate">
                                        链路: {finding.chainId}
                                      </span>
                                    </span>
                                  )}
                                  {finding.repository && (
                                    <span
                                      title={finding.repository}
                                      className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-text-secondary ring-1 ring-inset ring-border-subtle"
                                    >
                                      <I.GitBranch
                                        size={11}
                                        className="shrink-0 text-muted-foreground"
                                        aria-hidden
                                      />
                                      <span className="min-w-0 truncate">
                                        {middleTruncate(finding.repository, 44)}
                                      </span>
                                    </span>
                                  )}
                                  {finding.resource && (
                                    <span
                                      title={finding.resource}
                                      className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-text-secondary ring-1 ring-inset ring-border-subtle"
                                    >
                                      <I.FileCode2
                                        size={11}
                                        className="shrink-0 text-muted-foreground"
                                        aria-hidden
                                      />
                                      <span className="min-w-0 truncate">
                                        {middleTruncate(finding.resource, 56)}
                                      </span>
                                    </span>
                                  )}
                                </div>
                              )}

                              {finding.recommendedAction && (
                                <p className="m-0 border-l-2 border-border-strong pl-3 text-xs leading-5 text-text-secondary">
                                  建议：{finding.recommendedAction}
                                </p>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}
        </TabsPanel>

        <TabsPanel
          value="diff"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-surface"
        >
          <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-6 py-5 max-[860px]:px-4">
            <form
              className="flex min-w-0 flex-col gap-4 border-b border-border-subtle pb-6"
              onSubmit={(event) => {
                event.preventDefault();
                handleCheckDiff();
              }}
            >
              <div className="flex flex-col gap-1">
                <h2 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
                  检测代码变更对知识库断言与业务场景的影响
                </h2>
                <p className="m-0 text-xs leading-5 text-muted-foreground">
                  粘贴 Unified Git
                  Diff（可精确计算代码行号重叠），或按行输入相对文件路径；命中漂移后将自动列出受影响文档、断言行范围、场景责任人与修复提示词。
                </p>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)]">
                <Field name="diffRepository">
                  <FieldLabel>仓库范围（可选）</FieldLabel>
                  <Input
                    aria-label="仓库范围"
                    value={diffRepo}
                    disabled={diffBusy}
                    onValueChange={(value) => {
                      setDiffRepo(value);
                      setDiffResult(null);
                      setDiffError("");
                    }}
                    className="font-mono text-xs"
                    placeholder="留空匹配全部仓库，例如 gitlab://org/payment-service"
                  />
                </Field>

                <Field name="diffInput">
                  <FieldLabel>Unified Git Diff 或变更文件路径列表</FieldLabel>
                  <Textarea
                    aria-label="Unified Git Diff 或变更文件路径列表"
                    rows={7}
                    value={diffText}
                    disabled={diffBusy}
                    onValueChange={(value) => {
                      setDiffText(value);
                      setDiffResult(null);
                      setDiffError("");
                    }}
                    className="font-mono text-xs leading-5"
                    placeholder={
                      "diff --git a/src/refund.ts b/src/refund.ts\n@@ -12,4 +12,6 @@\n...\n\n或每行一个相对路径：\nsrc/refund.ts\nconfig/feature-flags.yaml"
                    }
                  />
                </Field>
              </div>

              {diffError && (
                <p
                  role="alert"
                  className="m-0 rounded-[8px] bg-err-bg px-3 py-2 text-xs text-err ring-1 ring-inset ring-err-border/80"
                >
                  {diffError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {diffText.trim() ? (
                    isUnifiedDiff ? (
                      <Badge variant="accent">已识别 Unified Git Diff</Badge>
                    ) : (
                      <Badge variant="secondary" className="tabular-nums">
                        路径列表模式 · {parsedFilePaths.length} 个路径
                      </Badge>
                    )
                  ) : (
                    <span>支持 git diff 输出或逐行文件路径</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {(diffText || diffResult || diffRepo) && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={diffBusy}
                      onClick={() => {
                        setDiffText("");
                        setDiffRepo("");
                        setDiffResult(null);
                        setDiffError("");
                        setCopiedPrompt(false);
                      }}
                    >
                      清空
                    </Button>
                  )}
                  <Button
                    type="submit"
                    size="sm"
                    className="min-w-[116px] justify-center"
                    disabled={diffBusy || !diffText.trim()}
                  >
                    {diffBusy ? (
                      <I.Loader2
                        size={14}
                        className="animate-spin"
                        aria-hidden
                      />
                    ) : (
                      <I.GitCompareArrows size={14} aria-hidden />
                    )}
                    <span>{diffBusy ? "检测中…" : "检测漂移"}</span>
                  </Button>
                </div>
              </div>
            </form>

            {diffResult && (
              <section
                aria-live="polite"
                className="flex min-w-0 flex-col gap-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-surface-subtle/70 px-4 py-3 ring-1 ring-inset ring-border-subtle">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={diffResult.hasDrift ? "warning" : "success"}
                      className="gap-1.5"
                    >
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          diffResult.hasDrift ? "bg-warn-dot" : "bg-ok-dot",
                        )}
                        aria-hidden
                      />
                      {diffResult.hasDrift ? "发现知识漂移" : "未发现漂移"}
                    </Badge>
                    <span className="text-sm font-semibold tabular-nums text-foreground">
                      检查 {diffResult.checkedFiles.length} 个文件 · 影响{" "}
                      {diffResult.totalAffectedPages} 篇文档 ·{" "}
                      {diffResult.totalAffectedClaims} 条断言 ·{" "}
                      {diffResult.affectedScenarios?.length ?? 0} 个场景
                    </span>
                  </div>
                </div>

                {diffResult.checkedFiles.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">
                      已检查文件：
                    </span>
                    {diffResult.checkedFiles.map((filePath) => (
                      <span
                        key={filePath}
                        title={filePath}
                        className="inline-flex min-w-0 max-w-full items-center rounded-[6px] bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-text-secondary ring-1 ring-inset ring-border-subtle"
                      >
                        <span className="truncate">
                          {middleTruncate(filePath, 48)}
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                {!diffResult.hasDrift && (
                  <div className="flex items-start gap-3 rounded-[10px] bg-ok-bg p-4 ring-1 ring-inset ring-ok-border/75">
                    <I.CheckCircle2
                      size={18}
                      className="mt-0.5 shrink-0 text-ok"
                      aria-hidden
                    />
                    <p className="m-0 text-[13px] leading-5 text-ok">
                      当前登记的文档来源、断言与业务场景未受本次变更影响。如引入了全新入口或未登记消费方，建议执行全量自查。
                    </p>
                  </div>
                )}

                {!!diffResult.affectedScenarios?.length && (
                  <div className="flex flex-col gap-2.5">
                    <h3 className="m-0 text-[15px] font-semibold tracking-normal tabular-nums text-foreground">
                      受影响业务场景（{diffResult.affectedScenarios.length}）
                    </h3>
                    <div className="divide-y divide-border-subtle border-y border-border-subtle">
                      {diffResult.affectedScenarios.map((scenario) => (
                        <article
                          key={scenario.path}
                          className="flex min-w-0 flex-col gap-2 px-1 py-3.5 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] hover:bg-surface-subtle/60"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-col gap-1">
                              <button
                                type="button"
                                title={scenario.path}
                                onClick={() =>
                                  onOpenScenarioPage(scenario.path)
                                }
                                className="min-w-0 cursor-pointer truncate text-left text-sm font-semibold text-accent-foreground hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
                              >
                                {scenario.title}
                              </button>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                                <span>业务域：{scenario.domain}</span>
                                <span>责任人：{scenario.owner}</span>
                                <span
                                  title={scenario.path}
                                  className="font-mono text-[11px] text-muted-foreground"
                                >
                                  {middleTruncate(scenario.path, 44)}
                                </span>
                              </div>
                            </div>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => onOpenScenarioPage(scenario.path)}
                            >
                              <I.ArrowUpRight size={12} aria-hidden />
                              打开场景
                            </Button>
                          </div>

                          {scenario.affectedPages.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs text-muted-foreground">
                                关联受影响文档：
                              </span>
                              {scenario.affectedPages.map((pagePath) => {
                                const matchedPage =
                                  diffResult.affectedPages.find(
                                    (pg) => pg.path === pagePath,
                                  );
                                return (
                                  <Button
                                    key={pagePath}
                                    type="button"
                                    size="xs"
                                    variant="secondary"
                                    title={pagePath}
                                    onClick={() => onOpenWikiPage(pagePath)}
                                  >
                                    <I.FileText size={11} aria-hidden />
                                    <span className="max-w-[220px] truncate">
                                      {matchedPage?.title ??
                                        middleTruncate(pagePath, 32)}
                                    </span>
                                  </Button>
                                );
                              })}
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  </div>
                )}

                {diffResult.affectedPages.length > 0 && (
                  <div className="flex flex-col gap-2.5">
                    <h3 className="m-0 text-[15px] font-semibold tracking-normal tabular-nums text-foreground">
                      受影响文档与断言（{diffResult.affectedPages.length} 篇文档
                      · {diffResult.totalAffectedClaims} 条断言）
                    </h3>
                    <div className="divide-y divide-border-subtle border-y border-border-subtle">
                      {diffResult.affectedPages.map((page) => (
                        <article
                          key={page.path}
                          className="flex min-w-0 flex-col gap-3 px-1 py-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-col gap-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  title={page.path}
                                  onClick={() => onOpenWikiPage(page.path)}
                                  className="min-w-0 cursor-pointer truncate text-left text-sm font-semibold text-accent-foreground hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
                                >
                                  {page.title}
                                </button>
                                <Badge variant="outline">
                                  {PAGE_STATUS_LABELS[page.status] ??
                                    page.status}
                                </Badge>
                                <Badge
                                  variant="secondary"
                                  className="tabular-nums"
                                >
                                  已核验 {page.verifiedCount}
                                </Badge>
                                {page.affectedClaims.length > 0 && (
                                  <Badge
                                    variant="warning"
                                    className="tabular-nums"
                                  >
                                    {page.affectedClaims.length} 条断言受影响
                                  </Badge>
                                )}
                              </div>
                              <span
                                title={page.path}
                                className="font-mono text-xs text-muted-foreground"
                              >
                                {middleTruncate(page.path, 56)}
                              </span>
                            </div>

                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              onClick={() => onOpenWikiPage(page.path)}
                            >
                              <I.ArrowUpRight size={12} aria-hidden />
                              打开文档
                            </Button>
                          </div>

                          <p className="m-0 border-l-2 border-border-strong pl-3 text-xs leading-5 text-text-secondary">
                            建议动作：{page.suggestedAction}
                          </p>

                          {page.affectedClaims.length > 0 && (
                            <div className="flex flex-col gap-2">
                              {page.affectedClaims.map((claim, idx) => {
                                const reasonMeta =
                                  CLAIM_REASON_META[claim.reason];
                                const lineLabel = extractEvidenceLineLabel(
                                  claim.evidenceUri,
                                );
                                return (
                                  <div
                                    key={`${claim.claimId}:${claim.evidenceUri}:${idx}`}
                                    className="flex min-w-0 flex-col gap-1.5 rounded-[8px] bg-surface-subtle/75 px-3 py-2.5"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge variant={reasonMeta.variant}>
                                        {reasonMeta.label}
                                      </Badge>
                                      {lineLabel && (
                                        <Badge
                                          variant="outline"
                                          className="font-mono tabular-nums"
                                        >
                                          {lineLabel}
                                        </Badge>
                                      )}
                                      <span
                                        title={claim.evidenceUri}
                                        className="min-w-0 truncate font-mono text-[11px] text-muted-foreground"
                                      >
                                        {middleTruncate(claim.evidenceUri, 60)}
                                      </span>
                                    </div>
                                    <p className="m-0 text-[13px] leading-5 text-foreground wrap-anywhere">
                                      {claim.statement}
                                    </p>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {page.matchedSources.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span>命中来源：</span>
                              {page.matchedSources.map((src) => (
                                <span
                                  key={src}
                                  title={src}
                                  className="inline-flex min-w-0 max-w-full rounded-[6px] bg-surface-subtle px-1.5 py-0.5 font-mono text-text-secondary ring-1 ring-inset ring-border-subtle"
                                >
                                  <span className="truncate">
                                    {middleTruncate(src, 52)}
                                  </span>
                                </span>
                              ))}
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  </div>
                )}

                {diffResult.repairPrompt && (
                  <div className="flex flex-col gap-2.5 rounded-[10px] bg-surface-subtle/70 p-4 ring-1 ring-inset ring-border-subtle">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <I.Sparkles
                          size={14}
                          className="text-accent-foreground"
                          aria-hidden
                        />
                        <h3 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
                          AI 修复提示词
                        </h3>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="min-w-[84px] justify-center"
                        onClick={handleCopyPrompt}
                      >
                        {copiedPrompt ? (
                          <I.Check size={12} className="text-ok" aria-hidden />
                        ) : (
                          <I.Copy size={12} aria-hidden />
                        )}
                        <span>{copiedPrompt ? "已复制" : "复制提示词"}</span>
                      </Button>
                    </div>
                    <pre className="m-0 max-h-[320px] overflow-auto overscroll-contain rounded-[8px] bg-surface p-3.5 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-foreground ring-1 ring-inset ring-border-subtle">
                      {diffResult.repairPrompt}
                    </pre>
                  </div>
                )}
              </section>
            )}
          </div>
        </TabsPanel>
      </Tabs>
    </PageShell>
  );
}
