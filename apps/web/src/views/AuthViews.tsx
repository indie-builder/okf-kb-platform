import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Mail,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  acceptInvitation,
  getInvitation,
  login,
  register,
  setupAdmin,
} from "@/api";
import { BrandEmblem } from "@/components/BrandEmblem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input, InputGroup } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  AuthStatus,
  InvitationPreviewResponse,
  InvitationRole,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

const INVITATION_ROLE_LABELS: Record<InvitationRole, string> = {
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读成员",
};

function formatInviteExpiry(iso: string) {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return { label: iso, expired: false };
  if (time <= Date.now()) {
    return { label: "已过期", expired: true };
  }
  const relative = formatRelativeTime(iso);
  const label = relative.includes("/") ? `${relative} 到期` : `${relative}过期`;
  return { label, expired: false };
}

interface PasswordInputProps {
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
  autoFocus?: boolean;
  required?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
}

function PasswordInput({
  value,
  onValueChange,
  placeholder,
  autoComplete,
  autoFocus,
  required,
  invalid,
  "aria-label": ariaLabel,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  return (
    <InputGroup
      className={cn(
        "h-10 rounded-[9px] px-3",
        invalid &&
          "border-err-border focus-within:border-err-border focus-within:shadow-[inset_0_0_0_1px_var(--err)]",
      )}
    >
      <Input
        type={visible ? "text" : "password"}
        data-agent-secret
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={value}
        onValueChange={onValueChange}
        placeholder={placeholder}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        required={required}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="-mr-1 size-7 rounded-[6px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
        aria-label="显示密码"
        aria-pressed={visible}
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

interface AuthCardShellProps {
  title: string;
  description: string;
  error?: string | null;
  footer?: ReactNode;
  children: ReactNode;
}

function AuthCardShell({
  title,
  description,
  error,
  footer,
  children,
}: AuthCardShellProps) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center-safe overflow-y-auto bg-background bg-[radial-gradient(66%_44%_at_50%_0%,rgba(55,130,255,0.10),transparent_70%),radial-gradient(44%_32%_at_86%_92%,rgba(0,195,82,0.055),transparent_70%)] px-4 py-10">
      <div className="w-full max-w-[440px] shrink-0 rounded-[16px] bg-surface p-10 shadow-[var(--shadow-canvas)]">
        <div className="mb-8 flex flex-col items-start gap-7">
          <div className="flex items-center gap-2.5">
            <BrandEmblem size={30} />
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">
              OKF-KB
            </span>
          </div>
          <div>
            <h1 className="m-0 text-[18px] font-semibold leading-snug tracking-[-0.02em] text-foreground">
              {title}
            </h1>
            <p className="m-0 mt-1.5 text-[13px] leading-[1.6] text-muted-foreground">
              {description}
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 flex items-start gap-2.5 rounded-[10px] border border-err-border bg-err-bg px-3.5 py-2.5 text-[13px] leading-snug text-err"
          >
            <AlertCircle
              size={15}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {children}

        {footer && (
          <div className="mt-7 border-t border-border-subtle pt-5 text-center text-[13px] text-muted-foreground">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

interface SetupViewProps {
  config: ApiConfig;
  onSuccess: (workspaceId?: string) => Promise<void>;
}

export function SetupView({ config, onSuccess }: SetupViewProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordTooShort = password.length > 0 && password.length < 10;
  const confirmMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < 10) {
      setError("密码长度至少为 10 位字符。");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致。");
      return;
    }
    setSubmitting(true);
    try {
      const res = await setupAdmin(config, {
        name: name.trim(),
        email: email.trim(),
        password,
        workspaceName: workspaceName.trim() || undefined,
      });
      await onSuccess(res.workspace?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "初始化管理员账号失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      title="初始化平台管理员"
      description="首次启动需创建平台管理员账号与默认工作区，完成后即可登录使用。"
      error={error}
    >
      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <Field name="setupName">
          <FieldLabel>管理员姓名</FieldLabel>
          <Input
            className="h-10 rounded-[9px]"
            value={name}
            onValueChange={setName}
            placeholder="例如：平台管理员"
            autoComplete="name"
            autoFocus
            required
          />
        </Field>

        <Field name="setupEmail">
          <FieldLabel>管理员邮箱</FieldLabel>
          <Input
            className="h-10 rounded-[9px]"
            type="email"
            value={email}
            onValueChange={setEmail}
            placeholder="admin@company.com"
            autoComplete="email"
            required
          />
        </Field>

        <Field name="setupPassword" invalid={passwordTooShort}>
          <FieldLabel>登录密码（至少 10 位）</FieldLabel>
          <PasswordInput
            value={password}
            onValueChange={setPassword}
            placeholder="请输入至少 10 位安全密码"
            autoComplete="new-password"
            invalid={passwordTooShort}
            required
          />
          <div className="min-h-5" aria-live="polite">
            {passwordTooShort && (
              <FieldError className="leading-5">
                密码长度至少需要 10 位字符
              </FieldError>
            )}
          </div>
        </Field>

        <Field name="setupConfirmPassword" invalid={confirmMismatch}>
          <FieldLabel>确认密码</FieldLabel>
          <PasswordInput
            value={confirmPassword}
            onValueChange={setConfirmPassword}
            placeholder="再次输入登录密码"
            autoComplete="new-password"
            invalid={confirmMismatch}
            required
          />
          <div className="min-h-5" aria-live="polite">
            {confirmMismatch && (
              <FieldError className="leading-5">
                两次输入的密码不一致
              </FieldError>
            )}
          </div>
        </Field>

        <Field name="setupWorkspaceName">
          <FieldLabel>初始工作区名称（可选）</FieldLabel>
          <Input
            className="h-10 rounded-[9px]"
            value={workspaceName}
            onValueChange={setWorkspaceName}
            placeholder="默认工作区"
          />
        </Field>

        <Button
          type="submit"
          className="mt-1.5 h-10 w-full rounded-[9px] text-[13px]"
          disabled={submitting}
        >
          {submitting ? (
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          ) : (
            <ShieldCheck size={15} aria-hidden="true" />
          )}
          {submitting ? "正在初始化..." : "完成初始化并进入工作区"}
        </Button>
      </form>
    </AuthCardShell>
  );
}

interface LoginViewProps {
  config: ApiConfig;
  status: AuthStatus | null;
  redirect?: string;
  onSuccess: (redirect?: string) => Promise<void>;
  onNavigateRegister: () => void;
  onNavigateSetup: () => void;
}

export function LoginView({
  config,
  status,
  redirect,
  onSuccess,
  onNavigateRegister,
  onNavigateSetup,
}: LoginViewProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(config, {
        email: email.trim(),
        password,
        clientType: "web",
      });
      await onSuccess(redirect);
    } catch (err) {
      setError(
        err instanceof Error &&
          !err.message.startsWith("Invalid email or password")
          ? err.message
          : "邮箱或密码不正确，请重新输入。",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthCardShell
      title="登录团队知识库"
      description="使用账号邮箱和密码进入你已加入的工作区。"
      error={error}
      footer={
        status?.setupRequired ? (
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={onNavigateSetup}
          >
            尚未初始化？前往创建首个管理员账号
          </Button>
        ) : status?.registrationMode === "open" ? (
          <div className="flex items-center justify-center gap-1">
            <span>还没有账号？</span>
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={onNavigateRegister}
            >
              立即注册
            </Button>
          </div>
        ) : (
          <span>需要访问权限？请联系工作区管理员发送邀请链接。</span>
        )
      }
    >
      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <Field name="loginEmail">
          <FieldLabel>邮箱地址</FieldLabel>
          <Input
            className="h-10 rounded-[9px]"
            type="email"
            value={email}
            onValueChange={setEmail}
            placeholder="engineer@company.com"
            autoComplete="email"
            autoFocus
            required
          />
        </Field>

        <Field name="loginPassword">
          <FieldLabel>登录密码</FieldLabel>
          <PasswordInput
            value={password}
            onValueChange={setPassword}
            placeholder="请输入密码"
            autoComplete="current-password"
            required
          />
        </Field>

        <Button
          type="submit"
          className="mt-1.5 h-10 w-full rounded-[9px] text-[13px]"
          disabled={submitting}
        >
          {submitting ? (
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          ) : (
            <LogIn size={15} aria-hidden="true" />
          )}
          {submitting ? "登录中..." : "登录"}
        </Button>
      </form>
    </AuthCardShell>
  );
}

interface RegisterViewProps {
  config: ApiConfig;
  status: AuthStatus | null;
  onSuccess: (workspaceId?: string) => Promise<void>;
  onNavigateLogin: () => void;
}

export function RegisterView({
  config,
  status,
  onSuccess,
  onNavigateLogin,
}: RegisterViewProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registrationOpen = status?.registrationMode === "open";
  const passwordTooShort = password.length > 0 && password.length < 10;
  const confirmMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < 10) {
      setError("密码长度至少为 10 位字符。");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致。");
      return;
    }
    setSubmitting(true);
    try {
      const res = await register(config, {
        name: name.trim(),
        email: email.trim(),
        password,
      });
      await onSuccess(res.workspace?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "注册账号失败");
    } finally {
      setSubmitting(false);
    }
  };

  if (status && !registrationOpen) {
    return (
      <AuthCardShell
        title="暂未开放自助注册"
        description="当前实例已配置为仅受邀加入模式，请通过工作区管理员分享的邀请链接激活账号。"
      >
        <Button
          variant="outline"
          className="h-10 w-full rounded-[9px] text-[13px]"
          onClick={onNavigateLogin}
        >
          返回登录页
        </Button>
      </AuthCardShell>
    );
  }

  return (
    <AuthCardShell
      title="注册新账号"
      description="创建个人账号后，系统将自动为您建立专属工作区。"
      error={error}
      footer={
        <div className="flex items-center justify-center gap-1">
          <span>已有账号？</span>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={onNavigateLogin}
          >
            返回登录
          </Button>
        </div>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        <Field name="registerName">
          <FieldLabel>显示名称</FieldLabel>
          <Input
            className="h-10 rounded-[9px]"
            value={name}
            onValueChange={setName}
            placeholder="例如：张工"
            autoComplete="name"
            autoFocus
            required
          />
        </Field>

        <Field name="registerEmail">
          <FieldLabel>邮箱地址</FieldLabel>
          <Input
            className="h-10 rounded-[9px]"
            type="email"
            value={email}
            onValueChange={setEmail}
            placeholder="engineer@company.com"
            autoComplete="email"
            required
          />
        </Field>

        <Field name="registerPassword" invalid={passwordTooShort}>
          <FieldLabel>设置密码（至少 10 位）</FieldLabel>
          <PasswordInput
            value={password}
            onValueChange={setPassword}
            placeholder="请输入至少 10 位安全密码"
            autoComplete="new-password"
            invalid={passwordTooShort}
            required
          />
          <div className="min-h-5" aria-live="polite">
            {passwordTooShort && (
              <FieldError className="leading-5">
                密码长度至少需要 10 位字符
              </FieldError>
            )}
          </div>
        </Field>

        <Field name="registerConfirmPassword" invalid={confirmMismatch}>
          <FieldLabel>确认密码</FieldLabel>
          <PasswordInput
            value={confirmPassword}
            onValueChange={setConfirmPassword}
            placeholder="再次输入密码"
            autoComplete="new-password"
            invalid={confirmMismatch}
            required
          />
          <div className="min-h-5" aria-live="polite">
            {confirmMismatch && (
              <FieldError className="leading-5">
                两次输入的密码不一致
              </FieldError>
            )}
          </div>
        </Field>

        <Button
          type="submit"
          className="mt-1.5 h-10 w-full rounded-[9px] text-[13px]"
          disabled={submitting}
        >
          {submitting ? (
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          ) : (
            <UserPlus size={15} aria-hidden="true" />
          )}
          {submitting ? "注册中..." : "注册并进入工作区"}
        </Button>
      </form>
    </AuthCardShell>
  );
}

interface InviteAcceptViewProps {
  config: ApiConfig;
  token: string;
  onSuccess: (workspaceId?: string) => Promise<void>;
  onNavigateLogin: () => void;
}

export function InviteAcceptView({
  config,
  token,
  onSuccess,
  onNavigateLogin,
}: InviteAcceptViewProps) {
  const { user, authenticated, logout } = useAuth();
  const [preview, setPreview] = useState<InvitationPreviewResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordTooShort =
    !preview?.userExists && password.length > 0 && password.length < 10;
  const confirmMismatch =
    !preview?.userExists &&
    confirmPassword.length > 0 &&
    password !== confirmPassword;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    getInvitation(config, token)
      .then((data) => {
        if (active) setPreview(data);
      })
      .catch((err) => {
        if (active) {
          setLoadError(
            err instanceof Error
              ? err.message
              : "邀请链接无效、已过期或已被撤销。",
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [config, token]);

  const handleSwitchAccount = async () => {
    setSwitchingAccount(true);
    setError(null);
    try {
      await logout();
      setPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "退出当前账号失败");
    } finally {
      setSwitchingAccount(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!preview) return;
    setError(null);

    if (!preview.userExists) {
      if (!name.trim()) {
        setError("请输入您的显示名称。");
        return;
      }
      if (password.length < 10) {
        setError("密码长度至少为 10 位字符。");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致。");
        return;
      }
    } else if (!authenticated && !password) {
      setError("请输入已有账号的登录密码以验证身份。");
      return;
    }

    setSubmitting(true);
    try {
      const res = await acceptInvitation(
        config,
        token,
        preview.userExists
          ? authenticated && !password
            ? {}
            : { password }
          : { name: name.trim(), password },
      );
      await onSuccess(res.workspace?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "接受邀请失败");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <AuthCardShell
        title="正在验证邀请链接"
        description="请稍候，正在核验您的工作区邀请信息..."
      >
        <div className="flex flex-col gap-5">
          <div className="divide-y divide-border-subtle rounded-[12px] bg-surface-subtle/70 px-4 py-0.5 ring-1 ring-inset ring-border-subtle">
            <div className="flex items-center justify-between py-3">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-3.5 w-36" />
            </div>
            <div className="flex items-center justify-between py-3">
              <Skeleton className="h-3.5 w-16" />
              <Skeleton className="h-5 w-14 rounded-[6px]" />
            </div>
            <div className="flex items-center justify-between py-3">
              <Skeleton className="h-3.5 w-12" />
              <Skeleton className="h-3.5 w-24" />
            </div>
          </div>
          <Skeleton className="h-10 w-full rounded-[9px]" />
        </div>
      </AuthCardShell>
    );
  }

  if (loadError || !preview) {
    return (
      <AuthCardShell
        title="邀请链接不可用"
        description="该邀请可能已过期、已被接受或已被管理员撤销。"
        error={loadError ?? "邀请不存在"}
      >
        <Button
          variant="outline"
          className="h-10 w-full rounded-[9px] text-[13px]"
          onClick={onNavigateLogin}
        >
          返回登录页
        </Button>
      </AuthCardShell>
    );
  }

  const expiry = formatInviteExpiry(preview.expiresAt);

  return (
    <AuthCardShell
      title={`受邀加入「${preview.workspaceName}」`}
      description="确认以下邀请信息后，即可获得该工作区的访问与协作权限。"
      error={error}
      footer={
        <Button
          variant="link"
          size="sm"
          className="h-auto p-0"
          onClick={onNavigateLogin}
        >
          返回登录页
        </Button>
      }
    >
      <div className="mb-6 divide-y divide-border-subtle rounded-[12px] bg-surface-subtle/70 px-4 py-0.5 text-[13px] ring-1 ring-inset ring-border-subtle">
        <div className="flex items-center justify-between gap-2 py-3">
          <span className="shrink-0 text-muted-foreground">受邀邮箱</span>
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono font-medium text-foreground">
            <Mail
              size={12}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="truncate" title={preview.emailMasked}>
              {preview.emailMasked}
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 py-3">
          <span className="text-muted-foreground">授予角色</span>
          <Badge variant="secondary">
            {INVITATION_ROLE_LABELS[preview.role] ?? preview.role}
          </Badge>
        </div>
        <div className="flex items-center justify-between gap-2 py-3">
          <span className="text-muted-foreground">有效期</span>
          <span
            className={cn(
              "font-mono text-[12px] tabular-nums",
              expiry.expired ? "font-medium text-err" : "text-text-secondary",
            )}
            title={new Date(preview.expiresAt).toLocaleString("zh-CN")}
          >
            {expiry.label}
          </span>
        </div>
        {authenticated && user && (
          <div className="flex items-center justify-between gap-2 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                <CheckCircle2
                  size={13}
                  className="shrink-0 text-ok"
                  aria-hidden="true"
                />
                <span className="truncate">当前已登录：{user.name}</span>
              </div>
              <div className="truncate font-mono text-[12px] text-muted-foreground">
                {user.email}
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0 text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              disabled={switchingAccount}
              onClick={() => void handleSwitchAccount()}
            >
              {switchingAccount ? (
                <Loader2
                  size={12}
                  className="animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <LogOut size={12} aria-hidden="true" />
              )}
              退出并切换账号
            </Button>
          </div>
        )}
      </div>

      <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
        {preview.userExists ? (
          authenticated && user ? (
            <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
              请确认受邀邮箱与当前登录账号一致；若为不同账号，请先点击上方「退出并切换账号」。
            </p>
          ) : (
            <Field name="inviteExistingPassword">
              <FieldLabel>验证已有账号密码</FieldLabel>
              <PasswordInput
                value={password}
                onValueChange={setPassword}
                placeholder="请输入您的登录密码"
                autoComplete="current-password"
                autoFocus
                required
              />
            </Field>
          )
        ) : (
          <>
            <Field name="inviteName">
              <FieldLabel>显示名称</FieldLabel>
              <Input
                className="h-10 rounded-[9px]"
                value={name}
                onValueChange={setName}
                placeholder="例如：李工"
                autoComplete="name"
                autoFocus
                required
              />
            </Field>

            <Field name="invitePassword" invalid={passwordTooShort}>
              <FieldLabel>设置登录密码（至少 10 位）</FieldLabel>
              <PasswordInput
                value={password}
                onValueChange={setPassword}
                placeholder="请输入至少 10 位安全密码"
                autoComplete="new-password"
                invalid={passwordTooShort}
                required
              />
              <div className="min-h-5" aria-live="polite">
                {passwordTooShort && (
                  <FieldError className="leading-5">
                    密码长度至少需要 10 位字符
                  </FieldError>
                )}
              </div>
            </Field>

            <Field name="inviteConfirmPassword" invalid={confirmMismatch}>
              <FieldLabel>确认密码</FieldLabel>
              <PasswordInput
                value={confirmPassword}
                onValueChange={setConfirmPassword}
                placeholder="再次输入密码"
                autoComplete="new-password"
                invalid={confirmMismatch}
                required
              />
              <div className="min-h-5" aria-live="polite">
                {confirmMismatch && (
                  <FieldError className="leading-5">
                    两次输入的密码不一致
                  </FieldError>
                )}
              </div>
            </Field>
          </>
        )}

        <Button
          type="submit"
          className="mt-1.5 h-10 w-full rounded-[9px] text-[13px]"
          disabled={submitting || expiry.expired}
        >
          {submitting ? (
            <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          ) : preview.userExists ? (
            <ArrowRight size={15} aria-hidden="true" />
          ) : (
            <KeyRound size={15} aria-hidden="true" />
          )}
          {submitting ? "正在加入..." : "接受邀请并进入工作区"}
        </Button>
      </form>
    </AuthCardShell>
  );
}
