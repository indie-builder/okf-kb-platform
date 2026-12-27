import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  ExternalLink,
  FileSearch,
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
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createSourceJson,
  deleteSource,
  getClaims,
  getJob,
  listJobs,
  listPages,
  listSources,
  listSyncConnections,
  syncSource,
  triggerCompile,
  uploadSourceFile,
} from "@/api";
import {
  PageHeader,
  PageShell,
  PageToolbar,
} from "@/components/layout/PageShell";
import {
  formatSourceSubtitle,
  getSourceFilename,
  getSourceFormatMeta,
  SourceChunkDrawer,
} from "@/components/SourceChunkDrawer";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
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
import { usePermissions } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  DataSource,
  GroundingIssue,
  KbClaimsResponse,
  KnowledgeBase,
  OkfPageSummary,
  SyncConnectionListResponse,
} from "@/types";

const ExternalSyncPanel = lazy(() =>
  import("@/components/ExternalSyncPanel").then((m) => ({
    default: m.ExternalSyncPanel,
  })),
);
import {
  buildSourceDisplayMap,
  formatCompactCharCount,
  formatRelativeTime,
  localizeJobStatus,
  localizeJobStep,
  localizeSourceStatus,
  localizeSourceType,
  normalizeWikiPath,
  resolveSourceReference,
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
  | "all"
  | "upload"
  | "git"
  | "url"
  | "feishu"
  | "notion"
  | "github"
  | "gitlab"
  | "lark";

const CHANNEL_FILTER_ITEMS: Array<{ value: ChannelFilter; label: string }> = [
  { value: "all", label: "全部渠道" },
  { value: "upload", label: "本地上传" },
  { value: "url", label: "网页抓取" },
  { value: "git", label: "代码仓库" },
  { value: "github", label: "GitHub" },
  { value: "gitlab", label: "GitLab" },
  { value: "feishu", label: "飞书" },
  { value: "lark", label: "Lark" },
  { value: "notion", label: "Notion" },
];

const COMPILER_MODE_ITEMS = [
  { value: "auto", label: "自动选择" },
  { value: "claude-agent-sdk", label: "Agent 智能编译" },
  { value: "fallback", label: "快速模板编译" },
];

const ACTIVE_JOB_STATUSES = new Set<CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const PIPELINE_STAGES: Array<{ key: CompileJobStatus; label: string }> = [
  { key: "planning", label: "内容规划" },
  { key: "generating", label: "文档合成" },
  { key: "finalizing", label: "图谱与索引" },
  { key: "complete", label: "发布就绪" },
];

function inferFailedStage(job: CompileJob): CompileJobStatus {
  const stepText =
    `${job.currentStep ?? ""} ${job.message ?? ""}`.toLowerCase();
  if (
    stepText.includes("finaliz") ||
    stepText.includes("index") ||
    stepText.includes("graph") ||
    stepText.includes("verify") ||
    job.progress >= 80
  ) {
    return "finalizing";
  }
  if (
    stepText.includes("generat") ||
    stepText.includes("compil") ||
    (job.completedPages !== undefined && job.completedPages > 0) ||
    job.progress >= 30
  ) {
    return "generating";
  }
  return "planning";
}

function stageState(
  job: CompileJob,
  stage: CompileJobStatus,
): "done" | "active" | "pending" | "failed" {
  const keys = PIPELINE_STAGES.map((s) => s.key);
  const stageIdx = keys.indexOf(stage);
  if (job.status === "failed") {
    const failedIdx = keys.indexOf(inferFailedStage(job));
    if (stageIdx < failedIdx) return "done";
    if (stageIdx === failedIdx) return "failed";
    return "pending";
  }
  if (job.status === "complete") return "done";
  const currentIdx = keys.indexOf(job.status);
  if (currentIdx === -1) return stageIdx === 0 ? "active" : "pending";
  if (stageIdx < currentIdx) return "done";
  if (stageIdx === currentIdx) return "active";
  return "pending";
}

function getSourceConnectorProvider(src: DataSource): string {
  const metaProvider = src.metadata?.connectorType;
  if (typeof metaProvider === "string" && metaProvider.trim()) {
    return metaProvider.trim().toLowerCase();
  }
  const configProvider = src.config?.connectorType;
  if (typeof configProvider === "string" && configProvider.trim()) {
    return configProvider.trim().toLowerCase();
  }
  const uri = (src.uri ?? "").toLowerCase();
  if (uri.includes("gitlab")) return "gitlab";
  if (uri.includes("github")) return "github";
  if (uri.includes("larksuite")) return "lark";
  if (uri.includes("feishu")) return "feishu";
  if (uri.includes("notion")) return "notion";
  return "";
}

function matchesChannelFilter(src: DataSource, filter: ChannelFilter): boolean {
  if (filter === "all") return true;
  const provider = getSourceConnectorProvider(src);
  if (filter === "upload" || filter === "url" || filter === "git") {
    return src.type === filter;
  }
  if (filter === "notion") {
    return src.type === "notion" || provider === "notion";
  }
  if (filter === "github") {
    return provider === "github";
  }
  if (filter === "gitlab") {
    return provider === "gitlab";
  }
  if (filter === "lark") {
    return provider === "lark";
  }
  if (filter === "feishu") {
    return (
      provider === "feishu" || (src.type === "feishu" && provider !== "lark")
    );
  }
  return false;
}

function getNumericMeta(src: DataSource, key: string): number {
  const val = src.metadata?.[key];
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

interface TrackedClaimPageRow {
  path: string;
  title: string;
  claimCount: number;
  sourceCount: number;
  issueCount: number;
  verifiedAt?: string;
}

function extractTrackedClaimPages(
  claims: KbClaimsResponse | null,
  issues: GroundingIssue[],
  pageTitleMap: Map<string, string>,
): TrackedClaimPageRow[] {
  if (!claims) return [];
  const issueCountByPage = new Map<string, number>();
  for (const issue of issues) {
    const clean = normalizeWikiPath(issue.page);
    issueCountByPage.set(clean, (issueCountByPage.get(clean) ?? 0) + 1);
  }

  const rows: TrackedClaimPageRow[] = [];
  const processEntry = (
    pagePath: string,
    claimList: ReadonlyArray<{
      evidence: ReadonlyArray<string | { resource: string }>;
    }>,
    verifiedAt?: string,
  ) => {
    const clean = normalizeWikiPath(pagePath);
    const sourceBases = new Set<string>();
    for (const c of claimList) {
      for (const ev of c.evidence ?? []) {
        const res = typeof ev === "string" ? ev : ev.resource;
        const hashIdx = res.indexOf("#");
        sourceBases.add(hashIdx >= 0 ? res.slice(0, hashIdx) : res);
      }
    }
    rows.push({
      path: pagePath,
      title: pageTitleMap.get(clean) ?? pagePath,
      claimCount: claimList.length,
      sourceCount: sourceBases.size,
      issueCount: issueCountByPage.get(clean) ?? 0,
      verifiedAt,
    });
  };

  if (Array.isArray(claims.pages)) {
    for (const entry of claims.pages) {
      processEntry(entry.page, entry.claims ?? [], entry.verification?.at);
    }
  } else {
    for (const [pagePath, entry] of Object.entries(claims.pages ?? {})) {
      processEntry(pagePath, entry.claims ?? [], entry.verification?.at);
    }
  }

  rows.sort((a, b) => {
    if (a.issueCount !== b.issueCount) return b.issueCount - a.issueCount;
    return a.path.localeCompare(b.path);
  });
  return rows;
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
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canWriteSource = hasPermission("source:write");
  const canRunCompile = hasPermission("compile:run");
  const canManageSync = hasPermission("sync:manage");

  const [sources, setSources] = useState<DataSource[]>([]);
  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [jobs, setJobs] = useState<CompileJob[]>([]);
  const [claimsData, setClaimsData] = useState<KbClaimsResponse | null>(null);
  const [externalConnCount, setExternalConnCount] = useState<number>(0);
  const lastExternalCountRef = useRef<number | null>(null);
  const [syncRefreshSignal, setSyncRefreshSignal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [compilingMode, setCompilingMode] = useState<
    "incremental" | "full" | null
  >(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [pendingDeleteSource, setPendingDeleteSource] =
    useState<DataSource | null>(null);

  const [selectedSourceIds, setSelectedSourceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [batchSyncing, setBatchSyncing] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  const [sourceQuery, setSourceQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("all");

  const [addDialogOpen, setAddDialogOpen] = useState(false);
  const [addTab, setAddTab] = useState<AddSourceTab>("file");
  const [dragActive, setDragActive] = useState(false);
  const [pageDropActive, setPageDropActive] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pasteName, setPasteName] = useState("");
  const [pasteContent, setPasteContent] = useState("");

  const [urlValue, setUrlValue] = useState("");
  const [urlName, setUrlName] = useState("");
  const [showCustomUrlName, setShowCustomUrlName] = useState(false);

  const [chunkDrawerSource, setChunkDrawerSource] = useState<DataSource | null>(
    null,
  );
  const [chunkReloadTick, setChunkReloadTick] = useState(0);
  const [showAllHistory, setShowAllHistory] = useState(false);

  const [compileOptionsOpen, setCompileOptionsOpen] = useState(false);
  const [compileModeDraft, setCompileModeDraft] = useState<
    "incremental" | "full"
  >("incremental");
  const [compilerMode, setCompilerMode] = useState<
    "auto" | "claude-agent-sdk" | "fallback"
  >("auto");
  const [compileInstructions, setCompileInstructions] = useState("");
  const [compileMaxPages, setCompileMaxPages] = useState("");
  const [compileForce, setCompileForce] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [srcList, pageList, jobList, claims, syncRes] = await Promise.all([
        listSources(config, kb.id),
        listPages(config, kb.id).catch((): OkfPageSummary[] => []),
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
      setPages(pageList);
      setJobs(jobList);
      setClaimsData(claims);
      setExternalConnCount(
        syncRes.pagination?.total ?? syncRes.connections.length,
      );
      setSelectedSourceIds((prev) => {
        if (prev.size === 0) return prev;
        const validIds = new Set(srcList.map((s) => s.id));
        const next = new Set(Array.from(prev).filter((id) => validIds.has(id)));
        return next.size === prev.size ? prev : next;
      });
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载资料与编译状态失败",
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
  const activeJobIdsKey = useMemo(
    () => activeJobs.map((job) => job.id).join(","),
    [activeJobs],
  );
  const activeJobIdsRef = useRef<string[]>([]);
  activeJobIdsRef.current = activeJobs.map((job) => job.id);

  useEffect(() => {
    if (!activeJobIdsKey) return undefined;
    let cancelled = false;
    let inFlight = false;
    const poll = async () => {
      const ids = activeJobIdsRef.current;
      if (cancelled || inFlight || document.hidden || ids.length === 0) return;
      inFlight = true;
      try {
        const refreshed = await Promise.all(
          ids.map((id) => getJob(config, id)),
        );
        if (cancelled) return;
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
          const [latestClaims, latestPages] = await Promise.all([
            getClaims(config, kb.id).catch(() => null),
            listPages(config, kb.id).catch(() => null),
          ]);
          if (!cancelled) {
            if (latestClaims) setClaimsData(latestClaims);
            if (latestPages) setPages(latestPages);
          }
        }
      } catch {
        return;
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    const onVisibility = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeJobIdsKey, config, kb.id, onKbUpdated, onBadgesChanged]);

  const openChunkDrawer = (src: DataSource) => {
    setChunkDrawerSource(src);
  };

  const filteredSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    return sources.filter((src) => {
      if (!matchesChannelFilter(src, channelFilter)) return false;
      if (!q) return true;
      const filename = getSourceFilename(src) ?? "";
      return `${src.name} ${filename} ${src.type} ${getSourceConnectorProvider(src)} ${src.uri ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [sources, sourceQuery, channelFilter]);

  const sourceStats = useMemo(() => {
    let readyCount = 0;
    let totalChunks = 0;
    let totalChars = 0;
    for (const src of sources) {
      if (src.status === "ready") readyCount += 1;
      totalChunks += getNumericMeta(src, "chunkCount");
      totalChars += getNumericMeta(src, "char_count");
    }
    return { readyCount, totalChunks, totalChars };
  }, [sources]);

  const sourceMap = useMemo(() => buildSourceDisplayMap(sources), [sources]);

  const pageTitleMap = useMemo(
    () => new Map(pages.map((p) => [normalizeWikiPath(p.path), p.title])),
    [pages],
  );

  const issues: GroundingIssue[] = useMemo(
    () => claimsData?.issues ?? [],
    [claimsData],
  );

  const trackedClaimPages = useMemo(
    () => extractTrackedClaimPages(claimsData, issues, pageTitleMap),
    [claimsData, issues, pageTitleMap],
  );

  const totalClaimsCount = useMemo(
    () => trackedClaimPages.reduce((sum, row) => sum + row.claimCount, 0),
    [trackedClaimPages],
  );

  const consistencyRate = useMemo(() => {
    if (totalClaimsCount === 0) return 100;
    const healthy = Math.max(0, totalClaimsCount - issues.length);
    return Math.round((healthy / totalClaimsCount) * 100);
  }, [totalClaimsCount, issues.length]);

  const allFilteredSelected =
    filteredSources.length > 0 &&
    filteredSources.every((s) => selectedSourceIds.has(s.id));

  const toggleSelectAllFiltered = (checked: boolean) => {
    setSelectedSourceIds((prev) => {
      const next = new Set(prev);
      for (const src of filteredSources) {
        if (checked) next.add(src.id);
        else next.delete(src.id);
      }
      return next;
    });
  };

  const toggleSelectSource = (sourceId: string, checked: boolean) => {
    setSelectedSourceIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(sourceId);
      else next.delete(sourceId);
      return next;
    });
  };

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
      onNotify(`已成功上传并解析 ${uploaded.length} 份文件`, "success");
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
      if (chunkDrawerSource?.id === source.id) {
        setChunkDrawerSource(res.source);
        setChunkReloadTick((n) => n + 1);
      }
      const driftCount = res.driftIssues?.length ?? 0;
      onBadgesChanged?.();
      onNotify(
        driftCount > 0
          ? `已重新同步「${source.name}」（检测到 ${driftCount} 项待校验声明）`
          : `已重新同步「${source.name}」`,
        driftCount > 0 ? "info" : "success",
      );
      const latestClaims = await getClaims(config, kb.id).catch(() => null);
      if (latestClaims) setClaimsData(latestClaims);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "同步资料失败", "error");
    } finally {
      setSyncingId(null);
    }
  };

  const handleDeleteSource = async (source: DataSource) => {
    try {
      await deleteSource(config, kb.id, source.id);
      setSources((prev) => prev.filter((s) => s.id !== source.id));
      setSelectedSourceIds((prev) => {
        if (!prev.has(source.id)) return prev;
        const next = new Set(prev);
        next.delete(source.id);
        return next;
      });
      if (chunkDrawerSource?.id === source.id) {
        setChunkDrawerSource(null);
      }
      onBadgesChanged?.();
      onNotify(`已移除资料「${source.name}」`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "移除资料失败", "error");
    }
  };

  const handleBatchSync = async () => {
    const targets = sources.filter((s) => selectedSourceIds.has(s.id));
    if (targets.length === 0) return;
    setBatchSyncing(true);
    try {
      let ok = 0;
      for (const src of targets) {
        const res = await syncSource(config, kb.id, src.id);
        setSources((prev) =>
          prev.map((s) => (s.id === src.id ? res.source : s)),
        );
        ok += 1;
      }
      onBadgesChanged?.();
      onNotify(`已批量重新同步 ${ok} 份资料`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "批量同步失败", "error");
    } finally {
      setBatchSyncing(false);
    }
  };

  const handleBatchDelete = async () => {
    const targets = sources.filter((s) => selectedSourceIds.has(s.id));
    if (targets.length === 0) return;
    try {
      for (const src of targets) {
        await deleteSource(config, kb.id, src.id);
      }
      const deletedSet = new Set(targets.map((t) => t.id));
      setSources((prev) => prev.filter((s) => !deletedSet.has(s.id)));
      setSelectedSourceIds(new Set());
      if (chunkDrawerSource && deletedSet.has(chunkDrawerSource.id)) {
        setChunkDrawerSource(null);
      }
      onBadgesChanged?.();
      onNotify(`已批量移除 ${targets.length} 份资料`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "批量移除失败", "error");
    }
  };

  const handleCompile = async (
    mode: "incremental" | "full",
    overrides?: {
      compilerMode?: "auto" | "claude-agent-sdk" | "fallback";
      instructions?: string;
      maxPages?: number;
      force?: boolean;
    },
  ) => {
    setCompilingMode(mode);
    try {
      const job = await triggerCompile(config, kb.id, {
        mode,
        language: kb.language,
        ...(overrides?.compilerMode
          ? { compilerMode: overrides.compilerMode }
          : {}),
        ...(overrides?.instructions?.trim()
          ? { instructions: overrides.instructions.trim() }
          : {}),
        ...(overrides?.maxPages ? { maxPages: overrides.maxPages } : {}),
        ...(overrides?.force ? { force: true } : {}),
      });
      setJobs((prev) => [job, ...prev]);
      setCompileOptionsOpen(false);
      onBadgesChanged?.();
      onNotify(
        mode === "full" ? "已启动全量知识重编译任务" : "已启动增量知识编译任务",
        "success",
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "触发编译失败", "error");
    } finally {
      setCompilingMode(null);
    }
  };

  const handleSubmitCompileOptions = (event: React.FormEvent) => {
    event.preventDefault();
    const parsedMax = compileMaxPages.trim()
      ? Number.parseInt(compileMaxPages.trim(), 10)
      : undefined;
    const validMax =
      parsedMax !== undefined &&
      Number.isInteger(parsedMax) &&
      parsedMax >= 1 &&
      parsedMax <= 100
        ? parsedMax
        : undefined;
    void handleCompile(compileModeDraft, {
      compilerMode,
      instructions: compileInstructions,
      maxPages: validMax,
      force: compileForce,
    });
  };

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
          ? "正在上传并自动解析文档切片..."
          : "拖拽 PDF、Word、Excel、PPT、Markdown 或源码文件到此处"}
      </div>
      <span className="text-[12px] text-[#6B7280]">
        系统将自动完成结构化解析与分块，上传后可随时触发知识编译
      </span>
      <Button
        variant="outline"
        size="sm"
        className="mt-1 bg-white"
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
          title="外部同步"
          count={externalConnCount}
          meta={
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[#6B7280]">
                {kb.name} · 连接代码仓与协作文档空间，定时增量更新
              </span>
              {!canManageSync && <Badge variant="secondary">只读视图</Badge>}
            </div>
          }
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSyncRefreshSignal((n) => n + 1)}
            >
              <RefreshCw size={13} aria-hidden="true" />
              刷新
            </Button>
          }
        />

        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center gap-2 bg-white text-[13px] text-[#6B7280]">
              <Loader2
                size={15}
                className="animate-spin text-[#3782FF]"
                aria-hidden="true"
              />
              <span>正在加载外部同步面板...</span>
            </div>
          }
        >
          <ExternalSyncPanel
            config={config}
            kb={kb}
            refreshSignal={syncRefreshSignal}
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
        </Suspense>
      </PageShell>
    );
  }

  if (section === "jobs") {
    const latestJob = jobs[0] ?? null;
    const historyJobs = jobs.slice(1);

    return (
      <PageShell>
        <PageHeader
          icon={<Activity size={16} />}
          title="编译与校验"
          meta={
            activeJobs.length > 0 ? (
              <Badge variant="accent">
                <Loader2
                  size={11}
                  className="animate-spin"
                  aria-hidden="true"
                />
                {activeJobs.length} 项任务执行中
              </Badge>
            ) : issues.length > 0 ? (
              <Badge variant="warning">{issues.length} 项待复核</Badge>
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
              {canRunCompile && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCompileModeDraft("incremental");
                      setCompileOptionsOpen(true);
                    }}
                  >
                    高级选项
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
              )}
            </>
          }
        />

        <div className="grid h-[52px] shrink-0 grid-cols-4 divide-x divide-[#EAECEF] border-b border-[#EAECEF] bg-white max-[860px]:h-auto max-[860px]:grid-cols-2">
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">证据一致性</span>
            <span
              className={cn(
                "font-mono text-[14px] font-semibold tabular-nums",
                issues.length > 0 ? "text-[#9A4A00]" : "text-[#007A33]",
              )}
            >
              {consistencyRate}%
            </span>
          </div>
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">已追踪文档</span>
            <span className="font-mono text-[14px] font-semibold tabular-nums text-[#0F0F10]">
              {trackedClaimPages.length} 篇
            </span>
          </div>
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">已校验声明</span>
            <span className="font-mono text-[14px] font-semibold tabular-nums text-[#0F0F10]">
              {totalClaimsCount} 条
            </span>
          </div>
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">最近编译</span>
            <span className="font-mono text-[13px] font-medium tabular-nums text-[#4B5563]">
              {latestJob ? formatRelativeTime(latestJob.updatedAt) : "尚无记录"}
            </span>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-white">
          <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-8 px-6 py-6 max-[860px]:px-4">
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                  最新编译流水线
                </h2>
                <span className="text-[12px] text-[#6B7280]">
                  {activeJobs.length > 0
                    ? `${activeJobs.length} 项任务运行中`
                    : `共 ${jobs.length} 次编译记录`}
                </span>
              </div>

              {!latestJob ? (
                <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#EAECEF] bg-[#FAFAFB] px-5 py-5">
                  <div>
                    <div className="text-[13.5px] font-semibold text-[#0F0F10]">
                      尚未执行知识编译
                    </div>
                    <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                      点击右上角「增量编译」即可将原始资料自动整理为结构化知识文档与知识图谱。
                    </p>
                  </div>
                  {canRunCompile && (
                    <Button
                      size="xs"
                      disabled={compilingMode !== null}
                      onClick={() => void handleCompile("incremental")}
                    >
                      <Play size={12} aria-hidden="true" />
                      立即编译
                    </Button>
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-5 rounded-xl border border-[#EAECEF] bg-white p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-[14px] font-semibold text-[#0F0F10]">
                        {latestJob.type === "compile"
                          ? "OKF 知识编译"
                          : latestJob.type === "sync"
                            ? "原始资料同步"
                            : "证据一致性校验"}
                      </span>
                      <Badge
                        variant={
                          latestJob.status === "complete"
                            ? "success"
                            : latestJob.status === "failed"
                              ? "destructive"
                              : "accent"
                        }
                      >
                        {localizeJobStatus(latestJob.status)}
                      </Badge>
                      {(() => {
                        const stepText = localizeJobStep(
                          latestJob.currentStep ?? latestJob.message,
                          latestJob.status,
                        );
                        return stepText &&
                          stepText !== localizeJobStatus(latestJob.status) ? (
                          <span className="text-[12.5px] text-[#6B7280]">
                            {stepText}
                          </span>
                        ) : null;
                      })()}
                    </div>

                    <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums text-[#6B7280]">
                      {latestJob.totalPages !== undefined && (
                        <span className="font-medium text-[#0F0F10]">
                          {latestJob.completedPages ?? 0} /{" "}
                          {latestJob.totalPages} 篇文档
                        </span>
                      )}
                      <span>{formatRelativeTime(latestJob.updatedAt)}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-4 items-center gap-2 max-[640px]:grid-cols-2 max-[640px]:gap-3">
                    {PIPELINE_STAGES.map((stage, idx) => {
                      const st = stageState(latestJob, stage.key);
                      const prevDone =
                        idx > 0 &&
                        stageState(latestJob, PIPELINE_STAGES[idx - 1].key) ===
                          "done";
                      return (
                        <div
                          key={stage.key}
                          className="flex items-center gap-2"
                        >
                          <div
                            className={cn(
                              "flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-3 py-2",
                              st === "done"
                                ? "border-[#9BE8BA] bg-[#E6F9EE]/50 text-[#007A33]"
                                : st === "active"
                                  ? "border-[#B8D4FF] bg-[#E6F0FF]/60 text-[#1B5FD6]"
                                  : st === "failed"
                                    ? "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]"
                                    : "border-[#EAECEF] bg-[#FAFAFB] text-[#6B7280]",
                            )}
                          >
                            {st === "done" ? (
                              <CheckCircle2
                                size={14}
                                className="shrink-0 text-[#00C352]"
                                aria-hidden="true"
                              />
                            ) : st === "active" ? (
                              <Loader2
                                size={14}
                                className="shrink-0 animate-spin text-[#3782FF]"
                                aria-hidden="true"
                              />
                            ) : st === "failed" ? (
                              <AlertTriangle
                                size={14}
                                className="shrink-0 text-[#D92D20]"
                                aria-hidden="true"
                              />
                            ) : (
                              <span
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  prevDone ? "bg-[#3782FF]/40" : "bg-[#D1D5DB]",
                                )}
                                aria-hidden="true"
                              />
                            )}
                            <span className="truncate text-[12.5px] font-medium">
                              {stage.label}
                            </span>
                          </div>
                          {idx < PIPELINE_STAGES.length - 1 && (
                            <div
                              className={cn(
                                "h-px w-3 shrink-0 max-[640px]:hidden",
                                st === "done" ? "bg-[#00C352]" : "bg-[#EAECEF]",
                              )}
                              aria-hidden="true"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {latestJob.error && (
                    <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-[12.5px] text-[#B42318]">
                      {latestJob.error}
                    </div>
                  )}
                </div>
              )}

              {historyJobs.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-[#EAECEF]">
                  <div className="grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2 text-[11.5px] font-medium text-[#6B7280]">
                    <span>历史编译记录</span>
                    <span>状态</span>
                    <span>产出规模</span>
                    <span className="text-right">完成时间</span>
                  </div>
                  <div className="divide-y divide-[#ECEEF2]">
                    {(showAllHistory
                      ? historyJobs
                      : historyJobs.slice(0, 8)
                    ).map((job) => (
                      <div
                        key={job.id}
                        className="grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 px-4 py-2.5 text-[12.5px] hover:bg-[#F8FAFC]"
                      >
                        <div className="truncate font-medium text-[#0F0F10]">
                          {job.type === "compile"
                            ? "OKF 知识编译"
                            : job.type === "sync"
                              ? "原始资料同步"
                              : "证据一致性校验"}
                        </div>
                        <div>
                          <Badge
                            variant={
                              job.status === "complete"
                                ? "success"
                                : job.status === "failed"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {localizeJobStatus(job.status)}
                          </Badge>
                        </div>
                        <div className="font-mono text-[12px] tabular-nums text-[#4B5563]">
                          {job.totalPages !== undefined
                            ? `${job.completedPages ?? 0} / ${job.totalPages} 篇`
                            : `${Math.round(job.progress)}%`}
                        </div>
                        <div className="text-right font-mono text-[12px] tabular-nums text-[#6B7280]">
                          {formatRelativeTime(job.updatedAt)}
                        </div>
                      </div>
                    ))}
                  </div>
                  {historyJobs.length > 8 && (
                    <div className="border-t border-[#EAECEF] bg-[#FAFAFB] px-4 py-2 text-center">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => setShowAllHistory((prev) => !prev)}
                      >
                        {showAllHistory
                          ? "收起历史记录"
                          : `展开全部 ${historyJobs.length} 条记录`}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="m-0 text-[14px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                    内容溯源与一致性校验
                  </h2>
                  <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                    实时比对每篇知识文档的溯源声明与原始资料版本，确保内容持续准确可信。
                  </p>
                </div>
                {canRunCompile && issues.length > 0 && (
                  <Button
                    size="xs"
                    disabled={compilingMode !== null}
                    onClick={() => void handleCompile("incremental")}
                  >
                    <Play size={12} aria-hidden="true" />
                    增量重编修复
                  </Button>
                )}
              </div>

              {issues.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-[#FCD99B] bg-[#FFFDF7]">
                  <div className="flex items-center justify-between border-b border-[#FCD99B]/60 bg-[#FFF7E6] px-4 py-2 text-[12px] font-semibold text-[#9A4A00]">
                    <span className="inline-flex items-center gap-1.5">
                      <AlertTriangle size={13} aria-hidden="true" />
                      待修复告警队列 ({issues.length})
                    </span>
                    <span>建议检查对应文档或重新编译</span>
                  </div>
                  <div className="divide-y divide-[#FCD99B]/40">
                    {issues.map((issue) => {
                      const docTitle =
                        pageTitleMap.get(normalizeWikiPath(issue.page)) ??
                        issue.page;
                      return (
                        <div
                          key={`${issue.page}:${issue.claimId}:${issue.kind}`}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="flex min-w-0 flex-col gap-1">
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
                                {issue.kind === "unresolved"
                                  ? "引用失效"
                                  : "来源已更新"}
                              </Badge>
                              <span className="text-[13px] font-semibold text-[#0F0F10]">
                                {docTitle}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[12px] text-[#6B7280]">
                              <span>涉及资料：</span>
                              {issue.resources.map((res) => {
                                const resolved = resolveSourceReference(
                                  res,
                                  sourceMap,
                                );
                                return (
                                  <span
                                    key={res}
                                    className="rounded border border-[#EAECEF] bg-white px-1.5 py-0.5 text-[11.5px] font-medium text-[#0F0F10]"
                                  >
                                    {resolved.name}
                                    {resolved.detail
                                      ? ` · ${resolved.detail}`
                                      : ""}
                                  </span>
                                );
                              })}
                            </div>
                          </div>

                          <Button
                            variant="outline"
                            size="xs"
                            className="bg-white"
                            onClick={() => onOpenInWiki(issue.page)}
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                            打开文档排查
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
                <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#4B5563]">
                    <ShieldCheck
                      size={14}
                      className="text-[#00C352]"
                      aria-hidden="true"
                    />
                    分文档溯源健康清单 ({trackedClaimPages.length})
                  </span>
                  <span className="text-[11.5px] text-[#6B7280]">
                    共 {totalClaimsCount} 条可信声明
                  </span>
                </div>

                {trackedClaimPages.length === 0 ? (
                  <div className="px-6 py-10 text-center text-[13px] text-[#6B7280]">
                    当前尚未生成溯源声明记录。导入资料并运行编译后，此处将自动追踪每篇文档的证据一致性。
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-[minmax(220px,1.8fr)_110px_110px_124px_100px] items-center gap-3 border-b border-[#EAECEF] bg-white px-4 py-2 text-[11.5px] font-medium text-[#6B7280] max-[720px]:hidden">
                      <span>知识文档</span>
                      <span>溯源声明</span>
                      <span>关联资料</span>
                      <span>一致性状态</span>
                      <span className="text-right">操作</span>
                    </div>
                    <div className="divide-y divide-[#ECEEF2]">
                      {trackedClaimPages.map((row) => (
                        <div
                          key={row.path}
                          className="grid grid-cols-[minmax(220px,1.8fr)_110px_110px_124px_100px] items-center gap-3 px-4 py-3 transition-colors duration-100 hover:bg-[#F8FAFC] max-[720px]:flex max-[720px]:flex-wrap"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileText
                              size={14}
                              className="shrink-0 text-[#3782FF]"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                                {row.title}
                              </div>
                              <div className="truncate font-mono text-[11px] text-[#9CA3AF]">
                                {row.path}
                              </div>
                            </div>
                          </div>

                          <div className="font-mono text-[12.5px] tabular-nums text-[#0F0F10]">
                            {row.claimCount} 条声明
                          </div>

                          <div className="font-mono text-[12.5px] tabular-nums text-[#4B5563]">
                            {row.sourceCount} 份资料
                          </div>

                          <div>
                            {row.issueCount > 0 ? (
                              <Badge variant="warning">
                                {row.issueCount} 项待复核
                              </Badge>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#007A33]">
                                <CheckCircle2
                                  size={13}
                                  className="text-[#00C352]"
                                  aria-hidden="true"
                                />
                                证据一致
                              </span>
                            )}
                          </div>

                          <div className="flex justify-end">
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-7 px-2 text-[#1B5FD6] hover:bg-[#E6F0FF]"
                              onClick={() => onOpenInWiki(row.path)}
                            >
                              查看文档
                              <ArrowRight size={12} aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </section>
          </div>
        </div>

        <Dialog open={compileOptionsOpen} onOpenChange={setCompileOptionsOpen}>
          <DialogBackdrop />
          <DialogContent className="max-w-lg">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <DialogTitle>高级编译参数配置</DialogTitle>
                <DialogDescription>
                  自定义编译器模式、额外指令、最大页数与强制覆盖策略。
                </DialogDescription>
              </div>
              <DialogClose
                aria-label="关闭高级编译弹窗"
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X size={15} aria-hidden="true" />
              </DialogClose>
            </div>
            <form
              className="flex flex-col gap-3.5"
              onSubmit={handleSubmitCompileOptions}
            >
              <div className="grid grid-cols-2 gap-3">
                <Field name="compileModeDraft">
                  <FieldLabel>编译范围</FieldLabel>
                  <Select
                    items={[
                      { value: "incremental", label: "增量编译" },
                      { value: "full", label: "全量重编" },
                    ]}
                    value={compileModeDraft}
                    onValueChange={(val) => {
                      if (val === "incremental" || val === "full") {
                        setCompileModeDraft(val);
                      }
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="incremental">增量编译</SelectItem>
                      <SelectItem value="full">全量重编</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <Field name="compilerMode">
                  <FieldLabel>编译引擎</FieldLabel>
                  <Select
                    items={COMPILER_MODE_ITEMS}
                    value={compilerMode}
                    onValueChange={(val) => {
                      if (
                        val === "auto" ||
                        val === "claude-agent-sdk" ||
                        val === "fallback"
                      ) {
                        setCompilerMode(val);
                      }
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COMPILER_MODE_ITEMS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <Field name="compileMaxPages">
                <FieldLabel>最大生成文档数（可选，1–100）</FieldLabel>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={compileMaxPages}
                  onValueChange={setCompileMaxPages}
                  placeholder="留空则由编译器自动决定"
                />
              </Field>

              <Field name="compileInstructions">
                <FieldLabel>自定义编译指令（可选）</FieldLabel>
                <Textarea
                  rows={3}
                  value={compileInstructions}
                  onValueChange={setCompileInstructions}
                  placeholder="例如：优先整理鉴权架构与 API 错误码规范，保留现有目录结构..."
                />
              </Field>

              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[#0F0F10]">
                <Checkbox
                  checked={compileForce}
                  onCheckedChange={(checked) =>
                    setCompileForce(Boolean(checked))
                  }
                />
                <span>强制重编（覆盖已人工校验或未变更的页面）</span>
              </label>

              <div className="mt-1 flex justify-end gap-2">
                <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                  取消
                </DialogClose>
                <Button
                  type="submit"
                  size="sm"
                  disabled={compilingMode !== null}
                >
                  <Play size={12} aria-hidden="true" />
                  {compilingMode !== null ? "排队中..." : "启动编译"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </PageShell>
    );
  }

  return (
    <PageShell className="relative">
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        onDragEnter={(e) => {
          if (canWriteSource && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            dragDepthRef.current += 1;
            setPageDropActive(true);
          }
        }}
        onDragOver={(e) => {
          if (canWriteSource && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
          }
        }}
        onDragLeave={() => {
          if (!canWriteSource) return;
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setPageDropActive(false);
        }}
        onDrop={(e) => {
          if (
            canWriteSource &&
            e.dataTransfer.files &&
            e.dataTransfer.files.length > 0
          ) {
            e.preventDefault();
            dragDepthRef.current = 0;
            setPageDropActive(false);
            void handleFileUpload(e.dataTransfer.files);
          }
        }}
      >
        <PageHeader
          icon={<Database size={16} />}
          title="原始资料"
          count={sources.length}
          meta={
            <span className="text-[12px] text-[#6B7280]">
              {kb.name} · 支持拖拽上传、分块预览与多渠道解析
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
              {canRunCompile && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={compilingMode !== null || sources.length === 0}
                  onClick={() => void handleCompile("incremental")}
                >
                  <Play size={12} aria-hidden="true" />
                  {compilingMode !== null ? "排队编译中..." : "触发编译"}
                </Button>
              )}
              {canWriteSource && (
                <Button size="sm" onClick={() => setAddDialogOpen(true)}>
                  <Plus size={14} aria-hidden="true" />
                  添加资料
                </Button>
              )}
            </>
          }
        />

        <div className="grid h-[52px] shrink-0 grid-cols-4 divide-x divide-[#EAECEF] border-b border-[#EAECEF] bg-white max-[860px]:h-auto max-[860px]:grid-cols-2">
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">资料总数</span>
            <span className="font-mono text-[14px] font-semibold tabular-nums text-[#0F0F10]">
              {sources.length} 份
            </span>
          </div>
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">解析就绪</span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[14px] font-semibold tabular-nums text-[#007A33]">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  sourceStats.readyCount === sources.length
                    ? "bg-[#00C352]"
                    : "bg-[#F59E0B]",
                )}
                aria-hidden="true"
              />
              {sourceStats.readyCount} / {sources.length}
            </span>
          </div>
          <div className="flex items-center justify-between px-6 max-[860px]:px-4 max-[860px]:py-2.5">
            <span className="text-[12px] text-[#6B7280]">总切片与字数</span>
            <span className="font-mono text-[13px] font-semibold tabular-nums text-[#0F0F10]">
              {sourceStats.totalChunks > 0
                ? `${sourceStats.totalChunks} 分块 · ${formatCompactCharCount(sourceStats.totalChars)}`
                : "待解析"}
            </span>
          </div>
          <Button
            variant="ghost"
            className="h-full w-full justify-between rounded-none px-6 text-[12px] font-normal text-[#6B7280] hover:bg-[#F8FAFC] hover:text-[#1B5FD6] max-[860px]:px-4 max-[860px]:py-2.5"
            onClick={() => onNavigateSection("sync")}
          >
            <span>外部同步通道</span>
            <span className="inline-flex items-center gap-1 font-mono text-[13px] font-semibold tabular-nums text-[#1B5FD6]">
              {externalConnCount} 个已连接
              <ArrowRight size={13} aria-hidden="true" />
            </span>
          </Button>
        </div>

        <PageToolbar
          left={
            <>
              <InputGroup className="h-7 w-[240px] bg-white max-[640px]:w-full">
                <Search
                  size={13}
                  className="shrink-0 text-[#6B7280]"
                  aria-hidden="true"
                />
                <Input
                  aria-label="筛选原始资料"
                  className="h-7 text-[12.5px]"
                  value={sourceQuery}
                  onValueChange={setSourceQuery}
                  placeholder="搜索资料名称或文件名..."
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
                    val === "git" ||
                    val === "url" ||
                    val === "feishu" ||
                    val === "notion" ||
                    val === "github" ||
                    val === "gitlab" ||
                    val === "lark"
                  ) {
                    setChannelFilter(val);
                  }
                }}
              >
                <SelectTrigger
                  aria-label="按来源渠道筛选资料"
                  className="h-7 w-[118px] bg-white text-[12.5px]"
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
            canWriteSource && selectedSourceIds.size > 0 ? (
              <div className="flex items-center gap-2">
                <span className="rounded-md bg-[#E6F0FF] px-2 py-0.5 text-[12px] font-medium text-[#1B5FD6]">
                  已选 {selectedSourceIds.size} 项
                </span>
                <Button
                  variant="outline"
                  size="xs"
                  className="h-7 bg-white"
                  disabled={batchSyncing}
                  onClick={() => void handleBatchSync()}
                >
                  <RefreshCw
                    size={12}
                    className={batchSyncing ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  批量重新同步
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  className="h-7 border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
                  onClick={() => setBatchDeleteOpen(true)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  批量移除
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-7 px-2 text-[#6B7280]"
                  onClick={() => setSelectedSourceIds(new Set())}
                >
                  取消选择
                </Button>
              </div>
            ) : (
              <span className="text-[12px] text-[#6B7280]">
                点击任意资料行可查看解析切片详情
              </span>
            )
          }
        />

        <div className="min-h-0 flex-1 overflow-y-auto bg-white">
          {sources.length === 0 && !loading ? (
            canWriteSource ? (
              <div className="mx-auto flex max-w-2xl flex-col gap-5 px-6 py-10">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                      为「{kb.name}」导入原始资料
                    </h2>
                    <p className="m-0 mt-0.5 text-[12.5px] text-[#6B7280]">
                      支持 PDF / Word / Excel / PPT / Markdown
                      上传、文本粘贴、网页抓取，或前往「外部同步」连接代码仓与飞书空间。
                    </p>
                  </div>
                  {canManageSync && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => onNavigateSection("sync")}
                    >
                      <Plug size={12} aria-hidden="true" />
                      配置外部同步
                    </Button>
                  )}
                </div>
                {uploadDropZone}
              </div>
            ) : (
              <div className="py-14 text-center text-[13px] text-[#6B7280]">
                当前知识库暂无原始资料（只读权限）。
              </div>
            )
          ) : filteredSources.length === 0 ? (
            <div className="py-14 text-center text-[13px] text-[#6B7280]">
              未找到匹配的原始资料。
            </div>
          ) : (
            <div className="flex flex-col">
              <div className="grid grid-cols-[32px_minmax(240px,1.8fr)_104px_150px_100px_112px_56px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[920px]:hidden">
                {canWriteSource ? (
                  <Checkbox
                    aria-label="全选当前筛选资料"
                    checked={allFilteredSelected}
                    onCheckedChange={(checked) =>
                      toggleSelectAllFiltered(Boolean(checked))
                    }
                  />
                ) : (
                  <span aria-hidden="true" />
                )}
                <span>资料名称</span>
                <span>来源渠道</span>
                <span>切片与规模</span>
                <span>解析状态</span>
                <span>最近更新</span>
                <span className="text-right">操作</span>
              </div>

              <div className="divide-y divide-[#ECEEF2]">
                {filteredSources.map((src) => {
                  const formatMeta = getSourceFormatMeta(src);
                  const subtitle = formatSourceSubtitle(src);
                  const chunkCount = getNumericMeta(src, "chunkCount");
                  const charCount = getNumericMeta(src, "char_count");
                  const isChecked = selectedSourceIds.has(src.id);
                  return (
                    <div
                      key={src.id}
                      onClick={() => openChunkDrawer(src)}
                      className={cn(
                        "grid min-h-[56px] cursor-pointer grid-cols-[32px_minmax(240px,1.8fr)_104px_150px_100px_112px_56px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[920px]:flex max-[920px]:flex-wrap max-[920px]:px-4",
                        isChecked && "bg-[#E6F0FF]/35 hover:bg-[#E6F0FF]/50",
                      )}
                    >
                      <div
                        className="flex items-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canWriteSource && (
                          <Checkbox
                            aria-label={`选择资料 ${src.name}`}
                            checked={isChecked}
                            onCheckedChange={(checked) =>
                              toggleSelectSource(src.id, Boolean(checked))
                            }
                          />
                        )}
                      </div>

                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          className={cn(
                            "flex h-7 w-9 shrink-0 items-center justify-center rounded-lg font-mono text-[10.5px] font-bold",
                            formatMeta.bg,
                            formatMeta.text,
                          )}
                        >
                          {formatMeta.label}
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                            {src.name}
                          </div>
                          {subtitle && (
                            <div
                              className="truncate font-mono text-[11.5px] text-[#6B7280]"
                              title={subtitle}
                            >
                              {subtitle}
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
                          {localizeSourceType(
                            getSourceConnectorProvider(src) || src.type,
                          )}
                        </Badge>
                      </div>

                      <div className="font-mono text-[12px] tabular-nums text-[#4B5563]">
                        {chunkCount > 0 ? (
                          <span>
                            <strong className="font-medium text-[#0F0F10]">
                              {chunkCount}
                            </strong>{" "}
                            分块
                            {charCount > 0
                              ? ` · ${formatCompactCharCount(charCount)}`
                              : ""}
                          </span>
                        ) : (
                          <span className="text-[#9CA3AF]">—</span>
                        )}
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

                      <div
                        className="flex items-center justify-end"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多操作 ${src.name}`}
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              onSelect={() => openChunkDrawer(src)}
                            >
                              <FileSearch size={13} aria-hidden="true" />
                              查看切片详情
                            </DropdownMenuItem>
                            {canWriteSource && (
                              <>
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
                                  移除资料
                                </DropdownMenuItem>
                              </>
                            )}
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

        {pageDropActive && (
          <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[#3782FF] bg-[#E6F0FF]/90 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[#256FE8] text-white">
              <Upload size={22} aria-hidden="true" />
            </div>
            <div className="text-[15px] font-semibold text-[#0F0F10]">
              释放文件以上传并自动解析
            </div>
            <span className="text-[12.5px] text-[#1B5FD6]">
              支持多文件批量上传至「{kb.name}」
            </span>
          </div>
        )}
      </div>

      <SourceChunkDrawer
        config={config}
        kbId={kb.id}
        sourceId={chunkDrawerSource?.id ?? null}
        initialSource={chunkDrawerSource}
        reloadTick={chunkReloadTick}
        syncing={
          chunkDrawerSource !== null && syncingId === chunkDrawerSource.id
        }
        onSyncSource={
          canWriteSource ? (src) => void handleSyncSource(src) : undefined
        }
        onClose={() => setChunkDrawerSource(null)}
      />

      <Dialog open={addDialogOpen} onOpenChange={setAddDialogOpen}>
        <DialogBackdrop />
        <DialogContent className="max-w-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>添加原始资料到「{kb.name}」</DialogTitle>
              <DialogDescription>
                支持本地多格式文档解析、直接粘贴 Markdown
                或抓取公开网页；代码仓与飞书知识空间可在「外部同步」中配置定时同步。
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
            确认移除资料「{pendingDeleteSource?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            将从「{kb.name}」中永久移除该原始资料及其全部解析分块。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`从知识库 ${kb.name} 移除资料 ${pendingDeleteSource?.name ?? ""}`}
              onClick={() => {
                const target = pendingDeleteSource;
                setPendingDeleteSource(null);
                if (target) void handleDeleteSource(target);
              }}
            >
              确认移除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={batchDeleteOpen} onOpenChange={setBatchDeleteOpen}>
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认批量移除已选的 {selectedSourceIds.size} 份资料？
          </AlertDialogTitle>
          <AlertDialogDescription>
            将从「{kb.name}」中永久移除所选的 {selectedSourceIds.size}{" "}
            份原始资料及其全部解析分块，该操作不可恢复。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`从知识库 ${kb.name} 批量移除 ${selectedSourceIds.size} 份原始资料`}
              onClick={() => {
                setBatchDeleteOpen(false);
                void handleBatchDelete();
              }}
            >
              确认批量移除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
