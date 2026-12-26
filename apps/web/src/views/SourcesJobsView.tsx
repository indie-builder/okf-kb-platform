import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileText,
  FileUp,
  Globe,
  Loader2,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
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
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@/components/ui/progress";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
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
import {
  formatRelativeTime,
  localizeSourceStatus,
  localizeSourceType,
} from "@/utils/markdown";

interface SourcesJobsViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string) => void;
  onKbUpdated: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type SourcesSectionTab = "manual" | "external" | "jobs";
type AddSourceTab = "file" | "paste" | "url";
type ChannelFilter = "all" | "upload" | "url" | "external";

const ACTIVE_JOB_STATUSES = new Set<CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const PIPELINE_STAGES: Array<{ key: CompileJobStatus; label: string }> = [
  { key: "planning", label: "规划" },
  { key: "generating", label: "生成" },
  { key: "finalizing", label: "整理" },
  { key: "complete", label: "完成" },
];

function stageState(
  jobStatus: CompileJobStatus,
  stage: CompileJobStatus,
): "done" | "active" | "pending" | "failed" {
  if (jobStatus === "failed")
    return stage === "planning" ? "failed" : "pending";
  if (jobStatus === "complete") return "done";
  const keys = PIPELINE_STAGES.map((s) => s.key);
  const currentIdx = keys.indexOf(jobStatus);
  const stageIdx = keys.indexOf(stage);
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

function formatFriendlyUri(src: DataSource): string | null {
  if (!src.uri) return null;
  if (src.uri.startsWith("doc://")) return null;
  if (/^https?:\/\//i.test(src.uri)) {
    try {
      const parsed = new URL(src.uri);
      return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
    } catch {
      return src.uri;
    }
  }
  return src.uri;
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
  const [externalConnCount, setExternalConnCount] = useState<number>(0);

  const [sourceQuery, setSourceQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("all");

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addTab, setAddTab] = useState<AddSourceTab>("file");
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pasteName, setPasteName] = useState("");
  const [pasteFilename, setPasteFilename] = useState("notes.md");
  const [pasteContent, setPasteContent] = useState("");

  const [urlName, setUrlName] = useState("");
  const [urlValue, setUrlValue] = useState("");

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

  const filteredSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    return sources.filter((src) => {
      const channelOk =
        channelFilter === "all" ||
        (channelFilter === "upload" && src.type === "upload") ||
        (channelFilter === "url" && src.type === "url") ||
        (channelFilter === "external" &&
          src.type !== "upload" &&
          src.type !== "url");
      if (!channelOk) return false;
      if (!q) return true;
      return `${src.name} ${src.type} ${src.uri ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [sources, sourceQuery, channelFilter]);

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
      setAddDialogOpen(false);
      onNotify(`已成功上传并解析 ${uploaded.length} 个文件`, "success");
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
      setAddDialogOpen(false);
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
      setAddDialogOpen(false);
      onNotify(`已抓取网页来源「${created.name}」`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "接入网页来源失败",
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
      onNotify(`已移除资料「${source.name}」`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "移除资料失败", "error");
    }
  };

  const handleFullRecompile = async () => {
    setCompiling(true);
    try {
      const job = await triggerCompile(config, kb.id, {
        mode: "full",
        language: kb.language,
      });
      setJobs((prev) => [job, ...prev]);
      onNotify("已启动全量 OKF v0.3 重编译任务", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "触发全量重编失败",
        "error",
      );
    } finally {
      setCompiling(false);
    }
  };

  const issues: GroundingIssue[] = claimsData?.issues ?? [];

  const uploadDropZone = (
    <div
      className={cn(
        "flex flex-col items-center gap-2.5 rounded-xl border-[1.5px] border-dashed px-6 py-8 text-center transition-[border-color,background-color] duration-150",
        dragActive
          ? "border-[#3782FF] bg-[#E6F0FF]/50"
          : "border-[#D1D5DB] bg-background hover:border-[#3782FF]/70",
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
      <div className="flex size-10 items-center justify-center rounded-xl bg-[#E6F0FF] text-[#256FE8]">
        <Upload size={18} aria-hidden="true" />
      </div>
      <div className="text-sm font-semibold text-foreground">
        {submitting
          ? "正在上传并通过 docreader 解析..."
          : "拖拽 PDF、DOCX、XLSX、PPTX、Markdown 或源码文件到此处"}
      </div>
      <span className="text-xs text-muted-foreground">
        支持多格式文档结构化切片，上传后点击顶部「编译 OKF」即可生成可读文档
      </span>
      <Button
        variant="outline"
        size="sm"
        className="mt-1"
        disabled={submitting}
        onClick={() => fileInputRef.current?.click()}
      >
        选择本地文件
      </Button>
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-5 px-6 py-5 max-[860px]:px-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl
            aria-label="资料管理分区"
            value={sectionTab}
            onValueChange={(val) => {
              if (val === "manual" || val === "external" || val === "jobs") {
                setSectionTab(val);
              }
            }}
          >
            <SegmentedControlItem value="manual">
              <FileUp size={13} aria-hidden="true" />
              资料库 ({sources.length})
            </SegmentedControlItem>
            <SegmentedControlItem value="external">
              <Plug size={13} aria-hidden="true" />
              外部平台同步 ({externalConnCount})
            </SegmentedControlItem>
            <SegmentedControlItem value="jobs">
              {activeJobs.length > 0 ? (
                <Loader2
                  size={13}
                  className="animate-spin text-[#3782FF]"
                  aria-hidden="true"
                />
              ) : (
                <Activity size={13} aria-hidden="true" />
              )}
              编译任务与漂移 ({jobs.length})
            </SegmentedControlItem>
          </SegmentedControl>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadAll()}
              disabled={loading}
            >
              <RefreshCw
                size={13}
                className={loading ? "animate-spin" : ""}
                aria-hidden="true"
              />
              刷新
            </Button>

            {sectionTab === "manual" && (
              <Button size="sm" onClick={() => setAddDialogOpen(true)}>
                <Plus size={14} aria-hidden="true" />
                添加资料
              </Button>
            )}

            {sectionTab === "jobs" && (
              <Button
                variant="outline"
                size="sm"
                disabled={compiling}
                onClick={() => void handleFullRecompile()}
              >
                <Play size={13} aria-hidden="true" />
                {compiling ? "排队中..." : "全量重编"}
              </Button>
            )}
          </div>
        </div>

        {sectionTab === "manual" ? (
          <Card className="gap-4 p-5">
            {sources.length === 0 ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="m-0 text-[15px] font-semibold text-foreground">
                      开始为「{kb.name}」导入知识资料
                    </h2>
                    <p className="m-0 mt-0.5 text-xs text-muted-foreground">
                      上传文档、粘贴
                      Markdown、抓取网页，或前往「外部平台同步」自动拉取 GitHub
                      / GitLab / 飞书知识空间。
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => setSectionTab("external")}
                  >
                    <Plug size={12} aria-hidden="true" />
                    配置外部平台同步
                  </Button>
                </div>
                {uploadDropZone}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <InputGroup className="w-full max-w-xs">
                    <Search
                      size={13}
                      className="shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      aria-label="筛选已接入资料"
                      value={sourceQuery}
                      onValueChange={setSourceQuery}
                      placeholder="按资料名称或来源筛选..."
                    />
                    <InputClear aria-label="清空资料筛选">
                      <X size={12} aria-hidden="true" />
                    </InputClear>
                  </InputGroup>

                  <SegmentedControl
                    aria-label="按来源渠道筛选资料"
                    value={channelFilter}
                    onValueChange={(val) => {
                      if (
                        val === "all" ||
                        val === "upload" ||
                        val === "url" ||
                        val === "external"
                      ) {
                        setChannelFilter(val);
                      }
                    }}
                  >
                    <SegmentedControlItem value="all">
                      全部
                    </SegmentedControlItem>
                    <SegmentedControlItem value="upload">
                      本地上传
                    </SegmentedControlItem>
                    <SegmentedControlItem value="url">
                      网页抓取
                    </SegmentedControlItem>
                    <SegmentedControlItem value="external">
                      外部同步
                    </SegmentedControlItem>
                  </SegmentedControl>
                </div>

                {filteredSources.length === 0 ? (
                  <div className="py-10 text-center text-[13px] text-muted-foreground">
                    未找到匹配的资料条目。
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>资料名称</TableHead>
                        <TableHead>来源渠道</TableHead>
                        <TableHead>解析状态</TableHead>
                        <TableHead>最近同步</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredSources.map((src) => {
                        const friendlyUri = formatFriendlyUri(src);
                        return (
                          <TableRow key={src.id}>
                            <TableCell>
                              <div className="font-semibold text-foreground">
                                {src.name}
                              </div>
                              {friendlyUri && (
                                <div
                                  className="max-w-md truncate font-mono text-xs text-muted-foreground"
                                  title={src.uri}
                                >
                                  {friendlyUri}
                                </div>
                              )}
                              {src.error && (
                                <div className="mt-0.5 text-xs text-destructive">
                                  {src.error}
                                </div>
                              )}
                            </TableCell>
                            <TableCell>
                              <Badge variant="secondary">
                                {localizeSourceType(src.type)}
                              </Badge>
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
                                {localizeSourceStatus(src.status)}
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
                                  aria-label={`重新同步资料 ${src.name}`}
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
                                    aria-label={`移除资料 ${src.name}`}
                                    className={cn(
                                      buttonVariants({
                                        variant: "ghost",
                                        size: "icon-sm",
                                      }),
                                      "text-muted-foreground hover:text-[#B42318]",
                                    )}
                                  >
                                    <Trash2 size={13} aria-hidden="true" />
                                  </AlertDialogTrigger>
                                  <AlertDialogBackdrop />
                                  <AlertDialogContent>
                                    <AlertDialogTitle>
                                      确认移除资料「{src.name}」？
                                    </AlertDialogTitle>
                                    <AlertDialogDescription>
                                      将从「{kb.name}
                                      」中移除该资料及其解析分块。
                                    </AlertDialogDescription>
                                    <div className="flex justify-end gap-2">
                                      <AlertDialogClose>取消</AlertDialogClose>
                                      <AlertDialogClose
                                        value="confirm"
                                        destructive
                                        data-agent-confirm={`从知识库 ${kb.name} 移除资料 ${src.name}`}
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
                        );
                      })}
                    </TableBody>
                  </Table>
                )}
              </>
            )}
          </Card>
        ) : sectionTab === "external" ? (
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
        ) : (
          <div className="grid grid-cols-[1.2fr_1fr] items-start gap-5 max-[1120px]:grid-cols-1">
            <Card>
              <CardHeader>
                <CardTitle>OKF 编译任务 ({jobs.length})</CardTitle>
                {activeJobs.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-[#1B5FD6]">
                    <Loader2
                      size={12}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                    实时执行中
                  </span>
                )}
              </CardHeader>
              <CardContent>
                {jobs.length === 0 ? (
                  <div className="py-8 text-center text-[13px] text-muted-foreground">
                    尚无编译任务记录。点击页面右上角「编译
                    OKF」即可基于当前资料合成结构化文档。
                  </div>
                ) : (
                  <div className="flex flex-col divide-y divide-[#F0F1F3]">
                    {jobs.map((job) => (
                      <div
                        key={job.id}
                        className="flex flex-col gap-2.5 py-3.5 first:pt-0 last:pb-0"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[13px] font-semibold text-foreground">
                              {job.type === "compile"
                                ? "OKF 编译"
                                : job.type === "sync"
                                  ? "数据源同步"
                                  : "证据校验"}
                            </span>
                            <code className="font-mono text-xs text-muted-foreground">
                              {job.id.slice(0, 10)}
                            </code>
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
                            {job.status === "complete"
                              ? "已完成"
                              : job.status === "failed"
                                ? "失败"
                                : "进行中"}
                          </Badge>
                        </div>

                        <div className="grid grid-cols-4 gap-1.5">
                          {PIPELINE_STAGES.map((stage) => {
                            const st = stageState(job.status, stage.key);
                            return (
                              <div
                                key={stage.key}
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
                                <span>{stage.label}</span>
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
                  <div className="flex items-start gap-2.5 rounded-xl border border-[#9be8ba] bg-[#E6F9EE] p-3.5 text-[#007A33]">
                    <CheckCircle2
                      size={16}
                      className="mt-0.5 shrink-0 text-[#00C352]"
                      aria-hidden="true"
                    />
                    <div>
                      <div className="text-[13px] font-semibold">
                        全部证据状态正常
                      </div>
                      <p className="m-0 mt-0.5 text-xs opacity-90">
                        当前所有已追踪 OKF 页面的 Grounded Claims
                        均与源版本一致，无过期或失效引用。
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col divide-y divide-[#F0F1F3]">
                    {issues.map((issue) => (
                      <div
                        key={`${issue.page}:${issue.claimId}:${issue.kind}`}
                        className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0"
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
                            {issue.kind === "unresolved" ? "未解析" : "已过期"}
                          </Badge>
                          <code className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-foreground">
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
                              className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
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
        )}
      </div>

      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogBackdrop />
        <DialogContent className="max-w-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>添加资料到「{kb.name}」</DialogTitle>
              <DialogDescription>
                支持本地多格式文件解析、直接粘贴 Markdown
                文本或抓取公开网页；代码仓与飞书空间请在「外部平台同步」中配置定时同步。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭添加资料弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <Tabs
            value={addTab}
            onValueChange={(val) => {
              if (val === "file" || val === "paste" || val === "url") {
                setAddTab(val);
              }
            }}
            className="gap-4"
          >
            <TabsList aria-label="添加资料方式">
              <TabsTab value="file">
                <FileUp size={13} aria-hidden="true" />
                上传本地文件
              </TabsTab>
              <TabsTab value="paste">
                <FileText size={13} aria-hidden="true" />
                粘贴 Markdown
              </TabsTab>
              <TabsTab value="url">
                <Globe size={13} aria-hidden="true" />
                抓取网页
              </TabsTab>
            </TabsList>

            <TabsPanel value="file">{uploadDropZone}</TabsPanel>

            <TabsPanel value="paste">
              <form
                className="flex flex-col gap-3"
                onSubmit={handlePasteSubmit}
              >
                <div className="grid grid-cols-2 gap-2.5 max-[640px]:grid-cols-1">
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
                    rows={6}
                    className="font-mono"
                    value={pasteContent}
                    onValueChange={setPasteContent}
                    placeholder={"# 标题\n\n粘贴文档、设计方案或运维规范..."}
                    required
                  />
                </Field>
                <div className="flex justify-end gap-2">
                  <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                    取消
                  </DialogClose>
                  <Button type="submit" size="sm" disabled={submitting}>
                    {submitting ? "添加中..." : "添加文本资料"}
                  </Button>
                </div>
              </form>
            </TabsPanel>

            <TabsPanel value="url">
              <form className="flex flex-col gap-3" onSubmit={handleUrlSubmit}>
                <Field name="urlName">
                  <FieldLabel>来源名称（可选）</FieldLabel>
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
                <div className="flex justify-end gap-2">
                  <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                    取消
                  </DialogClose>
                  <Button type="submit" size="sm" disabled={submitting}>
                    {submitting ? "抓取中..." : "抓取并接入"}
                  </Button>
                </div>
              </form>
            </TabsPanel>
          </Tabs>
        </DialogContent>
      </Dialog>
    </div>
  );
}
