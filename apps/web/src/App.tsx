import {
  BookOpen,
  Database,
  FolderKanban,
  Menu,
  Network,
  Plus,
  Search,
  Settings,
  Workflow,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createKb, getHealthReady, listKbs, listWorkspaces } from "@/api";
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
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import { notifyToast, Toaster } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  HealthReadyResponse,
  KnowledgeBase,
  KnowledgeBaseMode,
  PageNavigationTarget,
  ViewTab,
  Workspace,
} from "@/types";
import { GraphView } from "@/views/GraphView";
import { SearchAskView } from "@/views/SearchAskView";
import { SettingsView } from "@/views/SettingsView";
import { SourcesJobsView } from "@/views/SourcesJobsView";
import { WikiView } from "@/views/WikiView";

const STORAGE_CONFIG_KEY = "okf_kb_api_config_v1";
const STORAGE_WS_KEY = "okf_kb_active_workspace_v1";
const STORAGE_KB_KEY = "okf_kb_active_kb_v1";

const KB_MODE_ITEMS = [
  { value: "hybrid", label: "hybrid" },
  { value: "docs", label: "docs" },
  { value: "code", label: "code" },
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

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(
    () => window.localStorage.getItem(STORAGE_WS_KEY) ?? "ws-default",
  );
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [activeKbId, setActiveKbId] = useState<string>(
    () => window.localStorage.getItem(STORAGE_KB_KEY) ?? "",
  );
  const [loadingShell, setLoadingShell] = useState(true);

  const [activeTab, setActiveTab] = useState<ViewTab>("wiki");
  const [navTarget, setNavTarget] = useState<PageNavigationTarget | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [quickCreateKbOpen, setQuickCreateKbOpen] = useState(false);
  const [newKbName, setNewKbName] = useState("");
  const [newKbMode, setNewKbMode] = useState<KnowledgeBaseMode>("hybrid");
  const [newKbLang, setNewKbLang] = useState("en");
  const [newKbDesc, setNewKbDesc] = useState("");
  const [creatingKb, setCreatingKb] = useState(false);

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
      setHealthError(err instanceof Error ? err.message : "Server unreachable");
    } finally {
      setCheckingHealth(false);
    }
  }, [config]);

  const reloadWorkspaces = useCallback(async () => {
    try {
      const list = await listWorkspaces(config);
      setWorkspaces(list);
      setActiveWorkspaceId((prev) => {
        if (list.some((w) => w.id === prev)) return prev;
        const defaultWs = list.find((w) => w.id === "ws-default");
        return defaultWs?.id ?? list[0]?.id ?? "ws-default";
      });
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to load workspaces",
        "error",
      );
    } finally {
      setLoadingShell(false);
    }
  }, [config, notify]);

  const reloadKbs = useCallback(async () => {
    if (!activeWorkspaceId) {
      setKbs([]);
      return;
    }
    try {
      const list = await listKbs(config, activeWorkspaceId);
      setKbs(list);
      setActiveKbId((prev) => {
        if (list.some((k) => k.id === prev)) return prev;
        return list[0]?.id ?? "";
      });
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to load knowledge bases",
        "error",
      );
    }
  }, [activeWorkspaceId, config, notify]);

  useEffect(() => {
    void runHealthCheck();
    void reloadWorkspaces();
  }, [runHealthCheck, reloadWorkspaces]);

  useEffect(() => {
    if (activeWorkspaceId) {
      window.localStorage.setItem(STORAGE_WS_KEY, activeWorkspaceId);
      void reloadKbs();
    }
  }, [activeWorkspaceId, reloadKbs]);

  useEffect(() => {
    if (activeKbId) {
      window.localStorage.setItem(STORAGE_KB_KEY, activeKbId);
    }
  }, [activeKbId]);

  const activeWorkspace = useMemo(
    () =>
      workspaces.find((w) => w.id === activeWorkspaceId) ??
      workspaces[0] ??
      null,
    [workspaces, activeWorkspaceId],
  );

  const workspaceItems = useMemo(
    () =>
      workspaces.length > 0
        ? workspaces.map((ws) => ({ value: ws.id, label: ws.name }))
        : [{ value: "ws-default", label: "ws-default" }],
    [workspaces],
  );

  const activeKb = useMemo(
    () => kbs.find((k) => k.id === activeKbId) ?? kbs[0] ?? null,
    [kbs, activeKbId],
  );

  const handleSaveConfig = (next: ApiConfig) => {
    setConfig(next);
    window.localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(next));
    notify("Updated API connection settings", "success");
  };

  const handleQuickCreateKb = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !newKbName.trim()) return;
    setCreatingKb(true);
    try {
      const created = await createKb(config, activeWorkspace.id, {
        name: newKbName.trim(),
        mode: newKbMode,
        language: newKbLang.trim() || "en",
        description: newKbDesc.trim() || undefined,
      });
      setNewKbName("");
      setNewKbDesc("");
      setQuickCreateKbOpen(false);
      await reloadKbs();
      setActiveKbId(created.id);
      setActiveTab("sources");
      notify(`Created knowledge base "${created.name}"`, "success");
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "Failed to create knowledge base",
        "error",
      );
    } finally {
      setCreatingKb(false);
    }
  };

  const openWikiTarget = useCallback(
    (targetKbId: string, page: string, section?: string) => {
      if (targetKbId && targetKbId !== activeKbId) {
        setActiveKbId(targetKbId);
      }
      setNavTarget({ kbId: targetKbId, page, section });
      setActiveTab("wiki");
    },
    [activeKbId],
  );

  const primaryTabs: Array<{
    id: ViewTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "wiki",
      label: "Wiki & OKF Editor",
      icon: <BookOpen size={14} aria-hidden="true" />,
    },
    {
      id: "graph",
      label: "Knowledge Graph",
      icon: <Network size={14} aria-hidden="true" />,
    },
    {
      id: "search",
      label: "Search & Agent Q&A",
      icon: <Search size={14} aria-hidden="true" />,
    },
    {
      id: "sources",
      label: "Sources & Jobs",
      icon: <FolderKanban size={14} aria-hidden="true" />,
    },
  ];

  return (
    <div className="flex h-full w-full overflow-hidden bg-background">
      <aside
        className={cn(
          "flex h-full w-[252px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-transform duration-200 max-[860px]:fixed max-[860px]:inset-y-0 max-[860px]:left-0 max-[860px]:z-35",
          sidebarOpen
            ? "max-[860px]:translate-x-0"
            : "max-[860px]:-translate-x-full",
        )}
      >
        <div className="flex h-[52px] items-center justify-between border-b border-sidebar-border px-4">
          <div className="flex items-center gap-2.5">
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
            <div className="flex items-baseline gap-2">
              <span className="text-[15px] font-semibold tracking-tight text-white">
                OKF-KB
              </span>
              <span className="font-mono text-[11px] text-sidebar-muted">
                v0.3
              </span>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            className="hidden text-sidebar-muted hover:bg-sidebar-elevated hover:text-white max-[860px]:inline-flex"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation sidebar"
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>

        <div className="px-3 pt-3.5 pb-2.5">
          <Select
            items={workspaceItems}
            value={activeWorkspace?.id ?? "ws-default"}
            onValueChange={(val) => {
              if (typeof val === "string" && val) setActiveWorkspaceId(val);
            }}
          >
            <div className="mb-2 flex items-center justify-between px-1.5">
              <SelectLabel className="text-xs font-semibold text-sidebar-muted">
                Workspace
              </SelectLabel>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 border border-sidebar-border text-sidebar-muted hover:bg-sidebar-elevated hover:text-white"
                onClick={() => {
                  setActiveTab("settings");
                  setSidebarOpen(false);
                }}
                aria-label="Manage workspaces"
              >
                <Plus size={13} aria-hidden="true" />
              </Button>
            </div>
            <SelectTrigger tone="sidebar">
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

        <div className="flex min-h-0 flex-1 flex-col border-t border-sidebar-border px-3 pt-3.5 pb-2.5">
          <div className="mb-2 flex items-center justify-between px-1.5">
            <span className="text-xs font-semibold text-sidebar-muted">
              Knowledge bases
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6 border border-sidebar-border text-sidebar-muted hover:bg-sidebar-elevated hover:text-white"
              onClick={() => setQuickCreateKbOpen(true)}
              aria-label="New knowledge base"
            >
              <Plus size={13} aria-hidden="true" />
            </Button>
          </div>

          <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
            {loadingShell ? (
              <div className="px-2 py-3 text-[13px] text-sidebar-muted">
                Connecting...
              </div>
            ) : kbs.length === 0 ? (
              <div className="flex flex-col gap-2 px-2 py-3 text-[13px] text-sidebar-muted">
                <span>No knowledge bases yet.</span>
                <Button
                  variant="link"
                  size="xs"
                  className="h-auto justify-start px-0 text-sky-400"
                  onClick={() => setQuickCreateKbOpen(true)}
                >
                  Create your first KB
                </Button>
              </div>
            ) : (
              kbs.map((kb) => {
                const selected =
                  kb.id === activeKb?.id && activeTab !== "settings";
                return (
                  <Button
                    key={kb.id}
                    variant="ghost"
                    className={cn(
                      "h-auto w-full items-start justify-start gap-2.5 rounded-[10px] border border-transparent px-2.5 py-2 text-left text-sidebar-muted hover:bg-[#262626] hover:text-white",
                      selected && "border-[#303032] bg-[#1C1C1D] text-white",
                    )}
                    onClick={() => {
                      setActiveKbId(kb.id);
                      if (activeTab === "settings") setActiveTab("wiki");
                      setSidebarOpen(false);
                    }}
                  >
                    <Database
                      size={14}
                      className={cn(
                        "mt-0.5 shrink-0",
                        selected ? "text-[#3782FF]" : "text-sidebar-muted",
                      )}
                      aria-hidden="true"
                    />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-medium">
                        {kb.name}
                      </span>
                      <span className="text-xs font-normal tabular-nums text-sidebar-muted">
                        {kb.mode}
                        {kb.pageCount !== undefined
                          ? ` · ${kb.pageCount} pages`
                          : ""}
                      </span>
                    </span>
                  </Button>
                );
              })
            )}
          </div>
        </div>

        <div className="border-t border-sidebar-border p-2.5">
          <Button
            variant="ghost"
            className={cn(
              "w-full justify-start gap-2.5 rounded-[10px] border border-transparent px-2.5 text-[13px] font-medium text-sidebar-muted hover:bg-[#262626] hover:text-white",
              activeTab === "settings" &&
                "border-[#303032] bg-[#1C1C1D] text-white",
            )}
            onClick={() => {
              setActiveTab("settings");
              setSidebarOpen(false);
            }}
          >
            <Settings size={15} aria-hidden="true" />
            <span>MCP, CLI & Settings</span>
          </Button>
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-border bg-card px-4 max-[860px]:gap-2 max-[860px]:px-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              variant="ghost"
              size="icon-sm"
              className="hidden max-[860px]:inline-flex"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation sidebar"
            >
              <Menu size={18} aria-hidden="true" />
            </Button>

            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-sm font-semibold text-foreground">
                {activeTab === "settings"
                  ? "Workspace Settings"
                  : (activeKb?.name ?? "No Knowledge Base")}
              </span>
              {activeKb && activeTab !== "settings" && (
                <span className="font-mono text-xs text-muted-foreground">
                  {activeKb.mode}
                </span>
              )}
            </div>
          </div>

          <Tabs
            className="h-full overflow-x-auto"
            value={activeTab === "settings" ? null : activeTab}
            onValueChange={(next) => {
              if (
                next === "wiki" ||
                next === "graph" ||
                next === "search" ||
                next === "sources"
              ) {
                setActiveTab(next);
              }
            }}
          >
            <TabsList variant="underline" aria-label="Knowledge base views">
              {primaryTabs.map((tab) => (
                <TabsTab key={tab.id} value={tab.id} variant="underline">
                  {tab.icon}
                  <span>{tab.label}</span>
                </TabsTab>
              ))}
            </TabsList>
          </Tabs>

          <div className="flex shrink-0 items-center gap-2">
            <ConnectionPopover
              config={config}
              health={health}
              healthError={healthError}
              checkingHealth={checkingHealth}
              onSave={handleSaveConfig}
              onRecheck={() => void runHealthCheck()}
            />
            <Button
              variant={activeTab === "settings" ? "secondary" : "outline"}
              size="sm"
              onClick={() => setActiveTab("settings")}
            >
              <Workflow size={13} aria-hidden="true" />
              <span>MCP / CLI</span>
            </Button>
          </div>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {activeTab === "settings" ? (
            <SettingsView
              config={config}
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              kbs={kbs}
              activeKb={activeKb}
              onSelectWorkspace={(wsId) => setActiveWorkspaceId(wsId)}
              onSelectKb={(kbId) => setActiveKbId(kbId)}
              onReloadWorkspaces={reloadWorkspaces}
              onReloadKbs={reloadKbs}
              onNotify={notify}
            />
          ) : !activeKb ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-7">
                <Database
                  size={26}
                  className="text-primary"
                  aria-hidden="true"
                />
                <h1 className="m-0 text-[22px] font-bold tracking-tight text-foreground">
                  Create a knowledge base
                </h1>
                <p className="m-0 text-[13px] text-muted-foreground">
                  Organize documents, code repositories, and grounded OKF v0.3
                  wiki pages inside{" "}
                  <strong className="text-foreground">
                    {activeWorkspace?.name ?? "ws-default"}
                  </strong>
                  .
                </p>
                <form
                  className="flex flex-col gap-3"
                  onSubmit={handleQuickCreateKb}
                >
                  <Field name="onboardingKbName">
                    <FieldLabel>Knowledge base name</FieldLabel>
                    <Input
                      value={newKbName}
                      onValueChange={setNewKbName}
                      placeholder="Product Architecture"
                      required
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field name="onboardingKbMode">
                      <FieldLabel>Mode</FieldLabel>
                      <Select
                        items={KB_MODE_ITEMS}
                        value={newKbMode}
                        onValueChange={(val) => {
                          if (
                            val === "hybrid" ||
                            val === "docs" ||
                            val === "code"
                          ) {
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
                    <Field name="onboardingKbLang">
                      <FieldLabel>Language</FieldLabel>
                      <Input
                        value={newKbLang}
                        onValueChange={setNewKbLang}
                        placeholder="en"
                      />
                    </Field>
                  </div>
                  <Button type="submit" disabled={creatingKb}>
                    <Plus size={15} aria-hidden="true" />
                    {creatingKb ? "Creating..." : "Create knowledge base"}
                  </Button>
                </form>
              </div>
            </div>
          ) : activeTab === "wiki" ? (
            <WikiView
              key={activeKb.id}
              config={config}
              kb={activeKb}
              requestedPath={
                !navTarget?.kbId || navTarget.kbId === activeKb.id
                  ? navTarget?.page
                  : undefined
              }
              requestedSection={
                !navTarget?.kbId || navTarget.kbId === activeKb.id
                  ? navTarget?.section
                  : undefined
              }
              onNotify={notify}
            />
          ) : activeTab === "graph" ? (
            <GraphView
              key={activeKb.id}
              config={config}
              kb={activeKb}
              onOpenInWiki={(pagePath, section) =>
                openWikiTarget(activeKb.id, pagePath, section)
              }
              onNotify={notify}
            />
          ) : activeTab === "search" ? (
            <SearchAskView
              key={activeKb.id}
              config={config}
              workspace={activeWorkspace}
              kb={activeKb}
              onOpenInWiki={openWikiTarget}
              onNotify={notify}
            />
          ) : (
            <SourcesJobsView
              key={activeKb.id}
              config={config}
              kb={activeKb}
              onOpenInWiki={(pagePath) => openWikiTarget(activeKb.id, pagePath)}
              onKbUpdated={() => void reloadKbs()}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <Dialog open={quickCreateKbOpen} onOpenChange={setQuickCreateKbOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>New Knowledge Base</DialogTitle>
              <DialogDescription>
                Create an OKF v0.3 knowledge base in{" "}
                {activeWorkspace?.name ?? "ws-default"}.
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="Close new knowledge base dialog"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>

          <form className="flex flex-col gap-3" onSubmit={handleQuickCreateKb}>
            <Field name="modalKbName">
              <FieldLabel>Modal knowledge base name</FieldLabel>
              <Input
                value={newKbName}
                onValueChange={setNewKbName}
                placeholder="Engineering Docs"
                required
              />
            </Field>
            <div className="grid grid-cols-2 gap-2.5">
              <Field name="modalKbMode">
                <FieldLabel>Modal KB mode</FieldLabel>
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
                <FieldLabel>Modal KB language</FieldLabel>
                <Input
                  value={newKbLang}
                  onValueChange={setNewKbLang}
                  placeholder="en"
                />
              </Field>
            </div>
            <Field name="modalKbDesc">
              <FieldLabel>Modal KB description</FieldLabel>
              <Input
                value={newKbDesc}
                onValueChange={setNewKbDesc}
                placeholder="Docs, specifications, and code references"
              />
            </Field>
            <div className="mt-1 flex items-center justify-end gap-2">
              <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-md px-3 text-[13px] font-medium text-slate-700 hover:bg-secondary">
                Cancel
              </DialogClose>
              <Button type="submit" size="sm" disabled={creatingKb}>
                <Plus size={14} aria-hidden="true" />
                {creatingKb ? "Creating..." : "Create KB"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Toaster />
    </div>
  );
}
