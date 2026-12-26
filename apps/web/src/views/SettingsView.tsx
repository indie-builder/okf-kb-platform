import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Ellipsis,
  KeyRound,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  Workflow,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createApiKey,
  createKb,
  createWorkspace,
  deleteApiKey,
  deleteKb,
  listApiKeys,
  listAuditLogs,
} from "@/api";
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
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTab } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ApiKey,
  AuditLog,
  KnowledgeBase,
  KnowledgeBaseMode,
  PaginationMeta,
  RbacRole,
  Workspace,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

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

const ROLE_ITEMS = [
  { value: "viewer", label: "viewer" },
  { value: "editor", label: "editor" },
  { value: "admin", label: "admin" },
  { value: "owner", label: "owner" },
];

const KB_MODE_ITEMS = [
  { value: "hybrid", label: "hybrid" },
  { value: "docs", label: "docs" },
  { value: "code", label: "code" },
];

const PAGE_SIZE_ITEMS = [
  { value: "25", label: "25 / page" },
  { value: "50", label: "50 / page" },
  { value: "100", label: "100 / page" },
];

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
  const [auditPagination, setAuditPagination] = useState<PaginationMeta | null>(
    null,
  );
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(25);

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

  useEffect(() => {
    setAuditPage(1);
  }, [activeWorkspace?.id]);

  const loadAudit = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const response = await listAuditLogs(config, activeWorkspace.id, {
        page: auditPage,
        pageSize: auditPageSize,
      });
      setAuditLogs(response.logs);
      setAuditPagination(response.pagination ?? null);
    } catch (err) {
      setAuditLogs([]);
      setAuditPagination(null);
      setAuditError(
        err instanceof Error ? err.message : "Failed to load audit logs",
      );
    } finally {
      setLoadingAudit(false);
    }
  }, [activeWorkspace, auditPage, auditPageSize, config]);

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

  const totalPages = Math.max(1, auditPagination?.totalPages ?? 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-7 pt-6 pb-12 max-[860px]:px-4">
      <div>
        <h2 className="m-0 mb-1 text-xl font-bold tracking-tight text-foreground">
          MCP, CLI & Workspace Settings
        </h2>
        <p className="m-0 text-[13px] text-muted-foreground">
          Configure multi-tenant workspaces, knowledge bases, scoped API keys,
          Remote Streamable HTTP MCP, and the okfkb CLI.
        </p>
      </div>

      <div className="grid grid-cols-2 items-start gap-5 max-[1120px]:grid-cols-1">
        <Card>
          <CardHeader>
            <div className="inline-flex items-center gap-2">
              <Workflow size={15} aria-hidden="true" />
              <CardTitle>Remote Streamable HTTP MCP</CardTitle>
            </div>
            <Tabs
              value={mcpClient}
              onValueChange={(val) => {
                if (
                  val === "claude-code" ||
                  val === "cursor" ||
                  val === "codex" ||
                  val === "antigravity"
                ) {
                  setMcpClient(val);
                }
              }}
            >
              <TabsList aria-label="MCP client format">
                <TabsTab value="claude-code">Claude Code</TabsTab>
                <TabsTab value="cursor">Cursor</TabsTab>
                <TabsTab value="codex">Codex</TabsTab>
                <TabsTab value="antigravity">Antigravity</TabsTab>
              </TabsList>
            </Tabs>
          </CardHeader>

          <CardContent>
            <p className="m-0 text-[13px] text-muted-foreground">
              Connect an MCP client directly to{" "}
              <code className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700">
                {mcpUrl}
              </code>{" "}
              with all 13 OKF retrieval and authoring tools.
            </p>

            <div className="relative">
              <Button
                variant="outline"
                size="xs"
                className="absolute top-2.5 right-2.5"
                onClick={() => void copyText("mcp", mcpSnippet)}
              >
                {copiedId === "mcp" ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                {copiedId === "mcp" ? "Copied" : "Copy config"}
              </Button>
              <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 font-mono text-xs leading-relaxed text-[#F3F4F6]">
                {mcpSnippet}
              </pre>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="inline-flex items-center gap-2">
              <Terminal size={15} aria-hidden="true" />
              <CardTitle>okfkb CLI Quickstart</CardTitle>
            </div>
            <Button
              variant="outline"
              size="xs"
              onClick={() => void copyText("cli", cliSnippet)}
            >
              {copiedId === "cli" ? (
                <Check size={12} aria-hidden="true" />
              ) : (
                <Copy size={12} aria-hidden="true" />
              )}
              {copiedId === "cli" ? "Copied" : "Copy commands"}
            </Button>
          </CardHeader>
          <CardContent>
            <p className="m-0 text-[13px] text-muted-foreground">
              Push local docs or repos, run hybrid search, stream Q&A, pull
              valid OKF v0.3 bundles, or auto-configure MCP clients.
            </p>
            <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 font-mono text-xs leading-relaxed text-[#F3F4F6]">
              {cliSnippet}
            </pre>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="inline-flex items-center gap-2">
              <KeyRound size={15} aria-hidden="true" />
              <CardTitle>
                API Keys ({activeWorkspace?.name ?? "Workspace"})
              </CardTitle>
            </div>
          </CardHeader>

          <CardContent>
            {createdSecret && (
              <div
                data-agent-hidden
                className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#9be8ba] bg-[#E6F9EE] px-3.5 py-2.5 text-[13px] text-[#007A33]"
              >
                <div className="min-w-0 break-all">
                  <strong>New secret key (shown once):</strong>{" "}
                  <code className="rounded border border-[#a7f3d0] bg-white px-1.5 py-0.5 font-mono text-xs text-slate-800">
                    {createdSecret}
                  </code>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void copyText("secret", createdSecret)}
                >
                  <Copy size={12} aria-hidden="true" />
                  Copy secret
                </Button>
              </div>
            )}

            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={handleCreateKey}
            >
              <Input
                aria-label="New API key name"
                className="min-w-[180px] flex-1"
                value={keyName}
                onValueChange={setKeyName}
                placeholder="Key name (e.g. CI Pipeline or Cursor IDE)"
                required
              />
              <Select
                items={ROLE_ITEMS}
                value={keyRole}
                onValueChange={(val) => {
                  if (
                    val === "viewer" ||
                    val === "editor" ||
                    val === "admin" ||
                    val === "owner"
                  ) {
                    setKeyRole(val);
                  }
                }}
              >
                <SelectTrigger
                  aria-label="New API key role"
                  className="w-[108px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="submit" size="sm">
                <Plus size={14} aria-hidden="true" />
                Create key
              </Button>
            </form>

            {loadingKeys ? (
              <div className="py-6 text-center text-[13px] text-muted-foreground">
                Loading API keys...
              </div>
            ) : apiKeys.length === 0 ? (
              <div className="py-6 text-center text-[13px] text-muted-foreground">
                No workspace API keys created yet.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Prefix</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead className="text-right">Revoke</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {apiKeys.map((key) => (
                    <TableRow key={key.id}>
                      <TableCell className="font-semibold text-foreground">
                        {key.name}
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                        {key.prefix}...
                      </TableCell>
                      <TableCell>
                        <Badge variant="success">{key.role}</Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                        {formatRelativeTime(key.createdAt)}
                      </TableCell>
                      <TableCell className="text-right">
                        <AlertDialog>
                          <AlertDialogTrigger
                            aria-label={`Revoke API key ${key.name}`}
                            className={cn(
                              buttonVariants({
                                variant: "outline",
                                size: "icon-sm",
                              }),
                            )}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </AlertDialogTrigger>
                          <AlertDialogBackdrop />
                          <AlertDialogContent>
                            <AlertDialogTitle>
                              Revoke API key "{key.name}"?
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                              Clients using key {key.prefix}... will immediately
                              lose API and MCP access.
                            </AlertDialogDescription>
                            <div className="flex justify-end gap-2">
                              <AlertDialogClose>Cancel</AlertDialogClose>
                              <AlertDialogClose
                                value="confirm"
                                destructive
                                data-agent-confirm={`Revokes API key ${key.name} (${key.prefix}...)`}
                                onClick={() => void handleRevokeKey(key)}
                              >
                                Revoke key permanently
                              </AlertDialogClose>
                            </div>
                          </AlertDialogContent>
                        </AlertDialog>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="inline-flex items-center gap-2">
              <Database size={15} aria-hidden="true" />
              <CardTitle>Workspaces & Knowledge Bases</CardTitle>
            </div>
          </CardHeader>

          <CardContent>
            <form
              className="flex flex-col gap-3"
              onSubmit={handleCreateWorkspace}
            >
              <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                <Field name="wsName">
                  <FieldLabel>New workspace name</FieldLabel>
                  <Input
                    value={wsName}
                    onValueChange={setWsName}
                    placeholder="Platform Engineering"
                    required
                  />
                </Field>
                <Field name="wsDesc">
                  <FieldLabel>Workspace description</FieldLabel>
                  <Input
                    value={wsDesc}
                    onValueChange={setWsDesc}
                    placeholder="Shared docs and architecture wikis"
                  />
                </Field>
              </div>
              <div className="flex justify-end">
                <Button type="submit" variant="outline" size="sm">
                  <Plus size={14} aria-hidden="true" />
                  Create workspace
                </Button>
              </div>
            </form>

            <Separator />

            <form className="flex flex-col gap-3" onSubmit={handleCreateKb}>
              <div className="grid grid-cols-[1.2fr_0.9fr_0.7fr] gap-2.5 max-[860px]:grid-cols-1">
                <Field name="settingsKbName">
                  <FieldLabel>New knowledge base</FieldLabel>
                  <Input
                    value={kbName}
                    onValueChange={setKbName}
                    placeholder="Core Architecture"
                    required
                  />
                </Field>
                <Field name="settingsKbMode">
                  <FieldLabel>KB mode</FieldLabel>
                  <Select
                    items={KB_MODE_ITEMS}
                    value={kbMode}
                    onValueChange={(val) => {
                      if (
                        val === "hybrid" ||
                        val === "docs" ||
                        val === "code"
                      ) {
                        setKbMode(val);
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
                <Field name="settingsKbLang">
                  <FieldLabel>KB language</FieldLabel>
                  <Input
                    value={kbLanguage}
                    onValueChange={setKbLanguage}
                    placeholder="en / zh-CN"
                  />
                </Field>
              </div>
              <Field name="settingsKbDesc">
                <FieldLabel>KB description</FieldLabel>
                <Input
                  value={kbDesc}
                  onValueChange={setKbDesc}
                  placeholder="Design docs, runbooks, and service references"
                />
              </Field>
              <div className="flex justify-end">
                <Button type="submit" size="sm" disabled={!activeWorkspace}>
                  <Plus size={14} aria-hidden="true" />
                  Create KB in {activeWorkspace?.name ?? "workspace"}
                </Button>
              </div>
            </form>

            {kbs.length > 0 && (
              <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
                {kbs.map((kb) => (
                  <div
                    key={kb.id}
                    className="flex items-center justify-between rounded-md bg-background px-2.5 py-2"
                  >
                    <div>
                      <div className="text-[13px] font-semibold text-foreground">
                        {kb.name}
                      </div>
                      <span className="font-mono text-xs text-muted-foreground">
                        {kb.id} / {kb.mode} / {kb.language}
                      </span>
                    </div>

                    <AlertDialog>
                      <AlertDialogTrigger
                        aria-label={`Delete knowledge base ${kb.name}`}
                        className={cn(
                          buttonVariants({
                            variant: "outline",
                            size: "icon-sm",
                          }),
                        )}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </AlertDialogTrigger>
                      <AlertDialogBackdrop />
                      <AlertDialogContent>
                        <AlertDialogTitle>
                          Delete knowledge base "{kb.name}"?
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          Permanently deletes {kb.name}, all OKF wiki pages,
                          sources, and indexed sections.
                        </AlertDialogDescription>
                        <div className="flex justify-end gap-2">
                          <AlertDialogClose>Cancel</AlertDialogClose>
                          <AlertDialogClose
                            value="confirm"
                            destructive
                            data-agent-confirm={`Deletes knowledge base ${kb.name} and all indexed pages`}
                            onClick={() => void handleDeleteKb(kb)}
                          >
                            Delete KB permanently
                          </AlertDialogClose>
                        </div>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                ))}
              </div>
            )}

            {workspaces.length > 0 && (
              <div className="text-xs text-muted-foreground">
                {workspaces.length}{" "}
                {workspaces.length === 1 ? "workspace" : "workspaces"} available
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="col-span-full">
          <CardHeader>
            <div className="inline-flex items-center gap-2">
              <Shield size={15} aria-hidden="true" />
              <CardTitle>
                Audit Logs ({activeWorkspace?.name ?? "Workspace"})
              </CardTitle>
            </div>
            <div className="flex items-center gap-2">
              <Select
                items={PAGE_SIZE_ITEMS}
                value={String(auditPageSize)}
                onValueChange={(val) => {
                  if (typeof val === "string" && val) {
                    setAuditPageSize(Number(val));
                    setAuditPage(1);
                  }
                }}
              >
                <SelectTrigger
                  aria-label="Audit logs per page"
                  className="w-[116px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                variant="outline"
                size="xs"
                onClick={() => void loadAudit()}
                disabled={loadingAudit}
              >
                <RefreshCw
                  size={12}
                  className={loadingAudit ? "animate-spin" : ""}
                  aria-hidden="true"
                />
                Refresh audit logs
              </Button>
            </div>
          </CardHeader>

          <CardContent>
            {auditError && (
              <div className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[13px] text-[#b91c1c]">
                {auditError}
              </div>
            )}

            {loadingAudit ? (
              <div className="py-7 text-center text-[13px] text-muted-foreground">
                Loading governance audit logs...
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="py-7 text-center text-[13px] text-muted-foreground">
                No governance events recorded for this workspace yet.
              </div>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Time</TableHead>
                      <TableHead>Action</TableHead>
                      <TableHead>Resource</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Request ID</TableHead>
                      <TableHead>Trace ID</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {auditLogs.map((log) => {
                      const traceId = log.traceId?.trim() || null;
                      const copyKey = `trace-${log.id}`;
                      return (
                        <TableRow key={log.id}>
                          <TableCell
                            className="font-mono text-xs tabular-nums text-muted-foreground"
                            title={log.createdAt}
                          >
                            {formatRelativeTime(log.createdAt)}
                          </TableCell>
                          <TableCell>
                            <code className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700">
                              {log.action}
                            </code>
                          </TableCell>
                          <TableCell>
                            <span className="font-semibold text-foreground">
                              {log.resourceType}
                            </span>
                            {log.resourceId && (
                              <span className="font-mono text-xs text-muted-foreground">
                                {" "}
                                / {log.resourceId}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge variant="success">{log.actorRole}</Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                            {log.requestId ?? "-"}
                          </TableCell>
                          <TableCell className="font-mono text-xs tabular-nums">
                            {traceId ? (
                              <Button
                                variant="outline"
                                size="xs"
                                className="h-6 gap-1.5 px-1.5 font-mono text-xs"
                                title={`${traceId} (click to copy)`}
                                aria-label={`Copy trace ID ${traceId.slice(0, 12)}`}
                                onClick={() => void copyText(copyKey, traceId)}
                              >
                                <span>{traceId.slice(0, 12)}</span>
                                {copiedId === copyKey ? (
                                  <Check size={11} aria-hidden="true" />
                                ) : (
                                  <Copy size={11} aria-hidden="true" />
                                )}
                              </Button>
                            ) : (
                              "-"
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    Page {auditPagination?.page ?? auditPage} / {totalPages} ·
                    Total {auditPagination?.total ?? auditLogs.length}
                  </span>

                  <Pagination
                    aria-label="Audit logs pagination"
                    page={auditPage}
                    pageCount={totalPages}
                    disabled={loadingAudit}
                    onPageChange={(nextPage) => setAuditPage(nextPage)}
                  >
                    <PaginationList>
                      {({ items }) => (
                        <>
                          <PaginationItem>
                            <PaginationPrevious>
                              <ChevronLeft size={13} aria-hidden="true" />
                              Previous
                            </PaginationPrevious>
                          </PaginationItem>
                          {items.map((item) => (
                            <PaginationItem key={item}>
                              {typeof item === "number" ? (
                                <PaginationLink page={item} />
                              ) : (
                                <PaginationEllipsis>
                                  <Ellipsis size={13} aria-hidden="true" />
                                </PaginationEllipsis>
                              )}
                            </PaginationItem>
                          ))}
                          <PaginationItem>
                            <PaginationNext>
                              Next
                              <ChevronRight size={13} aria-hidden="true" />
                            </PaginationNext>
                          </PaginationItem>
                        </>
                      )}
                    </PaginationList>
                  </Pagination>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
