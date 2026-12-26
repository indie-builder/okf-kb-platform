import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  ExternalLink,
  FileText,
  FileUp,
  GitBranch,
  Globe,
  Loader2,
  Play,
  Plug,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createSourceJson,
  deleteSource,
  getClaims,
  getJob,
  listJobs,
  listSources,
  listSyncConnections,
  syncSource,
  triggerCompile,
  uploadSourceFile,
} from "@/api";
import { ExternalSyncPanel } from "@/components/ExternalSyncPanel";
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
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  DataSource,
  GroundingIssue,
  KbClaimsResponse,
  KnowledgeBase,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface SourcesJobsViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string) => void;
  onKbUpdated: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type SourcesSectionTab = "manual" | "external" | "jobs";
type IngestTab = "file" | "paste" | "url" | "git" | "connector";

const ACTIVE_JOB_STATUSES = new Set<CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const PIPELINE_STAGES: CompileJobStatus[] = [
  "planning",
  "generating",
  "finalizing",
  "complete",
];

const CONNECTOR_ITEMS = [
  { value: "feishu", label: "飞书 / Lark 知识库" },
  { value: "notion", label: "Notion 工作区 / 页面" },
];

function stageState(
  jobStatus: CompileJobStatus,
  stage: CompileJobStatus,
): "done" | "active" | "pending" | "failed" {
  if (jobStatus === "failed")
    return stage === "planning" ? "failed" : "pending";
  if (jobStatus === "complete") return "done";
  const currentIdx = PIPELINE_STAGES.indexOf(jobStatus);
  const stageIdx = PIPELINE_STAGES.indexOf(stage);
  if (currentIdx === -1) return stageIdx === 0 ? "active" : "pending";
  if (stageIdx < currentIdx) return "done";
  if (stageIdx === currentIdx) return "active";
  return "pending";
}

function countGroundedPages(claims: KbClaimsResponse | null): number {
  if (!claims) return 0;
  return Array.isArray(claims.pages)
    ? claims.pages.length
    : Object.keys(claims.pages ?? {}).length;
}

