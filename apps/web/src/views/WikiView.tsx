import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  Edit3,
  Eye,
  FileCode2,
  FilePlus2,
  FileText,
  Folder,
  FolderInput,
  History,
  Link2,
  ListTree,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiClientError,
  checkDuplicatePages,
  deletePage,
  exportOkf,
  getClaims,
  getGraph,
  getPageContent,
  getPageDiff,
  getPageHistory,
  listPages,
  listSources,
  moveOkfPage,
  reconcilePageClaims,
  rollbackPage,
  savePageContent,
  verifyPage,
} from "@/api";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
import {
  parseEvidenceLineRange,
  SourceChunkDrawer,
  type SourceChunkHighlight,
} from "@/components/SourceChunkDrawer";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input, InputClear, InputGroup } from "@/components/ui/input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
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
import { WikiHistoryDrawer } from "@/components/WikiHistoryDrawer";
import { usePermissions } from "@/lib/auth-context";
import { lintOkfClientDraft } from "@/lib/okf-client-lint";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  Claim,
  DataSource,
  DuplicatePageCandidate,
  GroundingIssue,
  InspectedClaim,
  KnowledgeBase,
  OkfPage,
  OkfPageSummary,
  OkfValidationResult,
  PageClaims,
  PageDiff,
  PageRevision,
  WikiNode,
} from "@/types";
import {
  buildSourceDisplayMap,
  extractMarkdownToc,
  formatRelativeTime,
  humanizeGenerator,
  localizeOkfType,
  normalizeWikiPath,
  resolveSourceReference,
  stripFrontmatter,
} from "@/utils/markdown";

interface WikiViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  requestedPath?: string;
  requestedSection?: string;
  initialCreatePath?: string | null;
  onInitialCreatePathConsumed?: () => void;
  openProvenance?: boolean;
  modeSwitcher?: ReactNode;
  immersive?: boolean;
  onToggleImmersive?: () => void;
  onPathChange?: (path: string) => void;
  onSearchFullText?: (query: string) => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

interface TreeFolder {
  name: string;
  fullPath: string;
  folders: TreeFolder[];
  pages: OkfPageSummary[];
}

interface DisplayClaim {
  id: string;
  statement: string;
  evidence: string[];
  issue?: GroundingIssue;
}

type InspectorTab = "outline" | "provenance";
type EditLayoutMode = "edit" | "split" | "preview";

const OKF_PAGE_TYPES = [
  "Reference",
  "Guide",
  "Overview",
  "Architecture",
  "Concept",
  "Runbook",
].map((t) => ({ value: t, label: localizeOkfType(t) }));

const DEFAULT_PAGE_DIRS = ["architecture", "guides", "reference", "operations"];
const COMMIT_PRESETS = ["更新文档内容", "补充架构说明", "修正细节错误"];

function slugifyPageFilename(title: string): string {
  const cleaned = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || `page-${Date.now().toString(36).slice(-5)}`;
}

function buildPageTree(pages: OkfPageSummary[]): TreeFolder {
  const root: TreeFolder = { name: "", fullPath: "", folders: [], pages: [] };
  const folderMap = new Map<string, TreeFolder>([["", root]]);

  const ensureFolder = (folderPath: string): TreeFolder => {
    const existing = folderMap.get(folderPath);
    if (existing) return existing;
    const parts = folderPath.split("/");
    const name = parts[parts.length - 1];
    const parentPath = parts.slice(0, -1).join("/");
    const parent = ensureFolder(parentPath);
    const created: TreeFolder = {
      name,
      fullPath: folderPath,
      folders: [],
      pages: [],
    };
    parent.folders.push(created);
    folderMap.set(folderPath, created);
    return created;
  };

  for (const page of pages) {
    const clean = normalizeWikiPath(page.path);
    const slash = clean.lastIndexOf("/");
    const dir = slash === -1 ? "" : clean.slice(0, slash);
    ensureFolder(dir).pages.push(page);
  }

  const sortTree = (node: TreeFolder) => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.pages.sort((a, b) => {
      const aRoot = a.path === "quickstart.md" || a.path === "index.md" ? 0 : 1;
      const bRoot = b.path === "quickstart.md" || b.path === "index.md" ? 0 : 1;
      if (aRoot !== bRoot) return aRoot - bRoot;
      return a.path.localeCompare(b.path);
    });
    node.folders.forEach(sortTree);
  };
  sortTree(root);
  return root;
}

function collectFolderIds(folder: TreeFolder): string[] {
  const out: string[] = [];
  for (const sub of folder.folders) {
    out.push(`dir:${sub.fullPath}`);
    out.push(...collectFolderIds(sub));
  }
  return out;
}

function flattenOrderedPages(folder: TreeFolder): OkfPageSummary[] {
  const out: OkfPageSummary[] = [...folder.pages];
  for (const sub of folder.folders) {
    out.push(...flattenOrderedPages(sub));
  }
  return out;
}

function localizePageStatus(status?: string): string {
  if (!status) return "";
  const lower = status.trim().toLowerCase();
  if (lower === "draft") return "草稿";
  if (lower === "deprecated") return "已废弃";
  if (lower === "stable") return "正式版";
  return status;
}

