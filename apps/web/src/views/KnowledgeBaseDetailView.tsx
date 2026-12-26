import {
  ArrowLeft,
  BookOpen,
  Download,
  FolderKanban,
  Network,
  Play,
  Save,
  Search,
  Settings,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { deleteKb, exportOkf, triggerCompile, updateKb } from "@/api";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import type { KbDetailTab } from "@/lib/router";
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
  activeTab: KbDetailTab;
  requestedPage?: string;
  requestedSection?: string;
  immersive: boolean;
  sidebarToggle?: React.ReactNode;
  onToggleImmersive: () => void;
  onChangeTab: (tab: KbDetailTab) => void;
  onBackToList: () => void;
  onOpenWikiPage: (page: string, section?: string) => void;
  onKbUpdated: () => Promise<void>;
  onKbDeleted: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const MODE_ITEMS = [
  { value: "hybrid", label: "混合库 (hybrid)" },
  { value: "docs", label: "文档库 (docs)" },
  { value: "code", label: "代码库 (code)" },
];

export function KnowledgeBaseDetailView({
  config,
  workspace,
  kb,
  activeTab,
  requestedPage,
  requestedSection,
  immersive,
  sidebarToggle,
  onToggleImmersive,
  onChangeTab,
  onBackToList,
  onOpenWikiPage,
  onKbUpdated,
  onKbDeleted,
  onNotify,
}: KnowledgeBaseDetailViewProps) {
  const [compiling, setCompiling] = useState(false);

  const [editName, setEditName] = useState(kb.name);
  const [editDesc, setEditDesc] = useState(kb.description ?? "");
  const [editMode, setEditMode] = useState<KnowledgeBaseMode>(kb.mode);
  const [editLang, setEditLang] = useState(kb.language);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setEditName(kb.name);
    setEditDesc(kb.description ?? "");
    setEditMode(kb.mode);
    setEditLang(kb.language);
  }, [kb]);

  const handleCompile = async () => {
    setCompiling(true);
    try {
      await triggerCompile(config, kb.id, {
        mode: "incremental",
        language: kb.language,
      });
      onNotify(`已触发「${kb.name}」OKF v0.3 编译任务`, "success");
      onChangeTab("sources");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "触发编译失败", "error");
    } finally {
      setCompiling(false);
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

  const hideChrome = immersive && activeTab === "wiki";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {!hideChrome && (
        <header className="shrink-0 border-b border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 max-[860px]:px-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <div className="shrink-0 max-[860px]:hidden">{sidebarToggle}</div>
              <Button variant="outline" size="xs" onClick={onBackToList}>
                <ArrowLeft size={13} aria-hidden="true" />
                返回知识库列表
              </Button>
              <Separator orientation="vertical" className="h-4" />
              <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
                <span className="text-muted-foreground">
                  {workspace?.name ?? "默认项目"}
                </span>
                <span className="text-muted-foreground">/</span>
                <span className="text-muted-foreground">知识库体系</span>
                <span className="text-muted-foreground">/</span>
                <span className="truncate font-semibold text-foreground">
                  {kb.name}
                </span>
              </div>
              <Badge variant="accent">{kb.mode}</Badge>
              <Badge variant="secondary" className="font-mono">
                {kb.language}
              </Badge>
            </div>

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleExport()}
              >
                <Download size={14} aria-hidden="true" />
                导出 OKF 包
              </Button>
              <Button
                size="sm"
                disabled={compiling}
                onClick={() => void handleCompile()}
              >
                <Play size={14} aria-hidden="true" />
                {compiling ? "排队中..." : "触发编译 OKF"}
              </Button>
            </div>
          </div>

          <div className="border-t border-border/70 px-6 max-[860px]:px-4">
            <Tabs
              className="h-11 overflow-x-auto"
              value={activeTab}
              onValueChange={(val) => {
                if (
                  val === "wiki" ||
                  val === "sources" ||
                  val === "graph" ||
                  val === "search" ||
                  val === "settings"
                ) {
                  onChangeTab(val);
                }
              }}
            >
              <TabsList variant="underline" aria-label="知识库内部功能视图">
                <TabsTab value="wiki" variant="underline">
                  <BookOpen size={14} aria-hidden="true" />
                  OKF 知识文档
                </TabsTab>
                <TabsTab value="sources" variant="underline">
                  <FolderKanban size={14} aria-hidden="true" />
                  资料与数据源
                </TabsTab>
                <TabsTab value="graph" variant="underline">
                  <Network size={14} aria-hidden="true" />
                  知识图谱
                </TabsTab>
                <TabsTab value="search" variant="underline">
                  <Search size={14} aria-hidden="true" />
                  检索实验室
                </TabsTab>
                <TabsTab value="settings" variant="underline">
                  <Settings size={14} aria-hidden="true" />
                  知识库设置
                </TabsTab>
              </TabsList>
            </Tabs>
          </div>
        </header>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeTab === "wiki" ? (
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
        ) : activeTab === "sources" ? (
          <SourcesJobsView
            key={kb.id}
            config={config}
            kb={kb}
            onOpenInWiki={(pagePath) => onOpenWikiPage(pagePath)}
            onKbUpdated={() => void onKbUpdated()}
            onNotify={onNotify}
          />
        ) : activeTab === "graph" ? (
          <GraphView
            key={kb.id}
            config={config}
            kb={kb}
            onOpenInWiki={(pagePath, section) =>
              onOpenWikiPage(pagePath, section)
            }
            onNotify={onNotify}
          />
        ) : activeTab === "search" ? (
          <KbSearchLabView
            key={kb.id}
            config={config}
            workspace={workspace}
            kb={kb}
            onOpenInWiki={(pagePath, section) =>
              onOpenWikiPage(pagePath, section)
            }
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6 max-[860px]:px-4">
            <div className="mx-auto flex max-w-3xl flex-col gap-5">
              <Card>
                <CardHeader>
                  <CardTitle>基础配置</CardTitle>
                </CardHeader>
                <CardContent>
                  <form
                    className="flex flex-col gap-3.5"
                    onSubmit={handleSaveKbSettings}
                  >
                    <Field name="kbEditName">
                      <FieldLabel>知识库名称</FieldLabel>
                      <Input
                        value={editName}
                        onValueChange={setEditName}
                        required
                      />
                    </Field>

                    <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                      <Field name="kbEditMode">
                        <FieldLabel>知识库类型</FieldLabel>
                        <Select
                          items={MODE_ITEMS}
                          value={editMode}
                          onValueChange={(val) => {
                            if (
                              val === "hybrid" ||
                              val === "docs" ||
                              val === "code"
                            ) {
                              setEditMode(val);
                            }
                          }}
                        >
                          <SelectTrigger>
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
                      </Field>

                      <Field name="kbEditLang">
                        <FieldLabel>默认语言</FieldLabel>
                        <Input
                          value={editLang}
                          onValueChange={setEditLang}
                          placeholder="zh-CN / en"
                        />
                      </Field>
                    </div>

                    <Field name="kbEditDesc">
                      <FieldLabel>知识库描述</FieldLabel>
                      <Input
                        value={editDesc}
                        onValueChange={setEditDesc}
                        placeholder="描述该知识库覆盖的业务范围与资料类型"
                      />
                    </Field>

                    <div className="flex justify-end">
                      <Button type="submit" size="sm" disabled={savingSettings}>
                        <Save size={14} aria-hidden="true" />
                        {savingSettings ? "保存中..." : "保存知识库配置"}
                      </Button>
                    </div>
                  </form>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>OKF v0.3 资产导出与危险操作</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background p-4">
                    <div>
                      <div className="text-[13px] font-semibold text-foreground">
                        导出完整 OKF v0.3 知识包
                      </div>
                      <p className="m-0 text-xs text-muted-foreground">
                        下载包含所有概念页 Frontmatter、目录索引与目录结构的标准
                        OKF JSON 文件。
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void handleExport()}
                    >
                      <Download size={14} aria-hidden="true" />
                      导出 OKF 包
                    </Button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#fecdca] bg-[#FEF3F2] p-4">
                    <div>
                      <div className="text-[13px] font-semibold text-[#B42318]">
                        删除当前知识库
                      </div>
                      <p className="m-0 text-xs text-[#B42318]/85">
                        删除「{kb.name}」后，所有 OKF
                        页面、数据源、编译记录与索引将不可恢复。
                      </p>
                    </div>

                    <AlertDialog>
                      <AlertDialogTrigger
                        className={cn(
                          buttonVariants({
                            variant: "destructive",
                            size: "sm",
                          }),
                        )}
                      >
                        <Trash2 size={14} aria-hidden="true" />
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
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
