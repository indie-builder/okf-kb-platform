import {
  Activity,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Database,
  Download,
  FileText,
  FolderKanban,
  KeyRound,
  Layers,
  Loader2,
  Menu,
  MessageSquareText,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plug,
  Plus,
  ScrollText,
  Search,
  Settings,
  Shield,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createKb,
  createWorkspace,
  exportOkf,
  getClaims,
  getHealthReady,
  listJobs,
  listKbs,
  listPages,
  listSources,
  listSyncConnections,
  listWorkspaces,
  triggerCompile,
} from "@/api";
import { ConnectionPopover } from "@/components/ConnectionPopover";
import { Button } from "@/components/ui/button";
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
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { notifyToast, Toaster } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  type AppRoute,
  buildAppUrl,
  type GovernanceSubView,
  type KbSubView,
  parseAppRoute,
} from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  DataSource,
  HealthReadyResponse,
  KbClaimsResponse,
  KnowledgeBase,
  KnowledgeBaseMode,
  OkfPageSummary,
  SyncConnectionListResponse,
  Workspace,
} from "@/types";
import { CrossKbChatView } from "@/views/CrossKbChatView";
import { KnowledgeBaseDetailView } from "@/views/KnowledgeBaseDetailView";
import { KnowledgeBaseListView } from "@/views/KnowledgeBaseListView";
import { ProjectGovernanceView } from "@/views/ProjectGovernanceView";
import { SystemMonitorView } from "@/views/SystemMonitorView";

const STORAGE_CONFIG_KEY = "okf_kb_api_config_v1";
const STORAGE_WS_KEY = "okf_kb_active_workspace_v1";
const STORAGE_SIDEBAR_KEY = "okf_kb_sidebar_collapsed_v1";

const KB_MODE_ITEMS = [
  { value: "hybrid", label: "混合库" },
  { value: "docs", label: "文档库" },
  { value: "code", label: "代码库" },
];

const KB_LANGUAGE_ITEMS = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

const PROJECT_PRESETS = ["支付核心研发", "产品文档中心", "基础架构平台"];

const KB_SCENE_PRESETS: Array<{
  label: string;
  mode: KnowledgeBaseMode;
  suggestedName: string;
}> = [
  {
    label: "研发架构与源码",
    mode: "hybrid",
    suggestedName: "研发架构与源码库",
  },
  { label: "产品与业务文档", mode: "docs", suggestedName: "产品与业务文档库" },
  { label: "核心代码仓库", mode: "code", suggestedName: "核心代码知识库" },
];

const KB_MODE_LABELS: Record<KnowledgeBaseMode, string> = {
  hybrid: "混合库",
  docs: "文档库",
  code: "代码库",
};

const ACTIVE_JOB_STATUSES = new Set<CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

interface ActiveKbMeta {
  pageCount: number;
  sourceCount: number;
  syncCount: number;
  driftCount: number;
  hasActiveJob: boolean;
}

const EMPTY_KB_META: ActiveKbMeta = {
  pageCount: 0,
  sourceCount: 0,
  syncCount: 0,
  driftCount: 0,
  hasActiveJob: false,
};

