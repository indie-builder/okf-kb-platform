import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  Database,
  KeyRound,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  Workflow,
} from "lucide-react";
import {
  createApiKey,
  createKb,
  createWorkspace,
  deleteApiKey,
  deleteKb,
  listApiKeys,
  listAuditLogs,
} from "../api";
import type {
  ApiConfig,
  ApiKey,
  AuditLog,
  KnowledgeBase,
  KnowledgeBaseMode,
  RbacRole,
  Workspace,
} from "../types";
import { formatRelativeTime } from "../utils/markdown";

interface SettingsViewProps {
  config: ApiConfig;
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  kbs: KnowledgeBase[];
  activeKb: KnowledgeBase | null;
  onSelectWorkspace: (wsId: string) => void;
  onSelectKb: (kbId: string) => void;
  onReloadWorkspaces: () => Promise<void>;
  onReloadKbs: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type McpClientKind = "claude-code" | "cursor" | "codex" | "antigravity";

export function SettingsView({
  config,
  workspaces,
  activeWorkspace,
  kbs,
  activeKb,
  onSelectWorkspace,
  onSelectKb,
  onReloadWorkspaces,
  onReloadKbs,
  onNotify,
}: SettingsViewProps) {
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditLimit, setAuditLimit] = useState(50);

  const [wsName, setWsName] = useState("");
  const [wsDesc, setWsDesc] = useState("");

  const [kbName, setKbName] = useState("");
  const [kbDesc, setKbDesc] = useState("");
  const [kbMode, setKbMode] = useState<KnowledgeBaseMode>("hybrid");
  const [kbLanguage, setKbLanguage] = useState("en");

  const [keyName, setKeyName] = useState("");
  const [keyRole, setKeyRole] = useState<RbacRole>("editor");

