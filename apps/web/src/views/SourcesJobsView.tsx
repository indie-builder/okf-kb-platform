import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  ExternalLink,
  FileText,
  FileUp,
  GitBranch,
  Globe,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";
import {
  createSourceJson,
  deleteSource,
  getClaims,
  getJob,
  listJobs,
  listSources,
  syncSource,
  triggerCompile,
  uploadSourceFile,
} from "../api";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  DataSource,
  GroundingIssue,
  KbClaimsResponse,
  KnowledgeBase,
} from "../types";
import { formatRelativeTime } from "../utils/markdown";

interface SourcesJobsViewProps {
  config: ApiConfig;
  kb: KnowledgeBase;
  onOpenInWiki: (pagePath: string) => void;
  onKbUpdated: () => void;
  onNotify: (message: string, tone?: "info" | "success" | "error") => void;
}

type IngestTab = "file" | "paste" | "url" | "git" | "connector";

const ACTIVE_JOB_STATUSES = new Set<CompileJobStatus>([
  "pending",
  "planning",
  "generating",
  "finalizing",
]);

const PIPELINE_STAGES: CompileJobStatus[] = [
  "planning",
  "generating",
  "finalizing",
  "complete",
];

function stageState(
  jobStatus: CompileJobStatus,
  stage: CompileJobStatus,
): "done" | "active" | "pending" | "failed" {
  if (jobStatus === "failed")
    return stage === "planning" ? "failed" : "pending";
  if (jobStatus === "complete") return "done";
  const currentIdx = PIPELINE_STAGES.indexOf(jobStatus);
  const stageIdx = PIPELINE_STAGES.indexOf(stage);
  if (currentIdx === -1) return stageIdx === 0 ? "active" : "pending";
  if (stageIdx < currentIdx) return "done";
  if (stageIdx === currentIdx) return "active";
  return "pending";
}

function countGroundedPages(claims: KbClaimsResponse | null): number {
  if (!claims) return 0;
  return Array.isArray(claims.pages)
    ? claims.pages.length
    : Object.keys(claims.pages ?? {}).length;
}

