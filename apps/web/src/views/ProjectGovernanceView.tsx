import { API_KEY_SCOPES } from "@okf-kb/shared";
import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  KeyRound,
  Mail,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Settings,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createApiKey,
  createInvitation,
  deleteApiKey,
  deleteWorkspace,
  getWorkspaceWithMembers,
  listApiKeys,
  listAuditLogs,
  listInvitations,
  removeWorkspaceMember,
  revokeInvitation,
  transferWorkspaceOwnership,
  updateWorkspace,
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
import { Textarea } from "@/components/ui/textarea";
import { useAuth, usePermissions } from "@/lib/auth-context";
import type { GovernanceSubView } from "@/lib/router";
import type {
  ApiConfig,
  ApiKey,
  ApiKeyScope,
  AuditLog,
  AuthType,
  InvitationRole,
  KnowledgeBase,
  PaginationMeta,
  RbacRole,
  Workspace,
  WorkspaceInvitation,
  WorkspaceMember,
} from "@/types";
import { formatRelativeTime, localizeAuditAction } from "@/utils/markdown";

interface ProjectGovernanceViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kbs: KnowledgeBase[];
  activeView: GovernanceSubView;
  onWorkspaceUpdated?: () => Promise<void>;
  onWorkspaceDeleted?: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

const ROLE_WEIGHT: Record<RbacRole, number> = {
  owner: 4,
  admin: 3,
  editor: 2,
  viewer: 1,
};

const ROLE_LABELS: Record<RbacRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读成员",
};

const ROLE_ITEMS: Array<{ value: RbacRole; label: string }> = [
  { value: "owner", label: "所有者" },
  { value: "admin", label: "管理员" },
  { value: "editor", label: "编辑者" },
  { value: "viewer", label: "只读成员" },
];

const INVITATION_ROLE_ITEMS: Array<{ value: InvitationRole; label: string }> = [
  { value: "admin", label: "管理员" },
  { value: "editor", label: "编辑者" },
  { value: "viewer", label: "只读成员" },
];

const DEMOTE_SELF_ITEMS: Array<{ value: "admin" | "editor"; label: string }> = [
  { value: "admin", label: "管理员" },
  { value: "editor", label: "编辑者" },
];

const PAGE_SIZE_ITEMS = [
  { value: "25", label: "25 条/页" },
  { value: "50", label: "50 条/页" },
  { value: "100", label: "100 条/页" },
];

type ExpiryPreset = "30d" | "90d" | "365d" | "never";

const EXPIRY_PRESET_ITEMS: Array<{ value: ExpiryPreset; label: string }> = [
  { value: "30d", label: "30天" },
  { value: "90d", label: "90天" },
  { value: "365d", label: "1年" },
  { value: "never", label: "永不过期" },
];

const SCOPE_LABELS: Record<ApiKeyScope, { label: string; desc: string }> = {
  "kb:read": { label: "kb:read", desc: "读取知识库、文档、检索与智能问答" },
  "kb:write": { label: "kb:write", desc: "创建/编辑知识库、文档与原始资料" },
  "kb:compile": { label: "kb:compile", desc: "触发知识编译与校验任务" },
  "kb:admin": { label: "kb:admin", desc: "删除知识库及其存储" },
  "sync:manage": { label: "sync:manage", desc: "管理外部同步连接并触发同步" },
  "audit:read": { label: "audit:read", desc: "查询项目审计日志" },
  "workspace:admin": {
    label: "workspace:admin",
    desc: "管理成员、邀请、API 密钥与项目信息",
  },
  "workspace:owner": {
    label: "workspace:owner",
    desc: "删除项目或转让所有权",
  },
};

const AUTH_TYPE_META: Record<
  AuthType,
  { label: string; variant: "accent" | "secondary" | "warning" }
> = {
  session: { label: "session", variant: "accent" },
  api_key: { label: "api_key", variant: "secondary" },
  dev_fallback: { label: "dev_fallback", variant: "warning" },
  system: { label: "system", variant: "secondary" },
};

const EXTRA_AUDIT_LABELS: Record<string, string> = {
  "workspace.update": "更新项目配置",
  "workspace.delete": "删除项目空间",
  "workspace.transfer_ownership": "转让项目所有权",
  "member.invite_create": "发送成员邀请",
  "member.invite_accept": "成员接受邀请",
  "member.invite_revoke": "撤销成员邀请",
};

