import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  KeyRound,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ScrollText,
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
  PageHeader,
  PageSettingBody,
  PageSettingRow,
  PageSettingSection,
  PageShell,
} from "@/components/layout/PageShell";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import type { GovernanceSubView } from "@/lib/router";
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
import { formatRelativeTime, localizeAuditAction } from "@/utils/markdown";

interface ProjectGovernanceViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kbs: KnowledgeBase[];
  activeView: GovernanceSubView;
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

const PAGE_SIZE_ITEMS = [
  { value: "25", label: "25 条/页" },
  { value: "50", label: "50 条/页" },
  { value: "100", label: "100 条/页" },
];

const API_KEY_PRESETS: Array<{ label: string; role: RbacRole }> = [
  { label: "Cursor IDE", role: "editor" },
  { label: "Claude Code", role: "editor" },
  { label: "Codex CLI", role: "editor" },
  { label: "CI 流水线", role: "admin" },
  { label: "只读集成", role: "viewer" },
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

export function ProjectGovernanceView({
  config,
  workspace,
  kbs,
  activeView,
  onNotify,
}: ProjectGovernanceViewProps) {
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberName, setMemberName] = useState("");
  const [showCustomMemberName, setShowCustomMemberName] = useState(false);
  const [memberRole, setMemberRole] = useState<RbacRole>("editor");
  const [pendingRemoveMember, setPendingRemoveMember] =
    useState<WorkspaceMember | null>(null);

  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [keyRole, setKeyRole] = useState<RbacRole>("editor");
  const [pendingRevokeKey, setPendingRevokeKey] = useState<ApiKey | null>(null);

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
    const cleanEmail = memberEmail.trim();
    const derivedName = cleanEmail.split("@")[0]?.trim() || undefined;
    try {
      const created = await addWorkspaceMember(config, workspace.id, {
        email: cleanEmail,
        name: memberName.trim() || derivedName,
        role: memberRole,
      });
      setMemberEmail("");
      setMemberName("");
      setShowCustomMemberName(false);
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
      onNotify(
        `已将 ${member.email} 角色调整为 ${ROLE_LABELS[role] ?? role}`,
        "success",
      );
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
    <PageShell>
      {activeView === "members" ? (
        <>
          <PageHeader
            icon={<Users size={16} />}
            title="成员与权限 (RBAC)"
            count={members.length}
            meta={
              <span className="text-[12px] text-[#6B7280]">
                {workspace?.name ?? "默认项目"}
              </span>
            }
            actions={
              <>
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
              </>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto bg-white">
            {loadingMembers ? (
              <div className="py-12 text-center text-[13px] text-[#6B7280]">
                正在加载项目成员...
              </div>
            ) : members.length === 0 ? (
              <div className="py-14 text-center text-[13px] text-[#6B7280]">
                当前项目暂无显式成员记录，点击右上角「添加成员」即可分配 RBAC
                权限。
              </div>
            ) : (
              <div className="flex flex-col">
                <div className="grid grid-cols-[minmax(180px,1.2fr)_minmax(200px,1.3fr)_172px_120px_72px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[860px]:hidden">
                  <span>成员</span>
                  <span>邮箱</span>
                  <span>RBAC 角色</span>
                  <span>加入时间</span>
                  <span className="text-right">操作</span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {members.map((member) => (
                    <div
                      key={member.id}
                      className="grid min-h-[52px] grid-cols-[minmax(180px,1.2fr)_minmax(200px,1.3fr)_172px_120px_72px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[860px]:flex max-[860px]:flex-wrap max-[860px]:px-4"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[#E6F0FF] font-mono text-[11px] font-semibold text-[#1B5FD6]"
                          aria-hidden="true"
                        >
                          {initialsForMember(member)}
                        </span>
                        <span className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                          {member.name || member.userId}
                        </span>
                      </div>

                      <div className="truncate font-mono text-[12px] text-[#6B7280]">
                        {member.email}
                      </div>

                      <div>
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
                            className="h-8 w-[148px]"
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
                      </div>

                      <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                        {formatRelativeTime(member.createdAt)}
                      </div>

                      <div className="flex justify-end">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多操作 ${member.email}`}
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              destructive
                              onSelect={() => setPendingRemoveMember(member)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              移除成员
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      ) : activeView === "api-keys" ? (
        <>
          <PageHeader
            icon={<KeyRound size={16} />}
            title="API 密钥"
            count={apiKeys.length}
            meta={
              <span className="text-[12px] text-[#6B7280]">
                {workspace?.name ?? "默认项目"} · REST / MCP / CLI 鉴权凭据
              </span>
            }
            actions={
              <Button size="sm" onClick={() => setCreateKeyOpen(true)}>
                <Plus size={14} aria-hidden="true" />
                创建 API 密钥
              </Button>
            }
          />

          {createdSecret && (
            <div
              data-agent-hidden
              className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[#9be8ba] bg-[#E6F9EE] px-6 py-3 text-[13px] text-[#007A33]"
            >
              <div className="min-w-0 break-all">
                <strong>新密钥明文（仅展示一次，请立即保存）：</strong>{" "}
                <code className="rounded border border-[#9be8ba] bg-white px-1.5 py-0.5 font-mono text-xs text-[#0F0F10]">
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

          <div className="min-h-0 flex-1 overflow-y-auto bg-white">
            {loadingKeys ? (
              <div className="py-12 text-center text-[13px] text-[#6B7280]">
                正在加载 API 密钥...
              </div>
            ) : apiKeys.length === 0 ? (
              <div className="py-14 text-center text-[13px] text-[#6B7280]">
                当前项目尚未创建 API 密钥，点击右上角「创建 API 密钥」生成。
              </div>
            ) : (
              <div className="flex flex-col">
                <div className="grid grid-cols-[minmax(200px,1.5fr)_160px_120px_130px_72px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[860px]:hidden">
                  <span>密钥名称</span>
                  <span>密钥前缀</span>
                  <span>权限角色</span>
                  <span>创建时间</span>
                  <span className="text-right">操作</span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {apiKeys.map((key) => (
                    <div
                      key={key.id}
                      className="grid min-h-[50px] grid-cols-[minmax(200px,1.5fr)_160px_120px_130px_72px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[860px]:flex max-[860px]:flex-wrap max-[860px]:px-4"
                    >
                      <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                        {key.name}
                      </div>
                      <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                        {key.prefix}...
                      </div>
                      <div>
                        <Badge variant="success">
                          {ROLE_LABELS[key.role] ?? key.role}
                        </Badge>
                      </div>
                      <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                        {formatRelativeTime(key.createdAt)}
                      </div>
                      <div className="flex justify-end">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多操作 ${key.name}`}
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              destructive
                              onSelect={() => setPendingRevokeKey(key)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              吊销密钥
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      ) : activeView === "integrations" ? (
        <>
          <PageHeader
            icon={<Workflow size={16} />}
            title="MCP 与 CLI 接入"
            meta={
              <span className="text-[12px] text-[#6B7280]">
                {workspace?.name ?? "默认项目"} · Remote Streamable HTTP MCP &
                okfkb
              </span>
            }
          />

          <PageSettingBody>
            <PageSettingSection
              title="Remote Streamable HTTP MCP 接入"
              description="连接任意支持 MCP 的 AI 编程工具或 Agent，自动获得全部 13 个 OKF 检索、问答与协作编纂工具。"
            >
              <PageSettingRow
                label="MCP 服务端点"
                description="支持 Streamable HTTP 协议及 Bearer API Key 鉴权。"
              >
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-1.5 font-mono text-[12px] text-[#0F0F10]">
                    {mcpUrl}
                  </code>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void copyText("mcp-url", mcpUrl)}
                  >
                    {copiedId === "mcp-url" ? (
                      <Check size={13} aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                    {copiedId === "mcp-url" ? "已复制" : "复制"}
                  </Button>
                </div>
              </PageSettingRow>

              <PageSettingRow
                label="客户端配置格式"
                description="选择您的 IDE 或 Agent 客户端，生成开箱即用的配置片段。"
              >
                <SegmentedControl
                  aria-label="MCP 客户端配置格式"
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
                  <SegmentedControlItem value="claude-code">
                    Claude Code
                  </SegmentedControlItem>
                  <SegmentedControlItem value="cursor">
                    Cursor
                  </SegmentedControlItem>
                  <SegmentedControlItem value="codex">
                    Codex
                  </SegmentedControlItem>
                  <SegmentedControlItem value="antigravity">
                    Antigravity
                  </SegmentedControlItem>
                </SegmentedControl>
              </PageSettingRow>

              <div className="pt-4">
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
              </div>
            </PageSettingSection>

            <PageSettingSection
              title="okfkb CLI 快速命令"
              description="已预填当前项目 ID 与 API Key，可直接推送本地目录、执行混合检索、拉取 OKF v0.3 或查看审计记录。"
              actions={
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void copyText("cli", cliSnippet)}
                >
                  {copiedId === "cli" ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Terminal size={12} aria-hidden="true" />
                  )}
                  {copiedId === "cli" ? "已复制" : "复制命令"}
                </Button>
              }
            >
              <div className="pt-4">
                <pre className="m-0 overflow-x-auto rounded-xl border border-[#303032] bg-[#0F0F10] px-4 py-3.5 font-mono text-xs leading-relaxed text-[#F3F4F6]">
                  {cliSnippet}
                </pre>
              </div>
            </PageSettingSection>
          </PageSettingBody>
        </>
      ) : (
        <>
          <PageHeader
            icon={<ScrollText size={16} />}
            title="审计日志"
            count={auditPagination?.total ?? auditLogs.length}
            meta={
              <span className="text-[12px] text-[#6B7280]">
                {workspace?.name ?? "默认项目"} · 全链路 Request ID & Trace ID
              </span>
            }
            actions={
              <>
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
                    className="h-8 w-[112px]"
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
                  size="sm"
                  onClick={() => void loadAudit()}
                  disabled={loadingAudit}
                >
                  <RefreshCw
                    size={13}
                    className={loadingAudit ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  刷新
                </Button>
              </>
            }
          />

          {auditError && (
            <div className="shrink-0 border-b border-[#fecdca] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]">
              {auditError}
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto bg-white">
            {loadingAudit ? (
              <div className="py-12 text-center text-[13px] text-[#6B7280]">
                正在加载审计日志...
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="py-14 text-center text-[13px] text-[#6B7280]">
                当前项目暂无治理审计记录。
              </div>
            ) : (
              <div className="flex flex-col">
                <div className="grid grid-cols-[110px_minmax(190px,1.2fr)_minmax(180px,1.2fr)_92px_130px_136px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[1080px]:hidden">
                  <span>时间</span>
                  <span>操作动作</span>
                  <span>目标资源</span>
                  <span>角色</span>
                  <span>Request ID</span>
                  <span className="text-right">Trace ID</span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {auditLogs.map((log) => {
                    const traceId = log.traceId?.trim() || null;
                    const copyKey = `trace-${log.id}`;
                    return (
                      <div
                        key={log.id}
                        className="grid min-h-[48px] grid-cols-[110px_minmax(190px,1.2fr)_minmax(180px,1.2fr)_92px_130px_136px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[1080px]:flex max-[1080px]:flex-wrap max-[860px]:px-4"
                      >
                        <div
                          className="font-mono text-[12px] tabular-nums text-[#6B7280]"
                          title={log.createdAt}
                        >
                          {formatRelativeTime(log.createdAt)}
                        </div>

                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                            {localizeAuditAction(log.action)}
                          </span>
                          <code className="hidden rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[10.5px] text-[#6B7280] xl:inline">
                            {log.action}
                          </code>
                        </div>

                        <div className="truncate text-[12.5px]">
                          <span className="font-medium text-[#0F0F10]">
                            {log.resourceType}
                          </span>
                          {log.resourceId && (
                            <span className="font-mono text-[11.5px] text-[#6B7280]">
                              {" / "}
                              {log.resourceId}
                            </span>
                          )}
                        </div>

                        <div>
                          <Badge variant="success">
                            {ROLE_LABELS[log.actorRole] ?? log.actorRole}
                          </Badge>
                        </div>

                        <div className="truncate font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                          {log.requestId ?? "-"}
                        </div>

                        <div className="flex justify-end font-mono text-[11.5px] tabular-nums">
                          {traceId ? (
                            <Button
                              variant="outline"
                              size="xs"
                              className="h-6 gap-1.5 px-1.5 font-mono text-[11px]"
                              title={`${traceId}（点击复制）`}
                              aria-label={`复制 Trace ID ${traceId.slice(0, 12)}`}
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
                            <span className="text-[#9CA3AF]">-</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {auditLogs.length > 0 && (
            <div className="flex h-[48px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[#EAECEF] bg-[#FAFAFB] px-6 max-[860px]:h-auto max-[860px]:px-4 max-[860px]:py-2">
              <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                第 {auditPagination?.page ?? auditPage} / {totalPages} 页 · 共{" "}
                {auditPagination?.total ?? auditLogs.length} 条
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
                              <Ellipsis size={13} aria-hidden="true" />
                            </PaginationEllipsis>
                          )}
                        </PaginationItem>
                      ))}
                      <PaginationItem>
                        <PaginationNext>
                          下一页
                          <ChevronRight size={13} aria-hidden="true" />
                        </PaginationNext>
                      </PaginationItem>
                    </>
                  )}
                </PaginationList>
              </Pagination>
            </div>
          )}
        </>
      )}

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
            {showCustomMemberName ? (
              <Field name="dialogMemberName">
                <FieldLabel>显示名称（可选）</FieldLabel>
                <Input
                  value={memberName}
                  onValueChange={setMemberName}
                  placeholder={memberEmail.trim().split("@")[0] || "例如：张工"}
                />
              </Field>
            ) : (
              <div className="flex items-center justify-between gap-2 text-[12px] text-[#6B7280]">
                <span className="truncate">
                  {memberEmail.trim().includes("@")
                    ? `默认显示名：${memberEmail.trim().split("@")[0]}`
                    : "显示名称将自动按邮箱前缀生成"}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 shrink-0 px-1.5 text-[12px] text-[#256FE8]"
                  onClick={() => setShowCustomMemberName(true)}
                >
                  自定义名称
                </Button>
              </div>
            )}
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
            <div className="flex flex-wrap items-center gap-1.5">
              {API_KEY_PRESETS.map((preset) => {
                const active = keyName === preset.label;
                return (
                  <Button
                    key={preset.label}
                    variant={active ? "secondary" : "outline"}
                    size="xs"
                    className="h-6 rounded-full px-2.5 text-[11.5px] font-normal"
                    onClick={() => {
                      setKeyName(preset.label);
                      setKeyRole(preset.role);
                    }}
                  >
                    {preset.label}
                  </Button>
                );
              })}
            </div>
            <Field name="dialogKeyName">
              <FieldLabel>密钥名称</FieldLabel>
              <Input
                value={keyName}
                onValueChange={setKeyName}
                placeholder="点选上方常用用途或自定义名称"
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

      <AlertDialog
        open={pendingRemoveMember !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoveMember(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            移除成员「{pendingRemoveMember?.email ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            该成员将失去当前项目的访问权限（系统自动保护最后一位所有者不被误删）。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`从项目中移除成员 ${pendingRemoveMember?.email ?? ""}`}
              onClick={() => {
                const target = pendingRemoveMember;
                setPendingRemoveMember(null);
                if (target) void handleRemoveMember(target);
              }}
            >
              确认移除
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingRevokeKey !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRevokeKey(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            吊销 API 密钥「{pendingRevokeKey?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            吊销后使用 {pendingRevokeKey?.prefix ?? ""}... 的客户端将立即失去
            REST 与 MCP 访问权限。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`永久吊销 API 密钥 ${pendingRevokeKey?.name ?? ""}`}
              onClick={() => {
                const target = pendingRevokeKey;
                setPendingRevokeKey(null);
                if (target) void handleRevokeKey(target);
              }}
            >
              确认吊销
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
