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
import { useEffect, useState } from "react";
import { listPlatformUsers, updatePlatformUser } from "@/api";
import {
  PageHeader,
  PageShell,
  PageToolbar,
  PageLoading,
  PageState,
} from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import * as Menu from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input, InputGroup, InputClear } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useAuth } from "@/lib/auth-context";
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
  const { user } = useAuth();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [tick, reload] = useState(0);
  const [data, setData] =
    useState<Awaited<ReturnType<typeof listPlatformUsers>>>();
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    setLoading(true);
    setFailure("");
    const id = window.setTimeout(
      () => {
        void listPlatformUsers(config, page, query.trim()).then(
          (d) => {
            if (stale) return;
            setData(d);
            setLoading(false);
          },
          (e) => {
            if (stale) return;
            setLoading(false);
            setFailure(
              e instanceof Error ? e.message : "暂时无法获取平台账号。",
            );
          },
        );
      },
      query ? 230 : 0,
    );
    return () => {
      stale = true;
      window.clearTimeout(id);
    };
  }, [config, page, query, tick]);

  const apply = async () => {
    if (!action || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await updatePlatformUser(
        config,
        action.account.id,
        action.patch,
      );
      setData(
        (old) =>
          old && {
            ...old,
            users: old.users.map((u) => (u.id === updated.id ? updated : u)),
          },
      );
      setAction(null);
      onNotify(`${updated.email} · ${action.label}成功`, "success");
    } catch (e) {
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
        count={data?.pagination?.total}
        icon={<Users size={16} />}
        actions={
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新平台账号"
            disabled={loading}
            onClick={() => reload((n) => n + 1)}
          >
            <RefreshCw size={15} />
          </Button>
        }
      />
      <PageToolbar
        left={
          <InputGroup className="h-9 w-[292px] bg-surface max-[640px]:w-full">
            <Search size={14} className="text-muted-foreground" aria-hidden />
            <Input
              aria-label="搜索平台账号"
              placeholder="搜索姓名或邮箱"
              value={query}
              onValueChange={(v) => {
                setQuery(v);
                setPage(1);
              }}
            />
            <InputClear aria-label="清空账号筛选">
              <X size={13} />
            </InputClear>
          </InputGroup>
        }
      />
      <div className="flex shrink-0 items-start gap-2 border-b border-border-subtle bg-surface-subtle px-7 py-2.5 text-[13px] leading-relaxed text-text-secondary max-[860px]:px-4">
        <Shield
          size={15}
          className="mt-0.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
        这里的变更影响整个平台。要调整一个团队的权限，请前往该工作区的成员与权限。
      </div>
      {failure ? (
        <PageState
          title="无法加载平台账号"
          description={failure}
          retry={() => reload((n) => n + 1)}
        />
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
              }}
            >
              清空筛选
            </Button>
          )}
        </PageState>
      ) : (
        <ScrollArea className="@container min-h-0 flex-1">
          <div className="grid grid-cols-[minmax(0,1.3fr)_minmax(110px,0.7fr)_100px_140px_64px] gap-5 border-b border-border bg-surface-subtle px-7 py-2.5 text-xs font-medium text-muted-foreground @max-[790px]:hidden">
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
                  className="grid grid-cols-[minmax(0,1.3fr)_minmax(110px,0.7fr)_100px_140px_64px] items-center gap-5 px-7 py-3.5 text-[13px] text-text-secondary transition-colors hover:bg-surface-subtle @max-[790px]:grid-cols-[minmax(0,1fr)_auto_auto] @max-[790px]:gap-2 @max-[790px]:px-4"
                >
                  <div className="min-w-0 @max-[790px]:col-span-2">
                    <p
                      className="truncate text-sm font-semibold text-foreground"
                      title={account.name}
                    >
                      {account.name}
                      {me && "（本人）"}
                    </p>
                    <p
                      className="mt-0.5 truncate text-[12.5px] text-muted-foreground"
                      title={account.email}
                    >
                      {account.email}
                    </p>
                  </div>
                  <span
                    className={
                      admin
                        ? "whitespace-nowrap font-medium text-accent-foreground"
                        : "whitespace-nowrap text-text-secondary"
                    }
                  >
                    {admin ? "平台管理员" : "普通账号"}
                  </span>
                  <span
                    className={
                      disabled
                        ? "inline-flex items-center gap-1.5 whitespace-nowrap text-err"
                        : "inline-flex items-center gap-1.5 whitespace-nowrap text-ok"
                    }
                  >
                    <span
                      className={
                        disabled
                          ? "size-1.5 shrink-0 rounded-full bg-err-dot"
                          : "size-1.5 shrink-0 rounded-full bg-ok-dot"
                      }
                      aria-hidden
                    />
                    {disabled ? "已停用" : "正常"}
                  </span>
                  <span
                    title={account.lastLoginAt ?? undefined}
                    className="text-xs tabular-nums text-muted-foreground @max-[790px]:col-start-1 @max-[790px]:row-start-3"
                  >
                    <span className="hidden @max-[790px]:inline">
                      最近登录{" "}
                    </span>
                    {account.lastLoginAt
                      ? formatRelativeTime(account.lastLoginAt)
                      : "暂无记录"}
                  </span>
                  <div className="flex justify-end @max-[790px]:col-start-3 @max-[790px]:row-start-1">
                    {!me && (
                      <Menu.DropdownMenu>
                        <Menu.DropdownMenuTrigger
                          aria-label={`管理账号 ${account.email}`}
                          className="size-7 rounded-[6px] text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                        >
                          <Ellipsis size={16} />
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
        </ScrollArea>
      )}
      {pager && pager.totalPages > 1 && (
        <div className="flex items-center justify-end gap-3 border-t border-border bg-surface-subtle px-6 py-2 text-[13px] text-text-secondary">
          <Button
            variant="outline"
            size="icon"
            aria-label="上一页"
            disabled={loading || !pager.hasPrev}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={15} />
          </Button>
          <span className="tabular-nums">
            第 {page} / {pager.totalPages} 页
          </span>
          <Button
            variant="outline"
            size="icon"
            aria-label="下一页"
            disabled={loading || !pager.hasNext}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight size={15} />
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
          <AD.AlertDialogTitle>{action?.label}？</AD.AlertDialogTitle>
          <AD.AlertDialogDescription className="wrap-anywhere">
            {action?.account.email} · {action?.impact}
          </AD.AlertDialogDescription>
          {error && (
            <p role="alert" className="text-[13px] wrap-anywhere text-err">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose disabled={busy}>取消</AD.AlertDialogClose>
            <Button
              variant={
                action?.patch.status === "disabled" ? "destructive" : "default"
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
              {busy ? "保存中…" : action?.label}
            </Button>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </PageShell>
  );
}
