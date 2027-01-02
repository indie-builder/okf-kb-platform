import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useUnsavedChanges } from "@/lib/unsaved";
import {
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  MoreHorizontal,
  RefreshCw,
  Save,
  Terminal,
  Trash2,
  User as UserIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  changeMyPassword,
  getApiConnectionScope,
  getAuthSessionEpoch,
  logoutAll,
  revokeSession,
  updateMyProfile,
} from "@/api";
import {
  PageHeader,
  PageState,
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
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, InputGroup } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAuth } from "@/lib/auth-context";
import {
  authSessionsQuery,
  invalidateQueryFamily,
  isTerminalAccessError,
  purgeQueryData,
  purgeQueryFamily,
  qk,
} from "@/lib/queries";
import { cn, formatInitials } from "@/lib/utils";
import type { ApiConfig, SessionInfo } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface AccountViewProps {
  config: ApiConfig;
  onSignedOut: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

function summarizeUserAgent(ua: string) {
  const trimmed = ua.trim();
  if (!trimmed) return "";
  if (/okfkb|curl|bun|node|python/i.test(trimmed)) {
    const token = trimmed.split(/\s+/)[0] ?? trimmed;
    return token.slice(0, 32);
  }
  const browser = /Edg\//i.test(trimmed)
    ? "Edge"
    : /Chrome\//i.test(trimmed) && !/Chromium/i.test(trimmed)
      ? "Chrome"
      : /Firefox\//i.test(trimmed)
        ? "Firefox"
        : /Safari\//i.test(trimmed)
          ? "Safari"
          : "浏览器";
  const os = /iPhone|iPad|iOS/i.test(trimmed)
    ? "iOS"
    : /Android/i.test(trimmed)
      ? "Android"
      : /Mac OS X|Macintosh/i.test(trimmed)
        ? "macOS"
        : /Windows/i.test(trimmed)
          ? "Windows"
          : /Linux/i.test(trimmed)
            ? "Linux"
            : "";
  return os ? `${browser} · ${os}` : browser;
}

interface SecretFieldInputProps {
  "aria-label": string;
  value: string;
  onValueChange: (value: string) => void;
  autoComplete: string;
  placeholder: string;
  invalid?: boolean;
}

function SecretFieldInput({
  "aria-label": ariaLabel,
  value,
  onValueChange,
  autoComplete,
  placeholder,
  invalid,
}: SecretFieldInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <InputGroup
      className={cn(
        "h-9 w-full max-w-[400px]",
        invalid &&
          "border-err-border focus-within:border-err-border focus-within:shadow-[inset_0_0_0_1px_var(--err)]",
      )}
    >
      <Input
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        type={visible ? "text" : "password"}
        data-agent-secret
        value={value}
        onValueChange={onValueChange}
        autoComplete={autoComplete}
        placeholder={placeholder}
        required
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="-mr-1 size-6 rounded-[6px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        aria-label={visible ? "隐藏密码" : "显示密码"}
        onClick={() => setVisible((prev) => !prev)}
      >
        {visible ? (
          <EyeOff size={14} aria-hidden="true" />
        ) : (
          <Eye size={14} aria-hidden="true" />
        )}
      </Button>
    </InputGroup>
  );
}

