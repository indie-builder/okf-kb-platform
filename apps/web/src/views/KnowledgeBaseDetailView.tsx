import * as L from "lucide-react";
import {
  type ChangeEvent,
  type ComponentType,
  type FormEvent,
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
import * as Dlg from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import * as SC from "@/components/ui/segmented-control";
import * as Sel from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/lib/auth-context";
import type { KbSubView, WikiMode } from "@/lib/router";
import { cn } from "@/lib/utils";
import type * as T from "@/types";

const lv = <P, K extends string>(
  fn: () => Promise<Record<K, ComponentType<P>>>,
  k: K,
) => lazy(() => fn().then((m) => ({ default: m[k] })));

const CrossKbChatView = lv(
  () => import("@/views/CrossKbChatView"),
  "CrossKbChatView",
);
const GraphView = lv(() => import("@/views/GraphView"), "GraphView");
const KbIntegrationsView = lv(
  () => import("@/views/KbIntegrationsView"),
  "KbIntegrationsView",
);
const KbSearchLabView = lv(
  () => import("@/views/KbSearchLabView"),
  "KbSearchLabView",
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
const WIKI_MODES = [
  ["docs", L.BookOpen, "文档"],
  ["search", L.Search, "检索"],
  ["graph", L.Network, "图谱"],
] as const;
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

function isImportFile(x: unknown): x is T.ImportOkfFile {
  if (!x || typeof x !== "object") return false;
  const r = x as { path?: unknown; content?: unknown };
  return (
    typeof r.path === "string" &&
    typeof r.content === "string" &&
    !!r.path.trim()
  );
}

const SubViewFallback = () => (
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
          "mt-2 h-32 w-full rounded-xl",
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
      <div className="flex justify-end gap-2">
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
  kbStats?: { pageCount: number; sourceCount: number };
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
  onOpenWikiPage: (p: string, s?: string, prov?: boolean) => void;
  onOpenExternalWikiPage?: (kbId: string, p: string, s?: string) => void;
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

export function KnowledgeBaseDetailView(props: KnowledgeBaseDetailViewProps) {
  const {
    config,
    workspace,
    kb,
    activeView,
    wikiMode,
    onNavigateView,
    onKbUpdated,
    onNotify,
  } = props;
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canUpdate = hasPermission("kb:update");
  const canDelete = hasPermission("kb:delete");
  const canWrite = hasPermission("page:write");

  const [draft, setDraft] = useState(() => toDraft(kb));
  const [ui, setUi] = useState({
    advOpen: false,
    saving: false,
    reindexing: false,
    reindexMsg: null as string | null,
    copiedId: false,
    leaveView: null as KbSubView | null,
    createPath: null as string | null,
    importDraft: null as { filename: string; files: T.ImportOkfFile[] } | null,
    importMode: "merge" as T.ImportOkfBundleMode,
    importMsg: "",
    importing: false,
  });
  const setU = (p: Partial<typeof ui>) => setUi((s) => ({ ...s, ...p }));
  const patch = (p: Partial<KbDraft>) => setDraft((d) => ({ ...d, ...p }));
  const resetDraft = useCallback(() => setDraft(toDraft(kb)), [kb]);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const prevViewRef = useRef(activeView);
  const prevKbRef = useRef(kb.id);
  const bypassRef = useRef(false);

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
    setDraft(toDraft(kb));
    setUi((s) => ({
      ...s,
      leaveView: null,
      createPath: null,
      reindexMsg: null,
    }));
  }, [kb]);

  const draftQa = toQaConfig(draft);
  const base = toDraft(kb);
  const isDirty =
    canUpdate &&
    (draft.name.trim() !== base.name.trim() ||
      draft.desc.trim() !== base.desc.trim() ||
      draft.mode !== base.mode ||
      draft.lang !== base.lang ||
      draft.protectStablePages !== base.protectStablePages ||
      JSON.stringify(draftQa) !== JSON.stringify(toQaConfig(base)));

  useEffect(() => {
    if (prevKbRef.current !== kb.id) {
      prevKbRef.current = kb.id;
      prevViewRef.current = activeView;
      bypassRef.current = false;
      return;
    }
    if (
      prevViewRef.current === "settings" &&
      activeView !== "settings" &&
      isDirty &&
      !bypassRef.current
    ) {
      setUi((s) => ({ ...s, leaveView: activeView }));
      onNavigateView("settings");
      return;
    }
    bypassRef.current = false;
    prevViewRef.current = activeView;
  }, [activeView, isDirty, kb.id, onNavigateView]);

  useEffect(() => {
    if (activeView !== "settings" || !isDirty) return undefined;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [activeView, isDirty]);

  const saveSettings = useCallback(async () => {
    if (!canUpdate || !draft.name.trim() || !isDirty || ui.saving) return;
    setUi((s) => ({ ...s, saving: true }));
    await guard(async () => {
      await api.updateKb(config, kb.id, {
        name: draft.name.trim(),
        description: draft.desc.trim(),
        mode: draft.mode,
        language: draft.lang.trim() || "zh-CN",
        protectStablePages: draft.protectStablePages,
        qaConfig: draftQa,
      });
      await onKbUpdated();
      onNotify("知识库配置已更新", "success");
    }, "更新知识库配置失败");
    setUi((s) => ({ ...s, saving: false }));
  }, [
    canUpdate,
    config,
    draft,
    draftQa,
    guard,
    isDirty,
    kb.id,
    onKbUpdated,
    onNotify,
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

  const onImportFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void guard(async () => {
      const parsed: unknown = JSON.parse(await file.text());
      const raw =
        parsed && typeof parsed === "object" && "files" in parsed
          ? (parsed as { files?: unknown }).files
          : null;
      if (!Array.isArray(raw) || !raw.length)
        return onNotify("备份文件格式无效：缺少非空 files 数组", "error");
      const files = raw
        .filter(isImportFile)
        .map(({ path, content }) => ({ path, content }));
      if (!files.length)
        return onNotify("备份文件中未解析到有效文档条目", "error");
      setU({
        importMode: "merge",
        importMsg: "",
        importDraft: { filename: file.name, files },
      });
    }, "解析 OKF 备份 JSON 失败");
  };

  const onConfirmImport = async (e: FormEvent) => {
    e.preventDefault();
    if (!canWrite || !ui.importDraft || ui.importing) return;
    setU({ importing: true });
    await guard(async () => {
      const res = await api.importOkfBundle(config, kb.id, {
        files: ui.importDraft!.files,
        mode: ui.importMode,
        ...(ui.importMsg.trim() ? { commitMessage: ui.importMsg.trim() } : {}),
      });
      setU({ importDraft: null, importMsg: "" });
      await onKbUpdated();
      props.onBadgesChanged();
      onNotify(
        res.removedFiles > 0
          ? `已导入 ${res.importedFiles} 个文件，清理 ${res.removedFiles} 个旧文件（共 ${res.pageCount} 篇文档）`
          : `已导入 ${res.importedFiles} 个文件（共 ${res.pageCount} 篇文档）`,
        "success",
      );
    }, "导入 OKF 备份失败");
    setU({ importing: false });
  };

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
      const msg = r.hybridEnabled
        ? `已重建 ${r.sectionCount} 个章节索引与 ${r.embeddingCount} 条向量`
        : `已重建 ${r.pageCount} 篇文档、${r.sectionCount} 个章节索引`;
      setU({ reindexMsg: msg });
      onNotify(msg, "success");
    }, "重建索引失败");
    setU({ reindexing: false });
  };

  const wrap = (key: string, label: string, node: ReactNode) => (
    <ErrorBoundary resetKey={`${key}:${kb.id}`} label={label}>
      <Suspense fallback={<SubViewFallback />}>{node}</Suspense>
    </ErrorBoundary>
  );
  const shared = { config, kb, onNotify };

  if (activeView === "wiki") {
    const sw = (
      <SC.SegmentedControl
        aria-label="切换知识文档视图"
        value={wikiMode}
        onValueChange={(v) =>
          (v === "docs" || v === "search" || v === "graph") &&
          props.onChangeWikiMode(v)
        }
      >
        {WIKI_MODES.map(([val, Icon, lbl]) => (
          <SC.SegmentedControlItem key={val} value={val}>
            <Icon size={12.5} aria-hidden />
            {lbl}
          </SC.SegmentedControlItem>
        ))}
      </SC.SegmentedControl>
    );
    if (wikiMode === "graph")
      return wrap(
        "graph",
        "知识图谱",
        <GraphView
          key={kb.id}
          {...shared}
          modeSwitcher={sw}
          onOpenInWiki={props.onOpenWikiPage}
        />,
      );
    if (wikiMode === "search")
      return wrap(
        "search",
        "知识检索",
        <KbSearchLabView
          key={kb.id}
          config={config}
          workspace={workspace}
          kb={kb}
          initialQuery={props.searchQuery}
          modeSwitcher={sw}
          onQueryExecuted={props.onSyncSearchQuery}
          onOpenInWiki={props.onOpenWikiPage}
        />,
      );
    return wrap(
      "wiki",
      "知识文档",
      <WikiView
        key={kb.id}
        {...shared}
        requestedPath={props.requestedPage}
        requestedSection={props.requestedSection}
        initialCreatePath={ui.createPath}
        onInitialCreatePathConsumed={() => setU({ createPath: null })}
        openProvenance={props.openProvenance}
        modeSwitcher={!props.immersive ? sw : undefined}
        immersive={props.immersive}
        onToggleImmersive={props.onToggleImmersive}
        onPathChange={props.onSyncWikiPath}
        onSearchFullText={(q) => props.onChangeWikiMode("search", q)}
      />,
    );
  }

  if (activeView === "ask")
    return wrap(
      "ask",
      "智能问答",
      <CrossKbChatView
        key={kb.id}
        config={config}
        workspace={workspace}
        kbs={props.kbs}
        lockedKbId={kb.id}
        requestedKbId={kb.id}
        requestedSessionId={props.requestedSessionId}
        onSyncChatRoute={(n, r) => props.onSyncAskSession?.(n.sessionId, r)}
        onExpandToCrossKb={props.onExpandToCrossKbChat}
        onJumpToCitation={(id, p, s) =>
          id === kb.id
            ? props.onOpenWikiPage(p, s)
            : props.onOpenExternalWikiPage?.(id, p, s)
        }
        onJumpToKbJobs={(id, f) =>
          id === kb.id
            ? props.onNavigateQuality(f)
            : props.onOpenExternalKbQuality?.(id, f)
        }
        onJumpToKbSources={(id) =>
          id === kb.id
            ? props.onNavigateSources()
            : props.onOpenExternalKbSources?.(id)
        }
        onNotify={onNotify}
      />,
    );

  if (activeView === "sources" || activeView === "quality") {
    const openProv = (p: string, prov?: boolean) =>
      props.onOpenWikiPage(p, undefined, prov);
    return wrap(
      activeView,
      activeView === "sources" ? "资料接入" : "更新与质量",
      <SourcesJobsView
        key={kb.id}
        {...shared}
        section={activeView}
        focusSync={activeView === "sources" ? props.focusSync : undefined}
        highlightFeedbackId={
          activeView === "quality" ? (props.highlightFeedbackId ?? null) : null
        }
        onNavigateSection={(n) =>
          (n === "sources" || n === "quality") && onNavigateView(n)
        }
        onNavigateQuality={props.onNavigateQuality}
        onOpenInWiki={openProv}
        onNavigateWiki={openProv}
        onCreatePageFromLint={(p) => {
          setU({ createPath: p });
          onNavigateView("wiki");
          props.onChangeWikiMode("docs");
        }}
        onKbUpdated={() => void onKbUpdated()}
        onBadgesChanged={props.onBadgesChanged}
        onOpenFeedbackCountChange={props.onOpenFeedbackCountChange}
        onOpenProposalCountChange={props.onOpenProposalCountChange}
      />,
    );
  }

  if (activeView === "integrations")
    return wrap(
      "integrations",
      "API 与 MCP",
      <KbIntegrationsView
        key={kb.id}
        {...shared}
        workspace={workspace}
        onOpenApiKeys={props.onOpenGovernanceApiKeys}
      />,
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
        <Sel.SelectTrigger aria-label={label} className="max-w-[260px]">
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
      />
    </Row>
  );
  const swRow = (
    k: "protectStablePages" | "autoStarters" | "defaultStrict",
    label: string,
    desc?: string,
  ) => (
    <Row label={label} description={desc}>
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
  const onLeave = () => {
    const t = ui.leaveView;
    setU({ leaveView: null });
    resetDraft();
    if (t) {
      bypassRef.current = true;
      onNavigateView(t);
    }
  };

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.Settings size={16} />}
        title="知识库设置"
        meta={
          <span className="truncate text-[12px] text-[#6B7280]">{kb.name}</span>
        }
        actions={
          canUpdate ? (
            isDirty ? (
              <>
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
          className="flex flex-col gap-9"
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
              "开启后，Agent 修改已确认文档需经提案审批",
            )}
            {canWrite && (
              <Row
                label="检索与向量索引"
                description="重建全部 OKF 章节与原文的检索及向量索引（开启或切换向量模型后执行）"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={ui.reindexing}
                    onClick={() => void onReindex()}
                  >
                    {ui.reindexing ? "重建中…" : "重建索引"}
                  </Button>
                  {ui.reindexMsg && (
                    <span className="text-[12px] text-[#6B7280]">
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
            {swRow("defaultStrict", "严格引用模式", "依据不足时明确拒答")}
            <div className="pt-4">
              <Col.Collapsible
                open={ui.advOpen}
                onOpenChange={(advOpen) => setU({ advOpen })}
              >
                <Col.CollapsibleTrigger className="justify-between px-3.5 py-2.5 text-[13px] font-medium text-[#0F0F10]">
                  <span className="flex items-center gap-2">
                    <L.ChevronDown
                      size={14}
                      className={cn(
                        "shrink-0 text-[#6B7280] transition-transform duration-150",
                        !ui.advOpen && "-rotate-90",
                      )}
                      aria-hidden
                    />
                    <span>自定义提示与固定提问</span>
                  </span>
                  {advCount > 0 && (
                    <span className="font-mono text-[12px] font-normal tabular-nums text-[#6B7280]">
                      已配置 {advCount} 项
                    </span>
                  )}
                </Col.CollapsibleTrigger>
                <Col.CollapsibleContent className="px-4 py-1">
                  <Row
                    label="固定提问"
                    description="每行一条，最多 12 条"
                    align="start"
                  >
                    <div className="flex flex-col gap-1.5">
                      <Textarea
                        aria-label="固定提问"
                        rows={3}
                        value={draft.pinnedText}
                        onValueChange={(pinnedText) => patch({ pinnedText })}
                        disabled={!canUpdate}
                        placeholder={
                          "梳理核心调用链路与鉴权流程\n总结常见故障排查步骤"
                        }
                      />
                      <div className="flex items-center justify-end gap-2 text-[11.5px]">
                        {pinnedCount > MAX_PINNED && (
                          <span className="font-medium text-[#B42318]">
                            超出 {MAX_PINNED} 条将自动截断
                          </span>
                        )}
                        <span
                          className={cn(
                            "font-mono tabular-nums",
                            pinnedCount > MAX_PINNED
                              ? "font-semibold text-[#B42318]"
                              : "text-[#6B7280]",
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
            </div>
          </Section>
        </form>

        <Section title="数据与导出">
          <Row label="知识库 ID">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5">
              <code className="truncate font-mono text-[12.5px] text-[#0F0F10]">
                {kb.id}
              </code>
              <Button
                variant="outline"
                size="xs"
                className="shrink-0 bg-white"
                onClick={() => void onCopyId()}
              >
                {ui.copiedId ? (
                  <L.Check size={12} className="text-[#00C352]" aria-hidden />
                ) : (
                  <L.Copy size={12} aria-hidden />
                )}
                {ui.copiedId ? "已复制" : "复制"}
              </Button>
            </div>
          </Row>
          <Row label="OKF 知识包备份" description="导出或导入标准 JSON 归档">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void onExport()}
              >
                <L.Download size={13} aria-hidden />
                导出 OKF 备份
              </Button>
              {canWrite && (
                <>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".json,application/json"
                    aria-label="选择 OKF 备份 JSON 文件"
                    className="sr-only"
                    onChange={onImportFile}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => fileRef.current?.click()}
                  >
                    <L.Upload size={13} aria-hidden />
                    导入 OKF 备份
                  </Button>
                </>
              )}
            </div>
          </Row>
        </Section>

        {canDelete && (
          <Section title="危险操作">
            <Row
              label="删除知识库"
              description="永久删除全部文档与资料，不可撤销"
            >
              <AD.AlertDialog>
                <AD.AlertDialogTrigger
                  className={cn(
                    buttonVariants({ variant: "destructive", size: "sm" }),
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
            </Row>
          </Section>
        )}
      </P.PageSettingBody>

      <Dlg.Dialog
        open={ui.importDraft !== null}
        onOpenChange={(o) =>
          !o && !ui.importing && setU({ importDraft: null, importMsg: "" })
        }
      >
        <Dlg.DialogBackdrop />
        <Dlg.DialogContent className="max-w-md">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <Dlg.DialogTitle>导入 OKF 备份</Dlg.DialogTitle>
              <Dlg.DialogDescription>
                {ui.importDraft?.filename ?? ""} · 共{" "}
                {ui.importDraft?.files.length ?? 0} 个文件
              </Dlg.DialogDescription>
            </div>
            <Dlg.DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭导入备份弹窗"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
            >
              <L.X size={15} aria-hidden />
            </Dlg.DialogClose>
          </div>
          <form className="flex flex-col gap-3.5" onSubmit={onConfirmImport}>
            <Field name="importMode">
              <FieldLabel>导入模式</FieldLabel>
              <SC.SegmentedControl
                aria-label="选择 OKF 导入模式"
                value={ui.importMode}
                onValueChange={(v) =>
                  (v === "merge" || v === "replace") && setU({ importMode: v })
                }
              >
                <SC.SegmentedControlItem value="merge">
                  合并导入
                </SC.SegmentedControlItem>
                <SC.SegmentedControlItem value="replace">
                  覆盖替换
                </SC.SegmentedControlItem>
              </SC.SegmentedControl>
            </Field>
            <p className="m-0 text-[12px] leading-relaxed text-[#6B7280]">
              {ui.importMode === "merge"
                ? "仅新增或更新备份中包含的文档，保留知识库内其他现有文档。"
                : "将删除知识库中未包含在本次备份内的现有文档，并以备份内容为准重建索引。"}
            </p>
            <Field name="importCommitMessage">
              <FieldLabel>提交说明（可选）</FieldLabel>
              <Input
                value={ui.importMsg}
                disabled={ui.importing}
                onValueChange={(importMsg) => setU({ importMsg })}
                placeholder="留空则自动记录导入文件数量"
              />
            </Field>
            <div className="mt-1 flex justify-end gap-2">
              <Dlg.DialogClose
                render={
                  <Button variant="ghost" size="sm" disabled={ui.importing} />
                }
              >
                取消
              </Dlg.DialogClose>
              <Button
                type="submit"
                size="sm"
                variant={
                  ui.importMode === "replace" ? "destructive" : "default"
                }
                disabled={ui.importing}
              >
                {ui.importing && (
                  <L.Loader2 size={12} className="animate-spin" aria-hidden />
                )}
                {ui.importing
                  ? "导入中..."
                  : ui.importMode === "replace"
                    ? "确认覆盖替换"
                    : "确认合并导入"}
              </Button>
            </div>
          </form>
        </Dlg.DialogContent>
      </Dlg.Dialog>

      <AD.AlertDialog
        open={ui.leaveView !== null}
        onOpenChange={(o) => !o && setU({ leaveView: null })}
      >
        <ConfirmContent
          title="放弃未保存的修改？"
          desc="离开当前页面将丢弃尚未保存的更改。"
          cancel="继续编辑"
          ok="放弃并离开"
          onOk={onLeave}
        />
      </AD.AlertDialog>
    </P.PageShell>
  );
}
