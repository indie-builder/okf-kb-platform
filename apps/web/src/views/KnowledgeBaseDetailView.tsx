import { useQueryClient } from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import * as P from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import * as Col from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/lib/auth-context";
import { invalidateKbData, qk } from "@/lib/queries";
import {
  KB_VIEW_LABELS,
  type KbSubView,
  type SearchOptions,
} from "@/lib/router";
import { useUnsavedChanges } from "@/lib/unsaved";
import { cn } from "@/lib/utils";
import type * as T from "@/types";

const lv = <P, K extends string>(
  fn: () => Promise<Record<K, ComponentType<P>>>,
  k: K,
) => lazy(() => fn().then((m) => ({ default: m[k] })));

const AuditsView = lv(() => import("@/views/AuditsView"), "AuditsView");
const EvalsView = lv(() => import("@/views/EvalsView"), "EvalsView");
const LedgersView = lv(() => import("@/views/LedgersView"), "LedgersView");
const CrossKbChatView = lv(
  () => import("@/views/CrossKbChatView"),
  "CrossKbChatView",
);
const ScenariosView = lv(
  () => import("@/views/ScenariosView"),
  "ScenariosView",
);
const GraphView = lv(() => import("@/views/GraphView"), "GraphView");
const KnowledgeRequestsView = lv(
  () => import("@/views/KnowledgeRequestsView"),
  "KnowledgeRequestsView",
);
const KbSearchLabView = lv(
  () => import("@/views/KbSearchLabView"),
  "KbSearchLabView",
);
const ExternalSyncPanel = lv(
  () => import("@/components/ExternalSyncPanel"),
  "ExternalSyncPanel",
);
const SourcesJobsView = lv(
  () => import("@/views/SourcesJobsView"),
  "SourcesJobsView",
);
const WikiView = lv(() => import("@/views/WikiView"), "WikiView");

const { PageSettingRow: Row, PageSettingSection: Section } = P;
const itemsOf = (s: string) =>
  s.split("|").map((x) => {
    const [value = "", label = ""] = x.split(":");
    return { value, label };
  });
const MODE_ITEMS = itemsOf("hybrid:混合库|docs:文档库|code:代码库");
const LANG_ITEMS = itemsOf(
  "zh-CN:简体中文|zh-TW:繁體中文|en:English|ja:日本語|ko:한국어",
);
const QA_MODES = itemsOf("auto:自动|code:代码研发|docs:文档业务");
const MAX_PINNED = 12;

const nonEmpty = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
const normLang = (l: string) =>
  LANG_ITEMS.some((i) => i.value === l) ? l : "zh-CN";
const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;

const toDraft = (kb: T.KnowledgeBase) => ({
  name: kb.name,
  desc: kb.description ?? "",
  mode: kb.mode,
  lang: normLang(kb.language),
  protectStablePages: Boolean(kb.protectStablePages),
  profileMode: kb.qaConfig?.profileMode ?? ("auto" as T.KbQaProfileMode),
  welcomeTitle: kb.qaConfig?.welcomeTitle ?? "",
  welcomeSubtitle: kb.qaConfig?.welcomeSubtitle ?? "",
  pinnedText: (kb.qaConfig?.pinnedQuestions ?? []).join("\n"),
  autoStarters: kb.qaConfig?.autoStarterQuestions ?? true,
  answerTemplate: kb.qaConfig?.answerTemplate ?? "",
  defaultStrict: kb.qaConfig?.defaultStrictCitation ?? false,
  customInstructions: kb.qaConfig?.customInstructions ?? "",
});
type KbDraft = ReturnType<typeof toDraft>;

const isDraftEqual = (a: KbDraft, b: KbDraft) =>
  a.name.trim() === b.name.trim() &&
  a.desc.trim() === b.desc.trim() &&
  a.mode === b.mode &&
  a.lang === b.lang &&
  a.protectStablePages === b.protectStablePages &&
  JSON.stringify(toQaConfig(a)) === JSON.stringify(toQaConfig(b));

function toQaConfig(d: KbDraft): T.KbQaConfig {
  const pinned = nonEmpty(d.pinnedText).slice(0, MAX_PINNED);
  const pick = <K extends keyof T.KbQaConfig>(k: K, v: string) =>
    v.trim() ? { [k]: v.trim() } : {};
  return {
    profileMode: d.profileMode,
    ...pick("welcomeTitle", d.welcomeTitle),
    ...pick("welcomeSubtitle", d.welcomeSubtitle),
    ...(pinned.length ? { pinnedQuestions: pinned } : {}),
    autoStarterQuestions: d.autoStarters,
    ...pick("answerTemplate", d.answerTemplate),
    defaultStrictCitation: d.defaultStrict,
    ...pick("customInstructions", d.customInstructions),
  };
}

