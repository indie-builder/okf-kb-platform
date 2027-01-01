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
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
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
  "group border-border-subtle hover:bg-surface-subtle @max-[920px]:block @max-[920px]:px-4 @max-[920px]:py-3";
const MONO_N = "font-mono text-[12px] tabular-nums";
const MONO_M = `${MONO_N} text-muted-foreground`;
const MONO_XS = "font-mono text-xs tabular-nums";
const REVEAL = "okf-hover-reveal data-open:opacity-100!";
const EMPTY_CLS = "py-14 text-center text-[13px] text-muted-foreground";
const DAY_MS = 86_400_000;

const COLS = {
  mem: [
    ["成员", "min-w-[180px] pl-6", "pl-6"],
    ["邮箱", "min-w-[200px]", "font-mono text-[12px] text-muted-foreground"],
    ["工作区角色", "w-[168px]"],
    ["加入时间", "w-[120px]", MONO_M],
    ["操作", "w-[68px] pr-6 text-right", "pr-6"],
  ] as Col[],
  inv: [
    [
      "邀请邮箱",
      "",
      "min-w-[200px] pl-6 font-mono text-[12.5px] text-foreground",
    ],
    ["角色", "", "w-[116px]"],
    ["有效期", "", `w-[176px] ${MONO_N}`],
    ["邀请时间", "", `w-[120px] ${MONO_M}`],
    ["操作", "", "w-[68px] pr-6"],
  ] as Col[],
  key: [
    ["密钥名称", "min-w-[170px] pl-6", "pl-6"],
    ["角色", "w-[104px]"],
    ["操作权限", "min-w-[190px]"],
    ["知识库范围", "w-[112px]", `${MONO_N} text-text-secondary`],
    ["最近使用", "w-[108px]", MONO_M],
    ["有效期", "w-[144px]", MONO_N],
    ["操作", "w-[64px] pr-6 text-right", "pr-6"],
  ] as Col[],
};

const tr = (key: string, ...cells: ReactNode[]): RowData => ({ key, cells });
const roleVar = (r: T.RbacRole) =>
  r === "owner" ? ("accent" as const) : ("secondary" as const);
const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;
const toggleArr = <V,>(a: V[], v: V, on: boolean) =>
  on ? (a.includes(v) ? a : [...a, v]) : a.filter((x) => x !== v);
const auditLabel = (a: string) => AUDIT_ACTIONS[a] ?? a;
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
    <span className={EXP_CLS[tone]}>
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
    <div className="@container">
      <Tbl.Table className="@max-[920px]:block">
        {!p.hideHeader && (
          <Tbl.TableHeader className="@max-[920px]:sr-only">
            <Tbl.TableRow
              className={cn(
                "bg-surface-subtle hover:bg-surface-subtle",
                !p.loading && "border-b border-border",
              )}
            >
              {p.cols.map(([l, hc]) => (
                <Tbl.TableHead key={l} className={hc}>
                  {l}
                </Tbl.TableHead>
              ))}
            </Tbl.TableRow>
          </Tbl.TableHeader>
        )}
        <Tbl.TableBody className="@max-[920px]:block">
          {list.map((r) => (
            <Tbl.TableRow
              key={r.key}
              className={p.loading ? undefined : ROW_CLS}
            >
              {r.cells.map((node, i) => (
                <Tbl.TableCell
                  key={p.cols[i][0]}
                  className={cn(
                    p.loading
                      ? cn(i === 0 && "pl-6", i === p.cols.length - 1 && "pr-6")
                      : p.cols[i][2],
                    "@max-[920px]:grid @max-[920px]:w-full @max-[920px]:min-w-0 @max-[920px]:max-w-none @max-[920px]:grid-cols-[5rem_minmax(0,1fr)] @max-[920px]:items-center @max-[920px]:gap-3 @max-[920px]:whitespace-normal @max-[920px]:px-0 @max-[920px]:py-1",
                    node === false && "@max-[920px]:hidden",
                  )}
                >
                  <span
                    aria-hidden
                    className="hidden font-sans text-xs text-muted-foreground @max-[920px]:block"
                  >
                    {p.cols[i][0]}
                  </span>
                  <div className="contents @max-[920px]:block @max-[920px]:min-w-0 @max-[920px]:[overflow-wrap:anywhere] @max-[920px]:[&>div]:justify-start">
                    {node}
                  </div>
                </Tbl.TableCell>
              ))}
            </Tbl.TableRow>
          ))}
        </Tbl.TableBody>
      </Tbl.Table>
    </div>
  );
}

