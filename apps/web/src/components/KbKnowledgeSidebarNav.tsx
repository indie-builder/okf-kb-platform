import { normalizeWikiPath } from "@okf-kb/shared/markdown";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  ChevronRight,
  FileText,
  Folder,
  HelpCircle,
  Network,
  Route,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  type ComponentType,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiClientError } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Tree,
  TreeGroup,
  TreeItem,
  TreeItemIndicator,
  TreeItemLabel,
} from "@/components/ui/tree";
import {
  buildWikiTree,
  defaultExpandedFolders,
  flattenWikiTree,
  groupScenariosByDomain,
  type WikiTreeNode,
} from "@/lib/kb-tree";
import { kbPagesQuery, kbScenariosQuery } from "@/lib/queries";
import * as R from "@/lib/router";
import { cn } from "@/lib/utils";
import type * as T from "@/types";

export interface KbSidebarOpItem {
  key: string;
  kbView: R.KbSubView;
  label: string;
  href: string;
  active: boolean;
  pending?: number;
  busy?: boolean;
  icon: ComponentType<{
    size?: number;
    className?: string;
    "aria-hidden"?: boolean | "true";
  }>;
  onClick: () => void;
}

export interface KbKnowledgeSidebarNavProps {
  config: T.ApiConfig;
  wsId: string;
  kb: T.KnowledgeBase;
  canBrowseKnowledge: boolean;
  directoryActive: boolean;
  activeKbView: R.KbSubView;
  activePage?: string;
  scenarioReview?: boolean;
  scenarioQuery?: string;
  onToggleScenarioReview?: (reviewOnly: boolean) => void;
  collapsed: boolean;
  mobile?: boolean;
  governanceItems: KbSidebarOpItem[];
  verificationItems: KbSidebarOpItem[];
  sourcesItems: KbSidebarOpItem[];
  governancePending: number;
  sourcesBusy: boolean;
  onOpenWikiPage: (pagePath: string) => void;
  onOpenScenarioPage: (pagePath?: string) => void;
  onOpenKbView: (view: R.KbSubView) => void;
  onAccessDenied?: () => void;
}

const isPlainLeftClick = (event: MouseEvent<HTMLElement>) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

const isAccessDeniedError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403);

const isTerminalError = (error: unknown) =>
  error instanceof ApiClientError &&
  (error.status === 401 || error.status === 403 || error.status === 404);

const isGuidePath = (path: string) => {
  const norm = normalizeWikiPath(path);
  return (
    norm === "wiki/quickstart.md" ||
    norm === "quickstart.md" ||
    norm === "index.md"
  );
};

const collectFolderKeys = (nodes: readonly WikiTreeNode[]): string[] =>
  nodes.flatMap((node) =>
    node.kind === "folder"
      ? [node.key, ...collectFolderKeys(node.children)]
      : [],
  );

const ACTIVE_PILL =
  "bg-surface font-medium text-foreground shadow-[var(--shadow-pill)] hover:bg-surface hover:text-foreground";

const FULL_ROW_BASE =
  "w-full justify-start gap-2 rounded-[8px] px-2 text-left text-[13px] font-normal text-text-secondary active:scale-100 motion-reduce:active:scale-100 hover:bg-sidebar-hover hover:text-sidebar-foreground";

const RAIL_ICON_BTN =
  "relative size-9 rounded-[9px] text-sidebar-muted transition-[transform,scale,background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 hover:bg-sidebar-hover hover:text-sidebar-foreground data-open:bg-surface data-open:text-foreground data-open:shadow-[var(--shadow-pill)]";

const SHORTCUTS = [
  { key: "faq" as const, label: "标准问答", Icon: HelpCircle },
  { key: "search" as const, label: "全文检索", Icon: Search },
  { key: "graph" as const, label: "知识图谱", Icon: Network },
];

const EMPTY_PAGES: T.OkfPageSummary[] = [];
const EMPTY_SCENARIOS: T.ScenarioList = { domains: [], items: [], invalid: [] };

const SCENARIO_DOT: Record<
  T.ScenarioReport["state"],
  { cls: string; title: string }
> = {
  ready: { cls: "bg-ok-dot", title: "可用" },
  review: { cls: "bg-warn-dot", title: "需复核" },
  draft: { cls: "bg-muted-foreground/50", title: "草稿" },
  historical: { cls: "bg-muted-foreground/40", title: "历史" },
};

const filterScenarioReport = (
  report: T.ScenarioList,
  term: string,
  reviewOnly: boolean,
): T.ScenarioList => {
  if (!term && !reviewOnly) return report;
  const hit = (values: readonly (string | undefined)[]) =>
    values.some((v) => v && v.toLowerCase().includes(term));
  const baseItems = reviewOnly
    ? report.items.filter((item) => item.state === "review")
    : report.items;
  const matchedDomains = term
    ? report.domains.filter((d) =>
        hit([d.title, d.owner, d.path, ...d.aliases]),
      )
    : report.domains;
  const matchedDomainPaths = new Set(matchedDomains.map((d) => d.path));
  const items = term
    ? baseItems.filter(
        (item) =>
          matchedDomainPaths.has(item.domainPath) ||
          hit([
            item.title,
            item.domain,
            item.owner,
            item.path,
            ...item.aliases,
          ]),
      )
    : baseItems;
  const invalid = term
    ? report.invalid.filter((path) => path.toLowerCase().includes(term))
    : report.invalid;
  const itemDomainPaths = new Set(items.map((item) => item.domainPath));
  const domains = reviewOnly
    ? report.domains.filter((d) => itemDomainPaths.has(d.path))
    : matchedDomains;
  return { domains, items, invalid };
};