function BrandEmblem() {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <rect
        width="32"
        height="32"
        rx="8"
        fill="#161617"
        stroke="#303032"
        strokeWidth="1.2"
      />
      <rect x="6.5" y="7.5" width="7.5" height="17" rx="2.5" fill="#3782FF" />
      <circle cx="21" cy="11.5" r="3.5" fill="#FFFFFF" />
      <circle cx="21" cy="20.5" r="3.5" fill="#00C352" />
      <path
        d="M14 11.5H17.5M14 20.5H17.5"
        stroke="#3E3E3F"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SidebarKbModeIcon({ mode }: { mode: KnowledgeBaseMode }) {
  if (mode === "docs") {
    return (
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#00C352]/15 text-[#00C352]">
        <FileText size={15} aria-hidden="true" />
      </span>
    );
  }
  if (mode === "code") {
    return (
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#3782FF]/15 text-[#3782FF]">
        <Code2 size={15} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#3782FF]/15 text-[#3782FF]">
      <Layers size={15} aria-hidden="true" />
    </span>
  );
}

function loadInitialConfig(): ApiConfig {
  const fallback: ApiConfig = {
    apiKey: "okf_dev_local_key",
    serverUrl: "",
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ApiConfig>;
    return {
      apiKey:
        typeof parsed.apiKey === "string" ? parsed.apiKey : fallback.apiKey,
      serverUrl: typeof parsed.serverUrl === "string" ? parsed.serverUrl : "",
    };
  } catch {
    return fallback;
  }
}

function loadInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
}

export function App() {
  const [config, setConfig] = useState<ApiConfig>(() => loadInitialConfig());
  const [health, setHealth] = useState<HealthReadyResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [route, setRoute] = useState<AppRoute>(() =>
    parseAppRoute(
      window.location.pathname,
      window.location.search,
      window.localStorage.getItem(STORAGE_WS_KEY) ?? "ws-default",
    ),
  );

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [overviewTick, setOverviewTick] = useState(0);

  const [kbMeta, setKbMeta] = useState<ActiveKbMeta>(EMPTY_KB_META);
  const [kbBadgeTick, setKbBadgeTick] = useState(0);
  const [compilingActiveKb, setCompilingActiveKb] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    loadInitialSidebarCollapsed(),
  );
  const [immersiveReader, setImmersiveReader] = useState(false);

  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [showProjectDesc, setShowProjectDesc] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);

  const [createKbOpen, setCreateKbOpen] = useState(false);
  const [newKbName, setNewKbName] = useState("");
  const [newKbMode, setNewKbMode] = useState<KnowledgeBaseMode>("hybrid");
  const [newKbLang, setNewKbLang] = useState("zh-CN");
  const [newKbDesc, setNewKbDesc] = useState("");
  const [showKbDesc, setShowKbDesc] = useState(false);
  const [creatingKb, setCreatingKb] = useState(false);

  const navigate = useCallback((next: AppRoute, replace = false) => {
    const nextUrl = buildAppUrl(next);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      if (replace) {
        window.history.replaceState(null, "", nextUrl);
      } else {
        window.history.pushState(null, "", nextUrl);
      }
    }
    if (next.section !== "kb" || next.kbView !== "wiki") {
      setImmersiveReader(false);
    }
    setRoute(next);
  }, []);

  useEffect(() => {
    const canonical = buildAppUrl(route);
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== canonical) {
      window.history.replaceState(null, "", canonical);
    }
  }, [route]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(
        parseAppRoute(
          window.location.pathname,
          window.location.search,
          window.localStorage.getItem(STORAGE_WS_KEY) ?? "ws-default",
        ),
      );
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_SIDEBAR_KEY,
        sidebarCollapsed ? "1" : "0",
      );
    } catch {
      return;
    }
  }, [sidebarCollapsed]);

  const notify = useCallback(
    (message: string, tone: "info" | "success" | "error" = "info") => {
      notifyToast(message, tone);
    },
    [],
  );

  const runHealthCheck = useCallback(async () => {
    setCheckingHealth(true);
    try {
      const res = await getHealthReady(config);
      setHealth(res);
      setHealthError(null);
    } catch (err) {
      setHealth(null);
      setHealthError(err instanceof Error ? err.message : "服务连接失败");
    } finally {
      setCheckingHealth(false);
    }
  }, [config]);

  const reloadWorkspaces = useCallback(async () => {
    try {
      const list = await listWorkspaces(config);
      setWorkspaces(list);
      if (list.length > 0 && !list.some((w) => w.id === route.wsId)) {
        const fallback = list.find((w) => w.id === "ws-default") ?? list[0];
        navigate({ section: "kbs", wsId: fallback.id }, true);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "加载项目列表失败", "error");
    }
  }, [config, notify, route.wsId, navigate]);

  const reloadKbs = useCallback(async () => {
    if (!route.wsId) {
      setKbs([]);
      return;
    }
    try {
      const list = await listKbs(config, route.wsId);
      setKbs(list);
      setOverviewTick((n) => n + 1);
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "加载知识库列表失败",
        "error",
      );
    }
  }, [config, route.wsId, notify]);

  const activeKbId = route.section === "kb" ? route.kbId : null;

  useEffect(() => {
    if (!activeKbId) {
      setKbMeta(EMPTY_KB_META);
      return;
    }
    let cancelled = false;
    const loadKbMeta = async () => {
      const [pages, sources, syncRes, claims, jobs] = await Promise.all([
        listPages(config, activeKbId).catch((): OkfPageSummary[] => []),
        listSources(config, activeKbId).catch((): DataSource[] => []),
        listSyncConnections(config, activeKbId, { page: 1, pageSize: 1 }).catch(
          (): SyncConnectionListResponse => ({ connections: [] }),
        ),
        getClaims(config, activeKbId).catch((): KbClaimsResponse => ({
          pages: {},
          issues: [],
        })),
        listJobs(config, activeKbId).catch((): CompileJob[] => []),
      ]);
      if (cancelled) return;
      setKbMeta({
        pageCount: pages.length,
        sourceCount: sources.length,
        syncCount: syncRes.pagination?.total ?? syncRes.connections.length,
        driftCount: claims.issues?.length ?? 0,
        hasActiveJob: jobs.some((j) => ACTIVE_JOB_STATUSES.has(j.status)),
      });
    };
    void loadKbMeta();
    return () => {
      cancelled = true;
    };
  }, [activeKbId, config, kbBadgeTick]);

  useEffect(() => {
    void runHealthCheck();
    void reloadWorkspaces();
  }, [runHealthCheck, reloadWorkspaces]);

  useEffect(() => {
    if (route.wsId) {
      window.localStorage.setItem(STORAGE_WS_KEY, route.wsId);
      void reloadKbs();
    }
  }, [route.wsId, reloadKbs]);

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === route.wsId) ?? workspaces[0] ?? null,
    [workspaces, route.wsId],
  );

  const workspaceItems = useMemo(
    () =>
      workspaces.length > 0
        ? workspaces.map((ws) => ({ value: ws.id, label: ws.name }))
        : [{ value: route.wsId || "ws-default", label: "默认项目" }],
    [workspaces, route.wsId],
  );

  const activeDetailKb = useMemo(() => {
    if (route.section !== "kb") return null;
    return kbs.find((k) => k.id === route.kbId) ?? null;
  }, [route, kbs]);

  const refreshKbBadges = useCallback(() => {
    setKbBadgeTick((n) => n + 1);
  }, []);

  const handleCompileActiveKb = async () => {
    if (!activeDetailKb) return;
    setCompilingActiveKb(true);
    try {
      await triggerCompile(config, activeDetailKb.id, {
        mode: "incremental",
        language: activeDetailKb.language,
      });
      refreshKbBadges();
      notify(`已触发「${activeDetailKb.name}」OKF v0.3 编译任务`, "success");
      navigate({
        section: "kb",
        wsId: route.wsId,
        kbId: activeDetailKb.id,
        kbView: "jobs",
      });
      setSidebarOpen(false);
    } catch (err) {
      notify(err instanceof Error ? err.message : "触发编译失败", "error");
    } finally {
      setCompilingActiveKb(false);
    }
  };

  const handleExportActiveKb = async () => {
    if (!activeDetailKb) return;
    try {
      const bundle = await exportOkf(config, activeDetailKb.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeDetailKb.slug || activeDetailKb.id}-okf-v${bundle.okfVersion}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(`已导出 ${bundle.files.length} 个 OKF v0.3 文件`, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "导出 OKF 包失败", "error");
    }
  };

  const handleSaveConfig = (next: ApiConfig) => {
    setConfig(next);
    window.localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(next));
    notify("已更新 API 连接配置", "success");
  };

  const handleCreateProject = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newProjectName.trim()) return;
    setCreatingProject(true);
    try {
      const ws = await createWorkspace(config, {
        name: newProjectName.trim(),
        description: newProjectDesc.trim() || undefined,
      });
      setNewProjectName("");
      setNewProjectDesc("");
      setShowProjectDesc(false);
      setCreateProjectOpen(false);
      await reloadWorkspaces();
      navigate({ section: "kbs", wsId: ws.id });
      notify(`已新建项目「${ws.name}」`, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "新建项目失败", "error");
    } finally {
      setCreatingProject(false);
    }
  };

  const handleCreateKb = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !newKbName.trim()) return;
    setCreatingKb(true);
    try {
      const created = await createKb(config, activeWorkspace.id, {
        name: newKbName.trim(),
        mode: newKbMode,
        language: newKbLang.trim() || "zh-CN",
        description: newKbDesc.trim() || undefined,
      });
      setNewKbName("");
      setNewKbDesc("");
      setShowKbDesc(false);
      setCreateKbOpen(false);
      await reloadKbs();
      navigate({
        section: "kb",
        wsId: activeWorkspace.id,
        kbId: created.id,
        kbView: "sources",
      });
      notify(`已创建知识库「${created.name}」`, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "创建知识库失败", "error");
    } finally {
      setCreatingKb(false);
    }
  };

  const switchWorkspace = (wsId: string) => {
    navigate({ section: "kbs", wsId });
    setSidebarOpen(false);
  };

  const openKbPageFromAnywhere = (
    kbId: string,
    page: string,
    section?: string,
  ) => {
    navigate({
      section: "kb",
      wsId: route.wsId,
      kbId,
      kbView: "wiki",
      page,
      pageSection: section,
    });
  };

  const navigateKbView = (kbView: KbSubView) => {
    if (route.section !== "kb") return;
    navigate({
      section: "kb",
      wsId: route.wsId,
      kbId: route.kbId,
      kbView,
      page: kbView === "wiki" ? route.page : undefined,
      pageSection: kbView === "wiki" ? route.pageSection : undefined,
    });
    setSidebarOpen(false);
  };

  const navigateGovView = (govView: GovernanceSubView) => {
    navigate({
      section: "governance",
      wsId: route.wsId,
      govView,
    });
    setSidebarOpen(false);
  };

  const primaryNavGroups: Array<{
    label: string;
    items: Array<{
      key: "kbs" | "chat" | "governance" | "system";
      label: string;
      icon: React.ReactNode;
      active: boolean;
      drillDown?: boolean;
      onClick: () => void;
    }>;
  }> = [
    {
      label: "工作台",
      items: [
        {
          key: "kbs",
          label: "知识库体系",
          icon: <FolderKanban size={17} aria-hidden="true" />,
          active: route.section === "kbs",
          onClick: () => {
            navigate({ section: "kbs", wsId: route.wsId });
            setSidebarOpen(false);
          },
        },
        {
          key: "chat",
          label: "跨库智能问答",
          icon: <MessageSquareText size={17} aria-hidden="true" />,
          active: route.section === "chat",
          onClick: () => {
            navigate({ section: "chat", wsId: route.wsId });
            setSidebarOpen(false);
          },
        },
      ],
    },
    {
      label: "管理与治理",
      items: [
        {
          key: "governance",
          label: "项目治理",
          icon: <Shield size={17} aria-hidden="true" />,
          active: route.section === "governance",
          drillDown: true,
          onClick: () => navigateGovView("members"),
        },
        {
          key: "system",
          label: "系统与监控",
          icon: <Activity size={17} aria-hidden="true" />,
          active: route.section === "system",
          onClick: () => {
            navigate({ section: "system", wsId: route.wsId });
            setSidebarOpen(false);
          },
        },
      ],
    },
  ];

  const kbNavGroups: Array<{
    label: string;
    items: Array<{
      key: KbSubView;
      label: string;
      icon: React.ReactNode;
      badge?: React.ReactNode;
      dotTone?: "blue" | "amber";
    }>;
  }> = [
    {
      label: "知识内容",
      items: [
        {
          key: "wiki",
          label: "OKF 知识文档",
          icon: <BookOpen size={16} aria-hidden="true" />,
        },
        {
          key: "graph",
          label: "知识图谱",
          icon: <Network size={16} aria-hidden="true" />,
        },
      ],
    },
    {
      label: "采集与维护",
      items: [
        {
          key: "sources",
          label: "资料库",
          icon: <Database size={16} aria-hidden="true" />,
          badge:
            kbMeta.sourceCount > 0 ? (
              <span className="ml-auto rounded-md bg-white/8 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white/65">
                {kbMeta.sourceCount}
              </span>
            ) : undefined,
        },
        {
          key: "sync",
          label: "外部平台同步",
          icon: <Plug size={16} aria-hidden="true" />,
          badge:
            kbMeta.syncCount > 0 ? (
              <span className="ml-auto rounded-md bg-white/8 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white/65">
                {kbMeta.syncCount}
              </span>
            ) : undefined,
        },
        {
          key: "jobs",
          label: "编译与漂移监控",
          icon: <Activity size={16} aria-hidden="true" />,
          dotTone: kbMeta.hasActiveJob
            ? "blue"
            : kbMeta.driftCount > 0
              ? "amber"
              : undefined,
          badge: kbMeta.hasActiveJob ? (
            <Loader2
              size={12}
              className="ml-auto animate-spin text-[#3782FF]"
              aria-hidden="true"
            />
          ) : kbMeta.driftCount > 0 ? (
            <span className="ml-auto rounded-md bg-[#F59E0B]/20 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[#F59E0B]">
              {kbMeta.driftCount}
            </span>
          ) : undefined,
        },
      ],
    },
    {
      label: "调优与配置",
      items: [
        {
          key: "search",
          label: "检索实验室",
          icon: <Search size={16} aria-hidden="true" />,
        },
        {
          key: "settings",
          label: "知识库设置",
          icon: <Settings size={16} aria-hidden="true" />,
        },
      ],
    },
  ];

  const govNavGroups: Array<{
    label: string;
    items: Array<{
      key: GovernanceSubView;
      label: string;
      icon: React.ReactNode;
    }>;
  }> = [
    {
      label: "访问控制",
      items: [
        {
          key: "members",
          label: "成员与权限 (RBAC)",
          icon: <Users size={16} aria-hidden="true" />,
        },
        {
          key: "api-keys",
          label: "API 密钥",
          icon: <KeyRound size={16} aria-hidden="true" />,
        },
      ],
    },
    {
      label: "开放接入",
      items: [
        {
          key: "integrations",
          label: "MCP 与 CLI 接入",
          icon: <Workflow size={16} aria-hidden="true" />,
        },
      ],
    },
    {
      label: "安全合规",
      items: [
        {
          key: "audit",
          label: "审计日志",
          icon: <ScrollText size={16} aria-hidden="true" />,
        },
      ],
    },
  ];

  const sidebarMode: "primary" | "kb" | "governance" =
    route.section === "kb"
      ? "kb"
      : route.section === "governance"
        ? "governance"
        : "primary";

  const isImmersive =
    immersiveReader &&
    route.section === "kb" &&
    route.kbView === "wiki" &&
    activeDetailKb !== null;

  const mobileBarTitle =
    route.section === "kb"
      ? (activeDetailKb?.name ?? "知识库")
      : route.section === "governance"
        ? "项目治理"
        : (activeWorkspace?.name ?? "OKF-KB");

  return (
    <div className="flex h-full w-full overflow-hidden bg-white">
      {!isImmersive && (
        <aside
          data-chrome="dark"
          className={cn(
            "flex h-full shrink-0 flex-col border-r border-[#262626] bg-[#0F0F10] text-sidebar-foreground transition-[width,transform] duration-150 ease-out max-[860px]:fixed max-[860px]:inset-y-0 max-[860px]:left-0 max-[860px]:z-35 max-[860px]:w-[240px]",
            sidebarCollapsed ? "min-[861px]:w-[64px]" : "min-[861px]:w-[240px]",
            sidebarOpen
              ? "max-[860px]:translate-x-0"
              : "max-[860px]:-translate-x-full",
          )}
        >
          {sidebarCollapsed ? (
            <div className="hidden h-full flex-col items-center py-3 min-[861px]:flex">
              {sidebarMode === "primary" ? (
                <div className="flex h-9 w-full items-center justify-center">
                  <BrandEmblem />
                </div>
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-9 rounded-[10px] text-white/75 hover:bg-[#1C1C1D] hover:text-white"
                        onClick={() =>
                          navigate({ section: "kbs", wsId: route.wsId })
                        }
                        aria-label={
                          sidebarMode === "kb" ? "返回知识库体系" : "返回工作台"
                        }
                      >
                        <ArrowLeft size={16} aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent side="right">
                    {sidebarMode === "kb" ? "返回知识库体系" : "返回工作台"}
                  </TooltipContent>
                </Tooltip>
              )}

              <div className="mt-1.5 flex flex-col items-center">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-9 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                        onClick={() => setSidebarCollapsed(false)}
                        aria-label="展开左侧菜单栏"
                      >
                        <PanelLeftOpen size={17} aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent side="right">展开菜单栏</TooltipContent>
                </Tooltip>
              </div>

              <div className="my-2.5 h-px w-8 bg-[#262626]" />

              {sidebarMode === "primary" ? (
                <nav
                  aria-label="项目主导航"
                  className="flex flex-1 flex-col items-center gap-1.5"
                >
                  {primaryNavGroups
                    .flatMap((g) => g.items)
                    .map((item) => (
                      <Tooltip key={item.key}>
                        <TooltipTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={item.label}
                              className={cn(
                                "size-10 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
                                item.active &&
                                  "bg-[#3782FF]/15 text-white [&>svg]:text-[#3782FF]",
                              )}
                              onClick={item.onClick}
                            >
                              {item.icon}
                            </Button>
                          }
                        />
                        <TooltipContent side="right">
                          {item.label}
                        </TooltipContent>
                      </Tooltip>
                    ))}
                </nav>
              ) : sidebarMode === "kb" ? (
                <nav
                  aria-label="知识库二级导航"
                  className="flex flex-1 flex-col items-center gap-1"
                >
                  {kbNavGroups
                    .flatMap((g) => g.items)
                    .map((item) => {
                      const active =
                        route.section === "kb" && route.kbView === item.key;
                      return (
                        <Tooltip key={item.key}>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={item.label}
                                className={cn(
                                  "relative size-9 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
                                  active &&
                                    "bg-[#3782FF]/15 text-white [&>svg]:text-[#3782FF]",
                                )}
                                onClick={() => navigateKbView(item.key)}
                              >
                                {item.icon}
                                {item.dotTone && (
                                  <span
                                    className={cn(
                                      "absolute top-1.5 right-1.5 size-1.5 rounded-full",
                                      item.dotTone === "blue"
                                        ? "bg-[#3782FF]"
                                        : "bg-[#F59E0B]",
                                    )}
                                    aria-hidden="true"
                                  />
                                )}
                              </Button>
                            }
                          />
                          <TooltipContent side="right">
                            {item.label}
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                </nav>
              ) : (
                <nav
                  aria-label="项目治理二级导航"
                  className="flex flex-1 flex-col items-center gap-1.5"
                >
                  {govNavGroups
                    .flatMap((g) => g.items)
                    .map((item) => {
                      const active =
                        route.section === "governance" &&
                        route.govView === item.key;
                      return (
                        <Tooltip key={item.key}>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={item.label}
                                className={cn(
                                  "size-10 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
                                  active &&
                                    "bg-[#3782FF]/15 text-white [&>svg]:text-[#3782FF]",
                                )}
                                onClick={() => navigateGovView(item.key)}
                              >
                                {item.icon}
                              </Button>
                            }
                          />
                          <TooltipContent side="right">
                            {item.label}
                          </TooltipContent>
                        </Tooltip>
                      );
                    })}
                </nav>
              )}

              <div className="flex flex-col items-center gap-1.5 border-t border-[#262626] pt-3">
                {sidebarMode === "kb" ? (
                  <>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon"
                            className="size-9 rounded-[10px]"
                            disabled={compilingActiveKb || !activeDetailKb}
                            onClick={() => void handleCompileActiveKb()}
                            aria-label="编译 OKF"
                          >
                            <Play size={14} aria-hidden="true" />
                          </Button>
                        }
                      />
                      <TooltipContent side="right">编译 OKF</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-9 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                            disabled={!activeDetailKb}
                            onClick={() => void handleExportActiveKb()}
                            aria-label="导出 OKF"
                          >
                            <Download size={14} aria-hidden="true" />
                          </Button>
                        }
                      />
                      <TooltipContent side="right">导出 OKF</TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <ConnectionPopover
                    tone="sidebar"
                    compact
                    config={config}
                    health={health}
                    healthError={healthError}
                    checkingHealth={checkingHealth}
                    onSave={handleSaveConfig}
                    onRecheck={() => void runHealthCheck()}
                  />
                )}
              </div>
            </div>
          ) : null}

          <div
            className={cn(
              "flex h-full flex-col",
              sidebarCollapsed && "min-[861px]:hidden",
            )}
          >
            {sidebarMode === "primary" ? (
              <>
                <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border px-4">
                  <div className="flex items-center gap-2.5">
                    <BrandEmblem />
                    <div className="flex items-baseline gap-2">
                      <span className="text-[15px] font-semibold tracking-tight text-white">
                        OKF-KB
                      </span>
                      <span className="font-mono text-[11px] text-white/50">
                        v0.3
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white max-[860px]:hidden"
                            onClick={() => setSidebarCollapsed(true)}
                            aria-label="收起左侧菜单栏"
                          >
                            <PanelLeftClose size={15} aria-hidden="true" />
                          </Button>
                        }
                      />
                      <TooltipContent>收起菜单栏</TooltipContent>
                    </Tooltip>

                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="hidden text-sidebar-muted hover:bg-[#262626] hover:text-white max-[860px]:inline-flex"
                      onClick={() => setSidebarOpen(false)}
                      aria-label="关闭侧边导航栏"
                    >
                      <X size={16} aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                <div className="border-b border-sidebar-border px-3.5 py-3.5">
                  <div className="mb-1.5 px-0.5 text-[11px] font-medium text-white/45">
                    当前项目
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label="切换当前项目"
                      className="flex h-8 w-full items-center justify-between gap-2 rounded-[8px] border border-[#303032] bg-[#161617] px-2.5 text-[13px] font-medium text-white hover:border-[#4A4A4D] hover:bg-[#1C1C1D] hover:text-white focus-visible:border-[#3782FF] focus-visible:shadow-[inset_0_0_0_1px_#3782FF] data-open:border-[#3782FF] data-open:bg-[#1C1C1D] data-open:text-white data-open:shadow-[inset_0_0_0_1px_#3782FF]"
                    >
                      <span className="min-w-0 truncate">
                        {activeWorkspace?.name ?? "默认项目"}
                      </span>
                      <ChevronsUpDown
                        size={14}
                        className="shrink-0 opacity-60"
                        aria-hidden="true"
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="w-[212px]">
                      {workspaceItems.map((ws) => {
                        const isActive =
                          ws.value === (activeWorkspace?.id ?? route.wsId);
                        return (
                          <DropdownMenuItem
                            key={ws.value}
                            onSelect={() => switchWorkspace(ws.value)}
                            className={cn(
                              "justify-between",
                              isActive &&
                                "bg-[#E6F0FF]/70 font-medium text-[#1B5FD6] data-highlighted:bg-[#E6F0FF] data-highlighted:text-[#1B5FD6]",
                            )}
                          >
                            <span className="min-w-0 truncate">{ws.label}</span>
                            {isActive && (
                              <Check
                                size={13}
                                className="shrink-0 text-[#3782FF]"
                                aria-hidden="true"
                              />
                            )}
                          </DropdownMenuItem>
                        );
                      })}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => setCreateProjectOpen(true)}
                      >
                        <Plus size={13} aria-hidden="true" />
                        新建项目
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>

                <nav
                  aria-label="项目主导航"
                  className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4"
                >
                  {primaryNavGroups.map((group) => (
                    <div key={group.label} className="flex flex-col gap-1">
                      <div className="px-2.5 pb-1 text-[11px] font-medium text-white/45">
                        {group.label}
                      </div>
                      {group.items.map((item) => (
                        <Button
                          key={item.key}
                          variant="ghost"
                          className={cn(
                            "h-9 w-full justify-start gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white",
                            item.active &&
                              "bg-[#3782FF]/14 font-semibold text-white hover:bg-[#3782FF]/18 [&>svg]:text-[#3782FF]",
                          )}
                          onClick={item.onClick}
                        >
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                          {item.drillDown && (
                            <ChevronRight
                              size={14}
                              className="ml-auto shrink-0 text-white/35"
                              aria-hidden="true"
                            />
                          )}
                        </Button>
                      ))}
                    </div>
                  ))}
                </nav>

                <div className="border-t border-sidebar-border p-3.5">
                  <ConnectionPopover
                    tone="sidebar"
                    config={config}
                    health={health}
                    healthError={healthError}
                    checkingHealth={checkingHealth}
                    onSave={handleSaveConfig}
                    onRecheck={() => void runHealthCheck()}
                  />
                </div>
              </>
            ) : sidebarMode === "kb" ? (
              <>
                <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border px-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1.5 px-2 text-[13px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white"
                    onClick={() => {
                      navigate({ section: "kbs", wsId: route.wsId });
                      setSidebarOpen(false);
                    }}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    <span>返回知识库体系</span>
                  </Button>

                  <div className="flex items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white max-[860px]:hidden"
                            onClick={() => setSidebarCollapsed(true)}
                            aria-label="收起左侧菜单栏"
                          >
                            <PanelLeftClose size={15} aria-hidden="true" />
                          </Button>
                        }
                      />
                      <TooltipContent>收起菜单栏</TooltipContent>
                    </Tooltip>

                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="hidden text-sidebar-muted hover:bg-[#262626] hover:text-white max-[860px]:inline-flex"
                      onClick={() => setSidebarOpen(false)}
                      aria-label="关闭侧边导航栏"
                    >
                      <X size={16} aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                <div className="border-b border-sidebar-border px-3.5 py-3">
                  <div className="flex items-center gap-2.5 rounded-xl border border-[#262626] bg-[#161617] p-2.5">
                    <SidebarKbModeIcon
                      mode={activeDetailKb?.mode ?? "hybrid"}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold text-white">
                        {activeDetailKb?.name ?? "加载知识库..."}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-white/50">
                        {activeDetailKb
                          ? `${KB_MODE_LABELS[activeDetailKb.mode]} · ${kbMeta.pageCount} 篇文档`
                          : route.section === "kb"
                            ? route.kbId
                            : ""}
                      </div>
                    </div>
                  </div>
                </div>

                <nav
                  aria-label="知识库二级导航"
                  className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4"
                >
                  {kbNavGroups.map((group) => (
                    <div key={group.label} className="flex flex-col gap-1">
                      <div className="px-2.5 pb-1 text-[11px] font-medium text-white/45">
                        {group.label}
                      </div>
                      {group.items.map((item) => {
                        const active =
                          route.section === "kb" && route.kbView === item.key;
                        return (
                          <Button
                            key={item.key}
                            variant="ghost"
                            className={cn(
                              "h-9 w-full justify-start gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white",
                              active &&
                                "bg-[#3782FF]/14 font-semibold text-white hover:bg-[#3782FF]/18 [&>svg:first-child]:text-[#3782FF]",
                            )}
                            onClick={() => navigateKbView(item.key)}
                          >
                            {item.icon}
                            <span className="truncate">{item.label}</span>
                            {item.badge}
                          </Button>
                        );
                      })}
                    </div>
                  ))}
                </nav>

                <div className="flex flex-col gap-2 border-t border-sidebar-border p-3.5">
                  <Button
                    size="sm"
                    className="w-full"
                    disabled={compilingActiveKb || !activeDetailKb}
                    onClick={() => void handleCompileActiveKb()}
                  >
                    <Play size={13} aria-hidden="true" />
                    {compilingActiveKb ? "排队编译中..." : "编译 OKF"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-full border border-[#303032] bg-[#161617] text-white/80 hover:bg-[#1C1C1D] hover:text-white"
                    disabled={!activeDetailKb}
                    onClick={() => void handleExportActiveKb()}
                  >
                    <Download size={13} aria-hidden="true" />
                    导出 OKF
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border px-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1.5 px-2 text-[13px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white"
                    onClick={() => {
                      navigate({ section: "kbs", wsId: route.wsId });
                      setSidebarOpen(false);
                    }}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    <span>返回工作台</span>
                  </Button>

                  <div className="flex items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white max-[860px]:hidden"
                            onClick={() => setSidebarCollapsed(true)}
                            aria-label="收起左侧菜单栏"
                          >
                            <PanelLeftClose size={15} aria-hidden="true" />
                          </Button>
                        }
                      />
                      <TooltipContent>收起菜单栏</TooltipContent>
                    </Tooltip>

                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="hidden text-sidebar-muted hover:bg-[#262626] hover:text-white max-[860px]:inline-flex"
                      onClick={() => setSidebarOpen(false)}
                      aria-label="关闭侧边导航栏"
                    >
                      <X size={16} aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                <div className="border-b border-sidebar-border px-3.5 py-3">
                  <div className="flex items-center gap-2.5 rounded-xl border border-[#262626] bg-[#161617] p-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#3782FF]/15 text-[#3782FF]">
                      <Shield size={15} aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold text-white">
                        项目治理
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-white/50">
                        {activeWorkspace?.name ?? "默认项目"}
                      </div>
                    </div>
                  </div>
                </div>

                <nav
                  aria-label="项目治理二级导航"
                  className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4"
                >
                  {govNavGroups.map((group) => (
                    <div key={group.label} className="flex flex-col gap-1">
                      <div className="px-2.5 pb-1 text-[11px] font-medium text-white/45">
                        {group.label}
                      </div>
                      {group.items.map((item) => {
                        const active =
                          route.section === "governance" &&
                          route.govView === item.key;
                        return (
                          <Button
                            key={item.key}
                            variant="ghost"
                            className={cn(
                              "h-9 w-full justify-start gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white",
                              active &&
                                "bg-[#3782FF]/14 font-semibold text-white hover:bg-[#3782FF]/18 [&>svg]:text-[#3782FF]",
                            )}
                            onClick={() => navigateGovView(item.key)}
                          >
                            {item.icon}
                            <span className="truncate">{item.label}</span>
                          </Button>
                        );
                      })}
                    </div>
                  ))}
                </nav>

                <div className="border-t border-sidebar-border p-3.5">
                  <ConnectionPopover
                    tone="sidebar"
                    config={config}
                    health={health}
                    healthError={healthError}
                    checkingHealth={checkingHealth}
                    onSave={handleSaveConfig}
                    onRecheck={() => void runHealthCheck()}
                  />
                </div>
              </>
            )}
          </div>
        </aside>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {!isImmersive && (
          <div className="hidden h-[52px] shrink-0 items-center justify-between border-b border-[#EAECEF] bg-white px-3.5 max-[860px]:flex">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setSidebarOpen(true)}
              aria-label="打开项目导航栏"
            >
              <Menu size={18} aria-hidden="true" />
            </Button>
            <span className="truncate text-[14px] font-semibold text-[#0F0F10]">
              {mobileBarTitle}
            </span>
            <span className="size-7" aria-hidden="true" />
          </div>
        )}

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          {route.section === "kbs" ? (
            <KnowledgeBaseListView
              config={config}
              workspace={activeWorkspace}
              refreshTick={overviewTick}
              onOpenCreateKb={() => setCreateKbOpen(true)}
              onEnterKb={(kbId, view) =>
                navigate({
                  section: "kb",
                  wsId: route.wsId,
                  kbId,
                  kbView: view ?? "wiki",
                })
              }
              onNavigateToMcp={() =>
                navigate({
                  section: "governance",
                  wsId: route.wsId,
                  govView: "integrations",
                })
              }
              onKbsChanged={reloadKbs}
              onNotify={notify}
            />
          ) : route.section === "kb" ? (
            activeDetailKb ? (
              <KnowledgeBaseDetailView
                config={config}
                workspace={activeWorkspace}
                kb={activeDetailKb}
                activeView={route.kbView}
                requestedPage={route.page}
                requestedSection={route.pageSection}
                immersive={isImmersive}
                onToggleImmersive={() => setImmersiveReader((prev) => !prev)}
                onNavigateView={navigateKbView}
                onOpenWikiPage={(page, section) =>
                  navigate({
                    section: "kb",
                    wsId: route.wsId,
                    kbId: activeDetailKb.id,
                    kbView: "wiki",
                    page,
                    pageSection: section,
                  })
                }
                onKbUpdated={async () => {
                  await reloadKbs();
                  refreshKbBadges();
                }}
                onKbDeleted={async () => {
                  await reloadKbs();
                  navigate({ section: "kbs", wsId: route.wsId });
                }}
                onBadgesChanged={refreshKbBadges}
                onNotify={notify}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-white p-8 text-center">
                <p className="m-0 text-sm text-[#6B7280]">
                  正在加载知识库，或该知识库已不存在。
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate({ section: "kbs", wsId: route.wsId })}
                >
                  返回知识库列表
                </Button>
              </div>
            )
          ) : route.section === "chat" ? (
            <CrossKbChatView
              config={config}
              workspace={activeWorkspace}
              kbs={kbs}
              onJumpToCitation={openKbPageFromAnywhere}
              onNotify={notify}
            />
          ) : route.section === "governance" ? (
            <ProjectGovernanceView
              config={config}
              workspace={activeWorkspace}
              kbs={kbs}
              activeView={route.govView}
              onNotify={notify}
            />
          ) : (
            <SystemMonitorView
              config={config}
              health={health}
              healthError={healthError}
              checkingHealth={checkingHealth}
              workspaces={workspaces}
              activeWorkspaceId={route.wsId}
              onSaveConfig={handleSaveConfig}
              onRecheckHealth={() => void runHealthCheck()}
              onSelectWorkspace={switchWorkspace}
              onOpenCreateWorkspace={() => setCreateProjectOpen(true)}
            />
          )}
        </main>
      </div>

      <Dialog open={createProjectOpen} onOpenChange={setCreateProjectOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>新建项目</DialogTitle>
              <DialogDescription>
                以项目（Workspace）为边界隔离知识库体系、团队 RBAC 成员与 API
                密钥。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭新建项目弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <form className="flex flex-col gap-3" onSubmit={handleCreateProject}>
            <Field name="newProjectName">
              <FieldLabel>项目名称</FieldLabel>
              <Input
                value={newProjectName}
                onValueChange={setNewProjectName}
                placeholder="输入项目名称或点选下方模板"
                required
              />
            </Field>
            <div className="flex flex-wrap items-center gap-1.5">
              {PROJECT_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  variant="outline"
                  size="xs"
                  className="h-6 rounded-full px-2.5 text-[11.5px] font-normal text-[#4B5563]"
                  onClick={() => setNewProjectName(preset)}
                >
                  {preset}
                </Button>
              ))}
            </div>
            {showProjectDesc ? (
              <Field name="newProjectDesc">
                <FieldLabel>项目描述（可选）</FieldLabel>
                <Input
                  value={newProjectDesc}
                  onValueChange={setNewProjectDesc}
                  placeholder="沉淀架构设计、API 文档与核心代码知识库"
                />
              </Field>
            ) : (
              <div>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 px-1.5 text-[12px] text-[#6B7280] hover:text-[#0F0F10]"
                  onClick={() => setShowProjectDesc(true)}
                >
                  <Plus size={12} aria-hidden="true" />
                  添加项目描述（可选）
                </Button>
              </div>
            )}
            <div className="mt-1 flex items-center justify-end gap-2">
              <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                取消
              </DialogClose>
              <Button type="submit" size="sm" disabled={creatingProject}>
                <Plus size={14} aria-hidden="true" />
                {creatingProject ? "创建中..." : "创建项目"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={createKbOpen} onOpenChange={setCreateKbOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>新建知识库</DialogTitle>
              <DialogDescription>
                在项目「{activeWorkspace?.name ?? "默认项目"}」下新建一个 OKF
                v0.3 知识库。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭新建知识库弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <form className="flex flex-col gap-3" onSubmit={handleCreateKb}>
            <div className="flex flex-wrap items-center gap-1.5">
              {KB_SCENE_PRESETS.map((scene) => {
                const active = newKbMode === scene.mode;
                return (
                  <Button
                    key={scene.label}
                    variant={active ? "secondary" : "outline"}
                    size="xs"
                    className={cn(
                      "h-7 rounded-full px-2.5 text-[12px]",
                      active &&
                        "border-[#b8d4ff] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#d6e7ff]",
                    )}
                    onClick={() => {
                      setNewKbMode(scene.mode);
                      if (!newKbName.trim()) {
                        setNewKbName(scene.suggestedName);
                      }
                    }}
                  >
                    {scene.label}
                  </Button>
                );
              })}
            </div>
            <Field name="modalKbName">
              <FieldLabel>知识库名称</FieldLabel>
              <Input
                value={newKbName}
                onValueChange={setNewKbName}
                placeholder="例如：支付网关架构与接口规范"
                required
              />
            </Field>
            <div className="grid grid-cols-2 gap-2.5">
              <Field name="modalKbMode">
                <FieldLabel>知识库类型</FieldLabel>
                <Select
                  items={KB_MODE_ITEMS}
                  value={newKbMode}
                  onValueChange={(val) => {
                    if (val === "hybrid" || val === "docs" || val === "code") {
                      setNewKbMode(val);
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {KB_MODE_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field name="modalKbLang">
                <FieldLabel>知识库语言</FieldLabel>
                <Select
                  items={KB_LANGUAGE_ITEMS}
                  value={newKbLang}
                  onValueChange={(val) => {
                    if (typeof val === "string" && val) setNewKbLang(val);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {KB_LANGUAGE_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            {showKbDesc ? (
              <Field name="modalKbDesc">
                <FieldLabel>知识库描述（可选）</FieldLabel>
                <Input
                  value={newKbDesc}
                  onValueChange={setNewKbDesc}
                  placeholder="涵盖文档、代码仓与运维手册"
                />
              </Field>
            ) : (
              <div>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 px-1.5 text-[12px] text-[#6B7280] hover:text-[#0F0F10]"
                  onClick={() => setShowKbDesc(true)}
                >
                  <Plus size={12} aria-hidden="true" />
                  添加知识库描述（可选）
                </Button>
              </div>
            )}
            <div className="mt-1 flex items-center justify-end gap-2">
              <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                取消
              </DialogClose>
              <Button type="submit" size="sm" disabled={creatingKb}>
                <Plus size={14} aria-hidden="true" />
                {creatingKb ? "创建中..." : "立即创建"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Toaster />
    </div>
  );
}