const SubViewFallback = () => (
  <div className="flex h-full min-h-0 flex-1 flex-col bg-surface">
    <div className="flex h-[54px] shrink-0 items-center justify-between border-b border-border-subtle px-6">
      <div className="flex items-center gap-2.5">
        <Skeleton className="size-4 rounded-[5px]" />
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-4 w-16 rounded-[5px]" />
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className="h-7 w-20 rounded-[6px]" />
        <Skeleton className="h-7 w-7 rounded-[6px]" />
      </div>
    </div>
    <div className="flex min-h-0 flex-1 gap-6 p-6">
      <div className="flex w-56 shrink-0 flex-col gap-2.5">
        {["h-8 w-full", "h-5 w-4/5", "h-5 w-3/4", "h-5 w-5/6", "h-5 w-2/3"].map(
          (c) => (
            <Skeleton key={c} className={c} />
          ),
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        {[
          "h-7 w-2/5",
          "h-4 w-3/4",
          "h-4 w-full",
          "h-4 w-5/6",
          "mt-2 h-32 w-full rounded-[12px]",
        ].map((c) => (
          <Skeleton key={c} className={c} />
        ))}
      </div>
    </div>
  </div>
);

const ConfirmContent = (p: {
  title: string;
  desc: string;
  cancel: string;
  ok: string;
  agent?: string;
  onOk: () => void;
}) => (
  <>
    <AD.AlertDialogBackdrop />
    <AD.AlertDialogContent>
      <AD.AlertDialogTitle>{p.title}</AD.AlertDialogTitle>
      <AD.AlertDialogDescription>{p.desc}</AD.AlertDialogDescription>
      <div className="mt-2 flex justify-end gap-2">
        <AD.AlertDialogClose>{p.cancel}</AD.AlertDialogClose>
        <AD.AlertDialogClose
          value="confirm"
          destructive
          data-agent-confirm={p.agent}
          onClick={p.onOk}
        >
          {p.ok}
        </AD.AlertDialogClose>
      </div>
    </AD.AlertDialogContent>
  </>
);

interface KnowledgeBaseDetailViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  kb: T.KnowledgeBase;
  kbs: T.KnowledgeBase[];
  activeView: Exclude<KbSubView, "integrations">;
  searchQuery?: string;
  searchOptions?: SearchOptions;
  requestedPage?: string;
  scenarioReview?: boolean;
  onScenarioChange: (
    path?: string,
    query?: string,
    review?: boolean,
    replace?: boolean,
  ) => void;
  requestedSection?: string;
  openProvenance?: boolean;
  connectionId?: string;
  jobId?: string;
  activeJobId?: string | null;
  completedJob?: { jobIds: string[]; seq: number } | null;
  completedJobIds?: ReadonlySet<string>;
  onJobCompleted?: (jobId: string) => void;
  blockedJobs?: ReadonlyMap<string, "denied" | "not_found">;
  onBlockJob?: (jobId: string, reason: "denied" | "not_found") => void;
  onClearBlockedJobs?: (jobIds?: readonly string[]) => void;
  kbAccessDenied?: boolean;
  onRetryKbAccess?: () => void;
  onKbAccessDenied?: () => void;
  proposalId?: string;
  auditId?: string;
  onSelectProposalId?: (proposalId?: string, replace?: boolean) => void;
  onSelectAuditId?: (auditId?: string, replace?: boolean) => void;
  onOpenProposal?: (proposalId: string) => void;
  onOpenAudit?: (auditId?: string) => void;
  evalTab?: "routing" | "benchmark";
  runId?: string;
  taskId?: string;
  arm?: string;
  onSyncEvalsRoute?: (
    params: {
      evalTab?: "routing" | "benchmark";
      runId?: string;
      taskId?: string;
      arm?: string;
    },
    replace?: boolean,
  ) => void;
  onOpenEvals?: (params?: {
    evalTab?: "routing" | "benchmark";
    runId?: string;
    taskId?: string;
    arm?: string;
  }) => void;
  ledgerId?: string;
  scenarioPath?: string;
  onSyncLedgersRoute?: (
    params: { ledgerId?: string; scenarioPath?: string },
    replace?: boolean,
  ) => void;
  onOpenLedgers?: (scenarioPath?: string) => void;
  onOpenSources: (connectionId?: string) => void;
  highlightFeedbackId?: string | null;
  requestedSessionId?: string;
  immersive: boolean;
  onToggleImmersive: () => void;
  onNavigateView: (view: KbSubView, targetId?: string) => void;
  onSearchFullText: (query: string) => void;
  onSyncSearchQuery: (query: string, options?: SearchOptions) => void;
  onSyncAskSession?: (sessionId?: string, replace?: boolean) => void;
  onExpandToCrossKbChat: (kbId: string) => void;
  onOpenWikiPage: (p: string, s?: string, prov?: boolean) => void;
  onOpenExternalWikiPage?: (kbId: string, p: string, s?: string) => void;
  onOpenExternalScenario?: (kbId: string, pagePath?: string) => void;
  graphMode?: "links" | "business";
  graphScope?: "kb" | "workspace";
  graphRoot?: string;
  graphDepth?: number;
  impactTarget?: string;
  impactKind?: string;
  impactDirection?: "reverse" | "forward" | "both";
  impactDepth?: number;
  onSyncGraphRoute?: (
    mode: "links" | "business",
    scope: "kb" | "workspace",
    extras?: {
      root?: string;
      depth?: number;
      target?: string;
      targetKind?: string;
      direction?: "reverse" | "forward" | "both";
      impactDepth?: number;
    },
  ) => void;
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
  onJumpToKbJobs: (kbId: string, feedbackId?: string) => void;
  onJumpToKbSources: (kbId: string) => void;
  onSyncWikiPath?: (pagePath: string, title?: string) => void;
  myRequests?: boolean;
  requestId?: string;
  onRequestScope: (mine: boolean, open?: boolean, requestId?: string) => void;
  onSelectRequestId?: (requestId?: string, replace?: boolean) => void;
  onOpenProposalCountChange?: (count: number) => void;
  onKbUpdated: () => Promise<void>;
  onKbDeleted: () => Promise<void>;
  onBadgesChanged: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function KnowledgeBaseDetailView(props: KnowledgeBaseDetailViewProps) {
  const {
    config,
    workspace,
    kb,
    activeView,
    onNavigateView,
    onKbUpdated,
    onNotify,
  } = props;
  const queryClient = useQueryClient();
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canUpdate = hasPermission("kb:update");
  const canDelete = hasPermission("kb:delete");
  const canWrite = hasPermission("page:write");

  const [draft, setDraft] = useState(() => toDraft(kb));
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const syncedKbIdRef = useRef(kb.id);
  const syncedBaseRef = useRef<KbDraft>(toDraft(kb));
  const [ui, setUi] = useState({
    advOpen: false,
    saving: false,
    reindexing: false,
    reindexMsg: null as string | null,
    copiedId: false,
  });
  const setU = (p: Partial<typeof ui>) => setUi((s) => ({ ...s, ...p }));
  const patch = (p: Partial<KbDraft>) =>
    setDraft((d) => {
      const next = { ...d, ...p };
      draftRef.current = next;
      return next;
    });
  const resetDraft = useCallback(() => {
    const next = toDraft(kb);
    syncedBaseRef.current = next;
    draftRef.current = next;
    setDraft(next);
  }, [kb]);

  const guard = useCallback(
    async (fn: () => Promise<void>, fb: string) => {
      try {
        await fn();
      } catch (e) {
        onNotify(errMsg(e, fb), "error");
      }
    },
    [onNotify],
  );

  useEffect(() => {
    const next = toDraft(kb);
    if (kb.id !== syncedKbIdRef.current) {
      syncedKbIdRef.current = kb.id;
      syncedBaseRef.current = next;
      draftRef.current = next;
      setDraft(next);
      setUi((s) => ({
        ...s,
        reindexMsg: null,
      }));
      return;
    }
    const prevBase = syncedBaseRef.current;
    syncedBaseRef.current = next;
    setDraft((cur) => {
      const merged = isDraftEqual(cur, prevBase) ? next : cur;
      draftRef.current = merged;
      return merged;
    });
  }, [kb]);

  const base = toDraft(kb);
  const isDirty = canUpdate && !isDraftEqual(draft, base);

  useUnsavedChanges(
    activeView === "settings" && isDirty ? `「${kb.name}」的知识库设置` : null,
  );
  useEffect(() => {
    if (activeView !== "settings") resetDraft();
  }, [activeView, resetDraft]);

  const saveSettings = useCallback(async () => {
    const submitted = draftRef.current;
    if (!canUpdate || !submitted.name.trim() || !isDirty || ui.saving) return;
    setUi((s) => ({ ...s, saving: true }));
    await guard(async () => {
      const updated = await api.updateKb(config, kb.id, {
        name: submitted.name.trim(),
        description: submitted.desc.trim(),
        mode: submitted.mode,
        language: submitted.lang.trim() || "zh-CN",
        protectStablePages: submitted.protectStablePages,
        qaConfig: toQaConfig(submitted),
      });
      const next = toDraft(updated);
      syncedBaseRef.current = next;
      setDraft((cur) => {
        const merged: KbDraft = {
          name: cur.name === submitted.name ? next.name : cur.name,
          desc: cur.desc === submitted.desc ? next.desc : cur.desc,
          mode: cur.mode === submitted.mode ? next.mode : cur.mode,
          lang: cur.lang === submitted.lang ? next.lang : cur.lang,
          protectStablePages:
            cur.protectStablePages === submitted.protectStablePages
              ? next.protectStablePages
              : cur.protectStablePages,
          profileMode:
            cur.profileMode === submitted.profileMode
              ? next.profileMode
              : cur.profileMode,
          welcomeTitle:
            cur.welcomeTitle === submitted.welcomeTitle
              ? next.welcomeTitle
              : cur.welcomeTitle,
          welcomeSubtitle:
            cur.welcomeSubtitle === submitted.welcomeSubtitle
              ? next.welcomeSubtitle
              : cur.welcomeSubtitle,
          pinnedText:
            cur.pinnedText === submitted.pinnedText
              ? next.pinnedText
              : cur.pinnedText,
          autoStarters:
            cur.autoStarters === submitted.autoStarters
              ? next.autoStarters
              : cur.autoStarters,
          answerTemplate:
            cur.answerTemplate === submitted.answerTemplate
              ? next.answerTemplate
              : cur.answerTemplate,
          defaultStrict:
            cur.defaultStrict === submitted.defaultStrict
              ? next.defaultStrict
              : cur.defaultStrict,
          customInstructions:
            cur.customInstructions === submitted.customInstructions
              ? next.customInstructions
              : cur.customInstructions,
        };
        draftRef.current = merged;
        return merged;
      });
      await queryClient.cancelQueries({
        queryKey: qk.kbQaProfile(config, kb.id),
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbQaProfile(config, kb.id),
        }),
        onKbUpdated(),
      ]);
      onNotify("知识库配置已更新", "success");
    }, "更新知识库配置失败");
    setUi((s) => ({ ...s, saving: false }));
  }, [
    canUpdate,
    config,
    guard,
    isDirty,
    kb.id,
    onKbUpdated,
    onNotify,
    queryClient,
    ui.saving,
  ]);

  useEffect(() => {
    if (activeView !== "settings" || !canUpdate) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeView, canUpdate, saveSettings]);

  const onCopyId = () =>
    guard(async () => {
      await navigator.clipboard.writeText(kb.id);
      setU({ copiedId: true });
      onNotify("已复制知识库 ID", "success");
      window.setTimeout(() => setUi((s) => ({ ...s, copiedId: false })), 1800);
    }, "复制失败，请检查剪贴板权限");

  const onExport = () =>
    guard(async () => {
      const b = await api.exportOkf(config, kb.id);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(b, null, 2)], { type: "application/json" }),
      );
      Object.assign(document.createElement("a"), {
        href: url,
        download: `${kb.slug || kb.id}-kb-export.json`,
      }).click();
      URL.revokeObjectURL(url);
      onNotify(`已导出知识包（共 ${b.files.length} 个文件）`, "success");
    }, "导出知识包失败");

  const onDelete = () =>
    guard(async () => {
      await api.deleteKb(config, kb.id);
      onNotify(`已删除知识库「${kb.name}」`, "info");
      await props.onKbDeleted();
    }, "删除知识库失败");

  const onReindex = async () => {
    if (!canWrite || ui.reindexing) return;
    setU({ reindexing: true });
    await guard(async () => {
      const r = await api.reindexKnowledgeBase(config, kb.id);
      await queryClient.cancelQueries({ queryKey: qk.kb(config, kb.id) });
      await invalidateKbData(queryClient, config, kb.id, kb.workspaceId);
      const msg = `已重建 ${r.pageCount} 篇文档、${r.sectionCount} 个章节的检索索引`;
      setU({ reindexMsg: msg });
      onNotify(msg, "success");
    }, "重建检索索引失败");
    setU({ reindexing: false });
  };

  const wrap = (key: string, label: string, node: ReactNode) => (
    <ErrorBoundary resetKey={`${key}:${kb.id}`} label={label}>
      <Suspense fallback={<SubViewFallback />}>{node}</Suspense>
    </ErrorBoundary>
  );
  const shared = { config, kb, onNotify };

  if (activeView === "scenarios")
    return wrap(
      "scenarios",
      "业务场景",
      <ScenariosView
        {...shared}
        key={kb.id}
        canWrite={canWrite}
        page={props.requestedPage}
        query={props.searchQuery ?? ""}
        review={!!props.scenarioReview}
        onChange={props.onScenarioChange}
        onOpenPage={props.onOpenWikiPage}
        onOpenExternalWikiPage={props.onOpenExternalWikiPage}
        onOpenExternalScenario={props.onOpenExternalScenario}
        onOpenAudit={props.onOpenAudit}
        onOpenProposal={props.onOpenProposal}
        onOpenEvals={props.onOpenEvals}
        onOpenLedgers={props.onOpenLedgers}
        onOpenBusinessGraph={props.onOpenBusinessGraph}
        onOpenGraphImpact={props.onOpenGraphImpact}
        onView={onNavigateView}
        onUpdated={onKbUpdated}
        onRequested={() => {
          props.onBadgesChanged();
          props.onRequestScope(true, true);
        }}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );
  if (activeView === "graph")
    return wrap(
      "graph",
      "知识图谱",
      <GraphView
        key={kb.id}
        {...shared}
        initialMode={props.graphMode}
        initialScope={props.graphScope}
        initialRoot={props.graphRoot}
        initialDepth={props.graphDepth}
        initialTarget={props.impactTarget}
        initialTargetKind={props.impactKind}
        initialDirection={props.impactDirection}
        initialImpactDepth={props.impactDepth}
        onSyncGraphRoute={props.onSyncGraphRoute}
        onOpenInWiki={props.onOpenWikiPage}
        onOpenWikiPage={(pagePath, section) =>
          props.onOpenWikiPage(pagePath, section)
        }
        onOpenScenarioPage={(pagePath) =>
          props.onScenarioChange(pagePath, "", false)
        }
        onOpenExternalWikiPage={props.onOpenExternalWikiPage}
        onOpenExternalScenario={props.onOpenExternalScenario}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );
  if (activeView === "requests")
    return wrap(
      "requests",
      "知识需求",
      <KnowledgeRequestsView
        {...shared}
        key={kb.id}
        canReply={canWrite}
        mine={props.myRequests}
        selectedRequestId={props.requestId}
        onSelectRequestId={props.onSelectRequestId}
        onScopeChange={(mine, requestId) =>
          props.onRequestScope(mine, false, requestId)
        }
        onOpenPage={props.onOpenWikiPage}
        onChanged={props.onBadgesChanged}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );
  if (activeView === "search")
    return wrap(
      "search",
      "知识检索",
      <KbSearchLabView
        key={kb.id}
        config={config}
        workspace={workspace}
        kb={kb}
        initialQuery={props.searchQuery}
        options={props.searchOptions}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
        onNotify={onNotify}
        onRequested={() => {
          props.onBadgesChanged();
          props.onRequestScope(true, true);
        }}
        onQueryExecuted={props.onSyncSearchQuery}
        onOpenInWiki={props.onOpenWikiPage}
      />,
    );
  if (activeView === "wiki")
    return wrap(
      "wiki",
      "文档",
      <WikiView
        key={kb.id}
        {...shared}
        requestedPath={props.requestedPage}
        requestedSection={props.requestedSection}
        openProvenance={props.openProvenance}
        immersive={props.immersive}
        onToggleImmersive={props.onToggleImmersive}
        onPathChange={props.onSyncWikiPath}
        onSearchFullText={props.onSearchFullText}
        onAddContent={onNavigateView}
        onPagesChanged={onKbUpdated}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );

  if (activeView === "ask")
    return wrap(
      "ask",
      "知识问答",
      <CrossKbChatView
        key={kb.id}
        config={config}
        workspace={workspace}
        kbs={props.kbs}
        lockedKbId={kb.id}
        requestedKbId={kb.id}
        requestedSessionId={props.requestedSessionId}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
        onSyncChatRoute={(n, r) => props.onSyncAskSession?.(n.sessionId, r)}
        onExpandToCrossKb={props.onExpandToCrossKbChat}
        onJumpToCitation={(id, p, s) =>
          id === kb.id
            ? props.onOpenWikiPage(p, s)
            : props.onOpenExternalWikiPage?.(id, p, s)
        }
        onJumpToKbJobs={props.onJumpToKbJobs}
        onJumpToKbSources={props.onJumpToKbSources}
        onNotify={onNotify}
      />,
    );

  if (activeView === "sync")
    return wrap(
      "sync",
      KB_VIEW_LABELS.sync,
      <ExternalSyncPanel
        key={props.connectionId ?? kb.id}
        connectionId={props.connectionId}
        onShowAll={() => onNavigateView("sync")}
        {...shared}
        onNavigateJobs={(id) => onNavigateView("jobs", id)}
        onOpenSources={props.onOpenSources}
      />,
    );

  if (activeView === "audits")
    return wrap(
      "audits",
      KB_VIEW_LABELS.audits,
      <AuditsView
        key={kb.id}
        config={config}
        kb={kb}
        canWrite={canWrite}
        selectedAuditId={props.auditId}
        onSelectAuditId={props.onSelectAuditId}
        onOpenProposal={(proposalId) =>
          props.onOpenProposal
            ? props.onOpenProposal(proposalId)
            : onNavigateView("review", proposalId)
        }
        onOpenRequests={() => onNavigateView("requests")}
        onOpenScenarioPage={(pagePath) =>
          props.onScenarioChange(pagePath, "", false)
        }
        onOpenExternalScenario={props.onOpenExternalScenario}
        onOpenExternalWikiPage={props.onOpenExternalWikiPage}
        onOpenWikiPage={(pagePath, section) =>
          props.onOpenWikiPage(pagePath, section)
        }
        onBadgesChanged={props.onBadgesChanged}
        onNotify={onNotify}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );

  if (activeView === "evals")
    return wrap(
      "evals",
      KB_VIEW_LABELS.evals,
      <EvalsView
        key={kb.id}
        config={config}
        kb={kb}
        canWrite={canWrite}
        initialTab={props.evalTab}
        selectedRunId={props.runId}
        selectedTaskId={props.taskId}
        selectedArm={props.arm}
        onSyncRoute={props.onSyncEvalsRoute}
        onOpenScenarioPage={(pagePath) =>
          props.onScenarioChange(pagePath, "", false)
        }
        onOpenExternalScenario={props.onOpenExternalScenario}
        onOpenWikiPage={(pagePath, section) =>
          props.onOpenWikiPage(pagePath, section)
        }
        onOpenExternalWikiPage={props.onOpenExternalWikiPage}
        onNotify={onNotify}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );

  if (activeView === "ledgers")
    return wrap(
      "ledgers",
      KB_VIEW_LABELS.ledgers,
      <LedgersView
        key={kb.id}
        config={config}
        kb={kb}
        selectedLedgerId={props.ledgerId}
        initialScenarioPath={props.scenarioPath}
        onSyncRoute={props.onSyncLedgersRoute}
        onOpenScenarioPage={(pagePath) =>
          props.onScenarioChange(pagePath, "", false)
        }
        onOpenExternalScenario={props.onOpenExternalScenario}
        onOpenWikiPage={(pagePath, section) =>
          props.onOpenWikiPage(pagePath, section)
        }
        onOpenExternalWikiPage={props.onOpenExternalWikiPage}
        onOpenRequests={(mine, requestId) =>
          props.onRequestScope(Boolean(mine), true, requestId)
        }
        onNotify={onNotify}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
      />,
    );

  if (activeView !== "settings")
    return wrap(
      activeView,
      KB_VIEW_LABELS[activeView],
      <SourcesJobsView
        key={props.connectionId ?? activeView}
        {...shared}
        kbs={props.kbs}
        section={activeView}
        connectionId={props.connectionId}
        jobId={props.jobId}
        activeJobId={props.activeJobId}
        completedJob={props.completedJob}
        completedJobIds={props.completedJobIds}
        onJobCompleted={props.onJobCompleted}
        blockedJobs={props.blockedJobs}
        onBlockJob={props.onBlockJob}
        onClearBlockedJobs={props.onClearBlockedJobs}
        kbAccessDenied={props.kbAccessDenied}
        onRetryKbAccess={props.onRetryKbAccess}
        onKbAccessDenied={props.onKbAccessDenied}
        selectedProposalId={props.proposalId}
        onSelectProposalId={props.onSelectProposalId}
        onOpenScenarioPage={(page) => props.onScenarioChange(page, "", false)}
        highlightFeedbackId={props.highlightFeedbackId}
        onNavigateSection={onNavigateView}
        onNavigateWiki={(path, prov) =>
          props.onOpenWikiPage(path, undefined, prov)
        }
        onBadgesChanged={props.onBadgesChanged}
        onOpenProposalCountChange={props.onOpenProposalCountChange}
      >
        {activeView === "exchange" && (
          <section className="flex items-center justify-between gap-6 overflow-hidden rounded-[12px] border border-border-subtle bg-surface px-6 py-4">
            <div className="min-w-0">
              <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                导出知识包
              </h2>
              <p className="m-0 mt-1 text-[13px] leading-relaxed text-muted-foreground">
                导出当前知识库的 JSON
                备份（不含同步凭据）。如需导入或恢复知识包，请使用开发者集成（CLI
                / API）。
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => void onExport()}
            >
              <L.Download size={13} aria-hidden />
              导出 JSON
            </Button>
          </section>
        )}
      </SourcesJobsView>,
    );

  const selRow = (
    label: string,
    items: Array<{ value: string; label: string }>,
    val: string,
    set: (v: string) => void,
  ) => (
    <Row label={label}>
      <Sel.Select
        items={items}
        value={val}
        disabled={!canUpdate}
        onValueChange={(v) => typeof v === "string" && v && set(v)}
      >
        <Sel.SelectTrigger
          aria-label={label}
          className="h-9 w-full max-w-[400px]"
        >
          <Sel.SelectValue />
        </Sel.SelectTrigger>
        <Sel.SelectContent>
          {items.map((i) => (
            <Sel.SelectItem key={i.value} value={i.value}>
              {i.label}
            </Sel.SelectItem>
          ))}
        </Sel.SelectContent>
      </Sel.Select>
    </Row>
  );
  const txtRow = (
    k: "name" | "welcomeTitle" | "welcomeSubtitle",
    label: string,
    req?: boolean,
    ph?: string,
  ) => (
    <Row label={label}>
      <Input
        aria-label={label}
        value={draft[k]}
        onValueChange={(v) => patch({ [k]: v })}
        disabled={!canUpdate}
        required={req}
        placeholder={ph}
        className="h-9 w-full max-w-[400px]"
      />
    </Row>
  );
  const areaRow = (
    k: "desc" | "answerTemplate" | "customInstructions",
    label: string,
    ph: string,
  ) => (
    <Row label={label} align="start">
      <Textarea
        aria-label={label}
        rows={3}
        value={draft[k]}
        onValueChange={(v) => patch({ [k]: v })}
        disabled={!canUpdate}
        placeholder={ph}
        className="w-full max-w-[400px] resize-none"
      />
    </Row>
  );
  const swRow = (
    k: "protectStablePages" | "autoStarters" | "defaultStrict",
    label: string,
    desc?: string,
    className?: string,
  ) => (
    <Row label={label} description={desc} className={className}>
      <Switch
        checked={draft[k]}
        onCheckedChange={(v) => patch({ [k]: v })}
        disabled={!canUpdate}
        aria-label={label}
      />
    </Row>
  );

  const pinnedCount = nonEmpty(draft.pinnedText).length;
  const advCount = [
    pinnedCount > 0,
    draft.answerTemplate.trim(),
    draft.customInstructions.trim(),
  ].filter(Boolean).length;

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.Settings size={16} />}
        title="知识库设置"
        meta={
          <span className="truncate text-[13px] text-muted-foreground">
            {kb.name}
          </span>
        }
        actions={
          canUpdate ? (
            isDirty ? (
              <>
                <Badge variant="warning">未保存修改</Badge>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={ui.saving}
                  onClick={resetDraft}
                >
                  放弃
                </Button>
                <Button
                  type="submit"
                  form="kb-settings-form"
                  size="sm"
                  disabled={ui.saving || !draft.name.trim()}
                >
                  <L.Save size={13} aria-hidden />
                  {ui.saving ? "保存中..." : "保存修改"}
                </Button>
              </>
            ) : undefined
          ) : (
            <Badge variant="secondary">只读</Badge>
          )
        }
      />
      <P.PageSettingBody>
        <form
          id="kb-settings-form"
          className="flex flex-col gap-7"
          onSubmit={(e) => {
            e.preventDefault();
            void saveSettings();
          }}
        >
          <Section title="基本信息">
            {txtRow("name", "名称", true)}
            {selRow(
              "类型",
              MODE_ITEMS,
              draft.mode,
              (v) =>
                (v === "hybrid" || v === "docs" || v === "code") &&
                patch({ mode: v as T.KnowledgeBaseMode }),
            )}
            {selRow("默认语言", LANG_ITEMS, draft.lang, (lang) =>
              patch({ lang }),
            )}
            {areaRow("desc", "简介", "简要描述知识库覆盖范围...")}
            {swRow(
              "protectStablePages",
              "稳定文档主干保护",
              "开启后，自动同步或协作工具修改已确认文档需经审批",
            )}
            {canWrite && (
              <Row
                label="检索索引"
                description="重建全部文档的全文检索与关联索引"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={ui.reindexing}
                    onClick={() => void onReindex()}
                  >
                    {ui.reindexing ? "重建中…" : "重建检索索引"}
                  </Button>
                  {ui.reindexMsg && (
                    <span className="inline-flex items-center gap-1.5 text-[12px] tabular-nums text-ok">
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-ok-dot"
                        aria-hidden
                      />
                      {ui.reindexMsg}
                    </span>
                  )}
                </div>
              </Row>
            )}
          </Section>

          <Section title="问答配置">
            {selRow(
              "问答场景",
              QA_MODES,
              draft.profileMode,
              (v) =>
                (v === "auto" || v === "code" || v === "docs") &&
                patch({ profileMode: v }),
            )}
            {txtRow("welcomeTitle", "欢迎标题", false, "留空则按场景自动生成")}
            {txtRow(
              "welcomeSubtitle",
              "欢迎副标题",
              false,
              "留空则按场景自动生成",
            )}
            {swRow("autoStarters", "自动推荐提问")}
            {swRow(
              "defaultStrict",
              "严格引用模式",
              "依据不足时明确拒答",
              "border-b-0",
            )}
            <Col.Collapsible
              open={ui.advOpen}
              onOpenChange={(advOpen) => setU({ advOpen })}
              className="rounded-none border-0 border-t border-border-subtle/80 bg-transparent"
            >
              <Col.CollapsibleTrigger className="justify-between px-5 py-3.5 text-[13px] font-medium text-foreground">
                <span className="flex items-center gap-2">
                  <L.ChevronDown
                    size={14}
                    className={cn(
                      "shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                      !ui.advOpen && "-rotate-90",
                    )}
                    aria-hidden
                  />
                  <span>自定义提示与固定提问</span>
                </span>
                {advCount > 0 && (
                  <span className="font-mono text-[12px] font-normal tabular-nums text-muted-foreground">
                    已配置 {advCount} 项
                  </span>
                )}
              </Col.CollapsibleTrigger>
              <Col.CollapsibleContent className="border-t border-border-subtle/80 bg-surface-subtle/30 p-0">
                <Row
                  label="固定提问"
                  description="每行一条，最多 12 条"
                  align="start"
                >
                  <div className="flex w-full max-w-[400px] flex-col gap-1.5">
                    <Textarea
                      aria-label="固定提问"
                      rows={3}
                      value={draft.pinnedText}
                      onValueChange={(pinnedText) => patch({ pinnedText })}
                      disabled={!canUpdate}
                      placeholder={
                        "梳理核心调用链路与鉴权流程\n总结常见故障排查步骤"
                      }
                      className="resize-none"
                    />
                    <div className="flex items-center justify-end gap-2 text-[12px]">
                      {pinnedCount > MAX_PINNED && (
                        <span className="font-medium text-err">
                          超出 {MAX_PINNED} 条将自动截断
                        </span>
                      )}
                      <span
                        className={cn(
                          "font-mono tabular-nums",
                          pinnedCount > MAX_PINNED
                            ? "font-semibold text-err"
                            : "text-muted-foreground",
                        )}
                      >
                        {pinnedCount}/{MAX_PINNED}
                      </span>
                    </div>
                  </div>
                </Row>
                {areaRow(
                  "answerTemplate",
                  "回答格式",
                  "例如：先给结论，再按步骤列出要点并标注引用",
                )}
                {areaRow(
                  "customInstructions",
                  "附加指令",
                  "例如：涉及金额与风控规则时注明生效版本",
                )}
              </Col.CollapsibleContent>
            </Col.Collapsible>
          </Section>
        </form>

        <Section title="知识库标识">
          <Row label="知识库 ID">
            <div className="flex h-9 w-full max-w-[400px] items-center justify-between gap-2 rounded-[8px] border border-border-subtle bg-surface-subtle/60 px-3">
              <code className="truncate font-mono text-[13px] text-foreground">
                {kb.id}
              </code>
              <Button
                variant="outline"
                size="xs"
                className="min-w-[76px] shrink-0 justify-center bg-surface"
                onClick={() => void onCopyId()}
              >
                {ui.copiedId ? (
                  <L.Check size={12} className="text-ok" aria-hidden />
                ) : (
                  <L.Copy size={12} aria-hidden />
                )}
                {ui.copiedId ? "已复制" : "复制"}
              </Button>
            </div>
          </Row>
        </Section>

        {canDelete && (
          <Section title="危险操作" tone="danger">
            <Row
              label="删除知识库"
              description="永久删除全部文档与资料，不可撤销"
              className="border-b-0 [&>div:first-child>div:first-child]:text-err"
            >
              <div className="flex justify-end">
                <AD.AlertDialog>
                  <AD.AlertDialogTrigger
                    className={cn(
                      buttonVariants({ variant: "outline", size: "sm" }),
                      "border-err-border bg-surface text-err [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--destructive)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err",
                    )}
                  >
                    <L.Trash2 size={13} aria-hidden />
                    删除知识库
                  </AD.AlertDialogTrigger>
                  <ConfirmContent
                    title={`确认删除「${kb.name}」？`}
                    desc="此操作不可撤销，将永久删除该知识库内的全部文档与资料。"
                    cancel="取消"
                    ok="确认删除"
                    agent={`永久删除知识库 ${kb.name} 并返回知识库列表`}
                    onOk={() => void onDelete()}
                  />
                </AD.AlertDialog>
              </div>
            </Row>
          </Section>
        )}
      </P.PageSettingBody>
    </P.PageShell>
  );
}
