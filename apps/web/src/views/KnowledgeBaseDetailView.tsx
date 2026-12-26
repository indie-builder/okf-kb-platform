import { Download, Save, Settings, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { deleteKb, exportOkf, updateKb } from "@/api";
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
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { KbSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  KnowledgeBase,
  KnowledgeBaseMode,
  Workspace,
} from "@/types";
import { GraphView } from "@/views/GraphView";
import { KbSearchLabView } from "@/views/KbSearchLabView";
import { SourcesJobsView } from "@/views/SourcesJobsView";
import { WikiView } from "@/views/WikiView";

interface KnowledgeBaseDetailViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kb: KnowledgeBase;
  activeView: KbSubView;
  requestedPage?: string;
  requestedSection?: string;
  immersive: boolean;
  onToggleImmersive: () => void;
  onNavigateView: (view: KbSubView) => void;
  onOpenWikiPage: (page: string, section?: string) => void;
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

function normalizeLanguage(lang: string): string {
  return LANGUAGE_ITEMS.some((item) => item.value === lang) ? lang : "zh-CN";
}

export function KnowledgeBaseDetailView({
  config,
  workspace,
  kb,
  activeView,
  requestedPage,
  requestedSection,
  immersive,
  onToggleImmersive,
  onNavigateView,
  onOpenWikiPage,
  onKbUpdated,
  onKbDeleted,
  onBadgesChanged,
  onNotify,
}: KnowledgeBaseDetailViewProps) {
  const [editName, setEditName] = useState(kb.name);
  const [editDesc, setEditDesc] = useState(kb.description ?? "");
  const [editMode, setEditMode] = useState<KnowledgeBaseMode>(kb.mode);
  const [editLang, setEditLang] = useState(() =>
    normalizeLanguage(kb.language),
  );
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setEditName(kb.name);
    setEditDesc(kb.description ?? "");
    setEditMode(kb.mode);
    setEditLang(normalizeLanguage(kb.language));
  }, [kb]);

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

  const handleSaveKbSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editName.trim()) return;
    setSavingSettings(true);
    try {
      await updateKb(config, kb.id, {
        name: editName.trim(),
        description: editDesc.trim() || undefined,
        mode: editMode,
        language: editLang.trim() || "en",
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
  };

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
    return (
      <WikiView
        key={kb.id}
        config={config}
        kb={kb}
        requestedPath={requestedPage}
        requestedSection={requestedSection}
        immersive={immersive}
        onToggleImmersive={onToggleImmersive}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "graph") {
    return (
      <GraphView
        key={kb.id}
        config={config}
        kb={kb}
        onOpenInWiki={(pagePath, section) => onOpenWikiPage(pagePath, section)}
        onNotify={onNotify}
      />
    );
  }

  if (
    activeView === "sources" ||
    activeView === "sync" ||
    activeView === "jobs"
  ) {
    return (
      <SourcesJobsView
        key={kb.id}
        config={config}
        kb={kb}
        section={activeView}
        onNavigateSection={(next) => onNavigateView(next)}
        onOpenInWiki={(pagePath) => onOpenWikiPage(pagePath)}
        onKbUpdated={() => void onKbUpdated()}
        onBadgesChanged={onBadgesChanged}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "search") {
    return (
      <KbSearchLabView
        key={kb.id}
        config={config}
        workspace={workspace}
        kb={kb}
        onOpenInWiki={(pagePath, section) => onOpenWikiPage(pagePath, section)}
      />
    );
  }

  return (
    <PageShell>
      <PageHeader
        icon={<Settings size={16} />}
        title="知识库设置"
        meta={
          <code className="rounded-md bg-[#F3F4F6] px-2 py-0.5 font-mono text-[11px] text-[#6B7280]">
            {kb.name} · {kb.id}
          </code>
        }
        actions={
          <Button
            type="submit"
            form="kb-settings-form"
            size="sm"
            disabled={savingSettings}
          >
            <Save size={13} aria-hidden="true" />
            {savingSettings ? "保存中..." : "保存修改"}
          </Button>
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
            description="配置当前知识库的显示名称、资料形态、默认语言与业务范围说明。"
          >
            <PageSettingRow
              label="知识库名称"
              description="用于侧边栏、知识库体系总览及跨库问答作用域展示。"
            >
              <Input
                aria-label="知识库名称"
                value={editName}
                onValueChange={setEditName}
                required
              />
            </PageSettingRow>

            <PageSettingRow
              label="知识库类型"
              description="决定默认编译管线偏好（混合库同时支持文档切片与源码符号溯源）。"
            >
              <Select
                items={MODE_ITEMS}
                value={editMode}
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
              description="编译生成的 OKF v0.3 页面标题、摘要与目录语言。"
            >
              <Select
                items={LANGUAGE_ITEMS}
                value={editLang}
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
              label="知识库描述"
              description="简要说明覆盖的业务域、核心系统或团队维护规范。"
              align="start"
            >
              <Input
                aria-label="知识库描述"
                value={editDesc}
                onValueChange={setEditDesc}
                placeholder="描述该知识库覆盖的业务范围与资料类型"
              />
            </PageSettingRow>
          </PageSettingSection>
        </form>

        <PageSettingSection
          title="数据导出"
          description="导出遵循 Open Knowledge Format (OKF) v0.3 规范的完整可移植知识包。"
        >
          <PageSettingRow
            label="导出 OKF v0.3 知识包"
            description="下载包含所有概念页 Frontmatter、Grounded Claims 与目录结构的标准 JSON 文件。"
          >
            <div className="flex justify-end">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleExport()}
              >
                <Download size={13} aria-hidden="true" />
                导出 OKF 包
              </Button>
            </div>
          </PageSettingRow>
        </PageSettingSection>

        <PageSettingSection
          title="危险操作"
          description="删除操作不可撤销，请确认不再需要当前知识库内的 OKF 文档与历史记录。"
        >
          <PageSettingRow
            label="删除当前知识库"
            description={`永久移除「${kb.name}」及其全部 OKF 页面、Git 历史、数据源连接与向量索引。`}
          >
            <div className="flex justify-end">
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
                    该操作将永久删除「{kb.name}」及其所有 OKF 页面、Git
                    历史与数据源，并返回项目知识库列表。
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
            </div>
          </PageSettingRow>
        </PageSettingSection>
      </PageSettingBody>
    </PageShell>
  );
}
