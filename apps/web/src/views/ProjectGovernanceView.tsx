import { API_KEY_SCOPES } from "@okf-kb/shared";
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Ellipsis,
  KeyRound,
  Loader2,
  Mail,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Settings,
  ShieldAlert,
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
  getWorkspaceUsage,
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
  PageToolbar,
} from "@/components/layout/PageShell";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAuth, usePermissions } from "@/lib/auth-context";
import type { GovernanceSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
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
  WorkspaceUsageSummary,
} from "@/types";
import { formatRelativeTime, localizeAuditAction } from "@/utils/markdown";

interface ProjectGovernanceViewProps {
  config: ApiConfig;
  workspace: Workspace | null;
  kbs: KnowledgeBase[];
  activeView: GovernanceSubView;
  onOpenKbIntegrations?: () => void;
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

type AuditAuthFilter = "all" | AuthType;
type AuditRoleFilter = "all" | RbacRole;

const AUDIT_AUTH_FILTER_ITEMS: Array<{
  value: AuditAuthFilter;
  label: string;
}> = [
  { value: "all", label: "全部认证" },
  { value: "session", label: "会话认证" },
  { value: "api_key", label: "API 密钥" },
  { value: "dev_fallback", label: "本地开发" },
  { value: "system", label: "系统" },
];

const AUDIT_ROLE_FILTER_ITEMS: Array<{
  value: AuditRoleFilter;
  label: string;
}> = [
  { value: "all", label: "全部角色" },
  { value: "owner", label: "所有者" },
  { value: "admin", label: "管理员" },
  { value: "editor", label: "编辑者" },
  { value: "viewer", label: "只读成员" },
];

const AUTH_TYPE_LABELS: Record<AuthType, string> = {
  session: "会话",
  api_key: "API 密钥",
  dev_fallback: "本地开发",
  system: "系统",
};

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

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function roleBadgeVariant(role: RbacRole) {
  return role === "owner" ? ("accent" as const) : ("secondary" as const);
}

function computeExpiresAt(preset: ExpiryPreset): string | undefined {
  if (preset === "never") return undefined;
  const days = preset === "30d" ? 30 : preset === "90d" ? 90 : 365;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function getExpiryMeta(iso?: string) {
  if (!iso) return { text: "永不过期", tone: "muted" as const };
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return { text: iso, tone: "muted" as const };
  const dateText = new Date(time).toLocaleDateString("zh-CN");
  const remaining = time - Date.now();
  if (remaining <= 0) {
    return { text: `已过期 (${dateText})`, tone: "expired" as const };
  }
  if (remaining <= SEVEN_DAYS_MS) {
    return { text: `${dateText} · 即将到期`, tone: "soon" as const };
  }
  return { text: dateText, tone: "muted" as const };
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

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/u, "")}k`;
  }
  return value.toLocaleString("en-US");
}

function TableSkeletonRows({ cols }: { cols: number }) {
  return (
    <>
      {["r1", "r2", "r3", "r4"].map((id) => (
        <TableRow key={id}>
          {Array.from({ length: cols }, (_, idx) => (
            <TableCell
              key={`${id}-${idx}`}
              className={cn(idx === 0 && "pl-6", idx === cols - 1 && "pr-6")}
            >
              <Skeleton className="h-4 w-24" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

function UnauthorizedSubView({
  icon,
  title,
}: {
  icon: React.ReactNode;
  title: string;
}) {
  return (
    <>
      <PageHeader icon={icon} title={title} />
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 bg-white px-6 py-16 text-center">
        <span className="flex size-10 items-center justify-center rounded-xl bg-[#F3F4F6] text-[#6B7280]">
          <ShieldAlert size={20} aria-hidden="true" />
        </span>
        <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
          无权访问「{title}」
        </h2>
        <p className="m-0 max-w-sm text-[13px] text-[#6B7280]">
          当前项目角色缺少该模块的访问权限，请切换其他治理模块或联系项目所有者调整角色。
        </p>
      </div>
    </>
  );
}

export function ProjectGovernanceView({
  config,
  workspace,
  kbs,
  activeView,
  onOpenKbIntegrations,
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
  const canAccessSettings = canUpdateWorkspace || canDeleteWorkspace;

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
  const [creatingKey, setCreatingKey] = useState(false);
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
  const [auditKeyword, setAuditKeyword] = useState("");
  const [auditAuthFilter, setAuditAuthFilter] =
    useState<AuditAuthFilter>("all");
  const [auditRoleFilter, setAuditRoleFilter] =
    useState<AuditRoleFilter>("all");

  const [wsName, setWsName] = useState(workspace?.name ?? "");
  const [wsDesc, setWsDesc] = useState(workspace?.description ?? "");
  const [savingWs, setSavingWs] = useState(false);
  const [deleteWsOpen, setDeleteWsOpen] = useState(false);
  const [deleteSlugConfirm, setDeleteSlugConfirm] = useState("");
  const [deletingWs, setDeletingWs] = useState(false);
  const [usageSummary, setUsageSummary] =
    useState<WorkspaceUsageSummary | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);

  useEffect(() => {
    setWsName(workspace?.name ?? "");
    setWsDesc(workspace?.description ?? "");
    setCreatedInvite(null);
    setCreatedSecret(null);
  }, [workspace?.id, workspace?.name, workspace?.description]);

  const loadMembers = useCallback(async () => {
    if (!workspace || !canManageMembers) {
      setMembers([]);
      setInvitations([]);
      return;
    }
    setLoadingMembers(true);
    try {
      const [detail, invites] = await Promise.all([
        getWorkspaceWithMembers(config, workspace.id),
        listInvitations(config, workspace.id).catch(
          (): WorkspaceInvitation[] => [],
        ),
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

  const loadUsage = useCallback(async () => {
    if (!workspace || !canAccessSettings) {
      setUsageSummary(null);
      setUsageError(null);
      return;
    }
    setLoadingUsage(true);
    setUsageError(null);
    try {
      const summary = await getWorkspaceUsage(config, workspace.id, 30);
      setUsageSummary(summary);
    } catch (err) {
      setUsageSummary(null);
      setUsageError(err instanceof Error ? err.message : "加载用量统计失败");
    } finally {
      setLoadingUsage(false);
    }
  }, [workspace, config, canAccessSettings]);

  useEffect(() => {
    setAuditPage(1);
    void loadMembers();
    void loadKeys();
  }, [workspace?.id, loadMembers, loadKeys]);

  useEffect(() => {
    if (activeView === "settings") {
      void loadUsage();
    }
  }, [activeView, loadUsage]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditKeyword.trim().toLowerCase();
    return auditLogs.filter((log) => {
      const authType = log.authType ?? "api_key";
      if (auditAuthFilter !== "all" && authType !== auditAuthFilter) {
        return false;
      }
      if (auditRoleFilter !== "all" && log.actorRole !== auditRoleFilter) {
        return false;
      }
      if (!q) return true;
      return `${log.actorEmail ?? ""} ${log.actorKeyId ?? ""} ${log.actorUserId ?? ""} ${log.action} ${formatAuditActionLabel(log.action)} ${log.resourceType} ${log.resourceId ?? ""} ${log.requestId ?? ""} ${log.traceId ?? ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [auditLogs, auditKeyword, auditAuthFilter, auditRoleFilter]);