  const [mcpClient, setMcpClient] = useState<McpClientKind>("claude-code");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadKeys = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoadingKeys(true);
    try {
      const list = await listApiKeys(config, activeWorkspace.id);
      setApiKeys(list);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to load API keys",
        "error",
      );
    } finally {
      setLoadingKeys(false);
    }
  }, [activeWorkspace, config, onNotify]);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  const loadAudit = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const logs = await listAuditLogs(config, activeWorkspace.id, auditLimit);
      setAuditLogs(logs);
    } catch (err) {
      setAuditLogs([]);
      setAuditError(
        err instanceof Error ? err.message : "Failed to load audit logs",
      );
    } finally {
      setLoadingAudit(false);
    }
  }, [activeWorkspace, auditLimit, config]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const effectiveOrigin = useMemo(() => {
    const custom = config.serverUrl.trim().replace(/\/+$/, "");
    if (custom) return custom;
    if (typeof window !== "undefined") return window.location.origin;
    return "http://localhost:3100";
  }, [config.serverUrl]);

  const effectiveKey = config.apiKey.trim() || "okf_dev_local_key";
  const mcpUrl = `${effectiveOrigin}/mcp`;

  const mcpSnippet = useMemo(() => {
    if (mcpClient === "claude-code") {
      return JSON.stringify(
        {
          mcpServers: {
            "okf-kb": {
              type: "http",
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${effectiveKey}`,
              },
            },
          },
        },
        null,
        2,
      );
    }
    if (mcpClient === "cursor") {
      return JSON.stringify(
        {
          mcpServers: {
            "okf-kb": {
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${effectiveKey}`,
              },
            },
          },
        },
        null,
        2,
      );
    }
    if (mcpClient === "codex") {
      return `[mcp_servers.okf_kb]
url = "${mcpUrl}"
http_headers = { Authorization = "Bearer ${effectiveKey}" }`;
    }
    return JSON.stringify(
      {
        mcpServers: {
          "okf-kb": {
            serverUrl: mcpUrl,
            headers: {
              Authorization: `Bearer ${effectiveKey}`,
            },
          },
        },
      },
      null,
      2,
    );
  }, [mcpClient, mcpUrl, effectiveKey]);

  const cliSnippet = useMemo(() => {
    const wsId = activeWorkspace?.id ?? "ws-default";
    const kbFlag = activeKb ? ` --kb ${activeKb.id}` : "";
    return `okfkb login --server ${effectiveOrigin} --api-key ${effectiveKey} --workspace ${wsId}
okfkb doctor
okfkb push ./docs${kbFlag} --compile
okfkb search "authentication flow"${kbFlag} --mode hybrid
okfkb ask "How does grounding verification work?"${kbFlag}
okfkb pull ./okf-export${kbFlag} --format okf
okfkb audit --workspace ${wsId} --limit 25
okfkb mcp install cursor --dry-run`;
  }, [activeWorkspace, activeKb, effectiveOrigin, effectiveKey]);

  const copyText = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    onNotify("Copied to clipboard", "success");
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1800);
  };

  const handleCreateWorkspace = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!wsName.trim()) return;
    try {
      const ws = await createWorkspace(config, {
        name: wsName.trim(),
        description: wsDesc.trim() || undefined,
      });
      setWsName("");
      setWsDesc("");
      await onReloadWorkspaces();
      onSelectWorkspace(ws.id);
      void loadAudit();
      onNotify(`Created workspace "${ws.name}"`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to create workspace",
        "error",
      );
    }
  };

  const handleCreateKb = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !kbName.trim()) return;
    try {
      const created = await createKb(config, activeWorkspace.id, {
        name: kbName.trim(),
        description: kbDesc.trim() || undefined,
        mode: kbMode,
        language: kbLanguage.trim() || "en",
      });
      setKbName("");
      setKbDesc("");
      await onReloadKbs();
      onSelectKb(created.id);
      void loadAudit();
      onNotify(`Created knowledge base "${created.name}"`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to create knowledge base",
        "error",
      );
    }
  };

  const handleDeleteKb = async (kb: KnowledgeBase) => {
    if (
      !window.confirm(
        `Delete knowledge base "${kb.name}" and its indexed pages?`,
      )
    ) {
      return;
    }
    try {
      await deleteKb(config, kb.id);
      await onReloadKbs();
      void loadAudit();
      onNotify(`Deleted knowledge base "${kb.name}"`, "info");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to delete knowledge base",
        "error",
      );
    }
  };

  const handleCreateKey = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeWorkspace || !keyName.trim()) return;
    try {
      const created = await createApiKey(config, activeWorkspace.id, {
        name: keyName.trim(),
        role: keyRole,
      });
      setCreatedSecret(created.secretKey);
      setKeyName("");
      await loadKeys();
      void loadAudit();
      onNotify(`Created API key "${created.apiKey.name}"`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to create API key",
        "error",
      );
    }
  };

  const handleRevokeKey = async (key: ApiKey) => {
    if (!activeWorkspace) return;
    if (!window.confirm(`Revoke API key "${key.name}" (${key.prefix}...)?`))
      return;
    try {
      await deleteApiKey(config, activeWorkspace.id, key.id);
      await loadKeys();
      void loadAudit();
      onNotify(`Revoked API key "${key.name}"`, "info");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to revoke API key",
        "error",
      );
    }
  };

  return (
    <div className="settings-layout">
      <div className="settings-header">
        <h2>MCP, CLI & Workspace Settings</h2>
        <p className="muted-copy">
          Configure multi-tenant workspaces, knowledge bases, scoped API keys,
          Remote Streamable HTTP MCP, and the okfkb CLI.
        </p>
      </div>

      <div className="settings-grid">
        <section className="panel-section">
          <div className="panel-section-head">
            <div className="column-title-row">
              <Workflow size={15} />
              <h3>Remote Streamable HTTP MCP</h3>
            </div>
            <div className="segmented-control">
              {(
                [
                  ["claude-code", "Claude Code"],
                  ["cursor", "Cursor"],
                  ["codex", "Codex"],
                  ["antigravity", "Antigravity"],
                ] as Array<[McpClientKind, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={mcpClient === id ? "seg-item active" : "seg-item"}
                  onClick={() => setMcpClient(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <p className="muted-copy">
            Connect any MCP client directly to{" "}
            <code className="inline-code">{mcpUrl}</code> with all 13 OKF
            retrieval and authoring tools.
          </p>

          <div className="code-block-wrap">
            <button
              type="button"
              className="btn btn-secondary btn-xs copy-overlay-btn"
              onClick={() => void copyText("mcp", mcpSnippet)}
            >
              {copiedId === "mcp" ? <Check size={12} /> : <Copy size={12} />}
              {copiedId === "mcp" ? "Copied" : "Copy config"}
            </button>
            <pre className="code-block">{mcpSnippet}</pre>
          </div>
        </section>

        <section className="panel-section">
          <div className="panel-section-head">
            <div className="column-title-row">
              <Terminal size={15} />
              <h3>okfkb CLI Quickstart</h3>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => void copyText("cli", cliSnippet)}
            >
              {copiedId === "cli" ? <Check size={12} /> : <Copy size={12} />}
              {copiedId === "cli" ? "Copied" : "Copy commands"}
            </button>
          </div>
          <p className="muted-copy">
            Push local docs or repos, run hybrid search, stream Q&A, pull valid
            OKF v0.3 bundles, or auto-configure MCP clients.
          </p>
          <pre className="code-block">{cliSnippet}</pre>
        </section>

        <section className="panel-section">
          <div className="panel-section-head">
            <div className="column-title-row">
              <KeyRound size={15} />
              <h3>API Keys ({activeWorkspace?.name ?? "Workspace"})</h3>
            </div>
          </div>

          {createdSecret && (
            <div className="alert alert-ok secret-banner">
              <div>
                <strong>New secret key (shown once):</strong>{" "}
                <code className="inline-code">{createdSecret}</code>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => void copyText("secret", createdSecret)}
              >
                <Copy size={12} />
                Copy secret
              </button>
            </div>
          )}

          <form className="inline-settings-form" onSubmit={handleCreateKey}>
            <input
              type="text"
              className="input flex-1"
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="Key name (e.g. CI Pipeline or Cursor IDE)"
              required
            />
            <select
              className="select select-sm"
              value={keyRole}
              onChange={(e) => setKeyRole(e.target.value as RbacRole)}
            >
              <option value="viewer">viewer</option>
              <option value="editor">editor</option>
              <option value="admin">admin</option>
              <option value="owner">owner</option>
            </select>
            <button type="submit" className="btn btn-primary btn-sm">
              <Plus size={14} />
              Create key
            </button>
          </form>

          {loadingKeys ? (
            <div className="empty-state compact">Loading API keys...</div>
          ) : apiKeys.length === 0 ? (
            <div className="empty-state compact">
              No workspace API keys created yet.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Prefix</th>
                    <th>Role</th>
                    <th>Created</th>
                    <th className="col-actions">Revoke</th>
                  </tr>
                </thead>
                <tbody>
                  {apiKeys.map((key) => (
                    <tr key={key.id}>
                      <td className="cell-title">{key.name}</td>
                      <td className="tabular-mono">{key.prefix}...</td>
                      <td>
                        <span className="status-pill status-ok">
                          {key.role}
                        </span>
                      </td>
                      <td className="tabular-mono">
                        {formatRelativeTime(key.createdAt)}
                      </td>
                      <td className="col-actions">
                        <button
                          type="button"
                          className="icon-btn icon-btn-sm"
                          onClick={() => handleRevokeKey(key)}
                          title="Revoke API key"
                        >
                          <Trash2 size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel-section">
          <div className="panel-section-head">
            <div className="column-title-row">
              <Database size={15} />
              <h3>Workspaces & Knowledge Bases</h3>
            </div>
          </div>

          <form className="ingest-form" onSubmit={handleCreateWorkspace}>
            <div className="form-row-2">
              <label className="field-label">
                New workspace name
                <input
                  type="text"
                  className="input"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  placeholder="Platform Engineering"
                  required
                />
              </label>
              <label className="field-label">
                Description (optional)
                <input
                  type="text"
                  className="input"
                  value={wsDesc}
                  onChange={(e) => setWsDesc(e.target.value)}
                  placeholder="Shared docs and architecture wikis"
                />
              </label>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-secondary btn-sm">
                <Plus size={14} />
                Create workspace
              </button>
            </div>
          </form>

          <hr className="panel-divider" />

          <form className="ingest-form" onSubmit={handleCreateKb}>
            <div className="form-row-3">
              <label className="field-label">
                New knowledge base
                <input
                  type="text"
                  className="input"
                  value={kbName}
                  onChange={(e) => setKbName(e.target.value)}
                  placeholder="Core Architecture"
                  required
                />
              </label>
              <label className="field-label">
                Mode
                <select
                  className="select"
                  value={kbMode}
                  onChange={(e) =>
                    setKbMode(e.target.value as KnowledgeBaseMode)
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
                  value={kbLanguage}
                  onChange={(e) => setKbLanguage(e.target.value)}
                  placeholder="en / zh-CN"
                />
              </label>
            </div>
            <label className="field-label">
              Description (optional)
              <input
                type="text"
                className="input"
                value={kbDesc}
                onChange={(e) => setKbDesc(e.target.value)}
                placeholder="Design docs, runbooks, and service references"
              />
            </label>
            <div className="form-actions">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={!activeWorkspace}
              >
                <Plus size={14} />
                Create knowledge base in {activeWorkspace?.name ?? "workspace"}
              </button>
            </div>
          </form>

          {kbs.length > 0 && (
            <div className="settings-kb-list">
              {kbs.map((kb) => (
                <div key={kb.id} className="settings-kb-row">
                  <div>
                    <div className="cell-title">{kb.name}</div>
                    <span className="mono-subtext">
                      {kb.id} / {kb.mode} / {kb.language}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => handleDeleteKb(kb)}
                    title="Delete knowledge base"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {workspaces.length > 0 && (
            <div className="workspace-count-foot">
              {workspaces.length}{" "}
              {workspaces.length === 1 ? "workspace" : "workspaces"} available
            </div>
          )}
        </section>

        <section className="panel-section settings-span-full">
          <div className="panel-section-head">
            <div className="column-title-row">
              <Shield size={15} />
              <h3>Audit Logs ({activeWorkspace?.name ?? "Workspace"})</h3>
            </div>
            <div className="drawer-actions">
              <select
                className="select select-sm"
                value={auditLimit}
                onChange={(e) => setAuditLimit(Number(e.target.value))}
                aria-label="Audit log limit"
              >
                <option value={25}>Last 25</option>
                <option value={50}>Last 50</option>
                <option value={100}>Last 100</option>
              </select>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => void loadAudit()}
                disabled={loadingAudit}
              >
                <RefreshCw size={12} className={loadingAudit ? "spin" : ""} />
                Refresh
              </button>
            </div>
          </div>

          {auditError && <div className="alert alert-error">{auditError}</div>}

          {loadingAudit ? (
            <div className="empty-state compact">
              Loading governance audit logs...
            </div>
          ) : auditLogs.length === 0 ? (
            <div className="empty-state compact">
              No governance events recorded for this workspace yet.
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Action</th>
                    <th>Resource</th>
                    <th>Role</th>
                    <th>Request ID</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="tabular-mono" title={log.createdAt}>
                        {formatRelativeTime(log.createdAt)}
                      </td>
                      <td>
                        <code className="inline-code">{log.action}</code>
                      </td>
                      <td>
                        <span className="cell-title">{log.resourceType}</span>
                        {log.resourceId && (
                          <span className="mono-subtext">
                            {" "}
                            / {log.resourceId}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="status-pill status-ok">
                          {log.actorRole}
                        </span>
                      </td>
                      <td className="tabular-mono">{log.requestId ?? "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
