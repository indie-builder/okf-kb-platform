import { useCallback, useEffect, useMemo, useState } from "react";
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
import { createKb, getHealthReady, listKbs, listWorkspaces } from "./api";
import { ConnectionPopover } from "./components/ConnectionPopover";
import type {
  ApiConfig,
  HealthReadyResponse,
  KnowledgeBase,
  KnowledgeBaseMode,
  PageNavigationTarget,
  ViewTab,
  Workspace,
} from "./types";
import { GraphView } from "./views/GraphView";
import { SearchAskView } from "./views/SearchAskView";
import { SettingsView } from "./views/SettingsView";
import { SourcesJobsView } from "./views/SourcesJobsView";
import { WikiView } from "./views/WikiView";

const STORAGE_CONFIG_KEY = "okf_kb_api_config_v1";
const STORAGE_WS_KEY = "okf_kb_active_workspace_v1";
const STORAGE_KB_KEY = "okf_kb_active_kb_v1";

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

interface ToastState {
  id: number;
  message: string;
  tone: "info" | "success" | "error";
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

  const [toast, setToast] = useState<ToastState | null>(null);

  const notify = useCallback(
    (message: string, tone: "info" | "success" | "error" = "info") => {
      const id = Date.now();
      setToast({ id, message, tone });
      window.setTimeout(() => {
        setToast((curr) => (curr?.id === id ? null : curr));
      }, 3400);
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
    { id: "wiki", label: "Wiki & OKF Editor", icon: <BookOpen size={14} /> },
    { id: "graph", label: "Knowledge Graph", icon: <Network size={14} /> },
    { id: "search", label: "Search & Agent Q&A", icon: <Search size={14} /> },
    {
      id: "sources",
      label: "Sources & Jobs",
      icon: <FolderKanban size={14} />,
    },
  ];

  return (
    <div className="app-shell">
      <aside className={sidebarOpen ? "app-sidebar open" : "app-sidebar"}>
        <div className="sidebar-brand">
          <div className="brand-mark-wrap">
            <svg
              width="24"
              height="24"
              viewBox="0 0 32 32"
              fill="none"
              aria-hidden="true"
            >
              <rect width="32" height="32" rx="7" fill="#1e293b" />
              <path d="M8 9h7v14H8z" fill="#38bdf8" />
              <path d="M17 9h7v6h-7z" fill="#e2e8f0" />
              <path d="M17 17h7v6h-7z" fill="#14b8a6" />
            </svg>
            <div className="brand-wordmark">
              <span className="brand-name">OKF-KB</span>
              <span className="brand-version">OKF v0.3</span>
            </div>
          </div>
          <button
            type="button"
            className="sidebar-close-btn"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
          >
            <X size={16} />
          </button>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-label-row">
            <span className="sidebar-label">Workspace</span>
            <button
              type="button"
              className="sidebar-icon-btn"
              onClick={() => {
                setActiveTab("settings");
                setSidebarOpen(false);
              }}
              title="Manage workspaces"
            >
              <Plus size={13} />
            </button>
          </div>
          <select
            className="sidebar-select"
            value={activeWorkspace?.id ?? ""}
            onChange={(e) => setActiveWorkspaceId(e.target.value)}
            aria-label="Select workspace"
          >
            {workspaces.length === 0 ? (
              <option value="ws-default">ws-default</option>
            ) : (
              workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="sidebar-section sidebar-kb-section">
          <div className="sidebar-label-row">
            <span className="sidebar-label">Knowledge bases</span>
            <button
              type="button"
              className="sidebar-icon-btn"
              onClick={() => setQuickCreateKbOpen(true)}
              title="Create knowledge base"
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="sidebar-kb-list">
            {loadingShell ? (
              <div className="sidebar-empty">Connecting...</div>
            ) : kbs.length === 0 ? (
              <div className="sidebar-empty">
                No knowledge bases yet.
                <button
                  type="button"
                  className="sidebar-create-link"
                  onClick={() => setQuickCreateKbOpen(true)}
                >
                  Create your first KB
                </button>
              </div>
            ) : (
              kbs.map((kb) => {
                const selected =
                  kb.id === activeKb?.id && activeTab !== "settings";
                return (
                  <button
                    key={kb.id}
                    type="button"
                    className={
                      selected ? "sidebar-kb-item active" : "sidebar-kb-item"
                    }
                    onClick={() => {
                      setActiveKbId(kb.id);
                      if (activeTab === "settings") setActiveTab("wiki");
                      setSidebarOpen(false);
                    }}
                  >
                    <Database size={14} className="sidebar-kb-icon" />
                    <div className="sidebar-kb-text">
                      <span className="sidebar-kb-name">{kb.name}</span>
                      <span className="sidebar-kb-meta">
                        {kb.mode}
                        {kb.pageCount !== undefined
                          ? ` · ${kb.pageCount} pages`
                          : ""}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className={
              activeTab === "settings"
                ? "sidebar-foot-btn active"
                : "sidebar-foot-btn"
            }
            onClick={() => {
              setActiveTab("settings");
              setSidebarOpen(false);
            }}
          >
            <Settings size={15} />
            <span>MCP, CLI & Settings</span>
          </button>
        </div>
      </aside>

      <div className="app-main">
        <header className="app-topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="menu-toggle-btn"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu size={18} />
            </button>

            <div className="topbar-context">
              <span className="topbar-kb-title">
                {activeTab === "settings"
                  ? "Workspace Settings"
                  : (activeKb?.name ?? "No Knowledge Base")}
              </span>
              {activeKb && activeTab !== "settings" && (
                <span className="topbar-mode-text">{activeKb.mode}</span>
              )}
            </div>
          </div>

          <nav className="topbar-tabs" aria-label="Knowledge base views">
            {primaryTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={
                  activeTab === tab.id ? "topbar-tab active" : "topbar-tab"
                }
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </nav>

          <div className="topbar-right">
            <ConnectionPopover
              config={config}
              health={health}
              healthError={healthError}
              checkingHealth={checkingHealth}
              onSave={handleSaveConfig}
              onRecheck={() => void runHealthCheck()}
            />
            <button
              type="button"
              className={
                activeTab === "settings" ? "topbar-chip active" : "topbar-chip"
              }
              onClick={() => setActiveTab("settings")}
            >
              <Workflow size={13} />
              <span>MCP / CLI</span>
            </button>
          </div>
        </header>

        <main className="app-workspace">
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
            <div className="onboarding-stage">
              <div className="onboarding-box">
                <Database size={28} />
                <h1>Create a knowledge base</h1>
                <p className="muted-copy">
                  Organize documents, code repositories, and grounded OKF v0.3
                  wiki pages inside{" "}
                  <strong>{activeWorkspace?.name ?? "ws-default"}</strong>.
                </p>
                <form className="ingest-form" onSubmit={handleQuickCreateKb}>
                  <label className="field-label">
                    Knowledge base name
                    <input
                      type="text"
                      className="input"
                      value={newKbName}
                      onChange={(e) => setNewKbName(e.target.value)}
                      placeholder="Product Architecture"
                      required
                    />
                  </label>
                  <div className="form-row-2">
                    <label className="field-label">
                      Mode
                      <select
                        className="select"
                        value={newKbMode}
                        onChange={(e) =>
                          setNewKbMode(e.target.value as KnowledgeBaseMode)
                        }
                      >
                        <option value="hybrid">hybrid</option>
                        <option value="docs">docs</option>
                        <option value="code">code</option>
                      </select>
                    </label>
                    <label className="field-label">
                      Language
                      <input
                        type="text"
                        className="input"
                        value={newKbLang}
                        onChange={(e) => setNewKbLang(e.target.value)}
                        placeholder="en"
                      />
                    </label>
                  </div>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={creatingKb}
                  >
                    <Plus size={15} />
                    {creatingKb ? "Creating..." : "Create knowledge base"}
                  </button>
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

      {quickCreateKbOpen && (
        <div
          className="modal-backdrop"
          onClick={() => setQuickCreateKbOpen(false)}
        >
          <div
            className="modal-panel"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Create knowledge base"
          >
            <div className="drawer-header">
              <h2 className="drawer-title">New Knowledge Base</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setQuickCreateKbOpen(false)}
                aria-label="Close modal"
              >
                <X size={16} />
              </button>
            </div>
            <form className="modal-form" onSubmit={handleQuickCreateKb}>
              <label className="field-label">
                Name
                <input
                  type="text"
                  className="input"
                  value={newKbName}
                  onChange={(e) => setNewKbName(e.target.value)}
                  placeholder="Engineering Docs"
                  autoFocus
                  required
                />
              </label>
              <div className="form-row-2">
                <label className="field-label">
                  Mode
                  <select
                    className="select"
                    value={newKbMode}
                    onChange={(e) =>
                      setNewKbMode(e.target.value as KnowledgeBaseMode)
                    }
                  >
                    <option value="hybrid">hybrid</option>
                    <option value="docs">docs</option>
                    <option value="code">code</option>
                  </select>
                </label>
                <label className="field-label">
                  Language
                  <input
                    type="text"
                    className="input"
                    value={newKbLang}
                    onChange={(e) => setNewKbLang(e.target.value)}
                    placeholder="en"
                  />
                </label>
              </div>
              <label className="field-label">
                Description (optional)
                <input
                  type="text"
                  className="input"
                  value={newKbDesc}
                  onChange={(e) => setNewKbDesc(e.target.value)}
                  placeholder="Docs, specifications, and code references"
                />
              </label>
              <div className="popover-footer">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setQuickCreateKbOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={creatingKb}
                >
                  <Plus size={14} />
                  {creatingKb ? "Creating..." : "Create KB"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast toast-${toast.tone}`} role="status">
          {toast.message}
        </div>
      )}
    </div>
  );
}
