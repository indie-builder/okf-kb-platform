import { useQuery, useQueryClient } from "@tanstack/react-query";
import { publicationState, DOMAIN_TAG } from "@okf-kb/shared";
import { KnowledgeModeBar } from "@/components/KnowledgeModeBar";
import { KnowledgeRequestButton } from "@/components/KnowledgeRequestButton";
import {
  isTerminalAccessError,
  kbClaimIssuesQuery,
  kbPageLinksQuery,
  kbPagesQuery,
  kbSourcesQuery,
  pageContentQuery,
  pageDiffQuery,
  pageHistoryQuery,
  purgeKbCache,
  purgeQueryData,
  qk,
  recoverKbCache,
} from "@/lib/queries";
import { useShell } from "@/lib/shell-context";
import * as I from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import {
  PageHeader,
  PageLoading,
  PageShell,
  PageState,
} from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Dlg from "@/components/ui/dialog";
import * as Menu from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import * as Inp from "@/components/ui/input";
import * as Resiz from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import * as Sht from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tab from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import * as Tip from "@/components/ui/tooltip";
import * as Tr from "@/components/ui/tree";
import { WikiHistoryDrawer } from "@/components/WikiHistoryDrawer";
import { useAuth, usePermissions } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import type * as T from "@/types";
import * as md from "@/utils/markdown";
import { readPageCommand } from "@/utils/cli";

interface WikiViewProps {
  config: T.ApiConfig;
  kb: T.KnowledgeBase;
  requestedPath?: string;
  requestedSection?: string;
  openProvenance?: boolean;
  immersive?: boolean;
  onToggleImmersive?: () => void;
  onPathChange?: (path: string, title?: string) => void;
  onPagesChanged: () => Promise<void>;
  onSearchFullText?: (query: string) => void;
  onAddContent: (
    view: "exchange" | "sources" | "sync" | "requests" | "scenarios",
    target?: string,
  ) => void;
  kbAccessDenied?: boolean;
  onKbAccessDenied?: () => void;
  onRetryKbAccess?: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

interface TreeFolder {
  name: string;
  fullPath: string;
  folders: TreeFolder[];
  pages: T.OkfPageSummary[];
}

type IconComp = typeof I.Plus;

const patch = <S extends object>(s: S, p: Partial<S>): S => ({ ...s, ...p });
const norm = md.normalizeWikiPath;
const ensureMd = (p: string) => (p.endsWith(".md") ? p : `${p}.md`);
const isBundleFile = (path: string) =>
  md.isRawPath(path) ||
  /(^|\/)(?:index|log|instructions)\.md$|^(?:purpose|gemini)\.md$/i.test(path);
const errMsg = (e: unknown, fb: string) =>
  e instanceof Error ? e.message : fb;
const isAccessDeniedError = (error: unknown) =>
  error instanceof api.ApiClientError &&
  (error.status === 401 || error.status === 403);

const isGuide = (path: string) =>
  path === "wiki/quickstart.md" ||
  path === "quickstart.md" ||
  path === "index.md";
const EMPTY_TOC: md.MarkdownTocItem[] = [];
const EMPTY_PAGES: T.OkfPageSummary[] = [];
const EMPTY_SOURCES: T.DataSource[] = [];
const EMPTY_ISSUES: T.GroundingIssue[] = [];
const EMPTY_REVISIONS: T.PageRevision[] = [];
const STATUS_MAP: Record<string, string> = {
  draft: "草稿",
  deprecated: "已废弃",
  stable: "正式版",
};
const TRUST_META: Record<
  T.OkfTrustTier,
  [string, "success" | "accent" | "secondary"]
> = {
  "human-reviewed": ["人工核验", "success"],
  "machine-confirmed": ["机器确认", "accent"],
  unverified: ["未核验", "secondary"],
};

const C = {
  toc: "h-auto w-full justify-start rounded-[6px] border border-transparent px-2 py-1.5 text-left text-[12px] leading-snug font-normal whitespace-normal text-text-secondary hover:bg-surface-hover/70 hover:text-foreground",
  tocOn:
    "border-accent-border bg-accent font-medium text-accent-foreground hover:bg-accent hover:text-accent-foreground",
  rel: "h-auto w-full justify-start rounded-[6px] px-2 py-1 text-left text-[12px] font-normal text-text-secondary hover:bg-surface-hover/70 hover:text-accent-foreground",
  ver: "h-6 px-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-foreground",
  nav: "h-auto flex-col gap-1 rounded-[10px] border-border bg-surface px-4 py-3 hover:border-accent-border hover:bg-surface-subtle",
  xBtn: "inline-flex size-7 cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground hover:bg-surface-hover hover:text-foreground",
  row: "flex items-center gap-2 py-2 text-[12px]",
  rowC: "w-full cursor-pointer text-left text-accent-foreground transition-colors hover:opacity-80",
  chip: "inline-flex max-w-full items-center gap-1 rounded-[6px] border border-border bg-surface px-1.5 py-0.5 text-xs",
  chipC:
    "cursor-pointer text-accent-foreground transition-colors hover:border-accent-border hover:bg-accent",
  fullS:
    "h-auto w-full justify-between gap-1.5 rounded-[6px] px-2.5 py-2 text-left text-[12px] font-medium text-accent-foreground hover:bg-accent",
  mLnk: "cursor-pointer bg-transparent p-0 text-[12px] text-muted-foreground transition-colors hover:text-accent-foreground",
  dLnk: "inline-flex cursor-pointer items-center gap-1 bg-transparent p-0 text-[12px] font-medium text-warn hover:underline",
};

const INIT_S = {
  inspector: true,
  mobileTree: false,
  mobileInspector: false,
  tab: "outline" as "outline" | "provenance",
  filter: "",
  expandedDirs: [] as string[],
  pathKbId: "",
  path: "",
  scrollTarget: undefined as string | undefined,
  spy: undefined as string | undefined,
  verifying: false,
  chunk: null as {
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null,
};

const INIT_D = {
  vOpen: false,
  vExpectedVersionHash: undefined as string | undefined,
  vAfter: "",
  vPublish: false,
  vConflict: false,
  vError: "",
  vHumanId: "",
  vNote: "",
  vCommitMsg: "",
  hOpen: false,
};

function buildPageTree(pages: T.OkfPageSummary[]): TreeFolder {
  const root: TreeFolder = { name: "", fullPath: "", folders: [], pages: [] };
  const map = new Map([["", root]]);
  const ensure = (dir: string): TreeFolder => {
    const hit = map.get(dir);
    if (hit) return hit;
    const parts = dir.split("/");
    const node: TreeFolder = {
      name: parts[parts.length - 1],
      fullPath: dir,
      folders: [],
      pages: [],
    };
    ensure(parts.slice(0, -1).join("/")).folders.push(node);
    map.set(dir, node);
    return node;
  };
  for (const p of pages) {
    const c = norm(p.path);
    const i = c.lastIndexOf("/");
    ensure(i === -1 ? "" : c.slice(0, i)).pages.push(p);
  }
  const sort = (n: TreeFolder) => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name));
    n.pages.sort((a, b) => {
      const r = (x: T.OkfPageSummary) => (isGuide(x.path) ? 0 : 1);
      return r(a) - r(b) || a.path.localeCompare(b.path);
    });
    n.folders.forEach(sort);
  };
  sort(root);
  return root;
}

const collectDirs = (f: TreeFolder): string[] =>
  f.folders.flatMap((s) => [`dir:${s.fullPath}`, ...collectDirs(s)]);
const flattenTree = (f: TreeFolder): T.OkfPageSummary[] => [
  ...f.pages,
  ...f.folders.flatMap(flattenTree),
];
const normText = (v: string) =>
  v
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

