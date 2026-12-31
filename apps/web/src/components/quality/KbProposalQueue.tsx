import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  CornerUpLeft,
  GitBranch,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
  approveKbProposal,
  getKbProposal,
  listKbProposals,
  rebaseProposal,
  rejectKbProposal,
} from "@/api";
import { PageLoading } from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { cn, middleTruncate } from "@/lib/utils";
import type { ApiConfig, KbProposal, KbProposalStatus } from "@/types";
import { formatRelativeTime, normalizeWikiPath } from "@/utils/markdown";
import * as Q from "./QualitySectionShell";

type ProposalFilter = KbProposalStatus | "all";

type BusyState = {
  id: string;
  action: "approve" | "rebase" | "reject";
};

type DeepLinkState =
  | { status: "idle" }
  | { status: "loading"; id: string }
  | { status: "loaded"; id: string; proposal: KbProposal }
  | { status: "error"; id: string; message: string };

type RebaseOutcome =
  | {
      kind: "proposal_changed";
      currentCandidateCommitSha?: string;
      currentUpdatedAt?: string;
    }
  | {
      kind: "needs_rebase";
      message: string;
      candidateBaseSha?: string;
      currentHeadSha?: string;
      conflictFiles?: string[];
    }
  | {
      kind: "dependency_drift";
      code?: string;
      message: string;
    }
  | {
      kind: "rebased_verified";
      headSha: string;
      reverifiedAt: string | null;
    }
  | {
      kind: "rebased_deps_pending";
      headSha: string;
      reverifiedAt: string | null;
      dependenciesCurrent: boolean;
    }
  | {
      kind: "conflict";
      headSha: string;
      conflictFiles: string[];
    };

const CLOSED: Record<
  Exclude<KbProposalStatus, "open">,
  [string, string, string]
> = {
  approved: ["bg-emerald-500", "已合并", "text-emerald-700"],
  rejected: ["bg-red-600", "已驳回", "text-red-700"],
  superseded: ["bg-slate-400", "已替代", "text-slate-500"],
};

const isScenarioPath = (path: string) => {
  const norm = normalizeWikiPath(path);
  return (
    norm.startsWith("wiki/synthesis/") || norm.startsWith("wiki/entities/")
  );
};

const shortSha = (sha: string) => sha.slice(0, 8);

const formatFullTime = (iso?: string | null) => {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
};

function parseConflictInfo(e: ApiClientError) {
  const raw =
    e.details && typeof e.details === "object"
      ? (e.details as Record<string, unknown>)
      : null;
  const nested =
    raw?.details && typeof raw.details === "object"
      ? (raw.details as Record<string, unknown>)
      : raw?.error && typeof raw.error === "object"
        ? (raw.error as Record<string, unknown>)
        : raw;
  const nestedCode = typeof nested?.code === "string" ? nested.code : undefined;
  const reason = typeof nested?.reason === "string" ? nested.reason : undefined;
  const knownCode = (v?: string) =>
    v === "proposal_changed" ||
    v === "rebase_required" ||
    v === "dependency_drift" ||
    v === "version_conflict"
      ? v
      : undefined;
  const code =
    knownCode(e.code) ??
    knownCode(nestedCode) ??
    knownCode(reason) ??
    e.code ??
    nestedCode ??
    reason;
  const candidateBaseSha =
    typeof nested?.candidateBaseSha === "string" && nested.candidateBaseSha
      ? nested.candidateBaseSha
      : undefined;
  const currentHeadSha =
    typeof nested?.currentHeadSha === "string" && nested.currentHeadSha
      ? nested.currentHeadSha
      : undefined;
  const currentCandidateCommitSha =
    typeof nested?.currentCandidateCommitSha === "string" &&
    nested.currentCandidateCommitSha
      ? nested.currentCandidateCommitSha
      : undefined;
  const currentUpdatedAt =
    typeof nested?.currentUpdatedAt === "string" && nested.currentUpdatedAt
      ? nested.currentUpdatedAt
      : undefined;
  const conflictFiles = Array.isArray(nested?.conflictFiles)
    ? nested.conflictFiles.filter(
        (f): f is string => typeof f === "string" && f.length > 0,
      )
    : undefined;
  return {
    code,
    candidateBaseSha,
    currentHeadSha,
    currentCandidateCommitSha,
    currentUpdatedAt,
    conflictFiles,
  };
}

export interface KbProposalQueueProps {
  config: ApiConfig;
  kbId: string;
  canWritePages: boolean;
  refreshSignal: number;
  pageTitleMap: Map<string, string>;
  onNavigateWiki: (pagePath: string) => void;
  onOpenCountChange?: (count: number) => void;
  onProposalApplied?: () => void;
  onNotify: Q.NotifyFn;
  selectedProposalId?: string;
  onSelectProposalId?: (proposalId?: string, replace?: boolean) => void;
  onOpenScenarioPage?: (pagePath: string) => void;
}