export function SourcesJobsView({
  config,
  kb,
  onOpenInWiki,
  onKbUpdated,
  onNotify,
}: SourcesJobsViewProps) {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [jobs, setJobs] = useState<CompileJob[]>([]);
  const [claimsData, setClaimsData] = useState<KbClaimsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const [sectionTab, setSectionTab] = useState<SourcesSectionTab>("manual");
  const [externalConnCount, setExternalConnCount] = useState<number | null>(
    null,
  );
  const [ingestTab, setIngestTab] = useState<IngestTab>("file");
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pasteName, setPasteName] = useState("");
  const [pasteFilename, setPasteFilename] = useState("notes.md");
  const [pasteContent, setPasteContent] = useState("");

  const [urlName, setUrlName] = useState("");
  const [urlValue, setUrlValue] = useState("");

  const [gitName, setGitName] = useState("");
  const [gitRepoUrl, setGitRepoUrl] = useState("");
  const [gitBranch, setGitBranch] = useState("main");

  const [connectorType, setConnectorType] = useState<"feishu" | "notion">(
    "feishu",
  );
  const [connectorName, setConnectorName] = useState("");
  const [connectorUri, setConnectorUri] = useState("");
  const [connectorToken, setConnectorToken] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [srcList, jobList, claims, syncRes] = await Promise.all([
        listSources(config, kb.id),
        listJobs(config, kb.id),
        getClaims(config, kb.id).catch(() => ({ pages: {}, issues: [] })),
        listSyncConnections(config, kb.id, { page: 1, pageSize: 1 }).catch(
          () => null,
        ),
      ]);
      setSources(srcList);
      setJobs(jobList);
      setClaimsData(claims);
      if (syncRes) {
        setExternalConnCount(
          syncRes.pagination?.total ?? syncRes.connections.length,
        );
      }
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载数据源与编译任务失败",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, kb.id, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeJobs = useMemo(
    () => jobs.filter((job) => ACTIVE_JOB_STATUSES.has(job.status)),
    [jobs],
  );

  useEffect(() => {
    if (activeJobs.length === 0) return undefined;
    const poll = async () => {
      try {
        const refreshed = await Promise.all(
          activeJobs.map((job) => getJob(config, job.id)),
        );
        const byId = new Map(refreshed.map((j) => [j.id, j]));
        let justCompleted = false;
        setJobs((prev) =>
          prev.map((j) => {
            const next = byId.get(j.id);
            if (!next) return j;
            if (
              ACTIVE_JOB_STATUSES.has(j.status) &&
              !ACTIVE_JOB_STATUSES.has(next.status)
            ) {
              justCompleted = true;
            }
            return next;
          }),
        );
        if (justCompleted) {
          onKbUpdated();
          const latestClaims = await getClaims(config, kb.id).catch(() => null);
          if (latestClaims) setClaimsData(latestClaims);
        }
      } catch {
        return;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeJobs, config, kb.id, onKbUpdated]);

  const handleFileUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setSubmitting(true);
    try {
      const uploaded: DataSource[] = [];
      for (const file of Array.from(fileList)) {
        const created = await uploadSourceFile(config, kb.id, file);
        uploaded.push(created);
      }
      setSources((prev) => [...uploaded, ...prev]);
      onNotify(`已成功接入 ${uploaded.length} 个文件`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "文件上传失败", "error");
    } finally {
      setSubmitting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handlePasteSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pasteName.trim() || !pasteContent.trim()) return;
    setSubmitting(true);
    try {
      const created = await createSourceJson(config, kb.id, {
        type: "upload",
        name: pasteName.trim(),
        filename: pasteFilename.trim() || `${pasteName.trim()}.md`,
        content: pasteContent,
        mimeType: "text/markdown",
      });
      setSources((prev) => [created, ...prev]);
      setPasteName("");
      setPasteContent("");
      onNotify(`已添加文本资料「${created.name}」`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "添加粘贴文本失败",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleUrlSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!urlValue.trim()) return;
    setSubmitting(true);
    try {
      const cleanUrl = urlValue.trim();
      const created = await createSourceJson(config, kb.id, {
        type: "url",
        name: urlName.trim() || cleanUrl,
        uri: cleanUrl,
        url: cleanUrl,
        config: { url: cleanUrl },
      });
      setSources((prev) => [created, ...prev]);
      setUrlName("");
      setUrlValue("");
      onNotify(`已接入网页来源「${created.name}」`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "接入网页来源失败",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGitSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!gitRepoUrl.trim()) return;
    setSubmitting(true);
    try {
      const cleanRepo = gitRepoUrl.trim();
      const created = await createSourceJson(config, kb.id, {
        type: "git",
        name:
          gitName.trim() ||
          cleanRepo
            .split("/")
            .pop()
            ?.replace(/\.git$/, "") ||
          "Git Repo",
        uri: cleanRepo,
        repoUrl: cleanRepo,
        config: {
          repoUrl: cleanRepo,
          branch: gitBranch.trim() || "main",
        },
      });
      setSources((prev) => [created, ...prev]);
      setGitName("");
      setGitRepoUrl("");
      onNotify(`已连接 Git 代码仓库「${created.name}」`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "连接 Git 仓库失败",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConnectorSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!connectorName.trim() || !connectorUri.trim()) return;
    setSubmitting(true);
    try {
      const created = await createSourceJson(config, kb.id, {
        type: connectorType,
        name: connectorName.trim(),
        uri: connectorUri.trim(),
        config: {
          documentId: connectorUri.trim(),
          token: connectorToken.trim() || undefined,
        },
      });
      setSources((prev) => [created, ...prev]);
      setConnectorName("");
      setConnectorUri("");
      setConnectorToken("");
      onNotify(`已连接 ${connectorType} 资料源「${created.name}」`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "连接外部平台失败",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncSource = async (source: DataSource) => {
    setSyncingId(source.id);
    try {
      const res = await syncSource(config, kb.id, source.id);
      setSources((prev) =>
        prev.map((s) => (s.id === source.id ? res.source : s)),
      );
      const driftCount = res.driftIssues?.length ?? 0;
      onNotify(
        driftCount > 0
          ? `已同步「${source.name}」（检测到 ${driftCount} 项 Claims 漂移）`
          : `已同步「${source.name}」`,
        driftCount > 0 ? "info" : "success",
      );
      const latestClaims = await getClaims(config, kb.id).catch(() => null);
      if (latestClaims) setClaimsData(latestClaims);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "同步数据源失败", "error");
    } finally {
      setSyncingId(null);
    }
  };

  const handleDeleteSource = async (source: DataSource) => {
    try {
      await deleteSource(config, kb.id, source.id);
      setSources((prev) => prev.filter((s) => s.id !== source.id));
      onNotify(`已移除数据源「${source.name}」`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "移除数据源失败", "error");
    }
  };

  const handleTriggerCompile = async (mode: "full" | "incremental") => {
    setCompiling(true);
    try {
      const job = await triggerCompile(config, kb.id, {
        mode,
        language: kb.language,
      });
      setJobs((prev) => [job, ...prev]);
      setSectionTab("jobs");
      onNotify(
        `已启动${mode === "full" ? "全量初始化" : "增量更新"} OKF v0.3 编译任务`,
        "success",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "触发编译失败", "error");
    } finally {
      setCompiling(false);
    }
  };

  const issues: GroundingIssue[] = claimsData?.issues ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-7 pt-6 pb-12 max-[860px]:px-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="m-0 mb-1 text-xl font-bold tracking-tight text-foreground">
            资料摄入、OKF 编译与证据校验
          </h2>
          <p className="m-0 text-[13px] text-muted-foreground">
            上传多格式文档、粘贴 Markdown、接入代码仓库或外部连接器，并编译为带
            Grounded Claims 的 OKF v0.3 知识文档。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            <RefreshCw
              size={14}
              className={loading ? "animate-spin" : ""}
              aria-hidden="true"
            />
            刷新列表
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleTriggerCompile("incremental")}
            disabled={compiling}
          >
            <Play size={14} aria-hidden="true" />
            增量编译
          </Button>
          <Button
            size="sm"
            onClick={() => void handleTriggerCompile("full")}
            disabled={compiling}
          >
            <Play size={14} aria-hidden="true" />
            {compiling ? "排队中..." : "全量编译 OKF 知识库"}
          </Button>
        </div>
      </div>

      <Tabs
        value={sectionTab}
        onValueChange={(val) => {
          if (val === "manual" || val === "external" || val === "jobs") {
            setSectionTab(val);
          }
        }}
        className="flex flex-col gap-5"
      >
        <div className="border-b border-border">
          <TabsList variant="underline" aria-label="资料与同步功能分区">
            <TabsTab value="manual" variant="underline">
              <FileUp size={14} aria-hidden="true" />
              手动接入与数据源
              <Badge variant="secondary" className="ml-1 font-mono">
                {sources.length}
              </Badge>
            </TabsTab>
            <TabsTab value="external" variant="underline">
              <Plug size={14} aria-hidden="true" />
              外部平台同步
              {externalConnCount !== null && (
                <Badge variant="accent" className="ml-1 font-mono">
                  {externalConnCount}
                </Badge>
              )}
            </TabsTab>
            <TabsTab value="jobs" variant="underline">
              {activeJobs.length > 0 ? (
                <Loader2
                  size={14}
                  className="animate-spin text-[#3782FF]"
                  aria-hidden="true"
                />
              ) : (
                <Activity size={14} aria-hidden="true" />
              )}
              编译任务与漂移
              {issues.length > 0 ? (
                <Badge variant="warning" className="ml-1 font-mono">
                  {issues.length} 漂移
                </Badge>
              ) : (
                <Badge variant="secondary" className="ml-1 font-mono">
                  {jobs.length}
                </Badge>
              )}
            </TabsTab>
          </TabsList>
        </div>

        <TabsPanel value="manual" className="flex flex-col gap-5">
          <div className="flex min-w-0 flex-col gap-5">
            <Card>
              <Tabs
                value={ingestTab}
                onValueChange={(val) => {
                  if (
                    val === "file" ||
                    val === "paste" ||
                    val === "url" ||
                    val === "git" ||
                    val === "connector"
                  ) {
                    setIngestTab(val);
                  }
                }}
                className="gap-3.5"
              >
                <CardHeader>
                  <CardTitle>接入新资料源</CardTitle>
                  <TabsList aria-label="数据源接入方式">
                    <TabsTab value="file">
                      <FileUp size={13} aria-hidden="true" />
                      上传文件
                    </TabsTab>
                    <TabsTab value="paste">
                      <FileText size={13} aria-hidden="true" />
                      粘贴 Markdown
                    </TabsTab>
                    <TabsTab value="url">
                      <Globe size={13} aria-hidden="true" />
                      网页 URL
                    </TabsTab>
                    <TabsTab value="git">
                      <GitBranch size={13} aria-hidden="true" />
                      Git 仓库
                    </TabsTab>
                    <TabsTab value="connector">
                      <Cloud size={13} aria-hidden="true" />
                      飞书 / Notion
                    </TabsTab>
                  </TabsList>
                </CardHeader>

                <TabsPanel value="file">
                  <div
                    className={cn(
                      "flex flex-col items-center gap-2 rounded-lg border-[1.5px] border-dashed px-5 py-7 text-center transition-[border-color,background-color] duration-150",
                      dragActive
                        ? "border-primary bg-accent"
                        : "border-input bg-background hover:border-primary/70",
                    )}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                      void handleFileUpload(e.dataTransfer.files);
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      aria-label="选择要上传的本地文件"
                      className="sr-only"
                      onChange={(e) => void handleFileUpload(e.target.files)}
                    />
                    <Upload
                      size={22}
                      className="text-slate-600"
                      aria-hidden="true"
                    />
                    <div className="text-sm font-semibold text-foreground">
                      {submitting
                        ? "正在上传并通过 docreader 解析..."
                        : "拖拽 PDF、DOCX、XLSX、PPTX、HTML、Markdown 或源码文件到此处"}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      经由 Bun 服务端路由至 Python docreader 解析微服务
                    </span>
                    <Button
                      variant="outline"
                      size="xs"
                      className="mt-1"
                      disabled={submitting}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      选择本地文件
                    </Button>
                  </div>
                </TabsPanel>

                <TabsPanel value="paste">
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={handlePasteSubmit}
                  >
                    <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                      <Field name="pasteName">
                        <FieldLabel>资料名称</FieldLabel>
                        <Input
                          value={pasteName}
                          onValueChange={setPasteName}
                          placeholder="架构设计 RFC"
                          required
                        />
                      </Field>
                      <Field name="pasteFilename">
                        <FieldLabel>文件名</FieldLabel>
                        <Input
                          value={pasteFilename}
                          onValueChange={setPasteFilename}
                          placeholder="architecture-rfc.md"
                        />
                      </Field>
                    </div>
                    <Field name="pasteContent">
                      <FieldLabel>Markdown 或纯文本内容</FieldLabel>
                      <Textarea
                        rows={5}
                        className="font-mono"
                        value={pasteContent}
                        onValueChange={setPasteContent}
                        placeholder={
                          "# 标题\n\n粘贴文档、设计方案或运维规范..."
                        }
                        required
                      />
                    </Field>
                    <div className="flex justify-end">
                      <Button type="submit" size="sm" disabled={submitting}>
                        {submitting ? "添加中..." : "添加文本资料"}
                      </Button>
                    </div>
                  </form>
                </TabsPanel>

                <TabsPanel value="url">
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={handleUrlSubmit}
                  >
                    <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                      <Field name="urlName">
                        <FieldLabel>来源名称</FieldLabel>
                        <Input
                          value={urlName}
                          onValueChange={setUrlName}
                          placeholder="API 参考文档"
                        />
                      </Field>
                      <Field name="urlValue">
                        <FieldLabel>网页 URL</FieldLabel>
                        <Input
                          type="url"
                          value={urlValue}
                          onValueChange={setUrlValue}
                          placeholder="https://docs.example.com/overview"
                          required
                        />
                      </Field>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" size="sm" disabled={submitting}>
                        {submitting ? "抓取中..." : "抓取并接入 URL"}
                      </Button>
                    </div>
                  </form>
                </TabsPanel>

                <TabsPanel value="git">
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={handleGitSubmit}
                  >
                    <div className="grid grid-cols-[1fr_1.4fr_0.7fr] gap-2.5 max-[860px]:grid-cols-1">
                      <Field name="gitName">
                        <FieldLabel>仓库名称</FieldLabel>
                        <Input
                          value={gitName}
                          onValueChange={setGitName}
                          placeholder="backend-service"
                        />
                      </Field>
                      <Field name="gitRepoUrl">
                        <FieldLabel>Git 仓库地址或本地路径</FieldLabel>
                        <Input
                          value={gitRepoUrl}
                          onValueChange={setGitRepoUrl}
                          placeholder="https://github.com/org/repo.git"
                          required
                        />
                      </Field>
                      <Field name="gitBranch">
                        <FieldLabel>分支</FieldLabel>
                        <Input
                          value={gitBranch}
                          onValueChange={setGitBranch}
                          placeholder="main"
                        />
                      </Field>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" size="sm" disabled={submitting}>
                        {submitting ? "克隆中..." : "接入 Git 仓库"}
                      </Button>
                    </div>
                  </form>
                </TabsPanel>

                <TabsPanel value="connector">
                  <form
                    className="flex flex-col gap-3"
                    onSubmit={handleConnectorSubmit}
                  >
                    <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                      <Field name="connectorType">
                        <FieldLabel>连接器平台</FieldLabel>
                        <Select
                          items={CONNECTOR_ITEMS}
                          value={connectorType}
                          onValueChange={(val) => {
                            if (val === "feishu" || val === "notion") {
                              setConnectorType(val);
                            }
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CONNECTOR_ITEMS.map((item) => (
                              <SelectItem key={item.value} value={item.value}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                      <Field name="connectorName">
                        <FieldLabel>资料源名称</FieldLabel>
                        <Input
                          value={connectorName}
                          onValueChange={setConnectorName}
                          placeholder="研发效能手册"
                          required
                        />
                      </Field>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                      <Field name="connectorUri">
                        <FieldLabel>文档 / 空间 ID 或链接</FieldLabel>
                        <Input
                          value={connectorUri}
                          onValueChange={setConnectorUri}
                          placeholder={
                            connectorType === "feishu"
                              ? "wikcnXXXXXXXX 或 https://...feishu.cn/wiki/..."
                              : "page-id 或 https://notion.so/..."
                          }
                          required
                        />
                      </Field>
                      <Field name="connectorToken">
                        <FieldLabel>
                          访问令牌（服务端已全局配置时可选）
                        </FieldLabel>
                        <Input
                          type="password"
                          data-agent-secret
                          value={connectorToken}
                          onValueChange={setConnectorToken}
                          placeholder="secret_... 或 tenant_access_token"
                        />
                      </Field>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" size="sm" disabled={submitting}>
                        {submitting ? "连接中..." : `连接 ${connectorType}`}
                      </Button>
                    </div>
                  </form>
                </TabsPanel>
              </Tabs>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>已接入数据源 ({sources.length})</CardTitle>
              </CardHeader>
              <CardContent>
                {sources.length === 0 ? (
                  <div className="py-7 text-center text-[13px] text-muted-foreground">
                    尚未接入任何数据源。请在上方上传文件、粘贴 Markdown
                    或连接仓库。
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>名称</TableHead>
                        <TableHead>类型</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead>最近同步</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sources.map((src) => (
                        <TableRow key={src.id}>
                          <TableCell>
                            <div className="font-semibold text-foreground">
                              {src.name}
                            </div>
                            {src.uri && (
                              <div className="break-all font-mono text-xs text-muted-foreground">
                                {src.uri}
                              </div>
                            )}
                            {src.error && (
                              <div className="mt-0.5 text-xs text-destructive">
                                {src.error}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {src.type}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                src.status === "ready"
                                  ? "success"
                                  : src.status === "error"
                                    ? "destructive"
                                    : "warning"
                              }
                            >
                              {src.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                            {formatRelativeTime(
                              src.lastSyncedAt ?? src.updatedAt,
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={syncingId === src.id}
                                onClick={() => void handleSyncSource(src)}
                                aria-label={`同步数据源 ${src.name}`}
                              >
                                <RefreshCw
                                  size={12}
                                  className={
                                    syncingId === src.id ? "animate-spin" : ""
                                  }
                                  aria-hidden="true"
                                />
                                同步
                              </Button>

                              <AlertDialog>
                                <AlertDialogTrigger
                                  aria-label={`删除数据源 ${src.name}`}
                                  className={cn(
                                    buttonVariants({
                                      variant: "outline",
                                      size: "icon-sm",
                                    }),
                                  )}
                                >
                                  <Trash2 size={13} aria-hidden="true" />
                                </AlertDialogTrigger>
                                <AlertDialogBackdrop />
                                <AlertDialogContent>
                                  <AlertDialogTitle>
                                    确认移除数据源「{src.name}」？
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    将从「{kb.name}
                                    」中移除该数据源及其解析分块。
                                  </AlertDialogDescription>
                                  <div className="flex justify-end gap-2">
                                    <AlertDialogClose>取消</AlertDialogClose>
                                    <AlertDialogClose
                                      value="confirm"
                                      destructive
                                      data-agent-confirm={`从知识库 ${kb.name} 移除数据源 ${src.name}`}
                                      onClick={() =>
                                        void handleDeleteSource(src)
                                      }
                                    >
                                      确认移除
                                    </AlertDialogClose>
                                  </div>
                                </AlertDialogContent>
                              </AlertDialog>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsPanel>

        <TabsPanel value="external" className="flex flex-col gap-5">
          <ExternalSyncPanel
            config={config}
            kb={kb}
            onConnectionsCountChange={setExternalConnCount}
            onSyncCompleted={(spawnedCompileJob) => {
              void loadAll();
              if (spawnedCompileJob) {
                onKbUpdated();
              }
            }}
            onNotify={onNotify}
          />
        </TabsPanel>

        <TabsPanel value="jobs">
          <div className="grid grid-cols-[1.2fr_1fr] items-start gap-5 max-[1120px]:grid-cols-1">
            <Card>
              <CardHeader>
                <CardTitle>编译任务 ({jobs.length})</CardTitle>
                {activeJobs.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-[#1B5FD6]">
                    <Loader2
                      size={12}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                    实时轮询中
                  </span>
                )}
              </CardHeader>
              <CardContent>
                {jobs.length === 0 ? (
                  <div className="py-7 text-center text-[13px] text-muted-foreground">
                    尚无编译记录。点击右上角「全量编译 OKF
                    知识库」即可基于数据源合成 OKF 文档。
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {jobs.map((job) => (
                      <div
                        key={job.id}
                        className="flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold capitalize text-foreground">
                              {job.type}
                            </span>
                            <span className="font-mono text-xs text-muted-foreground">
                              {" "}
                              {job.id.slice(0, 10)}
                            </span>
                          </div>
                          <Badge
                            variant={
                              job.status === "complete"
                                ? "success"
                                : job.status === "failed"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {job.status}
                          </Badge>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5">
                          {PIPELINE_STAGES.map((stage) => {
                            const st = stageState(job.status, stage);
                            return (
                              <div
                                key={stage}
                                className={cn(
                                  "flex items-center gap-1.5 text-xs",
                                  st === "done"
                                    ? "font-medium text-[#007A33]"
                                    : st === "active"
                                      ? "font-semibold text-[#1B5FD6]"
                                      : st === "failed"
                                        ? "text-destructive"
                                        : "text-muted-foreground",
                                )}
                              >
                                <span
                                  className={cn(
                                    "size-2 rounded-full",
                                    st === "done"
                                      ? "bg-[#00C352]"
                                      : st === "active"
                                        ? "bg-[#3782FF]"
                                        : st === "failed"
                                          ? "bg-destructive"
                                          : "bg-input",
                                  )}
                                  aria-hidden="true"
                                />
                                <span>{stage}</span>
                              </div>
                            );
                          })}
                        </div>

                        <Progress
                          aria-label={`编译任务 ${job.id.slice(0, 8)} 进度`}
                          value={Math.min(100, Math.max(0, job.progress))}
                        >
                          <ProgressTrack>
                            <ProgressIndicator />
                          </ProgressTrack>
                        </Progress>

                        <div className="flex items-center justify-between font-mono text-xs tabular-nums text-muted-foreground">
                          <span>
                            {job.currentStep ??
                              job.message ??
                              `${Math.round(job.progress)}%`}
                          </span>
                          <span>
                            {job.totalPages !== undefined
                              ? `${job.completedPages ?? 0}/${job.totalPages} 页`
                              : formatRelativeTime(job.updatedAt)}
                          </span>
                        </div>

                        {job.error && (
                          <div className="text-xs text-destructive">
                            {job.error}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Grounded Claims 漂移校验</CardTitle>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">
                  已追踪 {countGroundedPages(claimsData)} 页
                </span>
              </CardHeader>
              <CardContent>
                {issues.length === 0 ? (
                  <div className="flex items-start gap-2.5 rounded-xl border border-[#9be8ba] bg-[#E6F9EE] p-3 text-[#007A33]">
                    <CheckCircle2
                      size={16}
                      className="mt-0.5 shrink-0 text-[#00C352]"
                      aria-hidden="true"
                    />
                    <div>
                      <div className="text-[13px] font-semibold">
                        未检测到证据漂移
                      </div>
                      <p className="m-0 text-xs opacity-90">
                        当前所有已追踪 OKF 页面的 Grounded Claims
                        均与源版本一致。
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {issues.map((issue) => (
                      <div
                        key={`${issue.page}:${issue.claimId}:${issue.kind}`}
                        className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={
                              issue.kind === "unresolved"
                                ? "destructive"
                                : "warning"
                            }
                          >
                            {issue.kind === "unresolved" ? (
                              <ShieldAlert size={11} aria-hidden="true" />
                            ) : (
                              <AlertTriangle size={11} aria-hidden="true" />
                            )}
                            {issue.kind}
                          </Badge>
                          <code className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700">
                            {issue.claimId}
                          </code>
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => onOpenInWiki(issue.page)}
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                            {issue.page}
                          </Button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {issue.resources.map((res) => (
                            <code
                              key={res}
                              className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700"
                            >
                              {res}
                            </code>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsPanel>
      </Tabs>
    </div>
  );
}
