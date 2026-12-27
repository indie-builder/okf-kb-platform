import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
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
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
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
import { KbFactSweepDialog } from "@/components/quality/KbFactSweepDialog";
import { KbFaqManager } from "@/components/quality/KbFaqManager";
import { KbFeedbackQueue } from "@/components/quality/KbFeedbackQueue";
import { KbLintHealth } from "@/components/quality/KbLintHealth";
import { KbProposalQueue } from "@/components/quality/KbProposalQueue";
import {
  formatSourceSubtitle,
  getSourceFilename,
  getSourceFormatMeta,
  SourceChunkDrawer,
} from "@/components/SourceChunkDrawer";
import {
  getLocalizedPluginMeta,
  PlatformBrandEmblem,
} from "@/components/sync/sync-helpers";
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
  Collapsible,
  CollapsiblePanel,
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
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { usePermissions } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  ConnectorPluginCategory,
  ConnectorPluginManifest,
  DataSource,
  GroundingIssue,
  KbClaimsResponse,
  KnowledgeBase,
  OkfPageSummary,
  SyncConnectionListResponse,
} from "@/types";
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

const ExternalSyncPanel = lazy(() =>
  import("@/components/ExternalSyncPanel").then((m) => ({
    default: m.ExternalSyncPanel,
  })),
);

interface SourcesJobsViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  section: "sources" | "quality" | "sync" | "jobs";
  focusSync?: boolean;
  highlightFeedbackId?: string | null;
  onNavigateSection?: (next: "sources" | "quality") => void;
  onNavigateQuality?: () => void;
  onNavigateJobs?: () => void;
  onOpenInWiki?: (pagePath: string, openProvenance?: boolean) => void;
  onNavigateWiki?: (path: string, openProvenance?: boolean) => void;
  onCreatePageFromLint?: (targetPath: string) => void;
  onOpenFeedbackCountChange?: (count: number) => void;
  onOpenProposalCountChange?: (count: number) => void;
  onKbUpdated: () => void;
  onBadgesChanged?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type AddSourceTab = "file" | "paste" | "url";

