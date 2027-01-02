import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useUnsavedChanges } from "@/lib/unsaved";
import {
  API_KEY_SCOPES,
  AUDIT_ACTIONS,
  ROLE_WEIGHT,
  ROLE_PERMISSIONS,
  SCOPE_TO_PERMISSIONS,
} from "@okf-kb/shared";
import * as L from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
} from "react";
import * as api from "@/api";
import * as PS from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as SC from "@/components/ui/segmented-control";
import * as Dlg from "@/components/ui/dialog";
import * as Menu from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import * as Hover from "@/components/ui/hover-card";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import * as Pg from "@/components/ui/pagination";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as SelUI from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tbl from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useAuth, usePermissions } from "@/lib/auth-context";
import {
  getWorkspaceGovLock,
  invalidateQueryFamily,
  isTerminalAccessError,
  purgeQueryFamily,
  purgeWorkspacePrivilegedCaches,
  qk,
  setWorkspaceGovLock,
  subscribeWorkspaceGovLock,
  type WorkspaceGovLock,
  workspaceApiKeysQuery,
  workspaceAuditLogsQuery,
  workspaceInvitationsQuery,
  workspaceMembersQuery,
  workspaceUsageQuery,
} from "@/lib/queries";
import type { GovernanceSubView } from "@/lib/router";
import { cn, formatInitials } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

interface ProjectGovernanceViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  kbs: T.KnowledgeBase[];
  activeView: GovernanceSubView;
  sourceKb?: T.KnowledgeBase;
  onOpenKbIntegrations: (kbId: string) => void;
  onWorkspaceUpdated?: () => Promise<void>;
  onWorkspaceDeleted?: () => Promise<void>;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type Opt<V extends string> = readonly [V, string];
type Col = readonly [string, string?, string?];
type RowData = { key: string; cells: ReactNode[] };
type Busy = "" | "inv" | "key" | "xfer" | "save" | "del";
type Expiry = "30d" | "90d" | "365d" | "never";
type ConfirmSpec = {
  kind: "member" | "invite" | "key";
  title: string;
  desc: string;
  label: string;
  agent: string;
  run: () => Promise<unknown>;
};

const RL = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读成员",
} as const;
const AL = {
  session: "会话",
  api_key: "API 密钥",
  dev_fallback: "本地开发",
  system: "系统",
} as const;
const EXP_CLS = {
  expired: "font-medium text-err",
  soon: "font-medium text-warn",
  muted: "text-muted-foreground",
} as const;
const roleOpts = <V extends T.RbacRole>(...rs: V[]): Opt<V>[] =>
  rs.map((r) => [r, RL[r]] as const);
const ROLE_OPTS = roleOpts("owner", "admin", "editor", "viewer");
const INV_OPTS = roleOpts("admin", "editor", "viewer");
const DEMOTE_OPTS = roleOpts("admin", "editor");
const PAGE_OPTS: Opt<string>[] = [25, 50, 100].map((n) => [
  `${n}`,
  `${n} 条/页`,
]);
const AUTH_OPTS: Opt<"all" | T.AuthType>[] = [
  ["all", "全部认证"],
  ["session", "会话认证"],
  ["api_key", "API 密钥"],
  ["dev_fallback", "本地开发"],
  ["system", "系统"],
];
const AUDIT_ROLE_OPTS: Opt<"all" | T.RbacRole>[] = [
  ["all", "全部角色"],
  ...ROLE_OPTS,
];
const EXP_OPTS: Opt<Expiry>[] = [
  ["30d", "30天"],
  ["90d", "90天"],
  ["365d", "1年"],
  ["never", "永不过期"],
];
const SCOPE_DESC: Record<T.ApiKeyScope, string> = {
  "kb:read": "读取知识、检索、提问和提交需求",
  "kb:write": "创建/编辑知识库、文档与原始资料",
  "kb:compile": "触发知识编译与校验任务",
  "kb:admin": "删除知识库及其存储",
  "sync:manage": "管理外部同步连接并触发同步",
  "audit:read": "查询工作区审计日志",
  "workspace:admin": "管理成员、邀请、API 密钥与工作区信息",
  "workspace:owner": "删除工作区或转让所有权",
  "attestation:record": "记录计算凭证（仅限受信任执行器/管理员）",
  "attestation:approve": "审批已鉴证计算定义（仅限管理员）",
};
const KEY_PRESETS = [
  {
    label: "只读集成",
    role: "viewer",
    scopes: ["kb:read"],
    desc: "可查阅知识、提问和提交需求，不能修改知识或触发编译。",
  },
  {
    label: "维护文档",
    role: "editor",
    scopes: ["kb:read", "kb:write"],
    desc: "可查阅、接入资料、编辑与核验文档，管理修订提案。含新建知识库权限。",
  },
  {
    label: "同步与编译",
    role: "editor",
    scopes: ["kb:read", "sync:manage", "kb:compile"],
    desc: "可读取资料、配置连接、执行既有知识库的同步与编译，不能新建知识库或直接编辑文档。",
  },
] as const;
const DEFAULT_KEY = {
  keyName: "",
  keyRole: "viewer" as T.RbacRole,
  keyScopes: ["kb:read"] as T.ApiKeyScope[],
  keyCustom: false,
  keyLimited: false,
  keyKbIds: [] as string[],
  keyExpiry: "90d" as Expiry,
};

const ROW_CLS =
  "group border-border-subtle transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover";
const MONO_N = "font-mono text-[12px] tabular-nums";
const MONO_M = `${MONO_N} text-muted-foreground`;
const MONO_XS = "font-mono text-[12px] tabular-nums";
const REVEAL = "okf-hover-reveal data-open:opacity-100!";
const EMPTY_CLS = "py-14 text-center text-[13px] text-muted-foreground";
const TABLE_CARD_CLS =
  "overflow-hidden rounded-[12px] border border-border-subtle bg-surface shadow-[0_1px_2px_rgba(15,39,92,0.03)]";
const DAY_MS = 86_400_000;

const COLS = {
  mem: [
    ["成员", "min-w-[180px]"],
    ["邮箱", "min-w-[200px]", "font-mono text-[12px] text-muted-foreground"],
    ["工作区角色", "w-[168px]"],
    ["加入时间", "w-[120px]", MONO_M],
    ["操作", "w-[68px] text-right"],
  ] as Col[],
  inv: [
    ["邀请邮箱", "", "min-w-[200px] font-mono text-[13px] text-foreground"],
    ["角色", "", "w-[116px]"],
    ["有效期", "", `w-[176px] ${MONO_N}`],
    ["邀请时间", "", `w-[120px] ${MONO_M}`],
    ["操作", "", "w-[68px]"],
  ] as Col[],
  key: [
    ["密钥名称", "min-w-[170px]"],
    ["角色", "w-[104px]"],
    ["操作权限", "min-w-[190px]"],
    ["知识库范围", "w-[112px]", `${MONO_N} text-text-secondary`],
    ["最近使用", "w-[108px]", MONO_M],
    ["有效期", "w-[144px]", MONO_N],
    ["操作", "w-[64px] text-right"],
  ] as Col[],
};

const tr = (key: string, ...cells: ReactNode[]): RowData => ({ key, cells });
const ROLE_DOT = {
  owner: "bg-[var(--brand-blue)]",
  admin: "bg-foreground/75",
  editor: "bg-[var(--border-hover)]",
  viewer: "bg-[var(--border-control)]",
} as const;
const roleBadge = (r: T.RbacRole) => (
  <Badge
    variant={r === "owner" ? "accent" : r === "admin" ? "outline" : "secondary"}
    className={cn(
      "gap-1.5",
      r === "admin" && "border-border-strong bg-surface-subtle text-foreground",
      r === "viewer" && "text-muted-foreground",
    )}
  >
    <span
      className={cn("size-1.5 shrink-0 rounded-full", ROLE_DOT[r])}
      aria-hidden
    />
    {RL[r] ?? r}
  </Badge>
);
const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;
const toggleArr = <V,>(a: V[], v: V, on: boolean) =>
  on ? (a.includes(v) ? a : [...a, v]) : a.filter((x) => x !== v);
const EXTRA_AUDIT_ACTIONS: Record<string, string> = {
  "scenario.audit": "执行场景自查",
  "scenario.evaluate": "执行路由评测",
  "benchmark.run": "运行交付基准",
  "benchmark.rerun": "复跑交付基准",
  "ledger.open": "开启核验台账",
  "ledger.record": "更新核验台账",
};
const auditLabel = (a: string) =>
  AUDIT_ACTIONS[a] ?? EXTRA_AUDIT_ACTIONS[a] ?? a;
const fullUrl = (u: string) =>
  /^https?:\/\//i.test(u)
    ? u
    : `${window.location.origin}${u.startsWith("/") ? u : `/${u}`}`;
const num = (n: number) => n.toLocaleString("en-US");
const fmtTok = (v: number) =>
  v >= 1e6
    ? `${(v / 1e6).toFixed(1).replace(/\.0$/u, "")}M`
    : v >= 1e3
      ? `${(v / 1e3).toFixed(1).replace(/\.0$/u, "")}k`
      : num(v);
const expiresIso = (p: Expiry) =>
  p === "never"
    ? undefined
    : new Date(
        Date.now() + (p === "30d" ? 30 : p === "90d" ? 90 : 365) * DAY_MS,
      ).toISOString();
const ic = (Icon: L.LucideIcon, sz = 13, cls?: string) => (
  <Icon size={sz} className={cls} aria-hidden />
);
const fld = (name: string, label: string, child: ReactNode) => (
  <Field name={name}>
    <FieldLabel>{label}</FieldLabel>
    {child}
  </Field>
);

function expirySpan(iso?: string) {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (!iso || Number.isNaN(t))
    return <span className={EXP_CLS.muted}>{iso || "永不过期"}</span>;
  const d = new Date(t).toLocaleDateString("zh-CN");
  const rem = t - Date.now();
  const tone = rem <= 0 ? "expired" : rem <= 7 * DAY_MS ? "soon" : "muted";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 tabular-nums",
        EXP_CLS[tone],
      )}
    >
      {tone !== "muted" && (
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            tone === "expired" ? "bg-err-dot" : "bg-warn-dot",
          )}
          aria-hidden
        />
      )}
      {tone === "expired"
        ? `已过期 (${d})`
        : tone === "soon"
          ? `${d} · 即将到期`
          : d}
    </span>
  );
}

function sel<V extends string>(
  o: ReadonlyArray<Opt<V>>,
  v: V,
  on: (v: V) => void,
  aria?: string,
  cls?: string,
) {
  const opts = o.map(([value, label]) => ({ value, label }));
  return (
    <SelUI.Select<V>
      items={opts}
      value={v}
      onValueChange={(x) => {
        const h = opts.find((i) => i.value === x);
        if (h) on(h.value);
      }}
    >
      <SelUI.SelectTrigger aria-label={aria} className={cls}>
        <SelUI.SelectValue />
      </SelUI.SelectTrigger>
      <SelUI.SelectContent>
        {opts.map((i) => (
          <SelUI.SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelUI.SelectItem>
        ))}
      </SelUI.SelectContent>
    </SelUI.Select>
  );
}

const rowMenu = (
  label: string,
  trash?: readonly [string, () => void],
  extra?: ReactNode,
) => (
  <div className="flex justify-end">
    <Menu.DropdownMenu>
      <Menu.DropdownMenuTrigger aria-label={label} className={REVEAL}>
        {ic(L.MoreHorizontal, 15)}
      </Menu.DropdownMenuTrigger>
      <Menu.DropdownMenuContent>
        {extra}
        {extra && trash && <Menu.DropdownMenuSeparator />}
        {trash && (
          <Menu.DropdownMenuItem destructive onSelect={trash[1]}>
            {ic(L.Trash2)}
            {trash[0]}
          </Menu.DropdownMenuItem>
        )}
      </Menu.DropdownMenuContent>
    </Menu.DropdownMenu>
  </div>
);