const API_KEY_PRESETS: Array<{ label: string; role: RbacRole }> = [
  { label: "Cursor IDE", role: "editor" },
  { label: "Claude Code", role: "editor" },
  { label: "Codex CLI", role: "editor" },
  { label: "CI 流水线", role: "admin" },
  { label: "只读集成", role: "viewer" },
];

function computeExpiresAt(preset: ExpiryPreset): string | undefined {
  if (preset === "never") return undefined;
  const days = preset === "30d" ? 30 : preset === "90d" ? 90 : 365;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function formatExpiryDate(iso?: string): string {
  if (!iso) return "永不过期";
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  return new Date(time).toLocaleDateString("zh-CN");
}

function resolveFullInviteUrl(inviteUrl: string): string {
  if (/^https?:\/\//i.test(inviteUrl)) return inviteUrl;
  const normalized = inviteUrl.startsWith("/") ? inviteUrl : `/${inviteUrl}`;
  return `${window.location.origin}${normalized}`;
}

function initialsForMember(member: WorkspaceMember): string {
  const source = (member.name || member.email || member.userId).trim();
  if (!source) return "?";
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function formatAuditActionLabel(action: string): string {
  return EXTRA_AUDIT_LABELS[action] ?? localizeAuditAction(action);
}

export function ProjectGovernanceView({
  config,
  workspace,
  kbs,
  activeView,
  onWorkspaceUpdated,
  onWorkspaceDeleted,
  onNotify,
}: ProjectGovernanceViewProps) {
  const { user, refreshAuth } = useAuth();
  const { role: workspaceRole, hasPermission } = usePermissions(workspace?.id);

  const callerRole: RbacRole = workspaceRole ?? "viewer";
  const callerWeight = ROLE_WEIGHT[callerRole];
  const canManageMembers = hasPermission("member:manage");
  const canManageKeys = hasPermission("apikey:manage");
  const canReadAudit = hasPermission("audit:read");
  const canUpdateWorkspace = hasPermission("workspace:update");
  const canDeleteWorkspace = hasPermission("workspace:delete");
  const canTransferOwnership = hasPermission("workspace:transfer");

  const assignableMemberRoles = useMemo(
    () => ROLE_ITEMS.filter((item) => ROLE_WEIGHT[item.value] <= callerWeight),
    [callerWeight],
  );

  const assignableInviteRoles = useMemo(
    () =>
      INVITATION_ROLE_ITEMS.filter(
        (item) => ROLE_WEIGHT[item.value] <= callerWeight,
      ),
    [callerWeight],
  );

  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitation[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InvitationRole>("editor");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<{
    email: string;
    role: InvitationRole;
    url: string;
  } | null>(null);
  const [pendingRevokeInvite, setPendingRevokeInvite] =
    useState<WorkspaceInvitation | null>(null);

  const [pendingRemoveMember, setPendingRemoveMember] =
    useState<WorkspaceMember | null>(null);
  const [pendingTransferMember, setPendingTransferMember] =
    useState<WorkspaceMember | null>(null);
  const [transferDemoteSelfTo, setTransferDemoteSelfTo] = useState<
    "admin" | "editor"
  >("admin");
  const [transferring, setTransferring] = useState(false);

  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [keyRole, setKeyRole] = useState<RbacRole>("editor");
  const [keyAdvancedOpen, setKeyAdvancedOpen] = useState(false);
  const [keyScopes, setKeyScopes] = useState<ApiKeyScope[]>([]);
  const [keyAllowedKbIds, setKeyAllowedKbIds] = useState<string[]>([]);
  const [keyExpiryPreset, setKeyExpiryPreset] = useState<ExpiryPreset>("90d");
  const [pendingRevokeKey, setPendingRevokeKey] = useState<ApiKey | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditPagination, setAuditPagination] = useState<PaginationMeta | null>(
    null,
  );
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(25);

  const [wsName, setWsName] = useState(workspace?.name ?? "");
  const [wsDesc, setWsDesc] = useState(workspace?.description ?? "");
  const [savingWs, setSavingWs] = useState(false);
  const [deleteWsOpen, setDeleteWsOpen] = useState(false);
  const [deleteSlugConfirm, setDeleteSlugConfirm] = useState("");
  const [deletingWs, setDeletingWs] = useState(false);

  useEffect(() => {
    setWsName(workspace?.name ?? "");
    setWsDesc(workspace?.description ?? "");
    setCreatedInvite(null);
    setCreatedSecret(null);
  }, [workspace?.id, workspace?.name, workspace?.description]);

  const loadMembers = useCallback(async () => {
    if (!workspace) return;
    setLoadingMembers(true);
    try {
      const [detail, invites] = await Promise.all([
        getWorkspaceWithMembers(config, workspace.id),
        canManageMembers
          ? listInvitations(config, workspace.id).catch(
              (): WorkspaceInvitation[] => [],
            )
          : Promise.resolve([] as WorkspaceInvitation[]),
      ]);
      setMembers(detail.members ?? []);
      setInvitations(
        invites.filter((inv) => !inv.acceptedAt && !inv.revokedAt),
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载项目成员失败",
        "error",
      );
    } finally {
      setLoadingMembers(false);
    }
  }, [workspace, config, canManageMembers, onNotify]);

  const loadKeys = useCallback(async () => {
    if (!workspace || !canManageKeys) {
      setApiKeys([]);
      return;
    }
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
  }, [workspace, config, canManageKeys, onNotify]);

  const loadAudit = useCallback(async () => {
    if (!workspace || !canReadAudit) {
      setAuditLogs([]);
      setAuditPagination(null);
      return;
    }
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
  }, [workspace, auditPage, auditPageSize, config, canReadAudit]);

  useEffect(() => {
    setAuditPage(1);
    void loadMembers();
    void loadKeys();
  }, [workspace?.id, loadMembers, loadKeys]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const copyText = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    onNotify("已复制到剪贴板", "success");
    window.setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1800);
  };

  const handleCreateInvitation = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !inviteEmail.trim()) return;
    setCreatingInvite(true);
    try {
      const res = await createInvitation(config, workspace.id, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setCreatedInvite({
        email: res.invitation.email,
        role: res.invitation.role,
        url: resolveFullInviteUrl(res.inviteUrl),
      });
      setInviteEmail("");
      setInviteRole("editor");
      setInviteOpen(false);
      await loadMembers();
      void loadAudit();
      onNotify(`已生成成员邀请链接（${res.invitation.email}）`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "创建成员邀请失败",
        "error",
      );
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvitation = async (invitation: WorkspaceInvitation) => {
    if (!workspace) return;
    try {
      await revokeInvitation(config, workspace.id, invitation.id);
      await loadMembers();
      void loadAudit();
      onNotify(`已撤销 ${invitation.email} 的邀请`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "撤销邀请失败", "error");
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

  const handleTransferOwnership = async (member: WorkspaceMember) => {
    if (!workspace) return;
    setTransferring(true);
    try {
      await transferWorkspaceOwnership(config, workspace.id, {
        targetMemberId: member.id,
        demoteSelfTo: transferDemoteSelfTo,
      });
      await Promise.all([refreshAuth(), loadMembers()]);
      void loadAudit();
      onNotify(`已将项目所有权转让给 ${member.email}`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "转让所有权失败", "error");
    } finally {
      setTransferring(false);
    }
  };

  const toggleKeyScope = (scope: ApiKeyScope, checked: boolean) => {
    setKeyScopes((prev) =>
      checked
        ? prev.includes(scope)
          ? prev
          : [...prev, scope]
        : prev.filter((item) => item !== scope),
    );
  };

  const toggleKeyKb = (kbId: string, checked: boolean) => {
    setKeyAllowedKbIds((prev) =>
      checked
        ? prev.includes(kbId)
          ? prev
          : [...prev, kbId]
        : prev.filter((item) => item !== kbId),
    );
  };

  const handleCreateKey = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !keyName.trim()) return;
    try {
      const created = await createApiKey(config, workspace.id, {
        name: keyName.trim(),
        role: keyRole,
        scopes: keyScopes.length > 0 ? keyScopes : undefined,
        allowedKbIds: keyAllowedKbIds.length > 0 ? keyAllowedKbIds : undefined,
        expiresAt: computeExpiresAt(keyExpiryPreset),
      });
      setCreatedSecret(created.secretKey);
      setKeyName("");
      setKeyScopes([]);
      setKeyAllowedKbIds([]);
      setKeyExpiryPreset("90d");
      setKeyAdvancedOpen(false);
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

  const isWsDirty =
    Boolean(workspace) &&
    (wsName.trim() !== (workspace?.name ?? "").trim() ||
      wsDesc.trim() !== (workspace?.description ?? "").trim());

  const handleSaveWorkspace = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspace || !wsName.trim() || !isWsDirty) return;
    setSavingWs(true);
    try {
      await updateWorkspace(config, workspace.id, {
        name: wsName.trim(),
        description: wsDesc.trim() || undefined,
      });
      await refreshAuth();
      await onWorkspaceUpdated?.();
      void loadAudit();
      onNotify("项目信息已更新", "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "更新项目信息失败",
        "error",
      );
    } finally {
      setSavingWs(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!workspace) return;
    setDeletingWs(true);
    try {
      await deleteWorkspace(config, workspace.id);
      setDeleteWsOpen(false);
      setDeleteSlugConfirm("");
      await refreshAuth();
      await onWorkspaceDeleted?.();
      onNotify(`已永久删除项目「${workspace.name}」`, "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除项目失败", "error");
    } finally {
      setDeletingWs(false);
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
                {canManageMembers && assignableInviteRoles.length > 0 && (
                  <Button size="sm" onClick={() => setInviteOpen(true)}>
                    <UserPlus size={14} aria-hidden="true" />
                    邀请成员
                  </Button>
                )}
              </>
            }
          />

          {createdInvite && (
            <div
              data-agent-hidden
              className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[#9be8ba] bg-[#E6F9EE] px-6 py-3 text-[13px] text-[#007A33]"
            >
              <div className="min-w-0 flex-1 break-all">
                <strong>
                  邀请链接已生成（仅展示一次，受邀人 {createdInvite.email} ·{" "}
                  {ROLE_LABELS[createdInvite.role]}）：
                </strong>{" "}
                <code className="rounded border border-[#9be8ba] bg-white px-1.5 py-0.5 font-mono text-xs text-[#0F0F10]">
                  {createdInvite.url}
                </code>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  className="bg-white"
                  onClick={() =>
                    void copyText("invite-link", createdInvite.url)
                  }
                >
                  {copiedId === "invite-link" ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  {copiedId === "invite-link" ? "已复制" : "复制邀请链接"}
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭邀请链接横幅"
                  onClick={() => setCreatedInvite(null)}
                >
                  <X size={13} aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto bg-white">
            {loadingMembers ? (
              <div className="py-12 text-center text-[13px] text-[#6B7280]">
                正在加载项目成员...
              </div>
            ) : members.length === 0 ? (
              <div className="py-14 text-center text-[13px] text-[#6B7280]">
                当前项目暂无成员记录，点击右上角「邀请成员」即可分配 RBAC 权限。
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
                  {members.map((member) => {
                    const targetWeight = ROLE_WEIGHT[member.role];
                    const canEditTarget =
                      canManageMembers && callerWeight >= targetWeight;
                    const canTransferToTarget =
                      canTransferOwnership &&
                      member.role !== "owner" &&
                      member.userId !== user?.id;
                    const memberRoleOptions = canEditTarget
                      ? assignableMemberRoles
                      : ROLE_ITEMS;
                    const hasRowMenu = canEditTarget || canTransferToTarget;

                    return (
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
                          {user?.id && member.userId === user.id && (
                            <Badge variant="secondary">本人</Badge>
                          )}
                        </div>

                        <div className="truncate font-mono text-[12px] text-[#6B7280]">
                          {member.email}
                        </div>

                        <div>
                          <Select
                            items={memberRoleOptions}
                            value={member.role}
                            disabled={!canEditTarget}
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
                              {memberRoleOptions.map((item) => (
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
                          {hasRowMenu && (
                            <DropdownMenu>
                              <DropdownMenuTrigger
                                aria-label={`更多操作 ${member.email}`}
                              >
                                <MoreHorizontal size={15} aria-hidden="true" />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent>
                                {canTransferToTarget && (
                                  <DropdownMenuItem
                                    onSelect={() => {
                                      setTransferDemoteSelfTo("admin");
                                      setPendingTransferMember(member);
                                    }}
                                  >
                                    <ArrowRightLeft
                                      size={13}
                                      aria-hidden="true"
                                    />
                                    转让所有权
                                  </DropdownMenuItem>
                                )}
                                {canTransferToTarget && canEditTarget && (
                                  <DropdownMenuSeparator />
                                )}
                                {canEditTarget && (
                                  <DropdownMenuItem
                                    destructive
                                    onSelect={() =>
                                      setPendingRemoveMember(member)
                                    }
                                  >
                                    <Trash2 size={13} aria-hidden="true" />
                                    移除成员
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {canManageMembers && invitations.length > 0 && (
              <div className="border-t border-[#EAECEF]">
                <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#4B5563]">
                    <Mail
                      size={13}
                      className="text-[#3782FF]"
                      aria-hidden="true"
                    />
                    待接受邀请 ({invitations.length})
                  </span>
                  <span className="text-[11.5px] text-[#6B7280]">
                    邀请链接有效期 7 天，接受后自动加入成员列表
                  </span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {invitations.map((inv) => (
                    <div
                      key={inv.id}
                      className="grid min-h-[48px] grid-cols-[minmax(220px,1.5fr)_120px_140px_120px_72px] items-center gap-3 px-6 py-2.5 hover:bg-[#F8FAFC] max-[860px]:flex max-[860px]:flex-wrap max-[860px]:px-4"
                    >
                      <div className="truncate font-mono text-[12.5px] text-[#0F0F10]">
                        {inv.email}
                      </div>
                      <div>
                        <Badge variant="accent">
                          {ROLE_LABELS[inv.role] ?? inv.role}
                        </Badge>
                      </div>
                      <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                        到期：{formatExpiryDate(inv.expiresAt)}
                      </div>
                      <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                        {formatRelativeTime(inv.createdAt)}
                      </div>
                      <div className="flex justify-end">
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            aria-label={`更多邀请操作 ${inv.email}`}
                          >
                            <MoreHorizontal size={15} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem
                              destructive
                              onSelect={() => setPendingRevokeInvite(inv)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              撤销邀请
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
              canManageKeys ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setKeyRole(
                      assignableMemberRoles.some((r) => r.value === "editor")
                        ? "editor"
                        : (assignableMemberRoles[0]?.value ?? "viewer"),
                    );
                    setCreateKeyOpen(true);
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  创建 API 密钥
                </Button>
              ) : undefined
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
                className="bg-white"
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
                <div className="grid grid-cols-[minmax(170px,1.2fr)_110px_minmax(170px,1.3fr)_104px_110px_104px_56px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[1040px]:hidden">
                  <span>密钥名称</span>
                  <span>角色</span>
                  <span>权限范围 (Scopes)</span>
                  <span>知识库范围</span>
                  <span>最近使用</span>
                  <span>有效期</span>
                  <span className="text-right">操作</span>
                </div>
                <div className="divide-y divide-[#ECEEF2]">
                  {apiKeys.map((key) => {
                    const scopes = key.scopes ?? [];
                    const kbCount = key.allowedKbIds?.length ?? 0;
                    return (
                      <div
                        key={key.id}
                        className="grid min-h-[54px] grid-cols-[minmax(170px,1.2fr)_110px_minmax(170px,1.3fr)_104px_110px_104px_56px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[1040px]:flex max-[1040px]:flex-wrap max-[860px]:px-4"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                            {key.name}
                          </div>
                          <div className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                            {key.prefix}...
                          </div>
                        </div>

                        <div>
                          <Badge variant="success">
                            {ROLE_LABELS[key.role] ?? key.role}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          {scopes.length === 0 ? (
                            <Badge variant="secondary">角色全权限</Badge>
                          ) : (
                            <>
                              {scopes.slice(0, 3).map((scope) => (
                                <Badge
                                  key={scope}
                                  variant="accent"
                                  className="font-mono text-[11px]"
                                >
                                  {scope}
                                </Badge>
                              ))}
                              {scopes.length > 3 && (
                                <Badge
                                  variant="secondary"
                                  className="font-mono text-[11px]"
                                >
                                  +{scopes.length - 3}
                                </Badge>
                              )}
                            </>
                          )}
                        </div>

                        <div className="font-mono text-[12px] tabular-nums text-[#4B5563]">
                          {key.allowedKbIds && kbCount > 0
                            ? `${kbCount} 个知识库`
                            : "全部知识库"}
                        </div>

                        <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                          {formatRelativeTime(key.lastUsedAt)}
                        </div>

                        <div className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                          {formatExpiryDate(key.expiresAt)}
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
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </>
      ) : activeView === "audit" ? (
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
                <div className="grid grid-cols-[100px_minmax(170px,1.1fr)_minmax(170px,1.1fr)_minmax(150px,1fr)_88px_124px_128px] items-center gap-3 border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2 text-[11.5px] font-medium text-[#6B7280] max-[1140px]:hidden">
                  <span>时间</span>
                  <span>操作主体</span>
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
                    const authType = log.authType ?? "api_key";
                    const authMeta = AUTH_TYPE_META[authType] ?? {
                      label: authType,
                      variant: "secondary" as const,
                    };
                    const actorDisplay =
                      log.actorEmail ||
                      log.actorKeyId ||
                      log.actorUserId ||
                      "system";

                    return (
                      <div
                        key={log.id}
                        className="grid min-h-[50px] grid-cols-[100px_minmax(170px,1.1fr)_minmax(170px,1.1fr)_minmax(150px,1fr)_88px_124px_128px] items-center gap-3 px-6 py-2.5 transition-colors duration-100 hover:bg-[#F8FAFC] max-[1140px]:flex max-[1140px]:flex-wrap max-[860px]:px-4"
                      >
                        <div
                          className="font-mono text-[12px] tabular-nums text-[#6B7280]"
                          title={log.createdAt}
                        >
                          {formatRelativeTime(log.createdAt)}
                        </div>

                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="truncate font-mono text-[12px] text-[#0F0F10]"
                            title={actorDisplay}
                          >
                            {actorDisplay}
                          </span>
                          <Badge
                            variant={authMeta.variant}
                            className="shrink-0 font-mono text-[10.5px]"
                          >
                            {authMeta.label}
                          </Badge>
                        </div>

                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-[#0F0F10]">
                            {formatAuditActionLabel(log.action)}
                          </span>
                          <code className="hidden rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-[10.5px] text-[#6B7280] 2xl:inline">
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
      ) : (
        <>
          <PageHeader
            icon={<Settings size={16} />}
            title="项目设置"
            meta={
              <span className="text-[12px] text-[#6B7280]">
                {workspace?.name ?? "默认项目"}
              </span>
            }
            actions={
              canUpdateWorkspace ? (
                <>
                  {isWsDirty && <Badge variant="warning">有未保存修改</Badge>}
                  <Button
                    type="submit"
                    form="workspace-settings-form"
                    size="sm"
                    disabled={savingWs || !isWsDirty || !wsName.trim()}
                  >
                    <Save size={13} aria-hidden="true" />
                    {savingWs ? "保存中..." : "保存修改"}
                  </Button>
                </>
              ) : (
                <Badge variant="secondary">只读视图</Badge>
              )
            }
          />

          <PageSettingBody>
            <form
              id="workspace-settings-form"
              className="flex flex-col gap-9"
              onSubmit={handleSaveWorkspace}
            >
              <PageSettingSection
                title="项目基本信息"
                description="管理当前项目空间的名称、简介与只读唯一标识。"
              >
                <PageSettingRow
                  label="项目名称"
                  description="用于侧边栏切换器、成员邀请页与审计报告展示。"
                >
                  <Input
                    aria-label="项目名称"
                    value={wsName}
                    onValueChange={setWsName}
                    disabled={!canUpdateWorkspace}
                    required
                  />
                </PageSettingRow>

                <PageSettingRow
                  label="项目 Slug"
                  description="项目空间唯一标识，删除项目时需输入该标识进行二次校验。"
                >
                  <code className="font-mono text-[13px] text-[#0F0F10]">
                    {workspace?.slug ?? "-"}
                  </code>
                </PageSettingRow>

                <PageSettingRow
                  label="项目描述"
                  description="简要说明该项目空间所属的团队或业务域。"
                  align="start"
                >
                  <Textarea
                    aria-label="项目描述"
                    rows={3}
                    value={wsDesc}
                    onValueChange={setWsDesc}
                    disabled={!canUpdateWorkspace}
                    placeholder="沉淀团队架构设计、产品文档与核心代码知识库..."
                  />
                </PageSettingRow>
              </PageSettingSection>
            </form>

            {canDeleteWorkspace && workspace && (
              <PageSettingSection
                title="危险操作"
                description="以下操作仅项目所有者可执行，删除后数据不可恢复。"
              >
                <div className="mt-4 rounded-xl border border-[#FECDCA] bg-[#FEF3F2]/40 px-5">
                  <PageSettingRow
                    label="删除当前项目"
                    description={`永久删除「${workspace.name}」及其下属全部知识库、文档、原始资料、成员与 API 密钥。`}
                  >
                    <div className="flex justify-end">
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() => {
                          setDeleteSlugConfirm("");
                          setDeleteWsOpen(true);
                        }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        删除项目
                      </Button>
                    </div>
                  </PageSettingRow>
                </div>
              </PageSettingSection>
            )}
          </PageSettingBody>
        </>
      )}

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogBackdrop />
        <DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <DialogTitle>邀请项目成员</DialogTitle>
              <DialogDescription>
                生成一次性邀请链接发送给团队成员，对方接受邀请后将自动加入「
                {workspace?.name ?? "默认项目"}」。
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="关闭邀请成员弹窗"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </DialogClose>
          </div>
          <form
            className="flex flex-col gap-3"
            onSubmit={handleCreateInvitation}
          >
            <Field name="dialogInviteEmail">
              <FieldLabel>成员邮箱</FieldLabel>
              <Input
                type="email"
                value={inviteEmail}
                onValueChange={setInviteEmail}
                placeholder="engineer@company.com"
                required
              />
            </Field>
            <Field name="dialogInviteRole">
              <FieldLabel>授予 RBAC 角色</FieldLabel>
              <Select
                items={assignableInviteRoles}
                value={inviteRole}
                onValueChange={(val) => {
                  if (val === "admin" || val === "editor" || val === "viewer") {
                    setInviteRole(val);
                  }
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {assignableInviteRoles.map((item) => (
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
              <Button type="submit" size="sm" disabled={creatingInvite}>
                <UserPlus size={14} aria-hidden="true" />
                {creatingInvite ? "生成中..." : "生成邀请链接"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={createKeyOpen} onOpenChange={setCreateKeyOpen}>
        <DialogBackdrop />
        <DialogContent className="max-w-lg">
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
              {API_KEY_PRESETS.filter(
                (preset) => ROLE_WEIGHT[preset.role] <= callerWeight,
              ).map((preset) => {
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
            <div className="grid grid-cols-2 gap-3">
              <Field name="dialogKeyRole">
                <FieldLabel>权限角色</FieldLabel>
                <Select
                  items={assignableMemberRoles}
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
                    {assignableMemberRoles.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field name="dialogKeyExpiry">
                <FieldLabel>有效期</FieldLabel>
                <Select
                  items={EXPIRY_PRESET_ITEMS}
                  value={keyExpiryPreset}
                  onValueChange={(val) => {
                    if (
                      val === "30d" ||
                      val === "90d" ||
                      val === "365d" ||
                      val === "never"
                    ) {
                      setKeyExpiryPreset(val);
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPIRY_PRESET_ITEMS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Collapsible
              open={keyAdvancedOpen}
              onOpenChange={setKeyAdvancedOpen}
            >
              <CollapsibleTrigger className="justify-between py-2 text-[12.5px] font-medium text-[#0F0F10]">
                <span>
                  细粒度权限范围与知识库白名单
                  {keyScopes.length > 0 || keyAllowedKbIds.length > 0
                    ? `（已选 ${keyScopes.length} 项 Scope · ${keyAllowedKbIds.length > 0 ? `${keyAllowedKbIds.length} 个知识库` : "全部知识库"}）`
                    : "（默认继承角色全权限）"}
                </span>
                <ChevronDown
                  size={14}
                  className={
                    keyAdvancedOpen
                      ? "rotate-180 transition-transform"
                      : "transition-transform"
                  }
                  aria-hidden="true"
                />
              </CollapsibleTrigger>
              <CollapsiblePanel className="flex max-h-[260px] flex-col gap-3.5 overflow-y-auto py-3">
                <div className="flex flex-col gap-1.5">
                  <div className="text-[12px] font-semibold text-[#0F0F10]">
                    Scopes 限制（留空默认授予所选角色的全部权限）
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 max-[520px]:grid-cols-1">
                    {API_KEY_SCOPES.map((scope) => (
                      <label
                        key={scope}
                        className="flex cursor-pointer items-start gap-2 rounded-lg border border-[#EAECEF] px-2.5 py-1.5 hover:bg-[#FAFAFB]"
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={keyScopes.includes(scope)}
                          onCheckedChange={(checked) =>
                            toggleKeyScope(scope, Boolean(checked))
                          }
                        />
                        <span className="min-w-0">
                          <span className="block font-mono text-[11.5px] font-medium text-[#0F0F10]">
                            {SCOPE_LABELS[scope].label}
                          </span>
                          <span className="block text-[11px] text-[#6B7280]">
                            {SCOPE_LABELS[scope].desc}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="text-[12px] font-semibold text-[#0F0F10]">
                    知识库白名单（留空默认可访问项目内全部知识库）
                  </div>
                  {kbs.length === 0 ? (
                    <span className="text-[12px] text-[#6B7280]">
                      当前项目暂无知识库。
                    </span>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {kbs.map((kb) => (
                        <label
                          key={kb.id}
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[12.5px] text-[#0F0F10] hover:bg-[#FAFAFB]"
                        >
                          <Checkbox
                            checked={keyAllowedKbIds.includes(kb.id)}
                            onCheckedChange={(checked) =>
                              toggleKeyKb(kb.id, Boolean(checked))
                            }
                          />
                          <span className="truncate">{kb.name}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </CollapsiblePanel>
            </Collapsible>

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
        open={pendingRevokeInvite !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRevokeInvite(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            撤销对「{pendingRevokeInvite?.email ?? ""}」的邀请？
          </AlertDialogTitle>
          <AlertDialogDescription>
            撤销后原有邀请链接将立即失效，对方无法再通过该链接加入项目。
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`撤销发送给 ${pendingRevokeInvite?.email ?? ""} 的项目邀请`}
              onClick={() => {
                const target = pendingRevokeInvite;
                setPendingRevokeInvite(null);
                if (target) void handleRevokeInvitation(target);
              }}
            >
              确认撤销
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingTransferMember !== null}
        onOpenChange={(open) => {
          if (!open) setPendingTransferMember(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认将所有权转让给「{pendingTransferMember?.email ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            对方将成为「{workspace?.name ?? "当前项目"}
            」的新所有者，您的角色将调整为下方所选角色。
          </AlertDialogDescription>
          <Field name="transferDemoteSelfTo">
            <FieldLabel>转让后您的角色</FieldLabel>
            <Select
              items={DEMOTE_SELF_ITEMS}
              value={transferDemoteSelfTo}
              onValueChange={(val) => {
                if (val === "admin" || val === "editor") {
                  setTransferDemoteSelfTo(val);
                }
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DEMOTE_SELF_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              disabled={transferring}
              data-agent-confirm={`将项目 ${workspace?.name ?? ""} 的所有权转让给 ${pendingTransferMember?.email ?? ""}`}
              onClick={() => {
                const target = pendingTransferMember;
                setPendingTransferMember(null);
                if (target) void handleTransferOwnership(target);
              }}
            >
              确认转让所有权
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

      <AlertDialog open={deleteWsOpen} onOpenChange={setDeleteWsOpen}>
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            永久删除项目「{workspace?.name ?? ""}」？
          </AlertDialogTitle>
          <AlertDialogDescription>
            此操作将不可逆地删除该项目下的所有知识库、文档、原始资料、成员与 API
            密钥。请输入项目标识{" "}
            <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-xs text-[#0F0F10]">
              {workspace?.slug ?? ""}
            </code>{" "}
            以确认删除。
          </AlertDialogDescription>
          <Field name="deleteWorkspaceSlugConfirm">
            <FieldLabel>确认项目标识 (Slug)</FieldLabel>
            <Input
              value={deleteSlugConfirm}
              onValueChange={setDeleteSlugConfirm}
              placeholder={workspace?.slug ?? ""}
              className="font-mono"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              disabled={
                deletingWs ||
                !workspace ||
                deleteSlugConfirm.trim() !== workspace.slug
              }
              data-agent-confirm={`永久删除项目 ${workspace?.name ?? ""} (${workspace?.slug ?? ""})`}
              onClick={() => void handleDeleteWorkspace()}
            >
              {deletingWs ? "删除中..." : "确认永久删除"}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
