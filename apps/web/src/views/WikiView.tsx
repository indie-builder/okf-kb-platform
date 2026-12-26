import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  GitCommitHorizontal,
  History,
  Link2,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  deletePage,
  exportOkf,
  getClaims,
  getPageContent,
  getPageDiff,
  getPageHistory,
  listPages,
  rollbackPage,
  savePageContent,
} from "@/api";
import { MarkdownView } from "@/components/MarkdownView";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer";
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
} from "@/types";
import {
  colorForType,
  formatRelativeTime,
  normalizeWikiPath,
} from "@/utils/markdown";

interface WikiViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  requestedPath?: string;
  requestedSection?: string;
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
].map((t) => ({ value: t, label: t }));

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
description: Concise summary of ${title}.
tags:
  - ${type.toLowerCase()}
status: draft
---

# ${title}

## Overview

Describe the key concepts, architecture, or operational guidelines here.

## Details

Add grounded references and links to related pages.
`;
}

export function WikiView({
  config,
  kb,
  requestedPath,
  requestedSection,
  onPathChange,
  onNotify,
}: WikiViewProps) {
  const [pages, setPages] = useState<OkfPageSummary[]>([]);
  const [loadingPages, setLoadingPages] = useState(true);
  const [treeFilter, setTreeFilter] = useState("");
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
  const [newPagePath, setNewPagePath] = useState("");
  const [newPageTitle, setNewPageTitle] = useState("");
  const [newPageType, setNewPageType] = useState("Reference");

  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<PageRevision[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [fromSha, setFromSha] = useState("");
  const [toSha, setToSha] = useState("");
  const [diff, setDiff] = useState<PageDiff | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);

  const loadPagesList = useCallback(async () => {
    setLoadingPages(true);
    try {
      const [pageList, claimsData] = await Promise.all([
        listPages(config, kb.id),
        getClaims(config, kb.id).catch(() => ({ pages: {}, issues: [] })),
      ]);
      setPages(pageList);
      setKbIssues(claimsData.issues ?? []);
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
        err instanceof Error ? err.message : "Failed to load KB pages",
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
          err instanceof Error ? err.message : "Failed to load page content",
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

  const revisionOptions = useMemo(
    () =>
      revisions.map((r) => ({
        value: r.sha,
        label: `${r.sha.slice(0, 8)} - ${r.message.slice(0, 32)}`,
      })),
    [revisions],
  );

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
          ? "Page saved with OKF frontmatter auto-repair and Git commit"
          : "Page saved and committed to Git",
        "success",
      );
      await loadPagesList();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to save page",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePage = async (event: React.FormEvent) => {
    event.preventDefault();
    const clean = normalizeWikiPath(newPagePath.trim());
    if (!clean) return;
    const finalPath = clean.endsWith(".md") ? clean : `${clean}.md`;
    const title =
      newPageTitle.trim() ||
      finalPath.split("/").pop()!.replace(/\.md$/i, "").replace(/[-_]/g, " ");
    setSaving(true);
    try {
      const markdown = createNewPageTemplate(title, newPageType);
      const res = await savePageContent(config, kb.id, {
        path: finalPath,
        markdown,
        commitMessage: `Create ${finalPath}`,
      });
      setCreatingPage(false);
      setNewPagePath("");
      setNewPageTitle("");
      await loadPagesList();
      setSelectedPath(res.page.path);
      setCurrentPage(res.page);
      setDraftMarkdown(res.page.markdown);
      setMode("edit");
      onNotify(`Created ${res.page.path}`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to create page",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePage = async () => {
    if (!currentPage) return;
    try {
      await deletePage(config, kb.id, currentPage.path);
      onNotify(`Deleted ${currentPage.path}`, "info");
      setSelectedPath("");
      setCurrentPage(null);
      await loadPagesList();
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to delete page",
        "error",
      );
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
      onNotify(`Exported ${bundle.files.length} OKF files`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to export OKF bundle",
        "error",
      );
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
        err instanceof Error ? err.message : "Failed to load Git history",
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
      onNotify(`Rolled back to ${sha.slice(0, 8)}`, "success");
      await loadPagesList();
      await openHistoryDrawer();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Rollback failed", "error");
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
                title={page.type}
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
                        ? "bg-[#fef2f2] text-[#b91c1c]"
                        : "bg-[#fffbeb] text-[#b45309]",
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
    <div className="flex min-h-0 flex-1 bg-card max-[860px]:flex-col">
      <aside className="flex w-[276px] shrink-0 flex-col border-r border-border bg-background max-[860px]:h-[220px] max-[860px]:w-full max-[860px]:border-r-0 max-[860px]:border-b">
        <div className="flex flex-col gap-2 border-b border-border p-3">
          <InputGroup>
            <Search
              size={13}
              className="shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              aria-label="Filter OKF pages"
              value={treeFilter}
              onValueChange={setTreeFilter}
              placeholder="Filter OKF pages..."
            />
            <InputClear aria-label="Clear OKF page filter">
              <X size={12} aria-hidden="true" />
            </InputClear>
          </InputGroup>
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="outline"
              size="xs"
              onClick={() => setCreatingPage((prev) => !prev)}
            >
              <FilePlus2 size={13} aria-hidden="true" />
              New page
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={handleExportOkf}
              aria-label="Export OKF v0.3 JSON bundle"
            >
              <Download size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>

        {creatingPage && (
          <form
            className="flex flex-col gap-2 border-b border-border bg-card p-3"
            onSubmit={handleCreatePage}
          >
            <Field name="newPagePath">
              <FieldLabel className="text-xs">New page path</FieldLabel>
              <Input
                value={newPagePath}
                onValueChange={setNewPagePath}
                placeholder="architecture/auth.md"
                required
              />
            </Field>
            <Field name="newPageTitle">
              <FieldLabel className="text-xs">New page title</FieldLabel>
              <Input
                value={newPageTitle}
                onValueChange={setNewPageTitle}
                placeholder="Page title (optional)"
              />
            </Field>
            <div className="flex items-end gap-1.5">
              <Field name="newPageType" className="min-w-0 flex-1">
                <FieldLabel className="text-xs">OKF type</FieldLabel>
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
              <Button type="submit" size="sm" disabled={saving}>
                Create page
              </Button>
            </div>
          </form>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-2 pb-5">
          {loadingPages ? (
            <div className="py-7 text-center text-[13px] text-muted-foreground">
              Loading OKF pages...
            </div>
          ) : filteredPages.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-7 text-center text-muted-foreground">
              <FileText size={20} aria-hidden="true" />
              <p className="m-0 text-[13px]">
                No pages in this knowledge base yet.
              </p>
              <p className="m-0 text-xs">
                Create a page above or ingest sources and run Compile.
              </p>
            </div>
          ) : (
            <Tree
              aria-label="OKF wiki pages"
              value={selectedPath || null}
              expanded={expandedDirs}
              onExpandedChange={setExpandedDirs}
              onValueChange={(val) => {
                if (typeof val === "string" && val && !val.startsWith("dir:")) {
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

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        {currentPage && (
          <div className="flex min-h-12 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-mono text-[13px] font-medium text-foreground">
                {currentPage.path}
              </span>
              <span
                className="text-xs font-semibold"
                style={{ color: colorForType(currentPage.type, allTypes) }}
              >
                {currentPage.type}
              </span>
              {currentPage.status && (
                <Badge
                  variant={
                    currentPage.status === "stable"
                      ? "success"
                      : currentPage.status === "deprecated"
                        ? "destructive"
                        : "warning"
                  }
                >
                  {currentPage.status}
                </Badge>
              )}
              {pageDriftCount > 0 && (
                <Badge variant="warning">
                  <AlertTriangle size={12} aria-hidden="true" />
                  {pageDriftCount} drift{" "}
                  {pageDriftCount === 1 ? "issue" : "issues"}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2">
              <SegmentedControl
                aria-label="Wiki document mode"
                value={mode}
                onValueChange={(val) => {
                  if (val === "read" || val === "edit") {
                    if (val === "edit") setDraftMarkdown(currentPage.markdown);
                    setMode(val);
                  }
                }}
              >
                <SegmentedControlItem value="read">
                  <Eye size={13} aria-hidden="true" />
                  Read
                </SegmentedControlItem>
                <SegmentedControlItem value="edit">
                  <Edit3 size={13} aria-hidden="true" />
                  Edit
                </SegmentedControlItem>
              </SegmentedControl>

              <Button variant="outline" size="sm" onClick={openHistoryDrawer}>
                <History size={14} aria-hidden="true" />
                History & Diff
              </Button>

              <AlertDialog>
                <AlertDialogTrigger
                  aria-label={`Delete page ${currentPage.path}`}
                  className={cn(
                    buttonVariants({ variant: "outline", size: "icon" }),
                  )}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </AlertDialogTrigger>
                <AlertDialogBackdrop />
                <AlertDialogContent>
                  <AlertDialogTitle>Delete OKF page?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes {currentPage.path} from {kb.name} and commits
                    the deletion to Git history.
                  </AlertDialogDescription>
                  <div className="flex justify-end gap-2">
                    <AlertDialogClose>Cancel</AlertDialogClose>
                    <AlertDialogClose
                      value="confirm"
                      destructive
                      data-agent-confirm={`Deletes page ${currentPage.path} from ${kb.name}`}
                      onClick={() => void handleDeletePage()}
                    >
                      Delete page permanently
                    </AlertDialogClose>
                  </div>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </div>
        )}

        {loadingPage ? (
          <div className="flex flex-1 items-center justify-center text-[13px] text-muted-foreground">
            Loading OKF page...
          </div>
        ) : pageError ? (
          <div className="p-6">
            <div className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-3.5 py-2.5 text-[13px] text-[#b91c1c]">
              {pageError}
            </div>
          </div>
        ) : !currentPage ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-muted-foreground">
            <FileText size={28} aria-hidden="true" />
            <h3 className="m-0 text-[15px] font-semibold text-foreground">
              Select or create an OKF page
            </h3>
            <p className="m-0 text-[13px]">
              Pages use OKF v0.3 frontmatter with Git revision history and
              grounded claims.
            </p>
          </div>
        ) : mode === "read" ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-10 pt-8 pb-16 max-[860px]:px-5">
            <article className="mx-auto max-w-[78ch]">
              <header className="mb-6 border-b border-border pb-5">
                <h1 className="m-0 mb-2 text-[28px] font-bold leading-tight tracking-tight text-foreground">
                  {currentPage.title}
                </h1>
                {currentPage.description && (
                  <p className="m-0 mb-4 text-[15px] leading-relaxed text-muted-foreground">
                    {currentPage.description}
                  </p>
                )}

                <dl className="m-0 mb-3 grid grid-cols-4 gap-3 rounded-lg border border-border bg-background px-3.5 py-3 max-[1120px]:grid-cols-2">
                  <div>
                    <dt className="mb-0.5 text-xs text-muted-foreground">
                      Type
                    </dt>
                    <dd className="m-0 text-[13px] font-medium text-foreground">
                      {currentPage.type}
                    </dd>
                  </div>
                  <div>
                    <dt className="mb-0.5 text-xs text-muted-foreground">
                      Verified
                    </dt>
                    <dd className="m-0 text-[13px] font-medium text-foreground">
                      {currentPage.verified.length > 0 ? (
                        <span className="inline-flex items-center gap-1 text-[#007A33]">
                          <CheckCircle2
                            size={13}
                            className="text-[#00C352]"
                            aria-hidden="true"
                          />
                          {currentPage.verified
                            .map(
                              (v) =>
                                `${v.by}${v.at ? ` (${formatRelativeTime(v.at)})` : ""}`,
                            )
                            .join(", ")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">
                          Unverified
                        </span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="mb-0.5 text-xs text-muted-foreground">
                      Generated
                    </dt>
                    <dd className="m-0 text-[13px] font-medium text-foreground">
                      {currentPage.generated
                        ? `${currentPage.generated.by}${currentPage.generated.at ? ` (${formatRelativeTime(currentPage.generated.at)})` : ""}`
                        : "Manual"}
                    </dd>
                  </div>
                  <div>
                    <dt className="mb-0.5 text-xs text-muted-foreground">
                      Version hash
                    </dt>
                    <dd className="m-0 font-mono text-xs tabular-nums text-foreground">
                      {currentPage.versionHash.slice(0, 12)}
                    </dd>
                  </div>
                </dl>

                {currentPage.tags.length > 0 && (
                  <div className="mt-2 flex items-baseline gap-2.5 text-[13px]">
                    <span className="min-w-[68px] shrink-0 text-muted-foreground">
                      Tags
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {currentPage.tags.map((tag) => (
                        <span
                          key={tag}
                          className="text-[13px] font-medium text-primary"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {currentPage.sources.length > 0 && (
                  <div className="mt-2 flex items-baseline gap-2.5 text-[13px]">
                    <span className="inline-flex min-w-[68px] shrink-0 items-center gap-1 text-muted-foreground">
                      <Link2 size={12} aria-hidden="true" />
                      Sources
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {currentPage.sources.map((src) => (
                        <code
                          key={`${src.id ?? ""}-${src.resource}`}
                          className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-slate-700"
                        >
                          {src.resource}
                        </code>
                      ))}
                    </div>
                  </div>
                )}
              </header>

              {validation &&
                ((validation.issues && validation.issues.length > 0) ||
                  (validation.errors && validation.errors.length > 0) ||
                  (validation.warnings && validation.warnings.length > 0)) && (
                  <div className="mb-4 rounded-lg border border-[#fde68a] bg-[#fffbeb] px-3.5 py-2.5 text-[13px] text-[#b45309]">
                    <strong>OKF validation notices:</strong>{" "}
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
                <section className="mt-9 border-t border-border pt-6">
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className="m-0 text-base font-bold text-foreground">
                      Grounded claims ({displayClaims.length})
                    </h2>
                    {pageDriftCount === 0 ? (
                      <Badge variant="success">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        All grounded
                      </Badge>
                    ) : (
                      <Badge variant="warning">
                        <AlertTriangle size={12} aria-hidden="true" />
                        {pageDriftCount} drifted
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-col gap-2.5">
                    {displayClaims.map((claim) => (
                      <div
                        key={claim.id}
                        className="rounded-lg border border-border bg-background p-3.5"
                      >
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <code className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700">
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
                            <Badge variant="success">Verified</Badge>
                          )}
                        </div>
                        <p className="m-0 mb-2 text-sm text-foreground">
                          {claim.statement}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {claim.evidence.map((ref) => (
                            <code
                              key={ref}
                              className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700"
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
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-2.5 border-b border-border bg-background px-4 py-2.5">
              <Input
                aria-label="Git commit message"
                className="flex-1"
                value={commitMessage}
                onValueChange={setCommitMessage}
                placeholder={`Commit message (default: Update ${currentPage.path})`}
              />
              <Button size="sm" onClick={handleSave} disabled={saving}>
                <Save size={14} aria-hidden="true" />
                {saving ? "Validating & committing..." : "Save & commit"}
              </Button>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-2 max-[1120px]:grid-cols-1">
              <div className="flex min-h-0 flex-col border-r border-border max-[1120px]:border-r-0 max-[1120px]:border-b">
                <div className="border-b border-border bg-background px-3.5 py-2 text-xs font-semibold text-muted-foreground">
                  Markdown + OKF frontmatter
                </div>
                <Textarea
                  aria-label="OKF Markdown source"
                  className="min-h-0 flex-1 resize-none rounded-none border-0 p-4 font-mono text-[13px] leading-relaxed focus-visible:ring-0"
                  value={draftMarkdown}
                  onValueChange={setDraftMarkdown}
                  spellCheck={false}
                />
              </div>
              <div className="flex min-h-0 flex-col">
                <div className="border-b border-border bg-background px-3.5 py-2 text-xs font-semibold text-muted-foreground">
                  Live preview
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
              <DrawerTitle>Git History & Unified Diff</DrawerTitle>
              <DrawerDescription className="truncate">
                {currentPage?.path ?? ""}
              </DrawerDescription>
            </div>
            <DrawerClose
              aria-label="Close Git history drawer"
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X size={16} aria-hidden="true" />
            </DrawerClose>
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-[280px_1fr] max-[860px]:grid-cols-1">
            <div className="flex min-h-0 flex-col border-r border-border bg-background max-[860px]:border-r-0 max-[860px]:border-b">
              <div className="border-b border-border px-3.5 py-2.5 text-xs font-semibold text-muted-foreground">
                Revisions ({revisions.length})
              </div>
              {loadingHistory ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  Loading Git log...
                </div>
              ) : revisions.length === 0 ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  No Git commits recorded yet for this page.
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
                          "flex flex-col gap-1.5 rounded-lg border bg-card p-2.5",
                          isTarget
                            ? "border-primary bg-accent"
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
                            <span className="inline-flex items-center gap-1 font-mono font-semibold text-primary">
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
                          <AlertDialog>
                            <AlertDialogTrigger
                              disabled={rollingBack}
                              className={cn(
                                buttonVariants({
                                  variant: "outline",
                                  size: "xs",
                                }),
                                "self-start",
                              )}
                            >
                              <RotateCcw size={12} aria-hidden="true" />
                              Rollback {rev.sha.slice(0, 7)}
                            </AlertDialogTrigger>
                            <AlertDialogBackdrop />
                            <AlertDialogContent>
                              <AlertDialogTitle>
                                Roll back to {rev.sha.slice(0, 8)}?
                              </AlertDialogTitle>
                              <AlertDialogDescription>
                                Restores {currentPage.path} to commit{" "}
                                {rev.sha.slice(0, 8)} ({rev.message}) as a new
                                Git commit.
                              </AlertDialogDescription>
                              <div className="flex justify-end gap-2">
                                <AlertDialogClose>Cancel</AlertDialogClose>
                                <AlertDialogClose
                                  value="confirm"
                                  data-agent-confirm={`Rolls back ${currentPage.path} to revision ${rev.sha.slice(0, 8)}`}
                                  onClick={() => void handleRollback(rev.sha)}
                                >
                                  Confirm rollback
                                </AlertDialogClose>
                              </div>
                            </AlertDialogContent>
                          </AlertDialog>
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
                    <SelectLabel>From</SelectLabel>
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
                    <SelectLabel>To</SelectLabel>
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
                    Computing diff...
                  </div>
                ) : !diff ? (
                  <div className="py-7 text-center text-[13px] text-muted-foreground">
                    Select two revisions to inspect changes.
                  </div>
                ) : !diff.unifiedDiff.trim() ? (
                  <div className="py-7 text-center text-[13px] text-muted-foreground">
                    No line differences between {diff.fromSha.slice(0, 8)} and{" "}
                    {diff.toSha.slice(0, 8)}.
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
                          "whitespace-pre bg-sky-100 px-3.5 font-semibold text-sky-900";
                      } else if (line.startsWith("+")) {
                        cls =
                          "whitespace-pre bg-emerald-100 px-3.5 text-emerald-950";
                      } else if (line.startsWith("-")) {
                        cls = "whitespace-pre bg-red-100 px-3.5 text-red-950";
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
    </div>
  );
}
