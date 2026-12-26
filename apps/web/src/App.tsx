import {
  Activity,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Shield,
  SquarePen,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createKb,
  createWorkspace,
  getHealthReady,
  listKbs,
  listWorkspaces,
} from "@/api";
import { ConnectionPopover } from "@/components/ConnectionPopover";
import { Button } from "@/components/ui/button";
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
  type GovernanceTab,
  type KbDetailTab,
  parseAppRoute,
} from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  HealthReadyResponse,
  KnowledgeBase,
  KnowledgeBaseMode,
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

function loadInitialSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
}

const KB_MODE_ITEMS = [
  { value: "hybrid", label: "混合库 (hybrid)" },
  { value: "docs", label: "文档库 (docs)" },
  { value: "code", label: "代码库 (code)" },
];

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

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    loadInitialSidebarCollapsed(),
  );
  const [kbTreeOpen, setKbTreeOpen] = useState(true);
  const [immersiveReader, setImmersiveReader] = useState(false);

  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDesc, setNewProjectDesc] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);

  const [createKbOpen, setCreateKbOpen] = useState(false);
  const [newKbName, setNewKbName] = useState("");
  const [newKbMode, setNewKbMode] = useState<KnowledgeBaseMode>("hybrid");
  const [newKbLang, setNewKbLang] = useState("zh-CN");
  const [newKbDesc, setNewKbDesc] = useState("");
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
    if (next.section !== "kb-detail" || next.kbTab !== "wiki") {
      setImmersiveReader(false);
    }
    setRoute(next);
  }, []);

  useEffect(() => {
    const canonical = buildAppUrl(route);
    const current = `${window.location.pathname}${window.location.search}`;
    if (window.location.pathname === "/" || current === "/") {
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
    if (route.section !== "kb-detail") return null;
    return kbs.find((k) => k.id === route.kbId) ?? null;
  }, [route, kbs]);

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
      setCreateKbOpen(false);
      await reloadKbs();
      navigate({
        section: "kb-detail",
        wsId: activeWorkspace.id,
        kbId: created.id,
        kbTab: "sources",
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
      section: "kb-detail",
      wsId: route.wsId,
      kbId,
      kbTab: "wiki",
      page,
      pageSection: section,
    });
  };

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

  const toggleSidebar = () => {
    if (window.innerWidth <= 860) {
      setSidebarOpen((prev) => !prev);
    } else {
      setSidebarCollapsed((prev) => !prev);
    }
  };

  const sidebarToggleButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleSidebar}
            aria-label={sidebarCollapsed ? "展开左侧菜单栏" : "收起左侧菜单栏"}
            aria-expanded={!sidebarCollapsed}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={15} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={15} aria-hidden="true" />
            )}
          </Button>
        }
      />
      <TooltipContent>
        {sidebarCollapsed ? "展开左侧菜单" : "收起左侧菜单"}
      </TooltipContent>
    </Tooltip>
  );

  const navItems: Array<{
    key: "kbs" | "chat" | "governance" | "system";
    label: string;
    icon: React.ReactNode;
    active: boolean;
    onClick: () => void;
  }> = [
    {
      key: "kbs",
      label: "知识库体系",
      icon: <FolderKanban size={15} aria-hidden="true" />,
      active: route.section === "kbs",
      onClick: () => {
        navigate({ section: "kbs", wsId: route.wsId });
        setSidebarOpen(false);
      },
    },
    {
      key: "chat",
      label: "跨库智能问答",
      icon: <MessageSquareText size={15} aria-hidden="true" />,
      active: route.section === "chat",
      onClick: () => {
        navigate({ section: "chat", wsId: route.wsId });
        setSidebarOpen(false);
      },
    },
    {
      key: "governance",
      label: "项目治理",
      icon: <Shield size={15} aria-hidden="true" />,
      active: route.section === "governance",
      onClick: () => {
        navigate({
          section: "governance",
          wsId: route.wsId,
          govTab: "members",
        });
        setSidebarOpen(false);
      },
    },
    {
      key: "system",
      label: "系统与监控",
      icon: <Activity size={15} aria-hidden="true" />,
      active: route.section === "system",
      onClick: () => {
        navigate({ section: "system", wsId: route.wsId });
        setSidebarOpen(false);
      },
    },
  ];

  const isImmersive =
    immersiveReader &&
    route.section === "kb-detail" &&
    route.kbTab === "wiki" &&
    activeDetailKb !== null;

  return (
    <div
      className={cn(
        "flex h-full w-full overflow-hidden",
        isImmersive ? "bg-card" : "bg-[#0F0F10]",
      )}
    >
      {!isImmersive && (
        <aside
          data-chrome="dark"
          className={cn(
            "flex h-full shrink-0 flex-col bg-[#0F0F10] text-sidebar-foreground transition-[width,transform] duration-150 ease-out max-[860px]:fixed max-[860px]:inset-y-0 max-[860px]:left-0 max-[860px]:z-35 max-[860px]:w-[232px] max-[860px]:border-r max-[860px]:border-[#262626]",
            sidebarCollapsed ? "min-[861px]:w-[56px]" : "min-[861px]:w-[232px]",
            sidebarOpen
              ? "max-[860px]:translate-x-0"
              : "max-[860px]:-translate-x-full",
          )}
        >
          {sidebarCollapsed ? (
            <div className="hidden h-full flex-col items-center py-2 min-[861px]:flex">
              <div className="flex h-9 w-full items-center justify-center">
                <svg
                  width="22"
                  height="22"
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
                  <rect
                    x="6.5"
                    y="7.5"
                    width="7.5"
                    height="17"
                    rx="2.5"
                    fill="#3782FF"
                  />
                  <circle cx="21" cy="11.5" r="3.5" fill="#FFFFFF" />
                  <circle cx="21" cy="20.5" r="3.5" fill="#00C352" />
                  <path
                    d="M14 11.5H17.5M14 20.5H17.5"
                    stroke="#3E3E3F"
                    strokeWidth="1.65"
                    strokeLinecap="round"
                  />
                </svg>
              </div>

              <div className="mt-1 flex flex-col items-center gap-1.5">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
                        onClick={() => setSidebarCollapsed(false)}
                        aria-label="展开侧边菜单"
                      >
                        <PanelLeftOpen size={15} aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent side="right">展开菜单栏</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 border border-[#303032] bg-[#161617] text-white hover:bg-[#262626]"
                        onClick={() => setCreateKbOpen(true)}
                        aria-label="新建知识库"
                      >
                        <SquarePen size={14} aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent side="right">新建知识库</TooltipContent>
                </Tooltip>
              </div>

              <div className="my-2.5 h-px w-6 bg-[#262626]" />

              <nav
                aria-label="折叠导航菜单"
                className="flex flex-1 flex-col items-center gap-1"
              >
                {navItems.map((item) => (
                  <Tooltip key={item.key}>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={item.label}
                          className={cn(
                            "size-8 rounded-lg border border-transparent text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
                            item.active &&
                              "border-[#303032] bg-[#1C1C1D] text-white [&>svg]:text-[#3782FF]",
                          )}
                          onClick={item.onClick}
                        >
                          {item.icon}
                        </Button>
                      }
                    />
                    <TooltipContent side="right">{item.label}</TooltipContent>
                  </Tooltip>
                ))}
              </nav>

              <div className="flex flex-col items-center gap-2 pt-2">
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
              </div>
            </div>
          ) : null}

          <div
            className={cn(
              "flex h-full flex-col",
              sidebarCollapsed && "min-[861px]:hidden",
            )}
          >
            <div className="flex h-11 shrink-0 items-center gap-1 px-2.5 pt-1">
              <svg
                width="20"
                height="20"
                viewBox="0 0 32 32"
                fill="none"
                className="shrink-0"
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
                <rect
                  x="6.5"
                  y="7.5"
                  width="7.5"
                  height="17"
                  rx="2.5"
                  fill="#3782FF"
                />
                <circle cx="21" cy="11.5" r="3.5" fill="#FFFFFF" />
                <circle cx="21" cy="20.5" r="3.5" fill="#00C352" />
                <path
                  d="M14 11.5H17.5M14 20.5H17.5"
                  stroke="#3E3E3F"
                  strokeWidth="1.65"
                  strokeLinecap="round"
                />
              </svg>

              <div className="min-w-0 flex-1">
                <Select
                  items={workspaceItems}
                  value={activeWorkspace?.id ?? route.wsId}
                  onValueChange={(val) => {
                    if (typeof val === "string" && val) switchWorkspace(val);
                  }}
                >
                  <SelectTrigger
                    tone="sidebar"
                    aria-label="切换当前项目"
                    className="h-7 border-transparent bg-transparent px-1.5 text-[13px] font-semibold hover:bg-[#1C1C1D]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {workspaceItems.map((ws) => (
                      <SelectItem key={ws.value} value={ws.value}>
                        {ws.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 border border-[#303032] bg-[#161617] text-white hover:bg-[#262626]"
                      onClick={() => setCreateKbOpen(true)}
                      aria-label="新建知识库"
                    >
                      <SquarePen size={13} aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>新建知识库</TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white max-[860px]:hidden"
                      onClick={() => setSidebarCollapsed(true)}
                      aria-label="收起侧边菜单"
                    >
                      <PanelLeftClose size={14} aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>收起菜单栏</TooltipContent>
              </Tooltip>

              <Button
                variant="ghost"
                size="icon-sm"
                className="hidden size-7 text-sidebar-muted hover:bg-[#262626] hover:text-white max-[860px]:inline-flex"
                onClick={() => setSidebarOpen(false)}
                aria-label="关闭侧边栏"
              >
                <X size={15} aria-hidden="true" />
              </Button>
            </div>

            <nav
              aria-label="项目主导航"
              className="flex flex-col gap-0.5 px-2 pt-2"
            >
              {navItems.map((item) => (
                <Button
                  key={item.key}
                  variant="ghost"
                  className={cn(
                    "h-7 w-full justify-start gap-2 rounded-lg border border-transparent px-2 text-[13px] font-medium text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
                    item.active &&
                      "border-[#303032] bg-[#1C1C1D] text-white [&>svg]:text-[#3782FF]",
                  )}
                  onClick={item.onClick}
                >
                  {item.icon}
                  <span className="min-w-0 flex-1 truncate text-left">
                    {item.label}
                  </span>
                </Button>
              ))}
            </nav>

            <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-hidden px-2">
              <Collapsible
                open={kbTreeOpen}
                onOpenChange={setKbTreeOpen}
                className="flex min-h-0 flex-1 flex-col border-0 bg-transparent"
              >
                <div className="flex items-center justify-between gap-1 px-1 py-1">
                  <CollapsibleTrigger className="flex-1 rounded-md px-1 py-0.5 text-[11px] font-medium text-white/55 hover:bg-[#1C1C1D] hover:text-white/90">
                    {kbTreeOpen ? (
                      <ChevronDown size={12} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={12} aria-hidden="true" />
                    )}
                    <span>项目知识库</span>
                    <span className="ml-1 font-mono text-[10px] tabular-nums text-white/40">
                      {kbs.length}
                    </span>
                  </CollapsibleTrigger>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-5 text-white/50 hover:bg-[#1C1C1D] hover:text-white"
                    onClick={() => setCreateProjectOpen(true)}
                    aria-label="新建项目"
                  >
                    <Plus size={12} aria-hidden="true" />
                  </Button>
                </div>

                <CollapsiblePanel className="min-h-0 flex-1 overflow-y-auto border-0 bg-transparent p-0">
                  {kbs.length === 0 ? (
                    <div className="px-2 py-2 text-xs text-white/40">
                      暂无知识库
                    </div>
                  ) : (
                    <div className="flex flex-col gap-0.5 pt-0.5 pb-2">
                      {kbs.map((kb) => {
                        const isActiveKb =
                          route.section === "kb-detail" && route.kbId === kb.id;
                        const pageCount = kb.pageCount ?? 0;
                        return (
                          <Button
                            key={kb.id}
                            variant="ghost"
                            className={cn(
                              "h-7 w-full justify-start gap-2 rounded-lg border border-transparent px-2 text-[13px] font-normal text-white/75 hover:bg-[#1C1C1D] hover:text-white",
                              isActiveKb &&
                                "border-[#303032] bg-[#1C1C1D] font-medium text-white",
                            )}
                            onClick={() => {
                              navigate({
                                section: "kb-detail",
                                wsId: route.wsId,
                                kbId: kb.id,
                                kbTab: pageCount > 0 ? "wiki" : "sources",
                              });
                              setSidebarOpen(false);
                            }}
                          >
                            <span
                              className="size-1.5 shrink-0 rounded-full"
                              style={{
                                backgroundColor:
                                  pageCount > 0 ? "#00C352" : "#3782FF",
                              }}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-left">
                              {kb.name}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-white/45">
                              {pageCount}
                            </span>
                          </Button>
                        );
                      })}
                    </div>
                  )}
                </CollapsiblePanel>
              </Collapsible>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-[#1E1E20] px-2.5 py-2.5">
              <ConnectionPopover
                tone="sidebar"
                config={config}
                health={health}
                healthError={healthError}
                checkingHealth={checkingHealth}
                onSave={handleSaveConfig}
                onRecheck={() => void runHealthCheck()}
              />
              <div className="flex items-center justify-between px-1 text-[11px] text-white/45">
                <span className="font-mono">OKF-KB · v0.3</span>
              </div>
            </div>
          </div>
        </aside>
      )}

      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card",
          !isImmersive &&
            "my-2 mr-2 ml-0 rounded-xl border border-[#262626] shadow-sm max-[860px]:m-0 max-[860px]:rounded-none max-[860px]:border-0",
        )}
      >
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {route.section === "kbs" ? (
            <KnowledgeBaseListView
              config={config}
              workspace={activeWorkspace}
              refreshTick={overviewTick}
              sidebarToggle={sidebarToggleButton}
              onOpenCreateKb={() => setCreateKbOpen(true)}
              onEnterKb={(kbId, tab) =>
                navigate({
                  section: "kb-detail",
                  wsId: route.wsId,
                  kbId,
                  kbTab: tab ?? "wiki",
                })
              }
              onKbsChanged={reloadKbs}
              onNotify={notify}
            />
          ) : route.section === "kb-detail" ? (
            activeDetailKb ? (
              <KnowledgeBaseDetailView
                config={config}
                workspace={activeWorkspace}
                kb={activeDetailKb}
                activeTab={route.kbTab}
                requestedPage={route.page}
                requestedSection={route.pageSection}
                immersive={isImmersive}
                sidebarToggle={sidebarToggleButton}
                onToggleImmersive={() => setImmersiveReader((prev) => !prev)}
                onChangeTab={(kbTab: KbDetailTab) =>
                  navigate({
                    ...route,
                    kbTab,
                    page: kbTab === "wiki" ? route.page : undefined,
                    pageSection:
                      kbTab === "wiki" ? route.pageSection : undefined,
                  })
                }
                onBackToList={() =>
                  navigate({ section: "kbs", wsId: route.wsId })
                }
                onOpenWikiPage={(page, section) =>
                  navigate({
                    section: "kb-detail",
                    wsId: route.wsId,
                    kbId: activeDetailKb.id,
                    kbTab: "wiki",
                    page,
                    pageSection: section,
                  })
                }
                onKbUpdated={reloadKbs}
                onKbDeleted={async () => {
                  await reloadKbs();
                  navigate({ section: "kbs", wsId: route.wsId });
                }}
                onNotify={notify}
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <p className="m-0 text-sm text-muted-foreground">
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
              sidebarToggle={sidebarToggleButton}
              onJumpToCitation={openKbPageFromAnywhere}
              onNotify={notify}
            />
          ) : route.section === "governance" ? (
            <ProjectGovernanceView
              config={config}
              workspace={activeWorkspace}
              kbs={kbs}
              activeTab={route.govTab}
              sidebarToggle={sidebarToggleButton}
              onChangeTab={(govTab: GovernanceTab) =>
                navigate({
                  section: "governance",
                  wsId: route.wsId,
                  govTab,
                })
              }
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
              sidebarToggle={sidebarToggleButton}
              onSaveConfig={handleSaveConfig}
              onRecheckHealth={() => void runHealthCheck()}
              onSelectWorkspace={switchWorkspace}
              onReloadWorkspaces={reloadWorkspaces}
              onNotify={notify}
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
                placeholder="例如：支付核心研发平台"
                required
              />
            </Field>
            <Field name="newProjectDesc">
              <FieldLabel>项目描述（可选）</FieldLabel>
              <Input
                value={newProjectDesc}
                onValueChange={setNewProjectDesc}
                placeholder="沉淀架构设计、API 文档与核心代码知识库"
              />
            </Field>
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
                <Input
                  value={newKbLang}
                  onValueChange={setNewKbLang}
                  placeholder="zh-CN / en"
                />
              </Field>
            </div>
            <Field name="modalKbDesc">
              <FieldLabel>知识库描述（可选）</FieldLabel>
              <Input
                value={newKbDesc}
                onValueChange={setNewKbDesc}
                placeholder="涵盖文档、代码仓与运维手册"
              />
            </Field>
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
