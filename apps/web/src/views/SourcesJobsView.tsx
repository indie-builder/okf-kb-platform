import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  ExternalLink,
  FileText,
  FileUp,
  Globe,
  Loader2,
  MoreHorizontal,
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
  PageHeader,
  PageShell,
  PageToolbar,
} from "@/components/layout/PageShell";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  SyncConnectionListResponse,
} from "@/types";
import {
  formatRelativeTime,
  localizeSourceStatus,
  localizeSourceType,
} from "@/utils/markdown";

interface SourcesJobsViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  section: "sources" | "sync" | "jobs";
  onNavigateSection: (next: "sources" | "sync" | "jobs") => void;
  onOpenInWiki: (pagePath: string) => void;
  onKbUpdated: () => void;
  onBadgesChanged?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type AddSourceTab = "file" | "paste" | "url";
type ChannelFilter =
  "all" | "upload" | "url" | "github" | "gitlab" | "feishu" | "lark";

const CHANNEL_FILTER_ITEMS: Array<{ value: ChannelFilter; label: string }> = [
  { value: "all", label: "全部渠道" },
  { value: "upload", label: "本地上传" },
  { value: "url", label: "网页抓取" },
  { value: "github", label: "GitHub" },
  { value: "gitlab", label: "GitLab" },
  { value: "feishu", label: "飞书" },
  { value: "lark", label: "Lark" },
];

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
  section,
  onNavigateSection,
  onOpenInWiki,
  onKbUpdated,
  onBadgesChanged,
  onNotify,
}: SourcesJobsViewProps) {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [jobs, setJobs] = useState<CompileJob[]>([]);
  const [claimsData, setClaimsData] = useState<KbClaimsResponse | null>(null);
  const [externalConnCount, setExternalConnCount] = useState<number>(0);
  const lastExternalCountRef = useRef<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [compilingMode, setCompilingMode] = useState<
    "incremental" | "full" | null
  >(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [pendingDeleteSource, setPendingDeleteSource] =
    useState<DataSource | null>(null);

  const [sourceQuery, setSourceQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("all");

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addTab, setAddTab] = useState<AddSourceTab>("file");
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pasteName, setPasteName] = useState("");
  const [pasteContent, setPasteContent] = useState("");

  const [urlValue, setUrlValue] = useState("");
  const [urlName, setUrlName] = useState("");
  const [showCustomUrlName, setShowCustomUrlName] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [srcList, jobList, claims, syncRes] = await Promise.all([
        listSources(config, kb.id),
        listJobs(config, kb.id),
        getClaims(config, kb.id).catch((): KbClaimsResponse => ({
          pages: {},
          issues: [],
        })),
        listSyncConnections(config, kb.id, { page: 1, pageSize: 1 }).catch(
          (): SyncConnectionListResponse => ({ connections: [] }),
        ),
      ]);
      setSources(srcList);
      setJobs(jobList);
      setClaimsData(claims);
      setExternalConnCount(
        syncRes.pagination?.total ?? syncRes.connections.length,
      );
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
          onBadgesChanged?.();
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
  }, [activeJobs, config, kb.id, onKbUpdated, onBadgesChanged]);

  const filteredSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    return sources.filter((src) => {
      const channelOk =
        channelFilter === "all" ||
        src.type === channelFilter ||
        (channelFilter === "github" && src.type === "git");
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
      onBadgesChanged?.();
      onNotify(`已成功上传并解析 ${uploaded.length} 个文件`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "文件上传失败", "error");
    } finally {
      setSubmitting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const deriveMarkdownFilename = (name: string): string => {
    const asciiSlug = name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return `${asciiSlug || `notes-${Date.now()}`}.md`;
  };

  const deriveUrlLabel = (rawUrl: string): string => {
    try {
      const parsed = new URL(rawUrl.trim());
      const segments = parsed.pathname.split("/").filter(Boolean);
      const tail = segments[segments.length - 1];
      return tail
        ? `${parsed.host} / ${decodeURIComponent(tail).replace(/[-_]+/g, " ")}`
        : parsed.host;
    } catch {
      return rawUrl.trim();
    }
  };

  const handlePasteContentChange = (nextContent: string) => {
    setPasteContent(nextContent);
    if (!pasteName.trim()) {
      const headingMatch = nextContent.match(/^\s*#\s+(.+)$/m);
      if (headingMatch?.[1]) {
        setPasteName(headingMatch[1].trim().slice(0, 80));
      }
    }
  };

  const handlePasteSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pasteName.trim() || !pasteContent.trim()) return;
    setSubmitting(true);
    try {
      const cleanName = pasteName.trim();
      const created = await createSourceJson(config, kb.id, {
        type: "upload",
        name: cleanName,
        filename: deriveMarkdownFilename(cleanName),
        content: pasteContent,
        mimeType: "text/markdown",
      });
      setSources((prev) => [created, ...prev]);
      setPasteName("");
      setPasteContent("");
      setAddDialogOpen(false);
      onBadgesChanged?.();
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
      const derivedName = urlName.trim() || deriveUrlLabel(cleanUrl);
      const created = await createSourceJson(config, kb.id, {
        type: "url",
        name: derivedName,
        uri: cleanUrl,
        url: cleanUrl,
        config: { url: cleanUrl },
      });
      setSources((prev) => [created, ...prev]);
      setUrlName("");
      setUrlValue("");
      setShowCustomUrlName(false);
      setAddDialogOpen(false);
      onBadgesChanged?.();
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
      onBadgesChanged?.();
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
      onBadgesChanged?.();
      onNotify(`已移除资料「${source.name}」`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "移除资料失败", "error");
    }
  };

  const handleCompile = async (mode: "incremental" | "full") => {
    setCompilingMode(mode);
    try {
      const job = await triggerCompile(config, kb.id, {
        mode,
        language: kb.language,
      });
      setJobs((prev) => [job, ...prev]);
      onBadgesChanged?.();
      onNotify(
        mode === "full"
          ? "已启动全量 OKF v0.3 重编译任务"
          : "已启动增量 OKF v0.3 编译任务",
        "success",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "触发编译失败", "error");
    } finally {
      setCompilingMode(null);
    }
  };

  const issues: GroundingIssue[] = claimsData?.issues ?? [];

  const uploadDropZone = (
    <div
      className={cn(
        "flex flex-col items-center gap-2.5 rounded-xl border-[1.5px] border-dashed px-6 py-8 text-center transition-[border-color,background-color] duration-150",
        dragActive
          ? "border-[#3782FF] bg-[#E6F0FF]/50"
          : "border-[#D1D5DB] bg-[#FAFAFB] hover:border-[#3782FF]/70",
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
      <div className="text-[13.5px] font-semibold text-[#0F0F10]">
        {submitting
          ? "正在上传并通过 docreader 解析..."
          : "拖拽 PDF、DOCX、XLSX、PPTX、Markdown 或源码文件到此处"}
      </div>
      <span className="text-[12px] text-[#6B7280]">
        支持多格式文档结构化切片，上传后点击左侧底部「编译 OKF」即可生成可读文档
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

  const handleExternalCountChange = useCallback(
    (count: number) => {
      setExternalConnCount(count);
      if (
        lastExternalCountRef.current !== null &&
        lastExternalCountRef.current !== count
      ) {
        onBadgesChanged?.();
      }
      lastExternalCountRef.current = count;
    },
    [onBadgesChanged],
  );

  if (section === "sync") {
    return (
      <PageShell>
        <PageHeader
          icon={<Plug size={16} />}
          title="外部平台同步"
          count={externalConnCount}
          meta={
            <span className="text-[12px] text-[#6B7280]">
              {kb.name} · GitHub / GitLab / 飞书 / Lark 增量同步
            </span>
          }
        />

        <ExternalSyncPanel
          config={config}
          kb={kb}
          onConnectionsCountChange={handleExternalCountChange}
          onSyncCompleted={(spawnedCompileJob) => {
            void loadAll();
            onBadgesChanged?.();
            if (spawnedCompileJob) {
              onKbUpdated();
            }
          }}
          onNotify={onNotify}
        />
      </PageShell>
    );
  }

  if (section === "jobs") {
    return (
      <PageShell>
        <PageHeader
          icon={<Activity size={16} />}
          title="编译与漂移监控"
          count={jobs.length}
          meta={
            activeJobs.length > 0 ? (
              <Badge variant="accent">
                <Loader2
                  size={11}
                  className="animate-spin"
                  aria-hidden="true"
                />
                {activeJobs.length} 任务执行中
              </Badge>
            ) : issues.length > 0 ? (
              <Badge variant="warning">{issues.length} 项漂移待处理</Badge>
            ) : (
              <Badge variant="success">证据一致</Badge>
            )
          }
          actions={
            <>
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
              <Button
                variant="outline"
                size="sm"
                disabled={compilingMode !== null}
                onClick={() => void handleCompile("full")}
              >
                {compilingMode === "full" ? "排队中..." : "全量重编"}
              </Button>
              <Button
                size="sm"
                disabled={compilingMode !== null}
                onClick={() => void handleCompile("incremental")}
              >
                <Play size={12} aria-hidden="true" />
                {compilingMode === "incremental" ? "排队中..." : "增量编译"}
              </Button>
            </>
          }
        />

        <div className="min-h-0 flex-1 overflow-y-auto bg-white">
          <section className="flex flex-col">
            <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 max-[860px]:px-4">
              <span className="text-[12px] font-semibold text-[#4B5563]">
                OKF v0.3 编译流水线 ({jobs.length})
              </span>
              <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                {activeJobs.length > 0
                  ? `${activeJobs.length} 个进行中`
                  : "空闲"}
              </span>
            </div>

            {jobs.length === 0 ? (
              <div className="px-6 py-10 text-center text-[13px] text-[#6B7280]">
                尚无编译任务记录。点击右上角「增量编译」或「全量重编」即可基于当前资料合成结构化文档。
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2] border-b border-[#EAECEF]">
                {jobs.map((job) => (
                  <div
                    key={job.id}
                    className="flex flex-col gap-2.5 px-6 py-4 transition-colors duration-100 hover:bg-[#F8FAFC] max-[860px]:px-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                          {job.type === "compile"
                            ? "OKF 编译"
                            : job.type === "sync"
                              ? "数据源同步"
                              : "证据校验"}
                        </span>
                        <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]">
                          {job.id.slice(0, 10)}
                        </code>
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

                      <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums text-[#6B7280]">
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
                    </div>

                    <div className="grid grid-cols-[260px_1fr] items-center gap-5 max-[720px]:grid-cols-1 max-[720px]:gap-2">
                      <div className="flex items-center gap-3.5">
                        {PIPELINE_STAGES.map((stage) => {
                          const st = stageState(job.status, stage.key);
                          return (
                            <div
                              key={stage.key}
                              className={cn(
                                "flex items-center gap-1.5 text-[12px]",
                                st === "done"
                                  ? "font-medium text-[#007A33]"
                                  : st === "active"
                                    ? "font-semibold text-[#1B5FD6]"
                                    : st === "failed"
                                      ? "text-[#B42318]"
                                      : "text-[#9CA3AF]",
                              )}
                            >
                              <span
                                className={cn(
                                  "size-1.5 rounded-full",
                                  st === "done"
                                    ? "bg-[#00C352]"
                                    : st === "active"
                                      ? "bg-[#3782FF]"
                                      : st === "failed"
                                        ? "bg-[#D92D20]"
                                        : "bg-[#D1D5DB]",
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
                    </div>

                    {job.error && (
                      <div className="text-[12px] text-[#B42318]">
                        {job.error}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="flex flex-col">
            <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 max-[860px]:px-4">
              <span className="text-[12px] font-semibold text-[#4B5563]">
                Grounded Claims 证据漂移校验
              </span>
              <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                已追踪 {countGroundedPages(claimsData)} 页 · {issues.length}{" "}
                项问题
              </span>
            </div>

            {issues.length === 0 ? (
              <div className="flex items-center gap-3 px-6 py-5 max-[860px]:px-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#E6F9EE] text-[#007A33]">
                  <CheckCircle2 size={16} aria-hidden="true" />
                </span>
                <div>
                  <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                    全部 Grounded Claims 证据状态正常
                  </div>
                  <p className="m-0 text-[12.5px] text-[#6B7280]">
                    当前所有已追踪 OKF
                    页面均与源文档或代码仓版本一致，无过期或失效引用。
                  </p>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[#ECEEF2]">
                {issues.map((issue) => (
                  <div
                    key={`${issue.page}:${issue.claimId}:${issue.kind}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[860px]:px-4"
                  >
                    <div className="flex min-w-0 flex-col gap-1.5">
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
                        <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[11.5px] text-[#0F0F10]">
                          {issue.claimId}
                        </code>
                        <span className="font-mono text-[12px] text-[#6B7280]">
                          {issue.page}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {issue.resources.map((res) => (
                          <code
                            key={res}
                            className="rounded border border-[#EAECEF] bg-[#FAFAFB] px-1.5 py-0.5 font-mono text-[11px] text-[#6B7280]"
                          >
                            {res}
                          </code>
                        ))}
                      </div>
                    </div>

                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => onOpenInWiki(issue.page)}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      打开文档排查
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </PageShell>
    );
  }

  return (
    <PageShell>
      <PageHeader
        icon={<Database size={16} />}
        title="资料库"
        count={sources.length}
        meta={
          <span className="text-[12px] text-[#6B7280]">
            {kb.name} · 原始文档、Markdown 与网页资料
          </span>
        }
        actions={
          <>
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
            <Button size="sm" onClick={() => setAddDialogOpen(true)}>
              <Plus size={14} aria-hidden="true" />
              添加资料
            </Button>
          </>
        }
      />

      <PageToolbar
        left={
          <>
            <InputGroup className="h-7 w-[220px] bg-white max-[640px]:w-full">
              <Search
                size={13}
                className="shrink-0 text-[#6B7280]"
                aria-hidden="true"
              />
              <Input
                aria-label="筛选已接入资料"
                className="h-7 text-[12.5px]"
                value={sourceQuery}
                onValueChange={setSourceQuery}
                placeholder="筛选资料名称或来源..."
              />
              <InputClear aria-label="清空资料筛选">
                <X size={11} aria-hidden="true" />
              </InputClear>
            </InputGroup>

            <Select
              items={CHANNEL_FILTER_ITEMS}
              value={channelFilter}
              onValueChange={(val) => {
                if (
                  val === "all" ||
                  val === "upload" ||
                  val === "url" ||
                  val === "github" ||
                  val === "gitlab" ||
                  val === "feishu" ||
                  val === "lark"
                ) {
                  setChannelFilter(val);
                }
              }}
            >
              <SelectTrigger
                aria-label="按来源渠道筛选资料"
                className="h-7 w-[116px] bg-white text-[12.5px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CHANNEL_FILTER_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        }
        right={
          <Button
            variant="ghost"
            size="xs"
            className="text-[#4B5563] hover:text-[#1B5FD6]"
            onClick={() => onNavigateSection("sync")}
          >
            <Plug size={12} aria-hidden="true" />
            外部平台同步 ({externalConnCount})
            <ArrowRight size={12} aria-hidden="true" />
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto bg-white">
        {sources.length === 0 && !loading ? (
          <div className="mx-auto flex max-w-2xl flex-col gap-5 px-6 py-10">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                  为「{kb.name}」导入原始资料
                </h2>
                <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                  支持 PDF/DOCX/XLSX/Markdown 上传、文本粘贴、网页抓取，或前往
                  「外部平台同步」连接 GitHub / GitLab / 飞书。
                </p>
              </div>
              <Button
                variant="outline"
                size="xs"
                onClick={() => onNavigateSection("sync")}
              >
                <Plug size={12} aria-hidden="true" />
                配置外部同步
              </Button>
            </div>
            {uploadDropZone}
          </div>
        ) : filteredSources.length === 0 ? (
          <div className="py-14 text-center text-[13px] text-[#6B7280]">
            未找到匹配的资料条目。
          </div>
        ) : (
          <div className="flex flex-col">
            <div className="grid grid-cols-[minmax(240px,1.8fr)_110px_110px_120px_128px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[860px]:hidden">
              <span>资料名称</span>
              <span>来源渠道</span>
              <span>解析状态</span>
              <span>最近同步</span>
              <span className="text-right">操作</span>
            </div>

            <div className="divide-y divide-[#ECEEF2]">
              {filteredSources.map((src) => {
                const friendlyUri = formatFriendlyUri(src);
                return (
                  <div
                    key={src.id}
                    className="grid min-h-[50px] grid-cols-[minmax(240px,1.8fr)_110px_110px_120px_128px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[860px]:flex max-[860px]:flex-wrap max-[860px]:px-4"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[#F3F4F6] text-[#4B5563]">
                        {src.type === "url" ? (
                          <Globe size={14} aria-hidden="true" />
                        ) : src.type === "upload" ? (
                          <FileText size={14} aria-hidden="true" />
                        ) : (
                          <Plug size={14} aria-hidden="true" />
                        )}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                          {src.name}
                        </div>
                        {friendlyUri && (
                          <div
                            className="truncate font-mono text-[11.5px] text-[#6B7280]"
                            title={src.uri}
                          >
                            {friendlyUri}
                          </div>
                        )}
                        {src.error && (
                          <div className="text-[11.5px] text-[#B42318]">
                            {src.error}
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <Badge variant="secondary">
                        {localizeSourceType(src.type)}
                      </Badge>
                    </div>

                    <div>
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 text-[12px] font-medium",
                          src.status === "ready"
                            ? "text-[#007A33]"
                            : src.status === "error"
                              ? "text-[#B42318]"
                              : "text-[#9A4A00]",
                        )}
                      >
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            src.status === "ready"
                              ? "bg-[#00C352]"
                              : src.status === "error"
                                ? "bg-[#D92D20]"
                                : "bg-[#F59E0B]",
                          )}
                          aria-hidden="true"
                        />
                        {localizeSourceStatus(src.status)}
                      </span>
                    </div>

                    <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                      {formatRelativeTime(src.lastSyncedAt ?? src.updatedAt)}
                    </div>

                    <div className="flex items-center justify-end">
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={`更多操作 ${src.name}`}
                        >
                          <MoreHorizontal size={15} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            disabled={syncingId === src.id}
                            onSelect={() => void handleSyncSource(src)}
                          >
                            <RefreshCw
                              size={13}
                              className={
                                syncingId === src.id ? "animate-spin" : ""
                              }
                              aria-hidden="true"
                            />
                            重新同步
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            destructive
                            onSelect={() => setPendingDeleteSource(src)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            删除资料
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                );
              })}
            </div>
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

          <SegmentedControl
            aria-label="添加资料方式"
            value={addTab}
            onValueChange={(val) => {
              if (val === "file" || val === "paste" || val === "url") {
                setAddTab(val);
              }
            }}
          >
            <SegmentedControlItem value="file">
              <FileUp size={13} aria-hidden="true" />
              上传本地文件
            </SegmentedControlItem>
            <SegmentedControlItem value="paste">
              <FileText size={13} aria-hidden="true" />
              粘贴 Markdown
            </SegmentedControlItem>
            <SegmentedControlItem value="url">
              <Globe size={13} aria-hidden="true" />
              抓取网页
            </SegmentedControlItem>
          </SegmentedControl>

          {addTab === "file" ? (
            uploadDropZone
          ) : addTab === "paste" ? (
            <form className="flex flex-col gap-3" onSubmit={handlePasteSubmit}>
              <Field name="pasteContent">
                <FieldLabel>Markdown 或纯文本内容</FieldLabel>
                <Textarea
                  rows={6}
                  className="font-mono"
                  value={pasteContent}
                  onValueChange={handlePasteContentChange}
                  placeholder={
                    "# 架构设计 RFC\n\n粘贴文档后，系统将自动提取一级标题作为资料名称并生成标准 .md 文件..."
                  }
                  required
                />
              </Field>
              <Field name="pasteName">
                <FieldLabel>资料名称</FieldLabel>
                <Input
                  value={pasteName}
                  onValueChange={setPasteName}
                  placeholder="粘贴含 # 标题的 Markdown 时将自动填充"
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
          ) : (
            <form className="flex flex-col gap-3" onSubmit={handleUrlSubmit}>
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
              {urlValue.trim() && !showCustomUrlName && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2 text-[12px] text-[#6B7280]">
                  <span className="truncate">
                    来源名称将自动识别为：
                    <strong className="font-medium text-[#0F0F10]">
                      {deriveUrlLabel(urlValue)}
                    </strong>
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 shrink-0 px-2 text-[11.5px]"
                    onClick={() => {
                      setUrlName(deriveUrlLabel(urlValue));
                      setShowCustomUrlName(true);
                    }}
                  >
                    自定义名称
                  </Button>
                </div>
              )}
              {showCustomUrlName && (
                <Field name="urlName">
                  <FieldLabel>自定义来源名称（可选）</FieldLabel>
                  <Input
                    value={urlName}
                    onValueChange={setUrlName}
                    placeholder="API 参考文档"
                  />
                </Field>
              )}
              <div className="flex justify-end gap-2">
                <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                  取消
                </DialogClose>
                <Button type="submit" size="sm" disabled={submitting}>
                  {submitting ? "抓取中..." : "抓取并接入"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDeleteSource !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteSource(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认删除资料「{pendingDeleteSource?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            将从「{kb.name}」中永久移除该资料及其解析分块。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`从知识库 ${kb.name} 删除资料 ${pendingDeleteSource?.name ?? ""}`}
              onClick={() => {
                const target = pendingDeleteSource;
                setPendingDeleteSource(null);
                if (target) void handleDeleteSource(target);
              }}
            >
              确认删除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
