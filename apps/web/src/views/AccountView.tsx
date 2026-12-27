import {
  ArrowLeft,
  KeyRound,
  Laptop,
  LogOut,
  RefreshCw,
  Save,
  Shield,
  Terminal,
  Trash2,
  User as UserIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  changeMyPassword,
  listSessions,
  logoutAll,
  revokeSession,
  updateMyProfile,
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type { ApiConfig, SessionInfo } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface AccountViewProps {
  config: ApiConfig;
  onBackToWorkspace: () => void;
  onSignedOut: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

export function AccountView({
  config,
  onBackToWorkspace,
  onSignedOut,
  onNotify,
}: AccountViewProps) {
  const { principal, user, refreshAuth } = useAuth();

  const [displayName, setDisplayName] = useState(user?.name ?? "");
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [pendingRevokeSession, setPendingRevokeSession] =
    useState<SessionInfo | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  const isSessionAuth = principal?.kind === "session";

  useEffect(() => {
    setDisplayName(user?.name ?? "");
  }, [user?.name]);

  const loadSessions = useCallback(async () => {
    if (!isSessionAuth) {
      setSessions([]);
      return;
    }
    setLoadingSessions(true);
    try {
      const list = await listSessions(config);
      setSessions(list);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载活跃会话失败",
        "error",
      );
    } finally {
      setLoadingSessions(false);
    }
  }, [config, isSessionAuth, onNotify]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const isProfileDirty =
    Boolean(user) && displayName.trim() !== (user?.name ?? "").trim();

  const handleSaveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!displayName.trim() || !isProfileDirty) return;
    setSavingProfile(true);
    try {
      await updateMyProfile(config, { name: displayName.trim() });
      await refreshAuth();
      onNotify("个人资料已更新", "success");
    } catch (err) {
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
    setChangingPassword(true);
    try {
      await changeMyPassword(config, { currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await loadSessions();
      onNotify("密码已更新，其他设备会话已自动失效", "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "修改密码失败", "error");
    } finally {
      setChangingPassword(false);
    }
  };

  const handleRevokeSession = async (session: SessionInfo) => {
    try {
      await revokeSession(config, session.id);
      if (session.current) {
        await refreshAuth();
        onSignedOut();
        onNotify("当前会话已吊销", "info");
        return;
      }
      await loadSessions();
      onNotify("已吊销指定会话", "info");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "吊销会话失败", "error");
    }
  };

  const handleRevokeAllSessions = async () => {
    setRevokingAll(true);
    try {
      await logoutAll(config);
      await refreshAuth();
      onSignedOut();
      onNotify("已退出并吊销所有活跃会话", "info");
    } catch (err) {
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
      <PageHeader
        icon={<UserIcon size={16} />}
        title="账号与会话"
        meta={
          user ? (
            <div className="flex items-center gap-2">
              <span className="font-mono text-[12px] text-[#6B7280]">
                {user.email}
              </span>
              {user.systemRole === "platform_admin" && (
                <Badge variant="accent">
                  <Shield size={11} aria-hidden="true" />
                  平台管理员
                </Badge>
              )}
            </div>
          ) : undefined
        }
        actions={
          <Button variant="outline" size="sm" onClick={onBackToWorkspace}>
            <ArrowLeft size={13} aria-hidden="true" />
            返回工作台
          </Button>
        }
      />

      <PageSettingBody>
        {!isSessionAuth && (
          <div className="rounded-xl border border-[#B8D4FF] bg-[#E6F0FF]/55 px-4 py-3 text-[13px] text-[#1B5FD6]">
            {principal?.kind === "dev_fallback"
              ? "当前处于本地开发免登模式（AUTH_REQUIRED=false），密码修改与多设备会话管理仅在启用会话登录后可用。"
              : "当前通过 API Key 覆盖模式访问，如需管理个人资料与登录会话，请在「系统与监控」清除 API Key 覆盖并使用邮箱登录。"}
          </div>
        )}

        <form onSubmit={handleSaveProfile}>
          <PageSettingSection
            title="个人资料"
            description="管理您的控制台显示名称与账号基础身份信息。"
            actions={
              isSessionAuth ? (
                <Button
                  type="submit"
                  size="xs"
                  disabled={
                    savingProfile || !isProfileDirty || !displayName.trim()
                  }
                >
                  <Save size={12} aria-hidden="true" />
                  {savingProfile ? "保存中..." : "保存资料"}
                </Button>
              ) : undefined
            }
          >
            <PageSettingRow
              label="登录邮箱"
              description="账号唯一登录标识，用于项目邀请与审计记录归属。"
            >
              <code className="font-mono text-[13px] text-[#0F0F10]">
                {user?.email ?? "local@dev"}
              </code>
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
              />
            </PageSettingRow>

            <PageSettingRow
              label="系统权限级别"
              description="平台管理员可跨项目管理用户与工作区空间。"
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
                    !confirmPassword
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
                <Input
                  aria-label="当前密码"
                  type="password"
                  data-agent-secret
                  value={currentPassword}
                  onValueChange={setCurrentPassword}
                  autoComplete="current-password"
                  placeholder="请输入当前密码"
                  required
                />
              </PageSettingRow>

              <PageSettingRow
                label="新密码"
                description="长度需在 10 至 128 位字符之间。"
              >
                <Input
                  aria-label="新密码"
                  type="password"
                  data-agent-secret
                  value={newPassword}
                  onValueChange={setNewPassword}
                  autoComplete="new-password"
                  placeholder="请输入至少 10 位新密码"
                  required
                />
              </PageSettingRow>

              <PageSettingRow
                label="确认新密码"
                description="请再次输入新密码以确认无误。"
              >
                <Input
                  aria-label="确认新密码"
                  type="password"
                  data-agent-secret
                  value={confirmPassword}
                  onValueChange={setConfirmPassword}
                  autoComplete="new-password"
                  placeholder="再次输入新密码"
                  required
                />
              </PageSettingRow>
            </PageSettingSection>
          </form>
        )}

        {isSessionAuth && (
          <PageSettingSection
            title="活跃登录会话"
            description="查看当前所有已授权的 Web 浏览器与 CLI 终端会话，可随时单独吊销或一键全部退出。"
            actions={
              <>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={loadingSessions}
                  onClick={() => void loadSessions()}
                >
                  <RefreshCw
                    size={12}
                    className={loadingSessions ? "animate-spin" : ""}
                    aria-hidden="true"
                  />
                  刷新
                </Button>
                <AlertDialog>
                  <AlertDialogTrigger
                    className={cn(
                      buttonVariants({
                        variant: "destructive",
                        size: "xs",
                      }),
                    )}
                    disabled={revokingAll || sessions.length === 0}
                  >
                    <LogOut size={12} aria-hidden="true" />
                    退出全部会话
                  </AlertDialogTrigger>
                  <AlertDialogBackdrop />
                  <AlertDialogContent>
                    <AlertDialogTitle>
                      退出并吊销全部活跃会话？
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      将立即吊销包括当前浏览器与所有已登录 CLI 在内的全部{" "}
                      {sessions.length} 个会话，之后需重新登录。
                    </AlertDialogDescription>
                    <div className="flex justify-end gap-2">
                      <AlertDialogClose>取消</AlertDialogClose>
                      <AlertDialogClose
                        value="confirm"
                        destructive
                        data-agent-confirm="退出并吊销当前账号的全部活跃会话"
                        onClick={() => void handleRevokeAllSessions()}
                      >
                        确认全部退出
                      </AlertDialogClose>
                    </div>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            }
          >
            {loadingSessions ? (
              <div className="py-8 text-center text-[13px] text-[#6B7280]">
                正在加载活跃会话...
              </div>
            ) : sessions.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-[#6B7280]">
                暂无活跃会话记录。
              </div>
            ) : (
              <div className="mt-3 overflow-hidden rounded-xl border border-[#EAECEF] bg-white">
                <div className="divide-y divide-[#ECEEF2]">
                  {sessions.map((session) => (
                    <div
                      key={session.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 hover:bg-[#F8FAFC]"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#F3F4F6] text-[#4B5563]">
                          {session.clientType === "cli" ? (
                            <Terminal size={15} aria-hidden="true" />
                          ) : (
                            <Laptop size={15} aria-hidden="true" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13.5px] font-medium text-[#0F0F10]">
                              {session.clientType === "cli"
                                ? "CLI 终端会话"
                                : "Web 控制台会话"}
                            </span>
                            {session.current && (
                              <Badge variant="accent">当前会话</Badge>
                            )}
                            <span className="font-mono text-[11.5px] tabular-nums text-[#6B7280]">
                              {session.ipAddress || "未知 IP"}
                            </span>
                          </div>
                          {session.userAgent && (
                            <div
                              className="mt-0.5 max-w-[460px] truncate text-[12px] text-[#6B7280]"
                              title={session.userAgent}
                            >
                              {session.userAgent}
                            </div>
                          )}
                          <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11.5px] tabular-nums text-[#9CA3AF]">
                            <span>
                              最近活跃：{formatRelativeTime(session.lastSeenAt)}
                            </span>
                            <span>
                              创建于：{formatRelativeTime(session.createdAt)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <Button
                        variant="outline"
                        size="xs"
                        className="border-[#FECDCA] text-[#B42318] hover:bg-[#FEF3F2]"
                        onClick={() => setPendingRevokeSession(session)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        吊销
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </PageSettingSection>
        )}
      </PageSettingBody>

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
            {pendingRevokeSession?.clientType === "cli" ? "CLI" : "Web"} 会话？
          </AlertDialogTitle>
          <AlertDialogDescription>
            {pendingRevokeSession?.current
              ? "这是您当前正在使用的会话，吊销后将立即退出登录。"
              : `吊销后该设备（${pendingRevokeSession?.ipAddress || "未知 IP"}）将立即失去访问权限。`}
          </AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AlertDialogClose>取消</AlertDialogClose>
            <AlertDialogClose
              value="confirm"
              destructive
              data-agent-confirm={`吊销会话 ${pendingRevokeSession?.id ?? ""}`}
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
