import * as L from "lucide-react";
import {
  type ComponentType,
  lazy,
  type MouseEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import { BrandEmblem, LibraryMark } from "@/components/BrandEmblem";
import { ConnectionPopover } from "@/components/ConnectionPopover";
import { WorkspaceFinder } from "@/components/WorkspaceFinder";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  PageNavProvider,
  PageHeader,
  PageLoading,
  type PageLoadingVariant,
  PageState,
  PageShell,
} from "@/components/layout/PageShell";
import * as AD from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button, buttonVariants } from "@/components/ui/button";
import * as C from "@/components/ui/command";
import * as D from "@/components/ui/dialog";
import * as DM from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import * as P from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import * as Sh from "@/components/ui/sheet";
import { notifyToast, Toaster } from "@/components/ui/toast";
import * as Tip from "@/components/ui/tooltip";
import { AuthProvider, useAuth, usePermissions } from "@/lib/auth-context";
import * as R from "@/lib/router";
import { UnsavedContext } from "@/lib/unsaved";
import { cn, formatInitials } from "@/lib/utils";
import type * as T from "@/types";
import * as Auth from "@/views/AuthViews";

const AccountView = lazy(() =>
  import("@/views/AccountView").then((m) => ({ default: m.AccountView })),
);
const CrossKbChatView = lazy(() =>
  import("@/views/CrossKbChatView").then((m) => ({
    default: m.CrossKbChatView,
  })),
);
const KnowledgeBaseDetailView = lazy(() =>
  import("@/views/KnowledgeBaseDetailView").then((m) => ({
    default: m.KnowledgeBaseDetailView,
  })),
);
const KbIntegrationsView = lazy(() =>
  import("@/views/KbIntegrationsView").then((m) => ({
    default: m.KbIntegrationsView,
  })),
);
const KnowledgeBaseListView = lazy(() =>
  import("@/views/KnowledgeBaseListView").then((m) => ({
    default: m.KnowledgeBaseListView,
  })),
);
const ProjectGovernanceView = lazy(() =>
  import("@/views/ProjectGovernanceView").then((m) => ({
    default: m.ProjectGovernanceView,
  })),
);
const PlatformUsersView = lazy(() => import("@/views/PlatformUsersView"));
const SystemMonitorView = lazy(() =>
  import("@/views/SystemMonitorView").then((m) => ({
    default: m.SystemMonitorView,
  })),
);

const CFG_KEY = "okf_kb_api_config_v2";
const WS_KEY = "okf_kb_active_workspace_v1";
const SB_KEY = "okf_kb_sidebar_collapsed_v1";
const ROLES: Record<T.RbacRole, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "编辑者",
  viewer: "只读成员",
};
const MODES = [
  { value: "hybrid", label: "混合库" },
  { value: "docs", label: "文档库" },
  { value: "code", label: "代码库" },
];
const LANGS = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-TW", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];
const CONTENT_START = [
  ["sync", L.Plug, "连接远端知识库", "从飞书、GitLab 等平台同步"],
  ["sources", L.Upload, "添加原始资料", "上传文件、抓取网页或粘贴 Markdown"],
  [
    "exchange",
    L.FolderOpen,
    "导入已有知识包",
    "从 Markdown 目录或 OKF 备份开始",
  ],
  ["wiki", L.FilePenLine, "手写文档", "在空库中创建第一篇文档"],
] as const;
const ACTIVE_JOBS = new Set<T.CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const TRIG =
  "group cursor-pointer outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-sidebar-hover hover:text-[#0F0F10] focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-open:bg-sidebar-hover data-open:text-[#0F0F10]";
const SUB =
  "text-[#5C626E] transition-colors group-hover:text-[#0F0F10] group-data-[open]:text-[#0F0F10]";
const RAIL =
  "relative size-8 rounded-[7px] text-[#5C626E] hover:bg-sidebar-hover hover:text-[#0F0F10]";

type Icon = ComponentType<{
  size?: number;
  className?: string;
  "aria-hidden"?: boolean | "true";
}>;
type SidebarPanel =
  "workspace" | "workspace-admin" | "kb-root" | "kb-ingest" | "kb-governance";
type NavItem = {
  key: string;
  label: string;
  ariaLabel?: string;
  Icon: Icon;
  active: boolean;
  href?: string;
  badge?: ReactNode;
  pending?: number;
  dot?: "blue" | "amber";
  drillIn?: SidebarPanel;
  compact?: boolean;
  onClick: () => void;
};
type Modal = {
  kind: "project" | "kb" | null;
  name: string;
  desc: string;
  start: (typeof CONTENT_START)[number][0];
  mode: T.KnowledgeBaseMode;
  lang: string;
  busy: boolean;
  error?: string;
};
const EMPTY_META: T.KbActivity = {
  hasSources: false,
  qualityCount: 0,
  openRequestCount: 0,
  openFeedbackCount: 0,
  openProposalCount: 0,
  activeJobId: null,
};
const INIT_MODAL: Modal = {
  kind: null,
  name: "",
  desc: "",
  start: "sync",
  mode: "hybrid",
  lang: "zh-CN",
  busy: false,
};

const ico = (I: Icon, size = 14, className?: string) => (
  <I size={size} className={className} aria-hidden="true" />
);
const isPlainLeftClick = (event: MouseEvent<HTMLElement>) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;
function ScopePicker(p: {
  trigger: ReactNode;
  compact: boolean;
  kind: "知识库" | "工作区";
  heading: string;
  items: {
    id: string;
    label: string;
    lead?: ReactNode;
    category?: string;
    role?: T.RbacRole;
    active: boolean;
    onSelect: () => void;
  }[];
  onCreate?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const byId = useMemo(
    () => new Map(p.items.map((it) => [it.id, it])),
    [p.items],
  );
  const commandData = useMemo<C.CommandData>(
    () =>
      p.items.length
        ? [
            {
              type: "group",
              label: p.heading,
              items: p.items.map((it) => {
                const detail = it.role ? ROLES[it.role] : it.category;
                return {
                  value: it.id,
                  label: it.label,
                  keywords: [it.id, it.label, ...(detail ? [detail] : [])],
                };
              }),
            },
          ]
        : [],
    [p.heading, p.items],
  );
  return (
    <P.Popover open={open} onOpenChange={setOpen}>
      {p.trigger}
      <P.PopoverContent
        align="start"
        side={p.compact ? "right" : "bottom"}
        className="w-[min(320px,90vw)] gap-0 overflow-hidden p-0"
        onKeyDownCapture={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <P.PopoverTitle className="sr-only">{p.heading}</P.PopoverTitle>
        <C.Command
          className="h-auto"
          items={commandData}
          onAction={(value) => {
            const it = byId.get(value);
            if (!it) return;
            setOpen(false);
            it.onSelect();
          }}
        >
          <C.CommandInput
            autoFocus
            placeholder={`搜索${p.kind}`}
            aria-label={`搜索${p.kind}`}
          />
          <C.CommandEmpty>没有匹配的{p.kind}</C.CommandEmpty>
          <C.CommandList className="max-h-[min(48vh,360px)]">
            {(state) =>
              state.items.map((entry) => {
                if (
                  typeof entry === "string" ||
                  !("type" in entry) ||
                  entry.type !== "group"
                )
                  return null;
                return (
                  <C.CommandGroup
                    key={entry.label ?? p.heading}
                    heading={entry.label}
                  >
                    {entry.items.map((raw) => {
                      const cmd =
                        typeof raw === "string"
                          ? { value: raw, label: raw }
                          : raw;
                      const it = byId.get(cmd.value);
                      if (!it) return null;
                      const detail = it.role ? ROLES[it.role] : it.category;
                      return (
                        <C.CommandItem
                          key={cmd.value}
                          value={cmd.value}
                          label={cmd.label}
                          keywords={cmd.keywords}
                          className={cn(
                            "cursor-pointer gap-2 rounded-[6px] px-2.5 py-2 text-[13px] text-[#0F0F10] data-highlighted:bg-[#F2F4F7] data-highlighted:text-[#0F0F10]",
                            it.active && "font-medium text-[#1D63DF]",
                          )}
                        >
                          {it.lead}
                          <span
                            className="min-w-0 flex-1 truncate"
                            title={it.label}
                          >
                            {it.label}
                          </span>
                          {detail && (
                            <span className="shrink-0 text-xs text-[#5C626E]">
                              {detail}
                            </span>
                          )}
                          {it.active && ico(L.Check, 14, "text-[#1D63DF]")}
                        </C.CommandItem>
                      );
                    })}
                  </C.CommandGroup>
                );
              })
            }
          </C.CommandList>
        </C.Command>
        {p.onCreate && (
          <div className="border-t border-[#E4E6EB] p-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={() => {
                setOpen(false);
                p.onCreate?.();
              }}
            >
              {ico(L.Plus, 14)}新建{p.kind}
            </Button>
          </div>
        )}
      </P.PopoverContent>
    </P.Popover>
  );
}

const lsGet = (k: string) => {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    window.localStorage.setItem(k, v);
  } catch {
    return;
  }
};
const loadCfg = (): T.ApiConfig => {
  try {
    const p = JSON.parse(lsGet(CFG_KEY) ?? "{}") as Partial<T.ApiConfig>;
    return {
      apiKey: typeof p.apiKey === "string" ? p.apiKey : "",
      serverUrl: typeof p.serverUrl === "string" ? p.serverUrl : "",
    };
  } catch {
    return { apiKey: "", serverUrl: "" };
  }
};

const tipBtn = (
  tip: string,
  cls: string,
  onClick: () => void,
  child: ReactNode,
  side: "right" | "bottom" = "right",
  key?: string,
  ariaLabel?: string,
  navBack?: boolean,
) => (
  <Tip.Tooltip key={key}>
    <Tip.TooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon"
          aria-label={ariaLabel ?? tip}
          data-nav-back={navBack ? "" : undefined}
          className={cls}
          onClick={onClick}
        >
          {child}
        </Button>
      }
    />
    <Tip.TooltipContent side={side}>{tip}</Tip.TooltipContent>
  </Tip.Tooltip>
);

const fallbackPage = (
  title: string,
  msg: string,
  onBack: () => void,
  icon?: ReactNode,
) => (
  <PageShell>
    <PageHeader icon={icon} title={title} />
    <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-white p-8 text-center">
      <p className="m-0 text-sm text-[#5C626E]">{msg}</p>
      <Button variant="outline" size="sm" onClick={onBack}>
        返回知识库列表
      </Button>
    </div>
  </PageShell>
);

