import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Download,
  Network,
  RotateCcw,
  Save,
  Search,
  Settings,
  Trash2,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { deleteKb, exportOkf, updateKb } from "@/api";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  PageHeader,
  PageSettingBody,
  PageSettingRow,
  PageSettingSection,
  PageShell,
} from "@/components/layout/PageShell";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/lib/auth-context";
import type { KbSubView, WikiMode } from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  KbQaConfig,
  KbQaProfileMode,
  KnowledgeBase,
  KnowledgeBaseMode,
  Workspace,
} from "@/types";

const CrossKbChatView = lazy(() =>
  import("@/views/CrossKbChatView").then((m) => ({
    default: m.CrossKbChatView,
  })),
);
const GraphView = lazy(() =>
  import("@/views/GraphView").then((m) => ({ default: m.GraphView })),
);
const KbIntegrationsView = lazy(() =>
  import("@/views/KbIntegrationsView").then((m) => ({
    default: m.KbIntegrationsView,
  })),
);
const KbSearchLabView = lazy(() =>
  import("@/views/KbSearchLabView").then((m) => ({
    default: m.KbSearchLabView,
  })),
);
const SourcesJobsView = lazy(() =>
  import("@/views/SourcesJobsView").then((m) => ({
    default: m.SourcesJobsView,
  })),
);
const WikiView = lazy(() =>
  import("@/views/WikiView").then((m) => ({ default: m.WikiView })),
);

