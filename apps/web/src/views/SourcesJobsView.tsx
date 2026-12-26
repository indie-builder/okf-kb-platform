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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
} from "@/api";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Progress,
  ProgressIndicator,
  ProgressTrack,
} from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type {
  ApiConfig,
  CompileJob,
  CompileJobStatus,
  DataSource,
  GroundingIssue,
  KbClaimsResponse,
  KnowledgeBase,
} from "@/types";
import { formatRelativeTime } from "@/utils/markdown";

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

const CONNECTOR_ITEMS = [
  { value: "feishu", label: "Feishu / Lark Wiki" },
  { value: "notion", label: "Notion Workspace / Page" },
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
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-7 pt-6 pb-12 max-[860px]:px-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="m-0 mb-1 text-xl font-bold tracking-tight text-foreground">
            Sources, Compilation & Grounding
          </h2>
          <p className="m-0 text-[13px] text-muted-foreground">
            Ingest documents, codebases, URLs, or connectors and compile
            grounded OKF v0.3 pages.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            <RefreshCw
              size={14}
              className={loading ? "animate-spin" : ""}
              aria-hidden="true"
            />
            Refresh sources
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleTriggerCompile("incremental")}
            disabled={compiling}
          >
            <Play size={14} aria-hidden="true" />
            Compile Update
          </Button>
          <Button
            size="sm"
            onClick={() => void handleTriggerCompile("full")}
            disabled={compiling}
          >
            <Play size={14} aria-hidden="true" />
            {compiling ? "Queueing..." : "Compile OKF Wiki (Init)"}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-[1.35fr_1fr] items-start gap-5 max-[1120px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <Tabs
              value={ingestTab}
              onValueChange={(val) => {
                if (
                  val === "file" ||
                  val === "paste" ||
                  val === "url" ||
                  val === "git" ||
                  val === "connector"
                ) {
                  setIngestTab(val);
                }
              }}
              className="gap-3.5"
            >
              <CardHeader>
                <CardTitle>Ingest Data Source</CardTitle>
                <TabsList aria-label="Source ingestion type">
                  <TabsTab value="file">
                    <FileUp size={13} aria-hidden="true" />
                    Upload File
                  </TabsTab>
                  <TabsTab value="paste">
                    <FileText size={13} aria-hidden="true" />
                    Paste Markdown
                  </TabsTab>
                  <TabsTab value="url">
                    <Globe size={13} aria-hidden="true" />
                    Web URL
                  </TabsTab>
                  <TabsTab value="git">
                    <GitBranch size={13} aria-hidden="true" />
                    Git Repo
                  </TabsTab>
                  <TabsTab value="connector">
                    <Cloud size={13} aria-hidden="true" />
                    Feishu / Notion
                  </TabsTab>
                </TabsList>
              </CardHeader>

              <TabsPanel value="file">
                <div
                  className={cn(
                    "flex flex-col items-center gap-2 rounded-lg border-[1.5px] border-dashed px-5 py-7 text-center transition-[border-color,background-color] duration-150",
                    dragActive
                      ? "border-primary bg-accent"
                      : "border-input bg-background hover:border-primary/70",
                  )}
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
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    aria-label="Choose files to upload"
                    className="sr-only"
                    onChange={(e) => void handleFileUpload(e.target.files)}
                  />
                  <Upload
                    size={22}
                    className="text-slate-600"
                    aria-hidden="true"
                  />
                  <div className="text-sm font-semibold text-foreground">
                    {submitting
                      ? "Uploading & parsing via docreader..."
                      : "Drop PDF, DOCX, XLSX, PPTX, HTML, Markdown, or code files here"}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    Routes through Bun server to Python docreader microservice
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    className="mt-1"
                    disabled={submitting}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    Browse local files
                  </Button>
                </div>
              </TabsPanel>

              <TabsPanel value="paste">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={handlePasteSubmit}
                >
                  <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                    <Field name="pasteName">
                      <FieldLabel>Pasted source name</FieldLabel>
                      <Input
                        value={pasteName}
                        onValueChange={setPasteName}
                        placeholder="Architecture RFC"
                        required
                      />
                    </Field>
                    <Field name="pasteFilename">
                      <FieldLabel>Filename</FieldLabel>
                      <Input
                        value={pasteFilename}
                        onValueChange={setPasteFilename}
                        placeholder="architecture-rfc.md"
                      />
                    </Field>
                  </div>
                  <Field name="pasteContent">
                    <FieldLabel>Markdown or plain text content</FieldLabel>
                    <Textarea
                      rows={5}
                      className="font-mono"
                      value={pasteContent}
                      onValueChange={setPasteContent}
                      placeholder={
                        "# Heading\n\nPaste documentation or specifications..."
                      }
                      required
                    />
                  </Field>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={submitting}>
                      {submitting ? "Adding..." : "Add text source"}
                    </Button>
                  </div>
                </form>
              </TabsPanel>

              <TabsPanel value="url">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={handleUrlSubmit}
                >
                  <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                    <Field name="urlName">
                      <FieldLabel>URL source name</FieldLabel>
                      <Input
                        value={urlName}
                        onValueChange={setUrlName}
                        placeholder="API Reference Docs"
                      />
                    </Field>
                    <Field name="urlValue">
                      <FieldLabel>Web URL</FieldLabel>
                      <Input
                        type="url"
                        value={urlValue}
                        onValueChange={setUrlValue}
                        placeholder="https://docs.example.com/overview"
                        required
                      />
                    </Field>
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={submitting}>
                      {submitting ? "Fetching..." : "Fetch & add URL"}
                    </Button>
                  </div>
                </form>
              </TabsPanel>

              <TabsPanel value="git">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={handleGitSubmit}
                >
                  <div className="grid grid-cols-[1fr_1.4fr_0.7fr] gap-2.5 max-[860px]:grid-cols-1">
                    <Field name="gitName">
                      <FieldLabel>Git source name</FieldLabel>
                      <Input
                        value={gitName}
                        onValueChange={setGitName}
                        placeholder="backend-service"
                      />
                    </Field>
                    <Field name="gitRepoUrl">
                      <FieldLabel>Git repository URL or local path</FieldLabel>
                      <Input
                        value={gitRepoUrl}
                        onValueChange={setGitRepoUrl}
                        placeholder="https://github.com/org/repo.git"
                        required
                      />
                    </Field>
                    <Field name="gitBranch">
                      <FieldLabel>Branch</FieldLabel>
                      <Input
                        value={gitBranch}
                        onValueChange={setGitBranch}
                        placeholder="main"
                      />
                    </Field>
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={submitting}>
                      {submitting ? "Cloning..." : "Connect Git repo"}
                    </Button>
                  </div>
                </form>
              </TabsPanel>

              <TabsPanel value="connector">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={handleConnectorSubmit}
                >
                  <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                    <Field name="connectorType">
                      <FieldLabel>Connector platform</FieldLabel>
                      <Select
                        items={CONNECTOR_ITEMS}
                        value={connectorType}
                        onValueChange={(val) => {
                          if (val === "feishu" || val === "notion") {
                            setConnectorType(val);
                          }
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CONNECTOR_ITEMS.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field name="connectorName">
                      <FieldLabel>Connector source name</FieldLabel>
                      <Input
                        value={connectorName}
                        onValueChange={setConnectorName}
                        placeholder="Engineering Handbook"
                        required
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 max-[860px]:grid-cols-1">
                    <Field name="connectorUri">
                      <FieldLabel>Document / Space ID or URL</FieldLabel>
                      <Input
                        value={connectorUri}
                        onValueChange={setConnectorUri}
                        placeholder={
                          connectorType === "feishu"
                            ? "wikcnXXXXXXXX or https://...feishu.cn/wiki/..."
                            : "page-id or https://notion.so/..."
                        }
                        required
                      />
                    </Field>
                    <Field name="connectorToken">
                      <FieldLabel>
                        Access token (optional if configured on server)
                      </FieldLabel>
                      <Input
                        type="password"
                        data-agent-secret
                        value={connectorToken}
                        onValueChange={setConnectorToken}
                        placeholder="secret_... or tenant access token"
                      />
                    </Field>
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" disabled={submitting}>
                      {submitting
                        ? "Connecting..."
                        : `Connect ${connectorType}`}
                    </Button>
                  </div>
                </form>
              </TabsPanel>
            </Tabs>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Data Sources ({sources.length})</CardTitle>
            </CardHeader>
            <CardContent>
              {sources.length === 0 ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  No sources ingested yet. Upload files, paste Markdown, or
                  connect a repo above.
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Last synced</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sources.map((src) => (
                      <TableRow key={src.id}>
                        <TableCell>
                          <div className="font-semibold text-foreground">
                            {src.name}
                          </div>
                          {src.uri && (
                            <div className="break-all font-mono text-xs text-muted-foreground">
                              {src.uri}
                            </div>
                          )}
                          {src.error && (
                            <div className="mt-0.5 text-xs text-destructive">
                              {src.error}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {src.type}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              src.status === "ready"
                                ? "success"
                                : src.status === "error"
                                  ? "destructive"
                                  : "warning"
                            }
                          >
                            {src.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums text-muted-foreground">
                          {formatRelativeTime(
                            src.lastSyncedAt ?? src.updatedAt,
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="ghost"
                              size="xs"
                              disabled={syncingId === src.id}
                              onClick={() => void handleSyncSource(src)}
                              aria-label={`Sync source ${src.name}`}
                            >
                              <RefreshCw
                                size={12}
                                className={
                                  syncingId === src.id ? "animate-spin" : ""
                                }
                                aria-hidden="true"
                              />
                              Sync
                            </Button>

                            <AlertDialog>
                              <AlertDialogTrigger
                                aria-label={`Remove source ${src.name}`}
                                className={cn(
                                  buttonVariants({
                                    variant: "outline",
                                    size: "icon-sm",
                                  }),
                                )}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </AlertDialogTrigger>
                              <AlertDialogBackdrop />
                              <AlertDialogContent>
                                <AlertDialogTitle>
                                  Remove source "{src.name}"?
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                  Removes this ingested data source and its
                                  parsed chunks from {kb.name}.
                                </AlertDialogDescription>
                                <div className="flex justify-end gap-2">
                                  <AlertDialogClose>Cancel</AlertDialogClose>
                                  <AlertDialogClose
                                    value="confirm"
                                    destructive
                                    data-agent-confirm={`Removes data source ${src.name} from ${kb.name}`}
                                    onClick={() => void handleDeleteSource(src)}
                                  >
                                    Remove permanently
                                  </AlertDialogClose>
                                </div>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <CardHeader>
              <CardTitle>Compile Jobs ({jobs.length})</CardTitle>
              {activeJobs.length > 0 && (
                <span className="inline-flex items-center gap-1.5 text-xs text-primary">
                  <Loader2
                    size={12}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                  Polling live
                </span>
              )}
            </CardHeader>
            <CardContent>
              {jobs.length === 0 ? (
                <div className="py-7 text-center text-[13px] text-muted-foreground">
                  No compilation runs yet. Click Compile OKF Wiki to synthesize
                  pages from your sources.
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold capitalize text-foreground">
                            {job.type}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {" "}
                            {job.id.slice(0, 10)}
                          </span>
                        </div>
                        <Badge
                          variant={
                            job.status === "complete"
                              ? "success"
                              : job.status === "failed"
                                ? "destructive"
                                : "warning"
                          }
                        >
                          {job.status}
                        </Badge>
                      </div>

                      <div className="grid grid-cols-4 gap-1.5">
                        {PIPELINE_STAGES.map((stage) => {
                          const st = stageState(job.status, stage);
                          return (
                            <div
                              key={stage}
                              className={cn(
                                "flex items-center gap-1.5 text-xs",
                                st === "done"
                                  ? "font-medium text-[#007A33]"
                                  : st === "active"
                                    ? "font-semibold text-[#1B5FD6]"
                                    : st === "failed"
                                      ? "text-destructive"
                                      : "text-muted-foreground",
                              )}
                            >
                              <span
                                className={cn(
                                  "size-2 rounded-full",
                                  st === "done"
                                    ? "bg-[#00C352]"
                                    : st === "active"
                                      ? "bg-[#3782FF]"
                                      : st === "failed"
                                        ? "bg-destructive"
                                        : "bg-input",
                                )}
                                aria-hidden="true"
                              />
                              <span>{stage}</span>
                            </div>
                          );
                        })}
                      </div>

                      <Progress
                        aria-label={`Compile job ${job.id.slice(0, 8)} progress`}
                        value={Math.min(100, Math.max(0, job.progress))}
                      >
                        <ProgressTrack>
                          <ProgressIndicator />
                        </ProgressTrack>
                      </Progress>

                      <div className="flex items-center justify-between font-mono text-xs tabular-nums text-muted-foreground">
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

                      {job.error && (
                        <div className="text-xs text-destructive">
                          {job.error}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Claims Grounding & Drift</CardTitle>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">
                {countGroundedPages(claimsData)} tracked pages
              </span>
            </CardHeader>
            <CardContent>
              {issues.length === 0 ? (
                <div className="flex items-start gap-2.5 rounded-xl border border-[#9be8ba] bg-[#E6F9EE] p-3 text-[#007A33]">
                  <CheckCircle2
                    size={16}
                    className="mt-0.5 shrink-0 text-[#00C352]"
                    aria-hidden="true"
                  />
                  <div>
                    <div className="text-[13px] font-semibold">
                      No grounding drift detected
                    </div>
                    <p className="m-0 text-xs opacity-90">
                      All tracked OKF page claims match their evidence versions.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {issues.map((issue) => (
                    <div
                      key={`${issue.page}:${issue.claimId}:${issue.kind}`}
                      className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          variant={
                            issue.kind === "unresolved"
                              ? "destructive"
                              : "warning"
                          }
                        >
                          {issue.kind === "unresolved" ? (
                            <ShieldAlert size={11} aria-hidden="true" />
                          ) : (
                            <AlertTriangle size={11} aria-hidden="true" />
                          )}
                          {issue.kind}
                        </Badge>
                        <code className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700">
                          {issue.claimId}
                        </code>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => onOpenInWiki(issue.page)}
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                          {issue.page}
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {issue.resources.map((res) => (
                          <code
                            key={res}
                            className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs text-slate-700"
                          >
                            {res}
                          </code>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
