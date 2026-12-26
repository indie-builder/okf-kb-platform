import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  GitCommitHorizontal,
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
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deletePage,
  getClaims,
  getGraph,
  getPageContent,
  getPageDiff,
  getPageHistory,
  listPages,
  rollbackPage,
  savePageContent,
} from "@/api";
import { PageHeader, PageShell } from "@/components/layout/PageShell";
import { MarkdownView } from "@/components/MarkdownView";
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
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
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
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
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
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  Claim,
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
  colorForType,
  extractMarkdownToc,
  formatRelativeTime,
  localizeOkfType,
  normalizeWikiPath,
} from "@/utils/markdown";

interface WikiViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  requestedPath?: string;
  requestedSection?: string;
  immersive?: boolean;
  onToggleImmersive?: () => void;
  onPathChange?: (path: string) => void;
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
  immersive = false,
  onToggleImmersive,
  onPathChange,
  onNotify,
}: WikiViewProps) {
  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [graphNodes, setGraphNodes] = useState<Map<string, WikiNode>>(
    () => new Map(),
  );
  const [loadingPages, setLoadingPages] = useState(true);
  const [treeFilter, setTreeFilter] = useState("");
  const [treeOpen, setTreeOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [expandedDirs, setExpandedDirs] = useState<string[]>([]);

  const [selectedPath, setSelectedPath] = useState<string>("");
  const [activeSection, setActiveSection] = useState<string | undefined>(
    undefined,
  );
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
  const [draftMarkdown, setDraftMarkdown] = useState("");
  const [commitMessage, setCommitMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const [creatingPage, setCreatingPage] = useState(false);
  const [newPageTitle, setNewPageTitle] = useState("");
  const [newPageDir, setNewPageDir] = useState("__root__");
  const [newPageCustomPath, setNewPageCustomPath] = useState("");
  const [useCustomPath, setUseCustomPath] = useState(false);
  const [newPageType, setNewPageType] = useState("Reference");

  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<PageRevision[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [fromSha, setFromSha] = useState("");
  const [toSha, setToSha] = useState("");
  const [diff, setDiff] = useState<PageDiff | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [confirmDeletePageOpen, setConfirmDeletePageOpen] = useState(false);
  const [pendingRollbackRev, setPendingRollbackRev] =
    useState<PageRevision | null>(null);

  const readerScrollRef = useRef<HTMLDivElement | null>(null);

  const loadPagesList = useCallback(async () => {
    setLoadingPages(true);
    try {
      const [pageList, claimsData, graphData] = await Promise.all([
        listPages(config, kb.id),
        getClaims(config, kb.id).catch(() => ({ pages: {}, issues: [] })),
        getGraph(config, kb.id).catch(() => null),
      ]);
      setPages(pageList);
      setKbIssues(claimsData.issues ?? []);
      setGraphNodes(
        new Map((graphData?.nodes ?? []).map((node) => [node.id, node])),
      );
      setExpandedDirs(collectFolderIds(buildPageTree(pageList)));
      setSelectedPath((prev) => {
        if (
          requestedPath &&
          pageList.some(
            (p) =>
              normalizeWikiPath(p.path) === normalizeWikiPath(requestedPath),
          )
        ) {
          return (
            pageList.find(
              (p) =>
                normalizeWikiPath(p.path) === normalizeWikiPath(requestedPath),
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
        err instanceof Error ? err.message : "加载 OKF 文档列表失败",
        "error",
      );
    } finally {
      setLoadingPages(false);
    }
  }, [config, kb.id, onNotify, requestedPath]);

  useEffect(() => {
    void loadPagesList();
  }, [loadPagesList]);

  useEffect(() => {
    if (!requestedPath) return;
    const target = normalizeWikiPath(requestedPath);
    const matched = pages.find((p) => normalizeWikiPath(p.path) === target);
    setSelectedPath(matched ? matched.path : requestedPath);
    setActiveSection(requestedSection);
    setMode("read");
  }, [requestedPath, requestedSection, pages]);

  const loadPageDetail = useCallback(
    async (pagePath: string) => {
      if (!pagePath) {
        setCurrentPage(null);
        setPageClaims(undefined);
        return;
      }
      setLoadingPage(true);
      setPageError(null);
      try {
        const res = await getPageContent(config, kb.id, pagePath);
        setCurrentPage(res.page);
        setDraftMarkdown(res.page.markdown);
        setPageClaims(res.claims);
        setValidation(res.validation);
        onPathChange?.(res.page.path);
      } catch (err) {
        setPageError(
          err instanceof Error ? err.message : "加载 OKF 文档内容失败",
        );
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

  const allTypes = useMemo(
    () => [...new Set(pages.map((p) => p.type))].sort(),
    [pages],
  );

  const tocItems = useMemo(
    () => (currentPage ? extractMarkdownToc(currentPage.markdown) : []),
    [currentPage],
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

  const revisionOptions = useMemo(
    () =>
      revisions.map((r) => ({
        value: r.sha,
        label: `${r.sha.slice(0, 8)} - ${r.message.slice(0, 32)}`,
      })),
    [revisions],
  );

  const scrollToHeading = (slug: string) => {
    setActiveSection(slug);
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

  const navigateToRelatedPage = (targetPath: string) => {
    const clean = normalizeWikiPath(targetPath);
    const found = pages.find((p) => normalizeWikiPath(p.path) === clean);
    setSelectedPath(found ? found.path : clean);
    setActiveSection(undefined);
    setMode("read");
    readerScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSave = async () => {
    if (!currentPage) return;
    setSaving(true);
    try {
      const res = await savePageContent(config, kb.id, {
        path: currentPage.path,
        markdown: draftMarkdown,
        commitMessage: commitMessage.trim() || `Update ${currentPage.path}`,
      });
      setCurrentPage(res.page);
      setDraftMarkdown(res.page.markdown);
      setValidation(res.validation);
      setCommitMessage("");
      setMode("read");
      onNotify(
        res.repaired
          ? "已保存并自动修复 OKF Frontmatter，且已提交至 Git"
          : "文档已保存并提交至 Git",
        "success",
      );
      await loadPagesList();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "保存文档失败", "error");
    } finally {
      setSaving(false);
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
      await loadPagesList();
      setSelectedPath(res.page.path);
      setCurrentPage(res.page);
      setDraftMarkdown(res.page.markdown);
      setMode("edit");
      onNotify(`已新建 OKF 页面 ${res.page.path}`, "success");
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
    getPageDiff(config, kb.id, currentPage.path, fromSha, toSha)
      .then((result) => {
        if (active) setDiff(result);
      })
      .catch(() => {
        if (active) setDiff(null);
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

  const renderTreeItems = (folder: TreeFolder): React.ReactNode => (
    <>
      {folder.folders.map((sub) => (
        <TreeItem key={`dir:${sub.fullPath}`} value={`dir:${sub.fullPath}`}>
          <TreeItemLabel className="font-semibold text-muted-foreground">
            <TreeItemIndicator>
              <ChevronRight size={13} aria-hidden="true" />
            </TreeItemIndicator>
            <Folder size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{sub.name}</span>
          </TreeItemLabel>
          <TreeGroup>{renderTreeItems(sub)}</TreeGroup>
        </TreeItem>
      ))}
      {folder.pages.map((page) => {
        const typeColor = colorForType(page.type, allTypes);
        const isVerified = page.verified.length > 0;
        return (
          <TreeItem key={page.path} value={page.path}>
            <TreeItemLabel>
              <span
                className="size-[7px] shrink-0 rounded-full"
                style={{ backgroundColor: typeColor }}
                title={localizeOkfType(page.type)}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{page.title}</span>
              <span className="inline-flex shrink-0 items-center gap-1">
                {isVerified && (
                  <ShieldCheck
                    size={13}
                    className="text-[#00C352]"
                    aria-hidden="true"
                  />
                )}
                {page.status && page.status !== "stable" && (
                  <span
                    className={cn(
                      "rounded px-1 py-0.5 text-[11px] font-medium",
                      page.status === "deprecated"
                        ? "bg-[#FEF3F2] text-[#B42318]"
                        : "bg-[#FFF7E6] text-[#9A4A00]",
                    )}
                  >
                    {page.status}
                  </span>
                )}
              </span>
            </TreeItemLabel>
          </TreeItem>
        );
      })}
    </>
  );

  return (
    <PageShell>
      <PageHeader
        icon={<BookOpen size={16} />}
        title={immersive ? kb.name : "OKF 知识文档"}
        count={pages.length}
        meta={
          currentPage ? (
            <>
              <span className="text-[#D1D5DB]">/</span>
              <span className="max-w-[240px] truncate font-mono text-[12px] text-[#6B7280]">
                {currentPage.path}
              </span>
              <Badge variant="secondary">
                {localizeOkfType(currentPage.type)}
              </Badge>
              {pageDriftCount > 0 && (
                <Badge variant="warning">
                  <AlertTriangle size={11} aria-hidden="true" />
                  {pageDriftCount} 项漂移
                </Badge>
              )}
            </>
          ) : (
            <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
          )
        }
        actions={
          <>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant={treeOpen ? "secondary" : "ghost"}
                    size="xs"
                    className="h-7 px-2"
                    onClick={() => setTreeOpen((prev) => !prev)}
                    aria-pressed={treeOpen}
                    aria-label={treeOpen ? "收起文档目录树" : "展开文档目录树"}
                  >
                    {treeOpen ? (
                      <PanelLeftClose size={13} aria-hidden="true" />
                    ) : (
                      <PanelLeftOpen size={13} aria-hidden="true" />
                    )}
                    <span className="max-[1080px]:hidden">目录树</span>
                  </Button>
                }
              />
              <TooltipContent>
                {treeOpen ? "收起左侧文档目录树" : "展开左侧文档目录树"}
              </TooltipContent>
            </Tooltip>

            {currentPage && (
              <>
                <SegmentedControl
                  aria-label="OKF 文档阅读或编辑模式"
                  value={mode}
                  onValueChange={(val) => {
                    if (val === "read" || val === "edit") {
                      if (val === "edit")
                        setDraftMarkdown(currentPage.markdown);
                      setMode(val);
                    }
                  }}
                >
                  <SegmentedControlItem value="read">
                    <Eye size={12} aria-hidden="true" />
                    阅读
                  </SegmentedControlItem>
                  <SegmentedControlItem value="edit">
                    <Edit3 size={12} aria-hidden="true" />
                    编辑
                  </SegmentedControlItem>
                </SegmentedControl>

                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => void openHistoryDrawer()}
                >
                  <History size={13} aria-hidden="true" />
                  历史与 Diff
                </Button>
              </>
            )}

            {currentPage && mode === "read" && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant={inspectorOpen ? "secondary" : "ghost"}
                      size="xs"
                      className="h-7 px-2 max-[1080px]:hidden"
                      onClick={() => setInspectorOpen((prev) => !prev)}
                      aria-pressed={inspectorOpen}
                      aria-label={
                        inspectorOpen
                          ? "收起属性与本页大纲"
                          : "展开属性与本页大纲"
                      }
                    >
                      {inspectorOpen ? (
                        <PanelRightClose size={13} aria-hidden="true" />
                      ) : (
                        <PanelRightOpen size={13} aria-hidden="true" />
                      )}
                      <span>属性/大纲</span>
                    </Button>
                  }
                />
                <TooltipContent>
                  {inspectorOpen ? "收起右侧属性与大纲" : "展开右侧属性与大纲"}
                </TooltipContent>
              </Tooltip>
            )}

            {onToggleImmersive && (
              <Button
                variant={immersive ? "default" : "outline"}
                size="xs"
                onClick={onToggleImmersive}
                aria-pressed={immersive}
              >
                {immersive ? (
                  <>
                    <Minimize2 size={12} aria-hidden="true" />
                    退出沉浸
                  </>
                ) : (
                  <>
                    <Maximize2 size={12} aria-hidden="true" />
                    沉浸阅读
                  </>
                )}
              </Button>
            )}

            {currentPage && !immersive && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`更多文档操作 ${currentPage.path}`}
                >
                  <MoreHorizontal size={15} aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem
                    onSelect={() => setCreatingPage((prev) => !prev)}
                  >
                    <FilePlus2 size={13} aria-hidden="true" />
                    新建页面
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    destructive
                    onSelect={() => setConfirmDeletePageOpen(true)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    删除页面
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </>
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white max-[860px]:flex-col">
        {treeOpen && (
          <aside className="flex w-[252px] shrink-0 flex-col border-r border-[#EAECEF] bg-[#FAFAFB] max-[860px]:h-[220px] max-[860px]:w-full max-[860px]:border-r-0 max-[860px]:border-b">
            <div className="flex flex-col gap-2 border-b border-[#EAECEF] p-2.5">
              <div className="flex items-center gap-1.5">
                <InputGroup className="h-8 min-w-0 flex-1 bg-white">
                  <Search
                    size={13}
                    className="shrink-0 text-[#6B7280]"
                    aria-hidden="true"
                  />
                  <Input
                    aria-label="筛选 OKF 文档"
                    value={treeFilter}
                    onValueChange={setTreeFilter}
                    placeholder="搜索文档..."
                  />
                  <InputClear aria-label="清空文档筛选">
                    <X size={12} aria-hidden="true" />
                  </InputClear>
                </InputGroup>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="outline"
                        size="icon-sm"
                        onClick={() => setCreatingPage((prev) => !prev)}
                        aria-label="新建 OKF 文档页面"
                      >
                        <FilePlus2 size={14} aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent>新建页面</TooltipContent>
                </Tooltip>
              </div>
            </div>

            {creatingPage && (
              <form
                className="flex flex-col gap-2.5 border-b border-[#EAECEF] bg-white p-3"
                onSubmit={handleCreatePage}
              >
                <Field name="newPageTitle">
                  <FieldLabel className="text-xs">页面标题</FieldLabel>
                  <Input
                    value={newPageTitle}
                    onValueChange={setNewPageTitle}
                    placeholder="例如：认证与鉴权架构"
                    required
                  />
                </Field>
                <div className="grid grid-cols-2 gap-1.5">
                  <Field name="newPageDir" className="min-w-0">
                    <FieldLabel className="text-xs">所属目录</FieldLabel>
                    <Select
                      items={pageDirOptions}
                      value={newPageDir}
                      onValueChange={(val) => {
                        if (typeof val === "string" && val) setNewPageDir(val);
                      }}
                    >
                      <SelectTrigger className="h-7 text-xs">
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
                  <Field name="newPageType" className="min-w-0">
                    <FieldLabel className="text-xs">OKF 类型</FieldLabel>
                    <Select
                      items={OKF_PAGE_TYPES}
                      value={newPageType}
                      onValueChange={(val) => {
                        if (typeof val === "string" && val) setNewPageType(val);
                      }}
                    >
                      <SelectTrigger className="h-7 text-xs">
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
                      <FieldLabel className="text-xs">自定义路径</FieldLabel>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-5 px-1 text-[11px] text-[#6B7280]"
                        onClick={() => {
                          setUseCustomPath(false);
                          setNewPageCustomPath("");
                        }}
                      >
                        自动生成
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
                  <div className="flex items-center justify-between gap-1 rounded-lg bg-[#FAFAFB] px-2 py-1 text-[11px] text-[#6B7280]">
                    <span className="truncate font-mono">
                      {computedNewPagePath
                        ? `路径：${computedNewPagePath}`
                        : "输入标题自动生成路径"}
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-5 shrink-0 px-1 text-[11px] text-[#256FE8]"
                      onClick={() => {
                        setNewPageCustomPath(computedNewPagePath);
                        setUseCustomPath(true);
                      }}
                    >
                      自定义
                    </Button>
                  </div>
                )}

                <Button
                  type="submit"
                  size="xs"
                  className="w-full"
                  disabled={saving || !newPageTitle.trim()}
                >
                  {saving ? "创建中..." : "创建页面"}
                </Button>
              </form>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-2 pb-5">
              {loadingPages ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  正在加载 OKF 文档目录...
                </div>
              ) : filteredPages.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-7 text-center text-muted-foreground">
                  <FileText size={20} aria-hidden="true" />
                  <p className="m-0 text-[13px]">当前知识库尚无 OKF 文档。</p>
                  <p className="m-0 text-xs">
                    可直接点击上方「新建页面」，或前往左侧「资料库」接入资料并编译。
                  </p>
                </div>
              ) : (
                <Tree
                  aria-label="OKF 知识文档目录树"
                  value={selectedPath || null}
                  expanded={expandedDirs}
                  onExpandedChange={setExpandedDirs}
                  onValueChange={(val) => {
                    if (
                      typeof val === "string" &&
                      val &&
                      !val.startsWith("dir:")
                    ) {
                      setSelectedPath(val);
                      setActiveSection(undefined);
                      setMode("read");
                    }
                  }}
                >
                  {renderTreeItems(tree)}
                </Tree>
              )}
            </div>
          </aside>
        )}

        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-white">
          {loadingPage ? (
            <div className="flex flex-1 items-center justify-center text-[13px] text-muted-foreground">
              正在加载 OKF 文档...
            </div>
          ) : pageError ? (
            <div className="p-6">
              <div className="rounded-xl border border-[#fecdca] bg-[#FEF3F2] px-3.5 py-2.5 text-[13px] text-[#B42318]">
                {pageError}
              </div>
            </div>
          ) : !currentPage ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-muted-foreground">
              <FileText size={28} aria-hidden="true" />
              <h3 className="m-0 text-[15px] font-semibold text-foreground">
                选择或新建一篇 OKF 文档
              </h3>
              <p className="m-0 max-w-md text-[13px]">
                每篇文档均遵循 OKF v0.3 规范，自带 Git 版本历史、Grounded Claims
                溯源与结构化章节索引。
              </p>
            </div>
          ) : mode === "read" ? (
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                ref={readerScrollRef}
                className="min-h-0 min-w-0 flex-1 overflow-y-auto px-10 pt-8 pb-20 max-[860px]:px-5"
              >
                <article className="mx-auto max-w-[74ch]">
                  <header className="mb-7 border-b border-border pb-5">
                    <div className="mb-2 flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
                      {currentPage.path.split("/").map((seg, idx, arr) => (
                        <span
                          key={`${seg}-${idx}`}
                          className="inline-flex items-center gap-1.5"
                        >
                          {idx > 0 && (
                            <ChevronRight size={11} aria-hidden="true" />
                          )}
                          <span
                            className={
                              idx === arr.length - 1
                                ? "font-medium text-foreground"
                                : ""
                            }
                          >
                            {seg}
                          </span>
                        </span>
                      ))}
                    </div>

                    <h1 className="m-0 mb-2.5 text-[30px] font-bold leading-tight tracking-[-0.025em] text-foreground">
                      {currentPage.title}
                    </h1>

                    {currentPage.description && (
                      <p className="m-0 mb-4 text-[15px] leading-relaxed text-[#4B5563]">
                        {currentPage.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
                      <Badge variant="accent">
                        {localizeOkfType(currentPage.type)}
                      </Badge>
                      {currentPage.verified.length > 0 ||
                      pageDriftCount === 0 ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[#007A33]">
                          <CheckCircle2
                            size={13}
                            className="text-[#00C352]"
                            aria-hidden="true"
                          />
                          {currentPage.verified.length > 0
                            ? "已校验"
                            : "证据正常"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-[#9A4A00]">
                          <AlertTriangle size={13} aria-hidden="true" />
                          {pageDriftCount} 项漂移
                        </span>
                      )}
                      <span>·</span>
                      <span>
                        更新于{" "}
                        {formatRelativeTime(
                          currentPage.generated?.at ??
                            currentPage.verified[0]?.at,
                        )}
                      </span>
                      {currentPage.sources.length > 0 && (
                        <>
                          <span>·</span>
                          <span>{currentPage.sources.length} 条溯源证据</span>
                        </>
                      )}
                    </div>

                    {currentPage.tags.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {currentPage.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md bg-background px-2 py-0.5 text-[11px] font-medium text-[#1B5FD6]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </header>

                  {validation &&
                    ((validation.issues && validation.issues.length > 0) ||
                      (validation.errors && validation.errors.length > 0) ||
                      (validation.warnings &&
                        validation.warnings.length > 0)) && (
                      <div className="mb-5 rounded-xl border border-[#fcd99b] bg-[#FFF7E6] px-4 py-2.5 text-[13px] text-[#9A4A00]">
                        <strong>OKF v0.3 校验提示：</strong>{" "}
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
                    activeSection={activeSection}
                    omitLeadingTitle={currentPage.title}
                    omitLeadingDescription={currentPage.description}
                    onNavigateWiki={(targetPath, targetSection) => {
                      const clean = normalizeWikiPath(targetPath);
                      const found = pages.find(
                        (p) => normalizeWikiPath(p.path) === clean,
                      );
                      setSelectedPath(found ? found.path : clean);
                      setActiveSection(targetSection);
                    }}
                  />

                  {displayClaims.length > 0 && (
                    <section
                      id="okf-grounded-claims"
                      className="mt-10 scroll-mt-6 border-t border-border pt-6"
                    >
                      <div className="mb-3.5 flex items-center justify-between">
                        <h2 className="m-0 text-base font-bold text-foreground">
                          Grounded Claims ({displayClaims.length})
                        </h2>
                        {pageDriftCount === 0 ? (
                          <Badge variant="success">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            全部证据已校验
                          </Badge>
                        ) : (
                          <Badge variant="warning">
                            <AlertTriangle size={12} aria-hidden="true" />
                            {pageDriftCount} 项漂移
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-col gap-2.5">
                        {displayClaims.map((claim) => (
                          <div
                            key={claim.id}
                            className="rounded-xl border border-border bg-background p-3.5"
                          >
                            <div className="mb-1.5 flex items-center justify-between gap-2">
                              <code className="rounded-lg border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-foreground">
                                {claim.id}
                              </code>
                              {claim.issue ? (
                                <Badge
                                  variant={
                                    claim.issue.kind === "unresolved"
                                      ? "destructive"
                                      : "warning"
                                  }
                                >
                                  {claim.issue.kind}
                                </Badge>
                              ) : (
                                <Badge variant="success">已验证</Badge>
                              )}
                            </div>
                            <p className="m-0 mb-2 text-sm text-foreground">
                              {claim.statement}
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {claim.evidence.map((ref) => (
                                <code
                                  key={ref}
                                  className="rounded-lg border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-foreground"
                                >
                                  {ref}
                                </code>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </article>
              </div>

              {inspectorOpen && (
                <aside
                  aria-label="本页目录与溯源信息"
                  className="hidden w-[264px] shrink-0 flex-col gap-5 overflow-y-auto border-l border-[#EAECEF] bg-[#FAFAFB] px-4 py-6 lg:flex"
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <ListTree
                        size={13}
                        className="text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span>本页目录</span>
                    </div>
                    {tocItems.length === 0 ? (
                      <p className="m-0 text-xs text-muted-foreground">
                        暂无 H2 / H3 章节标题
                      </p>
                    ) : (
                      <nav
                        aria-label="文档章节大纲"
                        className="flex flex-col gap-0.5"
                      >
                        {tocItems.map((item) => {
                          const active = activeSection === item.slug;
                          return (
                            <Button
                              key={item.slug}
                              variant="ghost"
                              className={cn(
                                "h-auto w-full justify-start rounded-lg px-2 py-1.5 text-left text-xs leading-snug font-normal whitespace-normal text-muted-foreground hover:bg-secondary hover:text-foreground",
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
                            <div className="flex items-center gap-1 text-xs font-semibold text-foreground">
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
                                  className="h-auto w-full justify-start rounded-lg px-2 py-1 text-left text-xs font-normal text-muted-foreground hover:bg-secondary hover:text-[#1B5FD6]"
                                  onClick={() =>
                                    navigateToRelatedPage(item.path)
                                  }
                                >
                                  <span className="truncate">{item.title}</span>
                                </Button>
                              ))}
                            </div>
                          </div>
                        )}

                        {relatedBacklinks.length > 0 && (
                          <div className="flex flex-col gap-1">
                            <div className="flex items-center gap-1 text-xs font-semibold text-foreground">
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
                                  className="h-auto w-full justify-start rounded-lg px-2 py-1 text-left text-xs font-normal text-muted-foreground hover:bg-secondary hover:text-[#1B5FD6]"
                                  onClick={() =>
                                    navigateToRelatedPage(item.path)
                                  }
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

                  <div className="flex flex-col gap-2.5 text-xs">
                    <div className="flex items-center justify-between font-semibold text-foreground">
                      <span>OKF 溯源与版本</span>
                      <span className="font-mono text-[11px] font-normal tabular-nums text-muted-foreground">
                        {currentPage.versionHash.slice(0, 10)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>生成方式</span>
                      <span className="font-medium text-foreground">
                        {currentPage.generated
                          ? currentPage.generated.by
                          : "人工编写"}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>Grounded Claims</span>
                      {displayClaims.length === 0 ? (
                        <span>暂无</span>
                      ) : pageDriftCount === 0 ? (
                        <Badge variant="success">
                          {displayClaims.length} 条已验
                        </Badge>
                      ) : (
                        <Badge variant="warning">{pageDriftCount} 项漂移</Badge>
                      )}
                    </div>

                    {displayClaims.length > 0 && (
                      <Button
                        variant="outline"
                        size="xs"
                        className="w-full justify-center"
                        onClick={() => scrollToHeading("okf-grounded-claims")}
                      >
                        查看 Claims 详情
                      </Button>
                    )}

                    {currentPage.sources.length > 0 && (
                      <div className="flex flex-col gap-1.5 pt-1">
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                          <Link2 size={11} aria-hidden="true" />
                          引用证据源 ({currentPage.sources.length})
                        </span>
                        <div className="flex flex-col gap-1">
                          {currentPage.sources.map((src) => (
                            <code
                              key={`${src.id ?? ""}-${src.resource}`}
                              className="truncate rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground"
                              title={src.resource}
                            >
                              {src.label || src.resource}
                            </code>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </aside>
              )}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex flex-wrap items-center gap-2 border-b border-[#EAECEF] bg-[#FAFAFB] px-4 py-2">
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
                  aria-label="Git 提交说明"
                  className="h-7 min-w-[200px] flex-1 bg-white text-[12.5px]"
                  value={commitMessage}
                  onValueChange={setCommitMessage}
                  placeholder={`Git 提交说明（留空默认：Update ${currentPage.path}）`}
                />
                <Button size="xs" onClick={handleSave} disabled={saving}>
                  <Save size={13} aria-hidden="true" />
                  {saving ? "校验并提交中..." : "保存并提交 Git"}
                </Button>
              </div>
              <div className="grid min-h-0 flex-1 grid-cols-2 max-[1120px]:grid-cols-1">
                <div className="flex min-h-0 flex-col border-r border-border max-[1120px]:border-r-0 max-[1120px]:border-b">
                  <div className="border-b border-border bg-background px-3.5 py-2 text-xs font-semibold text-muted-foreground">
                    Markdown 与 OKF v0.3 Frontmatter
                  </div>
                  <Textarea
                    aria-label="OKF Markdown 源码"
                    className="min-h-0 flex-1 resize-none rounded-none border-0 p-4 font-mono text-[13px] leading-relaxed shadow-none focus:border-0 focus:shadow-none"
                    value={draftMarkdown}
                    onValueChange={setDraftMarkdown}
                    spellCheck={false}
                  />
                </div>
                <div className="flex min-h-0 flex-col">
                  <div className="border-b border-border bg-background px-3.5 py-2 text-xs font-semibold text-muted-foreground">
                    实时渲染预览
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                    <MarkdownView
                      markdown={draftMarkdown}
                      currentPath={currentPage.path}
                      compact
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        <Drawer side="right" open={historyOpen} onOpenChange={setHistoryOpen}>
          <DrawerBackdrop />
          <DrawerContent initialFocus="content">
            <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <DrawerTitle>Git 版本历史与 Diff</DrawerTitle>
                <DrawerDescription className="truncate">
                  {currentPage?.path ?? ""}
                </DrawerDescription>
              </div>
              <DrawerClose
                aria-label="关闭 Git 历史抽屉"
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X size={16} aria-hidden="true" />
              </DrawerClose>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-[280px_1fr] max-[860px]:grid-cols-1">
              <div className="flex min-h-0 flex-col border-r border-border bg-background max-[860px]:border-r-0 max-[860px]:border-b">
                <div className="border-b border-border px-3.5 py-2.5 text-xs font-semibold text-muted-foreground">
                  提交记录 ({revisions.length})
                </div>
                {loadingHistory ? (
                  <div className="py-7 text-center text-[13px] text-muted-foreground">
                    正在加载 Git 日志...
                  </div>
                ) : revisions.length === 0 ? (
                  <div className="py-7 text-center text-[13px] text-muted-foreground">
                    该页面尚无 Git 提交记录。
                  </div>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-1.5 overflow-y-auto p-2">
                    {revisions.map((rev, index) => {
                      const isTarget = rev.sha === toSha;
                      const parent =
                        rev.parentSha ?? revisions[index + 1]?.sha ?? rev.sha;
                      return (
                        <li
                          key={rev.sha}
                          className={cn(
                            "flex flex-col gap-1.5 rounded-xl border bg-card p-2.5",
                            isTarget
                              ? "border-[#3782FF] bg-[#E6F0FF]"
                              : "border-border",
                          )}
                        >
                          <Button
                            variant="ghost"
                            className="h-auto w-full flex-col items-stretch gap-1 p-0 text-left hover:bg-transparent"
                            onClick={() => {
                              setToSha(rev.sha);
                              setFromSha(parent);
                            }}
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="inline-flex items-center gap-1 font-mono font-semibold text-[#1B5FD6]">
                                <GitCommitHorizontal
                                  size={13}
                                  aria-hidden="true"
                                />
                                {rev.sha.slice(0, 8)}
                              </span>
                              <span className="inline-flex items-center gap-1 text-muted-foreground">
                                <Clock size={11} aria-hidden="true" />
                                {formatRelativeTime(rev.committedAt)}
                              </span>
                            </div>
                            <div className="text-[13px] font-medium text-foreground">
                              {rev.message}
                            </div>
                            <div className="text-xs font-normal text-muted-foreground">
                              {rev.authorName}
                            </div>
                          </Button>

                          {index > 0 && currentPage && (
                            <div className="flex justify-end">
                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  disabled={rollingBack}
                                  aria-label={`更多版本操作 ${rev.sha.slice(0, 8)}`}
                                >
                                  <MoreHorizontal
                                    size={14}
                                    aria-hidden="true"
                                  />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent>
                                  <DropdownMenuItem
                                    destructive
                                    disabled={rollingBack}
                                    onSelect={() => setPendingRollbackRev(rev)}
                                  >
                                    <RotateCcw size={13} aria-hidden="true" />
                                    回滚到此版本 ({rev.sha.slice(0, 7)})
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="flex min-h-0 flex-col">
                <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-3.5 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <Select
                      items={revisionOptions}
                      value={fromSha || null}
                      onValueChange={(val) => {
                        if (typeof val === "string" && val) setFromSha(val);
                      }}
                    >
                      <SelectLabel>基线</SelectLabel>
                      <SelectTrigger className="w-[180px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {revisionOptions.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Select
                      items={revisionOptions}
                      value={toSha || null}
                      onValueChange={(val) => {
                        if (typeof val === "string" && val) setToSha(val);
                      }}
                    >
                      <SelectLabel>目标</SelectLabel>
                      <SelectTrigger className="w-[180px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {revisionOptions.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {diff && (
                    <span className="ml-auto inline-flex gap-2 font-mono text-xs font-semibold tabular-nums">
                      <span className="text-[#007A33]">+{diff.additions}</span>
                      <span className="text-[#B42318]">-{diff.deletions}</span>
                    </span>
                  )}
                </div>

                <Separator />

                <div className="min-h-0 flex-1 overflow-auto bg-background">
                  {loadingDiff ? (
                    <div className="py-7 text-center text-[13px] text-muted-foreground">
                      正在计算差异...
                    </div>
                  ) : !diff ? (
                    <div className="py-7 text-center text-[13px] text-muted-foreground">
                      请选择两个版本以查看变更差异。
                    </div>
                  ) : !diff.unifiedDiff.trim() ? (
                    <div className="py-7 text-center text-[13px] text-muted-foreground">
                      版本 {diff.fromSha.slice(0, 8)} 与{" "}
                      {diff.toSha.slice(0, 8)} 无内容差异。
                    </div>
                  ) : (
                    <pre className="m-0 py-3 font-mono text-xs leading-relaxed">
                      {diff.unifiedDiff.split("\n").map((line, i) => {
                        let cls = "whitespace-pre px-3.5";
                        if (line.startsWith("+++") || line.startsWith("---")) {
                          cls =
                            "whitespace-pre px-3.5 font-semibold text-muted-foreground";
                        } else if (line.startsWith("@@")) {
                          cls =
                            "whitespace-pre bg-[#E6F0FF] px-3.5 font-semibold text-[#1B5FD6]";
                        } else if (line.startsWith("+")) {
                          cls =
                            "whitespace-pre bg-[#E6F9EE] px-3.5 text-[#007A33]";
                        } else if (line.startsWith("-")) {
                          cls =
                            "whitespace-pre bg-[#FEF3F2] px-3.5 text-[#B42318]";
                        }
                        return (
                          <div
                            key={`${diff.fromSha}-${diff.toSha}-${i}`}
                            className={cls}
                          >
                            {line || " "}
                          </div>
                        );
                      })}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          </DrawerContent>
        </Drawer>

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