function ScopesCell({ scopes }: { scopes: T.ApiKeyScope[] }) {
  if (!scopes.length) return <Badge variant="secondary">角色全权限</Badge>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {scopes.slice(0, 3).map((s) => (
        <Badge key={s} variant="accent" className="font-mono text-xs">
          {s}
        </Badge>
      ))}
      {scopes.length > 3 && (
        <Hover.HoverCard openDelay={150} closeDelay={100}>
          <Hover.HoverCardTrigger asChild>
            <button
              type="button"
              aria-label={`查看全部 ${scopes.length} 项权限范围`}
              className="inline-flex cursor-pointer items-center rounded-[5px] border border-border bg-surface-subtle px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-text-secondary outline-none hover:bg-surface-hover focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]"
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
                <div key={s} className="flex flex-col text-xs">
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
          <span className="flex size-10 items-center justify-center rounded-[10px] border border-border bg-surface-subtle text-muted-foreground">
            {ic(L.ShieldAlert, 20)}
          </span>
          <h2 className="m-0 text-[15px] font-semibold text-foreground">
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

const INIT = {
  members: [] as T.WorkspaceMember[],
  invites: [] as T.WorkspaceInvitation[],
  loadingMembers: false,
  apiKeys: [] as T.ApiKey[],
  loadingKeys: false,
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
  auditLogs: [] as T.AuditLog[],
  auditMeta: null as T.PaginationMeta | null,
  loadingAudit: false,
  auditError: null as string | null,
  auditPage: 1,
  auditSize: 25,
  auditQ: "",
  auditTerm: "",
  auditEntry: null as T.AuditLog | null,
  loadError: "",
  auditAuth: "all" as "all" | T.AuthType,
  auditRole: "all" as "all" | T.RbacRole,
  wsName: "",
  wsDesc: "",
  delSlug: "",
  usage: null as T.WorkspaceUsageSummary | null,
  loadingUsage: false,
  usageError: null as string | null,
};
type State = typeof INIT;
const mergeState = (
  s: State,
  p: Partial<State> | ((x: State) => Partial<State>),
): State => ({ ...s, ...(typeof p === "function" ? p(s) : p) });

function UsageRows({ s }: { s: State }) {
  const { PageSettingRow: Row } = PS;
  if (s.loadingUsage && !s.usage) {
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
  if (s.usageError || !s.usage) {
    return (
      <Row label={s.usageError ? "统计状态" : "调用与 Token 消耗"}>
        <span className="text-[12.5px] text-muted-foreground">
          {s.usageError ?? "暂无用量记录"}
        </span>
      </Row>
    );
  }
  const u = s.usage;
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
      <Row
        label="月度配额状态"
        description="由服务端 WORKSPACE_MONTHLY_TOKEN_QUOTA 控制，超额后将暂停编译与问答。"
      >
        <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
          {u.monthlyQuotaTokens === 0 ? (
            <span className="text-text-secondary">无限制</span>
          ) : (
            <>
              <span className="font-mono tabular-nums text-foreground">
                {fmtTok(u.totalTokens)} / {fmtTok(u.monthlyQuotaTokens)} tokens
              </span>
              {u.quotaExceeded && (
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-err">
                  <span
                    className="size-1.5 rounded-full bg-err-dot"
                    aria-hidden
                  />
                  已超额
                </span>
              )}
            </>
          )}
        </div>
      </Row>
      <Row label="类型分布" description="按编译与问答分别汇总 Token 消耗。">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12.5px] tabular-nums text-text-secondary">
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
  s: State;
  set: (patch: Partial<State>) => void;
  totalPages: number;
}) {
  const { s, set, totalPages } = p;
  return (
    <div className="flex h-[48px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-subtle px-6 max-[860px]:h-auto max-[860px]:px-4 max-[860px]:py-2">
      <div className="flex items-center gap-3">
        <span className={MONO_M}>
          第 {s.auditMeta?.page ?? s.auditPage} / {totalPages} 页 · 共{" "}
          {s.auditMeta?.total ?? s.auditLogs.length} 条
        </span>
        {sel(
          PAGE_OPTS,
          `${s.auditSize}`,
          (v) => set({ auditSize: +v, auditPage: 1 }),
          "审计日志每页条数",
          "h-7 w-[104px] bg-surface text-[12px]",
        )}
      </div>
      {totalPages > 1 && (
        <Pg.Pagination
          aria-label="审计日志分页导航"
          page={s.auditPage}
          pageCount={totalPages}
          disabled={s.loadingAudit}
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
      <div className="grid grid-cols-[1fr_124px] gap-3 max-[399px]:grid-cols-1">
        {fld(
          "dialogKeyName",
          "密钥名称",
          <Input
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
        <div className="grid grid-cols-4 gap-1.5 max-[519px]:grid-cols-2">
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
          <div className="rounded-[8px] border border-border bg-surface-subtle px-3 py-2.5 text-[13px] leading-5 text-text-secondary">
            <p className="mb-1 font-medium text-foreground">
              {RL[s.keyRole]}
              <span className="ml-2 font-mono text-xs text-muted-foreground">
                {s.keyScopes.join(" · ")}
              </span>
            </p>
            <p className="m-0">{preset.desc}</p>
            {preset.label === "同步与编译" && (
              <p className="m-0 mt-1.5 text-xs leading-relaxed text-muted-foreground">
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
            <p className="m-0 rounded-[8px] border border-border bg-surface-subtle px-3 py-2 text-xs leading-relaxed text-text-secondary">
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
            <div className="grid max-h-56 grid-cols-2 gap-1 overflow-auto max-[520px]:grid-cols-1">
              {available(s.keyRole).map((sc) => (
                <label
                  key={sc}
                  className="flex cursor-pointer items-start gap-2 rounded-[7px] px-1.5 py-2 hover:bg-surface-subtle"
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
                  <span className="min-w-0 text-xs">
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
              <p className="text-xs text-warn">请至少选择一项可用权限。</p>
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
            <div className="max-h-40 overflow-y-auto rounded-[8px] border border-border p-1">
              {kbs.map((k) => (
                <label
                  key={k.id}
                  className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-[13px] hover:bg-surface-subtle"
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
            <p className="text-xs tabular-nums text-muted-foreground">
              {s.keyKbIds.length
                ? `已选 ${s.keyKbIds.length} 个知识库`
                : "请至少选择一个知识库。"}
            </p>
          </>
        ) : (
          <p className="text-xs leading-relaxed text-muted-foreground">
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
  const { user, refreshAuth, principal } = useAuth();
  const { role: wsRole, hasPermission } = usePermissions(workspace?.id);
  const callerW = ROLE_WEIGHT[wsRole ?? "viewer"];
  const can = {
    mem: hasPermission("member:manage"),
    key: hasPermission("apikey:manage"),
    audit: hasPermission("audit:read"),
    upd: hasPermission("workspace:update"),
    del: hasPermission("workspace:delete"),
    xfer: hasPermission("workspace:transfer"),
  };
  const canSettings = can.upd || can.del;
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

  const run = useCallback(
    (
      fn: () => Promise<unknown>,
      fb: string,
      busy?: Busy,
      lk?: "loadingMembers" | "loadingKeys",
    ) => {
      if (busy) set({ busy });
      if (lk) set({ [lk]: true, loadError: "" });
      return fn()
        .catch((e: unknown) =>
          lk
            ? set({ loadError: errMsg(e, fb) })
            : onNotify(errMsg(e, fb), "error"),
        )
        .finally(() => {
          if (busy) set({ busy: "" });
          if (lk) set({ [lk]: false });
        });
    },
    [onNotify],
  );

  const loadMembers = useCallback(() => {
    if (!workspace || !can.mem)
      return Promise.resolve(set({ members: [], invites: [] }));
    return run(
      async () => {
        const [d, ls] = await Promise.all([
          api.getWorkspaceWithMembers(config, workspace.id),
          api.listInvitations(config, workspace.id),
        ]);
        set({
          members: d.members ?? [],
          invites: ls.filter((i) => !i.acceptedAt && !i.revokedAt),
        });
      },
      "加载工作区成员失败",
      undefined,
      "loadingMembers",
    );
  }, [workspace, config, can.mem, run]);

  const loadKeys = useCallback(() => {
    if (!workspace || !can.key) return Promise.resolve(set({ apiKeys: [] }));
    return run(
      async () => set({ apiKeys: await api.listApiKeys(config, workspace.id) }),
      "加载 API 密钥失败",
      undefined,
      "loadingKeys",
    );
  }, [workspace, config, can.key, run]);

  const auditRequest = useRef(0);
  const loadAudit = useCallback(() => {
    if (!workspace || !can.audit)
      return set({ auditLogs: [], auditMeta: null });
    const current = ++auditRequest.current;
    set({ loadingAudit: true, auditError: null });
    void api
      .listAuditLogs(config, workspace.id, {
        page: s.auditPage,
        pageSize: s.auditSize,
        q: s.auditTerm || undefined,
        authType: s.auditAuth === "all" ? undefined : s.auditAuth,
        role: s.auditRole === "all" ? undefined : s.auditRole,
      })
      .then(
        (r) =>
          current === auditRequest.current &&
          set({
            auditLogs: r.logs,
            auditMeta: r.pagination ?? null,
            loadingAudit: false,
          }),
        (e: unknown) =>
          current === auditRequest.current &&
          set({
            auditLogs: [],
            auditMeta: null,
            loadingAudit: false,
            auditError: errMsg(e, "加载审计日志失败"),
          }),
      );
  }, [
    workspace,
    can.audit,
    config,
    s.auditPage,
    s.auditSize,
    s.auditTerm,
    s.auditAuth,
    s.auditRole,
  ]);

  const loadUsage = useCallback(() => {
    if (!workspace || !canSettings)
      return set({ usage: null, usageError: null });
    set({ loadingUsage: true, usageError: null });
    void api.getWorkspaceUsage(config, workspace.id, 30).then(
      (usage) => set({ usage, loadingUsage: false }),
      (e: unknown) =>
        set({
          usage: null,
          loadingUsage: false,
          usageError: errMsg(e, "加载用量统计失败"),
        }),
    );
  }, [workspace, canSettings, config]);

  useEffect(() => {
    if (activeView === "members") void loadMembers();
    if (activeView === "api-keys") void loadKeys();
    if (activeView === "settings") loadUsage();
    if (activeView === "audit") loadAudit();
  }, [activeView, loadMembers, loadKeys, loadAudit, loadUsage]);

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
  const after = async (
    reload: () => Promise<unknown>,
    msg: string,
    tone: "info" | "success" = "success",
  ) => {
    await reload();
    loadAudit();
    onNotify(msg, tone);
  };
  const ask = (
    title: string,
    desc: string,
    label: string,
    agent: string,
    fn: (id: string) => Promise<unknown>,
    reload: () => Promise<unknown>,
    okMsg: string,
    fb: string,
  ) =>
    set({
      confirm: {
        title,
        desc,
        label,
        agent,
        run: () =>
          run(async () => {
            if (!workspace) return;
            await fn(workspace.id);
            await after(reload, okMsg, "info");
          }, fb),
      },
    });
  const sub = (
    e: FormEvent,
    ok: unknown,
    key: Busy,
    fn: (id: string) => Promise<void>,
    fb: string,
  ) => {
    e.preventDefault();
    if (workspace && ok) void run(() => fn(workspace.id), fb, key);
  };

  const onRoleChange = (m: T.WorkspaceMember, r: T.RbacRole) =>
    workspace &&
    m.role !== r &&
    void run(async () => {
      await api.updateWorkspaceMemberRole(config, workspace.id, m.id, r);
      await after(loadMembers, `已将 ${m.email} 角色调整为 ${RL[r] ?? r}`);
    }, "更新角色失败");
  const askRemove = (m: T.WorkspaceMember) =>
    ask(
      `移除成员「${m.email}」？`,
      "该成员将失去当前工作区的访问权限（系统自动保护最后一位所有者不被误删）。",
      "确认移除",
      `从工作区中移除成员 ${m.email}`,
      (id) => api.removeWorkspaceMember(config, id, m.id),
      loadMembers,
      `已移除成员 ${m.email}`,
      "移除成员失败",
    );
  const askRevokeInv = (it: T.WorkspaceInvitation) =>
    ask(
      `撤销对「${it.email}」的邀请？`,
      "撤销后原有邀请链接将立即失效，对方无法再通过该链接加入工作区。",
      "确认撤销",
      `撤销发送给 ${it.email} 的工作区邀请`,
      (id) => api.revokeInvitation(config, id, it.id),
      loadMembers,
      `已撤销 ${it.email} 的邀请`,
      "撤销邀请失败",
    );
  const askRevokeKey = (k: T.ApiKey) =>
    ask(
      `吊销 API 密钥「${k.name}」？`,
      `吊销后使用 ${k.prefix}... 的客户端将立即失去 REST 与 MCP 访问权限。`,
      "确认吊销",
      `永久吊销 API 密钥 ${k.name}`,
      (id) => api.deleteApiKey(config, id, k.id),
      loadKeys,
      `已吊销 API 密钥「${k.name}」`,
      "吊销 API 密钥失败",
    );
  const onCreateInv = (e: FormEvent) =>
    sub(
      e,
      s.invEmail.trim(),
      "inv",
      async (id) => {
        const r = await api.createInvitation(config, id, {
          email: s.invEmail.trim(),
          role: s.invRole,
        });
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
        await after(loadMembers, `已生成成员邀请链接（${r.invitation.email}）`);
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
      async (id) => {
        const r = await api.createApiKey(config, id, {
          name: s.keyName.trim(),
          role: s.keyRole,
          scopes: s.keyScopes,
          allowedKbIds: s.keyLimited ? s.keyKbIds : undefined,
          expiresAt: expiresIso(s.keyExpiry),
        });
        set({
          secret: r.secretKey,
          ...DEFAULT_KEY,
          modal: "",
        });
        await after(loadKeys, `已创建 API 密钥「${r.apiKey.name}」`);
      },
      "创建 API 密钥失败",
    );
  const isDirty =
    Boolean(workspace) &&
    (s.wsName.trim() !== (workspace?.name ?? "").trim() ||
      s.wsDesc.trim() !== (workspace?.description ?? "").trim());
  useUnsavedChanges(activeView === "settings" && isDirty ? "工作区设置" : null);
  const onSaveWs = (e: FormEvent) =>
    sub(
      e,
      s.wsName.trim() && isDirty,
      "save",
      async (id) => {
        await api.updateWorkspace(config, id, {
          name: s.wsName.trim(),
          description: s.wsDesc.trim() || undefined,
        });
        await refreshAuth();
        await after(
          () => Promise.resolve(onWorkspaceUpdated?.()),
          "工作区信息已更新",
        );
      },
      "更新工作区信息失败",
    );
  const onTransfer = () => {
    const t = s.xferTarget;
    if (!workspace || !t) return;
    void run(
      async () => {
        await api.transferWorkspaceOwnership(config, workspace.id, {
          targetMemberId: t.id,
          demoteSelfTo: s.xferDemote,
        });
        set({ xferTarget: null });
        await after(
          () => Promise.all([refreshAuth(), loadMembers()]),
          `已将工作区所有权转让给 ${t.email}`,
        );
      },
      "转让所有权失败",
      "xfer",
    );
  };
  const onDeleteWs = () =>
    workspace &&
    void run(
      async () => {
        await api.deleteWorkspace(config, workspace.id);
        set({ modal: "", delSlug: "" });
        await refreshAuth();
        await onWorkspaceDeleted?.();
        onNotify(`已永久删除工作区「${workspace.name}」`, "info");
      },
      "删除工作区失败",
      "del",
    );

  const wsTitle = workspace?.name ?? "默认工作区";
  const totalPages = Math.max(1, s.auditMeta?.totalPages ?? 1);
  const rfBtn = (on: boolean, click: () => void) => (
    <Button variant="outline" size="sm" disabled={on} onClick={click}>
      {ic(L.RefreshCw, 13, on ? "animate-spin" : "")}刷新
    </Button>
  );
  const banner = (
    id: string,
    lead: string,
    code: string,
    copyTxt: string,
    closeAria: string,
    onClose: () => void,
  ) => (
    <div
      data-agent-hidden
      className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-ok-border bg-ok-bg px-6 py-3 text-[13px] text-ok"
    >
      <div className="min-w-0 flex-1 break-all">
        <strong>{lead}</strong>{" "}
        <code className="rounded-[5px] border border-ok-border bg-surface px-1.5 py-0.5 font-mono text-xs text-foreground">
          {code}
        </code>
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
    if (s.loadError && (activeView === "members" || activeView === "api-keys"))
      return (
        <>
          <PS.PageHeader
            title={activeView === "members" ? "成员与权限" : "API 密钥"}
          />
          <PS.PageState
            title={
              activeView === "members"
                ? "未能加载成员与邀请"
                : "未能加载 API 密钥"
            }
            description={s.loadError}
            retry={() =>
              void (activeView === "members" ? loadMembers() : loadKeys())
            }
          />
        </>
      );
    if (activeView === "members") {
      const rows = s.members.map((m) => {
        const canEdit = can.mem && callerW >= ROLE_WEIGHT[m.role];
        const canXfer = can.xfer && m.role !== "owner" && m.userId !== user?.id;
        return tr(
          m.id,
          <div className="flex min-w-0 max-w-[240px] items-center gap-2.5 @max-[920px]:max-w-none">
            <Avatar size="sm" className="shrink-0">
              <AvatarFallback className="bg-accent font-mono text-xs font-semibold text-accent-foreground">
                {formatInitials(m.name, m.email || m.userId)}
              </AvatarFallback>
            </Avatar>
            <span
              className="truncate text-[13.5px] font-medium text-foreground"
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
            className="block min-w-0 max-w-[260px] truncate @max-[920px]:max-w-none @max-[920px]:overflow-visible @max-[920px]:whitespace-normal @max-[920px]:wrap-anywhere"
            title={m.email}
          >
            {m.email}
          </span>,
          canEdit ? (
            sel(
              memberRoles,
              m.role,
              (r) => onRoleChange(m, r),
              `修改 ${m.email} 的角色`,
              "h-8 w-[140px] border-transparent bg-transparent hover:border-border hover:bg-surface focus-visible:border-primary",
            )
          ) : (
            <Badge variant={roleVar(m.role)}>{RL[m.role] ?? m.role}</Badge>
          ),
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
          allowed={can.mem}
          icon={L.Users}
          title="成员与权限"
          count={s.members.length}
          meta={wsTitle}
          actions={
            <>
              {rfBtn(s.loadingMembers, () => void loadMembers())}
              {inviteRoles.length > 0 && (
                <Button size="sm" onClick={() => set({ modal: "inv" })}>
                  {ic(L.UserPlus, 14)}邀请成员
                </Button>
              )}
            </>
          }
        >
          {s.createdInv &&
            banner(
              "invite-link",
              `邀请链接已生成（仅展示一次，受邀人 ${s.createdInv.email} · ${RL[s.createdInv.role]}）：`,
              s.createdInv.url,
              "复制邀请链接",
              "关闭邀请链接横幅",
              () => set({ createdInv: null }),
            )}
          <ScrollArea className="min-h-0 flex-1 bg-surface">
            <DataTable
              cols={COLS.mem}
              loading={s.loadingMembers}
              rows={rows}
              empty={
                !s.members.length && (
                  <div className={EMPTY_CLS}>
                    当前工作区暂无成员，可邀请同事并分配角色。
                  </div>
                )
              }
            />
            {s.invites.length > 0 && (
              <div className="border-t border-border">
                <div className="flex items-center justify-between border-b border-border-subtle bg-surface-subtle px-6 py-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold tabular-nums text-text-secondary">
                    {ic(L.Mail, 13, "text-muted-foreground")}待接受邀请 (
                    {s.invites.length})
                  </span>
                  <span className="text-xs text-muted-foreground">
                    邀请链接有效期 7 天，接受后自动加入成员列表
                  </span>
                </div>
                <DataTable
                  cols={COLS.inv}
                  hideHeader
                  rows={s.invites.map((it) =>
                    tr(
                      it.id,
                      <span
                        className="block min-w-0 max-w-[280px] truncate @max-[920px]:max-w-none @max-[920px]:overflow-visible @max-[920px]:whitespace-normal @max-[920px]:wrap-anywhere"
                        title={it.email}
                      >
                        {it.email}
                      </span>,
                      <Badge variant="secondary">
                        {RL[it.role] ?? it.role}
                      </Badge>,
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
          </ScrollArea>
        </SubView>
      );
    }

    if (activeView === "api-keys") {
      const rows = s.apiKeys.map((k) => {
        const n = k.allowedKbIds?.length ?? 0;
        return tr(
          k.id,
          <>
            <div
              className="max-w-[220px] truncate text-[13.5px] font-medium text-foreground @max-[920px]:max-w-none"
              title={k.name}
            >
              {k.name}
            </div>
            <div className={`${MONO_XS} text-muted-foreground`}>
              {k.prefix}...
            </div>
          </>,
          <Badge variant={roleVar(k.role)}>{RL[k.role] ?? k.role}</Badge>,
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
          count={s.apiKeys.length}
          meta={`${wsTitle} · REST / MCP / CLI 鉴权凭据`}
          actions={
            <>
              {sourceKb ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="max-w-56 text-accent-foreground"
                  onClick={() => onOpenKbIntegrations(sourceKb.id)}
                >
                  {ic(L.ArrowLeft)}
                  <span className="truncate">返回{sourceKb.name}接入配置</span>
                </Button>
              ) : (
                kbs.length > 0 && (
                  <Menu.DropdownMenu>
                    <Menu.DropdownMenuTrigger className="h-8 w-auto shrink-0 gap-1.5 whitespace-nowrap rounded-[6px] border border-border bg-surface px-2.5 text-[13px] text-foreground hover:border-border-strong hover:bg-surface-subtle">
                      MCP 与 CLI {ic(L.ChevronDown)}
                    </Menu.DropdownMenuTrigger>
                    <Menu.DropdownMenuContent>
                      {kbs.map((kb) => (
                        <Menu.DropdownMenuItem
                          key={kb.id}
                          onSelect={() => onOpenKbIntegrations(kb.id)}
                        >
                          {kb.name}
                        </Menu.DropdownMenuItem>
                      ))}
                    </Menu.DropdownMenuContent>
                  </Menu.DropdownMenu>
                )
              )}
              {rfBtn(s.loadingKeys, () => void loadKeys())}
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
              "新密钥明文（仅展示一次，请立即保存）：",
              s.secret,
              "复制密钥",
              "关闭密钥明文横幅",
              () => set({ secret: null }),
            )}
          <ScrollArea className="min-h-0 flex-1 bg-surface">
            <DataTable
              cols={COLS.key}
              loading={s.loadingKeys}
              rows={rows}
              empty={
                !s.apiKeys.length && (
                  <div className={EMPTY_CLS}>
                    当前工作区尚未创建 API 密钥，点击右上角「创建 API
                    密钥」生成。
                  </div>
                )
              }
            />
          </ScrollArea>
        </SubView>
      );
    }

    if (activeView === "audit") {
      const entry = s.auditEntry;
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
      };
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
          count={s.auditMeta?.total ?? s.auditLogs.length}
          meta={`${wsTitle} · 全链路 Request ID & Trace ID`}
          actions={rfBtn(s.loadingAudit, loadAudit)}
        >
          <PS.PageToolbar
            left={
              <>
                <InputGroup className="h-8 w-[240px] bg-surface max-[640px]:w-full">
                  {ic(L.Search, 13, "shrink-0 text-muted-foreground")}
                  <Input
                    aria-label="搜索审计日志"
                    className="h-8 text-[12.5px]"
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
                  "h-8 w-[112px] bg-surface text-[12.5px]",
                )}
                {sel(
                  AUDIT_ROLE_OPTS,
                  s.auditRole,
                  (auditRole) => set({ auditRole, auditPage: 1 }),
                  "按角色筛选",
                  "h-8 w-[108px] bg-surface text-[12.5px]",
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
          {s.auditError ? (
            <PS.PageState
              title="未能加载审计记录"
              description={s.auditError}
              retry={loadAudit}
            />
          ) : s.loadingAudit ? (
            <PS.PageLoading variant="table" label="正在加载审计记录" />
          ) : !s.auditLogs.length ? (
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
            <ScrollArea className="@container min-h-0 flex-1 bg-surface">
              <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_130px_16px] items-center gap-6 border-b border-border bg-surface-subtle px-7 py-2.5 text-xs font-medium text-muted-foreground @max-[800px]:hidden">
                <span>操作</span>
                <span>操作人</span>
                <span>对象</span>
                <span>操作时间</span>
              </div>
              <div className="divide-y divide-border-subtle">
                {s.auditLogs.map((l) => (
                  <Button
                    variant="ghost"
                    key={l.id}
                    className="grid h-auto w-full grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_130px_16px] items-center gap-x-6 gap-y-1 rounded-none px-7 py-3 text-left font-normal hover:bg-surface-subtle @max-[800px]:grid-cols-[minmax(0,1fr)_auto] @max-[800px]:gap-x-2 @max-[800px]:px-4"
                    onClick={() => set({ auditEntry: l })}
                  >
                    <span
                      className="min-w-0 truncate text-sm font-semibold text-foreground"
                      title={auditLabel(l.action)}
                    >
                      {auditLabel(l.action)}
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5 @max-[800px]:col-start-1 @max-[800px]:row-start-2">
                      <span
                        className="truncate text-[13px] text-text-secondary"
                        title={actor(l)}
                      >
                        {actor(l)}
                      </span>
                      <span className="truncate text-xs text-muted-foreground @max-[800px]:hidden">
                        {RL[l.actorRole]} · {AL[l.authType ?? "api_key"]}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5 @max-[800px]:col-span-2 @max-[800px]:flex-row @max-[800px]:gap-2">
                      <span className="shrink-0 text-[13px] text-text-secondary">
                        {targets[l.resourceType] ?? l.resourceType}
                      </span>
                      <span
                        className="truncate text-xs text-muted-foreground"
                        title={resource(l) ?? undefined}
                      >
                        {resource(l)}
                      </span>
                    </span>
                    <time
                      dateTime={l.createdAt}
                      title={new Date(l.createdAt).toLocaleString()}
                      className="text-[13px] tabular-nums text-muted-foreground @max-[800px]:col-start-2 @max-[800px]:row-start-1"
                    >
                      {formatRelativeTime(l.createdAt)}
                    </time>
                    <L.ChevronRight
                      size={15}
                      className="text-muted-foreground @max-[800px]:hidden"
                      aria-hidden
                    />
                  </Button>
                ))}
              </div>
            </ScrollArea>
          )}
          <Dlg.Dialog
            open={!!entry}
            onOpenChange={(o) => !o && set({ auditEntry: null })}
          >
            <Dlg.DialogBackdrop />
            {entry && (
              <Dlg.DialogContent className="max-w-lg">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <Dlg.DialogTitle>
                      {auditLabel(entry.action)}
                    </Dlg.DialogTitle>
                    <Dlg.DialogDescription className="tabular-nums">
                      {wsTitle} · {new Date(entry.createdAt).toLocaleString()}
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
                      ["操作人", actor(entry)],
                      ["认证方式", AL[entry.authType ?? "api_key"]],
                      ["工作区角色", RL[entry.actorRole]],
                      ["操作标识", entry.action],
                      [
                        "资源类型",
                        targets[entry.resourceType] ?? entry.resourceType,
                      ],
                      ["资源 ID", entry.resourceId],
                      ["Request ID", entry.requestId],
                      ["Trace ID", entry.traceId],
                    ] as const
                  ).map(
                    ([label, value]) =>
                      value && (
                        <div
                          className="grid grid-cols-[82px_minmax(0,1fr)_auto] items-center gap-2 py-2.5 text-[13px]"
                          key={label}
                        >
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="wrap-anywhere text-foreground">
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
          {!s.auditError && s.auditLogs.length > 0 && (
            <AuditFooter s={s} set={set} totalPages={totalPages} />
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
          can.upd ? (
            <>
              {isDirty && <Badge variant="warning">未保存修改</Badge>}
              <Button
                type="submit"
                form="workspace-settings-form"
                size="sm"
                disabled={s.busy === "save" || !isDirty || !s.wsName.trim()}
              >
                {ic(L.Save)}
                {s.busy === "save" ? "保存中..." : "保存修改"}
              </Button>
            </>
          ) : (
            <Badge variant="secondary">只读视图</Badge>
          )
        }
      >
        <PS.PageSettingBody>
          <form
            id="workspace-settings-form"
            className="flex flex-col gap-9"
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
                  value={s.wsName}
                  onValueChange={(wsName) => set({ wsName })}
                  disabled={!can.upd}
                  required
                />
              </Row>
              <Row
                label="工作区 Slug"
                description="工作区唯一标识，删除工作区时需输入该标识进行二次校验。"
              >
                <code className="font-mono text-[13px] text-foreground">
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
                  rows={3}
                  value={s.wsDesc}
                  onValueChange={(wsDesc) => set({ wsDesc })}
                  disabled={!can.upd}
                  placeholder="沉淀团队架构设计、产品文档与核心代码知识库..."
                />
              </Row>
            </Section>
          </form>
          {workspace && (
            <Section
              title="用量与配额（近 30 天）"
              description="统计当前工作区近 30 天的模型调用次数、Token 消耗及月度配额使用状态。"
              actions={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="刷新工作区用量统计"
                  disabled={s.loadingUsage}
                  onClick={loadUsage}
                >
                  {ic(L.RefreshCw, 13, s.loadingUsage ? "animate-spin" : "")}
                </Button>
              }
            >
              <UsageRows s={s} />
            </Section>
          )}
          {can.del && workspace && (
            <Section
              title="危险操作"
              description="以下操作仅工作区所有者可执行，删除后数据不可恢复。"
            >
              <Row
                label="删除当前工作区"
                description={`永久删除「${workspace.name}」及其下属全部知识库、文档、原始资料、成员与 API 密钥。`}
                className="[&>div:first-child>div:first-child]:text-err"
              >
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-err-border text-err hover:border-[#F97066] hover:bg-err-bg hover:text-err"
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

  const isKeyDlg = s.modal === "key";
  const alert = s.confirm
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
            sel(DEMOTE_OPTS, s.xferDemote, (xferDemote) => set({ xferDemote })),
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
                <code className="rounded-[5px] border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-xs text-foreground">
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

  return (
    <PS.PageShell>
      {renderPage()}

      <Dlg.Dialog
        open={s.modal === "inv" || isKeyDlg}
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
          <AD.AlertDialogTitle>{alert?.title ?? ""}</AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            {alert?.desc ?? ""}
          </AD.AlertDialogDescription>
          {alert?.body}
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose disabled={alert?.busy}>
              取消
            </AD.AlertDialogClose>
            {alert?.busy !== undefined ? (
              <Button
                variant="destructive"
                size="sm"
                disabled={alert.busy || alert.disabled}
                data-agent-confirm={alert.agent}
                onClick={alert.confirm}
              >
                {alert.busy && ic(L.Loader2, 13, "animate-spin")}
                {alert.busy ? alert.busyLabel : alert.label}
              </Button>
            ) : (
              <AD.AlertDialogClose
                value="confirm"
                destructive
                data-agent-confirm={alert?.agent ?? ""}
                onClick={() => alert?.confirm()}
              >
                {alert?.label ?? "确认"}
              </AD.AlertDialogClose>
            )}
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </PS.PageShell>
  );
}