export function KbProposalQueue(p: KbProposalQueueProps) {
  const { config, kbId, canWritePages, onNotify, selectedProposalId } = p;
  const [filter, setFilter] = useState<ProposalFilter>("open");
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(selectedProposalId ? [selectedProposalId] : []),
  );
  const [busy, setBusy] = useState<BusyState | null>(null);
  const [conflict, setConflict] = useState<KbProposal | null>(null);
  const [reject, setReject] = useState<KbProposal | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [overrides, setOverrides] = useState<Record<string, KbProposal>>({});
  const [rebaseOutcomes, setRebaseOutcomes] = useState<
    Record<string, RebaseOutcome>
  >({});
  const [recentMerged, setRecentMerged] = useState<KbProposal | null>(null);
  const [deepState, setDeepState] = useState<DeepLinkState>({ status: "idle" });
  const [deepRetry, setDeepRetry] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const openCb = useRef(p.onOpenCountChange);
  openCb.current = p.onOpenCountChange;
  const deepSeqRef = useRef(0);
  const prevKbIdRef = useRef(kbId);
  const lastLocalSelectRef = useRef<string | null>(null);
  const selectedCardRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null)
        window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (prevKbIdRef.current === kbId) return;
    prevKbIdRef.current = kbId;
    deepSeqRef.current += 1;
    setExpanded(new Set(selectedProposalId ? [selectedProposalId] : []));
    setBusy(null);
    setConflict(null);
    setReject(null);
    setRejectNote("");
    setOverrides({});
    setRebaseOutcomes({});
    setRecentMerged(null);
    setDeepState({ status: "idle" });
  }, [kbId, selectedProposalId]);

  useEffect(() => {
    const seq = ++deepSeqRef.current;
    if (!selectedProposalId) {
      setDeepState({ status: "idle" });
      return;
    }
    setExpanded((s) =>
      s.has(selectedProposalId) ? s : new Set([...s, selectedProposalId]),
    );
    setDeepState((prev) =>
      prev.status === "loaded" && prev.id === selectedProposalId
        ? prev
        : { status: "loading", id: selectedProposalId },
    );
    void getKbProposal(config, kbId, selectedProposalId)
      .then((proposal) => {
        if (deepSeqRef.current !== seq) return;
        setDeepState({ status: "loaded", id: selectedProposalId, proposal });
        setExpanded((s) =>
          s.has(proposal.id) ? s : new Set([...s, proposal.id]),
        );
      })
      .catch((e) => {
        if (deepSeqRef.current !== seq) return;
        setDeepState({
          status: "error",
          id: selectedProposalId,
          message: Q.errMsg(e, "未找到该提案或无权查看"),
        });
      });
  }, [config, kbId, selectedProposalId, p.refreshSignal, deepRetry]);

  useEffect(() => {
    if (!selectedProposalId) return;
    if (lastLocalSelectRef.current === selectedProposalId) {
      lastLocalSelectRef.current = null;
      return;
    }
    const el = selectedCardRef.current;
    if (!el) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    el.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "nearest",
    });
  }, [selectedProposalId, deepState.status]);

  const queue = Q.useQueue(
    p,
    "修订提案",
    filter,
    (opts) => listKbProposals(config, kbId, { ...opts, status: filter }),
    filter === "open" ? "暂无待审批提案" : "当前状态下没有提案",
  );
  const openCount = queue.data?.openCount;
  useEffect(() => {
    if (openCount !== undefined) openCb.current?.(openCount);
  }, [openCount]);

  const copyText = (key: string, text: string) => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedKey(key);
        if (copyTimerRef.current !== null)
          window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey((cur) => (cur === key ? null : cur));
        }, 1800);
      },
      () => onNotify("复制失败，请允许浏览器访问剪贴板", "error"),
    );
  };

  const resolveTitle = (item: KbProposal) =>
    item.title.trim() ||
    p.pageTitleMap.get(normalizeWikiPath(item.path)) ||
    item.path;

  const mergeFreshProposal = (base: KbProposal): KbProposal => {
    const ov = overrides[base.id];
    const deep =
      deepState.status === "loaded" && deepState.proposal.id === base.id
        ? deepState.proposal
        : null;
    let best = base;
    if (deep && deep.updatedAt >= best.updatedAt) best = deep;
    if (ov && ov.updatedAt >= best.updatedAt) best = ov;
    return best;
  };

  const approve = async (item: KbProposal, force = false) => {
    if (!canWritePages || busy) return;
    setBusy({ id: item.id, action: "approve" });
    try {
      const approved = await approveKbProposal(config, kbId, item.id, {
        ...(force ? { force: true } : {}),
        expectedUpdatedAt: item.updatedAt,
        ...(item.candidateCommitSha
          ? { expectedCandidateCommitSha: item.candidateCommitSha }
          : {}),
      });
      setOverrides((prev) => ({ ...prev, [item.id]: approved }));
      if (selectedProposalId === item.id) {
        deepSeqRef.current += 1;
        setDeepState({ status: "loaded", id: item.id, proposal: approved });
      }
      setRebaseOutcomes((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      setRecentMerged(approved);
      queue.refresh();
      p.onProposalApplied?.();
      onNotify(`已合入提案「${resolveTitle(approved)}」`, "success");
    } catch (e) {
      if (e instanceof ApiClientError && e.status === 409) {
        const info = parseConflictInfo(e);
        if (info.code === "proposal_changed") {
          const fresh = await getKbProposal(config, kbId, item.id).catch(
            () => null,
          );
          if (prevKbIdRef.current !== kbId) return;
          if (fresh) {
            setOverrides((prev) => ({ ...prev, [item.id]: fresh }));
            if (selectedProposalId === item.id) {
              deepSeqRef.current += 1;
              setDeepState({ status: "loaded", id: item.id, proposal: fresh });
            }
          }
          setRebaseOutcomes((prev) => ({
            ...prev,
            [item.id]: {
              kind: "proposal_changed",
              currentCandidateCommitSha:
                info.currentCandidateCommitSha ??
                fresh?.candidateCommitSha ??
                undefined,
              currentUpdatedAt: info.currentUpdatedAt ?? fresh?.updatedAt,
            },
          }));
          setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
          queue.refresh();
          onNotify(
            "提案内容或候选分支已更新，请先核对最新差异后再批准合入",
            "error",
          );
          return;
        }
        if (info.code === "rebase_required") {
          setRebaseOutcomes((prev) => ({
            ...prev,
            [item.id]: {
              kind: "needs_rebase",
              message: e.message,
              candidateBaseSha:
                info.candidateBaseSha ?? item.candidateBaseSha ?? undefined,
              currentHeadSha: info.currentHeadSha,
              conflictFiles: info.conflictFiles,
            },
          }));
          setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
          onNotify("候选分支落后于主干，请先执行变基复核", "error");
          return;
        }
        if (info.code === "dependency_drift" || item.candidateBranch) {
          setRebaseOutcomes((prev) => ({
            ...prev,
            [item.id]: {
              kind: "dependency_drift",
              code: info.code,
              message: e.message,
            },
          }));
          setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
          onNotify(Q.errMsg(e, "合入提案失败"), "error");
          return;
        }
        if (!force && (info.code === "version_conflict" || !info.code)) {
          setConflict(item);
          return;
        }
      }
      onNotify(Q.errMsg(e, "合入提案失败"), "error");
    } finally {
      setBusy(null);
    }
  };

  const rebase = async (item: KbProposal) => {
    if (!canWritePages || busy || !item.candidateBranch) return;
    setBusy({ id: item.id, action: "rebase" });
    setExpanded((s) => (s.has(item.id) ? s : new Set([...s, item.id])));
    try {
      const res = await rebaseProposal(config, kbId, item.id);
      if (!res.rebased) {
        setRebaseOutcomes((prev) => ({
          ...prev,
          [item.id]: {
            kind: "conflict",
            headSha: res.headSha,
            conflictFiles: res.conflictFiles,
          },
        }));
        onNotify(
          `候选分支变基存在 ${res.conflictFiles.length} 个冲突文件，请先处理冲突`,
          "error",
        );
        return;
      }
      const fresh = await getKbProposal(config, kbId, item.id).catch(
        () => res.proposal,
      );
      setOverrides((prev) => ({ ...prev, [item.id]: fresh }));
      if (selectedProposalId === item.id) {
        deepSeqRef.current += 1;
        setDeepState({ status: "loaded", id: item.id, proposal: fresh });
      }
      const depsVerified =
        res.dependenciesCurrent && Boolean(fresh.reverifiedAt);
      setRebaseOutcomes((prev) => ({
        ...prev,
        [item.id]: depsVerified
          ? {
              kind: "rebased_verified",
              headSha: res.headSha,
              reverifiedAt: fresh.reverifiedAt ?? null,
            }
          : {
              kind: "rebased_deps_pending",
              headSha: res.headSha,
              reverifiedAt: fresh.reverifiedAt ?? null,
              dependenciesCurrent: res.dependenciesCurrent,
            },
      }));
      queue.refresh();
      onNotify(
        depsVerified
          ? "候选分支变基并复核通过"
          : "候选分支已完成变基，但存在待复核依赖",
        depsVerified ? "success" : "info",
      );
    } catch (e) {
      onNotify(Q.errMsg(e, "候选分支变基复核失败"), "error");
    } finally {
      setBusy(null);
    }
  };

  const submitReject = async () => {
    if (!canWritePages || !reject || busy) return;
    const target = reject;
    const note = rejectNote.trim();
    setBusy({ id: target.id, action: "reject" });
    try {
      const rejected = await rejectKbProposal(
        config,
        kbId,
        target.id,
        note ? { note } : {},
      );
      setOverrides((prev) => ({ ...prev, [target.id]: rejected }));
      if (selectedProposalId === target.id) {
        deepSeqRef.current += 1;
        setDeepState({ status: "loaded", id: target.id, proposal: rejected });
      }
      setRebaseOutcomes((prev) => {
        if (!(target.id in prev)) return prev;
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      queue.refresh();
      setReject(null);
      setRejectNote("");
      onNotify(`已驳回提案「${resolveTitle(target)}」`, "info");
    } catch (e) {
      onNotify(Q.errMsg(e, "驳回提案失败"), "error");
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) => {
    const isExpanded = expanded.has(id);
    setExpanded(
      (s) => new Set(isExpanded ? [...s].filter((x) => x !== id) : [...s, id]),
    );
    if (isExpanded) {
      if (selectedProposalId === id) p.onSelectProposalId?.(undefined);
    } else {
      lastLocalSelectRef.current = id;
      p.onSelectProposalId?.(id);
    }
  };

  const delta = (a: number, d: number) => (
    <span className={`inline-flex shrink-0 gap-1.5 font-medium ${Q.CLS.mono}`}>
      <span className="text-emerald-700">+{a}</span>
      <span className="text-red-700">-{d}</span>
    </span>
  );

  const renderCopyButton = (key: string, value: string, label: string) => {
    const copied = copiedKey === key;
    return (
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="h-6 min-w-[60px] px-1.5 text-[11px] text-slate-600 hover:bg-white hover:text-slate-900"
        aria-label={label}
        onClick={() => copyText(key, value)}
      >
        {copied ? (
          <>
            <Check size={11} className="text-emerald-600" aria-hidden="true" />
            已复制
          </>
        ) : (
          <>
            <Copy size={11} aria-hidden="true" />
            复制
          </>
        )}
      </Button>
    );
  };

  const renderReturnActions = (
    item: KbProposal,
    emphasize: boolean,
    includeBoth = false,
  ) => {
    const canReturnScenario =
      Boolean(p.onOpenScenarioPage) && isScenarioPath(item.path);
    if (canReturnScenario) {
      return (
        <>
          <Button
            type="button"
            variant={emphasize ? "default" : "outline"}
            size="xs"
            className={cn("min-w-[82px]", !emphasize && "bg-white")}
            onClick={() => p.onOpenScenarioPage?.(item.path)}
          >
            <CornerUpLeft size={12} aria-hidden="true" />
            回到场景
          </Button>
          {includeBoth && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="min-w-[82px] bg-white"
              onClick={() => p.onNavigateWiki(item.path)}
            >
              <ArrowUpRight size={12} aria-hidden="true" />
              查看文档
            </Button>
          )}
        </>
      );
    }
    return (
      <Button
        type="button"
        variant={emphasize ? "default" : "outline"}
        size="xs"
        className={cn("min-w-[82px]", !emphasize && "bg-white")}
        onClick={() => p.onNavigateWiki(item.path)}
      >
        <ArrowUpRight size={12} aria-hidden="true" />
        查看文档
      </Button>
    );
  };

  const renderMergedBanner = (merged: KbProposal, inline: boolean) => (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2.5 border-emerald-200 bg-emerald-50/85 px-4 py-2.5 text-xs text-emerald-950 md:px-6",
        inline ? "border-t" : "border-b",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <CheckCircle2
          size={15}
          className="shrink-0 text-emerald-600"
          aria-hidden="true"
        />
        <span className="font-medium">
          已合入提案「{resolveTitle(merged)}」
        </span>
        {merged.appliedCommitSha && (
          <span
            title={merged.appliedCommitSha}
            className="rounded border border-emerald-200 bg-white px-1.5 py-0.5 font-mono text-[11px] text-emerald-800 tabular-nums"
          >
            提交 {shortSha(merged.appliedCommitSha)}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {renderReturnActions(merged, true, true)}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-7 text-emerald-700 hover:bg-emerald-100/80 hover:text-emerald-950"
          aria-label="关闭合入确认提示"
          onClick={() => setRecentMerged(null)}
        >
          <X size={13} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );

  const renderRebaseButton = (item: KbProposal, prominent: boolean) => {
    const isRebasing = busy?.id === item.id && busy.action === "rebase";
    return (
      <Button
        type="button"
        variant={prominent ? "default" : "outline"}
        size="xs"
        className={cn(
          "min-w-[94px]",
          prominent
            ? "bg-amber-600 text-white hover:bg-amber-700 active:bg-amber-800"
            : "bg-white",
        )}
        disabled={busy !== null}
        onClick={() => void rebase(item)}
      >
        {isRebasing ? (
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
        ) : (
          <GitBranch size={12} aria-hidden="true" />
        )}
        {isRebasing ? "变基中..." : "变基复核"}
      </Button>
    );
  };

  const renderOutcomeBanner = (
    item: KbProposal,
    outcome: RebaseOutcome,
    canAct: boolean,
    drift: number,
    staleCount: number,
    unresolvedCount: number,
  ) => {
    if (outcome.kind === "proposal_changed") {
      return (
        <div
          role="alert"
          aria-live="polite"
          className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle
              size={14}
              className="shrink-0 text-amber-600"
              aria-hidden="true"
            />
            <Badge variant="warning">提案已更新</Badge>
            <span className="font-mono text-[11px] text-amber-800">
              proposal_changed
            </span>
          </div>
          <p className="m-0 leading-relaxed text-amber-900">
            提案内容或候选分支已更新，请先核对最新差异后再批准合入
          </p>
          {(outcome.currentCandidateCommitSha || outcome.currentUpdatedAt) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-amber-800 tabular-nums">
              {outcome.currentCandidateCommitSha && (
                <span title={outcome.currentCandidateCommitSha}>
                  最新提交 {shortSha(outcome.currentCandidateCommitSha)}
                </span>
              )}
              {outcome.currentUpdatedAt && (
                <span title={formatFullTime(outcome.currentUpdatedAt)}>
                  更新时间 {formatRelativeTime(outcome.currentUpdatedAt)}
                </span>
              )}
            </div>
          )}
        </div>
      );
    }

    if (outcome.kind === "needs_rebase") {
      return (
        <div
          role="alert"
          aria-live="polite"
          className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <AlertTriangle
                size={14}
                className="shrink-0 text-amber-600"
                aria-hidden="true"
              />
              <Badge variant="warning">需先变基复核</Badge>
              <span className="font-mono text-[11px] text-amber-800">
                rebase_required
              </span>
            </div>
            <p className="m-0 leading-relaxed text-amber-900">
              候选分支基线已落后于当前主干，需先执行变基复核并核对更新后的差异，再批准合入。
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-amber-800 tabular-nums">
              {outcome.candidateBaseSha && (
                <span title={outcome.candidateBaseSha}>
                  候选基线 {shortSha(outcome.candidateBaseSha)}
                </span>
              )}
              {outcome.currentHeadSha && (
                <span title={outcome.currentHeadSha}>
                  主干 HEAD {shortSha(outcome.currentHeadSha)}
                </span>
              )}
            </div>
            {!outcome.currentHeadSha && outcome.message && (
              <div className="font-mono text-[11px] wrap-anywhere text-amber-800">
                {outcome.message}
              </div>
            )}
            {outcome.conflictFiles && outcome.conflictFiles.length > 0 && (
              <div className="mt-1.5 space-y-1">
                <div className="font-medium text-amber-900 tabular-nums">
                  涉及冲突文件（{outcome.conflictFiles.length}）：
                </div>
                <ul className="m-0 list-none space-y-1 p-0">
                  {outcome.conflictFiles.map((file) => (
                    <li
                      key={`${item.id}:need:${file}`}
                      className="flex flex-wrap items-center gap-1.5 rounded border border-amber-200 bg-white/80 px-2 py-1"
                    >
                      <code
                        title={file}
                        className="min-w-0 flex-1 truncate font-mono text-[11px] text-amber-950"
                      >
                        {middleTruncate(file, 44)}
                      </code>
                      {renderCopyButton(
                        `need:${item.id}:${file}`,
                        file,
                        `复制文件路径 ${file}`,
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {canAct && item.candidateBranch && (
            <div className="shrink-0">{renderRebaseButton(item, true)}</div>
          )}
        </div>
      );
    }

    if (outcome.kind === "dependency_drift") {
      return (
        <div
          role="alert"
          aria-live="polite"
          className="space-y-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-950"
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle
              size={14}
              className="shrink-0 text-red-600"
              aria-hidden="true"
            />
            <Badge variant="destructive">
              {outcome.code === "dependency_drift"
                ? "关联依赖已漂移"
                : "无法直接合入"}
            </Badge>
            {outcome.code && (
              <span className="font-mono text-[11px] text-red-800">
                {outcome.code}
              </span>
            )}
          </div>
          <p className="m-0 leading-relaxed wrap-anywhere text-red-900">
            {outcome.message}
          </p>
        </div>
      );
    }

    if (outcome.kind === "rebased_verified") {
      return (
        <div
          role="status"
          aria-live="polite"
          className="space-y-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-950"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">变基成功</Badge>
            <Badge variant="success">已复核</Badge>
            <span
              title={outcome.headSha}
              className="font-mono text-[11px] text-emerald-800 tabular-nums"
            >
              主干 HEAD {shortSha(outcome.headSha)}
            </span>
          </div>
          <p className="m-0 leading-relaxed text-emerald-900">
            候选分支已同步至最新主干且依赖校验通过，请审阅下方刷新后的差异并点击「批准合入」。
          </p>
        </div>
      );
    }

    if (outcome.kind === "rebased_deps_pending") {
      return (
        <div
          role="status"
          aria-live="polite"
          className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="warning">已变基 · 依赖待复核</Badge>
            <span
              title={outcome.headSha}
              className="font-mono text-[11px] text-amber-800 tabular-nums"
            >
              主干 HEAD {shortSha(outcome.headSha)}
            </span>
          </div>
          <p className="m-0 leading-relaxed text-amber-900">
            Git
            候选分支已同步至最新主干，但依赖或声明复核未全部通过，请在批准合入前逐项核对：
          </p>
          <ul className="m-0 list-disc space-y-0.5 pl-4 text-amber-900">
            {!outcome.dependenciesCurrent && (
              <li>
                候选文档校验或关联声明预检未通过，依赖状态与当前主干可能存在漂移。
              </li>
            )}
            {!outcome.reverifiedAt && (
              <li>服务端未记录复核时间戳，请人工复核完整变更内容。</li>
            )}
            {item.preflightSummary && drift > 0 && (
              <li className="tabular-nums">
                依据预检：共 {item.preflightSummary.totalClaims} 条声明，
                {staleCount > 0 ? `${staleCount} 条过期` : ""}
                {staleCount > 0 && unresolvedCount > 0 ? "、" : ""}
                {unresolvedCount > 0 ? `${unresolvedCount} 条未解析` : ""}。
              </li>
            )}
            {item.lintWarnings.map((w, i) => (
              <li key={`${item.id}:dep-lint:${w.code}:${w.target ?? i}`}>
                格式校验提醒：{w.message}
              </li>
            ))}
          </ul>
        </div>
      );
    }

    return (
      <div
        role="alert"
        aria-live="polite"
        className="space-y-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-950"
      >
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle
            size={14}
            className="shrink-0 text-red-600"
            aria-hidden="true"
          />
          <Badge variant="destructive">变基冲突</Badge>
          <span
            title={outcome.headSha}
            className="font-mono text-[11px] text-red-800 tabular-nums"
          >
            主干 HEAD {shortSha(outcome.headSha)}
          </span>
        </div>
        <p className="m-0 leading-relaxed text-red-900 tabular-nums">
          候选分支无法自动变基至最新主干，共 {outcome.conflictFiles.length}{" "}
          个文件存在合并冲突。已保留当前差异与审阅上下文，请先解决冲突或驳回后重新生成提案。
        </p>
        {outcome.conflictFiles.length > 0 && (
          <ul className="m-0 list-none space-y-1 p-0">
            {outcome.conflictFiles.map((file) => (
              <li
                key={`${item.id}:conflict:${file}`}
                className="flex flex-wrap items-center gap-1.5 rounded border border-red-200 bg-white px-2.5 py-1"
              >
                <code
                  title={file}
                  className="min-w-0 flex-1 truncate font-mono text-[11px] text-red-950"
                >
                  {middleTruncate(file, 44)}
                </code>
                {renderCopyButton(
                  `conflict:${item.id}:${file}`,
                  file,
                  `复制冲突文件路径 ${file}`,
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const renderItem = (rawItem: KbProposal, pinned = false) => {
    const item = mergeFreshProposal(rawItem);
    const isSelected = selectedProposalId === item.id;
    const exp = expanded.has(item.id);
    const isApproving = busy?.id === item.id && busy.action === "approve";
    const anyBusy = busy !== null;
    const title = resolveTitle(item);
    const [diffLines, add, del] = Q.parseDiff(item.diffText);
    const staleCount = item.preflightSummary?.staleCount ?? 0;
    const unresolvedCount = item.preflightSummary?.unresolvedCount ?? 0;
    const drift = staleCount + unresolvedCount;
    const closed = item.status === "open" ? null : CLOSED[item.status];
    const canAct = canWritePages && item.status === "open";
    const outcome = rebaseOutcomes[item.id];
    const isNeedsRebase = outcome?.kind === "needs_rebase";
    const showInlineMerged = recentMerged?.id === item.id;
    const canShowRowReturn =
      (item.status === "open" || item.status === "approved") &&
      !showInlineMerged;

    return (
      <div
        key={item.id}
        ref={isSelected ? selectedCardRef : undefined}
        className={cn(
          "bg-white transition-colors duration-150",
          isSelected && "bg-[#F8FBFF] ring-1 ring-inset ring-[#93C5FD]",
        )}
      >
        {pinned && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCEAFE] bg-[#EFF6FF] px-4 py-1.5 text-xs text-[#1E40AF] md:px-6">
            <div className="flex min-w-0 items-center gap-2">
              <span className="font-medium">已定位提案</span>
              <span
                title={item.id}
                className="font-mono text-[11px] text-[#3B5984] tabular-nums"
              >
                {middleTruncate(item.id, 32)}
              </span>
            </div>
            {p.onSelectProposalId && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-6 px-2 text-xs text-[#1E40AF] hover:bg-white/80"
                onClick={() => p.onSelectProposalId?.(undefined)}
              >
                返回列表
              </Button>
            )}
          </div>
        )}

        <div className={cn(Q.CLS.row, isSelected && "hover:bg-[#F3F8FF]")}>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {closed ? (
                Q.dot(closed[0], closed[1], closed[2])
              ) : (
                <Badge variant="warning">待审批</Badge>
              )}
              {item.candidateBranch && (
                <Badge variant="accent">
                  <GitBranch size={11} aria-hidden="true" />
                  候选分支隔离提案
                </Badge>
              )}
              {Q.pageLink(
                title,
                () => p.onNavigateWiki(item.path),
                "text-[13.5px]",
              )}
              <span
                title={item.path}
                className="truncate font-mono text-xs text-slate-500"
              >
                {middleTruncate(item.path, 48)}
              </span>
              {item.lintWarnings.length > 0 &&
                Q.dot(
                  "bg-amber-500",
                  <span className="tabular-nums">
                    {item.lintWarnings.length} 项格式提醒
                  </span>,
                  "font-medium text-amber-800",
                )}
              {drift > 0 &&
                Q.dot(
                  "bg-amber-500",
                  <span className="tabular-nums">{drift} 条依据待复核</span>,
                  "text-amber-800",
                )}
            </div>
            {item.summary.trim() && (
              <p className="text-[13px] text-slate-900">{item.summary}</p>
            )}
            {Q.meta([
              item.proposerEmail?.trim() || "Agent API Key",
              <span className={`${Q.CLS.mono} text-slate-400`}>
                {formatRelativeTime(item.createdAt)}
              </span>,
              (add > 0 || del > 0) && delta(add, del),
              item.appliedCommitSha && (
                <span
                  title={item.appliedCommitSha}
                  className={`${Q.CLS.mono} text-emerald-700`}
                >
                  合入 {shortSha(item.appliedCommitSha)}
                </span>
              ),
              item.reviewNote?.trim() && (
                <span className="truncate text-slate-600">
                  备注：{item.reviewNote}
                </span>
              ),
            ])}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="min-w-[84px] bg-white"
              aria-expanded={exp}
              onClick={() => toggle(item.id)}
            >
              <ChevronRight
                size={12}
                aria-hidden="true"
                className={cn(
                  "transition-transform duration-150",
                  exp && "rotate-90",
                )}
              />
              {exp ? "收起变更" : "查看变更"}
            </Button>
            {canShowRowReturn && renderReturnActions(item, false)}
            {canAct &&
              item.candidateBranch &&
              !isNeedsRebase &&
              renderRebaseButton(item, false)}
            {canAct && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="min-w-[60px] bg-white text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                disabled={anyBusy}
                data-agent-confirm={`驳回修订提案「${title}」（${item.path}）`}
                onClick={() => {
                  setRejectNote("");
                  setReject(item);
                }}
              >
                驳回
              </Button>
            )}
            {canAct && (
              <Button
                type="button"
                variant="default"
                size="xs"
                className="min-w-[92px]"
                disabled={anyBusy}
                data-agent-confirm={`批准并合入修订提案「${title}」（${item.path}）`}
                onClick={() => void approve(item)}
              >
                {isApproving ? (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Check size={12} aria-hidden="true" />
                )}
                {isApproving ? "合入中..." : "批准合入"}
              </Button>
            )}
          </div>
        </div>

        {item.candidateBranch && (
          <div className="space-y-2.5 border-t border-[#DCEAFE] bg-[#F5F9FF] px-4 py-2.5 text-xs text-[#1E3A5F] md:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
                <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-[#C7DCFF] bg-white px-2 py-0.5">
                  <GitBranch
                    size={12}
                    className="shrink-0 text-[#1B5FD6]"
                    aria-hidden="true"
                  />
                  <code
                    title={item.candidateBranch}
                    className="truncate font-mono text-[11px] text-[#142337]"
                  >
                    {middleTruncate(item.candidateBranch, 44)}
                  </code>
                </span>
                {renderCopyButton(
                  `branch:${item.id}`,
                  item.candidateBranch,
                  `复制候选分支 ${item.candidateBranch}`,
                )}
                {item.candidateCommitSha && (
                  <span
                    title={item.candidateCommitSha}
                    className="font-mono text-[11px] text-slate-600 tabular-nums"
                  >
                    提交 {shortSha(item.candidateCommitSha)}
                  </span>
                )}
                {item.candidateBaseSha && (
                  <span
                    title={item.candidateBaseSha}
                    className="font-mono text-[11px] text-slate-600 tabular-nums"
                  >
                    基线 {shortSha(item.candidateBaseSha)}
                  </span>
                )}
                {item.rebasedFromSha && (
                  <span
                    title={item.rebasedFromSha}
                    className="font-mono text-[11px] text-slate-600 tabular-nums"
                  >
                    原基线 {shortSha(item.rebasedFromSha)}
                  </span>
                )}
                {item.reverifiedAt && (
                  <span
                    title={formatFullTime(item.reverifiedAt)}
                    className="font-mono text-[11px] text-slate-500 tabular-nums"
                  >
                    复核时间 {formatRelativeTime(item.reverifiedAt)}
                  </span>
                )}
              </div>
              {(!outcome || outcome.kind === "proposal_changed") && (
                <div className="flex shrink-0 items-center gap-1.5">
                  {item.reverifiedAt ? (
                    <Badge variant="success">已复核</Badge>
                  ) : item.rebasedFromSha ? (
                    <Badge variant="warning">已变基 · 依赖待复核</Badge>
                  ) : (
                    item.status === "open" && (
                      <Badge variant="outline">待变基复核</Badge>
                    )
                  )}
                </div>
              )}
            </div>

            {outcome &&
              renderOutcomeBanner(
                item,
                outcome,
                canAct,
                drift,
                staleCount,
                unresolvedCount,
              )}
          </div>
        )}

        {!item.candidateBranch && outcome && (
          <div className="border-t border-slate-200 bg-slate-50/50 px-4 py-2.5 md:px-6">
            {renderOutcomeBanner(
              item,
              outcome,
              canAct,
              drift,
              staleCount,
              unresolvedCount,
            )}
          </div>
        )}

        {showInlineMerged && renderMergedBanner(recentMerged, true)}

        {exp && (
          <div className="border-t border-slate-200 bg-white">
            {item.lintWarnings.length > 0 && (
              <div className="flex flex-col gap-1 border-b border-amber-200 bg-amber-50/50 px-4 py-2 text-xs text-amber-800 md:px-6">
                {item.lintWarnings.map((w, i) => (
                  <div
                    key={`${item.id}-${w.code}-${w.target ?? i}`}
                    className="flex items-center gap-1.5"
                  >
                    <AlertTriangle
                      size={12}
                      className="shrink-0 text-amber-500"
                      aria-hidden="true"
                    />
                    <span>{w.message}</span>
                  </div>
                ))}
              </div>
            )}
            {item.preflightSummary && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-100 bg-slate-50/70 px-4 py-1.5 text-xs text-slate-600 tabular-nums md:px-6">
                <span>声明预检：共 {item.preflightSummary.totalClaims} 条</span>
                <span
                  className={
                    staleCount > 0
                      ? "font-medium text-amber-800"
                      : "text-slate-500"
                  }
                >
                  过期 {staleCount}
                </span>
                <span
                  className={
                    unresolvedCount > 0
                      ? "font-medium text-amber-800"
                      : "text-slate-500"
                  }
                >
                  未解析 {unresolvedCount}
                </span>
              </div>
            )}
            <div
              className={`flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-1.5 text-slate-500 md:px-6 ${Q.CLS.mono}`}
            >
              <span title={item.path} className="truncate">
                {item.path}
              </span>
              {delta(add, del)}
            </div>
            <Q.DiffView
              lines={diffLines}
              keyPrefix={item.id}
              lineNums
              cls="max-h-[380px] py-1.5 text-xs leading-relaxed"
              empty="无文本差异内容。"
            />
          </div>
        )}
      </div>
    );
  };

  const listItems = queue.data?.items ?? [];
  const selectedInList = Boolean(
    selectedProposalId && listItems.some((it) => it.id === selectedProposalId),
  );
  const pinnedDeepProposal =
    selectedProposalId &&
    !selectedInList &&
    deepState.status === "loaded" &&
    deepState.id === selectedProposalId
      ? deepState.proposal
      : null;
  const showDeepLoading =
    Boolean(selectedProposalId) &&
    !selectedInList &&
    deepState.status === "loading" &&
    deepState.id === selectedProposalId;
  const showDeepError =
    Boolean(selectedProposalId) &&
    !selectedInList &&
    deepState.status === "error" &&
    deepState.id === selectedProposalId;
  const mergedRenderedInline = Boolean(
    recentMerged &&
    (listItems.some((it) => it.id === recentMerged.id) ||
      pinnedDeepProposal?.id === recentMerged.id),
  );
  const showTopMergedBanner = Boolean(recentMerged && !mergedRenderedInline);
  const hasTopContext = Boolean(
    pinnedDeepProposal ||
    showDeepLoading ||
    showDeepError ||
    showTopMergedBanner,
  );

  return (
    <>
      {queue.toolbar(
        Q.filterSelect(
          filter,
          setFilter,
          [
            ["open", "待审批"],
            ["all", "全部状态"],
            ["approved", "已合并"],
            ["rejected", "已驳回"],
            ["superseded", "已替代"],
          ],
          "按状态筛选修订提案",
          "h-9 w-30",
        ),
      )}

      {showTopMergedBanner &&
        recentMerged &&
        renderMergedBanner(recentMerged, false)}

      {showDeepLoading && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-[#DCEAFE] bg-[#F5F9FF] px-4 py-3 text-xs text-[#1E3A5F] md:px-6"
        >
          <Loader2
            size={14}
            className="animate-spin text-[#1B5FD6]"
            aria-hidden="true"
          />
          <span>正在加载定位提案详情...</span>
        </div>
      )}

      {showDeepError && deepState.status === "error" && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50/80 px-4 py-3.5 text-xs text-amber-950 md:px-6"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertTriangle
              size={16}
              className="mt-0.5 shrink-0 text-amber-600"
              aria-hidden="true"
            />
            <div className="min-w-0 space-y-0.5">
              <div className="text-[13px] font-semibold text-amber-950">
                未找到该提案或无权查看
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-amber-900">
                <span
                  title={deepState.id}
                  className="font-mono text-[11px] tabular-nums"
                >
                  提案 ID：{middleTruncate(deepState.id, 36)}
                </span>
                {deepState.message &&
                  deepState.message !== "未找到该提案或无权查看" && (
                    <span className="truncate">{deepState.message}</span>
                  )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="min-w-[68px] bg-white"
              onClick={() => setDeepRetry((n) => n + 1)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              重试
            </Button>
            {p.onSelectProposalId && (
              <Button
                type="button"
                variant="default"
                size="xs"
                className="min-w-[96px]"
                onClick={() => p.onSelectProposalId?.(undefined, true)}
              >
                返回提案列表
              </Button>
            )}
          </div>
        </div>
      )}

      {pinnedDeepProposal && (
        <div className="border-b border-slate-200">
          {renderItem(pinnedDeepProposal, true)}
        </div>
      )}

      {queue.failure ? (
        queue.failure
      ) : !queue.data && queue.loading ? (
        <PageLoading label="正在加载修订提案" />
      ) : listItems.length > 0 ? (
        <div className="divide-y divide-slate-200">
          {listItems.map((it) => renderItem(it, false))}
        </div>
      ) : hasTopContext ? (
        <div className="flex flex-col items-center gap-2 px-4 py-6 text-center text-xs text-slate-500 md:px-6">
          <span>
            {queue.query
              ? "当前搜索条件下没有其他修订提案"
              : filter === "open"
                ? "当前筛选下暂无其他待审批提案"
                : "当前状态下没有其他提案"}
          </span>
          {queue.query && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={queue.reset}
            >
              清空搜索
            </Button>
          )}
        </div>
      ) : (
        queue.state
      )}

      <AD.AlertDialog
        open={conflict !== null}
        onOpenChange={(o) => !o && !busy && setConflict(null)}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>检测到文档版本冲突</AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            文档「{conflict?.path ?? ""}
            」在提案提交后已有新版本。是否强制覆盖并合入此提案？
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose disabled={busy !== null}>
              取消
            </AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`强制覆盖并合入修订提案「${conflict ? resolveTitle(conflict) : ""}」（${conflict?.path ?? ""}）`}
              onClick={() => {
                const t = conflict;
                setConflict(null);
                if (t) void approve(t, true);
              }}
            >
              强制合入
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>

      <D.Dialog
        open={reject !== null}
        onOpenChange={(o) => {
          if (!o && !busy) {
            setReject(null);
            setRejectNote("");
          }
        }}
      >
        <D.DialogBackdrop />
        <D.DialogContent className="max-w-md">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <D.DialogTitle>驳回修订提案</D.DialogTitle>
              {reject && (
                <D.DialogDescription>
                  {resolveTitle(reject)}
                </D.DialogDescription>
              )}
            </div>
            <D.DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭驳回提案弹窗"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </D.DialogClose>
          </div>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submitReject();
            }}
          >
            <Field name="note">
              <FieldLabel>驳回说明（可选）</FieldLabel>
              <Textarea
                rows={3}
                value={rejectNote}
                disabled={busy !== null}
                onValueChange={setRejectNote}
                placeholder="填写需要补充或修正的原因..."
              />
            </Field>
            <div className="mt-1 flex justify-end gap-2">
              <D.DialogClose
                render={
                  <Button variant="ghost" size="sm" disabled={busy !== null} />
                }
              >
                取消
              </D.DialogClose>
              <Button
                type="submit"
                variant="destructive"
                size="sm"
                className="min-w-[88px]"
                disabled={busy !== null}
                data-agent-confirm={`确认驳回修订提案「${reject ? resolveTitle(reject) : ""}」（${reject?.path ?? ""}）`}
              >
                {busy?.action === "reject" && (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
                {busy?.action === "reject" ? "提交中..." : "确认驳回"}
              </Button>
            </div>
          </form>
        </D.DialogContent>
      </D.Dialog>
    </>
  );
}
