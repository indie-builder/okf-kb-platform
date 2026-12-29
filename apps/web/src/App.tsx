import * as L from "lucide-react";
import {
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import * as api from "@/api";
import { BrandEmblem } from "@/components/BrandEmblem";
import { ConnectionPopover } from "@/components/ConnectionPopover";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  MobileNavProvider,
  PageHeader,
  PageShell,
} from "@/components/layout/PageShell";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import * as D from "@/components/ui/dialog";
import * as DM from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Sel from "@/components/ui/select";
import * as Sh from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { notifyToast, Toaster } from "@/components/ui/toast";
import * as Tip from "@/components/ui/tooltip";
import { AuthProvider, useAuth, usePermissions } from "@/lib/auth-context";
import * as R from "@/lib/router";
import { cn } from "@/lib/utils";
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
const PROJ_PRESETS = ["支付核心研发", "产品文档中心", "基础架构平台"];
const KB_PRESETS: Array<[string, T.KnowledgeBaseMode, string]> = [
  ["研发架构与源码", "hybrid", "研发架构与源码库"],
  ["产品与业务文档", "docs", "产品与业务文档库"],
  ["核心代码仓库", "code", "核心代码知识库"],
];
const ACTIVE_JOBS = new Set<T.CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const TRIG =
  "group cursor-pointer outline-none transition-[background-color,color,box-shadow] duration-150 hover:bg-[#1C1C1D] hover:text-white focus-visible:shadow-[inset_0_0_0_1.5px_#3782FF] data-open:bg-[#1C1C1D] data-open:text-white";
const SUB =
  "text-white/60 transition-colors group-hover:text-white/80 group-data-[open]:text-white/80";
const MACT =
  "bg-[#E6F0FF]/70 font-medium text-[#1B5FD6] data-highlighted:bg-[#E6F0FF] data-highlighted:text-[#1B5FD6]";
const RAIL =
  "relative size-9 rounded-[10px] text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white";

type Icon = ComponentType<{
  size?: number;
  className?: string;
  "aria-hidden"?: boolean | "true";
}>;
type NavItem = {
  key: string;
  label: string;
  Icon: Icon;
  active: boolean;
  drill?: boolean;
  badge?: ReactNode;
  dot?: "blue" | "amber";
  onClick: () => void;
};
type Modal = {
  kind: "project" | "kb" | null;
  name: string;
  desc: string;
  showDesc: boolean;
  mode: T.KnowledgeBaseMode;
  lang: string;
  busy: boolean;
};
const EMPTY_META = {
  pageCount: 0,
  sourceCount: 0,
  driftCount: 0,
  openFeedbackCount: 0,
  openProposalCount: 0,
  hasActiveJob: false,
};
const INIT_MODAL: Modal = {
  kind: null,
  name: "",
  desc: "",
  showDesc: false,
  mode: "hybrid",
  lang: "zh-CN",
  busy: false,
};

const ico = (I: Icon, size = 14, className?: string) => (
  <I size={size} className={className} aria-hidden="true" />
);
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

function initials(name?: string | null, email?: string | null) {
  const clean = (v: string) =>
    v.replace(/[(\uFF08][^)\uFF09]*[)\uFF09]?/g, "").trim();
  const s =
    (name ? clean(name) : "") ||
    (email ? clean(email.split("@")[0] ?? email) : "");
  if (!s) return "OK";
  const cjk = s.match(/[\u4E00-\u9FFF]/g);
  if (cjk?.length) return cjk.slice(0, 2).join("");
  const p = s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (p.length >= 2)
    return `${Array.from(p[0])[0]}${Array.from(p[1])[0]}`.toUpperCase();
  return p.length ? Array.from(p[0]).slice(0, 2).join("").toUpperCase() : "OK";
}

function ModeIcon({
  mode,
  menu,
}: {
  mode: T.KnowledgeBaseMode;
  menu?: boolean;
}) {
  const I = mode === "docs" ? L.FileText : mode === "code" ? L.Code2 : L.Layers;
  const tone =
    mode === "docs"
      ? menu
        ? "bg-[#F1F2F4] text-[#4B5563]"
        : "bg-white/10 text-white/75 transition-colors group-hover:text-white group-data-[open]:text-white"
      : menu
        ? "bg-[#E6F0FF] text-[#1B5FD6]"
        : "bg-[#3782FF]/15 text-[#3782FF]";
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center",
        menu ? "size-6 rounded-[6px]" : "size-8 rounded-lg",
        tone,
      )}
    >
      {ico(I, menu ? 13 : 15)}
    </span>
  );
}

