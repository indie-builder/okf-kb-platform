import {
  Activity,
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Code2,
  Database,
  FileText,
  FolderKanban,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Menu,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  ScrollText,
  Settings,
  Shield,
  User as UserIcon,
  Users,
  Workflow,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  createKb,
  createWorkspace,
  getClaims,
  getHealthReady,
  listJobs,
  listKbFeedback,
  listKbProposals,
  listKbs,
  listPages,
  listSources,
  listWorkspaces,
} from "@/api";
import { BrandEmblem } from "@/components/BrandEmblem";
import { ConnectionPopover } from "@/components/ConnectionPopover";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  MobileNavProvider,
  PageHeader,
  PageShell,
} from "@/components/layout/PageShell";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { notifyToast, Toaster } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AuthProvider, useAuth, usePermissions } from "@/lib/auth-context";
import {
  type AppRoute,
  buildAppUrl,
  type GovernanceSubView,
  getRouteWsId,
  isStandaloneAuthRoute,
  type KbSubView,
  parseAppRoute,
  sanitizeRedirectPath,
} from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  DataSource,
  HealthReadyResponse,
  KbClaimsResponse,
  KbFeedbackListResponse,
  KbProposalListResponse,
  KnowledgeBase,
  KnowledgeBaseMode,
  OkfPageSummary,
  RbacRole,
  Workspace,
} from "@/types";
import {
  InviteAcceptView,
  LoginView,
  RegisterView,
  SetupView,
} from "@/views/AuthViews";

const AccountView = lazy(() =>
  import("@/views/AccountView").then((m) => ({ default: m.AccountView })),
);
const CrossKbChatView = lazy(() =>
  import("@/views/CrossKbChatView").then((m) => ({
    default: m.CrossKbChatView,
  })),
);
const KnowledgeBaseDetailView = lazy(() =>
  import("@/views/KnowledgeBaseDetailView").then((m) => ({
    default: m.KnowledgeBaseDetailView,
  })),
);
const KnowledgeBaseListView = lazy(() =>
  import("@/views/KnowledgeBaseListView").then((m) => ({
    default: m.KnowledgeBaseListView,
  })),
);
const ProjectGovernanceView = lazy(() =>
  import("@/views/ProjectGovernanceView").then((m) => ({
    default: m.ProjectGovernanceView,
  })),
);
const SystemMonitorView = lazy(() =>
  import("@/views/SystemMonitorView").then((m) => ({
    default: m.SystemMonitorView,
  })),
);

function ViewLoadingFallback() {
  return (
    <div className="flex flex-1 items-center justify-center gap-2 bg-white text-[13px] text-[#6B7280]">
      <Loader2
        size={15}
        className="animate-spin text-[#3782FF]"
        aria-hidden="true"
      />
      <span>正在加载视图...</span>
    </div>
  );
}

const STORAGE_CONFIG_KEY = "okf_kb_api_config_v2";
const STORAGE_WS_KEY = "okf_kb_active_workspace_v1";
const STORAGE_SIDEBAR_KEY = "okf_kb_sidebar_collapsed_v1";

const ROLE_LABELS: Record<RbacRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读成员",
};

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

const ACTIVE_JOB_STATUSES = new Set<CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

interface ActiveKbMeta {
  pageCount: number;
  sourceCount: number;
  driftCount: number;
  openFeedbackCount: number;
  openProposalCount: number;
  hasActiveJob: boolean;
}

const EMPTY_KB_META: ActiveKbMeta = {
  pageCount: 0,
  sourceCount: 0,
  driftCount: 0,
  openFeedbackCount: 0,
  openProposalCount: 0,
  hasActiveJob: false,
};

function SidebarKbModeIcon({
  mode,
  tone = "sidebar",
}: {
  mode: KnowledgeBaseMode;
  tone?: "sidebar" | "menu";
}) {
  const boxClass =
    tone === "menu"
      ? "flex size-6 shrink-0 items-center justify-center rounded-[6px]"
      : "flex size-8 shrink-0 items-center justify-center rounded-lg";
  const iconSize = tone === "menu" ? 13 : 15;
  if (mode === "docs") {
    return (
      <span
        className={cn(
          boxClass,
          tone === "menu"
            ? "bg-[#F1F2F4] text-[#4B5563]"
            : "bg-white/10 text-white/75 transition-colors group-hover:text-white group-data-[open]:text-white",
        )}
      >
        <FileText size={iconSize} aria-hidden="true" />
      </span>
    );
  }
  if (mode === "code") {
    return (
      <span
        className={cn(
          boxClass,
          tone === "menu"
            ? "bg-[#E6F0FF] text-[#1B5FD6]"
            : "bg-[#3782FF]/15 text-[#3782FF]",
        )}
      >
        <Code2 size={iconSize} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        boxClass,
        tone === "menu"
          ? "bg-[#E6F0FF] text-[#1B5FD6]"
          : "bg-[#3782FF]/15 text-[#3782FF]",
      )}
    >
      <Layers size={iconSize} aria-hidden="true" />
    </span>
  );
}

function getUserInitials(name?: string | null, email?: string | null): string {
  const stripParens = (value: string) =>
    value.replace(/[(\uFF08][^)\uFF09]*[)\uFF09]?/g, "").trim();
  const cleanedName = name ? stripParens(name) : "";
  const cleanedEmail = email ? stripParens(email.split("@")[0] ?? email) : "";
  const source = cleanedName || cleanedEmail;
  if (!source) return "OK";
  const cjk = source.match(/[\u4E00-\u9FFF]/g);
  if (cjk && cjk.length > 0) {
    return cjk.slice(0, 2).join("");
  }
  const parts = source.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (parts.length >= 2) {
    return `${Array.from(parts[0])[0]}${Array.from(parts[1])[0]}`.toUpperCase();
  }
  if (parts.length === 1) {
    return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  }
  return "OK";
}