function normalizeComparableSummary(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isDescriptionDuplicatedInBody(
  markdown: string,
  title: string,
  description?: string,
): boolean {
  const normDesc = normalizeComparableSummary(description ?? "");
  if (!normDesc) return false;

  let working = stripFrontmatter(markdown).replace(/^\n+/, "");
  const h1Match = /^#\s+([^\n]+)\n*/.exec(working);
  if (
    h1Match &&
    normalizeComparableSummary(h1Match[1]) === normalizeComparableSummary(title)
  ) {
    working = working.slice(h1Match[0].length).replace(/^\n+/, "");
  }

  const checkParagraph = (text: string): boolean => {
    const paraMatch = /^([^\n#>`*|-][^\n]*(?:\n[^\n#>`*|-][^\n]*)*)/.exec(text);
    if (!paraMatch) return false;
    const normPara = normalizeComparableSummary(paraMatch[1]);
    if (!normPara) return false;
    if (normPara === normDesc) return true;
    if (normDesc.length >= 12 && normPara.length >= 12) {
      return normPara.startsWith(normDesc) || normDesc.startsWith(normPara);
    }
    return false;
  };

  if (checkParagraph(working)) return true;

  const headingMatch = /^#{2,3}\s+[^\n]+\n+/.exec(working);
  if (headingMatch) {
    const afterHeading = working
      .slice(headingMatch[0].length)
      .replace(/^\n+/, "");
    return checkParagraph(afterHeading);
  }

  return false;
}

function sanitizeClaimStatement(statement: string): string {
  return statement
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDisplayClaims(
  raw: PageClaims | InspectedClaim[] | undefined,
  issues: GroundingIssue[],
  pagePath: string,
): DisplayClaim[] {
  const cleanTarget = normalizeWikiPath(pagePath);
  const issueByClaim = new Map<string, GroundingIssue>();
  for (const issue of issues) {
    if (normalizeWikiPath(issue.page) === cleanTarget) {
      issueByClaim.set(issue.claimId, issue);
    }
  }

  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => ({
      id: item.id,
      statement: item.statement,
      evidence: item.evidence,
      issue:
        issueByClaim.get(item.id) ??
        (item.issue
          ? {
              page: cleanTarget,
              kind: item.issue.kind,
              claimId: item.id,
              resources: item.issue.resources,
            }
          : undefined),
    }));
  }

  return (raw.claims ?? []).map((claim: Claim) => ({
    id: claim.id,
    statement: claim.statement,
    evidence: claim.evidence.map((ev) => ev.resource),
    issue: issueByClaim.get(claim.id),
  }));
}

function createNewPageTemplate(title: string, type: string): string {
  return `---
type: ${type}
title: ${title}
description: ${title} 的简要概述。
tags:
  - ${type.toLowerCase()}
status: draft
---

# ${title}

## 概述

在此描述核心概念、系统架构或操作规范。

## 详细说明

补充可验证的来源引用与相关概念页链接。
`;
}

export function WikiView({
  config,
  kb,
  requestedPath,
  requestedSection,
  initialCreatePath,
  onInitialCreatePathConsumed,
  openProvenance = false,
  modeSwitcher,
  immersive = false,
  onToggleImmersive,
  onPathChange,
  onSearchFullText,
  onNotify,
}: WikiViewProps) {
  const { hasPermission } = usePermissions(kb.workspaceId);
  const canWritePage = hasPermission("page:write");

  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true,
  );
  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [graphNodes, setGraphNodes] = useState<Map<string, WikiNode>>(
    () => new Map(),
  );
  const [loadingPages, setLoadingPages] = useState(true);
  const [treeFilter, setTreeFilter] = useState("");
  const [treeOpen, setTreeOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("outline");
  const [expandedDirs, setExpandedDirs] = useState<string[]>([]);

  const [selectedPath, setSelectedPath] = useState<string>("");
  const [scrollTargetSection, setScrollTargetSection] = useState<
    string | undefined
  >(undefined);
  const [spySection, setSpySection] = useState<string | undefined>(undefined);
  const [currentPage, setCurrentPage] = useState<OkfPage | null>(null);
  const [pageClaims, setPageClaims] = useState<
    PageClaims | InspectedClaim[] | undefined
  >(undefined);
  const [kbIssues, setKbIssues] = useState<GroundingIssue[]>([]);
  const [validation, setValidation] = useState<OkfValidationResult | undefined>(
    undefined,
  );
  const [loadingPage, setLoadingPage] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [mode, setMode] = useState<"read" | "edit">("read");
  const [editLayoutMode, setEditLayoutMode] = useState<EditLayoutMode>("split");
  const [draftMarkdown, setDraftMarkdown] = useState("");
  const [debouncedDraft, setDebouncedDraft] = useState("");
  const [draftLintOpen, setDraftLintOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveConflict, setSaveConflict] = useState<{
    message: string;
    currentVersionHash?: string;
  } | null>(null);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<
    (() => void) | null
  >(null);

  const [verifyingPage, setVerifyingPage] = useState(false);
  const [claimBusyId, setClaimBusyId] = useState<string | null>(null);
  const [addingClaimOpen, setAddingClaimOpen] = useState(false);
  const [newClaimStatement, setNewClaimStatement] = useState("");
  const [newClaimResource, setNewClaimResource] = useState("");
  const [chunkTarget, setChunkTarget] = useState<{
    sourceId: string;
    highlightLines: SourceChunkHighlight | null;
  } | null>(null);

  const [creatingPage, setCreatingPage] = useState(false);
  const [newPageTitle, setNewPageTitle] = useState("");
  const [newPageDir, setNewPageDir] = useState("__root__");
  const [newPageCustomPath, setNewPageCustomPath] = useState("");
  const [useCustomPath, setUseCustomPath] = useState(false);
  const [newPageType, setNewPageType] = useState("Reference");
  const [duplicateCandidates, setDuplicateCandidates] = useState<
    DuplicatePageCandidate[]
  >([]);

  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveTargetPath, setMoveTargetPath] = useState("");
  const [moveRewriteLinks, setMoveRewriteLinks] = useState(true);
  const [movingPage, setMovingPage] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<PageRevision[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [fromSha, setFromSha] = useState("");
  const [toSha, setToSha] = useState("");
  const [diff, setDiff] = useState<PageDiff | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [confirmDeletePageOpen, setConfirmDeletePageOpen] = useState(false);
  const [pendingRollbackRev, setPendingRollbackRev] =
    useState<PageRevision | null>(null);

  const readerScrollRef = useRef<HTMLDivElement | null>(null);
  const requestedPathRef = useRef(requestedPath);
  requestedPathRef.current = requestedPath;

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1024px)");
    const onChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
      if (event.matches) {
        setMobileTreeOpen(false);
        setMobileInspectorOpen(false);
      }
    };
    setIsDesktop(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const isEditing = mode === "edit";
  const draftWarnings = useMemo(
    () => (isEditing ? lintOkfClientDraft(draftMarkdown) : []),
    [isEditing, draftMarkdown],
  );

  const isDirty =
    isEditing && currentPage !== null && draftMarkdown !== currentPage.markdown;

  const runWithDirtyGuard = useCallback(
    (action: () => void) => {
      if (isDirty) {
        setPendingDiscardAction(() => action);
        return;
      }
      action();
    },
    [isDirty],
  );

  useEffect(() => {
    if (mode !== "edit") {
      setDebouncedDraft(draftMarkdown);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setDebouncedDraft(draftMarkdown);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [draftMarkdown, mode]);

  useEffect(() => {
    if (!isDirty) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const loadPagesList = useCallback(async () => {
    setLoadingPages(true);
    try {
      const [pageList, claimsData, graphData, sourceList] = await Promise.all([
        listPages(config, kb.id),
        getClaims(config, kb.id).catch(() => ({ pages: {}, issues: [] })),
        getGraph(config, kb.id).catch(() => null),
        listSources(config, kb.id).catch((): DataSource[] => []),
      ]);
      setPages(pageList);
      setSources(sourceList);
      setKbIssues(claimsData.issues ?? []);
      setGraphNodes(
        new Map((graphData?.nodes ?? []).map((node) => [node.id, node])),
      );
      setExpandedDirs(collectFolderIds(buildPageTree(pageList)));
      const initialRequested = requestedPathRef.current;
      setSelectedPath((prev) => {
        if (
          initialRequested &&
          pageList.some(
            (p) =>
              normalizeWikiPath(p.path) === normalizeWikiPath(initialRequested),
          )
        ) {
          return (
            pageList.find(
              (p) =>
                normalizeWikiPath(p.path) ===
                normalizeWikiPath(initialRequested),
            )?.path ?? prev
          );
        }
        if (prev && pageList.some((p) => p.path === prev)) return prev;
        const quickstart = pageList.find(
          (p) => p.path === "quickstart.md" || p.path === "index.md",
        );
        return quickstart?.path ?? pageList[0]?.path ?? "";
      });
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载文档列表失败",
        "error",
      );
    } finally {
      setLoadingPages(false);
    }
  }, [config, kb.id, onNotify]);

  useEffect(() => {
    void loadPagesList();
  }, [loadPagesList]);

  useEffect(() => {
    if (!requestedPath) return;
    const target = normalizeWikiPath(requestedPath);
    const matched = pages.find((p) => normalizeWikiPath(p.path) === target);
    const nextPath = matched ? matched.path : requestedPath;
    setSelectedPath((prev) => (prev === nextPath ? prev : nextPath));
    setScrollTargetSection(requestedSection);
    setSpySection(requestedSection);
    setMode((prev) => (prev === "edit" ? prev : "read"));
  }, [requestedPath, requestedSection, pages]);

  useEffect(() => {
    if (!openProvenance) return;
    setInspectorTab("provenance");
    if (isDesktop) {
      setInspectorOpen(true);
    } else {
      setMobileInspectorOpen(true);
    }
  }, [openProvenance, requestedPath, isDesktop]);

  const loadPageDetail = useCallback(
    async (pagePath: string) => {
      if (!pagePath) {
        setCurrentPage(null);
        setPageClaims(undefined);
        return;
      }
      setLoadingPage(true);
      setPageError(null);
      setSaveConflict(null);
      try {
        const res = await getPageContent(config, kb.id, pagePath);
        setCurrentPage(res.page);
        setDraftMarkdown(res.page.markdown);
        setDebouncedDraft(res.page.markdown);
        setPageClaims(res.claims);
        setValidation(res.validation);
        onPathChange?.(res.page.path);
      } catch (err) {
        setPageError(err instanceof Error ? err.message : "加载文档内容失败");
        setCurrentPage(null);
      } finally {
        setLoadingPage(false);
      }
    },
    [config, kb.id, onPathChange],
  );

  useEffect(() => {
    void loadPageDetail(selectedPath);
  }, [loadPageDetail, selectedPath]);

  const filteredPages = useMemo(() => {
    const q = treeFilter.trim().toLowerCase();
    if (!q) return pages;
    return pages.filter((p) =>
      `${p.title} ${p.path} ${p.type} ${p.tags.join(" ")}`
        .toLowerCase()
        .includes(q),
    );
  }, [pages, treeFilter]);

  const tree = useMemo(() => buildPageTree(filteredPages), [filteredPages]);

  const orderedPages = useMemo(
    () => flattenOrderedPages(buildPageTree(pages)),
    [pages],
  );

  const sourceMap = useMemo(() => buildSourceDisplayMap(sources), [sources]);

  const { prevPage, nextPage } = useMemo(() => {
    if (!currentPage) return { prevPage: null, nextPage: null };
    const idx = orderedPages.findIndex((p) => p.path === currentPage.path);
    if (idx === -1) return { prevPage: null, nextPage: null };
    return {
      prevPage: idx > 0 ? orderedPages[idx - 1] : null,
      nextPage: idx < orderedPages.length - 1 ? orderedPages[idx + 1] : null,
    };
  }, [orderedPages, currentPage]);

  const tocItems = useMemo(
    () => (currentPage ? extractMarkdownToc(currentPage.markdown) : []),
    [currentPage],
  );

  const hideDuplicateDescription = useMemo(
    () =>
      currentPage
        ? isDescriptionDuplicatedInBody(
            currentPage.markdown,
            currentPage.title,
            currentPage.description,
          )
        : false,
    [currentPage],
  );

  const currentPagePath = currentPage?.path;

  useEffect(() => {
    if (!currentPagePath || scrollTargetSection) return;
    readerScrollRef.current?.scrollTo({ top: 0 });
  }, [currentPagePath, scrollTargetSection]);

  useEffect(() => {
    if (mode !== "read" || !currentPage || tocItems.length === 0) {
      setSpySection(undefined);
      return undefined;
    }
    const root = readerScrollRef.current;
    if (!root) return undefined;

    const getHeadings = () =>
      tocItems
        .map((item) =>
          root.querySelector<HTMLElement>(`[id="${CSS.escape(item.slug)}"]`),
        )
        .filter((el): el is HTMLElement => el !== null);

    let rafId: number | null = null;
    const updateActiveHeading = () => {
      rafId = null;
      const headingElements = getHeadings();
      if (headingElements.length === 0) return;

      if (root.scrollTop <= 16) {
        setSpySection(headingElements[0].id);
        return;
      }

      const rootRect = root.getBoundingClientRect();
      if (rootRect.height === 0) {
        setSpySection(headingElements[0].id);
        return;
      }

      let active = headingElements[0].id;
      for (const el of headingElements) {
        const rect = el.getBoundingClientRect();
        if (rect.height === 0 && rect.top === 0) continue;
        if (rect.top - rootRect.top <= 108) {
          active = el.id;
        } else {
          break;
        }
      }
      setSpySection(active);
    };

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateActiveHeading);
    };

    const initialHeadings = getHeadings();
    setSpySection(
      scrollTargetSection &&
        tocItems.some((item) => item.slug === scrollTargetSection)
        ? scrollTargetSection
        : (initialHeadings[0]?.id ?? tocItems[0]?.slug),
    );
    scheduleUpdate();

    root.addEventListener("scroll", scheduleUpdate, { passive: true });
    const observer = new IntersectionObserver(scheduleUpdate, {
      root,
      threshold: 0,
    });
    for (const el of initialHeadings) {
      observer.observe(el);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      root.removeEventListener("scroll", scheduleUpdate);
      observer.disconnect();
    };
  }, [mode, currentPage, tocItems, isDesktop, scrollTargetSection]);

  const driftPagePaths = useMemo(
    () => new Set(kbIssues.map((issue) => normalizeWikiPath(issue.page))),
    [kbIssues],
  );

  const displayClaims = useMemo(
    () =>
      currentPage
        ? normalizeDisplayClaims(pageClaims, kbIssues, currentPage.path)
        : [],
    [currentPage, pageClaims, kbIssues],
  );

  const pageDriftCount = useMemo(
    () =>
      currentPage
        ? kbIssues.filter(
            (i) =>
              normalizeWikiPath(i.page) === normalizeWikiPath(currentPage.path),
          ).length
        : 0,
    [currentPage, kbIssues],
  );

  const { relatedLinks, relatedBacklinks } = useMemo(() => {
    if (!currentPage) return { relatedLinks: [], relatedBacklinks: [] };
    const cleanId = normalizeWikiPath(currentPage.path).replace(/\.md$/i, "");
    const node = graphNodes.get(cleanId);
    if (!node) return { relatedLinks: [], relatedBacklinks: [] };
    const toLinkItem = (id: string) => ({
      id,
      title: graphNodes.get(id)?.title ?? id,
      path: id.endsWith(".md") ? id : `${id}.md`,
    });
    return {
      relatedLinks: node.links.map(toLinkItem),
      relatedBacklinks: node.backlinks.map(toLinkItem),
    };
  }, [currentPage, graphNodes]);

  const scrollToHeading = (slug: string) => {
    setSpySection(slug);
    setScrollTargetSection(slug);
    setMobileInspectorOpen(false);
    const root = readerScrollRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>(`[id="${CSS.escape(slug)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      el.classList.add("md-anchor-highlight");
      window.setTimeout(() => {
        el.classList.remove("md-anchor-highlight");
      }, 1800);
    }
  };

  const openProvenanceTab = () => {
    setInspectorTab("provenance");
    if (isDesktop) {
      setInspectorOpen(true);
    } else {
      setMobileInspectorOpen(true);
    }
  };

  const navigateToRelatedPage = (targetPath: string) => {
    runWithDirtyGuard(() => {
      const clean = normalizeWikiPath(targetPath);
      const found = pages.find((p) => normalizeWikiPath(p.path) === clean);
      setSelectedPath(found ? found.path : clean);
      setScrollTargetSection(undefined);
      setSpySection(undefined);
      setMode("read");
      setSaveConflict(null);
      setMobileTreeOpen(false);
      setMobileInspectorOpen(false);
      readerScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    });
  };

  const openEvidenceSource = useCallback(
    (resource: string) => {
      const resolved = resolveSourceReference(resource, sourceMap);
      const directMatch = /^doc:\/\/(src_[a-zA-Z0-9_-]+)/.exec(
        resource.split("#")[0] ?? "",
      );
      const sourceId = resolved.sourceId ?? directMatch?.[1];
      if (!sourceId) return;
      setChunkTarget({
        sourceId,
        highlightLines: parseEvidenceLineRange(resource),
      });
    },
    [sourceMap],
  );

  const handleSave = useCallback(
    async (forceOverwrite = false) => {
      if (!currentPage || saving) return;
      setSaving(true);
      setSaveConflict(null);
      try {
        const res = await savePageContent(config, kb.id, {
          path: currentPage.path,
          markdown: draftMarkdown,
          commitMessage: commitMessage.trim() || `Update ${currentPage.path}`,
          ...(forceOverwrite
            ? {}
            : { expectedVersionHash: currentPage.versionHash }),
        });
        setCurrentPage(res.page);
        setDraftMarkdown(res.page.markdown);
        setDebouncedDraft(res.page.markdown);
        setValidation(res.validation);
        setCommitMessage("");
        setMode("read");
        onNotify(
          res.repaired ? "已保存并自动修正文档格式" : "文档已保存",
          "success",
        );
        await loadPagesList();
      } catch (err) {
        if (
          err instanceof ApiClientError &&
          (err.status === 409 ||
            err.status === 412 ||
            err.code === "version_conflict")
        ) {
          const detailsObj =
            err.details && typeof err.details === "object"
              ? (err.details as Record<string, unknown>)
              : null;
          const nestedErr =
            detailsObj?.error && typeof detailsObj.error === "object"
              ? (detailsObj.error as Record<string, unknown>)
              : detailsObj;
          const currentVersionHash =
            typeof nestedErr?.currentVersionHash === "string"
              ? nestedErr.currentVersionHash
              : undefined;
          setSaveConflict({
            message:
              err.message ||
              "该文档在你编辑期间已被其他协作方或自动编译更新，请重新加载最新版本或强制覆盖保存。",
            currentVersionHash,
          });
        } else {
          onNotify(
            err instanceof Error ? err.message : "保存文档失败",
            "error",
          );
        }
      } finally {
        setSaving(false);
      }
    },
    [
      commitMessage,
      config,
      currentPage,
      draftMarkdown,
      kb.id,
      loadPagesList,
      onNotify,
      saving,
    ],
  );

  useEffect(() => {
    if (mode !== "edit") return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSave(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, handleSave]);

  const handleVerifyCurrentPage = async () => {
    if (!currentPage) return;
    setVerifyingPage(true);
    try {
      await verifyPage(config, kb.id, { path: currentPage.path });
      onNotify(`已确认「${currentPage.title}」`, "success");
      await Promise.all([loadPageDetail(currentPage.path), loadPagesList()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "确认文档失败", "error");
    } finally {
      setVerifyingPage(false);
    }
  };

  const handleConfirmClaim = async (claimId: string) => {
    if (!currentPage) return;
    setClaimBusyId(claimId);
    try {
      await reconcilePageClaims(config, kb.id, {
        path: currentPage.path,
        operations: [{ op: "confirm", id: claimId }],
      });
      onNotify("已确认该条依据", "success");
      await Promise.all([loadPageDetail(currentPage.path), loadPagesList()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "确认依据失败", "error");
    } finally {
      setClaimBusyId(null);
    }
  };

  const handleRetractClaim = async (claimId: string) => {
    if (!currentPage) return;
    setClaimBusyId(claimId);
    try {
      await reconcilePageClaims(config, kb.id, {
        path: currentPage.path,
        operations: [{ op: "retract", id: claimId }],
      });
      onNotify("已撤回该条依据", "info");
      await Promise.all([loadPageDetail(currentPage.path), loadPagesList()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "撤回依据失败", "error");
    } finally {
      setClaimBusyId(null);
    }
  };

  const handleAddClaim = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentPage || !newClaimStatement.trim() || !newClaimResource.trim()) {
      return;
    }
    setClaimBusyId("__add__");
    try {
      await reconcilePageClaims(config, kb.id, {
        path: currentPage.path,
        operations: [
          {
            op: "add",
            statement: newClaimStatement.trim(),
            evidence: [{ resource: newClaimResource.trim() }],
          },
        ],
      });
      setNewClaimStatement("");
      setNewClaimResource("");
      setAddingClaimOpen(false);
      onNotify("已新增引用依据", "success");
      await Promise.all([loadPageDetail(currentPage.path), loadPagesList()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "新增依据失败", "error");
    } finally {
      setClaimBusyId(null);
    }
  };

  const pageDirOptions = useMemo(() => {
    const dirSet = new Set<string>(DEFAULT_PAGE_DIRS);
    for (const p of pages) {
      const parts = p.path.split("/");
      if (parts.length > 1) {
        const prefix = parts.slice(0, -1).join("/");
        if (prefix) dirSet.add(prefix);
      }
    }
    return [
      { value: "__root__", label: "根目录" },
      ...Array.from(dirSet)
        .sort()
        .map((dir) => ({ value: dir, label: dir })),
    ];
  }, [pages]);

  const computedNewPagePath = useMemo(() => {
    if (useCustomPath && newPageCustomPath.trim()) {
      const clean = normalizeWikiPath(newPageCustomPath.trim());
      return clean.endsWith(".md") ? clean : `${clean}.md`;
    }
    if (!newPageTitle.trim()) return "";
    const slug = slugifyPageFilename(newPageTitle);
    const prefix = newPageDir === "__root__" ? "" : `${newPageDir}/`;
    return `${prefix}${slug}.md`;
  }, [useCustomPath, newPageCustomPath, newPageTitle, newPageDir]);

  useEffect(() => {
    if (!initialCreatePath || !canWritePage) return;
    const clean = normalizeWikiPath(initialCreatePath.trim());
    if (!clean) {
      onInitialCreatePathConsumed?.();
      return;
    }
    const finalPath = clean.endsWith(".md") ? clean : `${clean}.md`;
    const baseName =
      finalPath.split("/").pop()?.replace(/\.md$/iu, "") ?? finalPath;
    setNewPageTitle(baseName.replace(/[-_]+/g, " "));
    setNewPageCustomPath(finalPath);
    setUseCustomPath(true);
    setCreatingPage(true);
    onInitialCreatePathConsumed?.();
  }, [initialCreatePath, canWritePage, onInitialCreatePathConsumed]);

  useEffect(() => {
    if (!creatingPage) {
      setDuplicateCandidates([]);
      return undefined;
    }
    const trimmedTitle = newPageTitle.trim();
    if (trimmedTitle.length < 3) {
      setDuplicateCandidates([]);
      return undefined;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const template = createNewPageTemplate(trimmedTitle, newPageType);
      void checkDuplicatePages(
        config,
        kb.id,
        {
          ...(computedNewPagePath ? { path: computedNewPagePath } : {}),
          title: trimmedTitle,
          markdown: template,
          limit: 3,
        },
        controller.signal,
      )
        .then((res) => {
          if (!controller.signal.aborted) {
            setDuplicateCandidates(res.candidates);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setDuplicateCandidates([]);
          }
        });
    }, 400);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    creatingPage,
    newPageTitle,
    newPageType,
    computedNewPagePath,
    config,
    kb.id,
  ]);

  const handleMovePage = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentPage || movingPage) return;
    const clean = normalizeWikiPath(moveTargetPath.trim());
    if (!clean) return;
    const finalToPath = clean.endsWith(".md") ? clean : `${clean}.md`;
    if (finalToPath === normalizeWikiPath(currentPage.path)) {
      onNotify("目标路径与当前路径相同", "info");
      return;
    }
    setMovingPage(true);
    try {
      const res = await moveOkfPage(config, kb.id, {
        fromPath: currentPage.path,
        toPath: finalToPath,
        rewriteLinks: moveRewriteLinks,
      });
      setMoveDialogOpen(false);
      setSelectedPath(res.toPath);
      onPathChange?.(res.toPath);
      await loadPagesList();
      onNotify(
        res.rewrittenPages.length > 0
          ? `已移动至 ${res.toPath}，同步更新 ${res.rewrittenPages.length} 篇文档的引用链接`
          : `已移动至 ${res.toPath}`,
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "移动或重命名文档失败",
        "error",
      );
    } finally {
      setMovingPage(false);
    }
  };

  const handleCreatePage = async (event: React.FormEvent) => {
    event.preventDefault();
    const title = newPageTitle.trim();
    if (!title) return;
    const rawTarget =
      useCustomPath && newPageCustomPath.trim()
        ? newPageCustomPath.trim()
        : computedNewPagePath;
    const clean = normalizeWikiPath(rawTarget);
    if (!clean) return;
    const finalPath = clean.endsWith(".md") ? clean : `${clean}.md`;
    setSaving(true);
    try {
      const markdown = createNewPageTemplate(title, newPageType);
      const res = await savePageContent(config, kb.id, {
        path: finalPath,
        markdown,
        commitMessage: `Create ${finalPath}`,
      });
      setCreatingPage(false);
      setNewPageTitle("");
      setNewPageCustomPath("");
      setUseCustomPath(false);
      setMobileTreeOpen(false);
      await loadPagesList();
      setSelectedPath(res.page.path);
      setCurrentPage(res.page);
      setDraftMarkdown(res.page.markdown);
      setEditLayoutMode(isDesktop ? "split" : "edit");
      setMode("edit");
      onNotify(`已新建文档 ${res.page.path}`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "创建页面失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePage = async () => {
    if (!currentPage) return;
    try {
      await deletePage(config, kb.id, currentPage.path);
      onNotify(`已删除页面 ${currentPage.path}`, "info");
      setSelectedPath("");
      setCurrentPage(null);
      await loadPagesList();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "删除页面失败", "error");
    }
  };

  const openHistoryDrawer = async () => {
    if (!currentPage) return;
    setHistoryOpen(true);
    setLoadingHistory(true);
    setDiff(null);
    setDiffError(null);
    try {
      const list = await getPageHistory(config, kb.id, currentPage.path);
      setRevisions(list);
      if (list.length >= 2) {
        setToSha(list[0].sha);
        setFromSha(list[1].sha);
      } else if (list.length === 1) {
        setToSha(list[0].sha);
        setFromSha(list[0].parentSha ?? list[0].sha);
      } else {
        setToSha("");
        setFromSha("");
      }
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "加载 Git 历史失败",
        "error",
      );
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (!historyOpen || !currentPage || !fromSha || !toSha) return;
    let active = true;
    setLoadingDiff(true);
    setDiffError(null);
    getPageDiff(config, kb.id, currentPage.path, fromSha, toSha)
      .then((result) => {
        if (active) {
          setDiff(result);
          setDiffError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setDiff(null);
          setDiffError(
            err instanceof Error ? err.message : "获取版本差异失败，请重试",
          );
        }
      })
      .finally(() => {
        if (active) setLoadingDiff(false);
      });
    return () => {
      active = false;
    };
  }, [config, kb.id, currentPage, historyOpen, fromSha, toSha]);

  const handleRollback = async (sha: string) => {
    if (!currentPage) return;
    setRollingBack(true);
    try {
      const restored = await rollbackPage(
        config,
        kb.id,
        currentPage.path,
        sha,
        `Rollback ${currentPage.path} to ${sha.slice(0, 8)}`,
      );
      setCurrentPage(restored);
      setDraftMarkdown(restored.markdown);
      setMode("read");
      onNotify(`已回滚至版本 ${sha.slice(0, 8)}`, "success");
      await loadPagesList();
      await openHistoryDrawer();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "回滚版本失败", "error");
    } finally {
      setRollingBack(false);
    }
  };

  const handleCopyPath = async () => {
    if (!currentPage) return;
    try {
      await navigator.clipboard.writeText(currentPage.path);
      onNotify(`已复制文档路径：${currentPage.path}`, "success");
    } catch {
      onNotify("复制失败，请检查剪贴板权限", "error");
    }
  };

  const handleExportOkf = async () => {
    try {
      const bundle = await exportOkf(config, kb.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${kb.slug || kb.id}-knowledge-bundle.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`已导出知识包（共 ${bundle.files.length} 个文件）`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "导出知识包失败", "error");
    }
  };

  const renderTreeItems = (folder: TreeFolder): React.ReactNode => (
    <>
      {folder.pages.map((page) => {
        const isRootDoc =
          page.path === "quickstart.md" ||
          page.path === "index.md" ||
          page.type.toLowerCase() === "orientation-guide" ||
          page.type.toLowerCase() === "overview";
        const isActive = page.path === selectedPath;
        const hasDrift = driftPagePaths.has(normalizeWikiPath(page.path));
        const isDraft = page.status === "draft";
        const isDeprecated = page.status === "deprecated";
        return (
          <TreeItem key={page.path} value={page.path}>
            <TreeItemLabel>
              {isRootDoc ? (
                <BookOpen
                  size={14}
                  className={cn(
                    "shrink-0",
                    isActive ? "text-[#3782FF]" : "text-[#6B7280]",
                  )}
                  aria-hidden="true"
                />
              ) : (
                <FileText
                  size={14}
                  className={cn(
                    "shrink-0",
                    isActive ? "text-[#3782FF]" : "text-[#6B7280]",
                  )}
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 truncate">{page.title}</span>
              {isDeprecated ? (
                <span className="shrink-0 rounded bg-[#FEF3F2] px-1.5 py-0.5 text-[10.5px] font-medium text-[#B42318]">
                  已废弃
                </span>
              ) : hasDrift || isDraft ? (
                <span
                  className="size-1.5 shrink-0 rounded-full bg-[#F59E0B]"
                  title={hasDrift ? "来源已变更" : "草稿"}
                  aria-hidden="true"
                />
              ) : null}
            </TreeItemLabel>
          </TreeItem>
        );
      })}
      {folder.folders.map((sub) => (
        <TreeItem key={`dir:${sub.fullPath}`} value={`dir:${sub.fullPath}`}>
          <TreeItemLabel className="font-semibold text-[#4B5563]">
            <TreeItemIndicator>
              <ChevronRight size={13} aria-hidden="true" />
            </TreeItemIndicator>
            <Folder
              size={14}
              className="shrink-0 text-[#6B7280]"
              aria-hidden="true"
            />
            <span className="truncate">{sub.name}</span>
          </TreeItemLabel>
          <TreeGroup>{renderTreeItems(sub)}</TreeGroup>
        </TreeItem>
      ))}
    </>
  );

  const treePanelContent = (
    <div className="flex h-full min-h-0 flex-col bg-[#FAFAFB]">
      <div className="flex flex-col gap-2 border-b border-[#EAECEF] px-3 pt-3 pb-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[12px] font-semibold text-[#4B5563]">
            全部文档 ({pages.length})
          </span>
          {canWritePage && (
            <Button
              variant="ghost"
              size="xs"
              className="h-6 gap-1 px-2 text-[11.5px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
              onClick={() => setCreatingPage(true)}
              aria-label="新建知识文档"
            >
              <Plus size={12} aria-hidden="true" />
              新建
            </Button>
          )}
        </div>
        <InputGroup className="h-8 bg-white">
          <Search
            size={13}
            className="shrink-0 text-[#6B7280]"
            aria-hidden="true"
          />
          <Input
            aria-label="筛选知识文档"
            value={treeFilter}
            onValueChange={setTreeFilter}
            placeholder="搜索文档..."
          />
          <InputClear aria-label="清空文档筛选">
            <X size={12} aria-hidden="true" />
          </InputClear>
        </InputGroup>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-1.5 pt-2 pb-5">
          {loadingPages ? (
            <div className="flex flex-col gap-2 px-2 py-2">
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="h-6 w-3/4" />
              <Skeleton className="h-6 w-5/6" />
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-6 w-4/5" />
            </div>
          ) : filteredPages.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-8 text-center text-[#6B7280]">
              <FileText size={20} aria-hidden="true" />
              <p className="m-0 text-[13px]">
                {treeFilter.trim() ? "未匹配到相关文档" : "当前知识库尚无文档"}
              </p>
              {!treeFilter.trim() && canWritePage && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setCreatingPage(true)}
                >
                  <Plus size={12} aria-hidden="true" />
                  新建页面
                </Button>
              )}
            </div>
          ) : (
            <Tree
              aria-label="知识文档目录树"
              value={selectedPath || null}
              expanded={expandedDirs}
              onExpandedChange={setExpandedDirs}
              onValueChange={(val) => {
                if (
                  typeof val === "string" &&
                  val &&
                  !val.startsWith("dir:") &&
                  val !== selectedPath
                ) {
                  runWithDirtyGuard(() => {
                    setSelectedPath(val);
                    setScrollTargetSection(undefined);
                    setSpySection(undefined);
                    setSaveConflict(null);
                    setMode("read");
                    setMobileTreeOpen(false);
                  });
                }
              }}
            >
              {renderTreeItems(tree)}
            </Tree>
          )}
        </div>
      </ScrollArea>

      {treeFilter.trim() && onSearchFullText && (
        <div className="shrink-0 border-t border-[#EAECEF] bg-white p-2">
          <Button
            variant="ghost"
            size="xs"
            className="h-auto w-full justify-between gap-1.5 rounded-lg px-2.5 py-2 text-left text-[12px] font-medium text-[#1B5FD6] hover:bg-[#E6F0FF]"
            onClick={() => {
              const q = treeFilter.trim();
              setMobileTreeOpen(false);
              runWithDirtyGuard(() => onSearchFullText(q));
            }}
          >
            <span className="truncate">
              在全文章节中精准搜索「{treeFilter.trim()}」
            </span>
            <ArrowRight size={12} className="shrink-0" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );

  const inspectorPanelContent = currentPage ? (
    <Tabs
      value={inspectorTab}
      onValueChange={(val) => {
        if (val === "outline" || val === "provenance") {
          setInspectorTab(val);
        }
      }}
      className="flex h-full min-h-0 flex-col bg-[#FAFAFB]"
    >
      <div className="flex h-10 shrink-0 items-center border-b border-[#EAECEF] px-3">
        <TabsList variant="underline" className="gap-1">
          <TabsTab variant="underline" value="outline" className="px-2 text-xs">
            <ListTree size={12} aria-hidden="true" />
            大纲
          </TabsTab>
          <TabsTab
            variant="underline"
            value="provenance"
            className="px-2 text-xs"
          >
            <ShieldCheck size={12} aria-hidden="true" />
            <span>依据</span>
            {(displayClaims.length > 0 || currentPage.sources.length > 0) && (
              <span className="font-mono text-[11px] tabular-nums text-[#6B7280]">
                {displayClaims.length || currentPage.sources.length}
              </span>
            )}
            {pageDriftCount > 0 && (
              <span
                className="size-1.5 rounded-full bg-[#F59E0B]"
                aria-hidden="true"
              />
            )}
          </TabsTab>
        </TabsList>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <TabsPanel value="outline" className="flex flex-col gap-5 px-4 py-4">
          <div className="flex flex-col gap-1.5">
            <div className="text-[11.5px] font-semibold text-[#4B5563]">
              本页目录
            </div>
            {tocItems.length === 0 ? (
              <p className="m-0 text-xs text-[#6B7280]">暂无章节标题</p>
            ) : (
              <nav aria-label="文档章节大纲" className="flex flex-col gap-0.5">
                {tocItems.map((item) => {
                  const active = spySection === item.slug;
                  return (
                    <Button
                      key={item.slug}
                      variant="ghost"
                      className={cn(
                        "h-auto w-full justify-start rounded-lg px-2 py-1.5 text-left text-[12px] leading-snug font-normal whitespace-normal text-[#4B5563] hover:bg-[#ECEFF4]/70 hover:text-[#0F0F10]",
                        item.depth === 3 && "pl-4 text-[11.5px]",
                        active &&
                          "bg-[#E6F0FF] font-semibold text-[#1B5FD6] hover:bg-[#E6F0FF] hover:text-[#1B5FD6]",
                      )}
                      onClick={() => scrollToHeading(item.slug)}
                    >
                      <span className="line-clamp-2">{item.text}</span>
                    </Button>
                  );
                })}
              </nav>
            )}
          </div>

          {(relatedLinks.length > 0 || relatedBacklinks.length > 0) && (
            <>
              <Separator />
              <div className="flex flex-col gap-3">
                {relatedLinks.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1 text-[11.5px] font-semibold text-[#4B5563]">
                      <ArrowUpRight
                        size={12}
                        className="text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span>关联文档 ({relatedLinks.length})</span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {relatedLinks.map((item) => (
                        <Button
                          key={item.id}
                          variant="ghost"
                          className="h-auto w-full justify-start rounded-lg px-2 py-1 text-left text-[12px] font-normal text-[#4B5563] hover:bg-[#ECEFF4]/70 hover:text-[#1B5FD6]"
                          onClick={() => navigateToRelatedPage(item.path)}
                        >
                          <span className="truncate">{item.title}</span>
                        </Button>
                      ))}
                    </div>
                  </div>
                )}

                {relatedBacklinks.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1 text-[11.5px] font-semibold text-[#4B5563]">
                      <ArrowDownLeft
                        size={12}
                        className="text-[#00C352]"
                        aria-hidden="true"
                      />
                      <span>反向引用 ({relatedBacklinks.length})</span>
                    </div>
                    <div className="flex flex-col gap-0.5">
                      {relatedBacklinks.map((item) => (
                        <Button
                          key={item.id}
                          variant="ghost"
                          className="h-auto w-full justify-start rounded-lg px-2 py-1 text-left text-[12px] font-normal text-[#4B5563] hover:bg-[#ECEFF4]/70 hover:text-[#1B5FD6]"
                          onClick={() => navigateToRelatedPage(item.path)}
                        >
                          <span className="truncate">{item.title}</span>
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          <Separator />

          <div className="flex flex-col gap-2 text-[12px]">
            <div className="flex items-center justify-between text-[#6B7280]">
              <span>整理方式</span>
              <span className="font-medium text-[#0F0F10]">
                {humanizeGenerator(currentPage.generated?.by)}
              </span>
            </div>
            <div className="flex items-center justify-between text-[#6B7280]">
              <span>最近更新</span>
              <span className="font-medium text-[#0F0F10]">
                {formatRelativeTime(
                  currentPage.generated?.at ?? currentPage.verified[0]?.at,
                )}
              </span>
            </div>
            {currentPage.tags.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1.5">
                {currentPage.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-[#F3F4F6] px-1.5 py-0.5 text-[11px] text-[#6B7280]"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        </TabsPanel>

        <TabsPanel value="provenance" className="flex flex-col gap-4 px-4 py-4">
          <div className="flex items-center justify-between gap-2 border-b border-[#EAECEF] pb-3">
            <div className="flex items-center gap-1.5 text-[12px]">
              {pageDriftCount > 0 ? (
                <>
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-[#F59E0B]"
                    aria-hidden="true"
                  />
                  <span className="font-medium text-[#9A4A00]">
                    {pageDriftCount} 项待更新
                  </span>
                </>
              ) : currentPage.verified.length > 0 ? (
                <>
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-[#00C352]"
                    aria-hidden="true"
                  />
                  <span className="text-[#4B5563]">已确认</span>
                </>
              ) : (
                <>
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-[#D1D5DB]"
                    aria-hidden="true"
                  />
                  <span className="text-[#6B7280]">待确认</span>
                </>
              )}
            </div>

            {canWritePage && (
              <Button
                variant="ghost"
                size="xs"
                className="h-6 px-1.5 text-[11.5px] font-medium text-[#4B5563] hover:bg-[#ECEFF4] hover:text-[#0F0F10]"
                disabled={verifyingPage}
                onClick={() => void handleVerifyCurrentPage()}
              >
                {verifyingPage
                  ? "确认中..."
                  : currentPage.verified.length > 0
                    ? "重新确认"
                    : "确认本页"}
              </Button>
            )}
          </div>

          {currentPage.sources.length > 0 && (
            <div className="flex flex-col gap-2 border-b border-[#EAECEF] pb-3.5">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F0F10]">
                <Link2
                  size={12}
                  className="text-[#3782FF]"
                  aria-hidden="true"
                />
                <span>引用原始资料 ({currentPage.sources.length})</span>
              </div>
              <div className="flex flex-col divide-y divide-[#ECEEF2]">
                {currentPage.sources.map((src) => {
                  const resolved = resolveSourceReference(
                    src.resource,
                    sourceMap,
                    src.label,
                  );
                  const clickable =
                    Boolean(resolved.sourceId) ||
                    /^doc:\/\/src_/i.test(src.resource);
                  if (clickable) {
                    return (
                      <button
                        key={`${src.id ?? ""}-${src.resource}`}
                        type="button"
                        onClick={() => openEvidenceSource(src.resource)}
                        className="flex w-full cursor-pointer items-center gap-2 py-2 text-left text-[12px] text-[#1B5FD6] transition-colors hover:text-[#256FE8]"
                      >
                        <FileText
                          size={12}
                          className="shrink-0 text-[#3782FF]"
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {resolved.name}
                        </span>
                        {resolved.detail && (
                          <span className="shrink-0 text-[11px] text-[#6B7280]">
                            {resolved.detail}
                          </span>
                        )}
                      </button>
                    );
                  }
                  return (
                    <div
                      key={`${src.id ?? ""}-${src.resource}`}
                      className="flex items-center gap-2 py-2 text-[12px] text-[#4B5563]"
                    >
                      <FileText
                        size={12}
                        className="shrink-0 text-[#6B7280]"
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate font-medium text-[#0F0F10]">
                        {resolved.name}
                      </span>
                      {resolved.detail && (
                        <span className="shrink-0 text-[11px] text-[#6B7280]">
                          {resolved.detail}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[#0F0F10]">
                引用依据 ({displayClaims.length})
              </span>
              {canWritePage && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 px-1.5 text-[11.5px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                  onClick={() => setAddingClaimOpen((prev) => !prev)}
                >
                  <Plus size={11} aria-hidden="true" />
                  新增
                </Button>
              )}
            </div>

            {canWritePage && addingClaimOpen && (
              <form
                className="flex flex-col gap-2 rounded-lg border border-[#EAECEF] bg-white p-2.5"
                onSubmit={handleAddClaim}
              >
                <Input
                  aria-label="依据内容"
                  className="text-[12px]"
                  value={newClaimStatement}
                  onValueChange={setNewClaimStatement}
                  placeholder="输入可核验的要点内容..."
                  required
                />
                <Input
                  aria-label="来源定位"
                  className="font-mono text-[11.5px]"
                  value={newClaimResource}
                  onValueChange={setNewClaimResource}
                  placeholder="输入来源链接或定位标识"
                  required
                />
                <div className="flex justify-end gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => setAddingClaimOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={claimBusyId === "__add__"}
                  >
                    {claimBusyId === "__add__" ? "提交中..." : "保存"}
                  </Button>
                </div>
              </form>
            )}

            {displayClaims.length === 0 ? (
              <p className="m-0 text-[12px] leading-relaxed text-[#6B7280]">
                当前文档尚无引用依据，可点击右上角新增或通过更新文档自动生成。
              </p>
            ) : (
              <div className="flex flex-col divide-y divide-[#EAECEF]">
                {displayClaims.map((claim) => (
                  <div
                    key={claim.id}
                    className="group flex flex-col gap-2 py-3 first:pt-1"
                  >
                    <p className="m-0 text-[12.5px] leading-relaxed text-[#0F0F10]">
                      {sanitizeClaimStatement(claim.statement)}
                    </p>

                    {claim.issue && (
                      <div>
                        <Badge
                          variant={
                            claim.issue.kind === "unresolved"
                              ? "destructive"
                              : "warning"
                          }
                        >
                          {claim.issue.kind === "unresolved"
                            ? "引用失效"
                            : "来源已变更"}
                        </Badge>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex min-w-0 flex-wrap gap-1.5">
                        {claim.evidence.map((ref) => {
                          const resolved = resolveSourceReference(
                            ref,
                            sourceMap,
                          );
                          const clickable =
                            Boolean(resolved.sourceId) ||
                            /^doc:\/\/src_/i.test(ref);
                          if (clickable) {
                            return (
                              <button
                                key={ref}
                                type="button"
                                onClick={() => openEvidenceSource(ref)}
                                title={`查看原文：${resolved.name}${resolved.detail ? ` (${resolved.detail})` : ""}`}
                                className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-[#EAECEF] bg-white px-1.5 py-0.5 text-[11px] text-[#1B5FD6] transition-colors hover:border-[#b8d4ff] hover:bg-[#E6F0FF]/50"
                              >
                                <FileText
                                  size={10.5}
                                  className="shrink-0 text-[#3782FF]"
                                  aria-hidden="true"
                                />
                                <span className="truncate font-medium">
                                  {resolved.name}
                                </span>
                                {resolved.detail && (
                                  <span className="shrink-0 text-[#6B7280]">
                                    · {resolved.detail}
                                  </span>
                                )}
                              </button>
                            );
                          }
                          return (
                            <span
                              key={ref}
                              className="inline-flex max-w-full items-center gap-1 rounded-md border border-[#EAECEF] bg-white px-1.5 py-0.5 text-[11px] text-[#4B5563]"
                            >
                              <FileText
                                size={10.5}
                                className="shrink-0 text-[#6B7280]"
                                aria-hidden="true"
                              />
                              <span className="truncate font-medium text-[#0F0F10]">
                                {resolved.name}
                              </span>
                              {resolved.detail && (
                                <span className="shrink-0 text-[#6B7280]">
                                  · {resolved.detail}
                                </span>
                              )}
                            </span>
                          );
                        })}
                      </div>

                      {canWritePage && (
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 pointer-events-none transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 max-lg:pointer-events-auto max-lg:opacity-100">
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-5 px-1.5 text-[11px] text-[#007A33] hover:bg-[#E6F9EE]"
                            disabled={claimBusyId === claim.id}
                            onClick={() => void handleConfirmClaim(claim.id)}
                          >
                            <Check size={10.5} aria-hidden="true" />
                            确认
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-5 px-1.5 text-[11px] text-[#B42318] hover:bg-[#FEF3F2]"
                            disabled={claimBusyId === claim.id}
                            onClick={() => void handleRetractClaim(claim.id)}
                          >
                            撤回
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsPanel>
      </ScrollArea>
    </Tabs>
  ) : null;

  const readerArticleContent = (
    <div
      ref={readerScrollRef}
      className="h-full min-h-0 min-w-0 flex-1 overflow-y-auto bg-white px-10 pt-8 pb-20 max-[860px]:px-5"
    >
      {currentPage && (
        <article className="mx-auto max-w-[74ch]">
          <header className="mb-7 border-b border-[#EAECEF] pb-5">
            <h1 className="m-0 text-[28px] font-bold leading-[1.25] tracking-[-0.025em] text-[#0F0F10]">
              {currentPage.title}
            </h1>

            {currentPage.description && !hideDuplicateDescription && (
              <p className="m-0 mt-2.5 text-[15px] leading-relaxed text-[#4B5563]">
                {currentPage.description}
              </p>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[#6B7280]">
              <span>{localizeOkfType(currentPage.type)}</span>
              {currentPage.status && currentPage.status !== "stable" && (
                <>
                  <span className="text-[#D1D5DB]">·</span>
                  <span
                    className={
                      currentPage.status === "deprecated"
                        ? "text-[#B42318]"
                        : "text-[#9A4A00]"
                    }
                  >
                    {localizePageStatus(currentPage.status)}
                  </span>
                </>
              )}
              <span className="text-[#D1D5DB]">·</span>
              <span>
                更新于{" "}
                {formatRelativeTime(
                  currentPage.generated?.at ?? currentPage.verified[0]?.at,
                )}
              </span>
              {(displayClaims.length > 0 || currentPage.sources.length > 0) && (
                <>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={openProvenanceTab}
                    className="cursor-pointer bg-transparent p-0 text-[12px] text-[#6B7280] transition-colors hover:text-[#1B5FD6]"
                  >
                    {displayClaims.length > 0
                      ? `${displayClaims.length} 条依据`
                      : `${currentPage.sources.length} 份参考资料`}
                  </button>
                </>
              )}
              {pageDriftCount > 0 && (
                <>
                  <span className="text-[#D1D5DB]">·</span>
                  <button
                    type="button"
                    onClick={openProvenanceTab}
                    className="inline-flex cursor-pointer items-center gap-1 bg-transparent p-0 text-[12px] font-medium text-[#9A4A00] hover:underline"
                  >
                    <span
                      className="size-1.5 rounded-full bg-[#F59E0B]"
                      aria-hidden="true"
                    />
                    {pageDriftCount} 项待更新
                  </button>
                </>
              )}
            </div>
          </header>

          {validation &&
            ((validation.issues && validation.issues.length > 0) ||
              (validation.errors && validation.errors.length > 0) ||
              (validation.warnings && validation.warnings.length > 0)) && (
              <div className="mb-5 rounded-xl border border-[#fcd99b] bg-[#FFF7E6] px-4 py-2.5 text-[13px] text-[#9A4A00]">
                <strong>格式校验提示：</strong>{" "}
                {[
                  ...(validation.issues?.map((i) =>
                    i.line ? `L${i.line}: ${i.message}` : i.message,
                  ) ?? []),
                  ...(validation.errors ?? []),
                  ...(validation.warnings ?? []),
                ].join(" | ")}
              </div>
            )}

          <MarkdownView
            markdown={currentPage.markdown}
            currentPath={currentPage.path}
            activeSection={scrollTargetSection}
            omitLeadingTitle={currentPage.title}
            omitLeadingDescription={
              hideDuplicateDescription ? undefined : currentPage.description
            }
            sourceMap={sourceMap}
            onOpenSource={openEvidenceSource}
            onNavigateWiki={(targetPath, targetSection) => {
              runWithDirtyGuard(() => {
                const clean = normalizeWikiPath(targetPath);
                const found = pages.find(
                  (p) => normalizeWikiPath(p.path) === clean,
                );
                setSelectedPath(found ? found.path : clean);
                setScrollTargetSection(targetSection);
                setSpySection(targetSection);
              });
            }}
          />

          {(prevPage || nextPage) && (
            <nav
              aria-label="上下篇文档导航"
              className="mt-12 grid grid-cols-2 gap-3 border-t border-[#EAECEF] pt-6 max-[640px]:grid-cols-1"
            >
              {prevPage ? (
                <Button
                  variant="outline"
                  className="h-auto flex-col items-start gap-1 rounded-xl border-[#EAECEF] bg-white px-4 py-3 text-left hover:border-[#3782FF]/50 hover:bg-[#FAFAFB]"
                  onClick={() => navigateToRelatedPage(prevPage.path)}
                >
                  <span className="inline-flex items-center gap-1 text-[11.5px] font-normal text-[#6B7280]">
                    <ArrowLeft size={12} aria-hidden="true" />
                    上一篇
                  </span>
                  <span className="w-full truncate text-[13.5px] font-semibold text-[#0F0F10]">
                    {prevPage.title}
                  </span>
                </Button>
              ) : (
                <div />
              )}
              {nextPage ? (
                <Button
                  variant="outline"
                  className="h-auto flex-col items-end gap-1 rounded-xl border-[#EAECEF] bg-white px-4 py-3 text-right hover:border-[#3782FF]/50 hover:bg-[#FAFAFB]"
                  onClick={() => navigateToRelatedPage(nextPage.path)}
                >
                  <span className="inline-flex items-center gap-1 text-[11.5px] font-normal text-[#6B7280]">
                    下一篇
                    <ArrowRight size={12} aria-hidden="true" />
                  </span>
                  <span className="w-full truncate text-[13.5px] font-semibold text-[#0F0F10]">
                    {nextPage.title}
                  </span>
                </Button>
              ) : (
                <div />
              )}
            </nav>
          )}
        </article>
      )}
    </div>
  );

  const activeTreeVisible = isDesktop ? treeOpen : mobileTreeOpen;
  const activeInspectorVisible = isDesktop
    ? inspectorOpen
    : mobileInspectorOpen;

  return (
    <PageShell>
      <PageHeader
        icon={<BookOpen size={16} />}
        title={immersive ? kb.name : "知识文档"}
        meta={
          <>
            {!immersive && mode !== "edit" && modeSwitcher}
            {currentPage && (!activeTreeVisible || immersive) ? (
              <>
                <span className="text-[#D1D5DB]">/</span>
                <span className="max-w-[260px] truncate text-[12.5px] text-[#6B7280]">
                  {currentPage.path}
                </span>
              </>
            ) : !currentPage && !modeSwitcher ? (
              <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
            ) : null}
          </>
        }
        actions={
          mode === "edit" && currentPage ? (
            <>
              {isDirty && <Badge variant="warning">有未保存修改</Badge>}
              <Button
                variant="outline"
                size="xs"
                onClick={() =>
                  runWithDirtyGuard(() => {
                    setDraftMarkdown(currentPage.markdown);
                    setDebouncedDraft(currentPage.markdown);
                    setSaveConflict(null);
                    setMode("read");
                  })
                }
              >
                取消编辑
              </Button>
              <Button
                size="xs"
                onClick={() => void handleSave(false)}
                disabled={saving}
              >
                <Save size={12} aria-hidden="true" />
                {saving ? "保存中..." : "保存 (⌘S)"}
              </Button>
            </>
          ) : (
            <>
              {!immersive && modeSwitcher && (
                <span className="hidden max-[640px]:inline-flex">
                  {modeSwitcher}
                </span>
              )}
              {canWritePage && currentPage && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setDraftMarkdown(currentPage.markdown);
                    setDebouncedDraft(currentPage.markdown);
                    setSaveConflict(null);
                    setEditLayoutMode(isDesktop ? "split" : "edit");
                    setMode("edit");
                  }}
                >
                  <Edit3 size={12} aria-hidden="true" />
                  编辑
                </Button>
              )}

              {currentPage && (
                <Button
                  variant="ghost"
                  size="xs"
                  className="text-[#4B5563]"
                  onClick={() => void openHistoryDrawer()}
                  aria-label="查看历史版本"
                >
                  <History size={13} aria-hidden="true" />
                  <span className="max-[640px]:hidden">历史</span>
                </Button>
              )}

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant={activeTreeVisible ? "secondary" : "ghost"}
                      size="icon-sm"
                      onClick={() => {
                        if (isDesktop) {
                          setTreeOpen((prev) => !prev);
                        } else {
                          setMobileTreeOpen((prev) => !prev);
                        }
                      }}
                      aria-pressed={activeTreeVisible}
                      aria-label={
                        activeTreeVisible ? "收起文档目录" : "展开文档目录"
                      }
                    >
                      {activeTreeVisible ? (
                        <PanelLeftClose size={14} aria-hidden="true" />
                      ) : (
                        <PanelLeftOpen size={14} aria-hidden="true" />
                      )}
                    </Button>
                  }
                />
                <TooltipContent>
                  {activeTreeVisible ? "收起目录" : "展开目录"}
                </TooltipContent>
              </Tooltip>

              {currentPage && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant={activeInspectorVisible ? "secondary" : "ghost"}
                        size="icon-sm"
                        onClick={() => {
                          if (isDesktop) {
                            setInspectorOpen((prev) => !prev);
                          } else {
                            setMobileInspectorOpen((prev) => !prev);
                          }
                        }}
                        aria-pressed={activeInspectorVisible}
                        aria-label={
                          activeInspectorVisible
                            ? "收起大纲与依据"
                            : "展开大纲与依据"
                        }
                      >
                        {activeInspectorVisible ? (
                          <PanelRightClose size={14} aria-hidden="true" />
                        ) : (
                          <PanelRightOpen size={14} aria-hidden="true" />
                        )}
                      </Button>
                    }
                  />
                  <TooltipContent>
                    {activeInspectorVisible
                      ? "收起大纲与依据"
                      : "展开大纲与依据"}
                  </TooltipContent>
                </Tooltip>
              )}

              {immersive && onToggleImmersive && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={onToggleImmersive}
                  aria-label="退出沉浸阅读"
                >
                  <Minimize2 size={12} aria-hidden="true" />
                  退出沉浸
                </Button>
              )}

              {currentPage && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={`更多文档操作 ${currentPage.title}`}
                  >
                    <MoreHorizontal size={15} aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    {canWritePage && (
                      <DropdownMenuItem
                        onSelect={() => {
                          setCreatingPage(true);
                        }}
                      >
                        <FilePlus2 size={13} aria-hidden="true" />
                        新建文档
                      </DropdownMenuItem>
                    )}
                    {canWritePage && (
                      <DropdownMenuItem
                        onSelect={() => {
                          setMoveTargetPath(currentPage.path);
                          setMoveRewriteLinks(true);
                          setMoveDialogOpen(true);
                        }}
                      >
                        <FolderInput size={13} aria-hidden="true" />
                        移动 / 重命名
                      </DropdownMenuItem>
                    )}
                    {onToggleImmersive && (
                      <DropdownMenuItem onSelect={onToggleImmersive}>
                        {immersive ? (
                          <Minimize2 size={13} aria-hidden="true" />
                        ) : (
                          <Maximize2 size={13} aria-hidden="true" />
                        )}
                        {immersive ? "退出沉浸阅读" : "沉浸阅读"}
                      </DropdownMenuItem>
                    )}
                    {canWritePage && (
                      <DropdownMenuItem
                        disabled={verifyingPage}
                        onSelect={() => void handleVerifyCurrentPage()}
                      >
                        <ShieldCheck size={13} aria-hidden="true" />
                        {currentPage.verified.length > 0
                          ? "重新确认文档"
                          : "确认文档"}
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={openProvenanceTab}>
                      <Link2 size={13} aria-hidden="true" />
                      查看引用依据 ({displayClaims.length})
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void handleCopyPath()}>
                      <Copy size={13} aria-hidden="true" />
                      复制文档路径
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void handleExportOkf()}>
                      <Download size={13} aria-hidden="true" />
                      导出知识包
                    </DropdownMenuItem>
                    {canWritePage && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          destructive
                          onSelect={() => setConfirmDeletePageOpen(true)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          删除文档
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white">
        {isDesktop && treeOpen && (
          <aside className="flex w-[256px] shrink-0 flex-col border-r border-[#EAECEF]">
            {treePanelContent}
          </aside>
        )}

        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
          {loadingPage ? (
            <div className="mx-auto flex w-full max-w-[74ch] flex-1 flex-col gap-4 px-10 py-10 max-[860px]:px-5">
              <Skeleton className="h-8 w-2/3" />
              <Skeleton className="h-4 w-5/6" />
              <div className="flex gap-2 pb-4">
                <Skeleton className="h-5 w-16 rounded-full" />
                <Skeleton className="h-5 w-24 rounded-full" />
              </div>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="mt-4 h-36 w-full rounded-xl" />
            </div>
          ) : pageError ? (
            <div className="p-6">
              <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]">
                {pageError}
              </div>
            </div>
          ) : !currentPage ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-[#6B7280]">
              <FileText size={28} aria-hidden="true" />
              <h3 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                选择或新建一篇文档
              </h3>
              <p className="m-0 max-w-md text-[13px]">
                支持版本历史追踪、引用依据核验与章节目录导航。
              </p>
              {canWritePage && (
                <Button size="sm" onClick={() => setCreatingPage(true)}>
                  <FilePlus2 size={14} aria-hidden="true" />
                  新建文档
                </Button>
              )}
            </div>
          ) : mode === "read" ? (
            isDesktop ? (
              <ResizablePanelGroup
                orientation="horizontal"
                className="min-h-0 flex-1"
              >
                <ResizablePanel id="wiki-article" minSize="50%">
                  {readerArticleContent}
                </ResizablePanel>
                {inspectorOpen && (
                  <>
                    <ResizableHandle />
                    <ResizablePanel
                      id="wiki-inspector"
                      defaultSize="284px"
                      minSize="240px"
                      maxSize="420px"
                    >
                      {inspectorPanelContent}
                    </ResizablePanel>
                  </>
                )}
              </ResizablePanelGroup>
            ) : (
              readerArticleContent
            )
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {saveConflict && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#FECDCA] bg-[#FEF3F2] px-4 py-2.5 text-[12.5px] text-[#B42318]">
                  <div className="flex min-w-0 items-center gap-2">
                    <AlertTriangle
                      size={14}
                      className="shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      版本冲突：{saveConflict.message}
                      {saveConflict.currentVersionHash
                        ? `（最新哈希 ${saveConflict.currentVersionHash.slice(0, 7)}）`
                        : ""}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="outline"
                      size="xs"
                      className="bg-white"
                      onClick={() => {
                        setSaveConflict(null);
                        setMode("read");
                        void loadPageDetail(currentPage.path);
                      }}
                    >
                      <RefreshCw size={11} aria-hidden="true" />
                      重新加载最新版本
                    </Button>
                    <Button
                      variant="destructive"
                      size="xs"
                      disabled={saving}
                      onClick={() => void handleSave(true)}
                    >
                      强制覆盖保存
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    {COMMIT_PRESETS.map((preset) => (
                      <Button
                        key={preset}
                        variant={
                          commitMessage === preset ? "secondary" : "outline"
                        }
                        size="xs"
                        className="h-6 rounded-full px-2.5 text-[11.5px] font-normal"
                        onClick={() => setCommitMessage(preset)}
                      >
                        {preset}
                      </Button>
                    ))}
                  </div>
                  <Input
                    aria-label="版本变更说明"
                    className="h-7 min-w-[200px] flex-1 bg-white text-[12.5px]"
                    value={commitMessage}
                    onValueChange={setCommitMessage}
                    placeholder={`输入本次变更说明（留空默认记录：更新 ${currentPage.title}）`}
                  />
                </div>

                <SegmentedControl
                  aria-label="编辑器视图模式"
                  value={editLayoutMode}
                  onValueChange={(val) => {
                    if (
                      val === "edit" ||
                      val === "split" ||
                      val === "preview"
                    ) {
                      setEditLayoutMode(val);
                    }
                  }}
                >
                  <SegmentedControlItem value="edit">
                    <FileCode2 size={12} aria-hidden="true" />
                    编辑
                  </SegmentedControlItem>
                  <SegmentedControlItem value="split">
                    <Columns2 size={12} aria-hidden="true" />
                    分屏
                  </SegmentedControlItem>
                  <SegmentedControlItem value="preview">
                    <Eye size={12} aria-hidden="true" />
                    预览
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>

              {draftWarnings.length > 0 && (
                <Collapsible
                  open={draftLintOpen}
                  onOpenChange={setDraftLintOpen}
                  className="shrink-0 rounded-none border-x-0 border-t-0 border-b border-[#EAECEF] bg-[#FFFBEB]/60"
                >
                  <CollapsibleTrigger className="justify-between px-4 py-1.5 text-[12px] font-normal text-[#9A4A00] hover:bg-[#FEF3C7]/40">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <AlertTriangle
                        size={12}
                        className="shrink-0 text-[#D97706]"
                        aria-hidden="true"
                      />
                      <span className="truncate">
                        保存前校验：发现 {draftWarnings.length} 项待处理（DLP /
                        Mermaid / 格式）
                      </span>
                    </span>
                    <ChevronRight
                      size={13}
                      className={cn(
                        "shrink-0 text-[#B45309] transition-transform duration-150",
                        draftLintOpen && "rotate-90",
                      )}
                      aria-hidden="true"
                    />
                  </CollapsibleTrigger>
                  <CollapsiblePanel className="max-h-[160px] overflow-y-auto border-t border-[#F3E8D2] bg-white px-4 py-2">
                    <ul className="m-0 flex list-none flex-col gap-1 p-0">
                      {draftWarnings.map((warning, index) => (
                        <li
                          key={`${warning.code}-${index}`}
                          className="flex items-start gap-2 text-[12px] leading-snug text-[#4B5563]"
                        >
                          <span className="mt-0.5 shrink-0 rounded bg-[#FEF3C7] px-1.5 py-0.5 font-mono text-[10.5px] text-[#9A4A00]">
                            {warning.code}
                          </span>
                          <span>{warning.message}</span>
                        </li>
                      ))}
                    </ul>
                  </CollapsiblePanel>
                </Collapsible>
              )}

              {editLayoutMode === "split" ? (
                <ResizablePanelGroup
                  orientation="horizontal"
                  className="min-h-0 flex-1"
                >
                  <ResizablePanel
                    id="wiki-editor-source"
                    defaultSize="50%"
                    minSize="28%"
                  >
                    <div className="flex h-full min-h-0 flex-col bg-white">
                      <div className="border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2 text-xs font-medium text-[#6B7280]">
                        Markdown 源码
                      </div>
                      <Textarea
                        aria-label="Markdown 源码"
                        className="min-h-0 flex-1 resize-none rounded-none border-0 p-4 font-mono text-[13px] leading-relaxed shadow-none focus:border-0 focus:shadow-none"
                        value={draftMarkdown}
                        onValueChange={setDraftMarkdown}
                        spellCheck={false}
                      />
                    </div>
                  </ResizablePanel>
                  <ResizableHandle withHandle />
                  <ResizablePanel
                    id="wiki-editor-preview"
                    defaultSize="50%"
                    minSize="28%"
                  >
                    <div className="flex h-full min-h-0 flex-col bg-white">
                      <div className="border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2 text-xs font-medium text-[#6B7280]">
                        实时渲染预览
                      </div>
                      <div className="min-h-0 flex-1 overflow-y-auto px-7 py-5">
                        <div className="mx-auto max-w-[74ch]">
                          <MarkdownView
                            markdown={debouncedDraft}
                            currentPath={currentPage.path}
                            sourceMap={sourceMap}
                            onOpenSource={openEvidenceSource}
                          />
                        </div>
                      </div>
                    </div>
                  </ResizablePanel>
                </ResizablePanelGroup>
              ) : editLayoutMode === "edit" ? (
                <div className="flex min-h-0 flex-1 flex-col bg-white">
                  <Textarea
                    aria-label="Markdown 源码"
                    className="min-h-0 flex-1 resize-none rounded-none border-0 p-5 font-mono text-[13px] leading-relaxed shadow-none focus:border-0 focus:shadow-none"
                    value={draftMarkdown}
                    onValueChange={setDraftMarkdown}
                    spellCheck={false}
                  />
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-y-auto bg-white px-8 py-6">
                  <div className="mx-auto max-w-[74ch]">
                    <MarkdownView
                      markdown={debouncedDraft}
                      currentPath={currentPage.path}
                      sourceMap={sourceMap}
                      onOpenSource={openEvidenceSource}
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {!isDesktop && (
          <Sheet open={mobileTreeOpen} onOpenChange={setMobileTreeOpen}>
            <SheetContent
              side="left"
              showCloseButton={false}
              className="w-[290px] max-w-[85vw] gap-0 p-0"
            >
              <SheetHeader className="sr-only">
                <SheetTitle>文档目录树</SheetTitle>
                <SheetDescription>选择或筛选当前知识库的文档</SheetDescription>
              </SheetHeader>
              {treePanelContent}
            </SheetContent>
          </Sheet>
        )}

        {!isDesktop && currentPage && (
          <Sheet
            open={mobileInspectorOpen}
            onOpenChange={setMobileInspectorOpen}
          >
            <SheetContent
              side="right"
              showCloseButton={false}
              className="w-[340px] max-w-[90vw] gap-0 p-0"
            >
              <SheetHeader className="sr-only">
                <SheetTitle>大纲与依据</SheetTitle>
                <SheetDescription>
                  查看本页章节目录、关联文档与引用依据
                </SheetDescription>
              </SheetHeader>
              {inspectorPanelContent}
            </SheetContent>
          </Sheet>
        )}

        <Dialog open={creatingPage} onOpenChange={setCreatingPage}>
          <DialogBackdrop />
          <DialogContent className="max-w-lg">
            <div className="flex items-start justify-between gap-3">
              <div>
                <DialogTitle>新建知识文档</DialogTitle>
                <DialogDescription className="mt-1">
                  创建新的 Markdown 文档并自动保存版本记录。
                </DialogDescription>
              </div>
              <DialogClose
                aria-label="关闭新建文档弹窗"
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
              >
                <X size={15} aria-hidden="true" />
              </DialogClose>
            </div>

            <form className="flex flex-col gap-4" onSubmit={handleCreatePage}>
              <Field name="newPageTitle">
                <FieldLabel>页面标题</FieldLabel>
                <Input
                  value={newPageTitle}
                  onValueChange={setNewPageTitle}
                  placeholder="例如：认证与鉴权架构"
                  required
                />
              </Field>

              <div className="grid grid-cols-2 gap-3 max-[480px]:grid-cols-1">
                <Field name="newPageDir">
                  <FieldLabel>所属目录</FieldLabel>
                  <Select
                    items={pageDirOptions}
                    value={newPageDir}
                    onValueChange={(val) => {
                      if (typeof val === "string" && val) setNewPageDir(val);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {pageDirOptions.map((d) => (
                        <SelectItem key={d.value} value={d.value}>
                          {d.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field name="newPageType">
                  <FieldLabel>文档类型</FieldLabel>
                  <Select
                    items={OKF_PAGE_TYPES}
                    value={newPageType}
                    onValueChange={(val) => {
                      if (typeof val === "string" && val) setNewPageType(val);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {OKF_PAGE_TYPES.map((t) => (
                        <SelectItem key={t.value} value={t.value}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              {useCustomPath ? (
                <Field name="newPageCustomPath">
                  <div className="flex items-center justify-between">
                    <FieldLabel>自定义文件路径</FieldLabel>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="h-5 px-1.5 text-[11.5px] text-[#6B7280]"
                      onClick={() => {
                        setUseCustomPath(false);
                        setNewPageCustomPath("");
                      }}
                    >
                      恢复自动生成
                    </Button>
                  </div>
                  <Input
                    className="font-mono text-xs"
                    value={newPageCustomPath}
                    onValueChange={setNewPageCustomPath}
                    placeholder="architecture/auth.md"
                  />
                </Field>
              ) : (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-3 py-2 text-[12px] text-[#6B7280]">
                  <span className="truncate font-mono">
                    {computedNewPagePath
                      ? `目标路径：${computedNewPagePath}`
                      : "输入标题后将自动生成路径"}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-6 shrink-0 px-2 text-[11.5px] text-[#256FE8]"
                    onClick={() => {
                      setNewPageCustomPath(computedNewPagePath);
                      setUseCustomPath(true);
                    }}
                  >
                    自定义路径
                  </Button>
                </div>
              )}

              {duplicateCandidates.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[12px] text-[#6B7280]">
                  <span>检测到相似文档：</span>
                  <button
                    type="button"
                    onClick={() => {
                      const target = duplicateCandidates[0].path;
                      setCreatingPage(false);
                      setDuplicateCandidates([]);
                      navigateToRelatedPage(target);
                    }}
                    className="cursor-pointer font-mono text-[11.5px] text-[#1B5FD6] hover:underline"
                  >
                    {duplicateCandidates[0].path}
                  </button>
                  {duplicateCandidates.length > 1 && (
                    <span className="font-mono text-[11px] text-[#9CA3AF]">
                      等 {duplicateCandidates.length} 篇
                    </span>
                  )}
                  <span>，建议先查看避免重复</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCreatingPage(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={saving || !newPageTitle.trim()}
                >
                  {saving ? "创建中..." : "创建并编辑"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <Dialog
          open={moveDialogOpen}
          onOpenChange={(open) => {
            if (!movingPage) setMoveDialogOpen(open);
          }}
        >
          <DialogBackdrop />
          <DialogContent className="max-w-md">
            <div className="flex items-start justify-between gap-3">
              <div>
                <DialogTitle>移动 / 重命名文档</DialogTitle>
                <DialogDescription className="mt-1">
                  当前路径：{currentPage?.path ?? ""}
                </DialogDescription>
              </div>
              <DialogClose
                aria-label="关闭移动文档弹窗"
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-[#6B7280] hover:bg-[#F3F4F6] hover:text-[#0F0F10]"
              >
                <X size={15} aria-hidden="true" />
              </DialogClose>
            </div>

            <form className="flex flex-col gap-4" onSubmit={handleMovePage}>
              <Field name="moveTargetPath">
                <FieldLabel>目标路径</FieldLabel>
                <Input
                  className="font-mono text-xs"
                  value={moveTargetPath}
                  disabled={movingPage}
                  onValueChange={setMoveTargetPath}
                  placeholder="例如：guides/getting-started.md"
                  required
                />
              </Field>

              <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px] text-[#4B5563]">
                <Checkbox
                  checked={moveRewriteLinks}
                  disabled={movingPage}
                  onCheckedChange={(checked) =>
                    setMoveRewriteLinks(Boolean(checked))
                  }
                />
                <span>自动更新其他文档的引用链接</span>
              </label>

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={movingPage}
                  onClick={() => setMoveDialogOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    movingPage ||
                    !moveTargetPath.trim() ||
                    normalizeWikiPath(moveTargetPath.trim()) ===
                      normalizeWikiPath(currentPage?.path ?? "")
                  }
                >
                  {movingPage ? "移动中..." : "确认移动"}
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <WikiHistoryDrawer
          open={historyOpen}
          pagePath={currentPage?.path ?? ""}
          revisions={revisions}
          loadingHistory={loadingHistory}
          fromSha={fromSha}
          toSha={toSha}
          diff={diff}
          diffError={diffError}
          loadingDiff={loadingDiff}
          rollingBack={rollingBack}
          canWrite={canWritePage}
          onOpenChange={setHistoryOpen}
          onSelectFromSha={setFromSha}
          onSelectToSha={setToSha}
          onRequestRollback={(rev) => {
            if (canWritePage) setPendingRollbackRev(rev);
          }}
        />

        <SourceChunkDrawer
          config={config}
          kbId={kb.id}
          sourceId={chunkTarget?.sourceId ?? null}
          initialSource={
            chunkTarget
              ? (sources.find((s) => s.id === chunkTarget.sourceId) ?? null)
              : null
          }
          highlightLines={chunkTarget?.highlightLines}
          onClose={() => setChunkTarget(null)}
        />

        <AlertDialog
          open={pendingDiscardAction !== null}
          onOpenChange={(open) => {
            if (!open) setPendingDiscardAction(null);
          }}
        >
          <AlertDialogBackdrop />
          <AlertDialogContent>
            <AlertDialogTitle>放弃未保存的文档修改？</AlertDialogTitle>
            <AlertDialogDescription>
              当前正在编辑「{currentPage?.title ?? ""}
              」，继续操作将丢失尚未提交的 Markdown 变更。
            </AlertDialogDescription>
            <div className="flex justify-end gap-2">
              <AlertDialogClose>继续编辑</AlertDialogClose>
              <AlertDialogClose
                value="confirm"
                destructive
                onClick={() => {
                  const action = pendingDiscardAction;
                  setPendingDiscardAction(null);
                  action?.();
                }}
              >
                放弃修改
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog
          open={confirmDeletePageOpen}
          onOpenChange={setConfirmDeletePageOpen}
        >
          <AlertDialogBackdrop />
          <AlertDialogContent>
            <AlertDialogTitle>
              确认删除页面「{currentPage?.path ?? ""}」？
            </AlertDialogTitle>
            <AlertDialogDescription>
              将从「{kb.name}」移除 {currentPage?.path ?? ""}
              ，并把删除变更提交至 Git 历史。
            </AlertDialogDescription>
            <div className="flex justify-end gap-2">
              <AlertDialogClose>取消</AlertDialogClose>
              <AlertDialogClose
                value="confirm"
                destructive
                data-agent-confirm={`删除知识库 ${kb.name} 中的页面 ${currentPage?.path ?? ""}`}
                onClick={() => {
                  setConfirmDeletePageOpen(false);
                  void handleDeletePage();
                }}
              >
                永久删除页面
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog
          open={pendingRollbackRev !== null}
          onOpenChange={(open) => {
            if (!open) setPendingRollbackRev(null);
          }}
        >
          <AlertDialogBackdrop />
          <AlertDialogContent>
            <AlertDialogTitle>
              确认回滚至版本 {pendingRollbackRev?.sha.slice(0, 8) ?? ""}？
            </AlertDialogTitle>
            <AlertDialogDescription>
              将把 {currentPage?.path ?? ""} 恢复为提交{" "}
              {pendingRollbackRev?.sha.slice(0, 8) ?? ""}（
              {pendingRollbackRev?.message ?? ""}）的内容，并生成一条新的 Git
              提交记录。
            </AlertDialogDescription>
            <div className="flex justify-end gap-2">
              <AlertDialogClose>取消</AlertDialogClose>
              <AlertDialogClose
                value="confirm"
                destructive
                data-agent-confirm={`将页面 ${currentPage?.path ?? ""} 回滚至版本 ${pendingRollbackRev?.sha.slice(0, 8) ?? ""}`}
                onClick={() => {
                  const target = pendingRollbackRev;
                  setPendingRollbackRev(null);
                  if (target) void handleRollback(target.sha);
                }}
              >
                确认回滚
              </AlertDialogClose>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </PageShell>
  );
}