function DataTable(p: {
  cols: Col[];
  loading?: boolean;
  hideHeader?: boolean;
  empty?: ReactNode;
  rows: RowData[];
}) {
  if (!p.loading && p.empty) return <>{p.empty}</>;
  const list = p.loading
    ? ["r1", "r2", "r3", "r4"].map((k) =>
        tr(
          k,
          ...p.cols.map(([l]) => <Skeleton key={l} className="h-4 w-24" />),
        ),
      )
    : p.rows;
  return (
    <Tbl.Table>
      {!p.hideHeader && (
        <Tbl.TableHeader>
          <Tbl.TableRow
            className={cn(
              "bg-surface-subtle/50 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-subtle/50",
              !p.loading && "border-b border-border-subtle",
            )}
          >
            {p.cols.map(([l, hc]) => (
              <Tbl.TableHead
                key={l}
                className={cn(hc, "h-9 py-0 first:pl-5 last:pr-5")}
              >
                {l}
              </Tbl.TableHead>
            ))}
          </Tbl.TableRow>
        </Tbl.TableHeader>
      )}
      <Tbl.TableBody>
        {list.map((r) => (
          <Tbl.TableRow key={r.key} className={p.loading ? undefined : ROW_CLS}>
            {r.cells.map((node, i) => (
              <Tbl.TableCell
                key={p.cols[i][0]}
                className={cn(
                  p.loading ? undefined : p.cols[i][2],
                  "first:pl-5 last:pr-5",
                )}
              >
                {node}
              </Tbl.TableCell>
            ))}
          </Tbl.TableRow>
        ))}
      </Tbl.TableBody>
    </Tbl.Table>
  );
}

function ScopesCell({ scopes }: { scopes: T.ApiKeyScope[] }) {
  if (!scopes.length) return <Badge variant="secondary">角色全权限</Badge>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {scopes.slice(0, 3).map((s) => (
        <Badge key={s} variant="accent" className="font-mono text-[12px]">
          {s}
        </Badge>
      ))}
      {scopes.length > 3 && (
        <Hover.HoverCard openDelay={150} closeDelay={100}>
          <Hover.HoverCardTrigger asChild>
            <button
              type="button"
              aria-label={`查看全部 ${scopes.length} 项权限范围`}
              className="inline-flex cursor-pointer items-center rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 font-mono text-[12px] font-medium tabular-nums text-text-secondary outline-none transition-[transform,scale,background-color,border-color,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground active:scale-[0.97] focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)] motion-reduce:active:scale-100"
            >
              +{scopes.length - 3}
            </button>
          </Hover.HoverCardTrigger>
          <Hover.HoverCardContent align="start" className="w-[264px] p-3">
            <div className="mb-2 text-[12px] font-semibold tabular-nums text-foreground">
              已授予权限 ({scopes.length})
            </div>
            <div className="flex flex-col gap-1.5">
              {scopes.map((s) => (
                <div key={s} className="flex flex-col text-[12px]">
                  <span className="font-mono font-medium text-foreground">
                    {s}
                  </span>
                  <span className="text-muted-foreground">{SCOPE_DESC[s]}</span>
                </div>
              ))}
            </div>
          </Hover.HoverCardContent>
        </Hover.HoverCard>
      )}
    </div>
  );
}