  const hasAuditFilter =
    Boolean(auditKeyword.trim()) ||
    auditAuthFilter !== "all" ||
    auditRoleFilter !== "all";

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
      setPendingTransferMember(null);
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
    if (!workspace || !keyName.trim() || creatingKey) return;
    setCreatingKey(true);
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
    } finally {
      setCreatingKey(false);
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
        !canManageMembers ? (
          <UnauthorizedSubView
            icon={<Users size={16} />}
            title="成员与权限 (RBAC)"
          />
        ) : (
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
                  {assignableInviteRoles.length > 0 && (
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

            <ScrollArea className="min-h-0 flex-1 bg-white">
              {loadingMembers ? (
                <Table>
                  <TableHeader>
                    <TableRow className="bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                      <TableHead className="pl-6">成员</TableHead>
                      <TableHead>邮箱</TableHead>
                      <TableHead>RBAC 角色</TableHead>
                      <TableHead>加入时间</TableHead>
                      <TableHead className="pr-6 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableSkeletonRows cols={5} />
                  </TableBody>
                </Table>
              ) : members.length === 0 ? (
                <div className="py-14 text-center text-[13px] text-[#6B7280]">
                  当前项目暂无成员记录，点击右上角「邀请成员」即可分配 RBAC
                  权限。
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-[#EAECEF] bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                      <TableHead className="min-w-[180px] pl-6">成员</TableHead>
                      <TableHead className="min-w-[200px]">邮箱</TableHead>
                      <TableHead className="w-[168px]">RBAC 角色</TableHead>
                      <TableHead className="w-[120px]">加入时间</TableHead>
                      <TableHead className="w-[68px] pr-6 text-right">
                        操作
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {members.map((member) => {
                      const targetWeight = ROLE_WEIGHT[member.role];
                      const canEditTarget =
                        canManageMembers && callerWeight >= targetWeight;
                      const canTransferToTarget =
                        canTransferOwnership &&
                        member.role !== "owner" &&
                        member.userId !== user?.id;
                      const hasRowMenu = canEditTarget || canTransferToTarget;

                      return (
                        <TableRow
                          key={member.id}
                          className="group border-[#ECEEF2] hover:bg-[#F8FAFC]"
                        >
                          <TableCell className="pl-6">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <Avatar size="sm">
                                <AvatarFallback className="bg-[#E6F0FF] font-mono text-[10.5px] font-semibold text-[#1B5FD6]">
                                  {initialsForMember(member)}
                                </AvatarFallback>
                              </Avatar>
                              <span className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                                {member.name || member.userId}
                              </span>
                              {user?.id && member.userId === user.id && (
                                <Badge variant="secondary">本人</Badge>
                              )}
                            </div>
                          </TableCell>

                          <TableCell className="font-mono text-[12px] text-[#6B7280]">
                            {member.email}
                          </TableCell>

                          <TableCell>
                            {canEditTarget ? (
                              <Select
                                items={assignableMemberRoles}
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
                                  className="h-8 w-[140px] border-transparent bg-transparent hover:border-[#D8DCE3] hover:bg-white focus-visible:border-[#3782FF]"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {assignableMemberRoles.map((item) => (
                                    <SelectItem
                                      key={item.value}
                                      value={item.value}
                                    >
                                      {item.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Badge variant={roleBadgeVariant(member.role)}>
                                {ROLE_LABELS[member.role] ?? member.role}
                              </Badge>
                            )}
                          </TableCell>

                          <TableCell className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                            {formatRelativeTime(member.createdAt)}
                          </TableCell>

                          <TableCell className="pr-6">
                            <div className="flex justify-end">
                              {hasRowMenu && (
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    aria-label={`更多操作 ${member.email}`}
                                    className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100 max-[860px]:opacity-100"
                                  >
                                    <MoreHorizontal
                                      size={15}
                                      aria-hidden="true"
                                    />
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
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}

              {invitations.length > 0 && (
                <div className="border-t border-[#EAECEF]">
                  <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#4B5563]">
                      <Mail
                        size={13}
                        className="text-[#6B7280]"
                        aria-hidden="true"
                      />
                      待接受邀请 ({invitations.length})
                    </span>
                    <span className="text-[11.5px] text-[#6B7280]">
                      邀请链接有效期 7 天，接受后自动加入成员列表
                    </span>
                  </div>
                  <Table>
                    <TableBody>
                      {invitations.map((inv) => {
                        const expiry = getExpiryMeta(inv.expiresAt);
                        return (
                          <TableRow
                            key={inv.id}
                            className="group border-[#ECEEF2] hover:bg-[#F8FAFC]"
                          >
                            <TableCell className="min-w-[200px] pl-6 font-mono text-[12.5px] text-[#0F0F10]">
                              {inv.email}
                            </TableCell>
                            <TableCell className="w-[116px]">
                              <Badge variant="secondary">
                                {ROLE_LABELS[inv.role] ?? inv.role}
                              </Badge>
                            </TableCell>
                            <TableCell
                              className={cn(
                                "w-[176px] font-mono text-[12px] tabular-nums",
                                expiry.tone === "expired"
                                  ? "font-medium text-[#B42318]"
                                  : expiry.tone === "soon"
                                    ? "font-medium text-[#9A4A00]"
                                    : "text-[#6B7280]",
                              )}
                            >
                              {expiry.text}
                            </TableCell>
                            <TableCell className="w-[120px] font-mono text-[12px] tabular-nums text-[#6B7280]">
                              {formatRelativeTime(inv.createdAt)}
                            </TableCell>
                            <TableCell className="w-[68px] pr-6">
                              <div className="flex justify-end">
                                <DropdownMenu>
                                  <DropdownMenuTrigger
                                    aria-label={`更多邀请操作 ${inv.email}`}
                                    className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100 max-[860px]:opacity-100"
                                  >
                                    <MoreHorizontal
                                      size={15}
                                      aria-hidden="true"
                                    />
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent>
                                    <DropdownMenuItem
                                      destructive
                                      onSelect={() =>
                                        setPendingRevokeInvite(inv)
                                      }
                                    >
                                      <Trash2 size={13} aria-hidden="true" />
                                      撤销邀请
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </ScrollArea>
          </>
        )
      ) : activeView === "api-keys" ? (
        !canManageKeys ? (
          <UnauthorizedSubView icon={<KeyRound size={16} />} title="API 密钥" />
        ) : (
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
                <>
                  {onOpenKbIntegrations && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[#4B5563] hover:text-[#1B5FD6]"
                      onClick={onOpenKbIntegrations}
                    >
                      <span>前往知识库配置 MCP / CLI 接入</span>
                      <ArrowRight size={13} aria-hidden="true" />
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loadingKeys}
                    onClick={() => void loadKeys()}
                  >
                    <RefreshCw
                      size={13}
                      className={loadingKeys ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                    刷新
                  </Button>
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
                </>
              }
            />

            {createdSecret && (
              <div
                data-agent-hidden
                className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[#9be8ba] bg-[#E6F9EE] px-6 py-3 text-[13px] text-[#007A33]"
              >
                <div className="min-w-0 flex-1 break-all">
                  <strong>新密钥明文（仅展示一次，请立即保存）：</strong>{" "}
                  <code className="rounded border border-[#9be8ba] bg-white px-1.5 py-0.5 font-mono text-xs text-[#0F0F10]">
                    {createdSecret}
                  </code>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    variant="outline"
                    size="xs"
                    className="bg-white"
                    onClick={() => void copyText("secret", createdSecret)}
                  >
                    {copiedId === "secret" ? (
                      <Check size={12} aria-hidden="true" />
                    ) : (
                      <Copy size={12} aria-hidden="true" />
                    )}
                    {copiedId === "secret" ? "已复制" : "复制密钥"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="关闭密钥明文横幅"
                    onClick={() => setCreatedSecret(null)}
                  >
                    <X size={13} aria-hidden="true" />
                  </Button>
                </div>
              </div>
            )}

            <ScrollArea className="min-h-0 flex-1 bg-white">
              {loadingKeys ? (
                <Table>
                  <TableHeader>
                    <TableRow className="bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                      <TableHead className="pl-6">密钥名称</TableHead>
                      <TableHead>角色</TableHead>
                      <TableHead>权限范围 (Scopes)</TableHead>
                      <TableHead>知识库范围</TableHead>
                      <TableHead>最近使用</TableHead>
                      <TableHead>有效期</TableHead>
                      <TableHead className="pr-6 text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableSkeletonRows cols={7} />
                  </TableBody>
                </Table>
              ) : apiKeys.length === 0 ? (
                <div className="py-14 text-center text-[13px] text-[#6B7280]">
                  当前项目尚未创建 API 密钥，点击右上角「创建 API 密钥」生成。
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-[#EAECEF] bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                      <TableHead className="min-w-[170px] pl-6">
                        密钥名称
                      </TableHead>
                      <TableHead className="w-[104px]">角色</TableHead>
                      <TableHead className="min-w-[190px]">
                        权限范围 (Scopes)
                      </TableHead>
                      <TableHead className="w-[112px]">知识库范围</TableHead>
                      <TableHead className="w-[108px]">最近使用</TableHead>
                      <TableHead className="w-[144px]">有效期</TableHead>
                      <TableHead className="w-[64px] pr-6 text-right">
                        操作
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {apiKeys.map((key) => {
                      const scopes = key.scopes ?? [];
                      const kbCount = key.allowedKbIds?.length ?? 0;
                      const expiry = getExpiryMeta(key.expiresAt);
                      return (
                        <TableRow
                          key={key.id}
                          className="group border-[#ECEEF2] hover:bg-[#F8FAFC]"
                        >
                          <TableCell className="pl-6">
                            <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
                              {key.name}
                            </div>
                            <div className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                              {key.prefix}...
                            </div>
                          </TableCell>

                          <TableCell>
                            <Badge variant={roleBadgeVariant(key.role)}>
                              {ROLE_LABELS[key.role] ?? key.role}
                            </Badge>
                          </TableCell>

                          <TableCell>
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
                                    <HoverCard openDelay={150} closeDelay={100}>
                                      <HoverCardTrigger asChild>
                                        <button
                                          type="button"
                                          className="inline-flex cursor-pointer items-center rounded-full border border-[#EAECEF] bg-[#F3F4F6] px-2 py-0.5 font-mono text-[11px] font-medium text-[#4B5563] outline-none hover:bg-[#E5E7EB] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]"
                                          aria-label={`查看全部 ${scopes.length} 项权限范围`}
                                        >
                                          +{scopes.length - 3}
                                        </button>
                                      </HoverCardTrigger>
                                      <HoverCardContent
                                        align="start"
                                        className="w-[264px] p-3"
                                      >
                                        <div className="mb-2 text-[12px] font-semibold text-[#0F0F10]">
                                          已授予权限 ({scopes.length})
                                        </div>
                                        <div className="flex flex-col gap-1.5">
                                          {scopes.map((scope) => (
                                            <div
                                              key={scope}
                                              className="flex flex-col text-[11.5px]"
                                            >
                                              <span className="font-mono font-medium text-[#0F0F10]">
                                                {SCOPE_LABELS[scope].label}
                                              </span>
                                              <span className="text-[#6B7280]">
                                                {SCOPE_LABELS[scope].desc}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      </HoverCardContent>
                                    </HoverCard>
                                  )}
                                </>
                              )}
                            </div>
                          </TableCell>

                          <TableCell className="font-mono text-[12px] tabular-nums text-[#4B5563]">
                            {key.allowedKbIds && kbCount > 0
                              ? `${kbCount} 个知识库`
                              : "全部知识库"}
                          </TableCell>

                          <TableCell className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                            {formatRelativeTime(key.lastUsedAt)}
                          </TableCell>

                          <TableCell
                            className={cn(
                              "font-mono text-[12px] tabular-nums",
                              expiry.tone === "expired"
                                ? "font-medium text-[#B42318]"
                                : expiry.tone === "soon"
                                  ? "font-medium text-[#9A4A00]"
                                  : "text-[#6B7280]",
                            )}
                          >
                            {expiry.text}
                          </TableCell>

                          <TableCell className="pr-6">
                            <div className="flex justify-end">
                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  aria-label={`更多操作 ${key.name}`}
                                  className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100 max-[860px]:opacity-100"
                                >
                                  <MoreHorizontal
                                    size={15}
                                    aria-hidden="true"
                                  />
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
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </ScrollArea>
          </>
        )
      ) : activeView === "audit" ? (
        !canReadAudit ? (
          <UnauthorizedSubView
            icon={<ScrollText size={16} />}
            title="审计日志"
          />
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
              }
            />

            <PageToolbar
              left={
                <>
                  <InputGroup className="h-8 w-[240px] bg-white max-[640px]:w-full">
                    <Search
                      size={13}
                      className="shrink-0 text-[#6B7280]"
                      aria-hidden="true"
                    />
                    <Input
                      aria-label="搜索审计日志"
                      className="h-8 text-[12.5px]"
                      value={auditKeyword}
                      onValueChange={setAuditKeyword}
                      placeholder="按主体、动作、Trace ID 筛选..."
                    />
                    <InputClear aria-label="清空审计日志搜索">
                      <X size={11} aria-hidden="true" />
                    </InputClear>
                  </InputGroup>

                  <Select
                    items={AUDIT_AUTH_FILTER_ITEMS}
                    value={auditAuthFilter}
                    onValueChange={(val) => {
                      if (
                        val === "all" ||
                        val === "session" ||
                        val === "api_key" ||
                        val === "dev_fallback" ||
                        val === "system"
                      ) {
                        setAuditAuthFilter(val);
                      }
                    }}
                  >
                    <SelectTrigger
                      aria-label="按认证方式筛选"
                      className="h-8 w-[112px] bg-white text-[12.5px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AUDIT_AUTH_FILTER_ITEMS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Select
                    items={AUDIT_ROLE_FILTER_ITEMS}
                    value={auditRoleFilter}
                    onValueChange={(val) => {
                      if (
                        val === "all" ||
                        val === "owner" ||
                        val === "admin" ||
                        val === "editor" ||
                        val === "viewer"
                      ) {
                        setAuditRoleFilter(val);
                      }
                    }}
                  >
                    <SelectTrigger
                      aria-label="按角色筛选"
                      className="h-8 w-[108px] bg-white text-[12.5px]"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {AUDIT_ROLE_FILTER_ITEMS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {hasAuditFilter && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-[#6B7280]"
                      onClick={() => {
                        setAuditKeyword("");
                        setAuditAuthFilter("all");
                        setAuditRoleFilter("all");
                      }}
                    >
                      重置
                    </Button>
                  )}
                </>
              }
            />

            {auditError && (
              <div
                role="alert"
                className="shrink-0 border-b border-[#fecdca] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]"
              >
                {auditError}
              </div>
            )}

            <ScrollArea className="min-h-0 flex-1 bg-white">
              {loadingAudit ? (
                <Table>
                  <TableHeader>
                    <TableRow className="bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                      <TableHead className="pl-6">时间</TableHead>
                      <TableHead>操作主体</TableHead>
                      <TableHead>操作动作</TableHead>
                      <TableHead>目标资源</TableHead>
                      <TableHead>角色</TableHead>
                      <TableHead>Request ID</TableHead>
                      <TableHead className="pr-6 text-right">
                        Trace ID
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableSkeletonRows cols={7} />
                  </TableBody>
                </Table>
              ) : auditLogs.length === 0 ? (
                <div className="py-14 text-center text-[13px] text-[#6B7280]">
                  当前项目暂无治理审计记录。
                </div>
              ) : filteredAuditLogs.length === 0 ? (
                <div className="flex flex-col items-center gap-2.5 py-14 text-center text-[13px] text-[#6B7280]">
                  <span>当前页没有符合筛选条件的审计记录。</span>
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setAuditKeyword("");
                      setAuditAuthFilter("all");
                      setAuditRoleFilter("all");
                    }}
                  >
                    清空筛选
                  </Button>
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="border-b border-[#EAECEF] bg-[#FAFAFB] hover:bg-[#FAFAFB]">
                      <TableHead className="w-[104px] pl-6">时间</TableHead>
                      <TableHead className="min-w-[180px]">操作主体</TableHead>
                      <TableHead className="min-w-[160px]">操作动作</TableHead>
                      <TableHead className="min-w-[160px]">目标资源</TableHead>
                      <TableHead className="w-[96px]">角色</TableHead>
                      <TableHead className="w-[128px]">Request ID</TableHead>
                      <TableHead className="w-[128px] pr-6 text-right">
                        Trace ID
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAuditLogs.map((log) => {
                      const traceId = log.traceId?.trim() || null;
                      const copyKey = `trace-${log.id}`;
                      const authType = log.authType ?? "api_key";
                      const authLabel = AUTH_TYPE_LABELS[authType] ?? authType;
                      const actorDisplay =
                        log.actorEmail ||
                        log.actorKeyId ||
                        log.actorUserId ||
                        "系统";

                      return (
                        <TableRow
                          key={log.id}
                          className="group border-[#ECEEF2] hover:bg-[#F8FAFC]"
                        >
                          <TableCell
                            className="pl-6 font-mono text-[12px] tabular-nums text-[#6B7280]"
                            title={log.createdAt}
                          >
                            {formatRelativeTime(log.createdAt)}
                          </TableCell>

                          <TableCell>
                            <div className="min-w-0">
                              <div
                                className="max-w-[220px] truncate font-mono text-[12px] text-[#0F0F10]"
                                title={actorDisplay}
                              >
                                {actorDisplay}
                              </div>
                              <div className="text-[11px] text-[#9CA3AF]">
                                {authLabel}
                              </div>
                            </div>
                          </TableCell>

                          <TableCell>
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <span
                                    tabIndex={0}
                                    className="inline-block max-w-[200px] cursor-default truncate text-[13px] font-medium text-[#0F0F10] outline-none"
                                  >
                                    {formatAuditActionLabel(log.action)}
                                  </span>
                                }
                              />
                              <TooltipContent className="font-mono text-[11px]">
                                {log.action}
                              </TooltipContent>
                            </Tooltip>
                          </TableCell>

                          <TableCell className="max-w-[200px] truncate text-[12.5px]">
                            <span className="font-medium text-[#0F0F10]">
                              {log.resourceType}
                            </span>
                            {log.resourceId && (
                              <span className="font-mono text-[11.5px] text-[#6B7280]">
                                {" / "}
                                {log.resourceId}
                              </span>
                            )}
                          </TableCell>

                          <TableCell>
                            <Badge variant={roleBadgeVariant(log.actorRole)}>
                              {ROLE_LABELS[log.actorRole] ?? log.actorRole}
                            </Badge>
                          </TableCell>

                          <TableCell className="max-w-[128px] truncate font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                            {log.requestId ?? "-"}
                          </TableCell>

                          <TableCell className="pr-6 font-mono text-[11.5px] tabular-nums">
                            <div className="flex justify-end">
                              {traceId ? (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  className="h-6 gap-1.5 px-1.5 font-mono text-[11px] text-[#6B7280] hover:text-[#0F0F10]"
                                  title={`${traceId}（点击复制）`}
                                  aria-label={`复制 Trace ID ${traceId.slice(0, 12)}`}
                                  onClick={() =>
                                    void copyText(copyKey, traceId)
                                  }
                                >
                                  <span>{traceId.slice(0, 12)}</span>
                                  {copiedId === copyKey ? (
                                    <Check
                                      size={11}
                                      className="text-[#007A33]"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Copy
                                      size={11}
                                      className="opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 max-[860px]:opacity-100"
                                      aria-hidden="true"
                                    />
                                  )}
                                </Button>
                              ) : (
                                <span className="text-[#9CA3AF]">-</span>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </ScrollArea>

            {auditLogs.length > 0 && (
              <div className="flex h-[48px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[#EAECEF] bg-[#FAFAFB] px-6 max-[860px]:h-auto max-[860px]:px-4 max-[860px]:py-2">
                <div className="flex items-center gap-3">
                  <span className="font-mono text-[12px] tabular-nums text-[#6B7280]">
                    第 {auditPagination?.page ?? auditPage} / {totalPages} 页 ·
                    共 {auditPagination?.total ?? auditLogs.length} 条
                  </span>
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
                      className="h-7 w-[104px] bg-white text-[12px]"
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
                </div>

                {totalPages > 1 && (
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
                )}
              </div>
            )}
          </>
        )
      ) : !canAccessSettings ? (
        <UnauthorizedSubView icon={<Settings size={16} />} title="项目设置" />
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
                  {isWsDirty && <Badge variant="warning">未保存修改</Badge>}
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

            {workspace && (
              <PageSettingSection
                title="用量与配额（近 30 天）"
                description="统计当前项目空间近 30 天的模型调用次数、Token 消耗及月度配额使用状态。"
                actions={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="刷新项目用量统计"
                    disabled={loadingUsage}
                    onClick={() => void loadUsage()}
                  >
                    <RefreshCw
                      size={13}
                      className={loadingUsage ? "animate-spin" : ""}
                      aria-hidden="true"
                    />
                  </Button>
                }
              >
                {loadingUsage && !usageSummary ? (
                  <>
                    <PageSettingRow label="调用与 Token 消耗">
                      <Skeleton className="h-4 w-48" />
                    </PageSettingRow>
                    <PageSettingRow label="月度配额状态">
                      <Skeleton className="h-4 w-36" />
                    </PageSettingRow>
                    <PageSettingRow label="类型分布">
                      <Skeleton className="h-4 w-56" />
                    </PageSettingRow>
                  </>
                ) : usageError ? (
                  <PageSettingRow label="统计状态">
                    <span className="text-[12.5px] text-[#6B7280]">
                      {usageError}
                    </span>
                  </PageSettingRow>
                ) : usageSummary ? (
                  <>
                    <PageSettingRow
                      label="调用与 Token 消耗"
                      description="包含知识编译、智能问答与向量检索产生的累计调用与 Token。"
                    >
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[#0F0F10]">
                        <span className="font-mono font-medium tabular-nums">
                          {usageSummary.totalEvents.toLocaleString("en-US")}{" "}
                          次调用
                        </span>
                        <span className="text-[#D1D5DB]" aria-hidden="true">
                          ·
                        </span>
                        <span
                          className="font-mono font-medium tabular-nums"
                          title={`输入 ${usageSummary.totalInputTokens.toLocaleString("en-US")} / 输出 ${usageSummary.totalOutputTokens.toLocaleString("en-US")}`}
                        >
                          {formatCompactTokens(usageSummary.totalTokens)} tokens
                        </span>
                      </div>
                    </PageSettingRow>

                    <PageSettingRow
                      label="月度配额状态"
                      description="由服务端 WORKSPACE_MONTHLY_TOKEN_QUOTA 控制，超额后将暂停编译与问答。"
                    >
                      <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
                        {usageSummary.monthlyQuotaTokens === 0 ? (
                          <span className="text-[#4B5563]">无限制</span>
                        ) : (
                          <>
                            <span className="font-mono tabular-nums text-[#0F0F10]">
                              {formatCompactTokens(usageSummary.totalTokens)} /{" "}
                              {formatCompactTokens(
                                usageSummary.monthlyQuotaTokens,
                              )}{" "}
                              tokens
                            </span>
                            {usageSummary.quotaExceeded && (
                              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#B42318]">
                                <span
                                  className="size-1.5 rounded-full bg-[#D92D20]"
                                  aria-hidden="true"
                                />
                                已超额
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </PageSettingRow>

                    <PageSettingRow
                      label="类型分布"
                      description="按编译、问答与向量分别汇总 Token 消耗。"
                    >
                      {(() => {
                        const kindMap = new Map(
                          usageSummary.byKind.map((entry) => [
                            entry.kind,
                            entry,
                          ]),
                        );
                        const compileTokens =
                          kindMap.get("compile")?.totalTokens ?? 0;
                        const qaTokens = kindMap.get("qa")?.totalTokens ?? 0;
                        const embeddingTokens =
                          kindMap.get("embedding")?.totalTokens ?? 0;
                        const rerankTokens =
                          kindMap.get("rerank")?.totalTokens ?? 0;
                        return (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12.5px] tabular-nums text-[#4B5563]">
                            <span>
                              编译{" "}
                              <strong className="font-medium text-[#0F0F10]">
                                {formatCompactTokens(compileTokens)}
                              </strong>
                            </span>
                            <span className="text-[#D1D5DB]" aria-hidden="true">
                              /
                            </span>
                            <span>
                              问答{" "}
                              <strong className="font-medium text-[#0F0F10]">
                                {formatCompactTokens(qaTokens)}
                              </strong>
                            </span>
                            <span className="text-[#D1D5DB]" aria-hidden="true">
                              /
                            </span>
                            <span>
                              向量{" "}
                              <strong className="font-medium text-[#0F0F10]">
                                {formatCompactTokens(embeddingTokens)}
                              </strong>
                            </span>
                            {rerankTokens > 0 && (
                              <>
                                <span
                                  className="text-[#D1D5DB]"
                                  aria-hidden="true"
                                >
                                  /
                                </span>
                                <span>
                                  重排{" "}
                                  <strong className="font-medium text-[#0F0F10]">
                                    {formatCompactTokens(rerankTokens)}
                                  </strong>
                                </span>
                              </>
                            )}
                          </div>
                        );
                      })()}
                    </PageSettingRow>
                  </>
                ) : (
                  <PageSettingRow label="调用与 Token 消耗">
                    <span className="text-[12.5px] text-[#6B7280]">
                      暂无用量记录
                    </span>
                  </PageSettingRow>
                )}
              </PageSettingSection>
            )}

            {canDeleteWorkspace && workspace && (
              <PageSettingSection
                title="危险操作"
                description="以下操作仅项目所有者可执行，删除后数据不可恢复。"
              >
                <PageSettingRow
                  label="删除当前项目"
                  description={`永久删除「${workspace.name}」及其下属全部知识库、文档、原始资料、成员与 API 密钥。`}
                  className="[&>div:first-child>div:first-child]:text-[#B42318]"
                >
                  <div className="flex justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-[#FECDCA] text-[#B42318] hover:border-[#F97066] hover:bg-[#FEF3F2] hover:text-[#B42318]"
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
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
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
              <DialogClose
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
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
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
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
                    type="button"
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
              className="border-0 bg-transparent"
            >
              <CollapsibleTrigger className="justify-between rounded-[8px] px-0 py-1.5 text-[12.5px] font-medium text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]">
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
              <CollapsiblePanel className="flex max-h-[260px] flex-col gap-3.5 overflow-y-auto border-t border-[#F1F2F4] bg-transparent px-0 pt-3 pb-1">
                <div className="flex flex-col gap-1">
                  <div className="text-[12px] font-semibold text-[#0F0F10]">
                    Scopes 限制（留空默认授予所选角色的全部权限）
                  </div>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 max-[520px]:grid-cols-1">
                    {API_KEY_SCOPES.map((scope) => (
                      <label
                        key={scope}
                        className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-[#F8FAFC]"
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

                <div className="flex flex-col gap-1">
                  <div className="text-[12px] font-semibold text-[#0F0F10]">
                    知识库白名单（留空默认可访问项目内全部知识库）
                  </div>
                  {kbs.length === 0 ? (
                    <span className="text-[12px] text-[#6B7280]">
                      当前项目暂无知识库。
                    </span>
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {kbs.map((kb) => (
                        <label
                          key={kb.id}
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[12.5px] text-[#0F0F10] hover:bg-[#F8FAFC]"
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
              <DialogClose
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                取消
              </DialogClose>
              <Button type="submit" size="sm" disabled={creatingKey}>
                {creatingKey ? (
                  <Loader2
                    size={13}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Plus size={14} aria-hidden="true" />
                )}
                {creatingKey ? "生成中..." : "生成密钥"}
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
          if (!open && !transferring) setPendingTransferMember(null);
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
            <AlertDialogClose disabled={transferring}>取消</AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              disabled={transferring || !pendingTransferMember}
              data-agent-confirm={`将项目 ${workspace?.name ?? ""} 的所有权转让给 ${pendingTransferMember?.email ?? ""}`}
              onClick={() => {
                if (pendingTransferMember) {
                  void handleTransferOwnership(pendingTransferMember);
                }
              }}
            >
              {transferring && (
                <Loader2
                  size={13}
                  className="animate-spin"
                  aria-hidden="true"
                />
              )}
              {transferring ? "转让中..." : "确认转让所有权"}
            </Button>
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

      <AlertDialog
        open={deleteWsOpen}
        onOpenChange={(open) => {
          if (!deletingWs) setDeleteWsOpen(open);
        }}
      >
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
            <AlertDialogClose disabled={deletingWs}>取消</AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              disabled={
                deletingWs ||
                !workspace ||
                deleteSlugConfirm.trim() !== workspace.slug
              }
              data-agent-confirm={`永久删除项目 ${workspace?.name ?? ""} (${workspace?.slug ?? ""})`}
              onClick={() => void handleDeleteWorkspace()}
            >
              {deletingWs && (
                <Loader2
                  size={13}
                  className="animate-spin"
                  aria-hidden="true"
                />
              )}
              {deletingWs ? "删除中..." : "确认永久删除"}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </PageShell>
  );
}
