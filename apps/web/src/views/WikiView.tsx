import { useQuery, useQueryClient } from "@tanstack/react-query";
import { publicationState, DOMAIN_TAG } from "@okf-kb/shared";
import {
  LocalMiniGraph,
  type MiniGraphNeighbor,
} from "@/components/LocalMiniGraph";
import { buildWikiTree, flattenWikiTree } from "@/lib/kb-tree";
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
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import * as api from "@/api";
import {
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
import * as AD from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import * as Dlg from "@/components/ui/dialog";
import * as Menu from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import * as Inp from "@/components/ui/input";
import * as Resiz from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import * as Seg from "@/components/ui/segmented-control";
import { Separator } from "@/components/ui/separator";
import * as Sht from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import * as Tab from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import * as Tip from "@/components/ui/tooltip";
import { WikiHistoryDrawer } from "@/components/WikiHistoryDrawer";
import { useAuth, usePermissions } from "@/lib/auth-context";
import { useUnsavedChanges } from "@/lib/unsaved";
import { cn, formatShortcut } from "@/lib/utils";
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
const suggestDocPath = (title: string) => {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return `docs/${slug || "untitled"}.md`;
};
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
  toc: "flex w-full cursor-pointer items-center border-l-[1.5px] border-transparent py-1.5 pl-3 pr-2 text-left text-[13px] leading-snug font-normal text-muted-foreground outline-none transition-[border-color,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
  tocOn:
    "border-l-[1.5px] border-primary font-medium text-accent-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground",
  rel: "flex w-full cursor-pointer items-center rounded-[6px] px-2 py-1.5 text-left text-[13px] font-normal text-muted-foreground outline-none transition-[background-color,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
  ver: "h-6 px-2 text-[12px] font-medium text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  nav: "group flex w-full cursor-pointer flex-col gap-1.5 rounded-[8px] py-2 outline-none transition-[color] duration-[140ms] ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-4 focus-visible:outline-[var(--ring)]",
  xBtn: "inline-flex size-7 cursor-pointer items-center justify-center rounded-[7px] text-muted-foreground outline-none transition-[transform,scale,background-color,color] duration-[140ms] ease-[var(--ease-out)] active:scale-[0.97] motion-reduce:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground focus-visible:shadow-[inset_0_0_0_1.5px_var(--ring)]",
  row: "flex items-center gap-2 rounded-[6px] px-1.5 py-2 text-[13px]",
  rowC: "w-full cursor-pointer text-left text-foreground/85 transition-[background-color,color,opacity] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  chip: "inline-flex max-w-full items-center gap-1 rounded-[6px] border border-border-subtle bg-surface-subtle/70 px-1.5 py-0.5 text-[12px]",
  chipC:
    "cursor-pointer text-foreground/85 transition-[background-color,border-color,color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  mLnk: "cursor-pointer bg-transparent p-0 text-[13px] tabular-nums text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground",
  dLnk: "inline-flex cursor-pointer items-center gap-1 bg-transparent p-0 text-[13px] font-medium tabular-nums text-warn [@media(hover:hover)_and_(pointer:fine)]:hover:underline",
};