export function AccountView({
  config,
  onSignedOut,
  onNotify,
}: AccountViewProps) {
  const { principal, user, refreshAuth, clearSession } = useAuth();
  const queryClient = useQueryClient();

  const [displayName, setDisplayName] = useState(user?.name ?? "");
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);

  const [pendingRevokeSession, setPendingRevokeSession] =
    useState<SessionInfo | null>(null);
  const lastRevokeSessionRef = useRef<SessionInfo | null>(null);
  if (pendingRevokeSession) {
    lastRevokeSessionRef.current = pendingRevokeSession;
  }
  const revokeDialogSession =
    pendingRevokeSession ?? lastRevokeSessionRef.current;
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);

  const isSessionAuth = principal?.kind === "session";
  const newPasswordTooShort = newPassword.length > 0 && newPassword.length < 10;
  const confirmMismatch =
    confirmPassword.length > 0 && newPassword !== confirmPassword;

  useEffect(() => {
    setDisplayName(user?.name ?? "");
  }, [user?.name]);

  const sessionsQuery = useQuery({
    ...authSessionsQuery(config),
    enabled: isSessionAuth,
  });
  const scope = getApiConnectionScope(config);
  const terminalSessionError =
    isSessionAuth &&
    sessionsQuery.isError &&
    isTerminalAccessError(sessionsQuery.error);
  const hasSessionsData =
    isSessionAuth && !terminalSessionError && sessionsQuery.data !== undefined;
  const sessions = hasSessionsData ? sessionsQuery.data : [];
  const loadingSessions =
    isSessionAuth &&
    !hasSessionsData &&
    (sessionsQuery.isPending || sessionsQuery.isFetching);
  const sessionError =
    isSessionAuth &&
    !sessionsQuery.isFetching &&
    sessionsQuery.isError &&
    (!hasSessionsData || terminalSessionError)
      ? sessionsQuery.error instanceof Error
        ? sessionsQuery.error.message
        : "暂时无法读取记录。"
      : "";
  const sessionRefreshWarning =
    hasSessionsData && sessionsQuery.isError && !terminalSessionError
      ? sessionsQuery.error instanceof Error
        ? sessionsQuery.error.message
        : "暂时无法读取记录。"
      : "";

  const configRef = useRef(config);
  configRef.current = config;
  const revokingAllRef = useRef(revokingAll);
  revokingAllRef.current = revokingAll;
  const lastTerminalSigRef = useRef("");
  const terminalSig =
    terminalSessionError && !sessionsQuery.isFetching
      ? `${scope}:${sessionsQuery.errorUpdatedAt}:${sessionsQuery.errorUpdateCount}`
      : "";

  useEffect(() => {
    if (!terminalSig) {
      lastTerminalSigRef.current = "";
      return;
    }
    if (lastTerminalSigRef.current === terminalSig) return;
    lastTerminalSigRef.current = terminalSig;
    const sessionsKey = qk.authSessions(configRef.current);
    purgeQueryData(queryClient, sessionsKey);
    purgeQueryFamily(queryClient, sessionsKey);
    setPendingRevokeSession(null);
    if (!revokingAllRef.current) setRevokeAllOpen(false);
  }, [terminalSig, queryClient]);

  const isProfileDirty =
    Boolean(user) && displayName.trim() !== (user?.name ?? "").trim();
  useUnsavedChanges(
    isProfileDirty || currentPassword || newPassword || confirmPassword
      ? "账号与会话"
      : null,
  );

  const handleSaveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!displayName.trim() || !isProfileDirty) return;
    const authEpoch = getAuthSessionEpoch();
    setSavingProfile(true);
    try {
      await updateMyProfile(config, { name: displayName.trim() });
      if (getAuthSessionEpoch() !== authEpoch) return;
      await refreshAuth();
      if (getAuthSessionEpoch() !== authEpoch) return;
      onNotify("个人资料已更新", "success");
    } catch (err) {
      if (getAuthSessionEpoch() !== authEpoch) return;
      onNotify(
        err instanceof Error ? err.message : "更新个人资料失败",
        "error",
      );
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentPassword || !newPassword) return;
    if (newPassword.length < 10) {
      onNotify("新密码长度至少为 10 位字符", "error");
      return;
    }
    if (newPassword !== confirmPassword) {
      onNotify("两次输入的新密码不一致", "error");
      return;
    }
    const authEpoch = getAuthSessionEpoch();
    setChangingPassword(true);
    try {
      await changeMyPassword(config, { currentPassword, newPassword });
      if (getAuthSessionEpoch() !== authEpoch) return;
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      void invalidateQueryFamily(queryClient, qk.authSessions(config));
      onNotify("密码已更新，其他设备会话已自动失效", "success");
    } catch (err) {
      if (getAuthSessionEpoch() !== authEpoch) return;
      onNotify(
        err instanceof Error
          ? err.message.startsWith("Current password is incorrect")
            ? "当前密码不正确，请重新输入。"
            : err.message
          : "修改密码失败",
        "error",
      );
    } finally {
      setChangingPassword(false);
    }
  };

  const handleRevokeSession = async (session: SessionInfo) => {
    const authEpoch = getAuthSessionEpoch();
    const startScope = getApiConnectionScope(config);
    try {
      await revokeSession(config, session.id);
      if (
        getApiConnectionScope(configRef.current) !== startScope ||
        getAuthSessionEpoch() !== authEpoch
      ) {
        return;
      }
      if (session.current) {
        const clearing = clearSession();
        const postClearEpoch = getAuthSessionEpoch();
        await clearing;
        if (
          getApiConnectionScope(configRef.current) !== startScope ||
          getAuthSessionEpoch() !== postClearEpoch
        ) {
          return;
        }
        const refreshed = await refreshAuth();
        if (
          getApiConnectionScope(configRef.current) !== startScope ||
          getAuthSessionEpoch() !== postClearEpoch ||
          refreshed !== null
        ) {
          return;
        }
        onSignedOut();
        onNotify("当前会话已吊销", "info");
        return;
      }
      void invalidateQueryFamily(queryClient, qk.authSessions(config));
      onNotify("已吊销指定会话", "info");
    } catch (err) {
      if (
        getApiConnectionScope(configRef.current) !== startScope ||
        getAuthSessionEpoch() !== authEpoch
      ) {
        return;
      }
      onNotify(err instanceof Error ? err.message : "吊销会话失败", "error");
    }
  };

  const handleRevokeAllSessions = async () => {
    const authEpoch = getAuthSessionEpoch();
    const startScope = getApiConnectionScope(config);
    setRevokingAll(true);
    try {
      await logoutAll(config);
      if (
        getApiConnectionScope(configRef.current) !== startScope ||
        getAuthSessionEpoch() !== authEpoch + 1
      ) {
        return;
      }
      setRevokeAllOpen(false);
      const clearing = clearSession();
      const postClearEpoch = getAuthSessionEpoch();
      await clearing;
      if (
        getApiConnectionScope(configRef.current) !== startScope ||
        getAuthSessionEpoch() !== postClearEpoch
      ) {
        return;
      }
      const refreshed = await refreshAuth();
      if (
        getApiConnectionScope(configRef.current) !== startScope ||
        getAuthSessionEpoch() !== postClearEpoch ||
        refreshed !== null
      ) {
        return;
      }
      onSignedOut();
      onNotify("已退出并吊销所有活跃会话", "info");
    } catch (err) {
      if (
        getApiConnectionScope(configRef.current) !== startScope ||
        getAuthSessionEpoch() !== authEpoch
      ) {
        return;
      }
      onNotify(
        err instanceof Error ? err.message : "吊销全部会话失败",
        "error",
      );
    } finally {
      setRevokingAll(false);
    }
  };

  return (
    <PageShell>
      <PageHeader icon={<UserIcon size={16} />} title="账号与会话" />

      <PageSettingBody>
        {!isSessionAuth && (
          <div className="flex items-start gap-2.5 rounded-r-[8px] border-l-2 border-l-[var(--brand-blue)] bg-accent/35 py-2.5 pl-3.5 pr-4 text-[13px] leading-relaxed text-accent-foreground">
            <Info
              size={15}
              className="mt-0.5 shrink-0 text-accent-foreground"
              aria-hidden="true"
            />
            <span>
              {principal?.kind === "dev_fallback"
                ? "当前处于本地开发免登模式，密码修改与多设备会话管理仅在启用会话登录后可用。"
                : "当前通过 API 密钥覆盖模式访问，如需管理个人资料与登录会话，请在「系统与监控」清除覆盖并使用邮箱登录。"}
            </span>
          </div>
        )}

        <form onSubmit={handleSaveProfile}>
          <PageSettingSection
            title="个人资料"
            description="管理您的控制台显示名称与账号基础身份信息。"
            actions={
              isSessionAuth && isProfileDirty ? (
                <Button
                  type="submit"
                  size="xs"
                  disabled={savingProfile || !displayName.trim()}
                >
                  <Save size={12} aria-hidden="true" />
                  {savingProfile ? "保存中..." : "保存资料"}
                </Button>
              ) : undefined
            }
          >
            <PageSettingRow
              label="账号身份"
              description="账号唯一登录标识，用于工作区邀请与审计记录归属。"
            >
              <div className="flex items-center gap-3">
                <Avatar size="lg" className="shrink-0">
                  <AvatarFallback className="bg-accent font-mono text-[13px] font-semibold text-accent-foreground ring-1 ring-inset ring-accent-border/80">
                    {formatInitials(user?.name, user?.email)}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <div
                    className="truncate text-[13px] font-medium text-foreground"
                    title={user?.name ?? "本地开发用户"}
                  >
                    {user?.name ?? "本地开发用户"}
                  </div>
                  <code
                    className="block truncate font-mono text-[12px] text-muted-foreground"
                    title={user?.email ?? "local@dev"}
                  >
                    {user?.email ?? "local@dev"}
                  </code>
                </div>
              </div>
            </PageSettingRow>

            <PageSettingRow
              label="显示名称"
              description="展示在侧边栏、成员列表与文档提交记录中。"
            >
              <Input
                aria-label="显示名称"
                value={displayName}
                onValueChange={setDisplayName}
                disabled={!isSessionAuth}
                placeholder="输入显示名称"
                required
                className="h-9 w-full max-w-[400px]"
              />
            </PageSettingRow>

            <PageSettingRow
              label="系统权限级别"
              description="平台管理员可跨工作区管理用户与工作区。"
            >
              <Badge
                variant={
                  principal?.systemRole === "platform_admin"
                    ? "accent"
                    : "secondary"
                }
              >
                {principal?.systemRole === "platform_admin"
                  ? "平台管理员"
                  : "普通用户"}
              </Badge>
            </PageSettingRow>
          </PageSettingSection>
        </form>

        {isSessionAuth && (
          <form onSubmit={handleChangePassword}>
            <PageSettingSection
              title="修改登录密码"
              description="更新密码后，除当前浏览器外的所有 Web 与 CLI 会话将被自动吊销。"
              actions={
                <Button
                  type="submit"
                  size="xs"
                  disabled={
                    changingPassword ||
                    !currentPassword ||
                    !newPassword ||
                    !confirmPassword ||
                    newPasswordTooShort ||
                    confirmMismatch
                  }
                >
                  <KeyRound size={12} aria-hidden="true" />
                  {changingPassword ? "更新中..." : "更新密码"}
                </Button>
              }
            >
              <PageSettingRow
                label="当前密码"
                description="验证您当前的账号登录密码。"
              >
                <SecretFieldInput
                  aria-label="当前密码"
                  value={currentPassword}
                  onValueChange={setCurrentPassword}
                  autoComplete="current-password"
                  placeholder="请输入当前密码"
                />
              </PageSettingRow>

              <PageSettingRow
                label="新密码"
                description="长度需在 10 至 128 位字符之间。"
                align="start"
              >
                <div className="flex flex-col gap-1">
                  <SecretFieldInput
                    aria-label="新密码"
                    value={newPassword}
                    onValueChange={setNewPassword}
                    autoComplete="new-password"
                    placeholder="请输入至少 10 位新密码"
                    invalid={newPasswordTooShort}
                  />
                  <div className="min-h-5" aria-live="polite">
                    {newPasswordTooShort && (
                      <span
                        role="alert"
                        className="block text-[12px] leading-5 text-err"
                      >
                        新密码长度至少需要 10 位字符
                      </span>
                    )}
                  </div>
                </div>
              </PageSettingRow>

              <PageSettingRow
                label="确认新密码"
                description="请再次输入新密码以确认无误。"
                align="start"
              >
                <div className="flex flex-col gap-1">
                  <SecretFieldInput
                    aria-label="确认新密码"
                    value={confirmPassword}
                    onValueChange={setConfirmPassword}
                    autoComplete="new-password"
                    placeholder="再次输入新密码"
                    invalid={confirmMismatch}
                  />
                  <div className="min-h-5" aria-live="polite">
                    {confirmMismatch && (
                      <span
                        role="alert"
                        className="block text-[12px] leading-5 text-err"
                      >
                        两次输入的新密码不一致
                      </span>
                    )}
                  </div>
                </div>
              </PageSettingRow>
            </PageSettingSection>
          </form>
        )}

        {isSessionAuth && (
          <PageSettingSection
            title="活跃登录会话"
            description="查看当前所有已授权的 Web 浏览器与 CLI 终端会话，可随时单独吊销或全部退出。"
            actions={
              <>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={loadingSessions || sessionsQuery.isFetching}
                  onClick={() => void sessionsQuery.refetch()}
                >
                  <RefreshCw
                    size={12}
                    className={
                      loadingSessions || sessionsQuery.isFetching
                        ? "animate-spin"
                        : ""
                    }
                    aria-hidden="true"
                  />
                  刷新
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="会话批量操作"
                    disabled={revokingAll || sessions.length === 0}
                  >
                    <MoreHorizontal size={15} aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem
                      destructive
                      onSelect={() => setRevokeAllOpen(true)}
                    >
                      <LogOut size={13} aria-hidden="true" />
                      退出全部会话
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            }
          >
            {sessionRefreshWarning && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-5 py-2.5 text-[12px] text-warn"
              >
                <span
                  className="min-w-0 truncate"
                  title={sessionRefreshWarning}
                >
                  登录会话刷新失败，当前保留上次内容
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-6 shrink-0 bg-surface px-2"
                  disabled={sessionsQuery.isFetching}
                  onClick={() => void sessionsQuery.refetch()}
                >
                  重试
                </Button>
              </div>
            )}
            {loadingSessions ? (
              <div className="divide-y divide-border-subtle">
                {["s1", "s2", "s3"].map((id) => (
                  <div key={id} className="flex items-center gap-3 px-5 py-3.5">
                    <Skeleton className="size-8 rounded-[8px]" />
                    <div className="flex flex-1 flex-col gap-1.5">
                      <Skeleton className="h-3.5 w-44" />
                      <Skeleton className="h-3 w-64" />
                    </div>
                  </div>
                ))}
              </div>
            ) : sessionError ? (
              <PageState
                title="未能加载登录记录"
                description={sessionError}
                retry={() => void sessionsQuery.refetch()}
              />
            ) : sessions.length === 0 ? (
              <div className="px-5 py-8 text-center text-[13px] text-muted-foreground">
                暂无活跃会话记录。
              </div>
            ) : (
              <div className="divide-y divide-border-subtle">
                {sessions.map((session) => {
                  const uaSummary = session.userAgent
                    ? summarizeUserAgent(session.userAgent)
                    : null;
                  return (
                    <div
                      key={session.id}
                      className="group flex items-center justify-between gap-4 px-5 py-3.5 transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-border-subtle bg-surface-subtle/60 text-text-secondary">
                          {session.clientType === "cli" ? (
                            <Terminal size={15} aria-hidden="true" />
                          ) : (
                            <Laptop size={15} aria-hidden="true" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-medium text-foreground">
                              {session.clientType === "cli"
                                ? "CLI 终端会话"
                                : "Web 控制台会话"}
                            </span>
                            {session.current && (
                              <Badge variant="success" className="gap-1.5">
                                <span
                                  className="size-1.5 shrink-0 rounded-full bg-ok-dot ring-2 ring-ok-dot/20"
                                  aria-hidden="true"
                                />
                                当前会话
                              </Badge>
                            )}
                            <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
                              {session.ipAddress || "未知 IP"}
                            </span>
                          </div>
                          {uaSummary && session.userAgent && (
                            <div className="mt-0.5">
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <span
                                      tabIndex={0}
                                      className="inline-block max-w-[min(460px,100%)] cursor-default truncate text-[12px] text-muted-foreground outline-none"
                                    >
                                      {uaSummary}
                                    </span>
                                  }
                                />
                                <TooltipContent className="max-w-[360px] break-all font-mono text-[12px]">
                                  {session.userAgent}
                                </TooltipContent>
                              </Tooltip>
                            </div>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[12px] tabular-nums text-muted-foreground">
                            <span>
                              最近活跃：{formatRelativeTime(session.lastSeenAt)}
                            </span>
                            <span>
                              创建于：{formatRelativeTime(session.createdAt)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <DropdownMenu>
                        <DropdownMenuTrigger
                          aria-label={`会话操作 ${session.ipAddress || session.id}`}
                          className="okf-hover-reveal data-open:opacity-100!"
                        >
                          <MoreHorizontal size={15} aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            destructive
                            onSelect={() => setPendingRevokeSession(session)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            吊销会话
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  );
                })}
              </div>
            )}
          </PageSettingSection>
        )}
      </PageSettingBody>

      <AlertDialog
        open={revokeAllOpen}
        onOpenChange={(open) => {
          if (!revokingAll) setRevokeAllOpen(open);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>退出并吊销全部活跃会话？</AlertDialogTitle>
          <AlertDialogDescription>
            将立即吊销包括当前浏览器与所有已登录 CLI 在内的全部{" "}
            {sessions.length} 个会话，之后需重新登录。
          </AlertDialogDescription>
          <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-3">
            <AlertDialogClose disabled={revokingAll}>取消</AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              disabled={revokingAll}
              data-agent-confirm="退出并吊销当前账号的全部活跃会话"
              onClick={() => void handleRevokeAllSessions()}
            >
              {revokingAll && (
                <Loader2
                  size={13}
                  className="animate-spin"
                  aria-hidden="true"
                />
              )}
              {revokingAll ? "退出中..." : "确认全部退出"}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingRevokeSession !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRevokeSession(null);
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <AlertDialogTitle>
            确认吊销该{" "}
            {revokeDialogSession?.clientType === "cli" ? "CLI" : "Web"} 会话？
          </AlertDialogTitle>
          <AlertDialogDescription>
            {revokeDialogSession?.current
              ? "这是您当前正在使用的会话，吊销后将立即退出登录。"
              : `吊销后该设备（${revokeDialogSession?.ipAddress || "未知 IP"}）将立即失去访问权限。`}
          </AlertDialogDescription>
          <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-3">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`吊销会话 ${revokeDialogSession?.id ?? ""}`}
              onClick={() => {
                const target = pendingRevokeSession;
                setPendingRevokeSession(null);
                if (target) void handleRevokeSession(target);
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
