import { API_KEY_SCOPES } from "@okf-kb/shared";
import * as L from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useReducer } from "react";
import * as api from "@/api";
import * as PS from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Coll from "@/components/ui/collapsible";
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
import * as Tip from "@/components/ui/tooltip";
import { useAuth, usePermissions } from "@/lib/auth-context";
import type { GovernanceSubView } from "@/lib/router";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import { formatRelativeTime, localizeAuditAction } from "@/utils/markdown";

interface ProjectGovernanceViewProps {
  config: T.ApiConfig;
  workspace: T.Workspace | null;
  kbs: T.KnowledgeBase[];
  activeView: GovernanceSubView;
  onOpenKbIntegrations?: () => void;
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

const ROLE_W = { owner: 4, admin: 3, editor: 2, viewer: 1 } as const;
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
  expired: "font-medium text-[#B42318]",
  soon: "font-medium text-[#9A4A00]",
  muted: "text-[#6B7280]",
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
  "kb:read": "读取知识库、文档、检索与智能问答",
  "kb:write": "创建/编辑知识库、文档与原始资料",
  "kb:compile": "触发知识编译与校验任务",
  "kb:admin": "删除知识库及其存储",
  "sync:manage": "管理外部同步连接并触发同步",
  "audit:read": "查询项目审计日志",
  "workspace:admin": "管理成员、邀请、API 密钥与项目信息",
  "workspace:owner": "删除项目或转让所有权",
};
const EXTRA_AUDIT: Record<string, string> = {
  "workspace.update": "更新项目配置",
  "workspace.delete": "删除项目空间",
  "workspace.transfer_ownership": "转让项目所有权",
  "member.invite_create": "发送成员邀请",
  "member.invite_accept": "成员接受邀请",
  "member.invite_revoke": "撤销成员邀请",
};
const KEY_PRESETS: readonly Opt<T.RbacRole>[] = [
  ["editor", "Cursor IDE"],
  ["editor", "Claude Code"],
  ["editor", "Codex CLI"],
  ["admin", "CI 流水线"],
  ["viewer", "只读集成"],
];

const ROW_CLS = "group border-[#ECEEF2] hover:bg-[#F8FAFC]";
const MONO_N = "font-mono text-[12px] tabular-nums";
const MONO_M = `${MONO_N} text-[#6B7280]`;
const MONO_XS = "font-mono text-[11.5px] tabular-nums";
const REVEAL =
  "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 data-open:opacity-100 max-[860px]:opacity-100";
const EMPTY_CLS = "py-14 text-center text-[13px] text-[#6B7280]";
const DAY_MS = 86_400_000;

const COLS = {
  mem: [
    ["成员", "min-w-[180px] pl-6", "pl-6"],
    ["邮箱", "min-w-[200px]", "font-mono text-[12px] text-[#6B7280]"],
    ["RBAC 角色", "w-[168px]"],
    ["加入时间", "w-[120px]", MONO_M],
    ["操作", "w-[68px] pr-6 text-right", "pr-6"],
  ] as Col[],
  inv: [
    ["e", "", "min-w-[200px] pl-6 font-mono text-[12.5px] text-[#0F0F10]"],
    ["r", "", "w-[116px]"],
    ["x", "", `w-[176px] ${MONO_N}`],
    ["t", "", `w-[120px] ${MONO_M}`],
    ["a", "", "w-[68px] pr-6"],
  ] as Col[],
  key: [
    ["密钥名称", "min-w-[170px] pl-6", "pl-6"],
    ["角色", "w-[104px]"],
    ["权限范围 (Scopes)", "min-w-[190px]"],
    ["知识库范围", "w-[112px]", `${MONO_N} text-[#4B5563]`],
    ["最近使用", "w-[108px]", MONO_M],
    ["有效期", "w-[144px]", MONO_N],
    ["操作", "w-[64px] pr-6 text-right", "pr-6"],
  ] as Col[],
  audit: [
    ["时间", "w-[104px] pl-6", `pl-6 ${MONO_M}`],
    ["操作主体", "min-w-[180px]"],
    ["操作动作", "min-w-[160px]"],
    ["目标资源", "min-w-[160px]", "max-w-[200px] truncate text-[12.5px]"],
    ["角色", "w-[96px]"],
    [
      "Request ID",
      "w-[128px]",
      `max-w-[128px] truncate ${MONO_XS} text-[#6B7280]`,
    ],
    ["Trace ID", "w-[128px] pr-6 text-right", `pr-6 ${MONO_XS}`],
  ] as Col[],
};

