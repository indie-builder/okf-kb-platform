import { useUnsavedChanges } from "@/lib/unsaved";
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
import {
  KB_VIEW_LABELS,
  type KbSubView,
  type SearchOptions,
} from "@/lib/router";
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
const MAX_IMPORT_FILES = 2000;
const BASE64_CHUNK = 0x4000;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const UTF8_ENCODER = new TextEncoder();

type PortableImportFile = T.ImportOkfFile & {
  encoding?: T.BundleFileEncoding;
};

const isPortableFolderPath = (rel: string) =>
  Boolean(rel) &&
  !rel.includes("\0") &&
  rel
    .split("/")
    .every(
      (seg) => seg.length > 0 && !seg.startsWith(".") && seg !== "node_modules",
    );

const decodeLosslessUtf8 = (bytes: Uint8Array) => {
  if (bytes.includes(0)) return null;
  try {
    const content = UTF8_DECODER.decode(bytes);
    const reencoded = UTF8_ENCODER.encode(content);
    return reencoded.length === bytes.length &&
      reencoded.every((b, i) => b === bytes[i])
      ? content
      : null;
  } catch {
    return null;
  }
};

const encodePortableFile = (
  path: string,
  bytes: Uint8Array,
): PortableImportFile => {
  const utf8 = decodeLosslessUtf8(bytes);
  if (utf8 !== null) return { path, content: utf8, encoding: "utf8" };
  const binary = Array.from(
    { length: Math.ceil(bytes.length / BASE64_CHUNK) },
    (_, i) =>
      String.fromCharCode(
        ...bytes.subarray(i * BASE64_CHUNK, (i + 1) * BASE64_CHUNK),
      ),
  ).join("");
  return { path, content: btoa(binary), encoding: "base64" };
};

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

