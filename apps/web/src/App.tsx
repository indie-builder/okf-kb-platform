import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as L from "lucide-react";
import {
  Component,
  type ComponentType,
  lazy,
  type MouseEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import { BrandEmblem, LibraryMark } from "@/components/BrandEmblem";
import { ConnectionPopover } from "@/components/ConnectionPopover";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { FloatingAskDock } from "@/components/FloatingAskDock";
import {
  KbKnowledgeSidebarNav,
  type KbSidebarOpItem,
} from "@/components/KbKnowledgeSidebarNav";
import {
  PageHeader,
  PageLoading,
  type PageLoadingVariant,
  PageNavProvider,
  PageShell,
  PageState,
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
import * as Sh from "@/components/ui/sheet";
import { notifyToast, Toaster } from "@/components/ui/toast";
import * as Tip from "@/components/ui/tooltip";
import { AuthProvider, useAuth, usePermissions } from "@/lib/auth-context";
import {
  clearAppQueryCache,
  healthReadyQuery,
  invalidateKbData,
  isTerminalAccessError,
  kbActivityQuery,
  kbJobQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
  resetAppQueryState,
  workspaceKbsQuery,
  workspaceOverviewQuery,
  workspacesQuery,
} from "@/lib/queries";
import * as R from "@/lib/router";
import {
  type AskPageContext,
  ShellContext,
  type ShellContextValue,
} from "@/lib/shell-context";
import { UnsavedContext } from "@/lib/unsaved";
import { cn, formatInitials } from "@/lib/utils";
import type * as T from "@/types";
import {
  countWorkspaceTasks,
  KnowledgeBaseListView,
  type WorkspaceTaskPermissions,
} from "@/views/KnowledgeBaseListView";

const AuthScreen = lazy(() =>
  import("@/views/AuthViews").then((m) => ({
    default: function AuthScreen(
      props:
        | {
            view: "setup";
            config: T.ApiConfig;
            onSuccess: (workspaceId?: string) => Promise<void>;
          }
        | {
            view: "invite";
            config: T.ApiConfig;
            token: string;
            onSuccess: (workspaceId?: string) => Promise<void>;
            onNavigateLogin: () => void;
          }
        | {
            view: "register";
            config: T.ApiConfig;
            status: T.AuthStatus | null;
            onSuccess: (workspaceId?: string) => Promise<void>;
            onNavigateLogin: () => void;
          }
        | {
            view: "login";
            config: T.ApiConfig;
            status: T.AuthStatus | null;
            redirect?: string;
            onSuccess: (redirect?: string) => Promise<void>;
            onNavigateRegister: () => void;
            onNavigateSetup: () => void;
          },
    ) {
      switch (props.view) {
        case "setup":
          return (
            <m.SetupView config={props.config} onSuccess={props.onSuccess} />
          );
        case "invite":
          return (
            <m.InviteAcceptView
              config={props.config}
              token={props.token}
              onSuccess={props.onSuccess}
              onNavigateLogin={props.onNavigateLogin}
            />
          );
        case "register":
          return (
            <m.RegisterView
              config={props.config}
              status={props.status}
              onSuccess={props.onSuccess}
              onNavigateLogin={props.onNavigateLogin}
            />
          );
        case "login":
          return (
            <m.LoginView
              config={props.config}
              status={props.status}
              redirect={props.redirect}
              onSuccess={props.onSuccess}
              onNavigateRegister={props.onNavigateRegister}
              onNavigateSetup={props.onNavigateSetup}
            />
          );
      }
    },
  })),
);
const loadWorkspaceFinder = () =>
  lazy(() =>
    import("@/components/WorkspaceFinder")
      .then((m) => ({
        default: m.WorkspaceFinder,
      }))
      .catch((err: unknown) => {
        WorkspaceFinder = loadWorkspaceFinder();
        throw err;
      }),
  );
let WorkspaceFinder = loadWorkspaceFinder();

class FinderErrorBoundary extends Component<
  { children: ReactNode; onClose: () => void; onRetry: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  componentDidCatch(error: Error) {
    console.error("[WorkspaceFinder]", error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <D.Dialog open onOpenChange={(o) => !o && this.props.onClose()}>
        <D.DialogBackdrop instant />
        <D.DialogContent instant className="max-w-sm">
          <D.DialogTitle>快速查找加载失败</D.DialogTitle>
          <D.DialogDescription>
            无法加载快速查找面板，请检查网络或刷新页面后重试。
          </D.DialogDescription>
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={this.props.onClose}>
              关闭
            </Button>
            <Button size="sm" onClick={this.props.onRetry}>
              重试
            </Button>
          </div>
        </D.DialogContent>
      </D.Dialog>
    );
  }
}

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
const STUDIO_SIDEBAR_KEY = "okf_kb_studio_sidebar_collapsed_v1";
const EMPTY_ASK_KB_IDS: string[] = [];
const EMPTY_ASK_PATH_HINTS: string[] = [];

type ScopedAskDraftState = {
  ownerKey: string;
  draft: string;
  dockText: string;
  sessionId: string | null;
  seedPrompt: string | null;
  kbIds: string[];
  pathHints: string[];
};

const STUDIO_SIDEBAR_EXPANDED_W = 264;
const STUDIO_SIDEBAR_COLLAPSED_W = 60;
const ASK_DRAWER_W = 388;
const MIN_CANVAS_W = 780;
const DESKTOP_CANVAS_RIGHT_GUTTER_W = 8;
const ASK_DOCK_MIN_EXPANDED =
  STUDIO_SIDEBAR_EXPANDED_W +
  ASK_DRAWER_W +
  MIN_CANVAS_W +
  DESKTOP_CANVAS_RIGHT_GUTTER_W;
const ASK_DOCK_MIN_COLLAPSED =
  STUDIO_SIDEBAR_COLLAPSED_W +
  ASK_DRAWER_W +
  MIN_CANVAS_W +
  DESKTOP_CANVAS_RIGHT_GUTTER_W;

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
const ACTIVE_JOBS = new Set<T.CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const STUDIO_RAIL_BTN =
  "relative flex w-[44px] h-[40px] shrink-0 cursor-pointer flex-col items-center justify-center gap-[2px] rounded-[9px] text-[10.5px] font-medium leading-none text-sidebar-muted outline-none transition-[background-color,color,box-shadow,transform,scale] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:shadow-[0_0_0_2px_var(--ring)] no-underline";
const STUDIO_RAIL_UTIL =
  "relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-sidebar-muted outline-none transition-[background-color,color,box-shadow,transform,scale] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:shadow-[0_0_0_2px_var(--ring)]";
const STUDIO_NAV_ROW =
  "group relative flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-[13px] font-medium text-sidebar-muted outline-none transition-[background-color,color,box-shadow] duration-[140ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground focus-visible:shadow-[0_0_0_2px_var(--ring)] no-underline";

type Icon = ComponentType<{
  size?: number;
  className?: string;
  "aria-hidden"?: boolean | "true";
}>;

type RailItem = {
  key: string;
  label: string;
  compactLabel?: string;
  tooltip?: string;
  ariaLabel?: string;
  Icon: Icon;
  active: boolean;
  href?: string;
  pending?: number;
  dot?: "blue" | "amber";
  onClick: () => void;
};

type Modal = {
  open: boolean;
  name: string;
  desc: string;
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
  open: false,
  name: "",
  desc: "",
  busy: false,
};

const ico = (I: Icon, size = 15, className?: string) => (
  <I size={size} className={className} aria-hidden="true" />
);

const isWorkspaceAccessError = (error: unknown) =>
  error instanceof api.ApiClientError &&
  (error.status === 403 || error.status === 404);

const isAccessDeniedError = (error: unknown) =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

const isNotFoundError = (error: unknown) =>
  error instanceof api.ApiClientError && error.status === 404;

const isPlainLeftClick = (event: MouseEvent<HTMLElement>) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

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

function ScopePicker(p: {
  trigger: ReactNode;
  side?: "right" | "bottom";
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
  backAction?: { label: string; onClick: () => void };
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
        side={p.side ?? "right"}
        className="w-[min(320px,90vw)] gap-0 overflow-hidden rounded-[12px] p-0"
        onKeyDownCapture={(e) => {
          if (e.key === "Escape" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <P.PopoverTitle className="sr-only">{p.heading}</P.PopoverTitle>
        {p.backAction && (
          <div className="border-b border-border-subtle p-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start text-muted-foreground hover:text-foreground"
              onClick={() => {
                setOpen(false);
                p.backAction?.onClick();
              }}
            >
              {ico(L.ArrowLeft, 14)}
              {p.backAction.label}
            </Button>
          </div>
        )}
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
                            "cursor-pointer gap-2 rounded-[8px] px-2.5 py-2 text-[13px] text-foreground data-highlighted:bg-surface-hover data-highlighted:text-foreground",
                            it.active && "font-medium text-accent-foreground",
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
                            <span className="shrink-0 text-xs text-muted-foreground">
                              {detail}
                            </span>
                          )}
                          {it.active &&
                            ico(L.Check, 14, "text-accent-foreground")}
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
          <div className="border-t border-border p-1">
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

const fallbackPage = (
  title: string,
  msg: string,
  onBack: () => void,
  icon?: ReactNode,
) => (
  <PageShell>
    <PageHeader icon={icon} title={title} />
    <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-surface p-8 text-center">
      <p className="m-0 text-sm text-muted-foreground">{msg}</p>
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
  const queryClient = useQueryClient();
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
  const canWsRead = hasP("workspace:read");
  const canKbRead = hasP("kb:read");
  const canSyncRead = hasP("sync:read");
  const canQual = hasAny(["page:write", "compile:run"]);
  const canFb = hasP("page:write");
  const canTasks = canWsRead && (canKbRead || canSyncRead || canQual || canFb);
  const taskPerms = useMemo<WorkspaceTaskPermissions>(
    () => ({
      canSyncRead,
      canKbRead,
      canQuality: canQual,
      canReview: canFb,
    }),
    [canSyncRead, canKbRead, canQual, canFb],
  );

  const [userSidebarCollapsed, setUserSidebarCollapsed] = useState(
    () => lsGet(STUDIO_SIDEBAR_KEY) === "1",
  );
  const [askAutoCollapsed, setAskAutoCollapsed] = useState(false);
  const effectiveSidebarCollapsed = userSidebarCollapsed || askAutoCollapsed;
  const userSidebarCollapsedRef = useRef(userSidebarCollapsed);
  userSidebarCollapsedRef.current = userSidebarCollapsed;
  const askAutoCollapsedRef = useRef(askAutoCollapsed);
  askAutoCollapsedRef.current = askAutoCollapsed;

  const connScope = api.getApiConnectionScope(config);
  const askKbScopeId = route.section === "kb" ? route.kbId : null;
  const askAuthIdentityKey = auth.authenticated
    ? `${connScope}|${auth.principal?.kind ?? ""}|${auth.user?.id ?? ""}|${auth.user?.email ?? ""}|${auth.principal?.apiKeyId ?? ""}`
    : `${connScope}|unauthenticated`;
  const askScopeKey = auth.authenticated
    ? `${askAuthIdentityKey}|${wsId}|${askKbScopeId ?? "all"}`
    : "";
  const askAuthIdentityKeyRef = useRef(askAuthIdentityKey);
  askAuthIdentityKeyRef.current = askAuthIdentityKey;
  const askScopeKeyRef = useRef(askScopeKey);
  askScopeKeyRef.current = askScopeKey;

  const [askDrawerOpen, setAskDrawerOpen] = useState(false);
  const [askDrawerMounted, setAskDrawerMounted] = useState(false);
  const [askDrawerVisible, setAskDrawerVisible] = useState(false);
  const [askInstant, setAskInstant] = useState(false);
  const [askScopedState, setAskScopedState] = useState<ScopedAskDraftState>({
    ownerKey: "",
    draft: "",
    dockText: "",
    sessionId: null,
    seedPrompt: null,
    kbIds: EMPTY_ASK_KB_IDS,
    pathHints: EMPTY_ASK_PATH_HINTS,
  });
  const activeAskState =
    askScopeKey && askScopedState.ownerKey === askScopeKey
      ? askScopedState
      : null;
  const askDraft = activeAskState?.draft ?? "";
  const askDockText = activeAskState?.dockText ?? "";
  const askDockTextRef = useRef("");
  askDockTextRef.current = askDockText;
  const askSessionId = activeAskState?.sessionId ?? null;
  const askSeedPrompt = activeAskState?.seedPrompt ?? null;
  const askDraftKbIds = activeAskState?.kbIds ?? EMPTY_ASK_KB_IDS;
  const askDraftPathHints = activeAskState?.pathHints ?? EMPTY_ASK_PATH_HINTS;

  const updateAskScopedState = useCallback(
    (patch: Partial<Omit<ScopedAskDraftState, "ownerKey">>) => {
      const ownerKey = askScopeKeyRef.current;
      if (!ownerKey) return;
      setAskScopedState((prev) => {
        const base =
          prev.ownerKey === ownerKey
            ? prev
            : {
                ownerKey,
                draft: "",
                dockText: "",
                sessionId: null,
                seedPrompt: null,
                kbIds: EMPTY_ASK_KB_IDS,
                pathHints: EMPTY_ASK_PATH_HINTS,
              };
        return { ...base, ...patch, ownerKey };
      });
    },
    [],
  );

  const setAskDraft = useCallback(
    (draft: string) => updateAskScopedState({ draft }),
    [updateAskScopedState],
  );
  const setAskDockText = useCallback(
    (dockText: string) => updateAskScopedState({ dockText }),
    [updateAskScopedState],
  );
  const setAskSessionId = useCallback(
    (sessionId: string | null) => updateAskScopedState({ sessionId }),
    [updateAskScopedState],
  );
  const setAskSeedPrompt = useCallback(
    (seedPrompt: string | null) => updateAskScopedState({ seedPrompt }),
    [updateAskScopedState],
  );
  const setAskDraftKbIds = useCallback(
    (kbIds: string[]) => updateAskScopedState({ kbIds }),
    [updateAskScopedState],
  );
  const setAskDraftPathHints = useCallback(
    (pathHints: string[]) => updateAskScopedState({ pathHints }),
    [updateAskScopedState],
  );

  const [askPageContextState, setAskPageContextState] = useState<{
    ownerKey: string;
    value: AskPageContext | null;
  }>({ ownerKey: "", value: null });
  const askPageContext =
    auth.authenticated && askPageContextState.ownerKey === askAuthIdentityKey
      ? askPageContextState.value
      : null;
  const setAskPageContext = useCallback((value: AskPageContext | null) => {
    const ownerKey = askAuthIdentityKeyRef.current;
    setAskPageContextState((prev) =>
      prev.ownerKey === ownerKey && prev.value === value
        ? prev
        : { ownerKey, value },
    );
  }, []);

  const clearAskTransientState = useCallback(() => {
    askDockTextRef.current = "";
    setAskScopedState({
      ownerKey: "",
      draft: "",
      dockText: "",
      sessionId: null,
      seedPrompt: null,
      kbIds: EMPTY_ASK_KB_IDS,
      pathHints: EMPTY_ASK_PATH_HINTS,
    });
    setAskPageContextState({ ownerKey: "", value: null });
  }, []);

  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440,
  );
  const askOpenRef = useRef(false);
  const canAskCurrentScopeRef = useRef(false);
  const askDrawerMountedRef = useRef(false);
  askDrawerMountedRef.current = askDrawerMounted;
  const askPanelRef = useRef<HTMLDivElement | null>(null);
  const askTriggerRef = useRef<HTMLButtonElement | null>(null);
  const askReturnFocusRef = useRef<HTMLElement | null>(null);
  const askExitTimerRef = useRef<number | null>(null);
  const askEnterFrameRef = useRef<number | null>(null);
  const askEnterFrame2Ref = useRef<number | null>(null);
  const askFocusFrameRef = useRef<number | null>(null);

  const isMobileViewport = viewportWidth < 860;
  const isDockedAsk =
    viewportWidth >=
    (effectiveSidebarCollapsed
      ? ASK_DOCK_MIN_COLLAPSED
      : ASK_DOCK_MIN_EXPANDED);
  const [wsGovOpen, setWsGovOpen] = useState(
    () => route.section === "governance",
  );
  const [wsManagePopoverOpen, setWsManagePopoverOpen] = useState(false);

  useEffect(() => {
    askDockTextRef.current = "";
    setAskScopedState({
      ownerKey: askScopeKey,
      draft: "",
      dockText: "",
      sessionId: null,
      seedPrompt: null,
      kbIds: EMPTY_ASK_KB_IDS,
      pathHints: EMPTY_ASK_PATH_HINTS,
    });
  }, [askScopeKey]);

  useEffect(() => {
    if (route.section === "governance") setWsGovOpen(true);
  }, [route.section]);

  useEffect(() => {
    const onResize = () => {
      const nextW = window.innerWidth;
      setViewportWidth(nextW);
      if (!askOpenRef.current) return;
      const shouldAutoCollapse =
        !userSidebarCollapsedRef.current &&
        nextW >= ASK_DOCK_MIN_COLLAPSED &&
        nextW < ASK_DOCK_MIN_EXPANDED;
      if (shouldAutoCollapse && !askAutoCollapsedRef.current) {
        askAutoCollapsedRef.current = true;
        setAskAutoCollapsed(true);
      } else if (
        askAutoCollapsedRef.current &&
        (userSidebarCollapsedRef.current ||
          nextW >= ASK_DOCK_MIN_EXPANDED ||
          nextW < ASK_DOCK_MIN_COLLAPSED)
      ) {
        askAutoCollapsedRef.current = false;
        setAskAutoCollapsed(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!askDrawerOpen) return;
    const shouldAutoCollapse =
      !userSidebarCollapsed &&
      viewportWidth >= ASK_DOCK_MIN_COLLAPSED &&
      viewportWidth < ASK_DOCK_MIN_EXPANDED;
    if (shouldAutoCollapse && !askAutoCollapsedRef.current) {
      askAutoCollapsedRef.current = true;
      setAskAutoCollapsed(true);
    } else if (
      askAutoCollapsedRef.current &&
      (userSidebarCollapsed ||
        viewportWidth >= ASK_DOCK_MIN_EXPANDED ||
        viewportWidth < ASK_DOCK_MIN_COLLAPSED)
    ) {
      askAutoCollapsedRef.current = false;
      setAskAutoCollapsed(false);
    }
  }, [askDrawerOpen, viewportWidth, userSidebarCollapsed]);

  const resolveAskReturnFocus = useCallback((): HTMLElement | null => {
    const isUsable = (el: HTMLElement | null): el is HTMLElement =>
      Boolean(
        el &&
        el !== document.body &&
        el !== document.documentElement &&
        el.isConnected &&
        el.getClientRects().length > 0 &&
        !el.hasAttribute("disabled"),
      );
    if (isUsable(askReturnFocusRef.current)) return askReturnFocusRef.current;
    if (isUsable(askTriggerRef.current)) return askTriggerRef.current;
    return document.getElementById("workspace-content");
  }, []);

  const prevAskDockStateRef = useRef({ open: false, docked: isDockedAsk });
  useEffect(() => {
    const prev = prevAskDockStateRef.current;
    prevAskDockStateRef.current = { open: askDrawerOpen, docked: isDockedAsk };
    if (prev.open && askDrawerOpen && prev.docked !== isDockedAsk) {
      askDrawerMountedRef.current = true;
      setAskDrawerMounted(true);
      setAskDrawerVisible(true);
    }
  }, [askDrawerOpen, isDockedAsk]);

  useEffect(
    () => () => {
      if (askExitTimerRef.current !== null) {
        window.clearTimeout(askExitTimerRef.current);
      }
      if (askEnterFrameRef.current !== null) {
        window.cancelAnimationFrame(askEnterFrameRef.current);
      }
      if (askEnterFrame2Ref.current !== null) {
        window.cancelAnimationFrame(askEnterFrame2Ref.current);
      }
      if (askFocusFrameRef.current !== null) {
        window.cancelAnimationFrame(askFocusFrameRef.current);
      }
    },
    [],
  );

  const setAskDrawer = useCallback(
    (nextOpen: boolean, opts?: { instant?: boolean }) => {
      const clearTimers = () => {
        if (askExitTimerRef.current !== null) {
          window.clearTimeout(askExitTimerRef.current);
          askExitTimerRef.current = null;
        }
        if (askEnterFrameRef.current !== null) {
          window.cancelAnimationFrame(askEnterFrameRef.current);
          askEnterFrameRef.current = null;
        }
        if (askEnterFrame2Ref.current !== null) {
          window.cancelAnimationFrame(askEnterFrame2Ref.current);
          askEnterFrame2Ref.current = null;
        }
        if (askFocusFrameRef.current !== null) {
          window.cancelAnimationFrame(askFocusFrameRef.current);
          askFocusFrameRef.current = null;
        }
      };

      const instant = Boolean(opts?.instant);

      if (askOpenRef.current === nextOpen) {
        if (
          !nextOpen &&
          instant &&
          (askDrawerMountedRef.current ||
            askExitTimerRef.current !== null ||
            askAutoCollapsedRef.current)
        ) {
          clearTimers();
          setAskInstant(true);
          setAskDrawerVisible(false);
          askDrawerMountedRef.current = false;
          setAskDrawerMounted(false);
          if (askAutoCollapsedRef.current) {
            askAutoCollapsedRef.current = false;
            setAskAutoCollapsed(false);
          }
          askReturnFocusRef.current = null;
        }
        return;
      }

      clearTimers();
      askOpenRef.current = nextOpen;

      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      setAskInstant(instant);
      setAskDrawerOpen(nextOpen);

      if (nextOpen) {
        const activeEl = document.activeElement;
        askReturnFocusRef.current =
          activeEl instanceof HTMLElement &&
          activeEl !== document.body &&
          activeEl !== document.documentElement
            ? activeEl
            : null;
        const w = typeof window !== "undefined" ? window.innerWidth : 1440;
        if (
          w >= ASK_DOCK_MIN_COLLAPSED &&
          w < ASK_DOCK_MIN_EXPANDED &&
          !userSidebarCollapsedRef.current
        ) {
          askAutoCollapsedRef.current = true;
          setAskAutoCollapsed(true);
        } else if (askAutoCollapsedRef.current) {
          askAutoCollapsedRef.current = false;
          setAskAutoCollapsed(false);
        }
        askDrawerMountedRef.current = true;
        setAskDrawerMounted(true);
        if (instant) {
          setAskDrawerVisible(true);
        } else {
          setAskDrawerVisible(false);
          askEnterFrameRef.current = window.requestAnimationFrame(() => {
            askEnterFrameRef.current = null;
            askEnterFrame2Ref.current = window.requestAnimationFrame(() => {
              askEnterFrame2Ref.current = null;
              setAskDrawerVisible(true);
            });
          });
        }
        return;
      }

      const restoreFocus = () => {
        const nextTarget = resolveAskReturnFocus();
        askReturnFocusRef.current = null;
        if (nextTarget && nextTarget.isConnected) {
          nextTarget.focus({ preventScroll: true });
        }
      };

      if (instant) {
        setAskDrawerVisible(false);
        askDrawerMountedRef.current = false;
        setAskDrawerMounted(false);
        if (askAutoCollapsedRef.current) {
          askAutoCollapsedRef.current = false;
          setAskAutoCollapsed(false);
        }
        askFocusFrameRef.current = window.requestAnimationFrame(() => {
          askFocusFrameRef.current = null;
          restoreFocus();
        });
        return;
      }

      setAskDrawerVisible(false);
      askExitTimerRef.current = window.setTimeout(
        () => {
          askExitTimerRef.current = null;
          askDrawerMountedRef.current = false;
          setAskDrawerMounted(false);
          if (askAutoCollapsedRef.current) {
            askAutoCollapsedRef.current = false;
            setAskAutoCollapsed(false);
          }
          askFocusFrameRef.current = window.requestAnimationFrame(() => {
            askFocusFrameRef.current = null;
            restoreFocus();
          });
        },
        reducedMotion ? 120 : 200,
      );
    },
    [resolveAskReturnFocus],
  );

  const setAskDrawerFromContext = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && !canAskCurrentScopeRef.current) return;
      setAskDrawer(nextOpen);
    },
    [setAskDrawer],
  );

  const openAskDrawer = useCallback(
    (opts?: {
      prompt?: string;
      pageContext?: AskPageContext | null;
      instant?: boolean;
    }) => {
      if (!canAskCurrentScopeRef.current) return;
      if (opts?.pageContext !== undefined) setAskPageContext(opts.pageContext);
      const pendingDockText = askDockTextRef.current.trim();
      if (opts?.prompt) {
        setAskSeedPrompt(opts.prompt);
      } else if (pendingDockText) {
        askDockTextRef.current = "";
        setAskDockText("");
        setAskSeedPrompt(pendingDockText);
      }
      setAskDrawer(true, opts?.instant ? { instant: true } : undefined);
    },
    [setAskDockText, setAskDrawer, setAskPageContext, setAskSeedPrompt],
  );

  const toggleAskDrawer = useCallback(
    (opts?: { instant?: boolean }) => {
      if (
        !canAskCurrentScopeRef.current ||
        route.section === "chat" ||
        (route.section === "kb" && route.kbView === "ask")
      ) {
        return;
      }
      if (askOpenRef.current) {
        setAskDrawer(false, opts);
        return;
      }
      const pendingDockText = askDockTextRef.current.trim();
      if (pendingDockText) {
        askDockTextRef.current = "";
        setAskDockText("");
        openAskDrawer({ prompt: pendingDockText, instant: opts?.instant });
      } else {
        setAskDrawer(true, opts);
      }
    },
    [route, openAskDrawer, setAskDockText, setAskDrawer],
  );

  const clearAskSeedPrompt = useCallback(
    () => setAskSeedPrompt(null),
    [setAskSeedPrompt],
  );

  const prevAskAuthIdentityRef = useRef(askAuthIdentityKey);
  useEffect(() => {
    const identityChanged =
      prevAskAuthIdentityRef.current !== askAuthIdentityKey;
    prevAskAuthIdentityRef.current = askAuthIdentityKey;
    if (!auth.authenticated || identityChanged) {
      clearAskTransientState();
      setAskDrawer(false, { instant: true });
    }
  }, [
    askAuthIdentityKey,
    auth.authenticated,
    clearAskTransientState,
    setAskDrawer,
  ]);
  const toggleStudioSidebar = useCallback(() => {
    if (askAutoCollapsedRef.current) {
      askAutoCollapsedRef.current = false;
      setAskAutoCollapsed(false);
      userSidebarCollapsedRef.current = false;
      setUserSidebarCollapsed(false);
      lsSet(STUDIO_SIDEBAR_KEY, "0");
      return;
    }
    const next = !userSidebarCollapsedRef.current;
    userSidebarCollapsedRef.current = next;
    setUserSidebarCollapsed(next);
    lsSet(STUDIO_SIDEBAR_KEY, next ? "1" : "0");
  }, []);

  const reader = auth.user?.id ?? auth.principal?.apiKeyId ?? "local";
  const [retrying, setRetrying] = useState(false);
  const [lastRead, setLastRead] = useState<{
    reader: string;
    kbId: string;
    title: string;
    page: string;
  }>();
  const [finding, setFinding] = useState(false);
  const [finderAttempt, setFinderAttempt] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [modal, setModal] = useState<Modal>(INIT_MODAL);

  const openMobile = useCallback(() => setSheetOpen(true), []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);

  const authFailed = Boolean(
    !auth.loading && auth.error && !auth.authenticated,
  );
  const ready =
    !auth.loading &&
    !authFailed &&
    !auth.status?.setupRequired &&
    (!auth.status?.authRequired || auth.authenticated);

  const healthQuery = useQuery({
    ...healthReadyQuery(config),
    enabled: ready,
  });
  const healthData = healthQuery.isError ? null : (healthQuery.data ?? null);
  const healthErr = healthQuery.isError
    ? healthQuery.error instanceof Error
      ? healthQuery.error.message
      : "服务连接失败"
    : null;
  const healthBusy = healthQuery.isFetching;
  const healthCheckedAt = useMemo(() => {
    const ts = Math.max(healthQuery.dataUpdatedAt, healthQuery.errorUpdatedAt);
    return ts > 0 ? new Date(ts).toISOString() : null;
  }, [healthQuery.dataUpdatedAt, healthQuery.errorUpdatedAt]);
  const refetchHealth = healthQuery.refetch;
  const runHealth = useCallback(() => {
    void refetchHealth();
  }, [refetchHealth]);

  const wsQuery = useQuery({
    ...workspacesQuery(config),
    enabled: ready,
  });
  const workspaces = useMemo(
    () => (ready ? (wsQuery.data ?? []) : []),
    [ready, wsQuery.data],
  );
  const wsStatus: "pending" | "ready" | "failed" = !ready
    ? "pending"
    : wsQuery.isPending || (wsQuery.isError && wsQuery.isFetching)
      ? "pending"
      : wsQuery.isError
        ? "failed"
        : "ready";
  const activeWs = workspaces.find((w) => w.id === wsId) ?? null;

  const kbsEnabled = Boolean(ready && activeWs && wsId && canKbRead);
  const kbsQuery = useQuery({
    ...workspaceKbsQuery(config, wsId),
    enabled: kbsEnabled,
  });
  const kbsBlocked = kbsEnabled && isTerminalAccessError(kbsQuery.error);
  useEffect(() => {
    if (kbsBlocked && kbsQuery.data !== undefined) {
      purgeQueryData(queryClient, qk.workspaceKbs(config, wsId));
    }
  }, [kbsBlocked, kbsQuery.data, queryClient, config, wsId]);
  const kbs = useMemo(
    () =>
      kbsEnabled && !kbsBlocked
        ? (kbsQuery.data ?? []).filter((kb) => kb.workspaceId === wsId)
        : [],
    [kbsEnabled, kbsBlocked, kbsQuery.data, wsId],
  );
  const loadingKbs = kbsEnabled && (kbsQuery.isLoading || kbsQuery.isFetching);
  const kbFailed = Boolean(
    kbsEnabled &&
    kbsQuery.isError &&
    !kbsQuery.isFetching &&
    (!kbsQuery.data || kbsBlocked),
  );
  const kbRefreshFailed = Boolean(
    kbsEnabled &&
    kbsQuery.isError &&
    !kbsQuery.isFetching &&
    Boolean(kbsQuery.data) &&
    !kbsBlocked,
  );

  const listedKb =
    route.section === "kb"
      ? (kbs.find((k) => k.id === route.kbId) ?? null)
      : null;
  const syncFallbackKbId =
    route.section === "kb" &&
    route.kbView === "sync" &&
    canSyncRead &&
    !canKbRead &&
    !listedKb
      ? route.kbId
      : null;
  const syncPlaceholderKb = useMemo<T.KnowledgeBase | null>(
    () =>
      syncFallbackKbId
        ? {
            id: syncFallbackKbId,
            workspaceId: wsId,
            slug: syncFallbackKbId,
            name: syncFallbackKbId,
            mode: "hybrid",
            language: "zh-CN",
            createdAt: "",
            updatedAt: "",
          }
        : null,
    [syncFallbackKbId, wsId],
  );
  const activeKb = listedKb ?? syncPlaceholderKb;
  const activeKbId = activeKb?.id;

  const overviewEnabled = Boolean(ready && activeWs && canWsRead && canTasks);
  const wsOverviewQuery = useQuery({
    ...workspaceOverviewQuery(config, wsId),
    enabled: overviewEnabled,
  });
  const wsPendingCount = useMemo(
    () =>
      overviewEnabled && wsOverviewQuery.data
        ? countWorkspaceTasks(wsOverviewQuery.data.kbs, taskPerms)
        : 0,
    [overviewEnabled, wsOverviewQuery.data, taskPerms],
  );

  const deletedKbIdsRef = useRef(new Set<string>());
  const kbActivityScope =
    ready && activeKbId ? `${connScope}:${activeKbId}` : null;
  const kbActivityScopeRef = useRef<string | null>(null);
  kbActivityScopeRef.current = kbActivityScope;
  const isDocVisibleRef = useRef(true);
  const shellKbAccessDeniedRef = useRef(false);
  const childOwnsActiveJobPollRef = useRef(false);
  const blockedJobsStateRef = useRef<{
    scope: string | null;
    entries: Array<[string, "denied" | "not_found"]>;
  }>({ scope: null, entries: [] });
  const [shellKbDeniedState, setShellKbDeniedState] = useState<{
    scope: string | null;
    denied: boolean;
  }>({ scope: null, denied: false });
  const shellKbDenied =
    shellKbDeniedState.scope === kbActivityScope && shellKbDeniedState.denied;
  const activityClockRef = useRef(0);
  const activityResponseStartedAtRef = useRef<{
    scope: string | null;
    startedAt: number;
  }>({ scope: null, startedAt: 0 });
  const nextActivityClock = useCallback(() => {
    const next = Math.max(Date.now(), activityClockRef.current + 1);
    activityClockRef.current = next;
    return next;
  }, []);
  const kbActivityEnabled = Boolean(
    ready &&
    activeKbId &&
    canKbRead &&
    !deletedKbIdsRef.current.has(activeKbId),
  );
  const baseKbActivityQuery = kbActivityQuery(config, activeKbId ?? "");
  const kbActivityQ = useQuery({
    ...baseKbActivityQuery,
    queryFn: async (ctx) => {
      const requestScope = kbActivityScope;
      const startedAt = nextActivityClock();
      const baseQueryFn = baseKbActivityQuery.queryFn;
      if (typeof baseQueryFn !== "function") {
        throw new Error("Missing kbActivity queryFn");
      }
      const result = await baseQueryFn(ctx);
      if (!ctx.signal.aborted && kbActivityScopeRef.current === requestScope) {
        activityResponseStartedAtRef.current = {
          scope: requestScope,
          startedAt,
        };
      }
      return result;
    },
    enabled: kbActivityEnabled && !shellKbDenied,
    refetchInterval: (query) => {
      if (
        !kbActivityScopeRef.current ||
        !isDocVisibleRef.current ||
        shellKbAccessDeniedRef.current ||
        isTerminalAccessError(query.state.error)
      ) {
        return false;
      }
      const blockedNotFound =
        blockedJobsStateRef.current.scope === kbActivityScopeRef.current
          ? new Set(
              blockedJobsStateRef.current.entries
                .filter(([, reason]) => reason === "not_found")
                .map(([id]) => id),
            )
          : null;
      if (!blockedNotFound?.size) return false;
      const currentActiveId = query.state.data?.activeJobId;
      const hasUnresolvedNotFoundActivity =
        query.state.status === "error" ||
        Boolean(currentActiveId && blockedNotFound.has(currentActiveId));
      return hasUnresolvedNotFoundActivity ? 15_000 : false;
    },
    refetchIntervalInBackground: false,
  });

  useEffect(() => {
    if (!deletedKbIdsRef.current.size) return;
    [...deletedKbIdsRef.current]
      .filter((deletedId) => deletedId !== activeKbId)
      .forEach((deletedId) => {
        queryClient.removeQueries({
          queryKey: qk.kb(config, deletedId),
        });
        deletedKbIdsRef.current.delete(deletedId);
      });
  }, [activeKbId, config, queryClient]);

  const adminActive =
    route.section === "governance" &&
    ((route.govView === "members" && hasP("member:manage")) ||
      (route.govView === "api-keys" && hasP("apikey:manage")) ||
      (route.govView === "audit" && hasP("audit:read")) ||
      (route.govView === "settings" &&
        (hasP("workspace:update") || hasP("workspace:delete"))));

  const routeNavKey =
    route.section === "kb"
      ? `kb:${route.wsId}:${route.kbId}:${route.kbView}`
      : route.section === "governance"
        ? `governance:${route.wsId}:${route.govView}`
        : `${route.section}:${"wsId" in route ? route.wsId : ""}`;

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

  const notify = useCallback(
    (m: string, t: "info" | "success" | "error" = "info") => notifyToast(m, t),
    [],
  );

  const inWorkspace =
    !R.isStandaloneAuthRoute(route) &&
    route.section !== "account" &&
    route.section !== "users";

  useEffect(() => {
    if (
      ready &&
      wsQuery.isSuccess &&
      workspaces.length > 0 &&
      inWorkspace &&
      !workspaces.some((w) => w.id === wsId)
    ) {
      navigate(
        {
          section: "kbs",
          wsId: (workspaces.find((w) => w.id === "ws-default") ?? workspaces[0])
            .id,
        },
        true,
      );
    }
  }, [ready, wsQuery.isSuccess, workspaces, inWorkspace, wsId, navigate]);

  const prevWsIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !inWorkspace || !wsId) return;
    const prevWsId = prevWsIdRef.current;
    prevWsIdRef.current = wsId;
    if (!prevWsId || prevWsId === wsId) return;
    const state = queryClient.getQueryState(qk.workspaces(config));
    if (
      state &&
      state.dataUpdatedAt > 0 &&
      state.fetchStatus !== "fetching" &&
      Date.now() - state.dataUpdatedAt > 1_200
    ) {
      void queryClient.invalidateQueries({
        queryKey: qk.workspaces(config),
      });
    }
  }, [ready, inWorkspace, wsId, queryClient, config]);

  const wsAccessRefreshRef = useRef<string | null>(null);
  const kbsAccessErrorAt =
    kbsEnabled && isWorkspaceAccessError(kbsQuery.error)
      ? kbsQuery.errorUpdatedAt
      : 0;
  const overviewAccessErrorAt =
    ready &&
    activeWs &&
    canWsRead &&
    isWorkspaceAccessError(wsOverviewQuery.error)
      ? wsOverviewQuery.errorUpdatedAt
      : 0;
  const wsAccessErrorAt = Math.max(kbsAccessErrorAt, overviewAccessErrorAt);

  useEffect(() => {
    if (!ready || !wsId || !wsAccessErrorAt) return;
    if (wsQuery.isFetching || wsQuery.dataUpdatedAt > wsAccessErrorAt) return;
    const failureKey = `${wsId}:${wsAccessErrorAt}`;
    if (wsAccessRefreshRef.current === failureKey) return;
    wsAccessRefreshRef.current = failureKey;
    void queryClient.invalidateQueries({
      queryKey: qk.workspaces(config),
    });
  }, [
    ready,
    wsId,
    wsAccessErrorAt,
    wsQuery.isFetching,
    wsQuery.dataUpdatedAt,
    queryClient,
    config,
  ]);

  const refetchWorkspaces = wsQuery.refetch;
  const reloadWs = useCallback(async () => {
    if (!ready) return [] as T.Workspace[];
    const res = await refetchWorkspaces();
    return res.data ?? [];
  }, [ready, refetchWorkspaces]);

  const reloadKbs = useCallback(async () => {
    if (!ready || !wsId) return;
    await Promise.all([
      canKbRead
        ? queryClient.cancelQueries({
            queryKey: qk.workspaceKbs(config, wsId),
          })
        : Promise.resolve(),
      canWsRead
        ? queryClient.cancelQueries({
            queryKey: qk.workspaceOverview(config, wsId),
          })
        : Promise.resolve(),
    ]);
    await Promise.all([
      canKbRead
        ? queryClient.invalidateQueries({
            queryKey: qk.workspaceKbs(config, wsId),
          })
        : Promise.resolve(),
      canWsRead
        ? queryClient.invalidateQueries({
            queryKey: qk.workspaceOverview(config, wsId),
          })
        : Promise.resolve(),
    ]);
  }, [ready, wsId, canKbRead, canWsRead, queryClient, config]);

  const refreshBadges = useCallback(() => {
    if (ready && activeWs && canWsRead && canTasks) {
      void queryClient.invalidateQueries({
        queryKey: qk.workspaceOverview(config, wsId),
      });
    }
    if (
      ready &&
      activeKbId &&
      canKbRead &&
      !deletedKbIdsRef.current.has(activeKbId)
    ) {
      void queryClient.invalidateQueries({
        queryKey: qk.kbActivity(config, activeKbId),
      });
    }
  }, [
    ready,
    activeWs,
    canWsRead,
    canTasks,
    activeKbId,
    canKbRead,
    queryClient,
    config,
    wsId,
  ]);

  const [isDocVisible, setIsDocVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState === "visible",
  );
  isDocVisibleRef.current = isDocVisible;
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setIsDocVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const [trackedActiveState, setTrackedActiveState] = useState<{
    scope: string | null;
    ids: string[];
  }>({ scope: null, ids: [] });
  const [blockedJobsState, setBlockedJobsState] = useState<{
    scope: string | null;
    entries: Array<[string, "denied" | "not_found"]>;
  }>({ scope: null, entries: [] });
  const [completedJobIdsState, setCompletedJobIdsState] = useState<{
    scope: string | null;
    ids: string[];
  }>({ scope: null, ids: [] });
  const trackedActiveStateRef = useRef(trackedActiveState);
  trackedActiveStateRef.current = trackedActiveState;
  blockedJobsStateRef.current = blockedJobsState;
  const [completedJob, setCompletedJob] = useState<{
    kbId: string;
    notice: { jobIds: string[]; seq: number };
  } | null>(null);
  const completedScopeRef = useRef<string | null>(null);
  const handledCompletedJobIdsRef = useRef(new Set<string>());
  const prevActiveJobRef = useRef<{
    scope: string;
    jobId: string | null;
  } | null>(null);
  const trackedSeededAtRef = useRef(0);
  const lastProcessedActivityAtRef = useRef(0);
  const reconciledNotFoundActivityIdsRef = useRef(new Set<string>());
  const lastShellDeniedSigRef = useRef("");
  const shellDeniedActivityUpdateCountRef = useRef(0);

  const trackedActiveJobIds = useMemo(
    () =>
      trackedActiveState.scope === kbActivityScope
        ? trackedActiveState.ids
        : [],
    [trackedActiveState, kbActivityScope],
  );
  const completedJobIds = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        completedJobIdsState.scope === kbActivityScope
          ? completedJobIdsState.ids
          : [],
      ),
    [completedJobIdsState, kbActivityScope],
  );
  const blockedJobs = useMemo<ReadonlyMap<string, "denied" | "not_found">>(
    () =>
      new Map(
        blockedJobsState.scope === kbActivityScope
          ? blockedJobsState.entries
          : [],
      ),
    [blockedJobsState, kbActivityScope],
  );
  const blockedJobIdsKey =
    blockedJobsState.scope === kbActivityScope
      ? blockedJobsState.entries.map(([id]) => id).join("|")
      : "";

  const handleJobCompleted = useCallback(
    (jobId: string) => {
      handledCompletedJobIdsRef.current.add(jobId);
      if (kbActivityScope) {
        setCompletedJobIdsState((prev) => {
          const base = prev.scope === kbActivityScope ? prev.ids : [];
          if (base.includes(jobId)) {
            return prev.scope === kbActivityScope
              ? prev
              : { scope: kbActivityScope, ids: base };
          }
          return { scope: kbActivityScope, ids: [...base, jobId] };
        });
      }
      setTrackedActiveState((prev) =>
        prev.ids.includes(jobId)
          ? { ...prev, ids: prev.ids.filter((id) => id !== jobId) }
          : prev,
      );
    },
    [kbActivityScope],
  );

  const handleBlockJob = useCallback(
    (jobId: string, reason: "denied" | "not_found") => {
      if (!kbActivityScope || !jobId) return;
      setBlockedJobsState((prev) => {
        const base = prev.scope === kbActivityScope ? prev.entries : [];
        const map = new Map(base);
        if (prev.scope === kbActivityScope && map.get(jobId) === reason) {
          return prev;
        }
        map.set(jobId, reason);
        return { scope: kbActivityScope, entries: [...map.entries()] };
      });
    },
    [kbActivityScope],
  );

  const handleClearBlockedJobs = useCallback(
    (jobIds?: readonly string[]) => {
      if (!kbActivityScope) return;
      const clearAll = !jobIds || jobIds.length === 0;
      if (clearAll) {
        reconciledNotFoundActivityIdsRef.current.clear();
        lastShellDeniedSigRef.current = "";
        setShellKbDeniedState({ scope: kbActivityScope, denied: false });
        if (shellKbAccessDeniedRef.current && activeKbId) {
          void queryClient.resetQueries({
            queryKey: qk.kbActivity(config, activeKbId),
            exact: true,
          });
        }
      } else {
        for (const id of jobIds) {
          reconciledNotFoundActivityIdsRef.current.delete(id);
        }
      }
      setBlockedJobsState((prev) => {
        if (prev.scope !== kbActivityScope || prev.entries.length === 0) {
          return prev;
        }
        if (clearAll) {
          return { scope: kbActivityScope, entries: [] };
        }
        const toClear = new Set(jobIds);
        const next = prev.entries.filter(([id]) => !toClear.has(id));
        return next.length === prev.entries.length
          ? prev
          : { scope: kbActivityScope, entries: next };
      });
    },
    [kbActivityScope, activeKbId, config, queryClient],
  );

  const notifyShellKbAccessDenied = useCallback(() => {
    if (!kbActivityScope || !activeKbId) return;
    setLastRead((prev) => (prev?.kbId === activeKbId ? undefined : prev));
    shellDeniedActivityUpdateCountRef.current =
      queryClient.getQueryState(qk.kbActivity(config, activeKbId))
        ?.dataUpdateCount ?? 0;
    setShellKbDeniedState((prev) =>
      prev.scope === kbActivityScope && prev.denied
        ? prev
        : { scope: kbActivityScope, denied: true },
    );
    const cachedActiveJobId = queryClient.getQueryData<T.KbActivity>(
      qk.kbActivity(config, activeKbId),
    )?.activeJobId;
    const trackedIds = [
      ...new Set([
        ...(trackedActiveStateRef.current.scope === kbActivityScope
          ? trackedActiveStateRef.current.ids
          : []),
        ...(blockedJobsStateRef.current.scope === kbActivityScope
          ? blockedJobsStateRef.current.entries.map(([id]) => id)
          : []),
        ...(cachedActiveJobId ? [cachedActiveJobId] : []),
      ]),
    ];
    purgeKbCache(queryClient, config, activeKbId, trackedIds);
  }, [kbActivityScope, activeKbId, queryClient, config]);

  const handleRetryKbAccess = useCallback(() => {
    if (!kbActivityScope || !activeKbId) return;
    lastShellDeniedSigRef.current = "";
    reconciledNotFoundActivityIdsRef.current.clear();
    const deniedJobIds =
      blockedJobsStateRef.current.scope === kbActivityScope
        ? blockedJobsStateRef.current.entries
            .filter(([, reason]) => reason === "denied")
            .map(([id]) => id)
        : [];
    for (const id of deniedJobIds) {
      queryClient.removeQueries({
        queryKey: qk.kbJob(config, id),
        exact: true,
      });
    }
    if (deniedJobIds.length > 0) {
      setBlockedJobsState((prev) => {
        if (prev.scope !== kbActivityScope) return prev;
        const next = prev.entries.filter(([, reason]) => reason !== "denied");
        return next.length === prev.entries.length
          ? prev
          : { scope: kbActivityScope, entries: next };
      });
    }
    setShellKbDeniedState({ scope: kbActivityScope, denied: false });
    void queryClient.resetQueries({
      queryKey: qk.kbActivity(config, activeKbId),
      exact: true,
    });
    void recoverKbCache(queryClient, config, activeKbId);
  }, [kbActivityScope, activeKbId, config, queryClient]);

  useEffect(() => {
    if (!kbActivityScope || !blockedJobIdsKey) return;
    const ids = blockedJobIdsKey.split("|");
    const cache = queryClient.getQueryCache();
    const keyById = new Map(ids.map((id) => [id, qk.kbJob(config, id)]));
    const matchesKey = (a: readonly unknown[], b: readonly unknown[]) =>
      a.length === b.length && b.every((part, idx) => a[idx] === part);
    const alreadyUnblocked = ids.filter((id) => {
      const key = keyById.get(id);
      if (!key) return false;
      const entry = cache.find({ queryKey: key, exact: true });
      return entry?.state.status === "success";
    });
    if (alreadyUnblocked.length > 0) {
      const unblockedSet = new Set(alreadyUnblocked);
      setBlockedJobsState((prev) => {
        if (prev.scope !== kbActivityScope) return prev;
        const next = prev.entries.filter(([id]) => !unblockedSet.has(id));
        return next.length === prev.entries.length
          ? prev
          : { scope: kbActivityScope, entries: next };
      });
    }
    return cache.subscribe((event) => {
      if (event.type !== "updated" || event.query.state.status !== "success") {
        return;
      }
      for (const [id, key] of keyById) {
        if (matchesKey(event.query.queryKey, key)) {
          setBlockedJobsState((prev) => {
            if (
              prev.scope !== kbActivityScope ||
              !prev.entries.some(([entryId]) => entryId === id)
            ) {
              return prev;
            }
            return {
              scope: kbActivityScope,
              entries: prev.entries.filter(([entryId]) => entryId !== id),
            };
          });
          break;
        }
      }
    });
  }, [kbActivityScope, blockedJobIdsKey, config, queryClient]);

  const childOwnsActiveJobPoll = Boolean(
    activeKbId &&
    activeKb &&
    route.section === "kb" &&
    route.kbId === activeKbId &&
    canKbRead &&
    (route.kbView === "jobs" ||
      route.kbView === "sources" ||
      (route.kbView === "quality" && canQual) ||
      (route.kbView === "feedback" && canFb)),
  );
  const polledActiveJobIds = useMemo(
    () =>
      ready && activeKbId && !childOwnsActiveJobPoll && !shellKbDenied
        ? trackedActiveJobIds.filter(
            (id) => !blockedJobs.has(id) && !completedJobIds.has(id),
          )
        : [],
    [
      ready,
      activeKbId,
      childOwnsActiveJobPoll,
      shellKbDenied,
      trackedActiveJobIds,
      blockedJobs,
      completedJobIds,
    ],
  );
  const activeJobQueries = useQueries({
    queries: polledActiveJobIds.map((jobId) =>
      queryOptions({
        ...kbJobQuery(config, jobId),
        enabled: isDocVisible && !shellKbDenied,
        refetchInterval: (query) => {
          if (isTerminalAccessError(query.state.error)) return false;
          const st = query.state.data?.status;
          if (st && !ACTIVE_JOBS.has(st)) return false;
          return 3_000;
        },
        refetchIntervalInBackground: false,
      }),
    ),
  });

  const kbActivityAccessDenied =
    kbActivityEnabled &&
    !kbActivityQ.isFetching &&
    isAccessDeniedError(kbActivityQ.error);
  const shellActiveJobAccessDenied =
    !childOwnsActiveJobPoll &&
    activeJobQueries.some((q) => !q.isFetching && isAccessDeniedError(q.error));
  const shellKbAccessDenied =
    shellKbDenied || kbActivityAccessDenied || shellActiveJobAccessDenied;
  shellKbAccessDeniedRef.current = shellKbAccessDenied;

  const canBrowseKbKnowledge = Boolean(
    listedKb && canKbRead && !shellKbAccessDenied,
  );
  const canAskCurrentScope = Boolean(
    canKbRead &&
    activeWs &&
    !(route.section === "kb" && !listedKb) &&
    !shellKbAccessDenied,
  );
  canAskCurrentScopeRef.current = canAskCurrentScope;

  const safeLastRead =
    lastRead &&
    lastRead.reader === reader &&
    canKbRead &&
    !(shellKbAccessDenied && lastRead.kbId === activeKbId) &&
    kbs.some((k) => k.id === lastRead.kbId)
      ? lastRead
      : undefined;

  useEffect(() => {
    if (!ready || !activeWs) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        if (document.querySelector('[role="alertdialog"], [role="dialog"]'))
          return;
        setFinding((prev) => !prev);
      } else if (key === "i") {
        if (
          !canAskCurrentScope ||
          route.section === "chat" ||
          (route.section === "kb" && route.kbView === "ask")
        )
          return;
        event.preventDefault();
        toggleAskDrawer({ instant: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, activeWs, canAskCurrentScope, route, toggleAskDrawer]);

  useEffect(() => {
    setFinding(false);
    setWsManagePopoverOpen(false);
    closeSheet();
    if (
      !canAskCurrentScope ||
      route.section === "chat" ||
      (route.section === "kb" && route.kbView === "ask")
    ) {
      setAskDrawer(false, { instant: true });
    }
    if (
      route.section !== "kb" ||
      (route.kbView !== "wiki" && route.kbView !== "scenarios")
    ) {
      setAskPageContext(null);
    }
  }, [
    routeNavKey,
    canAskCurrentScope,
    closeSheet,
    route,
    setAskDrawer,
    setAskPageContext,
  ]);

  const isImmersive =
    immersive &&
    route.section === "kb" &&
    route.kbView === "wiki" &&
    activeKb !== null;
  const showAskPanel = !isImmersive && canAskCurrentScope && askDrawerMounted;
  const isOverlayAskOpen = showAskPanel && !isDockedAsk && askDrawerOpen;

  useEffect(() => {
    if (!isOverlayAskOpen) return;
    const panel = askPanelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      panel.focus({ preventScroll: true });
    }
    const hasTopLayerDialog = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="dialog"], [role="alertdialog"]',
        ),
      ).some((el) => el !== askPanelRef.current);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (
          hasTopLayerDialog() ||
          document.querySelector('[data-slot="popover-content"][data-open]')
        ) {
          return;
        }
        event.preventDefault();
        setAskDrawer(false);
        return;
      }
      if (event.key !== "Tab" || hasTopLayerDialog()) return;
      const container = askPanelRef.current;
      if (!container) return;
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (el) => el.getClientRects().length > 0 && !el.hasAttribute("disabled"),
      );
      if (!focusable.length) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOverlayAskOpen, setAskDrawer]);

  const kbMeta =
    kbActivityEnabled &&
    !shellKbAccessDenied &&
    !isTerminalAccessError(kbActivityQ.error)
      ? (kbActivityQ.data ?? EMPTY_META)
      : EMPTY_META;
  const isJobTerminalInCache = useCallback(
    (jobId: string) => {
      if (
        completedJobIds.has(jobId) ||
        handledCompletedJobIdsRef.current.has(jobId)
      ) {
        return true;
      }
      if (activeKbId) {
        const cachedJobs = queryClient.getQueryData<{
          jobs: T.CompileJob[];
          total: number;
        }>(qk.kbJobs(config, activeKbId))?.jobs;
        const matched = cachedJobs?.find((j) => j.id === jobId);
        if (matched && !ACTIVE_JOBS.has(matched.status)) {
          return true;
        }
      }
      const cachedDetail = queryClient.getQueryData<T.CompileJob>(
        qk.kbJob(config, jobId),
      );
      return Boolean(cachedDetail && !ACTIVE_JOBS.has(cachedDetail.status));
    },
    [activeKbId, completedJobIds, config, queryClient],
  );
  const rawActiveJobId =
    ready && activeKbId ? (kbMeta.activeJobId ?? null) : null;
  const primaryActiveJobId =
    rawActiveJobId && !isJobTerminalInCache(rawActiveJobId)
      ? rawActiveJobId
      : null;
  const canUseTrackedFallback = Boolean(
    !primaryActiveJobId &&
    ready &&
    activeKbId &&
    kbActivityEnabled &&
    !shellKbAccessDenied &&
    !isTerminalAccessError(kbActivityQ.error) &&
    trackedActiveJobIds.length > 0,
  );
  const polledActiveJobQueryById = canUseTrackedFallback
    ? new Map(
        polledActiveJobIds.map((jobId, idx) => [jobId, activeJobQueries[idx]]),
      )
    : null;
  const cachedJobsForFallback =
    canUseTrackedFallback && activeKbId
      ? queryClient.getQueryData<{ jobs: T.CompileJob[]; total: number }>(
          qk.kbJobs(config, activeKbId),
        )?.jobs
      : undefined;
  const activeTrackedJobIds = canUseTrackedFallback
    ? trackedActiveJobIds.filter((jobId) => {
        if (blockedJobs.has(jobId) || isJobTerminalInCache(jobId)) {
          return false;
        }
        const polledQuery = polledActiveJobQueryById?.get(jobId);
        if (
          polledQuery &&
          !polledQuery.isFetching &&
          isTerminalAccessError(polledQuery.error)
        ) {
          return false;
        }
        if (polledQuery?.data) {
          return ACTIVE_JOBS.has(polledQuery.data.status);
        }
        const cachedDetail = queryClient.getQueryData<T.CompileJob>(
          qk.kbJob(config, jobId),
        );
        if (cachedDetail) {
          return ACTIVE_JOBS.has(cachedDetail.status);
        }
        const matchedJob = cachedJobsForFallback?.find((j) => j.id === jobId);
        return Boolean(matchedJob && ACTIVE_JOBS.has(matchedJob.status));
      })
    : [];
  const activeJobId =
    primaryActiveJobId ??
    activeTrackedJobIds[activeTrackedJobIds.length - 1] ??
    null;

  const terminalPolledJobIdsKey = polledActiveJobIds
    .filter((id, idx) => {
      const data = activeJobQueries[idx]?.data;
      return (
        data !== undefined &&
        data.id === id &&
        !ACTIVE_JOBS.has(data.status) &&
        !handledCompletedJobIdsRef.current.has(id)
      );
    })
    .join("|");
  const hasPendingPolledCompletion =
    ready && !childOwnsActiveJobPoll && Boolean(terminalPolledJobIdsKey);

  const newlyBlockedEntriesKey = polledActiveJobIds
    .flatMap((id, idx) => {
      const q = activeJobQueries[idx];
      if (!q || q.isFetching || !q.error) return [];
      if (isAccessDeniedError(q.error)) return [`${id}:denied`];
      if (isNotFoundError(q.error)) return [`${id}:not_found`];
      return [];
    })
    .join("|");

  useEffect(() => {
    if (!kbActivityScope || !newlyBlockedEntriesKey) return;
    const pairs = newlyBlockedEntriesKey.split("|").map((raw) => {
      const sep = raw.lastIndexOf(":");
      return [
        raw.slice(0, sep),
        raw.slice(sep + 1) as "denied" | "not_found",
      ] as const;
    });
    const notFoundIds = pairs
      .filter(([, reason]) => reason === "not_found")
      .map(([id]) => id);
    for (const id of notFoundIds) {
      purgeQueryData(queryClient, qk.kbJob(config, id));
    }
    const prevBlocked = blockedJobsStateRef.current;
    const mergeBlocked = (prev: typeof prevBlocked) => {
      const base = prev.scope === kbActivityScope ? prev.entries : [];
      const map = new Map(base);
      let changed = prev.scope !== kbActivityScope;
      for (const [id, reason] of pairs) {
        if (map.get(id) !== reason) {
          map.set(id, reason);
          changed = true;
        }
      }
      return changed
        ? { scope: kbActivityScope, entries: [...map.entries()] }
        : prev;
    };
    const nextState = mergeBlocked(prevBlocked);
    if (nextState !== prevBlocked) {
      blockedJobsStateRef.current = nextState;
      setBlockedJobsState((prev) =>
        prev === prevBlocked ? nextState : mergeBlocked(prev),
      );
    }
    if (
      activeKbId &&
      notFoundIds.length > 0 &&
      !shellKbAccessDeniedRef.current &&
      !hasPendingPolledCompletion
    ) {
      const idsToReconcile = notFoundIds.filter(
        (id) => !reconciledNotFoundActivityIdsRef.current.has(id),
      );
      if (idsToReconcile.length > 0) {
        const activityState = queryClient.getQueryState<T.KbActivity>(
          qk.kbActivity(config, activeKbId),
        );
        if (!isTerminalAccessError(activityState?.error)) {
          for (const id of idsToReconcile) {
            reconciledNotFoundActivityIdsRef.current.add(id);
          }
          const reconcileScope = kbActivityScope;
          void queryClient
            .invalidateQueries({
              queryKey: qk.kbActivity(config, activeKbId),
              exact: true,
            })
            .finally(() => {
              if (completedScopeRef.current !== reconcileScope) return;
              const nextState = queryClient.getQueryState<T.KbActivity>(
                qk.kbActivity(config, activeKbId),
              );
              for (const id of idsToReconcile) {
                if (
                  nextState?.status !== "success" ||
                  nextState.data?.activeJobId === id
                ) {
                  reconciledNotFoundActivityIdsRef.current.delete(id);
                }
              }
            });
        }
      }
    }
  }, [
    kbActivityScope,
    activeKbId,
    newlyBlockedEntriesKey,
    hasPendingPolledCompletion,
    queryClient,
    config,
  ]);

  const shellDeniedParts: string[] = [];
  if (kbActivityAccessDenied) {
    shellDeniedParts.push(
      `activity:${kbActivityQ.errorUpdatedAt}:${kbActivityQ.errorUpdateCount}`,
    );
  }
  if (!childOwnsActiveJobPoll) {
    polledActiveJobIds.forEach((jobId, idx) => {
      const q = activeJobQueries[idx];
      if (q && !q.isFetching && isAccessDeniedError(q.error)) {
        shellDeniedParts.push(
          `job:${jobId}:${q.errorUpdatedAt}:${q.errorUpdateCount}`,
        );
      }
    });
  }
  const shellDeniedSig = shellDeniedParts.join("|");

  const kbActivityDataUpdateCount = activeKbId
    ? (queryClient.getQueryState(qk.kbActivity(config, activeKbId))
        ?.dataUpdateCount ?? 0)
    : 0;

  useEffect(() => {
    if (
      !kbActivityScope ||
      !activeKbId ||
      !shellDeniedSig ||
      shellDeniedSig === lastShellDeniedSigRef.current
    ) {
      return;
    }
    lastShellDeniedSigRef.current = shellDeniedSig;
    shellDeniedActivityUpdateCountRef.current = kbActivityDataUpdateCount;
    setLastRead((prev) => (prev?.kbId === activeKbId ? undefined : prev));
    setShellKbDeniedState({ scope: kbActivityScope, denied: true });
    const trackedIds = [
      ...new Set([
        ...(trackedActiveStateRef.current.scope === kbActivityScope
          ? trackedActiveStateRef.current.ids
          : []),
        ...(blockedJobsStateRef.current.scope === kbActivityScope
          ? blockedJobsStateRef.current.entries.map(([id]) => id)
          : []),
        ...(kbActivityQ.data?.activeJobId
          ? [kbActivityQ.data.activeJobId]
          : []),
      ]),
    ];
    purgeKbCache(queryClient, config, activeKbId, trackedIds);
  }, [
    kbActivityScope,
    activeKbId,
    shellDeniedSig,
    kbActivityDataUpdateCount,
    kbActivityQ.data?.activeJobId,
    queryClient,
    config,
  ]);

  useEffect(() => {
    if (
      !kbActivityScope ||
      !kbActivityEnabled ||
      kbActivityQ.status !== "success" ||
      kbActivityDataUpdateCount <= shellDeniedActivityUpdateCountRef.current
    ) {
      return;
    }
    setShellKbDeniedState((prev) =>
      prev.scope === kbActivityScope && prev.denied
        ? { scope: kbActivityScope, denied: false }
        : prev,
    );
  }, [
    kbActivityScope,
    kbActivityEnabled,
    kbActivityQ.status,
    kbActivityQ.dataUpdatedAt,
    kbActivityDataUpdateCount,
  ]);

  const prevShellKbAccessDeniedRef = useRef<{
    scope: string | null;
    denied: boolean;
  }>({ scope: null, denied: false });

  useEffect(() => {
    const prev = prevShellKbAccessDeniedRef.current;
    prevShellKbAccessDeniedRef.current = {
      scope: kbActivityScope,
      denied: shellKbAccessDenied,
    };
    if (
      !activeKbId ||
      !kbActivityScope ||
      prev.scope !== kbActivityScope ||
      !prev.denied ||
      shellKbAccessDenied
    ) {
      return;
    }
    void recoverKbCache(queryClient, config, activeKbId);
  }, [activeKbId, kbActivityScope, shellKbAccessDenied, queryClient, config]);

  childOwnsActiveJobPollRef.current = childOwnsActiveJobPoll;
  const polledActiveJobIdsRef = useRef(polledActiveJobIds);
  polledActiveJobIdsRef.current = polledActiveJobIds;
  const activeJobIdRef = useRef(activeJobId);
  activeJobIdRef.current = activeJobId;
  const lastWakeAtRef = useRef(0);

  useEffect(() => {
    if (!kbActivityEnabled || !activeKbId) return;
    let cancelled = false;
    const onWake = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastWakeAtRef.current < 250) return;
      lastWakeAtRef.current = now;
      const isActivityBlocked = () =>
        shellKbAccessDeniedRef.current ||
        isTerminalAccessError(
          queryClient.getQueryState(qk.kbActivity(config, activeKbId))?.error,
        );
      if (childOwnsActiveJobPollRef.current) {
        const blockedEntries =
          blockedJobsStateRef.current.scope === kbActivityScope
            ? blockedJobsStateRef.current.entries
            : [];
        const blockedSet = new Set(blockedEntries.map(([id]) => id));
        const hasBlockedNotFound = blockedEntries.some(
          ([, reason]) => reason === "not_found",
        );
        const hasCachedActiveJob =
          queryClient
            .getQueryData<{ jobs: T.CompileJob[]; total: number }>(
              qk.kbJobs(config, activeKbId),
            )
            ?.jobs.some((j) => {
              if (
                !ACTIVE_JOBS.has(j.status) ||
                handledCompletedJobIdsRef.current.has(j.id) ||
                blockedSet.has(j.id)
              ) {
                return false;
              }
              const detail = queryClient.getQueryData<T.CompileJob>(
                qk.kbJob(config, j.id),
              );
              return !detail || ACTIVE_JOBS.has(detail.status);
            }) ?? false;
        if (
          !activeJobIdRef.current &&
          !hasCachedActiveJob &&
          !hasBlockedNotFound &&
          !isActivityBlocked()
        ) {
          void queryClient.invalidateQueries({
            queryKey: qk.kbActivity(config, activeKbId),
          });
        }
        return;
      }
      if (shellKbAccessDeniedRef.current) return;
      const wakeIds = polledActiveJobIdsRef.current.filter(
        (id) =>
          !isTerminalAccessError(
            queryClient.getQueryState(qk.kbJob(config, id))?.error,
          ),
      );
      if (!wakeIds.length) {
        if (!isActivityBlocked()) {
          void queryClient.invalidateQueries({
            queryKey: qk.kbActivity(config, activeKbId),
          });
        }
        return;
      }
      void Promise.all(
        wakeIds.map((id) =>
          queryClient
            .fetchQuery({ ...kbJobQuery(config, id), staleTime: 0 })
            .catch(() => undefined),
        ),
      ).then(() => {
        if (cancelled || childOwnsActiveJobPollRef.current) return;
        const anyTerminalOrError = wakeIds.some((id) => {
          const state = queryClient.getQueryState<T.CompileJob>(
            qk.kbJob(config, id),
          );
          if (!state) return false;
          if (isTerminalAccessError(state.error)) return true;
          return (
            state.data !== undefined && !ACTIVE_JOBS.has(state.data.status)
          );
        });
        if (!anyTerminalOrError && !isActivityBlocked()) {
          void queryClient.invalidateQueries({
            queryKey: qk.kbActivity(config, activeKbId),
          });
        }
      });
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [kbActivityEnabled, activeKbId, kbActivityScope, queryClient, config]);

  useEffect(() => {
    if (
      !ready ||
      !activeKbId ||
      !kbActivityScope ||
      childOwnsActiveJobPoll ||
      !terminalPolledJobIdsKey
    ) {
      return;
    }
    const finishedIds = terminalPolledJobIdsKey
      .split("|")
      .filter((id) => !handledCompletedJobIdsRef.current.has(id));
    if (!finishedIds.length) return;
    const finishedSet = new Set(finishedIds);
    for (const id of finishedIds) {
      handledCompletedJobIdsRef.current.add(id);
    }
    setCompletedJobIdsState((prev) => {
      const base = prev.scope === kbActivityScope ? prev.ids : [];
      const next = new Set(base);
      for (const id of finishedIds) next.add(id);
      if (prev.scope === kbActivityScope && next.size === base.length) {
        return prev;
      }
      return { scope: kbActivityScope, ids: [...next] };
    });
    const currentTracked =
      trackedActiveStateRef.current.scope === kbActivityScope
        ? trackedActiveStateRef.current.ids
        : [];
    const remainingIds = currentTracked.filter((id) => !finishedSet.has(id));
    setTrackedActiveState({ scope: kbActivityScope, ids: remainingIds });
    const blockedSet =
      blockedJobsStateRef.current.scope === kbActivityScope
        ? new Set(blockedJobsStateRef.current.entries.map(([id]) => id))
        : new Set<string>();
    const nextActiveId =
      remainingIds
        .filter(
          (id) =>
            !blockedSet.has(id) &&
            !isJobTerminalInCache(id) &&
            !isTerminalAccessError(
              queryClient.getQueryState(qk.kbJob(config, id))?.error,
            ),
        )
        .at(-1) ?? null;
    const prevActivityAt = queryClient.getQueryState(
      qk.kbActivity(config, activeKbId),
    )?.dataUpdatedAt;
    queryClient.setQueryData<T.KbActivity>(
      qk.kbActivity(config, activeKbId),
      (prev) => {
        if (!prev?.activeJobId || !finishedSet.has(prev.activeJobId)) {
          return prev;
        }
        return {
          ...prev,
          activeJobId: nextActiveId,
        };
      },
      prevActivityAt && prevActivityAt > 0
        ? { updatedAt: prevActivityAt }
        : undefined,
    );
    setCompletedJob((prev) => ({
      kbId: activeKbId,
      notice: {
        jobIds: finishedIds,
        seq: (prev?.notice.seq ?? 0) + 1,
      },
    }));
    void invalidateKbData(
      queryClient,
      config,
      activeKbId,
      activeKb?.workspaceId ?? wsId,
    );
  }, [
    ready,
    activeKbId,
    activeKb?.workspaceId,
    wsId,
    kbActivityScope,
    childOwnsActiveJobPoll,
    terminalPolledJobIdsKey,
    isJobTerminalInCache,
    config,
    queryClient,
  ]);

  useEffect(() => {
    if (completedScopeRef.current !== kbActivityScope) {
      completedScopeRef.current = kbActivityScope;
      handledCompletedJobIdsRef.current.clear();
      prevActiveJobRef.current = null;
      trackedSeededAtRef.current = 0;
      lastProcessedActivityAtRef.current = 0;
      if (activityResponseStartedAtRef.current.scope !== kbActivityScope) {
        activityResponseStartedAtRef.current = {
          scope: kbActivityScope,
          startedAt: 0,
        };
      }
      reconciledNotFoundActivityIdsRef.current.clear();
      lastShellDeniedSigRef.current = "";
      shellDeniedActivityUpdateCountRef.current = 0;
      setShellKbDeniedState({ scope: kbActivityScope, denied: false });
      setCompletedJobIdsState({ scope: kbActivityScope, ids: [] });
      setTrackedActiveState({ scope: kbActivityScope, ids: [] });
      setBlockedJobsState({ scope: kbActivityScope, entries: [] });
    }
    if (
      !kbActivityScope ||
      !kbActivityEnabled ||
      !activeKbId ||
      shellKbAccessDenied ||
      kbActivityQ.isError ||
      !kbActivityQ.data
    ) {
      return;
    }
    const activityUpdatedAt = kbActivityQ.dataUpdatedAt;
    const isFreshActivity =
      activityUpdatedAt > lastProcessedActivityAtRef.current;
    if (isFreshActivity) {
      lastProcessedActivityAtRef.current = Math.max(
        lastProcessedActivityAtRef.current,
        activityUpdatedAt,
      );
    }
    const rawNextJobId = kbActivityQ.data.activeJobId ?? null;
    const nextJobId =
      rawNextJobId && !isJobTerminalInCache(rawNextJobId) ? rawNextJobId : null;
    if (rawNextJobId && !nextJobId) {
      handledCompletedJobIdsRef.current.add(rawNextJobId);
      setCompletedJobIdsState((cur) => {
        const base = cur.scope === kbActivityScope ? cur.ids : [];
        if (base.includes(rawNextJobId)) {
          return cur.scope === kbActivityScope
            ? cur
            : { scope: kbActivityScope, ids: base };
        }
        return { scope: kbActivityScope, ids: [...base, rawNextJobId] };
      });
      const remainingTracked =
        trackedActiveStateRef.current.scope === kbActivityScope
          ? trackedActiveStateRef.current.ids.filter(
              (id) => id !== rawNextJobId,
            )
          : [];
      const blockedSet =
        blockedJobsStateRef.current.scope === kbActivityScope
          ? new Set(blockedJobsStateRef.current.entries.map(([id]) => id))
          : new Set<string>();
      const fallbackActiveId =
        remainingTracked
          .filter(
            (id) =>
              !blockedSet.has(id) &&
              !isJobTerminalInCache(id) &&
              !isTerminalAccessError(
                queryClient.getQueryState(qk.kbJob(config, id))?.error,
              ),
          )
          .at(-1) ?? null;
      queryClient.setQueryData<T.KbActivity>(
        qk.kbActivity(config, activeKbId),
        (prev) =>
          prev && prev.activeJobId === rawNextJobId
            ? { ...prev, activeJobId: fallbackActiveId }
            : prev,
        activityUpdatedAt > 0 ? { updatedAt: activityUpdatedAt } : undefined,
      );
      prevActiveJobRef.current = {
        scope: kbActivityScope,
        jobId: fallbackActiveId,
      };
      return;
    }

    if (nextJobId) {
      prevActiveJobRef.current = { scope: kbActivityScope, jobId: nextJobId };
      const currentTracked =
        trackedActiveStateRef.current.scope === kbActivityScope
          ? trackedActiveStateRef.current.ids
          : [];
      if (!currentTracked.includes(nextJobId)) {
        trackedSeededAtRef.current = Math.max(
          trackedSeededAtRef.current,
          nextActivityClock(),
        );
      }
      setTrackedActiveState((cur) => {
        const base = cur.scope === kbActivityScope ? cur.ids : [];
        if (base.includes(nextJobId)) {
          return cur.scope === kbActivityScope
            ? cur
            : { scope: kbActivityScope, ids: base };
        }
        return { scope: kbActivityScope, ids: [...base, nextJobId] };
      });
      return;
    }

    const activityStartedAt =
      activityResponseStartedAtRef.current.scope === kbActivityScope
        ? activityResponseStartedAtRef.current.startedAt
        : 0;
    if (!isFreshActivity || activityStartedAt <= trackedSeededAtRef.current) {
      return;
    }

    const prev = prevActiveJobRef.current;
    prevActiveJobRef.current = { scope: kbActivityScope, jobId: null };

    const currentTracked =
      trackedActiveStateRef.current.scope === kbActivityScope
        ? trackedActiveStateRef.current.ids
        : [];
    if (
      (!prev || prev.scope !== kbActivityScope || !prev.jobId) &&
      currentTracked.length === 0
    ) {
      return;
    }
    const candidateIds = new Set(currentTracked);
    if (prev && prev.scope === kbActivityScope && prev.jobId) {
      candidateIds.add(prev.jobId);
    }
    const blockedSet =
      blockedJobsStateRef.current.scope === kbActivityScope
        ? new Set(blockedJobsStateRef.current.entries.map(([id]) => id))
        : new Set<string>();
    const remainingIds = [...candidateIds].filter(
      (id) => !blockedSet.has(id) && !handledCompletedJobIdsRef.current.has(id),
    );
    setTrackedActiveState({ scope: kbActivityScope, ids: [] });
    if (!remainingIds.length) {
      return;
    }
    for (const id of remainingIds) {
      handledCompletedJobIdsRef.current.add(id);
    }
    setCompletedJobIdsState((cur) => {
      const base = cur.scope === kbActivityScope ? cur.ids : [];
      const next = new Set(base);
      for (const id of remainingIds) next.add(id);
      if (cur.scope === kbActivityScope && next.size === base.length) {
        return cur;
      }
      return { scope: kbActivityScope, ids: [...next] };
    });
    setCompletedJob((cur) => ({
      kbId: activeKbId,
      notice: {
        jobIds: remainingIds,
        seq: (cur?.notice.seq ?? 0) + 1,
      },
    }));
    void invalidateKbData(
      queryClient,
      config,
      activeKbId,
      activeKb?.workspaceId ?? wsId,
      { skipActivity: true },
    );
  }, [
    kbActivityScope,
    kbActivityEnabled,
    activeKbId,
    activeKb?.workspaceId,
    wsId,
    shellKbAccessDenied,
    kbActivityQ.isError,
    kbActivityQ.data,
    kbActivityQ.dataUpdatedAt,
    isJobTerminalInCache,
    nextActivityClock,
    config,
    queryClient,
  ]);

  useEffect(() => {
    if (
      childOwnsActiveJobPoll ||
      !ready ||
      !activeKbId ||
      !kbActivityScope ||
      !kbActivityEnabled
    ) {
      return;
    }
    const cachedJobs =
      queryClient.getQueryData<{ jobs: T.CompileJob[]; total: number }>(
        qk.kbJobs(config, activeKbId),
      )?.jobs ?? [];
    const seeded = new Set<string>();
    if (
      kbActivityQ.data?.activeJobId &&
      !isJobTerminalInCache(kbActivityQ.data.activeJobId)
    ) {
      seeded.add(kbActivityQ.data.activeJobId);
    }
    for (const job of cachedJobs) {
      if (
        !ACTIVE_JOBS.has(job.status) ||
        handledCompletedJobIdsRef.current.has(job.id)
      ) {
        continue;
      }
      const detail = queryClient.getQueryData<T.CompileJob>(
        qk.kbJob(config, job.id),
      );
      if (detail && !ACTIVE_JOBS.has(detail.status)) continue;
      seeded.add(job.id);
    }
    if (!seeded.size) return;
    const currentTracked =
      trackedActiveStateRef.current.scope === kbActivityScope
        ? trackedActiveStateRef.current.ids
        : [];
    const currentSet = new Set(currentTracked);
    const addedNew = [...seeded].some((id) => !currentSet.has(id));
    const actKey = qk.kbActivity(config, activeKbId);
    const actState = queryClient.getQueryState<T.KbActivity>(actKey);
    if (addedNew) {
      trackedSeededAtRef.current = Math.max(
        trackedSeededAtRef.current,
        nextActivityClock(),
      );
    }
    setTrackedActiveState((cur) => {
      const base = cur.scope === kbActivityScope ? cur.ids : [];
      const next = new Set(base);
      for (const id of seeded) next.add(id);
      if (cur.scope === kbActivityScope && next.size === base.length) {
        return cur;
      }
      return { scope: kbActivityScope, ids: [...next] };
    });
    if (
      addedNew &&
      !shellKbAccessDeniedRef.current &&
      (actState?.fetchStatus === "fetching" || !actState?.data?.activeJobId) &&
      !isTerminalAccessError(actState?.error)
    ) {
      if (actState?.fetchStatus === "fetching" && actState.data === undefined) {
        const handoffScope = kbActivityScope;
        void queryClient
          .cancelQueries({ queryKey: actKey, exact: true }, { revert: false })
          .then(() => {
            if (
              kbActivityScopeRef.current !== handoffScope ||
              shellKbAccessDeniedRef.current
            ) {
              return;
            }
            return queryClient.invalidateQueries({
              queryKey: actKey,
              exact: true,
            });
          });
      } else {
        void queryClient.invalidateQueries({
          queryKey: actKey,
          exact: true,
        });
      }
    }
  }, [
    childOwnsActiveJobPoll,
    ready,
    activeKbId,
    kbActivityScope,
    kbActivityEnabled,
    kbActivityQ.data?.activeJobId,
    isJobTerminalInCache,
    nextActivityClock,
    config,
    queryClient,
  ]);

  useEffect(() => {
    if (ready && activeWs) lsSet(WS_KEY, wsId);
  }, [ready, wsId, activeWs]);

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

  const goKbs = useCallback(
    (id = wsId, rep = false, onProceed?: () => void) => {
      navigate({ section: "kbs", wsId: id }, rep, onProceed);
      closeSheet();
    },
    [wsId, navigate, closeSheet],
  );

  const goKb = useCallback(
    (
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
    },
    [route, wsId, navigate, closeSheet],
  );

  const goJobs = useCallback(
    (kbId: string, feedbackId?: string) => {
      if (feedbackId) {
        if (canFb) goKb(kbId, "feedback", { feedbackId });
        else notify("当前角色没有访问用户反馈治理的权限", "error");
        return;
      }
      if (canKbRead) goKb(kbId, "jobs");
    },
    [canFb, canKbRead, goKb, notify],
  );

  const goAccess = useCallback(
    (id?: string) => {
      if (id) return goKb(id, "integrations");
      navigate({ section: "integrations", wsId });
      closeSheet();
    },
    [goKb, navigate, wsId, closeSheet],
  );

  const goGov = useCallback(
    (govView: R.GovernanceSubView, onProceed?: () => void) => {
      navigate({ section: "governance", wsId, govView }, false, onProceed);
      closeSheet();
    },
    [navigate, wsId, closeSheet],
  );

  const goSys = useCallback(() => {
    navigate({ section: "system", wsId });
    closeSheet();
  }, [navigate, wsId, closeSheet]);

  const goTasks = useCallback(() => {
    navigate({ section: "tasks", wsId });
    closeSheet();
  }, [navigate, wsId, closeSheet]);

  const openWorkspaceModal = () => {
    closeSheet();
    setModal({ ...INIT_MODAL, open: true });
  };

  const navKb = useCallback(
    (v: R.KbSubView, targetId?: string, onProceed?: () => void) => {
      if (route.section !== "kb") return;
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
    },
    [route, goKb],
  );

  const shellContextValue = useMemo<ShellContextValue>(
    () => ({
      askDrawerOpen,
      setAskDrawerOpen: setAskDrawerFromContext,
      askSeedPrompt,
      clearAskSeedPrompt,
      askPageContext,
      setAskPageContext,
      openAskDrawer,
      navigateKbView: navKb,
    }),
    [
      askDrawerOpen,
      setAskDrawerFromContext,
      askSeedPrompt,
      clearAskSeedPrompt,
      askPageContext,
      setAskPageContext,
      openAskDrawer,
      navKb,
    ],
  );

  const onAuthOk = async (target?: string) => {
    clearAskTransientState();
    setAskDrawer(false, { instant: true });
    await resetAppQueryState(queryClient);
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
    clearAskTransientState();
    setAskDrawer(false, { instant: true });
    await auth.logout();
    closeSheet();
    notify("已退出当前账号", "info");
    if (auth.status?.authRequired) navigate({ section: "login" }, true);
  };

  const submitModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (modal.busy || !modal.open || !modal.name.trim()) return;
    setModal((s) => ({ ...s, busy: true, error: undefined }));
    try {
      const desc = modal.desc.trim() || undefined;
      const ws = await api.createWorkspace(config, {
        name: modal.name.trim(),
        description: desc,
      });
      setModal(INIT_MODAL);
      await auth.refreshAuth();
      await reloadWs();
      navigate({ section: "kbs", wsId: ws.id });
      notify(`已新建工作区「${ws.name}」`, "success");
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
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-background text-[13px] text-muted-foreground">
        {ico(L.Loader2, 20, "animate-spin text-primary")}
        <span>正在初始化控制台会话...</span>
        <Toaster />
      </div>
    );
  }

  if (authFailed) {
    return (
      <div className="flex min-h-full w-full flex-col items-center justify-center bg-background px-4 py-10">
        <div className="w-full max-w-[420px] rounded-[14px] border border-border bg-surface p-8 shadow-[var(--shadow-popover)]">
          <div className="mb-5 flex items-center gap-2.5">
            <BrandEmblem size={30} />
            <span className="text-base font-semibold tracking-tight text-foreground">
              OKF-KB
            </span>
          </div>
          <h1 className="m-0 text-lg font-semibold tracking-normal text-foreground">
            无法连接认证服务
          </h1>
          <p className="m-0 mt-1 text-[13px] leading-relaxed text-muted-foreground">
            控制台未能获取服务端认证状态，请确认后端服务已启动并检查网络连接。
          </p>
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-[8px] border border-err-border bg-err-bg px-3.5 py-2.5 text-[13px] text-err"
          >
            {ico(L.AlertCircle, 15, "mt-0.5 shrink-0")}
            <span className="min-w-0 break-words">{auth.error}</span>
          </div>
          <div className="mt-5 flex flex-col gap-2">
            <Button
              className="h-9 w-full rounded-[8px]"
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
                className="h-9 w-full rounded-[8px]"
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
      <AuthScreen view="setup" config={config} onSuccess={onAuthOk} />
    ) : route.section === "invite" ? (
      <AuthScreen
        view="invite"
        config={config}
        token={route.token}
        onSuccess={onAuthOk}
        onNavigateLogin={() => navigate({ section: "login" })}
      />
    ) : auth.status?.authRequired && !auth.authenticated ? (
      route.section === "register" ? (
        <AuthScreen
          view="register"
          config={config}
          status={auth.status}
          onSuccess={onAuthOk}
          onNavigateLogin={() => navigate({ section: "login" })}
        />
      ) : (
        <AuthScreen
          view="login"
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
        <Suspense
          fallback={<PageLoading label="正在加载页面" variant="list" />}
        >
          {standalone}
        </Suspense>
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

  const allow = <Item,>(...items: (Item | false | undefined | null)[]) =>
    items.filter((item): item is Item => Boolean(item));

  const kbOp = (
    kbView: R.KbSubView,
    icon: Icon,
    opts?: { label?: string; pending?: number; busy?: boolean },
  ): KbSidebarOpItem => ({
    key: kbView,
    kbView,
    label: opts?.label ?? R.KB_VIEW_LABELS[kbView],
    href:
      route.section === "kb"
        ? R.buildAppUrl({ section: "kb", wsId, kbId: route.kbId, kbView })
        : "#",
    active: route.section === "kb" && route.kbView === kbView,
    pending: opts?.pending,
    busy: opts?.busy,
    icon,
    onClick: () => {
      if (route.section === "kb") goKb(route.kbId, kbView);
      closeSheet();
    },
  });

  const intakeBusy = Boolean(activeJobId);

  const kbGovernanceItems: KbSidebarOpItem[] =
    route.section === "kb" && !syncFallbackKbId
      ? allow(
          canFb &&
            kbOp("review", L.GitPullRequest, {
              pending: kbMeta.openProposalCount,
            }),
          canQual &&
            kbOp("quality", L.ListChecks, { pending: kbMeta.qualityCount }),
          kbOp("requests", L.MessageCircleQuestion, {
            pending: canFb ? kbMeta.openRequestCount : undefined,
          }),
          canFb &&
            kbOp("feedback", L.MessagesSquare, {
              pending: kbMeta.openFeedbackCount,
            }),
        )
      : [];

  const kbVerificationItems: KbSidebarOpItem[] =
    route.section === "kb" && !syncFallbackKbId
      ? allow(
          canKbRead && kbOp("audits", L.ShieldAlert),
          canKbRead && kbOp("evals", L.FlaskConical),
          kbOp("ledgers", L.ClipboardCheck),
        )
      : [];

  const kbSourcesItems: KbSidebarOpItem[] =
    route.section === "kb"
      ? allow(
          canSyncRead && kbOp("sync", L.Cable),
          !syncFallbackKbId && canKbRead && kbOp("sources", L.Database),
          !syncFallbackKbId &&
            canKbRead &&
            kbOp("jobs", L.Hammer, { busy: intakeBusy }),
          !syncFallbackKbId &&
            (canFb || hasP("kb:update")) &&
            kbOp("exchange", L.PackageOpen),
          !syncFallbackKbId && kbOp("integrations", L.PlugZap),
          !syncFallbackKbId &&
            hasP("kb:update") &&
            kbOp("settings", L.Settings),
        )
      : [];

  const kbGovPending = kbGovernanceItems.reduce(
    (sum, item) => sum + (item.pending ?? 0),
    0,
  );

  const wsGovItems: RailItem[] = allow(
    hasP("member:manage") && {
      key: "members",
      label: "成员与权限",
      Icon: L.Users,
      active: route.section === "governance" && route.govView === "members",
      href: R.buildAppUrl({ section: "governance", wsId, govView: "members" }),
      onClick: () => goGov("members"),
    },
    hasP("apikey:manage") && {
      key: "api-keys",
      label: "API 密钥",
      Icon: L.KeyRound,
      active: route.section === "governance" && route.govView === "api-keys",
      href: R.buildAppUrl({ section: "governance", wsId, govView: "api-keys" }),
      onClick: () => goGov("api-keys"),
    },
    hasP("audit:read") && {
      key: "audit",
      label: "审计日志",
      Icon: L.ScrollText,
      active: route.section === "governance" && route.govView === "audit",
      href: R.buildAppUrl({ section: "governance", wsId, govView: "audit" }),
      onClick: () => goGov("audit"),
    },
    (hasP("workspace:update") || hasP("workspace:delete")) && {
      key: "settings",
      label: "工作区设置",
      Icon: L.Settings,
      active: route.section === "governance" && route.govView === "settings",
      href: R.buildAppUrl({ section: "governance", wsId, govView: "settings" }),
      onClick: () => goGov("settings"),
    },
  );

  const wsIntegrationsItem: RailItem = {
    key: "integrations",
    label: "MCP 与 CLI",
    Icon: L.PlugZap,
    active: route.section === "integrations",
    href: R.buildAppUrl({ section: "integrations", wsId }),
    onClick: () => goAccess(),
  };

  const wsTailManageItems: RailItem[] = allow(
    canSys && {
      key: "system",
      label: "系统监控",
      Icon: L.Activity,
      active: route.section === "system",
      href: R.buildAppUrl({ section: "system", wsId }),
      onClick: goSys,
    },
    canUsers && {
      key: "users",
      label: "平台账号",
      Icon: L.UserCog,
      active: route.section === "users",
      href: R.buildAppUrl({ section: "users", wsId }),
      onClick: () => {
        navigate({ section: "users", wsId });
        closeSheet();
      },
    },
  );

  const wsManagePopoverItems: RailItem[] = [
    wsIntegrationsItem,
    ...wsGovItems,
    ...wsTailManageItems,
  ];

  const isWsManage =
    route.section === "integrations" ||
    route.section === "governance" ||
    route.section === "system" ||
    route.section === "users";

  const wsRailPrimaryItems: RailItem[] = allow(
    {
      key: "kbs",
      label: "知识库",
      compactLabel: "知识库",
      tooltip: "工作区知识库列表",
      Icon: L.Library,
      active: route.section === "kbs",
      href: R.buildAppUrl({ section: "kbs", wsId }),
      onClick: () => goKbs(),
    },
    canTasks && {
      key: "tasks",
      label: "工作区待办",
      compactLabel: "待办",
      tooltip: "工作区待处理任务",
      Icon: L.Inbox,
      active: route.section === "tasks",
      href: R.buildAppUrl({ section: "tasks", wsId }),
      pending: wsPendingCount > 0 ? wsPendingCount : undefined,
      dot: wsPendingCount > 0 ? "amber" : undefined,
      onClick: goTasks,
    },
    canKbRead && {
      key: "chat",
      label: "跨库问答",
      compactLabel: "问答",
      tooltip: "跨知识库智能问答",
      Icon: L.MessageSquareText,
      active: route.section === "chat",
      href: R.buildAppUrl({ section: "chat", wsId }),
      onClick: () => {
        navigate({ section: "chat", wsId });
        closeSheet();
      },
    },
  );

  const canAccessKbView =
    route.section === "kb" &&
    ((route.kbView === "ask" && canKbRead) ||
      (!syncFallbackKbId &&
        (route.kbView === "wiki" ||
          route.kbView === "scenarios" ||
          route.kbView === "faq" ||
          route.kbView === "search" ||
          route.kbView === "graph" ||
          route.kbView === "ledgers" ||
          route.kbView === "requests" ||
          route.kbView === "integrations")) ||
      (route.kbView === "sync" && canSyncRead) ||
      ((route.kbView === "sources" ||
        route.kbView === "jobs" ||
        route.kbView === "audits" ||
        route.kbView === "evals") &&
        canKbRead) ||
      (route.kbView === "exchange" && (canFb || hasP("kb:update"))) ||
      ((route.kbView === "review" || route.kbView === "feedback") && canFb) ||
      (route.kbView === "quality" && canQual) ||
      (route.kbView === "settings" && hasP("kb:update")));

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

  const renderScopeSwitcher = (kind: "ws" | "kb", compactRail: boolean) => {
    const isKb = kind === "kb";
    const name = isKb
      ? (activeKb?.name ?? (loadingKbs ? "加载知识库..." : "知识库"))
      : (activeWs?.name ?? "默认工作区");
    const m = activeKb?.mode ?? "hybrid";
    const currentRole = wsItems.find((w) => w.id === wsId)?.role;

    const trigger = compactRail ? (
      <Tip.Tooltip>
        <Tip.TooltipTrigger
          render={
            <P.PopoverTrigger
              aria-label={isKb ? "切换当前知识库" : "切换当前工作区"}
              className="relative inline-flex size-9 cursor-pointer items-center justify-center rounded-[9px] text-sidebar-foreground outline-none transition-[background-color,box-shadow,transform,scale] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:shadow-[0_0_0_2px_var(--ring)] data-open:bg-surface data-open:shadow-[var(--shadow-pill)]"
            >
              {isKb ? (
                <LibraryMark mode={m} size={24} />
              ) : (
                <span className="flex size-7 items-center justify-center rounded-[7px] border border-border bg-surface text-sidebar-accent shadow-[var(--shadow-pill)]">
                  {ico(L.Building2, 15)}
                </span>
              )}
              <span className="sr-only">{name}</span>
            </P.PopoverTrigger>
          }
        />
        <Tip.TooltipContent side="right">
          {isKb ? `知识库 · ${name}` : `工作区 · ${name}`}
        </Tip.TooltipContent>
      </Tip.Tooltip>
    ) : (
      <P.PopoverTrigger
        aria-label={isKb ? "切换当前知识库" : "切换当前工作区"}
        className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-[9px] px-2 py-1.5 text-left text-sidebar-foreground outline-none transition-[background-color,box-shadow] duration-[140ms] ease-[var(--ease-out)] hover:bg-sidebar-hover focus-visible:shadow-[0_0_0_2px_var(--ring)] data-open:bg-surface data-open:shadow-[var(--shadow-pill)]"
      >
        {isKb ? (
          <>
            <LibraryMark mode={m} size={26} />
            <span className="min-w-0 flex-1">
              <span
                className="block truncate text-[13.5px] font-semibold leading-snug tracking-normal text-sidebar-foreground"
                title={name}
              >
                {name}
              </span>
              <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-sidebar-muted">
                {MODES.find((i) => i.value === m)?.label ?? "混合库"}
              </span>
            </span>
          </>
        ) : (
          <>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-border bg-surface text-sidebar-accent shadow-[var(--shadow-pill)]">
              {ico(L.Building2, 15)}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className="block truncate text-[13.5px] font-semibold leading-snug tracking-normal text-sidebar-foreground"
                title={name}
              >
                {name}
              </span>
              <span className="mt-0.5 block truncate text-[11.5px] leading-tight text-sidebar-muted">
                工作区{currentRole && ` · ${ROLES[currentRole]}`}
              </span>
            </span>
          </>
        )}
        {ico(L.ChevronsUpDown, 14, "shrink-0 text-sidebar-muted")}
      </P.PopoverTrigger>
    );

    const items = isKb
      ? kbs.map((kb) => ({
          id: kb.id,
          label: kb.name,
          active: kb.id === activeKbId,
          lead: <LibraryMark mode={kb.mode} size={24} />,
          category: MODES.find((modeItem) => modeItem.value === kb.mode)?.label,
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

    return (
      <ScopePicker
        side={compactRail ? "right" : "bottom"}
        kind={isKb ? "知识库" : "工作区"}
        trigger={trigger}
        items={items}
        heading={
          isKb ? `${activeWs?.name ?? "当前工作区"} · 知识库` : "切换工作区"
        }
        backAction={
          isKb
            ? {
                label: `返回 ${activeWs?.name ?? "工作区"} 知识库列表`,
                onClick: () => goKbs(),
              }
            : undefined
        }
        onCreate={!isKb && canCreateWorkspace ? openWorkspaceModal : undefined}
      />
    );
  };

  const renderUserMenu = (compact: boolean) => (
    <DM.DropdownMenu>
      <DM.DropdownMenuTrigger
        aria-label="账号与会话菜单"
        className={cn(
          "inline-flex cursor-pointer items-center text-sidebar-foreground outline-none hover:bg-sidebar-hover focus-visible:shadow-[0_0_0_2px_var(--ring)]",
          compact
            ? "size-9 justify-center rounded-[8px] transition-[background-color,transform,scale] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100"
            : "h-9 w-full justify-between gap-2 rounded-[8px] px-2 transition-[background-color] duration-[160ms] ease-[var(--ease-out)] active:scale-100",
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Avatar size={compact ? "sm" : "default"}>
            <AvatarFallback className="border border-border bg-surface text-xs font-semibold text-foreground">
              {uInit}
            </AvatarFallback>
          </Avatar>
          {!compact && (
            <span className="flex min-w-0 flex-col text-left leading-tight">
              <span className="truncate text-[12.5px] font-medium text-sidebar-foreground">
                {uName}
              </span>
              <span className="truncate text-[11.5px] text-sidebar-muted">
                {uEmail}
              </span>
            </span>
          )}
        </span>
        {!compact && ico(L.ChevronsUpDown, 13, "shrink-0 text-sidebar-muted")}
      </DM.DropdownMenuTrigger>
      <DM.DropdownMenuContent
        align={compact ? "end" : "start"}
        side={compact ? "right" : "top"}
        className="w-[220px]"
      >
        <div className="px-2.5 py-1.5">
          <div className="truncate text-[12.5px] font-semibold text-foreground">
            {uName}
          </div>
          <div className="truncate font-mono text-xs text-muted-foreground">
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
        {(auth.principal?.kind === "session" || auth.status?.authRequired) && (
          <>
            <DM.DropdownMenuSeparator />
            <DM.DropdownMenuItem destructive onSelect={() => void onLogout()}>
              {ico(L.LogOut, 13)}退出登录
            </DM.DropdownMenuItem>
          </>
        )}
      </DM.DropdownMenuContent>
    </DM.DropdownMenu>
  );

  const renderCollapsedNavItem = (it: RailItem) => {
    const inner = (
      <>
        {ico(it.Icon, 16, it.active ? "text-sidebar-accent" : undefined)}
        <span>{it.compactLabel ?? it.label}</span>
        {!!it.pending && (
          <span
            aria-hidden="true"
            className="absolute top-[2px] right-[3px] flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-warn-dot px-1 text-[9.5px] font-bold leading-none text-white tabular-nums"
          >
            {it.pending > 99 ? "99+" : it.pending}
          </span>
        )}
        {!it.pending && it.dot && (
          <span
            aria-hidden="true"
            className={cn(
              "absolute top-[5px] right-[7px] size-[7px] rounded-full ring-[1.5px] ring-sidebar",
              it.dot === "blue" ? "bg-[var(--brand-blue)]" : "bg-warn-dot",
            )}
          />
        )}
      </>
    );

    const commonCls = cn(
      STUDIO_RAIL_BTN,
      it.active &&
        "bg-surface font-semibold text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-sidebar-foreground",
    );

    const control = it.href ? (
      <a
        href={it.href}
        aria-label={it.ariaLabel ?? it.label}
        aria-current={it.active ? "page" : undefined}
        className={commonCls}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          it.onClick();
        }}
      >
        {inner}
      </a>
    ) : (
      <button
        type="button"
        aria-label={it.ariaLabel ?? it.label}
        aria-current={it.active ? "page" : undefined}
        className={commonCls}
        onClick={it.onClick}
      >
        {inner}
      </button>
    );

    return (
      <Tip.Tooltip key={it.key}>
        <Tip.TooltipTrigger render={control} />
        <Tip.TooltipContent side="right">
          {it.tooltip ?? it.label}
          {it.pending ? ` (${it.pending})` : ""}
        </Tip.TooltipContent>
      </Tip.Tooltip>
    );
  };

  const renderExpandedNavItem = (it: RailItem, onAfterClick?: () => void) => {
    const inner = (
      <>
        {ico(
          it.Icon,
          15,
          it.active
            ? "shrink-0 text-sidebar-accent"
            : "shrink-0 text-sidebar-muted group-hover:text-sidebar-foreground",
        )}
        <span className="min-w-0 flex-1 truncate text-left">{it.label}</span>
        {!!it.pending && (
          <span className="shrink-0 rounded-full border border-warn-border bg-warn-bg px-1.5 py-0.5 text-[10.5px] font-semibold leading-none tabular-nums text-warn">
            {it.pending > 99 ? "99+" : it.pending}
          </span>
        )}
        {!it.pending && it.dot && (
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              it.dot === "blue"
                ? "animate-pulse bg-[var(--brand-blue)]"
                : "bg-warn-dot",
            )}
          />
        )}
      </>
    );

    const commonCls = cn(
      STUDIO_NAV_ROW,
      it.active &&
        "bg-surface font-medium text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-sidebar-foreground",
    );

    const control = it.href ? (
      <a
        href={it.href}
        aria-label={it.ariaLabel}
        aria-current={it.active ? "page" : undefined}
        className={commonCls}
        onClick={(event) => {
          if (!isPlainLeftClick(event)) return;
          event.preventDefault();
          it.onClick();
          onAfterClick?.();
        }}
      >
        {inner}
      </a>
    ) : (
      <button
        type="button"
        aria-label={it.ariaLabel}
        aria-current={it.active ? "page" : undefined}
        className={commonCls}
        onClick={() => {
          it.onClick();
          onAfterClick?.();
        }}
      >
        {inner}
      </button>
    );

    if (onAfterClick) {
      return (
        <Tip.Tooltip key={it.key} disabled>
          <Tip.TooltipTrigger render={control} />
        </Tip.Tooltip>
      );
    }

    return (
      <Tip.Tooltip key={it.key}>
        <Tip.TooltipTrigger render={control} />
        <Tip.TooltipContent side="right">
          {it.tooltip ?? it.label}
          {it.pending ? ` (${it.pending})` : ""}
        </Tip.TooltipContent>
      </Tip.Tooltip>
    );
  };

  const renderWsGovDisclosure = (mobile: boolean) =>
    wsGovItems.length > 0 ? (
      <div className="flex flex-col gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={wsGovOpen}
          onClick={() => setWsGovOpen((v) => !v)}
          className={cn(
            STUDIO_NAV_ROW,
            mobile && "h-9",
            "justify-start active:scale-100 motion-reduce:active:scale-100",
            route.section === "governance" &&
              !wsGovOpen &&
              "bg-surface font-medium text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-sidebar-foreground",
          )}
        >
          {ico(
            L.SlidersHorizontal,
            15,
            route.section === "governance"
              ? "shrink-0 text-sidebar-accent"
              : "shrink-0 text-sidebar-muted",
          )}
          <span className="min-w-0 flex-1 truncate text-left">工作区管理</span>
          {ico(
            L.ChevronRight,
            13.5,
            cn(
              "shrink-0 text-sidebar-muted transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
              wsGovOpen && "rotate-90",
            ),
          )}
        </Button>
        {wsGovOpen && (
          <div className="ml-2 flex flex-col gap-0.5 border-l border-sidebar-border pl-2">
            {wsGovItems.map((sub) => (
              <Button
                key={sub.key}
                variant="ghost"
                size="sm"
                aria-current={sub.active ? "page" : undefined}
                className={cn(
                  STUDIO_NAV_ROW,
                  mobile && "h-9",
                  "justify-start font-normal text-text-secondary active:scale-100 motion-reduce:active:scale-100",
                  sub.active &&
                    "bg-surface font-medium text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-sidebar-foreground",
                )}
                render={
                  <a
                    href={sub.href}
                    onClick={(event) => {
                      if (!isPlainLeftClick(event)) return;
                      event.preventDefault();
                      sub.onClick();
                      if (mobile) closeSheet();
                    }}
                  />
                }
              >
                {ico(
                  sub.Icon,
                  14,
                  sub.active
                    ? "shrink-0 text-sidebar-accent"
                    : "shrink-0 text-muted-foreground",
                )}
                <span className="min-w-0 flex-1 truncate text-left">
                  {sub.label}
                </span>
              </Button>
            ))}
          </div>
        )}
      </div>
    ) : null;

  const renderKbSidebarNav = (collapsed: boolean, mobile: boolean) => {
    if (route.section !== "kb" || !activeKb) return null;
    const kbId = activeKb.id;
    return (
      <KbKnowledgeSidebarNav
        config={config}
        wsId={wsId}
        kb={activeKb}
        canBrowseKnowledge={canBrowseKbKnowledge}
        directoryActive={mobile ? sheetOpen : !isMobileViewport}
        activeKbView={route.kbView}
        activePage={route.page}
        scenarioReview={
          route.kbView === "scenarios" && Boolean(route.scenarioReview)
        }
        scenarioQuery={
          route.kbView === "scenarios" ? (route.searchQuery ?? "") : ""
        }
        collapsed={collapsed}
        mobile={mobile}
        governanceItems={kbGovernanceItems}
        verificationItems={kbVerificationItems}
        sourcesItems={kbSourcesItems}
        governancePending={kbGovPending}
        sourcesBusy={intakeBusy}
        onToggleScenarioReview={(reviewOnly: boolean) =>
          goKb(kbId, "scenarios", {
            page: route.kbView === "scenarios" ? route.page : undefined,
            scenarioReview: reviewOnly || undefined,
            searchQuery:
              route.kbView === "scenarios"
                ? route.searchQuery || undefined
                : undefined,
          })
        }
        onOpenWikiPage={(pagePath) => {
          goKb(kbId, "wiki", { page: pagePath });
          if (mobile) closeSheet();
        }}
        onOpenScenarioPage={(pagePath) => {
          const keepScenarioFilters = route.kbView === "scenarios";
          goKb(kbId, "scenarios", {
            ...(pagePath ? { page: pagePath } : {}),
            ...(keepScenarioFilters
              ? {
                  scenarioReview: route.scenarioReview || undefined,
                  searchQuery: route.searchQuery || undefined,
                }
              : {}),
          });
          if (mobile) closeSheet();
        }}
        onOpenKbView={(view) => {
          goKb(kbId, view);
          if (mobile) closeSheet();
        }}
        onAccessDenied={notifyShellKbAccessDenied}
      />
    );
  };

  const renderMobileDrawer = () => (
    <div className="flex h-full flex-col overflow-x-hidden bg-sidebar text-sidebar-foreground">
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-sidebar-border px-3.5">
        <Button
          variant="ghost"
          aria-label="返回工作区知识库列表"
          className="h-auto gap-2 rounded-[8px] py-1 pr-2 pl-0 text-left hover:bg-transparent"
          onClick={() => goKbs()}
        >
          <BrandEmblem size={22} />
          <span className="text-[14px] font-semibold tracking-normal text-sidebar-foreground">
            OKF-KB
          </span>
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-foreground"
          onClick={closeSheet}
          aria-label="关闭侧边导航栏"
        >
          {ico(L.X, 16)}
        </Button>
      </div>
      <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2.5">
        {route.section === "kb" && activeKb ? (
          <>
            <Button
              variant="ghost"
              className="mb-1.5 h-7 w-full justify-start gap-1.5 rounded-[7px] px-2 text-xs font-medium text-sidebar-muted no-underline active:scale-100 motion-reduce:active:scale-100 hover:bg-sidebar-hover hover:text-sidebar-foreground"
              render={
                <a
                  href={R.buildAppUrl({ section: "kbs", wsId })}
                  onClick={(event) => {
                    if (!isPlainLeftClick(event)) return;
                    event.preventDefault();
                    goKbs();
                  }}
                />
              }
            >
              {ico(L.ArrowLeft, 13.5)}
              返回工作区知识库列表
            </Button>
            {renderScopeSwitcher("kb", false)}
          </>
        ) : (
          renderScopeSwitcher("ws", false)
        )}
      </div>
      {route.section === "kb" && activeKb ? (
        <nav
          aria-label="知识库导航"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {renderKbSidebarNav(false, true)}
        </nav>
      ) : (
        <ScrollArea className="min-h-0 flex-1 overscroll-contain [&_[data-slot=scroll-area-viewport]]:overscroll-contain">
          <nav
            aria-label="工作区主导航"
            className="flex flex-col gap-0.5 overscroll-contain px-2.5 py-3"
          >
            {wsRailPrimaryItems.map((it) =>
              renderExpandedNavItem(it, closeSheet),
            )}
            <div className="mx-1 my-2 border-t border-sidebar-border" />
            <div className="px-2.5 pb-1 text-[11px] font-medium text-sidebar-muted">
              工作区管理
            </div>
            {renderExpandedNavItem(wsIntegrationsItem, closeSheet)}
            {renderWsGovDisclosure(true)}
            {wsTailManageItems.map((it) =>
              renderExpandedNavItem(it, closeSheet),
            )}
          </nav>
        </ScrollArea>
      )}
      <div className="flex flex-col gap-1 border-t border-sidebar-border px-2.5 py-2.5">
        <ConnectionPopover
          tone="sidebar"
          compact={false}
          health={healthData}
          healthError={healthErr}
          checkingHealth={healthBusy}
          lastCheckedAt={healthCheckedAt}
          onRecheck={runHealth}
          onOpenSystemMonitor={canSys ? goSys : undefined}
        />
        {renderUserMenu(false)}
      </div>
    </div>
  );

  const renderView = () => {
    if (route.section === "account")
      return (
        <AccountView
          config={config}
          onBackToWorkspace={() => goKbs()}
          onSignedOut={() => {
            clearAskTransientState();
            setAskDrawer(false, { instant: true });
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
    if (!activeWs && (wsStatus === "pending" || workspaces.length > 0))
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
            <Button size="sm" onClick={openWorkspaceModal}>
              新建工作区
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => void reloadWs()}>
            刷新工作区
          </Button>
        </PageState>
      );
    if (kbFailed && route.section !== "system")
      return (
        <PageState
          title="无法加载知识库"
          description="知识库列表暂时不可用，重试后会回到当前页面。"
          retry={() => {
            void queryClient.invalidateQueries({
              queryKey: qk.workspaces(config),
            });
            void reloadKbs();
          }}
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
        kbAccessDenied={library ? shellKbAccessDenied : undefined}
        onRetryKbAccess={library ? handleRetryKbAccess : undefined}
        onKbAccessDenied={library ? notifyShellKbAccessDenied : undefined}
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
          queue={route.section === "tasks"}
          onOpenTasks={goTasks}
          onOpenJob={(id, jobId) => goKb(id, "jobs", { jobId })}
          lastRead={safeLastRead}
          onClearLastRead={() => setLastRead(undefined)}
          onOpenMyRequests={(kbId) =>
            goKb(kbId, "requests", { myRequests: true })
          }
          onOpenLibrary={() => goKbs()}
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
          onScenarioChange={(page, searchQuery, scenarioReview, replace) =>
            goKb(
              id,
              "scenarios",
              { page, searchQuery, scenarioReview },
              replace,
            )
          }
          requestedSection={route.pageSection}
          openProvenance={route.openProvenance}
          connectionId={route.connectionId}
          jobId={route.jobId}
          activeJobId={activeJobId}
          completedJob={completedJob?.kbId === id ? completedJob.notice : null}
          completedJobIds={completedJobIds}
          onJobCompleted={handleJobCompleted}
          blockedJobs={blockedJobs}
          onBlockJob={handleBlockJob}
          onClearBlockedJobs={handleClearBlockedJobs}
          kbAccessDenied={shellKbAccessDenied}
          onRetryKbAccess={handleRetryKbAccess}
          onKbAccessDenied={notifyShellKbAccessDenied}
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
          onOpenBusinessGraph={(params) =>
            goKb(id, "graph", {
              graphMode: "business",
              graphRoot: params?.root,
              graphScope: params?.scope,
              graphDepth: params?.depth,
            })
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
          onOpenProposalCountChange={(openProposalCount) => {
            const activityKey = qk.kbActivity(config, id);
            const activityState =
              queryClient.getQueryState<T.KbActivity>(activityKey);
            if (activityState?.data?.openProposalCount === openProposalCount) {
              return;
            }
            queryClient.setQueryData<T.KbActivity>(
              activityKey,
              (prev) => {
                if (!prev) return { ...EMPTY_META, openProposalCount };
                return prev.openProposalCount !== openProposalCount
                  ? { ...prev, openProposalCount }
                  : prev;
              },
              { updatedAt: activityState?.dataUpdatedAt ?? 0 },
            );
          }}
          onKbUpdated={async () => {
            await Promise.all([
              reloadKbs(),
              ready &&
              activeKbId &&
              canKbRead &&
              !deletedKbIdsRef.current.has(activeKbId)
                ? queryClient
                    .cancelQueries({
                      queryKey: qk.kbActivity(config, activeKbId),
                    })
                    .then(() =>
                      queryClient.invalidateQueries({
                        queryKey: qk.kbActivity(config, activeKbId),
                      }),
                    )
                : Promise.resolve(),
            ]);
          }}
          onKbDeleted={async () => {
            deletedKbIdsRef.current.add(id);
            setLastRead((prev) => (prev?.kbId === id ? undefined : prev));
            await Promise.all([
              queryClient.cancelQueries({
                queryKey: qk.kb(config, id),
              }),
              wsId
                ? queryClient.cancelQueries({
                    queryKey: qk.workspaceKbs(config, wsId),
                  })
                : Promise.resolve(),
              wsId
                ? queryClient.cancelQueries({
                    queryKey: qk.workspaceOverview(config, wsId),
                  })
                : Promise.resolve(),
            ]);
            if (wsId) {
              queryClient.setQueryData<T.KnowledgeBase[]>(
                qk.workspaceKbs(config, wsId),
                (prev) => prev?.filter((k) => k.id !== id),
              );
              queryClient.setQueryData<T.WorkspaceOverview>(
                qk.workspaceOverview(config, wsId),
                (prev) => {
                  if (!prev) return prev;
                  const removed = prev.kbs.find((k) => k.id === id);
                  if (!removed) return prev;
                  const nextKbs = prev.kbs.filter((k) => k.id !== id);
                  return {
                    ...prev,
                    kbs: nextKbs,
                    summary: {
                      ...prev.summary,
                      kbCount: nextKbs.length,
                      totalSources: Math.max(
                        0,
                        prev.summary.totalSources - removed.stats.sourceCount,
                      ),
                      totalPages: Math.max(
                        0,
                        prev.summary.totalPages - removed.stats.pageCount,
                      ),
                      totalClaimIssues: Math.max(
                        0,
                        prev.summary.totalClaimIssues -
                          removed.stats.claimIssueCount,
                      ),
                    },
                  };
                },
              );
            }
            goKbs();
            await reloadKbs();
          }}
          onBadgesChanged={refreshBadges}
          onNotify={notify}
        />
      );
    }
    if (route.section === "chat") {
      if (!canKbRead) {
        return fallbackPage(
          "跨库问答",
          "当前角色没有知识库只读权限，无法使用跨库问答。",
          () => goKbs(),
          <L.MessageSquareText size={16} />,
        );
      }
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
            await Promise.all([
              queryClient.cancelQueries({
                queryKey: qk.workspaces(config),
              }),
              queryClient.cancelQueries({
                queryKey: qk.workspaceOverview(config, wsId),
              }),
            ]);
            await Promise.all([
              queryClient.invalidateQueries({
                queryKey: qk.workspaces(config),
              }),
              queryClient.invalidateQueries({
                queryKey: qk.workspaceOverview(config, wsId),
              }),
            ]);
          }}
          onWorkspaceDeleted={async () => {
            if (activeWs) {
              await Promise.all([
                queryClient.cancelQueries({
                  queryKey: qk.workspaceOverview(config, activeWs.id),
                }),
                queryClient.cancelQueries({
                  queryKey: qk.workspaceKbs(config, activeWs.id),
                }),
                queryClient.cancelQueries({
                  queryKey: qk.workspaces(config),
                }),
              ]);
              queryClient.removeQueries({
                queryKey: qk.workspaceOverview(config, activeWs.id),
              });
              queryClient.removeQueries({
                queryKey: qk.workspaceKbs(config, activeWs.id),
              });
            }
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
        health={healthData}
        healthError={healthErr}
        checkingHealth={healthBusy}
        lastCheckedAt={healthCheckedAt}
        onSaveConfig={onSaveConfig}
        onRecheckHealth={runHealth}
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

  const askActive = askDrawerOpen;

  const showAskSidebarSlot =
    !ready ||
    canAskCurrentScope ||
    (canKbRead &&
      !shellKbAccessDenied &&
      (wsStatus === "pending" ||
        (route.section === "kb" &&
          Boolean(activeWs) &&
          !listedKb &&
          (kbsQuery.isPending || loadingKbs))));
  const askSidebarDisabled = !ready || !activeWs || !canAskCurrentScope;

  const showMobileBar =
    !isImmersive &&
    (route.section === "kb" ||
      route.section === "users" ||
      route.section === "system" ||
      route.section === "integrations" ||
      route.section === "governance" ||
      (route.section === "chat" && !route.shareToken));

  const showFloatingAskDock =
    ready &&
    canAskCurrentScope &&
    !isImmersive &&
    !askDrawerOpen &&
    !askDrawerMounted &&
    route.section === "kb" &&
    (route.kbView === "wiki" ||
      route.kbView === "scenarios" ||
      route.kbView === "search" ||
      route.kbView === "faq");

  const renderAskDrawerContent = () =>
    activeWs ? (
      <div className="flex h-full min-h-0 flex-col bg-surface">
        <div className="flex h-[48px] shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] border border-accent-border bg-accent text-accent-foreground">
              {ico(L.Sparkles, 13)}
            </span>
            <span className="truncate text-[13.5px] font-semibold tracking-normal text-foreground">
              {activeKb ? `询问 · ${activeKb.name}` : "跨库 AI 问答"}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Tip.Tooltip>
              <Tip.TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="展开全屏问答"
                    onClick={() => {
                      setAskDrawer(false, { instant: true });
                      if (activeKb) goKb(activeKb.id, "ask");
                      else navigate({ section: "chat", wsId });
                    }}
                  >
                    {ico(L.Maximize2, 14)}
                  </Button>
                }
              />
              <Tip.TooltipContent side="bottom">展开全屏</Tip.TooltipContent>
            </Tip.Tooltip>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭 AI 问答抽屉"
              onClick={() => setAskDrawer(false)}
            >
              {ico(L.X, 15)}
            </Button>
          </div>
        </div>
        {askPageContext && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle/70 px-4 py-1.5 text-xs text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5">
              {ico(L.FileText, 12, "shrink-0 text-accent-foreground")}
              <span className="truncate">
                当前上下文：{askPageContext.title}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setAskPageContext(null)}
              className="shrink-0 cursor-pointer rounded-[5px] p-0.5 text-muted-foreground transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
              aria-label="清除当前页面上下文"
            >
              {ico(L.X, 12)}
            </button>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ErrorBoundary
            resetKey={`ask-drawer:${askAuthIdentityKey}:${wsId}:${activeKb?.id ?? "all"}`}
          >
            <Suspense fallback={<PageLoading variant="list" />}>
              <CrossKbChatView
                key={`drawer:${askAuthIdentityKey}:${wsId}:${activeKb?.id ?? "all"}`}
                config={config}
                workspace={activeWs}
                kbs={kbs}
                lockedKbId={activeKb?.id}
                requestedKbId={activeKb?.id}
                kbAccessDenied={activeKb ? shellKbAccessDenied : undefined}
                onRetryKbAccess={activeKb ? handleRetryKbAccess : undefined}
                onKbAccessDenied={
                  activeKb ? notifyShellKbAccessDenied : undefined
                }
                compact
                externalDraft={askDraft}
                onExternalDraftChange={setAskDraft}
                externalScopeKbIds={askDraftKbIds}
                onExternalScopeKbIdsChange={setAskDraftKbIds}
                externalPathHints={askDraftPathHints}
                onExternalPathHintsChange={setAskDraftPathHints}
                externalSessionId={askSessionId}
                onExternalSessionIdChange={setAskSessionId}
                seedPrompt={askSeedPrompt}
                onSeedPromptConsumed={clearAskSeedPrompt}
                contextHint={askPageContext}
                onJumpToCitation={(kbId, page, pageSection) =>
                  goKb(kbId, "wiki", { page, pageSection })
                }
                onJumpToKbJobs={goJobs}
                onJumpToKbSources={(kbId) => goKb(kbId, "sources")}
                onNotify={notify}
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      </div>
    ) : null;

  return (
    <ShellContext.Provider value={shellContextValue}>
      <div className="flex h-[100dvh] w-full overflow-hidden bg-background text-foreground">
        <a
          href="#workspace-content"
          onClick={(event) => {
            event.preventDefault();
            document.getElementById("workspace-content")?.focus();
          }}
          className="fixed top-2 left-3 z-50 -translate-y-[150%] rounded-[8px] border border-border bg-surface px-3 py-2 font-medium text-accent-foreground shadow-[var(--shadow-popover)] focus:translate-y-0"
        >
          前往主要内容
        </a>

        {!isImmersive && (
          <>
            <aside
              aria-label="主导航栏"
              className={cn(
                "hidden h-full shrink-0 flex-col bg-sidebar pl-[env(safe-area-inset-left,0px)] text-sidebar-foreground min-[860px]:flex",
                effectiveSidebarCollapsed
                  ? "min-h-0 w-[calc(60px+env(safe-area-inset-left,0px))] items-center overflow-x-hidden overflow-y-auto overscroll-contain py-2.5"
                  : "w-[calc(264px+env(safe-area-inset-left,0px))]",
              )}
            >
              {effectiveSidebarCollapsed ? (
                <>
                  <Tip.Tooltip>
                    <Tip.TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="返回工作区知识库列表"
                          onClick={() => goKbs()}
                          className="size-9 rounded-[9px] hover:bg-sidebar-hover"
                        >
                          <BrandEmblem size={24} />
                        </Button>
                      }
                    />
                    <Tip.TooltipContent side="right">
                      OKF-KB · 返回工作区
                    </Tip.TooltipContent>
                  </Tip.Tooltip>

                  <div className="mt-1 flex shrink-0 flex-col items-center gap-1">
                    {route.section === "kb" && activeKb
                      ? renderScopeSwitcher("kb", true)
                      : renderScopeSwitcher("ws", true)}

                    <Tip.Tooltip>
                      <Tip.TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label="展开侧边栏"
                            onClick={toggleStudioSidebar}
                            className={STUDIO_RAIL_UTIL}
                          >
                            {ico(L.PanelLeftOpen, 15)}
                          </button>
                        }
                      />
                      <Tip.TooltipContent side="right">
                        展开侧边栏
                      </Tip.TooltipContent>
                    </Tip.Tooltip>

                    <Tip.Tooltip>
                      <Tip.TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label="快速查找"
                            aria-keyshortcuts="Meta+k Control+k"
                            disabled={!activeWs}
                            onClick={() => {
                              if (activeWs) setFinding(true);
                            }}
                            className={cn(
                              STUDIO_RAIL_UTIL,
                              "disabled:pointer-events-none disabled:opacity-60",
                            )}
                          >
                            {ico(L.Search, 15)}
                          </button>
                        }
                      />
                      <Tip.TooltipContent side="right">
                        快速查找 · ⌘K
                      </Tip.TooltipContent>
                    </Tip.Tooltip>
                  </div>

                  <div className="my-2 h-px w-7 shrink-0 bg-sidebar-border" />

                  {route.section === "kb" && activeKb ? (
                    <nav
                      aria-label="知识库导航"
                      className="mb-2 flex w-full shrink-0 flex-col items-center"
                    >
                      {renderKbSidebarNav(true, false)}
                    </nav>
                  ) : (
                    <nav
                      aria-label="工作区主模块"
                      className="mb-2 flex w-full shrink-0 flex-col items-center gap-1 px-1"
                    >
                      {wsRailPrimaryItems.map(renderCollapsedNavItem)}
                      {wsManagePopoverItems.length > 0 && (
                        <P.Popover
                          open={wsManagePopoverOpen}
                          onOpenChange={setWsManagePopoverOpen}
                        >
                          <Tip.Tooltip>
                            <Tip.TooltipTrigger
                              render={
                                <P.PopoverTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label="工作区管理"
                                      className={cn(
                                        STUDIO_RAIL_BTN,
                                        isWsManage &&
                                          "bg-surface font-semibold text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-sidebar-foreground",
                                      )}
                                    >
                                      {ico(
                                        L.SlidersHorizontal,
                                        16,
                                        isWsManage
                                          ? "text-sidebar-accent"
                                          : undefined,
                                      )}
                                      <span>管理</span>
                                    </button>
                                  }
                                />
                              }
                            />
                            <Tip.TooltipContent side="right">
                              工作区管理
                            </Tip.TooltipContent>
                          </Tip.Tooltip>
                          <P.PopoverContent
                            side="right"
                            align="start"
                            className="flex w-[228px] flex-col gap-0.5 p-2"
                          >
                            <P.PopoverTitle className="px-2 py-1 text-[12px] text-sidebar-muted">
                              工作区管理
                            </P.PopoverTitle>
                            {wsManagePopoverItems.map((item) => (
                              <Button
                                key={item.key}
                                variant="ghost"
                                size="sm"
                                aria-current={item.active ? "page" : undefined}
                                className={cn(
                                  STUDIO_NAV_ROW,
                                  "justify-start font-normal text-text-secondary active:scale-100 motion-reduce:active:scale-100",
                                  item.active &&
                                    "bg-surface font-medium text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-sidebar-foreground",
                                )}
                                render={
                                  <a
                                    href={item.href}
                                    onClick={(event) => {
                                      if (!isPlainLeftClick(event)) return;
                                      event.preventDefault();
                                      setWsManagePopoverOpen(false);
                                      item.onClick();
                                    }}
                                  />
                                }
                              >
                                {ico(
                                  item.Icon,
                                  14,
                                  item.active
                                    ? "shrink-0 text-sidebar-accent"
                                    : "shrink-0 text-muted-foreground",
                                )}
                                <span className="min-w-0 flex-1 truncate text-left">
                                  {item.label}
                                </span>
                              </Button>
                            ))}
                          </P.PopoverContent>
                        </P.Popover>
                      )}
                    </nav>
                  )}

                  <div className="mt-auto flex shrink-0 flex-col items-center gap-1.5 border-t border-sidebar-border pt-2.5">
                    {showAskSidebarSlot && (
                      <Tip.Tooltip>
                        <Tip.TooltipTrigger
                          render={
                            <button
                              ref={askTriggerRef}
                              type="button"
                              aria-label="问 AI"
                              aria-pressed={askActive}
                              aria-keyshortcuts="Meta+i Control+i"
                              disabled={askSidebarDisabled}
                              onClick={() => toggleAskDrawer()}
                              className={cn(
                                STUDIO_RAIL_UTIL,
                                "disabled:pointer-events-none disabled:opacity-60",
                                askActive
                                  ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(15,23,42,0.14)] hover:bg-[var(--primary-hover)] hover:text-primary-foreground"
                                  : "bg-surface text-[var(--brand-blue)] shadow-[var(--shadow-pill)] hover:bg-accent hover:text-accent-foreground",
                              )}
                            >
                              {ico(L.Sparkles, 15)}
                            </button>
                          }
                        />
                        <Tip.TooltipContent side="right">
                          {askActive ? "收起 AI 问答 · ⌘I" : "问 AI · ⌘I"}
                        </Tip.TooltipContent>
                      </Tip.Tooltip>
                    )}

                    {route.section === "kb" && (!ready || canTasks) && (
                      <Tip.Tooltip>
                        <Tip.TooltipTrigger
                          render={
                            <button
                              type="button"
                              aria-label="工作区待办"
                              disabled={!ready}
                              onClick={goTasks}
                              className={cn(
                                STUDIO_RAIL_UTIL,
                                "disabled:pointer-events-none disabled:opacity-60",
                              )}
                            >
                              {ico(L.Inbox, 15)}
                              {wsPendingCount > 0 && (
                                <span
                                  aria-hidden="true"
                                  className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warn-dot ring-[1.5px] ring-sidebar"
                                />
                              )}
                            </button>
                          }
                        />
                        <Tip.TooltipContent side="right">
                          工作区待办
                          {wsPendingCount > 0 ? ` (${wsPendingCount})` : ""}
                        </Tip.TooltipContent>
                      </Tip.Tooltip>
                    )}

                    <ConnectionPopover
                      tone="sidebar"
                      compact
                      health={healthData}
                      healthError={healthErr}
                      checkingHealth={healthBusy}
                      lastCheckedAt={healthCheckedAt}
                      onRecheck={runHealth}
                      onOpenSystemMonitor={canSys ? goSys : undefined}
                    />

                    {renderUserMenu(true)}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex h-[48px] shrink-0 items-center justify-between gap-1 px-3 pt-1">
                    <Button
                      variant="ghost"
                      aria-label="返回工作区知识库列表"
                      onClick={() => goKbs()}
                      className="h-auto gap-2 rounded-[8px] px-1.5 py-1 text-left hover:bg-sidebar-hover"
                    >
                      <BrandEmblem size={22} />
                      <span className="text-[14px] font-semibold tracking-normal text-sidebar-foreground">
                        OKF-KB
                      </span>
                    </Button>
                    <Tip.Tooltip>
                      <Tip.TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label="收起侧边栏"
                            onClick={toggleStudioSidebar}
                            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-sidebar-muted outline-none transition-[background-color,color,transform,scale] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:shadow-[0_0_0_2px_var(--ring)]"
                          >
                            {ico(L.PanelLeftClose, 15)}
                          </button>
                        }
                      />
                      <Tip.TooltipContent side="right">
                        收起侧边栏
                      </Tip.TooltipContent>
                    </Tip.Tooltip>
                  </div>

                  <div className="shrink-0 px-2.5 pb-1">
                    {route.section === "kb" && activeKb
                      ? renderScopeSwitcher("kb", false)
                      : renderScopeSwitcher("ws", false)}
                  </div>

                  <div className="shrink-0 px-2.5 pt-1 pb-2">
                    <button
                      type="button"
                      aria-label="快速查找"
                      aria-keyshortcuts="Meta+k Control+k"
                      disabled={!activeWs}
                      onClick={() => {
                        if (activeWs) setFinding(true);
                      }}
                      className="flex h-[34px] w-full cursor-pointer items-center gap-2 rounded-[9px] bg-surface px-2.5 text-[13px] text-sidebar-muted shadow-[var(--shadow-pill)] outline-none transition-[background-color,color,box-shadow] duration-[140ms] ease-[var(--ease-out)] hover:bg-surface-subtle hover:text-sidebar-foreground active:bg-surface-muted focus-visible:shadow-[0_0_0_2px_var(--ring)] disabled:pointer-events-none disabled:opacity-60"
                    >
                      {ico(L.Search, 14, "shrink-0")}
                      <span className="truncate">快速查找</span>
                      <kbd className="ml-auto inline-flex h-[19px] shrink-0 items-center rounded-[5px] border border-border-subtle bg-surface-subtle px-1.5 font-mono text-[10.5px] font-medium text-muted-foreground">
                        ⌘K
                      </kbd>
                    </button>
                  </div>

                  {route.section === "kb" ? (
                    <>
                      <div className="shrink-0 px-2.5 pb-0.5">
                        <Button
                          variant="ghost"
                          className="h-7 w-full justify-start gap-1.5 rounded-[7px] px-2 text-[12px] font-medium text-sidebar-muted no-underline active:scale-100 motion-reduce:active:scale-100 hover:bg-sidebar-hover hover:text-sidebar-foreground"
                          render={
                            <a
                              href={R.buildAppUrl({ section: "kbs", wsId })}
                              onClick={(event) => {
                                if (!isPlainLeftClick(event)) return;
                                event.preventDefault();
                                goKbs();
                              }}
                            />
                          }
                        >
                          {ico(L.ArrowLeft, 13)}
                          <span className="truncate">返回工作区知识库列表</span>
                        </Button>
                      </div>
                      <nav
                        aria-label="知识库导航"
                        className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
                      >
                        {activeKb ? renderKbSidebarNav(false, false) : null}
                      </nav>
                    </>
                  ) : (
                    <nav
                      aria-label="工作区主模块"
                      className="flex min-h-0 w-full flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2.5 py-1.5"
                    >
                      {wsRailPrimaryItems.map((it) =>
                        renderExpandedNavItem(it),
                      )}
                      <div className="mx-1 my-2 border-t border-sidebar-border" />
                      <div className="px-2.5 pb-1 text-[11px] font-medium text-sidebar-muted">
                        工作区管理
                      </div>
                      {renderExpandedNavItem(wsIntegrationsItem)}
                      {renderWsGovDisclosure(false)}
                      {wsTailManageItems.map((it) => renderExpandedNavItem(it))}
                    </nav>
                  )}

                  <div className="mt-1 flex shrink-0 flex-col gap-1 border-t border-sidebar-border px-2.5 py-2.5">
                    {showAskSidebarSlot && (
                      <button
                        ref={askTriggerRef}
                        type="button"
                        aria-label="问 AI"
                        aria-pressed={askActive}
                        aria-keyshortcuts="Meta+i Control+i"
                        disabled={askSidebarDisabled}
                        onClick={() => toggleAskDrawer()}
                        className={cn(
                          "flex h-9 w-full cursor-pointer items-center gap-2 rounded-[9px] px-2.5 text-[13px] font-medium outline-none transition-[background-color,color,box-shadow] duration-[140ms] ease-[var(--ease-out)] focus-visible:shadow-[0_0_0_2px_var(--ring)] disabled:pointer-events-none disabled:opacity-60",
                          askActive
                            ? "bg-primary text-primary-foreground shadow-[0_1px_2px_rgba(15,23,42,0.14),inset_0_1px_0_rgba(255,255,255,0.14)] hover:bg-[var(--primary-hover)] active:bg-[var(--primary-active)]"
                            : "bg-surface text-sidebar-foreground shadow-[var(--shadow-pill)] hover:bg-accent hover:text-accent-foreground active:bg-accent/80",
                        )}
                      >
                        {ico(
                          L.Sparkles,
                          14.5,
                          askActive
                            ? "shrink-0 text-primary-foreground"
                            : "shrink-0 text-[var(--brand-blue)]",
                        )}
                        <span className="truncate">问 AI</span>
                        <kbd
                          className={cn(
                            "ml-auto inline-flex h-[19px] shrink-0 items-center rounded-[5px] px-1.5 font-mono text-[10.5px] font-medium",
                            askActive
                              ? "bg-white/15 text-primary-foreground"
                              : "border border-border-subtle bg-surface-subtle text-muted-foreground",
                          )}
                        >
                          ⌘I
                        </kbd>
                      </button>
                    )}

                    {route.section === "kb" && (!ready || canTasks) && (
                      <button
                        type="button"
                        aria-label="工作区待办"
                        disabled={!ready}
                        onClick={goTasks}
                        className={cn(
                          STUDIO_NAV_ROW,
                          "disabled:pointer-events-none disabled:opacity-60",
                        )}
                      >
                        {ico(L.Inbox, 15, "shrink-0 text-sidebar-muted")}
                        <span className="min-w-0 flex-1 truncate text-left">
                          工作区待办
                        </span>
                        {wsPendingCount > 0 && (
                          <span className="shrink-0 rounded-full border border-warn-border bg-warn-bg px-1.5 py-0.5 text-[10.5px] font-semibold leading-none tabular-nums text-warn">
                            {wsPendingCount > 99 ? "99+" : wsPendingCount}
                          </span>
                        )}
                      </button>
                    )}

                    <ConnectionPopover
                      tone="sidebar"
                      compact={false}
                      health={healthData}
                      healthError={healthErr}
                      checkingHealth={healthBusy}
                      lastCheckedAt={healthCheckedAt}
                      onRecheck={runHealth}
                      onOpenSystemMonitor={canSys ? goSys : undefined}
                    />

                    {renderUserMenu(false)}
                  </div>
                </>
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
                {renderMobileDrawer()}
              </Sh.SheetContent>
            </Sh.Sheet>
          </>
        )}

        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 overflow-hidden pr-[env(safe-area-inset-right,0px)]",
            isImmersive
              ? "bg-surface pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left,0px)]"
              : "bg-background min-[860px]:py-2 min-[860px]:pr-[max(0.5rem,env(safe-area-inset-right,0px))] min-[860px]:pl-0",
          )}
        >
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface",
              !isImmersive &&
                "min-[860px]:rounded-[14px] min-[860px]:shadow-[var(--shadow-canvas)]",
            )}
          >
            {showMobileBar && (
              <div className="flex min-h-[calc(2.75rem+env(safe-area-inset-top,0px))] shrink-0 items-center justify-between gap-2 border-b border-border-subtle bg-surface pt-[env(safe-area-inset-top)] pr-3 pl-[max(0.75rem,env(safe-area-inset-left))] min-[860px]:hidden">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={openMobile}
                  aria-label="打开工作区导航栏"
                >
                  {ico(L.Menu, 18)}
                </Button>
                <span
                  className="min-w-0 flex-1 truncate text-center text-[13.5px] font-semibold text-foreground"
                  title={activeKb?.name ?? activeWs?.name ?? "OKF-KB"}
                >
                  {activeKb ? activeKb.name : (activeWs?.name ?? "工作区")}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  {canAskCurrentScope &&
                    route.section !== "chat" &&
                    !(route.section === "kb" && route.kbView === "ask") && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="问 AI"
                        onClick={() => toggleAskDrawer()}
                        className="text-accent-foreground"
                      >
                        {ico(L.Sparkles, 16)}
                      </Button>
                    )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="快速查找"
                    onClick={() => setFinding(true)}
                    disabled={!activeWs}
                  >
                    {ico(L.Search, 16)}
                  </Button>
                </div>
              </div>
            )}

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <main
                id="workspace-content"
                tabIndex={-1}
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface outline-none"
              >
                {kbRefreshFailed &&
                  inWorkspace &&
                  route.section !== "system" && (
                    <div
                      role="alert"
                      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12.5px] text-warn max-[860px]:px-4"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {ico(L.AlertTriangle, 14, "shrink-0")}
                        知识库列表刷新失败，当前显示的是上次加载的数据。
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="bg-surface text-foreground"
                        onClick={() => void kbsQuery.refetch()}
                      >
                        重试
                      </Button>
                    </div>
                  )}
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <PageNavProvider
                    value={{
                      onOpen: isImmersive || showMobileBar ? null : openMobile,
                    }}
                  >
                    <ErrorBoundary
                      resetKey={`${route.section}:${wsId}:${route.section === "kb" ? `${route.kbId}:${route.kbView}` : route.section === "governance" ? route.govView : ""}`}
                    >
                      <Suspense
                        fallback={<PageLoading variant={loadingVariant} />}
                      >
                        {renderView()}
                      </Suspense>
                    </ErrorBoundary>
                  </PageNavProvider>
                </div>
                {showFloatingAskDock && (
                  <FloatingAskDock
                    key={`${askAuthIdentityKey}:${wsId}:${activeKbId ?? "ws"}`}
                    kbName={listedKb?.name}
                    pageTitle={
                      askPageContext &&
                      (!askPageContext.kbId ||
                        askPageContext.kbId === listedKb?.id)
                        ? askPageContext.title
                        : undefined
                    }
                    value={askDockText}
                    onValueChange={setAskDockText}
                    onAsk={(prompt) => openAskDrawer({ prompt })}
                    onOpenDrawer={() => openAskDrawer()}
                  />
                )}
              </main>

              {showAskPanel && (
                <>
                  {!isDockedAsk && (
                    <div
                      key="ask-drawer-backdrop"
                      aria-hidden="true"
                      data-state={askDrawerVisible ? "open" : "closed"}
                      data-instant={askInstant ? "" : undefined}
                      onClick={() => setAskDrawer(false)}
                      className={cn(
                        "fixed inset-0 z-40 bg-[var(--overlay-scrim)]",
                        askInstant
                          ? "transition-none duration-0"
                          : "transition-opacity duration-[260ms] ease-[var(--ease-drawer)] motion-reduce:duration-[120ms]",
                        !askDrawerVisible && "pointer-events-none opacity-0",
                      )}
                    />
                  )}
                  <div
                    key="ask-drawer-panel"
                    ref={askPanelRef}
                    role={isDockedAsk ? "complementary" : "dialog"}
                    aria-modal={isDockedAsk ? undefined : true}
                    aria-label="AI 问答抽屉"
                    tabIndex={isDockedAsk ? undefined : -1}
                    data-slot="ask-drawer-panel"
                    data-sheet={isDockedAsk ? undefined : ""}
                    data-state={askDrawerVisible ? "open" : "closed"}
                    data-instant={askInstant ? "" : undefined}
                    className={cn(
                      "flex h-full flex-col bg-surface",
                      isDockedAsk
                        ? "w-[388px] shrink-0 border-l border-border-subtle"
                        : "fixed inset-y-0 right-0 z-40 w-[min(92vw,400px)] overscroll-contain border-l border-border pt-[env(safe-area-inset-top,0px)] pr-[env(safe-area-inset-right,0px)] pb-[env(safe-area-inset-bottom,0px)] text-foreground shadow-[var(--shadow-drawer)] outline-none sm:max-w-[400px]",
                    )}
                  >
                    {renderAskDrawerContent()}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {activeWs && finding && (
          <FinderErrorBoundary
            key={finderAttempt}
            onClose={() => setFinding(false)}
            onRetry={() => setFinderAttempt((n) => n + 1)}
          >
            <Suspense
              fallback={
                <D.Dialog
                  open
                  onOpenChange={(next) => {
                    if (!next) setFinding(false);
                  }}
                >
                  <D.DialogBackdrop instant />
                  <D.DialogContent
                    instant
                    className="top-[min(14dvh,132px)] max-w-[620px] translate-y-0 flex-row items-center gap-3 px-4 py-3.5 text-sm text-muted-foreground max-[520px]:top-3"
                  >
                    <D.DialogTitle className="sr-only">
                      正在加载快速查找
                    </D.DialogTitle>
                    <D.DialogDescription className="sr-only">
                      正在加载快速查找面板
                    </D.DialogDescription>
                    <L.Loader2
                      size={15}
                      className="shrink-0 animate-spin"
                      aria-hidden
                    />
                    <span>正在加载快速查找…</span>
                  </D.DialogContent>
                </D.Dialog>
              }
            >
              <WorkspaceFinder
                config={config}
                workspace={activeWs}
                kbs={kbs}
                activeKb={listedKb ?? activeKb}
                lastRead={safeLastRead}
                canBrowseKb={
                  route.section === "kb" ? canBrowseKbKnowledge : canKbRead
                }
                canReview={canFb}
                canSync={canSyncRead}
                canAsk={canAskCurrentScope}
                onClose={() => setFinding(false)}
                navigate={navigate}
              />
            </Suspense>
          </FinderErrorBoundary>
        )}

        <D.Dialog
          open={modal.open}
          onOpenChange={(o) => {
            if (!o && !modal.busy) setModal(INIT_MODAL);
          }}
        >
          <D.DialogBackdrop />
          <D.DialogContent>
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-1">
                <D.DialogTitle>新建工作区</D.DialogTitle>
                <D.DialogDescription>
                  按工作区隔离知识库、成员权限与 API 密钥。
                </D.DialogDescription>
              </div>
              <D.DialogClose
                aria-label="关闭新建工作区弹窗"
                className={buttonVariants({
                  variant: "ghost",
                  size: "icon-sm",
                })}
              >
                {ico(L.X, 15)}
              </D.DialogClose>
            </div>
            <form
              className="flex flex-col gap-4"
              onSubmit={submitModal}
              aria-busy={modal.busy}
            >
              <Field name="newProjectName">
                <FieldLabel>工作区名称</FieldLabel>
                <Input
                  autoFocus
                  maxLength={120}
                  value={modal.name}
                  onValueChange={(name) =>
                    setModal((s) => ({ ...s, name, error: undefined }))
                  }
                  placeholder="输入团队或工作区名称"
                  required
                />
              </Field>
              <Field name="newProjectDesc">
                <FieldLabel>简介（可选）</FieldLabel>
                <Input
                  maxLength={1000}
                  value={modal.desc}
                  onValueChange={(desc) => setModal((s) => ({ ...s, desc }))}
                  placeholder="说明工作区的用途"
                />
              </Field>
              <div className="min-h-5 text-[13px] leading-5 text-err">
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
                  {modal.busy ? "创建中..." : "创建工作区"}
                </Button>
              </div>
            </form>
          </D.DialogContent>
        </D.Dialog>
        <Toaster />
      </div>
    </ShellContext.Provider>
  );
}

export function App() {
  const queryClient = useQueryClient();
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
  const onSave = useCallback(
    (next: T.ApiConfig) => {
      clearAppQueryCache(queryClient);
      setConfig(next);
      lsSet(CFG_KEY, JSON.stringify(next));
      notifyToast("已更新 API 连接配置", "success");
    },
    [queryClient],
  );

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
