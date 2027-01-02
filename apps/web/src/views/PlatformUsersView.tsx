import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  RefreshCw,
  Search,
  Shield,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ApiClientError,
  getApiConnectionScope,
  getAuthSessionEpoch,
  type listPlatformUsers,
  updatePlatformUser,
} from "@/api";
import {
  PageHeader,
  PageShell,
  PageToolbar,
  PageLoading,
  PageState,
} from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import * as Menu from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input, InputGroup, InputClear } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useAuth } from "@/lib/auth-context";
import {
  invalidateQueryFamily,
  isTerminalAccessError,
  platformUsersQuery,
  purgeQueryFamily,
  qk,
} from "@/lib/queries";
import { cn, formatInitials } from "@/lib/utils";
import type { AdminUpdateUserInput, ApiConfig, User } from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

type Action = {
  account: User;
  label: string;
  impact: string;
  patch: AdminUpdateUserInput;
};

export default function PlatformUsersView({
  config,
  onNotify,
}: {
  config: ApiConfig;
  onNotify: (message: string, tone: "success" | "error") => void;
}) {
  const { user, refreshAuth } = useAuth();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<Action | null>(null);
  const lastActionRef = useRef<Action | null>(null);
  if (action) lastActionRef.current = action;
  const displayAction = action ?? lastActionRef.current;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mutationDenied, setMutationDenied] = useState<{
    scope: string;
    status: 401 | 403;
  } | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQ("");
      return;
    }
    const id = window.setTimeout(() => setDebouncedQ(trimmed), 230);
    return () => window.clearTimeout(id);
  }, [query]);

  const usersQuery = useQuery(
    platformUsersQuery(config, { page, q: debouncedQ || undefined }),
  );
  const scope = getApiConnectionScope(config);
  const terminalError =
    usersQuery.isError && isTerminalAccessError(usersQuery.error);
  const activeMutationDenied =
    mutationDenied && mutationDenied.scope === scope && !usersQuery.isFetching
      ? mutationDenied
      : null;
  const data =
    terminalError || activeMutationDenied ? undefined : usersQuery.data;
  const loading =
    !data &&
    !activeMutationDenied &&
    (usersQuery.isPending || usersQuery.isFetching);
  const failure =
    !usersQuery.isFetching && usersQuery.isError && (!data || terminalError)
      ? usersQuery.error instanceof Error
        ? usersQuery.error.message
        : "暂时无法获取平台账号。"
      : "";
  const refreshWarning =
    usersQuery.isError && Boolean(data) && !terminalError
      ? usersQuery.error instanceof Error
        ? usersQuery.error.message
        : "暂时无法获取平台账号。"
      : "";

  const configRef = useRef(config);
  configRef.current = config;
  const lastTerminalSigRef = useRef("");
  const terminalSig =
    terminalError && !usersQuery.isFetching
      ? `${scope}:${usersQuery.errorUpdatedAt}:${usersQuery.errorUpdateCount}`
      : "";

  useEffect(() => {
    setMutationDenied((prev) => (prev && prev.scope !== scope ? null : prev));
  }, [scope]);

  useEffect(() => {
    if (
      mutationDenied?.scope === scope &&
      usersQuery.isSuccess &&
      !usersQuery.isFetching &&
      !usersQuery.isError
    ) {
      setMutationDenied(null);
    }
  }, [
    mutationDenied,
    scope,
    usersQuery.isSuccess,
    usersQuery.isFetching,
    usersQuery.isError,
  ]);

  const retryAfterDenied = () => {
    setMutationDenied(null);
    void usersQuery.refetch();
    void refreshAuth();
  };

  useEffect(() => {
    if (!terminalSig) {
      lastTerminalSigRef.current = "";
      return;
    }
    if (lastTerminalSigRef.current === terminalSig) return;
    lastTerminalSigRef.current = terminalSig;
    purgeQueryFamily(queryClient, qk.platformUsers(configRef.current));
    setAction(null);
    setError("");
  }, [terminalSig, queryClient]);

  const apply = async () => {
    if (!action || busy) return;
    const authEpoch = getAuthSessionEpoch();
    const startScope = getApiConnectionScope(config);
    const target = action;
    setBusy(true);
    setError("");
    try {
      const updated = await updatePlatformUser(
        config,
        target.account.id,
        target.patch,
      );
      if (getAuthSessionEpoch() !== authEpoch) return;
      queryClient.setQueriesData<Awaited<ReturnType<typeof listPlatformUsers>>>(
        { queryKey: qk.platformUsers(config) },
        (old) =>
          old
            ? {
                ...old,
                users: old.users.map((row) =>
                  row.id === updated.id ? updated : row,
                ),
              }
            : old,
      );
      void invalidateQueryFamily(queryClient, qk.platformUsers(config));
      setAction(null);
      onNotify(`${updated.email} · ${target.label}成功`, "success");
    } catch (e) {
      if (
        getAuthSessionEpoch() !== authEpoch ||
        getApiConnectionScope(configRef.current) !== startScope
      ) {
        return;
      }
      if (
        e instanceof ApiClientError &&
        (e.status === 401 || e.status === 403)
      ) {
        setAction(null);
        setError("");
        purgeQueryFamily(queryClient, qk.platformUsers(config));
        setMutationDenied({ scope: startScope, status: e.status });
        void refreshAuth();
        return;
      }
      const message = e instanceof Error ? e.message : "更新失败，请重试。";
      setError(
        message.includes("last active platform administrator")
          ? "需要先指定另一位可用的平台管理员。"
          : message.includes("sole owner")
            ? "该账号是工作区的唯一所有者，请先在成员与权限中移交所有权。"
            : message,
      );
    } finally {
      setBusy(false);
    }
  };
  const pager = data?.pagination;
  return (
    <PageShell>
      <PageHeader
        title="平台账号"
        count={data?.pagination?.total ? data.pagination.total : undefined}
        icon={<Users size={16} />}
        meta={
          <span className="truncate text-[12px] text-muted-foreground">
            全平台范围 · 团队角色请前往对应工作区的成员与权限
          </span>
        }
        actions={
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新平台账号"
            disabled={loading || usersQuery.isFetching}
            onClick={() =>
              activeMutationDenied
                ? retryAfterDenied()
                : void usersQuery.refetch()
            }
          >
            <RefreshCw
              size={15}
              className={usersQuery.isFetching ? "animate-spin" : undefined}
            />
          </Button>
        }
      />
      {((data?.pagination?.total ?? 0) > 5 || Boolean(query)) && (
        <PageToolbar
          left={
            <InputGroup className="h-8 w-[240px] bg-surface">
              <Search size={14} className="text-muted-foreground" aria-hidden />
              <Input
                aria-label="搜索平台账号"
                placeholder="搜索姓名或邮箱"
                value={query}
                onValueChange={(v) => {
                  setQuery(v);
                  if (!v.trim()) setDebouncedQ("");
                  setPage(1);
                }}
              />
              <InputClear aria-label="清空账号筛选">
                <X size={13} />
              </InputClear>
            </InputGroup>
          }
        />
      )}
      {refreshWarning && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn"
        >
          <span className="min-w-0 truncate" title={refreshWarning}>
            平台账号刷新失败，当前保留上次内容
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-6 shrink-0 bg-surface px-2"
            disabled={usersQuery.isFetching}
            onClick={() => void usersQuery.refetch()}
          >
            重试
          </Button>
        </div>
      )}
      {activeMutationDenied ? (
        <PageState
          icon={<Shield size={20} />}
          title={
            activeMutationDenied.status === 401
              ? "登录状态已失效"
              : "无权执行平台账号操作"
          }
          description={
            activeMutationDenied.status === 401
              ? "刚才的操作返回未授权（401）。请重试以重新验证登录状态，或重新登录。"
              : "刚才的操作被拒绝（403）。请确认当前账号仍具备平台管理员权限后重试。"
          }
          retry={retryAfterDenied}
        />
      ) : failure ? (
        <PageState
          title="无法加载平台账号"
          description={failure}
          retry={() => void usersQuery.refetch()}
        >
          {page > 1 &&
            usersQuery.isError &&
            !usersQuery.data &&
            !terminalError && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft size={14} aria-hidden />
                上一页
              </Button>
            )}
        </PageState>
      ) : loading ? (
        <PageLoading variant="table" label="正在加载账号" />
      ) : !data?.users.length ? (
        <PageState title={query ? "没有匹配的账号" : "尚无平台账号"}>
          {query && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPage(1);
                setQuery("");
                setDebouncedQ("");
              }}
            >
              清空筛选
            </Button>
          )}
        </PageState>
      ) : (
        <ScrollArea className="min-h-0 flex-1 bg-surface-subtle/35">
          <div className="px-6 py-5">
            <div className="overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]">
              <div className="grid h-9 grid-cols-[minmax(0,1.4fr)_minmax(116px,0.65fr)_96px_140px_52px] items-center gap-4 border-b border-border-subtle bg-surface-subtle/50 px-5 text-[12px] font-medium text-muted-foreground">
                <span>账号</span>
                <span>平台角色</span>
                <span>状态</span>
                <span>最近登录</span>
                <span className="text-right">操作</span>
              </div>
              <ul className="divide-y divide-border-subtle">
                {data.users.map((account) => {
                  const admin = account.systemRole === "platform_admin";
                  const disabled = account.status === "disabled";
                  const me = user?.id === account.id;
                  return (
                    <li
                      key={account.id}
                      className="grid grid-cols-[minmax(0,1.4fr)_minmax(116px,0.65fr)_96px_140px_52px] items-center gap-4 px-5 py-3.5 text-[13px] text-text-secondary transition-[background-color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar
                          className={cn("shrink-0", disabled && "opacity-60")}
                        >
                          <AvatarFallback
                            className={cn(
                              "font-mono text-[12px]",
                              admin
                                ? "bg-accent font-semibold text-accent-foreground ring-1 ring-inset ring-accent-border/80"
                                : "bg-surface-muted font-medium text-text-secondary ring-1 ring-inset ring-border-subtle",
                            )}
                          >
                            {formatInitials(account.name, account.email)}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <p
                            className="truncate text-[13px] font-medium text-foreground"
                            title={account.name}
                          >
                            {account.name}
                            {me && (
                              <span className="font-normal text-muted-foreground">
                                （本人）
                              </span>
                            )}
                          </p>
                          <p
                            className="mt-0.5 truncate font-mono text-[12px] text-muted-foreground"
                            title={account.email}
                          >
                            {account.email}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center">
                        <Badge variant={admin ? "accent" : "secondary"}>
                          {admin ? "平台管理员" : "普通账号"}
                        </Badge>
                      </div>
                      <div className="flex items-center">
                        <Badge
                          variant={disabled ? "destructive" : "success"}
                          className="gap-1.5"
                        >
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              disabled ? "bg-err-dot" : "bg-ok-dot",
                            )}
                            aria-hidden
                          />
                          {disabled ? "已停用" : "正常"}
                        </Badge>
                      </div>
                      <span
                        title={account.lastLoginAt ?? undefined}
                        className="text-[13px] tabular-nums text-muted-foreground"
                      >
                        {account.lastLoginAt
                          ? formatRelativeTime(account.lastLoginAt)
                          : "暂无记录"}
                      </span>
                      <div className="flex justify-end">
                        {!me && (
                          <Menu.DropdownMenu>
                            <Menu.DropdownMenuTrigger
                              aria-label={`管理账号 ${account.email}`}
                              className="size-7 rounded-[7px] text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                            >
                              <Ellipsis size={15} />
                            </Menu.DropdownMenuTrigger>
                            <Menu.DropdownMenuContent>
                              {!disabled && (
                                <Menu.DropdownMenuItem
                                  onSelect={() => {
                                    setError("");
                                    setAction({
                                      account,
                                      label: admin
                                        ? "取消平台管理员"
                                        : "设为平台管理员",
                                      impact: admin
                                        ? "此人将失去平台级管理权限，保留工作区内已分配的角色。"
                                        : "此人将能管理全平台的账号、工作区和知识库。此权限适用于所有团队。",
                                      patch: {
                                        systemRole: admin
                                          ? "user"
                                          : "platform_admin",
                                      },
                                    });
                                  }}
                                >
                                  {admin ? "取消平台管理员" : "设为平台管理员"}
                                </Menu.DropdownMenuItem>
                              )}
                              <Menu.DropdownMenuItem
                                destructive={!disabled}
                                onSelect={() => {
                                  setError("");
                                  setAction({
                                    account,
                                    label: disabled ? "恢复账号" : "停用账号",
                                    impact: disabled
                                      ? "恢复登录及现有工作区的访问权限。"
                                      : "此人将立即退出全部登录会话，无法再登录平台。工作区成员关系和资料会保留。",
                                    patch: {
                                      status: disabled ? "active" : "disabled",
                                    },
                                  });
                                }}
                              >
                                {disabled ? "恢复账号" : "停用账号"}
                              </Menu.DropdownMenuItem>
                            </Menu.DropdownMenuContent>
                          </Menu.DropdownMenu>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </ScrollArea>
      )}
      {pager && pager.totalPages > 1 && (
        <div className="flex items-center justify-end gap-2.5 border-t border-border-subtle bg-surface px-6 py-2.5 text-[13px] text-text-secondary">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="上一页"
            disabled={loading || !pager.hasPrev}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={14} />
          </Button>
          <span className="tabular-nums">
            第 {page} / {pager.totalPages} 页
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="下一页"
            disabled={loading || !pager.hasNext}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight size={14} />
          </Button>
        </div>
      )}
      <AD.AlertDialog
        open={!!action}
        onOpenChange={(open) => {
          if (!open && !busy) setAction(null);
        }}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>{displayAction?.label}？</AD.AlertDialogTitle>
          <AD.AlertDialogDescription className="wrap-anywhere">
            {displayAction?.account.email} · {displayAction?.impact}
          </AD.AlertDialogDescription>
          {error && (
            <p
              role="alert"
              className="m-0 rounded-[8px] border border-err-border bg-err-bg/60 px-3 py-2 text-[13px] wrap-anywhere text-err"
            >
              {error}
            </p>
          )}
          <div className="mt-1 flex justify-end gap-2 border-t border-border-subtle pt-3">
            <AD.AlertDialogClose disabled={busy}>取消</AD.AlertDialogClose>
            <Button
              variant={
                displayAction?.patch.status === "disabled"
                  ? "destructive"
                  : "default"
              }
              size="sm"
              data-agent-confirm={
                action
                  ? `${action.label} ${action.account.email}。${action.impact}`
                  : undefined
              }
              disabled={busy}
              onClick={() => void apply()}
            >
              {busy ? "保存中…" : displayAction?.label}
            </Button>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </PageShell>
  );
}