const tr = (key: string, ...cells: ReactNode[]): RowData => ({ key, cells });
const roleVar = (r: T.RbacRole) =>
  r === "owner" ? ("accent" as const) : ("secondary" as const);
const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;
const toggleArr = <V,>(a: V[], v: V, on: boolean) =>
  on ? (a.includes(v) ? a : [...a, v]) : a.filter((x) => x !== v);
const auditLabel = (a: string) => EXTRA_AUDIT[a] ?? localizeAuditAction(a);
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

const initials = (m: T.WorkspaceMember) => {
  const s = (m.name || m.email || m.userId).trim();
  const p = s.split(/[\s@._-]+/).filter(Boolean);
  return (
    p.length >= 2 ? p[0][0] + p[1][0] : s.slice(0, 2) || "?"
  ).toUpperCase();
};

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
              "bg-[#FAFAFB] hover:bg-[#FAFAFB]",
              !p.loading && "border-b border-[#EAECEF]",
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
      <Tbl.TableBody>
        {list.map((r) => (
          <Tbl.TableRow key={r.key} className={p.loading ? undefined : ROW_CLS}>
            {r.cells.map((node, i) => (
              <Tbl.TableCell
                key={p.cols[i][0]}
                className={
                  p.loading
                    ? cn(i === 0 && "pl-6", i === p.cols.length - 1 && "pr-6")
                    : p.cols[i][2]
                }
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
        <Badge key={s} variant="accent" className="font-mono text-[11px]">
          {s}
        </Badge>
      ))}
      {scopes.length > 3 && (
        <Hover.HoverCard openDelay={150} closeDelay={100}>
          <Hover.HoverCardTrigger asChild>
            <button
              type="button"
              aria-label={`查看全部 ${scopes.length} 项权限范围`}
              className="inline-flex cursor-pointer items-center rounded-full border border-[#EAECEF] bg-[#F3F4F6] px-2 py-0.5 font-mono text-[11px] font-medium text-[#4B5563] outline-none hover:bg-[#E5E7EB] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF]"
            >
              +{scopes.length - 3}
            </button>
          </Hover.HoverCardTrigger>
          <Hover.HoverCardContent align="start" className="w-[264px] p-3">
            <div className="mb-2 text-[12px] font-semibold text-[#0F0F10]">
              已授予权限 ({scopes.length})
            </div>
            <div className="flex flex-col gap-1.5">
              {scopes.map((s) => (
                <div key={s} className="flex flex-col text-[11.5px]">
                  <span className="font-mono font-medium text-[#0F0F10]">
                    {s}
                  </span>
                  <span className="text-[#6B7280]">{SCOPE_DESC[s]}</span>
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
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 bg-white px-6 py-16 text-center">
          <span className="flex size-10 items-center justify-center rounded-xl bg-[#F3F4F6] text-[#6B7280]">
            {ic(L.ShieldAlert, 20)}
          </span>
          <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
            无权访问「{p.title}」
          </h2>
          <p className="m-0 max-w-sm text-[13px] text-[#6B7280]">
            当前项目角色缺少该模块的访问权限，请切换其他治理模块或联系项目所有者调整角色。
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
        meta={<span className="text-[12px] text-[#6B7280]">{p.meta}</span>}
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
  invRole: "editor" as T.InvitationRole,
  createdInv: null as {
    email: string;
    role: T.InvitationRole;
    url: string;
  } | null,
  confirm: null as ConfirmSpec | null,
  xferTarget: null as T.WorkspaceMember | null,
  xferDemote: "admin" as "admin" | "editor",
  secret: null as string | null,
  keyName: "",
  keyRole: "editor" as T.RbacRole,
  keyAdv: false,
  keyScopes: [] as T.ApiKeyScope[],
  keyKbIds: [] as string[],
  keyExpiry: "90d" as Expiry,
  copiedId: null as string | null,
  auditLogs: [] as T.AuditLog[],
  auditMeta: null as T.PaginationMeta | null,
  loadingAudit: false,
  auditError: null as string | null,
  auditPage: 1,
  auditSize: 25,
  auditQ: "",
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
        <span className="text-[12.5px] text-[#6B7280]">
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
    ["向量", m.get("embedding") ?? 0],
  ];
  if ((m.get("rerank") ?? 0) > 0) kinds.push(["重排", m.get("rerank") ?? 0]);
  const sep = (t: string) => (
    <span className="text-[#D1D5DB]" aria-hidden>
      {t}
    </span>
  );
  const fm = "font-mono font-medium tabular-nums";
  return (
    <>
      <Row
        label="调用与 Token 消耗"
        description="包含知识编译、智能问答与向量检索产生的累计调用与 Token。"
      >
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[#0F0F10]">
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
            <span className="text-[#4B5563]">无限制</span>
          ) : (
            <>
              <span className="font-mono tabular-nums text-[#0F0F10]">
                {fmtTok(u.totalTokens)} / {fmtTok(u.monthlyQuotaTokens)} tokens
              </span>
              {u.quotaExceeded && (
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#B42318]">
                  <span
                    className="size-1.5 rounded-full bg-[#D92D20]"
                    aria-hidden
                  />
                  已超额
                </span>
              )}
            </>
          )}
        </div>
      </Row>
      <Row
        label="类型分布"
        description="按编译、问答与向量分别汇总 Token 消耗。"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12.5px] tabular-nums text-[#4B5563]">
          {kinds.map(([l, tok], i) => (
            <span key={l} className="inline-flex items-center gap-2">
              {i > 0 && sep("/")}
              <span>
                {l}{" "}
                <strong className="font-medium text-[#0F0F10]">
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
    <div className="flex h-[48px] shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[#EAECEF] bg-[#FAFAFB] px-6 max-[860px]:h-auto max-[860px]:px-4 max-[860px]:py-2">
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
          "h-7 w-[104px] bg-white text-[12px]",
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
  callerW: number;
  memberRoles: Opt<T.RbacRole>[];
  kbs: T.KnowledgeBase[];
}) {
  const { s, set, callerW, memberRoles, kbs } = p;
  const hasAdv = s.keyScopes.length > 0 || s.keyKbIds.length > 0;
  const kbTxt =
    s.keyKbIds.length > 0 ? `${s.keyKbIds.length} 个知识库` : "全部知识库";
  const grp = (
    title: string,
    cls: string,
    items: ReactNode[],
    empty?: string,
  ) => (
    <div className="flex flex-col gap-1">
      <div className="text-[12px] font-semibold text-[#0F0F10]">{title}</div>
      {items.length ? (
        <div className={cls}>{items}</div>
      ) : (
        <span className="text-[12px] text-[#6B7280]">{empty}</span>
      )}
    </div>
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {KEY_PRESETS.filter(([r]) => ROLE_W[r] <= callerW).map(
          ([role, label]) => (
            <Button
              key={label}
              type="button"
              variant={s.keyName === label ? "secondary" : "outline"}
              size="xs"
              className="h-6 rounded-full px-2.5 text-[11.5px] font-normal"
              onClick={() => set({ keyName: label, keyRole: role })}
            >
              {label}
            </Button>
          ),
        )}
      </div>
      {fld(
        "dialogKeyName",
        "密钥名称",
        <Input
          value={s.keyName}
          onValueChange={(keyName) => set({ keyName })}
          placeholder="点选上方常用用途或自定义名称"
          required
        />,
      )}
      <div className="grid grid-cols-2 gap-3">
        {fld(
          "dialogKeyRole",
          "权限角色",
          sel(memberRoles, s.keyRole, (keyRole) => set({ keyRole })),
        )}
        {fld(
          "dialogKeyExpiry",
          "有效期",
          sel(EXP_OPTS, s.keyExpiry, (keyExpiry) => set({ keyExpiry })),
        )}
      </div>
      <Coll.Collapsible
        open={s.keyAdv}
        onOpenChange={(keyAdv) => set({ keyAdv })}
        className="border-0 bg-transparent"
      >
        <Coll.CollapsibleTrigger className="justify-between rounded-[8px] px-0 py-1.5 text-[12.5px] font-medium text-[#0F0F10] hover:bg-transparent hover:text-[#1B5FD6]">
          <span>
            细粒度权限范围与知识库白名单
            {hasAdv
              ? `（已选 ${s.keyScopes.length} 项 Scope · ${kbTxt}）`
              : "（默认继承角色全权限）"}
          </span>
          {ic(
            L.ChevronDown,
            14,
            cn("transition-transform", s.keyAdv && "rotate-180"),
          )}
        </Coll.CollapsibleTrigger>
        <Coll.CollapsiblePanel className="flex max-h-[260px] flex-col gap-3.5 overflow-y-auto border-t border-[#F1F2F4] bg-transparent px-0 pt-3 pb-1">
          {grp(
            "Scopes 限制（留空默认授予所选角色的全部权限）",
            "grid grid-cols-2 gap-x-2 gap-y-0.5 max-[520px]:grid-cols-1",
            API_KEY_SCOPES.map((sc) => (
              <label
                key={sc}
                className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-[#F8FAFC]"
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
                <span className="min-w-0">
                  <span className="block font-mono text-[11.5px] font-medium text-[#0F0F10]">
                    {sc}
                  </span>
                  <span className="block text-[11px] text-[#6B7280]">
                    {SCOPE_DESC[sc]}
                  </span>
                </span>
              </label>
            )),
          )}
          {grp(
            "知识库白名单（留空默认可访问项目内全部知识库）",
            "flex flex-col gap-0.5",
            kbs.map((kb) => (
              <label
                key={kb.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-[12.5px] text-[#0F0F10] hover:bg-[#F8FAFC]"
              >
                <Checkbox
                  checked={s.keyKbIds.includes(kb.id)}
                  onCheckedChange={(c) =>
                    set((x) => ({
                      keyKbIds: toggleArr(x.keyKbIds, kb.id, Boolean(c)),
                    }))
                  }
                />
                <span className="truncate">{kb.name}</span>
              </label>
            )),
            "当前项目暂无知识库。",
          )}
        </Coll.CollapsiblePanel>
      </Coll.Collapsible>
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
  const { role: wsRole, hasPermission } = usePermissions(workspace?.id);
  const callerW = ROLE_W[wsRole ?? "viewer"];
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
    () => ROLE_OPTS.filter(([r]) => ROLE_W[r] <= callerW),
    [callerW],
  );
  const inviteRoles = useMemo(
    () => INV_OPTS.filter(([r]) => ROLE_W[r] <= callerW),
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
      if (lk) set({ [lk]: true });
      return fn()
        .catch((e: unknown) => onNotify(errMsg(e, fb), "error"))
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
          api
            .listInvitations(config, workspace.id)
            .catch((): T.WorkspaceInvitation[] => []),
        ]);
        set({
          members: d.members ?? [],
          invites: ls.filter((i) => !i.acceptedAt && !i.revokedAt),
        });
      },
      "加载项目成员失败",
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

  const loadAudit = useCallback(() => {
    if (!workspace || !can.audit)
      return set({ auditLogs: [], auditMeta: null });
    set({ loadingAudit: true, auditError: null });
    void api
      .listAuditLogs(config, workspace.id, {
        page: s.auditPage,
        pageSize: s.auditSize,
      })
      .then(
        (r) =>
          set({
            auditLogs: r.logs,
            auditMeta: r.pagination ?? null,
            loadingAudit: false,
          }),
        (e: unknown) =>
          set({
            auditLogs: [],
            auditMeta: null,
            loadingAudit: false,
            auditError: errMsg(e, "加载审计日志失败"),
          }),
      );
  }, [workspace, can.audit, config, s.auditPage, s.auditSize]);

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
    set({ auditPage: 1 });
    void loadMembers();
    void loadKeys();
  }, [workspace?.id, loadMembers, loadKeys]);
  useEffect(() => {
    if (activeView === "settings") loadUsage();
  }, [activeView, loadUsage]);
  useEffect(() => {
    loadAudit();
  }, [loadAudit]);

  const filteredLogs = useMemo(() => {
    const q = s.auditQ.trim().toLowerCase();
    return s.auditLogs.filter(
      (l) =>
        (s.auditAuth === "all" || (l.authType ?? "api_key") === s.auditAuth) &&
        (s.auditRole === "all" || l.actorRole === s.auditRole) &&
        (!q ||
          `${l.actorEmail ?? ""} ${l.actorKeyId ?? ""} ${l.actorUserId ?? ""} ${l.action} ${auditLabel(l.action)} ${l.resourceType} ${l.resourceId ?? ""} ${l.requestId ?? ""} ${l.traceId ?? ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [s.auditLogs, s.auditQ, s.auditAuth, s.auditRole]);

  const hasFilter =
    Boolean(s.auditQ.trim()) || s.auditAuth !== "all" || s.auditRole !== "all";
  const resetFilter = () =>
    set({ auditQ: "", auditAuth: "all", auditRole: "all" });
  const copy = async (id: string, val: string) => {
    await navigator.clipboard.writeText(val);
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
      "该成员将失去当前项目的访问权限（系统自动保护最后一位所有者不被误删）。",
      "确认移除",
      `从项目中移除成员 ${m.email}`,
      (id) => api.removeWorkspaceMember(config, id, m.id),
      loadMembers,
      `已移除成员 ${m.email}`,
      "移除成员失败",
    );
  const askRevokeInv = (it: T.WorkspaceInvitation) =>
    ask(
      `撤销对「${it.email}」的邀请？`,
      "撤销后原有邀请链接将立即失效，对方无法再通过该链接加入项目。",
      "确认撤销",
      `撤销发送给 ${it.email} 的项目邀请`,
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
          invRole: "editor",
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
  const onCreateKey = (e: FormEvent) =>
    sub(
      e,
      s.keyName.trim() && s.busy !== "key",
      "key",
      async (id) => {
        const r = await api.createApiKey(config, id, {
          name: s.keyName.trim(),
          role: s.keyRole,
          scopes: s.keyScopes.length ? s.keyScopes : undefined,
          allowedKbIds: s.keyKbIds.length ? s.keyKbIds : undefined,
          expiresAt: expiresIso(s.keyExpiry),
        });
        set({
          secret: r.secretKey,
          keyName: "",
          keyScopes: [],
          keyKbIds: [],
          keyExpiry: "90d",
          keyAdv: false,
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
          "项目信息已更新",
        );
      },
      "更新项目信息失败",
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
          `已将项目所有权转让给 ${t.email}`,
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
        onNotify(`已永久删除项目「${workspace.name}」`, "info");
      },
      "删除项目失败",
      "del",
    );

  const wsTitle = workspace?.name ?? "默认项目";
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
      className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[#9be8ba] bg-[#E6F9EE] px-6 py-3 text-[13px] text-[#007A33]"
    >
      <div className="min-w-0 flex-1 break-all">
        <strong>{lead}</strong>{" "}
        <code className="rounded border border-[#9be8ba] bg-white px-1.5 py-0.5 font-mono text-xs text-[#0F0F10]">
          {code}
        </code>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          variant="outline"
          size="xs"
          className="bg-white"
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
    if (activeView === "members") {
      const rows = s.members.map((m) => {
        const canEdit = can.mem && callerW >= ROLE_W[m.role];
        const canXfer = can.xfer && m.role !== "owner" && m.userId !== user?.id;
        return tr(
          m.id,
          <div className="flex min-w-0 items-center gap-2.5">
            <Avatar size="sm">
              <AvatarFallback className="bg-[#E6F0FF] font-mono text-[10.5px] font-semibold text-[#1B5FD6]">
                {initials(m)}
              </AvatarFallback>
            </Avatar>
            <span className="truncate text-[13.5px] font-medium text-[#0F0F10]">
              {m.name || m.userId}
            </span>
            {user?.id && m.userId === user.id && (
              <Badge variant="secondary">本人</Badge>
            )}
          </div>,
          m.email,
          canEdit ? (
            sel(
              memberRoles,
              m.role,
              (r) => onRoleChange(m, r),
              `修改 ${m.email} 的角色`,
              "h-8 w-[140px] border-transparent bg-transparent hover:border-[#D8DCE3] hover:bg-white focus-visible:border-[#3782FF]",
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
          title="成员与权限 (RBAC)"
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
          <ScrollArea className="min-h-0 flex-1 bg-white">
            <DataTable
              cols={COLS.mem}
              loading={s.loadingMembers}
              rows={rows}
              empty={
                !s.members.length && (
                  <div className={EMPTY_CLS}>
                    当前项目暂无成员记录，点击右上角「邀请成员」即可分配 RBAC
                    权限。
                  </div>
                )
              }
            />
            {s.invites.length > 0 && (
              <div className="border-t border-[#EAECEF]">
                <div className="flex items-center justify-between border-b border-[#EAECEF] bg-[#FAFAFB] px-6 py-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#4B5563]">
                    {ic(L.Mail, 13, "text-[#6B7280]")}待接受邀请 (
                    {s.invites.length})
                  </span>
                  <span className="text-[11.5px] text-[#6B7280]">
                    邀请链接有效期 7 天，接受后自动加入成员列表
                  </span>
                </div>
                <DataTable
                  cols={COLS.inv}
                  hideHeader
                  rows={s.invites.map((it) =>
                    tr(
                      it.id,
                      it.email,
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
            <div className="truncate text-[13.5px] font-medium text-[#0F0F10]">
              {k.name}
            </div>
            <div className={`${MONO_XS} text-[#6B7280]`}>{k.prefix}...</div>
          </>,
          <Badge variant={roleVar(k.role)}>{RL[k.role] ?? k.role}</Badge>,
          <ScopesCell scopes={k.scopes ?? []} />,
          n > 0 ? `${n} 个知识库` : "全部知识库",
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
              {onOpenKbIntegrations && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-[#4B5563] hover:text-[#1B5FD6]"
                  onClick={onOpenKbIntegrations}
                >
                  <span>前往知识库配置 MCP / CLI 接入</span>
                  {ic(L.ArrowRight)}
                </Button>
              )}
              {rfBtn(s.loadingKeys, () => void loadKeys())}
              <Button
                size="sm"
                onClick={() =>
                  set({
                    modal: "key",
                    keyRole: memberRoles.some(([r]) => r === "editor")
                      ? "editor"
                      : (memberRoles[0]?.[0] ?? "viewer"),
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
          <ScrollArea className="min-h-0 flex-1 bg-white">
            <DataTable
              cols={COLS.key}
              loading={s.loadingKeys}
              rows={rows}
              empty={
                !s.apiKeys.length && (
                  <div className={EMPTY_CLS}>
                    当前项目尚未创建 API 密钥，点击右上角「创建 API 密钥」生成。
                  </div>
                )
              }
            />
          </ScrollArea>
        </SubView>
      );
    }

    if (activeView === "audit") {
      const rows = filteredLogs.map((l) => {
        const tid = l.traceId?.trim() || null;
        const ck = `trace-${l.id}`;
        const auth = l.authType ?? "api_key";
        const actor = l.actorEmail || l.actorKeyId || l.actorUserId || "系统";
        return tr(
          l.id,
          <span title={l.createdAt}>{formatRelativeTime(l.createdAt)}</span>,
          <div className="min-w-0">
            <div
              className="max-w-[220px] truncate font-mono text-[12px] text-[#0F0F10]"
              title={actor}
            >
              {actor}
            </div>
            <div className="text-[11px] text-[#9CA3AF]">{AL[auth] ?? auth}</div>
          </div>,
          <Tip.Tooltip>
            <Tip.TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  className="inline-block max-w-[200px] cursor-default truncate text-[13px] font-medium text-[#0F0F10] outline-none"
                >
                  {auditLabel(l.action)}
                </span>
              }
            />
            <Tip.TooltipContent className="font-mono text-[11px]">
              {l.action}
            </Tip.TooltipContent>
          </Tip.Tooltip>,
          <>
            <span className="font-medium text-[#0F0F10]">{l.resourceType}</span>
            {l.resourceId && (
              <span className="font-mono text-[11.5px] text-[#6B7280]">
                {" / "}
                {l.resourceId}
              </span>
            )}
          </>,
          <Badge variant={roleVar(l.actorRole)}>
            {RL[l.actorRole] ?? l.actorRole}
          </Badge>,
          l.requestId ?? "-",
          <div className="flex justify-end">
            {tid ? (
              <Button
                variant="ghost"
                size="xs"
                className="h-6 gap-1.5 px-1.5 font-mono text-[11px] text-[#6B7280] hover:text-[#0F0F10]"
                title={`${tid}（点击复制）`}
                aria-label={`复制 Trace ID ${tid.slice(0, 12)}`}
                onClick={() => void copy(ck, tid)}
              >
                <span>{tid.slice(0, 12)}</span>
                {s.copiedId === ck
                  ? ic(L.Check, 11, "text-[#007A33]")
                  : ic(L.Copy, 11, REVEAL)}
              </Button>
            ) : (
              <span className="text-[#9CA3AF]">-</span>
            )}
          </div>,
        );
      });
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
                <InputGroup className="h-8 w-[240px] bg-white max-[640px]:w-full">
                  {ic(L.Search, 13, "shrink-0 text-[#6B7280]")}
                  <Input
                    aria-label="搜索审计日志"
                    className="h-8 text-[12.5px]"
                    value={s.auditQ}
                    onValueChange={(auditQ) => set({ auditQ })}
                    placeholder="按主体、动作、Trace ID 筛选..."
                  />
                  <InputClear aria-label="清空审计日志搜索">
                    {ic(L.X, 11)}
                  </InputClear>
                </InputGroup>
                {sel(
                  AUTH_OPTS,
                  s.auditAuth,
                  (auditAuth) => set({ auditAuth }),
                  "按认证方式筛选",
                  "h-8 w-[112px] bg-white text-[12.5px]",
                )}
                {sel(
                  AUDIT_ROLE_OPTS,
                  s.auditRole,
                  (auditRole) => set({ auditRole }),
                  "按角色筛选",
                  "h-8 w-[108px] bg-white text-[12.5px]",
                )}
                {hasFilter && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-[#6B7280]"
                    onClick={resetFilter}
                  >
                    重置
                  </Button>
                )}
              </>
            }
          />
          {s.auditError && (
            <div
              role="alert"
              className="shrink-0 border-b border-[#fecdca] bg-[#FEF3F2] px-6 py-2.5 text-[13px] text-[#B42318]"
            >
              {s.auditError}
            </div>
          )}
          <ScrollArea className="min-h-0 flex-1 bg-white">
            <DataTable
              cols={COLS.audit}
              loading={s.loadingAudit}
              rows={rows}
              empty={
                !s.auditLogs.length ? (
                  <div className={EMPTY_CLS}>当前项目暂无治理审计记录。</div>
                ) : !filteredLogs.length ? (
                  <div className="flex flex-col items-center gap-2.5 py-14 text-center text-[13px] text-[#6B7280]">
                    <span>当前页没有符合筛选条件的审计记录。</span>
                    <Button variant="outline" size="xs" onClick={resetFilter}>
                      清空筛选
                    </Button>
                  </div>
                ) : undefined
              }
            />
          </ScrollArea>
          {s.auditLogs.length > 0 && (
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
        title="项目设置"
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
              title="项目基本信息"
              description="管理当前项目空间的名称、简介与只读唯一标识。"
            >
              <Row
                label="项目名称"
                description="用于侧边栏切换器、成员邀请页与审计报告展示。"
              >
                <Input
                  aria-label="项目名称"
                  value={s.wsName}
                  onValueChange={(wsName) => set({ wsName })}
                  disabled={!can.upd}
                  required
                />
              </Row>
              <Row
                label="项目 Slug"
                description="项目空间唯一标识，删除项目时需输入该标识进行二次校验。"
              >
                <code className="font-mono text-[13px] text-[#0F0F10]">
                  {workspace?.slug ?? "-"}
                </code>
              </Row>
              <Row
                label="项目描述"
                description="简要说明该项目空间所属的团队或业务域。"
                align="start"
              >
                <Textarea
                  aria-label="项目描述"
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
              description="统计当前项目空间近 30 天的模型调用次数、Token 消耗及月度配额使用状态。"
              actions={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="刷新项目用量统计"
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
              description="以下操作仅项目所有者可执行，删除后数据不可恢复。"
            >
              <Row
                label="删除当前项目"
                description={`永久删除「${workspace.name}」及其下属全部知识库、文档、原始资料、成员与 API 密钥。`}
                className="[&>div:first-child>div:first-child]:text-[#B42318]"
              >
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-[#FECDCA] text-[#B42318] hover:border-[#F97066] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                    onClick={() => set({ delSlug: "", modal: "del" })}
                  >
                    {ic(L.Trash2)}删除项目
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
          desc: `对方将成为「${workspace?.name ?? "当前项目"}」的新所有者，您的角色将调整为下方所选角色。` as ReactNode,
          label: "确认转让所有权",
          busyLabel: "转让中...",
          busy: s.busy === "xfer",
          disabled: false,
          agent: `将项目 ${workspace?.name ?? ""} 的所有权转让给 ${s.xferTarget.email}`,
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
            title: `永久删除项目「${workspace?.name ?? ""}」？`,
            desc: (
              <>
                此操作将不可逆地删除该项目下的所有知识库、文档、原始资料、成员与
                API 密钥。请输入项目标识{" "}
                <code className="rounded bg-[#F3F4F6] px-1.5 py-0.5 font-mono text-xs text-[#0F0F10]">
                  {workspace?.slug ?? ""}
                </code>{" "}
                以确认删除。
              </>
            ),
            label: "确认永久删除",
            busyLabel: "删除中...",
            busy: s.busy === "del",
            disabled: !workspace || s.delSlug.trim() !== workspace.slug,
            agent: `永久删除项目 ${workspace?.name ?? ""} (${workspace?.slug ?? ""})`,
            body: fld(
              "deleteWorkspaceSlugConfirm",
              "确认项目标识 (Slug)",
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
                {isKeyDlg ? "创建项目 API 密钥" : "邀请项目成员"}
              </Dlg.DialogTitle>
              <Dlg.DialogDescription>
                {isKeyDlg
                  ? "用于 Cursor、Claude Code Remote MCP 或 okfkb CLI 鉴权访问。"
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
                callerW={callerW}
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
                  "授予 RBAC 角色",
                  sel(inviteRoles, s.invRole, (invRole) => set({ invRole })),
                )}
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
                disabled={s.busy === (isKeyDlg ? "key" : "inv")}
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