export function SourcesJobsView({
  config,
  kb,
  onOpenInWiki,
  onKbUpdated,
  onNotify,
}: SourcesJobsViewProps) {
  const [sources, setSources] = useState<DataSource[]>([]);
  const [jobs, setJobs] = useState<CompileJob[]>([]);
  const [claimsData, setClaimsData] = useState<KbClaimsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const [ingestTab, setIngestTab] = useState<IngestTab>("file");
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [pasteName, setPasteName] = useState("");
  const [pasteFilename, setPasteFilename] = useState("notes.md");
  const [pasteContent, setPasteContent] = useState("");

  const [urlName, setUrlName] = useState("");
  const [urlValue, setUrlValue] = useState("");

  const [gitName, setGitName] = useState("");
  const [gitRepoUrl, setGitRepoUrl] = useState("");
  const [gitBranch, setGitBranch] = useState("main");

  const [connectorType, setConnectorType] = useState<"feishu" | "notion">(
    "feishu",
  );
  const [connectorName, setConnectorName] = useState("");
  const [connectorUri, setConnectorUri] = useState("");
  const [connectorToken, setConnectorToken] = useState("");

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [srcList, jobList, claims] = await Promise.all([
        listSources(config, kb.id),
        listJobs(config, kb.id),
        getClaims(config, kb.id).catch(() => ({ pages: {}, issues: [] })),
      ]);
      setSources(srcList);
      setJobs(jobList);
      setClaimsData(claims);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to load sources and jobs",
        "error",
      );
    } finally {
      setLoading(false);
    }
  }, [config, kb.id, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activeJobs = useMemo(
    () => jobs.filter((job) => ACTIVE_JOB_STATUSES.has(job.status)),
    [jobs],
  );

  useEffect(() => {
    if (activeJobs.length === 0) return undefined;
    const poll = async () => {
      try {
        const refreshed = await Promise.all(
          activeJobs.map((job) => getJob(config, job.id)),
        );
        const byId = new Map(refreshed.map((j) => [j.id, j]));
        let justCompleted = false;
        setJobs((prev) =>
          prev.map((j) => {
            const next = byId.get(j.id);
            if (!next) return j;
            if (
              ACTIVE_JOB_STATUSES.has(j.status) &&
              !ACTIVE_JOB_STATUSES.has(next.status)
            ) {
              justCompleted = true;
            }
            return next;
          }),
        );
        if (justCompleted) {
          onKbUpdated();
          const latestClaims = await getClaims(config, kb.id).catch(() => null);
          if (latestClaims) setClaimsData(latestClaims);
        }
      } catch {
        return;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [activeJobs, config, kb.id, onKbUpdated]);

  const handleFileUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setSubmitting(true);
    try {
      const uploaded: DataSource[] = [];
      for (const file of Array.from(fileList)) {
        const created = await uploadSourceFile(config, kb.id, file);
        uploaded.push(created);
      }
      setSources((prev) => [...uploaded, ...prev]);
      onNotify(
        `Ingested ${uploaded.length} ${uploaded.length === 1 ? "file" : "files"}`,
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "File upload failed",
        "error",
      );
    } finally {
      setSubmitting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handlePasteSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pasteName.trim() || !pasteContent.trim()) return;
    setSubmitting(true);
    try {
      const created = await createSourceJson(config, kb.id, {
        type: "upload",
        name: pasteName.trim(),
        filename: pasteFilename.trim() || `${pasteName.trim()}.md`,
        content: pasteContent,
        mimeType: "text/markdown",
      });
      setSources((prev) => [created, ...prev]);
      setPasteName("");
      setPasteContent("");
      onNotify(`Added "${created.name}"`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to add pasted content",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleUrlSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!urlValue.trim()) return;
    setSubmitting(true);
    try {
      const cleanUrl = urlValue.trim();
      const created = await createSourceJson(config, kb.id, {
        type: "url",
        name: urlName.trim() || cleanUrl,
        uri: cleanUrl,
        url: cleanUrl,
        config: { url: cleanUrl },
      });
      setSources((prev) => [created, ...prev]);
      setUrlName("");
      setUrlValue("");
      onNotify(`Ingested URL source "${created.name}"`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to add URL source",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGitSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!gitRepoUrl.trim()) return;
    setSubmitting(true);
    try {
      const cleanRepo = gitRepoUrl.trim();
      const created = await createSourceJson(config, kb.id, {
        type: "git",
        name:
          gitName.trim() ||
          cleanRepo
            .split("/")
            .pop()
            ?.replace(/\.git$/, "") ||
          "Git Repo",
        uri: cleanRepo,
        repoUrl: cleanRepo,
        config: {
          repoUrl: cleanRepo,
          branch: gitBranch.trim() || "main",
        },
      });
      setSources((prev) => [created, ...prev]);
      setGitName("");
      setGitRepoUrl("");
      onNotify(`Added Git repository "${created.name}"`, "success");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to add Git repository",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConnectorSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!connectorName.trim() || !connectorUri.trim()) return;
    setSubmitting(true);
    try {
      const created = await createSourceJson(config, kb.id, {
        type: connectorType,
        name: connectorName.trim(),
        uri: connectorUri.trim(),
        config: {
          documentId: connectorUri.trim(),
          token: connectorToken.trim() || undefined,
        },
      });
      setSources((prev) => [created, ...prev]);
      setConnectorName("");
      setConnectorUri("");
      setConnectorToken("");
      onNotify(
        `Connected ${connectorType} source "${created.name}"`,
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to add connector",
        "error",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncSource = async (source: DataSource) => {
    setSyncingId(source.id);
    try {
      const res = await syncSource(config, kb.id, source.id);
      setSources((prev) =>
        prev.map((s) => (s.id === source.id ? res.source : s)),
      );
      const driftCount = res.driftIssues?.length ?? 0;
      onNotify(
        driftCount > 0
          ? `Synced "${source.name}" (${driftCount} drift issues detected)`
          : `Synced "${source.name}"`,
        driftCount > 0 ? "info" : "success",
      );
      const latestClaims = await getClaims(config, kb.id).catch(() => null);
      if (latestClaims) setClaimsData(latestClaims);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Source sync failed",
        "error",
      );
    } finally {
      setSyncingId(null);
    }
  };

  const handleDeleteSource = async (source: DataSource) => {
    if (!window.confirm(`Remove source "${source.name}"?`)) return;
    try {
      await deleteSource(config, kb.id, source.id);
      setSources((prev) => prev.filter((s) => s.id !== source.id));
      onNotify(`Removed source "${source.name}"`, "info");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to delete source",
        "error",
      );
    }
  };

  const handleTriggerCompile = async (mode: "full" | "incremental") => {
    setCompiling(true);
    try {
      const job = await triggerCompile(config, kb.id, {
        mode,
        language: kb.language,
      });
      setJobs((prev) => [job, ...prev]);
      onNotify(
        `Started ${mode === "full" ? "full init" : "incremental update"} OKF compile job`,
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Failed to trigger compilation",
        "error",
      );
    } finally {
      setCompiling(false);
    }
  };

  const issues: GroundingIssue[] = claimsData?.issues ?? [];

  return (
    <div className="sources-layout">
      <div className="sources-header-bar">
        <div>
          <h2>Sources, Compilation & Grounding</h2>
          <p className="muted-copy">
            Ingest documents, codebases, URLs, or connectors and compile
            grounded OKF v0.3 pages.
          </p>
        </div>
        <div className="sources-header-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            <RefreshCw size={14} className={loading ? "spin" : ""} />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => handleTriggerCompile("incremental")}
            disabled={compiling}
          >
            <Play size={14} />
            Compile Update
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => handleTriggerCompile("full")}
            disabled={compiling}
          >
            <Play size={14} />
            {compiling ? "Queueing..." : "Compile OKF Wiki (Init)"}
          </button>
        </div>
      </div>

      <div className="sources-grid">
        <div className="sources-primary-col">
          <section className="panel-section">
            <div className="panel-section-head">
              <h3>Ingest Data Source</h3>
              <div className="segmented-control" role="tablist">
                <button
                  type="button"
                  className={
                    ingestTab === "file" ? "seg-item active" : "seg-item"
                  }
                  onClick={() => setIngestTab("file")}
                >
                  <FileUp size={13} />
                  Upload File
                </button>
                <button
                  type="button"
                  className={
                    ingestTab === "paste" ? "seg-item active" : "seg-item"
                  }
                  onClick={() => setIngestTab("paste")}
                >
                  <FileText size={13} />
                  Paste Markdown
                </button>
                <button
                  type="button"
                  className={
                    ingestTab === "url" ? "seg-item active" : "seg-item"
                  }
                  onClick={() => setIngestTab("url")}
                >
                  <Globe size={13} />
                  Web URL
                </button>
                <button
                  type="button"
                  className={
                    ingestTab === "git" ? "seg-item active" : "seg-item"
                  }
                  onClick={() => setIngestTab("git")}
                >
                  <GitBranch size={13} />
                  Git Repo
                </button>
                <button
                  type="button"
                  className={
                    ingestTab === "connector" ? "seg-item active" : "seg-item"
                  }
                  onClick={() => setIngestTab("connector")}
                >
                  <Cloud size={13} />
                  Feishu / Notion
                </button>
              </div>
            </div>

            {ingestTab === "file" && (
              <div
                className={dragActive ? "dropzone active" : "dropzone"}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  void handleFileUpload(e.dataTransfer.files);
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="sr-only"
                  onChange={(e) => void handleFileUpload(e.target.files)}
                />
                <Upload size={22} />
                <div className="dropzone-title">
                  {submitting
                    ? "Uploading & parsing via docreader..."
                    : "Drop PDF, DOCX, XLSX, PPTX, HTML, Markdown, or code files here"}
                </div>
                <span className="muted-copy">
                  Or click to browse local files (routes through server to
                  Python docreader)
                </span>
              </div>
            )}

            {ingestTab === "paste" && (
              <form className="ingest-form" onSubmit={handlePasteSubmit}>
                <div className="form-row-2">
                  <label className="field-label">
                    Source name
                    <input
                      type="text"
                      className="input"
                      value={pasteName}
                      onChange={(e) => setPasteName(e.target.value)}
                      placeholder="Architecture RFC"
                      required
                    />
                  </label>
                  <label className="field-label">
                    Filename
                    <input
                      type="text"
                      className="input"
                      value={pasteFilename}
                      onChange={(e) => setPasteFilename(e.target.value)}
                      placeholder="architecture-rfc.md"
                    />
                  </label>
                </div>
                <label className="field-label">
                  Markdown or plain text content
                  <textarea
                    className="textarea"
                    rows={5}
                    value={pasteContent}
                    onChange={(e) => setPasteContent(e.target.value)}
                    placeholder="# Heading&#10;&#10;Paste documentation or specifications..."
                    required
                  />
                </label>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={submitting}
                  >
                    {submitting ? "Adding..." : "Add text source"}
                  </button>
                </div>
              </form>
            )}

            {ingestTab === "url" && (
              <form className="ingest-form" onSubmit={handleUrlSubmit}>
                <div className="form-row-2">
                  <label className="field-label">
                    Source name (optional)
                    <input
                      type="text"
                      className="input"
                      value={urlName}
                      onChange={(e) => setUrlName(e.target.value)}
                      placeholder="API Reference Docs"
                    />
                  </label>
                  <label className="field-label">
                    Web URL
                    <input
                      type="url"
                      className="input"
                      value={urlValue}
                      onChange={(e) => setUrlValue(e.target.value)}
                      placeholder="https://docs.example.com/overview"
                      required
                    />
                  </label>
                </div>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={submitting}
                  >
                    {submitting ? "Fetching..." : "Fetch & add URL"}
                  </button>
                </div>
              </form>
            )}

            {ingestTab === "git" && (
              <form className="ingest-form" onSubmit={handleGitSubmit}>
                <div className="form-row-3">
                  <label className="field-label">
                    Name (optional)
                    <input
                      type="text"
                      className="input"
                      value={gitName}
                      onChange={(e) => setGitName(e.target.value)}
                      placeholder="backend-service"
                    />
                  </label>
                  <label className="field-label">
                    Git repository URL or local path
                    <input
                      type="text"
                      className="input"
                      value={gitRepoUrl}
                      onChange={(e) => setGitRepoUrl(e.target.value)}
                      placeholder="https://github.com/org/repo.git"
                      required
                    />
                  </label>
                  <label className="field-label">
                    Branch
                    <input
                      type="text"
                      className="input"
                      value={gitBranch}
                      onChange={(e) => setGitBranch(e.target.value)}
                      placeholder="main"
                    />
                  </label>
                </div>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={submitting}
                  >
                    {submitting ? "Cloning..." : "Connect Git repo"}
                  </button>
                </div>
              </form>
            )}

            {ingestTab === "connector" && (
              <form className="ingest-form" onSubmit={handleConnectorSubmit}>
                <div className="form-row-2">
                  <label className="field-label">
                    Connector platform
                    <select
                      className="select"
                      value={connectorType}
                      onChange={(e) =>
                        setConnectorType(
                          e.target.value === "notion" ? "notion" : "feishu",
                        )
                      }
                    >
                      <option value="feishu">Feishu / Lark Wiki</option>
                      <option value="notion">Notion Workspace / Page</option>
                    </select>
                  </label>
                  <label className="field-label">
                    Source name
                    <input
                      type="text"
                      className="input"
                      value={connectorName}
                      onChange={(e) => setConnectorName(e.target.value)}
                      placeholder="Engineering Handbook"
                      required
                    />
                  </label>
                </div>
                <div className="form-row-2">
                  <label className="field-label">
                    Document / Space ID or URL
                    <input
                      type="text"
                      className="input"
                      value={connectorUri}
                      onChange={(e) => setConnectorUri(e.target.value)}
                      placeholder={
                        connectorType === "feishu"
                          ? "wikcnXXXXXXXX or https://...feishu.cn/wiki/..."
                          : "page-id or https://notion.so/..."
                      }
                      required
                    />
                  </label>
                  <label className="field-label">
                    Access token (optional if configured on server)
                    <input
                      type="password"
                      className="input"
                      value={connectorToken}
                      onChange={(e) => setConnectorToken(e.target.value)}
                      placeholder="secret_... or tenant access token"
                    />
                  </label>
                </div>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={submitting}
                  >
                    {submitting ? "Connecting..." : `Connect ${connectorType}`}
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="panel-section">
            <div className="panel-section-head">
              <h3>Data Sources ({sources.length})</h3>
            </div>
            {sources.length === 0 ? (
              <div className="empty-state compact">
                No sources ingested yet. Upload files, paste Markdown, or
                connect a repo above.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th>Status</th>
                      <th>Last synced</th>
                      <th className="col-actions">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sources.map((src) => (
                      <tr key={src.id}>
                        <td>
                          <div className="cell-title">{src.name}</div>
                          {src.uri && (
                            <div className="mono-subtext">{src.uri}</div>
                          )}
                          {src.error && (
                            <div className="cell-error">{src.error}</div>
                          )}
                        </td>
                        <td>
                          <span className="mono-subtext">{src.type}</span>
                        </td>
                        <td>
                          <span
                            className={`status-pill ${
                              src.status === "ready"
                                ? "status-ok"
                                : src.status === "error"
                                  ? "status-err"
                                  : "status-warn"
                            }`}
                          >
                            {src.status}
                          </span>
                        </td>
                        <td className="tabular-mono">
                          {formatRelativeTime(
                            src.lastSyncedAt ?? src.updatedAt,
                          )}
                        </td>
                        <td className="col-actions">
                          <button
                            type="button"
                            className="btn btn-ghost btn-xs"
                            disabled={syncingId === src.id}
                            onClick={() => handleSyncSource(src)}
                          >
                            <RefreshCw
                              size={12}
                              className={syncingId === src.id ? "spin" : ""}
                            />
                            Sync
                          </button>
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            onClick={() => handleDeleteSource(src)}
                            title="Remove source"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <div className="sources-side-col">
          <section className="panel-section">
            <div className="panel-section-head">
              <h3>Compile Jobs ({jobs.length})</h3>
              {activeJobs.length > 0 && (
                <span className="streaming-indicator">
                  <Loader2 size={12} className="spin" />
                  Polling live
                </span>
              )}
            </div>
            {jobs.length === 0 ? (
              <div className="empty-state compact">
                No compilation runs yet. Click Compile OKF Wiki to synthesize
                pages from your sources.
              </div>
            ) : (
              <div className="job-list">
                {jobs.map((job) => (
                  <div key={job.id} className="job-card">
                    <div className="job-card-head">
                      <div>
                        <span className="job-type">{job.type}</span>
                        <span className="mono-subtext">
                          {" "}
                          {job.id.slice(0, 10)}
                        </span>
                      </div>
                      <span
                        className={`status-pill ${
                          job.status === "complete"
                            ? "status-ok"
                            : job.status === "failed"
                              ? "status-err"
                              : "status-warn"
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>

                    <div className="pipeline-track">
                      {PIPELINE_STAGES.map((stage) => {
                        const st = stageState(job.status, stage);
                        return (
                          <div
                            key={stage}
                            className={`pipeline-step pipeline-${st}`}
                          >
                            <span className="pipeline-dot" />
                            <span className="pipeline-label">{stage}</span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="progress-bar-track">
                      <div
                        className="progress-bar-fill"
                        style={{
                          width: `${Math.min(100, Math.max(0, job.progress))}%`,
                        }}
                      />
                    </div>

                    <div className="job-meta-row tabular-mono">
                      <span>
                        {job.currentStep ??
                          job.message ??
                          `${Math.round(job.progress)}%`}
                      </span>
                      <span>
                        {job.totalPages !== undefined
                          ? `${job.completedPages ?? 0}/${job.totalPages} pages`
                          : formatRelativeTime(job.updatedAt)}
                      </span>
                    </div>

                    {job.error && <div className="cell-error">{job.error}</div>}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel-section">
            <div className="panel-section-head">
              <h3>Claims Grounding & Drift</h3>
              <span className="mono-subtext tabular-mono">
                {countGroundedPages(claimsData)} tracked pages
              </span>
            </div>

            {issues.length === 0 ? (
              <div className="grounding-clean">
                <CheckCircle2 size={16} />
                <div>
                  <div className="grounding-clean-title">
                    No grounding drift detected
                  </div>
                  <p className="muted-copy">
                    All tracked OKF page claims match their evidence versions.
                  </p>
                </div>
              </div>
            ) : (
              <div className="drift-list">
                {issues.map((issue, idx) => (
                  <div
                    key={`${issue.page}-${issue.claimId}-${idx}`}
                    className="drift-item"
                  >
                    <div className="drift-item-head">
                      <span
                        className={`status-pill ${
                          issue.kind === "unresolved"
                            ? "status-err"
                            : "status-warn"
                        }`}
                      >
                        {issue.kind === "unresolved" ? (
                          <ShieldAlert size={11} />
                        ) : (
                          <AlertTriangle size={11} />
                        )}
                        {issue.kind}
                      </span>
                      <code className="inline-code">{issue.claimId}</code>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        onClick={() => onOpenInWiki(issue.page)}
                      >
                        <ExternalLink size={12} />
                        {issue.page}
                      </button>
                    </div>
                    <div className="evidence-list">
                      {issue.resources.map((res, rIdx) => (
                        <code key={`${res}-${rIdx}`} className="evidence-ref">
                          {res}
                        </code>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