function AppContent(p: {
  config: T.ApiConfig;
  route: R.AppRoute;
  navigate: (
    next: R.AppRoute,
    replace?: boolean,
    onProceed?: () => void,
  ) => void;
  onSaveConfig: (next: T.ApiConfig) => void;
}) {
  const { config, route, navigate, onSaveConfig } = p;
  const auth = useAuth();
  const fallbackWsId = auth.workspaces[0]?.id ?? lsGet(WS_KEY) ?? "ws-default";
  const wsId = R.getRouteWsId(route, fallbackWsId);
  const {
    hasPermission: hasP,
    hasAnyPermission: hasAny,
    canCreateWorkspace,
  } = usePermissions(wsId);

  const canGov = hasAny([
    "member:manage",
    "apikey:manage",
    "audit:read",
    "workspace:update",
    "workspace:delete",
  ]);
  const canUsers = auth.principal?.systemRole === "platform_admin";
  const canSys = Boolean(
    canGov ||
    auth.principal?.kind === "dev_fallback" ||
    auth.principal?.systemRole === "platform_admin",
  );
  const canCreateKb = hasP("kb:create");
  const canCompile = hasP("compile:run");
  const canSyncManage = hasP("sync:manage");
  const canQual = hasAny(["page:write", "compile:run"]);
  const canFb = hasP("page:write");
  const canMaintain = canCompile || hasAny(["source:write", "sync:manage"]);
  const canTasks = canMaintain || canQual;

  const [hp, setHp] = useState<{
    data: T.HealthReadyResponse | null;
    err: string | null;
    busy: boolean;
    at: string | null;
  }>({ data: null, err: null, busy: false, at: null });
  const [retrying, setRetrying] = useState(false);
  const [workspaces, setWorkspaces] = useState<T.Workspace[]>([]);
  const [wsStatus, setWsStatus] = useState<"pending" | "ready" | "failed">(
    "pending",
  );
  const [kbFailure, setKbFailure] = useState<string | null>(null);
  const kbRequest = useRef(0);
  const wsRequest = useRef(0);
  const [kbList, setKbs] = useState<T.KnowledgeBase[]>([]);
  const kbs = useMemo(
    () => kbList.filter((kb) => kb.workspaceId === wsId),
    [kbList, wsId],
  );
  const [loadingKbs, setLoadingKbs] = useState(true);
  const reader = auth.user?.id ?? auth.principal?.apiKeyId ?? "local";
  const [lastRead, setLastRead] = useState<{
    reader: string;
    kbId: string;
    title: string;
    page: string;
  }>();
  const [overviewTick, setOverviewTick] = useState(0);
  const [wsPendingCount, setWsPendingCount] = useState(0);
  const [kbMeta, setKbMeta] = useState(EMPTY_META);
  const [badgeTick, setBadgeTick] = useState(0);
  const [finding, setFinding] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => lsGet(SB_KEY) === "1");
  const [immersive, setImmersive] = useState(false);
  const [navBrowseLevel, setNavBrowseLevel] = useState<SidebarPanel | null>(
    null,
  );
  const openMobile = useCallback(() => setSheetOpen(true), []);
  const closeSheet = useCallback(() => {
    setSheetOpen(false);
    setNavBrowseLevel(null);
  }, []);
  const desktopPanelRef = useRef<HTMLDivElement | null>(null);
  const sheetPanelRef = useRef<HTMLDivElement | null>(null);
  const pendingPanelFocusRef = useRef<"desktop" | "sheet" | null>(null);
  const [modal, setModal] = useState<Modal>(INIT_MODAL);

  const authFailed = Boolean(
    !auth.loading && auth.error && !auth.authenticated,
  );
  const ready =
    !auth.loading &&
    !authFailed &&
    !auth.status?.setupRequired &&
    (!auth.status?.authRequired || auth.authenticated);
  const activeWs = workspaces.find((w) => w.id === wsId) ?? null;
  const activeKb =
    route.section === "kb"
      ? (kbs.find((k) => k.id === route.kbId) ?? null)
      : null;
  const activeKbId = activeKb?.id;
  const adminActive =
    route.section === "governance" &&
    ((route.govView === "members" && hasP("member:manage")) ||
      (route.govView === "api-keys" && hasP("apikey:manage")) ||
      (route.govView === "audit" && hasP("audit:read")) ||
      (route.govView === "settings" &&
        (hasP("workspace:update") || hasP("workspace:delete"))));
  const intakeActive =
    route.section === "kb" &&
    activeKb !== null &&
    ((route.kbView === "sync" && canSyncManage) ||
      route.kbView === "sources" ||
      (route.kbView === "jobs" && canCompile) ||
      (route.kbView === "exchange" && (canFb || hasP("kb:update"))));
  const kbGovActive =
    route.section === "kb" &&
    activeKb !== null &&
    ((route.kbView === "review" && canFb) ||
      ((route.kbView === "audits" || route.kbView === "evals") &&
        (canFb || canQual)) ||
      route.kbView === "ledgers" ||
      route.kbView === "requests" ||
      (route.kbView === "feedback" && canFb) ||
      route.kbView === "faq" ||
      (route.kbView === "quality" && canQual));
  const activeSidebarPanel: SidebarPanel =
    route.section === "kb"
      ? navBrowseLevel === "kb-root"
        ? "kb-root"
        : navBrowseLevel === "kb-ingest"
          ? "kb-ingest"
          : navBrowseLevel === "kb-governance"
            ? "kb-governance"
            : intakeActive
              ? "kb-ingest"
              : kbGovActive
                ? "kb-governance"
                : "kb-root"
      : route.section === "governance" && adminActive
        ? navBrowseLevel === "workspace"
          ? "workspace"
          : "workspace-admin"
        : navBrowseLevel === "workspace-admin" && canGov
          ? "workspace-admin"
          : "workspace";
  const routeNavKey =
    route.section === "kb"
      ? `kb:${route.wsId}:${route.kbId}:${route.kbView}`
      : route.section === "governance"
        ? `governance:${route.wsId}:${route.govView}`
        : `${route.section}:${"wsId" in route ? route.wsId : ""}`;
  useEffect(() => {
    if (!ready || !activeWs) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      )
        return;
      event.preventDefault();
      if (document.querySelector('[role="alertdialog"], [role="dialog"]'))
        return;
      const input = document.getElementById("workspace-search");
      if (
        input instanceof HTMLInputElement &&
        document.activeElement !== input
      ) {
        input.focus();
        input.select();
      } else setFinding(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, activeWs]);
  useEffect(() => {
    setFinding(false);
    closeSheet();
  }, [routeNavKey, closeSheet]);
  useLayoutEffect(() => {
    const target = pendingPanelFocusRef.current;
    if (!target) return;
    pendingPanelFocusRef.current = null;
    const panel =
      target === "sheet" ? sheetPanelRef.current : desktopPanelRef.current;
    if (!panel) return;
    const focusTarget =
      panel.querySelector<HTMLElement>("[data-nav-back]") ??
      panel.querySelector<HTMLElement>("a[href], button:not(:disabled)") ??
      panel;
    focusTarget.focus();
  }, [activeSidebarPanel, collapsed]);
  useEffect(() => {
    const title =
      route.section === "kb"
        ? R.KB_VIEW_LABELS[route.kbView]
        : route.section === "governance"
          ? {
              members: "成员与权限",
              "api-keys": "API 密钥",
              audit: "审计日志",
              settings: "工作区设置",
            }[route.govView]
          : {
              kbs: "知识库",
              tasks: "工作区待办",
              users: "平台账号",
              chat: "跨库问答",
              integrations: "MCP 与 CLI",
              system: "系统与监控",
              account: "账号与会话",
              login: "登录",
              setup: "初始设置",
              register: "注册",
              invite: "工作区邀请",
            }[route.section];
    const page =
      route.section === "kb" && route.kbView === "wiki"
        ? route.page?.split("/").pop()?.replace(/\.md$/i, "")
        : null;
    document.title = [
      page || title,
      activeKb?.name,
      "wsId" in route && activeWs?.name,
      "OKF-KB",
    ]
      .filter(Boolean)
      .join(" · ");
  }, [route, activeKb?.name, activeWs?.name]);

  useEffect(() => {
    if (route.section !== "kb" || route.kbView !== "wiki") setImmersive(false);
  }, [route]);

  useEffect(() => {
    if (auth.loading || authFailed) return;
    if (auth.status?.setupRequired) {
      if (route.section !== "setup") navigate({ section: "setup" }, true);
    } else if (route.section === "invite") return;
    else if (auth.status?.authRequired && !auth.authenticated) {
      if (route.section !== "login" && route.section !== "register") {
        navigate(
          {
            section: "login",
            redirect: R.sanitizeRedirectPath(
              `${window.location.pathname}${window.location.search}`,
            ),
          },
          true,
        );
      }
    } else if (
      route.section === "setup" ||
      route.section === "login" ||
      route.section === "register"
    ) {
      navigate(
        { section: "kbs", wsId: auth.workspaces[0]?.id ?? fallbackWsId },
        true,
      );
    }
  }, [
    auth.loading,
    authFailed,
    auth.status?.setupRequired,
    auth.status?.authRequired,
    auth.authenticated,
    auth.workspaces,
    route.section,
    fallbackWsId,
    navigate,
  ]);

  useEffect(() => lsSet(SB_KEY, collapsed ? "1" : "0"), [collapsed]);
  const notify = useCallback(
    (m: string, t: "info" | "success" | "error" = "info") => notifyToast(m, t),
    [],
  );

  const runHealth = useCallback(async () => {
    setHp((s) => ({ ...s, busy: true }));
    try {
      setHp({
        data: await api.getHealthReady(config),
        err: null,
        busy: false,
        at: new Date().toISOString(),
      });
    } catch (err) {
      setHp({
        data: null,
        err: err instanceof Error ? err.message : "服务连接失败",
        busy: false,
        at: new Date().toISOString(),
      });
    }
  }, [config]);

  const inWorkspace =
    !R.isStandaloneAuthRoute(route) &&
    route.section !== "account" &&
    route.section !== "users";
  const reloadWs = useCallback(async () => {
    if (!ready) return [] as T.Workspace[];
    const request = ++wsRequest.current;
    setWsStatus("pending");
    try {
      const list = await api.listWorkspaces(config);
      if (request !== wsRequest.current) return [];
      setWorkspaces(list);
      setWsStatus("ready");
      if (list.length && inWorkspace && !list.some((w) => w.id === wsId)) {
        navigate(
          {
            section: "kbs",
            wsId: (list.find((w) => w.id === "ws-default") ?? list[0]).id,
          },
          true,
        );
      }
      return list;
    } catch {
      if (request !== wsRequest.current) return [];
      setWsStatus("failed");
      return [];
    }
  }, [ready, config, inWorkspace, wsId, navigate]);

  const reloadKbs = useCallback(async () => {
    if (!ready || !wsId) {
      setKbs([]);
      setLoadingKbs(false);
      return;
    }
    const request = ++kbRequest.current;
    setLoadingKbs(true);
    setKbFailure(null);
    try {
      const rows = await api.listKbs(config, wsId);
      if (request !== kbRequest.current) return;
      setKbs(rows);
      setOverviewTick((n) => n + 1);
    } catch {
      if (request === kbRequest.current) setKbFailure(wsId);
    } finally {
      if (request === kbRequest.current) setLoadingKbs(false);
    }
  }, [ready, config, wsId]);

  useEffect(() => {
    if (!ready || !activeWs || !canTasks) {
      setWsPendingCount(0);
      return;
    }
    let off = false;
    void api.getWorkspaceOverview(config, wsId).then(
      (data) => {
        if (off) return;
        const pending = data.kbs.reduce((total, kb) => {
          const s = kb.stats;
          return (
            total +
            (canSyncManage
              ? (s.failedConnectionCount ?? 0) + (s.partialConnectionCount ?? 0)
              : 0) +
            (canMaintain ? s.errorSourceCount + s.pendingSourceCount : 0) +
            (canQual
              ? s.claimIssueCount +
                (s.expiredPageCount ?? 0) +
                (s.draftPageCount ?? 0)
              : 0) +
            (canFb
              ? (s.scenarioReviewCount ?? 0) +
                (s.openProposalCount ?? 0) +
                (s.openRequestCount ?? 0) +
                (s.openFeedbackCount ?? 0)
              : 0)
          );
        }, 0);
        setWsPendingCount(pending);
      },
      () => {
        if (!off) setWsPendingCount(0);
      },
    );
    return () => {
      off = true;
    };
  }, [
    ready,
    activeWs,
    wsId,
    config,
    overviewTick,
    badgeTick,
    canTasks,
    canSyncManage,
    canMaintain,
    canQual,
    canFb,
  ]);

  useEffect(() => {
    if (!ready || !activeKbId || !canTasks) {
      setKbMeta(EMPTY_META);
      return;
    }
    let off = false;
    void api.getKbActivity(config, activeKbId).then(
      (data) => {
        if (!off) setKbMeta(data);
      },
      () => {
        if (!off) setKbMeta(EMPTY_META);
      },
    );
    return () => {
      off = true;
    };
  }, [ready, activeKbId, config, badgeTick, canTasks]);

  useEffect(() => {
    const jobId = kbMeta.activeJobId;
    if (!ready || !activeKbId || !jobId) return;
    let off = false;
    let busy = false;
    const poll = async () => {
      if (off || busy || document.hidden) return;
      busy = true;
      try {
        const job = await api.getJob(config, jobId);
        if (!off && !ACTIVE_JOBS.has(job.status)) {
          setKbMeta((s) => ({ ...s, activeJobId: null }));
          setBadgeTick((n) => n + 1);
        }
      } catch {
        return;
      } finally {
        busy = false;
      }
    };
    const t = window.setInterval(() => void poll(), 3000);
    const onVis = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      off = true;
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ready, activeKbId, kbMeta.activeJobId, config]);

  useEffect(() => {
    if (ready) {
      void runHealth();
      void reloadWs();
    }
  }, [ready, runHealth, reloadWs]);
  useEffect(() => {
    if (ready && activeWs) {
      lsSet(WS_KEY, wsId);
      void reloadKbs();
    }
  }, [ready, wsId, activeWs, reloadKbs]);

  const wsItems = useMemo(() => {
    const roles = new Map(auth.workspaces.map((w) => [w.id, w.role]));
    return workspaces.length
      ? workspaces.map((w) => ({
          id: w.id,
          label: w.name,
          role: roles.get(w.id),
        }))
      : [{ id: wsId || "ws-default", label: "默认工作区", role: undefined }];
  }, [workspaces, wsId, auth.workspaces]);

  const refreshBadges = useCallback(() => setBadgeTick((n) => n + 1), []);
  const goKbs = (id = wsId, rep = false, onProceed?: () => void) => {
    navigate({ section: "kbs", wsId: id }, rep, onProceed);
    closeSheet();
  };
  const goKb = (
    kbId: string,
    kbView: R.KbSubView,
    extra?: Partial<Extract<R.AppRoute, { section: "kb" }>>,
    rep = false,
    onProceed?: () => void,
  ) => {
    const sameKbView =
      route.section === "kb" &&
      route.wsId === wsId &&
      route.kbId === kbId &&
      route.kbView === kbView;
    navigate({ section: "kb", wsId, kbId, kbView, ...extra }, rep, onProceed);
    if (!sameKbView) closeSheet();
  };
  const goJobs = (kbId: string, feedbackId?: string) =>
    goKb(kbId, feedbackId ? "feedback" : "jobs", { feedbackId });
  const goAccess = (id?: string) => {
    if (id) return goKb(id, "integrations");
    navigate({ section: "integrations", wsId });
    closeSheet();
  };
  const goGov = (govView: R.GovernanceSubView, onProceed?: () => void) => {
    navigate({ section: "governance", wsId, govView }, false, onProceed);
    closeSheet();
  };
  const goSys = () => {
    navigate({ section: "system", wsId });
    closeSheet();
  };
  const openModal = (kind: "project" | "kb") => {
    closeSheet();
    setModal({ ...INIT_MODAL, kind });
  };
  const openKbModal = () =>
    canCreateKb
      ? openModal("kb")
      : notify("当前角色没有创建知识库的权限", "error");

  const onAuthOk = async (target?: string) => {
    const me = await auth.refreshAuth();
    const defWs = me?.workspaces[0]?.id ?? "ws-default";
    const safe = R.sanitizeRedirectPath(target);
    if (safe) {
      const [path, ...q] = safe.split("?");
      navigate(
        R.parseAppRoute(path ?? "/", q.length ? `?${q.join("?")}` : "", defWs),
        true,
      );
    } else
      navigate(
        {
          section: "kbs",
          wsId: target && !target.startsWith("/") ? target : defWs,
        },
        true,
      );
  };

  const onLogout = async () => {
    await auth.logout();
    closeSheet();
    notify("已退出当前账号", "info");
    if (auth.status?.authRequired) navigate({ section: "login" }, true);
  };

  const submitModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      modal.busy ||
      !modal.kind ||
      !modal.name.trim() ||
      (modal.kind === "kb" && !activeWs)
    )
      return;
    setModal((s) => ({ ...s, busy: true, error: undefined }));
    try {
      const desc = modal.desc.trim() || undefined;
      if (modal.kind === "project") {
        const ws = await api.createWorkspace(config, {
          name: modal.name.trim(),
          description: desc,
        });
        setModal(INIT_MODAL);
        await auth.refreshAuth();
        await reloadWs();
        navigate({ section: "kbs", wsId: ws.id });
        notify(`已新建工作区「${ws.name}」`, "success");
      } else if (activeWs) {
        const kb = await api.createKb(config, activeWs.id, {
          name: modal.name.trim(),
          mode: modal.mode,
          language: modal.lang.trim() || "zh-CN",
          description: desc,
        });
        setModal(INIT_MODAL);
        await reloadKbs();
        goKb(kb.id, modal.start);
        notify(`已创建知识库「${kb.name}」`, "success");
      }
    } catch (err) {
      const error =
        err instanceof api.ApiClientError && err.status === 409
          ? "名称或标识已被使用，请换一个名称。"
          : "创建失败，请检查连接和当前工作区权限后重试。";
      setModal((s) => ({ ...s, busy: false, error }));
    }
  };

  if (auth.loading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#F7F8FA] text-[13px] text-[#5C626E]">
        {ico(L.Loader2, 20, "animate-spin text-[#3782FF]")}
        <span>正在初始化控制台会话...</span>
        <Toaster />
      </div>
    );
  }

  if (authFailed) {
    return (
      <div className="flex min-h-full w-full flex-col items-center justify-center bg-[#F7F8FA] px-4 py-10">
        <div className="w-full max-w-[420px] rounded-[12px] border border-[#E4E6EB] bg-white p-8 shadow-[0_1px_3px_rgba(15,15,16,0.04)]">
          <div className="mb-5 flex items-center gap-2.5">
            <BrandEmblem size={30} />
            <span className="text-base font-bold tracking-tight text-[#0F0F10]">
              OKF-KB
            </span>
          </div>
          <h1 className="m-0 text-lg font-bold tracking-[-0.02em] text-[#0F0F10]">
            无法连接认证服务
          </h1>
          <p className="m-0 mt-1 text-[13px] leading-relaxed text-[#5C626E]">
            控制台未能获取服务端认证状态，请确认后端服务已启动并检查网络连接。
          </p>
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-[8px] border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]"
          >
            {ico(L.AlertCircle, 15, "mt-0.5 shrink-0")}
            <span className="min-w-0 break-words">{auth.error}</span>
          </div>
          <div className="mt-5 flex flex-col gap-2">
            <Button
              className="h-9 w-full rounded-[7px]"
              disabled={retrying}
              onClick={() => {
                setRetrying(true);
                void auth.refreshAuth().finally(() => setRetrying(false));
              }}
            >
              {ico(L.RefreshCw, 14, retrying ? "animate-spin" : "")}
              {retrying ? "正在重试..." : "重试连接"}
            </Button>
            {(config.serverUrl.trim() || config.apiKey.trim()) && (
              <Button
                variant="outline"
                className="h-9 w-full rounded-[7px]"
                onClick={() => onSaveConfig({ apiKey: "", serverUrl: "" })}
              >
                恢复默认同源连接配置
              </Button>
            )}
          </div>
        </div>
        <Toaster />
      </div>
    );
  }

  const standalone =
    auth.status?.setupRequired || route.section === "setup" ? (
      <Auth.SetupView config={config} onSuccess={onAuthOk} />
    ) : route.section === "invite" ? (
      <Auth.InviteAcceptView
        config={config}
        token={route.token}
        onSuccess={onAuthOk}
        onNavigateLogin={() => navigate({ section: "login" })}
      />
    ) : auth.status?.authRequired && !auth.authenticated ? (
      route.section === "register" ? (
        <Auth.RegisterView
          config={config}
          status={auth.status}
          onSuccess={onAuthOk}
          onNavigateLogin={() => navigate({ section: "login" })}
        />
      ) : (
        <Auth.LoginView
          config={config}
          status={auth.status}
          redirect={route.section === "login" ? route.redirect : undefined}
          onSuccess={onAuthOk}
          onNavigateRegister={() => navigate({ section: "register" })}
          onNavigateSetup={() => navigate({ section: "setup" })}
        />
      )
    ) : null;
  if (standalone)
    return (
      <>
        {standalone}
        <Toaster />
      </>
    );

  const uName =
    auth.user?.name ||
    (auth.principal?.kind === "api_key" ? "API 密钥凭据" : "本地开发用户");
  const uEmail =
    auth.user?.email ||
    (auth.principal?.kind === "api_key"
      ? (auth.principal.apiKeyId ?? "API 密钥覆盖")
      : "local@dev");
  const uInit = formatInitials(auth.user?.name, auth.user?.email);

  const navKb = (v: R.KbSubView, targetId?: string, onProceed?: () => void) => {
    if (route.section === "kb")
      goKb(
        route.kbId,
        v,
        v === "scenarios"
          ? { page: targetId }
          : v === "wiki" && route.kbView === "wiki"
            ? { page: route.page, pageSection: route.pageSection }
            : v === "jobs"
              ? { jobId: targetId }
              : v === "sources" || v === "sync"
                ? { connectionId: targetId }
                : v === "review"
                  ? { proposalId: targetId }
                  : v === "audits"
                    ? { auditId: targetId }
                    : v === "evals"
                      ? targetId
                        ? { runId: targetId }
                        : route.kbView === "evals"
                          ? {
                              evalTab: route.evalTab,
                              runId: route.runId,
                              taskId: route.taskId,
                              arm: route.arm,
                            }
                          : undefined
                      : v === "ledgers"
                        ? targetId
                          ? { ledgerId: targetId }
                          : route.kbView === "ledgers"
                            ? {
                                ledgerId: route.ledgerId,
                                scenarioPath: route.scenarioPath,
                              }
                            : undefined
                        : v === "requests"
                          ? targetId
                            ? { requestId: targetId }
                            : route.kbView === "requests"
                              ? {
                                  myRequests: route.myRequests,
                                  requestId: route.requestId,
                                }
                              : undefined
                          : v === "graph"
                            ? route.kbView === "graph"
                              ? {
                                  graphMode: route.graphMode,
                                  graphScope: route.graphScope,
                                  graphRoot: route.graphRoot,
                                  graphDepth: route.graphDepth,
                                  impactTarget: route.impactTarget,
                                  impactKind: route.impactKind,
                                  impactDirection: route.impactDirection,
                                  impactDepth: route.impactDepth,
                                }
                              : undefined
                            : undefined,
        false,
        onProceed,
      );
  };

  const allowed = (...items: (NavItem | false)[]) =>
    items.filter((item): item is NavItem => Boolean(item));
  const kbI = (
    key: R.KbSubView,
    Icon: Icon,
    opts?: {
      label?: string;
      pending?: number;
      compact?: boolean;
      badge?: ReactNode;
      dot?: "blue" | "amber";
    },
  ): NavItem => ({
    key,
    label: opts?.label ?? R.KB_VIEW_LABELS[key],
    Icon,
    pending: opts?.pending,
    compact: opts?.compact,
    badge: opts?.badge,
    dot: opts?.dot,
    href:
      route.section === "kb"
        ? R.buildAppUrl({ section: "kb", wsId, kbId: route.kbId, kbView: key })
        : undefined,
    active: route.section === "kb" && route.kbView === key,
    onClick: () => navKb(key),
  });
  const govI = (
    key: R.GovernanceSubView,
    label: string,
    Icon: Icon,
  ): NavItem => ({
    key,
    label,
    Icon,
    href: R.buildAppUrl({ section: "governance", wsId, govView: key }),
    active: route.section === "governance" && route.govView === key,
    onClick: () => goGov(key),
  });
  const intakeBusy = Boolean(kbMeta.activeJobId);
  const compileBadge = intakeBusy ? (
    <span className="inline-flex shrink-0 items-center" aria-hidden="true">
      {ico(L.Loader2, 13, "animate-spin text-[#1D63DF] motion-reduce:hidden")}
      <span
        title="编译任务运行中"
        className="hidden items-center gap-1 rounded-[5px] border border-[#C9DDFE] bg-[#EEF4FF] px-1.5 py-0.5 text-[11px] leading-none font-medium text-[#1D63DF] motion-reduce:inline-flex"
      >
        <span
          className="size-1.5 rounded-full bg-[#256FE8]"
          aria-hidden="true"
        />
        运行中
      </span>
    </span>
  ) : undefined;
  const intakeItems = allowed(
    canSyncManage && kbI("sync", L.Cable),
    kbI("sources", L.Database),
    canCompile &&
      kbI("jobs", L.Hammer, {
        badge: compileBadge,
        dot: intakeBusy ? "blue" : undefined,
      }),
    (canFb || hasP("kb:update")) && kbI("exchange", L.PackageOpen),
  );
  const kbGovItems = allowed(
    canFb &&
      kbI("review", L.GitPullRequest, { pending: kbMeta.openProposalCount }),
    (canFb || canQual) && kbI("audits", L.ShieldAlert),
    (canFb || canQual) && kbI("evals", L.FlaskConical),
    kbI("ledgers", L.ClipboardCheck),
    kbI("requests", L.MessageCircleQuestion, {
      pending: canFb ? kbMeta.openRequestCount : undefined,
    }),
    canFb &&
      kbI("feedback", L.MessagesSquare, { pending: kbMeta.openFeedbackCount }),
    kbI("faq", L.HelpCircle),
    canQual && kbI("quality", L.ListChecks, { pending: kbMeta.qualityCount }),
  );
  const administration = allowed(
    hasP("member:manage") && govI("members", "成员与权限", L.Users),
    hasP("apikey:manage") && govI("api-keys", "API 密钥", L.KeyRound),
    hasP("audit:read") && govI("audit", "审计日志", L.ScrollText),
    (hasP("workspace:update") || hasP("workspace:delete")) &&
      govI("settings", "工作区设置", L.Settings),
  );
  const kbGovPending = kbGovItems.reduce(
    (sum, item) => sum + (item.pending ?? 0),
    0,
  );
  const focusDesktopPanel = () => {
    pendingPanelFocusRef.current = "desktop";
    setNavBrowseLevel(null);
  };
  const adminLanding: R.GovernanceSubView | undefined = hasP("member:manage")
    ? "members"
    : hasP("apikey:manage")
      ? "api-keys"
      : hasP("audit:read")
        ? "audit"
        : hasP("workspace:update") || hasP("workspace:delete")
          ? "settings"
          : undefined;
  const intakeLanding: R.KbSubView = canSyncManage ? "sync" : "sources";
  const kbGovLanding: R.KbSubView = canFb ? "review" : "requests";
  const workspacePrimaryItems = allowed(
    {
      key: "kbs",
      label: "工作台",
      Icon: L.Library,
      href: R.buildAppUrl({ section: "kbs", wsId }),
      active: route.section === "kbs" || route.section === "tasks",
      pending: wsPendingCount > 0 ? wsPendingCount : undefined,
      dot: wsPendingCount > 0 ? "amber" : undefined,
      onClick: () => goKbs(),
    },
    {
      key: "chat",
      label: "跨库问答",
      Icon: L.MessageSquareText,
      href: R.buildAppUrl({ section: "chat", wsId }),
      active: route.section === "chat",
      onClick: () => {
        navigate({ section: "chat", wsId });
        closeSheet();
      },
    },
  );
  const workspaceManageItems = allowed(
    {
      key: "integrations",
      label: "MCP 与 CLI",
      Icon: L.PlugZap,
      href: R.buildAppUrl({ section: "integrations", wsId }),
      active: route.section === "integrations",
      onClick: () => goAccess(),
    },
    adminLanding !== undefined && {
      key: "governance",
      label: "工作区管理",
      Icon: L.Users,
      active: adminActive,
      drillIn: "workspace-admin",
      onClick: () => {
        if (adminActive) focusDesktopPanel();
        else goGov(adminLanding, focusDesktopPanel);
      },
    },
    canSys && {
      key: "system",
      label: "系统监控",
      Icon: L.Activity,
      href: R.buildAppUrl({ section: "system", wsId }),
      active: route.section === "system",
      onClick: goSys,
    },
    canUsers && {
      key: "users",
      label: "平台用户",
      Icon: L.UserCog,
      href: R.buildAppUrl({ section: "users", wsId }),
      active: route.section === "users",
      onClick: () => {
        navigate({ section: "users", wsId });
        closeSheet();
      },
    },
  );
  const kbPrimaryItems: NavItem[] =
    route.section === "kb"
      ? [
          kbI("scenarios", L.Route, { label: "业务场景" }),
          kbI("wiki", L.BookOpen, { label: "Wiki" }),
          kbI("graph", L.Network, { label: "图谱" }),
          {
            key: "intake",
            label: "接入与编译",
            Icon: L.Database,
            active: intakeActive,
            drillIn: "kb-ingest",
            dot: intakeBusy ? "blue" : undefined,
            badge: compileBadge,
            onClick: () => {
              if (intakeActive) focusDesktopPanel();
              else navKb(intakeLanding, undefined, focusDesktopPanel);
            },
          },
          {
            key: "kbGovernance",
            label: "治理",
            Icon: L.ListChecks,
            active: kbGovActive,
            drillIn: "kb-governance",
            pending: kbGovPending > 0 ? kbGovPending : undefined,
            dot: kbGovPending > 0 ? "amber" : undefined,
            onClick: () => {
              if (kbGovActive) focusDesktopPanel();
              else navKb(kbGovLanding, undefined, focusDesktopPanel);
            },
          },
        ]
      : [];
  const kbUtilityItems: NavItem[] =
    route.section === "kb"
      ? allowed(
          kbI("ask", L.MessageSquareText, { compact: true }),
          kbI("search", L.Search, { compact: true }),
          kbI("integrations", L.PlugZap, { compact: true }),
          hasP("kb:update") && kbI("settings", L.Settings, { compact: true }),
        )
      : [];
  const panelNavAria = {
    workspace: "工作区主导航",
    "workspace-admin": "工作区管理",
    "kb-root": "知识库导航",
    "kb-ingest": "接入与编译",
    "kb-governance": "治理",
  }[activeSidebarPanel];
  const panelPrimaryItems =
    activeSidebarPanel === "workspace"
      ? workspacePrimaryItems
      : activeSidebarPanel === "workspace-admin"
        ? administration
        : activeSidebarPanel === "kb-root"
          ? kbPrimaryItems
          : activeSidebarPanel === "kb-ingest"
            ? intakeItems
            : kbGovItems;
  const panelSecondaryItems =
    activeSidebarPanel === "workspace"
      ? workspaceManageItems
      : activeSidebarPanel === "kb-root"
        ? kbUtilityItems
        : [];
  const goTasks = () => navigate({ section: "tasks", wsId });
  const canAccessKbView =
    route.section === "kb" &&
    (kbPrimaryItems.some((item) => item.active) ||
      kbUtilityItems.some((item) => item.active));
  const loadingVariant: PageLoadingVariant =
    route.section === "kbs"
      ? "cards"
      : route.section === "kb"
        ? route.kbView === "wiki"
          ? "wiki"
          : route.kbView === "scenarios" ||
              route.kbView === "audits" ||
              route.kbView === "evals" ||
              route.kbView === "ledgers" ||
              route.kbView === "graph"
            ? "split"
            : route.kbView === "jobs" || route.kbView === "sources"
              ? "table"
              : "list"
        : route.section === "users" || route.section === "governance"
          ? "table"
          : "list";
  const isImmersive =
    immersive &&
    route.section === "kb" &&
    route.kbView === "wiki" &&
    activeKb !== null;

  const renderSwitcher = (kind: "ws" | "kb", compact = false) => {
    const isKb = kind === "kb";
    const name = isKb
      ? (activeKb?.name ?? (loadingKbs ? "加载知识库..." : "知识库"))
      : (activeWs?.name ?? "默认工作区");
    const m = activeKb?.mode ?? "hybrid";
    const currentRole = wsItems.find((w) => w.id === wsId)?.role;
    const trigger = compact ? (
      <Tip.Tooltip>
        <Tip.TooltipTrigger
          render={
            <P.PopoverTrigger
              aria-label={`切换${isKb ? "知识库" : "工作区"} · ${name}`}
              className={cn(
                "inline-flex size-8 items-center justify-center rounded-[7px] text-[#0F0F10]",
                TRIG,
              )}
            >
              {isKb ? (
                <LibraryMark mode={m} size={24} />
              ) : (
                <span className="flex size-7 items-center justify-center rounded-[6px] border border-[#D4E3FF] bg-[#EEF4FF] text-[#1D63DF]">
                  {ico(L.Building2, 15)}
                </span>
              )}
            </P.PopoverTrigger>
          }
        />
        <Tip.TooltipContent side="right">
          切换{isKb ? "知识库" : "工作区"} · {name}
        </Tip.TooltipContent>
      </Tip.Tooltip>
    ) : (
      <P.PopoverTrigger
        aria-label={isKb ? "切换当前知识库" : "切换当前工作区"}
        className={cn(
          "flex w-full items-center rounded-[7px] text-[#0F0F10]",
          isKb
            ? "h-auto justify-start gap-2.5 px-2 py-1.5 text-left"
            : "h-auto justify-between gap-2.5 px-2 py-1.5 text-left",
          TRIG,
        )}
      >
        {isKb ? (
          <>
            <LibraryMark mode={m} size={28} />
            <span className="min-w-0 flex-1">
              <span
                className="block truncate text-[13.5px] font-semibold leading-snug text-[#0F0F10]"
                title={name}
              >
                {name}
              </span>
              <span className="mt-0.5 block truncate text-xs leading-tight text-[#5C626E] transition-colors group-hover:text-[#0F0F10] group-data-[open]:text-[#0F0F10]">
                {MODES.find((i) => i.value === m)?.label ?? "混合库"}
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-[#D4E3FF] bg-[#EEF4FF] text-[#1D63DF]">
              {ico(L.Building2, 15)}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className="block truncate text-[13.5px] font-semibold leading-snug text-[#0F0F10]"
                title={name}
              >
                {name}
              </span>
              <span className="mt-0.5 block truncate text-xs leading-tight text-[#5C626E]">
                工作区{currentRole && " · " + ROLES[currentRole]}
              </span>
            </span>
          </>
        )}
        {ico(L.ChevronsUpDown, 14, cn("shrink-0", SUB))}
      </P.PopoverTrigger>
    );
    const items = isKb
      ? kbs.map((kb) => ({
          id: kb.id,
          label: kb.name,
          active: kb.id === activeKbId,
          lead: <LibraryMark mode={kb.mode} size={24} />,
          category: MODES.find((m) => m.value === kb.mode)?.label,
          onSelect: () => {
            closeSheet();
            if (route.section === "kb" && route.kbId !== kb.id)
              goKb(kb.id, route.kbView);
          },
        }))
      : wsItems.map((ws) => ({
          id: ws.id,
          label: ws.label,
          active: ws.id === (activeWs?.id ?? wsId),
          role: ws.role,
          onSelect: () => goKbs(ws.id),
        }));
    const canNew = isKb ? canCreateKb : canCreateWorkspace;
    return (
      <ScopePicker
        compact={compact}
        kind={isKb ? "知识库" : "工作区"}
        trigger={trigger}
        items={items}
        heading={
          isKb ? (activeWs?.name ?? "当前工作区") + " · 知识库" : "切换工作区"
        }
        onCreate={canNew ? () => openModal(isKb ? "kb" : "project") : undefined}
      />
    );
  };

  const renderFooter = (compact: boolean) => (
    <div
      className={
        compact
          ? "flex flex-col items-center gap-1.5 border-t border-sidebar-border pt-2.5"
          : "flex flex-col gap-1 border-t border-sidebar-border px-2.5 py-2.5"
      }
    >
      <DM.DropdownMenu>
        <DM.DropdownMenuTrigger
          aria-label="账号与会话菜单"
          className={cn(
            "inline-flex items-center text-[#0F0F10]",
            TRIG,
            compact
              ? "size-8 justify-center rounded-[7px]"
              : "h-9 w-full justify-between gap-2 rounded-[7px] px-2",
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Avatar size={compact ? "sm" : "default"}>
              <AvatarFallback className="border border-[#D4E3FF] bg-[#EEF4FF] text-xs font-semibold text-[#1D63DF]">
                {uInit}
              </AvatarFallback>
            </Avatar>
            {!compact && (
              <span className="flex min-w-0 flex-col text-left leading-tight">
                <span className="truncate text-[12.5px] font-medium text-[#0F0F10]">
                  {uName}
                </span>
                <span className="truncate text-xs text-[#5C626E]">
                  {uEmail}
                </span>
              </span>
            )}
          </span>
          {!compact && ico(L.ChevronsUpDown, 13, cn("shrink-0", SUB))}
        </DM.DropdownMenuTrigger>
        <DM.DropdownMenuContent
          align={compact ? "end" : "start"}
          side={compact ? "right" : "top"}
          className="w-[212px]"
        >
          <div className="px-2.5 py-1.5">
            <div className="truncate text-[12.5px] font-semibold text-[#0F0F10]">
              {uName}
            </div>
            <div className="truncate font-mono text-xs text-[#5C626E]">
              {uEmail}
            </div>
          </div>
          <DM.DropdownMenuSeparator />
          <DM.DropdownMenuItem
            onSelect={() => {
              navigate({ section: "account", wsId });
              closeSheet();
            }}
          >
            {ico(L.User, 13)}账号与会话
          </DM.DropdownMenuItem>
          {(auth.principal?.kind === "session" ||
            auth.status?.authRequired) && (
            <>
              <DM.DropdownMenuSeparator />
              <DM.DropdownMenuItem destructive onSelect={() => void onLogout()}>
                {ico(L.LogOut, 13)}退出登录
              </DM.DropdownMenuItem>
            </>
          )}
        </DM.DropdownMenuContent>
      </DM.DropdownMenu>
      <ConnectionPopover
        tone="sidebar"
        compact={compact}
        health={hp.data}
        healthError={hp.err}
        checkingHealth={hp.busy}
        lastCheckedAt={hp.at}
        onRecheck={() => void runHealth()}
        onOpenSystemMonitor={canSys ? goSys : undefined}
      />
    </div>
  );

  const renderNavBtn = (it: NavItem, inSheet: boolean) => (
    <Button
      key={it.key}
      render={it.href ? <a href={it.href} /> : undefined}
      aria-label={it.ariaLabel}
      aria-current={it.active && !it.drillIn ? "page" : undefined}
      variant="ghost"
      className={cn(
        "group/nav w-full justify-start gap-2 rounded-[6px] px-2.5 text-[13px] font-medium text-[#474B54] no-underline hover:bg-sidebar-hover hover:text-[#0F0F10]",
        it.compact ? "h-[31px]" : "h-[32px]",
        it.active &&
          "bg-[#EEF4FF] text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE] hover:bg-[#E4EEFF] [&>svg:first-child]:text-[#1D63DF]",
      )}
      onClick={(event) => {
        if (it.href) {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
        }
        if (it.drillIn && inSheet) {
          pendingPanelFocusRef.current = "sheet";
          setNavBrowseLevel(it.drillIn);
          return;
        }
        it.onClick();
        if (inSheet) closeSheet();
      }}
    >
      {ico(it.Icon, it.compact ? 14 : 15)}
      <span className="min-w-0 flex-1 truncate text-left">{it.label}</span>
      {it.badge}
      {!it.badge && !!it.pending && (
        <span
          aria-hidden="true"
          className={cn(
            "shrink-0 rounded-[5px] border px-1.5 py-0.5 text-[11px] leading-none font-medium tabular-nums",
            it.active
              ? "border-[#C9DDFE] bg-white text-[#1D63DF]"
              : "border-[#FCD99B] bg-[#FFF7E6] text-[#9A4A00]",
          )}
        >
          {it.pending}
        </span>
      )}
      {it.drillIn &&
        ico(
          L.ChevronRight,
          14,
          "shrink-0 text-[#666B76] group-hover/nav:text-[#0F0F10] motion-safe:transition-[transform,translate] motion-safe:duration-150 motion-safe:group-hover/nav:translate-x-0.5 motion-reduce:transition-none",
        )}
    </Button>
  );

  const renderRailItem = (it: NavItem) => (
    <Tip.Tooltip key={it.key}>
      <Tip.TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            render={it.href ? <a href={it.href} /> : undefined}
            aria-label={it.ariaLabel ?? it.label}
            aria-current={it.active && !it.drillIn ? "page" : undefined}
            className={cn(
              RAIL,
              "no-underline",
              it.active &&
                "bg-[#EEF4FF] text-[#0F0F10] shadow-[inset_0_0_0_1px_#C9DDFE] hover:bg-[#E4EEFF] [&>svg:first-child]:text-[#1D63DF]",
            )}
            onClick={(event) => {
              if (it.href) {
                if (!isPlainLeftClick(event)) return;
                event.preventDefault();
              }
              it.onClick();
            }}
          >
            {ico(it.Icon, it.compact ? 15 : 16)}
            {(it.dot || !!it.pending) && (
              <span
                className={cn(
                  "absolute top-1 right-1 size-1.5 rounded-full ring-1 ring-sidebar",
                  it.dot === "blue" ? "bg-[#256FE8]" : "bg-[#D97706]",
                )}
                aria-hidden="true"
              />
            )}
          </Button>
        }
      />
      <Tip.TooltipContent side="right">
        {it.pending ? `${it.label} (${it.pending})` : it.label}
      </Tip.TooltipContent>
    </Tip.Tooltip>
  );

  const renderQuickFind = (inSheet: boolean) =>
    activeWs && (
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          if (inSheet) closeSheet();
          setFinding(true);
        }}
        aria-keyshortcuts="Meta+k Control+k"
        className="mt-2 h-8 w-full justify-start gap-2 rounded-[7px] border border-[var(--border-control)] bg-white px-2.5 text-[13px] font-normal text-[#5C626E] shadow-[0_1px_1px_rgba(15,15,16,0.03)] hover:border-[var(--border-hover)] hover:bg-white hover:text-[#0F0F10]"
      >
        {ico(L.Search, 14, "text-[#5C626E]")}
        <span className="min-w-0 flex-1 truncate text-left">快速查找</span>
        <kbd
          className="shrink-0 rounded-[4px] border border-[#E2E5EB] bg-[#F7F8FA] px-1.5 py-0.5 font-sans text-[11px] leading-none font-medium text-[#5C626E] shadow-[0_1px_0_#E2E5EB]"
          aria-hidden="true"
        >
          {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}
        </kbd>
      </Button>
    );

  const renderBackBtn = (
    label: string,
    onClick: () => void,
    className?: string,
  ) => (
    <Button
      variant="ghost"
      data-nav-back=""
      onClick={onClick}
      className={cn(
        "group/back h-7 w-full justify-start gap-1.5 rounded-[6px] px-2 text-[12.5px] font-medium text-[#5C626E] hover:bg-sidebar-hover hover:text-[#0F0F10]",
        className,
      )}
    >
      {ico(
        L.ArrowLeft,
        14,
        "shrink-0 motion-safe:transition-[transform,translate] motion-safe:duration-150 motion-safe:group-hover/back:-translate-x-0.5 motion-reduce:transition-none",
      )}
      <span className="truncate" title={label}>
        {label}
      </span>
    </Button>
  );

  const renderExpanded = (inSheet: boolean) => (
    <div className="flex h-full flex-col overflow-x-hidden">
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border px-3.5">
        <div className="flex items-center gap-2">
          <BrandEmblem size={22} />
          <span className="text-[14.5px] font-semibold tracking-[-0.02em] text-[#0F0F10]">
            OKF-KB
          </span>
        </div>
        {inSheet ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-[#5C626E] hover:bg-sidebar-hover hover:text-[#0F0F10]"
            onClick={closeSheet}
            aria-label="关闭侧边导航栏"
          >
            {ico(L.X, 16)}
          </Button>
        ) : (
          tipBtn(
            "收起菜单栏",
            "size-7 rounded-[6px] text-[#5C626E] hover:bg-sidebar-hover hover:text-[#0F0F10]",
            () => setCollapsed(true),
            ico(L.PanelLeftClose, 15),
            "bottom",
          )
        )}
      </div>
      <div
        key={activeSidebarPanel}
        ref={inSheet ? sheetPanelRef : desktopPanelRef}
        tabIndex={-1}
        className="okf-nav-panel flex min-h-0 flex-1 flex-col outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#3782FF]"
      >
        {activeSidebarPanel === "workspace" && (
          <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2.5">
            {renderSwitcher("ws")}
            {renderQuickFind(inSheet)}
          </div>
        )}
        {activeSidebarPanel === "workspace-admin" && (
          <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
            {renderBackBtn("返回工作区", () => {
              if (inSheet) {
                pendingPanelFocusRef.current = "sheet";
                setNavBrowseLevel(
                  route.section === "governance" ? "workspace" : null,
                );
                return;
              }
              if (route.section === "governance")
                goKbs(wsId, false, focusDesktopPanel);
              else focusDesktopPanel();
            })}
            <div className="mt-1.5 px-2 pb-0.5">
              <div className="text-[13px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                工作区管理
              </div>
              <div
                className="mt-0.5 truncate text-[11.5px] text-[#5C626E]"
                title={activeWs?.name ?? "默认工作区"}
              >
                {activeWs?.name ?? "默认工作区"}
              </div>
            </div>
          </div>
        )}
        {activeSidebarPanel === "kb-root" && (
          <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
            {renderBackBtn(
              "返回工作区知识库列表",
              () => {
                if (inSheet) goKbs();
                else goKbs(wsId, false, focusDesktopPanel);
              },
              "mb-1.5",
            )}
            {renderSwitcher("kb")}
            {renderQuickFind(inSheet)}
          </div>
        )}
        {activeSidebarPanel === "kb-ingest" && (
          <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
            {renderBackBtn(`返回 ${activeKb?.name ?? "知识库"}`, () => {
              pendingPanelFocusRef.current = inSheet ? "sheet" : "desktop";
              setNavBrowseLevel("kb-root");
            })}
            <div className="mt-1.5 flex items-center justify-between gap-2 px-2 pb-0.5">
              <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                接入与编译
              </span>
              {intakeBusy && (
                <span
                  title="编译任务运行中"
                  className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[#C9DDFE] bg-[#EEF4FF] px-1.5 py-0.5 text-[11px] leading-none font-medium text-[#1D63DF]"
                >
                  {ico(L.Loader2, 11, "animate-spin motion-reduce:hidden")}
                  <span
                    className="hidden size-1.5 rounded-full bg-[#256FE8] motion-reduce:inline-block"
                    aria-hidden="true"
                  />
                  编译中
                </span>
              )}
            </div>
          </div>
        )}
        {activeSidebarPanel === "kb-governance" && (
          <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
            {renderBackBtn(`返回 ${activeKb?.name ?? "知识库"}`, () => {
              pendingPanelFocusRef.current = inSheet ? "sheet" : "desktop";
              setNavBrowseLevel("kb-root");
            })}
            <div className="mt-1.5 flex items-center justify-between gap-2 px-2 pb-0.5">
              <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[#0F0F10]">
                治理
              </span>
              {kbGovPending > 0 && (
                <span
                  aria-hidden="true"
                  className="shrink-0 rounded-[5px] border border-[#FCD99B] bg-[#FFF7E6] px-1.5 py-0.5 text-[11px] leading-none font-medium tabular-nums text-[#9A4A00]"
                >
                  {kbGovPending}
                </span>
              )}
            </div>
          </div>
        )}
        <ScrollArea className="min-h-0 flex-1">
          <nav
            aria-label={panelNavAria}
            className="flex flex-col gap-0.5 px-2.5 py-3"
          >
            {panelPrimaryItems.map((it) => renderNavBtn(it, inSheet))}
            {panelSecondaryItems.length > 0 && (
              <>
                <div className="mx-1.5 my-2 border-t border-sidebar-border" />
                {panelSecondaryItems.map((it) => renderNavBtn(it, inSheet))}
              </>
            )}
          </nav>
        </ScrollArea>
      </div>
      {renderFooter(false)}
    </div>
  );

  const renderView = () => {
    if (route.section === "account")
      return (
        <AccountView
          config={config}
          onBackToWorkspace={() => goKbs()}
          onSignedOut={() => {
            if (auth.status?.authRequired) navigate({ section: "login" }, true);
          }}
          onNotify={notify}
        />
      );
    if (route.section === "users")
      return canUsers ? (
        <PlatformUsersView config={config} onNotify={notify} />
      ) : (
        fallbackPage("平台账号", "此页面仅供平台管理员使用。", () => goKbs())
      );
    if (wsStatus === "failed")
      return (
        <PageState
          title="工作区加载失败"
          description="请检查网络连接，或稍后重试。"
          retry={() => void reloadWs()}
        />
      );
    if (!activeWs && wsStatus === "pending")
      return <PageLoading label="正在加载工作区" variant="cards" />;
    if (!workspaces.length)
      return (
        <PageState
          icon={ico(L.Building2, 20)}
          title="还没有加入工作区"
          description={
            canCreateWorkspace
              ? "创建工作区后，可以邀请同事、接入资料并建立知识库。"
              : "请联系团队管理员，使用发给你邮箱的邀请链接加入工作区。"
          }
        >
          {canCreateWorkspace && (
            <Button size="sm" onClick={() => openModal("project")}>
              新建工作区
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => void reloadWs()}>
            刷新工作区
          </Button>
        </PageState>
      );
    if (kbFailure === wsId && route.section !== "system")
      return (
        <PageState
          title="无法加载知识库"
          description="知识库列表暂时不可用，重试后会回到当前页面。"
          retry={() => void reloadKbs()}
        />
      );
    const integrations = (library?: T.KnowledgeBase) => (
      <KbIntegrationsView
        key={wsId}
        config={config}
        workspace={activeWs}
        wsId={wsId}
        kb={library}
        kbs={kbs}
        onSelectScope={goAccess}
        onOpenPage={(kbId, page, pageSection) =>
          goKb(kbId, "wiki", { page, pageSection })
        }
        onNotify={notify}
        onOpenApiKeys={
          hasP("apikey:manage")
            ? () =>
                navigate({
                  section: "governance",
                  wsId,
                  govView: "api-keys",
                  kbId: library?.id,
                })
            : undefined
        }
      />
    );
    if (route.section === "integrations") return integrations();
    if (route.section === "tasks" && !canTasks)
      return fallbackPage("工作区待办", "当前角色没有维护权限。", () =>
        goKbs(),
      );
    if (route.section === "kbs" || route.section === "tasks")
      return (
        <KnowledgeBaseListView
          key={wsId}
          config={config}
          workspace={activeWs}
          refreshTick={overviewTick}
          queue={route.section === "tasks"}
          onOpenTasks={goTasks}
          onOpenJob={(id, jobId) => goKb(id, "jobs", { jobId })}
          lastRead={lastRead?.reader === reader ? lastRead : undefined}
          onClearLastRead={() => setLastRead(undefined)}
          onOpenMyRequests={(kbId) =>
            goKb(kbId, "requests", { myRequests: true })
          }
          onOpenLibrary={() => goKbs()}
          onOpenCreateKb={openKbModal}
          onEnterKb={(id, v) =>
            goKb(
              id,
              v ?? "wiki",
              v === "scenarios" ? { scenarioReview: true } : undefined,
            )
          }
          onOpenPage={(kbId, page, pageSection) =>
            goKb(kbId, "wiki", { page, pageSection })
          }
          query={route.searchQuery ?? ""}
          trust={route.section === "kbs" ? (route.trust ?? "all") : "all"}
          onQueryChange={(searchQuery, trust) =>
            navigate(
              route.section === "kbs"
                ? {
                    section: "kbs",
                    wsId,
                    searchQuery,
                    trust: searchQuery ? (trust ?? route.trust) : undefined,
                  }
                : { section: "tasks", wsId, searchQuery },
              true,
            )
          }
          onOpenMembers={() => goGov("members")}
          onOpenAccess={() => goAccess()}
          onKbsChanged={reloadKbs}
          onNotify={notify}
        />
      );
    if (route.section === "kb") {
      if (!activeKb) {
        return loadingKbs ? (
          <PageLoading label="正在加载知识库" variant={loadingVariant} />
        ) : (
          fallbackPage(
            "知识库不存在",
            "未找到该知识库，可能已被删除或您没有访问权限。",
            () => goKbs(),
          )
        );
      }
      if (route.kbView === "integrations") return integrations(activeKb);
      const id = activeKb.id;
      if (!canAccessKbView)
        return fallbackPage(
          "没有访问权限",
          "当前工作区角色无法使用此功能。",
          () => goKb(id, "wiki"),
        );
      const onSearchQ = (q: string, searchOptions?: R.SearchOptions) =>
        goKb(
          id,
          "search",
          { searchQuery: q || undefined, searchOptions },
          true,
        );
      const onSyncPath = (page: string, title?: string) => {
        if (title) setLastRead({ reader, kbId: id, page, title });
        else if (!page) setLastRead(undefined);
        if (route.page !== page || route.openProvenance)
          goKb(
            id,
            "wiki",
            {
              page,
              openProvenance:
                route.page === page ? route.openProvenance : undefined,
            },
            !route.page || route.page === page,
          );
      };
      return (
        <KnowledgeBaseDetailView
          key={id}
          config={config}
          workspace={activeWs}
          kb={activeKb}
          kbs={kbs}
          activeView={route.kbView}
          searchQuery={route.searchQuery}
          searchOptions={route.searchOptions}
          requestedPage={route.page}
          scenarioReview={route.scenarioReview}
          scenarioEdit={route.scenarioEdit}
          onScenarioChange={(page, searchQuery, scenarioReview, replace) =>
            goKb(
              id,
              "scenarios",
              { page, searchQuery, scenarioReview },
              replace,
            )
          }
          onSyncScenarioEdit={(scenarioEdit, page, replace) =>
            goKb(id, "scenarios", { page, scenarioEdit }, replace)
          }
          requestedSection={route.pageSection}
          openProvenance={route.openProvenance}
          connectionId={route.connectionId}
          jobId={route.jobId}
          proposalId={route.proposalId}
          auditId={route.auditId}
          onSelectProposalId={(proposalId, replace) =>
            goKb(id, "review", { proposalId }, replace)
          }
          onSelectAuditId={(auditId, replace) =>
            goKb(id, "audits", { auditId }, replace)
          }
          onOpenProposal={(proposalId) => goKb(id, "review", { proposalId })}
          onOpenAudit={(auditId) => goKb(id, "audits", { auditId })}
          evalTab={route.evalTab}
          runId={route.runId}
          taskId={route.taskId}
          arm={route.arm}
          onSyncEvalsRoute={(params, replace) =>
            goKb(id, "evals", params, replace)
          }
          onOpenEvals={(params) => goKb(id, "evals", params)}
          ledgerId={route.ledgerId}
          scenarioPath={route.scenarioPath}
          onSyncLedgersRoute={(params, replace) =>
            goKb(
              id,
              "ledgers",
              {
                ledgerId: params.ledgerId,
                scenarioPath: params.scenarioPath,
              },
              replace,
            )
          }
          onOpenLedgers={(scenarioPath) =>
            goKb(id, "ledgers", { scenarioPath })
          }
          graphMode={route.graphMode}
          graphScope={route.graphScope}
          graphRoot={route.graphRoot}
          graphDepth={route.graphDepth}
          impactTarget={route.impactTarget}
          impactKind={route.impactKind}
          impactDirection={route.impactDirection}
          impactDepth={route.impactDepth}
          onSyncGraphRoute={(graphMode, graphScope, extras) =>
            goKb(
              id,
              "graph",
              {
                graphMode,
                graphScope,
                graphRoot: extras?.root,
                graphDepth: extras?.depth,
                impactTarget: extras?.target,
                impactKind: extras?.targetKind,
                impactDirection: extras?.direction,
                impactDepth: extras?.impactDepth,
              },
              true,
            )
          }
          onOpenGraphImpact={(params) =>
            goKb(id, "graph", {
              graphMode: "business",
              graphScope: params?.scope,
              impactTarget: params?.target,
              impactKind: params?.targetKind,
              impactDirection: params?.direction,
              impactDepth: params?.impactDepth,
            })
          }
          onOpenSources={(connectionId) =>
            goKb(id, "sources", { connectionId })
          }
          highlightFeedbackId={route.feedbackId ?? null}
          requestedSessionId={route.sessionId}
          immersive={isImmersive}
          onToggleImmersive={() => setImmersive((v) => !v)}
          onNavigateView={navKb}
          onSearchFullText={(q) => goKb(id, "search", { searchQuery: q })}
          onSyncSearchQuery={onSearchQ}
          onSyncWikiPath={onSyncPath}
          myRequests={route.myRequests}
          requestId={route.requestId}
          onRequestScope={(myRequests, open, requestId) =>
            goKb(
              id,
              "requests",
              { myRequests, requestId: requestId?.trim() || undefined },
              !open,
            )
          }
          onSelectRequestId={(requestId, replace) =>
            goKb(
              id,
              "requests",
              { myRequests: route.myRequests, requestId },
              replace,
            )
          }
          onSyncAskSession={(sessionId, rep) =>
            goKb(id, "ask", { sessionId }, rep)
          }
          onExpandToCrossKbChat={(kbId) =>
            navigate({ section: "chat", wsId, kbId })
          }
          onOpenWikiPage={(page, pageSection, prov) =>
            goKb(id, "wiki", {
              page,
              pageSection,
              openProvenance: prov ? true : undefined,
            })
          }
          onOpenExternalWikiPage={(kbId, page, pageSection) =>
            goKb(kbId, "wiki", { page, pageSection })
          }
          onOpenExternalScenario={(kbId, page) =>
            goKb(kbId, "scenarios", { page })
          }
          onJumpToKbJobs={goJobs}
          onJumpToKbSources={(kbId) => goKb(kbId, "sources")}
          onOpenProposalCountChange={(openProposalCount) =>
            setKbMeta((s) =>
              s.openProposalCount === openProposalCount
                ? s
                : { ...s, openProposalCount },
            )
          }
          onKbUpdated={async () => {
            await reloadKbs();
            refreshBadges();
          }}
          onKbDeleted={async () => {
            await reloadKbs();
            goKbs();
          }}
          onBadgesChanged={refreshBadges}
          onNotify={notify}
        />
      );
    }
    if (route.section === "chat") {
      return (
        <CrossKbChatView
          config={config}
          workspace={activeWs}
          kbs={kbs}
          requestedKbId={route.kbId}
          requestedSessionId={route.sessionId}
          shareToken={route.shareToken}
          onSyncChatRoute={(n, rep) =>
            navigate(
              { section: "chat", wsId, kbId: n.kbId, sessionId: n.sessionId },
              rep,
            )
          }
          onExitSharedView={() => navigate({ section: "chat", wsId })}
          onJumpToCitation={(kbId, page, pageSection) =>
            goKb(kbId, "wiki", { page, pageSection })
          }
          onJumpToKbJobs={goJobs}
          onJumpToKbSources={(kbId) => goKb(kbId, "sources")}
          onOpenCreateKb={openKbModal}
          onNotify={notify}
        />
      );
    }
    if (route.section === "governance") {
      return adminActive ? (
        <ProjectGovernanceView
          key={wsId + route.govView}
          config={config}
          workspace={activeWs}
          kbs={kbs}
          activeView={route.govView}
          sourceKb={kbs.find((kb) => kb.id === route.kbId)}
          onOpenKbIntegrations={goAccess}
          onWorkspaceUpdated={async () => {
            await reloadWs();
          }}
          onWorkspaceDeleted={async () => {
            const f = await reloadWs();
            const n = f.find((w) => w.id !== activeWs?.id) ?? f[0];
            if (n) goKbs(n.id, true);
          }}
          onNotify={notify}
        />
      ) : (
        fallbackPage(
          "工作区治理",
          "当前角色没有工作区治理权限，请联系工作区管理员。",
          () => goKbs(),
          <L.Shield size={16} />,
        )
      );
    }
    return canSys ? (
      <SystemMonitorView
        config={config}
        health={hp.data}
        healthError={hp.err}
        checkingHealth={hp.busy}
        lastCheckedAt={hp.at}
        onSaveConfig={onSaveConfig}
        onRecheckHealth={() => void runHealth()}
      />
    ) : (
      fallbackPage(
        "系统与监控",
        "当前角色没有系统与监控访问权限，请联系工作区管理员。",
        () => goKbs(),
        <L.Activity size={16} />,
      )
    );
  };

  const isKbM = modal.kind === "kb";
  const showScope =
    !isImmersive &&
    (route.section === "kb" ||
      route.section === "users" ||
      route.section === "system" ||
      route.section === "integrations" ||
      route.section === "governance" ||
      (route.section === "chat" && !route.shareToken));

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-white">
      <a
        href="#workspace-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("workspace-content")?.focus();
        }}
        className="fixed top-2 left-3 z-50 -translate-y-[150%] rounded-[6px] bg-white px-3 py-2 font-medium text-[#1D63DF] shadow-[0_0_0_1px_rgba(15,15,16,0.08),0_8px_20px_-4px_rgba(15,15,16,0.12)] focus:translate-y-0"
      >
        前往主要内容
      </a>
      {!isImmersive && (
        <>
          <aside
            className={cn(
              "hidden h-full shrink-0 flex-col border-r border-sidebar-border bg-sidebar pl-[env(safe-area-inset-left,0px)] text-sidebar-foreground min-[860px]:flex",
              collapsed
                ? "w-[calc(64px+env(safe-area-inset-left,0px))]"
                : "w-[calc(224px+env(safe-area-inset-left,0px))]",
            )}
          >
            {collapsed ? (
              <div className="flex h-full flex-col items-center overflow-x-hidden py-2.5">
                <div className="flex h-9 w-full items-center justify-center">
                  <BrandEmblem size={22} />
                </div>
                <div className="mt-1 flex flex-col items-center">
                  {tipBtn(
                    "展开菜单栏",
                    RAIL,
                    () => setCollapsed(false),
                    ico(L.PanelLeftOpen, 16),
                  )}
                </div>
                <div className="my-2 h-px w-8 bg-sidebar-border" />
                <div
                  key={activeSidebarPanel}
                  ref={desktopPanelRef}
                  tabIndex={-1}
                  className="okf-nav-panel flex min-h-0 w-full flex-1 flex-col items-center outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#3782FF]"
                >
                  <div className="flex shrink-0 flex-col items-center gap-1">
                    {activeSidebarPanel === "workspace" && (
                      <>
                        {renderSwitcher("ws", true)}
                        {activeWs &&
                          tipBtn(
                            "快速查找",
                            RAIL,
                            () => setFinding(true),
                            ico(L.Search, 15),
                          )}
                      </>
                    )}
                    {activeSidebarPanel === "workspace-admin" &&
                      tipBtn(
                        "返回工作区",
                        RAIL,
                        () => {
                          if (route.section === "governance")
                            goKbs(wsId, false, focusDesktopPanel);
                          else focusDesktopPanel();
                        },
                        ico(L.ArrowLeft, 15),
                        "right",
                        "back-ws",
                        "返回工作区知识库列表",
                        true,
                      )}
                    {activeSidebarPanel === "kb-root" && (
                      <>
                        {tipBtn(
                          `返回工作区 · ${activeWs?.name ?? "工作区"}`,
                          RAIL,
                          () => goKbs(wsId, false, focusDesktopPanel),
                          ico(L.ArrowLeft, 15),
                          "right",
                          "back-ws",
                          "返回工作区知识库列表",
                          true,
                        )}
                        {renderSwitcher("kb", true)}
                        {activeWs &&
                          tipBtn(
                            "快速查找",
                            RAIL,
                            () => setFinding(true),
                            ico(L.Search, 15),
                          )}
                      </>
                    )}
                    {(activeSidebarPanel === "kb-ingest" ||
                      activeSidebarPanel === "kb-governance") &&
                      tipBtn(
                        `返回 ${activeKb?.name ?? "知识库"}`,
                        RAIL,
                        () => {
                          pendingPanelFocusRef.current = "desktop";
                          setNavBrowseLevel("kb-root");
                        },
                        ico(L.ArrowLeft, 15),
                        "right",
                        "back-kb",
                        "返回知识库菜单",
                        true,
                      )}
                  </div>
                  <div className="my-2 h-px w-8 shrink-0 bg-sidebar-border" />
                  <nav
                    aria-label={panelNavAria}
                    className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto"
                  >
                    {panelPrimaryItems.map(renderRailItem)}
                    {panelSecondaryItems.length > 0 && (
                      <>
                        <div className="my-1 h-px w-6 shrink-0 bg-sidebar-border" />
                        {panelSecondaryItems.map(renderRailItem)}
                      </>
                    )}
                  </nav>
                </div>
                {renderFooter(true)}
              </div>
            ) : (
              renderExpanded(false)
            )}
          </aside>
          <Sh.Sheet
            open={sheetOpen}
            onOpenChange={(open) => {
              if (open) setSheetOpen(true);
              else closeSheet();
            }}
          >
            <Sh.SheetContent
              side="left"
              showCloseButton={false}
              className="w-[min(86vw,288px)] gap-0 border-r border-sidebar-border bg-sidebar p-0 text-sidebar-foreground sm:max-w-[288px]"
            >
              <Sh.SheetTitle className="sr-only">工作区导航栏</Sh.SheetTitle>
              <Sh.SheetDescription className="sr-only">
                切换工作区与控制台功能模块
              </Sh.SheetDescription>
              {renderExpanded(true)}
            </Sh.SheetContent>
          </Sh.Sheet>
        </>
      )}

      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white pr-[env(safe-area-inset-right,0px)]",
          isImmersive && "pl-[env(safe-area-inset-left,0px)]",
        )}
      >
        {showScope && (
          <div className="flex min-h-[calc(2.75rem+env(safe-area-inset-top,0px))] shrink-0 items-center justify-between border-b border-[#E4E6EB] bg-white pt-[env(safe-area-inset-top)] pr-3.5 pl-[max(0.875rem,env(safe-area-inset-left))] min-[860px]:hidden">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={openMobile}
              aria-label="打开工作区导航栏"
            >
              {ico(L.Menu, 18)}
            </Button>
            <div className="flex min-w-0 items-center justify-center gap-1.5 text-[13px]">
              <button
                type="button"
                className="min-w-0 cursor-pointer truncate font-medium text-[#5C626E] hover:text-[#0F0F10]"
                title={activeWs?.name ?? "工作区"}
                onClick={() => goKbs()}
              >
                {activeWs?.name ?? "工作区"}
              </button>
              {activeKb && (
                <>
                  {ico(L.ChevronRight, 12, "shrink-0 text-[#8C93A1]")}
                  <span
                    className="min-w-0 truncate font-semibold text-[#0F0F10]"
                    title={activeKb.name}
                  >
                    {activeKb.name}
                  </span>
                </>
              )}
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="快速查找"
              onClick={() => setFinding(true)}
              disabled={!activeWs}
            >
              {ico(L.Search, 17)}
            </Button>
          </div>
        )}
        <main
          id="workspace-content"
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white outline-none"
        >
          <PageNavProvider
            value={{
              onOpen: isImmersive || showScope ? null : openMobile,
            }}
          >
            <ErrorBoundary
              resetKey={`${route.section}:${wsId}:${route.section === "kb" ? `${route.kbId}:${route.kbView}` : route.section === "governance" ? route.govView : ""}`}
            >
              <Suspense fallback={<PageLoading variant={loadingVariant} />}>
                {renderView()}
              </Suspense>
            </ErrorBoundary>
          </PageNavProvider>
        </main>
      </div>

      {activeWs && finding && (
        <WorkspaceFinder
          config={config}
          workspace={activeWs}
          kbs={kbs}
          onClose={() => setFinding(false)}
          navigate={navigate}
        />
      )}
      <D.Dialog
        open={modal.kind !== null}
        onOpenChange={(o) => {
          if (!o && !modal.busy) setModal(INIT_MODAL);
        }}
      >
        <D.DialogBackdrop />
        <D.DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <D.DialogTitle>
                {isKbM ? "新建知识库" : "新建工作区"}
              </D.DialogTitle>
              <D.DialogDescription>
                {isKbM
                  ? `在工作区「${activeWs?.name ?? "默认工作区"}」下新建知识库。`
                  : "按工作区隔离知识库、成员权限与 API 密钥。"}
              </D.DialogDescription>
            </div>
            <D.DialogClose
              aria-label={isKbM ? "关闭新建知识库弹窗" : "关闭新建工作区弹窗"}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            >
              {ico(L.X, 15)}
            </D.DialogClose>
          </div>
          <form
            className="flex flex-col gap-4"
            onSubmit={submitModal}
            aria-busy={modal.busy}
          >
            <Field name={isKbM ? "modalKbName" : "newProjectName"}>
              <FieldLabel>{isKbM ? "知识库名称" : "工作区名称"}</FieldLabel>
              <Input
                autoFocus
                maxLength={120}
                value={modal.name}
                onValueChange={(name) =>
                  setModal((s) => ({ ...s, name, error: undefined }))
                }
                placeholder={
                  isKbM
                    ? "例如：支付网关架构与接口规范"
                    : "输入团队或工作区名称"
                }
                required
              />
            </Field>
            {isKbM && (
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    [
                      "modalKbMode",
                      "知识库类型",
                      MODES,
                      modal.mode,
                      (v: unknown) => {
                        if (v === "hybrid" || v === "docs" || v === "code")
                          setModal((s) => ({ ...s, mode: v }));
                      },
                    ],
                    [
                      "modalKbLang",
                      "知识库语言",
                      LANGS,
                      modal.lang,
                      (v: unknown) => {
                        if (typeof v === "string" && v)
                          setModal((s) => ({ ...s, lang: v }));
                      },
                    ],
                  ] as const
                ).map(([name, label, items, value, onValueChange]) => (
                  <Field key={name} name={name}>
                    <FieldLabel>{label}</FieldLabel>
                    <Sel.Select
                      items={items}
                      value={value}
                      onValueChange={onValueChange}
                    >
                      <Sel.SelectTrigger>
                        <Sel.SelectValue />
                      </Sel.SelectTrigger>
                      <Sel.SelectContent>
                        {items.map((i) => (
                          <Sel.SelectItem key={i.value} value={i.value}>
                            {i.label}
                          </Sel.SelectItem>
                        ))}
                      </Sel.SelectContent>
                    </Sel.Select>
                  </Field>
                ))}
              </div>
            )}
            <Field name={isKbM ? "modalKbDesc" : "newProjectDesc"}>
              <FieldLabel>简介（可选）</FieldLabel>
              <Input
                maxLength={1000}
                value={modal.desc}
                onValueChange={(desc) => setModal((s) => ({ ...s, desc }))}
                placeholder={
                  isKbM ? "这个库有哪些内容，适合谁查阅？" : "说明工作区的用途"
                }
              />
            </Field>
            {isKbM && (
              <fieldset className="flex flex-col gap-1.5">
                <legend className="mb-2 text-[13px] font-medium">
                  从哪里开始
                </legend>
                {CONTENT_START.map(([value, Icon, label, hint]) => (
                  <label
                    key={value}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded-[8px] border border-[#E4E6EB] px-3 py-2.5 hover:bg-[#FAFBFD]",
                      modal.start === value && "border-[#3782FF] bg-[#EEF4FF]",
                    )}
                  >
                    <Icon
                      size={17}
                      className="shrink-0 text-[#474B54]"
                      aria-hidden
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-[13px] font-medium text-[#0F0F10]">
                        {label}
                      </span>
                      <span className="text-xs leading-relaxed text-[#5C626E]">
                        {hint}
                      </span>
                    </span>
                    <input
                      type="radio"
                      name="start"
                      value={value}
                      checked={modal.start === value}
                      className="size-4 shrink-0 accent-[#256FE8]"
                      onChange={() => setModal((s) => ({ ...s, start: value }))}
                    />
                  </label>
                ))}
              </fieldset>
            )}
            <div className="min-h-5 text-[13px] leading-5 text-[#B42318]">
              {modal.error && (
                <p role="alert" className="m-0">
                  {modal.error}
                </p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <D.DialogClose
                disabled={modal.busy}
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                取消
              </D.DialogClose>
              <Button
                type="submit"
                size="sm"
                disabled={modal.busy || !modal.name.trim()}
              >
                {modal.busy
                  ? ico(L.Loader2, 14, "animate-spin")
                  : ico(L.Plus, 14)}
                {modal.busy ? "创建中..." : isKbM ? "立即创建" : "创建工作区"}
              </Button>
            </div>
          </form>
        </D.DialogContent>
      </D.Dialog>
      <Toaster />
    </div>
  );
}