function SubView(p: {
  allowed: boolean;
  icon: L.LucideIcon;
  title: string;
  count?: number;
  meta: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const iconNode = ic(p.icon, 16);
  if (!p.allowed) {
    return (
      <>
        <PS.PageHeader icon={iconNode} title={p.title} />
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 bg-surface px-6 py-16 text-center">
          <span className="flex size-11 items-center justify-center rounded-[12px] border border-border-subtle bg-surface-subtle text-muted-foreground shadow-[var(--shadow-pill)]">
            {ic(L.ShieldAlert, 20)}
          </span>
          <h2 className="m-0 text-[15px] font-semibold tracking-normal text-foreground">
            无权访问「{p.title}」
          </h2>
          <p className="m-0 max-w-sm text-[13px] text-muted-foreground">
            当前工作区角色缺少该模块的访问权限，请切换其他治理模块或联系工作区所有者调整角色。
          </p>
        </div>
      </>
    );
  }
  return (
    <>
      <PS.PageHeader
        icon={iconNode}
        title={p.title}
        count={p.count}
        actions={p.actions}
        meta={
          <span className="text-[12px] text-muted-foreground">{p.meta}</span>
        }
      />
      {p.children}
    </>
  );
}

const refreshBanner = (
  message: string,
  onRetry: () => void,
  className?: string,
) => (
  <div
    role="alert"
    className={cn(
      "mx-6 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-[10px] border border-warn-border/80 bg-warn-bg/75 px-3.5 py-2 text-[13px] text-warn",
      className,
    )}
  >
    <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
      {ic(L.AlertTriangle, 13, "shrink-0")}
      {message}
    </span>
    <Button
      type="button"
      size="xs"
      variant="outline"
      className="h-6 shrink-0 bg-surface px-2"
      onClick={onRetry}
    >
      重试
    </Button>
  </div>
);

const INIT = {
  busy: "" as Busy,
  modal: "" as "" | "inv" | "key" | "del",
  invEmail: "",
  invRole: "viewer" as T.InvitationRole,
  createdInv: null as {
    email: string;
    role: T.InvitationRole;
    url: string;
  } | null,
  confirm: null as ConfirmSpec | null,
  xferTarget: null as T.WorkspaceMember | null,
  xferDemote: "admin" as "admin" | "editor",
  secret: null as string | null,
  ...DEFAULT_KEY,
  copiedId: null as string | null,
  auditPage: 1,
  auditSize: 25,
  auditQ: "",
  auditTerm: "",
  auditEntry: null as T.AuditLog | null,
  auditAuth: "all" as "all" | T.AuthType,
  auditRole: "all" as "all" | T.RbacRole,
  wsName: "",
  wsDesc: "",
  delSlug: "",
};
type State = typeof INIT;
const mergeState = (
  s: State,
  p: Partial<State> | ((x: State) => Partial<State>),
): State => ({ ...s, ...(typeof p === "function" ? p(s) : p) });

function UsageRows(p: {
  loading: boolean;
  error: string;
  warning: string;
  usage: T.WorkspaceUsageSummary | undefined;
  onRetry: () => void;
}) {
  const { PageSettingRow: Row } = PS;
  if (p.loading && !p.usage) {
    return (
      <>
        {[
          ["调用与 Token 消耗", "w-48"],
          ["月度配额状态", "w-36"],
          ["类型分布", "w-56"],
        ].map(([l, w]) => (
          <Row key={l} label={l}>
            <Skeleton className={cn("h-4", w)} />
          </Row>
        ))}
      </>
    );
  }
  if (p.error) {
    return (
      <PS.PageState
        title="未能加载用量统计"
        description={p.error}
        retry={p.onRetry}
        className="py-6"
      />
    );
  }
  if (!p.usage) {
    return (
      <Row label="调用与 Token 消耗">
        <span className="text-[13px] text-muted-foreground">暂无用量记录</span>
      </Row>
    );
  }
  const u = p.usage;
  const m = new Map(u.byKind.map((e) => [e.kind, e.totalTokens]));
  const kinds: [string, number][] = [
    ["编译", m.get("compile") ?? 0],
    ["问答", m.get("qa") ?? 0],
  ];
  const sep = (t: string) => (
    <span className="text-border-strong" aria-hidden>
      {t}
    </span>
  );
  const fm = "font-mono font-medium tabular-nums";
  return (
    <>
      {p.warning &&
        refreshBanner(
          `用量统计刷新失败，当前保留上次内容（${p.warning}）`,
          p.onRetry,
          "mx-0 mt-0 mb-2 px-3",
        )}
      <Row
        label="调用与 Token 消耗"
        description="包含知识编译与智能问答产生的累计调用与 Token。"
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-foreground">
          <span className={fm}>{num(u.totalEvents)} 次调用</span>
          {sep("·")}
          <span
            className={fm}
            title={`输入 ${num(u.totalInputTokens)} / 输出 ${num(u.totalOutputTokens)}`}
          >
            {fmtTok(u.totalTokens)} tokens
          </span>
        </div>
      </Row>
      <div className="grid grid-cols-[minmax(180px,240px)_minmax(0,1fr)] items-center gap-6 border-b border-border-subtle/80 px-5 py-4 last:border-b-0">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-foreground">
            月度配额状态
          </div>
          <p className="m-0 mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
            由服务端{" "}
            <code className="rounded-[4px] border border-border-subtle bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-foreground">
              WORKSPACE_MONTHLY_TOKEN_QUOTA
            </code>{" "}
            控制，超额后将暂停编译与问答。
          </p>
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
            {u.monthlyQuotaTokens === 0 ? (
              <span className="text-text-secondary">无限制</span>
            ) : (
              <>
                <span className="font-mono tabular-nums text-foreground">
                  {fmtTok(u.totalTokens)} / {fmtTok(u.monthlyQuotaTokens)}{" "}
                  tokens
                </span>
                {u.quotaExceeded ? (
                  <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-err-border bg-err-bg px-2 py-0.5 text-[12px] font-medium text-err">
                    <span
                      className="size-1.5 rounded-full bg-err-dot"
                      aria-hidden
                    />
                    已超额
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-ok-border bg-ok-bg px-2 py-0.5 text-[12px] font-medium text-ok">
                    <span
                      className="size-1.5 rounded-full bg-ok-dot"
                      aria-hidden
                    />
                    正常
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <Row label="类型分布" description="按编译与问答分别汇总 Token 消耗。">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[13px] tabular-nums text-text-secondary">
          {kinds.map(([l, tok], i) => (
            <span key={l} className="inline-flex items-center gap-2">
              {i > 0 && sep("/")}
              <span>
                {l}{" "}
                <strong className="font-medium text-foreground">
                  {fmtTok(tok)}
                </strong>
              </span>
            </span>
          ))}
        </div>
      </Row>
    </>
  );
}

function AuditFooter(p: {
  page: number;
  size: number;
  total: number;
  loading: boolean;
  set: (patch: Partial<State>) => void;
  totalPages: number;
}) {
  const { page, size, total, loading, set, totalPages } = p;
  return (
    <div className="flex min-h-[48px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border-subtle bg-surface px-6 py-2">
      <div className="flex items-center gap-3">
        <span className={MONO_M}>
          第 {page} / {totalPages} 页 · 共 {total} 条
        </span>
        {sel(
          PAGE_OPTS,
          `${size}`,
          (v) => set({ auditSize: +v, auditPage: 1 }),
          "审计日志每页条数",
          "h-8 w-[108px] bg-surface text-[12px]",
        )}
      </div>
      {totalPages > 1 && (
        <Pg.Pagination
          aria-label="审计日志分页导航"
          page={page}
          pageCount={totalPages}
          disabled={loading}
          onPageChange={(auditPage) => set({ auditPage })}
        >
          <Pg.PaginationList>
            {({ items }) => (
              <>
                <Pg.PaginationItem>
                  <Pg.PaginationPrevious>
                    {ic(L.ChevronLeft)}上一页
                  </Pg.PaginationPrevious>
                </Pg.PaginationItem>
                {items.map((it) => (
                  <Pg.PaginationItem key={it}>
                    {typeof it === "number" ? (
                      <Pg.PaginationLink page={it} />
                    ) : (
                      <Pg.PaginationEllipsis>
                        {ic(L.Ellipsis)}
                      </Pg.PaginationEllipsis>
                    )}
                  </Pg.PaginationItem>
                ))}
                <Pg.PaginationItem>
                  <Pg.PaginationNext>
                    下一页{ic(L.ChevronRight)}
                  </Pg.PaginationNext>
                </Pg.PaginationItem>
              </>
            )}
          </Pg.PaginationList>
        </Pg.Pagination>
      )}
    </div>
  );
}

function KeyFields(p: {
  s: State;
  set: (patch: Partial<State> | ((x: State) => Partial<State>)) => void;
  canAll: boolean;
  allowed: T.ApiKeyScope[];
  memberRoles: Opt<T.RbacRole>[];
  kbs: T.KnowledgeBase[];
}) {
  const { s, set, memberRoles, kbs } = p;
  const presets = KEY_PRESETS.filter((preset) =>
    preset.scopes.every((scope) => p.allowed.includes(scope)),
  );
  const preset =
    !s.keyCustom &&
    presets.find(
      (preset) =>
        preset.role === s.keyRole &&
        preset.scopes.length === s.keyScopes.length &&
        preset.scopes.every((scope) => s.keyScopes.includes(scope)),
    );
  const available = (role: T.RbacRole) =>
    p.allowed.filter((sc) =>
      SCOPE_TO_PERMISSIONS[sc].every((perm) =>
        ROLE_PERMISSIONS[role].has(perm),
      ),
    );
  return (
    <>
      <div className="grid grid-cols-[1fr_124px] gap-3">
        {fld(
          "dialogKeyName",
          "密钥名称",
          <Input
            autoFocus
            data-autofocus=""
            value={s.keyName}
            onValueChange={(keyName) => set({ keyName })}
            placeholder="例如 客服团队的本地助手"
            required
            maxLength={120}
          />,
        )}
        {fld(
          "dialogKeyExpiry",
          "有效期",
          sel(
            EXP_OPTS,
            s.keyExpiry,
            (keyExpiry) => set({ keyExpiry }),
            "有效期",
          ),
        )}
      </div>
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-1.5 text-[13px] font-medium">使用权限</legend>
        <div className="grid grid-cols-4 gap-1.5">
          {presets.map((b) => (
            <Button
              type="button"
              size="sm"
              key={b.label}
              aria-pressed={b === preset}
              variant={preset === b ? "secondary" : "outline"}
              className="aria-pressed:border-accent-border aria-pressed:bg-accent aria-pressed:text-accent-foreground"
              onClick={() =>
                set({
                  keyRole: b.role,
                  keyScopes: [...b.scopes],
                  keyCustom: false,
                })
              }
            >
              {b.label}
            </Button>
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="aria-pressed:border-accent-border aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            aria-pressed={s.keyCustom}
            onClick={() => set({ keyCustom: true })}
          >
            自定义
          </Button>
        </div>
        {preset && (
          <div className="rounded-[10px] border border-border-subtle bg-surface-subtle/70 px-3.5 py-2.5 text-[13px] leading-5 text-text-secondary">
            <p className="mb-1 font-medium text-foreground">
              {RL[s.keyRole]}
              <span className="ml-2 font-mono text-[12px] text-muted-foreground">
                {s.keyScopes.join(" · ")}
              </span>
            </p>
            <p className="m-0">{preset.desc}</p>
            {preset.label === "同步与编译" && (
              <p className="m-0 mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
                该预设不含{" "}
                <code className="font-mono text-foreground">kb:write</code>（
                <code className="font-mono text-foreground">page:write</code>
                ）：对已有知识库执行{" "}
                <code className="font-mono text-foreground">
                  okfkb sync provision
                </code>{" "}
                /{" "}
                <code className="font-mono text-foreground">
                  kb_sync_provision
                </code>{" "}
                时，因默认{" "}
                <code className="font-mono text-foreground">
                  autoGenerateScenarios: true
                </code>{" "}
                需要{" "}
                <code className="font-mono text-foreground">page:write</code>
                ，请传{" "}
                <code className="font-mono text-foreground">
                  --no-auto-scenarios
                </code>
                （或{" "}
                <code className="font-mono text-foreground">
                  autoGenerateScenarios: false
                </code>
                ），或切换「自定义」补充{" "}
                <code className="font-mono text-foreground">kb:write</code>
                ；配置{" "}
                <code className="font-mono text-foreground">
                  autoEvalSuiteId
                </code>{" "}
                须同时具备{" "}
                <code className="font-mono text-foreground">page:write</code> 与{" "}
                <code className="font-mono text-foreground">kb:read</code>
                。如需自动新建知识库，还须保持知识库范围为「全部知识库」。
              </p>
            )}
          </div>
        )}
        {s.keyCustom && (
          <>
            <p className="m-0 rounded-[8px] border border-border bg-surface-subtle px-3 py-2 text-[12px] leading-relaxed text-text-secondary">
              <strong className="font-medium text-foreground">
                自动接入最小权限提示：
              </strong>
              调用{" "}
              <code className="font-mono text-foreground">
                kb_sync_provision
              </code>{" "}
              自动新建知识库并生成业务场景草稿，需要{" "}
              <code className="font-mono text-foreground">kb:create</code> +{" "}
              <code className="font-mono text-foreground">sync:manage</code> +{" "}
              <code className="font-mono text-foreground">compile:run</code> +{" "}
              <code className="font-mono text-foreground">page:write</code>
              （勾选 <code className="font-mono text-foreground">kb:read</code>
              、<code className="font-mono text-foreground">kb:write</code>、
              <code className="font-mono text-foreground">sync:manage</code>、
              <code className="font-mono text-foreground">kb:compile</code>
              ，并保持知识库范围为「全部知识库」）。对已有知识库调用{" "}
              <code className="font-mono text-foreground">
                kb_sync_provision
              </code>{" "}
              默认开启{" "}
              <code className="font-mono text-foreground">
                autoGenerateScenarios: true
              </code>
              （需 <code className="font-mono text-foreground">page:write</code>
              ），配置{" "}
              <code className="font-mono text-foreground">
                autoEvalSuiteId
              </code>{" "}
              须同时具备{" "}
              <code className="font-mono text-foreground">page:write</code> 与{" "}
              <code className="font-mono text-foreground">kb:read</code>
              ；若使用「同步与编译」等不含{" "}
              <code className="font-mono text-foreground">kb:write</code>{" "}
              的密钥接入已有知识库，须传{" "}
              <code className="font-mono text-foreground">
                --no-auto-scenarios
              </code>
              （或{" "}
              <code className="font-mono text-foreground">
                autoGenerateScenarios: false
              </code>
              ），或补充{" "}
              <code className="font-mono text-foreground">kb:write</code>。
            </p>
            {fld(
              "dialogKeyRole",
              "权限角色",
              sel(
                memberRoles,
                s.keyRole,
                (keyRole) =>
                  set({
                    keyRole,
                    keyScopes: s.keyScopes.filter((sc) =>
                      available(keyRole).includes(sc),
                    ),
                  }),
                "权限角色",
              ),
            )}
            <div className="grid max-h-56 grid-cols-2 gap-1 overflow-auto">
              {available(s.keyRole).map((sc) => (
                <label
                  key={sc}
                  className="flex cursor-pointer items-start gap-2 rounded-[7px] px-1.5 py-2 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={s.keyScopes.includes(sc)}
                    onCheckedChange={(c) =>
                      set((x) => ({
                        keyScopes: toggleArr(x.keyScopes, sc, Boolean(c)),
                      }))
                    }
                  />
                  <span className="min-w-0 text-[12px]">
                    <span className="block font-mono font-medium text-foreground">
                      {sc}
                    </span>
                    <span className="text-muted-foreground">
                      {SCOPE_DESC[sc]}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            {!s.keyScopes.length && (
              <p className="text-[12px] text-warn">请至少选择一项可用权限。</p>
            )}
          </>
        )}
      </fieldset>
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="mb-1.5 text-[13px] font-medium">知识库范围</legend>
        {p.canAll && (
          <SC.SegmentedControl
            aria-label="知识库范围"
            className="self-start"
            value={s.keyLimited ? "selected" : "all"}
            onValueChange={(v) => set({ keyLimited: v === "selected" })}
          >
            <SC.SegmentedControlItem value="selected" className="h-8 px-3">
              指定知识库
            </SC.SegmentedControlItem>
            <SC.SegmentedControlItem value="all" className="h-8 px-3">
              全部知识库
            </SC.SegmentedControlItem>
          </SC.SegmentedControl>
        )}
        {s.keyLimited ? (
          <>
            <div className="max-h-40 overflow-y-auto rounded-[10px] border border-border-subtle bg-surface-subtle/40 p-1">
              {kbs.map((k) => (
                <label
                  key={k.id}
                  className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-[13px] transition-[background-color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover"
                >
                  <Checkbox
                    checked={s.keyKbIds.includes(k.id)}
                    onCheckedChange={(c) =>
                      set((x) => ({
                        keyKbIds: toggleArr(x.keyKbIds, k.id, Boolean(c)),
                      }))
                    }
                  />
                  <span className="min-w-0 wrap-anywhere">{k.name}</span>
                </label>
              ))}
            </div>
            <p className="text-[12px] tabular-nums text-muted-foreground">
              {s.keyKbIds.length
                ? `已选 ${s.keyKbIds.length} 个知识库`
                : "请至少选择一个知识库。"}
            </p>
          </>
        ) : (
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            可访问本工作区内现有和将来新增的知识库。
          </p>
        )}
      </fieldset>
    </>
  );
}

export function ProjectGovernanceView({
  config,
  workspace,
  kbs,
  activeView,
  sourceKb,
  onOpenKbIntegrations,
  onWorkspaceUpdated,
  onWorkspaceDeleted,
  onNotify,
}: ProjectGovernanceViewProps) {
  const queryClient = useQueryClient();
  const configRef = useRef(config);
  configRef.current = config;
  const { user, refreshAuth, principal } = useAuth();
  const { role: wsRole, hasPermission } = usePermissions(workspace?.id);
  const wsId = workspace?.id ?? "";
  const apiScope = api.getApiConnectionScope(config);
  const currentScope = `${apiScope}:${wsId}`;
  const currentScopeRef = useRef(currentScope);
  currentScopeRef.current = currentScope;
  const govLock = useSyncExternalStore(
    subscribeWorkspaceGovLock,
    () => (wsId ? getWorkspaceGovLock(config, wsId) : null),
    () => null,
  );
  const callerW = ROLE_WEIGHT[wsRole ?? "viewer"];
  const can = {
    mem: hasPermission("member:manage"),
    key: hasPermission("apikey:manage"),
    audit: hasPermission("audit:read"),
    upd: hasPermission("workspace:update"),
    del: hasPermission("workspace:delete"),
    xfer: hasPermission("workspace:transfer"),
    kbRead: hasPermission("kb:read"),
  };
  const effectiveCanManageMembers = can.mem && govLock === null;
  const effectiveCanUpd = can.upd && govLock === null;
  const effectiveCanDel = can.del && govLock === null;
  const membersUnverified = can.mem && govLock === "manage_revoked";
  const keysUnverified = can.key && govLock === "manage_revoked";
  const auditUnverified = can.audit && govLock === "manage_revoked";
  const canSettings = can.upd || can.del;
  const settingsUnverified = canSettings && govLock === "manage_revoked";
  const memberRoles = useMemo(
    () => ROLE_OPTS.filter(([r]) => ROLE_WEIGHT[r] <= callerW),
    [callerW],
  );
  const inviteRoles = useMemo(
    () => INV_OPTS.filter(([r]) => ROLE_WEIGHT[r] <= callerW),
    [callerW],
  );
  const [s, set] = useReducer(mergeState, {
    ...INIT,
    wsName: workspace?.name ?? "",
    wsDesc: workspace?.description ?? "",
  });

  useEffect(() => {
    set({
      wsName: workspace?.name ?? "",
      wsDesc: workspace?.description ?? "",
      createdInv: null,
      secret: null,
    });
  }, [workspace?.id, workspace?.name, workspace?.description]);

  const membersEnabled =
    Boolean(workspace) &&
    activeView === "members" &&
    can.mem &&
    govLock !== "access_revoked";
  const invitationsEnabled =
    Boolean(workspace) && activeView === "members" && effectiveCanManageMembers;
  const keysEnabled =
    Boolean(workspace) &&
    activeView === "api-keys" &&
    can.key &&
    govLock === null;
  const auditEnabled =
    Boolean(workspace) &&
    activeView === "audit" &&
    can.audit &&
    govLock === null;
  const usageEnabled =
    Boolean(workspace) &&
    activeView === "settings" &&
    canSettings &&
    can.kbRead &&
    govLock !== "access_revoked";

  const auditParams = useMemo(
    () => ({
      page: s.auditPage,
      pageSize: s.auditSize,
      q: s.auditTerm || undefined,
      authType: s.auditAuth === "all" ? undefined : s.auditAuth,
      role: s.auditRole === "all" ? undefined : s.auditRole,
    }),
    [s.auditPage, s.auditSize, s.auditTerm, s.auditAuth, s.auditRole],
  );

  const membersQuery = useQuery({
    ...workspaceMembersQuery(config, wsId),
    enabled: membersEnabled,
  });
  const invitationsQuery = useQuery({
    ...workspaceInvitationsQuery(config, wsId),
    enabled: invitationsEnabled,
  });
  const apiKeysQuery = useQuery({
    ...workspaceApiKeysQuery(config, wsId),
    enabled: keysEnabled,
  });
  const auditLogsQuery = useQuery({
    ...workspaceAuditLogsQuery(config, wsId, auditParams),
    enabled: auditEnabled,
  });
  const usageQuery = useQuery({
    ...workspaceUsageQuery(config, wsId, 30),
    enabled: usageEnabled,
  });

  const membersTerminal =
    membersEnabled &&
    membersQuery.isError &&
    isTerminalAccessError(membersQuery.error);
  const invitesTerminal =
    invitationsEnabled &&
    invitationsQuery.isError &&
    isTerminalAccessError(invitationsQuery.error);
  const membersBlocked = membersTerminal || invitesTerminal;
  const keysTerminal =
    keysEnabled &&
    apiKeysQuery.isError &&
    isTerminalAccessError(apiKeysQuery.error);
  const auditTerminal =
    auditEnabled &&
    auditLogsQuery.isError &&
    isTerminalAccessError(auditLogsQuery.error);
  const usageTerminal =
    usageEnabled &&
    usageQuery.isError &&
    isTerminalAccessError(usageQuery.error);

  const membersData =
    membersTerminal || govLock === "access_revoked"
      ? undefined
      : membersQuery.data;
  const invitesData =
    invitesTerminal || !effectiveCanManageMembers
      ? undefined
      : invitationsQuery.data;
  const members = membersData?.members ?? [];
  const invites = useMemo(
    () => (invitesData ?? []).filter((i) => !i.acceptedAt && !i.revokedAt),
    [invitesData],
  );
  const keysData =
    keysTerminal || govLock !== null ? undefined : apiKeysQuery.data;
  const apiKeys = keysData ?? [];
  const auditData =
    auditTerminal || govLock !== null ? undefined : auditLogsQuery.data;
  const auditLogs = auditData?.logs ?? [];
  const auditMeta = auditData?.pagination ?? null;
  const usageData =
    usageTerminal || govLock === "access_revoked" ? undefined : usageQuery.data;

  const membersSettledTerminal =
    (membersTerminal && !membersQuery.isFetching) ||
    (invitesTerminal && !invitationsQuery.isFetching);
  const membersFetching =
    membersQuery.isFetching ||
    (invitationsEnabled && invitationsQuery.isFetching);
  const membersInitialLoading =
    membersEnabled &&
    !membersSettledTerminal &&
    (((membersQuery.isPending || membersQuery.isFetching) &&
      membersData === undefined) ||
      (invitationsEnabled &&
        (invitationsQuery.isPending ||
          (invitesTerminal && invitationsQuery.isFetching)) &&
        invitesData === undefined));
  const membersInitialError =
    membersSettledTerminal ||
    (membersEnabled &&
      !membersQuery.isFetching &&
      membersQuery.isError &&
      membersData === undefined);
  const membersErrorMsg =
    membersTerminal && !membersQuery.isFetching
      ? errMsg(membersQuery.error, "加载工作区成员失败")
      : invitesTerminal && !invitationsQuery.isFetching
        ? errMsg(invitationsQuery.error, "加载工作区邀请失败")
        : errMsg(membersQuery.error, "加载工作区成员失败");
  const membersRefreshWarning =
    membersEnabled && !membersBlocked && membersData !== undefined
      ? !membersQuery.isFetching && membersQuery.isError
        ? `成员列表刷新失败，当前保留上次内容（${errMsg(membersQuery.error, "加载工作区成员失败")}）`
        : invitationsEnabled &&
            !invitationsQuery.isFetching &&
            invitationsQuery.isError
          ? invitesData !== undefined
            ? `邀请列表刷新失败，当前保留上次内容（${errMsg(invitationsQuery.error, "加载工作区邀请失败")}）`
            : `待接受邀请加载失败（${errMsg(invitationsQuery.error, "加载工作区邀请失败")}）`
          : ""
      : "";

  const keysSettledTerminal = keysTerminal && !apiKeysQuery.isFetching;
  const keysInitialLoading =
    keysEnabled &&
    !keysSettledTerminal &&
    (apiKeysQuery.isPending || apiKeysQuery.isFetching) &&
    keysData === undefined;
  const keysInitialError =
    keysSettledTerminal ||
    (keysEnabled &&
      !apiKeysQuery.isFetching &&
      apiKeysQuery.isError &&
      keysData === undefined);
  const keysErrorMsg = errMsg(apiKeysQuery.error, "加载 API 密钥失败");
  const keysRefreshWarning =
    keysEnabled &&
    !keysTerminal &&
    !apiKeysQuery.isFetching &&
    apiKeysQuery.isError &&
    keysData !== undefined
      ? `API 密钥列表刷新失败，当前保留上次内容（${keysErrorMsg}）`
      : "";

  const auditSettledTerminal = auditTerminal && !auditLogsQuery.isFetching;
  const auditInitialLoading =
    auditEnabled &&
    !auditSettledTerminal &&
    (auditLogsQuery.isPending || auditLogsQuery.isFetching) &&
    auditData === undefined;
  const auditInitialError =
    auditEnabled &&
    !auditSettledTerminal &&
    !auditLogsQuery.isFetching &&
    auditLogsQuery.isError &&
    auditData === undefined;
  const auditErrorMsg = errMsg(auditLogsQuery.error, "加载审计日志失败");
  const auditRefreshWarning =
    auditEnabled &&
    !auditTerminal &&
    !auditLogsQuery.isFetching &&
    auditLogsQuery.isError &&
    auditData !== undefined
      ? `审计日志刷新失败，当前保留上次内容（${auditErrorMsg}）`
      : "";

  const usageSettledTerminal = usageTerminal && !usageQuery.isFetching;
  const usageInitialLoading =
    usageEnabled &&
    !usageSettledTerminal &&
    (usageQuery.isPending || usageQuery.isFetching) &&
    usageData === undefined;
  const usageErrorMsg =
    usageSettledTerminal ||
    (usageEnabled &&
      !usageQuery.isFetching &&
      usageQuery.isError &&
      usageData === undefined)
      ? errMsg(usageQuery.error, "加载用量统计失败")
      : "";
  const usageRefreshWarning =
    usageEnabled &&
    !usageTerminal &&
    !usageQuery.isFetching &&
    usageQuery.isError &&
    usageData !== undefined
      ? errMsg(usageQuery.error, "加载用量统计失败")
      : "";

  const lastPurgedMembersRef = useRef("");
  const lastPurgedInvitesRef = useRef("");
  const lastPurgedKeysRef = useRef("");
  const lastPurgedAuditRef = useRef("");
  const lastPurgedUsageRef = useRef("");
  const lastAuditEntryRef = useRef<T.AuditLog | null>(null);
  const lastModalKindRef = useRef<"inv" | "key">("inv");

  const membersPurgeSig =
    membersTerminal && !membersQuery.isFetching
      ? `${apiScope}:${wsId}:${membersQuery.errorUpdatedAt}:${membersQuery.errorUpdateCount}`
      : "";
  const invitesPurgeSig =
    invitesTerminal && !invitationsQuery.isFetching
      ? `${apiScope}:${wsId}:${invitationsQuery.errorUpdatedAt}:${invitationsQuery.errorUpdateCount}`
      : "";
  const keysPurgeSig =
    keysTerminal && !apiKeysQuery.isFetching
      ? `${apiScope}:${wsId}:${apiKeysQuery.errorUpdatedAt}:${apiKeysQuery.errorUpdateCount}`
      : "";
  const auditPurgeSig =
    auditTerminal && !auditLogsQuery.isFetching
      ? `${apiScope}:${wsId}:${auditLogsQuery.errorUpdatedAt}:${auditLogsQuery.errorUpdateCount}`
      : "";
  const usagePurgeSig =
    usageTerminal && !usageQuery.isFetching
      ? `${apiScope}:${wsId}:${usageQuery.errorUpdatedAt}:${usageQuery.errorUpdateCount}`
      : "";

  useEffect(() => {
    if (!membersPurgeSig) {
      lastPurgedMembersRef.current = "";
      return;
    }
    if (membersPurgeSig === lastPurgedMembersRef.current) return;
    lastPurgedMembersRef.current = membersPurgeSig;
    purgeQueryFamily(queryClient, qk.workspaceMembers(config, wsId));
    set((x) => ({
      xferTarget: null,
      createdInv: null,
      modal: x.modal === "inv" ? "" : x.modal,
      confirm:
        x.confirm?.kind === "member" || x.confirm?.kind === "invite"
          ? null
          : x.confirm,
    }));
  }, [membersPurgeSig, queryClient, config, wsId]);

  useEffect(() => {
    if (!invitesPurgeSig) {
      lastPurgedInvitesRef.current = "";
      return;
    }
    if (invitesPurgeSig === lastPurgedInvitesRef.current) return;
    lastPurgedInvitesRef.current = invitesPurgeSig;
    purgeQueryFamily(queryClient, qk.workspaceInvitations(config, wsId));
    set((x) => ({
      xferTarget: null,
      createdInv: null,
      modal: x.modal === "inv" ? "" : x.modal,
      confirm:
        x.confirm?.kind === "member" || x.confirm?.kind === "invite"
          ? null
          : x.confirm,
    }));
  }, [invitesPurgeSig, queryClient, config, wsId]);

  useEffect(() => {
    if (!keysPurgeSig) {
      lastPurgedKeysRef.current = "";
      return;
    }
    if (keysPurgeSig === lastPurgedKeysRef.current) return;
    lastPurgedKeysRef.current = keysPurgeSig;
    purgeQueryFamily(queryClient, qk.workspaceApiKeys(config, wsId));
    set((x) => ({
      secret: null,
      modal: x.modal === "key" ? "" : x.modal,
      confirm: x.confirm?.kind === "key" ? null : x.confirm,
    }));
  }, [keysPurgeSig, queryClient, config, wsId]);

  useEffect(() => {
    if (!auditPurgeSig) {
      lastPurgedAuditRef.current = "";
      return;
    }
    if (auditPurgeSig === lastPurgedAuditRef.current) return;
    lastPurgedAuditRef.current = auditPurgeSig;
    purgeQueryFamily(queryClient, qk.workspaceAuditLogs(config, wsId));
    set({ auditEntry: null });
  }, [auditPurgeSig, queryClient, config, wsId]);

  useEffect(() => {
    if (!usagePurgeSig) {
      lastPurgedUsageRef.current = "";
      return;
    }
    if (usagePurgeSig === lastPurgedUsageRef.current) return;
    lastPurgedUsageRef.current = usagePurgeSig;
    purgeQueryFamily(queryClient, qk.workspaceUsage(config, wsId, 30));
  }, [usagePurgeSig, queryClient, config, wsId]);

  const refetchMembersTab = useCallback(() => {
    if (!membersEnabled) return;
    void membersQuery.refetch();
    if (invitationsEnabled) void invitationsQuery.refetch();
  }, [membersEnabled, invitationsEnabled, membersQuery, invitationsQuery]);

  const run = useCallback(
    (fn: (authEpoch: number) => Promise<unknown>, fb: string, busy?: Busy) => {
      const authEpoch = api.getAuthSessionEpoch();
      if (busy) set({ busy });
      return fn(authEpoch)
        .catch((e: unknown) => {
          if (api.getAuthSessionEpoch() === authEpoch)
            onNotify(errMsg(e, fb), "error");
        })
        .finally(() => {
          if (busy) set({ busy: "" });
        });
    },
    [onNotify],
  );

  useEffect(() => {
    if (s.auditQ.trim() === s.auditTerm) return;
    const t = window.setTimeout(
      () => set({ auditTerm: s.auditQ.trim(), auditPage: 1 }),
      230,
    );
    return () => window.clearTimeout(t);
  }, [s.auditQ, s.auditTerm]);
  const hasFilter =
    Boolean(s.auditQ.trim()) || s.auditAuth !== "all" || s.auditRole !== "all";
  const resetFilter = () =>
    set({
      auditQ: "",
      auditTerm: "",
      auditPage: 1,
      auditAuth: "all",
      auditRole: "all",
    });
  const copy = async (id: string, val: string) => {
    const copied = await navigator.clipboard.writeText(val).then(
      () => true,
      () => false,
    );
    if (!copied) return onNotify("无法复制，请手动选择内容。", "error");
    set({ copiedId: id });
    onNotify("已复制到剪贴板", "success");
    window.setTimeout(
      () => set((x) => (x.copiedId === id ? { copiedId: null } : {})),
      1800,
    );
  };
  const invalidateAfter = (
    id: string,
    ...keys: readonly (readonly unknown[])[]
  ) =>
    Promise.all([
      ...keys.map((key) => invalidateQueryFamily(queryClient, key)),
      invalidateQueryFamily(queryClient, qk.workspaceAuditLogs(config, id)),
    ]);
  const ask = (
    kind: ConfirmSpec["kind"],
    title: string,
    desc: string,
    label: string,
    agent: string,
    fn: (id: string) => Promise<unknown>,
    keys: (id: string) => readonly (readonly unknown[])[],
    okMsg: string,
    fb: string,
  ) =>
    set({
      confirm: {
        kind,
        title,
        desc,
        label,
        agent,
        run: () =>
          run(async (authEpoch) => {
            if (!workspace) return;
            await fn(workspace.id);
            if (api.getAuthSessionEpoch() !== authEpoch) return;
            await invalidateAfter(workspace.id, ...keys(workspace.id));
            if (api.getAuthSessionEpoch() !== authEpoch) return;
            onNotify(okMsg, "info");
          }, fb),
      },
    });
  const sub = (
    e: FormEvent,
    ok: unknown,
    key: Busy,
    fn: (id: string, authEpoch: number) => Promise<void>,
    fb: string,
  ) => {
    e.preventDefault();
    if (workspace && ok)
      void run((authEpoch) => fn(workspace.id, authEpoch), fb, key);
  };

  const isSameRefreshOutcome = (
    me: T.AuthMeResponse | null,
    startConnScope: string,
    beforeRefreshEpoch: number,
    initiatingUserId: string | undefined,
  ) => {
    const afterRefreshEpoch = api.getAuthSessionEpoch();
    if (api.getApiConnectionScope(configRef.current) !== startConnScope)
      return false;
    if (afterRefreshEpoch > beforeRefreshEpoch + 1) return false;
    if (me === null) return afterRefreshEpoch === beforeRefreshEpoch;
    return !initiatingUserId || me.user?.id === initiatingUserId;
  };
  const losesMemberManage = (nextRole?: T.RbacRole) =>
    principal?.systemRole !== "platform_admin" &&
    nextRole !== "owner" &&
    nextRole !== "admin";
  const lockGovernanceAccess = (
    targetWsId: string,
    targetScope: string,
    lock: WorkspaceGovLock,
  ) => {
    purgeWorkspacePrivilegedCaches(
      queryClient,
      config,
      targetWsId,
      lock === "access_revoked",
    );
    setWorkspaceGovLock(config, targetWsId, lock);
    if (currentScopeRef.current !== targetScope) return;
    set({
      xferTarget: null,
      createdInv: null,
      secret: null,
      auditEntry: null,
      modal: "",
      confirm: null,
    });
  };
  const applyGovernanceRefreshOutcome = (
    me: T.AuthMeResponse | null,
    targetWsId: string,
    targetScope: string,
    beforeRefreshEpoch: number,
    fallbackLock: WorkspaceGovLock,
  ) => {
    if (me === null) {
      if (getWorkspaceGovLock(config, targetWsId) !== fallbackLock) {
        lockGovernanceAccess(targetWsId, targetScope, fallbackLock);
      }
      return {
        stillCanManageMembers: false,
        stillCanReadWorkspace: fallbackLock !== "access_revoked",
      };
    }
    const wsPerms =
      me.workspaces?.find((w) => w.id === targetWsId)?.permissions ?? [];
    const stillCanManageMembers = wsPerms.includes("member:manage");
    const stillCanReadWorkspace =
      wsPerms.includes("workspace:read") || stillCanManageMembers;
    if (stillCanManageMembers) {
      setWorkspaceGovLock(config, targetWsId, null);
      return { stillCanManageMembers: true, stillCanReadWorkspace: true };
    }
    if (api.getAuthSessionEpoch() === beforeRefreshEpoch) {
      const nextLock: WorkspaceGovLock = stillCanReadWorkspace
        ? "manage_revoked"
        : "access_revoked";
      if (getWorkspaceGovLock(config, targetWsId) !== nextLock) {
        lockGovernanceAccess(targetWsId, targetScope, nextLock);
      }
    }
    return { stillCanManageMembers: false, stillCanReadWorkspace };
  };
  const retryVerifyGovernanceAccess = async () => {
    if (!workspace) return;
    const targetWsId = workspace.id;
    const startConnScope = api.getApiConnectionScope(config);
    const targetScope = `${startConnScope}:${targetWsId}`;
    const beforeRefreshEpoch = api.getAuthSessionEpoch();
    const initiatingUserId = user?.id;
    const fallbackLock =
      getWorkspaceGovLock(config, targetWsId) ?? "manage_revoked";
    const me = await refreshAuth();
    if (
      !isSameRefreshOutcome(
        me,
        startConnScope,
        beforeRefreshEpoch,
        initiatingUserId,
      )
    )
      return;
    applyGovernanceRefreshOutcome(
      me,
      targetWsId,
      targetScope,
      beforeRefreshEpoch,
      fallbackLock,
    );
  };
  const afterMemberMutation = async (
    targetWsId: string,
    member: T.WorkspaceMember,
    authEpoch: number,
    startConnScope: string,
    initiatingUserId: string | undefined,
    okMsg: string,
    tone: "info" | "success",
    nextRole?: T.RbacRole,
    isRemove = false,
  ) => {
    if (
      api.getAuthSessionEpoch() !== authEpoch ||
      api.getApiConnectionScope(configRef.current) !== startConnScope
    )
      return;
    const isSelf = Boolean(
      initiatingUserId && member.userId === initiatingUserId,
    );
    if (!isSelf) {
      await invalidateAfter(
        targetWsId,
        qk.workspaceMembers(config, targetWsId),
      );
      if (
        api.getApiConnectionScope(configRef.current) !== startConnScope ||
        api.getAuthSessionEpoch() !== authEpoch
      )
        return;
      onNotify(okMsg, tone);
      return;
    }
    const targetScope = `${startConnScope}:${targetWsId}`;
    const isSelfRemoval = isRemove;
    if (isSelfRemoval) {
      lockGovernanceAccess(targetWsId, targetScope, "access_revoked");
    } else if (losesMemberManage(nextRole)) {
      lockGovernanceAccess(targetWsId, targetScope, "manage_revoked");
    }
    const fallbackLock: WorkspaceGovLock = isSelfRemoval
      ? "access_revoked"
      : "manage_revoked";
    const beforeRefreshEpoch = api.getAuthSessionEpoch();
    const me = await refreshAuth();
    if (
      !isSameRefreshOutcome(
        me,
        startConnScope,
        beforeRefreshEpoch,
        initiatingUserId,
      )
    )
      return;
    const { stillCanManageMembers, stillCanReadWorkspace } =
      applyGovernanceRefreshOutcome(
        me,
        targetWsId,
        targetScope,
        beforeRefreshEpoch,
        fallbackLock,
      );
    if (api.getAuthSessionEpoch() === beforeRefreshEpoch) {
      if (stillCanManageMembers) {
        await invalidateAfter(
          targetWsId,
          qk.workspaceMembers(config, targetWsId),
          qk.workspaceInvitations(config, targetWsId),
        );
      } else if (stillCanReadWorkspace) {
        await invalidateQueryFamily(
          queryClient,
          qk.workspaceMembers(config, targetWsId),
        );
      }
      if (
        api.getApiConnectionScope(configRef.current) !== startConnScope ||
        api.getAuthSessionEpoch() !== beforeRefreshEpoch
      )
        return;
    }
    onNotify(okMsg, tone);
  };
  const onRoleChange = (m: T.WorkspaceMember, r: T.RbacRole) =>
    workspace &&
    m.role !== r &&
    void run(async (authEpoch) => {
      const targetWsId = workspace.id;
      const startConnScope = api.getApiConnectionScope(config);
      const initiatingUserId = user?.id;
      await api.updateWorkspaceMemberRole(config, targetWsId, m.id, r);
      await afterMemberMutation(
        targetWsId,
        m,
        authEpoch,
        startConnScope,
        initiatingUserId,
        `已将 ${m.email} 角色调整为 ${RL[r] ?? r}`,
        "success",
        r,
      );
    }, "更新角色失败");
  const askRemove = (m: T.WorkspaceMember) =>
    set({
      confirm: {
        kind: "member",
        title: `移除成员「${m.email}」？`,
        desc: "该成员将失去当前工作区的访问权限（系统自动保护最后一位所有者不被误删）。",
        label: "确认移除",
        agent: `从工作区中移除成员 ${m.email}`,
        run: () =>
          run(async (authEpoch) => {
            if (!workspace) return;
            const targetWsId = workspace.id;
            const startConnScope = api.getApiConnectionScope(config);
            const initiatingUserId = user?.id;
            await api.removeWorkspaceMember(config, targetWsId, m.id);
            await afterMemberMutation(
              targetWsId,
              m,
              authEpoch,
              startConnScope,
              initiatingUserId,
              `已移除成员 ${m.email}`,
              "info",
              undefined,
              true,
            );
          }, "移除成员失败"),
      },
    });
  const askRevokeInv = (it: T.WorkspaceInvitation) =>
    ask(
      "invite",
      `撤销对「${it.email}」的邀请？`,
      "撤销后原有邀请链接将立即失效，对方无法再通过该链接加入工作区。",
      "确认撤销",
      `撤销发送给 ${it.email} 的工作区邀请`,
      (id) => api.revokeInvitation(config, id, it.id),
      (id) => [qk.workspaceInvitations(config, id)],
      `已撤销 ${it.email} 的邀请`,
      "撤销邀请失败",
    );
  const askRevokeKey = (k: T.ApiKey) =>
    ask(
      "key",
      `吊销 API 密钥「${k.name}」？`,
      `吊销后使用 ${k.prefix}... 的客户端将立即失去 REST 与 MCP 访问权限。`,
      "确认吊销",
      `永久吊销 API 密钥 ${k.name}`,
      (id) => api.deleteApiKey(config, id, k.id),
      (id) => [qk.workspaceApiKeys(config, id)],
      `已吊销 API 密钥「${k.name}」`,
      "吊销 API 密钥失败",
    );
  const onCreateInv = (e: FormEvent) =>
    sub(
      e,
      s.invEmail.trim(),
      "inv",
      async (id, authEpoch) => {
        const r = await api.createInvitation(config, id, {
          email: s.invEmail.trim(),
          role: s.invRole,
        });
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        set({
          modal: "",
          invEmail: "",
          invRole: "viewer",
          createdInv: {
            email: r.invitation.email,
            role: r.invitation.role,
            url: fullUrl(r.inviteUrl),
          },
        });
        await invalidateAfter(id, qk.workspaceInvitations(config, id));
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        onNotify(`已生成成员邀请链接（${r.invitation.email}）`, "success");
      },
      "创建成员邀请失败",
    );
  const grantable = API_KEY_SCOPES.filter((sc) =>
    SCOPE_TO_PERMISSIONS[sc].every(hasPermission),
  );
  const validKey =
    !!s.keyName.trim() &&
    !!s.keyScopes.length &&
    s.keyScopes.every((sc) => grantable.includes(sc)) &&
    (!s.keyLimited || s.keyKbIds.length > 0);
  const onCreateKey = (e: FormEvent) =>
    sub(
      e,
      validKey && s.busy !== "key",
      "key",
      async (id, authEpoch) => {
        const r = await api.createApiKey(config, id, {
          name: s.keyName.trim(),
          role: s.keyRole,
          scopes: s.keyScopes,
          allowedKbIds: s.keyLimited ? s.keyKbIds : undefined,
          expiresAt: expiresIso(s.keyExpiry),
        });
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        set({
          secret: r.secretKey,
          ...DEFAULT_KEY,
          modal: "",
        });
        await invalidateAfter(id, qk.workspaceApiKeys(config, id));
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        onNotify(`已创建 API 密钥「${r.apiKey.name}」`, "success");
      },
      "创建 API 密钥失败",
    );
  const isDirty =
    Boolean(workspace) &&
    (s.wsName.trim() !== (workspace?.name ?? "").trim() ||
      s.wsDesc.trim() !== (workspace?.description ?? "").trim());
  useUnsavedChanges(
    activeView === "settings" && effectiveCanUpd && isDirty
      ? "工作区设置"
      : null,
  );
  const onSaveWs = (e: FormEvent) =>
    sub(
      e,
      s.wsName.trim() && isDirty && effectiveCanUpd,
      "save",
      async (id, authEpoch) => {
        await api.updateWorkspace(config, id, {
          name: s.wsName.trim(),
          description: s.wsDesc.trim() || undefined,
        });
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        await refreshAuth();
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        await invalidateAfter(
          id,
          qk.workspaceMembers(config, id),
          ...(onWorkspaceUpdated
            ? []
            : [qk.workspaces(config), qk.workspaceOverview(config, id)]),
        );
        if (api.getAuthSessionEpoch() !== authEpoch) return;
        if (onWorkspaceUpdated) {
          await onWorkspaceUpdated();
          if (api.getAuthSessionEpoch() !== authEpoch) return;
        }
        onNotify("工作区信息已更新", "success");
      },
      "更新工作区信息失败",
    );
  const onTransfer = () => {
    const t = s.xferTarget;
    if (!workspace || !t) return;
    const demoteSelfTo = s.xferDemote;
    void run(
      async (authEpoch) => {
        const targetWsId = workspace.id;
        const startConnScope = api.getApiConnectionScope(config);
        const targetScope = `${startConnScope}:${targetWsId}`;
        const initiatingUserId = user?.id;
        await api.transferWorkspaceOwnership(config, targetWsId, {
          targetMemberId: t.id,
          demoteSelfTo,
        });
        if (
          api.getAuthSessionEpoch() !== authEpoch ||
          api.getApiConnectionScope(configRef.current) !== startConnScope
        )
          return;
        if (losesMemberManage(demoteSelfTo)) {
          lockGovernanceAccess(targetWsId, targetScope, "manage_revoked");
        } else if (currentScopeRef.current === targetScope) {
          set({ xferTarget: null });
        }
        const beforeRefreshEpoch = api.getAuthSessionEpoch();
        const me = await refreshAuth();
        if (
          !isSameRefreshOutcome(
            me,
            startConnScope,
            beforeRefreshEpoch,
            initiatingUserId,
          )
        )
          return;
        const { stillCanManageMembers, stillCanReadWorkspace } =
          applyGovernanceRefreshOutcome(
            me,
            targetWsId,
            targetScope,
            beforeRefreshEpoch,
            "manage_revoked",
          );
        if (api.getAuthSessionEpoch() === beforeRefreshEpoch) {
          if (stillCanManageMembers) {
            await invalidateAfter(
              targetWsId,
              qk.workspaceMembers(config, targetWsId),
              qk.workspaces(config),
              qk.workspaceInvitations(config, targetWsId),
            );
          } else if (stillCanReadWorkspace) {
            await Promise.all([
              invalidateQueryFamily(
                queryClient,
                qk.workspaceMembers(config, targetWsId),
              ),
              invalidateQueryFamily(queryClient, qk.workspaces(config)),
            ]);
          }
          if (
            api.getApiConnectionScope(configRef.current) !== startConnScope ||
            api.getAuthSessionEpoch() !== beforeRefreshEpoch
          )
            return;
        }
        onNotify(`已将工作区所有权转让给 ${t.email}`, "success");
      },
      "转让所有权失败",
      "xfer",
    );
  };
  const onDeleteWs = () =>
    workspace &&
    effectiveCanDel &&
    void run(
      async (authEpoch) => {
        const targetWsId = workspace.id;
        const targetWsName = workspace.name;
        const startConnScope = api.getApiConnectionScope(config);
        const initiatingUserId = user?.id;
        await api.deleteWorkspace(config, targetWsId);
        if (
          api.getAuthSessionEpoch() !== authEpoch ||
          api.getApiConnectionScope(configRef.current) !== startConnScope
        )
          return;
        set({ modal: "", delSlug: "" });
        const beforeRefreshEpoch = api.getAuthSessionEpoch();
        const me = await refreshAuth();
        if (
          !isSameRefreshOutcome(
            me,
            startConnScope,
            beforeRefreshEpoch,
            initiatingUserId,
          )
        )
          return;
        await onWorkspaceDeleted?.();
        if (
          api.getApiConnectionScope(configRef.current) !== startConnScope ||
          api.getAuthSessionEpoch() > beforeRefreshEpoch + 1
        )
          return;
        if (api.getAuthSessionEpoch() === beforeRefreshEpoch) {
          await Promise.all([
            invalidateQueryFamily(queryClient, qk.workspaces(config)),
            invalidateQueryFamily(
              queryClient,
              qk.workspaceMembers(config, targetWsId),
            ),
            invalidateQueryFamily(
              queryClient,
              qk.workspaceOverview(config, targetWsId),
            ),
          ]);
          if (
            api.getApiConnectionScope(configRef.current) !== startConnScope ||
            api.getAuthSessionEpoch() !== beforeRefreshEpoch
          )
            return;
        }
        onNotify(`已永久删除工作区「${targetWsName}」`, "info");
      },
      "删除工作区失败",
      "del",
    );

  const wsTitle = workspace?.name ?? "默认工作区";
  const totalPages = Math.max(1, auditMeta?.totalPages ?? 1);
  const rfBtn = (on: boolean, click: () => void) => (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="刷新"
      title="刷新"
      disabled={on}
      onClick={click}
    >
      {ic(L.RefreshCw, 14, on ? "animate-spin" : "")}
    </Button>
  );
  const banner = (
    id: string,
    tone: "ok" | "accent",
    lead: string,
    code: string,
    copyTxt: string,
    closeAria: string,
    onClose: () => void,
  ) => (
    <div
      data-agent-hidden
      className={cn(
        "mx-6 mt-4 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-[10px] border px-4 py-3 text-[13px]",
        tone === "ok"
          ? "border-ok-border bg-ok-bg/85 text-ok"
          : "border-accent-border bg-accent/80 text-accent-foreground",
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5 break-all">
        <span className="mt-0.5 shrink-0">
          {ic(tone === "ok" ? L.KeyRound : L.Link2, 14)}
        </span>
        <div className="min-w-0 flex-1">
          <strong className="font-semibold">{lead}</strong>{" "}
          <code
            className={cn(
              "rounded-[6px] border bg-surface px-2 py-0.5 font-mono text-[12px] text-foreground shadow-[0_1px_1px_rgba(15,23,42,0.03)]",
              tone === "ok" ? "border-ok-border/80" : "border-accent-border/80",
            )}
          >
            {code}
          </code>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          variant="outline"
          size="xs"
          className="min-w-[116px] justify-center bg-surface"
          onClick={() => void copy(id, code)}
        >
          {ic(s.copiedId === id ? L.Check : L.Copy, 12)}
          {s.copiedId === id ? "已复制" : copyTxt}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={closeAria}
          onClick={onClose}
        >
          {ic(L.X)}
        </Button>
      </div>
    </div>
  );

  const renderPage = () => {
    if (govLock === "access_revoked") {
      const tabHeader: Record<
        GovernanceSubView,
        readonly [L.LucideIcon, string]
      > = {
        members: [L.Users, "成员与权限"],
        "api-keys": [L.KeyRound, "API 密钥"],
        audit: [L.ScrollText, "审计日志"],
        settings: [L.Settings, "工作区设置"],
      };
      const [TabIcon, tabTitle] = tabHeader[activeView];
      return (
        <>
          <PS.PageHeader icon={ic(TabIcon, 16)} title={tabTitle} />
          <PS.PageState
            title="未能确认工作区访问权限"
            description="权限刷新失败，已隐藏工作区数据并禁用管理操作，请重试确认当前权限。"
            retry={() => void retryVerifyGovernanceAccess()}
          />
        </>
      );
    }

    if (activeView === "members") {
      if (membersInitialError)
        return (
          <>
            <PS.PageHeader icon={ic(L.Users, 16)} title="成员与权限" />
            <PS.PageState
              title="未能加载成员与邀请"
              description={membersErrorMsg}
              retry={
                membersUnverified
                  ? () => void retryVerifyGovernanceAccess()
                  : refetchMembersTab
              }
            />
          </>
        );
      const rows = members.map((m) => {
        const canEdit =
          effectiveCanManageMembers && callerW >= ROLE_WEIGHT[m.role];
        const canXfer =
          effectiveCanManageMembers &&
          can.xfer &&
          m.role !== "owner" &&
          m.userId !== user?.id;
        return tr(
          m.id,
          <div className="flex min-w-0 max-w-[240px] items-center gap-2.5">
            <Avatar size="sm" className="shrink-0">
              <AvatarFallback className="bg-accent font-mono text-[12px] font-semibold text-accent-foreground">
                {formatInitials(m.name, m.email || m.userId)}
              </AvatarFallback>
            </Avatar>
            <span
              className="truncate text-[13px] font-medium text-foreground"
              title={m.name || m.userId}
            >
              {m.name || m.userId}
            </span>
            {user?.id && m.userId === user.id && (
              <Badge variant="secondary" className="shrink-0">
                本人
              </Badge>
            )}
          </div>,
          <span
            className="block min-w-0 max-w-[260px] truncate"
            title={m.email}
          >
            {m.email}
          </span>,
          canEdit
            ? sel(
                memberRoles,
                m.role,
                (r) => onRoleChange(m, r),
                `修改 ${m.email} 的角色`,
                "h-8 w-[140px] border-transparent bg-transparent [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface focus-visible:border-[var(--ring)]",
              )
            : roleBadge(m.role),
          formatRelativeTime(m.createdAt),
          (canEdit || canXfer) &&
            rowMenu(
              `更多操作 ${m.email}`,
              canEdit ? ["移除成员", () => askRemove(m)] : undefined,
              canXfer && (
                <Menu.DropdownMenuItem
                  onSelect={() => set({ xferTarget: m, xferDemote: "admin" })}
                >
                  {ic(L.ArrowRightLeft)}转让所有权
                </Menu.DropdownMenuItem>
              ),
            ),
        );
      });
      return (
        <SubView
          allowed={effectiveCanManageMembers || membersUnverified}
          icon={L.Users}
          title="成员与权限"
          count={membersData && members.length > 0 ? members.length : undefined}
          meta={wsTitle}
          actions={
            effectiveCanManageMembers ? (
              <>
                {rfBtn(membersFetching, refetchMembersTab)}
                {inviteRoles.length > 0 && (
                  <Button size="sm" onClick={() => set({ modal: "inv" })}>
                    {ic(L.UserPlus, 14)}邀请成员
                  </Button>
                )}
              </>
            ) : undefined
          }
        >
          {membersUnverified &&
            refreshBanner(
              "权限刷新失败，已隐藏待接受邀请并禁用成员管理操作，请重试确认当前权限。",
              () => void retryVerifyGovernanceAccess(),
            )}
          {effectiveCanManageMembers &&
            s.createdInv &&
            banner(
              "invite-link",
              "accent",
              `邀请链接已生成（仅展示一次，受邀人 ${s.createdInv.email} · ${RL[s.createdInv.role]}）：`,
              s.createdInv.url,
              "复制邀请链接",
              "关闭邀请链接横幅",
              () => set({ createdInv: null }),
            )}
          {membersRefreshWarning &&
            refreshBanner(membersRefreshWarning, refetchMembersTab)}
          <ScrollArea className="min-h-0 flex-1 bg-surface-subtle/35">
            <div className="flex flex-col gap-5 px-6 py-5">
              <div className={TABLE_CARD_CLS}>
                <DataTable
                  cols={COLS.mem}
                  loading={membersInitialLoading}
                  rows={rows}
                  empty={
                    !members.length && (
                      <div className={EMPTY_CLS}>
                        当前工作区暂无成员，可邀请同事并分配角色。
                      </div>
                    )
                  }
                />
              </div>
              {effectiveCanManageMembers && invites.length > 0 && (
                <div className={TABLE_CARD_CLS}>
                  <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/50 px-5 py-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold tabular-nums text-text-secondary">
                      {ic(L.Mail, 13, "text-muted-foreground")}待接受邀请 (
                      {invites.length})
                    </span>
                    <span className="text-[12px] text-muted-foreground">
                      邀请链接有效期 7 天，接受后自动加入成员列表
                    </span>
                  </div>
                  <DataTable
                    cols={COLS.inv}
                    hideHeader
                    rows={invites.map((it) =>
                      tr(
                        it.id,
                        <span
                          className="block min-w-0 max-w-[280px] truncate"
                          title={it.email}
                        >
                          {it.email}
                        </span>,
                        roleBadge(it.role),
                        expirySpan(it.expiresAt),
                        formatRelativeTime(it.createdAt),
                        rowMenu(`更多邀请操作 ${it.email}`, [
                          "撤销邀请",
                          () => askRevokeInv(it),
                        ]),
                      ),
                    )}
                  />
                </div>
              )}
            </div>
          </ScrollArea>
        </SubView>
      );
    }

    if (activeView === "api-keys") {
      if (keysUnverified)
        return (
          <>
            <PS.PageHeader icon={ic(L.KeyRound, 16)} title="API 密钥" />
            <PS.PageState
              title="未能确认 API 密钥管理权限"
              description="权限刷新失败，已隐藏 API 密钥列表并禁用管理操作，请重试确认当前权限。"
              retry={() => void retryVerifyGovernanceAccess()}
            />
          </>
        );
      if (keysInitialError)
        return (
          <>
            <PS.PageHeader icon={ic(L.KeyRound, 16)} title="API 密钥" />
            <PS.PageState
              title="未能加载 API 密钥"
              description={keysErrorMsg}
              retry={() => void apiKeysQuery.refetch()}
            />
          </>
        );
      const rows = apiKeys.map((k) => {
        const n = k.allowedKbIds?.length ?? 0;
        return tr(
          k.id,
          <>
            <div
              className="max-w-[220px] truncate text-[13px] font-medium text-foreground"
              title={k.name}
            >
              {k.name}
            </div>
            <div className={`${MONO_XS} text-muted-foreground`}>
              {k.prefix}...
            </div>
          </>,
          roleBadge(k.role),
          <ScopesCell scopes={k.scopes ?? []} />,
          k.allowedKbIds == null
            ? "全部知识库"
            : n === 1
              ? (kbs.find((kb) => kb.id === k.allowedKbIds?.[0])?.name ??
                "1 个知识库")
              : `${n} 个知识库`,
          formatRelativeTime(k.lastUsedAt),
          expirySpan(k.expiresAt),
          rowMenu(`更多操作 ${k.name}`, ["吊销密钥", () => askRevokeKey(k)]),
        );
      });
      return (
        <SubView
          allowed={can.key}
          icon={L.KeyRound}
          title="API 密钥"
          count={keysData && apiKeys.length > 0 ? apiKeys.length : undefined}
          meta={`${wsTitle} · REST / MCP / CLI 鉴权凭据`}
          actions={
            <>
              {sourceKb && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="max-w-56 text-accent-foreground"
                  onClick={() => onOpenKbIntegrations(sourceKb.id)}
                >
                  {ic(L.ArrowLeft)}
                  <span className="truncate">返回{sourceKb.name}接入配置</span>
                </Button>
              )}
              {rfBtn(
                apiKeysQuery.isFetching,
                () => void apiKeysQuery.refetch(),
              )}
              <Button
                size="sm"
                onClick={() =>
                  set({
                    modal: "key",
                    ...DEFAULT_KEY,
                    keyLimited: !!sourceKb || principal?.allowedKbIds != null,
                    keyKbIds: sourceKb ? [sourceKb.id] : [],
                    keyCustom: !grantable.includes("kb:read"),
                    keyScopes: grantable.includes("kb:read") ? ["kb:read"] : [],
                  })
                }
              >
                {ic(L.Plus, 14)}创建 API 密钥
              </Button>
            </>
          }
        >
          {s.secret &&
            banner(
              "secret",
              "ok",
              "新密钥明文（仅展示一次，请立即保存）：",
              s.secret,
              "复制密钥",
              "关闭密钥明文横幅",
              () => set({ secret: null }),
            )}
          {keysRefreshWarning &&
            refreshBanner(
              keysRefreshWarning,
              () => void apiKeysQuery.refetch(),
            )}
          <ScrollArea className="min-h-0 flex-1 bg-surface-subtle/35">
            <div className="px-6 py-5">
              <div className={TABLE_CARD_CLS}>
                <DataTable
                  cols={COLS.key}
                  loading={keysInitialLoading}
                  rows={rows}
                  empty={
                    !apiKeys.length && (
                      <div className={EMPTY_CLS}>
                        当前工作区尚未创建 API 密钥，点击右上角「创建 API
                        密钥」生成。
                      </div>
                    )
                  }
                />
              </div>
            </div>
          </ScrollArea>
        </SubView>
      );
    }

    if (activeView === "audit") {
      if (auditUnverified)
        return (
          <>
            <PS.PageHeader icon={ic(L.ScrollText, 16)} title="审计日志" />
            <PS.PageState
              title="未能确认审计日志访问权限"
              description="权限刷新失败，已隐藏审计日志并禁用相关操作，请重试确认当前权限。"
              retry={() => void retryVerifyGovernanceAccess()}
            />
          </>
        );
      if (auditSettledTerminal)
        return (
          <>
            <PS.PageHeader icon={ic(L.ScrollText, 16)} title="审计日志" />
            <PS.PageState
              title="未能加载审计记录"
              description={auditErrorMsg}
              retry={() => void auditLogsQuery.refetch()}
            />
          </>
        );
      const entry = s.auditEntry;
      if (govLock !== null) {
        lastAuditEntryRef.current = null;
      } else if (entry) {
        lastAuditEntryRef.current = entry;
      }
      const displayEntry = entry ?? lastAuditEntryRef.current;
      const targets: Record<string, string> = {
        workspace: "工作区",
        workspace_invitation: "成员邀请",
        workspace_member: "工作区成员",
        api_key: "API 密钥",
        knowledge_base: "知识库",
        knowledge_request: "知识需求",
        okf_page: "OKF 文档",
        kb_page: "文档",
        page: "文档",
        kb_faq: "标准问答",
        kb_proposal: "修订提案",
        data_source: "资料",
        sync_connection: "同步连接",
        compile_job: "编译任务",
        user: "用户",
        scenario_audit: "场景自查",
        scenario_evaluation: "路由评测",
        eval_suite: "评测集",
        benchmark_run: "交付基准",
        verification_ledger: "核验台账",
      };
      const auditCount = auditMeta?.total ?? auditLogs.length;
      const resource = (l: T.AuditLog) =>
        kbs.find((k) => k.id === l.resourceId)?.name ??
        (l.resourceId === workspace?.id ? wsTitle : l.resourceId);
      const actor = (l: T.AuditLog) =>
        l.actorEmail || l.actorKeyId || l.actorUserId || "系统";
      return (
        <SubView
          allowed={can.audit}
          icon={L.ScrollText}
          title="审计日志"
          count={auditData && auditCount > 0 ? auditCount : undefined}
          meta={`${wsTitle} · 全链路 Request ID & Trace ID`}
          actions={rfBtn(
            auditLogsQuery.isFetching,
            () => void auditLogsQuery.refetch(),
          )}
        >
          <PS.PageToolbar
            left={
              <>
                <InputGroup className="h-8 w-[240px] bg-surface">
                  {ic(L.Search, 13, "shrink-0 text-muted-foreground")}
                  <Input
                    aria-label="搜索审计日志"
                    className="h-8 text-[13px]"
                    value={s.auditQ}
                    onValueChange={(auditQ) => set({ auditQ })}
                    placeholder="搜索人员、操作、请求或资源 ID"
                  />
                  <InputClear aria-label="清空审计日志搜索">
                    {ic(L.X, 11)}
                  </InputClear>
                </InputGroup>
                {sel(
                  AUTH_OPTS,
                  s.auditAuth,
                  (auditAuth) => set({ auditAuth, auditPage: 1 }),
                  "按认证方式筛选",
                  "h-8 w-[128px] bg-surface text-[13px]",
                )}
                {sel(
                  AUDIT_ROLE_OPTS,
                  s.auditRole,
                  (auditRole) => set({ auditRole, auditPage: 1 }),
                  "按角色筛选",
                  "h-8 w-[120px] bg-surface text-[13px]",
                )}
                {hasFilter && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground"
                    onClick={resetFilter}
                  >
                    重置
                  </Button>
                )}
              </>
            }
          />
          {auditRefreshWarning &&
            refreshBanner(
              auditRefreshWarning,
              () => void auditLogsQuery.refetch(),
            )}
          {auditInitialError ? (
            <PS.PageState
              title="未能加载审计记录"
              description={auditErrorMsg}
              retry={() => void auditLogsQuery.refetch()}
            >
              {s.auditPage > 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    set((x) => ({ auditPage: Math.max(1, x.auditPage - 1) }))
                  }
                >
                  上一页
                </Button>
              )}
            </PS.PageState>
          ) : auditInitialLoading ? (
            <PS.PageLoading variant="table" label="正在加载审计记录" />
          ) : !auditLogs.length ? (
            <PS.PageState
              icon={<L.ScrollText size={20} />}
              title={hasFilter ? "没有匹配的审计记录" : "工作区还没有审计记录"}
            >
              {hasFilter && (
                <Button size="sm" variant="outline" onClick={resetFilter}>
                  清空筛选
                </Button>
              )}
            </PS.PageState>
          ) : (
            <ScrollArea className="min-h-0 flex-1 bg-surface-subtle/35">
              <div className="px-6 py-5">
                <div className={TABLE_CARD_CLS}>
                  <div className="grid h-9 grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_130px_16px] items-center gap-6 border-b border-border-subtle bg-surface-subtle/50 px-5 text-[12px] font-medium text-muted-foreground">
                    <span>操作</span>
                    <span>操作人</span>
                    <span>对象</span>
                    <span>操作时间</span>
                  </div>
                  <div className="divide-y divide-border-subtle">
                    {auditLogs.map((l) => (
                      <Button
                        type="button"
                        variant="ghost"
                        key={l.id}
                        className="group grid h-auto w-full grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_130px_16px] items-center justify-normal gap-x-6 gap-y-1 rounded-none px-5 py-3 text-left font-normal whitespace-normal text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground active:scale-100 focus-visible:outline-offset-[-2px]"
                        onClick={() => set({ auditEntry: l })}
                      >
                        <span
                          className="min-w-0 truncate text-[13px] font-medium text-foreground"
                          title={auditLabel(l.action)}
                        >
                          {auditLabel(l.action)}
                        </span>
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span
                            className="truncate text-[13px] text-text-secondary"
                            title={actor(l)}
                          >
                            {actor(l)}
                          </span>
                          <span className="truncate text-[12px] text-muted-foreground">
                            {RL[l.actorRole]} · {AL[l.authType ?? "api_key"]}
                          </span>
                        </span>
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="shrink-0 text-[13px] text-text-secondary">
                            {targets[l.resourceType] ?? l.resourceType}
                          </span>
                          <span
                            className="truncate font-mono text-[12px] text-muted-foreground"
                            title={resource(l) ?? undefined}
                          >
                            {resource(l)}
                          </span>
                        </span>
                        <time
                          dateTime={l.createdAt}
                          title={new Date(l.createdAt).toLocaleString()}
                          className="font-mono text-[12px] tabular-nums text-muted-foreground"
                        >
                          {formatRelativeTime(l.createdAt)}
                        </time>
                        <L.ChevronRight
                          size={15}
                          className="text-muted-foreground transition-[transform,translate,color] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground motion-reduce:transition-none"
                          aria-hidden
                        />
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            </ScrollArea>
          )}
          <Dlg.Dialog
            open={!!entry}
            onOpenChange={(o) => !o && set({ auditEntry: null })}
          >
            <Dlg.DialogBackdrop />
            {displayEntry && (
              <Dlg.DialogContent className="max-w-lg">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <Dlg.DialogTitle>
                      {auditLabel(displayEntry.action)}
                    </Dlg.DialogTitle>
                    <Dlg.DialogDescription className="tabular-nums">
                      {wsTitle} ·{" "}
                      {new Date(displayEntry.createdAt).toLocaleString()}
                    </Dlg.DialogDescription>
                  </div>
                  <Dlg.DialogClose
                    aria-label="关闭记录详情"
                    className={buttonVariants({
                      variant: "ghost",
                      size: "icon-sm",
                    })}
                  >
                    {ic(L.X, 15)}
                  </Dlg.DialogClose>
                </div>
                <dl className="divide-y divide-border-subtle">
                  {(
                    [
                      ["操作人", actor(displayEntry)],
                      ["认证方式", AL[displayEntry.authType ?? "api_key"]],
                      ["工作区角色", RL[displayEntry.actorRole]],
                      ["操作标识", displayEntry.action],
                      [
                        "资源类型",
                        targets[displayEntry.resourceType] ??
                          displayEntry.resourceType,
                      ],
                      ["资源 ID", displayEntry.resourceId],
                      ["Request ID", displayEntry.requestId],
                      ["Trace ID", displayEntry.traceId],
                    ] as const
                  ).map(
                    ([label, value]) =>
                      value && (
                        <div
                          className="grid grid-cols-[82px_minmax(0,1fr)_auto] items-center gap-2 py-2.5 text-[13px]"
                          key={label}
                        >
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd
                            className={cn(
                              "wrap-anywhere text-foreground",
                              label.endsWith("ID") &&
                                "font-mono text-[12px] tabular-nums",
                            )}
                          >
                            {value}
                          </dd>
                          {label.endsWith("ID") && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`复制 ${label}`}
                              onClick={() => void copy(label, value)}
                            >
                              {s.copiedId === label
                                ? ic(L.Check, 14, "text-ok")
                                : ic(L.Copy, 14)}
                            </Button>
                          )}
                        </div>
                      ),
                  )}
                </dl>
              </Dlg.DialogContent>
            )}
          </Dlg.Dialog>
          {!auditInitialError && auditLogs.length > 0 && (
            <AuditFooter
              page={auditMeta?.page ?? s.auditPage}
              size={s.auditSize}
              total={auditCount}
              loading={auditLogsQuery.isFetching}
              set={set}
              totalPages={totalPages}
            />
          )}
        </SubView>
      );
    }

    const { PageSettingRow: Row, PageSettingSection: Section } = PS;
    return (
      <SubView
        allowed={canSettings}
        icon={L.Settings}
        title="工作区设置"
        meta={wsTitle}
        actions={
          effectiveCanUpd ? (
            isDirty ? (
              <>
                <Badge variant="warning">未保存修改</Badge>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={s.busy === "save"}
                  onClick={() =>
                    set({
                      wsName: workspace?.name ?? "",
                      wsDesc: workspace?.description ?? "",
                    })
                  }
                >
                  放弃
                </Button>
                <Button
                  type="submit"
                  form="workspace-settings-form"
                  size="sm"
                  disabled={s.busy === "save" || !s.wsName.trim()}
                >
                  {ic(L.Save)}
                  {s.busy === "save" ? "保存中..." : "保存修改"}
                </Button>
              </>
            ) : undefined
          ) : (
            <Badge variant="secondary">只读视图</Badge>
          )
        }
      >
        {settingsUnverified &&
          refreshBanner(
            "权限刷新失败，已禁用工作区修改与删除操作，请重试确认当前权限。",
            () => void retryVerifyGovernanceAccess(),
          )}
        <PS.PageSettingBody>
          <form
            id="workspace-settings-form"
            className="flex flex-col gap-7"
            onSubmit={onSaveWs}
          >
            <Section
              title="工作区基本信息"
              description="管理当前工作区的名称、简介与只读唯一标识。"
            >
              <Row
                label="工作区名称"
                description="用于侧边栏切换器、成员邀请页与审计报告展示。"
              >
                <Input
                  aria-label="工作区名称"
                  className="h-9 w-full max-w-[400px]"
                  value={s.wsName}
                  onValueChange={(wsName) => set({ wsName })}
                  disabled={!effectiveCanUpd}
                  required
                />
              </Row>
              <Row
                label="工作区 Slug"
                description="工作区唯一标识，删除工作区时需输入该标识进行二次校验。"
              >
                <code className="inline-block max-w-full break-all rounded-[6px] border border-border-subtle bg-surface-subtle px-2 py-0.5 font-mono text-[13px] text-foreground">
                  {workspace?.slug ?? "-"}
                </code>
              </Row>
              <Row
                label="工作区描述"
                description="简要说明该工作区所属的团队或业务域。"
                align="start"
              >
                <Textarea
                  aria-label="工作区描述"
                  className="w-full max-w-[400px] resize-none"
                  rows={3}
                  value={s.wsDesc}
                  onValueChange={(wsDesc) => set({ wsDesc })}
                  disabled={!effectiveCanUpd}
                  placeholder="沉淀团队架构设计、产品文档与核心代码知识库..."
                />
              </Row>
            </Section>
          </form>
          {workspace && can.kbRead && (
            <Section
              title="用量与配额（近 30 天）"
              description="统计当前工作区近 30 天的模型调用次数、Token 消耗及月度配额使用状态。"
              actions={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="刷新工作区用量统计"
                  title="刷新"
                  disabled={usageQuery.isFetching}
                  onClick={() => void usageQuery.refetch()}
                >
                  {ic(
                    L.RefreshCw,
                    13,
                    usageQuery.isFetching ? "animate-spin" : "",
                  )}
                </Button>
              }
            >
              <UsageRows
                loading={usageInitialLoading}
                error={usageErrorMsg}
                warning={usageRefreshWarning}
                usage={usageData}
                onRetry={() => void usageQuery.refetch()}
              />
            </Section>
          )}
          {effectiveCanDel && workspace && (
            <Section
              title="危险操作"
              description="以下操作仅工作区所有者可执行，删除后数据不可恢复。"
              tone="danger"
            >
              <Row
                label="删除当前工作区"
                description={`永久删除「${workspace.name}」及其下属全部知识库、文档、原始资料、成员与 API 密钥。`}
                className="border-b-0 [&>div:first-child>div:first-child]:text-err"
              >
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-err-border bg-surface text-err [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--destructive)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-err-bg [@media(hover:hover)_and_(pointer:fine)]:hover:text-err"
                    onClick={() => set({ delSlug: "", modal: "del" })}
                  >
                    {ic(L.Trash2)}删除工作区
                  </Button>
                </div>
              </Row>
            </Section>
          )}
        </PS.PageSettingBody>
      </SubView>
    );
  };

  const modalOpen =
    govLock === null && (s.modal === "inv" || s.modal === "key");
  if (modalOpen) {
    lastModalKindRef.current = s.modal === "key" ? "key" : "inv";
  }
  const isKeyDlg = (modalOpen ? s.modal : lastModalKindRef.current) === "key";
  const alert =
    govLock !== null
      ? null
      : s.confirm
        ? {
            title: s.confirm.title,
            desc: s.confirm.desc as ReactNode,
            label: s.confirm.label,
            agent: s.confirm.agent,
            busy: undefined as boolean | undefined,
            busyLabel: "",
            disabled: false,
            body: null as ReactNode,
            close: () => set({ confirm: null }),
            confirm: () => {
              const c = s.confirm;
              set({ confirm: null });
              if (c) void c.run();
            },
          }
        : s.xferTarget
          ? {
              title: `确认将所有权转让给「${s.xferTarget.email}」？`,
              desc: `对方将成为「${workspace?.name ?? "当前工作区"}」的新所有者，您的角色将调整为下方所选角色。` as ReactNode,
              label: "确认转让所有权",
              busyLabel: "转让中...",
              busy: s.busy === "xfer",
              disabled: false,
              agent: `将工作区 ${workspace?.name ?? ""} 的所有权转让给 ${s.xferTarget.email}`,
              body: fld(
                "transferDemoteSelfTo",
                "转让后您的角色",
                sel(DEMOTE_OPTS, s.xferDemote, (xferDemote) =>
                  set({ xferDemote }),
                ),
              ),
              close: () => set({ xferTarget: null }),
              confirm: onTransfer,
            }
          : s.modal === "del"
            ? {
                title: `永久删除工作区「${workspace?.name ?? ""}」？`,
                desc: (
                  <>
                    此操作将不可逆地删除该工作区下的所有知识库、文档、原始资料、成员与
                    API 密钥。请输入工作区标识{" "}
                    <code className="rounded-[5px] border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-foreground">
                      {workspace?.slug ?? ""}
                    </code>{" "}
                    以确认删除。
                  </>
                ),
                label: "确认永久删除",
                busyLabel: "删除中...",
                busy: s.busy === "del",
                disabled: !workspace || s.delSlug.trim() !== workspace.slug,
                agent: `永久删除工作区 ${workspace?.name ?? ""} (${workspace?.slug ?? ""})`,
                body: fld(
                  "deleteWorkspaceSlugConfirm",
                  "确认工作区标识 (Slug)",
                  <Input
                    value={s.delSlug}
                    onValueChange={(delSlug) => set({ delSlug })}
                    placeholder={workspace?.slug ?? ""}
                    className="font-mono"
                  />,
                ),
                close: () => set({ modal: "" }),
                confirm: onDeleteWs,
              }
            : null;

  const lastAlertRef = useRef<typeof alert>(null);
  if (govLock !== null) {
    lastAlertRef.current = null;
  } else if (alert) {
    lastAlertRef.current = alert;
  }
  const displayAlert = alert ?? lastAlertRef.current;

  return (
    <PS.PageShell>
      {renderPage()}

      <Dlg.Dialog
        open={modalOpen}
        onOpenChange={(o) => !o && set({ modal: "" })}
      >
        <Dlg.DialogBackdrop />
        <Dlg.DialogContent className={isKeyDlg ? "max-w-lg" : undefined}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <Dlg.DialogTitle>
                {isKeyDlg ? "创建工作区 API 密钥" : "邀请工作区成员"}
              </Dlg.DialogTitle>
              <Dlg.DialogDescription>
                {isKeyDlg
                  ? `为「${wsTitle}」的 MCP、CLI 或 API 客户端选择权限和访问范围。`
                  : `生成一次性邀请链接发送给团队成员，对方接受邀请后将自动加入「${wsTitle}」。`}
              </Dlg.DialogDescription>
            </div>
            <Dlg.DialogClose
              aria-label={isKeyDlg ? "关闭创建密钥弹窗" : "关闭邀请成员弹窗"}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            >
              {ic(L.X, 15)}
            </Dlg.DialogClose>
          </div>
          <form
            className="flex flex-col gap-3"
            onSubmit={isKeyDlg ? onCreateKey : onCreateInv}
          >
            {isKeyDlg ? (
              <KeyFields
                s={s}
                set={set}
                canAll={principal?.allowedKbIds == null}
                allowed={grantable}
                memberRoles={memberRoles}
                kbs={kbs}
              />
            ) : (
              <>
                {fld(
                  "dialogInviteEmail",
                  "成员邮箱",
                  <Input
                    type="email"
                    autoFocus
                    data-autofocus=""
                    value={s.invEmail}
                    onValueChange={(invEmail) => set({ invEmail })}
                    placeholder="engineer@company.com"
                    required
                  />,
                )}
                {fld(
                  "dialogInviteRole",
                  "工作区角色",
                  sel(inviteRoles, s.invRole, (invRole) => set({ invRole })),
                )}
                <p className="m-0 text-[13px] leading-relaxed text-text-secondary">
                  {
                    {
                      viewer: "可查阅原文与文档、检索、提问和提交知识需求。",
                      editor:
                        "可创建知识库、接入与编译资料、修改和核验文档、审批提案。",
                      admin:
                        "拥有编辑权限，还能管理成员和密钥、查看审计记录以及删除知识库。",
                    }[s.invRole]
                  }
                </p>
              </>
            )}
            <div className="mt-1 flex justify-end gap-2">
              <Dlg.DialogClose
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                取消
              </Dlg.DialogClose>
              <Button
                type="submit"
                size="sm"
                disabled={
                  s.busy === (isKeyDlg ? "key" : "inv") ||
                  (isKeyDlg && !validKey)
                }
              >
                {isKeyDlg
                  ? s.busy === "key"
                    ? ic(L.Loader2, 13, "animate-spin")
                    : ic(L.Plus, 14)
                  : ic(L.UserPlus, 14)}
                {isKeyDlg
                  ? s.busy === "key"
                    ? "生成中..."
                    : "生成密钥"
                  : s.busy === "inv"
                    ? "生成中..."
                    : "生成邀请链接"}
              </Button>
            </div>
          </form>
        </Dlg.DialogContent>
      </Dlg.Dialog>

      <AD.AlertDialog
        open={alert !== null}
        onOpenChange={(n) => !n && !alert?.busy && alert?.close()}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>{displayAlert?.title ?? ""}</AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            {displayAlert?.desc ?? ""}
          </AD.AlertDialogDescription>
          {displayAlert?.body}
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose disabled={displayAlert?.busy}>
              取消
            </AD.AlertDialogClose>
            {displayAlert?.busy !== undefined ? (
              <Button
                variant="destructive"
                size="sm"
                disabled={displayAlert.busy || displayAlert.disabled}
                data-agent-confirm={displayAlert.agent}
                onClick={() => alert?.confirm()}
              >
                {displayAlert.busy && ic(L.Loader2, 13, "animate-spin")}
                {displayAlert.busy
                  ? displayAlert.busyLabel
                  : displayAlert.label}
              </Button>
            ) : (
              <AD.AlertDialogClose
                value="confirm"
                destructive
                data-agent-confirm={displayAlert?.agent ?? ""}
                onClick={() => alert?.confirm()}
              >
                {displayAlert?.label ?? "确认"}
              </AD.AlertDialogClose>
            )}
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </PS.PageShell>
  );
}