function loadInitialConfig(): ApiConfig {
  const fallback: ApiConfig = {
    apiKey: "",
    serverUrl: "",
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ApiConfig>;
    return {
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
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

interface AppContentProps {
  config: ApiConfig;
  route: AppRoute;
  navigate: (next: AppRoute, replace?: boolean) => void;
  onSaveConfig: (next: ApiConfig) => void;
}

function AppContent({
  config,
  route,
  navigate,
  onSaveConfig,
}: AppContentProps) {
  const auth = useAuth();

  const fallbackWsId =
    auth.workspaces[0]?.id ??
    window.localStorage.getItem(STORAGE_WS_KEY) ??
    "ws-default";
  const activeWsId = getRouteWsId(route, fallbackWsId);

  const { hasPermission, hasAnyPermission, canCreateWorkspace } =
    usePermissions(activeWsId);

  const canAccessGovernance = hasAnyPermission([
    "member:manage",
    "apikey:manage",
    "audit:read",
    "workspace:update",
    "workspace:delete",
  ]);
  const canAccessSystem = Boolean(
    canAccessGovernance ||
    auth.principal?.kind === "dev_fallback" ||
    auth.principal?.systemRole === "platform_admin",
  );
  const canCreateKb = hasPermission("kb:create");
  const canManageProduction = hasAnyPermission([
    "source:write",
    "compile:run",
    "sync:manage",
  ]);
  const canManageQuality = hasAnyPermission(["page:write", "compile:run"]);
  const canReadFeedback = hasPermission("page:write");
  const canManageKbSettings = hasPermission("kb:update");

  const firstPermittedGovView = useMemo<GovernanceSubView>(() => {
    if (hasPermission("member:manage")) return "members";
    if (hasPermission("apikey:manage")) return "api-keys";
    if (hasPermission("audit:read")) return "audit";
    return "settings";
  }, [hasPermission]);

  const [health, setHealth] = useState<HealthReadyResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [healthCheckedAt, setHealthCheckedAt] = useState<string | null>(null);
  const [retryingAuth, setRetryingAuth] = useState(false);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [overviewTick, setOverviewTick] = useState(0);

  const [kbMeta, setKbMeta] = useState<ActiveKbMeta>(EMPTY_KB_META);
  const [kbBadgeTick, setKbBadgeTick] = useState(0);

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

  const authBootstrapFailed = Boolean(
    !auth.loading && auth.error && !auth.authenticated,
  );

  const consoleReady =
    !auth.loading &&
    !authBootstrapFailed &&
    !auth.status?.setupRequired &&
    (!auth.status?.authRequired || auth.authenticated);

  useEffect(() => {
    if (
      route.section !== "kb" ||
      route.kbView !== "wiki" ||
      (route.wikiMode && route.wikiMode !== "docs")
    ) {
      setImmersiveReader(false);
    }
  }, [route]);

  useEffect(() => {
    if (auth.loading || authBootstrapFailed) return;
    if (auth.status?.setupRequired) {
      if (route.section !== "setup") {
        navigate({ section: "setup" }, true);
      }
      return;
    }
    if (route.section === "invite") {
      return;
    }
    if (auth.status?.authRequired && !auth.authenticated) {
      if (route.section !== "login" && route.section !== "register") {
        const currentUrl = sanitizeRedirectPath(
          `${window.location.pathname}${window.location.search}`,
        );
        navigate({ section: "login", redirect: currentUrl }, true);
      }
      return;
    }
    if (
      route.section === "setup" ||
      route.section === "login" ||
      route.section === "register"
    ) {
      const targetWsId = auth.workspaces[0]?.id ?? fallbackWsId;
      navigate({ section: "kbs", wsId: targetWsId }, true);
    }
  }, [
    auth.loading,
    authBootstrapFailed,
    auth.status?.setupRequired,
    auth.status?.authRequired,
    auth.authenticated,
    auth.workspaces,
    route.section,
    fallbackWsId,
    navigate,
  ]);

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
      setHealthCheckedAt(new Date().toISOString());
      setCheckingHealth(false);
    }
  }, [config]);

  const reloadWorkspaces = useCallback(async (): Promise<Workspace[]> => {
    if (!consoleReady) return [];
    try {
      const list = await listWorkspaces(config);
      setWorkspaces(list);
      if (
        list.length > 0 &&
        !isStandaloneAuthRoute(route) &&
        route.section !== "account" &&
        !list.some((w) => w.id === activeWsId)
      ) {
        const fallback = list.find((w) => w.id === "ws-default") ?? list[0];
        navigate({ section: "kbs", wsId: fallback.id }, true);
      }
      return list;
    } catch (err) {
      notify(err instanceof Error ? err.message : "加载项目列表失败", "error");
      return [];
    }
  }, [consoleReady, config, notify, route, activeWsId, navigate]);

  const reloadKbs = useCallback(async () => {
    if (!consoleReady || !activeWsId) {
      setKbs([]);
      setLoadingKbs(false);
      return;
    }
    setLoadingKbs(true);
    try {
      const list = await listKbs(config, activeWsId);
      setKbs(list);
      setOverviewTick((n) => n + 1);
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "加载知识库列表失败",
        "error",
      );
    } finally {
      setLoadingKbs(false);
    }
  }, [consoleReady, config, activeWsId, notify]);

  const activeKbId = route.section === "kb" ? route.kbId : null;

  useEffect(() => {
    if (!consoleReady || !activeKbId) {
      setKbMeta(EMPTY_KB_META);
      return;
    }
    let cancelled = false;
    const loadKbMeta = async () => {
      const [pages, sources, claims, jobs, openFb, triagedFb, openProposals] =
        await Promise.all([
          listPages(config, activeKbId).catch((): OkfPageSummary[] => []),
          listSources(config, activeKbId).catch((): DataSource[] => []),
          getClaims(config, activeKbId).catch((): KbClaimsResponse => ({
            pages: {},
            issues: [],
          })),
          listJobs(config, activeKbId).catch((): CompileJob[] => []),
          canReadFeedback
            ? listKbFeedback(config, activeKbId, {
                status: "open",
                rating: "down",
                page: 1,
                pageSize: 1,
              }).catch((): KbFeedbackListResponse => ({ feedback: [] }))
            : Promise.resolve<KbFeedbackListResponse>({ feedback: [] }),
          canReadFeedback
            ? listKbFeedback(config, activeKbId, {
                status: "triaged",
                rating: "down",
                page: 1,
                pageSize: 1,
              }).catch((): KbFeedbackListResponse => ({ feedback: [] }))
            : Promise.resolve<KbFeedbackListResponse>({ feedback: [] }),
          listKbProposals(config, activeKbId, {
            status: "open",
            page: 1,
            pageSize: 1,
          }).catch((): KbProposalListResponse => ({ items: [], openCount: 0 })),
        ]);
      if (cancelled) return;
      const openFeedbackCount =
        (openFb.pagination?.total ?? openFb.feedback.length) +
        (triagedFb.pagination?.total ?? triagedFb.feedback.length);
      const openProposalCount =
        openProposals.openCount ??
        openProposals.pagination?.total ??
        openProposals.items.length;
      setKbMeta({
        pageCount: pages.length,
        sourceCount: sources.length,
        driftCount: claims.issues?.length ?? 0,
        openFeedbackCount,
        openProposalCount,
        hasActiveJob: jobs.some((j) => ACTIVE_JOB_STATUSES.has(j.status)),
      });
    };
    void loadKbMeta();
    return () => {
      cancelled = true;
    };
  }, [consoleReady, activeKbId, config, kbBadgeTick, canReadFeedback]);

  useEffect(() => {
    if (!consoleReady || !activeKbId || !kbMeta.hasActiveJob) return undefined;
    let cancelled = false;
    let polling = false;
    const checkActiveJobs = async () => {
      if (cancelled || polling || document.hidden) return;
      polling = true;
      try {
        const jobs = await listJobs(config, activeKbId);
        if (cancelled) return;
        const stillActive = jobs.some((j) => ACTIVE_JOB_STATUSES.has(j.status));
        if (!stillActive) {
          setKbMeta((prev) => ({ ...prev, hasActiveJob: false }));
          setKbBadgeTick((n) => n + 1);
        }
      } catch {
        return;
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(() => {
      void checkActiveJobs();
    }, 3000);
    const onVisibility = () => {
      if (!document.hidden) void checkActiveJobs();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [consoleReady, activeKbId, kbMeta.hasActiveJob, config]);

  useEffect(() => {
    if (!consoleReady) return;
    void runHealthCheck();
    void reloadWorkspaces();
  }, [consoleReady, runHealthCheck, reloadWorkspaces]);

  useEffect(() => {
    if (!consoleReady || !activeWsId) return;
    window.localStorage.setItem(STORAGE_WS_KEY, activeWsId);
    void reloadKbs();
  }, [consoleReady, activeWsId, reloadKbs]);

  const workspaceRoleMap = useMemo(
    () => new Map(auth.workspaces.map((ws) => [ws.id, ws.role])),
    [auth.workspaces],
  );

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWsId) ?? workspaces[0] ?? null,
    [workspaces, activeWsId],
  );

  const workspaceItems = useMemo(
    () =>
      workspaces.length > 0
        ? workspaces.map((ws) => ({
            value: ws.id,
            label: ws.name,
            role: workspaceRoleMap.get(ws.id),
          }))
        : [
            {
              value: activeWsId || "ws-default",
              label: "默认项目",
              role: undefined,
            },
          ],
    [workspaces, activeWsId, workspaceRoleMap],
  );

  const activeDetailKb = useMemo(() => {
    if (route.section !== "kb") return null;
    return kbs.find((k) => k.id === route.kbId) ?? null;
  }, [route, kbs]);

  const refreshKbBadges = useCallback(() => {
    setKbBadgeTick((n) => n + 1);
  }, []);

  const openSystemMonitor = useCallback(() => {
    navigate({ section: "system", wsId: activeWsId });
    setSidebarOpen(false);
  }, [navigate, activeWsId]);

  const handleAuthSuccess = useCallback(
    async (target?: string) => {
      const me = await auth.refreshAuth();
      const safeRedirect = sanitizeRedirectPath(target);
      if (safeRedirect) {
        const parsed = parseAppRoute(
          safeRedirect.split("?")[0] ?? "/",
          safeRedirect.includes("?")
            ? `?${safeRedirect.split("?").slice(1).join("?")}`
            : "",
          me?.workspaces[0]?.id ?? "ws-default",
        );
        navigate(parsed, true);
        return;
      }
      const wsId =
        target && !target.startsWith("/")
          ? target
          : (me?.workspaces[0]?.id ?? "ws-default");
      navigate({ section: "kbs", wsId }, true);
    },
    [auth, navigate],
  );

  const handleLogout = useCallback(async () => {
    await auth.logout();
    setSidebarOpen(false);
    notify("已退出当前账号", "info");
    if (auth.status?.authRequired) {
      navigate({ section: "login" }, true);
    }
  }, [auth, navigate, notify]);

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
      await auth.refreshAuth();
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

  const switchKb = (kbId: string) => {
    setSidebarOpen(false);
    if (route.section !== "kb" || route.kbId === kbId) return;
    navigate({
      section: "kb",
      wsId: activeWsId,
      kbId,
      kbView: route.kbView,
    });
  };

  const openKbPageFromAnywhere = (
    kbId: string,
    page: string,
    section?: string,
  ) => {
    navigate({
      section: "kb",
      wsId: activeWsId,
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
      wsId: activeWsId,
      govView,
    });
    setSidebarOpen(false);
  };

  const openMobileNav = useCallback(() => {
    setSidebarOpen(true);
  }, []);

  if (auth.loading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#F5F7FA] text-[13px] text-[#6B7280]">
        <Loader2
          size={20}
          className="animate-spin text-[#3782FF]"
          aria-hidden="true"
        />
        <span>正在初始化控制台会话...</span>
        <Toaster />
      </div>
    );
  }

  if (authBootstrapFailed) {
    const hasCustomConnection = Boolean(
      config.serverUrl.trim() || config.apiKey.trim(),
    );
    return (
      <div className="flex min-h-full w-full flex-col items-center justify-center bg-[#F5F7FA] px-4 py-10">
        <div className="w-full max-w-[420px] rounded-[16px] border border-[#E5E7EB] bg-white p-8 shadow-[0_1px_3px_rgba(15,15,16,0.04)]">
          <div className="mb-5 flex items-center gap-2.5">
            <BrandEmblem size={30} />
            <span className="text-[16px] font-bold tracking-tight text-[#0F0F10]">
              OKF-KB
            </span>
          </div>

          <h1 className="m-0 text-[18px] font-bold tracking-[-0.02em] text-[#0F0F10]">
            无法连接认证服务
          </h1>
          <p className="m-0 mt-1 text-[13px] leading-relaxed text-[#6B7280]">
            控制台未能获取服务端认证状态，请确认后端服务已启动并检查网络连接。
          </p>

          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-[10px] border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]"
          >
            <AlertCircle
              size={15}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">{auth.error}</span>
          </div>

          <div className="mt-5 flex flex-col gap-2">
            <Button
              className="h-9 w-full rounded-[10px]"
              disabled={retryingAuth}
              onClick={() => {
                setRetryingAuth(true);
                void auth.refreshAuth().finally(() => setRetryingAuth(false));
              }}
            >
              <RefreshCw
                size={14}
                className={retryingAuth ? "animate-spin" : ""}
                aria-hidden="true"
              />
              {retryingAuth ? "正在重试..." : "重试连接"}
            </Button>
            {hasCustomConnection && (
              <Button
                variant="outline"
                className="h-9 w-full rounded-[10px]"
                onClick={() => onSaveConfig({ apiKey: "", serverUrl: "" })}
              >
                恢复默认同源连接配置
              </Button>
            )}
          </div>
        </div>
        <Toaster />
      </div>
    );
  }

  if (auth.status?.setupRequired || route.section === "setup") {
    return (
      <>
        <SetupView
          config={config}
          onSuccess={(wsId) => handleAuthSuccess(wsId)}
        />
        <Toaster />
      </>
    );
  }

  if (route.section === "invite") {
    return (
      <>
        <InviteAcceptView
          config={config}
          token={route.token}
          onSuccess={(wsId) => handleAuthSuccess(wsId)}
          onNavigateLogin={() => navigate({ section: "login" })}
        />
        <Toaster />
      </>
    );
  }

  if (auth.status?.authRequired && !auth.authenticated) {
    if (route.section === "register") {
      return (
        <>
          <RegisterView
            config={config}
            status={auth.status}
            onSuccess={(wsId) => handleAuthSuccess(wsId)}
            onNavigateLogin={() => navigate({ section: "login" })}
          />
          <Toaster />
        </>
      );
    }
    return (
      <>
        <LoginView
          config={config}
          status={auth.status}
          redirect={route.section === "login" ? route.redirect : undefined}
          onSuccess={(redirectTarget) => handleAuthSuccess(redirectTarget)}
          onNavigateRegister={() => navigate({ section: "register" })}
          onNavigateSetup={() => navigate({ section: "setup" })}
        />
        <Toaster />
      </>
    );
  }

  const userDisplayName =
    auth.user?.name ||
    (auth.principal?.kind === "api_key" ? "API 密钥凭据" : "本地开发用户");
  const userDisplayEmail =
    auth.user?.email ||
    (auth.principal?.kind === "api_key"
      ? (auth.principal.apiKeyId ?? "API 密钥覆盖")
      : "local@dev");
  const userInitials = getUserInitials(auth.user?.name, auth.user?.email);

  const renderKbSwitcher = (compact = false) => {
    const activeKbName =
      activeDetailKb?.name ?? (loadingKbs ? "加载知识库..." : "知识库");
    const activeKbMode = activeDetailKb?.mode ?? "hybrid";
    const activeKbModeLabel =
      KB_MODE_ITEMS.find((item) => item.value === activeKbMode)?.label ??
      "混合库";

    const compactTrigger = (
      <DropdownMenuTrigger
        aria-label={`切换知识库：${activeKbName}`}
        className="group inline-flex size-9 cursor-pointer items-center justify-center rounded-[10px] text-white/85 outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#1C1C1D] hover:text-white focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-open:bg-[#1C1C1D] data-open:text-white"
      >
        <SidebarKbModeIcon mode={activeKbMode} />
      </DropdownMenuTrigger>
    );

    return (
      <DropdownMenu>
        {compact ? (
          <Tooltip>
            <TooltipTrigger render={compactTrigger} />
            <TooltipContent side="right">
              切换知识库：{activeKbName}
            </TooltipContent>
          </Tooltip>
        ) : (
          <DropdownMenuTrigger
            aria-label="切换当前知识库"
            className="group flex h-auto w-full cursor-pointer items-center justify-start gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-white outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#1C1C1D] hover:text-white focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-open:bg-[#1C1C1D] data-open:text-white"
          >
            <SidebarKbModeIcon mode={activeKbMode} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold leading-tight text-white">
                {activeKbName}
              </span>
              <span className="mt-0.5 block truncate text-[11px] leading-tight text-white/55 transition-colors group-hover:text-white/75 group-data-[open]:text-white/75">
                {activeKbModeLabel}
              </span>
            </span>
            <ChevronsUpDown
              size={14}
              className="shrink-0 text-white/60 transition-colors group-hover:text-white/80 group-data-[open]:text-white/80"
              aria-hidden="true"
            />
          </DropdownMenuTrigger>
        )}
        <DropdownMenuContent
          align="start"
          side={compact ? "right" : "bottom"}
          className="w-[240px]"
        >
          <DropdownMenuGroup>
            <DropdownMenuLabel>当前项目知识库</DropdownMenuLabel>
            <div className="max-h-[300px] overflow-y-auto">
              {kbs.length > 0 ? (
                kbs.map((kb) => {
                  const isActive = kb.id === activeKbId;
                  return (
                    <DropdownMenuItem
                      key={kb.id}
                      onSelect={() => switchKb(kb.id)}
                      className={cn(
                        "justify-between gap-2",
                        isActive &&
                          "bg-[#E6F0FF]/70 font-medium text-[#1B5FD6] data-highlighted:bg-[#E6F0FF] data-highlighted:text-[#1B5FD6]",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <SidebarKbModeIcon mode={kb.mode} tone="menu" />
                        <span className="min-w-0 truncate">{kb.name}</span>
                      </span>
                      {isActive && (
                        <Check
                          size={13}
                          className="shrink-0 text-[#3782FF]"
                          aria-hidden="true"
                        />
                      )}
                    </DropdownMenuItem>
                  );
                })
              ) : (
                <div className="px-2.5 py-2 text-[12px] text-[#6B7280]">
                  {loadingKbs ? "正在加载知识库..." : "当前项目暂无知识库"}
                </div>
              )}
            </div>
          </DropdownMenuGroup>
          {canCreateKb && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  setSidebarOpen(false);
                  setCreateKbOpen(true);
                }}
              >
                <Plus size={13} aria-hidden="true" />
                新建知识库
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const renderSidebarUserMenu = (compact = false) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="账号与会话菜单"
        className={cn(
          "group inline-flex cursor-pointer items-center text-white/85 outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#1C1C1D] hover:text-white focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-open:bg-[#1C1C1D] data-open:text-white",
          compact
            ? "size-9 justify-center rounded-[10px]"
            : "h-9 w-full justify-between gap-2 rounded-[8px] px-2",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Avatar size="sm">
            <AvatarFallback className="bg-[#3782FF]/20 font-mono text-[10.5px] font-semibold text-[#93C5FD]">
              {userInitials}
            </AvatarFallback>
          </Avatar>
          {!compact && (
            <span className="flex min-w-0 flex-col text-left leading-tight">
              <span className="truncate text-[12.5px] font-medium text-white">
                {userDisplayName}
              </span>
              <span className="truncate font-mono text-[10.5px] text-white/60 transition-colors group-hover:text-white/80 group-data-[open]:text-white/80">
                {userDisplayEmail}
              </span>
            </span>
          )}
        </span>
        {!compact && (
          <ChevronsUpDown
            size={13}
            className="shrink-0 text-white/60 transition-colors group-hover:text-white/80 group-data-[open]:text-white/80"
            aria-hidden="true"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={compact ? "end" : "start"}
        side={compact ? "right" : "top"}
        className="w-[212px]"
      >
        <div className="px-2.5 py-1.5">
          <div className="truncate text-[12.5px] font-semibold text-[#0F0F10]">
            {userDisplayName}
          </div>
          <div className="truncate font-mono text-[11px] text-[#6B7280]">
            {userDisplayEmail}
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            navigate({ section: "account", wsId: activeWsId });
            setSidebarOpen(false);
          }}
        >
          <UserIcon size={13} aria-hidden="true" />
          账号与会话
        </DropdownMenuItem>
        {(auth.principal?.kind === "session" || auth.status?.authRequired) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onSelect={() => void handleLogout()}>
              <LogOut size={13} aria-hidden="true" />
              退出登录
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const allPrimaryNavGroups: Array<{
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
            navigate({ section: "kbs", wsId: activeWsId });
            setSidebarOpen(false);
          },
        },
        {
          key: "chat",
          label: "跨库智能问答",
          icon: <MessageSquareText size={17} aria-hidden="true" />,
          active: route.section === "chat",
          onClick: () => {
            navigate({ section: "chat", wsId: activeWsId });
            setSidebarOpen(false);
          },
        },
      ],
    },
    {
      label: "项目与系统",
      items: [
        ...(canAccessGovernance
          ? [
              {
                key: "governance" as const,
                label: "项目治理",
                icon: <Shield size={17} aria-hidden="true" />,
                active: route.section === "governance",
                drillDown: true,
                onClick: () => navigateGovView(firstPermittedGovView),
              },
            ]
          : []),
        ...(canAccessSystem
          ? [
              {
                key: "system" as const,
                label: "系统与监控",
                icon: <Activity size={17} aria-hidden="true" />,
                active: route.section === "system",
                onClick: () => {
                  navigate({ section: "system", wsId: activeWsId });
                  setSidebarOpen(false);
                },
              },
            ]
          : []),
      ],
    },
  ];
  const primaryNavGroups = allPrimaryNavGroups.filter(
    (group) => group.items.length > 0,
  );

  const qualityIssueCount =
    kbMeta.driftCount + kbMeta.openFeedbackCount + kbMeta.openProposalCount;

  const allKbNavGroups: Array<{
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
      label: "知识",
      items: [
        {
          key: "wiki",
          label: "知识文档",
          icon: <BookOpen size={16} aria-hidden="true" />,
        },
        {
          key: "ask",
          label: "智能问答",
          icon: <MessageSquareText size={16} aria-hidden="true" />,
        },
      ],
    },
    {
      label: "内容",
      items: [
        ...(canManageProduction
          ? [
              {
                key: "sources" as const,
                label: "资料接入",
                icon: <Database size={16} aria-hidden="true" />,
                badge:
                  kbMeta.sourceCount > 0 ? (
                    <span className="ml-auto rounded-md bg-white/8 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white/65">
                      {kbMeta.sourceCount}
                    </span>
                  ) : undefined,
              },
            ]
          : []),
        ...(canManageProduction || canManageQuality
          ? [
              {
                key: "quality" as const,
                label: "更新与质量",
                icon: <Activity size={16} aria-hidden="true" />,
                dotTone: kbMeta.hasActiveJob
                  ? ("blue" as const)
                  : qualityIssueCount > 0
                    ? ("amber" as const)
                    : undefined,
                badge: kbMeta.hasActiveJob ? (
                  <Loader2
                    size={12}
                    className="ml-auto animate-spin text-[#3782FF]"
                    aria-hidden="true"
                  />
                ) : qualityIssueCount > 0 ? (
                  <span className="ml-auto rounded-md bg-[#F59E0B]/20 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[#F59E0B]">
                    {qualityIssueCount}
                  </span>
                ) : undefined,
              },
            ]
          : []),
      ],
    },
    {
      label: "开发与设置",
      items: [
        {
          key: "integrations",
          label: "API 与 MCP",
          icon: <Workflow size={16} aria-hidden="true" />,
        },
        ...(canManageKbSettings
          ? [
              {
                key: "settings" as const,
                label: "知识库设置",
                icon: <Settings size={16} aria-hidden="true" />,
              },
            ]
          : []),
      ],
    },
  ];
  const kbNavGroups = allKbNavGroups.filter((group) => group.items.length > 0);

  const govNavGroups = [
    {
      label: "访问控制",
      items: [
        ...(hasPermission("member:manage")
          ? [
              {
                key: "members" as GovernanceSubView,
                label: "成员与权限 (RBAC)",
                icon: <Users size={16} aria-hidden="true" />,
              },
            ]
          : []),
        ...(hasPermission("apikey:manage")
          ? [
              {
                key: "api-keys" as GovernanceSubView,
                label: "API 密钥",
                icon: <KeyRound size={16} aria-hidden="true" />,
              },
            ]
          : []),
      ],
    },
    {
      label: "安全与项目",
      items: [
        ...(hasPermission("audit:read")
          ? [
              {
                key: "audit" as GovernanceSubView,
                label: "审计日志",
                icon: <ScrollText size={16} aria-hidden="true" />,
              },
            ]
          : []),
        ...(hasPermission("workspace:update") ||
        hasPermission("workspace:delete")
          ? [
              {
                key: "settings" as GovernanceSubView,
                label: "项目设置",
                icon: <Settings size={16} aria-hidden="true" />,
              },
            ]
          : []),
      ],
    },
  ].filter((group) => group.items.length > 0);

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
    (!route.wikiMode || route.wikiMode === "docs") &&
    activeDetailKb !== null;

  const renderExpandedSidebar = (inMobileSheet: boolean) => (
    <div className="flex h-full flex-col">
      {sidebarMode === "primary" ? (
        <>
          <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border px-4">
            <div className="flex items-center gap-2.5">
              <BrandEmblem size={26} />
              <span className="text-[15px] font-semibold tracking-tight text-white">
                OKF-KB
              </span>
            </div>

            {inMobileSheet ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                onClick={() => setSidebarOpen(false)}
                aria-label="关闭侧边导航栏"
              >
                <X size={16} aria-hidden="true" />
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                      onClick={() => setSidebarCollapsed(true)}
                      aria-label="收起左侧菜单栏"
                    >
                      <PanelLeftClose size={15} aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>收起菜单栏</TooltipContent>
              </Tooltip>
            )}
          </div>

          <div className="border-b border-sidebar-border px-3 py-2.5">
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="切换当前项目"
                className="group flex h-9 w-full items-center justify-between gap-2 rounded-[8px] px-2.5 text-[13.5px] font-medium text-white outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#1C1C1D] hover:text-white focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-open:bg-[#1C1C1D] data-open:text-white"
              >
                <span className="min-w-0 truncate">
                  {activeWorkspace?.name ?? "默认项目"}
                </span>
                <ChevronsUpDown
                  size={14}
                  className="shrink-0 text-white/60 transition-colors group-hover:text-white/80 group-data-[open]:text-white/80"
                  aria-hidden="true"
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-[224px]">
                {workspaceItems.map((ws) => {
                  const isActive =
                    ws.value === (activeWorkspace?.id ?? activeWsId);
                  return (
                    <DropdownMenuItem
                      key={ws.value}
                      onSelect={() => switchWorkspace(ws.value)}
                      className={cn(
                        "justify-between gap-2",
                        isActive &&
                          "bg-[#E6F0FF]/70 font-medium text-[#1B5FD6] data-highlighted:bg-[#E6F0FF] data-highlighted:text-[#1B5FD6]",
                      )}
                    >
                      <span className="min-w-0 truncate">{ws.label}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {ws.role && (
                          <Badge
                            variant={isActive ? "accent" : "secondary"}
                            className="px-1.5 py-0 text-[10.5px]"
                          >
                            {ROLE_LABELS[ws.role]}
                          </Badge>
                        )}
                        {isActive && (
                          <Check
                            size={13}
                            className="shrink-0 text-[#3782FF]"
                            aria-hidden="true"
                          />
                        )}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
                {canCreateWorkspace && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={() => {
                        setSidebarOpen(false);
                        setCreateProjectOpen(true);
                      }}
                    >
                      <Plus size={13} aria-hidden="true" />
                      新建项目
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <nav
              aria-label="项目主导航"
              className="flex flex-col gap-5 px-3 py-4"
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
          </ScrollArea>

          <div className="flex flex-col gap-1 border-t border-sidebar-border p-2.5">
            {renderSidebarUserMenu(false)}
            <ConnectionPopover
              tone="sidebar"
              health={health}
              healthError={healthError}
              checkingHealth={checkingHealth}
              lastCheckedAt={healthCheckedAt}
              onRecheck={() => void runHealthCheck()}
              onOpenSystemMonitor={
                canAccessSystem ? openSystemMonitor : undefined
              }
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
                navigate({ section: "kbs", wsId: activeWsId });
                setSidebarOpen(false);
              }}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>返回知识库体系</span>
            </Button>

            {inMobileSheet ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                onClick={() => setSidebarOpen(false)}
                aria-label="关闭侧边导航栏"
              >
                <X size={16} aria-hidden="true" />
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                      onClick={() => setSidebarCollapsed(true)}
                      aria-label="收起左侧菜单栏"
                    >
                      <PanelLeftClose size={15} aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>收起菜单栏</TooltipContent>
              </Tooltip>
            )}
          </div>

          <div className="border-b border-sidebar-border px-3 py-2.5">
            {renderKbSwitcher(false)}
          </div>

          <ScrollArea className="min-h-0 flex-1">
            <nav
              aria-label="知识库二级导航"
              className="flex flex-col gap-5 px-3 py-4"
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
          </ScrollArea>

          <div className="flex flex-col gap-1 border-t border-sidebar-border p-2.5">
            {renderSidebarUserMenu(false)}
            <ConnectionPopover
              tone="sidebar"
              health={health}
              healthError={healthError}
              checkingHealth={checkingHealth}
              lastCheckedAt={healthCheckedAt}
              onRecheck={() => void runHealthCheck()}
              onOpenSystemMonitor={
                canAccessSystem ? openSystemMonitor : undefined
              }
            />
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
                navigate({ section: "kbs", wsId: activeWsId });
                setSidebarOpen(false);
              }}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>返回工作台</span>
            </Button>

            {inMobileSheet ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                onClick={() => setSidebarOpen(false)}
                aria-label="关闭侧边导航栏"
              >
                <X size={16} aria-hidden="true" />
              </Button>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                      onClick={() => setSidebarCollapsed(true)}
                      aria-label="收起左侧菜单栏"
                    >
                      <PanelLeftClose size={15} aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>收起菜单栏</TooltipContent>
              </Tooltip>
            )}
          </div>

          <div className="flex items-center gap-2.5 border-b border-sidebar-border px-4 py-3">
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

          <ScrollArea className="min-h-0 flex-1">
            <nav
              aria-label="项目治理二级导航"
              className="flex flex-col gap-5 px-3 py-4"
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
          </ScrollArea>

          <div className="flex flex-col gap-1 border-t border-sidebar-border p-2.5">
            {renderSidebarUserMenu(false)}
            <ConnectionPopover
              tone="sidebar"
              health={health}
              healthError={healthError}
              checkingHealth={checkingHealth}
              lastCheckedAt={healthCheckedAt}
              onRecheck={() => void runHealthCheck()}
              onOpenSystemMonitor={
                canAccessSystem ? openSystemMonitor : undefined
              }
            />
          </div>
        </>
      )}
    </div>
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-white">
      {!isImmersive && (
        <>
          <aside
            data-chrome="dark"
            className={cn(
              "hidden h-full shrink-0 flex-col border-r border-[#262626] bg-[#0F0F10] text-sidebar-foreground transition-[width] duration-150 ease-out min-[861px]:flex",
              sidebarCollapsed ? "w-[64px]" : "w-[240px]",
            )}
          >
            {sidebarCollapsed ? (
              <div className="flex h-full flex-col items-center py-3">
                {sidebarMode === "primary" ? (
                  <div className="flex h-9 w-full items-center justify-center">
                    <BrandEmblem size={26} />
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
                            navigate({ section: "kbs", wsId: activeWsId })
                          }
                          aria-label={
                            sidebarMode === "kb"
                              ? "返回知识库体系"
                              : "返回工作台"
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
                          className="size-9 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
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

                <div className="my-2 h-px w-8 bg-[#262626]" />

                {sidebarMode === "kb" && (
                  <>
                    {renderKbSwitcher(true)}
                    <div className="my-2 h-px w-8 bg-[#262626]" />
                  </>
                )}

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
                                  "size-9 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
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
                                    "size-9 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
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

                <div className="flex flex-col items-center gap-1.5 border-t border-[#262626] pt-2.5">
                  {renderSidebarUserMenu(true)}
                  <ConnectionPopover
                    tone="sidebar"
                    compact
                    health={health}
                    healthError={healthError}
                    checkingHealth={checkingHealth}
                    lastCheckedAt={healthCheckedAt}
                    onRecheck={() => void runHealthCheck()}
                    onOpenSystemMonitor={
                      canAccessSystem ? openSystemMonitor : undefined
                    }
                  />
                </div>
              </div>
            ) : (
              renderExpandedSidebar(false)
            )}
          </aside>

          <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
            <SheetContent
              side="left"
              showCloseButton={false}
              data-chrome="dark"
              className="w-[260px] gap-0 border-r border-[#262626] bg-[#0F0F10] p-0 text-sidebar-foreground sm:max-w-[260px]"
            >
              <SheetTitle className="sr-only">项目导航栏</SheetTitle>
              <SheetDescription className="sr-only">
                切换项目空间与控制台功能模块
              </SheetDescription>
              {renderExpandedSidebar(true)}
            </SheetContent>
          </Sheet>
        </>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {!isImmersive &&
          ((route.section === "chat" && !route.shareToken) ||
            (route.section === "kb" && route.kbView === "ask")) && (
            <div className="hidden h-11 shrink-0 items-center justify-between border-b border-[#EAECEF] bg-white px-3.5 max-[860px]:flex">
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={openMobileNav}
                aria-label="打开项目导航栏"
              >
                <Menu size={18} aria-hidden="true" />
              </Button>
              <span className="truncate text-[13.5px] font-semibold text-[#0F0F10]">
                {route.section === "kb"
                  ? (activeDetailKb?.name ?? "智能问答")
                  : (activeWorkspace?.name ?? "跨库智能问答")}
              </span>
              <span className="size-7" aria-hidden="true" />
            </div>
          )}

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          <MobileNavProvider onOpen={isImmersive ? null : openMobileNav}>
            <ErrorBoundary
              resetKey={`${route.section}:${activeWsId}:${route.section === "kb" ? `${route.kbId}:${route.kbView}` : route.section === "governance" ? route.govView : ""}`}
            >
              <Suspense fallback={<ViewLoadingFallback />}>
                {route.section === "account" ? (
                  <AccountView
                    config={config}
                    onBackToWorkspace={() =>
                      navigate({ section: "kbs", wsId: activeWsId })
                    }
                    onSignedOut={() => {
                      if (auth.status?.authRequired) {
                        navigate({ section: "login" }, true);
                      }
                    }}
                    onNotify={notify}
                  />
                ) : route.section === "kbs" ? (
                  <KnowledgeBaseListView
                    config={config}
                    workspace={activeWorkspace}
                    refreshTick={overviewTick}
                    onOpenCreateKb={() => {
                      if (!canCreateKb) {
                        notify("当前角色没有创建知识库的权限", "error");
                        return;
                      }
                      setCreateKbOpen(true);
                    }}
                    onEnterKb={(kbId, view) =>
                      navigate({
                        section: "kb",
                        wsId: activeWsId,
                        kbId,
                        kbView: view ?? "wiki",
                      })
                    }
                    onKbsChanged={reloadKbs}
                    onNotify={notify}
                  />
                ) : route.section === "kb" ? (
                  activeDetailKb ? (
                    <KnowledgeBaseDetailView
                      key={activeDetailKb.id}
                      config={config}
                      workspace={activeWorkspace}
                      kb={activeDetailKb}
                      kbs={kbs}
                      kbStats={{
                        pageCount: kbMeta.pageCount,
                        sourceCount: kbMeta.sourceCount,
                      }}
                      activeView={route.kbView}
                      wikiMode={route.wikiMode ?? "docs"}
                      searchQuery={route.searchQuery}
                      requestedPage={route.page}
                      requestedSection={route.pageSection}
                      openProvenance={route.openProvenance}
                      focusSync={route.focusSync}
                      highlightFeedbackId={route.feedbackId ?? null}
                      requestedSessionId={route.sessionId}
                      immersive={isImmersive}
                      onToggleImmersive={() =>
                        setImmersiveReader((prev) => !prev)
                      }
                      onNavigateView={navigateKbView}
                      onChangeWikiMode={(mode, query) =>
                        navigate({
                          section: "kb",
                          wsId: activeWsId,
                          kbId: activeDetailKb.id,
                          kbView: "wiki",
                          wikiMode: mode === "docs" ? undefined : mode,
                          searchQuery:
                            mode === "search" ? query || undefined : undefined,
                          page: mode === "docs" ? route.page : undefined,
                          pageSection:
                            mode === "docs" ? route.pageSection : undefined,
                        })
                      }
                      onSyncSearchQuery={(query) => {
                        const normalized = query.trim() || undefined;
                        if (route.searchQuery === normalized) return;
                        navigate(
                          {
                            section: "kb",
                            wsId: activeWsId,
                            kbId: activeDetailKb.id,
                            kbView: "wiki",
                            wikiMode: "search",
                            searchQuery: normalized,
                          },
                          true,
                        );
                      }}
                      onSyncAskSession={(sessionId, replace) =>
                        navigate(
                          {
                            section: "kb",
                            wsId: activeWsId,
                            kbId: activeDetailKb.id,
                            kbView: "ask",
                            sessionId,
                          },
                          replace,
                        )
                      }
                      onExpandToCrossKbChat={(kbId) =>
                        navigate({
                          section: "chat",
                          wsId: activeWsId,
                          kbId,
                        })
                      }
                      onOpenGovernanceApiKeys={() =>
                        navigate({
                          section: "governance",
                          wsId: activeWsId,
                          govView: "api-keys",
                        })
                      }
                      onOpenWikiPage={(page, section, openProv) =>
                        navigate({
                          section: "kb",
                          wsId: activeWsId,
                          kbId: activeDetailKb.id,
                          kbView: "wiki",
                          page,
                          pageSection: section,
                          openProvenance: openProv ? true : undefined,
                        })
                      }
                      onOpenExternalWikiPage={openKbPageFromAnywhere}
                      onNavigateQuality={(feedbackId) =>
                        navigate({
                          section: "kb",
                          wsId: activeWsId,
                          kbId: activeDetailKb.id,
                          kbView: "quality",
                          feedbackId,
                        })
                      }
                      onNavigateSources={(focus) =>
                        navigate({
                          section: "kb",
                          wsId: activeWsId,
                          kbId: activeDetailKb.id,
                          kbView: "sources",
                          focusSync: focus ? true : undefined,
                        })
                      }
                      onOpenExternalKbQuality={(kbId, feedbackId) =>
                        navigate({
                          section: "kb",
                          wsId: activeWsId,
                          kbId,
                          kbView: "quality",
                          feedbackId,
                        })
                      }
                      onOpenExternalKbSources={(kbId) =>
                        navigate({
                          section: "kb",
                          wsId: activeWsId,
                          kbId,
                          kbView: "sources",
                        })
                      }
                      onSyncWikiPath={(pagePath) => {
                        if (route.page === pagePath && !route.openProvenance) {
                          return;
                        }
                        navigate(
                          {
                            section: "kb",
                            wsId: activeWsId,
                            kbId: activeDetailKb.id,
                            kbView: "wiki",
                            page: pagePath,
                            openProvenance:
                              route.page === pagePath
                                ? route.openProvenance
                                : undefined,
                          },
                          !route.page || route.page === pagePath,
                        );
                      }}
                      onOpenFeedbackCountChange={(count) =>
                        setKbMeta((prev) =>
                          prev.openFeedbackCount === count
                            ? prev
                            : { ...prev, openFeedbackCount: count },
                        )
                      }
                      onOpenProposalCountChange={(count) =>
                        setKbMeta((prev) =>
                          prev.openProposalCount === count
                            ? prev
                            : { ...prev, openProposalCount: count },
                        )
                      }
                      onKbUpdated={async () => {
                        await reloadKbs();
                        refreshKbBadges();
                      }}
                      onKbDeleted={async () => {
                        await reloadKbs();
                        navigate({ section: "kbs", wsId: activeWsId });
                      }}
                      onBadgesChanged={refreshKbBadges}
                      onNotify={notify}
                    />
                  ) : loadingKbs ? (
                    <PageShell>
                      <PageHeader title="正在加载知识库..." />
                      <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-8 py-8">
                        <Skeleton className="h-7 w-56" />
                        <Skeleton className="h-4 w-full" />
                        <Skeleton className="h-4 w-5/6" />
                        <Skeleton className="h-4 w-2/3" />
                      </div>
                    </PageShell>
                  ) : (
                    <PageShell>
                      <PageHeader title="知识库不存在" />
                      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-white p-8 text-center">
                        <p className="m-0 text-sm text-[#6B7280]">
                          未找到该知识库，可能已被删除或您没有访问权限。
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            navigate({ section: "kbs", wsId: activeWsId })
                          }
                        >
                          返回知识库体系
                        </Button>
                      </div>
                    </PageShell>
                  )
                ) : route.section === "chat" ? (
                  <CrossKbChatView
                    config={config}
                    workspace={activeWorkspace}
                    kbs={kbs}
                    requestedKbId={route.kbId}
                    requestedSessionId={route.sessionId}
                    shareToken={route.shareToken}
                    onSyncChatRoute={(next, replace) =>
                      navigate(
                        {
                          section: "chat",
                          wsId: activeWsId,
                          kbId: next.kbId,
                          sessionId: next.sessionId,
                        },
                        replace,
                      )
                    }
                    onExitSharedView={() =>
                      navigate({ section: "chat", wsId: activeWsId })
                    }
                    onJumpToCitation={openKbPageFromAnywhere}
                    onJumpToKbJobs={(kbId, feedbackId) =>
                      navigate({
                        section: "kb",
                        wsId: activeWsId,
                        kbId,
                        kbView: "quality",
                        feedbackId,
                      })
                    }
                    onJumpToKbSources={(kbId) =>
                      navigate({
                        section: "kb",
                        wsId: activeWsId,
                        kbId,
                        kbView: "sources",
                      })
                    }
                    onOpenCreateKb={() => {
                      if (!canCreateKb) {
                        notify("当前角色没有创建知识库的权限", "error");
                        return;
                      }
                      setCreateKbOpen(true);
                    }}
                    onNotify={notify}
                  />
                ) : route.section === "governance" ? (
                  canAccessGovernance ? (
                    <ProjectGovernanceView
                      config={config}
                      workspace={activeWorkspace}
                      kbs={kbs}
                      activeView={route.govView}
                      onOpenKbIntegrations={() => {
                        const firstKb = kbs[0];
                        if (firstKb) {
                          navigate({
                            section: "kb",
                            wsId: activeWsId,
                            kbId: firstKb.id,
                            kbView: "integrations",
                          });
                        } else {
                          navigate({ section: "kbs", wsId: activeWsId });
                        }
                      }}
                      onWorkspaceUpdated={async () => {
                        await reloadWorkspaces();
                      }}
                      onWorkspaceDeleted={async () => {
                        const deletedId = activeWorkspace?.id;
                        const freshList = await reloadWorkspaces();
                        const nextWs =
                          freshList.find((w) => w.id !== deletedId) ??
                          freshList[0];
                        if (nextWs) {
                          navigate({ section: "kbs", wsId: nextWs.id }, true);
                        }
                      }}
                      onNotify={notify}
                    />
                  ) : (
                    <PageShell>
                      <PageHeader
                        icon={<Shield size={16} />}
                        title="项目治理"
                      />
                      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-white p-8 text-center">
                        <p className="m-0 text-sm text-[#6B7280]">
                          当前角色没有项目治理权限，请联系项目管理员。
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            navigate({ section: "kbs", wsId: activeWsId })
                          }
                        >
                          返回知识库体系
                        </Button>
                      </div>
                    </PageShell>
                  )
                ) : canAccessSystem ? (
                  <SystemMonitorView
                    config={config}
                    health={health}
                    healthError={healthError}
                    checkingHealth={checkingHealth}
                    lastCheckedAt={healthCheckedAt}
                    onSaveConfig={onSaveConfig}
                    onRecheckHealth={() => void runHealthCheck()}
                  />
                ) : (
                  <PageShell>
                    <PageHeader
                      icon={<Activity size={16} />}
                      title="系统与监控"
                    />
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-white p-8 text-center">
                      <p className="m-0 text-sm text-[#6B7280]">
                        当前角色没有系统与监控访问权限，请联系项目管理员。
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          navigate({ section: "kbs", wsId: activeWsId })
                        }
                      >
                        返回知识库体系
                      </Button>
                    </div>
                  </PageShell>
                )}
              </Suspense>
            </ErrorBoundary>
          </MobileNavProvider>
        </main>
      </div>

      <Dialog open={createProjectOpen} onOpenChange={setCreateProjectOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>新建项目</DialogTitle>
              <DialogDescription>
                按项目隔离知识库、成员权限与 API 密钥。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭新建项目弹窗"
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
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
                  type="button"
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
                  type="button"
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
              <DialogClose
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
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
                在项目「{activeWorkspace?.name ?? "默认项目"}」下新建知识库。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭新建知识库弹窗"
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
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
                    type="button"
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
                  type="button"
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
              <DialogClose
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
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

export function App() {
  const [config, setConfig] = useState<ApiConfig>(() => loadInitialConfig());
  const [route, setRoute] = useState<AppRoute>(() =>
    parseAppRoute(
      window.location.pathname,
      window.location.search,
      window.localStorage.getItem(STORAGE_WS_KEY) ?? "ws-default",
    ),
  );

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

  const handleUnauthorized = useCallback(() => {
    const currentUrl = sanitizeRedirectPath(
      `${window.location.pathname}${window.location.search}`,
    );
    navigate({ section: "login", redirect: currentUrl }, true);
  }, [navigate]);

  const handleSaveConfig = useCallback((next: ApiConfig) => {
    setConfig(next);
    window.localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(next));
    notifyToast("已更新 API 连接配置", "success");
  }, []);

  return (
    <AuthProvider config={config} onUnauthorized={handleUnauthorized}>
      <AppContent
        config={config}
        route={route}
        navigate={navigate}
        onSaveConfig={handleSaveConfig}
      />
    </AuthProvider>
  );
}