function SubViewFallback() {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-white">
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[#EAECEF] px-6">
        <div className="flex items-center gap-2.5">
          <Skeleton className="size-4 rounded" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-16 rounded-full" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-20 rounded-md" />
          <Skeleton className="h-7 w-7 rounded-md" />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 gap-6 p-6">
        <div className="hidden w-56 shrink-0 flex-col gap-2.5 md:flex">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-5 w-4/5" />
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-5 w-5/6" />
          <Skeleton className="h-5 w-2/3" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <Skeleton className="h-7 w-2/5" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="mt-2 h-32 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}

interface KnowledgeBaseDetailViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  kbs: KnowledgeBase[];
  kbStats?: {
    pageCount: number;
    sourceCount: number;
  };
  activeView: KbSubView;
  wikiMode: WikiMode;
  searchQuery?: string;
  requestedPage?: string;
  requestedSection?: string;
  openProvenance?: boolean;
  focusSync?: boolean;
  highlightFeedbackId?: string | null;
  requestedSessionId?: string;
  immersive: boolean;
  onToggleImmersive: () => void;
  onNavigateView: (view: KbSubView) => void;
  onChangeWikiMode: (mode: WikiMode, query?: string) => void;
  onSyncSearchQuery?: (query: string) => void;
  onSyncAskSession?: (sessionId?: string, replace?: boolean) => void;
  onExpandToCrossKbChat: (kbId: string) => void;
  onOpenGovernanceApiKeys: () => void;
  onOpenWikiPage: (
    page: string,
    section?: string,
    openProvenance?: boolean,
  ) => void;
  onOpenExternalWikiPage?: (
    kbId: string,
    page: string,
    section?: string,
  ) => void;
  onNavigateQuality: (feedbackId?: string) => void;
  onNavigateSources: (focusSync?: boolean) => void;
  onOpenExternalKbQuality?: (kbId: string, feedbackId?: string) => void;
  onOpenExternalKbSources?: (kbId: string) => void;
  onSyncWikiPath?: (pagePath: string) => void;
  onOpenFeedbackCountChange?: (count: number) => void;
  onKbUpdated: () => Promise<void>;
  onKbDeleted: () => Promise<void>;
  onBadgesChanged: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const MODE_ITEMS = [
  { value: "hybrid", label: "混合库" },
  { value: "docs", label: "文档库" },
  { value: "code", label: "代码库" },
];

const LANGUAGE_ITEMS = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

const QA_PROFILE_MODE_ITEMS = [
  { value: "auto", label: "自动推导" },
  { value: "code", label: "代码库模式" },
  { value: "docs", label: "文档库模式" },
];

const MAX_PINNED_QUESTIONS = 12;

function getNonEmptyLines(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parsePinnedQuestionsText(raw: string): string[] {
  return getNonEmptyLines(raw).slice(0, MAX_PINNED_QUESTIONS);
}

function buildNormalizedQaConfig(draft: {
  profileMode: KbQaProfileMode;
  welcomeTitle: string;
  welcomeSubtitle: string;
  pinnedQuestionsText: string;
  autoStarterQuestions: boolean;
  answerTemplate: string;
  defaultStrictCitation: boolean;
  customInstructions: string;
}): KbQaConfig {
  const pinnedQuestions = parsePinnedQuestionsText(draft.pinnedQuestionsText);
  return {
    profileMode: draft.profileMode,
    ...(draft.welcomeTitle.trim()
      ? { welcomeTitle: draft.welcomeTitle.trim() }
      : {}),
    ...(draft.welcomeSubtitle.trim()
      ? { welcomeSubtitle: draft.welcomeSubtitle.trim() }
      : {}),
    ...(pinnedQuestions.length > 0 ? { pinnedQuestions } : {}),
    autoStarterQuestions: draft.autoStarterQuestions,
    ...(draft.answerTemplate.trim()
      ? { answerTemplate: draft.answerTemplate.trim() }
      : {}),
    defaultStrictCitation: draft.defaultStrictCitation,
    ...(draft.customInstructions.trim()
      ? { customInstructions: draft.customInstructions.trim() }
      : {}),
  };
}

function normalizeStoredQaConfig(cfg?: KbQaConfig): KbQaConfig {
  return buildNormalizedQaConfig({
    profileMode: cfg?.profileMode ?? "auto",
    welcomeTitle: cfg?.welcomeTitle ?? "",
    welcomeSubtitle: cfg?.welcomeSubtitle ?? "",
    pinnedQuestionsText: (cfg?.pinnedQuestions ?? []).join("\n"),
    autoStarterQuestions: cfg?.autoStarterQuestions ?? true,
    answerTemplate: cfg?.answerTemplate ?? "",
    defaultStrictCitation: cfg?.defaultStrictCitation ?? false,
    customInstructions: cfg?.customInstructions ?? "",
  });
}

function normalizeLanguage(lang: string): string {
  return LANGUAGE_ITEMS.some((item) => item.value === lang) ? lang : "zh-CN";
}

export function KnowledgeBaseDetailView({
  config,
  workspace,
  kb,
  kbs,
  kbStats,
  activeView,
  wikiMode,
  searchQuery,
  requestedPage,
  requestedSection,
  openProvenance,
  focusSync,
  highlightFeedbackId,
  requestedSessionId,
  immersive,
  onToggleImmersive,
  onNavigateView,
  onChangeWikiMode,
  onSyncSearchQuery,
  onSyncAskSession,
  onExpandToCrossKbChat,
  onOpenGovernanceApiKeys,
  onOpenWikiPage,
  onOpenExternalWikiPage,
  onNavigateQuality,
  onNavigateSources,
  onOpenExternalKbQuality,
  onOpenExternalKbSources,
  onSyncWikiPath,
  onOpenFeedbackCountChange,
  onKbUpdated,
  onKbDeleted,
  onBadgesChanged,
  onNotify,
}: KnowledgeBaseDetailViewProps) {
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canUpdateKb = hasPermission("kb:update");
  const canDeleteKb = hasPermission("kb:delete");

  const [editName, setEditName] = useState(kb.name);
  const [editDesc, setEditDesc] = useState(kb.description ?? "");
  const [editMode, setEditMode] = useState<KnowledgeBaseMode>(kb.mode);
  const [editLang, setEditLang] = useState(() =>
    normalizeLanguage(kb.language),
  );
  const [qaProfileMode, setQaProfileMode] = useState<KbQaProfileMode>(
    kb.qaConfig?.profileMode ?? "auto",
  );
  const [qaWelcomeTitle, setQaWelcomeTitle] = useState(
    kb.qaConfig?.welcomeTitle ?? "",
  );
  const [qaWelcomeSubtitle, setQaWelcomeSubtitle] = useState(
    kb.qaConfig?.welcomeSubtitle ?? "",
  );
  const [qaPinnedText, setQaPinnedText] = useState(
    (kb.qaConfig?.pinnedQuestions ?? []).join("\n"),
  );
  const [qaAutoStarters, setQaAutoStarters] = useState(
    kb.qaConfig?.autoStarterQuestions ?? true,
  );
  const [qaAnswerTemplate, setQaAnswerTemplate] = useState(
    kb.qaConfig?.answerTemplate ?? "",
  );
  const [qaDefaultStrict, setQaDefaultStrict] = useState(
    kb.qaConfig?.defaultStrictCitation ?? false,
  );
  const [qaCustomInstructions, setQaCustomInstructions] = useState(
    kb.qaConfig?.customInstructions ?? "",
  );
  const [advancedQaOpen, setAdvancedQaOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [copiedKbId, setCopiedKbId] = useState(false);
  const [pendingLeaveView, setPendingLeaveView] = useState<KbSubView | null>(
    null,
  );

  const prevViewRef = useRef<KbSubView>(activeView);
  const prevKbIdRef = useRef<string>(kb.id);
  const bypassDirtyGuardRef = useRef(false);

  const resetDraftToKb = useCallback((source: KnowledgeBase) => {
    setEditName(source.name);
    setEditDesc(source.description ?? "");
    setEditMode(source.mode);
    setEditLang(normalizeLanguage(source.language));
    setQaProfileMode(source.qaConfig?.profileMode ?? "auto");
    setQaWelcomeTitle(source.qaConfig?.welcomeTitle ?? "");
    setQaWelcomeSubtitle(source.qaConfig?.welcomeSubtitle ?? "");
    setQaPinnedText((source.qaConfig?.pinnedQuestions ?? []).join("\n"));
    setQaAutoStarters(source.qaConfig?.autoStarterQuestions ?? true);
    setQaAnswerTemplate(source.qaConfig?.answerTemplate ?? "");
    setQaDefaultStrict(source.qaConfig?.defaultStrictCitation ?? false);
    setQaCustomInstructions(source.qaConfig?.customInstructions ?? "");
  }, []);

  useEffect(() => {
    resetDraftToKb(kb);
    setPendingLeaveView(null);
  }, [kb, resetDraftToKb]);

  const draftQaConfig = buildNormalizedQaConfig({
    profileMode: qaProfileMode,
    welcomeTitle: qaWelcomeTitle,
    welcomeSubtitle: qaWelcomeSubtitle,
    pinnedQuestionsText: qaPinnedText,
    autoStarterQuestions: qaAutoStarters,
    answerTemplate: qaAnswerTemplate,
    defaultStrictCitation: qaDefaultStrict,
    customInstructions: qaCustomInstructions,
  });

  const storedQaConfig = normalizeStoredQaConfig(kb.qaConfig);

  const isDirty =
    canUpdateKb &&
    (editName.trim() !== kb.name.trim() ||
      editDesc.trim() !== (kb.description ?? "").trim() ||
      editMode !== kb.mode ||
      editLang !== normalizeLanguage(kb.language) ||
      JSON.stringify(draftQaConfig) !== JSON.stringify(storedQaConfig));

  useEffect(() => {
    if (prevKbIdRef.current !== kb.id) {
      prevKbIdRef.current = kb.id;
      prevViewRef.current = activeView;
      bypassDirtyGuardRef.current = false;
      return;
    }

    if (
      prevViewRef.current === "settings" &&
      activeView !== "settings" &&
      isDirty &&
      !bypassDirtyGuardRef.current
    ) {
      setPendingLeaveView(activeView);
      onNavigateView("settings");
      return;
    }

    bypassDirtyGuardRef.current = false;
    prevViewRef.current = activeView;
  }, [activeView, isDirty, kb.id, onNavigateView]);

  useEffect(() => {
    if (activeView !== "settings" || !isDirty) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [activeView, isDirty]);

  const navigateWithDirtyGuard = useCallback(
    (target: KbSubView) => {
      if (activeView === "settings" && target !== "settings" && isDirty) {
        setPendingLeaveView(target);
        return;
      }
      onNavigateView(target);
    },
    [activeView, isDirty, onNavigateView],
  );

  const handleCopyKbId = async () => {
    try {
      await navigator.clipboard.writeText(kb.id);
      setCopiedKbId(true);
      onNotify("已复制知识库 ID", "success");
      window.setTimeout(() => setCopiedKbId(false), 1800);
    } catch {
      onNotify("复制失败，请检查剪贴板权限", "error");
    }
  };

  const handleExport = async () => {
    try {
      const bundle = await exportOkf(config, kb.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${kb.slug || kb.id}-okf-v${bundle.okfVersion}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`已导出 ${bundle.files.length} 个 OKF v0.3 文件`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "导出 OKF 包失败", "error");
    }
  };

  const saveKbSettings = useCallback(async () => {
    if (!canUpdateKb || !editName.trim() || !isDirty || savingSettings) return;
    setSavingSettings(true);
    try {
      await updateKb(config, kb.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        mode: editMode,
        language: editLang.trim() || "zh-CN",
        qaConfig: draftQaConfig,
      });
      await onKbUpdated();
      onNotify("知识库配置已更新", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "更新知识库配置失败",
        "error",
      );
    } finally {
      setSavingSettings(false);
    }
  }, [
    canUpdateKb,
    config,
    draftQaConfig,
    editDesc,
    editLang,
    editMode,
    editName,
    isDirty,
    kb.id,
    onKbUpdated,
    onNotify,
    savingSettings,
  ]);

  const handleSaveKbSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    await saveKbSettings();
  };

  useEffect(() => {
    if (activeView !== "settings" || !canUpdateKb) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveKbSettings();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeView, canUpdateKb, saveKbSettings]);

  const handleDeleteKb = async () => {
    try {
      await deleteKb(config, kb.id);
      onNotify(`已删除知识库「${kb.name}」`, "info");
      await onKbDeleted();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除知识库失败", "error");
    }
  };

  if (activeView === "wiki") {
    const wikiModeSwitcher = (
      <SegmentedControl
        aria-label="切换知识文档视图"
        value={wikiMode}
        onValueChange={(val) => {
          if (val === "docs" || val === "search" || val === "graph") {
            onChangeWikiMode(val);
          }
        }}
      >
        <SegmentedControlItem value="docs">
          <BookOpen size={12.5} aria-hidden="true" />
          文档
        </SegmentedControlItem>
        <SegmentedControlItem value="search">
          <Search size={12.5} aria-hidden="true" />
          检索
        </SegmentedControlItem>
        <SegmentedControlItem value="graph">
          <Network size={12.5} aria-hidden="true" />
          图谱
        </SegmentedControlItem>
      </SegmentedControl>
    );

    if (wikiMode === "graph") {
      return (
        <ErrorBoundary resetKey={`graph:${kb.id}`} label="知识图谱">
          <Suspense fallback={<SubViewFallback />}>
            <GraphView
              key={kb.id}
              config={config}
              kb={kb}
              modeSwitcher={wikiModeSwitcher}
              onOpenInWiki={(pagePath, section) =>
                onOpenWikiPage(pagePath, section)
              }
              onNotify={onNotify}
            />
          </Suspense>
        </ErrorBoundary>
      );
    }

    if (wikiMode === "search") {
      return (
        <ErrorBoundary resetKey={`search:${kb.id}`} label="知识检索">
          <Suspense fallback={<SubViewFallback />}>
            <KbSearchLabView
              key={kb.id}
              config={config}
              workspace={workspace}
              kb={kb}
              initialQuery={searchQuery}
              modeSwitcher={wikiModeSwitcher}
              onQueryExecuted={onSyncSearchQuery}
              onOpenInWiki={(pagePath, section) =>
                onOpenWikiPage(pagePath, section)
              }
            />
          </Suspense>
        </ErrorBoundary>
      );
    }

    return (
      <ErrorBoundary resetKey={`wiki:${kb.id}`} label="知识文档">
        <Suspense fallback={<SubViewFallback />}>
          <WikiView
            key={kb.id}
            config={config}
            kb={kb}
            requestedPath={requestedPage}
            requestedSection={requestedSection}
            openProvenance={openProvenance}
            modeSwitcher={!immersive ? wikiModeSwitcher : undefined}
            immersive={immersive}
            onToggleImmersive={onToggleImmersive}
            onPathChange={onSyncWikiPath}
            onSearchFullText={(query) => onChangeWikiMode("search", query)}
            onNotify={onNotify}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (activeView === "ask") {
    return (
      <ErrorBoundary resetKey={`ask:${kb.id}`} label="智能问答">
        <Suspense fallback={<SubViewFallback />}>
          <CrossKbChatView
            key={kb.id}
            config={config}
            workspace={workspace}
            kbs={kbs}
            lockedKbId={kb.id}
            requestedKbId={kb.id}
            requestedSessionId={requestedSessionId}
            onSyncChatRoute={(next, replace) =>
              onSyncAskSession?.(next.sessionId, replace)
            }
            onExpandToCrossKb={onExpandToCrossKbChat}
            onJumpToCitation={(targetKbId, page, section) => {
              if (targetKbId === kb.id) {
                onOpenWikiPage(page, section);
              } else {
                onOpenExternalWikiPage?.(targetKbId, page, section);
              }
            }}
            onJumpToKbJobs={(targetKbId, feedbackId) => {
              if (targetKbId === kb.id) {
                onNavigateQuality(feedbackId);
              } else {
                onOpenExternalKbQuality?.(targetKbId, feedbackId);
              }
            }}
            onJumpToKbSources={(targetKbId) => {
              if (targetKbId === kb.id) {
                onNavigateSources();
              } else {
                onOpenExternalKbSources?.(targetKbId);
              }
            }}
            onNotify={onNotify}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (activeView === "sources" || activeView === "quality") {
    return (
      <ErrorBoundary
        resetKey={`${activeView}:${kb.id}`}
        label={activeView === "sources" ? "资料接入" : "更新与质量"}
      >
        <Suspense fallback={<SubViewFallback />}>
          <SourcesJobsView
            key={kb.id}
            config={config}
            kb={kb}
            section={activeView}
            focusSync={activeView === "sources" ? focusSync : undefined}
            highlightFeedbackId={
              activeView === "quality" ? (highlightFeedbackId ?? null) : null
            }
            onNavigateSection={(next) => {
              if (next === "sources" || next === "quality") {
                onNavigateView(next);
              }
            }}
            onNavigateQuality={() => onNavigateQuality()}
            onOpenInWiki={(pagePath: string, openProv?: boolean) =>
              onOpenWikiPage(pagePath, undefined, openProv)
            }
            onNavigateWiki={(pagePath: string, openProv?: boolean) =>
              onOpenWikiPage(pagePath, undefined, openProv)
            }
            onKbUpdated={() => void onKbUpdated()}
            onBadgesChanged={onBadgesChanged}
            onOpenFeedbackCountChange={onOpenFeedbackCountChange}
            onNotify={onNotify}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (activeView === "integrations") {
    return (
      <ErrorBoundary resetKey={`integrations:${kb.id}`} label="开放接入">
        <Suspense fallback={<SubViewFallback />}>
          <KbIntegrationsView
            key={kb.id}
            config={config}
            workspace={workspace}
            kb={kb}
            onOpenApiKeys={onOpenGovernanceApiKeys}
            onNotify={onNotify}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  const pageCount = kbStats?.pageCount ?? kb.pageCount ?? 0;
  const sourceCount = kbStats?.sourceCount ?? 0;
  const pinnedLineCount = getNonEmptyLines(qaPinnedText).length;
  const configuredAdvancedCount = [
    pinnedLineCount > 0,
    qaAnswerTemplate.trim().length > 0,
    qaCustomInstructions.trim().length > 0,
  ].filter(Boolean).length;

  return (
    <PageShell>
      <PageHeader
        icon={<Settings size={16} />}
        title="知识库设置"
        meta={<span className="text-[12px] text-[#6B7280]">{kb.name}</span>}
        actions={
          canUpdateKb ? (
            <>
              {isDirty && (
                <>
                  <Badge variant="warning">有未保存修改</Badge>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={savingSettings}
                    onClick={() => resetDraftToKb(kb)}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    放弃修改
                  </Button>
                </>
              )}
              <Button
                type="submit"
                form="kb-settings-form"
                size="sm"
                disabled={savingSettings || !isDirty || !editName.trim()}
              >
                <Save size={13} aria-hidden="true" />
                {savingSettings ? "保存中..." : "保存修改 (⌘S)"}
              </Button>
            </>
          ) : (
            <Badge variant="secondary">只读视图</Badge>
          )
        }
      />

      <PageSettingBody>
        <form
          id="kb-settings-form"
          className="flex flex-col gap-9"
          onSubmit={handleSaveKbSettings}
        >
          <PageSettingSection
            title="基本信息"
            description="配置知识库名称、资料类型、默认输出语言与业务简介。"
          >
            <PageSettingRow
              label="知识库名称"
              description="用于侧边栏、知识库总览及跨库问答作用域展示。"
            >
              <Input
                aria-label="知识库名称"
                value={editName}
                onValueChange={setEditName}
                disabled={!canUpdateKb}
                required
              />
            </PageSettingRow>

            <PageSettingRow
              label="知识库类型"
              description="决定默认编译偏好；混合库同时支持文档原文与源码符号溯源。"
            >
              <Select
                items={MODE_ITEMS}
                value={editMode}
                disabled={!canUpdateKb}
                onValueChange={(val) => {
                  if (val === "hybrid" || val === "docs" || val === "code") {
                    setEditMode(val);
                  }
                }}
              >
                <SelectTrigger
                  aria-label="知识库类型"
                  className="max-w-[260px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PageSettingRow>

            <PageSettingRow
              label="默认语言"
              description="自动整理生成的知识文档标题、摘要与目录语言。"
            >
              <Select
                items={LANGUAGE_ITEMS}
                value={editLang}
                disabled={!canUpdateKb}
                onValueChange={(val) => {
                  if (typeof val === "string" && val) setEditLang(val);
                }}
              >
                <SelectTrigger aria-label="默认语言" className="max-w-[260px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LANGUAGE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PageSettingRow>

            <PageSettingRow
              label="知识库简介"
              description="简要说明覆盖的业务域、核心系统或团队维护约定，留空可清除现有简介。"
              align="start"
            >
              <Textarea
                aria-label="知识库简介"
                rows={3}
                value={editDesc}
                onValueChange={setEditDesc}
                disabled={!canUpdateKb}
                placeholder="描述该知识库覆盖的业务范围与资料类型..."
              />
            </PageSettingRow>
          </PageSettingSection>

          <PageSettingSection
            title="智能问答体验配置"
            description="定制单库智能问答工作台的 Profile 形态、欢迎语、推荐提问与合规引用默认行为。"
          >
            <PageSettingRow
              label="问答 Profile 模式"
              description="默认按知识库类型与原始资料构成自动推导，也可强制指定代码库或文档库体验。"
            >
              <Select
                items={QA_PROFILE_MODE_ITEMS}
                value={qaProfileMode}
                disabled={!canUpdateKb}
                onValueChange={(val) => {
                  if (val === "auto" || val === "code" || val === "docs") {
                    setQaProfileMode(val);
                  }
                }}
              >
                <SelectTrigger
                  aria-label="问答 Profile 模式"
                  className="max-w-[260px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {QA_PROFILE_MODE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PageSettingRow>

            <PageSettingRow
              label="欢迎语标题"
              description="展示在单库问答空态 Hero 顶部，留空则按当前 Profile 自动生成。"
            >
              <Input
                aria-label="问答欢迎语标题"
                value={qaWelcomeTitle}
                onValueChange={setQaWelcomeTitle}
                disabled={!canUpdateKb}
                placeholder="例如：支付核心网关架构与源码问答"
              />
            </PageSettingRow>

            <PageSettingRow
              label="欢迎语副标题"
              description="用于说明本知识库最适合回答的问题范围与引用规范。"
            >
              <Input
                aria-label="问答欢迎语副标题"
                value={qaWelcomeSubtitle}
                onValueChange={setQaWelcomeSubtitle}
                disabled={!canUpdateKb}
                placeholder="例如：支持接口鉴权、异步回调与代码符号级定位..."
              />
            </PageSettingRow>

            <PageSettingRow
              label="自动生成推荐提问"
              description="结合当前知识库的 index.md 与高价值页面自动补全推荐提问。"
            >
              <div className="flex items-center gap-2.5">
                <Switch
                  checked={qaAutoStarters}
                  onCheckedChange={setQaAutoStarters}
                  disabled={!canUpdateKb}
                  aria-label="自动从 index.md 生成推荐提问"
                />
                <span className="text-[13px] text-[#4B5563]">
                  {qaAutoStarters ? "已开启自动推导" : "仅使用固定推荐提问"}
                </span>
              </div>
            </PageSettingRow>

            <PageSettingRow
              label="默认严格引用模式"
              description="开启后，文档模式提问默认启用严格引用，缺乏充分 OKF 依据时明确拒答。"
            >
              <div className="flex items-center gap-2.5">
                <Switch
                  checked={qaDefaultStrict}
                  onCheckedChange={setQaDefaultStrict}
                  disabled={!canUpdateKb}
                  aria-label="默认开启严格引用合规模式"
                />
                <span className="text-[13px] text-[#4B5563]">
                  {qaDefaultStrict ? "默认严格合规拒答" : "常规引用增强"}
                </span>
              </div>
            </PageSettingRow>

            <div className="pt-4">
              <Collapsible
                open={advancedQaOpen}
                onOpenChange={setAdvancedQaOpen}
              >
                <CollapsibleTrigger className="justify-between px-3.5 py-2.5 text-[13px] font-medium text-[#0F0F10]">
                  <span className="flex items-center gap-2">
                    <ChevronDown
                      size={14}
                      className={cn(
                        "shrink-0 text-[#6B7280] transition-transform duration-150",
                        !advancedQaOpen && "-rotate-90",
                      )}
                      aria-hidden="true"
                    />
                    <span>高级提示词与固定提问配置</span>
                    <span className="text-[12px] font-normal text-[#6B7280]">
                      固定推荐提问 · 回答结构模板 · 自定义系统指令
                    </span>
                  </span>
                  {configuredAdvancedCount > 0 && (
                    <Badge variant="secondary" className="font-mono">
                      已配置 {configuredAdvancedCount} 项
                    </Badge>
                  )}
                </CollapsibleTrigger>
                <CollapsibleContent className="px-4 py-1">
                  <PageSettingRow
                    label="固定推荐提问"
                    description="每行一条（最多 12 条），展示在问答初始界面供成员一键提问。"
                    align="start"
                  >
                    <div className="flex flex-col gap-1.5">
                      <Textarea
                        aria-label="固定推荐提问"
                        rows={3}
                        value={qaPinnedText}
                        onValueChange={setQaPinnedText}
                        disabled={!canUpdateKb}
                        placeholder={
                          "梳理核心调用链路与鉴权流程\n总结常见故障排查 SOP"
                        }
                      />
                      <div className="flex items-center justify-between text-[11.5px]">
                        <span
                          className={cn(
                            pinnedLineCount > MAX_PINNED_QUESTIONS
                              ? "font-medium text-[#B42318]"
                              : "text-[#6B7280]",
                          )}
                        >
                          {pinnedLineCount > MAX_PINNED_QUESTIONS
                            ? `超出 ${MAX_PINNED_QUESTIONS} 条的部分将在保存时忽略`
                            : "每行将解析为一条独立快捷提问"}
                        </span>
                        <span
                          className={cn(
                            "font-mono tabular-nums",
                            pinnedLineCount > MAX_PINNED_QUESTIONS
                              ? "font-semibold text-[#B42318]"
                              : "text-[#6B7280]",
                          )}
                        >
                          {pinnedLineCount}/{MAX_PINNED_QUESTIONS}
                        </span>
                      </div>
                    </div>
                  </PageSettingRow>

                  <PageSettingRow
                    label="回答结构模板"
                    description="可选，约束 Agent 输出的段落结构（如结论、依据条文、适用前提）。"
                    align="start"
                  >
                    <Textarea
                      aria-label="回答结构模板"
                      rows={3}
                      value={qaAnswerTemplate}
                      onValueChange={setQaAnswerTemplate}
                      disabled={!canUpdateKb}
                      placeholder="例如：先给出 1 句明确结论，再按步骤列出操作要点并标注 [n] 引用..."
                    />
                  </PageSettingRow>

                  <PageSettingRow
                    label="自定义系统指令"
                    description="附加到当前知识库问答 Agent 的 System Prompt，用于声明术语口径或业务边界。"
                    align="start"
                  >
                    <Textarea
                      aria-label="自定义系统指令"
                      rows={3}
                      value={qaCustomInstructions}
                      onValueChange={setQaCustomInstructions}
                      disabled={!canUpdateKb}
                      placeholder="例如：回答涉及金额与风控策略时，必须标注生效版本与负责人..."
                    />
                  </PageSettingRow>
                </CollapsibleContent>
              </Collapsible>
            </div>
          </PageSettingSection>
        </form>

        <PageSettingSection
          title="知识库标识与迁移"
          description="查看当前知识库的唯一标识、规范标准、资产统计，或配置开放接入与导出 OKF v0.3 知识包。"
        >
          <PageSettingRow
            label="知识库 ID"
            description="在 API、CLI 或 MCP 检索调用中用于精确定位当前知识库。"
          >
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5">
              <code className="truncate font-mono text-[12.5px] text-[#0F0F10]">
                {kb.id}
              </code>
              <Button
                variant="outline"
                size="xs"
                className="shrink-0 bg-white"
                onClick={() => void handleCopyKbId()}
              >
                {copiedKbId ? (
                  <>
                    <Check
                      size={12}
                      className="text-[#00C352]"
                      aria-hidden="true"
                    />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy size={12} aria-hidden="true" />
                    复制 ID
                  </>
                )}
              </Button>
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="知识格式与版本管理"
            description="所有文档变更均通过内置 Git 版本库自动归档并支持差异回滚。"
          >
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-[#0F0F10]">
              <Badge variant="accent">OKF v0.3</Badge>
              <span className="text-[#4B5563]">
                Git 版本管理 · Grounded Claims 溯源
              </span>
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="当前资产规模"
            description="实时汇总当前知识库内已发布的知识文档与已解析的原始资料。"
          >
            <div className="flex items-center gap-4 font-mono text-[13px] tabular-nums text-[#0F0F10]">
              <span>
                <strong>{pageCount}</strong> 篇文档
              </span>
              <span className="text-[#D1D5DB]">·</span>
              <span>
                <strong>{sourceCount}</strong> 份原始资料
              </span>
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="MCP 与 CLI 接入"
            description="在 Claude Code、Cursor、Codex 或命令行中直接检索与问答本知识库。"
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigateWithDirtyGuard("integrations")}
            >
              配置 MCP 与 CLI 接入
              <ArrowRight size={13} aria-hidden="true" />
            </Button>
          </PageSettingRow>

          <PageSettingRow
            label="导出完整知识包"
            description="下载遵循 OKF v0.3 规范的标准 JSON 包，包含所有文档、Frontmatter、溯源声明与目录结构。"
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExport()}
            >
              <Download size={13} aria-hidden="true" />
              导出 OKF 知识包
            </Button>
          </PageSettingRow>
        </PageSettingSection>

        {canDeleteKb && (
          <PageSettingSection
            title="危险操作"
            description="以下操作不可撤销，请确认不再需要当前知识库内的文档与历史记录。"
          >
            <PageSettingRow
              label="删除当前知识库"
              description={`永久移除「${kb.name}」及其全部知识文档、Git 历史、原始资料、外部同步与检索索引。`}
            >
              <AlertDialog>
                <AlertDialogTrigger
                  className={cn(
                    buttonVariants({
                      variant: "destructive",
                      size: "sm",
                    }),
                  )}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  删除知识库
                </AlertDialogTrigger>
                <AlertDialogBackdrop />
                <AlertDialogContent>
                  <AlertDialogTitle>
                    确认删除知识库「{kb.name}」？
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    该操作将永久删除「{kb.name}」及其所有知识文档、Git
                    历史与原始资料，并返回项目知识库列表。
                  </AlertDialogDescription>
                  <div className="flex justify-end gap-2">
                    <AlertDialogClose>取消</AlertDialogClose>
                    <AlertDialogClose
                      value="confirm"
                      destructive
                      data-agent-confirm={`永久删除知识库 ${kb.name} 并返回知识库列表`}
                      onClick={() => void handleDeleteKb()}
                    >
                      确认永久删除
                    </AlertDialogClose>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
            </PageSettingRow>
          </PageSettingSection>
        )}
      </PageSettingBody>

      <AlertDialog
        open={pendingLeaveView !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeaveView(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>放弃未保存的知识库设置？</AlertDialogTitle>
          <AlertDialogDescription>
            当前页面包含尚未保存的配置修改，离开设置视图将丢弃这些更改。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>继续编辑</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              onClick={() => {
                const target = pendingLeaveView;
                setPendingLeaveView(null);
                resetDraftToKb(kb);
                if (target) {
                  bypassDirtyGuardRef.current = true;
                  onNavigateView(target);
                }
              }}
            >
              放弃并离开
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