interface UploadQueueItem {
  id: string;
  file: File;
  status: "pending" | "uploading" | "done" | "error";
  error?: string;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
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
type PageHealthFilter = "all" | "drift" | "unverified" | "verified";

const CHANNEL_FILTER_ITEMS: Array<{ value: ChannelFilter; label: string }> = [
  { value: "all", label: "全部渠道" },
  { value: "upload", label: "本地文件" },
  { value: "url", label: "网页" },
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

const SHORT_PLATFORM_COPY: Record<string, { title: string; subtitle: string }> =
  {
    github: {
      title: "GitHub",
      subtitle: "同步代码仓库与文档",
    },
    gitlab: {
      title: "GitLab",
      subtitle: "支持官方与私有部署",
    },
    feishu: {
      title: "飞书知识库",
      subtitle: "直连云文档与知识空间",
    },
    lark: {
      title: "Lark 知识库",
      subtitle: "同步国际版知识空间",
    },
  };

const DEFAULT_ONBOARDING_PLATFORMS: Array<{
  id: string;
  title: string;
  subtitle: string;
  category: ConnectorPluginCategory;
}> = [
  {
    id: "github",
    ...SHORT_PLATFORM_COPY.github,
    category: "git",
  },
  {
    id: "gitlab",
    ...SHORT_PLATFORM_COPY.gitlab,
    category: "git",
  },
  {
    id: "feishu",
    ...SHORT_PLATFORM_COPY.feishu,
    category: "docs",
  },
  {
    id: "lark",
    ...SHORT_PLATFORM_COPY.lark,
    category: "docs",
  },
];

const ACCEPTED_FILE_EXTENSIONS =
  ".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.md,.mdx,.txt,.rst,.json,.yaml,.yml,.toml,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.kt,.sql";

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

interface PageHealthRow {
  path: string;
  title: string;
  claimCount: number;
  sourceCount: number;
  issueCount: number;
  verified: boolean;
  verifiedBy?: string;
  verifiedAt?: string;
}

function buildPageHealthRows(
  pages: OkfPageSummary[],
  claims: KbClaimsResponse | null,
  issues: GroundingIssue[],
  pageTitleMap: Map<string, string>,
): PageHealthRow[] {
  const issueCountByPage = new Map<string, number>();
  for (const issue of issues) {
    const clean = normalizeWikiPath(issue.page);
    issueCountByPage.set(clean, (issueCountByPage.get(clean) ?? 0) + 1);
  }

  const byPath = new Map<string, PageHealthRow>();

  for (const page of pages) {
    const clean = normalizeWikiPath(page.path);
    const lastVerification =
      page.verified.length > 0
        ? page.verified[page.verified.length - 1]
        : undefined;
    byPath.set(clean, {
      path: page.path,
      title: page.title,
      claimCount: 0,
      sourceCount: page.sources.length,
      issueCount: issueCountByPage.get(clean) ?? 0,
      verified: page.verified.length > 0,
      verifiedBy: lastVerification?.by,
      verifiedAt: lastVerification?.at,
    });
  }

  const mergeClaimEntry = (
    pagePath: string,
    claimList: ReadonlyArray<{
      evidence: ReadonlyArray<string | { resource: string }>;
    }>,
    verification?: { by?: string; at?: string },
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
    const existing = byPath.get(clean);
    const hasClaimVerification = Boolean(verification?.at || verification?.by);
    if (existing) {
      existing.claimCount = claimList.length;
      existing.sourceCount = Math.max(existing.sourceCount, sourceBases.size);
      if (hasClaimVerification && !existing.verified) {
        existing.verified = true;
        existing.verifiedBy = verification?.by;
        existing.verifiedAt = verification?.at;
      }
    } else {
      byPath.set(clean, {
        path: pagePath,
        title: pageTitleMap.get(clean) ?? pagePath,
        claimCount: claimList.length,
        sourceCount: sourceBases.size,
        issueCount: issueCountByPage.get(clean) ?? 0,
        verified: hasClaimVerification,
        verifiedBy: verification?.by,
        verifiedAt: verification?.at,
      });
    }
  };

  if (claims) {
    if (Array.isArray(claims.pages)) {
      for (const entry of claims.pages) {
        mergeClaimEntry(entry.page, entry.claims ?? [], entry.verification);
      }
    } else {
      for (const [pagePath, entry] of Object.entries(claims.pages ?? {})) {
        mergeClaimEntry(pagePath, entry.claims ?? [], entry.verification);
      }
    }
  }

  const rows = Array.from(byPath.values());
  rows.sort((a, b) => {
    if (a.issueCount !== b.issueCount) return b.issueCount - a.issueCount;
    if (a.verified !== b.verified) return a.verified ? 1 : -1;
    return a.path.localeCompare(b.path);
  });
  return rows;
}

function formatJobTypeLabel(type: CompileJob["type"]): string {
  if (type === "compile") return "知识编译";
  if (type === "sync") return "资料同步";
  return "内容质量校验";
}

function formatJobResultLabel(job: CompileJob): string {
  if (job.status === "complete") {
    const updated = job.completedPages ?? 0;
    return updated > 0 ? `已更新 ${updated} 篇` : "无文档变更";
  }
  if (job.totalPages !== undefined && job.totalPages > 0) {
    return `${job.completedPages ?? 0} / ${job.totalPages} 篇文档`;
  }
  return `${Math.round(job.progress)}%`;
}

export function SourcesJobsView({
  config,
  kb,
  section,
  focusSync = false,
  highlightFeedbackId,
  onNavigateSection,
  onNavigateQuality,
  onNavigateJobs,
  onOpenInWiki,
  onNavigateWiki,
  onCreatePageFromLint,
  onOpenFeedbackCountChange,
  onOpenProposalCountChange,
  onKbUpdated,
  onBadgesChanged,
  onNotify,
}: SourcesJobsViewProps) {
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canWriteSource = hasPermission("source:write");
  const canRunCompile = hasPermission("compile:run");
  const canManageSync = hasPermission("sync:manage");
  const canGovernFeedback = hasPermission("page:write");

  const effectiveSection =
    section === "quality" || section === "jobs" ? "quality" : "sources";
  const effectiveFocusSync = Boolean(focusSync || section === "sync");

  const navigateToQuality = useCallback(() => {
    if (onNavigateQuality) {
      onNavigateQuality();
    } else if (onNavigateJobs) {
      onNavigateJobs();
    } else {
      onNavigateSection?.("quality");
    }
  }, [onNavigateQuality, onNavigateJobs, onNavigateSection]);

  const navigateToWiki = useCallback(
    (pagePath: string, openProvenance = false) => {
      if (onNavigateWiki) {
        onNavigateWiki(pagePath, openProvenance);
      } else {
        onOpenInWiki?.(pagePath, openProvenance);
      }
    },
    [onNavigateWiki, onOpenInWiki],
  );

  const [sources, setSources] = useState<DataSource[]>([]);
  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [jobs, setJobs] = useState<CompileJob[]>([]);
  const [claimsData, setClaimsData] = useState<KbClaimsResponse | null>(null);
  const [externalConnCount, setExternalConnCount] = useState<number>(0);
  const [loadedPlugins, setLoadedPlugins] = useState<ConnectorPluginManifest[]>(
    [],
  );
  const lastExternalCountRef = useRef<number | null>(null);
  const [syncRefreshSignal, setSyncRefreshSignal] = useState(0);
  const [syncWizardSignal, setSyncWizardSignal] = useState(0);
  const [syncWizardPluginId, setSyncWizardPluginId] = useState<string | null>(
    null,
  );
  const [feedbackRefreshSignal, setFeedbackRefreshSignal] = useState(0);
  const [proposalRefreshSignal, setProposalRefreshSignal] = useState(0);
  const [faqRefreshSignal, setFaqRefreshSignal] = useState(0);
  const [lintRefreshSignal, setLintRefreshSignal] = useState(0);
  const [factSweepOpen, setFactSweepOpen] = useState(false);
  const [pendingFeedbackCount, setPendingFeedbackCount] = useState(0);
  const [openProposalCount, setOpenProposalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const uploadQueueRef = useRef<UploadQueueItem[]>([]);
  const activeUploadBatchesRef = useRef(0);

  const updateUploadQueue = useCallback(
    (updater: (prev: UploadQueueItem[]) => UploadQueueItem[]) => {
      const next = updater(uploadQueueRef.current);
      uploadQueueRef.current = next;
      setUploadQueue(next);
    },
    [],
  );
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
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);

  const [sourceQuery, setSourceQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("all");
  const [healthFilter, setHealthFilter] = useState<PageHealthFilter>("all");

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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [expandedJobIds, setExpandedJobIds] = useState<Set<string>>(
    () => new Set(),
  );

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

  const handleAddDialogOpenChange = (open: boolean) => {
    setAddDialogOpen(open);
    if (!open) {
      setAddTab("file");
      setPasteName("");
      setPasteContent("");
      setUrlValue("");
      setUrlName("");
      setShowCustomUrlName(false);
      setDragActive(false);
      if (activeUploadBatchesRef.current === 0) {
        updateUploadQueue(() => []);
      }
    }
  };

  const openSyncWizard = (pluginId: string | null = null) => {
    setSyncWizardPluginId(pluginId);
    setSyncWizardSignal((n) => n + 1);
  };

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
          setLintRefreshSignal((n) => n + 1);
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
    let totalChars = 0;
    for (const src of sources) {
      if (src.status === "ready") readyCount += 1;
      totalChars += getNumericMeta(src, "char_count");
    }
    return { readyCount, totalChars };
  }, [sources]);

  const pendingCompileInfo = useMemo(() => {
    if (sourceStats.readyCount === 0) {
      return { needed: false, uncompiledKb: false, newerCount: 0 };
    }
    const effectivePageCount =
      pages.length > 0 ? pages.length : (kb.pageCount ?? 0);
    if (effectivePageCount === 0) {
      return {
        needed: true,
        uncompiledKb: true,
        newerCount: sourceStats.readyCount,
      };
    }
    let latestSucceededMs = 0;
    for (const job of jobs) {
      if (job.type === "compile" && job.status === "complete") {
        const ts = Date.parse(job.updatedAt);
        if (Number.isFinite(ts) && ts > latestSucceededMs) {
          latestSucceededMs = ts;
        }
      }
    }
    if (latestSucceededMs === 0) {
      return { needed: false, uncompiledKb: false, newerCount: 0 };
    }
    let newerCount = 0;
    for (const src of sources) {
      if (src.status !== "ready") continue;
      const srcTs = Date.parse(src.lastSyncedAt ?? src.updatedAt);
      if (Number.isFinite(srcTs) && srcTs > latestSucceededMs) {
        newerCount += 1;
      }
    }
    return {
      needed: newerCount > 0,
      uncompiledKb: false,
      newerCount,
    };
  }, [sourceStats.readyCount, pages.length, kb.pageCount, jobs, sources]);

  const sourceMap = useMemo(() => buildSourceDisplayMap(sources), [sources]);

  const pageTitleMap = useMemo(
    () => new Map(pages.map((p) => [normalizeWikiPath(p.path), p.title])),
    [pages],
  );

  const issues: GroundingIssue[] = useMemo(
    () => claimsData?.issues ?? [],
    [claimsData],
  );

  const pageHealthRows = useMemo(
    () => buildPageHealthRows(pages, claimsData, issues, pageTitleMap),
    [pages, claimsData, issues, pageTitleMap],
  );

  const healthCounts = useMemo(() => {
    let drift = 0;
    let unverified = 0;
    let verified = 0;
    for (const row of pageHealthRows) {
      if (row.issueCount > 0) drift += 1;
      if (row.verified) verified += 1;
      else unverified += 1;
    }
    return { all: pageHealthRows.length, drift, unverified, verified };
  }, [pageHealthRows]);

  const filteredHealthRows = useMemo(
    () =>
      pageHealthRows.filter((row) => {
        if (healthFilter === "drift") return row.issueCount > 0;
        if (healthFilter === "unverified") return !row.verified;
        if (healthFilter === "verified") return row.verified;
        return true;
      }),
    [pageHealthRows, healthFilter],
  );

  const healthFilterItems = useMemo(
    () => [
      { value: "all", label: `全部 (${healthCounts.all})` },
      { value: "drift", label: `待更新 (${healthCounts.drift})` },
      { value: "unverified", label: `待确认 (${healthCounts.unverified})` },
      { value: "verified", label: `已确认 (${healthCounts.verified})` },
    ],
    [healthCounts],
  );

  const totalClaimsCount = useMemo(
    () => pageHealthRows.reduce((sum, row) => sum + row.claimCount, 0),
    [pageHealthRows],
  );

  const onboardingPlatforms = useMemo(() => {
    if (loadedPlugins.length > 0) {
      return loadedPlugins.slice(0, 4).map((plugin) => {
        const shortCopy = SHORT_PLATFORM_COPY[plugin.id];
        if (shortCopy) {
          return {
            id: plugin.id,
            title: shortCopy.title,
            subtitle: shortCopy.subtitle,
            category: plugin.category,
          };
        }
        const meta = getLocalizedPluginMeta(plugin);
        return {
          id: plugin.id,
          title: meta.title,
          subtitle: meta.description,
          category: plugin.category,
        };
      });
    }
    return DEFAULT_ONBOARDING_PLATFORMS;
  }, [loadedPlugins]);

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

  const runUploadBatch = async (
    targets: UploadQueueItem[],
    isRetry = false,
  ) => {
    if (targets.length === 0) return;
    activeUploadBatchesRef.current += 1;
    setSubmitting(true);

    let uploadedCount = 0;
    let failedCount = 0;
    let cursor = 0;
    const concurrency = Math.min(2, targets.length);

    const worker = async () => {
      while (cursor < targets.length) {
        const currentIndex = cursor;
        cursor += 1;
        const item = targets[currentIndex];
        updateUploadQueue((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? { ...entry, status: "uploading", error: undefined }
              : entry,
          ),
        );
        try {
          const created = await uploadSourceFile(config, kb.id, item.file);
          uploadedCount += 1;
          setSources((prev) => [created, ...prev]);
          updateUploadQueue((prev) =>
            prev.map((entry) =>
              entry.id === item.id
                ? { ...entry, status: "done", error: undefined }
                : entry,
            ),
          );
        } catch (err) {
          failedCount += 1;
          const message = err instanceof Error ? err.message : "上传失败";
          updateUploadQueue((prev) =>
            prev.map((entry) =>
              entry.id === item.id
                ? { ...entry, status: "error", error: message }
                : entry,
            ),
          );
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    activeUploadBatchesRef.current = Math.max(
      0,
      activeUploadBatchesRef.current - 1,
    );
    if (activeUploadBatchesRef.current === 0) {
      setSubmitting(false);
    }

    if (uploadedCount > 0) {
      onBadgesChanged?.();
    }

    const latestQueue = uploadQueueRef.current;
    const hasRemainingErrorsOrPending = latestQueue.some(
      (entry) =>
        entry.status === "error" ||
        entry.status === "pending" ||
        entry.status === "uploading",
    );

    if (failedCount === 0) {
      if (!hasRemainingErrorsOrPending) {
        updateUploadQueue(() => []);
        if (addDialogOpen) {
          handleAddDialogOpenChange(false);
        }
      }
      onNotify(
        isRetry
          ? `已重新上传并解析 ${uploadedCount} 份文件`
          : `已成功上传并解析 ${uploadedCount} 份文件`,
        "success",
      );
    } else if (uploadedCount > 0) {
      onNotify(
        `已上传 ${uploadedCount} 份文件，${failedCount} 份失败，可点击重试`,
        "error",
      );
    } else {
      onNotify(`文件上传失败（${failedCount} 份），可点击重试`, "error");
    }
  };

  const handleFileUpload = async (
    fileList: FileList | null,
    openDialogOnDrop = false,
  ) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    if (fileInputRef.current) fileInputRef.current.value = "";
    const stamp = Date.now().toString(36);
    const newItems: UploadQueueItem[] = files.map((file, idx) => ({
      id: `up-${stamp}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      file,
      status: "pending",
    }));
    updateUploadQueue((prev) => [
      ...prev.filter((entry) => entry.status !== "done"),
      ...newItems,
    ]);
    if (openDialogOnDrop) {
      setAddTab("file");
      setAddDialogOpen(true);
    }
    await runUploadBatch(newItems, false);
  };

  const handleRetryUploadItem = (itemId: string) => {
    const target = uploadQueueRef.current.find(
      (entry) => entry.id === itemId && entry.status === "error",
    );
    if (!target) return;
    updateUploadQueue((prev) =>
      prev.map((entry) =>
        entry.id === itemId
          ? { ...entry, status: "pending", error: undefined }
          : entry,
      ),
    );
    void runUploadBatch([target], true);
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
      handleAddDialogOpenChange(false);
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
      handleAddDialogOpenChange(false);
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
          ? `已重新同步「${source.name}」（检测到 ${driftCount} 项来源变更）`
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
    let okCount = 0;
    let failCount = 0;
    for (const src of targets) {
      try {
        const res = await syncSource(config, kb.id, src.id);
        setSources((prev) =>
          prev.map((s) => (s.id === src.id ? res.source : s)),
        );
        okCount += 1;
      } catch {
        failCount += 1;
      }
    }
    setBatchSyncing(false);
    if (okCount > 0) {
      onBadgesChanged?.();
    }
    if (failCount === 0) {
      onNotify(`已批量重新同步 ${okCount} 份资料`, "success");
    } else if (okCount > 0) {
      onNotify(`已重新同步 ${okCount} 份资料，${failCount} 份失败`, "error");
    } else {
      onNotify("批量同步失败，请稍后重试", "error");
    }
  };

  const handleBatchDelete = async () => {
    const targets = sources.filter((s) => selectedSourceIds.has(s.id));
    if (targets.length === 0) return;
    setBatchDeleting(true);
    const deletedIds = new Set<string>();
    const failedIds = new Set<string>();

    for (const src of targets) {
      try {
        await deleteSource(config, kb.id, src.id);
        deletedIds.add(src.id);
      } catch {
        failedIds.add(src.id);
      }
    }

    if (deletedIds.size > 0) {
      setSources((prev) => prev.filter((s) => !deletedIds.has(s.id)));
      setSelectedSourceIds((prev) => {
        const next = new Set(prev);
        for (const id of deletedIds) next.delete(id);
        return next;
      });
      if (chunkDrawerSource && deletedIds.has(chunkDrawerSource.id)) {
        setChunkDrawerSource(null);
      }
      onBadgesChanged?.();
    }

    setBatchDeleting(false);

    if (failedIds.size === 0) {
      onNotify(`已批量移除 ${deletedIds.size} 份资料`, "info");
    } else if (deletedIds.size > 0) {
      onNotify(
        `已移除 ${deletedIds.size} 份资料，${failedIds.size} 份移除失败`,
        "error",
      );
    } else {
      onNotify("批量移除失败，请稍后重试", "error");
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

  const toggleJobExpanded = (jobId: string, nextOpen: boolean) => {
    setExpandedJobIds((prev) => {
      const next = new Set(prev);
      if (nextOpen) next.add(jobId);
      else next.delete(jobId);
      return next;
    });
  };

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

  const handleOpenFeedbackCountChange = useCallback(
    (count: number) => {
      setPendingFeedbackCount(count);
      onOpenFeedbackCountChange?.(count);
    },
    [onOpenFeedbackCountChange],
  );

  const handleOpenProposalCountChange = useCallback(
    (count: number) => {
      setOpenProposalCount(count);
      onOpenProposalCountChange?.(count);
    },
    [onOpenProposalCountChange],
  );

  const renderUploadDropZone = (showExtraActions: boolean) => {
    const doneCount = uploadQueue.filter(
      (item) => item.status === "done",
    ).length;
    const activeCount = uploadQueue.filter(
      (item) => item.status === "uploading" || item.status === "pending",
    ).length;

    return (
      <div className="flex flex-col gap-3">
        <div
          className={cn(
            "flex flex-col items-center gap-2 rounded-xl border-[1.5px] border-dashed px-6 py-8 text-center transition-[border-color,background-color] duration-150",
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
            accept={ACCEPTED_FILE_EXTENSIONS}
            aria-label="选择要上传的本地文件"
            className="sr-only"
            onChange={(e) => void handleFileUpload(e.target.files)}
          />
          <div className="flex size-9 items-center justify-center rounded-lg bg-[#F3F4F6] text-[#4B5563]">
            {activeCount > 0 ? (
              <Loader2 size={17} className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload size={17} aria-hidden="true" />
            )}
          </div>
          <div className="text-[13.5px] font-semibold text-[#0F0F10]">
            {activeCount > 0
              ? `正在批量上传 (${doneCount}/${uploadQueue.length})...`
              : "拖拽多个文件到此处批量上传"}
          </div>
          <span className="text-[12px] text-[#6B7280]">
            支持多选或拖入 PDF、Word、Excel、PPT、Markdown 及常见源码
          </span>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            <Button
              variant={showExtraActions ? "default" : "outline"}
              size="sm"
              className={showExtraActions ? undefined : "bg-white"}
              onClick={() => fileInputRef.current?.click()}
            >
              选择本地文件
            </Button>
            {showExtraActions && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  className="bg-white"
                  onClick={() => {
                    setAddTab("url");
                    setAddDialogOpen(true);
                  }}
                >
                  抓取网页
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="bg-white"
                  onClick={() => {
                    setAddTab("paste");
                    setAddDialogOpen(true);
                  }}
                >
                  粘贴 Markdown
                </Button>
              </>
            )}
          </div>
        </div>

        {uploadQueue.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-[#EAECEF] bg-white text-left">
            <div className="flex items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-3.5 py-2 text-[12px]">
              <span className="font-mono tabular-nums text-[#4B5563]">
                上传队列 · {doneCount}/{uploadQueue.length} 已完成
              </span>
              {activeCount === 0 && (
                <button
                  type="button"
                  onClick={() => updateUploadQueue(() => [])}
                  className="cursor-pointer text-[11.5px] text-[#6B7280] hover:text-[#0F0F10]"
                >
                  清空队列
                </button>
              )}
            </div>
            <div className="max-h-[210px] divide-y divide-[#ECEEF2] overflow-y-auto">
              {uploadQueue.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2 text-[12px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-[#0F0F10]">
                        {item.file.name}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#9CA3AF]">
                        {formatFileSize(item.file.size)}
                      </span>
                    </div>
                    {item.status === "error" && item.error && (
                      <div className="mt-0.5 truncate text-[11.5px] text-[#B42318]">
                        {item.error}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {item.status === "pending" ? (
                      <span className="text-[11.5px] text-[#6B7280]">
                        等待中
                      </span>
                    ) : item.status === "uploading" ? (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-[#1B5FD6]">
                        <Loader2
                          size={11}
                          className="animate-spin"
                          aria-hidden="true"
                        />
                        上传中
                      </span>
                    ) : item.status === "done" ? (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-[#007A33]">
                        <span
                          className="size-1.5 rounded-full bg-[#00C352]"
                          aria-hidden="true"
                        />
                        已完成
                      </span>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="h-6 bg-white px-2 text-[11.5px] text-[#B42318] hover:border-[#FECDCA] hover:bg-[#FEF3F2]"
                        onClick={() => handleRetryUploadItem(item.id)}
                      >
                        <RotateCcw size={10.5} aria-hidden="true" />
                        重试
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (effectiveSection === "quality") {
    const featuredJob = activeJobs[0] ?? jobs[0] ?? null;
    const isPipelineExpanded =
      activeJobs.length > 0 || featuredJob?.status === "failed";
    const featuredProgress = featuredJob
      ? Math.max(
          0,
          Math.min(
            100,
            Math.round(
              featuredJob.status === "complete" ? 100 : featuredJob.progress,
            ),
          ),
        )
      : 0;
    const totalPendingTasks =
      issues.length + pendingFeedbackCount + openProposalCount;
    const hasOperationalAlerts =
      issues.length > 0 ||
      (canGovernFeedback && pendingFeedbackCount > 0) ||
      openProposalCount > 0;

    return (
      <PageShell>
        <PageHeader
          icon={<Activity size={16} />}
          title="更新与质量"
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
            ) : totalPendingTasks > 0 ? (
              <Badge variant="warning">{totalPendingTasks} 项待处理</Badge>
            ) : undefined
          }
          actions={
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="刷新更新与质量状态"
                onClick={() => {
                  void loadAll();
                  setFeedbackRefreshSignal((n) => n + 1);
                  setProposalRefreshSignal((n) => n + 1);
                  setFaqRefreshSignal((n) => n + 1);
                  setLintRefreshSignal((n) => n + 1);
                }}
                disabled={loading}
              >
                <RefreshCw
                  size={14}
                  className={loading ? "animate-spin" : ""}
                  aria-hidden="true"
                />
              </Button>
              {canGovernFeedback && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pages.length === 0}
                  onClick={() => setFactSweepOpen(true)}
                >
                  <ArrowLeftRight size={13} aria-hidden="true" />
                  事实纠偏
                </Button>
              )}
              {canRunCompile && (
                <>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label="更多编译操作"
                      className="size-8 rounded-[8px] border border-[#D8DCE3] bg-white text-[#4B5563] hover:bg-[#F8FAFC] hover:text-[#0F0F10]"
                    >
                      <MoreHorizontal size={15} aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem
                        disabled={
                          compilingMode !== null || activeJobs.length > 0
                        }
                        onSelect={() => void handleCompile("full")}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        全量重编
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          setCompileModeDraft("incremental");
                          setCompileOptionsOpen(true);
                        }}
                      >
                        <Settings2 size={13} aria-hidden="true" />
                        高级编译参数
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <Button
                    size="sm"
                    disabled={compilingMode !== null || activeJobs.length > 0}
                    onClick={() => void handleCompile("incremental")}
                  >
                    {compilingMode === "incremental" ||
                    activeJobs.length > 0 ? (
                      <Loader2
                        size={12}
                        className="animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Play size={12} aria-hidden="true" />
                    )}
                    {compilingMode === "incremental"
                      ? "排队中..."
                      : activeJobs.length > 0
                        ? "编译中..."
                        : "增量编译"}
                  </Button>
                </>
              )}
            </>
          }
        />

        <PageToolbar
          left={
            loading && jobs.length === 0 ? (
              <Skeleton className="h-4 w-56" />
            ) : !featuredJob ? (
              <span className="whitespace-nowrap text-[12.5px] text-[#6B7280]">
                最近更新：尚未编译生成文档
              </span>
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
                {activeJobs.length > 0 ? (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium text-[#1B5FD6]">
                    <Loader2
                      size={12}
                      className="shrink-0 animate-spin"
                      aria-hidden="true"
                    />
                    正在更新：{localizeJobStatus(featuredJob.status)}（
                    <span className="font-mono tabular-nums">
                      {featuredProgress}%
                    </span>
                    ）
                  </span>
                ) : featuredJob.status === "failed" ? (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[#B42318]">
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-[#D92D20]"
                      aria-hidden="true"
                    />
                    最近更新：
                    <span className="font-mono tabular-nums">
                      {formatRelativeTime(featuredJob.updatedAt)}
                    </span>
                    （更新失败）
                  </span>
                ) : (
                  <span className="whitespace-nowrap text-[#4B5563]">
                    最近更新：
                    <span className="font-mono tabular-nums text-[#0F0F10]">
                      {formatRelativeTime(featuredJob.updatedAt)}
                    </span>
                    （{formatJobResultLabel(featuredJob)}）
                  </span>
                )}

                {jobs.length > 0 && (
                  <>
                    <span className="text-[#D1D5DB]" aria-hidden="true">
                      ·
                    </span>
                    <button
                      type="button"
                      onClick={() => setHistoryOpen((prev) => !prev)}
                      className="inline-flex cursor-pointer items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 text-[12.5px] text-[#4B5563] transition-colors hover:bg-[#ECEEF2]/80 hover:text-[#0F0F10]"
                    >
                      <span>
                        历史记录 (
                        <span className="font-mono tabular-nums">
                          {jobs.length}
                        </span>
                        )
                      </span>
                      <ChevronRight
                        size={13}
                        className={cn(
                          "text-[#9CA3AF] transition-transform duration-150",
                          historyOpen && "rotate-90",
                        )}
                        aria-hidden="true"
                      />
                    </button>
                  </>
                )}
              </div>
            )
          }
          right={
            hasOperationalAlerts ? (
              <div className="flex items-center gap-3 whitespace-nowrap text-[12px] font-medium tabular-nums text-[#9A4A00]">
                {openProposalCount > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-1.5 rounded-full bg-[#F59E0B]"
                      aria-hidden="true"
                    />
                    {openProposalCount} 条待审批提案
                  </span>
                )}
                {issues.length > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-1.5 rounded-full bg-[#F59E0B]"
                      aria-hidden="true"
                    />
                    {issues.length} 项来源变更
                  </span>
                )}
                {canGovernFeedback && pendingFeedbackCount > 0 && (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-1.5 rounded-full bg-[#F59E0B]"
                      aria-hidden="true"
                    />
                    {pendingFeedbackCount} 条待处理反馈
                  </span>
                )}
              </div>
            ) : pageHealthRows.length > 0 ? (
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#4B5563]">
                <span
                  className="size-1.5 rounded-full bg-[#00C352]"
                  aria-hidden="true"
                />
                全部{" "}
                <span className="font-mono tabular-nums">
                  {pageHealthRows.length}
                </span>{" "}
                篇文档正常
              </span>
            ) : (
              <span className="whitespace-nowrap text-[12px] text-[#6B7280]">
                暂无文档
              </span>
            )
          }
        />

        <ScrollArea className="min-h-0 flex-1 bg-white">
          <div className="flex w-full flex-col">
            {isPipelineExpanded && featuredJob && (
              <section className="flex flex-col gap-3.5 border-b border-[#EAECEF] bg-white px-6 py-4 max-[860px]:px-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-[13.5px] font-semibold text-[#0F0F10]">
                      {formatJobTypeLabel(featuredJob.type)}
                    </span>
                    <Badge
                      variant={
                        featuredJob.status === "failed"
                          ? "destructive"
                          : "accent"
                      }
                    >
                      {localizeJobStatus(featuredJob.status)}
                    </Badge>
                    {(() => {
                      const stepText = localizeJobStep(
                        featuredJob.currentStep ?? featuredJob.message,
                        featuredJob.status,
                      );
                      return stepText &&
                        stepText !== localizeJobStatus(featuredJob.status) ? (
                        <span className="text-[12.5px] text-[#6B7280]">
                          {stepText}
                        </span>
                      ) : null;
                    })()}
                  </div>

                  <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums text-[#6B7280]">
                    {featuredJob.totalPages !== undefined &&
                      featuredJob.totalPages > 0 && (
                        <span className="font-medium text-[#0F0F10]">
                          {featuredJob.completedPages ?? 0} /{" "}
                          {featuredJob.totalPages} 篇文档
                        </span>
                      )}
                    <span className="font-semibold text-[#0F0F10]">
                      {featuredProgress}%
                    </span>
                    <span>{formatRelativeTime(featuredJob.updatedAt)}</span>
                  </div>
                </div>

                <Progress
                  value={featuredProgress}
                  aria-label="最新编译流水线进度"
                >
                  <ProgressTrack className="h-1.5 bg-[#ECEEF2]">
                    <ProgressIndicator
                      className={cn(
                        featuredJob.status === "failed"
                          ? "bg-[#D92D20]"
                          : "bg-[#3782FF]",
                      )}
                    />
                  </ProgressTrack>
                </Progress>

                <div className="grid grid-cols-4 items-center gap-2 pt-0.5 max-[640px]:grid-cols-2 max-[640px]:gap-3">
                  {PIPELINE_STAGES.map((stage, idx) => {
                    const st = stageState(featuredJob, stage.key);
                    const prevDone =
                      idx > 0 &&
                      stageState(featuredJob, PIPELINE_STAGES[idx - 1].key) ===
                        "done";
                    return (
                      <div
                        key={stage.key}
                        className="flex min-w-0 items-center gap-2"
                      >
                        <div className="flex min-w-0 items-center gap-2">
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
                          <span
                            className={cn(
                              "truncate text-[12.5px]",
                              st === "done"
                                ? "font-medium text-[#0F0F10]"
                                : st === "active"
                                  ? "font-semibold text-[#1B5FD6]"
                                  : st === "failed"
                                    ? "font-semibold text-[#B42318]"
                                    : "text-[#6B7280]",
                            )}
                          >
                            {stage.label}
                          </span>
                        </div>
                        {idx < PIPELINE_STAGES.length - 1 && (
                          <div
                            className={cn(
                              "h-px flex-1 max-[640px]:hidden",
                              st === "done" ? "bg-[#9BE8BA]" : "bg-[#ECEEF2]",
                            )}
                            aria-hidden="true"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {featuredJob.error && (
                  <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 font-mono text-[12px] break-words whitespace-pre-wrap text-[#B42318]">
                    {featuredJob.error}
                  </div>
                )}
              </section>
            )}

            {historyOpen && jobs.length > 0 && (
              <section className="border-b border-[#EAECEF] bg-[#FAFAFB]/60">
                <div className="grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]">
                  <span>任务类型</span>
                  <span>状态</span>
                  <span className="max-[640px]:hidden">变更结果</span>
                  <span className="text-right">完成时间</span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {(showAllHistory ? jobs : jobs.slice(0, 8)).map((job) => {
                    const canInspect = Boolean(
                      job.status === "failed" || job.error,
                    );
                    const isExpanded = expandedJobIds.has(job.id);
                    const stepLabel = localizeJobStep(
                      job.currentStep ?? job.message,
                      job.status,
                    );

                    if (!canInspect) {
                      return (
                        <div
                          key={job.id}
                          className="grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 bg-white px-6 py-2.5 text-[12.5px] hover:bg-[#F8FAFC] max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]"
                        >
                          <div className="truncate font-medium text-[#0F0F10]">
                            {formatJobTypeLabel(job.type)}
                          </div>
                          <div>
                            {job.status === "complete" ? (
                              <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#4B5563]">
                                <span
                                  className="size-1.5 rounded-full bg-[#00C352]"
                                  aria-hidden="true"
                                />
                                {localizeJobStatus(job.status)}
                              </span>
                            ) : (
                              <Badge variant="accent">
                                {localizeJobStatus(job.status)}
                              </Badge>
                            )}
                          </div>
                          <div className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#4B5563] max-[640px]:hidden">
                            {formatJobResultLabel(job)}
                          </div>
                          <div className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-[#6B7280]">
                            {formatRelativeTime(job.updatedAt)}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <Collapsible
                        key={job.id}
                        open={isExpanded}
                        onOpenChange={(next) => toggleJobExpanded(job.id, next)}
                        className="rounded-none border-0 bg-white"
                      >
                        <CollapsibleTrigger className="grid grid-cols-[1.4fr_110px_140px_120px] items-center gap-3 px-6 py-2.5 text-[12.5px] hover:bg-[#F8FAFC] max-[860px]:px-4 max-[640px]:grid-cols-[1fr_84px_88px]">
                          <div className="flex min-w-0 items-center gap-1.5 font-medium text-[#0F0F10]">
                            <ChevronRight
                              size={13}
                              className={cn(
                                "shrink-0 text-[#6B7280] transition-transform duration-150",
                                isExpanded && "rotate-90",
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              {formatJobTypeLabel(job.type)}
                            </span>
                          </div>
                          <div>
                            <Badge variant="destructive">
                              {localizeJobStatus(job.status)}
                            </Badge>
                          </div>
                          <div className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#4B5563] max-[640px]:hidden">
                            {formatJobResultLabel(job)}
                          </div>
                          <div className="whitespace-nowrap text-right font-mono text-[12px] tabular-nums text-[#6B7280]">
                            {formatRelativeTime(job.updatedAt)}
                          </div>
                        </CollapsibleTrigger>
                        <CollapsiblePanel className="border-t border-[#ECEEF2] bg-[#FAFAFB] px-6 py-3 max-[860px]:px-4">
                          <div className="flex flex-col gap-2 text-[12px]">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#4B5563]">
                              <span>
                                任务 ID：
                                <code className="font-mono text-[11.5px] text-[#0F0F10]">
                                  {job.id}
                                </code>
                              </span>
                              {stepLabel && <span>失败阶段：{stepLabel}</span>}
                            </div>
                            <div className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 font-mono text-[11.5px] break-words whitespace-pre-wrap text-[#B42318]">
                              {job.error || job.message || "未记录详细错误信息"}
                            </div>
                          </div>
                        </CollapsiblePanel>
                      </Collapsible>
                    );
                  })}
                </div>
                {jobs.length > 8 && (
                  <div className="border-t border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-center max-[860px]:px-4">
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => setShowAllHistory((prev) => !prev)}
                    >
                      {showAllHistory
                        ? "收起历史记录"
                        : `展开全部 ${jobs.length} 条记录`}
                    </Button>
                  </div>
                )}
              </section>
            )}

            <KbProposalQueue
              config={config}
              kbId={kb.id}
              canWritePages={canGovernFeedback}
              refreshSignal={proposalRefreshSignal}
              pageTitleMap={pageTitleMap}
              onNavigateWiki={(pagePath) => navigateToWiki(pagePath, false)}
              onOpenCountChange={handleOpenProposalCountChange}
              onProposalApplied={() => {
                void loadAll();
                setLintRefreshSignal((n) => n + 1);
                onKbUpdated();
                onBadgesChanged?.();
              }}
              onNotify={onNotify}
            />

            <KbLintHealth
              config={config}
              kbId={kb.id}
              canWritePages={canGovernFeedback}
              refreshSignal={lintRefreshSignal}
              pageTitleMap={pageTitleMap}
              onNavigateWiki={(pagePath) => navigateToWiki(pagePath, false)}
              onCreatePage={onCreatePageFromLint}
              onNotify={onNotify}
            />

            <KbFeedbackQueue
              config={config}
              kbId={kb.id}
              canGovern={canGovernFeedback}
              canCompile={canRunCompile}
              compileBusy={compilingMode !== null || activeJobs.length > 0}
              refreshSignal={feedbackRefreshSignal}
              pageTitleMap={pageTitleMap}
              highlightFeedbackId={highlightFeedbackId}
              onTriggerCompile={() => void handleCompile("incremental")}
              onNavigateWiki={(pagePath, openProvenance) =>
                navigateToWiki(pagePath, openProvenance)
              }
              onOpenCountChange={handleOpenFeedbackCountChange}
              onFaqCreated={() => setFaqRefreshSignal((n) => n + 1)}
              onNotify={onNotify}
            />

            <KbFaqManager
              config={config}
              kbId={kb.id}
              canWritePages={canGovernFeedback}
              refreshSignal={faqRefreshSignal}
              onNavigateWiki={(pagePath) => navigateToWiki(pagePath, false)}
              onNotify={onNotify}
            />

            {issues.length > 0 && (
              <section className="border-b border-[#F3E2B8] bg-[#FFFDF7]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F3E2B8]/70 bg-[#FFF7E6] px-6 py-2 text-[12px] font-medium text-[#9A4A00] max-[860px]:px-4">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle size={13} aria-hidden="true" />
                    来源变更提醒 ({issues.length})
                  </span>
                  {canRunCompile && (
                    <Button
                      variant="outline"
                      size="xs"
                      className="h-6 border-[#F3D18A] bg-white text-[#9A4A00] hover:bg-[#FFF7E6]"
                      disabled={compilingMode !== null || activeJobs.length > 0}
                      onClick={() => void handleCompile("incremental")}
                    >
                      <Play size={11} aria-hidden="true" />
                      增量重编修复
                    </Button>
                  )}
                </div>
                <div className="divide-y divide-[#F3E2B8]/60">
                  {issues.map((issue) => {
                    const docTitle =
                      pageTitleMap.get(normalizeWikiPath(issue.page)) ??
                      issue.page;
                    return (
                      <div
                        key={`${issue.page}:${issue.claimId}:${issue.kind}`}
                        className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5 max-[860px]:px-4"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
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
                              : "来源已变更"}
                          </Badge>
                          <span className="text-[13px] font-medium text-[#0F0F10]">
                            {docTitle}
                          </span>
                          {issue.resources.map((res) => {
                            const resolved = resolveSourceReference(
                              res,
                              sourceMap,
                            );
                            return (
                              <span
                                key={res}
                                className="rounded border border-[#EAECEF] bg-white px-1.5 py-0.5 text-[11.5px] text-[#4B5563]"
                              >
                                {resolved.name}
                                {resolved.detail ? ` · ${resolved.detail}` : ""}
                              </span>
                            );
                          })}
                        </div>

                        <Button
                          variant="outline"
                          size="xs"
                          className="bg-white"
                          onClick={() => navigateToWiki(issue.page, true)}
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                          去排查
                        </Button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            <section className="flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAECEF] bg-white px-6 py-3 max-[860px]:px-4">
                <div className="flex items-center gap-2.5">
                  <h2 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                    文档质量
                  </h2>
                  <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                    {pageHealthRows.length} 篇文档 · {totalClaimsCount} 条依据
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Select
                    items={healthFilterItems}
                    value={healthFilter}
                    onValueChange={(val) => {
                      if (
                        val === "all" ||
                        val === "drift" ||
                        val === "unverified" ||
                        val === "verified"
                      ) {
                        setHealthFilter(val);
                      }
                    }}
                  >
                    <SelectTrigger
                      aria-label="按状态筛选文档"
                      className="h-7 w-[136px] bg-white text-[12.5px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {healthFilterItems.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {canRunCompile && issues.length > 0 && (
                    <Button
                      size="xs"
                      disabled={compilingMode !== null || activeJobs.length > 0}
                      onClick={() => void handleCompile("incremental")}
                    >
                      <Play size={12} aria-hidden="true" />
                      增量重编修复
                    </Button>
                  )}
                </div>
              </div>

              {loading && claimsData === null && pages.length === 0 ? (
                <div className="divide-y divide-[#ECEEF2] px-6 max-[860px]:px-4">
                  {["c1", "c2", "c3"].map((id) => (
                    <div
                      key={id}
                      className="flex items-center justify-between gap-4 py-3.5"
                    >
                      <div className="flex flex-col gap-1.5">
                        <Skeleton className="h-4 w-44" />
                        <Skeleton className="h-3 w-28" />
                      </div>
                      <Skeleton className="h-4 w-20" />
                    </div>
                  ))}
                </div>
              ) : pageHealthRows.length === 0 ? (
                <div className="px-6 py-12 text-center text-[13px] text-[#6B7280]">
                  尚未生成知识文档。接入资料并执行编译后，此处将展示每篇文档的引用依据与确认状态。
                </div>
              ) : filteredHealthRows.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-[13px] text-[#6B7280]">
                  <span>当前筛选条件下暂无文档。</span>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => setHealthFilter("all")}
                  >
                    查看全部 {pageHealthRows.length} 篇文档
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader className="bg-[#FAFAFB]">
                    <TableRow className="border-[#EAECEF] hover:bg-[#FAFAFB]">
                      <TableHead className="pl-6">文档</TableHead>
                      <TableHead className="w-[104px] whitespace-nowrap">
                        引用依据
                      </TableHead>
                      <TableHead className="w-[104px] whitespace-nowrap">
                        关联资料
                      </TableHead>
                      <TableHead className="w-[148px] whitespace-nowrap">
                        状态
                      </TableHead>
                      <TableHead className="w-[96px] pr-6 text-right whitespace-nowrap">
                        操作
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredHealthRows.map((row) => (
                      <TableRow
                        key={row.path}
                        tabIndex={0}
                        onClick={() => navigateToWiki(row.path, true)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            navigateToWiki(row.path, true);
                          }
                        }}
                        className="cursor-pointer border-[#ECEEF2] outline-none hover:bg-[#F8FAFC] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]"
                      >
                        <TableCell className="pl-6">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <FileText
                              size={14}
                              className="shrink-0 text-[#9CA3AF]"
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
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-[12.5px] tabular-nums text-[#0F0F10]">
                          {row.claimCount > 0 ? `${row.claimCount} 条` : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-[12.5px] tabular-nums text-[#4B5563]">
                          {row.sourceCount > 0 ? `${row.sourceCount} 份` : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {row.issueCount > 0 ? (
                            <Badge variant="warning">
                              来源已变更 ({row.issueCount})
                            </Badge>
                          ) : row.verified ? (
                            <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] text-[#4B5563]">
                              <span
                                className="size-1.5 rounded-full bg-[#00C352]"
                                aria-hidden="true"
                              />
                              已确认
                            </span>
                          ) : (
                            <Badge variant="warning">待确认</Badge>
                          )}
                        </TableCell>
                        <TableCell
                          className="pr-6 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {row.issueCount > 0 ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-7 px-2 font-medium text-[#9A4A00] hover:bg-[#FFF7E6]"
                              onClick={() => navigateToWiki(row.path, true)}
                            >
                              去排查
                              <ArrowRight size={12} aria-hidden="true" />
                            </Button>
                          ) : row.verified ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-7 px-2 text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
                              onClick={() => navigateToWiki(row.path, true)}
                            >
                              查看
                              <ArrowRight size={12} aria-hidden="true" />
                            </Button>
                          ) : (
                            <Button
                              variant="ghost"
                              size="xs"
                              className="h-7 px-2 text-[#4B5563] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
                              onClick={() => navigateToWiki(row.path, true)}
                            >
                              去确认
                              <ArrowRight size={12} aria-hidden="true" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </section>
          </div>
        </ScrollArea>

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
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="关闭高级编译弹窗"
                    className="text-[#6B7280] hover:text-[#0F0F10]"
                  />
                }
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

              <div className="flex items-center justify-between gap-3 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2.5">
                <span className="text-[12.5px] font-medium text-[#0F0F10]">
                  强制重编（覆盖已确认或未变更的文档）
                </span>
                <Switch
                  size="sm"
                  aria-label="强制重编"
                  checked={compileForce}
                  onCheckedChange={setCompileForce}
                />
              </div>

              <div className="mt-1 flex justify-end gap-2">
                <DialogClose render={<Button variant="ghost" size="sm" />}>
                  取消
                </DialogClose>
                <Button
                  type="submit"
                  size="sm"
                  disabled={compilingMode !== null || activeJobs.length > 0}
                >
                  <Play size={12} aria-hidden="true" />
                  {compilingMode !== null ? "排队中..." : "启动编译"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <KbFactSweepDialog
          open={factSweepOpen}
          onOpenChange={setFactSweepOpen}
          config={config}
          kbId={kb.id}
          pages={pages}
          onProposalsCreated={() => {
            setProposalRefreshSignal((n) => n + 1);
            setLintRefreshSignal((n) => n + 1);
            onBadgesChanged?.();
          }}
          onNotify={onNotify}
        />
      </PageShell>
    );
  }

  const isEmptyKb = !loading && sources.length === 0 && externalConnCount === 0;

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
            void handleFileUpload(e.dataTransfer.files, !isEmptyKb);
          }
        }}
      >
        <PageHeader
          icon={<Database size={16} />}
          title="资料接入"
          count={sources.length}
          meta={
            !canWriteSource && !canManageSync ? (
              <Badge variant="secondary">只读视图</Badge>
            ) : undefined
          }
          actions={
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="刷新资料与同步通道"
                onClick={() => {
                  void loadAll();
                  setSyncRefreshSignal((n) => n + 1);
                }}
                disabled={loading}
              >
                <RefreshCw
                  size={14}
                  className={loading ? "animate-spin" : ""}
                  aria-hidden="true"
                />
              </Button>
              {canManageSync && !isEmptyKb && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openSyncWizard(null)}
                >
                  <Plug size={13} aria-hidden="true" />
                  连接外部平台
                </Button>
              )}
              {canWriteSource && !isEmptyKb && (
                <Button size="sm" onClick={() => setAddDialogOpen(true)}>
                  <Plus size={14} aria-hidden="true" />
                  添加资料
                </Button>
              )}
            </>
          }
        />

        {activeJobs.length > 0 ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#D6E6FF] bg-[#F0F6FF] px-6 py-2 text-[12.5px] max-[860px]:px-4">
            <div className="flex items-center gap-2 text-[#1B5FD6]">
              <Loader2
                size={13}
                className="shrink-0 animate-spin"
                aria-hidden="true"
              />
              <span className="font-medium">
                编译进行中（{localizeJobStatus(activeJobs[0].status)} ·{" "}
                {Math.round(activeJobs[0].progress)}%）
              </span>
            </div>
            <Button
              variant="ghost"
              size="xs"
              className="h-6 px-2 text-[#1B5FD6] hover:bg-[#DCEBFF]"
              onClick={navigateToQuality}
            >
              查看进度
              <ArrowRight size={12} aria-hidden="true" />
            </Button>
          </div>
        ) : pendingCompileInfo.needed ? (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#F3E2B8] bg-[#FFFDF5] px-6 py-2 text-[12.5px] max-[860px]:px-4">
            <div className="flex items-center gap-2 text-[#7A3E00]">
              <span
                className="size-1.5 shrink-0 rounded-full bg-[#F59E0B]"
                aria-hidden="true"
              />
              <span>
                {pendingCompileInfo.uncompiledKb
                  ? `已有 ${sourceStats.readyCount} 份就绪资料尚未编译生成知识文档`
                  : `有 ${pendingCompileInfo.newerCount} 份新接入或已更新资料尚未编译`}
              </span>
            </div>
            {canRunCompile ? (
              <Button
                variant="outline"
                size="xs"
                className="h-6 border-[#F3D18A] bg-white text-[#7A3E00] hover:bg-[#FFF7E6]"
                disabled={compilingMode !== null}
                onClick={() => void handleCompile("incremental")}
              >
                {compilingMode === "incremental" ? (
                  <Loader2
                    size={11}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Play size={11} aria-hidden="true" />
                )}
                立即增量编译
                <ArrowRight size={11} aria-hidden="true" />
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                className="h-6 px-2 text-[#7A3E00] hover:bg-[#FFF7E6]"
                onClick={navigateToQuality}
              >
                查看更新与质量
                <ArrowRight size={12} aria-hidden="true" />
              </Button>
            )}
          </div>
        ) : null}

        <ScrollArea className="min-h-0 flex-1 bg-white">
          <Suspense fallback={null}>
            <ExternalSyncPanel
              config={config}
              kb={kb}
              embedded
              focusSync={effectiveFocusSync}
              emptySources={sources.length === 0}
              canManageSync={canManageSync}
              refreshSignal={syncRefreshSignal}
              openWizardSignal={syncWizardSignal}
              openWizardPluginId={syncWizardPluginId}
              onConnectionsCountChange={handleExternalCountChange}
              onPluginsLoaded={setLoadedPlugins}
              onNavigateQuality={navigateToQuality}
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

          {loading && sources.length === 0 ? (
            <div className="divide-y divide-[#ECEEF2] px-6">
              {["sk1", "sk2", "sk3", "sk4", "sk5"].map((id) => (
                <div
                  key={id}
                  className="flex h-[56px] items-center justify-between gap-4"
                >
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-4 rounded" />
                    <Skeleton className="h-6 w-9 rounded-md" />
                    <div className="flex flex-col gap-1.5">
                      <Skeleton className="h-3.5 w-48" />
                      <Skeleton className="h-3 w-32" />
                    </div>
                  </div>
                  <div className="flex items-center gap-6">
                    <Skeleton className="h-3.5 w-16" />
                    <Skeleton className="h-3.5 w-20" />
                    <Skeleton className="h-3.5 w-14" />
                  </div>
                </div>
              ))}
            </div>
          ) : isEmptyKb ? (
            canWriteSource || canManageSync ? (
              <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-6 py-10 max-[860px]:px-4">
                {canWriteSource ? (
                  renderUploadDropZone(true)
                ) : (
                  <div className="rounded-xl border border-dashed border-[#EAECEF] bg-[#FAFAFB] px-6 py-9 text-center text-[13px] text-[#6B7280]">
                    当前账号无上传本地资料权限。
                  </div>
                )}

                <div className="flex items-center gap-3">
                  <div
                    className="h-px flex-1 bg-[#EAECEF]"
                    aria-hidden="true"
                  />
                  <span className="shrink-0 text-[12px] text-[#6B7280]">
                    或连接外部平台自动同步
                  </span>
                  <div
                    className="h-px flex-1 bg-[#EAECEF]"
                    aria-hidden="true"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
                  {onboardingPlatforms.map((platform) => (
                    <button
                      key={platform.id}
                      type="button"
                      disabled={!canManageSync}
                      onClick={() => openSyncWizard(platform.id)}
                      className={cn(
                        "flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                        effectiveFocusSync
                          ? "border-[#B8D4FF] bg-[#F8FBFF] hover:border-[#3782FF]/60 hover:bg-[#F0F6FF]"
                          : "border-[#EAECEF] bg-white hover:border-[#C7D2E2] hover:bg-[#FAFAFB]",
                      )}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PlatformBrandEmblem
                          pluginId={platform.id}
                          category={platform.category}
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[#0F0F10]">
                            {platform.title}
                          </div>
                          <div className="text-[12px] whitespace-nowrap text-[#6B7280]">
                            {platform.subtitle}
                          </div>
                        </div>
                      </div>
                      <ArrowRight
                        size={13}
                        className="shrink-0 text-[#9CA3AF]"
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="py-14 text-center text-[13px] text-[#6B7280]">
                当前知识库暂无原始资料（只读权限）。
              </div>
            )
          ) : (
            <>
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
                        disabled={batchSyncing || batchDeleting}
                        onClick={() => void handleBatchSync()}
                      >
                        <RefreshCw
                          size={12}
                          className={batchSyncing ? "animate-spin" : ""}
                          aria-hidden="true"
                        />
                        {batchSyncing ? "同步中..." : "批量重新同步"}
                      </Button>
                      <Button
                        variant="outline"
                        size="xs"
                        className="h-7 border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
                        disabled={batchDeleting || batchSyncing}
                        onClick={() => setBatchDeleteOpen(true)}
                      >
                        {batchDeleting ? (
                          <Loader2
                            size={12}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Trash2 size={12} aria-hidden="true" />
                        )}
                        {batchDeleting ? "移除中..." : "批量移除"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-7 px-2 text-[#6B7280]"
                        disabled={batchDeleting}
                        onClick={() => setSelectedSourceIds(new Set())}
                      >
                        取消选择
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2.5 whitespace-nowrap font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                      {sources.length > 0 && (
                        <>
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className={cn(
                                "size-1.5 rounded-full",
                                sourceStats.readyCount === sources.length
                                  ? "bg-[#00C352]"
                                  : "bg-[#F59E0B]",
                              )}
                              aria-hidden="true"
                            />
                            {sourceStats.readyCount}/{sources.length} 已就绪
                          </span>
                          {sourceStats.totalChars > 0 && (
                            <span className="max-[1080px]:hidden">
                              · {formatCompactCharCount(sourceStats.totalChars)}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  )
                }
              />

              {sources.length === 0 ? (
                <div className="mx-auto flex max-w-xl flex-col items-center gap-3 px-6 py-12 text-center">
                  <div className="text-[13.5px] font-medium text-[#0F0F10]">
                    尚未拉取或上传资料
                  </div>
                  <p className="m-0 text-[12.5px] text-[#6B7280]">
                    点击上方同步通道的「立即同步」拉取外部资料，或直接拖拽、添加本地文档。
                  </p>
                  {canWriteSource && (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => setAddDialogOpen(true)}
                    >
                      <Plus size={12} aria-hidden="true" />
                      添加本地资料
                    </Button>
                  )}
                </div>
              ) : filteredSources.length === 0 ? (
                <div className="flex flex-col items-center gap-2.5 py-14 text-center text-[13px] text-[#6B7280]">
                  <span>未找到匹配的原始资料。</span>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setSourceQuery("");
                      setChannelFilter("all");
                    }}
                  >
                    重置筛选
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader className="bg-[#FAFAFB]">
                    <TableRow className="border-[#EAECEF] hover:bg-[#FAFAFB]">
                      <TableHead className="w-[44px] pl-6">
                        {canWriteSource && (
                          <Checkbox
                            aria-label="全选当前筛选资料"
                            checked={allFilteredSelected}
                            onCheckedChange={(checked) =>
                              toggleSelectAllFiltered(Boolean(checked))
                            }
                          />
                        )}
                      </TableHead>
                      <TableHead>资料名称</TableHead>
                      <TableHead className="w-[104px] whitespace-nowrap">
                        来源渠道
                      </TableHead>
                      <TableHead className="w-[164px] min-w-[156px] whitespace-nowrap">
                        原文规模
                      </TableHead>
                      <TableHead className="w-[96px] whitespace-nowrap">
                        解析状态
                      </TableHead>
                      <TableHead className="w-[112px] whitespace-nowrap">
                        最近更新
                      </TableHead>
                      <TableHead className="w-[56px] pr-6 text-right whitespace-nowrap">
                        操作
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredSources.map((src) => {
                      const formatMeta = getSourceFormatMeta(src);
                      const subtitle = formatSourceSubtitle(src);
                      const chunkCount = getNumericMeta(src, "chunkCount");
                      const charCount = getNumericMeta(src, "char_count");
                      const isChecked = selectedSourceIds.has(src.id);
                      return (
                        <TableRow
                          key={src.id}
                          tabIndex={0}
                          onClick={() => openChunkDrawer(src)}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openChunkDrawer(src);
                            }
                          }}
                          className={cn(
                            "group h-[56px] cursor-pointer border-[#ECEEF2] outline-none focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]",
                            isChecked
                              ? "bg-[#E6F0FF]/35 hover:bg-[#E6F0FF]/50"
                              : "hover:bg-[#F8FAFC]",
                          )}
                        >
                          <TableCell
                            className="pl-6"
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
                          </TableCell>

                          <TableCell className="max-w-[380px]">
                            <div className="flex min-w-0 items-center gap-3">
                              <span
                                className={cn(
                                  "flex h-5 w-8 shrink-0 items-center justify-center rounded font-mono text-[10px] font-semibold",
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
                                  <div className="truncate text-[11.5px] text-[#B42318]">
                                    {src.error}
                                  </div>
                                )}
                              </div>
                            </div>
                          </TableCell>

                          <TableCell className="whitespace-nowrap text-[12px] text-[#6B7280]">
                            {localizeSourceType(
                              getSourceConnectorProvider(src) || src.type,
                            )}
                          </TableCell>

                          <TableCell className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#4B5563]">
                            {charCount > 0 && chunkCount > 0 ? (
                              <span>
                                <strong className="font-medium text-[#0F0F10]">
                                  {formatCompactCharCount(charCount)}
                                </strong>
                                {" · "}
                                {chunkCount} 段
                              </span>
                            ) : charCount > 0 ? (
                              <strong className="font-medium text-[#0F0F10]">
                                {formatCompactCharCount(charCount)}
                              </strong>
                            ) : chunkCount > 0 ? (
                              <span>{chunkCount} 段</span>
                            ) : (
                              <span className="text-[#9CA3AF]">—</span>
                            )}
                          </TableCell>

                          <TableCell className="whitespace-nowrap">
                            <span
                              className={cn(
                                "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px]",
                                src.status === "ready"
                                  ? "text-[#4B5563]"
                                  : src.status === "error"
                                    ? "font-medium text-[#B42318]"
                                    : "font-medium text-[#9A4A00]",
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
                          </TableCell>

                          <TableCell className="whitespace-nowrap font-mono text-[12px] tabular-nums text-[#6B7280]">
                            {formatRelativeTime(
                              src.lastSyncedAt ?? src.updatedAt,
                            )}
                          </TableCell>

                          <TableCell
                            className="pr-6 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex justify-end">
                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  aria-label={`更多操作 ${src.name}`}
                                  className="text-[#9CA3AF] transition-colors hover:text-[#0F0F10] data-open:text-[#0F0F10]"
                                >
                                  <MoreHorizontal
                                    size={15}
                                    aria-hidden="true"
                                  />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent>
                                  <DropdownMenuItem
                                    onSelect={() => openChunkDrawer(src)}
                                  >
                                    <FileSearch size={13} aria-hidden="true" />
                                    查看原文
                                  </DropdownMenuItem>
                                  {canWriteSource && (
                                    <>
                                      <DropdownMenuItem
                                        disabled={syncingId === src.id}
                                        onSelect={() =>
                                          void handleSyncSource(src)
                                        }
                                      >
                                        <RefreshCw
                                          size={13}
                                          className={
                                            syncingId === src.id
                                              ? "animate-spin"
                                              : ""
                                          }
                                          aria-hidden="true"
                                        />
                                        重新同步
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem
                                        destructive
                                        onSelect={() =>
                                          setPendingDeleteSource(src)
                                        }
                                      >
                                        <Trash2 size={13} aria-hidden="true" />
                                        移除资料
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                </DropdownMenuContent>
                              </DropdownMenu>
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
        </ScrollArea>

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

      <Dialog open={addDialogOpen} onOpenChange={handleAddDialogOpenChange}>
        <DialogBackdrop />
        <DialogContent className="max-w-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>添加资料到「{kb.name}」</DialogTitle>
              <DialogDescription>
                支持本地文档上传、粘贴 Markdown 或抓取公开网页。
              </DialogDescription>
            </div>
            <DialogClose
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭添加资料弹窗"
                  className="text-[#6B7280] hover:text-[#0F0F10]"
                />
              }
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
            renderUploadDropZone(false)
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
                <DialogClose render={<Button variant="ghost" size="sm" />}>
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
                <DialogClose render={<Button variant="ghost" size="sm" />}>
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
            将从「{kb.name}」中永久移除该原始资料及其全部解析原文。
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
            份原始资料及其全部解析原文，该操作不可恢复。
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
