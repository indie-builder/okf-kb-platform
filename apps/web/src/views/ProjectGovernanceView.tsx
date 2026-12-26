import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  KeyRound,
  Plus,
  RefreshCw,
  Shield,
  Terminal,
  Trash2,
  UserPlus,
  Users,
  Workflow,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  addWorkspaceMember,
  createApiKey,
  deleteApiKey,
  getWorkspaceWithMembers,
  listApiKeys,
  listAuditLogs,
  removeWorkspaceMember,
  updateWorkspaceMemberRole,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import type { GovernanceTab } from "@/lib/router";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  ApiKey,
  AuditLog,
  KnowledgeBase,
  PaginationMeta,
  RbacRole,
  Workspace,
  WorkspaceMember,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface ProjectGovernanceViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kbs: KnowledgeBase[];
  activeTab: GovernanceTab;
  onChangeTab: (tab: GovernanceTab) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type McpClientKind = "claude-code" | "cursor" | "codex" | "antigravity";

const ROLE_LABELS: Record<RbacRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读成员",
};

const ROLE_ITEMS = [
  { value: "owner", label: "所有者" },
  { value: "admin", label: "管理员" },
  { value: "editor", label: "编辑者" },
  { value: "viewer", label: "只读成员" },
];

function initialsForMember(member: WorkspaceMember): string {
  const source = (member.name || member.email || member.userId).trim();
  if (!source) return "?";
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

const PAGE_SIZE_ITEMS = [
  { value: "25", label: "25 条/页" },
  { value: "50", label: "50 条/页" },
  { value: "100", label: "100 条/页" },
];

export function ProjectGovernanceView({
  config,
  workspace,
  kbs,
  activeTab,
  onChangeTab,
  onNotify,
}: ProjectGovernanceViewProps) {
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberName, setMemberName] = useState("");
  const [memberRole, setMemberRole] = useState<RbacRole>("editor");

  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [keyRole, setKeyRole] = useState<RbacRole>("editor");

  const [mcpClient, setMcpClient] = useState<McpClientKind>("claude-code");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditPagination, setAuditPagination] = useState<PaginationMeta | null>(
    null,
  );
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(25);

  const loadMembers = useCallback(async () => {
    if (!workspace) return;
    setLoadingMembers(true);
    try {
      const data = await getWorkspaceWithMembers(config, workspace.id);
      setMembers(data.members ?? []);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载项目成员失败",
        "error",
      );
    } finally {
      setLoadingMembers(false);
    }
  }, [workspace, config, onNotify]);

  const loadKeys = useCallback(async () => {
    if (!workspace) return;
    setLoadingKeys(true);
    try {
      const list = await listApiKeys(config, workspace.id);
      setApiKeys(list);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载 API 密钥失败",
        "error",
      );
    } finally {
      setLoadingKeys(false);
    }
  }, [workspace, config, onNotify]);

  const loadAudit = useCallback(async () => {
    if (!workspace) return;
    setLoadingAudit(true);
    setAuditError(null);
    try {
      const response = await listAuditLogs(config, workspace.id, {
        page: auditPage,
        pageSize: auditPageSize,
      });
      setAuditLogs(response.logs);
      setAuditPagination(response.pagination ?? null);
    } catch (err) {
      setAuditLogs([]);
      setAuditPagination(null);
      setAuditError(err instanceof Error ? err.message : "加载审计日志失败");
    } finally {
      setLoadingAudit(false);
    }
  }, [workspace, auditPage, auditPageSize, config]);

  useEffect(() => {
    setAuditPage(1);
    void loadMembers();
    void loadKeys();
  }, [workspace?.id, loadMembers, loadKeys]);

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
  const firstKbId = kbs[0]?.id;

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
    const wsId = workspace?.id ?? "ws-default";
    const kbFlag = firstKbId ? ` --kb ${firstKbId}` : "";
    return `okfkb login --server ${effectiveOrigin} --api-key ${effectiveKey} --workspace ${wsId}
okfkb doctor
okfkb push ./docs${kbFlag} --compile
okfkb search "authentication flow"${kbFlag} --mode hybrid
okfkb ask "如何验证 Grounded Claims 漂移？"${kbFlag}
okfkb pull ./okf-export${kbFlag} --format okf
okfkb audit --workspace ${wsId} --page 1 --page-size 25
okfkb mcp install cursor --dry-run`;
  }, [workspace?.id, firstKbId, effectiveOrigin, effectiveKey]);

  const copyText = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    onNotify("已复制到剪贴板", "success");
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1800);
  };

  const handleAddMember = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !memberEmail.trim()) return;
    try {
      const created = await addWorkspaceMember(config, workspace.id, {
        email: memberEmail.trim(),
        name: memberName.trim() || undefined,
        role: memberRole,
      });
      setMemberEmail("");
      setMemberName("");
      setAddMemberOpen(false);
      await loadMembers();
      void loadAudit();
      onNotify(
        `已添加成员 ${created.email}（${ROLE_LABELS[created.role] ?? created.role}）`,
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "添加项目成员失败",
        "error",
      );
    }
  };

  const handleRoleChange = async (member: WorkspaceMember, role: RbacRole) => {
    if (!workspace || member.role === role) return;
    try {
      await updateWorkspaceMemberRole(config, workspace.id, member.id, role);
      await loadMembers();
      void loadAudit();
      onNotify(`已将 ${member.email} 角色调整为 ${role}`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "更新角色失败", "error");
    }
  };

  const handleRemoveMember = async (member: WorkspaceMember) => {
    if (!workspace) return;
    try {
      await removeWorkspaceMember(config, workspace.id, member.id);
      await loadMembers();
      void loadAudit();
      onNotify(`已移除成员 ${member.email}`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "移除成员失败", "error");
    }
  };

  const handleCreateKey = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !keyName.trim()) return;
    try {
      const created = await createApiKey(config, workspace.id, {
        name: keyName.trim(),
        role: keyRole,
      });
      setCreatedSecret(created.secretKey);
      setKeyName("");
      setCreateKeyOpen(false);
      await loadKeys();
      void loadAudit();
      onNotify(`已创建 API 密钥「${created.apiKey.name}」`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "创建 API 密钥失败",
        "error",
      );
    }
  };

  const handleRevokeKey = async (key: ApiKey) => {
    if (!workspace) return;
    try {
      await deleteApiKey(config, workspace.id, key.id);
      await loadKeys();
      void loadAudit();
      onNotify(`已吊销 API 密钥「${key.name}」`, "info");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "吊销 API 密钥失败",
        "error",
      );
    }
  };

  const totalPages = Math.max(1, auditPagination?.totalPages ?? 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header className="shrink-0 border-b border-border bg-card">
        <div className="mx-auto max-w-[1360px] px-7 pt-5 pb-3 max-[860px]:px-4">
          <h1 className="m-0 text-xl font-bold tracking-tight text-foreground">
            项目治理 · {workspace?.name ?? "默认项目"}
          </h1>
          <p className="m-0 mt-1 text-[13px] text-muted-foreground">
            管理当前项目的 RBAC 成员权限、API 密钥、Remote MCP / CLI
            接入配置及全链路可追踪审计日志。
          </p>
        </div>

        <div className="mx-auto max-w-[1360px] px-7 max-[860px]:px-4">
          <Tabs
            className="h-11 overflow-x-auto"
            value={activeTab}
            onValueChange={(val) => {
              if (
                val === "members" ||
                val === "keys" ||
                val === "mcp" ||
                val === "audit"
              ) {
                onChangeTab(val);
              }
            }}
          >
            <TabsList variant="underline" aria-label="项目治理导航">
              <TabsTab value="members" variant="underline">
                <Users size={14} aria-hidden="true" />
                成员与权限 (RBAC)
              </TabsTab>
              <TabsTab value="keys" variant="underline">
                <KeyRound size={14} aria-hidden="true" />
                API 密钥
              </TabsTab>
              <TabsTab value="mcp" variant="underline">
                <Workflow size={14} aria-hidden="true" />
                MCP 与 CLI 接入
              </TabsTab>
              <TabsTab value="audit" variant="underline">
                <Shield size={14} aria-hidden="true" />
                审计日志
              </TabsTab>
            </TabsList>
          </Tabs>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-7 py-6 max-[860px]:px-4">
        <div className="mx-auto max-w-[1360px]">
          <Tabs value={activeTab}>
            <TabsPanel value="members">
              <Card>
                <CardHeader>
                  <div className="inline-flex items-center gap-2">
                    <Users size={15} aria-hidden="true" />
                    <CardTitle>
                      项目成员与 RBAC 角色 ({members.length})
                    </CardTitle>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={loadingMembers}
                      onClick={() => void loadMembers()}
                    >
                      <RefreshCw
                        size={13}
                        className={loadingMembers ? "animate-spin" : ""}
                        aria-hidden="true"
                      />
                      刷新
                    </Button>
                    <Button size="sm" onClick={() => setAddMemberOpen(true)}>
                      <UserPlus size={14} aria-hidden="true" />
                      添加成员
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  {loadingMembers ? (
                    <div className="py-8 text-center text-[13px] text-muted-foreground">
                      正在加载项目成员...
                    </div>
                  ) : members.length === 0 ? (
                    <div className="py-8 text-center text-[13px] text-muted-foreground">
                      当前项目暂无显式成员记录，点击右上角「添加成员」即可分配
                      RBAC 权限。
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>成员</TableHead>
                          <TableHead>邮箱</TableHead>
                          <TableHead>RBAC 角色</TableHead>
                          <TableHead>加入时间</TableHead>
                          <TableHead className="text-right">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {members.map((member) => (
                          <TableRow key={member.id}>
                            <TableCell>
                              <div className="flex items-center gap-2.5">
                                <span
                                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[#E6F0FF] font-mono text-xs font-semibold text-[#1B5FD6]"
                                  aria-hidden="true"
                                >
                                  {initialsForMember(member)}
                                </span>
                                <span className="font-semibold text-foreground">
                                  {member.name || member.userId}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              {member.email}
                            </TableCell>
                            <TableCell>
                              <Select
                                items={ROLE_ITEMS}
                                value={member.role}
                                onValueChange={(val) => {
                                  if (
                                    val === "owner" ||
                                    val === "admin" ||
                                    val === "editor" ||
                                    val === "viewer"
                                  ) {
                                    void handleRoleChange(member, val);
                                  }
                                }}
                              >
                                <SelectTrigger
                                  aria-label={`修改 ${member.email} 的角色`}
                                  className="w-[152px]"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {ROLE_ITEMS.map((item) => (
                                    <SelectItem
                                      key={item.value}
                                      value={item.value}
                                    >
                                      {item.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                              {formatRelativeTime(member.createdAt)}
                            </TableCell>
                            <TableCell className="text-right">
                              <AlertDialog>
                                <AlertDialogTrigger
                                  aria-label={`移除成员 ${member.email}`}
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
                                    移除成员「{member.email}」？
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    该成员将失去当前项目的访问权限（系统自动保护最后一位
                                    owner 不被误删）。
                                  </AlertDialogDescription>
                                  <div className="flex justify-end gap-2">
                                    <AlertDialogClose>取消</AlertDialogClose>
                                    <AlertDialogClose
                                      value="confirm"
                                      destructive
                                      data-agent-confirm={`从项目中移除成员 ${member.email}`}
                                      onClick={() =>
                                        void handleRemoveMember(member)
                                      }
                                    >
                                      确认移除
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
            </TabsPanel>

            <TabsPanel value="keys">
              <Card>
                <CardHeader>
                  <div className="inline-flex items-center gap-2">
                    <KeyRound size={15} aria-hidden="true" />
                    <CardTitle>项目 API 密钥 ({apiKeys.length})</CardTitle>
                  </div>
                  <Button size="sm" onClick={() => setCreateKeyOpen(true)}>
                    <Plus size={14} aria-hidden="true" />
                    创建 API 密钥
                  </Button>
                </CardHeader>
                <CardContent>
                  {createdSecret && (
                    <div
                      data-agent-hidden
                      className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#9be8ba] bg-[#E6F9EE] px-4 py-3 text-[13px] text-[#007A33]"
                    >
                      <div className="min-w-0 break-all">
                        <strong>新密钥明文（仅展示一次，请立即保存）：</strong>{" "}
                        <code className="rounded border border-[#9be8ba] bg-white px-1.5 py-0.5 font-mono text-xs text-foreground">
                          {createdSecret}
                        </code>
                      </div>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void copyText("secret", createdSecret)}
                      >
                        <Copy size={12} aria-hidden="true" />
                        复制密钥
                      </Button>
                    </div>
                  )}

                  {loadingKeys ? (
                    <div className="py-8 text-center text-[13px] text-muted-foreground">
                      正在加载 API 密钥...
                    </div>
                  ) : apiKeys.length === 0 ? (
                    <div className="py-8 text-center text-[13px] text-muted-foreground">
                      当前项目尚未创建 API 密钥，点击右上角「创建 API
                      密钥」生成。
                    </div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>名称</TableHead>
                          <TableHead>前缀</TableHead>
                          <TableHead>权限角色</TableHead>
                          <TableHead>创建时间</TableHead>
                          <TableHead className="text-right">吊销</TableHead>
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
                              <Badge variant="success">
                                {ROLE_LABELS[key.role] ?? key.role}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                              {formatRelativeTime(key.createdAt)}
                            </TableCell>
                            <TableCell className="text-right">
                              <AlertDialog>
                                <AlertDialogTrigger
                                  aria-label={`吊销密钥 ${key.name}`}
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
                                    吊销 API 密钥「{key.name}」？
                                  </AlertDialogTitle>
                                  <AlertDialogDescription>
                                    吊销后使用 {key.prefix}...
                                    的客户端将立即失去 REST 与 MCP 访问权限。
                                  </AlertDialogDescription>
                                  <div className="flex justify-end gap-2">
                                    <AlertDialogClose>取消</AlertDialogClose>
                                    <AlertDialogClose
                                      value="confirm"
                                      destructive
                                      data-agent-confirm={`永久吊销 API 密钥 ${key.name}`}
                                      onClick={() => void handleRevokeKey(key)}
                                    >
                                      确认吊销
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
            </TabsPanel>

            <TabsPanel value="mcp">
              <div className="grid grid-cols-2 items-start gap-5 max-[1120px]:grid-cols-1">
                <Card>
                  <CardHeader>
                    <div className="inline-flex items-center gap-2">
                      <Workflow size={15} aria-hidden="true" />
                      <CardTitle>Remote Streamable HTTP MCP 接入</CardTitle>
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
                      <TabsList aria-label="MCP 客户端配置格式">
                        <TabsTab value="claude-code">Claude Code</TabsTab>
                        <TabsTab value="cursor">Cursor</TabsTab>
                        <TabsTab value="codex">Codex</TabsTab>
                        <TabsTab value="antigravity">Antigravity</TabsTab>
                      </TabsList>
                    </Tabs>
                  </CardHeader>
                  <CardContent>
                    <p className="m-0 text-[13px] text-muted-foreground">
                      直接连接{" "}
                      <code className="rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-foreground">
                        {mcpUrl}
                      </code>
                      ，自动获得全部 13 个 OKF 检索、问答与协作编纂 MCP 工具。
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
                        {copiedId === "mcp" ? "已复制" : "复制配置"}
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
                      <CardTitle>okfkb CLI 快速命令</CardTitle>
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
                      {copiedId === "cli" ? "已复制" : "复制命令"}
                    </Button>
                  </CardHeader>
                  <CardContent>
                    <p className="m-0 text-[13px] text-muted-foreground">
                      已预填当前项目 ID 与 API
                      Key，可直接推送本地目录、执行混合检索、拉取 OKF v0.3
                      或查看审计记录。
                    </p>
                    <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 font-mono text-xs leading-relaxed text-[#F3F4F6]">
                      {cliSnippet}
                    </pre>
                  </CardContent>
                </Card>
              </div>
            </TabsPanel>

            <TabsPanel value="audit">
              <Card>
                <CardHeader>
                  <div className="inline-flex items-center gap-2">
                    <Shield size={15} aria-hidden="true" />
                    <CardTitle>
                      项目审计日志（{workspace?.name ?? "默认项目"}）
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
                        aria-label="审计日志每页条数"
                        className="w-[118px]"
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
                      刷新日志
                    </Button>
                  </div>
                </CardHeader>

                <CardContent>
                  {auditError && (
                    <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]">
                      {auditError}
                    </div>
                  )}

                  {loadingAudit ? (
                    <div className="py-8 text-center text-[13px] text-muted-foreground">
                      正在加载审计日志...
                    </div>
                  ) : auditLogs.length === 0 ? (
                    <div className="py-8 text-center text-[13px] text-muted-foreground">
                      当前项目暂无治理审计记录。
                    </div>
                  ) : (
                    <>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>时间</TableHead>
                            <TableHead>动作</TableHead>
                            <TableHead>目标资源</TableHead>
                            <TableHead>操作角色</TableHead>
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
                                  <code className="rounded-md border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-foreground">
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
                                  <Badge variant="success">
                                    {ROLE_LABELS[log.actorRole] ??
                                      log.actorRole}
                                  </Badge>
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
                                      title={`${traceId}（点击复制）`}
                                      aria-label={`复制 Trace ID ${traceId.slice(0, 12)}`}
                                      onClick={() =>
                                        void copyText(copyKey, traceId)
                                      }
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
                          第 {auditPagination?.page ?? auditPage} / {totalPages}{" "}
                          页 · 共 {auditPagination?.total ?? auditLogs.length}{" "}
                          条
                        </span>

                        <Pagination
                          aria-label="审计日志分页导航"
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
                                    上一页
                                  </PaginationPrevious>
                                </PaginationItem>
                                {items.map((item) => (
                                  <PaginationItem key={item}>
                                    {typeof item === "number" ? (
                                      <PaginationLink page={item} />
                                    ) : (
                                      <PaginationEllipsis>
                                        <Ellipsis
                                          size={13}
                                          aria-hidden="true"
                                        />
                                      </PaginationEllipsis>
                                    )}
                                  </PaginationItem>
                                ))}
                                <PaginationItem>
                                  <PaginationNext>
                                    下一页
                                    <ChevronRight
                                      size={13}
                                      aria-hidden="true"
                                    />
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
            </TabsPanel>
          </Tabs>
        </div>
      </div>

      <Dialog open={addMemberOpen} onOpenChange={setAddMemberOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>添加项目成员</DialogTitle>
              <DialogDescription>
                为项目「{workspace?.name ?? "默认项目"}」添加团队成员并分配 RBAC
                角色。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭添加成员弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>
          <form className="flex flex-col gap-3" onSubmit={handleAddMember}>
            <Field name="dialogMemberEmail">
              <FieldLabel>成员邮箱</FieldLabel>
              <Input
                type="email"
                value={memberEmail}
                onValueChange={setMemberEmail}
                placeholder="engineer@company.com"
                required
              />
            </Field>
            <Field name="dialogMemberName">
              <FieldLabel>显示名称（可选）</FieldLabel>
              <Input
                value={memberName}
                onValueChange={setMemberName}
                placeholder="例如：张工"
              />
            </Field>
            <Field name="dialogMemberRole">
              <FieldLabel>RBAC 角色</FieldLabel>
              <Select
                items={ROLE_ITEMS}
                value={memberRole}
                onValueChange={(val) => {
                  if (
                    val === "owner" ||
                    val === "admin" ||
                    val === "editor" ||
                    val === "viewer"
                  ) {
                    setMemberRole(val);
                  }
                }}
              >
                <SelectTrigger>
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
            </Field>
            <div className="mt-1 flex justify-end gap-2">
              <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                取消
              </DialogClose>
              <Button type="submit" size="sm">
                <UserPlus size={14} aria-hidden="true" />
                确认添加
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={createKeyOpen} onOpenChange={setCreateKeyOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>创建项目 API 密钥</DialogTitle>
              <DialogDescription>
                用于 Cursor、Claude Code Remote MCP 或 okfkb CLI 鉴权访问。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭创建密钥弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>
          <form className="flex flex-col gap-3" onSubmit={handleCreateKey}>
            <Field name="dialogKeyName">
              <FieldLabel>密钥名称</FieldLabel>
              <Input
                value={keyName}
                onValueChange={setKeyName}
                placeholder="例如：Cursor IDE / CI 流水线"
                required
              />
            </Field>
            <Field name="dialogKeyRole">
              <FieldLabel>权限角色</FieldLabel>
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
                <SelectTrigger>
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
            </Field>
            <div className="mt-1 flex justify-end gap-2">
              <DialogClose className="inline-flex h-8 cursor-pointer items-center justify-center rounded-[10px] px-3 text-[13px] font-medium text-foreground/80 hover:bg-secondary">
                取消
              </DialogClose>
              <Button type="submit" size="sm">
                <Plus size={14} aria-hidden="true" />
                生成密钥
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