export function App() {
  const [config, setConfig] = useState<T.ApiConfig>(loadCfg);
  const [route, setRoute] = useState<R.AppRoute>(() =>
    R.parseAppRoute(
      window.location.pathname,
      window.location.search,
      lsGet(WS_KEY) ?? "ws-default",
    ),
  );

  const unsaved = useRef<string | null>(null);
  const step = useRef<number>(window.history.state?.okfStep ?? 0);
  const [leave, setLeave] = useState<{
    label: string;
    proceed: () => void;
  } | null>(null);

  const navigate = useCallback(
    (next: R.AppRoute, replace = false, onProceed?: () => void) => {
      const url = R.buildAppUrl(next);
      if (url === window.location.pathname + window.location.search) return;
      const proceed = () => {
        onProceed?.();
        if (replace)
          window.history.replaceState({ okfStep: step.current }, "", url);
        else window.history.pushState({ okfStep: ++step.current }, "", url);
        setRoute(next);
      };
      if (unsaved.current && !R.isStandaloneAuthRoute(next))
        setLeave({ label: unsaved.current, proceed });
      else proceed();
    },
    [],
  );

  useEffect(() => {
    const url = R.buildAppUrl(route);
    if (
      window.history.state?.okfStep === undefined ||
      window.location.pathname + window.location.search !== url
    )
      window.history.replaceState({ okfStep: step.current }, "", url);
  }, [route]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const index = event.state?.okfStep ?? 0;
      const delta = index - step.current;
      if (unsaved.current && delta) {
        window.history.go(-delta);
        setLeave({
          label: unsaved.current,
          proceed: () => window.history.go(delta),
        });
        return;
      }
      if (!delta && unsaved.current) return;
      step.current = index;
      setRoute(
        R.parseAppRoute(
          window.location.pathname,
          window.location.search,
          lsGet(WS_KEY) ?? "ws-default",
        ),
      );
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const onUnauth = useCallback(
    () =>
      navigate(
        {
          section: "login",
          redirect: R.sanitizeRedirectPath(
            `${window.location.pathname}${window.location.search}`,
          ),
        },
        true,
      ),
    [navigate],
  );
  const onSave = useCallback((next: T.ApiConfig) => {
    setConfig(next);
    lsSet(CFG_KEY, JSON.stringify(next));
    notifyToast("已更新 API 连接配置", "success");
  }, []);

  return (
    <AuthProvider config={config} onUnauthorized={onUnauth}>
      <UnsavedContext.Provider value={unsaved}>
        <AppContent
          config={config}
          route={route}
          navigate={navigate}
          onSaveConfig={onSave}
        />
      </UnsavedContext.Provider>
      <AD.AlertDialog
        open={!!leave}
        onOpenChange={(open) => {
          if (!open) setLeave(null);
        }}
      >
        <AD.AlertDialogBackdrop />
        <AD.AlertDialogContent>
          <AD.AlertDialogTitle>放弃未保存的修改？</AD.AlertDialogTitle>
          <AD.AlertDialogDescription>
            {leave?.label}有未保存的修改，离开后将丢失。
          </AD.AlertDialogDescription>
          <div className="flex justify-end gap-2">
            <AD.AlertDialogClose>继续编辑</AD.AlertDialogClose>
            <AD.AlertDialogClose
              value="confirm"
              data-agent-confirm="放弃当前修改并离开页面"
              onClick={() => {
                unsaved.current = null;
                leave?.proceed();
              }}
            >
              放弃修改
            </AD.AlertDialogClose>
          </div>
        </AD.AlertDialogContent>
      </AD.AlertDialog>
    </AuthProvider>
  );
}