export function KbKnowledgeSidebarNav({
  config,
  wsId,
  kb,
  canBrowseKnowledge,
  directoryActive,
  activeKbView,
  activePage,
  scenarioReview = false,
  scenarioQuery,
  onToggleScenarioReview,
  collapsed,
  mobile = false,
  governanceItems,
  verificationItems,
  sourcesItems,
  governancePending,
  sourcesBusy,
  onOpenWikiPage,
  onOpenScenarioPage,
  onOpenKbView,
  onAccessDenied,
}: KbKnowledgeSidebarNavProps): ReactNode {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [govPopoverOpen, setGovPopoverOpen] = useState(false);
  const [sourcesPopoverOpen, setSourcesPopoverOpen] = useState(false);

  const [filterState, setFilterState] = useState({ kbId: kb.id, value: "" });
  const filter = filterState.kbId === kb.id ? filterState.value : "";
  const setFilter = (value: string) => setFilterState({ kbId: kb.id, value });
  const term = filter.trim().toLowerCase();

  const [dirState, setDirState] = useState<{
    kbId: string;
    activeKey: string;
    expanded: string[] | null;
  }>({ kbId: kb.id, activeKey: "", expanded: null });

  const [domainState, setDomainState] = useState<{
    kbId: string;
    activeKey: string;
    map: Record<string, boolean>;
  }>({ kbId: kb.id, activeKey: "", map: {} });

  const govActive =
    governanceItems.some((item) => item.active) ||
    verificationItems.some((item) => item.active);
  const sourcesActive = sourcesItems.some((item) => item.active);

  const routeKey = `${kb.id}:${activeKbView}`;
  const prevRouteKeyRef = useRef(routeKey);
  const opsContainerRef = useRef<HTMLDivElement | null>(null);

  const [govDisclosure, setGovDisclosure] = useState({
    kbId: kb.id,
    routeKey,
    open: govActive,
  });
  const [sourcesDisclosure, setSourcesDisclosure] = useState({
    kbId: kb.id,
    routeKey,
    open: sourcesActive,
  });

  useEffect(() => {
    if (prevRouteKeyRef.current === routeKey) return;
    prevRouteKeyRef.current = routeKey;
    setGovDisclosure((prev) => ({
      kbId: kb.id,
      routeKey,
      open: govActive ? true : prev.kbId === kb.id ? prev.open : false,
    }));
    setSourcesDisclosure((prev) => ({
      kbId: kb.id,
      routeKey,
      open: sourcesActive ? true : prev.kbId === kb.id ? prev.open : false,
    }));
  }, [routeKey, kb.id, govActive, sourcesActive]);

  const govOpen =
    govDisclosure.routeKey === routeKey
      ? govDisclosure.open
      : govActive || (govDisclosure.kbId === kb.id && govDisclosure.open);

  const sourcesOpen =
    sourcesDisclosure.routeKey === routeKey
      ? sourcesDisclosure.open
      : sourcesActive ||
        (sourcesDisclosure.kbId === kb.id && sourcesDisclosure.open);

  useEffect(() => {
    if (collapsed) return;
    const container = opsContainerRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(
      '[aria-current="page"]',
    );
    activeEl?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [collapsed, mobile, routeKey, govOpen, sourcesOpen]);

  const queriesEnabled =
    canBrowseKnowledge && directoryActive && (!collapsed || libraryOpen);

  const pagesQuery = useQuery({
    ...kbPagesQuery(config, kb.id),
    enabled: queriesEnabled,
  });
  const scenariosQuery = useQuery({
    ...kbScenariosQuery(config, kb.id),
    enabled: queriesEnabled,
  });

  const pagesDenied =
    queriesEnabled &&
    !pagesQuery.isFetching &&
    pagesQuery.isError &&
    isAccessDeniedError(pagesQuery.error);
  const scenariosDenied =
    queriesEnabled &&
    !scenariosQuery.isFetching &&
    scenariosQuery.isError &&
    isAccessDeniedError(scenariosQuery.error);
  const anyDenied = !canBrowseKnowledge || pagesDenied || scenariosDenied;

  const deniedSig =
    pagesDenied || scenariosDenied
      ? `${kb.id}:${pagesDenied ? pagesQuery.errorUpdatedAt : 0}:${pagesDenied ? pagesQuery.errorUpdateCount : 0}:${scenariosDenied ? scenariosQuery.errorUpdatedAt : 0}:${scenariosDenied ? scenariosQuery.errorUpdateCount : 0}`
      : "";
  const lastDeniedSigRef = useRef("");
  const onAccessDeniedRef = useRef(onAccessDenied);
  onAccessDeniedRef.current = onAccessDenied;

  useEffect(() => {
    if (!deniedSig) {
      lastDeniedSigRef.current = "";
      return;
    }
    if (lastDeniedSigRef.current === deniedSig) return;
    lastDeniedSigRef.current = deniedSig;
    onAccessDeniedRef.current?.();
  }, [deniedSig]);

  const pagesBlocked =
    anyDenied || (pagesQuery.isError && isTerminalError(pagesQuery.error));
  const scenariosBlocked =
    anyDenied ||
    (scenariosQuery.isError && isTerminalError(scenariosQuery.error));

  const pages = pagesBlocked ? EMPTY_PAGES : (pagesQuery.data ?? EMPTY_PAGES);
  const scenariosReport = scenariosBlocked
    ? EMPTY_SCENARIOS
    : (scenariosQuery.data ?? EMPTY_SCENARIOS);

  const filteredPages = useMemo(
    () =>
      term
        ? pages.filter((page) =>
            [
              page.title,
              page.path,
              page.description ?? "",
              ...page.tags,
              ...(page.aliases ?? []),
            ].some((value) => value.toLowerCase().includes(term)),
          )
        : pages,
    [pages, term],
  );

  const fullTree = useMemo(() => buildWikiTree(pages), [pages]);
  const displayTree = useMemo(
    () => (term ? buildWikiTree(filteredPages) : fullTree),
    [term, filteredPages, fullTree],
  );
  const orderedPages = useMemo(
    () => flattenWikiTree(displayTree),
    [displayTree],
  );
  const filteredFolderKeys = useMemo(
    () => collectFolderKeys(displayTree),
    [displayTree],
  );

  const normalizedActivePage = activePage ? normalizeWikiPath(activePage) : "";
  const matchedActiveWikiPath = useMemo(() => {
    if (activeKbView !== "wiki" || !normalizedActivePage) return "";
    return (
      flattenWikiTree(fullTree).find(
        (page) => normalizeWikiPath(page.path) === normalizedActivePage,
      )?.path ?? ""
    );
  }, [activeKbView, normalizedActivePage, fullTree]);

  const expandedDirs = useMemo(() => {
    if (term) return filteredFolderKeys;
    const defaults = defaultExpandedFolders(
      fullTree,
      matchedActiveWikiPath || undefined,
    );
    if (dirState.kbId !== kb.id || dirState.expanded === null) return defaults;
    if (dirState.activeKey !== matchedActiveWikiPath && matchedActiveWikiPath) {
      return [...new Set([...dirState.expanded, ...defaults])];
    }
    return dirState.expanded;
  }, [
    term,
    filteredFolderKeys,
    fullTree,
    matchedActiveWikiPath,
    dirState,
    kb.id,
  ]);

  const scenarioTerm = term || (scenarioQuery?.trim().toLowerCase() ?? "");
  const reviewCount = useMemo(
    () =>
      scenariosReport.items.filter((item) => item.state === "review").length,
    [scenariosReport.items],
  );
  const filteredScenarios = useMemo(
    () => filterScenarioReport(scenariosReport, scenarioTerm, scenarioReview),
    [scenariosReport, scenarioTerm, scenarioReview],
  );
  const groupedScenarios = useMemo(
    () => groupScenariosByDomain(filteredScenarios),
    [filteredScenarios],
  );

  const activeScenarioDomainPath = useMemo(() => {
    if (activeKbView !== "scenarios" || !activePage) return "";
    const hitGroup = groupedScenarios.groups.find(
      (g) =>
        g.domainPath === activePage ||
        g.items.some((item) => item.path === activePage),
    );
    return hitGroup?.domainPath ?? "";
  }, [activeKbView, activePage, groupedScenarios.groups]);

  const isDomainExpanded = (domainPath: string, index: number) => {
    if (scenarioTerm || scenarioReview) return true;
    const sameContext =
      domainState.kbId === kb.id &&
      domainState.activeKey === activeScenarioDomainPath;
    if (sameContext && Object.hasOwn(domainState.map, domainPath)) {
      return Boolean(domainState.map[domainPath]);
    }
    if (activeScenarioDomainPath)
      return domainPath === activeScenarioDomainPath;
    return index === 0;
  };

  const toggleDomain = (domainPath: string, currentlyExpanded: boolean) => {
    const base =
      domainState.kbId === kb.id &&
      domainState.activeKey === activeScenarioDomainPath
        ? domainState.map
        : {};
    setDomainState({
      kbId: kb.id,
      activeKey: activeScenarioDomainPath,
      map: { ...base, [domainPath]: !currentlyExpanded },
    });
  };

  const closeOverlays = () => {
    setLibraryOpen(false);
    setGovPopoverOpen(false);
    setSourcesPopoverOpen(false);
  };

  const openWiki = (pagePath: string) => {
    closeOverlays();
    onOpenWikiPage(pagePath);
  };

  const openScenario = (pagePath?: string) => {
    closeOverlays();
    onOpenScenarioPage(pagePath);
  };

  const openView = (view: R.KbSubView) => {
    closeOverlays();
    onOpenKbView(view);
  };

  const renderOpButton = (item: KbSidebarOpItem) => {
    const Icon = item.icon;
    return (
      <Button
        key={item.key}
        variant="ghost"
        size="sm"
        aria-current={item.active ? "page" : undefined}
        className={cn(
          FULL_ROW_BASE,
          mobile ? "h-9" : "h-8",
          "no-underline",
          item.active && ACTIVE_PILL,
        )}
        render={
          <a
            href={item.href}
            onClick={(event) => {
              if (!isPlainLeftClick(event)) return;
              event.preventDefault();
              closeOverlays();
              item.onClick();
            }}
          />
        }
      >
        <Icon
          size={14}
          className={cn(
            "shrink-0",
            item.active ? "text-sidebar-accent" : "text-muted-foreground",
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.busy ? (
          <Spinner
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-label="运行中"
          />
        ) : item.pending && item.pending > 0 ? (
          <Badge variant="warning" className="h-[18px] px-1.5 text-[11px]">
            {item.pending}
          </Badge>
        ) : null}
      </Button>
    );
  };

  const renderTreeNode = (node: WikiTreeNode): ReactNode => {
    if (node.kind === "folder") {
      return (
        <TreeItem key={node.key} value={node.key}>
          <TreeItemLabel className="py-1 text-[12.5px] font-medium text-text-secondary hover:bg-sidebar-hover hover:text-sidebar-foreground">
            <TreeItemIndicator>
              <ChevronRight size={13} aria-hidden />
            </TreeItemIndicator>
            <Folder
              size={13.5}
              className="shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate" title={node.path}>
              {node.name}
            </span>
          </TreeItemLabel>
          <TreeGroup>{node.children.map(renderTreeNode)}</TreeGroup>
        </TreeItem>
      );
    }

    const page = node.page;
    const isActive =
      activeKbView === "wiki" &&
      Boolean(matchedActiveWikiPath) &&
      page.path === matchedActiveWikiPath;
    const Icon =
      isGuidePath(page.path) ||
      ["orientation-guide", "overview"].includes(page.type.toLowerCase())
        ? BookOpen
        : FileText;
    const href = R.buildAppUrl({
      section: "kb",
      wsId,
      kbId: kb.id,
      kbView: "wiki",
      page: page.path,
    });

    return (
      <TreeItem key={node.key} value={page.path}>
        <TreeItemLabel
          aria-current={isActive ? "page" : undefined}
          className={cn(
            mobile ? "min-h-9 py-1.5" : "py-1",
            "text-[12.5px] font-normal text-text-secondary no-underline hover:bg-sidebar-hover hover:text-sidebar-foreground data-current:bg-surface data-current:font-medium data-current:text-foreground data-current:shadow-[var(--shadow-pill)]",
          )}
          render={<a href={href} />}
        >
          <Icon
            size={13.5}
            className={cn(
              "shrink-0",
              isActive ? "text-sidebar-accent" : "text-muted-foreground",
            )}
            aria-hidden
          />
          <span className="min-w-0 flex-1 truncate" title={page.title}>
            {page.title}
          </span>
          {page.status === "deprecated" ? (
            <span className="shrink-0 rounded-[5px] border border-err-border bg-err-bg px-1 py-px text-[10.5px] font-medium text-err">
              已废弃
            </span>
          ) : page.isStale || page.status === "draft" ? (
            <span
              className="size-1.5 shrink-0 rounded-full bg-warn-dot"
              title={page.isStale ? "内容可能已过期" : "草稿"}
              aria-hidden
            />
          ) : page.trustTier === "human-reviewed" ? (
            <span
              className="size-1.5 shrink-0 rounded-full bg-ok-dot"
              title="人工核验"
              aria-hidden
            />
          ) : null}
        </TreeItemLabel>
      </TreeItem>
    );
  };

  const renderRetryNotice = (
    target: "pages" | "scenarios",
    hasCached: boolean,
  ) => {
    const query = target === "pages" ? pagesQuery : scenariosQuery;
    if (
      !query.isError ||
      anyDenied ||
      (target === "pages" ? pagesBlocked : scenariosBlocked)
    ) {
      return null;
    }
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-2 rounded-[7px] border border-warn-border bg-warn-bg px-2 py-1.5 text-[11.5px] text-warn"
      >
        <span className="min-w-0 truncate">
          {target === "pages" ? "文档目录" : "业务场景"}
          {hasCached ? "刷新失败" : "加载失败"}
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="h-6 shrink-0 bg-surface px-2 text-[11px]"
          onClick={() => void query.refetch()}
        >
          重试
        </Button>
      </div>
    );
  };

  const renderKnowledgeDirectory = (inPopover: boolean) => {
    const loadingPages =
      queriesEnabled &&
      !pagesBlocked &&
      pagesQuery.isPending &&
      !pagesQuery.data;
    const loadingScenarios =
      queriesEnabled &&
      !scenariosBlocked &&
      scenariosQuery.isPending &&
      !scenariosQuery.data;
    const scenarioIndexActive = activeKbView === "scenarios" && !activePage;
    const wikiIndexActive = activeKbView === "wiki" && !activePage;

    return (
      <div className="flex flex-col gap-3">
        <InputGroup className={cn("bg-surface", mobile ? "h-9" : "h-8")}>
          <Search
            size={13}
            className="shrink-0 text-muted-foreground"
            aria-hidden
          />
          <Input
            enterKeyHint="search"
            aria-label="筛选文档或业务场景"
            value={filter}
            onValueChange={setFilter}
            placeholder="筛选文档或业务场景…"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape" && filter) {
                event.preventDefault();
                event.stopPropagation();
                setFilter("");
                return;
              }
              if (event.key === "Enter" && term) {
                const firstScenario = groupedScenarios.groups.find(
                  (g) => g.items.length > 0,
                )?.items[0];
                if (firstScenario) {
                  event.preventDefault();
                  openScenario(firstScenario.path);
                  return;
                }
                const firstPage = orderedPages[0];
                if (firstPage) {
                  event.preventDefault();
                  openWiki(firstPage.path);
                }
              }
            }}
          />
          {filter && (
            <InputClear aria-label="清空筛选">
              <X size={12} aria-hidden />
            </InputClear>
          )}
        </InputGroup>

        <section aria-label="业务场景目录" className="flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              aria-current={scenarioIndexActive ? "page" : undefined}
              className={cn(
                "h-7 min-w-0 flex-1 justify-between rounded-[7px] px-2 text-[11.5px] font-semibold text-sidebar-muted no-underline active:scale-100 motion-reduce:active:scale-100 hover:bg-sidebar-hover hover:text-sidebar-foreground",
                scenarioIndexActive && ACTIVE_PILL,
              )}
              render={
                <a
                  href={R.buildAppUrl({
                    section: "kb",
                    wsId,
                    kbId: kb.id,
                    kbView: "scenarios",
                  })}
                  onClick={(event) => {
                    if (!isPlainLeftClick(event)) return;
                    event.preventDefault();
                    openScenario();
                  }}
                />
              }
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Route size={13} className="shrink-0" aria-hidden />
                <span className="truncate">业务场景</span>
              </span>
              <span className="shrink-0 tabular-nums text-[11px] font-medium text-muted-foreground">
                {groupedScenarios.totalCount}
              </span>
            </Button>
            {onToggleScenarioReview && (reviewCount > 0 || scenarioReview) && (
              <Button
                type="button"
                variant={scenarioReview ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={Boolean(scenarioReview)}
                onClick={() => onToggleScenarioReview(!scenarioReview)}
                className={cn(
                  "h-7 shrink-0 rounded-[7px] px-1.5 text-[11px] font-medium tabular-nums active:scale-100 motion-reduce:active:scale-100",
                  scenarioReview
                    ? "border-warn-border bg-warn-bg text-warn hover:bg-warn-bg"
                    : "text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-foreground",
                )}
              >
                需复核 {reviewCount}
              </Button>
            )}
          </div>

          {renderRetryNotice("scenarios", Boolean(scenariosQuery.data))}

          {loadingScenarios ? (
            <div className="flex flex-col gap-1.5 px-2 py-1">
              <Skeleton className="h-5 w-4/5" />
              <Skeleton className="h-5 w-3/5" />
            </div>
          ) : scenariosBlocked ? (
            <p className="m-0 px-2 py-1 text-[12px] text-muted-foreground">
              无法加载业务场景
            </p>
          ) : scenariosQuery.isError &&
            !scenariosQuery.data ? null : groupedScenarios.groups.length ===
            0 ? (
            <p className="m-0 px-2 py-1 text-[12px] text-muted-foreground">
              {scenarioTerm
                ? "未匹配到业务场景"
                : scenarioReview
                  ? "暂无待复核场景"
                  : "暂无业务场景"}
            </p>
          ) : (
            <div className="flex flex-col gap-0.5">
              {groupedScenarios.groups.map((group, index) => {
                const expanded = isDomainExpanded(group.domainPath, index);
                const domainActive =
                  activeKbView === "scenarios" &&
                  activePage === group.domainPath;
                const domainHref = R.buildAppUrl({
                  section: "kb",
                  wsId,
                  kbId: kb.id,
                  kbView: "scenarios",
                  page: group.domainPath,
                });
                return (
                  <div key={group.domainPath} className="flex flex-col gap-0.5">
                    <div
                      className={cn(
                        "flex items-center gap-0.5 rounded-[7px] px-1 transition-[background-color,color] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover",
                        domainActive && ACTIVE_PILL,
                      )}
                    >
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "收起" : "展开"}业务域 ${group.title}`}
                        onClick={() => toggleDomain(group.domainPath, expanded)}
                        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[5px] text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]"
                      >
                        <ChevronRight
                          size={12.5}
                          aria-hidden
                          className={cn(
                            "transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                            expanded && "rotate-90",
                          )}
                        />
                      </button>
                      {group.hasDomainDoc ? (
                        <a
                          href={domainHref}
                          aria-current={domainActive ? "page" : undefined}
                          onClick={(event) => {
                            if (!isPlainLeftClick(event)) return;
                            event.preventDefault();
                            openScenario(group.domainPath);
                          }}
                          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[6px] py-1 pr-1.5 text-[12.5px] font-medium text-text-secondary no-underline outline-none hover:text-sidebar-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]"
                        >
                          <Folder
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span
                            className="min-w-0 flex-1 truncate"
                            title={group.title}
                          >
                            {group.title}
                          </span>
                          <span className="shrink-0 tabular-nums text-[11px] font-normal text-muted-foreground">
                            {group.state === "draft"
                              ? "草稿"
                              : group.items.length}
                          </span>
                        </a>
                      ) : (
                        <span className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1.5 text-[12.5px] font-medium text-text-secondary">
                          <Folder
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden
                          />
                          <span
                            className="min-w-0 flex-1 truncate"
                            title={group.title}
                          >
                            {group.title}
                          </span>
                          <span className="shrink-0 tabular-nums text-[11px] font-normal text-muted-foreground">
                            {group.items.length}
                          </span>
                        </span>
                      )}
                    </div>
                    {expanded && group.items.length > 0 && (
                      <div className="ml-3.5 flex flex-col gap-0.5 border-l border-sidebar-border pl-2">
                        {group.items.map((item) => {
                          const itemActive =
                            activeKbView === "scenarios" &&
                            activePage === item.path;
                          const dot = SCENARIO_DOT[item.state];
                          return (
                            <a
                              key={item.path}
                              href={R.buildAppUrl({
                                section: "kb",
                                wsId,
                                kbId: kb.id,
                                kbView: "scenarios",
                                page: item.path,
                              })}
                              aria-current={itemActive ? "page" : undefined}
                              onClick={(event) => {
                                if (!isPlainLeftClick(event)) return;
                                event.preventDefault();
                                openScenario(item.path);
                              }}
                              className={cn(
                                "flex min-w-0 items-center gap-1.5 rounded-[7px] px-2 text-[12.5px] text-text-secondary no-underline outline-none transition-[background-color,color,box-shadow] duration-[160ms] ease-[var(--ease-out)] hover:bg-sidebar-hover hover:text-sidebar-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
                                mobile ? "min-h-9 py-1.5" : "py-1",
                                itemActive && ACTIVE_PILL,
                              )}
                            >
                              <span
                                className={cn(
                                  "size-1.5 shrink-0 rounded-full",
                                  dot.cls,
                                )}
                                title={dot.title}
                                aria-hidden
                              />
                              <span
                                className="min-w-0 flex-1 truncate"
                                title={item.title}
                              >
                                {item.title}
                              </span>
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {groupedScenarios.invalid.length > 0 && (
            <div className="mt-1 flex flex-col gap-1 px-1">
              {groupedScenarios.invalid.map((path) => (
                <a
                  key={path}
                  href={R.buildAppUrl({
                    section: "kb",
                    wsId,
                    kbId: kb.id,
                    kbView: "wiki",
                    page: path,
                  })}
                  onClick={(event) => {
                    if (!isPlainLeftClick(event)) return;
                    event.preventDefault();
                    openWiki(path);
                  }}
                  className="flex items-start gap-1.5 rounded-[7px] border border-warn-border bg-warn-bg px-2 py-1.5 text-[11.5px] text-warn no-underline outline-none hover:bg-warn-bg/80 focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]"
                >
                  <AlertTriangle
                    size={12.5}
                    className="mt-0.5 shrink-0"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate" title={path}>
                    格式有误：{path.split("/").pop() ?? path}
                  </span>
                </a>
              ))}
            </div>
          )}
        </section>

        <section aria-label="OKF 文档目录" className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="xs"
            aria-current={wikiIndexActive ? "page" : undefined}
            className={cn(
              "h-7 w-full justify-between rounded-[7px] px-2 text-[11.5px] font-semibold text-sidebar-muted no-underline active:scale-100 motion-reduce:active:scale-100 hover:bg-sidebar-hover hover:text-sidebar-foreground",
              wikiIndexActive && ACTIVE_PILL,
            )}
            render={
              <a
                href={R.buildAppUrl({
                  section: "kb",
                  wsId,
                  kbId: kb.id,
                  kbView: "wiki",
                })}
                onClick={(event) => {
                  if (!isPlainLeftClick(event)) return;
                  event.preventDefault();
                  openView("wiki");
                }}
              />
            }
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <BookOpen size={13} className="shrink-0" aria-hidden />
              <span className="truncate">OKF 文档</span>
            </span>
            <span className="shrink-0 tabular-nums text-[11px] font-medium text-muted-foreground">
              {orderedPages.length}
            </span>
          </Button>

          {renderRetryNotice("pages", Boolean(pagesQuery.data))}

          {loadingPages ? (
            <div className="flex flex-col gap-1.5 px-2 py-1">
              <Skeleton className="h-5 w-11/12" />
              <Skeleton className="h-5 w-4/5" />
              <Skeleton className="h-5 w-3/4" />
            </div>
          ) : pagesBlocked ? (
            <p className="m-0 px-2 py-1 text-[12px] text-muted-foreground">
              无法加载文档目录
            </p>
          ) : pagesQuery.isError &&
            !pagesQuery.data ? null : orderedPages.length === 0 ? (
            <p className="m-0 px-2 py-1 text-[12px] text-muted-foreground">
              {term ? "未匹配到相关文档" : "当前知识库尚无文档"}
            </p>
          ) : (
            <Tree
              aria-label="OKF 文档目录树"
              mode="none"
              current={matchedActiveWikiPath || null}
              expanded={expandedDirs}
              onExpandedChange={(next) => {
                if (term) return;
                setDirState({
                  kbId: kb.id,
                  activeKey: matchedActiveWikiPath,
                  expanded: next,
                });
              }}
              onAction={(value, { event }) => {
                if (value.startsWith("dir:")) return;
                if (
                  event instanceof globalThis.MouseEvent &&
                  (event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey)
                ) {
                  return;
                }
                event?.preventDefault();
                openWiki(value);
              }}
            >
              {displayTree.map(renderTreeNode)}
            </Tree>
          )}
        </section>

        {!inPopover && (
          <div className="flex flex-col gap-0.5 pt-1">
            {SHORTCUTS.map(({ key, label, Icon }) => {
              const active = activeKbView === key;
              return (
                <Button
                  key={key}
                  variant="ghost"
                  size="sm"
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    FULL_ROW_BASE,
                    mobile ? "h-9" : "h-8",
                    "no-underline",
                    active && ACTIVE_PILL,
                  )}
                  render={
                    <a
                      href={R.buildAppUrl({
                        section: "kb",
                        wsId,
                        kbId: kb.id,
                        kbView: key,
                      })}
                      onClick={(event) => {
                        if (!isPlainLeftClick(event)) return;
                        event.preventDefault();
                        openView(key);
                      }}
                    />
                  }
                >
                  <Icon
                    size={14}
                    className={cn(
                      "shrink-0",
                      active ? "text-sidebar-accent" : "text-muted-foreground",
                    )}
                    aria-hidden
                  />
                  <span className="truncate">{label}</span>
                </Button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const hasGovernance = governanceItems.length + verificationItems.length > 0;
  const hasSources = sourcesItems.length > 0;

  if (collapsed) {
    return (
      <div className="flex w-full shrink-0 flex-col items-center gap-1 px-2 py-1">
        {canBrowseKnowledge && (
          <>
            <Popover open={libraryOpen} onOpenChange={setLibraryOpen}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <PopoverTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="知识目录"
                          className={cn(
                            RAIL_ICON_BTN,
                            (activeKbView === "wiki" ||
                              activeKbView === "scenarios" ||
                              activeKbView === "faq") &&
                              ACTIVE_PILL,
                          )}
                        >
                          <BookOpen
                            size={16}
                            className={
                              activeKbView === "wiki" ||
                              activeKbView === "scenarios" ||
                              activeKbView === "faq"
                                ? "text-sidebar-accent"
                                : undefined
                            }
                            aria-hidden
                          />
                        </Button>
                      }
                    />
                  }
                />
                <TooltipContent side="right">知识目录</TooltipContent>
              </Tooltip>
              <PopoverContent
                side="right"
                align="start"
                className="flex max-h-[75dvh] w-[288px] flex-col gap-2 overflow-hidden p-2.5"
              >
                <div className="flex items-center justify-between px-1">
                  <PopoverTitle className="text-[12.5px]">
                    知识目录
                  </PopoverTitle>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-6 gap-1 px-1.5 text-[11.5px] no-underline"
                    render={
                      <a
                        href={R.buildAppUrl({
                          section: "kb",
                          wsId,
                          kbId: kb.id,
                          kbView: "faq",
                        })}
                        onClick={(event) => {
                          if (!isPlainLeftClick(event)) return;
                          event.preventDefault();
                          openView("faq");
                        }}
                      />
                    }
                  >
                    <Sparkles size={11.5} aria-hidden />
                    标准问答
                  </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5">
                  {renderKnowledgeDirectory(true)}
                </div>
              </PopoverContent>
            </Popover>

            {SHORTCUTS.filter((item) => item.key !== "faq").map(
              ({ key, label, Icon }) => {
                const active = activeKbView === key;
                return (
                  <Tooltip key={key}>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={label}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            RAIL_ICON_BTN,
                            "no-underline",
                            active && ACTIVE_PILL,
                          )}
                          render={
                            <a
                              href={R.buildAppUrl({
                                section: "kb",
                                wsId,
                                kbId: kb.id,
                                kbView: key,
                              })}
                              onClick={(event) => {
                                if (!isPlainLeftClick(event)) return;
                                event.preventDefault();
                                openView(key);
                              }}
                            />
                          }
                        >
                          <Icon
                            size={16}
                            className={
                              active ? "text-sidebar-accent" : undefined
                            }
                            aria-hidden
                          />
                        </Button>
                      }
                    />
                    <TooltipContent side="right">{label}</TooltipContent>
                  </Tooltip>
                );
              },
            )}
          </>
        )}

        {(hasGovernance || hasSources) && (
          <div className="my-1 h-px w-6 bg-sidebar-border" aria-hidden />
        )}

        {hasGovernance && (
          <Popover open={govPopoverOpen} onOpenChange={setGovPopoverOpen}>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="可信治理"
                        className={cn(RAIL_ICON_BTN, govActive && ACTIVE_PILL)}
                      >
                        <ShieldCheck
                          size={16}
                          className={
                            govActive ? "text-sidebar-accent" : undefined
                          }
                          aria-hidden
                        />
                        {governancePending > 0 && (
                          <span
                            className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warn-dot"
                            aria-hidden
                          />
                        )}
                      </Button>
                    }
                  />
                }
              />
              <TooltipContent side="right">
                {governancePending > 0
                  ? `可信治理（${governancePending} 待处理）`
                  : "可信治理"}
              </TooltipContent>
            </Tooltip>
            <PopoverContent
              side="right"
              align="start"
              className="flex w-[240px] flex-col gap-1 p-2"
            >
              <PopoverTitle className="px-2 py-1 text-[12px] text-sidebar-muted">
                可信治理
              </PopoverTitle>
              {governanceItems.map(renderOpButton)}
              {verificationItems.length > 0 && (
                <nav
                  aria-label="评测与验证"
                  className="mt-1 flex flex-col gap-0.5 border-t border-border-subtle pt-1"
                >
                  {verificationItems.map(renderOpButton)}
                </nav>
              )}
            </PopoverContent>
          </Popover>
        )}

        {hasSources && (
          <Popover
            open={sourcesPopoverOpen}
            onOpenChange={setSourcesPopoverOpen}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="来源与接入"
                        className={cn(
                          RAIL_ICON_BTN,
                          sourcesActive && ACTIVE_PILL,
                        )}
                      >
                        {sourcesBusy ? (
                          <Spinner
                            className="size-4 text-sidebar-accent"
                            aria-label="正在同步或编译"
                          />
                        ) : (
                          <Upload
                            size={16}
                            className={
                              sourcesActive ? "text-sidebar-accent" : undefined
                            }
                            aria-hidden
                          />
                        )}
                      </Button>
                    }
                  />
                }
              />
              <TooltipContent side="right">来源与接入</TooltipContent>
            </Tooltip>
            <PopoverContent
              side="right"
              align="start"
              className="flex w-[240px] flex-col gap-1 p-2"
            >
              <PopoverTitle className="px-2 py-1 text-[12px] text-sidebar-muted">
                来源与接入
              </PopoverTitle>
              {sourcesItems.map(renderOpButton)}
            </PopoverContent>
          </Popover>
        )}
      </div>
    );
  }

  const opsContent = (hasGovernance || hasSources) && (
    <>
      {hasGovernance && (
        <div className="flex flex-col gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={govOpen}
            onClick={() =>
              setGovDisclosure({
                kbId: kb.id,
                routeKey,
                open: !govOpen,
              })
            }
            className={cn(
              FULL_ROW_BASE,
              mobile ? "h-9" : "h-8",
              "font-medium text-sidebar-muted",
              govOpen &&
                "sticky top-0 z-[1] bg-sidebar/95 backdrop-blur-xs hover:bg-[color-mix(in_srgb,var(--sidebar)_95.5%,var(--foreground))]",
            )}
          >
            <ChevronRight
              size={13}
              aria-hidden
              className={cn(
                "shrink-0 transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                govOpen && "rotate-90",
              )}
            />
            <span className="min-w-0 flex-1 truncate">可信治理</span>
            {governancePending > 0 && (
              <Badge variant="warning" className="h-[18px] px-1.5 text-[11px]">
                {governancePending}
              </Badge>
            )}
          </Button>
          {govOpen && (
            <div className="ml-2 flex flex-col gap-0.5 border-l border-sidebar-border pl-2">
              {governanceItems.map(renderOpButton)}
              {verificationItems.length > 0 && (
                <nav
                  aria-label="评测与验证"
                  className="flex flex-col gap-0.5 pt-0.5"
                >
                  {verificationItems.map(renderOpButton)}
                </nav>
              )}
            </div>
          )}
        </div>
      )}

      {hasSources && (
        <div className="flex flex-col gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={sourcesOpen}
            onClick={() =>
              setSourcesDisclosure({
                kbId: kb.id,
                routeKey,
                open: !sourcesOpen,
              })
            }
            className={cn(
              FULL_ROW_BASE,
              mobile ? "h-9" : "h-8",
              "font-medium text-sidebar-muted",
              sourcesOpen &&
                "sticky top-0 z-[1] bg-sidebar/95 backdrop-blur-xs hover:bg-[color-mix(in_srgb,var(--sidebar)_95.5%,var(--foreground))]",
            )}
          >
            <ChevronRight
              size={13}
              aria-hidden
              className={cn(
                "shrink-0 transition-transform duration-[160ms] ease-[var(--ease-out)] motion-reduce:transition-none",
                sourcesOpen && "rotate-90",
              )}
            />
            <span className="min-w-0 flex-1 truncate">来源与接入</span>
            {sourcesBusy && (
              <Spinner
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-label="正在同步或编译"
              />
            )}
          </Button>
          {sourcesOpen && (
            <div className="ml-2 flex flex-col gap-0.5 border-l border-sidebar-border pl-2">
              {sourcesItems.map(renderOpButton)}
            </div>
          )}
        </div>
      )}
    </>
  );

  if (mobile) {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-2.5 py-2">
        {canBrowseKnowledge && renderKnowledgeDirectory(false)}

        {opsContent && (
          <div
            ref={opsContainerRef}
            className={cn(
              "flex flex-col gap-1",
              canBrowseKnowledge && "border-t border-sidebar-border pt-2.5",
            )}
          >
            {opsContent}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {canBrowseKnowledge && (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 py-2">
          {renderKnowledgeDirectory(false)}
        </div>
      )}

      {opsContent && (
        <div
          ref={opsContainerRef}
          className={cn(
            "flex flex-col gap-1 overflow-y-auto overscroll-contain px-2.5 pb-1.5",
            canBrowseKnowledge
              ? "max-h-[50%] shrink-0 border-t border-sidebar-border pt-2"
              : "min-h-0 flex-1 py-2",
          )}
        >
          {opsContent}
        </div>
      )}
    </div>
  );
}
