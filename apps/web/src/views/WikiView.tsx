import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Edit3,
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
  Plus,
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
  exportOkf,
  getClaims,
  getGraph,
  getPageContent,
  getPageDiff,
  getPageHistory,
  listPages,
  listSources,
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
  DataSource,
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
  const [sources, setSources] = useState<DataSource[]>([]);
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
      a.download = `${kb.slug || kb.id}-okf-v${bundle.okfVersion}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`已导出 ${bundle.files.length} 个 OKF v0.3 文件`, "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "导出 OKF 包失败", "error");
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
        const isVerified = page.verified.length > 0;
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
              <span className="inline-flex shrink-0 items-center gap-1">
                {isDeprecated ? (
                  <span className="rounded bg-[#FEF3F2] px-1.5 py-0.5 text-[10.5px] font-medium text-[#B42318]">
                    已废弃
                  </span>
                ) : isDraft ? (
                  <span
                    className="size-1.5 rounded-full bg-[#F59E0B]"
                    title="草稿"
                    aria-hidden="true"
                  />
                ) : isVerified ? (
                  <span
                    className="size-1.5 rounded-full bg-[#00C352]"
                    title="已校验"
                    aria-hidden="true"
                  />
                ) : null}
              </span>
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

  return (
    <PageShell>
      <PageHeader
        icon={<BookOpen size={16} />}
        title={immersive ? kb.name : "知识文档"}
        meta={
          currentPage ? (
            <>
              <span className="text-[#D1D5DB]">/</span>
              <span className="max-w-[280px] truncate text-[13px] font-medium text-[#4B5563]">
                {currentPage.title}
              </span>
              {pageDriftCount > 0 ? (
                <Badge variant="warning">
                  <AlertTriangle size={11} aria-hidden="true" />
                  {pageDriftCount} 项待校验
                </Badge>
              ) : currentPage.status === "deprecated" ? (
                <Badge variant="destructive">已废弃</Badge>
              ) : currentPage.status === "draft" ? (
                <Badge variant="warning">草稿</Badge>
              ) : (
                <Badge variant="success">已校验</Badge>
              )}
            </>
          ) : (
            <span className="text-[12px] text-[#6B7280]">{kb.name}</span>
          )
        }
        actions={
          mode === "edit" && currentPage ? (
            <>
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setDraftMarkdown(currentPage.markdown);
                  setMode("read");
                }}
              >
                取消编辑
              </Button>
              <Button size="xs" onClick={handleSave} disabled={saving}>
                <Save size={12} aria-hidden="true" />
                {saving ? "校验并提交中..." : "保存并提交"}
              </Button>
            </>
          ) : (
            <>
              {currentPage && (
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setDraftMarkdown(currentPage.markdown);
                    setMode("edit");
                  }}
                >
                  <Edit3 size={12} aria-hidden="true" />
                  编辑
                </Button>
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

              <div
                className="mx-0.5 h-4 w-px bg-[#EAECEF]"
                aria-hidden="true"
              />

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant={treeOpen ? "secondary" : "ghost"}
                      size="icon-sm"
                      onClick={() => setTreeOpen((prev) => !prev)}
                      aria-pressed={treeOpen}
                      aria-label={
                        treeOpen ? "收起文档目录树" : "展开文档目录树"
                      }
                    >
                      {treeOpen ? (
                        <PanelLeftClose size={14} aria-hidden="true" />
                      ) : (
                        <PanelLeftOpen size={14} aria-hidden="true" />
                      )}
                    </Button>
                  }
                />
                <TooltipContent>
                  {treeOpen ? "收起目录树" : "展开目录树"}
                </TooltipContent>
              </Tooltip>

              {currentPage && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => void openHistoryDrawer()}
                        aria-label="查看历史版本与差异对比"
                      >
                        <History size={14} aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent>历史版本</TooltipContent>
                </Tooltip>
              )}

              {currentPage && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant={inspectorOpen ? "secondary" : "ghost"}
                        size="icon-sm"
                        className="max-[1080px]:hidden"
                        onClick={() => setInspectorOpen((prev) => !prev)}
                        aria-pressed={inspectorOpen}
                        aria-label={
                          inspectorOpen ? "收起大纲与溯源" : "展开大纲与溯源"
                        }
                      >
                        {inspectorOpen ? (
                          <PanelRightClose size={14} aria-hidden="true" />
                        ) : (
                          <PanelRightOpen size={14} aria-hidden="true" />
                        )}
                      </Button>
                    }
                  />
                  <TooltipContent>
                    {inspectorOpen ? "收起大纲与溯源" : "展开大纲与溯源"}
                  </TooltipContent>
                </Tooltip>
              )}

              {currentPage && !immersive && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={`更多文档操作 ${currentPage.title}`}
                  >
                    <MoreHorizontal size={15} aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent>
                    <DropdownMenuItem
                      onSelect={() => {
                        setTreeOpen(true);
                        setCreatingPage((prev) => !prev);
                      }}
                    >
                      <FilePlus2 size={13} aria-hidden="true" />
                      新建文档
                    </DropdownMenuItem>
                    {displayClaims.length > 0 && (
                      <DropdownMenuItem
                        onSelect={() => scrollToHeading("okf-grounded-claims")}
                      >
                        <ShieldCheck size={13} aria-hidden="true" />
                        查看溯源声明 ({displayClaims.length})
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => void handleCopyPath()}>
                      <Copy size={13} aria-hidden="true" />
                      复制文档路径
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void handleExportOkf()}>
                      <Download size={13} aria-hidden="true" />
                      导出 OKF 包
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      destructive
                      onSelect={() => setConfirmDeletePageOpen(true)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      删除文档
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )
        }
      />

      <div className="flex min-h-0 flex-1 overflow-hidden bg-white max-[860px]:flex-col">
        {treeOpen && (
          <aside className="flex w-[260px] shrink-0 flex-col border-r border-[#EAECEF] bg-[#FAFAFB] max-[860px]:h-[220px] max-[860px]:w-full max-[860px]:border-r-0 max-[860px]:border-b">
            <div className="flex flex-col gap-2 border-b border-[#EAECEF] px-3 pt-3 pb-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[#4B5563]">
                  全部文档 ({pages.length})
                </span>
                <Button
                  variant={creatingPage ? "secondary" : "ghost"}
                  size="xs"
                  className="h-6 gap-1 px-2 text-[11.5px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                  onClick={() => setCreatingPage((prev) => !prev)}
                  aria-label="新建知识文档"
                >
                  <Plus size={12} aria-hidden="true" />
                  新建
                </Button>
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
                  <header className="mb-7 border-b border-[#EAECEF] pb-5">
                    <h1 className="m-0 mb-2 text-[26px] font-bold leading-[1.25] tracking-[-0.025em] text-[#0F0F10]">
                      {currentPage.title}
                    </h1>

                    {currentPage.description && (
                      <p className="m-0 mb-4 text-[15px] leading-relaxed text-[#4B5563]">
                        {currentPage.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[12px] text-[#6B7280]">
                      <Badge variant="accent">
                        {localizeOkfType(currentPage.type)}
                      </Badge>
                      {currentPage.status &&
                        currentPage.status !== "stable" && (
                          <Badge
                            variant={
                              currentPage.status === "deprecated"
                                ? "destructive"
                                : "warning"
                            }
                          >
                            {localizePageStatus(currentPage.status)}
                          </Badge>
                        )}
                      {pageDriftCount === 0 ? (
                        <span className="inline-flex items-center gap-1 font-medium text-[#007A33]">
                          <CheckCircle2
                            size={13}
                            className="text-[#00C352]"
                            aria-hidden="true"
                          />
                          {currentPage.verified.length > 0
                            ? "证据已校验"
                            : "内容一致"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-medium text-[#9A4A00]">
                          <AlertTriangle size={13} aria-hidden="true" />
                          {pageDriftCount} 项待校验
                        </span>
                      )}
                      <span className="text-[#D1D5DB]">·</span>
                      <span>
                        更新于{" "}
                        {formatRelativeTime(
                          currentPage.generated?.at ??
                            currentPage.verified[0]?.at,
                        )}
                      </span>
                      {displayClaims.length > 0 && (
                        <>
                          <span className="text-[#D1D5DB]">·</span>
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-5 px-1.5 text-[12px] font-medium text-[#1B5FD6] hover:bg-[#E6F0FF]"
                            onClick={() =>
                              scrollToHeading("okf-grounded-claims")
                            }
                          >
                            {displayClaims.length} 条溯源声明
                          </Button>
                        </>
                      )}
                    </div>

                    {currentPage.tags.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {currentPage.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md bg-[#F3F4F6] px-2 py-0.5 text-[11.5px] font-medium text-[#4B5563]"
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

                  {currentPage.sources.length > 0 && (
                    <section className="mt-10 border-t border-[#EAECEF] pt-6">
                      <div className="mb-3 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[#0F0F10]">
                          <Link2
                            size={14}
                            className="text-[#3782FF]"
                            aria-hidden="true"
                          />
                          <span>
                            本页引用资料 ({currentPage.sources.length})
                          </span>
                        </div>
                        {displayClaims.length > 0 && (
                          <Button
                            variant="ghost"
                            size="xs"
                            className="h-6 px-2 text-[12px] text-[#1B5FD6] hover:bg-[#E6F0FF]"
                            onClick={() =>
                              scrollToHeading("okf-grounded-claims")
                            }
                          >
                            查看溯源详情
                          </Button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {currentPage.sources.map((src) => {
                          const resolved = resolveSourceReference(
                            src.resource,
                            sourceMap,
                            src.label,
                          );
                          return (
                            <span
                              key={`${src.id ?? ""}-${src.resource}`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-[#FAFAFB] px-2.5 py-1.5 text-[12.5px] font-medium text-[#0F0F10]"
                            >
                              <FileText
                                size={13}
                                className="shrink-0 text-[#3782FF]"
                                aria-hidden="true"
                              />
                              <span>{resolved.name}</span>
                              {resolved.detail && (
                                <span className="text-[11.5px] font-normal text-[#6B7280]">
                                  · {resolved.detail}
                                </span>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {displayClaims.length > 0 && (
                    <section
                      id="okf-grounded-claims"
                      className="mt-8 scroll-mt-6 border-t border-[#EAECEF] pt-6"
                    >
                      <div className="mb-3.5 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <ShieldCheck
                            size={16}
                            className="text-[#00C352]"
                            aria-hidden="true"
                          />
                          <h2 className="m-0 text-[15px] font-semibold text-[#0F0F10]">
                            可信溯源声明 ({displayClaims.length})
                          </h2>
                        </div>
                        {pageDriftCount === 0 ? (
                          <Badge variant="success">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            全部证据一致
                          </Badge>
                        ) : (
                          <Badge variant="warning">
                            <AlertTriangle size={12} aria-hidden="true" />
                            {pageDriftCount} 项待复核
                          </Badge>
                        )}
                      </div>
                      <div className="divide-y divide-[#ECEEF2] rounded-xl border border-[#EAECEF] bg-white">
                        {displayClaims.map((claim, idx) => (
                          <div
                            key={claim.id}
                            className="flex flex-col gap-2 px-4 py-3.5"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex min-w-0 items-baseline gap-2">
                                <span className="shrink-0 font-mono text-[11.5px] font-medium tabular-nums text-[#6B7280]">
                                  #{idx + 1}
                                </span>
                                <p className="m-0 text-[13.5px] leading-relaxed text-[#0F0F10]">
                                  {claim.statement}
                                </p>
                              </div>
                              {claim.issue ? (
                                <Badge
                                  variant={
                                    claim.issue.kind === "unresolved"
                                      ? "destructive"
                                      : "warning"
                                  }
                                  className="shrink-0"
                                >
                                  {claim.issue.kind === "unresolved"
                                    ? "引用失效"
                                    : "来源已更新"}
                                </Badge>
                              ) : (
                                <Badge variant="success" className="shrink-0">
                                  已验证
                                </Badge>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5 pl-6">
                              {claim.evidence.map((ref) => {
                                const resolved = resolveSourceReference(
                                  ref,
                                  sourceMap,
                                );
                                return (
                                  <span
                                    key={ref}
                                    className="inline-flex items-center gap-1 rounded-md border border-[#EAECEF] bg-[#FAFAFB] px-2 py-0.5 text-[11.5px] text-[#4B5563]"
                                  >
                                    <FileText
                                      size={11}
                                      className="shrink-0 text-[#6B7280]"
                                      aria-hidden="true"
                                    />
                                    <span className="font-medium text-[#0F0F10]">
                                      {resolved.name}
                                    </span>
                                    {resolved.detail && (
                                      <span className="text-[#6B7280]">
                                        · {resolved.detail}
                                      </span>
                                    )}
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {(prevPage || nextPage) && (
                    <nav
                      aria-label="上下篇文档导航"
                      className="mt-10 grid grid-cols-2 gap-3 border-t border-[#EAECEF] pt-6 max-[640px]:grid-cols-1"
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
              </div>

              {inspectorOpen && (
                <aside
                  aria-label="本页目录与溯源信息"
                  className="hidden w-[268px] shrink-0 flex-col gap-5 overflow-y-auto border-l border-[#EAECEF] bg-[#FAFAFB] px-4 py-6 lg:flex"
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F0F10]">
                      <ListTree
                        size={13}
                        className="text-[#3782FF]"
                        aria-hidden="true"
                      />
                      <span>本页目录</span>
                    </div>
                    {tocItems.length === 0 ? (
                      <p className="m-0 text-xs text-[#6B7280]">暂无章节标题</p>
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
                                "h-auto w-full justify-start rounded-lg px-2 py-1.5 text-left text-[12px] leading-snug font-normal whitespace-normal text-[#4B5563] hover:bg-[#F1F2F4] hover:text-[#0F0F10]",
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
                            <div className="flex items-center gap-1 text-[12px] font-semibold text-[#0F0F10]">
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
                                  className="h-auto w-full justify-start rounded-lg px-2 py-1 text-left text-[12px] font-normal text-[#4B5563] hover:bg-[#F1F2F4] hover:text-[#1B5FD6]"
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
                            <div className="flex items-center gap-1 text-[12px] font-semibold text-[#0F0F10]">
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
                                  className="h-auto w-full justify-start rounded-lg px-2 py-1 text-left text-[12px] font-normal text-[#4B5563] hover:bg-[#F1F2F4] hover:text-[#1B5FD6]"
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

                  <div className="flex flex-col gap-2.5 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#0F0F10]">
                        可信溯源与版本
                      </span>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-5 rounded-md bg-white px-1.5 font-mono text-[11px] font-medium tabular-nums text-[#4B5563] hover:bg-[#E6F0FF] hover:text-[#1B5FD6]"
                        onClick={() => void openHistoryDrawer()}
                      >
                        版本 {currentPage.versionHash.slice(0, 7)}
                      </Button>
                    </div>

                    <div className="flex items-center justify-between text-[#6B7280]">
                      <span>整理方式</span>
                      <span className="font-medium text-[#0F0F10]">
                        {humanizeGenerator(currentPage.generated?.by)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-[#6B7280]">
                      <span>溯源声明</span>
                      {displayClaims.length === 0 ? (
                        <span>暂无</span>
                      ) : pageDriftCount === 0 ? (
                        <Badge variant="success">
                          {displayClaims.length} 条已校验
                        </Badge>
                      ) : (
                        <Badge variant="warning">
                          {pageDriftCount} 项待复核
                        </Badge>
                      )}
                    </div>

                    {displayClaims.length > 0 && (
                      <Button
                        variant="outline"
                        size="xs"
                        className="w-full justify-center bg-white"
                        onClick={() => scrollToHeading("okf-grounded-claims")}
                      >
                        查看溯源详情
                      </Button>
                    )}

                    {currentPage.sources.length > 0 && (
                      <div className="flex flex-col gap-1.5 pt-1">
                        <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#6B7280]">
                          <Link2 size={11} aria-hidden="true" />
                          引用原始资料 ({currentPage.sources.length})
                        </span>
                        <div className="flex flex-col gap-1">
                          {currentPage.sources.map((src) => {
                            const resolved = resolveSourceReference(
                              src.resource,
                              sourceMap,
                              src.label,
                            );
                            return (
                              <div
                                key={`${src.id ?? ""}-${src.resource}`}
                                className="flex items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-2.5 py-1.5 text-[11.5px] text-[#0F0F10]"
                                title={resolved.name}
                              >
                                <FileText
                                  size={12}
                                  className="shrink-0 text-[#3782FF]"
                                  aria-hidden="true"
                                />
                                <span className="min-w-0 truncate font-medium">
                                  {resolved.name}
                                </span>
                              </div>
                            );
                          })}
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
                  aria-label="版本变更说明"
                  className="h-7 min-w-[200px] flex-1 bg-white text-[12.5px]"
                  value={commitMessage}
                  onValueChange={setCommitMessage}
                  placeholder={`输入本次变更说明（留空默认记录：更新 ${currentPage.title}）`}
                />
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