const tipBtn = (
  tip: string,
  cls: string,
  onClick: () => void,
  child: ReactNode,
  side: "right" | "bottom" = "right",
  key?: string,
) => (
  <Tip.Tooltip key={key}>
    <Tip.TooltipTrigger
      render={
        <Button
          variant="ghost"
          size="icon"
          aria-label={tip}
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
      <p className="m-0 text-sm text-[#6B7280]">{msg}</p>
      <Button variant="outline" size="sm" onClick={onBack}>
        返回知识库体系
      </Button>
    </div>
  </PageShell>
);

function AppContent(p: {
  config: T.ApiConfig;
  route: R.AppRoute;
  navigate: (next: R.AppRoute, replace?: boolean) => void;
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
  const canSys = Boolean(
    canGov ||
    auth.principal?.kind === "dev_fallback" ||
    auth.principal?.systemRole === "platform_admin",
  );
  const canCreateKb = hasP("kb:create");
  const canProd = hasAny(["source:write", "compile:run", "sync:manage"]);
  const canQual = hasAny(["page:write", "compile:run"]);
  const canFb = hasP("page:write");
  const firstGov: R.GovernanceSubView = hasP("member:manage")
    ? "members"
    : hasP("apikey:manage")
      ? "api-keys"
      : hasP("audit:read")
        ? "audit"
        : "settings";

  const [hp, setHp] = useState<{
    data: T.HealthReadyResponse | null;
    err: string | null;
    busy: boolean;
    at: string | null;
  }>({ data: null, err: null, busy: false, at: null });
  const [retrying, setRetrying] = useState(false);
  const [workspaces, setWorkspaces] = useState<T.Workspace[]>([]);
  const [kbs, setKbs] = useState<T.KnowledgeBase[]>([]);
  const [loadingKbs, setLoadingKbs] = useState(true);
  const [overviewTick, setOverviewTick] = useState(0);
  const [kbMeta, setKbMeta] = useState(EMPTY_META);
  const [badgeTick, setBadgeTick] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => lsGet(SB_KEY) === "1");
  const [immersive, setImmersive] = useState(false);
  const [modal, setModal] = useState<Modal>(INIT_MODAL);

  const authFailed = Boolean(
    !auth.loading && auth.error && !auth.authenticated,
  );
  const ready =
    !auth.loading &&
    !authFailed &&
    !auth.status?.setupRequired &&
    (!auth.status?.authRequired || auth.authenticated);
  const activeKbId = route.section === "kb" ? route.kbId : null;

  useEffect(() => {
    if (
      route.section !== "kb" ||
      route.kbView !== "wiki" ||
      (route.wikiMode && route.wikiMode !== "docs")
    )
      setImmersive(false);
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

  const reloadWs = useCallback(async () => {
    if (!ready) return [] as T.Workspace[];
    try {
      const list = await api.listWorkspaces(config);
      setWorkspaces(list);
      if (
        list.length &&
        !R.isStandaloneAuthRoute(route) &&
        route.section !== "account" &&
        !list.some((w) => w.id === wsId)
      ) {
        navigate(
          {
            section: "kbs",
            wsId: (list.find((w) => w.id === "ws-default") ?? list[0]).id,
          },
          true,
        );
      }
      return list;
    } catch (err) {
      notify(err instanceof Error ? err.message : "加载项目列表失败", "error");
      return [];
    }
  }, [ready, config, notify, route, wsId, navigate]);

  const reloadKbs = useCallback(async () => {
    if (!ready || !wsId) {
      setKbs([]);
      setLoadingKbs(false);
      return;
    }
    setLoadingKbs(true);
    try {
      setKbs(await api.listKbs(config, wsId));
      setOverviewTick((n) => n + 1);
    } catch (err) {
      notify(
        err instanceof Error ? err.message : "加载知识库列表失败",
        "error",
      );
    } finally {
      setLoadingKbs(false);
    }
  }, [ready, config, wsId, notify]);

  useEffect(() => {
    if (!ready || !activeKbId) {
      setKbMeta(EMPTY_META);
      return;
    }
    let off = false;
    const q = <V,>(pr: Promise<V>, fb: V) => pr.catch(() => fb);
    const fb = (status: "open" | "triaged") =>
      canFb
        ? q(
            api
              .listKbFeedback(config, activeKbId, {
                status,
                rating: "down",
                page: 1,
                pageSize: 1,
              })
              .then((r) => r.pagination?.total ?? r.feedback.length),
            0,
          )
        : 0;
    void Promise.all([
      q(
        api.listPages(config, activeKbId).then((r) => r.length),
        0,
      ),
      q(
        api.listSources(config, activeKbId).then((r) => r.length),
        0,
      ),
      q(
        api.getClaims(config, activeKbId).then((r) => r.issues?.length ?? 0),
        0,
      ),
      q(
        api
          .listJobs(config, activeKbId)
          .then((r) => r.some((j) => ACTIVE_JOBS.has(j.status))),
        false,
      ),
      fb("open"),
      fb("triaged"),
      q(
        api
          .listKbProposals(config, activeKbId, {
            status: "open",
            page: 1,
            pageSize: 1,
          })
          .then((r) => r.openCount ?? r.pagination?.total ?? r.items.length),
        0,
      ),
    ]).then(
      ([
        pageCount,
        sourceCount,
        driftCount,
        hasActiveJob,
        oFb,
        tFb,
        openProposalCount,
      ]) => {
        if (!off)
          setKbMeta({
            pageCount,
            sourceCount,
            driftCount,
            hasActiveJob,
            openFeedbackCount: oFb + tFb,
            openProposalCount,
          });
      },
    );
    return () => {
      off = true;
    };
  }, [ready, activeKbId, config, badgeTick, canFb]);

  useEffect(() => {
    if (!ready || !activeKbId || !kbMeta.hasActiveJob) return undefined;
    let off = false;
    let busy = false;
    const poll = async () => {
      if (off || busy || document.hidden) return;
      busy = true;
      try {
        const jobs = await api.listJobs(config, activeKbId);
        if (!off && !jobs.some((j) => ACTIVE_JOBS.has(j.status))) {
          setKbMeta((s) => ({ ...s, hasActiveJob: false }));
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
  }, [ready, activeKbId, kbMeta.hasActiveJob, config]);

  useEffect(() => {
    if (ready) {
      void runHealth();
      void reloadWs();
    }
  }, [ready, runHealth, reloadWs]);
  useEffect(() => {
    if (ready && wsId) {
      lsSet(WS_KEY, wsId);
      void reloadKbs();
    }
  }, [ready, wsId, reloadKbs]);

  const activeWs =
    workspaces.find((w) => w.id === wsId) ?? workspaces[0] ?? null;
  const activeKb =
    route.section === "kb"
      ? (kbs.find((k) => k.id === route.kbId) ?? null)
      : null;
  const wsItems = useMemo(() => {
    const roles = new Map(auth.workspaces.map((w) => [w.id, w.role]));
    return workspaces.length
      ? workspaces.map((w) => ({
          id: w.id,
          label: w.name,
          role: roles.get(w.id),
        }))
      : [{ id: wsId || "ws-default", label: "默认项目", role: undefined }];
  }, [workspaces, wsId, auth.workspaces]);

  const refreshBadges = useCallback(() => setBadgeTick((n) => n + 1), []);
  const openMobile = useCallback(() => setSheetOpen(true), []);
  const goKbs = (id = wsId, rep = false) => {
    navigate({ section: "kbs", wsId: id }, rep);
    setSheetOpen(false);
  };
  const goKb = (
    kbId: string,
    kbView: R.KbSubView,
    extra?: Partial<Extract<R.AppRoute, { section: "kb" }>>,
    rep = false,
  ) => {
    navigate({ section: "kb", wsId, kbId, kbView, ...extra }, rep);
    setSheetOpen(false);
  };
  const goGov = (govView: R.GovernanceSubView) => {
    navigate({ section: "governance", wsId, govView });
    setSheetOpen(false);
  };
  const goSys = () => {
    navigate({ section: "system", wsId });
    setSheetOpen(false);
  };
  const openModal = (kind: "project" | "kb") => {
    setSheetOpen(false);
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
    setSheetOpen(false);
    notify("已退出当前账号", "info");
    if (auth.status?.authRequired) navigate({ section: "login" }, true);
  };

  const submitModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal.kind || !modal.name.trim() || (modal.kind === "kb" && !activeWs))
      return;
    setModal((s) => ({ ...s, busy: true }));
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
        notify(`已新建项目「${ws.name}」`, "success");
      } else if (activeWs) {
        const kb = await api.createKb(config, activeWs.id, {
          name: modal.name.trim(),
          mode: modal.mode,
          language: modal.lang.trim() || "zh-CN",
          description: desc,
        });
        setModal(INIT_MODAL);
        await reloadKbs();
        goKb(kb.id, "sources");
        notify(`已创建知识库「${kb.name}」`, "success");
      }
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : modal.kind === "project"
            ? "新建项目失败"
            : "创建知识库失败",
        "error",
      );
      setModal((s) => ({ ...s, busy: false }));
    }
  };

  if (auth.loading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#F5F7FA] text-[13px] text-[#6B7280]">
        {ico(L.Loader2, 20, "animate-spin text-[#3782FF]")}
        <span>正在初始化控制台会话...</span>
        <Toaster />
      </div>
    );
  }

  if (authFailed) {
    return (
      <div className="flex min-h-full w-full flex-col items-center justify-center bg-[#F5F7FA] px-4 py-10">
        <div className="w-full max-w-[420px] rounded-[16px] border border-[#E5E7EB] bg-white p-8 shadow-[0_1px_3px_rgba(15,15,16,0.04)]">
          <div className="mb-5 flex items-center gap-2.5">
            <BrandEmblem size={30} />
            <span className="text-[16px] font-bold tracking-tight text-[#0F0F10]">
              OKF-KB
            </span>
          </div>
          <h1 className="m-0 text-[18px] font-bold tracking-[-0.02em] text-[#0F0F10]">
            无法连接认证服务
          </h1>
          <p className="m-0 mt-1 text-[13px] leading-relaxed text-[#6B7280]">
            控制台未能获取服务端认证状态，请确认后端服务已启动并检查网络连接。
          </p>
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-[10px] border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]"
          >
            {ico(L.AlertCircle, 15, "mt-0.5 shrink-0")}
            <span className="min-w-0 break-words">{auth.error}</span>
          </div>
          <div className="mt-5 flex flex-col gap-2">
            <Button
              className="h-9 w-full rounded-[10px]"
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
                className="h-9 w-full rounded-[10px]"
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
  const uInit = initials(auth.user?.name, auth.user?.email);

  const mode: "primary" | "kb" | "governance" =
    route.section === "kb"
      ? "kb"
      : route.section === "governance"
        ? "governance"
        : "primary";
  const qCount =
    kbMeta.driftCount + kbMeta.openFeedbackCount + kbMeta.openProposalCount;
  const iconSz = mode === "primary" ? 17 : 16;
  const navKb = (v: R.KbSubView) => {
    if (route.section === "kb")
      goKb(
        route.kbId,
        v,
        v === "wiki"
          ? { page: route.page, pageSection: route.pageSection }
          : undefined,
      );
  };

  const kbI = (
    k: R.KbSubView,
    l: string,
    Icon: Icon,
    ext?: Partial<NavItem>,
  ): NavItem => ({
    key: k,
    label: l,
    Icon,
    active: route.section === "kb" && route.kbView === k,
    onClick: () => navKb(k),
    ...ext,
  });
  const govI = (k: R.GovernanceSubView, l: string, Icon: Icon): NavItem => ({
    key: k,
    label: l,
    Icon,
    active: route.section === "governance" && route.govView === k,
    onClick: () => goGov(k),
  });
  const srcB = kbMeta.sourceCount > 0 && (
    <span className="ml-auto rounded-md bg-white/8 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white/65">
      {kbMeta.sourceCount}
    </span>
  );
  const qB = kbMeta.hasActiveJob ? (
    ico(L.Loader2, 12, "ml-auto animate-spin text-[#3782FF]")
  ) : qCount > 0 ? (
    <span className="ml-auto rounded-md bg-[#F59E0B]/20 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-[#F59E0B]">
      {qCount}
    </span>
  ) : undefined;

  const navGroups = (
    mode === "primary"
      ? [
          [
            "工作台",
            [
              {
                key: "kbs",
                label: "知识库体系",
                Icon: L.FolderKanban,
                active: route.section === "kbs",
                onClick: () => goKbs(),
              },
              {
                key: "chat",
                label: "跨库智能问答",
                Icon: L.MessageSquareText,
                active: route.section === "chat",
                onClick: () => {
                  navigate({ section: "chat", wsId });
                  setSheetOpen(false);
                },
              },
            ],
          ],
          [
            "项目与系统",
            [
              canGov && {
                key: "governance",
                label: "项目治理",
                Icon: L.Shield,
                active: route.section === "governance",
                drill: true,
                onClick: () => goGov(firstGov),
              },
              canSys && {
                key: "system",
                label: "系统与监控",
                Icon: L.Activity,
                active: route.section === "system",
                onClick: goSys,
              },
            ],
          ],
        ]
      : mode === "kb"
        ? [
            [
              "知识",
              [
                kbI("wiki", "知识文档", L.BookOpen),
                kbI("ask", "智能问答", L.MessageSquareText),
              ],
            ],
            [
              "内容",
              [
                canProd &&
                  kbI("sources", "资料接入", L.Database, { badge: srcB }),
                (canProd || canQual) &&
                  kbI("quality", "更新与质量", L.Activity, {
                    dot: kbMeta.hasActiveJob
                      ? "blue"
                      : qCount > 0
                        ? "amber"
                        : undefined,
                    badge: qB,
                  }),
              ],
            ],
            [
              "开发与设置",
              [
                kbI("integrations", "API 与 MCP", L.Workflow),
                hasP("kb:update") && kbI("settings", "知识库设置", L.Settings),
              ],
            ],
          ]
        : ([
            [
              "访问控制",
              [
                hasP("member:manage") &&
                  govI("members", "成员与权限 (RBAC)", L.Users),
                hasP("apikey:manage") &&
                  govI("api-keys", "API 密钥", L.KeyRound),
              ],
            ],
            [
              "安全与项目",
              [
                hasP("audit:read") && govI("audit", "审计日志", L.ScrollText),
                (hasP("workspace:update") || hasP("workspace:delete")) &&
                  govI("settings", "项目设置", L.Settings),
              ],
            ],
          ] as Array<[string, Array<NavItem | false>]>)
  )
    .map(([label, list]) => ({
      label: label as string,
      items: (list as Array<NavItem | false>).filter((x): x is NavItem =>
        Boolean(x),
      ),
    }))
    .filter((g) => g.items.length > 0);

  const navAria =
    mode === "primary"
      ? "项目主导航"
      : mode === "kb"
        ? "知识库二级导航"
        : "项目治理二级导航";
  const backLabel = mode === "kb" ? "返回知识库体系" : "返回工作台";
  const isImmersive =
    immersive &&
    route.section === "kb" &&
    route.kbView === "wiki" &&
    (!route.wikiMode || route.wikiMode === "docs") &&
    activeKb !== null;

  const renderSwitcher = (kind: "ws" | "kb", compact = false) => {
    const isKb = kind === "kb";
    const name = isKb
      ? (activeKb?.name ?? (loadingKbs ? "加载知识库..." : "知识库"))
      : (activeWs?.name ?? "默认项目");
    const m = activeKb?.mode ?? "hybrid";
    const trigger = compact ? (
      <Tip.Tooltip>
        <Tip.TooltipTrigger
          render={
            <DM.DropdownMenuTrigger
              aria-label={`切换知识库：${name}`}
              className={cn(
                "inline-flex size-9 items-center justify-center rounded-[10px] text-white/85",
                TRIG,
              )}
            >
              <ModeIcon mode={m} />
            </DM.DropdownMenuTrigger>
          }
        />
        <Tip.TooltipContent side="right">切换知识库：{name}</Tip.TooltipContent>
      </Tip.Tooltip>
    ) : (
      <DM.DropdownMenuTrigger
        aria-label={isKb ? "切换当前知识库" : "切换当前项目"}
        className={cn(
          "flex w-full items-center gap-2 rounded-[8px] text-white",
          isKb
            ? "h-auto justify-start gap-2.5 px-2 py-1.5 text-left"
            : "h-9 justify-between px-2.5 text-[13.5px] font-medium",
          TRIG,
        )}
      >
        {isKb ? (
          <>
            <ModeIcon mode={m} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold leading-tight text-white">
                {name}
              </span>
              <span className="mt-0.5 block truncate text-[11px] leading-tight text-white/55 transition-colors group-hover:text-white/75 group-data-[open]:text-white/75">
                {MODES.find((i) => i.value === m)?.label ?? "混合库"}
              </span>
            </span>
          </>
        ) : (
          <span className="min-w-0 truncate">{name}</span>
        )}
        {ico(L.ChevronsUpDown, 14, cn("shrink-0", SUB))}
      </DM.DropdownMenuTrigger>
    );
    const items = isKb
      ? kbs.map((kb) => ({
          id: kb.id,
          label: kb.name,
          active: kb.id === activeKbId,
          lead: <ModeIcon mode={kb.mode} menu />,
          onSelect: () => {
            setSheetOpen(false);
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
    const listEl = items.length ? (
      items.map((it) => (
        <DM.DropdownMenuItem
          key={it.id}
          onSelect={it.onSelect}
          className={cn("justify-between gap-2", it.active && MACT)}
        >
          {"lead" in it ? (
            <span className="flex min-w-0 items-center gap-2">
              {it.lead}
              <span className="min-w-0 truncate">{it.label}</span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{it.label}</span>
          )}
          <span className="flex shrink-0 items-center gap-1.5">
            {"role" in it && it.role && (
              <Badge
                variant={it.active ? "accent" : "secondary"}
                className="px-1.5 py-0 text-[10.5px]"
              >
                {ROLES[it.role]}
              </Badge>
            )}
            {it.active && ico(L.Check, 13, "shrink-0 text-[#3782FF]")}
          </span>
        </DM.DropdownMenuItem>
      ))
    ) : (
      <div className="px-2.5 py-2 text-[12px] text-[#6B7280]">
        {loadingKbs ? "正在加载知识库..." : "当前项目暂无知识库"}
      </div>
    );
    return (
      <DM.DropdownMenu>
        {trigger}
        <DM.DropdownMenuContent
          align="start"
          side={compact ? "right" : "bottom"}
          className={isKb ? "w-[240px]" : "w-[224px]"}
        >
          {isKb ? (
            <DM.DropdownMenuGroup>
              <DM.DropdownMenuLabel>当前项目知识库</DM.DropdownMenuLabel>
              <div className="max-h-[300px] overflow-y-auto">{listEl}</div>
            </DM.DropdownMenuGroup>
          ) : (
            listEl
          )}
          {canNew && (
            <>
              <DM.DropdownMenuSeparator />
              <DM.DropdownMenuItem
                onSelect={() => openModal(isKb ? "kb" : "project")}
              >
                {ico(L.Plus, 13)}
                {isKb ? "新建知识库" : "新建项目"}
              </DM.DropdownMenuItem>
            </>
          )}
        </DM.DropdownMenuContent>
      </DM.DropdownMenu>
    );
  };

  const renderFooter = (compact: boolean) => (
    <div
      className={
        compact
          ? "flex flex-col items-center gap-1.5 border-t border-[#262626] pt-2.5"
          : "flex flex-col gap-1 border-t border-sidebar-border p-2.5"
      }
    >
      <DM.DropdownMenu>
        <DM.DropdownMenuTrigger
          aria-label="账号与会话菜单"
          className={cn(
            "inline-flex items-center text-white/85",
            TRIG,
            compact
              ? "size-9 justify-center rounded-[10px]"
              : "h-9 w-full justify-between gap-2 rounded-[8px] px-2",
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Avatar size="sm">
              <AvatarFallback className="bg-[#3782FF]/20 font-mono text-[10.5px] font-semibold text-[#93C5FD]">
                {uInit}
              </AvatarFallback>
            </Avatar>
            {!compact && (
              <span className="flex min-w-0 flex-col text-left leading-tight">
                <span className="truncate text-[12.5px] font-medium text-white">
                  {uName}
                </span>
                <span className={cn("truncate font-mono text-[10.5px]", SUB)}>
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
            <div className="truncate font-mono text-[11px] text-[#6B7280]">
              {uEmail}
            </div>
          </div>
          <DM.DropdownMenuSeparator />
          <DM.DropdownMenuItem
            onSelect={() => {
              navigate({ section: "account", wsId });
              setSheetOpen(false);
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

  const renderExpanded = (inSheet: boolean) => (
    <div className="flex h-full flex-col">
      <div
        className={cn(
          "flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border",
          mode === "primary" ? "px-4" : "px-3",
        )}
      >
        {mode === "primary" ? (
          <div className="flex items-center gap-2.5">
            <BrandEmblem size={26} />
            <span className="text-[15px] font-semibold tracking-tight text-white">
              OKF-KB
            </span>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 px-2 text-[13px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white"
            onClick={() => goKbs()}
          >
            {ico(L.ArrowLeft, 14)}
            <span>{backLabel}</span>
          </Button>
        )}
        {inSheet ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white"
            onClick={() => setSheetOpen(false)}
            aria-label="关闭侧边导航栏"
          >
            {ico(L.X, 16)}
          </Button>
        ) : (
          tipBtn(
            "收起菜单栏",
            "size-7 text-sidebar-muted hover:bg-[#1C1C1D] hover:text-white",
            () => setCollapsed(true),
            ico(L.PanelLeftClose, 15),
            "bottom",
          )
        )}
      </div>
      {mode === "governance" ? (
        <div className="flex items-center gap-2.5 border-b border-sidebar-border px-4 py-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-[#3782FF]/15 text-[#3782FF]">
            {ico(L.Shield, 15)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-white">
              项目治理
            </div>
            <div className="mt-0.5 truncate text-[11px] text-white/50">
              {activeWs?.name ?? "默认项目"}
            </div>
          </div>
        </div>
      ) : (
        <div className="border-b border-sidebar-border px-3 py-2.5">
          {renderSwitcher(mode === "kb" ? "kb" : "ws")}
        </div>
      )}
      <ScrollArea className="min-h-0 flex-1">
        <nav aria-label={navAria} className="flex flex-col gap-5 px-3 py-4">
          {navGroups.map((g) => (
            <div key={g.label} className="flex flex-col gap-1">
              <div className="px-2.5 pb-1 text-[11px] font-medium text-white/45">
                {g.label}
              </div>
              {g.items.map((it) => (
                <Button
                  key={it.key}
                  variant="ghost"
                  className={cn(
                    "h-9 w-full justify-start gap-2.5 rounded-[10px] px-2.5 text-[13.5px] font-medium text-white/75 hover:bg-[#1C1C1D] hover:text-white",
                    it.active &&
                      "bg-[#3782FF]/14 font-semibold text-white hover:bg-[#3782FF]/18 [&>svg:first-child]:text-[#3782FF]",
                  )}
                  onClick={it.onClick}
                >
                  {ico(it.Icon, iconSz)}
                  <span className="truncate">{it.label}</span>
                  {it.badge}
                  {it.drill &&
                    ico(L.ChevronRight, 14, "ml-auto shrink-0 text-white/35")}
                </Button>
              ))}
            </div>
          ))}
        </nav>
      </ScrollArea>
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
    if (route.section === "kbs")
      return (
        <KnowledgeBaseListView
          config={config}
          workspace={activeWs}
          refreshTick={overviewTick}
          onOpenCreateKb={openKbModal}
          onEnterKb={(id, v) => goKb(id, v ?? "wiki")}
          onKbsChanged={reloadKbs}
          onNotify={notify}
        />
      );
    if (route.section === "kb") {
      if (!activeKb) {
        return loadingKbs ? (
          <PageShell>
            <PageHeader title="正在加载知识库..." />
            <div className="mx-auto flex w-full max-w-[820px] flex-col gap-5 px-8 py-8">
              <Skeleton className="h-7 w-56" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          </PageShell>
        ) : (
          fallbackPage(
            "知识库不存在",
            "未找到该知识库，可能已被删除或您没有访问权限。",
            () => goKbs(),
          )
        );
      }
      const id = activeKb.id;
      const setCnt =
        (k: "openFeedbackCount" | "openProposalCount") => (c: number) =>
          setKbMeta((s) => (s[k] === c ? s : { ...s, [k]: c }));
      const onMode = (m: R.WikiMode, q?: string) =>
        goKb(id, "wiki", {
          wikiMode: m === "docs" ? undefined : m,
          searchQuery: m === "search" ? q || undefined : undefined,
          page: m === "docs" ? route.page : undefined,
          pageSection: m === "docs" ? route.pageSection : undefined,
        });
      const onSearchQ = (q: string) => {
        const n = q.trim() || undefined;
        if (route.searchQuery !== n)
          goKb(id, "wiki", { wikiMode: "search", searchQuery: n }, true);
      };
      const onSyncPath = (page: string) => {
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
          kbStats={{
            pageCount: kbMeta.pageCount,
            sourceCount: kbMeta.sourceCount,
          }}
          activeView={route.kbView}
          wikiMode={route.wikiMode ?? "docs"}
          searchQuery={route.searchQuery}
          requestedPage={route.page}
          requestedSection={route.pageSection}
          openProvenance={route.openProvenance}
          focusSync={route.focusSync}
          highlightFeedbackId={route.feedbackId ?? null}
          requestedSessionId={route.sessionId}
          immersive={isImmersive}
          onToggleImmersive={() => setImmersive((v) => !v)}
          onNavigateView={navKb}
          onChangeWikiMode={onMode}
          onSyncSearchQuery={onSearchQ}
          onSyncWikiPath={onSyncPath}
          onSyncAskSession={(sessionId, rep) =>
            goKb(id, "ask", { sessionId }, rep)
          }
          onExpandToCrossKbChat={(kbId) =>
            navigate({ section: "chat", wsId, kbId })
          }
          onOpenGovernanceApiKeys={() => goGov("api-keys")}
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
          onNavigateQuality={(feedbackId) =>
            goKb(id, "quality", { feedbackId })
          }
          onNavigateSources={(f) =>
            goKb(id, "sources", { focusSync: f ? true : undefined })
          }
          onOpenExternalKbQuality={(kbId, feedbackId) =>
            goKb(kbId, "quality", { feedbackId })
          }
          onOpenExternalKbSources={(kbId) => goKb(kbId, "sources")}
          onOpenFeedbackCountChange={setCnt("openFeedbackCount")}
          onOpenProposalCountChange={setCnt("openProposalCount")}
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
          onJumpToKbJobs={(kbId, feedbackId) =>
            goKb(kbId, "quality", { feedbackId })
          }
          onJumpToKbSources={(kbId) => goKb(kbId, "sources")}
          onOpenCreateKb={openKbModal}
          onNotify={notify}
        />
      );
    }
    if (route.section === "governance") {
      return canGov ? (
        <ProjectGovernanceView
          config={config}
          workspace={activeWs}
          kbs={kbs}
          activeView={route.govView}
          onOpenKbIntegrations={() =>
            kbs[0] ? goKb(kbs[0].id, "integrations") : goKbs()
          }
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
          "项目治理",
          "当前角色没有项目治理权限，请联系项目管理员。",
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
        "当前角色没有系统与监控访问权限，请联系项目管理员。",
        () => goKbs(),
        <L.Activity size={16} />,
      )
    );
  };

  const isKbM = modal.kind === "kb";

  return (
    <div className="flex h-full w-full overflow-hidden bg-white">
      {!isImmersive && (
        <>
          <aside
            data-chrome="dark"
            className={cn(
              "hidden h-full shrink-0 flex-col border-r border-[#262626] bg-[#0F0F10] text-sidebar-foreground transition-[width] duration-150 ease-out min-[861px]:flex",
              collapsed ? "w-[64px]" : "w-[240px]",
            )}
          >
            {collapsed ? (
              <div className="flex h-full flex-col items-center py-3">
                {mode === "primary" ? (
                  <div className="flex h-9 w-full items-center justify-center">
                    <BrandEmblem size={26} />
                  </div>
                ) : (
                  tipBtn(
                    backLabel,
                    "size-9 rounded-[10px] text-white/75 hover:bg-[#1C1C1D] hover:text-white",
                    () => goKbs(),
                    ico(L.ArrowLeft, 16),
                  )
                )}
                <div className="mt-1.5 flex flex-col items-center">
                  {tipBtn(
                    "展开菜单栏",
                    RAIL,
                    () => setCollapsed(false),
                    ico(L.PanelLeftOpen, 17),
                  )}
                </div>
                <div className="my-2 h-px w-8 bg-[#262626]" />
                {mode === "kb" && (
                  <>
                    {renderSwitcher("kb", true)}
                    <div className="my-2 h-px w-8 bg-[#262626]" />
                  </>
                )}
                <nav
                  aria-label={navAria}
                  className="flex flex-1 flex-col items-center gap-1.5"
                >
                  {navGroups
                    .flatMap((g) => g.items)
                    .map((it) =>
                      tipBtn(
                        it.label,
                        cn(
                          RAIL,
                          it.active &&
                            "bg-[#3782FF]/15 text-white [&>svg]:text-[#3782FF]",
                        ),
                        it.onClick,
                        <>
                          {ico(it.Icon, iconSz)}
                          {it.dot && (
                            <span
                              className={cn(
                                "absolute top-1.5 right-1.5 size-1.5 rounded-full",
                                it.dot === "blue"
                                  ? "bg-[#3782FF]"
                                  : "bg-[#F59E0B]",
                              )}
                              aria-hidden="true"
                            />
                          )}
                        </>,
                        "right",
                        it.key,
                      ),
                    )}
                </nav>
                {renderFooter(true)}
              </div>
            ) : (
              renderExpanded(false)
            )}
          </aside>
          <Sh.Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            <Sh.SheetContent
              side="left"
              showCloseButton={false}
              data-chrome="dark"
              className="w-[260px] gap-0 border-r border-[#262626] bg-[#0F0F10] p-0 text-sidebar-foreground sm:max-w-[260px]"
            >
              <Sh.SheetTitle className="sr-only">项目导航栏</Sh.SheetTitle>
              <Sh.SheetDescription className="sr-only">
                切换项目空间与控制台功能模块
              </Sh.SheetDescription>
              {renderExpanded(true)}
            </Sh.SheetContent>
          </Sh.Sheet>
        </>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
        {!isImmersive &&
          ((route.section === "chat" && !route.shareToken) ||
            (route.section === "kb" && route.kbView === "ask")) && (
            <div className="hidden h-11 shrink-0 items-center justify-between border-b border-[#EAECEF] bg-white px-3.5 max-[860px]:flex">
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={openMobile}
                aria-label="打开项目导航栏"
              >
                {ico(L.Menu, 18)}
              </Button>
              <span className="truncate text-[13.5px] font-semibold text-[#0F0F10]">
                {route.section === "kb"
                  ? (activeKb?.name ?? "智能问答")
                  : (activeWs?.name ?? "跨库智能问答")}
              </span>
              <span className="size-7" aria-hidden="true" />
            </div>
          )}
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          <MobileNavProvider onOpen={isImmersive ? null : openMobile}>
            <ErrorBoundary
              resetKey={`${route.section}:${wsId}:${route.section === "kb" ? `${route.kbId}:${route.kbView}` : route.section === "governance" ? route.govView : ""}`}
            >
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center gap-2 bg-white text-[13px] text-[#6B7280]">
                    {ico(L.Loader2, 15, "animate-spin text-[#3782FF]")}
                    <span>正在加载视图...</span>
                  </div>
                }
              >
                {renderView()}
              </Suspense>
            </ErrorBoundary>
          </MobileNavProvider>
        </main>
      </div>

      <D.Dialog
        open={modal.kind !== null}
        onOpenChange={(o) => {
          if (!o) setModal((s) => ({ ...s, kind: null }));
        }}
      >
        <D.DialogBackdrop />
        <D.DialogContent>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-1">
              <D.DialogTitle>{isKbM ? "新建知识库" : "新建项目"}</D.DialogTitle>
              <D.DialogDescription>
                {isKbM
                  ? `在项目「${activeWs?.name ?? "默认项目"}」下新建知识库。`
                  : "按项目隔离知识库、成员权限与 API 密钥。"}
              </D.DialogDescription>
            </div>
            <D.DialogClose
              aria-label={isKbM ? "关闭新建知识库弹窗" : "关闭新建项目弹窗"}
              className={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            >
              {ico(L.X, 15)}
            </D.DialogClose>
          </div>
          <form className="flex flex-col gap-3" onSubmit={submitModal}>
            {isKbM && (
              <div className="flex flex-wrap items-center gap-1.5">
                {KB_PRESETS.map(([label, m, name]) => (
                  <Button
                    key={label}
                    type="button"
                    variant={modal.mode === m ? "secondary" : "outline"}
                    size="xs"
                    className={cn(
                      "h-7 rounded-full px-2.5 text-[12px]",
                      modal.mode === m &&
                        "border-[#b8d4ff] bg-[#E6F0FF] text-[#1B5FD6] hover:bg-[#d6e7ff]",
                    )}
                    onClick={() =>
                      setModal((s) => ({
                        ...s,
                        mode: m,
                        name: s.name.trim() ? s.name : name,
                      }))
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
            )}
            <Field name={isKbM ? "modalKbName" : "newProjectName"}>
              <FieldLabel>{isKbM ? "知识库名称" : "项目名称"}</FieldLabel>
              <Input
                value={modal.name}
                onValueChange={(name) => setModal((s) => ({ ...s, name }))}
                placeholder={
                  isKbM
                    ? "例如：支付网关架构与接口规范"
                    : "输入项目名称或点选下方模板"
                }
                required
              />
            </Field>
            {!isKbM ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {PROJ_PRESETS.map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="h-6 rounded-full px-2.5 text-[11.5px] font-normal text-[#4B5563]"
                    onClick={() => setModal((s) => ({ ...s, name: preset }))}
                  >
                    {preset}
                  </Button>
                ))}
              </div>
            ) : (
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
            {modal.showDesc ? (
              <Field name={isKbM ? "modalKbDesc" : "newProjectDesc"}>
                <FieldLabel>
                  {isKbM ? "知识库描述（可选）" : "项目描述（可选）"}
                </FieldLabel>
                <Input
                  value={modal.desc}
                  onValueChange={(desc) => setModal((s) => ({ ...s, desc }))}
                  placeholder={
                    isKbM
                      ? "涵盖文档、代码仓与运维手册"
                      : "沉淀架构设计、API 文档与核心代码知识库"
                  }
                />
              </Field>
            ) : (
              <div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 px-1.5 text-[12px] text-[#6B7280] hover:text-[#0F0F10]"
                  onClick={() => setModal((s) => ({ ...s, showDesc: true }))}
                >
                  {ico(L.Plus, 12)}添加{isKbM ? "知识库" : "项目"}描述（可选）
                </Button>
              </div>
            )}
            <div className="mt-1 flex items-center justify-end gap-2">
              <D.DialogClose
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                取消
              </D.DialogClose>
              <Button type="submit" size="sm" disabled={modal.busy}>
                {ico(L.Plus, 14)}
                {modal.busy ? "创建中..." : isKbM ? "立即创建" : "创建项目"}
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

  const navigate = useCallback((next: R.AppRoute, replace = false) => {
    const u = R.buildAppUrl(next);
    if (u !== `${window.location.pathname}${window.location.search}`) {
      if (replace) window.history.replaceState(null, "", u);
      else window.history.pushState(null, "", u);
    }
    setRoute(next);
  }, []);

  useEffect(() => {
    const u = R.buildAppUrl(route);
    if (`${window.location.pathname}${window.location.search}` !== u)
      window.history.replaceState(null, "", u);
  }, [route]);

  useEffect(() => {
    const onPop = () =>
      setRoute(
        R.parseAppRoute(
          window.location.pathname,
          window.location.search,
          lsGet(WS_KEY) ?? "ws-default",
        ),
      );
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
      <AppContent
        config={config}
        route={route}
        navigate={navigate}
        onSaveConfig={onSave}
      />
    </AuthProvider>
  );
}