function isDescDupInBody(markdown: string, title: string, desc?: string) {
  const d = normText(desc ?? "");
  if (!d) return false;
  let s = md.stripFrontmatter(markdown).replace(/^\n+/, "");
  const h1 = /^#\s+([^\n]+)\n*/.exec(s);
  if (h1 && normText(h1[1]) === normText(title))
    s = s.slice(h1[0].length).replace(/^\n+/, "");
  const hit = (txt: string) => {
    const m = /^([^\n#>`*|-][^\n]*(?:\n[^\n#>`*|-][^\n]*)*)/.exec(txt);
    const p = m ? normText(m[1]) : "";
    return Boolean(
      p &&
      (p === d ||
        (d.length >= 12 &&
          p.length >= 12 &&
          (p.startsWith(d) || d.startsWith(p)))),
    );
  };
  if (hit(s)) return true;
  const h2 = /^#{2,3}\s+[^\n]+\n+/.exec(s);
  return h2 ? hit(s.slice(h2[0].length).replace(/^\n+/, "")) : false;
}

function normalizeClaims(
  raw: T.PageClaims | T.InspectedClaim[] | undefined,
  issues: T.GroundingIssue[],
  pagePath: string,
) {
  if (!raw) return [];
  const target = norm(pagePath);
  const byId = new Map(
    issues.filter((i) => norm(i.page) === target).map((i) => [i.claimId, i]),
  );
  if (Array.isArray(raw)) {
    return raw.map((c) => ({
      id: c.id,
      statement: c.statement,
      evidence: c.evidence,
      issue:
        byId.get(c.id) ??
        (c.issue ? { page: target, claimId: c.id, ...c.issue } : undefined),
    }));
  }
  return (raw.claims ?? []).map((c: T.Claim) => ({
    id: c.id,
    statement: c.statement,
    evidence: c.evidence.map((ev) => ev.resource),
    issue: byId.get(c.id),
  }));
}

function IconBtn(p: {
  icon?: IconComp;
  sz?: number;
  label?: ReactNode;
  v?: "ghost" | "outline" | "secondary";
  s?: "xs" | "sm" | "icon-sm";
  cls?: string;
  aria?: string;
  dis?: boolean;
  onClick?: () => void;
}) {
  const Ic = p.icon;
  return (
    <Button
      variant={p.v}
      size={p.s ?? "xs"}
      className={p.cls}
      aria-label={p.aria}
      disabled={p.dis}
      onClick={p.onClick}
    >
      {Ic && <Ic size={p.sz ?? 12} aria-hidden />}
      {p.label}
    </Button>
  );
}

function SourceRef(p: {
  resource: string;
  label?: string;
  sourceMap: Map<string, md.SourceDisplayInfo>;
  onOpen: (r: string) => void;
  row?: boolean;
}) {
  const r = md.resolveSourceReference(p.resource, p.sourceMap, p.label);
  const click = Boolean(r.sourceId) || /^doc:\/\/src_/i.test(p.resource);
  const body = (
    <>
      <I.FileText
        size={p.row ? 12 : 10.5}
        className={cn(
          "shrink-0",
          click ? "text-accent-foreground" : "text-muted-foreground",
        )}
        aria-hidden
      />
      <span
        title={p.row ? r.name : undefined}
        className={cn(
          "truncate font-medium",
          p.row && "min-w-0 flex-1",
          !click && "text-foreground",
        )}
      >
        {r.name}
      </span>
      {r.detail && (
        <span className="shrink-0 text-xs text-muted-foreground">
          {p.row ? r.detail : `· ${r.detail}`}
        </span>
      )}
    </>
  );
  const cls = p.row
    ? cn(C.row, click ? C.rowC : "text-text-secondary")
    : cn(C.chip, click ? C.chipC : "text-text-secondary");
  return click ? (
    <button
      type="button"
      onClick={() => p.onOpen(p.resource)}
      title={
        p.row
          ? undefined
          : `查看原文：${r.name}${r.detail ? ` (${r.detail})` : ""}`
      }
      className={cls}
    >
      {body}
    </button>
  ) : (
    <span className={cls}>{body}</span>
  );
}

function ToggleTip(p: {
  active: boolean;
  onClick: () => void;
  label: string;
  tip: string;
  Icon: IconComp;
}) {
  return (
    <Tip.Tooltip>
      <Tip.TooltipTrigger
        render={
          <Button
            variant={p.active ? "secondary" : "ghost"}
            size="icon-sm"
            onClick={p.onClick}
            aria-pressed={p.active}
            aria-label={p.label}
          >
            <p.Icon size={14} aria-hidden />
          </Button>
        }
      />
      <Tip.TooltipContent>{p.tip}</Tip.TooltipContent>
    </Tip.Tooltip>
  );
}

function MobileSheet(p: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  side: "left" | "right";
  cls: string;
  title: string;
  desc: string;
  children: ReactNode;
}) {
  return (
    <Sht.Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <Sht.SheetContent side={p.side} showCloseButton={false} className={p.cls}>
        <Sht.SheetHeader className="sr-only">
          <Sht.SheetTitle>{p.title}</Sht.SheetTitle>
          <Sht.SheetDescription>{p.desc}</Sht.SheetDescription>
        </Sht.SheetHeader>
        {p.children}
      </Sht.SheetContent>
    </Sht.Sheet>
  );
}

export function WikiView({
  config,
  kb,
  requestedPath,
  requestedSection,
  openProvenance = false,
  immersive = false,
  onToggleImmersive,
  onPathChange,
  onPagesChanged,
  onSearchFullText,
  onAddContent,
  kbAccessDenied = false,
  onKbAccessDenied,
  onRetryKbAccess,
  onNotify,
}: WikiViewProps) {
  const { user } = useAuth();
  const { hasPermission } = usePermissions(kb.workspaceId);
  const {
    askDrawerOpen,
    kbTreeCollapsed,
    setKbTreeCollapsed,
    openAskDrawer,
    setAskPageContext,
  } = useShell();
  const queryClient = useQueryClient();
  const stageRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  const isDesktop = columns >= 2;
  const [s, set] = useReducer(patch<typeof INIT_S>, undefined, () => ({
    ...INIT_S,
    pathKbId: kb.id,
    path: requestedPath ?? "",
    scrollTarget: requestedSection,
    spy: requestedSection,
  }));
  const activePath = s.pathKbId === kb.id ? s.path : (requestedPath ?? "");
  const showDesktopTree = isDesktop && !kbTreeCollapsed;
  const inlineInspector =
    !askDrawerOpen && (columns === 3 || (isDesktop && kbTreeCollapsed));
  const [d, setD] = useReducer(patch<typeof INIT_D>, INIT_D);
  const [diffSelection, setDiffSelection] = useState({
    path: "",
    fromSha: "",
    toSha: "",
  });

  const readerRef = useRef<HTMLDivElement | null>(null);
  const reqPathRef = useRef(requestedPath);
  reqPathRef.current = requestedPath;
  const curPathRef = useRef(activePath);
  curPathRef.current = activePath;
  const onPathRef = useRef(onPathChange);
  onPathRef.current = onPathChange;
  const onKbAccessDeniedRef = useRef(onKbAccessDenied);
  onKbAccessDeniedRef.current = onKbAccessDenied;
  const kbScope = `${api.getApiConnectionScope(config)}:${kb.id}`;
  const [localDeniedScope, setLocalDeniedScope] = useState<string | null>(null);
  const handledDeniedAtRef = useRef<Map<string, number>>(new Map());
  const prevKbAccessDeniedRef = useRef(Boolean(kbAccessDenied));

  useEffect(() => {
    const prev = prevKbAccessDeniedRef.current;
    prevKbAccessDeniedRef.current = Boolean(kbAccessDenied);
    if (prev && !kbAccessDenied) {
      setLocalDeniedScope(null);
    }
  }, [kbAccessDenied]);

  const handleKbAccessDenied = useCallback(() => {
    setLocalDeniedScope(kbScope);
    set({ chunk: null });
    setD({ hOpen: false, vOpen: false });
    onKbAccessDeniedRef.current?.();
  }, [kbScope]);

  const runNotify = async (fn: () => Promise<void>, fb: string) => {
    try {
      await fn();
    } catch (e) {
      onNotify(errMsg(e, fb), "error");
    }
  };

  useLayoutEffect(() => {
    const root = stageRef.current;
    if (!root) return;
    const resize = () =>
      setColumns(
        root.clientWidth >= 1080 ? 3 : root.clientWidth >= 780 ? 2 : 1,
      );
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isDesktop) set({ mobileTree: false });
    if (inlineInspector) set({ mobileInspector: false });
  }, [isDesktop, inlineInspector]);

  const kbDenied = Boolean(kbAccessDenied) || localDeniedScope === kbScope;
  const pagesQuery = useQuery({
    ...kbPagesQuery(config, kb.id),
    enabled: !kbDenied,
  });
  const claimIssuesQuery = useQuery({
    ...kbClaimIssuesQuery(config, kb.id),
    enabled: !kbDenied,
  });
  const pageLinksQuery = useQuery({
    ...kbPageLinksQuery(config, kb.id),
    enabled: !kbDenied,
  });
  const sourcesQuery = useQuery({
    ...kbSourcesQuery(config, kb.id),
    enabled: !kbDenied,
  });

  const pagesDenied =
    !kbDenied &&
    !pagesQuery.isFetching &&
    pagesQuery.isError &&
    isAccessDeniedError(pagesQuery.error);
  const sourcesDenied =
    !kbDenied &&
    !sourcesQuery.isFetching &&
    sourcesQuery.isError &&
    isAccessDeniedError(sourcesQuery.error);
  const claimIssuesDenied =
    !kbDenied &&
    !claimIssuesQuery.isFetching &&
    claimIssuesQuery.isError &&
    isAccessDeniedError(claimIssuesQuery.error);
  const pageLinksDenied =
    !kbDenied &&
    !pageLinksQuery.isFetching &&
    pageLinksQuery.isError &&
    isAccessDeniedError(pageLinksQuery.error);
  const topLevelDenied =
    kbDenied ||
    pagesDenied ||
    sourcesDenied ||
    claimIssuesDenied ||
    pageLinksDenied;
  const pagesNotFound =
    !kbDenied &&
    pagesQuery.isError &&
    isTerminalAccessError(pagesQuery.error) &&
    !isAccessDeniedError(pagesQuery.error);
  const sourcesNotFound =
    !kbDenied &&
    sourcesQuery.isError &&
    isTerminalAccessError(sourcesQuery.error) &&
    !isAccessDeniedError(sourcesQuery.error);
  const claimIssuesNotFound =
    !kbDenied &&
    claimIssuesQuery.isError &&
    isTerminalAccessError(claimIssuesQuery.error) &&
    !isAccessDeniedError(claimIssuesQuery.error);
  const pageLinksNotFound =
    !kbDenied &&
    pageLinksQuery.isError &&
    isTerminalAccessError(pageLinksQuery.error) &&
    !isAccessDeniedError(pageLinksQuery.error);
  const pagesBlocked = topLevelDenied || pagesNotFound;
  const sourcesBlocked = topLevelDenied || sourcesNotFound;
  const claimIssuesBlocked = topLevelDenied || claimIssuesNotFound;
  const pageLinksBlocked = topLevelDenied || pageLinksNotFound;

  useEffect(() => {
    if (!kbAccessDenied) return;
    set({ chunk: null });
    setD({ hOpen: false, vOpen: false });
    purgeKbCache(queryClient, config, kb.id);
  }, [kbAccessDenied, queryClient, config, kb.id]);

  useEffect(() => {
    if (!pagesNotFound) return;
    purgeQueryData(queryClient, qk.kbPages(config, kb.id));
  }, [pagesNotFound, pagesQuery.errorUpdatedAt, queryClient, config, kb.id]);

  useEffect(() => {
    if (!sourcesNotFound) return;
    purgeQueryData(queryClient, qk.kbSources(config, kb.id));
  }, [
    sourcesNotFound,
    sourcesQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  useEffect(() => {
    if (!claimIssuesNotFound) return;
    purgeQueryData(queryClient, qk.kbClaimIssues(config, kb.id));
  }, [
    claimIssuesNotFound,
    claimIssuesQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  useEffect(() => {
    if (!pageLinksNotFound) return;
    purgeQueryData(queryClient, qk.kbPageLinks(config, kb.id));
  }, [
    pageLinksNotFound,
    pageLinksQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  const pagesData = pagesBlocked ? undefined : pagesQuery.data;
  const sourcesData = sourcesBlocked ? undefined : sourcesQuery.data;
  const claimIssuesData = claimIssuesBlocked
    ? undefined
    : claimIssuesQuery.data;
  const pageLinksData = pageLinksBlocked ? undefined : pageLinksQuery.data;
  const pages = pagesData ?? EMPTY_PAGES;
  const sources = sourcesData ?? EMPTY_SOURCES;
  const issues = claimIssuesData?.issues ?? EMPTY_ISSUES;
  const graphNodes = useMemo(
    () => new Map((pageLinksData?.nodes ?? []).map((n) => [n.id, n])),
    [pageLinksData],
  );
  const loadingPages =
    !topLevelDenied &&
    (pagesQuery.isPending || (!pagesData && pagesQuery.isFetching));
  const topLevelDeniedError = pagesDenied
    ? pagesQuery.error
    : sourcesDenied
      ? sourcesQuery.error
      : claimIssuesDenied
        ? claimIssuesQuery.error
        : pageLinksDenied
          ? pageLinksQuery.error
          : null;
  const listErrorMessage = kbDenied
    ? "当前账号没有访问此知识库的权限，请联系工作区管理员或重试。"
    : topLevelDeniedError
      ? errMsg(
          topLevelDeniedError,
          "当前账号没有访问此知识库的权限，请联系工作区管理员或重试。",
        )
      : pagesQuery.isError
        ? errMsg(pagesQuery.error, "请稍后重试。")
        : "";
  const listBlockingError =
    topLevelDenied || (pagesQuery.isError && (pagesBlocked || !pagesData))
      ? listErrorMessage
      : "";
  const listRefreshError =
    !topLevelDenied && pagesQuery.isError && !pagesBlocked && Boolean(pagesData)
      ? listErrorMessage
      : "";

  const retryPages = () => {
    const wasDenied =
      kbDenied || topLevelDenied || pageDenied || historyDenied || diffDenied;
    setLocalDeniedScope(null);
    if (wasDenied) {
      onRetryKbAccess?.();
      void recoverKbCache(queryClient, config, kb.id);
    }
    if (!kbAccessDenied || !onRetryKbAccess) {
      void Promise.all([
        pagesQuery.refetch(),
        claimIssuesQuery.refetch(),
        pageLinksQuery.refetch(),
        sourcesQuery.refetch(),
        ...(wasDenied && activePath ? [pageQuery.refetch()] : []),
      ]);
    }
  };

  const fullTree = useMemo(() => buildPageTree(pages), [pages]);
  const orderedPages = useMemo(() => flattenTree(fullTree), [fullTree]);
  const allDirs = useMemo(() => collectDirs(fullTree), [fullTree]);

  const prevKbIdRef = useRef(kb.id);
  useEffect(() => {
    if (prevKbIdRef.current === kb.id) return;
    prevKbIdRef.current = kb.id;
    setLocalDeniedScope(null);
    set({
      pathKbId: kb.id,
      path: reqPathRef.current ?? "",
      scrollTarget: requestedSection,
      spy: requestedSection,
      filter: "",
      chunk: null,
    });
    setD(INIT_D);
    setDiffSelection({ path: "", fromSha: "", toSha: "" });
  }, [kb.id, requestedSection]);

  const prevExpandedKeyRef = useRef("");
  const dirsKey = `${kb.id}\0${allDirs.join("\0")}`;
  useEffect(() => {
    if (!pagesData || prevExpandedKeyRef.current === dirsKey) return;
    prevExpandedKeyRef.current = dirsKey;
    set({ expandedDirs: allDirs });
  }, [pagesData, dirsKey, allDirs]);

  useEffect(() => {
    if (!pagesData) return;
    const req = reqPathRef.current;
    const cur = curPathRef.current;
    const hit = req
      ? pagesData.find((p) => norm(p.path) === norm(req))
      : undefined;
    const nextPath =
      cur && pagesData.some((p) => p.path === cur)
        ? cur
        : (hit?.path ??
          (req || undefined) ??
          pagesData.find((p) => isGuide(p.path))?.path ??
          pagesData[0]?.path ??
          "");
    if (nextPath !== cur) {
      set({ pathKbId: kb.id, path: nextPath });
    }
  }, [pagesData, kb.id]);

  const lastReqRef = useRef<{ path?: string; section?: string }>({
    path: requestedPath,
    section: requestedSection,
  });
  useEffect(() => {
    if (!requestedPath) {
      lastReqRef.current = { path: undefined, section: requestedSection };
      return;
    }
    const changed =
      lastReqRef.current.path !== requestedPath ||
      lastReqRef.current.section !== requestedSection;
    lastReqRef.current = { path: requestedPath, section: requestedSection };
    const target = norm(requestedPath);
    const canonical =
      pages.find((p) => norm(p.path) === target)?.path ?? requestedPath;
    if (changed) {
      set({
        pathKbId: kb.id,
        path: canonical,
        scrollTarget: requestedSection,
        spy: requestedSection,
      });
    } else if (
      norm(curPathRef.current) === target &&
      canonical !== curPathRef.current
    ) {
      set({ pathKbId: kb.id, path: canonical });
    }
  }, [requestedPath, requestedSection, pages, kb.id]);

  useEffect(() => {
    if (openProvenance)
      set(
        inlineInspector
          ? { tab: "provenance", inspector: true }
          : { tab: "provenance", mobileInspector: true },
      );
  }, [openProvenance, requestedPath, inlineInspector]);

  const pageEnabled = Boolean(activePath) && !topLevelDenied;
  const pageQuery = useQuery({
    ...pageContentQuery(config, kb.id, activePath),
    enabled: pageEnabled,
  });
  const pageDenied =
    pageEnabled &&
    !pageQuery.isFetching &&
    pageQuery.isError &&
    isAccessDeniedError(pageQuery.error);
  const pageNotFound =
    pageEnabled &&
    pageQuery.isError &&
    isTerminalAccessError(pageQuery.error) &&
    !isAccessDeniedError(pageQuery.error);
  const pageBlocked = topLevelDenied || pageDenied || pageNotFound;
  useEffect(() => {
    if (!activePath || !pageNotFound) return;
    purgeQueryData(queryClient, qk.pageContent(config, kb.id, activePath));
  }, [
    activePath,
    pageNotFound,
    pageQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);
  const pageData = pageEnabled && !pageBlocked ? pageQuery.data : undefined;
  const pg = pageData?.page ?? null;
  const claims = pageData?.claims;
  const validation = pageData?.validation;
  const loadingPage =
    pageEnabled && (pageQuery.isPending || (!pageData && pageQuery.isFetching));
  const pageErrorMessage =
    pageEnabled && pageQuery.isError
      ? errMsg(pageQuery.error, "加载文档内容失败")
      : null;
  const pageBlockingError =
    pageErrorMessage && (pageBlocked || !pageData) ? pageErrorMessage : null;
  const pageRefreshError =
    pageErrorMessage && !pageBlocked && Boolean(pageData)
      ? pageErrorMessage
      : null;
  const missingPage =
    pageEnabled &&
    pageQuery.isError &&
    pageQuery.error instanceof api.ApiClientError &&
    pageQuery.error.status === 404;
  const forbiddenPage = pageDenied;

  useEffect(() => {
    if (!pageData) return;
    const canonicalPath = pageData.page.path;
    if (canonicalPath !== activePath) {
      const canonicalKey = qk.pageContent(config, kb.id, canonicalPath);
      const existing = queryClient.getQueryState(canonicalKey);
      const alias = queryClient.getQueryState(
        qk.pageContent(config, kb.id, activePath),
      );
      if (
        !pageQuery.isStale &&
        (!existing?.data ||
          (alias?.dataUpdatedAt ?? 0) > existing.dataUpdatedAt)
      ) {
        queryClient.setQueryData(
          canonicalKey,
          pageData,
          alias?.dataUpdatedAt ? { updatedAt: alias.dataUpdatedAt } : undefined,
        );
      }
      set({ pathKbId: kb.id, path: canonicalPath });
    }
    onPathRef.current?.(canonicalPath, pageData.page.title);
  }, [pageData, pageQuery.isStale, activePath, queryClient, config, kb.id]);

  useEffect(() => {
    if (pg) setAskPageContext({ kbId: kb.id, path: pg.path, title: pg.title });
    else setAskPageContext(null);
    return () => setAskPageContext(null);
  }, [pg, kb.id, setAskPageContext]);
  const stage = pg && publicationState(pg);
  const auxiliary = pg && isBundleFile(pg.path);
  const canVerify =
    hasPermission("kb:update") && !auxiliary && pg?.scenario === undefined;
  const aliases =
    pg?.aliases?.filter((alias) => alias.trim() !== pg.title.trim()) ?? [];

  const landing = pages.find((p) => isGuide(p.path)) ?? pages[0];
  const qFilter = s.filter.trim().toLowerCase();
  const filteredPages = useMemo(
    () =>
      qFilter
        ? pages.filter((p) =>
            `${p.title} ${p.path} ${p.type} ${p.tags.join(" ")}`
              .toLowerCase()
              .includes(qFilter),
          )
        : pages,
    [pages, qFilter],
  );
  const tree = useMemo(
    () => (qFilter ? buildPageTree(filteredPages) : fullTree),
    [qFilter, filteredPages, fullTree],
  );
  const sourceMap = useMemo(() => md.buildSourceDisplayMap(sources), [sources]);

  const curIdx = pg ? orderedPages.findIndex((p) => p.path === pg.path) : -1;
  const prevPage = curIdx > 0 ? orderedPages[curIdx - 1] : null;
  const nextPage =
    curIdx >= 0 && curIdx < orderedPages.length - 1
      ? orderedPages[curIdx + 1]
      : null;
  const tocPath = pg && !auxiliary ? pg.path : "";
  const tocPathRef = useRef(tocPath);
  tocPathRef.current = tocPath;
  const [tocState, setTocState] = useState<{
    path: string;
    items: md.MarkdownTocItem[];
  }>({ path: "", items: EMPTY_TOC });
  const tocItems = useMemo(
    () => (tocPath && tocState.path === tocPath ? tocState.items : EMPTY_TOC),
    [tocPath, tocState],
  );
  const handleHeadingsChange = useCallback(
    (items: md.MarkdownTocItem[]) => {
      if (!tocPath || tocPathRef.current !== tocPath) return;
      setTocState((prev) =>
        prev.path === tocPath &&
        prev.items.length === items.length &&
        prev.items.every(
          (item, i) =>
            item.depth === items[i].depth &&
            item.text === items[i].text &&
            item.slug === items[i].slug,
        )
          ? prev
          : { path: tocPath, items },
      );
    },
    [tocPath],
  );
  const hideDupDesc = pg
    ? isDescDupInBody(pg.markdown, pg.title, pg.description)
    : false;

  const pgPath = pg?.path;
  useEffect(() => {
    if (pgPath && !s.scrollTarget) readerRef.current?.scrollTo({ top: 0 });
  }, [pgPath, s.scrollTarget]);

  const prevVerifyPathRef = useRef(pgPath);
  useEffect(() => {
    if (prevVerifyPathRef.current === pgPath) return;
    prevVerifyPathRef.current = pgPath;
    setD({
      vOpen: false,
      vExpectedVersionHash: undefined,
      vConflict: false,
      vError: "",
    });
  }, [pgPath]);

  useEffect(() => {
    if (!pg || !tocItems.length) return set({ spy: undefined });
    const root = readerRef.current;
    if (!root) return;
    const getEls = () =>
      tocItems
        .map((i) =>
          root.querySelector<HTMLElement>(`[id="${CSS.escape(i.slug)}"]`),
        )
        .filter((el): el is HTMLElement => el !== null);
    let raf: number | null = null;
    const update = () => {
      raf = null;
      const els = getEls();
      if (!els.length) return;
      const rr = root.getBoundingClientRect();
      if (root.scrollTop <= 16 || !rr.height) return set({ spy: els[0].id });
      let active = els[0].id;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (!r.height && !r.top) continue;
        if (r.top - rr.top <= 108) active = el.id;
        else break;
      }
      set({ spy: active });
    };
    const schedule = () => {
      if (raf === null) raf = window.requestAnimationFrame(update);
    };
    const init = getEls();
    const targetSlug = s.scrollTarget
      ? (tocItems.find((i) => i.slug === s.scrollTarget)?.slug ??
        tocItems.find((i) => i.slug === md.slugifyHeading(s.scrollTarget ?? ""))
          ?.slug)
      : undefined;
    set({
      spy: targetSlug ?? init[0]?.id ?? tocItems[0]?.slug,
    });
    schedule();
    root.addEventListener("scroll", schedule, { passive: true });
    const obs = new IntersectionObserver(schedule, { root, threshold: 0 });
    init.forEach((el) => obs.observe(el));
    return () => {
      if (raf !== null) window.cancelAnimationFrame(raf);
      root.removeEventListener("scroll", schedule);
      obs.disconnect();
    };
  }, [pg, tocItems, isDesktop, s.scrollTarget]);

  const driftPaths = new Set(issues.map((i) => norm(i.page)));
  const displayClaims = pg ? normalizeClaims(claims, issues, pg.path) : [];
  const pageDriftCount = pg
    ? issues.filter((i) => norm(i.page) === norm(pg.path)).length
    : 0;

  const curNode = pg
    ? graphNodes.get(norm(pg.path).replace(/\.md$/i, ""))
    : undefined;
  const toRel = (id: string) => ({
    id,
    title: graphNodes.get(id)?.title ?? id,
    path: ensureMd(id),
  });
  const relatedGroups = curNode
    ? [
        [
          "links",
          "关联文档",
          curNode.links.map(toRel),
          <I.ArrowUpRight
            key="l"
            size={12}
            className="text-accent-foreground"
            aria-hidden
          />,
        ] as const,
        [
          "backlinks",
          "反向引用",
          curNode.backlinks.map(toRel),
          <I.ArrowDownLeft key="b" size={12} className="text-ok" aria-hidden />,
        ] as const,
      ].filter((g) => g[2].length > 0)
    : [];

  const scrollToHeading = (slug: string) => {
    set({ spy: slug, scrollTarget: slug, mobileInspector: false });
    const el = readerRef.current?.querySelector<HTMLElement>(
      `[id="${CSS.escape(slug)}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.add("md-anchor-highlight");
    window.setTimeout(() => el.classList.remove("md-anchor-highlight"), 1800);
  };

  const openProv = () =>
    set(
      inlineInspector
        ? { tab: "provenance", inspector: true }
        : { tab: "provenance", mobileInspector: true },
    );
  const nav = (targetPath: string, section?: string) => {
    const clean = norm(targetPath);
    if (md.isRawPath(clean)) {
      if (!topLevelDenied && !pageDenied)
        set({ chunk: { sourceId: clean, highlightLines: null } });
      return;
    }
    const found = pages.find((p) => norm(p.path) === clean);
    set({
      pathKbId: kb.id,
      path: found ? found.path : clean,
      scrollTarget: section,
      spy: section,
      mobileTree: false,
      mobileInspector: false,
    });
    if (!section) readerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openEvidence = useCallback(
    (resource: string) => {
      if (topLevelDenied || pageDenied) return;
      const r = md.resolveSourceReference(resource, sourceMap);
      const id =
        r.sourceId ??
        /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(resource.split("#")[0] ?? "")?.[1];
      if (id)
        set({
          chunk: {
            sourceId: id,
            highlightLines: parseEvidenceLineRange(resource),
          },
        });
    },
    [topLevelDenied, pageDenied, sourceMap],
  );

  const openVerifyDialog = () => {
    if (!pg) return;
    const defaultHuman =
      user?.email?.trim() || user?.name?.trim() || user?.id?.trim() || "";
    setD({
      vOpen: true,
      vExpectedVersionHash: pg.versionHash,
      vAfter: "",
      vPublish: false,
      vConflict: false,
      vError: "",
      vHumanId: defaultHuman,
      vNote: "",
      vCommitMsg: "",
    });
  };

  const handleVerifySubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pg || s.verifying) return;
    if (d.vConflict) {
      setD({ vOpen: false, vExpectedVersionHash: undefined });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbPageContents(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPages(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageLinks(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbClaimIssues(config, kb.id),
        }),
      ]);
      return;
    }
    if (!d.vExpectedVersionHash) return;
    set({ verifying: true });
    setD({ vError: "" });
    try {
      const res = await api.verifyPage(config, kb.id, {
        page: pg.path,
        expectedVersionHash: d.vExpectedVersionHash,
        publish: d.vPublish || undefined,
        staleAfter: d.vAfter || undefined,
        ...(d.vHumanId.trim() ? { humanId: d.vHumanId.trim() } : {}),
        ...(d.vNote.trim() ? { note: d.vNote.trim() } : {}),
        ...(d.vCommitMsg.trim() ? { commitMessage: d.vCommitMsg.trim() } : {}),
      });
      setD({
        vOpen: false,
        vExpectedVersionHash: undefined,
        vNote: "",
        vCommitMsg: "",
      });
      onNotify(
        `${res.published ? "已核验并发布" : "已核验"}「${pg.title}」（${res.verifiedBy}）`,
        "success",
      );
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbPageContents(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPages(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.pageHistory(config, kb.id, pg.path),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageLinks(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbClaimIssues(config, kb.id),
        }),
        onPagesChanged(),
      ]);
    } catch (e) {
      const vConflict = e instanceof api.ApiError && e.status === 409;
      setD({
        vConflict,
        vError: vConflict
          ? "文档已更新，本次核验没有提交。请先核对最新内容。"
          : errMsg(e, "核验文档失败"),
      });
    } finally {
      set({ verifying: false });
    }
  };

  const historyPath =
    d.hOpen && pg && !topLevelDenied && !pageDenied ? pg.path : "";
  const historyEnabled = Boolean(historyPath) && !topLevelDenied && !pageDenied;
  const historyQuery = useQuery({
    ...pageHistoryQuery(config, kb.id, historyPath),
    enabled: historyEnabled,
  });
  const historyDenied =
    historyEnabled &&
    !historyQuery.isFetching &&
    historyQuery.isError &&
    isAccessDeniedError(historyQuery.error);
  const historyNotFound =
    historyEnabled &&
    historyQuery.isError &&
    isTerminalAccessError(historyQuery.error) &&
    !isAccessDeniedError(historyQuery.error);
  const historyBlocked =
    topLevelDenied || pageDenied || historyDenied || historyNotFound;

  useEffect(() => {
    if (!historyPath || !historyNotFound) return;
    purgeQueryData(queryClient, qk.pageHistory(config, kb.id, historyPath));
    queryClient
      .getQueryCache()
      .findAll({
        queryKey: [
          api.getApiConnectionScope(config),
          "kb",
          kb.id,
          "page",
          historyPath,
          "diff",
        ],
      })
      .forEach((query) =>
        query.setState({ data: undefined, dataUpdatedAt: 0 }),
      );
  }, [
    historyPath,
    historyNotFound,
    historyQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
  ]);

  const historyData =
    historyEnabled && !historyBlocked ? historyQuery.data : undefined;
  const revisions = historyData ?? EMPTY_REVISIONS;
  const historyError =
    historyEnabled && historyQuery.isError
      ? errMsg(historyQuery.error, "加载 Git 历史失败")
      : null;
  const loadingHistory =
    historyEnabled &&
    (historyQuery.isPending || (!historyData && historyQuery.isFetching));

  const historyErrorAtRef = useRef(0);
  useEffect(() => {
    if (
      !historyEnabled ||
      !historyQuery.isError ||
      historyQuery.errorUpdatedAt === historyErrorAtRef.current
    )
      return;
    historyErrorAtRef.current = historyQuery.errorUpdatedAt;
    onNotify(errMsg(historyQuery.error, "加载 Git 历史失败"), "error");
  }, [
    historyEnabled,
    historyQuery.isError,
    historyQuery.error,
    historyQuery.errorUpdatedAt,
    onNotify,
  ]);

  const defaultToSha = revisions[0]?.sha ?? "";
  const defaultFromSha =
    revisions.length >= 2
      ? revisions[1].sha
      : (revisions[0]?.parentSha ?? revisions[0]?.sha ?? "");
  const activeFromSha = historyBlocked
    ? ""
    : (diffSelection.path === historyPath ? diffSelection.fromSha : "") ||
      defaultFromSha;
  const activeToSha = historyBlocked
    ? ""
    : (diffSelection.path === historyPath ? diffSelection.toSha : "") ||
      defaultToSha;
  const diffEnabled = Boolean(
    historyPath && !historyBlocked && activeFromSha && activeToSha,
  );
  const diffQuery = useQuery({
    ...pageDiffQuery(config, kb.id, historyPath, activeFromSha, activeToSha),
    enabled: diffEnabled,
  });
  const diffDenied =
    diffEnabled &&
    !diffQuery.isFetching &&
    diffQuery.isError &&
    isAccessDeniedError(diffQuery.error);
  const diffNotFound =
    diffEnabled &&
    diffQuery.isError &&
    isTerminalAccessError(diffQuery.error) &&
    !isAccessDeniedError(diffQuery.error);
  const diffBlocked =
    topLevelDenied || pageDenied || historyDenied || diffDenied || diffNotFound;
  const kbForbidden =
    topLevelDenied || pageDenied || historyDenied || diffDenied;

  useEffect(() => {
    const deniedEntries: Array<[string, number]> = [
      ...(pagesDenied && pagesQuery.errorUpdatedAt > 0
        ? ([[`${kbScope}:pages`, pagesQuery.errorUpdatedAt]] as Array<
            [string, number]
          >)
        : []),
      ...(sourcesDenied && sourcesQuery.errorUpdatedAt > 0
        ? ([[`${kbScope}:sources`, sourcesQuery.errorUpdatedAt]] as Array<
            [string, number]
          >)
        : []),
      ...(claimIssuesDenied && claimIssuesQuery.errorUpdatedAt > 0
        ? ([
            [`${kbScope}:claimIssues`, claimIssuesQuery.errorUpdatedAt],
          ] as Array<[string, number]>)
        : []),
      ...(pageLinksDenied && pageLinksQuery.errorUpdatedAt > 0
        ? ([[`${kbScope}:pageLinks`, pageLinksQuery.errorUpdatedAt]] as Array<
            [string, number]
          >)
        : []),
      ...(pageDenied && pageQuery.errorUpdatedAt > 0
        ? ([
            [`${kbScope}:page:${activePath}`, pageQuery.errorUpdatedAt],
          ] as Array<[string, number]>)
        : []),
      ...(historyDenied && historyQuery.errorUpdatedAt > 0
        ? ([
            [`${kbScope}:history:${historyPath}`, historyQuery.errorUpdatedAt],
          ] as Array<[string, number]>)
        : []),
      ...(diffDenied && diffQuery.errorUpdatedAt > 0
        ? ([
            [
              `${kbScope}:diff:${historyPath}:${activeFromSha}:${activeToSha}`,
              diffQuery.errorUpdatedAt,
            ],
          ] as Array<[string, number]>)
        : []),
    ];
    const freshEntries = deniedEntries.filter(
      ([key, at]) => at > (handledDeniedAtRef.current.get(key) ?? 0),
    );
    if (!freshEntries.length) return;
    freshEntries.forEach(([key, at]) =>
      handledDeniedAtRef.current.set(key, at),
    );
    setLocalDeniedScope(kbScope);
    set({ chunk: null });
    setD({ hOpen: false, vOpen: false });
    purgeKbCache(queryClient, config, kb.id);
    onKbAccessDeniedRef.current?.();
  }, [
    kb.id,
    kbScope,
    config,
    queryClient,
    activePath,
    historyPath,
    activeFromSha,
    activeToSha,
    pagesDenied,
    pagesQuery.errorUpdatedAt,
    sourcesDenied,
    sourcesQuery.errorUpdatedAt,
    claimIssuesDenied,
    claimIssuesQuery.errorUpdatedAt,
    pageLinksDenied,
    pageLinksQuery.errorUpdatedAt,
    pageDenied,
    pageQuery.errorUpdatedAt,
    historyDenied,
    historyQuery.errorUpdatedAt,
    diffDenied,
    diffQuery.errorUpdatedAt,
  ]);

  useEffect(() => {
    if (!diffEnabled || !diffNotFound) return;
    purgeQueryData(
      queryClient,
      qk.pageDiff(config, kb.id, historyPath, activeFromSha, activeToSha),
    );
  }, [
    diffEnabled,
    diffNotFound,
    diffQuery.errorUpdatedAt,
    queryClient,
    config,
    kb.id,
    historyPath,
    activeFromSha,
    activeToSha,
  ]);

  const diffData = diffEnabled && !diffBlocked ? diffQuery.data : undefined;
  const diff = diffData ?? null;
  const diffError =
    diffEnabled && diffQuery.isError
      ? errMsg(diffQuery.error, "获取版本差异失败，请重试")
      : null;
  const loadingDiff =
    diffEnabled && (diffQuery.isPending || (!diffData && diffQuery.isFetching));

  const openHistory = () => {
    if (!pg) return;
    setDiffSelection({ path: pg.path, fromSha: "", toSha: "" });
    setD({ hOpen: true });
  };

  const renderTree = (folder: TreeFolder): ReactNode => (
    <>
      {folder.pages.map((p) => {
        const Icon =
          isGuide(p.path) ||
          ["orientation-guide", "overview"].includes(p.type.toLowerCase())
            ? I.BookOpen
            : I.FileText;
        const drift = driftPaths.has(norm(p.path));
        return (
          <Tr.TreeItem key={p.path} value={p.path}>
            <Tr.TreeItemLabel>
              <Icon
                size={14}
                className={cn(
                  "shrink-0",
                  p.path === activePath
                    ? "text-accent-foreground"
                    : "text-muted-foreground",
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate" title={p.title}>
                {p.title}
              </span>
              {p.status === "deprecated" ? (
                <span className="shrink-0 rounded-[5px] border border-err-border bg-err-bg px-1.5 py-0.5 text-xs font-medium text-err">
                  已废弃
                </span>
              ) : drift || p.status === "draft" ? (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-warn-dot"
                  title={drift ? "来源已变更" : "草稿"}
                  aria-hidden
                />
              ) : null}
            </Tr.TreeItemLabel>
          </Tr.TreeItem>
        );
      })}
      {folder.folders.map((sub) => (
        <Tr.TreeItem key={`dir:${sub.fullPath}`} value={`dir:${sub.fullPath}`}>
          <Tr.TreeItemLabel className="font-semibold text-text-secondary">
            <Tr.TreeItemIndicator>
              <I.ChevronRight size={13} aria-hidden />
            </Tr.TreeItemIndicator>
            <I.Folder
              size={14}
              className="shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="truncate" title={sub.fullPath || sub.name}>
              {sub.name}
            </span>
          </Tr.TreeItemLabel>
          <Tr.TreeGroup>{renderTree(sub)}</Tr.TreeGroup>
        </Tr.TreeItem>
      ))}
    </>
  );

  const treePanel = (
    <div className="flex h-full min-h-0 flex-col bg-sidebar">
      <div className="flex flex-col gap-2 border-b border-sidebar-border px-3 pt-2.5 pb-2.5">
        <KnowledgeModeBar active="wiki" variant="sidebar" />
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[12px] font-semibold tabular-nums text-text-secondary">
            全部文档 ({pages.length})
          </span>
        </div>
        <Inp.InputGroup className="h-8 bg-surface">
          <I.Search
            size={13}
            className="shrink-0 text-muted-foreground"
            aria-hidden
          />
          <Inp.Input
            aria-label="筛选知识文档"
            value={s.filter}
            onValueChange={(filter) => set({ filter })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") set({ filter: "" });
              if (event.key === "Enter" && qFilter && filteredPages.length) {
                event.preventDefault();
                nav(filteredPages[0].path);
              }
            }}
            placeholder="按标题、标签或路径查找"
          />
          <Inp.InputClear aria-label="清空文档筛选">
            <I.X size={12} aria-hidden />
          </Inp.InputClear>
        </Inp.InputGroup>
      </div>
      {listRefreshError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn"
        >
          <span className="min-w-0 truncate" title={listRefreshError}>
            目录刷新失败，当前保留上次内容
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="h-6 shrink-0 bg-surface px-2"
            onClick={retryPages}
          >
            重试
          </Button>
        </div>
      )}
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-1.5 pt-2 pb-5">
          {loadingPages ? (
            <div className="flex flex-col gap-2 px-2 py-2">
              {["w-4/5", "w-3/4", "w-5/6", "w-2/3", "w-4/5"].map((w, i) => (
                <Skeleton key={i} className={`h-6 ${w}`} />
              ))}
            </div>
          ) : listBlockingError ? (
            <PageState
              title={kbForbidden ? "无权访问文档目录" : "目录加载失败"}
              description={listBlockingError}
              retry={retryPages}
            />
          ) : !filteredPages.length ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-muted-foreground">
              <I.FileText size={20} aria-hidden />
              <p className="m-0 text-[13px]">
                {qFilter ? "未匹配到相关文档" : "当前知识库尚无文档"}
              </p>
            </div>
          ) : (
            <Tr.Tree
              aria-label="知识文档目录树"
              value={activePath || null}
              expanded={qFilter ? collectDirs(tree) : s.expandedDirs}
              onExpandedChange={(expandedDirs) => set({ expandedDirs })}
              onValueChange={(v) =>
                typeof v === "string" &&
                v &&
                !v.startsWith("dir:") &&
                v !== activePath &&
                nav(v)
              }
            >
              {renderTree(tree)}
            </Tr.Tree>
          )}
        </div>
      </ScrollArea>
      {qFilter && onSearchFullText && (
        <div className="shrink-0 border-t border-sidebar-border bg-surface-subtle p-2">
          <Button
            variant="ghost"
            size="xs"
            className={C.fullS}
            onClick={() => {
              const q = s.filter.trim();
              set({ mobileTree: false });
              onSearchFullText(q);
            }}
          >
            <span className="truncate">
              在全文章节中精准搜索「{s.filter.trim()}」
            </span>
            <I.ArrowRight size={12} className="shrink-0" aria-hidden />
          </Button>
        </div>
      )}
    </div>
  );

  const [provDot, provTxt, provLabel] = pageDriftCount
    ? ["bg-warn-dot", "font-medium text-warn", `${pageDriftCount} 项待更新`]
    : stage === "expired"
      ? ["bg-warn-dot", "text-warn", pg?.scenario ? "场景待复核" : "到期待复核"]
      : pg?.trustTier === "human-reviewed"
        ? ["bg-ok-dot", "font-medium text-ok", "已核验"]
        : ["bg-muted-foreground", "text-muted-foreground", "待核验"];

  const inspectorPanel = pg ? (
    <Tab.Tabs
      value={s.tab}
      onValueChange={(v) =>
        (v === "outline" || v === "provenance") && set({ tab: v })
      }
      className="flex h-full min-h-0 flex-col border-l border-border bg-surface-subtle"
    >
      <div className="flex h-12 shrink-0 items-center border-b border-border px-3">
        <Tab.TabsList variant="underline" className="gap-1">
          <Tab.TabsTab
            variant="underline"
            value="outline"
            className="px-2 text-[13px]"
          >
            <I.ListTree size={12} aria-hidden />
            大纲
          </Tab.TabsTab>
          <Tab.TabsTab
            variant="underline"
            value="provenance"
            className="px-2 text-[13px]"
          >
            <I.ShieldCheck size={12} aria-hidden />
            <span>依据</span>
            {(displayClaims.length > 0 || pg.sources.length > 0) && (
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {displayClaims.length || pg.sources.length}
              </span>
            )}
            {pageDriftCount > 0 && (
              <span className="size-1.5 rounded-full bg-warn-dot" aria-hidden />
            )}
          </Tab.TabsTab>
        </Tab.TabsList>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <Tab.TabsPanel
          value="outline"
          className="flex flex-col gap-5 px-4 py-4"
        >
          <div className="flex flex-col gap-1.5">
            <div className="text-xs font-semibold text-text-secondary">
              本页目录
            </div>
            {!tocItems.length ? (
              <p className="m-0 text-xs text-muted-foreground">暂无章节标题</p>
            ) : (
              <nav aria-label="文档章节大纲" className="flex flex-col gap-0.5">
                {tocItems.map((item) => (
                  <Button
                    key={item.slug}
                    variant="ghost"
                    className={cn(
                      C.toc,
                      item.depth === 3 && "pl-4 text-xs",
                      s.spy === item.slug && C.tocOn,
                    )}
                    onClick={() => scrollToHeading(item.slug)}
                  >
                    <span className="line-clamp-2">{item.text}</span>
                  </Button>
                ))}
              </nav>
            )}
          </div>
          {relatedGroups.length > 0 && (
            <>
              <Separator />
              <div className="flex flex-col gap-3">
                {relatedGroups.map(([key, label, items, icon]) => (
                  <div key={key} className="flex flex-col gap-1">
                    <div className="flex items-center gap-1 text-xs font-semibold text-text-secondary">
                      {icon}
                      <span>
                        {label} ({items.length})
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {items.map((item) => (
                        <Button
                          key={item.id}
                          variant="ghost"
                          className={C.rel}
                          onClick={() => nav(item.path)}
                        >
                          <span className="truncate" title={item.title}>
                            {item.title}
                          </span>
                        </Button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          <Separator />
          <div className="flex flex-col gap-2 text-[12px]">
            {[
              ["整理方式", md.humanizeGenerator(pg.generated?.by)],
              [
                "最近更新",
                md.formatRelativeTime(pg.generated?.at ?? pg.verified[0]?.at),
              ],
            ].map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between text-muted-foreground"
              >
                <span>{k}</span>
                <span className="font-medium text-foreground">{v}</span>
              </div>
            ))}
            {pg.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1.5">
                {pg.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-[5px] border border-border bg-surface px-1.5 py-0.5 text-xs text-text-secondary"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </Tab.TabsPanel>

        <Tab.TabsPanel
          value="provenance"
          className="flex flex-col gap-4 px-4 py-4"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-3">
            <div className="flex items-center gap-1.5 text-[12px]">
              <span
                className={cn("size-1.5 shrink-0 rounded-full", provDot)}
                aria-hidden
              />
              <span className={provTxt}>{provLabel}</span>
            </div>
            {canVerify && (
              <IconBtn
                v="ghost"
                cls={C.ver}
                dis={s.verifying}
                onClick={openVerifyDialog}
                label={s.verifying ? "核验中…" : "核验文档"}
              />
            )}
          </div>
          {pg.sources.length > 0 && (
            <div className="flex flex-col gap-2 border-b border-border-subtle pb-3.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold tabular-nums text-foreground">
                <I.Link2
                  size={12}
                  className="text-accent-foreground"
                  aria-hidden
                />
                <span>引用原始资料 ({pg.sources.length})</span>
              </div>
              <div className="flex flex-col divide-y divide-border-subtle">
                {pg.sources.map((src) => (
                  <SourceRef
                    key={`${src.id ?? ""}-${src.resource}`}
                    resource={src.resource}
                    label={src.label}
                    sourceMap={sourceMap}
                    onOpen={openEvidence}
                    row
                  />
                ))}
              </div>
            </div>
          )}
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold tabular-nums text-foreground">
                引用依据 ({displayClaims.length})
              </span>
            </div>
            {!displayClaims.length ? (
              <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
                当前文档尚无引用依据，将在下一次编译同步时自动提取。
              </p>
            ) : (
              <div className="flex flex-col divide-y divide-border-subtle">
                {displayClaims.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-col gap-2 py-3 first:pt-1"
                  >
                    <p className="m-0 text-[12.5px] leading-relaxed text-foreground">
                      {c.statement
                        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
                        .replace(/[*_`~]+/g, "")
                        .replace(/\s+/g, " ")
                        .trim()}
                    </p>
                    {c.issue && (
                      <div>
                        <Badge
                          variant={
                            c.issue.kind === "unresolved"
                              ? "destructive"
                              : "warning"
                          }
                        >
                          {c.issue.kind === "unresolved"
                            ? "引用失效"
                            : "来源已变更"}
                        </Badge>
                      </div>
                    )}
                    <div className="flex min-w-0 flex-wrap gap-1.5">
                      {c.evidence.map((ref) => (
                        <SourceRef
                          key={ref}
                          resource={ref}
                          sourceMap={sourceMap}
                          onOpen={openEvidence}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Tab.TabsPanel>
      </ScrollArea>
    </Tab.Tabs>
  ) : null;

  const valMsgs = validation
    ? [
        ...(validation.issues?.map((i) =>
          i.line ? `L${i.line}: ${i.message}` : i.message,
        ) ?? []),
        ...(validation.errors ?? []),
        ...(validation.warnings ?? []),
      ]
    : [];

  const readerArticle = (
    <div
      ref={readerRef}
      className="@container h-full min-h-0 min-w-0 flex-1 overflow-y-auto bg-surface px-8 pt-8 pb-20 max-[860px]:px-5 max-[640px]:pt-6"
    >
      {pg && auxiliary ? (
        <article className="mx-auto max-w-[688px]">
          <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-border-subtle pb-4">
            <Badge variant="secondary">
              {md.isRawPath(pg.path) ? "知识包原文" : "知识包文件"} · 只读
            </Badge>
            <span className="break-all font-mono text-xs text-muted-foreground">
              {pg.path}
            </span>
          </div>
          <pre className="whitespace-pre-wrap font-mono text-[13px] leading-6 text-foreground [overflow-wrap:anywhere]">
            {pg.markdown}
          </pre>
        </article>
      ) : (
        pg && (
          <article className="mx-auto max-w-[688px]">
            <header className="mb-7 border-b border-border-subtle pb-5">
              <h1 className="m-0 text-[28px] font-bold leading-[1.3] wrap-anywhere @max-[400px]:text-2xl tracking-[-0.025em] text-foreground">
                {pg.title}
              </h1>
              {pg.description && !hideDupDesc && (
                <p className="m-0 mt-2.5 text-[15px] leading-relaxed text-text-secondary">
                  {pg.description}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-muted-foreground">
                {(() => {
                  const tier: T.OkfTrustTier = pg.trustTier ?? "unverified";
                  const [lbl, variant] = TRUST_META[tier];
                  return (
                    <Badge variant={variant} className="px-2 py-0 text-xs">
                      {lbl}
                    </Badge>
                  );
                })()}
                {stage === "expired" && (
                  <Badge variant="warning" className="px-2 py-0 text-xs">
                    <I.AlertTriangle size={11} aria-hidden />
                    已到期，需复核
                  </Badge>
                )}
                {stage !== "expired" && pg.staleAfterMs !== undefined && (
                  <time title={new Date(pg.staleAfterMs).toISOString()}>
                    复核日期{" "}
                    {new Date(pg.staleAfterMs).toISOString().slice(0, 10)}
                  </time>
                )}
                {pg.scenario || pg.tags.includes(DOMAIN_TAG) ? (
                  <Button
                    variant="link"
                    size="xs"
                    className="h-auto p-0"
                    onClick={() => onAddContent("scenarios", pg.path)}
                  >
                    <I.Route size={13} aria-hidden />
                    {pg.scenario ? "查看场景与依据" : "查看业务域"}
                  </Button>
                ) : (
                  <span>{md.localizeOkfType(pg.type)}</span>
                )}
                {pg.status && pg.status !== "stable" && (
                  <>
                    <span className="text-border-strong">·</span>
                    <span
                      className={
                        pg.status === "deprecated" ? "text-err" : "text-warn"
                      }
                    >
                      {STATUS_MAP[pg.status.trim().toLowerCase()] ?? pg.status}
                    </span>
                  </>
                )}
                {(pg.generated?.at || pg.verified[0]?.at) && (
                  <>
                    <span className="text-border-strong">·</span>
                    <span>
                      更新于{" "}
                      {md.formatRelativeTime(
                        pg.generated?.at ?? pg.verified[0]?.at,
                      )}
                    </span>
                  </>
                )}
                {(displayClaims.length > 0 || pg.sources.length > 0) && (
                  <>
                    <span className="text-border-strong">·</span>
                    <button type="button" onClick={openProv} className={C.mLnk}>
                      {displayClaims.length
                        ? `${displayClaims.length} 条依据`
                        : `${pg.sources.length} 份参考资料`}
                    </button>
                  </>
                )}
                {pageDriftCount > 0 && (
                  <>
                    <span className="text-border-strong">·</span>
                    <button type="button" onClick={openProv} className={C.dLnk}>
                      <span
                        className="size-1.5 rounded-full bg-warn-dot"
                        aria-hidden
                      />
                      {pageDriftCount} 项待更新
                    </button>
                  </>
                )}
                <div className="flex items-center gap-1.5 @min-[440px]:ml-auto">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="shrink-0 text-accent-foreground hover:bg-accent hover:text-accent-foreground"
                    onClick={() =>
                      openAskDrawer({
                        pageContext: {
                          kbId: kb.id,
                          path: pg.path,
                          title: pg.title,
                        },
                      })
                    }
                  >
                    <I.Sparkles size={12} aria-hidden />
                    询问此页
                  </Button>
                  {canVerify && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={s.verifying}
                      onClick={openVerifyDialog}
                      className="shrink-0 bg-surface"
                    >
                      <I.ShieldCheck size={12} aria-hidden />
                      {stage === "expired"
                        ? "复核文档"
                        : stage === "draft"
                          ? "核验与发布"
                          : "核验文档"}
                    </Button>
                  )}
                </div>
              </div>
              {pg.supersededBy && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn">
                  <I.AlertTriangle size={12} className="shrink-0" aria-hidden />
                  <span>该文档已被替代，推荐查看最新权威页：</span>
                  <button
                    type="button"
                    onClick={() => nav(pg.supersededBy ?? "")}
                    className="cursor-pointer font-mono font-medium text-accent-foreground hover:underline"
                  >
                    {pg.supersededBy}
                  </button>
                </div>
              )}
              {aliases.length > 0 && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">别名</span>
                  {aliases.map((al) => (
                    <span
                      key={al}
                      className="rounded-[5px] border border-border bg-surface-subtle px-2 py-0.5 text-xs text-text-secondary"
                    >
                      {al}
                    </span>
                  ))}
                </div>
              )}
            </header>
            {valMsgs.length > 0 && (
              <div className="mb-5 rounded-[8px] border border-warn-border bg-warn-bg px-4 py-2.5 text-[13px] text-warn">
                <strong>格式校验提示：</strong> {valMsgs.join(" | ")}
              </div>
            )}
            <MarkdownView
              markdown={pg.markdown}
              currentPath={pg.path}
              activeSection={s.scrollTarget}
              omitLeadingTitle={pg.title}
              omitLeadingDescription={hideDupDesc ? undefined : pg.description}
              sourceMap={sourceMap}
              sources={pg.sources}
              onOpenSource={openEvidence}
              onNavigateWiki={nav}
              onHeadingsChange={handleHeadingsChange}
            />
            {(prevPage || nextPage) && (
              <nav
                aria-label="上下篇文档导航"
                className="mt-12 grid grid-cols-2 gap-3 border-t border-border-subtle pt-6 max-[640px]:grid-cols-1"
              >
                {[prevPage, nextPage].map((page, i) =>
                  page ? (
                    <Button
                      key={i}
                      variant="outline"
                      className={cn(
                        C.nav,
                        i === 0
                          ? "items-start text-left"
                          : "items-end text-right",
                      )}
                      onClick={() => nav(page.path)}
                    >
                      <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                        {i === 0 && <I.ArrowLeft size={12} aria-hidden />}
                        {i === 0 ? "上一篇" : "下一篇"}
                        {i === 1 && <I.ArrowRight size={12} aria-hidden />}
                      </span>
                      <span
                        className="w-full truncate text-[13.5px] font-semibold text-foreground"
                        title={page.title}
                      >
                        {page.title}
                      </span>
                    </Button>
                  ) : (
                    <div key={i} />
                  ),
                )}
              </nav>
            )}
          </article>
        )
      )}
    </div>
  );

  const treeVis = isDesktop ? showDesktopTree : s.mobileTree;
  const inspVis = inlineInspector ? s.inspector : s.mobileInspector;

  const menuActions: [boolean, IconComp, string, () => void, boolean?][] = pg
    ? [
        [
          Boolean(onToggleImmersive),
          immersive ? I.Minimize2 : I.Maximize2,
          immersive ? "退出沉浸阅读" : "沉浸阅读",
          () => onToggleImmersive?.(),
        ],
        [canVerify, I.ShieldCheck, "核验文档", openVerifyDialog, s.verifying],
        [
          !auxiliary,
          I.Link2,
          `查看引用依据 (${displayClaims.length})`,
          openProv,
        ],
        [
          true,
          I.Terminal,
          "复制 CLI 读取命令",
          () =>
            void navigator.clipboard
              .writeText(readPageCommand(pg.path, kb.id))
              .then(() => onNotify("已复制 CLI 读取命令", "success"))
              .catch(() => onNotify("复制失败，请检查剪贴板权限", "error")),
        ],
        [
          true,
          I.Copy,
          "复制文档路径",
          () =>
            void navigator.clipboard
              .writeText(pg.path)
              .then(() => onNotify(`已复制文档路径：${pg.path}`, "success"))
              .catch(() => onNotify("复制失败，请检查剪贴板权限", "error")),
        ],
        [
          true,
          I.Download,
          "导出知识包",
          () =>
            void runNotify(async () => {
              const b = await api.exportOkf(config, kb.id);
              const u = URL.createObjectURL(
                new Blob([JSON.stringify(b, null, 2)], {
                  type: "application/json",
                }),
              );
              const a = document.createElement("a");
              a.href = u;
              a.download = `${kb.slug || kb.id}-knowledge-bundle.json`;
              a.click();
              URL.revokeObjectURL(u);
              onNotify(
                `已导出知识包（共 ${b.files.length} 个文件）`,
                "success",
              );
            }, "导出知识包失败"),
        ],
      ]
    : [];

  return (
    <PageShell>
      <PageHeader
        icon={<I.BookOpen size={16} />}
        title={immersive ? kb.name : auxiliary ? "知识包文件" : "OKF 文档"}
        meta={
          <>
            {pg && (!treeVis || immersive) ? (
              <>
                <span className="text-border-strong">/</span>
                <span
                  className="max-w-[260px] truncate text-[12.5px] text-muted-foreground"
                  title={pg.path}
                >
                  {pg.path}
                </span>
              </>
            ) : !pg ? (
              <span
                className="truncate text-[12px] text-muted-foreground"
                title={kb.name}
              >
                {kb.name}
              </span>
            ) : null}
          </>
        }
        actions={
          <>
            {pg && (
              <IconBtn
                v="ghost"
                cls="text-text-secondary"
                icon={I.History}
                sz={13}
                aria="查看历史版本"
                label={<span className="max-[640px]:hidden">历史</span>}
                onClick={openHistory}
              />
            )}
            <ToggleTip
              active={treeVis}
              onClick={() =>
                isDesktop
                  ? setKbTreeCollapsed(!kbTreeCollapsed)
                  : set({ mobileTree: !s.mobileTree })
              }
              label={treeVis ? "收起文档目录" : "展开文档目录"}
              tip={treeVis ? "收起目录" : "展开目录"}
              Icon={treeVis ? I.PanelLeftClose : I.PanelLeftOpen}
            />
            {pg && (
              <ToggleTip
                active={inspVis}
                onClick={() =>
                  set(
                    inlineInspector
                      ? { inspector: !s.inspector }
                      : { mobileInspector: !s.mobileInspector },
                  )
                }
                label={inspVis ? "收起大纲与依据" : "展开大纲与依据"}
                tip={inspVis ? "收起大纲与依据" : "展开大纲与依据"}
                Icon={inspVis ? I.PanelRightClose : I.PanelRightOpen}
              />
            )}
            {immersive && onToggleImmersive && (
              <IconBtn
                v="outline"
                icon={I.Minimize2}
                label="退出沉浸"
                aria="退出沉浸阅读"
                onClick={onToggleImmersive}
              />
            )}
            {pg && (
              <Menu.DropdownMenu>
                <Menu.DropdownMenuTrigger
                  aria-label={`更多文档操作 ${pg.title}`}
                >
                  <I.MoreHorizontal size={15} aria-hidden />
                </Menu.DropdownMenuTrigger>
                <Menu.DropdownMenuContent>
                  {menuActions
                    .filter((x) => x[0])
                    .map(([, Icon, label, onSelect, disabled]) => (
                      <Menu.DropdownMenuItem
                        key={label}
                        disabled={disabled}
                        onSelect={onSelect}
                      >
                        <Icon size={13} aria-hidden />
                        {label}
                      </Menu.DropdownMenuItem>
                    ))}
                </Menu.DropdownMenuContent>
              </Menu.DropdownMenu>
            )}
          </>
        }
      />

      <div
        ref={stageRef}
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-surface"
      >
        {loadingPages && !pages.length && !pg ? (
          <PageLoading variant="wiki" label="正在加载文档" />
        ) : (
          <>
            {showDesktopTree && (
              <aside className="flex w-[244px] shrink-0 flex-col border-r border-border bg-sidebar">
                {treePanel}
              </aside>
            )}

            <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
              {loadingPage ? (
                <div className="mx-auto flex w-full max-w-[74ch] flex-1 flex-col gap-4 px-10 py-10 max-[860px]:px-5">
                  <Skeleton className="h-8 w-2/3" />
                  <Skeleton className="h-4 w-5/6" />
                  <div className="flex gap-2 pb-4">
                    <Skeleton className="h-5 w-16 rounded-full" />
                    <Skeleton className="h-5 w-24 rounded-full" />
                  </div>
                  {["w-full", "w-11/12", "w-4/5"].map((w) => (
                    <Skeleton key={w} className={`h-4 ${w}`} />
                  ))}
                  <Skeleton className="mt-4 h-36 w-full rounded-xl" />
                </div>
              ) : pageBlockingError ? (
                <PageState
                  title={
                    missingPage
                      ? "找不到这篇文档"
                      : forbiddenPage
                        ? "无权访问这篇文档"
                        : "未能加载文档"
                  }
                  icon={missingPage ? <I.FileQuestion size={20} /> : undefined}
                  description={
                    missingPage ? (
                      <span className="wrap-anywhere">
                        {activePath} 可能已被移动或删除。
                      </span>
                    ) : (
                      pageBlockingError
                    )
                  }
                  retry={
                    missingPage
                      ? undefined
                      : forbiddenPage
                        ? retryPages
                        : () => void pageQuery.refetch()
                  }
                >
                  {landing && landing.path !== activePath && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => nav(landing.path)}
                    >
                      返回首篇文档
                    </Button>
                  )}
                  {missingPage && onSearchFullText && (
                    <Button
                      size="sm"
                      onClick={() =>
                        onSearchFullText(
                          activePath.split("/").at(-1)?.replace(/\.md$/i, "") ??
                            "",
                        )
                      }
                    >
                      搜索相关内容
                    </Button>
                  )}
                </PageState>
              ) : listBlockingError && !pg ? (
                <PageState
                  title={kbForbidden ? "无权访问文档目录" : "未能加载文档目录"}
                  description={listBlockingError}
                  retry={retryPages}
                />
              ) : !pg ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground">
                  <I.FileText size={28} aria-hidden />
                  <h3 className="m-0 text-[15px] font-semibold text-foreground">
                    {loadingPages
                      ? "正在加载文档…"
                      : pages.length
                        ? "选择一篇文档"
                        : "库中还没有文档"}
                  </h3>
                  {!loadingPages && !pages.length && (
                    <>
                      <p className="m-0 max-w-md text-[13px] leading-relaxed">
                        文档由 CLI / MCP 自动同步接入并编译生成（例如{" "}
                        <code className="rounded-[4px] border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[12px] text-foreground">
                          okfkb sync provision
                        </code>
                        ）。你也可以向维护者提交知识需求。
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {hasPermission("sync:read") && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onAddContent("sync")}
                          >
                            查看同步状态
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onAddContent("sources")}
                        >
                          查看原始资料
                        </Button>
                        <KnowledgeRequestButton
                          config={config}
                          kbs={[kb]}
                          onNotify={onNotify}
                          onCreated={() => onAddContent("requests")}
                        />
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <>
                  {pageRefreshError && (
                    <div
                      role="alert"
                      className="flex shrink-0 items-center justify-between gap-3 border-b border-warn-border bg-warn-bg px-6 py-2 text-[13px] text-warn max-[860px]:px-4"
                    >
                      <span
                        className="min-w-0 truncate"
                        title={pageRefreshError}
                      >
                        文档刷新失败，当前保留上次加载的内容。
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        className="shrink-0 bg-surface"
                        onClick={() => void pageQuery.refetch()}
                      >
                        重试
                      </Button>
                    </div>
                  )}
                  <Resiz.ResizablePanelGroup
                    orientation="horizontal"
                    className="min-h-0 flex-1"
                  >
                    <Resiz.ResizablePanel id="wiki-article" minSize="60%">
                      {readerArticle}
                    </Resiz.ResizablePanel>
                    {inlineInspector && s.inspector && (
                      <>
                        <Resiz.ResizableHandle
                          aria-label="调整正文与侧边检查器宽度"
                          className="-mr-px bg-transparent"
                        />
                        <Resiz.ResizablePanel
                          id="wiki-inspector"
                          defaultSize="284px"
                          minSize="240px"
                          maxSize="420px"
                        >
                          {inspectorPanel}
                        </Resiz.ResizablePanel>
                      </>
                    )}
                  </Resiz.ResizablePanelGroup>
                </>
              )}
            </section>
          </>
        )}

        {!isDesktop && (
          <MobileSheet
            open={s.mobileTree}
            onOpenChange={(mobileTree) => set({ mobileTree })}
            side="left"
            cls="w-[290px] max-w-[85vw] gap-0 p-0"
            title="文档目录树"
            desc="选择或筛选当前知识库的文档"
          >
            {treePanel}
          </MobileSheet>
        )}
        {!inlineInspector && pg && (
          <MobileSheet
            open={s.mobileInspector}
            onOpenChange={(mobileInspector) => set({ mobileInspector })}
            side="right"
            cls="w-[340px] max-w-[90vw] gap-0 p-0"
            title="大纲与依据"
            desc="查看本页章节目录、关联文档与引用依据"
          >
            {inspectorPanel}
          </MobileSheet>
        )}

        <Dlg.Dialog
          open={d.vOpen}
          onOpenChange={(vOpen) =>
            !s.verifying &&
            setD(
              vOpen
                ? { vOpen }
                : { vOpen: false, vExpectedVersionHash: undefined },
            )
          }
        >
          <Dlg.DialogBackdrop />
          <Dlg.DialogContent className="max-w-md">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Dlg.DialogTitle>核验文档</Dlg.DialogTitle>
                <Dlg.DialogDescription className="mt-1">
                  {`为文档「${pg?.title ?? ""}」记录核验人和时间，保存至版本历史。`}
                </Dlg.DialogDescription>
              </div>
              <Dlg.DialogClose aria-label="关闭核验文档弹窗" className={C.xBtn}>
                <I.X size={15} aria-hidden />
              </Dlg.DialogClose>
            </div>
            <form className="flex flex-col gap-4" onSubmit={handleVerifySubmit}>
              <Field name="verifyHumanId">
                <FieldLabel>核验人（可选）</FieldLabel>
                <Inp.Input
                  className="font-mono text-xs"
                  value={d.vHumanId}
                  disabled={s.verifying}
                  onValueChange={(vHumanId) => setD({ vHumanId })}
                  placeholder="例如：alice@company.com（留空默认当前登录账号）"
                />
              </Field>
              <Field name="verifyStaleAfter">
                <FieldLabel>
                  下次复核日期{stage === "expired" ? "" : "（可选）"}
                </FieldLabel>
                <Inp.Input
                  type="date"
                  min={new Date(Date.now() + 86400000)
                    .toISOString()
                    .slice(0, 10)}
                  value={d.vAfter}
                  onValueChange={(vAfter) => setD({ vAfter })}
                  disabled={s.verifying}
                />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {stage === "expired"
                    ? "原复核日期已过，请设置新的日期。"
                    : pg?.staleAfterMs !== undefined
                      ? `留空保留 ${new Date(pg.staleAfterMs).toISOString().slice(0, 10)} 的复核日期。`
                      : "留空不设期限。"}
                  到期日零时（UTC）起进入待办，暂停出现在现行文档和人工核验检索中。
                </p>
              </Field>
              {stage === "draft" && (
                <label className="flex cursor-pointer items-start gap-2 text-[13px] text-foreground">
                  <Checkbox
                    checked={d.vPublish}
                    disabled={s.verifying}
                    onCheckedChange={(v) => setD({ vPublish: Boolean(v) })}
                  />
                  <span>
                    核验后发布为正式文档
                    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                      不勾选时仍保留草稿状态。
                    </span>
                  </span>
                </label>
              )}
              {pageDriftCount > 0 && (
                <p className="text-[13px] text-warn">
                  还有 {pageDriftCount} 项引用问题。核验不会自动修复引用。
                </p>
              )}
              {d.vError && (
                <p role="alert" className="text-[13px] wrap-anywhere text-err">
                  {d.vError}
                </p>
              )}
              <Field name="verifyNote">
                <FieldLabel>核验备注（可选）</FieldLabel>
                <Textarea
                  rows={2}
                  value={d.vNote}
                  disabled={s.verifying}
                  onValueChange={(vNote) => setD({ vNote })}
                  placeholder="例如：已核对最新生产配置与接口契约"
                />
              </Field>
              <Field name="verifyCommitMsg">
                <FieldLabel>提交说明（可选）</FieldLabel>
                <Inp.Input
                  value={d.vCommitMsg}
                  disabled={s.verifying}
                  onValueChange={(vCommitMsg) => setD({ vCommitMsg })}
                  placeholder="留空则自动生成核验提交记录"
                />
              </Field>
              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={s.verifying}
                  onClick={() =>
                    setD({ vOpen: false, vExpectedVersionHash: undefined })
                  }
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    s.verifying ||
                    (!d.vConflict && stage === "expired" && !d.vAfter)
                  }
                  data-agent-confirm={
                    d.vConflict
                      ? undefined
                      : d.vPublish
                        ? `核验并发布文档「${pg?.title ?? ""}」`
                        : `核验文档「${pg?.title ?? ""}」`
                  }
                >
                  {d.vConflict
                    ? "加载最新版本"
                    : s.verifying
                      ? "核验中…"
                      : d.vPublish
                        ? "核验并发布"
                        : "确认核验"}
                </Button>
              </div>
            </form>
          </Dlg.DialogContent>
        </Dlg.Dialog>

        <WikiHistoryDrawer
          open={d.hOpen && !kbForbidden}
          pagePath={pg?.path ?? ""}
          revisions={revisions}
          historyError={historyError}
          loadingHistory={loadingHistory}
          fromSha={activeFromSha}
          toSha={activeToSha}
          diff={diff}
          diffError={diffError}
          loadingDiff={loadingDiff}
          onOpenChange={(hOpen) => setD({ hOpen })}
          onSelectFromSha={(fromSha) =>
            setDiffSelection((prev) => ({
              path: historyPath,
              fromSha,
              toSha: prev.path === historyPath ? prev.toSha : "",
            }))
          }
          onSelectToSha={(toSha) =>
            setDiffSelection((prev) => ({
              path: historyPath,
              fromSha: prev.path === historyPath ? prev.fromSha : "",
              toSha,
            }))
          }
        />

        <SourceChunkDrawer
          config={config}
          kbId={kb.id}
          sourceId={kbForbidden ? null : (s.chunk?.sourceId ?? null)}
          initialSource={
            !kbForbidden && s.chunk
              ? (sources.find((x) => x.id === s.chunk?.sourceId) ?? null)
              : null
          }
          highlightLines={kbForbidden ? null : s.chunk?.highlightLines}
          onKbAccessDenied={handleKbAccessDenied}
          onClose={() => set({ chunk: null })}
        />
      </div>
    </PageShell>
  );
}