const INIT_S = {
  inspector: true,
  sheetInspector: false,
  tab: "outline" as "outline" | "provenance",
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
          click ? "text-foreground/75" : "text-muted-foreground",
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
        <span className="shrink-0 text-[12px] text-muted-foreground">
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

function InspectorSheet(p: {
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
  const canWrite = hasPermission("page:write");
  const { askDrawerOpen, setAskPageContext, navigateKbView } = useShell();
  const queryClient = useQueryClient();
  const [s, set] = useReducer(patch<typeof INIT_S>, undefined, () => ({
    ...INIT_S,
    pathKbId: kb.id,
    path: requestedPath ?? "",
    scrollTarget: requestedSection,
    spy: requestedSection,
  }));
  const activePath = s.pathKbId === kb.id ? s.path : (requestedPath ?? "");
  const inlineInspector = !askDrawerOpen;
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
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createPath, setCreatePath] = useState("");
  const [createPathEdited, setCreatePathEdited] = useState(false);
  const [createBody, setCreateBody] = useState("");
  const [createError, setCreateError] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editMode, setEditMode] = useState<"edit" | "preview">("edit");
  const [editBaseMarkdown, setEditBaseMarkdown] = useState("");
  const [editBaseVersionHash, setEditBaseVersionHash] = useState("");
  const [editDraft, setEditDraft] = useState("");
  const [editCommitMsg, setEditCommitMsg] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editReloading, setEditReloading] = useState(false);
  const [editConflict, setEditConflict] = useState(false);
  const [editError, setEditError] = useState("");
  const [pendingNav, setPendingNav] = useState<{
    targetPath: string;
    section?: string;
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const handledDeniedAtRef = useRef<Map<string, number>>(new Map());
  const prevKbAccessDeniedRef = useRef(Boolean(kbAccessDenied));

  const editDirty = editing && editDraft !== editBaseMarkdown;
  useUnsavedChanges(editDirty ? "文档正文" : null);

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
    setEditing(false);
    setPendingNav(null);
    setCreateOpen(false);
    setDeleteOpen(false);
    onKbAccessDeniedRef.current?.();
  }, [kbScope]);

  const runNotify = async (fn: () => Promise<void>, fb: string) => {
    try {
      await fn();
    } catch (e) {
      onNotify(errMsg(e, fb), "error");
    }
  };

  useEffect(() => {
    if (inlineInspector) set({ sheetInspector: false });
  }, [inlineInspector]);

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
  const pageTypes = useMemo(
    () =>
      new Map(pages.map((p) => [norm(p.path).replace(/\.md$/i, ""), p.type])),
    [pages],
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

  const orderedPages = useMemo(
    () => flattenWikiTree(buildWikiTree(pages)),
    [pages],
  );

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
      chunk: null,
    });
    setD(INIT_D);
    setDiffSelection({ path: "", fromSha: "", toSha: "" });
    setEditing(false);
    setPendingNav(null);
    setCreateOpen(false);
    setDeleteOpen(false);
  }, [kb.id, requestedSection]);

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
          : { tab: "provenance", sheetInspector: true },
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
    setEditing(false);
    setEditConflict(false);
    setEditError("");
    setPendingNav(null);
    setDeleteOpen(false);
    setDeleteError("");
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
  }, [pg, tocItems, s.scrollTarget]);

  const displayClaims = pg ? normalizeClaims(claims, issues, pg.path) : [];
  const pageDriftCount = pg
    ? issues.filter((i) => norm(i.page) === norm(pg.path)).length
    : 0;

  const curNode = pg
    ? graphNodes.get(norm(pg.path).replace(/\.md$/i, ""))
    : undefined;
  const isSectionIndex = (id: string) =>
    pageTypes.get(norm(id).replace(/\.md$/i, ""))?.toLowerCase() ===
      "section" || /(?:^|\/)index(?:\.md)?$/i.test(norm(id));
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
          curNode.links.filter((id) => !isSectionIndex(id)).map(toRel),
          <I.ArrowUpRight
            key="l"
            size={12}
            className="text-muted-foreground"
            aria-hidden
          />,
        ] as const,
        [
          "backlinks",
          "反向引用",
          curNode.backlinks.filter((id) => !isSectionIndex(id)).map(toRel),
          <I.ArrowDownLeft key="b" size={12} className="text-ok" aria-hidden />,
        ] as const,
      ].filter((g) => g[2].length > 0)
    : [];

  const scrollToHeading = (slug: string) => {
    set({ spy: slug, scrollTarget: slug, sheetInspector: false });
    const el = readerRef.current?.querySelector<HTMLElement>(
      `[id="${CSS.escape(slug)}"]`,
    );
    if (!el) return;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    el.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "start",
    });
    el.classList.add("md-anchor-highlight");
    window.setTimeout(() => el.classList.remove("md-anchor-highlight"), 1800);
  };

  const openProv = () =>
    set(
      inlineInspector
        ? { tab: "provenance", inspector: true }
        : { tab: "provenance", sheetInspector: true },
    );
  const executeNav = (targetPath: string, section?: string) => {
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
      sheetInspector: false,
    });
    if (!section) {
      const reduced = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      readerRef.current?.scrollTo({
        top: 0,
        behavior: reduced ? "auto" : "smooth",
      });
    }
  };
  const nav = (targetPath: string, section?: string) => {
    const clean = norm(targetPath);
    if (
      editing &&
      editDirty &&
      !md.isRawPath(clean) &&
      (!pg || norm(pg.path) !== clean)
    ) {
      setPendingNav({ targetPath, section });
      return;
    }
    executeNav(targetPath, section);
  };
  const confirmDiscardAndNav = () => {
    const next = pendingNav;
    setPendingNav(null);
    setEditing(false);
    setEditConflict(false);
    setEditError("");
    setEditCommitMsg("");
    if (next) executeNav(next.targetPath, next.section);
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

  const openCreateDialog = () => {
    setCreateTitle("");
    setCreatePath("");
    setCreatePathEdited(false);
    setCreateBody("");
    setCreateError("");
    setCreateOpen(true);
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const title = createTitle.trim();
    if (!title || creating) return;
    const rawPath = (createPath.trim() || suggestDocPath(title))
      .replace(/^(?:\.\/|\/)+/, "")
      .trim();
    if (!rawPath) {
      setCreateError("请输入有效的文档路径");
      return;
    }
    const targetPath = rawPath.toLowerCase().endsWith(".md")
      ? rawPath
      : `${rawPath}.md`;
    if (pages.some((item) => norm(item.path) === norm(targetPath))) {
      setCreateError("该路径已存在，请修改文档路径");
      return;
    }
    const body = createBody.trim() ? createBody : `# ${title}\n\n`;
    const markdown = `---\ntitle: ${JSON.stringify(title)}\ntype: Guide\nstatus: draft\n---\n\n${body}`;
    setCreating(true);
    setCreateError("");
    try {
      const res = await api.upsertPageContent(config, kb.id, {
        path: targetPath,
        markdown,
        commitMessage: "Create page via web",
      });
      const createdPath = res.page.path;
      queryClient.setQueryData(qk.pageContent(config, kb.id, createdPath), {
        page: res.page,
        validation: res.validation,
      });
      setCreateOpen(false);
      setEditing(false);
      reqPathRef.current = createdPath;
      set({
        pathKbId: kb.id,
        path: createdPath,
        scrollTarget: undefined,
        spy: undefined,
        sheetInspector: false,
      });
      onPathRef.current?.(createdPath, res.page.title);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbPages(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageContents(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageLinks(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbClaimIssues(config, kb.id),
        }),
        onPagesChanged(),
      ]);
      onNotify("已创建文档", "success");
    } catch (err) {
      setCreateError(errMsg(err, "创建文档失败"));
    } finally {
      setCreating(false);
    }
  };

  const openEdit = () => {
    if (!pg || auxiliary || !canWrite) return;
    setD({ hOpen: false });
    setEditBaseMarkdown(pg.markdown);
    setEditBaseVersionHash(pg.versionHash);
    setEditDraft(pg.markdown);
    setEditCommitMsg("");
    setEditMode("edit");
    setEditConflict(false);
    setEditError("");
    setEditing(true);
  };

  const cancelEdit = () => {
    if (editSaving || editReloading) return;
    setEditing(false);
    setEditConflict(false);
    setEditError("");
    setEditCommitMsg("");
    setPendingNav(null);
  };

  const handleReloadLatest = async () => {
    if (!pg || editSaving || editReloading) return;
    const editTargetPath = pg.path;
    setEditReloading(true);
    setEditError("");
    try {
      const fresh = await queryClient.fetchQuery({
        ...pageContentQuery(config, kb.id, editTargetPath),
        staleTime: 0,
      });
      if (norm(curPathRef.current) !== norm(editTargetPath)) return;
      await Promise.all([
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
      setEditBaseMarkdown(fresh.page.markdown);
      setEditBaseVersionHash(fresh.page.versionHash);
      setEditDraft(fresh.page.markdown);
      setEditCommitMsg("");
      setEditConflict(false);
      setEditError("");
      onNotify("已加载最新版本", "info");
    } catch (err) {
      setEditError(errMsg(err, "重新加载最新版本失败"));
    } finally {
      setEditReloading(false);
    }
  };

  const handleSaveEdit = async (force: boolean) => {
    if (
      !pg ||
      editSaving ||
      editReloading ||
      (!force && (!editDirty || editConflict))
    )
      return;
    const editTargetPath = pg.path;
    setEditSaving(true);
    setEditError("");
    if (force) setEditConflict(false);
    try {
      await api.upsertPageContent(
        config,
        kb.id,
        {
          path: editTargetPath,
          markdown: editDraft,
          ...(editCommitMsg.trim()
            ? { commitMessage: editCommitMsg.trim() }
            : {}),
          ...(force ? { force: true } : {}),
        },
        force ? { force: true } : { ifMatch: editBaseVersionHash },
      );
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbPageContents(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPages(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.pageHistory(config, kb.id, editTargetPath),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageLinks(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbClaimIssues(config, kb.id),
        }),
        onPagesChanged(),
      ]);
      setEditing(false);
      setEditConflict(false);
      setEditError("");
      setEditCommitMsg("");
      onNotify("已保存文档", "success");
    } catch (err) {
      if (!force && err instanceof api.ApiClientError && err.status === 412) {
        setEditConflict(true);
        setEditError("");
        void queryClient.invalidateQueries({
          queryKey: qk.pageContent(config, kb.id, editTargetPath),
        });
      } else {
        setEditError(errMsg(err, "保存文档失败"));
      }
    } finally {
      setEditSaving(false);
    }
  };

  const saveShortcutRef = useRef({
    canSave: false,
    save: () => {},
  });
  saveShortcutRef.current = {
    canSave: editDirty && !editSaving && !editReloading && !editConflict,
    save: () => void handleSaveEdit(false),
  };

  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "s"
      ) {
        e.preventDefault();
        if (saveShortcutRef.current.canSave) {
          saveShortcutRef.current.save();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing]);

  const handleDeletePage = async () => {
    if (!pg || deleting) return;
    const targetPath = pg.path;
    const remaining = orderedPages.filter((p) => p.path !== targetPath);
    const nextTarget =
      (curIdx >= 0
        ? (orderedPages[curIdx + 1] ?? orderedPages[curIdx - 1])
        : null
      )?.path ??
      remaining[0]?.path ??
      "";
    setDeleting(true);
    setDeleteError("");
    try {
      await api.deletePageContent(config, kb.id, targetPath);
      setDeleteOpen(false);
      setEditing(false);
      reqPathRef.current = nextTarget || undefined;
      set({
        pathKbId: kb.id,
        path: nextTarget,
        scrollTarget: undefined,
        spy: undefined,
        sheetInspector: false,
      });
      onPathRef.current?.(nextTarget);
      queryClient.removeQueries({
        queryKey: qk.pageContent(config, kb.id, targetPath),
      });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: qk.kbPages(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageContents(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbPageLinks(config, kb.id),
        }),
        queryClient.invalidateQueries({
          queryKey: qk.kbClaimIssues(config, kb.id),
        }),
        onPagesChanged(),
      ]);
      onNotify("已删除文档", "success");
    } catch (err) {
      setDeleteError(errMsg(err, "删除文档失败"));
    } finally {
      setDeleting(false);
    }
  };

  const handleRollback = async (revisionSha: string) => {
    if (!pg) return;
    await api.rollbackPage(config, kb.id, {
      path: pg.path,
      revisionSha,
    });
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
    setDiffSelection({ path: pg.path, fromSha: "", toSha: "" });
    setEditing(false);
    onNotify("已回滚到选定版本", "success");
  };

  const openHistory = () => {
    if (!pg || editing) return;
    setDiffSelection({ path: pg.path, fromSha: "", toSha: "" });
    setD({ hOpen: true });
  };

  const miniNeighbors: MiniGraphNeighbor[] = curNode
    ? [
        ...curNode.links
          .filter((id) => !isSectionIndex(id))
          .map((id) => {
            const target = ensureMd(norm(id));
            return {
              id: target,
              label:
                graphNodes.get(id)?.title ??
                graphNodes.get(norm(id))?.title ??
                id,
              direction: "out" as const,
              onSelect: () => nav(target),
            };
          }),
        ...curNode.backlinks
          .filter((id) => !isSectionIndex(id))
          .map((id) => {
            const target = ensureMd(norm(id));
            return {
              id: target,
              label:
                graphNodes.get(id)?.title ??
                graphNodes.get(norm(id))?.title ??
                id,
              direction: "in" as const,
              onSelect: () => nav(target),
            };
          }),
      ]
    : [];

  const showMiniGraph = miniNeighbors.length >= 2;
  const showToc = tocItems.length > 0;
  const showRelated =
    relatedGroups.length > 0 &&
    (miniNeighbors.length < 2 || miniNeighbors.length > 8);
  const hasGenerator = Boolean(pg?.generated?.by?.trim());
  const showMeta = hasGenerator || Boolean(pg?.tags.length);

  const [provDot, provTxt, provLabel] = pageDriftCount
    ? ["bg-warn-dot", "font-medium text-warn", `${pageDriftCount} 项待更新`]
    : stage === "expired"
      ? ["bg-warn-dot", "text-warn", pg?.scenario ? "场景待复核" : "到期待复核"]
      : pg?.trustTier === "human-reviewed"
        ? ["bg-ok-dot", "font-medium text-ok", "已核验"]
        : ["bg-muted-foreground", "text-muted-foreground", "待核验"];

  const hasBanner = Boolean(listRefreshError || pageRefreshError);
  const inspectorPanel = pg ? (
    <Tab.Tabs
      value={s.tab}
      onValueChange={(v) =>
        (v === "outline" || v === "provenance") && set({ tab: v })
      }
      className="flex h-full min-h-0 flex-col border-l border-border-subtle/70 bg-surface"
    >
      <div className="flex h-11 shrink-0 items-center border-b border-border-subtle/70 px-3">
        <Tab.TabsList variant="underline" className="gap-1">
          <Tab.TabsTab
            variant="underline"
            value="outline"
            className="px-2.5 text-[13px]"
          >
            <I.ListTree size={12} aria-hidden />
            大纲
          </Tab.TabsTab>
          <Tab.TabsTab
            variant="underline"
            value="provenance"
            className="px-2.5 text-[13px]"
          >
            <I.ShieldCheck size={12} aria-hidden />
            <span>依据</span>
            {(displayClaims.length > 0 || pg.sources.length > 0) && (
              <span className="font-mono text-[12px] tabular-nums text-muted-foreground">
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
          className="flex flex-col gap-5 px-4 py-5"
        >
          {showMiniGraph && (
            <LocalMiniGraph
              center={{ id: ensureMd(norm(pg.path)), label: pg.title }}
              neighbors={miniNeighbors}
              fullGraphLabel="打开知识图谱"
              onOpenFullGraph={() => navigateKbView("graph")}
            />
          )}
          {showToc && (
            <>
              {showMiniGraph && <Separator className="bg-border-subtle/70" />}
              <div className="flex flex-col gap-2">
                <div className="text-[12px] font-medium text-muted-foreground">
                  本页目录
                </div>
                <nav
                  aria-label="文档章节大纲"
                  className="flex flex-col border-l border-border-subtle/80"
                >
                  {tocItems.map((item) => (
                    <button
                      key={item.slug}
                      type="button"
                      className={cn(
                        "-ml-px",
                        C.toc,
                        item.depth === 3 && "pl-5 text-[12px]",
                        s.spy === item.slug && C.tocOn,
                      )}
                      onClick={() => scrollToHeading(item.slug)}
                    >
                      <span className="line-clamp-2">{item.text}</span>
                    </button>
                  ))}
                </nav>
              </div>
            </>
          )}
          {showRelated && (
            <>
              {(showMiniGraph || showToc) && (
                <Separator className="bg-border-subtle/70" />
              )}
              <div className="flex flex-col gap-3">
                {relatedGroups.map(([key, label, items, icon]) => (
                  <div key={key} className="flex flex-col gap-1">
                    <div className="flex items-center gap-1 text-[12px] font-medium text-muted-foreground">
                      {icon}
                      <span>
                        {label} ({items.length})
                      </span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={C.rel}
                          onClick={() => nav(item.path)}
                        >
                          <span className="truncate" title={item.title}>
                            {item.title}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
          {showMeta && (
            <>
              {(showMiniGraph || showToc || showRelated) && (
                <Separator className="bg-border-subtle/70" />
              )}
              <div className="flex flex-col gap-2.5 text-[12px]">
                {hasGenerator && (
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span>整理方式</span>
                    <span className="font-medium tabular-nums text-foreground">
                      {md.humanizeGenerator(pg.generated?.by)}
                    </span>
                  </div>
                )}
                {pg.tags.length > 0 && (
                  <div
                    className={cn(
                      "flex flex-wrap gap-1.5",
                      hasGenerator && "pt-1",
                    )}
                  >
                    {pg.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-full bg-surface-subtle px-2.5 py-0.5 text-[12px] text-muted-foreground"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </Tab.TabsPanel>

        <Tab.TabsPanel
          value="provenance"
          className="flex flex-col gap-4 px-4 py-5"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle/70 pb-3">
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
            <div className="flex flex-col gap-2 border-b border-border-subtle/70 pb-3.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold tabular-nums text-foreground">
                <I.Link2
                  size={12}
                  className="text-muted-foreground"
                  aria-hidden
                />
                <span>引用原始资料 ({pg.sources.length})</span>
              </div>
              <div className="flex flex-col divide-y divide-border-subtle/70">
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
                当前文档尚无引用依据，更新资料后将自动提取。
              </p>
            ) : (
              <div className="flex flex-col divide-y divide-border-subtle/70">
                {displayClaims.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-col gap-2 py-3 first:pt-1"
                  >
                    <p className="m-0 text-[13px] leading-relaxed text-foreground">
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
      className={cn(
        "@container h-full min-h-0 min-w-0 flex-1 overflow-y-auto scroll-pt-16 bg-surface",
        !hasBanner && "pt-11",
      )}
    >
      {pg && auxiliary ? (
        <article className="mx-auto max-w-[700px] px-10 py-12">
          <div className="mb-6 flex flex-wrap items-center gap-2 border-b border-border-subtle/70 pb-4">
            <Badge variant="secondary">
              {md.isRawPath(pg.path) ? "知识包原文" : "知识包文件"} · 只读
            </Badge>
            <span className="break-all font-mono text-[12px] text-muted-foreground">
              {pg.path}
            </span>
          </div>
          <pre className="whitespace-pre-wrap font-mono text-[13px] leading-6 text-foreground [overflow-wrap:anywhere]">
            {pg.markdown}
          </pre>
        </article>
      ) : (
        pg && (
          <article className="mx-auto max-w-[700px] px-10 py-12">
            <header className="mb-8 border-b border-border-subtle/70 pb-6">
              <h1 className="m-0 text-[28px] font-bold leading-[1.2] tracking-[-0.03em] text-foreground wrap-anywhere">
                {pg.title}
              </h1>
              {pg.description && !hideDupDesc && (
                <p className="m-0 mt-3 text-[15px] leading-relaxed text-text-secondary">
                  {pg.description}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-muted-foreground">
                {(() => {
                  const tier: T.OkfTrustTier = pg.trustTier ?? "unverified";
                  const [lbl] = TRUST_META[tier];
                  return (
                    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          tier === "human-reviewed"
                            ? "bg-ok-dot"
                            : tier === "machine-confirmed"
                              ? "bg-foreground/55"
                              : "bg-muted-foreground/45",
                        )}
                      />
                      <span>{lbl}</span>
                    </span>
                  );
                })()}
                {stage === "expired" && (
                  <>
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
                    <span className="inline-flex items-center gap-1 text-[13px] font-medium text-warn">
                      <I.AlertTriangle size={12} aria-hidden />
                      已到期，需复核
                    </span>
                  </>
                )}
                {stage !== "expired" && pg.staleAfterMs !== undefined && (
                  <>
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
                    <time
                      className="tabular-nums"
                      title={new Date(pg.staleAfterMs).toISOString()}
                    >
                      复核日期{" "}
                      {new Date(pg.staleAfterMs).toISOString().slice(0, 10)}
                    </time>
                  </>
                )}
                <span aria-hidden className="text-border-strong">
                  ·
                </span>
                {pg.scenario || pg.tags.includes(DOMAIN_TAG) ? (
                  <Button
                    variant="link"
                    size="xs"
                    className="h-auto p-0 text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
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
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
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
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
                    <span className="tabular-nums">
                      更新于{" "}
                      {md.formatRelativeTime(
                        pg.generated?.at ?? pg.verified[0]?.at,
                      )}
                    </span>
                  </>
                )}
                {(displayClaims.length > 0 || pg.sources.length > 0) && (
                  <>
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
                    <button type="button" onClick={openProv} className={C.mLnk}>
                      {displayClaims.length
                        ? `${displayClaims.length} 条依据`
                        : `${pg.sources.length} 份参考资料`}
                    </button>
                  </>
                )}
                {pageDriftCount > 0 && (
                  <>
                    <span aria-hidden className="text-border-strong">
                      ·
                    </span>
                    <button type="button" onClick={openProv} className={C.dLnk}>
                      <span
                        className="size-1.5 rounded-full bg-warn-dot"
                        aria-hidden
                      />
                      {pageDriftCount} 项待更新
                    </button>
                  </>
                )}
                {canVerify &&
                  (pageDriftCount > 0 ||
                    stage === "expired" ||
                    pg.trustTier !== "human-reviewed") && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={s.verifying}
                      onClick={openVerifyDialog}
                      className="shrink-0 bg-surface @min-[440px]:ml-auto"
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
              {pg.supersededBy && (
                <div className="mt-4 flex flex-wrap items-center gap-1.5 rounded-[8px] border border-warn-border bg-warn-bg px-3 py-2 text-[12px] text-warn">
                  <I.AlertTriangle size={12} className="shrink-0" aria-hidden />
                  <span>该文档已被替代，推荐查看最新权威页：</span>
                  <button
                    type="button"
                    onClick={() => nav(pg.supersededBy ?? "")}
                    className="cursor-pointer font-mono font-medium text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
                  >
                    {pg.supersededBy}
                  </button>
                </div>
              )}
              {aliases.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-[12px] text-muted-foreground">
                    别名
                  </span>
                  {aliases.map((al) => (
                    <span
                      key={al}
                      className="rounded-full bg-surface-subtle px-2.5 py-0.5 text-[12px] text-muted-foreground"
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
                className="mt-14 grid grid-cols-2 gap-8 border-t border-border-subtle/70 pt-6"
              >
                {[prevPage, nextPage].map((page, i) =>
                  page ? (
                    <button
                      key={i}
                      type="button"
                      className={cn(
                        C.nav,
                        i === 0
                          ? "items-start text-left"
                          : "items-end text-right",
                      )}
                      onClick={() => nav(page.path)}
                    >
                      <span className="inline-flex items-center gap-1 text-[12px] font-normal text-muted-foreground transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground">
                        {i === 0 && (
                          <I.ArrowLeft
                            size={13}
                            className="transition-[transform,translate] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:-translate-x-0.5"
                            aria-hidden
                          />
                        )}
                        {i === 0 ? "上一篇" : "下一篇"}
                        {i === 1 && (
                          <I.ArrowRight
                            size={13}
                            className="transition-[transform,translate] duration-[160ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5"
                            aria-hidden
                          />
                        )}
                      </span>
                      <span
                        className="w-full truncate text-[15px] font-medium tracking-[-0.01em] text-foreground/85 transition-[color] duration-[140ms] ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-foreground"
                        title={page.title}
                      >
                        {page.title}
                      </span>
                    </button>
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

  const inlineEditor =
    pg && !auxiliary ? (
      <div
        className={cn(
          "flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface",
          !hasBanner && "pt-11",
        )}
      >
        <div className="shrink-0">
          <div className="apple-glass border-b border-border-subtle/70 px-6 py-2">
            <div className="mx-auto flex w-full max-w-[760px] items-center justify-between gap-3">
              <Seg.SegmentedControl
                className="h-8"
                value={editMode}
                onValueChange={(v) =>
                  (v === "edit" || v === "preview") && setEditMode(v)
                }
              >
                <Seg.SegmentedControlItem value="edit">
                  编辑
                </Seg.SegmentedControlItem>
                <Seg.SegmentedControlItem value="preview">
                  预览
                </Seg.SegmentedControlItem>
              </Seg.SegmentedControl>
              <div className="flex min-w-0 items-center gap-2">
                <Inp.Input
                  aria-label="变更说明"
                  className="h-8 w-52 border-border-subtle/80 bg-surface-subtle/60 text-[12px] shadow-none placeholder:text-muted-foreground/75 focus:bg-surface"
                  value={editCommitMsg}
                  disabled={editSaving || editReloading}
                  onValueChange={setEditCommitMsg}
                  placeholder="变更说明（可选）"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-text-secondary"
                  disabled={editSaving || editReloading}
                  onClick={cancelEdit}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  title={`保存修改 (${formatShortcut("S")})`}
                  disabled={
                    editSaving || editReloading || !editDirty || editConflict
                  }
                  onClick={() => void handleSaveEdit(false)}
                >
                  {editSaving ? "保存中…" : "保存"}
                </Button>
              </div>
            </div>
          </div>
          {editConflict ? (
            <div
              role="alert"
              className="border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn"
            >
              <div className="mx-auto flex w-full max-w-[760px] flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 wrap-anywhere">
                  文档已被其他人修改，请先核对最新内容或强制覆盖。
                  {editError ? `（${editError}）` : ""}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="h-6 shrink-0 bg-surface"
                    disabled={editSaving || editReloading}
                    onClick={() => void handleReloadLatest()}
                  >
                    {editReloading ? "加载中…" : "重新加载最新版本"}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    className="h-6 shrink-0"
                    disabled={editSaving || editReloading}
                    onClick={() => void handleSaveEdit(true)}
                  >
                    强制覆盖保存
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            editError && (
              <div
                role="alert"
                className="border-b border-err-border bg-err-bg px-6 py-2 text-[12px] text-err"
              >
                <div className="mx-auto w-full max-w-[760px] wrap-anywhere">
                  {editError}
                </div>
              </div>
            )
          )}
        </div>
        {editMode === "edit" ? (
          <div className="flex min-h-0 flex-1 flex-col px-10 py-6">
            <Textarea
              autoFocus
              aria-label="文档正文 Markdown"
              value={editDraft}
              disabled={editSaving || editReloading}
              onValueChange={setEditDraft}
              className="mx-auto min-h-0 w-full max-w-[760px] flex-1 resize-none rounded-[10px] border-border-subtle/70 bg-surface-subtle/25 p-5 font-mono text-[13px] leading-[1.7] shadow-none focus:border-[var(--ring)] focus:bg-surface focus:shadow-[0_0_0_3px_rgba(55,130,255,0.14)] [@media(hover:hover)_and_(pointer:fine)]:hover:border-border"
            />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <article className="mx-auto w-full max-w-[760px] px-10 py-10">
              <MarkdownView
                markdown={editDraft}
                currentPath={pg.path}
                sourceMap={sourceMap}
                sources={pg.sources}
                onOpenSource={openEvidence}
                onNavigateWiki={nav}
              />
            </article>
          </div>
        )}
      </div>
    ) : null;

  const inspVis = inlineInspector ? s.inspector : s.sheetInspector;
  const pathParts = pg ? norm(pg.path).split("/").filter(Boolean) : [];
  const folderPath = pathParts.slice(0, -1).join(" / ");
  const hasAuthorActions =
    canWrite &&
    !editing &&
    ((!listBlockingError && !kbForbidden) || (Boolean(pg) && !auxiliary));
  const hasUtilityActions =
    Boolean(pg) ||
    (!listBlockingError && !kbForbidden) ||
    Boolean(onToggleImmersive);

  const menuActions: [IconComp, string, () => void][] = pg
    ? [
        ...(canVerify
          ? ([[I.ShieldCheck, "重新核验", openVerifyDialog]] as [
              IconComp,
              string,
              () => void,
            ][])
          : []),
        [
          I.Copy,
          "复制文档路径",
          () =>
            void navigator.clipboard
              .writeText(pg.path)
              .then(() => onNotify(`已复制文档路径：${pg.path}`, "success"))
              .catch(() => onNotify("复制失败，请检查剪贴板权限", "error")),
        ],
        [
          I.Terminal,
          "复制 CLI 读取命令",
          () =>
            void navigator.clipboard
              .writeText(readPageCommand(pg.path, kb.id))
              .then(() => onNotify("已复制 CLI 读取命令", "success"))
              .catch(() => onNotify("复制失败，请检查剪贴板权限", "error")),
        ],
        [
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
    <PageShell className="relative">
      <header className="@container/navigation apple-glass absolute inset-x-0 top-0 z-20 flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border-subtle/70 px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-[13px] text-muted-foreground">
          <I.BookOpen
            size={13}
            className="shrink-0 text-muted-foreground/80"
            aria-hidden
          />
          {pg ? (
            <nav
              aria-label="文档路径"
              className="flex min-w-0 items-center gap-1.5 overflow-hidden"
            >
              {folderPath && (
                <>
                  <span
                    title={folderPath}
                    className="shrink-0 truncate text-muted-foreground @max-[480px]/navigation:hidden"
                  >
                    {folderPath}
                  </span>
                  <span
                    aria-hidden
                    className="shrink-0 text-border-strong @max-[480px]/navigation:hidden"
                  >
                    /
                  </span>
                </>
              )}
              <span
                title={pg.path}
                className="min-w-0 truncate font-medium text-foreground"
              >
                {pg.title}
              </span>
              {auxiliary && (
                <Badge variant="secondary" className="ml-1 shrink-0">
                  知识包文件
                </Badge>
              )}
            </nav>
          ) : (
            <span
              className="truncate font-medium text-text-secondary"
              title={kb.name}
            >
              {immersive ? kb.name : `${kb.name} · 文档`}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canWrite && !listBlockingError && !kbForbidden && !editing && (
            <IconBtn
              v="ghost"
              cls="text-text-secondary [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-hover [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              icon={I.Plus}
              sz={13}
              aria="新建文档"
              label={
                <span className="@max-[520px]/navigation:hidden">新建文档</span>
              }
              onClick={openCreateDialog}
            />
          )}
          {canWrite && pg && !auxiliary && !editing && (
            <IconBtn
              v="outline"
              cls="bg-surface"
              icon={I.Pencil}
              sz={12}
              aria="编辑正文"
              label={
                <span className="@max-[460px]/navigation:hidden">编辑正文</span>
              }
              onClick={openEdit}
            />
          )}
          {hasAuthorActions && hasUtilityActions && (
            <span
              aria-hidden
              className="mx-1 h-3.5 w-px shrink-0 bg-border-subtle"
            />
          )}
          {pg && (
            <IconBtn
              v="ghost"
              cls="text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
              icon={I.History}
              sz={13}
              aria="查看历史版本"
              dis={editing}
              label={
                <span className="@max-[460px]/navigation:hidden">历史</span>
              }
              onClick={openHistory}
            />
          )}
          {!listBlockingError && !kbForbidden && (
            <ToggleTip
              active={false}
              onClick={() => navigateKbView("graph")}
              label="查看知识图谱"
              tip="知识图谱"
              Icon={I.Network}
            />
          )}
          {pg && (
            <ToggleTip
              active={inspVis}
              onClick={() =>
                set(
                  inlineInspector
                    ? { inspector: !s.inspector }
                    : { sheetInspector: !s.sheetInspector },
                )
              }
              label={inspVis ? "收起大纲与依据" : "展开大纲与依据"}
              tip={inspVis ? "收起大纲与依据" : "展开大纲与依据"}
              Icon={inspVis ? I.PanelRightClose : I.PanelRightOpen}
            />
          )}
          {onToggleImmersive && (
            <ToggleTip
              active={immersive}
              onClick={onToggleImmersive}
              label={immersive ? "退出沉浸阅读" : "沉浸阅读"}
              tip={immersive ? "退出沉浸阅读" : "沉浸阅读"}
              Icon={immersive ? I.Minimize2 : I.Maximize2}
            />
          )}
          {pg && (
            <Menu.DropdownMenu>
              <Menu.DropdownMenuTrigger aria-label={`更多文档操作 ${pg.title}`}>
                <I.MoreHorizontal size={15} aria-hidden />
              </Menu.DropdownMenuTrigger>
              <Menu.DropdownMenuContent>
                {menuActions.map(([Icon, label, onSelect]) => (
                  <Menu.DropdownMenuItem key={label} onSelect={onSelect}>
                    <Icon size={13} aria-hidden />
                    {label}
                  </Menu.DropdownMenuItem>
                ))}
                {canWrite && (
                  <>
                    <Menu.DropdownMenuSeparator />
                    <Menu.DropdownMenuItem
                      destructive
                      onSelect={() => {
                        setDeleteError("");
                        setDeleteOpen(true);
                      }}
                    >
                      <I.Trash2 size={13} aria-hidden />
                      删除文档
                    </Menu.DropdownMenuItem>
                  </>
                )}
              </Menu.DropdownMenuContent>
            </Menu.DropdownMenu>
          )}
        </div>
      </header>

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-surface">
        {loadingPages && !pages.length && !pg ? (
          <div className="flex min-h-0 flex-1 flex-col pt-11">
            <PageLoading variant="list" label="正在加载文档" />
          </div>
        ) : (
          <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
            {listRefreshError && (
              <div
                role="alert"
                className="mt-11 flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-6 py-2 text-[12px] text-warn"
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
            {loadingPage ? (
              <div
                className={cn(
                  "mx-auto flex w-full max-w-[700px] flex-1 flex-col gap-4 px-10 py-12",
                  !hasBanner && "mt-11",
                )}
              >
                <Skeleton className="h-8 w-2/3" />
                <Skeleton className="h-4 w-5/6" />
                <div className="flex gap-2 pb-4">
                  <Skeleton className="h-4 w-16 rounded-full" />
                  <Skeleton className="h-4 w-24 rounded-full" />
                </div>
                {["w-full", "w-11/12", "w-4/5"].map((w) => (
                  <Skeleton key={w} className={`h-4 ${w}`} />
                ))}
                <Skeleton className="mt-4 h-36 w-full rounded-xl" />
              </div>
            ) : pageBlockingError ? (
              <PageState
                className={!hasBanner ? "pt-11" : undefined}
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
                className={!hasBanner ? "pt-11" : undefined}
                title={kbForbidden ? "无权访问文档目录" : "未能加载文档目录"}
                description={listBlockingError}
                retry={retryPages}
              />
            ) : !pg ? (
              <div
                className={cn(
                  "flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground",
                  !hasBanner && "pt-11",
                )}
              >
                <div
                  className="mb-1 flex size-10 items-center justify-center rounded-[10px] border border-border-subtle bg-surface-subtle text-muted-foreground"
                  aria-hidden
                >
                  <I.FileText size={18} />
                </div>
                <h3 className="m-0 text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                  {loadingPages
                    ? "正在加载文档…"
                    : pages.length
                      ? "选择一篇文档"
                      : "这个知识库还没有文档"}
                </h3>
                {!loadingPages && !pages.length && (
                  <>
                    <p className="m-0 max-w-md text-[13px] leading-relaxed">
                      可以直接创建文档，或导入已有资料自动整理成结构化知识。
                    </p>
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                      {canWrite && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={openCreateDialog}
                        >
                          <I.Plus size={14} aria-hidden />
                          新建文档
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant={canWrite ? "outline" : "default"}
                        size="sm"
                        onClick={() => onAddContent("sources")}
                      >
                        <I.Upload size={14} aria-hidden />
                        导入资料
                      </Button>
                    </div>
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="text-muted-foreground"
                      onClick={() => onAddContent("sync")}
                    >
                      数据源连接
                    </Button>
                  </>
                )}
              </div>
            ) : (
              <>
                {pageRefreshError && (
                  <div
                    role="alert"
                    className={cn(
                      "flex shrink-0 items-center justify-between gap-3 border-b border-warn-border bg-warn-bg px-6 py-2 text-[13px] text-warn",
                      !listRefreshError && "mt-11",
                    )}
                  >
                    <span className="min-w-0 truncate" title={pageRefreshError}>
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
                    {editing && inlineEditor ? inlineEditor : readerArticle}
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
                        <div
                          className={cn(
                            "h-full min-h-0 bg-surface",
                            !hasBanner && "pt-11",
                          )}
                        >
                          {inspectorPanel}
                        </div>
                      </Resiz.ResizablePanel>
                    </>
                  )}
                </Resiz.ResizablePanelGroup>
              </>
            )}
          </section>
        )}

        {!inlineInspector && pg && (
          <InspectorSheet
            open={s.sheetInspector}
            onOpenChange={(sheetInspector) => set({ sheetInspector })}
            side="right"
            cls="w-[340px] max-w-[90vw] gap-0 p-0"
            title="大纲与依据"
            desc="查看本页章节目录、关联文档与引用依据"
          >
            {inspectorPanel}
          </InspectorSheet>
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
                  data-autofocus=""
                  className="font-mono text-[12px]"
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
                <p className="text-[12px] leading-relaxed text-muted-foreground">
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
                    <span className="mt-1 block text-[12px] leading-relaxed text-muted-foreground">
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
              <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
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

        <Dlg.Dialog
          open={createOpen}
          onOpenChange={(o) => !creating && setCreateOpen(o)}
        >
          <Dlg.DialogBackdrop />
          <Dlg.DialogContent className="max-w-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <Dlg.DialogTitle>新建文档</Dlg.DialogTitle>
                <Dlg.DialogDescription className="mt-1">
                  在「{kb.name}」中直接创建一篇 Markdown 文档。
                </Dlg.DialogDescription>
              </div>
              <Dlg.DialogClose aria-label="关闭新建文档弹窗" className={C.xBtn}>
                <I.X size={15} aria-hidden />
              </Dlg.DialogClose>
            </div>
            <form className="flex flex-col gap-4" onSubmit={handleCreateSubmit}>
              <Field name="createDocTitle">
                <FieldLabel>文档标题</FieldLabel>
                <Inp.Input
                  autoFocus
                  data-autofocus=""
                  className="h-9"
                  value={createTitle}
                  disabled={creating}
                  onValueChange={(v) => {
                    setCreateTitle(v);
                    if (!createPathEdited) {
                      setCreatePath(v.trim() ? suggestDocPath(v) : "");
                    }
                    if (createError) setCreateError("");
                  }}
                  placeholder="例如：部署与运维指南"
                />
              </Field>
              <Field name="createDocPath">
                <FieldLabel>文档路径</FieldLabel>
                <Inp.Input
                  className="h-9 font-mono text-[12px]"
                  value={createPath}
                  disabled={creating}
                  onValueChange={(v) => {
                    setCreatePathEdited(true);
                    setCreatePath(v);
                    if (createError) setCreateError("");
                  }}
                  placeholder="docs/example.md"
                />
              </Field>
              <Field name="createDocBody">
                <FieldLabel>正文内容（Markdown）</FieldLabel>
                <Textarea
                  rows={8}
                  className="resize-none font-mono text-[13px] leading-relaxed"
                  value={createBody}
                  disabled={creating}
                  onValueChange={setCreateBody}
                  placeholder="留空则默认写入标题"
                />
              </Field>
              {createError && (
                <p role="alert" className="text-[13px] wrap-anywhere text-err">
                  {createError}
                </p>
              )}
              <div className="flex justify-end gap-2 border-t border-border-subtle pt-4">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={creating || !createTitle.trim()}
                >
                  {creating ? "创建中…" : "创建文档"}
                </Button>
              </div>
            </form>
          </Dlg.DialogContent>
        </Dlg.Dialog>

        <AD.AlertDialog
          open={Boolean(pendingNav)}
          onOpenChange={(o) => {
            if (!o) setPendingNav(null);
          }}
        >
          <AD.AlertDialogBackdrop />
          <AD.AlertDialogContent>
            <AD.AlertDialogTitle>有未保存的修改</AD.AlertDialogTitle>
            <AD.AlertDialogDescription>
              离开当前文档将放弃尚未保存的编辑内容，确定继续吗？
            </AD.AlertDialogDescription>
            <div className="flex justify-end gap-2">
              <AD.AlertDialogClose>继续编辑</AD.AlertDialogClose>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={confirmDiscardAndNav}
              >
                放弃修改
              </Button>
            </div>
          </AD.AlertDialogContent>
        </AD.AlertDialog>

        <AD.AlertDialog
          open={deleteOpen && Boolean(pg)}
          onOpenChange={(o) => !deleting && setDeleteOpen(o)}
        >
          <AD.AlertDialogBackdrop />
          <AD.AlertDialogContent>
            <AD.AlertDialogTitle>删除文档</AD.AlertDialogTitle>
            <AD.AlertDialogDescription>
              {`确定删除「${pg?.title ?? ""}」？此操作不可撤销。`}
            </AD.AlertDialogDescription>
            {deleteError && (
              <p
                role="alert"
                className="m-0 text-[13px] wrap-anywhere text-err"
              >
                {deleteError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <AD.AlertDialogClose disabled={deleting}>
                取消
              </AD.AlertDialogClose>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={deleting}
                onClick={() => void handleDeletePage()}
              >
                {deleting ? "删除中…" : "确认删除"}
              </Button>
            </div>
          </AD.AlertDialogContent>
        </AD.AlertDialog>

        <WikiHistoryDrawer
          open={d.hOpen && !kbForbidden && !editing}
          pagePath={pg?.path ?? ""}
          revisions={revisions}
          historyError={historyError}
          loadingHistory={loadingHistory}
          fromSha={activeFromSha}
          toSha={activeToSha}
          diff={diff}
          diffError={diffError}
          loadingDiff={loadingDiff}
          canWrite={canWrite}
          onRollback={canWrite && pg ? handleRollback : undefined}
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
