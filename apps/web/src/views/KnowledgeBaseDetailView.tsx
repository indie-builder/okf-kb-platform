import {
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Download,
  Loader2,
  Network,
  Search,
  Settings,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  deleteKb,
  exportOkf,
  importOkfBundle,
  reindexKnowledgeBase,
  updateKb,
} from "@/api";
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
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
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
  ImportOkfBundleMode,
  ImportOkfFile,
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
  onOpenProposalCountChange?: (count: number) => void;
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
  { value: "auto", label: "自动" },
  { value: "code", label: "代码研发" },
  { value: "docs", label: "文档业务" },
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
  onOpenProposalCountChange,
  onKbUpdated,
  onKbDeleted,
  onBadgesChanged,
  onNotify,
}: KnowledgeBaseDetailViewProps) {
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canUpdateKb = hasPermission("kb:update");
  const canDeleteKb = hasPermission("kb:delete");
  const canWritePages = hasPermission("page:write");

  const [editName, setEditName] = useState(kb.name);
  const [editDesc, setEditDesc] = useState(kb.description ?? "");
  const [editMode, setEditMode] = useState<KnowledgeBaseMode>(kb.mode);
  const [editLang, setEditLang] = useState(() =>
    normalizeLanguage(kb.language),
  );
  const [protectStablePages, setProtectStablePages] = useState(
    Boolean(kb.protectStablePages),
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
  const [reindexing, setReindexing] = useState(false);
  const [reindexSummary, setReindexSummary] = useState<string | null>(null);
  const [copiedKbId, setCopiedKbId] = useState(false);
  const [pendingLeaveView, setPendingLeaveView] = useState<KbSubView | null>(
    null,
  );
  const [pendingCreatePath, setPendingCreatePath] = useState<string | null>(
    null,
  );
  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const [importDraft, setImportDraft] = useState<{
    filename: string;
    files: ImportOkfFile[];
  } | null>(null);
  const [importMode, setImportMode] = useState<ImportOkfBundleMode>("merge");
  const [importCommitMessage, setImportCommitMessage] = useState("");
  const [importingOkf, setImportingOkf] = useState(false);

  const prevViewRef = useRef<KbSubView>(activeView);
  const prevKbIdRef = useRef<string>(kb.id);
  const bypassDirtyGuardRef = useRef(false);

  const resetDraftToKb = useCallback((source: KnowledgeBase) => {
    setEditName(source.name);
    setEditDesc(source.description ?? "");
    setEditMode(source.mode);
    setEditLang(normalizeLanguage(source.language));
    setProtectStablePages(Boolean(source.protectStablePages));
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
    setPendingCreatePath(null);
    setReindexSummary(null);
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
      protectStablePages !== Boolean(kb.protectStablePages) ||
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
      a.download = `${kb.slug || kb.id}-kb-export.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`已导出知识包（共 ${bundle.files.length} 个文件）`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "导出知识包失败", "error");
    }
  };

  const handleImportFileSelected = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsed: unknown = JSON.parse(rawText);
      const rawFiles =
        parsed && typeof parsed === "object" && "files" in parsed
          ? (parsed as { files?: unknown }).files
          : null;
      if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
        onNotify("备份文件格式无效：缺少非空 files 数组", "error");
        return;
      }
      const validFiles: ImportOkfFile[] = [];
      for (const item of rawFiles) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as { path?: unknown }).path === "string" &&
          typeof (item as { content?: unknown }).content === "string" &&
          (item as { path: string }).path.trim().length > 0
        ) {
          validFiles.push({
            path: (item as { path: string }).path,
            content: (item as { content: string }).content,
          });
        }
      }
      if (validFiles.length === 0) {
        onNotify("备份文件中未解析到有效文档条目", "error");
        return;
      }
      setImportMode("merge");
      setImportCommitMessage("");
      setImportDraft({ filename: file.name, files: validFiles });
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "解析 OKF 备份 JSON 失败",
        "error",
      );
    }
  };

  const handleConfirmImportOkf = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canWritePages || !importDraft || importingOkf) return;
    setImportingOkf(true);
    try {
      const res = await importOkfBundle(config, kb.id, {
        files: importDraft.files,
        mode: importMode,
        ...(importCommitMessage.trim()
          ? { commitMessage: importCommitMessage.trim() }
          : {}),
      });
      setImportDraft(null);
      setImportCommitMessage("");
      await onKbUpdated();
      onBadgesChanged();
      onNotify(
        res.removedFiles > 0
          ? `已导入 ${res.importedFiles} 个文件，清理 ${res.removedFiles} 个旧文件（共 ${res.pageCount} 篇文档）`
          : `已导入 ${res.importedFiles} 个文件（共 ${res.pageCount} 篇文档）`,
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "导入 OKF 备份失败",
        "error",
      );
    } finally {
      setImportingOkf(false);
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
        protectStablePages,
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
    protectStablePages,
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

  const handleReindex = async () => {
    if (!canWritePages || reindexing) return;
    setReindexing(true);
    try {
      const res = await reindexKnowledgeBase(config, kb.id);
      const summary = res.hybridEnabled
        ? `已重建 ${res.sectionCount} 个章节索引与 ${res.embeddingCount} 条向量`
        : `已重建 ${res.pageCount} 篇文档、${res.sectionCount} 个章节索引`;
      setReindexSummary(summary);
      onNotify(summary, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "重建索引失败", "error");
    } finally {
      setReindexing(false);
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
            initialCreatePath={pendingCreatePath}
            onInitialCreatePathConsumed={() => setPendingCreatePath(null)}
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
            onCreatePageFromLint={(targetPath: string) => {
              setPendingCreatePath(targetPath);
              onNavigateView("wiki");
              onChangeWikiMode("docs");
            }}
            onKbUpdated={() => void onKbUpdated()}
            onBadgesChanged={onBadgesChanged}
            onOpenFeedbackCountChange={onOpenFeedbackCountChange}
            onOpenProposalCountChange={onOpenProposalCountChange}
            onNotify={onNotify}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (activeView === "integrations") {
    return (
      <ErrorBoundary resetKey={`integrations:${kb.id}`} label="API 与 MCP">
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
        meta={
          <span className="truncate text-[12px] text-[#6B7280]">{kb.name}</span>
        }
        actions={
          canUpdateKb ? (
            isDirty ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingSettings}
                  onClick={() => resetDraftToKb(kb)}
                >
                  放弃
                </Button>
                <Button
                  type="submit"
                  form="kb-settings-form"
                  size="sm"
                  disabled={savingSettings || !editName.trim()}
                >
                  {savingSettings ? "保存中..." : "保存修改"}
                </Button>
              </>
            ) : undefined
          ) : (
            <Badge variant="secondary">只读</Badge>
          )
        }
      />

      <PageSettingBody>
        <form
          id="kb-settings-form"
          className="flex flex-col gap-9"
          onSubmit={handleSaveKbSettings}
        >
          <PageSettingSection title="基本信息">
            <PageSettingRow label="名称">
              <Input
                aria-label="名称"
                value={editName}
                onValueChange={setEditName}
                disabled={!canUpdateKb}
                required
              />
            </PageSettingRow>

            <PageSettingRow label="类型">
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
                <SelectTrigger aria-label="类型" className="max-w-[260px]">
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

            <PageSettingRow label="默认语言">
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

            <PageSettingRow label="简介" align="start">
              <Textarea
                aria-label="简介"
                rows={3}
                value={editDesc}
                onValueChange={setEditDesc}
                disabled={!canUpdateKb}
                placeholder="简要描述知识库覆盖范围..."
              />
            </PageSettingRow>

            <PageSettingRow
              label="稳定文档主干保护"
              description="开启后，Agent 修改已确认文档需经提案审批"
            >
              <Switch
                checked={protectStablePages}
                onCheckedChange={setProtectStablePages}
                disabled={!canUpdateKb}
                aria-label="稳定文档主干保护"
              />
            </PageSettingRow>

            {canWritePages && (
              <PageSettingRow
                label="检索与向量索引"
                description="重建全部 OKF 章节与原文的检索及向量索引（开启或切换向量模型后执行）"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={reindexing}
                    onClick={() => void handleReindex()}
                  >
                    {reindexing ? "重建中…" : "重建索引"}
                  </Button>
                  {reindexSummary && (
                    <span className="text-[12px] text-[#6B7280]">
                      {reindexSummary}
                    </span>
                  )}
                </div>
              </PageSettingRow>
            )}
          </PageSettingSection>

          <PageSettingSection title="问答配置">
            <PageSettingRow label="问答场景">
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
                <SelectTrigger aria-label="问答场景" className="max-w-[260px]">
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

            <PageSettingRow label="欢迎标题">
              <Input
                aria-label="欢迎标题"
                value={qaWelcomeTitle}
                onValueChange={setQaWelcomeTitle}
                disabled={!canUpdateKb}
                placeholder="留空则按场景自动生成"
              />
            </PageSettingRow>

            <PageSettingRow label="欢迎副标题">
              <Input
                aria-label="欢迎副标题"
                value={qaWelcomeSubtitle}
                onValueChange={setQaWelcomeSubtitle}
                disabled={!canUpdateKb}
                placeholder="留空则按场景自动生成"
              />
            </PageSettingRow>

            <PageSettingRow label="自动推荐提问">
              <Switch
                checked={qaAutoStarters}
                onCheckedChange={setQaAutoStarters}
                disabled={!canUpdateKb}
                aria-label="自动推荐提问"
              />
            </PageSettingRow>

            <PageSettingRow
              label="严格引用模式"
              description="依据不足时明确拒答"
            >
              <Switch
                checked={qaDefaultStrict}
                onCheckedChange={setQaDefaultStrict}
                disabled={!canUpdateKb}
                aria-label="严格引用模式"
              />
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
                    <span>自定义提示与固定提问</span>
                  </span>
                  {configuredAdvancedCount > 0 && (
                    <span className="font-mono text-[12px] font-normal tabular-nums text-[#6B7280]">
                      已配置 {configuredAdvancedCount} 项
                    </span>
                  )}
                </CollapsibleTrigger>
                <CollapsibleContent className="px-4 py-1">
                  <PageSettingRow
                    label="固定提问"
                    description="每行一条，最多 12 条"
                    align="start"
                  >
                    <div className="flex flex-col gap-1.5">
                      <Textarea
                        aria-label="固定提问"
                        rows={3}
                        value={qaPinnedText}
                        onValueChange={setQaPinnedText}
                        disabled={!canUpdateKb}
                        placeholder={
                          "梳理核心调用链路与鉴权流程\n总结常见故障排查步骤"
                        }
                      />
                      <div className="flex items-center justify-end gap-2 text-[11.5px]">
                        {pinnedLineCount > MAX_PINNED_QUESTIONS && (
                          <span className="font-medium text-[#B42318]">
                            超出 {MAX_PINNED_QUESTIONS} 条将自动截断
                          </span>
                        )}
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

                  <PageSettingRow label="回答格式" align="start">
                    <Textarea
                      aria-label="回答格式"
                      rows={3}
                      value={qaAnswerTemplate}
                      onValueChange={setQaAnswerTemplate}
                      disabled={!canUpdateKb}
                      placeholder="例如：先给结论，再按步骤列出要点并标注引用"
                    />
                  </PageSettingRow>

                  <PageSettingRow label="附加指令" align="start">
                    <Textarea
                      aria-label="附加指令"
                      rows={3}
                      value={qaCustomInstructions}
                      onValueChange={setQaCustomInstructions}
                      disabled={!canUpdateKb}
                      placeholder="例如：涉及金额与风控规则时注明生效版本"
                    />
                  </PageSettingRow>
                </CollapsibleContent>
              </Collapsible>
            </div>
          </PageSettingSection>
        </form>

        <PageSettingSection title="数据与导出">
          <PageSettingRow label="知识库 ID">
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
                    复制
                  </>
                )}
              </Button>
            </div>
          </PageSettingRow>

          <PageSettingRow
            label="OKF 知识包备份"
            description="导出或导入标准 JSON 归档"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleExport()}
              >
                <Download size={13} aria-hidden="true" />
                导出 OKF 备份
              </Button>
              {canWritePages && (
                <>
                  <input
                    ref={importFileInputRef}
                    type="file"
                    accept=".json,application/json"
                    aria-label="选择 OKF 备份 JSON 文件"
                    className="sr-only"
                    onChange={(e) => void handleImportFileSelected(e)}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => importFileInputRef.current?.click()}
                  >
                    <Upload size={13} aria-hidden="true" />
                    导入 OKF 备份
                  </Button>
                </>
              )}
            </div>
          </PageSettingRow>
        </PageSettingSection>

        {canDeleteKb && (
          <PageSettingSection title="危险操作">
            <PageSettingRow
              label="删除知识库"
              description="永久删除全部文档与资料，不可撤销"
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
                  <AlertDialogTitle>确认删除「{kb.name}」？</AlertDialogTitle>
                  <AlertDialogDescription>
                    此操作不可撤销，将永久删除该知识库内的全部文档与资料。
                  </AlertDialogDescription>
                  <div className="flex justify-end gap-2">
                    <AlertDialogClose>取消</AlertDialogClose>
                    <AlertDialogClose
                      value="confirm"
                      destructive
                      data-agent-confirm={`永久删除知识库 ${kb.name} 并返回知识库列表`}
                      onClick={() => void handleDeleteKb()}
                    >
                      确认删除
                    </AlertDialogClose>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
            </PageSettingRow>
          </PageSettingSection>
        )}
      </PageSettingBody>

      <Dialog
        open={importDraft !== null}
        onOpenChange={(open) => {
          if (!open && !importingOkf) {
            setImportDraft(null);
            setImportCommitMessage("");
          }
        }}
      >
        <DialogBackdrop />
        <DialogContent className="max-w-md">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>导入 OKF 备份</DialogTitle>
              <DialogDescription>
                {importDraft?.filename ?? ""} · 共{" "}
                {importDraft?.files.length ?? 0} 个文件
              </DialogDescription>
            </div>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭导入备份弹窗"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <form
            className="flex flex-col gap-3.5"
            onSubmit={handleConfirmImportOkf}
          >
            <Field name="importMode">
              <FieldLabel>导入模式</FieldLabel>
              <SegmentedControl
                aria-label="选择 OKF 导入模式"
                value={importMode}
                onValueChange={(val) => {
                  if (val === "merge" || val === "replace") {
                    setImportMode(val);
                  }
                }}
              >
                <SegmentedControlItem value="merge">
                  合并导入
                </SegmentedControlItem>
                <SegmentedControlItem value="replace">
                  覆盖替换
                </SegmentedControlItem>
              </SegmentedControl>
            </Field>

            <p className="m-0 text-[12px] leading-relaxed text-[#6B7280]">
              {importMode === "merge"
                ? "仅新增或更新备份中包含的文档，保留知识库内其他现有文档。"
                : "将删除知识库中未包含在本次备份内的现有文档，并以备份内容为准重建索引。"}
            </p>

            <Field name="importCommitMessage">
              <FieldLabel>提交说明（可选）</FieldLabel>
              <Input
                value={importCommitMessage}
                disabled={importingOkf}
                onValueChange={setImportCommitMessage}
                placeholder="留空则自动记录导入文件数量"
              />
            </Field>

            <div className="mt-1 flex justify-end gap-2">
              <DialogClose
                render={
                  <Button variant="ghost" size="sm" disabled={importingOkf} />
                }
              >
                取消
              </DialogClose>
              <Button
                type="submit"
                size="sm"
                variant={importMode === "replace" ? "destructive" : "default"}
                disabled={importingOkf}
              >
                {importingOkf && (
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                )}
                {importingOkf
                  ? "导入中..."
                  : importMode === "replace"
                    ? "确认覆盖替换"
                    : "确认合并导入"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingLeaveView !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeaveView(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>放弃未保存的修改？</AlertDialogTitle>
          <AlertDialogDescription>
            离开当前页面将丢弃尚未保存的更改。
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