const SubViewFallback = () => (
  <div className="flex h-full min-h-0 flex-1 flex-col bg-white">
    <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[#E4E6EB] px-6">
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
          "mt-2 h-32 w-full rounded-[10px]",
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
  activeView: Exclude<KbSubView, "integrations">;
  searchQuery?: string;
  searchOptions?: SearchOptions;
  requestedPage?: string;
  scenarioReview?: boolean;
  scenarioEdit?: "new" | "edit";
  onScenarioChange: (
    path?: string,
    query?: string,
    review?: boolean,
    replace?: boolean,
  ) => void;
  onSyncScenarioEdit?: (
    edit?: "new" | "edit",
    pagePath?: string,
    replace?: boolean,
  ) => void;
  requestedSection?: string;
  openProvenance?: boolean;
  connectionId?: string;
  jobId?: string;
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
    createPath: null as string | null,
    importDraft: null as {
      filename: string;
      files: PortableImportFile[];
      portable?: boolean;
    } | null,
    importMode: "merge" as T.ImportOkfBundleMode,
    importMsg: "",
    importing: false,
    importResult: null as T.ImportOkfBundleResponse | null,
  });
  const setU = (p: Partial<typeof ui>) => setUi((s) => ({ ...s, ...p }));
  const patch = (p: Partial<KbDraft>) => setDraft((d) => ({ ...d, ...p }));
  const resetDraft = useCallback(() => setDraft(toDraft(kb)), [kb]);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const directoryRef = useRef<HTMLInputElement | null>(null);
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

  useUnsavedChanges(
    activeView === "settings" && isDirty ? `「${kb.name}」的知识库设置` : null,
  );
  useEffect(() => {
    if (activeView !== "settings") resetDraft();
  }, [activeView, resetDraft]);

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
    const selection = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!selection.length) return;
    void guard(async () => {
      const [file] = selection;
      const firstRel = file.webkitRelativePath.replaceAll("\\", "/");
      const folder = firstRel.includes("/") ? firstRel.split("/")[0] : "";
      let bundle: unknown;
      if (folder) {
        const eligible = selection
          .map((f) => {
            const rel = f.webkitRelativePath.replaceAll("\\", "/");
            return {
              file: f,
              path: rel.startsWith(`${folder}/`)
                ? rel.slice(folder.length + 1)
                : "",
            };
          })
          .filter(({ path }) => isPortableFolderPath(path));
        if (!eligible.length || eligible.length > MAX_IMPORT_FILES)
          return onNotify(
            "请检查知识包，需包含 1 至 2000 个有效文件。",
            "error",
          );
        bundle = {
          portable: true,
          files: await Promise.all(
            eligible.map(async ({ file: f, path }) =>
              encodePortableFile(path, new Uint8Array(await f.arrayBuffer())),
            ),
          ),
        };
      } else {
        bundle = JSON.parse(await file.text());
      }
      const { ImportOkfBundleInputSchema } = await import("@okf-kb/shared/okf");
      const result = ImportOkfBundleInputSchema.safeParse(bundle);
      if (!result.success)
        return onNotify("请检查知识包，需包含 1 至 2000 个有效文件。", "error");
      const portable =
        result.data.portable ??
        result.data.files.some(
          (item) =>
            item.encoding === "base64" ||
            !item.path.toLowerCase().endsWith(".md"),
        );
      setU({
        importMode: "merge",
        importMsg: "",
        importResult: null,
        importDraft: {
          filename: folder || file.name,
          files: result.data.files,
          portable,
        },
      });
    }, "无法读取知识包，请检查文件格式");
  };

  const onConfirmImport = async (e: FormEvent) => {
    e.preventDefault();
    const importDraft = ui.importDraft;
    if (!canWrite || !importDraft || ui.importing) return;
    setU({ importing: true });
    await guard(async () => {
      const res = await api.importOkfBundle(config, kb.id, {
        files: importDraft.files,
        mode: ui.importMode,
        ...(importDraft.portable ? { portable: true } : {}),
        ...(ui.importMsg.trim() ? { commitMessage: ui.importMsg.trim() } : {}),
      });
      setU({ importDraft: null, importMsg: "", importResult: res });
      await onKbUpdated();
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
      const msg = `已重建 ${r.pageCount} 篇文档、${r.sectionCount} 个章节的 OKF 索引`;
      setU({ reindexMsg: msg });
      onNotify(msg, "success");
    }, "重建 OKF 索引失败");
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
        editMode={props.scenarioEdit}
        onChange={props.onScenarioChange}
        onSyncEditMode={props.onSyncScenarioEdit}
        onOpenPage={props.onOpenWikiPage}
        onOpenExternalWikiPage={props.onOpenExternalWikiPage}
        onOpenExternalScenario={props.onOpenExternalScenario}
        onOpenAudit={props.onOpenAudit}
        onOpenProposal={props.onOpenProposal}
        onOpenEvals={props.onOpenEvals}
        onOpenLedgers={props.onOpenLedgers}
        onOpenGraphImpact={props.onOpenGraphImpact}
        onView={onNavigateView}
        onUpdated={onKbUpdated}
        onRequested={() => {
          props.onBadgesChanged();
          props.onRequestScope(true, true);
        }}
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
      "OKF 文档",
      <WikiView
        key={kb.id}
        {...shared}
        requestedPath={props.requestedPage}
        requestedSection={props.requestedSection}
        initialCreatePath={ui.createPath}
        onInitialCreatePathConsumed={() => setU({ createPath: null })}
        openProvenance={props.openProvenance}
        immersive={props.immersive}
        onToggleImmersive={props.onToggleImmersive}
        onPathChange={props.onSyncWikiPath}
        onSearchFullText={props.onSearchFullText}
        onAddContent={onNavigateView}
        onPagesChanged={onKbUpdated}
      />,
    );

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
        onNavigateJobs={
          hasPermission("compile:run")
            ? (id) => onNavigateView("jobs", id)
            : undefined
        }
        onOpenSources={props.onOpenSources}
        onSyncCompleted={onKbUpdated}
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
        selectedProposalId={props.proposalId}
        onSelectProposalId={props.onSelectProposalId}
        onOpenScenarioPage={(page) => props.onScenarioChange(page, "", false)}
        highlightFeedbackId={props.highlightFeedbackId}
        onNavigateSection={onNavigateView}
        onNavigateWiki={(path, prov) =>
          props.onOpenWikiPage(path, undefined, prov)
        }
        onCreatePageFromLint={(path) => {
          setU({ createPath: path });
          onNavigateView("wiki");
        }}
        onKbUpdated={() => void onKbUpdated()}
        onBadgesChanged={props.onBadgesChanged}
        onOpenProposalCountChange={props.onOpenProposalCountChange}
      >
        {activeView === "exchange" && (
          <div className="border-b border-[#E4E6EB] px-6 max-[860px]:px-4">
            <Row
              label="导入与导出"
              description="导入 OKF 便携目录（支持 Markdown、SQL、YAML 与图片等资源），或用 JSON 备份和恢复知识包。不含同步配置。"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void onExport()}
                >
                  <L.Download size={13} aria-hidden />
                  导出 JSON
                </Button>
                {canWrite && (
                  <>
                    <input
                      ref={directoryRef}
                      type="file"
                      multiple
                      {...{ webkitdirectory: "" }}
                      aria-label="选择 Knowledge Compiler 目录"
                      className="hidden"
                      onChange={onImportFile}
                    />
                    <Button
                      size="sm"
                      onClick={() => directoryRef.current?.click()}
                    >
                      <L.FolderOpen size={13} aria-hidden />
                      导入目录
                    </Button>
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".json,application/json"
                      aria-label="选择 OKF 备份 JSON 文件"
                      className="hidden"
                      onChange={onImportFile}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => fileRef.current?.click()}
                    >
                      <L.Upload size={13} aria-hidden />
                      导入 JSON
                    </Button>
                  </>
                )}
              </div>
            </Row>
            {ui.importResult && (
              <div
                role="status"
                className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[8px] border border-[#A7F3C4] bg-[#ECFDF3] px-3.5 py-2.5 text-[13px] text-[#007A33]"
              >
                <L.CircleCheck
                  size={16}
                  className="shrink-0 text-[#00C352]"
                  aria-hidden
                />
                <div className="min-w-0 flex-1 basis-44 tabular-nums">
                  已导入 {ui.importResult.importedFiles} 个文件
                  {ui.importResult.removedFiles > 0 &&
                    `，移除 ${ui.importResult.removedFiles} 个旧文件`}
                  <div className="mt-0.5 text-xs text-[#007A33]">
                    导入后共 {ui.importResult.pageCount} 篇文档，
                    {ui.importResult.sectionCount} 个章节
                  </div>
                </div>
                {ui.importResult.pageCount > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-[#A7F3C4] bg-white text-[#007A33] hover:bg-[#ECFDF3]"
                    onClick={() => onNavigateView("wiki")}
                  >
                    阅读文档
                    <L.ArrowRight size={13} aria-hidden />
                  </Button>
                )}
              </div>
            )}
            <Dlg.Dialog
              open={ui.importDraft !== null}
              onOpenChange={(o) =>
                !o &&
                !ui.importing &&
                setU({ importDraft: null, importMsg: "" })
              }
            >
              <Dlg.DialogBackdrop />
              <Dlg.DialogContent className="max-w-md">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-1 break-all">
                    <Dlg.DialogTitle>导入知识包</Dlg.DialogTitle>
                    <Dlg.DialogDescription className="tabular-nums">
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
                        className="text-[#5C626E] hover:text-[#0F0F10]"
                      />
                    }
                  >
                    <L.X size={15} aria-hidden />
                  </Dlg.DialogClose>
                </div>
                <form
                  className="flex flex-col gap-3.5"
                  onSubmit={onConfirmImport}
                >
                  <Field name="importMode">
                    <FieldLabel>导入模式</FieldLabel>
                    <SC.SegmentedControl
                      aria-label="选择 OKF 导入模式"
                      value={ui.importMode}
                      onValueChange={(v) =>
                        (v === "merge" || v === "replace") &&
                        setU({ importMode: v })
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
                  <p className="m-0 text-[12px] leading-relaxed text-[#5C626E]">
                    {ui.importMode === "merge"
                      ? "同路径文件将被更新，包括目录和日志。保留其他文件。"
                      : ui.importDraft?.portable
                        ? "全量覆盖：更新同路径文件，并删除知识库中未包含在该便携包内的旧文档、非 Markdown 资源（如 SQL、YAML、图片）、原始资料、日志及子目录索引（未包含根 index.md 时仅保留根 index.md）。"
                        : "更新同路径文件并删除包中未包含的旧文档。未包含的原始资料、非 Markdown 资源、日志和子目录索引会保留。"}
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
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={ui.importing}
                        />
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
                        <L.Loader2
                          size={12}
                          className="animate-spin"
                          aria-hidden
                        />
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
          </div>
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

  return (
    <P.PageShell>
      <P.PageHeader
        icon={<L.Settings size={16} />}
        title="知识库设置"
        meta={
          <span className="truncate text-[12.5px] text-[#5C626E]">
            {kb.name}
          </span>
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
                label="OKF 索引"
                description="重建全部 OKF 文档的章节检索与图谱索引"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={ui.reindexing}
                    onClick={() => void onReindex()}
                  >
                    {ui.reindexing ? "重建中…" : "重建 OKF 索引"}
                  </Button>
                  {ui.reindexMsg && (
                    <span className="text-[12px] tabular-nums text-[#5C626E]">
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
                        "shrink-0 text-[#5C626E] transition-transform duration-150",
                        !ui.advOpen && "-rotate-90",
                      )}
                      aria-hidden
                    />
                    <span>自定义提示与固定提问</span>
                  </span>
                  {advCount > 0 && (
                    <span className="font-mono text-[12px] font-normal tabular-nums text-[#5C626E]">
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
                      <div className="flex items-center justify-end gap-2 text-xs">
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
                              : "text-[#5C626E]",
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

        <Section title="知识库标识">
          <Row label="知识库 ID">
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#E4E6EB] bg-[#FAFBFD] px-3 py-1.5">
              <code className="truncate font-mono text-[12.5px] text-[#0F0F10]">
                {kb.id}
              </code>
              <Button
                variant="outline"
                size="xs"
                className="min-w-[76px] shrink-0 justify-center bg-white"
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
    </P.PageShell>
  );
}
