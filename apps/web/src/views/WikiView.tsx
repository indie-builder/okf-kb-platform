import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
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
} from "../api";
import { MarkdownView } from "../components/MarkdownView";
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
} from "../types";
import {
  colorForType,
  formatRelativeTime,
  normalizeWikiPath,
} from "../utils/markdown";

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
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(
    () => new Set(),
  );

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
    if (!window.confirm(`Delete "${currentPage.path}" from ${kb.name}?`))
      return;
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
    if (
      !window.confirm(
        `Roll back "${currentPage.path}" to revision ${sha.slice(0, 8)}?`,
      )
    ) {
      return;
    }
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

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderTreeFolder = (folder: TreeFolder, depth: number) => {
    const isCollapsed = collapsedDirs.has(folder.fullPath);
    return (
      <div key={folder.fullPath || "__root"} className="tree-branch">
        {folder.name && (
          <button
            type="button"
            className="tree-dir-row"
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
            onClick={() => toggleDir(folder.fullPath)}
          >
            {isCollapsed ? (
              <ChevronRight size={13} />
            ) : (
              <ChevronDown size={13} />
            )}
            {isCollapsed ? <Folder size={13} /> : <FolderOpen size={13} />}
            <span className="tree-dir-name">{folder.name}</span>
          </button>
        )}
        {!isCollapsed && (
          <div>
            {folder.folders.map((sub) => renderTreeFolder(sub, depth + 1))}
            {folder.pages.map((page) => {
              const isSelected = page.path === selectedPath;
              const typeColor = colorForType(page.type, allTypes);
              const isVerified = page.verified.length > 0;
              return (
                <button
                  key={page.path}
                  type="button"
                  className={
                    isSelected ? "tree-page-row active" : "tree-page-row"
                  }
                  style={{
                    paddingLeft: `${(folder.name ? depth + 1 : depth) * 14 + 10}px`,
                  }}
                  onClick={() => {
                    setSelectedPath(page.path);
                    setActiveSection(undefined);
                    setMode("read");
                  }}
                >
                  <span
                    className="type-dot"
                    style={{ backgroundColor: typeColor }}
                    title={page.type}
                  />
                  <span className="tree-page-title">{page.title}</span>
                  <span className="tree-page-meta">
                    {isVerified && (
                      <ShieldCheck
                        size={13}
                        className="verified-icon"
                        aria-label="Verified"
                      />
                    )}
                    {page.status && page.status !== "stable" && (
                      <span
                        className={`mini-status mini-status-${page.status === "deprecated" ? "err" : "warn"}`}
                      >
                        {page.status}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="wiki-layout">
      <aside className="wiki-tree-pane">
        <div className="pane-header">
          <div className="search-input-wrap">
            <Search size={13} className="input-icon" />
            <input
              type="text"
              className="input input-with-icon"
              value={treeFilter}
              onChange={(e) => setTreeFilter(e.target.value)}
              placeholder="Filter OKF pages..."
            />
          </div>
          <div className="pane-header-actions">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={() => setCreatingPage((prev) => !prev)}
            >
              <FilePlus2 size={13} />
              New page
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={handleExportOkf}
              title="Export OKF v0.3 JSON bundle"
            >
              <Download size={14} />
            </button>
          </div>
        </div>

        {creatingPage && (
          <form className="inline-create-form" onSubmit={handleCreatePage}>
            <input
              type="text"
              className="input"
              value={newPagePath}
              onChange={(e) => setNewPagePath(e.target.value)}
              placeholder="architecture/auth.md"
              required
            />
            <input
              type="text"
              className="input"
              value={newPageTitle}
              onChange={(e) => setNewPageTitle(e.target.value)}
              placeholder="Page title (optional)"
            />
            <div className="inline-create-row">
              <select
                className="select"
                value={newPageType}
                onChange={(e) => setNewPageType(e.target.value)}
              >
                <option value="Reference">Reference</option>
                <option value="Guide">Guide</option>
                <option value="Overview">Overview</option>
                <option value="Architecture">Architecture</option>
                <option value="Concept">Concept</option>
                <option value="Runbook">Runbook</option>
              </select>
              <button
                type="submit"
                className="btn btn-primary btn-xs"
                disabled={saving}
              >
                Create
              </button>
            </div>
          </form>
        )}

        <div className="tree-scroll">
          {loadingPages ? (
            <div className="empty-state compact">Loading OKF pages...</div>
          ) : filteredPages.length === 0 ? (
            <div className="empty-state compact">
              <FileText size={20} />
              <p>No pages in this knowledge base yet.</p>
              <p className="muted-copy">
                Create a page above or ingest sources and run Compile.
              </p>
            </div>
          ) : (
            renderTreeFolder(tree, 0)
          )}
        </div>
      </aside>

      <section className="wiki-doc-pane">
        {currentPage && (
          <div className="doc-toolbar">
            <div className="doc-path-crumb">
              <span className="mono-path">{currentPage.path}</span>
              <span
                className="type-label"
                style={{ color: colorForType(currentPage.type, allTypes) }}
              >
                {currentPage.type}
              </span>
              {currentPage.status && (
                <span
                  className={`status-pill status-${
                    currentPage.status === "stable"
                      ? "ok"
                      : currentPage.status === "deprecated"
                        ? "err"
                        : "warn"
                  }`}
                >
                  {currentPage.status}
                </span>
              )}
              {pageDriftCount > 0 && (
                <span className="status-pill status-warn">
                  <AlertTriangle size={12} />
                  {pageDriftCount} drift{" "}
                  {pageDriftCount === 1 ? "issue" : "issues"}
                </span>
              )}
            </div>

            <div className="doc-toolbar-right">
              <div className="segmented-control" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "read"}
                  className={mode === "read" ? "seg-item active" : "seg-item"}
                  onClick={() => setMode("read")}
                >
                  <Eye size={13} />
                  Read
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "edit"}
                  className={mode === "edit" ? "seg-item active" : "seg-item"}
                  onClick={() => {
                    setDraftMarkdown(currentPage.markdown);
                    setMode("edit");
                  }}
                >
                  <Edit3 size={13} />
                  Edit
                </button>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={openHistoryDrawer}
              >
                <History size={14} />
                History & Diff
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={handleDeletePage}
                title="Delete page"
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        )}

        {loadingPage ? (
          <div className="empty-state">Loading OKF page...</div>
        ) : pageError ? (
          <div className="doc-canvas">
            <div className="alert alert-error">{pageError}</div>
          </div>
        ) : !currentPage ? (
          <div className="empty-state">
            <FileText size={28} />
            <h3>Select or create an OKF page</h3>
            <p className="muted-copy">
              Pages use OKF v0.3 frontmatter with Git revision history and
              grounded claims.
            </p>
          </div>
        ) : mode === "read" ? (
          <div className="doc-scroll">
            <article className="doc-article">
              <header className="doc-header">
                <h1 className="doc-title">{currentPage.title}</h1>
                {currentPage.description && (
                  <p className="doc-description">{currentPage.description}</p>
                )}

                <dl className="okf-meta-grid">
                  <div className="okf-meta-cell">
                    <dt>Type</dt>
                    <dd>{currentPage.type}</dd>
                  </div>
                  <div className="okf-meta-cell">
                    <dt>Verified</dt>
                    <dd>
                      {currentPage.verified.length > 0 ? (
                        <span className="inline-meta-ok">
                          <CheckCircle2 size={13} />
                          {currentPage.verified
                            .map(
                              (v) =>
                                `${v.by}${v.at ? ` (${formatRelativeTime(v.at)})` : ""}`,
                            )
                            .join(", ")}
                        </span>
                      ) : (
                        <span className="muted-copy">Unverified</span>
                      )}
                    </dd>
                  </div>
                  <div className="okf-meta-cell">
                    <dt>Generated</dt>
                    <dd>
                      {currentPage.generated
                        ? `${currentPage.generated.by}${currentPage.generated.at ? ` (${formatRelativeTime(currentPage.generated.at)})` : ""}`
                        : "Manual"}
                    </dd>
                  </div>
                  <div className="okf-meta-cell">
                    <dt>Version hash</dt>
                    <dd className="tabular-mono">
                      {currentPage.versionHash.slice(0, 12)}
                    </dd>
                  </div>
                </dl>

                {currentPage.tags.length > 0 && (
                  <div className="meta-row">
                    <span className="meta-row-label">Tags</span>
                    <div className="meta-row-values">
                      {currentPage.tags.map((tag) => (
                        <span key={tag} className="meta-tag-text">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {currentPage.sources.length > 0 && (
                  <div className="meta-row">
                    <span className="meta-row-label">
                      <Link2 size={12} />
                      Sources
                    </span>
                    <div className="meta-row-values">
                      {currentPage.sources.map((src, idx) => (
                        <code
                          key={`${src.resource}-${idx}`}
                          className="inline-code"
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
                  <div className="alert alert-warn">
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
                <section className="page-claims-section">
                  <div className="section-heading-row">
                    <h2>Grounded claims ({displayClaims.length})</h2>
                    {pageDriftCount === 0 ? (
                      <span className="status-pill status-ok">
                        <CheckCircle2 size={12} />
                        All grounded
                      </span>
                    ) : (
                      <span className="status-pill status-warn">
                        <AlertTriangle size={12} />
                        {pageDriftCount} drifted
                      </span>
                    )}
                  </div>
                  <div className="claims-grid">
                    {displayClaims.map((claim) => (
                      <div key={claim.id} className="claim-card">
                        <div className="claim-card-head">
                          <code className="inline-code">{claim.id}</code>
                          {claim.issue ? (
                            <span
                              className={`status-pill ${
                                claim.issue.kind === "unresolved"
                                  ? "status-err"
                                  : "status-warn"
                              }`}
                            >
                              {claim.issue.kind}
                            </span>
                          ) : (
                            <span className="status-pill status-ok">
                              Verified
                            </span>
                          )}
                        </div>
                        <p className="claim-statement">{claim.statement}</p>
                        <div className="evidence-list">
                          {claim.evidence.map((ref, idx) => (
                            <code
                              key={`${ref}-${idx}`}
                              className="evidence-ref"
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
          <div className="editor-workspace">
            <div className="editor-commit-bar">
              <input
                type="text"
                className="input commit-input"
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder={`Commit message (default: Update ${currentPage.path})`}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleSave}
                disabled={saving}
              >
                <Save size={14} />
                {saving ? "Validating & committing..." : "Save & commit"}
              </button>
            </div>
            <div className="editor-split">
              <div className="editor-pane">
                <div className="editor-pane-head">
                  Markdown + OKF frontmatter
                </div>
                <textarea
                  className="markdown-textarea"
                  value={draftMarkdown}
                  onChange={(e) => setDraftMarkdown(e.target.value)}
                  spellCheck={false}
                />
              </div>
              <div className="preview-pane">
                <div className="editor-pane-head">Live preview</div>
                <div className="preview-scroll">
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

      {historyOpen && currentPage && (
        <div className="drawer-backdrop" onClick={() => setHistoryOpen(false)}>
          <aside
            className="drawer-panel drawer-wide"
            onClick={(e) => e.stopPropagation()}
            aria-label="Git revision history and diff"
          >
            <div className="drawer-header">
              <div className="drawer-title-group">
                <h2 className="drawer-title">Git History & Unified Diff</h2>
                <span className="mono-subtext">{currentPage.path}</span>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setHistoryOpen(false)}
                aria-label="Close history drawer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="history-drawer-body">
              <div className="revision-list-pane">
                <div className="drawer-subhead">
                  Revisions ({revisions.length})
                </div>
                {loadingHistory ? (
                  <div className="empty-state compact">Loading Git log...</div>
                ) : revisions.length === 0 ? (
                  <div className="empty-state compact">
                    No Git commits recorded yet for this page.
                  </div>
                ) : (
                  <ul className="revision-list">
                    {revisions.map((rev, index) => {
                      const isTarget = rev.sha === toSha;
                      const parent =
                        rev.parentSha ?? revisions[index + 1]?.sha ?? rev.sha;
                      return (
                        <li
                          key={rev.sha}
                          className={
                            isTarget ? "revision-item active" : "revision-item"
                          }
                        >
                          <button
                            type="button"
                            className="revision-select-btn"
                            onClick={() => {
                              setToSha(rev.sha);
                              setFromSha(parent);
                            }}
                          >
                            <div className="revision-top">
                              <span className="revision-sha">
                                <GitCommitHorizontal size={13} />
                                {rev.sha.slice(0, 8)}
                              </span>
                              <span className="revision-time">
                                <Clock size={11} />
                                {formatRelativeTime(rev.committedAt)}
                              </span>
                            </div>
                            <div className="revision-msg">{rev.message}</div>
                            <div className="revision-author">
                              {rev.authorName}
                            </div>
                          </button>
                          {index > 0 && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs rollback-btn"
                              disabled={rollingBack}
                              onClick={() => handleRollback(rev.sha)}
                            >
                              <RotateCcw size={12} />
                              Rollback
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="diff-pane">
                <div className="diff-controls">
                  <label className="diff-select-label">
                    From
                    <select
                      className="select select-sm"
                      value={fromSha}
                      onChange={(e) => setFromSha(e.target.value)}
                    >
                      {revisions.map((r) => (
                        <option key={r.sha} value={r.sha}>
                          {r.sha.slice(0, 8)} - {r.message.slice(0, 32)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="diff-select-label">
                    To
                    <select
                      className="select select-sm"
                      value={toSha}
                      onChange={(e) => setToSha(e.target.value)}
                    >
                      {revisions.map((r) => (
                        <option key={r.sha} value={r.sha}>
                          {r.sha.slice(0, 8)} - {r.message.slice(0, 32)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {diff && (
                    <span className="diff-stats tabular-mono">
                      <span className="diff-stat-add">+{diff.additions}</span>
                      <span className="diff-stat-del">-{diff.deletions}</span>
                    </span>
                  )}
                </div>

                <div className="diff-viewer">
                  {loadingDiff ? (
                    <div className="empty-state compact">Computing diff...</div>
                  ) : !diff ? (
                    <div className="empty-state compact">
                      Select two revisions to inspect changes.
                    </div>
                  ) : !diff.unifiedDiff.trim() ? (
                    <div className="empty-state compact">
                      No line differences between {diff.fromSha.slice(0, 8)} and{" "}
                      {diff.toSha.slice(0, 8)}.
                    </div>
                  ) : (
                    <pre className="unified-diff-pre">
                      {diff.unifiedDiff.split("\n").map((line, i) => {
                        let cls = "diff-line";
                        if (line.startsWith("+++") || line.startsWith("---")) {
                          cls = "diff-line diff-meta";
                        } else if (line.startsWith("@@")) {
                          cls = "diff-line diff-hunk";
                        } else if (line.startsWith("+")) {
                          cls = "diff-line diff-add";
                        } else if (line.startsWith("-")) {
                          cls = "diff-line diff-del";
                        }
                        return (
                          <div key={i} className={cls}>
                            {line || " "}
                          </div>
                        );
                      })}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
